import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

import { readLuaApi } from "../scripts/lib/lua_api.mjs";
import { collectWechatApi } from "../scripts/generate_wechat_api.mjs";
import { runtimeRealm } from "./helpers/runtime_realm.mjs";
import { findLua } from "../scripts/lib/lua_tools.mjs";
import { readFakeGlue } from "./helpers/bundle_fixture.mjs";
import { exportBundle } from "../src/exporter/exporter.mjs";
import { REPO_ROOT } from "../src/core/meta.mjs";
import { createTransport } from "../runtime/js/transport.js";
import { makeWorkspace } from "./helpers/workspace.mjs";
import { installWechatFixture } from "./helpers/wechat_fixture.mjs";

// Defold runs Lua 5.1 semantics (LuaJIT on most platforms), so LuaJIT is the
// faithful interpreter for the SDK. Without it these tests are skipped.
const LUAJIT = findLua() || null;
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

// Exercise routing for every declaration. Handwritten cases below check real field names and projections.
function sampleValue(type) {
  if (typeof type === "string") return { string: "sample", number: 1, boolean: false }[type];
  if (Object.hasOwn(type, "literal")) return type.literal;
  if (type.union) return sampleValue(type.union[0]);
  if (type.array) return [sampleValue(type.array)];
  return Object.fromEntries(Object.entries(type.fields).filter(([, field]) => !field.optional)
    .map(([key, field]) => [key, sampleValue(field.type)]));
}

test("Simulated: every WeChat example handles success, rejection and paired event removal", { skip }, async (t) => {
  const { entries } = collectWechatApi();
  const api = {}, cases = {}, calls = [], removed = [];
  const received = {}, expected = {};
  const listeners = new Map();
  let reject = false, loseStop = false, empty = false;
  for (const entry of entries) {
    const { name, op, off } = entry;
    const args = sampleValue(entry.args);
    if (entry.form === "positional") expected[name] = entry.parameters.map((key) => args[key]);
    if (entry.form === "options") expected[name] = args;
    const failure = op === "request" || op === "command" ? entry.failure || "HOST_ERROR" : "HOST_ERROR";
    cases[name] = { args, op, failure };
    api[name] = (...params) => {
      const [options] = params;
      if (entry.form === "positional") received[name] = params;
      if (entry.form === "options") {
        const { success, fail, ...input } = options;
        received[name] = input;
      }
      calls.push(name);
      if (off) listeners.set(name, options);
      if (reject) {
        if (entry.form === "options") return options.fail({});
        throw new Error("simulated host failure");
      }
      const data = empty ? {} : sampleValue(entry.result);
      if (op === "query") return data;
      if (op === "command") return;
      if (entry.form === "options") options.success(data);
      else options(data);
    };
    if (off) api[off] = (listener) => {
      if (listeners.get(name) === listener) {
        removed.push(off);
        listeners.delete(name);
      }
    };
  }
  const methods = new Map([["runtime.info", { op: "query", call: () => ({ platform: "wechat" }) }]]);
  runtimeRealm(t, "wechat").require("js/wechat.js").registerWechat(methods, { api, platform: "wechat" });
  const bridge = createTransport(methods);
  t.after(() => bridge.close());
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_wechat_cases.lua",
    answer(text) {
      const reply = bridge.run(text);
      if (!loseStop || JSON.parse(text).op !== "stop") return reply;
      loseStop = false;
      return JSON.stringify({ ok: false, error: { code: "HOST_ERROR", message: "stop failed" } });
    },
    env: { WX_CASES: JSON.stringify(cases) },
    onSignal(signal) {
      if (signal === -2) loseStop = true;
      else if (signal === -3) empty = true;
      else reject = true;
    },
  });
  const names = entries.map((entry) => entry.name);
  const offs = entries.map((entry) => entry.off).filter(Boolean);
  // Preserve omitted positional arguments. A thrown host assertion would become an ABI error.
  assert.deepEqual(structuredClone(received), expected);
  assertAllPassed(results, names.length * 2 + offs.length * 3 + 2);
  const reads = entries.filter((entry) => !entry.manual).map((entry) => entry.name);
  assert.deepEqual(reads, ["getAppBaseInfo", "getBatteryInfoSync", "getDeviceInfo", "getSystemSetting",
    "getWindowInfo", "getBatteryInfo", "getNetworkType"]);
  assert.deepEqual(calls, [...names, "onMemoryWarning", "onMemoryWarning", ...reads, ...names]);
  assert.deepEqual(removed, [...offs, "offMemoryWarning", "offMemoryWarning", ...offs]);
  assert.equal(listeners.size, 0);
  t.diagnostic(names.length + " WeChat services, " + offs.length + " paired removals");
});

