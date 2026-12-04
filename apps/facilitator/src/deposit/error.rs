//! Deposit failures, and how chain errors are turned into them.
//!
//! Every variant maps to an [`ErrorCode`] so callers branch on an identifier rather than on prose,
//! and [`is_retryable`](DepositError::is_retryable) says whether repeating the identical request
//! could ever help.
//!
//! The distinctions worth knowing are the ones a client acts on differently:
//!
//! * [`Broadcast`](DepositError::Broadcast) — nothing was submitted, safe to retry.
//! * [`ReceiptUnavailable`](DepositError::ReceiptUnavailable) — it *was* submitted and may still
//!   land, so retrying risks a second deposit.
//! * [`RevertedOnChain`](DepositError::RevertedOnChain) — mined and reverted, so gas was spent.
//! * [`SimulationReverted`](DepositError::SimulationReverted) — we declined before spending
//!   anything.

use alloy::primitives::{Address, B256, U256};
use sdk_4mica::contract::Core4Mica::Core4MicaErrors;
use serde_json::{Value, json};
use thiserror::Error;

use crate::error_code::{ErrorCode, Refusal};
use crate::limits::ThrottleError;
use crate::relayer::NoRelayer;

#[derive(Debug, Error)]
pub enum DepositError {
    #[error("{0}")]
    InvalidRequest(String),
    #[error("malformed signature: {0}")]
    MalformedSignature(String),
    #[error("unsupported assetTransferMethod {0}")]
    UnsupportedTransferMethod(String),
    #[error("asset {asset} is not accepted on {networks}")]
    UnsupportedAsset { asset: Address, networks: String },
    #[error("gas sponsorship is not enabled on this facilitator")]
    NoRelayerConfigured,
    #[error("no relayer is configured for network {0}")]
    NoRelayer(String),
    #[error("authorization expired at {valid_before} (now {now})")]
    Expired { valid_before: u64, now: u64 },
    #[error("authorization is not valid until {valid_after} (now {now})")]
    NotYetValid { valid_after: u64, now: u64 },
    #[error("signature recovers to {recovered}, not the declared from {declared}")]
    SignatureMismatch {
        recovered: Address,
        declared: Address,
    },
    #[error("authorization nonce has already been used")]
    NonceAlreadyUsed,
    #[error("{from} holds {balance} of {asset}, needs {amount}")]
    InsufficientBalance {
        from: Address,
        asset: Address,
        balance: U256,
        amount: U256,
    },
    #[error("deposit would revert: {0}")]
    SimulationReverted(String),
    #[error("chain error: {0:#}")]
    Chain(#[from] anyhow::Error),
    /// Nothing was submitted — safe to retry with the same authorization.
    #[error("failed to broadcast deposit: {0}")]
    Broadcast(String),
    /// The transaction *was* broadcast but its outcome is unknown. Distinct from [`Self::Broadcast`]
    /// because retrying risks a double submission; poll `tx_hash` instead.
    #[error("deposit {tx_hash} was broadcast but its receipt could not be read: {reason}")]
    ReceiptUnavailable { tx_hash: B256, reason: String },
    /// Mined and reverted, so gas *was* spent. Distinct from [`Self::SimulationReverted`], which
    /// means we declined before spending anything.
    #[error("deposit {tx_hash} reverted on-chain")]
    RevertedOnChain { tx_hash: B256 },
    #[error("too many deposit requests; retry shortly")]
    RateLimited,
    #[error("address {address} has exceeded its deposit rate limit; retry shortly")]
    AddressRateLimited { address: Address },
    #[error("too many deposits in flight; retry shortly")]
    TooManyInFlight,
    #[error("this authorization is already being submitted")]
    DuplicateInFlight,
    #[error("relayer balance {balance} is at or below the configured floor {floor}")]
    RelayerBalanceTooLow { balance: U256, floor: U256 },
    #[error("deposit needs {estimated} gas, above the sponsored ceiling of {ceiling}")]
    GasCeilingExceeded { estimated: u64, ceiling: u64 },
    /// Permit2's one-time on-chain approval is missing. Distinct because the payer can fix it —
    /// mirrors x402's `PERMIT2_ALLOWANCE_REQUIRED` precondition.
    ///
    /// Carries `eip2612_nonce` when the token supports EIP-2612, so a client can sign a sponsored
    /// permit and retry **without an Ethereum RPC of its own** — the nonce is the only input it
    /// could not otherwise obtain. `None` means the token has no EIP-2612 surface and the payer
    /// must submit the approval themselves.
    ///
    /// Boxed: it is the largest variant by some margin, and inlining it would widen every
    /// `Result<_, DepositError>` on the hot path.
    #[error(
        "{} has approved {} of {} to Permit2 but {} is required; sign an EIP-2612 permit or \
         submit a one-time approve(PERMIT2, ...) and retry",
        .0.from, .0.allowance, .0.asset, .0.required
    )]
    Permit2AllowanceRequired(Box<Permit2AllowanceDetails>),
}

