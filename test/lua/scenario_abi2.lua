return function()
    local messages, current = {}, "/game#pump"
    hash = function(name) return name end
    msg = {
        url = function() return current end,
        post = function(url, name, data)
            messages[#messages + 1] = { url, name, data, current }
        end,
    }
    local sdk = require "minigame.sdk"
    local go, gui = {}, {}
    local hits = 0
    local function receive(self, data, err)
        assert(current == "/game#gui" and self == gui and data.valid == false and not err)
        hits = hits + 1
    end
    local function flush(owner)
        local batch = messages
        messages = {}
        for _, item in ipairs(batch) do
            current = item[1]
            sdk.on_message(owner, item[2], item[3], item[4])
        end
        current = "/game#pump"
    end
    local function update(dt)
        current = "/game#pump"
        sdk._update(dt or 0.016)
    end
    check("unregistered pump is rejected", not pcall(update))
    sdk._attach()
    check("duplicate pump is rejected", not pcall(sdk._attach))
    for i = 1, 120 do update() end
    current = "/game#gui"
    local id = assert(sdk.request(gui, "account.check_session", {}, receive))
    check("wrong instance cannot stop", not sdk.stop(go, id))
    update()
    check_equal("one ticket", #messages, 1)
    current = "/game#gui"
    sdk.on_message(gui, messages[1][2], messages[1][3], "/forged")
    check_equal("sender checked", hits, 0)
    sdk.detach(gui)
    gui = {}
    assert(sdk.request(gui, "account.check_session", {}, receive))
    flush(gui)
    check_equal("same URL different instance", hits, 0)
    update()
    flush(gui)
    check_equal("fresh GUI callback", hits, 1)
    local listener
    current = "/game#gui"
    listener = assert(sdk.subscribe(gui, "lifecycle.changed", {}, function(self)
        hits = hits + 1
        sdk.detach(self)
    end))
    update()
    check_equal("empty poll with an active subscription posts nothing", #messages, 0)
    sleep(-1)
    update()
    flush(gui)
    check_equal("detach inside first callback suppresses second", hits, 2)

    current = "/game#gui"
    assert(sdk.request(gui, "account.check_session", {}, receive))
    update()
    -- Component is paused or did not forward on_message.
    current = "/game#go"
    assert(sdk.request(go, "account.check_session", {}, function(self)
        if self == go and current == "/game#go" then hits = hits + 1 end
    end))
    update()
    local other = table.remove(messages)
    current = other[1]
    sdk.on_message(go, other[2], other[3], other[4])
    check_equal("paused GUI does not block GO", hits, 3)
    update(6)
    flush(gui)
    check_equal("expired ticket never delivers", hits, 3)

    current = "/game#gui"
    local cycle = {}
    cycle.x = cycle
    for _, invalid in ipairs({ cycle, { 1, nil, 3 }, { bad = 0 / 0 } }) do
        local _, err = sdk.query("runtime.info", invalid)
        check_equal("reject invalid data", err.code, "INVALID_ARGUMENT")
    end
    local burst = 0
    for i = 1, 32 do
        assert(sdk.request(gui, "account.check_session", {}, function() burst = burst + 1 end))
    end
    local _, full = sdk.request(gui, "account.check_session", {}, receive)
    check_equal("backpressure", full.code, "BUSY")
    update()
    flush(gui)
    check_equal("bounded burst", burst, 16)
    update()
    flush(gui)
    check_equal("burst complete", burst, 32)
    current = "/game#go"
    local outcome
    assert(sdk.request(go, "account.check_session", {}, function(_, _, err) outcome = err.code end))
    sleep(-2)
    update()
    flush(go)
    check_equal("broken poll reports uncertain action", outcome, "OUTCOME_UNKNOWN")
    local _, err = sdk.query("runtime.info", {})
    check_equal("protocol stopped", err.code, "PROTOCOL_ERROR")
    sdk._shutdown()
end
