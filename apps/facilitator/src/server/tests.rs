use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use alloy::primitives::B256;
use alloy::signers::SignerSync;
use alloy::signers::local::PrivateKeySigner;
use alloy::sol_types::Eip712Domain;
use async_trait::async_trait;
use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use rpc::{Guarantee, GuaranteeReceipt, PaymentRequest, PaymentRequestPayload};
use sdk_4mica::{Address, U256};
use serde::Serialize;
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::exact::ExactService;
use crate::issuer::{GuaranteeIssuer, IssueError};
use crate::limits::{SponsorGuard, SponsorLimits};
use crate::verifier::ReceiptValidator;

use super::handlers::{build_live_router, build_router, first_accepted};
use super::model::{
    PayResponse, PaymentRequirements, SettleRequest, SettleResponse, SupportedKind, VerifyRequest,
    VerifyResponse, X402PaymentPayload,
};
use super::state::{
    AppState, FourMicaHandler, LiveState, SharedState, SponsorGuards, ValidationError,
};

#[tokio::test]
async fn verify_endpoint_accepts_valid_payload() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = VerifyRequest {
        x402_version: Some(1),
        payment_payload: payment_payload_v1("10"),
        payment_requirements: sample_requirements(),
    };

    let response = router
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.is_valid);
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 0);
}

#[tokio::test]
async fn verify_accepts_payload_without_top_level_version() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = VerifyRequest {
        x402_version: None,
        payment_payload: payment_payload_v1("10"),
        payment_requirements: sample_requirements(),
    };

    let response = router
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.is_valid);
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 0);
}

#[tokio::test]
async fn verify_accepts_duplicate_payloads() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = VerifyRequest {
        x402_version: Some(1),
        payment_payload: payment_payload_v1("10"),
        payment_requirements: sample_requirements(),
    };

    // First verification performs only preflight validation.
    let response = router
        .clone()
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.is_valid);

    // Second verification with the same payload succeeds without calling downstream services.
    let response = router
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.is_valid);
    assert_eq!(issuer.issue_calls(), 0);
}

#[tokio::test]
async fn verify_endpoint_accepts_v2_payload() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = VerifyRequest {
        x402_version: Some(2),
        payment_payload: payment_payload_v2("10"),
        payment_requirements: sample_requirements_v2("10"),
    };

    let response = router
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.is_valid);
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 0);
}

/// Payloads that name the fixture payer but are not signed by it: junk, another key, and the
/// payer's own signature over different terms. Each is paired with both x402 envelopes.
fn forged_payments() -> Vec<(&'static str, X402PaymentPayload, PaymentRequirements)> {
    let recipient = format!("{:#x}", recipient_address());
    let asset = format!("{:#x}", asset_address());
    let payment = payload_json(&recipient, &asset, "10");
    let signatures = [
        ("junk", json!("0x1111")),
        (
            "another key",
            signed_with(&PrivateKeySigner::random(), payment.clone())["signature"].clone(),
        ),
        (
            "other terms",
            signed(payload_json(&recipient, &asset, "11"))["signature"].clone(),
        ),
    ];

    let mut cases = Vec::new();
    for (label, signature) in signatures {
        for (payment_payload, requirements) in [
            (payment_payload_v1("10"), sample_requirements()),
            (payment_payload_v2("10"), sample_requirements_v2("10")),
        ] {
            let mut forged = serde_json::to_value(payment_payload).unwrap();
            forged["payload"]["signature"] = signature.clone();
            cases.push((
                label,
                serde_json::from_value(forged).expect("forged payload"),
                requirements,
            ));
        }
    }
    cases
}

/// Regression for #115: `/verify` used to answer `isValid: true` for any payer named in the
/// payload, so a seller would serve the resource on a forged payment.
#[tokio::test]
async fn verify_rejects_a_payment_not_signed_by_its_payer() {
    for (label, payment_payload, payment_requirements) in forged_payments() {
        let issuer = Arc::new(MockIssuer::success());
        let state = test_state(Arc::new(MockVerifier::success()), issuer.clone());

        let response = post_verify(
            state,
            &VerifyRequest {
                x402_version: Some(payment_payload.x402_version()),
                payment_payload,
                payment_requirements,
            },
        )
        .await;

        assert!(!response.is_valid, "{label}: forged payment was accepted");
        assert_eq!(
            response.invalid_reason.as_deref(),
            Some("invalid_payload"),
            "{label}"
        );
        assert_eq!(response.payer, None, "{label}");
        assert_eq!(issuer.issue_calls(), 0, "{label}");
    }
}

/// `/settle` refuses the same forgeries itself rather than leaving it to core.
#[tokio::test]
async fn settle_rejects_a_payment_not_signed_by_its_payer_before_asking_core() {
    for (label, payment_payload, payment_requirements) in forged_payments() {
        let issuer = Arc::new(MockIssuer::success());
        let router = build_router(test_state(
            Arc::new(MockVerifier::success()),
            issuer.clone(),
        ));
        let request = SettleRequest {
            x402_version: Some(payment_payload.x402_version()),
            payment_payload,
            payment_requirements,
        };

        let response = router
            .oneshot(post_json("/settle", &request))
            .await
            .unwrap();

        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: SettleResponse = serde_json::from_slice(&body).unwrap();
        assert!(!payload.success, "{label}: forged payment was settled");
        assert_eq!(
            payload.error_reason.as_deref(),
            Some("invalid_payload"),
            "{label}"
        );
        assert_eq!(issuer.issue_calls(), 0, "{label}");
    }
}

#[tokio::test]
async fn settle_endpoint_returns_receipt() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(1),
        payment_payload: payment_payload_v1("10"),
        payment_requirements: sample_requirements(),
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: SettleResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.success);
    assert!(
        payload
            .extra
            .as_ref()
            .is_some_and(|extra| extra.receipt.is_some())
    );
    assert!(payload.transaction.is_empty());
    assert_eq!(payload.network, "eip155:11155111");
    assert_eq!(verifier.verify_calls(), 1);
    assert_eq!(issuer.issue_calls(), 1);
}

#[tokio::test]
async fn settle_accepts_payload_without_top_level_version() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: None,
        payment_payload: payment_payload_v2("10"),
        payment_requirements: sample_requirements_v2("10"),
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: SettleResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.success);
    assert!(
        payload
            .extra
            .as_ref()
            .is_some_and(|extra| extra.receipt.is_some())
    );
    assert!(payload.transaction.is_empty());
    assert_eq!(payload.network, "eip155:11155111");
    assert_eq!(verifier.verify_calls(), 1);
    assert_eq!(issuer.issue_calls(), 1);
}

#[tokio::test]
async fn settle_endpoint_accepts_v2_payload() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(2),
        payment_payload: payment_payload_v2("10"),
        payment_requirements: sample_requirements_v2("10"),
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: SettleResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.success);
    assert!(
        payload
            .extra
            .as_ref()
            .is_some_and(|extra| extra.receipt.is_some())
    );
    assert!(payload.transaction.is_empty());
    assert_eq!(payload.network, "eip155:11155111");
    assert_eq!(verifier.verify_calls(), 1);
    assert_eq!(issuer.issue_calls(), 1);
}

#[tokio::test]
async fn settle_endpoint_accepts_v2_payload_with_checksum_addresses() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(2),
        payment_payload: payment_payload_v2("10"),
        payment_requirements: sample_requirements_v2("10"),
    };
    let mut request_json = serde_json::to_value(request_body).unwrap();
    request_json["paymentPayload"]["payload"]["payload"]["user_address"] =
        json!(payer().address().to_checksum(None));
    request_json["paymentPayload"]["payload"]["payload"]["recipient_address"] =
        json!("0x1111111111111111111111111111111111111111");
    request_json["paymentPayload"]["payload"]["payload"]["asset_address"] =
        json!("0x2222222222222222222222222222222222222222");

    let response = router
        .oneshot(post_json("/settle", &request_json))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: SettleResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.success);
    assert!(
        payload
            .extra
            .as_ref()
            .is_some_and(|extra| extra.receipt.is_some())
    );
    assert_eq!(verifier.verify_calls(), 1);
    assert_eq!(issuer.issue_calls(), 1);
}

