-- C2C is retired; the voucher market is the only user-to-user balance market.
-- `validate_c2c_retirement` refuses this migration while any C2C order, payment
-- review or reconciliation case is still unfinished, so no reserved credit is
-- stranded. The C2C tables stay as a read-only archive; no code reads them.

-- Dispute handlers, seller suspensions and purchase attempts were shared with
-- the voucher market through C2C tables. They now have voucher-owned tables.
CREATE TABLE market_voucher_dispute_handlers (
    user_id TEXT PRIMARY KEY REFERENCES users(id),
    version INTEGER NOT NULL CHECK(version > 0),
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    granted_by TEXT NOT NULL REFERENCES users(id),
    updated_at TEXT NOT NULL
);
INSERT INTO market_voucher_dispute_handlers(user_id,version,enabled,granted_by,updated_at)
SELECT user_id,version,enabled,granted_by,updated_at FROM market_c2c_dispute_handlers;

CREATE TABLE market_voucher_seller_suspensions (
    user_id TEXT PRIMARY KEY REFERENCES users(id),
    version INTEGER NOT NULL CHECK(version > 0),
    suspended INTEGER NOT NULL CHECK(suspended IN (0,1)),
    reason TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL
);
INSERT INTO market_voucher_seller_suspensions(user_id,version,suspended,reason,updated_by,updated_at)
SELECT user_id,1,1,'carried over from the retired C2C seller suspension',NULL,updated_at
FROM market_c2c_sellers WHERE suspended=1;

CREATE TABLE market_voucher_attempts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    ip TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX idx_market_voucher_attempts_user ON market_voucher_attempts(user_id,created_at);
CREATE INDEX idx_market_voucher_attempts_ip ON market_voucher_attempts(ip,created_at);
INSERT INTO market_voucher_attempts(id,user_id,ip,created_at)
SELECT id,user_id,ip,created_at FROM market_c2c_attempts
WHERE julianday(created_at) >= julianday('now') - 1;

-- The one-time cutover existed only to retire C2C. It is now permanent;
-- issuing, trading and exporting stay off until the finance Owner enables them.
UPDATE market_voucher_policy SET cutover=1, version=version+1 WHERE id=1 AND cutover=0;
UPDATE market_c2c_policy SET enabled=0, version=version+1 WHERE enabled=1;

-- Queued C2C instructions refer to a market that no longer exists.
UPDATE market_notification_deliveries
SET status='suppressed', suppression_reason='c2c_retired', claim_token=NULL, claim_expires_at=NULL
WHERE status IN ('queued','blocked_config')
  AND event_id IN (SELECT id FROM market_notification_outbox WHERE event_kind LIKE 'c2c\_%' ESCAPE '\');
UPDATE market_notification_outbox SET status='suppressed'
WHERE status='queued' AND event_kind LIKE 'c2c\_%' ESCAPE '\';
