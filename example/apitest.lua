local sdk = require "minigame.sdk"
local M = {}

-- Verify dispatch separately from the user's account state.
function M.check_delivery(self, done)
    local id, issue = sdk.request(self, "account.check_session", {}, function(owner, result, err)
        if owner ~= self then done("WRONG OWNER") return end
        local state = err and err.code or (result.valid and "VALID" or "EXPIRED")
        done("OK / " .. state)
    end)
    if not id then done(issue.code) end
end

return M
