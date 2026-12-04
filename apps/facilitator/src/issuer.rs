use alloy::primitives::Address;
use async_trait::async_trait;
use reqwest::{StatusCode, Url};
use rpc::{
    ApiClientError, ERROR_CODE_CHECKPOINT_REQUIRED, ERROR_CODE_CYCLE_MISMATCH,
    ERROR_CODE_DUPLICATE_GUARANTEE, ERROR_CODE_FUTURE_TIMESTAMP,
    ERROR_CODE_INSUFFICIENT_COLLATERAL, ERROR_CODE_STALE_TIMESTAMP,
    ERROR_CODE_TIMESTAMP_NOT_PAST_CUTOFF, ERROR_CODE_USER_NOT_REGISTERED,
    ERROR_CODE_USER_SUSPENDED, GuaranteeReceipt, PaymentRequest, PaymentRequestPayload, RpcProxy,
};
use serde_json::Value;
use std::sync::Arc;
use thiserror::Error;
use tracing::{debug, warn};

use crate::auth::{AuthSession, SessionError};
use crate::error_code::ErrorCode;

#[async_trait]
pub trait GuaranteeIssuer: Send + Sync {
    async fn issue(&self, request: PaymentRequest) -> Result<GuaranteeReceipt, IssueError>;
}

/// Why core issued no receipt.
#[derive(Debug, Clone, Error)]
#[error("{message}")]
pub struct IssueError {
    pub message: String,
    /// Core's own code, such as `CHECKPOINT_REQUIRED`. [`Self::code`] translates it.
    pub original_code: Option<String>,
    /// What core attached to `code`, passed on untouched so the payer can act on it.
    pub details: Option<Value>,
    /// True when core turned the request itself down, rather than failing to process it.
    pub refused: bool,
    /// The payment's recipient, which core may name instead of the payer in `USER_SUSPENDED`.
    /// `None` when it is also the payer: core checks the payer first, so a suspension then is the
    /// payer's.
    pub recipient: Option<Address>,
}

impl IssueError {
    fn unavailable(message: String) -> Self {
        Self {
            message,
            original_code: None,
            details: None,
            refused: false,
            recipient: None,
        }
    }

    /// Core's answer to issuing `payment`.
    pub fn from_core(err: ApiClientError, payment: &PaymentRequestPayload) -> Self {
        match err {
            ApiClientError::Api {
                status,
                message,
                code,
                details,
            } => Self {
                refused: refuses_the_request(status, code.as_deref()),
                message,
                original_code: code,
                details,
                recipient: distinct_recipient(payment),
            },
            // Logged here and not returned: a transport error names the URL it failed against.
            other => {
                warn!(error = %other, "could not reach core");
                Self::unavailable("could not reach core".into())
            }
        }
    }

    pub fn code(&self) -> ErrorCode {
        match self.original_code.as_deref() {
            Some(ERROR_CODE_INSUFFICIENT_COLLATERAL) => ErrorCode::InsufficientFunds,
            Some(ERROR_CODE_CHECKPOINT_REQUIRED) => ErrorCode::CheckpointRequired,
            Some(ERROR_CODE_CYCLE_MISMATCH) => ErrorCode::CycleMismatch,
            Some(ERROR_CODE_TIMESTAMP_NOT_PAST_CUTOFF) => ErrorCode::TimestampNotPastCutoff,
            Some(ERROR_CODE_FUTURE_TIMESTAMP) => ErrorCode::FutureTimestamp,
            Some(ERROR_CODE_STALE_TIMESTAMP) => ErrorCode::StaleTimestamp,
            Some(ERROR_CODE_USER_NOT_REGISTERED) => ErrorCode::PayerNotRegistered,
            Some(ERROR_CODE_USER_SUSPENDED) => self.suspended(),
            Some(ERROR_CODE_DUPLICATE_GUARANTEE) => ErrorCode::DuplicateRequest,
            Some(unmapped) => {
                warn!(
                    code = unmapped,
                    "core refused with a code this facilitator does not map"
                );
                self.uncoded()
            }
            None => self.uncoded(),
        }
    }

