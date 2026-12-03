use super::*;
use crate::{
    ServerState,
    api::{require_admin_session, require_owner_session},
};
use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::Response,
    routing::{get, post},
};
use serde_json::{Value, json};
use std::net::SocketAddr;

pub fn router() -> Router<ServerState> {
    Router::new()
        .route(
            "/v1/federation/directory",
            get(directory).layer(crate::api::public_cors_layer()),
        )
        .route("/v1/federation/self.json", get(identity))
        .route("/v1/federation/peers.json", get(peers))
        .route(
            "/v1/federation/announce",
            post(announce).layer(DefaultBodyLimit::max(4096)),
        )
        .route("/v1/admin/federation", get(inspect).put(update))
        .route("/v1/admin/federation/identity", post(identity_action))
        .layer(DefaultBodyLimit::max(32 * 1024))
        .layer(axum::middleware::map_response(
            |mut response: Response| async move {
                response
                    .headers_mut()
                    .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                response
            },
        ))
}

async fn directory(State(s): State<ServerState>) -> Json<Directory> {
    Json(
        s.federation
            .directory(now(), s.store.database_health_snapshot().available),
    )
}

pub async fn legacy_regions(State(s): State<ServerState>) -> impl axum::response::IntoResponse {
    let directory = s
        .federation
        .directory(now(), s.store.database_health_snapshot().available);
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(legacy_region_items(directory)),
    )
}

pub(super) fn legacy_region_items(directory: Directory) -> Vec<Value> {
    directory
        .regions
        .into_iter()
        .filter(|r| r.official || r.is_self)
        .map(|r| {
            let label = official_name(&r.origin).unwrap_or(&r.name);
            json!({ "name": label, "url": r.origin.strip_prefix("https://").unwrap_or(&r.origin) })
        })
        .collect()
}

fn public_request(
    f: &Federation,
    addr: SocketAddr,
    headers: &HeaderMap,
) -> Result<IpAddr, AppError> {
    if f.load_error.is_some() {
        return Err(AppError::ServiceUnavailable(
            "federation storage unavailable".into(),
        ));
    }
    if f.mode(&f.disk.read().unwrap().owner) != Mode::Public {
        return Err(AppError::Gone("discovery is not public".into()));
    }
    if !f.public_dns(now()) {
        return Err(AppError::ServiceUnavailable(
            "Router public address is unverified".into(),
        ));
    }
    let sender = crate::client_meta::extract_client_metadata(headers, addr)
        .ip
        .and_then(|s| s.parse().ok())
        .unwrap_or(addr.ip());
    f.admit(sender, now())?;
    Ok(sender)
}

#[derive(Deserialize)]
struct Challenge {
    challenge: String,
}

async fn identity(
    State(s): State<ServerState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<Challenge>,
) -> Result<Json<Proof>, AppError> {
    let f = &s.federation;
    public_request(f, addr, &headers)?;
    if !protocol::valid_challenge(&q.challenge) {
        return Err(AppError::BadRequest("invalid discovery challenge".into()));
    }
    let disk = f.disk.read().unwrap();
    if f.mode(&disk.owner) != Mode::Public {
        return Err(AppError::Gone("discovery is not public".into()));
    }
    Ok(Json(Proof::issue(
        &disk.owner,
        &f.origin,
        f.name(&disk.owner),
        s.store.database_health_snapshot().available,
        q.challenge,
        now(),
    )))
}