#[tokio::test]
async fn supported_endpoint_returns_configured_kind() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier, issuer);
    let router = build_router(state);

    let response = router
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/supported")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    let kinds = payload["kinds"].as_array().expect("kinds array");
    assert!(
        kinds
            .iter()
            .any(|k| k["scheme"] == "4mica-credit" && k["network"] == "eip155:11155111")
    );
}

#[tokio::test]
async fn supported_includes_exact_when_available() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let handler = FourMicaHandler::new(
        "4mica-credit".into(),
        "eip155:11155111".into(),
        verifier as Arc<dyn ReceiptValidator>,
        issuer as Arc<dyn GuaranteeIssuer>,
        payment_domain(),
        vec![TEST_VALIDATOR.into()],
    );
    let exact = Arc::new(MockExact::new());
    let state = AppState::new(
        vec![handler],
        Some(exact.clone() as Arc<dyn ExactService>),
        Vec::new(),
        Vec::new(),
        default_guards(),
    );
    let router = build_router(Arc::new(state));

    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/supported")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    let kinds = payload["kinds"].as_array().expect("kinds array");
    assert_eq!(kinds.len(), 3);
    assert!(kinds.iter().any(|k| k["scheme"] == "4mica-credit"));
    assert!(kinds.iter().any(|k| k["scheme"] == "exact"));
}

#[tokio::test]
async fn supported_includes_v2_kind() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier, issuer);
    let router = build_router(state);

    let response = router
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/supported")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    let kinds = payload["kinds"].as_array().expect("kinds array");
    assert!(kinds.iter().any(|k| {
        k["scheme"] == "4mica-credit" && k["network"] == "eip155:11155111" && k["x402Version"] == 2
    }));
}

#[tokio::test]
async fn health_endpoint_returns_ok() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier, issuer);
    let router = build_router(state);

    let response = router
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["status"], "ok");
}

#[tokio::test]
async fn verify_rejects_mismatched_versions() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = VerifyRequest {
        x402_version: Some(99),
        payment_payload: payment_payload_v1("10"),
        payment_requirements: sample_requirements(),
    };

    let response = router
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(!payload.is_valid);
    assert_eq!(payload.invalid_reason.as_deref(), Some("invalid_payload"));
    let message = payload.invalid_message.expect("message");
    assert!(message.contains("does not match paymentPayload x402Version"));
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 0);
}

#[tokio::test]
async fn verify_rejects_mismatched_amount() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let mut requirements = sample_requirements();
    requirements.max_amount_required = "11".into();

    let request_body = VerifyRequest {
        x402_version: Some(1),
        payment_payload: payment_payload_v1("10"),
        payment_requirements: requirements,
    };

    let response = router
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(!payload.is_valid);
    assert_eq!(
        payload.invalid_reason.as_deref(),
        Some("invalid_4mica_credit_amount_mismatch")
    );
    let message = payload.invalid_message.expect("message");
    assert!(message.contains("payment amount"));
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 0);
}

#[tokio::test]
async fn verify_rejects_v2_mismatched_amount() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = VerifyRequest {
        x402_version: Some(2),
        payment_payload: payment_payload_v2("10"),
        payment_requirements: sample_requirements_v2("11"),
    };

    let response = router
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(!payload.is_valid);
    assert_eq!(
        payload.invalid_reason.as_deref(),
        Some("invalid_4mica_credit_amount_mismatch")
    );
    let message = payload.invalid_message.expect("message");
    assert!(message.contains("payment amount"));
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 0);
}
/// A payer must not be able to hand a resource server a validation-gated guarantee when the
/// server asked for an ungated one — the server would be holding credit that is not payable until
/// some validator it never named approves it.
#[tokio::test]
async fn verify_rejects_validation_the_requirements_did_not_ask_for() {
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(Arc::new(MockVerifier::success()), issuer.clone());

    let response = post_verify(
        state,
        &VerifyRequest {
            x402_version: Some(2),
            payment_payload: payment_payload_v2_validated("10", TEST_VALIDATOR),
            payment_requirements: sample_requirements_v2("10"),
        },
    )
    .await;

    assert_rejected_because(&response, "requirements ask for no validation");
    assert_eq!(
        response.invalid_reason.as_deref(),
        Some("invalid_4mica_credit_validation_mismatch")
    );
    assert_eq!(issuer.issue_calls(), 0);
}

/// The mirror case: the server gated the payment, the payer signed an ungated claim.
#[tokio::test]
async fn verify_rejects_missing_validation_the_requirements_asked_for() {
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(Arc::new(MockVerifier::success()), issuer.clone());

    let response = post_verify(
        state,
        &VerifyRequest {
            x402_version: Some(2),
            payment_payload: payment_payload_v2("10"),
            payment_requirements: requirements_gated_on(json!({
                "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT
            })),
        },
    )
    .await;

    assert_rejected_because(&response, "payment carries none");
    assert_eq!(issuer.issue_calls(), 0);
}

#[tokio::test]
async fn verify_rejects_mismatched_validator() {
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(Arc::new(MockVerifier::success()), issuer.clone());

    let response = post_verify(
        state,
        &VerifyRequest {
            x402_version: Some(2),
            payment_payload: payment_payload_v2_validated("10", TEST_VALIDATOR),
            payment_requirements: requirements_gated_on(json!({
                "validator": "https://other-validator.example", "subject": TEST_SUBJECT
            })),
        },
    )
    .await;

    assert_rejected_because(&response, "payment validator");
    assert_eq!(issuer.issue_calls(), 0);
}

/// Core rejects guarantees naming a validator outside its allowlist, so the facilitator declines
/// before spending a round trip on it. Requirement and claim agree here — only core disagrees.
#[tokio::test]
async fn verify_rejects_a_validator_core_has_not_whitelisted() {
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(Arc::new(MockVerifier::success()), issuer.clone());
    let rogue = "https://rogue-validator.example";

    let response = post_verify(
        state,
        &VerifyRequest {
            x402_version: Some(2),
            payment_payload: payment_payload_v2_validated("10", rogue),
            payment_requirements: requirements_gated_on(
                json!({ "validator": rogue, "subject": TEST_SUBJECT }),
            ),
        },
    )
    .await;

    assert_rejected_because(&response, "not whitelisted by core");
    assert_eq!(
        response.invalid_reason.as_deref(),
        Some("invalid_4mica_credit_validator_not_allowed")
    );
    assert_eq!(issuer.issue_calls(), 0);
}

#[tokio::test]
async fn verify_accepts_validation_matching_the_requirements() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );

    let response = post_verify(
        state,
        &VerifyRequest {
            x402_version: Some(2),
            payment_payload: payment_payload_v2_validated("10", TEST_VALIDATOR),
            payment_requirements: requirements_gated_on(json!({
                "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT
            })),
        },
    )
    .await;

    assert!(response.is_valid, "reason: {:?}", response.invalid_reason);
}

/// A malformed `extra.validation` must be an error, never a fall-through to "ungated".
///
/// Every case here is paired with an *ungated* payload, so a parser that swallowed the error
/// would answer `isValid: true` — the silent downgrade this guards against. A server typo would
/// then hand out immediately-payable credit it meant to gate.
#[tokio::test]
async fn verify_rejects_malformed_validation_requirements() {
    let cases = [
        (json!(5), "extra.validation must be an object"),
        (
            json!({ "subject": TEST_SUBJECT }),
            "extra.validation.validator is required",
        ),
        (
            json!({ "validator": TEST_VALIDATOR }),
            "extra.validation.subject is required",
        ),
        (
            json!({ "validator": TEST_VALIDATOR, "subject": "0xdeadbeef" }),
            "subject must be a bytes32",
        ),
        (
            json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT, "deadline": "soon" }),
            "deadline must be a unix timestamp",
        ),
        (
            json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT, "params": 7 }),
            "params must be a hex string",
        ),
    ];

    for (validation, expected) in cases {
        let issuer = Arc::new(MockIssuer::success());
        let state = test_state(Arc::new(MockVerifier::success()), issuer.clone());

        let response = post_verify(
            state,
            &VerifyRequest {
                x402_version: Some(2),
                payment_payload: payment_payload_v2("10"),
                payment_requirements: requirements_gated_on(validation.clone()),
            },
        )
        .await;

        assert!(
            !response.is_valid,
            "malformed validation {validation} was silently accepted as ungated"
        );
        assert_rejected_because(&response, expected);
        assert_eq!(issuer.issue_calls(), 0);
    }
}

