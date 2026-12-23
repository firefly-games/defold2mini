# M4 · 微信按需内容

> 阶段历史记录。M5 已移除独立候选入口。当前使用 `node bin/defold-minigame.mjs export --bundle <目录> --platform wechat --appid <应用标识> --output <目录>`，见 [M5](M5_zh.md) 和[统一验收](ACCEPTANCE_zh.md)。

从 M3 复核点 `eacc50d` 创建 `feat/bridge-v2-m4`，沿用 ABI 2 和单个常驻 pump。候选入口为 `scripts/export_session.mjs`。公开 CLI、旧 SDK、正式示例及支持矩阵仍沿用 0.4.0。回退时一起恢复配套的 SDK、游戏、运行时和内容包。

## 接入

在 Bob 工程启用 Live Update 和 Archive Manifest。把可选场景放入独立的命名 ZIP，保留共享资源和启动逻辑在 Base。参考 [归档规则](../demo/startup/content.archivemanifest)和[包配置](../demo/startup/packages.json)。配置路径相对配置文件。包名必须已声明，不接受任意文件路径。

| 操作 | 成功条件 |
|---|---|
| `sdk.command("startup.first_playable", {})` | 记录一次可玩信号。引擎运行和业务可玩两个条件都满足后自动预取 `after-first-playable` 包。缺少信号保持按需 |
| `sdk.request(self, "package.prefetch", { name = "next" }, callback)` | 微信预下载完成。依赖可用的 preDownloadSubpackage。缺能力、失败或超时仍可按需启动加载 |
| `sdk.request(self, "package.load", { name = "next" }, callback)` | 宿主已激活分包，返回 `{name}`。与同名加载合并，下载与激活分别计时 |
| `sdk.load_content(self, "next", callback)` | 微信 ZIP 完成暂存，原生挂载回调成功且按 hash 和 URI 查到挂载，或已存在匹配挂载，返回 `{name}` |
| `sdk.unload_content(self, "next")` | 当前组件释放使用权，最后一位使用者退出时先卸载再删除。返回 ok 和可选错误 |

异步调用返回 id 或 nil 和错误。每个组件对同名包最多持有一份使用权，重复申请返回 BUSY。不同组件可同时等待，结果分别通过原组件的 `on_message` 交付。尚在等待时可用 `sdk.stop(self, id)`。场景激活后须等到代理集合卸载完成再释放。`sdk.detach(self)` 负责组件退出的兜底清理。完整用法见[启动脚本](../test/fixtures/content_smoke/startup.gui_script)。

```lua
local sdk = require "minigame.sdk"

local function enter_level(self)
    local id, err = sdk.load_content(self, "next", function(owner, result, issue)
        if issue then
            owner.load_error = issue.code
            return
        end
        msg.post("#next", "async_load")
    end)
    if not id then self.load_error = err.code end
end
```

## 实现与故障处理

