local sdk = require "minigame.sdk"
local checks = require "example.api.apitest"

-- Only supply platform test placements in local test builds.
local config = require "example.api.test_config"
local resources = require "example.api.resource_cases"
local units = config.units
local info = sdk.query("runtime.info", {})
local is_wechat = info and info.platform == "wechat"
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
        if err then return failed(done, err) end
        if not describe then return done("pass", "completed") end
        local ok, detail = pcall(describe, result)
        if not ok then return done("fail", "unexpected response") end
        done("pass", detail)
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
        if err then return failed(done, err) end
        done("pass", describe and describe(result) or "available")
    end)
end

section("Bridge", "ABI 2 / single VM")
query("runtime.capabilities", "Capabilities page", function(info) return tostring(info.total) .. " services" end)
query("runtime.info", "Runtime", function(info)
    return info.bootLayout .. " / " .. #info.capabilities .. " services"
end)
add("delivery", "GO + GUI", true, function(done, owner)
    checks.check_delivery(owner, function(gui_result)
        local function report()
            local go = checks.go
            if go == "UNSUPPORTED" or gui_result == "UNSUPPORTED" then return done("skip", "no session API") end
            local ok = go:match("^OK") and gui_result:match("^OK")
            done(ok and "pass" or "fail", go .. " + " .. gui_result)
        end
        if checks.go then report() else owner.on_go = report end
    end)
end, 12)
add("subscribe", "Subscribe / stop", true, function(done, owner)
    local id = assert(sdk.subscribe(owner, "lifecycle.changed", {}, function()
        sdk.command("diagnostics.log", { message = "[apitest] fail subscribe late event" })
        done("fail", "late event")
    end))
    assert(sdk.stop(owner, id))
    done("pass", "stop accepted")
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
    assert(owner.saved and sys.load(owner.path).count == owner.launches)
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
add("storage.migrate", "Migrate test KV", false, function(done)
    local args = { key = "example_legacy" }
    local ok, issue = sdk.command("storage.migrate", args)
    if not ok then return failed(done, issue) end
    local item = assert(sdk.query("storage.get", args))
    assert(item.found and item.value == "migration-test")
    done("pass", "fixture read back")
end)
add("health", "Save health", true, function(done)
    local storage = assert(sdk.query("runtime.info", {})).storage
    local healthy = storage.durable and not storage.isolated and storage.write == "ok"
        and (storage.read == "ok" or storage.read == "missing")
    done(healthy and "pass" or "fail", storage.backend .. " " .. storage.read .. "/" .. storage.write)
end)

section("Packages", "ZIP only on WeChat")
query("package.list", "Declared", function(result) return table.concat(result.names, ", ") end)
add("package.status", "Extras status", true, function(done)
    local item, err = sdk.query("package.status", { name = "extras" })
    if err then return failed(done, err) end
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
    if err then return failed(done, err) end
    assert(item.text:match("^loaded from the extras subpackage"))
    done("pass", "declared text verified")
end)
add("load_content", "ZIP level", true, function(done, owner)
    if owner.level then return done("info", "already active") end
    local id, issue = sdk.load_content(owner, "next", function(self, result, err)
        if err then return failed(done, err) end
        if result.name ~= "next" then return done("fail", "wrong mount") end
        self.progress = "next mounted"
        self.level = "loading"
        self.level_done = done
        msg.post("#next", "async_load")
    end)
    if not id then failed(done, issue) end
end, 190)
add("unload_content", "Release ZIP", true, function(done, owner)
    if not owner.level then return done("skip", "no active level") end
    if owner.level == "cleanup" then return checks.release(owner, done) end
    if owner.level ~= "ready" then return done("info", "busy") end
    owner.level = "unloading"
    owner.level_done = done
    msg.post("#next", "disable")
    msg.post("#next", "final")
    msg.post("#next", "unload")
end)

section("System", "Session checks do not sign in")
if not is_wechat then
query("system.info", "Device", function(info) return tostring(info.windowWidth) .. " x " .. tostring(info.windowHeight) end)
query("system.safe_area", "Safe area")
query("system.menu_rect", "Menu")
end
query("lifecycle.current", "Launch / life", function(result) return "version " .. result.version end)
add("window", "Window", true, function(done)
    local w, h = window.get_size()
    assert(w > 0 and h > 0)
    done("pass", w .. " x " .. h)
end)
-- WeChat login/checkSession are exercised by the generated section below.
if not is_wechat then
action("account.check_session", "Session", {}, function(data) return data.valid and "valid" or "expired" end)
for _, mode in ipairs({ "silent", "interactive" }) do
    add("login." .. mode, "Login " .. mode, false, function(done, owner)
        request(done, owner, "account.login", { mode = mode }, function(result)
            return result.loggedIn and "signed in" or "anonymous"
        end)
    end)
end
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

if not is_wechat then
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
    assert(result.data == "Defold bridge test")
    return "matches"
end)
action("ui.keep_screen_on", "Keep awake", { keepScreenOn = true })
add("screen_off", "Allow sleep", false, function(done, owner)
    request(done, owner, "ui.keep_screen_on", { keepScreenOn = false })
end)

