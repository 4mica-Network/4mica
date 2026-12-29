use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use serde::Deserialize;
use tracing::error;

use crate::App;
use crate::forward::{ApiError, authenticate};
use crate::pricing::CreditPrice;
use crate::repo::invocations;

#[derive(Deserialize)]
pub struct Report {
    /// In micro-USD.
    cost: u64,
}

/// Replaces the reserved cap with the real cost in the account's quota. Sellers call this for
/// providers that do not return a cost.
pub async fn handle(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(report): Json<Report>,
) -> Result<StatusCode, ApiError> {
    let seller_id = authenticate(&app, &headers).await?;
    let (call, account) = invocations::find_with_account(&app.db, &id)
        .await?
        .filter(|(call, _)| call.seller_id == seller_id)
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "unknown_invocation",
                "no such invocation",
            )
        })?;
    let provider = app.providers.get(call.provider.as_str());
    let seller_reports = provider.is_some_and(|p| p.seller_reports_cost(&call.method, &call.path));
    let (Some(provider), Some(reserved), true) = (provider, call.cost, seller_reports) else {
        return Err(not_reportable());
    };

    let credits = CreditPrice::of(&account, provider.credit_price).credits_for(report.cost);
    let credits = i64::try_from(credits).map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "cost is too large",
        )
    })?;
    if !invocations::report_cost(&app.db, &id, credits).await? {
        return Err(not_reportable());
    }
    if account.limits.monthly_quota.is_some() {
        let started = call.created_at.to_utc();
        if let Err(err) = app
            .capacity
            .adjust_quota(account.id, started, credits - reserved)
            .await
        {
            error!(invocation_id = id, %err, "failed to correct quota for reported cost");
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

fn not_reportable() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "cost_not_reportable",
        "the call did not succeed, its provider reports its own cost, or its cost was already reported",
    )
}
