# Defold Mini Game 使用指南

本文是 CLI 选项、三平台差异、运行时行为（存档、音频、输入、画面、网络、分包）与常见问题的完整参考。首次导出请先看[快速开始](QUICK_START_zh.md)。

> [!WARNING]
CLI 和 Lua SDK 统一使用 v0.6.0 源码。在源码目录执行 `npm ci` 和 `npm pack`。在 Defold 工程中引入同一提交的库 ZIP 或复制 minigame 目录。异步调用只放一个常驻 /minigame/pump.go。每个使用异步调用的组件都应转发 on_message，并在 final 中 detach。

## 1. 环境准备

- **Node.js 22.12.0+**。克隆仓库后执行一次 `npm install`；导出的小游戏运行时无外部依赖。
- Defold 1.14.2 release wasm-web
- **平台开发者工具**：微信开发者工具、抖音开发者工具或 TikTok `ttmg`（需 TikTok 43.4.0+ 客户端）。
- **LuaJIT**（可选）：仅运行本仓库 Lua 联调测试时需要。

## 2. 打 HTML5 包

导出器以 Defold HTML5 包为输入（编辑器选 `Project > Bundle > HTML5 Application`，架构 `wasm-web`，Variant 选 Release），也可通过 `build` 子命令调用 `bob.jar` 自动构建（需对应版本 JDK，1.14 为 OpenJDK 25）：

```bash
java -jar bob.jar --root . --archive --platform wasm-web --architectures wasm-web \
  --variant release --bundle-output ./bundle resolve build bundle
```

