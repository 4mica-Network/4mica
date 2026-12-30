mod firecrawl;
mod x;

use std::collections::HashMap;
use std::time::Duration;

use axum::http::Method;
use reqwest::RequestBuilder;
use serde_json::Value;

pub struct Provider {
    pub id: &'static str,
    pub base_url: String,
    pub auth: Auth,
    pub timeout: Duration,
    /// JSON pointer to the cost the provider reports in its response body, if it reports one.
    /// Routes can override it.
    pub cost_field: Option<&'static str>,
    /// JSON pointer to a boolean in the response body. If it is false, the call cost nothing unless the
    /// response reports a cost.
    pub success_field: Option<&'static str>,
    /// Micro-USD per credit where an account's own price per credit is unknown: it sizes calls on a
    /// free plan and prices a paid plan with no monthly quota.
    pub credit_price: u64,
    pub jobs: Option<Jobs>,
    /// First match wins.
    pub routes: Vec<Route>,
}

/// Where a provider's async jobs report their id and state.
pub struct Jobs {
    /// JSON pointer to the new job's id in the response that starts it.
    pub id_field: &'static str,
    /// JSON pointer to the job's state in a follow-up response.
    pub state_field: &'static str,
    /// States after which the job's cost stops changing.
    pub final_states: &'static [&'static str],
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum JobRole {
    Start,
    /// Status, cancel, etc. The path segment after the prefix is the job id, and the reported cost
    /// is the job's running total rather than this call's.
    Follow,
}

pub enum Auth {
    Bearer,
    Header(&'static str),
}

pub struct Route {
    pub method: Method,
    pub path_prefix: &'static str,
    /// Key into the account's `limits.rates`.
    pub bucket: &'static str,
    /// JSON pointer to a more specific bucket in the request body, such as an MCP tool's name.
    /// `bucket` is used if the account has no limits for it.
    pub bucket_field: Option<&'static str>,
    /// Key into the account's `limits.concurrency`.
    pub class: Option<&'static str>,
    /// Overrides the provider's `cost_field`; `Some(None)` means this route reports no cost.
    pub cost_field: Option<Option<&'static str>>,
    /// Credits a successful call costs if the response does not report a cost.
    pub flat_cost: Option<u64>,
    pub job: Option<JobRole>,
    /// Costs nothing: takes no quota and needs no budget.
    pub free: bool,
}

impl Route {
    pub fn new(
        method: Method,
        path_prefix: &'static str,
        bucket: &'static str,
        class: Option<&'static str>,
    ) -> Self {
        Self {
            method,
            path_prefix,
            bucket,
            bucket_field: None,
            class,
            cost_field: None,
            flat_cost: None,
            job: None,
            free: false,
        }
    }

    pub fn bucket_field(mut self, pointer: &'static str) -> Self {
        self.bucket_field = Some(pointer);
        self
    }

    pub fn requested_bucket(&self, body: &[u8]) -> Option<String> {
        let pointer = self.bucket_field?;
        let body: Value = serde_json::from_slice(body).ok()?;
        Some(body.pointer(pointer)?.as_str()?.to_owned())
    }

    pub fn starts_job(mut self) -> Self {
        self.job = Some(JobRole::Start);
        self
    }

    pub fn follows_job(mut self) -> Self {
        self.job = Some(JobRole::Follow);
        self
    }

    pub fn free(mut self) -> Self {
        self.free = true;
        self
    }

    /// The job id in a follow-up call's path.
    pub fn job_id<'a>(&self, path: &'a str) -> Option<&'a str> {
        path.strip_prefix(self.path_prefix)?
            .split('/')
            .next()
            .filter(|id| !id.is_empty())
    }

    pub fn cost_field(mut self, pointer: Option<&'static str>) -> Self {
        self.cost_field = Some(pointer);
        self
    }

    pub fn flat_cost(mut self, credits: u64) -> Self {
        self.flat_cost = Some(credits);
        self
    }
}

impl Provider {
    /// The route a call matches; `None` for an endpoint the proxy does not forward.
    pub fn route_for(&self, method: &Method, path: &str) -> Option<&Route> {
        self.routes
            .iter()
            .find(|r| r.method == method && path.starts_with(r.path_prefix))
    }

    /// True if the provider does not return a cost for this route.
    pub fn seller_reports_cost(&self, method: &str, path: &str) -> bool {
        let Ok(method) = method.parse() else {
            return false;
        };
        self.route_for(&method, path).is_some_and(|route| {
            route.cost_field.unwrap_or(self.cost_field).is_none()
                && !route.free
                && route.job.is_none()
        })
    }

    pub fn authorize(&self, request: RequestBuilder, key: &str) -> RequestBuilder {
        match self.auth {
            Auth::Bearer => request.bearer_auth(key),
            Auth::Header(name) => request.header(name, key),
        }
    }

    pub fn reported_cost(&self, route: &Route, response: &[u8]) -> Option<u64> {
        let pointer = route.cost_field.unwrap_or(self.cost_field)?;
        let body: Value = serde_json::from_slice(response).ok()?;
        let cost = body.pointer(pointer).and_then(Value::as_u64);
        cost.or_else(|| {
            let succeeded = body.pointer(self.success_field?)?.as_bool()?;
            (!succeeded).then_some(0)
        })
    }

    pub fn started_job_id(&self, response: &[u8]) -> Option<String> {
        let pointer = self.jobs.as_ref()?.id_field;
        let body: Value = serde_json::from_slice(response).ok()?;
        Some(body.pointer(pointer)?.as_str()?.to_owned())
    }

