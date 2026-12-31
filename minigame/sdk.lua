-- The SDK and pump share these tables within one Lua VM.
local content = require "minigame.content_mount"
local M = { VERSION = "0.5.0", ABI = 2 }
local ready, failure, pump
local resources, next_ref = {}, 0
local pending, tickets = {}, {}
local MAX_REQUESTS, MAX_SUBSCRIPTIONS = 32, 8
local BATCH_ITEMS, BATCH_BYTES = 16, 16384
local RESULT_BYTES = 4096
local POLL_INTERVAL = 0.1
-- Defold passes dt as a float. Avoid missing a deadline by a rounding error.
local POLL_TIME_TOLERANCE = 0.000001
-- A nonempty reply uses a 30-byte envelope plus one byte per item. JS budgets 32 instead of 30.
local POLL_BATCH_OVERHEAD = 32 - #'{"ok":true,"data":{"items":[]}}' + 1
local DELIVERY_ITEMS, DELIVERY_BYTES, DELIVERY_SECONDS = 64, 65536, 5
local next_id, next_ticket = 0, 0
local ticket_count, ticket_bytes = 0, 0
local pump_time = 0
local next_poll_time, poll_more
local message_name = hash("minigame_ready")
local max_id = 9007199254740991

local function sdk_error(code)
    return { code = code, message = code }
end

local function probe()
    if ready or failure then return ready, failure end
    if html5 and type(html5.run) == "function" then
        local ok, data = pcall(html5.run, '"defold-minigame:probe"')
        if ok and type(data) == "string" then
            local decoded, info = pcall(json.decode, data)
            if decoded and type(info) == "table" and info.brand == "defold-minigame" then
                if info.abi == M.ABI then ready = true else failure = sdk_error("ABI_MISMATCH") end
            end
        end
    end
    if not ready and not failure then failure = sdk_error("UNAVAILABLE") end
    return ready, failure
end

local function is_bridge_value(value, depth, seen)
    if depth > 12 then return false end
    local kind = type(value)
    if kind == "number" then
        return value == value and math.abs(value) < math.huge and (value % 1 ~= 0 or math.abs(value) <= max_id)
    end
    if kind ~= "table" then return kind == "boolean" or kind == "string" end
    if seen[value] then return false end
    seen[value] = true
    local size, largest = 0, 0
    for key, child in pairs(value) do
        if type(key) == "number" and key >= 1 and key % 1 == 0 then
            largest = math.max(largest, key)
        elseif type(key) ~= "string" then
            return false
        end
        size = size + 1
        if not is_bridge_value(child, depth + 1, seen) then return false end
    end
    seen[value] = nil
    if largest == 0 then return true end
    if size ~= largest then return false end
    for i = 1, size do if value[i] == nil then return false end end
    return true
end

local function has_field_count(value, expected)
    local n = 0
    for _ in pairs(value) do n = n + 1 end
    return n == expected
end

local function is_error(err)
    if type(err) ~= "table" or type(err.code) ~= "string" or err.code == ""
        or type(err.message) ~= "string" then return false end
    if err.hostCode == nil then return has_field_count(err, 2) end
    return has_field_count(err, 3) and (type(err.hostCode) == "string" or type(err.hostCode) == "number")
end

local function fail_protocol(op)
    ready = false
    failure = sdk_error("PROTOCOL_ERROR")
    if op == "query" or op == "poll" then return nil, failure end
    return nil, sdk_error("OUTCOME_UNKNOWN")
end

