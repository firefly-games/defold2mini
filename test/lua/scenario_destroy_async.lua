return function()
    local sdk = require "minigame.minigame"
    local completed, failed = 0, 0
    local function notify(_, err)
        if err then failed = failed + 1 else completed = completed + 1 end
    end
    local ad = assert(sdk.create("createCustomAd", { adUnitId = "test" }))
    check("accepted without a completion callback", ad:destroy())
    check("optional completion observer accepted", ad:destroy(notify))
    check("second observer accepted", ad:destroy(notify))
    sleep(-1)
    sdk.update()
    check_equal("observers finish exactly once", completed, 2)
    check_equal("pending is not failure", failed, 0)

    ad = assert(sdk.create("createCustomAd", { adUnitId = "test" }))
    check("failing cleanup is initially accepted", ad:destroy(notify))
    sleep(-2)
    sdk.update()
    check_equal("failure is delivered", failed, 1)
    check("explicit retry accepted", ad:destroy(notify))
    sleep(-1)
    sdk.update()
    check_equal("retry completes", completed, 3)

    ad = assert(sdk.create("createCustomAd", { adUnitId = "test" }))
    assert(ad:destroy())
    sleep(-1)
    check_equal("fire-and-forget needs no further Lua update", completed, 3)
    local weak = setmetatable({}, { __mode = "v" })
    local late = 0
    local function retain(target)
        return function() if target then late = late + 1 end end
    end
    for i = 1, 10 do
        local target = {}
        weak[i] = target
        local old = assert(sdk.create("createCustomAd", { adUnitId = "test" }))
        old:invoke("show", {}, retain(target))
        assert(old:destroy())
        sleep(-1)
    end
    collectgarbage("collect")
    local retained = 0
    for _ in pairs(weak) do retained = retained + 1 end
    check_equal("released native-method callbacks do not retain Lua state", retained, 0)
    sleep(-3)
    sdk.update()
    check_equal("retired method callbacks stay cancelled", late, 0)
end
