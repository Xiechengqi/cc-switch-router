//! Remote restart and shutdown of a Client process, requested from the Router
//! web. One operation per installation is open at a time. It closes when the
//! Client comes back as a new process, that is a heartbeat with another boot
//! id. A shut-down Client only does that after `tokenswitch-client resume`.
use super::*;
use crate::models::DashboardClientProcessOperation;

/// A restart that has not brought a new process back by then has failed. The
/// offline alert stays quiet for a restart that is younger than this.
pub(crate) const RESTART_WINDOW_SECS: i64 = 15 * 60;
/// A request the Client never acknowledged, or a shutdown it accepted but did
/// not carry out while it stays online, is given up after this long.
const UNCONFIRMED_SECS: i64 = 120;
const ABANDONED_ERROR: &str = "The Client did not come back in time";
/// A heartbeat from the same process this long after a shutdown request means
/// the shutdown did not happen.
const SHUTDOWN_EXPIRY_SECS: i64 = 5 * 60;

/// Whether an open operation still counts. Mirrors the cleanup in
/// `begin_installation_process_operation`, so a Client that never came back
/// from a restart, or never stopped after a shutdown, does not stay marked
/// busy (and block the next request) until someone starts another one.
pub(crate) fn process_operation_is_live(
    kind: &str,
    status: &str,
    requested_at: &str,
    client_online: bool,
    now: DateTime<Utc>,
) -> bool {
    let Ok(requested_at) = DateTime::parse_from_rfc3339(requested_at) else {
        return false;
    };
    let age = (now - requested_at.with_timezone(&Utc)).num_seconds();
    if kind == "restart" && age >= RESTART_WINDOW_SECS {
        return false;
    }
    let unconfirmed = status == "requested" || (kind == "shutdown" && client_online);
    !(unconfirmed && age >= UNCONFIRMED_SECS)
}

pub(crate) const MAX_SHUTDOWN_REASON_CHARS: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProcessOperationKind {
    Shutdown,
    Restart,
}

impl ProcessOperationKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Shutdown => "shutdown",
            Self::Restart => "restart",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProcessActorRole {
    ClientOwner,
    RouterOwner,
    Tenant,
}

impl ProcessActorRole {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::ClientOwner => "client_owner",
            Self::RouterOwner => "router_owner",
            Self::Tenant => "tenant",
        }
    }
}

pub(crate) struct NewProcessOperation<'a> {
    pub installation_id: &'a str,
    pub kind: ProcessOperationKind,
    pub actor_email: &'a str,
    pub actor_role: ProcessActorRole,
    pub lease_id: Option<&'a str>,
    pub reason: Option<&'a str>,
    /// The Client has a live route now, so an accepted shutdown that is older
    /// than `UNCONFIRMED_SECS` did not happen.
    pub client_online: bool,
}

pub(crate) enum ProcessOperationOutcome<'a> {
    Accepted {
        strategy: Option<&'a str>,
        client_operation_id: Option<&'a str>,
    },
    Failed(&'a str),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessOperationStatus {
    pub operation_id: String,
    pub kind: String,
    /// `pending`, `completed` or `failed`.
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_operation_id: Option<String>,
    pub requested_at: String,
    pub updated_at: String,
}

fn db_error(context: &'static str) -> impl Fn(crate::db::Error) -> AppError {
    move |error| AppError::Internal(format!("{context}: {error}"))
}

