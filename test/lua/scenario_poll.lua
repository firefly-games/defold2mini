return function()
    hash = function(name) return name end
    local current = "pump"
    local messages, events = {}, {}
    local wall_time, clock_reads = 86400, 0
    local function read_clock()
        clock_reads = clock_reads + 1
        return wall_time
    end
    socket = { gettime = read_clock }
    os.clock = read_clock
    window = { WINDOW_EVENT_FOCUS_GAINED = 1, WINDOW_EVENT_FOCUS_LOST = 2 }
    msg = {
        url = function() return current end,
        post = function(url, name, data) messages[#messages + 1] = { url, name, data, current } end,
    }

    local sdk = require "minigame.sdk"
    local calls, polls, owner = 0, 0, {}
    local run = html5.run
    html5.run = function(text)
        calls = calls + 1
        if text:find('"op":"poll"', 1, true) then polls = polls + 1 end
        return run(text)
    end

    local function flush()
        for _, message in ipairs(messages) do
            current = message[1]
            sdk.on_message(owner, message[2], message[3], message[4])
        end
        messages = {}
        current = "game"
    end
    local function frame(dt, hold_messages)
        current = "pump"
        sdk._update(dt)
        if not hold_messages then flush() end
    end

    local function receive(_, data, err)
        assert(not err, err and err.code)
        events[#events + 1] = data.value
    end

    sdk._attach()
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    frame(0.016)
    check_equal("focus cannot start an idle bridge", calls, 0)
    check_equal("idle skips polling", polls, 0)
    local id = assert(sdk.subscribe(owner, "test.stream", {}, receive))
    frame(0.016)
    check_equal("first pending work can poll immediately", polls, 1)

    sleep(-1)
    assert(sdk.request(owner, "test.once", {}, receive))
    frame(0.05)
    check_equal("a new pending request does not reset the deadline", polls, 1)
    wall_time = wall_time + 3600
    frame(0.025)
    check_equal("a wall clock jump does not bring the poll forward", polls, 1)
    wall_time = wall_time - 7200
    frame(0.024)
    check_equal("a wall clock rollback does not reset the deadline", polls, 1)
    check_equal("queued callbacks wait for the common deadline", #events, 0)
    frame(0.001)
    check_equal("both kinds of callbacks are delivered in order", table.concat(events, ","), "hide,show,result")
    check_equal("one shared poll", polls, 2)

    events = {}
    sleep(-2)
    frame(0.101)
    check_equal("count-limited batch", #events, 16)
    frame(0.015)
    check_equal("count-limited batch drains on the next frame", #events, 18)
    frame(0.016)
    frame(0.078)
    check_equal("short batch restores the cadence", polls, 4)
    check_equal("no extra terminal callback", events[18], "18")

    events = {}
    sleep(-3)
    frame(0.01)
    check_equal("byte-limited batch leaves a record one byte over", #events, 3)
    frame(0.016)
    check_equal("byte-limited batch drains on the next frame", #events, 6)
    check_equal("byte-limited replies retain order", table.concat(events, ","), "1,2,3,4,5,6")
    frame(0.014)
    check_equal("byte-limited drain restores the cadence", polls, 6)

    sleep(-1)
    frame(0)
    check_equal("a suspended frame does not advance the poll deadline", polls, 6)
    frame(3)
    frame(0.016)
    check_equal("a long frame polls once without catching up", polls, 7)
    check_equal("events queued while suspended retain their order", events[#events - 1] .. "," .. events[#events], "hide,show")

    for i = 1, 4 do
        sleep(-4)
        frame(i == 1 and 0.1 or 0.001, true)
    end
    check_equal("four full batches fill the Lua ticket queue", #messages, 64)
    sleep(-1)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    frame(0.001, true)
    check_equal("full batches still respect Lua ticket capacity", polls, 11)
    flush()
    frame(0.001)
    check_equal("pending drain resumes as soon as tickets are released", polls, 12)
    check_equal("deferred events retain their order", events[#events - 1] .. "," .. events[#events], "hide,show")
    assert(sdk.stop(owner, id))
    frame(1)
    check_equal("no polls after the last subscription stops", polls, 12)

    current = "pump"
    sdk._shutdown()
    sdk._attach()
    current = "game"
    id = assert(sdk.subscribe(owner, "test.stream", {}, receive))
    frame(0)
    local start = polls
    -- Defold passes dt as a float, so five 50 Hz steps sum to just under 0.1.
    local frame_dt = 0.019999999552965164
    for _ = 1, 4 do frame(frame_dt) end
    check_equal("four 50 Hz frames stay below the deadline", polls, start)
    frame(frame_dt)
    check_equal("five 50 Hz frames reach the deadline", polls, start + 1)

    events = {}
    sleep(-1)
    frame(0)
    local clamped_dt = 0.03333333507180214
    frame(clamped_dt)
    frame(clamped_dt)
    check_equal("resume waits for the remaining engine time", polls, start + 1)
    frame(clamped_dt)
    check_equal("resuming after a hitch delivers both lifecycle events once", table.concat(events, ","), "hide,show")
    check_equal("resume only polls once at the deadline", polls, start + 2)

    -- Defold 1.14.2 wasm-web also supplies 33,333 microseconds as a float.
    local wasm_dt = 0.03333299979567528
    local before = polls
    events = {}
    for cycle = 1, 2 do
        sleep(-1)
        frame(wasm_dt)
        frame(wasm_dt)
        check_equal("no early poll after resume " .. cycle, polls, before + cycle - 1)
        frame(wasm_dt)
        check_equal("three wasm steps per poll " .. cycle, polls, before + cycle)
    end
    check_equal("both resumes deliver each event once", table.concat(events, ","), "hide,show,hide,show")
    frame(0.099997)
    check_equal("three microseconds before the deadline still waits", polls, before + 2)
    frame(0.000003)
    check_equal("the next deadline still polls once", polls, before + 3)

    events = {}
    sleep(-1)
    assert(sdk.request(owner, "test.once", {}, receive))
    local resume_calls = calls
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_LOST)
    frame(0.001)
    check_equal("focus loss does not bypass the deadline", calls, resume_calls)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    check_equal("focus callback does not enter JS or deliver events", calls, resume_calls)
    check_equal("focus callback does not fabricate lifecycle events", #events, 0)
    frame(wasm_dt)
    check_equal("one poll on the first resumed update", calls, resume_calls + 1)
    check_equal("restore keeps subscription and request order", table.concat(events, ","), "hide,show,result")
    for _ = 1, 5 do frame(1 / 60) end
    check_equal("no clock queries between polls", calls, resume_calls + 1)
    frame(1 / 60)
    check_equal("ordinary cadence restarts after the wake", calls, resume_calls + 2)

    frame(-1)
    frame(0 / 0)
    frame(math.huge)
    frame(0.099)
    check_equal("invalid steps cannot move the deadline", calls, resume_calls + 2)
    frame(0.001)
    check_equal("valid updates still reach the deadline", calls, resume_calls + 3)

    sleep(-2)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    frame(0.001)
    check_equal("first resumed batch still has a size limit", #events, 19)
    -- The simulator can keep advancing frames after hide, even during a drain.
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_LOST)
    local hidden_calls = calls
    frame(0.001)
    for _ = 1, 80 do frame(0.1) end
    check_equal("no bridge calls on hidden frames", calls, hidden_calls)
    check_equal("a saturated wake waits for focus", #events, 19)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_LOST)
    frame(0.1)
    check_equal("another hide cancels the resume wake", calls, hidden_calls)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    frame(0.001)
    check_equal("resumed backlog drains on the next frame", #events, 21)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    assert(sdk.stop(owner, id))
    local stopped_calls = calls
    frame(0.001)
    check_equal("stop before a wake avoids an empty poll", calls, stopped_calls)
    id = assert(sdk.subscribe(owner, "test.stream", {}, receive))
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    assert(sdk.stop(owner, id))
    assert(sdk.request(owner, "test.once", {}, receive))
    local replacement_calls = calls
    frame(0.001)
    check_equal("a new request does not inherit a cancelled subscription wake", calls, replacement_calls)
    frame(0.1)
    check_equal("the replacement request keeps the normal deadline", calls, replacement_calls + 1)

    id = assert(sdk.subscribe(owner, "test.stream", {}, receive))
    sleep(-2)
    frame(0.1)
    assert(sdk.stop(owner, id))
    assert(sdk.request(owner, "test.once", {}, receive))
    local drain_calls = calls
    frame(0.001)
    check_equal("a cancelled backlog does not accelerate a later request", calls, drain_calls)
    frame(0.1)
    check_equal("the new request is delivered once", calls, drain_calls + 1)
    check_equal("the old backlog is gone", events[#events], "result")
    check_equal("the pump never samples socket.gettime or os.clock", clock_reads, 0)

    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_LOST)
    assert(sdk.request(owner, "test.once", {}, receive))
    local stopped = polls
    frame(0.5)
    check_equal("work created while hidden waits", polls, stopped)
    current = "pump"
    sdk._shutdown()
    sdk._attach()
    current = "game"
    assert(sdk.request(owner, "test.once", {}, receive))
    frame(0)
    check_equal("a fresh pump does not inherit lost focus", polls, stopped + 1)
    current = "pump"
    sdk._shutdown()
    local available, unbound, probes = false, nil, 0
    minigame_notify = {
        bind = function() return 7, "notify_ready_7" end,
        more = function() probes = probes + 1 return available end,
        unbind = function(epoch) unbound = epoch end,
    }
    local epoch, key = sdk._attach()
    check_equal("pump receives generation key", key, "notify_ready_7")
    current = "game"
    events = {}
    assert(sdk.subscribe(owner, "test.stream", {}, receive))
    local baseline = polls
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_GAINED)
    sdk.on_window_event(owner, window.WINDOW_EVENT_FOCUS_LOST)
    frame(1)
    check_equal("idle subscription has no native calls", probes, 0)
    current = "pump"
    sdk._wake()
    frame(0.1)
    check_equal("cancelled wake skips empty queue", polls, baseline)
    sleep(-2)
    current = "pump"
    available = true
    sdk._wake()
    sdk._wake()
    frame(0)
    check_equal("merged notifications drain one batch", #events, 16)
    frame(0)
    check_equal("saturated notification continues next frame", #events, 18)
    frame(1)
    check_equal("no deadline polls after drain", polls, baseline + 2)
    current = "pump"
    sdk._shutdown()
    check_equal("shutdown releases the matching generation", unbound, epoch)
end
