-- The latest verified detail of a private projection survives refresh and disconnect.
CREATE TABLE share_value_quota_breakdowns (
    installation_id TEXT NOT NULL,
    share_id TEXT NOT NULL,
    email TEXT NOT NULL,
    window_id TEXT NOT NULL,
    policy_epoch TEXT NOT NULL,
    entitlement_id TEXT,
    usage_watermark INTEGER NOT NULL,
    status_json TEXT NOT NULL CHECK(json_valid(status_json)),
    rows_json TEXT NOT NULL CHECK(json_valid(rows_json)),
    PRIMARY KEY(installation_id,share_id,email,window_id),
    FOREIGN KEY(installation_id,share_id,email,window_id)
        REFERENCES share_value_quota_projections(installation_id,share_id,email,window_id) ON DELETE CASCADE
) STRICT;
