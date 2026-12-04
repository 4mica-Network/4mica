use std::str::FromStr;
use std::sync::{Arc, PoisonError, RwLock};

use alloy::primitives::{B256, Bytes};
use alloy::sol_types::Eip712Domain;
use axum::extract::FromRef;
use rpc::{Guarantee, PaymentRequest, PaymentRequestPayload, ValidationRequirement};
use sdk_4mica::{Address, U256};
use serde_json::Map;
use thiserror::Error;

use crate::clearing::ClearingActions;
use crate::error_code::{ErrorCode, Failure};
use crate::limits::SponsorGuard;
use crate::relayer::{NoRelayer, Relayer};
use crate::server::model::{
    HealthResponse, PaymentRequirements, RelayerHealth, SettleRequest, SettleResponse,
    SupportedKind, VerifyRequest, VerifyResponse, X402PaymentPayload,
};
use crate::tokens::{Acceptance, AcceptedTokens, choose};
use crate::verifier::{ReceiptValidator, verify_payer_signature};
use crate::{
    exact::ExactService,
    issuer::{GuaranteeIssuer, IssueError},
};

/// x402 protocol versions this facilitator speaks.
///
/// Deliberately independent of the payment payload version: x402 v1 and v2 differ only in the
/// envelope and requirements shape, and both carry the same signed payment request underneath.
///
/// Must stay in step with the `X402Version<N>` envelopes in [`crate::server::model`], which are
/// what actually constrain deserialization: a payload outside this set is rejected before any
/// handler sees it, so the checks below are a defensive backstop rather than the real gate.
pub const SUPPORTED_X402_VERSIONS: [u8; 2] = [1, 2];

pub(super) type SharedState = Arc<AppState>;

#[derive(Clone)]
pub(crate) struct LiveState(Arc<RwLock<SharedState>>);

impl LiveState {
    pub fn new(state: AppState) -> Self {
        Self(Arc::new(RwLock::new(Arc::new(state))))
    }

    #[cfg(test)]
    pub fn from_shared(state: SharedState) -> Self {
        Self(Arc::new(RwLock::new(state)))
    }

    pub fn current(&self) -> SharedState {
        self.0
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn replace(&self, state: AppState) {
        *self.0.write().unwrap_or_else(PoisonError::into_inner) = Arc::new(state);
    }
}

impl FromRef<LiveState> for SharedState {
    fn from_ref(live: &LiveState) -> Self {
        live.current()
    }
}

pub(crate) struct AppState {
    four_mica: Vec<FourMicaHandler>,
    exact: Option<Arc<dyn ExactService>>,
    /// Networks that opted into gas sponsorship. Empty means `/deposit` is unavailable, which is a
    /// valid deployment — the facilitator still serves `/verify` and `/settle`.
    relayers: Vec<Relayer>,
    /// Per-network resolvers for clearing-cycle terms, keyed by CAIP-2 network id. Every network
    /// gets one — resolving terms only needs core, not a relayer.
    clearing: Vec<(String, Arc<ClearingActions>)>,
    accepted_tokens: Vec<(String, Arc<AcceptedTokens>)>,
    unavailable: Vec<String>,
    /// Networks that configure a relayer but have none connected right now: they did not load, or
    /// their relayer could not reach its chain. Sponsorship there is down, not absent.
    relayers_down: Vec<String>,
    /// Throttling shared across networks: the relayer's gas budget and this process's capacity are
    /// global resources, so limiting per-network would let N networks multiply the exposure.
    guards: SponsorGuards,
}

/// One guard per sponsored action, so a burst of deposits cannot exhaust what a withdrawal needs.
#[derive(Clone)]
pub struct SponsorGuards {
    pub deposit: Arc<SponsorGuard>,
    pub withdraw: Arc<SponsorGuard>,
    pub claim: Arc<SponsorGuard>,
    pub pay: Arc<SponsorGuard>,
}

impl AppState {
    pub fn new(
        four_mica: Vec<FourMicaHandler>,
        exact: Option<Arc<dyn ExactService>>,
        relayers: Vec<Relayer>,
        clearing: Vec<(String, Arc<ClearingActions>)>,
        guards: SponsorGuards,
    ) -> Self {
        Self {
            four_mica,
            exact,
            relayers,
            clearing,
            accepted_tokens: Vec::new(),
            unavailable: Vec::new(),
            relayers_down: Vec::new(),
            guards,
        }
    }

    pub fn with_unavailable_networks(mut self, unavailable: Vec<String>) -> Self {
        self.unavailable = unavailable;
        self
    }

