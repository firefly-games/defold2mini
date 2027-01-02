import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { exportBundle } from "../src/exporter/exporter.mjs";
import { APP_ID, makeWorkspace } from "./helpers/workspace.mjs";
import { runtimeRealm } from "./helpers/runtime_realm.mjs";

const { serve } = createRequire(import.meta.url)("../server/wechat/service.js");

test("subscription worker claims a job once and leaves uncertain deliveries locked", async () => {
  const { deliver } = createRequire(import.meta.url)("../server/wechat/notify.js");
  const job = { status: "pending", openId: "recipient", templateId: "approved", fields: {} };
  const jobs = {
    where: ({ status }) => ({ update({ data }) {
      const claimed = status === job.status;
      if (claimed) Object.assign(job, data);
      return { stats: { updated: Number(claimed) } };
    } }),
    doc: () => ({ get: () => ({ data: job }), update: ({ data }) => Object.assign(job, data) }),
  };
  let sent = 0;
  const cloud = { database: () => ({ collection: () => jobs }), openapi: { subscribeMessage: {
    send(args) {
      assert.equal(args.touser, job.openId);
      assert.equal(args.miniprogramState, "developer");
      if (++sent === 2) throw new Error("Timeout");
      return { errCode: 0 };
    },
  } } };
  assert.equal(await deliver(cloud, "job"), "sent");
  assert.equal(await deliver(cloud, "job"), "skipped");
  job.status = "pending";
  await assert.rejects(deliver(cloud, "another"), /Timeout/);
  assert.equal(await deliver(cloud, "another"), "skipped");
  assert.equal(sent, 2);
});

test("rank blocks captures, restores GL state after drawing and ignores late capture callbacks", (t) => {
  const { registerGameServices } = runtimeRealm(t, "wechat").require("js/wechat_game.js");
  const methods = new Map(), messages = [];
  let draw, capture, draws = 0, fail = false;
  const glState = { VIEWPORT: [1, 2, 3, 4], COLOR_WRITEMASK: [true, false, false, true],
    CURRENT_PROGRAM: "engine", ACTIVE_TEXTURE: 3, UNPACK_FLIP_Y_WEBGL: true, DRAW_FRAMEBUFFER_BINDING: "game" };
  const gl = new Proxy({
    drawingBufferWidth: 640, drawingBufferHeight: 960,
    getParameter: (key) => glState[key], getShaderParameter: () => true, getProgramParameter: () => true,
    createProgram: () => "board", isEnabled: () => false,
    activeTexture: (value) => { glState.ACTIVE_TEXTURE = value; },
    useProgram: (value) => { glState.CURRENT_PROGRAM = value; },
    viewport: (...args) => { glState.VIEWPORT = args; },
    colorMask: (...args) => { glState.COLOR_WRITEMASK = args; },
    pixelStorei: (name, value) => { glState[name] = value; },
    bindFramebuffer: (_, value) => { glState.DRAW_FRAMEBUFFER_BINDING = value; },
    drawArrays() { draws++; if (fail) throw new Error("Lost context"); },
  }, { get: (target, key) => target[key] || (key === key.toUpperCase() ? key : () => {}) });
  const before = structuredClone(glState);
  const adapter = {
    webgl2: () => gl, afterRender: (fn) => { draw = fn; },
    nativeCanvas: { width: 600, height: 1200, toTempFilePath(options) { capture = options; } },
  };
  const api = { getOpenDataContext: () => ({ canvas: {}, postMessage: (m) => messages.push(m.show) }),
    getGameRecorder: () => ({ on() {}, off() {}, start() {}, stop() {}, abort() {} }), operateGameRecorderVideo() {} };
  registerGameServices(methods, { api }, { ranking: true, screenshot: true, recorder: true }, adapter);
  const snapshot = methods.get("share.capture");
  const cancel = snapshot.call({}, () => assert.fail("cancelled"));
  assert.equal(methods.get("rank.show").check({}), "BUSY");
  draw();
  assert.equal(capture.height, 480);
  // Native encoding is still pending after the frame has returned.
  assert.equal(snapshot.check({}), "BUSY");
  assert.equal(methods.get("rank.show").check({}), "BUSY");
  cancel();
  assert.ok(!snapshot.check({}));
  capture.success({ tempFilePath: "ignore" });
  methods.get("rank.show").call({});
  assert.equal(snapshot.check({}), "BUSY");
  assert.equal(methods.get("record.start").check({}), "BUSY");
  draw();
  assert.deepEqual(glState, before);
  fail = true;
  draw();
  draw();
  assert.equal(draws, 2);
  assert.deepEqual(glState, before);
  assert.deepEqual(messages, [true, false]);
  methods.get("wechat.features").dispose();
  assert.equal(draw, null);
});

