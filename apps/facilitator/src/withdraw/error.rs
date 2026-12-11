use alloy::primitives::{Address, B256, U256};
use thiserror::Error;

use crate::deposit::classify_core4mica_revert;
use crate::error_code::{ErrorCode, Refusal};
use crate::limits::ThrottleError;
use crate::relayer::NoRelayer;

#[derive(Debug, Error)]
pub enum WithdrawError {
    #[error("{0}")]
    InvalidRequest(String),
    #[error("malformed signature: {0}")]
    MalformedSignature(String),
    #[error("gas sponsorship is not enabled on this facilitator")]
    NoRelayerConfigured,
    #[error("no relayer is configured for network {0}")]
    NoRelayer(String),
    #[error("authorization expired at {valid_before} (now {now})")]
    Expired { valid_before: u64, now: u64 },
    #[error("authorization is not valid until {valid_after} (now {now})")]
    NotYetValid { valid_after: u64, now: u64 },
    #[error("signature recovers to {recovered}, not the declared user {declared}")]
    SignatureMismatch {
        recovered: Address,
        declared: Address,
    },
    #[error("authorization nonce has already been used")]
    NonceAlreadyUsed,
    #[error("withdrawal would revert: {0}")]
    SimulationReverted(String),
    #[error("chain error: {0:#}")]
    Chain(#[from] anyhow::Error),
    #[error("failed to broadcast withdrawal: {0}")]
    Broadcast(String),
    #[error("withdrawal {tx_hash} was broadcast but its receipt could not be read: {reason}")]
    ReceiptUnavailable { tx_hash: B256, reason: String },
    #[error("withdrawal {tx_hash} reverted on-chain")]
    RevertedOnChain { tx_hash: B256 },
    #[error("too many withdrawal requests; retry shortly")]
    RateLimited,
    #[error("address {address} has exceeded its withdrawal rate limit; retry shortly")]
    AddressRateLimited { address: Address },
    #[error("too many withdrawals in flight; retry shortly")]
    TooManyInFlight,
    #[error("this authorization is already being submitted")]
    DuplicateInFlight,
    #[error("relayer balance {balance} is at or below the configured floor {floor}")]
    RelayerBalanceTooLow { balance: U256, floor: U256 },
    #[error("withdrawal needs {estimated} gas, above the sponsored ceiling of {ceiling}")]
    GasCeilingExceeded { estimated: u64, ceiling: u64 },
}

impl From<NoRelayer> for WithdrawError {
    fn from(err: NoRelayer) -> Self {
        match err {
            NoRelayer::NotConfigured => Self::NoRelayerConfigured,
            NoRelayer::Network(network) => Self::NoRelayer(network),
            unavailable @ NoRelayer::Unavailable(_) => Self::Chain(unavailable.into()),
        }
    }
}

impl From<ThrottleError> for WithdrawError {
    fn from(err: ThrottleError) -> Self {
        match err {
            ThrottleError::RateLimited => Self::RateLimited,
            ThrottleError::AddressRateLimited { address } => Self::AddressRateLimited { address },
            ThrottleError::TooManyInFlight => Self::TooManyInFlight,
            ThrottleError::DuplicateInFlight => Self::DuplicateInFlight,
            ThrottleError::RelayerBalanceTooLow { balance, floor } => {
                Self::RelayerBalanceTooLow { balance, floor }
            }
        }
    }
}

impl WithdrawError {
    pub fn is_throttling(&self) -> bool {
        matches!(
            self,
            Self::RateLimited
                | Self::AddressRateLimited { .. }
                | Self::TooManyInFlight
                | Self::DuplicateInFlight
        )
    }

    /// Excludes `ReceiptUnavailable`: it may still land, so a retry risks a double submission.
    pub fn is_retryable(&self) -> bool {
        self.is_throttling() || matches!(self, Self::RelayerBalanceTooLow { .. } | Self::Chain(_))
    }

    pub fn broadcast_tx_hash(&self) -> Option<B256> {
        match self {
            Self::ReceiptUnavailable { tx_hash, .. } | Self::RevertedOnChain { tx_hash } => {
                Some(*tx_hash)
            }
            _ => None,
        }
    }
}

impl Refusal for WithdrawError {
    fn code(&self) -> ErrorCode {
        match self {
            Self::InvalidRequest(_) => ErrorCode::InvalidPayload,
            Self::MalformedSignature(_) | Self::SignatureMismatch { .. } => {
                ErrorCode::InvalidSignature
            }
            Self::NoRelayerConfigured | Self::NoRelayer(_) => ErrorCode::SponsorshipUnavailable,
            Self::Expired { .. } => ErrorCode::AuthorizationExpired,
            Self::NotYetValid { .. } => ErrorCode::AuthorizationNotYetValid,
            Self::NonceAlreadyUsed => ErrorCode::NonceAlreadyUsed,
            Self::SimulationReverted(_) => ErrorCode::SimulationReverted,
            Self::Chain(_) => ErrorCode::ChainUnavailable,
            Self::Broadcast(_) => ErrorCode::BroadcastFailed,
            Self::ReceiptUnavailable { .. } => ErrorCode::SettlementPending,
            Self::RevertedOnChain { .. } => ErrorCode::InvalidTransactionState,
            Self::RateLimited | Self::AddressRateLimited { .. } | Self::TooManyInFlight => {
                ErrorCode::RateLimited
            }
            Self::DuplicateInFlight => ErrorCode::DuplicateInFlight,
            Self::RelayerBalanceTooLow { .. } => ErrorCode::RelayerUnderfunded,
            Self::GasCeilingExceeded { .. } => ErrorCode::GasCeilingExceeded,
        }
    }

    fn public_message(&self) -> String {
        match self {
            Self::Chain(_) => "the chain could not be reached; retry shortly".into(),
            Self::Broadcast(_) => {
                "the withdrawal could not be broadcast; nothing was submitted".into()
            }
            Self::ReceiptUnavailable { tx_hash, .. } => {
                format!("withdrawal {tx_hash} was broadcast but its receipt could not be read")
            }
            Self::RelayerBalanceTooLow { .. } => {
                "gas sponsorship is temporarily unavailable; retry later".into()
            }
            Self::GasCeilingExceeded { .. } => {
                "the withdrawal needs more gas than this facilitator sponsors".into()
            }
            other => other.to_string(),
        }
    }

    fn retryable(&self) -> bool {
        self.is_retryable()
    }

    fn transaction(&self) -> Option<B256> {
        self.broadcast_tx_hash()
    }
}

pub(super) fn classify_call_error(err: alloy::contract::Error) -> WithdrawError {
    match classify_core4mica_revert(&err) {
        Some(reason) => WithdrawError::SimulationReverted(reason),
        None => WithdrawError::Chain(anyhow::Error::new(err).context("withdrawal simulation")),
    }
}
