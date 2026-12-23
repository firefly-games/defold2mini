# Defold Mini Game usage guide

Complete reference for CLI options, platform differences, runtime behavior (saves, audio, input, display, network, subpackages), and troubleshooting. For a first export, see the [quick start](QUICK_START.md).

> [!WARNING]
> **v0.3.0 is experimental.** Start-up, rendering, touch, saves, subpackages, and the Lua SDK ran on all three platforms (WeChat/Douyin DevTools and iOS/Android devices across WeChat, Douyin, and TikTok; sound on WeChat and Douyin) using this repository's test app. Verify features marked untested in [Compatibility](#14-compatibility) with your own game.

## 1. Requirements

- **Node.js 22+.** Run `npm install` once in a checkout; the exported mini-game runtime has no external dependencies.
- **Defold.** Checked versions: 1.14.0 and 1.14.1 (see [Supported Defold versions](#15-supported-defold-versions)).
- **Platform developer tool:** WeChat DevTools, Douyin DevTools, or TikTok `ttmg` (needs TikTok client 43.4.0+).
- **LuaJIT** (optional): only needed to run this repository's Lua integration tests.

## 2. Building the HTML5 bundle

The exporter consumes a Defold HTML5 bundle (`Project > Bundle > HTML5 Application`, architecture `wasm-web`, variant Release), or builds one for you via the `build` subcommand (needs `bob.jar` and Defold's JDK, OpenJDK 25 for 1.14):

```bash
java -jar bob.jar --root . --archive --platform wasm-web --architectures wasm-web \
  --variant release --bundle-output ./bundle resolve build bundle
```

| Project setting | Requirement | Reason |
|---|---|---|
| Architectures | Include `wasm-web` | Mini games lack WebAssembly threads; threaded builds are ignored |
| `shader.exclude_gles_sm100` | `0` if supporting iOS < 15.2 | Engine falls back to WebGL 1 there; Defold 1.14.1+ omits WebGL 1 shaders by default |
| `html5.heap_size` | Sized to game needs | Default 256 MB is high for low-end phones; `--heap-size` overrides at export |
| `display.high_dpi` | As needed | Controls device pixel ratio scaling; see [Display](#10-display) |

## 3. Commands

```bash
node bin/defold-minigame.mjs export  --bundle <dir> --platform <name> --appid <id> --output <dir> [options]
node bin/defold-minigame.mjs build   --project <dir> --bob <bob.jar> --platform <name> --appid <id> --output <dir> [options]
node bin/defold-minigame.mjs inspect --bundle <dir>
```

- `export`: convert an existing HTML5 bundle.
- `build`: run `bob.jar` (`--project`, `--bob`, optional `--java`, `--variant release|debug`), then export.
- `inspect`: read-only report of engine version, sizes, WebAssembly features, and exportability.

Exit codes: `0` success, `1` export refused (reason + hint), `2` CLI usage error.

### Required

| Option | Meaning |
|---|---|
| `--platform` | `wechat`, `douyin`, or `tiktok` (one target per export) |
| `--appid` | Platform App ID (Client Key for TikTok) |
| `--output` | Empty folder or previous export; must not overlap `--bundle` |

### Optional

| Option | Default | Meaning |
|---|---|---|
| `--name` | bundle executable name | Project name in the developer tool |
| `--orientation` | `auto` | `portrait`, `landscape`, or `auto` (from `display.width`/`height`) |
| `--heap-size <MB>` | project `html5.heap_size` | Initial WASM heap (32–2048 MB) |
| `--pixel-ratio <auto\|n>` | `auto` | Canvas pixel ratio (`auto` uses device ratio when `display.high_dpi` is set, else `1`) |
| `--max-pixel-ratio <n>` | project `html5.max_pixel_ratio`, else `2` | Cap for automatic pixel ratio |
| `--engine-audio <auto\|on\|off>` | `auto` | Engine Web Audio mixer (`auto` disables on TikTok) |
| `--persistence <auto\|fs\|storage\|off>` | `auto` | Save backend (`auto` uses `storage` on TikTok, `fs` elsewhere) |
| `--assets <dir>` | none | Copy loose files into `assets/` (counts toward main package) |
| `--subpackage <name>=<dir>` | none | Ship a folder as a loadable subpackage (repeatable; see [section 12](#12-package-size-and-subpackages)) |
| `--boot-layout <layout>` | `engine-subpackage` | WeChat also supports `main` (places WASM + Base archive in main package `boot/`) |
| `--package-config <file>` | none | JSON mapping for main assets, subpackages, WeChat content ZIPs, and prefetch policy |
| `--all-packages` | off | Forward Defold 1.14.2's Bob flag to build Base + named archives |
| `--settings <file>` | none | Bob project settings overlay (for `build`) |
| `--loading-text <text>` | per platform | Host loading indicator text (empty string disables) |
| `--engine-arg <arg>` | none | Extra engine CLI argument (repeatable) |
| `--total-limit-mb <MB>` | platform limit | Override total limit (e.g. `30` for Douyin with virtual payment) |
| `--no-brotli` | off | Ship uncompressed `dmengine.wasm` |
| `--allow-wasm-feature <name>` | none | Override a blocked WebAssembly feature check (repeatable) |
| `--allow-missing-bridge` | off | Export even if glue has no `eval` site (disables Lua SDK) |
| `--force` | off | Overwrite hand-edited owned files and reset developer-tool project configs |
| `--json` | off | Machine-readable JSON output |

## 4. What an export contains

![The main package holds the entry, the configuration, the adapter, and the engine module; the engine subpackage holds the compressed stock engine and the game archive](images/package-en.svg)

```text
<output>/
├── .defold-mini-game-export.json   ownership manifest (sizes and SHA-256)
├── game.js                         platform entry point
├── game.json                       orientation and subpackage declarations
├── project.config.json             developer-tool project config
├── project.private.config.json     WeChat only
├── adapter.js                      browser environment facade
├── js/
│   ├── boot_config.js              export parameters
│   ├── bootstrap.js                shared platform startup sequence
│   ├── platform_runtime.js         provider selection (wx / tt / TTMinis.game)
│   ├── primitives.js               shared runtime helpers (timers, base64, UTF-8)
│   ├── env/                        adapter modules: canvas, dom, input, audio, network
│   ├── loader.js                   subpackage/archive loader and engine boot
│   ├── packages.js                 subpackage and content-archive management
│   ├── idb_store.js                IndexedDB shim for IDBFS saves
│   ├── bridge.js                   Lua ⇄ host bridge
│   └── defold_engine.js            dmloader.js + engine glue in one scoped module
├── engine/                         "engine" subpackage (or boot/ with --boot-layout main)
│   ├── game.js                     required directory subpackage entry placeholder
│   ├── dmengine.wasm.br            Brotli-compressed engine binary
│   └── archive/*.bin               game archive (`.bin` passes WeChat upload whitelist)
├── assets/                         present with --assets / package-config main entries
└── <name>/                         one per --subpackage (includes placeholder game.js if absent)
```

Everything outside `engine/` and user subpackages counts toward the 4 MB main package (~0.42 MB with stock Defold 1.14.1).

## 5. The three platforms

| | WeChat | Douyin | TikTok Native |
|---|---|---|---|
| Runtime API | `wx` | `tt` | `TTMinis.game` |
| WebAssembly API | `WXWebAssembly` | `TTWebAssembly` | `TTWebAssembly` |
| `game.json` subpackage field | `subpackages` | `subPackages` | `subpackages` |
| Main / total limit | 4 MB / 30 MB | 4 MB / 20 MB (30 MB w/ virtual payment) | 4 MB / 30 MB |
| Save backend | `fs` | `fs` | `storage` |
| Engine sound | on | on | off by default |
| Loading text | 加载中 | 加载中 | Loading |
| Developer tool | WeChat DevTools | Douyin DevTools | `ttmg` |

TikTok is not a Douyin alias: its entry, config, and namespace differ, and the host exposes `wx`/`tt` compatibility aliases (the runtime prioritizes `TTMinis.game`). Three TikTok-specific constraints apply:

- **No file-system writes or `getStorageInfoSync`**: can terminate the client; saves default to key-value storage ([Saves](#7-saves)) and the bridge blocks those calls.
- **Engine audio off by default**: Defold's mixer pattern crashed TikTok in device tests; use `minigame.inner_audio()` ([Audio](#8-audio)).
- **No `onShareAppMessage`**: `minigame.set_share_content()` returns `false` with a reason; trigger sharing via `minigame.share()`.

## 6. Lua SDK

![One SDK call across the Lua bridge: a call command through html5.run, the host API call, the queued result, the per-frame poll, and the Lua callback](images/bridge-en.svg)

### Setup

1. Add the matching release URL to `game.project` **Dependencies** and run **Project > Fetch Libraries**:

   ```text
   https://github.com/firefly-games/defold2mini/archive/refs/tags/v0.3.0.zip
   ```

2. Place `/minigame/minigame.go` in your bootstrap collection (or call `minigame.update()` every frame yourself).
3. `local minigame = require "minigame.minigame"`.

### Callbacks

Callbacks receive `(result, err)` (`result` is `nil` on error; `err` is `nil` on success) and run in the script that polls `minigame.update()`:

- A script that calls `minigame.update()` receives only its own callbacks.
- A script that does not call it is served by `minigame.go` (or another polling script).

GUI scripts whose callbacks call `gui.*` **must** call `minigame.update()` in their own `update()`; otherwise Defold raises `"Node used in the wrong scene"`.

### Logging

Release builds strip `print()`. Use `minigame.log(message, level)` (`"info"`, `"warn"`, `"error"`) to write to the host console in all builds.

### Common features

```lua
minigame.login(function(code, err) ... end)
minigame.storage_set("level", "5")
local level = minigame.storage_get("level", "1")
minigame.show_toast("Saved", { icon = "success" })
minigame.show_modal({ title = "Quit", content = "Really quit?" }, function(confirmed) ... end)
minigame.set_share_content({ title = "Play with me", query = "from=share" }) -- use share() on TikTok
minigame.on_hide(function() sys.save(save_file, state) end)
local safe = minigame.get_safe_area()
local capsule = minigame.get_menu_button_rect()
```

### Ads & Game Club

```lua
-- Rewarded video
local ad = minigame.create_rewarded_video_ad("adunit-xxxxxxxx")
ad:show(function(ended, err)
    if ended then give_reward() end
end)

-- Banner ad with auto-refresh and bottom-center alignment
local banner = minigame.create_banner_ad("adunit-banner", { left = 0, top = 0, width = 300 }, { adIntervals = 30 })
banner:on_resize(function(res)
    local info = minigame.get_system_info()
    banner:set_style({ left = (info.windowWidth - res.width) / 2, top = info.windowHeight - res.height })
end)
banner:show()

-- WeChat native template ad (custom ad) & Game Club
local custom = minigame.create_custom_ad("adunit-custom", { left = 0, top = 80, fixed = true })
local club = minigame.create_game_club_button({ type = "image", icon = "green", style = { left = 10, top = 76, width = 40, height = 40 } })
minigame.get_game_club_data({ { type = 1 }, { type = 4 } }, function(res, err) ... end)
```

For WeChat ads: newly created WeChat Banner ad slots are upgraded to Native Template Ads (`create_custom_ad()`), while `create_banner_ad()` remains for legacy WeChat Banner units and Douyin. Standard WeChat mini games enable Cover Ads ("封面广告", splash ads) in the MP console with no frontend JS API; use `create_custom_ad()` or `create_interstitial_ad()` for in-game launch ads, or `create_splash_ad()` on hosts that expose `createSplashAd`.

Ad layering notes: host ads and `create_game_club_button()` render in the client's native overlay layer above the game's WebGL canvas (independent of Defold's draw order). Keep `BannerAd` and `CustomAd` clear of interactive buttons using `get_system_info()` / `safeArea` / `on_resize`. Before calling `show()` on a full-screen ad (`create_rewarded_video_ad()` or `create_interstitial_ad()`), hide visible partial overlays (`BannerAd`, `CustomAd`, `GameClubButton`), dismiss the trigger popup, and cover the canvas with an opaque black mask (on Android, interactive/playable rewarded video ads can briefly expose the canvas through a transparent middle container); remove the mask and resume gameplay in the close/error callback.

### Payment

```lua
minigame.request_payment(options, function(paid, err) ... end)
```

`options` is forwarded unchanged to the host payment API (fields differ per platform):

| Platform | Host call |
|---|---|
| WeChat | `wx.requestMidasPayment` |
| Douyin | `tt.requestGamePayment` |
| TikTok | `TTMinis.game.pay` |

### APIs without a wrapper

Check availability with `minigame.has("apiName")` and invoke any host API directly:

```lua
minigame.call("getSetting", {}, function(result, err) ... end)          -- async success/fail
local info = minigame.call_sync("getAccountInfoSync")                    -- sync positional args
local id = minigame.on("onMemoryWarning", function(event) ... end)       -- event subscribe
minigame.off(id)
local banner = minigame.create("createBannerAd", { adUnitId = "...", style = { left = 0, top = 0, width = 300 } })
banner:invoke("show")
banner:destroy()
```

### Outside a mini game

In the editor, desktop, or plain HTML5 builds, `minigame.is_available()` returns `false`, getters return defaults, and callbacks receive `"not running in a mini game"` immediately. No platform guards are needed.

### `html5.run()`

Hosts disable `eval`. The exporter redirects the engine's single `eval` site to the Lua bridge, accepting only `minigame` commands; any other string raises a Lua error.

See the [Lua SDK reference](API.md) for all 54 functions.

## 7. Saves

`sys.save()`, `sys.load()`, and `io.*` work unchanged via `js/idb_store.js`, which backs Emscripten IDBFS with host storage:

| Backend | Default on | Storage layout | Note |
|---|---|---|---|
| `fs` | WeChat, Douyin | `USER_DATA_PATH/defold-minigame/idb/` (`index.json` + `.bin` per file) | Bounded by host user-data quota |
| `storage` | TikTok | Key-value storage (base64) | Subject to per-key size limits; keep saves small |
| `memory` | `--persistence off` or no durable API | RAM only | Lost on restart (warns at boot) |

Saves hydrate before `main()`, so `sys.load()` works on frame 1. Game archives are read from the package on every launch and never mix with saves.

## 8. Audio

Defold mixes audio in WebAssembly and plays blocks through Web Audio:

| Platform | Engine mixer | Host API |
|---|---|---|
| WeChat | on | `wx.createWebAudioContext()` |
| Douyin | on | `tt.getAudioContext()` |
| TikTok | off by default | none |

The mixer context suspends on background and resumes on foreground. On TikTok (`minigame.has_engine_audio() == false`), `sound.play()` is silent — play loose audio files (shipped via `--assets` or [a subpackage](#your-own-subpackages)) through the host player:

```lua
if not minigame.has_engine_audio() then
    local bgm = minigame.inner_audio("assets/audio/bgm.mp3", { loop = true })
    bgm:play()
end
```

```bash
node bin/defold-minigame.mjs export ... --assets ./minigame_assets
# ./minigame_assets/audio/bgm.mp3 → assets/audio/bgm.mp3
```

`--engine-audio on` forces the mixer on TikTok (untested; that playback pattern crashed the client in device tests).

## 9. Input

- **Touch**: multi-touch events forward directly to the engine; Defold maps the first touch to `MOUSE_BUTTON_LEFT`.
- **Text input**: `gui.show_keyboard()` opens the host keyboard and diffs full-string updates into character input, backspaces, and Enter (`action.text` in `on_input`; no mid-string cursor movement).
- **Physical keyboards / gamepads**: unavailable in mini games.

## 10. Display

- **Pixel ratio**: `1×` unless `display.high_dpi` is enabled; with `high_dpi`, clamped by `html5.min_pixel_ratio` / `html5.max_pixel_ratio` (default cap `2`), overridable via `--pixel-ratio` and `--max-pixel-ratio`. `window.get_display_scale()` reports the active ratio.
- **Orientation & resize**: orientation is fixed at export in `game.json`; host window resizes update the canvas for the next engine frame.
- **Safe area**: use `minigame.get_safe_area()` and `minigame.get_menu_button_rect()`.
- **WebGL**: requests WebGL 2 and falls back to WebGL 1 (used directly below iOS 15.2; WeChat recommends avoiding WebGL 2 below iOS 15.5).

## 11. Network

- `http.request()` maps to host `request`; register allowed request domains in each platform console before release (disable domain checks during DevTools testing).
- WebSocket maps to host `connectSocket` (untested; provided for native extensions).

## 12. Package size and subpackages

Exports enforce main and total limits before publishing:

| Part | Location | Size (stock Defold 1.14.1) |
|---|---|---|
| Engine glue, loader, adapter | main package | ~0.42 MB |
| Engine binary | `engine` subpackage | 2.89 MB (0.92 MB Brotli) |
| Game archive | `engine` subpackage | depends on game |
| `--assets` files | main package | depends on game |
| `--subpackage` files | dedicated subpackages | depends on game |

Game archives cannot load from a CDN. To stay under the total limit, compress textures, drop unused assets, or split content with Defold Live Update (untested) / WeChat content archives below. Set `html5.heap_size` to what your game actually needs (default 256 MB is heavy for WeChat iOS's 1–1.4 GB limit and low-end phones).

### Your own subpackages

Ship loose files accessed by path (audio, images, data) outside the 4 MB main package:

```bash
node bin/defold-minigame.mjs export ... \
  --subpackage levels=./minigame_levels \
  --subpackage voices=./minigame_voices
```

Each folder is copied to `<name>/`, declared in `game.json`, and given a placeholder `game.js` if missing (required by directory subpackages on mini-game hosts):

```lua
minigame.load_subpackage("levels", function(loaded, err)
    if not loaded then print("levels failed:", err); return end
    minigame.inner_audio("levels/boss.mp3", { loop = true }):play()
end, function(percent) print("levels", percent, "%") end)
```

- Files appear under `<name>/...` only after loading; re-loading succeeds immediately. `minigame.info().subpackages` lists declared names.
- Names: `[a-zA-Z][a-zA-Z0-9_-]{0,31}`, excluding `engine`, `js`, `assets`. Hidden files (`.`) are skipped; non-whitelisted extensions emit a warning.
- Verified on WeChat/Douyin DevTools and devices (load, file read, audio) and TikTok devices (load; use host APIs like `inner_audio()` since TikTok forbids FS access).

### WeChat direct boot and content archives

`--boot-layout main` places WASM and Defold Base under main package `boot/` instead of the `engine` subpackage. `--package-config <file>` reads JSON (paths relative to the config file) to assign main assets, loose subpackages (`from`), Defold named ZIP archives (`archive`), and WeChat prefetch policies (`manual` default, or `after-first-playable`):

```json
{
  "main": [{ "from": "boot/title.png", "to": "assets/boot/title.png" }],
  "subpackages": {
    "next": { "archive": "build/packages/next.zip", "prefetch": "after-first-playable" },
    "voices": { "from": "voices" }
  }
}
```

Call `minigame.mark_first_playable()` to trigger `after-first-playable` downloads, `minigame.pre_download_subpackage()` manually, `minigame.load_content()` to activate and mount a Defold ZIP before loading dependent collections, and `minigame.unload_content()` after unloading. See [demo/startup](../demo/startup/README.md).

### Trimming the engine for pure 2D games (`.appmanifest`)

The exporter intentionally does not hardcode engine trimming because it triggers a Defold Extender cloud build and depends on which subsystems your game uses. For a pure 2D casual game without physics, 3D models, tilemaps, recording, WAV audio, BasisU texture compression, or dynamic content archives, you can attach an `.appmanifest` via `native_extension.app_manifest` in `game.project` (reference example: [`example/casual_2d.appmanifest`](../example/casual_2d.appmanifest)).

- Keep `liveupdate` if you use `minigame.load_content()` / Defold content archives; keep `basis_transcoder` and `graphics_transcoder_basisu` if you enable texture compression; keep the audio decoder matching your assets (`.ogg` uses `tremolo`/`decoder_ogg`, `.wav` uses `decoder_wav`).
- Custom `.appmanifest` builds require Defold Extender network access and may need symbol updates across engine upgrades (generate or diff via Defold's App Manifest Generator).

Reference measurements on a real Defold 1.14.2 `wasm-web` 2D casual game (`--boot-layout main`, Brotli quality 11):

| Metric | Stock 1.14.2 | With `casual_2d.appmanifest` | Delta |
|---|---:|---:|---:|
| Raw WASM (`dmengine.wasm`) | 3,073.5 KiB | 2,020.4 KiB | -1,053.0 KiB (-34.3%) |
| Brotli WASM (`boot/dmengine.wasm.br`) | 960.1 KiB | 647.1 KiB | -313.0 KiB (-32.6%) |
| Defined WASM bodies | 4,989 | 3,260 | -1,729 (-34.7%) |
| WeChat main package (4.00 MiB cap) | 3,189.4 KiB | 2,876.3 KiB | -313.1 KiB (-9.8%) |

Cold-start decompression/compilation timing on low-end Android devices has not yet been benchmarked separately for the trimmed binary.

## 13. Exporting again

Re-exporting into the same folder is transactional:

- Files are staged, hashed, and verified beside `--output`, then swapped under a sibling lock. Failed exports leave the previous output untouched.
- Only exporter-owned top-level paths (`game.js`, `game.json`, `project*.config.json`, `adapter.js`, `js/`, `engine/`, `assets/`, declared subpackages, manifest) are managed; unrelated files are preserved and dropped subpackages are removed.
- Hand-edited or unexpected files inside owned paths halt the export unless `--force` is passed.
- `project.config.json` and `project.private.config.json` are preserved across DevTools edits: re-exports refresh App ID / project type (and name with `--name`); `--force` restores defaults.
- Crash leftovers (`.lock`, `.staging-*`, `.backup-*`) halt the next export with their paths for manual review.

## 14. Compatibility

| Feature | Status |
|---|---|
| Sprites, text, GUI | Verified on WeChat/Douyin DevTools and iOS/Android across all 3 platforms |
| 3D (runtime meshes, custom render script/materials) | `demo/island` verified in WeChat DevTools |
| Particles, tile maps, physics | Engine features, untested |
| Touch / multi-touch | Touch verified on all 3 platforms; multi-touch passes simulated-host tests |
| `sys.save` / `sys.load` / `io.*` | `sys.save`/`load` verified on all 3 platforms; `io.*` passes simulated-host tests |
| `http.request` / `gui.show_keyboard` | Pass simulated-host tests (`gui.show_keyboard` is basic) |
| Engine sound | Verified on WeChat/Douyin; off by default on TikTok |
| `minigame` Lua SDK | All unattended tests pass on WeChat/Douyin and TikTok (except unsupported `set_share_content`); interactive APIs (login, ads, payment, etc.) need manual testing |
| Subpackages (`--subpackage`) | Verified on WeChat/Douyin (load, read, audio) and TikTok (load) |
| Arbitrary JS via `html5.run`, WASM threads/SIMD/exceptions | Not supported (blocked at export) |
| Native extensions with JS libs, Live Update | Untested |
| Physical keyboard, gamepad, fullscreen, pointer lock, editor hot reload | Unavailable in mini games |

## 15. Supported Defold versions

Exports validate `dmloader.js` and engine glue structure rather than version numbers, supporting both the legacy (`<= 1.14.0`) and `GameStartup` session (`>= 1.14.1`) loader designs. Unlisted versions export with a warning.

| Defold | Loader design | Status |
|---|---|---|
| 1.14.2 | session (`GameStartup`) | Static check, simulated hosts, and WeChat DevTools (3.18.1) |
| 1.14.1 | session (`GameStartup`) | Static check, simulated hosts, WeChat/Douyin DevTools, and iOS/Android across all 3 platforms |
| 1.14.0 | legacy (`_preloadAndCallMain`) | Static check and simulated hosts |

[`support-matrix.json`](../support-matrix.json) is the authoritative record. Statically verify a Defold release (download/parse/compile only) with:

```bash
node scripts/verify_engine.mjs --version 1.14.2
node scripts/verify_engine.mjs --version 1.14.1 --sha1 ee283d4dad9fa451dd6399d83602e1dc25133681
node scripts/verify_engine.mjs --version 1.14.0 --sha1 d295ed4edff2e49072719835713e625f409849f1
```

For real-engine DevTools testing without installing Defold, see `scripts/fetch_example_bundle.mjs` and `scripts/devtools_probe.mjs` in [Release process](RELEASING.md).

## 16. FAQ

**Export refuses SIMD, threads, or exceptions.**
Bundle with the standard single-threaded `wasm-web` engine (`--allow-wasm-feature` overrides the check, but hosts typically reject the binary).

**Export says `dmloader.js does not match the layout`.**
That Defold release changed its HTML5 loader; report an issue with the Defold version.

**`loadSubpackage` fails in DevTools.**
Import the entire output folder as a mini game, use a real App ID (WeChat tourist mode disables subpackages), and confirm user subpackages were passed to `--subpackage`.

**Black screen or `"Unable to get a valid shader"`.**
On iOS < 15.2 the engine selects WebGL 1; set `shader.exclude_gles_sm100 = 0` ([section 2](#2-building-the-html5-bundle)).

**Archive size mismatch at startup (`is N bytes… recorded M`).**
DevTools mixed old and new files after a re-export while open; recompile or clear the compile cache.

**Callback fails with `"Node used in the wrong scene"`.**
Call `minigame.update()` inside the GUI script's own `update()` ([section 6](#6-lua-sdk)).

**No `print()` output in console / ~1 FPS in DevTools.**
Release builds strip `print()` (use `minigame.log()` or bundle Debug). ~1 FPS means the DevTools window is in the background or occluded; bring it to the front.

**Do saves survive game updates? Can I export from the Defold editor?**
Yes — saves are stored separately from the archive. Editor integration is not available; export is CLI-only.
