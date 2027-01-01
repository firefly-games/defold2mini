return function()
    hash = function(value) return value end
    local current, messages = "pump", {}
    msg = {
        url = function() return current end,
        post = function(url, name, data) messages[#messages + 1] = { url, name, data, current } end,
    }
    local sdk = require "minigame.sdk"
    local wx = require "minigame.wechat"
    sdk._attach()
    current = "owner"
    local owner = {}
    local info = assert(sdk.query("runtime.info", {}))
    check("payment and resource APIs retain explicit business owners", wx.request_midas_payment == nil
        and wx.create_inner_audio_context == nil and wx.get_storage_sync == nil and wx.on_show == nil)
    local received = 0
    local function update()
        current = "pump"
        sdk._update(0.1)
        current = "owner"
        for _, message in ipairs(messages) do sdk.on_message(owner, message[2], message[3], message[4]) end
        messages = {}
    end
    if info.platform == "wechat" then
        local id, err = wx.login(owner, { mode = "silent" }, function() error("invalid call delivered") end)
        check("legacy mode rejected", id == nil and err.code == "INVALID_ARGUMENT")
        id, err = wx.login(owner, false, function() error("invalid call delivered") end)
        check("false options are not replaced with an empty object", id == nil and err.code == "INVALID_ARGUMENT")
        assert(wx.login(owner, { timeout = 8000 }, function(self, result, issue)
            check("native login result", self == owner and not issue and result.code == "official-code" and result.loggedIn == nil)
            received = received + 1
        end))
        local session = assert(wx.check_session(owner, {}, function(self, result, issue)
            check("native session success has no invented valid flag", self == owner and not issue and next(result) == nil)
            received = received + 1
        end))
        require("example.api.apitest").check_delivery(owner, function(status)
            check("GO/GUI delivery helper uses the generated WeChat session contract", status == "OK / CHECKED")
            received = received + 1
        end)
        assert(wx.request_subscribe_system_message(owner, { msgTypeList = { "SYS_MSG_TYPE_INTERACTIVE" } }, function(_, result, issue)
            check("dynamic message choices reach Lua", not issue and result.SYS_MSG_TYPE_INTERACTIVE == "accept"
                and result.errMsg == nil and result.errno == nil)
            received = received + 1
        end))
        local sub = assert(wx.on_unhandled_rejection(owner, function(_, result, issue)
            check("native Error reaches Lua as a safe reason", not issue and result.reason == "native error" and result.promise == nil)
            received = received + 1
        end))
        local business = assert(sdk.subscribe(owner, "lifecycle.changed", {}, function() end))
        check("off cannot cancel a request", not wx.off_memory_warning(owner, session))
        check("off cannot cancel a business subscription", not wx.off_memory_warning(owner, business))
        check("off cannot cancel another native event", not wx.off_memory_warning(owner, sub))
        check("off checks instance", not wx.off_unhandled_rejection({}, sub))
        assert(sdk.stop(owner, business))
        sleep(-1)
        update()
        check_equal("all native results delivered", received, 5)
        assert(wx.off_unhandled_rejection(owner, sub))
        assert(wx.off_unhandled_rejection(owner, sub))
    else
        for _, api in ipairs({ wx.login, wx.check_session, wx.show_toast }) do
            local id, err = api(owner, {}, function() error("foreign platform delivered") end)
            check("WeChat request rejected on another platform", id == nil and err.code == "UNSUPPORTED")
        end
        local device, err = wx.get_device_info()
        check("WeChat query rejected on another platform", device == nil and err.code == "UNSUPPORTED")
        local sub = assert(sdk.subscribe(owner, "lifecycle.changed", {}, function() received = received + 1 end))
        local ok, issue = wx.off_network_status_change(owner, sub)
        check("foreign off cannot stop a business subscription", not ok and issue.code == "UNSUPPORTED")
        sleep(-1)
        update()
        check("business subscription stays active", received > 0)
    end
    sdk.detach(owner)
    current = "pump"
    sdk._shutdown()
end
