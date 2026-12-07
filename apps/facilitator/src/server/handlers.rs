use std::future::Future;
use std::pin::Pin;

use alloy::primitives::Address;
use axum::{
    Json, Router,
    extract::State,
    response::IntoResponse,
    routing::{get, post},
};
use serde::Serialize;
use tower_http::trace::TraceLayer;
use tracing::{debug, info, warn};

use super::{
    model::{
        ClaimRequest, ClaimResponse, CycleClaim, DepositRequest, DepositResponse, PayRequest,
        PayResponse, SettleRequest, SettleResponse, SupportedResponse, VerifyRequest,
        VerifyResponse, WithdrawRequest, WithdrawResponse,
    },
    state::{LiveState, SharedState},
};
use crate::clearing::{
    self, ClaimError, ClaimTerms, ClearingActions, OpenCredit, PayError, PayTerms,
};
use crate::deposit::{self, DepositError, DepositIntent};
use crate::error_code::{ErrorCode, Refusal};
use crate::limits::RequestCharge;
use crate::relayer::{NoRelayer, Relayer};
use crate::tokens::Acceptance;
use crate::withdraw::{self, WithdrawError, WithdrawIntent};

#[cfg(test)]
pub(super) fn build_router(state: SharedState) -> Router {
    build_live_router(LiveState::from_shared(state))
}

pub(super) fn build_live_router(state: LiveState) -> Router {
    Router::new()
        .route("/", get(home_handler))
        .route("/supported", get(supported_handler))
        .route("/verify", post(verify_handler))
        .route("/settle", post(settle_handler))
        .route("/deposit", post(deposit_handler))
        .route("/deposit/verify", post(deposit_verify_handler))
        .route("/withdraw", post(withdraw_handler))
        .route("/withdraw/verify", post(withdraw_verify_handler))
        .route("/clearing/claim", post(claim_handler))
        .route("/clearing/claim/verify", post(claim_verify_handler))
        .route("/clearing/pay", post(pay_handler))
        .route("/clearing/pay/verify", post(pay_verify_handler))
        .route("/health", get(health_handler))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Preflight for [`deposit_handler`]. Runs every check without broadcasting, so a client can find
/// out an authorization is unusable before anyone spends gas on it.
async fn deposit_verify_handler(
    State(state): State<SharedState>,
    Json(request): Json<DepositRequest>,
) -> impl IntoResponse {
    match run_deposit_verify(&state, request).await {
        Ok(()) => Json(VerifyResponse::valid(None)),
        Err(err) => {
            warn!(reason = %err, code = %err.code(), "deposit verification failed");
            Json(VerifyResponse::invalid(&err))
        }
    }
}

async fn run_deposit_verify(
    state: &SharedState,
    request: DepositRequest,
) -> Result<(), DepositError> {
    // Before any RPC work: /deposit/verify makes several eth_calls per request, so an unbounded
    // caller could exhaust the node quota without ever submitting anything.
    state.deposit_guard().check_global()?;
    let network = request.network.clone();
    let intent = parse_deposit(request)?;
    let relayer = deposit_relayer(state, network.as_deref(), &intent).await?;
    deposit::verify(relayer, state.deposit_guard().limits(), &intent, now_secs()).await
}

/// Submits a gasless deposit, with the relayer paying gas.
///
/// The collateral is credited to `authorization.from`, never to the relayer — the token binds the
/// destination and amount inside the signature, so this service cannot alter either.
async fn deposit_handler(
    State(state): State<SharedState>,
    Json(request): Json<DepositRequest>,
) -> impl IntoResponse {
    match run_deposit(&state, request).await {
        Ok(response) => {
            info!(
                tx_hash = response.transaction.as_deref().unwrap_or_default(),
                from = response.from.as_deref().unwrap_or_default(),
                asset = response.asset.as_deref().unwrap_or_default(),
                amount = response.amount.as_deref().unwrap_or_default(),
                network = response.network.as_deref().unwrap_or_default(),
                "gasless deposit submitted"
            );
            Json(response)
        }
        Err(err) => {
            warn!(reason = %err, code = %err.code(), "gasless deposit failed");
            Json(DepositResponse::failure(&err))
        }
    }
}

async fn run_deposit(
    state: &SharedState,
    request: DepositRequest,
) -> Result<DepositResponse, DepositError> {
    state.deposit_guard().check_global()?;
    let network = request.network.clone();
    let intent = parse_deposit(request)?;
    let relayer = deposit_relayer(state, network.as_deref(), &intent).await?;

    let tx_hash = deposit::submit(relayer, state.deposit_guard(), &intent, now_secs()).await?;
    Ok(DepositResponse::success(
        tx_hash,
        relayer.network(),
        &intent,
    ))
}

fn parse_deposit(request: DepositRequest) -> Result<DepositIntent, DepositError> {
    DepositIntent::parse(
        &request.asset,
        &request.amount,
        request.asset_transfer_method.as_deref(),
        request.authorization,
        request.permit2_authorization,
        request.eip2612_permit.map(|p| p.parse()).transpose()?,
    )
}

async fn deposit_relayer<'a>(
    state: &'a SharedState,
    network: Option<&str>,
    intent: &DepositIntent,
) -> Result<&'a Relayer, DepositError> {
    let (relayer, acceptance) = state.route_asset(network, intent.asset).await?;
    if acceptance == Acceptance::NotAccepted {
        let networks = match network {
            Some(_) => relayer.network().to_string(),
            None => state.relayer_networks().join(" or "),
        };
        return Err(DepositError::UnsupportedAsset {
            asset: intent.asset,
            networks,
        });
    }
    Ok(relayer)
}

