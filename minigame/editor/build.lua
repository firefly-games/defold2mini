local M = {}
local profile_file = "minigame.export.json"
local dialog_bundle
local build_sequence = 0

M.platforms = { "wechat", "douyin", "tiktok" }

function M.load_profiles()
    if not editor.external_file_attributes(profile_file).exists then
        return {}
    end
    local profiles = json.decode(editor.get("/" .. profile_file, "text"))
    assert(type(profiles) == "table", "Expected platform profiles in " .. profile_file)
    return profiles
end

function M.save_profiles(profiles)
    local path = "/" .. profile_file
    local content = json.encode(profiles) .. "\n"
    if editor.external_file_attributes(profile_file).exists then
        editor.transact({ editor.tx.set(path, "text", content) })
    else
        editor.create_resources({ { path, content } })
    end
    editor.save()
end

local function cli_path()
    local configured = editor.prefs.get("defold2mini.cli") or ""
    if configured ~= "" then
        assert(editor.external_file_attributes(configured).is_file, "CLI entry not found: " .. configured)
        return configured
    end
    for _, path in ipairs({
        "bin/defold-minigame.mjs",
        "node_modules/@firefly-games/defold2mini/bin/defold-minigame.mjs",
    }) do
        if editor.external_file_attributes(path).is_file then
            return path
        end
    end
    error("Install defold2mini in this project or set its CLI entry in the Mini Game dialog.")
end

local function export_bundle(bundle_output, platform)
    assert(type(bundle_output) == "string" and bundle_output ~= "", "Defold did not provide a bundle output directory.")
    local node = editor.prefs.get("defold2mini.node") or ""
    editor.execute(node ~= "" and node or "node", cli_path(), "export",
        "--bundle", bundle_output, "--config", profile_file, "--platform", platform,
        { reload_resources = false })
end

function M.build_and_export(platform, profile)
    assert(not dialog_bundle, "A Mini Game build is already in progress.")
    -- Bob allows bundling under build/ only within its configured compilation output.
    local build_output = "build/default"
    local bundle_output
    repeat
        build_sequence = build_sequence + 1
        bundle_output = ("%s/defold2mini/%d-%d"):format(build_output, os.time(), build_sequence)
    until not editor.external_file_attributes(bundle_output).exists

    dialog_bundle = editor.external_file_attributes(bundle_output).path
    local ok, failure = pcall(editor.bob, {
        platform = "wasm-web",
        architectures = "wasm-web",
        variant = "release",
        output = build_output,
        bundle_output = bundle_output,
        all_packages = profile.allPackages == true,
    }, "resolve", "build", "bundle")
    if ok then
        ok, failure = pcall(export_bundle, bundle_output, platform)
    end
    local cleaned, cleanup_error = pcall(editor.delete_directory, "/" .. bundle_output)
    dialog_bundle = nil
    if not cleaned then
        print("Could not clean up " .. bundle_output .. ": " .. tostring(cleanup_error))
    end
    if not ok then
        error(failure, 0)
    end
end

-- A game project can register this function in its root hooks.editor_script.
function M.on_bundle_finished(opts)
    if not opts.success or opts.platform ~= "wasm-web" or opts.variant ~= "release" then
        return
    end

    -- Defold 1.14.2 passes the hyphenated key to Lua.
    local bundle_output = opts["output-directory"]
    -- The menu exports its own bundle after Bob returns.
    if dialog_bundle and type(bundle_output) == "string"
        and editor.external_file_attributes(bundle_output).path == dialog_bundle then
        return
    end

    local profiles = M.load_profiles()
    local failures = {}
    for _, platform in ipairs(M.platforms) do
        if profiles[platform] and profiles[platform].autoExport == true then
            local ok, failure = pcall(export_bundle, bundle_output, platform)
            if not ok then
                failures[#failures + 1] = platform .. ": " .. tostring(failure)
            end
        end
    end
    if #failures > 0 then
        error("Mini game export failed:\n" .. table.concat(failures, "\n"), 0)
    end
end

return M