- [分包加载器](../runtime/common/js/packages.js)按包名合并任务，停等只移除当前监听。前台加载等待同名预下载结束，再取得完整的激活超时预算。失败允许重试，迟到通知不会重开已结束的请求。
- [内容服务](../runtime/session/content.js)只接收声明过的包名。内部 `content.info` 返回受限 URI 与 timeoutMs，`content.stage` 调用宿主加载并异步读取归档，校验长度后写入引擎临时文件，`content.release` 只删除对应暂存。引擎只传入所需写入、删除函数。缓存和在途读取以声明包数为上限，同一包只保留一份暂存。
- [挂载管理](../minigame/content_mount.lua)在原有 pump 内提交原生调用，重启首次获取先核对已有挂载。依据 [Defold 1.14.2 绑定](https://github.com/defold/defold/blob/1.14.2/engine/liveupdate/src/script_liveupdate.cpp#L64-L156)，挂载名为 hash，回调第四项是结果码，提交返回码须单独检查。首次微信实跑发现沿用字符串比较会误报 MOUNT_FAILED，现已用真实类型和工具画面复核。
- 提交抛错或立即返回失败时在同一次 pump 更新尝试删除，报告 MOUNT_REJECTED。回调失败或未查到挂载报告 MOUNT_FAILED。同名 URI 冲突、无法确定挂载状态时保护原挂载。卸载失败保留挂载，删除失败保留待删除状态，可再次调用 unload_content。
- 挂载超时使用 pump 累计 dt 和配置的启动超时值。超时只结束对应组件等待，原生工作仍可能继续。迟到成功时有新使用者则交付，无人使用则卸载并删除。若宿主永不回调，运行期内保留未决暂存，避免删除原生仍在使用的 ZIP。

## 复现与验收

在干净的独立目录依次复制 [demo/startup](../demo/startup/README.md) 的内容和 [content_smoke](../test/fixtures/content_smoke/startup.collection) 目录内的覆盖文件，保留 next 子目录结构。复制仓库 minigame 目录至项目根。使用 JDK 25 和 Defold 1.14.2 stable Bob，SHA `6e41e89fcfe6b560631b4387edbe3740c398f73c`。以下路径变量取绝对路径。

```bash
java -Djava.awt.headless=true -cp "$BOB" com.dynamo.bob.Bob --root "$PROJECT" --platform wasm-web --architectures wasm-web --variant release --bundle-output "$HTML" --all-packages resolve build bundle
node scripts/export_session.mjs --bundle-dir "$HTML/StartupSample" --package-config "$PROJECT/packages.json" --platform wechat --app-id "$APP_ID" --lib-version 3.18.1 --boot-layout engine-subpackage --output-dir "$OUT"
node scripts/devtools_probe.mjs inject --project "$OUT" --label m4sub --capture 1200 --capture 4200 --capture 8200 --capture-size 1080 --finish 9600
```

复用同一次构建，第二次改用 main、新目录和新标签。探针只注入独立测试副本。微信开发者工具保持工程前台，分别收集 finished 记录，关闭后移除探针。本次分包布局有一次并行打开工程导致采样降帧，窗口内只捕获到第二关，单独重跑后取得完整三阶段证据。以下数据用于确认功能，不作为性能排名。

| 微信开发者工具，基础库 3.18.1 | 采样帧数 | 探针错误 / 警告 | 结果 |
|---|---:|---:|---|
| engine-subpackage 单独重跑 | 516 | 0 / 0 | BASE READY → LEVEL 2 / ZIP OK → RELEASE OK |
| main | 391 | 0 / 0 | 三张截图与分包布局逐张相同 |
| SessionSmoke 无 SDK，仍声明 next 包 | 520 | 0 / 0 | 计数器正常显示，无可玩、预取或暂存日志 |

无探针导出结果如下，单位为字节。

| 布局 | 主包 | 启动包合计 | next 分包 | 总包 |
|---|---:|---:|---:|---:|
| engine-subpackage | 473777 | 1501356 | 1725 | 1503081 |
| main | 1501207 | 1501207 | 1725 | 1502932 |

两份包的四个 Base 文件逐字节一致，共 46044 B。Brotli WASM 均为 981474 B，解压后 3143389 B，逐字节一致。两份 next/content.zip 均为 1664 B。按条目名、解压长度及 SHA-256 与 Bob 原始 next.zip 核对，四个资源和 liveupdate.game.dmanifest 全部一致。Bob 输出未分配资源、JDK 原生访问和临时目录清理警告，候选导出器无警告。

Node 25.2.1、原生 Lua 5.1.4 和 LuaJIT，设置 `REQUIRE_LUA=1` 和 `LUAC51` 后运行 `npm run check`。344 项 Node、42 项网站、657 项 Demo 通过，零跳过。[JS 回归](../test/content.test.mjs)覆盖信号顺序、并发、超时、路径和无 SDK。[Lua 回归](../test/lua/scenario_mount.lua)用可控原生回调测试共享使用、失败清理、迟到和重启核对。

本阶段只做微信开发者工具验收。微信真机、弱网下载、低端设备内存及大型场景的切换时间仍待验证。抖音与 TikTok 未进行工具或真机验收，ZIP 挂载只面向微信。
