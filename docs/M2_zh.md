# M2 · 单 VM 的 SDK 回合

> 阶段历史记录。M5 已移除独立候选入口。当前使用 `node bin/defold-minigame.mjs export --bundle <目录> --platform wechat --appid <应用标识> --output <目录>`，见 [M5](M5_zh.md) 和[统一验收](ACCEPTANCE_zh.md)。

从 M1 复核提交 `4e668fe` 创建 `feat/bridge-v2-m2`。候选导出入口仍为 `scripts/export_session.mjs`。公开 CLI、现有示例及 0.4.0 SDK 沿用 ABI 1。回退时使用同版本导出器与游戏整包，避免混搭。

复核提交 `e97e292` 修正超大结果在队列压力下误报 BUSY 的问题，并拒绝错误对象中未声明的字段。两项回归修复前均可复现，复核相关 48 项测试通过。[M3](M3_zh.md) 在此基础上扩展服务和资源配额。

## 接入

将 [SDK、pump 及脚本](../minigame/sdk.lua) 放在 Defold 项目的 `minigame/` 下，随 Bob 一起构建。同步使用只需 require。异步使用在常驻集合放一个 `/minigame/pump.go`，每个发起组件在 `on_message` 转交消息，在 `final` 调用 `sdk.detach(self)`。参照 [GO](../test/fixtures/bridge_smoke/main.script)、[GUI](../test/fixtures/bridge_smoke/view.gui_script) 和 [ABI 2](BRIDGE_ABI_2_zh.md)。组件地址与实例标识只保留在 Lua。不得修改 `self.__minigame_instance`。

[方法表](../runtime/session/services.js) 的五个方法都接收空对象。首次探测才创建传输状态。

| 方法 | M2 行为 |
|---|---|
| runtime.info | 返回平台、当前能力、引擎音频模式、存档后端和健康状态、配额 |
| startup.first_playable | 同步记录一次，重复调用成功 |
| account.check_session | 仅当宿主提供 checkSession 才注册。成功返回 valid，明确过期或无效返回 false，其他失败报告 HOST_ERROR。10 秒计时器随宿主调度，超时不重试 |
| lifecycle.current | 返回 visible、version、launch 和 latest。进入参数只取 path、scene 和 query 内可移植的标量，跳过 null 与宿主对象 |
| lifecycle.changed | 只发送 visible 与 version。需要进入参数时查询快照 |

## 配额与复现

[传输层](../runtime/session/transport.js) 限制请求 32、订阅 8、服务资源 0。单次请求与单项结果各 4096 字节，JSON 报文从根深度 0 计至 12。JS 队列与 Lua 投递各 64 项、65536 字节，每批最多 16 项、16384 字节。JS 为每个活动 ID 预留一个终态位置和 192 字节。Lua 票据按 pump 累计 dt 存活 5 秒。队列上限约束编码数据量，实际堆占用还包括对象和临时分配。

1. 配置 LuaJIT 和原生 Lua 5.1 编译器，设置 `REQUIRE_LUA=1` 与 `LUAC51`，运行 `npm run check`。接入静态检查仅覆盖随仓库交付的场景。Lua 场景覆盖空闲 120 帧零轮询、32 条结果分两帧交付、同址重建、解绑、票据过期和坏批次停桥。JS 测试覆盖重复完成、超限与终态保留。
2. 复制 [bridge_smoke](../test/fixtures/bridge_smoke/game.project) 的内容到独立项目根目录，再复制 `minigame/` 到该根目录。沿用 [M1 的 Bob、导出与探针命令](M1_zh.md)，将 SessionSmoke 换成 BridgeSmoke，每次更换输出目录和探针标签。无探针包另行导出。
3. 微信开发者工具回放 hide 和 show。场景在 1.9 秒禁用 GUI，在 4.4 秒启用 GUI 并恢复代理集合。第二张截图应出现 `GO OK / GUI OK`、`SHOW 3` 和 `PAUSED OK / HIDE`。OK 表示回调返回原组件，包含业务失败路径。此项不证明账号已登录。真实 Defold 场景另有空表、false、中文及超限断言。
4. 运行 `node --expose-gc scripts/measure_transport.mjs`。以下为桌面 Node 单次采样，每组 1000 轮。空闲仅测循环基线，停消费组在队列溢出后结束订阅，后续事件被忽略。堆增量包括测试代码，不能用于推算手机帧时。

| 负载 | 消费期内 poll | 每轮 p95 毫秒 | 采样峰值增量 B | GC 后增量 B |
|---|---:|---:|---:|---:|
| 空闲 | 0 | 0.0002 | 809400 | 27160 |
| 每轮 16 个请求 | 1000 | 0.1132 | 3574056 | 140464 |
| 不消费，发送 10000 次，最终积压 64 项 | 0 | 0.0010 | 1049968 | 7504 |

## 工具验收范围

Defold 1.14.2 release wasm-web，微信开发者工具基础库 3.18.1。两种布局的第二张截图一致，探针均记录零错误、零警告。以下为单次工具采样，仅供复现核对。

| 布局 | 引擎启动毫秒 | 帧数 | 帧间隔 p95 毫秒 |
|---|---:|---:|---:|
| engine-subpackage | 1301 | 396 | 19 |
| main | 598 | 490 | 19 |

微信、抖音与 TikTok Native 均完成候选包导出及本地模拟。抖音和 TikTok 尚未进入各自平台工具。三平台均缺真机证据，实际系统前后台切换、账号状态判定与低端设备负载仍待复核。配额暂按上述初值执行。
