//! Owner management of rules, categories and samples. Every write checks the
//! expected revision, records a rule revision where it applies, and bumps
//! the rule-set version so all instances reload.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::CategoryMode;
use super::builtin::BUILTIN_RULES;
use super::rules::{Exclusions, MatchSpec, RuleDef, RuleError, RuleStatus, Tier, validate};
use super::store::{self, DAY_MS, RuleRow};
use crate::db::{Connection, OptionalExtension, TransactionBehavior, params};
use crate::error::AppError;
use crate::market_wallet_policy::db_error;
use axum::http::StatusCode;

pub const MAX_NAME_CHARS: usize = 80;
pub const MAX_NOTE_CHARS: usize = 500;
pub const MAX_CATEGORIES: i64 = 50;
pub const MAX_SAMPLES: i64 = 2000;
pub const MAX_SAMPLE_CHARS: usize = 4000;

pub fn conflict(what: &str, current: i64) -> AppError {
    AppError::Coded {
        status: StatusCode::CONFLICT,
        code: "request_moderation_conflict",
        message: format!("{what} changed; reload before saving"),
        details: serde_json::json!({ "currentRevision": current }),
    }
}

pub fn invalid(code: &'static str, message: impl Into<String>, details: Value) -> AppError {
    AppError::coded_bad_request(code, message.into(), details)
}

pub fn rule_invalid(error: &RuleError) -> AppError {
    invalid(
        "request_moderation_rule_invalid",
        error.to_string(),
        serde_json::json!({ "field": error.field, "message": error.message }),
    )
}

/// A rule as the owner edits it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleDraft {
    pub name: String,
    pub category: String,
    pub tier: Tier,
    #[serde(rename = "match")]
    pub spec: MatchSpec,
    #[serde(default)]
    pub exclusions: Exclusions,
    #[serde(default)]
    pub note: String,
}

fn clean_list(list: &mut Vec<String>) {
    for word in list.iter_mut() {
        *word = word.trim().to_string();
    }
    list.retain(|word| !word.is_empty());
    let mut seen = std::collections::HashSet::new();
    list.retain(|word| seen.insert(word.clone()));
}

impl RuleDraft {
    /// Trims the draft and checks it as a definition (`id` 0, `key` empty).
    pub fn to_def(&self, conn: &Connection) -> Result<RuleDef, AppError> {
        let name = self.name.trim().to_string();
        if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
            return Err(invalid(
                "request_moderation_rule_invalid",
                "name must be 1-80 characters",
                serde_json::json!({ "field": "name" }),
            ));
        }
        if self.note.chars().count() > MAX_NOTE_CHARS {
            return Err(invalid(
                "request_moderation_rule_invalid",
                "note is too long",
                serde_json::json!({ "field": "note" }),
            ));
        }
        let category = self.category.trim().to_string();
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM request_moderation_categories
                               WHERE key = ?1 AND deleted_ms IS NULL)",
                params![category],
                |row| row.get(0),
            )
            .map_err(db_error("check request moderation category"))?;
        if !exists {
            return Err(invalid(
                "request_moderation_rule_invalid",
                "unknown category",
                serde_json::json!({ "field": "category" }),
            ));
        }
        let mut spec = self.spec.clone();
        match &mut spec {
            MatchSpec::Combo {
                actions, objects, ..
            } => {
                clean_list(actions);
                clean_list(objects);
            }
            MatchSpec::Terms { terms } => clean_list(terms),
            MatchSpec::Regex { pattern } => *pattern = pattern.trim().to_string(),
        }
        let mut exclusions = self.exclusions.clone();
        clean_list(&mut exclusions.terms);
        clean_list(&mut exclusions.patterns);
        let def = RuleDef {
            id: 0,
            key: String::new(),
            name,
            category,
            tier: self.tier,
            status: RuleStatus::Trial,
            revision: 0,
            spec,
            exclusions,
        };
        validate(&def).map_err(|error| rule_invalid(&error))?;
        Ok(def)
    }
}

fn json_of<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "{}".into())
}

fn begin<'c>(
    conn: &'c Connection,
    context: &'static str,
) -> Result<crate::db::Transaction<'c>, AppError> {
    conn.transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error(context))
}

fn live_rule(conn: &Connection, id: i64) -> Result<RuleRow, AppError> {
    store::load_rule(conn, id)?.ok_or_else(|| AppError::NotFound("rule not found".into()))
}

