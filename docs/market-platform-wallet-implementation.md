# Market 平台钱包与 DujiaoPay 落地实施文档

迁移 0140 支持将已入账余额发行成固定面额卡密。切换后由卡密市场受理新交易，历史 C2C 订单继续按原条款交付。见[余额卡密与卡密市场](market-voucher-market.md)。

> 迁移 114–116：浏览器 Cookie 与 Bearer 隔离、旧会话撤销、逐请求设备签名、高风险操作的登录密码确认（迁移 121 取代 Passkey）、充值聚合熔断与独立链上验证、C2C 反占款、收款人同意退回及公平对账已接入。现行安全/部署规则见 [钱包安全与异常恢复](market-wallet-security.md)。

> 迁移 100／账户交互更新：账户市场交易改为可展开表格，退租结算随 Client 租约显示；「供应商中心」分为收入、买家准入、联系信息；导航栏余额提供共用充值表单的快捷操作。买家充值方式由后端 `methodCategory` 决定，每种方式只允许新启用一个渠道，不改写历史订单。当前入口、安全约束及验收见 [账户市场交互契约](account-market-ux.md)；以下旧章节不代表现行界面。

> 迁移 87：旧 Provider 专属支付运行模块、接口、Binance 设置、账务页和收款资产入口均已删除。以下早期章节为设计历史，不是当前部署操作手册；现状与验收以 [市场支付清理契约](market-wallet-retirement.md) 为准。历史金融表只保留审计证据，不代表仍支持旧轨道运行。

> 迁移 85、86 当前契约：资金操作二次邮箱验证码已移除；“仅依赖正常登录”已由迁移 114–116 的设备签名及迁移 121 的登录密码确认契约替代。英文通知采用统一样式、按收件人与目的降噪、分渠道持久化重试；详见 [资金登录授权与通知契约](market-financial-session-notifications.md)。旧挑战仅保留只读审计证据，不再提供验证码功能。

> 当前实现变更：外部提现、提现地址及手动「收益转入余额」章节已退役。净收益完成七天沉淀后自动计入平台余额，通过消费、邮箱转账或 C2C 流转；以 [收益自动到账契约](market-earnings-automatic-credit.md) 为准。下文相关旧设计仅保留为历史规划记录。

> 迁移 81–82 当前契约：财务模式现为「官方充值模式」，仅控制网关新充值。新市场发布／报价／购买始终使用平台余额；余额转账、C2C 和成熟收益自动到账独立于充值模式。C2C 及共享转账规则仍需 Owner 显式启用。关闭或退回影子测试不恢复旧 Provider 资金写入口，重新开放充值仍须通过当期渠道和账本验收。旧条款不自动迁账；下文关于单向模式切换及旧域清空门禁的早期设计不再是当前充值开放条件。

> 状态：代码接线完成，待真实商户影子验收和生产切换。DujiaoPay 契约依据官网 `/docs`（2026-10 提取）与参考项目 `dujiao-next` `41b86260`；若上游协议或 Router 代码变化，先更新契约测试和本文，再改资金路径。2026-10 增强（迁移 `0069`–`0074`）见 §14。

当前已接入平台钱包、DujiaoPay 充值、市场履约扣费、服务费、七天净收益自动到账、邮箱转出及 C2C 余额交易。供应商收入位于供应商中心的 `?tab=income` 标签，外部提现、提现地址、手动收益转入及独立收入旧页均已退役。账户余额不提供现金退款。是否开放生产支付仍由每个部署的 Owner 根据真实入账验收及对账门槛决定，本地 fixture 与代码实现不能替代真实商户、回调、邮件和线下付款验收。以下早期提现、迁移及手动转入章节保留为历史设计背景，当前流程以本文开头链接的契约为准。

> 2026-10 配置修订：迁移 `0056` 提供固定 DujiaoPay 回调 URL 和持久化查单时间表；迁移 `0057` 增加渠道版本锁、归档与密钥轮换状态；迁移 `0062` 将 Owner 的生产切换批准与模式字符串分开。DujiaoPay 官方控制台创建 Webhook 后会生成只展示一次的签名密钥；签名模式为默认，`poll_only` 是显式降级。代码集成不代表真实商户联调通过。

> 2026-10 充值闭环修订：迁移 `0067` 保存认证查单的脱敏付款标记、观测时间和摘要，不保存完整网关响应或交易 ID；`0068` 保存买家主动查单的排队、完成和重试状态。新充值操作不会按金额复用 `verifying/review_required/credited` 订单；但**同一个幂等键仍永远指向原订单**，建单结果不明时必须保留原键重试。所有付款入口先打开站内 `/wallet-checkout/` 页面，该页重新取得订单和认证查单的 `canPay`，确认没有付款线索、取消请求或过期网关期限后才跳往 DujiaoPay；不能凭旧列表里的链接继续支付。买家可以停止使用任一未结订单的站内付款入口，但这不是网关取消或资金结案。30 分钟是核实／尝试安全终结的时间，不是无条件关闭保证。

现有 `review_required` 订单不可通过迁移自动释放。Owner 应在「待核对充值单」中重新查单，检查脱敏付款标记、DujiaoPay 商户记录和本地回执／journal；只有网关当前明确为无付款证据的终态，且历史含糊线索获得商户侧核对记录时，才能使用现有带审计的恢复流程。若网关仍返回付款线索，继续隔离并升级人工核对；不要删除订单、手改状态或让浏览器回跳充当付款证明。核对单打开超过 24 小时且充值仍待核对的数量会显示在财务状态并写入告警日志。

## 1. 目标、决策与边界

目标是把 Share Market、Client Market 的付费流统一为「用户向平台充值 → 全站钱包支付 → Provider 按履约获得收入 → 沉淀至少七天 → Provider 申请提现 → Router Owner 线下付款」。用户不再给每个 Provider 单独充值，也不再为了租用一项服务配置某个 Provider 的收款信息。

已确定的产品决策：

1. 首版只有一个 USD 计价的钱包资产；同一用户在两个 Market 和所有 Provider 间共用。钱包归属使用 Router `user_id`，不使用邮箱、Provider 昵称或可变化的公开别名。首版不把其他游戏币或支付资产与 USD 混合；日后增加资产必须创建独立账本和明确兑换契约。
2. 充值渠道由 Router 内置。Owner 在 Settings 可配置并同时启用多个渠道，首个适配器为 DujiaoPay；多个渠道订单与密钥隔离，但成功充值进入同一个用户钱包。
3. DujiaoPay 首版使用托管收银台模式：Router 以固定商户订单号创建支付单，用户在收银台选择链和币种。Router 不要求用户输入 Binance UID，不伪造一个可由 Binance 自动识别收款人的二维码。固定链/币下单作为以后可加的渠道模式，不妨碍当前表结构。
4. Market 首版不继续向用户开放 Provider 专属预存、Provider 授信、账单付款声明或商家确认收款作为付费购买手段。免费供给、试用、商品准入、Provider Rank、服务控制和合同完整性校验仍保留。
5. 平台钱包扣款不是 Provider 立即获得可提现款。固定月租先记「未履约款」；按秒服务只对可计费履约时间扣款。形成 Provider 收入的每一份，最早在 `max(buyer_debited_at, fulfilled_at) + 604800 秒` 转为可提现。所有时间使用 UTC。
6. 买家消费按商品原售价扣款，不另加消费手续费；充值按用户希望到账的本金另加维护费，默认 5%，Owner 可设置 0–100%（精度 0.01 个百分点）。例如填写 10 美元，到账 10 美元，维护费 0.50 美元，向网关支付 10.50 美元。金额与政策版本在报价和订单内冻结；渠道费率仍只是网关成本估算，不能与用户维护费混淆。Provider 从已履约收入中承担的独立平台服务费见 §16，不增加买家商品售价。
7. Provider 首版提现资产为指定网络的 USDT，面额按 `1 USD 账面金额 = 1 USDT 名义转账金额` 处理，网络费由 Owner 承担。Owner 线下实际转账，Router 不掌握出款私钥，也不调用 DujiaoPay 出款。其他币种、银行账户和动态汇率不是首版范围，扩展时须增加「报价—接受」步骤，不能把汇差藏进现有提现记录。
8. 消费余额不支持提现或自助外部退款。用户可免费即时转给本 Router 中已验证且有效的其他用户；不得转给自己、未注册邮箱或转成 Provider 收入。未付款取消、服务退款回余额、外部退款／拒付冲正不受此限制；它们不是消费余额提现。DujiaoPay 返回页或 `refund.recorded` 事件都不等于已完成 Router 记账。
9. 不做旧财务数据迁移、不双写旧账本，也不把旧商家专属余额解释为新钱包余额。新资金域按新合同验收；旧迁移文件保持不可变，旧付费写入口在最终切换时退役。需要原位承接旧余额的运营环境不属于本计划。

## 2. 现状与替换清单

| 当前实现 | 代码入口／数据 | 新规则 |
| --- | --- | --- |
| 买家 × 商家预存与授信 | `schema/0049_market_prepaid_funding.sql`、`src/market_billing.rs`、`src/market_access.rs` | 钱包只按买家和资产分户；商家准入与资金账户脱钩。 |
| Binance 向商家 UID 充值及金额尾差 | `src/binance_settlement/`、`frontend/components/dashboard/market-funding-topup-dialog.tsx` | 改为向 Router Owner 的 DujiaoPay 商户收款，不复用 99 个尾差分配或商家凭据。 |
| 按秒服务从商家预存或信用扣费 | `src/market_billing.rs` 的 `allocate_accrual_funding_tx` | 从全站钱包预算与余额过账，Provider 收入按履约段生成。 |
| 固定月租首期和下一期均要求预留 | `src/market_recurring.rs` 的 `recurring_funding_summary_tx`、`capture_hold_tx` | 开通只预留／扣当期；下一期到期时再从全站钱包扣。 |
| 付费商品依赖 Provider 收款资料和结算资料 | `src/share_market.rs` 的 `ensure_payment_profile_tx`；`src/client_market_trade.rs` 的 `require_paid_offer_setup` | 发布时校验 Provider 身份与可用提现资料；收款资料不再面向买家。 |
| 每 Provider 资金汇总 | `src/market_providers.rs`、`docs/provider-ranking.md` | 买家侧改为一份全站钱包；Provider 页保留供给和质量，私有区展示与该 Provider 有关的订单／消费而非分户预存。 |
| 旧账单、退款义务和 Provider 人工确认 | `src/market_billing.rs`、`frontend/components/dashboard/account-billing-page.tsx` | 新账本、邮箱转账与 Provider 提现替代付费主路径；旧业务 API 退役时明确返回 `410`，不得落到泛用代理路由。 |

`dujiao-next` 可参考的代码路径：

- `internal/modules/payment/infrastructure/gateway/dujiaopay/dujiaopay.go`：API HMAC、幂等建单、Webhook 原始 body 验签。
- `internal/modules/payment/infrastructure/gateway/adapters/dujiaopay/adapter.go`：渠道配置及托管收银台适配。
- `internal/modules/payment/application/payment_service_recharge.go`、`payment_service_callback_wallet.go`：先建本地充值单，之后网关调用；成功时在同一事务更新支付单和钱包。
- `internal/modules/payment/transport/http/admin_channel_handler.go`：管理 API 遮盖密钥的交互。
- `internal/modules/payment/application/payment_service_wallet_test.go`：迟到、重复和并发回调的测试思路。

不得直接复制参考项目的资金判断：当前参考实现对签名正确的 `order.paid` 直接标为成功，未检查 `paid_source`；其钱包金额按两位小数处理，Router 现有按秒计费使用 `MONEY_UNITS_PER_MINOR = 86400`；渠道密钥遮盖也不等于数据库密文存储。此外，参考网关错误可能携带原始响应 body，Router 的公共错误和日志必须只保留稳定、脱敏的错误码。

## 3. 核心不变量与金额精度

