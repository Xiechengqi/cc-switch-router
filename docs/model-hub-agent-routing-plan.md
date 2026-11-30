# 模型中枢 · Agent CLI 识别与分层路由规划

> 版本：v3，2026-11-30（v2 纳入 OpenCode 和 pi；v3 补齐分层选路的前后端细节、各 CLI 接入配置和 Owner 识别审计）。状态：规划，未实施。代码基线为 `6822e48` 加当时的工作区。`src/proxy.rs`、`src/store.rs` 还有其他工作中的改动，行号会漂移，所以本文引用代码时写函数名。文中“拟新增”的内容在实施前都不存在。
>
> 本文是 [模型中枢路由可靠性与编排改造计划](model-hub-routing-plan.md) 的后续。那份文档第 4.1 节的语义原则在这里全部继续适用。

## 1. 目标与范围

现在的模型中枢只按协议（`claude` / `codex` / `gemini`，由请求路径决定）和模型名选路。实际上，用户是通过不同的 agent CLI 使用统一入口的。本轮在协议层之上增加一层 **Agent 层**，做到四件事：

1. **自动识别六个 agent CLI：** Claude Code、Codex CLI、Grok Build、Antigravity CLI（`agy`）、OpenCode、pi。识别结果在请求路径里可见，可以审计。
2. **按 Agent 单独路由：** 用户可以为某个 Agent 配置独立的规则，例如“Grok 的所有请求都走 Grok 供应商的 Share”。没有命中 Agent 规则的请求继承 **默认通用** 层，也就是现在的规则。
3. **Owner 可以审计识别效果：** Router Owner 可以设置全局识别模式（关闭、仅观察、参与路由），并在限定时间内采集脱敏的请求头特征、人工标注实际来源，把结果导出为回归用例（第 10 节）。
4. **识别能力可维护：** 特征来自上游源码、对闭源二进制做的静态分析，以及审计样本。每条规则都标注出处和版本；上游升级后，按第 9 节的流程重新核对。

**本轮不做：**

- Gemini CLI 已被上游弃用，由 `agy` 取代，因此不纳入。
- 其他 agent（Cline、Aider 等）不做自动识别，可以用第 4.2 节的显式声明。
- 自定义 Agent、按 API Key 绑定 Agent。
- 根据打标结果在运行时自动修改识别规则。标注只导出为用例，规则改动仍走代码评审（10.1 节）。
- 采集请求体、响应或凭据。
- 计费、ACL、配额、协议翻译、模型改写。

## 2. 现状基线

| 项目 | 现状 | 位置 |
|---|---|---|
| 统一入口 | `api.<域名>`。`user_model_proxy_handler` 先挂上请求体日志上下文（`BodyContext::attach`，按原始 URI 记录 endpoint），再进入 `user_model_proxy_handler_inner`：取 `parts.uri.path()` 存成局部变量 `path`，认证（`authenticate_user_model_request`），由 `path` 推断协议（`infer_user_model_request_app`），然后选路、转发 | `src/proxy.rs` |
| 协议推断 | `v1/messages`、`v1/messages/count_tokens` 归为 `claude`；`v1/responses`、`v1/chat/completions` 等归为 `codex`；`v1beta/models/*:generateContent` 等归为 `gemini` | `src/proxy.rs`（`infer_user_model_request_app`） |
| 模型列表 | `GET /v1/models` 按 `anthropic-version` 区分 Claude 和 Codex（`unified_model_list_app`）；纯透传时转发首选 Share 的列表 | `src/proxy.rs`、`src/store.rs`（`resolve_passthrough_model_list_route`、`list_user_model_names`） |
| 规则表 | `user_model_routes`，`UNIQUE(user_id, app_type, requested_model)`，`*` 为保留值 | `schema/0030`、`schema/0031` |
| 候选表 | `user_model_route_candidates.route_id`，外键指向 `user_model_routes(id)`，`ON DELETE CASCADE` | `schema/0110` |
| 选路 | 精确优先于 `*`，精确规则失败后不落到 `*`；一条 SQL 同时完成选路和目标状态检查 | `src/store.rs`（`resolve_user_model_route_at_revision`） |
| 配置读写 | `GET/PUT /v1/me/model-routing`，整组替换，用 `expectedRevision` 防并发。`replace_user_model_routing` 按 (协议, 模型名) 沿用已有规则的 route_id；每次保存都递增 revision，并清空所有旧规则的最近结果（`model_route_runtime.remove_routes`），熔断只保留仍存在的 (route_id, Share) | `src/api.rs`、`src/store.rs`（`replace_user_model_routing`） |
| 熔断 | 键为 route_id 加目标 Share | `src/route_breaker.rs` |
| 请求路径视图 | 内存窗口内的 `ModelRouteTrafficEvent`（15 分钟，每用户 200 条，全局 20000 条），没有 agent 字段 | `src/model_route_traffic.rs` |
| 规则校验 | `normalize_user_model_routes`：最多 100 条规则、每条最多 5 个候选，(协议, 模型名) 重复返回 409 | `src/store.rs`（`MAX_USER_MODEL_ROUTES`） |
| 转发 | `forward_to_selected_share` 把 Host 改为 Share 子域名、删除 `Cookie`，再把同一个 `parts` 交给 `proxy_handler`，上游路径取自 `parts.uri` | `src/proxy.rs`（`forward_to_selected_share`） |
| 管理端策略 | 运行时可改的策略用单行表（`id = 1` 加 `version`）存数据库，例如 `market_trial_policy`；管理操作用 `record_admin_audit` 记审计，`/v1/admin/audit` 查看。`DynamicSettings` 来自配置文件，不适合放界面开关 | `src/market_trial_policy.rs`、`src/store.rs`（`record_admin_audit`）、`src/dynamic_settings.rs` |
| 运维页 | `operations-page.tsx` 的分区为 `service`、`finance`、`logs`、`deliveries`、`audit`，用 `?section=` 深链，只对管理员显示 | `frontend/components/settings/operations-page.tsx` |
| 模型中枢前端 | 面板 `model-hub-panel.tsx`，协议切换用 `SegmentedControl`，当前协议记在 `cc_switch_router_model_hub_protocol_v1`；规则编辑、测试抽屉、路径视图、最近结果各一个组件；纯逻辑在 `frontend/lib/model-routing*.ts` | `frontend/components/dashboard/model-hub-*.tsx` |
| 迁移 | 最后一个迁移是 `0136_share_value_quota_breakdown.sql`。连接打开时就执行 `PRAGMA foreign_keys = ON`，每个迁移在 Immediate 事务中执行，事务内无法关闭外键 | `schema/`、`src/schema.rs`、`src/store.rs` |

当前没有任何代码读取 agent 相关的请求头，所有请求都按协议和模型选路。

## 3. 六个 Agent 的请求特征

### 3.1 来源与版本

上游代码用 `scripts/clients/sync-client-sources.sh` 浅克隆到 `clients/`（已 gitignore，只读）。`clients/SOURCES.tsv` 记录每个仓库的 commit 和最新标签。

| Agent | 上游仓库 | 本次核对版本 | 是否有源码 |
|---|---|---|---|
| Claude Code | `anthropics/claude-code` | `800e2c899002`（v2.1.332） | 仓库只有 CHANGELOG、插件和文档，CLI 本体是闭源 bundle。特征取自本机已安装的 2.1.329 二进制的静态字符串，未运行程序 |
| Codex CLI | `openai/codex` | `f0f10409318a`（main，最新稳定标签 rust-v0.172.0） | 有，Rust workspace `codex-rs` |
| Grok Build | `xai-org/grok-build` | `2bdd1d6a6369`（`SOURCE_REV` 559751fd） | 有，是 2026-09-29 的源码快照。本机 1.0.92 二进制的字符串与之一致 |
| Antigravity CLI | `google-antigravity/antigravity-cli` | `461050d89884`（1.5.20） | 无，只有 release 说明。特征取自本机 `/data/antigravity/bin/agy`（含 `LINUX.1.5.20`）的静态分析：解析 Go pclntab 定位函数，反汇编后还原字符串引用，未运行程序。另参照 `/data/projects/proxy/Antigravity/` 下反代项目的实测 UA（只读） |
| OpenCode | `anomalyco/opencode` | `7badd5f1ff81`（默认分支 `dev`，`packages/cli` 版本 2.4.3） | 有，只稀疏检出 `packages/core`、`packages/ai`、`packages/cli`。另对照了本机 `/data/opencode/bin/opencode`（2026-11-17 构建，含字符串 `opencode/1.19.6`）的静态字符串 |
| pi | `earendil-works/pi` | `31f506b8b574`（v1.7.0） | 有，只稀疏检出 `packages/ai`、`packages/coding-agent` |

### 3.2 特征表

“出处”中的 `clients/...` 路径以 3.1 节的 commit 为准。

#### Claude Code（`claude-code`）

| 信号 | 取值 | 是否稳定 | 出处 |
|---|---|---|---|
| `User-Agent` | `claude-cli/<ver> (external, <entrypoint>[, agent-sdk/<v>][, client-app/<app>][, workload/<w>])`。entrypoint 示例：`cli`、`claude-vscode`、`sdk-ts`、`sdk-py` | 每个推理请求都有 | 二进制中的 UA 构造函数 |
| `x-app` | `cli`，后台任务为 `cli-bg` | 每个推理请求都有 | 二进制：`{"x-app":…?"cli-bg":"cli","User-Agent":…,"X-Claude-Code-Session-Id":…}` |
| `X-Claude-Code-Session-Id` | 会话 UUID | 每个推理请求都有。CHANGELOG 说明它是“供代理按会话聚合” | `clients/claude-code/CHANGELOG.md` |
| `x-claude-code-agent-id`、`x-claude-code-parent-agent-id` | 子 agent 的 ID | 只在子 agent 请求中出现 | 二进制保留头集合 |
| `anthropic-beta` | 含 `claude-code-20250219`；其余 beta 随功能变化 | 常见，但会变 | 二进制 beta 表 |
| `x-stainless-*` | Anthropic SDK 自带 | 不唯一，只能当佐证 | 二进制 |

用户可以用 `ANTHROPIC_CUSTOM_HEADERS` 追加请求头，但 `x-app`、`User-Agent` 和会话头属于保留头，不能被覆盖（从二进制字符串推断，未执行验证）。

UA 中带 `agent-sdk/` 的，是基于 Claude Agent SDK 的第三方应用。它们的请求结构和 Claude Code 一致，归入 `claude-code`，在路径视图中记为变体 `agent-sdk`。

