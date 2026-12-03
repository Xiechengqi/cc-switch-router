-- Binance Pay: a platform-wallet top-up channel that receives USDT/USDC on
-- the Owner's personal Binance accounts. Each account has a read-only API
-- key polled for incoming Pay transfers and its own socks5h egress proxy.
--
-- Matching is by slot: one open order per (receiving account, currency,
-- whole-dollar amount). A $N top-up is paid as exactly N USDT or USDC, with
-- no decimal suffix and no exchange rate. The slot stays held through the
-- order's grace window so a late transfer can never land on a newer order.

-- 1. Allow the new gateway kind. SQLite cannot alter a CHECK, so the table
-- is rebuilt in place. Foreign keys stay on: they are deferred to commit,
-- and the same ids are reinserted before then. No RENAME is used, so the
-- references held by revisions, settings, sweeps and orders are untouched.
PRAGMA defer_foreign_keys = ON;

CREATE TEMP TABLE market_payment_channels_0151 AS
SELECT id, gateway_kind, display_name, enabled, sort_order, current_revision,
       created_at, updated_at, version, api_reverify_required, archived_at,
       webhook_verified_at, webhook_verified_revision, previous_webhook_revision,
       previous_webhook_valid_until, rollout_state, promoted_at
FROM market_payment_channels;

DELETE FROM market_payment_channels;
DROP TABLE market_payment_channels;

