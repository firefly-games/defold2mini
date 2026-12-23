# M1 · 无 SDK 的 Defold 1.14.2 实包

> 阶段历史记录。M5 已移除独立候选入口。当前使用 `node bin/defold-minigame.mjs export --bundle <目录> --platform wechat --appid <应用标识> --output <目录>`，见 [M5](M5_zh.md) 和[统一验收](ACCEPTANCE_zh.md)。

2026-12-23，实施分支 `feat/bridge-v2-m1` 从批准提交 `7ed2fe2` 创建。按本轮约定，工具验收先覆盖微信。抖音和 TikTok Native 只完成导出与模拟，三平台均未验证真机。未更改支持矩阵、公开 CLI 默认入口或 SDK。此版本不能接入 ABI 2 业务调用。

复核提交 `4e668fe` 补齐启动元数据和损坏存档校验。微信开发者工具无 SDK 场景复跑 491 帧，探针记录零错误、零警告。后续 SDK 接入见 [M2](M2_zh.md)。

## 实施与复现

- `scripts/export_session.mjs`使用现有分析、静态文件清单、包体校验和事务发布。仅候选包选择 session 入口和配置 schema 2。当前运行时拒绝脚本执行。没有旧桥、轮询、登录和业务服务。
- [平台预检](../runtime/session/host.js)完成后才创建环境。启动任务只创建一次。[分包](../runtime/session/packages.js)与[引擎](../runtime/session/engine.js)分别处理超时和迟到。官方胶水和 dmloader 共享作用域，显式导出入口。
- [存档](../runtime/common/js/idb_store.js)保留 v0.4.0 键和目录。索引短暂读错重试一次，持续失败或格式不明时隔离。文件索引替换失败不再原地覆盖，缺少 renameSync 时报告写入失败。应用日志和返回的只读健康快照用于诊断。导出文件缺失时由包读取失败中止。
- 使用 [SessionSmoke](../test/fixtures/session_smoke/game.project) 独立场景，点击标签时执行 sys.save，启动时 sys.load。将整个场景复制到独立构建目录，避免污染源文件。以下命令默认在仓库根目录执行，Bob 使用 JDK 25，输出目录使用绝对路径。

```bash
java -Djava.awt.headless=true -cp "$BOB" com.dynamo.bob.Bob --root "$PROJECT" --platform wasm-web --architectures wasm-web --variant release --bundle-output "$HTML" resolve build bundle
node scripts/export_session.mjs --bundle-dir "$HTML/SessionSmoke" --platform wechat --app-id "$APP_ID" --lib-version 3.18.1 --output-dir "$OUT"
node scripts/devtools_probe.mjs inject --project "$OUT" --label m1subproof --capture 1200 --lifecycle --touch start:0.5,0.5@4400 --touch end:0.5,0.5@4800 --capture 7200 --capture-size 1080 --finish 9000
```

在开发者工具打开测试工程，等待 finished。按[探针流程](RELEASING.md)收集数据、关闭并移除探针。第二次用另一个输出目录、同一测试应用、`--boot-layout main` 和标签 `m1mainproof`。不要上传带探针的测试工程。回退时重新使用 v0.4.0 导出器及其匹配的游戏整包。

## 验收记录

官方 Defold Editor 内置 Bob 和 stable 引擎 SHA 为 `6e41e89fcfe6b560631b4387edbe3740c398f73c`，单线程 release，Brotli 默认参数。输入目录按相对 POSIX 路径排序，每项依次写入路径 UTF-8 和文件原始字节，SHA-256 为 `d85f9de33bf46ad471b91d80d885865424ef8b1fa5bfea2363f9450304a177fa`。Bob 构建成功，退出时提示清理临时目录失败。

