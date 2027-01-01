return function()
    hash = function(name) return name end
    local current = "pump"
    local messages = {}
    msg = {
        url = function() return current end,
        post = function(url, name, data) messages[#messages + 1] = { url, name, data, current } end,
    }
    local sdk = require "minigame.sdk"
    sdk._attach()
    local function update(owner)
        current = "pump"
        sdk._update(0.1)
        local batch = messages
        messages = {}
        for _, item in ipairs(batch) do
            current = item[1]
            sdk.on_message(owner, item[2], item[3], item[4])
        end
        current = "game"
    end
    current = "game"
    local owner, count, failures = {}, 0, 0
    local function completed(self, _, err)
        assert(self == owner and current == "game")
        if err then
            check_equal("real rejection is reported", err.code, "HOST_ERROR")
            failures = failures + 1
        else
            count = count + 1
        end
    end
    local object = assert(sdk.create_custom_ad(owner, { adUnitId = "test", style = {} }))
    check("first destroy accepted", object:destroy(owner, completed))
    check("second observer shares cleanup", object:destroy(owner, completed))
    check_equal("pending cleanup is not an error", failures, 0)
    sleep(-1)
    update(owner)
    check_equal("each observer receives completion once", count, 2)

    local rejected = assert(sdk.create_custom_ad(owner, { adUnitId = "test", style = {} }))
    assert(rejected:destroy(owner, completed))
    sleep(-2)
    update(owner)
    check_equal("one failure notification", failures, 1)
    check("explicit retry is accepted", rejected:destroy(owner, completed))
    sleep(-1)
    update(owner)
    check_equal("retry reports success", count, 3)

    local retiring = assert(sdk.create_custom_ad(owner, { adUnitId = "test", style = {} }))
    assert(retiring:destroy(owner, completed))
    sdk.detach(owner)
    sleep(-1)
    update(owner)
    check_equal("detach cancels only the notification", count, 3)

    for _, phase in ipairs({ "queued", "posted", "delivered", "unknown" }) do
        local scene = {}
        local notified = 0
        local ad = assert(sdk.create_custom_ad(scene, { adUnitId = phase, style = {} }))
        assert(ad:destroy(scene, function() notified = notified + 1 end))
        sleep(-2)
        if phase == "posted" then
            current = "pump"
            sdk._update(0.1)
            current = "game"
        elseif phase == "delivered" then
            update(scene)
        end
        sdk.detach(scene)
        sleep(-1)
        update(scene)
        check_equal("delivery at detach: " .. phase, notified, phase == "delivered" and 1 or 0)
    end

    local weak = setmetatable({}, { __mode = "v" })
    for i = 1, 20 do
        local scene = {}
        local ad = assert(sdk.create_custom_ad(scene, { adUnitId = "test", style = {} }))
        weak[i] = ad
        sdk.detach(scene)
        sleep(-1)
    end
    do
        local scene = {}
        local failed = assert(sdk.create_custom_ad(scene, { adUnitId = "throw", style = {} }))
        weak[21] = failed
        sdk.detach(scene)
    end
    do
        local scene = {}
        local uncertain = assert(sdk.create_custom_ad(scene, { adUnitId = "throw", style = {} }))
        local accepted, err = uncertain:destroy(scene)
        check("unknown native outcome", not accepted and err.code == "OUTCOME_UNKNOWN")
        sdk.detach(scene)
    end
    collectgarbage("collect")
    local retained = 0
    for _ in pairs(weak) do retained = retained + 1 end
    check_equal("detached resource wrappers are collectible without confirmation", retained, 0)
    current = "pump"
    sdk._shutdown()
end
