// Desktop-only ABI 2 queue cost. Run with node --expose-gc scripts/measure_transport.mjs.
import { performance } from "node:perf_hooks";
import { createTransport } from "../runtime/session/transport.js";

const poll = JSON.stringify({ v: 2, op: "poll" });
for (const mode of ["idle", "burst", "stalled"]) {
  let emit;
  const bridge = createTransport(new Map([
    ["test.stream", { op: "subscribe", call(_, send) {
      listenerCount++;
      emit = send;
      return () => { listenerCount--; };
    } }],
    ["test.once", { op: "request", call(_, send) { send({ valid: false }); } }],
  ]));
  let id = 0;
  let polls = 0;
  let peakPollBytes = 0;
  const delay = [];
  let listenerCount = 0;
  const times = [];
  const call = (op, method) => bridge.run(JSON.stringify({ v: 2, op, method, id: ++id, args: {} }));
  if (mode === "stalled") call("subscribe", "test.stream");
  if (global.gc) global.gc();
  const baseline = process.memoryUsage().heapUsed;
  let peak = baseline;
  for (let frame = 0; frame < 1000; frame++) {
    const start = performance.now();
    if (mode === "burst") {
      for (let i = 0; i < 16; i++) call("request", "test.once");
      const reply = bridge.run(poll);
      peakPollBytes = Math.max(peakPollBytes, Buffer.byteLength(reply));
      delay.push(performance.now() - start);
      if (JSON.parse(reply).data.items.length !== 16) throw new Error("Lost completion");
      polls++;
    } else if (mode === "stalled") {
      for (let i = 0; i < 10; i++) emit({ visible: false, version: frame * 10 + i });
    }
    times.push(performance.now() - start);
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  }
  if (global.gc) global.gc();
  const retained = process.memoryUsage().heapUsed - baseline;
  const remaining = [];
  if (mode === "stalled") {
    for (let i = 0; i < 4; i++) remaining.push(...JSON.parse(bridge.run(poll)).data.items);
    if (remaining.length !== 64 || remaining.at(-1).kind !== "end") throw new Error("Unexpected backlog");
  }
  times.sort((a, b) => a - b);
  bridge.close();
  if (listenerCount !== 0) throw new Error("Listener still attached");
  console.log(JSON.stringify({
    mode, polls, peakPollBytes, p95Ms: times[949], batchUntilReplyP95Ms: delay.sort((a, b) => a - b)[949],
    peakBytes: peak - baseline, retainedBytes: retained, queued: remaining.length,
    terminal: remaining.at(-1)?.error?.code, listenerCount,
  }));
}
