-- The Agent CLI the Router recognised for a request (`claude-code`, `codex`,
-- `grok`, `agy`, `opencode`, `pi`). Router-side and display only: it feeds the
-- home-map ticker and never billing or capacity, which keep reading the app
-- family in `request_agent`. Clients never send it; NULL means not recognised.
ALTER TABLE share_request_logs ADD COLUMN agent_key TEXT;
