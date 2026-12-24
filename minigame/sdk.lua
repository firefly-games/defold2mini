-- ABI 2. One module per game, component identity stays local to Lua.
local content = require "minigame.content_mount"
local M = { VERSION = "0.5.0", ABI = 2 }
local ready, failure, pump
local resources, next_ref = {}, 0
local pending, tickets = {}, {}
local MAX_REQUESTS, MAX_SUBSCRIPTIONS = 32, 8
local BATCH_ITEMS, BATCH_BYTES = 16, 16384
local DELIVERY_ITEMS, DELIVERY_BYTES, DELIVERY_SECONDS = 64, 65536, 5
local next_id, next_ticket, tick, count, bytes = 0, 0, 0, 0, 0
local message_name = hash("minigame_ready")
local max_id = 9007199254740991

local function problem(code)
    return { code = code, message = code }
end

local function probe()
    if ready or failure then return ready, failure end
    if html5 and type(html5.run) == "function" then
        local ok, data = pcall(html5.run, '"defold-minigame:probe"')
        if ok and type(data) == "string" then
            local decoded, info = pcall(json.decode, data)
            if decoded and type(info) == "table" and info.brand == "defold-minigame" then
                if info.abi == M.ABI then ready = true else failure = problem("ABI_MISMATCH") end
            end
        end
    end
    if not ready and not failure then failure = problem("UNAVAILABLE") end
    return ready, failure
end

local function valid(value, depth, seen)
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
        if not valid(child, depth + 1, seen) then return false end
    end
    seen[value] = nil
    if largest == 0 then return true end
    if size ~= largest then return false end
    for i = 1, size do if value[i] == nil then return false end end
    return true
end

local function fields(value, expected)
    local n = 0
    for _ in pairs(value) do n = n + 1 end
    return n == expected
end

local function is_error(err)
    if type(err) ~= "table" or type(err.code) ~= "string" or err.code == ""
        or type(err.message) ~= "string" then return false end
    if err.hostCode == nil then return fields(err, 2) end
    return fields(err, 3) and (type(err.hostCode) == "string" or type(err.hostCode) == "number")
end

local function broken(op)
    ready = false
    failure = problem("PROTOCOL_ERROR")
    if op == "query" or op == "poll" then return nil, failure end
    return nil, problem("OUTCOME_UNKNOWN")
end

local function send(op, id, method, args)
    local available, err = probe()
    if not available then return nil, err end
    if op ~= "poll" and op ~= "stop" then
        if type(method) ~= "string" or type(args) ~= "table" or not valid(args, 1, {}) then
            return nil, problem("INVALID_ARGUMENT")
        end
    end
    local ok, text = pcall(json.encode, { v = M.ABI, op = op, id = id, method = method, args = args })
    if not ok then return nil, problem("INVALID_ARGUMENT") end
    if #text > 4096 then return nil, problem("TOO_LARGE") end
    local ran, raw = pcall(html5.run, text)
    local limit = op == "poll" and BATCH_BYTES or 4096
    if not ran or type(raw) ~= "string" or #raw > limit then return broken(op) end
    local decoded, reply = pcall(json.decode, raw, { decode_null_as_userdata = true })
    if not decoded or type(reply) ~= "table" or not fields(reply, 2) or not valid(reply, 0, {}) then return broken(op) end
    if reply.ok == false and is_error(reply.error) and reply.data == nil then return nil, reply.error end
    if reply.ok ~= true or reply.data == nil or reply.error ~= nil then return broken(op) end
    if op ~= "query" and op ~= "poll" and (type(reply.data) ~= "table" or next(reply.data)) then
        return broken(op)
    end
    return reply.data, nil, #raw
end

-- Resource operations are internal. Never allow a guessed reference to bypass ownership.
local function reserved(method)
    if type(method) ~= "string" then return false end
    return method:match("^content%.") or method:match("^audio%.") or method:match("^club%.button%.") or method:match("^club%.page%.")
        or (method:match("^ads%.") and method ~= "ads.rewarded.show" and method ~= "ads.rewarded.load")
end

local function command(method, args)
    local _, err = send("command", nil, method, args)
    return err == nil, err
