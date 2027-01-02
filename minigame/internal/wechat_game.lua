-- One client per initiating component. No scene, GUI, save format or game economy dependencies.
local Game = {}
Game.__index = Game

-- https://developers.weixin.qq.com/minigame/dev/guide/open-ability/game-evaluate.html
local RECOMMEND = "TWFRCqV5WeM2AkMXhKwJ03MhfPOieJfAsvXKUbWvQFQtLyyA5etMPabBehga950uzfZcH3Vi3QeEh41xRGEVFw"
local function present(value)
    return type(value) == "string" and value:find("%S") ~= nil
end

local function error_code(code)
    return { code = code, message = code }
end

-- High-level workflows settle even when the lower-level transport rejects synchronously.
local function request(game, name, args, done)
    local id, issue = game.sdk.request(game.owner, name, args, function(_, data, err) done(data, err) end)
    if not id then done(nil, issue or error_code("UNAVAILABLE")) end
    return id
end

function Game.new(sdk, owner, options)
    local runtime = options.runtime or sdk.query("runtime.info", {})
    if not runtime or runtime.platform ~= "wechat" then return nil, error_code("UNSUPPORTED") end
    local supported, config = {}, { interval = 120, share = true, timeline = true, recommend = true }
    for _, name in ipairs(runtime.capabilities) do supported[name] = true end
    local offset = runtime.capabilitiesTruncated and #runtime.capabilities
    while offset do
        local page, issue = sdk.query("runtime.capabilities", { offset = offset })
        if not page then return nil, issue end
        for _, name in ipairs(page.names) do supported[name] = true end
        offset = page.nextOffset
    end
    for key, value in pairs(options.defaults or {}) do config[key] = value end
    if supported["wechat.features"] then
        local features = sdk.query("wechat.features", {}) or {}
        -- The open data context reads the same key from the exported profile.
        config.rank_key = features.rank_key or "score"
        for key, value in pairs(features) do
            if key ~= "title" or present(value) then config[key] = value end
        end
    end
    config.interval = math.max(60, config.interval)
    return setmetatable({
        sdk = sdk, owner = owner, supported = supported, config = config, pages = {},
        now = options.now or os.time, source = options.source or "game", prefix = options.event_prefix or "game_",
        display_at = 0, recommend_at = 0, retry_at = 0,
    }, Game)
end

--- Report a predefined analytics event when enabled. Never include identifiers or save data.
function Game:report(event, source)
    if self.config.analytics and self.supported["wx.reportEvent"] then
        return self.sdk.command("wx.reportEvent", { eventId = self.prefix .. event, data = { source = source } })
    end
    return false
end

--- Observe network and visibility changes once. on_network receives a connected flag. Hide closes overlays.
function Game:observe(on_network, on_hide)
    if self.observing then return end
    self.observing = true
    local function attribute(warm)
        if not self.config.analytics then return end
        local data = self.sdk.query("lifecycle.current", {})
        local opts = data and (warm and data.latest or data.launch)
        local source = opts and opts.query and opts.query.from
        if source == "menu" or source == self.source or source == "timeline" or source == "video" then
            self:report(warm and "resume" or "launch", source)
        end
    end
    attribute(false)
    if self.supported["lifecycle.changed"] then
        self.sdk.subscribe(self.owner, "lifecycle.changed", {}, function(_, data)
            if not data then return end
            if data.visible then attribute(true) else
                self:close_overlay()
                if on_hide then on_hide() end
            end
        end)
    end
    if self.supported["wx.onNetworkStatusChange"] then
        self.sdk.subscribe(self.owner, "wx.onNetworkStatusChange", {}, function(_, data)
            if not data then return end
            self.offline = data.isConnected == false
            if on_network then on_network(not self.offline) end
        end)
    end
end

local function card(game, source, image)
    local config = game.config
    return { title = config.title, query = "from=" .. source,
        imageUrl = image or (present(config.image_url) and config.image_url or nil) }
end

--- Configure menu and timeline cards. Call once after construction.
function Game:configure_share()
    local sdk, supported = self.sdk, self.supported
    if not self.config.share or not supported["share.configure"] then return false end
    if not sdk.command("share.configure", card(self, "menu")) then return false end
    local menus = { "shareAppMessage" }
    if self.config.timeline and supported["share.timeline"] and sdk.command("share.timeline", card(self, "timeline")) then
        menus[2] = "shareTimeline"
    end
    if supported["wx.showShareMenu"] then
        request(self, "wx.showShareMenu", { menus = menus }, function(_, err)
            if err and menus[2] then request(self, "wx.showShareMenu", {}, function() end) end
        end)
    end
    return true
