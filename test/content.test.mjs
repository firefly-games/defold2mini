import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { MiniGameExporter } from "../src/exporter/exporter.mjs";
import { readFakeGlue } from "./helpers/bundle_fixture.mjs";
import { APP_ID, PLATFORMS, makeWorkspace } from "./helpers/workspace.mjs";

const bytes = Buffer.from([0x50, 0x4b, 0, 1, 255]);
const path = "/tmp/defold-minigame-content/next.zip";
const playable = { op: "command", method: "startup.first_playable", args: {} };

function project(t, bootLayout, early = false) {
  const beforeMain = early ? `
    __fake.luaRun('"defold-minigame:probe"');
    __fake.marked = __fake.luaRun('${JSON.stringify({ v: 2, ...playable })}');
  ` : "";
  const ws = makeWorkspace(t, { glue: readFakeGlue().replace("fakeEngineMain(args);",
    "    __fake.files = FS;" + beforeMain + "    fakeEngineMain(args);") });
  writeFileSync(join(ws.root, "next.zip"), bytes);
  const packageConfig = join(ws.root, "packages.json");
  writeFileSync(packageConfig, JSON.stringify({
    subpackages: { next: { archive: "next.zip", prefetch: "after-first-playable" } },
  }));
  new MiniGameExporter().export({
    platform: "wechat", bootLayout, packageConfig, appId: APP_ID, bundleDir: ws.bundleDir,
    outputDir: ws.outputDir("wechat"), brotliQuality: 4, startTimeoutMs: 2000,
  });
  return ws;
}

async function start(ws, extendApi) {
  const host = ws.host("wechat", { extendApi });
  await host.require("game.js").default;
  const engine = host.gameGlobal.__sessionFixture;
  assert.equal(JSON.parse(engine.luaRun('"defold-minigame:probe"')).abi, 2);
  const call = (data) => JSON.parse(engine.luaRun(JSON.stringify({ v: 2, ...data })));
  let id = 0;
  return {
    host, engine, call,
    request: (method, args = { name: "next" }) => call({ op: "request", id: ++id, method, args }),
    release: () => call({ op: "command", method: "content.release", args: { name: "next" } }),
    poll: () => call({ op: "poll" }).data.items,
  };
}

for (const layout of ["engine-subpackage", "main"]) {
  test(`M4 ${layout}: no playable signal, declared ZIP stages once and releases by name`, async (t) => {
    const { host, engine, request, poll, release } = await start(project(t, layout));
    assert.equal(host.count("preDownloadSubpackage"), 0);
    for (const args of [{ name: "engine" }, { name: "../next" }, { name: "next", path: "/other" }]) {
      assert.equal(request("content.stage", args).error.code, "INVALID_ARGUMENT");
    }
    assert.ok(request("content.stage").ok);
    assert.ok(request("content.stage").ok);
    assert.equal(release().error.code, "BUSY");
    await host.settle(12);
    assert.deepEqual(poll().map((item) => item.data.name), ["next", "next"]);
    assert.deepEqual(Buffer.from(engine.files.readFile(path)), bytes);
    assert.equal(host.calls.get("fs.readFileSync").filter(([file]) => file === "next/content.zip").length, 1);
    assert.equal(host.count("preDownloadSubpackage"), 0);
    const unlink = engine.files.unlink;
    engine.files.unlink = () => { throw new Error("busy"); };
    assert.equal(release().error.code, "OUTCOME_UNKNOWN");
    engine.files.unlink = unlink;
    assert.ok(release().ok);
    assert.throws(() => engine.files.readFile(path));
  });

  test(`M4 ${layout}: early signal waits for main, prefetch failure falls back to one activation`, async (t) => {
    let prefetch;
    const { host, engine, request, poll, call } = await start(project(t, layout, true), (api) => {
      api.preDownloadSubpackage = (args) => { prefetch = args; };
    });
    assert.ok(JSON.parse(engine.marked).ok);
    assert.ok(call(playable).ok);
    const stages = host.logs.map(({ line }) => line);
    const index = (name) => stages.findIndex((line) => line.includes('"stage":"' + name + '"'));
    assert.ok(index("first_playable") >= 0 && index("first_playable") < index("main_return"));
    assert.ok(index("prefetch_subpackage_start") > index("engine_running"));
    assert.ok(request("package.prefetch").ok);
    assert.ok(request("package.load").ok);
    assert.ok(request("content.stage").ok);
    assert.equal(host.count("loadSubpackage"), layout === "main" ? 0 : 1);
    prefetch.fail({});
    prefetch.success({});
    await host.settle(12);
    assert.deepEqual(poll().map((item) => item.ok), [false, true, true]);
    assert.equal(host.calls.get("loadSubpackage").filter(([name]) => name === "next").length, 1);
    assert.deepEqual(Buffer.from(engine.files.readFile(path)), bytes);
  });
}

test("M4 invalid content paths fail before allocation, missing prefetch still allows demand", async (t) => {
  const ws = project(t, "main");
  const bad = ws.host("wechat");
  bad.require("js/boot_config.js").default.contentArchives[0].path = "../other";
  await assert.rejects(bad.require("game.js").default, /Invalid content/);
  assert.equal(bad.count("createCanvas"), 0);
  const { host, request, poll, call } = await start(ws, (api) => { delete api.preDownloadSubpackage; });
  assert.ok(call(playable).ok);
  assert.equal(request("package.prefetch").error.code, "UNSUPPORTED");
  assert.ok(request("content.stage").ok);
  await host.settle(10);
  assert.ok(poll()[0].ok);
});