/// Everything a client needs to fix a missing Permit2 approval without reading the chain.
#[derive(Debug, Clone)]
pub struct Permit2AllowanceDetails {
    pub from: Address,
    pub asset: Address,
    pub spender: Address,
    pub allowance: U256,
    pub required: U256,
    /// Present when the token supports EIP-2612, i.e. when the approval can be sponsored.
    pub eip2612_nonce: Option<U256>,
}

impl Permit2AllowanceDetails {
    /// `eip2612Nonce` is the one value a client with no chain access cannot derive. Present means
    /// the approval can be sponsored: sign an EIP-2612 permit and retry. Absent means the payer
    /// must submit `approve(PERMIT2, ...)` themselves.
    pub fn to_json(&self) -> Value {
        let mut details = json!({
            "spender": format!("{:#x}", self.spender),
            "allowance": self.allowance.to_string(),
            "required": self.required.to_string(),
        });
        if let Some(nonce) = self.eip2612_nonce {
            details["eip2612Nonce"] = Value::String(nonce.to_string());
        }
        details
    }
}

impl From<NoRelayer> for DepositError {
    fn from(err: NoRelayer) -> Self {
        match err {
            NoRelayer::NotConfigured => Self::NoRelayerConfigured,
            NoRelayer::Network(network) => Self::NoRelayer(network),
            unavailable @ NoRelayer::Unavailable(_) => Self::Chain(unavailable.into()),
        }
    }
}