    pub fn with_relayers_down(mut self, relayers_down: Vec<String>) -> Self {
        self.relayers_down = relayers_down;
        self
    }

    pub fn with_accepted_tokens(mut self, accepted: Vec<(String, Arc<AcceptedTokens>)>) -> Self {
        self.accepted_tokens = accepted;
        self
    }

    pub fn deposit_guard(&self) -> &Arc<SponsorGuard> {
        &self.guards.deposit
    }

    pub fn withdraw_guard(&self) -> &Arc<SponsorGuard> {
        &self.guards.withdraw
    }

    pub fn claim_guard(&self) -> &Arc<SponsorGuard> {
        &self.guards.claim
    }

    pub fn pay_guard(&self) -> &Arc<SponsorGuard> {
        &self.guards.pay
    }

    pub fn clearing_actions_for(&self, network: &str) -> Option<&Arc<ClearingActions>> {
        self.clearing
            .iter()
            .find(|(id, _)| id == network)
            .map(|(_, actions)| actions)
    }

    /// Health plus the operational signals worth paging on.
    ///
    /// Balances come from the relayer's TTL cache, so polling this endpoint cannot amplify into
    /// RPC load.
    pub async fn health(&self) -> HealthResponse {
        let floor = self.guards.deposit.limits().min_relayer_balance_wei;
        let mut relayers = Vec::with_capacity(self.relayers.len());
        let mut degraded = !self.unavailable.is_empty();

        for relayer in &self.relayers {
            let balance = match relayer.cached_balance().await {
                Ok(balance) => {
                    tracing::debug!(network = relayer.network(), balance_wei = %balance, "relayer balance");
                    Some(balance)
                }
                Err(err) => {
                    tracing::warn!(
                        network = relayer.network(),
                        error = ?err,
                        "failed to read relayer balance; reporting degraded"
                    );
                    None
                }
            };
            // An unreadable balance is a degraded state too: we cannot tell whether the relayer can
            // pay, and reporting "ok" would be a lie.
            let below_floor = match balance {
                Some(balance) => !floor.is_zero() && balance <= floor,
                None => true,
            };
            degraded |= below_floor;
            relayers.push(RelayerHealth {
                network: relayer.network().to_string(),
                below_floor,
            });
        }
        // A loaded network whose relayer did not connect; unloaded ones are already reported in
        // `unavailable_networks`.
        for network in &self.relayers_down {
            if !self.unavailable.contains(network) {
                degraded = true;
                relayers.push(RelayerHealth {
                    network: network.clone(),
                    below_floor: true,
                });
            }
        }

        HealthResponse {
            status: if degraded { "degraded" } else { "ok" },
            relayers,
            unavailable_networks: self.unavailable.clone(),
        }
    }

    /// Resolves the relayer for `network`, defaulting to the first configured one when the caller
    /// omits it — the single-network case, which is most deployments.
    pub fn relayer_for(&self, network: Option<&str>) -> Result<&Relayer, NoRelayer> {
        match network {
            Some(network) => self
                .relayers
                .iter()
                .find(|relayer| relayer.network() == network)
                .ok_or_else(|| {
                    if self.relayers_down.iter().any(|down| down == network) {
                        NoRelayer::Unavailable(network.to_string())
                    } else {
                        NoRelayer::Network(network.to_string())
                    }
                }),
            None => self.relayers.first().ok_or_else(|| self.no_relayer()),
        }
    }

    /// Why no relayer serves a request that named no network.
    fn no_relayer(&self) -> NoRelayer {
        match self.relayers_down.first() {
            Some(network) => NoRelayer::Unavailable(network.clone()),
            None => NoRelayer::NotConfigured,
        }
    }

    /// The relayer for an action on `asset`: the named network's, or else the first network whose
    /// core accepts the asset. Stops at that network, so a core that is not answering further down
    /// the list costs nothing.
    pub async fn route_asset(
        &self,
        network: Option<&str>,
        asset: Address,
    ) -> Result<(&Relayer, Acceptance), NoRelayer> {
        let candidates = self.relayers_for(network)?;
        let mut accepted = Vec::with_capacity(candidates.len());
        for relayer in &candidates {
            let accepts = self.accepts(relayer.network(), asset).await;
            if accepts == Some(true) {
                return Ok((relayer, Acceptance::Accepted));
            }
            accepted.push(accepts);
        }
        let (index, acceptance) = choose(&accepted);
        Ok((candidates[index], acceptance))
    }