local function call_bridge(op, id, method, args)
    local available, err = probe()
    if not available then return nil, err end
    if op ~= "poll" and op ~= "stop" then
        if type(method) ~= "string" or type(args) ~= "table" or not is_bridge_value(args, 1, {}) then
            return nil, sdk_error("INVALID_ARGUMENT")
        end
    end
    local encoded, text = pcall(json.encode, { v = M.ABI, op = op, id = id, method = method, args = args })
    if not encoded then return nil, sdk_error("INVALID_ARGUMENT") end
    if #text > 4096 then return nil, sdk_error("TOO_LARGE") end
    local ran, raw = pcall(html5.run, text)
    local limit = op == "poll" and BATCH_BYTES or 4096
    if not ran or type(raw) ~= "string" or #raw > limit then return fail_protocol(op) end
    local decoded, reply = pcall(json.decode, raw, { decode_null_as_userdata = true })
    if not decoded or type(reply) ~= "table" or not has_field_count(reply, 2) or not is_bridge_value(reply, 0, {}) then
        return fail_protocol(op)
    end
    if reply.ok == false and is_error(reply.error) and reply.data == nil then return nil, reply.error end
    if reply.ok ~= true or reply.data == nil or reply.error ~= nil then return fail_protocol(op) end
    if op ~= "query" and op ~= "poll" and (type(reply.data) ~= "table" or next(reply.data)) then
        return fail_protocol(op)
    end
    return reply.data, nil, #raw
end

-- Resource and content methods use dedicated SDK wrappers.
local function reserved(method)
    if type(method) ~= "string" then return false end
    return method:match("^content%.") or method:match("^audio%.") or method:match("^club%.button%.") or method:match("^club%.page%.")
        or (method:match("^ads%.") and method ~= "ads.rewarded.show" and method ~= "ads.rewarded.load")
end

local function command(method, args)
    local _, err = call_bridge("command", nil, method, args)
    return err == nil, err
end

--- Check err before using the result. A successful query can return false.
function M.query(method, args)
    if reserved(method) then return nil, sdk_error("FORBIDDEN") end
    local data, err = call_bridge("query", nil, method, args)
    return data, err
end

--- Run a synchronous service command. The success flag reports command acceptance.
function M.command(method, args)
    if reserved(method) then return false, sdk_error("FORBIDDEN") end
    return command(method, args)
end

local function reserve_callback(self, op, callback, method)
    if type(callback) ~= "function" then return nil, sdk_error("INVALID_ARGUMENT") end
    if next_id >= max_id then return nil, sdk_error("BUSY") end
    -- A shared stage consumes a JS request, while its users consume Lua delivery slots.
    local staging = method == "content.stage"
    local n = 0
    for _, item in pairs(pending) do
        if item.op == op and item.staging_request == staging then n = n + 1 end
    end
    if n >= (op == "request" and MAX_REQUESTS or MAX_SUBSCRIPTIONS) then return nil, sdk_error("BUSY") end
    next_id = next_id + 1
    local id = next_id
    self.__minigame_instance = self.__minigame_instance or {}
    pending[id] = {
        owner = self.__minigame_instance, url = msg.url(), callback = callback,
        op = op, method = method, staging_request = staging,
    }
    return id
end

local function start_async_call(self, op, method, args, callback)
    local id, issue = reserve_callback(self, op, callback, method)
    if not id then return nil, issue end
    local _, err = call_bridge(op, id, method, args)
    if err then
        pending[id] = nil
        return nil, err
    end
    return id
end

--- Send a request with one result. Forward on_message on the component that makes the request.
function M.request(self, method, args, callback)
    if reserved(method) then return nil, sdk_error("FORBIDDEN") end
    return start_async_call(self, "request", method, args, callback)
end

--- Subscribe from the component that will receive the events. Keep the id to stop delivery early.
function M.subscribe(self, method, args, callback)
    if reserved(method) then return nil, sdk_error("FORBIDDEN") end
    return start_async_call(self, "subscribe", method, args, callback)
end

local function discard_ticket(ticket)
    local record = tickets[ticket]
    tickets[ticket] = nil
    ticket_count = ticket_count - 1
    ticket_bytes = ticket_bytes - record.size
end

local function stop_delivery(id)
    local entry = pending[id]
    local needs_host_stop = not entry.terminal_queued
    pending[id] = nil
    for ticket, record in pairs(tickets) do
        if record.item.id == id then discard_ticket(ticket) end
    end
    if entry.content then
        local ok, code = content.release(entry.content, entry.owner)
        if not ok then return false, sdk_error(code) end
        return true
    end
    local err
    if needs_host_stop then
        local _
        _, err = call_bridge("stop", id)
    end
    local object = entry.release
    if object and object.release_id == id then
        command(object.name .. ".release", { ref = object.ref, abandoned = true })
    end
    return err == nil, err
