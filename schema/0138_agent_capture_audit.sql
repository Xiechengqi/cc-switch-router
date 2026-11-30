-- 模型中枢 Agent 识别审计：Owner 限时采集脱敏请求头特征并人工打标
-- （docs/model-hub-agent-routing-plan.md §10.5）。
--
-- 只存脱敏后的请求行与请求头：凭据只留头名，网络信息整个丢弃，白名单头保留原值，
-- 其他头只存值的形态。不存请求体、IP、查询参数值或响应。会话结束 30 天后由
-- cleanup_expired_data 连同样本删除。时间统一为 UTC `YYYY-MM-DDTHH:MM:SSZ`，可按字符串比较。

CREATE TABLE agent_capture_sessions (
    id TEXT PRIMARY KEY,
    -- 管理员用户 ID，不加外键：操作记录不随账号变化丢失。
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 200),
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('all', 'user')),
    scope_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    filter TEXT NOT NULL CHECK (filter IN ('all', 'unidentified', 'unidentified_or_conflict')),
    sample_rate_percent INTEGER NOT NULL CHECK (sample_rate_percent BETWEEN 1 AND 100),
    max_signatures INTEGER NOT NULL CHECK (max_signatures BETWEEN 100 AND 5000),
    expires_at TEXT NOT NULL,
    ended_at TEXT,
    end_reason TEXT CHECK (end_reason IN ('expired', 'limit', 'stopped')),
    signature_count INTEGER NOT NULL DEFAULT 0 CHECK (signature_count >= 0),
    hit_count INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
    dropped_count INTEGER NOT NULL DEFAULT 0 CHECK (dropped_count >= 0),
    CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);

CREATE INDEX idx_agent_capture_sessions_created
    ON agent_capture_sessions(created_at DESC);

CREATE TABLE agent_capture_signatures (
    session_id TEXT NOT NULL REFERENCES agent_capture_sessions(id) ON DELETE CASCADE,
    -- SHA-256（十六进制）over 协议、方法、路径模板、路径前缀 key、查询参数名和排序后的脱敏头列表。
    signature TEXT NOT NULL CHECK (length(signature) = 64),
    app_type TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL,
    path_template TEXT NOT NULL,
    path_agent_key TEXT NOT NULL DEFAULT '',
    query_names TEXT NOT NULL DEFAULT '',
    headers_json TEXT NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0, 1)),
    detected_agent TEXT CHECK (detected_agent IN ('claude-code', 'codex', 'grok', 'agy', 'opencode', 'pi')),
    detection_source TEXT NOT NULL CHECK (detection_source IN ('path', 'header', 'fingerprint', 'none')),
    variant TEXT,
    conflict INTEGER NOT NULL DEFAULT 0 CHECK (conflict IN (0, 1)),
    signals_json TEXT NOT NULL DEFAULT '[]',
    ruleset TEXT NOT NULL,
    hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
    user_count INTEGER NOT NULL DEFAULT 0 CHECK (user_count BETWEEN 0 AND 200),
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    label TEXT CHECK (label IN ('claude-code', 'codex', 'grok', 'agy', 'opencode', 'pi', 'other', 'unknown')),
    label_note TEXT CHECK (label_note IS NULL OR length(label_note) <= 500),
    label_revision INTEGER NOT NULL DEFAULT 0 CHECK (label_revision >= 0),
    -- 管理员用户 ID，不加外键。
    labeled_by TEXT,
    labeled_at TEXT,
    PRIMARY KEY (session_id, signature)
);

CREATE INDEX idx_agent_capture_signatures_seen
    ON agent_capture_signatures(session_id, last_seen_at);
CREATE INDEX idx_agent_capture_signatures_label
    ON agent_capture_signatures(session_id, label);

CREATE TABLE agent_capture_signature_users (
    session_id TEXT NOT NULL,
    signature TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (session_id, signature, user_id),
    FOREIGN KEY (session_id, signature)
        REFERENCES agent_capture_signatures(session_id, signature) ON DELETE CASCADE
);
