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
    local config = require "example.test_config"
    config.openlink = "test-link"
    for _, kind in ipairs({ "banner", "custom", "splash", "interstitial", "rewarded" }) do
        config.units[kind] = "test"
    end
    local tests = {}
    local events = {}
    for _, section in ipairs(require "example.cases") do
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
        sdk._update(0.016)
        current = "gui"
        for _, item in ipairs(messages) do
            sdk.on_message(owner, item[2], item[3], item[4])
        end
        messages = {}
        assert(status, "missing result for " .. id)
    end
    for _, id in ipairs({
        "runtime.info", "subscribe", "unknown", "log", "first_playable", "kv", "storage.migrate",
        "package.list", "system.info", "system.safe_area", "system.menu_rect", "lifecycle.current",
        "account.check_session", "login.silent", "share.configure", "share.direct", "club.data",
        "audio", "inner_audio", "audio.controls", "audio.pause", "audio.play", "audio.seek", "audio.stop",
        "club.page", "club.load", "club.show", "club.button", "object.style", "object.hide", "object.show",
        "ads.banner", "object.style", "object.show", "object.hide", "ads.custom", "object.style",
        "object.show", "object.hide", "custom.visible", "ads.interstitial", "ad.load", "object.show",
        "ads.splash", "ad.load", "object.show", "object.hide", "release", "rewarded.load", "rewarded.show",
        "payment", "system.restart", "system.exit",
    }) do
        run(id)
    end
    for id in pairs(tests) do
        if id:match("^ui%.") then run(id) end
    end
    for _, name in ipairs({ "play", "pause", "stop", "canplay", "ended", "load", "close", "hide", "resize", "tap" }) do
        check("observed " .. name, events["received " .. name])
    end
    check("reported native error", events["host error event"])
    sdk.detach(owner)
    current = "pump"
    sdk._shutdown()
end
