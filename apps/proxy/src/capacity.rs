use std::time::Duration;

use chrono::{DateTime, Utc};
use redis::Script;
use redis::aio::ConnectionManager;
use tracing::error;

use entities::{account, credential};

use crate::pricing::CreditPrice;
use crate::providers::Provider;

#[derive(Debug, PartialEq)]
pub enum Check {
    Cooldown {
        key: String,
    },
    Rate {
        key: String,
        max: u32,
        window_ms: u64,
    },
    Quota {
        key: String,
        max: u64,
        cost: u64,
    },
    Concurrency {
        key: String,
        max: u32,
        ttl_ms: u64,
    },
}

/// What one call asks of an account.
pub struct Demand<'a> {
    pub payer: &'a str,
    /// Names the call's concurrency slots; the invocation id.
    pub lease_id: &'a str,
    pub bucket: &'a str,
    pub class: Option<&'a str>,
    /// The most the call may cost, in micro-USD.
    pub budget: u64,
    /// How long a concurrency slot is held if the lease is never released.
    pub lease_ttl: Duration,
    /// A job's follow-up, pinned to the job's credential.
    pub follows_job: bool,
    pub free: bool,
}

/// Why no credential could take a call.
#[derive(Debug, PartialEq)]
pub enum Refusal {
    PayerRateLimited,
    /// The budget buys less than one credit on every account.
    BudgetTooLow,
    Exhausted,
}

pub struct Lease {
    id: String,
    concurrency: Vec<String>,
    quota: Option<(String, u64)>,
}

/// A credential that could take a call, priced for it.
struct Candidate {
    credential: credential::Model,
    account: account::Model,
    price: CreditPrice,
    /// What the call's budget buys on this account.
    credits: u64,
}

impl Candidate {
    fn new(
        (credential, account): (credential::Model, account::Model),
        provider: &Provider,
        demand: &Demand,
    ) -> Self {
        let price = CreditPrice::of(&account, provider.credit_price);
        Self {
            credits: price.credits_within(demand.budget),
            credential,
            account,
            price,
        }
    }

    fn affordable(&self, demand: &Demand) -> bool {
        demand.free || self.credits > 0
    }
}

/// A credential picked for a call, with its account, its key and the capacity held for it.
pub struct Leased {
    pub credential: credential::Model,
    pub account: account::Model,
    pub key: String,
    pub lease: Lease,
}

#[derive(Clone)]
pub struct Capacity {
    conn: ConnectionManager,
    acquire: Script,
}

pub fn payer_check(provider: &str, payer: &str, per_minute: u32, now: DateTime<Utc>) -> Check {
    let minute = now.timestamp_millis() / 60_000;
    Check::Rate {
        key: format!("proxy:payer:{provider}:{payer}:{minute}"),
        max: per_minute,
        window_ms: 60_000,
    }
}

/// The checks a call reserving `credits` on `account` must pass.
pub fn credential_checks(
    credential_id: i64,
    account: &account::Model,
    demand: &Demand,
    credits: u64,
    now: DateTime<Utc>,
) -> Vec<Check> {
    let limits = &account.limits;
    let account = account.id;
    let mut checks = vec![];
    // Refusing a follow-up would strand a job its seller has to settle.
    if !demand.follows_job {
        checks.push(Check::Cooldown {
            key: cooldown_key(credential_id),
        });
    }

    if let Some(rate) = limits.rates.get(demand.bucket) {
        let window_ms = rate.per_secs * 1000;
        let window = now.timestamp_millis() as u64 / window_ms;
        checks.push(Check::Rate {
            key: format!("proxy:rate:{account}:{}:{window}", demand.bucket),
            max: rate.max,
            window_ms,
        });
    }
    if let Some(&max) = demand.class.and_then(|c| limits.concurrency.get(c)) {
        checks.push(Check::Concurrency {
            key: format!("proxy:conc:{account}:{}", demand.class.unwrap_or_default()),
            max,
            ttl_ms: demand.lease_ttl.as_millis() as u64,
        });
    }
    if let Some(max) = limits.monthly_quota
        && !demand.free
    {
        checks.push(Check::Quota {
            key: quota_key(account, now),
            max,
            cost: credits,
        });
    }
    checks
}

