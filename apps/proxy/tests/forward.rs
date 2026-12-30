use std::time::Duration;

use axum::Json;
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderMap, Method, StatusCode};
use axum::routing::{get, post};
use sea_orm::ActiveValue::Set;
use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, Database, EntityTrait, QueryFilter, QueryOrder, QuerySelect,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;

use entities::account::{Limits, Rate};
use entities::invocation::InvocationStatus;
use entities::{account, credential, invocation, seller};
use migration::{Migrator, MigratorTrait};
use proxy_4mica::capacity::Capacity;
use proxy_4mica::providers::{Auth, Jobs, Provider, Route};
use proxy_4mica::{App, router};

mod common;

fn fake(base_url: String) -> Provider {
    Provider {
        id: "fake",
        base_url,
        auth: Auth::Bearer,
        timeout: Duration::from_secs(5),
        cost_field: Some("/creditsUsed"),
        success_field: None,
        credit_price: 1,
        jobs: Some(Jobs {
            id_field: "/id",
            state_field: "/status",
            final_states: &["completed"],
        }),
        routes: vec![
            Route::new(Method::POST, "/v1/jobs", "jobs", None).starts_job(),
            Route::new(Method::GET, "/v1/jobs/", "jobs", None)
                .follows_job()
                .free(),
            Route::new(Method::POST, "/v1/unpriced", "unpriced", None).cost_field(None),
            Route::new(Method::POST, "/v1/", "echo", Some("slot")),
        ],
    }
}

async fn serve(router: axum::Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    url
}