- 每笔账务事件由一笔不可变 journal transaction 和至少两笔 posting 表达；同一 journal 内、同一资产的带符号 posting 之和恒为零。修改历史只允许新建冲正或调整流水，不 `UPDATE` 已记账金额。
- 用户钱包 `posted_units >= held_units >= 0`，`available_units = posted_units - held_units`；hold 的建立／释放要在 journal 内表达用户可用与冻结逻辑账户之间的转移，缓存与 hold 明细同事务更新。扣费、退款和提现申请均在 `IMMEDIATE` 事务内用条件更新或等价 CAS 防止超支。
- 保留 Router 现有整数精度：`1 USD cent = 86400 money units`。DujiaoPay 的 USD 十进制字符串必须先精确解析为美分，再乘以 86400 入账，例如 `1.00 USD = 100 × 86400 = 8640000 units`；拒绝超过两位小数或溢出的面额。按秒费率用整数及 `i128` 中间计算。任何前端展示取整都不能反向影响账本。Provider 提现只转出完整美分；不足一分的剩余单位留在原账户，不能抹掉。邮箱“转出全部”保留每一个记账单位，禁止先取整再转账。
- 充值、合同开通、按秒扣费、月租续费、服务退款、收入确认、收入解锁、提现申请和付款登记分别使用独立的、带主体作用域的幂等键。相同键加相同请求指纹返回旧结果；相同键加不同指纹返回冲突。
- 任何 Provider 收入必须引用一笔已入账的买家扣款以及可核对的 Share／Client 合同与履约证据；绝不能仅凭「服务处于 active」或「充值成功」生成 Provider 收入。
- 任何 Provider 的可提现额不得超过其已确认履约收入减去冲正、退款、争议冻结、已申请提现和已付款。用户钱包余额、未履约款、Provider 待解锁／可提现／提现中金额与平台费用必须能逐笔从 journal 重算。
- 公开 API 不返回钱包余额、合同财务明细、提现地址、支付商户密钥或真实用户身份；资金 API 一律按 Session user ID 或 Owner 权限过滤并设置 `Cache-Control: private, no-store`。

首版 journal 是 **USD 计价的资金义务子账本**，不是 DujiaoPay 收到的链上币种库存账。约定 journal 的借方为正、贷方为负；负债类账户在贷方增加，余额投影则以正数展示。`Owner 清算桥` 是每笔入金、出金的 USD 计价对手账户，不宣称 Owner 实际持有等量 USD；真实收币、换币、费用和出币须用外部流水另行对账。最低过账模板如下，所有行必须同事务写入 journal、幂等来源和对应投影：

| 事件 | 借方 | 贷方 |
| --- | --- | --- |
| 已核验的充值 | Owner 清算桥（实付） | 买家钱包可用负债（本金）＋平台维护费收入 |
| 购买冻结／解除冻结 | 买家钱包可用／冻结负债 | 买家钱包冻结／可用负债 |
| 月租当期捕获 | 买家钱包冻结负债 | 月租未履约负债 |
| 按秒服务捕获 | 买家钱包冻结负债 | Provider 待解锁负债 |
| 月租履约片段 | 月租未履约负债 | Provider 待解锁负债 |
| 七天成熟 | Provider 待解锁负债 | Provider 可提现负债 |
| 提现申请／拒绝退回 | Provider 可提现／提现冻结负债 | Provider 提现冻结／可提现负债 |
| 提现线下付款登记 | Provider 提现冻结负债 | Owner 清算桥 |
| 邮箱转账 | 发送钱包可用负债 | 接收钱包可用负债 |
| 外部充值退款冲正 | 原买家可用余额＋平台费用冲回＋Owner 损失（若有） | Owner 清算桥 |

服务退款以原收入所在的未履约、待解锁、可提现或提现冻结账户为借方，以买家钱包为贷方；先冻结争议份额，再在不超过尚未线下付出金额的范围内冲正。已经实付的部分另记 Owner 对 Provider 的追偿或损失，不允许把原提现 journal 改写成未付款。`posted_units` 是该用户钱包可用与冻结负债的合计正数投影，移动 hold 不改变它。

## 4. 数据模型与迁移

从 `schema/0053_market_platform_wallet.sql` 开始新增迁移，并在 `src/schema.rs` 登记。名称仅作为实施建议；若实施前已有新迁移，以届时下一个版本号为准。旧 migration 不改写。先以外键、`CHECK`、唯一约束和索引表达可落在数据库层的约束；业务事务再校验跨表守恒。

| 新表／对象 | 必备字段及约束 |
| --- | --- |
| `market_wallet_accounts` | `user_id, asset_code` 唯一；`posted_units, held_units, version` 非负；首版只允许 `USD`。 |
| `market_journal_transactions`、`market_journal_postings` | 全局唯一 `source_kind, source_id, action` 或等价幂等键；posting 含逻辑账户、主体、资产、带符号整数单位、创建时间；journal 提交前验证同资产净额为零。 |
| `market_wallet_holds` | 用户、合同／报价／退款来源、金额、用途、状态、到期时间、版本；同一业务来源只允许一个活动 hold。 |
| `market_payment_channels`、`market_payment_channel_revisions` | Owner 配置、排序、启用状态、网关类型、商户身份指纹、配置代次；API Secret 加密保存，Webhook Secret 可选，revision 明确记录 `signed` 或 `poll_only`。读 API 不回显密钥。 |
| `market_topup_orders`、`market_topup_events` | 用户、渠道与配置代次、商户单号、网关订单号、USD 面额、状态、过期／到账时间；商户单号全局唯一、`商户身份 + 网关订单号` 唯一、`商户身份 + 网关事件 ID` 唯一。链上回执的网络、币种、交易 ID、确认数和结算金额须有可核对快照；同一真实收款证明不能被两笔订单复用。事件保存必要审计字段和原始 body 摘要，不向普通日志复制原文。 |
| `market_delivery_slices`、`market_provider_earning_lots` | 合同、服务有效时间段、原始计费来源、扣款 journal、Provider `user_id`、收入单位、冲正单位、`fulfilled_at`、`unlock_at`；来源片段唯一。月租片段另引用期间 ID。 |
| `market_usage_posting_batches` | 按合同和有界时间窗归并已持久化的按秒 accrual；起止游标、总单位、journal ID 唯一，便于补偿重放。 |
| `market_payout_destinations`、`market_payout_requests`、`market_payout_allocations` | Provider 归属、网络与地址、地址版本／快照、申请金额、状态、Owner、外部转账流水号；一份 earning lot 不可超额分配。 |
| `market_buyer_refund_requests` | 用户、钱包 hold、金额、收款地址快照、状态、Owner、外部转账流水号；只能冻结可用余额。 |
| `market_finance_reconciliation_cases`、`market_finance_audit_events` | 异常代码、对象、处理状态、操作者和时间；不得把 Secret 或完整支付 body 写入审计 JSON。 |

逻辑账户至少有：Owner 收款待清算、用户钱包负债、用户钱包冻结、月租未履约款、Provider 待解锁应付、Provider 可提现应付、提现冻结应付、平台费用／损失及异常待核对。余额缓存是 journal 的投影，必须有可独立重算的对账器；不能把缓存作为唯一资金证据。

Provider 金融归属固定为交易发生时的 `supplier_user_id`，公开 `market_provider_id` 仅用于展示和身份发现。Provider 换邮箱、改展示名或发生公开身份合并，不能重指向历史提现权；身份冲突时停止新收入释放和提现，进入 Owner 对账。

## 5. DujiaoPay 渠道契约

### 5.1 配置与启用

Settings 的 Marketplace 分类提供独立「充值渠道」面板及专用 Owner API。每条渠道可设置展示名、API Key ID、API Secret 和 Webhook 签名密钥；保存时先用 `whoami` 验证商户 API，渠道初始关闭。固定回调地址 `https://<Router 公共域名>/v1/payment-webhooks/dujiaopay` 在建渠道之前即可复制并配置；不能要求先取得渠道 ID。实际地址由 Router 可信域名配置生成，不接收浏览器提供的目标 URL。API Base 在正式环境固定为受信任的 HTTPS 官方主机，仅测试允许 loopback。

适配器实现 `GET /v1/whoami` 商户身份验证、`POST /v1/orders` 建单及 `GET /v1/orders/{id}` 查单。API 请求使用独立 API Secret 签名。DujiaoPay 官方控制台创建 Webhook 后生成独立签名密钥，只显示一次；不能填假值或复用 API Secret。新渠道默认 `signed`，使用原始 body HMAC 验签；无密钥时只有 Owner 明确选择 `poll_only` 才能配置：无签名回调只可按已存在的随机商户单号唤醒查单，不能直接改变订单状态或入账。既有 revision 迁移后默认保持 `signed`，原带渠道 ID 的回调地址继续有效；替换既有签名渠道时不允许默默清空 Secret 或降级。具体字段、`paid_source` 枚举、USD 商户支持及回跳 URL 仍须以真实商户受控联调锁定，不能只凭参考项目 fixture 声称已验证。

启用顺序：先在商户后台设置固定回调 URL 并保存只显示一次的签名密钥 → 保存加密的 API／Webhook 配置并通过 `whoami` 冻结商户身份 → 用受控最小金额真实 USD 收款验证签名回调、建单、查单、链上回执及钱包入账 → Owner 明确启用。`whoami` 成功只代表 API 凭据有效，不代表 Webhook 或真实充值已验收。资料编辑只递增渠道版本；API 与 Webhook 密钥轮换各产生新 revision、停止新单且不得跨商户。未终结订单保留旧 revision 的交易身份及允许支付方式；已知网关订单优先用同商户当前 API 密钥查单，失败时只读回退旧密钥，以兼容新密钥吊销旧密钥或网关按密钥隔离历史订单。创建结果不明的旧订单只用原建单密钥重试同一商户单号，避免跨密钥重复建单；若原密钥已失效，须人工对账。旧 revision 仍须可解密；无法解密时停止自动入账并告警，不降级明文或信任浏览器状态。

Owner 若确需把既有签名渠道改为仅查单，须使用更换回调密钥 API 显式提交 `webhookMode: "poll_only"`；只省略 Secret 会被拒绝。恢复签名模式须提供新 Secret 和 `webhookMode: "signed"`。签名验签使用同一商户渠道的当前回调密钥，不依赖旧订单的 API revision；普通轮换可短暂接受前一个签名密钥 10 分钟，紧急轮换立即撤销。降级 `poll_only` 后，固定及旧带渠道 ID 的回调都只能唤醒认证查单。归档只停新单，不删除渠道或订单；归档也立即撤销上一回调密钥的过渡期，旧订单仍由当前签名密钥或认证查单处理。恢复后仍保持停用，并须通过 Owner 的 `verify` API 重新验证现有商户 API，或轮换为同商户的新密钥，才能再次启用。归档／恢复也清除旧回调验证状态，新的签名回调需重新证明。固定地址可接受不含订单号的商户后台测试通知，但不会将其视为支付证据或签名验证通过。

渠道启用采用试运行（canary）：启用后当前 revision 进入 `canary`，只有 Router Owner 能用它充值，普通买家看不到；当前 revision 首笔严格验真入账（生产模式下还需当前 revision 的签名回调已验证，可由商户后台的 `webhook.test` 签名事件证明）在同一事务内自动把渠道转为 `live` 并告警 Owner。轮换、整体替换、归档恢复后渠道回到 `off`，重新启用即重新试运行。迁移 81–82 后 Owner 可关闭官方充值或退回影子测试；重新开放仍检查当前 revision 的真实入账及签名证据，不沿用旧批准绕过门禁。模式变化不影响余额消费、转账、C2C 或既有订单对账，也不恢复旧 Provider 付款轨道。

### 5.2 充值状态机

`created → creating → pending → verifying → credited` 是正常路径；另有 `create_unknown`、`expired`、`cancelled`、`review_required`。`credited` 为终态，不允许后到的过期或取消回调降级。`expired/cancelled` 后真实链上到账不能丢失：严格匹配成功则入账一次，无法严格匹配则进入人工核对。`create_unknown` 表示建单请求超时且不能证明上游没有建单，必须以原 `merchant_order_id` 和相同请求体／幂等键重试，不能生成第二个应付订单。

创建顺序：

1. 鉴权、限流、校验 USD 金额上下限与渠道启用状态；用浏览器幂等键和请求指纹在本地事务中先写订单及配置 revision。金额一经创建不变。
2. 事务外签名调用网关，优先选择托管收银台；仅保存同一订单的 `order_id`、`checkout_url` 与过期时间。返回的收银台 URL 必须为允许的官方 HTTPS origin，拒绝任意跳转地址。网关调用绝不在 Router 数据库 mutex／事务内进行。
3. 若网关调用超时或更新本地订单失败，保留 `create_unknown`，由补偿任务用同一商户单号重试／查单。Webhook 可能先于建单响应到达，因此应能先按已存在的 `merchant_order_id + channel_revision` 定位本地订单，待网关 ID 补齐后再次核对。
4. 浏览器回跳只显示「付款核对中」；状态由 Router 私有查询 API 获取，绝不由 `success_url`、前端轮询次数或截图决定入账。