/// An explicit `null` is the one non-object `validation` that means "ungated" rather than
/// "malformed", so a server may null the field out without tripping the check above.
#[tokio::test]
async fn verify_treats_a_null_validation_requirement_as_ungated() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );

    let response = post_verify(
        state,
        &VerifyRequest {
            x402_version: Some(2),
            payment_payload: payment_payload_v2("10"),
            payment_requirements: requirements_gated_on(Value::Null),
        },
    )
    .await;

    assert!(response.is_valid, "reason: {:?}", response.invalid_reason);
}

/// `deadline` and `params` are as much a part of the gate as the validator is: a payer who signs
/// a later deadline, or acceptance params the server never set, has agreed to different terms.
#[tokio::test]
async fn verify_rejects_a_validation_differing_only_in_deadline_or_params() {
    let cases = [
        (
            json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT, "deadline": 4_000_000_000u64 }),
            json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT, "deadline": 4_100_000_000u64 }),
            "deadline",
        ),
        (
            json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT, "params": "0xabcd" }),
            json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT, "params": "0xbeef" }),
            "params do not match",
        ),
        // A signed requirement that simply omits what the server asked for must fail too.
        (
            json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT, "deadline": 4_000_000_000u64 }),
            json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT }),
            "deadline",
        ),
    ];

    for (required, signed, expected) in cases {
        let issuer = Arc::new(MockIssuer::success());
        let state = test_state(Arc::new(MockVerifier::success()), issuer.clone());

        let response = post_verify(
            state,
            &VerifyRequest {
                x402_version: Some(2),
                payment_payload: payment_payload_v2_inner("10", Some(signed.clone())),
                payment_requirements: requirements_gated_on(required.clone()),
            },
        )
        .await;

        assert!(
            !response.is_valid,
            "signed {signed} was accepted against required {required}"
        );
        assert_rejected_because(&response, expected);
        assert_eq!(issuer.issue_calls(), 0);
    }
}

/// The positive counterpart to the two tests above: with every optional field populated and
/// matching, verification passes — so those rejections are the comparison working, not the
/// fixture failing to parse.
#[tokio::test]
async fn verify_accepts_a_validation_matching_on_every_optional_field() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let validation = json!({
        "validator": TEST_VALIDATOR,
        "subject": TEST_SUBJECT,
        "deadline": 4_000_000_000u64,
        "params": "0xabcd"
    });

    let response = post_verify(
        state,
        &VerifyRequest {
            x402_version: Some(2),
            payment_payload: payment_payload_v2_inner("10", Some(validation.clone())),
            payment_requirements: requirements_gated_on(validation),
        },
    )
    .await;

    assert!(response.is_valid, "reason: {:?}", response.invalid_reason);
}

#[tokio::test]
async fn a_validation_deadline_that_has_passed_is_refused_before_core() {
    let validation =
        json!({ "validator": TEST_VALIDATOR, "subject": TEST_SUBJECT, "deadline": 1u64 });
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(Arc::new(MockVerifier::success()), issuer.clone());

    let response = post_verify(
        state.clone(),
        &VerifyRequest {
            x402_version: Some(2),
            payment_payload: payment_payload_v2_inner("10", Some(validation.clone())),
            payment_requirements: requirements_gated_on(validation.clone()),
        },
    )
    .await;
    assert_rejected_because(&response, "has passed");
    assert_eq!(
        response.invalid_reason.as_deref(),
        Some("invalid_payment_requirements")
    );

    let settle = SettleRequest {
        x402_version: Some(2),
        payment_payload: payment_payload_v2_inner("10", Some(validation.clone())),
        payment_requirements: requirements_gated_on(validation),
    };
    let response = build_router(state)
        .oneshot(post_json("/settle", &settle))
        .await
        .unwrap();
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "invalid_payment_requirements");
    assert_eq!(issuer.issue_calls(), 0);
}

#[tokio::test]
async fn settle_propagates_issue_errors() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::failing());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(1),
        payment_payload: payment_payload_v1("10"),
        payment_requirements: sample_requirements(),
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["success"], false);
    assert!(
        payload["errorMessage"]
            .as_str()
            .unwrap()
            .contains("issue failure")
    );
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 1);
}

/// A failed settlement names the network the request was for, whichever network is configured
/// first and whether or not this facilitator serves the one asked for.
#[tokio::test]
async fn a_failed_settle_reports_the_network_of_the_request() {
    const BASE_SEPOLIA: &str = "eip155:84532";
    const NOT_SERVED: &str = "eip155:1";
    let state = Arc::new(state_serving(&["eip155:11155111", BASE_SEPOLIA]));

    for (network, reason) in [
        (BASE_SEPOLIA, "invalid_4mica_credit_amount_mismatch"),
        (NOT_SERVED, "invalid_network"),
    ] {
        let mut requirements = sample_requirements();
        requirements.network = network.into();
        requirements.max_amount_required = "11".into();
        let request_body = SettleRequest {
            x402_version: Some(1),
            payment_payload: payment_payload_v1_with_scheme("4mica-credit", network, "10"),
            payment_requirements: requirements,
        };

        let response = build_router(state.clone())
            .oneshot(post_json("/settle", &request_body))
            .await
            .unwrap();
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&body).unwrap();

        assert_eq!(payload["success"], false);
        assert_eq!(payload["errorReason"], reason);
        assert_eq!(payload["network"], network);
    }
}

/// Core's refusal reaches the seller with its code and details intact, so the payer can act on
/// it: checkpoint, re-sign for another cycle, or deposit.
#[tokio::test]
async fn settle_passes_on_cores_error_code() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::refusing(
        "CHECKPOINT_REQUIRED",
        json!({ "uncheckpointed": 64, "max_uncheckpointed": 64 }),
    ));
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(2),
        payment_payload: payment_payload_v2("10"),
        payment_requirements: sample_requirements_v2("10"),
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(
        payload["errorReason"],
        "invalid_4mica_credit_checkpoint_required"
    );
    assert_eq!(payload["extra"]["details"]["uncheckpointed"], 64);
    assert!(payload["extra"]["receipt"].is_null());
    assert_eq!(verifier.verify_calls(), 0);
}

/// A genuine receipt for some other payment must not be passed to the seller as this one's.
#[tokio::test]
async fn settle_rejects_a_receipt_for_another_payment() {
    let mut other = sample_payload();
    let PaymentRequestPayload::V1(inner) = &mut other;
    inner.amount = U256::from(11);
    let verifier = Arc::new(MockVerifier::with_guarantee(guarantee_for(&other)));
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(2),
        payment_payload: payment_payload_v2("10"),
        payment_requirements: sample_requirements_v2("10"),
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["success"], false);
    assert!(
        payload["errorMessage"]
            .as_str()
            .unwrap()
            .contains("receipt amount"),
        "{payload}"
    );
    assert!(payload["extra"]["receipt"].is_null());
}

#[tokio::test]
async fn settle_propagates_receipt_errors() {
    let verifier = Arc::new(MockVerifier::failing());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(1),
        payment_payload: payment_payload_v1("10"),
        payment_requirements: sample_requirements(),
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorMessage"].as_str(), Some("verify failure"));
    assert_eq!(verifier.verify_calls(), 1);
    assert_eq!(issuer.issue_calls(), 1);
}

#[tokio::test]
async fn settle_rejects_mismatched_versions() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(99),
        payment_payload: payment_payload_v1("10"),
        payment_requirements: sample_requirements(),
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["success"], false);
    assert!(
        payload["errorMessage"]
            .as_str()
            .unwrap()
            .contains("does not match paymentPayload x402Version")
    );
    assert!(payload["extra"]["receipt"].is_null());
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 0);
}

