/**
 * The DevTools probe is test tooling, but a broken probe would make a real
 * run in the developer tool look like a broken export. These tests run a
 * probed export in the simulated WeChat host and check what it leaves behind.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { inflateSync } from "node:zlib";

import { collect, describeFrame, encodePng, inject, parseTouch, remove, verifyExample } from "../scripts/devtools_probe.mjs";
import { makeWorkspace } from "./helpers/workspace.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Width, height, and RGB rows of a PNG written by encodePng. */
function decodePng(png) {
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const length = png.readUInt32BE(33);
  assert.equal(png.toString("ascii", 37, 41), "IDAT");
  const raw = inflateSync(png.subarray(41, 41 + length));
  const rows = [];
  for (let row = 0; row < height; row += 1) {
    const start = row * (1 + width * 3);
    assert.equal(raw[start], 0, "filter type none");
    rows.push([...raw.subarray(start + 1, start + 1 + width * 3)]);
  }
  return { width, height, rows };
}

/**
 * Runs frames until the probe has finished its run. The probe keeps time by
 * the wall clock, and a busy machine takes longer to boot the engine: a fixed
 * number of frames would sometimes be over before the run is.
 */
async function runUntilFinished(host, userDataDir, label, limitMs = 15000) {
  const evidence = join(userDataDir, "dmg-probe");
  const finished = () => existsSync(evidence) && readdirSync(evidence).some((name) => {
    const summary = join(evidence, name, "summary.json");
    return name.startsWith(`${label}-`) && existsSync(summary) && /"finished":\s*true/.test(readFileSync(summary, "utf8"));
  });
  const deadline = Date.now() + limitMs;
  while (!finished()) {
    assert.ok(Date.now() < deadline, `the probe run "${label}" did not finish within ${limitMs} ms`);
    host.frame(1);
    await host.settle(1);
  }
}

