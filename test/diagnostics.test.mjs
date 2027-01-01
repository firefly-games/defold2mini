import assert from "node:assert/strict";
import test from "node:test";

import { createDiagnostics } from "../runtime/js/diagnostics.js";
import { createTransport } from "../runtime/js/transport.js";
import { readFakeGlue } from "./helpers/bundle_fixture.mjs";
import { makeWorkspace } from "./helpers/workspace.mjs";

test("Wasm capacity follows the current heap view and preserves earlier snapshots", () => {
  const diagnostics = createDiagnostics(() => 0);
  assert.equal(diagnostics.snapshot().wasmMemoryBytes, null);
  const engine = {};
  diagnostics.attachEngine(engine);
  assert.equal(diagnostics.snapshot().wasmMemoryBytes, null);
  const memory = new WebAssembly.Memory({ initial: 2, maximum: 4 });
  engine.HEAPU8 = new Uint8Array(memory.buffer);
  const before = diagnostics.snapshot();
  assert.equal(before.wasmMemoryBytes, 131072);
  memory.grow(1);
  assert.equal(diagnostics.snapshot().wasmMemoryBytes, null);
  engine.HEAPU8 = new Uint8Array(memory.buffer);
  assert.equal(diagnostics.snapshot().wasmMemoryBytes, 196608);
  assert.equal(before.wasmMemoryBytes, 131072);
  assert.equal(Object.isFrozen(before), true);
});

test("the exported engine supplies the live heap even without a Lua bridge", async (t) => {
  const glue = readFakeGlue() + `
    Module.HEAPU8 = new Uint8Array(65536);
    __fake.replaceHeap = function () { Module.HEAPU8 = new Uint8Array(131072); };
  `;
  const ws = makeWorkspace(t, { glue });
  const host = await ws.run("wechat", { exportOptions: { diagnostics: true } });
  const session = await host.require("game.js").default;
  const first = session.diagnostics;
  assert.equal(first.wasmMemoryBytes, 65536);
  host.engine.replaceHeap();
  assert.equal(session.diagnostics.wasmMemoryBytes, 131072);
  assert.equal(session.diagnostics.transport, null);
  assert.equal(first.wasmMemoryBytes, 65536);
});

