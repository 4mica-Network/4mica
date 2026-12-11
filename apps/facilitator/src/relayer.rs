use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use alloy::network::EthereumWallet;
use alloy::primitives::{B256, U256};
use alloy::providers::fillers::{CachedNonceManager, NonceFiller};
use alloy::providers::{DynProvider, Provider, ProviderBuilder};
use anyhow::{Context, Result};
use sdk_4mica::Address;
use sdk_4mica::contract::Core4Mica::{self, Core4MicaInstance};
use tokio::sync::RwLock;

use crate::config::{NetworkConfig, PublicParameters, caip2_chain_id};
use crate::deposit::{DepositError, revert_without_data};
use crate::withdraw::WithdrawError;

#[allow(clippy::too_many_arguments)]
mod token {
    alloy::sol! {
    #[sol(rpc)]
    contract DepositToken {
        function DOMAIN_SEPARATOR() external view returns (bytes32);
        function balanceOf(address account) external view returns (uint256);
        function allowance(address owner, address spender) external view returns (uint256);
        function nonces(address owner) external view returns (uint256);
        function permit(
            address owner,
            address spender,
            uint256 value,
            uint256 deadline,
            uint8 v,
            bytes32 r,
            bytes32 s
        ) external;
        function authorizationState(address authorizer, bytes32 nonce) external view returns (bool);
    }
    }
}

pub use token::DepositToken;

mod clearing_house {
    alloy::sol! {
    #[sol(rpc)]
    contract ClearingHouse {
        struct ReceiveAuthorization {
            address from;
            uint256 validAfter;
            uint256 validBefore;
            bytes32 nonce;
            uint8 v;
            bytes32 r;
            bytes32 s;
        }

        struct Permit2Authorization {
            address from;
            uint256 nonce;
            uint256 deadline;
            bytes signature;
        }

        function claimNetCreditFor(address creditor, bytes32 cycleId, uint256 netCredit, bytes32[] calldata proof) external;
        function payNetDebitWithAuthorization(bytes32 cycleId, uint256 netDebit, bytes32[] calldata proof, ReceiveAuthorization calldata auth) external;
        function payNetDebitWithPermit2(bytes32 cycleId, uint256 netDebit, bytes32[] calldata proof, Permit2Authorization calldata p) external;

        error AmountZero();
        error CycleNotFound(bytes32 cycleId);
        error InvalidCycleStatus(bytes32 cycleId, uint8 status);
        error InvalidProof();
        error AlreadyClaimed(bytes32 cycleId, address creditor);
        error AlreadyPaid(bytes32 cycleId, address debtor);
        error PaymentFinalityPending(uint64 deadline);
        error PaymentWindowElapsed(uint64 deadline);
        error ClaimExceedsFundedLiquidity(uint256 available, uint256 requested);
        error CycleUnderfunded(uint256 available, uint256 required);
        error ClaimConversionShortfall(uint256 requested, uint256 got);
        error ClaimedCreditExceedsCommitted(uint256 attempted, uint256 total);
        error ResolvedDebitExceedsCommitted(uint256 attempted, uint256 total);
        error ExactPaymentRequired(uint256 expected, uint256 actual);
        error NativeAssetUnsupported();
        error AuthorizationCycleMismatch(bytes32 nonce, bytes32 cycleId);
    }
    }
}

pub use clearing_house::ClearingHouse;

#[derive(Debug, thiserror::Error)]
pub enum NoRelayer {
    #[error("gas sponsorship is not enabled on this facilitator")]
    NotConfigured,
    #[error("no relayer is configured for network {0}")]
    Network(String),
    #[error("network {0} is configured but not being served right now")]
    Unavailable(String),
}

#[derive(Clone)]
pub struct Relayer {
    inner: Arc<RelayerInner>,
}

struct RelayerInner {
    network: String,
    chain_id: u64,
    address: Address,
    contract_address: Address,
    provider: DynProvider,
    token_domain_separators: RwLock<HashMap<Address, B256>>,
    core_domain_separator: tokio::sync::OnceCell<B256>,
    cached_balance: RwLock<Option<(U256, Instant)>>,
}

const BALANCE_TTL: Duration = Duration::from_secs(15);

impl Relayer {
    pub async fn try_new(
        network: &NetworkConfig,
        public_params: &PublicParameters,
    ) -> Result<Option<Self>> {
        let Some(relayer_cfg) = network.relayer.as_ref() else {
            return Ok(None);
        };

        let rpc_url = relayer_cfg
            .rpc_url
            .as_ref()
            .or(public_params.ethereum_http_rpc_url.as_ref())
            .with_context(|| {
                format!(
                    "network {} configures a relayer but neither it nor core advertises an \
                     Ethereum RPC URL",
                    network.id
                )
            })?;

        let signer = relayer_cfg.signer.clone();
        let address = signer.address();

        // Without the cached nonce manager, concurrent sends share a nonce and one is dropped.
        let provider = ProviderBuilder::new()
            .filler(NonceFiller::new(CachedNonceManager::default()))
            .wallet(EthereumWallet::new(signer))
            .connect(rpc_url.as_str())
            .await
            .with_context(|| {
                format!(
                    "failed to connect relayer for network {} to {rpc_url}",
                    network.id
                )
            })?
            .erased();

        let chain_id = provider
            .get_chain_id()
            .await
            .with_context(|| format!("failed to read chain id for network {}", network.id))?;
        let expected_chain_id = caip2_chain_id(&network.id)?;
        if chain_id != expected_chain_id {
            anyhow::bail!(
                "relayer RPC for network {} reports chain id {chain_id}, expected {expected_chain_id}",
                network.id
            );
        }

        Ok(Some(Self {
            inner: Arc::new(RelayerInner {
                network: network.id.clone(),
                chain_id,
                address,
                contract_address: public_params.contract_address,
                provider,
                token_domain_separators: RwLock::new(HashMap::new()),
                core_domain_separator: tokio::sync::OnceCell::new(),
                cached_balance: RwLock::new(None),
            }),
        }))
    }