固定 URL 对无签名渠道只解析格式受限的 `merchant_order_id`，用本地唯一订单绑定找到原渠道 revision，并在持久化的单订单五分钟冷却下提前安排一次查单；不保存通知宣称的支付状态、金额或网关订单 ID，也不由请求线程直接查询网关或记账。签名渠道使用当前或短暂过渡的回调密钥 HMAC 校验和事件审计，固定 URL 与旧带渠道 ID 的 URL 均可使用。两种模式真正入账均依赖事务外 `GET /v1/orders/{id}` 的认证响应，并在 `IMMEDIATE` 事务内核对渠道／商户、双重订单 ID、USD 面额、`paid_source=chain`、链上回执和唯一性。网关暂不可用时保留持久化重试时间，不能把通知当作收款证明；证据冲突则进入 Owner 复核。`refund.recorded` 只作为外部记录信号，不自动扣除钱包或认定线下退款完成。

回调路由无用户 Session；固定 URL 的无签名内容始终不可信，限流、64 KiB body 上限、单订单冷却和最多 24 单／轮查单预算是其资源边界。所有未入账状态按年龄退避，并在创建后 90 天内定期查单；窗口结束后仍可被回调唤醒。超过窗口且没有回调的迟到付款不能自动发现，须以 Owner 对账处理，不能宣称零漏账。全局 IP blacklist 对两个精确回调路径豁免，但不豁免限流或签名渠道验签。不得在日志、前端错误或告警正文输出 Secret、签名头、原始失败 body 或完整支付资料。

无签名通知中的退款字段同样不能直接认定为退款，也不会生成可信退款审计；Owner 必须用商户后台与外部收款流水独立对账。

超过 90 天的旧订单收到通知后仍会开启最长六小时的持久化查单恢复窗：网关暂不可用时五分钟后重试，未付款则限频复查，窗口结束后停止。无通知且无外部对账时无法证明“绝无漏账”。

## 6. Market 扣费、履约与退款

### 6.1 报价及购买

Share 与 Client 的 quote 返回不可变报价快照：商品和 Provider `user_id`、商品修订、价格、计费模型、有效期、钱包可用额、被已有服务占用额、当前订单最小差额。新订单提交前仍复核在线／库存／授权／价格／身份和报价指纹。

钱包不足时显示「充值差额」，保留商品上下文；充值到账后重新报价，用户再明确确认，不自动复用过期报价或自动下单。报价查询不冻结余额。提交时在同一 `IMMEDIATE` 事务内冻结开通所需金额并创建待激活合同；Provisioning／Share 授权成功时捕获当期款。失败时必须先确认授权／Host 清理已完成，才能释放全部 hold；外部状态不确定时保留冻结并进入恢复或人工复核，不能退款后留下仍可使用的服务。相同报价重试不会重复建服务或扣款。免费和试用订单不创建付费 hold。

### 6.2 按秒服务

现有 Market reconcile 频率较高，不应把每次健康检查都扩展为多笔复式财务流水。保留逐段服务间隔／accrual 作为履约证据；以有界批次（目标约一分钟，具体用性能测试定上限）按合同、账期顺序汇总并过账。批次包含闭开时间窗与最后处理的 accrual 游标，重试不重复扣款。活跃服务从钱包预留约 24 小时的预算，已激活服务的预算优先于新订单；每次批量过账同时减少 posted 与相应 hold，再尝试补足滚动预算。余额不足时只记已被资金覆盖的履约时间，按现有控制链路暂停对应服务，不能产生平台负余额或隐形 Provider 信用。

当多个服务共用钱包且不足以全部补足时，先兑现现有 hold，再按到期时间、既有 `renewal_priority`、合同 ID 的稳定顺序分配；结果必须可重放、可审计，并在用户界面标出可能暂停的合同，不能让 HashMap 遍历顺序或 worker 抢锁顺序决定谁先得款。

### 6.3 固定日历月租

开通或续期只扣当前服务期款，不再强制预留下一整期。自动续期到期时以当时的钱包余额原子扣款；不足则进入现有 recovery／暂停控制链路，提前提醒但不静默借用 Provider 授信。试用转付费按实际开始时间建立第一服务期。用户选择「到期取消」则不扣下一期。

当期扣款进入「未履约款」，不立即生成 Provider 可提现额。以半开服务区间 `[period_start, period_end)` 的可用服务时间生成履约片段，按 `i128` 整数比例分配当期总单位；最终片段吸收整数余数，保证片段总额、自动退回金额与当期扣款完全相等。这里的履约指合同约定的可用服务，不要求用户必须向模型发起请求。可核实的停服／合同完整性故障不计 Provider 履约；未履约余额按现有合同规则退回用户钱包，期末不能永久挂在未履约账户。Provider 提前终止、开通失败、价格变更和争议均先冲正未解锁收入，再决定是否冻结已解锁但未付款收入。

### 6.4 退款、争议和收入逆转

服务退款回原平台钱包，不回某个 Provider 专属账户；同时冲减同一合同的未履约款或未付 Provider 应收。争议发生时，冻结相关 earning lot、暂停提现申请；确认后以新的冲正 journal 调整，不修改历史 lot 金额。若对应款项已进入提现或线下转账状态，须先确认外部转账未发生，才可从提现冻结款退款；转账结果不明时保持隔离待对账，不能同时退款和继续付款。若对应款项已线下转出，则记录 Provider 应收回款或 Owner 损失，不能制造负用户钱包，也不能用别的 Provider 余额掩盖。普通用户不能新增余额外部退款。历史已产生的外部退款义务仅保留审计与完成处置，不在用户界面重新开放申请。

## 7. Provider 收入与线下提现

每笔收入 lot 固定 `buyer_debited_at`、`fulfilled_at`、`unlock_at`、Provider `user_id`、合同和扣款来源。定时任务仅把未争议且未冲正的成熟份额从「沉淀中」转到「可提现」；重复运行、时钟回拨和服务退款并发不能重复解锁。月租首日收到的钱最早是首段服务履约完成七天后逐步解锁，不是整月扣款后七天一次性解锁。

Provider 在账户页保存网络、资产和地址；地址变更需二次确认、版本化并有 24 小时冷静期，已提交提现申请永远引用旧地址快照。提现申请从可提现 lot 按 `unlock_at, lot_id` 稳定顺序分配，原子转为冻结；重复点击返回同一申请。Owner 审核后线下转账，先把申请从 `approved` 标为 `transfer_in_progress` 并锁住退款／拒绝操作，再填写链上交易 ID、转账时间、资产、网络和实际到账名义金额；系统核对名义额与申请额及外部流水号唯一性才标记 `paid`。正常路径为 `requested → approved → transfer_in_progress → paid`；仅确认**未发生外部转账**时，才可从 `requested/approved` 拒绝并解冻，或把失败转账转为 `transfer_failed` 后重新批准／拒绝。结果不明进入 `review_required`，保留冻结，不可自动重发或解冻。每一步都记录操作者与版本；`paid` 不允许撤回或再次付款。Router 不能自动确认外部链上到账，因此「Owner 标记已付」是人工审计声明，UI 要明确这一点。

### 7.1 运营方偿付与对账

Owner 收到的是 DujiaoPay 商户实际入金资产，Router 给出的却是 USD 计价钱包负债；两者不能因一笔网关回调就被视为同一资产。必须每日对照网关已付款订单、收款账户流水、用户钱包负债、月租未履约款、Provider 未付款应付、用户退款冻结和 Owner 已转出凭证。网关费用、资产转换损益和转账网络费独立入账，不改用户或 Provider 名义金额。对账差额、缺少外部付款凭证、已付标记但未知转账流水、已收款但未入账、负值或跨主体引用均创建 Owner 待处理 case 并暂停受影响渠道或提现。

## 8. API 与页面合同

建议 API（实施前以现有路由和类型命名做一次冲突审查）：

| 范围 | API | 关键约束 |
| --- | --- | --- |
| 用户钱包 | `GET /v1/market-wallet`；`GET /v1/market-wallet/transactions` | Session 归属，游标分页，私有禁缓存。 |
| 充值 | `GET /v1/market-wallet/channels`；`POST /v1/market-wallet/topups`；`GET /v1/market-wallet/topups/:id` | 创建使用 `Idempotency-Key`；只返回必要的安全收银台 URL 和状态。 |
| Webhook | `POST /v1/payment-webhooks/dujiaopay`；旧 `/:channel_id` | 固定 URL 无签名渠道只唤醒查单；旧 URL 和签名渠道保持原始 body 验签，入账始终以认证查单为准。 |
| 邮箱转账 | `/v1/market-wallet/transfer-capacity`、`/transfer-quotes`、`/transfers` | 精确邮箱、正常登录、金额快照、不可变会话授权、原子幂等记账。原余额退款 POST 始终返回 `410 WALLET_CASH_REFUNDS_RETIRED`。 |
| Provider 收入 | `GET /v1/market-provider-finance/me`；`GET /v1/market-provider-finance/earnings` | 待解锁、可提现、提现中与已转入分别展示；仅明确完成 §17 转入后，才增加用户钱包。 |
| Provider 提现 | `PUT /v1/market-provider-finance/destination`；`POST /v1/market-provider-finance/withdrawals`；`GET /v1/market-provider-finance/withdrawals` | 收款资料版本化，提交幂等。 |
| Owner 渠道 | `/v1/admin/market-payment-channels` 下创建、资料编辑、现有 API 复验、API／Webhook 密钥轮换、启停、归档／恢复接口 | Owner-only；修改使用 `expectedVersion` 乐观锁，读响应不回显 Secret；归档后旧订单仍可对账。 |
| Owner 财务 | `/v1/admin/market-finance` 下模式、暂停、充值异常、提现、服务结算调整、对账 case 查询与处置接口 | `PUT /pause` 独立控制新钱包订单和新提现；收益转入另由 `wallet-policy` 暂停；不提供余额现金退款队列。所有操作有操作者、理由、版本 CAS 和审计事件。 |

用户界面只有四个购买重点：商品与周期价格、全站可用余额、需充值差额、主操作「确认租用／充值差额」。不显示 Provider UID、尾差、账单声明或多个分割区。充值结束返回原商品卡并刷新报价；未成功就保持「等待到账／人工核对」，不显示假成功。账户新增全站钱包和充值流水；Provider 收入／提现独立面板；Settings 的 Marketplace 分类增加 Owner 充值渠道与财务状态面板。原 Provider 页中预存／信用汇总与按 Provider 充值入口删除或替换，Provider 排名算法及公开质量数据不受钱包改造影响。

## 9. 安全、异常和停机策略

- DujiaoPay API/Webhook 密钥使用独立于 Binance 的主密钥和 AEAD 加密，AAD 绑定渠道 ID、商户身份和 revision；密钥文件／环境 Secret 与数据库分开备份。错 key 或 key version 必须 fail closed，不回退明文。参考 `src/binance_settlement/crypto.rs` 的封装思想，但新支付模块使用独立密钥域。
- 只有 Owner 可改渠道、审批出款或处理人工入账；「人工确认已付款」必须写明外部证据、金额、来源和理由，不能仅凭签名 `order.paid` 中的人工 `paid_source` 自动记账。审计可以记录摘要／稳定错误码，不记录签名头、API Secret 和原始失败 body。
- 财务模式有 `disabled / shadow / enabled` 切换门禁及单渠道开关。`shadow` 仅允许 Owner 测试充值；`enabled` 仅在 Owner API 通过真实入账和切换门禁后开放，批准后不可退回旧支付轨道。生产异常使用独立的「暂停新钱包订单／新提现」开关；关闭渠道可停止新充值。暂停不阻止既有合同履行、已发起出款的结果登记、服务退款回余额、Webhook 或对账，也不抹掉 pending 充值订单；已经付的钱仍须查单和核对。配置页明确区分 API 验证、签名回调验证及当前 revision 的真实入账，不能把空订单号测试投递误记为通过。
- 支付网关或 Turso 不可达时停止新建单／扣费的相应写入；签名 Webhook 事件和无签名回调唤醒的查单时间表持久化，网关恢复后重试。数据库事务内不发外部 HTTP。Router 当前 Turso 模式仅支持一个可写实例，本计划不引入多主写入或离线写。
- 设定金额上下限、用户及 IP 建单速率、单用户 pending 订单上限、Webhook body 上限、外部 HTTP 超时与退避、健康告警和补偿任务预算。无渠道可用时明确提示，不能退回旧商家直付链接。
- 对账异常、Secret 解密失败、网关身份变化、连续查单失败、零和不变量破坏、重复外部转账参考号等需要可观测的 Owner 告警。资金不变量失败时冻结受影响资金路径，而不是尝试用调整 SQL 自动修复。
- 投产前冻结每个渠道经真实商户验证的最小／最大充值额、同时待付订单数、建单节流和提现最低额；不得把网关不支持的低额订单开放给用户，也不得以默默提高付款额的方式满足渠道下限。地址冷静期和七天收入沉淀是独立计时器，不能互相替代。