| 工程设置 | 要求 | 原因 |
|---|---|---|
| 架构 | 包含 `wasm-web` | 小游戏无 WebAssembly 线程，线程版构建会被忽略 |
| `shader.exclude_gles_sm100` | 兼容 iOS < 15.2 时设为 `0` | 老 iOS 退回 WebGL 1，Defold 1.14.2+ 默认不打 WebGL 1 着色器 |
| `html5.heap_size` | 按实际内存设置 | 默认 256 MB 对低端机偏大，也可用 `--heap-size` 导出覆盖 |
| `display.high_dpi` | 按需 | 决定画布像素比缩放，见[画面与分辨率](#10-画面与分辨率) |

## 3. 导出命令

```bash
node bin/defold-minigame.mjs export  --bundle <目录> --platform <平台> --appid <id> --output <目录> [选项]
node bin/defold-minigame.mjs build   --project <目录> --bob <bob.jar> --platform <平台> --appid <id> --output <目录> [选项]
node bin/defold-minigame.mjs inspect --bundle <目录>
```

- `export`：转换已有 HTML5 包。
- `build`：先执行 `bob.jar`（`--project`、`--bob`，可选 `--java`、`--variant release|debug`）再导出。
- `inspect`：只读报告引擎版本、包体、WASM 特性及能否导出。

退出码：`0` 成功，`1` 导出被拒（附原因与提示），`2` 命令行用法错误。

### 必填参数

| 参数 | 说明 |
|---|---|
| `--platform` | `wechat`、`douyin` 或 `tiktok`（每次针对一个平台） |
| `--appid` | 平台 App ID（TikTok 填 Client Key）。可由 `--config` 提供 |
| `--output` | 空目录或同平台的既有导出目录，不能与 `--bundle` 互相包含。可由 `--config` 提供 |

### 可选参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--config <文件>` | 无 | 读取所选平台的导出配置，显式 CLI 参数优先 |
| `--name` | 包的可执行名 | 开发者工具中显示的工程名 |
| `--orientation` | `auto` | `portrait`、`landscape` 或 `auto`（按 `display.width`/`height` 判断） |
| `--heap-size <MB>` | 工程 `html5.heap_size` | WebAssembly 初始堆（32–2048 MiB） |
| `--pixel-ratio <auto\|数值>` | `auto` | 画布像素比（`auto` 在开 `display.high_dpi` 时取设备像素比，否则 `1`） |
| `--max-pixel-ratio <数值>` | 工程 `html5.max_pixel_ratio`，默认 `2` | `auto` 模式像素比上限 |
| `--engine-audio <auto\|on\|off>` | `auto` | 引擎 Web Audio 混音器（`auto` 在 TikTok 关闭） |
| `--persistence <auto\|fs\|storage\|off>` | `auto` | 存档后端（`auto` 在 TikTok 用 `storage`，其余用 `fs`，TikTok 禁止显式选择 `fs`） |
| `--assets <目录>` | 无 | 将散文件复制到 `assets/`（计入主包） |
| `--subpackage <名字>=<目录>` | 无 | 将目录打包为可按需加载的分包（可重复，见[第 12 节](#12-包体与分包)） |
| `--boot-layout <布局>` | `engine-subpackage` | 微信还支持 `main`（WASM + Base 归档放主包 `boot/`） |
| `--package-config <文件>` | 无 | 配置主包资源、分包、微信内容 ZIP 与预下载策略的 JSON |
| `--all-packages` | 关闭 | `build` 向 Defold 1.14.2 Bob 透传该项，生成 Base 与命名归档 |
| `--settings <文件>` | 无 | `build` 时传入 Bob 项目设置覆盖文件 |
| `--loading-text <文字>` | 平台默认 | 启动加载提示文案（空字符串则隐藏） |
| `--engine-arg <参数>` | 无 | 追加引擎启动参数，可重复。若与工具选项同名，使用 `--engine-arg=<参数>` |
| `--total-limit-mb <MB>` | 平台上限 | 覆盖总包上限（如抖音开通虚拟支付为 `30`） |
| `--no-brotli` | 关闭 | 不压缩 `dmengine.wasm` |
| `--force` | 关闭 | 覆盖手工改过的自有文件并重置工程配置文件 |
| `--json` | 关闭 | JSON 结果写入 stdout，诊断信息写入 stderr |
| `--diagnostics` / `--no-diagnostics` | 关闭 | 开发包只读运行时摘要；后者可覆盖平台配置中的开启状态，详见[运行时诊断](DIAGNOSTICS_zh.md) |

### Defold 编辑器和 CI 共用配置

安装项目内的 Node CLI 后，在 **Project → Bundle** 里选择对应的 **Mini Game** 菜单。表单将三套独立配置保存到工程根目录的 [minigame.export.json](../minigame.export.json)，其中 `outputDir` 和 `packageConfig` 相对于该文件。**Save and Export** 使用编辑器内置 Bob 构建 `wasm-web` Release，再调用同一 CLI。CLI 会按项目源码和项目内 npm 安装的顺序查找入口，也可以在表单里指定本机的 Node 和 CLI 路径。

接入库 ZIP 的项目如需启用原生 HTML5 Release 打包后的自动导出，将 [示例钩子](../hooks.editor_script) 接入工程根目录的 `hooks.editor_script`，并在对应平台的表单勾选自动导出。已有钩子时，把 `minigame.editor.build` 的回调加到现有 `on_bundle_finished`。该开关默认关闭。自动导出失败会在编辑器控制台单独报告，Defold 保留 HTML5 打包自身的状态。

微信 Native 模式的 CI 使用 `build --config minigame.export.json --platform wechat --message-delivery native`，并提供工程和 Bob 路径。本仓示例的微信配置选择了 Native。已有标准 HTML5 包时，使用 `export --bundle <Bob 输出目录> --config minigame.export.json --platform wechat --message-delivery polling`。Bob 输出目录下有多个 HTML5 包时，给出包含 `dmloader.js` 的具体目录。

需要命名归档时，显式给 Bob 加 `--all-packages`，编辑器表单和 CLI `build` 也可从配置读取 `allPackages`。开启后，`build/packages` 下的归档路径以本轮 Bob 工程为准，Native 从独立构建目录取包。普通分包配置不会自动改变 Bob 的归档方式。参见 [example](../example/api/README.md)。

## 4. 导出产物
主包 game.js 静态导入 js/boot_config.js、js/defold_engine.js 和 js/bootstrap.js。默认 engine 分包容纳 WASM 和归档。微信 main 布局改用主包 boot/。
## 5. 三个平台

| | 微信 | 抖音 | TikTok Native |
|---|---|---|---|
| 运行时 API | `wx` | `tt` | `TTMinis.game` |
| WebAssembly 接口 | `WXWebAssembly` | `TTWebAssembly` | `TTWebAssembly` |
| `game.json` 分包字段 | `subpackages` | `subPackages` | `subpackages` |
| 主包 / 总包上限 | 4 MB / 30 MB | 4 MB / 20 MB（开通虚拟支付 30 MB） | 4 MB / 30 MB |
| 存档后端 | `fs` | `fs` | `storage` |
| 引擎声音 | 开 | 开 | 默认关 |
| 加载提示文字 | 加载中 | 加载中 | Loading |
| 开发者工具 | 微信开发者工具 | 抖音开发者工具 | `ttmg` |

TikTok 不是抖音别名：入口、配置与命名空间均不同，且宿主同时暴露 `wx`/`tt` 兼容别名（运行时优先识别 `TTMinis.game`）。注意以下限制。

- **禁止写文件系统与调用 `getStorageInfoSync`**：可能导致客户端退出；存档默认走键值存储（[存档](#7-存档)），Lua 桥也会拦截相关调用。
- TikTok 默认关闭引擎音频并使用 storage 保存。

## 6. Lua SDK

微信单机项目可从 [`sdk.wechat_game(self, options)` 接入指南](WECHAT_OFFLINE_zh.md)开始。它负责能力探测、分享、推荐、广告、统计、好友榜和云存档流程。游戏自行决定入口、授权、奖励和存档格式。需要与当前源码配套的 Lua 库和导出工具。

微信通过 **Message delivery** 选择 Pure Lua + JS 或 Native Extension，再点 **Save and Export**。对应配置为 `wechat.messageDelivery`，CLI 使用 `--message-delivery polling` 或 `--message-delivery native`。详见[微信双模式指南](WECHAT_NOTIFY_zh.md)。

CLI 和 Lua SDK 统一使用 v0.6.0 源码。在源码目录执行 `npm ci` 和 `npm pack`。在 Defold 工程中引入同一提交的库 ZIP 或复制 minigame 目录。异步调用只放一个常驻 /minigame/pump.go。每个使用异步调用的组件都应转发 on_message，并在 final 中 detach。

```lua
local sdk = require "minigame.sdk"

function init(self)
    local info, issue = sdk.query("runtime.info", {})
    if not info then print(issue.code) return end
    print(info.platform)
    local id, err = sdk.request(self, "wx.checkSession", {}, function(owner, result, failure)
        if failure then print(failure.code) return end
        owner.wechat_session_checked = true
    end)
    if not id then print(err.code) end
end

function on_message(self, id, message, sender)
    sdk.on_message(self, id, message, sender)
end

function final(self)
    sdk.detach(self)
end
```

纯 Lua + JS 模式下，在游戏已有的窗口回调中调用 `sdk.on_window_event(self, event)`，成对转发失焦和恢复焦点事件。失焦时暂停轮询，恢复后在首次可用更新检查待处理任务。未接入这个可选回调时，Lua 仍可能跨桥，JS 会在宿主隐藏期间保留队列，等恢复可见后再投递。

Defold 只有一个窗口监听器。没有监听器的游戏可参考[统一示例](../example/api/apitest.script)，在常驻脚本中注册 `window.set_listener(sdk.on_window_event)` 并在退出时清理。业务仍订阅 `lifecycle.changed` 获取前后台事件。

检查 CLI 的 --json 报告、启动阶段和错误码。ABI_MISMATCH 需要重新构建配套的库和整包。HOST_ERROR 表示宿主失败，不能视为登录、广告奖励或支付成功。

[Lua API](API_zh.md) · [ABI 2](BRIDGE_ABI_2_zh.md)

微信专用接口见[官方声明生成的包装](WECHAT_API.md)。使用 `local wx = require "minigame.wechat"`，例如 `wx.get_network_type(self, {}, callback)`；参数和结果字段沿用官方名称。异步组件仍通过 sdk.on_message 接收回调，final 调用 sdk.detach。监听通过 sdk.stop 或生成的 off_xxx(self, id) 释放。生成器逐项梳理全部 387 个 Wx 声明成员：186 个原生生成处理器和 28 个监听停止方法；login 返回 {code}，check_session 成功返回空对象，不再复用旧业务入口。微信的 account.*、ui.*、system.* 纯转发服务已移除，其余逐项列明类型或所有权限制。广告、支付、存储和对象保留现有 SDK 契约。新增人工示例先在本地 wechat_api_arguments 配置参数。完整实时能力列表从 runtime.capabilities 分页读取，runtime.info 标明能力前缀是否为满足返回限额而截断。

## 7. 存档

`sys.save()`、`sys.load()` 与 `io.*` 无需改代码，由 `js/idb_store.js` 承接 Emscripten IDBFS 并写入宿主存储：

| 后端 | 默认平台 | 存储位置 | 注意 |
|---|---|---|---|
| `fs` | 微信、抖音 | `USER_DATA_PATH/defold-minigame/idb/`（`index.json` + 每文件一个 `.bin`） | 受宿主用户目录配额限制 |
| `storage` | TikTok | 键值存储（base64 编码） | 受单键大小限制，存档保持精简 |
| `memory` | `--persistence off` 或无持久化接口 | 仅内存 | 重启丢失（启动时警告） |

存档在 `main()` 前恢复，首帧即可 `sys.load()`。游戏归档每次从包内读取，不与存档混用。

## 8. 音频
检查 runtime.info 的 engineAudio。关闭时用 --assets 打包音频，用 sdk.create_audio(self, { src = "assets/bgm.mp3" }) 创建对象，检查错误后调用 player:play(self)。
## 9. 输入

- **触摸**：多点触摸事件直通引擎；Defold 默认将首指映射为 `MOUSE_BUTTON_LEFT`。
- **文本输入**：`gui.show_keyboard()` 拉起宿主键盘，运行时比对完整文本差异还原为字符、退格与回车（`on_input` 接收 `action.text`，不支持文本内移动光标）。
- **物理键盘 / 手柄**：小游戏不提供。

## 10. 画面与分辨率

- **像素比**：未开 `display.high_dpi` 时为 `1×`；开启后按 `html5.min_pixel_ratio` / `html5.max_pixel_ratio`（默认上限 `2`）约束，可用 `--pixel-ratio` 与 `--max-pixel-ratio` 覆盖，`window.get_display_scale()` 返回生效值。
- **屏幕方向与窗口变化**：方向在导出时写入 `game.json` 不可动态切换；宿主窗口缩放会同步画布，引擎下一帧生效。
- **WebGL**：优先 WebGL 2 并回退 WebGL 1（iOS < 15.2 直接用 WebGL 1；微信建议 iOS 15.5 以下避免 WebGL 2）。

## 11. 网络

- `http.request()` 走宿主 `request` 接口；上线前需在各平台后台配置合法域名（开发阶段可在开发者工具关闭校验）。
- WebSocket 走宿主 `connectSocket`（未验证，供原生扩展使用）。

![主包、引擎分包和资源文件在导出目录中的位置](images/package-zh.svg)

## 12. 包体与分包

导出前会按平台上限校验主包与总包：

| 部分 | 位置 | 大小（Defold 1.14.2 官方引擎） |
|---|---|---|
| 引擎胶水、加载器、适配层 | 主包 | 约 0.45 MB |
| 引擎二进制 | `engine` 分包 | 3 MB（Brotli 后 0.94 MB） |
| 游戏归档 | `engine` 分包 | 取决于游戏 |
| `--assets` 文件 | 主包 | 取决于游戏 |
| `--subpackage` 文件 | 各自的分包 | 取决于游戏 |

基础游戏归档随包分发。临近包体预算时，压缩纹理、裁剪闲置资源，再把非首屏内容拆到下方的微信外置内容归档。以最重场景校准 `html5.heap_size`，在目标机器上测冷启动、持续玩法和退场回落。见[微信性能验收方案](WECHAT_PERFORMANCE_zh.md)。

### 自己的分包

将按路径读取的散文件（音频、图片、数据）打入独立分包，不占 4 MB 主包：

```bash
node bin/defold-minigame.mjs export ... \
  --subpackage levels=./minigame_levels \
  --subpackage voices=./minigame_voices
```

导出器将各目录复制到 `<名字>/`、写入 `game.json`，并在缺少 `game.js` 时自动补占位入口（小游戏目录型分包必需）：

调用 sdk.request(self, "package.load", { name = "levels" }, callback)，成功后访问包内资源。

用 `sdk.query("package.list", { offset = 0 })` 读取最多 64 个包名及总数。`package.status` 接收 name，返回 downloaded、loaded、prefetching、loading。先订阅再请求，按组件在 final 解绑。

```lua
local id, err = sdk.subscribe(self, "package.progress", { name = "levels" }, function(owner, event, issue)
    if issue then return end
    owner.phase, owner.percent = event.phase, event.progress
end)
```

原生进度可缺失，按同一订阅的 prefetch / load 分别合并。以请求回调确认完成。提前退出用 sdk.stop(self, id)。微信和抖音可为目录分包配置 `"texts": ["note"]`，加载成功后 `sdk.query("package.text", { name = "levels", key = "note" })` 返回 text。仅接受声明的顶层 UTF-8 文本 note.txt，含外壳响应最多 4096 字节。TikTok 不提供此能力。

`diagnostics.log` 命令接受 message 和可选 level（info / warn / error）。限 512 个 UTF-16 码元，只传脱敏文本。用 `ads.rewarded.load` 请求预加载广告位 adUnitId，完成仅表示加载成功，不发奖励。

### 微信主包直启和后续资源

`--boot-layout main` 将 WASM 和 Defold Base 放入主包 `boot/`（替代默认 `engine` 分包）。`--package-config <文件>` 读取 JSON（源路径相对配置文件），配置主包资源、散文件分包（`from`）、Defold 命名 ZIP 归档（`archive`）及微信预下载策略（默认 `manual`，可选 `after-first-playable`）：

```json
{
  "main": [{ "from": "boot/title.png", "to": "assets/boot/title.png" }],
  "subpackages": {
    "next": { "archive": "build/packages/next.zip", "prefetch": "after-first-playable" },
    "voices": { "from": "voices" }
  }
}
```

业务可交互后调用 sdk.command("startup.first_playable", {})。用 sdk.load_content(self, "next", callback) 等待挂载。卸载依赖场景后调用 sdk.unload_content(self, "next")。

### 纯 2D 游戏引擎裁剪参考（`.appmanifest`）

导出器不将 `.appmanifest` 裁剪硬编码进 CLI，因为它依赖 Defold Extender 云端构建，且强依赖业务实际使用的子系统。对于无物理、无 3D 模型、无瓦片地图、无录屏、无 WAV 音频、未开启 BasisU 纹理压缩且不使用动态内容归档的纯 2D 休闲小游戏，可在 `game.project` 的 `native_extension.app_manifest` 中引用参考模板 [`example/api/casual_2d.appmanifest`](../example/api/casual_2d.appmanifest)。

- 使用 `sdk.load_content(self, name, callback)` / Defold 内容归档时**不得**裁剪 `liveupdate`；启用纹理压缩时**不得**裁剪 `basis_transcoder` / `graphics_transcoder_basisu`；音频解码器按实际素材保留（`.ogg` 依赖 `tremolo`/`decoder_ogg`，`.wav` 依赖 `decoder_wav`）。
- 启用 `.appmanifest` 会在构建期访问 Defold Extender 云端服务，跨引擎版本升级时可能需要通过官方 App Manifest Generator 同步符号名。


## 13. 重复导出

三平台都计入保留文件大小。共享项目配置 JSON 损坏时先修复再导出。清单所有权与产物列表不一致时，即使传入 `--force` 也停止。

向同一目录重复导出具备事务保障：

- 文件先在同级暂存目录生成、计算 SHA-256 并校验，再在锁内原子替换；失败不影响旧导出。
- 仅管理自有顶层路径（`game.js`、`game.json`、`project*.config.json`、`js/`、`engine/`、`assets/`、声明的分包、清单），其余文件原样保留，移除的分包会被清理。
- 自有路径内出现手工修改或未知文件会中断导出，确认覆盖需传 `--force`。
- `project.config.json` 和 `project.private.config.json` 保留开发者工具的改动，再次导出仅同步 App ID、工程类型（传 `--name` 时同步名称）；`--force` 恢复默认模板。
- 若替换中途进程被杀残留 `.lock` / `.staging-*` / `.backup-*`，下次导出会停下并报告路径。

## 14. 兼容性清单
检查 CLI 的 --json 报告、启动阶段和错误码。ABI_MISMATCH 需要重新构建配套的库和整包。HOST_ERROR 表示宿主失败，不能视为登录、广告奖励或支付成功。

[Matrix](../support-matrix.json) · [M5](RELEASING.md)
