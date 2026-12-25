# 0.4.0 能力复核与统一验收

基线为 `f1942c5:minigame/minigame.lua` 的 54 个模块函数、5 个 Object 方法、专用对象方法与 `example/` 的实际调用。按[最终架构](FRAMEWORK_zh.md)和[ABI 2](BRIDGE_ABI_2_zh.md)映射。接口是否保留取决于对外行为、平台约束和数据所有权。仓库内调用次数不能说明外部使用情况。

| 0.4.0 | 当前入口与约束 |
|---|---|
| init、is_available、platform、info、has_engine_audio、has、update | 惰性探测，runtime.info 返回平台、工具及引擎版本、启动布局、引擎分包、像素比、音频、持久化、配额、能力与超时。package.list 单独分页。异步交给唯一 pump |
| log | diagnostics.log 支持 info、warn、error。调用方仅发送已脱敏的简短诊断。禁止打印凭证、订单、剪贴板和存档内容 |
| call、call_sync、on、off、create 和 Object 的 invoke、on、get、set、destroy | query、command、request、subscribe、stop、专用对象与 destroy。移除任意宿主路径访问。不保留空的项目扩展注册器；project.js 只提供旧存储键迁移配置 |
| login、check_session | 微信使用生成的 wx.login / wx.checkSession，分别返回 {code} / 空对象；抖音及 TikTok 保留各自 account.* 契约。未登录、宿主错误与回调归属分开显示 |
| storage_get、storage_set、storage_remove、storage_clear | storage.get / set / remove 和白名单 migrate。移除清库。业务 KV 与引擎存档互相隔离 |
| show_toast、hide_toast、show_modal、show_loading、hide_loading | 微信使用 wx.showToast / hideToast / showModal / showLoading / hideLoading；其它平台使用 ui 下同名方法。弹窗支持确认和取消按钮文字、颜色，保留 confirm 和 cancel 语义 |
| vibrate_short、vibrate_long、set_clipboard、get_clipboard、set_keep_screen_on | 微信使用生成的 wx.vibrateShort / vibrateLong / setClipboardData / getClipboardData / setKeepScreenOn，其它平台使用 ui；常亮使用 keep_screen_on，手动触发 |
| get_system_info、get_safe_area、get_menu_button_rect、get_launch_options、on_show、on_hide、exit、restart | 微信使用生成的 wx.getSystemInfoSync / getWindowInfo / getMenuButtonBoundingClientRect / exitMiniProgram / restartMiniProgram；其它平台的 system.info 补齐可用的品牌、语言、屏幕尺寸和状态栏高度，另有 safe_area、menu_rect、exit、restart。lifecycle.current / changed 保存启动与最近快照 |
| set_share_content、share | share.configure / direct。菜单、复制、主动分享分开检测 |
| create_rewarded_video_ad | ads.rewarded.load / show 由服务持有同一广告位。预加载与展示互斥，预加载不触发展示或结算。展示等待明确关闭。资源随服务收尾，业务 stop 不强制解锁 |
| create_interstitial_ad、create_banner_ad、create_custom_ad、create_splash_ad | sdk.create_interstitial / create_banner / create_custom_ad / create_splash。加载、展示、样式和事件依对象类型与平台能力开放 |
| create_game_club_button、get_game_club_data、create_page_manager、request_payment | sdk.create_club_button、wx.getGameClubData、sdk.create_club_page 和 payment.request。示例验证空订单被拒，正向订单另接沙箱与业务服务端 |
| inner_audio | sdk.create_audio，播放、暂停、停止、定位、循环、音量读写与事件。get_volume 验证组件所有权和原生属性可用性 |
| mark_first_playable、load_subpackage、pre_download_subpackage、load_content、unload_content | startup.first_playable、package.load / prefetch、sdk.load_content / unload_content。通过 package.progress 独立订阅下载阶段。package.status 区分下载、激活和等待 |
| 旧 example 的分包读取和音效 | package.text 只接收声明包名与文本键，按导出清单限制 UTF-8 与响应大小，TikTok 禁用。分包激活后可用宿主音频播放素材。没有文件系统对象或任意读写通道 |

## 统一工程

只维护根目录 [game.project](../game.project) 这一套桥接验收工程。[操作与构建](../example/README.md)。普通分包、暂停代理和 ZIP 场景都在 example 内。无 SDK 对照只更换 bootstrap collection。原有三组 smoke 场景和 startup 独立工程已移除。独立岛屿游戏用于实际游戏集成与玩法回归。旧报告中的场景名只对应各自提交。

- 微信开发者工具导入本地 `build/wechat`，点 **Run all**，滚动查看分组结果。紫色为手动操作。先看 GO、GUI 与暂停代理，再核对 KV、SAVE，进入后台后返回，再关闭重开。会话错误可以用于验证投递，不能证明登录成功。
- 完整工具回放使用 [collect --verify-example](RELEASING.md)。未跑完、出现错项、未激活或未释放 ZIP、重复 main 均拒绝通过。上一轮 11 帧样本的降帧根因未确定，保留现场，不将采集结束视为业务完成。另检查可见截图。
- 同一工程配置 `example/plain.settings` 即可进行无 SDK 对照。抖音和 TikTok 使用 `example/packages_portable.json`。包内文字能力在抖音可单独声明，通用配置不含微信专属配置和文本键。
- 仍待测试账号、广告测试位、沙箱订单、真机和设备基线。无事件编号时无法可靠区分宿主投递给新监听的历史关闭事件。按[统一清单](ACCEPTANCE_zh.md)执行，不将模拟测试提升为实机支持。回退必须恢复匹配的 SDK、CLI 与完整游戏资源。

