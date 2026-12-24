import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createTransport } from "../runtime/session/transport.js";

const request = (id) => ({ op: "request", method: "once", args: {}, id });
const subscribe = (id) => ({ op: "subscribe", method: "stream", args: {}, id });
function setup() {
  const callbacks = [];
  let cleanups = 0;
  const methods = new Map();
  for (const [name, op] of [["once", "request"], ["stream", "subscribe"]]) {
    methods.set(name, { op, call(_, send) {
      callbacks.push(send);
      return () => { cleanups++; };
    } });
  }
  const bridge = createTransport(methods);
  const call = (message) => JSON.parse(bridge.run(JSON.stringify({ v: 2, ...message })));
  const poll = () => call({ op: "poll" }).data.items;
  return { callbacks, methods, bridge, call, poll, cleanups: () => cleanups };
}

test("transport validates protocol before dispatch and never evaluates arbitrary source", () => {
  const { call, callbacks, bridge } = setup();
  assert.equal(JSON.parse(bridge.run('"defold-minigame:probe"')).abi, 2);
  assert.throws(() => bridge.run("1+1"));
  for (const invalid of [{ id: 0 }, { id: -1 }, { id: 1.1 }, { args: [] }, { args: null },
    { method: "constructor" }, { client: 1 }, { v: 1 }, { op: "query" }, { args: { a: true } }]) {
    assert.equal(call({ ...request(1), ...invalid }).ok, false);
  }
  assert.equal(callbacks.length, 0);
  assert.equal(call(request(1)).ok, true);
  assert.equal(call(request(1)).ok, false);
  assert.equal(callbacks.length, 1);
});

test("stop removes queued events and invalidates late events, close releases the rest", () => {
  const { call, callbacks, cleanups, poll, bridge } = setup();
  call(subscribe(1));
  callbacks[0](false);
  call({ op: "stop", id: 1 });
  call({ op: "stop", id: 1 });
  callbacks[0](true);
  assert.deepEqual(poll(), []);
  call(request(2));
  bridge.close();
  callbacks[1]({});
  assert.equal(cleanups(), 2);
  assert.equal(call({ op: "poll" }).error.code, "UNAVAILABLE");
});

test("synchronous completion followed by throw settles once and failed subscriptions roll back", () => {
  const { methods, call, poll } = setup();
  for (const service of methods.values()) {
    service.call = (_, send) => { send(false); send(true); throw new Error("late"); };
  }
  assert.ok(call(request(1)).ok);
  assert.equal(call(subscribe(2)).ok, false);
  assert.deepEqual(poll(), [{ kind: "result", id: 1, ok: true, data: false }]);
  methods.get("once").call = () => { throw new Error("first"); };
  assert.ok(call(request(3)).ok);
  assert.equal(poll()[0].error.code, "HOST_ERROR");
});

test("non-consuming subscriber cannot evict accepted results, including UTF-8 boundaries", (t) => {
  const { call, callbacks, poll } = setup();
  for (let i = 1; i <= 32; i++) assert.ok(call(request(i)).ok);
  assert.equal(call(request(33)).error.code, "BUSY");
  assert.ok(call(subscribe(34)).ok);
  const before = process.memoryUsage().heapUsed;
  const start = performance.now();
  for (let i = 0; i < 10000; i++) callbacks[32]({ i, value: "界".repeat(300) });
  const elapsed = performance.now() - start;
  t.diagnostic(JSON.stringify({ elapsed, heapDelta: process.memoryUsage().heapUsed - before }));
  assert.equal(callbacks.length, 33);
  callbacks[0]("界".repeat(2000));
  for (let i = 1; i < 32; i++) callbacks[i]({ valid: false });
  const all = [];
  for (let i = 0; i < 64; i++) {
    const batch = poll();
    assert.ok(batch.length <= 16);
    assert.ok(Buffer.byteLength(JSON.stringify({ ok: true, data: { items: batch } })) <= 16384);
    if (!batch.length) break;
    all.push(...batch);
  }
  assert.equal(all.length, 64);
  assert.equal(all.filter((item) => item.kind === "result").length, 32);
  assert.equal(all.find((item) => item.id === 1).error.code, "TOO_LARGE");
  assert.equal(all.filter((item) => item.kind === "end").length, 1);
  assert.deepEqual(poll(), []);
});

