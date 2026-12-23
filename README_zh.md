<h1 align="center">Defold Mini Game</h1>

<p align="center">
  <strong>一条命令，将 Defold HTML5 包转换为微信、抖音或 TikTok 小游戏工程。</strong>
</p>

<p align="center">
  <a href="docs/QUICK_START_zh.md">快速开始</a> ·
  <a href="docs/USAGE_zh.md">使用指南</a> ·
  <a href="docs/API_zh.md">Lua SDK</a> ·
  <a href="docs/AI_AGENTS_zh.md">AI 助手</a> ·
  <a href="docs/ARCHITECTURE.md">架构</a> ·
  <a href="docs/RESEARCH_zh.md">调研与设计依据</a> ·
  <a href="https://firefly-games.github.io/defold2mini/">官网</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/images/banner-zh.svg" width="860" alt="Defold 打出的 HTML5 包经过 defold-minigame export 一条命令，变成微信、抖音或 TikTok 的小游戏工程" />
</p>

> [!WARNING]
> **v0.4.0（实验版）。** 已使用仓库自带的 API 测试应用在 Defold 1.14.1 官方引擎上跑通微信、抖音开发者工具及三平台 iOS/Android 真机（覆盖启动、渲染、触摸、存档、分包、Lua SDK；微信与抖音验证了音频）。上线前请务必在开发者工具和真机上实测你的游戏。

<table>
  <tr>
    <td align="center" width="25%"><h3>官方引擎直出</h3><sub>直接使用 Defold 官方 HTML5 引擎，无需 Emscripten 或自编引擎</sub></td>
    <td align="center" width="25%"><h3>3 个平台</h3><sub>同一份 HTML5 包导出微信、抖音与 TikTok Native</sub></td>
    <td align="center" width="25%"><h3>54 个 SDK 函数</h3><sub><code>minigame</code> Lua 模块，另可透传宿主任意接口</sub></td>
    <td align="center" width="25%"><h3>运行时零依赖</h3><sub>导出的小游戏运行时无外部依赖；命令行工具需 Node.js 22+</sub></td>
  </tr>
</table>

## 演示与截图

<p align="center">
  <a href="https://firefly-games.github.io/defold2mini/#demo"><img src="docs/videos/island-poster.png" width="210" alt="演示游戏《捏一座岛》的画面：一座低多边形小岛，有一排红顶小屋、小路、木桥、钟楼、花田和麦田，四周是浅色的海" /></a>
  <img src="docs/screenshots/apitest-wechat-devtools-1.png" width="210" alt="API 功能测试列表在微信开发者工具模拟器里的截图：Setup、Generic access、Account、Key-value storage 几组，自动项全部为绿色" />
  <img src="docs/screenshots/apitest-douyin-devtools-2.png" width="210" alt="API 功能测试列表在抖音开发者工具模拟器里滚动到末尾的截图：Host audio、Subpackages、Engine 几组，分包的加载、读取、播放都是绿色" />
</p>
<p align="center"><sub>左：<a href="demo/island/">demo/island</a> 3D 演示游戏（<a href="https://firefly-games.github.io/defold2mini/#demo">录屏</a>，不包含在 tag 源码包中，需 clone 仓库获取）。中/右：Defold 1.14.1 API 测试应用在微信与抖音开发者工具中的实拍截图。</sub></p>

## 工作原理

Defold HTML5 包依赖浏览器环境（`window`、`document`、XHR、IndexedDB、`eval`），而小游戏均不提供：

- **导出器**：校验 HTML5 包、扫描 WASM 特性、将 `dmloader.js` 与引擎胶水原样封装为单个作用域模块并生成平台配置。
- **运行时适配层**：基于 `wx`、`tt` 或 `TTMinis.game` 提供画布、触摸、键盘、网络、音频与持久化存档。
- **Lua SDK**：`minigame` 封装登录、存储、原生 UI、分享、广告、支付、宿主音频与分包，在编辑器和桌面端自动安全降级。

<p align="center">
  <img src="docs/images/architecture-zh.svg" width="860" alt="导出时：读取 HTML5 包、校验、把 dmloader.js 和引擎胶水合成进一个作用域模块、生成主包和 engine 分包。运行时自上而下四层：你的游戏、原样运行的 Defold 引擎、本项目的适配层、宿主 wx、tt 或 TTMinis.game" />
