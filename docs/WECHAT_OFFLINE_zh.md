# 单机游戏接入微信小游戏

入口为 `sdk.wechat_game(self, options)`，完整用法见 [Island](../example/island/README.md)。通用实现放在 [Lua SDK](../minigame/internal/wechat_game.lua) 和 [微信运行时](../runtime/js/wechat_game.js)。其他项目无需复制 Island 的菜单、相框、地图或任务代码。无需登录就能建岛和本地存档。微信能力按平台、实际接口和配置启用，缺少广告位、拒绝订阅或页面打开失败都不拦截游戏。

## 版本与构建

从 0.6.0 起，Island 使用 `sdk.wechat_game` 和配套导出工具。纯 Lua 与 Native 都沿用 ABI 2。从 0.5.0 升级时要同步更新 Lua 库、CLI 和导出产物。原有项目可保留轮询模式和本地存档。旧版库没有微信游戏客户端，Island 的兼容路径仅提供基础分享。

要在发布新版本前验证全部功能，可复制 Island 到独立目录，去掉副本的 `dependencies#0`，将仓库中的 `minigame/` 复制到副本根目录，使用同一份源码的 CLI。不要同时引入本地 Lua 库和标签 ZIP。原生通知扩展由构建工具暂存，不要自行放入游戏目录。

在仓库根目录执行 `npm ci`，然后在 Defold 的 Project → Bundle → Mini Game — WeChat 中将 CLI entry 指向本仓库的 `bin/defold-minigame.mjs`。填写有权限的 AppID，选择 Pure Lua + JS 或 Native Extension，保存并重新导出。工程内安装 CLI 时，在游戏的 `.defignore` 排除 `/node_modules`，避免重复加载编辑器脚本。

## 在另一个游戏中使用

启动集合放一个 `/minigame/pump.go`。每个调用组件创建一个客户端，GO 和 GUI 不互传客户端。所有回调由发起调用的组件接收。长生命周期组件适合管理广告和分享卡片。已有窗口监听器时在其中转发 `sdk.on_window_event`。

```lua
local sdk = require "minigame.sdk"

function init(self)
    self.game = sdk.wechat_game(self, {
        defaults = { title = "来挑战我的成绩", interval = 120 },
        source = "lobby", event_prefix = "runner_",
    })
    if not self.game then return end
    self.game:configure_share()
    self.game:observe(function(online) self.online = online end)
    if self.game.config.preload then self.game:preload() end
end

-- 在 UI 按钮回调中调用。奖励去重和存盘由游戏实现。
local function on_reward_click(self)
    if not self.game or self.claimed then return end
    self.game:rewarded(function(data, err)
        if err or not data or data.completed ~= true or self.claimed then return end
        self.claimed = true
    end)
end

function on_message(self, id, message, sender)
    sdk.on_message(self, id, message, sender)
end

function final(self)
    if self.game then self.game:close_overlay() end
    sdk.detach(self)
end
```