test("generated WeChat Lua entrypoints preserve native contracts and platform isolation", { skip }, async (t) => {
  for (const platform of ["wechat", "douyin", "tiktok"]) {
    const ws = makeWorkspace(t);
    ws.export(platform);
    let rejection, loginCalls = 0, removed = 0;
    let checkingOff = false;
    const host = ws.host(platform, { extendApi(api) {
      api.login = ({ success, timeout }) => { loginCalls++; assert.equal(timeout, 8000); success({ code: "official-code" }); };
      api.checkSession = ({ success }) => success({});
      api.requestSubscribeSystemMessage = ({ success }) => success({
        SYS_MSG_TYPE_INTERACTIVE: "accept", errMsg: "hidden", errno: 0,
      });
      api.onUnhandledRejection = (fn) => { rejection = fn; };
      api.offUnhandledRejection = (fn) => { assert.equal(fn, rejection); removed++; };
    } });
    await host.require("game.js").default;
    const { results } = await runLua({ mode: "bridge", scenario: "scenario_wechat.lua",
      answer(text) {
        const { method } = JSON.parse(text);
        if (method === "lifecycle.changed") checkingOff = true;
        if (checkingOff) assert.notEqual(method, "runtime.info", "off must validate the subscription locally");
        return host.gameGlobal.__sessionFixture.luaRun(text);
      },
      onSignal() {
        if (platform === "wechat") rejection({ reason: new Error("native error"), promise: Promise.resolve() });
        else { host.hide(); host.show(); }
      },
    });
    assertAllPassed(results, 7);
    assert.equal(loginCalls, platform === "wechat" ? 1 : 0);
    assert.equal(removed, platform === "wechat" ? 1 : 0);
  }
});

test("Lua handles expose only their own methods and preserve native call forms", { skip }, async (t) => {
  for (const platform of ["wechat", "douyin"]) {
    const ws = makeWorkspace(t);
    const loads = [];
    let released = 0;
    const host = await ws.run(platform, { hostOptions: { extendApi(api) {
      for (const factory of ["createInnerAudioContext", "createBannerAd", "createCustomAd", "createInterstitialAd",
        "createGameClubButton", "createPageManager", "createSplashAd"]) {
        api[factory] = () => ({
          destroy() { released++; },
          show() {},
          hide() {},
          load(options) { loads.push([factory, options && { ...options }]); },
        });
      }
    } } });
    const { results } = await runLua({
      mode: "bridge", scenario: "scenario_object_types.lua",
      answer: code => host.gameGlobal.__sessionFixture.luaRun(code),
    });
    assertAllPassed(results, platform === "wechat" ? 150 : 25);
    assert.deepEqual(loads, platform === "wechat"
      ? [["createInterstitialAd", undefined], ["createPageManager", { openlink: "club-link" }]]
      : [["createSplashAd", undefined]]);
    assert.equal(released, platform === "wechat" ? 6 : 1);
  }
});