#### Codex CLI（`codex`）

| 信号 | 取值 | 是否稳定 | 出处 |
|---|---|---|---|
| `originator` | 默认 `codex_cli_rs`。官方取值还有 `codex-tui`、`codex_vscode`、以 `Codex ` 开头的值。可用 `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` 改成任意值 | 每个请求都有 | `codex-rs/login/src/auth/default_client.rs:42-43,65,107,141-142`；`default_headers()` 在第 493-495 行设置 `originator` |
| `User-Agent` | `<originator>/<ver> (<os> <os_ver>; <arch>) <terminal>[ (<suffix>)]`，前缀与 `originator` 一致 | 每个请求都有 | 同一文件第 152-166 行（`get_codex_user_agent`） |
| `session-id`、`thread-id` | 会话和线程 ID | Responses 请求都有 | `codex-rs/codex-api/src/requests/headers.rs:27` |
| `x-client-request-id` | 与 thread-id 相同 | Responses 请求都有 | `codex-rs/codex-api/src/endpoint/responses.rs:106` |
| `x-openai-subagent` | `review`、`compact`、`memory_consolidation`、`collab_spawn` 等 | 只在子 agent 请求中出现 | 取值由 `headers.rs:38` 的 `subagent_header()` 计算，在 `codex-rs/codex-api/src/endpoint/responses.rs:110` 写入请求 |
| `x-codex-turn-metadata`、`x-codex-turn-state` | 回合元数据和粘性状态 | 视功能而定 | `headers.rs:7`、`codex-api/src/sse/responses.rs:36` |

`codex_atlas`、`codex_chatgpt_desktop` 是 ChatGPT 桌面端的 originator，不归入 `codex`。

#### Grok Build（`grok`）

| 信号 | 取值 | 是否稳定 | 出处 |
|---|---|---|---|
| `x-grok-client-identifier` | 默认 `grok-shell` | 每个请求都有，自定义 provider 也会带 | `crates/codegen/xai-grok-sampler/src/client.rs:48,595-605` |
| `User-Agent` | `grok-shell/<ver> (<os>; <arch>)`。设置 `GROK_CLIENT_NAME` 后变为 `<origin>/<v> grok-shell/<ver> (…)`。宿主标签还有 `grok-tui`、`grok-pager`、`grok-web`、`grok-desktop`、`grok-code-extension` | 每个请求都有 | `client.rs:51,457`、`xai-grok-http/src/lib.rs:81`、`xai-grok-workspace/src/permission/types.rs:79` |
| `x-grok-conv-id`、`x-grok-req-id`、`x-grok-session-id`、`x-grok-agent-id`、`x-grok-model-override` | 每个请求的标识 | 每个推理请求都有 | `client.rs:71-75` |
| `x-grok-client-version`、`x-grok-turn-idx` 等 | 版本和回合 | 部分情况下出现 | `client.rs:77-86,565` |

Grok 会访问三种上游接口：`/chat/completions`、`/responses`（这两个在我们这里归为 `codex` 协议）和 `/messages`（归为 `claude` 协议）。所以 Grok 的规则要能覆盖两种协议。

`grok-cli/<ver>` 这个 UA 只用于 MCP 请求，不是模型请求。

#### Antigravity CLI（`agy`）

函数名均来自 1.5.20 二进制的 pclntab，“出处”中的“二进制”即指该版本。

| 信号 | 取值 | 是否稳定 | 出处 |
|---|---|---|---|
| 连接方式 | 两种：Gemini API key 模式用 `GOOGLE_GEMINI_BASE_URL`；企业网关模式用 `AGY_LLM_GATEWAY_URL`，远端必须是 https。网关模型目录可用 `AGY_LLM_GATEWAY_MODELS` 设置。wire protocol（`AGY_LLM_GATEWAY_WIRE_PROTOCOL`）只接受 `genai`（归为 `gemini` 协议）和 `openai`（归为 `codex` 协议） | 由配置决定 | `clients/agy/CHANGELOG.md:298,1097,1108`；二进制 `AdminSettings.Validate` |
| 请求路径 | 网关 `genai`：`<base>/v1beta/models/<m>:streamGenerateContent?alt=sse` 和 `:generateContent`；网关 `openai`：`<base>/v1/chat/completions` 或 `<base>/chat/completions`。一律 `POST`，`Content-Type: application/json` | 每个推理请求都有 | 二进制 `CodeAssistClient.buildGatewayHTTPRequest` |
| `User-Agent` | `antigravity/cli/<ver> (aidev_client; os_type=<os>; arch=<arch>[; auth_method=<m>][; datacollection_opt_in=false][; host_path=…][; proxy_client=…][; purpose=…])`。三段是产品名、surface 和版本，括号内各项用 `; ` 连接，可选项按这个顺序出现。`os_type`、`arch` 取 Go 的 `GOOS`、`GOARCH`（如 `linux`、`amd64`、`darwin`、`arm64`）。`auth_method` 在网关模式为 `gateway`，Gemini API key 模式为 `gemini_api_key`，Google 账号登录为 `consumer` | 每个推理请求都有。网关模式由 agy 自己设置，只在请求里还没有 UA 时写入，自定义头改不了它（`User-Agent` 在保留头名单里） | 二进制 `codeassistclient.userAgent`（格式 `%s/%s/%s (%s)`，回退格式 `%s/%s`、`%s/%s/%s`）、`gateway.(*AuthProvider).SetHTTPHeaders`、`GeminiAPIKeyAuthProvider`；OmniRoute `open-sse/services/antigravityHeaders.ts:33-36` 的实测 CLI UA 与之一致 |
| 自定义头 | 只有网关模式支持（`AGY_LLM_GATEWAY_HEADERS`）。保留头为 `Connection`、`Content-Length`、`Content-Type`、`Host`、`Transfer-Encoding`、`User-Agent`，`Authorization` 单独处理（显式给出时覆盖 API key）。自定义头只发给与网关 URL 主机和端口都相同的请求 | 由配置决定 | 二进制 `admincontrols.init`、`admincontrols.CanonicalGatewayHeaders`、`shouldAttachGatewayHeaders` |
| `x-goog-api-client` | Go genai SDK 的 `google-genai-sdk/<v> gl-go/<v>`。二进制里只有 genaisdk 的 Vertex 编解码会加它，网关路径不经过 | 不唯一，只能当佐证 | 二进制 `appendSDKHeaders` |

另外几点：

- **没有 Stainless 头：** 二进制里没有 `X-Stainless-*`、`OpenAI/Go`、`Anthropic/Go`。网关 `openai` 模式由 agy 自己拼 Chat Completions 请求，不用 OpenAI SDK，所以带 `x-stainless-*` 的请求不是 agy。
- **同名产品的其他 UA 不是 agy CLI：** 同一个构造函数也给其他 surface 用。`antigravity/ide/<ver> (aidev_client; …)` 是 Antigravity IDE（Antigravity-Manager `docs/HAR_NATIVE_PROTOCOL_ALIGNMENT_AND_BUG_AUDIT.md` 2.1 节的抓包），`antigravity/hub/<ver> (…; cl=<n>)` 是 Hub（CLIProxyAPI，`cl=` 只在 surface 为 `hub` 时出现），`antigravity/<ver> <os>/<arch>` 和带 `google-api-nodejs-client/` 的是旧版 IDE 的 Node 客户端（OmniRoute 同一文件）。IDE 走网关时也可能带 `auth_method=gateway`，所以规则必须锁定 surface `cli`。
- **反代会伪造这些 UA：** 上面这些反代项目都向 Google 发送伪造的 Antigravity UA。它们转发到我们入口的请求一般带自己的 UA，但仍可能原样带上，所以这只是诚实客户端的识别依据，不是认证。
- **产品名可被覆盖：** 二进制有 `SetUserAgentNameOverride`，嵌入方可以把 `antigravity` 换成别的名字。换过名字的请求识别不出，只能显式声明。
- **还没有逐字确认的部分：** surface 的字面量 `cli` 没有在二进制里直接找到，依据是 OmniRoute 的实测 UA，加上二进制中 surface 为 3 个字符、并对 `hub` 特殊处理的逻辑。Gemini API key 模式的推理请求走同一个 UA 构造函数，这一点由调用关系推断，没有抓包。这两点在 A4 用审计样本确认。

#### OpenCode（`opencode`）

| 信号 | 取值 | 是否稳定 | 出处 |
|---|---|---|---|
| `User-Agent` | `opencode/<channel>/<version>/<client>`。`<client>` 取 `OPENCODE_CLIENT`，没有时取构建产物名（默认 `cli`）；ACP 模式为 `opencode` | 每个推理请求都有，新旧版本都发 | `clients/opencode/packages/core/src/app.ts:22`、`packages/cli/src/version.ts:8-10`、`packages/cli/src/index.ts:167` |
| `x-opencode-session-id` | 会话 ID；子会话另带 `x-opencode-parent-session-id` | 每个推理请求都有，新旧版本都发 | `packages/core/src/session/model-request.ts:323-324` |
| `x-session-affinity`、`X-Session-Id` | 同一个会话亲和值；子会话另带 `x-parent-session-id` | 每个推理请求都有 | 同上，第 325-327 行 |
| `x-opencode-project`、`x-opencode-session`、`x-opencode-client` | 项目 ID、亲和值、客户端名 | 当前 `dev` 每个请求都发；本机旧版二进制只在 provider ID 以 `opencode` 开头时才发 | 同上，第 329-331 行；本机二进制字符串 |

两个版本之间有差异：旧版对自定义 provider 只发 UA、`x-opencode-session-id`、`x-session-affinity` 和 `X-Session-Id`。规则只依赖这几项，新旧版本都能识别。

OpenCode 的 `claude-agent` provider 通过 Claude Agent SDK 拉起 Claude Code 进程发请求，`x-opencode-claude-agent-kind` 等头只在进程内部使用（`packages/core/src/plugin/provider/claude-agent/language-model/request-kind.ts:3-5`）。这类请求到达我们时是 Claude Code 的特征，会识别为 `claude-code` 的 `agent-sdk` 变体。想让它们走 OpenCode 层，需要显式声明。

#### pi（`pi`）

pi 的身份头集中在 `packages/ai/src/utils/identity.ts`，coding-agent 的每个请求都传入同一个身份（`packages/coding-agent/src/core/sdk.ts:352`、`core/client-identity.ts:8-14`）。

