// Offline verification of a continuous foreground run. Accept one full log or
// overlapping snapshots from wechatide get_simulator_console ("grep NotifySoak").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
assert(files.length, "Pass console JSON files for one run");
const messages = new Set();
const runs = new Set();
for (const path of files) {
  const reply = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  assert.equal(reply.ok, true, path);
  for (const row of reply.result.split(/\r?\n/)) {
    if (!row.includes("[NotifySoak]")) continue;
    const message = JSON.parse(row)[1];
    assert(message.startsWith("[NotifySoak] "), row);
    messages.add(message);
    runs.add(message.split(" ")[1]);
  }
}
assert.equal(runs.size, 1, "Use a single uninterrupted launch");
const events = [...messages].map(line => {
  const [, , ms, ...parts] = line.split(" ");
  const fields = { ms: Number(ms) };
  for (const part of parts) {
    if (!part.includes("=")) continue;
    const [key, value] = part.split("=");
    fields[key] = /^\d+$/.test(value) ? Number(value) : value;
  }
  return { text: parts.join(" "), fields };
}).sort((a, b) => a.fields.ms - b.fields.ms);
function one(prefix) {
  const matches = events.filter(e => e.text.startsWith(prefix));
  assert.equal(matches.length, 1, prefix);
  return matches[0];
}
assert(!events.some(e => /FAIL|^host |^lua visibility /.test(e.text)), "Failure or lifecycle transition");
const start = one("start ");
const duration = Number(start.text.split(" ")[1]);
assert(Number.isSafeInteger(duration) && duration >= 0);
const mode = start.fields.mode || "native";
assert(["polling", "native"].includes(mode));
if (mode === "native") assert(start.fields.delta >= 262144 && start.fields.before === start.fields.after, "Allocator calibration");
for (const who of ["one_go", "one_gui"]) one("lua session " + who + " success");
const end = one("END ").fields;
const samples = events.filter(e => e.text.startsWith("lua sample ")).map(e => ({
  turn: Number(e.text.split(" ")[2]), ...e.fields,
}));
assert(samples.length >= 2 && samples[0].turn === 1, "Incomplete memory samples");
for (const record of [start.fields, ...samples, end]) {
  assert.equal(record.hides, 0);
  assert(record.wasmBytes > 0 && record.wasmBytes % 65536 === 0);
  if (mode === "native") assert(record.allocated > 0 && record.allocated <= record.wasmBytes);
}
const intervals = [];
for (const [index, sample] of samples.entries()) {
  assert.equal(sample.live, "0/3/0", "Only the three persistent subscriptions should remain");
  assert.equal(sample.gone, sample.turn * 4);
  assert.equal(sample.replay, Math.max(0, sample.turn - 2) * 4);
  const previous = index ? samples[index - 1] : start.fields;
  const elapsed = sample.ms - previous.ms;
  assert(elapsed > 0 && sample.frames > previous.frames && sample.turn > (previous.turn ?? 0));
  intervals.push({ fromMs: previous.ms, toMs: sample.ms, turns: sample.turn - (previous.turn ?? 0),
    fps: Number(((sample.frames - previous.frames) * 1000 / elapsed).toFixed(2)) });
}
const last = samples.at(-1);
assert(last.fgMs >= duration && end.fgMs >= duration && end.ms >= last.ms, "Foreground duration shortfall");
assert(end.frames >= last.frames && end.polls > 0);
assert.equal(end.turns, last.turn);
assert.equal(end.stale, end.turns * 8);
assert.equal(end.duplicate, end.turns * 12);
assert.equal(end.final, "0/0/0");
if (mode === "native") assert.equal(end.empty, 0);
else assert(end.empty >= 0 && end.empty < end.polls);
for (const key of ["dropped", "failed", "rejected"]) assert.equal(end[key], 0, key);
function range(key) {
  const values = samples.map(row => row[key]);
  if (!values.every(Number.isFinite)) return null;
  const median = list => {
    list.sort((a, b) => a - b);
    const mid = Math.floor(list.length / 2);
    return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
  };
  const window = Math.min(8, Math.floor(values.length / 2));
  return {
    min: Math.min(...values), max: Math.max(...values), first: values[0], last: values.at(-1),
    medianWindow: window, firstMedian: median(values.slice(0, window)), lastMedian: median(values.slice(-window)),
  };
}
const memory = Object.fromEntries(["wasmBytes", "allocated", "beforeKiB", "luaKiB", "jsUsed"]
  .map(key => [key, range(key)]));
console.log(JSON.stringify({
  run: [...runs][0], mode, duration, start: start.fields, end, count: samples.length, memory,
  childFinals: last.gone, replayedTickets: last.replay, syntheticDelivered: end.turns * 38,
  framesPerSecond: Number((1000 * last.frames / last.ms).toFixed(2)),
  intervals, samples,
}, null, 2));