end

--- Open direct sharing on a player gesture. An optional temporary image overrides the default card.
function Game:share(image)
    if not self.config.share then return false, error_code("UNAVAILABLE") end
    return self.sdk.command("share.direct", card(self, self.source, image))
end

--- Request the configured template. Check data.accepted before recording consent.
function Game:subscribe_message(done)
    local template = self.config.subscription_id
    if not present(template) then return done(nil, error_code("UNAVAILABLE")) end
    request(self, "wx.requestSubscribeMessage", { tmplIds = { template } }, function(data, err)
        if err then return done(nil, err) end
        local value = data[template]
        done({ accepted = value == "accept" or value == "acceptWithAudio" or value == "acceptWithAlert", status = value })
    end)
end

--- Start or stop recording. Inspect data.state for recording or ready.
function Game:toggle_recording(done)
    local info, err = self.sdk.query("record.state", {})
    if not info then return done(nil, err) end
    request(self, info.state == "recording" and "record.stop" or "record.start", {}, done)
end

--- Open the replay share panel on a separate player gesture.
function Game:share_recording(done)
    if not self.config.share or not present(self.config.title) then return done(nil, error_code("UNAVAILABLE")) end
    request(self, "record.share", { title = self.config.title, query = "from=video" }, done)
end

--- Open recommend or club with cooldown. Only an affirmative close event triggers recommended.
function Game:open_page(key, done, recommended)
    local link = key == "recommend" and self.config.recommend and RECOMMEND or key == "club" and self.config.club_openlink
    if not present(link) then return done(nil, error_code("UNAVAILABLE")) end
    if self.opening or self.watching or self.now() < self.retry_at or
        (key == "recommend" and self.now() < self.recommend_at) then return done(nil, error_code("BUSY")) end
    if key == "recommend" then self.recommended = recommended end
    self.opening = true
    local page = self.pages[key]
    local function fail(issue)
        self.opening = false
        self.retry_at = self.now() + 3
        if page then page:destroy(self.owner) end
        self.pages[key] = nil
        done(nil, issue or error_code("UNAVAILABLE"))
    end
    local function show()
        local id, issue = page:show(self.owner, function(_, _, err)
            if err then return fail(err) end
            self.opening = false
            self.retry_at = self.now() + 1
            if key == "recommend" then self.recommend_at = self.now() + self.config.interval end
            done({}, nil)
        end)
        if not id then fail(issue) end
    end
    if page then return show() end
    page = self.sdk.create_club_page(self.owner)
    if not page then return fail() end
    self.pages[key] = page
    if key == "recommend" and page.on_event then
        page:on_event(self.owner, "destroy", function(_, data, err)
            if not err and data and data.isRecommended == true and self.recommended then self.recommended() end
        end)
    end
    local id, issue = page:load(self.owner, link, function(_, _, err)
        if err then return fail(err) end
        show()
    end)
    if not id then fail(issue) end
end

--- Load a rewarded video without showing it. Repeated loads are coalesced.
function Game:preload()
    if not present(self.config.rewarded_unit) or not self.supported["ads.rewarded.load"] or self.preloading
        or self.watching or self.prepared or self.offline then return end
    self.preloading = true
    return request(self, "ads.rewarded.load", { adUnitId = self.config.rewarded_unit }, function(data, err)
        self.preloading = false
        self.prepared = not err and data and data.loaded == true
        if not self.prepared then self:report("ad_error", "preload") end
    end)
end

--- Play a rewarded ad. Grant only on data.completed == true and deduplicate in the game.
function Game:rewarded(done)
    if self.offline or not present(self.config.rewarded_unit) then return done(nil, error_code("UNAVAILABLE")) end
    if self.watching or self.opening or self.preloading or self.interstitial or self.display or self.rank then
        return done(nil, error_code("BUSY"))
    end
    self.watching = true
    local unit = { adUnitId = self.config.rewarded_unit }
    local function finish(result, err)
        self.watching = false
        if err then self:report("ad_error", "rewarded")
        elseif result and result.completed == true then self:report("ad_complete", "rewarded") end
        done(result, err)
    end
    local function loaded(_, err)
        if err then return finish(nil, err) end
        self.prepared = false
        request(self, "ads.rewarded.show", unit, finish)
    end
    if self.prepared then return loaded() end
    request(self, "ads.rewarded.load", unit, loaded)
end

