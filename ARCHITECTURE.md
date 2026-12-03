# tokenswitch-router 架构

本文档描述 `tokenswitch-router` 的**当前实现现状**。协议层面的接口契约见 [PROTOCOL.md](PROTOCOL.md),部署与配置见 [README.md](README.md)。

> 最后核对：2026-10-22，对应提交 `a40bc94`。代码引用使用符号名而非行号，以免随代码漂移。

> 本文替换了 2026-04 的同名设计提案。那份文档写于项目立项期,描述的是「建议改成…」的目标形态,且以 `tokenswitch` Tauri 桌面版为客户端。实现已大幅偏离该提案,客户端也已换为 `tokenswitch-client`。

---

## 0. 术语

`provider` 一词在本仓库有**两个不兼容含义**,文档中一律加限定词区分:

| 术语 | 含义 | 代码位置 |
|---|---|---|
| **Host Provider**(主机供给方) | Client Market 中出租已验证在线 Client 能力的用户 | `online_client_listings.seller_id`、成交时写入的 `online_client_leases.seller_id` |
| **Upstream Provider**(上游供应商) | Share 绑定的 API 后端。`ShareAppRuntimes` 有 claude / codex / gemini / kiro / cursor / antigravity / copilot 七个运行时槽位;Share 对外开放的 App 仍只有 claude / codex / gemini | `models.rs` `ShareUpstreamProvider`、`ShareAppRuntimes` |

与 Server 侧对齐的其余词汇:

| 术语 | 含义 |
|---|---|
| `installation` | 一个运行中的 Server 实例,Router 注册的基本单位 |
| `client tunnel` | Server 属主自己的管理端点隧道 |
| `share tunnel` | 对外提供额度共享的隧道,每个启用的 share 一条 |
| `share descriptor` | Server 同步给 Router 的 share 配置与运行时快照;一个 descriptor 可绑定 Claude/Codex/Gemini 中的 1 到 3 个 app。Router 对 Server 送来的 `ops`/`share`/edit `ack` JSON 原文验签,claim 通过原文 SHA-256 绑定 descriptor,再用严格解析后的结构校验和落库 |
| `account` | 绑定在 Upstream Provider 上的凭据(OAuth token 或 API key),存于 Server |
| `capacity pool` | 同一物理账号或 API key 的匿名容量标识;可跨多个独立 Share URL 复用，在凭据源变化时重派生 |
| `统一模型入口` | 区域级 `api.<tunnel_domain>`；按用户的 App/模型映射（精确模型名，或该 App 显式配置的 `*` 全量路由）选择 Share，不拥有独立容量或授权 |
| `control_secret` | 注册时下发的对称 HMAC 密钥,用于 Router → Server 方向认证 |
| `ingress context` | Router 注入转发请求的签名身份上下文 |
| `pending share edit` | Router 侧排队的 share 变更,由 Server 拉取并 ack |
| `官方充值模式` | Router Owner 控制的 `market_finance_control.mode`（`disabled` / `shadow` / `enabled`），只决定网关充值是否关闭、仅 Owner 测试或正式开放，不控制已有余额流转 |
| `平台钱包` | 每个 Router 用户一个、两个 Market 共用的 USD 余额，由 USD 整数复式 journal 记账；只存在于 Router，Server 不感知 |
| `Share 美元等值额度` | 模型 API 标价换算的使用资格，不是资金；Router 发布冻结价目和私有投影，Server committed SQLite 独立计量和执行，不操作钱包 |
| `Router Owner` | `TOKENSWITCH_ROUTER_OWNER_EMAIL`（未配置时为隧道域名默认管理员）；财务模式、支付渠道、费率等资金操作只允许 Owner |

---

## 1. 系统定位

