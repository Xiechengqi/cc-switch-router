//! Agent layers on the unified entry point (docs/model-hub-agent-routing-plan.md
//! §5): the `/agent/<key>` prefix, the declaration header, unknown keys and the
//! strict-layer 404.
use super::*;
use crate::models::UserModelRoutingAgentLayerInput;

impl QueueFixture {
    /// Default layer `*` → queue-1, Codex layer `*` → queue-0, Grok strict and
    /// empty.
    async fn with_agent_layers() -> Self {
        let f = Self::new([true; 6], [StatusCode::OK; 6]).await;
        let wildcard = |target: &str| UserModelRouteInput {
            app_type: "codex".into(),
            requested_model: "*".into(),
            target_share_id: target.into(),
            candidates: Vec::new(),
        };
        f.state
            .store
            .replace_user_model_routing_layers(
                &f.config,
                "owner@example.com",
                1,
                vec![wildcard("queue-1")],
                Some(vec![
                    UserModelRoutingAgentLayerInput {
                        agent_key: "codex".into(),
                        enabled: true,
                        strict: false,
                        routes: vec![wildcard("queue-0")],
                    },
                    UserModelRoutingAgentLayerInput {
                        agent_key: "grok".into(),
                        enabled: true,
                        strict: true,
                        routes: Vec::new(),
                    },
                ]),
                &HashSet::new(),
            )
            .await
            .unwrap();
        f
    }

    async fn send(&self, uri: &str, agent_header: Option<&str>) -> Response {
        let mut builder = Request::builder()
            .method("POST")
            .uri(uri)
            .header("host", format!("api.{}", self.config.tunnel_domain))
            .header("authorization", format!("Bearer {}", self.token))
            .header("content-type", "application/json");
        if let Some(agent) = agent_header {
            builder = builder.header(crate::agent_detect::AGENT_HEADER, agent);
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
    let response = f.send("/agent/pi/v1/responses", None).await;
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

#[tokio::test]
async fn strict_agent_layer_without_a_rule_is_a_404_naming_the_layer() {
    let f = QueueFixture::with_agent_layers().await;
    let (status, json) = error_json(f.send("/agent/grok/v1/responses", None).await).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json["code"], "user_model_route_not_configured");
    assert_eq!(json["details"]["agentKey"], "grok");
    assert_eq!(json["details"]["strict"], true);
    assert_eq!(json["details"]["appType"], "codex");
    assert_eq!(json["details"]["requestedModel"], "fixture-model");
    assert_eq!(f.counts(), vec![0; 6]);
}
