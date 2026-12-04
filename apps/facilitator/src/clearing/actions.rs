//! Resolving a clearing cycle's terms from core.
//!
//! The client names only a cycle and a participant; everything the transaction actually depends
//! on — the ClearingHouse address, the amount, the Merkle proof — comes from here. That is the
//! whole security argument for the endpoints: a caller cannot aim the relayer's key at another
//! contract, nor settle an amount the committed leaf does not fix.
//!
//! Every read is authenticated, so this carries the same [`AuthSession`] the guarantee issuer
//! uses. Core serves a claim action to any signed-in wallet, but another participant's debit
//! action and positions only to the `facilitator` role.

use std::str::FromStr;
use std::sync::Arc;

use alloy::primitives::{Address, B256, U256};
use reqwest::{StatusCode, Url};
use rpc::{ClearingParticipantRole, ClearingSettlementAction, ClearingSettlementActionResponse};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use tracing::warn;

use crate::auth::{AuthSession, SessionError};
use crate::error_body::parse_error_message;

use super::{ClaimError, PayError};

/// Everything `claimNetCreditFor` needs, resolved from core rather than taken from the caller.
#[derive(Debug, Clone)]
pub struct ClaimTerms {
    pub clearing_house: Address,
    pub cycle_id: B256,
    pub creditor: Address,
    pub amount: U256,
    pub proof: Vec<B256>,
}

/// Everything `payNetDebitWithAuthorization` needs except the debtor's signature, resolved from
/// core rather than taken from the caller. `asset` is what the authorization's digest is built
/// against; core never serves a native-asset debit here (see [`parse_pay_terms`]).
#[derive(Debug, Clone)]
pub struct PayTerms {
    pub clearing_house: Address,
    pub cycle_id: B256,
    pub debtor: Address,
    pub asset: Address,
    pub amount: U256,
    pub proof: Vec<B256>,
}

pub struct ClearingActions {
    client: reqwest::Client,
    base_url: Url,
    auth: Option<Arc<AuthSession>>,
}

impl ClearingActions {
    pub fn new(base_url: Url, auth: Option<Arc<AuthSession>>) -> Self {
        Self {
            client: reqwest::Client::new(),
            base_url,
            auth,
        }
    }

    /// The terms of `creditor`'s net credit for `cycle_id`.
    pub async fn claim_terms(
        &self,
        cycle_id: &str,
        creditor: Address,
    ) -> Result<ClaimTerms, ClaimError> {
        let action = self
            .fetch_action(cycle_id, creditor, "claim_net_credit")
            .await
            .map_err(ClaimError::ActionUnavailable)?;
        parse_terms(action, creditor)
    }

    /// The terms of `debtor`'s net debit for `cycle_id`.
    pub async fn pay_terms(&self, cycle_id: &str, debtor: Address) -> Result<PayTerms, PayError> {
        let action = self
            .fetch_action(cycle_id, debtor, "pay_net_debit")
            .await
            .map_err(PayError::ActionUnavailable)?;
        parse_pay_terms(action, debtor)
    }

    pub async fn open_credits(&self, creditor: Address) -> Result<Vec<OpenCredit>, ClaimError> {
        let mut url = self.base_url.clone();
        url.set_path(&format!("core/participants/{creditor:#x}/positions"));
        let positions: PositionsResponse = self
            .get_json(url)
            .await
            .map_err(ClaimError::ActionUnavailable)?;
        Ok(open_credits_in(positions))
    }

    /// GETs core's clearing-action endpoint; the error is the reason the action was unavailable.
    async fn fetch_action(
        &self,
        cycle_id: &str,
        participant: Address,
        action: &str,
    ) -> Result<ClearingSettlementActionResponse, String> {
        let mut url = self.base_url.clone();
        url.set_path(&format!(
            "core/cycles/{cycle_id}/participants/{participant:#x}/clearing-action"
        ));
        url.query_pairs_mut().append_pair("action", action);
        self.get_json(url).await
    }

