return function()
    hash = function(name) return name end
    local sdk = require "minigame.sdk"
    for i = 1, 2 do
        local data, err = sdk.query("runtime.info", {})
        assert(not data)
        check_equal("probe failure " .. i, err.code, os.getenv("EXPECTED"))
    end
end