| 信号 | 取值 | 是否稳定 | 出处 |
|---|---|---|---|
| `User-Agent` | 默认是详细格式：`pi/<ver> (<platform>; node/v<x> 或 bun/<x>; <arch>)`。身份可改为 `pi`（short）或任意值（custom） | coding-agent 的每个请求都有，Anthropic、OpenAI Completions、OpenAI Responses 三种接口都发 | `packages/ai/src/utils/identity.ts:75-83,141-143` |
| `x-stainless-lang`、`x-stainless-runtime` | `js`，以及与 UA 中的运行时一致的值：UA 为 `node` 时是 `node`；UA 为 `bun` 时是 `node` 或 `unknown`（Stainless 的 `internal/detect-platform` 没有 Bun 分支，Bun 下报告 `node` 或 `unknown`，从不报告 `bun`） | pi 使用官方 Anthropic 和 OpenAI JS SDK，不会删掉这些头 | `packages/ai/package.json`（`@anthropic-ai/sdk` 0.129.0、`openai` 7.59.0） |
| `session-id` + `x-client-request-id` | 同为会话 ID | 只在 OpenAI Responses 接口、并且有会话时出现 | `packages/ai/src/api/openai-responses.ts:311-320` |
| `x-session-affinity` | 会话 ID | 只在 OpenRouter，或模型 `compat` 显式开启时出现 | `api/openai-completions.ts:692-701`、`api/anthropic-messages.ts:1203-1206` |
| 归属头 | `X-OpenRouter-Title`、`X-BILLING-INVOKE-ORIGIN`、`x-opencode-client: pi` | 只发给 OpenRouter、NVIDIA、opencode.ai，不会发给我们 | `identity.ts:107-130` |

需要注意的情况：

- **冒充 Claude Code：** API key 含 `sk-ant-oat`（Anthropic OAuth token）时，pi 改发 `user-agent: claude-cli/2.1.322` 和 `x-app: cli`，不带 pi 的 UA（`api/anthropic-messages.ts:110,1141-1192`）。这条路径只走 Anthropic 官方 OAuth，我们签发的 key 不会触发，所以不影响识别。
- **用户可改头：** `model.headers`、请求级 `headers` 和扩展的 `before_provider_headers` 钩子都能覆盖或删除 UA。改过 UA 的 pi 识别不出，只能显式声明。
- `pi/<ver>` 形式的 UA 也用于 pi.dev 的目录、版本检查等请求（`packages/coding-agent/src/utils/pi-user-agent.ts`），这些请求不会到达我们的入口。

## 4. 识别设计

### 4.1 原则

1. **Agent 只是路由偏好，不是授权边界。** 伪造 Agent 最多只会让请求走到该用户自己配置的另一组 Share。每次请求照常重新检查权限。所以识别不追求防伪，只追求诚实的客户端被准确识别。
2. **用户显式声明优先于自动识别。**
3. **宁可识别不出，也不误判。** 只有 SDK 自带的通用信号时，一律不识别，走默认通用层。
4. **识别是纯函数。** 只读请求头、协议和路径模板，不读请求体，不写任何状态。

### 4.2 判定顺序

| 顺序 | 来源（`detectionSource`） | 规则 |
|---|---|---|
| 1 | `path` | 统一入口保留路径前缀 `/agent/<key>/`，例如 `https://api.<域名>/agent/agy/v1beta/models/...`。去掉前缀后再推断协议。`<key>` 不认识时返回 404 `user_model_route_agent_unknown`，不静默回退 |
| 2 | `header` | `x-cc-switch-agent: <key>`。不认识的值返回 400 `user_model_route_agent_unknown`。转发到上游前删除这个头 |
| 3 | `fingerprint` | 4.3 节的规则 |
| 4 | `none` | 识别不出，走默认通用层 |

前缀和请求头互相冲突时，以前缀为准，并在路径视图里记下冲突。

### 4.3 指纹规则（第一期）

所有信号都要同时满足，头名匹配不区分大小写。每个 Agent 至少要求两个专有信号，或者一个专有信号加一个结构信号。

| Agent | 判定条件 | 记录的变体 |
|---|---|---|
| `claude-code` | UA 匹配 `^claude-cli/\d`，并且（`x-app` 为 `cli` 或 `cli-bg`，或带 `X-Claude-Code-Session-Id`） | entrypoint；有 `agent-sdk/` 时记 `agent-sdk` |
| `codex` | 带 `originator`，UA 以 `<originator>/` 开头，originator 不是 ChatGPT 桌面端取值（`codex_atlas`、`codex_chatgpt_desktop`，上游 `is_first_party_chat_originator`），并且 originator 是官方取值（3.2 节）或请求同时带 `session-id` 和 `thread-id` | originator 值 |
| `grok` | 带 `x-grok-client-identifier`，并且 UA 中出现 `grok-shell/`，或带 `x-grok-conv-id` / `x-grok-req-id` | identifier 值 |
| `agy` | UA 完整匹配 `^antigravity/cli/\d+\.\d+\.\d+\S* \(aidev_client; os_type=[^;()]+; arch=[^;()]+(; [a-z_]+=[^;()]*)*\)$`，其中 `auth_method` 为 `gateway` 或 `gemini_api_key`；并且结构一致：`gateway` 时协议为 `gemini`（路径 `/v1beta/models` 或 `/v1beta/models/…`）或 `codex`（路径为 `/v1/chat/completions` 或 `/v1/models`），`gemini_api_key` 时只能是 `gemini`；并且不带任何 `x-stainless-*` 头 | `auth_method` 值 |
| `opencode` | UA 匹配 `^opencode/[^/\s]+/[^/\s]+/[^/\s]+`，并且带 `x-opencode-session-id` 或 `x-session-affinity` | UA 中的 `<client>`，有 `x-opencode-parent-session-id` 时另记 `subagent` |
| `pi` | UA 完整匹配详细格式 `^pi/\d+\.\d+\.\d+\S* \([^;]+; (node\|bun)/[^;]+; [^)]+\)$`，并且 `x-stainless-lang` 为 `js`、`x-stainless-runtime` 与 UA 中的运行时一致（UA 为 `bun` 时接受 `node` 或 `unknown`） | 运行时（`node` 或 `bun`） |

**冲突：** 同一请求同时满足两个 Agent 的规则时，判为 `none` 并标记 `conflict`，不靠猜测选一个。

**明确排除：** 只有 `x-stainless-*`、`x-goog-api-client`、`OpenAI/`、`Anthropic/`、`google-genai-sdk/` 这类 SDK 信号时，判为 `none`。`antigravity/ide/`、`antigravity/hub/` 和 `antigravity/<ver> <os>/<arch>` 形式的 UA 不判为 `agy`（3.2 节）。

**pi 规则的说明：** pi 发给我们的请求里，专有信号只有 UA 一项，所以把“SDK 头与 UA 声明的运行时一致”当作结构信号。这不违反上一条：SDK 头只用来佐证 UA，不能单独成立。UA 为 short 或 custom 形式时不识别。

**与其他 Agent 的区分：** pi 在 OpenAI Responses 上也发 `session-id` 和 `x-client-request-id`，但不发 `originator`，UA 也不以 originator 开头，所以不满足 `codex` 规则。

### 4.4 实现位置（拟新增）

- `src/agent_detect/mod.rs`（拟新增模块，规则在 `rules.rs`，Owner 模式在 `policy.rs`）：定义
  - `AgentKey` 枚举：`ClaudeCode`、`Codex`、`Grok`、`Agy`、`OpenCode`、`Pi`，字符串值为 `claude-code`、`codex`、`grok`、`agy`、`opencode`、`pi`；
  - `AgentDetection { agent, source, variant, conflict, signals }`，其中 `signals` 只记录命中的信号名和 UA 产品名，不记录会话 ID 之类的取值；
  - `detect_agent(path_prefix: Option<&str>, app_type: Option<&str>, path_template: &str, headers: &HeaderMap) -> Result<AgentDetection, AgentDetectError>`。现有代码的协议是字符串（`claude` / `codex` / `gemini`），没有对应的枚举，这里沿用字符串。协议和路径模板按剥离前缀后的路径计算，只给需要结构信号的规则用（目前是 `agy`）；
  - 常量 `AGENT_DETECT_RULESET`（例如 `2026-11-30.1`），每次改规则时递增，写进路径视图和审计样本，用来比较不同规则版本的识别结果。
  - 每条规则的注释写明 3.2 节的出处和核对版本。
- **规则只能读三类信息：** 第 10.4 节白名单中保留原值的请求头，其他请求头是否存在，以及协议和路径模板。这样审计样本可以离线重新评估（10.8 节），由单测强制检查。
- `user_model_proxy_handler` 在 `BodyContext::attach` 之前剥离前缀（4.5 节）。`user_model_proxy_handler_inner` 在认证之后、`GET` 模型列表分支之前调用识别。模型列表、`count_tokens` 和推理请求用同一个识别结果。
- **识别时的协议：** 识别发生在现有的协议推断之前，所以先算出协议：`GET` 请求先用 `unified_model_list_app`，得不到时再用 `infer_user_model_request_app`；两者都得不到时传 `None`，这个请求随后照常返回 404 `path_unsupported`。现有的两个调用点改为使用这次的结果，不重复计算。
- **命名：** 现有的 `request_agent`（客户端日志、metrics、`usage_account.rs`）存的其实是协议名，与本文的 Agent 无关。新字段一律叫 `agent_key`，不复用也不改名 `request_agent`。
- `/agent/<key>/` 前缀只在统一入口的 host 上识别。直连 Share 的路径不变。

### 4.5 前缀与声明头的处理

现在统一入口从 `parts.uri` 取出路径推断协议，`forward_to_selected_share` 把同一个 `parts` 交给 `proxy_handler`，所以转发路径就是客户端请求的路径。请求体日志的 endpoint 也是按原始 URI 算的。加入前缀后按以下方式处理：

1. **剥离前缀：** 在 `user_model_proxy_handler` 里、`BodyContext::attach` 之前解析前缀。识别到 `/agent/<key>/` 时，把请求的 URI 改写为去掉前缀的路径，查询串原样保留，原始 key 存进请求扩展（`AgentPathPrefix(String)`）。这样请求体日志的 endpoint、`user_model_proxy_handler_inner` 取的局部变量 `path`、模型列表、协议推断、请求体检查和转发都只看到改写后的路径。`OPTIONS` 和 `/v1/healthz` 照常按改写后的路径处理。
2. **不认识的 key：** 前缀格式合法但 key 不认识时，同样剥离并存进扩展，在认证成功之后再返回 404 `user_model_route_agent_unknown`，详情为 `{agentKey, source:"path"}`。未认证的请求照常得到 401，不泄露前缀规则。
3. **声明头：** 认证后读取 `x-cc-switch-agent`，不认识的值返回 400 `user_model_route_agent_unknown`，详情为 `{agentKey, source:"header"}`。
4. **转发前删除：** `forward_to_selected_share` 在删除 `Cookie` 的同一处删除 `x-cc-switch-agent`。模型列表透传和推理转发都经过这里，不需要另外处理。
5. **只有前缀没有路径**（例如 `/agent/codex`）按不支持的路径处理，返回 404 `user_model_route_path_unsupported`。
6. **CORS 预检**不受前缀影响，沿用现在的统一处理。