## 10. 实施分期与每期完成条件

各期可拆成独立 PR，但新旧财务写路径不得同时对同一笔业务生效；前几期功能保持内部关闭，最终统一切换。预计完整范围为 8–12 工程周，真实商户联调、异常对账和性能结果可能延长时间。

主要代码落点建议如下；先抽出资金原语和网关适配，不继续扩大已有大型 `market_billing.rs`：

| 工作包 | 新增／修改位置 |
| --- | --- |
| 数据与装配 | `schema/0053_*.sql` 起、`src/schema.rs`、`src/server_state.rs`、`src/api.rs`，新增 `src/market_wallet/`、`src/market_payments/`、`src/market_payouts/`。 |
| 购买与履约 | `src/market_billing.rs`、`src/market_recurring.rs`、`src/share_market.rs`、`src/client_market_trade.rs`；只通过共享资金原语记账。 |
| Provider 与旧入口 | `src/market_access.rs`、`src/market_providers.rs`、`src/binance_settlement/` 及其路由；付费主路径退役后旧模块只保留必需的历史读取或明确 `410`。 |
| Owner 配置 | `src/admin/settings.rs` 的 Marketplace 入口、专用渠道和财务 API、加密密钥配置及告警接线。 |
| 前端 | `frontend/lib/api.ts`、`frontend/lib/types.ts`、`frontend/lib/i18n.ts`、Settings 渠道面板、Share／Client 租用弹窗、账户账务页和 Provider 页面；更新对应组件及契约测试。 |
| 文档与审计 | `docs/provider-ranking.md`、新运行手册、现有 `scripts/audit/` 的 Market／Settings 合同、网关 mock fixture；不让旧词条伪装成仍可用能力。 |

1. **契约冻结与测试基座**：冻结金额精度、订单／收入／提现状态机、DujiaoPay 签名和查单 fixture；完成钱包、Provider 身份和商品原有行为基线测试。明确实际商户是否支持 USD `fiat_currency` 和 `paid_source` 可查。未证明则首版渠道不得启用；不要静默转用 CNY 汇率。
2. **新账本与迁移**：新增新表、journal 原语、钱包 hold、缓存重算器、并发及幂等测试；添加 `src/schema.rs` migration，不能改历史 schema 校验和。通过零和、非负、重复重放、崩溃恢复及本地／Turso 测试后进入下一期。
3. **DujiaoPay 入金**：新增独立网关适配和渠道配置／加密存储、签名建单、回调、查单、补偿、Owner 配置面板。用 mock 网关覆盖全部失败分支，再以受控最小金额实测；只有实测通过才可以开放给真实用户。
4. **Share／Client 消费接线**：报价和提交改读全站钱包，开通 hold、失败释放；将按秒 accrual 批量过账；将固定月租当期扣款、续费及提前退回接到未履约款。删除付费购买对 Provider 收款资料、专属预存和授信的依赖，同时保留服务控制与试用逻辑。
5. **收入与出款**：从履约证据生成 earning lot、七天解锁、争议冻结／冲正、Provider 收款地址与提现流程、邮箱转账、Owner 付款登记和每日对账告警。
6. **界面和旧入口退役**：简化购买弹窗和账户页，Provider 页改全站钱包口径，移除旧 Binance 专属充值入口；旧资金写 API 明确退役，不能被遗漏的前端调用重新打开。更新 API 合同／前端类型、i18n、`docs/provider-ranking.md` 与运行手册。
7. **发布验收**：先 disabled 部署 schema 和 API，shadow 完成受控网关联调与内部对账，再对少量新账户 enabled。观察至少一次正常充值、迟到充值、重复 Webhook、未付超时、月租退款、按秒资金耗尽及完整的七天提现解锁。出现金额不变量异常立即关闭新建单与新提现，保留 Webhook 和已收款对账能力，不能简单丢弃回调。

发布前应备份新账本数据库与独立密钥，并演练从备份重算 journal 投影。**第一次真实充值后不能回滚到不认识平台钱包的旧二进制**：旧版不会扣新钱包、处理新 Webhook 或守住 Provider 提现边界。故障处置是关闭新订单和提现、继续接收／持久化回调并向前修复；只有在没有任何真实新账本资金或合同之前，才允许完整回退到旧版本。此限制与“不做旧数据迁移”是两个不同问题。

**无旧数据迁移的切换门禁**：最终打开新付费写路径前，自动出具旧域未清清单，至少覆盖进行中的按秒／月租合同及续期、开通或释放中的授权、旧预存余额与 hold、授信欠款、未结账单、退款义务、待确认 Binance 充值和未完结争议。清单非零时不得把这些合同指向新钱包、直接删除旧表或关闭其必要的控制／退款处理；必须先在旧路径完成服务终止和资金／义务清结，再切换，或在一个没有旧付费义务的全新实例启用。旧的已发布付费商品先从可购买目录隐藏，Provider 按新规则重新发布后才重新开放，不能自动把旧报价认作新钱包报价。这个门禁不要求迁移历史数据，但明确禁止遗失仍在履行的债务和服务。

## 11. 验收测试矩阵

| 类别 | 必测结果 |
| --- | --- |
| 网关协议 | 正确／错误 HMAC、时间窗、原始 body 字节差异、无签名通知不入账、不同渠道和旧 revision、错误商户、错误 USD 面额、未知 `paid_source`、官方查单超时与非 2xx。 |
| 充值竞态 | 重复／乱序／迟到事件、超过七天迟到付款、单订单通知冷却、回调早于建单响应、创建超时重试、相同和冲突幂等键、取消后到账、查单暂不可用、两个 Webhook 并发都只入账一次。 |
| 钱包并发 | 多个 Provider 同时开通、老服务预算与新单竞争、扣款与邮箱转账竞争、Turso 不可用、账本重算与缓存一致、零和与非负约束。 |
| Share／Client | 试用不扣费、开通成功一次捕获、授权／Provisioning 失败完全释放、报价过期或商品变价重新确认、健康停服不生成虚假履约。 |
| 固定月租 | 长短月、闰年、到期取消、余额不足 recovery、自动续期优先级、提前终止退未履约款、尾数守恒、同一期间不重复扣款或确认收入。 |
| 收入／提现 | 七天前不可申请、恰好七天边界、月租按履约逐份解锁、争议／退款与解锁并发、提现地址变更、重复申请／审批／已付、重复链上流水号、已付后冲正。 |
| 邮箱转账与维护费 | 本金／费／实付守恒、费率变更不影响旧单、未付取消不生成费用收入；精确转出全部、未验证及封禁用户拒绝、5 次错码锁定、过期／暂停后的成功重试、并发消费、双边对账、通知失败事务回滚；`refund.recorded` 不自动改账。 |
| 安全与产品 | 非 Owner 无财务管理权、Provider 不能看别人的收入、公开 API 不泄露资金、Secret 不在日志／错误／Settings 读响应中、渠道多开隔离、充值回来必重新报价、旧付费 API fail closed。 |

执行门禁至少包含 `cargo fmt --check`、`cargo test`、`cargo clippy --all-targets`、`cd frontend && npm run typecheck && npm run build`，以及现有 `audit:market-billing-contract`、`audit:settings-contract`、`audit:settings-i18n` 与新增资金契约／网关 fixture 测试。真实渠道验收需记录脱敏收据和网关查单事实，不把真实密钥或原始支付 body 加入仓库。

## 12. 非目标与后续扩展

本期不处理旧余额迁移、合规评估、DujiaoPay 出款、Provider 自动提现、多资产钱包、自动 FX 出款、额外向买家收取消费佣金或买家从多个资金源拆单支付。Provider 侧服务费已在 §16 纳入范围。以上能力均有明确扩展点，但不能为了预留它们削弱首版同资产零和、来源核验或七天沉淀约束。完成定义是资金可以逐笔对平且所有失败路径可恢复；「能跳到收银台并看到成功页」不构成完成。

## 13. Owner 影子验收与切换清单

1. 先备份 Router 数据库及支付密钥，部署迁移但保持 `disabled`。确认 `/v1/admin/market-finance/readiness` 的 `codeIntegrated`、旧域 blocker、严重对账 case 与渠道 blocker；不可用手改数据库模式替代 Owner API。首次启用后切换批准永久保留，不能再切回 `shadow`／`disabled`；应使用独立的暂停开关处置事故。
2. 在 DujiaoPay 官方商户后台配置 Router 固定 Webhook URL，保存只显示一次的 Webhook 签名密钥。Router 渠道 API 验证、Webhook 验签和真实入账是三个独立证据；`whoami` 通过不等于后两者通过。商户必须实际支持以 USD 两位小数建单和可认证的支付来源。
3. 切到 `shadow`，仅由 Owner 以受控最小 USD 金额完成一次真实支付，保留脱敏订单号、官方查单状态、签名回调时间、链上回执和 journal 对账结果。另验证重复／迟到 Webhook、查单短暂失败和回跳不会重复入账。不能把 fixture、测试通知或浏览器成功页计作真实收款。
4. 在旧路径清结并撤下所有付费旧商品和活动报价，核对旧合同、余额、hold、欠款、退款、争议、待确认充值均为零。保持 `shadow` 且 `readiness.canEnable` 为真时，Owner 才可通过 API 切到 `enabled`；不能从 `disabled` 跳过影子验收。之后 Provider 按钱包规则逐项重新发布付费 Share seat 与 Client Host。
5. 小范围验收充值→报价→冻结→开通→履约→争议／退款、资金不足暂停、七天后提现申请→Owner 线下转账登记。每一步对比钱包、未履约、Provider 待解锁／可提现／提现中与 journal 零和。发现严重不变量或网关身份异常，使用 Owner 暂停开关立即停新钱包单与新提现，必要时关闭渠道停止新充值；继续收取并核对已发生支付的回调，已有合同照常履行。已有真实入账时只能向前修复，不能回滚旧二进制。

## 14. 2026-10 钱包增强（迁移 0069–0074）

本节记录在影子验收前补齐的正确性与运营能力。所有迁移只追加列、表、触发器和回填，不重建已有表；新增语义用"现有状态 + 原因列"表达。

### 14.1 充值状态机（0069）

- 停止付款与发起取消不再清空 `checkout_url`。站内是否展示付款入口由 `buyer_abandoned_at`、新列 `cancel_requested_at` 与未结核对单决定；"pending 且无收银台链接（或直付地址）"重新只表示建单结果不明。迁移把此前因此误写成 `create_unknown` 的已绑定订单改回 `pending`，取消和 30 分钟自动关闭对已停止订单恢复有效。
- 首次建单请求体冻结在 `create_request_body`，重试与幂等重放逐字节相同，不受 `tunnel_domain` 变化影响；新请求附带不含邮箱的 `metadata`。
- DujiaoPay 错误按官方 `error.code` 分类（`DUJIAOPAY_*` 码，含 `request_id`）。限流与无容量退避重试；`auth.request_unauthorized` 让渠道立即 `off`、开 case 并告警；同一冻结请求两次被校验拒绝且订单列表在建单窗口内查无此商户单号时，订单以 `cancelled` + `local_close_reason = never_created` 结案并释放待付额度；幂等冲突时按商户单号在订单列表中找回并绑定。
- 已停止订单或已关闭渠道上的未知建单，若本次重放才首次绑定网关订单且其仍为 `pending`，立即执行一次网关取消，不留下买家从未见过的可付订单。
- Webhook 改为验签、落库、绑定、排队后立即返回 2xx，查单由对账循环异步完成（`Notify` 唤醒）。认证查单完成后回写此前 `pending` 的事件为 `processed_by = reconcile`，不再永久阻断恢复和付款。未知订单与测试事件一律 200；DujiaoPay 回调限流放宽到每 IP 每分钟 600 次。
- `new_topups_paused` 独立暂停新充值，影子模式也可用。

### 14.2 入账二次校验与站内直付（0069、0070）

