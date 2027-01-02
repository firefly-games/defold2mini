return function()
    hash = function(value) return value end
    local sdk = require "minigame.sdk"
    local owner, events, calls = {}, {}, {}
    local code = "SAVE_2." .. string.rep("t", 5000)
    local staged = ""
    function sdk.query(name, args)
        if name == "runtime.info" then
            return { platform = "wechat", capabilities = { "wechat.features" }, capabilitiesTruncated = true }
        elseif name == "runtime.capabilities" then
            assert(args.offset == 1)
            return { names = { "share.configure", "share.timeline", "wx.reportEvent", "ads.rewarded.load",
                "lifecycle.changed", "wx.onNetworkStatusChange" } }
        elseif name == "wechat.features" then
            return { analytics = true, rank_key = "points", subscription_id = "template", rewarded_unit = "video" }
        elseif name == "lifecycle.current" then return { launch = { query = { from = "friends" } } }
        elseif name == "record.state" then return { state = "idle" }
        elseif name == "rank.available" then return true
        elseif name == "cloud.begin" then return { generation = 2 }
        elseif name == "cloud.chunk" then return { text = code:sub(args.offset + 1, args.offset + 3000) }
        end
        error(name)
    end
    function sdk.command(name, args)
        calls[name] = args
        if name == "cloud.append" then
            assert(args.offset == #staged and #args.text <= 3000)
            staged = staged .. args.text
        end
        return true
    end
    function sdk.subscribe(component, name, _, callback)
        assert(component == owner)
        events[name] = callback
        return 1
    end
    function sdk.request(component, name, args, callback)
        assert(component == owner)
        calls[name] = args
        local data = { template = "acceptWithAudio", loaded = true, completed = true }
        if name == "cloud.read" then data = { generation = 1, size = #code, version = 4 } end
        if name == "cloud.save" then data = { conflict = true, version = 5 } end
        callback(owner, data)
        return 1
    end
    local game = assert(sdk.wechat_game(owner, { defaults = { title = "Runner" }, source = "friends", event_prefix = "run_" }))
    local function ok(data, err) assert(data and not err) end
    game:observe()
    assert(calls["wx.reportEvent"].eventId == "run_launch")
    game:report("start", "button")
    assert(calls["wx.reportEvent"].eventId == "run_start")
    assert(game:configure_share() and game:share("local.png"))
    assert(calls["share.direct"].query == "from=friends")
    game:subscribe_message(function(data) assert(data.accepted) end)
    game:toggle_recording(ok)
    game:share_recording(ok)
    game:rank_score(42, ok)
    assert(calls["wx.setUserCloudStorage"].KVDataList[1].key == "points")
    game:close_overlay()
    assert(calls["rank.hide"])
    game:preload()
    assert(game.prepared and not calls["ads.rewarded.show"])
    game:rewarded(function(data) assert(data.completed) end)
    assert(not game:show_interstitial())
    assert(not game:display_ad("custom", {}))
    game:open_page("club", function(_, err) assert(err.code == "UNAVAILABLE") end)
    game:read_save(function(data)
        assert(data.code == code)
        game:write_save(data.code, data.version, function(result) assert(result.conflict) end)
    end)
    assert(staged == code and calls["cloud.save"].version == 4)
    check("independent game client", true)
end