/// Writes `row` over the stored rule (by id) and records the revision.
fn persist(
    conn: &Connection,
    row: &RuleRow,
    action: &str,
    actor: &str,
    now_ms: i64,
) -> Result<(), AppError> {
    let context = "save request moderation rule";
    conn.execute(
        "UPDATE request_moderation_rules
         SET name = ?1, category = ?2, tier = ?3, status = ?4, match_kind = ?5, match_json = ?6,
             exclusions_json = ?7, note = ?8, builtin_revision = ?9, builtin_modified = ?10,
             revision = ?11, compile_error = NULL, updated_by = ?12, updated_ms = ?13
         WHERE id = ?14 AND deleted_ms IS NULL",
        params![
            row.def.name,
            row.def.category,
            row.def.tier.as_str(),
            row.def.status.as_str(),
            row.def.spec.kind(),
            json_of(&row.def.spec),
            json_of(&row.def.exclusions),
            row.note,
            row.builtin_revision,
            row.builtin_modified,
            row.def.revision,
            actor,
            now_ms,
            row.def.id
        ],
    )
    .map_err(db_error(context))?;
    store::insert_revision(conn, row, action, Some(actor), now_ms)?;
    store::bump_ruleset_version(conn)?;
    Ok(())
}

pub fn create_rule(
    conn: &Connection,
    draft: &RuleDraft,
    activate: bool,
    actor: &str,
    now_ms: i64,
) -> Result<RuleRow, AppError> {
    let context = "create request moderation rule";
    let mut def = draft.to_def(conn)?;
    let tx = begin(conn, context)?;
    let live: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM request_moderation_rules WHERE deleted_ms IS NULL",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(db_error(context))?;
    if live as usize >= super::rules::MAX_RULES {
        return Err(invalid(
            "request_moderation_rule_limit",
            "rule limit reached",
            serde_json::json!({ "max": super::rules::MAX_RULES }),
        ));
    }
    def.status = if activate {
        RuleStatus::Active
    } else {
        RuleStatus::Trial
    };
    def.key = format!("custom:{}", uuid::Uuid::new_v4().simple());
    def.revision = 1;
    tx.execute(
        "INSERT INTO request_moderation_rules
            (key, name, category, tier, status, match_kind, match_json, exclusions_json, note,
             source, revision, updated_by, created_ms, updated_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '', 1, ?10, ?11, ?11)",
        params![
            def.key,
            def.name,
            def.category,
            def.tier.as_str(),
            def.status.as_str(),
            def.spec.kind(),
            json_of(&def.spec),
            json_of(&def.exclusions),
            draft.note.trim(),
            actor,
            now_ms
        ],
    )
    .map_err(db_error(context))?;
    let id = tx.last_insert_rowid();
    let row = live_rule(&tx, id)?;
    store::insert_revision(&tx, &row, "create", Some(actor), now_ms)?;
    store::bump_ruleset_version(&tx)?;
    tx.commit().map_err(db_error(context))?;
    Ok(row)
}

/// Saves a new definition. An edited rule goes back to trial unless
/// `activate`; a disabled rule stays disabled.
pub fn update_rule(
    conn: &Connection,
    id: i64,
    expected_revision: i64,
    draft: &RuleDraft,
    activate: bool,
    actor: &str,
    now_ms: i64,
) -> Result<(RuleRow, RuleRow), AppError> {
    let context = "update request moderation rule";
    let def = draft.to_def(conn)?;
    let tx = begin(conn, context)?;
    let before = live_rule(&tx, id)?;
    if before.def.revision != expected_revision {
        return Err(conflict("rule", before.def.revision));
    }
    let mut row = before.clone();
    let definition_changed = row.def.spec != def.spec
        || row.def.exclusions != def.exclusions
        || row.def.tier != def.tier
        || row.def.category != def.category;
    row.def.name = def.name;
    row.def.category = def.category;
    row.def.tier = def.tier;
    row.def.spec = def.spec;
    row.def.exclusions = def.exclusions;
    row.note = draft.note.trim().to_string();
    row.def.revision += 1;
    if row.builtin_revision.is_some() && definition_changed {
        row.builtin_modified = true;
    }
    row.def.status = match (before.def.status, activate) {
        (RuleStatus::Disabled, _) => RuleStatus::Disabled,
        (_, true) => RuleStatus::Active,
        (status, false) if definition_changed => {
            if status == RuleStatus::Active {
                RuleStatus::Trial
            } else {
                status
            }
        }
        (status, false) => status,
    };
    persist(
        &tx,
        &row,
        if activate {
            "update_activate"
        } else {
            "update"
        },
        actor,
        now_ms,
    )?;
    tx.commit().map_err(db_error(context))?;
    Ok((before, row))
}

