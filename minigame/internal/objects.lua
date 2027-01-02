local transport = require "minigame.internal.transport"
local delivery = require "minigame.internal.delivery"
local M = {}
local resources, next_ref = {}, 0
-- Game scripts may add fields to a handle. Keep native identity private, even for a release retry.
-- The registry owns active resources until detach. Its values never retain their Lua handles.
local states = setmetatable({}, { __mode = "k" })
local sdk_error = transport.error
local command = transport.command

local function active_resource(handle, owner)
    local object = states[handle]
    if not object or not delivery.owns(owner, object.owner, object.url) then return nil, sdk_error("FORBIDDEN") end
    if object.releasing or resources[object.ref] ~= object then return nil, sdk_error("RELEASED") end
    return object
end

local function release_resource(object, owner, callback)
    local ok, err
    if callback then
        local function finish_release(id, issue, discarded)
            if object.release_id ~= id then return end
            if discarded then
                command(object.name .. ".release", { ref = object.ref, abandoned = true })
            elseif issue and issue.code == "HOST_ERROR" then
                -- Keep a failed release reachable for cleanup if the owner detaches.
                resources[object.ref] = object
            end
        end
        ok, err = delivery.start(owner, "request", object.name .. ".release_result",
            { ref = object.ref }, callback, nil, finish_release)
    elseif not owner and object.releasing then
        ok, err = command(object.name .. ".release", { ref = object.ref, abandoned = true })
    else
        ok, err = command(object.name .. ".release", { ref = object.ref })
    end
    -- A refused request has no effects. A lost reply may follow a native destroy.
    if not ok and owner and err.code ~= "OUTCOME_UNKNOWN" then return false, err end
    object.release_id = callback and ok or nil
    object.releasing = true
    delivery.stop_resource(object)
    -- Only the owner may decide to retry an unknown outcome. Detach must not replay it.
    resources[object.ref] = nil
    return ok ~= nil and ok ~= false, err
end

local function query_resource(handle, owner, action)
    local object, issue = active_resource(handle, owner)
    if issue then return nil, issue end
    return transport.query(object.name .. "." .. action, { ref = object.ref })
end

local function command_resource(handle, owner, action, args)
    local object, err = active_resource(handle, owner)
    if err then return false, err end
    args.ref = object.ref
    return command(object.name .. "." .. action, args)
end

local function start_resource_call(handle, owner, op, action, args, callback)
    local object, issue = active_resource(handle, owner)
    if issue then return nil, issue end
    args.ref = object.ref
    return delivery.start(owner, op, object.name .. "." .. action, args, callback, object)
end

local Shared = {}

--- Returns accepted, err. BUSY preserves the prior state. Acceptance ends object actions and events.
-- JS owns native cleanup until it settles. Repeated calls share pending work. No polling is needed.
-- Optional callback(owner, data, err) reports the final result. Retry HOST_ERROR on the same handle.
-- detach cancels notification only. An unobserved Promise rejection gets one cleanup retry.
-- OUTCOME_UNKNOWN disables the handle for normal use. Never replay an uncertain destroy automatically.
function Shared:destroy(owner, callback)
    if callback ~= nil and type(callback) ~= "function" then return false, sdk_error("INVALID_ARGUMENT") end
    local object = states[self]
    if not object then return false, sdk_error("FORBIDDEN") end
    if not delivery.owns(owner, object.owner, object.url) then
        if not resources[object.ref] and not callback then return true end
        return false, sdk_error("FORBIDDEN")
    end
    return release_resource(object, owner, callback)
end

--- Show an ad or a Game Club page and return a request id.
function Shared:show(owner, callback)
    return start_resource_call(self, owner, "request", "show", {}, callback)
end

--- Hide a banner, splash ad or Game Club button synchronously.
function Shared:hide(owner)
    return command_resource(self, owner, "hide", {})
end

--- Load an interstitial or splash ad and return a request id.
function Shared:load(owner, callback)
    return start_resource_call(self, owner, "request", "load", {}, callback)
end

--- Apply the supplied layout fields to a banner, custom ad or Game Club button. Omitted fields keep their current values.
function Shared:style(owner, style)
    return command_resource(self, owner, "style", { style = style })
end

--- Read a layout snapshot from a banner, custom ad or Game Club button.
function Shared:get_style(owner)
    return query_resource(self, owner, "get_style")
end