</p>

## 快速开始

1. 在 Defold 中打包：**Project > Bundle > HTML5 Application**（架构选 `wasm-web`，Variant 选 Release）。
2. 导出（需 Node.js 22+）：

   ```bash
   git clone --branch v0.4.0 --depth 1 https://github.com/firefly-games/defold2mini.git
   cd defold2mini && npm install
   node bin/defold-minigame.mjs export \
     --bundle path/to/bundle/MyGame --platform wechat --appid wx0123456789abcdef --output ../minigame-wechat
   ```

3. 在微信/抖音开发者工具中导入输出目录，或对 TikTok 执行 `ttmg init && ttmg dev`。

可选接入 Lua SDK：在 `game.project` 的 Dependencies 中添加同版本依赖，执行 **Project > Fetch Libraries**，并将 `/minigame/minigame.go` 放入启动 collection：

```text
https://github.com/firefly-games/defold2mini/archive/refs/tags/v0.4.0.zip
```

**[分步教程与 Lua 示例 →](docs/QUICK_START_zh.md)**

## 交给 AI 编程助手

仓库内置 Agent Skill（[`skills/defold-minigame/`](skills/defold-minigame/SKILL.md)）。Claude Code 安装命令：

```text
/plugin install defold-minigame --marketplace firefly-games/defold2mini
```

`dsh` / Codex 将 `skills/defold-minigame` 放入 `~/.agents/skills/`；其他工具可执行 `npx skills add firefly-games/defold2mini`。**[完整安装与用法 →](docs/AI_AGENTS_zh.md)**

## 平台

| 平台 | 运行时 API | `game.json` 分包字段 | 总包上限 | 状态 |
|---|---|---|---|---|
| 微信小游戏 | `wx` | `subpackages` | 30 MB | 🧪 实验：已跑通微信开发者工具与 iOS / Android 真机 |
| 抖音小游戏 | `tt` | `subPackages` | 20 MB | 🧪 实验：已跑通抖音开发者工具与 iOS / Android 真机 |
| TikTok Mini Game Native | `TTMinis.game` | `subpackages` | 30 MB | 🧪 实验：已通过 `ttmg dev` 跑通 iOS / Android 真机（需 TikTok 43.4.0+） |