test("ABI 2 polls on a shared deadline and drains saturated batches on the next frame", { skip }, async () => {
  let emit;
  const bridge = createTransport(new Map([
    ["test.stream", { op: "subscribe", call(_, send) { emit = send; } }],
    ["test.once", { op: "request", call(_, send) { send({ value: "result" }); } }],
  ]));
  try {
    const { results } = await runLua({
      mode: "bridge", scenario: "scenario_poll.lua",
      answer: bridge.run,
      onSignal(n) {
        if (n === -1) {
          emit({ value: "hide" });
          emit({ value: "show" });
        } else if (n === -2) {
          for (let i = 1; i <= 18; i++) emit({ value: String(i) });
        } else if (n === -3) {
          // The first three records leave the fourth record one byte over the batch budget.
          [4084, 4084, 4085, 4096, 100, 100].forEach((size, index) => {
            const data = { value: String(index + 1), payload: "" };
            const overhead = Buffer.byteLength(JSON.stringify({ kind: "event", id: 1, data }));
            data.payload = "x".repeat(size - overhead);
            emit(data);
          });
        } else if (n === -4) {
          for (let i = 1; i <= 16; i++) emit({ value: String(i) });
        }
      },
    });
    assertAllPassed(results, 61);
  } finally {
    bridge.close();
  }
});

test("ABI 2: shared GO/GUI transport through the actual session export", { skip }, async (t) => {
  const ws = makeWorkspace(t);
  exportBundle({
    platform: "wechat", outputDir: ws.outputDir("wechat"), appId: "wx0123456789abcdef",
    bundleDir: ws.bundleDir, brotliQuality: 4,
  });
  let checks = 0;
  const host = ws.host("wechat", { extendApi(api) {
    api.checkSession = ({ success, fail }) => {
      checks++;
      success({});
      fail({ errMsg: "late failure" });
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
  assert.equal(polls, 9);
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
  exportBundle({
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
      destroy() { if (++destroyed === 1) throw new Error("transient destroy failure"); },
    });
  } });
  await host.require("game.js").default;
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_resources.lua",
    onSignal(value) {
      if (value === -3) host.state.lastGameClubButton._tap();
      else listener();
    },
    answer(text) {
      if (JSON.parse(text).method === "audio.release_result") {
        return '{"ok":false,"error":{"code":"BUSY","message":"BUSY"}}';
      }
      return host.gameGlobal.__sessionFixture.luaRun(text);
    },
  });
  assertAllPassed(results, 24);
  assert.equal(removed, 1);
  assert.equal(destroyed, 2);
  assert.equal(host.state.lastGameClubButton.destroyed, true);
  assert.equal(host.state.lastBannerAd.destroyed, true);
});