/// x402Version lives in the payload's type (`X402Version<N>`), so a version outside {1, 2} cannot
/// even be deserialized — it is rejected before any handler sees it.
#[tokio::test]
async fn settle_rejects_an_out_of_range_x402_version() {
    let verifier = Arc::new(MockVerifier::success());
    let issuer = Arc::new(MockIssuer::success());
    let state = test_state(verifier.clone(), issuer.clone());
    let router = build_router(state);

    let mut body = serde_json::to_value(SettleRequest {
        x402_version: Some(2),
        payment_payload: payment_payload_v2("10"),
        payment_requirements: sample_requirements_v2("10"),
    })
    .expect("serialize settle request");
    body["paymentPayload"]["x402Version"] = json!(3);

    let response = router.oneshot(post_json("/settle", &body)).await.unwrap();

    assert!(
        response.status().is_client_error(),
        "expected a client error, got {}",
        response.status()
    );
    assert_eq!(verifier.verify_calls(), 0);
    assert_eq!(issuer.issue_calls(), 0);
}

fn default_guards() -> SponsorGuards {
    SponsorGuards {
        deposit: SponsorGuard::new(SponsorLimits::default()),
        withdraw: SponsorGuard::new(SponsorLimits::default()),
        claim: SponsorGuard::new(SponsorLimits::default()),
        pay: SponsorGuard::new(SponsorLimits::default()),
    }
}

fn test_state(verifier: Arc<MockVerifier>, issuer: Arc<MockIssuer>) -> SharedState {
    let handler = FourMicaHandler::new(
        "4mica-credit".into(),
        "eip155:11155111".into(),
        verifier.clone() as Arc<dyn ReceiptValidator>,
        issuer.clone() as Arc<dyn GuaranteeIssuer>,
        payment_domain(),
        vec![TEST_VALIDATOR.into()],
    );
    Arc::new(AppState::new(
        vec![handler],
        None,
        Vec::new(),
        Vec::new(),
        default_guards(),
    ))
}

// ── gasless deposit ─────────────────────────────────────────────────────────
//
// These cover the paths that resolve before any chain access. Everything past that point —
// signature recovery, balance, simulation — needs a live node and belongs in the anvil-backed
// e2e suite; `deposit.rs`'s own unit tests cover the digest and recovery arithmetic.

fn deposit_body(asset_transfer_method: Option<&str>) -> Value {
    let mut body = json!({
        "asset": "0x2222222222222222222222222222222222222222",
        "amount": "1000000",
        "authorization": {
            "from": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "validAfter": "0x0",
            "validBefore": "0x77359400",
            "nonce": "0x4242424242424242424242424242424242424242424242424242424242424242",
            "v": 27,
            "r": "0x1111111111111111111111111111111111111111111111111111111111111111",
            "s": "0x2222222222222222222222222222222222222222222222222222222222222222"
        }
    });
    if let Some(method) = asset_transfer_method {
        body["assetTransferMethod"] = json!(method);
    }
    body
}

// ── gasless withdrawal ──────────────────────────────────────────────────────
//
// Same scope as the deposit handler tests: everything up to the first chain access. Signature
// recovery, the nonce check and the simulation need a live node and belong in the e2e suite;
// `withdraw.rs`'s own unit tests cover the window arithmetic and the dedup key.

fn withdraw_request_body() -> Value {
    json!({
        "action": "request",
        "authorization": {
            "user": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "asset": "0x2222222222222222222222222222222222222222",
            "amount": "1000000",
            "validAfter": "0x0",
            "validBefore": "0x77359400",
            "nonce": "0x4242424242424242424242424242424242424242424242424242424242424242",
            "signature": "0x111111111111111111111111111111111111111111111111111111111111111122222222222222222222222222222222222222222222222222222222222222221b"
        }
    })
}

fn withdraw_finalize_body() -> Value {
    json!({
        "action": "finalize",
        "user": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "asset": "0x2222222222222222222222222222222222222222"
    })
}

/// Every action must resolve to the same clear code on a facilitator that sponsors nothing, rather
/// than 404 or a panic.
#[tokio::test]
async fn every_withdraw_action_reports_a_missing_relayer() {
    for body in [
        withdraw_request_body(),
        json!({
            "action": "cancel",
            "authorization": {
                "user": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                "asset": "0x2222222222222222222222222222222222222222",
                "validAfter": "0x0",
                "validBefore": "0x77359400",
                "nonce": "0x4343434343434343434343434343434343434343434343434343434343434343",
                "signature": "0x111111111111111111111111111111111111111111111111111111111111111122222222222222222222222222222222222222222222222222222222222222221b"
            }
        }),
        withdraw_finalize_body(),
    ] {
        let router = build_router(test_state(
            Arc::new(MockVerifier::success()),
            Arc::new(MockIssuer::success()),
        ));

        let response = router.oneshot(post_json("/withdraw", &body)).await.unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let payload: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(payload["success"], false, "for {body}");
        assert_eq!(
            payload["errorReason"], "sponsorship_unavailable",
            "for {body}"
        );
    }
}

#[tokio::test]
async fn withdraw_verify_reports_a_missing_relayer() {
    let router = build_router(test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    ));

    let response = router
        .oneshot(post_json("/withdraw/verify", &withdraw_request_body()))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["isValid"], false);
    assert_eq!(payload["invalidReason"], "sponsorship_unavailable");
}

/// An unrecognised `action` must be refused outright rather than silently defaulting to one.
#[tokio::test]
async fn withdraw_rejects_an_unknown_action() {
    let router = build_router(test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    ));

    let response = router
        .oneshot(post_json(
            "/withdraw",
            &json!({ "action": "liquidate", "user": "0x0", "asset": "0x0" }),
        ))
        .await
        .unwrap();

    assert_ne!(response.status(), StatusCode::OK);
}

/// The withdrawal budget is separate from the deposit one, so exhausting deposits must leave
/// withdrawals usable — a burst of one action cannot strand the other.
#[tokio::test]
async fn withdrawals_have_their_own_rate_limit_budget() {
    let handler = FourMicaHandler::new(
        "4mica-credit".into(),
        "eip155:11155111".into(),
        Arc::new(MockVerifier::success()) as Arc<dyn ReceiptValidator>,
        Arc::new(MockIssuer::success()) as Arc<dyn GuaranteeIssuer>,
        payment_domain(),
        Vec::new(),
    );
    let deposit_guard = SponsorGuard::new(SponsorLimits {
        global_limit: 1,
        ..SponsorLimits::default()
    });
    let state = Arc::new(AppState::new(
        vec![handler],
        None,
        Vec::new(),
        Vec::new(),
        SponsorGuards {
            deposit: deposit_guard,
            ..default_guards()
        },
    ));

    // Exhaust the deposit budget.
    for _ in 0..2 {
        build_router(Arc::clone(&state))
            .oneshot(post_json("/deposit", &deposit_body(None)))
            .await
            .unwrap();
    }

    let response = build_router(Arc::clone(&state))
        .oneshot(post_json("/withdraw", &withdraw_request_body()))
        .await
        .unwrap();
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_ne!(
        payload["errorReason"], "rate_limited",
        "deposits must not consume the withdrawal budget"
    );
}

/// The counters are reported per action, so an operator can tell which one is being abused.
/// `/health` is unauthenticated, so it says whether the service is usable and nothing about how
/// busy it is or what the relayer holds.
#[tokio::test]
async fn health_reports_status_only_without_relayers() {
    let relayerless = build_router(test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    ));
    let response = relayerless
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();

    assert_eq!(payload, json!({ "status": "ok" }));
}

fn state_serving(networks: &[&str]) -> AppState {
    let handlers = networks
        .iter()
        .map(|network| {
            FourMicaHandler::new(
                "4mica-credit".into(),
                (*network).into(),
                Arc::new(MockVerifier::success()) as Arc<dyn ReceiptValidator>,
                Arc::new(MockIssuer::success()) as Arc<dyn GuaranteeIssuer>,
                payment_domain(),
                Vec::new(),
            )
        })
        .collect();
    AppState::new(handlers, None, Vec::new(), Vec::new(), default_guards())
}

async fn get_json(router: axum::Router, uri: &str) -> Value {
    let response = router
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(uri)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap()
}

fn listed_networks(supported: &Value) -> Vec<&str> {
    let mut networks: Vec<&str> = supported["kinds"]
        .as_array()
        .expect("kinds array")
        .iter()
        .filter_map(|kind| kind["network"].as_str())
        .collect();
    networks.dedup();
    networks
}

