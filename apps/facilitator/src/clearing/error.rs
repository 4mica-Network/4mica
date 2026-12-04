//! Clearing-sponsorship failures — claims and debit payments — and how chain errors are turned
//! into them.
//!
//! Mirrors [`crate::withdraw::error`], reusing the same code wherever the meaning is the same, so a
//! client's handling of `rate_limited` or `simulation_reverted` does not depend on which endpoint
//! produced it.

use alloy::primitives::{Address, B256, U256};
use alloy::sol_types::SolInterface;
use serde_json::Value;
use thiserror::Error;

use crate::deposit::{DepositError, Permit2AllowanceDetails, revert_without_data};
use crate::error_code::{ErrorCode, Refusal};
use crate::limits::ThrottleError;
use crate::relayer::{ClearingHouse::ClearingHouseErrors, NoRelayer};

#[derive(Debug, Error)]
pub enum ClaimError {
    #[error("{0}")]
    InvalidRequest(String),
    #[error("gas sponsorship is not enabled on this facilitator")]
    NoRelayerConfigured,
    #[error("no relayer is configured for network {0}")]
    NoRelayer(String),
    /// Core would not serve the cycle's terms — an unknown cycle, a participant with no committed
    /// leaf, or an authorization problem between this facilitator and core.
    #[error("could not resolve the clearing action from core: {0}")]
    ActionUnavailable(String),
    /// Core answered, but about a debit rather than the credit that was asked for.
    #[error("core returned a {returned} action for a net-credit claim")]
    ActionMismatch { returned: String },
    #[error("claim would revert: {reason}")]
    SimulationReverted {
        reason: String,
        blocked: Option<ClaimBlock>,
    },
    #[error("chain error: {0:#}")]
    Chain(#[from] anyhow::Error),
    /// Nothing was submitted — safe to retry.
    #[error("failed to broadcast claim: {0}")]
    Broadcast(String),
    /// The transaction *was* broadcast but its outcome is unknown. Distinct from [`Self::Broadcast`]
    /// because retrying risks a double submission; poll `tx_hash` instead.
    #[error("claim {tx_hash} was broadcast but its receipt could not be read: {reason}")]
    ReceiptUnavailable { tx_hash: B256, reason: String },
    /// Mined and reverted, so gas *was* spent. Distinct from [`Self::SimulationReverted`], which
    /// means we declined before spending anything.
    #[error("claim {tx_hash} reverted on-chain")]
    RevertedOnChain { tx_hash: B256 },
    #[error("too many claim requests; retry shortly")]
    RateLimited,
    #[error("address {address} has exceeded its claim rate limit; retry shortly")]
    AddressRateLimited { address: Address },
    #[error("too many claims in flight; retry shortly")]
    TooManyInFlight,
    #[error("this claim is already being submitted")]
    DuplicateInFlight,
    #[error("relayer balance {balance} is at or below the configured floor {floor}")]
    RelayerBalanceTooLow { balance: U256, floor: U256 },
    #[error("claim needs {estimated} gas, above the sponsored ceiling of {ceiling}")]
    GasCeilingExceeded { estimated: u64, ceiling: u64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaimBlock {
    AlreadyClaimed,
    Finalized,
    NotYet,
}

impl ClaimBlock {
    fn of(error: &ClearingHouseErrors) -> Option<Self> {
        match error {
            ClearingHouseErrors::AlreadyClaimed(_) => Some(Self::AlreadyClaimed),
            ClearingHouseErrors::InvalidCycleStatus(e) if e.status == FINALIZED => {
                Some(Self::Finalized)
            }
            ClearingHouseErrors::InvalidCycleStatus(e) if e.status == COMMITTED => {
                Some(Self::NotYet)
            }
            ClearingHouseErrors::CycleNotFound(_)
            | ClearingHouseErrors::PaymentFinalityPending(_)
            | ClearingHouseErrors::CycleUnderfunded(_)
            | ClearingHouseErrors::ClaimExceedsFundedLiquidity(_) => Some(Self::NotYet),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::AlreadyClaimed => "already_claimed",
            Self::Finalized => "cycle_finalized",
            Self::NotYet => "not_claimable_yet",
        }
    }
}

const COMMITTED: u8 = 0;
const FINALIZED: u8 = 2;

impl From<NoRelayer> for ClaimError {
    fn from(err: NoRelayer) -> Self {
        match err {
            NoRelayer::NotConfigured => Self::NoRelayerConfigured,
            NoRelayer::Network(network) => Self::NoRelayer(network),
            unavailable @ NoRelayer::Unavailable(_) => Self::Chain(unavailable.into()),
        }
    }
}

impl From<ThrottleError> for ClaimError {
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

impl ClaimError {
    /// Whether this rejection came from throttling rather than the request itself. The single
    /// source of truth for both [`Self::is_retryable`] and the abuse counters.
    pub fn is_throttling(&self) -> bool {
        matches!(
            self,
            Self::RateLimited
                | Self::AddressRateLimited { .. }
                | Self::TooManyInFlight
                | Self::DuplicateInFlight
        )
    }

    /// Whether the caller should retry the same request later, as opposed to changing it.
    ///
    /// A claim is unusual among the sponsored actions in that an underfunded cycle *does* become
    /// claimable once debtors pay, but that is not visible from the revert alone, so it is left to
    /// the caller rather than guessed at here.
    ///
    /// Deliberately excludes [`Self::ReceiptUnavailable`]: that transaction may still land, so a
    /// retry risks paying the creditor twice.
    pub fn is_retryable(&self) -> bool {
        self.is_throttling()
            || matches!(
                self,
                Self::RelayerBalanceTooLow { .. } | Self::Chain(_) | Self::ActionUnavailable(_)
            )
    }

    /// The transaction this request already broadcast, when it failed after broadcasting.
    pub fn broadcast_tx_hash(&self) -> Option<B256> {
        match self {
            Self::ReceiptUnavailable { tx_hash, .. } | Self::RevertedOnChain { tx_hash } => {
                Some(*tx_hash)
            }
            _ => None,
        }
    }

    pub fn blocked(&self) -> Option<ClaimBlock> {
        match self {
            Self::SimulationReverted { blocked, .. } => *blocked,
            _ => None,
        }
    }

    pub fn outcome(&self) -> (&'static str, bool) {
        match self.blocked() {
            Some(block) => (block.as_str(), block == ClaimBlock::NotYet),
            None => (self.code().as_str(), self.is_retryable()),
        }
    }

    pub fn ends_sweep(&self) -> bool {
        matches!(
            self,
            Self::RateLimited
                | Self::AddressRateLimited { .. }
                | Self::TooManyInFlight
                | Self::RelayerBalanceTooLow { .. }
        )
    }
}

/// Debit-payment sponsorship failures. A payment differs from a claim in carrying the debtor's
/// EIP-3009 signature, so it inherits the deposit flow's signature-shaped rejections on top of the
/// claim flow's action-resolution and throttling ones.
#[derive(Debug, Error)]
pub enum PayError {
    #[error("{0}")]
    InvalidRequest(String),
    #[error("{0}")]
    MalformedSignature(String),
    #[error("unsupported assetTransferMethod {0}")]
    UnsupportedTransferMethod(String),
    #[error("gas sponsorship is not enabled on this facilitator")]
    NoRelayerConfigured,
    #[error("no relayer is configured for network {0}")]
    NoRelayer(String),
    /// Core would not serve the cycle's terms — an unknown cycle, a participant with no committed
    /// leaf, or an authorization problem between this facilitator and core.
    #[error("could not resolve the clearing action from core: {0}")]
    ActionUnavailable(String),
    /// Core answered, but about a credit rather than the debit that was asked for.
    #[error("core returned a {returned} action for a net-debit payment")]
    ActionMismatch { returned: String },
    #[error("authorization expired at {valid_before} (now {now})")]
    Expired { valid_before: u64, now: u64 },
    #[error("authorization is not valid until {valid_after} (now {now})")]
    NotYetValid { valid_after: u64, now: u64 },
    #[error("signature recovers to {recovered}, not the declared debtor {declared}")]
    SignatureMismatch {
        recovered: Address,
        declared: Address,
    },
    #[error("this authorization's nonce has already been used")]
    NonceAlreadyUsed,
    #[error("debtor holds {balance} of the token but the net debit is {needed}")]
    InsufficientBalance { balance: U256, needed: U256 },
    #[error("payment would revert: {0}")]
    SimulationReverted(String),
    #[error("chain error: {0:#}")]
    Chain(#[from] anyhow::Error),
    /// Nothing was submitted — safe to retry.
    #[error("failed to broadcast payment: {0}")]
    Broadcast(String),
    /// The transaction *was* broadcast but its outcome is unknown. Distinct from [`Self::Broadcast`]
    /// because retrying risks a double submission; poll `tx_hash` instead.
    #[error("payment {tx_hash} was broadcast but its receipt could not be read: {reason}")]
    ReceiptUnavailable { tx_hash: B256, reason: String },
    /// Mined and reverted, so gas *was* spent. Distinct from [`Self::SimulationReverted`], which
    /// means we declined before spending anything.
    #[error("payment {tx_hash} reverted on-chain")]
    RevertedOnChain { tx_hash: B256 },
    #[error("too many payment requests; retry shortly")]
    RateLimited,
    #[error("address {address} has exceeded its payment rate limit; retry shortly")]
    AddressRateLimited { address: Address },
    #[error("too many payments in flight; retry shortly")]
    TooManyInFlight,
    #[error("this payment is already being submitted")]
    DuplicateInFlight,
    #[error("relayer balance {balance} is at or below the configured floor {floor}")]
    RelayerBalanceTooLow { balance: U256, floor: U256 },
    #[error("payment needs {estimated} gas, above the sponsored ceiling of {ceiling}")]
    GasCeilingExceeded { estimated: u64, ceiling: u64 },
    /// Permit2's one-time on-chain approval is missing — see
    /// [`DepositError::Permit2AllowanceRequired`], whose semantics (and `eip2612_nonce` escape
    /// hatch) this shares.
    #[error(
        "{} has approved {} of {} to Permit2 but {} is required; sign an EIP-2612 permit or \
         submit a one-time approve(PERMIT2, ...) and retry",
        .0.from, .0.allowance, .0.asset, .0.required
    )]
    Permit2AllowanceRequired(Box<Permit2AllowanceDetails>),
}

/// Re-shapes a failure from the shared Permit2 machinery in [`crate::deposit`] into the payment
/// error space. The variants those helpers can actually produce map one-to-one; anything else is
/// chain trouble and is reported as such rather than invented a new meaning.
impl From<DepositError> for PayError {
    fn from(err: DepositError) -> Self {
        match err {
            DepositError::InvalidRequest(message) => Self::InvalidRequest(message),
            DepositError::MalformedSignature(message) => Self::MalformedSignature(message),
            DepositError::Expired { valid_before, now } => Self::Expired { valid_before, now },
            DepositError::SignatureMismatch {
                recovered,
                declared,
            } => Self::SignatureMismatch {
                recovered,
                declared,
            },
            DepositError::Permit2AllowanceRequired(details) => {
                Self::Permit2AllowanceRequired(details)
            }
            DepositError::SimulationReverted(reason) => Self::SimulationReverted(reason),
            DepositError::Broadcast(message) => Self::Broadcast(message),
            DepositError::ReceiptUnavailable { tx_hash, reason } => {
                Self::ReceiptUnavailable { tx_hash, reason }
            }
            DepositError::RevertedOnChain { tx_hash } => Self::RevertedOnChain { tx_hash },
            DepositError::Chain(err) => Self::Chain(err),
            other => Self::Chain(anyhow::Error::msg(other.to_string())),
        }
    }
}

impl From<NoRelayer> for PayError {
    fn from(err: NoRelayer) -> Self {
        match err {
            NoRelayer::NotConfigured => Self::NoRelayerConfigured,
            NoRelayer::Network(network) => Self::NoRelayer(network),
            unavailable @ NoRelayer::Unavailable(_) => Self::Chain(unavailable.into()),
        }
    }
}

impl From<ThrottleError> for PayError {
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

impl PayError {
    /// Structured detail for [`Self::Permit2AllowanceRequired`], so the fix does not have to be
    /// parsed out of the message.
    pub fn permit2_allowance_details(&self) -> Option<&Permit2AllowanceDetails> {
        match self {
            Self::Permit2AllowanceRequired(details) => Some(details),
            _ => None,
        }
    }

    /// Whether this rejection came from throttling rather than the request itself. The single
    /// source of truth for both [`Self::is_retryable`] and the abuse counters.
    pub fn is_throttling(&self) -> bool {
        matches!(
            self,
            Self::RateLimited
                | Self::AddressRateLimited { .. }
                | Self::TooManyInFlight
                | Self::DuplicateInFlight
        )
    }

    /// Whether the caller should retry the same request later, as opposed to changing it.
    ///
    /// Deliberately excludes [`Self::ReceiptUnavailable`]: that transaction may still land, and its
    /// EIP-3009 nonce with it, so a retry risks paying gas to rediscover `AlreadyPaid`.
    pub fn is_retryable(&self) -> bool {
        self.is_throttling()
            || matches!(
                self,
                Self::RelayerBalanceTooLow { .. } | Self::Chain(_) | Self::ActionUnavailable(_)
            )
    }

    /// The transaction this request already broadcast, when it failed after broadcasting.
    pub fn broadcast_tx_hash(&self) -> Option<B256> {
        match self {
            Self::ReceiptUnavailable { tx_hash, .. } | Self::RevertedOnChain { tx_hash } => {
                Some(*tx_hash)
            }
            _ => None,
        }
    }
}

impl Refusal for ClaimError {
    fn code(&self) -> ErrorCode {
        match self {
            Self::InvalidRequest(_) => ErrorCode::InvalidPayload,
            Self::NoRelayerConfigured | Self::NoRelayer(_) => ErrorCode::SponsorshipUnavailable,
            Self::ActionUnavailable(_) => ErrorCode::ClearingActionUnavailable,
            Self::ActionMismatch { .. } => ErrorCode::ClearingActionMismatch,
            Self::SimulationReverted { .. } => ErrorCode::SimulationReverted,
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
            Self::Broadcast(_) => "the claim could not be broadcast; nothing was submitted".into(),
            Self::ReceiptUnavailable { tx_hash, .. } => {
                format!("claim {tx_hash} was broadcast but its receipt could not be read")
            }
            Self::RelayerBalanceTooLow { .. } => {
                "gas sponsorship is temporarily unavailable; retry later".into()
            }
            Self::GasCeilingExceeded { .. } => {
                "the claim needs more gas than this facilitator sponsors".into()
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

impl Refusal for PayError {
    fn code(&self) -> ErrorCode {
        match self {
            Self::InvalidRequest(_) => ErrorCode::InvalidPayload,
            Self::MalformedSignature(_) | Self::SignatureMismatch { .. } => {
                ErrorCode::InvalidSignature
            }
            Self::UnsupportedTransferMethod(_) => ErrorCode::UnsupportedTransferMethod,
            Self::NoRelayerConfigured | Self::NoRelayer(_) => ErrorCode::SponsorshipUnavailable,
            Self::ActionUnavailable(_) => ErrorCode::ClearingActionUnavailable,
            Self::ActionMismatch { .. } => ErrorCode::ClearingActionMismatch,
            Self::Expired { .. } => ErrorCode::AuthorizationExpired,
            Self::NotYetValid { .. } => ErrorCode::AuthorizationNotYetValid,
            Self::NonceAlreadyUsed => ErrorCode::NonceAlreadyUsed,
            Self::InsufficientBalance { .. } => ErrorCode::InsufficientFunds,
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
            Self::Permit2AllowanceRequired(_) => ErrorCode::Permit2AllowanceRequired,
        }
    }

    fn public_message(&self) -> String {
        match self {
            Self::Chain(_) => "the chain could not be reached; retry shortly".into(),
            Self::Broadcast(_) => {
                "the payment could not be broadcast; nothing was submitted".into()
            }
            Self::ReceiptUnavailable { tx_hash, .. } => {
                format!("payment {tx_hash} was broadcast but its receipt could not be read")
            }
            Self::RelayerBalanceTooLow { .. } => {
                "gas sponsorship is temporarily unavailable; retry later".into()
            }
            Self::GasCeilingExceeded { .. } => {
                "the payment needs more gas than this facilitator sponsors".into()
            }
            other => other.to_string(),
        }
    }

    fn retryable(&self) -> bool {
        self.is_retryable()
    }

    fn details(&self) -> Option<Value> {
        self.permit2_allowance_details()
            .map(Permit2AllowanceDetails::to_json)
    }

    fn transaction(&self) -> Option<B256> {
        self.broadcast_tx_hash()
    }
}

/// Splits an alloy contract error into "the claim would revert" and "the node is unreachable".
///
/// Collapsing both into one variant would report an RPC outage as a permanent, non-retryable
/// revert. Reverts decode against the ClearingHouse error ABI, so a caller sees `AlreadyClaimed`
/// rather than a bare selector.
pub(super) fn classify_call_error(err: alloy::contract::Error) -> ClaimError {
    match split_call_error(err, "claim simulation") {
        CallFailure::Reverted { reason, decoded } => ClaimError::SimulationReverted {
            reason,
            blocked: decoded.as_ref().and_then(ClaimBlock::of),
        },
        CallFailure::Chain(err) => ClaimError::Chain(err),
    }
}

/// [`classify_call_error`], for the debit-payment path.
pub(super) fn classify_pay_call_error(err: alloy::contract::Error) -> PayError {
    match split_call_error(err, "payment simulation") {
        CallFailure::Reverted { reason, .. } => PayError::SimulationReverted(reason),
        CallFailure::Chain(err) => PayError::Chain(err),
    }
}

enum CallFailure {
    Reverted {
        reason: String,
        decoded: Option<ClearingHouseErrors>,
    },
    Chain(anyhow::Error),
}

fn split_call_error(err: alloy::contract::Error, context: &'static str) -> CallFailure {
    let Some(data) = err.as_revert_data() else {
        // A revert with empty data is still the EVM answering; see `revert_without_data`.
        return match revert_without_data(&err) {
            Some(reason) => CallFailure::Reverted {
                reason,
                decoded: None,
            },
            None => CallFailure::Chain(anyhow::Error::new(err).context(context)),
        };
    };

    match ClearingHouseErrors::abi_decode(&data) {
        Ok(decoded) => CallFailure::Reverted {
            reason: describe(&decoded),
            decoded: Some(decoded),
        },
        Err(_) => CallFailure::Reverted {
            reason: alloy::sol_types::decode_revert_reason(&data)
                .unwrap_or_else(|| format!("revert data 0x{}", hex::encode(&data))),
            decoded: None,
        },
    }
}

fn describe(error: &ClearingHouseErrors) -> String {
    match error {
        ClearingHouseErrors::AmountZero(_) => "claim amount is zero".to_string(),
        ClearingHouseErrors::CycleNotFound(e) => {
            format!("clearing cycle {:#x} does not exist on-chain", e.cycleId)
        }
        ClearingHouseErrors::InvalidCycleStatus(e) => format!(
            "clearing cycle {:#x} is in status {} and cannot be claimed against",
            e.cycleId, e.status
        ),
        ClearingHouseErrors::InvalidProof(_) => {
            "the Merkle proof does not prove this creditor and amount".to_string()
        }
        ClearingHouseErrors::AlreadyClaimed(e) => {
            format!("creditor {} has already claimed this cycle", e.creditor)
        }
        ClearingHouseErrors::ClaimExceedsFundedLiquidity(e) => format!(
            "cycle holds {} but the claim needs {}",
            e.available, e.requested
        ),
        ClearingHouseErrors::CycleUnderfunded(e) => format!(
            "cycle is funded to {} of the {} required; it becomes claimable once debtors pay",
            e.available, e.required
        ),
        ClearingHouseErrors::ClaimedCreditExceedsCommitted(e) => format!(
            "claim would take total claims to {}, above the committed {}",
            e.attempted, e.total
        ),
        ClearingHouseErrors::NativeTransferFailed(e) => {
            format!(
                "paying {} failed; it may reject native transfers",
                e.recipient
            )
        }
        ClearingHouseErrors::ClaimConversionShortfall(e) => {
            format!("escrow returned {} of the {} requested", e.got, e.requested)
        }
        ClearingHouseErrors::PaymentFinalityPending(e) => {
            format!(
                "cycle is not claimable until its finality deadline {}",
                e.deadline
            )
        }
        ClearingHouseErrors::AlreadyPaid(e) => {
            format!("debtor {} has already paid this cycle", e.debtor)
        }
        ClearingHouseErrors::PaymentWindowElapsed(e) => {
            format!("the payment window closed at {}", e.deadline)
        }
        ClearingHouseErrors::ResolvedDebitExceedsCommitted(e) => format!(
            "payment would take resolved debit to {}, above the committed {}",
            e.attempted, e.total
        ),
        ClearingHouseErrors::ExactPaymentRequired(e) => format!(
            "the token delivered {} of the {} required",
            e.actual, e.expected
        ),
        ClearingHouseErrors::NativeAssetUnsupported(_) => {
            "a native-asset debit cannot be pulled by authorization".to_string()
        }
        ClearingHouseErrors::AuthorizationCycleMismatch(e) => format!(
            "the authorization's nonce {:#x} does not name cycle {:#x}",
            e.nonce, e.cycleId
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::relayer::ClearingHouse;

    fn blocked(error: ClearingHouseErrors) -> ClaimError {
        ClaimError::SimulationReverted {
            reason: describe(&error),
            blocked: ClaimBlock::of(&error),
        }
    }

    fn status(status: u8) -> ClearingHouseErrors {
        ClearingHouseErrors::InvalidCycleStatus(ClearingHouse::InvalidCycleStatus {
            cycleId: B256::ZERO,
            status,
        })
    }

    #[test]
    fn a_claimed_cycle_is_done() {
        let err = blocked(ClearingHouseErrors::AlreadyClaimed(
            ClearingHouse::AlreadyClaimed {
                cycleId: B256::ZERO,
                creditor: Address::ZERO,
            },
        ));
        assert_eq!(err.outcome(), ("already_claimed", false));
    }

    #[test]
    fn a_finalized_cycle_is_done() {
        assert_eq!(
            blocked(status(FINALIZED)).outcome(),
            ("cycle_finalized", false)
        );
    }

    #[test]
    fn an_uncommitted_or_unfunded_cycle_is_retried() {
        let not_yet = [
            status(COMMITTED),
            ClearingHouseErrors::CycleNotFound(ClearingHouse::CycleNotFound {
                cycleId: B256::ZERO,
            }),
            ClearingHouseErrors::PaymentFinalityPending(ClearingHouse::PaymentFinalityPending {
                deadline: 1,
            }),
            ClearingHouseErrors::CycleUnderfunded(ClearingHouse::CycleUnderfunded {
                available: U256::ZERO,
                required: U256::from(1u8),
            }),
            ClearingHouseErrors::ClaimExceedsFundedLiquidity(
                ClearingHouse::ClaimExceedsFundedLiquidity {
                    available: U256::ZERO,
                    requested: U256::from(1u8),
                },
            ),
        ];
        for error in not_yet {
            assert_eq!(blocked(error).outcome(), ("not_claimable_yet", true));
        }
    }

    #[test]
    fn a_bad_proof_is_reported_as_a_revert() {
        let err = blocked(ClearingHouseErrors::InvalidProof(
            ClearingHouse::InvalidProof {},
        ));
        assert_eq!(err.outcome(), ("simulation_reverted", false));
        assert_eq!(err.code(), ErrorCode::SimulationReverted);
    }

    #[test]
    fn a_blocked_claim_keeps_its_reason_and_retryability() {
        let err = blocked(status(COMMITTED));
        assert_eq!(err.code(), ErrorCode::SimulationReverted);
        assert!(!err.is_retryable());
    }

    #[test]
    fn other_failures_report_their_reason() {
        assert_eq!(ClaimError::RateLimited.outcome(), ("rate_limited", true));
        assert_eq!(
            ClaimError::ActionUnavailable("core returned 404".into()).outcome(),
            ("clearing_action_unavailable", true)
        );
    }

    #[test]
    fn throttling_and_a_low_relayer_end_the_sweep() {
        let ends = [
            ClaimError::RateLimited,
            ClaimError::AddressRateLimited {
                address: Address::ZERO,
            },
            ClaimError::TooManyInFlight,
            ClaimError::RelayerBalanceTooLow {
                balance: U256::ZERO,
                floor: U256::from(1u8),
            },
        ];
        for err in ends {
            assert!(err.ends_sweep(), "{err}");
        }
    }

    #[test]
    fn a_failure_of_one_cycle_does_not_end_the_sweep() {
        let goes_on = [
            ClaimError::DuplicateInFlight,
            blocked(status(COMMITTED)),
            blocked(ClearingHouseErrors::InvalidProof(
                ClearingHouse::InvalidProof {},
            )),
            ClaimError::ActionUnavailable("core returned 404".into()),
            ClaimError::RevertedOnChain {
                tx_hash: B256::ZERO,
            },
        ];
        for err in goes_on {
            assert!(!err.ends_sweep(), "{err}");
        }
    }

    #[test]
    fn only_a_revert_that_says_where_the_claim_stands_is_blocked() {
        assert_eq!(
            blocked(status(FINALIZED)).blocked(),
            Some(ClaimBlock::Finalized)
        );
        assert_eq!(
            blocked(ClearingHouseErrors::InvalidProof(
                ClearingHouse::InvalidProof {},
            ))
            .blocked(),
            None
        );
        assert_eq!(ClaimError::RateLimited.blocked(), None);
    }
}