test("wire limits count the envelope, UTF-8 bytes, nesting and active subscriptions", () => {
  const { call, callbacks, poll, bridge } = setup();
  const wire = JSON.stringify({ v: 2, ...request(1) }).padEnd(4096);
  assert.equal(JSON.parse(bridge.run(wire + " ")).error.code, "TOO_LARGE");
  assert.ok(JSON.parse(bridge.run(wire)).ok);
  const overhead = Buffer.byteLength(JSON.stringify({ kind: "result", id: 1, ok: true, data: "" }));
  const exact = "界" + "a".repeat(4096 - overhead - 3);
  callbacks[0](exact);
  assert.ok(call(request(2)).ok);
  callbacks[1](exact + "x");
  const batch = poll();
  assert.equal(batch[0].data, exact);
  assert.equal(batch[1].error.code, "TOO_LARGE");
  let nested = true;
  for (let i = 0; i < 8; i++) nested = { nested };
  for (let i = 3; i <= 10; i++) assert.ok(call(subscribe(i)).ok);
  assert.equal(call(subscribe(11)).error.code, "BUSY");
  callbacks[2](nested);
  callbacks[2]({ nested });
  const stream = poll();
  assert.deepEqual(stream[0].data, nested);
  assert.equal(stream[1].kind, "end");
  assert.equal(stream[1].error.code, "HOST_ERROR");
  assert.ok(call(subscribe(12)).ok);
});

test("an oversized completion keeps its reserved TOO_LARGE error under byte pressure", () => {
  const { call, callbacks, poll } = setup();
  assert.ok(call(request(1)).ok);
  assert.ok(call(subscribe(2)).ok);
  for (let i = 0; i < 16; i++) callbacks[1]("a".repeat(3900));
  callbacks[0]("界".repeat(1500));
  const items = Array.from({ length: 6 }, poll).flat();
  assert.equal(items.find((item) => item.id === 1).error.code, "TOO_LARGE");
});

test("sparse host arrays never inject null into a valid poll batch", () => {
  const { call, callbacks, poll } = setup();
  assert.ok(call(request(1)).ok);
  assert.ok(call(request(2)).ok);
  callbacks[0]({ list: Array(2) });
  callbacks[1]({ value: false });
  const [bad, good] = poll();
  assert.equal(bad.error.code, "HOST_ERROR");
  assert.equal(good.data.value, false);
});

test("an extension cannot return a malformed error or a non-JSON record", () => {
  const { call, callbacks, poll, methods } = setup();
  methods.get("once").check = () => ({ reason: "bad" });
  assert.equal(call(request(1)).error.code, "HOST_ERROR");
  delete methods.get("once").check;
  assert.ok(call(request(2)).ok);
  assert.ok(call(request(3)).ok);
  callbacks[0](null, { code: "bad" });
  callbacks[1]({ when: new Date(NaN) });
  assert.deepEqual(poll().map((item) => item.error.code), ["HOST_ERROR", "HOST_ERROR"]);
});

test("progress pressure preserves the subscription and reserved request terminal", () => {
  const { call, methods, callbacks, poll } = setup();
  methods.get("stream").coalesce = (event) => event.phase;
  assert.ok(call(subscribe(1)).ok);
  assert.ok(call(request(2)).ok);
  for (let phase = 0; phase < 80; phase++) callbacks[0]({ phase });
  callbacks[0]({ phase: 0, progress: 99 });
  callbacks[1]({ ready: true });
  const results = [];
  for (let i = 0; i < 5; i++) results.push(...poll());
  assert.equal(results.filter((item) => item.kind === "event").length, 62);
  assert.equal(results.at(-2).data.progress, 99);
  assert.equal(results.at(-1).data.ready, true);
  callbacks[0]({ phase: 79 });
  assert.equal(poll()[0].data.phase, 79);
});
