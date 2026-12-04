//! Database access for request moderation. Every function is synchronous
//! and takes a connection the caller already holds; none of them runs while
//! a guard-model call is in flight.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;

use super::builtin::{BUILTIN_RULES, BuiltinRule};
use super::rules::{Exclusions, MatchSpec, RuleDef, RuleStatus, Tier};
use super::{CategoryMode, GuardScope, Mode};
use crate::db::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use crate::error::AppError;
use crate::market_wallet_policy::db_error;

/// Evidence is kept 30 days, events (and their hits) 90 days.
pub const EVIDENCE_RETENTION_MS: i64 = 30 * DAY_MS;
pub const EVENT_RETENTION_MS: i64 = 90 * DAY_MS;
/// Rule statistics cover 30 days; keep a little more for the 30-day view.
const DAILY_RETENTION_MS: i64 = 40 * DAY_MS;
/// Repeated blocks of the same content by the same account count once.
pub const DEDUPE_WINDOW_MS: i64 = DAY_MS;
pub const VIOLATION_WINDOW_MS: i64 = 30 * DAY_MS;
pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const CLEANUP_BATCH: i64 = 5000;

trait Storage<T> {
    fn storage(self, context: &'static str) -> Result<T, AppError>;
}

impl<T> Storage<T> for crate::db::Result<T> {
    fn storage(self, context: &'static str) -> Result<T, AppError> {
        self.map_err(db_error(context))
    }
}

/// The `YYYY-MM-DD` UTC day of a Unix-ms time.
pub fn day_of(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap_or_default()
        .format("%Y-%m-%d")
        .to_string()
}

// ------------------------------------------------------------------ settings

#[derive(Debug, Clone)]
pub struct SettingsRow {
    pub mode: Mode,
    pub guard_url: String,
    pub guard_model: String,
    /// Sealed API key: (ciphertext, nonce, key version).
    pub guard_key: Option<(String, String, i64)>,
    pub guard_scope: GuardScope,
    pub guard_timeout_ms: i64,
    pub guard_concurrency: i64,
    pub ruleset_version: i64,
    pub revision: i64,
    pub updated_by: Option<String>,
    pub updated_ms: i64,
}

pub fn load_settings(conn: &Connection) -> Result<SettingsRow, AppError> {
    conn.query_row(
        "SELECT mode, guard_url, guard_model, guard_key_ciphertext, guard_key_nonce,
                guard_key_version, guard_scope, guard_timeout_ms, guard_concurrency,
                ruleset_version, revision, updated_by, updated_ms
         FROM request_moderation_settings WHERE id = 1",
        [],
        |row| {
            let ciphertext: Option<String> = row.get(3)?;
            let nonce: Option<String> = row.get(4)?;
            let version: Option<i64> = row.get(5)?;
            Ok(SettingsRow {
                mode: Mode::parse(&row.get::<_, String>(0)?).unwrap_or(Mode::Off),
                guard_url: row.get(1)?,
                guard_model: row.get(2)?,
                guard_key: match (ciphertext, nonce, version) {
                    (Some(c), Some(n), Some(v)) => Some((c, n, v)),
                    _ => None,
                },
                guard_scope: GuardScope::parse(&row.get::<_, String>(6)?)
                    .unwrap_or(GuardScope::Signal),
                guard_timeout_ms: row.get(7)?,
                guard_concurrency: row.get(8)?,
                ruleset_version: row.get(9)?,
                revision: row.get(10)?,
                updated_by: row.get(11)?,
                updated_ms: row.get(12)?,
            })
        },
    )
    .storage("load request moderation settings")
}

/// New settings values. `guard_key`: `None` keeps the stored key,
/// `Some(None)` clears it, `Some(Some(sealed))` replaces it.
pub struct SettingsUpdate {
    pub mode: Mode,
    pub guard_url: String,
    pub guard_model: String,
    pub guard_key: Option<Option<(String, String, i64)>>,
    pub guard_scope: GuardScope,
    pub guard_timeout_ms: i64,
    pub guard_concurrency: i64,
}

/// Saves the settings if the stored revision is still `expected_revision`.
/// Returns false on a revision conflict.
pub fn save_settings(
    conn: &Connection,
    update: &SettingsUpdate,
    expected_revision: i64,
    actor: &str,
    now_ms: i64,
) -> Result<bool, AppError> {
    let context = "save request moderation settings";
    let changed = match &update.guard_key {
        None => conn.execute(
            "UPDATE request_moderation_settings
             SET mode = ?1, guard_url = ?2, guard_model = ?3, guard_scope = ?4,
                 guard_timeout_ms = ?5, guard_concurrency = ?6,
                 ruleset_version = ruleset_version + 1, revision = revision + 1,
                 updated_by = ?7, updated_ms = ?8
             WHERE id = 1 AND revision = ?9",
            params![
                update.mode.as_str(),
                update.guard_url,
                update.guard_model,
                update.guard_scope.as_str(),
                update.guard_timeout_ms,
                update.guard_concurrency,
                actor,
                now_ms,
                expected_revision
            ],
        ),
        Some(key) => {
            let (ciphertext, nonce, version) = match key {
                Some((c, n, v)) => (Some(c.as_str()), Some(n.as_str()), Some(*v)),
                None => (None, None, None),
            };
            conn.execute(
                "UPDATE request_moderation_settings
                 SET mode = ?1, guard_url = ?2, guard_model = ?3, guard_scope = ?4,
                     guard_timeout_ms = ?5, guard_concurrency = ?6,
                     guard_key_ciphertext = ?7, guard_key_nonce = ?8, guard_key_version = ?9,
                     ruleset_version = ruleset_version + 1, revision = revision + 1,
                     updated_by = ?10, updated_ms = ?11
                 WHERE id = 1 AND revision = ?12",
                params![
                    update.mode.as_str(),
                    update.guard_url,
                    update.guard_model,
                    update.guard_scope.as_str(),
                    update.guard_timeout_ms,
                    update.guard_concurrency,
                    ciphertext,
                    nonce,
                    version,
                    actor,
                    now_ms,
                    expected_revision
                ],
            )
        }
    }
    .storage(context)?;
    Ok(changed == 1)
}

pub fn bump_ruleset_version(conn: &Connection) -> Result<(), AppError> {
    conn.execute(
        "UPDATE request_moderation_settings SET ruleset_version = ruleset_version + 1 WHERE id = 1",
        [],
    )
    .storage("bump request moderation ruleset version")?;
    Ok(())
}

/// Whether anything sealed with the moderation key ring is stored, so a
/// missing key file must not be silently regenerated.
pub fn secrets_exist(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM request_moderation_settings WHERE guard_key_ciphertext IS NOT NULL)
             OR EXISTS(SELECT 1 FROM request_moderation_evidence)
             OR EXISTS(SELECT 1 FROM request_moderation_samples)
             OR EXISTS(SELECT 1 FROM request_moderation_events)",
        [],
        |row| row.get::<_, bool>(0),
    )
    .unwrap_or(true)
}

