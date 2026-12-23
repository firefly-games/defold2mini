# Architecture

Defold Mini Game has two halves: a Node.js **exporter** that runs on the developer's machine and a zero-dependency **runtime** shipped inside every exported mini-game package.

> This document describes v0.4.0 and ABI 1. The [next framework design](FRAMEWORK_zh.md), [ABI 2](BRIDGE_ABI_2_zh.md) and [migration plan](MIGRATION_zh.md) were approved in `7ed2fe2`. See [M1](M1_zh.md), [M2](M2_zh.md), [M3](M3_zh.md) and [M4](M4_zh.md).

## Components

![What happens at export time and at run time: the exporter verifies the bundle and composes the engine module; at run time the game, the Defold engine, the adapter, and the host form four layers](images/architecture-en.svg)

```text
Defold HTML5 bundle                      exported mini-game project
┌──────────────────────┐                ┌──────────────────────────────────────┐
│ dmloader.js          │                │ game.js              platform entry  │
│ <exe>_wasm.js  glue  │   exporter     │ adapter.js           adapter facade  │
│ <exe>.wasm           │ ─────────────▶ │ js/env/*             DOM/input/audio │
│ archive/*            │                │ js/bootstrap.js      startup flow    │
└──────────────────────┘                │ js/loader.js         engine boot     │
                                        │ js/packages.js       subpackages     │
  engine/bundle_reader   verify bundle  │ js/idb_store.js      saves           │
  engine/wasm_scanner    wasmparser     │ js/bridge.js         Lua ⇄ host      │
  engine/module_composer acorn rewrite  │ js/defold_engine.js  dmloader + glue │
  exporter/exporter      assemble/guard │ engine/dmengine.wasm.br              │
  exporter/publisher     transactional  │ engine/archive/*.bin                 │
                                        └──────────────────────────────────────┘
```

The Node.js CLI/exporter uses standard npm packages (`commander`, `zod`, `defu`, `wasmparser`, `acorn`, `magic-string`, `execa`, `consola`, `bytes`), while `runtime/` has **zero** external dependencies:

- `src/cli.mjs` — `commander` CLI (`export`, `build`, `inspect`).
- `src/core/` — shared primitives (`errors.mjs`, `fs.mjs`, `logger.mjs`, `meta.mjs`).
- `src/engine/` — Defold bundle analysis and composition: `bundle_reader.mjs`, `wasm_scanner.mjs` (`wasmparser`), `source_rewriter.mjs` (`acorn` + `magic-string`), `module_composer.mjs`, `bob_builder.mjs` (`execa`).
- `src/exporter/` — export pipeline: `config.mjs` (`zod` + `defu`), `contributors.mjs` (composable package contributors), `size_guard.mjs`, `publisher.mjs` (transactional publish), `exporter.mjs`.
- `runtime/common/js/platform_runtime.js` — selects exactly one provider (`wx`, `tt`, or `TTMinis.game`); no other runtime module probes host globals directly.
- `runtime/common/adapter.js` — composes the browser environment from `runtime/common/js/env/{canvas,dom,input,audio,network}.js` and `primitives.js`.
- `runtime/common/js/{bootstrap,loader,packages,idb_store,bridge}.js` + `minigame/minigame.lua` — startup, subpackage/archive loading, persistence, and Lua bridge.

## The engine module

In a browser, `dmloader.js` and the Emscripten glue share the page global scope. Mini-game modules have no shared global scope, no `document`, and (on TikTok) a `GameGlobal` separate from `globalThis`. The exporter places both files verbatim, in order, inside one function scope:

```js
function bootDefoldEngine(host) {
  var window = host.window, document = host.document, /* … 38 bindings … */;
  var i, total, downloaded;         // dmloader's implicit globals

  /* dmloader.js, verbatim */
  host.configure({ CUSTOM_PARAMETERS, EngineLoader, Module, GameStartup, … });
  /* engine glue, verbatim */
  host.onGlueLoaded({ Module });
}
```

Top-level `var`s see each other without renaming, and browser globals bind to local adapter variables without touching the host's globals. Only two AST-based mechanical rewrites (`src/engine/source_rewriter.mjs`, via `acorn` + `magic-string`) are applied and counted in the report:

| Rewrite | Reason |
|---|---|
| `eval(` → `__defoldMiniGameEval(` in engine glue | Hosts disable `eval`; routes `html5.run()` to the Lua bridge |
| `function(_, _)` → `function(_, _unused)` in `dmloader.js` | Duplicate parameter names fail in strict mode |

Before writing, the composed module is compiled (never executed) in both sloppy and strict mode.

## Loader generations

| | `legacy` (≤ 1.14.0) | `session` (≥ 1.14.1) |
|---|---|---|
| Startup coordinator | Callbacks invoke `Module._preloadAndCallMain()` | `GameStartup` awaits readiness signals |
| Detection marker | `_preloadAndCallMain` | `var GameStartup` |
| Runtime boot path | Feeds archive via `onArchiveFileLoaded` / `onArchiveLoaded`; `dmloader` calls `main` | Starts a session, feeds archive, awaits `runtime` & `storage` signals, then invokes `preloadAll()` and `_callMain()` |

In both paths, the runtime replaces only three browser concerns: archive download, WebAssembly download/instantiation (`Module.instantiateWasm`), and the DOM progress bar (`ProgressView`). Everything else runs `dmloader.js` unmodified.