test("WeChat public profile rejects unknown fields, incomplete cloud config and unbounded inputs", (t) => {
  const ws = makeWorkspace(t);
  const outputDir = ws.outputDir("wechat");
  const build = (features, platform = "wechat") => exportBundle({
    platform, outputDir, bundleDir: ws.bundleDir, appId: APP_ID, features, brotliQuality: 4,
  });
  for (const f of [{ secret: "no" }, { cloud_env: "demo" }, { ranking: 1 }, { interval: 30 }, { title: "a".repeat(1025) }]) {
    assert.throws(() => build(f), /features/);
  }
  assert.throws(() => build({ ranking: true }, "douyin"), /WeChat/);
  build({ ranking: true });
  const domain = join(outputDir, "openDataContext/index.js");
  assert.ok(existsSync(domain));
  const game = () => JSON.parse(readFileSync(join(outputDir, "game.json"), "utf8"));
  assert.equal(game().openDataContext, "openDataContext");
  build({ ranking: false });
  assert.ok(!existsSync(domain));
  assert.equal(game().openDataContext, undefined);
});

test("open data context sorts locally and drops friend data after close", () => {
  let message, fetch;
  const drawn = [];
  const wx = {
    onMessage(fn) { message = fn; },
    getSharedCanvas() {
      return { width: 600, height: 780, getContext() {
        return { clearRect() { drawn.length = 0; }, fillRect() {}, fillText(value) { drawn.push(value); } };
      } };
    },
    getFriendCloudStorage(options) { fetch = options; },
  };
  runInNewContext(readFileSync(new URL("../runtime/wechat_rank.open.js", import.meta.url), "utf8"), { wx });
  const channel = "minigame.rank";
  const data = [1, 5, 4].map(value => ({ nickname: "name" + value, KVDataList: [{ key: "island_level", value }] }));
  message({ channel, show: true, key: "island_level", title: "test" });
  fetch.success({ data });
  assert.ok(drawn.includes("1    name5"));
  message({ channel, show: false });
  fetch.success({ data });
  assert.deepEqual(drawn, []);
});

test("server scopes maps to the caller and rejects stale saves, oversized maps and self-awarded orders", async () => {
  const maps = [], orders = [{ _id: "order", appId: "game", openId: "user", status: "fulfilled" }];
  const db = { collection(name) {
    const items = name === "minigame_saves" ? maps : orders;
    return {
      add({ data }) {
        if (items.some((v) => v._id === data._id)) throw new Error("Duplicate");
        items.push(data);
      },
      where(filter) {
        const selected = items.filter((row) => Object.keys(filter).every((key) => filter[key] === row[key]));
        return {
          limit() { return this; }, get() { return { data: selected }; },
          update({ data }) {
            for (const row of selected) Object.assign(row, data);
            return { stats: { updated: selected.length } };
          },
        };
      },
    };
  } };
  const run = (event, id = "user") => serve(db, "game", id, event);
  const save = { action: "cloud.save", version: 0, code: "DAO1.body" };
  assert.equal((await run(save)).version, 1);
  assert.ok((await run(save)).conflict);
  assert.equal((await run({ ...save, version: 1 })).version, 2);
  assert.ok((await run({ ...save, version: 1 })).conflict);
  assert.equal((await run({ ...save, code: "DAO1." + "a".repeat(98304) })).ok, false);
  assert.equal((await run({ action: "cloud.read", openId: "user" }, "other")).code, "");
  const verify = { action: "payment.verify", orderId: "order", openId: "user", fulfilled: true };
  assert.equal((await run(verify, "other")).fulfilled, false);
  assert.equal((await run(verify)).fulfilled, true);
});
