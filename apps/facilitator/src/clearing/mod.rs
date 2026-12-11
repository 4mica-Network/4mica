mod actions;
mod error;

use std::sync::Arc;

use alloy::primitives::{Address, B256, U256};
use sdk_4mica::contract::Core4Mica::{Permit2Authorization, ReceiveAuthorization};

use crate::deposit::eip712::{
    permit_transfer_from_digest, permit2_domain_separator, receive_authorization_digest,
    recover_signer, require_signer_from_bytes,
};
use crate::deposit::{
    ASSET_TRANSFER_METHOD_EIP3009, ASSET_TRANSFER_METHOD_PERMIT2, Eip2612Permit,
    ensure_permit2_allowance, needs_permit2_allowance, submit_permit,
};
use crate::limits::{RequestCharge, SponsorGuard, SponsorLimits, SponsorPermit};
use crate::relayer::{ClearingHouse, DepositToken, Relayer};

pub use actions::{ClaimTerms, ClearingActions, OpenCredit, PayTerms};
pub use error::{ClaimError, PayError};

use error::{classify_call_error, classify_pay_call_error};

impl ClaimTerms {
    fn dedup_key(&self) -> B256 {
        self.cycle_id
    }
}

pub async fn verify(
    relayer: &Relayer,
    limits: &SponsorLimits,
    terms: &ClaimTerms,
) -> Result<(), ClaimError> {
    let estimated = estimate_gas(relayer, terms).await?;
    if estimated > limits.max_gas {
        return Err(ClaimError::GasCeilingExceeded {
            estimated,
            ceiling: limits.max_gas,
        });
    }

    Ok(())
}

async fn estimate_gas(relayer: &Relayer, terms: &ClaimTerms) -> Result<u64, ClaimError> {
    relayer
        .clearing_house(terms.clearing_house)
        .claimNetCreditFor(
            terms.creditor,
            terms.cycle_id,
            terms.amount,
            terms.proof.clone(),
        )
        .from(relayer.address())
        .estimate_gas()
        .await
        .map_err(classify_call_error)
}

pub async fn submit(
    relayer: &Relayer,
    guard: &Arc<SponsorGuard>,
    terms: &ClaimTerms,
    charge: &mut RequestCharge,
) -> Result<B256, ClaimError> {
    verify(relayer, guard.limits(), terms).await?;

    let _permit: SponsorPermit = guard.reserve_for(terms.creditor, terms.dedup_key(), charge)?;

    let balance = relayer.cached_balance().await?;
    guard.check_relayer_balance(balance)?;

    // Explicit gas limit: an estimate is advisory, a limit is enforced.
    let pending = relayer
        .clearing_house(terms.clearing_house)
        .claimNetCreditFor(
            terms.creditor,
            terms.cycle_id,
            terms.amount,
            terms.proof.clone(),
        )
        .gas(guard.limits().max_gas)
        .send()
        .await
        .map_err(|err| ClaimError::Broadcast(err.to_string()))?;

    // Past this point the transaction is on the wire, so a failure is no longer safe to retry.
    let tx_hash = *pending.tx_hash();
    let receipt = pending
        .get_receipt()
        .await
        .map_err(|err| ClaimError::ReceiptUnavailable {
            tx_hash,
            reason: err.to_string(),
        })?;

    if !receipt.status() {
        return Err(ClaimError::RevertedOnChain {
            tx_hash: receipt.transaction_hash,
        });
    }

    Ok(receipt.transaction_hash)
}

impl PayTerms {
    fn dedup_key(&self) -> B256 {
        self.cycle_id
    }
}

#[derive(Debug, Clone)]
pub enum PayAuthorization {
    Eip3009(ReceiveAuthorization),
    Permit2 {
        authorization: Permit2Authorization,
        permit: Option<Eip2612Permit>,
    },
}

