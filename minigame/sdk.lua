-- ABI 2. One module per game, component identity stays local to Lua.
local M = {}
local ready, failure, pump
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
                if info.abi == 2 then ready = true else failure = problem("ABI_MISMATCH") end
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
    local ok, text = pcall(json.encode, { v = 2, op = op, id = id, method = method, args = args })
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

function M.query(method, args)
    local data, err = send("query", nil, method, args)
    return data, err
end

function M.command(method, args)
    local _, err = send("command", nil, method, args)
    return err == nil, err
end

local function begin(self, op, method, args, callback)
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
    local _, err = send(op, id, method, args)
    if err then
        pending[id] = nil
        return nil, err
    end
    return id
end

function M.request(self, method, args, callback)
    return begin(self, "request", method, args, callback)
end

function M.subscribe(self, method, args, callback)
    return begin(self, "subscribe", method, args, callback)
end

local function drop(ticket)
    local record = tickets[ticket]
    tickets[ticket] = nil
    count = count - 1
    bytes = bytes - record.size
end

local function stop(id)
    local active = not pending[id].done
    pending[id] = nil
    for ticket, record in pairs(tickets) do
        if record.item.id == id then drop(ticket) end
    end
    if not active then return true end
    local _, err = send("stop", id)
    return err == nil, err
end

function M.stop(self, id)
    if type(id) ~= "number" or id < 1 or id % 1 ~= 0 then return false, problem("INVALID_ARGUMENT") end
    if not pending[id] then return true end
    if pending[id].owner ~= self.__minigame_instance then return false, problem("FORBIDDEN") end
    return stop(id)
end

function M.detach(self)
    for id, entry in pairs(pending) do
        if entry.owner == self.__minigame_instance then stop(id) end
    end
    self.__minigame_instance = nil
end

local function notify(item, size)
    local entry = pending[item.id]
    if not entry then return end
    if item.kind ~= "event" then entry.done = true end
    next_ticket = next_ticket + 1
    tickets[next_ticket] = { item = item, size = size, expires = tick + DELIVERY_SECONDS }
    count = count + 1
    bytes = bytes + size
    local ok = pcall(msg.post, entry.url, message_name, { ticket = next_ticket })
    if not ok then stop(item.id) end
end

function M.on_message(self, message_id, message, sender)
    if message_id ~= message_name then return false end
    local record = tickets[message.ticket]
    if not record or sender ~= pump then return true end
    local item = record.item
    local entry = pending[item.id]
    if not entry or entry.owner ~= self.__minigame_instance or entry.url ~= msg.url() then return true end
    drop(message.ticket)
    if item.kind ~= "event" then pending[item.id] = nil end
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
        if entry and (entry.done or (entry.op == "request") ~= (item.kind == "result")) then return false end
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
    if count > DELIVERY_ITEMS - BATCH_ITEMS or bytes > DELIVERY_BYTES - BATCH_BYTES then return end
    local active = false
    for _, entry in pairs(pending) do if not entry.done then active = true break end end
    if not active then return end
    local data = send("poll")
    local sizes = type(data) == "table" and fields(data, 1) and batch_sizes(data.items)
    if not sizes then
        broken("poll")
        -- Bound failure notifications as well. Resume draining on the next update.
        for id, entry in pairs(pending) do
            if count >= DELIVERY_ITEMS or bytes + 128 > DELIVERY_BYTES then break end
            if not entry.done then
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
    pump = nil
end

return M
