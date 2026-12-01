# CI 构建性能与发布边界

## 为什么之前越来越慢

原工作流将前端、Rust 测试、release 编译、发布完全串行执行；Rust 依赖与 Next.js 构建中间结果没有缓存。市场测试数量增长后，每个业务测试又重复初始化完整数据库、重放 84 个迁移，其中大量表重建即使没有业务数据也有明显成本。

2026-10-24 检查的三次公开运行总耗时分别为 12 分 36 秒、24 分 25 秒、22 分 05 秒，发布时间仅约 18–30 秒。主要瓶颈是构建与重复迁移，不是上传 release 文件。

2026-11-30 改造前，抽查 10 次成功发布平均用时 19 分 37 秒，最后完成的前置任务都是 Rust 测试。其中一次总耗时 21 分 31 秒，release 二进制提前 15 分 07 秒就绪。该次 Rust 准备与编译用时 2 分 28 秒，随后各组测试串行用时 18 分 39 秒。[运行记录](https://github.com/Xiechengqi/tokenswitch-router/actions/runs/46418173103)

## 任务依赖

| 任务 | 启动条件 | 工作内容 |
|---|---|---|
| `frontend` | 推送或手动触发 | 运行前端单测、来源和契约审计，上传当前 SHA 的静态导出 |
| `rust-test-build` | 与前端同时启动 | 编译一次测试二进制，列出用例，上传二进制与分组清单 |
| `rust-tests` | 前端和测试编译均通过 | 三个 Ubuntu 22.04 runner 按清单并行执行，每个 runner 使用 4 个测试线程 |
| `build` | 前端通过 | 下载本次运行的前端导出，编译并验证 Ubuntu AMD64 发布产物 |
| `release` | 前端、三个测试分组及发布构建均通过 | 在独立的串行发布任务中检查 master 并更新 latest |

测试编译先创建 `build.rs` 监视的 `frontend/out` 目录。Cargo 的 JSON 消息给出实际的测试二进制路径。测试二进制保留源码行号，Actions artifact 名称包含提交 SHA 和运行尝试编号。分组按编译任务返回的 artifact ID 下载，核对清单中的 SHA 后，从同一提交的工作目录运行。每个分组有独立的取消键。发布任务单独持有仓库写权限，已开始的发布可以完成。前端 CI 只执行单测、审计和构建，Rust HTTP 边界用例随分组执行。

## Rust 用例的选择与去重

在 `scripts/ci/rust-test-shards.json` 中登记筛选规则。键匹配完整测试名中的子串，数组列出要排除的子串，对应原先 libtest 的 `--skip`。`schema-pricing` 覆盖真实迁移及价格目录，`routing-market` 覆盖路由、市场与请求体，`service-contracts` 覆盖其余服务契约。

编译任务用 libtest 的 `--list` 枚举每个二进制，扣除标记为 ignored 的用例。每条规则都必须至少匹配一个可运行用例，命中数写入 Job Summary。同一个二进制中的用例由首个匹配的分组负责。不同二进制各自保留其同名用例。执行时使用 `--exact` 传入完整名称，运行失败或实际通过数偏离清单都会阻止发布。

用改造前两次成功运行的日志逐条核对，48 条筛选规则的选中集合都与新清单一致。在 `2ec802b` 上，1,291 条通过记录涉及 1,230 个不同用例。在 `988344a` 上，1,294 条通过记录涉及 1,232 个不同用例。[2ec802b 日志](https://github.com/Xiechengqi/tokenswitch-router/actions/runs/46418173103/job/141846133411) · [988344a 日志](https://github.com/Xiechengqi/tokenswitch-router/actions/runs/46427776476/job/141879127779)

## 缓存边界

- npm 仍只缓存下载目录，依赖安装使用 `npm ci`。
- Twemoji 源文件单独缓存；生成的 flags 按生成脚本、国家列表、lockfile 的哈希缓存。
- Next.js 仅缓存 `.next/cache`，按系统、Node 主版本、依赖与配置隔离；每个 SHA 保存新缓存，并从同作用域最近一次成功缓存恢复。CI 显式启用当前 Next.js 版本的 Turbopack 生产构建磁盘缓存。
- Rust 测试与 release 使用独立的 `Swatinem/rust-cache` 键，工具链、依赖锁文件与 profile 的变化不会混用产物。
- `TOKENSWITCH_ROUTER_BUILD_COMMIT` 只传给 release 的 Cargo 编译步骤。依赖缓存键可以跨提交复用，二进制继续嵌入当前 SHA。
- 不缓存整个 `.next` 或 `frontend/out`，不直接发布缓存中的业务二进制。导出目录只经当前 workflow 的 artifact 传递。

首次启用、工具链/lockfile 更新或缓存淘汰时仍会有冷构建成本。并行可以缩短等待时间，不保证减少 GitHub runner 总分钟数。

## 测试数据库模板

`src/test_support.rs` 仅在 `cfg(test)` 下编译。每个测试进程第一次使用时，仍调用真实 `schema::apply` 完成全量迁移，再通过 SQLite `VACUUM INTO` 生成物理快照。模板只保存在当前进程内存中，没有第二份 schema SQL，也没有跨版本缓存的数据库文件。

每个业务测试复制一份独立数据库，保留种子数据、迁移记录、触发器、索引和视图，不共享业务数据。原来的非持久内存 fixture 使用临时文件、MEMORY journal 与同步关闭；外键开关仍由原 fixture 设置。测试连接、statement 和 transaction 派生连接持有目录生命周期，最后一个持有者释放后清理。

涉及重启/多连接竞争的 fixture 通过 `database_at` 只创建新文件，保留默认持久化设置，绝不覆盖已有文件；重新打开仍使用真实 `Connection::open`。迁移与启动测试继续直接初始化数据库；生产数据库、历史 SQL、迁移 checksum 均不改动。

模板回归验证完整 schema 一致、种子数据与财务约束、跨测试/并行隔离、statement/transaction 生命周期、文件重开与禁止覆盖。

价格目录导入和资源计价用例各取一份数据库副本，沿用各自的外键设置。代理路由 fixture 只为新数据库写入模板，再经 `AppStore::new` 打开，原有数据库可直接重开。各分组在同一测试进程中复用模板，真实迁移组仍从用例指定的初始状态执行。

最初引入模板时，本地在同一台机器上使用 4 个线程，同一组 46 项 C2C 测试从 **111.55 秒降为 6.47 秒**。当时 462 项 market 测试用时 49.69 秒，54 项真实迁移测试用时 136.18 秒。计时范围为测试执行阶段。

当次验收的 1650 项 Rust 回归、既有前端单测和审计、三组浏览器契约、5 项 CI 契约及 release 构建均通过。该版本的发布二进制与导出的 86 个 HTML/JS/CSS/logo 资源一致。

## 防止旧产物发布

release 构建通过 `TOKENSWITCH_ROUTER_BUILD_COMMIT` 显式传入完整 workflow SHA，构建脚本检查格式并将短 SHA 写入版本信息。缺省时本地构建仍从 Git 读取版本。

发布文件是剥离普通符号的 Linux AMD64 ELF。CI 将匹配的函数符号单独保存到 `router-symbols-<commit>-<attempt>` Actions artifact，保留 14 天。排障时将其中的 `tokenswitch-router.debug` 放在对应二进制旁，GDB 可通过 GNU debug link 加载。

`scripts/ci/verify-release.mjs` 读取最终文件的 `build-info`，校验 commit、版本和时间，再逐项核对本次前端导出和模型价格目录。对压缩资源，校验器从本次 Cargo 编译报告定位构建目录，确认压缩字节存在于 ELF，并将解压结果与源文件逐字节比较。普通资源直接校验原始字节。

发布脚本在串行发布槽内检查 `master`，已被更新提交取代的运行直接跳过，无法查询远端则失败。更新 `latest` 使用 GitHub API，不删除已有 release/tag。新建 release 先作为 draft；只有文件上传成功后才移动 tag、更新说明并正式发布。上传错误向上传递，不能显示为成功。

GitHub 同名 asset 的 `--clobber` 替换并非原子操作，仍可能存在短暂下载窗口；本实现不承诺零中断，也不会用删除整个 release 的方式扩大窗口。

## 验证与后续观察

本地静态检查覆盖分片脚本、Shell 计数逻辑、Rust 测试代码和前端类型。

```bash
node --check scripts/ci/rust-test-shards.mjs
bash -n scripts/ci/require-tests.sh
cargo check --locked --tests
npm --prefix frontend run typecheck
```

CI 每个主要阶段通过 `scripts/ci/timed.sh` 记录耗时及退出码。对照冷缓存与热缓存成功运行，分别记录推送到发布的总时间、runner 累计用时、产物传输、最慢测试分组，以及 release 依赖缓存是否命中。根据旧运行推算的热缓存目标为 10～12 分钟，实际耗时以分片工作流完成的记录为准。