    /// Core checks the payer and then the recipient, and names whichever is suspended in
    /// `details.user`.
    fn suspended(&self) -> ErrorCode {
        let named = self
            .details
            .as_ref()
            .and_then(|details| details.get("user"))
            .and_then(Value::as_str)
            .and_then(|user| user.parse::<Address>().ok());
        match (named, self.recipient) {
            (Some(named), Some(recipient)) if named == recipient => ErrorCode::RecipientSuspended,
            _ => ErrorCode::PayerSuspended,
        }
    }

    fn uncoded(&self) -> ErrorCode {
        if self.refused {
            ErrorCode::InvalidPayload
        } else {
            ErrorCode::UnexpectedSettleError
        }
    }
}

fn distinct_recipient(payment: &PaymentRequestPayload) -> Option<Address> {
    let recipient = payment.recipient_address().parse::<Address>().ok()?;
    let payer = payment.user_address().parse::<Address>().ok();
    (payer != Some(recipient)).then_some(recipient)
}

/// Whether core's 4xx turns the request down, as opposed to failing to process it. Not a 401,
/// which rejects this facilitator's own credentials, nor a 429. Not an uncoded 409 either: that is
/// core losing an optimistic-lock race with a concurrent write, which it answers with "please
/// retry"; its coded 409s (`CYCLE_MISMATCH`, `CHECKPOINT_REQUIRED`, …) are refusals. A 403 is: core
/// answers a suspended payer or recipient with it.
fn refuses_the_request(status: StatusCode, code: Option<&str>) -> bool {
    status.is_client_error()
        && status != StatusCode::UNAUTHORIZED
        && status != StatusCode::TOO_MANY_REQUESTS
        && !(status == StatusCode::CONFLICT && code.is_none())
}

pub struct LiveGuaranteeIssuer {
    proxy: RpcProxy,
    auth: Option<Arc<AuthSession>>,
}

impl LiveGuaranteeIssuer {
    pub fn try_new(base_url: Url, auth: Option<Arc<AuthSession>>) -> anyhow::Result<Self> {
        Ok(Self {
            proxy: RpcProxy::new(base_url.as_str())?,
            auth,
        })
    }
}

