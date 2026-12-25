import assert from "node:assert/strict";
import test from "node:test";

import { createDiagnostics } from "../runtime/js/diagnostics.js";
import { createTransport } from "../runtime/js/transport.js";
import { makeWorkspace } from "./helpers/workspace.mjs";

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