#[tokio::test]
async fn a_replaced_state_is_what_the_next_request_sees() {
    let live = LiveState::new(
        state_serving(&["eip155:84532"]).with_unavailable_networks(vec!["eip155:11155111".into()]),
    );
    let router = build_live_router(live.clone());

    let before = get_json(router.clone(), "/supported").await;
    assert_eq!(listed_networks(&before), vec!["eip155:84532"]);
    assert_eq!(
        get_json(router.clone(), "/health").await,
        json!({ "status": "degraded", "unavailableNetworks": ["eip155:11155111"] })
    );

    live.replace(state_serving(&["eip155:11155111", "eip155:84532"]));

    let after = get_json(router.clone(), "/supported").await;
    assert_eq!(
        listed_networks(&after),
        vec!["eip155:11155111", "eip155:84532"]
    );
    assert_eq!(get_json(router, "/health").await, json!({ "status": "ok" }));
}

/// The relayer's entry carries the alerting flag and nothing that identifies or sizes the wallet.
#[test]
fn relayer_health_exposes_neither_address_nor_balance() {
    let body = serde_json::to_value(super::model::RelayerHealth {
        network: "eip155:84532".into(),
        below_floor: true,
    })
    .unwrap();

    assert_eq!(
        body,
        json!({ "network": "eip155:84532", "belowFloor": true })
    );
}

/// The home route points at the others; it does not repeat `/supported`.
#[tokio::test]
async fn home_does_not_list_supported_kinds() {
    let router = build_router(test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    ));
    let response = router
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();

    assert!(payload["message"].is_string());
    assert!(payload.get("supported").is_none());
}

/// A facilitator with no relayer is a supported deployment, so `/deposit` must answer with a clear
/// code rather than 404 or a panic.
#[tokio::test]
async fn deposit_reports_a_missing_relayer() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let router = build_router(state);

    let response = router
        .oneshot(post_json("/deposit", &deposit_body(None)))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "sponsorship_unavailable");
}

#[tokio::test]
async fn deposit_verify_reports_a_missing_relayer() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let router = build_router(state);

    let response = router
        .oneshot(post_json("/deposit/verify", &deposit_body(None)))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["isValid"], false);
    assert_eq!(payload["invalidReason"], "sponsorship_unavailable");
}

/// The global limit must engage before any relayer or chain work, so it protects a facilitator
/// that has no relayer at all — and, more importantly, protects the RPC quota of one that does.
#[tokio::test]
async fn deposit_is_rate_limited_globally() {
    let handler = FourMicaHandler::new(
        "4mica-credit".into(),
        "eip155:11155111".into(),
        Arc::new(MockVerifier::success()) as Arc<dyn ReceiptValidator>,
        Arc::new(MockIssuer::success()) as Arc<dyn GuaranteeIssuer>,
        payment_domain(),
        vec![TEST_VALIDATOR.into()],
    );
    let limits = SponsorLimits {
        global_limit: 2,
        ..SponsorLimits::default()
    };
    let state = Arc::new(AppState::new(
        vec![handler],
        None,
        Vec::new(),
        Vec::new(),
        SponsorGuards {
            deposit: SponsorGuard::new(limits),
            ..default_guards()
        },
    ));
    let router = build_router(state);

    let mut codes = Vec::new();
    for _ in 0..3 {
        let response = router
            .clone()
            .oneshot(post_json("/deposit", &deposit_body(None)))
            .await
            .unwrap();
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: Value = serde_json::from_slice(&body).unwrap();
        codes.push(
            payload["errorReason"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        );
    }

    // First two get as far as the relayer lookup; the third is turned away by the limiter.
    assert_eq!(codes[0], "sponsorship_unavailable");
    assert_eq!(codes[1], "sponsorship_unavailable");
    assert_eq!(codes[2], "rate_limited");
}

/// Throttling is transient and a client should retry; a malformed request never becomes valid.
#[tokio::test]
async fn deposit_marks_throttling_as_retryable() {
    let handler = FourMicaHandler::new(
        "4mica-credit".into(),
        "eip155:11155111".into(),
        Arc::new(MockVerifier::success()) as Arc<dyn ReceiptValidator>,
        Arc::new(MockIssuer::success()) as Arc<dyn GuaranteeIssuer>,
        payment_domain(),
        vec![TEST_VALIDATOR.into()],
    );
    let limits = SponsorLimits {
        global_limit: 1,
        ..SponsorLimits::default()
    };
    let state = Arc::new(AppState::new(
        vec![handler],
        None,
        Vec::new(),
        Vec::new(),
        SponsorGuards {
            deposit: SponsorGuard::new(limits),
            ..default_guards()
        },
    ));
    let router = build_router(state);

    let _first = router
        .clone()
        .oneshot(post_json("/deposit", &deposit_body(None)))
        .await
        .unwrap();
    let response = router
        .oneshot(post_json("/deposit", &deposit_body(None)))
        .await
        .unwrap();

    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["errorReason"], "rate_limited");
    assert_eq!(payload["extra"]["retryable"], true);
}

/// Existing monitoring checks `status == "ok"`, so the enriched payload must stay a superset of
/// the old one. With no relayer there is nothing to report and the extra fields are omitted.
#[tokio::test]
async fn health_stays_backward_compatible_without_a_relayer() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let router = build_router(state);

    let response = router
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["status"], "ok");
    assert!(payload.get("relayers").is_none());
}

/// The global limit applies before anything else, so the request over it is refused as throttled
/// while the ones under it fail on their own merits.
#[tokio::test]
async fn deposits_over_the_global_limit_are_rate_limited() {
    let handler = FourMicaHandler::new(
        "4mica-credit".into(),
        "eip155:11155111".into(),
        Arc::new(MockVerifier::success()) as Arc<dyn ReceiptValidator>,
        Arc::new(MockIssuer::success()) as Arc<dyn GuaranteeIssuer>,
        payment_domain(),
        vec![TEST_VALIDATOR.into()],
    );
    let guard = SponsorGuard::new(SponsorLimits {
        global_limit: 2,
        ..SponsorLimits::default()
    });
    let state = Arc::new(AppState::new(
        vec![handler],
        None,
        Vec::new(),
        Vec::new(),
        SponsorGuards {
            deposit: Arc::clone(&guard),
            ..default_guards()
        },
    ));
    let router = build_router(state);

    // Two get through the global limit and fail on the missing relayer; the third is throttled.
    let mut reasons = Vec::new();
    for _ in 0..3 {
        let response = router
            .clone()
            .oneshot(post_json("/deposit", &deposit_body(None)))
            .await
            .unwrap();
        let payload: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        reasons.push(payload["errorReason"].as_str().unwrap().to_string());
    }

    assert_eq!(
        reasons,
        [
            "sponsorship_unavailable",
            "sponsorship_unavailable",
            "rate_limited"
        ]
    );
}

/// A missing Permit2 approval must come back with enough structure to act on. The EIP-2612 nonce
/// is the only value a chain-free client cannot derive for itself, so omitting it would force
/// every SDK into an `eth_call` — defeating the point of the facilitator.
#[tokio::test]
async fn permit2_allowance_error_carries_the_fix() {
    use crate::deposit::DepositError;

    let err =
        DepositError::Permit2AllowanceRequired(Box::new(crate::deposit::Permit2AllowanceDetails {
            from: Address::repeat_byte(0xbb),
            asset: Address::repeat_byte(0x22),
            spender: sdk_4mica::contract::PERMIT2_ADDRESS,
            allowance: U256::ZERO,
            required: U256::from(1_000u64),
            eip2612_nonce: Some(U256::from(7u64)),
        }));

    let response = serde_json::to_value(super::model::DepositResponse::failure(&err))
        .expect("serialize failure");
    assert_eq!(response["errorReason"], "permit2_allowance_required");
    assert_eq!(
        response["extra"]["details"]["spender"],
        "0x000000000022d473030f116ddee9f6b43ac78ba3"
    );
    assert_eq!(response["extra"]["details"]["allowance"], "0");
    assert_eq!(response["extra"]["details"]["required"], "1000");
    assert_eq!(response["extra"]["details"]["eip2612Nonce"], "7");
}