pub fn set_rule_status(
    conn: &Connection,
    id: i64,
    expected_revision: i64,
    status: RuleStatus,
    actor: &str,
    now_ms: i64,
) -> Result<(RuleRow, RuleRow), AppError> {
    let context = "set request moderation rule status";
    let tx = begin(conn, context)?;
    let before = live_rule(&tx, id)?;
    if before.def.revision != expected_revision {
        return Err(conflict("rule", before.def.revision));
    }
    let mut row = before.clone();
    row.def.status = status;
    row.def.revision += 1;
    persist(&tx, &row, "status", actor, now_ms)?;
    tx.commit().map_err(db_error(context))?;
    Ok((before, row))
}

/// Soft-deletes an owner rule. Built-in rules can only be disabled.
pub fn delete_rule(
    conn: &Connection,
    id: i64,
    expected_revision: i64,
    actor: &str,
    now_ms: i64,
) -> Result<RuleRow, AppError> {
    let context = "delete request moderation rule";
    let tx = begin(conn, context)?;
    let before = live_rule(&tx, id)?;
    if before.def.revision != expected_revision {
        return Err(conflict("rule", before.def.revision));
    }
    if before.builtin_revision.is_some() {
        return Err(invalid(
            "request_moderation_builtin_rule",
            "built-in rules can be disabled but not deleted",
            Value::Null,
        ));
    }
    let mut row = before.clone();
    row.def.revision += 1;
    tx.execute(
        "UPDATE request_moderation_rules
         SET deleted_ms = ?1, updated_ms = ?1, updated_by = ?2, revision = ?3
         WHERE id = ?4",
        params![now_ms, actor, row.def.revision, id],
    )
    .map_err(db_error(context))?;
    store::insert_revision(&tx, &row, "delete", Some(actor), now_ms)?;
    store::bump_ruleset_version(&tx)?;
    tx.commit().map_err(db_error(context))?;
    Ok(before)
}

/// Resets a built-in rule to the shipped definition ("restore default" and
/// "adopt the new version"). The status is kept.
pub fn reset_builtin(
    conn: &Connection,
    id: i64,
    expected_revision: i64,
    action: &str,
    actor: &str,
    now_ms: i64,
) -> Result<(RuleRow, RuleRow), AppError> {
    let context = "reset request moderation rule";
    let tx = begin(conn, context)?;
    let before = live_rule(&tx, id)?;
    if before.def.revision != expected_revision {
        return Err(conflict("rule", before.def.revision));
    }
    let shipped = BUILTIN_RULES
        .iter()
        .find(|rule| rule.db_key() == before.def.key)
        .ok_or_else(|| {
            invalid(
                "request_moderation_builtin_rule",
                "not a shipped built-in rule",
                Value::Null,
            )
        })?;
    let mut row = before.clone();
    let def = shipped.def(id);
    row.def.name = def.name;
    row.def.category = def.category;
    row.def.tier = def.tier;
    row.def.spec = def.spec;
    row.def.exclusions = def.exclusions;
    row.def.revision += 1;
    row.note = shipped.note.to_string();
    row.builtin_revision = Some(shipped.revision);
    row.builtin_modified = false;
    persist(&tx, &row, action, actor, now_ms)?;
    tx.commit().map_err(db_error(context))?;
    Ok((before, row))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionRow {
    pub revision: i64,
    pub action: String,
    pub snapshot: Value,
    pub actor: Option<String>,
    pub created_ms: i64,
}

pub fn list_revisions(conn: &Connection, id: i64) -> Result<Vec<RevisionRow>, AppError> {
    let context = "list request moderation rule revisions";
    let mut statement = conn
        .prepare(
            "SELECT revision, action, snapshot_json, actor, created_ms
             FROM request_moderation_rule_revisions
             WHERE rule_id = ?1 ORDER BY revision DESC LIMIT 100",
        )
        .map_err(db_error(context))?;
    statement
        .query_map(params![id], |row| {
            let snapshot: String = row.get(2)?;
            Ok(RevisionRow {
                revision: row.get(0)?,
                action: row.get(1)?,
                snapshot: serde_json::from_str(&snapshot).unwrap_or(Value::Null),
                actor: row.get(3)?,
                created_ms: row.get(4)?,
            })
        })
        .map_err(db_error(context))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error(context))
}