- 订单保存建单、`order.method_selected` 和查单返回的 `gateway_chain/gateway_token_id/pay_address/payable_amount/fx_rate/gateway_expires_at`。
- 入账前除既有身份与回执校验外还要求：`paid_source = chain`；`token_id` 属于该订单冻结的允许方式（直付订单为固定 token）且与链一致；确认数不低于官方各链最低确认数（`src/market_payments/chains.rs`）；`settled_amount` 不少于锁定的 `payable_amount`（仅 USDT/USDC/USDT0 等美元稳定币上，恰等于法币面额时视为网关以法币口径报告；TRX/ETH/BNB 不适用）。不在内置链表中的 `token_id` 无法校验链与确认数，一律进入 `paid_method_not_allowed` 核对。失败分别进入 `paid_method_not_allowed`、`paid_confirmations_low`、`paid_amount_short`、`paid_source_manual` 核对单。`settled_amount` 的确切口径须以真实商户 fixture 锁定。
- 渠道 `order_mode = direct` 时买家选择 token，建单固定链与币。报价与 token 绑定，所以表单总会预选一个：买家上次选的（`localStorage` 键 `walletTopupMethod`，只存公开的 token id），否则按 `defaultPaymentTokenId` 先 USDT 后 USDC、非以太坊主网优先；否则在买家选择前没有报价，维护费提示和支付按钮都出不来。充值方式（`walletTopupKind`）和金额（`walletTopupAmount`，改过才存）也记在浏览器里；没有记录时金额默认 $1，欠费跳转带来的金额优先。`GET /v1/market-wallet/topups/:id/payment-instructions` 每单每 5 秒最多一次认证查单，只在可付时返回地址与精确金额，站内展示二维码、倒计时与确认进度。
- 自迁移 0152 起站内直付是 DujiaoPay 的默认模式。DujiaoPay 托管收银台返回 `X-Frame-Options: DENY`，无法嵌入弹窗，只能开新标签页；直付则在钱包页弹窗内完成。
  - 新建渠道：所填付款方式非空且都在内置链表（`token_rail`）中时，设置行写成 `direct`，否则保持 `cashier`。
  - 0152 把未归档、仍为 `cashier`、付款方式非空的 DujiaoPay 渠道改为 `direct`，并把设置 `version` 加 1，旧模式下的报价随之失效。已建的订单保留建单时的模式。Owner 仍可在渠道设置里切回托管收银台。
  - 前端：充值表单对直付渠道不再预开新标签页，建单后直接弹出 `DirectTopupCashierDialog`（`frontend/components/market/direct-topup-cashier.tsx`）。弹窗和 `/wallet-checkout` 页面共用同一套轮询逻辑（`useDirectCheckout`）。
  - 两处都有“取消支付”：确认后调用 `POST /v1/market-wallet/topups/:id/close`。网关仍可取消时走网关取消，否则落为本地停止标记 `buyer_abandoned_at`。已经发出的付款确认后照常入账。只在 `buyerView.canClose` 为真且订单未结束、未停止时显示。
  - 关闭弹窗不会取消订单。刷新恢复与 Binance 收银台共用一个键，见 §18.5。

### 14.3 渠道试运行、设置与主密钥（0070）

- `rollout_state`（off/canary/live）见 §5.1；`enabled` 由触发器保持为兼容投影。readiness 的 `channel_no_current_live_topup` 改为 `channel_none_live`。
- `market_payment_channel_settings` 保存托管/直付模式、允许方式、单渠道金额上下限和手续费模型；修改不产生新凭据 revision、不重新试运行。允许方式以渠道设置为唯一来源：整体替换产生的新 revision 复制当前设置，请求里的 `allowedMethods` 只在新建渠道时作为初值。手续费只用于 Owner 总览的成本估算。整体替换不再允许把签名渠道降为仅查单。
- 主密钥支持版本环 `TOKENSWITCH_ROUTER_MARKET_PAYMENT_MASTER_KEYS="2:<key>,1:<key>"`；`POST /v1/admin/market-payment-channels/rewrap` 用最新版本重新加密所有 revision。库中已有支付凭据而主密钥缺失时进程拒绝启动，不再静默生成新密钥；启动自检把无法解密的渠道置 `off` 并告警。
- 每日（近 7 天）与每周（全量）以 `GET /v1/orders?status=paid` 扫描各商户，已付未入账的本地单立即排队查单，Router 形状却无本地单的已付订单开 `gateway_orphan_paid_order` 并告警（`market_gateway_sweeps` 可断点续扫）。若已付网关单对应的本地单已按 `never_created` 结案，扫描绑定网关单号、清除结案原因，按迟到付款正常入账，并开 `topup_never_created_contradicted` 告警。扫描在独立任务中运行，不阻塞充值对账与 Webhook 唤醒。订单列表缺少 `total` 或含无法解析的条目时，不能作为"查无此单"的证明。

### 14.4 通知与告警（0071）

- 买家/Provider 通知写入 `market_notification_outbox`，与资金变动同事务；投递渠道为邮件与已绑定的 Telegram（Bark 未接入，见 §14.8），同时作为站内通知列表。安全与服务状态类不可关闭，其余可按类型关闭。
- Owner 告警复用 `operator_alert_signal_outbox`，覆盖严重对账、审计不一致、密钥无法解密、渠道认证失败、连续 5 次查单失败、待核对超 24 小时、身份冲突、孤儿已付单、外部退款、渠道转正，以及新提现/退款/争议。

### 14.5 收入冻结与分域冻结（0072）

- `market_provider_earning_holds` 记录每个冻结的原因（dispute、cleanup_uncertain、service_missing、manual、legacy_unknown）；`disputed` 成为"存在未释放冻结"的派生投影。冻结可叠加，只有全部原因释放后收入才可提现。清理不确定、服务缺失的 case 结案会释放其冻结；迁移把原因不明的历史冻结记为 `legacy_unknown` 并按 Provider 开 `earning_hold_legacy`，由 Owner 显式释放。
- 严重 case 只冻结其范围：`journal_unsealed` 全局；钱包投影/入账证据冻结该用户；Provider 负债冻结该 Provider；期间未履约冻结该合同；外部付款证据冻结全部提现与退款。受冻结的合同被暂停服务而不是继续免费运行，解除后自动恢复。

### 14.6 Owner 资金操作与角色（0073）

- Owner 定义为 `TOKENSWITCH_ROUTER_OWNER_EMAIL`（未配置时为隧道域名默认管理员）。财务模式、暂停、渠道凭据与试运行、渠道设置、主密钥重加密、手动认领入账、外部退款冲正、收入冻结的放置与释放、严重 case 结案、提现与退款的标记已付只允许 Owner；其他管理员可查看、审批、处置非严重 case 和 50 美元以内的争议退款。
- `manual-credit`：网关报告已付但来源为商户认领/人工时，Owner 登记转账哈希后入账；回执进入同一唯一索引，journal 动作为 `credit_manual`，不计入渠道转正或切换验收证据。
- `reverse`：商户在 DujiaoPay 登记退款后，按金额从买家可用余额冲正，不足部分记 `owner_loss`。两者都先 dry-run 预览；手动入账每单至多一次，外部冲正允许凭不同外部证据分多次执行，累计不超过原实付；冲正提交必须带回预览的 `expectedShortfallMinor`，余额在预览后变化则返回 409，且只作用于未结的 `external_refund_recorded` case。

### 14.7 提现、退款与合同生命周期（0074）

- 标记已付必须由 Owner 手填转账时间、实际到账额与可选网络费，与申请额不一致须填差异原因；审批人与打款人相同会写入审计。单笔提现上限 5,000 美元，同时最多 3 笔未结。Provider/买家可撤回尚未审批的提现/退款。
- 修改提现地址需邮件一次性验证码（15 分钟、5 次尝试），完成后通知；24 小时冷静期保留。
- 普通余额退款申请已退役；历史外部退款义务保留审计处置。新钱包转账仅允许使用“可用余额 − 已到期未预留服务义务”，详见 §15。
- 暂停合同在第 5 天提醒、默认第 7 天（`TOKENSWITCH_ROUTER_MARKET_SUSPENDED_TERMINATE_DAYS`）进入清理终止；因分域冻结暂停的（`suspension_cause = finance_hold`）不计时，冻结解除后从解除时刻重新计时；迁移时已暂停的合同从迁移时刻开始计时，保证都能收到提醒。暂停中的合同可以关闭自动续费。每小时提醒 72/24 小时内余额不足的自动续费和不足一天的按秒预算。
- 收入解锁改为单事务逐笔 savepoint，单批 200 笔。解锁失败的批次加 `manual` 冻结并开 `earning_unlock_failed` case、告警 Owner，不再停在队首阻塞其余收入；case 结案或手动释放后重新参与解锁。

### 14.8 已知未实现

- 争议退款超过 Provider 可退收入时的 Provider 追偿单与 `owner_loss` 垫付；目前上限仍为可退收入。
- 冻结 `expires_at` 清理（当前没有调用方设置过期时间）。
- 钱包通知的 Bark 投递。
- 收入批次按自然日合并（规模触发条件：按秒合同超过约 200 个）。
- 真实商户验收（§13）仍未进行；§13 第 3 步应同时覆盖：`webhook.test` 证明回调、canary 首单自动转正、直付二维码支付、少付/多付经商户认领后的 `manual-credit`、后台登记退款后的 `reverse`、每日扫描发现人为制造的孤儿已付单，以及 `rewrap` 后旧密钥下线。

## 15. 消费余额政策、充值维护费与邮箱转账（0075）

### 15.1 账户导航与职责

账户按“安全（API Key／通知）→ 用量 → 资金 → 市场交易”组织：

- 资金：平台余额 `/account/wallet/`（充值、转账、C2C、固定高度滚动的充值记录／钱包流水）。
- 市场交易：Share 交易、Client 交易、Provider 设置 `/account/provider-settings/`。供应商收入整合在 Provider 设置的 `#income` 区域，其后为真实业务联系资料和服务准入／申请收件箱；不再配置对买家的授信或预存。
- 收入不新增独立导航。无财务记录显示空状态；暂停或退役 Provider 仍可查询自己的历史收入。成熟净收益由后台自动计入平台余额，身份冲突和用户封禁会阻止相关资金写入。
- 独立收入旧页及其旧链接分支已删除，不做兼容。其余 `payments/market-readiness/market-access` 页面仍重定向 Provider 设置，`billing` 统一到钱包。disabled／shadow 不能复活旧直付或授信界面。
- Owner 的 DujiaoPay 商户配置仍在 Settings；外部提现及提现地址已退役，供需沟通的联系方式与 C2C 描述各有用途，不等于平台出款账户。

### 15.2 报价与维护费

1. 用户输入实际到账的 USD 余额，本金范围固定为 5–1,000 美元（`MIN_TOPUP_MINOR=500`、`MAX_TOPUP_MINOR=100000`），维护费另加、不占用此范围。Owner 保存渠道设置时，上下限必须覆盖这一固定范围（下限只能在 1–5 美元之间或留空，上限只能为 1,000 美元或留空），否则拒绝保存；历史上更窄的渠道仍按与固定范围的交集展示和校验。建单前的越界金额也返回带 `minCreditMinor/maxCreditMinor` 的 `MARKET_TOPUP_AMOUNT_OUT_OF_RANGE`；`GET /v1/market-wallet/channels` 返回权威的 `minCreditMinor/maxCreditMinor`、动态费率、政策版本及渠道版本，输入提示、快捷金额与校验全部使用此本金范围。无有效交集时两端为 null，页面禁止报价／支付并提示切换渠道。调用 `POST /v1/market-wallet/topup-quotes` 不向网关建单，不占待付款名额，报价 5 分钟有效。
2. 使用 Owner 当前配置的费率和 `i128` 中间整数计算：`fee_minor = (credit_minor * fee_bps + 5000) / 10000`，半入到美分；`pay_minor = credit_minor + fee_minor`。费率不是固定 5%，调整费率不缩小或扩大本金范围。例如充值 $1,000，费率为 5% 时维护费 $50、实付 $1,050；费率为 7.25% 时维护费 $72.50、实付 $1,072.50。设置页的渠道上下限明确为“到账余额（不含维护费）”；保留的 `minTopupMinor/maxTopupMinor` 字段也使用本金语义，不能再用它们限制含维护费的实付总额。
3. 页面在支付按钮之前展示到账余额、费率与维护费、实付总额；按钮直接展示实付。提示消费余额不支持提现退款，维护费只在充值收取，转账及消费不再收费。CNY 是实时汇率下的近似展示，USD 为账本权威金额。
4. 建单必须提交本用户的 `quoteId`。订单冻结本金、费率、费用、实付、政策版本、渠道凭据 revision、渠道设置版本和网关成本估算。过期／政策或渠道变更的新建单返回 `MARKET_TOPUP_QUOTE_CHANGED`，展示更新后的总额并由用户再次确认。页面可见时有界刷新渠道范围，切回页面／报价不匹配／服务端拒绝超限时重新获取；配置版本变化立即废弃旧报价，不自动修改输入或按新价格提交。范围错误返回本金限制、当前费率和政策版本，不创建订单／占用待付款名额。
5. 相同幂等键或同一报价重试始终定位原订单；已存在订单以原金额／原请求体恢复，不根据今天的费率重新建单。不同标签页只有财务指纹一致的可付单才能复用。
6. 网关支付金额及现有 `amount_minor` 字段是实付；`credit_amount_minor` 才是余额本金。自动或人工验真入账均将本金计入钱包、费用计入 `platform_fee_revenue`，收到钱之前不能提前确认维护费收入。未付款取消、30 分钟核实、安全继续支付与新标签页跳转保持有效。
7. Owner 在“设置 → 钱包与支付 → 基本设置”设置费率和转账限额，使用版本 CAS；修改写不可变审计并发出 Owner 信号。非 Owner 管理员只能读。网关成本使用建单时快照，不能用今天的费率重算历史成本。

