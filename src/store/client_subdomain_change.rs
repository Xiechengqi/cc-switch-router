//! Change a Client's subdomain ("修改子域"). The new name must be free, or held
//! by one of the owner's offline Clients, which is then retired. The durable
//! job, the Client handshake and recovery reuse the old takeover machinery
//! (`client_subdomain_takeovers`), with `mode` telling the two cases apart.
//!
//! A name is free when nothing holds it now: no Client tunnel in any state, no
//! live public host, no unreleased Client Market rental, and no change still
//! moving to or away from it. A name used and released in the past is free
//! again. Reserved names never are.
use super::*;

/// Successful changes of one Client allowed in a rolling day.
pub(crate) const SUBDOMAIN_CHANGES_PER_DAY: i64 = 5;
/// After a change completes without the Client confirming it (the explicit
/// commit or an authorized activation poll), the old name stays held this long
/// so a Client that was offline can still finish the switch.
const UNCONFIRMED_RELEASE_HOLD_HOURS: i64 = 24;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SubdomainOccupancy {
    Invalid(&'static str),
    Reserved,
    /// The target Client already uses it.
    Same,
    /// A change is moving to or away from it.
    Busy,
    /// Another account, a rental alias or a retired Client holds it.
    Taken,
    /// One of the actor's own active Clients holds it.
    OwnClient {
        installation_id: String,
    },
    Free,
}

impl SubdomainOccupancy {
    pub(crate) fn as_str(&self) -> &'static str {
        match self {
            Self::Invalid(_) => "invalid",
            Self::Reserved => "reserved",
            Self::Same => "same",
            Self::Busy => "busy",
            Self::Taken => "taken",
            Self::OwnClient { .. } => "own_client",
            Self::Free => "free",
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct SubdomainShareChange {
    pub share_id: String,
    pub share_name: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone)]
pub(crate) struct SubdomainChangeSource {
    pub installation_id: String,
    pub subdomain: String,
    pub share_count: i64,
    pub tenant_count: i64,
}

/// What a change to `subdomain` would do, before the live (proxy) checks.
#[derive(Debug, Clone)]
pub(crate) struct ClientSubdomainChangeCheck {
    pub subdomain: String,
    pub current_subdomain: String,
    pub occupancy: SubdomainOccupancy,
    /// Reasons on the target side that stop any change right now.
    pub blockers: Vec<&'static str>,
    pub share_changes: Vec<SubdomainShareChange>,
    pub source: Option<SubdomainChangeSource>,
    /// Set when the Client holding the name is in a restart window.
    pub source_restarting: bool,
    pub source_blocked_by_market: bool,
    pub changes_left_today: i64,
}

fn db_error(context: &'static str) -> impl Fn(crate::db::Error) -> AppError {
    move |error| AppError::Internal(format!("{context}: {error}"))
}

/// Classifies `label` for `actor_email`. `target_installation_id` is the
/// Client asking, so its own name reads as `Same`.
pub(super) fn client_subdomain_occupancy(
    conn: &Connection,
    label: &str,
    actor_email: &str,
    target_installation_id: Option<&str>,
    now: DateTime<Utc>,
) -> Result<SubdomainOccupancy, AppError> {
    let label = match normalize_client_subdomain(label) {
        Ok(label) => label,
        Err(message) => return Ok(SubdomainOccupancy::Invalid(message)),
    };
    let tunnel = get_client_tunnel_by_subdomain(conn, &label)?;
    // Before the reserved check: a Client that already holds a name reserved
    // later keeps it (and its setup re-check still passes).
    if let (Some(tunnel), Some(target)) = (tunnel.as_ref(), target_installation_id)
        && tunnel.installation_id == target
    {
        return Ok(SubdomainOccupancy::Same);
    }
    if crate::namespace::is_reserved_client_subdomain(&label) {
        return Ok(SubdomainOccupancy::Reserved);
    }
    let hold_cutoff = (now - Duration::hours(UNCONFIRMED_RELEASE_HOLD_HOURS)).to_rfc3339();
    let moving: bool = conn
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM client_subdomain_takeovers
                WHERE (status NOT IN ('completed', 'failed') AND adopted_subdomain = ?1)
                   OR (status IN ('router_committed', 'server_committed')
                       AND target_original_subdomain = ?1)
                   OR (status = 'completed' AND server_committed_at IS NULL
                       AND target_original_subdomain = ?1 AND completed_at >= ?2)
                   OR (status NOT IN ('completed', 'failed')
                       AND (target_installation_id = ?3 OR source_installation_id = ?3))
            )",
            params![
                label,
                hold_cutoff,
                tunnel
                    .as_ref()
                    .map(|tunnel| tunnel.installation_id.as_str())
            ],
            |row| row.get(0),
        )
        .map_err(db_error("check Client subdomain changes in flight"))?;
    if moving {
        return Ok(SubdomainOccupancy::Busy);
    }
    if let Some(tunnel) = tunnel {
        let owned = get_installation(conn, &tunnel.installation_id)?
            .and_then(|installation| verified_installation_owner_email(&installation).ok())
            .is_some_and(|owner| owner == actor_email);
        return Ok(if owned {
            SubdomainOccupancy::OwnClient {
                installation_id: tunnel.installation_id,
            }
        } else {
            SubdomainOccupancy::Taken
        });
    }
    if let (Some(host), Some(target)) = (
        crate::public_hosts::get_by_label(conn, &label).map_err(map_public_host_error)?,
        target_installation_id,
    ) && host.kind == PublicHostKind::Client
        && host.subject_id == target
        && host.lifecycle != crate::public_hosts::PublicHostLifecycle::Tombstoned
    {
        return Ok(SubdomainOccupancy::Same);
    }
    if label_held_without_tunnel(conn, &label)? {
        return Ok(SubdomainOccupancy::Taken);
    }
    Ok(SubdomainOccupancy::Free)
}

