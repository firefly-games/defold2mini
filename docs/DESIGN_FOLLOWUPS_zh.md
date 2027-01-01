# 设计缺口与发布待验

来源为[五份初始设计的核查](DESIGN_IMPLEMENTATION_AUDIT_zh.md)。本轮已处理四条已复现故障，下面的事项仍待按原设计核验。初始设计按 `7ed2fe2` 追溯。三平台中当前先跑微信工具。

## 已修复与复测

| 问题 | 回归覆盖 |
|---|---|
| 同 SDK SHA 的 debug 继承 release 验证记录 | 实包导出确认 release 命中、debug 告警并标记未验证。自动回归覆盖改变 WASM 或胶水摘要 |
| 启动失败后网络任务仍能触发回调 | 模拟原生请求在 abort 内同步回调及此后回调，验证取消只执行一次。另测 WebSocket 关闭和迟到事件 |
| Lua pump 退出后 ZIP 暂存残留 | 结束前停止 staging，最后一个订阅取消时释放 JS 读操作。回归覆盖迟到读、重试和原生挂载迟到完成，按所有权校验次数 |
| 申请帧与取消帧使用不同宿主 | 使用同一个全局、画布或定时器来源，回归核对宿主接收者和取消后无回调 |

微信工具使用基础库 3.18.1 回放了默认分包、低负载分包和主包。三组各 23 个自动场景通过，控制台都记录 ZIP 暂存及释放。单独停在第二关的回放收到了关卡就绪消息并留下一帧画面，后续采集未完成。无 SDK、未压缩 WASM 的对照包正常启动，回放触摸时计数从 15 增到 16。

Node 25.2.1、LuaJIT 及原生 Lua 5.1 语法检查下，319 项框架、42 项站点和 657 项 demo 检查通过。独立 npm 消费与三平台 0.4.0 整包回退模拟通过。本地证据在 `build/four-defects/proof`、`build/four-defects-final.log` 和 `build/four-defects-consumer.log`。

## rebuild 收口记录