impl PayAuthorization {
    pub fn parse(
        asset_transfer_method: Option<&str>,
        eip3009: Option<ReceiveAuthorization>,
        permit2: Option<Permit2Authorization>,
        permit: Option<Eip2612Permit>,
    ) -> Result<Self, PayError> {
        if permit.is_some() && permit2.is_none() {
            return Err(PayError::InvalidRequest(
                "`eip2612Permit` only applies to a permit2 payment".into(),
            ));
        }

        let authorization = match (eip3009, permit2) {
            (Some(auth), None) => Self::Eip3009(auth),
            (None, Some(authorization)) => Self::Permit2 {
                authorization,
                permit,
            },
            (None, None) => {
                return Err(PayError::InvalidRequest(
                    "one of `authorization` or `permit2Authorization` is required".into(),
                ));
            }
            (Some(_), Some(_)) => {
                return Err(PayError::InvalidRequest(
                    "provide exactly one of `authorization` or `permit2Authorization`".into(),
                ));
            }
        };

        match asset_transfer_method.map(str::trim) {
            None | Some("") => {}
            Some(method) if method == authorization.method() => {}
            Some(method @ (ASSET_TRANSFER_METHOD_EIP3009 | ASSET_TRANSFER_METHOD_PERMIT2)) => {
                return Err(PayError::InvalidRequest(format!(
                    "assetTransferMethod is {method} but a {} authorization was supplied",
                    authorization.method()
                )));
            }
            Some(other) => {
                return Err(PayError::UnsupportedTransferMethod(other.to_string()));
            }
        }

        Ok(authorization)
    }

    pub fn from(&self) -> Address {
        match self {
            Self::Eip3009(auth) => auth.from,
            Self::Permit2 { authorization, .. } => authorization.from,
        }
    }

    fn method(&self) -> &'static str {
        match self {
            Self::Eip3009(_) => ASSET_TRANSFER_METHOD_EIP3009,
            Self::Permit2 { .. } => ASSET_TRANSFER_METHOD_PERMIT2,
        }
    }
}

pub async fn verify_pay(
    relayer: &Relayer,
    limits: &SponsorLimits,
    terms: &PayTerms,
    auth: &PayAuthorization,
    now: u64,
) -> Result<(), PayError> {
    let token = DepositToken::new(terms.asset, relayer.provider());

    match auth {
        PayAuthorization::Eip3009(auth) => {
            verify_pay_eip3009(relayer, &token, terms, auth, now).await?
        }
        PayAuthorization::Permit2 {
            authorization,
            permit,
        } => {
            verify_pay_permit2(relayer, &token, terms, authorization, permit.as_ref(), now).await?
        }
    }

    let balance =
        token.balanceOf(auth.from()).call().await.map_err(|err| {
            PayError::Chain(anyhow::Error::new(err).context("read debtor balance"))
        })?;
    if balance < terms.amount {
        return Err(PayError::InsufficientBalance {
            balance,
            needed: terms.amount,
        });
    }

    // The sponsored permit has not landed yet, so simulating now would always revert.
    if matches!(
        auth,
        PayAuthorization::Permit2 {
            permit: Some(_),
            ..
        }
    ) {
        tracing::debug!(
            asset = %terms.asset,
            "skipping simulation: the sponsored permit lands before the payment"
        );
        return Ok(());
    }

    let estimated = estimate_pay_gas(relayer, terms, auth).await?;
    if estimated > limits.max_gas {
        return Err(PayError::GasCeilingExceeded {
            estimated,
            ceiling: limits.max_gas,
        });
    }

    Ok(())
}