end

--- Reads synchronously. Returns the value or nil and an error.
function M.query(method, args)
    if reserved(method) then return nil, problem("FORBIDDEN") end
    local data, err = send("query", nil, method, args)
    return data, err
end

--- Executes a synchronous action. Returns ok and an optional error.
function M.command(method, args)
    if reserved(method) then return false, problem("FORBIDDEN") end
    return command(method, args)
end

local function reserve(self, op, callback)
    if type(callback) ~= "function" then return nil, problem("INVALID_ARGUMENT") end
    if next_id >= max_id then return nil, problem("BUSY") end
    local n = 0
    for _, item in pairs(pending) do
        if item.op == op then n = n + 1 end
    end
    if n >= (op == "request" and MAX_REQUESTS or MAX_SUBSCRIPTIONS) then return nil, problem("BUSY") end
    next_id = next_id + 1
    local id = next_id
    self.__minigame_instance = self.__minigame_instance or {}
    pending[id] = { owner = self.__minigame_instance, url = msg.url(), callback = callback, op = op }
    return id
end

local function begin(self, op, method, args, callback)
    local id, issue = reserve(self, op, callback)
    if not id then return nil, issue end
    local _, err = send(op, id, method, args)
    if err then
        pending[id] = nil
        return nil, err
    end
    return id
end

--- Requests a single result in this component. Returns an id or nil and an error.
function M.request(self, method, args, callback)
    if reserved(method) then return nil, problem("FORBIDDEN") end
    return begin(self, "request", method, args, callback)
end

--- Registers repeated events for this component until stop or detach. Returns an id or nil and an error.
function M.subscribe(self, method, args, callback)
    if reserved(method) then return nil, problem("FORBIDDEN") end
    return begin(self, "subscribe", method, args, callback)
end

local function drop(ticket)
    local record = tickets[ticket]
    tickets[ticket] = nil
    count = count - 1
    bytes = bytes - record.size
end

local function stop(id)
    local entry = pending[id]
    local active = not entry.done
    pending[id] = nil
    for ticket, record in pairs(tickets) do
        if record.item.id == id then drop(ticket) end
    end
    if entry.content then
        local ok, code = content.release(entry.content, entry.owner)
        if not ok then return false, problem(code) end
        return true
    end
    if not active then return true end
    local _, err = send("stop", id)
    return err == nil, err
end

--- Stops the owning component's local delivery. Returns ok and an optional error.
function M.stop(self, id)
    if type(id) ~= "number" or id < 1 or id % 1 ~= 0 then return false, problem("INVALID_ARGUMENT") end
    if not pending[id] then return true end
    if pending[id].owner ~= self.__minigame_instance then return false, problem("FORBIDDEN") end
    return stop(id)
end

local function remove_archive(name)
    return command("content.release", { name = name })
end

--- Acquires a declared ZIP for this component. Returns an id or nil and an error.
-- The callback runs after mount verification. Unload after releasing dependent scenes.
function M.load_content(self, name, callback)
    if type(name) ~= "string" or type(callback) ~= "function" then return nil, problem("INVALID_ARGUMENT") end
    for _, entry in pairs(pending) do
        if entry.content == name and entry.owner == self.__minigame_instance then return nil, problem("BUSY") end
    end
    local info, err = send("query", nil, "content.info", { name = name })
    if err then return nil, err end
    if type(info) ~= "table" or info.uri ~= "zip:/tmp/defold-minigame-content/" .. name .. ".zip"
        or type(info.timeoutMs) ~= "number" or info.timeoutMs <= 0 then
        return broken("query")
    end
    local id, issue = reserve(self, "request", callback)
    if not id then return nil, issue end
    local code = content.acquire(name, pending[id].owner, id, info, tick, remove_archive)
    if code then
        pending[id] = nil
        return nil, problem(code)
    end
    pending[id].content = name
    return id
end

