<h1 align="center">Defold Mini Game</h1>

<p align="center">
  <strong>Turn a Defold HTML5 bundle into a WeChat, Douyin, or TikTok mini-game project with one command.</strong>
</p>

<p align="center">
  <a href="docs/QUICK_START.md">Quick start</a> ·
  <a href="docs/USAGE.md">Usage guide</a> ·
  <a href="docs/API.md">Lua SDK</a> ·
  <a href="docs/AI_AGENTS.md">AI agents</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/RESEARCH_zh.md">Research (中文)</a> ·
  <a href="https://firefly-games.github.io/defold2mini/en/">Website</a> ·
  <a href="README_zh.md">简体中文</a>
</p>

<p align="center">
  <img src="docs/images/banner-en.svg" width="860" alt="The HTML5 bundle Defold writes goes through one defold-minigame export command and becomes a WeChat, Douyin, or TikTok mini-game project" />
</p>

> [!WARNING]
> **v0.4.0 (experimental).** Verified against the repository's API test app on stock Defold 1.14.1 across WeChat DevTools, Douyin DevTools, and iOS/Android devices on WeChat, Douyin, and TikTok (start-up, rendering, touch, saves, subpackages, Lua SDK; sound on WeChat and Douyin). Test your own game in DevTools and on real devices before shipping.

<table>
  <tr>
    <td align="center" width="25%"><h3>Stock engine</h3><sub>Uses Defold's official HTML5 engine; no Emscripten or custom build</sub></td>
    <td align="center" width="25%"><h3>3 platforms</h3><sub>WeChat, Douyin, and TikTok Native from one HTML5 bundle</sub></td>
    <td align="center" width="25%"><h3>54 SDK functions</h3><sub><code>minigame</code> Lua module plus pass-through to any host API</sub></td>
    <td align="center" width="25%"><h3>0 runtime deps</h3><sub>Exported mini-game runtime has no external dependencies; CLI needs Node.js 22+</sub></td>
  </tr>
</table>

## Demo & screenshots

<p align="center">
  <a href="https://firefly-games.github.io/defold2mini/en/#demo"><img src="docs/videos/island-poster.png" width="210" alt="The demo game Pinch an Island: a low-poly island with a row of red-roofed cottages, paths, wooden bridges, a clock tower, flower and wheat fields, in a pale sea" /></a>
  <img src="docs/screenshots/apitest-wechat-devtools-1.png" width="210" alt="The API test app in the WeChat DevTools simulator: the Setup, Generic access, Account, and Key-value storage groups, with every unattended test green" />
  <img src="docs/screenshots/apitest-douyin-devtools-2.png" width="210" alt="The API test app in the Douyin DevTools simulator, scrolled to the end: the Host audio, Subpackages, and Engine groups, with loading, reading, and playing from a subpackage green" />
</p>
<p align="center"><sub>Left: <a href="demo/island/">demo/island</a> 3D demo (<a href="https://firefly-games.github.io/defold2mini/en/#demo">recording</a>, clone repo to get it; excluded from tag archives). Middle & right: API test app on Defold 1.14.1 in WeChat and Douyin DevTools.</sub></p>

## How it works

Defold's HTML5 bundle expects browser APIs (`window`, `document`, XHR, IndexedDB, `eval`) that mini games lack:

- **Exporter**: validates the bundle, scans the WASM binary for unsupported proposals, wraps `dmloader.js` + glue into one scoped module, and generates platform configs.
- **Runtime adapter**: provides canvas, touch, keyboard, network, audio, and persistence on top of `wx`, `tt`, or `TTMinis.game`.
- **Lua SDK**: `minigame` exposes login, storage, native UI, sharing, ads, payment, host audio, and subpackages, and safely degrades outside mini games.