    pub fn address(&self) -> Address {
        self.inner.address
    }

    pub fn network(&self) -> &str {
        &self.inner.network
    }

    pub fn chain_id(&self) -> u64 {
        self.inner.chain_id
    }

    pub fn contract(&self) -> Core4MicaInstance<DynProvider> {
        Core4Mica::new(self.inner.contract_address, self.inner.provider.clone())
    }

    pub fn contract_address(&self) -> Address {
        self.inner.contract_address
    }

    pub fn clearing_house(
        &self,
        address: Address,
    ) -> ClearingHouse::ClearingHouseInstance<DynProvider> {
        ClearingHouse::new(address, self.inner.provider.clone())
    }

    pub fn provider(&self) -> DynProvider {
        self.inner.provider.clone()
    }

    pub async fn token_domain_separator(&self, token: Address) -> Result<B256, DepositError> {
        if let Some(cached) = self.inner.token_domain_separators.read().await.get(&token) {
            return Ok(*cached);
        }

        let separator = DepositToken::new(token, self.provider())
            .DOMAIN_SEPARATOR()
            .call()
            .await
            .map_err(|err| token_separator_error(token, err))?;

        self.inner
            .token_domain_separators
            .write()
            .await
            .insert(token, separator);
        Ok(separator)
    }

    pub async fn core_domain_separator(&self) -> Result<B256, WithdrawError> {
        self.inner
            .core_domain_separator
            .get_or_try_init(|| async {
                self.contract()
                    .DOMAIN_SEPARATOR()
                    .call()
                    .await
                    .map_err(core_separator_error)
            })
            .await
            .copied()
    }

    pub async fn balance(&self) -> Result<U256> {
        let balance = self
            .inner
            .provider
            .get_balance(self.inner.address)
            .await
            .with_context(|| {
                format!("failed to read relayer balance for {}", self.inner.network)
            })?;
        *self.inner.cached_balance.write().await = Some((balance, Instant::now()));
        Ok(balance)
    }

    pub async fn cached_balance(&self) -> Result<U256> {
        if let Some((balance, fetched_at)) = *self.inner.cached_balance.read().await
            && fetched_at.elapsed() < BALANCE_TTL
        {
            return Ok(balance);
        }
        self.balance().await
    }
}

fn token_separator_error(token: Address, err: alloy::contract::Error) -> DepositError {
    match revert_without_data(&err) {
        Some(reason) => DepositError::SimulationReverted(format!(
            "token {token} does not expose DOMAIN_SEPARATOR, so it cannot verify a signed \
             authorization: {reason}"
        )),
        None => DepositError::Chain(
            anyhow::Error::new(err).context(format!("read DOMAIN_SEPARATOR of token {token}")),
        ),
    }
}

fn core_separator_error(err: alloy::contract::Error) -> WithdrawError {
    match revert_without_data(&err) {
        Some(reason) => WithdrawError::SimulationReverted(format!(
            "Core4Mica does not expose DOMAIN_SEPARATOR, so it cannot verify a signed withdrawal \
             (deployment predates gasless withdrawals?): {reason}"
        )),
        None => WithdrawError::Chain(
            anyhow::Error::new(err).context("read DOMAIN_SEPARATOR of Core4Mica"),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error_code::{ErrorCode, Refusal};
    use alloy::transports::{RpcError, TransportErrorKind};
    use serde_json::json;

    fn answered_with_a_revert() -> alloy::contract::Error {
        let payload = json!({ "code": 3, "message": "execution reverted" });
        alloy::contract::Error::TransportError(RpcError::ErrorResp(
            serde_json::from_value(payload).expect("error payload"),
        ))
    }

    fn unanswered() -> alloy::contract::Error {
        alloy::contract::Error::TransportError(TransportErrorKind::custom_str("connection reset"))
    }

    #[test]
    fn a_core_contract_without_a_domain_separator_is_a_revert_not_an_outage() {
        let err = core_separator_error(answered_with_a_revert());
        assert!(matches!(err, WithdrawError::SimulationReverted(_)), "{err}");
        assert_eq!(err.code(), ErrorCode::SimulationReverted);
        assert!(err.to_string().contains("does not expose DOMAIN_SEPARATOR"));
    }

    #[test]
    fn a_core_domain_separator_read_that_got_no_answer_is_an_outage() {
        let err = core_separator_error(unanswered());
        assert!(matches!(err, WithdrawError::Chain(_)), "{err}");
        assert_eq!(err.code(), ErrorCode::ChainUnavailable);
    }

    #[test]
    fn a_token_domain_separator_read_is_classified_the_same_way() {
        let token = Address::repeat_byte(0x11);
        assert!(matches!(
            token_separator_error(token, answered_with_a_revert()),
            DepositError::SimulationReverted(_)
        ));
        assert!(matches!(
            token_separator_error(token, unanswered()),
            DepositError::Chain(_)
        ));
    }
}
