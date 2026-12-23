# M5 正式入口切换

从 M4 复核提交 `8ad6d23` 切出 `feat/bridge-v2-m5`。候选工具和库版本暂定 0.5.0，ABI 2，启动配置 2，输出清单 1。未打标签、未发布。[统一验收清单](ACCEPTANCE_zh.md)仍有工具、真机、业务和性能项。

## 工程边界

正式 export 和 build 共用唯一运行时清单。平台入口静态导入配置、引擎和启动模块。旧脚本、旧全局入口和候选导出脚本退出。inspect 检查引擎组合、SDK SHA 和 WASM，未知 SHA 不能继承工具记录。业务扩展仅静态注册。无 SDK 的游戏保留启动、输入和存档。

M4 复核补了两条回归。复用前确认挂载仍存在，原生卸载成功后再查询，仍可查时保护 ZIP。旧阶段文档中的候选命令仅为当时记录。

## 本地复现

- Node 25.2.1、LuaJIT、Lua 5.1.4、JDK 25、Defold 1.14.2 release wasm-web。设置 REQUIRE_LUA=1 和 LUAC51 后运行 npm run check。
- `node scripts/verify_engine.mjs --version 1.14.2 --sha1 6e41e89fcfe6b560631b4387edbe3740c398f73c`。官方胶水、WASM 和三个导出目标通过检查。结构检查不覆盖设备。
- `npm run verify:consumer` 安装本地 npm 包，在独立目录执行 CLI。Defold 消费侧另用 `git archive --format=zip --prefix=defold2mini/ --output=library.zip HEAD game.project minigame`，通过本地 HTTP 提供 ZIP。空工程仅复制 game.project、example 和 input，添加 dependencies#0 后用 Bob resolve build bundle。不要再复制 minigame 目录。
- 在新目录解出 `git archive f1942c5a48f1ec5e796c84c72d077ff3eb107bcc`，运行 `node scripts/verify_rollback.mjs <目录>`。三平台模拟宿主使用同一用户目录和存储，0.4.0 写、新版读写、旧整包再读，保留用户文件。使用真实 loader、替代胶水与模拟存档，真机回退仍待执行。

## 微信开发者工具

本地 2026-12-24，微信开发者工具 EXE 2.02.0，基础库 3.18.1。用安装后的 CLI 导出，在隔离输出注入开发探针，采集后移除。证据目录 `build/session/evidence/` 不提交。

| 工程 | 结果 |
|---|---|
| m5sdk | 独立库示例从默认分包切换 main，KV 和 sys.save 计数从 1 到 2。GO 与 GUI 均收到 checkSession 返回的 HOST_ERROR。投递成功，账号状态未验证。两轮之间仅调整结果文案 |
| m5none | 未接 SDK 的 SessionSmoke 默认布局运行，探针记录 517 帧、0 错误 |
| m5zip | 以 content_smoke 覆盖 startup 交互脚本后重新打包。真实 1664 B ZIP，画面依次显示 BASE READY、LEVEL 2 / ZIP OK、RELEASE OK。主包 473776 B，启动 1501430 B，总计 1503155 B，归档 46119 B，WASM 3143389 → 981474 B |
| m5tap | 原始 demo/startup，微信 main，探针回放三次触摸后进入第二关。515 帧，0 错误 |
| m5island | 岛屿演示用本地库 ZIP 解析依赖并通过 Bob 构建，微信引擎分包首次渲染，405 帧，0 错误。探针静音 |
| m5preset | 仅探针运行期间覆盖 ABI 2 KV 的读取，以 island.demo=build 启动，显示已搭建的岛屿。376 帧，0 错误。模拟回归另验证新旧键均未被覆盖或删除 |

探针只用于开发验证。以上结果不能证明真实登录、声音播放、真机性能或抖音及 TikTok 工具兼容。

## 初版复核记录

以下摘要属于初版。后续修复及冻结提交的验收数据见[统一验收记录](ACCEPTANCE_REPORT_zh.md)。

- 最终严格检查通过。272 项 Node、42 项网站和 657 项岛屿示例检查，无跳过。移除仅针对 ABI 1 的用例，模块闭包按三平台默认布局和微信 main 运行。另有独立 npm 消费测试及三平台模拟整包往返全部通过。远端 CI 未运行。
- 从最终本地 tarball 再安装导出，剔除开发工具可改写的项目配置和导出所有权清单，逐文件比较已移除探针的微信工程。m5sdk 主包 31、m5none 31、m5zip 33、m5tap 32、m5island 31，合计 158 份文件逐字节一致。
- 本地样本 SHA-256。库 ZIP 为 `5617a063b264507cf5ea0bc312d582792dc9325bd3d2618dbd54e68b45345de7`，npm 包为 `fc9f79aed1c8bbfb9f9c0525d102586f08fd04a58a323f8ae943361e30e7db29`。Bob 报临时目录清理警告，构建与打包成功。
- 桌面单轮 `node --expose-gc scripts/measure_transport.mjs`，空闲 poll 0 次，突发批次 P95 为 0.1118 ms，停止消费时队列 64 条。设备端基线另测。