--- Releases this component's interest. Returns ok and an optional unmount or deletion error.
function M.unload_content(self, name)
    if type(name) ~= "string" or name == "" then return false, problem("INVALID_ARGUMENT") end
    local owner = self.__minigame_instance
    if not owner then return true end
    for id, entry in pairs(pending) do
        if entry.content == name and entry.owner == owner then
            return stop(id)
        end
    end
    local ok, code = content.release(name, owner)
    if not ok then return false, problem(code) end
    return true
end

local Object = {}
Object.__index = Object

local function owns(object, self)
    return resources[object.ref] == object and self.__minigame_instance == object.owner and msg.url() == object.url
end

local function release(object)
    resources[object.ref] = nil
    for id, entry in pairs(pending) do
        if entry.resource == object then stop(id) end
    end
    return command(object.name .. ".release", { ref = object.ref })
end

local function create(self, name, options)
    if type(options) ~= "table" or options.ref ~= nil then return nil, problem("INVALID_ARGUMENT") end
    if next_ref >= max_id then return nil, problem("BUSY") end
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

local function control(object, self, action, args)
    if not owns(object, self) then return false, problem("FORBIDDEN") end
    args.ref = object.ref
    return command(object.name .. "." .. action, args)
end

local function listen(object, self, op, action, args, callback)
    if not owns(object, self) then return nil, problem("FORBIDDEN") end
    args.ref = object.ref
    local id, err = begin(self, op, object.name .. "." .. action, args, callback)
    if id then pending[id].resource = object end
    return id, err
end

--- Releases this instance's native resource and stops its callbacks. Repeated calls are safe.
function Object:destroy(owner)
    if not resources[self.ref] then return true end
    if not owns(self, owner) then return false, problem("FORBIDDEN") end
    return release(self)
end

--- Creates audio for this component. Returns a handle or nil and an error. Destroy or detach in final.
function M.create_audio(self, options)
    return create(self, "audio", options)
end

--- Creates ads.banner for this component. Returns a handle or nil and an error. Destroy or detach in final.
function M.create_banner(self, options)
    return create(self, "ads.banner", options)
end

--- Creates ads.custom for this component. Returns a handle or nil and an error. Destroy or detach in final.
function M.create_custom_ad(self, options)
    return create(self, "ads.custom", options)
end

--- Creates ads.interstitial for this component. Returns a handle or nil and an error. Destroy or detach in final.
function M.create_interstitial(self, options)
    return create(self, "ads.interstitial", options)
end

--- Creates ads.splash for this component. Returns a handle or nil and an error. Destroy or detach in final.
function M.create_splash(self, options)
    return create(self, "ads.splash", options)
end

--- Creates club.button for this component. Returns a handle or nil and an error. Destroy or detach in final.
function M.create_club_button(self, options)
    return create(self, "club.button", options)
end

--- Creates club.page for this component. Returns a handle or nil and an error. Destroy or detach in final.
function M.create_club_page(self, options)
    return create(self, "club.page", options or {})
end

--- Synchronous play on a live resource. Returns ok and an optional error.
function Object:play(owner)
    return control(self, owner, "play", {})
end

--- Synchronous pause on a live resource. Returns ok and an optional error.
function Object:pause(owner)
    return control(self, owner, "pause", {})
end

--- Synchronous stop on a live resource. Returns ok and an optional error.
function Object:stop(owner)
    return control(self, owner, "stop", {})
end

--- Synchronous seek on a live resource. Returns ok and an optional error.
function Object:seek(owner, seconds)
    return control(self, owner, "seek", { seconds = seconds })
end

--- Sets audio gain from zero to one. Returns ok and an optional error.
function Object:set_volume(owner, volume)
    return control(self, owner, "set_volume", { volume = volume })
end

--- Reads audio gain from a live instance. Returns a number or nil and an error.
function Object:get_volume(owner)
    if not owns(self, owner) then return nil, problem("FORBIDDEN") end
    local data, err = send("query", nil, self.name .. ".get_volume", { ref = self.ref })
    return data, err
end

--- Sets audio looping. Returns ok and an optional error.
function Object:set_loop(owner, loop)
    return control(self, owner, "set_loop", { loop = loop })
end

--- Reads current native layout. Returns a snapshot or nil and an error.
function Object:get_style(owner)
    if not owns(self, owner) then return nil, problem("FORBIDDEN") end
    local data, err = send("query", nil, self.name .. ".get_style", { ref = self.ref })
    return data, err