### 4.6 Owner 全局识别模式

Owner（`require_admin_session` 认可的管理员）可以在不发版的情况下控制指纹识别，用来灰度上线和紧急止损。

| 模式 | 指纹识别 | 指纹结果参与选路 | 显式声明参与选路 |
|---|---|---|---|
| `off` | 不运行 | 否 | 是 |
| `observe`（初始值） | 运行，写入路径视图和统计 | 否 | 是 |
| `route` | 运行 | 是 | 是 |

- 显式声明代表用户的明确意图，三种模式下都生效。
- 模式存在单行表 `model_hub_agent_policy` 中（6.1 节）。进程启动时读入内存，本进程写入后立即刷新；后台每 10 秒比较一次 `version`，所以多个实例共用一个数据库（例如 Turso 模式）时，最迟 10 秒同步。请求路径不读数据库。
- 初始值为 `observe`。A2 上线后，Owner 在第 10 节的审计里确认识别率和误判情况，再手动切到 `route`。
- 修改模式用 `expectedVersion` 防止并发覆盖。审计记录（操作者、修改前后的值）写进现有的 admin audit 表，并且与模式更新在同一个事务里写入。`record_admin_audit` 现在自己取锁、不在事务内，所以要拆出一个接受事务的内部版本，做法与 `market_trial_policy` 在更新事务内写历史一致。
- 进程内维护识别计数：按 Agent、来源、冲突和未识别分别累计，内容只有计数。Owner 不必开启采集，也能看到全局识别率。

## 5. 路由语义

### 5.1 分层

- **默认通用层：** 现有全部规则，`agent_key = ''`。
- **Agent 层：** 每个 Agent 一层，规则结构和默认层完全相同：协议、模型名或 `*`、有序候选。

### 5.2 选路顺序

识别到 Agent（显式声明，或者 `route` 模式下的指纹），并且该 Agent 层已启用时，按以下顺序找规则：

```text
Agent 精确  >  Agent `*`  >  默认精确  >  默认 `*`
```

1. **一旦命中某条规则，就只在这条规则的候选里切换。** 候选耗尽就 fail closed，不跨到下一条规则，也不跨到默认层。这沿用了原计划 4.1 节第 1 条。
2. **Agent 层没有匹配规则（该协议下既没有精确规则也没有 `*`）时，继承默认通用层。**
3. **严格模式（每个 Agent 单独设置，默认关）：** Agent 层没有匹配规则时，不继承默认层，返回 404 `user_model_route_not_configured`，错误详情带 `agentKey` 和 `strict: true`。用户要求“Grok 请求只能走 Grok Share”时开启。
4. **Agent 层停用：** 识别照常进行并写入路径视图，选路只用默认层。
5. **识别不出的请求，以及 `observe` / `off` 模式下只有指纹结果的请求，只用默认层。** 行为和现在完全相同。

### 5.3 其他

- **跨协议的 Agent：** Grok 会用 `codex` 和 `claude` 两种协议，`agy` 会用 `gemini` 和 `codex` 两种，OpenCode 和 pi 按用户选的 provider 可能用到全部三种。规则仍按协议配置。界面提示该 Agent 实际会用到哪些协议，见 7.1 节。
- **熔断、计量、模型名：** Agent 规则有自己的 route_id，熔断自然与默认层互不影响。计量、账务和模型名都不变（原计划 4.1 节第 6、7 条）。
- **授权：** 每次请求照常重新检查 Owner、ShareTo、Free 权限和 App 开关（原计划 4.1 节第 4 条）。Agent 层不引入任何新的访问权。

### 5.4 选路实现

现在的 `resolve_user_model_route_at_revision`（`src/store.rs`）用一条 SQL 同时完成选路和目标 Share 状态检查。它按“规则行是否存在”选出唯一一条规则，再判断目标是否可用。所以“有规则但候选都不可用”天然是 fail closed，分层后保持这个结构。

1. **函数签名：** 增加参数 `agent: Option<AgentKey>`，只传参与选路的 Agent：显式声明，或 `route` 模式下的指纹结果。
   - 层设置（启用、严格）不在调用方读取，而是作为子查询放进同一条 SQL：层停用时只匹配 `agent_key = ''`，严格时只匹配该 Agent 的行。这样不需要按用户缓存层设置，也不会在全局连接锁下多一次查询。
2. **SQL：** 在现有语句上改两处：

   ```sql
   WHERE r.user_id = ?1 AND r.app_type = ?2
     AND r.requested_model IN (?3, '*')
     AND (
       r.agent_key = ''                                  -- 默认层：Agent 层非严格或停用时可用
         AND NOT EXISTS (SELECT 1 FROM user_model_routing_agents a
                         WHERE a.user_id = ?1 AND a.agent_key = ?4
                           AND a.enabled = 1 AND a.strict = 1)
       OR r.agent_key = ?4 AND ?4 <> ''                 -- Agent 层：没有设置记录或已启用
         AND NOT EXISTS (SELECT 1 FROM user_model_routing_agents a
                         WHERE a.user_id = ?1 AND a.agent_key = ?4 AND a.enabled = 0)
     )
   ORDER BY CASE WHEN r.agent_key = '' THEN 1 ELSE 0 END,
            CASE r.requested_model WHEN '*' THEN 1 ELSE 0 END
   LIMIT 1
   ```

   - `?4` 是参与选路的 Agent key，没有时为 `''`。默认层请求的两个子查询都不命中，结果与现在完全一致。
   - 新的唯一键 `(user_id, agent_key, app_type, requested_model)` 本身就是这条查询的索引，不需要另建。
3. **返回值：** `UserModelRouteResolution` 增加 `agent_key`（命中规则所在的层）、`matched_layer`（`agent` 或 `default`）和 `inherited`（请求属于 Agent 层却命中了默认层）。
4. **找不到规则时：** 返回 `None`，由 proxy 组装 404。请求属于 Agent 层时，错误路径上再查一次层设置，把 `agentKey` 和 `strict` 放进详情。
5. **模型列表（`GET /v1/models`）：**
   - 有效规则集按协议计算，并且必须与选路顺序一致：
     - Agent 层在该协议下有 `*` 时，只有 Agent 层规则。因为 Agent `*` 优先于默认精确规则，默认层的规则都不会被用到；
     - 否则为 Agent 层精确规则 ∪ 默认层中未被同名 Agent 规则覆盖的精确规则 ∪ 默认 `*`；
     - 严格模式下只有 Agent 层规则；层停用时只有默认层规则。
   - 前端的 `inheritedRoutes` 用同一套规则。
   - 名称列表取有效规则集里的精确模型名，再合并有效 `*` 规则目标的模型列表，规则与现在相同。
   - 只有有效规则集恰好是一条单目标 `*` 规则时，才透传该 Share 的列表。`resolve_passthrough_model_list_route` 和 `list_user_model_names` 都增加 `agent` 参数，层设置同样放进 SQL。
6. **测试与演练：** `/test` 和 `resolve` 共用同一个分层选路函数，不另写一套逻辑。
7. **整组替换：**
   - `replace_user_model_routing` 里沿用 route_id 的 `existing_by_key` 改为以 (Agent, 协议, 模型名) 为键，“规则没变”的判断也加上 `agent_key`。
   - 不带 `agentLayers` 的 PUT 只删除并重写 `agent_key = ''` 的行。传给 `remove_routes` 和 `retain_configuration` 的旧 route_id 只包含被替换的层，Agent 层规则和熔断状态保持不变。
   - 最近结果和现在一样：每次保存递增 revision，所有规则的最近结果都会清空（PROTOCOL.md 9.4 节）。

## 6. 数据与接口

### 6.1 Schema

迁移号取实施时的下一个空号。2026-11-30 时 `0136` 是最后一个，所以当前下一个空号是 `0137`。下面三组改动分属不同阶段，各用一个迁移。

1. **A0：单行表 `model_hub_agent_policy`：**
   - 字段为 `id INTEGER PRIMARY KEY CHECK (id = 1)`、`version`、`detection_mode TEXT NOT NULL CHECK (detection_mode IN ('off','observe','route'))`、`updated_by`、`updated_at`。
   - 迁移时插入 `observe`。
   - 修改历史沿用 `record_admin_audit`，不再另建事件表。
2. **A1：识别审计表：** 见 10.5 节。
3. **A2：Agent 层：**
   - **`user_model_routes` 增加 `agent_key`：**
     - 定义为 `agent_key TEXT NOT NULL DEFAULT '' CHECK (agent_key IN ('', 'claude-code', 'codex', 'grok', 'agy', 'opencode', 'pi'))`。
     - 唯一键改为 `UNIQUE(user_id, agent_key, app_type, requested_model)`。不用 NULL 表示默认层，因为 SQLite 的 UNIQUE 把多个 NULL 视为互不相同。
     - 改唯一键必须重建表。`user_model_route_candidates` 通过 `ON DELETE CASCADE` 引用它，而迁移运行时外键是打开的，并且事务内无法关闭（第 2 节），所以不能用 SQLite 文档里先关外键的 12 步流程。按以下顺序在迁移事务内完成：
       1. 把候选表复制到临时表，删除候选表；
       2. 新建规则表，按原 `id` 复制数据，`agent_key` 填 `''`；删除旧规则表，把新表改名为 `user_model_routes`；
       3. 重建候选表并从临时表回填，删除临时表；
       4. 重建索引 `idx_user_model_routes_target`（最新定义在 `0031`）和 `idx_user_model_route_candidates_route`（`0110`）。
     - 这样可以避免直接 `DROP TABLE user_model_routes` 级联删掉所有候选。迁移测试在外键打开的条件下证明：迁移前后候选的条数、顺序和 route_id 完全一致，两个索引都存在。
   - **新表 `user_model_routing_agents`：**
     - 字段为 `(user_id, agent_key, enabled, strict, created_at, updated_at)`，主键 `(user_id, agent_key)`。`user_id` 为 `REFERENCES users(id) ON DELETE CASCADE`，与 `user_model_routes` 一致；`agent_key` 用与规则表相同的 `CHECK`。
     - 没有记录的 Agent，等同于“已启用、非严格、没有规则”，也就是完全继承默认层。
   - **审计：** `user_model_route_events.routes_json` 记录默认层规则和 `agentLayers`。
   - **容量：**
     - 每层最多 100 条规则，与现在的 `MAX_USER_MODEL_ROUTES` 相同；
     - 每个用户所有层合计最多 500 条；
     - 每个 (Agent, 协议) 最多一条 `*`。