    /// Like [`Self::route_asset`], for a caller that does not refuse unaccepted assets: with only
    /// one candidate there is nothing to choose, so core's token list is not read.
    pub async fn relayer_for_asset(
        &self,
        network: Option<&str>,
        asset: Address,
    ) -> Result<&Relayer, NoRelayer> {
        if let [only] = self.relayers_for(network)?[..] {
            return Ok(only);
        }
        Ok(self.route_asset(network, asset).await?.0)
    }

    pub fn relayers_for(&self, network: Option<&str>) -> Result<Vec<&Relayer>, NoRelayer> {
        match network {
            Some(_) => Ok(vec![self.relayer_for(network)?]),
            None if self.relayers.is_empty() => Err(self.no_relayer()),
            None => Ok(self.relayers.iter().collect()),
        }
    }

    pub fn relayer_networks(&self) -> Vec<&str> {
        self.relayers.iter().map(Relayer::network).collect()
    }

    async fn accepts(&self, network: &str, asset: Address) -> Option<bool> {
        let (_, tokens) = self.accepted_tokens.iter().find(|(id, _)| id == network)?;
        tokens.contains(asset).await
    }

    pub fn network(&self) -> &str {
        self.four_mica
            .first()
            .map(|handler| handler.network())
            .unwrap_or("unknown")
    }

    pub fn validate_version(&self, version: u8) -> Result<(), ValidationError> {
        let four_mica_supports = self
            .four_mica
            .iter()
            .any(|handler| handler.supports_version(version));
        if !four_mica_supports && self.exact.is_none() {
            return Err(ValidationError::UnsupportedVersion(version));
        }
        Ok(())
    }

    fn handler_for(&self, scheme: &str, network: &str) -> Option<&FourMicaHandler> {
        self.four_mica
            .iter()
            .find(|handler| handler.matches(scheme, network))
    }

    pub async fn supported(&self) -> Vec<SupportedKind> {
        let mut kinds = Vec::new();
        for handler in &self.four_mica {
            kinds.extend(handler.supported_kinds());
        }
        if let Some(exact) = &self.exact {
            match exact.supported().await {
                Ok(list) => kinds.extend(list),
                Err(err) => tracing::warn!(reason = %err, "failed to fetch exact supported kinds"),
            }
        }
        kinds
    }

    pub async fn verify(
        &self,
        request: &VerifyRequest,
        x402_version: u8,
    ) -> Result<VerifyResponse, ValidationError> {
        let scheme = &request.payment_requirements.scheme;
        let network = &request.payment_requirements.network;

        if let Some(handler) = self.handler_for(scheme, network) {
            return handler.verify(request, x402_version).await;
        }

        if let Some(exact) = &self.exact {
            match exact.supported().await {
                Ok(kinds) => {
                    let matches_scheme = kinds.iter().any(|kind| &kind.scheme == scheme);
                    if kinds
                        .iter()
                        .any(|kind| &kind.scheme == scheme && &kind.network == network)
                    {
                        return exact.verify(request).await;
                    }
                    if matches_scheme {
                        return Err(ValidationError::UnsupportedNetwork(network.clone()));
                    }
                }
                Err(err) => tracing::warn!(reason = %err, "failed to fetch exact supported kinds"),
            }
        }

        if self
            .four_mica
            .iter()
            .any(|handler| &handler.scheme == scheme)
        {
            return Err(ValidationError::UnsupportedNetwork(network.clone()));
        }

        Err(ValidationError::UnsupportedScheme(scheme.clone()))
    }

