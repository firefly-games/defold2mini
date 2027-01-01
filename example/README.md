# 示例 · Examples

| 示例 | 打开的 Defold 工程 | 用途 |
| --- | --- | --- |
| [API 验收](api/README.md) | 仓库根目录的 [game.project](../game.project) | 使用本地 SDK，检查微信双模式、GO 和 GUI 回调、存档、音频以及分包加载 |
| [捏一座岛](island/README.md) | [island/game.project](island/game.project) | 使用已发布的 SDK，体验触摸操作、建造和存档 |

使用 Defold 1.14.2。首次使用导出工具前，在仓库根目录运行 `npm ci`。

- **验证 SDK** 时打开根工程，入口是 [api/main.collection](api/main.collection)。在编辑器的 **Project → Bundle → Mini Game — WeChat** 中选择消息模式。微信分包测试需要额外的构建参数，见 [API 构建说明](api/README.md#wechat)。
- **运行游戏** 时打开岛屿工程并获取依赖。岛屿工程不参与根工程的构建。需要完整游戏资源时请克隆仓库，SDK 的标签 ZIP 不包含游戏。

Open the repository root project to test the local SDK. To play Island, clone the repository, open `example/island/game.project` and fetch libraries. The SDK archive excludes the game.
