local transport = require "minigame.internal.transport"
local delivery = require "minigame.internal.delivery"
local M = {}
local resources, next_ref = {}, 0
local sdk_error = transport.error
local command = transport.command

local Object = {}
Object.__index = Object

local function resource_error(object, self)
    if self.__minigame_instance ~= object.owner or msg.url() ~= object.url then return sdk_error("FORBIDDEN") end
    if object.releasing or resources[object.ref] ~= object then return sdk_error("RELEASED") end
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

function M.create(self, name, options)
    if type(options) ~= "table" or options.ref ~= nil then return nil, sdk_error("INVALID_ARGUMENT") end
    if next_ref >= transport.MAX_ID then return nil, sdk_error("BUSY") end
    next_ref = next_ref + 1
    local object = setmetatable({
        owner = delivery.owner(self), url = msg.url(), name = name, ref = next_ref,
    }, Object)
    local args = { ref = object.ref }
    for key, value in pairs(options) do args[key] = value end
    resources[object.ref] = object
    local ok, err = command(name .. ".create", args)
    if not ok then
        resources[object.ref] = nil
        if err.code == "OUTCOME_UNKNOWN" then command(name .. ".release", { ref = object.ref }) end
        return nil, err
    end
    return object
end

local function command_resource(object, self, action, args)
    local err = resource_error(object, self)
    if err then return false, err end
    args.ref = object.ref
    return command(object.name .. "." .. action, args)
end

local function start_resource_call(object, self, op, action, args, callback)
    local issue = resource_error(object, self)
    if issue then return nil, issue end
    args.ref = object.ref
    return delivery.start(self, op, object.name .. "." .. action, args, callback, object)
end

--- Returns accepted, err. BUSY leaves the object usable. Acceptance stops its actions and events.
-- Optional callback(owner, data, err) reports completion. Retry an explicit failure on this handle.
-- Detaching stops notifications only. An unobserved rejection gets one cleanup retry.
function Object:destroy(owner, callback)
    if callback ~= nil and type(callback) ~= "function" then return false, sdk_error("INVALID_ARGUMENT") end
    if self.owner ~= owner.__minigame_instance or self.url ~= msg.url() then
        if not resources[self.ref] and not callback then return true end
        return false, sdk_error("FORBIDDEN")
    end
    return release_resource(self, owner, callback)
end


--- Start playback on an audio handle.
function Object:play(owner)
    return command_resource(self, owner, "play", {})
end

--- Pause the audio at its current position.
function Object:pause(owner)
    return command_resource(self, owner, "pause", {})
end

--- Stop playback on an audio handle.
function Object:stop(owner)
    return command_resource(self, owner, "stop", {})
end

--- Jump to a position in seconds from the start of the audio.
function Object:seek(owner, seconds)
    return command_resource(self, owner, "seek", { seconds = seconds })
end

--- Set audio volume between 0 and 1.
function Object:set_volume(owner, volume)
    return command_resource(self, owner, "set_volume", { volume = volume })
end

--- Read the current native audio volume. Zero is a valid result.
function Object:get_volume(owner)
    local issue = resource_error(self, owner)
    if issue then return nil, issue end
    local data, err = transport.query(self.name .. ".get_volume", { ref = self.ref })
    return data, err
end

--- Pass true to repeat playback and false to play once.
function Object:set_loop(owner, loop)
    return command_resource(self, owner, "set_loop", { loop = loop })
end

--- Read a layout snapshot from a banner, custom ad or Game Club button.
function Object:get_style(owner)
    local issue = resource_error(self, owner)
    if issue then return nil, issue end
    local data, err = transport.query(self.name .. ".get_style", { ref = self.ref })
    return data, err
end

--- Read whether the custom ad is visible. False is a valid result.
function Object:is_show(owner)
    local issue = resource_error(self, owner)
    if issue then return nil, issue end
    local data, err = transport.query(self.name .. ".is_show", { ref = self.ref })
    return data, err
end

--- Listen for the native custom ad hide event.
function Object:on_hide(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_hide", {}, callback)
end

--- Hide a custom ad with a callback. Banner, splash and Game Club button handles return a synchronous result when supported.
function Object:hide(owner, callback)
    if self.name == "ads.custom" then return start_resource_call(self, owner, "request", "hide", {}, callback) end
    return command_resource(self, owner, "hide", {})
end

--- Apply the supplied layout fields to a banner, custom ad or Game Club button. Omitted fields keep their current values.
function Object:style(owner, style)
    return command_resource(self, owner, "style", { style = style })
end

--- Show a Game Club button synchronously. For ads and Game Club pages, pass a callback and receive a request id.
function Object:show(owner, callback)
    if self.name == "club.button" then return command_resource(self, owner, "show", {}) end
    return start_resource_call(self, owner, "request", "show", {}, callback)
end

--- Use load(owner, callback) for an interstitial or splash ad. For a Game Club page, pass openlink before the callback.
function Object:load(owner, openlink, callback)
    if self.name ~= "club.page" and type(openlink) == "function" and callback == nil then
        callback = openlink
        openlink = nil
    end
    return start_resource_call(self, owner, "request", "load", { openlink = openlink }, callback)
end

--- Listen for the host to report that audio has started playing.
function Object:on_play(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_play", {}, callback)
end

--- Listen for the host to report that audio was paused.
function Object:on_pause(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_pause", {}, callback)
end

--- Listen for the end of audio playback. For an explicit stop, use on_stop.
function Object:on_ended(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_ended", {}, callback)
end

--- Listen for a native object error. The event may contain errCode.
function Object:on_error(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_error", {}, callback)
end

--- Listen for the host to report that the audio is ready to play.
function Object:on_canplay(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_canplay", {}, callback)
end

--- Listen for the host to report that audio was stopped.
function Object:on_stop(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_stop", {}, callback)
end

--- Listen for a native ad load event.
function Object:on_load(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_load", {}, callback)
end

--- Listen for a banner resize. The event can include width and height.
function Object:on_resize(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_resize", {}, callback)
end

--- Listen for an ad close event. The host may include isEnded.
function Object:on_close(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_close", {}, callback)
end

--- Listen for a Game Club button tap.
function Object:on_tap(owner, callback)
    return start_resource_call(self, owner, "subscribe", "on_tap", {}, callback)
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
