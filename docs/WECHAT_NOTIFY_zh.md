# 微信小游戏消息调度与编辑器接入

适用于 Defold 1.14.2 单线程 `wasm-web`，使用 Bridge ABI 2。两种模式共用业务接口、队列、组件清理和回调分发，均直接通过 JS 调用微信 API。Native Extension 只唤醒消息泵，无需 WXGameSdk 静态库。

## 1. 工程接入

1. 在 Defold 选择 **Project → Bundle → Mini Game — WeChat…**，通过 **Message delivery** 切换。**Save** 只保存配置，**Save and Export** 使用编辑器内置 Bob 重新构建并导出。切换后重新打开或重新编译微信工程，运行中的会话不热切换。
2. 游戏工程引入同版 `minigame` 库和 Node CLI。可在项目内安装 npm 包，或在对话框指定本机 CLI 路径。库 ZIP 的 `include_dirs` 只包含 `minigame`。原生扩展模板随 CLI 分发，使用者无需手动复制或移动源码。如果曾手动安装旧版 `minigame_notify/ext.manifest`，请先移出这份旧扩展，保留 CLI 自带的 `ext.manifest.in` 模板。
3. 在 `game.project` 的 `[script]` 段启用 `shared_state = 1`。在常驻启动集合放一个 `/minigame/pump.go`，参照主工程 `example/api/main.collection`。切换子场景时保留它。GO 和 GUI 共享这个 pump。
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

| 编辑器选项 | `wechat.messageDelivery` | 构建和验收 |
|---|---|---|
| Pure Lua + JS | `polling` | 默认模式。Bob 使用原游戏工程，不编入通知扩展。`report.notifyAvailable=false`，输出中无 `js/notify.js`。其他业务原生扩展仍按原工程配置构建。 |
| Native Extension | `native` | 微信专用。临时工程加入通知扩展，需可用的 Extender。`report.notifyAvailable=true`，输出中有 `js/notify.js`。 |

在 `minigame.export.json` 中为每个平台保存自己的配置。本仓示例保留 `native`。新工程省略该字段时默认 `polling`，抖音和 TikTok 只使用轮询。CLI 的 `--message-delivery` 覆盖文件配置。旧 `requireNotify: true` 迁移为 `native`，`false` 迁移为 `polling`。旧版 false 下曾隐式使用原生通知的项目需主动选择 native。不要在同一配置重复填写新旧字段。

```json
{
  "wechat": {
    "appId": "touristappid",
    "outputDir": "build/minigame/wechat",
    "messageDelivery": "polling"
  }
}
```

仓库根目录运行以下 PowerShell 命令。`JAVA` 指向 JDK 25 的 java，`BOB_JAR` 指向 1.14.2 的 Bob 或编辑器 JAR，`WX_APP_ID` 由本机或 CI 注入。导出目录与真机测试目录分开。

```powershell
npm ci
node bin/defold-minigame.mjs build --project . --java "$env:JAVA" --bob "$env:BOB_JAR" --platform wechat --config minigame.export.json --appid "$env:WX_APP_ID" --output build/notify-production --message-delivery native --no-diagnostics --json
```

已有单线程 HTML5 包可先检查，随后导出。将下面的目录换成包含 `dmloader.js` 的目录。

```powershell
node bin/defold-minigame.mjs inspect --bundle build/html5/MyGame --json
node bin/defold-minigame.mjs export --bundle build/html5/MyGame --platform wechat --appid "$env:WX_APP_ID" --output build/notify-production --message-delivery native
```

- **构建输入**。Native 模式将工程输入复制到独立目录，仅在该目录生成 `defold2mini_notify/ext.manifest` 和源文件。默认忽略版本管理、依赖缓存、`build`、`node_modules` 和 `.defignore` 中的项目路径。项目需要额外的临时磁盘空间。符号链接、目录联接等特殊文件须排除或换成实体资源。其他原生扩展照常参与构建。轮询模式和 Native 模式使用独立的 Bob 编译目录。
- **自动导出**。编辑器普通 HTML5 Release 的完成钩子和 CLI `export` 只能导出已有引擎。切换模式请用 **Save and Export** 或 CLI `build`。多平台自动导出同一 HTML5 包时，微信 Native 需单独构建，其他平台使用不含通知扩展的包。
- **静态检查**。`inspect --json` 查看 `notifyAvailable`，导出报告查看 `report.messageDelivery` 和 `report.notifyAvailable`。检查 JS 绑定、解绑、就绪钩子、`Module._NotifyPumpReady` 映射和对应 Wasm 函数签名 `(i32) -> i32`。模式不匹配时在写出前拒绝，保留上次成功导出。自定义引擎需单独验收。
- **实际运行**。读取 `game.js` 启动 Promise 返回的 `session.messageDelivery`。轮询应为 `polling`。Native 包在泵绑定前为 `unbound`，绑定后为 `native`。打开 Runtime diagnostics 可检查 `session.diagnostics.notifyBound` 和 `transport.polls`。场景启动后仍为 `unbound` 时检查泵、Lua 库版本和共享状态，不能将该次测试计为原生模式通过。交付构建关闭诊断。