async fn verify_pay_eip3009(
    relayer: &Relayer,
    token: &DepositToken::DepositTokenInstance<alloy::providers::DynProvider>,
    terms: &PayTerms,
    auth: &ReceiveAuthorization,
    now: u64,
) -> Result<(), PayError> {
    let valid_before = auth.validBefore.saturating_to::<u64>();
    if valid_before <= now {
        return Err(PayError::Expired { valid_before, now });
    }
    let valid_after = auth.validAfter.saturating_to::<u64>();
    if valid_after > now {
        return Err(PayError::NotYetValid { valid_after, now });
    }
    if auth.nonce != terms.cycle_id {
        return Err(PayError::InvalidRequest(format!(
            "the authorization's nonce {:#x} must name the cycle {:#x} it settles",
            auth.nonce, terms.cycle_id
        )));
    }

    let domain_separator = relayer.token_domain_separator(terms.asset).await?;
    let digest = receive_authorization_digest(
        domain_separator,
        auth.from,
        terms.clearing_house,
        terms.amount,
        auth.validAfter,
        auth.validBefore,
        auth.nonce,
    );
    let recovered = recover_signer(&digest, auth.r, auth.s, auth.v)
        .map_err(|err| PayError::MalformedSignature(err.to_string()))?;
    if recovered != auth.from {
        return Err(PayError::SignatureMismatch {
            recovered,
            declared: auth.from,
        });
    }

    match token.authorizationState(auth.from, auth.nonce).call().await {
        Ok(true) => return Err(PayError::NonceAlreadyUsed),
        Ok(false) => {}
        Err(err) => tracing::debug!(
            asset = %terms.asset,
            error = %err,
            "token does not expose authorizationState; relying on simulation for replay detection"
        ),
    }

    Ok(())
}

async fn verify_pay_permit2(
    relayer: &Relayer,
    token: &DepositToken::DepositTokenInstance<alloy::providers::DynProvider>,
    terms: &PayTerms,
    auth: &Permit2Authorization,
    permit: Option<&Eip2612Permit>,
    now: u64,
) -> Result<(), PayError> {
    let deadline = auth.deadline.saturating_to::<u64>();
    if deadline <= now {
        return Err(PayError::Expired {
            valid_before: deadline,
            now,
        });
    }
    if auth.nonce != U256::from_be_bytes(terms.cycle_id.0) {
        return Err(PayError::InvalidRequest(format!(
            "the authorization's nonce {:#x} must name the cycle {:#x} it settles",
            auth.nonce, terms.cycle_id
        )));
    }

    let digest = permit_transfer_from_digest(
        permit2_domain_separator(relayer.chain_id()),
        terms.asset,
        terms.amount,
        terms.clearing_house,
        auth.nonce,
        auth.deadline,
    );
    require_signer_from_bytes(&digest, auth.signature.as_ref(), auth.from)?;

    ensure_permit2_allowance(
        relayer,
        token,
        terms.asset,
        terms.amount,
        auth.from,
        permit,
        now,
    )
    .await?;
    Ok(())
}

async fn estimate_pay_gas(
    relayer: &Relayer,
    terms: &PayTerms,
    auth: &PayAuthorization,
) -> Result<u64, PayError> {
    let contract = relayer.clearing_house(terms.clearing_house);
    let from = relayer.address();
    match auth {
        PayAuthorization::Eip3009(auth) => {
            contract
                .payNetDebitWithAuthorization(
                    terms.cycle_id,
                    terms.amount,
                    terms.proof.clone(),
                    chain_auth(auth),
                )
                .from(from)
                .estimate_gas()
                .await
        }
        PayAuthorization::Permit2 { authorization, .. } => {
            contract
                .payNetDebitWithPermit2(
                    terms.cycle_id,
                    terms.amount,
                    terms.proof.clone(),
                    chain_permit2_auth(authorization),
                )
                .from(from)
                .estimate_gas()
                .await
        }
    }
    .map_err(classify_pay_call_error)
}

