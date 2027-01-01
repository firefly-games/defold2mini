# 微信小游戏按需通知接入指南

适用范围为本仓库的 Defold 1.14.2、单线程 `wasm-web`、Bridge ABI 2。主工程已接入方案 B。其他工程可以继续使用标准引擎。通知只改变异步结果的收取时机，业务方法和报文保持不变。无需 WXGameSdk 的预编译静态库。

## 1. 工程接入

1. 使用同一版本的 CLI、`minigame/` 和 `minigame_notify/`。本仓库根目录已经具备这三项。外部项目可从 npm 包的根目录复制两个目录到 `game.project` 旁。已经用 Defold 库依赖引入 `minigame` 时，只需另复制 `minigame_notify`。库的 `include_dirs` 仅包含 `minigame`，以保留标准引擎的使用方式。
2. 确认 `minigame_notify/ext.manifest` 和 `minigame_notify/src/notify.cpp` 对 Bob 可见。若 npm 安装在游戏项目内，用 `.defignore` 排除 `/node_modules`，防止扫描到重复扩展。原生扩展需要 Defold 构建服务或兼容的自建 Extender。只给现成 HTML5 包复制 JS 无法增加 Wasm 导出。
3. 在 `game.project` 的 `[script]` 段启用 `shared_state = 1`。在常驻启动集合放一个 `/minigame/pump.go`，参照主工程 `example/main.collection`。切换子场景时保留它。GO 和 GUI 共享这个 pump。
4. 业务脚本转发 `on_message`，在 `final` 释放实例。下面的代码可放在 GO 或 GUI 脚本中，合入已有生命周期函数即可。

```lua
local sdk = require "minigame.sdk"
local wx = require "minigame.wechat"

function init(self)
    local id, err = wx.check_session(self, {}, function(owner, result, issue)
        if issue then
            print("checkSession", issue.code)
            return
        end
        owner.session_checked = true
    end)
    if not id then print("checkSession request", err.code) end
end

function on_message(self, id, message, sender)
    if sdk.on_message(self, id, message, sender) then return end
    -- 在这里处理其他业务消息。
end

function final(self)
    sdk.detach(self)
end
```

`wx.check_session` 与 `sdk.request(self, "wx.checkSession", {}, callback)` 等价。调用经 `html5.run` 进入运行时登记的微信方法，再调用宿主 `wx.checkSession`。同步返回的 id 只表示已受理。是否需要登录以及服务端会话校验由业务决定，桥接层不会自动登录。

## 2. 构建与检查

仓库根目录运行以下 PowerShell 命令。`JAVA` 指向 JDK 25 的 java，`BOB_JAR` 指向 1.14.2 的 Bob 或编辑器 JAR，`WX_APP_ID` 由本机或 CI 注入。导出目录与真机测试目录分开。

```powershell
npm ci
node bin/defold-minigame.mjs build --project . --java "$env:JAVA" --bob "$env:BOB_JAR" --platform wechat --config minigame.export.json --appid "$env:WX_APP_ID" --output build/notify-production --require-notify --no-diagnostics --json
```

已有单线程 HTML5 包可先检查，随后导出。将下面的目录换成包含 `dmloader.js` 的目录。

```powershell
node bin/defold-minigame.mjs inspect --bundle build/html5/MyGame --json
node bin/defold-minigame.mjs export --bundle build/html5/MyGame --platform wechat --appid "$env:WX_APP_ID" --output build/notify-production --require-notify
```

- **项目配置**。`minigame.export.json` 中的 `wechat.requireNotify` 为布尔值。仓库示例设为 `true`，外部项目未配置时默认不强制。CLI 读取配置需指定 `--config`。编辑器使用 `Mini Game — WeChat…` 中的 `Native notification` 复选框，自动导出和手动导出使用同一配置。
- **构建验收**。`inspect` 查看 `notifyAvailable`，`build` 和 `export` 查看 `report.notifyAvailable`。检查覆盖 JS 的绑定、解绑、就绪钩子和 `Module._NotifyPumpReady` 映射，以及对应的 Wasm 自定义函数签名 `(i32) -> i32`。开启强制检查后，缺失或无法识别会在写入目标包前失败。升级 Emscripten 后映射形式变化也要复核。自定义引擎单独验收，不改标准引擎的支持矩阵。
- **运行验收**。开发包添加 `--diagnostics`，场景启动后查看 `session.diagnostics.notifyBound`。它应为 `true`。构建检查无法证明场景放置、绑定或回调成功。未放 pump 时请先修复场景。只有同步调用时可以不放。交付构建关闭诊断。