/// Restores the definition stored in revision `target` as a new revision.
/// The rule goes to trial (or stays disabled) like any edit.
pub fn rollback_rule(
    conn: &Connection,
    id: i64,
    expected_revision: i64,
    target: i64,
    actor: &str,
    now_ms: i64,
) -> Result<(RuleRow, RuleRow), AppError> {
    let context = "roll back request moderation rule";
    let snapshot: Option<String> = conn
        .query_row(
            "SELECT snapshot_json FROM request_moderation_rule_revisions
             WHERE rule_id = ?1 AND revision = ?2",
            params![id, target],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error(context))?;
    let snapshot: Value = snapshot
        .and_then(|s| serde_json::from_str(&s).ok())
        .ok_or_else(|| AppError::NotFound("revision not found".into()))?;
    let draft = RuleDraft {
        name: snapshot["name"].as_str().unwrap_or_default().to_string(),
        category: snapshot["category"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        tier: snapshot["tier"]
            .as_str()
            .and_then(Tier::parse)
            .unwrap_or(Tier::Signal),
        spec: serde_json::from_value(snapshot["match"].clone()).map_err(|error| {
            AppError::Internal(format!("stored rule revision unreadable: {error}"))
        })?,
        exclusions: serde_json::from_value(snapshot["exclusions"].clone()).unwrap_or_default(),
        note: snapshot["note"].as_str().unwrap_or_default().to_string(),
    };
    update_rule(conn, id, expected_revision, &draft, false, actor, now_ms)
}

// --------------------------------------------------------------- statistics

#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleStats {
    pub hits7d: i64,
    pub hits30d: i64,
    pub blocks7d: i64,
    pub blocks30d: i64,
    pub events30d: i64,
    pub revoked30d: i64,
    pub appeals30d: i64,
}

impl RuleStats {
    /// Share of the 30-day blocks that were revoked, in percent.
    pub fn revoke_rate(&self) -> i64 {
        if self.blocks30d == 0 {
            0
        } else {
            self.revoked30d * 100 / self.blocks30d
        }
    }
}

/// Per-rule statistics for the last 7 and 30 days. `pending` holds counters
/// not yet flushed. Rule id 0 is the guard model.
pub fn rule_stats(
    conn: &Connection,
    now_ms: i64,
    pending: &[((i64, String), store::DailyCount)],
) -> Result<HashMap<i64, RuleStats>, AppError> {
    let context = "read request moderation rule statistics";
    let day7 = store::day_of(now_ms - 6 * DAY_MS);
    let day30 = store::day_of(now_ms - 29 * DAY_MS);
    let mut stats: HashMap<i64, RuleStats> = HashMap::new();
    let mut add = |rule_id: i64, day: &str, hits: i64, blocks: i64| {
        let entry = stats.entry(rule_id).or_default();
        if day >= day30.as_str() {
            entry.hits30d += hits;
            entry.blocks30d += blocks;
        }
        if day >= day7.as_str() {
            entry.hits7d += hits;
            entry.blocks7d += blocks;
        }
    };
    {
        let mut statement = conn
            .prepare(
                "SELECT rule_id, day, hits, blocks FROM request_moderation_rule_daily
                 WHERE day >= ?1",
            )
            .map_err(db_error(context))?;
        let rows = statement
            .query_map(params![day30], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(db_error(context))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error(context))?;
        for (rule_id, day, hits, blocks) in rows {
            add(rule_id, &day, hits, blocks);
        }
    }
    for ((rule_id, day), count) in pending {
        add(*rule_id, day, count.hits, count.blocks);
    }
    let since = now_ms - 30 * DAY_MS;
    let mut statement = conn
        .prepare(
            "SELECT h.rule_id, COUNT(*),
                    SUM(CASE WHEN e.revoked_ms IS NOT NULL AND e.action = 'blocked' THEN 1 ELSE 0 END),
                    SUM(CASE WHEN e.appeal_ms IS NOT NULL THEN 1 ELSE 0 END)
             FROM request_moderation_event_hits h
             JOIN request_moderation_events e ON e.id = h.event_id
             WHERE h.created_ms >= ?1
             GROUP BY h.rule_id",
        )
        .map_err(db_error(context))?;
    let rows = statement
        .query_map(params![since], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<i64>>(2)?.unwrap_or(0),
                row.get::<_, Option<i64>>(3)?.unwrap_or(0),
            ))
        })
        .map_err(db_error(context))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error(context))?;
    for (rule_id, events, revoked, appeals) in rows {
        let entry = stats.entry(rule_id).or_default();
        entry.events30d = events;
        entry.revoked30d = revoked;
        entry.appeals30d = appeals;
    }
    Ok(stats)
}

