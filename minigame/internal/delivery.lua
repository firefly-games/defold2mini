-- The resident pump and all components share one delivery queue per Lua VM.
local transport = require "minigame.internal.transport"
local content = require "minigame.internal.content_mount"
local M = {}
local pump
local pending, tickets = {}, {}
local MAX_REQUESTS, MAX_SUBSCRIPTIONS = 32, 8
local POLL_INTERVAL = 0.1
-- Three 33,333 µs wasm-web steps fall just over 1 µs short after float rounding.
local POLL_TIME_TOLERANCE = 0.000002
local DELIVERY_ITEMS, DELIVERY_BYTES, DELIVERY_SECONDS = 64, 65536, 5
local next_id, next_ticket = 0, 0
local ticket_count, ticket_bytes = 0, 0
local pump_time = 0
local next_poll_time, wake_through_id, polling_paused
local epoch, notified
local message_name = hash("minigame_ready")
local sdk_error = transport.error

function M.owner(self)
    self.__minigame_instance = self.__minigame_instance or {}
    return self.__minigame_instance
end

function M.owns(self, owner, url)
    return self.__minigame_instance == owner and msg.url() == url
end

local function reserve_callback(self, op, callback, method)
    if type(callback) ~= "function" then return nil, sdk_error("INVALID_ARGUMENT") end
    if next_id >= transport.MAX_ID then return nil, sdk_error("BUSY") end
    -- A shared stage consumes a JS request, while its users consume Lua delivery slots.
    local staging = method == "content.stage"
    local n = 0
    for _, item in pairs(pending) do
        if item.op == op and item.staging_request == staging then n = n + 1 end
    end
    if n >= (op == "request" and MAX_REQUESTS or MAX_SUBSCRIPTIONS) then return nil, sdk_error("BUSY") end
    next_id = next_id + 1
    local id = next_id
    pending[id] = {
        owner = M.owner(self), url = msg.url(), callback = callback,
        op = op, method = method, staging_request = staging,
    }
    return id
end

function M.start(self, op, method, args, callback, resource, on_finish)
    local id, issue = reserve_callback(self, op, callback, method)
    if not id then return nil, issue end
    local err = transport.start(op, id, method, args)
    if err then
        pending[id] = nil
        return nil, err
    end
    pending[id].resource = resource
    pending[id].on_finish = on_finish
    return id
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
    local err = needs_host_stop and transport.stop(id) or nil
    if entry.on_finish then entry.on_finish(id, nil, true) end
    return err == nil, err
end

function M.stop(self, id, expected_method)
    if type(id) ~= "number" or id < 1 or id % 1 ~= 0 then return false, sdk_error("INVALID_ARGUMENT") end
    local entry = pending[id]
    if not entry then return true end
    if not M.owns(self, entry.owner, entry.url) then return false, sdk_error("FORBIDDEN") end
    if expected_method and (entry.op ~= "subscribe" or entry.method ~= expected_method) then
        return false, sdk_error("UNSUPPORTED")
    end
    return stop_delivery(id)
end

function M.stop_resource(object)
    for id, entry in pairs(pending) do
        if entry.resource == object then stop_delivery(id) end
    end
end

local function remove_archive(name)
    return transport.command("content.release", { name = name })
end

function M.load_content(self, name, callback)
    if type(name) ~= "string" or type(callback) ~= "function" then return nil, sdk_error("INVALID_ARGUMENT") end
    for _, entry in pairs(pending) do
        if entry.content == name and entry.owner == self.__minigame_instance then return nil, sdk_error("BUSY") end
    end
    local info, err = transport.query("content.info", { name = name })
    if err then return nil, err end
    if type(info) ~= "table" or info.uri ~= "zip:/tmp/defold-minigame-content/" .. name .. ".zip"
        or type(info.timeoutMs) ~= "number" or info.timeoutMs <= 0 then
        return transport.fail_protocol("query")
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