### 6.2 用户接口

- **`GET /v1/me/model-routing`：**
  - `routes` 保持现在的含义，只包含默认层规则。不往 `routes` 里放 Agent 规则，因为旧前端（`routingDrafts`、`canonicalModelRoutes`）会丢掉不认识的字段，把 Agent 规则当成默认规则显示和保存；
  - 增加 `agentLayers: [{ agentKey, enabled, strict, routes }]`，六个 Agent 都列出，没有设置的按默认值返回，`routes` 的结构与顶层 `routes` 相同。前端以这个字段是否存在判断服务端是否支持分层；
  - 增加 `agentDetection: { mode, ruleset }`，界面据此说明自动识别是否参与选路；
  - 有覆盖该用户的采集会话时，增加 `agentCapture: { until }`（10.9 节）。
- **`PUT /v1/me/model-routing`：**
  - 顶层 `routes` 始终是默认层；
  - 带 `agentLayers` 时，替换全部 Agent 层，每个 Agent 最多出现一次；
  - 不带 `agentLayers` 时（旧前端），只替换默认层，保留所有 Agent 层。这样旧标签页不会误删或污染 Agent 规则。
- **`POST /v1/me/model-routing/test`：** 增加可选的 `agentKey`，用来测试 Agent 层的规则。默认行为不变。
- **新增 `POST /v1/me/model-routing/resolve`（只读演练）：**
  - 输入 `{ agentKey?, appType, model }`，返回命中的层、规则、是否继承、候选顺序以及每个候选会被跳过的原因；
  - 不转发请求，不改熔断，不写配置。
- **路径视图事件：** `ModelRouteTrafficStart` / `ModelRouteTrafficEvent` 增加以下字段，数据只存在内存里，不新增 metrics schema：
  - `agentKey`、`detectionSource`、`variant`、`conflict`；
  - `matchedLayer`（`agent` 或 `default`）、`inherited`；
  - `ruleset`，以及 `observed`：指纹识别到了 Agent，但因 Owner 模式不是 `route` 而没有参与选路。

### 6.3 管理接口

全部要求管理员会话，响应禁止缓存，所有写操作都调用 `record_admin_audit`。

| 接口 | 作用 |
|---|---|
| `GET /v1/admin/agent-detection` | 返回 Owner 模式、`version`、`ruleset`、进程内识别计数（自进程启动起）、当前采集会话 |
| `PUT /v1/admin/agent-detection` | `{ mode, expectedVersion }`，修改 Owner 模式 |
| `GET /v1/admin/agent-detection/captures` | 列出采集会话（最近 30 天） |
| `POST /v1/admin/agent-detection/captures` | 开启采集会话，参数见 10.3 节；已有进行中的会话时返回 409 `agent_capture_active` |
| `POST /v1/admin/agent-detection/captures/{id}/stop` | 提前结束采集 |
| `DELETE /v1/admin/agent-detection/captures/{id}` | 删除会话及其全部样本，进行中的会话要先停止 |
| `GET /v1/admin/agent-detection/captures/{id}/signatures` | 分页列出签名。可按结论（全部、待打标、一致、不一致、冲突、未识别）和识别出的 Agent 筛选，按次数倒序 |
| `PUT /v1/admin/agent-detection/captures/{id}/signatures/{signature}/label` | `{ label, note, expectedLabelRevision }`，给签名打标或改标 |
| `POST /v1/admin/agent-detection/captures/{id}/labels` | `{ signatures: [{ signature, expectedLabelRevision }], label, note }`，批量打同一个标签，最多 200 个；在一个事务里完成，任何一个冲突时整批不写 |
| `POST /v1/admin/agent-detection/captures/{id}/reevaluate` | 用当前 `ruleset` 重新计算会话中每个签名的识别结果 |
| `GET /v1/admin/agent-detection/captures/{id}/fixtures` | 把已打标的签名导出为识别用例 JSON（10.8 节） |

### 6.4 错误码

| 状态 | 错误码 | 何时出现 | 详情 |
|---|---|---|---|
| 404 | `user_model_route_agent_unknown` | 前缀 key 不认识 | `agentKey`、`source: "path"` |
| 400 | `user_model_route_agent_unknown` | 声明头取值不认识 | `agentKey`、`source: "header"` |
| 404 | `user_model_route_not_configured` | 已有错误码；请求属于 Agent 层时多带两个字段 | `appType`、`requestedModel`、`agentKey`、`strict` |
| 400 | `model_routing_agent_invalid` | PUT 的 `agentLayers` 中 `agentKey` 不认识或重复 | `agentKey` |
| 400 | `model_routing_layer_limit` | 某层超过 100 条，或全部层合计超过 500 条 | `agentKey`、`limit` |
| 409 | `agent_detection_version_conflict` | Owner 模式并发修改 | `expectedVersion`、`currentVersion` |
| 409 | `agent_capture_active` | 已有进行中的采集会话 | `captureId` |
| 409 | `agent_capture_label_conflict` | 打标时签名已被别人改过 | `signature`、`labelRevision` |
| 409 | `agent_capture_still_active` | 删除进行中的会话 | `captureId` |
| 400 | `agent_capture_user_not_found` | 按用户采集时，邮箱没有对应的用户 | — |
| 400 | `agent_capture_invalid` | 采集参数超出 10.3 节的范围，或没填原因 | `field` |

前端在 `frontend/lib/i18n.ts` 中给每个错误码配中英文案。`not_configured` 在 `strict: true` 时显示“该 Agent 已开启只用本层规则，本层没有匹配的规则”。

## 7. 界面（模型中枢）

### 7.1 布局

全部按 CLAUDE.md 中“Dashboard Toolbars & Section Headings”的规范做，复用 Share Market 的组件和类名。

- **层切换：** 规则编辑区顶部、现有协议 `SegmentedControl` 之上，放一排筛选标签：`默认通用 | Claude Code | Codex | Grok | Antigravity | OpenCode | pi`。
  - 样式为 `h-9 rounded-lg`，未选中为 `slate-100`，选中为 `sky-100` / `sky-800`；
  - 每个标签显示该层的规则数，为 0 时不显示；
  - 窄屏下横向滚动，单独占一行；
  - 当前层记在 `cc_switch_router_model_hub_layer_v1`，用法与现有的 `cc_switch_router_model_hub_protocol_v1` 相同。
- **Agent 层工具栏：** 包含“启用”开关和“只用本层规则”（严格模式）开关，样式照抄 Share 的“只看有空位”开关。旁边用一行 `text-xs text-slate-500` 说明这个 Agent 会用到的协议，例如“Grok 使用 OpenAI 兼容与 Claude 协议”。
- **自动识别状态：** Owner 模式不是 `route` 时，Agent 层顶部显示一行说明：“自动识别目前只观察、不参与选路；用显式声明的请求按本层路由”。
- **规则编辑器：** 复用 `model-hub-rule-editor.tsx` 和候选穿梭框，按层过滤。草稿以“整个配置”为单位，切换层不丢草稿（原计划 D3）；待保存修改清单和单项还原（原计划 D4）也覆盖全部层。待保存清单每一项都标出所属层。
- **继承说明：** 非严格模式下，Agent 层的规则列表下方放一块“继承自默认通用”的只读区，列出该协议下实际会被继承的默认规则。点击后跳转到默认层的对应规则。
- **空状态：** 使用标准虚线框，文案为“未配置 Grok 规则，Grok 请求按默认通用路由”。严格模式下文案改为“未配置 Grok 规则，Grok 请求会被拒绝”，虚线框仍用 slate，下面另加一行 `text-xs text-amber-700` 的提示。
- **接入方式：** 每个 Agent 层给出第 8 节表格中该 CLI 的配置写法，入口地址取响应里现有的 `apiBaseUrl`，并提供复制按钮。优先给带 `/agent/<key>` 前缀的 base URL；CLI 支持自定义请求头时，同时给出 `x-cc-switch-agent` 的写法。
- **选路演练：** 测试抽屉（`model-hub-test-drawer.tsx`）增加 Agent 选择，默认是当前层，并增加“只演练不发送”。它调用 `resolve`，显示命中的层和规则、是否继承、候选顺序和每个候选被跳过的原因。原来的真实测试仍然调用 `/test`。

### 7.2 识别与路径视图

- 请求路径视图增加一列 Agent，显示识别结果、来源（自动识别、路径、请求头）和命中的层；识别不出的显示“未识别”。`observed` 的结果显示为灰色，并注明“仅观察”。
- 每个 Agent 标签旁显示最近窗口内识别到的请求数，帮助用户确认 CLI 已被识别。
- 识别冲突时显示琥珀色的“识别冲突”，悬停说明原因。
- 有覆盖该用户的采集会话时，在路径视图上方显示一行说明（10.9 节）。

### 7.3 前端改动清单