test("diagnostics snapshots aggregate queue pressure, waits and errors without retaining payloads", () => {
  let time = 100;
  const diagnostics = createDiagnostics(() => time);
  let emit;
  let finish;
  const bridge = createTransport(new Map([
    ["stream", { op: "subscribe", coalesce: (data) => data.key, call(_, send) { emit = send; } }],
    ["once", { op: "request", call(_, send) { finish = send; } }],
  ]), diagnostics);
  const call = (op, rest = {}) => JSON.parse(bridge.run(JSON.stringify({ v: 2, op, ...rest })));
  diagnostics.stage("main_start");
  diagnostics.stage("private-host-payload");
  diagnostics.frame();
  call("subscribe", { method: "stream", args: {}, id: 1 });
  call("request", { method: "once", args: {}, id: 2 });
  emit({ key: "progress", secret: "private-host-payload", value: 1 });
  time += 10;
  emit({ key: "progress", secret: "private-host-payload", value: 2 });
  finish({ token: "private-host-payload" });
  const queued = diagnostics.snapshot(bridge);
  assert.equal(queued.transport.queueItems, 2);
  assert.equal(queued.transport.terminalItems, 1);
  assert.equal(queued.transport.coalesced, 1);
  assert.equal(queued.transport.peakPending, 2);
  assert.equal(queued.transport.requests, 0);
  assert.equal(queued.transport.subscriptions, 1);
  time += 25;
  assert.equal(bridge.snapshot().oldestQueuedMs, 25);
  const response = bridge.run(JSON.stringify({ v: 2, op: "poll" }));
  assert.equal(JSON.parse(response).data.items.length, 2);
  assert.equal(bridge.snapshot().pollBytes, Buffer.byteLength(response));
  assert.equal(bridge.snapshot().maxQueueWaitMs, 25);
  time += 5;
  diagnostics.frame();
  call("poll");
  call("query", { method: "absent", args: {} });
  emit(null, "private-host-payload");
  const snapshot = diagnostics.snapshot(bridge);
  assert.equal(snapshot.frames.maxGapMs, 40);
  assert.equal(snapshot.frames.maxPolls, 1);
  assert.equal(snapshot.transport.polls, 2);
  assert.equal(snapshot.transport.emptyPolls, 1);
  assert.equal(snapshot.transport.rejected, 1);
  assert.equal(snapshot.transport.failedResults, 1);
  assert.equal(snapshot.transport.lastError, "OTHER");
  assert.doesNotMatch(JSON.stringify(snapshot), /private-host-payload|secret|token/);
  for (const value of [snapshot, snapshot.startupMs, snapshot.frames, snapshot.sdkObjects, snapshot.transport]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.throws(() => { snapshot.transport.polls = 0; }, TypeError);
  bridge.close();
  assert.equal(bridge.snapshot().queueBytes, 0);
  assert.equal(bridge.snapshot().subscriptions, 0);
  assert.equal(bridge.snapshot().closed, true);
  assert.equal(queued.transport.queueItems, 2, "previous snapshots stay unchanged");
});

test("diagnostics keep bounded aggregates when progress is dropped under backpressure", () => {
  const diagnostics = createDiagnostics(() => 0);
  let emit;
  const bridge = createTransport(new Map([
    ["progress", { op: "subscribe", coalesce: (data) => data.key, call(_, send) { emit = send; } }],
  ]), diagnostics);
  bridge.run(JSON.stringify({ v: 2, op: "subscribe", method: "progress", args: {}, id: 1 }));
  for (let key = 0; key < 1000; key++) emit({ key });
  assert.equal(bridge.snapshot().queueItems, 63);
  assert.equal(bridge.snapshot().dropped, 937);
  assert.equal(bridge.snapshot().peakQueueItems, 63);
  assert.equal(bridge.snapshot().subscriptions, 1);
  bridge.close();
});

test("queue peaks include results consumed reentrantly during native cleanup", () => {
  const diagnostics = createDiagnostics(() => 0);
  let finish;
  const bridge = createTransport(new Map([
    ["once", { op: "request", call(_, send) {
      finish = send;
      return () => bridge.run(JSON.stringify({ v: 2, op: "poll" }));
    } }],
  ]), diagnostics);
  bridge.run(JSON.stringify({ v: 2, op: "request", method: "once", args: {}, id: 1 }));
  finish({ done: true });
  const snapshot = bridge.snapshot();
  assert.equal(snapshot.queueItems, 0);
  assert.equal(snapshot.peakQueueItems, 1);
  assert.equal(snapshot.peakTerminalItems, 1);
  assert.ok(snapshot.peakQueueBytes > 0);
  assert.equal(snapshot.polls, 1);
  bridge.close();
});

test("exported diagnostics are opt-in, stay live and do not create an SDK bridge on their own", async (t) => {
  for (const platform of ["wechat", "douyin", "tiktok"]) {
    const ws = makeWorkspace(t);
    ws.export(platform, { diagnostics: true });
    const host = ws.host(platform, { extendApi(api) {
      api.createInnerAudioContext = () => ({ destroy() {} });
    } });
    const session = await host.require("game.js").default;
    const initial = session.diagnostics;
    assert.equal(session.messageDelivery, "polling");
    assert.equal(initial.messageDelivery, "polling");
    assert.equal(initial.transport, null);
    assert.equal(initial.sdkObjects.current, 0);
    assert.ok(initial.startupMs.main_return >= 0);
    assert.equal(initial.lifecycle.visible, true);
    host.hide();
    assert.equal(session.diagnostics.lifecycle.visible, false);
    assert.equal(session.diagnostics.lifecycle.version, initial.lifecycle.version + 1);
    assert.equal(initial.lifecycle.visible, true);
    host.show();
    const engine = host.gameGlobal.__sessionFixture;
    engine.luaRun('"defold-minigame:probe"');
    const call = (op, method, args = {}) => JSON.parse(engine.luaRun(JSON.stringify({ v: 2, op, method, args })));
    assert.equal(call("query", "runtime.info").ok, true);
    assert.equal(session.diagnostics.transport.polls, 0);
    assert.equal(call("command", "startup.first_playable").ok, true);
    assert.ok(session.diagnostics.startupMs.first_playable >= 0);
    assert.equal(call("command", "audio.create", { ref: 1, src: "assets/sample.mp3" }).ok, true);
    assert.equal(session.diagnostics.sdkObjects.current, 1);
    assert.equal(call("command", "audio.release", { ref: 1 }).ok, true);
    assert.equal(session.diagnostics.sdkObjects.current, 0);
    assert.equal(session.diagnostics.sdkObjects.peak, 1);
    const count = session.diagnostics.frames.count;
    host.frame();
    assert.ok(session.diagnostics.frames.count > count);
    assert.equal(initial.transport, null, "reading a new snapshot does not mutate old snapshots");
  }
  const ws = makeWorkspace(t);
  const host = await ws.run("wechat");
  const session = await host.require("game.js").default;
  assert.equal(Object.hasOwn(session, "diagnostics"), false);
});

test("hidden WeChat defers reads even without a Lua focus listener, preserving queued results and stops", async (t) => {
  const ws = makeWorkspace(t);
  ws.export("wechat", { diagnostics: true });
  let complete;
  const host = ws.host("wechat", { extendApi(api) {
    api.checkSession = ({ success }) => { complete = success; };
  } });
  const session = await host.require("game.js").default;
  host.info();
  const call = (op, fields = {}) => host.lua({ v: 2, op, ...fields });
  for (const id of [1, 2]) assert.ok(call("subscribe", { method: "lifecycle.changed", args: {}, id }).ok);
  assert.ok(call("request", { method: "wx.checkSession", args: {}, id: 3 }).ok);
  host.hide();
  complete({});
  const before = session.diagnostics.transport;
  assert.equal(before.queueItems, 3);
  for (let i = 0; i < 10; i++) assert.deepEqual(call("poll").data.items, []);
  const hidden = session.diagnostics.transport;
  assert.equal(hidden.polls, before.polls);
  assert.equal(hidden.emptyPolls, before.emptyPolls);
  assert.equal(hidden.deferredPolls, 10);
  assert.equal(hidden.queueBytes, before.queueBytes);
  assert.ok(call("stop", { id: 2 }).ok);
  host.show();
  const items = call("poll").data.items;
  assert.deepEqual(items.map(item => [item.id, item.data.visible]), [[1, false], [3, undefined], [1, true]]);
  assert.equal(session.diagnostics.transport.queueItems, 0);
  assert.equal(session.diagnostics.transport.polls, before.polls + 1);
  assert.ok(call("stop", { id: 1 }).ok);
});

test("checkSession counts only the winning failure stage and never retains native data", async (t) => {
  const ws = makeWorkspace(t);
  ws.export("wechat", { diagnostics: true });
  let attempt = 0;
  const host = ws.host("wechat", { extendApi(api) {
    api.checkSession = ({ fail }) => {
      attempt++;
      if (attempt === 1) fail({ errMsg: "private-host-error" });
      if (attempt === 2) throw new Error("private-host-error");
      return Promise.reject(new Error("private-host-error"));
    };
  } });
  const session = await host.require("game.js").default;
  host.info();
  for (let id = 1; id <= 3; id++) {
    assert.ok(host.lua({ v: 2, op: "request", method: "wx.checkSession", args: {}, id }).ok);
    await Promise.resolve();
  }
  const items = host.lua({ v: 2, op: "poll" }).data.items;
  assert.deepEqual(Array.from(items, item => item.error.code), Array(3).fill("HOST_ERROR"));
  assert.deepEqual({ ...session.diagnostics.checkSessionFailures }, { fail: 1, reject: 1, exception: 1, projection: 0 });
  assert.doesNotMatch(JSON.stringify([session.diagnostics, items]), /private-host-error/);
});

test("startup failure exposes a read-only diagnostic snapshot without the native exception payload", async (t) => {
  const ws = makeWorkspace(t);
  ws.export("wechat", { diagnostics: true });
  const host = ws.host("wechat", { extendApi(api) {
    api.loadSubpackage = () => { throw new Error("private-native-argument"); };
  } });
  await assert.rejects(host.require("game.js").default, (error) => {
    assert.ok(error.diagnostics.startupMs.startup_failed >= 0);
    assert.ok(Object.isFrozen(error.diagnostics));
    assert.doesNotMatch(JSON.stringify(error.diagnostics), /private-native-argument/);
    assert.equal(host.count("wasm.instantiate"), 0);
    return true;
  });
});
