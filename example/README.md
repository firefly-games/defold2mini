# One Defold integration project

The **WeChat generated APIs** section uses `minigame.wechat`, generated from the pinned official
`minigame-api-typings` declarations. Its system/network/battery read checks can run automatically;
all other generated cases require an explicit tap and local arguments in `example/test_config.lua`.
For example, set `wechat_api_arguments = { onMemoryWarning = {}, login = { timeout = 8000 } }`.
Use only disposable test data for cloud writes and deletions. No native values are logged. Tap a listener
again to stop it. Run all stops manual listeners before starting. All 387 declared Wx members are inventoried;
login returns the official code field, and check_session succeeds with an empty object.
WeChat native services use generated wx.* entries; WeChat uses the generated section directly, while Douyin and TikTok retain their own
platform sections. A command marked accepted has no completion callback. The original
SDK contracts still apply to storage, payments and resource factories. See
[the generated API mapping](../docs/WECHAT_API.md) for every generated adapter and pending member.

Open the repository [game.project](../game.project) in Defold 1.14.2. This is the sole maintained bridge test application. The independent island game is a product demo. All test scenes, including the optional second level, are under `example/`.

## Editor and CI

Run `npm ci` from the repository root. In Defold, open **Project → Bundle → Mini Game — WeChat**, **Douyin** or **TikTok**. Each form saves its own profile in [minigame.export.json](../minigame.export.json). **Save and Export** builds the single-threaded Release bundle and exports to that profile's directory. The default identifiers are for testing. Replace them locally when testing features that require a registered game.

The root [hooks.editor_script](../hooks.editor_script) enables the optional post-bundle integration. Check **After HTML5 Release bundling** for each platform you want to export after using Defold's native **HTML5 Application** bundle command. The **Build HTML5** Debug preview leaves these outputs alone. Check the editor console for the export outcome, since Defold reports the HTML5 bundle outcome separately.

The [CI example job](../.github/workflows/ci.yml) builds the same game once with Bob and explicitly exports it for all three targets, including both WeChat layouts. It also checks that a separate project can consume the Defold library ZIP. The packages and CLI JSON reports are available in the workflow artifact.

```sh
java -jar bob.jar --root . --platform wasm-web --architectures wasm-web \
  --variant release --bundle-output build/default/ci-html5 resolve build bundle
node bin/defold-minigame.mjs export --bundle build/default/ci-html5 \
  --config minigame.export.json --platform wechat --message-delivery polling --output build/ci/wechat
```

Use a clean output for each side when comparing editor and CLI output. An ordinary re-export retains developer tool settings from an existing package. For byte comparisons of the export process, use the same HTML5 input. Independent Defold 1.14.2 builds can serialize equivalent shader reflection records in a different order inside the archives.

## WeChat

From the repository root, with the matching Bob and JDK 25, build the SDK, extras and ZIP together.

```sh
node bin/defold-minigame.mjs build --project . --bob <bob.jar> --java <java> --settings example/wechat_startup.settings --all-packages --platform wechat --appid <test-app-id> --lib-version 3.18.1 --package-config example/packages.json --output build/wechat
```

The command uses polling by default. Add `--message-delivery native` to build with the notification extension. With `--all-packages`, archives under the project's `build/packages` come from the selected Bob build, including the isolated Native build.

Import `build/wechat` as a game. Use **Run all** to run the automatic checks. Swipe vertically for more sections. Green means the check passed, red indicates failure, gray means unavailable, and purple marks manual actions. Delivery verifies component ownership independently of session validity. A HOST_ERROR from check_session does not demonstrate successful login.

- Restart the same project without clearing data. Both KV and SAVE should advance. Background and resume to verify LIFE. The paused proxy resumes after 4.4 s. Hide during this interval to exercise queued delivery.
- Load extras before playing the extra tone. The header shows native progress when reported. ZIP level activates a collection from next.zip. Release ZIP waits for proxy unload before releasing the mount. The automatic run performs both actions.
- Verify audible engine and host playback on a phone. Clipboard, sign-in, sharing, vibration, HTTP, keyboard, club UI, restart and exit require explicit taps. Only use a test account. The empty order must be rejected before host dispatch. Verify real order handling separately with a sandbox backend.
- Set test-only units (rewarded, banner, custom, interstitial, splash) and a club openlink in [test_config.lua](test_config.lua) locally before building. Never commit IDs. Choose a placement first, then use the selected object controls. Load before showing interstitial and splash ads. Move / read works on buttons, banner and custom ads. Check Custom visible before and after hiding. Load page before Show page.
- Host tone and Extra tone observe canplay, play, ended and error. Loop test sets 50% gain and listens for play, pause, stop and error. Try Pause, Resume, Seek and Stop. Only one manual resource is active. Selecting another, tapping Release or starting Run all releases it. Blue listening status confirms registration only. Observe the actual event and the native UI or sound separately.
- To exercise migration in an isolated fixture, map example_legacy to example_old in the exported js/project.js legacyKeys and seed example_old with migration-test in the simulator. Use a fresh storage namespace. Tap Migrate test KV twice. The default build has no legacy keys and skips this check.
- For the same HTML bundle exported with `--boot-layout main`, use a second disposable output. For a standalone startup check, build this same project with `--settings example/plain.settings` instead of the WeChat settings and omit `--all-packages` and `--package-config`. Tap to increment the counter, close and reopen. This scene has no pump or SDK import.
- For Douyin and TikTok use the normal build without the WeChat overlay, with `--package-config example/packages_portable.json`. ZIP and prefetch are WeChat-only. This portable configuration does not expose text assets.

## Local Lua debugger

[The debugger helper](debugger/debugger.script) is an optional component for desktop runs with the VS Code Defold Kit launch configuration. Attach it to an initial collection only while debugging locally. The maintained example launches without it.

## Tool replay

The [controller](apitest.script) owns the example's single window listener. It forwards focus gain to the SDK so the next pump update can fetch pending results. The GUI logs lifecycle events from the bridge. A focus event alone should never add a hide or show line.

Use [the release procedure](../docs/RELEASING.md) on a temporary export. Inject `--storage apitest.autorun=1 --lifecycle` and collect with `--verify-example` for the WeChat automatic checks. The probe checks both component callbacks, save health, package reads, ZIP activation and release, and audio destruction. Inspect the level frame separately. A late capture or incomplete run needs a foreground retry with a longer window. Keep the failed sample.

For debugging, `--storage apitest.autorun_ids=delivery,save,kv` selects automatic tests. Storage cannot trigger manual actions. The Lua test harness supplies synthetic arguments for manual WeChat cases only inside its simulated host. Its results do not establish user consent, real service availability or device compatibility.
