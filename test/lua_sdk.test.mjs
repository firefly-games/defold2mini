import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

import { readFakeGlue } from "./helpers/bundle_fixture.mjs";
import { MiniGameExporter } from "../src/exporter/exporter.mjs";
import { REPO_ROOT } from "../src/core/meta.mjs";
import { makeWorkspace } from "./helpers/workspace.mjs";

// Defold runs Lua 5.1 semantics (LuaJIT on most platforms), so LuaJIT is the
// faithful interpreter for the SDK. Without it these tests are skipped.
const LUAJIT = ["luajit", "lua5.1", "lua"].find((name) => spawnSync(name, ["-v"]).status === 0) || null;
const skip = LUAJIT ? false : "no LuaJIT or Lua 5.1 interpreter is installed";

/**
 * Runs a Lua scenario. In "bridge" mode every html5.run() call is answered by
 * `answer(code)`; a negative sleep asks the test to act on the host.
 */
function runLua({ mode, scenario, answer, onSignal, env = {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn(LUAJIT, [join("test", "lua", "harness.lua"), mode, join("test", "lua", scenario)], {
      cwd: REPO_ROOT, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"],
    });
    const logs = [];
    let stderr = "";
    let results = null;
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const reply = (line) => child.stdin.write(`${line}\n`);
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line.startsWith(">")) {
        try {
          reply(`ok ${answer(line.slice(1))}`);
        } catch (error) {
          reply(`err ${String(error.message).replace(/\n/g, " ")}`);
        }
      } else if (line.startsWith("~")) {
        const millis = Number(line.slice(1));
        if (millis < 0) { onSignal(millis); reply("done"); } else setTimeout(() => reply("done"), millis);
      } else if (line.startsWith("# ")) {
        logs.push(line.slice(2));
      } else if (line.startsWith("DONE ")) {
        results = JSON.parse(line.slice(5));
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0 || results === null) {
        reject(new Error(`luajit exited with ${code}: ${stderr || "(no output)"}`));
        return;
      }
      resolve({ results: Array.isArray(results) ? results : [], logs });
    });
  });
}

function assertAllPassed(results, minimum) {
  const failed = results.filter((result) => !result.ok).map((result) => `${result.name}: ${result.detail}`);
  assert.deepEqual(failed, []);
  assert.ok(results.length >= minimum, `expected at least ${minimum} checks, ran ${results.length}`);
}

test("ABI 2: shared GO/GUI transport through the actual session export", { skip }, async (t) => {
  const ws = makeWorkspace(t);
  new MiniGameExporter().export({
    platform: "wechat", outputDir: ws.outputDir("wechat"), appId: "wx0123456789abcdef",
    bundleDir: ws.bundleDir, brotliQuality: 4,
  });
  let checks = 0;
  const host = ws.host("wechat", { extendApi(api) {
    api.checkSession = ({ success, fail }) => {
      checks++;
      fail({ errMsg: "session expired" });
      success();
      return Promise.reject(new Error("late"));
    };
  } });
  await host.require("game.js").default;
  let broken = false;
  let polls = 0;
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_abi2.lua",
    onSignal(n) {
      if (n === -1) { host.hide(); host.show(); }
      else broken = true;
    },
    answer(text) {
      if (text.includes('"op":"poll"')) {
        polls++;
        if (broken) return '{"ok":true,"data":{"items":[{"kind":"bad"}]}}';
      }
      return host.gameGlobal.__sessionFixture.luaRun(text);
    },
  });
  assertAllPassed(results, 17);
  assert.equal(polls, 8);
  assert.equal(checks, 37);
});

test("ABI 2 caches probe failures and sends no operations to an incompatible host", { skip }, async () => {
  for (const [mode, response, expected] of [
    ["native", "", "UNAVAILABLE"],
    ["bridge", "defold-minigame:probe", "UNAVAILABLE"],
    ["bridge", '{"brand":"defold-minigame","abi":1}', "ABI_MISMATCH"],
  ]) {
    const calls = [];
    const { results } = await runLua({
      mode, scenario: "scenario_abi2_probe.lua", env: { EXPECTED: expected },
      answer(text) { calls.push(text); return response; },
    });
    assertAllPassed(results, 2);
    assert.deepEqual(calls, mode === "native" ? [] : ['"defold-minigame:probe"']);
  }
});

