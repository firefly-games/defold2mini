---
name: defold-minigame
description: Export a Defold game as a WeChat, Douyin, or TikTok mini game with the defold-minigame exporter, and use its minigame Lua SDK for login, storage, sharing, ads, payment, host audio, and subpackages. Use when the user wants a Defold project to run as a mini game (微信小游戏, 抖音小游戏, TikTok Mini Game), mentions defold-minigame, defold2mini, or defold_for_minigame, hits an export error or a start-up failure in WeChat DevTools, Douyin DevTools, or ttmg, or writes Lua that calls minigame functions.
license: MIT
metadata:
  version: "0.5.0"
---

# Defold Mini Game

This skill describes version 0.5.0, an unpublished experimental candidate. Use the local checkout and npm pack until the tag exists. Validate the user's game separately. Do not publish, pay or replace user files during testing.

## Export

Use Node 22.12.0 or later and Defold 1.14.2 release wasm-web. Inspect the bundle and engine SHA with defold-minigame inspect --bundle DIR --json. Use export --platform wechat --appid ID --bundle DIR --output NEW_DIR. For build use --project DIR --bob JAR --java JAVA. Check --orientation, --assets, --subpackage, --package-config and --boot-layout in the usage reference. Keep persistence defaults. Never force an export over unknown files.

## SDK

Use minigame.sdk and one pump.go for async work. Check sdk.query("runtime.info", {}) before choosing capabilities. Use sdk.command for synchronous changes, sdk.request for one result, sdk.subscribe and sdk.stop for listeners. Handle both admission errors and callback(self, result, err). Forward sdk.on_message and call sdk.detach in final. Use sdk.create_audio for host audio. Await sdk.load_content before loading a dependent scene and call sdk.unload_content after unloading it. Rebuild the entire package on an ABI mismatch.

## After the release tag exists

Pin both parts to the same version. These addresses are reserved for release.

    git clone --branch v0.5.0 --depth 1 https://github.com/firefly-games/defold2mini.git
    npx --yes github:firefly-games/defold2mini#v0.5.0 --version
    https://github.com/firefly-games/defold2mini/archive/refs/tags/v0.5.0.zip

## The three platforms

| | WeChat | Douyin | TikTok |
|---|---|---|---|
| `--platform` | `wechat` | `douyin` | `tiktok` |
| `--appid` | App ID | App ID | Client Key |
| Developer tool | WeChat DevTools | Douyin DevTools | `ttmg` |
| Main package, total | 4 MB, 30 MB | 4 MB, 20 MB | 4 MB, 30 MB |
| `sys.save` writes to | files | files | key-value storage |
| Engine sound | on | on | off by default |

On Douyin the total is 30 MB for a game with virtual payment enabled: pass `--total-limit-mb 30`.

TikTok requires client version 43.4.0 or later. Check runtime.info for sharing capabilities. Keep TikTok storage small.

## References

- [references/quick-start.md](references/quick-start.md): the four steps from a Defold project to a running mini game, and what the start-up log says when it stops.
- [references/usage.md](references/usage.md): every option, what an export contains, the platform differences, saves, audio, input, display, network, package size and subpackages, exporting again, compatibility, supported Defold versions, and the FAQ.
- [references/api.md](references/api.md): every function of the `minigame` module.

The same documents are on the web, in English and Chinese, at `https://firefly-games.github.io/defold2mini/`. Answer the user in their language whichever one these files are written in.
