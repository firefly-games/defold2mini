# M3 · 平台服务与验收记录

> 阶段历史记录。M5 已移除独立候选入口。当前使用 `node bin/defold-minigame.mjs export --bundle <目录> --platform wechat --appid <应用标识> --output <目录>`，见 [M5](M5_zh.md) 和[统一验收](ACCEPTANCE_zh.md)。

从 M2 复核提交 `e97e292` 创建 `feat/bridge-v2-m3`。候选导出仍使用 `scripts/export_session.mjs`。沿用 [M2 的单 VM、pump 和原组件投递](M2_zh.md)。[M1 对照表](M1_zh.md)中传统反射调用和清库接口已移除。微信内容与分包 API 留给 M4，公开入口和发行文档留给 M5。回退时恢复同版本的游戏与导出器，保留原业务键和引擎存档。

复核提交 `eacc50d` 按监听注册身份隔离复用同一原生对象的旧广告回调，并对传入的抖音平台订单号防重。两项失败输入已固定，45 项相关回归通过。后续见 [M4](M4_zh.md)。

## 使用约定

`local sdk = require "minigame.sdk"`。下表省略方法名两侧的引号。`query` 返回值与错误，`command` 返回布尔值与错误，`request` 和 `subscribe` 第一个参数为当前组件 self，末尾参数为 `function(self, data, err)`。立即拒绝返回 nil 和错误，后续不回调。异步组件必须转交消息并解绑，完整写法见 [GO](../example/apitest.script) 和 [GUI](../example/apitest.gui_script)。

先查 `runtime.info` 的 capabilities 和 sharing。缺失方法返回 UNSUPPORTED，未声明字段或操作不符返回 INVALID_ARGUMENT。设备 API 存在仍可能因权限或宿主限制失败。服务参数保留宿主字段拼写，代码见[业务服务](../runtime/session/business.js)、[交易与激励](../runtime/session/transactions.js)和[资源服务](../runtime/session/objects.js)。

| 功能 | 方法与示例参数 | 范围和结果 |
|---|---|---|
| 会话检查、登录 | request `account.check_session {}`、`account.login { mode = "silent" }` | 微信和 TikTok 候选实现只开放 silent。抖音还支持 interactive，显式传 force。成功必须有非空 code，只有匿名码返回 `{ loggedIn = false }`，不自动升级交互 |
| 分享 | command `share.configure { query = "level=1" }`、`share.direct {}` | 微信与抖音配置菜单，允许 title、imageUrl、query。TikTok 配置复制链接，仅 query。首次配置时绑定，后续同步返回最新值。主动分享仅确认发起，不确认分享结果 |
| 生命周期与首玩 | query `lifecycle.current {}`、subscribe `lifecycle.changed {}`、command `startup.first_playable {}` | JS 无需等到下一帧便更新快照。收到旧事件时按当前 version 和 visible 恢复 |
| 系统 | query `system.info {}`、`system.safe_area {}`、`system.menu_rect {}` | 只投递选取的标量和矩形。安全区、菜单矩形需对应能力 |
| 导航 | request `system.exit {}`、`system.restart {}` | 退出可能令当前场景没有下一帧，先保存 |
| 提示与加载 | request `ui.show_toast { title = "OK" }`、`ui.hide_toast {}`、`ui.show_loading { title = "..." }`、`ui.hide_loading {}` | 宿主回调或 Promise 首次完成生效。普通回调 API 等待上限 30 秒 |
| 弹窗与设备 | request `ui.show_modal { content = "继续？" }`、`ui.vibrate_short {}`、`ui.vibrate_long {}`、`ui.keep_screen_on { keepScreenOn = true }` | 弹窗还允许 confirmText、cancelText、confirmColor、cancelColor，显式返回 confirm、cancel。按实际宿主和用户操作限制调用 |
| 剪贴板 | request `ui.set_clipboard { data = "abc" }`、`ui.get_clipboard {}` | 读取结果只含 data。由业务在用户授权的操作中使用 |
| 游戏圈 | request `club.data { dataTypeList = {{ type = 1 }} }` | 仅微信，可附 subKey。选取 signature、encryptedData、iv、cloudID，服务端核实 |
| 激励预加载 | request `ads.rewarded.load { adUnitId = unit }` | 与展示共享单例，Promise 成功仅返回 loaded，不展示或发奖。缺 load 方法返回 UNSUPPORTED，无可确认结果返回 OUTCOME_UNKNOWN |
| 激励视频 | request `ads.rewarded.show { adUnitId = unit }` | 由服务持有原生对象，重复展示返回 BUSY。show 成功仅表示开始，close 明确 isEnded 为 true 才返回 completed 为 true |
| 支付 | request `payment.request { orderId = business_id, options = native_options }` | 只返回业务订单号和 requiresVerification。宿主失败或超时返回 OUTCOME_UNKNOWN。停等、断桥及结果不明只向业务服务端查单。客户端不发货、不补单 |