| 平台和布局 | 主包 / 总包估算字节 | 导出与模拟 | 平台工具 |
|---|---|---|---|
| 微信 engine-subpackage | 429073 / 1446777 | 通过 | 计数 6 → 7 |
| 微信 main | 1446626 / 1446626 | 通过 | 新游戏实例恢复 7 → 8 |
| 抖音 engine-subpackage | 428536 / 1446240 | 通过 | 待验证 |
| TikTok Native engine-subpackage | 428562 / 1446266 | 通过 | 待验证 |

微信开发者工具 2.02.2609250，基础库 3.18.1，iPhone 12/13 Pro 模拟器，WebGL2，390 × 844。两轮均捕获两张实际画面，各有一组 hide、show 回放和一次触摸，零错误、零警告。分包轮与主包轮分别运行 260 和 280 帧。不同工程重新启动游戏后计数衔接。事件由探针调用注册回调，未测系统真实挂起、进程回收和设备性能。模拟器日志和原始图片保留在本地 `build/session/evidence/{subproof,mainproof}`。无探针工程位于 `build/session/clean/`。

四份同源实包均检查 JS 解析、WASM 解压与归档分片逐字节一致性。模拟另用真实 loader 模板、替代 glue 和可控宿主。覆盖同帧触摸、焦点、错宿主零分配、加载器缺失、原始字节回退、重复启动、分包及 WASM 迟到、旧档读取、异常隔离和配额失败。旧档样本[session_save_v040.json](../test/fixtures/session_save_v040.json)由 v0.4.0 storage 后端写入模拟 `/data/save.txt`，只含测试值 old。

本地 Node 25.2.1，LuaJIT 和原生 luac 5.1.4。设置 `REQUIRE_LUA=1` 和 `LUAC51` 后执行 `npm run check`，302 项 Node、42 项网站、657 项 demo 检查通过，无跳过。`node scripts/verify_engine.mjs --version 1.14.2 --sha1 6e41e89fcfe6b560631b4387edbe3740c398f73c` 验证官方引擎，WASM 函数体共 4978 个，全部解码成功。候选实包的扫描将一个普通函数表、Element 段 3336 个引用操作及函数体 0 个引用操作分开记录。

## 迁移能力清单

按 `scripts/lib/lua_api.mjs` 的 readLuaApi 提取 54 个公开函数和 5 个 Object 方法，对照 `example/apitest.script` 和 GUI 脚本。下表记录后续去向，不代表 M1 已实现服务。

| 旧能力 | 迁移决定 |
|---|---|
| init、is_available、platform、info、has_engine_audio、has、update、log | M2 惰性探测和 runtime.info，去掉手动 init/update。诊断保留脱敏日志 |
| call、call_sync、on、off、create，Object 的 invoke、on、get、set、destroy | 移除反射。M2 具名调用、订阅和 stop，M3 专用资源包装与静态扩展 |
| login、check_session | M2 检查会话，M3 显式交互或静默登录 |
| storage_get、storage_set、storage_remove、storage_clear | M3 独立业务键，移除全量清库 |
| show_toast、hide_toast、show_modal、show_loading、hide_loading、vibrate_short、vibrate_long、set_clipboard、get_clipboard、set_keep_screen_on | M3 按平台和调用条件保留具名操作 |
| get_system_info、get_safe_area、get_menu_button_rect、get_launch_options、on_show、on_hide、exit、restart | M2 生命周期快照及事件，M3 其余系统能力按平台开放 |
| set_share_content、share | M3 同步配置与直接分享分开 |
| create_rewarded_video_ad、create_interstitial_ad、create_banner_ad、create_custom_ad、create_splash_ad | M3 激励改为服务持有单例。其他广告按类型保留加载、显示、隐藏、样式、事件与销毁 |
| create_game_club_button、get_game_club_data、create_page_manager、request_payment、inner_audio | M3 按能力保留。按钮和页面生命周期、音频播放控制及订阅归调用实例，支付结果另查单 |
| mark_first_playable、load_subpackage、pre_download_subpackage、load_content、unload_content | M2 可玩标记，M4 按包名预取、加载、挂载与卸载 |
