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
    #[error("failed to broadcast deposit: {0}")]
    Broadcast(String),
    #[error("deposit {tx_hash} was broadcast but its receipt could not be read: {reason}")]
    ReceiptUnavailable { tx_hash: B256, reason: String },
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
    #[error(
        "{} has approved {} of {} to Permit2 but {} is required; sign an EIP-2612 permit or \
         submit a one-time approve(PERMIT2, ...) and retry",
        .0.from, .0.allowance, .0.asset, .0.required
    )]
    Permit2AllowanceRequired(Box<Permit2AllowanceDetails>),
}

#[derive(Debug, Clone)]
pub struct Permit2AllowanceDetails {
    pub from: Address,
    pub asset: Address,
    pub spender: Address,
    pub allowance: U256,
    pub required: U256,
    pub eip2612_nonce: Option<U256>,
}

impl Permit2AllowanceDetails {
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
    pub fn permit2_allowance_details(&self) -> Option<&Permit2AllowanceDetails> {
        match self {
            Self::Permit2AllowanceRequired(details) => Some(details),
            _ => None,
        }
    }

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
        Core4MicaErrors::WithdrawalAlreadyRequested(_) => {
            "WithdrawalAlreadyRequested: a request for this user and asset is already pending; \
             cancel or finalize it first"
                .to_string()
        }
        Core4MicaErrors::InvalidRecipient(_) => {
            "InvalidRecipient: the Treasury refuses this payout recipient".to_string()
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

pub(crate) fn classify_core4mica_revert(err: &alloy::contract::Error) -> Option<String> {
    let Some(data) = err.as_revert_data() else {
        return revert_without_data(err);
    };
    if let Some(decoded) = err.as_decoded_interface_error::<Core4MicaErrors>() {
        return Some(describe_core4mica_error(&decoded));
    }
    Some(
        alloy::sol_types::decode_revert_reason(&data)
            .unwrap_or_else(|| format!("revert data 0x{}", hex::encode(&data))),
    )
}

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

pub(super) fn classify_call_error(err: alloy::contract::Error) -> DepositError {
    match classify_core4mica_revert(&err) {
        Some(reason) => DepositError::SimulationReverted(reason),
        None => DepositError::Chain(anyhow::Error::new(err).context("deposit simulation")),
    }
}
