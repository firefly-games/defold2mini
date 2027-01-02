# Defold Mini Game · v0.6.0

<img src="docs/images/banner-en.svg" alt="The HTML5 bundle Defold writes (dmloader.js, the engine glue, the engine binary, the archive) goes through one defold-minigame export command and becomes a WeChat, Douyin, or TikTok mini-game project." />

ABI 2 · Experimental support. Export single-threaded Defold 1.14.2 HTML5 bundles as mini games. The optional SDK calls statically registered services.

[English](README.md) · [中文](README_zh.md) · [Quick start](docs/QUICK_START.md) · [Usage](docs/USAGE.md) · [Examples](example/README.md) · [Lua API](docs/API.md) · [Acceptance](docs/ACCEPTANCE_zh.md) · [Branches and releases](docs/RELEASING.md)

## Run from a release checkout

For WeChat, [the game client](docs/WECHAT_OFFLINE_zh.md) provides sharing, recommendations, ads, recording, leaderboards and cloud save workflows. Use the same revision for the CLI and Lua library. Until a candidate tag is published, use a local copy of the SDK.

```bash
npm ci
npm pack
node bin/defold-minigame.mjs export --bundle ./html/MyGame --platform wechat --appid "$APP_ID" --output ./out/wechat
```

Use Node ≥ 22.12.0 and the Defold library from the same commit. Place one `/minigame/pump.go` in a persistent collection for async delivery. Rebuild the entire game when migrating from ABI 1.

```lua
local sdk = require "minigame.sdk"
local info, err = sdk.query("runtime.info", {})
```

## Validation scope

In **Project → Bundle → Mini Game — WeChat…**, choose **Pure Lua + JS** or **Native Extension** under **Message delivery**, then **Save and Export**. Polling is the default. This sample selects [native wake notifications](docs/WECHAT_NOTIFY_zh.md). The matrix below covers the standard engine.

Defold 1.14.2 · release · wasm-web · `6e41e89fcfe6b560631b4387edbe3740c398f73c`

| Platform | DevTools | Production package on iOS + Android |
|---|---|---|
| wechat | verified | not-run |
| douyin | not-run | not-run |
| tiktok | not-run | not-run |

WeChat diagnostic builds exercised both delivery modes on Android and iOS. The table tracks the full production package separately. See the [release notes and migration steps](CHANGELOG.md) for coverage and limitations. [Matrix](support-matrix.json)

<img src="docs/images/architecture-en.svg" alt="At export time the tool reads the Defold HTML5 bundle, verifies sizes, hashes, WebAssembly features, and the loader's structure, composes dmloader.js and the engine glue into one scoped module, and writes a main package and an engine subpackage. At run time there are four layers, top to bottom: your game; the Defold engine, run verbatim; the adapter this project provides; and the host, wx, tt, or TTMinis.game." />

The WeChat content smoke build uses a 0.45 MB main package and a 3 MB WASM compressed to 0.94 MB.

<img src="docs/images/package-en.svg" alt="The main package holds only the entry, the configuration, the adapter, and the engine module: about 0.45 MB of a 4 MB limit. The engine subpackage holds the stock engine compressed with Brotli (3 MB down to 0.94 MB) and the game archive. Total limit: WeChat 30 MB  ·  Douyin 20 MB  ·  TikTok 30 MB." />

<img src="docs/images/bridge-en.svg" alt="ABI 2 routes a registered request to the host. One pump polls queued results and posts a ticket to the original component." />

[MIT](LICENSE) · [GitHub](https://github.com/firefly-games/defold2mini)