end

local function stop_owned(self, id, expected_method)
    if type(id) ~= "number" or id < 1 or id % 1 ~= 0 then return false, sdk_error("INVALID_ARGUMENT") end
    local entry = pending[id]
    if not entry then return true end
    if entry.owner ~= self.__minigame_instance then return false, sdk_error("FORBIDDEN") end
    if expected_method and (entry.op ~= "subscribe" or entry.method ~= expected_method) then
        return false, sdk_error("UNSUPPORTED")
    end
    return stop_delivery(id)
end

--- Discard queued callbacks for this id. The host operation may continue.
function M.stop(self, id)
    return stop_owned(self, id)
end

function M._stop_subscription(self, id, method)
    return stop_owned(self, id, method)
end

local function remove_archive(name)
    return command("content.release", { name = name })
end

--- Acquire a declared ZIP. The callback runs after the pump confirms the mount.
function M.load_content(self, name, callback)
    if type(name) ~= "string" or type(callback) ~= "function" then return nil, sdk_error("INVALID_ARGUMENT") end
    for _, entry in pairs(pending) do
        if entry.content == name and entry.owner == self.__minigame_instance then return nil, sdk_error("BUSY") end
    end
    local info, err = call_bridge("query", nil, "content.info", { name = name })
    if err then return nil, err end
    if type(info) ~= "table" or info.uri ~= "zip:/tmp/defold-minigame-content/" .. name .. ".zip"
        or type(info.timeoutMs) ~= "number" or info.timeoutMs <= 0 then
        return fail_protocol("query")
    end
    local id, issue = reserve_callback(self, "request", callback)
    if not id then return nil, issue end
    local code = content.acquire(name, pending[id].owner, id, info, pump_time, remove_archive)
    if code then
        pending[id] = nil
        return nil, sdk_error(code)
    end
    pending[id].content = name
    return id
end

--- Release this component's use of a ZIP after unloading the scenes that depend on it.
function M.unload_content(self, name)
    if type(name) ~= "string" or name == "" then return false, sdk_error("INVALID_ARGUMENT") end
    local owner = self.__minigame_instance
    if not owner then return true end
    for id, entry in pairs(pending) do
        if entry.content == name and entry.owner == owner then
            return stop_delivery(id)
        end
    end
    local ok, code = content.release(name, owner)
    if not ok then return false, sdk_error(code) end
    return true
end

local Object = {}
Object.__index = Object

local function resource_error(object, self)
    if self.__minigame_instance ~= object.owner or msg.url() ~= object.url then return sdk_error("FORBIDDEN") end
    if object.releasing or resources[object.ref] ~= object then return sdk_error("RELEASED") end
end

local function release_resource(object, owner, callback)
    local ok, err
    if callback then
        ok, err = start_async_call(owner, "request", object.name .. ".release_result", { ref = object.ref }, callback)
    elseif not owner and object.releasing then
        ok, err = command(object.name .. ".release", { ref = object.ref, abandoned = true })
    else
        ok, err = command(object.name .. ".release", { ref = object.ref })
    end
    -- A refused request has no effects. A lost reply may follow a native destroy.
    if not ok and owner and err.code ~= "OUTCOME_UNKNOWN" then return false, err end
    object.release_id = callback and ok or nil
    if object.release_id then pending[object.release_id].release = object end
    object.releasing = true
    for id, entry in pairs(pending) do
        if entry.resource == object then stop_delivery(id) end
    end
    -- Only the owner may decide to retry an unknown outcome. Detach must not replay it.
    resources[object.ref] = nil
    return ok ~= nil and ok ~= false, err
end

