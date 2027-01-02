# 快速开始

Defold 1.14.2 · ABI 2 · v0.6.0

## 准备

| 需要 | 说明 |
|---|---|
| Node.js 22.12.0+ | 克隆后执行一次 `npm install`；导出的小游戏运行时无外部依赖 |
| Defold 编辑器 | 用于打 HTML5 包（已核对：1.14.2） |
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
npm ci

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
Exported MyGame (Defold 1.14.2) for WeChat Mini Game
  ...
```

## 3. 接入 Lua SDK（可选）

CLI 和 Lua SDK 统一使用 v0.6.0 源码。在源码目录执行 `npm ci` 和 `npm pack`。在 Defold 工程中引入同一提交的库 ZIP 或复制 minigame 目录。异步调用只放一个常驻 /minigame/pump.go。每个使用异步调用的组件都应转发 on_message，并在 final 中 detach。

```lua
local sdk = require "minigame.sdk"

function init(self)
    local info, issue = sdk.query("runtime.info", {})
    if not info then print(issue.code) return end
    print(info.platform)
    local id, err = sdk.request(self, "account.check_session", {}, function(owner, result, failure)
        if failure then print(failure.code) return end
        owner.valid = result.valid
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
> TikTok 默认关闭引擎声音，请用 `sdk.create_audio(self, options)` 配合 `--assets` 或 `--subpackage` 播放；原因见[音频](USAGE_zh.md#8-音频)。

检查 CLI 的 --json 报告、启动阶段和错误码。ABI_MISMATCH 需要重新构建配套的库和整包。HOST_ERROR 表示宿主失败，不能视为登录、广告奖励或支付成功。

[Lua API](API_zh.md) · [CLI](USAGE_zh.md)