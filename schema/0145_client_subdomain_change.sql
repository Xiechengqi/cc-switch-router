-- "Change subdomain" replaces the old two-Client takeover. A Client moves to
-- either a free label (claim_free, no other Client involved) or the label of
-- one of the owner's offline Clients (adopt_offline, which retires that Client
-- exactly like the old takeover did). The table keeps its name so the Client
-- authorization endpoint and recovery rows stay compatible.
PRAGMA legacy_alter_table = ON;
CREATE TABLE client_subdomain_takeovers_v2 (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK (mode IN ('claim_free', 'adopt_offline')),
    target_installation_id TEXT NOT NULL,
    source_installation_id TEXT,
    owner_email TEXT NOT NULL,
    target_original_subdomain TEXT NOT NULL,
    adopted_subdomain TEXT NOT NULL,
    source_retired_subdomain TEXT,
    status TEXT NOT NULL CHECK (status IN (
        'preparing', 'server_prepared', 'router_committed',
        'server_committed', 'completed', 'failed'
    )),
    activate_at_ms INTEGER NOT NULL,
    old_routes_json TEXT NOT NULL DEFAULT '[]',
    new_routes_json TEXT NOT NULL DEFAULT '[]',
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    server_prepared_at TEXT,
    router_committed_at TEXT,
    server_committed_at TEXT,
    completed_at TEXT,
    CHECK (
        (mode = 'claim_free'
            AND source_installation_id IS NULL
            AND source_retired_subdomain IS NULL)
        OR (mode = 'adopt_offline'
            AND source_installation_id IS NOT NULL
            AND source_retired_subdomain IS NOT NULL)
    )
);
INSERT INTO client_subdomain_takeovers_v2 (
    id, mode, target_installation_id, source_installation_id, owner_email,
    target_original_subdomain, adopted_subdomain, source_retired_subdomain,
    status, activate_at_ms, old_routes_json, new_routes_json, last_error,
    created_at, updated_at, server_prepared_at, router_committed_at,
    server_committed_at, completed_at
)
SELECT
    id, 'adopt_offline', target_installation_id, source_installation_id, owner_email,
    target_original_subdomain, adopted_subdomain, source_retired_subdomain,
    status, activate_at_ms, old_routes_json, new_routes_json, last_error,
    created_at, updated_at, server_prepared_at, router_committed_at,
    server_committed_at, completed_at
FROM client_subdomain_takeovers;
DROP TABLE client_subdomain_takeovers;
ALTER TABLE client_subdomain_takeovers_v2 RENAME TO client_subdomain_takeovers;
PRAGMA legacy_alter_table = OFF;

CREATE UNIQUE INDEX idx_client_subdomain_takeovers_active_target
    ON client_subdomain_takeovers(target_installation_id)
    WHERE status NOT IN ('completed', 'failed');
CREATE UNIQUE INDEX idx_client_subdomain_takeovers_active_source
    ON client_subdomain_takeovers(source_installation_id)
    WHERE source_installation_id IS NOT NULL AND status NOT IN ('completed', 'failed');
-- Two Clients can never race for the same free label.
CREATE UNIQUE INDEX idx_client_subdomain_takeovers_active_label
    ON client_subdomain_takeovers(adopted_subdomain COLLATE NOCASE)
    WHERE status NOT IN ('completed', 'failed');
CREATE INDEX idx_client_subdomain_takeovers_recovery
    ON client_subdomain_takeovers(status, updated_at);
-- Rate limit lookups: successful changes of one Client in the last day.
CREATE INDEX idx_client_subdomain_takeovers_target_created
    ON client_subdomain_takeovers(target_installation_id, created_at);

-- A tombstoned public host label that is reused is moved here first, so the
-- catalog keeps one row per label and the old binding stays auditable.
CREATE TABLE public_host_label_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL COLLATE NOCASE,
    route_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    installation_id TEXT,
    target_lane_id TEXT NOT NULL,
    lifecycle TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    released_at TEXT NOT NULL,
    released_reason TEXT NOT NULL
);
CREATE INDEX idx_public_host_label_history_label
    ON public_host_label_history(label, released_at);
CREATE INDEX idx_public_host_label_history_subject
    ON public_host_label_history(kind, subject_id);