    pub async fn settle(
        &self,
        request: &SettleRequest,
        x402_version: u8,
    ) -> Result<SettleResponse, ValidationError> {
        let scheme = &request.payment_requirements.scheme;
        let network = &request.payment_requirements.network;

        if let Some(handler) = self.handler_for(scheme, network) {
            return handler.settle(request, x402_version).await;
        }

        if let Some(exact) = &self.exact {
            match exact.supported().await {
                Ok(kinds) => {
                    let matches_scheme = kinds.iter().any(|kind| &kind.scheme == scheme);
                    if kinds
                        .iter()
                        .any(|kind| &kind.scheme == scheme && &kind.network == network)
                    {
                        return exact.settle(request).await;
                    }
                    if matches_scheme {
                        return Err(ValidationError::UnsupportedNetwork(network.clone()));
                    }
                }
                Err(err) => tracing::warn!(reason = %err, "failed to fetch exact supported kinds"),
            }
        }

        if self
            .four_mica
            .iter()
            .any(|handler| &handler.scheme == scheme)
        {
            return Err(ValidationError::UnsupportedNetwork(network.clone()));
        }

        Err(ValidationError::UnsupportedScheme(scheme.clone()))
    }
}

#[derive(Clone)]
pub(crate) struct FourMicaHandler {
    scheme: String,
    network: String,
    verifier: Arc<dyn ReceiptValidator>,
    issuer: Arc<dyn GuaranteeIssuer>,
    /// The ClearingHouse domain payers sign payment requests under, taken from core's public
    /// params so `/verify` checks exactly what core checks at `/settle`.
    payment_domain: Eip712Domain,
    /// Validator identities core whitelisted. A signed validation requirement naming anything else
    /// is rejected before we ask core to issue, since core would reject it anyway.
    validators: Vec<String>,
}

impl FourMicaHandler {
    pub(crate) fn new(
        scheme: String,
        network: String,
        verifier: Arc<dyn ReceiptValidator>,
        issuer: Arc<dyn GuaranteeIssuer>,
        payment_domain: Eip712Domain,
        validators: Vec<String>,
    ) -> Self {
        Self {
            scheme,
            network,
            verifier,
            issuer,
            payment_domain,
            validators,
        }
    }

    pub(crate) fn network(&self) -> &str {
        &self.network
    }

    fn matches(&self, scheme: &str, network: &str) -> bool {
        self.scheme == scheme && self.network == network
    }

    fn supports_version(&self, version: u8) -> bool {
        SUPPORTED_X402_VERSIONS.contains(&version)
    }

    fn supported_kinds(&self) -> Vec<SupportedKind> {
        SUPPORTED_X402_VERSIONS
            .iter()
            .copied()
            .map(|version| SupportedKind {
                scheme: self.scheme.clone(),
                network: self.network.clone(),
                x402_version: Some(version),
                extra: None,
            })
            .collect()
    }

    fn ensure_version_supported(&self, version: u8) -> Result<(), ValidationError> {
        if self.supports_version(version) {
            Ok(())
        } else {
            Err(ValidationError::UnsupportedVersion(version))
        }
    }

    async fn verify(
        &self,
        request: &VerifyRequest,
        x402_version: u8,
    ) -> Result<VerifyResponse, ValidationError> {
        self.ensure_version_supported(x402_version)?;
        let payload = self.decode_payment_payload(
            request.payment_payload.clone(),
            &request.payment_requirements,
        )?;
        self.validate_payment_payload(&payload, &request.payment_requirements, x402_version)?;

        Ok(VerifyResponse::valid(Some(
            payload.payload.user_address().to_string(),
        )))
    }

    async fn settle(
        &self,
        request: &SettleRequest,
        x402_version: u8,
    ) -> Result<SettleResponse, ValidationError> {
        self.ensure_version_supported(x402_version)?;
        let payload = self.decode_payment_payload(
            request.payment_payload.clone(),
            &request.payment_requirements,
        )?;
        self.validate_payment_payload(&payload, &request.payment_requirements, x402_version)?;

        let receipt = self
            .issuer
            .issue(payload.clone())
            .await
            .map_err(ValidationError::IssueGuarantee)?;

        let issued = self
            .verifier
            .verify_receipt(&receipt)
            .map_err(ValidationError::InvalidReceipt)?;
        ensure_receipt_matches_request(&payload.payload, &issued)?;

        tracing::info!(
            cycle_id = %payload.payload.cycle_id(),
            req_id = format!("{:#x}", payload.payload.req_id()),
            amount = format!("{:#x}", payload.payload.amount()),
            "4mica guarantee issued during settlement"
        );

        Ok(SettleResponse::issued(
            &self.network,
            payload.payload.user_address(),
            receipt,
        ))
    }