// shortcut: calendar month in UTC, not the provider's billing cycle; add an anchor day to accounts when they diverge.
fn quota_key(account_id: i64, at: DateTime<Utc>) -> String {
    format!("proxy:quota:{account_id}:{}", at.format("%Y-%m"))
}

fn cooldown_key(credential_id: i64) -> String {
    format!("proxy:cooldown:{credential_id}")
}

impl Capacity {
    pub async fn connect(url: &str) -> redis::RedisResult<Self> {
        let conn = ConnectionManager::new(redis::Client::open(url)?).await?;
        Ok(Self {
            conn,
            acquire: Script::new(include_str!("capacity.lua")),
        })
    }

    /// Leases the credential with the cheapest credits whose limits all have room, taking what
    /// `demand.budget` buys on its account. Credentials `key_of` has no key for are skipped.
    pub async fn pick(
        &self,
        provider: &Provider,
        payer_per_minute: u32,
        demand: &Demand<'_>,
        candidates: Vec<(credential::Model, account::Model)>,
        key_of: impl Fn(&credential::Model) -> Option<String>,
        now: DateTime<Utc>,
    ) -> redis::RedisResult<Result<Leased, Refusal>> {
        let mut candidates: Vec<Candidate> = candidates
            .into_iter()
            .map(|pair| Candidate::new(pair, provider, demand))
            .collect();
        if !candidates.is_empty() && !candidates.iter().any(|c| c.affordable(demand)) {
            return Ok(Err(Refusal::BudgetTooLow));
        }

        // Stable, so accounts at the same price keep their random order.
        candidates.sort_by(|a, b| a.price.compare(&b.price));
        for candidate in candidates {
            if !candidate.affordable(demand) {
                continue;
            }
            let Candidate {
                credential,
                account,
                credits,
                ..
            } = candidate;
            let Some(key) = key_of(&credential) else {
                error!(credential = credential.id, env = %credential.key_env, "credential key is not set");
                continue;
            };
            if account.limits.rates.values().any(|rate| rate.per_secs == 0) {
                error!(
                    account = account.id,
                    "a rate limit has a zero-second window"
                );
                continue;
            }
            let mut checks = vec![payer_check(
                provider.id,
                demand.payer,
                payer_per_minute,
                now,
            )];
            checks.extend(credential_checks(
                credential.id,
                &account,
                demand,
                credits,
                now,
            ));
            match self.acquire(&checks, demand.lease_id, now).await? {
                Ok(lease) => {
                    return Ok(Ok(Leased {
                        credential,
                        account,
                        key,
                        lease,
                    }));
                }
                Err(0) => return Ok(Err(Refusal::PayerRateLimited)),
                Err(_) => continue,
            }
        }
        Ok(Err(Refusal::Exhausted))
    }

    /// Applies every check atomically, or none. `Err(i)` is the index of the first check that failed.
    pub async fn acquire(
        &self,
        checks: &[Check],
        lease_id: &str,
        now: DateTime<Utc>,
    ) -> redis::RedisResult<Result<Lease, usize>> {
        let mut invocation = self.acquire.prepare_invoke();
        invocation.arg(now.timestamp_millis()).arg(lease_id);
        for check in checks {
            let (key, kind, a, b) = match check {
                Check::Cooldown { key } => (key, "cooldown", 0, 0),
                Check::Rate {
                    key,
                    max,
                    window_ms,
                } => (key, "rate", *max as u64, *window_ms),
                Check::Quota { key, max, cost } => (key, "quota", *max, *cost),
                Check::Concurrency { key, max, ttl_ms } => {
                    (key, "concurrency", *max as u64, *ttl_ms)
                }
            };
            invocation.key(key).arg(kind).arg(a).arg(b);
        }

        let failed: usize = invocation.invoke_async(&mut self.conn.clone()).await?;
        if failed > 0 {
            return Ok(Err(failed - 1));
        }
        Ok(Ok(Lease {
            id: lease_id.to_owned(),
            concurrency: checks
                .iter()
                .filter_map(|c| match c {
                    Check::Concurrency { key, .. } => Some(key.clone()),
                    _ => None,
                })
                .collect(),
            quota: checks.iter().find_map(|c| match c {
                Check::Quota { key, cost, .. } => Some((key.clone(), *cost)),
                _ => None,
            }),
        }))
    }