/// Preflight for [`withdraw_handler`], with the same guarantee: every check, no broadcast.
async fn withdraw_verify_handler(
    State(state): State<SharedState>,
    Json(request): Json<WithdrawRequest>,
) -> impl IntoResponse {
    match run_withdraw_verify(&state, request).await {
        Ok(()) => Json(VerifyResponse::valid(None)),
        Err(err) => {
            warn!(reason = %err, code = %err.code(), "withdrawal verification failed");
            Json(VerifyResponse::invalid(&err))
        }
    }
}

async fn run_withdraw_verify(
    state: &SharedState,
    request: WithdrawRequest,
) -> Result<(), WithdrawError> {
    state.withdraw_guard().check_global()?;
    let network = request.network.clone();
    let intent = request.parse()?;
    let relayer = state
        .relayer_for_asset(network.as_deref(), intent.asset())
        .await?;
    withdraw::verify(
        relayer,
        state.withdraw_guard().limits(),
        &intent,
        now_secs(),
    )
    .await
}

/// Submits a gasless withdrawal step, with the relayer paying gas.
///
/// The action always applies to the user named in the authorization, never to the relayer — the
/// signature binds every field, so this service cannot alter any of them.
async fn withdraw_handler(
    State(state): State<SharedState>,
    Json(request): Json<WithdrawRequest>,
) -> impl IntoResponse {
    match run_withdraw(&state, request).await {
        Ok((response, action)) => {
            info!(
                action,
                tx_hash = response.transaction.as_deref().unwrap_or_default(),
                user = response.user.as_deref().unwrap_or_default(),
                asset = response.asset.as_deref().unwrap_or_default(),
                network = response.network.as_deref().unwrap_or_default(),
                "gasless withdrawal submitted"
            );
            Json(response)
        }
        Err(err) => {
            warn!(reason = %err, code = %err.code(), "gasless withdrawal failed");
            Json(WithdrawResponse::failure(&err))
        }
    }
}

async fn run_withdraw(
    state: &SharedState,
    request: WithdrawRequest,
) -> Result<(WithdrawResponse, &'static str), WithdrawError> {
    state.withdraw_guard().check_global()?;
    let network = request.network.clone();
    let intent: WithdrawIntent = request.parse()?;
    let relayer = state
        .relayer_for_asset(network.as_deref(), intent.asset())
        .await?;

    let tx_hash = withdraw::submit(relayer, state.withdraw_guard(), &intent, now_secs()).await?;
    Ok((
        WithdrawResponse::success(tx_hash, relayer.network(), &intent),
        intent.action(),
    ))
}

/// Preflight for [`claim_handler`]: every check, no broadcast.
async fn claim_verify_handler(
    State(state): State<SharedState>,
    Json(request): Json<ClaimRequest>,
) -> impl IntoResponse {
    match run_claim_verify(&state, request).await {
        Ok(()) => Json(VerifyResponse::valid(None)),
        Err(err) => {
            warn!(reason = %err, code = %err.code(), "claim verification failed");
            Json(VerifyResponse::invalid(&err))
        }
    }
}

async fn run_claim_verify(state: &SharedState, request: ClaimRequest) -> Result<(), ClaimError> {
    state.claim_guard().check_global()?;
    let (relayer, terms) = resolve_claim(state, &request).await?;
    clearing::verify(relayer, state.claim_guard().limits(), &terms).await
}

