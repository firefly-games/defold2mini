# 0.4.0 能力复核与统一验收

基线为 `f1942c5:minigame/minigame.lua` 的 54 个模块函数、5 个 Object 方法、专用对象方法与 `example/` 的实际调用。按[最终架构](FRAMEWORK_zh.md)和[ABI 2](BRIDGE_ABI_2_zh.md)映射。接口是否保留取决于对外行为、平台约束和数据所有权。仓库内调用次数不能说明外部使用情况。

| 0.4.0 | 当前入口与约束 |
|---|---|
| init、is_available、platform、info、has_engine_audio、has、update | 惰性探测，runtime.info 返回平台、工具及引擎版本、启动布局、引擎分包、像素比、音频、持久化、配额、能力与超时。package.list 单独分页。异步交给唯一 pump |
| log | diagnostics.log 支持 info、warn、error。调用方仅发送已脱敏的简短诊断。禁止打印凭证、订单、剪贴板和存档内容 |
| call、call_sync、on、off、create 和 Object 的 invoke、on、get、set、destroy | query、command、request、subscribe、stop、专用对象与 destroy。移除任意宿主路径访问。项目自有逻辑通过静态 ext.* 注册 |
| login、check_session | account.login 显式选择模式，account.check_session 单独检查。未登录、宿主错误与回调归属分开显示 |
| storage_get、storage_set、storage_remove、storage_clear | storage.get / set / remove 和白名单 migrate。移除清库。业务 KV 与引擎存档互相隔离 |
| show_toast、hide_toast、show_modal、show_loading、hide_loading | ui 下同名方法。弹窗支持确认和取消按钮文字、颜色，保留 confirm 和 cancel 语义 |
| vibrate_short、vibrate_long、set_clipboard、get_clipboard、set_keep_screen_on | ui 下显式请求，常亮使用 keep_screen_on，手动触发 |
| get_system_info、get_safe_area、get_menu_button_rect、get_launch_options、on_show、on_hide、exit、restart | system.info 补齐可用的品牌、语言、屏幕尺寸和状态栏高度，另有 safe_area、menu_rect、exit、restart。lifecycle.current / changed 保存启动与最近快照 |
| set_share_content、share | share.configure / direct。菜单、复制、主动分享分开检测 |
| create_rewarded_video_ad | ads.rewarded.load / show 由服务持有同一广告位。预加载与展示互斥，预加载不触发展示或结算。展示等待明确关闭。资源随服务收尾，业务 stop 不强制解锁 |
| create_interstitial_ad、create_banner_ad、create_custom_ad、create_splash_ad | sdk.create_interstitial / create_banner / create_custom_ad / create_splash。加载、展示、样式和事件依对象类型与平台能力开放 |
| create_game_club_button、get_game_club_data、create_page_manager、request_payment | sdk.create_club_button、club.data、sdk.create_club_page 和 payment.request。仅检测支付能力，订单另接沙箱与业务服务端 |
| inner_audio | sdk.create_audio，播放、暂停、停止、定位、循环、音量读写与事件。get_volume 验证组件所有权和原生属性可用性 |
| mark_first_playable、load_subpackage、pre_download_subpackage、load_content、unload_content | startup.first_playable、package.load / prefetch、sdk.load_content / unload_content。通过 package.progress 独立订阅下载阶段。package.status 区分下载、激活和等待 |
| 旧 example 的分包读取和音效 | package.text 只接收声明包名与文本键，按导出清单限制 UTF-8 与响应大小，TikTok 禁用。分包激活后可用宿主音频播放素材。没有文件系统对象或任意读写通道 |

## 统一工程

只维护根目录 [game.project](../game.project) 这一套桥接验收工程。[操作与构建](../example/README.md)。普通分包、暂停代理和 ZIP 场景都在 example 内。无 SDK 对照只更换 bootstrap collection。原有三组 smoke 场景和 startup 独立工程已移除。独立岛屿游戏用于实际游戏集成与玩法回归。旧报告中的场景名只对应各自提交。

- 微信开发者工具导入本地 `build/wechat`，点 **Run all**，滚动查看分组结果。紫色为手动操作。先看 GO、GUI 与暂停代理，再核对 KV、SAVE，进入后台后返回，再关闭重开。会话错误可以用于验证投递，不能证明登录成功。
- 完整工具回放使用 [collect --verify-example](RELEASING.md)。未跑完、出现错项、未激活或未释放 ZIP、重复 main 均拒绝通过。上一轮 11 帧样本的降帧根因未确定，保留现场，不将采集结束视为业务完成。另检查可见截图。
- 同一工程配置 `example/plain.settings` 即可进行无 SDK 对照。抖音和 TikTok 使用 `example/packages_portable.json`。包内文字能力在抖音可单独声明，通用配置不含微信专属配置和文本键。
- 仍待测试账号、广告测试位、沙箱订单、真机和设备基线。无事件编号时无法可靠区分宿主投递给新监听的历史关闭事件。按[统一清单](ACCEPTANCE_zh.md)执行，不将模拟测试提升为实机支持。回退必须恢复匹配的 SDK、CLI 与完整游戏资源。

## 2026-12-24 本地验证

Defold 1.14.2 release wasm-web，SHA `6e41e89fcfe6b560631b4387edbe3740c398f73c`。微信工具 2.02.0，基础库 3.18.1，模拟 iPhone 12/13 Pro，WebGL2。探针静音，前后台和触摸为回放。

| 场景 | 证据 |
|---|---|
| 默认引擎分包 | 486 帧，自动 23 项通过，KV 1、SAVE 8。主包 495218 B，总包 1566152 B |
| 同一输入主包启动 | 480 帧，自动 23 项通过，KV 1、SAVE 9。主包 1548832 B，总包 1566003 B |
| 默认目录重开并点 Run all | 474 帧，自动 23 项通过，KV 2、SAVE 10 |
| 同工程无 SDK | 424 帧，触摸计数 13 → 14 |

以上四轮各一次 main，探针无错误或警告。前三轮均通过 collect --verify-example，验证原组件投递、分包读取、ZIP 级别脚本回报与最后释放。56 个按钮中的 33 个手动项目未计入自动通过数。无探针真机工程由离线安装的 npm 包导出，37 个运行文件与默认布局回放包逐字节一致，排除工具项目设置。脱敏记录和截图在本机 build/suite/evidence.zip。抖音和 TikTok 使用同一普通 Bob 构建，仅验证导出及模拟回归。Bob 有临时目录清理警告。