function M.detach(self)
    local owner = self.__minigame_instance
    if not owner then return end
    self.__minigame_instance = nil
    for id, entry in pairs(pending) do
        if entry.owner == owner then stop_delivery(id) end
    end
    content.detach(owner)
    return owner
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

function M.on_message(self, message_id, message, sender)
    if message_id ~= message_name then return false end
    local record = tickets[message.ticket]
    if not record or sender ~= pump then return true end
    local item = record.item
    local entry = pending[item.id]
    if not entry or not M.owns(self, entry.owner, entry.url) then return true end
    discard_ticket(message.ticket)
    if item.kind ~= "event" then pending[item.id] = nil end
    if entry.on_finish then entry.on_finish(item.id, item.error, false) end
    if entry.content and item.ok and not content.is_ready(entry.content, entry.owner) then
        content.release(entry.content, entry.owner)
        item.data, item.error = nil, sdk_error("MOUNT_UNKNOWN")
    end
    local ok = pcall(entry.callback, self, item.data, item.error)
    if not ok then print("[minigame] callback failed") end
    return true
end

-- Check the entire batch before any callback can observe it.
local function matches_pending(items)
    for _, item in ipairs(items) do
        local entry = pending[item.id]
        if entry and (entry.content or entry.terminal_queued or (entry.op == "request") ~= (item.kind == "result")) then
            return false
        end
    end
    return true
end

-- A stage reply is consumed by the pump before the native mount is submitted.
local stage_owner = {}
local function request_archive_stage(name, complete)
    local id, err = M.start(stage_owner, "request", "content.stage", { name = name }, complete)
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

function M.attach()
    assert(not pump, "Duplicate minigame pump")
    local key
    if minigame_notify then epoch, key = minigame_notify.bind() end
    pump = msg.url()
    next_poll_time, wake_through_id, notified, polling_paused = pump_time, 0, false, false
    return epoch, key
end

function M.notify()
    if epoch and pump == msg.url() then notified = true end
end

-- IDs increase across stops. A request created after focus gain keeps its original deadline.
function M.set_focus(focused)
    if not pump or epoch then return end
    polling_paused = not focused
    wake_through_id = focused and next_id or 0
end

function M.update(dt)
    assert(pump == msg.url(), "Only the registered pump may poll")
    if dt > 0 and dt < math.huge then pump_time = pump_time + dt end

    for _, record in pairs(tickets) do
        if record.expires <= pump_time then
            print("[minigame] delivery expired, check sdk.on_message")
            stop_delivery(record.item.id)
        end
    end

    content.update(pump_time, request_archive_stage, post_mount_result)
    if ticket_count > DELIVERY_ITEMS - transport.BATCH_ITEMS or ticket_bytes > DELIVERY_BYTES - transport.BATCH_BYTES then return end

    -- Some hosts still advance frames after blur. Do not drain even a full batch.
    if polling_paused and not transport.failed() then return end
    local due = epoch and (notified or transport.failed())
        or (not epoch and pump_time + POLL_TIME_TOLERANCE >= next_poll_time)
    if not due and wake_through_id == 0 then return end
    local should_poll = false
    for id, entry in pairs(pending) do
        if (due or id <= wake_through_id) and not entry.terminal_queued and not entry.content then
            should_poll = true
            break
        end
    end
    wake_through_id, notified = 0, false
    if not should_poll then return end
    if epoch then
        -- Hide or cancellation may have overtaken a posted message.
        if not transport.failed() and not minigame_notify.more() then return end
    else
        next_poll_time = pump_time + POLL_INTERVAL
    end

    local items, sizes, full = transport.poll(next_id)
    if not items or not matches_pending(items) then
        if items then transport.fail_protocol("poll") end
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

    if full then wake_through_id = next_id end
    for i, item in ipairs(items) do route_bridge_item(item, sizes[i]) end
end

function M.shutdown()
    if pump ~= msg.url() then return end
    if epoch then
        minigame_notify.unbind(epoch)
        epoch = nil
    end
    for id in pairs(pending) do stop_delivery(id) end
    content.shutdown()
    pump = nil
    return true
end

return M