// ---------------------------------------------------------------- categories

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryRow {
    pub key: String,
    pub name: String,
    pub builtin: bool,
    pub mode: CategoryMode,
    pub model_blockable: bool,
    pub guard_category: Option<String>,
    pub sort: i64,
    pub revision: i64,
}

pub fn load_categories(conn: &Connection) -> Result<Vec<CategoryRow>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT key, name, builtin, mode, model_blockable, guard_category, sort, revision
             FROM request_moderation_categories
             WHERE deleted_ms IS NULL
             ORDER BY sort, key",
        )
        .storage("load request moderation categories")?;
    statement
        .query_map([], |row| {
            Ok(CategoryRow {
                key: row.get(0)?,
                name: row.get(1)?,
                builtin: row.get(2)?,
                mode: CategoryMode::parse(&row.get::<_, String>(3)?)
                    .unwrap_or(CategoryMode::Inherit),
                model_blockable: row.get(4)?,
                guard_category: row.get(5)?,
                sort: row.get(6)?,
                revision: row.get(7)?,
            })
        })
        .storage("load request moderation categories")?
        .collect::<Result<Vec<_>, _>>()
        .storage("load request moderation categories")
}

// --------------------------------------------------------------------- rules

/// A stored rule with its management fields.
#[derive(Debug, Clone)]
pub struct RuleRow {
    pub def: RuleDef,
    pub note: String,
    pub source: String,
    pub builtin_revision: Option<i64>,
    pub builtin_modified: bool,
    pub compile_error: Option<String>,
    pub updated_by: Option<String>,
    pub created_ms: i64,
    pub updated_ms: i64,
    /// The stored JSON did not parse; the rule cannot run.
    pub parse_error: Option<String>,
}