// --------------------------------------------------------------- categories

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CategoryDraft {
    pub key: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CategoryUpdate {
    pub expected_revision: i64,
    pub name: Option<String>,
    pub mode: Option<CategoryMode>,
    pub model_blockable: Option<bool>,
}

fn valid_category_key(key: &str) -> bool {
    (1..=40).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

pub fn create_category(
    conn: &Connection,
    draft: &CategoryDraft,
    now_ms: i64,
) -> Result<(), AppError> {
    let context = "create request moderation category";
    let key = draft.key.trim().to_ascii_lowercase();
    let name = draft.name.trim();
    if !valid_category_key(&key) || name.is_empty() || name.chars().count() > 40 {
        return Err(invalid(
            "request_moderation_category_invalid",
            "key must be 1-40 of a-z, 0-9, _ or -, name 1-40 characters",
            Value::Null,
        ));
    }
    let tx = begin(conn, context)?;
    let (count, existing): (i64, Option<Option<i64>>) = (
        tx.query_row(
            "SELECT COUNT(*) FROM request_moderation_categories WHERE deleted_ms IS NULL",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(db_error(context))?,
        tx.query_row(
            "SELECT deleted_ms FROM request_moderation_categories WHERE key = ?1",
            params![key],
            |row| row.get::<_, Option<i64>>(0),
        )
        .optional()
        .map_err(db_error(context))?,
    );
    if count >= MAX_CATEGORIES {
        return Err(invalid(
            "request_moderation_category_limit",
            "category limit reached",
            serde_json::json!({ "max": MAX_CATEGORIES }),
        ));
    }
    match existing {
        Some(None) => {
            return Err(invalid(
                "request_moderation_category_exists",
                "category already exists",
                Value::Null,
            ));
        }
        Some(Some(_)) => {
            tx.execute(
                "UPDATE request_moderation_categories
                 SET name = ?1, mode = 'inherit', deleted_ms = NULL, updated_ms = ?2,
                     revision = revision + 1
                 WHERE key = ?3",
                params![name, now_ms, key],
            )
            .map_err(db_error(context))?;
        }
        None => {
            tx.execute(
                "INSERT INTO request_moderation_categories
                    (key, name, builtin, mode, model_blockable, guard_category, sort, created_ms, updated_ms)
                 VALUES (?1, ?2, 0, 'inherit', 0, NULL, 100, ?3, ?3)",
                params![key, name, now_ms],
            )
            .map_err(db_error(context))?;
        }
    }
    store::bump_ruleset_version(&tx)?;
    tx.commit().map_err(db_error(context))?;
    Ok(())
}

pub fn update_category(
    conn: &Connection,
    key: &str,
    update: &CategoryUpdate,
    now_ms: i64,
) -> Result<(store::CategoryRow, store::CategoryRow), AppError> {
    let context = "update request moderation category";
    let tx = begin(conn, context)?;
    let before = store::load_categories(&tx)?
        .into_iter()
        .find(|c| c.key == key)
        .ok_or_else(|| AppError::NotFound("category not found".into()))?;
    if before.revision != update.expected_revision {
        return Err(conflict("category", before.revision));
    }
    let mut after = before.clone();
    if let Some(name) = &update.name {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 40 {
            return Err(invalid(
                "request_moderation_category_invalid",
                "name must be 1-40 characters",
                Value::Null,
            ));
        }
        after.name = name.to_string();
    }
    if let Some(mode) = update.mode {
        after.mode = mode;
    }
    if let Some(blockable) = update.model_blockable {
        if blockable && after.guard_category.is_none() {
            return Err(invalid(
                "request_moderation_category_not_blockable",
                "the guard model has no matching category",
                Value::Null,
            ));
        }
        after.model_blockable = blockable;
    }
    after.revision += 1;
    tx.execute(
        "UPDATE request_moderation_categories
         SET name = ?1, mode = ?2, model_blockable = ?3, revision = ?4, updated_ms = ?5
         WHERE key = ?6",
        params![
            after.name,
            after.mode.as_str(),
            after.model_blockable,
            after.revision,
            now_ms,
            key
        ],
    )
    .map_err(db_error(context))?;
    store::bump_ruleset_version(&tx)?;
    tx.commit().map_err(db_error(context))?;
    Ok((before, after))
}

/// Deletes an owner category that no live rule uses.
pub fn delete_category(
    conn: &Connection,
    key: &str,
    expected_revision: i64,
    now_ms: i64,
) -> Result<(), AppError> {
    let context = "delete request moderation category";
    let tx = begin(conn, context)?;
    let category = store::load_categories(&tx)?
        .into_iter()
        .find(|c| c.key == key)
        .ok_or_else(|| AppError::NotFound("category not found".into()))?;
    if category.revision != expected_revision {
        return Err(conflict("category", category.revision));
    }
    if category.builtin {
        return Err(invalid(
            "request_moderation_builtin_category",
            "built-in categories cannot be deleted",
            Value::Null,
        ));
    }
    let used: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM request_moderation_rules
                           WHERE category = ?1 AND deleted_ms IS NULL)",
            params![key],
            |row| row.get::<_, bool>(0),
        )
        .map_err(db_error(context))?;
    if used {
        return Err(invalid(
            "request_moderation_category_in_use",
            "delete or move the category's rules first",
            Value::Null,
        ));
    }
    tx.execute(
        "UPDATE request_moderation_categories SET deleted_ms = ?1, updated_ms = ?1,
             revision = revision + 1
         WHERE key = ?2",
        params![now_ms, key],
    )
    .map_err(db_error(context))?;
    store::bump_ruleset_version(&tx)?;
    tx.commit().map_err(db_error(context))?;
    Ok(())
}

// ------------------------------------------------------------------ samples

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Expect {
    Block,
    Signal,
    Allow,
}

impl Expect {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Block => "block",
            Self::Signal => "signal",
            Self::Allow => "allow",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "block" => Some(Self::Block),
            "signal" => Some(Self::Signal),
            "allow" => Some(Self::Allow),
            _ => None,
        }
    }
}

