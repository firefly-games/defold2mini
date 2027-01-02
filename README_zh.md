# Defold Mini Game · v0.6.0

<img src="docs/images/banner-zh.svg" alt="Defold 打出的 HTML5 包（dmloader.js、引擎胶水、引擎二进制、归档）经过 defold-minigame export 一条命令，变成微信、抖音或 TikTok 的小游戏工程。" />

ABI 2，实验性支持。将 Defold 1.14.2 单线程 HTML5 包转换为小游戏工程。SDK 可选，运行时只接收已登记的服务。

[English](README.md) · [中文](README_zh.md) · [快速开始](docs/QUICK_START_zh.md) · [使用指南](docs/USAGE_zh.md) · [示例](example/README.md) · [Lua API](docs/API_zh.md) · [统一验收](docs/ACCEPTANCE_zh.md) · [分支与版本管理](docs/VERSIONING_zh.md)

## 从版本标签对应的源码运行

微信项目可直接使用[游戏客户端](docs/WECHAT_OFFLINE_zh.md)，接入分享、推荐、广告、回放、好友榜和云存档。CLI 和 Lua 库应来自同一修订。候选版本打标签前，请使用本地 SDK。

```bash
npm ci
npm pack
node bin/defold-minigame.mjs export --bundle ./html/MyGame --platform wechat --appid "$APP_ID" --output ./out/wechat
```

Node ≥ 22.12.0。使用相同提交的 Defold 库，异步调用在常驻集合放一个 `/minigame/pump.go`。旧客户端需要按[迁移计划](docs/MIGRATION_zh.md)更新并重打整包。

```lua
local sdk = require "minigame.sdk"
local info, err = sdk.query("runtime.info", {})
```

## 验证范围

微信在 **Project → Bundle → Mini Game — WeChat… → Message delivery** 选择 **Pure Lua + JS** 或 **Native Extension**，点 **Save and Export** 重新构建。默认使用轮询，本仓示例选择原生通知。详见[双模式接入指南](docs/WECHAT_NOTIFY_zh.md)。下表记录标准引擎的验证范围。

Defold 1.14.2 · release · wasm-web · `6e41e89fcfe6b560631b4387edbe3740c398f73c`

| 平台 | 开发工具 | 正式包 iOS + Android |
|---|---|---|
| wechat | verified | not-run |
| douyin | not-run | not-run |
| tiktok | not-run | not-run |

微信两种投递模式均已用诊断包验证 Android 和 iOS 的前后台与消息投递。表格单独记录完整正式包。详见[版本说明与迁移步骤](CHANGELOG.md)和[真机记录](docs/WECHAT_NOTIFY_zh.md)。 [Matrix](support-matrix.json)

<img src="docs/images/architecture-zh.svg" alt="导出时：读取 Defold HTML5 包，校验大小、哈希、WebAssembly 特性和加载器结构，把 dmloader.js 和引擎胶水合成进一个作用域模块，生成主包和 engine 分包。运行时自上而下四层：你的游戏；原样运行的 Defold 引擎；本项目提供的适配层；宿主 wx、tt 或 TTMinis.game。" />

微信内容样例的默认分包布局实测主包约 0.45 MB，WASM 从约 3 MB 压缩到 0.94 MB。

<img src="docs/images/package-zh.svg" alt="主包只有入口、配置、适配层和引擎模块，约 0.45 MB，上限 4 MB。engine 分包里是 Brotli 压缩后的官方引擎（3 MB 压到 0.94 MB）和游戏归档。总包上限：微信 30 MB  ·  抖音 20 MB  ·  TikTok 30 MB。" />

<img src="docs/images/bridge-zh.svg" alt="ABI 2 请求经静态登记的服务调用宿主，结果排队，由唯一的 pump 轮询并投递票据到原组件。组件在 on_message 中核对票据后触发回调。" />

[MIT](LICENSE) · [GitHub](https://github.com/firefly-games/defold2mini)