## 框架重构验证（基于 b737167）

复核 v0.4.0 至当前实施版的类、依赖及行为。导出器固定执行顺序，保留事务发布和清单保护。引擎与浏览器适配器按职责拆分，SDK 仍由同一 VM、pump 与组件持有回调和资源。无新增 ABI 或存档格式变更。

- npm run check 在 Lua 5.1 语法检查与 LuaJIT 打开时通过 312 项主测试、42 项站点测试、657 个岛屿检查。独立 npm 消费和三平台 0.4.0 整包模拟回退通过。
- 同一 Defold 1.14.2 release 构建导出微信两种布局，基础库 3.18.1，各 875 帧，23 项自动检查全部通过。check_session 两端均返回 HOST_ERROR，只验证投递。两包解压后 WASM、4 个基础归档和 5 个 ZIP 条目与 Bob 一致。离线安装 CLI 导出的 build/wechat 有 37 个运行文件与分包回放包逐字节一致，排除工具设置。
- 同一根工程使用 plain.settings 无 SDK 对照，触摸 14 → 15，重开仍为 15。两轮分别 524 和 522 帧。四次工具回放均无探针错误或警告。本机证据 build/framework/evidence.zip。Bob 有 JDK 原生访问和临时目录清理警告。
- 工具回放静音。网络重入、原型隔离、缺少原子改名的旧档保护另有模拟回归。未验证真机、真实账号、广告支付、抖音及 TikTok 工具。

## 统一工程复核（基于 148cb5b）

按 0.4.0 可观察行为复核。保留 ABI 2 的单 VM、显式服务和组件所有权。普通分包进度在队列满时保留订阅，不挤占终态。激励预加载超时后等待底层 Promise 结束，若永久无响应则保持 BUSY。引擎 Web Audio 在启动异常时释放，独立于 SDK 的宿主音频资源。

| 范围 | 证据和边界 |
|---|---|
| 公开入口 | [入口检查](../test/abi2_integration.test.mjs)按 SDK 提取器核对模块函数及分包服务引用。根工程 69 项，自动 23、手动 46。手动项包含真实账号、系统 UI、输入、声音、分享、广告和退出，禁止存储开关自动执行 |
| 对象与业务 | [Lua 场景](../test/lua/scenario_example.lua)执行实际 example 用例并经过 SDK、pump 和导出的 JS。模拟微信宿主提供测试广告、openlink、旧 KV 和同步事件。无内容包时 runtime.info 动态公布的 94 个操作均有调用，覆盖 25 个公开对象方法及 11 类事件。检查错误事件上报、切换对象和释放。注册成功不代表平台会投递 |
| 微信工具 | 1.14.2 release，基础库 3.18.1。引擎分包 855 帧、主包 884 帧，各 23 项通过，0 跳过、0 探针错误和警告。两侧 check_session 均为 HOST_ERROR，验证 GO 和 GUI 投递。此前一次 14 帧采集缺 ZIP 阶段，已拒绝，原因未定。工具回放静音。另一次 825 帧定向回放可见 LEVEL 2 / ZIP OK，触摸卸载后为 RELEASE OK，滚动至音频、广告、游戏圈及退出区。截图与脱敏记录在本机 build/coverage/evidence.zip |
| 构建与回退 | 两种布局解压后 WASM 3143389 B、四个 Base 合计 74907 B、ZIP 5 条目与 Bob 一致。离线安装 CLI 生成的 build/wechat 与默认回放包 37 个运行文件逐字节相同，排除工具设置。三目标整包回退仅模拟验证。Bob 提示临时目录清理失败 |
| 未验 | 真机性能、听感、系统授权、登录成功、分享结果、真实广告和游戏圈。支付只验证无效入参拦截，正向订单需独立沙箱和服务端。抖音与 TikTok 本轮无工具和设备证据。项目自有逻辑由接入方验证 |

## 148cb5b 历史验证（2026-12-24）

Defold 1.14.2 release wasm-web，SHA `6e41e89fcfe6b560631b4387edbe3740c398f73c`。微信工具 2.02.0，基础库 3.18.1，模拟 iPhone 12/13 Pro，WebGL2。探针静音，前后台和触摸为回放。

| 场景 | 证据 |
|---|---|
| 默认引擎分包 | 486 帧，自动 23 项通过，KV 1、SAVE 8。主包 495218 B，总包 1566152 B |
| 同一输入主包启动 | 480 帧，自动 23 项通过，KV 1、SAVE 9。主包 1548832 B，总包 1566003 B |
| 默认目录重开并点 Run all | 474 帧，自动 23 项通过，KV 2、SAVE 10 |
| 同工程无 SDK | 424 帧，触摸计数 13 → 14 |

以上四轮各一次 main，探针无错误或警告。前三轮均通过 collect --verify-example，验证原组件投递、分包读取、ZIP 级别脚本回报与最后释放。56 个按钮中的 33 个手动项目未计入自动通过数。无探针真机工程由离线安装的 npm 包导出，37 个运行文件与默认布局回放包逐字节一致，排除工具项目设置。脱敏记录和截图在本机 build/suite/evidence.zip。抖音和 TikTok 使用同一普通 Bob 构建，仅验证导出及模拟回归。Bob 有临时目录清理警告。