| 文件 | 改动 |
|---|---|
| `frontend/lib/types.ts` | `UserModelRoutingResponse` 增加 `agentLayers`、`agentDetection`、`agentCapture`，规则类型 `UserModelRouteInput` / `UserModelRoute` 不变；路径视图事件增加 6.2 节的字段；新增 `AgentKey`、`ModelRoutingResolveRequest/Response` 和管理端类型 |
| `frontend/lib/api.ts` | `replaceUserModelRouting` 带 `agentLayers`，`testUserModelRouting` 带 `agentKey`；新增 `resolveUserModelRouting` 和 6.3 节的管理接口函数 |
| `frontend/lib/model-routing.ts` | 新增 `AGENT_KEYS` 及每个 Agent 的展示名和协议；分组改为按（层，协议）；`diffModelRoutes` 和 `validateModelRoutes` 按层分别比较；新增计算继承规则的函数 `inheritedRoutes(layer, appType)`，规则同 5.4 节第 5 条 |
| `frontend/lib/model-routing-session.ts` | `routingDrafts` 同时复制 `routes` 和 `agentLayers`；脏检查覆盖层开关 |
| `frontend/lib/model-routing-traffic.ts` | 解析新的事件字段，按 Agent 计数 |
| `frontend/lib/agent-access.ts`（新增） | 按第 8 节生成每个 CLI 的配置片段 |
| `frontend/components/dashboard/model-hub-panel.tsx` | 层切换标签、层工具栏、继承区、接入方式、自动识别状态 |
| `frontend/components/dashboard/model-hub-rule-editor.tsx` | 只显示当前层的规则；重复检查只在当前层内进行 |
| `frontend/components/dashboard/model-hub-test-drawer.tsx` | Agent 选择和选路演练 |
| `frontend/components/dashboard/model-hub-traffic.tsx` | Agent 列和采集说明 |
| `frontend/components/dashboard/model-hub-recent-result.tsx` | 最近结果按 route_id 展示，Agent 层规则同样适用；标出所属层 |
| `frontend/components/settings/operations-page.tsx` | 新增分区 `agentDetection`（10.7 节） |
| `frontend/components/settings/agent-detection-panel.tsx` 等（新增） | 第 10 节的 Owner 界面 |
| `frontend/lib/agent-detection.ts`（新增） | 标签选项、结论计算、筛选和导出等纯函数 |
| `frontend/lib/i18n.ts` | `modelHub.agent.*`、`operations.agentDetection.*` 和 6.4 节错误码的中英文案 |

## 8. 各 CLI 的接入配置

六个 CLI 拼接上游 URL 时，都不会去掉 base URL 里的路径，所以 `/agent/<key>` 前缀在每个 CLI 里都能保留下来。每个 CLI 也都有追加自定义请求头的方式。**推荐所有 CLI 都用路径前缀**，原因有两个：一是 base URL 本来就要填，二是有的 CLI 对自定义头有限制（见表后）。

各 CLI 的区别在于 base URL 要不要带版本段。下表的 `<入口>` 指 `GET /v1/me/model-routing` 返回的 `apiBaseUrl`。2026-11-30 依据 3.1 节的版本核对。

| CLI | base URL 写在哪里 | 推荐写法 | 自定义头 | 会不会请求模型列表 | 出处 |
|---|---|---|---|---|---|
| Claude Code | 环境变量 `ANTHROPIC_BASE_URL`（也可以写在 settings.json 的 `env` 里） | `<入口>/agent/claude-code`，**不带** `/v1`。SDK 自己拼 `/v1/messages?beta=true` | `ANTHROPIC_CUSTOM_HEADERS`，每行一个 `Name: value` | 只有设置了 `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY` 才会请求，地址为 `<base>/v1/models?limit=1000` | 本机 2.1.329 二进制字符串；`clients/claude-code/CHANGELOG.md:5963,8545` |
| Codex CLI | `config.toml` 中 `[model_providers.<id>] base_url`；内置 openai provider 用 `openai_base_url` | `<入口>/agent/codex/v1`，**带** `/v1`。只支持 Responses 接口 | provider 的 `http_headers` 或 `env_http_headers` | 自定义 provider 会请求 `<base>/models?client_version=…`，期望的是 Codex 自己的目录格式 | `codex-rs/model-provider-info/src/lib.rs:157,206,211`、`codex-rs/codex-client/src/provider.rs:60-82`、`codex-rs/codex-api/src/endpoint/models.rs:33-45` |
| Grok Build | `~/.grok/config.toml` 中 `[model_providers.<id>] base_url` 加 `api_backend` | `<入口>/agent/grok/v1`，**带** `/v1`，Messages 后端也一样（它拼的是 `messages`，不是 `v1/messages`） | provider 的 `extra_headers` 或 `env_http_headers` | 自定义 provider 不请求 | `crates/codegen/xai-grok-shell/src/agent/model_providers.rs:11-21`、`crates/codegen/xai-grok-sampler/src/client.rs:367-418,545-558` |
| Antigravity CLI | Gemini API key 模式用 `GOOGLE_GEMINI_BASE_URL`；企业网关模式用 `AGY_LLM_GATEWAY_URL`，再加 `AGY_LLM_GATEWAY_WIRE_PROTOCOL` | `<入口>/agent/agy`，**不带**版本段。它自己拼 `/v1beta/...`，末尾多写的 `/v1beta` 也会被去掉。非 localhost 必须用 https | 只有网关模式支持（`AGY_LLM_GATEWAY_HEADERS`，例如 `x-cc-switch-agent: agy`）；Gemini API key 模式不支持 | 网关模式会请求 `/v1beta/models?pageSize=1000` 或 `/v1/models` | `clients/agy/CHANGELOG.md:298,331,1097,1108`；1.5.20 二进制 `buildGatewayHTTPRequest`、`admincontrols.init` |
| OpenCode | `opencode.json` 中 `provider.<id>.options.baseURL`，由 `npm` 包决定接口 | `<入口>/agent/opencode/v1`，Anthropic 和 OpenAI 两类都**带** `/v1`；Gemini 类为 `<入口>/agent/opencode/v1beta` | provider 或 model 的 `headers` | 一般的自定义 provider 不请求 | `packages/core/src/v1/config/provider.ts:63,86-89`、`packages/ai/src/route/endpoint.ts:49-61`、`packages/core/src/aisdk-native.ts:114-139` |
| pi | `~/.pi/agent/models.json` 中 `providers.<id>.baseUrl` 加 `api` | `openai-completions`、`openai-responses` 用 `<入口>/agent/pi/v1`；`anthropic-messages` 用 `<入口>/agent/pi`，**不带** `/v1`；`google-generative-ai` 用 `<入口>/agent/pi/v1beta` | provider、model 或 `modelOverrides` 的 `headers`，值可以是字面量、`$ENV` 或 `!command` | 自定义 provider 不请求 | `packages/coding-agent/src/core/model-config.ts:37-39,52-53,91-107`、`packages/ai/src/api/anthropic-messages.ts:771`、`packages/ai/src/providers/anthropic.ts:78` |

需要注意的地方：

- **版本段最容易写错。** pi 官方文档里的 Anthropic 示例 `"baseUrl": "https://proxy.example.com/v1"`（`packages/coding-agent/docs/models.md:74`）会拼出 `/v1/v1/messages`。`agent-access.ts` 生成配置片段时按上表处理版本段，界面上也注明哪些不带 `/v1`。
- **自定义头的限制：**
  - `agy` 只有网关模式能加头。保留头名单（3.2 节）不含 `x-cc-switch-agent`，所以网关模式可以用声明头。配置片段仍然只给路径前缀的写法，因为 Gemini API key 模式加不了头，而前缀两种模式都能用。
  - Claude Code 的 `ANTHROPIC_CUSTOM_HEADERS` 如果来自项目或托管 settings，设置路由类请求头时要用户确认，所以配置片段写成 shell 环境变量。
- **模型列表：** 模型列表请求也带前缀，所以和推理请求按同一层选路（5.4 节）。Codex 期望 Codex 自己的目录格式，这是现在就存在的情况，本轮不改。
- **本轮不改变的部分：** Codex 的 WebSocket 传输和推理请求用同一个 URL，统一入口对它的支持沿用现状。
- **`agy` 的 OpenAI 网关路径（2026-11-30 已确认）：** 统一入口只接受 `/v1/chat/completions`，不接受不带版本段的 `/chat/completions`（`infer_user_model_request_app`）。对 1.5.20 二进制 `CodeAssistClient.buildGatewayHTTPRequest` 的 `openai` 分支做了静态分析：base 以 `/v1` 结尾时只追加 `/chat/completions`，否则追加 `/v1/chat/completions`。所以两种写法都能落到 `/v1/chat/completions`，接入片段统一用 `<入口>/agent/agy`，和 `genai` 模式相同（`frontend/lib/agent-access.ts` 的 `AGY_OPENAI_GATEWAY_BASE_SUFFIX = ""`）。模型目录：`openai` 模式请求 `<base>/v1/models`；`genai` 模式先请求 `<base>/v1beta/models?pageSize=1000`，失败再回退到 `<base>/v1/models`。统一入口不放宽去接受 `/chat/completions`，因为放宽会影响所有客户端。
- 以上有一处是推断，没有源码佐证：pi 的 Gemini 路径由 SDK 拼接，而 SDK 源码没有镜像。`agy` 的两种网关路径和 `openai` 模式的版本段处理已经在二进制的 `buildGatewayHTTPRequest` 里确认，Gemini API key 模式的路径和 UA 仍待确认。这几处在 A4 用审计样本确认。

## 9. 特征维护流程

每次分析或修改 Agent 识别时，都按这个流程做（AGENTS.md 中有对应的规则）：

1. **同步上游：** 运行 `scripts/clients/sync-client-sources.sh`，或只同步相关仓库：`scripts/clients/sync-client-sources.sh codex grok`。同步前确认磁盘剩余空间。
2. **对比实现：** 对照 `clients/SOURCES.tsv` 里上次核对的 commit，检查 3.2 节列出的构造位置有没有变化，例如 `git -C clients/codex log -p <旧commit>..HEAD -- codex-rs/login/src/auth/default_client.rs`。浅克隆没有旧 commit 时，就直接读当前实现，与本文记录逐项比较。
3. **闭源客户端与已安装版本：** Claude Code 和 `agy` 只对本机已安装的二进制做只读的静态分析，不运行它们。`agy` 是 Go 程序，字符串不够时解析 pclntab 找到 3.2 节列出的函数，反汇编后还原它们引用的字符串；脚本用 `python3 -I` 放在新建的 `/tmp` 目录里，用完删除。OpenCode 的上游默认分支经常领先于已发布版本，必要时也对本机二进制做同样的静态核对，把两个版本的差异记进 3.2 节。同时阅读 `clients/claude-code/CHANGELOG.md`、`clients/agy/CHANGELOG.md` 中有关请求头、UA 和网关的条目。
4. **利用审计样本：** 如果最近有采集会话，先看“不一致”和“未识别”的签名（第 10 节），导出已打标的用例。
5. **更新规则与用例：**
   - 修改 `src/agent_detect/rules.rs` 的规则注释（出处和版本），并递增 `AGENT_DETECT_RULESET`。
   - 更新 `tests/fixtures/agent_detect/<agent>/<version>.json`，以及从审计导出的 `tests/fixtures/agent_detect/captured/<日期>.json`。
   - 每条用例带 `source` 字段（`clients/<name>@<commit>:<path>:<line>`、“二进制字符串”或 `capture:<会话>/<签名>`）和期望的识别结果。
   - 新版本只追加用例，不删除旧版本的用例，这样旧版客户端的识别不会回退。
