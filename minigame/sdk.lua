local transport = require "minigame.internal.transport"
local delivery = require "minigame.internal.delivery"
local objects = require "minigame.internal.objects"
local wechat_game = require "minigame.internal.wechat_game"
local M = { VERSION = "0.6.0", ABI = transport.ABI }

-- Resource and content methods use dedicated SDK wrappers.
local function reserved(method)
    if type(method) ~= "string" then return false end
    return method:match("^content%.") or method:match("^audio%.") or method:match("^club%.button%.") or method:match("^club%.page%.")
        or (method:match("^ads%.") and method ~= "ads.rewarded.show" and method ~= "ads.rewarded.load")
end

--- Create a WeChat game client for this component. See docs/WECHAT_OFFLINE_zh.md for options and workflows.
function M.wechat_game(self, options)
    return wechat_game.new(M, self, options or {})
end

--- Check err before using the result. A successful query can return false.
function M.query(method, args)
    if reserved(method) then return nil, transport.error("FORBIDDEN") end
    return transport.query(method, args)
end

--- Run a synchronous service command. The success flag reports command acceptance.
function M.command(method, args)
    if reserved(method) then return false, transport.error("FORBIDDEN") end
    return transport.command(method, args)
end

--- Send a request with one result. Forward on_message on the component that makes the request.
function M.request(self, method, args, callback)
    if reserved(method) then return nil, transport.error("FORBIDDEN") end
    return delivery.start(self, "request", method, args, callback)
end

--- Subscribe from the component that will receive the events. Keep the id to stop delivery early.
function M.subscribe(self, method, args, callback)
    if reserved(method) then return nil, transport.error("FORBIDDEN") end
    return delivery.start(self, "subscribe", method, args, callback)
end

--- Discard queued callbacks for this id. The host operation may continue.
function M.stop(self, id)
    return delivery.stop(self, id)
end

function M._stop_subscription(self, id, method)
    return delivery.stop(self, id, method)
end

--- Acquire a declared ZIP. The callback runs after the pump confirms the mount.
function M.load_content(self, name, callback)
    return delivery.load_content(self, name, callback)
end

--- Release this component's use of a ZIP after unloading the scenes that depend on it.
function M.unload_content(self, name)
    return delivery.unload_content(self, name)
end

--- Create an inner audio instance. For packaged audio, pass its path as options.src.
function M.create_audio(self, options)
    return objects.create(self, "audio", options)
end

--- Create a banner with options.adUnitId and options.style.
function M.create_banner(self, options)
    return objects.create(self, "ads.banner", options)
end

--- Create a custom ad with options.adUnitId and options.style.
function M.create_custom_ad(self, options)
    return objects.create(self, "ads.custom", options)
end

--- Create an interstitial for options.adUnitId.
function M.create_interstitial(self, options)
    return objects.create(self, "ads.interstitial", options)
end

--- Create a splash ad for options.adUnitId when the host exposes that ad format.
function M.create_splash(self, options)
    return objects.create(self, "ads.splash", options)
end

--- Create a WeChat Game Club button. Pass its type and layout in options.
function M.create_club_button(self, options)
    return objects.create(self, "club.button", options)
end

--- Create a WeChat PageManager for recommendations or Game Club. Pass the openlink to load.
function M.create_club_page(self, options)
    if options == nil then options = {} end
    return objects.create(self, "club.page", options)
end

--- Call from final to stop this component's delivery and release its resources.
function M.detach(self)
    local owner = delivery.detach(self)
    if owner then objects.detach(owner) end
end

--- Forward from the receiving component's on_message. Returns true for SDK messages, including expired tickets.
function M.on_message(self, message_id, message, sender)
    return delivery.on_message(self, message_id, message, sender)
end

--- Forward both focus loss and gain from your existing listener. Polling pauses on loss and checks
-- pending work on the next available update after gain. This optional hook installs no listener and returns nothing.
function M.on_window_event(self, event)
    if event == window.WINDOW_EVENT_FOCUS_LOST then
        delivery.set_focus(false)
    elseif event == window.WINDOW_EVENT_FOCUS_GAINED then
        delivery.set_focus(true)
    end
end

M._attach = delivery.attach
M._wake = delivery.notify
M._update = delivery.update

function M._shutdown()
    if delivery.shutdown() then objects.shutdown() end
end

return M