    fn decode_payment_payload(
        &self,
        payload: X402PaymentPayload,
        reqs: &PaymentRequirements,
    ) -> Result<PaymentRequest, ValidationError> {
        match payload {
            X402PaymentPayload::V1(envelope) => {
                if envelope.scheme != self.scheme {
                    return Err(ValidationError::UnsupportedScheme(envelope.scheme));
                }
                if reqs.scheme != self.scheme {
                    return Err(ValidationError::UnsupportedScheme(reqs.scheme.clone()));
                }
                if envelope.network != self.network {
                    return Err(ValidationError::UnsupportedNetwork(envelope.network));
                }
                if reqs.network != self.network {
                    return Err(ValidationError::UnsupportedNetwork(reqs.network.clone()));
                }

                let signature = envelope.payload.signature.trim();
                if signature.is_empty() {
                    return Err(ValidationError::InvalidHeader(
                        "signature cannot be empty".into(),
                    ));
                }

                Ok(envelope.payload)
            }
            X402PaymentPayload::V2(envelope) => {
                if envelope.accepted.scheme != self.scheme {
                    return Err(ValidationError::UnsupportedScheme(envelope.accepted.scheme));
                }
                if reqs.scheme != self.scheme {
                    return Err(ValidationError::UnsupportedScheme(reqs.scheme.clone()));
                }
                if envelope.accepted.network != self.network {
                    return Err(ValidationError::UnsupportedNetwork(
                        envelope.accepted.network,
                    ));
                }
                if reqs.network != self.network {
                    return Err(ValidationError::UnsupportedNetwork(reqs.network.clone()));
                }
                if envelope.payload.signature.trim().is_empty() {
                    return Err(ValidationError::InvalidHeader(
                        "signature cannot be empty".into(),
                    ));
                }

                Ok(envelope.payload)
            }
        }
    }

    fn validate_payment_payload(
        &self,
        request: &PaymentRequest,
        reqs: &PaymentRequirements,
        version: u8,
    ) -> Result<(), ValidationError> {
        let payload = &request.payload;
        tracing::debug!(
            req_id = format!("{:#x}", payload.req_id()),
            amount = format!("{:#x}", payload.amount()),
            validated = payload.validation().is_some(),
            "Decoded 4mica payment"
        );
        self.ensure_payment_matches_requirements(payload, reqs, version)?;
        self.ensure_validation_matches_requirements(payload.validation(), reqs)?;
        // Without this, `/verify` would vouch for any payer named in the payload, and the forgery
        // would only surface at `/settle`, after the seller served the resource.
        verify_payer_signature(request, &self.payment_domain)
            .map_err(ValidationError::InvalidPayment)?;
        Ok(())
    }

    /// Cross-checks the signed validation requirement against the one the resource server
    /// advertised in `extra.validation`.
    ///
    /// Presence must agree in both directions. A payer who signs a validation the server never
    /// asked for would hand it a guarantee that is not payable until some validator approves it;
    /// a payer who omits one the server did ask for would get an immediately-payable guarantee the
    /// server did not agree to.
    fn ensure_validation_matches_requirements(
        &self,
        signed: Option<&ValidationRequirement>,
        reqs: &PaymentRequirements,
    ) -> Result<(), ValidationError> {
        let required = requirements_validation(reqs)?;

        let (signed, required) = match (signed, required) {
            (None, None) => return Ok(()),
            (Some(signed), None) => {
                return Err(ValidationError::Mismatch(
                    ErrorCode::ValidationMismatch,
                    format!(
                        "payment is gated on validator {} but the requirements ask for no validation",
                        signed.validator
                    ),
                ));
            }
            (None, Some(required)) => {
                return Err(ValidationError::Mismatch(
                    ErrorCode::ValidationMismatch,
                    format!(
                        "requirements ask for validation by {} but the payment carries none",
                        required.validator
                    ),
                ));
            }
            (Some(signed), Some(required)) => (signed, required),
        };

        if signed.validator != required.validator {
            return Err(ValidationError::Mismatch(
                ErrorCode::ValidationMismatch,
                format!(
                    "payment validator '{}' does not match requirement '{}'",
                    signed.validator, required.validator
                ),
            ));
        }
        if signed.subject != required.subject {
            return Err(ValidationError::Mismatch(
                ErrorCode::ValidationMismatch,
                format!(
                    "payment validation subject {} does not match requirement {}",
                    signed.subject, required.subject
                ),
            ));
        }
        if signed.deadline != required.deadline {
            return Err(ValidationError::Mismatch(
                ErrorCode::ValidationMismatch,
                format!(
                    "payment validation deadline {:?} does not match requirement {:?}",
                    signed.deadline, required.deadline
                ),
            ));
        }
        if signed.params != required.params {
            return Err(ValidationError::Mismatch(
                ErrorCode::ValidationMismatch,
                "payment validation params do not match requirement".into(),
            ));
        }

        if !self.validators.iter().any(|v| v == &signed.validator) {
            return Err(ValidationError::Mismatch(
                ErrorCode::ValidatorNotAllowed,
                format!(
                    "validator '{}' is not whitelisted by core",
                    signed.validator
                ),
            ));
        }

        // Core refuses a deadline that is not in the future. It also refuses one closer than its
        // minimum validation window, but does not publish that window, so that check is core's
        // alone and surfaces from `/settle` as `invalid_payload`.
        if let Some(deadline) = required.deadline
            && deadline <= unix_now()
        {
            return Err(ValidationError::InvalidRequirements(format!(
                "extra.validation.deadline {deadline} has passed; the resource server must ask \
                 for a later one"
            )));
        }

        Ok(())
    }

