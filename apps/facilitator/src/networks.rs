use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use tracing::{error, info, warn};

use crate::auth::AuthSession;
use crate::clearing::ClearingActions;
use crate::config::{NetworkConfig, PublicParameters, load_public_params};
use crate::exact::ExactService;
use crate::issuer::{GuaranteeIssuer, LiveGuaranteeIssuer};
use crate::relayer::Relayer;
use crate::server::state::{AppState, FourMicaHandler, LiveState, SponsorGuards};
use crate::tokens::AcceptedTokens;
use crate::verifier::{ReceiptValidator, ReceiptVerifier};

const REFRESH_INTERVAL: Duration = Duration::from_secs(300);
const RETRY_INTERVAL: Duration = Duration::from_secs(30);
/// Caps one network's refresh — reading core's parameters and connecting its relayer — so an RPC
/// that accepts connections but never answers cannot hold up startup or the other networks.
const REFRESH_TIMEOUT: Duration = Duration::from_secs(20);

pub struct Network {
    config: NetworkConfig,
    scheme: String,
    issuer: Arc<dyn GuaranteeIssuer>,
    clearing: Arc<ClearingActions>,
    tokens: Arc<AcceptedTokens>,
    loaded: Option<Loaded>,
}

struct Loaded {
    params: PublicParameters,
    handler: FourMicaHandler,
    relayer: Option<Relayer>,
}

impl Network {
    pub fn try_new(scheme: &str, config: &NetworkConfig) -> anyhow::Result<Self> {
        let auth = &config.auth;
        let auth_session = Some(Arc::new(
            AuthSession::try_new(
                auth.auth_url.clone(),
                &auth.wallet_private_key,
                auth.refresh_margin_secs,
            )
            .with_context(|| {
                format!(
                    "failed to initialize auth session for network {}",
                    config.id
                )
            })?,
        ));
        let issuer = Arc::new(
            LiveGuaranteeIssuer::try_new(config.core_api_base_url.clone(), auth_session.clone())
                .with_context(|| {
                    format!(
                        "failed to initialize 4mica guarantee issuer for network {}",
                        config.id
                    )
                })?,
        ) as Arc<dyn GuaranteeIssuer>;
        Ok(Self {
            scheme: scheme.to_string(),
            issuer,
            clearing: Arc::new(ClearingActions::new(
                config.core_api_base_url.clone(),
                auth_session,
            )),
            tokens: Arc::new(AcceptedTokens::new(&config.core_api_base_url)),
            config: config.clone(),
            loaded: None,
        })
    }

    pub fn id(&self) -> &str {
        &self.config.id
    }

    pub fn is_loaded(&self) -> bool {
        self.loaded.is_some()
    }

    /// Configures a relayer but has none connected, so sponsorship on it is down.
    fn relayer_missing(&self) -> bool {
        self.config.relayer.is_some()
            && self
                .loaded
                .as_ref()
                .is_none_or(|loaded| loaded.relayer.is_none())
    }

    fn is_ready(&self) -> bool {
        self.is_loaded() && !self.relayer_missing()
    }

    pub async fn refresh(&mut self) -> anyhow::Result<bool> {
        let params = load_public_params(&self.config.core_api_base_url, &self.config.id)
            .await
            .with_context(|| {
                format!(
                    "failed to load 4mica public parameters for network {}",
                    self.config.id
                )
            })?;
        Ok(self.apply(params).await)
    }

