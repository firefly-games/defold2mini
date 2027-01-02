// Install outside the checkout so undeclared dependencies cannot resolve via the repo.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadSupportMatrix, REPO_ROOT } from "../src/core/meta.mjs";
import { APP_ID, PLATFORMS } from "../test/helpers/workspace.mjs";
import { makeBundle } from "../test/helpers/bundle_fixture.mjs";

test("fresh npm consumer exports only ABI 2 modules", (t) => {
  const root = mkdtempSync(join(tmpdir(), "defold-consumer-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (program, args, cwd = root) => execFileSync(program, args, { cwd, encoding: "utf8" }).trim();
  const npm = (args, cwd) => process.env.npm_execpath
    ? run(process.execPath, [process.env.npm_execpath, ...args], cwd)
    : run("npm", args, cwd);
  const tarball = npm(["pack", "--silent", "--pack-destination", root], REPO_ROOT);
  writeFileSync(join(root, "package.json"), '{"private":true}');
  npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", "./" + tarball]);
  const directory = join(root, "node_modules", "@firefly-games", "defold2mini");
  const cli = join(directory, "bin", "defold-minigame.mjs");
  const matrix = loadSupportMatrix();
  assert.ok(run(process.execPath, [cli, "--version"]).includes(matrix.toolVersion));
  const sdk = readFileSync(join(directory, "minigame", "sdk.lua"), "utf8");
  assert.ok(!readdirSync(directory).includes("test"));
  assert.match(readFileSync(join(directory, "docs", "WECHAT_NOTIFY_zh.md"), "utf8"), /messageDelivery/);
  assert.match(readFileSync(join(directory, "docs", "WECHAT_OFFLINE_zh.md"), "utf8"), /sdk\.wechat_game/);
  assert.equal(existsSync(join(directory, "runtime", "wechat_rank.open.js")), true);
  assert.match(readFileSync(join(directory, "minigame_notify", "ext.manifest.in"), "utf8"), /MinigameNotify/);
  const native = readFileSync(join(directory, "minigame_notify", "src", "notify.cpp"), "utf8");
  assert.match(native, /NotifyPumpReady/);
  assert.equal(existsSync(join(directory, "minigame_notify", "ext.manifest")), false);
  writeFileSync(join(root, "game.project"), "[project]\ntitle = External\n");
  run(process.execPath, [cli, "stage-native", "--output", "build/native"]);
  assert.equal(readFileSync(join(root, "build/native/defold2mini_notify/src/notify.cpp"), "utf8"), native);
  assert.equal(existsSync(join(root, "build/native/node_modules")), false);
  assert.doesNotMatch(native, /Soak|mallinfo/);
  assert.ok(sdk.includes(matrix.toolVersion));
  assert.deepEqual(readdirSync(join(directory, "minigame")).sort(),
    ["editor", "internal", "pump.go", "pump.script", "sdk.lua", "wechat.lua"]);
  assert.deepEqual(readdirSync(join(directory, "minigame", "internal")).sort(),
    ["content_mount.lua", "delivery.lua", "objects.lua", "transport.lua", "wechat_game.lua"]);
  assert.deepEqual(readdirSync(join(directory, "minigame", "editor")).sort(),
    ["build.lua", "export.editor_script"]);
  makeBundle({ directory: join(root, "input") });
  for (const platform of PLATFORMS) {
    for (const diagnostics of [false, true]) {
      const outputName = platform + (diagnostics ? "-diagnostics" : "");
      const result = JSON.parse(run(process.execPath, [cli, "export", "--bundle", "input",
        "--platform", platform, "--appid", APP_ID, "--output", outputName,
        ...(diagnostics ? ["--diagnostics"] : []), "--json"]));
      assert.equal(result.report.bridgeAbi, 2);
      assert.equal(result.report.messageDelivery, "polling");
      assert.equal(existsSync(join(root, outputName, "js/notify.js")), false);
      assert.equal(result.report.runtimeSchema, 2);
      const output = join(root, outputName);
      assert.ok(existsSync(join(output, "js/env/clock.js")));
      assert.equal(existsSync(join(output, "js/wechat.js")), platform === "wechat");
      assert.equal(existsSync(join(output, "js/wechat_generated.js")), platform === "wechat");
      assert.equal(existsSync(join(output, "js/wechat_game.js")), platform === "wechat");
      assert.equal(existsSync(join(output, "js/wechat_rank.js")), platform === "wechat");
      assert.equal(existsSync(join(output, "js/tt.js")), platform !== "wechat");
      const bootConfig = readFileSync(join(output, "js/boot_config.js"), "utf8");
      assert.match(bootConfig, new RegExp('"diagnostics": ' + diagnostics));
      assert.ok(readFileSync(join(output, "js/diagnostics.js"), "utf8").includes("createDiagnostics"));
      for (const file of readdirSync(output, { recursive: true }).filter((name) => name.endsWith(".js"))) {
        assert.doesNotMatch(file, /(?:^|[/\\])(?:adapter|loader|bridge|platform_runtime)\.js$/);
        assert.doesNotMatch(readFileSync(join(output, file), "utf8"),
          /DefoldMiniGameBridge|__defoldMiniGame(?:Loader|Adapter|Config|BootEngine)|NotifySoak|_Soak|createDeviceCheck/);
      }
    }
  }
});
