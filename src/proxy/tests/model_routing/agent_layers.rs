//! Agent layers on the unified entry point (docs/model-hub-agent-routing-plan.md
//! §5): the `/agent/<key>` prefix, the declaration header, fingerprint routing,
//! unknown keys and the no-fallback 404.
use super::*;
use crate::models::UserModelRoutingAgentLayerInput;

impl QueueFixture {
    /// Default layer `*` → queue-1, Codex layer `*` → queue-0, pi layer `*` →
    /// queue-2, Grok layer only an exact `grok-only` → queue-3. The other
    /// layers are empty.
    async fn with_agent_layers() -> Self {
        let f = Self::new([true; 6], [StatusCode::OK; 6]).await;
        let wildcard = |target: &str| UserModelRouteInput {
            app_type: "codex".into(),
            requested_model: "*".into(),
            target_share_id: target.into(),
            candidates: Vec::new(),
        };
        let layer = |agent_key: &str, routes| UserModelRoutingAgentLayerInput {
            agent_key: agent_key.into(),
            routes,
        };
        f.state
            .store
            .replace_user_model_routing_layers(
                &f.config,
                "owner@example.com",
                1,
                vec![wildcard("queue-1")],
                Some(vec![
                    layer("codex", vec![wildcard("queue-0")]),
                    layer("pi", vec![wildcard("queue-2")]),
                    layer(
                        "grok",
                        vec![UserModelRouteInput {
                            requested_model: "grok-only".into(),
                            ..wildcard("queue-3")
                        }],
                    ),
                ]),
                &HashSet::new(),
            )
            .await
            .unwrap();
        f
    }

    async fn send(&self, uri: &str, agent_header: Option<&str>) -> Response {
        let headers: Vec<(&str, &str)> = agent_header
            .map(|agent| vec![(crate::agent_detect::AGENT_HEADER, agent)])
            .unwrap_or_default();
        self.send_with_headers(uri, &headers).await
    }

    async fn send_with_headers(&self, uri: &str, extra: &[(&str, &str)]) -> Response {
        let mut builder = Request::builder()
            .method("POST")
            .uri(uri)
            .header("host", format!("api.{}", self.config.tunnel_domain))
            .header("authorization", format!("Bearer {}", self.token))
            .header("content-type", "application/json");
        for (name, value) in extra {
            builder = builder.header(*name, *value);
        }
        user_model_proxy_handler(
            State(self.state.clone()),
            ConnectInfo(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 12345)),
            builder
                .body(Body::from(r#"{"model":"fixture-model","input":"fixture"}"#))
                .unwrap(),
        )
        .await
    }

    fn take_seen(&self) -> Vec<(usize, String, bool)> {
        std::mem::take(&mut *self.seen.lock().unwrap())
    }
}

async fn error_json(response: Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 16384)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn agent_path_prefix_picks_the_layer_and_is_stripped_before_forwarding() {
    let f = QueueFixture::with_agent_layers().await;
    let response = f.send("/agent/codex/v1/responses?trace=1", None).await;
    assert_eq!(response.status(), StatusCode::OK);
    // The upstream sees the plain path with the query kept.
    assert_eq!(
        f.take_seen(),
        vec![(0, "/v1/responses?trace=1".to_string(), false)]
    );
    // Key matching is case-insensitive.
    let response = f.send("/agent/CODEX/v1/responses", None).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(f.take_seen(), vec![(0, "/v1/responses".to_string(), false)]);
}

#[tokio::test]
async fn agent_declaration_header_routes_and_never_reaches_the_upstream() {
    let f = QueueFixture::with_agent_layers().await;
    let response = f.send("/v1/responses", Some("codex")).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(f.take_seen(), vec![(0, "/v1/responses".to_string(), false)]);
    // No declaration and no fingerprint: the default layer.
    let response = f.send("/v1/responses", None).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(f.take_seen(), vec![(1, "/v1/responses".to_string(), false)]);
    // A layer with no rules inherits the default layer.
    let response = f.send("/agent/agy/v1/responses", None).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(f.take_seen(), vec![(1, "/v1/responses".to_string(), false)]);
}

#[tokio::test]
async fn unknown_agent_keys_fail_before_any_forward() {
    let f = QueueFixture::with_agent_layers().await;
    let (status, json) = error_json(f.send("/agent/cursor/v1/responses", None).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json["code"], "user_model_route_agent_unknown");
    assert_eq!(json["details"]["agentKey"], "cursor");
    assert_eq!(json["details"]["source"], "path");

    let (status, json) = error_json(f.send("/v1/responses", Some("cursor")).await).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(json["code"], "user_model_route_agent_unknown");
    assert_eq!(json["details"]["agentKey"], "cursor");
    assert_eq!(json["details"]["source"], "header");

    assert!(f.take_seen().is_empty());
    assert_eq!(f.counts(), vec![0; 6]);
}

/// A pi CLI pointed straight at `<entry>/v1` carries no declaration; its
/// fingerprint picks the pi layer under the default `route` detection mode.
/// Headers as sent by pi 1.7.0 on Bun (openai SDK 7.59.0), captured locally
/// against a loopback listener on 2026-11-30.
#[tokio::test]
async fn pi_fingerprint_routes_to_the_pi_layer_by_default() {
    let f = QueueFixture::with_agent_layers().await;
    assert_eq!(
        f.state.store.agent_detect.mode(),
        crate::agent_detect::policy::DetectionMode::Route
    );
    let response = f
        .send_with_headers(
            "/v1/chat/completions",
            &[
                ("user-agent", "pi/1.7.0 (linux; bun/1.4.4; x64)"),
                ("x-stainless-lang", "js"),
                ("x-stainless-runtime", "node"),
                ("x-stainless-package-version", "7.59.0"),
            ],
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        f.take_seen(),
        vec![(2, "/v1/chat/completions".to_string(), false)]
    );
}

#[tokio::test]
async fn agent_layer_with_rules_never_falls_back_to_the_default_layer() {
    let f = QueueFixture::with_agent_layers().await;
    // Grok has a codex rule, just not for this model: the default `*` is not
    // consulted.
    let (status, json) = error_json(f.send("/agent/grok/v1/responses", None).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json["code"], "user_model_route_not_configured");
    assert_eq!(json["details"]["agentKey"], "grok");
    assert_eq!(json["details"]["strict"], true);
    assert_eq!(json["details"]["appType"], "codex");
    assert_eq!(json["details"]["requestedModel"], "fixture-model");
    assert_eq!(f.counts(), vec![0; 6]);
}
