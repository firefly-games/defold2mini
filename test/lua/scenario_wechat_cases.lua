-- Only the test process supplies synthetic data for manual actions.
return function()
    hash = function(value) return value end
    local current, messages = "pump", {}
    msg = {
        url = function() return current end,
        post = function(url, name, data) messages[#messages + 1] = { url, name, data, current } end,
    }
    local sdk = require "minigame.sdk"
    sdk._attach()
    local owner = {}
    local config = require "example.test_config"
    config.wechat_api_arguments = json.decode(os.getenv("WX_CASE_ARGS"))
    local cases = require "example.wechat_cases"
    local status, detail, calls
    local function done(result, message)
        status, detail, calls = result, message, calls + 1
    end
    local function run(entry)
        status, detail, calls = nil, nil, 0
        entry.run(done, owner)
    end
    local function update()
        current = "pump"
        sdk._update(0.1)
        current = "owner"
        for _, item in ipairs(messages) do
            assert(item[1] == current)
            sdk.on_message(owner, item[2], item[3], item[4])
        end
        messages = {}
    end
    current = "owner"
    for _, entry in ipairs(cases) do
        run(entry)
        local listening = status == "info"
        update()
        check(entry.id, status == "pass" and calls == (listening and 2 or 1), detail)
        if listening then
            check_equal(entry.id .. " callback", detail, "event received")
            current = "other"
            run(entry)
            check(entry.id .. " refuses wrong component", status == "fail" and detail == "FORBIDDEN", detail)
            current = "owner"
            run(entry)
            check(entry.id .. " stops with original id", status == "pass" and detail == "stopped", detail)
            if entry.id == "wx.onMemoryWarning" then
                run(entry)
                update()
                sleep(-2)
                run(entry)
                check("reports bridge stop failure", status == "fail" and detail == "HOST_ERROR", detail)
                check("discarded subscription is no longer offered for stop", not owner.wechat_subscriptions.onMemoryWarning)
            end
        end
    end
    -- The host now rejects every call, including event registration.
    sleep(-1)
    for _, entry in ipairs(cases) do
        run(entry)
        update()
        check(entry.id .. " failure", calls == 1 and status == "fail" and
            (detail == "HOST_ERROR" or detail == "OUTCOME_UNKNOWN"), detail)
    end
    sdk.detach(owner)
    current = "pump"
    sdk._shutdown()
end
