use std::sync::{Arc, Mutex};

use alloy::primitives::{Address, B256, address};
use alloy::signers::local::PrivateKeySigner;
use axum::{
    Json, Router,
    extract::{Request, State},
    middleware::{self, Next},
    response::Response,
    routing::get,
};
use rpc::{
    CLEARING_HOUSE_EIP712_NAME, CLEARING_HOUSE_EIP712_VERSION, CorePublicParameters,
    PAYMENT_PAYLOAD_VERSION,
};
use sdk_4mica::{ClearingParticipantRole, Client, ClientBuilder, GuaranteeStatus};
use serde_json::json;
use tokio::net::TcpListener;

const CYCLE_ID: B256 = B256::repeat_byte(0xaa);
const COUNTERPARTY: Address = address!("000000000000000000000000000000000000c0ed");

#[derive(Default)]
struct Seen {
    requests: Vec<String>,
    sdk_headers: Vec<String>,
}

async fn record(State(seen): State<Arc<Mutex<Seen>>>, request: Request, next: Next) -> Response {
    {
        let mut seen = seen.lock().unwrap();
        let uri = request.uri();
        seen.requests.push(
            uri.path_and_query()
                .map(|pq| pq.to_string())
                .unwrap_or_default(),
        );
        let header = request
            .headers()
            .get("x-4mica-sdk")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_string();
        seen.sdk_headers.push(header);
    }
    next.run(request).await
}

fn public_params() -> CorePublicParameters {
    CorePublicParameters {
        guarantee_signer: "0x0000000000000000000000000000000000005164".into(),
        contract_address: "0x00000000000000000000000000000000c04e4a1c".into(),
        guarantee_registry_address: "0x0000000000000000000000000000000000065e61".into(),
        clearing_house_address: "0x00000000000000000000000000000000c1ea4111".into(),
        ethereum_http_rpc_url: String::new(),
        eip712_name: CLEARING_HOUSE_EIP712_NAME.into(),
        eip712_version: CLEARING_HOUSE_EIP712_VERSION.into(),
        chain_id: 1337,
        supported_payment_payload_versions: vec![PAYMENT_PAYLOAD_VERSION],
        core_domain_separator: format!("0x{}", alloy::hex::encode(B256::repeat_byte(0x44))),
        validators: vec![],
    }
}

fn guarantee(counterparty_field: &str) -> serde_json::Value {
    json!({
        "guarantee_id": "0x01",
        counterparty_field: COUNTERPARTY.to_string(),
        "req_id": "7",
        "amount": "1000",
        "timestamp": 1_800_000_000u64,
        "status": "FINALIZED_PAYABLE",
    })
}

fn page(owner_field: &str, owner: &str, counterparty_field: &str) -> serde_json::Value {
    json!({
        "cycle_id": format!("{CYCLE_ID:#x}"),
        "cycle_id_text": "0xasset:1800000000",
        "asset_address": Address::ZERO.to_string(),
        owner_field: owner,
        "guarantees": [guarantee(counterparty_field)],
        "next_cursor": "next",
    })
}

async fn client() -> anyhow::Result<(Client<PrivateKeySigner>, Arc<Mutex<Seen>>)> {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let params = public_params();
    let router = Router::new()
        .route(
            "/core/public-params",
            get(move || {
                let params = params.clone();
                async move { Json(params) }
            }),
        )
        .route(
            "/core/participants/{participant}/positions",
            get(
                |axum::extract::Path(participant): axum::extract::Path<String>| async move {
                    Json(json!({
                        "participant": participant,
                        "positions": [{
                            "cycle_id": format!("{CYCLE_ID:#x}"),
                            "cycle_id_text": "0xasset:1800000000",
                            "asset_address": Address::ZERO.to_string(),
                            "role": "NET_CREDITOR",
                            "amount": "1000",
                            "gross_outgoing": "0",
                            "gross_incoming": "1000",
                            "payment_submission_deadline": 1_800_000_600u64,
                            "payment_finality_deadline": 1_800_001_200u64,
                            "commit_confirmed": true,
                        }],
                    }))
                },
            ),
        )
        .route(
            "/core/payers/{payer}/guarantees",
            get(
                |axum::extract::Path(payer): axum::extract::Path<String>| async move {
                    Json(page("payer", &payer, "recipient"))
                },
            ),
        )
        .route(
            "/core/recipients/{recipient}/guarantees",
            get(
                |axum::extract::Path(recipient): axum::extract::Path<String>| async move {
                    Json(page("recipient", &recipient, "payer"))
                },
            ),
        )
        .layer(middleware::from_fn_with_state(seen.clone(), record));

    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", listener.local_addr()?);
    tokio::spawn(async move {
        let _ = axum::serve(listener, router.into_make_service()).await;
    });

    let client = ClientBuilder::default()
        .rpc_url(url)
        .signer(PrivateKeySigner::random())
        .bearer_token("test-token")
        .build()?;
    let client = Client::connect(client).await?;
    seen.lock().unwrap().requests.clear();
    Ok((client, seen))
}

#[tokio::test]
async fn positions_are_the_signers() -> anyhow::Result<()> {
    let (client, seen) = client().await?;

    let positions = client.settlement.positions().await?;

    assert_eq!(positions.len(), 1);
    assert_eq!(positions[0].role, ClearingParticipantRole::NetCreditor);
    assert_eq!(positions[0].cycle_id_text, "0xasset:1800000000");
    assert_eq!(
        seen.lock().unwrap().requests,
        vec![format!(
            "/core/participants/{}/positions",
            client.signer_address()
        )]
    );
    Ok(())
}

#[tokio::test]
async fn list_issued_pages_the_signers_guarantees_as_payer() -> anyhow::Result<()> {
    let (client, seen) = client().await?;

    let page = client
        .payment
        .list_issued(CYCLE_ID, Some(10), Some("cursor".into()))
        .await?;

    assert_eq!(page.guarantees[0].recipient, COUNTERPARTY.to_string());
    assert_eq!(page.guarantees[0].status, GuaranteeStatus::FinalizedPayable);
    assert_eq!(page.next_cursor.as_deref(), Some("next"));
    assert_eq!(
        seen.lock().unwrap().requests,
        vec![format!(
            "/core/payers/{}/guarantees?cycle_id={CYCLE_ID:#x}&limit=10&after=cursor",
            client.signer_address()
        )]
    );
    Ok(())
}

#[tokio::test]
async fn list_received_pages_the_signers_guarantees_as_recipient() -> anyhow::Result<()> {
    let (client, seen) = client().await?;

    let page = client.payment.list_received(CYCLE_ID, None, None).await?;

    assert_eq!(page.guarantees[0].payer, COUNTERPARTY.to_string());
    assert_eq!(
        seen.lock().unwrap().requests,
        vec![format!(
            "/core/recipients/{}/guarantees?cycle_id={CYCLE_ID:#x}",
            client.signer_address()
        )]
    );
    Ok(())
}

#[tokio::test]
async fn every_request_names_this_crate_and_its_version() -> anyhow::Result<()> {
    let (client, seen) = client().await?;
    client.settlement.positions().await?;

    let expected = concat!("rust-sdk-4mica/", env!("CARGO_PKG_VERSION"));
    let headers = &seen.lock().unwrap().sdk_headers;
    assert!(headers.len() >= 2, "{headers:?}");
    assert!(headers.iter().all(|h| h == expected), "{headers:?}");
    Ok(())
}