    fn ensure_payment_matches_requirements(
        &self,
        payload: &PaymentRequestPayload,
        reqs: &PaymentRequirements,
        version: u8,
    ) -> Result<(), ValidationError> {
        let required_pay_to = parse_address(
            &reqs.pay_to,
            "payTo address",
            ValidationError::InvalidRequirements,
        )?;
        let recipient = parse_address(
            payload.recipient_address(),
            "recipient address in payment",
            ValidationError::InvalidPayment,
        )?;

        if recipient != required_pay_to {
            return Err(ValidationError::Mismatch(
                ErrorCode::RecipientMismatch,
                format!(
                    "payment recipient {} does not match payTo {}",
                    recipient, required_pay_to
                ),
            ));
        }

        let required_asset = parse_address(
            &reqs.asset,
            "asset address",
            ValidationError::InvalidRequirements,
        )?;
        let asset = parse_address(
            payload.asset_address(),
            "asset address in payment",
            ValidationError::InvalidPayment,
        )?;

        if asset != required_asset {
            return Err(ValidationError::Mismatch(
                ErrorCode::AssetMismatch,
                format!(
                    "payment asset {} does not match requirement {}",
                    asset, required_asset
                ),
            ));
        }

        let amount_required = required_amount(reqs, version)?;
        if payload.amount().is_zero() {
            return Err(ValidationError::InvalidPayment(
                "payment amount is zero".into(),
            ));
        }
        if payload.amount() != amount_required {
            let amount_label = if version == 2 {
                "amount"
            } else {
                "maxAmountRequired"
            };
            return Err(ValidationError::Mismatch(
                ErrorCode::AmountMismatch,
                format!(
                    "payment amount {} does not match {} {}",
                    payload.amount(),
                    amount_label,
                    amount_required
                ),
            ));
        }

        Ok(())
    }
}

/// Checks the receipt core signed is for exactly the payment the payer signed, so a seller is
/// never handed a valid receipt for some other guarantee.
fn ensure_receipt_matches_request(
    payload: &PaymentRequestPayload,
    issued: &Guarantee,
) -> Result<(), ValidationError> {
    let Guarantee::V1(issued) = issued;
    let requested_address = |raw: &str, field: &str| {
        parse_address(
            raw,
            &format!("{field} in payment"),
            ValidationError::InvalidPayment,
        )
    };

    let addresses = [
        (
            "payer",
            requested_address(payload.user_address(), "payer")?,
            issued.client,
        ),
        (
            "recipient",
            requested_address(payload.recipient_address(), "recipient")?,
            issued.recipient,
        ),
        (
            "asset",
            requested_address(payload.asset_address(), "asset")?,
            issued.asset,
        ),
    ];
    for (field, requested, issued) in addresses {
        if requested != issued {
            return Err(ValidationError::InvalidReceipt(format!(
                "receipt {field} {issued} differs from requested {requested}"
            )));
        }
    }

    let numbers = [
        ("req_id", payload.req_id(), issued.reqId),
        ("amount", payload.amount(), issued.amount),
        (
            "cycle id",
            U256::from_be_bytes(payload.cycle_id().0),
            issued.cycleId,
        ),
        (
            "timestamp",
            U256::from(payload.timestamp()),
            U256::from(issued.timestamp),
        ),
    ];
    for (field, requested, issued) in numbers {
        if requested != issued {
            return Err(ValidationError::InvalidReceipt(format!(
                "receipt {field} {issued:#x} differs from requested {requested:#x}"
            )));
        }
    }
    Ok(())
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

pub fn resolve_x402_version(
    payment_payload: &X402PaymentPayload,
    request_version: Option<u8>,
) -> Result<u8, ValidationError> {
    let payload_version = payment_payload.x402_version();

    if let Some(request_version) = request_version
        && request_version != payload_version
    {
        return Err(ValidationError::InvalidHeader(format!(
            "x402Version {} does not match paymentPayload x402Version {}",
            request_version, payload_version
        )));
    }

    Ok(payload_version)
}

/// Parses an address, tagging the failure with the field it came from and the variant that says
/// *whose* input was wrong — a bad `payTo` is the resource server's fault, a bad payment address
/// is the payer's. The underlying parse error is kept: "invalid
/// checksum" and "wrong length" are very different operator problems.
fn parse_address(
    value: &str,
    field: &str,
    kind: fn(String) -> ValidationError,
) -> Result<Address, ValidationError> {
    Address::from_str(value).map_err(|err| kind(format!("invalid {field}: {err}")))
}

fn parse_u256_field(value: &str, field: &str) -> Result<U256, String> {
    if value.is_empty() {
        return Err(format!("{field} cannot be empty"));
    }
    if let Some(rest) = value.strip_prefix("0x") {
        U256::from_str_radix(rest, 16).map_err(|err| format!("invalid hex {field}: {err}"))
    } else {
        U256::from_str_radix(value, 10).map_err(|err| format!("invalid decimal {field}: {err}"))
    }
}

fn required_amount(reqs: &PaymentRequirements, version: u8) -> Result<U256, ValidationError> {
    match version {
        1 => parse_u256_field(&reqs.max_amount_required, "maxAmountRequired")
            .map_err(ValidationError::InvalidRequirements),
        2 => {
            let amount = reqs.amount.as_deref().ok_or_else(|| {
                ValidationError::InvalidRequirements("amount is required for x402Version 2".into())
            })?;
            parse_u256_field(amount, "amount").map_err(ValidationError::InvalidRequirements)
        }
        _ => Err(ValidationError::UnsupportedVersion(version)),
    }
}

/// Reads the optional `extra.validation` object a resource server uses to gate a payment.
///
/// Absent `extra`, or an `extra` without `validation`, means an ungated payment — not an error.
/// A malformed `validation` object is an error, so a server typo cannot silently downgrade a
/// payment to ungated.
fn requirements_validation(
    reqs: &PaymentRequirements,
) -> Result<Option<ValidationRequirement>, ValidationError> {
    let Some(extra) = reqs.extra.as_ref().and_then(serde_json::Value::as_object) else {
        return Ok(None);
    };
    let Some(raw) = extra.get("validation") else {
        return Ok(None);
    };
    if raw.is_null() {
        return Ok(None);
    }

    let object = raw.as_object().ok_or_else(|| {
        ValidationError::InvalidRequirements("extra.validation must be an object".into())
    })?;

    let validator = required_str(object, "validator")?.to_string();
    let subject = B256::from_str(required_str(object, "subject")?).map_err(|err| {
        ValidationError::InvalidRequirements(format!(
            "extra.validation.subject must be a bytes32: {err}"
        ))
    })?;
    let deadline = match object.get("deadline") {
        None | Some(serde_json::Value::Null) => None,
        Some(value) => Some(value.as_u64().ok_or_else(|| {
            ValidationError::InvalidRequirements(
                "extra.validation.deadline must be a unix timestamp".into(),
            )
        })?),
    };
    let params = match object.get("params") {
        None | Some(serde_json::Value::Null) => Bytes::new(),
        Some(value) => {
            let raw = value.as_str().ok_or_else(|| {
                ValidationError::InvalidRequirements(
                    "extra.validation.params must be a hex string".into(),
                )
            })?;
            Bytes::from_str(raw).map_err(|err| {
                ValidationError::InvalidRequirements(format!(
                    "extra.validation.params must be a hex string: {err}"
                ))
            })?
        }
    };

    Ok(Some(ValidationRequirement {
        validator,
        subject,
        deadline,
        params,
    }))
}

fn required_str<'a>(
    object: &'a Map<String, serde_json::Value>,
    field: &str,
) -> Result<&'a str, ValidationError> {
    object
        .get(field)
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| {
            ValidationError::InvalidRequirements(format!("extra.validation.{field} is required"))
        })
}

