return function()
    hash = function(name) return name end
    local current = "go"
    local messages = {}
    msg = {
        url = function() return current end,
        post = function(url, name, data)
            messages[#messages + 1] = { url, name, data, current }
        end,
    }
    local sdk = require "minigame.sdk"
    current = "pump"
    sdk._attach()
    local function update()
        current = "pump"
        sdk._update(0.1)
        current = "go"
    end
    current = "go"
    local owner, other = {}, {}
    local audio = assert(sdk.create_audio(owner, { src = "local.mp3", volume = 0 }))
    check("play", audio:play(owner))
    check("wrong owner", not audio:pause(other))
    check("ref bypass blocked", not sdk.command("audio.release", { ref = 1 }))
    check("volume", audio:set_volume(owner, 0.5))
    check_equal("volume readback", audio:get_volume(owner), 0.5)
    check("loop", audio:set_loop(owner, false))
    check("seek", audio:seek(owner, 0))
    check("pause", audio:pause(owner))
    check("stop", audio:stop(owner))
    local hits = 0
    assert(audio:on_ended(owner, function() hits = hits + 1 end))
    local requests = {}
    for i = 1, 32 do
        requests[i] = assert(sdk.request(owner, "wx.checkSession", {}, function() hits = hits + 100 end))
    end
    local function rejected()
        local accepted, err = audio:destroy(owner, function() hits = hits + 100 end)
        check("refused release returns BUSY", not accepted and err.code == "BUSY")
        check("refused release leaves actions live", audio:play(owner))
        check_equal("refused release leaves queries live", audio:get_volume(owner), 0.5)
    end
    rejected()
    for _, id in ipairs(requests) do assert(sdk.stop(owner, id)) end
    rejected()
    sleep(-1)
    update()
    check_equal("queued ticket", #messages, 1)
    local released, issue = audio:destroy(owner)
    check("failed destroy is reported", not released and issue.code == "OUTCOME_UNKNOWN")
    check("failed release blocks actions", not audio:play(owner))
    local volume, err = audio:get_volume(owner)
    check("unknown outcome blocks queries", volume == nil and err.code == "RELEASED")
    assert(audio:destroy(owner))
    check("idempotent", audio:destroy(owner))
    check("released", not audio:play(owner))
    sleep(-2)
    local button = assert(sdk.create_club_button(owner, { type = "image", style = { left = 2 } }))
    assert(button:on_tap(owner, function() hits = hits + 1 end))
    check("show", button:show(owner))
    check_equal("layout", button:get_style(owner).left, 2)
    sleep(-3)
    update()
    for _, item in ipairs(messages) do sdk.on_message(owner, item[2], item[3], item[4]) end
    check_equal("stale delivery dropped", hits, 1)
    local banner = assert(sdk.create_banner(owner, { adUnitId = "test", style = { width = 320 } }))
    assert(banner:show(owner, function() hits = hits + 1 end))
    sdk.detach(owner)
    sdk.detach(owner)
    check("scene unload", not banner:hide(owner))
    current = "pump"
    sdk._shutdown()
end
