# Quick start

Defold 1.14.2 · ABI 2 · v0.5.0

## What you need

| Requirement | Notes |
|---|---|
| Node.js 22.12.0+ | Run `npm install` once after cloning; exported mini-game runtime has no external dependencies |
| Defold editor | Builds the HTML5 bundle (checked: 1.14.2) |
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
npm ci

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
Exported MyGame (Defold 1.14.2) for WeChat Mini Game
  ...
```

## 3. Add the Lua SDK (optional)

Use the v0.5.0 source for both the CLI and Lua SDK. Run `npm ci` and `npm pack` in the checkout. Add a library ZIP from the same commit to Defold or copy the minigame directory. Add one persistent /minigame/pump.go for async work. Forward on_message and detach in final in each owning component.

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
> Engine audio is off by default on TikTok. Use `sdk.create_audio(self, options)` with `--assets` or `--subpackage`; see [Audio](USAGE.md#8-audio).

Inspect the CLI --json report, startup stages and error codes. For ABI_MISMATCH rebuild the matching library and full package. HOST_ERROR indicates host failure. Never infer login, ad rewards or payment success from delivery.

[Lua API](API.md) · [CLI](USAGE.md)