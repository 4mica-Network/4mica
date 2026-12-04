use std::collections::HashSet;
use std::str::FromStr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use reqwest::Url;
use rpc::SupportedTokensResponse;
use sdk_4mica::Address;
use tokio::sync::RwLock;
use tracing::warn;

const TTL: Duration = Duration::from_secs(300);
const FETCH_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a failed fetch is trusted before core is asked again. Without it every deposit to a
/// network whose core is down would wait out [`FETCH_TIMEOUT`] once more.
const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(30);

type TokenSet = Arc<HashSet<Address>>;

pub struct AcceptedTokens {
    client: reqwest::Client,
    url: Url,
    cached: RwLock<Cache>,
}

#[derive(Default)]
struct Cache {
    tokens: Option<(TokenSet, Instant)>,
    failed_at: Option<Instant>,
}

impl AcceptedTokens {
    pub fn new(core_api_base_url: &Url) -> Self {
        let mut url = core_api_base_url.clone();
        url.set_path("core/tokens");
        Self {
            client: reqwest::Client::new(),
            url,
            cached: RwLock::new(Cache::default()),
        }
    }

    #[cfg(test)]
    pub fn fixed(tokens: impl IntoIterator<Item = Address>) -> Self {
        let tokens = Arc::new(tokens.into_iter().collect());
        Self {
            client: reqwest::Client::new(),
            url: Url::parse("http://core.invalid/core/tokens").expect("static url"),
            cached: RwLock::new(Cache {
                tokens: Some((tokens, Instant::now())),
                failed_at: None,
            }),
        }
    }

    pub async fn contains(&self, asset: Address) -> Option<bool> {
        self.load().await.map(|tokens| tokens.contains(&asset))
    }

    /// The accepted tokens, or `None` when core has never answered. A list past its TTL is still
    /// served while core is failing, since core rarely changes it.
    async fn load(&self) -> Option<TokenSet> {
        let stale = {
            let cache = self.cached.read().await;
            let tokens = cache.tokens.as_ref();
            if let Some((tokens, fetched_at)) = tokens
                && fetched_at.elapsed() < TTL
            {
                return Some(tokens.clone());
            }
            let stale = tokens.map(|(tokens, _)| tokens.clone());
            if cache
                .failed_at
                .is_some_and(|failed_at| failed_at.elapsed() < RETRY_AFTER_FAILURE)
            {
                return stale;
            }
            stale
        };
        match self.fetch().await {
            Ok(tokens) => {
                let tokens = Arc::new(tokens);
                *self.cached.write().await = Cache {
                    tokens: Some((tokens.clone(), Instant::now())),
                    failed_at: None,
                };
                Some(tokens)
            }
            Err(err) => {
                warn!(url = %self.url, error = %err, "could not read core's accepted tokens");
                self.cached.write().await.failed_at = Some(Instant::now());
                stale
            }
        }
    }

    async fn fetch(&self) -> Result<HashSet<Address>, String> {
        let response = self
            .client
            .get(self.url.clone())
            .timeout(FETCH_TIMEOUT)
            .send()
            .await
            .map_err(|err| err.to_string())?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!("core returned {status}"));
        }
        let bytes = response.bytes().await.map_err(|err| err.to_string())?;
        let list: SupportedTokensResponse =
            serde_json::from_slice(&bytes).map_err(|err| err.to_string())?;
        list.tokens
            .iter()
            .map(|token| {
                Address::from_str(token.address.trim())
                    .map_err(|_| format!("core listed an invalid address {}", token.address))
            })
            .collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Acceptance {
    Accepted,
    NotAccepted,
    Unknown,
}

pub fn choose(accepted: &[Option<bool>]) -> (usize, Acceptance) {
    if let Some(index) = accepted.iter().position(|a| *a == Some(true)) {
        return (index, Acceptance::Accepted);
    }
    match accepted.iter().position(Option::is_none) {
        Some(index) => (index, Acceptance::Unknown),
        None => (0, Acceptance::NotAccepted),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy::primitives::address;

    const USDC: Address = address!("94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8");
    const OTHER: Address = address!("ba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f");

    #[test]
    fn the_first_network_accepting_the_asset_wins() {
        assert_eq!(
            choose(&[Some(false), Some(true), Some(true)]),
            (1, Acceptance::Accepted)
        );
        assert_eq!(choose(&[Some(true), Some(true)]), (0, Acceptance::Accepted));
    }

    #[test]
    fn an_unreadable_list_is_preferred_over_a_known_refusal() {
        assert_eq!(
            choose(&[Some(false), None, Some(false)]),
            (1, Acceptance::Unknown)
        );
        assert_eq!(choose(&[None, Some(true)]), (1, Acceptance::Accepted));
    }

    #[test]
    fn an_asset_no_network_accepts_falls_back_to_the_first_refused() {
        assert_eq!(
            choose(&[Some(false), Some(false)]),
            (0, Acceptance::NotAccepted)
        );
        assert_eq!(choose(&[Some(false)]), (0, Acceptance::NotAccepted));
    }

    #[tokio::test]
    async fn a_cached_list_answers_without_core() {
        let tokens = AcceptedTokens::fixed([USDC]);
        assert_eq!(tokens.contains(USDC).await, Some(true));
        assert_eq!(tokens.contains(OTHER).await, Some(false));
    }

    #[tokio::test]
    async fn a_failed_fetch_is_not_repeated_on_every_request() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = attempts.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                drop(stream);
            }
        });

        let tokens = AcceptedTokens::new(&base);
        assert_eq!(tokens.contains(USDC).await, None);
        assert_eq!(tokens.contains(USDC).await, None);
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[test]
    fn the_list_is_read_from_core_tokens() {
        let base = Url::parse("https://ethereum.sepolia.api.4mica.io/").unwrap();
        assert_eq!(
            AcceptedTokens::new(&base).url.as_str(),
            "https://ethereum.sepolia.api.4mica.io/core/tokens"
        );
    }
}