test("ABI 2 rejects undeclared error fields and stops sending after a broken reply", { skip }, async () => {
  let calls = 0;
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_abi2_probe.lua", env: { EXPECTED: "PROTOCOL_ERROR" },
    answer() {
      calls++;
      return calls === 1 ? '{"brand":"defold-minigame","abi":2}'
        : '{"ok":false,"error":{"code":"BUSY","message":"busy","unexpected":true}}';
    },
  });
  assertAllPassed(results, 2);
  assert.equal(calls, 2);
});

test("ABI 2 Lua resource owners release listeners, queued tickets and pending actions on detach", { skip }, async (t) => {
  const ws = makeWorkspace(t);
  new MiniGameExporter().export({
    platform: "wechat", outputDir: ws.outputDir("wechat"), appId: "wx0123456789abcdef",
    bundleDir: ws.bundleDir, brotliQuality: 4,
  });
  let listener;
  let removed = 0;
  let destroyed = 0;
  const host = ws.host("wechat", { extendApi(api) {
    api.createInnerAudioContext = () => ({
      play() {}, pause() {}, stop() {}, seek() {},
      onEnded(fn) { listener = fn; },
      offEnded(fn) { assert.equal(fn, listener); removed++; },
      destroy() { destroyed++; },
    });
  } });
  await host.require("game.js").default;
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_resources.lua",
    onSignal(value) {
      if (value === -3) host.state.lastGameClubButton._tap();
      else listener();
    },
    answer: (text) => host.gameGlobal.__sessionFixture.luaRun(text),
  });
  assertAllPassed(results, 15);
  assert.equal(removed, 1);
  assert.equal(destroyed, 1);
  assert.equal(host.state.lastGameClubButton.destroyed, true);
  assert.equal(host.state.lastBannerAd.destroyed, true);
});

test("M4 Lua pump owns staging, shared mounts, timeout and separate cleanup retries", { skip }, async (t) => {
  const ws = makeWorkspace(t, { glue: readFakeGlue().replace("fakeEngineMain(args);",
    "__fake.files = FS; fakeEngineMain(args);") });
  const packageConfig = join(ws.root, "packages.json");
  writeFileSync(join(ws.root, "next.zip"), "fixture");
  writeFileSync(packageConfig, JSON.stringify({ subpackages: { next: { archive: "next.zip" } } }));
  new MiniGameExporter().export({
    platform: "wechat", outputDir: ws.outputDir("wechat"), appId: "wx0123456789abcdef",
    bundleDir: ws.bundleDir, brotliQuality: 4, packageConfig, bootLayout: "main",
  });
  const host = ws.host("wechat");
  await host.require("game.js").default;
  const engine = host.gameGlobal.__sessionFixture;
  const files = engine.files;
  const path = "/tmp/defold-minigame-content/next.zip";
  const unlink = files.unlink;
  let retained = false;
  let immediate = 0;
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_mount.lua",
    onSignal(value) {
      if (value === -1) files.unlink = () => { files.unlink = unlink; throw new Error("injected"); };
      if (value === -3) {
        try { files.readFile(path); } catch (_) { immediate++; }
      }
      if (value === -2) retained = Buffer.from(files.readFile(path)).toString() === "fixture";
    },
    answer: (text) => engine.luaRun(text),
  });
  assertAllPassed(results, 20);
  assert.ok(retained);
  assert.equal(immediate, 2);
  assert.throws(() => files.readFile(path));
  assert.equal(host.count("loadSubpackage"), 1);
  assert.equal(host.logs.filter(({ line }) => line.includes("content_archive_released")).length, 8);
});