pub async fn submit_pay(
    relayer: &Relayer,
    guard: &Arc<SponsorGuard>,
    terms: &PayTerms,
    auth: &PayAuthorization,
    now: u64,
) -> Result<B256, PayError> {
    verify_pay(relayer, guard.limits(), terms, auth, now).await?;

    let _permit: SponsorPermit = guard.reserve(terms.debtor, terms.dedup_key())?;

    let balance = relayer.cached_balance().await?;
    guard.check_relayer_balance(balance)?;

    if let PayAuthorization::Permit2 {
        authorization,
        permit: Some(permit),
    } = auth
        && needs_permit2_allowance(relayer, terms.asset, terms.amount, authorization.from).await?
    {
        submit_permit(
            relayer,
            terms.asset,
            authorization.from,
            permit,
            guard.limits().max_gas,
        )
        .await?;
    }

    let contract = relayer.clearing_house(terms.clearing_house);
    // Explicit gas limit: an estimate is advisory, a limit is enforced.
    let gas = guard.limits().max_gas;
    let pending = match auth {
        PayAuthorization::Eip3009(auth) => {
            contract
                .payNetDebitWithAuthorization(
                    terms.cycle_id,
                    terms.amount,
                    terms.proof.clone(),
                    chain_auth(auth),
                )
                .gas(gas)
                .send()
                .await
        }
        PayAuthorization::Permit2 { authorization, .. } => {
            contract
                .payNetDebitWithPermit2(
                    terms.cycle_id,
                    terms.amount,
                    terms.proof.clone(),
                    chain_permit2_auth(authorization),
                )
                .gas(gas)
                .send()
                .await
        }
    }
    .map_err(|err| PayError::Broadcast(err.to_string()))?;

    // Past this point the transaction is on the wire, so a failure is no longer safe to retry.
    let tx_hash = *pending.tx_hash();
    let receipt = pending
        .get_receipt()
        .await
        .map_err(|err| PayError::ReceiptUnavailable {
            tx_hash,
            reason: err.to_string(),
        })?;

    if !receipt.status() {
        return Err(PayError::RevertedOnChain {
            tx_hash: receipt.transaction_hash,
        });
    }

    Ok(receipt.transaction_hash)
}

fn chain_auth(auth: &ReceiveAuthorization) -> ClearingHouse::ReceiveAuthorization {
    ClearingHouse::ReceiveAuthorization {
        from: auth.from,
        validAfter: auth.validAfter,
        validBefore: auth.validBefore,
        nonce: auth.nonce,
        v: auth.v,
        r: auth.r,
        s: auth.s,
    }
}

fn chain_permit2_auth(auth: &Permit2Authorization) -> ClearingHouse::Permit2Authorization {
    ClearingHouse::Permit2Authorization {
        from: auth.from,
        nonce: auth.nonce,
        deadline: auth.deadline,
        signature: auth.signature.clone(),
    }
}

pub fn parse_creditor(value: &str) -> Result<Address, ClaimError> {
    value
        .trim()
        .parse()
        .map_err(|_| ClaimError::InvalidRequest(format!("invalid creditor address: {value}")))
}

pub fn parse_pay_cycle_id(value: &str) -> Result<&str, PayError> {
    parse_cycle_id(value).map_err(|err| PayError::InvalidRequest(err.to_string()))
}

pub fn parse_cycle_id(value: &str) -> Result<&str, ClaimError> {
    let cycle_id = value.trim();
    if cycle_id.is_empty() {
        return Err(ClaimError::InvalidRequest("cycleId cannot be empty".into()));
    }
    if is_cycle_text_id(cycle_id) {
        return Ok(cycle_id);
    }
    let hint = if cycle_id.parse::<B256>().is_ok() {
        "that is the cycle's on-chain hash; pass core's text id (`cycle_id_text`)"
    } else {
        "expected core's text id: `<lowercase asset address>:<period start in unix seconds>`"
    };
    Err(ClaimError::InvalidRequest(format!(
        "invalid cycle id {cycle_id}: {hint}"
    )))
}