#[tokio::test]
#[ignore = "needs Postgres and Valkey: set TEST_DATABASE_URL, and TEST_VALKEY_URL to a spare database"]
async fn forwards_and_enforces_capacity() {
    let db = Database::connect(std::env::var("TEST_DATABASE_URL").unwrap())
        .await
        .unwrap();
    Migrator::up(&db, None).await.unwrap();
    let capacity = Capacity::connect(common::valkey_url()).await.unwrap();

    let run = chrono::Utc::now().timestamp_micros().to_string();
    let job_id = format!("job-{run}");
    let upstream = serve(
        axum::Router::new()
            .route(
                "/v1/echo",
                post(|headers: HeaderMap, body: String| async move {
                    Json(
                        json!({ "auth": headers["authorization"].to_str().unwrap(), "body": body, "creditsUsed": 1 }),
                    )
                }),
            )
            .route(
                "/v1/jobs",
                post({
                    let job_id = job_id.clone();
                    || async move { Json(json!({ "id": job_id })) }
                }),
            )
            .route(
                "/v1/jobs/{id}",
                get(|| async { Json(json!({ "status": "completed", "creditsUsed": 1 })) }),
            )
            .route("/v1/unpriced", post(|| async { "no cost here" }))
            .route(
                "/v1/busy",
                post(|| async {
                    (
                        StatusCode::TOO_MANY_REQUESTS,
                        [(RETRY_AFTER, "30")],
                        "slow down",
                    )
                }),
            ),
    )
    .await;

    let token = format!("token-{run}");
    seller::ActiveModel {
        name: Set(format!("seller-{run}")),
        token_hash: Set(hex::encode(Sha256::digest(token.as_bytes()))),
        ..Default::default()
    }
    .insert(&db)
    .await
    .unwrap();
    account::Entity::update_many()
        .col_expr(account::Column::Enabled, Expr::value(false))
        .filter(account::Column::Provider.eq("fake"))
        .exec(&db)
        .await
        .unwrap();
    let account = account::ActiveModel {
        provider: Set("fake".into()),
        name: Set(format!("account-{run}")),
        limits: Set(Limits {
            rates: [(
                "echo".into(),
                vec![Rate {
                    max: 3,
                    per_secs: 60,
                }],
            )]
            .into(),
            concurrency: [("slot".into(), 5)].into(),
            monthly_quota: Some(100),
        }),
        // 100 credits for a cent: 100 micro-USD each.
        price_cents: Set(1),
        ..Default::default()
    }
    .insert(&db)
    .await
    .unwrap()
    .id;
    credential::ActiveModel {
        account_id: Set(account),
        key_env: Set("PROXY_TEST_KEY".into()),
        ..Default::default()
    }
    .insert(&db)
    .await
    .unwrap();
    // SAFETY: set before the proxy starts; no other thread reads the environment yet.
    unsafe { std::env::set_var("PROXY_TEST_KEY", "secret") };

    let proxy = serve(router(App {
        db: db.clone(),
        capacity: capacity.clone(),
        providers: [("fake", fake(upstream))].into(),
        http: reqwest::Client::new(),
        payer_rate_per_minute: 60,
    }))
    .await;

    let http = reqwest::Client::new();
    let call = |path: &str, id: &str| {
        http.post(format!("{proxy}/fake{path}"))
            .bearer_auth(&token)
            .header("x-invocation-id", format!("{id}-{run}"))
            .header("x-payer", format!("payer-{run}"))
            .header("x-max-cost", "200")
            .body("hello")
            .send()
    };

    let unauthenticated = http
        .post(format!("{proxy}/fake/v1/echo"))
        .send()
        .await
        .unwrap();
    assert_eq!(unauthenticated.status(), StatusCode::UNAUTHORIZED);

    let ok = call("/v1/echo", "a").await.unwrap();
    assert_eq!(ok.status(), StatusCode::OK);
    assert_eq!(ok.headers()["x-proxy-cost"], "100");
    assert_eq!(
        serde_json::from_str::<Value>(&ok.text().await.unwrap()).unwrap(),
        json!({ "auth": "Bearer secret", "body": "hello", "creditsUsed": 1 })
    );

    let uncapped = http
        .post(format!("{proxy}/fake/v1/echo"))
        .bearer_auth(&token)
        .header("x-invocation-id", format!("u-{run}"))
        .header("x-payer", format!("payer-{run}"))
        .send()
        .await
        .unwrap();
    assert_eq!(uncapped.status(), StatusCode::BAD_REQUEST);

    assert_eq!(
        call("/v1/echo", "a").await.unwrap().status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        call("/v1/nope", "x").await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    let unsupported = http
        .get(format!("{proxy}/fake/v2/anything"))
        .bearer_auth(&token)
        .header("x-invocation-id", format!("n-{run}"))
        .header("x-payer", format!("payer-{run}"))
        .header("x-max-cost", "200")
        .send()
        .await
        .unwrap();
    assert_eq!(unsupported.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        serde_json::from_str::<Value>(&unsupported.text().await.unwrap()).unwrap()["code"],
        "unsupported_endpoint"
    );
    let too_low = http
        .post(format!("{proxy}/fake/v1/echo"))
        .bearer_auth(&token)
        .header("x-invocation-id", format!("z-{run}"))
        .header("x-payer", format!("payer-{run}"))
        .header("x-max-cost", "0")
        .send()
        .await
        .unwrap();
    assert_eq!(too_low.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        serde_json::from_str::<Value>(&too_low.text().await.unwrap()).unwrap()["code"],
        "budget_too_low"
    );

    let started = call("/v1/jobs", "j").await.unwrap();
    assert_eq!(started.status(), StatusCode::OK);
    assert_eq!(started.headers()["x-proxy-cost"], "200");
    let poll = |job: &str, id: &str| {
        http.get(format!("{proxy}/fake/v1/jobs/{job}"))
            .bearer_auth(&token)
            .header("x-invocation-id", format!("{id}-{run}"))
            .header("x-payer", format!("payer-{run}"))
            .header("x-max-cost", "0")
            .send()
    };
    for id in ["p1", "p2"] {
        let polled = poll(&job_id, id).await.unwrap();
        assert_eq!(polled.status(), StatusCode::OK);
        assert_eq!(polled.headers()["x-proxy-cost"], "0");
        assert_eq!(polled.headers()["x-proxy-job-cost"], "100");
    }
    assert_eq!(
        poll("unknown", "p3").await.unwrap().status(),
        StatusCode::NOT_FOUND
    );

    let unpriced = call("/v1/unpriced", "r").await.unwrap();
    assert_eq!(unpriced.headers()["x-proxy-cost"], "200");
    let report = |id: &str, token: &str| {
        http.post(format!("{proxy}/invocations/{id}-{run}/cost"))
            .bearer_auth(token)
            .header("content-type", "application/json")
            .body(r#"{ "cost": 500 }"#)
            .send()
    };
    assert_eq!(
        report("r", "wrong").await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    let other = format!("other-{run}");
    seller::ActiveModel {
        name: Set(other.clone()),
        token_hash: Set(hex::encode(Sha256::digest(other.as_bytes()))),
        ..Default::default()
    }
    .insert(&db)
    .await
    .unwrap();
    assert_eq!(
        report("r", &other).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    // The reported cost (500) can be higher than the cap (200).
    assert_eq!(
        report("r", &token).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        report("r", &token).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    // The provider returned a cost for this call, so the seller can't report one.
    assert_eq!(
        report("a", &token).await.unwrap().status(),
        StatusCode::CONFLICT
    );

    let busy = call("/v1/busy", "b").await.unwrap();
    assert_eq!(busy.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(busy.headers()["x-proxy-cost"], "0");
    assert_eq!(busy.text().await.unwrap(), "slow down");

    let cooling = call("/v1/echo", "c").await.unwrap();
    assert_eq!(cooling.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(!cooling.headers().contains_key("x-proxy-cost"));
    let retry_after = cooling.headers()["retry-after"]
        .to_str()
        .unwrap()
        .to_owned();
    let refusal: Value = serde_json::from_str(&cooling.text().await.unwrap()).unwrap();
    assert_eq!(refusal["code"], "capacity_exhausted");
    assert_eq!(refusal["retry_after"].to_string(), retry_after);

    let statuses: Vec<(InvocationStatus, Option<i64>)> = invocation::Entity::find()
        .select_only()
        .columns([invocation::Column::Status, invocation::Column::Cost])
        .filter(
            invocation::Column::Id.is_in(["a", "b", "c", "j", "r"].map(|id| format!("{id}-{run}"))),
        )
        .order_by_asc(invocation::Column::Id)
        .into_tuple()
        .all(&db)
        .await
        .unwrap();
    assert_eq!(
        statuses,
        vec![
            (InvocationStatus::Succeeded, Some(1)),
            (InvocationStatus::Rejected, Some(0)),
            (InvocationStatus::Rejected, None),
            (InvocationStatus::Succeeded, Some(1)),
            (InvocationStatus::Succeeded, Some(5)),
        ]
    );

    let quota_key = format!(
        "proxy:quota:{account}:{}",
        chrono::Utc::now().format("%Y-%m")
    );
    let mut conn = redis::Client::open(common::valkey_url())
        .unwrap()
        .get_multiplexed_async_connection()
        .await
        .unwrap();
    let used: u64 = redis::cmd("GET")
        .arg(quota_key)
        .query_async(&mut conn)
        .await
        .unwrap();
    // echo 1 + job 1 (reserved 2) + reported cost 5.
    assert_eq!(used, 7);
}