三平台主包上限均为 4 MB。以 Defold 1.14.1 官方引擎为例，空工程导出主包约 0.42 MB，`engine` 分包约 0.92 MB（WASM 从 2.89 MB 压至 0.92 MB）。业务散文件可通过 `--subpackage name=dir` 打入独立分包（见[包体与分包](docs/USAGE_zh.md#12-包体与分包)）。

<p align="center">
  <img src="docs/images/package-zh.svg" width="860" alt="主包只有入口、配置、适配层和引擎模块，约 0.42 MB；engine 分包里是 Brotli 压缩后的官方引擎和游戏归档" />
</p>

## 支持的 Defold 版本

| Defold | 引擎 SHA1 | 加载器 | 静态核对 | 开发者工具 | 真机 |
|---|---|---|---|---|---|
| **`1.14.2`**（最新） | `6e41e89fcfe6` | 会话式 | ✅ | 🟡 微信 | ⬜ |
| `1.14.1` | `ee283d4dad9f` | 会话式 | ✅ | ✅ | ✅ |
| `1.14.0` | `d295ed4edff2` | 旧式 | ✅ | ⬜ | ⬜ |

导出按 `dmloader.js` 与引擎胶水的结构契约放行，而非绑定版本号；未列出的版本会带警告导出。Defold 1.14.2 稳定版已通过静态核对，API 测试应用已在微信开发者工具（基础库 3.18.1）跑通。[`support-matrix.json`](support-matrix.json) 是唯一事实源。

## 验证状态

| 层级 | 覆盖范围 | 状态 |
|---|---|---|
| 单元测试 | WASM 扫描、包校验、引擎模块合成、事务发布、CLI | ✅ 自动化 |
| 模拟宿主 | 真实 Defold 1.14.0 / 1.14.1 `dmloader.js` + 胶水替身，覆盖 `wx` / `tt` / `TTMinis.game` | ✅ 自动化 |
| Lua 联调 | LuaJIT 运行 `minigame.lua` 对接真实 JS 桥 | ✅ 自动化 |
| 静态核对 | Defold 1.14.0 / 1.14.1 官方胶水与 WASM（结构、特性、严格模式编译） | ✅ 已做 |
| 开发者工具 | API 测试应用与官方示例在微信、抖音开发者工具及 `ttmg dev` 中运行 | ✅ 已做 |
| 真机 | API 测试应用在微信、抖音、TikTok 的 iOS / Android 真机运行 | ✅ 已做 |

模拟宿主测试仅验证适配层与加载器契约，不代表真实引擎的渲染与音频表现。开发者工具采集记录与真机运行结果统一维护在 [`support-matrix.json`](support-matrix.json) 的 `hostRuns` 中，测试边界详见[架构](docs/ARCHITECTURE.md)。

## 已知限制

- **TikTok 默认关闭引擎声音**：Defold 混音器播放模式曾在真机测试中导致 TikTok 崩溃，请改用 `minigame.inner_audio()`（或自担风险传 `--engine-audio on`）。
- **TikTok 不支持预设分享菜单**：`minigame.set_share_content()` 返回 `false`，请直接调用 `minigame.share()`。
- **游戏归档不支持 CDN 加载**：归档随包体下发，受平台总包上限约束。
- **`html5.run()` 不能执行任意 JS**：小游戏禁用 `eval`，该接口仅用于 `minigame` 桥接通信。
- **老 iOS（< 15.2）需打包 WebGL 1 着色器**：Defold 1.14.1+ 需在 `game.project` 中设 `shader.exclude_gles_sm100 = 0`。
- **未验证/不支持**：带 JS 库的原生扩展、Live Update，以及 Defold 编辑器插件（仅命令行工具）。

完整兼容性清单与常见问题见[使用指南](docs/USAGE_zh.md#14-兼容性清单)。

## 文档导航

| 目标 | 文档 |
|---|---|
| 导出第一个游戏 | [快速开始](docs/QUICK_START_zh.md) |
| CLI 选项、平台差异、存档、音频、分包、FAQ | [使用指南](docs/USAGE_zh.md) |
| 查询 SDK 函数 | [Lua SDK 参考](docs/API_zh.md) |
| 配合 AI 编程助手使用 | [交给 AI 编程助手](docs/AI_AGENTS_zh.md) |
| 导出器与运行时内部设计 | [架构](docs/ARCHITECTURE.md) |
| 调研与设计依据 | [调研与设计依据](docs/RESEARCH_zh.md) |
| 发版与认证新 Defold 版本 | [发布流程](docs/RELEASING.md) |

## 开发与贡献

下一代[框架方案](docs/FRAMEWORK_zh.md)、[ABI 2](docs/BRIDGE_ABI_2_zh.md) 和[迁移计划](docs/MIGRATION_zh.md)已通过审批，见 [M1](docs/M1_zh.md)、[M2](docs/M2_zh.md)、[M3](docs/M3_zh.md) 和 [M4 验收记录](docs/M4_zh.md)，当前发行版仍使用 ABI 1。配套文档包括[代码规范](docs/CODING_STANDARDS_zh.md)、[工程规范](docs/ENGINEERING_zh.md)和[复审记录](docs/FRAMEWORK_REVIEW_zh.md)。

使用 `bob.jar` 一步构建并导出根目录的 API 测试应用或 3D 演示游戏：

```bash
node bin/defold-minigame.mjs build --project . --bob path/to/bob.jar \
  --platform wechat --appid <你的 App ID> --assets example/assets \
  --subpackage extras=example/extras --output ../apitest-wechat
```

提交前执行 `npm install` 和 `npm run check`（或 `./scripts/test.sh`，需 Node.js 22+，可选 LuaJIT）。本地预览文档站：`node website/build.mjs && node website/serve.mjs`。修改图表请编辑 `scripts/generate_diagrams.mjs` 勿直接改 SVG；平台差异应收敛在 `PlatformRuntime` 和 Lua 桥之后。

## 许可证

[MIT](LICENSE)。导出产物里的 Defold 引擎文件保留 Defold License，见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。平台检测与事务导出设计改编自 [godot_for_minigame](https://github.com/AnranS/godot_for_minigame)。
