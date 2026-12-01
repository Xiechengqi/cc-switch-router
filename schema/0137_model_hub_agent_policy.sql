-- 模型中枢 Agent 识别：Owner 全局识别模式（docs/model-hub-agent-routing-plan.md §4.6、§6.1）。
--
-- 单行表，与 market_trial_policy 相同的 `id = 1` 加 `version` 乐观锁写法。
-- off：不运行指纹识别；observe：运行并记录，不参与选路；route：指纹结果参与选路。
-- 显式声明（路径前缀、x-tokenswitch-agent）在三种模式下都参与选路。
-- 修改历史写入 admin_audit_log，与模式更新在同一事务内，不另建事件表。

CREATE TABLE model_hub_agent_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL CHECK (version >= 1),
    detection_mode TEXT NOT NULL CHECK (detection_mode IN ('off', 'observe', 'route')),
    -- 管理员用户 ID；不加外键，账号变化不影响历史。迁移插入的初始行为 NULL。
    updated_by TEXT,
    updated_at TEXT NOT NULL
);

INSERT INTO model_hub_agent_policy (id, version, detection_mode, updated_by, updated_at)
VALUES (1, 1, 'observe', NULL, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
