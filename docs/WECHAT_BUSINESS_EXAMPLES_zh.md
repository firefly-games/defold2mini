# 微信接口的业务调用样例

完整游戏的分享、推荐、客服、激励视频和插屏接入见[单机游戏接入微信小游戏](WECHAT_OFFLINE_zh.md)。

以下使用当前 `minigame.wechat` 的 Lua 契约。函数名为 snake_case；生成接口的参数字段沿用微信命名。
wx 原生接口统一使用官方契约：login 返回 {code}，check_session 成功返回空对象。
存储隔离、分享配置、支付订单与 SDK Object 属于独立业务能力，使用 minigame.sdk，不在 wx 下伪装原生接口。
四个 review 问题已修复并补回归；异常 Promise 事件仅返回有界 reason，系统订阅保留动态键，结果不透传 errMsg/errno。

## 公共接入

启动集合放置唯一的 `/minigame/pump.go`。每个发起异步调用的 script / gui_script 都要转发消息并在 final 解绑。

```lua
local sdk = require "minigame.sdk"
local wx = require "minigame.wechat"

-- 同时处理立即拒绝和异步失败，业务回调统一检查 err。
local function request(self, api, args, callback)
    if not self.is_wechat then
        callback(self, nil, { code = "UNSUPPORTED" })
        return nil
    end
    local id, err = api(self, args, callback)
    if not id then callback(self, nil, err) end
    return id
end

function init(self)
    local info, err = sdk.query("runtime.info", {})
    self.is_wechat = info ~= nil and info.platform == "wechat"
    if err then self.platform_error = err.code end
    -- 在此按需发起下面的读取或监听；登录、提示和写入由业务动作触发。
end

function on_message(self, message_id, message, sender)
    if sdk.on_message(self, message_id, message, sender) then return end
    -- 继续处理自己的业务消息。
end

function final(self)
    sdk.detach(self)
end
```

下面的局部函数放在同一组件中，并在使用它们的 init / on_message / on_input 定义前声明。

## 1. 同步读取设备与隔离业务存储

```lua
local function read_preferences(self)
    if not self.is_wechat then return end

    local device, err = wx.get_device_info()
    if err then
        self.device_error = err.code
    else
        self.device_model = device.model
        self.device_platform = device.platform
    end

    local setting, issue = sdk.query("storage.get", { key = "sound_enabled" })
    if issue then
        self.settings_error = issue.code
    else
        -- found 区分未写入和有效的 false。
        self.sound_enabled = not setting.found or setting.value == true
    end
end

local function set_sound_enabled(self, enabled)
    if not self.is_wechat then return end
    local ok, err = sdk.command("storage.set", { key = "sound_enabled", value = enabled })
    if not ok then
        self.settings_error = err.code
        return
    end
    self.sound_enabled = enabled
end
```

同步接口直接返回 `value, err` 或 `ok, err`。存储使用 SDK 隔离键，值支持字符串、布尔和有限数字，并非原生任意对象存储。

## 2. 检查微信会话，按业务动作获取登录 code

```lua
local function sign_in(self)
    request(self, wx.login, { timeout = 8000 }, function(owner, result, err)
        if err then
            owner.auth_error = err.code
            return
        end
        if type(result.code) ~= "string" or result.code == "" then
            owner.auth_error = "NO_LOGIN_CODE"
            return
        end
        owner.auth_error = nil
        owner.login_code = result.code
        -- 此处把 code 交给你的服务端换业务登录态。
        -- 不打印、不持久化 code；取得 code 不代表服务端已认证。
    end)
end

local function ensure_session(self)
    request(self, wx.check_session, {}, function(owner, result, err)
        if err then
            owner.auth_error = err.code
            return
        end
        owner.auth_error = nil
        owner.wechat_session_checked = true
    end)
end
```

从登录按钮调用 sign_in；已有微信会话时可用 ensure_session 检查。check_session 成功不返回 valid 字段，失败按 err 处理，不将所有 HOST_ERROR 当作确定过期。微信会话有效也不代表你的业务服务端会话仍有效。
立即返回的 id 只表示请求被受理，最终结果在回调里；HOST_ERROR 不等于会话过期。

## 3. 读取网络状态，并监听后续变化

```lua
local function watch_network(self)
    if not self.is_wechat then return end
    if self.network_listener then return end

    request(self, wx.get_network_type, {}, function(owner, result, err)
        if err then
            owner.network_error = err.code
            return
        end
        owner.network_type = result.networkType
        owner.online = result.networkType ~= "none"
    end)

    local id, err = wx.on_network_status_change(self, function(owner, result, issue)
        if issue then
            owner.network_error = issue.code
            owner.network_listener = nil
            return
        end
        owner.online = result.isConnected
        owner.network_type = result.networkType
        -- 据此更新断网提示；是否重试具体请求由业务决定。
    end)
    if not id then
        self.network_error = err.code
        return
    end
    self.network_listener = id
end

local function stop_watching_network(self)
    if not self.network_listener then return end
    local ok, err = wx.off_network_status_change(self, self.network_listener)
    if not ok then
        self.network_error = err.code
        return
    end
    self.network_listener = nil
end
```

只需在组件 final 调用 sdk.detach，就会释放该组件的订阅；若业务提前停止监听，使用上述 off 方法。

## 4. 点击操作后的 Toast 与云端进度写入

```lua
local function show_saved(self)
    request(self, wx.show_toast, { title = "已保存", icon = "success" },
        function(owner, _, err)
            if err then owner.toast_error = err.code end
        end)
end

local function save_cloud_progress(self)
    local level = self.level
    request(self, wx.set_user_cloud_storage, {
        KVDataList = { { key = "progress", value = tostring(level) } },
    }, function(owner, _, err)
        if err then
            owner.cloud_error = err.code
            -- OUTCOME_UNKNOWN 表示可能已经写入，先读取核对，不能当作确定失败反复写。
            owner.cloud_needs_verification = err.code == "OUTCOME_UNKNOWN"
            return
        end
        owner.cloud_error = nil
        owner.cloud_needs_verification = false
        owner.cloud_saved_level = level
        show_saved(owner)
    end)
end
```

从明确的保存业务动作调用 save_cloud_progress。KVDataList 的 value 为字符串。stop / detach 停止回调投递，不保证撤销已经发起的云端写入。

完整接口及未适配项见 [WECHAT_API.md](WECHAT_API.md)。
