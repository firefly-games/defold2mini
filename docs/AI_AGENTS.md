# Hand it to an AI coding agent

[`skills/defold-minigame/`](../skills/defold-minigame/SKILL.md) ships an Agent Skill (Claude Code, DeepSeek Harness `dsh`, Codex, and compatible tools) covering exporter discovery, `game.project` checks, platform differences, Lua SDK setup, and `[DefoldMiniGame]` boot diagnostics.

## Install

### Claude Code

```text
/plugin install defold-minigame --marketplace firefly-games/defold2mini
```

Before Claude Code 2.1.275:

```text
/plugin marketplace add firefly-games/defold2mini
/plugin install defold-minigame@defold2mini
```

Use `claude plugin` instead of `/plugin` in a terminal. The plugin installs the repository (including the exporter) directly.

### dsh, Codex, and other tools

Copy or symlink `skills/defold-minigame` into your tool's skill directory:

| Tool | Project scope | User scope |
|---|---|---|
| DeepSeek Harness (`dsh`) | `<project>/.dsh/skills/` or `<project>/.agents/skills/` | `~/.dsh/skills/` or `~/.agents/skills/` |
| Codex | `<project>/.agents/skills/` | `~/.agents/skills/` |
| Claude Code (without plugin) | `<project>/.claude/skills/` | `~/.claude/skills/` |

Symlink into `~/.agents/skills/` (shared by `dsh` and Codex; `dsh` scans one folder deep):

```bash
git clone --branch v0.4.0 --depth 1 https://github.com/firefly-games/defold2mini.git
(cd defold2mini && npm install)
mkdir -p ~/.agents/skills
ln -s "$PWD/defold2mini/skills/defold-minigame" ~/.agents/skills/defold-minigame
```

Copying `skills/defold-minigame` alone also works — the agent falls back to running the released tag through `npx`.

### Multi-tool installer

```bash
npx skills add firefly-games/defold2mini
```

### Verification status

| Method | Status |
|---|---|
| Claude Code plugin | Tested on Claude Code 2.1.322 (GitHub install, skill discovery, bundled exporter run) |
| `dsh` | Verified with `dsh` 0.1.1-rc.2 skill loader (symlink in `.agents/skills/` and copy in user `skills/`; no full session run) |
| Codex / `npx skills add` | Layout matches documented discovery rules; not run end-to-end |

## Using it

Start a new session and describe the task (or invoke `/defold-minigame` in Claude Code / `$defold-minigame` in Codex):

- "Export this Defold project as a WeChat mini game. The App ID is …"
- "In Douyin DevTools the start-up log stops at 1/5. Have a look."
- "Add login and a rewarded video to the game."
- "There is no sound on TikTok. Play it through the host's player."

Responsibilities kept with you:

- **Provide the App ID** (Client Key on TikTok); the agent will not invent one.
- **Bundle in Defold or point to `bob.jar`**; the agent asks before downloading `bob.jar`, a JDK, or DevTools.
- **Verify in DevTools or on a device**; paste `[DefoldMiniGame]` console lines when diagnosing failures.
- **Do not hand-edit exported files**; change the game or CLI options and re-export.

## Without installing

Point the agent at `SKILL.md` directly:

```text
https://github.com/firefly-games/defold2mini/blob/main/skills/defold-minigame/SKILL.md
```

## What the skill contains

| File | Content |
|---|---|
| `SKILL.md` | Rules, 6-step export/SDK workflow, failure table, platform matrix |
| `references/quick-start.md` | Generated from [QUICK_START.md](QUICK_START.md) |
| `references/usage.md` | Generated from [USAGE.md](USAGE.md) |
| `references/api.md` | Generated from [API.md](API.md) |

Do not edit `references/` by hand; regenerate after changing `docs/` with:

```bash
node scripts/generate_skill_references.mjs
```

## Updating and removing

- **Claude Code**: `claude plugin update defold-minigame@defold2mini` / `claude plugin uninstall defold-minigame@defold2mini`.
- **Symlink / copy**: clone the newer tag and update the symlink (or re-copy); delete the symlink or folder to uninstall.