## 3. 调度、回退与清理

结果只保存在 JS 有界队列。首次绑定也检查已有积压。队列有数据时，JS 合并唤醒并在微任务中调用 Wasm，扩展向当前代次的 pump 投递 Defold 消息。引擎更新时，pump 检查队列后经 ABI 2 拉取，每次更新至多一批，最多 16 条、16 KiB。满批或可能触及字节限制时下一次更新续读，受 Lua 票据容量约束。回调由原组件处理，宿主回调栈不执行 Lua。

- 活跃订阅空闲时没有定时跨桥读取。通知模式仍依赖引擎帧推进。后台暂停唤醒，回前台重新检查积压，销毁时撤销旧代次。
- 原生投递失败先在 10 ms、20 ms 后重试。前台有积压且首批未读时只保留一个 3 秒重发计时器，读到首批、清空、隐藏或解绑即取消。重发只通知 pump，不读取数据。
- 纯模式在有待处理任务时按 100 ms 游戏时间轮询，允许 2 微秒浮点误差。由已有窗口监听器通过 `sdk.on_window_event(self, event)` 成对转发失焦和恢复焦点事件，可在失焦时暂停轮询，恢复后提前检查已有任务。未转发时 Lua 仍可能跨桥，JS 在宿主隐藏时保留队列，并将拦截次数计入 `deferredPolls`。Native 模式忽略窗口焦点提示。切回纯模式只需选择 Pure Lua + JS 并重新构建。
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

### D3 双模式与 S1 会话对照

微信基础库 3.18.3。D3 P（P-1BC44FE9）与 D3 N（N-BFF971D5）在 Android 和 iOS 上均通过后台暂停、恢复、组件清理和队列排空检查。Native 两端空读均为零。Android 两种模式均为 PASS。iOS 两种模式均为 REVIEW，GO 和 GUI 收到失败回调，JS 直调也失败。旧探针的 FNET 将会话超时和网络错误混在一起，无法由旧标签还原原始错误码。

独立微信小游戏 S1-750D6451 在同一轮 iOS 排查中拿到了明确的会话失效提示。Wi-Fi 和 5G 下均出现 `-13001` 与 `session time out, need relogin`，调用 `wx.login` 后复查成功。按微信 [wx.checkSession 手册](https://developers.weixin.qq.com/minigame/dev/api/open-api/login/wx.checkSession.html)，此时应由业务按需重新登录。此次直调确认了微信侧登录态恢复，未覆盖服务端换取会话或 iOS 经桥接的有效会话成功路径。失效回调的正确投递与登录态是否有效应分别验收。

**复验标准**

1. Native 开发构建确认绑定，保持空闲订阅时 `transport.polls` 不增长。并发请求正确送达所属 GO 和 GUI，组件销毁后无旧消息误投。两次切后台均恢复，收尾无挂起、无丢弃和拒绝。零空读仅要求 Native 模式，轮询模式在活跃订阅下允许空读。
2. 先核对 `checkSessionFailures` 的 `fail`、`reject`、`exception`、`projection`。分别对应宿主失败回调、Promise 拒绝、调用异常、成功返回值转换异常。宿主明确要求重新登录且错误已按契约送达时，记录为会话失效分支。不要只凭 HOST_ERROR 推断网络或会话状态。
3. 有效会话下 GO、GUI 均为 OK，错误结果为零才算会话成功路径通过。另测失败路径只回调一次，不能误报成功。最后用关闭诊断的业务包在 Android 和 iOS 分别验收启动、调用、前后台和场景切换，单独记录构建版本。
