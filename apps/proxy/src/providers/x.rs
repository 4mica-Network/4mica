use std::time::Duration;

use axum::http::Method;

use super::{Auth, Provider, Route};

/// X does not return the cost of a call. The seller reports it to `/invocations/{id}/cost`.
pub fn x() -> Provider {
    Provider {
        id: "x",
        base_url: "https://api.x.com".into(),
        auth: Auth::Bearer,
        timeout: Duration::from_secs(60),
        cost_field: None,
        success_field: None,
        // 1 credit = 1 micro-USD.
        credit_price: 1,
        jobs: None,
        routes: vec![Route::new(Method::POST, "/mcp", "mcp", None).bucket_field("/params/name")],
    }
}