test("M4 stopped staging ignores a late read, malformed bytes do not poison retry", async (t) => {
  let read;
  const { host, engine, request, call, poll } = await start(project(t, "main"), (api) => {
    api.getFileSystemManager().readFile = (args) => { read = args; };
  });
  assert.ok(request("content.stage").ok);
  await host.settle();
  call({ op: "stop", id: 1 });
  read.success({ data: bytes });
  assert.deepEqual(poll(), []);
  assert.throws(() => engine.files.readFile(path));
  assert.ok(request("content.stage").ok);
  await host.settle();
  read.success({ data: bytes.subarray(1) });
  assert.equal(poll()[0].error.code, "HOST_ERROR");
  assert.ok(request("content.stage").ok);
  await host.settle();
  read.success({ data: Buffer.concat([Buffer.from([4]), bytes]).subarray(1) });
  assert.ok(poll()[0].ok);
  assert.deepEqual(Buffer.from(engine.files.readFile(path)), bytes);
});

test("M4 without an SDK, configured prefetch does not run or install service listeners", async (t) => {
  const ws = project(t, "main");
  const host = ws.host("wechat");
  const game = await host.require("game.js").default;
  host.frame(10);
  await host.settle();
  assert.equal(game.state, "running");
  assert.equal(host.gameGlobal.__sessionFixture.mainCalled, 1);
  assert.equal(host.count("preDownloadSubpackage"), 0);
  assert.equal(host.count("loadSubpackage"), 0);
  assert.equal(host.count("onShareAppMessage"), 0);
});

test("M4 activation gets its own timeout after a stalled prefetch and ignores late completion", async (t) => {
  let prefetch;
  let activate;
  const { host, call, request, poll } = await start(project(t, "main"), (api) => {
    api.preDownloadSubpackage = (args) => { prefetch = args; };
    api.loadSubpackage = (args) => { activate = args; };
  });
  const timers = [];
  host.global.setTimeout = (fn, ms) => ms === 2000 ? timers.push(fn) : setTimeout(fn, ms);
  assert.ok(call(playable).ok);
  assert.ok(request("package.load").ok);
  assert.ok(request("package.load").ok);
  assert.ok(call({ op: "stop", id: 1 }).ok);
  assert.equal(activate, undefined);
  assert.equal(timers.length, 1);
  timers[0]();
  assert.equal(timers.length, 2);
  prefetch.success({});
  activate.success({});
  timers[1]();
  assert.deepEqual(poll().map((item) => [item.id, item.ok]), [[2, true]]);
});

test("M4 read timeout drops late ZIP data and a fresh read succeeds", async (t) => {
  const reads = [];
  const { host, engine, request, poll } = await start(project(t, "main"), (api) => {
    api.getFileSystemManager().readFile = (args) => reads.push(args);
  });
  assert.ok(request("package.load").ok);
  await host.settle();
  assert.ok(poll()[0].ok);
  const timers = [];
  host.global.setTimeout = (fn, ms) => ms === 2000 ? timers.push(fn) : setTimeout(fn, ms);
  assert.ok(request("content.stage").ok);
  await host.settle();
  timers[0]();
  assert.equal(poll()[0].error.code, "TIMEOUT");
  assert.ok(request("content.stage").ok);
  await host.settle();
  reads[0].success({ data: bytes });
  assert.throws(() => engine.files.readFile(path));
  reads[1].success({ data: bytes });
  assert.ok(poll()[0].ok);
});

for (const platform of PLATFORMS) {
  test(platform + " coalesces normal package retries without exposing ZIP operations", async (t) => {
    const ws = makeWorkspace(t);
    const dir = join(ws.root, "episode");
    mkdirSync(dir);
    writeFileSync(join(dir, "note.txt"), "ready");
    let attempts = 0;
    let denied;
    const host = await ws.run(platform, {
      exportOptions: { subpackages: [{ name: "episode", dir }] },
      hostOptions: { extendApi(api) {
        const load = api.loadSubpackage;
        api.loadSubpackage = function (args) {
          if (args.name === "episode" && ++attempts === 1) {
            denied = args;
            return {};
          }
          return load.call(this, args);
        };
      } },
    });
    const { capabilities } = host.info();
    assert.ok(capabilities.includes("package.load"));
    assert.ok(!capabilities.some((method) => method.startsWith("content.")));
    if (platform !== "wechat") assert.ok(!capabilities.includes("package.prefetch"));
    const request = (id) => host.lua({ v: 2, op: "request", id, method: "package.load",
      args: { name: "episode" } });
    const poll = () => host.lua({ v: 2, op: "poll" }).data.items;
    assert.ok(request(1).ok);
    assert.ok(request(2).ok);
    assert.equal(attempts, 1);
    denied.fail({ errMsg: "permission denied" });
    await host.settle();
    assert.deepEqual(poll().map((item) => [item.id, item.error.code]), [[1, "HOST_ERROR"], [2, "HOST_ERROR"]]);
    assert.ok(request(3).ok);
    denied.success({});
    await host.settle(10);
    assert.ok(request(4).ok);
    await host.settle();
    assert.deepEqual(poll().map((item) => [item.id, item.data.name]), [[3, "episode"], [4, "episode"]]);
    assert.equal(attempts, 2);
    assert.ok(host.state.loadedSubpackages.has("episode"));
  });
}