#[derive(Debug, Error)]
pub enum ValidationError {
    #[error("{0}")]
    InvalidHeader(String),
    #[error("{0}")]
    InvalidRequirements(String),
    #[error("{0}")]
    InvalidPayment(String),
    /// Core's receipt does not verify or is not for this payment: our fault, not the payer's.
    #[error("{0}")]
    InvalidReceipt(String),
    #[error(transparent)]
    IssueGuarantee(IssueError),
    /// The payment disagrees with the requirements it was made for.
    #[error("{1}")]
    Mismatch(ErrorCode, String),
    #[error("unsupported scheme {0}")]
    UnsupportedScheme(String),
    #[error("unsupported network {0}")]
    UnsupportedNetwork(String),
    #[error("unsupported x402Version {0}")]
    UnsupportedVersion(u8),
    #[error("exact flow error: {0}")]
    Exact(String),

    #[error(transparent)]
    Other(anyhow::Error),
}

impl ValidationError {
    /// What the caller is told. `unexpected` is reported for failures that are not the request's
    /// fault: `unexpected_verify_error` or `unexpected_settle_error`.
    pub fn failure(&self, unexpected: ErrorCode) -> Failure {
        let reason = match self {
            Self::InvalidHeader(_) | Self::InvalidPayment(_) => ErrorCode::InvalidPayload,
            Self::InvalidRequirements(_) => ErrorCode::InvalidPaymentRequirements,
            Self::IssueGuarantee(err) => err.code(),
            Self::Mismatch(code, _) => *code,
            Self::UnsupportedScheme(_) => ErrorCode::UnsupportedScheme,
            Self::UnsupportedNetwork(_) => ErrorCode::InvalidNetwork,
            Self::UnsupportedVersion(_) => ErrorCode::InvalidX402Version,
            Self::InvalidReceipt(_) | Self::Exact(_) | Self::Other(_) => unexpected,
        };
        let (retryable, details) = match self {
            Self::IssueGuarantee(err) => (!err.refused, err.details.clone()),
            _ => (false, None),
        };
        // `Exact` and `Other` wrap whatever an upstream client or library said, which can name the
        // upstream's URL. The full text is logged by the handler; the caller gets the code.
        let message = match self {
            Self::Exact(_) => "the upstream facilitator could not process the request".into(),
            Self::Other(_) => "the request could not be processed".into(),
            _ => self.to_string(),
        };
        Failure {
            reason: reason.to_string(),
            message,
            retryable,
            details,
            transaction: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn payment_payload_v1() -> X402PaymentPayload {
        serde_json::from_value(json!({
            "x402Version": 1,
            "scheme": "4mica-credit",
            "network": "eip155:11155111",
            "payload": {
                "payload": {
                    "version": "v1",
                    "user_address": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                    "recipient_address": "0x1111111111111111111111111111111111111111",
                    "cycle_id": format!("0x{}", "11".repeat(32)),
                    "req_id": "0x0",
                    "amount": "0xa",
                    "asset_address": "0x2222222222222222222222222222222222222222",
                    "timestamp": 1,
                    "salt": format!("0x{}", "22".repeat(32))
                },
                "signature": "0x1111"
            }
        }))
        .expect("deserialize payload")
    }

    fn sample_requirements() -> PaymentRequirements {
        PaymentRequirements {
            scheme: "4mica-credit".into(),
            network: "eip155:11155111".into(),
            max_amount_required: "10".into(),
            amount: None,
            resource: None,
            description: None,
            mime_type: None,
            output_schema: None,
            pay_to: "0x1111111111111111111111111111111111111111".into(),
            max_timeout_seconds: None,
            asset: "0x2222222222222222222222222222222222222222".into(),
            extra: None,
        }
    }

    #[test]
    fn resolve_x402_version_accepts_payload_version_when_absent() {
        let payload = payment_payload_v1();
        let version = resolve_x402_version(&payload, None).expect("version");
        assert_eq!(version, 1);
    }

    #[test]
    fn resolve_x402_version_rejects_mismatch() {
        let payload = payment_payload_v1();
        let err = resolve_x402_version(&payload, Some(2)).expect_err("expected mismatch");
        assert!(
            err.to_string()
                .contains("does not match paymentPayload x402Version"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn required_amount_uses_max_amount_for_v1() {
        let mut req = sample_requirements();
        req.max_amount_required = "0x0a".into();
        let amount = required_amount(&req, 1).expect("amount");
        assert_eq!(amount, U256::from(10u8));
    }

    #[test]
    fn required_amount_requires_amount_for_v2() {
        let mut req = sample_requirements();
        req.amount = None;
        let err = required_amount(&req, 2).expect_err("expected missing amount");
        assert!(
            err.to_string()
                .contains("amount is required for x402Version 2"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn required_amount_parses_decimal_for_v2() {
        let mut req = sample_requirements();
        req.amount = Some("12".into());
        let amount = required_amount(&req, 2).expect("amount");
        assert_eq!(amount, U256::from(12u8));
    }

    #[test]
    fn parse_u256_field_rejects_empty_values() {
        let err = parse_u256_field("", "amount").expect_err("expected empty value failure");
        assert_eq!(err, "amount cannot be empty");
    }
}