- `options.runtime` 可传已查询的 `runtime.info`。缺省自动探测，并分页读取完整能力表。非微信返回 `nil, err`。使用 `game.supported[方法名]` 判断实际接口，`game.config` 查看生效配置。
- `options.now` 可传返回秒数的时钟函数。默认使用 `os.time`。Island 传游戏前台累计秒数。区间、缓存和并发保护属于客户端实例，跨场景频控应把实例放到常驻组件。
- 高层流程使用 `done(data, err)`，立即拒绝也会回调。底层 `sdk.request` 使用 `callback(self, data, err)`，立即拒绝要检查返回的 id。解绑会丢弃未交付回调。完整签名见[自动生成的 API](API_zh.md#微信游戏客户端)，独立测试见 [scenario_game.lua](../test/lua/scenario_game.lua)。
- 调用 `game:share(image)` 触发好友分享，`game:open_page("recommend", done, recommended)` 打开推荐页，`game:show_interstitial(can_show)` 在游戏选定的自然间歇插屏。禁止以分享、推荐或授权作为游戏奖励前提。
- `game:observe(on_network, on_hide)` 每个实例只注册一次，自动关闭榜单和展示广告。网络变化只影响在线功能。按需注册，网络和前后台各占一个订阅。单个运行时最多 8 个订阅。

## 编辑器与 CLI

在微信导出窗口点 **WeChat features...**。三页依次设置分享和社群、广告和统计、扩展服务。Done 返回导出窗口后再点 Save 或 Save and Export。配置写入游戏根目录的 `minigame.export.json`，CLI 同样通过 `--config` 读取。两个消息模式共用设置。编辑过的字段覆盖 Lua 的 `defaults`。空广告位会关闭入口。涉及导出产物的开关要在导出前配置。

以下是可合并到已有 `wechat` 配置的片段。开关只注册运行时能力。项目仍需提供按钮和业务回调。

```json
{
  "wechat": {
    "messageDelivery": "polling",
    "features": {
      "share": true, "timeline": true, "recommend": true,
      "screenshot": true, "updates": true, "desktop": true,
      "ranking": true, "rank_key": "points", "rank_title": "好友积分榜",
      "recorder": false, "profile_button": false,
      "analytics": false, "preload": false, "interval": 120
    }
  }
}
```

仅填写可以公开的值。导出器拒绝未知字段、超过 3500 字节的整体配置和未成对的云环境与函数名。微信专用配置不会进入其他平台。广告位、模板、游戏圈链接和云服务由每个游戏独立配置。示例未启用支付，也不会主动发订阅消息。

## Island 的开关

未设置的字段读取 [wechat_config.lua](../example/island/island/wechat_config.lua)。这是客户端公开配置，不能放入密钥。业务代码在 [wechat.lua](../example/island/island/wechat.lua)，界面入口为「岛屿 → 微信 · 分享与推荐」。如果宿主没有任何可用入口，游戏隐藏该菜单。

|功能|设置和行为|验证要点|
|---|---|---|
|分享给朋友|设置 `title` 和可选的 `image_url`，分别配置菜单和主动分享|卡片只携带来源，点击或返回不代表转发成功。分享岛屿存档另用岛屿码|
|朋友圈|支持时单独缓存朋友圈文案，在右上角开启好友和朋友圈菜单|入口以微信实际展示为准，失败退回好友菜单|
|推荐游戏|直接使用微信给出的推荐组件常量，按需加载，复用已加载页面|连续点击不并发加载。仅在关闭事件明确带有正向状态时致谢，无奖励|
|我的小程序、隐私|按需查询收藏状态或打开平台隐私指引|用户自行添加，游戏不替用户操作|
|游戏圈|填入当前渠道提供的 `club_openlink`|开发、体验、正式版本要匹配，不能拿推荐常量替代|
|客服|启用 `customer_service` 并配置微信客服后台，或填写企业微信 `customer_corp_id` 和 `customer_url`|点击后调用，优先使用可用的小游戏客服通道|
|订阅|填写已获批的 `subscription_id`|按模板识别 accept、acceptWithAudio 和 acceptWithAlert。实际发送还要有服务端，授权不等于送达|
|激励视频|配置 `rewarded_unit` 后显示「看完广告解锁金边相框」|只有完成观看才把相框写入本地存档。关闭、超时、缺失字段、失败均不解锁|
|插屏|设置 `interstitial_unit` 后，仅在按快门再退出拍照时尝试，每次游戏启动至多一次|加载太慢或播放器不可用时跳过。正常建造和首次进入不展示|

## 复用到其他游戏

1. 启动集合只放一个 `/minigame/pump.go`。在发起调用的组件中转发 `sdk.on_message`，在 `final` 调用 `sdk.detach(self)`。已有窗口监听器时从其中转发 `sdk.on_window_event`，避免替换原处理函数。
2. 查询 `runtime.info`，确认平台为 wechat。若 `capabilitiesTruncated` 为真，继续分页查 `runtime.capabilities`。可调用不代表账号有权限或广告有填充。
3. 同步分享内容使用 `sdk.command("share.configure", card)`、`sdk.command("share.timeline", card)`。主动分享使用 `share.direct`。用 `sdk.query("lifecycle.current", {})` 的 launch 和 latest 区分冷启动与热启动，不能用回前台事件发奖。
4. 用 `sdk.create_club_page(self)` 获取 PageManager。先监听再加载，`page:load(self, openlink, callback)` 成功后调用 `page:show(self, callback)`。新接口 `page:on_event(self, event, callback)` 支持 ready、show、destroy 和 error。destroy 事件表示页面关闭，手动释放实例使用 `page:destroy(self)`。事件值只投影可选布尔 isRecommended 或数值 errCode。页面和事件分别探测，旧版本仍可尝试 load/show。
5. 激励视频用 `ads.rewarded.load` 和 `ads.rewarded.show`。区分立即拒绝与回调错误。只认 show 回调中的 `completed == true`，一个奖励只结算一次。非消耗型相框适合本地演示，有经济价值的道具需另做服务端核验和防重复结算。
6. 新增 `wx.report_event({ eventId = "stage_clear", data = { stage = 3 } })` 使用 `require "minigame.wechat"`。需先在后台配置事件。仅接受一层字符串、数字、布尔值字段。不要上报剪贴板、登录码、存档或可识别用户的数据。开启 analytics 后客户端上报带前缀的 launch、resume、click、ad_error 和 ad_complete 事件，字段仅为 source。启动来源只接受 menu、timeline、video 和 options.source。

## 扩展能力与验收

|配置|复用路径|验证和限制|
|---|---|---|
|`screenshot`|用户点击后 `sdk.request(self, "share.capture", {}, callback)`，取 `data.imageUrl` 交给下次 `game:share`|渲染后居中裁剪 5∶4，600×480。只传临时文件路径。分享须再次由玩家触发|
|`interval`、`preload`|预加载只影响激励视频。横幅、原生和插屏共享展示冷却，推荐另计|最少 60 秒。失败不补发奖励，断网仍可玩|
|`banner_unit`、`custom_unit`|`game:display_ad("banner", style, on_close)` 或 `"custom"`|按窗口安全区布局，调用 `game:close_overlay()` 释放。需真实广告位验证填充与遮挡|
|`desktop`、`profile_button`|Android 提供菜单引导。用户主动点 `profile.button` 创建的原生按钮后返回昵称和 accepted|仅引导添加桌面。昵称按钮不请求登录凭据，不保存头像或加密数据。30 秒超时，取消、解绑释放|
|`updates`|查询 `updates.state`，ready 后提示玩家，存档成功才执行 `updates.apply`|已是最新、下载中、失败、取消、存档失败都不重启|
|`recorder`|`game:toggle_recording(done)`、`game:share_recording(done)`|24 fps，60 秒上限，仍需手动停止。回放分享依赖 title 和玩家单独点击。需真机验收录制质量和中断恢复|
|`ranking`|导出时添加 `game.json.openDataContext` 和独立的 [index.js 源文件](../runtime/wechat_rank.open.js)。先查询 `rank.available`，玩家明确同意后调用 `game:rank_score(score, done)`|WebGL2。用 `rank_key` 隔离不同榜单，默认 score。每次覆盖当前值，按非负整数降序取前十。昵称和好友数据留在开放数据域。好友榜与 SDK 截图、录屏互斥。触摸关闭，需真机验证合成与授权|
|`cloud_env`、`cloud_function`|`game:read_save(done)` 与 `game:write_save(code, version, done)`|一次仅处理一份云备份。版本冲突提示用户重新读取。Island 只同步当前地图，不修改相框、任务和其他槽位|
|支付、消息|下文的服务端示例|需商户后端或获批模板，单机游戏不强制依赖|

其他标准接口见[微信接口索引](WECHAT_API.md)和[对象示例](../example/api/resource_cases.lua)。前后台、输入、声音、资源和本地存档验收见[双模式接入](WECHAT_NOTIFY_zh.md)。

## 可选服务端

[server/wechat](../server/wechat/) 独立部署，不进入小游戏包。使用微信云开发，将目录作为一个云函数安装依赖，设置环境变量 `MINIGAME_APP_ID`，配置同一个云环境名和函数名。按需要创建以下集合，禁止客户端直接读写。云函数只信任微信上下文里的 AppID 和 OpenID。

1. `minigame_saves` 每个应用和玩家对应一个文档。首写版本为 0，后续条件更新。读回的 code 为空、version 为 0 表示没有记录。存档格式由游戏决定，采用 1 至 98304 字节的 ASCII 文本，允许字母、数字、点、下划线和短横线。二进制可用无填充 Base64URL。Lua 按 3000 字节分块，不提高 4096 字节的桥接限额。游戏必须在恢复前校验内容。写超时先重读，`data.conflict` 为真时不能静默覆盖。
2. `minigame_orders` 只允许可信商户后端写入。下单和支付凭据验证由商户服务处理。调用 `payment.request` 后用 `sdk.request(self, "payment.verify", { orderId = id }, callback)` 查询。服务端匹配 `_id`、`appId`、`openId` 和 `status = "fulfilled"`，只返回履约状态。支付回调、客户端传来的金额或订单号均不能直接发货。此示例没有商户下单、验签或入账能力。
3. `minigame_notifications` 由可信业务服务在已获同意的业务事件发生时创建，唯一任务包含 `_id, openId, templateId, fields, channel, status = "pending"`。独立服务端任务调用 `require("./notify").deliver(cloud, jobId)`，默认 developer 渠道。按模板配置云调用权限。重复领取会跳过，异常保留 sending 供核查，不能盲目重复发送。客户端入口不提供发送权限。

本地回归执行 `npm run check:local`。模拟覆盖授权结果、广告结算、云端版本冲突、跨用户隔离、重复任务、开放域迟到回调和画面状态恢复。开发者工具能验证启动、菜单、截图请求和基础交互。真实广告、关系链、更新下发、云部署、支付结算和消息送达需有相应环境才可验收。

## 核对依据

- 微信[开放数据域](https://developers.weixin.qq.com/minigame/dev/guide/open-ability/open-data.html)、[录屏](https://developers.weixin.qq.com/minigame/dev/api/game-recorder/GameRecorder.start.html)、[回放分享](https://developers.weixin.qq.com/minigame/dev/api/game-recorder/wx.operateGameRecorderVideo.html)、[更新](https://developers.weixin.qq.com/minigame/dev/api/base/update/UpdateManager.applyUpdate.html)。
- 微信[订阅授权](https://developers.weixin.qq.com/minigame/dev/api/open-api/subscribe-message/wx.requestSubscribeMessage.html)、[订阅消息发送](https://developers.weixin.qq.com/minigame/dev/api-backend/subscribe-message/api_sendmessage.html)。


- 微信[好友转发](https://developers.weixin.qq.com/minigame/dev/api/share/wx.shareAppMessage.html)、[分享菜单](https://developers.weixin.qq.com/minigame/dev/api/share/wx.showShareMenu.html)和[朋友圈](https://developers.weixin.qq.com/minigame/dev/api/share/wx.onShareTimeline.html)。朋友圈有版本与平台差异。
- 微信[邀请玩家推荐](https://developers.weixin.qq.com/minigame/dev/guide/open-ability/game-evaluate.html)给出固定 openlink、回调及自愿推荐原则。[PageManager](https://developers.weixin.qq.com/minigame/dev/api/open-api/openlink/wx.createPageManager.html) 从基础库 3.6.7 开始提供，推荐事件按 3.8.6 及以上处理。[社区接入经验](https://blog.lusyoe.com/article/minigame-friend-recommend) 提醒注意触发频率和工具差异。
- 微信[激励视频实例](https://developers.weixin.qq.com/minigame/dev/api/ad/wx.createRewardedVideoAd.html)、[关闭结果](https://developers.weixin.qq.com/minigame/dev/api/ad/RewardedVideoAd.onClose.html)和[插屏](https://developers.weixin.qq.com/minigame/dev/api/ad/wx.createInterstitialAd.html)。
- 微信[客服会话](https://developers.weixin.qq.com/minigame/dev/api/open-api/customer-message/wx.openCustomerServiceConversation.html)和[自定义上报](https://developers.weixin.qq.com/minigame/dev/api/data-analysis/wx.reportEvent.html)。
