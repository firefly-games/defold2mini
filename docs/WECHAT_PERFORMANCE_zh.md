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
