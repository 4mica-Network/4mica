//! Credential selection against a real Valkey, with no Postgres or provider: candidates are built
//! in memory and many calls race for them at once.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

use chrono::Utc;
use entities::account::{Limits, Rate};
use entities::{account, credential};
use proxy_4mica::capacity::{Capacity, Demand, Lease, Refusal};
use proxy_4mica::providers::{Auth, Provider};
use tokio::task::JoinSet;

mod common;

/// Ids no other test in this run has used, so every test starts on fresh Valkey keys.
fn fresh_id() -> i64 {
    static NEXT: AtomicI64 = AtomicI64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// $0.001 per credit where a plan's own price is unknown.
fn provider() -> Arc<Provider> {
    Arc::new(Provider {
        id: "fake",
        base_url: String::new(),
        auth: Auth::Bearer,
        timeout: Duration::from_secs(5),
        cost_field: None,
        success_field: None,
        credit_price: 1_000,
        jobs: None,
        routes: vec![],
    })
}

/// A day-long window, so a test never straddles one.
fn scrapes_per_day(max: u32) -> Limits {
    Limits {
        rates: [(
            "scrape".into(),
            vec![Rate {
                max,
                per_secs: 86_400,
            }],
        )]
        .into(),
        ..Limits::default()
    }
}

/// One credential on a plan costing `price_cents` a month.
fn plan(price_cents: i64, limits: Limits) -> (credential::Model, account::Model) {
    let account = account::Model {
        id: fresh_id(),
        provider: "fake".into(),
        name: "plan".into(),
        limits,
        price_cents,
        enabled: true,
        created_at: Utc::now().into(),
    };
    let credential = credential::Model {
        id: fresh_id(),
        account_id: account.id,
        key_env: format!("KEY_{}", account.id),
        enabled: true,
        created_at: Utc::now().into(),
    };
    (credential, account)
}

/// A paid plan with room for everything the tests send: $1,000 for 1,000,000 credits, so $0.001 each.
fn roomy_paid_plan() -> (credential::Model, account::Model) {
    plan(
        100_000,
        Limits {
            monthly_quota: Some(1_000_000),
            ..scrapes_per_day(1_000)
        },
    )
}

async fn connect() -> Capacity {
    Capacity::connect(common::valkey_url()).await.unwrap()
}

type Picked = Result<(i64, Lease), Refusal>;

/// One call by `payer`; on success, the credential it got and its lease.
async fn call(
    capacity: &Capacity,
    provider: &Provider,
    candidates: Vec<(credential::Model, account::Model)>,
    payer: &str,
    class: Option<&str>,
) -> Picked {
    let lease_id = format!("lease-{}", fresh_id());
    let demand = Demand {
        payer,
        lease_id: &lease_id,
        bucket: "scrape",
        requested_bucket: None,
        class,
        budget: 1_000,
        lease_ttl: Duration::from_secs(60),
        follows_job: false,
        free: false,
    };
    let key_of = |c: &credential::Model| Some(c.key_env.clone());
    capacity
        .pick(provider, 10_000, &demand, candidates, key_of, Utc::now())
        .await
        .unwrap()
        .map(|leased| (leased.credential.id, leased.lease))
}

/// `calls` calls racing at once, each from its own payer.
async fn burst(
    capacity: &Capacity,
    candidates: &[(credential::Model, account::Model)],
    calls: usize,
    class: Option<&'static str>,
) -> Vec<Picked> {
    let provider = provider();
    let mut set = JoinSet::new();
    for _ in 0..calls {
        let (capacity, provider, candidates) =
            (capacity.clone(), provider.clone(), candidates.to_vec());
        set.spawn(async move {
            let payer = format!("payer-{}", fresh_id());
            call(&capacity, &provider, candidates, &payer, class).await
        });
    }
    set.join_all().await
}

/// How many calls each credential served, and how many were refused as exhausted.
fn tally(results: &[Picked]) -> (HashMap<i64, usize>, usize) {
    let mut served = HashMap::new();
    let mut exhausted = 0;
    for result in results {
        match result {
            Ok((credential, _)) => *served.entry(*credential).or_default() += 1,
            Err(Refusal::Exhausted { .. }) => exhausted += 1,
            Err(refusal) => panic!("unexpected {refusal:?}"),
        }
    }
    (served, exhausted)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn the_free_plan_serves_first_and_the_rest_falls_over_to_the_paid_one() {
    let capacity = connect().await;
    let free = plan(0, scrapes_per_day(10));
    let paid = roomy_paid_plan();
    // The paid plan listed first: price, not order, decides.
    let candidates = [paid.clone(), free.clone()];

    let (served, exhausted) = tally(&burst(&capacity, &candidates, 50, None).await);

    assert_eq!(served[&free.0.id], 10);
    assert_eq!(served[&paid.0.id], 40);
    assert_eq!(exhausted, 0);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn a_burst_never_overshoots_any_limit() {
    let capacity = connect().await;
    let free = plan(0, scrapes_per_day(10));
    let paid = plan(100_000, scrapes_per_day(100));
    let candidates = [free.clone(), paid.clone()];

    let (served, exhausted) = tally(&burst(&capacity, &candidates, 200, None).await);

    assert_eq!(served[&free.0.id], 10);
    assert_eq!(served[&paid.0.id], 100);
    assert_eq!(exhausted, 90);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn concurrency_slots_free_up_on_release() {
    let capacity = connect().await;
    let two_browsers = || Limits {
        concurrency: [("browser".into(), 2)].into(),
        ..Limits::default()
    };
    let free = plan(0, two_browsers());
    let paid = plan(100_000, two_browsers());
    let candidates = [free.clone(), paid.clone()];

    let results = burst(&capacity, &candidates, 20, Some("browser")).await;
    let (served, exhausted) = tally(&results);
    assert_eq!(served[&free.0.id], 2);
    assert_eq!(served[&paid.0.id], 2);
    assert_eq!(exhausted, 16);

    let (_, lease) = results
        .into_iter()
        .flatten()
        .find(|(credential, _)| *credential == free.0.id)
        .unwrap();
    capacity.release(lease, 0).await.unwrap();
    let (credential, _) = call(
        &capacity,
        &provider(),
        candidates.to_vec(),
        "p",
        Some("browser"),
    )
    .await
    .unwrap();
    assert_eq!(credential, free.0.id);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn an_exhausted_quota_falls_over_and_leaves_the_other_counters_alone() {
    let capacity = connect().await;
    // Every call's $0.001 budget holds one credit on either plan.
    let quota = |monthly_quota| Limits {
        monthly_quota: Some(monthly_quota),
        ..scrapes_per_day(4)
    };
    let (free_credential, mut free) = plan(0, quota(3));
    let paid = roomy_paid_plan();

    let (served, _) = tally(
        &burst(
            &capacity,
            &[(free_credential.clone(), free.clone()), paid.clone()],
            5,
            None,
        )
        .await,
    );
    assert_eq!(served[&free_credential.id], 3);
    assert_eq!(served[&paid.0.id], 2);

    // Had the two calls the full quota refused taken a scrape anyway, the 4 a day would be gone.
    free.limits = quota(10);
    let (served, _) = tally(
        &burst(
            &capacity,
            &[(free_credential.clone(), free), paid.clone()],
            2,
            None,
        )
        .await,
    );
    assert_eq!(served[&free_credential.id], 1);
    assert_eq!(served[&paid.0.id], 1);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn a_cooling_or_keyless_credential_is_skipped() {
    let capacity = connect().await;
    let cooling = plan(0, Limits::default());
    let keyless = plan(0, Limits::default());
    let paid = roomy_paid_plan();
    capacity
        .cool_down(cooling.0.id, Duration::from_secs(60))
        .await
        .unwrap();

    let demand = Demand {
        payer: "p",
        lease_id: "l",
        bucket: "scrape",
        requested_bucket: None,
        class: None,
        budget: 1_000,
        lease_ttl: Duration::from_secs(60),
        follows_job: false,
        free: false,
    };
    let keyless_id = keyless.0.id;
    let key_of = |c: &credential::Model| (c.id != keyless_id).then(|| c.key_env.clone());
    let leased = capacity
        .pick(
            &provider(),
            10_000,
            &demand,
            vec![cooling, keyless, paid.clone()],
            key_of,
            Utc::now(),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(leased.credential.id, paid.0.id);
    assert_eq!(leased.key, paid.0.key_env);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn a_busy_payer_is_refused_without_trying_other_credentials() {
    let capacity = connect().await;
    let provider = provider();
    let candidates = vec![plan(0, Limits::default()), roomy_paid_plan()];
    let busy = format!("payer-{}", fresh_id());
    let pick = |payer: String| {
        let (capacity, provider, candidates) =
            (capacity.clone(), provider.clone(), candidates.clone());
        async move {
            let demand = Demand {
                payer: &payer,
                lease_id: "l",
                bucket: "scrape",
                requested_bucket: None,
                class: None,
                budget: 1_000,
                lease_ttl: Duration::from_secs(60),
                follows_job: false,
                free: false,
            };
            let key_of = |c: &credential::Model| Some(c.key_env.clone());
            capacity
                .pick(&provider, 3, &demand, candidates, key_of, Utc::now())
                .await
                .unwrap()
                .map(|_| ())
        }
    };

    let mut refusals = vec![];
    for _ in 0..5 {
        refusals.push(pick(busy.clone()).await);
    }

    assert_eq!(refusals[..3], [Ok(()), Ok(()), Ok(())]);
    for refusal in &refusals[3..] {
        let Err(Refusal::PayerRateLimited {
            retry_after: Some(wait),
        }) = refusal
        else {
            panic!("unexpected {refusal:?}");
        };
        assert!(*wait <= Duration::from_secs(60));
    }
    assert_eq!(pick(format!("payer-{}", fresh_id())).await, Ok(()));
}

/// Picks with `budget` micro-USD, as a free follow-up or a paid call; `Ok` is the credential picked.
async fn pick_for(
    capacity: &Capacity,
    candidates: Vec<(credential::Model, account::Model)>,
    budget: u64,
    free_follow_up: bool,
) -> Result<i64, Refusal> {
    let lease_id = format!("lease-{}", fresh_id());
    let payer = format!("payer-{}", fresh_id());
    let demand = Demand {
        payer: &payer,
        lease_id: &lease_id,
        bucket: "scrape",
        requested_bucket: None,
        class: None,
        budget,
        lease_ttl: Duration::from_secs(60),
        follows_job: free_follow_up,
        free: free_follow_up,
    };
    let key_of = |c: &credential::Model| Some(c.key_env.clone());
    capacity
        .pick(&provider(), 10_000, &demand, candidates, key_of, Utc::now())
        .await
        .unwrap()
        .map(|leased| leased.credential.id)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn a_budget_under_one_credit_is_refused_but_a_free_follow_up_is_not() {
    let capacity = connect().await;
    let plan = plan(
        0,
        Limits {
            monthly_quota: Some(1),
            ..Limits::default()
        },
    );
    let id = plan.0.id;
    assert_eq!(
        pick_for(&capacity, vec![plan.clone()], 999, false).await,
        Err(Refusal::BudgetTooLow)
    );

    // Spent and cooling down: closed to new calls, still open to the job it already runs.
    capacity
        .adjust_quota(plan.1.id, Utc::now(), 1)
        .await
        .unwrap();
    capacity
        .cool_down(id, Duration::from_secs(60))
        .await
        .unwrap();
    assert!(matches!(
        pick_for(&capacity, vec![plan.clone()], 1_000, false).await,
        Err(Refusal::Exhausted {
            retry_after: Some(_)
        })
    ));
    assert_eq!(pick_for(&capacity, vec![plan], 0, true).await, Ok(id));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn an_account_with_a_zero_second_window_is_skipped() {
    let capacity = connect().await;
    let broken = plan(
        0,
        Limits {
            rates: [(
                "scrape".into(),
                vec![Rate {
                    max: 5,
                    per_secs: 0,
                }],
            )]
            .into(),
            ..Limits::default()
        },
    );
    let paid = roomy_paid_plan();
    assert_eq!(
        pick_for(&capacity, vec![broken, paid.clone()], 1_000, false).await,
        Ok(paid.0.id)
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs Valkey: set TEST_VALKEY_URL to a spare database"]
async fn every_limit_of_a_bucket_applies_and_a_refused_call_uses_none() {
    let capacity = connect().await;
    let (_, account) = plan(
        0,
        Limits {
            rates: [(
                "scrape".into(),
                vec![
                    Rate {
                        max: 2,
                        per_secs: 900,
                    },
                    Rate {
                        max: 1,
                        per_secs: 1,
                    },
                ],
            )]
            .into(),
            ..Limits::default()
        },
    );
    let candidates = vec![(plan(0, Limits::default()).0, account)];
    let pick = || pick_for(&capacity, candidates.clone(), 1_000, false);
    let wait = |refusal| match refusal {
        Err(Refusal::Exhausted {
            retry_after: Some(wait),
        }) => wait,
        other => panic!("unexpected {other:?}"),
    };

    assert!(pick().await.is_ok());
    assert!(wait(pick().await) <= Duration::from_secs(1));
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    assert!(pick().await.is_ok());
    assert!(wait(pick().await) > Duration::from_secs(890));
}
