# Defold Mini Game usage guide

Complete reference for CLI options, platform differences, runtime behavior (saves, audio, input, display, network, subpackages), and troubleshooting. For a first export, see the [quick start](QUICK_START.md).

> [!WARNING]
Use the v0.6.0 source for both the CLI and Lua SDK. Run `npm ci` and `npm pack` in the checkout. Add a library ZIP from the same commit to Defold or copy the minigame directory. Add one persistent /minigame/pump.go for async work. Forward on_message and detach in final in each owning component.

## 1. Requirements

- **Node.js 22.12.0+.** Run `npm install` once in a checkout; the exported mini-game runtime has no external dependencies.
- Defold 1.14.2 release wasm-web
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
| `shader.exclude_gles_sm100` | `0` if supporting iOS < 15.2 | Engine falls back to WebGL 1 there; Defold 1.14.2+ omits WebGL 1 shaders by default |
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
| `--appid` | Platform App ID (Client Key for TikTok). The profile can provide it |
| `--output` | Empty folder or prior export for this platform, outside `--bundle`. The profile can provide it |

### Optional

| Option | Default | Meaning |
|---|---|---|
| `--config <file>` | none | Read defaults for the selected platform from JSON. Explicit CLI flags take precedence |
| `--name` | bundle executable name | Project name in the developer tool |
| `--orientation` | `auto` | `portrait`, `landscape`, or `auto` (from `display.width`/`height`) |
| `--heap-size <MB>` | project `html5.heap_size` | Initial WASM heap (32–2048 MiB) |
| `--pixel-ratio <auto\|n>` | `auto` | Canvas pixel ratio (`auto` uses device ratio when `display.high_dpi` is set, else `1`) |
| `--max-pixel-ratio <n>` | project `html5.max_pixel_ratio`, else `2` | Cap for automatic pixel ratio |
| `--engine-audio <auto\|on\|off>` | `auto` | Engine Web Audio mixer (`auto` disables on TikTok) |
| `--persistence <auto\|fs\|storage\|off>` | `auto` | Save backend (`auto` uses `storage` on TikTok, `fs` elsewhere. TikTok rejects explicit `fs`) |
| `--assets <dir>` | none | Copy loose files into `assets/` (counts toward main package) |
| `--subpackage <name>=<dir>` | none | Ship a folder as a loadable subpackage (repeatable; see [section 12](#12-package-size-and-subpackages)) |
| `--boot-layout <layout>` | `engine-subpackage` | WeChat also supports `main` (places WASM + Base archive in main package `boot/`) |
| `--package-config <file>` | none | JSON mapping for main assets, subpackages, WeChat content ZIPs, and prefetch policy |
| `--all-packages` | off | Forward Defold 1.14.2's Bob flag to build Base + named archives |
| `--settings <file>` | none | Bob project settings overlay (for `build`) |
| `--loading-text <text>` | per platform | Host loading indicator text (empty string disables) |
| `--engine-arg <arg>` | none | Extra engine CLI argument (repeatable). Use `--engine-arg=<arg>` when it matches a tool flag |
| `--total-limit-mb <MB>` | platform limit | Override total limit (e.g. `30` for Douyin with virtual payment) |
| `--no-brotli` | off | Ship uncompressed `dmengine.wasm` |
| `--force` | off | Overwrite hand-edited owned files and reset developer-tool project configs |
| `--json` | off | Machine-readable result to stdout, diagnostics to stderr |
| `--diagnostics` / `--no-diagnostics` | off | Opt-in read-only development snapshot; the latter overrides a profile default. Read `session.diagnostics` from the exported startup Promise for startup timings, engine RAF gaps, bridge queue/wait counters and SDK object counts. Snapshots exclude payloads and native errors; queue wait ends at JS poll and object counts are not process memory. Disable for delivery builds. |

### Shared editor and CI profiles

Choose a **Mini Game** target in Defold's **Project → Bundle** menu. Each form saves its platform profile in [minigame.export.json](../minigame.export.json) at the project root. The editor and CLI use the same profile. Paths in `outputDir` and `packageConfig` are relative to the profile file.

**Save and Export** bundles a single-threaded HTML5 Release build with the editor's Bob and calls the Node CLI. To export after Defold's native HTML5 Release command, install or merge the [root hook](../hooks.editor_script) and enable automatic export for the desired platforms in their forms. The editor reports the CLI result in its console.

For WeChat, select **Pure Lua + JS** or **Native Extension** under **Message delivery** and use **Save and Export** to rebuild. In CI, use `build --config minigame.export.json --platform wechat --message-delivery native` with the required project and Bob paths for an isolated Native build. The repository's WeChat profile selects Native. When exporting an existing stock HTML5 bundle with that profile, pass `--message-delivery polling` explicitly. Point `--bundle` at the bundle or its parent containing exactly one bundle.

Set Bob's `--all-packages` explicitly when the build needs named archives. The editor and CLI `build` also accept `allPackages` in the profile. With that option, archive paths under `build/packages` follow the Bob project root, including the temporary Native project. See the [example](../example/api/README.md).

## 4. What an export contains
game.js imports js/boot_config.js, js/defold_engine.js and js/bootstrap.js. WASM and archive files live in engine/ by default or boot/ with WeChat main layout.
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

TikTok is not a Douyin alias: its entry, config, and namespace differ, and the host exposes `wx`/`tt` compatibility aliases (the runtime prioritizes `TTMinis.game`). Keep these constraints in mind.

- **No file-system writes or `getStorageInfoSync`**: can terminate the client; saves default to key-value storage ([Saves](#7-saves)) and the bridge blocks those calls.
- TikTok defaults to host audio and storage saves.

## 6. Lua SDK

For WeChat games, start with [the reusable game client](WECHAT_OFFLINE_zh.md) and the [Lua reference](API.md). Use the library and exporter from the same source revision. The game owns consent, reward rules and save encoding.

Use the v0.6.0 source for both the CLI and Lua SDK. Run `npm ci` and `npm pack` in the checkout. Add a library ZIP from the same commit to Defold or copy the minigame directory. Add one persistent /minigame/pump.go for async work. Forward on_message and detach in final in each owning component.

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

In Pure Lua + JS mode, call `sdk.on_window_event(self, event)` from your window listener for both focus loss and gain. This pauses polling on focus loss and checks pending work on the first available update after focus returns. Without this optional hook, Lua may still call the bridge while hidden. JS keeps the queue intact until the host is visible again.

Defold has one listener slot. If your game has no listener, a persistent script can register `window.set_listener(sdk.on_window_event)` and clear it on shutdown, as in the [example](../example/api/apitest.script). Keep using `lifecycle.changed` for the actual hide and show events.

Inspect the CLI --json report, startup stages and error codes. For ABI_MISMATCH rebuild the matching library and full package. HOST_ERROR indicates host failure. Never infer login, ad rewards or payment success from delivery.

[Lua API](API.md) · [ABI 2](BRIDGE_ABI_2_zh.md)

For WeChat-specific calls, see the [official-declaration-generated wrappers](WECHAT_API.md).
Require `minigame.wechat` as `wx`, then call e.g. `wx.get_network_type(self, {}, callback)`.
Argument/result fields keep their official spellings. Forward sdk.on_message, detach in final,
and stop event handles with sdk.stop or the generated off_xxx(self, id) helpers. The generator
inventories all 387 declared Wx members with 186 generated handlers and 28 listener stop helpers.
Every native entry uses wx.* with its official fields; login returns {code}, and check_session
succeeds with an empty object. WeChat no longer registers the old account.*, ui.* or system.*
forwarding services. Storage isolation, sharing policy, payments and owned resources remain
SDK business services with no generated aliases. Every remaining
member has an explicit ownership or type limitation in the coverage table. Ads, payments, storage
and native objects retain their SDK contracts and ownership. New manual examples require local
wechat_api_arguments configuration. Read runtime.capabilities pages for the full live service list;
runtime.info reports whether its capability prefix was truncated to fit the response limit.

## 7. Saves

`sys.save()`, `sys.load()`, and `io.*` work unchanged via `js/idb_store.js`, which backs Emscripten IDBFS with host storage:

| Backend | Default on | Storage layout | Note |
|---|---|---|---|
| `fs` | WeChat, Douyin | `USER_DATA_PATH/defold-minigame/idb/` (`index.json` + `.bin` per file) | Bounded by host user-data quota |
| `storage` | TikTok | Key-value storage (base64) | Subject to per-key size limits; keep saves small |
| `memory` | `--persistence off` or no durable API | RAM only | Lost on restart (warns at boot) |

Saves hydrate before `main()`, so `sys.load()` works on frame 1. Game archives are read from the package on every launch and never mix with saves.

## 8. Audio
Check runtime.info engineAudio. When disabled, ship audio via --assets, use sdk.create_audio(self, { src = "assets/bgm.mp3" }), check for errors and call player:play(self).
## 9. Input

- **Touch**: multi-touch events forward directly to the engine; Defold maps the first touch to `MOUSE_BUTTON_LEFT`.
- **Text input**: `gui.show_keyboard()` opens the host keyboard and diffs full-string updates into character input, backspaces, and Enter (`action.text` in `on_input`; no mid-string cursor movement).
- **Physical keyboards / gamepads**: unavailable in mini games.

## 10. Display

- **Pixel ratio**: `1×` unless `display.high_dpi` is enabled; with `high_dpi`, clamped by `html5.min_pixel_ratio` / `html5.max_pixel_ratio` (default cap `2`), overridable via `--pixel-ratio` and `--max-pixel-ratio`. `window.get_display_scale()` reports the active ratio.
- **Orientation & resize**: orientation is fixed at export in `game.json`; host window resizes update the canvas for the next engine frame.
- **WebGL**: requests WebGL 2 and falls back to WebGL 1 (used directly below iOS 15.2; WeChat recommends avoiding WebGL 2 below iOS 15.5).

## 11. Network

- `http.request()` maps to host `request`; register allowed request domains in each platform console before release (disable domain checks during DevTools testing).
- WebSocket maps to host `connectSocket` (untested; provided for native extensions).

![Main package and engine subpackage layout](images/package-en.svg)

## 12. Package size and subpackages

Exports enforce main and total limits before publishing:

| Part | Location | Size (stock Defold 1.14.2) |
|---|---|---|
| Engine glue, loader, adapter | main package | ~0.45 MB |
| Engine binary | `engine` subpackage | 3 MB (0.94 MB Brotli) |
| Game archive | `engine` subpackage | depends on game |
| `--assets` files | main package | depends on game |
| `--subpackage` files | dedicated subpackages | depends on game |

Keep the base game archive in the package. Compress textures, remove unused assets and deliver optional content as WeChat content archives when needed. Set `html5.heap_size` against the heaviest scene and profile cold start, steady play and scene exit on target devices. See the [WeChat performance checklist](WECHAT_PERFORMANCE_zh.md).

### Your own subpackages

Ship loose files accessed by path (audio, images, data) outside the 4 MB main package:

```bash
node bin/defold-minigame.mjs export ... \
  --subpackage levels=./minigame_levels \
  --subpackage voices=./minigame_voices
```

Each folder is copied to `<name>/`, declared in `game.json`, and given a placeholder `game.js` if missing (required by directory subpackages on mini-game hosts):

Call sdk.request(self, "package.load", { name = "levels" }, callback) before accessing the package.

Query package.list with an optional non-negative offset for up to 64 names and total. Query package.status by name for downloaded, loaded, prefetching and loading. Subscribe to package.progress by name before loading. Events carry phase (prefetch or load), progress (0–100), and optional byte counters. Only the latest queued progress per subscription and phase is retained. Hosts may omit progress. Use the request result for completion and sdk.stop(self, id) to unsubscribe.

```lua
local id, err = sdk.subscribe(self, "package.progress", { name = "levels" }, function(owner, event, issue)
    if issue then return end
    owner.phase, owner.percent = event.phase, event.progress
end)
```

On WeChat and Douyin, declare "texts": ["note"] in a directory package to expose its top-level UTF-8 note.txt after activation. Query package.text with name and key "note" for text. The encoded response including its envelope must fit 4096 bytes. No raw paths or TikTok file access.

Use diagnostics.log with message (up to 512 UTF-16 units) and optional level info, warn or error for sanitized diagnostics only. Request ads.rewarded.load with adUnitId to preload a rewarded placement. Only a confirmed viewing can complete a reward.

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

Call sdk.command("startup.first_playable", {}) once playable. Await sdk.load_content(self, "next", callback) before entering the scene. Call sdk.unload_content(self, "next") after unloading the scene.

### Trimming the engine for pure 2D games (`.appmanifest`)

The exporter intentionally does not hardcode engine trimming because it triggers a Defold Extender cloud build and depends on which subsystems your game uses. For a pure 2D casual game without physics, 3D models, tilemaps, recording, WAV audio, BasisU texture compression, or dynamic content archives, you can attach an `.appmanifest` via `native_extension.app_manifest` in `game.project` (reference example: [`example/api/casual_2d.appmanifest`](../example/api/casual_2d.appmanifest)).

- Keep `liveupdate` if you use `sdk.load_content(self, name, callback)` / Defold content archives; keep `basis_transcoder` and `graphics_transcoder_basisu` if you enable texture compression; keep the audio decoder matching your assets (`.ogg` uses `tremolo`/`decoder_ogg`, `.wav` uses `decoder_wav`).
- Custom `.appmanifest` builds require Defold Extender network access and may need symbol updates across engine upgrades (generate or diff via Defold's App Manifest Generator).


## 13. Exporting again

All targets count retained files against package limits. Repair invalid project JSON before exporting. A manifest with inconsistent ownership is refused even with `--force`.

Re-exporting into the same folder is transactional:

- Files are staged, hashed, and verified beside `--output`, then swapped under a sibling lock. Failed exports leave the previous output untouched.
- Only exporter-owned top-level paths (`game.js`, `game.json`, `project*.config.json`, `js/`, `engine/`, `assets/`, declared subpackages, manifest) are managed; unrelated files are preserved and dropped subpackages are removed.
- Hand-edited or unexpected files inside owned paths halt the export unless `--force` is passed.
- `project.config.json` and `project.private.config.json` are preserved across DevTools edits: re-exports refresh App ID / project type (and name with `--name`); `--force` restores defaults.
- Crash leftovers (`.lock`, `.staging-*`, `.backup-*`) halt the next export with their paths for manual review.

## 14. Compatibility
Inspect the CLI --json report, startup stages and error codes. For ABI_MISMATCH rebuild the matching library and full package. HOST_ERROR indicates host failure. Never infer login, ad rewards or payment success from delivery.

[Matrix](../support-matrix.json) · [M5](RELEASING.md)
