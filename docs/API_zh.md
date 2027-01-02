# Lua SDK 参考

<!-- 本文件由 scripts/generate_api_docs.mjs 根据 Lua SDK 注释生成，不要手工修改。 -->

ABI 2 提供 18 个 Lua 函数，用于调用小游戏服务、管理组件回调和加载内容。

```lua
local sdk = require "minigame.sdk"
```

用 runtime.info 检查能力摘要；capabilitiesTruncated 为 true 时，用 runtime.capabilities 分页读取完整列表。异步调用需要唯一的 pump.go，转发 on_message 并在 final 中 detach。

同步查询返回数据，命令返回成功标记，失败时附错误表。异步请求和订阅受理时返回编号，失败时返回 nil 和错误表。回调在发起调用的组件中执行，签名为 callback(self, data, err)。

## 服务与组件

### `sdk.wechat_game(self, options)`

为当前组件创建微信游戏客户端。选项、生命周期和调用示例见 docs/WECHAT_OFFLINE_zh.md。

### `sdk.query(method, args)`

立即读取服务结果。false 也是有效结果，用 err 判断是否失败。

### `sdk.command(method, args)`

执行同步服务命令。成功只表示命令已受理。

### `sdk.request(self, method, args, callback)`

发起一次请求，在发起请求的组件中转发 on_message 以接收结果。

### `sdk.subscribe(self, method, args, callback)`

在接收事件的组件中订阅。保存返回的编号，可提前停止投递。

### `sdk.stop(self, id)`

丢弃该编号已排队的回调。宿主操作可能仍在执行。

### `sdk.load_content(self, name, callback)`

申请已声明的 ZIP，pump 确认挂载后回调。

### `sdk.unload_content(self, name)`

先卸载依赖的场景，再释放本组件对 ZIP 的使用权。

### `sdk.create_audio(self, options)`

创建宿主音频实例。播放包内素材时，options.src 填素材路径。

### `sdk.create_banner(self, options)`

用 options.adUnitId 和 options.style 创建横幅广告。

### `sdk.create_custom_ad(self, options)`

用 options.adUnitId 和 options.style 创建自定义广告。

### `sdk.create_interstitial(self, options)`

用 options.adUnitId 创建插屏广告。

### `sdk.create_splash(self, options)`

用 options.adUnitId 创建开屏广告，需宿主支持这一广告类型。

### `sdk.create_club_button(self, options)`

创建微信游戏圈按钮，options 中传入按钮类型和布局。

### `sdk.create_club_page(self, options)`

创建微信开放页面管理器，用于推荐组件或游戏圈。加载时传入 openlink。

### `sdk.detach(self)`

在组件 final 中停止投递并释放本组件的资源。

### `sdk.on_message(self, message_id, message, sender)`

在接收组件的 on_message 里转交。SDK 消息返回 true，过期票据也会被消费。

### `sdk.on_window_event(self, event)`

可选。由游戏已有的窗口监听器成对转发失焦和恢复焦点事件。失焦时暂停轮询，恢复后在首次可用更新检查待处理任务。无返回值，SDK 不会注册窗口监听器。

## 宿主对象

每类句柄只提供适用的方法。跨类型访问无关方法会得到 `nil`。`object` 表示多个类型共用的签名，具体适用范围见方法说明。宿主缺少对应能力时，调用仍可能返回 `UNSUPPORTED`。

把创建时的 self 传给对象方法。宿主支持的方法随资源类型而异。在 final 中调用 sdk.detach。on_* 方法返回订阅编号，可用 sdk.stop 停止投递。

### `object:destroy(owner, callback)`

返回 accepted、err。BUSY 保留原状态。受理后立即停止对象操作和事件，原生释放由 JS 跟进到完成。重复调用共享在途任务，无需轮询。可选 callback(owner, data, err) 报告最终结果。收到 HOST_ERROR 可用原句柄显式重试。detach 只取消通知。无人接收时，框架仅对 Promise 明确拒绝补一次清理。OUTCOME_UNKNOWN 会禁用句柄的普通操作，不可自动重放结果不明的销毁。

### `object:show(owner, callback)`

请求展示广告或游戏圈页面，返回请求编号。

### `object:hide(owner)`

同步隐藏横幅广告、开屏广告或游戏圈按钮。

### `object:load(owner, callback)`

请求加载插屏或开屏广告，返回请求编号。

### `object:style(owner, style)`

