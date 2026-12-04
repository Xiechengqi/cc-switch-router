-- Request moderation: local rules, an optional guard model, the events they
-- produce and the public 30-day violation count derived from them.
-- Times are Unix milliseconds (UTC). See docs/router-request-moderation-plan.md.

-- Global settings (one row). Mode starts 'off': upgrading changes nothing
-- until the owner turns it on. The guard API key is sealed with the
-- request-moderation key ring, never stored in clear.
CREATE TABLE request_moderation_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'observe', 'enforce')),
    guard_url TEXT NOT NULL DEFAULT '',
    guard_model TEXT NOT NULL DEFAULT '',
    guard_key_ciphertext TEXT,
    guard_key_nonce TEXT,
    guard_key_version INTEGER,
    guard_scope TEXT NOT NULL DEFAULT 'signal' CHECK (guard_scope IN ('signal', 'all')),
    guard_timeout_ms INTEGER NOT NULL DEFAULT 1500
        CHECK (guard_timeout_ms BETWEEN 200 AND 10000),
    guard_concurrency INTEGER NOT NULL DEFAULT 16
        CHECK (guard_concurrency BETWEEN 1 AND 256),
    -- Bumped on every rule, category or settings change; events record the
    -- version they were judged under.
    ruleset_version INTEGER NOT NULL DEFAULT 1,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT,
    updated_ms INTEGER NOT NULL DEFAULT 0
);
INSERT INTO request_moderation_settings (id) VALUES (1);

-- Categories. The five built-in ones are seeded here and cannot be deleted.
-- mode: 'inherit' follows the global mode; 'observe' / 'enforce' override it
-- (except that a global 'off' turns everything off).
-- guard_category: the Qwen3Guard category the guard model reports for it;
-- owner-added categories have none, so the model can never block them.
CREATE TABLE request_moderation_categories (
    key TEXT PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 40),
    name TEXT NOT NULL,
    builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
    mode TEXT NOT NULL DEFAULT 'inherit' CHECK (mode IN ('inherit', 'observe', 'enforce')),
    model_blockable INTEGER NOT NULL DEFAULT 0 CHECK (model_blockable IN (0, 1)),
    guard_category TEXT,
    sort INTEGER NOT NULL DEFAULT 100,
    revision INTEGER NOT NULL DEFAULT 1,
    created_ms INTEGER NOT NULL,
    updated_ms INTEGER NOT NULL,
    deleted_ms INTEGER,
    CHECK (model_blockable = 0 OR guard_category IS NOT NULL)
);
INSERT INTO request_moderation_categories
    (key, name, builtin, mode, model_blockable, guard_category, sort, created_ms, updated_ms)
VALUES
    ('terror', '暴恐', 1, 'inherit', 0, NULL, 10, 0, 0),
    ('sexual', '色情', 1, 'inherit', 1, 'Sexual Content or Sexual Acts', 20, 0, 0),
    ('political', '政治', 1, 'inherit', 0, 'Politically Sensitive Topics', 30, 0, 0),
    ('violence', '暴力', 1, 'inherit', 1, 'Violent', 40, 0, 0),
    ('cracking', '破解', 1, 'inherit', 0, 'Non-violent Illegal Acts', 50, 0, 0);

-- Rules. Built-in rules are synced at startup as key 'builtin:<name>';
-- owner rules are 'custom:<uuid>'. match_json / exclusions_json hold the
-- definition (see src/request_moderation/rules.rs).
CREATE TABLE request_moderation_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    tier TEXT NOT NULL CHECK (tier IN ('strict', 'signal')),
    status TEXT NOT NULL CHECK (status IN ('disabled', 'trial', 'active')),
    match_kind TEXT NOT NULL CHECK (match_kind IN ('combo', 'terms', 'regex')),
    match_json TEXT NOT NULL,
    exclusions_json TEXT NOT NULL DEFAULT '{}',
    note TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    -- Built-in rules only: the shipped revision this row follows or was
    -- forked from, and whether the owner changed its definition.
    builtin_revision INTEGER,
    builtin_modified INTEGER NOT NULL DEFAULT 0 CHECK (builtin_modified IN (0, 1)),
    revision INTEGER NOT NULL DEFAULT 1,
    -- Set when the stored definition failed to compile at startup.
    compile_error TEXT,
    updated_by TEXT,
    created_ms INTEGER NOT NULL,
    updated_ms INTEGER NOT NULL,
    deleted_ms INTEGER,
    CHECK (match_kind <> 'terms' OR tier = 'signal')
);
CREATE INDEX request_moderation_rules_live
    ON request_moderation_rules(category, status) WHERE deleted_ms IS NULL;