    /// The job's final cost, once a follow-up response shows it in a final state and reports a cost.
    pub fn final_job_cost(&self, route: &Route, response: &[u8]) -> Option<u64> {
        let jobs = self.jobs.as_ref()?;
        let body: Value = serde_json::from_slice(response).ok()?;
        let state = body.pointer(jobs.state_field)?.as_str()?;
        if !jobs.final_states.contains(&state) {
            return None;
        }
        body.pointer(route.cost_field.unwrap_or(self.cost_field)?)?
            .as_u64()
    }
}

pub type Providers = HashMap<&'static str, Provider>;

pub fn all() -> Providers {
    [firecrawl::firecrawl(), x::x()]
        .into_iter()
        .map(|p| (p.id, p))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider() -> Provider {
        Provider {
            id: "p",
            base_url: String::new(),
            auth: Auth::Bearer,
            timeout: Duration::from_secs(1),
            cost_field: Some("/usage/credits"),
            success_field: Some("/ok"),
            credit_price: 1,
            jobs: Some(Jobs {
                id_field: "/id",
                state_field: "/status",
                final_states: &["done"],
            }),
            routes: vec![
                Route::new(Method::POST, "/v1/jobs", "jobs", Some("worker")),
                Route::new(Method::GET, "/v1/jobs/", "job_status", None).cost_field(None),
                Route::new(Method::POST, "/v1/pages", "pages", None)
                    .cost_field(Some("/meta/credits")),
            ],
        }
    }

    #[test]
    fn routes_match_method_and_path_prefix_only() {
        let p = provider();
        let limits = |method, path| p.route_for(&method, path).map(|r| (r.bucket, r.class));
        assert_eq!(
            limits(Method::POST, "/v1/jobs"),
            Some(("jobs", Some("worker")))
        );
        assert_eq!(
            limits(Method::GET, "/v1/jobs/42"),
            Some(("job_status", None))
        );
        assert_eq!(limits(Method::GET, "/v1/other"), None);
        assert_eq!(limits(Method::DELETE, "/v1/jobs"), None);
    }

    #[test]
    fn reported_cost_reads_the_route_field_or_the_provider_default() {
        let p = provider();
        let cost =
            |method, path, body: &[u8]| p.reported_cost(p.route_for(&method, path).unwrap(), body);
        let both = br#"{ "usage": { "credits": 7 }, "meta": { "credits": 3 } }"#;
        assert_eq!(cost(Method::POST, "/v1/jobs", both), Some(7));
        assert_eq!(cost(Method::POST, "/v1/pages", both), Some(3));
        assert_eq!(cost(Method::GET, "/v1/jobs/42", both), None);
        assert_eq!(cost(Method::POST, "/v1/jobs", b"{}"), None);
        assert_eq!(cost(Method::POST, "/v1/jobs", b"not json"), None);
    }

    #[test]
    fn a_failure_in_the_body_costs_nothing_unless_it_reports_a_cost() {
        let p = provider();
        let route = p.route_for(&Method::POST, "/v1/jobs").unwrap();
        let cost = |body: &[u8]| p.reported_cost(route, body);
        assert_eq!(cost(br#"{ "ok": false }"#), Some(0));
        assert_eq!(
            cost(br#"{ "ok": false, "usage": { "credits": 5 } }"#),
            Some(5)
        );
        assert_eq!(cost(br#"{ "ok": true }"#), None);
    }

    #[test]
    fn a_tool_call_names_its_bucket_in_the_body() {
        let x = x::x();
        let route = x.route_for(&Method::POST, "/mcp").unwrap();
        let bucket = |body: &str| route.requested_bucket(body.as_bytes());
        assert_eq!(
            bucket(r#"{ "method": "tools/call", "params": { "name": "search" } }"#),
            Some("search".into())
        );
        assert_eq!(bucket(r#"{ "method": "tools/list" }"#), None);
        assert_eq!(bucket("not json"), None);
    }

    #[test]
    fn a_seller_reports_only_costs_the_provider_does_not() {
        let p = provider();
        assert!(!p.seller_reports_cost("POST", "/v1/pages"));
        assert!(p.seller_reports_cost("GET", "/v1/jobs/42"));
        assert!(!p.seller_reports_cost("GET", "/v1/other"));
        assert!(x::x().seller_reports_cost("POST", "/mcp"));
        assert!(!firecrawl::firecrawl().seller_reports_cost("GET", "/v2/crawl/42"));
    }

    #[test]
    fn jobs_are_read_from_start_and_follow_up_responses() {
        let p = provider();
        let status = p.route_for(&Method::GET, "/v1/jobs/42").unwrap();
        assert_eq!(status.job_id("/v1/jobs/42"), Some("42"));
        assert_eq!(status.job_id("/v1/jobs/42/errors"), Some("42"));
        assert_eq!(status.job_id("/v1/jobs/"), None);
        assert_eq!(p.started_job_id(br#"{ "id": "42" }"#), Some("42".into()));
        assert_eq!(p.started_job_id(br#"{ "id": 42 }"#), None);

        let follow = Route::new(Method::GET, "/v1/jobs/", "job_status", None).follows_job();
        let running = br#"{ "status": "running", "usage": { "credits": 3 } }"#;
        let done = br#"{ "status": "done", "usage": { "credits": 9 } }"#;
        assert_eq!(p.final_job_cost(&follow, running), None);
        assert_eq!(p.final_job_cost(&follow, done), Some(9));
        assert_eq!(p.final_job_cost(&follow, br#"{ "status": "done" }"#), None);
    }
}
