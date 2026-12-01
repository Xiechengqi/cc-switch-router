-- Remote shutdown and restart of a Client process, requested from the Router web.
-- A shutdown stays open until the Client comes back with a new process (boot id),
-- which only happens after `tokenswitch-client resume` on the host.
CREATE TABLE installation_process_operations (
    id TEXT PRIMARY KEY,
    installation_id TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('shutdown', 'restart')),
    actor_email TEXT NOT NULL,
    actor_role TEXT NOT NULL CHECK (actor_role IN ('client_owner', 'router_owner', 'tenant')),
    lease_id TEXT,
    reason TEXT,
    strategy TEXT,
    client_operation_id TEXT,
    -- The Client process that received the request; a heartbeat from any other
    -- process closes the operation.
    boot_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('requested', 'accepted', 'failed', 'cleared')),
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    cleared_at TEXT
);

CREATE UNIQUE INDEX installation_process_operations_open
    ON installation_process_operations(installation_id)
    WHERE status IN ('requested', 'accepted');

CREATE INDEX installation_process_operations_by_installation
    ON installation_process_operations(installation_id, created_at);
