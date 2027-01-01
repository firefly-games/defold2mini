local sdk = require "minigame.sdk"
local config = require "example.api.test_config"
local M = {}

-- Check one useful field per automatic read. Zero and false are valid host values.
local function battery(data)
    return type(data.level) == "number" and type(data.isCharging) == "boolean"
end

local automatic = {
    getAppBaseInfo = function(data) return type(data.SDKVersion) == "string" end,
    getBatteryInfo = battery,
    getBatteryInfoSync = battery,
    getDeviceInfo = function(data) return type(data.platform) == "string" end,
    getNetworkType = function(data) return type(data.networkType) == "string" end,
    getSystemSetting = function(data) return type(data.wifiEnabled) == "boolean" end,
    getWindowInfo = function(data) return type(data.windowWidth) == "number" and data.windowWidth > 0 end,
}

local function failed(done, issue)
    done(issue.code == "UNSUPPORTED" and "skip" or "fail", issue.code)
end

local function finish(entry, done, data, issue)
    if issue then return failed(done, issue) end
    if entry.auto then
        local validate = automatic[entry.name]
        if not validate or type(data) ~= "table" or not validate(data) then
            return done("fail", "unexpected response")
        end
        return done("pass", "response checked")
    end
    done("pass", "completed; values are not logged")
end

local function stop(owner, name, method)
    local stopped, issue = method(owner, owner.wechat_subscriptions[name])
    -- A different component or event cannot stop the active listener.
    if stopped or (issue.code ~= "FORBIDDEN" and issue.code ~= "UNSUPPORTED") then
        owner.wechat_subscriptions[name] = nil
    end
    return stopped, issue
end

--- End manual listeners before Run all replaces their result handlers.
function M.stop_all(owner)
    for name in pairs(owner.wechat_subscriptions or {}) do
        local stopped, issue = stop(owner, name, sdk.stop)
        if not stopped then return false, issue end
    end
    return true
end

--- Run one generated example. An active listener can be stopped even after its test arguments change.
function M.run(entry, done, owner)
    local name = entry.name
    if entry.stop and owner.wechat_subscriptions and owner.wechat_subscriptions[name] then
        local stopped, issue = stop(owner, name, entry.stop)
        if not stopped then return done("fail", issue.code) end
        return done("pass", "stopped")
    end
    local args = (config.wechat_api_arguments or {})[name]
    if args == nil and not entry.auto then
        return done("skip", "configure wechat_api_arguments before this manual test")
    end
    if args ~= nil and type(args) ~= "table" then return done("fail", "INVALID_ARGUMENT") end
    if entry.query then
        return finish(entry, done, entry.query(args))
    elseif entry.command then
        local accepted, issue = entry.command(args)
        if not accepted then return failed(done, issue) end
        return done("info", "accepted; no completion notification")
    elseif entry.request then
        local id, issue = entry.request(owner, args, function(_, data, err)
            finish(entry, done, data, err)
        end)
        if not id then failed(done, issue) end
        return
    end

    owner.wechat_subscriptions = owner.wechat_subscriptions or {}
    local id, issue = entry.subscribe(owner, function(self, _, err)
        if err then
            self.wechat_subscriptions[name] = nil
            return failed(done, err)
        end
        done("pass", "event received")
    end)
    if not id then return failed(done, issue) end
    owner.wechat_subscriptions[name] = id
    done("info", "listening; tap again to stop")
end

return M
