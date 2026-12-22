# 交给 AI 编程助手

仓库内置 Agent Skill（[`skills/defold-minigame/`](../skills/defold-minigame/SKILL.md)），支持 Claude Code、DeepSeek Harness（`dsh`）、Codex 等工具，涵盖导出器定位、`game.project` 核查、三平台差异、Lua SDK 接入与 `[DefoldMiniGame]` 日志排错。

## 安装

### Claude Code

```text
/plugin install defold-minigame --marketplace AnranS/defold_for_minigame
```

Claude Code 2.1.275 之前分两步：

```text
/plugin marketplace add AnranS/defold_for_minigame
/plugin install defold-minigame@defold-for-minigame
```

终端里将 `/plugin` 换为 `claude plugin`。插件会连同导出器一起安装，无需单独 clone。

### dsh、Codex 和其他工具

将 `skills/defold-minigame` 复制或软链接到工具的 skill 目录：

| 工具 | 当前工程 | 全局用户目录 |
|---|---|---|
| DeepSeek Harness（`dsh`） | `<工程>/.dsh/skills/` 或 `<工程>/.agents/skills/` | `~/.dsh/skills/` 或 `~/.agents/skills/` |
| Codex | `<工程>/.agents/skills/` | `~/.agents/skills/` |
| Claude Code（不用插件） | `<工程>/.claude/skills/` | `~/.claude/skills/` |

软链接到 `~/.agents/skills/`（`dsh` 与 Codex 共用；`dsh` 只扫描一层目录）：

```bash
git clone --branch v0.1.1 --depth 1 https://github.com/AnranS/defold_for_minigame.git
(cd defold_for_minigame && npm install)
mkdir -p ~/.agents/skills
ln -s "$PWD/defold_for_minigame/skills/defold-minigame" ~/.agents/skills/defold-minigame
```

只复制 `skills/defold-minigame` 目录也可用：助手找不到本地导出器时会改用 `npx` 运行已发布版本。

### 通用安装器

```bash
npx skills add AnranS/defold_for_minigame
```

### 验证情况

| 途径 | 状态 |
|---|---|
| Claude Code 插件 | 已在 Claude Code 2.1.322 实测（GitHub 安装、识别 skill、运行自带导出器） |
| `dsh` | 已用 `dsh` 0.1.1-rc.2 加载器验证（`.agents/skills/` 软链接与用户目录复制均无警告；未跑完整会话） |
| Codex / `npx skills add` | 目录布局符合官方文档规范，未端到端实测 |

## 怎么用

新开会话直接说明需求（或在 Claude Code 输入 `/defold-minigame`、Codex 输入 `$defold-minigame`）：

- “把这个 Defold 工程导出成微信小游戏，App ID 是……”
- “抖音开发者工具里启动日志停在 1/5，帮我看看。”
- “给游戏加上登录和激励视频。”
- “TikTok 上没有声音，改成用宿主的播放器。”

仍需由你配合的事项：

- **提供 App ID**（TikTok 为 Client Key），助手不会编造。
- **在 Defold 打 HTML5 包或指明 `bob.jar` 路径**；助手不会擅自下载 `bob.jar`、JDK 或开发者工具。
- **在开发者工具或真机上验证**；排错时贴出 `[DefoldMiniGame]` 开头的控制台日志。
- **不要手改输出目录里的文件**；调整游戏或参数后重新导出。

## 不安装也可以

让助手先读取该文件再开始操作：

```text
https://github.com/AnranS/defold_for_minigame/blob/main/skills/defold-minigame/SKILL.md
```

## skill 里有什么

| 文件 | 内容 |
|---|---|
| `SKILL.md` | 规则、6 步导出/SDK 流程、常见故障表、平台对比 |
| `references/quick-start.md` | 由[快速开始](QUICK_START_zh.md)英文版生成 |
| `references/usage.md` | 由[使用指南](USAGE_zh.md)英文版生成 |
| `references/api.md` | 由[Lua SDK 参考](API_zh.md)英文版生成 |

不要手改 `references/`，修改 `docs/` 后运行以下命令重新生成：

```bash
node scripts/generate_skill_references.mjs
```

## 更新和卸载

- **Claude Code**：`claude plugin update defold-minigame@defold-for-minigame` / `claude plugin uninstall defold-minigame@defold-for-minigame`。
- **软链接 / 复制**：clone 新 tag 更新链接（或重新复制）；删除链接或目录即可卸载。