--- Load an interstitial at a break. The optional can_show predicate runs just before showing.
function Game:show_interstitial(can_show)
    if not present(self.config.interstitial_unit) or not self.supported["ads.interstitial.create"] or self.interstitial
        or self.offline or self.watching or self.opening or self.display or self.rank or self.now() < self.display_at then return false end
    local ad = self.sdk.create_interstitial(self.owner, { adUnitId = self.config.interstitial_unit })
    if not ad then self:report("ad_error", "interstitial") return false end
    self.interstitial = ad
    local function release()
        if self.interstitial ~= ad then return end
        self.interstitial = nil
        ad:destroy(self.owner)
    end
    local function failed()
        self:report("ad_error", "interstitial")
        release()
    end
    if not ad:on_close(self.owner, release) then failed() return false end
    local deadline = self.now() + 2
    local id = ad:load(self.owner, function(owner, _, err)
        if err then return failed() end
        if self.now() > deadline or self.offline or self.watching or self.opening or self.display or self.rank
            or (can_show and not can_show()) then return release() end
        self.display_at = self.now() + self.config.interval
        if not ad:show(owner, function(_, _, issue) if issue then failed() end end) then failed() end
    end)
    if not id then failed() return false end
    return true
end

--- Dismiss this client's leaderboard and display ad. Call before detach.
function Game:close_overlay()
    if self.rank then self.sdk.command("rank.hide", {}) end
    self.rank = false
    if self.display then
        local ad = self.display
        self.display = nil
        ad:destroy(self.owner)
    end
end

--- Show banner or custom with a host style. Returns a boolean. on_close receives an optional error on native close or failure.
function Game:display_ad(kind, style, on_close)
    local custom = kind == "custom"
    local unit = self.config[kind .. "_unit"]
    if (not custom and kind ~= "banner") or not present(unit) or self.offline then return false end
    if self.watching or self.interstitial or self.display or self.rank or self.now() < self.display_at then return false end
    local create = custom and self.sdk.create_custom_ad or self.sdk.create_banner
    local ad = create(self.owner, { adUnitId = unit, style = style })
    if not ad then self:report("ad_error", kind) return false end
    self.display, self.display_at = ad, self.now() + self.config.interval
    local function release(err)
        if self.display ~= ad then return end
        self:close_overlay()
        if err then self:report("ad_error", kind) end
        if on_close then on_close(err) end
    end
    ad:on_error(self.owner, function() release(error_code("HOST_ERROR")) end)
    if custom then ad:on_close(self.owner, function() release() end) end
    if not ad:show(self.owner, function(_, _, err) if err then release(err) end end) then
        self:close_overlay()
        self:report("ad_error", kind)
        return false
    end
    return true
end

--- After explicit consent, upload a nonnegative integer and open the friend leaderboard.
function Game:rank_score(value, done)
    if not self.sdk.query("rank.available", {}) then return done(nil, error_code("UNAVAILABLE")) end
    if type(value) ~= "number" or value < 0 or value > 9007199254740991 or value % 1 ~= 0 then
        return done(nil, error_code("INVALID_ARGUMENT"))
    end
    local kv = { key = self.config.rank_key or "score", value = string.format("%.0f", value) }
    request(self, "wx.setUserCloudStorage", { KVDataList = { kv } }, function(_, err)
        if err then return done(nil, err) end
        local ok, issue = self.sdk.command("rank.show", {})
        self.rank = ok
        done(ok, issue)
    end)
end

--- Read one cloud save as data.code and data.version. Empty version zero means no save.
function Game:read_save(done)
    request(self, "cloud.read", {}, function(result, err)
        if err then return done(nil, err) end
        local parts = {}
        for offset = 0, result.size - 1, 3000 do
            local chunk, issue = self.sdk.query("cloud.chunk", { generation = result.generation, offset = offset })
            if not chunk then return done(nil, issue) end
            parts[#parts + 1] = chunk.text
        end
        done({ code = table.concat(parts), version = result.version })
    end)
end

--- Save portable text against the last read version. Resolve data.conflict before retrying.
function Game:write_save(code, version, done)
    if type(code) ~= "string" or #code > 98304 or not code:match("^[%w_.%-]+$") then
        return done(nil, error_code("INVALID_ARGUMENT"))
    end
    local start, issue = self.sdk.query("cloud.begin", {})
    if not start then return done(nil, issue) end
    for i = 1, #code, 3000 do
        local ok, err = self.sdk.command("cloud.append", { generation = start.generation, offset = i - 1,
            text = code:sub(i, i + 2999) })
        if not ok then return done(nil, err) end
    end
    request(self, "cloud.save", { generation = start.generation, version = version }, done)
end

return Game
