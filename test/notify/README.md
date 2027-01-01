# 微信前台压力测试

业务包按[正式接入指南](../../docs/WECHAT_NOTIFY_zh.md)构建。此目录只用于回归测试。D1 真机观测记录在指南第 4 节。

## D2 真机复测

按下文设置环境变量，执行 `node test/notify/build.mjs --device`。使用开发者工具打开 `build/notify-d2-wechat`，预览后按画面提示分别回手机桌面约 5 秒、15 秒并返回。之后保持前台 60 秒，等待收尾，截取结果页。测试导出目录与旧的 D1 包独立。

PASS 要求两路会话都成功。REVIEW 表示需要复核会话，提示行显示实际观测到的失败阶段及次数。FAIL 表示测试断言失败。D2 与 D1 均不自动登录。只有压力服务流量由脚本生成，微信会话查询和前后台事件来自宿主。

## 开发者工具持续前台

在仓库根目录准备与目标 Defold 版本匹配的 `JAVA`、`BOB_JAR` 和 `WX_APP_ID` 环境变量。使用 Defold 1.14.2 时，`BOB_JAR` 可指向编辑器的 Defold JAR。Bob 会使用 Extender 编译测试扩展。以下命令重建 `build/notify-native`、`build/notify-engine`，并覆盖测试导出目录 `build/notify-wechat` 中由导出器管理的文件。不要在这些目录手工维护业务代码。

```powershell
node test/notify/build.mjs 900000
```

在微信开发者工具中打开 `build/notify-wechat` 并保持小游戏在前台。参数单位为毫秒。第一次进入场景时，GO 和 GUI 分别调用一次真实的 `wx.checkSession`，不执行登录。其余压力流量由测试服务生成。每轮实际加载并卸载一个场景，六个组件处理 12 条逆序响应和 24 条订阅事件，两个常驻组件还要在卸载后完成在途请求。两个场景交替复用地址，最后两轮用来完成旧票据的回放。

- 计时从测试服务初始化开始。进入后台会清空连续前台计时，恢复后重新计时。结束时另有收尾轮次和至少 1.5 秒的静默观察。连续前台验收只接受没有隐藏事件的单次启动。
- 每约 15 秒在子场景卸载后采样一次，保留根组件的两个订阅和一个生命周期订阅。最后再释放这三个订阅。控制台出现 `END` 后，核对 `final=0/0/0`，顺序为请求、订阅、队列条数。
- 保留 `[NotifySoak]` 日志。用开发者工具 CLI 导出时选择 `grep NotifySoak` 并保留完整 JSON 响应。可以把同一轮的多份重叠快照传给核验脚本。它按启动时间区分轮次，拒绝跨轮拼接、未恢复的积压、失败断言和时长不够的结果。不要把中断或重启前的日志合并进来。

```powershell
$project = (Resolve-Path build/notify-wechat).Path
wechatide.cmd -c runtime get_simulator_console --project $project --command 'grep NotifySoak' |
    Set-Content -Encoding utf8 build/notify-console.json
node test/notify/verify.mjs build/notify-console.json
```

## 读数口径

| 记录 | 含义 |
| --- | --- |
| `wasmBytes` | 来自 `session.diagnostics.wasmMemoryBytes`，每次与原生 `emscripten_get_heap_size()` 交叉核对，表示 Wasm 线性内存容量。 |
| `allocated` | 测试引擎的 `mallinfo().uordblks`，单位为字节。启动时申请 256 KiB，要求读数至少增加这么多，释放后回到原值。 |
| `beforeKiB` 和 `luaKiB` | 测试场景调用 `collectgarbage("collect")` 前后的 Lua 内存，单位为 KiB。 |
| `jsUsed` | 宿主提供的 `performance.memory.usedJSHeapSize`，单位为字节。缺少接口时标为 `na`。 |
| `fgMs` 和 `hides` | 根据小游戏可见性事件计算的连续前台毫秒数和进入后台次数。 |
| `frames` 和 `gapMs` | 引擎 RAF 回调累计次数与最大间隔毫秒数。窗口遮挡可能导致低帧率，即使没有切后台。 |

仅在相同阶段比较内存读数。启动校准和结束观察的对象集合与场景采样不同，核验脚本分开报告。分配器、Lua 和 JS 的统计口径可能重叠。采样看不到两次读数之间的瞬时峰值，也不能用来推算系统占用或显存。测试探针、校准分配和测试服务仅存在于测试导出包。
