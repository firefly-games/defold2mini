# 从 v0.4.0 到新框架的迁移计划

**已批准提交 `7ed2fe2`。** 实施分支 `feat/bridge-v2-m1` 从该提交创建。本轮按负责人调整仅做微信工具验收，其他两平台保留导出和模拟验证。见 [M1 记录](ARCHITECTURE.md)。M1 复核提交为 `4e668fe`，从该点创建 `feat/bridge-v2-m2`。候选实现、验证范围及待测项见 [M2 记录](BRIDGE_ABI_2_zh.md)。从复核提交 `e97e292` 创建 `feat/bridge-v2-m3`，见 [M3 服务与验收记录](API_zh.md)。从 M3 复核点 `eacc50d` 创建 `feat/bridge-v2-m4`，见 [M4 微信按需内容](USAGE_zh.md)。M4 复核点为 `8ad6d23`，后续见 [M5 正式入口切换](RELEASING.md)和[统一验收清单](ACCEPTANCE_zh.md)。

当前逐项映射见[0.4.0 能力复核](CAPABILITIES_zh.md)。

## 1. 迁移边界

- 对照基线为 `main` 上的 `f1942c5`（v0.4.0）。`fix/bridge-p0` 的未提交修改不属于此基线，不是新框架依赖。获批后逐项提取回归意图，不整体搬入。
- 首版明确面向 1.14.2 stable session、三个小游戏平台和微信两种布局。保留 0.4.x 完整发行包及历史 fixture。其他引擎版本如要加入新发行线，按独立兼容需求补齐证据。切换前公开最低版本与破坏性变化。
- 在隔离目录产出候选工程，正式 CLI 在 M5 切换。每个导出包只有一套运行时和一份匹配的 SDK。对照包分别构建，禁止对同一真实广告、支付或写入操作双发。

| 当前位置 | 处理方式 | 完成标志 |
|---|---|---|
| `src/engine/{bundle_reader,source_rewriter,wasm_scanner}.mjs` | 保留解析与受控改写，补 SHA、结构及 WASM 特性来源判断 | 错误输入拒绝，未认证样本不继承已验证标识 |
| `src/engine/module_composer.mjs`、`src/exporter/contributors.mjs` | 引擎和配置改显式导出，沿用静态文件清单 | 只含当前平台，引用均可解析，无导入副作用 |
| `size_guard.mjs`、`publisher.mjs` | 保留上限检查、暂存发布和用户文件保护 | 中断可回退，旧工程可升级，不需要默认强制覆盖 |
| `platform_runtime.js`、`adapter.js`、`bootstrap.js`、`loader.js` | 重写装配和启动时序，取消全局探针依赖 | 错平台零分配，唯一画布，main 最多一次 |
| `env/`、`idb_store.js`、`packages.js` | 保留有证据的浏览器适配、存档格式、分包逻辑。修复读取错误和数据边界 | 故障注入后旧档可恢复，预取失败仍能按需加载 |
| `bridge.js`、`minigame.lua`、`minigame.go`、`minigame.script` | 重写为 ABI 2 方法表、共享 SDK 和唯一 pump | 原组件回调，资源可清理，无旧协议回退 |
| `example/`、`demo/`、`scripts/`、文档及发布文件 | 迁移接入、API 提取、诊断、支持记录和消费说明 | 从公开交付物可以重新构建并验证 |

## 2. 顺序与退出条件

### M1 · 先让无 SDK 的实包运行

1. 固定 1.14.2 SHA、Bob、输入指纹、压缩、布局、配置和旧存档样本。使用现有 Lua API 提取器及示例建立能力对照表，标记保留、改用具名服务或移除。对照样本脱敏。
2. 让平台入口先预检再初始化。仅实现 session 启动、必要环境、分包、归档、WASM、持久化和受限脚本入口。此阶段不引入服务注册框架或 SDK 依赖。
3. 同一无 SDK 游戏导出微信默认、微信 main、抖音、TikTok Native。平台工具验证可见画面、输入、前后台和重启。模拟宿主覆盖错误目标、缺失加载器、压缩格式、同帧触摸、迟到回调、重复启动和配额不足。

**退出条件**为四个输出均能加载，错误宿主零副作用，主流程没有 Lua 桥调用依赖。读取异常不覆盖旧档，写入错误能观察到，下一次健康启动可读原值。实机结果与工具结果分开记录。

### M2 · 做通一个 SDK 回合

在 M1 之上接入固定探测、六种操作和小型手写方法表。先做 `runtime.info`、`startup.first_playable`、`account.check_session`、`lifecycle.current` 和 `lifecycle.changed`。不支持的账号能力按协议拒绝，用可控测试服务补齐异步时序。