const RULE_COLUMNS: &str = "id, key, name, category, tier, status, match_json, exclusions_json,
    revision, note, source, builtin_revision, builtin_modified, compile_error, updated_by,
    created_ms, updated_ms";

fn rule_from_row(row: &Row<'_>) -> crate::db::Result<RuleRow> {
    let match_json: String = row.get(6)?;
    let exclusions_json: String = row.get(7)?;
    let mut parse_error = None;
    let spec = serde_json::from_str::<MatchSpec>(&match_json).unwrap_or_else(|error| {
        parse_error = Some(format!("match: {error}"));
        MatchSpec::Terms { terms: Vec::new() }
    });
    let exclusions = serde_json::from_str::<Exclusions>(&exclusions_json).unwrap_or_else(|error| {
        parse_error.get_or_insert(format!("exclusions: {error}"));
        Exclusions::default()
    });
    let tier: String = row.get(4)?;
    let status: String = row.get(5)?;
    Ok(RuleRow {
        def: RuleDef {
            id: row.get(0)?,
            key: row.get(1)?,
            name: row.get(2)?,
            category: row.get(3)?,
            tier: Tier::parse(&tier).unwrap_or(Tier::Signal),
            status: RuleStatus::parse(&status).unwrap_or(RuleStatus::Disabled),
            revision: row.get(8)?,
            spec,
            exclusions,
        },
        note: row.get(9)?,
        source: row.get(10)?,
        builtin_revision: row.get(11)?,
        builtin_modified: row.get(12)?,
        compile_error: row.get(13)?,
        updated_by: row.get(14)?,
        created_ms: row.get(15)?,
        updated_ms: row.get(16)?,
        parse_error,
    })
}

/// All live (not deleted) rules, ordered by category and id.
pub fn load_rules(conn: &Connection) -> Result<Vec<RuleRow>, AppError> {
    let sql = format!(
        "SELECT {RULE_COLUMNS} FROM request_moderation_rules
         WHERE deleted_ms IS NULL ORDER BY category, id"
    );
    let mut statement = conn
        .prepare(&sql)
        .storage("load request moderation rules")?;
    statement
        .query_map([], rule_from_row)
        .storage("load request moderation rules")?
        .collect::<Result<Vec<_>, _>>()
        .storage("load request moderation rules")
}

pub fn load_rule(conn: &Connection, id: i64) -> Result<Option<RuleRow>, AppError> {
    let sql = format!(
        "SELECT {RULE_COLUMNS} FROM request_moderation_rules
         WHERE id = ?1 AND deleted_ms IS NULL"
    );
    conn.query_row(&sql, params![id], rule_from_row)
        .optional()
        .storage("load request moderation rule")
}

/// Records which rules failed to compile (and clears the rest).
pub fn set_compile_errors(conn: &Connection, errors: &[(i64, String)]) -> Result<(), AppError> {
    let context = "record request moderation rule errors";
    conn.execute(
        "UPDATE request_moderation_rules SET compile_error = NULL WHERE compile_error IS NOT NULL",
        [],
    )
    .storage(context)?;
    for (id, message) in errors {
        conn.execute(
            "UPDATE request_moderation_rules SET compile_error = ?1 WHERE id = ?2",
            params![message, id],
        )
        .storage(context)?;
    }
    Ok(())
}

/// A rule's full state, stored in each revision row.
pub fn rule_snapshot(row: &RuleRow) -> Value {
    serde_json::json!({
        "key": row.def.key,
        "name": row.def.name,
        "category": row.def.category,
        "tier": row.def.tier.as_str(),
        "status": row.def.status.as_str(),
        "match": row.def.spec,
        "exclusions": row.def.exclusions,
        "note": row.note,
        "source": row.source,
        "builtinRevision": row.builtin_revision,
        "builtinModified": row.builtin_modified,
        "revision": row.def.revision,
    })
}

pub fn insert_revision(
    conn: &Connection,
    row: &RuleRow,
    action: &str,
    actor: Option<&str>,
    now_ms: i64,
) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO request_moderation_rule_revisions
            (rule_id, revision, action, snapshot_json, actor, created_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            row.def.id,
            row.def.revision,
            action,
            rule_snapshot(row).to_string(),
            actor,
            now_ms
        ],
    )
    .storage("record request moderation rule revision")?;
    Ok(())
}

