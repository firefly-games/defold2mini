-- Simulate dirty buffer memory. A Lua table full of zeroes masks startup triangles.
local build = require "island.build"
local world = require "island.world"
local function create(count, streams)
    local buf = {}
    for _, stream in ipairs(streams) do
        local dst = {}
        for i = 1, count * stream.count do dst[i] = 0/0 end
        buf[stream.name] = dst
    end
    return buf
end

local function zero_tail(buf, used)
    for name, stream in pairs(buf) do
        local size = name == "color0" and 4 or 3
        for i = used * size + 1, #stream do
            if stream[i] ~= 0 then return false end
        end
    end
    return true
end

local function identity(v) return v end
local function noop() end
local env = setmetatable({
    hash = identity, factory = { create = identity }, vmath = { vector3 = noop },
    go = { set = noop }, msg = { url = noop, post = noop },
    resource = {
        create_buffer = function(_, options) return options end,
        set_buffer = function(res, buf) res.buffer = buf end,
    },
    buffer = { create = create, get_stream = function(buf, name) return buf[name] end },
}, { __index = _G })
local load_gfx = assert(loadfile("island/gfx.lua", "t", env))
if setfenv then setfenv(load_gfx, env) end
local gfx = load_gfx()

return function(check)
    local mesh = gfx.new("props")
    check("waiting props have no stray vertices", zero_tail(mesh.res.buffer, 0))
    local empty = { count = 0, p = {}, c = {}, n = {} }
    gfx.upload(mesh, empty)
    check("empty static upload has initialized streams", zero_tail(mesh.res.buffer, 0))
    local sheet = build.chunk_sheet(1)
    gfx.upload_dynamic(mesh, build.ocean(sheet))
    check("dynamic capacity is initialized", zero_tail(mesh.res.buffer, 6))
    gfx.upload_dynamic(mesh, empty)
    check("shrinking clears shader inputs", zero_tail(mesh.res.buffer, 0))

    for index = 1, world.CHUNKS ^ 2 do
        local x = (index - 1) % world.CHUNKS * world.CHUNK - world.HALF
        local z = math.floor((index - 1) / world.CHUNKS) * world.CHUNK - world.HALF
        local area = build.chunk_sheet(index)
        local floor = gfx.new("ground", build.sea_floor(area))
        local water = gfx.new("water", build.ocean(area))
        local function covers(tile, y)
            local p = tile.res.buffer.position
            return tile.vertices == 6 and p[1] == x and p[2] == y and p[3] == z
                and p[7] == x + world.CHUNK and p[8] == y and p[9] == z + world.CHUNK
        end
        check("flat sea covers waiting chunk " .. index, covers(floor, world.SEABED) and covers(water, 0))
    end
end
