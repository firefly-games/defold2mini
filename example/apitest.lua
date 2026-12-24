local sdk = require "minigame.sdk"
local M = {}

-- Verify dispatch separately from the user's account state.
function M.check_delivery(self, done)
    local id, issue = sdk.request(self, "account.check_session", {}, function(owner, result, err)
        if owner ~= self then return done("WRONG OWNER") end
        local state = err and err.code or (result.valid and "VALID" or "EXPIRED")
        done("OK / " .. state)
    end)
    if not id then done(issue.code) end
end

function M.release(self, done)
    local ok, err = sdk.unload_content(self, "next")
    if ok then
        self.level = nil
        done("pass", "RELEASE OK")
    else
        self.level = "cleanup"
        done("fail", err.code)
    end
end

return M
