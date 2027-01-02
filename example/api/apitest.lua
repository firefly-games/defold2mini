local sdk = require "minigame.sdk"
local M = {}

-- Verify dispatch separately from the user's account state.
function M.check_delivery(self, done)
    local info, failure = sdk.query("runtime.info", {})
    if not info then return done(failure.code) end
    local wechat = info.platform == "wechat"
    if wechat then
        local game, err = sdk.wechat_game(self, { runtime = info })
        if not game then return done(err.code) end
        if not game.supported["wx.checkSession"] then return done("UNSUPPORTED") end
    end
    local method = wechat and "wx.checkSession" or "account.check_session"
    local id, issue = sdk.request(self, method, {}, function(owner, result, err)
        if owner ~= self then return done("WRONG OWNER") end
        local state = err and err.code or (wechat and "CHECKED" or result.valid and "VALID" or "EXPIRED")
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
