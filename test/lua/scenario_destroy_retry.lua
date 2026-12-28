return function()
    local sdk = require "minigame.minigame"
    local ad = assert(sdk.create("createCustomAd", { adUnitId = "test" }))
    local ok, err = ad:destroy()
    check("failed release is reported", not ok and err ~= nil)
    check("failed resource is inert", not ad:invoke("show"))
    check("retry succeeds", ad:destroy())
    check("repeated cleanup succeeds", ad:destroy())
end
