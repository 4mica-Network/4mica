use std::str::FromStr;

use alloy::{primitives::Address, signers::local::PrivateKeySigner};
use url::{ParseError, Url};

pub fn validate_url(url: &str) -> anyhow::Result<Url> {
    Url::parse(url).map_err(|e| anyhow::anyhow!("invalid URL: {}", e))
}

pub fn validate_address(address: &str) -> anyhow::Result<Address> {
    Address::from_str(address).map_err(|e| anyhow::anyhow!("invalid address: {}", e))
}

pub fn validate_wallet_private_key(key: &str) -> anyhow::Result<PrivateKeySigner> {
    PrivateKeySigner::from_str(key).map_err(|e| anyhow::anyhow!("invalid private key: {}", e))
}

/// Resolves `path` under `base`, keeping all of the base's path. `Url::join` replaces the last
/// segment, so `https://host/fac` and `settle` would give `https://host/settle`.
pub(crate) fn join_url(base: &Url, path: &str) -> Result<Url, ParseError> {
    let mut base = base.clone();
    if !base.path().ends_with('/') {
        base.set_path(&format!("{}/", base.path()));
    }
    base.join(path.trim_start_matches('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_url_keeps_the_base_path() {
        for (base, path, want) in [
            ("https://host/fac", "settle", "https://host/fac/settle"),
            ("https://host/fac/", "settle", "https://host/fac/settle"),
            (
                "https://host/api/v1",
                "/auth/nonce",
                "https://host/api/v1/auth/nonce",
            ),
            (
                "https://host",
                "withdraw/verify",
                "https://host/withdraw/verify",
            ),
        ] {
            let got = join_url(&Url::parse(base).unwrap(), path).unwrap();
            assert_eq!(got.as_str(), want, "{base} + {path}");
        }
    }
}
