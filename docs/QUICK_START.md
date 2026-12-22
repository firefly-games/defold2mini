# Quick start

Four steps take a Defold project to a mini-game project a developer tool can open.

## What you need

| Requirement | Notes |
|---|---|
| Node.js 22+ | Run `npm install` once after cloning; exported mini-game runtime has no external dependencies |
| Defold editor | Builds the HTML5 bundle (checked: 1.14.0, 1.14.1) |
| Developer tool | WeChat DevTools, Douyin DevTools, or TikTok's `ttmg` |
| App ID | From the platform console (Client Key on TikTok) |

## 1. Bundle for HTML5 in Defold

1. Choose **Project > Bundle > HTML5 Application**.
2. Keep `wasm-web` under **Architectures** (threaded pthread builds are ignored) and set **Variant** to **Release**.
3. Click **Create Bundle** to produce `<name>/` containing `index.html`, `dmloader.js`, `<name>_wasm.js`, `<name>.wasm`, and `archive/`.

> [!TIP]
> Run `node bin/defold-minigame.mjs inspect --bundle <folder>` to check engine version, sizes, and WebAssembly features without writing files.

## 2. Export the mini-game project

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

- `--platform`: `wechat`, `douyin`, or `tiktok` (one export per platform).
- `--output`: empty folder or previous export; must not overlap `--bundle`.
- `--orientation`: defaults to `auto` from `display.width`/`height`; override with `portrait` or `landscape`.
- `--subpackage name=dir`: ship loose audio/images outside the 4 MB main package ([details](USAGE.md#12-package-size-and-subpackages)).

Example output:

```text
Exported MyGame (Defold 1.14.1) for WeChat Mini Game
  output          /Users/you/minigame/mygame-wechat
  orientation     portrait
  main package    422.2 KB of 4.00 MB
  engine package  3.25 MB (engine 922.5 KB from 2.89 MB, archive 2.35 MB)
  total           3.66 MB of 30.00 MB
  html5.run       bridged to the minigame Lua module
```

## 3. Add the Lua SDK (optional)

Skip if you only need the game to run. For login, storage, sharing, ads, or payment:

1. Add the matching release URL to `game.project` **Dependencies** and run **Project > Fetch Libraries** (must match the exporter version):

   ```text
   https://github.com/AnranS/defold_for_minigame/archive/refs/tags/v0.1.1.zip
   ```

2. Add `/minigame/minigame.go` to your bootstrap collection (GUI scripts touching `gui.*` in callbacks must also call `minigame.update()` in their own `update()`).
3. Require and call it (safe in the editor/desktop — `is_available()` returns `false`):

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

Re-exporting into the same `--output` folder after changes is safe: only exporter-owned files are replaced.

## 4. Run it in a developer tool

### WeChat

Import the output folder via **Mini Game > Import** with your App ID. Use **Preview** to scan on a phone (enable iOS high-performance mode in the WeChat console; `game.json` already enables the flag).

### Douyin

Import the output folder as a mini game with your App ID. Douyin DevTools rewrites `project.config.json`; subsequent exports preserve its changes.

### TikTok

Run `ttmg setup` and `ttmg login` once, then inside the output folder (needs TikTok client 43.4.0+):

```bash
cd ~/minigame/mygame-tiktok
ttmg init     # with the Client Key you exported with
ttmg dev
```

> [!IMPORTANT]
> Engine audio is off by default on TikTok. Use `minigame.inner_audio()` with `--assets` or `--subpackage`; see [Audio](USAGE.md#8-audio).

## When something goes wrong

Start-up failures show a dialog and log `[DefoldMiniGame]` stages to the console:

| Console stops at | Likely cause |
|---|---|
| `1/5 loading subpackage 'engine'` | Subpackage failed to download; check network, `game.json`, and avoid WeChat tourist mode |
| `instantiating engine/dmengine.wasm.br` | Unsupported WebAssembly feature or outdated base library |
| `the engine glue is loaded; waiting for the runtime` | Engine init threw; check the error immediately following |
| No `[DefoldMiniGame]` lines | `game.js` never ran; check App ID and mini-game project type |
| `archive file … is N bytes…, export recorded M` | DevTools mixed old/new files; recompile or clear compile cache |

## Next

- [Usage guide](USAGE.md): all CLI options, platform differences, saves, audio, subpackages, FAQ.
- [Lua SDK reference](API.md): all 49 functions.
- [Architecture](ARCHITECTURE.md): exporter and runtime internals.