登录与分享的适配依据包括[抖音登录](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/javascript-api/open-capacity/log-in/tt-login)、[TikTok 登录](https://developers.tiktok.com/docs/en/mini-games-sdk-login)及[分享](https://developers.tiktok.com/docs/en/mini-games-sdk-sharing)。

### 单键存储与项目扩展

`storage.set`、`storage.remove` 是 command，`storage.get` 是 query。业务值限字符串、布尔值和有限安全数值，键为 1 至 96 个 ASCII 字母、数字、下划线、点或短横线。新键前缀 `defold-minigame:kv:2:`，值封装为 `{v:2,value:...}`。缺失返回 `{found:false}`。旧 SDK 将空字符串视为缺失，迁移沿用此约定。新格式保留空串、零和 false。

```lua
local ok, err = sdk.command("storage.set", { key = "music", value = false })
if ok then
    local result, issue = sdk.query("storage.get", { key = "music" })
    if result and result.found then self.music = result.value end
end
```

在构建前审查 [project.js](../runtime/session/project.js)。默认迁移与扩展均为空。把 legacyKeys 设为 `Object.freeze({ score: "old_score" })` 后，显式调用 `sdk.command("storage.migrate", { key = "score" })`。仅允许清单中的普通旧键，不覆盖已存在的新值，不删除旧值。迁移标记保存在独立前缀，正常完成后业务删除不会令旧值复活。迁移值与标记分两次写入，写入结果不明时应核对再继续。新版本产生的业务进度不会反向同步旧键。

项目扩展在同文件 entries 中逐项静态写入，例如下列只读项。平台、模式和参数验证缺一不可。受信代码不得绕过隔离访问原始存档、清库、读写文件或动态解析宿主路径。这里没有针对恶意 JS 的隔离沙箱。

```js
const entries = [{
  name: "ext.level", op: "query", platforms: ["wechat"],
  check: (args) => Object.keys(args).length && "INVALID_ARGUMENT",
  call: () => ({ level: 4 }),
}];
```

### 展示、支付与资源寿命

- [抖音激励](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/guide/open-ability/ad/incentive-ads)按单例约束，同一运行期间固定首个广告位。服务只允许一个展示，120 秒超时或 stop 后继续持锁，直至 close 或确定未成功启动。单独 onError 不能证明对象已关闭。无可靠关闭信号时可能持续 BUSY。不同原生对象的回调按来源隔离。宿主提供 offClose 或 offError 时，每次展示前替换相应监听并使前次回调失效。同广告位已经排队的旧函数不能结算下一次展示。同一原生对象没有事件编号，已验证同轮重复关闭、停等及超时后的迟到关闭，无法凭无标识事件辨认宿主在下一次展示期间重复发送的历史 close。
- 微信接 requestMidasPayment，候选子集为 game 模式、buyQuantity、offerId，可附 env、platform、currencyType、zoneId。抖音接 requestGamePayment，game 模式、buyQuantity，可附 currencyType、platform、zoneId、orderId、extraInfo。[TikTok 支付](https://developers.tiktok.com/docs/en/in-app-purchases)接 pay，仅接受 trade_order_id。必须事先建立业务订单。等待 120 秒，当前运行期最多保留 256 个业务订单号，满后拒绝，重复订单或 TikTok 交易号不再提交。重启后的防重与履约由服务端负责。
- 最多同时持有 16 个独立资源。`sdk.create_*` 返回 handle 或 nil 和错误。专用包装先记录本地实例和资源引用，再同步创建。后续方法显式传所属组件。`handle:destroy(self)` 可重复，`sdk.detach(self)` 自动停等、退订与释放。禁止用通用 SDK 方法直接操作引用。
- 构造能力在创建前可查。实例方法按当前原生对象实际成员公布，事件要求配对的 on/off。调用仍逐个检查类型和存活状态。事件使用 `handle:on_ended(self, callback)` 等订阅，返回 id，可用 `sdk.stop(self, id)` 停止。加载和展示以异步完成为准，页面用 `page:load(self, openlink, callback)`，广告用 `ad:load(self, callback)`，兼容旧的 nil 占位参数。

| Lua 构造函数与选项 | 控制与事件 |
|---|---|
| `sdk.create_audio(self, { src = path, volume = 0.5 })` | play、pause、stop、seek、set_loop、set_volume、get_volume，订阅 play、pause、stop、canplay、ended、error |
| `sdk.create_banner(self, { adUnitId = unit, style = rect })` | show、hide、style、get_style，订阅 load、resize、error |
| `sdk.create_custom_ad(self, { adUnitId = unit, style = rect })` | show、hide 均异步，is_show、style、get_style，订阅 load、hide、close、error |
| `sdk.create_interstitial(self, { adUnitId = unit })`、`sdk.create_splash(self, { adUnitId = unit })` | load、show，订阅 load、close、error。开屏能力需宿主提供 createSplashAd，其实例提供 hide 时可同步隐藏 |
| `sdk.create_club_button(self, { type = "image", icon = "green", style = rect })` | 微信按钮同步 show、hide、style、get_style，订阅 tap |
| `sdk.create_club_page(self)` | 微信页面 load、show，重复销毁安全 |

## 验收与复现

历史工具记录使用 BridgeSmoke，当前使用[统一工程](../example/README.md)。微信开发者工具基础库 3.18.1，Defold 1.14.2 release wasm-web，SHA `6e41e89fcfe6b560631b4387edbe3740c398f73c`。相同工程首次写测试键，完成探针后关闭项目并等待退出，再重新打开同一路径。分别收集不同启动时间的记录。探针只用于隔离工程，使用后移除。

| 微信场景 | 引擎启动 ms | 采样帧数 | 画面断言 |
|---|---:|---:|---|
| engine-subpackage | 1376 | 260 | M3 KV OK / PAGE |
| 同一分包工程重启 | 1698 | 491 | M3 RESTORE OK / PAGE |
| main | 611 | 491 | M3 KV OK / PAGE |

三次均零错误、零警告，GO、GUI、代理集合和前后台回放断言通过。PAGE 表示页面管理器创建与重复销毁，未打开真实帖子。采样时桌面有并行构建，帧数受影响。单次工具数据仅用于功能检查。

- Node 25.2.1、LuaJIT、原生 Lua 5.1.4，`REQUIRE_LUA=1`、`LUAC51` 下运行 `npm run check`。332 项 Node、42 项网站、657 项 Demo 通过，无跳过。见[服务测试](../test/services.test.mjs)及[Lua 实例回归](../test/lua/scenario_resources.lua)。
- 三平台 storage、微信和抖音 fs 均在模拟宿主验证重启、迁移与删除隔离。模拟服务使用替代胶水，覆盖登录、分享、故障时序、广告、模拟订单、资源上限、销毁和缺能力路径。`node --expose-gc scripts/measure_transport.mjs` 桌面单轮采样中，空闲零 poll，每轮 16 请求的 p95 为 0.1128 ms，停消费后积压上限 64。
- 无探针包导出零警告。微信分包布局主包 461335 B、总包 1489341 B，main 总包 1489190 B。抖音主包 460799 B、总包 1488805 B。TikTok 主包 460825 B、总包 1488831 B。相对 M2 微信分包布局总包增加 24303 B，含测试场景变化。WASM 压缩前后仍为 3143389 B 和 981474 B。
- 未验证抖音与 TikTok 工具及三平台真机。真实账号登录需要测试账户，分享和游戏圈需要可用入口与权限，广告需要已开通的广告位，支付需要业务服务端及测试订单环境。未发起真实交易。宿主音频、系统弹窗、真实前后台与低端机性能仍须设备验收。旧支持矩阵保持不变。