## 3. 调度、回退与清理

结果只保存在 JS 有界队列。首次绑定也检查已有积压。队列有数据时，JS 合并唤醒并在微任务中调用 Wasm，扩展向当前代次的 pump 投递 Defold 消息。引擎更新时，pump 检查队列后经 ABI 2 拉取，每次更新至多一批，最多 16 条、16 KiB。满批或可能触及字节限制时下一次更新续读，受 Lua 票据容量约束。回调由原组件处理，宿主回调栈不执行 Lua。

- 活跃订阅空闲时没有定时跨桥读取。通知模式仍依赖引擎帧推进。后台暂停唤醒，回前台重新检查积压，销毁时撤销旧代次。
- 原生投递失败先在 10 ms、20 ms 后重试。前台有积压且首批未读时只保留一个 3 秒重发计时器，读到首批、清空、隐藏或解绑即取消。重发只通知 pump，不读取数据。
- 标准引擎、非微信宿主或缺少通知钩子时，已放置的 pump 使用 100 ms 游戏时间轮询，允许 2 微秒浮点误差。回滚需同时取消强制检查、移出扩展并重新构建。只取消强制检查时，包含扩展的微信包仍会优先绑定。
- 正式构建从业务工程执行。`test/notify` 的场景、模拟服务、内存探针和 D 系列测试面板仅用于测试。禁止把测试引擎或测试导出目录作为交付输入。正式包不应含 `_Soak`、`NotifySoak` 或 `createDeviceCheck`。

## 4. 真机验收记录

以下是用户提供的 D1 测试包截图，微信基础库均为 3.18.3。GO 和 GUI 各调用一次真实 `wx.checkSession`。压力流量由测试服务生成。场景及组件销毁由 Defold 执行。恢复耗时从 JS 收到显示事件计算到 Lua 确认，包含调度等待。

| D1 指标 | Redmi Android #249911 | iOS #671366 |
|---|---|---|
| 总判定及 GO / GUI 会话 | PASS，OK / OK | REVIEW，HOST_ERROR / HOST_ERROR |
| 两次后台时长及恢复耗时 | 13.0 s / 110 ms，33.6 s / 48 ms | 12.9 s / 28 ms，13.5 s / 2 ms |
| 场景轮次 / final | 692 / 2768 | 845 / 3380 |
| 读取 / 空读 | 3460 / 0 | 4225 / 0 |
| 收尾请求 / 订阅 / 队列 | 0 / 0 / 0 | 0 / 0 / 0 |
| 拒绝 / 丢弃 / 错误结果 | 0 / 0 / 0 | 0 / 0 / 2 |
| Wasm 容量 / 已分配堆采样范围 / Lua GC 后 | 256 MiB / 11709–11783 KiB / 371 KiB | 256 MiB / 11729–11795 KiB / 371 KiB |

两端都完成恢复、场景回收与队列排空。iOS 两条错误已送达组件，会话成功路径待验。D1 缺少失败阶段，无法判定登录态是否过期。内存读数仅覆盖此次采样。D1 不覆盖收敛后的 Release 包。

**复验标准**

1. 开发构建确认绑定，保持空闲订阅时 `transport.polls` 不增长。并发请求正确送达所属 GO 和 GUI，组件销毁后无旧消息误投。两次切后台均恢复，收尾无挂起、无空读、无丢弃和拒绝。
2. iOS 用 D2 测试包复测，记录 `checkSessionFailures` 的 `fail`、`reject`、`exception`、`projection` 次数。分别对应宿主失败回调、Promise 拒绝、调用异常、成功返回值转换异常。若为宿主失败回调，先按业务正常流程确认已有有效登录态，再在同一 AppID 和账号下复测。不要凭错误码直接判定过期。
3. 有效会话下 GO、GUI 均为 OK，错误结果为零才算会话成功路径通过。另测失败路径只回调一次，不能误报成功。最后用关闭诊断的业务包在 Android 和 iOS 分别验收启动、调用、前后台和场景切换，单独记录构建版本。