/// Whether something other than a Client tunnel holds `label`: a live public
/// host, an unreleased Client Market rental alias or rented host label, or a
/// Share row.
pub(super) fn label_held_without_tunnel(conn: &Connection, label: &str) -> Result<bool, AppError> {
    if let Some(host) =
        crate::public_hosts::get_by_label(conn, label).map_err(map_public_host_error)?
        && host.lifecycle != crate::public_hosts::PublicHostLifecycle::Tombstoned
    {
        return Ok(true);
    }
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM online_client_leases
                       WHERE (alias = ?1 OR host_label = ?1) AND released_at IS NULL)
             OR EXISTS(SELECT 1 FROM shares WHERE subdomain = ?1)",
        params![label],
        |row| row.get(0),
    )
    .map_err(db_error("check Client subdomain rentals"))
}

/// Whether a Client Market listing or rental pins this Client's name.
fn client_market_pins_installation(
    conn: &Connection,
    installation_id: &str,
) -> Result<bool, AppError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM online_client_protection WHERE installation_id = ?1)
             OR EXISTS(SELECT 1 FROM online_client_listings
                       WHERE installation_id = ?1 AND unlist_pending = 1)
             OR EXISTS(SELECT 1 FROM online_client_leases
                       WHERE installation_id = ?1 AND released_at IS NULL)",
        params![installation_id],
        |row| row.get(0),
    )
    .map_err(db_error("check Client Market state"))
}

pub(super) fn active_share_tenants(
    conn: &Connection,
    installation_id: &str,
) -> Result<i64, AppError> {
    conn.query_row(
        "SELECT COUNT(*) FROM share_market_subscriptions
         WHERE installation_id = ?1 AND status NOT IN ('released', 'grant_failed')",
        params![installation_id],
        |row| row.get(0),
    )
    .map_err(db_error("count Share Market tenants"))
}

