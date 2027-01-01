return function()
    hash = function(name) return name end
    local current = "pump"
    local messages = {}
    msg = {
        url = function() return current end,
        post = function(url, name, data)
            messages[#messages + 1] = { url, name, data, current }
        end,
    }
    local sdk = require "minigame.sdk"
    sdk._attach()
    current = "gui"
    local config = require "example.api.test_config"
    config.openlink = "test-link"
    for _, kind in ipairs({ "banner", "custom", "splash", "interstitial", "rewarded" }) do
        config.units[kind] = "test"
    end
    local tests = {}
    local events = {}
    for _, section in ipairs(require "example.api.cases") do
        for _, entry in ipairs(section.tests) do
            assert(not tests[entry.id], entry.id)
            if entry.auto then
                assert(not entry.id:match("^ads%.") and not entry.id:match("^rewarded%.") and
                    not entry.id:match("^share%.") and not entry.id:match("^login%.") and
                    not entry.id:match("^ui%.") and entry.id ~= "payment", entry.id)
            end
            tests[entry.id] = entry
        end
    end

    local owner = {}
    -- Reserve the slots normally used by the GUI and paused proxy.
    for _ = 1, 4 do
        assert(sdk.subscribe(owner, "lifecycle.changed", {}, function() end))
    end
    local function run(id)
        local status
        local entry = assert(tests[id], id)
        entry.run(function(result, detail)
            if detail == "host error event" or detail:match("^received ") then
                events[detail] = true
                return
            end
            status = result
            check(id, result == "pass" or result == "info", detail)
        end, owner)
        current = "pump"
        sdk._update(0.1)
        current = "gui"
        for _, item in ipairs(messages) do
            sdk.on_message(owner, item[2], item[3], item[4])
        end
        messages = {}
        assert(status, "missing result for " .. id)
    end
    for _, id in ipairs({
        "runtime.info", "runtime.capabilities", "subscribe", "unknown", "log", "first_playable", "kv", "storage.migrate",
        "package.list", "lifecycle.current",
        "share.configure", "share.direct",
        "audio", "inner_audio", "audio.controls", "audio.pause", "audio.play", "audio.seek", "audio.stop", "release_confirmed", "inner_audio", "release",
        "club.page", "club.load", "club.show", "release_confirmed", "club.load", "release", "club.button", "object.style", "object.hide", "object.show", "release_confirmed", "club.button", "release",
        "ads.banner", "object.style", "object.show", "object.hide", "release_confirmed", "ads.banner", "release", "ads.custom", "object.style",
        "object.show", "object.hide", "custom.visible", "release_confirmed", "ads.custom", "release", "ads.interstitial", "ad.load", "object.show", "release_confirmed", "ads.interstitial", "release",
        "rewarded.load", "rewarded.show",
        "payment",
    }) do
        run(id)
    end
    for id in pairs(tests) do
        if id:match("^wx%.") and tests[id].auto then run(id) end
    end
    for native, args in pairs({
        getAppAuthorizeSetting = {}, onNetworkStatusChange = {}, onMemoryWarning = {},
        getSetting = {}, openSetting = {}, authorize = { scope = "scope.record" }, login = {}, checkSession = {},
        getUserCloudStorage = { keyList = { "example.wx.codegen" } },
        setUserCloudStorage = { KVDataList = { { key = "example.wx.codegen", value = "test" } } },
        removeUserCloudStorage = { keyList = { "example.wx.codegen" } },
        getFriendCloudStorage = { keyList = { "example.wx.codegen" } },
        showToast = { title = "test" }, hideToast = {}, showModal = { content = "test" },
        showLoading = { title = "test" }, hideLoading = {}, vibrateShort = { type = "light" }, vibrateLong = {},
        setClipboardData = { data = "test" }, getClipboardData = {}, setKeepScreenOn = { keepScreenOn = false },
        getMenuButtonBoundingClientRect = {}, getSystemInfoSync = {}, exitMiniProgram = {}, restartMiniProgram = {},
        getGameClubData = { dataTypeList = { { type = 1 } } }, showShareMenu = {},
    }) do
        config.wechat_api_arguments[native] = args
        run("wx." .. native)
    end
    for _, name in ipairs({ "play", "pause", "stop", "canplay", "ended", "load", "close", "hide", "resize", "tap" }) do
        check("observed " .. name, events["received " .. name])
    end
    check("reported native error", events["host error event"])
    sdk.detach(owner)
    current = "pump"
    sdk._shutdown()
end