<p align="center">
  <img src="docs/images/architecture-en.svg" width="860" alt="At export time the tool reads the HTML5 bundle, verifies it, composes dmloader.js and the engine glue into one scoped module, and writes a main package and an engine subpackage. At run time there are four layers, top to bottom: your game, the Defold engine run verbatim, this project's adapter, and the host: wx, tt, or TTMinis.game" />
</p>

## Quick start

1. Bundle in Defold: **Project > Bundle > HTML5 Application** (`wasm-web`, Release).
2. Export (Node.js 22+):

   ```bash
   git clone --branch v0.4.0 --depth 1 https://github.com/firefly-games/defold2mini.git
   cd defold2mini && npm install
   node bin/defold-minigame.mjs export \
     --bundle path/to/bundle/MyGame --platform wechat --appid wx0123456789abcdef --output ../minigame-wechat
   ```

3. Open the output folder in WeChat / Douyin DevTools, or run `ttmg init && ttmg dev` for TikTok.

Optional Lua SDK — add to `game.project` Dependencies (matching the exporter tag), run **Project > Fetch Libraries**, and place `/minigame/minigame.go` in your bootstrap collection:

```text
https://github.com/firefly-games/defold2mini/archive/refs/tags/v0.4.0.zip
```

**[Step-by-step tutorial & Lua examples →](docs/QUICK_START.md)**

## AI coding agents

This repository ships an Agent Skill ([`skills/defold-minigame/`](skills/defold-minigame/SKILL.md)). For Claude Code:

```text
/plugin install defold-minigame --marketplace firefly-games/defold2mini
```

For `dsh` / Codex, place `skills/defold-minigame` in `~/.agents/skills/`; for other tools, run `npx skills add firefly-games/defold2mini`. **[Full setup guide →](docs/AI_AGENTS.md)**

## Platforms

| Platform | Runtime API | `game.json` subpackage field | Total limit | Status |
|---|---|---|---|---|
| WeChat Mini Game | `wx` | `subpackages` | 30 MB | 🧪 Experimental: runs in WeChat DevTools and on iOS / Android |
| Douyin Mini Game | `tt` | `subPackages` | 20 MB | 🧪 Experimental: runs in Douyin DevTools and on iOS / Android |
| TikTok Mini Game Native | `TTMinis.game` | `subpackages` | 30 MB | 🧪 Experimental: runs via `ttmg dev` on iOS / Android (TikTok 43.4.0+) |

