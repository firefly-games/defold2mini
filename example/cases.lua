local sdk = require "minigame.sdk"
local checks = require "example.apitest"

-- Only supply platform test placements in local test builds.
local units = {}
local sections = {}
local function section(title, hint)
    sections[#sections + 1] = { title = title, hint = hint, tests = {} }
end

local function add(id, label, auto, run, timeout)
    local tests = sections[#sections].tests
    tests[#tests + 1] = { id = id, label = label, auto = auto, run = run, timeout = timeout }
end

local function failed(done, err)
    done(err.code == "UNSUPPORTED" and "skip" or "fail", err.code)
end

local function response(done, describe)
    return function(_, result, err)
        if err then failed(done, err) return end
        done("pass", describe and describe(result) or "completed")
    end
end

local function request(done, owner, name, args, describe)
    local id, err = sdk.request(owner, name, args, response(done, describe))
    if not id then failed(done, err) end
end

local function action(name, label, args, describe)
    add(name, label, false, function(done, owner)
        request(done, owner, name, args or {}, describe)
    end)
end

local function query(name, label, describe)
    add(name, label, true, function(done)
        local result, err = sdk.query(name, {})
        if err then failed(done, err) return end
        done("pass", describe and describe(result) or "available")
    end)
end

section("Bridge", "ABI 2 / single VM")
query("runtime.info", "Runtime", function(info)
    return info.bootLayout .. " / " .. #info.capabilities .. " services"
end)
add("delivery", "GO + GUI", true, function(done, owner)
    checks.check_delivery(owner, function(gui_result)
        local function report()
            local go = checks.go
            if go == "UNSUPPORTED" or gui_result == "UNSUPPORTED" then done("skip", "no session API") return end
            local ok = go:match("^OK") and gui_result:match("^OK")
            done(ok and "pass" or "fail", go .. " + " .. gui_result)
        end
        if checks.go then report() else owner.on_go = report end
    end)
end, 12)
add("subscribe", "Subscribe / stop", true, function(done, owner)
    local id = assert(sdk.subscribe(owner, "lifecycle.changed", {}, function() done("fail", "late event") end))
    assert(sdk.stop(owner, id))
    done("pass", "stopped")
end)
add("unknown", "Reject unknown", true, function(done)
    local _, err = sdk.query("ext.unknown_method", {})
    assert(err.code == "UNSUPPORTED")
    done("pass", err.code)
end)
add("log", "Host log", true, function(done)
    assert(sdk.command("diagnostics.log", { message = "example log check" }))
    done("pass", "sent")
end)
add("first_playable", "Playable", true, function(done)
    assert(sdk.command("startup.first_playable", {}))
    done("pass", "idempotent")
end)

section("Persistence", "Reopen to verify counters")
add("save", "Save / load", true, function(done, owner)
    assert(sys.load(owner.path).count == owner.launches)
    done("pass", "SAVE " .. owner.launches)
end)
add("kv", "KV round trip", true, function(done)
    local key = "example.roundtrip"
    for _, value in ipairs({ 0, false, "", "你好" }) do
        assert(sdk.command("storage.set", { key = key, value = value }))
        local item = assert(sdk.query("storage.get", { key = key }))
        assert(item.found and item.value == value)
    end
    assert(sdk.command("storage.remove", { key = key }))
    assert(not assert(sdk.query("storage.get", { key = key })).found)
    done("pass", "typed values + remove")
end)
add("health", "Save health", true, function(done)
    local storage = assert(sdk.query("runtime.info", {})).storage
    local healthy = storage.durable and not storage.isolated and storage.write ~= "failed"
    done(healthy and "pass" or "fail", storage.backend .. " " .. storage.read .. "/" .. storage.write)
end)

section("Packages", "ZIP only on WeChat")
query("package.list", "Declared", function(result) return table.concat(result.names, ", ") end)
add("package.status", "Extras status", true, function(done)
    local item, err = sdk.query("package.status", { name = "extras" })
    if err then failed(done, err) return end
    done("pass", item.loaded and "active" or item.downloaded and "downloaded" or "not loaded")
end)
add("package.prefetch", "Prefetch", true, function(done, owner)
    request(done, owner, "package.prefetch", { name = "extras" })
end, 55)
add("package.load", "Load extras", true, function(done, owner)
    request(done, owner, "package.load", { name = "extras" }, function()
        owner.progress = "extras ready"
        assert(sdk.query("package.status", { name = "extras" }).loaded)
        return "active"
    end)
end, 100)
add("subpackage_read", "Extras text", true, function(done)
    local item, err = sdk.query("package.text", { name = "extras", key = "note" })
    if err then failed(done, err) return end
    assert(item.text:match("^loaded from the extras subpackage"))
    done("pass", "declared text verified")
end)
add("load_content", "ZIP level", true, function(done, owner)
    if owner.level then done("info", "already active") return end
    local id, issue = sdk.load_content(owner, "next", function(self, result, err)
        if err then failed(done, err) return end
        assert(result.name == "next")
        self.progress = "next mounted"
        self.level = "loading"
        self.level_done = done
        msg.post("#next", "async_load")
    end)
    if not id then failed(done, issue) end
end, 190)
add("unload_content", "Release ZIP", true, function(done, owner)
    if not owner.level then done("skip", "no active level") return end
    if owner.level == "cleanup" then checks.release(owner, done) return end
    if owner.level ~= "ready" then done("info", "busy") return end
    owner.level = "unloading"
    owner.level_done = done
    msg.post("#next", "disable")
    msg.post("#next", "final")
    msg.post("#next", "unload")
end)

section("System", "Session checks do not sign in")
query("system.info", "Device", function(info) return tostring(info.windowWidth) .. " x " .. tostring(info.windowHeight) end)
query("system.safe_area", "Safe area")
query("system.menu_rect", "Menu")
query("lifecycle.current", "Launch / life", function(result) return "version " .. result.version end)
add("window", "Window", true, function(done)
    local w, h = window.get_size()
    assert(w > 0 and h > 0)
    done("pass", w .. " x " .. h)
end)
action("account.check_session", "Session", {}, function(data) return data.valid and "valid" or "expired" end)
for _, mode in ipairs({ "silent", "interactive" }) do
    add("login." .. mode, "Login " .. mode, false, function(done, owner)
        request(done, owner, "account.login", { mode = mode }, function(result)
            return result.loggedIn and "signed in" or "anonymous"
        end)
    end)
end
add("keyboard", "Keyboard", false, function(done, owner)
    owner.typing = done
    gui.show_keyboard(gui.KEYBOARD_TYPE_DEFAULT, false)
    done("info", "type then press return")
end)
add("http", "HTTP", false, function(done)
    http.request("https://defold.com/", "GET", function(_, _, result)
        done(result.status >= 200 and result.status < 400 and "pass" or "fail", "HTTP " .. result.status)
    end)
end)

section("Host UI", "Tap to run")
action("ui.show_toast", "Toast", { title = "Bridge test", icon = "none" })
action("ui.hide_toast", "Hide toast")
action("ui.show_modal", "Modal", { content = "Bridge test", confirmText = "OK" },
    function(result) return result.confirm and "confirmed" or "cancelled" end)
action("ui.show_loading", "Loading", { title = "Test", mask = false })
action("ui.hide_loading", "Hide loading")
action("ui.vibrate_short", "Short buzz", { type = "light" })
action("ui.vibrate_long", "Long buzz")
action("ui.set_clipboard", "Copy test", { data = "Defold bridge test" })
action("ui.get_clipboard", "Check paste", {}, function(result)
    return result.data == "Defold bridge test" and "matches" or "different"
end)
action("ui.keep_screen_on", "Keep awake", { keepScreenOn = true })
add("screen_off", "Allow sleep", false, function(done, owner)
    request(done, owner, "ui.keep_screen_on", { keepScreenOn = false })
end)

section("Sound", "Listen on a device")
add("sound", "Engine", false, function(done, owner)
    if not owner.info.engineAudio then done("skip", "mixer off") return end
    sound.play("#tone")
    done("info", "play requested")
end)
add("audio", "Volume", true, function(done, owner)
    local audio, issue = sdk.create_audio(owner, { src = "assets/tone.wav", volume = 0 })
    if not audio then failed(done, issue) return end
    local gain = audio:get_volume(owner)
    assert(audio:destroy(owner))
    assert(audio:destroy(owner))
    assert(gain == 0)
    done("pass", "gain 0 + destroy")
end)
for _, src in ipairs({ "assets/tone.wav", "extras/chime.wav" }) do
    local extra = src == "extras/chime.wav"
    add(extra and "subpackage_audio" or "inner_audio", extra and "Extra tone" or "Host tone", false, function(done, owner)
        if extra and not assert(sdk.query("package.status", { name = "extras" })).loaded then
            done("skip", "load extras first")
            return
        end
        if owner.audio then owner.audio:destroy(owner) end
        local audio = assert(sdk.create_audio(owner, { src = src }))
        owner.audio = audio
        audio:on_error(owner, function() done("fail", "audio error") end)
        audio:on_ended(owner, function() done("pass", "ended") end)
        assert(audio:play(owner))
        done("info", "play requested")
    end)
end

section("Sharing and club")
for _, method in ipairs({ "share.configure", "share.direct" }) do
    add(method, method == "share.configure" and "Menu setup" or "Share now", false, function(done)
        local ok, issue = sdk.command(method, { query = "example=1" })
        if not ok then failed(done, issue) return end
        done("info", "dispatched")
    end)
end
action("club.data", "Club data", { dataTypeList = { { type = 1 } } })
add("club.page", "Club page", true, function(done, owner)
    local page, issue = sdk.create_club_page(owner)
    if not page then failed(done, issue) return end
    assert(page:destroy(owner))
    done("pass", "created and released")
end)
add("club.button", "Club toggle", false, function(done, owner)
    if owner.club then
        assert(owner.club:destroy(owner))
        owner.club = nil
        done("pass", "released")
        return
    end
    local button, issue = sdk.create_club_button(owner, {
        type = "text", text = "Club", style = { left = 12, top = 100, width = 90, height = 36 },
    })
    if not button then failed(done, issue) return end
    owner.club = button
    assert(button:show(owner))
    done("info", "tap again to release")
end)

section("Test placements", "No production orders")
for _, method in ipairs({ "load", "show" }) do
    add("rewarded." .. method, "Reward " .. method, false, function(done, owner)
        if not units.rewarded then done("skip", "test placement required") return end
        request(done, owner, "ads.rewarded." .. method, { adUnitId = units.rewarded }, function(result)
            return result.loaded and "loaded" or result.completed and "completed" or "incomplete"
        end)
    end, 125)
end
for _, kind in ipairs({ "banner", "custom", "interstitial", "splash" }) do
    add("ads." .. kind, kind, false, function(done, owner)
        if not units[kind] then done("skip", "test placement required") return end
        if owner.ad then owner.ad:destroy(owner) owner.ad = nil end
        local args = { adUnitId = units[kind] }
        if kind == "banner" or kind == "custom" then args.style = { left = 0, top = 100, width = 300 } end
        local create = ({ banner = sdk.create_banner, custom = sdk.create_custom,
            interstitial = sdk.create_interstitial, splash = sdk.create_splash })[kind]
        local ad, issue = create(owner, args)
        if not ad then failed(done, issue) return end
        owner.ad = ad
        local id, err = ad:show(owner, response(done))
        if not id then failed(done, err) end
    end)
end
add("release_ad", "Release ad", false, function(done, owner)
    if owner.ad then assert(owner.ad:destroy(owner)) owner.ad = nil end
    done("pass", "released")
end)
add("payment", "Order gate", false, function(done)
    local info = assert(sdk.query("runtime.info", {}))
    for _, name in ipairs(info.capabilities) do
        if name == "payment.request" then done("info", "available / no order sent") return end
    end
    done("skip", "unsupported")
end)
section("Leave the game", "Manual only")
action("system.restart", "Restart")
action("system.exit", "Exit")

return sections