test("a probed export boots, and leaves a console log, frames, touches, and a summary", async (t) => {
  const workspace = makeWorkspace(t);
  workspace.export("wechat");
  const project = workspace.outputDir("wechat");
  const config = inject({
    project, label: "sim", captures: [0, 30],
    touches: [parseTouch("start:0.5,0.25@5"), parseTouch("end:0.5,0.25@15")],
  });
  assert.equal(config.finishAt, 1530, "the run finishes a moment after its last step");
  // Long enough for a slow machine to draw some frames after the engine has started.
  inject({
    project, label: "sim", captures: [0, 30], touches: config.touches,
    storage: { "island.demo": "film" }, finishAt: 400,
  });
  assert.equal(readFileSync(join(project, "game.js"), "utf8").split('import "./dmg-probe";').length, 2, "injecting twice loads the probe once");

  const host = workspace.host("wechat");
  const key = "defold-minigame:kv:2:island.demo";
  host.storage.set("island.demo", "legacy");
  host.storage.set(key, "original");
  await host.start();
  assert.equal(JSON.parse(host.api.getStorageSync(key)).value, "film");
  assert.equal(host.storage.get(key), "original");
  await runUntilFinished(host, workspace.userDataDir, "sim");
  assert.equal(host.api.getStorageSync(key), "original");
  assert.equal(host.storage.get("island.demo"), "legacy");

  const result = collect({ storage: workspace.userDataDir, out: join(workspace.root, "evidence"), label: "sim" });
  // The loader's own lines, and the engine's, are in the mirrored console.
  assert.match(result.log, /"stage":"engine_subpackage_start"/);
  assert.match(result.log, /5\/5 the engine is running/);
  assert.match(result.log, /\[probe\] system \{"platform"/);

  const summary = result.summary;
  assert.equal(summary.finished, true);
  assert.equal(summary.errors, 0);
  assert.ok(summary.engineRunningAfterMs >= 0);
  // The summary is written when the run finishes; the engine keeps drawing after that.
  assert.ok(summary.frames >= 5 && summary.frames <= host.engine.frames, `counted ${summary.frames} of ${host.engine.frames} frames`);
  assert.ok(summary.frameTime.samples >= 4);

  // Both touches reached the adapter's handlers, and through them the engine.
  assert.deepEqual(summary.touches.map((step) => [step.type, step.handlers, step.x, step.y]),
    [["onTouchStart", 1, 195, 211], ["onTouchEnd", 1, 195, 211]]);
  assert.equal(JSON.parse(JSON.stringify(host.engine.touches)).length >= 2, true);

  // Frames: the simulated context is 6 by 4, blue, with a red bottom-left pixel.
  assert.equal(summary.captures.length, 2);
  assert.deepEqual(summary.captures.map((capture) => capture.file), ["frame-1.rgba", "frame-2.rgba"]);
  assert.deepEqual(summary.captures[0].drawingBuffer, [6, 4]);
  assert.equal(summary.captures[0].distinctColours, 2);
  assert.equal(result.frames.length, 2);
  const image = decodePng(readFileSync(result.frames[0].file));
  assert.equal(image.width, 6);
  assert.equal(image.height, 4);
  // WebGL's first row is the bottom one; the saved image starts at the top.
  assert.deepEqual(image.rows[3].slice(0, 6), [255, 0, 0, 0, 0, 255]);
  assert.deepEqual(image.rows[0].slice(0, 6), [0, 0, 255, 0, 0, 255]);
  assert.deepEqual({ colours: result.frames[0].colours, background: result.frames[0].background }, { colours: 2, background: "#0000ff" });

  assert.deepEqual(host.errors(), []);
});

test("probe storage failure is visible once and cannot pass as a clean run", async (t) => {
  const workspace = makeWorkspace(t);
  workspace.export("wechat");
  inject({ project: workspace.outputDir("wechat"), label: "quota", captures: [], finishAt: 60 });
  const host = workspace.host("wechat");
  const fs = host.api.getFileSystemManager();
  fs.appendFileSync = () => { throw new Error("private path with no space"); };
  await host.start();
  await runUntilFinished(host, workspace.userDataDir, "quota");
  const result = collect({ storage: workspace.userDataDir, out: join(workspace.root, "quota"), label: "quota" });
  assert.equal(result.summary.errors, 1);
  assert.deepEqual(result.summary.notes, ["Cannot write probe evidence. Check simulator storage."]);
  const logs = JSON.stringify(host.logs);
  assert.equal(logs.split("Cannot write probe evidence").length, 2);
  assert.doesNotMatch(logs, /private path/);
  assert.equal(host.engine.mainCalled, 1);
});

test("removing the probe leaves the project exactly as it was exported", (t) => {
  const workspace = makeWorkspace(t);
  workspace.export("wechat");
  const project = workspace.outputDir("wechat");
  const before = sha256(readFileSync(join(project, "game.js")));
  inject({ project });
  assert.notEqual(sha256(readFileSync(join(project, "game.js"))), before);
  assert.ok(existsSync(join(project, "dmg-probe.js")));

  remove({ project });
  assert.equal(sha256(readFileSync(join(project, "game.js"))), before);
  assert.ok(!existsSync(join(project, "dmg-probe.js")));
  // The exporter still recognises the folder and can export into it again.
  workspace.export("wechat");
  remove({ project }); // a second removal is harmless
});

test("the probe goes into WeChat and Douyin projects this tool exported, and nowhere else", (t) => {
  const workspace = makeWorkspace(t);
  assert.throws(() => inject({ project: workspace.root }), /not a project this tool exported/);
  // Writing files on TikTok can end the client, so the probe stays out of it.
  workspace.export("tiktok");
  assert.throws(() => inject({ project: workspace.outputDir("tiktok") }), /written for WeChat and Douyin DevTools/);
});

test("--capture-frames saves every frame of a range and ends the run after the last one", async (t) => {
  // For recordings: one picture per frame the engine draws, however long saving a picture takes.
  const workspace = makeWorkspace(t);
  workspace.export("wechat");
  const project = workspace.outputDir("wechat");
  const config = inject({ project, label: "film", captureFrames: [3, 8], captureSize: 64 });
  assert.deepEqual(config.captures, [], "no pictures by the clock unless they are asked for");
  assert.deepEqual(config.captureFrames, [3, 8]);
  assert.equal(config.finishAt, null, "the last frame ends the run, not the clock");

  const host = workspace.host("wechat");
  await host.start();
  await runUntilFinished(host, workspace.userDataDir, "film");
  const result = collect({ storage: workspace.userDataDir, out: join(workspace.root, "evidence"), label: "film" });
  assert.equal(result.summary.finished, true);
  assert.equal(result.summary.captures.length, 6);
  assert.deepEqual(result.summary.captures.map((capture) => capture.engineFrame), [3, 4, 5, 6, 7, 8]);
  for (const capture of result.summary.captures) assert.equal(capture.error, undefined);
  assert.equal(result.frames.length, 6);
  for (const frame of result.frames) assert.ok(existsSync(frame.file), frame.file);

  for (const wrong of [[0, 4], [5, 3], [1.5, 4], ["a", "b"], [2]]) {
    assert.throws(() => inject({ project, captureFrames: wrong }), /--capture-frames is a range of frames/, JSON.stringify(wrong));
  }
});

test("a probed Douyin export boots and reports through the tt API", async (t) => {
  const workspace = makeWorkspace(t);
  workspace.export("douyin");
  inject({ project: workspace.outputDir("douyin"), label: "dy", captures: [0], finishAt: 200 });
  const host = workspace.host("douyin");
  await host.start();
  await runUntilFinished(host, workspace.userDataDir, "dy");
  const result = collect({ storage: workspace.userDataDir, out: join(workspace.root, "evidence"), label: "dy" });
  assert.match(result.log, /5\/5 the engine is running/);
  assert.equal(result.summary.finished, true);
  assert.equal(result.summary.errors, 0);
  assert.equal(result.summary.captures.length, 1);
  assert.deepEqual(host.errors(), []);
});

test("touch steps are parsed strictly", () => {
  assert.deepEqual(parseTouch("start:0.5,0.25@2000"), { type: "onTouchStart", x: 0.5, y: 0.25, at: 2000 });
  assert.deepEqual(parseTouch("move:0,1@0"), { type: "onTouchMove", x: 0, y: 1, at: 0 });
  assert.equal(parseTouch("end:1,1@9").type, "onTouchEnd");
  for (const bad of ["tap:0.5,0.5@1", "start:2,0.5@1", "start:0.5,0.5", "start:0.5@1", ""]) {
    assert.throws(() => parseTouch(bad), /touch step|fractions of the window/, bad);
  }
});

test("frames are written as valid PNG files and described by how much was drawn", () => {
  const rgba = Buffer.from([
    10, 20, 30, 255, 10, 20, 30, 255,
    10, 20, 30, 255, 200, 100, 50, 255,
  ]);
  const image = decodePng(encodePng(2, 2, rgba));
  assert.deepEqual(image, { width: 2, height: 2, rows: [[10, 20, 30, 10, 20, 30], [10, 20, 30, 200, 100, 50]] });
  assert.deepEqual(describeFrame(2, 2, rgba), { colours: 2, background: "#0a141e", drawnShare: 0.25 });
  assert.deepEqual(describeFrame(1, 1, Buffer.from([0, 0, 0, 255])), { colours: 1, background: "#000000", drawnShare: 0 });
});

test("collecting says clearly when there is nothing to collect", (t) => {
  const workspace = makeWorkspace(t);
  assert.throws(() => collect({ storage: workspace.userDataDir, out: join(workspace.root, "evidence") }), /has the probed project run/);
});

test("probe never takes over a user script or a hand-edited injection", (t) => {
  const ws = makeWorkspace(t);
  const { outputDir: project } = ws.export("wechat");
  const file = join(project, "dmg-probe.js");
  writeFileSync(file, "my script");
  assert.throws(() => inject({ project }), /probe/);
  assert.throws(() => remove({ project }), /probe/);
  assert.equal(readFileSync(file, "utf8"), "my script");
});

test("collect requires an exact label and never mixes evidence from different launches", (t) => {
  const { root: storage } = makeWorkspace(t);
  const out = join(storage, "proof");
  const run = (name) => {
    const dir = join(storage, "dmg-probe", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "summary.json"), JSON.stringify({ finished: true }));
  };
  run("sample-other-3");
  assert.throws(() => collect({ storage, out, label: "sample" }), /no run/);
  run("sample-1");
  collect({ storage, out, label: "sample" });
  run("sample-2");
  assert.throws(() => collect({ storage, out, label: "sample" }), /empty/);
});