local function create_resource(self, name, options)
    if type(options) ~= "table" or options.ref ~= nil then return nil, sdk_error("INVALID_ARGUMENT") end
    if next_ref >= max_id then return nil, sdk_error("BUSY") end
    next_ref = next_ref + 1
    self.__minigame_instance = self.__minigame_instance or {}
    local object = setmetatable({
        owner = self.__minigame_instance, url = msg.url(), name = name, ref = next_ref,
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
    local id, err = start_async_call(self, op, object.name .. "." .. action, args, callback)
    if id then pending[id].resource = object end
    return id, err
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

--- Create an inner audio instance. For packaged audio, pass its path as options.src.
function M.create_audio(self, options)
    return create_resource(self, "audio", options)
end

--- Create a banner with options.adUnitId and options.style.
function M.create_banner(self, options)
    return create_resource(self, "ads.banner", options)
end

--- Create a custom ad with options.adUnitId and options.style.
function M.create_custom_ad(self, options)
    return create_resource(self, "ads.custom", options)
end

--- Create an interstitial for options.adUnitId.
function M.create_interstitial(self, options)
    return create_resource(self, "ads.interstitial", options)
end

--- Create a splash ad for options.adUnitId when the host exposes that ad format.
function M.create_splash(self, options)
    return create_resource(self, "ads.splash", options)
end

--- Create a WeChat Game Club button. Pass its type and layout in options.
function M.create_club_button(self, options)
    return create_resource(self, "club.button", options)
end

--- Create a WeChat Game Club page manager. Pass the openlink when loading the page.
function M.create_club_page(self, options)
    return create_resource(self, "club.page", options or {})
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
    local data, err = call_bridge("query", nil, self.name .. ".get_volume", { ref = self.ref })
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
    local data, err = call_bridge("query", nil, self.name .. ".get_style", { ref = self.ref })
    return data, err
end

--- Read whether the custom ad is visible. False is a valid result.
function Object:is_show(owner)
    local issue = resource_error(self, owner)
    if issue then return nil, issue end
    local data, err = call_bridge("query", nil, self.name .. ".is_show", { ref = self.ref })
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

--- Call from final to stop this component's delivery and release its resources.
function M.detach(self)
    for _, object in pairs(resources) do
        if object.owner == self.__minigame_instance then release_resource(object) end
    end
    for id, entry in pairs(pending) do
        if entry.owner == self.__minigame_instance then stop_delivery(id) end
    end
    content.detach(self.__minigame_instance)
    self.__minigame_instance = nil
end

local function post_component_ticket(entry, item, size)
    if item.kind ~= "event" then entry.terminal_queued = true end
    next_ticket = next_ticket + 1
    tickets[next_ticket] = { item = item, size = size, expires = pump_time + DELIVERY_SECONDS }
    ticket_count = ticket_count + 1
    ticket_bytes = ticket_bytes + size
    local ok = pcall(msg.post, entry.url, message_name, { ticket = next_ticket })
    if not ok then stop_delivery(item.id) end
end

local function route_bridge_item(item, size)
    local entry = pending[item.id]
    if not entry then return end
    if entry.staging_request then
        pending[item.id] = nil
        entry.callback(item.data, item.error, pump_time)
    else
        post_component_ticket(entry, item, size)
    end
end

--- Forward from the receiving component's on_message. Returns true for SDK messages, including expired tickets.
function M.on_message(self, message_id, message, sender)
    if message_id ~= message_name then return false end
    local record = tickets[message.ticket]
    if not record or sender ~= pump then return true end
    local item = record.item
    local entry = pending[item.id]
    if not entry or entry.owner ~= self.__minigame_instance or entry.url ~= msg.url() then return true end
    discard_ticket(message.ticket)
    if item.kind ~= "event" then pending[item.id] = nil end
    local object = entry.release
    if object and object.release_id == item.id and item.error and item.error.code == "HOST_ERROR" then
        -- Keep only failed handles for detach. A retry issued inside the callback supersedes this one.
        resources[object.ref] = object
    end
    if entry.content and item.ok and not content.is_ready(entry.content, entry.owner) then
        content.release(entry.content, entry.owner)
        item.data, item.error = nil, sdk_error("MOUNT_UNKNOWN")
    end
    local ok = pcall(entry.callback, self, item.data, item.error)
    if not ok then print("[minigame] callback failed") end
    return true
end

local function validate_poll_batch(items)
    if type(items) ~= "table" or #items > BATCH_ITEMS then return false end
    local ended, sizes, total = {}, {}, 0
    if not has_field_count(items, #items) then return false end
    for key = 1, #items do
        local item = items[key]
        if type(item) ~= "table" or type(item.id) ~= "number"
            or item.id < 1 or item.id % 1 ~= 0 or item.id > next_id or ended[item.id] then return false end
        local entry = pending[item.id]
        if entry and (entry.content or entry.terminal_queued or (entry.op == "request") ~= (item.kind == "result")) then
            return false
        end
        if item.kind == "result" then
            if type(item.ok) ~= "boolean" or not has_field_count(item, 4) then return false end
        elseif (item.kind ~= "end" and item.kind ~= "event") or not has_field_count(item, 3) or item.ok ~= nil then
            return false
        end
        if item.kind == "end" or item.ok == false then
            if not is_error(item.error) or item.data ~= nil then return false end
        elseif item.data == nil or item.error ~= nil then
            return false
        end
        local ok, encoded = pcall(json.encode, item)
        if not ok or #encoded > RESULT_BYTES then return false end
        sizes[key] = #encoded
        total = total + #encoded
        if total > BATCH_BYTES then return false end
        if item.kind ~= "event" then ended[item.id] = true end
    end
    return sizes
end

-- A stage reply is consumed by the pump before the native mount is submitted.
local stage_owner = {}
local function request_archive_stage(name, complete)
    local id, err = start_async_call(stage_owner, "request", "content.stage", { name = name }, complete)
    if not id then complete(nil, err, pump_time) end
end

local function post_mount_result(id, name, code)
    if ticket_count >= DELIVERY_ITEMS or ticket_bytes + 192 > DELIVERY_BYTES then return false end
    local item = { id = id, kind = "result", ok = not code }
    if code then item.error = sdk_error(code) else item.data = { name = name } end
    local entry = pending[id]
    if entry then post_component_ticket(entry, item, 192) end
    return true
end

function M._attach()
    assert(not pump, "Duplicate minigame pump")
    pump = msg.url()
    next_poll_time, poll_more = pump_time, false
end

function M._update(dt)
    assert(pump == msg.url(), "Only the registered pump may poll")
    pump_time = pump_time + dt

    for _, record in pairs(tickets) do
        if record.expires <= pump_time then
            print("[minigame] delivery expired, check sdk.on_message")
            stop_delivery(record.item.id)
        end
    end

    content.update(pump_time, request_archive_stage, post_mount_result)
    if ticket_count > DELIVERY_ITEMS - BATCH_ITEMS or ticket_bytes > DELIVERY_BYTES - BATCH_BYTES then return end

    local active = false
    for _, entry in pairs(pending) do
        if not entry.terminal_queued and not entry.content then
            active = true
            break
        end
    end

    if not active then
        poll_more = false
        return
    end

    if not poll_more and pump_time + POLL_TIME_TOLERANCE < next_poll_time then return end
    next_poll_time = pump_time + POLL_INTERVAL
    poll_more = false

    local data, _, bytes = call_bridge("poll")
    local sizes = type(data) == "table" and has_field_count(data, 1) and validate_poll_batch(data.items)
    if not sizes then
        fail_protocol("poll")
        -- Leave excess failures pending for the next update.
        for id, entry in pairs(pending) do
            if ticket_count >= DELIVERY_ITEMS or ticket_bytes + 128 > DELIVERY_BYTES then break end
            if not entry.terminal_queued and not entry.content then
                local code = entry.op == "request" and "OUTCOME_UNKNOWN" or "PROTOCOL_ERROR"
                route_bridge_item({ kind = "end", id = id, error = sdk_error(code) }, 128)
            end
        end
        return
    end

    local count = #data.items
    -- The next queued item may have hit the byte budget even when fewer than 16 arrived.
    poll_more = count == BATCH_ITEMS or (count > 0 and bytes + POLL_BATCH_OVERHEAD + RESULT_BYTES + 1 > BATCH_BYTES)
    for i, item in ipairs(data.items) do route_bridge_item(item, sizes[i]) end
end

function M._shutdown()
    if pump ~= msg.url() then return end
    for id in pairs(pending) do stop_delivery(id) end
    for _, object in pairs(resources) do release_resource(object) end
    content.shutdown()
    pump = nil
end

return M