async fn peers(
    State(s): State<ServerState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<Exchange>, AppError> {
    let f = &s.federation;
    public_request(f, addr, &headers)?;
    Ok(Json(f.exchange(&f.disk.read().unwrap(), now())))
}

async fn announce(
    State(s): State<ServerState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(notice): Json<protocol::Notice>,
) -> Result<StatusCode, AppError> {
    let f = &s.federation;
    let sender = public_request(f, addr, &headers)?;
    match notice {
        protocol::Notice::Join { origin: supplied } => {
            let origin =
                transport::origin(&supplied).map_err(|e| AppError::BadRequest(e.to_string()))?;
            {
                let d = f.disk.read().unwrap();
                if origin == f.origin || d.owner.settings.blocked_origins.contains(&origin) {
                    return Ok(StatusCode::ACCEPTED);
                }
            }
            let mut a = f.admission.lock().unwrap();
            if a.hints.len() < MAX_PENDING {
                a.hints
                    .entry(origin)
                    .or_insert_with(|| format!("announce:{sender}"));
            }
        }
        protocol::Notice::Leave { withdrawal } => {
            let known = f.disk.read().unwrap().expects_exit(&withdrawal);
            if known {
                f.change(move |d| Ok(d.accept_exit(&withdrawal, now())))
                    .await?;
            }
        }
    }
    Ok(StatusCode::ACCEPTED)
}

fn status(f: &Federation) -> Value {
    let d = f.disk.read().unwrap();
    let time = now();
    let mut observations = vec![];
    for (origin, p) in &d.peers {
        let state = if d.owner.settings.blocked_origins.contains(origin) {
            "blocked"
        } else if p.conflicting_key.is_some() {
            "conflict"
        } else if p.withdrawal.is_some() {
            "withdrawn"
        } else if p.active(origin, time) && p.failures > 0 {
            "suspect"
        } else if p.active(origin, time) {
            "online"
        } else if p.error.as_deref() == Some("service_degraded") {
            "degraded"
        } else if p.last_attempt == 0 {
            "candidate"
        } else {
            "unavailable"
        };
        let next_probe = if p.is_from_static_list() {
            0
        } else {
            p.next_probe
        };
        observations.push(json!({ "origin":origin, "source":p.source, "status":state, "lastVerified":p.last_verified,
            "lastAttempt":p.last_attempt, "nextProbe":next_probe, "error":p.error,
            "pinnedId":p.public_key.as_deref().map(protocol::peer_id),
            "conflictingId":p.conflicting_key.as_deref().map(protocol::peer_id) }));
    }
    json!({ "revision":d.owner.revision, "settings":d.owner.settings, "effectiveMode":f.mode(&d.owner),
        "publicOrigin":f.public_origin, "publicDns": f.public_dns(time), "origin":f.origin, "peerId":protocol::peer_id(&protocol::public_key(&d.owner.key())),
        "seeds":SEEDS, "storageError":f.load_error, "peers":observations })
}

async fn inspect(
    State(s): State<ServerState>,
    headers: HeaderMap,
) -> Result<Json<Value>, AppError> {
    require_admin_session(&s, &headers).await?;
    Ok(Json(status(&s.federation)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    expected_revision: u64,
    settings: Settings,
}

fn validate_origins(values: &mut Vec<String>, local: &str, max: usize) -> Result<(), AppError> {
    if values.len() > max {
        return Err(AppError::BadRequest("too many discovery addresses".into()));
    }
    for value in values.iter_mut() {
        *value = transport::origin(value).map_err(|e| AppError::BadRequest(e.to_string()))?;
        if value == local {
            return Err(AppError::BadRequest("address is this Router".into()));
        }
    }
    values.sort();
    values.dedup();
    Ok(())
}
fn check_revision(owner: &Local, expected: u64) -> Result<(), AppError> {
    if owner.revision != expected {
        return Err(AppError::Conflict(
            "discovery settings changed; reload".into(),
        ));
    }
    Ok(())
}

async fn update(
    State(s): State<ServerState>,
    headers: HeaderMap,
    Json(mut u): Json<Update>,
) -> Result<Json<Value>, AppError> {
    require_owner_session(&s, &headers).await?;
    let f = &s.federation;
    let own = f.origin.clone();
    u.settings.name = u.settings.name.trim().into();
    if !protocol::valid_name(&u.settings.name) || (!f.public_origin && u.settings.mode != Mode::Off)
    {
        return Err(AppError::BadRequest(
            "invalid display name or non-public Router origin".into(),
        ));
    }
    validate_origins(&mut u.settings.extra_seeds, &own, 8)?;
    validate_origins(&mut u.settings.blocked_origins, &own, 64)?;
    if u.settings
        .extra_seeds
        .iter()
        .any(|o| u.settings.blocked_origins.contains(o))
    {
        return Err(AppError::BadRequest(
            "a bootstrap address is blocked".into(),
        ));
    }
    f.change(move |d| {
        let l = &mut d.owner;
        check_revision(l, u.expected_revision)?;
        if l.settings == u.settings {
            return Ok(false);
        }
        l.revision += 1;
        if l.settings.mode == Mode::Public && u.settings.mode != Mode::Public {
            l.withdrawal = Some(Withdrawal::issue(&own, &l.key(), l.revision, now()));
        } else if u.settings.mode == Mode::Public {
            l.withdrawal = None;
        }
        for (o, p) in &mut d.peers {
            if l.settings.blocked_origins.contains(o) || u.settings.blocked_origins.contains(o) {
                p.ready = false;
                p.next_probe = 0;
            }
        }
        l.settings = u.settings;
        Ok(true)
    })
    .await?;
    f.wake.notify_one();
    Ok(Json(status(f)))
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum IdentityAction {
    Rotate {
        expected_revision: u64,
    },
    Accept {
        expected_revision: u64,
        origin: String,
        expected_peer_id: String,
    },
}

async fn identity_action(
    State(s): State<ServerState>,
    headers: HeaderMap,
    Json(action): Json<IdentityAction>,
) -> Result<Json<Value>, AppError> {
    require_owner_session(&s, &headers).await?;
    let f = &s.federation;
    let local = f.origin.clone();
    f.change(move |d| {
        match action {
            IdentityAction::Rotate { expected_revision } => {
                check_revision(&d.owner, expected_revision)?;
                if d.owner.withdrawal.as_ref().is_some_and(|e| e.fresh(now())) {
                    return Err(AppError::Conflict("withdrawal is still propagating".into()));
                }
                let old = d.owner.key();
                let new = SigningKey::generate(&mut OsRng);
                d.owner.revision += 1;
                d.owner
                    .rotations
                    .push(Rotation::issue(&local, &old, &new, d.owner.revision));
                if d.owner.rotations.len() > protocol::MAX_ROTATIONS {
                    d.owner.rotations.remove(0);
                }
                d.owner.secret = new.to_bytes();
            }
            IdentityAction::Accept {
                expected_revision,
                origin,
                expected_peer_id,
            } => {
                check_revision(&d.owner, expected_revision)?;
                let key = d
                    .peers
                    .get(&origin)
                    .and_then(|p| p.conflicting_key.as_ref())
                    .filter(|k| protocol::peer_id(k) == expected_peer_id)
                    .ok_or_else(|| AppError::Conflict("identity conflict changed; reload".into()))?
                    .clone();
                if d.key_bound_elsewhere(&origin, &key) {
                    return Err(AppError::Conflict(
                        "identity already belongs to another origin".into(),
                    ));
                }
                let p = d.peers.get_mut(&origin).unwrap();
                p.public_key = Some(key);
                p.conflicting_key = None;
                p.revision = 0;
                p.withdrawal = None;
                if p.is_from_static_list() {
                    p.source = "operator".into();
                }
                p.require_new_probe(now());
                d.owner.revision += 1;
            }
        }
        Ok(true)
    })
    .await?;
    f.wake.notify_one();
    Ok(Json(status(f)))
}
