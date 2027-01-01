# 单人维护的分支与版本管理

只长期维护 `main`。用户安装已发布的 `vX.Y.Z` 标签。开发中的版本号表示目标版本，实际可用版本以 [GitHub Releases](https://github.com/firefly-games/defold2mini/releases) 及对应的 npm 包为准。微信轮询与 Native 共用一个版本，通过编辑器选择。

## 一次改动怎么走

| 情况 | 工作方式 | 完成条件 |
|---|---|---|
| 文档、小范围且容易撤销的修复 | 从最新 `main` 开始，可直接提交 | 检查差异，执行相关测试，推送后核对 CI |
| 功能、ABI、存档、构建或发布流程 | 从 `main` 开一个短分支，例如 `fix/save-recovery`，提交 PR | 自查差异和测试结果，按影响补测，CI 通过后自行合并。无需第二人审批 |
| 临时探索 | 使用 `experiment/<主题>` | 有效结论转入实现或文档，结束后清理。未合并的独有提交先保留 |

同一时间优先完成一个改动。无需常驻 `develop`、发行分支或额外 worktree。小型 PR 可以 squash，已有多步验证或合并历史的分支保留提交。清理前确认远端主干已包含成果。squash 后核对 PR 的合并记录和最终差异，不凭分支名强删。

## 从 0.4 到 0.5 的过渡

- `main` 的 `v0.4.0` 是旧版回退点。保留 `fix/0.4.0-runtime` 的独有修复，暂停日常开发。只有实际用户需要 0.4.x 补丁时才恢复维护。在当前主线复现、修复并补测试，按需向旧版移植。两代协议和目录不同，避免整条旧分支并回主干。当前发布流程仅支持主干。
- `rebuild` 临时承载 0.5.0。先推送并核对同一提交的 CI，再清理已完全合入的本地 `hardening/rebuild-runtime-sdk`。合入前检查编辑器双模式切换、Android 和 iOS 真机的会话与前后台，记录分包首次启动结果。模拟器回放和真机分开记录。
- 通过验收后用保留历史的 PR 合并。如果 `main` 仍是祖先且允许直接推送，可用快进合并。确认远端主干和 CI 后再移除 `rebuild` 及其 CI 推送触发项。合并会触发主干检查，启用了 Pages 且命中路径时还会部署网站。发布需单独创建并推送版本标签。

## 版本与发布

1. 只在准备下一版时改一次目标版本。1.0 前兼容修复升补丁位，新功能或不兼容变更升次版本，并为不兼容变更提供迁移说明。ABI、引擎版本和数据格式单独管理。
2. 在仓库根目录运行 `npm ci`，再用 `npm run version:check` 检查一致性。用 `npm run version:preview -- X.Y.Z` 预览，确认后执行 `npm run version:set -- X.Y.Z`。命令只改文件，不提交、不打标签、不推送。核对候选说明、支持矩阵和变更记录，历史验收报告保持原样。
3. 按[发布流程](RELEASING.md)验证最终提交。工具、Lua 库、两个微信模式的导出包和验收证据须对应同一提交。合入后如果提交或产物发生变化，重新核对。按[验收清单](ACCEPTANCE_zh.md)记录未覆盖的项目。
4. 在干净检出执行 `git fetch origin main --tags` 和 `npm run release:check`。此命令检查本地已获取的引用。核对输出的 SHA 和 CI 后，才在该提交创建并单独推送带注释的 `vX.Y.Z`。再次核实 GitHub Release 和 npm 实际状态。
5. 发布后发现问题，先用上一版的完整工具、Lua 库和运行时回退。主干使用 `git revert` 或修复提交。已发布的标签保持不变，修复后发新版本。

分支策略参考 [GitHub Flow](https://docs.github.com/en/get-started/using-github/github-flow) 和 [按需建立维护分支](https://trunkbaseddevelopment.com/branch-for-release/)。版本号遵循 [SemVer](https://semver.org/)，上面的 0.x 升位约定由本项目选定。
