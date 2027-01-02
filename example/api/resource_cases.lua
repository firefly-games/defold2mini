local sdk = require "minigame.sdk"
local config = require "example.api.test_config"

-- The GUI and paused proxy already use four of the eight subscriptions.
-- Own one manual object and at most four event handlers at any time.
local M = {}

function M.release(owner)
    if owner.resource then
        local ok, issue = owner.resource:destroy(owner)
        if ok then
            owner.resource = nil
            owner.kind = nil
        end
        return ok, issue
    end
    return true
end

local function select_resource(owner, kind, create, options)
    local ok, issue = M.release(owner)
    if not ok then return nil, issue end
    local obj, err = create(owner, options)
    if obj then
        owner.resource = obj
        owner.kind = kind
    end
    return obj, err
end

local function watch(owner, events, done)
    local obj = owner.resource
    local missing = {}
    for _, name in ipairs(events) do
        local id, err = obj["on_" .. name](obj, owner, function(_, _, issue)
            if issue then
                done("fail", issue.code)
            elseif name == "error" then
                done("fail", "host error event")
            else
                done("info", "received " .. name)
            end
        end)
        if not id then
            assert(err.code == "UNSUPPORTED", err.code)
            missing[#missing + 1] = name
        end
    end
    done("info", #missing == 0 and "listening" or "missing " .. table.concat(missing, ","))
end

function M.register(section, add, failed, response)
    local function control(id, label, kinds, run)
        add(id, label, false, function(done, owner)
            if not owner.resource or not kinds[owner.kind] then
                done("skip", "select a matching object")
                return
            end
            local ok, err = run(owner.resource, owner, response(done))
            if not ok then
                failed(done, err)
            elseif ok == true then
                done("pass", "command accepted")
            end
        end)
    end

    local audio = { audio = true }
    for _, src in ipairs({ "assets/tone.wav", "extras/chime.wav" }) do
        local extra = src == "extras/chime.wav"
        add(extra and "subpackage_audio" or "inner_audio", extra and "Extra tone" or "Host tone", false, function(done, owner)
            if extra and not assert(sdk.query("package.status", { name = "extras" })).loaded then
                done("skip", "load extras first")
                return
            end
            local obj, err = select_resource(owner, "audio", sdk.create_audio, { src = src })
            if not obj then return failed(done, err) end
            watch(owner, { "canplay", "play", "ended", "error" }, done)
            assert(obj:play(owner))
        end)
    end
    add("audio.controls", "Loop test", false, function(done, owner)
        local obj, err = select_resource(owner, "audio", sdk.create_audio, { src = "assets/tone.wav" })
        if not obj then return failed(done, err) end
        watch(owner, { "pause", "stop", "play", "error" }, done)
        assert(obj:set_loop(owner, true))
        assert(obj:set_volume(owner, 0.5))
        assert(obj:get_volume(owner) == 0.5)
        assert(obj:play(owner))
    end)
    control("audio.pause", "Pause", audio, function(obj, owner) return obj:pause(owner) end)
    control("audio.play", "Resume", audio, function(obj, owner) return obj:play(owner) end)
    control("audio.seek", "Seek to start", audio, function(obj, owner) return obj:seek(owner, 0) end)
    control("audio.stop", "Stop", audio, function(obj, owner) return obj:stop(owner) end)

    section("Club UI", "Use a test openlink")
    add("club.button", "Club button", false, function(done, owner)
        local obj, err = select_resource(owner, "button", sdk.create_club_button, {
            type = "text", text = "Club", style = { left = 12, top = 100, width = 90, height = 36 },
        })
        if not obj then return failed(done, err) end
        watch(owner, { "tap" }, done)
        assert(obj:show(owner))
    end)
    add("club.load", "Load page", false, function(done, owner)
        if not config.openlink then return done("skip", "test openlink required") end
        local obj, err = select_resource(owner, "page", sdk.create_club_page, {})
        if not obj then return failed(done, err) end
        if obj.on_event then
            obj:on_event(owner, "destroy", function(_, _, issue)
                if not issue then done("info", "page closed") end
            end)
        end
        local id, issue = obj:load(owner, config.openlink, response(done))
        if not id then failed(done, issue) end
    end)
    control("club.show", "Show page", { page = true }, function(obj, owner, callback)
        return obj:show(owner, callback)
    end)

    section("Choose an ad", "Test placements only")
    local styled = { banner = true, custom = true, button = true }
    local function placement(kind, create, events)
        add("ads." .. kind, kind, false, function(done, owner)
            local unit = config.units[kind]
            if not unit then return done("skip", "test placement required") end
            local args = { adUnitId = unit }
            if styled[kind] then args.style = { left = 0, top = 100, width = 300 } end
            local obj, issue = select_resource(owner, kind, create, args)
            if not obj then return failed(done, issue) end
            watch(owner, events, done)
        end)
    end
    placement("banner", sdk.create_banner, { "load", "resize", "error" })
    placement("custom", sdk.create_custom_ad, { "load", "close", "hide", "error" })
    placement("interstitial", sdk.create_interstitial, { "load", "close", "error" })
    placement("splash", sdk.create_splash, { "load", "close", "error" })

    section("Selected object", "One active at a time")
    control("ad.load", "Load ad", { interstitial = true, splash = true }, function(obj, owner, callback)
        return obj:load(owner, callback)
    end)
    local visible = { button = true, banner = true, custom = true, interstitial = true, splash = true }
    control("object.show", "Show", visible, function(obj, owner, callback) return obj:show(owner, callback) end)
    local hide = { button = true, banner = true, custom = true, splash = true }
    control("object.hide", "Hide", hide, function(obj, owner, callback) return obj:hide(owner, callback) end)
    control("object.style", "Move / read", styled, function(obj, owner)
        local style, err = obj:get_style(owner)
        if not style then return false, err end
        local top = style.top == 100 and 150 or 100
        local ok, issue = obj:style(owner, { top = top })
        if not ok then return false, issue end
        assert(obj:get_style(owner).top == top)
        return true
    end)
    add("custom.visible", "Custom visible", false, function(done, owner)
        if owner.kind ~= "custom" then return done("skip", "select custom") end
        local value, err = owner.resource:is_show(owner)
        if err then return failed(done, err) end
        done("pass", tostring(value))
    end)
    add("release_confirmed", "Release / notify", false, function(done, owner)
        if not owner.resource then return done("skip", "select a resource") end
        local object = owner.resource
        local ok, issue = object:destroy(owner, function(self, data, err)
            if err then return failed(done, err) end
            if self.resource == object then self.resource, self.kind = nil, nil end
            response(done)(self, data, nil)
        end)
        if not ok then return failed(done, issue) end
    end)
    add("release", "Release", false, function(done, owner)
        if not owner.resource then return done("skip", "no selection") end
        assert(M.release(owner))
        done("pass", "release accepted")
    end)
end

return M