/// Submits a net-credit claim on the creditor's behalf, with the relayer paying gas.
///
/// The payout goes to `creditor` for the amount the committed Merkle leaf fixes — this service
/// cannot alter either, which is why the request carries no signature.
async fn claim_handler(
    State(state): State<SharedState>,
    Json(request): Json<ClaimRequest>,
) -> impl IntoResponse {
    match run_claim(&state, request).await {
        Ok(response) => {
            if let Some(tx_hash) = response.transaction.as_deref() {
                log_claim_submitted(
                    tx_hash,
                    response.creditor.as_deref().unwrap_or_default(),
                    response.cycle_id.as_deref().unwrap_or_default(),
                    response.amount.as_deref().unwrap_or_default(),
                    response.network.as_deref().unwrap_or_default(),
                );
            }
            Json(response)
        }
        Err(err) => {
            warn!(reason = %err, code = %err.code(), "sponsored net-credit claim failed");
            Json(ClaimResponse::failure(&err))
        }
    }
}

async fn run_claim(
    state: &SharedState,
    request: ClaimRequest,
) -> Result<ClaimResponse, ClaimError> {
    state.claim_guard().check_global()?;
    if request.cycle_id.is_none() {
        return claim_open_credits(state, &request).await;
    }
    let (relayer, terms) = resolve_claim(state, &request).await?;
    let tx_hash = clearing::submit(
        relayer,
        state.claim_guard(),
        &terms,
        &mut RequestCharge::default(),
    )
    .await?;
    Ok(ClaimResponse::success(tx_hash, relayer.network(), &terms))
}

const MAX_CYCLES_PER_CLAIM: usize = 20;

async fn claim_open_credits(
    state: &SharedState,
    request: &ClaimRequest,
) -> Result<ClaimResponse, ClaimError> {
    let creditor = clearing::parse_creditor(&request.creditor)?;
    let relayers = state.relayers_for(request.network.as_deref())?;
    let (relayer, credits) = first_accepted(
        &relayers,
        |relayer: &Relayer| {
            Box::pin(async move {
                clearing_actions(state, relayer.network())?
                    .open_credits(creditor)
                    .await
            })
        },
        |outcome| matches!(outcome, Ok(credits) if !credits.is_empty()),
    )
    .await
    .ok_or(NoRelayer::NotConfigured)?;
    let credits = credits?;
    let actions = clearing_actions(state, relayer.network())?;

    let mut claims = Vec::new();
    let mut charge = RequestCharge::default();
    for credit in credits.iter().take(MAX_CYCLES_PER_CLAIM) {
        match claim_open_credit(state, relayer, actions, credit, creditor, &mut charge).await {
            Ok(claimed) => claims.push(claimed),
            Err(err) => {
                if err.blocked().is_some() {
                    debug!(
                        outcome = err.outcome().0,
                        cycle_id = %credit.cycle_id_text,
                        "open credit not claimed"
                    );
                } else {
                    warn!(
                        reason = %err,
                        code = %err.code(),
                        cycle_id = %credit.cycle_id_text,
                        "claim of an open credit failed"
                    );
                }
                claims.push(CycleClaim::failed(credit, &err));
                if err.ends_sweep() {
                    break;
                }
            }
        }
    }
    Ok(ClaimResponse::swept(relayer.network(), creditor, claims))
}

async fn claim_open_credit(
    state: &SharedState,
    relayer: &Relayer,
    actions: &ClearingActions,
    credit: &OpenCredit,
    creditor: Address,
    charge: &mut RequestCharge,
) -> Result<CycleClaim, ClaimError> {
    let cycle_id = clearing::parse_cycle_id(&credit.cycle_id_text)?;
    let terms = actions.claim_terms(cycle_id, creditor).await?;
    let tx_hash = clearing::submit(relayer, state.claim_guard(), &terms, charge).await?;
    log_claim_submitted(
        &format!("{tx_hash:#x}"),
        &format!("{creditor:#x}"),
        &format!("{:#x}", terms.cycle_id),
        &terms.amount.to_string(),
        relayer.network(),
    );
    Ok(CycleClaim::claimed(credit, tx_hash, &terms))
}

fn log_claim_submitted(tx_hash: &str, creditor: &str, cycle_id: &str, amount: &str, network: &str) {
    info!(
        tx_hash,
        creditor, cycle_id, amount, network, "sponsored net-credit claim submitted"
    );
}