### 15.2.1 买家充值固定规则（R6–R8）

- **同一时间只保留一笔可支付订单。** 新建充值时，若已有同渠道、同到账金额、同币种且价格版本一致的可支付订单，直接返回该订单并附 `reused: true`（幂等重放仍为 `false`）。否则先检查待付款与已停止限额，再给本人其他仍显示付款入口的订单（`created/creating/create_unknown/pending`，未停止、未请求取消）打上与「停止付款」相同的标记，审计动作为 `topup_superseded_by_new_order`。被替代的订单继续认证查单，迟到付款照常入账。限额先于替代检查，因此替代不会让本次建单失败；与旧规则（最多 3 笔并行可付）相比，买家在已停止限额触发前至少同样能新建订单。
- **单一「不付了」动作。** `POST /v1/market-wallet/topups/:id/close` 由服务端决定：`pending` 且认证查单确认网关可取消时走原网关取消流程（网络请求在数据库锁外）；不可取消、查单失败或网关未确认取消时，落为本地停止标记。已停止或已终态的订单幂等返回当前视图。原 `cancel/abandon/stop` 接口保留兼容。
- **自动查单。** `POST /topups/:id/recheck` 可由页面在买家返回或重新聚焦时自动调用：终态订单返回 `{queued:false, order}` 而不是 409，未终态订单受每单 300 秒提示冷却约束，冷却内同样返回 `queued:false`。
- **买家视图。** 每个买家充值 DTO（列表、详情、建单、关闭、查单）附 `buyerView {state, canPay, canClose, payUntil}`，只由已持久化数据推导，不做实时查单：`credited`；`expired/cancelled` → `closed`；已停止、建单中、`verifying/review_required`、网关最近观测为确认中/已付/已终结、付款入口被隐藏或已过自动核实时间 → `confirming`；其余可付 `pending` → `awaiting_payment`（`canPay=canClose=true`，`payUntil` 为自动核实时间）。建单中的订单 `canClose=true`。收银台页仍使用 `gateway-status`/`payment-instructions` 做实时判断。

### 15.3 邮箱转账

- 仅限本 Router、有效且真实完成邮箱登录验证的用户，精确匹配规范化邮箱；不猜测相似邮箱、不代注册、不暂存未知收款人资金、不能转自己。
- `users.email_verified_at` 表示正常邮箱登录已经证明归属；有效真实登录会话可按迁移 81 修复旧标记，不要求为资金操作再次登录。自动创建用户或 API Key 不能替代登录证明。
- 默认单笔／UTC 自然日各 5,000 美元，Owner 可配置，暂停开关独立。转账不收费，不制造 Provider 收入，不绕过履约与七天沉淀。
- 可转额 = 可用余额扣除已到期、尚未预留的服务义务，再受单笔／日上限约束。钱包 hold 已从可用额中剔除，不重复扣减，也不一次冻结所有未来续费。
- 报价冻结收发用户 ID、双方邮箱及精确 `amount_units`，15 分钟有效。“转出全部”冻结当前所有可转单位；之后新充值不自动追加到已确认转账。
- 显示收款邮箱、脱敏账户提示与金额后确认，无二次邮箱交易验证码。每次请求需要原登录设备签名，首次转给某人或 500 美元及以上转账另需登录密码确认，确认后即时到账、不可撤回。授权绑定原报价、收款人和精确金额。邮件服务不可用不阻止转账。
- 每小时最多 30 次收款人报价尝试，失败查询也持久计数，按用户和来源 IP 限制，避免账户枚举。
- 提交时在一个 IMMEDIATE 事务中复核身份、冻结范围、额度与可用额，原子写入复式 journal、双边钱包、不可变转账记录、会话授权证据和两条强制通知 outbox；任一步失败全部回滚。
- 成功重试先返回原结果，即使原报价已过期或转账后来暂停。邮箱投递与页面刷新不参与资金事务，失败不得重复扣款。用户可在双方流水及通知查看金额和对方邮箱。
- API 只读写 Session 所属转账，不开放站外提现或 Owner 代用户无验证转账。

### 15.4 外部退款／拒付与审计

“不支持余额退款”不会使已收到的外部退款／拒付事实消失。保留 Owner 先核对商户证据、dry-run 再冲正的路径。每次外部退款按原实付中本金／费用比例拆分，使用累计舍入差额，最终全额退款恰好冲回全部原费用；累计外部退款不得超过原实付，同一外部证据不得重复处理。扣除原买家尚可用的本金，不足记 Owner 损失；不能追扣已收转账的其他用户，不能改写原 journal 或生成负余额。

新对账视图同时核实本金＋费用＝实付、封口 journal 的完整 posting 和 receipt。真实渠道准入检查复用正确的本金／费用口径；人工认领仍不计作链上验收。邮箱转账独立核对不可变记录、报价、新会话授权（或旧只读挑战证据）、双边两笔钱包 posting；证据异常冻结发送和接收用户，孤儿转账 journal 全局冻结。Owner 不能只点“结案”绕过仍然失败的不变量。

0075 重建 posting 账户类型约束时保留历史 ID、金额和封口，并重建依赖视图与不可变触发器；升级测试必须验证旧 sealed journal、Owner 操作与外键。该结构升级不是将旧 Provider 余额迁入新钱包。

### 15.5 验收边界

本地测试覆盖整数费用舍入、报价归属／配置过期、链上及人工入账拆分、分次冲正、精确单位转账、错码锁定、收款溢出、outbox 失败回滚、成功幂等、双边冻结、导航重定向和模拟新标签页支付。前端使用 DOM／交互与 320／375／414／768 px 尺寸检查，不进行 UI 截图，不发起真实支付或转账。

2026-10-22 本地验收：369 项市场回归、148 项最终针对性回归均通过（两组存在重叠，不合计为独立测试数）；前端金额／导航／财务动作等 26 项单测、Share／Client Market 回归、类型检查和三项设置／账务契约审计通过。扩展浏览器回归同时覆盖 Owner 费率精度、版本冲突后重新加载、修改清除旧成功提示及非 Owner 只读。`cargo check`、`cargo clippy --all-targets` 完成；仓库已有告警仍保留，新增政策／报价／转账模块无 Clippy 告警。前端 webpack 构建通过，但因本机无法访问 Google Fonts，验收使用临时本地字体替身，未变更项目字体配置，该测试产物不得用于部署。

整体 review 已修复：争议期间新增收入批次缺少可释放的持久冻结原因、人工入账证据未完整绑定原回执指纹、转账审计未同时核实验证码尝试次数与有效期。财务证据异常仍须先修复不变量，不允许通过普通结案绕过。

上线前仍需运营者在受控环境验证真实 DujiaoPay “实付 10.50／到账 10.00”及回执、邮件 OTP 实际投递、重复回调／重放与 Owner 对账。这些外部验收不能以本地 mock 测试替代。上线后有资金时不可回滚到不认识 0075 费用和转账的旧二进制；异常时暂停新操作并向前修复。

## 16. Provider 平台服务费（0076）

### 16.1 资金口径与边界

Provider 平台服务费是对**已履约收入总额**的分成，不是对 Provider 利润的估算，也不是提现手续费。默认 10%，Owner 可设置 0–100%，精度 0.01 个百分点；0% 关闭服务费。Share 和 Client Host 使用同一套规则。

- 买家仍按商品原售价扣款。100 美元服务全部履约后，默认拆为 Provider 净收益 90 美元、平台服务费 10 美元。
- 用户充值的维护费是另一项独立政策。例如充值到账 100 美元，按 5% 支付 105 美元；消费 100 美元的服务，再由该收入拆出 90／10。不能把两种费用相加称为“用户消费手续费 15%”，也不能在 Provider 提现 90 美元时再扣一次。
- 充值、余额转账、钱包预留、免费服务和试用不产生 Provider 服务费。未履约资金不提前确认为平台收入。
- 净收益与对应服务费一起沉淀至 `max(buyer_debited_at, fulfilled_at) + 7 天`。相关收入受争议冻结时，两者都不解锁；平台不能比 Provider 更早确认可支配服务费。
- 平台服务费的“已结算”是 Router 账本确认，不代表外部银行／链上资金已自动转移。Provider 仍按既有申请、Owner 审批及线下付款流程提现。

### 16.2 政策版本、通知与计费周期

政策与充值维护费分别版本化，修改其中一项不影响另一项报价。`market_commission_policy_control.version` 用于 Owner CAS；政策及其替换记录只追加，不修改历史。

1. 上调相对于当前生效费率的服务费，固定在保存后 7 天生效；下调或维持当前费率立即生效。再次保存会替换尚未生效的调整，页面明确提示这一点。
2. 保存事务同时写 Owner 审计信号和 Provider 强制通知 outbox。收件人覆盖已绑定 Provider 资料、历史合同和收入记录；通知含新费率、生效时间及收入页链接。
3. 报价冻结 Provider、政策版本和费率；合同冻结所接受报价的条款。第一付费月／第一按秒预算以及试用转付费沿用报价，不因后台生效或延迟开通而换费率。
4. 后续月租在下一期开始时间选取政策；按秒服务在建立新的预算时冻结政策。一个已冻结的月租期或预算不会在中途拆换费率，也不以结算 worker 的执行时间选费率。
5. 补建按秒预算有待处理履约观测时，以最早尚未覆盖的服务时间为锚点。升级前已存在的合同、旧收入和旧周期不追收；升级前已经发生但延迟补账的服务也保持零服务费。未来新周期才适用当时政策。这是防止历史重算，不是旧 Provider 余额迁移。

“7 天生效”表示新周期可开始采用该费率，不保证所有在租合同同一天切换。一个月租周期可能晚于该日到期；Provider 价格预览会显示当前费率和已排期调整，实际收入以不可变条款为准。

### 16.3 整数分账、履约和成熟

账本仍以 USD 计价，1 美分 = 86,400 单位。所有比例乘法使用 `i128`，不使用浮点数，也不把每个履约片段先四舍五入到美分。

同一周期累计履约总额为 `gross` 时：

```text
cumulative_fee = (gross * rate_bps + 5000) / 10000
本片段服务费 = 本次 cumulative_fee - 上次 cumulative_fee
本片段净收益 = 本片段履约总额 - 本片段服务费
```

该方式使同一周期的总费用不受批处理切片数量影响。`market_provider_earning_lots.amount_units` 保持原有**总额**含义，新增固定 `commission_units` 和派生 `net_amount_units`；余额、冻结、可提现和提现申请全部使用净额。100% 服务费可生成零净额 lot，其服务费仍正常沉淀／解锁，不能被“净额为零”筛选遗漏。

履约 journal 先保留原始总额证据，再追加分账 journal，将服务费从 `provider_pending` 转入以 lot 为主体的 `platform_commission_pending`。成熟时同一事务分别转入 `provider_available` 和 `platform_commission_revenue`。不可变 split 记录总额／费用的累计前后值及 journal；重试不会重复分账或解锁。

### 16.4 退款、争议与出款保护

- 未履约退款仍全额退回买家钱包，不产生服务费。
- 已履约服务退款按**原 lot 的实际净收益／服务费比例**冲正，不采用今天的费率。分次退款以累计已退总额计算费用差额，最后一次全额退款精确冲回全部原费用。
- 未成熟的退款分别冲回 Provider 待结算和平台待结算；已成熟的退款分别冲回 Provider 可用净额和平台已结算收入。每笔分配记录对应争议、lot、退款总额、净额和费用。
- 可退款总额受该 lot 尚未提现分配／付出的净额约束，使用整数二分求精确容量。不能因为平台还留有一部分费用，就把已线下付给 Provider 的净额虚构成仍可退；超出容量必须由 Owner 先撤回未付款提现或线下追偿，本期不实现自动垫付／追偿单。
- 部分退款后可以补充处理剩余收入，不要求制造新服务。此前“无需退款”的已裁定片段仍受保护；完全退款且没有新履约，不能反复开启空争议。
- 提现创建、批准和开始线下转账都会重新验证所分配 lot 的服务费证据；只冻结和支付净额，不重复计费。已经开始／完成外部付款的处理仍遵守原出款状态机，不能以财务配置变更重写历史。

