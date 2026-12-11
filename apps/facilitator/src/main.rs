mod auth;
mod clearing;
mod config;
mod deposit;
mod error_body;
mod error_code;
mod exact;
#[cfg(test)]
mod fake_core;
mod issuer;
mod limits;
mod networks;
mod relayer;
mod server;
mod telemetry;
mod tokens;
mod verifier;
mod withdraw;

use anyhow::Context;

use crate::config::ServiceConfig;
use crate::exact::try_from_env as build_exact_service;
use crate::limits::SponsorGuard;
use crate::networks::{Network, keep_fresh, refresh_all, snapshot};
use crate::server::state::{LiveState, SponsorGuards};
use tracing::{info, warn};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    if dotenvy::from_filename(".env").is_err() {
        dotenvy::dotenv().ok();
    }
    telemetry::init();

    let service_cfg =
        ServiceConfig::from_env().context("failed to load facilitator configuration")?;
    let mut networks = Vec::with_capacity(service_cfg.networks.len());
    for network in service_cfg.networks.iter() {
        networks.push(Network::try_new(&service_cfg.scheme, network)?);
    }
    refresh_all(&mut networks).await;
    if !networks.iter().any(Network::is_loaded) {
        anyhow::bail!("none of the configured networks could be reached");
    }

    let guards = SponsorGuards {
        deposit: SponsorGuard::new(service_cfg.deposit_limits.clone()),
        withdraw: SponsorGuard::new(service_cfg.withdraw_limits.clone()),
        claim: SponsorGuard::new(service_cfg.claim_limits.clone()),
        pay: SponsorGuard::new(service_cfg.pay_limits.clone()),
    };
    let no_relayers = service_cfg
        .networks
        .iter()
        .all(|network| network.relayer.is_none());
    log_sponsor_limits("deposit", &guards.deposit, no_relayers);
    log_sponsor_limits("withdraw", &guards.withdraw, no_relayers);
    log_sponsor_limits("claim", &guards.claim, no_relayers);
    log_sponsor_limits("pay", &guards.pay, no_relayers);

    let exact_service = build_exact_service().await?;

    let live = LiveState::new(snapshot(&networks, exact_service.clone(), &guards));
    keep_fresh(live.clone(), networks, exact_service, guards);

    server::run(service_cfg, live).await
}

fn log_sponsor_limits(action: &str, guard: &SponsorGuard, no_relayers: bool) {
    if no_relayers {
        info!(
            action,
            "no relayers configured; gas sponsorship is unavailable"
        );
        return;
    }

    let limits = guard.limits();
    info!(
        max_in_flight = limits.max_in_flight,
        per_address_limit = limits.per_address_limit,
        global_limit = limits.global_limit,
        window_secs = limits.window.as_secs(),
        min_relayer_balance_wei = %limits.min_relayer_balance_wei,
        max_gas = limits.max_gas,
        action,
        "sponsorship throttling active"
    );
    if limits.min_relayer_balance_wei.is_zero() {
        warn!(
            action,
            "no MIN_RELAYER_BALANCE_WEI floor is set; transactions will keep being submitted \
             until the relayer is fully drained"
        );
    }
}
