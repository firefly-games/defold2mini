-- Exercise the game's decisions. The runtime tests cover native binding and the transport.
local app = require "island.app"
local config = require "island.wechat_config"
local sdk, wx = {}, {}
package.path = package.path .. ";../../?.lua"
local workflows = require "minigame.internal.wechat_game"
function sdk.wechat_game(owner, options) return workflows.new(sdk, owner, options) end
package.loaded["minigame.sdk"], package.loaded["minigame.wechat"] = sdk, wx
local game = require "island.wechat"

return function(check)
    local owner = { store = {}, runtime = { platform = "douyin" } }
    game.init(owner)
    check("other hosts have no WeChat entries", app.wechat_actions == nil)
    local cards, calls, pending = {}, {}, {}
    function sdk.command(method, args)
        cards[method] = args
        return true
    end
    function sdk.request(self, method, args, callback)
        if method == "wx.showShareMenu" then wx.show_share_menu(self, args, callback) return 1 end
        assert(self == owner and args.adUnitId == "unit")
        calls[#calls + 1] = method
        pending[method] = callback
        return #calls
    end
    function wx.show_share_menu(self, args, callback)
        check("friend and timeline menus", args.menus[1] == "shareAppMessage" and args.menus[2] == "shareTimeline")
        callback(self, {})
    end
    owner.runtime = { platform = "wechat", capabilities = {
        "share.configure", "share.timeline", "share.direct", "wx.showShareMenu", "club.page.create",
        "ads.rewarded.load", "ads.rewarded.show", "ads.interstitial.create",
    } }
    game.init(owner)
    game.run(owner, "share")
    check("separate share sources", cards["share.configure"].query == "from=menu"
        and cards["share.timeline"].query == "from=timeline" and cards["share.direct"].query == "from=island")
    game.run(owner, "reward")
    game.after_photo(owner)
    check("no unconfigured ad or club page", #calls == 0 and #app.wechat_actions == 2)

    local page, loads, shows, destroyed = {}, 0, 0, 0
    function sdk.create_club_page() return page end
    function page:load(self, link, callback)
        assert(link ~= "")
        loads = loads + 1
        pending.load = callback
        return 1
    end
    function page:show(self, callback)
        shows = shows + 1
        callback(self, {})
        return 2
    end
    function page:destroy() destroyed = destroyed + 1 end
    game.run(owner, "recommend")
    game.run(owner, "recommend")
    check("page loads once and awaits success", loads == 1 and shows == 0)
    pending.load(owner, nil, {code = "HOST_ERROR"})
    check("failed load releases the page", destroyed == 1 and shows == 0)
    app.now = app.now + 4
    game.run(owner, "recommend")
    pending.load(owner, {})
    app.now = app.now + 2
    game.run(owner, "recommend")
    check("recommendation cooldown", shows == 1)
    app.now = app.now + config.interval
    game.run(owner, "recommend")
    check("0.5.0 show reuses loaded page without rewarding", loads == 2 and shows == 2 and not app.gold_frame)

    config.rewarded_unit, config.interstitial_unit = "unit", "break"
    game.init(owner)
    local function watch(result, issue)
        game.run(owner, "reward")
        game.run(owner, "reward")
        pending["ads.rewarded.load"](owner, { loaded = true })
        pending["ads.rewarded.show"](owner, result, issue)
    end
    watch({ completed = false })
    watch(nil, { code = "TIMEOUT" })
    watch({})
    check("early close, timeout and missing result never grant", #calls == 6 and not owner.store.gold_frame)
    watch({ completed = true })
    game.run(owner, "reward")
    check("grant once and schedule save", #calls == 8 and owner.store.gold_frame and app.gold_frame and owner.save_in == 0)
    local ad, count, released = {}, 0, 0
    function sdk.create_interstitial(self, options)
        assert(options.adUnitId == "break")
        count = count + 1
        return ad
    end
    function ad:on_close(self, callback) pending.closed = callback return 1 end
    function ad:load(self, callback) callback(self, {}) return 2 end
    function ad:show(self, callback) pending.shown = true callback(self, {}) return 3 end
    function ad:destroy() released = released + 1 end
    game.after_photo(owner)
    game.after_photo(owner)
    pending.closed(owner, {})
    check("one interstitial per session, release on close", count == 1 and pending.shown and released == 1)
    local features = { share = false, recommend = false, preload = true, analytics = true }
    function sdk.query(name)
        if name == "wechat.features" then return features end
        if name == "lifecycle.current" then return { launch = { query = { from = "menu" } } } end
    end
    owner.runtime.capabilities = { "wechat.features", "share.direct", "club.page.create", "wx.reportEvent",
        "ads.rewarded.load", "ads.rewarded.show", "wx.onNetworkStatusChange" }
    function sdk.subscribe(_, name, _, cb)
        assert(name == "wx.onNetworkStatusChange")
        pending.network = cb
    end
    owner.store.gold_frame = nil
    game.init(owner)
    check("profile switches and allowlisted attribution", #app.wechat_actions == 1
        and cards["wx.reportEvent"].data.source == "menu")
    check("preload does not auto-show", #calls == 9 and calls[9] == "ads.rewarded.load")
    pending["ads.rewarded.load"](owner, { loaded = true })
    pending.network(owner, { isConnected = false })
    game.run(owner, "reward")
    check("offline play skips monetization", #calls == 9)
    pending.network(owner, { isConnected = true })
    game.run(owner, "reward")
    check("reconnect and tap reuse preload", #calls == 10 and calls[10] == "ads.rewarded.show")
    pending["ads.rewarded.show"](owner, { completed = true })
    check("preloaded ad grants on completion only", owner.store.gold_frame == true)
end