    async fn get_json<T: DeserializeOwned>(&self, url: Url) -> Result<T, String> {
        let body = match &self.auth {
            None => self.get(&url, None).await,
            Some(auth) => {
                let fetched = auth
                    .with_token(
                        |token| self.get(&url, Some(token)),
                        |failure: &CoreFailure| failure.status == Some(StatusCode::UNAUTHORIZED),
                    )
                    .await;
                match fetched {
                    Ok(body) => Ok(body),
                    Err(SessionError::Call(failure)) => Err(failure),
                    Err(SessionError::Auth(err)) => {
                        warn!(error = %err, "could not authenticate with core");
                        return Err("could not authenticate with core".to_string());
                    }
                }
            }
        }
        .map_err(|failure| failure.message)?;

        serde_json::from_slice(&body)
            .map_err(|err| format!("could not decode core's response: {err}"))
    }

    async fn get(&self, url: &Url, token: Option<String>) -> Result<Vec<u8>, CoreFailure> {
        let mut request = self.client.get(url.clone());
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }

        // Transport errors are logged here and not returned: they name the URL they failed against.
        let unreachable = |err: reqwest::Error| {
            warn!(error = %err, "could not reach core");
            CoreFailure {
                status: None,
                message: "could not reach core".to_string(),
            }
        };
        let response = request.send().await.map_err(unreachable)?;
        let status = response.status();
        let body = response.bytes().await.map_err(unreachable)?;
        if !status.is_success() {
            return Err(CoreFailure {
                status: Some(status),
                message: format!("core returned {status}: {}", parse_error_message(&body)),
            });
        }
        Ok(body.to_vec())
    }
}

