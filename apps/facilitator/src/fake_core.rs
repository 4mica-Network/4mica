use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use reqwest::Url;
use serde_json::{Value, json};

use crate::auth::AuthSession;

#[derive(Default)]
struct Counters {
    issued: AtomicUsize,
    valid_from: AtomicUsize,
    sign_ins: AtomicUsize,
    refreshes: AtomicUsize,
    rejected: AtomicUsize,
}

pub struct FakeCore {
    pub url: Url,
    counters: Arc<Counters>,
}

impl FakeCore {
    pub async fn start() -> Self {
        let counters = Arc::new(Counters::default());
        let router = Router::new()
            .route("/auth/nonce", post(nonce))
            .route("/auth/verify", post(sign_in))
            .route("/auth/refresh", post(refresh))
            .route("/core/guarantees", post(guarantee))
            .route(
                "/core/cycles/{cycle_id}/participants/{participant}/clearing-action",
                get(clearing_action),
            )
            .route("/core/participants/{participant}/positions", get(positions))
            .with_state(counters.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(listener, router).await });
        Self { url, counters }
    }

    pub fn session(&self) -> Arc<AuthSession> {
        let key = format!("0x{}", "11".repeat(32));
        Arc::new(AuthSession::try_new(self.url.clone(), &key, 60).unwrap())
    }

    pub fn rotate_signing_key(&self) {
        let issued = self.counters.issued.load(Ordering::SeqCst);
        self.counters.valid_from.store(issued + 1, Ordering::SeqCst);
    }

    pub fn reject_every_token(&self) {
        self.counters.valid_from.store(usize::MAX, Ordering::SeqCst);
    }

    pub fn sign_ins(&self) -> usize {
        self.counters.sign_ins.load(Ordering::SeqCst)
    }

    pub fn refreshes(&self) -> usize {
        self.counters.refreshes.load(Ordering::SeqCst)
    }

    pub fn rejected(&self) -> usize {
        self.counters.rejected.load(Ordering::SeqCst)
    }
}

fn tokens(counters: &Counters) -> Json<Value> {
    let n = counters.issued.fetch_add(1, Ordering::SeqCst) + 1;
    Json(json!({
        "access_token": format!("token-{n}"),
        "refresh_token": format!("refresh-{n}"),
        "expires_in": 900,
    }))
}

async fn nonce() -> Json<Value> {
    Json(json!({
        "nonce": "nonce",
        "siwe": {
            "domain": "core.test",
            "uri": "http://core.test",
            "chainId": 1,
            "statement": "Sign in",
            "expiration": "2100-01-01T00:00:00Z",
            "issuedAt": "2026-01-01T00:00:00Z",
        },
    }))
}

async fn sign_in(State(counters): State<Arc<Counters>>) -> Json<Value> {
    counters.sign_ins.fetch_add(1, Ordering::SeqCst);
    tokens(&counters)
}

async fn refresh(State(counters): State<Arc<Counters>>) -> Json<Value> {
    counters.refreshes.fetch_add(1, Ordering::SeqCst);
    tokens(&counters)
}

fn reject_stale_token(counters: &Counters, headers: &HeaderMap) -> Option<Response> {
    let number = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer token-"))
        .and_then(|n| n.parse::<usize>().ok());
    match number {
        Some(n) if n >= counters.valid_from.load(Ordering::SeqCst) => None,
        _ => {
            counters.rejected.fetch_add(1, Ordering::SeqCst);
            Some(
                (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({ "error": "invalid token" })),
                )
                    .into_response(),
            )
        }
    }
}

async fn guarantee(State(counters): State<Arc<Counters>>, headers: HeaderMap) -> Response {
    if let Some(rejection) = reject_stale_token(&counters, &headers) {
        return rejection;
    }
    Json(json!({ "receipt": "0x01", "signature": "0x02" })).into_response()
}

async fn clearing_action(State(counters): State<Arc<Counters>>, headers: HeaderMap) -> Response {
    if let Some(rejection) = reject_stale_token(&counters, &headers) {
        return rejection;
    }
    Json(json!({
        "contract_address": "0x00000000000000000000000000000000c1ea4111",
        "function_name": "claimNetCreditFor",
        "action": "claim_net_credit",
        "cycle_id": format!("0x{}", "aa".repeat(32)),
        "cycle_id_text": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000",
        "asset_address": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        "participant": "0x000000000000000000000000000000000000c0ed",
        "amount": "1000",
        "payable_value": "0",
        "proof": [],
    }))
    .into_response()
}

async fn positions(State(counters): State<Arc<Counters>>, headers: HeaderMap) -> Response {
    if let Some(rejection) = reject_stale_token(&counters, &headers) {
        return rejection;
    }
    Json(json!({
        "participant": "0x000000000000000000000000000000000000c0ed",
        "positions": [{
            "cycle_id": format!("0x{}", "aa".repeat(32)),
            "cycle_id_text": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000",
            "asset_address": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            "role": "NET_CREDITOR",
            "amount": "1000",
            "gross_outgoing": "0",
            "gross_incoming": "1000",
            "payment_submission_deadline": 1_800_000_000u64,
            "payment_finality_deadline": 1_800_003_600u64,
            "commit_confirmed": true,
        }],
    }))
    .into_response()
}