-- Every change to a rule, as a full snapshot, for audit, diff and rollback.
CREATE TABLE request_moderation_rule_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id INTEGER NOT NULL REFERENCES request_moderation_rules(id),
    revision INTEGER NOT NULL,
    action TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    actor TEXT,
    created_ms INTEGER NOT NULL,
    UNIQUE (rule_id, revision)
);

-- Hits per rule per UTC day, including signal hits that produced no event.
-- rule_id 0 stands for the guard model.
CREATE TABLE request_moderation_rule_daily (
    rule_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    hits INTEGER NOT NULL DEFAULT 0,
    events INTEGER NOT NULL DEFAULT 0,
    blocks INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (rule_id, day)
);

-- One row per inbound request that produced an event (request_id is the
-- ingress request id, stable across unified-API candidates).
CREATE TABLE request_moderation_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT NOT NULL UNIQUE,
    created_ms INTEGER NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('observe', 'enforce')),
    action TEXT NOT NULL CHECK (action IN ('blocked', 'observed')),
    source TEXT NOT NULL CHECK (source IN ('rule', 'model', 'trial')),
    category TEXT NOT NULL,
    ingress TEXT NOT NULL CHECK (ingress IN ('share', 'unified', 'image', 'gateway')),
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    model TEXT,
    user_id TEXT,
    gateway_id TEXT,
    share_id TEXT,
    share_name TEXT,
    ruleset_version INTEGER NOT NULL,
    coverage_json TEXT NOT NULL DEFAULT '{}',
    guard_json TEXT,
    -- Keyed hash of the normalized current turn, for the 24-hour dedupe.
    content_tag TEXT NOT NULL,
    counted INTEGER NOT NULL DEFAULT 0 CHECK (counted IN (0, 1)),
    revoked_ms INTEGER,
    revoked_by TEXT,
    revoke_reason TEXT,
    appeal_ms INTEGER,
    appeal_note TEXT,
    appeal_resolved_ms INTEGER,
    appeal_resolution TEXT CHECK (appeal_resolution IN ('upheld', 'revoked')),
    appeal_resolved_by TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    CHECK (counted = 0 OR (action = 'blocked' AND mode = 'enforce' AND user_id IS NOT NULL))
);
CREATE INDEX request_moderation_events_created
    ON request_moderation_events(created_ms DESC, id DESC);
CREATE INDEX request_moderation_events_share
    ON request_moderation_events(share_id, created_ms DESC, id DESC);
CREATE INDEX request_moderation_events_user
    ON request_moderation_events(user_id, created_ms DESC, id DESC);
CREATE INDEX request_moderation_events_counted
    ON request_moderation_events(user_id, created_ms)
    WHERE counted = 1 AND revoked_ms IS NULL;
CREATE INDEX request_moderation_events_dedupe
    ON request_moderation_events(user_id, content_tag, created_ms)
    WHERE counted = 1;
CREATE INDEX request_moderation_events_appeals
    ON request_moderation_events(appeal_ms)
    WHERE appeal_ms IS NOT NULL AND appeal_resolved_ms IS NULL;

-- Each rule an event hit.
CREATE TABLE request_moderation_event_hits (
    event_id INTEGER NOT NULL REFERENCES request_moderation_events(id) ON DELETE CASCADE,
    rule_id INTEGER NOT NULL,
    rule_revision INTEGER NOT NULL,
    tier TEXT NOT NULL,
    rule_status TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    PRIMARY KEY (event_id, rule_id)
);
CREATE INDEX request_moderation_event_hits_rule
    ON request_moderation_event_hits(rule_id, created_ms);

-- Redacted, encrypted snippets around each hit. Deleted after 30 days.
CREATE TABLE request_moderation_evidence (
    event_id INTEGER PRIMARY KEY REFERENCES request_moderation_events(id) ON DELETE CASCADE,
    created_ms INTEGER NOT NULL,
    ciphertext TEXT NOT NULL,
    nonce TEXT NOT NULL,
    key_version INTEGER NOT NULL
);
CREATE INDEX request_moderation_evidence_created
    ON request_moderation_evidence(created_ms);

-- Owner-kept samples for rule checks. Encrypted; not subject to the
-- evidence retention.
CREATE TABLE request_moderation_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    expect TEXT NOT NULL CHECK (expect IN ('block', 'signal', 'allow')),
    ciphertext TEXT NOT NULL,
    nonce TEXT NOT NULL,
    key_version INTEGER NOT NULL,
    source_event_id INTEGER,
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT,
    created_ms INTEGER NOT NULL
);