- 复核分别验证 WASM、JS 胶水不匹配。帧调度回归检查取消和环境关闭后的回调交付。Lua 联测用受控读取区分取消后的迟到读取、已写入但尚未投递的 ZIP，以及已提交的原生挂载。
- TikTok 非 Unity 游戏的 4 MB 分包限制适用于可独立启动、声明 `independent: true` 的包。当前 exporter 只生成入口由主包调用的普通分包，适用总包预算。回归确认超过 4 MiB 的普通分包仍有入口、计入总包。TikTok 工具与真机仍待实测。[TikTok 包体说明](https://developers.tiktok.com/docs/en/mini-games-manage-packages-and-assets#package-size-limits)
- `rebuild` 推送触发 Node 22/24 CI。待核对该分支最终提交的远端结果。

## 仍待收口

微信接口扩展已从官方 minigame-api-typings 3.8.24 逐项梳理 387 个 Wx 声明成员，当前收敛为 184 个原生生成处理器和 28 个监听停止方法；其余逐项记录所有权或类型限制，见[完整覆盖清单](WECHAT_API.md)。所有原生服务使用 wx.*，不再转发到 account.*、ui.*、system.* 或 club.data。存储隔离、分享配置、支付去重、广告结算、SDK 对象与生命周期仅保留独立业务职责，空 registerProject 已移除。生成器、Lua 包装、类型校验和统一 example 接入同一 Node 检查链；JS 紧凑生成并共享类型定义。IAnyObject 不自动透传。新增调用仍待开发者工具与真机验收，不提高现有支持声明。

原生契约收敛后的最终本地检查：Node 22.14.0 / 24.24.0 各通过 362 项主测试、42 项网站测试及 657 项 demo 检查，零跳过，包含原生 Lua 5.1 语法检查与 Lua→实际导出 JS 联测；独立 npm 消费及三平台模拟整包回退通过。证据为 `build/wechat-converge-check-node22.log`、`build/wechat-converge-check-node24.log`、`build/wechat-converge-consumer.log` 和 `build/wechat-converge-rollback.log`。运行时生成 JS 为 49,533 字节，包含从全部官方成员生成的原生绑定名，并去掉可推导的重复 service 字段。四项回归覆盖跨平台拒绝、系统订阅动态结果、Promise/Error 有界投影及字典结果元数据过滤；另覆盖非微信 off 方法不能撤销业务订阅、GO/GUI 投递检查迁移及旧服务入口缺失。统一 example 不再维护旧名称到微信名称的映射表。业务样例见 [WECHAT_BUSINESS_EXAMPLES_zh.md](WECHAT_BUSINESS_EXAMPLES_zh.md)。本轮未运行 Bob 或新一轮工具/真机验收，提交范围限 rebuild，不合主干、不发布。

首批 17 个包装的历史基线为 Node 22/24 严格检查各 351 项主测试、42 项网站测试和 657 项 demo 检查，零跳过；独立 npm 消费与三平台模拟整包回退通过。当前扩展另加紧凑产物、全量声明清单、单一注册、位置参数和能力列表分页回归；本地 Lua 联测通过受控宿主调用首批包装及新增登录/会话入口，不代表所有声明已逐个实测。新增人工接口需先配置 example/api/test_config.lua，未配置跳过。本轮未重跑 Bob 或设备验收。

收敛前的全量声明与紧凑输出基线为：Node 22.14.0 / 24.24.0 严格检查各通过 358 项主测试、42 项网站测试和 657 项 demo 检查，零跳过，包含原生 Lua 5.1 语法检查及 Lua 联测；独立 npm 消费和三平台模拟整包回退通过。日志为 `build/wechat-full-check-node22.log`、`build/wechat-full-check-node24.log`、`build/wechat-full-consumer.log` 和 `build/wechat-full-rollback.log`。该历史基线的运行时生成 JS 为 46,705 字节，同一份共享类型数据展开排版为 74,011 字节，紧凑输出约减少 37%。本轮保持未合主干、未发布，新增原生能力仍待工具及真机验收。

本地补充：已恢复 Windows 项目内 LuaJIT 与原生 Lua 5.1.4，使用 `npm run check:local` 强制执行 Lua 联测及语法检查。已补显式开启的[最小诊断摘要](DIAGNOSTICS_zh.md)，覆盖启动阶段、引擎回调间隔、bridge 队列及排队时间、合并/拒绝和 SDK 对象数量。下表诊断项的首屏可见、Lua 投递时延及完整资源峰值仍待后续实测和扩展；设备、发布和远程 CI 状态不因此提升。

恢复后的基线检查为 334 项主测试、42 项网站测试和 657 项 demo 检查，零跳过。诊断改动后 Node 22.14.0、24.24.0 严格检查各为 339 项主测试、42 项网站测试和 657 项 demo 检查，零跳过；统一 example 的 Lua→实际导出 JS 联测开启诊断并核对对象回落；独立 npm tarball 安装后三平台带诊断导出及三平台 0.4.0 整包模拟回退通过。日志分别保存在本机 `build/local-lua-baseline.log`、`build/diagnostics-check-node22.log`、`build/diagnostics-check-node24.log`、`build/diagnostics-consumer.log` 和 `build/diagnostics-rollback.log`。本轮未重跑 Bob、开发者工具或设备验收。

后续 review 已将严格入口收敛为同一个 Node 脚本的 `--strict` 模式，移除新增的 PowerShell 脚本。检查与 Lua 联测共用解释器版本探测，严格模式还要求原生 5.1 编译器。队列峰值改在 cleanup 前采样，覆盖同步 cleanup 重入消费的情况；独立 npm 消费恢复三平台诊断关闭与开启两条路径。Node 22/24 各通过 341 项主测试、42 项网站测试和 657 项 demo 检查，零跳过。见 `build/review-check-node22.log`、`build/review-check-node24.log` 和 `build/review-consumer.log`。工具缓存保留复用，未引入新的 npm 工具链依赖。

| 优先级 | 待收口项 | 通过条件 |
|---|---|---|
| 发布门禁 | 微信真机 CPU、内存、首屏和首次可玩 | 性能调整先留档。后续在低端 Android 及 iOS 上分冷下载、暖重开记录 P50/P90、失败率、进程内存峰值和退场回落。按[性能验收方案](WECHAT_PERFORMANCE_zh.md)保持画质基线并逐变量复跑 |
| 发布门禁 | 微信 46 项人工场景及真机权限、账号、分享、广告、支付、音频、弱网和恢复 | 从统一 example 的人工场景入口开始验收。有测试账号、广告位和订单沙箱后逐个跑实际宿主路径。支付查单和去重由业务服务端验收。重点看广告迟到关闭、只回调不返回 Promise 的预加载、播放中断和切后台恢复。用真实系统挂起核对停帧、输入收尾、存档和音频恢复 |
| 发布门禁 | 冻结版本、配套库和完整回退 | 用同一冻结提交重建 npm、库 ZIP、微信整包和证据。验证版本安装地址及旧写→新读写→旧读，连同用户文件和业务 KV 回退方案。主线发布等待确认 |
| 高 | 性能与生命周期诊断 | 补首屏可见、错误码、只读调试摘要，以及每帧 poll 次数/字节、排队时间、终态占用、合并/拒绝和资源峰值。真机长期运行和退场确认回基线，日志排除凭证与宿主原始敏感参数 |
| 高 | 平台支持证据 | 支持记录关联发行提交、引擎精确摘要和设备结果。抖音工具和 TikTok ttmg 测试项目具备后补跑，无设备记录时保持待验 |
| 中 | Lua 和 ABI 极限场景 | 用真正 Defold JSON 实测混合空表、超限、慢回调、代理和停等组合。低端机重新校准现行配额，明确平台不带广告展示编号时的退化语义。验证原生挂载回调丢失、卸载失败及设备进程重启后的保守清理 |
| 中 | 代码规范与交付证据 | 核对 Lua 模块常量和带单位命名、多语句、显式浏览器依赖、原型和宿主能力检查。标记只能静态验证的部分，补远程 CI 22/24 当前提交证据。校对发布文档、调试摘要及白名单扩展约束 |