end

--- Reads custom ad visibility. Returns a boolean or nil and an error.
function Object:is_show(owner)
    if not owns(self, owner) then return nil, problem("FORBIDDEN") end
    local data, err = send("query", nil, self.name .. ".is_show", { ref = self.ref })
    return data, err
end

--- Subscribes to custom ad hide events. Returns an id or nil and an error.
function Object:on_hide(owner, callback)
    return listen(self, owner, "subscribe", "on_hide", {}, callback)
end

--- Hides a custom ad asynchronously, or a banner or button synchronously.
function Object:hide(owner, callback)
    if self.name == "ads.custom" then return listen(self, owner, "request", "hide", {}, callback) end
    return control(self, owner, "hide", {})
end

--- Synchronous style on a live resource. Returns ok and an optional error.
function Object:style(owner, style)
    return control(self, owner, "style", { style = style })
end

--- Shows a club button synchronously or requests ad/page display and returns a request id.
function Object:show(owner, callback)
    if self.name == "club.button" then return control(self, owner, "show", {}) end
    return listen(self, owner, "request", "show", {}, callback)
end

--- Requests page or ad loading. Only pages require an openlink. Returns an id or nil and an error.
function Object:load(owner, openlink, callback)
    if self.name ~= "club.page" and type(openlink) == "function" and callback == nil then
        callback = openlink
        openlink = nil
    end
    return listen(self, owner, "request", "load", { openlink = openlink }, callback)
end

--- Subscribes to play until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_play(owner, callback)
    return listen(self, owner, "subscribe", "on_play", {}, callback)
end

--- Subscribes to pause until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_pause(owner, callback)
    return listen(self, owner, "subscribe", "on_pause", {}, callback)
end

--- Subscribes to ended until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_ended(owner, callback)
    return listen(self, owner, "subscribe", "on_ended", {}, callback)
end

--- Subscribes to error until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_error(owner, callback)
    return listen(self, owner, "subscribe", "on_error", {}, callback)
end

--- Subscribes to canplay until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_canplay(owner, callback)
    return listen(self, owner, "subscribe", "on_canplay", {}, callback)
end

--- Subscribes to stop until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_stop(owner, callback)
    return listen(self, owner, "subscribe", "on_stop", {}, callback)
end

--- Subscribes to load until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_load(owner, callback)
    return listen(self, owner, "subscribe", "on_load", {}, callback)
end

--- Subscribes to resize until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_resize(owner, callback)
    return listen(self, owner, "subscribe", "on_resize", {}, callback)
end

--- Subscribes to close until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_close(owner, callback)
    return listen(self, owner, "subscribe", "on_close", {}, callback)
end

--- Subscribes to tap until stop, destroy or detach. Returns an id or nil and an error.
function Object:on_tap(owner, callback)
    return listen(self, owner, "subscribe", "on_tap", {}, callback)
end

--- Releases pending work and resources for this component. Call from final.
function M.detach(self)
    for _, object in pairs(resources) do
        if object.owner == self.__minigame_instance then release(object) end
    end
    for id, entry in pairs(pending) do
        if entry.owner == self.__minigame_instance then stop(id) end
    end
    content.detach(self.__minigame_instance)
    self.__minigame_instance = nil
end

local function notify(item, size)
    local entry = pending[item.id]
    if not entry then return end
    if entry.stage then
        pending[item.id] = nil
        entry.callback(item.data, item.error, tick)
        return
    end
    if item.kind ~= "event" then entry.done = true end
    next_ticket = next_ticket + 1
    tickets[next_ticket] = { item = item, size = size, expires = tick + DELIVERY_SECONDS }
    count = count + 1
    bytes = bytes + size
    local ok = pcall(msg.post, entry.url, message_name, { ticket = next_ticket })
    if not ok then stop(item.id) end
end