test("M4 Lua pump owns staging, shared mounts, timeout and separate cleanup retries", { skip }, async (t) => {
  const ws = makeWorkspace(t, { glue: readFakeGlue().replace("fakeEngineMain(args);",
    "__fake.files = FS; fakeEngineMain(args);") });
  const packageConfig = join(ws.root, "packages.json");
  writeFileSync(join(ws.root, "next.zip"), "fixture");
  writeFileSync(packageConfig, JSON.stringify({ subpackages: { next: { archive: "next.zip" } } }));
  exportBundle({
    platform: "wechat", outputDir: ws.outputDir("wechat"), appId: "wx0123456789abcdef",
    bundleDir: ws.bundleDir, brotliQuality: 4, packageConfig, bootLayout: "main",
  });
  let holdRead = false;
  let finishRead;
  const host = ws.host("wechat", { extendApi(api) {
    const fs = api.getFileSystemManager();
    const readFile = fs.readFile.bind(fs);
    fs.readFile = (options) => {
      if (!holdRead || options.filePath !== "next/content.zip") return readFile(options);
      holdRead = false;
      finishRead = () => options.success({ data: fs.readFileSync(options.filePath) });
    };
  } });
  await host.require("game.js").default;
  const engine = host.gameGlobal.__sessionFixture;
  const files = engine.files;
  const path = "/tmp/defold-minigame-content/next.zip";
  const unlink = files.unlink;
  let retained = false;
  let immediate = 0;
  let retainedDuringShutdown = false;
  let lateReadDiscarded = false;
  let stagedBeforeShutdown = false;
  let stagedReleased = false;
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_mount.lua",
    onSignal(value) {
      if (value === -1) files.unlink = () => { files.unlink = unlink; throw new Error("injected"); };
      if (value === -3) {
        try { files.readFile(path); } catch (_) { immediate++; }
      }
      if (value === -2) retained = Buffer.from(files.readFile(path)).toString() === "fixture";
      if (value === -4) retainedDuringShutdown = Buffer.from(files.readFile(path)).toString() === "fixture";
      if (value === -5) holdRead = true;
      if (value === -6 && finishRead) {
        finishRead();
        finishRead = undefined;
        try { files.readFile(path); } catch (_) { lateReadDiscarded = true; }
      }
      if (value === -7 && finishRead) {
        finishRead();
        finishRead = undefined;
        try { stagedBeforeShutdown = Buffer.from(files.readFile(path)).toString() === "fixture"; } catch (_) { /* assertion below */ }
      }
      if (value === -8) {
        try { files.readFile(path); } catch (_) { stagedReleased = true; }
      }
    },
    answer: (text) => engine.luaRun(text),
  });
  assertAllPassed(results, 24);
  assert.ok(retained);
  assert.ok(retainedDuringShutdown);
  assert.ok(lateReadDiscarded);
  assert.ok(stagedBeforeShutdown);
  assert.ok(stagedReleased);
  assert.equal(immediate, 2);
  assert.throws(() => files.readFile(path));
  assert.equal(host.count("loadSubpackage"), 1);
  assert.equal(host.logs.filter(({ line }) => line.includes("content_archive_released")).length, 13);
});

test("unified example exercises advertised host operations including live object methods", { skip }, async (t) => {
  const ws = makeWorkspace(t);
  const outputDir = ws.outputDir("wechat");
  exportBundle({
    platform: "wechat", outputDir, appId: "wx0123456789abcdef", bundleDir: ws.bundleDir, brotliQuality: 4,
    diagnostics: true,
  });
  const project = join(outputDir, "js/project.js");
  writeFileSync(project, readFileSync(project, "utf8").replace("Object.freeze({})",
    'Object.freeze({ example_legacy: "example_old" })'));
  let live = 0;
  let payments = 0;
  let wechat;
  function resource(options = {}) {
    live++;
    const object = {
      style: options.style, play() {}, pause() {}, seek() {}, stop() {}, isShow: () => false,
      async load() {}, show() {}, hide() {},
      destroy() { live--; },
    };
    for (const event of ["Canplay", "Play", "Pause", "Ended", "Stop", "Error", "Tap", "Load", "Resize", "Close", "Hide"]) {
      object["on" + event] = (fn) => {
        object[event] = fn;
        // Some integrations notify synchronously during registration.
        fn({});
      };
      object["off" + event] = (fn) => { if (object[event] === fn) delete object[event]; };
    }
    return object;
  }
  const host = ws.host("wechat", { extendApi(api) {
    wechat = installWechatFixture(api);
    for (const type of ["BannerAd", "InterstitialAd", "CustomAd", "SplashAd", "InnerAudioContext", "GameClubButton", "PageManager"]) {
      api["create" + type] = type === "PageManager" ? () => ({ ...resource(), on() {}, off() {} }) : resource;
    }
    for (const method of ["showShareMenu", "showLoading", "hideLoading", "showToast", "hideToast", "showModal", "vibrateShort", "vibrateLong", "setKeepScreenOn",
      "setClipboardData", "getClipboardData", "exitMiniProgram", "restartMiniProgram", "getGameClubData", "login", "checkSession"]) {
      api[method] = ({ success } = {}) => success && success({ data: "Defold bridge test", code: "fixture" });
    }
    api.createRewardedVideoAd = () => ({
      async load() {},
      onClose(handler) { this.close = handler; },
      show() { this.close({ isEnded: true }); },
    });
    api.requestMidasPayment = () => { payments++; };
  } });
  host.storage.set("example_old", "migration-test");
  const session = await host.require("game.js").default;
  const engine = host.gameGlobal.__sessionFixture;
  const methods = new Set();
  const accepted = new Set();
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_example.lua",
    answer(text) {
      const reply = engine.luaRun(text);
      const { method } = JSON.parse(text);
      if (method && JSON.parse(reply).ok) accepted.add(method);
      if (method === "runtime.info" || (method && method.endsWith(".create"))) {
        let offset = 0;
        while (offset !== false) {
          const info = JSON.parse(engine.luaRun(JSON.stringify({ v: 2, op: "query", method: "runtime.capabilities", args: { offset } })));
          for (const name of info.data.names) methods.add(name);
          offset = info.data.nextOffset;
        }
      }
      return reply;
    },
  });
  assertAllPassed(results, 60);
  assert.equal(payments, 0);
  assert.equal(live, 0);
  for (const listeners of wechat.events.values()) assert.equal(listeners.size, 0);
  assert.equal(session.diagnostics.sdkObjects.current, 0);
  assert.ok(session.diagnostics.sdkObjects.peak > 0);
  assert.ok(session.diagnostics.transport.polls > 0);
  const handles = readLuaApi().methods.filter(({ key }) => !key.startsWith("game."));
  const actions = new Set([...accepted].filter((name) => /^(audio|club|ads)\./.test(name) && !name.startsWith("ads.rewarded."))
    .map((name) => name.split(".").at(-1)));
  for (const { name } of handles) {
    assert.ok(actions.has(name === "destroy" ? "release" : name), "Missing example object action " + name);
  }
  t.diagnostic(accepted.size + " accepted services, one rejected order, " + handles.length + " object methods");
  assert.ok(methods.size > 70);
  assert.deepEqual([...methods].filter((method) => !accepted.has(method)), ["payment.request"]);
});