fn builtin_row(
    rule: &BuiltinRule,
    id: i64,
    status: RuleStatus,
    revision: i64,
    now_ms: i64,
) -> RuleRow {
    let mut def = rule.def(id);
    def.status = status;
    def.revision = revision;
    RuleRow {
        def,
        note: rule.note.to_string(),
        source: rule.source.to_string(),
        builtin_revision: Some(rule.revision),
        builtin_modified: false,
        compile_error: None,
        updated_by: None,
        created_ms: now_ms,
        updated_ms: now_ms,
        parse_error: None,
    }
}

fn json_of<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "{}".into())
}

/// Brings the built-in rules up to date:
/// * new rules are inserted, `active` on a fresh install and `trial` when
///   they arrive with an upgrade;
/// * rules the owner never edited follow the shipped definition (their
///   status is kept);
/// * edited rules are left alone (the UI offers the new version);
/// * unedited rules no longer shipped are retired.
///
/// Returns whether anything changed.
pub fn sync_builtin_rules(conn: &Connection, now_ms: i64) -> Result<bool, AppError> {
    let context = "sync built-in request moderation rules";
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .storage(context)?;
    let fresh_install: bool = tx
        .query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM request_moderation_rules WHERE key LIKE 'builtin:%')",
            [],
            |row| row.get(0),
        )
        .storage(context)?;
    let mut changed = false;
    for rule in BUILTIN_RULES {
        let key = rule.db_key();
        let existing: Option<(i64, Option<i64>, bool, i64, Option<i64>)> = tx
            .query_row(
                "SELECT id, builtin_revision, builtin_modified, revision, deleted_ms
                 FROM request_moderation_rules WHERE key = ?1",
                params![key],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional()
            .storage(context)?;
        match existing {
            None => {
                let status = if fresh_install {
                    RuleStatus::Active
                } else {
                    RuleStatus::Trial
                };
                tx.execute(
                    "INSERT INTO request_moderation_rules
                        (key, name, category, tier, status, match_kind, match_json, exclusions_json,
                         note, source, builtin_revision, builtin_modified, revision,
                         created_ms, updated_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, 1, ?12, ?12)",
                    params![
                        key,
                        rule.name,
                        rule.category,
                        rule.tier.as_str(),
                        status.as_str(),
                        rule.spec().kind(),
                        json_of(&rule.spec()),
                        json_of(&rule.exclusions()),
                        rule.note,
                        rule.source,
                        rule.revision,
                        now_ms
                    ],
                )
                .storage(context)?;
                let row = builtin_row(rule, tx.last_insert_rowid(), status, 1, now_ms);
                insert_revision(&tx, &row, "builtin_install", None, now_ms)?;
                changed = true;
            }
            Some((id, shipped, modified, revision, deleted_ms)) => {
                let outdated = shipped.is_none_or(|shipped| shipped < rule.revision);
                if modified || (!outdated && deleted_ms.is_none()) {
                    continue;
                }
                let status: String = tx
                    .query_row(
                        "SELECT status FROM request_moderation_rules WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .storage(context)?;
                let status = RuleStatus::parse(&status).unwrap_or(RuleStatus::Trial);
                tx.execute(
                    "UPDATE request_moderation_rules
                     SET name = ?1, category = ?2, tier = ?3, match_kind = ?4, match_json = ?5,
                         exclusions_json = ?6, note = ?7, source = ?8, builtin_revision = ?9,
                         revision = revision + 1, compile_error = NULL, deleted_ms = NULL,
                         updated_ms = ?10
                     WHERE id = ?11",
                    params![
                        rule.name,
                        rule.category,
                        rule.tier.as_str(),
                        rule.spec().kind(),
                        json_of(&rule.spec()),
                        json_of(&rule.exclusions()),
                        rule.note,
                        rule.source,
                        rule.revision,
                        now_ms,
                        id
                    ],
                )
                .storage(context)?;
                let row = builtin_row(rule, id, status, revision + 1, now_ms);
                insert_revision(&tx, &row, "builtin_update", None, now_ms)?;
                changed = true;
            }
        }
    }
    // Unedited built-in rules that are no longer shipped.
    let shipped: Vec<String> = BUILTIN_RULES.iter().map(BuiltinRule::db_key).collect();
    let mut statement = tx
        .prepare(
            "SELECT id, key FROM request_moderation_rules
             WHERE key LIKE 'builtin:%' AND builtin_modified = 0 AND deleted_ms IS NULL",
        )
        .storage(context)?;
    let live: Vec<(i64, String)> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .storage(context)?
        .collect::<Result<_, _>>()
        .storage(context)?;
    for (id, key) in live {
        if !shipped.contains(&key) {
            tx.execute(
                "UPDATE request_moderation_rules SET deleted_ms = ?1, updated_ms = ?1 WHERE id = ?2",
                params![now_ms, id],
            )
            .storage(context)?;
            changed = true;
        }
    }
    if changed {
        bump_ruleset_version(&tx)?;
    }
    tx.commit().storage(context)?;
    Ok(changed)
}

// -------------------------------------------------------------------- events

#[derive(Debug, Clone)]
pub struct NewHit {
    pub rule_id: i64,
    pub rule_revision: i64,
    pub tier: &'static str,
    pub rule_status: &'static str,
}

#[derive(Debug, Clone)]
pub struct NewEvent {
    pub request_id: String,
    pub created_ms: i64,
    pub mode: Mode,
    /// `blocked` or `observed`.
    pub blocked: bool,
    /// `rule`, `model` or `trial`.
    pub source: &'static str,
    pub category: String,
    pub ingress: &'static str,
    pub method: String,
    pub path: String,
    pub model: Option<String>,
    pub user_id: Option<String>,
    pub gateway_id: Option<String>,
    pub share_id: Option<String>,
    pub share_name: Option<String>,
    pub ruleset_version: i64,
    pub coverage_json: String,
    pub guard_json: Option<String>,
    /// Content tags, newest key first; the first is stored.
    pub content_tags: Vec<String>,
    /// Whether this event may count toward the 30-day violations (before
    /// the 24-hour dedupe).
    pub countable: bool,
    pub hits: Vec<NewHit>,
    /// Sealed evidence: (ciphertext, nonce, key version).
    pub evidence: Option<(String, String, i64)>,
}

/// Writes an event with its hits and evidence. Returns the event id and
/// whether it counted, or `None` when the request already has an event
/// (a unified-API retry of the same inbound request).
pub fn record_event(conn: &Connection, event: &NewEvent) -> Result<Option<(i64, bool)>, AppError> {
    let context = "record request moderation event";
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .storage(context)?;
    let Some(content_tag) = event.content_tags.first() else {
        return Err(AppError::Internal(
            "request moderation event has no content tag".into(),
        ));
    };
    let mut counted =
        event.countable && event.blocked && event.mode == Mode::Enforce && event.user_id.is_some();
    if counted {
        let placeholders = (0..event.content_tags.len())
            .map(|i| format!("?{}", i + 3))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT EXISTS(
                 SELECT 1 FROM request_moderation_events
                 WHERE user_id = ?1 AND counted = 1 AND created_ms > ?2
                   AND content_tag IN ({placeholders}))"
        );
        let mut values: Vec<crate::db::types::Value> = vec![
            crate::db::types::Value::Text(event.user_id.clone().unwrap_or_default()),
            crate::db::types::Value::Integer(event.created_ms - DEDUPE_WINDOW_MS),
        ];
        values.extend(
            event
                .content_tags
                .iter()
                .map(|tag| crate::db::types::Value::Text(tag.clone())),
        );
        let duplicate: bool = tx
            .query_row(&sql, crate::db::params_from_iter(values), |row| row.get(0))
            .storage(context)?;
        counted = !duplicate;
    }
    let inserted = tx
        .execute(
            "INSERT OR IGNORE INTO request_moderation_events
                (request_id, created_ms, mode, action, source, category, ingress, method, path,
                 model, user_id, gateway_id, share_id, share_name, ruleset_version,
                 coverage_json, guard_json, content_tag, counted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
                     ?18, ?19)",
            params![
                event.request_id,
                event.created_ms,
                event.mode.as_str(),
                if event.blocked { "blocked" } else { "observed" },
                event.source,
                event.category,
                event.ingress,
                event.method,
                event.path,
                event.model,
                event.user_id,
                event.gateway_id,
                event.share_id,
                event.share_name,
                event.ruleset_version,
                event.coverage_json,
                event.guard_json,
                content_tag,
                counted
            ],
        )
        .storage(context)?;
    if inserted == 0 {
        return Ok(None);
    }
    let event_id = tx.last_insert_rowid();
    for hit in &event.hits {
        tx.execute(
            "INSERT OR IGNORE INTO request_moderation_event_hits
                (event_id, rule_id, rule_revision, tier, rule_status, created_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                event_id,
                hit.rule_id,
                hit.rule_revision,
                hit.tier,
                hit.rule_status,
                event.created_ms
            ],
        )
        .storage(context)?;
    }
    if let Some((ciphertext, nonce, version)) = &event.evidence {
        tx.execute(
            "INSERT INTO request_moderation_evidence
                (event_id, created_ms, ciphertext, nonce, key_version)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![event_id, event.created_ms, ciphertext, nonce, version],
        )
        .storage(context)?;
    }
    tx.commit().storage(context)?;
    Ok(Some((event_id, counted)))
}