end

section("Sound", "Listen on a device")
add("sound", "Engine", false, function(done, owner)
    if not owner.info.engineAudio then return done("skip", "mixer off") end
    sound.play("#tone")
    done("info", "play requested")
end)
add("audio", "Volume", true, function(done, owner)
    local audio, issue = sdk.create_audio(owner, { src = "assets/tone.wav", volume = 0 })
    if not audio then return failed(done, issue) end
    local gain = audio:get_volume(owner)
    assert(gain == 0)
    assert(audio:destroy(owner, function(_, _, err)
        if err then return failed(done, err) end
        done("pass", "gain 0 + destroy completed")
    end))
end)
resources.register(section, add, failed, response)

section("Sharing and club")
for _, method in ipairs({ "share.configure", "share.direct" }) do
    add(method, method == "share.configure" and "Menu setup" or "Share now", false, function(done)
        local ok, issue = sdk.command(method, { query = "example=1" })
        if not ok then return failed(done, issue) end
        done("info", "dispatched")
    end)
end
add("club.page", "Club page", true, function(done, owner)
    local page, issue = sdk.create_club_page(owner)
    if not page then return failed(done, issue) end
    assert(page:destroy(owner, function(_, _, err)
        if err then return failed(done, err) end
        done("pass", "created and released")
    end))
end)
section("Test placements", "No production orders")
for _, method in ipairs({ "load", "show" }) do
    add("rewarded." .. method, "Reward " .. method, false, function(done, owner)
        if not units.rewarded then return done("skip", "test placement required") end
        request(done, owner, "ads.rewarded." .. method, { adUnitId = units.rewarded }, function(result)
            return result.loaded and "loaded" or result.completed and "completed" or "incomplete"
        end)
    end, 125)
end
add("payment", "Reject bad order", false, function(done, owner)
    -- Deliberately omit all required fields. Never accept payment options from storage.
    local id, err = sdk.request(owner, "payment.request", {}, function() done("fail", "unexpected dispatch") end)
    assert(not id)
    if err.code == "UNSUPPORTED" then return failed(done, err) end
    assert(err.code == "INVALID_ARGUMENT")
    done("pass", "invalid order rejected")
end)
if not is_wechat then
section("Leave the game", "Manual only")
action("system.restart", "Restart")
action("system.exit", "Exit")
end

if is_wechat then
    local wechat = require "example.api.wechat_checks"
    section("WeChat generated APIs", "Configure manual cases locally. Values are not logged.")
    for _, entry in ipairs(require "example.api.wechat_cases") do
        add("wx." .. entry.name, entry.name, entry.auto, function(done, owner)
            wechat.run(entry, done, owner)
        end, 35)
    end
end

return sections
