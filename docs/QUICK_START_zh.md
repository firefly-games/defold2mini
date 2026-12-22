# 快速开始

四步将 Defold 工程转换为开发者工具可直接打开的小游戏工程。

## 准备

| 需要 | 说明 |
|---|---|
| Node.js 22+ | 克隆后执行一次 `npm install`；导出的小游戏运行时无外部依赖 |
| Defold 编辑器 | 用于打 HTML5 包（已核对：1.14.0、1.14.1） |
| 开发者工具 | 微信开发者工具、抖音开发者工具或 TikTok `ttmg` |
| App ID | 从平台后台获取（TikTok 为 Client Key） |

## 1. 在 Defold 里打 HTML5 包

1. 选择 **Project > Bundle > HTML5 Application**。
2. **Architectures** 保留 `wasm-web`（线程版 pthread 构建会被忽略），**Variant** 选 **Release**。
3. 点击 **Create Bundle** 生成 `<工程名>/` 目录（含 `index.html`、`dmloader.js`、`<工程名>_wasm.js`、`<工程名>.wasm` 和 `archive/`）。

> [!TIP]
> 运行 `node bin/defold-minigame.mjs inspect --bundle <目录>` 可只读检查引擎版本、包体大小和 WASM 特性。

## 2. 导出小游戏工程

```bash
git clone --branch v0.1.1 --depth 1 https://github.com/AnranS/defold_for_minigame.git
cd defold_for_minigame
npm install

node bin/defold-minigame.mjs export \
  --bundle   ~/bundles/MyGame \
  --platform wechat \
  --appid    wx0123456789abcdef \
  --output   ~/minigame/mygame-wechat
```

- `--platform`：`wechat`、`douyin` 或 `tiktok`（每次针对一个平台）。
- `--output`：空目录或本工具导出过的目录，不能与 `--bundle` 互相包含。
- `--orientation`：默认按 `display.width`/`height` 自动判断，可用 `portrait` / `landscape` 覆盖。
- `--subpackage 名字=目录`：把音频/图片等散文件放进独立分包，不占 4 MB 主包（详见[包体与分包](USAGE_zh.md#12-包体与分包)）。

导出成功输出示例：

```text
Exported MyGame (Defold 1.14.1) for WeChat Mini Game
  output          /Users/you/minigame/mygame-wechat
  orientation     portrait
  main package    422.2 KB of 4.00 MB
  engine package  3.25 MB (engine 922.5 KB from 2.89 MB, archive 2.35 MB)
  total           3.66 MB of 30.00 MB
  html5.run       bridged to the minigame Lua module
```

## 3. 接入 Lua SDK（可选）

仅需运行游戏可跳过；要使用登录、存储、分享、广告、支付等平台能力：

1. 在 `game.project` 的 **Dependencies** 中添加同版本依赖（须与导出工具版本一致），然后执行 **Project > Fetch Libraries**：

   ```text
   https://github.com/AnranS/defold_for_minigame/archive/refs/tags/v0.1.1.zip
   ```

2. 将 `/minigame/minigame.go` 加入启动 collection（回调中操作 `gui.*` 的 GUI 脚本还需在自己的 `update()` 中调用 `minigame.update()`）。
3. 在脚本中调用（编辑器/桌面端安全降级，`is_available()` 返回 `false`）：

   ```lua
   local minigame = require "minigame.minigame"

   function init(self)
       if minigame.is_available() then
           print("running on", minigame.platform())
       end
       minigame.login(function(code, err)
           if err then
               print("login failed:", err)
           else
               print("send this code to your server:", code)
           end
       end)
   end
   ```

修改脚本后重复导出到同一 `--output` 目录是安全的，工具仅替换自己拥有的文件。

## 4. 在开发者工具里运行

### 微信小游戏

通过 **小游戏 > 导入项目** 导入输出目录并填入 App ID。真机点 **预览** 扫码（iOS 需在公众平台开启高性能模式，`game.json` 已内置对应开关）。

### 抖音小游戏

按小游戏类型导入输出目录并填入 App ID。抖音开发者工具打开后会重写 `project.config.json`，后续重复导出会自动保留其配置。

### TikTok Mini Game

首次使用先执行 `ttmg setup` 与 `ttmg login`，然后在输出目录运行（需 TikTok 43.4.0+ 客户端）：

```bash
cd ~/minigame/mygame-tiktok
ttmg init     # 填入导出时的 Client Key
ttmg dev
```

> [!IMPORTANT]
> TikTok 默认关闭引擎声音，请用 `minigame.inner_audio()` 配合 `--assets` 或 `--subpackage` 播放；原因见[音频](USAGE_zh.md#8-音频)。

## 遇到问题

启动失败会弹窗并在控制台输出 `[DefoldMiniGame]` 阶段日志：

| 日志停在 | 可能原因 |
|---|---|
| `1/5 loading subpackage 'engine'` | 分包未加载成功；检查网络、`game.json`，微信勿用游客模式 |
| `instantiating engine/dmengine.wasm.br` | 宿主不支持所用 WASM 特性或基础库版本过低 |
| `the engine glue is loaded; waiting for the runtime` | 引擎初始化抛错，查看紧随其后的报错 |
| 无任何 `[DefoldMiniGame]` 日志 | `game.js` 未执行，检查 App ID 与项目类型 |
| `archive file … is N bytes…, export recorded M` | 开发者工具混用新旧文件；重新编译或清理编译缓存 |

## 下一步

- [使用指南](USAGE_zh.md)：全部选项、平台差异、存档、音频、分包与 FAQ。
- [Lua SDK 参考](API_zh.md)：全部 49 个函数说明。
- [架构](ARCHITECTURE.md)：导出器与运行时内部设计。