/// Per-rule, per-day counter increments.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DailyCount {
    pub hits: i64,
    pub events: i64,
    pub blocks: i64,
}

pub fn flush_daily(
    conn: &Connection,
    counts: &[((i64, String), DailyCount)],
) -> Result<(), AppError> {
    if counts.is_empty() {
        return Ok(());
    }
    let context = "flush request moderation rule counters";
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .storage(context)?;
    for ((rule_id, day), count) in counts {
        tx.execute(
            "INSERT INTO request_moderation_rule_daily (rule_id, day, hits, events, blocks)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (rule_id, day) DO UPDATE SET
                 hits = hits + excluded.hits,
                 events = events + excluded.events,
                 blocks = blocks + excluded.blocks",
            params![rule_id, day, count.hits, count.events, count.blocks],
        )
        .storage(context)?;
    }
    tx.commit().storage(context)?;
    Ok(())
}

/// Events already stored today per rule (for the per-rule daily cap after a
/// restart).
pub fn events_on_day(conn: &Connection, day: &str) -> Result<HashMap<i64, i64>, AppError> {
    let mut statement = conn
        .prepare("SELECT rule_id, events FROM request_moderation_rule_daily WHERE day = ?1")
        .storage("load request moderation daily events")?;
    statement
        .query_map(params![day], |row| Ok((row.get(0)?, row.get(1)?)))
        .storage("load request moderation daily events")?
        .collect::<Result<HashMap<_, _>, _>>()
        .storage("load request moderation daily events")
}

