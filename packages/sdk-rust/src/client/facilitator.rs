//! Transport for the service that submits signed authorizations and pays the gas for them.

use alloy::primitives::U256;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::error::{DepositError, SponsorshipError};

/// Rejections that mean the facilitator already broadcast the transaction: a self-funded resend
/// would race it or run after it.
pub(super) fn already_submitted(code: &str) -> bool {
    matches!(
        code,
        "settlement_pending" | "invalid_transaction_state" | "duplicate_in_flight"
    )
}

pub(super) struct Facilitator {
    http: reqwest::Client,
    /// `None` when none was configured; every call then fails with
    /// [`SponsorshipError::NotConfigured`] rather than silently doing nothing.
    base_url: Option<Url>,
    network: String,
}

impl Clone for Facilitator {
    fn clone(&self) -> Self {
        Self {
            http: self.http.clone(),
            base_url: self.base_url.clone(),
            network: self.network.clone(),
        }
    }
}

impl Facilitator {
    pub(super) fn new(base_url: Option<Url>, chain_id: u64) -> Self {
        Self {
            http: reqwest::Client::new(),
            base_url,
            network: format!("eip155:{chain_id}"),
        }
    }

    pub(super) fn is_configured(&self) -> bool {
        self.base_url.is_some()
    }

    pub(super) async fn post<Req, Resp>(
        &self,
        path: &str,
        body: &Req,
    ) -> Result<Resp, SponsorshipError>
    where
        Req: Serialize + ?Sized,
        Resp: serde::de::DeserializeOwned,
    {
        let url = self.endpoint(path)?;
        let body = self.with_network(body)?;
        let response = self
            .http
            .post(url)
            .json(&body)
            .send()
            .await
            .map_err(|err| {
                let message = format!("facilitator request failed: {err}");
                if err.is_connect() || err.is_builder() {
                    SponsorshipError::Transport(message)
                } else {
                    SponsorshipError::OutcomeUnknown(message)
                }
            })?;

        let status = response.status();
        let bytes = response.bytes().await.map_err(|err| {
            SponsorshipError::OutcomeUnknown(format!("failed to read facilitator response: {err}"))
        })?;

        // Rejections are reported in the body with a 200, so a non-success status is a transport or
        // routing problem rather than a refused request.
        if !status.is_success() {
            let message = format!(
                "facilitator returned {status}: {}",
                String::from_utf8_lossy(&bytes)
            );
            return Err(
                if status.is_client_error() && status != StatusCode::REQUEST_TIMEOUT {
                    SponsorshipError::Transport(message)
                } else {
                    SponsorshipError::OutcomeUnknown(message)
                },
            );
        }

        serde_json::from_slice(&bytes).map_err(|err| {
            SponsorshipError::OutcomeUnknown(format!("malformed facilitator response: {err}"))
        })
    }

    fn with_network<Req>(&self, body: &Req) -> Result<serde_json::Value, SponsorshipError>
    where
        Req: Serialize + ?Sized,
    {
        let mut body = serde_json::to_value(body).map_err(|err| {
            SponsorshipError::InvalidParams(format!("unserializable facilitator request: {err}"))
        })?;
        if let Some(fields) = body.as_object_mut() {
            let named = fields.get("network").is_some_and(|value| !value.is_null());
            if !named {
                fields.insert("network".into(), self.network.clone().into());
            }
        }
        Ok(body)
    }

    fn endpoint(&self, path: &str) -> Result<Url, SponsorshipError> {
        let base = self
            .base_url
            .as_ref()
            .ok_or(SponsorshipError::NotConfigured)?;
        base.join(path).map_err(|err| {
            SponsorshipError::InvalidParams(format!("invalid facilitator URL for {path}: {err}"))
        })
    }
}

/// What the facilitator adds to a failure, under `extra`. Flattened into every response, whatever
/// it was asked to do; the reason and message travel beside it under the names that response uses.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FacilitatorFailure {
    #[serde(default)]
    extra: FailureExtra,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FailureExtra {
    retryable: Option<bool>,
    details: Option<FailureDetails>,
}

/// The one detail this SDK reads: the EIP-2612 nonce attached to `permit2_allowance_required`,
/// which a client with no chain access cannot compute.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FailureDetails {
    eip2612_nonce: Option<String>,
}

impl FacilitatorFailure {
    /// The EIP-2612 nonce attached to a `permit2_allowance_required` rejection, for callers that
    /// unpack the allowance detail themselves rather than through [`Self::into_error`].
    pub(super) fn eip2612_nonce(&self) -> Option<U256> {
        self.extra
            .details
            .as_ref()
            .and_then(|details| details.eip2612_nonce.as_ref())
            .and_then(|raw| raw.parse().ok())
    }

    // Absent `retryable` means "not retryable": a facilitator that omits it is not promising anything.
    fn retryable(&self) -> bool {
        self.extra.retryable.unwrap_or(false)
    }

    /// The generic rejection, for sponsored actions with no scheme-specific detail to unpack.
    pub(super) fn into_sponsorship_error(
        self,
        reason: Option<String>,
        message: Option<String>,
        transaction: Option<String>,
    ) -> SponsorshipError {
        SponsorshipError::Rejected {
            code: reason.unwrap_or_else(|| "unknown".into()),
            message: message.unwrap_or_else(|| "facilitator gave no reason".into()),
            retryable: self.retryable(),
            transaction: transaction.and_then(|raw| raw.parse().ok()),
        }
    }

    pub(super) fn into_error(
        self,
        reason: Option<String>,
        message: Option<String>,
        transaction: Option<String>,
    ) -> DepositError {
        DepositError::from_facilitator(
            reason,
            message,
            self.retryable(),
            self.eip2612_nonce(),
            transaction.and_then(|raw| raw.parse().ok()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn facilitator() -> Facilitator {
        Facilitator::new(None, 11155111)
    }

    #[test]
    fn every_request_names_the_clients_network() {
        let body = facilitator()
            .with_network(&json!({ "asset": "0x1", "amount": "1" }))
            .unwrap();
        assert_eq!(
            body,
            json!({ "asset": "0x1", "amount": "1", "network": "eip155:11155111" })
        );
    }

    #[test]
    fn a_null_network_is_replaced_and_a_named_one_is_kept() {
        let filled = facilitator()
            .with_network(&json!({ "network": null }))
            .unwrap();
        assert_eq!(filled, json!({ "network": "eip155:11155111" }));

        let kept = facilitator()
            .with_network(&json!({ "network": "eip155:84532" }))
            .unwrap();
        assert_eq!(kept, json!({ "network": "eip155:84532" }));
    }
}
