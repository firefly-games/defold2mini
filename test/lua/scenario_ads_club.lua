-- Dedicated coverage for splash ad, interstitial ad lifecycle, and Game Club button tap events.

return function(minigame)
    local function pump(done)
        for _ = 1, 40 do
            minigame.update()
            if done() then return true end
            sleep(5)
        end
        return false
    end

    -- Splash ad on a host exposing createSplashAd
    local splash, splash_err = minigame.create_splash_ad("adunit-splash-1", { timeout = 3000 })
    check("splash ad created", splash ~= nil, splash_err)
    local splash_loaded, splash_closed, splash_shown = false, false, nil
    splash:on_load(function() splash_loaded = true end)
    splash:on_close(function() splash_closed = true end)
    splash:load(function(ok) check_equal("splash load callback", ok, true) end)
    splash:show(function(ok) splash_shown = ok end)
    pump(function() return splash_shown ~= nil and splash_loaded and splash_closed end)
    check_equal("splash ad shown", splash_shown, true)
    check_equal("splash ad loaded", splash_loaded, true)
    check_equal("splash ad closed", splash_closed, true)
    splash:destroy()

    -- Interstitial full lifecycle
    local inter, inter_err = minigame.create_interstitial_ad("adunit-inter-1")
    check("interstitial ad created", inter ~= nil, inter_err)
    local inter_loaded, inter_closed, inter_shown = false, false, nil
    inter:on_load(function() inter_loaded = true end)
    inter:on_close(function() inter_closed = true end)
    inter:load(function(ok) check_equal("interstitial load callback", ok, true) end)
    inter:show(function(ok) inter_shown = ok end)
    pump(function() return inter_shown ~= nil and inter_loaded and inter_closed end)
    check_equal("interstitial shown", inter_shown, true)
    check_equal("interstitial loaded", inter_loaded, true)
    check_equal("interstitial closed", inter_closed, true)
    inter:destroy()

    -- Game Club button tap event
    local button, btn_err = minigame.create_game_club_button({
        type = "text", text = "Club", style = { left = 12, top = 80, width = 88, height = 36 },
    })
    check("game club text button created", button ~= nil, btn_err)
    local taps = 0
    button:on_tap(function() taps = taps + 1 end)
    button:show()
    sleep(-1) -- triggers button._tap() on the host
    minigame.update()
    check_equal("game club on_tap fired", taps, 1)
    button:destroy()
end
