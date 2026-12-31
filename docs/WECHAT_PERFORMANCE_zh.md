# 微信小游戏的 CPU 与内存验收

当前只记录性能数据和后续验证项。用户反馈有效 DPR 为 1 时画面太糊。后续以当前画质为基线，单独验证每个性能选项。

微信官方将启动、运行性能和内存分开测量。建议开发版或体验版用 Audits 录制启动及实际玩法，再用设备数据对比。官方文档原站在本次工具中无法打开，内容从对应镜像核查。[微信性能诊断工具](https://developers.weixin.qq.com/minigame/dev/guide/performance/perf-audit/perf-audit-tool.html) · [诊断工具镜像](https://api.catndroid.cn/developers.weixin.qq.com/minigame/dev/guide/performance/perf-audit/perf-audit-tool.html) · [性能评测标准镜像](https://api.catndroid.cn/developers.weixin.qq.com/minigame/dev/guide/performance/perf-mesure.html)

## 同一 Bob 产物的测试配置

使用 Defold 1.14.2 官方 release wasm-web。复用同一份 Bob 产物、微信基础库、测试 AppID 和场景路线。以下是上一轮的构建记录。低负载包同时改了多个参数，后续比较时逐项切换，每档使用独立输出目录。

```sh
node bin/defold-minigame.mjs export --bundle <html5-bundle> --platform wechat --appid <test-app-id> --boot-layout engine-subpackage --brotli-quality 11 --output build/wechat-base --json
node bin/defold-minigame.mjs export --bundle <html5-bundle> --platform wechat --appid <test-app-id> --boot-layout engine-subpackage --brotli-quality 11 --heap-size 64 --pixel-ratio 1 --output build/wechat-lean --json
```

如果项目有正式包配置，使用同一个 `--package-config <path>`。帧率按下文单独对照。

| 选项 | 后续验证 | 判断依据 |
|---|---|---|
| Bob `--variant release` | 发布包用 Bob release | 导出器以版本、SDK SHA、WASM 和 JS glue 的精确摘要匹配已验 release。构建变体未知或不同可作兼容试验，报告会提示未验证 |
| `--pixel-ratio 1` | 用户反馈画面太糊，作为测试反例留档 | 同一个逻辑视口由 2× 降到 1×，主画布像素数减少 75%。该比例描述主画布，设备 CPU 和内存另测 |
| `--max-pixel-ratio` | 保留当前画质。需要折中时，单独比较 1.5 和当前档 | `display.high_dpi` 开启且使用 `--pixel-ratio auto` 时，上限生效。显式数值的 `--pixel-ratio` 优先。用 `window.get_display_scale()` 核对生效值，再比较小字号、细线、球边缘和触摸坐标 |
| `--heap-size 64` | 本仓示例的候选起点。正式玩法以最重场景测值定 | 64 MiB 相比示例设置的 128 MiB 减少 64 MiB 初始线性内存请求，进程峰值还受堆增长、JS、原生资源、GPU、音频和加载影响。按模块导入内存范围检查参数属于待评估的 CLI 增强 |
| `--boot-layout engine-subpackage` | 保持默认，另测冷下载与热启动 | 引擎分包能压低主包。两布局使用相同 WASM 和归档，主包位置本身不能证明运行内存更低 |
| Brotli 质量 11 | 生产先保留，迭代构建可降低质量 | 质量主要影响设备收到的字节和本机压缩耗时。比较压缩大小和冷启动记录，解压后的线性内存预算单独测 |
| ZIP 和预下载 | 把非首屏内容按需加载，退出场景后释放；大包先关闭 `after-first-playable` 做对照 | 同时加载的 Base、ZIP 暂存和场景资源都可能抬高峰值。已下载与已挂载分开记，只在多次测量确认收益后开启预下载 |
| 音频与后台 | 保留游戏所需引擎音频。用 `--engine-audio off` 定位开销，确认游戏完全不使用引擎音频后才考虑发布 | 在同一台手机断续播放、切后台、恢复和切关。校验后台停止的工作、原生音频是否恢复和多次进退后的内存回落 |

## 本轮可复现的测量

- 在微信工具同一个逻辑视口下，默认分包使用 780×1688 的绘图缓冲区，低负载分包为 390×844。低负载包同时请求 64 MiB 初始 WASM 堆，默认包请求 128 MiB。它们是构建配置和工具观察值。
- 在同一个 Bob 产物上，Brotli 11 相比 4 将 WASM 从 1,269,860 B 降到 981,474 B，少 288,386 B，约 22.7%。本机打包单次约 9.7 秒和 1.0 秒。两档原始 WASM 均为 3,143,389 B。
- 空轮询试验将 10,000 次带订阅的空轮询中 Lua JSON 编码和解码各从 10,000 次降为 0，轮询次数一致。该实现留作性能试验，rebuild 使用原有传输路径。
- 工具中的组合包同时使用 64 MiB、DPR 1 和 30 Hz 配置，留作上一轮的冒烟样本。探针统计帧请求，实际更新频率、CPU 和进程内存留待设备测量。

## Bridge 轮询间隔对照

用 Defold 1.14.2 Release、微信开发者工具 2.02.2609250、基础库 3.18.1 和统一 example 的 main 布局。两版使用相同的 1,537 字节内容 ZIP。每版运行三次，模拟器帧间隔中位数为 20–21 ms。临时探针回放 hide 和 show，并记录宿主入队到 Lua 回调、开始加载 ZIP 到第二关就绪的耗时。

| 指标 | 每帧轮询（`2f7d418`） | 累计 100 ms 轮询（浮点边界修正前） |
|---|---:|---:|
| 只有常驻订阅时每秒 poll 次数（三轮中位数） | 49.61 | 8.87 |
| 普通异步回调 P50 / P95（后两轮各版 24 个样本） | 17 / 19 ms | 61 / 117 ms |
| ZIP 暂存结果入队到 Lua 消费（3 次） | 11 / 12 / 95 ms | 67 / 206 / 51 ms |
| ZIP 切关到第二关就绪（3 次） | 781 / 1,023 / 1,922 ms | 1,094 / 1,261 / 1,452 ms |

六轮均按 hide、show 的顺序投递，第二关就绪后均成功释放 ZIP。候选版在切关期间的一次 hide 投递耗时 518 ms。首轮保留了普通请求的逐条宿主日志，候选版回调 P95 为 213 ms。复测将这组回调耗时合为一条日志，表中采用复测数据。100 ms 是引擎更新时累计的轮询间隔，耗时还受帧调度和宿主工作的影响。

保留统一的 100 ms 间隔。ZIP 总耗时的波动超过本轮测到的轮询影响，当前数据不足以支持专用轮询节奏。真机上的前后台恢复、正式关卡 ZIP 耗时和 CPU、内存仍按设备门禁实测。

### 518 ms 回调复核

原始日志的相对时间显示，JS 在 5,781 ms 记录 `hide` 已入队，这一段的 poll 采样日志在 6,251 ms，Lua 在 6,299 ms 记录票据抵达，GUI 随后收到 `hide` 和 `show`。另一个观察组件收到 `hide` 后主动退订。那一段同时运行 ZIP 分包加载和截图探针，截图从 6,006 ms 到记录完成约 93 ms。原始采样每约一秒记一次 poll，无法给这 518 ms 逐帧归因。

同版追踪复测直接记录入队、第一次取走对应版本的 poll、每帧 `dt` 和票据占用。普通复测在 58 ms 拉到 `hide`。修正后的无截图复测中，最长帧间隔为 124 ms，`hide` 在 139 ms 被拉取。再人为延后一次帧回调 400 ms，测到 441 ms 帧间隔，Lua 的单帧 `dt` 仍约 33 ms，`hide` 在 477 ms 被拉取。两次修正后复测的事件等待窗口内，Lua 票据占用均为零，首个到期帧均拉到了事件。三次追踪都按顺序各收到一次 `hide` 和 `show`，ZIP 加载与释放均通过。[Defold 1.14.2 的步长限制](https://github.com/defold/defold/blob/1.14.2/engine/engine/src/engine.cpp#L2154-L2225)

复核另发现，精确 50 Hz 的 `dt` 转为单精度后，五帧之和略小于 100 ms。最初的 1 µs 容差覆盖了该样本，未覆盖下文的 wasm-web 步长。回归还覆盖了字节预算恰好多出一字节和票据背压。

### 恢复后的轮询时机

Defold 1.14.2 在引擎内部使用单调时钟计算帧间隔，传给 Lua 的步长仍可能受到限制。[引擎时间步实现](https://github.com/defold/defold/blob/1.14.2/engine/engine/src/engine.cpp#L2154-L2225) 在微信工具测得单帧 `dt` 约 0.033333 秒。以单精度值 `0.03333299979567528` 连续更新三次，距 100 ms 还差约 1.0006 µs。旧比较要到第四帧才拉取。现在只把轮询到期容差放宽至 2 µs，提前 3 µs 时仍要等。连续两轮回归都在第三帧拉取。这个改动不解决停帧或引擎限步本身。

2026-12-31，以 `7dfd2c4` 的统一 example 为对照，在微信开发者工具 2.02.2609250、基础库 3.18.1、Release main 布局下分别采样一次。用临时构建记录焦点、更新帧、poll 和回调，回放一对 hide、show。表中耗时从探针执行完 show 处理器的日志算到 GUI 打印回调，包含日志开销。

| 样本 | 帧间隔中位数 | show 回放结束 → poll → GUI（相对启动，ms） | show 到 GUI |
|---|---:|---|---:|
| 原 1 µs 容差 | 998 ms | 5190 → 6175 → 6192 | 1002 ms |
| 2 µs 容差 | 998 ms | 5361 → 8325 → 8335 | 2974 ms |
| 2 µs 容差，恢复焦点后下一帧拉取的临时实验 | 995 ms | 4889 → 5854 → 5863 | 974 ms |

三轮均按顺序各收到一次 hide 和 show。第一轮的 show 临近轮询到期，后两轮的 show 刚好落在一次 poll 之后。第二轮还等了三次更新，第三轮只等了一次。事件抵达与截止时间的相对位置不同，单次时长不能用来比较平均性能，也无法推断切换次数越多等待越久。

**恢复唤醒已接入统一示例。** 游戏可从自己的窗口监听器调用 `sdk.on_window_event(self, event)`。收到恢复焦点事件时只把下一次 poll 设为到期，仍由原 pump 检查容量并按队列顺序拉取。[Defold 的窗口监听器](https://defold.com/ref/window/#window.set_listener:callback) 同时只能注册一个，SDK 不占用窗口监听器。无更新时无法投递，焦点事件也不能替代宿主生命周期事件。

### 玩家调时与单调时钟

判断轮询到期需要稳定的时间差。当前 Lua 只累加 `dt`，系统时间前拨或回拨不会直接改写轮询截止时间。长帧限步、暂停期间没有更新仍会增加实际等待。这两种情况要分别验证。

在上述微信工具和 Defold 版本中，用临时 Release 包单独改变 Emscripten 时钟入口。两个调时样本关闭持久化，只记录相对秒数。没有修改设备时间或正式引擎文件。

| 实验 | 观察 |
|---|---|
| 只改系统时间入口，先减一小时，再改为加一小时，最后清除偏移 | [socket.gettime](https://defold.com/ref/socket/#socket.gettime) 相对首帧先跳到 −3598.019 秒，随后跳到 3604.985 秒。同时 `os.clock()` 为 1.981、4.985 秒，`dt` 均为 0.033333 秒 |
| 单独给 `_emscripten_get_now` 加 2148 秒，再增至 4300 和 86400 秒 | `os.clock()` 相对首帧从 1.984 秒变到 −3.710 秒，第 4 到第 12 帧读数不变。该样本模拟时间跳跃，未实跑 35 分钟，不能据此断定所有平台的失效时刻 |
| 同时采集全局和微信性能时钟 | 经过约 4206 ms，`GameGlobal.performance.now()` 增加 4206.3，`wx.getPerformance().now()` 增加 4206.2。工具中两者单位相同，仓库锁定的微信声明标注微秒，仍需真机核对 |

**JS 会话时钟。** 三平台模拟宿主都复现了旧实现 `Date.now() - startTime` 在回拨一小时后变负的问题。[会话时钟](../runtime/js/env/clock.js) 依次尝试 GameGlobal 和入口作用域的 [performance.now()](https://www.w3.org/TR/hr-time-3/#sec-time-origin)，再尝试平台 `getPerformance()`。按接收者绑定，使用读数差累计毫秒。读数重置后立即重新计时，异常或无效时换源，不拼接不同来源的绝对时间。引擎、输入、帧回调、加载进度和诊断共用该时钟。

全局 Web 性能时钟按标准毫秒读取。平台专用计时器另做单位识别。例如[抖音小游戏文档](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/javascript-api/foundation/performance/tt-get-performance)标注微秒，微信工具实测为毫秒。单次读数差可能恰好碰上调时。现在要求两个连续、不重叠且各自至少 8 ms 的采样窗口都指向同一量级，才采用每毫秒 1 或 1000 个计数。首个候选值不参与换算。锁定后按性能时钟增量计时。

性能读数短暂归零后回到原时间线时，只累计相对归零前的增量。若读数从新起点继续增长，则从新起点累计。连续不前进时才检查停滞，按相邻系统读数差累计，每次最多计 100 ms，累计满 1 秒换源。一次暂停或单次调时不能单独触发换源。无效读数或抛错直接换源。

校准期间和没有可用计时器时，使用相邻系统读数差，丢弃负值和超过 10 秒的跳变，并从最新读数继续。降级只能保证不倒退，短时间校正和正常间隔无法完全区分，长停顿可能少计。该时钟仅用于会话内计时，不能用于离线奖励或支付判断。

**Lua 轮询。** 在微信开发者工具强制只提供 `wx.getPerformance()` 时，实测识别为毫秒。只给适配层的系统时间读数注入一小时前后偏移，5 个采样点与独立计时差均小于 1 ms。在另一份临时包中计数 `_emscripten_get_now` 的调用，在相邻两条测试标记间分别执行 0、1、10、100 次 `os.clock()`，对应新增 0、1、10、100 次 Wasm 到 JS 调用。该实验只在测试包中插桩，未改写交付的引擎。

在不增加逐帧跨界读时钟的约束下，Lua 普通轮询只累计引擎提供的正有限 `dt`。两次更新即使相隔数秒，也可能与正常帧拿到完全相同的步长。仅凭这些输入无法保证按真实经过时间每 100 ms 轮询一次。恢复唤醒由独立的焦点信号触发，保持原队列、票据过期和挂载超时语义。

**微信真机待验。** 低端 Android 和代表性 iOS 各用同一 Release 构建，在空闲、有普通请求在途、正在切正式 ZIP 关卡三种状态下，实际切后台和恢复，核对每个生命周期版本的顺序和次数。记录宿主入队、poll 取走、Lua 回调三个时间点以及恢复后的帧间隔，分别统计回调 P50/P95、冷暖 ZIP 切关和 CPU、内存。设备数据用于判断长帧和投递预算，当前保留统一的轮询节奏。

## 弹珠玩法的帧率对照

- Defold 1.14.2 的 `display.update_frequency` 是引擎帧率目标，运行时可调用 `sys.set_update_frequency(30)`。CLI 对照包可附加 `--engine-arg=--config=display.update_frequency=30`。HTML5 由宿主调度回调，微信上分别计数宿主 RAF、Lua `update()`、`fixed_update()` 和实际呈现帧。[Defold 系统 API](https://defold.com/ref/sys-lua/#sys.set_update_frequency:frequency) · [Defold 1.14.2 帧循环](https://github.com/defold/defold/blob/1.14.2/engine/engine/src/engine.cpp#L2154-L2264)
- 在游戏工程启用 Physics → Use Fixed Timestep，将 Engine → Fixed Update Frequency 设为 60。先测 60 FPS 和 60 Hz 物理，再只把引擎帧率目标改为 30。稳定时约每帧跑两次 `fixed_update(self, dt)`，单步约 16.7 ms。持续施力和挡板驱动跟随固定步，`on_input` 记录输入意图，一次性冲量只消费一次。[Defold 生命周期](https://defold.com/manuals/application-lifecycle/#engine-update-phase-with-fixed-timestep)
- 两档复现最高球速撞薄墙、擦边、弹球打运动挡板、多球接触、窄触发区计分和长帧恢复。固定 60 Hz 保留求解步长。高速动态球必要时评估 Bullet/CCD，并分开检查实体碰撞和触发计分。[Defold 碰撞对象](https://defold.com/manuals/physics-objects/)
- 在碰撞通过后比较触摸到画面反馈、球轨迹、动画、音画反馈及 bridge 异步投递。SDK pump 随 `update()` 运行，30 FPS 时每秒轮询机会通常更少。两档按秒统计物理步数和各阶段 CPU，并观察多步集中到一帧的峰值。

## 真机门禁

- 低端 Android、代表性 iOS 各至少一台。固定机型、系统、宿主版本、基础库、网络、画质和缓存，冷下载与重开分别多轮记录。用同一场景和输入复跑两版。
- 记录首次可见、首次可玩、切关耗时和失败率。稳定玩法与最重场景分别记 CPU、帧时 P50/P90 或长帧占比、进程峰值内存、WASM 堆增长、退场回落、10 分钟内存峰值、崩溃/异常退出。分别观察后台、恢复和连续切关。
- 使用微信 Audits 的启动时序和运行报告定位网络、主线程和内存，必要时补 Android CPU profile 和系统进程指标。微信工具回放用于验证功能、分辨率和配置，设备预算以真机数据审批。没有可复跑的实际数据时，把预算项保持为待验。
- 上传前用无探针、无调试采集的包再跑关键路线。真实账号、广告和支付仍按[验收清单](ACCEPTANCE_zh.md)使用测试资源。