/// Preflight for [`pay_handler`]. Runs every check without broadcasting, so a debtor can find out
/// an authorization is unusable before anyone spends gas on it.
async fn pay_verify_handler(
    State(state): State<SharedState>,
    Json(request): Json<PayRequest>,
) -> impl IntoResponse {
    match run_pay_verify(&state, request).await {
        Ok(()) => Json(VerifyResponse::valid(None)),
        Err(err) => {
            warn!(reason = %err, code = %err.code(), "payment verification failed");
            Json(VerifyResponse::invalid(&err))
        }
    }
}

async fn run_pay_verify(state: &SharedState, request: PayRequest) -> Result<(), PayError> {
    state.pay_guard().check_global()?;
    let (relayer, terms, authorization) = resolve_pay(state, request).await?;
    clearing::verify_pay(
        relayer,
        state.pay_guard().limits(),
        &terms,
        &authorization,
        now_secs(),
    )
    .await
}

/// Submits a net-debit payment on the debtor's behalf, with the relayer paying gas.
///
/// The funds come from the debtor's own EIP-3009 signature — bound to the ClearingHouse, the
/// committed amount, and the cycle — so this service can decide only whether to submit, never what
/// is paid.
async fn pay_handler(
    State(state): State<SharedState>,
    Json(request): Json<PayRequest>,
) -> impl IntoResponse {
    match run_pay(&state, request).await {
        Ok(response) => {
            info!(
                tx_hash = response.transaction.as_deref().unwrap_or_default(),
                debtor = response.debtor.as_deref().unwrap_or_default(),
                cycle_id = response.cycle_id.as_deref().unwrap_or_default(),
                amount = response.amount.as_deref().unwrap_or_default(),
                network = response.network.as_deref().unwrap_or_default(),
                "sponsored net-debit payment submitted"
            );
            Json(response)
        }
        Err(err) => {
            warn!(reason = %err, code = %err.code(), "sponsored net-debit payment failed");
            Json(PayResponse::failure(&err))
        }
    }
}

async fn run_pay(state: &SharedState, request: PayRequest) -> Result<PayResponse, PayError> {
    state.pay_guard().check_global()?;
    let (relayer, terms, authorization) = resolve_pay(state, request).await?;
    let tx_hash = clearing::submit_pay(
        relayer,
        state.pay_guard(),
        &terms,
        &authorization,
        now_secs(),
    )
    .await?;
    Ok(PayResponse::success(tx_hash, relayer.network(), &terms))
}

/// Validates the request's identifiers and authorization shape, then resolves the debit's terms
/// from the network's core. The debtor is the authorization's `from` — core then proves (or
/// refuses) a leaf for exactly that address, so a stranger's signature simply resolves no terms.
async fn resolve_pay(
    state: &SharedState,
    request: PayRequest,
) -> Result<(&Relayer, PayTerms, clearing::PayAuthorization), PayError> {
    let authorization = clearing::PayAuthorization::parse(
        request.asset_transfer_method.as_deref(),
        request.authorization,
        request.permit2_authorization,
        request.eip2612_permit.map(|p| p.parse()).transpose()?,
    )?;
    let cycle_id = clearing::parse_pay_cycle_id(&request.cycle_id)?;
    let debtor = authorization.from();
    let relayers = state.relayers_for(request.network.as_deref())?;
    let (relayer, terms) = first_accepted(
        &relayers,
        |relayer: &Relayer| {
            Box::pin(async move {
                state
                    .clearing_actions_for(relayer.network())
                    .ok_or_else(|| {
                        PayError::ActionUnavailable(format!(
                            "no core endpoint configured for network {}",
                            relayer.network()
                        ))
                    })?
                    .pay_terms(cycle_id, debtor)
                    .await
            })
        },
        Result::is_ok,
    )
    .await
    .ok_or(NoRelayer::NotConfigured)?;
    Ok((relayer, terms?, authorization))
}

