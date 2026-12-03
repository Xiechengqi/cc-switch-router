# Binance Pay 充值渠道运维手册

设计和数据模型见 `docs/market-platform-wallet-implementation.md` 第 18 节。本文只讲怎么上线、怎么排障。

## 上线前须知

- **每个收款账号必须属于不同的 KYC 实名人**。币安禁止一人多号，同一实名人开的多个账号可能被一起风控。
- **子账号大概率不能用 Pay 收款**。请用主账号。
- 用个人账号代收第三方款项，可能违反币安用户协议（§28(c) 的代收代付条款）。账号被冻结的风险由运营方自行评估。
- API Key 只能开「允许读取」。Router 会拒绝带交易、提现或万向划转权限的 Key。**只读 Key 意味着 Router 无法退款**，多付、错付都要 Owner 在币安 App 里手动退回。
- Router 不检查收款账号的余额，也不提醒归集。请定期把收到的 USDT/USDC 转走。
- 生产主机直连 `api.binance.com` 会返回 **HTTP 451**（地区限制）。每个账号都必须配置一个出口在允许地区的 socks5 代理。

## 添加收款账号

1. 在币安「API 管理」中创建系统生成的 API Key，只勾选「允许读取」。如果代理的出口 IP 固定，建议绑定 IP 白名单。
2. 准备该账号专用的代理：`socks5://user:pass@host:port` 或 `socks5h://…`。
   - 测试命令沿用所填协议。`socks5://` 由运行命令的主机解析 DNS，`socks5h://` 由代理解析。Router 验证账号和轮询时均使用 `socks5h://`。
   - 用户名或密码中的特殊字符要做百分号编码，例如 `@` 写作 `%40`。
3. 打开 设置 → 支付渠道 → Binance Pay → 添加账号，填写名称、Key、Secret 和代理。可选填写：
   - 预期 UID，用来防止填错账号；
   - 收款邮箱；
   - 收款链接（币安 App「收款」生成的 `https://app.binance.com/…` 链接），收银台会据此显示二维码和「打开 App」。
4. 保存前可展开「Linux curl 测试命令」，复制到装有 curl 和 OpenSSL 的 Bash 终端执行。命令按执行时的时间签名，经填写的代理读取 `/sapi/v1/account/apiRestrictions`，显示币安返回的内容和 HTTP 状态码。保存时，Router 经该代理调用 `/api/v3/time`、`/sapi/v1/account/apiRestrictions` 和 `/api/v3/account` 做验证。验证通过才会入库。
5. 添加第一个账号时会自动建出「Binance Pay」渠道，默认关闭。在上方的渠道卡片上：
   - 先开启渠道并设为 canary，自测一笔 1 USD 充值；
   - 确认入账后再切到 live。
   - 没有可用账号时，渠道无法开启（`MARKET_BINANCE_PAY_NO_ACCOUNT`），买家也看不到它。

## 验证失败原因（`details.reason`）

| 原因 | 处理 |
|:--|:--|
| `READ_PERMISSION_REQUIRED` | Key 未开启「允许读取」。 |
| `DANGEROUS_PERMISSION_ENABLED` | Key 有交易、提现或划转权限，请重建一个只读 Key。 |
| `ACCOUNT_UID_MISMATCH` / `UNCONFIRMED` / `AMBIGUOUS` | 预期 UID 填错，或币安没有返回可确认的 UID。 |
| `BINANCE_CREDENTIALS_REJECTED` | Key 或 Secret 错误、Key 已删除，或 IP 白名单不包含代理的出口 IP。 |
| `BINANCE_REGION_RESTRICTED` | HTTP 451，代理出口在受限地区，请换出口。 |
| `BINANCE_IP_BANNED` | HTTP 418，出口 IP 被临时封禁。等封禁解除或换 IP。 |
| `BINANCE_RATE_LIMITED` | HTTP 429 或 -1003。一分钟后再试。 |
| `BINANCE_NETWORK_ERROR` / `BINANCE_TIMEOUT` | 代理不可达、认证失败或超时。 |
| `BINANCE_CLOCK_SKEW` | -1021，Router 主机时钟偏差过大，参考 `runbook-clock-skew-401.md` 校时。 |
| `BINANCE_PROXY_INVALID` | 代理地址格式错误。 |
| `SECRET_UNREADABLE` | 已存的密文无法解密（主密钥变了）。请重新填写 Key 和代理。 |

## 日常监控

账号卡片上显示以下信息：

- 健康度：`healthy`、`degraded` 或 `failing`。连续 3 次失败转为 `failing`。`failing` 的账号不再分配新订单，但会继续以 5 分钟的间隔重试。
- 最近轮询时间、已覆盖到的时间点（covered through）。
- 未结订单数、占用的槽位数、今日入账笔数和金额。
- 最近一次错误码。

已覆盖时间点长时间不前进，说明轮询中断。**单次回溯最多 7 天**。中断超过 7 天时，更早的流水不会再被自动发现，需要 Owner 在币安里核对，再手动入账。

每次查询 `/sapi/v1/pay/transactions` 计 3000 UID 权重。当前节奏（有订单时 5 秒，空闲时 60 秒，单轮最多 16 次查询）远低于上限。不要把同一个 Key 再用于其他程序。

## 复核队列

订单进入复核的原因：

- 类型不是 C2C；
- 币种不符；
- 金额不是正好 N；
- 付款时间不在订单窗口内（付款 15 分钟，加宽限 10 分钟）；
- 付款人已绑定其他用户；
- 同一订单重复付款；
- 处理时出错。

处理方法：

- **入账**：选中该订单下的一条流水，点「用 #后六位 入账」。一条流水只能入账一次，入账金额按订单金额 1:1 计算，手续费照常扣除。
- **关闭**：确认没有收到款，或已在币安里退款。关闭后订单不入账，槽位按冷却规则释放。
- 风控限额（频率、熔断、个人额度）拦截的流水，每 60 秒自动重试，无需手动处理。

## 未匹配流水

收到款但没有任何订单可以匹配时，流水会出现在「未匹配流水」中。常见情形：买家没下单就付款、订单过期很久后才付款、金额带小数。

- 能确认是哪位买家的：让买家下一个同金额的新订单，并在收银台「已付款但没到账」里填币安订单号认领。或者在复核单上直接入账。
- 无法归属的：在币安里退款，然后点「标记已处理」。

## 暂停与归档

- **暂停**：账号不再分配新订单，但继续轮询，直到已有订单全部结清。
- **归档**：先暂停（界面只在暂停后显示归档），且没有未结订单、复核单、未处理流水时才可以归档（否则返回 `MARKET_BINANCE_PAY_ACCOUNT_BUSY`）。归档后停止轮询，该 UID 可以重新添加。
- **更换 Key 或代理**：在账号卡片上点「Key 与代理」，填新值后会重新验证。Key 和 Secret 要一起换；只换代理时 Key 留空即可。

## 主密钥轮换

「轮换支付密钥」会同时重新加密 DujiaoPay 渠道修订和全部 Binance 账号的 Key、Secret、代理。Router 启动时会自检所有账号密文，失败会记录日志 `Binance Pay account secret self-check failed`。

## 已知限制

- 槽位复用：同一账号、同一币种、同一金额，同时只能有一张未结订单。高峰期需要更多账号才能并发。
- 迟到付款：宽限期结束后到达的付款一律进入复核，不会自动入账。
- 付款人指纹只是交叉校验，不作为匹配依据。主密钥轮换后，只为新付款人记录第一个标签，匹配时会检查全部标签。
- 不支持退款、部分入账或换汇。