Main package limit is 4 MB everywhere. On stock Defold 1.14.1, an empty export has a ~0.42 MB main package and a ~0.92 MB `engine` subpackage (WASM compressed from 2.89 MB to 0.92 MB). Ship your own loose files as subpackages via `--subpackage name=dir` (see [Package size and subpackages](docs/USAGE.md#12-package-size-and-subpackages)).

<p align="center">
  <img src="docs/images/package-en.svg" width="860" alt="The main package holds only the entry, the configuration, the adapter, and the engine module, about 0.42 MB; the engine subpackage holds the stock engine compressed with Brotli and the game archive" />
</p>

## Supported Defold versions

| Defold | Engine SHA1 | Loader | Static check | Developer tool | Device |
|---|---|---|---|---|---|
| **`1.14.2`** (latest) | `6e41e89fcfe6` | session | ✅ | 🟡 WeChat | ⬜ |
| `1.14.1` | `ee283d4dad9f` | session | ✅ | ✅ | ✅ |
| `1.14.0` | `d295ed4edff2` | legacy | ✅ | ⬜ | ⬜ |

Compatibility is verified structurally against `dmloader.js` and the engine glue rather than by version number; unlisted versions export with a warning. Defold 1.14.2 stable passes static checks and the API test app ran in WeChat DevTools (base library 3.18.1). [`support-matrix.json`](support-matrix.json) is the single source of truth.

## Validation status

| Level | Coverage | Status |
|---|---|---|
| Unit tests | WASM scan, bundle check, engine module composition, transactional publish, CLI | ✅ automated |
| Simulated hosts | Real Defold 1.14.0 / 1.14.1 `dmloader.js` + glue stand-in on `wx`, `tt`, `TTMinis.game` | ✅ automated |
| Lua integration | LuaJIT runs `minigame.lua` against the real JS bridge | ✅ automated |
| Static check | Stock Defold 1.14.0 / 1.14.1 glue & WASM (layout, features, strict compile) | ✅ done |
| Developer tools | API test app and official examples in WeChat DevTools, Douyin DevTools, `ttmg dev` | ✅ done |
| Devices | API test app on iOS and Android across WeChat, Douyin, TikTok | ✅ done |

Simulated-host tests validate adapter/loader contracts, not real engine rendering or audio. All DevTools probe runs and manual phone checks are recorded under `hostRuns` in [`support-matrix.json`](support-matrix.json); see [Architecture](docs/ARCHITECTURE.md) for testing boundaries.

## Known limitations

- **TikTok engine audio is off by default**: Defold's audio block pattern crashed TikTok in device tests; use `minigame.inner_audio()` (or `--engine-audio on` at your own risk).
- **TikTok has no preset share menu**: `minigame.set_share_content()` returns `false`; call `minigame.share()`.
- **No CDN archive loading**: the game archive ships inside the package under the platform total limit.
- **`html5.run()` cannot execute arbitrary JS**: mini games disable `eval`; it only serves the `minigame` bridge.
- **Old iOS (< 15.2) needs WebGL 1 shaders**: set `shader.exclude_gles_sm100 = 0` in `game.project` on Defold 1.14.1+.
- **Untested**: native extensions with JS libraries, Live Update, and Defold editor integration (CLI only).

See the [usage guide](docs/USAGE.md#14-compatibility) for the full compatibility matrix and FAQ.

## Documentation

| Goal | Document |
|---|---|
| Export your first game | [Quick start](docs/QUICK_START.md) |
| CLI options, platform differences, saves, audio, subpackages, FAQ | [Usage guide](docs/USAGE.md) |
| Look up an SDK function | [Lua SDK reference](docs/API.md) |
| Use with an AI coding agent | [AI agents](docs/AI_AGENTS.md) |
| Exporter and runtime internals | [Architecture](docs/ARCHITECTURE.md) |
| Design rationale (Chinese) | [Research](docs/RESEARCH_zh.md) |
| Release or certify a Defold version | [Release process](docs/RELEASING.md) |

## Development & contributing

The [next framework design](docs/FRAMEWORK_zh.md), [ABI 2](docs/BRIDGE_ABI_2_zh.md) and [migration plan](docs/MIGRATION_zh.md) were approved in `7ed2fe2`. See the [M1](docs/M1_zh.md), [M2](docs/M2_zh.md), [M3](docs/M3_zh.md) and [M4 validation records](docs/M4_zh.md). The current release uses ABI 1. The [coding standards](docs/CODING_STANDARDS_zh.md) and [engineering guidelines](docs/ENGINEERING_zh.md) are in Chinese.

Build and export the root API test app or 3D demo in one step with `bob.jar`:

```bash
node bin/defold-minigame.mjs build --project . --bob path/to/bob.jar \
  --platform wechat --appid <your app id> --assets example/assets \
  --subpackage extras=example/extras --output ../apitest-wechat
```

Run `npm install` then `npm run check` (or `./scripts/test.sh`; Node.js 22+, LuaJIT optional) before submitting. Preview the docs site locally with `node website/build.mjs && node website/serve.mjs`. Edit `scripts/generate_diagrams.mjs` rather than `docs/images/*.svg`, and keep platform logic behind `PlatformRuntime` and the Lua bridge.

## License

[MIT](LICENSE). Exported Defold engine files remain under the Defold License; see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Platform detection and transactional export are adapted from [godot_for_minigame](https://github.com/AnranS/godot_for_minigame).