Share v10 为普通授权增加 Token／USD 等值二选一配额。`share_value_pricing` 负责严格快照与定点算法，`store/share_value_quotas` 保存不可变价目、installation ACK 和私有动态投影（每个 Share 用户仅保留当前窗口一行，删除 Share／清理 installation 时一并删除投影与 ACK）；Server 是准入、在途风险、历史用量和校准的权威。该子系统不读取支付渠道，也不写 `market_*` 资金表。默认无执行快照，须 Owner 明确发布并经 Server ACK；旧 v7／Token 行为和活跃市场车位合同保持。具体协议、恢复与 `live_pending` 验收边界见 [PROTOCOL §13](PROTOCOL.md#13-share-v10v14-额度与媒体工具权限)。

tokenswitch-router 是 TokenSwitch 的**公共汇聚层**。它为 `tokenswitch-client` 实例提供公网可达性，并在 Client + Router 边界内承载 Router 自有的 Share Market、Client Market 与中性的 Gateway 容量适配。旧独立 Token Market 不再是 Router 的运行时角色。

单进程同时承载三个职责:

```
                  ┌────────────────────────────────────┐
                  │          tokenswitch-router          │
  HTTPS ────────► │  HTTP API + 子域名反代 + 内嵌前端 (:80) │
  (Cloudflare)    │                                    │
  SSH   ────────► │  SSH 反向隧道服务端 (:2222)           │
                  │                                    │
                  │  libSQL 业务库 + 本地 metrics 库    │
                  └────────────────────────────────────┘
                                  ▲
                                  │ SSH reverse tunnel
                                  │
                         tokenswitch-client 实例
```

核心依赖:`axum`、`russh`、`libsql`、`tokio`、`reqwest`。

**客户端**:`tokenswitch-client` 是唯一客户端。`install-client.sh` 负责在远程主机上部署它；Router 按动态 Settings 把 `latest` 或已验证的 7 位 Commit Release 写入每次返回的脚本，脚本在安装前校验对应架构的 checksum，Commit 模式还核对 staged binary 的构建 Commit。

**多区域发现**。公网 Router 默认公开加入，通过新加坡和美国两个 HTTPS 种子加入网络。各站从加入公告、邻居推荐和 Owner 配置的额外种子获取候选地址。直接验证通过后，本站将对端列入页脚，对已知官方域名使用稳定的名称和排列顺序。Owner 在「设置 → 站点访问 → Router 节点发现」管理参与方式。[发现协议与生命周期](PROTOCOL.md#14-router-节点发现)

---

## 2. Client + Router 的能力边界

两类内建市场共用同一套隧道、Share descriptor、准入和资金（由 Router Owner 的财务模式在平台钱包与旧 Provider 资金轨道之间选择，见 ⑤）；它们都不依赖旧 `router_markets` 注册或 bearer session：

### 可选的用户统一模型入口

Router 同时支持两条并存的用户推理入口：

```text
Direct Share:
  API Key + <share>.region.example/v1/...
    -> Share ACL/App 检查 -> 原 Share 代理链

统一模型入口:
  同一 API Key + api.region.example/v1/... + requested model
    -> (user, app, requested model) 查映射：精确模型名优先，其次该 App 显式配置的 `*`
    -> 映射目标的 Share ACL/App/在线状态检查
    -> 原 Share 代理链
```

统一入口是薄选择层，不是新的 Share、市场或计量主体。映射键固定为 `(appType, requestedModel)`；精确规则优先于用户显式配置的 `*` 默认出口，不支持其他模式匹配，也不跨规则兜底。规则内可保存首选与最多 5 个备选，按用户顺序检查授权、模型禁用、路由级熔断和隧道在线，最多实际转发 4 次；可切换状态为 401/403/429/500/502/503/504。收到最终响应头即锁定，不重放流。它不分配每用户子域名、不改写模型、不从列表外自动挑选。映射不授予访问权；每次请求重新判定 ACL 和 App。实际转发继续走原 `proxy_handler`、IngressContext、并发及计量链，请求日志、usage、额度和账务归实际 Share。直接 Share URL 保留，没有配置时行为不变。熔断、诊断限流及最近结果都是有界实例内状态；详见 `PROTOCOL.md` 第 9.2 节。

控制面使用 `user_model_routing_profiles` 的 revision 做乐观并发控制，`user_model_routes` 保存区分大小写的精确键，`user_model_route_events` 按用户保留最近 100 次原子替换审计。Share 删除不级联删除 route：失效目标必须在 UI 中保持可见；运行时跳过失效首选，继续尝试用户保存队列内的合法备选。全部目标失效时 fail closed，不能静默变成未配置或选择队列外的 Share。

### ① Share Market —— 固定拼车位租用

Share Market 内建于 Router,不注册为外部 `router_markets`。Share owner 只能从 Router 的 Share Market 页面通过「添加 Share」选择自己当前 active、尚未挂售的 Share,候选项同时展示 subdomain、owner 和已绑定应用，并创建最多 20 个拼车位。每个拼车位独立配置用户 Token/并发限制、价格、试用和服务期限。新发布的付费拼车位按自然月计价（`prepaid_calendar_month`）；默认试用从独立的「市场试用规则」继承（初始 12 小时、100 万 Token），车位可分别覆盖，0 小时关闭试用、0 Token 表示仅时长。同一买家／Provider／Share 的一次性预算跨车位和租约累计，耗尽不复活；不是周期性用户 quota。按日计价（`legacy_metered_daily`）只为既有车位与合同保留。详情见 [市场试用规则](docs/market-trial-rules.md)。

- Token 限额留空表示不限额，此时周期固定归一为累计且 UI 不显示周期；设置限额后才选择累计不重置、每天、自然周、每 7 天、自然月或每 30 天。Token 重置周期与服务期限相互独立。
- 用量限额可按「Token 数量」或「美元等值」设置（二者互斥，共用同一周期）。美元等值是按请求时模型 API 标价折算的用量上限，不是租金或钱包余额；只有该 Share 的 Server 金额能力就绪且声明支持车位金额额度时才能发布、编辑、恢复或报价，Server 按合同计量（从该合同首次应用金额策略起，新合同重新开始），买家并发不超过 4，达到上限只拒绝新请求。试用的 Token 预算照常单独生效。买家在租用确认中看到完整折算规则，在「我的租用」看到本期已用。
- 免费拼车位与按日计价的付费拼车位可设置 1–365 天固定服务期限或无固定期限；按月计价的付费拼车位按自然月续期，不设固定期限。固定期限从 Server 首次应用该授权时开始：Router 在 managed grant 中下发相对期限 `durationSeconds`，Server 按自身的 `appliedAtMs` 写入绝对 `expiresAt`，Router 校验一致后冻结到 Subscription。授权下发前的等待不消耗期限，账单暂停也不会顺延，到期后任何状态都不得恢复服务。
- 价格留空时是免费拼车位，不进入任何资金流程。付费固定期限到期时会立即终止账务合约，并通过现有 revoke 流程安全回收授权；回收失败时座位不会提前恢复为可租。
- 准入按 `share/free`、`share/paid`、`client_host/free`、`client_host/paid` 四个作用域独立配置。免费默认黑名单，未知用户可先体验；付费默认白名单，需 Owner 明确允许。所有付费商品包括试用都要求完整首期可用余额。
- 付费拼车位先授权服务，试用期按健康服务时长消耗、不扣费；按日计价的服务在试用后只按实际健康服务区间计费，未知或不可用时间不计费。扣款、出账、付款与供应商结算规则见 ⑤。
- 买家点击租用先经过交易确认，确认内容固定展示 Owner、服务、在线状态、USD 价格（月租或历史日费）或免费报价、服务期限与试用；平台钱包模式下同时展示全站可用余额与需充值差额，余额不足时先充值差额再重新报价，不自动下单。提交继续携带 `offerRevision` 防止确认后报价被替换。
- 租用后,Router 才通过 pending Share edit 在 Server 上创建 `routerShareMarket` 管理的 `shareto` entitlement。普通 Share 编辑不能修改或删除仍为 active 的这类 entitlement；租约结束后的 tombstone 不再占用该邮箱，可供普通 Manual `shareto` 复用。
- Owner 可强制回收、回收并拒绝该买家后续 Share 租用,或停止挂售。停止挂售只关闭空闲拼车位,不打断现有租约；同时递增这些车位的报价 revision 并失效未提交 quote,阻止停止前报价在恢复后被消费。
- **恢复挂售**:停止挂售是可逆状态,始终恢复原 listing,不创建替代 listing。Owner 可勾选全部或部分未出租、未退休的 disabled 旧车位,复核并修改条款,也可在同一操作中添加新车位；进行中的租约不阻止恢复且不受影响。恢复在 Immediate 事务中完成全部校验、旧车位更新、新车位插入和 listing 激活,任一失败完整回滚。「添加 Share」只用于从未挂售或已删除旧 listing 的 Share；存在 closed listing 时直接引导「恢复挂售」。
- 普通 Share 的 `freeAccess` 是独立的公开免费策略：默认私有，开启后任意持有效 Router 用户 API Token 的已登录用户可调用，匿名仍拒绝。它与 Share Market listing/subscription 严格互斥；候选列表排除 Free Share，业务事务和数据库 trigger 双向阻止“公开免费 + 活跃市场 entitlement”，尚未应用的“开启 Free”控制面编辑也会阻止新建或重新打开 listing。

市场挂牌、拼车位、租用及控制操作保持独立持久化，服务期限从实际授权生效计算。准入策略按产品与价格类型隔离，批量保存及申请批准使用 Immediate 事务，不再处理授信。付费合同、扣费、履约及释放统一使用平台钱包子账本；业务联系方式位于独立 market_provider_contacts 表。旧金融记录仅保留审计证据，不启动旧服务或修改旧账目。

账户 UI 按「安全（API Key／通知）→ 用量 → 资金 → 市场交易」组织：资金区为平台余额 `/account/wallet/`；市场交易区为 Share 交易 `/account/share/`、Client 交易 `/account/client/` 与 Provider 设置 `/account/provider-settings/`（首屏 `#income` 为供应商收入，其后为业务联系方式、四项准入策略与准入申请收件箱，不再配置买家授信或预存）。独立收入页面、侧边栏入口及专属旧链接处理已删除，不提供兼容跳转。旧账务页与收款资料页已删除；准入及市场准备旧入口进入 Provider 设置；`disabled`／`shadow` 模式也不会恢复旧的商家直付或授信界面。

Share 的 token/并发限制、请求 usage、用户 `usageRebase` 重基线、模型健康和容量池是 Share/Router 运行时能力，不等于外部 Token Market 的用户账本。普通 Share 的旧官方价格比例已退役；Share Market 报价只属于 listing/seat。Router 只保存本地 Share/seat entitlement、脱敏 observation 和服务账务；未来外部平台的下游用户、API key、token 售价、余额与 token settlement 必须留在平台自身。用户周期重基线由 Server 保存并通过 descriptor 下发，Router 不拥有编辑权。

Share 的供应商品牌展示由 Server Registry 派生的 `providerIdentityV1` 提供，Router 按真实
Bundle 绑定聚合，不从 Claude/Codex/Gemini API、兼容类型或名称猜测。Client 卡片、抽屉、
模型入口和市场消费同一公开身份及本地冻结图标 catalog；市场每个 Share 只有一个展示
分类。此展示维度不改变路由、健康、计费或租约不可变 `providerFamily` 快照。旧 reader
通过 heartbeat 能力协商隔离；未知和历史多源分别中性显示，不做破坏性迁移。

### ② 中性 Gateway 容量适配

`/v1/gateways/register`、`/v1/gateway/*` 与 `/_gateway/proxy/*` 是未来跨 Router 容量消费者的基础入口。Gateway 使用 Ed25519 公钥、timestamp、nonce、原始 body SHA-256 和 scope；当前 self-reported owner email 仅用于本地审计，绝不参与授权。完整 tenant/seat/grant contract 尚未形成，而旧 `forSale=Yes + marketAccessMode=all` 已退役，因此当前 Gateway Share inventory/proxy 对普通 Share 整体 fail-closed。它是**适配层**而不是第三个交易面，也不能被描述为已完成的 Token Market。

### ③ Client Market 在线 Client 租用

每个上架项对应卖家的一台 installation。Router 经现有隧道发送签名控制请求，Client 经业务实际使用的出站路径回调 Router，确认出口 IP 与地区。每份租约有独立 ID、子域名和工作区。在独占管理租约中，物理域名的控制台关闭，当前买家从租约别名管理应用，Web Terminal 对所有人关闭。只有付费他租建立钱包合同。自租成交价为零，使用同一套工作区与交还流程。

唯一索引限制每台 installation 同时只有一份未释放租约。商店、卖家库存、报价与首次成交、地区统计、排名空闲数和准入申请共用 `online_client_supply.availability`。当设备已挂牌、未占用、未暂停接单、签名确认独占管理且最近十分钟探测健康时，状态为 `available`；卖家暂停接单时为 `paused`。待完成的退租结算仍占用库存，自租另验 `ownerRental`。卖家可以提前 24 小时收回已租出的 Client（租户违规时可立即收回），按卖家责任退回未使用租金。[供给视图](schema/0131_client_market_seller_controls.sql) · [实施与兼容范围](docs/client-market-online-client-leasing-plan.md#client-market-design-gaps)

Client 身份登记独立于运行记录。六小时离线回收保留公钥到原 installationId 的映射、Owner、域名预留与通知事件序号；原密钥恢复原身份。域名目录的 active/disabled 是预留生命周期，在线状态以当前反向隧道和心跳判断。

Owner 下架在 Router 事务内立即关闭库存与新订单，不等待 Client 回执。当前租约、财务义务和清理隔离独立保护身份与权限。本机解除挂售锁的意图在租约收尾后执行，离线进入等待重连，不累计发送次数；已下架项有遗留义务时仍参与协调。详见 [身份恢复与离线下架](docs/client-identity-recovery-and-offline-unlisting.md)。

上架、授权、延长、撤权和清理的意图都在数据库事务内写入，再由 worker 经 HMAC 控制通道送达。每次重试先读 Client 持久状态和序号。签名回执与正在运行的工作区一致时才开放访问和激活付费合同。退租事务冻结结算时点、撤销租户别名并关闭其 Share 挂售；Share 的车位撤权和结算使用原有流程。租后财务争议按 terminationId 访问，清理回执绑定租约与物理 installation。

卡片的 30 天在线率按 `installation_online_days` 最近 30 个 UTC 日汇总（旧 Router 回退为 24 小时），运行时长从 installation 首次接入 Router 起算，商店按它从长到短排序。租户邮箱只对卖家、租户本人和管理员可见。市场每五分钟探测工作区，按 installation、租约和 UTC 时段去重写入 `online_client_probes`，月租履约按这些样本结算。Router 约每小时在签名状态请求中要求 Client 刷新硬件快照。[租赁协议](PROTOCOL.md#在线-client-market-购买与控制协议) · [租用规划](docs/client-market-online-client-leasing-plan.md)

### ④ Provider Rank —— 跨市场供应商发现

Market Provider 是 Share owner、Host Provider 与其资金/合同关系的稳定市场身份，不等同于 Server 的 Claude/OpenAI 等 upstream Provider type。Migration 52 以 opaque `mp_*` ID 和 alias ledger 归并两个市场；冲突身份 fail closed，不向公开 API 暴露邮箱、Router user ID 或资金。

Provider Rank v1 每 15 分钟把服务质量、有效买家选择、履约和供给广度按 `45/30/15/10` 生成一个原子代次。3 个不同 Router 买家账户和 7 个观测日是正式排名门槛（账户去重不是 KYC 证明）；TTFT/TPS 仅展示，官方身份和探索插入均不改变正式分数或名次。生成失败继续读取 last-good，超过两个刷新周期标记 stale。推荐使用 `off/shadow/on` 渐进发布，默认 `shadow`。完整身份、评分、API、资金去重和发布契约见 [docs/provider-ranking.md](docs/provider-ranking.md)。

### ⑤ Market 资金 —— 官方充值模式与平台钱包

Share Market 与 Client Market 的价格、余额和账单由 Router 管理。Share 通过 `managedGrant` 的 `upsert` / `revoke` 下发或回收授权。Client 租约因欠费进入回收时，Router 记录截止时间、撤销租户别名并关闭该租约的 Share 挂售。物理反向隧道继续承担撤权、清理和回执。新付费发布、报价与购买使用平台钱包，官方充值模式决定哪些用户可以充值。

| 官方充值模式 | 新付费商品资金轨道 | 说明 |
|---|---|---|
| `disabled`（新部署默认） | 平台钱包（`platform_wallet`） | 不开放新的官方充值；已有余额仍可消费、转账和发行卡密 |
| `shadow` | 平台钱包 | 仅 Router Owner 可通过合格渠道测试官方充值；不限制普通用户的已有余额 |
| `enabled` | 平台钱包 | 通过当前渠道、真实入账和账本 readiness 后开放官方充值；可以关闭或退回测试，再次开放需重新检查 |

卡密市场是唯一的余额交易市场。迁移 142 退役 C2C：仅在所有 C2C 订单结清且无未结对账案件时执行，把争议处理人授权、卖家暂停和下单尝试记录迁入卡密表，打开卡密切换并停用 C2C，压下排队中的 C2C 通知。C2C 表只读归档，账单以 `legacyTrade` 标出旧版余额交易。普通转账与卡密锁单／通用码启用共用转出额度；市场新订单暂停只拦截新钱包购买。原订单完成、取消与对账仍遵循各自证据及冻结规则。旧 Provider 资金运行模块与接口已删除，准入审批拒绝附带旧授信；旧付费商品需显式重新发布，旧付费报价需重报，不自动转换历史资金。

**平台钱包**（`src/market_payments/`、`src/market_wallet*.rs`、`src/market_platform_contracts.rs`、`src/market_finance.rs`、`src/market_provider_finance.rs`、`src/market_commission.rs`、`src/market_earning_conversions.rs`、`src/market_vouchers.rs`；迁移 0053–0082）：

- **账本**：USD 整数复式 journal（1 美分 = 86,400 单位）。每个 Router `user_id` 一个钱包，两个 Market 和所有 Provider 共用；余额、冻结、月租未履约款、Provider 沉淀中／待到账／冻结中的收入与平台费用都能从 journal 逐笔重算。对账器发现不变量破坏时按范围冻结相关资金路径，而不是自动改账。
- **充值**：Owner 在 Settings 配置支付渠道，首个适配器为 DujiaoPay（托管收银台或站内直付二维码；API／Webhook 密钥用独立主密钥 AEAD 加密）。渠道按 `off → canary → live` 灰度，canary 首笔严格验真入账后自动转正。标准单笔到账本金为 5–1,000 美元，存量渠道沿用与该区间相交的历史限额。Owner 可显式恢复标准范围。用户按到账本金报价，另付充值维护费（默认 5%，Owner 可设 0–100%，精度 0.01 个百分点），报价 5 分钟有效。入账只认事务外的认证查单与链上回执核验（`paid_source=chain`、允许的链与币、确认数、金额不短付）；浏览器回跳和无签名通知都不算付款证明，证据不足的订单进入 Owner 核对。
- **消费余额**：不可提现，也不能自助外部退款；可按精确邮箱免费转给本 Router 已验证的其他用户（默认单笔与 UTC 自然日上限各 5,000 美元，Owner 可调整并可暂停）。
- **固定规则代替用户自管安全**（迁移 121）：高风险资金写入（首次转给某人、≥ 500 美元的转账或卡密交付、Owner 财务写入）以登录密码按请求确认，取代 Passkey 与“收款人同意退回”；所有转账即时到账，旧版 24 小时待到账已退役，遗留记录由后台任务立即到账；新设置的密码 24 小时内不能确认 ≥ 500 美元的付款。用户页不再展示钱包安全或转账纠错设置，Owner 的资金聚合限额与充值熔断移至「设置 → 钱包与支付 → 限额与风控」。保存限额与手动熔断分别校验版本和签名。详见 [钱包安全](docs/market-wallet-security.md)。
- **充值固定规则**：同一时间只保留一笔可支付订单（同金额同渠道复用，否则停止旧单，迟到付款照常入账）；买家只有“继续支付/不付了”（`POST /topups/:id/close`），核实由系统自动完成；到账金额全站固定 $5–$1,000；订单 DTO 附 `buyerView`（待支付/确认中/已到账/已关闭）。
- **平台余额页结构**。余额 → 充值（默认选中 $20）→ 待处理 → 转账 / 卡密市场 → 账单。导航余额弹窗提供快捷充值和兑卡入口。
- **余额卡密**（迁移 140，`market_vouchers`）：每张卡由发行人余额全额出资并单独记入未兑负债。站内成交转移卡的持有权，通用码只在启用后可兑换。兑卡将面额计入持有人钱包。见[卡密市场契约](docs/market-voucher-market.md)。
- **购买与履约**：报价不冻结资金；非试用提交时冻结开通所需金额，Share 授权或 Host 开通成功后才捕获当期款，失败须确认清理完成才释放。试用不冻结，耗尽时若首次支付失败立即回收；Share 试用转换先预留、确认正式授权，再捕获。月租按半开服务区间的可用时间生成履约片段；按日计价的历史服务以约 24 小时滚动预算按健康秒数批量过账。已有付费周期的续费余额不足仍暂停服务，默认第 5 天提醒、第 7 天进入清理终止（`TOKENSWITCH_ROUTER_MARKET_SUSPENDED_TERMINATE_DAYS`）。服务未履约款和争议补偿只回到钱包，不提供余额对外退款。
- **Provider 收入**：只由买家已扣款且已履约的服务生成，按冻结费率扣除平台服务费。净收益在 `max(buyer_debited_at, fulfilled_at) + 7 天` 后自动 1:1 计入本人平台余额，不需要手动确认，不再扣费。冻结或异常款项保持原有隔离，解除后自动重试；余额可用于服务消费、邮箱转账或发行卡密。外部提现、地址管理和手动收益转入已退役，历史账本证据只读保留。完整规则见 [收益自动到账契约](docs/market-earnings-automatic-credit.md)。
- **权限与应急**：财务模式、暂停开关、渠道凭据、手动入账／外部退款冲正、严重 case 结案只允许 Router Owner，其他管理员只读或处理非严重事项。「暂停新钱包订单」与「暂停新充值」是独立开关，用于事故处置，不影响既有合同履行、回调与对账。
- **页面**：平台余额 `/account/wallet/`、站内付款核对页 `/wallet-checkout/`、Provider 设置 `/account/provider-settings/`（供应商收入整合于 `#income`）；Owner 在「设置 → 钱包与支付」管理渠道、维护费、转出限额及卡密策略（含争议处理人授权），在「设置 → 市场与计费」管理租用规则和 Provider 平台服务费。「运维 → 财务处理」提供卡密订单与库存、卡密卖家（暂停／恢复出售）和 Client 退租工作列表。Owner 可授权其他现任管理员处理卡密订单争议，当事人永远不能自裁。买家额度、未付款冷却与虚假付款限制只看卡密历史。

生产状态：代码已接线；真实 DujiaoPay 商户的影子验收与生产切换按 [docs/market-platform-wallet-implementation.md](docs/market-platform-wallet-implementation.md) §13 清单执行，已知未实现项见该文 §14.8。

**旧支付退役边界**：商家专属充值、授信、预存、账单声明确认、Binance 自动到账、收款资产和旧月租运行模块已移除。已发布基线和迁移不修改；旧金融证据不自动迁成余额，也不删除历史 journal。迁移 87 只分离业务联系方式，不复制支付方式。详见 [市场支付清理契约](docs/market-wallet-retirement.md)。

USD 是唯一记账资产；人民币每 15 分钟按验证后的汇率近似展示。独立 GET /v1/market/config 返回来源、时间及新鲜度，不依赖支付渠道或充值模式。

### Router 联邦 —— 横向扩展

未来外部容量消费者将以 Gateway 身份按 Router 分别注册，并通过版本化 grant 读取该 Router 的 Share capacity、查询已授权 headroom、反馈已授权 Share 的运行状态或使用签名 proxy。当前 grant contract 尚未形成，普通 Share 可见集为空并整体 fail-closed。observation 只允许保存 Gateway principal、已授权 Share/model、状态、延迟、token 数和地域；不保存下游用户/API key、USD 价格、余额或 settlement。Gateway 不跨 Router 共享 Router-local session。

| 表/入口 | 主体 | 认证/状态 |
|---|---|---|
| `router_gateways` / `/v1/gateways/register` | 单个 Router 上的 Gateway 公钥身份 | 公开基础注册；当前 owner email 为本地审计字段 |
| `/v1/gateway/*`、`/_gateway/proxy/*` | Gateway capacity adapter | Ed25519 signed headers (`x-cc-gateway-*`)、timestamp、nonce、body SHA-256、scope |
| `gateway_request_observations` / `capacity_request_observations` | 中性 observation 写入与兼容读取面 | 仅 Gateway source；不含旧 Market identity、价格或 settlement |

旧 `router_markets`、Market host/session/proxy 和 `/_market/proxy/*` 已从 active path 退役。Migration 19 创建并校验临时不可写 archive；migration 21 在再次校验后物理删除全部旧 live/archive 表，只保留不含身份的聚合 retirement receipt。

---

## 3. 隧道数据路径

```
浏览器 / CLI
  → Cloudflare
  → axum (:80)
      ├─ <share> host → proxy_handler
      └─ api host → user_model_proxy_handler → proxy_handler
  → subdomain_for_host()  剥离 tunnel_domain 后缀    src/proxy.rs
  → ProxyRegistry.routes 查表
  → reqwest 请求 127.0.0.1:<临时端口>
  → 双向字节桥 ↔ SSH forwarded-tcpip               src/ssh/bridge.rs
  → tokenswitch-client → 真·上游供应商
```

**路由表**是子域名到逻辑路由的映射:

```rust
routes: Arc<RwLock<HashMap<String, LogicalRoute>>>
```

`LogicalRoute`(`src/proxy.rs`)用三段式管理连接世代,支撑无损切换:

| 字段 | 作用 |
|---|---|
| `active: Option<RouteEntry>` | 当前生效的后端 |
| `candidates: BTreeMap<u64, RouteEntry>` | 已注册但未提升的连接,按世代号排列 |
| `draining: BTreeMap<u64, RouteEntry>` | 老连接排空中,上限 5 分钟 |

路由处于 `Reconnecting` 状态时,新请求经 `watch` channel 最多阻塞等待 3 秒(`ROUTE_RECONNECT_WAIT_TIMEOUT`),每条路由最多 128 个等待者,超时返回 `503 tunnel-reconnecting`,而非立即 502。

响应体由独立 pump 任务经容量为 8 的 channel 流式透传,`ProxyResponseLifecycle`(`src/proxy.rs`)持有并发许可与流量记录直至流关闭;首个事件、空闲与最长生命周期超时分别为 120 / 900 / 7200 秒。SSH 侧的双向桥另有写阻塞与半关闭空闲各 300 秒超时。

> **已知行为**:排空窗口内新老两条 SSH 连接可同时为同一子域名转发流量。这是优雅轮换的设计取舍。

---

## 4. 认证与准入

### 用户登录与密码救援

Router 默认邮箱验证码登录，可选密码登录。`store::password_auth` 使用 Argon2id（64 MiB / t=3 / p=1），限制两个并发计算任务，并在计算前持久化邮箱、来源、设备与全局尝试预算。网页改密和本机 CLI 共用 credential version-CAS 事务，同时写 hash、撤销全部旧 Session（含 refresh 宽限）、审计与邮件 outbox；不改变 API Token、角色或资金。

`user_sessions` 保存真实认证方式、原始邮箱验证时间和登录事件 ID。刷新仅继承这些事实，不续期最近 10 分钟的邮箱证明。旧 Session 不追认新证明。Session 解析和 refresh 使用权威数据库写事务检查 `auth_version`，包括 Turso 委派到主库的事务读取。

`user_cli` 通过受限本机 Unix socket 在线管理任意已有用户；只有 root／服务 UID 可用。显式离线模式复用进程锁和项目数据库层，不运行迁移、不建用户、不自动回退写库。安全通知为英文带样式邮件，冻结内容和幂等键，限次退避重试，发送失败不回滚改密。详见 [密码登录与本机管理](docs/password-authentication.md)。

### SSH 面

见 [PROTOCOL.md](PROTOCOL.md) 第 5 节。要点:仅一次性密码认证、用户名必须为 UUID、无 shell / exec / sftp、只放行 `tcpip_forward`。

### 分层限流

| 层 | 结构 | 存储 |
|---|---|---|
| 注册准入 | 全局 / 来源 / 公钥三级 TokenBucket | 内存(`registration_admission.rs` `LimiterState`) |
| 新身份配额 | 10 分钟 / 小时 / 日 滑窗 | 业务 libSQL(重启不重置) |
| 未绑定 Owner 水位 | 默认 50000,达到后暂停新身份准入 | 业务 libSQL |
| 请求并发 | Share 级租约表 `ShareRequestRegistry`,加免费 Share IP 与图片任务两个 `KeyedConcurrencyLimiter` | 内存(`proxy.rs` `ProxyRegistry`) |
| 认证滥用 | 10 分钟 10 次失败 → 封禁 1 小时 | 内存(`abuse.rs`) |
| Share 级滥用 | 同一 Share 10 分钟 10 次违规 → 封禁 1 小时 | 业务库 `share_client_bans`(`ShareAbuseTracker`) |
| 请求体体积 | 三档上限:普通 10 MB / 视频 32 MB / 图片 48 MB(可配置) | 内存缓冲上限(`proxy.rs` `proxy_request_body_limit()`) |

请求体体积不是速率限制。`proxy_request_body.rs` 为统一 API、Share、Gateway 和图片/模型封禁前置检查提供一次读取、共享缓存及全局内存准入。三档大小由 `TOKENSWITCH_ROUTER_PROXY_{,MEDIA_,IMAGE_}REQUEST_BODY_LIMIT_MB` 配置；默认首字节/有效数据空闲/上传硬时限为 30/30/300 秒，有进度的长历史上传可以超过 30 秒。旧 `REQUEST_BODY_TIMEOUT_SECS` 保持总时限别名语义，新 `REQUEST_BODY_MAX_DURATION_SECS` 优先。

请求体读取与有界 JSON 检查发生在 Share 并发准入之前，大小超限 413、读取/长度错误 400、超时 408、内存或解压容量不足 503，不能据此给账号记故障或换账号。缓冲容量、扩容复制、解压工作集、JSON scratch 和图片重写结果受共享预算约束；lease 跟随 `Bytes` 的最后一个副本及转发生命周期释放。JSON 路由仅检查有界解压视图，常规转发/签名仍使用原始 wire bytes，HTTP/1.x 未读完 body 时显式关闭连接，HTTP/2 仅隔离当前流。配置迁移与验收见 [运行手册](docs/runbook-ingress-body-timeouts.md)。

Router 转发到 Client 时,会在签名头旁再写一个**不参与签名**的 `x-tokenswitch-ingress-body-limit`(十进制字节,值 = 该请求命中的档位),Client 取 `min(本地上限, 声明值)` 作为本次 ingress 的生效上限。因此:

- 该头不必签名——伪造只能把上限压低(伪造者自伤),抬不高 Client 的本地配置;`is_internal_share_context_header()` 还会剥离来自公网的同名头。
- 两端可独立升级:旧 Client 忽略该头、沿用自身硬编码值;旧 Router 不发该头,新 Client 回退到历史默认值(普通 2 MiB / 视频 32 MiB / 图片 48 MiB)。
- 新版 Client 的本地上限默认取 Router 允许的最大档位(64/256/256 MB),所以默认由 Router settings 决定实际天花板;卖家可在 `server.json` 的 `requestBodyLimits` 或 `TOKENSWITCH_{,MEDIA_,IMAGE_}REQUEST_BODY_LIMIT_MB` 中主动收紧。

Router 侧并发只按三类键限制:`share_id`(Share 并发池)、免费 Share 的真实用户 IP(默认 1)、每个 Share 的图片任务(同时最多 1 个)。按用户邮箱的并发由 Server 的 email grant 执行,Router 只识别并映射其稳定错误码。

> **已知限制**:内存 TokenBucket 无持久化,进程重启即清零。业务库侧的新身份配额能兜住真正的身份创建,但尝试洪水本身在重启瞬间不受限。

### 真实客户端 IP

`src/cf.rs` **不调用任何 Cloudflare API**,它只硬编码 Cloudflare 的 IPv4/IPv6 网段(`cf.rs` `CF_IPV4_CIDRS` / `CF_IPV6_CIDRS`),用于判断 TCP peer 是否为 CF 边缘节点。

- peer 是 CF → 信任 `CF-Connecting-IP` / `CF-IPCountry` / `CF-ASN`
- peer 非 CF → 回退 socket peer IP

这防止伪造头绕过免费档限流(`client_meta.rs` `extract_client_metadata()`、`proxy.rs` `trusted_asn_header()`)。

---

## 5. 数据层

业务库与 metrics 库分离。业务 schema 由冻结 baseline 与顺序 migration 管理，清单以 `src/schema.rs` 的 `MIGRATIONS` 为准（`a40bc94` 时为 0001–0077；0053 起为平台钱包相关迁移）。

**数据库模式**:

- `local`:独立本地 libSQL 文件,WAL 模式。
- `turso`:Turso Cloud Embedded Replica,本地读、远端委派写,周期拉取远端 frame。未启用 offline writes,远端不可用时写操作失败并将健康状态置为 unavailable。
- metrics 始终通过独立本地 `libsql-rusqlite` 文件存储,不进入 Turso。除采样表外,持久化事故、transition、投递 outbox/attempt、渠道测试和 source-event 去重也位于该文件；清空 metrics 采样不会清理这些事故表。

**连接模型**:业务读写保留单个 `Arc<Mutex<Connection>>`,外键开启、`busy_timeout = 5000ms`;local 模式额外启用 WAL。同步 facade 在专用 Tokio runtime 执行 libSQL async I/O,从而保持现有 store 的同步 SQL 边界。Turso 周期同步通过独立的 database handle 运行,健康快照通过共享原子状态读取,两者都不获取业务连接 mutex。

**Schema 策略**:仅支持全新环境。空库首次启动在 `BEGIN IMMEDIATE` 事务中安装 `schema/0001_baseline.sql`,随后写入版本与 SHA-256 checksum。非空且没有迁移元数据的旧库、未知版本和 checksum 不匹配都会拒绝启动,不执行历史探测、补列或数据迁移。

**baseline 不可再修改**:已部署的库都记录了 `schema/0001_baseline.sql` 的 SHA-256,改动该文件会让所有既有库以 `database migration 1 checksum mismatch` 拒绝启动,同时使自升级在 `check-db` 自检阶段静默失败。任何后续 schema 变更只能新增 `schema/00NN_*.sql`,`src/schema.rs` 的 `baseline_checksum_stays_frozen` 测试钉死了该文件的 checksum。

**Turso 运行约束**:只支持单个可写 Router 实例,不包含 leader election 或多写协调。`/v1/healthz` 暴露模式、可用状态、最近同步/失败时间、连续失败次数与同步 frame 数；远端故障时返回 503,但不向调用方暴露底层连接错误或 Token。

### 表分组

| 域 | 代表表 |
|---|---|
| 身份与隧道 | `installations`、`leases`、`tunnel_route_heads`、`shares`、`installation_client_tunnels` |
| 计量 | `share_request_logs`、`gateway_request_observations`、`capacity_request_observations`(兼容视图)、`image_generation_*`;`llm_request_metrics` 位于 metrics 库 |
| 健康 | `share_health_checks`、`installation_health_checks`、`share_model_health_state` |
| 平台钱包与 Provider 收入 | `market_finance_control`、`market_wallet_accounts`、`market_wallet_holds`、`market_journal_transactions`、`market_journal_postings`、`market_journal_seals`、`market_payment_channels`（含 revisions／settings）、`market_topup_*`、`market_platform_contracts`、`market_platform_periods`、`market_delivery_slices`、`market_provider_earning_lots`、`market_provider_earning_holds`、`market_payout_*`、`market_wallet_policy`、`market_wallet_transfers`、`market_earning_wallet_conversions`、`market_commission_*`、`market_service_disputes`、`market_notification_outbox`、`market_finance_reconciliation_cases`、`market_finance_audit_events` |
| 旧 Provider 资金轨道 | `supplier_billing_profiles`、`market_credit_accounts`、`market_service_contracts`、`market_service_intervals`、`market_accrual_entries`、`market_invoices`、`market_invoice_lines`、`market_payment_declarations`、`market_payment_receipts`、`market_payment_intents`、`market_prepaid_*`、`market_funding_*`、`market_recurring_*`、`market_billing_*`、`market_credit_restrictions` |
| Client Market | `online_client_listings`、`online_client_leases`、`online_client_operations`、`online_client_probes` |
| 联邦与市场 | `router_gateways`、`share_market_listings`、`share_market_seats`、`share_market_subscriptions`；旧 registry/live/archive 表均已由 migration 21 物理删除 |
| 市场供应商身份与排名 | `market_provider_profiles`、`market_provider_aliases`、`market_provider_identity_events`、`market_provider_share_windows`、`market_provider_effective_selections`、`market_provider_rank_generations`、`market_provider_rank_entries` |
| 通知 | `installation_notification_state`、`client_notification_events`、`client_notification_runtime`、`notification_deliveries`、`notification_delivery_items`、`notification_delivery_attempts`、`user_notification_channels`、`telegram_bot_runtime`、`telegram_bind_tokens`、`telegram_inbound_updates`、`telegram_poll_cursors`、`bark_binding_attempts`、`bark_provider_runtime` |
| 运维告警信号 | `operator_alert_signal_outbox` |
| 聊天 | `chat_rooms`、`chat_messages`、`chat_visits`、`share_presence_state`、`client_chat_system_outbox`、`chat_public_payment_assets`、`chat_rate_limit`、`chat_email_events`、`chat_email_deliveries`、`chat_email_delivery_items` |
| 认证 | `users`（含用量卡片公开开关与 auth version）、`user_sessions`、`user_api_tokens`、`email_login_challenges`、`user_password_credentials`、`auth_password_attempts`、`auth_password_events`、`auth_password_notifications` |
| 用户模型路由 | `user_model_routing_profiles`、`user_model_routes`、`user_model_route_events` |

### 账户用量（Provider / Consumer）

账户页提供双视角用量（只计 model + token，不算 cost）：

- **Provider**：`owner_email` 下多 installation / share 的被消耗量 → `GET /v1/me/usage/provider`
- **Consumer**：`user_email` 跨 share 的调用量 → `GET /v1/me/usage/consumer`
- **用量卡片设置**：`GET/PATCH /v1/me/usage-card`；公开统计默认开启，卡片身份直接使用账号邮箱，公开 URL 使用稳定的用户 UUID
- **公开 SVG**：`GET /v1/public/embed/global.svg`（全站）、`GET /v1/public/embed/usage/:user_id`（可关闭的个人卡片）；默认 `24h`、浅色主题
- **公开 JSON**：`GET /v1/public/usage/global`（全站，与上面那张 SVG 同一份 `usage_global` 数据）；默认 `24h`，默认返回全部模型行，`?models=N` 才截断。没有对应的个人 JSON —— 逐用户数据只经 SVG 出口，受用量卡片开关约束
- 数据来自现有 `share_request_logs` / Gateway-only `capacity_request_observations` 短窗口聚合（24h / 7d / 30d）；migration 21 只把能关联已知 Share 且具备用户身份的旧 observation 最小化迁入 `share_request_logs`，原 `market_request_logs` 与 archive 已物理删除

### 已知限制

- **单连接全局锁**:所有业务 store 方法(含只读)都要 `self.conn.lock().await`。local 模式的 WAL 不缓解进程内这把 tokio Mutex 的串行化；Turso 委派写也经过该锁。周期 replica sync 和健康快照不经过该锁。这仍是当前最确定的扩展性瓶颈。
- **单活 Turso 写实例**:当前不支持多个 Router 同时写同一 Turso 数据库；云端不可用时写请求直接失败,没有本地补写队列。
- **`user_api_tokens.token_plaintext`**:默认 token 以明文存储,以支持在 UI 中重复展示 API key(列定义于 `schema/0001_baseline.sql`,读写见 `store.rs` `get_default_user_api_token()` / `insert_default_user_api_token()`)。同表已有 `token_hash`。DB 泄露即等于活跃 token 泄露。
- 健康检查类表使用 AUTOINCREMENT 追加,依赖 `cleanup_expired_data` 清理而非 schema 层 TTL。

### Client 公开聊天室与市场事件

聊天室身份只使用 `installation.id`。每个已验证 Owner 的 installation 最多有一个 active 房间,该 Client 下所有 Share、Share Market 租约、Client Market 租约和旧 Provider 资金轨道的账务事件都写入同一房间；系统不创建 Share 房间或 Share 成员期。

业务事务先在同一 libSQL 事务内写入 `client_chat_system_outbox`,后台再物化为 `author_kind=system`、`message_kind=market_event` 的不可删除消息。`source_kind + source_event_id + installation_id` 提供幂等键；失败事件指数退避,达到上限进入 dead-letter,不会阻塞后续事件。Owner、Provider、租客和事件 actor 会自动写入 `chat_visits`,因此可在各自入口看到房间与未读数。

平台钱包的充值、扣款、余额、Provider 供应商收入不进入公开聊天室,只写入私有的 `market_notification_outbox`(站内通知、邮件与 Telegram)。市场系统消息公开完整交易上下文,包括双方邮箱、金额、收款资料、付款凭证、reference/note、争议或回收原因和不含凭据的原始错误。物化系统消息时,仅当同源收款图片属于 payload 中的 Owner/Provider/Supplier,才写入 `chat_public_payment_assets`；该映射随消息级联删除并阻止资料更新提前清理图片。后端禁止 API Key、OAuth/Session token、Cookie、Authorization、密码、secret、私钥、SSH/lease 凭据和带凭据 query/fragment 的 URL 进入 outbox；仅 `kind=crypto` 的 `USDT`/`USDC` 收款资产符号可使用 `token` 字段。前端渲染前再次过滤。系统消息不创建 `chat_email_events`,只有真人访客消息可触发 Owner 聊天提醒邮件。

---

## 6. 控制平面

Router 需要把 dashboard 上的 share 配置变更推送到 Server。两条路径:

**同步路径**(首选,`src/ctl_client.rs`):复用已建立的反向隧道,直接调用 Server 的 `/_ctl/apply_share_settings`,HMAC-SHA256 认证。延迟从「一个轮询周期」降到「一个 RTT」。

**异步路径**(降级):写入 pending-edit 队列,Server 经 `POST /v1/shares/pending-edits` 拉取、`POST /v1/shares/edit-ack` 确认,并可通过 `GET /v1/shares/edit-events`(Ed25519 签名的 SSE 流)获得即时唤醒。

降级触发条件见 [PROTOCOL.md](PROTOCOL.md) 第 7 节。

Router 从不改写 Server 返回的 descriptor,只做校验;若客户端只部分应用补丁,Router 拒绝落库而非静默持久化(`store::validate_returned_share_against_patch`)。

---

## 7. 后台任务

`main.rs` 在监听器绑定后拉起以下 `tokio::spawn` 任务:

| 任务 | 周期 | 职责 |
|---|---|---|
| `cleanup` | 300s（`TOKENSWITCH_ROUTER_CLEANUP_INTERVAL_SECS`） | 过期数据清理 + 市场主机对账 |
| `database sync` | 按配置 | 仅 Turso 模式：周期拉取远端 frame |
| `Share request watchdog` | 10s | 释放超时未结束的 Share 请求占用 |
| `probe` | 30s | 隧道连通性探测（`/_share-router/health`） |
| `runtime` | 5min | share 运行时快照刷新 |
| `model health` | 30s 唤醒 | 按 UTC 半小时槽领取并执行模型健康探测 |
| `Share listing usage rollup` | 1h | 重建 Share 挂牌用量汇总 |
| `Market Provider rank` | 启动后立即，随后 15min | 跨 Share/Client/资金关系归并 Provider 身份，原子发布排名代次；失败保留 last-good |
| `Share request log recovery` | 15s | 从在线 Client 补拉缺失的 Share 请求日志 |
| `resend usage` | 10min | Resend 配额轮询 |
| `metrics collector` | — | 指标采集 |
| `clock health` | — | 以多路 HTTPS `Date` 仲裁主机时钟偏差 |
| `operator alerting` | 2s | Client 信号入库、静默到期、已注册 IM 渠道投递与重试 |
| `client notifications` | 5s | 离线/恢复通知 outbox（邮件 / Telegram / Bark） |
| `telegram bot` | 长轮询 | 用户通知 Bot 的入站半边:消费 `/start` 深链完成账号绑定 |
| `chat email notifications` | — | 聊天邮件投递 |
| `online Client Market` | 3s 唤醒 | 调度到期的五分钟探测，核对签名状态、租约期限、释放与清理回执 |
| `Share Market` | 5s | managed grant、免费期限与 Share 租约状态对账 |
| `Market wallet delivery` | 5s | 处理钱包合同的试用、服务计费、月租续期与余额不足状态。在线 Client 租约由市场任务按合同状态续期或回收 |
| `market payments` | 30s（Webhook 可即时唤醒）；网关扫描每 10min 检查一次；审计 1h | 充值订单对账与补偿查单、Provider 收入成熟解锁及自动计入钱包、每日／每周孤儿已付单扫描、财务不变量审计 |
| `market notifications` | 10s；提醒 1h | 钱包与 Provider 通知 outbox（邮件 / Telegram）；续费与余额不足提醒 |
| `USD/CNY market FX` | 15min | 获取并验证 USD/CNY 展示汇率 |
| `ip blacklist log` | 600s | 黑名单统计落日志 |

**关停**:收到 SIGTERM 或 Ctrl-C 后,先向全部后台任务广播停止信号,再停 HTTP 接入并排空最多 30 秒,然后关闭 SSH(最多 15 秒,其中转发任务排空 5 秒);超时的服务任务才会被 abort。随后所有后台任务共用 15 秒期限退出,只有超时者被 abort;Turso 模式最后再做一次 `sync_database()`。

> **已知行为**:后台任务在关停开始时就于下一个 `.await` 处停止。store 方法在业务库锁内同步执行,单次 store 调用的事务不会被切开,但跨多个步骤的工作流仍可能在步骤之间中断,依赖各自的幂等对账在重启后补齐。

---

## 8. 通知系统

采用 outbox 模式,三阶段循环(`src/notifications.rs`):

1. **reconcile** —— 扫描在线状态,产出离线/恢复事件;推进持久化 baseline,使停用期间的事件不会补发
2. **aggregate** —— 同收件人事件在窗口内（默认 60s）合并为一个批次；风暴检测触发时进一步合并为 digest，并解析账号当前唯一选中的可用渠道，不可用时回落 Email
3. **deliver** —— worker 以 90 秒租约认领批次，按批次自身的 `channel` 经 Resend、Telegram Bot API 或 Bark `/push` 发送

可靠性设计:

- 聚合时冻结渠道载荷和稳定幂等键,重试不会重新渲染正文
- 12 次尝试后进入死信
- 可重试状态码:408、425、429、5xx,以及带 `concurrent_idempotent_requests` 的 409
- 单收件人与全局双层小时配额按真实发送 attempt 统计,offline 与 registration 两条 lane 额度互不占用

### 8.1 通知渠道抽象

渠道 ID 使用可扩展的小写字符串(`src/notification_channels.rs`),用户偏好、outbox、attempt 和 transport registry 均不依赖组合枚举。`user_notification_channels` 每个用户/渠道一行,`enabled` 与绑定 `state` 分离；目标、provider identity 和 revision 会冻结到 `notification_deliveries`。外部调用开始前再次验证 revision,因此关闭、解绑、换绑或 Bot 身份变化会取消尚未开始的旧目标。`target_revision = 0` 只用于没有账户渠道归属的强制注册邮件与兜底邮件。

- **通用 outbox**:`notification_deliveries` 保存具体渠道、脱敏归属、冻结 payload 与结构化失败信息；`notification_delivery_items` 以 event/recipient/channel 唯一。正常聚合只生成当前单选渠道的一份投递；渠道切换或目标失效会取消尚未开始的旧投递，再把原事件释放并重新聚合到新渠道。
- **attempt 级额度**:claim 时先写 `reserved`,provider 调用前改为 `started`,结果最终进入 `sent`、`retry`、`failed` 或 `cancelled`。小时额度统计 started attempt 与未过期 reservation；过期 attempt 会先终结再重新认领,不会永久占住 live-attempt 唯一索引。
- **回落而非丢弃**:目标为空、Telegram Bot 不可用或 Bark Provider 不可用时至少生成 Email。Registration lane 固定走邮件，首次登录口令提示不进入第三方 Push 渠道。
- **并发关闭语义**:禁用渠道或解绑会取消 pending/retry 及未开始的 reservation；已经进入 provider 调用的 started attempt 可完成,避免在未知发送结果下重复投递。
- **不可达处理**:Telegram 明确返回 chat 不可达，或 Bark 明确返回已知的 Device Key 查询失败时，事务会校验 delivery 归属、Provider identity、目标与 revision，结束当前 attempt，只使匹配绑定失效，并释放原事件生成一次邮件回落。普通 Bark 400/404 或 401/403 归为 Provider 配置故障，不会删除用户绑定。

Telegram 绑定链路：`POST /v1/me/notifications/telegram/bind-link` 只持久化 128 位 token 的 SHA-256，返回基于已验证 Bot username 的深链。已使用或撤销 token 保留 7 天，所以反复申请/撤销不能绕过用户与 IP 小时限额。polling 与 webhook 都先以 `(bot_id, update_id)` 幂等写入 `telegram_inbound_updates`；polling cursor 与整批 insert 在同一事务推进，handler 使用租约重试并且不会因单条失败丢弃后续输入。Bot token 热更新后先调用 `getMe`：Bot ID 不变时保留绑定并恢复对应阻断投递，Bot ID 变化时撤销旧链接、使旧绑定失效并启用邮件回落。该 Bot 与下节的运维告警 Telegram adapter 配置和状态相互独立。

Bark 绑定链路：`POST /v1/me/notifications/bark` 只接受管理员指定 Server 下的完整 Push URL，持久化脱敏的用户/IP 尝试记录并先发送验证消息。成功后 Device Key 以 XChaCha20-Poly1305 加密，AAD 绑定用户、credential revision 与 Provider identity；完整 Push URL 不回显。主密钥和版本是启动期边界，修改后绑定、选择和自动投递都会 fail closed，直到 Router 重启；Provider generation 还会阻止验证期间配置离开再恢复造成 ABA。Server 或密钥身份变化会使旧绑定失效，用户需重新绑定。连续系统性失败会打开持久熔断，显式绑定或管理员测试可探测并提前恢复。绑定尝试与 Telegram token 审计均保留 7 天。

### 8.2 运维事故与 IM 渠道

`src/alerting/` 使用 metrics SQLite 保存 `alert_incidents`、`alert_transitions`、`alert_deliveries`、`alert_delivery_attempts`、`alert_channel_checks` 和 `alert_source_events`。Fingerprint 保证同一条件同时只有一个活跃事故；Metrics 条件按完整观测集 reconcile，Client presence 则通过业务库 `operator_alert_signal_outbox` 跨库传递，source event ID 同时在两侧去重。

事故状态为 `firing`、`acknowledged`、`silenced`、`resolved`。warning/info 条件先在 `alert_condition_candidates` 持续观测 30 秒才升级为事故，已有条件需连续消失 60 秒才恢复，以吸收指标阈值抖动；critical 仍立即触发。确认与静默不伪造恢复；严重级别升级会重新唤醒已确认事故，静默到期仍异常时自动回到 firing，真实恢复始终产生 recovery transition。warning 不产生周期提醒；未确认 critical 的提醒以配置间隔为起点指数退避，最长 24 小时。每次可通知 transition 在同一 metrics SQLite 事务内冻结渠道 payload 并创建 delivery；同一事故尚未发送的旧 delivery 会先进入不可重试的 `superseded`，且曾接收高等级 firing 的当前启用渠道不会因事故降级而漏掉 recovery。worker 使用 60 秒 claim lease、带稳定 jitter 的指数退避和 12 次自动尝试；attempt number 防止过期 worker 覆盖已被重新认领的投递。

渠道适配器通过稳定的字符串 ID 注册，投递 policy、outbox、渠道状态和管理 API 均不依赖具体供应商。当前注册 Telegram adapter（Bot `sendMessage`）与独立的运维 Bark adapter（`POST /push`）；未来渠道可在不改动事故状态机和存储模型的前提下加入。所有渠道错误在持久化和 API 返回前截断并清除换行或 Token/Device Key，Secret Settings 只返回 `hasValue`。

---

## 9. 前端

Next.js 静态导出(`output: "export"`),`build.rs` 遍历 `frontend/out/` 生成 `include_bytes!` 匹配表编译进二进制,由 `/*path` catch-all 提供服务。单文件部署,无外部资源依赖。

- 无外部状态库,纯 React Context
- i18n 覆盖 `en` / `zh-CN`
- **Settings 控制面**(`/settings/`):受管环境变量按 8 个分类组织，分类下的标签页、字段分组和非 `.env` 面板由后端 `SETTINGS_SECTIONS` 声明，每个字段分组恰好属于一个标签页，字段分类由此推导。后端 schema 是字段类型、约束、依赖、风险、重启边界和展示层级（essential/advanced/bootstrap/managed）的唯一来源，前端 i18n catalog 只覆盖文案。bootstrap 字段（监听地址、文件路径）只读，validate/PATCH 拒绝修改。快照附带 `unrecognizedKeys`：`.env` 中既非 Settings 字段、也不在 `UNLISTED_ENV_KEYS` 的 `TOKENSWITCH_ROUTER_*` 键；`audit-settings-contract.mjs` 保证代码读取的每个键都已登记，避免清理误删仍在使用的配置。`GET /v1/admin/settings` 在一个快照中返回 schema、持久化值、进程有效值、来源和 SHA-256 revision；validate/PATCH 都要求 `expectedRevision`。进程启动前已有的环境变量被标记为只读 override，Secret 只暴露 `hasValue`。静态字段以启动快照计算 durable pending-restart，动态字段保存后直接更新 `DynamicSettings`；快照从当前 `DynamicSettings` 反向生成热更新字段的运行值，因此手工修改 `.env` 也不会被误报为已经生效。Client 分发设置额外通过 `POST /v1/admin/client-server-release/validate` 检查 GitHub Release 的 tag、目标 Commit 和 AMD64/ARM64 binary/checksum；相同 selector single-flight，并使用短期正/负缓存，404 与限流/超时不会混淆
- **持久化边界**:`PATCH /v1/admin/settings` 先在锁外完成 schema 与必要的外部 Release 验证，再获取 `DynamicSettings` 写锁并重新确认 revision，随后完成 `.env.new` 写入与 fsync、旧文件备份、原子 rename、目录 fsync，再发布动态快照。通知 lifecycle 同步失败会回写旧 `.env`。地图和公告使用独立 revision，前端在 409 时加载最新版本并保留用户草稿供复核
- **Operations 控制面**(`/operations/`):版本/服务操作、Router 日志、统一通知中心和 admin audit 从 Settings 中独立出来。通知中心按时间合并 metrics SQLite 的运维告警投递与业务 SQLite 的用户通知投递，支持来源、渠道、状态和文本筛选，并保持目标脱敏
- **网关**(`/gateway/`，顶部导航「网关」，仅登录可见；Share 卡片「添加路由」跳到 `/gateway/?action=add-route&shareId=`，旧的 `/?tab=mine&action=add-route` 链接由首页转发):独立页面，展示区域统一入口、用户 API Key 和 revision 化模型映射。默认出口与指定模型都用「可选 Share／路由队列」双栏维护首选 + 最多 5 个备选：每行自带指向另一栏的箭头，单击即移动，队列内可拖拽或上下移排序；Share 行只显示名称、在线状态和“供应商 · 模型”，额度与账号明细在 tooltip 中，健康色只取当前协议和执行指纹匹配的共享健康证据。每个协议标签下有只读的「实时路径」，按真实执行记录列出本人最近 15 分钟经统一入口的请求：命中的规则、依次尝试的 Share 及各自结果、最终状态和是否仍在流式输出；路由队列的每行也显示该 Share 在这条规则下的转发次数、非 2xx 次数和前序失败后转入次数（数据来自进程内有界记录，见 `PROTOCOL.md` 9.5）。草稿显式保存，后台元数据刷新不覆盖草稿，版本冲突与账号切换独立隔离。失败切换最多 4 次实际转发，跳过离线/熔断目标不占次数；Clients「我的」中的 Share 卡片只读展示首选及备选映射摘要。草稿只存在于网关页：站内链接或头像菜单离开前会确认，关闭标签页由 beforeunload 提示。
- **配置契约审计**:`cargo test admin::settings` 覆盖后端 schema、来源、关系和文件权限；`npm run audit:settings-i18n` 保证所有字段与分组都有中英文文案；`npm run audit:settings-contract` 保证 Rust schema、默认 `.env` 和前端字段 catalog 精确一致，且旧 Settings API 不会回流
- **账户 → 通知设置**(`/account/notifications`)：邮件、Telegram、Bark 三选一，邮件始终可选；第三方渠道未绑定或 Provider 未就绪时不可选，已选渠道临时不可用时明确显示 Email 回落。Telegram 绑定按钮在 `await` 前先 `window.open("about:blank")` 保留用户手势，失败则回落为可复制深链与 `/start <token>`；页面以 3 秒间隔轮询 `GET /v1/me/notifications`，并以 `verifiedAt` 变化识别重新绑定，5 分钟后停止。Bark 表单使用密码输入接收完整 Push URL，验证成功后只显示 Server 与设备掩码，解绑与重新绑定均受后端 revision fence 保护
- 设计 token 以 `--router-*` CSS 自定义属性承载(`frontend/app/globals.css`);当前 UI 只有浅色主题,没有可切换的暗色模式
- **Router 自己的 Web 终端**:xterm.js ↔ WebSocket ↔ `portable-pty` 起 `ssh` 子进程(非 russh client),一次性 ticket + 每用户 2 会话上限 + 空闲/硬超时。**仅 Host Provider 本人可开**,租客与 Router 管理员均不可
- **Client 自带的 Web 终端**(另一条链路):Clients 页条目上的「终端」按钮,与「控制台」共用同一套 iframe 窗口管理器(`components/dashboard/client-console/`)。它不经过 Router 的 PTY,而是把 client web URL 加上 `?view=terminal&embed=1`(`lib/client-web-view.ts`)后在 iframe 中打开,请求经 client tunnel 转发到 Server 的 `/web-api/terminal/*`,Client owner 通过短期、绑定父 Router Session 与当前 installation/Host/owner 的窗口凭据自动鉴权，Router 每次复核并注入签名身份；本地密码登录继续由 Server 管理。市场页面终端仅 Router owner 可访问。`embed=1` 让 Server 前端隐藏自己的页头、状态条和「结束会话」按钮,只渲染 xterm 画布——窗口标题栏和关闭按钮由 Router 这侧提供,不重复一遍。窗口按 `clientId + kind` 去重,因此同一 client 的控制台与终端各占一个窗口

---

## 10. 自升级

`src/admin/upgrade.rs` 实现进程自替换:

1. 同目录暂存临时文件(避开跨文件系统 rename 的 EXDEV)
2. 从 GitHub `latest` release 下载 `tokenswitch-router-linux-amd64`(180s 超时,仅 amd64,不校验 checksum)
3. `chmod +x`，执行 `--help`（5s）、`build-info`（5s，要求 `upgradeProtocolVersion=1`）及只读 `check-db`（30s）
4. 分块计算目标 SHA-256，保存目标构建和执行指纹
5. 复制并 fsync 同目录备份，原子覆盖 `.bak` 后原子覆盖安装目标，保留安装路径连续存在
6. 持久化重启交接，探测 systemd/nohup，再由 `setsid -f` 子进程延时重启
7. 新实例核对实际运行的 `/proc/self/exe` SHA-256，HTTP/SSH 启动且数据库健康后才确认成功

`src/admin/upgrade_task.rs` 将最近任务及最多 1000 条有序日志原子写入 `data_dir/upgrade/current.json`；broadcast 仅唤醒 SSE，快照和序号负责重放与补发。Operations 在版本卡下方显示固定高度的浅色面板，刷新恢复，结果须手动关闭。准备／下载／校验／哈希可中断，取消接受与进入安装共用同一状态锁；安装和重启不可中断。升级、重启、回滚共用服务操作锁。journal 故障隔离维护操作，不阻塞 Router 启动；替换后失败保留实际安装状态和备份，不自动回滚数据库。旧深色弹窗、断线就解锁和 health HTTP 200 就自动刷新升级页的逻辑已移除。[完整设计、协议和验证范围](docs/router-upgrade-progress-and-cancellation.md)

### Client 远程重启与关闭

首页 Client 卡片「运维」菜单可重启或关闭 tokenswitch-client 进程，记录在 `installation_process_operations`（migration 0144），每个 installation 同时只有一条 `requested`/`accepted` 操作。

- **权限**：重启与升级相同，未出租时为已验证所有者（`POST /v1/installations/:id/restart`），出租期间为租户（`POST /v1/client-market/online/leases/:id/restart`），经签名 ctl `/_ctl/market/restart` 下发。关闭只给已验证所有者和 Router 所有者（`official_provider_email`，写死的平台规则），出租中任何人都不能关闭：Router 见到未释放租约返回 409，Client 端以 `workspace_leased` 拒绝。Router 所有者关闭他人 Client 必须填写原因（≤200 字），并向所有者发 `client_shutdown_by_router_owner` 站内通知。关闭经 `/_ctl/process/shutdown` 下发。
- **完成判定**：操作行记下创建时的 `last_boot_id`；心跳带来不同 `boot_id`（Client 进程实例 ID）即置为 `cleared`，无已知 boot id 时 120 秒后的心跳即算。重启 15 分钟未回来、请求 120 秒未被确认、已接受的关闭 120 秒后 Client 仍在线，都视为失效：Dashboard 和状态接口立即按失败处理，下一次发起时把行关闭为 `failed`；同一进程在关闭请求 5 分钟后仍在心跳，则心跳直接把关闭行置为 `failed`，免得它屏蔽之后真实的离线告警。
- **不再拉起**：Client 关闭前写入数据目录的 `shutdown-latch.json`，并 disable systemd 单元或移出 OpenRC runlevel；闩锁存在时任何拉起的进程都只驻留，直到主机上运行 `tokenswitch-client resume`。
- **通知**：有效重启窗口内或已接受关闭后的离线不发离线通知（事件状态 `suppressed_intentional`，运营信号原因 `intentional_stop`），`presence_state` 仍照常转为离线以保证指标与清理正确；该离线周期恢复时（resume 后）同样不发「已恢复在线」通知，运营信号仍照常 resolve。
- **可见性**：`DashboardClientView.canRestart`=`canUpgrade`；`canShutdown` 要求未出租、隧道在线、无进行中操作；`processOperation` 只发给可操作该 Client 的查看者。

### Client 修改子域

首页 Client 卡片「运维」→「修改子域」（取代旧的「切换域名」双 Client 接管）。只有已验证所有者、隧道启用且在线的 Client 可以发起；输入框经 `GET /v1/installations/:id/subdomain/preview?subdomain=` 实时判定，提交走 `POST /v1/installations/:id/subdomain`（`expectedSourceInstallationId` 防止判定后持有者变化）。

- **判定顺序**（`src/store/client_subdomain_change.rs`）：语法不合法 → 保留名（`namespace::is_reserved_client_subdomain`：admin、api、dashboard、gateway、market、router、tokenswitch、www 等，及 `retired-`/`system-`/`internal-` 前缀）→ 本 Client 已在用 → 正在另一笔修改中（持有它的 Client 正参与另一笔修改，或已完成但目标 Client 尚未经显式 commit 或授权轮询确认的旧名，最多保留 24 小时）→ 有隧道行：属于本人 active installation 为 `own_*`，否则占用 → 无隧道但仍被 live public host、未释放 Client 租约别名或 Share 标签持有为占用 → 其余（包括只剩 tombstone 的历史名字）为空闲。保留名只对新选的名字生效，已在用的不受影响。复用历史名字时 public host revision 接着历史最大值递增，旧的 Client 网页窗口授权不会复活。
- **两种模式**（共用 `client_subdomain_takeovers` 两阶段状态机、恢复循环与签名 authorization 端点，migration 0145 加 `mode`）：`claim_free` 只改目标 Client，原名释放后任何人可再申请；`adopt_offline` 接管本人离线 Client 的名字，来源 Client 与旧接管一样被永久隔离、Share 停用、隧道改为 `retired-*`。来源在线、在宽限期内重连或正在重启时不可接管，提交前与提交时各再查一次。
- **阻断**：目标离线、隧道停用、已有进行中修改、在 Client 市场挂售/出租（来源同样检查）、目标 Share 有在租用户、重启/关闭进行中、新后缀下 Share 标签冲突，以及每 Client 滚动 24 小时最多 5 次非失败修改（`429`）。
- **名字复用**：tombstone 状态的 public host 在复用前移入 `public_host_label_history`，catalog 中每个 label 只保留一行。

### Buddy 积分摘要展示（2026-11-07）

Router 使用 `frontend/lib/buddy-quota-summary.ts` 在展示层简写已核对的国内积分包名称、合并签到批次金额，并仅显示仍有余额的最近失效时间。Share descriptor 不含内部 package name 时，仅凭已核对的 `codebuddy_billing_resource_v2` 来源识别名称映射；未知名称不合并。失效时间仅使用 expiresAt，不以周期 resetsAt 替代。期限不完整提示最近已知到期，已过期批次隐藏并提示待刷新；原始批次、余额及期限仍保留在卡片/详情/市场状态行的 title 中。同步协议和服务端额度数据不变。该本地实现不依赖 Server 源码或构建产物；规则与 Server Web 对齐，回归覆盖双产品和三种 App 投影。

本轮验证：摘要相关 24 项及完整前端 532 项测试通过，TypeScript 类型检查与 git diff --check 通过。生产构建尝试因 Google Fonts 下载 TLS 连接失败而阻塞，独立 curl 复核亦失败；未更改字体配置，未部署，不能据此声明线上生效。