#[async_trait]
impl GuaranteeIssuer for LiveGuaranteeIssuer {
    async fn issue(&self, request: PaymentRequest) -> Result<GuaranteeReceipt, IssueError> {
        debug!(
            req_id = %request.payload.req_id(),
            cycle_id = %request.payload.cycle_id(),
            "Sending core guarantee request"
        );
        let issued = match &self.auth {
            None => self.proxy.issue_guarantee(request.clone()).await,
            Some(auth) => {
                let issued = auth
                    .with_token(
                        |token| {
                            let proxy = self.proxy.clone().with_bearer_token(token);
                            let request = request.clone();
                            async move { proxy.issue_guarantee(request).await }
                        },
                        |err| {
                            matches!(err, ApiClientError::Api { status, .. }
                                if *status == StatusCode::UNAUTHORIZED)
                        },
                    )
                    .await;
                match issued {
                    Ok(receipt) => Ok(receipt),
                    Err(SessionError::Call(err)) => Err(err),
                    Err(SessionError::Auth(err)) => {
                        warn!(error = %err, "could not authenticate with core");
                        return Err(IssueError::unavailable(
                            "could not authenticate with core".into(),
                        ));
                    }
                }
            }
        };
        let receipt = issued.map_err(|err| IssueError::from_core(err, &request.payload))?;
        debug!(receipt = %receipt.receipt, "Core guarantee response");
        Ok(receipt)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fake_core::FakeCore;
    use serde_json::json;

    const PAYER: &str = "0x00000000000000000000000000000000000000aa";
    const RECIPIENT: &str = "0x00000000000000000000000000000000000000bb";

    fn payment() -> PaymentRequest {
        serde_json::from_value(json!({
            "payload": {
                "version": "v1",
                "user_address": PAYER,
                "recipient_address": RECIPIENT,
                "cycle_id": format!("0x{}", "33".repeat(32)),
                "req_id": "0x1",
                "amount": "10",
                "asset_address": "0x0000000000000000000000000000000000000000",
                "timestamp": 1,
                "salt": format!("0x{}", "44".repeat(32)),
            },
            "signature": "0x00",
        }))
        .expect("payment request")
    }

    fn from_core(
        status: StatusCode,
        message: &str,
        code: Option<&str>,
        details: Option<Value>,
    ) -> IssueError {
        IssueError::from_core(
            ApiClientError::Api {
                status,
                message: message.into(),
                code: code.map(Into::into),
                details,
            },
            &payment().payload,
        )
    }

    #[test]
    fn a_core_refusal_keeps_its_code_and_details() {
        let err = from_core(
            StatusCode::CONFLICT,
            "payer must submit a checkpoint",
            Some("CHECKPOINT_REQUIRED"),
            Some(json!({ "uncheckpointed": 64 })),
        );

        assert_eq!(err.code(), ErrorCode::CheckpointRequired);
        assert!(err.refused);
        assert_eq!(err.details, Some(json!({ "uncheckpointed": 64 })));
        assert_eq!(err.message, "payer must submit a checkpoint");
    }

    #[test]
    fn an_uncoded_refusal_is_the_payloads_fault_and_an_outage_is_not() {
        let refused = from_core(StatusCode::BAD_REQUEST, "invalid signature", None, None);
        assert_eq!(refused.code(), ErrorCode::InvalidPayload);
        assert!(refused.refused);

        let outage = from_core(
            StatusCode::SERVICE_UNAVAILABLE,
            "issuance is halted",
            None,
            None,
        );
        assert_eq!(outage.code(), ErrorCode::UnexpectedSettleError);
        assert!(!outage.refused);
    }

    /// Core's uncoded 409 is an optimistic-lock conflict ("request failed, please retry"): the
    /// payment is fine and the same request can go through on another attempt.
    #[test]
    fn a_lost_race_inside_core_is_retryable() {
        let err = from_core(
            StatusCode::CONFLICT,
            "request failed, please retry",
            None,
            None,
        );
        assert!(!err.refused);
        assert_eq!(err.code(), ErrorCode::UnexpectedSettleError);
    }

    /// Core checks the payer first and the recipient second, naming the suspended one.
    #[test]
    fn a_suspension_is_reported_against_whoever_core_names() {
        let suspended = |user: &str| {
            from_core(
                StatusCode::FORBIDDEN,
                "user suspended",
                Some("USER_SUSPENDED"),
                Some(json!({ "user": user })),
            )
        };

        assert_eq!(suspended(PAYER).code(), ErrorCode::PayerSuspended);
        assert_eq!(suspended(RECIPIENT).code(), ErrorCode::RecipientSuspended);
        assert!(suspended(RECIPIENT).refused);
    }

    /// Paying oneself, the address core names is the payer it checked first.
    #[test]
    fn a_suspended_self_payment_is_the_payers() {
        let mut payment = payment();
        let PaymentRequestPayload::V1(inner) = &mut payment.payload;
        inner.recipient_address = PAYER.into();
        let err = IssueError::from_core(
            ApiClientError::Api {
                status: StatusCode::FORBIDDEN,
                message: "user suspended".into(),
                code: Some("USER_SUSPENDED".into()),
                details: Some(json!({ "user": PAYER })),
            },
            &payment.payload,
        );
        assert_eq!(err.code(), ErrorCode::PayerSuspended);
    }

    /// After core rotates the key it signs access tokens with, the cached token is refused; the
    /// issuer replaces it once and issues, rather than failing every settle until it expires.
    #[tokio::test]
    async fn a_token_core_no_longer_accepts_is_replaced_and_the_request_sent_again() {
        let core = FakeCore::start().await;
        let issuer = LiveGuaranteeIssuer::try_new(core.url.clone(), Some(core.session())).unwrap();
        issuer.issue(payment()).await.expect("first guarantee");

        core.rotate_signing_key();
        let receipt = issuer.issue(payment()).await.expect("guarantee");

        assert_eq!(receipt.receipt, "0x01");
        assert_eq!(core.rejected(), 1);
        assert_eq!(core.sign_ins(), 1);
        assert_eq!(core.refreshes(), 1);
    }

    /// A replaced token core refuses too is not this payment's fault, and is not retried again.
    #[tokio::test]
    async fn a_second_rejection_is_reported_as_an_outage() {
        let core = FakeCore::start().await;
        core.reject_every_token();
        let issuer = LiveGuaranteeIssuer::try_new(core.url.clone(), Some(core.session())).unwrap();

        let err = issuer.issue(payment()).await.expect_err("rejected");

        assert!(!err.refused);
        assert_eq!(err.code(), ErrorCode::UnexpectedSettleError);
        assert_eq!(core.rejected(), 2);
    }
}