/// The open restart or shutdown of a Client, if it still counts.
fn live_process_operation(
    conn: &Connection,
    installation_id: &str,
    client_online: bool,
    now: DateTime<Utc>,
) -> Result<Option<String>, AppError> {
    let open = conn
        .query_row(
            "SELECT kind, status, created_at FROM installation_process_operations
             WHERE installation_id = ?1 AND status IN ('requested', 'accepted')",
            params![installation_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(db_error("read Client process operation"))?;
    Ok(open.and_then(|(kind, status, requested_at)| {
        super::process_operations::process_operation_is_live(
            &kind,
            &status,
            &requested_at,
            client_online,
            now,
        )
        .then_some(kind)
    }))
}

fn changes_in_last_day(
    conn: &Connection,
    installation_id: &str,
    now: DateTime<Utc>,
) -> Result<i64, AppError> {
    conn.query_row(
        "SELECT COUNT(*) FROM client_subdomain_takeovers
         WHERE target_installation_id = ?1 AND status <> 'failed' AND created_at >= ?2",
        params![installation_id, (now - Duration::hours(24)).to_rfc3339()],
        |row| row.get(0),
    )
    .map_err(db_error("count recent Client subdomain changes"))
}

fn share_names(
    conn: &Connection,
    installation_id: &str,
) -> Result<HashMap<String, String>, AppError> {
    let mut statement = conn
        .prepare("SELECT share_id, share_name FROM shares WHERE installation_id = ?1")
        .map_err(db_error("prepare Share names"))?;
    statement
        .query_map(params![installation_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .and_then(|rows| rows.collect::<crate::db::Result<HashMap<_, _>>>())
        .map_err(db_error("read Share names"))
}

struct ChangeEvaluation {
    check: ClientSubdomainChangeCheck,
    target_tunnel: ClientTunnelRecord,
    source_tunnel: Option<ClientTunnelRecord>,
}

/// Everything about a change that the database can answer. `begin` runs it
/// again inside its transaction, so the preview is advisory only.
fn evaluate_change(
    conn: &Connection,
    actor_email: &str,
    target_installation_id: &str,
    desired: &str,
    now: DateTime<Utc>,
) -> Result<ChangeEvaluation, AppError> {
    let target = get_installation(conn, target_installation_id)?
        .ok_or_else(|| AppError::NotFound("Client not found".into()))?;
    if verified_installation_owner_email(&target)? != actor_email {
        return Err(AppError::Forbidden(
            "only the Client owner can change its subdomain".into(),
        ));
    }
    let target_tunnel = get_client_tunnel_by_installation(conn, target_installation_id)?
        .ok_or_else(|| AppError::Conflict("Client has no subdomain yet".into()))?;
    let desired = desired.trim().to_ascii_lowercase();
    let occupancy = client_subdomain_occupancy(
        conn,
        &desired,
        actor_email,
        Some(target_installation_id),
        now,
    )?;

    let mut blockers = Vec::new();
    if !target_tunnel.enabled {
        blockers.push("tunnel_disabled");
    }
    let target_in_flight: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM client_subdomain_takeovers
                           WHERE status NOT IN ('completed', 'failed')
                             AND (target_installation_id = ?1 OR source_installation_id = ?1))",
            params![target_installation_id],
            |row| row.get(0),
        )
        .map_err(db_error("check Client subdomain change in flight"))?;
    if target_in_flight {
        blockers.push("change_in_progress");
    }
    if client_market_pins_installation(conn, target_installation_id)? {
        blockers.push("client_market");
    }
    if active_share_tenants(conn, target_installation_id)? > 0 {
        blockers.push("share_tenants");
    }
    if live_process_operation(conn, target_installation_id, true, now)?.is_some() {
        blockers.push("process_operation");
    }
    let used = changes_in_last_day(conn, target_installation_id, now)?;
    if used >= SUBDOMAIN_CHANGES_PER_DAY {
        blockers.push("rate_limited");
    }

    let mut source = None;
    let mut source_tunnel = None;
    let mut source_restarting = false;
    let mut source_blocked_by_market = false;
    if let SubdomainOccupancy::OwnClient { installation_id } = &occupancy {
        let tunnel = get_client_tunnel_by_installation(conn, installation_id)?
            .ok_or_else(|| AppError::Conflict("source Client has no subdomain".into()))?;
        source_restarting = live_process_operation(conn, installation_id, false, now)?
            .is_some_and(|kind| kind == "restart");
        source_blocked_by_market = client_market_pins_installation(conn, installation_id)?;
        source = Some(SubdomainChangeSource {
            installation_id: installation_id.clone(),
            subdomain: tunnel.subdomain.clone(),
            share_count: takeover_share_ids_tx(conn, installation_id)?.len() as i64,
            tenant_count: active_share_tenants(conn, installation_id)?,
        });
        source_tunnel = Some(tunnel);
    }

    let mut share_changes = Vec::new();
    if matches!(
        occupancy,
        SubdomainOccupancy::Free | SubdomainOccupancy::OwnClient { .. }
    ) {
        let names = share_names(conn, target_installation_id)?;
        match validate_takeover_share_labels_tx(
            conn,
            target_installation_id,
            source
                .as_ref()
                .map(|source| source.installation_id.as_str()),
            &target_tunnel.subdomain,
            &desired,
        ) {
            Ok(labels) => {
                for ((share_id, from), to) in
                    takeover_share_routes_tx(conn, target_installation_id)?
                        .into_iter()
                        .zip(labels)
                {
                    share_changes.push(SubdomainShareChange {
                        share_name: names.get(&share_id).cloned().unwrap_or_default(),
                        share_id,
                        from,
                        to,
                    });
                }
            }
            Err(AppError::Conflict(_)) => blockers.push("share_label_conflict"),
            Err(error) => return Err(error),
        }
    }

    Ok(ChangeEvaluation {
        check: ClientSubdomainChangeCheck {
            subdomain: desired,
            current_subdomain: target_tunnel.subdomain.clone(),
            occupancy,
            blockers,
            share_changes,
            source,
            source_restarting,
            source_blocked_by_market,
            changes_left_today: (SUBDOMAIN_CHANGES_PER_DAY - used).max(0),
        },
        target_tunnel,
        source_tunnel,
    })
}

fn blocker_error(blocker: &str) -> AppError {
    match blocker {
        "tunnel_disabled" => AppError::Conflict("the Client tunnel is turned off".into()),
        "change_in_progress" => {
            AppError::Conflict("a subdomain change for this Client is still running".into())
        }
        "client_market" => AppError::Conflict(
            "unlist the Client from the Client Market before changing its subdomain".into(),
        ),
        "share_tenants" => AppError::Conflict(
            "end the Share Market rentals on this Client before changing its subdomain".into(),
        ),
        "process_operation" => {
            AppError::Conflict("wait for the Client restart or shutdown to finish".into())
        }
        "rate_limited" => AppError::TooManyRequests(format!(
            "a Client can change its subdomain at most {SUBDOMAIN_CHANGES_PER_DAY} times a day"
        )),
        "share_label_conflict" => AppError::Conflict(
            "one of this Client's Share addresses would clash with an existing one".into(),
        ),
        _ => AppError::Conflict("the subdomain cannot be changed right now".into()),
    }
}

impl AppStore {
    pub(crate) async fn preview_client_subdomain_change(
        &self,
        actor_email: &str,
        target_installation_id: &str,
        desired: &str,
    ) -> Result<ClientSubdomainChangeCheck, AppError> {
        let actor_email = normalize_email(actor_email)?;
        let conn = self.conn.lock().await;
        Ok(evaluate_change(
            &conn,
            &actor_email,
            target_installation_id.trim(),
            desired,
            Utc::now(),
        )?
        .check)
    }

    /// Records a change in `preparing`. `expected_source` is the offline Client
    /// the owner agreed to retire (from the preview); the change is refused if
    /// the name turns out to belong to anything else by now.
    pub async fn begin_client_subdomain_change(
        &self,
        actor_email: &str,
        target_installation_id: &str,
        desired: &str,
        expected_source: Option<&str>,
        activate_at_ms: i64,
    ) -> Result<ClientSubdomainTakeoverPlan, AppError> {
        let actor_email = normalize_email(actor_email)?;
        let target_installation_id = target_installation_id.trim();
        let expected_source = expected_source
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let now = Utc::now();

        let conn = self.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin Client subdomain change"))?;
        let evaluation = evaluate_change(&tx, &actor_email, target_installation_id, desired, now)?;
        let check = &evaluation.check;
        match &check.occupancy {
            SubdomainOccupancy::Invalid(message) => {
                return Err(AppError::BadRequest((*message).into()));
            }
            SubdomainOccupancy::Reserved => {
                return Err(AppError::Conflict("this subdomain is reserved".into()));
            }
            SubdomainOccupancy::Same => {
                return Err(AppError::BadRequest(
                    "the Client already uses this subdomain".into(),
                ));
            }
            SubdomainOccupancy::Busy => {
                return Err(AppError::Conflict(
                    "this subdomain is part of a change that is still running".into(),
                ));
            }
            SubdomainOccupancy::Taken => {
                return Err(AppError::Conflict(
                    "this subdomain is already in use".into(),
                ));
            }
            SubdomainOccupancy::Free => {
                if expected_source.is_some() {
                    return Err(AppError::Conflict(
                        "the Client that held this subdomain no longer does; check again".into(),
                    ));
                }
            }
            SubdomainOccupancy::OwnClient { installation_id } => {
                if expected_source != Some(installation_id.as_str()) {
                    return Err(AppError::Conflict(
                        "this subdomain belongs to another of your Clients; confirm retiring it"
                            .into(),
                    ));
                }
                if check.source_restarting {
                    return Err(AppError::Conflict(
                        "the Client that holds this subdomain is restarting".into(),
                    ));
                }
                if check.source_blocked_by_market {
                    return Err(AppError::Conflict(
                        "unlist the Client that holds this subdomain from the Client Market first"
                            .into(),
                    ));
                }
            }
        }
        if let Some(blocker) = check.blockers.first() {
            return Err(blocker_error(blocker));
        }
        if let Some(source_tunnel) = evaluation.source_tunnel.as_ref() {
            validate_takeover_tunnel_owners(
                &evaluation.target_tunnel,
                source_tunnel,
                &actor_email,
            )?;
        }

        let control_secret = tx
            .query_row(
                "SELECT control_secret_b64 FROM installations
                 WHERE id = ?1 AND lifecycle = 'active'",
                params![target_installation_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(db_error("read Client control secret"))?
            .flatten()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| {
                AppError::UnprocessableEntity("the Client control secret is unavailable".into())
            })?;

        let id = Uuid::new_v4().to_string();
        let source_installation_id = expected_source.map(str::to_string);
        let source_retired_subdomain = source_installation_id
            .as_deref()
            .map(|source| retired_takeover_subdomain(source, &id));
        let mode = if source_installation_id.is_some() {
            "adopt_offline"
        } else {
            "claim_free"
        };
        let created_at = now.to_rfc3339();
        tx.execute(
            "INSERT INTO client_subdomain_takeovers (
                id, mode, target_installation_id, source_installation_id, owner_email,
                target_original_subdomain, adopted_subdomain, source_retired_subdomain,
                status, activate_at_ms, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'preparing', ?9, ?10, ?10)",
            params![
                id,
                mode,
                target_installation_id,
                source_installation_id,
                actor_email,
                evaluation.target_tunnel.subdomain,
                check.subdomain,
                source_retired_subdomain,
                activate_at_ms,
                created_at,
            ],
        )
        .map_err(|error| {
            if error.to_string().contains("UNIQUE constraint failed") {
                AppError::Conflict("another subdomain change is already using this name".into())
            } else {
                AppError::Internal(format!("create Client subdomain change failed: {error}"))
            }
        })?;
        tx.commit()
            .map_err(db_error("commit Client subdomain change"))?;
        Ok(ClientSubdomainTakeoverPlan {
            id,
            target_installation_id: target_installation_id.to_string(),
            source_installation_id,
            owner_email: actor_email,
            target_original_subdomain: evaluation.target_tunnel.subdomain,
            adopted_subdomain: evaluation.check.subdomain,
            source_retired_subdomain,
            activate_at_ms,
            control_secret,
        })
    }

    /// Test shortcut for the old two-Client form: adopt `source`'s name.
    #[cfg(test)]
    pub async fn begin_client_subdomain_takeover(
        &self,
        actor_email: &str,
        target_installation_id: &str,
        source_installation_id: &str,
        activate_at_ms: i64,
    ) -> Result<ClientSubdomainTakeoverPlan, AppError> {
        let source_subdomain = {
            let conn = self.conn.lock().await;
            get_client_tunnel_by_installation(&conn, source_installation_id)?
                .ok_or_else(|| AppError::Conflict("source Client has no subdomain".into()))?
                .subdomain
        };
        self.begin_client_subdomain_change(
            actor_email,
            target_installation_id,
            &source_subdomain,
            Some(source_installation_id),
            activate_at_ms,
        )
        .await
    }
}

/// Why a Client may not take `label` at setup, as the availability reason
/// (`None` when it may). Same rule as a change: free, or already its own.
pub(super) fn setup_subdomain_unavailable_reason(
    conn: &Connection,
    label: &str,
    installation_id: Option<&str>,
) -> Result<Option<&'static str>, AppError> {
    // No owner is passed: at setup even the owner's other Clients count as taken.
    Ok(
        match client_subdomain_occupancy(conn, label, "", installation_id, Utc::now())? {
            SubdomainOccupancy::Free | SubdomainOccupancy::Same => None,
            SubdomainOccupancy::Invalid(message) => {
                return Err(AppError::BadRequest(message.into()));
            }
            SubdomainOccupancy::Reserved => Some("reserved"),
            SubdomainOccupancy::Busy => Some("busy"),
            SubdomainOccupancy::Taken | SubdomainOccupancy::OwnClient { .. } => {
                Some("already_claimed")
            }
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::schema::apply(&conn).unwrap();
        conn
    }

    fn insert_client(conn: &Connection, id: &str, owner: &str, subdomain: &str) {
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO installations (
                id, public_key, platform, app_version, owner_email, owner_verified_at,
                created_at, last_seen_at
             ) VALUES (?1, ?1, 'linux', '1.0.0', ?2, ?3, ?3, ?3)",
            params![id, owner, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO installation_client_tunnels (
                installation_id, owner_email, subdomain, enabled, created_at, updated_at
             ) VALUES (?1, ?2, ?3, 1, ?4, ?4)",
            params![id, owner, subdomain, now],
        )
        .unwrap();
        crate::public_hosts::claim(
            conn,
            crate::public_hosts::NewPublicHost {
                label: subdomain,
                route_id: &format!("client:{id}"),
                kind: PublicHostKind::Client,
                subject_id: id,
                installation_id: Some(id),
                target_lane_id: id,
            },
        )
        .unwrap();
    }

    #[test]
    fn classifies_free_own_taken_reserved_and_released_names() {
        let conn = memory();
        let now = Utc::now();
        insert_client(&conn, "mine-a", "me@example.com", "alpha-main");
        insert_client(&conn, "mine-b", "me@example.com", "bravo-main");
        insert_client(&conn, "theirs", "you@example.com", "charlie-main");
        let classify = |label: &str| {
            client_subdomain_occupancy(&conn, label, "me@example.com", Some("mine-a"), now).unwrap()
        };
        assert_eq!(classify("alpha-main"), SubdomainOccupancy::Same);
        assert_eq!(
            classify("bravo-main"),
            SubdomainOccupancy::OwnClient {
                installation_id: "mine-b".into()
            }
        );
        assert_eq!(classify("charlie-main"), SubdomainOccupancy::Taken);
        assert_eq!(classify("gateway"), SubdomainOccupancy::Reserved);
        assert_eq!(classify("retired-abc"), SubdomainOccupancy::Reserved);
        assert!(matches!(classify("ab"), SubdomainOccupancy::Invalid(_)));
        assert_eq!(classify("delta-main"), SubdomainOccupancy::Free);

        // A name used before and given up is free again.
        crate::public_hosts::claim(
            &conn,
            crate::public_hosts::NewPublicHost {
                label: "delta-main",
                route_id: "client:gone",
                kind: PublicHostKind::Client,
                subject_id: "gone",
                installation_id: Some("gone"),
                target_lane_id: "gone",
            },
        )
        .unwrap();
        assert_eq!(classify("delta-main"), SubdomainOccupancy::Taken);
        crate::public_hosts::tombstone_subject(&conn, PublicHostKind::Client, "gone").unwrap();
        assert_eq!(classify("delta-main"), SubdomainOccupancy::Free);
    }

    #[test]
    fn a_name_in_a_running_change_is_busy() {
        let conn = memory();
        let now = Utc::now();
        insert_client(&conn, "mine-a", "me@example.com", "alpha-main");
        conn.execute(
            "INSERT INTO client_subdomain_takeovers (
                id, mode, target_installation_id, owner_email, target_original_subdomain,
                adopted_subdomain, status, activate_at_ms, created_at, updated_at
             ) VALUES ('job', 'claim_free', 'mine-a', 'me@example.com', 'alpha-main',
                       'echo-main', 'preparing', 0, ?1, ?1)",
            params![now.to_rfc3339()],
        )
        .unwrap();
        assert_eq!(
            client_subdomain_occupancy(&conn, "echo-main", "you@example.com", None, now).unwrap(),
            SubdomainOccupancy::Busy
        );
        let duplicate = conn.execute(
            "INSERT INTO client_subdomain_takeovers (
                id, mode, target_installation_id, owner_email, target_original_subdomain,
                adopted_subdomain, status, activate_at_ms, created_at, updated_at
             ) VALUES ('job-2', 'claim_free', 'other', 'you@example.com', 'foxtrot-main',
                       'echo-main', 'preparing', 0, ?1, ?1)",
            params![now.to_rfc3339()],
        );
        assert!(duplicate.is_err(), "two changes cannot race for one name");
    }
}