/// A token without EIP-2612 cannot have its approval sponsored, and the absent nonce is how a
/// client learns that — it must fall back to an on-chain approve rather than signing a permit.
#[tokio::test]
async fn permit2_allowance_error_omits_the_nonce_for_a_non_2612_token() {
    use crate::deposit::DepositError;

    let err =
        DepositError::Permit2AllowanceRequired(Box::new(crate::deposit::Permit2AllowanceDetails {
            from: Address::repeat_byte(0xbb),
            asset: Address::repeat_byte(0x22),
            spender: sdk_4mica::contract::PERMIT2_ADDRESS,
            allowance: U256::ZERO,
            required: U256::from(1_000u64),
            eip2612_nonce: None,
        }));

    let response = serde_json::to_value(super::model::DepositResponse::failure(&err))
        .expect("serialize failure");
    assert!(response["extra"]["details"].is_object());
    assert!(
        response["extra"]["details"].get("eip2612Nonce").is_none(),
        "an absent nonce must be omitted, not null: {response}"
    );
}

/// Errors with no structured detail must not grow an empty object.
#[tokio::test]
async fn other_errors_carry_no_permit2_detail() {
    use crate::deposit::DepositError;

    let response = serde_json::to_value(super::model::DepositResponse::failure(
        &DepositError::RateLimited,
    ))
    .expect("serialize failure");
    assert_eq!(response["errorReason"], "rate_limited");
    assert!(response["extra"].get("details").is_none());
}

/// An unparseable `ReceiveAuthorization` must not reach a handler at all — serde rejects it.
#[tokio::test]
async fn deposit_rejects_a_malformed_authorization() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let router = build_router(state);

    let mut body = deposit_body(None);
    body["authorization"]["nonce"] = json!("not-a-bytes32");

    let response = router.oneshot(post_json("/deposit", &body)).await.unwrap();
    assert!(
        response.status().is_client_error(),
        "expected a client error, got {}",
        response.status()
    );
}

/// The wire contract accepts a `ReceiveAuthorization` exactly as `sdk-4mica` serializes it, so the
/// SDK can post the struct it signed without an intermediate DTO. Guards against a field-name or
/// hex-encoding drift between the two crates.
#[test]
fn deposit_request_accepts_an_sdk_serialized_authorization() {
    use sdk_4mica::contract::Core4Mica::ReceiveAuthorization;

    let authorization = ReceiveAuthorization {
        from: Address::from_slice(&[0xbb; 20]),
        validAfter: U256::ZERO,
        validBefore: U256::from(2_000_000_000u64),
        nonce: alloy::primitives::B256::repeat_byte(0x42),
        v: 27,
        r: alloy::primitives::B256::repeat_byte(0x11),
        s: alloy::primitives::B256::repeat_byte(0x22),
    };

    let body = json!({
        "asset": "0x2222222222222222222222222222222222222222",
        "amount": "1000000",
        "authorization": serde_json::to_value(&authorization).expect("serialize authorization"),
    });

    let parsed: super::model::DepositRequest =
        serde_json::from_value(body).expect("SDK-serialized authorization must round-trip");
    let parsed_auth = parsed.authorization.expect("eip3009 authorization");
    assert_eq!(parsed_auth.from, authorization.from);
    assert_eq!(parsed_auth.nonce, authorization.nonce);
    assert_eq!(parsed_auth.validBefore, authorization.validBefore);
}

// ── sponsored net-credit claims ─────────────────────────────────────────────
//
// These cover what resolves before core or the chain is consulted. Everything past that —
// resolving terms from core, simulation, broadcast — needs the live stack.

fn claim_body() -> Value {
    json!({
        "cycleId": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000",
        "creditor": "0x000000000000000000000000000000000000c0ed",
    })
}

#[tokio::test]
async fn claim_reports_a_missing_relayer() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );

    let response = build_router(state)
        .oneshot(post_json("/clearing/claim", &claim_body()))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "sponsorship_unavailable");
}

#[tokio::test]
async fn claim_verify_reports_a_missing_relayer() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );

    let response = build_router(state)
        .oneshot(post_json("/clearing/claim/verify", &claim_body()))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["isValid"], false);
    assert_eq!(payload["invalidReason"], "sponsorship_unavailable");
}

/// The request's own identifiers are checked before any relayer or core work, so a bad one gets a
/// precise code even on a facilitator that sponsors nothing.
#[tokio::test]
async fn claim_rejects_a_malformed_creditor() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let mut body = claim_body();
    body["creditor"] = json!("not-an-address");

    let response = build_router(state)
        .oneshot(post_json("/clearing/claim", &body))
        .await
        .unwrap();

    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "invalid_payload");
}

#[tokio::test]
async fn claim_rejects_a_cycle_id_that_could_escape_its_url() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let mut body = claim_body();
    body["cycleId"] = json!("../participants/0xdead/clearing-action");

    let response = build_router(state)
        .oneshot(post_json("/clearing/claim", &body))
        .await
        .unwrap();

    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "invalid_payload");
}

#[tokio::test]
async fn claim_and_pay_refuse_the_on_chain_cycle_hash() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let hash = json!(format!("0x{}", "aa".repeat(32)));
    let mut claim = claim_body();
    claim["cycleId"] = hash.clone();
    let mut pay = pay_body();
    pay["cycleId"] = hash;

    for (path, body) in [("/clearing/claim", claim), ("/clearing/pay", pay)] {
        let response = build_router(state.clone())
            .oneshot(post_json(path, &body))
            .await
            .unwrap();
        let payload: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(payload["success"], false, "{path}");
        assert_eq!(payload["errorReason"], "invalid_payload", "{path}");
        assert!(
            payload["errorMessage"]
                .as_str()
                .unwrap()
                .contains("cycle_id_text"),
            "{path}: {payload}"
        );
    }
}

#[tokio::test]
async fn claim_without_a_cycle_reports_a_missing_relayer() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let mut body = claim_body();
    body.as_object_mut().unwrap().remove("cycleId");

    let response = build_router(state)
        .oneshot(post_json("/clearing/claim", &body))
        .await
        .unwrap();

    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "sponsorship_unavailable");
    assert!(payload.get("claims").is_none());
}

#[tokio::test]
async fn claim_without_a_cycle_rejects_a_malformed_creditor() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let body = json!({ "creditor": "not-an-address" });

    let response = build_router(state)
        .oneshot(post_json("/clearing/claim", &body))
        .await
        .unwrap();

    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "invalid_payload");
}

#[tokio::test]
async fn claim_verify_requires_a_cycle() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let mut body = claim_body();
    body.as_object_mut().unwrap().remove("cycleId");

    let response = build_router(state)
        .oneshot(post_json("/clearing/claim/verify", &body))
        .await
        .unwrap();

    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["isValid"], false);
    assert_eq!(payload["invalidReason"], "invalid_payload");
}

// ── sponsored net-debit payments ────────────────────────────────────────────
//
// Same coverage boundary as the claim tests: what resolves before core or the chain is consulted.

fn pay_body() -> Value {
    json!({
        "cycleId": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000",
        "authorization": {
            "from": "0x000000000000000000000000000000000000debb",
            "validAfter": "0",
            "validBefore": "2000000000",
            "nonce": format!("0x{}", "aa".repeat(32)),
            "v": 27,
            "r": format!("0x{}", "11".repeat(32)),
            "s": format!("0x{}", "22".repeat(32)),
        },
    })
}

#[tokio::test]
async fn pay_reports_a_missing_relayer() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );

    let response = build_router(state)
        .oneshot(post_json("/clearing/pay", &pay_body()))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "sponsorship_unavailable");
}

#[tokio::test]
async fn pay_verify_reports_a_missing_relayer() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );

    let response = build_router(state)
        .oneshot(post_json("/clearing/pay/verify", &pay_body()))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["isValid"], false);
    assert_eq!(payload["invalidReason"], "sponsorship_unavailable");
}

#[tokio::test]
async fn pay_rejects_a_cycle_id_that_could_escape_its_url() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let mut body = pay_body();
    body["cycleId"] = json!("../participants/0xdead/clearing-action");

    let response = build_router(state)
        .oneshot(post_json("/clearing/pay", &body))
        .await
        .unwrap();

    let payload: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(payload["success"], false);
    assert_eq!(payload["errorReason"], "invalid_payload");
}