### 16.5 数据结构与独立对账

迁移 `0076_market_provider_commission.sql` 注册在 `src/schema.rs`，新增九张政策／条款／分账／退款／游标表，并扩展 earning lot。历史迁移校验和不变；本次重建 posting 账户类型约束时，保留原 posting ID、金额、封口、依赖视图和不可变触发器。

对账同时检查原始履约总额、周期／政策身份、累计舍入、分账 journal 及其封口、退款证据及 posting、累计退款比例和平台两类服务费账户余额。即使总账仍零和、缓存也恰好相符，错误的净额／费用分配仍应被拒绝。

- 每批有持久游标地检查 200 个 lot，循环覆盖全量，避免永远只检查第一批。
- 分账 journal 使用独立唯一索引，既防止一笔分账被重复引用，也避免孤儿检测对历史 split 逐笔全表扫描；升级测试同时验证查询计划会使用该索引。
- `commission_evidence_mismatch` 冻结受影响 Provider 与合同；`commission_orphan_journal`（缺少 split 的服务费 journal，或向不存在 lot 记服务费）全局冻结相应新资金操作。
- Owner 不能通过普通“结案”跳过仍然失败的证据；应修复原始原因后再核对。解锁失败沿用逐笔 savepoint、持久冻结和告警，避免单笔异常阻塞全部收入。
- 平台资金一览分别显示充值维护费、待结算服务费、已结算服务费和已冲回服务费。已结算是扣除冲回后的余额，已冲回是累计统计，不能再次从余额中扣减。

### 16.6 接口与用户界面

| 范围 | 接口／入口 | 行为 |
| --- | --- | --- |
| 公开政策 | `GET /v1/market-wallet/commission-policy` | 只读非敏感当前／排期费率，禁缓存，不公开资金或身份。 |
| Owner 政策 | `GET/PUT /v1/admin/market-finance/commission-policy` | GET 允许管理员只读；PUT 仅 Owner，严格校验 `expectedVersion/rateBps`，冲突返回 409。 |
| 设置 | 设置 → 市场与计费 → Provider 平台服务费 | 当前／排期费率、精度校验、7 天规则、冲突重新加载、非 Owner 只读，与充值维护费分别保存。 |
| Provider 定价 | Share／Client Host 新建及编辑价格 | 使用 BigInt 展示预计服务费与净收益；周期刷新政策，获取失败不伪装为 0% 或旧费率。 |
| 供应商收入 | `/account/provider-settings/#income` | 沉淀中及累计到账为重点；折叠展示总额／费用／净额汇总及每笔原始分账、费用冲回；成熟净收益自动计入钱包，无提现或手动转入操作。 |
| 通知 | 站内通知及现有邮件／Telegram outbox | 费率、生效时间、仅新周期适用、收入页链接。 |

新增表单复用现有主题、间距和组件，不新增导航或全局设计文件。提供不路由到生产页面的八状态预览，实际交互验证包括错误提示、键盘焦点、保存中、成功、版本冲突和只读。文字与交互使用中英文词条；数字和日期随语言格式化，账本权威金额仍为 USD。

### 16.7 上线、故障处置与验收

1. 部署前备份数据库及密钥。新默认费率为 10%；若运营方暂不启用，Owner 在开放新周期前将其设为 0%。不要在生产手改不可变条款或分账表。
2. 部署后核对新迁移、Owner 当前／排期政策、Provider 预览和既有财务对账；在受控合同验证报价 → 履约总额 → 净收益／服务费 → 7 天沉淀 → 提现申请／线下付款。确认既有已承诺周期未被追收。
3. 验证未履约退款、部分／全额服务退款、争议冻结、重复结算、政策调整和延迟 worker；对照 lot、journal、Owner 一览与 Provider 页面。真实通知投递和线下付款验收由运营者执行，本地 mock 不代表已完成真实资金验收。
4. 异常时使用既有暂停新钱包订单／提现及渠道开关，保留既有履约、回调和恢复对账。只关闭服务费（0%）仅影响后续周期，不会撤销已冻结的 10% 条款，也不是应急全局暂停。
5. 一旦产生 0076 分账／退款，不得回滚到不知道净额和新账户类型的旧二进制；只向前修复，不能删除新记录“回退”。

持续集成运行全部 `market_` 与 `schema::tests` 回归，覆盖服务费边界、迁移和原钱包／充值链路。前端执行金额与 Provider／Share／Client 回归、类型检查、设置／账务审计、webpack 构建及无截图浏览器交互；320／375／414／768 px 检查不等于视觉截图验收。Google Fonts 在本机不可达时仅对测试构建使用临时本地替身，不改项目字体配置，该产物不得用于发布。

2026-10-22 本地验收：完整 Market 回归 389 项、迁移回归 46 项均通过；最后增加分账索引后，再跑服务费相关 21 项及全部 46 项迁移测试通过（各组有重叠，不合计）。前端金额／Market／Provider 回归、类型检查、三项设置／账务审计、webpack 构建及无截图浏览器交互通过。浏览器同时验证总额 100／费用 10／净额 90 的折叠明细、四种宽度、费率精度／CAS／只读、文字对比度和键盘焦点。`cargo check`、`cargo clippy --all-targets` 完成，保留仓库既有告警，新增代码行未发现 Clippy 告警。

整体 review 补强了旧服务延迟补账不追收费、按秒预算按实际服务时间冻结政策、累计退款比例的独立核验、未知来源孤儿分账的冻结、对账游标轮转及 journal 唯一索引。同时修正空库安装测试的陈旧表数量基线，并验证 0075 的 212 张表升级至 0076 的 221 张表。此次没有执行远程环境变更、真实支付／转账、真实通知投递或 UI 截图；生产外部验收仍按本节清单执行。

## 17. 成熟收益转入消费余额（0077）

### 17.1 产品规则与资金边界

Provider 仍有独立的收益应付账，不能将沉淀中的金额直接显示为可消费余额。新增一条**由本人明确选择**的去向：已完成七天沉淀、未被冻结、未分配提现的净收益，可 1:1 转入同一 `user_id` 的现有 USD 钱包。

- 不自动转入，不在余额不足时自动扣收益，不自动购买或自动转给其他用户。
- 不收转入费，不重复收充值维护费或 Provider 平台服务费；原收入的总额／服务费／净额条款不变。
- 转入后可在 Share Market、Client Market 消费，或使用既有邮箱验证转账流程。转入不可撤回，不可再次提现，也不能转回收益。
- 无需提现地址，不调用 DujiaoPay，不依赖某个充值渠道；但要求已验证且有效的用户、已认领且无冲突的 Provider 身份，以及已批准开放的平台钱包财务模式。停止挂售或退休的 Provider 不因此丧失自己的成熟收益。
- 普通消费余额**不提供现金退款**。未履约或服务争议结算调整只能退回买家钱包；外部支付撤销仍须保留原始收据及冲正。它们不是用户余额兑现服务。

### 17.2 账务、并发与已处置保护

每次确认在一个 `IMMEDIATE` 事务中按 `unlock_at, lot_id` 顺序分配精确整数单位，写入：

```text
借：本人 provider_available
贷：本人 wallet_available
```

同事务更新钱包投影／版本、lot 的 `converted_units`、不可变转入记录与分配、封口 journal、审计事件及强制通知 outbox。任何失败整体回滚；不产生新的平台收入或 Owner 真实入金／出款。

`paid_units` 只表示 Owner 已线下实际付出；`converted_units` 只表示内部转入，不混写。可提现／可转入均减去 `converted_units`。数据库触发器禁止减少累计转入，并要求 `held_units + paid_units <= unlocked_units - converted_units`，提现与转入竞争同一余额时最多一方成功。

服务争议不撤回已转入的钱包金额，不挪用其他 lot 的钱弥补。可结算退回容量排除已提现、提现冻结和已转入的净额，并沿用原服务费比例；超出容量转人工核对，本期不新增自动垫付或追偿。

### 17.3 接口、预览及重试恢复

| 接口 | 合同 |
| --- | --- |
| `POST /v1/market-provider-finance/wallet-conversion-quotes` | 只接受 `{all:true}`、整数美分 `{amountMinor:...}` 或明确选择的 `{batch:true}` 三选一；每小时每用户最多 30 次；预览有效 5 分钟，不占用资金。 |
| `POST /v1/market-provider-finance/wallet-conversions` | 必须提交 `Idempotency-Key`、`quoteId`、`termsVersion:1` 和 `acknowledgeNonWithdrawable:true`；重新检查成熟时间、净额、冻结、对账证据与钱包上限。 |
| `GET /v1/market-provider-finance/wallet-conversions` | 本人游标分页；可用 `quoteId` 查询丢失响应的原操作。 |
| `GET /v1/market-provider-finance/wallet-conversions/:id` | 本人单笔详情。 |

以上均要求 Session，并设置 `private, no-store`。金额以字符串整数记账单位返回。自定义至少 1 美分；“全部”保留不足一美分的每个单位，但冻结的是预览时的金额，不会把之后新增收益一起转走。最多分配 10,000 个 lot；超限时提供明确的“核对下一批”，只预览前 10,000 个 lot 的准确金额（允许不足一美分），仍需本人核对和确认。不能静默截断“全部”，也不能让大量极小收益因自定义最低一美分而永久无法转入。

已成功的同键／同预览请求，在预览到期、政策暂停后仍返回原结果。相同键换请求返回冲突，同一预览换键不能重复转入。

浏览器在确认 POST 前按用户保存原预览和幂等键；存储不可用则阻止提交。网络中断、网关 408／5xx 或会话失败保留原操作；刷新页面不会自动 POST，可先查询结果，再由用户明确重试同一笔。只有服务端明确业务拒绝才允许重新核对金额。成功结果须匹配原预览、金额和条款；不能因刷新余额失败就将已成功转入展示为失败。

### 17.4 页面与运行开关

- 本节手动转入界面已退役：现由 `/account/provider-settings/#income` 展示自动到账及收益明细；不存在独立收入旧页或兼容跳转。以下手动转入步骤仅为历史规划记录，不是当前用户操作。
- `/account/wallet/` 与市场钱包入口只将已完成转入计入可用余额，成熟收益另列入口。租用缺额时也可转入；完成后刷新报价并保留原表单，仍需本人再次确认租用。
- 确认框以到账金额为重点，显示零手续费和不可撤回说明；同意框默认不勾选。成功后可查看余额或返回原市场。
- 同标签和跨标签刷新使用仅含用户 ID／随机修订号的失效通知，不传播金额或凭据。历史展开时也会更新；切换用户不沿用上个用户的预览和记录。
- Owner 的 `wallet-policy.earningsConversionsPaused` 独立暂停**新转入**，不阻断既有成功查询／幂等结果。该布尔值为完整版本化政策 PUT 的必填字段，旧前端必须刷新后再编辑。
- Owner 平台一览单列累计内部转入，明确“非平台收入”；移除现金退款队列、公开调用函数与未使用的申请文案。旧退款 POST 保留认证后的 `410 WALLET_CASH_REFUNDS_RETIRED`，历史账务证据和核验测试不删除。

新增确认控件复用现有 Router 字体、主题与间距，不改全局布局；交互按 Hallmark 组件级标准检查，八状态预览不进入生产路由。测试只用 DOM、键盘、计算样式和视口几何，不生成 UI 截图。

### 17.5 升级、审计与故障处置

迁移 `0077_market_earning_wallet_conversion.sql` 只增加三个表、lot 处置列、政策暂停列与审计游标，以及索引／约束／证据视图。空库共 224 张表；从 0076 的 221 张表原地升级不重写钱包余额、既有 journal 或已承诺分账。旧迁移及校验和保持不变。

`market_verified_earning_conversion_evidence` 独立验证本人预览、金额／条款／期限、journal 指纹、两个准确 posting 及封口、分配总额、来源 lot 身份／成熟时间和转入序列连续性。逐 lot 累计投影还须与分配之和一致。转入／提现同一事务内复用已核验 parent 证据，避免一个跨多 lot 转入被重复全量核验。

后台持久游标每批轮转核验 200 个 lot 和 200 条转入，并查找孤儿 journal：