impl From<ThrottleError> for DepositError {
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

impl DepositError {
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
    /// Throttling and chain trouble are transient; a bad signature is not.
    ///
    /// Deliberately excludes [`Self::ReceiptUnavailable`]: that transaction may still land, so a
    /// retry risks depositing twice.
    pub fn is_retryable(&self) -> bool {
        self.is_throttling() || matches!(self, Self::RelayerBalanceTooLow { .. } | Self::Chain(_))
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

impl Refusal for DepositError {
    fn code(&self) -> ErrorCode {
        match self {
            Self::InvalidRequest(_) | Self::UnsupportedAsset { .. } => ErrorCode::InvalidPayload,
            Self::MalformedSignature(_) | Self::SignatureMismatch { .. } => {
                ErrorCode::InvalidSignature
            }
            Self::UnsupportedTransferMethod(_) => ErrorCode::UnsupportedTransferMethod,
            Self::NoRelayerConfigured | Self::NoRelayer(_) => ErrorCode::SponsorshipUnavailable,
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
                "the deposit could not be broadcast; nothing was submitted".into()
            }
            Self::ReceiptUnavailable { tx_hash, .. } => {
                format!("deposit {tx_hash} was broadcast but its receipt could not be read")
            }
            Self::RelayerBalanceTooLow { .. } => {
                "gas sponsorship is temporarily unavailable; retry later".into()
            }
            Self::GasCeilingExceeded { .. } => {
                "the deposit needs more gas than this facilitator sponsors".into()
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

/// Names the Core4Mica reverts a sponsored call can realistically hit. Anything else falls back to
/// its selector, which is still more useful than an opaque `execution reverted`.
fn describe_core4mica_error(decoded: &Core4MicaErrors) -> String {
    use alloy::sol_types::SolInterface;

    match decoded {
        Core4MicaErrors::DepositsDisabled(_) => {
            "DepositsDisabled: the deployment is not accepting deposits".to_string()
        }
        Core4MicaErrors::StablecoinDepositsDisabled(err) => {
            format!(
                "StablecoinDepositsDisabled: deposits of {} are switched off",
                err.asset
            )
        }
        Core4MicaErrors::UnsupportedAsset(err) => {
            format!(
                "UnsupportedAsset: {} is not a registered stablecoin",
                err.asset
            )
        }
        Core4MicaErrors::InvalidAsset(err) => format!("InvalidAsset: {}", err.asset),
        Core4MicaErrors::AmountZero(_) => "AmountZero".to_string(),
        Core4MicaErrors::InvalidSignature(_) => {
            "InvalidSignature: the token rejected the authorization".to_string()
        }
        Core4MicaErrors::ValueMismatch(err) => format!(
            "ValueMismatch: expected {} but received {} (fee-on-transfer token?)",
            err.expected, err.actual
        ),
        Core4MicaErrors::ZeroCollateralCredit(err) => format!(
            "ZeroCollateralCredit: {} of {} is too small to mint any collateral",
            err.amount, err.asset
        ),
        Core4MicaErrors::NoWithdrawalRequested(_) => {
            "NoWithdrawalRequested: there is no pending request for this user and asset".to_string()
        }
        Core4MicaErrors::GracePeriodNotElapsed(_) => {
            "GracePeriodNotElapsed: the withdrawal is not payable yet".to_string()
        }
        Core4MicaErrors::InsufficientAvailable(_) => {
            "InsufficientAvailable: the requested amount exceeds the withdrawable balance"
                .to_string()
        }
        Core4MicaErrors::AuthorizationExpired(err) => {
            format!(
                "AuthorizationExpired: validBefore {} has passed",
                err.validBefore
            )
        }
        Core4MicaErrors::AuthorizationNotYetValid(err) => {
            format!(
                "AuthorizationNotYetValid: not valid until {}",
                err.validAfter
            )
        }
        Core4MicaErrors::AuthorizationAlreadyUsed(err) => {
            format!(
                "AuthorizationAlreadyUsed: {} has already spent nonce {}",
                err.user, err.nonce
            )
        }
        other => format!("revert with selector 0x{}", hex::encode(other.selector())),
    }
}

/// Decodes a contract error into a readable revert reason, or `None` when the EVM never answered.
///
/// Revert data is the primary discriminator: present means the EVM ran and rejected. Absent, the
/// node may still have answered — a call into a function the target does not implement (a token
/// without EIP-3009 asked for `receiveWithAuthorization`) reverts with *empty* data, and reaches us
/// as JSON-RPC error 3 with no `data` field. [`revert_without_data`] catches that case, so it is
/// reported as `simulation_reverted` — which lets an SDK fall back to another route — rather than
/// as a retryable outage.
pub(crate) fn classify_core4mica_revert(err: &alloy::contract::Error) -> Option<String> {
    let Some(data) = err.as_revert_data() else {
        return revert_without_data(err);
    };
    if let Some(decoded) = err.as_decoded_interface_error::<Core4MicaErrors>() {
        return Some(describe_core4mica_error(&decoded));
    }
    // Not a Core4Mica error — a plain `require` string from a token or Permit2, or an unknown
    // selector. `decode_revert_reason` recovers the former.
    Some(
        alloy::sol_types::decode_revert_reason(&data)
            .unwrap_or_else(|| format!("revert data 0x{}", hex::encode(&data))),
    )
}

/// A call the EVM answered without revert data: JSON-RPC error 3 (EIP-1474 "execution error"), a
/// message that says so, or a result that is empty or does not decode — no contract at the address,
/// or one without the function. `None` for anything else — a transport failure, a rate limit, a
/// malformed request — which is genuinely "no answer".
pub(crate) fn revert_without_data(err: &alloy::contract::Error) -> Option<String> {
    let transport = match err {
        alloy::contract::Error::TransportError(transport) => transport,
        alloy::contract::Error::ZeroData(function, _) => {
            return Some(format!(
                "{function} returned no data: no contract at the address, or it lacks the function"
            ));
        }
        alloy::contract::Error::AbiError(abi) => {
            return Some(format!("the call's result does not decode: {abi}"));
        }
        _ => return None,
    };
    let payload = transport.as_error_resp()?;
    let reverted = payload.code == 3 || payload.message.to_ascii_lowercase().contains("revert");
    reverted.then(|| format!("execution reverted without data: {}", payload.message))
}

/// Splits an alloy contract error into "the deposit would revert" and "the node is unreachable".
///
/// Reverts are decoded against the Core4Mica error ABI that `sdk-4mica` publishes, so clients see
/// `DepositsDisabled` rather than a bare selector.
pub(super) fn classify_call_error(err: alloy::contract::Error) -> DepositError {
    match classify_core4mica_revert(&err) {
        Some(reason) => DepositError::SimulationReverted(reason),
        None => DepositError::Chain(anyhow::Error::new(err).context("deposit simulation")),
    }
}
