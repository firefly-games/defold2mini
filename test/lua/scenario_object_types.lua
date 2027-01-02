return function()
    hash = function(name) return name end
    local current, messages = "pump", {}
    msg = {
        url = function() return current end,
        post = function(url, name, data) messages[#messages + 1] = { name, data, current } end,
    }
    local sdk = require "minigame.sdk"
    sdk._attach()
    current = "owner"
    local owner = {}
    local platform = assert(sdk.query("runtime.info", {})).platform
    local game, err = sdk.wechat_game(owner, { defaults = { title = "Example", analytics = false }, source = "lobby" })
    if platform == "wechat" then
        assert(game and game.config.title == "Example" and game.supported["runtime.info"])
        assert(not game:report("enter", "lobby"))
        game:rewarded(function(result, issue) assert(not result and issue.code == "UNAVAILABLE") end)
        game:write_save("bad input", 0, function(result, issue) assert(not result and issue.code == "INVALID_ARGUMENT") end)
        game:close_overlay()
    else
        assert(not game and err.code == "UNSUPPORTED")
    end
    local methods = {
        audio = "play pause stop seek get_volume set_volume set_loop on_play on_pause on_ended on_error on_canplay on_stop",
        banner = "show hide style get_style on_load on_resize on_error",
        custom = "show hide style get_style is_show on_load on_close on_error on_hide",
        interstitial = "load show on_load on_close on_error",
        splash = "load show hide on_load on_close on_error",
        button = "show hide style get_style on_tap",
        page = "load show on_event",
    }
    local all = { destroy = true }
    for _, names in pairs(methods) do
        for name in names:gmatch("%S+") do all[name] = true end
    end
    local function inspect(kind, object)
        local expected = { destroy = true }
        for name in methods[kind]:gmatch("%S+") do expected[name] = true end
        for name in pairs(all) do
            check_equal(kind .. "." .. name, type(object[name]), expected[name] and "function" or "nil")
        end
        return object
    end
    local received = 0
    local function complete(self, data, err)
        check("response reached the owner", self == owner and data ~= nil and err == nil)
        received = received + 1
    end
    local unit = { adUnitId = "test" }
    if platform == "wechat" then
        local audio = inspect("audio", assert(sdk.create_audio(owner, { src = "local.mp3" })))
        local ok, err = audio:play(owner)
        check("missing host method still returns UNSUPPORTED", not ok and err.code == "UNSUPPORTED")
        local layout = { adUnitId = "test", style = { left = 0 } }
        local banner = inspect("banner", assert(sdk.create_banner(owner, layout)))
        local custom = inspect("custom", assert(sdk.create_custom_ad(owner, layout)))
        local ad = inspect("interstitial", assert(sdk.create_interstitial(owner, unit)))
        local button = inspect("button", assert(sdk.create_club_button(owner, { type = "image", style = layout.style })))
        local page = inspect("page", assert(sdk.create_club_page(owner)))
        local invalid, issue = sdk.create_club_page(owner, false)
        check("only omitted options default to an empty table", invalid == nil and issue.code == "INVALID_ARGUMENT")
        local forged, denied = banner.destroy({ ref = 2, name = "ads.banner" }, owner)
        check("an unrelated table cannot release an object", not forged and denied.code == "FORBIDDEN")
        -- Game fields must not change the resource selected for release.
        audio.ref, audio.name = 2, "ads.banner"
        check("release uses the original native handle", audio:destroy(owner))
        local released, reason = audio:play(owner)
        check("the audio is no longer usable", not released and reason.code == "RELEASED")
        check_equal("banner hide is synchronous", banner:hide(owner), true)
        check_equal("button show is synchronous", button:show(owner), true)
        check_equal("custom hide is a request", type(custom:hide(owner, complete)), "number")
        check_equal("interstitial load is a request", type(ad:load(owner, complete)), "number")
        check_equal("page load needs a link", page:load(owner, complete), nil)
        check_equal("page load is a request", type(page:load(owner, "club-link", complete)), "number")
        check_equal("page show is a request", type(page:show(owner, complete)), "number")
        local weak = setmetatable({ banner }, { __mode = "v" })
        banner = nil
        collectgarbage("collect")
        check("cleanup at detach does not need the public handle", weak[1] == nil)
    else
        local splash = inspect("splash", assert(sdk.create_splash(owner, unit)))
        check_equal("splash load is a request", type(splash:load(owner, complete)), "number")
        check_equal("splash hide is synchronous", splash:hide(owner), true)
    end
    current = "pump"
    sdk._update(0.1)
    current = "owner"
    for _, item in ipairs(messages) do sdk.on_message(owner, item[1], item[2], item[3]) end
    check_equal("all requests delivered once", received, platform == "wechat" and 4 or 1)
    sdk.detach(owner)
    current = "pump"
    sdk._shutdown()
end
