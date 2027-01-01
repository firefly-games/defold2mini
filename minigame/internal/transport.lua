-- Only this module crosses the synchronous html5.run boundary.
local M = { ABI = 2, MAX_ID = 9007199254740991, BATCH_ITEMS = 16, BATCH_BYTES = 16384 }
local ready, failure
local RESULT_BYTES = 4096
-- A nonempty reply uses a 30-byte envelope plus one byte per item. JS budgets 32 instead of 30.
local POLL_BATCH_OVERHEAD = 32 - #'{"ok":true,"data":{"items":[]}}' + 1

function M.error(code)
    return { code = code, message = code }
end

local function probe()
    if ready or failure then return ready, failure end
    if html5 and type(html5.run) == "function" then
        local ok, data = pcall(html5.run, '"defold-minigame:probe"')
        if ok and type(data) == "string" then
            local decoded, info = pcall(json.decode, data)
            if decoded and type(info) == "table" and info.brand == "defold-minigame" then
                if info.abi == M.ABI then ready = true else failure = M.error("ABI_MISMATCH") end
            end
        end
    end
    if not ready and not failure then failure = M.error("UNAVAILABLE") end
    return ready, failure
end

local function is_bridge_value(value, depth, seen)
    if depth > 12 then return false end
    local kind = type(value)
    if kind == "number" then
        return value == value and math.abs(value) < math.huge and (value % 1 ~= 0 or math.abs(value) <= M.MAX_ID)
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

function M.fail_protocol(op)
    ready = false
    failure = M.error("PROTOCOL_ERROR")
    if op == "query" or op == "poll" then return nil, failure end
    return nil, M.error("OUTCOME_UNKNOWN")
end

function M.failed()
    return failure ~= nil
end

local function call_bridge(op, id, method, args)
    local available, err = probe()
    if not available then return nil, err end
    if op ~= "poll" and op ~= "stop" then
        if type(method) ~= "string" or type(args) ~= "table" or not is_bridge_value(args, 1, {}) then
            return nil, M.error("INVALID_ARGUMENT")
        end
    end
    local encoded, text = pcall(json.encode, { v = M.ABI, op = op, id = id, method = method, args = args })
    if not encoded then return nil, M.error("INVALID_ARGUMENT") end
    if #text > 4096 then return nil, M.error("TOO_LARGE") end
    local ran, raw = pcall(html5.run, text)
    local limit = op == "poll" and M.BATCH_BYTES or RESULT_BYTES
    if not ran or type(raw) ~= "string" or #raw > limit then return M.fail_protocol(op) end
    local decoded, reply = pcall(json.decode, raw, { decode_null_as_userdata = true })
    if not decoded or type(reply) ~= "table" or not has_field_count(reply, 2) or not is_bridge_value(reply, 0, {}) then
        return M.fail_protocol(op)
    end
    if reply.ok == false and is_error(reply.error) and reply.data == nil then return nil, reply.error end
    if reply.ok ~= true or reply.data == nil or reply.error ~= nil then return M.fail_protocol(op) end
    if op ~= "query" and op ~= "poll" and (type(reply.data) ~= "table" or next(reply.data)) then
        return M.fail_protocol(op)
    end
    return reply.data, nil, #raw
end

function M.query(method, args)
    local value, err = call_bridge("query", nil, method, args)
    return value, err
end

function M.command(method, args)
    local _, err = call_bridge("command", nil, method, args)
    return err == nil, err
end

function M.start(op, id, method, args)
    local _, err = call_bridge(op, id, method, args)
    return err
end

function M.stop(id)
    local _, err = call_bridge("stop", id)
    return err
end

local function validate_poll_batch(items, last_id)
    if type(items) ~= "table" or #items > M.BATCH_ITEMS then return false end
    local ended, sizes, total = {}, {}, 0
    if not has_field_count(items, #items) then return false end
    for key = 1, #items do
        local item = items[key]
        if type(item) ~= "table" or type(item.id) ~= "number"
            or item.id < 1 or item.id % 1 ~= 0 or item.id > last_id or ended[item.id] then return false end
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
        if total > M.BATCH_BYTES then return false end
        if item.kind ~= "event" then ended[item.id] = true end
    end
    return sizes
end

function M.poll(last_id)
    local data, _, bytes = call_bridge("poll")
    local sizes = type(data) == "table" and has_field_count(data, 1) and validate_poll_batch(data.items, last_id)
    if not sizes then return M.fail_protocol("poll") end
    local count = #data.items
    -- The next result may exceed the byte budget before the item limit is reached.
    local full = count == M.BATCH_ITEMS
        or (count > 0 and bytes + POLL_BATCH_OVERHEAD + RESULT_BYTES + 1 > M.BATCH_BYTES)
    return data.items, sizes, full
end

return M
