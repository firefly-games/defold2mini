# 运行时诊断

诊断默认关闭。开发包的 `build` 或 `export` 命令添加 `--diagnostics`，也可以在 `minigame.export.json` 的目标平台配置中设置 `"diagnostics": true`，或在编辑器导出设置中勾选 Runtime diagnostics。命令行 `--no-diagnostics` 覆盖配置中的开启状态。交付包关闭此项，以免将诊断采样成本混入性能验收。

生成的 `game.js` 默认导出启动 Promise。开发调试模块可静态导入该 Promise 并查看结果：

```js
import ready from "./game";

ready.then((session) => {
  console.log(session.diagnostics);
}).catch((error) => {
  console.log(error.diagnostics);
});
```

每次读取 `session.diagnostics` 都返回新的冻结快照，包含冻结的子对象；历史快照不会随运行改变。不添加全局入口、Lua 服务或定时日志。未接 SDK 时读取摘要不会创建 bridge、订阅或轮询。启动进入会话后失败的异常也可读取 `error.diagnostics`；进入会话前的配置或宿主预检失败沿用原异常。

入口只记录 `STARTUP_FAILED`。排查时先看最后成功的启动阶段和分包记录。引擎分包、业务加载和预下载失败记录 `HOST_ERROR` 或 `TIMEOUT`，保留声明的包名和耗时。启动 Promise 仍会拒绝，业务日志不要直接输出异常对象、宿主错误文本或登录结果。

| 字段 | 含义 |
|---|---|
| `messageDelivery` | 当前调度状态。纯模式为 `polling`，Native 模式在常驻 pump 绑定后为 `native`，未绑定时为 `unbound`。不开诊断也可读取 `session.messageDelivery` |
| `notifyBound` | 当前会话的微信原生通知是否已绑定常驻 pump。构建报告 `notifyAvailable` 只检查静态导出。参见[微信按需通知](WECHAT_NOTIFY_zh.md) |
| `checkSessionFailures` | 微信会话请求以 HOST_ERROR 结束的阶段计数。fail 为宿主失败回调，reject 为 Promise 拒绝，exception 为调用异常，projection 为成功响应转换异常。只计首个终态，不保存错误原文和登录凭据 |
| `startupMs` | 相对会话开始的首次启动阶段时间，单位 ms。只保存固定阶段名；没有发生的阶段不出现 |
| `frames` | 引擎 RAF 回调次数、最近及最大回调间隔 ms，以及单个回调窗口内最多 poll 次数 `maxPolls` |
| `wasmMemoryBytes` | 当前 Wasm 线性内存的容量，单位为字节。每次快照读取引擎最新的 `HEAPU8.buffer.byteLength`。视图未就绪、已分离或不可用时返回 `null` |
| `lifecycle` | 当前可见状态和生命周期版本，不包含启动参数、路径或分享 query |
| `transport` | 未创建 bridge 时为 null。创建后给出 poll 总数、空 poll、累计回复字节、最大批次条数及字节 |
| `transport` 队列 | 当前及峰值队列条数/字节、当前及峰值终态条数、当前请求和订阅数、峰值在途数 |
| `transport` 等待 | `oldestQueuedMs` 为当前最老结果的排队时间，`maxQueueWaitMs` 为已 poll 结果的最长排队时间；合并进度从最新样本入队计时 |
| `transport` 拒绝 | `coalesced` 为替换的快照数，`dropped` 为背压下丢弃的进度数，`rejected` 为同步拒绝次数，`failedResults` 为异步错误结果数。`lastError` 仅保留固定错误码白名单，其他值归为 OTHER |
| `sdkObjects` | 独立资源的登记总数 current 和峰值 peak。releasing 为等待原生销毁的数量，failed 为失败后保留的数量，两者都计入 current，正常可用数量为 current 减去这两项 |

线性内存中既有已分配的区域，也有可复用的空间。容量保持不变时，分配器的占用仍可能上升。需要评估场景卸载后的占用趋势时，可运行[前台压力测试](../test/notify/README.md)，对照原生分配器、Lua 和 JS 的采样值。这些计数可能重叠，不能直接相加。

启动耗时、帧间隔和排队时间使用引擎适配层的会话时钟，单位为毫秒。系统时间只用于启动标识、平台时钟单位校准和无可靠时钟时的降级。摘要仅保留固定数量的累计值，不保存事件历史、报文、订单、凭证、宿主错误文本或业务内容。每帧及报文上的额外诊断采样仅在开启时执行。

`first_frame_callback` 不能证明首屏可见；`first_playable` 仍由游戏主动上报。帧指标是引擎回调，不是 GPU 呈现 FPS。队列等待止于 JS poll，不包含 Lua 票据投递及业务回调耗时。`sdkObjects` 不代表整个进程的资源、内存或广告服务单例。真实可见画面、Lua 投递、内存及后台恢复继续按[性能验收方案](WECHAT_PERFORMANCE_zh.md)采集。