更新横幅广告、自定义广告或游戏圈按钮的指定布局字段。未传字段保留原值。

### `object:get_style(owner)`

读取横幅广告、自定义广告或游戏圈按钮的布局快照。

### `object:on_error(owner, callback)`

监听音频或广告的宿主错误。事件可能带有 errCode。

### `object:on_load(owner, callback)`

监听宿主发出的广告加载事件。

### `object:on_close(owner, callback)`

监听自定义、插屏或开屏广告关闭。事件可能带有 isEnded。

### `audio:play(owner)`

开始播放音频。

### `audio:pause(owner)`

在当前位置暂停音频。

### `audio:stop(owner)`

停止播放音频。

### `audio:seek(owner, seconds)`

跳转到距音频开头指定秒数的位置。

### `audio:set_volume(owner, volume)`

设置 0 到 1 的音量。

### `audio:get_volume(owner)`

读取宿主的当前音量。0 是有效结果。

### `audio:set_loop(owner, loop)`

传 true 循环播放，传 false 只播放一次。

### `audio:on_play(owner, callback)`

监听宿主报告音频已开始播放。

### `audio:on_pause(owner, callback)`

监听宿主报告音频已暂停。

### `audio:on_ended(owner, callback)`

监听播放结束。主动停止对应 on_stop。

### `audio:on_canplay(owner, callback)`

监听宿主报告音频已可播放。

### `audio:on_stop(owner, callback)`

监听宿主报告音频已停止。

### `banner_ad:on_resize(owner, callback)`

监听横幅广告尺寸变化。事件可能带有 width 和 height。

### `custom_ad:hide(owner, callback)`

请求隐藏自定义广告，完成时触发回调。

### `custom_ad:is_show(owner)`

读取自定义广告是否可见。false 是有效结果。

### `custom_ad:on_hide(owner, callback)`

监听宿主发出的自定义广告隐藏事件。

### `club_button:show(owner)`

同步显示游戏圈按钮。

### `club_button:on_tap(owner, callback)`

监听游戏圈按钮点击。

### `club_page:load(owner, openlink, callback)`

请求加载 openlink 指定的微信开放页面，返回请求编号。

### `club_page:on_event(owner, event, callback)`

监听 ready、show、destroy 或 error。推荐组件关闭时可能返回 isRecommended。

## 微信游戏客户端

通过 `local game = sdk.wechat_game(self, options)` 创建。完成回调为 `done(data, err)`，立即拒绝时也会调用。先检查 err。

### `game:report(event, source)`

开启统计后上报预定义事件。请勿传身份信息和存档内容。

### `game:observe(on_network, on_hide)`

监听网络和可见性变化。on_network 收到联网标记，隐藏时关闭浮层。每个实例只注册一次。

### `game:configure_share()`

初始化菜单分享与朋友圈卡片，创建实例后调用一次。

### `game:share(image)`

由玩家点击触发分享，可传临时图片路径替换卡片封面。返回成功只代表调用已受理。

### `game:subscribe_message(done)`

请求授权配置的订阅模板。用 data.accepted 判断是否同意。

### `game:toggle_recording(done)`

按当前状态开始或停止录屏，检查 data.state 是否为 recording 或 ready。

### `game:share_recording(done)`

在玩家单独点击时打开回放分享面板。

### `game:open_page(key, done, recommended)`

传 recommend 或 club 打开页面。包含冷却和并发保护，仅在关闭事件确认推荐时调用 recommended。

### `game:preload()`

预加载激励视频，不自动播放，已有缓存或请求时跳过。

### `game:rewarded(done)`

播放激励广告。仅当 data.completed == true 时由游戏幂等发奖。

### `game:show_interstitial(can_show)`

在自然间歇加载插屏。展示前再次检查可选的 can_show 条件，加载超时跳过。

### `game:close_overlay()`

关闭好友榜和展示广告，在 detach 前调用。

### `game:display_ad(kind, style, on_close)`

传 banner 或 custom 和微信样式，返回受理标记。宿主关闭或报错时 on_close 接收可选的错误表。

### `game:rank_score(value, done)`

取得明确同意后上传非负整数成绩并打开好友榜。

### `game:read_save(done)`

读取云存档 data.code 与 data.version。版本为零表示尚无存档。

### `game:write_save(code, version, done)`

按最近读取的版本写入可移植文本。遇到 data.conflict 应先解决冲突。