/// Who may shut a Client down. The verified owner may; the Router owner may
/// shut down any Client (a fixed rule). Nobody may while it is rented.
fn shutdown_actor(
    conn: &Connection,
    config: &Config,
    installation_id: &str,
    session_email: &str,
) -> Result<ProcessActorRole, AppError> {
    let installation = get_installation(conn, installation_id)?
        .ok_or_else(|| AppError::NotFound("installation not found".into()))?;
    let session = session_email.trim().to_ascii_lowercase();
    let client_owner = verified_installation_owner_email(&installation)
        .is_ok_and(|owner_email| owner_email == session);
    let role = if client_owner {
        ProcessActorRole::ClientOwner
    } else if config
        .official_provider_email()
        .is_some_and(|router_owner| router_owner.eq_ignore_ascii_case(&session))
    {
        ProcessActorRole::RouterOwner
    } else {
        return Err(AppError::Forbidden(
            "only the Client owner or the Router owner can shut down a Client".into(),
        ));
    };
    let leased: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM online_client_leases
             WHERE installation_id = ?1 AND released_at IS NULL)",
            params![installation_id],
            |row| row.get(0),
        )
        .map_err(db_error("read Client lease for shutdown"))?;
    if leased {
        return Err(AppError::Conflict(
            "The Client is rented; end the lease first".into(),
        ));
    }
    Ok(role)
}

impl AppStore {
    /// The gate for a shutdown request. Returns the role the actor acts in.
    pub(crate) async fn prepare_installation_shutdown(
        &self,
        config: &Config,
        installation_id: &str,
        session_email: &str,
    ) -> Result<ProcessActorRole, AppError> {
        let conn = self.conn.lock().await;
        shutdown_actor(&conn, config, installation_id, session_email)
    }

    /// Whether the viewer may shut this Client down. Used by the board, which
    /// also requires the Client to be online and not rented.
    pub(crate) fn viewer_may_shut_down(
        config: &Config,
        installation: &InstallationView,
        viewer_email: Option<&str>,
    ) -> bool {
        let Some(viewer) = viewer_email.map(str::trim).filter(|v| !v.is_empty()) else {
            return false;
        };
        // The board only carries a verified owner's email.
        let client_owner = installation
            .owner_email
            .as_deref()
            .is_some_and(|owner| owner.eq_ignore_ascii_case(viewer));
        client_owner
            || config
                .official_provider_email()
                .is_some_and(|router_owner| router_owner.eq_ignore_ascii_case(viewer))
    }

