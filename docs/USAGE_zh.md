# Defold Mini Game 使用指南

本文是 CLI 选项、三平台差异、运行时行为（存档、音频、输入、画面、网络、分包）与常见问题的完整参考。首次导出请先看[快速开始](QUICK_START_zh.md)。

> [!WARNING]
> **v0.3.0 为实验版。** 启动、渲染、触摸、存档、分包和 Lua SDK 已用本仓库测试应用在三平台跑通（微信/抖音开发者工具及微信、抖音、TikTok 的 iOS/Android 真机；音频在微信和抖音跑通）。[兼容性清单](#14-兼容性清单)中标为“未验证”的能力请结合自己项目实测。

## 1. 环境准备

- **Node.js 22+**。克隆仓库后执行一次 `npm install`；导出的小游戏运行时无外部依赖。
- **Defold**。已核对 1.14.0 和 1.14.1（见[支持的 Defold 版本](#15-支持的-defold-版本)）。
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
| `shader.exclude_gles_sm100` | 兼容 iOS < 15.2 时设为 `0` | 老 iOS 退回 WebGL 1，Defold 1.14.1+ 默认不打 WebGL 1 着色器 |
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
| `--appid` | 平台 App ID（TikTok 填 Client Key） |
| `--output` | 空目录或本工具导出过的目录，不能与 `--bundle` 互相包含 |

### 可选参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--name` | 包的可执行名 | 开发者工具中显示的工程名 |
| `--orientation` | `auto` | `portrait`、`landscape` 或 `auto`（按 `display.width`/`height` 判断） |
| `--heap-size <MB>` | 工程 `html5.heap_size` | WebAssembly 初始堆（32–2048 MB） |
| `--pixel-ratio <auto\|数值>` | `auto` | 画布像素比（`auto` 在开 `display.high_dpi` 时取设备像素比，否则 `1`） |
| `--max-pixel-ratio <数值>` | 工程 `html5.max_pixel_ratio`，默认 `2` | `auto` 模式像素比上限 |
| `--engine-audio <auto\|on\|off>` | `auto` | 引擎 Web Audio 混音器（`auto` 在 TikTok 关闭） |
| `--persistence <auto\|fs\|storage\|off>` | `auto` | 存档后端（`auto` 在 TikTok 用 `storage`，其余用 `fs`） |
| `--assets <目录>` | 无 | 将散文件复制到 `assets/`（计入主包） |
| `--subpackage <名字>=<目录>` | 无 | 将目录打包为可按需加载的分包（可重复，见[第 12 节](#12-包体与分包)） |
| `--boot-layout <布局>` | `engine-subpackage` | 微信还支持 `main`（WASM + Base 归档放主包 `boot/`） |
| `--package-config <文件>` | 无 | 配置主包资源、分包、微信内容 ZIP 与预下载策略的 JSON |
| `--all-packages` | 关闭 | `build` 向 Defold 1.14.2 Bob 透传该项，生成 Base 与命名归档 |
| `--settings <文件>` | 无 | `build` 时传入 Bob 项目设置覆盖文件 |
| `--loading-text <文字>` | 平台默认 | 启动加载提示文案（空字符串则隐藏） |
| `--engine-arg <参数>` | 无 | 追加引擎启动参数（可重复） |
| `--total-limit-mb <MB>` | 平台上限 | 覆盖总包上限（如抖音开通虚拟支付为 `30`） |
| `--no-brotli` | 关闭 | 不压缩 `dmengine.wasm` |
| `--allow-wasm-feature <名称>` | 无 | 放行被拦截的 WASM 特性（可重复） |
| `--allow-missing-bridge` | 关闭 | 胶水无 `eval` 时仍导出（Lua SDK 不可用） |
| `--force` | 关闭 | 覆盖手工改过的自有文件并重置工程配置文件 |
| `--json` | 关闭 | 输出 JSON 结果 |

## 4. 导出产物

![主包里是入口、配置、适配层和引擎模块；engine 分包里是压缩后的官方引擎和游戏归档](images/package-zh.svg)

```text
<output>/
├── .defold-mini-game-export.json   所有权清单（大小与 SHA-256）
├── game.js                         平台入口
├── game.json                       屏幕方向与分包声明
├── project.config.json             开发者工具工程配置
├── project.private.config.json     仅微信
├── adapter.js                      浏览器环境适配入口
├── js/
│   ├── boot_config.js              本次导出参数
│   ├── bootstrap.js                平台公共启动流程
│   ├── platform_runtime.js         宿主选择（wx / tt / TTMinis.game）
│   ├── primitives.js               运行时公共原语（计时、base64、UTF-8）
│   ├── env/                        适配子模块：canvas、dom、input、audio、network
│   ├── loader.js                   分包/归档加载与引擎启动
│   ├── packages.js                 分包与外置内容归档管理
│   ├── idb_store.js                面向 IDBFS 的 IndexedDB 实现
│   ├── bridge.js                   Lua ⇄ 宿主桥
│   └── defold_engine.js            单作用域封装的 dmloader.js + 引擎胶水
├── engine/                         engine 分包（--boot-layout main 时改为 boot/）
│   ├── game.js                     目录型分包必需的占位入口
│   ├── dmengine.wasm.br            Brotli 压缩引擎二进制
│   └── archive/*.bin               游戏归档（加 .bin 以通过微信上传白名单）
├── assets/                         传 --assets 或 package-config main 时生成
└── <名字>/                         每个 --subpackage 对应目录（缺省时补占位 game.js）
```

除 `engine/` 和业务分包外均计入 4 MB 主包上限（Defold 1.14.1 官方引擎约 0.42 MB）。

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

TikTok 不是抖音别名：入口、配置与命名空间均不同，且宿主同时暴露 `wx`/`tt` 兼容别名（运行时优先识别 `TTMinis.game`）。TikTok 有三项特殊约束：

- **禁止写文件系统与调用 `getStorageInfoSync`**：可能导致客户端退出；存档默认走键值存储（[存档](#7-存档)），Lua 桥也会拦截相关调用。
- **引擎声音默认关闭**：Defold 混音器播放方式曾在真机测试中导致崩溃，请改用 `minigame.inner_audio()`（[音频](#8-音频)）。
- **无 `onShareAppMessage`**：`minigame.set_share_content()` 返回 `false` 及原因，请用 `minigame.share()` 主动拉起分享。

## 6. Lua SDK

![一次 SDK 调用怎样穿过 Lua 桥：html5.run 发出 call 命令，桥调用宿主接口，结果入队，每帧 poll 一次，Lua 回调收到结果](images/bridge-zh.svg)

### 接入

1. 在 `game.project` 的 **Dependencies** 中添加同版本依赖，执行 **Project > Fetch Libraries**：

   ```text
   https://github.com/firefly-games/defold2mini/archive/refs/tags/v0.3.0.zip
   ```

2. 把 `/minigame/minigame.go` 加入启动 collection（或在自有脚本中每帧调用 `minigame.update()`）。
3. `local minigame = require "minigame.minigame"`。

### 回调约定

回调签名为 `(result, err)`（失败时 `result` 为 `nil`，成功时 `err` 为 `nil`），并在调用 `minigame.update()` 的脚本上下文中执行：

- 自己调用 `minigame.update()` 的脚本只接收自己发起的回调。
- 未调用它的脚本由 `minigame.go`（或其它轮询脚本）代为派发。

回调中操作 `gui.*` 的 GUI 脚本**必须**在自己的 `update()` 里调用 `minigame.update()`，否则会报 `"Node used in the wrong scene"`。

### 日志

Release 构建会丢弃 `print()`。请用 `minigame.log(message, level)`（`"info"` / `"warn"` / `"error"`）输出到宿主控制台。

### 常用功能

```lua
minigame.login(function(code, err) ... end)
minigame.storage_set("level", "5")
local level = minigame.storage_get("level", "1")
minigame.show_toast("已保存", { icon = "success" })
minigame.show_modal({ title = "退出", content = "确定退出吗？" }, function(confirmed) ... end)
minigame.set_share_content({ title = "来和我一起玩", query = "from=share" }) -- TikTok 请改用 share()
minigame.on_hide(function() sys.save(save_file, state) end)
local safe = minigame.get_safe_area()
local capsule = minigame.get_menu_button_rect()
```

### 广告与游戏圈

```lua
-- 激励视频
local ad = minigame.create_rewarded_video_ad("adunit-xxxxxxxx")
ad:show(function(ended, err)
    if ended then give_reward() end
end)

-- Banner 广告（自动刷新 + 底部居中对齐）
local banner = minigame.create_banner_ad("adunit-banner", { left = 0, top = 0, width = 300 }, { adIntervals = 30 })
banner:on_resize(function(res)
    local info = minigame.get_system_info()
    banner:set_style({ left = (info.windowWidth - res.width) / 2, top = info.windowHeight - res.height })
end)
banner:show()

-- 微信原生模板广告与游戏圈
local custom = minigame.create_custom_ad("adunit-custom", { left = 0, top = 80, fixed = true })
local club = minigame.create_game_club_button({ type = "image", icon = "green", style = { left = 10, top = 76, width = 40, height = 40 } })
minigame.get_game_club_data({ { type = 1 }, { type = 4 } }, function(res, err) ... end)
```

微信广告说明：微信后台新建的 Banner 广告位已自动升级为原生模板广告，请使用 `create_custom_ad()`（`create_banner_ad()` 保留用于存量微信 Banner 位及抖音）；微信“封面广告”（开屏广告）在公众平台后台一键开通、无前端 API，游戏内自控启动广告可使用 `create_custom_ad()` 或 `create_interstitial_ad()`，若宿主提供 `createSplashAd` 可直接调用 `create_splash_ad()`。

广告层级与防穿帮建议：宿主广告与 `create_game_club_button()` 位于客户端原生覆盖层，层级始终高于游戏主 WebGL 画布（与 Defold 内部 `order` 无关）。放置 `BannerAd` / `CustomAd` 时应结合 `get_system_info()`、`safeArea` 与 `on_resize` 避开交互按钮；拉起全屏激励视频或插屏广告前，建议先隐藏在屏的 `BannerAd` / `CustomAd` / `GameClubButton`，同时关闭触发弹窗并叠加一层不透明纯黑遮罩（避免 Android 互动/拼图类激励视频中间容器加载或合成异常时透出游戏按钮），待广告关闭或失败回调后再撤去遮罩继续游戏。

### 支付

```lua
minigame.request_payment(options, function(paid, err) ... end)
```

`options` 原样透传给各平台支付接口（字段差异请参考对应平台文档）：

| 平台 | 实际调用 |
|---|---|
| 微信 | `wx.requestMidasPayment` |
| 抖音 | `tt.requestGamePayment` |
| TikTok | `TTMinis.game.pay` |

### 没有封装的接口

可用 `minigame.has("接口名")` 检测支持情况，并直接透传调用任意宿主接口：

```lua
minigame.call("getSetting", {}, function(result, err) ... end)          -- 异步 success/fail
local info = minigame.call_sync("getAccountInfoSync")                    -- 同步位置参数
local id = minigame.on("onMemoryWarning", function(event) ... end)       -- 事件订阅
minigame.off(id)
local banner = minigame.create("createBannerAd", { adUnitId = "...", style = { left = 0, top = 0, width = 300 } })
banner:invoke("show")
banner:destroy()
```

### 不在小游戏里

在编辑器、桌面端和普通 HTML5 构建中，`minigame.is_available()` 返回 `false`，查询接口返回默认值，异步回调立即收到 `"not running in a mini game"`，无需额外平台判断。

### `html5.run()`

小游戏禁用 `eval`。导出器将引擎唯一一处 `eval` 重定向到 Lua 桥，仅接受 `minigame` 指令，传入其它字符串将抛出 Lua 错误。

全部 54 个函数详见 [Lua SDK 参考](API_zh.md)。

## 7. 存档

`sys.save()`、`sys.load()` 与 `io.*` 无需改代码，由 `js/idb_store.js` 承接 Emscripten IDBFS 并写入宿主存储：

| 后端 | 默认平台 | 存储位置 | 注意 |
|---|---|---|---|
| `fs` | 微信、抖音 | `USER_DATA_PATH/defold-minigame/idb/`（`index.json` + 每文件一个 `.bin`） | 受宿主用户目录配额限制 |
| `storage` | TikTok | 键值存储（base64 编码） | 受单键大小限制，存档保持精简 |
| `memory` | `--persistence off` 或无持久化接口 | 仅内存 | 重启丢失（启动时警告） |

存档在 `main()` 前恢复，首帧即可 `sys.load()`。游戏归档每次从包内读取，不与存档混用。

## 8. 音频

Defold 在 WebAssembly 中混音并通过 Web Audio 播放音频块：

| 平台 | 引擎混音器 | 宿主接口 |
|---|---|---|
| 微信 | 开 | `wx.createWebAudioContext()` |
| 抖音 | 开 | `tt.getAudioContext()` |
| TikTok | 默认关 | 无 |

切后台自动挂起、回前台恢复。TikTok 上 `minigame.has_engine_audio()` 为 `false`、`sound.play()` 静音，请将音频作为散文件（通过 `--assets` 或[自己的分包](#自己的分包)）交给宿主播放器：

```lua
if not minigame.has_engine_audio() then
    local bgm = minigame.inner_audio("assets/audio/bgm.mp3", { loop = true })
    bgm:play()
end
```

```bash
node bin/defold-minigame.mjs export ... --assets ./minigame_assets
# ./minigame_assets/audio/bgm.mp3 → 包内 assets/audio/bgm.mp3
```

`--engine-audio on` 可强制在 TikTok 启用混音器（未验证，该播放方式曾在真机测试中导致崩溃）。

## 9. 输入

- **触摸**：多点触摸事件直通引擎；Defold 默认将首指映射为 `MOUSE_BUTTON_LEFT`。
- **文本输入**：`gui.show_keyboard()` 拉起宿主键盘，运行时比对完整文本差异还原为字符、退格与回车（`on_input` 接收 `action.text`，不支持文本内移动光标）。
- **物理键盘 / 手柄**：小游戏不提供。

## 10. 画面与分辨率

- **像素比**：未开 `display.high_dpi` 时为 `1×`；开启后按 `html5.min_pixel_ratio` / `html5.max_pixel_ratio`（默认上限 `2`）约束，可用 `--pixel-ratio` 与 `--max-pixel-ratio` 覆盖，`window.get_display_scale()` 返回生效值。
- **屏幕方向与窗口变化**：方向在导出时写入 `game.json` 不可动态切换；宿主窗口缩放会同步画布，引擎下一帧生效。
- **安全区**：使用 `minigame.get_safe_area()` 和 `minigame.get_menu_button_rect()` 避开刘海与胶囊按钮。
- **WebGL**：优先 WebGL 2 并回退 WebGL 1（iOS < 15.2 直接用 WebGL 1；微信建议 iOS 15.5 以下避免 WebGL 2）。

## 11. 网络

- `http.request()` 走宿主 `request` 接口；上线前需在各平台后台配置合法域名（开发阶段可在开发者工具关闭校验）。
- WebSocket 走宿主 `connectSocket`（未验证，供原生扩展使用）。

## 12. 包体与分包

导出前会按平台上限校验主包与总包：

| 部分 | 位置 | 大小（Defold 1.14.1 官方引擎） |
|---|---|---|
| 引擎胶水、加载器、适配层 | 主包 | 约 0.42 MB |
| 引擎二进制 | `engine` 分包 | 2.89 MB（Brotli 后 0.92 MB） |
| 游戏归档 | `engine` 分包 | 取决于游戏 |
| `--assets` 文件 | 主包 | 取决于游戏 |
| `--subpackage` 文件 | 各自的分包 | 取决于游戏 |

游戏归档暂不支持从 CDN 加载。超总包上限需压缩纹理、裁剪资源或使用 Defold Live Update（未验证）/ 下方微信外置内容归档。建议按实际占用调小 `html5.heap_size`（默认 256 MB 对微信 iOS 1–1.4 GB 内存限制及低端机偏高）。

### 自己的分包

将按路径读取的散文件（音频、图片、数据）打入独立分包，不占 4 MB 主包：

```bash
node bin/defold-minigame.mjs export ... \
  --subpackage levels=./minigame_levels \
  --subpackage voices=./minigame_voices
```

导出器将各目录复制到 `<名字>/`、写入 `game.json`，并在缺少 `game.js` 时自动补占位入口（小游戏目录型分包必需）：

```lua
minigame.load_subpackage("levels", function(loaded, err)
    if not loaded then print("levels failed:", err); return end
    minigame.inner_audio("levels/boss.mp3", { loop = true }):play()
end, function(percent) print("levels", percent, "%") end)
```

- 加载后可通过 `<名字>/...` 访问，重复加载直接成功；`minigame.info().subpackages` 返回已声明列表。
- 命名规则：`[a-zA-Z][a-zA-Z0-9_-]{0,31}`，不可与 `engine`、`js`、`assets` 冲突。隐藏文件（`.`）会被跳过，非白名单扩展名会警告。
- 已在微信/抖音开发者工具及真机验证（加载、读文件、播音频），在 TikTok 真机验证加载（TikTok 禁止文件访问，需通过 `inner_audio()` 等宿主接口使用）。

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

首屏可交互时调 `minigame.mark_first_playable()` 触发预下载，也可手动调 `minigame.pre_download_subpackage()`；加载依赖外置 ZIP 的场景前等待 `minigame.load_content()` 完成，场景卸载后调 `minigame.unload_content()` 释放。完整样例见[启动样例](../demo/startup/README.md)与[微信启动优化方案](WECHAT_STARTUP_PLAN_zh.md)。

### 纯 2D 游戏引擎裁剪参考（`.appmanifest`）

导出器不将 `.appmanifest` 裁剪硬编码进 CLI，因为它依赖 Defold Extender 云端构建，且强依赖业务实际使用的子系统。对于无物理、无 3D 模型、无瓦片地图、无录屏、无 WAV 音频、未开启 BasisU 纹理压缩且不使用动态内容归档的纯 2D 休闲小游戏，可在 `game.project` 的 `native_extension.app_manifest` 中引用参考模板 [`example/casual_2d.appmanifest`](../example/casual_2d.appmanifest)。

- 使用 `minigame.load_content()` / Defold 内容归档时**不得**裁剪 `liveupdate`；启用纹理压缩时**不得**裁剪 `basis_transcoder` / `graphics_transcoder_basisu`；音频解码器按实际素材保留（`.ogg` 依赖 `tremolo`/`decoder_ogg`，`.wav` 依赖 `decoder_wav`）。
- 启用 `.appmanifest` 会在构建期访问 Defold Extender 云端服务，跨引擎版本升级时可能需要通过官方 App Manifest Generator 同步符号名。

某纯 2D 休闲项目在 Defold 1.14.2 `wasm-web`（`--boot-layout main`，Brotli 11）下的体积对拍参考：

| 指标 | Stock 1.14.2 | 启用 `casual_2d.appmanifest` | 变化 |
|---|---:|---:|---:|
| WASM 原始体积（`dmengine.wasm`） | 3,073.5 KiB | 2,020.4 KiB | -1,053.0 KiB（-34.3%） |
| WASM Brotli 体积（`boot/dmengine.wasm.br`） | 960.1 KiB | 647.1 KiB | -313.0 KiB（-32.6%） |
| WASM 定义体数量 | 4,989 | 3,260 | -1,729（-34.7%） |
| 微信主包总大小（上限 4.00 MiB） | 3,189.4 KiB | 2,876.3 KiB | -313.1 KiB（-9.8%） |

注：上述仅完成静态体积与定义体对拍，中低端 Android 真机冷启动解压/编译耗时仍待单独实测。

## 13. 重复导出

向同一目录重复导出具备事务保障：

- 文件先在同级暂存目录生成、计算 SHA-256 并校验，再在锁内原子替换；失败不影响旧导出。
- 仅管理自有顶层路径（`game.js`、`game.json`、`project*.config.json`、`adapter.js`、`js/`、`engine/`、`assets/`、声明的分包、清单），其余文件原样保留，移除的分包会被清理。
- 自有路径内出现手工修改或未知文件会中断导出，确认覆盖需传 `--force`。
- `project.config.json` 和 `project.private.config.json` 保留开发者工具的改动，再次导出仅同步 App ID、工程类型（传 `--name` 时同步名称）；`--force` 恢复默认模板。
- 若替换中途进程被杀残留 `.lock` / `.staging-*` / `.backup-*`，下次导出会停下并报告路径。

## 14. 兼容性清单

| 功能 | 状态 |
|---|---|
| 精灵、文字、GUI | 已在微信/抖音开发者工具及三平台 iOS/Android 真机验证 |
| 3D（运行时网格、自定义渲染脚本与材质） | `demo/island` 已在微信开发者工具验证 |
| 粒子、瓦片地图、物理 | 引擎原生能力，未验证 |
| 触摸 / 多点触控 | 触摸已在三平台验证；多点触控通过模拟宿主测试 |
| `sys.save` / `sys.load` / `io.*` | `sys.save`/`load` 已在三平台验证；`io.*` 通过模拟宿主测试 |
| `http.request` / `gui.show_keyboard` | 通过模拟宿主测试（`gui.show_keyboard` 为基础实现） |
| 引擎声音 | 微信/抖音已验证；TikTok 默认关闭 |
| `minigame` Lua SDK | 自动测试项在微信/抖音和 TikTok 全部通过（TikTok 不支持 `set_share_content`）；登录/广告/支付等交互项需手动测试 |
| 业务分包（`--subpackage`） | 微信/抖音已验证（加载/读文件/播音频）；TikTok 真机验证加载 |
| `html5.run` 执行 JS、WASM 线程/SIMD/异常 | 不支持（导出拦截） |
| 带 JS 库的原生扩展、Live Update | 未验证 |
| 物理键盘、手柄、全屏、指针锁定、编辑器热重载 | 小游戏不支持 |

## 15. 支持的 Defold 版本

导出按 `dmloader.js` 与胶水结构放行而非绑定版本号，同时支持旧式（`<= 1.14.0`）与会话式 `GameStartup`（`>= 1.14.1`）两代加载器；未列出版本会带警告导出。

| Defold | 加载器设计 | 状态 |
|---|---|---|
| 1.14.2 | 会话式（`GameStartup`） | 静态核对、模拟宿主与微信开发者工具（3.18.1） |
| 1.14.1 | 会话式（`GameStartup`） | 静态核对、模拟宿主、微信/抖音开发者工具及三平台 iOS/Android 真机 |
| 1.14.0 | 旧式（`_preloadAndCallMain`） | 静态核对与模拟宿主测试 |

[`support-matrix.json`](../support-matrix.json) 为唯一事实源。静态核对新版本（仅下载解析编译）：

```bash
node scripts/verify_engine.mjs --version 1.14.2
node scripts/verify_engine.mjs --version 1.14.1 --sha1 ee283d4dad9fa451dd6399d83602e1dc25133681
node scripts/verify_engine.mjs --version 1.14.0 --sha1 d295ed4edff2e49072719835713e625f409849f1
```

不装 Defold 用真引擎测试开发者工具，可查看[发布流程](RELEASING.md)中 `scripts/fetch_example_bundle.mjs` 与 `scripts/devtools_probe.mjs` 的用法。

## 16. 常见问题

**导出提示使用了 SIMD、线程或异常。**
请换回单线程 `wasm-web` 官方构建（`--allow-wasm-feature` 可强制放行，但宿主大概率拒载）。

**导出提示 `dmloader.js does not match the layout`。**
该 Defold 版本改动了 HTML5 加载器结构，请附版本号反馈。

**开发者工具中 `loadSubpackage` 失败。**
确认导入整个输出目录且类型为小游戏、使用真实 App ID（微信游客模式禁用分包），业务分包需已通过 `--subpackage` 声明。

**启动后黑屏或报错 `"Unable to get a valid shader"`。**
老 iOS（< 15.2）回退 WebGL 1 时缺少着色器，请在 `game.project` 设 `shader.exclude_gles_sm100 = 0`（见[第 2 节](#2-打-html5-包)）。

**启动日志报归档大小不一致（`is N bytes… recorded M`）。**
工程打开时重复导出导致开发者工具混用新旧文件，重新编译或清理编译缓存即可。

**回调报错 `"Node used in the wrong scene"`。**
请在对应 GUI 脚本自身的 `update()` 中调用 `minigame.update()`（见[第 6 节](#6-lua-sdk)）。

**控制台无 `print()` 输出 / 开发者工具仅约 1 FPS。**
Release 构建会丢弃 `print()`（请改用 `minigame.log()` 或打 Debug 包）；约 1 FPS 是窗口在后台或被遮挡所致，切到前台即可。

**更新游戏后存档还在吗？能在编辑器里导出吗？**
存档与归档分开存放，更新不丢存档。暂不支持编辑器集成，仅命令行导出。
