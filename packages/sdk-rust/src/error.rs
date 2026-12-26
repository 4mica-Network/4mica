use crate::contract::{ClearingHouse, Core4Mica};
use alloy::contract as alloy_contract;
use alloy::primitives::{Address, B256, Bytes, U256};
use alloy::sol_types::{Revert, SolError, SolInterface};
use anyhow::Error as AnyError;
use reqwest::StatusCode;
use rpc::{
    ApiClientError, CheckpointMismatchDetails, CheckpointRequiredDetails, CycleMismatchDetails,
    FutureTimestampDetails, GuaranteeDecodeError, StaleTimestampDetails,
    TimestampNotPastCutoffDetails,
};
use serde_json::Value;
use thiserror::Error;
use url::ParseError;

/// Umbrella over every error this SDK returns, for callers that funnel them into one `?` rather
/// than branching per operation. Each operation still returns its own enum below.
#[derive(Debug, Error)]
pub enum Error {
    #[error(transparent)]
    Config(#[from] ConfigError),
    #[error(transparent)]
    Auth(#[from] AuthError),
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error(transparent)]
    Sponsorship(#[from] SponsorshipError),
    #[error(transparent)]
    Deposit(#[from] DepositError),
    #[error(transparent)]
    Withdraw(#[from] WithdrawError),
    #[error(transparent)]
    Settlement(#[from] SettlementError),
    #[error(transparent)]
    Payment(#[from] PaymentError),
    #[error(transparent)]
    Account(#[from] AccountError),
    #[error(transparent)]
    Token(#[from] TokenError),
    #[error(transparent)]
    X402(#[from] X402Error),
}

#[derive(Error, Debug)]
pub enum ConfigError {
    #[error("invalid config value: {0}")]
    InvalidValue(String),
    #[error("missing config: {0}")]
    Missing(String),
}

#[derive(Error, Debug)]
pub enum AuthError {
    #[error("invalid auth URL: {0}")]
    InvalidUrl(#[from] ParseError),
    #[error("auth request failed: {0}")]
    Transport(#[from] reqwest::Error),
    #[error("failed to decode auth response: {0}")]
    Decode(#[from] serde_json::Error),
    #[error("auth server returned {status}: {message}")]
    Api { status: StatusCode, message: String },
    #[error("signing failed: {0}")]
    Signing(String),
    #[error("auth config is missing")]
    MissingConfig,
    #[error("refresh token not available")]
    MissingRefreshToken,
    #[error("auth state error: {0}")]
    Internal(String),
}

#[derive(Error, Debug)]
pub enum ClientError {
    #[error("client RPC error: {0}")]
    Rpc(String),

    #[error("client provider error: {0}")]
    Provider(String),

    #[error("client initialization error: {0}")]
    Initialization(String),

    /// No Ethereum endpoint is available, so anything that reads chain state or sends a transaction
    /// is out of reach. Sponsored deposits and withdrawals are unaffected — they never touch the
    /// chain — so this is only ever raised by the paths that do.
    #[error(
        "no Ethereum RPC endpoint is available; set 4MICA_ETHEREUM_HTTP_RPC_URL or \
         ClientBuilder::ethereum_http_rpc_url"
    )]
    ChainRpcUnavailable,

    /// Core publishes no EIP-712 domain separator for this token — it is either absent from the
    /// supported-token list or listed without one — so no EIP-3009 or EIP-2612 digest can be
    /// built for it. Scheme-scoped, not fatal: Permit2 and self-funded routes need no token
    /// domain and remain available, which is why the composite routes treat this as "try the
    /// next scheme" rather than an error.
    #[error(
        "no EIP-712 domain separator is published for {token}; the token is either unsupported \
         or does not implement EIP-3009"
    )]
    MissingTokenDomainSeparator { token: Address },
}

/// A sponsored action the facilitator declined, or could not be asked to perform at all.
///
/// Shared by every gasless route: the rejection envelope is the same whatever is being sponsored,
/// so a caller branches on `code` identically no matter which client produced the error.
#[derive(Debug, Error)]
pub enum SponsorshipError {
    /// No facilitator URL was configured, so there is nobody to pay the gas. Every client falls
    /// back to the caller's own transaction on this, rather than surfacing it.
    #[error(
        "no facilitator configured; set 4MICA_FACILITATOR_URL or ClientBuilder::facilitator_url"
    )]
    NotConfigured,
    /// The facilitator refused. `code` is carried verbatim so a caller can still branch on a code
    /// this SDK predates.
    #[error("facilitator rejected the request ({code}): {message}")]
    Rejected {
        code: String,
        message: String,
        /// Whether retrying the identical request may succeed.
        retryable: bool,
        /// Set when the facilitator refused after broadcasting: check it on-chain before doing
        /// anything else.
        transaction: Option<B256>,
    },
    #[error("invalid params: {0}")]
    InvalidParams(String),
    /// The facilitator never received the request, so it cannot have acted on it.
    #[error("provider/transport error: {0}")]
    Transport(String),
    /// The request reached the facilitator but no usable answer came back, so whether it submitted a
    /// transaction is unknown.
    #[error("facilitator outcome unknown: {0}")]
    OutcomeUnknown(String),
}

/// Anything a withdrawal step can fail with. One enum for request, cancel and finalize: they share
/// almost every failure, and the step that ran is known at the call site.
#[derive(Debug, Error)]
pub enum WithdrawError {
    #[error("invalid params: {0}")]
    InvalidParams(String),
    #[error("amount is zero")]
    AmountZero,
    #[error("insufficient available")]
    InsufficientAvailable,
    #[error("no withdrawal requested")]
    NoWithdrawalRequested,
    /// A request for this asset is already pending. Cancel or finalize it before requesting
    /// again. Deployments that predate this check overwrite the pending request instead.
    #[error("a withdrawal request for this asset is already pending")]
    AlreadyRequested,
    /// The payout recipient is one the Treasury refuses, such as the Treasury itself.
    #[error("invalid withdrawal recipient")]
    InvalidRecipient,
    #[error("grace period not elapsed")]
    GracePeriodNotElapsed,
    #[error("transfer failed")]
    TransferFailed,
    #[error("unsupported asset: {0}")]
    UnsupportedAsset(Address),
    /// The pool cannot pay this much out right now; its strategy holds the rest. Retry later or
    /// withdraw `available` or less.
    #[error("insufficient liquidity in {asset}: requested {requested}, available {available}")]
    InsufficientLiquidity {
        asset: Address,
        requested: String,
        available: String,
    },
    #[error("the treasury is paused")]
    Paused,
    #[error("invalid withdrawal authorization signature")]
    InvalidSignature,
    #[error("withdrawal authorization expired at {valid_before}")]
    AuthorizationExpired { valid_before: U256 },
    #[error("withdrawal authorization is not valid until {valid_after}")]
    AuthorizationNotYetValid { valid_after: U256 },
    #[error("withdrawal authorization nonce {nonce} was already used")]
    AuthorizationAlreadyUsed { nonce: B256 },

    #[error(transparent)]
    Sponsorship(#[from] SponsorshipError),

    #[error(transparent)]
    Client(#[from] ClientError),

    #[error("{}", describe_revert(*.selector, .data))]
    UnknownRevert { selector: u32, data: Vec<u8> },
    #[error("provider/transport error: {0}")]
    Transport(String),
}

#[derive(Debug, Error)]
pub enum DepositError {
    #[error("invalid params: {0}")]
    InvalidParams(String),
    #[error("amount is zero")]
    AmountZero,
    #[error("unsupported asset: {0}")]
    UnsupportedAsset(Address),
    #[error("deposits are disabled")]
    DepositsDisabled,
    #[error("deposits of {0} are disabled")]
    StablecoinDepositsDisabled(Address),
    /// The pool has shares outstanding but nothing backing them, so no deposit can be priced.
    #[error("the {0} pool is insolvent")]
    PoolInsolvent(Address),
    #[error("the treasury is paused")]
    Paused,
    /// The token delivered less than `amount` — typically a fee-on-transfer token. The
    /// authorization is unusable as signed; re-sign for the amount that will actually arrive.
    #[error("asset transfer delivered {actual} but {expected} was expected")]
    ValueMismatch { expected: String, actual: String },
    /// `amount` was too small to mint any pool shares. Permanently unusable — a submitter
    /// should drop the authorization rather than retry it.
    #[error("deposit of {amount} in {asset} credits zero collateral")]
    ZeroCollateralCredit { asset: Address, amount: String },
    /// The authorization's `validBefore`/`deadline` has already elapsed. Detected client-side,
    /// before any gas is spent.
    #[error("authorization expired at {expires_at} (now {now})")]
    AuthorizationExpired { expires_at: u64, now: u64 },

    /// Permit2 needs a one-time on-chain `approve(PERMIT2, ...)` that the payer has not made.
    ///
    /// Actionable in two ways. When `eip2612_nonce` is present the token supports EIP-2612, so
    /// the approval can be *signed* rather than transacted — pin the route with
    /// `deposit.of(…).permit2().sponsor_approval()`, which does exactly that. When it is absent
    /// the payer must send `approve(PERMIT2, ...)` themselves and pay for it.
    #[error("permit2 requires a prior approve(PERMIT2, ...): {message}")]
    Permit2AllowanceRequired {
        message: String,
        /// The owner's current EIP-2612 nonce. The one input a client with no chain access cannot
        /// derive for itself.
        eip2612_nonce: Option<U256>,
    },
    /// Every gasless route was refused, and the self-funded fallback would revert too: it pulls
    /// the funds via `transferFrom`, which needs an ERC-20 allowance the gasless routes never
    /// did. Checked before falling back, so the caller is told what to fix rather than handed an
    /// opaque revert from inside the token.
    ///
    /// Grant the allowance with [`TokensClient::approve`](crate::TokensClient::approve) and retry
    /// — or approve Permit2 once to restore the gasless route.
    #[error(
        "no gasless route is available and the self-funded fallback needs an allowance: {needed} \
         of {token} required but only {allowance} approved to {spender}; call tokens.approve first"
    )]
    Erc20AllowanceRequired {
        token: Address,
        spender: Address,
        allowance: U256,
        needed: U256,
    },
    /// No facilitator URL was configured, or the configured one answered `sponsorship_unavailable`
    /// (it is not set up to sponsor gas on this network). Deposit over the self-funded route
    /// instead.
    #[error(
        "no facilitator configured; set 4MICA_FACILITATOR_URL or ClientBuilder::facilitator_url"
    )]
    FacilitatorNotConfigured,
    /// A rejection the facilitator reported that has no dedicated variant here — including codes
    /// added after this SDK was built, which is why `code` is carried verbatim.
    #[error("facilitator rejected the deposit ({code}): {message}")]
    Facilitator {
        code: String,
        message: String,
        /// Whether retrying the identical request may succeed.
        retryable: bool,
        /// Set when the facilitator refused after broadcasting: check it on-chain before doing
        /// anything else.
        transaction: Option<B256>,
    },

    #[error(transparent)]
    Client(#[from] ClientError),

    #[error("{}", describe_revert(*.selector, .data))]
    UnknownRevert { selector: u32, data: Vec<u8> },
    /// The facilitator never received the deposit, so it cannot have acted on it.
    #[error("provider/transport error: {0}")]
    Transport(String),
    /// The facilitator was asked but gave no usable answer, so whether it submitted a transaction
    /// is unknown. Read the payer's balance before resending — a second authorization is a second
    /// deposit, not a retry.
    #[error("facilitator outcome unknown: {0}")]
    OutcomeUnknown(String),
}

/// Deposits predate the shared sponsorship type and keep their own richer variants, so transport
/// failures are folded into those rather than carried as a nested error.
impl From<SponsorshipError> for DepositError {
    fn from(err: SponsorshipError) -> Self {
        match err {
            SponsorshipError::NotConfigured => Self::FacilitatorNotConfigured,
            SponsorshipError::InvalidParams(message) => Self::InvalidParams(message),
            SponsorshipError::Transport(message) => Self::Transport(message),
            SponsorshipError::OutcomeUnknown(message) => Self::OutcomeUnknown(message),
            SponsorshipError::Rejected {
                code,
                message,
                retryable,
                transaction,
            } => Self::from_facilitator(Some(code), Some(message), retryable, None, transaction),
        }
    }
}

impl DepositError {
    /// Maps a facilitator reason onto a typed variant where one exists.
    ///
    /// Unrecognised codes fall through to [`Self::Facilitator`] carrying the raw code rather than
    /// being flattened into a string, so a client can still branch on a code this SDK predates.
    pub(crate) fn from_facilitator(
        code: Option<String>,
        message: Option<String>,
        retryable: bool,
        eip2612_nonce: Option<U256>,
        transaction: Option<B256>,
    ) -> Self {
        let code = code.unwrap_or_else(|| "unknown".into());
        let message = message.unwrap_or_else(|| "facilitator gave no reason".into());

        match code.as_str() {
            "permit2_allowance_required" => Self::Permit2AllowanceRequired {
                message,
                eip2612_nonce,
            },
            "sponsorship_unavailable" => Self::FacilitatorNotConfigured,
            _ => Self::Facilitator {
                code,
                message,
                retryable,
                transaction,
            },
        }
    }

    /// Whether a rejection means "this token cannot take an EIP-3009 authorization" rather than "this
    /// deposit is bad".
    ///
    /// A token without `receiveWithAuthorization` reverts opaquely from inside Core4Mica, which the
    /// facilitator reports as a failed simulation — indistinguishable, from here, from any other
    /// revert. Retrying over Permit2 is therefore a guess, but a cheap one: the simulation spent no
    /// gas, and a genuinely bad deposit fails again on the second route with its own error.
    ///
    /// A token with no published domain separator refuses earlier still — the EIP-3009 digest
    /// cannot even be built — and that is no reason to give up: Permit2's domain derives from the
    /// chain id, so its route stays open.
    pub(crate) fn refuses_the_authorization(&self) -> bool {
        matches!(
            self,
            DepositError::Facilitator { code, .. }
                if code == "simulation_reverted" || code == "unsupported_transfer_method"
        ) || matches!(
            self,
            DepositError::Client(ClientError::MissingTokenDomainSeparator { .. })
        )
    }
}

#[derive(Debug, Error)]
pub enum SettlementError {
    #[error("invalid params: {0}")]
    InvalidParams(String),

    #[error(transparent)]
    Rpc(#[from] ApiClientError),

    #[error(transparent)]
    Auth(#[from] AuthError),

    #[error(transparent)]
    Client(#[from] ClientError),

    #[error(transparent)]
    Sponsorship(#[from] SponsorshipError),

    /// Permit2 needs a one-time on-chain `approve(PERMIT2, ...)` that the debtor has not made.
    ///
    /// Actionable in two ways. When `eip2612_nonce` is present the token supports EIP-2612, so
    /// the approval can be *signed* rather than transacted — pin the route with
    /// `settlement.pay(…).permit2().sponsor_approval()`, which does exactly that. When it is
    /// absent the debtor must send `approve(PERMIT2, ...)` themselves and pay for it.
    #[error("permit2 requires a prior approve(PERMIT2, ...): {message}")]
    Permit2AllowanceRequired {
        message: String,
        /// The debtor's current EIP-2612 nonce. The one input a client with no chain access cannot
        /// derive for itself.
        eip2612_nonce: Option<U256>,
    },

    /// Every gasless route was refused, and the self-funded fallback would revert too: paying
    /// self-funded pulls the debit via `transferFrom`, which needs an ERC-20 allowance the
    /// gasless routes never did. Checked before falling back, so the caller is told what to fix
    /// rather than handed an opaque revert from inside the token.
    ///
    /// Grant the allowance with `settlement.pay(…).self_funded().approve()` and retry — or
    /// approve Permit2 once to restore the gasless route.
    #[error(
        "no gasless route is available and the self-funded fallback needs an allowance: {needed} \
         of {token} required but only {allowance} approved to {spender}; call \
         pay(…).self_funded().approve() first"
    )]
    Erc20AllowanceRequired {
        token: Address,
        spender: Address,
        allowance: U256,
        needed: U256,
    },

    /// Mined and reverted, so gas *was* spent — as opposed to a refusal before broadcasting.
    #[error("settlement transaction {tx_hash} reverted on-chain")]
    RevertedOnChain { tx_hash: B256 },

    #[error("amount is zero")]
    AmountZero,
    #[error("cycle {cycle_id} has not been committed on-chain")]
    CycleNotFound { cycle_id: B256 },
    #[error("cycle {cycle_id} is in status {status}, which does not allow this")]
    InvalidCycleStatus { cycle_id: B256, status: u8 },
    #[error("the payment window closed at {deadline}")]
    PaymentWindowElapsed { deadline: u64 },
    #[error("payments are final only after {deadline}")]
    PaymentFinalityPending { deadline: u64 },
    #[error("cycle {cycle_id}: {debtor} has already paid")]
    AlreadyPaid { cycle_id: B256, debtor: Address },
    #[error("cycle {cycle_id}: {creditor} has already claimed")]
    AlreadyClaimed { cycle_id: B256, creditor: Address },
    #[error("the Merkle proof does not match the committed cycle")]
    InvalidProof,
    #[error("resolved debit {attempted} would exceed the committed total {total}")]
    ResolvedDebitExceedsCommitted { attempted: U256, total: U256 },
    #[error("claimed credit {attempted} would exceed the committed total {total}")]
    ClaimedCreditExceedsCommitted { attempted: U256, total: U256 },
    #[error("authorization nonce {nonce} does not name cycle {cycle_id}")]
    AuthorizationCycleMismatch { nonce: B256, cycle_id: B256 },
    #[error("payment must be exactly {expected}, got {actual}")]
    ExactPaymentRequired { expected: U256, actual: U256 },
    #[error("this cycle's asset is native ETH, which this route cannot move")]
    NativeAssetUnsupported,
    #[error("cycle is underfunded: {available} available, {required} required")]
    CycleUnderfunded { available: U256, required: U256 },
    #[error("claim of {requested} exceeds the {available} funded for it")]
    ClaimExceedsFundedLiquidity { available: U256, requested: U256 },
    #[error("claim conversion fell short: requested {requested}, got {got}")]
    ClaimConversionShortfall { requested: U256, got: U256 },

    #[error("the treasury is paused")]
    Paused,
    #[error("transfer failed")]
    TransferFailed,
    #[error("escrow underflow in {asset}: requested {requested}, available {available}")]
    EscrowUnderflow {
        asset: Address,
        requested: U256,
        available: U256,
    },
    #[error("{asset} pool reconciliation loss: tracked {tracked}, observed {observed}")]
    ReconciliationLoss {
        asset: Address,
        tracked: U256,
        observed: U256,
    },
    #[error("ETH reconciliation loss: tracked {tracked}, observed {observed}")]
    EthReconciliationLoss { tracked: U256, observed: U256 },

    #[error("{}", describe_revert(*.selector, .data))]
    UnknownRevert { selector: u32, data: Vec<u8> },
    #[error("provider/transport error: {0}")]
    Transport(String),
}

/// Anything the payment-guarantee flow can fail with: signing a request, issuing the certificate,
/// verifying it, or listing what was received.
#[derive(Debug, Error)]
pub enum PaymentError {
    #[error("invalid params: {0}")]
    InvalidParams(String),

    #[error("signer {signer} cannot sign for payer {payer}")]
    AddressMismatch { signer: Address, payer: Address },
    #[error("payer address is not a valid address")]
    InvalidPayerAddress,
    #[error("failed to sign the payment: {0}")]
    SigningFailed(String),

    #[error("guarantee receipt does not decode: {0}")]
    MalformedReceipt(#[from] GuaranteeDecodeError),
    #[error("guarantee receipt carries an unreadable signature")]
    UnreadableReceiptSignature,
    #[error("guarantee receipt was signed by {recovered}, not by the operator {expected}")]
    ReceiptSignerMismatch {
        expected: Address,
        recovered: Address,
    },

    #[error("refusing to sign a checkpoint over core's batch: {0}")]
    UntrustedCheckpointBatch(String),

    #[error(
        "payer {} has {} uncheckpointed guarantees (max {}); submit a checkpoint and retry",
        .0.payer, .0.uncheckpointed, .0.max_uncheckpointed
    )]
    CheckpointRequired(Box<CheckpointRequiredDetails>),
    #[error(
        "checkpoint for cycle {} no longer matches what core holds: {reason}",
        .details.cycle_id
    )]
    CheckpointMismatch {
        details: Box<CheckpointMismatchDetails>,
        reason: String,
    },
    #[error(
        "payment was signed for cycle {} but the active cycle is {}",
        .0.signed_cycle_id, .0.active_cycle_id
    )]
    CycleMismatch(Box<CycleMismatchDetails>),
    #[error(
        "payment timestamp {} is later than core's clock {}",
        .0.timestamp, .0.server_time
    )]
    FutureTimestamp(Box<FutureTimestampDetails>),
    #[error(
        "payment timestamp {} is before cycle {} opened at {}",
        .0.timestamp, .0.cycle_id, .0.period_start
    )]
    StaleTimestamp(Box<StaleTimestampDetails>),
    #[error(
        "payment timestamp {} is not past the payer's checkpoint cutoff {}",
        .0.timestamp, .0.timestamp_cutoff
    )]
    TimestampNotPastCutoff(Box<TimestampNotPastCutoffDetails>),

    #[error("failed to decode API response: {0}")]
    Decode(String),

    #[error(transparent)]
    Rpc(#[from] ApiClientError),

    #[error(transparent)]
    Client(#[from] ClientError),

    #[error(transparent)]
    Auth(#[from] AuthError),
}

/// Anything the account queries can fail with.
#[derive(Debug, Error)]
pub enum AccountError {
    #[error("unsupported asset: {0}")]
    UnsupportedAsset(Address),
    #[error("failed to decode API response: {0}")]
    Decode(String),
    #[error("{}", describe_revert(*.selector, .data))]
    UnknownRevert { selector: u32, data: Vec<u8> },
    #[error("provider/transport error: {0}")]
    Transport(String),
    #[error(transparent)]
    Client(#[from] ClientError),
    #[error(transparent)]
    Rpc(#[from] ApiClientError),
    #[error(transparent)]
    Auth(#[from] AuthError),
}

/// Anything the token utilities can fail with.
#[derive(Debug, Error)]
pub enum TokenError {
    #[error("invalid params: {0}")]
    InvalidParams(String),

    #[error(transparent)]
    Api(#[from] ApiClientError),

    #[error(transparent)]
    Client(#[from] ClientError),

    #[error("{}", describe_revert(*.selector, .data))]
    UnknownRevert { selector: u32, data: Vec<u8> },
    #[error("provider/transport error: {0}")]
    Transport(String),
}

#[derive(Debug, Error)]
pub enum X402Error {
    #[error("invalid scheme: {0}")]
    InvalidScheme(String),
    #[error("invalid x402 version: {0}")]
    InvalidVersion(String),
    #[error("invalid facilitator url: {0}")]
    InvalidFacilitatorUrl(String),
    #[error("failed to encode payment envelope: {0}")]
    EncodeEnvelope(String),
    #[error("invalid paymentRequirements.extra: {0}")]
    InvalidExtra(String),
    #[error("invalid number for field {field}: {source}")]
    InvalidNumber { field: String, source: AnyError },
    #[error("settlement failed with status {status}: {body}")]
    SettlementFailed { status: StatusCode, body: Value },
    #[error(transparent)]
    Signing(#[from] PaymentError),
    #[error(transparent)]
    Http(#[from] reqwest::Error),
}

fn aave_reason(code: &str) -> Option<&'static str> {
    match code {
        "26" => Some("amount must be greater than zero"),
        "27" => Some("reserve is inactive"),
        "28" => Some("reserve is frozen"),
        "29" => Some("reserve is paused"),
        "51" => Some("supply cap exceeded"),
        _ => None,
    }
}

fn describe_revert(selector: u32, data: &[u8]) -> String {
    let Ok(revert) = Revert::abi_decode(data) else {
        let bytes = selector.to_be_bytes();
        let name = Core4Mica::Core4MicaErrors::name_by_selector(bytes)
            .or_else(|| ClearingHouse::ClearingHouseErrors::name_by_selector(bytes));
        return match name {
            Some(name) => format!("reverted: {name} (selector {selector:#x})"),
            None => format!("unknown revert (selector {selector:#x})"),
        };
    };
    match aave_reason(&revert.reason) {
        Some(aave) => format!("reverted: {} (Aave: {aave})", revert.reason),
        None => format!("reverted: {}", revert.reason),
    }
}

/// Minimal context for a revert we could decode from the contract call.
#[derive(Debug, Clone)]
struct RevertDetails {
    selector: u32,
    data: Vec<u8>,
}

impl RevertDetails {
    fn from_error(e: &alloy_contract::Error) -> Option<Self> {
        e.as_revert_data().map(|bytes: Bytes| {
            let data = bytes.to_vec();
            let selector = if data.len() >= 4 {
                u32::from_be_bytes([data[0], data[1], data[2], data[3]])
            } else {
                0
            };
            Self { selector, data }
        })
    }
}

trait ContractErrorTarget {
    fn from_unknown_revert(revert: RevertDetails) -> Self;
    fn from_transport(err: alloy_contract::Error) -> Self;
}

fn map_contract_error<T, I, F>(error: alloy_contract::Error, map_decoded: F) -> T
where
    T: ContractErrorTarget,
    I: SolInterface,
    F: FnOnce(I) -> Option<T>,
{
    if let Some(decoded) = error.as_decoded_interface_error::<I>()
        && let Some(mapped) = map_decoded(decoded)
    {
        return mapped;
    }

    if let Some(revert) = RevertDetails::from_error(&error) {
        return T::from_unknown_revert(revert);
    }

    T::from_transport(error)
}

macro_rules! impl_from_alloy_error {
    ($target:ty, $errors:ty, { $($contract_err:pat => $target_err:expr),* $(,)? }) => {
        impl From<alloy_contract::Error> for $target {
            fn from(e: alloy_contract::Error) -> Self {
                map_contract_error(e, |decoded: $errors| match decoded {
                    $(
                        $contract_err => Some($target_err),
                    )*
                    #[allow(unreachable_patterns)]
                    _ => None,
                })
            }
        }
    };
    ($target:ty) => {
        impl From<alloy_contract::Error> for $target {
            fn from(e: alloy_contract::Error) -> Self {
                map_contract_error(e, |_: Core4Mica::Core4MicaErrors| None)
            }
        }
    };
}

macro_rules! impl_contract_error_target {
    ($target:ty) => {
        impl ContractErrorTarget for $target {
            fn from_unknown_revert(revert: RevertDetails) -> Self {
                Self::UnknownRevert {
                    selector: revert.selector,
                    data: revert.data,
                }
            }

            fn from_transport(err: alloy_contract::Error) -> Self {
                Self::Transport(err.to_string())
            }
        }
    };
}

impl_contract_error_target!(WithdrawError);
impl_contract_error_target!(DepositError);
impl_contract_error_target!(TokenError);
impl_contract_error_target!(SettlementError);
impl_contract_error_target!(AccountError);

impl_from_alloy_error!(WithdrawError, Core4Mica::Core4MicaErrors, {
    Core4Mica::Core4MicaErrors::AmountZero(_) => Self::AmountZero,
    Core4Mica::Core4MicaErrors::InsufficientAvailable(_) => Self::InsufficientAvailable,
    Core4Mica::Core4MicaErrors::NoWithdrawalRequested(_) => Self::NoWithdrawalRequested,
    Core4Mica::Core4MicaErrors::WithdrawalAlreadyRequested(_) => Self::AlreadyRequested,
    Core4Mica::Core4MicaErrors::InvalidRecipient(_) => Self::InvalidRecipient,
    Core4Mica::Core4MicaErrors::GracePeriodNotElapsed(_) => Self::GracePeriodNotElapsed,
    Core4Mica::Core4MicaErrors::TransferFailed(_) => Self::TransferFailed,
    Core4Mica::Core4MicaErrors::UnsupportedAsset(err) => Self::UnsupportedAsset(err.asset),
    Core4Mica::Core4MicaErrors::InsufficientLiquidity(err) => Self::InsufficientLiquidity {
        asset: err.asset,
        requested: err.requested.to_string(),
        available: err.available.to_string(),
    },
    Core4Mica::Core4MicaErrors::EnforcedPause(_) => Self::Paused,
    Core4Mica::Core4MicaErrors::InvalidSignature(_) => Self::InvalidSignature,
    Core4Mica::Core4MicaErrors::AuthorizationExpired(err) => Self::AuthorizationExpired {
        valid_before: err.validBefore,
    },
    Core4Mica::Core4MicaErrors::AuthorizationNotYetValid(err) => Self::AuthorizationNotYetValid {
        valid_after: err.validAfter,
    },
    Core4Mica::Core4MicaErrors::AuthorizationAlreadyUsed(err) => Self::AuthorizationAlreadyUsed {
        nonce: err.nonce,
    },
});

impl_from_alloy_error!(DepositError, Core4Mica::Core4MicaErrors, {
    Core4Mica::Core4MicaErrors::AmountZero(_) => Self::AmountZero,
    Core4Mica::Core4MicaErrors::UnsupportedAsset(err) => Self::UnsupportedAsset(err.asset),
    Core4Mica::Core4MicaErrors::DepositsDisabled(_) => Self::DepositsDisabled,
    Core4Mica::Core4MicaErrors::StablecoinDepositsDisabled(err) => Self::StablecoinDepositsDisabled(err.asset),
    Core4Mica::Core4MicaErrors::PoolInsolvent(err) => Self::PoolInsolvent(err.asset),
    Core4Mica::Core4MicaErrors::EnforcedPause(_) => Self::Paused,
    Core4Mica::Core4MicaErrors::ValueMismatch(err) => Self::ValueMismatch {
        expected: err.expected.to_string(),
        actual: err.actual.to_string(),
    },
    Core4Mica::Core4MicaErrors::ZeroCollateralCredit(err) => Self::ZeroCollateralCredit {
        asset: err.asset,
        amount: err.amount.to_string(),
    },
});

mod legacy {
    alloy::sol! {
        /// Raised by ClearingHouse deployments older than the vendored ABI, which no longer
        /// declares it. Still decoded so a claim against one keeps its typed error.
        error ClaimExceedsFundedLiquidity(uint256 available, uint256 requested);
    }
}

impl From<alloy_contract::Error> for SettlementError {
    fn from(e: alloy_contract::Error) -> Self {
        if let Some(data) = e.as_revert_data()
            && let Ok(err) = legacy::ClaimExceedsFundedLiquidity::abi_decode(&data)
        {
            return Self::ClaimExceedsFundedLiquidity {
                available: err.available,
                requested: err.requested,
            };
        }
        if e.as_decoded_interface_error::<ClearingHouse::ClearingHouseErrors>()
            .is_none()
            && let Some(mapped) = e
                .as_decoded_interface_error::<Core4Mica::Core4MicaErrors>()
                .and_then(Self::from_treasury_revert)
        {
            return mapped;
        }
        map_contract_error(e, Self::from_clearing_house_revert)
    }
}

impl SettlementError {
    fn from_clearing_house_revert(decoded: ClearingHouse::ClearingHouseErrors) -> Option<Self> {
        Some(match decoded {
            ClearingHouse::ClearingHouseErrors::AmountZero(_) => Self::AmountZero,
            ClearingHouse::ClearingHouseErrors::CycleNotFound(err) => Self::CycleNotFound {
                cycle_id: err.cycleId,
            },
            ClearingHouse::ClearingHouseErrors::InvalidCycleStatus(err) => {
                Self::InvalidCycleStatus {
                    cycle_id: err.cycleId,
                    status: err.status,
                }
            }
            ClearingHouse::ClearingHouseErrors::PaymentWindowElapsed(err) => {
                Self::PaymentWindowElapsed {
                    deadline: err.deadline,
                }
            }
            ClearingHouse::ClearingHouseErrors::PaymentFinalityPending(err) => {
                Self::PaymentFinalityPending {
                    deadline: err.deadline,
                }
            }
            ClearingHouse::ClearingHouseErrors::AlreadyPaid(err) => Self::AlreadyPaid {
                cycle_id: err.cycleId,
                debtor: err.debtor,
            },
            ClearingHouse::ClearingHouseErrors::AlreadyClaimed(err) => Self::AlreadyClaimed {
                cycle_id: err.cycleId,
                creditor: err.creditor,
            },
            ClearingHouse::ClearingHouseErrors::InvalidProof(_) => Self::InvalidProof,
            ClearingHouse::ClearingHouseErrors::ResolvedDebitExceedsCommitted(err) => {
                Self::ResolvedDebitExceedsCommitted {
                    attempted: err.attempted,
                    total: err.total,
                }
            }
            ClearingHouse::ClearingHouseErrors::ClaimedCreditExceedsCommitted(err) => {
                Self::ClaimedCreditExceedsCommitted {
                    attempted: err.attempted,
                    total: err.total,
                }
            }
            ClearingHouse::ClearingHouseErrors::AuthorizationCycleMismatch(err) => {
                Self::AuthorizationCycleMismatch {
                    nonce: err.nonce,
                    cycle_id: err.cycleId,
                }
            }
            ClearingHouse::ClearingHouseErrors::ExactPaymentRequired(err) => {
                Self::ExactPaymentRequired {
                    expected: err.expected,
                    actual: err.actual,
                }
            }
            ClearingHouse::ClearingHouseErrors::NativeAssetUnsupported(_) => {
                Self::NativeAssetUnsupported
            }
            ClearingHouse::ClearingHouseErrors::CycleUnderfunded(err) => Self::CycleUnderfunded {
                available: err.available,
                required: err.required,
            },
            ClearingHouse::ClearingHouseErrors::ClaimConversionShortfall(err) => {
                Self::ClaimConversionShortfall {
                    requested: err.requested,
                    got: err.got,
                }
            }
            _ => return None,
        })
    }

    fn from_treasury_revert(decoded: Core4Mica::Core4MicaErrors) -> Option<Self> {
        match decoded {
            Core4Mica::Core4MicaErrors::EnforcedPause(_) => Some(Self::Paused),
            Core4Mica::Core4MicaErrors::TransferFailed(_) => Some(Self::TransferFailed),
            Core4Mica::Core4MicaErrors::EscrowUnderflow(err) => Some(Self::EscrowUnderflow {
                asset: err.asset,
                requested: err.requested,
                available: err.available,
            }),
            Core4Mica::Core4MicaErrors::ReconciliationLoss(err) => Some(Self::ReconciliationLoss {
                asset: err.asset,
                tracked: err.tracked,
                observed: err.observed,
            }),
            Core4Mica::Core4MicaErrors::EthReconciliationLoss(err) => {
                Some(Self::EthReconciliationLoss {
                    tracked: err.tracked,
                    observed: err.observed,
                })
            }
            _ => None,
        }
    }
}

impl_from_alloy_error!(TokenError);

impl_from_alloy_error!(AccountError, Core4Mica::Core4MicaErrors, {
    Core4Mica::Core4MicaErrors::UnsupportedAsset(err) => Self::UnsupportedAsset(err.asset),
});

#[cfg(test)]
mod tests {
    use super::*;
    use alloy::rpc::json_rpc::ErrorPayload;
    use alloy::transports::RpcError;

    fn reverting(data: Vec<u8>) -> alloy_contract::Error {
        let data = serde_json::value::to_raw_value(&alloy::hex::encode_prefixed(data)).unwrap();
        alloy_contract::Error::TransportError(RpcError::ErrorResp(ErrorPayload {
            code: 3,
            message: "execution reverted".into(),
            data: Some(data),
        }))
    }

    /// The vendored ClearingHouse ABI dropped this error, but deployments that predate it still
    /// raise it on an underfunded claim.
    #[test]
    fn a_claim_refused_by_an_older_clearing_house_keeps_its_typed_error() {
        let revert = legacy::ClaimExceedsFundedLiquidity {
            available: U256::from(5),
            requested: U256::from(9),
        };
        let error = SettlementError::from(reverting(revert.abi_encode()));
        assert!(
            matches!(
                error,
                SettlementError::ClaimExceedsFundedLiquidity { available, requested }
                    if available == U256::from(5) && requested == U256::from(9)
            ),
            "{error:?}"
        );
    }

    #[test]
    fn a_second_pending_request_and_a_refused_recipient_are_typed() {
        let error = WithdrawError::from(reverting(
            Core4Mica::WithdrawalAlreadyRequested {}.abi_encode(),
        ));
        assert!(
            matches!(error, WithdrawError::AlreadyRequested),
            "{error:?}"
        );

        let error = WithdrawError::from(reverting(Core4Mica::InvalidRecipient {}.abi_encode()));
        assert!(
            matches!(error, WithdrawError::InvalidRecipient),
            "{error:?}"
        );
    }

    #[test]
    fn a_clearing_house_revert_decodes_to_its_settlement_error() {
        let revert = ClearingHouse::CycleUnderfunded {
            available: U256::from(5),
            required: U256::from(9),
        };
        let error = SettlementError::from(reverting(revert.abi_encode()));
        assert!(
            matches!(
                error,
                SettlementError::CycleUnderfunded { available, required }
                    if available == U256::from(5) && required == U256::from(9)
            ),
            "{error:?}"
        );

        let cycle_id = B256::repeat_byte(7);
        let debtor = Address::repeat_byte(1);
        let error = SettlementError::from(reverting(
            ClearingHouse::AlreadyPaid {
                cycleId: cycle_id,
                debtor,
            }
            .abi_encode(),
        ));
        assert!(
            matches!(error, SettlementError::AlreadyPaid { cycle_id: c, debtor: d } if c == cycle_id && d == debtor),
            "{error:?}"
        );
    }

    #[test]
    fn a_treasury_revert_inside_a_clearing_house_call_decodes_to_its_settlement_error() {
        let asset = Address::repeat_byte(0x11);
        let error = SettlementError::from(reverting(
            Core4Mica::EscrowUnderflow {
                controller: Address::repeat_byte(0x22),
                asset,
                requested: U256::from(7),
                available: U256::from(5),
            }
            .abi_encode(),
        ));
        assert!(
            matches!(error, SettlementError::EscrowUnderflow { asset: a, requested, available }
                if a == asset && requested == U256::from(7) && available == U256::from(5)),
            "{error:?}"
        );
        let error = SettlementError::from(reverting(Core4Mica::EnforcedPause {}.abi_encode()));
        assert!(matches!(error, SettlementError::Paused), "{error:?}");
    }

    #[test]
    fn a_withdrawal_authorization_revert_decodes_to_its_withdraw_error() {
        let error = WithdrawError::from(reverting(
            Core4Mica::AuthorizationExpired {
                validBefore: U256::from(42),
            }
            .abi_encode(),
        ));
        assert!(
            matches!(error, WithdrawError::AuthorizationExpired { valid_before } if valid_before == U256::from(42)),
            "{error:?}"
        );
        let error = WithdrawError::from(reverting(Core4Mica::InvalidSignature {}.abi_encode()));
        assert!(
            matches!(error, WithdrawError::InvalidSignature),
            "{error:?}"
        );
    }

    #[test]
    fn a_contract_error_without_a_variant_is_reported_by_name() {
        let revert = Core4Mica::EscrowUnderflow {
            controller: Address::ZERO,
            asset: Address::ZERO,
            requested: U256::from(1),
            available: U256::ZERO,
        };
        let error = WithdrawError::from(reverting(revert.abi_encode()));
        assert!(
            error
                .to_string()
                .starts_with("reverted: EscrowUnderflow (selector "),
            "{error}"
        );
    }

    fn reverted_with(reason: &str) -> DepositError {
        let data = Revert::from(reason).abi_encode();
        DepositError::UnknownRevert {
            selector: u32::from_be_bytes([data[0], data[1], data[2], data[3]]),
            data,
        }
    }

    #[test]
    fn a_revert_with_a_reason_is_reported_with_that_reason() {
        assert_eq!(
            reverted_with("ERC20: transfer amount exceeds allowance").to_string(),
            "reverted: ERC20: transfer amount exceeds allowance"
        );
    }

    #[test]
    fn an_aave_reason_code_is_spelled_out() {
        assert_eq!(
            reverted_with("51").to_string(),
            "reverted: 51 (Aave: supply cap exceeded)"
        );
        assert_eq!(
            reverted_with("29").to_string(),
            "reverted: 29 (Aave: reserve is paused)"
        );
    }

    #[test]
    fn a_revert_that_is_not_a_reason_string_keeps_its_selector() {
        let error = WithdrawError::UnknownRevert {
            selector: 0xdead_beef,
            data: vec![0xde, 0xad, 0xbe, 0xef],
        };
        assert_eq!(error.to_string(), "unknown revert (selector 0xdeadbeef)");
        let truncated = SettlementError::UnknownRevert {
            selector: 0x08c3_79a0,
            data: vec![0x08, 0xc3, 0x79, 0xa0],
        };
        assert_eq!(truncated.to_string(), "unknown revert (selector 0x8c379a0)");
    }
}
