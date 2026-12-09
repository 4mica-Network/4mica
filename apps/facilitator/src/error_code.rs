use std::fmt;

use alloy::primitives::B256;
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    InsufficientFunds,
    InvalidNetwork,
    InvalidPayload,
    InvalidPaymentRequirements,
    InvalidTransactionState,
    InvalidX402Version,
    SettlementPending,
    UnexpectedSettleError,
    UnexpectedVerifyError,
    UnsupportedScheme,

    AmountMismatch,
    AssetMismatch,
    CheckpointRequired,
    CycleMismatch,
    DuplicateRequest,
    FutureTimestamp,
    PayerNotRegistered,
    PayerSuspended,
    RecipientMismatch,
    RecipientSuspended,
    StaleTimestamp,
    TimestampNotPastCutoff,
    ValidationMismatch,
    ValidatorNotAllowed,

    BroadcastFailed,
    ChainUnavailable,
    ClearingActionMismatch,
    ClearingActionUnavailable,
    DuplicateInFlight,
    AuthorizationExpired,
    AuthorizationNotYetValid,
    GasCeilingExceeded,
    InvalidSignature,
    NonceAlreadyUsed,
    Permit2AllowanceRequired,
    RateLimited,
    RelayerUnderfunded,
    SimulationReverted,
    SponsorshipUnavailable,
    UnsupportedTransferMethod,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InsufficientFunds => "insufficient_funds",
            Self::InvalidNetwork => "invalid_network",
            Self::InvalidPayload => "invalid_payload",
            Self::InvalidPaymentRequirements => "invalid_payment_requirements",
            Self::InvalidTransactionState => "invalid_transaction_state",
            Self::InvalidX402Version => "invalid_x402_version",
            Self::SettlementPending => "settlement_pending",
            Self::UnexpectedSettleError => "unexpected_settle_error",
            Self::UnexpectedVerifyError => "unexpected_verify_error",
            Self::UnsupportedScheme => "unsupported_scheme",

            Self::AmountMismatch => "invalid_4mica_credit_amount_mismatch",
            Self::AssetMismatch => "invalid_4mica_credit_asset_mismatch",
            Self::CheckpointRequired => "invalid_4mica_credit_checkpoint_required",
            Self::CycleMismatch => "invalid_4mica_credit_cycle_mismatch",
            Self::DuplicateRequest => "invalid_4mica_credit_duplicate_request",
            Self::FutureTimestamp => "invalid_4mica_credit_future_timestamp",
            Self::PayerNotRegistered => "invalid_4mica_credit_payer_not_registered",
            Self::PayerSuspended => "invalid_4mica_credit_payer_suspended",
            Self::RecipientMismatch => "invalid_4mica_credit_recipient_mismatch",
            Self::RecipientSuspended => "invalid_4mica_credit_recipient_suspended",
            Self::StaleTimestamp => "invalid_4mica_credit_stale_timestamp",
            Self::TimestampNotPastCutoff => "invalid_4mica_credit_timestamp_not_past_cutoff",
            Self::ValidationMismatch => "invalid_4mica_credit_validation_mismatch",
            Self::ValidatorNotAllowed => "invalid_4mica_credit_validator_not_allowed",

            Self::BroadcastFailed => "broadcast_failed",
            Self::ChainUnavailable => "chain_unavailable",
            Self::ClearingActionMismatch => "clearing_action_mismatch",
            Self::ClearingActionUnavailable => "clearing_action_unavailable",
            Self::DuplicateInFlight => "duplicate_in_flight",
            Self::AuthorizationExpired => "authorization_expired",
            Self::AuthorizationNotYetValid => "authorization_not_yet_valid",
            Self::GasCeilingExceeded => "gas_ceiling_exceeded",
            Self::InvalidSignature => "invalid_signature",
            Self::NonceAlreadyUsed => "nonce_already_used",
            Self::Permit2AllowanceRequired => "permit2_allowance_required",
            Self::RateLimited => "rate_limited",
            Self::RelayerUnderfunded => "relayer_underfunded",
            Self::SimulationReverted => "simulation_reverted",
            Self::SponsorshipUnavailable => "sponsorship_unavailable",
            Self::UnsupportedTransferMethod => "unsupported_transfer_method",
        }
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

pub trait Refusal: fmt::Display {
    fn code(&self) -> ErrorCode;

    fn public_message(&self) -> String {
        self.to_string()
    }

    fn retryable(&self) -> bool;

    fn details(&self) -> Option<Value> {
        None
    }

    fn transaction(&self) -> Option<B256> {
        None
    }
}

#[derive(Debug, Clone)]
pub struct Failure {
    pub reason: String,
    pub message: String,
    pub retryable: bool,
    pub details: Option<Value>,
    pub transaction: Option<B256>,
}

impl<E: Refusal + ?Sized> From<&E> for Failure {
    fn from(err: &E) -> Self {
        Self {
            reason: err.code().to_string(),
            message: err.public_message(),
            retryable: err.retryable(),
            details: err.details(),
            transaction: err.transaction(),
        }
    }
}
