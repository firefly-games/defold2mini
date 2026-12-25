# Defold 1.14.2 框架复审记录

这是对早期提案的复审摘要。下表记录问题、证据和已采纳的设计取舍。**本记录保留审批时的结论，实施进展见 [M1 验收记录](ARCHITECTURE.md)。** 当前方案以[框架](FRAMEWORK_zh.md)、[协议](BRIDGE_ABI_2_zh.md)和[迁移计划](MIGRATION_zh.md)为准。

## 1. 高优先级复现

前次复审在 `fix/bridge-p0` 的 v0.4.0 加未提交补丁上进行。以下均为隔离宿主模拟，使用[临时测试工程](../test/helpers/workspace.mjs)、真实 loader 模板、替代 glue 和模拟 API。链接指向 v0.4.0 对应代码。复现按迁移阶段转成候选版本的回归测试。

| 风险与定位 | 当时的输入及观察 | 新设计与验收 |
|---|---|---|
| P0 · [索引读取](../runtime/js/idb_store.js) | TikTok 模拟宿主先保存进度。第二次启动仅首次读取 `:index` 抛错，未主动存档时索引已经变化。第三次健康启动仍无法读到进度。另测写入配额不足时仍能进入 running | M1 区分缺失、读错与损坏。失败时原索引及 blob 不变，重启恢复。独立报告读写健康 |
| P0 · [业务清库](../minigame/minigame.lua) | TikTok 默认 storage 及微信、抖音显式 storage，均先跨重启读到原值。通过旧桥调用 clearStorageSync 后再重启均读不到。微信、抖音默认 fs 不在本次复现内 | M3 移除全量清理，隔离业务键，拒绝从扩展绕过。参见 [TikTok 存储接口](https://developers.tiktok.com/docs/en/mini-games-sdk-storage) |
| P0 · [平台选择](https://github.com/firefly-games/defold2mini/blob/v0.4.0/runtime/common/js/platform_runtime.js) | 将微信包放到有兼容别名的 TikTok 模拟环境。错误匹配后已创建画布、请求分包并触发 mkdirSync 风险标记。抖音包也先分配资源才报错。未观察真机崩溃 | M1 强冲突先拒绝。反转[旧测试](https://github.com/firefly-games/defold2mini/blob/v0.4.0/test/platform_runtime.test.mjs)里配置优先的冲突预期 |
| P0 · [广告模拟](../test/sim/host.mjs) | 将抖音两次创建改成返回同一个对象。两个句柄各订阅并展示，底层一次关闭产生两条成功通知。没有实际发奖 | M3 依据[抖音激励视频文档](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/guide/open-ability/ad/incentive-ads)按原生单例互斥，测超时后的迟到关闭 |

## 2. 运行环境事实与决策

- [Defold 1.14 共享 Lua state](https://defold.com/2026/10/12/Defold-1-14-0/)。[1.14.2 消息实现](https://github.com/defold/defold/blob/1.14.2/engine/script/src/script_msg.cpp#L281-L285)按 socket、path、fragment 比较地址。[GUI 消息处理](https://github.com/defold/defold/blob/1.14.2/engine/gamesys/src/gamesys/components/comp_gui.cpp#L3337-L3354)不能依赖禁用阻断投递。采用 self 上的本地实例标记和一次性短票据。
- [html5.run](https://github.com/defold/defold/blob/1.14.2/engine/script/src/script_html5_js.cpp#L91-L120)同步返回字符串。确认重放只覆盖 Lua 接管前的窗口，无法保证业务执行。接受该窗口内的结果未知，保留队列上限与终态名额。[JSON 编码器](https://github.com/defold/defold/blob/1.14.2/engine/script/src/script_json_encode.cpp#L332-L345)的空表选项作用于整个编码过程，因此在服务边界处理列表。
- [dmloader 的存储同步](../test/fixtures/defold-1.14.2/dmloader.template.js#L1442)在重试耗尽后仍可继续启动。[Live Update 绑定](https://github.com/defold/defold/blob/1.14.2/engine/liveupdate/src/script_liveupdate.cpp#L147-L156)提交失败会立即销毁回调。分别处理初始化与落盘、未受理与原生仍在执行。
- 模拟微信 hide 后停止轮询，show 后仍可取到旧 hide。采用 JS 快照和关键节点保存。核对资料为[微信接口类型](https://github.com/wechat-miniprogram/minigame-api-typings/blob/master/types/wx/lib.wx.api.d.ts)、[抖音 onHide](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/javascript-api/foundation/system/lifecycle/tt-on-hide)和 [TikTok 生命周期](https://developers.tiktok.com/docs/en/mini-games-sdk-event)。前次复审未能直连微信官方文档页。
- [抖音登录](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/javascript-api/open-capacity/log-in/tt-login)默认可弹交互，非强制成功可能只有匿名码。[TikTok 分享](https://developers.tiktok.com/docs/en/mini-games-sdk-sharing)部分字段由平台管理，复制链接需要同步提供信息。按动作分别声明能力。
- [抖音分包](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/guide/basic-function/subpackages/introduction)、[压缩 WASM 加载](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/guide/minigame/optimization)与 [TikTok 非 Unity 技术说明](https://developers.tiktok.com/docs/en/mini-games-technical-overview)各有限制。现有包体阈值和音频规避策略沿用项目默认值，不扩大为平台结论。
- 实包扫描中的 1870 个 ref.func 均来自 Element 段的函数索引向量。只有普通函数表的最小模块也会触发[扫描器](../src/engine/wasm_scanner.mjs)的 referenceTypes 标记。兼容性判断要区分原始编码、实际指令与宿主实例化。

## 3. 已删除的设计负担

| 早期提案 | 本次定稿 |
|---|---|
| 多套装配工厂、延迟回指和重叠启动入口 | bootstrap 直接组织启动与清理 |
| 跨端 Schema 生成、模块图打包 | 手写方法表、独立样本、现有静态清单。Lua 专用包装在 Bob 前引入 |
| 确认序号、重放、双端最大载荷预留、按组件合并唤醒 | 有界队列、最小终态空间、单向交付、每项一个短票据 |
| 统一取消和倒计时 | stop 只停止投递。服务负责原生收尾 |
| 两代驱动同时重写、额外内容控制 GO | 优先 1.14.2 session，复用已有常驻脚本 |
| 协议工程先行 | 无 SDK 实包 → GO 与 GUI → 平台特例 → 可选内容 → 正式切换 |

## 4. 前次实包证据的边界

输入为本机 `defold-rebuild/dist/_release_html5/blockypuzzle`，Defold 1.14.2 stable，SHA `6e41e89fcfe6b560631b4387edbe3740c398f73c`。旧导出器在临时目录生成四个工程，均通过静态检查，各命中一次直接 eval 改写。主包估算分别为微信默认 468636、微信 main 2948921、抖音默认 468073、TikTok 默认 468089 字节。

[旧支持矩阵](../support-matrix.json)中，1.14.2 stable 的工具记录为微信基础库 3.18.1，三平台真机记录属于 1.14.1。前次实包检查没有执行真机、广告或支付。这里的数据仅作迁移对照，不能计入 ABI 2 验收。
