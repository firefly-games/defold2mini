return function(minigame)
    local function pump(done)
        for _ = 1, 100 do
            minigame.update()
            if done() then return true end
            sleep(5)
        end
        return false
    end

    hash = function(value) return value end
    local complete_mount
    local reject_mount
    local mount_watchdog
    local mounts = {}
    timer = {
        delay = function(_, _, callback) mount_watchdog = callback; return 1 end,
        cancel = function() mount_watchdog = nil end,
    }
    liveupdate = {
        LIVEUPDATE_OK = 0,
        get_mounts = function() return mounts end,
        add_mount = function(name, uri, priority, callback)
            check_equal("mount URI", uri, "zip:/tmp/defold-minigame-content/next.zip")
            check_equal("mount priority", priority, 10)
            if reject_mount then return -7 end
            complete_mount = function(result)
                if result == 0 then mounts[1] = { name = name, uri = uri } end
                callback(nil, name, uri, result)
            end
            return 0
        end,
        remove_mount = function() mounts = {}; return 0 end,
    }

    local downloaded
    minigame.pre_download_subpackage("next", function(ok) downloaded = ok end)
    check("package downloaded", pump(function() return downloaded ~= nil end) and downloaded)
    check_equal("pre-download did not mount", complete_mount, nil)
    check("first playable marker accepted", minigame.mark_first_playable())

    local ready, err
    reject_mount = true
    minigame.load_content("next", function(ok, message) ready, err = ok, message end)
    check("synchronous mount rejection settles the request", pump(function() return ready ~= nil end))
    check_equal("immediate rejection is a failure", ready, false)
    check("immediate rejection carries native result", tostring(err):find("-7", 1, true))

    reject_mount = false
    ready = nil
    minigame.load_content("next", function(ok, message) ready, err = ok, message end)
    check("archive reached the mount step", pump(function() return complete_mount ~= nil end))
    check_equal("loading is pending until mount callback", ready, nil)
    complete_mount(-1)
    check_equal("mount failure reported", ready, false)
    check("mount error carries native result", tostring(err):find("-1", 1, true))

    complete_mount = nil
    ready = nil
    local callbacks = 0
    minigame.load_content("next", function(ok, message)
        callbacks = callbacks + 1
        ready, err = ok, message
    end)
    check("mount can be retried", pump(function() return complete_mount ~= nil end))
    mount_watchdog()
    check_equal("watchdog returns a failure", ready, false)
    check("watchdog explains the timeout", tostring(err):find("timed out", 1, true))
    complete_mount(0)
    check_equal("late success does not call the expired request", callbacks, 1)
    minigame.load_content("next", function(ok, message) ready, err = ok, message end)
    check_equal("late successful mount can be reused", ready, true)
    check_equal("unloading the mount releases the file", minigame.unload_content("next"), true)
end
