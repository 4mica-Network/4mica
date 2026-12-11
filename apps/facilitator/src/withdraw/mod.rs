mod error;

use std::sync::Arc;

use alloy::primitives::{Address, B256, Signature, U256};
use alloy::providers::Provider;
use sdk_4mica::contract::Core4Mica::{
    WithdrawalCancelAuthorization, WithdrawalRequestAuthorization, WithdrawalRequestToAuthorization,
};
use sdk_4mica::digest::{
    eip712_digest_for_cancel_withdrawal, eip712_digest_for_request_withdrawal,
    eip712_digest_for_request_withdrawal_to,
};

use crate::limits::{SponsorGuard, SponsorLimits, SponsorPermit};
use crate::relayer::Relayer;

pub use error::WithdrawError;

use error::classify_call_error;

#[derive(Debug)]
pub enum WithdrawIntent {
    Request(WithdrawalRequestAuthorization),
    /// A request whose payout goes to the recipient the user signed over, not to the user.
    RequestTo(WithdrawalRequestToAuthorization),
    Cancel(WithdrawalCancelAuthorization),
    Finalize {
        user: Address,
        asset: Address,
    },
}

impl WithdrawIntent {
    pub fn user(&self) -> Address {
        match self {
            Self::Request(auth) => auth.user,
            Self::RequestTo(auth) => auth.user,
            Self::Cancel(auth) => auth.user,
            Self::Finalize { user, .. } => *user,
        }
    }

    pub fn asset(&self) -> Address {
        match self {
            Self::Request(auth) => auth.asset,
            Self::RequestTo(auth) => auth.asset,
            Self::Cancel(auth) => auth.asset,
            Self::Finalize { asset, .. } => *asset,
        }
    }

    pub fn dedup_key(&self) -> B256 {
        match self {
            Self::Request(auth) => auth.nonce,
            Self::RequestTo(auth) => auth.nonce,
            Self::Cancel(auth) => auth.nonce,
            Self::Finalize { asset, .. } => asset.into_word(),
        }
    }

    pub fn action(&self) -> &'static str {
        match self {
            Self::Request(_) => "request",
            Self::RequestTo(_) => "requestTo",
            Self::Cancel(_) => "cancel",
            Self::Finalize { .. } => "finalize",
        }
    }

    pub fn amount(&self) -> Option<U256> {
        match self {
            Self::Request(auth) => Some(auth.amount),
            Self::RequestTo(auth) => Some(auth.amount),
            _ => None,
        }
    }

    /// The recipient a `requestTo` signs over, exactly as signed: the contract reads the zero
    /// address as "pay the user". `None` for every other action, finalization included, which
    /// pays whatever the pending request names.
    pub fn recipient(&self) -> Option<Address> {
        match self {
            Self::RequestTo(auth) => Some(auth.recipient),
            _ => None,
        }
    }
}

pub async fn verify(
    relayer: &Relayer,
    limits: &SponsorLimits,
    intent: &WithdrawIntent,
    now: u64,
) -> Result<(), WithdrawError> {
    match intent {
        WithdrawIntent::Request(auth) => {
            check_window(auth.validAfter, auth.validBefore, now)?;
            let digest = eip712_digest_for_request_withdrawal(
                relayer.core_domain_separator().await?,
                auth.user,
                auth.asset,
                auth.amount,
                auth.validAfter,
                auth.validBefore,
                auth.nonce,
            );
            check_signature(relayer, &digest, &auth.signature, auth.user).await?;
            check_nonce(relayer, auth.user, auth.nonce).await?;
        }
        WithdrawIntent::RequestTo(auth) => {
            check_window(auth.validAfter, auth.validBefore, now)?;
            let digest = eip712_digest_for_request_withdrawal_to(
                relayer.core_domain_separator().await?,
                auth.user,
                auth.asset,
                auth.amount,
                auth.recipient,
                auth.validAfter,
                auth.validBefore,
                auth.nonce,
            );
            check_signature(relayer, &digest, &auth.signature, auth.user).await?;
            check_nonce(relayer, auth.user, auth.nonce).await?;
        }
        WithdrawIntent::Cancel(auth) => {
            check_window(auth.validAfter, auth.validBefore, now)?;
            let digest = eip712_digest_for_cancel_withdrawal(
                relayer.core_domain_separator().await?,
                auth.user,
                auth.asset,
                auth.validAfter,
                auth.validBefore,
                auth.nonce,
            );
            check_signature(relayer, &digest, &auth.signature, auth.user).await?;
            check_nonce(relayer, auth.user, auth.nonce).await?;
        }
        WithdrawIntent::Finalize { .. } => {}
    }

    let estimated = estimate_gas(relayer, intent).await?;
    if estimated > limits.max_gas {
        return Err(WithdrawError::GasCeilingExceeded {
            estimated,
            ceiling: limits.max_gas,
        });
    }

    Ok(())
}