    /// Serves `params`, returning whether anything changed. A relayer that fails to connect leaves
    /// the network serving `/verify` and `/settle` without sponsorship; the next refresh retries it.
    pub async fn apply(&mut self, params: PublicParameters) -> bool {
        let same_params = self
            .loaded
            .as_ref()
            .is_some_and(|loaded| loaded.params == params);
        if same_params && !self.relayer_missing() {
            return false;
        }
        let relayer = match &self.loaded {
            Some(loaded)
                if loaded.relayer.is_some() && same_deployment(&loaded.params, &params) =>
            {
                loaded.relayer.clone()
            }
            _ => connect_relayer(&self.config, &params).await,
        };
        if same_params && relayer.is_none() {
            return false;
        }
        let verifier = Arc::new(ReceiptVerifier::new(
            params.guarantee_domain.clone(),
            params.guarantee_signer,
        )) as Arc<dyn ReceiptValidator>;
        let handler = FourMicaHandler::new(
            self.scheme.clone(),
            self.config.id.clone(),
            verifier,
            self.issuer.clone(),
            params.payment_domain.clone(),
            params.validators.clone(),
        );
        self.loaded = Some(Loaded {
            params,
            handler,
            relayer,
        });
        true
    }
}

fn same_deployment(current: &PublicParameters, next: &PublicParameters) -> bool {
    current.contract_address == next.contract_address
        && current.ethereum_http_rpc_url == next.ethereum_http_rpc_url
}

pub fn snapshot(
    networks: &[Network],
    exact: Option<Arc<dyn ExactService>>,
    guards: &SponsorGuards,
) -> AppState {
    let mut handlers = Vec::new();
    let mut relayers = Vec::new();
    let mut clearing = Vec::new();
    let mut tokens = Vec::new();
    let mut unavailable = Vec::new();
    let mut relayers_down = Vec::new();
    for network in networks {
        if network.relayer_missing() {
            relayers_down.push(network.config.id.clone());
        }
        let Some(loaded) = &network.loaded else {
            unavailable.push(network.config.id.clone());
            continue;
        };
        handlers.push(loaded.handler.clone());
        relayers.extend(loaded.relayer.clone());
        clearing.push((network.config.id.clone(), network.clearing.clone()));
        tokens.push((network.config.id.clone(), network.tokens.clone()));
    }
    AppState::new(handlers, exact, relayers, clearing, guards.clone())
        .with_accepted_tokens(tokens)
        .with_unavailable_networks(unavailable)
        .with_relayers_down(relayers_down)
}

pub fn keep_fresh(
    live: LiveState,
    mut networks: Vec<Network>,
    exact: Option<Arc<dyn ExactService>>,
    guards: SponsorGuards,
) {
    tokio::spawn(async move {
        loop {
            let pause = if networks.iter().all(Network::is_ready) {
                REFRESH_INTERVAL
            } else {
                RETRY_INTERVAL
            };
            tokio::time::sleep(pause).await;
            if refresh_all(&mut networks).await {
                live.replace(snapshot(&networks, exact.clone(), &guards));
            }
        }
    });
}

pub async fn refresh_all(networks: &mut [Network]) -> bool {
    let mut changed = false;
    for network in networks {
        let was_loaded = network.is_loaded();
        let outcome = tokio::time::timeout(REFRESH_TIMEOUT, network.refresh())
            .await
            .unwrap_or_else(|_| Err(anyhow::anyhow!("no answer within {REFRESH_TIMEOUT:?}")));
        match outcome {
            Ok(false) => {}
            Ok(true) => {
                info!(
                    network = network.id(),
                    reloaded = was_loaded,
                    "serving network with core's current public parameters"
                );
                changed = true;
            }
            Err(err) if was_loaded => warn!(
                network = network.id(),
                error = ?err,
                "could not refresh core's public parameters; keeping the ones in use"
            ),
            Err(err) => error!(
                network = network.id(),
                error = ?err,
                "network is unavailable; it is not served until core and its chain answer"
            ),
        }
    }
    changed
}

