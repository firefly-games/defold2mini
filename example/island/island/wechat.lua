-- Only the game GO owns requests and resources. The HUD sends actions by key.
local sdk = require "minigame.sdk"
local wx = require "minigame.wechat"
local app = require "island.app"
local defaults = require "island.wechat_config"
local services = require "island.wechat_services"
local M = {}

local function configured(s)
    return type(s) == "string" and s:find("%S") ~= nil
end

local function unavailable()
    app.say("微信暂时无法打开，请稍后再试")
end

local function reward(self)
    if app.gold_frame then return end
    self.wechat:rewarded(function(result, err)
        if err then return app.say("视频暂不可用，请稍后再试") end
        if not result or result.completed ~= true then return app.say("未看完视频，未解锁相框") end
        if not app.gold_frame then
            app.gold_frame = true
            self.store.gold_frame = true
            self.save_in = 0
            app.say("已解锁金边相框，去拍照试试吧")
        end
    end)
end

function M.after_photo(self)
    local game = self.wechat
    if not game or not game.show_interstitial or game.photo_ad then return end
    game.photo_ad = game:show_interstitial(function() return not app.photo and not app.profile_button end)
end

local function request(self, method, args, done)
    local id = method(self, args, function(_, data, err)
        if err then return unavailable() end
        if done then done(data) end
    end)
    if not id then unavailable() end
end

function M.init(self)
    app.wechat_actions = nil
    self.wechat = nil
    app.gold_frame = self.store.gold_frame == true
    if not self.runtime or self.runtime.platform ~= "wechat" then return end
    -- v0.5.0 ships without the optional game workflows. Keep basic sharing on that tag.
    if not sdk.wechat_game then
        local function share() sdk.command("share.direct", { title = defaults.title, query = "from=island" }) end
        if defaults.share and self.runtime.sharing and self.runtime.sharing.direct then
            self.wechat = { actions = { share = share } }
            app.wechat_actions = { { key = "share", label = "分享给朋友" } }
        end
        return
    end
    local state = sdk.wechat_game(self, { runtime = self.runtime, defaults = defaults, now = function() return app.now end,
        source = "island", event_prefix = "island_" })
    if not state then return end
    local config, supported = state.config, state.supported
    self.wechat, state.actions = state, {}
    local list = {}
    local function add(key, label, run)
        list[#list + 1] = { key = key, label = label }
        state.actions[key] = run
    end
    state:configure_share()
    if config.share and supported["share.direct"] then
        add("share", "分享给朋友", function()
            if not state:share(state.picture) then unavailable() end
        end)
        if supported["share.capture"] then
            add("capture", "制作分享封面", function()
                local id = sdk.request(self, "share.capture", {}, function(_, result, err)
                    if err then return unavailable() end
                    state.picture = result.imageUrl
                    app.say("封面已准备好，请点分享给朋友")
                end)
                if not id then unavailable() end
            end)
        end
    end
    if supported["club.page.create"] then
        local function opened(_, err)
            if err then app.say(err.code == "BUSY" and "请稍后再试" or "微信暂时无法打开，请稍后再试") end
        end
        if config.recommend then
            add("recommend", "推荐这款游戏", function()
                state:open_page("recommend", opened, function() app.say("谢谢你的推荐！") end)
            end)
        end
        if configured(config.club_openlink) then
            add("club", "游戏圈", function() state:open_page("club", opened) end)
        end
    end
    if supported["wx.checkIsAddedToMyMiniProgram"] then
        add("favorite", "添加到我的小程序", function()
            request(self, wx.check_is_added_to_my_mini_program, {}, function(data)
                app.say(data.added and "已添加到我的小程序" or "点右上角菜单，添加到我的小程序", 4)
            end)
        end)
    end
    if supported["wx.openPrivacyContract"] then
        add("privacy", "隐私保护指引", function() request(self, wx.open_privacy_contract, {}) end)
    end
    if config.customer_service and wx.open_customer_service_conversation and supported["wx.openCustomerServiceConversation"] then
        add("support", "联系客服", function() request(self, wx.open_customer_service_conversation, { sessionFrom = "island" }) end)
    elseif configured(config.customer_corp_id) and configured(config.customer_url) and supported["wx.openCustomerServiceChat"] then
        add("support", "联系客服", function()
            request(self, wx.open_customer_service_chat, { corpId = config.customer_corp_id, extInfo = { url = config.customer_url } })
        end)
    end
    local template = config.subscription_id
    if configured(template) and supported["wx.requestSubscribeMessage"] then
        add("subscribe", "订阅消息", function()
            state:subscribe_message(function(data, err)
                if err then return unavailable() end
                app.say(data.accepted and "已同意订阅" or "未订阅消息")
            end)
        end)
    end
    if configured(config.rewarded_unit) and supported["ads.rewarded.load"] and supported["ads.rewarded.show"] then
        add("reward", "看完广告解锁金边相框", function() reward(self) end)
    end
    local function preload()
        if config.preload and not app.gold_frame and state.actions.reward then state:preload() end
    end
    state:observe(function(online)
        if online then preload() else app.say("网络已断开，仍可离线建岛") end
    end, function() services.close(self) end)
    services.install(self, config, supported, add)
    preload()
    if #list > 0 then app.wechat_actions = list end
end

function M.run(self, key)
    if key == "close" then return services.close(self) end
    if not self.wechat or self.wechat.opening or self.wechat.watching then return end
    local action = self.wechat.actions[key]
    if action then
        if self.wechat.offline and key ~= "desktop" and key ~= "capture" and key ~= "record" then
            return app.say("请在联网后再试")
        end
        if self.wechat.report then self.wechat:report("click", key) end
        action()
    end
end

M.close = services.close

return M
