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
