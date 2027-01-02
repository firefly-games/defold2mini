-- Opt-in Island services. Only the game component owns native objects and callbacks.
local sdk = require "minigame.sdk"
local wx = require "minigame.wechat"
local app = require "island.app"
local world = require "island.world"
local M = {}

local function confirm(self, text, done)
    local id = wx.show_modal(self, { title = "岛屿", content = text }, function(_, data, err)
        done(not err and data and data.confirm == true)
    end)
    if not id then done(false) end
end

local function sync(self, upload)
    local state, slot = self.wechat, app.slot
    if state.syncing then return app.say("正在同步") end
    state.syncing = true
    local function finish(text)
        state.syncing = false
        if text then app.say(text) end
    end
    local function fail() finish("同步失败，请稍后再试") end
    state:read_save(function(result, err)
        if err or app.slot ~= slot then return fail() end
        if not upload and result.code == "" then return finish("还没有云端岛屿") end
        confirm(self, upload and "用当前岛屿覆盖云端唯一的备份？只同步地图。" or "用云端地图替换当前岛屿？可以撤销。",
            function(ok)
                if not ok or app.slot ~= slot then return finish() end
                if upload then
                    state:write_save(world.to_code(self.w), result.version, function(data, issue)
                        if issue then return fail() end
                        finish(data.conflict and "云端已变化，请重新确认" or "已备份当前岛屿")
                    end)
                else
                    finish()
                    app.send({ type = "cloud_restore", slot = slot, code = result.code })
                end
            end)
    end)
end

function M.close(self)
    app.rank, app.display_ad, app.profile_button = false, false, false
    local state = self.wechat
    if state and state.profile then
        sdk.stop(self, state.profile)
        state.profile = nil
    end
    if state and state.close_overlay then state:close_overlay() end
end

local function display(self, kind)
    local screen = wx.get_window_info()
    if not screen then return end
    local safe = screen.safeArea or { left = 0, top = 0, width = screen.windowWidth }
    local width = math.min(safe.width, 320)
    local style = { left = safe.left + (safe.width - width) / 2, top = safe.top + 52, width = width }
    app.display_ad = self.wechat:display_ad(kind, style, function(err)
        app.display_ad = false
        if err then app.say("广告暂不可用") end
    end)
    app.say(app.display_ad and "轻触游戏区域关闭广告" or "广告暂不可用")
end

function M.install(self, config, supported, add)
    local state = self.wechat
    if config.desktop and supported["wx.getDeviceInfo"] then
        local device = wx.get_device_info()
        if device and device.platform == "android" then
            add("desktop", "添加到桌面", function() app.say("点右上角菜单，选择添加到桌面。如无此项可收藏", 5) end)
        end
    end
    if supported["updates.state"] and supported["wx.showModal"] then
        add("update", "检查更新", function()
            local info = sdk.query("updates.state", {})
            if not info or info.state == "failed" then return app.say("更新暂不可用") end
            if info.state == "current" then return app.say("已经是最新版本") end
            if info.state ~= "ready" then return app.say("正在检查或下载更新") end
            confirm(self, "保存并重启以应用新版本？", function(ok)
                if ok then app.send({ type = "apply_update" }) end
            end)
        end)
    end
    if supported["profile.button"] and supported["wx.getWindowInfo"] then
        add("profile", "微信昵称授权", function()
            local view = wx.get_window_info()
            if not view then return end
            local pos = { left = (view.windowWidth - 180) / 2, top = view.windowHeight / 2 - 22 }
            state.profile = sdk.request(self, "profile.button", pos, function(_, result)
                state.profile, app.profile_button = nil, false
                app.say(result and result.accepted and "已读取昵称，本次不保存" or "未读取昵称")
            end)
            app.profile_button = state.profile ~= nil
            if not state.profile then app.say("暂时无法打开") end
        end)
    end
    if supported["record.start"] then
        add("record", "开始或结束录屏", function()
            state:toggle_recording(function(data, err)
                if err then return app.say("录屏暂不可用") end
                app.say(data.state == "ready" and "录屏完成，可分享回放" or "录屏中，再点一次结束")
            end)
        end)
    end
    if supported["record.share"] and config.share then
        add("video", "分享回放", function()
            state:share_recording(function(_, err)
                if err then app.say(err.code == "NOT_READY" and "请先完成录屏" or "未分享回放") end
            end)
        end)
    end
    if supported["rank.show"] and supported["wx.setUserCloudStorage"] and supported["wx.showModal"] then
        add("rank", "好友等级榜", function()
            if not sdk.query("rank.available", {}) then return app.say("录屏中或设备不支持好友榜") end
            confirm(self, "是否将当前等级上传到微信，并读取好友昵称和等级展示好友榜？", function(ok)
                if not ok then return end
                state:rank_score(app.level, function(shown)
                    if not shown then return app.say("好友榜暂不可用") end
                    app.rank = true
                end)
            end)
        end)
    end
    if supported["cloud.read"] and supported["wx.showModal"] then
        add("backup", "备份到云端", function() sync(self, true) end)
        add("restore", "恢复云端地图", function() sync(self, false) end)
    end
    if config.banner_unit ~= "" and supported["ads.banner.create"] and supported["wx.getWindowInfo"] then
        add("banner", "展示横幅广告", function() display(self, "banner") end)
    end
    if config.custom_unit ~= "" and supported["ads.custom.create"] and supported["wx.getWindowInfo"] then
        add("custom", "展示原生广告", function() display(self, "custom") end)
    end
end

return M
