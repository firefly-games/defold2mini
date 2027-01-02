# Changelog

## 0.6.0

- Create a reusable WeChat game client with `sdk.wechat_game`. Both delivery modes use the same API and keep ABI 2.
- Configure sharing, ads and optional services in the editor or the `wechat.features` export profile. Only enable cloud backups, recording and analytics when the game needs them.
- Use Island as the full integration example. The API test project and Island now live under `example/`.
- Export a friend leaderboard in its own open data context. See the [integration guide](docs/WECHAT_OFFLINE_zh.md) for opt-in services and [release notes](docs/releases/v0.6.0.md) for verification limits.

## 0.5.0

See the [release notes](docs/releases/v0.5.0.md) for validation coverage and limitations.

- Bridge ABI 2 introduces registered services, a shared message pump and component-owned callbacks.
- WeChat exports can use Pure Lua + JS or Native Extension. The editor and CLI select the same delivery modes.
- The runtime queues results while hidden, resumes delivery on return and supports on-demand WeChat content.

### Migration from 0.4

1. Keep the previous game, exporter and SDK together for rollback. Rebuild the whole game with the matching CLI and Lua library from the new tag. ABI 1 and ABI 2 cannot be mixed.
2. Enable shared script state, require `minigame.sdk` and add one persistent `/minigame/pump.go`. Forward `sdk.on_message` and call `sdk.detach(self)` from each receiving component's `final`.
3. Select the WeChat delivery mode in the editor. Forward both focus events for polling. Check business storage keys against the new namespace and plan migration before rollout. Restoring the old bundle does not migrate new keys.

[English usage](docs/USAGE.md) · [中文接入](docs/USAGE_zh.md) · [微信双模式](docs/WECHAT_NOTIFY_zh.md) · [迁移说明](docs/MIGRATION_zh.md)

## 0.4.0

The [ABI 1 release](https://github.com/firefly-games/defold2mini/releases/tag/v0.4.0) remains available for projects that need the previous runtime.