- `earning_conversion_missing_evidence`：冻结记录本人、被引用来源 lot 所有人及相关合同。
- `earning_conversion_allocation_mismatch`：冻结对应 lot 的 Provider／用户与合同。
- `earning_conversion_orphan_journal`：全局财务冻结。

证据仍失败时不可普通结案跳过。故障先暂停收益转入，保留记录并查明原因；不删转换单、不降低 `converted_units`，不把转入当充值重记。

部署前备份数据库和密钥；部署后核对迁移版本、暂停政策、个人收益／钱包总额与 Owner 资金一览。有 0077 转入后不能回滚到不识别 `converted_units` 的旧二进制，旧代码会错误地把同一笔钱再次视为可提现。应暂停新操作并向前修复。

本地验收包括完整 Market 回归、空库及直接 0076→0077 升级、成熟边界／精度／0 与 100% 分成、幂等与预览失效、独立连接提现竞态、消费与真实内部转账逻辑、通知失败回滚、损坏证据隔离、201 条历史及审计游标、前端类型和契约检查、静态构建及无截图浏览器交互。真实账户操作、实际邮件投递和外部付款不属于本次本地验收，不能以 mock 声称已验证生产。

2026-10-22 本地验收结果：完整 Market 回归 406 项、迁移回归 47 项通过；review 补强后重跑收益转入 20 项、提现 6 项、对账 3 项、通知 7 项均通过（各组有重叠，不相加）。前端钱包金额／恢复单测 25 项、Share 60 项、Client 19 项、Provider／导航 8 项通过；类型、设置与账务契约、来源审计、webpack 构建及钱包／Client 无截图浏览器交互通过。测试构建沿用本机 Google Fonts 的临时替身，不改字体配置，不将该产物用于发布。

整体 review 修正了展开历史不刷新、HTTP 超时误清除重试凭据、已清理的过期预览无法恢复、高批次重复核验和极小收益无法减额分批等问题。浏览器覆盖未勾选同意不可提交、四种宽度／计算样式对比度／键盘焦点、提交成功但回复丢失后的查询恢复、明确分批预览及租用弹窗保留草稿且不自动下单。

## 18. Binance Pay 充值渠道（0151）

### 18.1 定位与金额规则

Binance Pay 是平台钱包的第二种充值渠道，与 DujiaoPay 并列，只用于钱包充值。它不经过任何网关或托管收银台：买家用币安 App 的 Pay（C2C 转账）把币直接转到 Owner 自己的个人币安账号，Router 用该账号的**只读** API Key 轮询 `/sapi/v1/pay/transactions`，按流水入账。

- 充值 N USD，买家就付整数 N USDT 或 N USDC。1 USDT / 1 USDC 记 1 USD，不换汇，也不加小数识别尾数。
- 只接受整数金额（`MARKET_BINANCE_PAY_WHOLE_AMOUNT`），报价须 `pay_minor == amount_minor`，且不带 `token_id`。
- 按 1:1 入账，手续费照常由钱包政策（`fee_rate_bps`／`fixed_fee_minor`）扣除。
- 订单写入 `market_topup_orders`：
  - `gateway_chain = 'binance_pay'`；
  - `payment_token_id` 为 `binance-usdt` 或 `binance-usdc`。这两个 token 不在链上 `TOKEN_RAILS` 中，所以 DujiaoPay 的方法校验、链上核验和归集都不会处理它们。

### 18.2 数据模型

迁移 `0151_binance_pay.sql`：

- 原地重建 `market_payment_channels`，只为让 CHECK 接受 `gateway_kind = 'binance_pay'`。
  - 不用 RENAME，id 不变，外键在提交时检查。
  - 修订、设置、归集和订单对它的引用都不变。
- 新增五张表：
  - `market_binance_pay_accounts`：收款账号。保存 UID、加密的 API Key／Secret／代理（同一个 `credential_revision`）、可选收款邮箱或链接、启停状态、健康度、轮询游标 `covered_through_ms` 和租约。
  - `market_binance_pay_orders`：充值单与账号、币种的绑定，以及买家提交的转账号。
  - `market_binance_pay_slots`：槽位 `(account, currency, amount_minor)`。每个槽位同时只属于一张未结订单，`hold_until` 覆盖付款期、宽限期和冷却期。
  - `market_binance_pay_transfers`：观察到的每条 Pay 流水，状态为 `unmatched`／`matched`／`review`／`ignored`。`matched` 的流水按 `(account, binance_order_id)` 全局唯一。
  - `market_binance_pay_payers`：付款人指纹（以 `binance-pay-payer:v1` 为域的查找标签）与用户的对应，只用于交叉校验。

渠道本身沿用通用的渠道、设置和灰度机制：

- 添加第一个账号时，`ensure_channel_tx` 建出 `gateway_kind = 'binance_pay'` 的渠道。它默认关闭，模式为 cashier，方法列表为空。
- 同时建出一条占位修订：`webhook_mode = 'poll_only'`，`verified_at` 已设，API secret 位用 `KEY_ID` 加 `aad(...,"api")` 加密。这样密钥轮换（rewrap）和启动自检都能照常处理它。
- 渠道上所有 DujiaoPay 专用操作都返回 `MARKET_BINANCE_PAY_CHANNEL_MANAGED`：编辑、验证、轮换 API／Webhook、归档。DujiaoPay 客户端在 `key_id == binance_pay` 时也会拒绝请求。
- 订单级的通用操作返回 `MARKET_BINANCE_PAY_ORDER_MANAGED`：取消、人工认领入账、对账轮询。

### 18.3 下单、槽位与匹配

1. 下单前，买家先查 `availability`，按 USDT 和 USDC 分别返回是否还有空闲槽位。
2. 下单时，在 `enabled` 且健康的账号中，按最久未用（LRU）挑一个该币种、该金额槽位空闲的账号。
   - 没有可用账号时返回 `MARKET_BINANCE_PAY_SLOT_BUSY`，`details` 中附 `availableCurrencies`。
   - 多个账号可以让多人同时支付同币种、同金额。
3. 付款窗口 15 分钟，之后宽限 10 分钟，宽限期内付款仍自动匹配。订单 30 分钟时强制过期。
   - 槽位在宽限期结束后再冷却 5 分钟才释放，确保迟到的转账不会落到新订单上。
4. 轮询器（`run_poller`）独立运行，不阻塞 DujiaoPay 对账。
   - 每个账号有一份租约，节奏为：有未结订单时 5 秒，空闲时 60 秒，失败时 300 秒。下单、认领或买家重查会立即唤醒它。
   - 查询窗口最长 1 小时，与上次重叠 10 分钟，回溯上限 7 天。单轮最多 16 次查询，间隔 1.25 秒。
   - HTTP 429/418 时，该账号退避。
5. 每条新流水在 savepoint 中求值。出错只回滚这一条，并把它转入复核。求值规则：
   - 类型必须是 `C2C`、币种一致、金额正好等于整数、交易时间在订单窗口内（允许 60 秒偏差），且付款人未绑定到其他用户。
   - 全部满足时，写 `market_topup_receipts`（`chain = binance_pay`，`confirmations = 1`），走 `credit_verified_topup_tx` 入账，通知买家。
   - 任一不满足时，按原因把订单和流水转入复核：`binance_order_type`、`binance_currency_mismatch`、`binance_amount_mismatch`、`binance_amount_invalid`、`binance_outside_window`、`binance_payer_conflict`、`binance_duplicate_payment`、`binance_order_in_review`、`binance_processing_error`。
   - 被风控限额拦截的流水（`topup_velocity_exceeded`／`topup_circuit_open`／`topup_user_credit_limit`）每 60 秒自动重试。
6. 买家可以提交币安订单号（8–20 位数字）作为认领，`claimState` 为 `submitted`／`matched`／`review`。
   - 订单创建后 24 小时内都可以提交认领。最近 30 分钟内提交的认领会让该账号保持高频轮询。
   - 一个转账号只能被一张订单认领（`MARKET_BINANCE_PAY_CLAIM_TAKEN`）。

### 18.4 Owner 操作

`/v1/admin/binance-pay` 返回渠道、账号、复核单和未匹配流水。写操作都要求有效的财务会话，并返回最新的汇总。

- 添加账号：
  - 填写只读 Key／Secret 和 socks5/socks5h 代理；代理统一规范化为 `socks5h://`，DNS 在代理端解析。
  - 可选填写预期 UID、收款邮箱和收款链接。
  - 收款链接即币安 App「支付 → 收款」二维码里的内容，必须是 `https://*.binance.com`。Owner 可以上传或粘贴收款页截图，浏览器在本地识别二维码（优先原生 `BarcodeDetector`，否则按需加载 jsQR），图片不上传。未设置收款链接的账号卡片会提示“买家只能手动输入 UID”。
  - 先经该账号的代理调用 `/api/v3/time`、`/sapi/v1/account/apiRestrictions` 和 `/api/v3/account` 做验证：必须开启读取权限，不能有交易、提现或划转权限，并确认 UID。
  - 验证失败返回 `MARKET_BINANCE_PAY_VERIFY_FAILED`，`details.reason` 为具体原因。
- 编辑展示信息、更换 Key 或代理：更换后重新验证；Key 和 Secret 必须成对提供。
- 暂停、启用：同一 UID 只能登记一次。
- 归档：账号仍有未结或复核中的订单、未处理的流水时，返回 `MARKET_BINANCE_PAY_ACCOUNT_BUSY`。
- 复核单：
  - `credit` 必须指定一条 `unmatched` 或 `review` 状态的流水，经 `credit_manual_topup_tx` 入账，并记 `credit_manual_claim` 操作，满足 `market_completed_topup_evidence`。
  - `dismiss` 关闭订单，不入账。
- 未匹配流水可以标记为已处理（`ignored`）。Router 用的是只读 Key，**无法退款**，需 Owner 在币安里自行处理。

### 18.5 前端

- 钱包充值表单：
  - 选中 Binance Pay 渠道后，提示只能输入整数金额。
  - 币种选择器每 15 秒刷新一次可用性，被占用的币种禁用。
  - 有未付的 Binance 订单或 DujiaoPay 直付订单时显示“继续支付”提示条，不论当前选中哪个渠道。两种都有时只提示 Binance 那笔。刷新后表单默认选第一个渠道，提示条仍然可见。
  - 付款弹窗（Binance 收银台或 DujiaoPay 直付）打开时，订单号写入当前标签页的 `sessionStorage`（`walletOpenCashier`）。关闭、取消或订单结束时清除，在站内离开该表单时也清除。刷新后，第一个处于激活状态的充值表单取出订单号，先查通用订单再按类型恢复：
    - Binance 订单再查收银台数据，仍是 `pending` 且买家没有停止时自动重新弹出；迟到但还在宽限期内的也算。
    - 直付订单未结束、买家没有停止时重新弹出。
    - 订单号先取出再查询，同页上的第二个表单不会重复弹出。
- 收银台（`BinancePayCashier`）：
  - 采用浅色主题，黄色只做点缀。
  - 展示金额、复制按钮、倒计时，并强调“必须正好付 N”。
  - 付款方式有三种：扫码、打开 App、手动填写 UID。扫码和打开 App 只在账号设置了收款链接时出现。币安收款码只填入收款人，金额仍由买家输入，所以“正好付 N”的提示始终保留。另有订单号认领，以及迟到、停止、复核等阶段提示。
  - “取消支付”按钮确认后调用通用的 `POST /v1/market-wallet/topups/:id/close`。Binance 订单不能走网关取消，因此落为本地停止标记 `buyer_abandoned_at`：收款信息随即隐藏，订单保持 `pending` 直到宽限期结束后过期，槽位也一直占用到那时。已经发出的转账仍按原规则匹配并入账，不会被分给别的买家。弹窗里取消后直接关闭，独立页面则停在“你已关闭此订单”。
  - 每 3 秒轮询，切回页面时立即刷新，失败时指数退避到 30 秒。
  - 弹窗和 `/wallet-checkout` 页面共用。
- 设置 → 支付渠道：DujiaoPay 面板下方是 `BinancePayOwnerPanel`，包括账号卡片、复核队列和未匹配流水。DujiaoPay 面板只列 `gateway_kind='dujiaopay'` 的渠道；Binance Pay 渠道的启停和「付款设置」（金额上下限、维护费、灰度）都在 `BinancePayOwnerPanel` 顶部的「渠道」卡片里操作，付款设置复用 `MarketChannelSettingsDialog`（binance_pay 不显示下单方式和付款网络）。
- 中英文文案在 `frontend/lib/binance-pay-messages.ts`。

运维步骤见 `docs/runbook-binance-pay.md`。