    /// Opens an operation. Abandoned ones are closed first; a live one makes
    /// this a conflict, so two people cannot restart and shut down at once.
    pub(crate) async fn begin_installation_process_operation(
        &self,
        input: NewProcessOperation<'_>,
    ) -> Result<String, AppError> {
        let now = Utc::now();
        let timestamp = now.to_rfc3339();
        let restart_cutoff = (now - Duration::seconds(RESTART_WINDOW_SECS)).to_rfc3339();
        let unconfirmed_cutoff = (now - Duration::seconds(UNCONFIRMED_SECS)).to_rfc3339();
        let conn = self.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin Client process operation"))?;
        tx.execute(
            "UPDATE installation_process_operations
             SET status = 'failed', error = COALESCE(error, ?6),
                 cleared_at = ?2, updated_at = ?2
             WHERE installation_id = ?1 AND status IN ('requested', 'accepted')
               AND (
                   (kind = 'restart' AND created_at <= ?3)
                   OR (status = 'requested' AND created_at <= ?4)
                   OR (?5 AND kind = 'shutdown' AND created_at <= ?4)
               )",
            params![
                input.installation_id,
                timestamp,
                restart_cutoff,
                unconfirmed_cutoff,
                input.client_online,
                ABANDONED_ERROR,
            ],
        )
        .map_err(db_error("close abandoned Client process operations"))?;
        let open: Option<String> = tx
            .query_row(
                "SELECT kind FROM installation_process_operations
                 WHERE installation_id = ?1 AND status IN ('requested', 'accepted')",
                params![input.installation_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error("read open Client process operation"))?;
        if let Some(kind) = open {
            return Err(AppError::Conflict(format!(
                "A Client {kind} is already in progress"
            )));
        }
        let boot_id: Option<String> = tx
            .query_row(
                "SELECT last_boot_id FROM installation_notification_state
                 WHERE installation_id = ?1",
                params![input.installation_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error("read Client boot id"))?
            .flatten();
        let id = Uuid::new_v4().simple().to_string();
        tx.execute(
            "INSERT INTO installation_process_operations (
                id, installation_id, kind, actor_email, actor_role, lease_id, reason,
                boot_id, status, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'requested', ?9, ?9)",
            params![
                id,
                input.installation_id,
                input.kind.as_str(),
                input.actor_email.trim().to_ascii_lowercase(),
                input.actor_role.as_str(),
                input.lease_id,
                input.reason,
                boot_id,
                timestamp,
            ],
        )
        .map_err(db_error("record Client process operation"))?;
        tx.commit()
            .map_err(db_error("commit Client process operation"))?;
        Ok(id)
    }

    /// Records the Client's answer. A heartbeat from the new process may have
    /// closed the operation already; that result stands.
    pub(crate) async fn finish_installation_process_operation(
        &self,
        operation_id: &str,
        outcome: ProcessOperationOutcome<'_>,
    ) -> Result<(), AppError> {
        let now = Utc::now();
        let timestamp = now.to_rfc3339();
        let conn = self.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin Client process operation update"))?;
        match outcome {
            ProcessOperationOutcome::Accepted {
                strategy,
                client_operation_id,
            } => {
                tx.execute(
                    "UPDATE installation_process_operations
                     SET status = CASE WHEN status = 'requested' THEN 'accepted' ELSE status END,
                         strategy = ?2, client_operation_id = ?3, updated_at = ?4
                     WHERE id = ?1",
                    params![operation_id, strategy, client_operation_id, timestamp],
                )
                .map_err(db_error("accept Client process operation"))?;
                // Tell the Client owner when the Router owner shut their Client down.
                let forced: Option<String> = tx
                    .query_row(
                        "SELECT installation_id FROM installation_process_operations
                         WHERE id = ?1 AND kind = 'shutdown' AND actor_role = 'router_owner'",
                        params![operation_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(db_error("read forced Client shutdown"))?;
                if let Some(installation_id) = forced {
                    crate::user_notifications::client_event_tx(
                        &tx,
                        &installation_id,
                        "client_shutdown_by_router_owner",
                        now.timestamp_millis(),
                        now,
                    )?;
                }
            }
            ProcessOperationOutcome::Failed(error) => {
                tx.execute(
                    "UPDATE installation_process_operations
                     SET status = 'failed', error = ?2, cleared_at = ?3, updated_at = ?3
                     WHERE id = ?1 AND status IN ('requested', 'accepted')",
                    params![
                        operation_id,
                        error.chars().take(500).collect::<String>(),
                        timestamp
                    ],
                )
                .map_err(db_error("fail Client process operation"))?;
            }
        }
        tx.commit()
            .map_err(db_error("commit Client process operation update"))?;
        Ok(())
    }

    /// The restart's progress for its requester (or anyone who may restart
    /// the same Client).
    pub(crate) async fn installation_process_operation_status(
        &self,
        installation_id: &str,
        operation_id: &str,
        kind: ProcessOperationKind,
    ) -> Result<ProcessOperationStatus, AppError> {
        let conn = self.conn.lock().await;
        let row = conn
            .query_row(
                "SELECT kind, status, error, client_operation_id, created_at, updated_at
                 FROM installation_process_operations
                 WHERE id = ?1 AND installation_id = ?2 AND kind = ?3",
                params![operation_id, installation_id, kind.as_str()],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error("read Client process operation"))?
            .ok_or_else(|| AppError::NotFound("operation not found".into()))?;
        let (kind, status, mut error, client_operation_id, requested_at, updated_at) = row;
        let status = match status.as_str() {
            "cleared" => "completed",
            "failed" => "failed",
            // The row closes on the next request; the poller learns now.
            open if !process_operation_is_live(&kind, open, &requested_at, false, Utc::now()) => {
                error.get_or_insert_with(|| ABANDONED_ERROR.to_owned());
                "failed"
            }
            _ => "pending",
        };
        Ok(ProcessOperationStatus {
            operation_id: operation_id.to_owned(),
            kind,
            status: status.into(),
            error,
            client_operation_id,
            requested_at,
            updated_at,
        })
    }

    /// Open operations by installation, for the board.
    pub(crate) async fn open_installation_process_operations(
        &self,
    ) -> Result<HashMap<String, DashboardClientProcessOperation>, AppError> {
        let conn = self.conn.lock().await;
        let mut statement = conn
            .prepare(
                "SELECT installation_id, id, kind, status, created_at, actor_role
                 FROM installation_process_operations
                 WHERE status IN ('requested', 'accepted')",
            )
            .map_err(db_error("prepare open Client process operations"))?;
        statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    DashboardClientProcessOperation {
                        id: row.get(1)?,
                        kind: row.get(2)?,
                        status: row.get(3)?,
                        requested_at: row.get(4)?,
                        by_role: row.get(5)?,
                    },
                ))
            })
            .and_then(|rows| rows.collect::<crate::db::Result<HashMap<_, _>>>())
            .map_err(db_error("read open Client process operations"))
    }
}

