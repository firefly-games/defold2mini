# Lua SDK 参考

<!-- 本文件由 scripts/generate_api_docs.mjs 根据 minigame/sdk.lua 的注释生成，不要手工修改。 -->

ABI 2 模块提供 16 个函数。异步受理失败返回 nil 和错误表。受理成功后在原组件调用 callback(self, result, err)。

```lua
local sdk = require "minigame.sdk"
```

用 runtime.info 检查能力。异步调用需要唯一的 pump.go，转发 on_message 并在 final 中 detach。

## 服务与组件

### `sdk.query(method, args)`

同步查询已登记的服务，返回数据或 nil 和错误表。

### `sdk.command(method, args)`

执行同步命令，检查成功标记和错误表。

### `sdk.request(self, method, args, callback)`

发起异步请求，返回请求编号或 nil 和错误表。

### `sdk.subscribe(self, method, args, callback)`

订阅服务事件，返回订阅编号或 nil 和错误表。

### `sdk.stop(self, id)`

由原组件停止请求或订阅，不能撤销已发生的宿主操作。

### `sdk.load_content(self, name, callback)`

获取内容并在确认挂载后回调。

### `sdk.unload_content(self, name)`

在依赖场景卸载后释放本组件对内容的引用。

### `sdk.create_audio(self, options)`

创建宿主音频，src 指向包内资源。

### `sdk.create_banner(self, options)`

创建横幅广告。

### `sdk.create_custom_ad(self, options)`

创建自定义广告。

### `sdk.create_interstitial(self, options)`

创建插屏广告。

### `sdk.create_splash(self, options)`

创建开屏广告。

### `sdk.create_club_button(self, options)`

创建游戏圈按钮。

### `sdk.create_club_page(self, options)`

创建游戏圈页面。

### `sdk.detach(self)`

停止本组件的投递并释放资源，在 final 调用。

### `sdk.on_message(self, message_id, message, sender)`

在原组件转交消息并消费属于自己的票据。

## 宿主对象

用创建时的 self 操作对象。按资源种类使用相应方法，离开场景时释放。

### `object:destroy(owner)`

由原组件销毁资源。

### `object:play(owner)`

播放音频。

### `object:pause(owner)`

暂停音频。

### `object:stop(owner)`

停止音频。

### `object:seek(owner, seconds)`

跳转到指定秒数。

### `object:set_volume(owner, volume)`

设置音量。

### `object:get_volume(owner)`

读取当前组件所持音频实例的音量。

### `object:set_loop(owner, loop)`

切换循环播放。

### `object:get_style(owner)`

读取样式。

### `object:is_show(owner)`

查询可见性。

### `object:on_hide(owner, callback)`

订阅隐藏事件。

### `object:hide(owner, callback)`

请求隐藏。

### `object:style(owner, style)`

更新样式。

### `object:show(owner, callback)`

请求显示。

### `object:load(owner, openlink, callback)`

加载指定链接。

### `object:on_play(owner, callback)`

订阅播放事件。

### `object:on_pause(owner, callback)`

订阅暂停事件。

### `object:on_ended(owner, callback)`

订阅自然播放结束。

### `object:on_error(owner, callback)`

订阅错误。

### `object:on_canplay(owner, callback)`

订阅音频可播放事件。

### `object:on_stop(owner, callback)`

订阅停止事件。

### `object:on_load(owner, callback)`

订阅加载完成事件。

### `object:on_resize(owner, callback)`

订阅尺寸变化。

### `object:on_close(owner, callback)`

订阅关闭事件。

### `object:on_tap(owner, callback)`

订阅点击事件。