--- Forwards a pump message to the owning component. Returns true for SDK messages.
function M.on_message(self, message_id, message, sender)
    if message_id ~= message_name then return false end
    local record = tickets[message.ticket]
    if not record or sender ~= pump then return true end
    local item = record.item
    local entry = pending[item.id]
    if not entry or entry.owner ~= self.__minigame_instance or entry.url ~= msg.url() then return true end
    drop(message.ticket)
    if item.kind ~= "event" then pending[item.id] = nil end
    if entry.content and item.ok and not content.is_ready(entry.content, entry.owner) then
        content.release(entry.content, entry.owner)
        item.data, item.error = nil, problem("MOUNT_UNKNOWN")
    end
    local ok = pcall(entry.callback, self, item.data, item.error)
    if not ok then print("[minigame] callback failed") end
    return true
end

local function batch_sizes(items)
    if type(items) ~= "table" or #items > BATCH_ITEMS then return false end
    local ended, sizes, total = {}, {}, 0
    if not fields(items, #items) then return false end
    for key = 1, #items do
        local item = items[key]
        if type(item) ~= "table" or type(item.id) ~= "number"
            or item.id < 1 or item.id % 1 ~= 0 or item.id > next_id or ended[item.id] then return false end
        local entry = pending[item.id]
        if entry and (entry.content or entry.done or (entry.op == "request") ~= (item.kind == "result")) then return false end
        if item.kind == "result" then
            if type(item.ok) ~= "boolean" or not fields(item, 4) then return false end
        elseif (item.kind ~= "end" and item.kind ~= "event") or not fields(item, 3) or item.ok ~= nil then
            return false
        end
        if item.kind == "end" or item.ok == false then
            if not is_error(item.error) or item.data ~= nil then return false end
        elseif item.data == nil or item.error ~= nil then
            return false
        end
        local ok, encoded = pcall(json.encode, item)
        if not ok or #encoded > 4096 then return false end
        sizes[key] = #encoded
        total = total + #encoded
        if total > BATCH_BYTES then return false end
        if item.kind ~= "event" then ended[item.id] = true end
    end
    return sizes
end

-- Staging is internal to the resident pump. No game callback runs here.
local stage_owner = {}
local function stage(name, complete)
    local id, err = begin(stage_owner, "request", "content.stage", { name = name }, complete)
    if id then
        pending[id].stage = true
    else
        complete(nil, err, tick)
    end
end

local function deliver_content(id, name, code)
    if count >= DELIVERY_ITEMS or bytes + 192 > DELIVERY_BYTES then return false end
    local item = { id = id, kind = "result", ok = not code }
    if code then item.error = problem(code) else item.data = { name = name } end
    notify(item, 192)
    return true
end

function M._attach()
    assert(not pump, "Duplicate minigame pump")
    pump = msg.url()
end

function M._update(dt)
    assert(pump == msg.url(), "Only the registered pump may poll")
    tick = tick + dt
    for ticket, record in pairs(tickets) do
        if record.expires <= tick then
            print("[minigame] delivery expired, check sdk.on_message")
            stop(record.item.id)
        end
    end
    content.update(tick, stage, deliver_content)
    if count > DELIVERY_ITEMS - BATCH_ITEMS or bytes > DELIVERY_BYTES - BATCH_BYTES then return end
    local active = false
    for _, entry in pairs(pending) do
        if not entry.done and not entry.content then
            active = true
            break
        end
    end
    if not active then return end
    local data = send("poll")
    local sizes = type(data) == "table" and fields(data, 1) and batch_sizes(data.items)
    if not sizes then
        broken("poll")
        -- Bound failure notifications as well. Resume draining on the next update.
        for id, entry in pairs(pending) do
            if count >= DELIVERY_ITEMS or bytes + 128 > DELIVERY_BYTES then break end
            if not entry.done and not entry.content then
                local code = entry.op == "request" and "OUTCOME_UNKNOWN" or "PROTOCOL_ERROR"
                notify({ kind = "end", id = id, error = problem(code) }, 128)
            end
        end
        return
    end
    for i, item in ipairs(data.items) do notify(item, sizes[i]) end
end

function M._shutdown()
    if pump ~= msg.url() then return end
    for id in pairs(pending) do stop(id) end
    for _, object in pairs(resources) do release(object) end
    pump = nil
end

return M