/// A heartbeat from a new process closes the open operation: the restart
/// worked, or the shut-down Client was resumed. Without a recorded boot id,
/// any heartbeat after `UNCONFIRMED_SECS` counts.
pub(super) fn clear_process_operations_on_heartbeat_tx(
    conn: &Connection,
    installation_id: &str,
    boot_id: &str,
    now: DateTime<Utc>,
) -> Result<(), AppError> {
    let timestamp = now.to_rfc3339();
    let cutoff = (now - Duration::seconds(UNCONFIRMED_SECS)).to_rfc3339();
    conn.execute(
        "UPDATE installation_process_operations
         SET status = 'cleared', cleared_at = ?3, updated_at = ?3
         WHERE installation_id = ?1 AND status IN ('requested', 'accepted')
           AND (
               (boot_id IS NOT NULL AND boot_id <> ?2)
               OR (boot_id IS NULL AND created_at <= ?4)
           )",
        params![installation_id, boot_id, timestamp, cutoff],
    )
    .map_err(db_error("clear Client process operations"))?;
    // The same process still beating well after a shutdown request did not
    // stop (a service manager kills a draining Client long before this). Close
    // the row so it does not mute a later, real offline alert.
    let shutdown_cutoff = (now - Duration::seconds(SHUTDOWN_EXPIRY_SECS)).to_rfc3339();
    conn.execute(
        "UPDATE installation_process_operations
         SET status = 'failed', error = ?4, cleared_at = ?3, updated_at = ?3
         WHERE installation_id = ?1 AND kind = 'shutdown'
           AND status IN ('requested', 'accepted')
           AND boot_id = ?2 AND created_at <= ?5",
        params![
            installation_id,
            boot_id,
            timestamp,
            ABANDONED_ERROR,
            shutdown_cutoff
        ],
    )
    .map_err(db_error("expire Client shutdown that did not happen"))?;
    Ok(())
}