/// Validates the request's identifiers, then resolves the claim's terms from the network's core.
async fn resolve_claim<'a>(
    state: &'a SharedState,
    request: &ClaimRequest,
) -> Result<(&'a Relayer, ClaimTerms), ClaimError> {
    let creditor = clearing::parse_creditor(&request.creditor)?;
    let cycle_id = request.cycle_id.as_deref().ok_or_else(|| {
        ClaimError::InvalidRequest("`cycleId` is required to verify a claim".into())
    })?;
    let cycle_id = clearing::parse_cycle_id(cycle_id)?;
    let relayers = state.relayers_for(request.network.as_deref())?;
    let (relayer, terms) = first_accepted(
        &relayers,
        |relayer: &Relayer| {
            Box::pin(async move {
                clearing_actions(state, relayer.network())?
                    .claim_terms(cycle_id, creditor)
                    .await
            })
        },
        Result::is_ok,
    )
    .await
    .ok_or(NoRelayer::NotConfigured)?;
    Ok((relayer, terms?))
}

type Attempt<'a, T, E> = Pin<Box<dyn Future<Output = Result<T, E>> + Send + 'a>>;

pub(super) async fn first_accepted<'a, C: Copy, T, E>(
    candidates: &[C],
    attempt: impl Fn(C) -> Attempt<'a, T, E>,
    accept: impl Fn(&Result<T, E>) -> bool,
) -> Option<(C, Result<T, E>)> {
    let mut fallback: Option<(C, Result<T, E>)> = None;
    for candidate in candidates {
        let outcome = attempt(*candidate).await;
        if accept(&outcome) {
            return Some((*candidate, outcome));
        }
        // Keep the first answer, but let a later success replace an earlier failure: one
        // network's core being down should not hide another's "nothing to do".
        if fallback
            .as_ref()
            .is_none_or(|(_, kept)| kept.is_err() && outcome.is_ok())
        {
            fallback = Some((*candidate, outcome));
        }
    }
    fallback
}

fn clearing_actions<'a>(
    state: &'a SharedState,
    network: &str,
) -> Result<&'a ClearingActions, ClaimError> {
    state
        .clearing_actions_for(network)
        .map(|actions| actions.as_ref())
        .ok_or_else(|| {
            ClaimError::ActionUnavailable(format!(
                "no core endpoint configured for network {network}"
            ))
        })
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

async fn supported_handler(State(state): State<SharedState>) -> impl IntoResponse {
    let kinds = state.supported().await;
    Json(SupportedResponse::new(kinds))
}

async fn home_handler() -> impl IntoResponse {
    Json(HomeResponse {
        message: "Welcome to the 4mica credit facilitator. Use /supported to discover payment schemes, /verify to validate a PAYMENT-SIGNATURE (or legacy X-PAYMENT) payload, and /settle to issue guarantees or forward debit settlements.",
        health: "/health",
        docs: "See README.md for a full flow walkthrough.",
    })
}

async fn health_handler(State(state): State<SharedState>) -> impl IntoResponse {
    Json(state.health().await)
}

async fn verify_handler(
    State(state): State<SharedState>,
    Json(request): Json<VerifyRequest>,
) -> impl IntoResponse {
    let verified = match request
        .resolved_x402_version()
        .and_then(|version| state.validate_version(version).map(|()| version))
    {
        Ok(version) => state.verify(&request, version).await,
        Err(err) => Err(err),
    };

    match verified {
        Ok(response) => Json(response),
        Err(err) => {
            let failure = err.failure(ErrorCode::UnexpectedVerifyError);
            warn!(reason = %err, code = %failure.reason, "payment verification failed");
            Json(VerifyResponse::invalid(failure))
        }
    }
}

async fn settle_handler(
    State(state): State<SharedState>,
    Json(request): Json<SettleRequest>,
) -> impl IntoResponse {
    let settled = match request
        .resolved_x402_version()
        .and_then(|version| state.validate_version(version).map(|()| version))
    {
        Ok(version) => state.settle(&request, version).await,
        Err(err) => Err(err),
    };

    match settled {
        Ok(response) => {
            if !response.transaction.is_empty() {
                info!(
                    tx_hash = response.transaction,
                    "settlement forwarded to on-chain handler"
                );
            } else if response
                .extra
                .as_ref()
                .is_some_and(|extra| extra.receipt.is_some())
            {
                info!("settlement completed with 4mica guarantee");
            } else {
                info!("settlement acknowledged (deferred)");
            }
            Json(response)
        }
        Err(err) => {
            let failure = err.failure(ErrorCode::UnexpectedSettleError);
            warn!(reason = %err, code = %failure.reason, "settlement failed");
            Json(SettleResponse::failed(
                failure,
                &request.payment_requirements.network,
            ))
        }
    }
}

#[derive(Serialize)]
struct HomeResponse<'a> {
    message: &'a str,
    health: &'a str,
    docs: &'a str,
}
