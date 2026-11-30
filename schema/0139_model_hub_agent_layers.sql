-- 模型中枢 Agent 分层路由（docs/model-hub-agent-routing-plan.md §5、§6.1）。
--
-- user_model_routes 增加 agent_key：'' 为默认通用层，其余为六个 Agent 层。
-- 唯一键改为 (user_id, agent_key, app_type, requested_model)；不用 NULL 表示默认层，
-- 因为 SQLite 的 UNIQUE 把多个 NULL 视为互不相同。改唯一键必须重建表。
--
-- 迁移运行时外键已打开且事务内无法关闭，直接 DROP 旧规则表会级联删除
-- user_model_route_candidates 的全部候选。因此先把候选移到临时表，重建规则表后
-- 再重建候选表并回填，最后重建 0031、0110 的两个索引。

CREATE TEMP TABLE user_model_route_candidates_backup AS
SELECT id, route_id, target_share_id, priority, created_at, updated_at
FROM user_model_route_candidates;

DROP TABLE user_model_route_candidates;

CREATE TABLE user_model_routes_new (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_key TEXT NOT NULL DEFAULT '' CHECK (
        agent_key IN ('', 'claude-code', 'codex', 'grok', 'agy', 'opencode', 'pi')
    ),
    app_type TEXT NOT NULL CHECK (app_type IN ('claude','codex','gemini')),
    requested_model TEXT NOT NULL CHECK (
        requested_model = trim(requested_model)
        AND length(requested_model) BETWEEN 1 AND 200
        AND (requested_model = '*' OR instr(requested_model, '*') = 0)
    ),
    -- Intentionally not a foreign key. A removed Share must leave a visible,
    -- unavailable route instead of silently changing into "not configured".
    target_share_id TEXT NOT NULL CHECK (target_share_id != ''),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, agent_key, app_type, requested_model)
);

INSERT INTO user_model_routes_new (
    id, user_id, agent_key, app_type, requested_model, target_share_id, created_at, updated_at
)
SELECT id, user_id, '', app_type, requested_model, target_share_id, created_at, updated_at
FROM user_model_routes;

DROP TABLE user_model_routes;

ALTER TABLE user_model_routes_new RENAME TO user_model_routes;

CREATE INDEX idx_user_model_routes_target
    ON user_model_routes(target_share_id, app_type);

CREATE TABLE user_model_route_candidates (
    id              TEXT PRIMARY KEY,
    route_id        TEXT NOT NULL REFERENCES user_model_routes(id) ON DELETE CASCADE,
    target_share_id TEXT NOT NULL CHECK (target_share_id != ''),
    priority        INTEGER NOT NULL CHECK (priority >= 1),
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    UNIQUE (route_id, target_share_id),
    UNIQUE (route_id, priority)
);

INSERT INTO user_model_route_candidates (
    id, route_id, target_share_id, priority, created_at, updated_at
)
SELECT id, route_id, target_share_id, priority, created_at, updated_at
FROM user_model_route_candidates_backup;

DROP TABLE user_model_route_candidates_backup;

CREATE INDEX idx_user_model_route_candidates_route
    ON user_model_route_candidates(route_id, priority);

-- 每个 Agent 层的设置。没有记录等同于“已启用、非严格、没有规则”，即完全继承默认层。
CREATE TABLE user_model_routing_agents (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_key TEXT NOT NULL CHECK (
        agent_key IN ('claude-code', 'codex', 'grok', 'agy', 'opencode', 'pi')
    ),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    strict INTEGER NOT NULL DEFAULT 0 CHECK (strict IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, agent_key)
);