test("edited probe remains intact on reinjection or removal", (t) => {
  const ws = makeWorkspace(t);
  const { outputDir: project } = ws.export("wechat");
  inject({ project });
  const file = join(project, "dmg-probe.js");
  const changed = readFileSync(file, "utf8") + "// user edit";
  writeFileSync(file, changed);
  assert.throws(() => inject({ project }), /edited probe/);
  assert.throws(() => remove({ project }), /edited probe/);
  assert.equal(readFileSync(file, "utf8"), changed);
});

test("example collection rejects timer-only completion, incomplete ZIP and failed tests", () => {
  const result = { summary: { finished: true, errors: 0, captures: [{ file: "frame-1.rgba" }] }, frames: [{ colours: 120 }],
    log: ['"stage":"main_return"', '"stage":"engine_running"'].join("\n") };
  assert.throws(() => verifyExample(result), /ZIP/);
  const staged = '"stage":"content_archive_staged"';
  const released = '"stage":"content_archive_released"';
  assert.throws(() => verifyExample({ ...result, log: result.log + staged + released }), /automatic/);
  const reads = ["getAppBaseInfo", "getBatteryInfoSync", "getDeviceInfo", "getSystemSetting", "getWindowInfo",
    "getBatteryInfo", "getNetworkType"];
  const checks = [
    "runtime.capabilities 209 services", "runtime.info main / 150 services", "delivery OK / CHECKED + OK / CHECKED",
    "subscribe stop accepted", "unknown UNSUPPORTED", "log sent", "first_playable idempotent",
    "save SAVE 1", "kv typed values + remove", "health fs missing/ok", "package.list extras, next",
    "package.status not loaded", "package.prefetch completed", "package.load active", "subpackage_read declared text verified",
    "load_content LEVEL 2 / ZIP OK", "unload_content RELEASE OK", "lifecycle.current version 3", "window 780 x 1688",
    "audio gain 0 + destroy completed", "club.page created and released", ...reads.map((name) => "wx." + name + " response checked"),
  ];
  result.log += "[apitest] start tests=28 platform=wechat\n";
  for (const line of checks) {
    if (line.startsWith("load_content ")) result.log += staged + "\n";
    if (line.startsWith("unload_content ")) result.log += released + "\n";
    result.log += "[apitest] pass " + line + "\n";
  }
  result.log += "[apitest] done pass=28 fail=0 skip=0 info=0 total=235";
  assert.equal(verifyExample(result).sessionChecked, true);
  // A smaller queue can report matching totals and still miss a required scenario.
  for (const line of checks) {
    const log = result.log.replace("[apitest] pass " + line + "\n", "").replaceAll("=28 ", "=27 ");
    assert.throws(() => verifyExample({ ...result, log }), /evidence/, line);
  }
  assert.throws(() => verifyExample({ ...result, summary: { ...result.summary,
    captures: [{ file: "frame-1.rgba" }, { error: "capture failed" }] } }), /capture/);
  assert.throws(() => verifyExample({ ...result, log: result.log.replace("total=235", "total=2") }), /automatic/);
  assert.throws(() => verifyExample({ ...result, log: result.log.replace(released, "") + released }), /out of order/);
  assert.equal(verifyExample({ ...result, log: result.log.replace("CHECKED", "HOST_ERROR") }).sessionChecked, false);
  for (const detail of ["destroy completed", "LEVEL 2 / ZIP OK", "RELEASE OK", "missing/ok", "CHECKED", "response checked"]) {
    assert.throws(() => verifyExample({ ...result, log: result.log.replace(detail, "unknown") }), /evidence/);
  }
  assert.throws(() => verifyExample({ ...result, log: result.log.replaceAll("=28 ", "=29 ") }), /automatic/);
  assert.throws(() => verifyExample({ ...result, log: result.log + "\n[apitest] pass extra ok" }), /automatic/);
  assert.throws(() => verifyExample({ ...result, log: result.log.replace("fail=0", "fail=1") }));
  assert.throws(() => verifyExample({ ...result, log: result.log + result.log }));
});