用同一 VM 的 GO 和 GUI 交错发起请求，在 GUI 回调内访问真实节点。覆盖同地址重建、回调中解绑、无 pump、重复 pump、未转交消息、禁用和代理暂停。用真实 Defold JSON 验证混合空表、false、Unicode 和超限。测量空闲、突发及长时间不消费时的内存和帧耗时，确定[协议限额](BRIDGE_ABI_2_zh.md#4-边界负载与故障)。

**退出条件**为无工作时零 poll，活跃时每帧至多一次，票据不串实例。重复完成只回调一次，超限先拒绝，已受理回执不会被普通事件挤掉。协议损坏时停止桥，未知结果不自动重发。

### M3 · 先验证有平台差异的服务

| 顺序 | 交付范围 | 必须复现并通过 |
|---|---|---|
| 1 | 业务 KV、旧键迁移与引擎存档隔离 | 三平台 storage 后端和微信、抖音 fs 后端均测重启。业务删除不影响存档，扩展不能提供清库通道 |
| 2 | 显式登录、分享、生命周期恢复 | 静默登录不弹交互，匿名结果不作登录成功。同步分享不等 Lua。hide 后停帧，show 后快照正确 |
| 3 | 激励、其他广告、支付 | 原生单例只装一份有效监听，重复展示 BUSY。停止等待后旧 close 不结算新请求。支付结果未知时只查单 |
| 4 | UI、系统、宿主音频、游戏圈、项目扩展 | 只公开可用能力，缺失时拒绝。对象创建、重复销毁、迟到事件及场景卸载均有断言 |

**退出条件**为 M1 对照表内各项均有去向、平台限制、样例和测试。真实业务验证需单列测试账号、平台资质与设备条件。模拟结果不得用于声明实际广告或支付可用。

### M4 · 微信按需内容

接回命名分包、可玩后预取、ZIP 暂存和已有常驻脚本中的挂载管理。验证提前可玩信号和无信号两种情况，比较两种布局解压后的资源。测试预取与按需并发、提交立即失败、回调超时、迟到成功、同名包多使用者、卸载和删除分别失败。

**退出条件**为可用状态只在挂载成功并可查后出现。立即失败不留暂存，未决挂载不提前删除，最后释放才卸载。无 SDK 的导出仍可独立启动。

### M5 · 切换和发布验收

切换正式 CLI、运行时清单、SDK、示例和诊断。移除旧桥与旧全局入口。同步 ABI 与配置版本、包元数据、文档提取器、支持矩阵、网站和 CI。在全新消费工程分别验证 npm 工具和 Defold 库。按[工程规范](ENGINEERING_zh.md)和[发布流程](RELEASING.md)逐平台记录工具、iOS、Android 和性能证据。

**退出条件**为产物不含旧桥、错配可诊断、未接 SDK 仍能运行，当前支持声明都有对应证据。旧版数据读取、新版写入后旧版读取、用户文件保护及整包回退均通过。不得直接复制 0.4.0 的 verified 标记。

## 3. 接入对照

| 旧入口或行为 | 新入口或迁移要求 |
|---|---|
| `require "minigame.minigame"`、`minigame.go`、各 GUI 自行 update | `require "minigame.sdk"`。异步场景仅放一个 `pump.go`，原组件转交 `sdk.on_message`，final 调用 `sdk.detach(self)` |
| `is_available / platform / info / has` | `sdk.query("runtime.info", {})`。按服务名判断能力，调用仍处理拒绝 |
| `login(callback)` | 用户触发后 `sdk.request(self, "account.login", { mode = "interactive" }, callback)`。先处理受理错误，再处理回调结果 |
| 任意 `call / call_sync` | 只读用 query，同步副作用用 command，异步用 request。微信原生接口使用生成的 wx.*；项目业务组合 SDK 调用，不保留空项目扩展注册器 |
| `on / off`、对象事件 | `sdk.subscribe(self, method, args, callback)` 和 `sdk.stop(self, id)`。状态恢复优先读取快照 |
| `create / invoke / get / set / destroy` | 使用服务专用包装，显式持有并释放。激励展示直接请求服务，不给每个调用者创建原生实例 |
| `storage_clear`、无前缀业务键 | 删除全量清理。只迁移明确列出的旧键，按业务键逐项删除 |
| `load_subpackage / load_content / unload_content` | request `package.load` 激活分包，`sdk.load_content(self, name, callback)` 等待共享挂载，场景卸载后调用 `sdk.unload_content(self, name)` |
| `mark_first_playable` | `sdk.command("startup.first_playable", {})`。游戏决定何时可交互 |
| 旧 Loader 调试全局 | 调试构建的只读摘要，探针同步调整。生产代码不读取诊断对象 |

## 4. 回退

保留相同输入资产、配置和各自配套的 SDK 与导出器。单独保存旧整包和可复现的存档快照。在隔离目录从旧版写入、用新版读取并更新、再回旧版读取。旧 SDK 不能识别新业务键时须提前记录业务回退方案。

出现旧档被覆盖、跨组件误投、重复结算、错误宿主副作用、重复 main、禁用 API 调用或用户文件被覆盖，立即停止切换并保存失败样本。恢复已验证的旧整包，保留用户数据。禁止只换 JS、混装 ABI、清库或用 `--force` 掩盖冲突。