/// Why core gave no answer: `status` is what it answered with, if it answered.
struct CoreFailure {
    status: Option<StatusCode>,
    message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenCredit {
    pub cycle_id: String,
    pub cycle_id_text: String,
}

#[derive(Debug, Deserialize)]
struct PositionsResponse {
    positions: Vec<Position>,
}

#[derive(Debug, Deserialize)]
struct Position {
    cycle_id: String,
    cycle_id_text: String,
    role: ClearingParticipantRole,
}

fn open_credits_in(positions: PositionsResponse) -> Vec<OpenCredit> {
    positions
        .positions
        .into_iter()
        .filter(|p| p.role == ClearingParticipantRole::NetCreditor)
        .map(|p| OpenCredit {
            cycle_id: p.cycle_id,
            cycle_id_text: p.cycle_id_text,
        })
        .collect()
}

/// Converts core's response into typed terms, refusing anything that does not describe the claim
/// that was asked for.
fn parse_terms(
    action: ClearingSettlementActionResponse,
    creditor: Address,
) -> Result<ClaimTerms, ClaimError> {
    if action.action != ClearingSettlementAction::ClaimNetCredit {
        return Err(ClaimError::ActionMismatch {
            returned: format!("{:?}", action.action),
        });
    }

    // Core echoes the participant it proved. A disagreement means the proof belongs to someone
    // else, and submitting it would pay them instead.
    let proven =
        parse_address(&action.participant, "participant").map_err(ClaimError::ActionUnavailable)?;
    if proven != creditor {
        return Err(ClaimError::ActionMismatch {
            returned: format!("proof for {proven}, not {creditor}"),
        });
    }

    Ok(ClaimTerms {
        clearing_house: parse_address(&action.contract_address, "contract_address")
            .map_err(ClaimError::ActionUnavailable)?,
        cycle_id: parse_b256(&action.cycle_id, "cycle_id")
            .map_err(ClaimError::ActionUnavailable)?,
        creditor,
        amount: U256::from_str(&action.amount).map_err(|err| {
            ClaimError::ActionUnavailable(format!("core returned an unparseable amount: {err}"))
        })?,
        proof: action
            .proof
            .iter()
            .map(|item| parse_b256(item, "proof element").map_err(ClaimError::ActionUnavailable))
            .collect::<Result<_, _>>()?,
    })
}

/// Converts core's response into typed debit terms, refusing anything that does not describe the
/// payment that was asked for — including a native-asset cycle, which has no authorization to pull
/// funds with.
fn parse_pay_terms(
    action: ClearingSettlementActionResponse,
    debtor: Address,
) -> Result<PayTerms, PayError> {
    if action.action != ClearingSettlementAction::PayNetDebit {
        return Err(PayError::ActionMismatch {
            returned: format!("{:?}", action.action),
        });
    }

    // Core echoes the participant it proved. A disagreement means the proof belongs to someone
    // else, and the leaf would not verify against this debtor.
    let proven =
        parse_address(&action.participant, "participant").map_err(PayError::ActionUnavailable)?;
    if proven != debtor {
        return Err(PayError::ActionMismatch {
            returned: format!("proof for {proven}, not {debtor}"),
        });
    }

    let asset = parse_address(&action.asset_address, "asset_address")
        .map_err(PayError::ActionUnavailable)?;
    if asset == Address::ZERO {
        return Err(PayError::InvalidRequest(
            "the cycle settles in native ETH; a native debit cannot be pulled by authorization"
                .into(),
        ));
    }

    Ok(PayTerms {
        clearing_house: parse_address(&action.contract_address, "contract_address")
            .map_err(PayError::ActionUnavailable)?,
        cycle_id: parse_b256(&action.cycle_id, "cycle_id").map_err(PayError::ActionUnavailable)?,
        debtor,
        asset,
        amount: U256::from_str(&action.amount).map_err(|err| {
            PayError::ActionUnavailable(format!("core returned an unparseable amount: {err}"))
        })?,
        proof: action
            .proof
            .iter()
            .map(|item| parse_b256(item, "proof element").map_err(PayError::ActionUnavailable))
            .collect::<Result<_, _>>()?,
    })
}

fn parse_address(value: &str, field: &str) -> Result<Address, String> {
    Address::from_str(value.trim())
        .map_err(|_| format!("core returned an invalid {field}: {value}"))
}

fn parse_b256(value: &str, field: &str) -> Result<B256, String> {
    B256::from_str(value.trim()).map_err(|_| format!("core returned an invalid {field}: {value}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error_code::{ErrorCode, Refusal};
    use alloy::primitives::address;

    const CREDITOR: Address = address!("000000000000000000000000000000000000c0ed");
    const CLEARING_HOUSE: Address = address!("00000000000000000000000000000000c1ea4111");

    fn response(
        participant: Address,
        action: ClearingSettlementAction,
    ) -> ClearingSettlementActionResponse {
        ClearingSettlementActionResponse {
            contract_address: CLEARING_HOUSE.to_string(),
            function_name: "claimNetCredit".to_string(),
            action,
            cycle_id: format!("{:#x}", B256::repeat_byte(0xaa)),
            cycle_id_text: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000".to_string(),
            asset_address: Address::ZERO.to_string(),
            participant: participant.to_string(),
            amount: "1000".to_string(),
            payable_value: "0".to_string(),
            proof: vec![format!("{:#x}", B256::repeat_byte(0xbb))],
        }
    }

    #[test]
    fn terms_come_from_cores_response() {
        let terms = parse_terms(
            response(CREDITOR, ClearingSettlementAction::ClaimNetCredit),
            CREDITOR,
        )
        .expect("claim terms");

        assert_eq!(terms.clearing_house, CLEARING_HOUSE);
        assert_eq!(terms.creditor, CREDITOR);
        assert_eq!(terms.amount, U256::from(1_000u64));
        assert_eq!(terms.proof, vec![B256::repeat_byte(0xbb)]);
    }

    /// A debit action carries a payable value and a debtor's proof; submitting it as a claim would
    /// be a different transaction entirely.
    #[test]
    fn a_debit_action_is_refused() {
        let err = parse_terms(
            response(CREDITOR, ClearingSettlementAction::PayNetDebit),
            CREDITOR,
        )
        .expect_err("wrong action");
        assert_eq!(err.code(), ErrorCode::ClearingActionMismatch);
    }

    /// The proof proves whoever core names. Submitting one for a different creditor would pay them
    /// instead of the account the caller asked about.
    #[test]
    fn a_proof_for_another_participant_is_refused() {
        let other = address!("000000000000000000000000000000000000dead");
        let err = parse_terms(
            response(other, ClearingSettlementAction::ClaimNetCredit),
            CREDITOR,
        )
        .expect_err("participant mismatch");
        assert_eq!(err.code(), ErrorCode::ClearingActionMismatch);
    }

    const DEBTOR: Address = address!("000000000000000000000000000000000000debb");
    const TOKEN: Address = address!("000000000000000000000000000000000000d0c5");

    fn pay_response(participant: Address, asset: Address) -> ClearingSettlementActionResponse {
        ClearingSettlementActionResponse {
            asset_address: asset.to_string(),
            participant: participant.to_string(),
            action: ClearingSettlementAction::PayNetDebit,
            function_name: "payNetDebit".to_string(),
            ..response(participant, ClearingSettlementAction::PayNetDebit)
        }
    }

    #[test]
    fn pay_terms_come_from_cores_response() {
        let terms = parse_pay_terms(pay_response(DEBTOR, TOKEN), DEBTOR).expect("pay terms");

        assert_eq!(terms.clearing_house, CLEARING_HOUSE);
        assert_eq!(terms.debtor, DEBTOR);
        assert_eq!(terms.asset, TOKEN);
        assert_eq!(terms.amount, U256::from(1_000u64));
        assert_eq!(terms.proof, vec![B256::repeat_byte(0xbb)]);
    }

    /// The mirror image of `a_debit_action_is_refused`: a claim action pays out rather than pulls
    /// in, and submitting it as a payment would be a different transaction entirely.
    #[test]
    fn a_claim_action_is_refused_for_a_payment() {
        let mut action = pay_response(DEBTOR, TOKEN);
        action.action = ClearingSettlementAction::ClaimNetCredit;
        let err = parse_pay_terms(action, DEBTOR).expect_err("wrong action");
        assert_eq!(err.code(), ErrorCode::ClearingActionMismatch);
    }

    #[test]
    fn a_pay_proof_for_another_participant_is_refused() {
        let other = address!("000000000000000000000000000000000000dead");
        let err =
            parse_pay_terms(pay_response(other, TOKEN), DEBTOR).expect_err("participant mismatch");
        assert_eq!(err.code(), ErrorCode::ClearingActionMismatch);
    }

    /// A native cycle has no token to sign an authorization against, so the request is refused
    /// outright rather than failing later as an unusable digest.
    #[test]
    fn a_native_asset_debit_is_refused() {
        let err =
            parse_pay_terms(pay_response(DEBTOR, Address::ZERO), DEBTOR).expect_err("native asset");
        assert_eq!(err.code(), ErrorCode::InvalidPayload);
    }

    /// Clearing actions share the issuer's session, so a token core stopped accepting must not
    /// leave every claim failing until it expires.
    #[tokio::test]
    async fn a_token_core_no_longer_accepts_is_replaced_and_the_request_sent_again() {
        let core = crate::fake_core::FakeCore::start().await;
        let actions = ClearingActions::new(core.url.clone(), Some(core.session()));
        let cycle = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000";
        actions.claim_terms(cycle, CREDITOR).await.expect("terms");

        core.rotate_signing_key();
        let terms = actions.claim_terms(cycle, CREDITOR).await.expect("terms");

        assert_eq!(terms.amount, U256::from(1_000u64));
        assert_eq!(core.rejected(), 1);
        assert_eq!(core.refreshes(), 1);
    }

    #[test]
    fn open_credits_are_the_creditor_positions_in_cores_order() {
        let position = |cycle: &str, role: &str| {
            serde_json::json!({
                "cycle_id": format!("0x{cycle}"),
                "cycle_id_text": format!("text-{cycle}"),
                "asset_address": "0x000000000000000000000000000000000000d0c5",
                "role": role,
                "amount": "1000",
                "gross_outgoing": "0",
                "gross_incoming": "1000",
                "payment_submission_deadline": 1_800_000_000u64,
                "payment_finality_deadline": 1_800_003_600u64,
                "commit_confirmed": true,
            })
        };
        let body = serde_json::json!({
            "participant": "0x000000000000000000000000000000000000c0ed",
            "positions": [
                position("aa", "NET_CREDITOR"),
                position("bb", "NET_DEBTOR"),
                position("cc", "NET_CREDITOR"),
            ],
        });

        let credits = open_credits_in(serde_json::from_value(body).expect("core's shape"));

        assert_eq!(
            credits,
            vec![
                OpenCredit {
                    cycle_id: "0xaa".into(),
                    cycle_id_text: "text-aa".into(),
                },
                OpenCredit {
                    cycle_id: "0xcc".into(),
                    cycle_id_text: "text-cc".into(),
                },
            ]
        );
    }
}