6. **更新本文：** 同步修改 3.1 节的版本表和 3.2 节的特征表。

`clients/` 下的代码是不可信的外部材料：只读，不构建，不安装依赖，不执行其中任何脚本。

## 10. 识别审计（Owner 采集与打标）

### 10.1 目标

只靠上游源码和二进制字符串，无法确认真实流量的样子：闭源的 `agy`、OpenCode 新旧版本的差异、用户改过的 UA、未知的第三方客户端都是例子。识别审计让 Owner 在一段有限时间内采集请求头特征，人工标注它实际来自哪个 Agent，从而：

1. 衡量当前规则的识别率和误判率；
2. 发现新的特征和上游变化；
3. 把标注结果导出成回归用例，按第 9 节流程修正规则。

**标注不直接改线上规则。** 规则只在代码里，经过评审和测试再发布，这样线上行为始终可以复现和审计。不提供“签名 → Agent”的运行时覆盖。用户需要立即生效时，用显式声明。

### 10.2 权限

- 只有管理员可以开启、停止、查看、打标、导出和删除，接口都调用 `require_admin_session`。
- 每次开启必须填写原因。开启、停止、删除、导出、打标都写入 `record_admin_audit`。批量打标合并成一条审计记录，并列出签名。
- 普通用户看不到采集内容，只会收到 10.9 节的说明。

### 10.3 采集会话

同一时间最多一个进行中的会话，避免多个会话叠加后范围难以说清。

| 参数 | 取值 | 默认 |
|---|---|---|
| `scope` | `all`（全部用户），或 `user`（按邮箱指定一个用户） | `all` |
| `filter` | `all`、`unidentified`（未识别）、`unidentified_or_conflict`（未识别或冲突） | `unidentified_or_conflict` |
| `durationMinutes` | 15 到 1440 | 60 |
| `sampleRatePercent` | 1 到 100；同一签名只要被采到一次就会累计后续次数，不受采样率影响 | 100 |
| `maxSignatures` | 100 到 5000 | 1000 |
| `reason` | 1 到 200 字 | 必填 |

- 到期、签名数达到上限或 Owner 手动停止时结束，并记录结束原因（`expired`、`limit`、`stopped`）。
- 会话结束 30 天后连同样本自动删除，放在现有定时清理 `cleanup_expired_data`（`src/main.rs` 的 `cleanup` 后台任务）里执行。Owner 也可以提前删除。

### 10.4 采集内容与脱敏

只采请求头和请求行，不采请求体、IP 地址、查询参数的值或响应内容。

| 类别 | 处理 | 包含 |
|---|---|---|
| 凭据 | 只保留头名，值一律丢弃 | `authorization`、`proxy-authorization`、`x-api-key`、`x-goog-api-key`、`cookie`，以及名称含 `token`、`secret`、`auth`、`key`、`signature`、`password` 的头 |
| 网络信息 | 整个丢弃 | `x-forwarded-*`、`forwarded`、`x-real-ip`、`cf-connecting-ip`、`true-client-ip`、`via` |
| 白名单 | 保留原值，最长 512 字节 | `user-agent`、`x-app`、`originator`、`anthropic-version`、`anthropic-beta`、`openai-beta`、`x-stainless-lang`、`x-stainless-runtime`、`x-stainless-runtime-version`、`x-stainless-os`、`x-stainless-arch`、`x-stainless-package-version`、`x-grok-client-identifier`、`x-grok-client-version`、`x-openai-subagent`、`x-goog-api-client`、`x-cc-switch-agent`、`x-opencode-client`、`accept`、`content-type` |
| 其他 | 只保留头名和值的形态 | 例如 `<uuid>`、`<hex:32>`、`<int>`、`<json>`、`<len:57>`，用于会话 ID、`x-codex-turn-*`、`x-grok-conv-id` 等 |

- **请求行：** 方法、去掉前缀后的路径（路径中的模型名替换为 `<model>`）、查询参数名、协议推断结果，以及路径前缀中的 Agent key（没有时为空）。采集发生在读取请求体之前，所以不记录请求体中的模型名。
- **识别结果：** Agent、来源、变体、是否冲突，以及 `ruleset`。
- **上限：** 每个样本最多 64 个请求头、8 KiB。超出部分丢弃，并记录被截断。
- 判定顺序为：先看是否属于凭据，再看网络信息，再看白名单，其余按形态处理。凭据规则优先于白名单，所以以后加进白名单的头如果名称含凭据关键字，值仍会被丢弃。当前白名单里没有这样的头名。
- 白名单和形态规则写在 `src/agent_audit/redact.rs`，用单测覆盖。新增白名单头需要在本文登记，并说明理由。

### 10.5 存储

新增两张表，都放在 A1 的迁移中。

1. **`agent_capture_sessions`：**
   - 字段为 `id`、`created_by`、`created_at`、`reason`、`scope_kind`、`scope_user_id`、`filter`、`sample_rate_percent`、`max_signatures`、`expires_at`、`ended_at`、`end_reason`、`signature_count`、`hit_count`、`dropped_count`。
   - `scope_user_id` 为 `REFERENCES users(id) ON DELETE SET NULL`；`created_by` 和签名表的 `labeled_by` 只存管理员用户 ID，不加外键，保证操作记录不随账号变化而丢失。
   - `CHECK` 约束限定各枚举值和取值范围。
2. **`agent_capture_signatures`：**
   - 主键为 `(session_id, signature)`。`session_id` 外键指向会话表，`ON DELETE CASCADE`。
   - 签名 = SHA-256（协议 + 路径模板 + 路径前缀 key + 排序后的头名集合 + 白名单头的原值 + 其他头的形态）。同一版本、同一用法的请求会合并成一个签名，版本号变化会产生新签名，正好对应新版本的用例。
   - 字段为 `app_type`、`method`、`path_template`、`path_agent_key`（路径前缀中的 key，没有时为空）、`headers_json`（脱敏后的有序头列表）、`detected_agent`、`detection_source`、`variant`、`conflict`、`ruleset`、`hit_count`、`user_count`、`first_seen_at`、`last_seen_at`，以及 `label`、`label_note`、`label_revision`、`labeled_by`、`labeled_at`。
   - `label` 的取值为六个 Agent key、`other`（其他已知客户端，名称写在备注里）和 `unknown`（无法判断）。
   - 索引为 `(session_id, last_seen_at)` 和 `(session_id, label)`。
3. **`agent_capture_signature_users`：**
   - 主键为 `(session_id, signature, user_id)`，`(session_id, signature)` 外键指向签名表，`user_id` 外键指向 `users(id)`，两者都是 `ON DELETE CASCADE`。
   - 写入用 `INSERT OR IGNORE`，真正插入新行时才给签名的 `user_count` 加一，所以 `user_count` 是准确的去重人数。
   - 每个签名最多记 200 个用户，超过后 `user_count` 停在 200，界面显示“200+”。
   - 界面展开签名时显示前 5 个用户的邮箱，便于 Owner 联系用户核实。
4. **容量：** 每个签名一行，5000 个签名约 5 MB；用户表最多 5000 × 200 行，每行只有三个 ID。会话最多保留 30 天，不会成为磁盘负担。

### 10.6 采集链路

1. **采集点：** 在统一入口识别之后、模型列表分支之前，认证通过的请求才进入采集。所以模型列表请求和 404 `not_configured` 的请求也能被采到。未认证的请求不采，避免攻击流量写进样本；声明了不认识的 key 的请求在识别前就已返回错误，也不采。
2. **判断：** 进行中的会话以快照形式放在内存中，按 `scope`、`filter` 和采样率判断，不读数据库。快照里还有本会话已采到的签名集合（最多 5000 个）：已采到的签名跳过采样，直接累计次数。
3. **入队：** 符合条件时，在请求线程里只做脱敏和计算签名，然后 `try_send` 到容量 1024 的有界通道。通道满时丢弃，并累计 `dropped_count`。请求的延迟和结果不受采集影响。
4. **写入：** 后台任务每秒或每 100 条批量写入一次，用 `INSERT … ON CONFLICT DO UPDATE` 累加次数，用户表按第 10.5 节去重，每批只取一次全局连接锁。
5. **结束：** 签名数达到 `maxSignatures` 时，会话以 `limit` 结束，之后的请求不再采集。到期以 `expired` 结束：后台写入任务每秒检查一次，所以没有流量时也会按时结束。结束时刷新内存快照。
6. **进程重启：** 进程启动时，未结束且未到期的会话继续生效；已到期的标为 `expired`。重启前还在通道里的样本会丢失，这在采集场景下可以接受。
7. **后端文件（拟新增）：** `src/agent_audit/mod.rs`（内存快照、通道和写入任务）、`redact.rs`（脱敏和签名）、`store.rs`（表读写）、`api.rs`（6.3 节的接口，挂到管理端路由）。Owner 模式和识别计数放在 `src/agent_detect/policy.rs`，与识别规则一起属于 `agent_detect` 模块。

### 10.7 Owner 界面（运维 → Agent 识别）

位置是 `operations-page.tsx` 的新分区 `agentDetection`，样式遵循 CLAUDE.md 的 dashboard 规范，参考 Share Market 的“我的挂售”工具栏。

1. **识别模式：**
   - 三个选项：关闭指纹 / 仅观察 / 参与路由。外观沿用筛选标签（`h-9 rounded-lg`，选中为 `sky-100` / `sky-800`），但它是保存的设置而不是筛选，所以语义用 `role="radiogroup"` 和 `aria-checked`。切换时弹出确认框，说明影响范围，确认后才保存。
   - 下方是计数卡片：各 Agent 的识别数（按来源拆分）、未识别占比、冲突数和 `ruleset`。
2. **采集：**
   - 工具栏为标题“采集会话”加“开始采集”按钮。没有会话时用 `primary`，否则用 `outline`。
   - 开始对话框填写 10.3 节的参数。指定用户时输入邮箱，服务端解析为用户 ID。
   - 进行中的会话显示范围、剩余时间、签名数、次数、丢弃数，并提供“停止”按钮。
   - 历史会话放在 `border-t` 分隔的“历史”小节，可以删除。
3. **签名列表：**
   - 筛选标签：全部 / 待打标 / 一致 / 不一致 / 冲突 / 未识别，每个带数量。“不一致”的签名按 attention lane 规范，用琥珀色标题放在最上方。
   - 每行显示 UA、协议和路径、识别结果和来源、次数、用户数，以及标签下拉框（`h-9`）。
   - 展开一行可以看到脱敏后的完整请求头表，以及命中的识别信号。
   - 支持多选后批量打同一个标签。