test("WeChat game workflows work without an Island module or a GUI", { skip }, async () => {
  const scenario = "scenario_game.lua";
  const source = readFileSync(join("test", "lua", scenario), "utf8");
  for (const record of readLuaApi().methods.filter(({ key }) => key.startsWith("game."))) {
    assert.ok(source.includes("game:" + record.name + "("), "Missing workflow " + record.key);
  }
  const { results } = await runLua({ mode: "bridge", scenario, answer: () => assert.fail("Unexpected host access") });
  assert.ok(results.length > 0);
  assert.deepEqual(results.filter((item) => !item.ok), []);
});

test("async destruction completes independently of its observers and scene lifetime", { skip }, async (t) => {
  const ws = makeWorkspace(t);
  let jobs = [];
  let attempts = 0;
  const byPhase = {};
  const host = await ws.run("wechat", { hostOptions: { extendApi(api) {
    api.createCustomAd = options => ({
      destroy() {
        attempts++;
        const phase = options.adUnitId;
        byPhase[phase] = (byPhase[phase] || 0) + 1;
        if (phase === "throw" || phase === "unknown") throw new Error("native cleanup refused");
        return new Promise((resolve, reject) => jobs.push({ resolve, reject }));
      },
    });
  } } });
  const { results } = await runLua({
    mode: "bridge", scenario: "scenario_destroy_async.lua",
    answer: code => host.gameGlobal.__sessionFixture.luaRun(code),
    onSignal(signal) {
      const active = jobs;
      jobs = [];
      for (const job of active) {
        if (signal === -2) job.reject(new Error("native cleanup rejected"));
        else job.resolve();
      }
    },
  });
  assertAllPassed(results, 10);
  assert.deepEqual(byPhase, { test: 24, throw: 2, queued: 2, posted: 2, delivered: 2, unknown: 1 });
  assert.equal(attempts, 33);
  assert.equal(jobs.length, 0);
});
