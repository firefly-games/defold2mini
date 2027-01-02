local build = require("minigame.editor.build")
local hooks = dofile("hooks.editor_script")

local bundle_output = "bundle/native-html5/wasm-web"
local calls = {}
build.load_profiles = function()
    return { wechat = { autoExport = true }, douyin = { autoExport = false } }
end

_G.editor = {
    prefs = { get = function() return nil end },
    external_file_attributes = function(path)
        return {
            is_file = path == "bin/defold-minigame.mjs",
            path = path:match("^/") and path or "/project/" .. path,
        }
    end,
    execute = function(command, entry, action, bundle_flag, bundle, config_flag, config, platform_flag, platform, options)
        assert(command == "node" and entry == "bin/defold-minigame.mjs" and action == "export")
        assert(bundle_flag == "--bundle" and type(bundle) == "string")
        assert(config_flag == "--config" and config == "minigame.export.json")
        assert(platform_flag == "--platform" and platform == "wechat")
        assert(options.reload_resources == false)
        calls[#calls + 1] = bundle
    end,
}

local function run_hook(variant, success, output_directory)
    hooks.on_bundle_finished({
        platform = "wasm-web",
        variant = variant,
        success = success,
        ["output-directory"] = output_directory or bundle_output,
    })
end

run_hook("debug", true)
run_hook("release", false)
assert(#calls == 0)
run_hook("release", true)
assert(#calls == 1 and calls[1] == bundle_output)

local manual_output
editor.bob = function(options)
    manual_output = options.bundle_output
    run_hook("release", true, "/project/" .. manual_output)
    assert(#calls == 1, "The menu's own Bob callback must not export twice")
    run_hook("release", true)
    assert(#calls == 2 and calls[2] == bundle_output, "An unrelated Release still reaches the hook")
end
editor.delete_directory = function(path)
    assert(path == "/" .. manual_output)
end
build.build_and_export("wechat", {})
assert(#calls == 3 and calls[3] == manual_output)

-- Exercise the real dialog, its saved selection and the hook with an editor stand-in.
local saved = { wechat = { appId = "touristappid", outputDir = "build/wechat", requireNotify = true, autoExport = true } }
saved.wechat.allPackages = true
local switch_to, original, stage, exported, fail_build, removed
local section = 0
local function identity(value) return value end
editor.ui = {
    PADDING = { LARGE = 1 }, label = identity, string_field = identity, select_box = identity,
    check_box = identity, dialog_button = identity, dialog = identity, grid = identity,
    show_dialog = function(dialog)
        if section == 0 then
            assert(dialog.buttons[4].result == "features")
            section = 1
            return "features"
        elseif section < 4 then
            assert(dialog.title:find("WeChat " .. section .. "/3", 1, true))
            for _, row in ipairs(dialog.content.children) do
                if row[1].text == "share" then row[2].on_value_changed(false) end
                if row[1].text == "banner unit" then row[2].on_value_changed(" test ") end
                if row[1].text == "ranking" then row[2].on_value_changed(true) end
            end
            section = section + 1
            return "next"
        end
        for _, row in ipairs(dialog.content.children) do
            if row[1].text == "Message delivery" then
                assert(row[2].value == original)
                row[2].on_value_changed(switch_to)
                return "export"
            end
        end
        error("Missing delivery selector")
    end,
}
editor.prefs.set = function() end
build.load_profiles = function() return saved end
build.save_profiles = function(profiles) saved = profiles end
editor.execute = function(_, _, action, flag, dir, ...)
    if action == "stage-native" then
        assert(flag == "--output" and not stage)
        stage = dir
    else
        assert(action == "export" and flag == "--bundle")
        local args = { ... }
        if stage then
            assert(args[5] == "--bob-root" and args[6] == "/project/" .. stage)
        else
            assert(#args == 5)
        end
        assert(not exported, "duplicate export from hook")
        exported = dir
    end
end
editor.bob = function(opts)
    assert(saved.wechat.requireNotify == nil)
    if saved.wechat.messageDelivery == "native" then
        assert(opts.root == "/project/" .. stage)
        assert(opts.bundle_output == opts.root .. "/build/default/bundle")
    else
        assert(not stage and not opts.root)
    end
    if fail_build then error("Injected Bob failure") end
    run_hook("release", true, opts.bundle_output)
    assert(not exported)
end
editor.delete_directory = function(path) removed = path end
local commands = dofile("minigame/editor/export.editor_script").get_commands()
local pure, native = "Pure Lua + JS", "Native Extension"
original = native
for _, mode in ipairs({pure, native, pure, native}) do
    stage, exported, removed, switch_to = nil, nil, nil, mode
    commands[1].run()
    assert(saved.wechat.features.share == false and saved.wechat.features.banner_unit == "test" and saved.wechat.features.ranking)
    assert(saved.wechat.messageDelivery == (mode == native and "native" or "polling"))
    assert(exported and removed == "/" .. (stage or exported))
    original = mode
end
stage, exported, removed, fail_build = nil, nil, nil, true
local ok, err = pcall(commands[1].run)
assert(not ok and err:find("Injected Bob failure") and not exported)
assert(removed == "/" .. stage)
fail_build, stage, switch_to = false, nil, pure
commands[1].run()
assert(exported and not stage)

-- A failed preparer has not handed over its directory. Never delete a colliding path.
original, switch_to, removed = pure, native, nil
editor.execute = function() error("Stage collision") end
local staged, reason = pcall(commands[1].run)
assert(not staged and reason:find("Stage collision") and not removed)