4. **操作：** 用当前规则重新评估、导出用例（下载 JSON）。
5. **窄屏：** 列表改为卡片，标签下拉框单独占一行。
6. **新增文件：** `frontend/components/settings/agent-detection-panel.tsx`、`agent-capture-start-dialog.tsx`、`agent-capture-signatures.tsx`。纯逻辑放在 `frontend/lib/agent-detection.ts`，并配 `agent-detection.test.ts`。

### 10.8 结论、重新评估与导出

1. **结论（逐个签名计算，不入库）：**

   | 结论 | 条件 |
   |---|---|
   | 待打标 | 没有标签 |
   | 一致 | 标签与识别结果相同；`other` / `unknown` 对应识别结果为空 |
   | 误判 | 识别出了 Agent，但与标签不同 |
   | 漏判 | 标签是六个 Agent 之一，但识别结果为空 |

   界面中“不一致”包括误判和漏判，冲突单独计数。
2. **重新评估：** 规则只读白名单取值和头是否存在（4.4 节），所以能用 `path_agent_key`、`app_type`、`path_template` 和已脱敏的 `headers_json` 重新运行 `detect_agent`，写回识别结果和 `ruleset`。这样规则修改后可以立刻看到在历史样本上的效果。
3. **导出：** 导出已打标的签名，格式与 `tests/fixtures/agent_detect` 相同。`path` 可以是真实路径或路径模板，测试加载用例时先按 10.4 节换成模板再调用 `detect_agent`：

   ```json
   { "source": "capture:<会话>/<签名前 12 位>", "ruleset": "…", "appType": "codex",
     "path": "/v1/responses", "pathAgentKey": null,
     "headers": [["user-agent", "…"], ["session-id", "<uuid>"]],
     "expected": { "agent": "codex" }, "note": "…" }
   ```

   导出内容已经脱敏，可以提交到仓库。但提交前仍需人工检查 `note` 和白名单取值中是否夹带了个人信息。

### 10.9 对用户的告知

采集会话覆盖某个用户时，该用户的模型中枢在路径视图上方显示一行 `text-xs text-slate-500` 的说明：“Router 管理员正在采集请求头特征，用于改进 Agent 识别，不包含凭据和请求内容，<时间> 结束”。数据来自 6.2 节的 `agentCapture`，不暴露采集原因和其他参数。

## 11. 分期

| 阶段 | 内容 | 改变数据面行为 | 依赖 |
|---|---|---|---|
| A0 | 后端：<br>• `agent_detect` 模块、用例和 Rust 单测；<br>• 前缀剥离和声明头删除（4.5 节）；<br>• `model_hub_agent_policy` 和 Owner 模式（初始为 `observe`）、识别计数、管理接口中的模式部分；<br>• 路径视图增加识别字段。<br><br>前端：<br>• 路径视图的 Agent 列；<br>• 运维页的“识别模式”和计数 | 只有前缀和声明头的解析：不认识的 key 会报错。识别结果不参与选路。同一阶段在 `PROTOCOL.md` 第 9.2、9.3 节写入前缀、声明头和 `user_model_route_agent_unknown`，在第 9.5 节写入路径视图的新字段 | 无 |
| A1 | 识别审计：<br>• 后端：采集表、采集链路、签名接口、重新评估和导出；<br>• 前端：运维页的采集和打标界面，以及对用户的告知 | 否，采集不影响请求 | A0 |
| A2 | 分层选路：<br>• Schema 迁移；<br>• GET/PUT 分层；<br>• 选路、模型列表、`/test` 和 `resolve` 改为分层；<br>• 错误码；<br>• 更新 `PROTOCOL.md` 第 9 节的分层配置、选路顺序和 `resolve` | 是。只影响配置了 Agent 层、并且使用显式声明（或 Owner 已切到 `route`）的用户 | A0 |
| A3 | 前端模型中枢：<br>• 层切换、开关、继承区；<br>• 接入方式、选路演练、错误文案 | 否 | A2 |
| A4 | 规则迭代：<br>• 用 A1 的样本核对 `agy` 规则（surface `cli` 和 Gemini API key 模式），修正其他 Agent；<br>• 导出的用例进入回归测试；<br>• Owner 根据识别率把模式切到 `route` | 只加识别规则 | A1、A2 |

先单独上线 A0 和 A1 的原因：在选路依赖识别之前，Owner 可以先看到真实的识别率、冲突和误判，并补齐规则，同时确认自动识别不会误伤正常请求。A1 和 A2 互不依赖，可以并行开发。

## 12. 风险

| 风险 | 处理 |
|---|---|
| 上游改了请求头或 UA，识别失效 | 失效时退回默认层，用户的请求不会失败。按第 9 节流程跟进；路径视图和运维计数里“未识别”比例上升就是信号，可以开一个采集会话确认 |
| 指纹规则误判，影响大量用户 | Owner 把模式切到 `observe` 或 `off`，即时生效，不需要发版 |
| OpenCode 默认分支与已发布版本的请求头不同 | 规则只用新旧版本都发的信号；两个版本各留一组用例 |
| pi 用户改了 UA，或 OpenCode 通过 Claude Agent SDK 发请求 | 前者识别不出，后者识别为 `claude-code`，都可以用显式声明归到正确的层 |
| 其他程序复制了某个 Agent 的特征 | 只影响路由偏好，不影响授权。每个 Agent 要求至少两个信号，冲突时判为未识别 |
| 采集泄露敏感信息 | 凭据和网络信息不入库，未知头只存形态，不采请求体；只有管理员可见，30 天自动删除，每次操作都有审计 |
| 采集拖慢请求 | 请求线程只做脱敏和入队，通道满了就丢弃；批量写库，每批只取一次连接锁 |
| 旧前端看到或覆盖 Agent 层 | Agent 规则放在单独的 `agentLayers` 字段；不带 `agentLayers` 的 PUT 只替换默认层（6.2 节） |
| 迁移时级联删除候选 | 按 6.1 节的顺序在外键打开的迁移事务里先移走候选再重建，并用迁移测试证明候选和索引完整保留 |
| 显式前缀与 Share 原生路径冲突 | 前缀只在统一入口 host 上识别；`/agent/` 不是任何上游协议的路径 |
| 用户把 base URL 的版本段写错（多一个或少一个 `/v1`） | 第 8 节逐个列出写法；`agent-access.ts` 生成配置片段，用户直接复制；路径视图里的 404 `path_unsupported` 能看出拼错的路径 |
| 严格模式导致请求 404 | 只有用户主动开启才生效，错误详情带 `agentKey` 和 `strict`，界面上有明确说明 |

## 13. 验证

验证规则沿用原计划 D8：本机只跑 `cargo check`、`cargo fmt --check` 和 TypeScript 类型检查，补齐测试文件，不运行测试和服务，也不做 UI 自动化。测试全部由 CI 执行，所以新测试必须登记到 CI：

- 前端新测试文件加进 `frontend/package.json` 的 `test:model-routing`，或新建同类脚本 `test:agent-detection` 并接入 CI；
- 新的 Rust 测试模块（`agent_detect::tests`、`agent_audit::tests` 等）在 `.github/workflows/build-release.yml` 里各加一行，用 `scripts/ci/require-tests.sh` 包起来，保证过滤条件确实匹配到测试。

**识别（A0）**

- 每个 Agent 的典型请求头；
- Codex 的 `codex_atlas`、`codex_chatgpt_desktop` 请求（带 `session-id` 和 `thread-id`）不判为 `codex`；
- Claude Agent SDK 变体；
- Codex 改过 originator 的情况；
- Grok 设置了 `GROK_CLIENT_NAME` 的情况；
- OpenCode 默认分支和本机旧版两组请求头，以及子会话请求；
- pi 的详细 UA（node 和 bun 各一例），short 和 custom UA 不识别，OpenAI Responses 请求不被判为 `codex`；
- `agy` 网关 `genai`、网关 `openai`、Gemini API key 三种模式各一例；`auth_method=consumer`、带 `x-stainless-*`、协议与 `auth_method` 不符（如 `gemini_api_key` 走 `/chat/completions`）、网关 `openai` 请求 `/responses` 都不识别；`antigravity/ide/`、`antigravity/hub/`、旧版 IDE 的 UA 和产品名被覆盖的 UA 都不判为 `agy`；
- 只有 SDK 信号的请求；
- 两个 Agent 冲突的请求；
- 不认识的前缀和声明头取值；前缀剥离后查询串保留，请求体日志的 endpoint 按剥离后的路径分类；只有前缀没有路径；
- 声明头不会被转发到上游；
- 规则只读白名单取值：把非白名单头的值换成形态后，识别结果不变；
- 三种 Owner 模式下，指纹结果是否参与选路。

**识别审计（A1）**

- 脱敏：凭据、网络信息、白名单、形态各类各一例；超出上限时截断；
- 签名：同一用法的请求得到同一签名，版本号变化或路径前缀不同时签名不同；用户去重和 200 人上限；
- 采集范围、过滤条件和采样率；达到上限和到期后结束；进程重启后恢复；
- 通道满时丢弃，并且不影响请求结果；
- 删除会话时级联删除样本；30 天后清理；
- 打标的并发冲突，批量打标整批回滚；结论计算；用路径前缀 key 重新评估；导出格式能被识别测试直接读取；
- 非管理员访问所有管理接口都被拒绝。

**分层选路（A2）**

- 四级优先顺序；命中 Agent 规则后候选耗尽 fail closed，不落到默认层；
- 继承默认层、严格模式、层停用；
- 默认层请求的结果与改造前完全一致；
- 模型列表的合并和透传条件，包括 Agent 层有 `*` 时不再列出默认精确规则；
- 不带 `agentLayers` 的 PUT 保留 Agent 层规则、route_id 和熔断状态；旧格式的请求体（没有 `agentLayers`）往返一次后 Agent 层不变；各种层容量限制；
- 迁移前后候选完整保留、两个索引都在（外键打开）；
- `resolve` 与 `/test` 和真实选路结果一致。

**前端（A1、A3）**

- `model-routing.ts`：按（层，协议）分组、diff、继承计算；
- `model-routing-session.ts`：`agentLayers` 进入草稿，层设置参与脏检查，切换层不丢草稿；
- `agent-access.ts`：各 CLI 配置片段；
- `agent-detection.ts`：结论计算、筛选、导出；
- `model-routing-traffic.ts`：新字段解析和按 Agent 计数。