/// A stored sample, still sealed.
#[derive(Debug, Clone)]
pub struct SampleRow {
    pub id: i64,
    pub category: String,
    pub expect: Expect,
    pub sealed: (String, String, i64),
    pub source_event_id: Option<i64>,
    pub note: String,
    pub created_by: Option<String>,
    pub created_ms: i64,
}

pub fn list_samples(conn: &Connection) -> Result<Vec<SampleRow>, AppError> {
    let context = "list request moderation samples";
    let mut statement = conn
        .prepare(
            "SELECT id, category, expect, ciphertext, nonce, key_version, source_event_id, note,
                    created_by, created_ms
             FROM request_moderation_samples ORDER BY id DESC",
        )
        .map_err(db_error(context))?;
    statement
        .query_map([], |row| {
            Ok(SampleRow {
                id: row.get(0)?,
                category: row.get(1)?,
                expect: Expect::parse(&row.get::<_, String>(2)?).unwrap_or(Expect::Allow),
                sealed: (row.get(3)?, row.get(4)?, row.get(5)?),
                source_event_id: row.get(6)?,
                note: row.get(7)?,
                created_by: row.get(8)?,
                created_ms: row.get(9)?,
            })
        })
        .map_err(db_error(context))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error(context))
}

#[allow(clippy::too_many_arguments)]
pub fn insert_sample(
    conn: &Connection,
    category: &str,
    expect: Expect,
    sealed: &(String, String, i64),
    source_event_id: Option<i64>,
    note: &str,
    actor: &str,
    now_ms: i64,
) -> Result<i64, AppError> {
    let context = "save request moderation sample";
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM request_moderation_samples",
            [],
            |row| row.get(0),
        )
        .map_err(db_error(context))?;
    if count >= MAX_SAMPLES {
        return Err(invalid(
            "request_moderation_sample_limit",
            "sample limit reached",
            serde_json::json!({ "max": MAX_SAMPLES }),
        ));
    }
    conn.execute(
        "INSERT INTO request_moderation_samples
            (category, expect, ciphertext, nonce, key_version, source_event_id, note, created_by,
             created_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            category,
            expect.as_str(),
            sealed.0,
            sealed.1,
            sealed.2,
            source_event_id,
            note,
            actor,
            now_ms
        ],
    )
    .map_err(db_error(context))?;
    Ok(conn.last_insert_rowid())
}

pub fn delete_sample(conn: &Connection, id: i64) -> Result<bool, AppError> {
    conn.execute(
        "DELETE FROM request_moderation_samples WHERE id = ?1",
        params![id],
    )
    .map(|n| n > 0)
    .map_err(db_error("delete request moderation sample"))
}