--- Listen for a native object error. The event may contain errCode.
function Shared:on_error(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_error", {}, callback)
end

--- Listen for a native ad load event.
function Shared:on_load(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_load", {}, callback)
end

--- Listen for an ad close event. The host may include isEnded.
function Shared:on_close(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_close", {}, callback)
end

local Audio = { destroy = Shared.destroy, on_error = Shared.on_error }

--- Start playback on an audio handle.
function Audio:play(owner)
    return command_resource(self, owner, "play", {})
end

--- Pause the audio at its current position.
function Audio:pause(owner)
    return command_resource(self, owner, "pause", {})
end

--- Stop playback on an audio handle.
function Audio:stop(owner)
    return command_resource(self, owner, "stop", {})
end

--- Jump to a position in seconds from the start of the audio.
function Audio:seek(owner, seconds)
    return command_resource(self, owner, "seek", { seconds = seconds })
end

--- Set audio volume between 0 and 1.
function Audio:set_volume(owner, volume)
    return command_resource(self, owner, "set_volume", { volume = volume })
end

--- Read the current native audio volume. Zero is a valid result.
function Audio:get_volume(owner)
    return query_resource(self, owner, "get_volume")
end

--- Pass true to repeat playback and false to play once.
function Audio:set_loop(owner, loop)
    return command_resource(self, owner, "set_loop", { loop = loop })
end

--- Listen for the host to report that audio has started playing.
function Audio:on_play(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_play", {}, callback)
end

--- Listen for the host to report that audio was paused.
function Audio:on_pause(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_pause", {}, callback)
end

--- Listen for the end of audio playback. For an explicit stop, use on_stop.
function Audio:on_ended(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_ended", {}, callback)
end

--- Listen for the host to report that the audio is ready to play.
function Audio:on_canplay(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_canplay", {}, callback)
end

--- Listen for the host to report that audio was stopped.
function Audio:on_stop(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_stop", {}, callback)
end

local BannerAd = {
    destroy = Shared.destroy, show = Shared.show, hide = Shared.hide,
    style = Shared.style, get_style = Shared.get_style,
    on_load = Shared.on_load, on_error = Shared.on_error,
}

--- Listen for a banner resize. The event can include width and height.
function BannerAd:on_resize(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_resize", {}, callback)
end

local CustomAd = {
    destroy = Shared.destroy, show = Shared.show,
    style = Shared.style, get_style = Shared.get_style,
    on_load = Shared.on_load, on_close = Shared.on_close, on_error = Shared.on_error,
}

--- Request that the custom ad be hidden. The callback reports completion.
function CustomAd:hide(owner, callback)
    return start_resource_call(self, owner, "request", "hide", {}, callback)
end

--- Read whether the custom ad is visible. False is a valid result.
function CustomAd:is_show(owner)
    return query_resource(self, owner, "is_show")
end

--- Listen for the native custom ad hide event.
function CustomAd:on_hide(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_hide", {}, callback)
end

local InterstitialAd = {
    destroy = Shared.destroy, show = Shared.show, load = Shared.load,
    on_load = Shared.on_load, on_close = Shared.on_close, on_error = Shared.on_error,
}

local SplashAd = {
    destroy = Shared.destroy, show = Shared.show, hide = Shared.hide, load = Shared.load,
    on_load = Shared.on_load, on_close = Shared.on_close, on_error = Shared.on_error,
}

local ClubButton = {
    destroy = Shared.destroy, hide = Shared.hide,
    style = Shared.style, get_style = Shared.get_style,
}

--- Show the Game Club button synchronously.
function ClubButton:show(owner)
    return command_resource(self, owner, "show", {})
end

--- Listen for a Game Club button tap.
function ClubButton:on_tap(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_tap", {}, callback)
end

local ClubPage = { destroy = Shared.destroy, show = Shared.show }

--- Load a WeChat page such as the recommendation dialog using its openlink.
function ClubPage:load(owner, openlink, callback)
    return start_resource_call(self, owner, "request", "load", { openlink = openlink }, callback)
end

--- Observe ready, show, destroy or error. Recommendation status is optional on destroy.
function ClubPage:on_event(owner, event, callback)
    return start_resource_call(self, owner, "subscribe", "on_event", { event = event }, callback)
end

local handles = {
    audio = { __index = Audio },
    ["ads.banner"] = { __index = BannerAd },
    ["ads.custom"] = { __index = CustomAd },
    ["ads.interstitial"] = { __index = InterstitialAd },
    ["ads.splash"] = { __index = SplashAd },
    ["club.button"] = { __index = ClubButton },
    ["club.page"] = { __index = ClubPage },
}

function M.create(self, name, options)
    if type(options) ~= "table" or options.ref ~= nil then return nil, sdk_error("INVALID_ARGUMENT") end
    if next_ref >= transport.MAX_ID then return nil, sdk_error("BUSY") end
    next_ref = next_ref + 1
    local object = {
        owner = delivery.owner(self), url = msg.url(), name = name, ref = next_ref,
    }
    local args = { ref = object.ref }
    for key, value in pairs(options) do args[key] = value end
    resources[object.ref] = object
    local ok, err = command(name .. ".create", args)
    if not ok then
        resources[object.ref] = nil
        if err.code == "OUTCOME_UNKNOWN" then command(name .. ".release", { ref = object.ref }) end
        return nil, err
    end
    local handle = setmetatable({}, handles[name])
    states[handle] = object
    return handle
end

function M.detach(owner)
    for _, object in pairs(resources) do
        if object.owner == owner then release_resource(object) end
    end
end

function M.shutdown()
    for _, object in pairs(resources) do release_resource(object) end
end

return M
