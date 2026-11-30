-- 模型中枢 Agent 识别默认参与选路（docs/model-hub-agent-routing-plan.md §4.6、§5.4）。
--
-- 0137 的初始模式是 observe：指纹只记录、不选层。这样只在指纹被识别的 Agent CLI
-- （例如直接用 `<入口>/v1` 的 pi）即使配置了本层规则，请求也仍落到默认通用层。
-- 现在默认改为 route。只改从未被 Owner 修改过的初始行（updated_by 为 NULL 且
-- version 仍为 1），Owner 明确选过的 off/observe 保持不变。version 加一，让共享
-- 同一数据库的其他实例在下一次轮询时载入新模式。
--
-- Agent 层的“启用”“只用本层规则”两个开关同时取消：某协议在该层有规则即只用本层，
-- 没有规则即继承默认层，不再读取 user_model_routing_agents。

UPDATE model_hub_agent_policy
SET detection_mode = 'route',
    version = version + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
WHERE id = 1 AND version = 1 AND updated_by IS NULL AND detection_mode = 'observe';