/// Connects this network's relayer, or `None` when it configures none or it could not connect.
///
/// A relayer that cannot reach its chain, or sits on the wrong one, is logged at `error` and the
/// network goes on serving `/verify` and `/settle`, which need only core: sponsored actions there
/// answer `chain_unavailable` and `/health` reports degraded until a refresh connects it. A balance
/// that cannot be *read* is only a warning: `/health` already models that as degraded-but-running.
async fn connect_relayer(
    network: &NetworkConfig,
    public_params: &PublicParameters,
) -> Option<Relayer> {
    let relayer = match Relayer::try_new(network, public_params).await {
        Ok(Some(relayer)) => relayer,
        Ok(None) => {
            info!(
                network = %network.id,
                "no relayer configured; gas sponsorship disabled for this network"
            );
            return None;
        }
        Err(err) => {
            error!(
                network = %network.id,
                error = ?err,
                "relayer could not connect; serving the network without gas sponsorship until it does"
            );
            return None;
        }
    };

    match relayer.balance().await {
        Ok(balance) if balance.is_zero() => warn!(
            network = %relayer.network(),
            relayer = %relayer.address(),
            "relayer account has no native balance; sponsored transactions will fail until it is funded"
        ),
        Ok(balance) => info!(
            network = %relayer.network(),
            relayer = %relayer.address(),
            balance_wei = %balance,
            "relayer ready to sponsor transactions"
        ),
        Err(err) => warn!(
            network = %relayer.network(),
            relayer = %relayer.address(),
            error = ?err,
            "could not read relayer balance at startup; /health will report degraded"
        ),
    }

    Some(relayer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{NetworkAuthConfig, NetworkRelayerConfig};
    use crate::limits::{SponsorGuard, SponsorLimits};
    use crate::relayer::NoRelayer;
    use reqwest::Url;
    use sdk_4mica::Address;

    const SEPOLIA: &str = "eip155:11155111";
    const BASE_SEPOLIA: &str = "eip155:84532";
    const UNREACHABLE_CORE: &str = "http://127.0.0.1:1/";

    const KEY: &str = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

    fn network(id: &str) -> Network {
        Network::try_new("4mica-credit", &config(id)).unwrap()
    }

    /// A network that sponsors gas through a relayer whose RPC refuses every connection.
    fn sponsoring(id: &str) -> Network {
        let mut config = config(id);
        config.relayer = Some(NetworkRelayerConfig {
            signer: KEY.parse().unwrap(),
            rpc_url: Some(Url::parse(UNREACHABLE_CORE).unwrap()),
        });
        Network::try_new("4mica-credit", &config).unwrap()
    }

    fn config(id: &str) -> NetworkConfig {
        NetworkConfig {
            id: id.into(),
            core_api_base_url: Url::parse(UNREACHABLE_CORE).unwrap(),
            auth: NetworkAuthConfig {
                wallet_private_key: KEY.into(),
                auth_url: Url::parse(UNREACHABLE_CORE).unwrap(),
                refresh_margin_secs: 60,
            },
            relayer: None,
        }
    }

    fn params(validators: &[&str]) -> PublicParameters {
        PublicParameters {
            guarantee_signer: Address::repeat_byte(0x01),
            guarantee_domain: rpc::guarantee_registry_domain(11155111, Address::repeat_byte(0x02)),
            payment_domain: rpc::clearing_house_domain(11155111, Address::repeat_byte(0x03)),
            validators: validators.iter().map(|v| v.to_string()).collect(),
            contract_address: Address::repeat_byte(0x04),
            ethereum_http_rpc_url: None,
        }
    }

    fn guards() -> SponsorGuards {
        SponsorGuards {
            deposit: SponsorGuard::new(SponsorLimits::default()),
            withdraw: SponsorGuard::new(SponsorLimits::default()),
            claim: SponsorGuard::new(SponsorLimits::default()),
            pay: SponsorGuard::new(SponsorLimits::default()),
        }
    }

    async fn served(state: &AppState) -> Vec<String> {
        let mut networks: Vec<String> = state
            .supported()
            .await
            .into_iter()
            .map(|kind| kind.network)
            .collect();
        networks.dedup();
        networks
    }

    #[tokio::test]
    async fn parameters_are_applied_once_and_again_only_when_core_changes_them() {
        let mut network = network(SEPOLIA);
        assert!(!network.is_loaded());
        assert!(network.apply(params(&["https://a.example"])).await);
        assert!(network.is_loaded());
        assert!(!network.apply(params(&["https://a.example"])).await);
        assert!(network.apply(params(&["https://b.example"])).await);
        let loaded = network.loaded.as_ref().unwrap();
        assert_eq!(loaded.params.validators, vec!["https://b.example"]);
    }

    #[tokio::test]
    async fn a_network_whose_core_does_not_answer_is_left_out_and_reported() {
        let mut networks = vec![network(SEPOLIA), network(BASE_SEPOLIA)];
        networks[1].apply(params(&[])).await;

        assert!(!refresh_all(&mut networks).await);
        assert!(!networks[0].is_loaded());
        assert!(networks[1].is_loaded());

        let state = snapshot(&networks, None, &guards());
        assert_eq!(served(&state).await, vec![BASE_SEPOLIA]);
        assert!(state.clearing_actions_for(BASE_SEPOLIA).is_some());
        assert!(state.clearing_actions_for(SEPOLIA).is_none());
        let health = state.health().await;
        assert_eq!(health.status, "degraded");
        assert_eq!(health.unavailable_networks, vec![SEPOLIA]);
    }

    #[tokio::test]
    async fn a_network_that_comes_back_is_served_in_its_configured_order() {
        let mut networks = vec![network(SEPOLIA), network(BASE_SEPOLIA)];
        networks[1].apply(params(&[])).await;
        networks[0].apply(params(&[])).await;

        let state = snapshot(&networks, None, &guards());
        assert_eq!(served(&state).await, vec![SEPOLIA, BASE_SEPOLIA]);
        let health = state.health().await;
        assert_eq!(health.status, "ok");
        assert!(health.unavailable_networks.is_empty());
    }

    #[tokio::test]
    async fn a_failed_refresh_keeps_the_parameters_in_use() {
        let mut network = network(SEPOLIA);
        network.apply(params(&["https://a.example"])).await;
        assert!(network.refresh().await.is_err());
        let loaded = network.loaded.as_ref().unwrap();
        assert_eq!(loaded.params.validators, vec!["https://a.example"]);
    }

    #[tokio::test]
    async fn a_relayer_that_cannot_connect_leaves_its_network_served_without_sponsorship() {
        let mut networks = vec![sponsoring(SEPOLIA), sponsoring(BASE_SEPOLIA)];
        assert!(networks[0].apply(params(&[])).await);
        assert!(networks[0].is_loaded());
        assert!(!networks[0].is_ready());
        assert!(
            !networks[0].apply(params(&[])).await,
            "a retry that fails again changes nothing"
        );

        let state = snapshot(&networks, None, &guards());
        assert_eq!(served(&state).await, vec![SEPOLIA]);
        let unavailable = |network: Option<&str>| {
            matches!(state.relayer_for(network), Err(NoRelayer::Unavailable(_)))
        };
        assert!(unavailable(Some(SEPOLIA)));
        assert!(unavailable(Some(BASE_SEPOLIA)), "configured but not loaded");
        assert!(unavailable(None));
        assert!(matches!(
            state.relayer_for(Some("eip155:1")),
            Err(NoRelayer::Network(_))
        ));

        let health = state.health().await;
        assert_eq!(health.status, "degraded");
        assert_eq!(health.unavailable_networks, vec![BASE_SEPOLIA]);
        assert_eq!(health.relayers.len(), 1);
        assert_eq!(health.relayers[0].network, SEPOLIA);
        assert!(health.relayers[0].below_floor);
    }

    #[test]
    fn a_relayer_is_kept_unless_the_contract_or_its_rpc_changes() {
        let current = params(&["https://a.example"]);
        assert!(same_deployment(&current, &params(&["https://b.example"])));
        let mut redeployed = params(&["https://a.example"]);
        redeployed.contract_address = Address::repeat_byte(0x05);
        assert!(!same_deployment(&current, &redeployed));
        let mut moved = params(&["https://a.example"]);
        moved.ethereum_http_rpc_url = Some(Url::parse("https://rpc.example").unwrap());
        assert!(!same_deployment(&current, &moved));
    }
}