/// Counted, unrevoked blocks in the last 30 days for each account.
/// Accounts without any are left out.
pub fn violations_30d(
    conn: &Connection,
    user_ids: &[String],
    now_ms: i64,
) -> Result<HashMap<String, i64>, AppError> {
    let mut out = HashMap::new();
    let context = "count request moderation violations";
    for chunk in user_ids.chunks(400) {
        let placeholders = (0..chunk.len())
            .map(|i| format!("?{}", i + 2))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT user_id, COUNT(*) FROM request_moderation_events
             WHERE counted = 1 AND revoked_ms IS NULL AND created_ms > ?1
               AND user_id IN ({placeholders})
             GROUP BY user_id"
        );
        let mut values = vec![crate::db::types::Value::Integer(
            now_ms - VIOLATION_WINDOW_MS,
        )];
        values.extend(
            chunk
                .iter()
                .map(|id| crate::db::types::Value::Text(id.clone())),
        );
        let mut statement = conn.prepare(&sql).storage(context)?;
        let rows = statement
            .query_map(crate::db::params_from_iter(values), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .storage(context)?;
        for row in rows {
            let (user_id, count) = row.storage(context)?;
            out.insert(user_id, count);
        }
    }
    Ok(out)
}

/// Deletes expired evidence (30 days), events and hits (90 days) and old
/// daily counters, a batch at a time. Runs inside the caller's cleanup
/// transaction.
pub fn cleanup(conn: &Connection, now: chrono::DateTime<chrono::Utc>) -> Result<usize, AppError> {
    let context = "clean up request moderation data";
    let now_ms = now.timestamp_millis();
    let mut deleted = conn
        .execute(
            "DELETE FROM request_moderation_evidence WHERE event_id IN (
                 SELECT event_id FROM request_moderation_evidence
                 WHERE created_ms < ?1 LIMIT ?2)",
            params![now_ms - EVIDENCE_RETENTION_MS, CLEANUP_BATCH],
        )
        .storage(context)?;
    // The same ordered batch of expired events, its hits and evidence first.
    let expired = "SELECT id FROM request_moderation_events
                   WHERE created_ms < ?1 ORDER BY id LIMIT ?2";
    let event_cutoff = now_ms - EVENT_RETENTION_MS;
    for table in [
        "request_moderation_event_hits",
        "request_moderation_evidence",
    ] {
        conn.execute(
            &format!("DELETE FROM {table} WHERE event_id IN ({expired})"),
            params![event_cutoff, CLEANUP_BATCH],
        )
        .storage(context)?;
    }
    deleted += conn
        .execute(
            &format!("DELETE FROM request_moderation_events WHERE id IN ({expired})"),
            params![event_cutoff, CLEANUP_BATCH],
        )
        .storage(context)?;
    conn.execute(
        "DELETE FROM request_moderation_rule_daily WHERE day < ?1",
        params![day_of(now_ms - DAILY_RETENTION_MS)],
    )
    .storage(context)?;
    Ok(deleted)
}

