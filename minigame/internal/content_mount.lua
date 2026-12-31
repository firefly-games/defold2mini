-- Only the resident pump submits mounts. Component callbacks use the normal SDK tickets.
local M = {}
local records = {}

local function lookup(record)
    local ok, mounts = pcall(liveupdate.get_mounts)
    if not ok or type(mounts) ~= "table" then return nil end
    for _, item in ipairs(mounts) do
        if item.name == record.mount then
            if item.uri ~= record.uri then return nil end
            return true
        end
    end
    return false
end

local function cleanup(record)
    if next(record.users) or record.state == "staging" or record.state == "mounting" then return true end
    if record.state == "ready" or record.state == "uncertain" then
        local mounted = lookup(record)
        if mounted == nil then return false, "MOUNT_UNKNOWN" end
        if mounted then
            local ok, result = pcall(liveupdate.remove_mount, record.mount)
            if not ok or result ~= (liveupdate.LIVEUPDATE_OK or 0) or lookup(record) ~= false then
                return false, "UNMOUNT_FAILED"
            end
        end
        record.state = "deleting"
    end
    if record.state == "deleting" then
        local ok = record.remove(record.name)
        if not ok then return false, "DELETE_FAILED" end
    end
    records[record.name] = nil
    return true
end

local function finish(record, code)
    -- Never retain an unaccepted ZIP until the next pump update.
    if record.state == "deleting" and record.remove(record.name) then record.state = "failed" end
    for _, user in pairs(record.users) do
        if user.id and not user.error then user.error = code end
    end
    if not next(record.users) then cleanup(record) end
end

local function mount(record, now)
    if not next(record.users) then
        record.state = "deleting"
        cleanup(record)
        return
    end
    record.state = "mounting"
    for _, user in pairs(record.users) do user.deadline = now + record.timeout end
    local function complete(_, _, _, result)
        if record.state ~= "mounting" then return end
        local mounted = lookup(record)
        if result == (liveupdate.LIVEUPDATE_OK or 0) and mounted then
            record.state = "ready"
            finish(record)
        else
            record.state = mounted == false and "deleting" or "uncertain"
            finish(record, "MOUNT_FAILED")
        end
    end
    local ok, result = pcall(liveupdate.add_mount, record.mount, record.uri, 10, complete)
    if record.state == "mounting" and (not ok or result ~= (liveupdate.LIVEUPDATE_OK or 0)) then
        record.state = "deleting"
        finish(record, "MOUNT_REJECTED")
    end
end

function M.acquire(name, owner, id, info, now, remove)
    if not liveupdate or type(liveupdate.add_mount) ~= "function" or type(liveupdate.get_mounts) ~= "function"
        or type(liveupdate.remove_mount) ~= "function" then return "UNSUPPORTED" end
    local record = records[name]
    if record and (record.state == "deleting" or record.state == "uncertain" or record.state == "failed") then
        if next(record.users) then return "BUSY" end
        local ok, code = cleanup(record)
        if not ok then return code end
        record = nil
    end
    if record and record.state == "ready" and not lookup(record) then return "MOUNT_UNKNOWN" end
    if not record then
        record = {
            name = name, mount = hash("defold_minigame_" .. name), uri = info.uri,
            users = {}, timeout = info.timeoutMs / 1000, remove = remove,
        }
        local mounted = lookup(record)
        if mounted == nil then return "MOUNT_UNKNOWN" end
        record.state = mounted and "ready" or "queued"
        records[name] = record
    end
    if record.users[owner] then return "BUSY" end
    record.users[owner] = { id = id, deadline = now + record.timeout }
end

-- A paused component may receive its ticket long after the mount was verified.
function M.is_ready(name, owner)
    local record = records[name]
    return record and record.users[owner] and record.state == "ready" and lookup(record)
end

function M.release(name, owner)
    local record = records[name]
    if not record then return true end
    record.users[owner] = nil
    return cleanup(record)
end

function M.detach(owner)
    for _, record in pairs(records) do
        if record.users[owner] then M.release(record.name, owner) end
    end
end

-- The pump has already stopped any requested JS stage. A native mount
-- cannot be cancelled here. Its completion callback owns the final cleanup.
function M.shutdown()
    for _, record in pairs(records) do
        for owner in pairs(record.users) do
            record.users[owner] = nil
        end
        if record.state == "staging" then record.state = "deleting" end
        local ok, code = cleanup(record)
        if not ok then print("[minigame] ZIP release failed: " .. code) end
    end
end

function M.update(now, stage, deliver)
    for name, record in pairs(records) do
        if record.state == "queued" then
            record.state = "staging"
            stage(name, function(data, err, time)
                if err or not data or data.name ~= record.name then
                    record.state = "deleting"
                    finish(record, err and err.code or "PROTOCOL_ERROR")
                else
                    mount(record, time)
                end
            end)
        end
        local failed = false
        for owner, user in pairs(record.users) do
            if user.id then
                if record.state == "mounting" and now >= user.deadline then user.error = "TIMEOUT" end
                if user.error or record.state == "ready" then
                    if deliver(user.id, name, user.error) then
                        user.id = nil
                        if user.error then
                            record.users[owner] = nil
                            failed = true
                        end
                    end
                end
            end
        end
        if failed and not next(record.users) then cleanup(record) end
    end
end

return M