fn check_window(valid_after: U256, valid_before: U256, now: u64) -> Result<(), WithdrawError> {
    let valid_before = valid_before.saturating_to::<u64>();
    if valid_before <= now {
        return Err(WithdrawError::Expired { valid_before, now });
    }
    let valid_after = valid_after.saturating_to::<u64>();
    if valid_after > now {
        return Err(WithdrawError::NotYetValid { valid_after, now });
    }
    Ok(())
}

async fn check_signature(
    relayer: &Relayer,
    digest: &B256,
    signature: &[u8],
    declared: Address,
) -> Result<(), WithdrawError> {
    let parsed = Signature::try_from(signature).map_err(|err| {
        WithdrawError::MalformedSignature(format!("invalid withdrawal signature: {err}"))
    })?;
    let recovered = parsed.recover_address_from_prehash(digest).map_err(|err| {
        WithdrawError::MalformedSignature(format!("unrecoverable signature: {err}"))
    })?;
    if recovered == declared {
        return Ok(());
    }

    let code = relayer
        .provider()
        .get_code_at(declared)
        .await
        .map_err(|err| WithdrawError::Chain(anyhow::Error::new(err).context("eth_getCode")))?;
    if code.is_empty() {
        return Err(WithdrawError::SignatureMismatch {
            recovered,
            declared,
        });
    }

    tracing::debug!(
        user = %declared,
        "declared user is a contract; deferring signature validation to EIP-1271 on-chain"
    );
    Ok(())
}

async fn check_nonce(relayer: &Relayer, user: Address, nonce: B256) -> Result<(), WithdrawError> {
    let used = relayer
        .contract()
        .authorizationState(user, nonce)
        .call()
        .await
        .map_err(classify_call_error)?;
    if used {
        return Err(WithdrawError::NonceAlreadyUsed);
    }
    Ok(())
}

async fn estimate_gas(relayer: &Relayer, intent: &WithdrawIntent) -> Result<u64, WithdrawError> {
    let contract = relayer.contract();
    let from = relayer.address();
    match intent {
        WithdrawIntent::Request(auth) => {
            contract
                .requestWithdrawalWithAuthorization(auth.clone())
                .from(from)
                .estimate_gas()
                .await
        }
        WithdrawIntent::RequestTo(auth) => {
            contract
                .requestWithdrawalToWithAuthorization(auth.clone())
                .from(from)
                .estimate_gas()
                .await
        }
        WithdrawIntent::Cancel(auth) => {
            contract
                .cancelWithdrawalWithAuthorization(auth.clone())
                .from(from)
                .estimate_gas()
                .await
        }
        WithdrawIntent::Finalize { user, asset } => {
            contract
                .finalizeWithdrawalFor(*user, *asset)
                .from(from)
                .estimate_gas()
                .await
        }
    }
    .map_err(classify_call_error)
}

