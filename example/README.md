# One Defold integration project

Open the repository [game.project](../game.project) in Defold 1.14.2. This is the sole maintained bridge test application. The independent island game is a product demo. All test scenes, including the optional second level, are under `example/`.

## WeChat

From the repository root, with the matching Bob and JDK 25, build the SDK, extras and ZIP together.

```sh
node bin/defold-minigame.mjs build --project . --bob <bob.jar> --java <java> --settings example/wechat_startup.settings --all-packages --platform wechat --appid <test-app-id> --lib-version 3.18.1 --package-config example/packages.json --output build/wechat
```

Import `build/wechat` as a game. Use **Run all** to run the automatic checks. Swipe vertically for more sections. Green means the check passed, red indicates failure, gray means unavailable, and purple marks manual actions. Delivery verifies component ownership independently of session validity. A HOST_ERROR from check_session does not demonstrate successful login.

- Restart the same project without clearing data. Both KV and SAVE should advance. Background and resume to verify LIFE. The paused proxy resumes after 4.4 s. Hide during this interval to exercise queued delivery.
- Load extras before playing the extra tone. The header shows native progress when reported. ZIP level activates a collection from next.zip. Release ZIP waits for proxy unload before releasing the mount. The automatic run performs both actions.
- Verify audible engine and host playback on a phone. Clipboard, sign-in, sharing, vibration, HTTP, keyboard, club UI, restart and exit require explicit taps. Only use a test account. Configure local test placements in `cases.lua` for ads, never commit IDs. The order gate only checks availability. Verify sandbox orders separately with a test backend.
- For the same HTML bundle exported with `--boot-layout main`, use a second disposable output. For a standalone startup check, build this same project with `--settings example/plain.settings` instead of the WeChat settings and omit `--all-packages` and `--package-config`. Tap to increment the counter, close and reopen. This scene has no pump or SDK import.
- For Douyin and TikTok use the normal build without the WeChat overlay, with `--package-config example/packages_portable.json`. ZIP and prefetch are WeChat-only. This portable configuration does not expose text assets.

## Tool replay

Use [the release procedure](../docs/RELEASING.md) on a temporary export. Inject `--storage apitest.autorun=1 --lifecycle` and collect with `--verify-example` for a complete WeChat run. The check requires explicit automatic completion and one ZIP stage and release. If the capture ends before completion, keep the failed sample and retest in the foreground with a longer window. Always inspect the frames too. For debugging only, `--storage apitest.autorun_ids=delivery,save,kv` selects automatic tests. Manual actions are never triggered from storage.
