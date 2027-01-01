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
    local config = require "example.api.test_config"
    config.wechat_api_arguments = {}
    local cases = {}
    current = "owner"
    for _, section in ipairs(require "example.api.cases") do
        for _, entry in ipairs(section.tests) do
            if entry.id:match("^wx%.") then cases[#cases + 1] = entry end
        end
    end
    local expected = json.decode(os.getenv("WX_CASES"))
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
    for _, entry in ipairs(cases) do
        if not entry.auto then
            run(entry)
            check_equal(entry.id .. " requires local test data", status, "skip")
        end
    end
    local memory
    for _, entry in ipairs(cases) do
        local spec = assert(expected[entry.label], entry.id)
        config.wechat_api_arguments[entry.label] = spec.args
        run(entry)
        if spec.op == "request" then check(entry.id .. " awaits pump", calls == 0) end
        if spec.op == "subscribe" then check_equal(entry.id .. " registered", status, "info") end
        update()
        if spec.op == "command" then
            check(entry.id, calls == 1 and status == "info" and detail:match("^accepted"), detail)
        elseif spec.op == "subscribe" then
            check(entry.id, status == "pass" and calls == 2, detail)
            check_equal(entry.id .. " callback", detail, "event received")
            current = "other"
            run(entry)
            check(entry.id .. " refuses wrong component", status == "fail" and detail == "FORBIDDEN", detail)
            current = "owner"
            config.wechat_api_arguments[entry.label] = nil
            run(entry)
            check(entry.id .. " stops with original id", status == "pass" and detail == "stopped", detail)
            config.wechat_api_arguments[entry.label] = spec.args
            if entry.id == "wx.onMemoryWarning" then memory = entry end
        else
            check(entry.id, status == "pass" and calls == 1, detail)
            if entry.auto then check_equal(entry.id .. " result", detail, "response checked") end
        end
    end
    run(memory)
    update()
    sleep(-2)
    run(memory)
    check("reports bridge stop failure", status == "fail" and detail == "HOST_ERROR", detail)
    check("discarded subscription is no longer offered for stop", not owner.wechat_subscriptions.onMemoryWarning)
    run(memory)
    assert(require("example.api.wechat_checks").stop_all(owner))
    update()
    check("Run all drops manual listeners and queued events", calls == 1 and not next(owner.wechat_subscriptions))
    sleep(-3)
    for _, entry in ipairs(cases) do
        if entry.auto then
            run(entry)
            update()
            check(entry.id .. " rejects empty data", status == "fail" and detail == "unexpected response", detail)
        end
    end
    -- The host now rejects every call, including event registration.
    sleep(-1)
    for _, entry in ipairs(cases) do
        run(entry)
        update()
        check(entry.id .. " failure", calls == 1 and status == "fail" and
            detail == expected[entry.label].failure, detail)
    end
    sdk.detach(owner)
    current = "pump"
    sdk._shutdown()
end