pub async fn submit(
    relayer: &Relayer,
    guard: &Arc<SponsorGuard>,
    intent: &WithdrawIntent,
    now: u64,
) -> Result<B256, WithdrawError> {
    verify(relayer, guard.limits(), intent, now).await?;

    // `user` is proven from here on, except for finalization, which pays whoever the pending
    // request names regardless of who asks.
    let _permit: SponsorPermit = guard.reserve(intent.user(), intent.dedup_key())?;

    let balance = relayer.cached_balance().await?;
    guard.check_relayer_balance(balance)?;

    let contract = relayer.contract();
    // Explicit gas limit: an estimate is advisory, a limit is enforced.
    let gas = guard.limits().max_gas;
    let pending = match intent {
        WithdrawIntent::Request(auth) => {
            contract
                .requestWithdrawalWithAuthorization(auth.clone())
                .gas(gas)
                .send()
                .await
        }
        WithdrawIntent::RequestTo(auth) => {
            contract
                .requestWithdrawalToWithAuthorization(auth.clone())
                .gas(gas)
                .send()
                .await
        }
        WithdrawIntent::Cancel(auth) => {
            contract
                .cancelWithdrawalWithAuthorization(auth.clone())
                .gas(gas)
                .send()
                .await
        }
        WithdrawIntent::Finalize { user, asset } => {
            contract
                .finalizeWithdrawalFor(*user, *asset)
                .gas(gas)
                .send()
                .await
        }
    }
    .map_err(|err| WithdrawError::Broadcast(err.to_string()))?;

    // Past this point the transaction is on the wire, so a failure is no longer safe to retry.
    let tx_hash = *pending.tx_hash();
    let receipt = pending
        .get_receipt()
        .await
        .map_err(|err| WithdrawError::ReceiptUnavailable {
            tx_hash,
            reason: err.to_string(),
        })?;

    if !receipt.status() {
        return Err(WithdrawError::RevertedOnChain {
            tx_hash: receipt.transaction_hash,
        });
    }

    Ok(receipt.transaction_hash)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error_code::{ErrorCode, Refusal};
    use alloy::primitives::{address, b256};

    fn request(nonce: B256) -> WithdrawIntent {
        WithdrawIntent::Request(WithdrawalRequestAuthorization {
            user: address!("00000000000000000000000000000000000000a1"),
            asset: address!("000000000000000000000000000000000000da0c"),
            amount: U256::from(1_000u64),
            validAfter: U256::ZERO,
            validBefore: U256::from(2_000_000_000u64),
            nonce,
            signature: vec![0u8; 65].into(),
        })
    }

    #[test]
    fn a_signed_intent_dedups_on_its_nonce() {
        let nonce = b256!("dead00000000000000000000000000000000000000000000000000000000beef");
        assert_eq!(request(nonce).dedup_key(), nonce);
    }

    fn request_to(recipient: Address) -> WithdrawIntent {
        WithdrawIntent::RequestTo(WithdrawalRequestToAuthorization {
            user: address!("00000000000000000000000000000000000000a1"),
            asset: address!("000000000000000000000000000000000000da0c"),
            amount: U256::from(1_000u64),
            recipient,
            validAfter: U256::ZERO,
            validBefore: U256::from(2_000_000_000u64),
            nonce: b256!("dead00000000000000000000000000000000000000000000000000000000beef"),
            signature: vec![0u8; 65].into(),
        })
    }

    #[test]
    fn a_request_naming_a_recipient_reports_it_and_keeps_the_signers_identity() {
        let recipient = address!("00000000000000000000000000000000000000b2");
        let intent = request_to(recipient);
        assert_eq!(intent.action(), "requestTo");
        assert_eq!(intent.recipient(), Some(recipient));
        assert_eq!(
            intent.user(),
            address!("00000000000000000000000000000000000000a1"),
            "limits and the echoed user are the signer's, never the recipient's"
        );
        assert_eq!(intent.amount(), Some(U256::from(1_000u64)));
        assert_eq!(
            intent.dedup_key(),
            b256!("dead00000000000000000000000000000000000000000000000000000000beef")
        );
    }

    #[test]
    fn only_a_request_naming_a_recipient_reports_one() {
        assert_eq!(request(B256::ZERO).recipient(), None);
        let finalize = WithdrawIntent::Finalize {
            user: address!("00000000000000000000000000000000000000a1"),
            asset: address!("000000000000000000000000000000000000da0c"),
        };
        assert_eq!(finalize.recipient(), None);
    }

    #[test]
    fn finalization_dedups_on_the_asset() {
        let asset = address!("000000000000000000000000000000000000da0c");
        let intent = WithdrawIntent::Finalize {
            user: address!("00000000000000000000000000000000000000a1"),
            asset,
        };
        assert_eq!(intent.dedup_key(), asset.into_word());
    }

    #[test]
    fn the_window_rejects_an_expired_authorization() {
        let err = check_window(U256::ZERO, U256::from(100u64), 100).expect_err("expired");
        assert_eq!(err.code(), ErrorCode::AuthorizationExpired);
    }

    #[test]
    fn the_window_rejects_an_authorization_that_is_not_yet_valid() {
        let err =
            check_window(U256::from(200u64), U256::from(300u64), 100).expect_err("not yet valid");
        assert_eq!(err.code(), ErrorCode::AuthorizationNotYetValid);
    }

    #[test]
    fn the_window_accepts_an_authorization_inside_it() {
        check_window(U256::ZERO, U256::from(200u64), 100).expect("inside the window");
    }
}