CREATE TABLE market_payment_channels (
    id TEXT PRIMARY KEY,
    gateway_kind TEXT NOT NULL CHECK (gateway_kind IN ('dujiaopay', 'binance_pay')),
    display_name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    sort_order INTEGER NOT NULL DEFAULT 0,
    current_revision INTEGER NOT NULL DEFAULT 0 CHECK (current_revision >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    api_reverify_required INTEGER NOT NULL DEFAULT 0
        CHECK (api_reverify_required IN (0, 1)),
    archived_at TEXT,
    webhook_verified_at TEXT,
    webhook_verified_revision INTEGER,
    previous_webhook_revision INTEGER,
    previous_webhook_valid_until TEXT,
    rollout_state TEXT NOT NULL DEFAULT 'off'
        CHECK (rollout_state IN ('off', 'canary', 'live')),
    promoted_at TEXT
);

INSERT INTO market_payment_channels (
    id, gateway_kind, display_name, enabled, sort_order, current_revision,
    created_at, updated_at, version, api_reverify_required, archived_at,
    webhook_verified_at, webhook_verified_revision, previous_webhook_revision,
    previous_webhook_valid_until, rollout_state, promoted_at
)
SELECT id, gateway_kind, display_name, enabled, sort_order, current_revision,
       created_at, updated_at, version, api_reverify_required, archived_at,
       webhook_verified_at, webhook_verified_revision, previous_webhook_revision,
       previous_webhook_valid_until, rollout_state, promoted_at
FROM market_payment_channels_0151;

DROP TABLE market_payment_channels_0151;

CREATE INDEX idx_market_payment_channels_archived
    ON market_payment_channels(archived_at, sort_order, id);

-- Triggers from 0070 and 0100, recreated verbatim (they are created after the
-- reinsert so it neither re-runs rollout projection nor the default settings).
CREATE TRIGGER trg_market_payment_channel_disable_rollout
AFTER UPDATE OF enabled ON market_payment_channels
WHEN NEW.enabled = 0 AND NEW.rollout_state != 'off'
BEGIN
    UPDATE market_payment_channels SET rollout_state = 'off' WHERE id = NEW.id;
END;

CREATE TRIGGER trg_market_payment_channel_enable_legacy
AFTER UPDATE OF enabled ON market_payment_channels
WHEN NEW.enabled = 1 AND NEW.rollout_state = 'off'
BEGIN
    UPDATE market_payment_channels SET rollout_state = 'live' WHERE id = NEW.id;
END;

CREATE TRIGGER trg_market_payment_channel_insert_rollout
AFTER INSERT ON market_payment_channels
WHEN NEW.enabled = 1 AND NEW.rollout_state = 'off'
BEGIN
    UPDATE market_payment_channels SET rollout_state = 'live' WHERE id = NEW.id;
END;

CREATE TRIGGER trg_market_payment_channel_rollout_projection
AFTER UPDATE OF rollout_state ON market_payment_channels
WHEN (NEW.rollout_state = 'off') != (NEW.enabled = 0)
BEGIN
    UPDATE market_payment_channels
    SET enabled = CASE WHEN NEW.rollout_state = 'off' THEN 0 ELSE 1 END
    WHERE id = NEW.id;
END;

CREATE TRIGGER trg_market_payment_channel_default_settings
AFTER INSERT ON market_payment_channels
BEGIN
    INSERT OR IGNORE INTO market_payment_channel_settings (channel_id, updated_at)
    VALUES (NEW.id, NEW.created_at);
END;

CREATE TRIGGER trg_market_payment_channel_single_active_method
BEFORE UPDATE OF rollout_state, gateway_kind, archived_at ON market_payment_channels
WHEN NEW.rollout_state != 'off' AND NEW.archived_at IS NULL
 AND (OLD.rollout_state = 'off' OR OLD.archived_at IS NOT NULL OR OLD.gateway_kind != NEW.gateway_kind)
 AND EXISTS (SELECT 1 FROM market_payment_channels other
             WHERE other.id != NEW.id AND other.gateway_kind = NEW.gateway_kind
               AND other.rollout_state != 'off' AND other.archived_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'top-up method already has an active channel'); END;

CREATE TRIGGER trg_market_payment_channel_single_active_method_insert
BEFORE INSERT ON market_payment_channels
WHEN (NEW.rollout_state != 'off' OR NEW.enabled = 1) AND NEW.archived_at IS NULL
 AND EXISTS (SELECT 1 FROM market_payment_channels other
             WHERE other.gateway_kind = NEW.gateway_kind
               AND other.rollout_state != 'off' AND other.archived_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'top-up method already has an active channel'); END;

-- A gateway kind never changes after creation: orders, receipts and
-- revisions are interpreted by the kind they were created under.
CREATE TRIGGER trg_market_payment_channel_kind_immutable
BEFORE UPDATE OF gateway_kind ON market_payment_channels
WHEN NEW.gateway_kind != OLD.gateway_kind
BEGIN SELECT RAISE(ABORT, 'payment channel gateway kind is immutable'); END;

-- 2. Receiving accounts. Key, secret and proxy URL are sealed with the
-- payment cipher; the AAD binds account id, credential revision and field.
CREATE TABLE market_binance_pay_accounts (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES market_payment_channels(id),
    label TEXT NOT NULL,
    binance_uid TEXT NOT NULL,
    credential_revision INTEGER NOT NULL DEFAULT 1 CHECK (credential_revision > 0),
    key_version INTEGER NOT NULL CHECK (key_version > 0),
    api_key_ciphertext TEXT NOT NULL,
    api_key_nonce TEXT NOT NULL,
    api_secret_ciphertext TEXT NOT NULL,
    api_secret_nonce TEXT NOT NULL,
    proxy_ciphertext TEXT NOT NULL,
    proxy_nonce TEXT NOT NULL,
    api_key_hint TEXT NOT NULL,
    proxy_hint TEXT NOT NULL,
    receive_email TEXT,
    receive_link TEXT,
    status TEXT NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
    health TEXT NOT NULL DEFAULT 'healthy'
        CHECK (health IN ('healthy', 'degraded', 'failing')),
    consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    last_error_code TEXT,
    last_error_at TEXT,
    verified_at TEXT NOT NULL,
    last_poll_at TEXT,
    last_poll_ok_at TEXT,
    poll_cursor_ms INTEGER,
    poll_lease_until TEXT,
    last_assigned_at TEXT,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_market_binance_pay_accounts_uid
    ON market_binance_pay_accounts(binance_uid) WHERE archived_at IS NULL;
CREATE INDEX idx_market_binance_pay_accounts_channel
    ON market_binance_pay_accounts(channel_id, archived_at, status);

-- 3. Per-order Binance terms. `amount_minor` is the payable whole-unit
-- amount in USDT/USDC cents (equal to the order's USD amount).
CREATE TABLE market_binance_pay_orders (
    order_id TEXT PRIMARY KEY REFERENCES market_topup_orders(id),
    account_id TEXT NOT NULL REFERENCES market_binance_pay_accounts(id),
    currency TEXT NOT NULL CHECK (currency IN ('USDT', 'USDC')),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0 AND amount_minor % 100 = 0),
    receiver_uid TEXT NOT NULL,
    pay_until TEXT NOT NULL,
    grace_until TEXT NOT NULL,
    claimed_transfer_id TEXT,
    claimed_at TEXT,
    matched_transfer_id TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX idx_market_binance_pay_orders_account
    ON market_binance_pay_orders(account_id, grace_until);

-- 4. Slots. The primary key is the whole matching rule: an incoming
-- transfer of N currency on an account maps to at most one order.
CREATE TABLE market_binance_pay_slots (
    account_id TEXT NOT NULL REFERENCES market_binance_pay_accounts(id),
    currency TEXT NOT NULL CHECK (currency IN ('USDT', 'USDC')),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    order_id TEXT NOT NULL UNIQUE REFERENCES market_topup_orders(id),
    hold_until TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (account_id, currency, amount_minor)
);
CREATE INDEX idx_market_binance_pay_slots_hold ON market_binance_pay_slots(hold_until);

-- 5. Every incoming Pay transfer observed on a receiving account, once.
-- The payer is stored only as a keyed fingerprint.
CREATE TABLE market_binance_pay_transfers (
    account_id TEXT NOT NULL REFERENCES market_binance_pay_accounts(id),
    binance_order_id TEXT NOT NULL,
    transaction_id TEXT,
    order_type TEXT NOT NULL,
    currency TEXT NOT NULL,
    amount_text TEXT NOT NULL,
    amount_minor INTEGER,
    transaction_time_ms INTEGER NOT NULL,
    payer_fingerprint TEXT,
    status TEXT NOT NULL CHECK (status IN ('unmatched', 'matched', 'review', 'ignored')),
    order_id TEXT REFERENCES market_topup_orders(id),
    review_reason TEXT,
    first_seen_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (account_id, binance_order_id)
);
CREATE UNIQUE INDEX uq_market_binance_pay_transfers_matched
    ON market_binance_pay_transfers(order_id) WHERE status = 'matched';
CREATE INDEX idx_market_binance_pay_transfers_status
    ON market_binance_pay_transfers(status, transaction_time_ms);

-- 6. Payer cross-check: a Binance payer that funded one user's top-up is
-- never silently credited to another user.
CREATE TABLE market_binance_pay_payers (
    payer_fingerprint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    first_order_id TEXT NOT NULL REFERENCES market_topup_orders(id),
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);
