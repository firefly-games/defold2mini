import assert from "node:assert/strict";
import test from "node:test";
import { readFakeGlue } from "./helpers/bundle_fixture.mjs";
import { makeWorkspace } from "./helpers/workspace.mjs";
import { attachPump } from "../runtime/js/notify.js";
import { inspectBundle } from "../src/exporter/exporter.mjs";
import { moduleWithCode, section, vec, name } from "./helpers/wasm_builder.mjs";

test("native capability requires the glue mapping, hooks and a defined i32 -> i32 function", (t) => {
  const mapping = 'Module["_NotifyPumpReady"]=wasmExports["run"];';
  const hooks = 'Module.mgBindPump; Module["mgUnbindPump"]; Module.mgPumpReady;';
  const make = (script, wasm) => makeWorkspace(t, { glue: readFakeGlue() + "\n" + script, wasm });
  const ok = make(hooks + mapping);
  assert.equal(inspectBundle(ok.bundleDir).notifyAvailable, true);
  assert.throws(() => ok.export("wechat", { messageDelivery: "polling" }), /without minigame_notify/);
  const result = ok.export("wechat", { requireNotify: true });
  assert.equal(result.report.notifyAvailable, true);
  assert.equal(result.report.engineInSupportMatrix, false);
  assert.match(result.warnings[0], /Native Extension.*custom engine.*unverified/);
  assert.doesNotMatch(result.warnings[0], /is not in the support matrix/);
  const wrongType = moduleWithCode([], { extraSections: [section(7, vec([[...name("run"), 0, 0]]))] });
  for (const ws of [make(mapping), make(hooks + "// " + mapping), make(hooks + mapping.replace("run", "missing")),
    make(hooks + mapping, wrongType)]) {
    assert.equal(inspectBundle(ws.bundleDir).notifyAvailable, false);
  }
});

test("early queue survives rejection and lost dispatch, with no retry after drain or close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let queued = true;
  let attempts = 0;
  const engine = { _NotifyPumpReady: () => ++attempts > 2 ? 1 : 0 };
  const lifecycle = { visible: true };
  const pump = attachPump(engine, lifecycle, () => queued);
  pump.changed(false);
  engine.mgBindPump(4);
  await Promise.resolve();
  assert.equal(attempts, 1);
  for (const ms of [10, 20, 3000, 3000]) t.mock.timers.tick(ms);
  assert.equal(attempts, 5);
  queued = false;
  pump.changed(true);
  t.mock.timers.tick(3000);
  assert.equal(attempts, 5);
  queued = true;
  pump.changed(false);
  pump.close();
  await Promise.resolve();
  assert.equal(attempts, 5);
  assert.equal(pump.isBound(), false);
});

// Keep the exported JS services, transport and lifecycle. Substitute only the native message post.
async function session(t) {
  const glue = readFakeGlue().replace("wasmExports = instance.exports;",
    'wasmExports = instance.exports; Module["_NotifyPumpReady"]=wasmExports["run"];') + `
    __fake.wakes = [];
    __fake.installNotify = function () { Module._NotifyPumpReady = function (epoch) { __fake.wakes.push(epoch); return 1; }; };
    __fake.bind = Module.mgBindPump;
    __fake.unbind = Module.mgUnbindPump;
    __fake.ready = Module.mgPumpReady;
  `;
  const host = await makeWorkspace(t, { glue }).run("wechat", { exportOptions: { diagnostics: true, messageDelivery: "native" } });
  const running = await host.require("game.js").default;
  assert.equal(running.diagnostics.notifyBound, false);
  const engine = host.engine;
  assert.equal(running.messageDelivery, "unbound");
  engine.installNotify();
  engine.bind(1);
  assert.equal(running.messageDelivery, "native");
  assert.equal(running.diagnostics.notifyBound, true);
  t.after(() => engine.unbind(1));
  host.info();
  assert.ok(host.lua({ v: 2, op: "subscribe", method: "lifecycle.changed", args: {}, id: 1 }).ok);
  const poll = () => host.lua({ v: 2, op: "poll" }).data.items.map(item => item.data);
  return { host, engine, poll };
}

test("WeChat hides cancel accepted wakes and resume a partial ABI batch in order", async (t) => {
  const { host, engine, poll } = await session(t);
  host.hide();
  await Promise.resolve();
  assert.equal(engine.ready(), false);
  assert.equal(engine.wakes.length, 0);
  host.show();
  await Promise.resolve();
  assert.equal(engine.wakes.length, 1);
  for (let i = 0; i < 10; i++) {
    host.hide();
    host.show();
  }
  await Promise.resolve();
  assert.equal(engine.wakes.length, 2);
  const events = poll();
  assert.equal(events.length, 16);
  host.hide();
  await Promise.resolve();
  assert.equal(engine.ready(), false);
  host.show();
  await Promise.resolve();
  assert.equal(engine.wakes.length, 3);
  events.push(...poll());
  assert.equal(events.length, 24);
  events.forEach((event, index) => {
    assert.equal(event.version, index + 1);
    assert.equal(event.visible, index % 2 === 1);
  });
  assert.equal(engine.ready(), false);
});

test("WeChat rebind cancels old microtasks and stopping a subscription cancels a queued wake", async (t) => {
  const { host, engine, poll } = await session(t);
  host.hide();
  host.show();
  engine.unbind(1);
  engine.bind(2);
  t.after(() => engine.unbind(2));
  engine.unbind(1);
  await Promise.resolve();
  assert.deepEqual([...engine.wakes], [2]);
  assert.equal(poll().length, 2);
  host.hide();
  host.show();
  assert.ok(host.lua({ v: 2, op: "stop", id: 1 }).ok);
  await Promise.resolve();
  assert.equal(engine.ready(), false);
  assert.deepEqual([...engine.wakes], [2]);
});