/// The debtor is `authorization.from` — a request with no authorization at all cannot name one, so
/// it is refused by deserialization rather than defaulted.
#[tokio::test]
async fn pay_requires_an_authorization() {
    let state = test_state(
        Arc::new(MockVerifier::success()),
        Arc::new(MockIssuer::success()),
    );
    let body = json!({ "cycleId": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000" });

    let response = build_router(state)
        .oneshot(post_json("/clearing/pay", &body))
        .await
        .unwrap();

    // Either scheme's field can satisfy the request, so a missing authorization is a structured
    // rejection rather than a deserialization error.
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: PayResponse = serde_json::from_slice(&body).unwrap();
    assert!(!payload.success);
    assert_eq!(payload.error_reason.as_deref(), Some("invalid_payload"));
}

/// POSTs a `/verify` request against a fresh router and decodes the response.
///
/// `/verify` answers `200 OK` with `isValid: false` for business-rule rejections, so almost every
/// test here asserts on the body rather than the status. Collapsing that into one helper keeps the
/// interesting part of a test — the fixture and the expected reason — on screen.
async fn post_verify(state: SharedState, request: &VerifyRequest) -> VerifyResponse {
    let response = build_router(state)
        .oneshot(post_json("/verify", request))
        .await
        .expect("router response");
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("read body");
    serde_json::from_slice(&body).expect("decode VerifyResponse")
}

/// Asserts `/verify` rejected the request, and that the message names the actual cause rather than
/// some unrelated earlier check firing first.
#[track_caller]
fn assert_rejected_because(response: &VerifyResponse, expected: &str) {
    assert!(
        !response.is_valid,
        "expected a rejection mentioning {expected:?}, but the request was accepted"
    );
    assert!(
        response.invalid_reason.is_some(),
        "a rejection must carry a reason"
    );
    let message = response
        .invalid_message
        .as_deref()
        .expect("a rejection must carry a message");
    assert!(
        message.contains(expected),
        "expected message to contain {expected:?}, got: {message}"
    );
}

fn exact_state(exact: Arc<MockExact>) -> SharedState {
    let exact_service: Arc<dyn ExactService> = exact;
    Arc::new(AppState::new(
        Vec::new(),
        Some(exact_service),
        Vec::new(),
        Vec::new(),
        default_guards(),
    ))
}

fn sample_requirements() -> PaymentRequirements {
    PaymentRequirements {
        scheme: "4mica-credit".into(),
        network: "eip155:11155111".into(),
        max_amount_required: "10".into(),
        amount: None,
        resource: None,
        description: None,
        mime_type: None,
        output_schema: None,
        pay_to: format!("{:#x}", recipient_address()),
        max_timeout_seconds: None,
        asset: format!("{:#x}", asset_address()),
        extra: Some(json!({ "rpcUrl": "https://core.example" })),
    }
}

/// x402 v2 requirements with no validation gate.
///
/// `extra` deliberately carries an unrelated key: "extra is present but has no `validation`" must
/// read as ungated, not as malformed. Resource servers really do put other things here.
fn sample_requirements_v2(amount: &str) -> PaymentRequirements {
    PaymentRequirements {
        scheme: "4mica-credit".into(),
        network: "eip155:11155111".into(),
        max_amount_required: "".into(),
        amount: Some(amount.into()),
        resource: None,
        description: None,
        mime_type: None,
        output_schema: None,
        pay_to: format!("{:#x}", recipient_address()),
        max_timeout_seconds: None,
        asset: format!("{:#x}", asset_address()),
        extra: Some(json!({ "rpcUrl": "https://core.example" })),
    }
}

/// [`sample_requirements_v2`] for 10 units, gated on `validation` — which may be any JSON, so the
/// malformed cases share this fixture with the well-formed ones.
fn requirements_gated_on(validation: Value) -> PaymentRequirements {
    let mut reqs = sample_requirements_v2("10");
    reqs.extra = Some(json!({
        "rpcUrl": "https://core.example",
        "validation": validation,
    }));
    reqs
}

fn payment_payload_v1(amount: &str) -> X402PaymentPayload {
    payment_payload_v1_with_scheme("4mica-credit", "eip155:11155111", amount)
}

fn payment_payload_v1_with_scheme(scheme: &str, network: &str, amount: &str) -> X402PaymentPayload {
    let recipient = format!("{:#x}", recipient_address());
    let asset = format!("{:#x}", asset_address());
    let value = json!({
        "x402Version": 1,
        "scheme": scheme,
        "network": network,
        "payload": signed(payload_json(&recipient, &asset, amount))
    });

    serde_json::from_value(value).expect("failed to deserialize payment payload v1")
}

/// Validator identity used across the validation-gated fixtures. A URL rather than an address —
/// core whitelists validators by identity string, not by contract address.
const TEST_VALIDATOR: &str = "https://validator.example";
const TEST_SUBJECT: &str = "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

fn payment_payload_v2(amount: &str) -> X402PaymentPayload {
    payment_payload_v2_inner(amount, None)
}

/// x402 v2 envelope whose payment is gated on a validation requirement.
fn payment_payload_v2_validated(amount: &str, validator: &str) -> X402PaymentPayload {
    payment_payload_v2_inner(
        amount,
        Some(json!({ "validator": validator, "subject": TEST_SUBJECT })),
    )
}

/// The x402 version lives in the envelope; the payment inside is always at the current payload
/// version, with validation an optional field rather than a separate variant.
fn payment_payload_v2_inner(amount: &str, validation: Option<Value>) -> X402PaymentPayload {
    let recipient = format!("{:#x}", recipient_address());
    let asset = format!("{:#x}", asset_address());

    let mut payload = payload_json(&recipient, &asset, amount);
    if let Some(validation) = validation {
        payload["validation"] = validation;
    }

    let value = json!({
        "x402Version": 2,
        "accepted": {
            "scheme": "4mica-credit",
            "network": "eip155:11155111",
            "amount": amount,
            "payTo": recipient,
            "asset": asset
        },
        "payload": signed(payload)
    });

    serde_json::from_value(value).expect("failed to deserialize payment payload v2")
}

const CYCLE_ID: B256 = B256::repeat_byte(0x33);

/// The payer every fixture pays from. A fixed key so the fixtures are deterministic.
fn payer() -> PrivateKeySigner {
    PrivateKeySigner::from_bytes(&B256::repeat_byte(0xbb)).expect("payer key")
}

/// The ClearingHouse domain the test handler checks payer signatures under.
fn payment_domain() -> Eip712Domain {
    rpc::clearing_house_domain(11155111, Address::repeat_byte(0x04))
}

/// Wraps a payment payload in `{ payload, signature }`, signed by `signer`.
fn signed_with(signer: &PrivateKeySigner, payload: Value) -> Value {
    let request: PaymentRequestPayload =
        serde_json::from_value(payload.clone()).expect("payment payload");
    let digest = request.signing_digest(&payment_domain()).expect("digest");
    let signature = signer.sign_hash_sync(&digest).expect("sign");
    json!({
        "payload": payload,
        "signature": alloy::hex::encode_prefixed(signature.as_bytes()),
    })
}

/// [`signed_with`] the payer the payload names.
fn signed(payload: Value) -> Value {
    signed_with(&payer(), payload)
}

fn payload_json(recipient: &str, asset: &str, amount: &str) -> Value {
    json!({
        "version": "v1",
        "user_address": format!("{:#x}", payer().address()),
        "recipient_address": recipient,
        "cycle_id": CYCLE_ID,
        "req_id": "0x0",
        "amount": amount,
        "asset_address": asset,
        "timestamp": 1,
        "salt": B256::repeat_byte(0x44)
    })
}

/// The payment the fixtures above sign for 10 units.
fn sample_payload() -> PaymentRequestPayload {
    serde_json::from_value(payload_json(
        &format!("{:#x}", recipient_address()),
        &format!("{:#x}", asset_address()),
        "10",
    ))
    .expect("payload")
}

/// The guarantee core issues for `payload`.
fn guarantee_for(payload: &PaymentRequestPayload) -> Guarantee {
    Guarantee::from_payment(payload, U256::from_be_bytes(payload.cycle_id().0)).expect("guarantee")
}

fn post_json<T: Serialize>(uri: &str, payload: &T) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(payload).unwrap()))
        .unwrap()
}

fn recipient_address() -> Address {
    Address::from_slice(&[0x11; 20])
}

fn asset_address() -> Address {
    Address::from_slice(&[0x22; 20])
}

struct MockExact {
    verify_calls: AtomicUsize,
    settle_calls: AtomicUsize,
}