/// Public-label projection of [`violations_30d`] for a page of market cards,
/// rental rows or seat rows: one batched read for every distinct account on
/// the page. It never fails the caller — on a storage error it logs a warning
/// and returns no counts, so the page still renders, just without labels.
pub fn violations_30d_or_empty<I>(
    conn: &Connection,
    user_ids: I,
    surface: &str,
) -> HashMap<String, i64>
where
    I: IntoIterator,
    I::Item: Into<String>,
{
    let ids = user_ids
        .into_iter()
        .map(Into::into)
        .filter(|id: &String| !id.is_empty())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    if ids.is_empty() {
        return HashMap::new();
    }
    let now_ms = chrono::Utc::now().timestamp_millis();
    violations_30d(conn, &ids, now_ms).unwrap_or_else(|error| {
        tracing::warn!(surface, %error, "request moderation violation labels unavailable");
        HashMap::new()
    })
}

/// [`violations_30d_or_empty`] keyed by normalized email, for rows that only
/// carry an email (Share authorized-user rows). One query joins the account
/// table, so the lookup is still a single extra read per page; emails with no
/// account or no counted blocks are absent.
pub fn violations_30d_by_email_or_empty<'a, I>(
    conn: &Connection,
    emails: I,
    surface: &str,
) -> HashMap<String, i64>
where
    I: IntoIterator<Item = &'a str>,
{
    let emails = emails
        .into_iter()
        .map(|email| email.trim().to_ascii_lowercase())
        .filter(|email| !email.is_empty())
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    if emails.is_empty() {
        return HashMap::new();
    }
    let since = chrono::Utc::now().timestamp_millis() - VIOLATION_WINDOW_MS;
    let read = || -> Result<HashMap<String, i64>, AppError> {
        let context = "count request moderation violations by email";
        let mut out = HashMap::new();
        for chunk in emails.chunks(400) {
            let placeholders = (0..chunk.len())
                .map(|i| format!("?{}", i + 2))
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!(
                "SELECT u.email_normalized, COUNT(*) FROM users u
                 JOIN request_moderation_events e ON e.user_id = u.id
                 WHERE e.counted = 1 AND e.revoked_ms IS NULL AND e.created_ms > ?1
                   AND u.email_normalized IN ({placeholders})
                 GROUP BY u.email_normalized"
            );
            let mut values = vec![crate::db::types::Value::Integer(since)];
            values.extend(
                chunk
                    .iter()
                    .map(|email| crate::db::types::Value::Text(email.clone())),
            );
            let mut statement = conn.prepare(&sql).storage(context)?;
            let rows = statement
                .query_map(crate::db::params_from_iter(values), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })
                .storage(context)?;
            for row in rows {
                let (email, count) = row.storage(context)?;
                out.insert(email, count);
            }
        }
        Ok(out)
    };
    read().unwrap_or_else(|error| {
        tracing::warn!(surface, %error, "request moderation violation labels unavailable");
        HashMap::new()
    })
}