fn is_cycle_text_id(value: &str) -> bool {
    let Some((asset, period_start)) = value.split_once(':') else {
        return false;
    };
    let lowercase_address = asset.len() == 42
        && asset.starts_with("0x")
        && asset[2..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let unix_seconds = period_start
        .parse::<i64>()
        .is_ok_and(|secs| secs >= 0 && secs.to_string() == period_start);
    lowercase_address && unix_seconds
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error_code::{ErrorCode, Refusal};
    use alloy::primitives::{U256, address};
    use alloy::transports::RpcError;

    #[test]
    fn data_less_revert_is_a_simulation_revert() {
        let payload = serde_json::json!({ "code": 3, "message": "execution reverted" });
        let err = classify_call_error(alloy::contract::Error::TransportError(RpcError::ErrorResp(
            serde_json::from_value(payload).expect("error payload"),
        )));
        assert_eq!(err.code(), ErrorCode::SimulationReverted);
    }

    fn terms(cycle_id: B256) -> ClaimTerms {
        ClaimTerms {
            clearing_house: address!("00000000000000000000000000000000c1ea4111"),
            cycle_id,
            creditor: address!("000000000000000000000000000000000000c0ed"),
            amount: U256::from(1_000u64),
            proof: Vec::new(),
        }
    }

    #[test]
    fn a_claim_dedups_on_its_cycle() {
        let cycle = B256::repeat_byte(0xaa);
        assert_eq!(terms(cycle).dedup_key(), cycle);
    }

    #[test]
    fn claims_for_different_cycles_do_not_collide() {
        assert_ne!(
            terms(B256::repeat_byte(0xaa)).dedup_key(),
            terms(B256::repeat_byte(0xbb)).dedup_key()
        );
    }

    #[test]
    fn a_malformed_creditor_is_rejected() {
        let err = parse_creditor("not-an-address").expect_err("invalid address");
        assert_eq!(err.code(), ErrorCode::InvalidPayload);
    }

    const USDC_CYCLE: &str = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000";

    #[test]
    fn the_text_id_core_writes_is_accepted() {
        assert_eq!(
            parse_cycle_id(&format!(" {USDC_CYCLE} ")).unwrap(),
            USDC_CYCLE
        );
        let native = format!("{:#x}:0", Address::ZERO);
        assert_eq!(parse_cycle_id(&native).unwrap(), native);
        let latest = format!("{:#x}:{}", Address::ZERO, i64::MAX);
        assert_eq!(parse_cycle_id(&latest).unwrap(), latest);
    }

    #[test]
    fn the_on_chain_hash_is_refused_with_a_pointer_to_the_text_id() {
        let hash = format!("{:#x}", B256::repeat_byte(0xaa));
        let err = parse_cycle_id(&hash).expect_err("hash");
        assert_eq!(err.code(), ErrorCode::InvalidPayload);
        assert!(err.to_string().contains("cycle_id_text"), "{err}");
    }

    #[test]
    fn a_text_id_spelled_differently_from_cores_is_refused() {
        for other in [
            "eth:1800000000",
            "0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913:1800000000",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda0291:1800000000",
            "833589fcd6edb6e08f4c7c32d4f71b54bda02913:1800000000",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:01800000000",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:+1800000000",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:-1",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:9223372036854775808",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        ] {
            let err = parse_cycle_id(other).expect_err(other);
            assert_eq!(err.code(), ErrorCode::InvalidPayload, "{other}");
        }
    }

    #[test]
    fn a_cycle_id_that_could_escape_its_path_segment_is_rejected() {
        for hostile in [
            "",
            "a/b",
            "..",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1?admin",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1#x",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1/../x",
            "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913: 1",
        ] {
            let err = parse_cycle_id(hostile).expect_err(hostile);
            assert_eq!(err.code(), ErrorCode::InvalidPayload, "{hostile}");
        }
    }

    fn eip3009_auth(from: Address) -> ReceiveAuthorization {
        ReceiveAuthorization {
            from,
            validAfter: U256::ZERO,
            validBefore: U256::from(2_000_000_000u64),
            nonce: B256::repeat_byte(0xaa),
            v: 27,
            r: B256::ZERO,
            s: B256::ZERO,
        }
    }

    fn permit2_auth(from: Address) -> Permit2Authorization {
        Permit2Authorization {
            from,
            nonce: U256::from_be_bytes(B256::repeat_byte(0xaa).0),
            deadline: U256::from(2_000_000_000u64),
            signature: vec![0u8; 65].into(),
        }
    }

    fn eip2612_permit() -> Eip2612Permit {
        Eip2612Permit {
            value: U256::MAX,
            deadline: U256::from(2_000_000_000u64),
            v: 27,
            r: B256::repeat_byte(0x11),
            s: B256::repeat_byte(0x22),
        }
    }

    #[test]
    fn parse_defaults_to_eip3009_when_method_is_absent() {
        let auth =
            PayAuthorization::parse(None, Some(eip3009_auth(Address::ZERO)), None, None).unwrap();
        assert!(matches!(auth, PayAuthorization::Eip3009(_)));
    }

    #[test]
    fn parse_accepts_a_permit2_authorization() {
        let auth = PayAuthorization::parse(
            Some("permit2"),
            None,
            Some(permit2_auth(Address::ZERO)),
            None,
        )
        .unwrap();
        assert!(matches!(
            auth,
            PayAuthorization::Permit2 { permit: None, .. }
        ));
    }

    #[test]
    fn parse_accepts_a_sponsored_permit_alongside_permit2() {
        let auth = PayAuthorization::parse(
            None,
            None,
            Some(permit2_auth(Address::ZERO)),
            Some(eip2612_permit()),
        )
        .unwrap();
        assert!(matches!(
            auth,
            PayAuthorization::Permit2 {
                permit: Some(_),
                ..
            }
        ));
    }

    #[test]
    fn parse_rejects_a_permit_without_permit2() {
        let err = PayAuthorization::parse(
            None,
            Some(eip3009_auth(Address::ZERO)),
            None,
            Some(eip2612_permit()),
        )
        .expect_err("expected rejection");
        assert_eq!(err.code(), ErrorCode::InvalidPayload);
    }

    #[test]
    fn parse_rejects_a_method_that_contradicts_the_payload() {
        let err = PayAuthorization::parse(
            Some("permit2"),
            Some(eip3009_auth(Address::ZERO)),
            None,
            None,
        )
        .expect_err("expected mismatch rejection");
        assert_eq!(err.code(), ErrorCode::InvalidPayload);
    }

    #[test]
    fn parse_requires_exactly_one_authorization() {
        let none = PayAuthorization::parse(None, None, None, None)
            .expect_err("expected missing rejection");
        assert_eq!(none.code(), ErrorCode::InvalidPayload);

        let both = PayAuthorization::parse(
            None,
            Some(eip3009_auth(Address::ZERO)),
            Some(permit2_auth(Address::ZERO)),
            None,
        )
        .expect_err("expected both-authorizations rejection");
        assert_eq!(both.code(), ErrorCode::InvalidPayload);
    }

    #[test]
    fn parse_rejects_an_unknown_transfer_method() {
        let err = PayAuthorization::parse(
            Some("erc7710"),
            Some(eip3009_auth(Address::ZERO)),
            None,
            None,
        )
        .expect_err("expected unknown-method rejection");
        assert_eq!(err.code(), ErrorCode::UnsupportedTransferMethod);
    }

    #[test]
    fn the_debtor_is_the_signer_in_both_schemes() {
        let debtor = address!("00000000000000000000000000000000000000d1");
        let eip3009 =
            PayAuthorization::parse(None, Some(eip3009_auth(debtor)), None, None).unwrap();
        assert_eq!(eip3009.from(), debtor);
        let permit2 =
            PayAuthorization::parse(None, None, Some(permit2_auth(debtor)), None).unwrap();
        assert_eq!(permit2.from(), debtor);
    }
}