impl MockExact {
    fn new() -> Self {
        Self {
            verify_calls: AtomicUsize::new(0),
            settle_calls: AtomicUsize::new(0),
        }
    }

    fn verify_calls(&self) -> usize {
        self.verify_calls.load(Ordering::SeqCst)
    }

    fn settle_calls(&self) -> usize {
        self.settle_calls.load(Ordering::SeqCst)
    }
}

#[async_trait]
impl ExactService for MockExact {
    async fn verify(&self, _: &VerifyRequest) -> Result<VerifyResponse, ValidationError> {
        self.verify_calls.fetch_add(1, Ordering::SeqCst);
        Ok(VerifyResponse::valid(None))
    }

    async fn settle(&self, _: &SettleRequest) -> Result<SettleResponse, ValidationError> {
        self.settle_calls.fetch_add(1, Ordering::SeqCst);
        Ok(SettleResponse::from_exact(
            true,
            None,
            Some("0xpayer".into()),
            Some("0xdeadbeef".into()),
            "base".into(),
        ))
    }

    async fn supported(&self) -> Result<Vec<SupportedKind>, ValidationError> {
        Ok(vec![SupportedKind {
            scheme: "exact".into(),
            network: "base".into(),
            x402_version: Some(1),
            extra: None,
        }])
    }
}

#[tokio::test]
async fn verify_routes_to_exact_service() {
    let exact = Arc::new(MockExact::new());
    let state = exact_state(exact.clone());
    let router = build_router(state);

    let request_body = VerifyRequest {
        x402_version: Some(1),
        payment_payload: payment_payload_v1_with_scheme("exact", "base", "10"),
        payment_requirements: PaymentRequirements {
            scheme: "exact".into(),
            network: "base".into(),
            max_amount_required: "1000".into(),
            amount: None,
            resource: None,
            description: None,
            mime_type: None,
            output_schema: None,
            pay_to: "0x8288d9C5d18FFB9f78C1B9Ce3F96F8C75d2a29f8".into(),
            max_timeout_seconds: Some(30),
            asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913".into(),
            extra: None,
        },
    };

    let response = router
        .oneshot(post_json("/verify", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: VerifyResponse = serde_json::from_slice(&body).unwrap();
    assert!(payload.is_valid);
    assert_eq!(exact.verify_calls(), 1);
}

#[tokio::test]
async fn settle_routes_to_exact_service() {
    let exact = Arc::new(MockExact::new());
    let state = exact_state(exact.clone());
    let router = build_router(state);

    let request_body = SettleRequest {
        x402_version: Some(1),
        payment_payload: payment_payload_v1_with_scheme("exact", "base", "10"),
        payment_requirements: PaymentRequirements {
            scheme: "exact".into(),
            network: "base".into(),
            max_amount_required: "1000".into(),
            amount: None,
            resource: None,
            description: None,
            mime_type: None,
            output_schema: None,
            pay_to: "0x8288d9C5d18FFB9f78C1B9Ce3F96F8C75d2a29f8".into(),
            max_timeout_seconds: Some(30),
            asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913".into(),
            extra: None,
        },
    };

    let response = router
        .oneshot(post_json("/settle", &request_body))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let payload: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["success"], true);
    assert_eq!(payload["transaction"], "0xdeadbeef");
    assert_eq!(payload["payer"], "0xpayer");
    assert!(payload["extra"]["receipt"].is_null());
    assert_eq!(exact.settle_calls(), 1);
}

struct MockVerifier {
    guarantee: Guarantee,
    fail: bool,
    verify_calls: AtomicUsize,
}

impl MockVerifier {
    fn success() -> Self {
        Self::with_guarantee(guarantee_for(&sample_payload()))
    }

    fn with_guarantee(guarantee: Guarantee) -> Self {
        Self {
            guarantee,
            fail: false,
            verify_calls: AtomicUsize::new(0),
        }
    }

    fn failing() -> Self {
        Self {
            fail: true,
            ..Self::success()
        }
    }

    fn verify_calls(&self) -> usize {
        self.verify_calls.load(Ordering::SeqCst)
    }
}

impl ReceiptValidator for MockVerifier {
    fn verify_receipt(&self, _receipt: &GuaranteeReceipt) -> Result<Guarantee, String> {
        self.verify_calls.fetch_add(1, Ordering::SeqCst);
        if self.fail {
            Err("verify failure".into())
        } else {
            Ok(self.guarantee.clone())
        }
    }
}

struct MockIssuer {
    refusal: Option<IssueError>,
    issue_calls: AtomicUsize,
}

impl MockIssuer {
    fn success() -> Self {
        Self {
            refusal: None,
            issue_calls: AtomicUsize::new(0),
        }
    }

    fn failing() -> Self {
        Self {
            refusal: Some(IssueError {
                message: "issue failure".into(),
                original_code: None,
                details: None,
                refused: false,
                recipient: None,
            }),
            issue_calls: AtomicUsize::new(0),
        }
    }

    fn refusing(code: &str, details: Value) -> Self {
        Self {
            refusal: Some(IssueError {
                message: format!("core refused the guarantee: {code}"),
                original_code: Some(code.into()),
                details: Some(details),
                refused: true,
                recipient: None,
            }),
            issue_calls: AtomicUsize::new(0),
        }
    }

    fn issue_calls(&self) -> usize {
        self.issue_calls.load(Ordering::SeqCst)
    }
}

#[async_trait]
impl GuaranteeIssuer for MockIssuer {
    async fn issue(&self, _request: PaymentRequest) -> Result<GuaranteeReceipt, IssueError> {
        self.issue_calls.fetch_add(1, Ordering::SeqCst);
        match &self.refusal {
            Some(refusal) => Err(refusal.clone()),
            None => Ok(GuaranteeReceipt {
                receipt: "0x00".into(),
                signature: "0x00".into(),
            }),
        }
    }
}

fn answering(
    outcomes: &'static [Result<u32, &'static str>],
) -> impl Fn(usize) -> std::pin::Pin<Box<dyn Future<Output = Result<u32, &'static str>> + Send>> {
    move |index| Box::pin(async move { outcomes[index] })
}

#[tokio::test]
async fn the_first_network_whose_core_answers_is_used() {
    let chosen = first_accepted(
        &[0, 1, 2],
        answering(&[Err("no such cycle"), Ok(7), Ok(9)]),
        Result::is_ok,
    )
    .await;
    assert_eq!(chosen, Some((1, Ok(7))));
}

#[tokio::test]
async fn a_request_no_network_resolves_keeps_the_first_networks_refusal() {
    let chosen = first_accepted(
        &[0, 1],
        answering(&[Err("no such cycle"), Err("core down")]),
        Result::is_ok,
    )
    .await;
    assert_eq!(chosen, Some((0, Err("no such cycle"))));
}

#[tokio::test]
async fn an_answer_beats_an_earlier_failure_when_no_network_is_accepted() {
    let chosen = first_accepted(
        &[0, 1],
        answering(&[Err("core down"), Ok(0)]),
        |outcome| matches!(outcome, Ok(n) if *n > 0),
    )
    .await;
    assert_eq!(chosen, Some((1, Ok(0))));
}

#[tokio::test]
async fn later_networks_are_not_asked_once_one_is_accepted() {
    let asked = AtomicUsize::new(0);
    let chosen = first_accepted(
        &[0, 1, 2],
        |index: usize| {
            asked.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move { Ok::<usize, &str>(index) })
        },
        Result::is_ok,
    )
    .await;
    assert_eq!(chosen, Some((0, Ok(0))));
    assert_eq!(asked.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_sweep_prefers_the_first_network_with_open_credits() {
    let chosen = first_accepted(
        &[0, 1],
        |index: usize| {
            Box::pin(async move { Ok::<Vec<u32>, &str>(if index == 0 { vec![] } else { vec![4] }) })
        },
        |outcome| matches!(outcome, Ok(credits) if !credits.is_empty()),
    )
    .await;
    assert_eq!(chosen, Some((1, Ok(vec![4]))));
}

#[tokio::test]
async fn no_networks_means_nothing_is_chosen() {
    let none: [usize; 0] = [];
    let chosen = first_accepted(&none, answering(&[]), Result::is_ok).await;
    assert_eq!(chosen, None);
}
