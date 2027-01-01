# Bridge ABI 2

**方案已批准 · [M2 传输层](BRIDGE_ABI_2_zh.md)、[M3 平台服务](API_zh.md)与 [M4 微信内容](USAGE_zh.md)已接入候选入口。** [框架方案](FRAMEWORK_zh.md)中可选 SDK 的唯一跨语言契约。旧版仍使用 ABI 1。本文中的调用和报文用于评审与后续验收，无法直接用于 0.4.0。

## 1. 一个 Lua VM，一个消息泵

[Defold 1.14 起共享 Lua state](https://defold.com/2026/10/12/Defold-1-14-0/)。GO、GUI 和 render 共享 require 缓存。一次启动只有一份 SDK 状态、一个 JS 桥。报文不传脚本身份、地址或客户端编号。render 只消费共享只读状态。异步发起者为 GO 和 GUI 组件。

```text
GO / GUI → sdk → html5.run → JS 方法表 → 平台服务
                               ↑              ↓
原组件 on_message ← msg.post ← pump ← poll ← 有界队列
```

- 同步调用直接返回。首次使用才探测。无 SDK 时零轮询。只有同步读取或动作时无需 pump。
- 异步接入在启动集合放一个常驻 `minigame/pump.go`。请求可早于 pump 的 init，避免依赖组件初始化顺序。拒绝第二个 pump。集成验收必须发现漏放 pump 或漏接 on_message。不得以跨组件代投补救。
- 每帧最多一次 poll。容量不足时延后读取。达到批次条数或可能触及字节上限时，下一帧按容量续读。先完整验证批次，再将各项结果存入 Lua，逐项发送短票据。业务回调只在发起组件执行。

### 微信按需通知与标准引擎轮询

微信单线程引擎可编入 [minigame_notify](WECHAT_NOTIFY_zh.md)。绑定时检查已有队列，入队时合并唤醒。扩展只向当前代次的 pump 投递消息。pump 在 update 中核实前台和队列状态，经相同的 ABI 2 读取批次。隐藏与解绑取消待发唤醒，显示时检查积压。投递失败重试期间不会另启轮询。每帧仍处理票据回收和内容挂载。

**纯 Lua + JS 模式**，活跃请求与订阅共用截止时间，新请求沿用已有截止时间。100 ms 指游戏时间。Defold 1.14.2 wasm-web 实测单帧 `dt` 可为 0.033332999796 秒。三帧合计离截止时间还差约 1.000613 微秒，因此允许提前 2 微秒判定到期。差 3 微秒时仍要等。此容差只用于普通轮询，不影响票据过期和内容超时。没有引擎更新时，组件无法处理消息。

只累计正的有限 `dt`。普通轮询的到期比较允许 2 µs 浮点误差，票据过期和内容挂载超时不使用该容差。长帧时 Defold 可能限制 `dt`，停帧期间 Lua 无法处理消息。

轮询模式下，游戏可从已有窗口监听器调用 `sdk.on_window_event(self, event)`，成对转发失焦和恢复焦点事件。失焦时暂停 Lua 轮询，恢复后若有待处理任务，在下一次容量允许的 pump 更新拉取一批。多次唤醒合并。恢复唤醒和满批续拉都要求触发时已有的请求或订阅仍需拉取。若它们都已结束，后来的新请求沿用原截止时间。一次 poll 仍拉取共享队列中所有符合预算的结果。窗口回调不跨桥、不合成生命周期事件、不执行用户回调。两种模式都不补跑停帧期间的轮询。[微信恢复延迟复测](WECHAT_PERFORMANCE_zh.md#恢复后的轮询时机)

宿主隐藏期间，JS 对合法的 `poll` 返回空批次，保留队列，仍允许取消请求和订阅。未转发焦点事件或失焦通知尚未到达时，Lua 可能继续跨桥。诊断中的 `deferredPolls` 记录这些被拦截的调用，`polls` 和 `emptyPolls` 仅统计实际读取。恢复可见后，排队的生命周期事件和结果按原顺序投递。

## 2. Lua 接口

| 调用 | 返回值与语义 |
|---|---|
| `sdk.query(method, args)` | `value, err`。同步只读，包括 `runtime.info`、`storage.get`、`lifecycle.current` 及生成的 `wx.*` 查询 |
| `sdk.command(method, args)` | `ok, err`。同步动作，如业务存储写入、分享配置、可玩标记。只承诺该动作已同步执行 |
| `sdk.request(self, method, args, callback)` | `id, nil` 表示已受理，随后至多一次终态回调。立即拒绝返回 `nil, err`，不回调 |
| `sdk.subscribe(self, method, args, callback)` | 返回规则同 request。成功后可收到多次事件或一次终止错误 |
| `sdk.stop(self, id)` | 停止等待或退订，返回 `ok, err`。重复停止安全，不能停止其他实例的活动记录 |
| `sdk.on_message(self, message_id, message, sender)` | 返回是否属于 SDK 的通知。仅在当前实例有效且票据匹配时执行回调 |
| `sdk.on_window_event(self, event)` | 可选。轮询模式处理 `window.WINDOW_EVENT_FOCUS_LOST` 和 `window.WINDOW_EVENT_FOCUS_GAINED`。无返回值 |
| `sdk.detach(self)` | final 中调用。先撤销本实例的本地记录，再通知 JS 停止对应投递并释放该实例持有的资源。可重复 |

所有异步回调签名为 `callback(self, data, err)`。一次性结果先移除 pending 再保护调用，用户异常只报告一次，不重新投递。成功值允许 false，按 err 判定。对象型服务由专用 Lua 包装持有引用，创建时显式传 self，禁止依赖脚本全局。

### 最小异步接入

```lua
local sdk = require "minigame.sdk"

local function on_session(self, data, err)
    if err then
        self.session_error = err.code
        return
    end
    self.wechat_session_checked = true
end

function init(self)
    local id, err = sdk.request(self, "wx.checkSession", {}, on_session)
    if not id then
        self.session_error = err.code
    end
end

function on_message(self, message_id, message, sender)
    if sdk.on_message(self, message_id, message, sender) then
        return
    end
    -- Handle game messages here.
end

function final(self)
    sdk.detach(self)
end
```

此例只检查已有会话。平台没有该能力时返回 `UNSUPPORTED`。主动登录由游戏明确触发。

### 投递与实例生命周期

在调用组件的上下文中捕获 `msg.url()`，在 self 上保存本地实例标记。URL 仅作路由，同地址重建不会继承旧标记。每条通知使用独立且不复用的本地 ticket，内容仅为 `{ ticket = ... }`。完整结果和回调留在共享 Lua 表，遵守 [Defold 消息大小限制](https://defold.com/ref/msg/#msg.post)。

`on_message` 检查保留消息名 `minigame_ready`、pump 发送方、当前组件地址、实例标记及有效票据。stop、detach 和投递超期均使相关票据失效。回调中解绑也使后续已排队通知失效。禁用组件或暂停场景不能用来判断实例已经销毁。跨场景业务由已有常驻组件持有。

## 3. 字符串协议

### 探测

仅由 SDK 传输代码调用 `html5.run`。先检查函数存在，再发送以下固定字符串，包含两侧双引号。

```text
"defold-minigame:probe"
```

JS 精确匹配，返回 JSON 文本 `{"brand":"defold-minigame","abi":2}`。普通浏览器求值只返回字面量。无宿主、普通字符串或旧桥拒绝探测时返回 `UNAVAILABLE`。能识别品牌且版本不同则返回 `ABI_MISMATCH`。探测无副作用，不注册事件、创建资源或分配 ID。失败不发送后续命令，不尝试旧协议。小游戏拒绝任意脚本。

### 六种操作

探测后每个请求包含 `v:2` 和 `op`。除下表字段外拒绝其他顶层字段。每次同步响应只允许 `{"ok":true,"data":...}` 或 `{"ok":false,"error":{"code":"...","message":"..."}}`。无数据成功用空对象。

| op | 其他必填字段 | 成功 data |
|---|---|---|
| `query` | `method, args` | 方法的只读结果。`runtime.info` 返回 platform、capabilities、音频模式、存档后端与读写状态、limits |
| `command` | `method, args` | `{}`。同步副作用，不能等待 Promise |
| `request` | `id, method, args` | `{}`。已受理，终态通过 poll |
| `subscribe` | `id, method, args` | `{}`。已建立订阅，事件通过 poll |
| `stop` | `id` | `{}`。不再投递该 ID，移除排队项，解除可解除的监听 |
| `poll` | 无 | `{"items":[]}` 或含记录的有界批次，剩余留到下帧 |

`id` 由共享 SDK 单调分配，请求和订阅共用，取正安全整数，耗尽即拒绝，禁止复用。JS 拒绝重复受理。`method` 是静态方法表中的精确名称。`args` 必须是具名对象。模式和参数在调用宿主前检查。方法表直接绑定手写函数，无任意路径寻址、反射或通用对象操作。

| poll 记录 | 必填字段 | 生命周期 |
|---|---|---|
| `result` | `kind, id, ok`，成功带 `data`，失败带 `error` | 一次性终态 |
| `event` | `kind, id, data` | 订阅仍有效 |
| `end` | `kind, id, error` | 订阅异常结束，先移除记录再通知一次 |

### 一次会话检查

以下每两行依次为调用和同步响应。真实测试应独立维护成功、失败及畸形样本。

```jsonl
{"v":2,"op":"request","id":1,"method":"account.check_session","args":{}}
{"ok":true,"data":{}}
{"v":2,"op":"poll"}
{"ok":true,"data":{"items":[{"kind":"result","id":1,"ok":true,"data":{"valid":false}}]}}
{"v":2,"op":"poll"}
{"ok":true,"data":{"items":[]}}
```

### 值与错误

- 仅传 JSON。禁用 null，缺字段省略。保留 false、0、空串。`storage.get` 用 `{found:false}` 或 `{found:true,value:false}` 等明确区分缺值。业务大整数用十进制字符串。拒绝非有限数、稀疏数组、循环、过深嵌套和未声明字段。
- Defold 编码空表默认得到对象。同一报文含空对象与空数组时，仅由对应服务把已知列表位置的空对象归一化为数组。Lua 解码后按字段语义解释空表。自由结构的业务值需要保留类型时采用显式类型字段。二进制只在声明过的字段使用 base64，大文件走内容服务。
- `error.code` 稳定，`message` 仅供诊断，平台码可放 `hostCode`。基础错误包括 `UNAVAILABLE`、`ABI_MISMATCH`、`UNSUPPORTED`、`INVALID_ARGUMENT`、`FORBIDDEN`、`BUSY`、`TOO_LARGE`、`TIMEOUT`、`HOST_ERROR`、`PROTOCOL_ERROR`、`OUTCOME_UNKNOWN`。业务错误由服务补充，不凭字符串猜测可否重试。

## 4. 边界、负载与故障

1. **先登记再调用。** Lua 先记录请求归属。JS 在调用宿主前完成参数、能力、资源与容量检查。拒绝时撤销暂存，不产生回调。request 一旦进入宿主调用即视为受理。同步回调、抛错、Promise 和超时仅首个终态生效。订阅安装失败必须撤销临时监听和同步产生的暂存事件。
2. **一次终态有位置。** JS 对每个受理请求或订阅保留一个终态名额，且有空间容纳最短错误项。条数或字节不足先返回 BUSY。普通事件不得占用该空间。进度按来源合并。队列无空间时保留旧快照与订阅，等待下一次可接纳的更新。不可丢事件溢出则明确结束该订阅。结果过大改为 TOO_LARGE，不删除旧回执。按最终 UTF-8 报文含外壳计费，每项必须装得进单批。
3. **单向交付。** 按入队顺序选取有界批次，序列化成功后出队。没有确认、重放或跨进程恢复。Lua 验证整批后才派发，忽略已停止的项。Lua 本地限制在途数、待投递条数、字节和存活时间，不为每个方法双边预分配最大载荷。积压时暂停拉取，给下一批留足容量。超期回收并诊断，不能转交其他脚本。
4. **失败可见。** 未发送的编码失败只拒绝当次调用。发送后响应损坏时，当前调用直接返回错误，不再回调。只读报告 PROTOCOL_ERROR，无法判明副作用的动作报告 OUTCOME_UNKNOWN。协议失步或 poll 损坏时停止桥，pump 只用本地消息通知其他仍有效的等待者。两侧分别清理自身可达的监听和引用。无法跨桥通知 JS 时，原生清理由服务收尾或运行时退出负责。不得自动重试写入、创建、广告或支付。已出队但 Lua 未接管的结果可能丢失，关键业务必须能独立查询。
5. **停止等待与原生完成分开。** stop 先使 Lua 回调失效，不产生取消回调。JS 停止业务投递。若宿主明确支持中止，可由服务中止。否则保留最少的原生收尾状态。何时超时、后台是否计时、何时能再次操作由具体服务定义。禁止统一倒计时自动解锁。

[M2 初始配额](BRIDGE_ABI_2_zh.md)已通过本地错误注入，仍需低端设备复核。最终配额经设备测量确定，写入运行时常量和 `runtime.info`。至少覆盖在途数、订阅数、服务资源数、请求及结果大小、批次和积压条数及字节、嵌套深度、投递寿命。测试覆盖边界值和超一单位，不能以无上限实现替代。

## 5. 服务拥有平台语义

[M3 接入表与示例](API_zh.md)定义当前方法、参数与响应。独立资源上限为 16。资源使用单调正安全整数 `ref`，仅专用 Lua 包装发出。订阅仍有效时原生对象释放以 `RELEASED` 结束。Lua 主动销毁受理后撤销旧回调，明确拒绝时保留原有操作与订阅。

| 能力 | 完成条件与所有权 |
|---|---|
| 账号 | `account.check_session` 只检查状态。`account.login` 必须指定 `mode` 为 `silent` 或 `interactive`。不支持静默则拒绝，不能自动转交互。已登录成功必须有 code，仅匿名结果按未登录处理 |
| 生命周期、分享 | `lifecycle.current` 返回可见性、初始与最近进入参数和版本。`lifecycle.changed` 通知变更。`share.configure` 提前保存同步内容，按平台区分主动分享、菜单与复制链接 |
| 激励视频 | `ads.rewarded.load` 预加载与展示互斥，加载不结算。预加载超时仅结束本次回执，底层 Promise 返回前不允许重入。`ads.rewarded.show` 由服务持有底层实体和唯一关闭监听。抖音按全局单例互斥，重复展示返回 BUSY。show 成功只表示开始，关闭才完成。只有明确完整观看才返回 `completed:true`。停止等待或超时后仍锁定，直到确定关闭或原生安全重置。迟到关闭不得结算新请求 |
| 支付 | `payment.request` 的平台结果只供查询。超时、断桥或停止等待后通过业务订单核实。客户端不自动重发或发货 |
| 音频、横幅等独立实例 | 专用包装在创建前分配引用并记录所属实例，创建、控制、释放均为具名服务方法。JS 按类型与存活状态验证引用。创建失败清理，释放幂等。响应不明且桥仍可用时按原引用清理。无通用 get/set/invoke |
| 内容 | `startup.first_playable` 是同步幂等标记。query `package.list` 分页返回声明包名，`package.status` 查询下载与激活，subscribe `package.progress` 按订阅和阶段合并。微信与抖音 query `package.text` 仅接受已激活包内显式声明的文本键。request `package.prefetch` 和 `package.load` 接收 `{name}`。微信专用包装内部使用 query `content.info`、request `content.stage`、command `content.release`，仅接受已声明的 ZIP 包名。[M4](USAGE_zh.md) 规定挂载与迟到结果，内部路径不作为文件 API |
| 项目扩展 | 已移除未使用的空 registerProject；project.js 只保留 legacyKeys 存储迁移配置。项目业务直接组合生成 wx API 与现有 SDK 业务能力，不提供任意宿主路径调用 |


### 激励广告的关闭归属

每次展示绑定本次请求的关闭和错误回调。旧回调迟到时不能完成新请求。缺少 offClose，或提供 onError 却缺少 offError 的实例最多展示一次。微信、TikTok 能销毁并创建不同实例时，先等待旧实例销毁成功，再开始下一次加载或展示。宿主返回已用过的同一实例时拒绝使用。抖音单例无法解绑、无法安全重建或无法识别旧实例时，后续请求返回 UNSUPPORTED。切换期间停止等待或超时，不再启动新的展示。原生销毁失败返回 HOST_ERROR，后续显式请求可再次尝试清理。

### Lua 请求名额与停止

公开请求最多 32 个，包含等待 ZIP 挂载的各个使用者。同一 ZIP 只提交一个内部 content.stage，不重复占用公开请求名额。内部暂存仍受 JS 请求、字节与队列上限约束。微信 off_xxx 在 Lua 核对组件、订阅类型和对应 on_xxx 方法，重复停止已结束的编号安全。跨组件返回 FORBIDDEN，其他活动类型或方法不匹配返回 UNSUPPORTED。

### 独立资源的异步释放

object:destroy(owner, callback) 返回 accepted、err。未传 callback 时，command *.release 受理清理后同步返回；JS 继续持有原生任务直到 Promise 完成。传入 callback 时，通过 request *.release_result 等待同一任务并投递 callback(owner, data, err)。正常等待不返回 OUTCOME_UNKNOWN，重复调用共享在途清理，实际失败后显式重试。

Lua 在受理后移除本地资源登记，立即停止原对象的事件、查询和动作。明确拒绝（例如 BUSY）保留原状态。返回 OUTCOME_UNKNOWN 时禁用该对象，防止操作已被销毁的实例。可选通知遵循原组件投递与实例检查，detach 只取消通知。原生释放由 JS 负责继续执行，完成后自动移除对象登记。失败时保留引用并给出失败通知或固定诊断日志。调用方无需轮询释放状态，也无需在 final 后保留组件来确认结果。

Promise 明确拒绝时，仍有通知接收者则返回 HOST_ERROR，交给调用方显式重试。没有接收者（包括未传回调、已退订或已 detach）时，仅对原对象的 destroy 补一次清理。再次失败则保留失败登记并告警。同步抛错的结果不明，或 Promise 尚未完成时，不触发该自动重试。创建、展示、支付均不自动重试。

如果拒绝通知已入队、已投递或已送达后组件退出，Lua 通过内部 command *.release 的 abandoned=true 表示放弃重试权。JS 仅对仍在等待显式重试的失败登记补一次清理。已完成、结果不明、正在清理或已补试失败时均不重发。Lua 不向业务暴露此参数。
