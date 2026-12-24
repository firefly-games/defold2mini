return function()
    local hashes = {}
    hash = function(name)
        hashes[name] = hashes[name] or {}
        return hashes[name]
    end
    local current = "pump"
    local messages, owners = {}, { a = {}, b = {} }
    msg = {
        url = function() return current end,
        post = function(url, id, data)
            assert(current == "pump")
            messages[#messages + 1] = { url, id, data }
        end,
    }
    local sdk = require "minigame.sdk"
    local name = hash("defold_minigame_next")
    local uri = "zip:/tmp/defold-minigame-content/next.zip"
    local mounted, callback, mode, conflict
    local rejected = false
    local adds, removes = 0, 0
    liveupdate = {
        LIVEUPDATE_OK = 0,
        get_mounts = function()
            return mounted and { { name = name, uri = conflict or uri } } or {}
        end,
        add_mount = function(key, path, priority, fn)
            adds = adds + 1
            assert(key == name and path == uri and priority == 10)
            rejected = mode == "throw" or mode == "reject"
            if mode == "throw" then error("injected") end
            if mode == "reject" then return -7 end
            callback = fn
            return 0
        end,
        remove_mount = function(key)
            assert(key == name)
            removes = removes + 1
            if mode == "locked" then return -1 end
            if mode == "still_visible" then return 0 end
            mounted = false
            return 0
        end,
    }
    local events = {}
    local function update(dt)
        current = "pump"
        sdk._update(dt or 0.016)
        if rejected then
            sleep(-3)
            rejected = false
        end
        local batch = messages
        messages = {}
        for _, item in ipairs(batch) do
            current = item[1]
            sdk.on_message(owners[current], item[2], item[3], "pump")
        end
    end
    local function until_true(test)
        for i = 1, 60 do
            update()
            if test() then return end
            sleep(5)
        end
        error("mount scenario stalled")
    end
    local function acquire(key)
        current = key
        return sdk.load_content(owners[key], "next", function(owner, data, err)
            assert(current == key and owner == owners[key])
            events[#events + 1] = err and err.code or key .. ":" .. data.name
        end)
    end
    local function release(key)
        current = key
        return sdk.unload_content(owners[key], "next")
    end
    local function complete(ok, visible)
        local fn = callback
        callback = nil
        mounted = visible
        fn(nil, name, uri, ok and 0 or -1)
        fn(nil, name, uri, -1)
        update()
    end
    local function wait_submit()
        until_true(function() return callback ~= nil end)
    end
    sdk._attach()
    for _, failure in ipairs({ "throw", "reject" }) do
        mode = failure
        assert(acquire("a"))
        until_true(function() return #events > 0 end)
        check_equal(failure, table.remove(events), "MOUNT_REJECTED")
    end
    mode = nil
    for _, ok in ipairs({ false, true }) do
        assert(acquire("a"))
        wait_submit()
        complete(ok, false)
        check_equal("callback alone is insufficient", table.remove(events), "MOUNT_FAILED")
    end
    assert(acquire("a"))
    check("duplicate owner is rejected", not acquire("a"))
    assert(acquire("b"))
    wait_submit()
    check_equal("one native job", adds, 5)
    complete(true, true)
    table.sort(events)
    check_equal("owner a", events[1], "a:next")
    check_equal("owner b", events[2], "b:next")
    events = {}
    assert(release("a"))
    check_equal("first release preserves mount", removes, 0)
    mounted = false
    local missing, missing_err = acquire("a")
    check("stale ready cache never grants a missing mount", not missing and missing_err.code == "MOUNT_UNKNOWN")
    mounted = true
    mode = "locked"
    local ok, err = release("b")
    check("failed unmount retained", not ok and mounted and err.code == "UNMOUNT_FAILED")
    mode = "still_visible"
    local removed, removal = release("b")
    check("visible mount protects its ZIP", not removed and removal.code == "UNMOUNT_FAILED")
    mode = nil
    sleep(-1)
    ok, err = release("b")
    check("failed unlink retained", not ok and not mounted and err.code == "DELETE_FAILED")
    assert(release("b"))
    check_equal("unlink retry did not unmount twice", removes, 3)

    assert(acquire("a"))
    wait_submit()
    update(100)
    check_equal("timeout once", table.remove(events), "TIMEOUT")
    sleep(-2)
    complete(true, true)
    check("late success without an owner unmounted", not mounted and #events == 0)
    assert(acquire("a"))
    wait_submit()
    update(100)
    check_equal("old owner expired", table.remove(events), "TIMEOUT")
    assert(acquire("b"))
    complete(true, true)
    check_equal("new owner receives late success", table.remove(events), "b:next")
    sdk.detach(owners.b)
    check("detach releases final owner", not mounted)

    mounted = true
    conflict = "zip:/other.zip"
    local ignored, issue = acquire("a")
    check("conflicting mount protected", not ignored and issue.code == "MOUNT_UNKNOWN")
    conflict = nil
    local before = adds
    assert(acquire("a"))
    update()
    check_equal("restart adopts matching hash and URI", table.remove(events), "a:next")
    check_equal("restart does not submit another mount", adds, before)
    assert(acquire("b"))
    mounted = false
    update()
    check_equal("removed before delivery", table.remove(events), "MOUNT_UNKNOWN")
    assert(release("a"))
    assert(acquire("a"))
    wait_submit()
    sdk.detach(owners.a)
    complete(true, true)
    check("detached waiter never receives late completion", not mounted and #events == 0)
    current = "pump"
    sdk._shutdown()
end
