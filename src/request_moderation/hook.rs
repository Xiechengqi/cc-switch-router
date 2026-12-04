//! The proxy side: one call per inbound inference request, and the error a
//! blocked request gets back.
//!
//! Every ingress (Share direct, unified API, image submit, Gateway) calls
//! [`check`] once the caller is authenticated and authorized, before any
//! permit is taken or anything is sent upstream. The unified API judges the
//! request before it picks a route and marks the request parts with
//! [`Moderated`], so the selected Share's direct handler does not judge (or
//! record, or count) the same request again for each candidate.

use axum::http::{HeaderValue, StatusCode, header};
use axum::response::Response;
use serde_json::{Value, json};

use super::{Block, Ingress, ModerationRequest, ModerationRuntime, Verdict};
use crate::store::AppStore;

/// The error code every protocol carries for a blocked request.
pub const BLOCKED_CODE: &str = "tokenswitch_content_policy_blocked";
const BLOCKED_MESSAGE: &str =
    "This request was blocked by the Router content policy and was not sent to any model.";

/// Request extension: this request was already judged (and allowed) by an
/// earlier ingress in the same Router process.
#[derive(Debug, Clone, Copy)]
pub struct Moderated;

/// What the ingress knows about the request.
pub struct Ingested<'a> {
    pub request_id: &'a str,
    pub ingress: Ingress,
    /// The protocol family (`claude`, `gemini`, anything else is OpenAI),
    /// used only to shape the error body.
    pub app: &'a str,
    pub method: &'a str,
    pub path: &'a str,
    pub content_type: Option<&'a str>,
    pub body: &'a [u8],
    pub model: Option<&'a str>,
    pub user_id: Option<&'a str>,
    pub gateway_id: Option<&'a str>,
    pub share_id: Option<&'a str>,
    pub share_name: Option<&'a str>,
}

impl ModerationRuntime {
    /// Whether any request can be judged right now. Ingresses check this
    /// before buffering a body they would not otherwise read.
    pub fn is_on(&self) -> bool {
        self.snapshot().settings.mode != super::Mode::Off
    }
}

/// Judges the request. `Some(response)` means it is blocked: return that
/// response as is, without forwarding.
pub async fn check(
    runtime: &std::sync::Arc<ModerationRuntime>,
    store: &AppStore,
    request: Ingested<'_>,
) -> Option<Response> {
    let verdict = runtime
        .moderate(
            store,
            ModerationRequest {
                request_id: request.request_id,
                ingress: request.ingress,
                method: request.method,
                path: request.path,
                content_type: request.content_type,
                body: request.body,
                model: request.model,
                user_id: request.user_id,
                gateway_id: request.gateway_id,
                share_id: request.share_id,
                share_name: request.share_name,
            },
        )
        .await;
    match verdict {
        Verdict::Allow => None,
        Verdict::Block(block) => Some(blocked_response(request.app, &block)),
    }
}

/// HTTP 400 in the caller's protocol. 400, not 403: clients and the unified
/// API treat 403 as a reason to fail over, and this request must not be
/// retried anywhere. The `LocalIngressFailure` marker keeps the unified API
/// from trying another candidate or charging a Share breaker.
pub fn blocked_response(app: &str, block: &Block) -> Response {
    let body = blocked_body(app, block);
    let bytes = serde_json::to_vec(&body).unwrap_or_else(|_| b"{}".to_vec());
    let mut response = Response::new(axum::body::Body::from(bytes));
    *response.status_mut() = StatusCode::BAD_REQUEST;
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert("x-share-router-error", HeaderValue::from_static("true"));
    headers.insert(
        "x-tokenswitch-error-scope",
        HeaderValue::from_static("router"),
    );
    headers.insert(
        "x-tokenswitch-error-code",
        HeaderValue::from_static(BLOCKED_CODE),
    );
    response
        .extensions_mut()
        .insert(crate::proxy_request_body::LocalIngressFailure);
    response
}

fn blocked_body(app: &str, block: &Block) -> Value {
    let details = json!({
        "category": block.category,
        "categoryName": block.category_name,
        "requestId": block.request_id,
        "upstreamSent": false,
    });
    match app {
        "claude" => json!({
            "type": "error",
            "error": {
                "type": "invalid_request_error",
                "message": BLOCKED_MESSAGE,
                "code": BLOCKED_CODE,
                "details": details,
            },
            "request_id": block.request_id,
        }),
        "gemini" => json!({
            "error": {
                "code": StatusCode::BAD_REQUEST.as_u16(),
                "message": BLOCKED_MESSAGE,
                "status": "INVALID_ARGUMENT",
                "details": [{
                    "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                    "reason": BLOCKED_CODE.to_ascii_uppercase(),
                    "domain": "tokenswitch",
                    "metadata": {
                        "code": BLOCKED_CODE,
                        "category": block.category,
                        "requestId": block.request_id,
                    },
                }],
            }
        }),
        _ => json!({
            "error": {
                "message": BLOCKED_MESSAGE,
                "type": "invalid_request_error",
                "code": BLOCKED_CODE,
                "param": Value::Null,
                "details": details,
            },
            "request_id": block.request_id,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block() -> Block {
        Block {
            request_id: "req-1".into(),
            category: "cracking".into(),
            category_name: "Cracking".into(),
            source: "rule",
        }
    }

    #[test]
    fn blocked_bodies_follow_each_protocol() {
        let openai = blocked_body("codex", &block());
        assert_eq!(openai["error"]["type"], "invalid_request_error");
        assert_eq!(openai["error"]["code"], BLOCKED_CODE);
        assert_eq!(openai["request_id"], "req-1");

        let anthropic = blocked_body("claude", &block());
        assert_eq!(anthropic["type"], "error");
        assert_eq!(anthropic["error"]["type"], "invalid_request_error");

        let gemini = blocked_body("gemini", &block());
        assert_eq!(gemini["error"]["code"], 400);
        assert_eq!(gemini["error"]["status"], "INVALID_ARGUMENT");
        assert_eq!(
            gemini["error"]["details"][0]["metadata"]["code"],
            BLOCKED_CODE
        );
    }

    #[test]
    fn blocked_response_is_a_local_router_400() {
        let response = blocked_response("codex", &block());
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(response.headers()["x-tokenswitch-error-scope"], "router");
        assert_eq!(response.headers()["x-tokenswitch-error-code"], BLOCKED_CODE);
        assert!(
            response
                .extensions()
                .get::<crate::proxy_request_body::LocalIngressFailure>()
                .is_some()
        );
    }
}