    /// Frees the lease's concurrency slots and corrects the quota from the reserved to the actual cost.
    pub async fn release(&self, lease: Lease, actual_cost: u64) -> redis::RedisResult<()> {
        let mut pipe = redis::pipe();
        for key in &lease.concurrency {
            pipe.zrem(key, &lease.id).ignore();
        }
        if let Some((key, reserved)) = &lease.quota
            && actual_cost != *reserved
        {
            pipe.incr(key, actual_cost as i64 - *reserved as i64)
                .ignore();
        }
        if pipe.is_empty() {
            return Ok(());
        }
        pipe.query_async(&mut self.conn.clone()).await
    }

    /// Moves an account's quota usage in the month of `at` by `delta`.
    pub async fn adjust_quota(
        &self,
        account_id: i64,
        at: DateTime<Utc>,
        delta: i64,
    ) -> redis::RedisResult<()> {
        redis::cmd("INCRBY")
            .arg(quota_key(account_id, at))
            .arg(delta)
            .query_async(&mut self.conn.clone())
            .await
    }

    pub async fn cool_down(&self, credential_id: i64, for_: Duration) -> redis::RedisResult<()> {
        redis::cmd("SET")
            .arg(cooldown_key(credential_id))
            .arg(1)
            .arg("EX")
            .arg(for_.as_secs().max(1))
            .query_async(&mut self.conn.clone())
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use entities::account::{Limits, Rate};

    fn demand() -> Demand<'static> {
        Demand {
            payer: "payer",
            lease_id: "lease",
            bucket: "scrape",
            class: Some("browser"),
            budget: 10_000,
            lease_ttl: Duration::from_secs(35),
            follows_job: false,
            free: false,
        }
    }

    fn account(limits: Limits) -> account::Model {
        account::Model {
            id: 3,
            provider: "p".into(),
            name: "a".into(),
            limits,
            price_cents: 0,
            enabled: true,
            created_at: Utc::now().into(),
        }
    }

    #[test]
    fn unconfigured_account_only_checks_cooldown() {
        let now = Utc::now();
        assert_eq!(
            credential_checks(7, &account(Limits::default()), &demand(), 5, now),
            vec![Check::Cooldown {
                key: "proxy:cooldown:7".into()
            }]
        );
    }

    #[test]
    fn a_free_call_skips_the_quota_and_a_follow_up_the_cooldown() {
        let quota = || {
            account(Limits {
                monthly_quota: Some(100),
                ..Limits::default()
            })
        };
        let free = Demand {
            free: true,
            ..demand()
        };
        assert_eq!(
            credential_checks(7, &quota(), &free, 0, Utc::now()),
            vec![Check::Cooldown {
                key: "proxy:cooldown:7".into()
            }]
        );
        let follow_up = Demand {
            follows_job: true,
            ..free
        };
        assert_eq!(
            credential_checks(7, &quota(), &follow_up, 0, Utc::now()),
            vec![]
        );
    }

    #[test]
    fn configured_account_checks_every_limit() {
        let now = DateTime::parse_from_rfc3339("2026-11-12T10:00:30Z")
            .unwrap()
            .to_utc();
        let limits = Limits {
            rates: [(
                "scrape".into(),
                Rate {
                    max: 500,
                    per_secs: 60,
                },
            )]
            .into(),
            concurrency: [("browser".into(), 25)].into(),
            monthly_quota: Some(100_000),
        };
        let window = now.timestamp_millis() / 60_000;
        assert_eq!(
            credential_checks(7, &account(limits), &demand(), 5, now),
            vec![
                Check::Cooldown {
                    key: "proxy:cooldown:7".into()
                },
                Check::Rate {
                    key: format!("proxy:rate:3:scrape:{window}"),
                    max: 500,
                    window_ms: 60_000
                },
                Check::Concurrency {
                    key: "proxy:conc:3:browser".into(),
                    max: 25,
                    ttl_ms: 35_000
                },
                Check::Quota {
                    key: "proxy:quota:3:2026-11".into(),
                    max: 100_000,
                    cost: 5
                },
            ]
        );
    }
}