/// SQL for the presence scan: the Client stopped on purpose, so going offline
/// is expected. `?1` is the start of the restart window.
pub(super) const INTENTIONAL_STOP_SQL: &str = "EXISTS(
    SELECT 1 FROM installation_process_operations po
    WHERE po.installation_id = ns.installation_id
      AND (
          (po.kind = 'shutdown' AND po.status IN ('requested', 'accepted'))
          OR (po.kind = 'restart' AND po.status <> 'failed' AND po.created_at >= ?1)
      )
)";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_operations_stop_counting_as_open() {
        let now = Utc::now();
        let at = |secs: i64| (now - Duration::seconds(secs)).to_rfc3339();
        assert!(process_operation_is_live(
            "restart",
            "accepted",
            &at(600),
            false,
            now
        ));
        assert!(!process_operation_is_live(
            "restart",
            "accepted",
            &at(RESTART_WINDOW_SECS),
            false,
            now
        ));
        assert!(process_operation_is_live(
            "restart",
            "requested",
            &at(30),
            true,
            now
        ));
        assert!(!process_operation_is_live(
            "restart",
            "requested",
            &at(UNCONFIRMED_SECS),
            true,
            now
        ));
        // A Client that stopped stays marked as shut down while it is offline.
        assert!(process_operation_is_live(
            "shutdown",
            "accepted",
            &at(86_400),
            false,
            now
        ));
        // One that is still online after the grace period never stopped.
        assert!(!process_operation_is_live(
            "shutdown",
            "accepted",
            &at(UNCONFIRMED_SECS),
            true,
            now
        ));
        assert!(!process_operation_is_live(
            "shutdown",
            "accepted",
            "not a time",
            false,
            now
        ));
    }

    async fn store_with_installation() -> AppStore {
        let config = crate::store::tests::test_config("process-operations");
        let store = AppStore::new(&config).expect("create store");
        {
            let conn = store.conn.lock().await;
            conn.execute(
                "INSERT INTO installations (id, public_key, platform, app_version, created_at, last_seen_at)
                 VALUES ('inst-1', 'pk', 'linux', '1.0.0', ?1, ?1)",
                params![Utc::now().to_rfc3339()],
            )
            .unwrap();
            insert_installation_notification_baseline(&conn, "inst-1", Utc::now()).unwrap();
            conn.execute(
                "UPDATE installation_notification_state SET last_boot_id = 'boot-a'
                 WHERE installation_id = 'inst-1'",
                [],
            )
            .unwrap();
        }
        store
    }

    fn operation(kind: ProcessOperationKind) -> NewProcessOperation<'static> {
        NewProcessOperation {
            installation_id: "inst-1",
            kind,
            actor_email: "Owner@Example.com",
            actor_role: ProcessActorRole::ClientOwner,
            lease_id: None,
            reason: None,
            client_online: true,
        }
    }

    #[tokio::test]
    async fn one_open_operation_per_installation() {
        let store = store_with_installation().await;
        store
            .begin_installation_process_operation(operation(ProcessOperationKind::Restart))
            .await
            .unwrap();
        let error = store
            .begin_installation_process_operation(operation(ProcessOperationKind::Shutdown))
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::Conflict(_)));
    }

    #[tokio::test]
    async fn heartbeat_from_a_new_process_completes_the_restart() {
        let store = store_with_installation().await;
        let id = store
            .begin_installation_process_operation(operation(ProcessOperationKind::Restart))
            .await
            .unwrap();
        store
            .finish_installation_process_operation(
                &id,
                ProcessOperationOutcome::Accepted {
                    strategy: None,
                    client_operation_id: Some("op-1"),
                },
            )
            .await
            .unwrap();
        {
            let conn = store.conn.lock().await;
            // The old process still reports in before it exits.
            clear_process_operations_on_heartbeat_tx(&conn, "inst-1", "boot-a", Utc::now())
                .unwrap();
        }
        let status = store
            .installation_process_operation_status("inst-1", &id, ProcessOperationKind::Restart)
            .await
            .unwrap();
        assert_eq!(status.status, "pending");
        {
            let conn = store.conn.lock().await;
            clear_process_operations_on_heartbeat_tx(&conn, "inst-1", "boot-b", Utc::now())
                .unwrap();
        }
        let status = store
            .installation_process_operation_status("inst-1", &id, ProcessOperationKind::Restart)
            .await
            .unwrap();
        assert_eq!(status.status, "completed");
        assert!(
            store
                .open_installation_process_operations()
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn failed_operation_frees_the_slot() {
        let store = store_with_installation().await;
        let id = store
            .begin_installation_process_operation(operation(ProcessOperationKind::Shutdown))
            .await
            .unwrap();
        store
            .finish_installation_process_operation(
                &id,
                ProcessOperationOutcome::Failed("The Client is busy"),
            )
            .await
            .unwrap();
        store
            .begin_installation_process_operation(operation(ProcessOperationKind::Restart))
            .await
            .unwrap();
    }
}