## WebAssembly policy

`src/engine/wasm_scanner.mjs` decodes every section and function body with `wasmparser` (release engines strip `target_features`, so the instruction stream is authoritative). Undecodable bodies mark the scan incomplete and fail the export.

| Blocking | Reported only |
|---|---|
| SIMD, threads / shared memory, exception handling, 64-bit memory, tail calls, GC, multiple memories | bulk memory, sign extension, non-trapping conversions, reference types, multi-value, mutable globals, i64 on JS boundary |

## Persistence

`dmloader.js` mounts Defold's persistent directory as Emscripten IDBFS. `js/idb_store.js` implements the IndexedDB subset IDBFS uses (single store, out-of-line keys, `timestamp` key cursor, `get`/`put`/`delete`, transaction completion) over pluggable backends:

| Backend | Default platforms | Layout |
|---|---|---|
| `fs` | WeChat, Douyin | `USER_DATA_PATH/defold-minigame/idb/<db>/index.json` + one `b<N>.bin` per file |
| `storage` | TikTok | Key-value storage with base64 payloads |
| `memory` | `--persistence off` or no durable host API | Volatile (warns at startup) |

Writes allocate a new blob ID first, swap the index (temp file + rename on `fs`), then delete superseded blobs, keeping the previous index readable across mid-write crashes. Game archives are never persisted here.

## The Lua bridge

![One SDK call across the Lua bridge: a call command through html5.run, the host API call, the queued result, the per-frame poll, and the Lua callback](images/bridge-en.svg)

```text
minigame.lua ── html5.run(json) ──▶ bridge.run ──▶ PlatformRuntime.api
     ▲                                  │
     └──── poll once per frame ◀── event queue ◀── success / fail / host events
```

- **Handshake & commands**: one fixed handshake expression (evaluates to `""` in plain browsers, recognized without `eval` in mini games), followed by JSON ops only (`info`, `call`, `sync`, `on`, `off`, `new`, `invoke`, `listen`, `get`, `set`, `release`, `share`, `has`, `poll`, `log`, `first_playable`, `stage_archive`, `release_archive`). Arbitrary JavaScript is rejected.
- **Routing**: [Defold 1.14](https://defold.com/2026/10/12/Defold-1-14-0/) shares one Lua state across game object, GUI and render scripts. ABI 1 assigns a client ID per handshake. Scripts requiring the same SDK share that ID. The SDK uses `msg.url()` to defer callbacks to active polling components. An inactive component's callback can still run in another poller's context.
- **Safety & versioning**: `bridgeAbi` must match `support-matrix.json` exactly; per-platform block lists prevent Lua from calling crash-prone APIs (e.g., TikTok file system / storage enumeration / battery).

## Export transaction

Exports never mutate the destination in place (`src/exporter/publisher.mjs`):

1. Validate options, verify bundle, scan WASM, compose engine module, enforce package limits.
2. Write all files and a SHA-256 manifest into a sibling staging folder, then verify the staged tree.
3. Acquire a sibling lock, verify existing exporter-owned files against the previous manifest (stopping on hand-edits unless `--force`), move old owned top-level paths to a sibling backup, and swap staged paths in (rolling back on error).

Unowned top-level paths are preserved. `project.config.json` and `project.private.config.json` are owned but hash-exempt: subsequent exports merge missing keys and refresh App ID / project type (plus name when `--name` is passed) while preserving developer-tool edits (`--force` resets them). Crash-orphaned `.lock`, `.staging-*`, or `.backup-*` siblings halt the next export until inspected.

## Version axes

| Axis | Changes when | Rule |
|---|---|---|
| Tool SemVer (`toolVersion`) | Exporter or runtime behavior changes | Pre-1.0: breaking changes bump minor |
| Bridge ABI (`bridgeAbi`) | Lua ⇄ JS protocol changes | Exact match required |
| Runtime schema (`runtimeSchema`) | `js/boot_config.js` format changes | Ships with matching loader |
| Output manifest schema | Ownership metadata changes | Only recognized manifests own a folder |

Per-engine and per-platform validation levels (`staticContract`, `wasmFeatureScan`, `devtool`, `realDevice`) and evidence (`hostRuns`) live in `support-matrix.json`.

## Testing boundaries & DevTools findings

`test/sim/host.mjs` runs exported packages in isolated per-provider realms (including TikTok's split `GameGlobal` and crash traps) using Defold's real `dmloader.js` + an Emscripten glue stand-in (`test/fixtures/fake_engine_glue.js`). This proves contract consistency, not real rendering or audio performance.

Real-engine DevTools runs (via `scripts/devtools_probe.mjs`) uncovered three host/engine behaviors now encoded into both the runtime and the simulated-host tests:

1. **Canvas sizing**: Emscripten calls `canvas.style.setProperty()` / `removeProperty()` on the first buffer swap; added to the DOM adapter.
2. **DevTools simulated OS**: WeChat DevTools reports a simulated old iOS version (`platform: "devtools"`), causing WebGL 1 fallback; adapter omits OS version in DevTools UA.
3. **Same-frame taps**: Douyin DevTools (`douyinide miniapp-tap`) sends touchstart + touchend within one frame before the engine samples input; `env/input.js` counts `requestAnimationFrame` ticks and defers same-frame releases to the next frame.
