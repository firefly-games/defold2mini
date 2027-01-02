import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { exportBundle } from "../src/exporter/exporter.mjs";
import { loadSupportMatrix } from "../src/core/meta.mjs";
import { APP_ID, PLATFORMS, makeWorkspace } from "./helpers/workspace.mjs";
import { readLuaApi } from "../scripts/lib/lua_api.mjs";

function project(t, platform, persistence = "storage", custom = false, features) {
  const ws = makeWorkspace(t);
  const outputDir = ws.outputDir(platform);
  exportBundle({
    platform, outputDir, bundleDir: ws.bundleDir, appId: APP_ID, persistence, brotliQuality: 4, features,
  });
  if (custom) {
    // Install the reviewed legacy-key migration policy in the isolated package.
    const file = join(outputDir, "js/project.js");
    writeFileSync(file, readFileSync(file, "utf8")
      .replace("Object.freeze({})", 'Object.freeze({ score: "old_score", bad: "defold-minigame:idb:x:index" })'));
  }
  return async (extendApi, storage) => {
    const host = ws.host(platform, { extendApi, storage });
    await host.require("game.js").default;
    const engine = host.gameGlobal.__sessionFixture;
    const run = (message) => JSON.parse(engine.luaRun(JSON.stringify(message)));
    assert.equal(run("defold-minigame:probe").abi, 2);
    let id = 0;
    const operation = (op) => (method, args = {}) => run({
      v: 2, op, method, args, id: op === "request" || op === "subscribe" ? ++id : undefined,
    });
    return {
      engine, host, query: operation("query"), command: operation("command"),
      request: operation("request"), subscribe: operation("subscribe"),
      stop: (value) => run({ v: 2, op: "stop", id: value }), poll: () => run({ v: 2, op: "poll" }).data.items,
    };
  };
}

for (const platform of PLATFORMS) {
  for (const backend of platform === "tiktok" ? ["storage"] : ["storage", "fs"]) {
    test(`services: ${platform} ${backend} isolates KV, migrates once and restores engine saves`, async (t) => {
      const boot = project(t, platform, backend, true);
      const first = await boot();
      const { storage } = first.host;
      assert.equal(first.query("runtime.info").data.storage.backend, backend);
      storage.set("old_score", "42");
      assert.equal(first.command("storage.migrate", { key: "bad" }).error.code, "FORBIDDEN");
      assert.ok(first.command("storage.migrate", { key: "score" }).ok);
      assert.equal(first.query("storage.get", { key: "score" }).data.value, "42");
      for (const value of ["", 0, false]) {
        assert.ok(first.command("storage.set", { key: "flag", value }).ok);
        assert.deepEqual(first.query("storage.get", { key: "flag" }).data, { found: true, value });
      }
      first.engine.save("save.txt", "preserved");
      await first.host.settle(12);
      const second = await boot(undefined, storage);
      assert.equal(second.engine.loadedSave, "preserved");
      assert.equal(second.query("storage.get", { key: "flag" }).data.value, false);
      assert.ok(second.command("storage.remove", { key: "score" }).ok);
      assert.ok(second.command("storage.migrate", { key: "score" }).ok);
      assert.equal(second.query("storage.get", { key: "score" }).data.found, false);
      assert.equal(storage.get("old_score"), "42");
      assert.equal(second.command("storage.remove", { key: "defold-minigame:idb:x:index" }).ok, false);
      for (const name of ["storage.clear", "ext.clearStorageSync", "ext.readFileSync"]) {
        assert.equal(second.command(name).error.code, "UNSUPPORTED");
      }
      assert.equal(second.query("ext.level").error.code, "UNSUPPORTED");
      assert.equal((await boot(undefined, storage)).engine.loadedSave, "preserved");
    });
  }

  test(`services: ${platform} explicit login, synchronous share, resume without frames`, async (t) => {
    let bound = 0;
    let provide;
    const options = [];
    const client = await project(t, platform)((api) => {
      api.login = (args) => {
        options.push(args.force);
        args.success(options.length === 1 ? { anonymousCode: "not-login" } : { code: "valid" });
      };
      api[platform === "tiktok" ? "onCopyUrl" : "onShareAppMessage"] = (fn) => { provide = fn; bound++; };
    });
    assert.equal(bound, 0);
    if (platform === "wechat") {
      assert.equal(client.request("account.login", { mode: "silent" }).error.code, "UNSUPPORTED");
      assert.equal(client.request("wx.login", { mode: "silent" }).error.code, "INVALID_ARGUMENT");
      assert.ok(client.request("wx.login").ok);
      assert.equal(client.poll()[0].error.code, "HOST_ERROR");
      assert.ok(client.request("wx.login").ok);
      assert.deepEqual(client.poll()[0].data, { code: "valid" });
      assert.deepEqual(options, [undefined, undefined]);
    } else {
      assert.equal(client.request("account.login").ok, false);
      assert.ok(client.request("account.login", { mode: "silent" }).ok);
      assert.deepEqual(client.poll()[0].data, { loggedIn: false });
      assert.equal(options[0], platform === "douyin" ? false : undefined);
      assert.equal(client.request("account.login", { mode: "interactive" }).ok, platform === "douyin");
      if (platform === "douyin") {
        assert.equal(options[1], true);
        assert.equal(client.poll()[0].data.code, "valid");
      } else assert.equal(options.length, 1);
    }
    for (const query of ["one", "two"]) assert.ok(client.command("share.configure", { query }).ok);
    assert.equal(bound, 1);
    client.host.hide();
    assert.equal(provide().query, "two");
    client.host.show();
    assert.equal(client.query("lifecycle.current").data.latest.scene, 1001);
    assert.ok(client.command("share.direct", { query: "direct" }).ok);
    assert.equal(client.host.count("shareAppMessage"), 1);
  });
}

test("WeChat feature gates keep recording, update and profile actions explicit", async (t) => {
  const events = {};
  let applied = 0, shared = 0, destroyed = 0;
  const config = { recorder: true, updates: true, profile_button: true };
  const { query, request, command, poll, stop } = await project(t, "wechat", "storage", false, config)((api) => {
    api.getUpdateManager = () => ({
      onCheckForUpdate(fn) { events.check = fn; }, onUpdateReady(fn) { events.ready = fn; },
      onUpdateFailed(fn) { events.failed = fn; }, applyUpdate() { applied++; },
    });
    api.getGameRecorder = () => ({
      on(name, fn) { events[name] = fn; }, off(name) { delete events[name]; },
      start() {}, stop() { events.stop(); return Promise.resolve(); }, abort() {},
    });
    api.operateGameRecorderVideo = ({ success }) => { shared++; success({}); };
    api.createUserInfoButton = (options) => {
      assert.equal(options.withCredentials, false);
      return { onTap(fn) { events.tap = fn; }, offTap(fn) { assert.equal(fn, events.tap); },
        destroy() { destroyed++; }, show() {} };
    };
    api.showModal = ({ success }) => success({ confirm: true, cancel: false });
  });
  assert.deepEqual(query("wechat.features").data, config);
  assert.equal(command("updates.apply").ok, false);
  events.ready();
  events.check({ hasUpdate: false });
  assert.equal(query("updates.state").data.state, "ready");
  assert.equal(applied, 0);
  assert.ok(command("updates.apply").ok);
  assert.equal(applied, 1);
  assert.equal(request("record.share", { title: "video" }).ok, false);
  assert.ok(request("record.start").ok);
  assert.equal(request("record.start").ok, false);
  assert.deepEqual(poll(), []);
  events.start();
  assert.equal(poll()[0].data.state, "recording");
  assert.ok(request("record.stop").ok);
  await Promise.resolve();
  assert.deepEqual(poll().map((item) => item.data.state), ["ready"]);
  assert.equal(shared, 0);
  assert.ok(request("record.share", { title: "video" }).ok);
  assert.equal(shared, 1);
  assert.ok(poll()[0].ok);
  assert.ok(request("profile.button", { top: 20, left: 10 }).ok);
  events.tap({ userInfo: { nickName: "island", avatarUrl: "unused" }, encryptedData: "unused" });
  assert.deepEqual(poll()[0].data, { accepted: true, nickname: "island" });
  assert.ok(request("profile.button", { top: 20, left: 10 }).ok);
  stop(7); // rejected requests also consume a client-side id
  assert.equal(destroyed, 2);
  assert.ok(request("wx.showModal", { title: "Update" }).ok);
  assert.equal(poll()[0].data.confirm, true);
});

test("WeChat cloud bounds staging, isolates stale versions and never trusts client fulfillment", async (t) => {
  let initialized = 0;
  const code = "DAO1." + "A".repeat(8000);
  const config = { cloud_env: "test", cloud_function: "island" };
  const { query, command, request, poll } = await project(t, "wechat", "storage", false, config)((api) => {
    api.cloud = {
      init(options) { initialized++; assert.equal(options.env, "test"); },
      callFunction({ name, data, success }) {
        assert.equal(name, "island");
        if (data.action === "cloud.save") assert.equal(data.code, code);
        success({ result: { ok: true, version: 3, code, conflict: true, fulfilled: false } });
      },
    };
  });
  assert.equal(initialized, 0);
  assert.ok(request("cloud.read").ok);
  const r = poll()[0].data;
  assert.equal(r.size, code.length);
  assert.equal(query("cloud.chunk", { generation: r.generation, offset: 0 }).data.text.length, 3000);
  const { generation } = query("cloud.begin").data;
  assert.equal(command("cloud.append", { generation, offset: 0, text: "非 ASCII" }).ok, false);
  assert.equal(command("cloud.append", { generation, offset: 0, text: "a".repeat(3001) }).ok, false);
  assert.equal(query("cloud.chunk", { generation: r.generation, offset: 0 }).ok, false);
  assert.equal(command("cloud.append", { generation, offset: 1, text: "X" }).ok, false);
  for (let offset = 0; offset < code.length; offset += 3000) {
    assert.ok(command("cloud.append", { generation, offset, text: code.slice(offset, offset + 3000) }).ok);
  }
  assert.ok(request("cloud.save", { version: 2, generation }).ok);
  assert.deepEqual(poll()[0].data, { conflict: true, version: 3 });
  assert.equal(request("payment.verify", { orderId: "a", fulfilled: true }).ok, false);
  assert.ok(request("payment.verify", { orderId: "a" }).ok);
  assert.deepEqual(poll()[0].data, { fulfilled: false });
  assert.equal(initialized, 1);
});

test("WeChat timeline snapshots stay separate from the friend menu and direct shares", async (t) => {
  let friend, timeline, direct, bindings = 0;
  const { command } = await project(t, "wechat")((api) => {
    api.onShareAppMessage = fn => { friend = fn; };
    api.onShareTimeline = fn => { bindings++; timeline = fn; };
    api.shareAppMessage = data => { direct = data; };
  });
  assert.ok(command("share.configure", { title: "friend" }).ok);
  assert.ok(command("share.timeline", { title: "draft" }).ok);
  assert.ok(command("share.timeline", { title: "timeline", imagePreviewUrl: "pic.png" }).ok);
  assert.equal(command("share.timeline", { arbitrary: true }).error.code, "INVALID_ARGUMENT");
  assert.equal(command("share.direct", { imagePreviewUrl: "pic.png" }).error.code, "INVALID_ARGUMENT");
  assert.ok(command("share.direct", { query: "from=button" }).ok);
  assert.equal(bindings, 1);
  timeline().title = "mutated";
  assert.equal(timeline().title, "timeline");
  assert.equal(timeline().imagePreviewUrl, "pic.png");
  assert.equal(friend().title, "friend");
  assert.equal(direct.title, "friend");
  assert.equal(direct.imagePreviewUrl, undefined);
});

test("recommendation page filters named events and releases exactly its own listeners", async (t) => {
  const listeners = new Map();
  const client = await project(t, "wechat")(api => {
    api.createPageManager = () => ({
      on(event, fn) { listeners.set(event, fn); },
      off(event, fn) { assert.equal(listeners.get(event), fn); listeners.delete(event); },
      destroy() { assert.equal(listeners.size, 0); },
    });
  });
  const { command, subscribe, poll } = client;
  assert.ok(command("club.page.create", { ref: 1 }).ok);
  const watch = event => subscribe("club.page.on_event", { ref: 1, event });
  assert.equal(watch("other").error.code, "INVALID_ARGUMENT");
  for (const event of ["ready", "show", "destroy", "error"]) assert.ok(watch(event).ok);
  const late = listeners.get("destroy");
  late({ isRecommended: false, unrelated: "ignore" });
  listeners.get("error")({ errCode: -7, errMsg: "ignore" });
  assert.deepEqual(poll().map(item => item.data), [{ isRecommended: false }, { errCode: -7 }]);
  assert.ok(command("club.page.release", { ref: 1 }).ok);
  assert.equal(listeners.size, 0);
  late({ isRecommended: true });
  assert.ok(poll().every(item => item.kind === "end"));
});

test("services: a stopped singleton stays locked through late close and never rewards on show", async (t) => {
  const closes = [];
  let shows = 0;
  const client = await project(t, "douyin")((api) => {
    const ad = {
      onClose(fn) { closes.push(fn); },
      offClose(fn) { assert.equal(fn, closes.at(-1)); },
      show() { shows++; return Promise.resolve(); },
    };
    api.createRewardedVideoAd = () => ad;
  });
  const show = () => client.request("ads.rewarded.show", { adUnitId: "unit" });
  assert.ok(show().ok);
  await client.host.settle();
  assert.deepEqual(client.poll(), []);
  assert.equal(show().error.code, "BUSY");
  client.stop(1);
  assert.equal(show().error.code, "BUSY");
  closes[0]({ isEnded: true });
  closes[0]({ isEnded: true });
  assert.deepEqual(client.poll(), []);
  await client.host.settle();
  assert.ok(show().ok);
  closes[0]({ isEnded: true });
  closes[1]();
  assert.deepEqual(client.poll().map((item) => item.data.completed), [false]);
  await client.host.settle();
  assert.ok(show().ok);
  closes[2]({ isEnded: true });
  closes[2]({ isEnded: true });
  assert.deepEqual(client.poll().map((item) => item.data.completed), [true]);
  assert.equal(shows, 3);
  assert.equal(closes.length, 3);
});

test("a singleton without offClose refuses ambiguous subsequent shows", async (t) => {
  let close;
  const client = await project(t, "douyin")((api) => {
    api.createRewardedVideoAd = () => ({ onClose(fn) { close = fn; }, show() {} });
  });
  const show = () => client.request("ads.rewarded.show", { adUnitId: "single" });
  assert.ok(show().ok);
  close({ isEnded: false });
  client.poll();
  await client.host.settle();
  const next = show();
  close({ isEnded: true });
  assert.equal(next.error.code, "UNSUPPORTED");
  assert.deepEqual(client.poll(), []);
});

test("an unremovable rewarded error listener cannot fail the next show", async (t) => {
  const errors = [];
  const closes = [];
  const client = await project(t, "wechat")((api) => {
    api.createRewardedVideoAd = () => ({
      onClose(fn) { closes.push(fn); }, offClose() {}, onError(fn) { errors.push(fn); },
      show() {}, destroy() {},
    });
  });
  const show = () => client.request("ads.rewarded.show", { adUnitId: "a" });
  assert.ok(show().ok);
  closes[0]({ isEnded: false });
  client.poll();
  assert.ok(show().ok);
  errors[0]();
  closes[1]({ isEnded: true });
  assert.deepEqual(client.poll().map(item => item.data?.completed), [true]);
  assert.equal(errors.length, 2);
});

test("without offClose, replacement waits for destroy and rejects stale close", async (t) => {
  const closes = [];
  let release;
  const client = await project(t, "wechat")((api) => {
    api.createRewardedVideoAd = () => ({
      onClose(fn) { closes.push(fn); }, show() {},
      destroy() { return new Promise(resolve => { release = resolve; }); },
    });
  });
  const show = () => client.request("ads.rewarded.show", { adUnitId: "same" });
  assert.ok(show().ok);
  closes[0]({ isEnded: false });
  client.poll();
  await client.host.settle();
  assert.ok(show().ok);
  assert.equal(show().error.code, "BUSY");
  assert.equal(closes.length, 1);
  release();
  await client.host.settle();
  closes[0]({ isEnded: true });
  assert.deepEqual(client.poll(), []);
  closes[1]({ isEnded: false });
  assert.equal(client.poll()[0].data.completed, false);
});

test("a recycled ad with a non-removable close handler cannot be reused", async (t) => {
  let close;
  const ad = { onClose(fn) { close = fn; }, show() {}, destroy() {} };
  const client = await project(t, "wechat")((api) => { api.createRewardedVideoAd = () => ad; });
  const show = () => client.request("ads.rewarded.show", { adUnitId: "a" });
  assert.ok(show().ok);
  close({ isEnded: false });
  client.poll();
  await client.host.settle();
  assert.ok(show().ok);
  close({ isEnded: true });
  assert.equal(client.poll()[0].error.code, "UNSUPPORTED");
});

test("rewarded destroy rejection blocks replacement, stopped requests never start a late show", async (t) => {
  let close, reject, resolve, shows = 0, attempts = 0;
  const client = await project(t, "wechat")((api) => {
    api.createRewardedVideoAd = () => ({
      onClose(fn) { close = fn; }, offClose() {}, show() { shows++; },
      destroy() {
        attempts++;
        return new Promise((ok, fail) => { resolve = ok; reject = fail; });
      },
    });
  });
  const show = adUnitId => client.request("ads.rewarded.show", { adUnitId });
  assert.ok(show("a").ok);
  close({ isEnded: true });
  client.poll();
  await client.host.settle();
  assert.ok(show("b").ok);
  reject(new Error("failed"));
  await client.host.settle();
  assert.equal(client.poll()[0].error.code, "HOST_ERROR");
  assert.equal(shows, 1);
  assert.ok(show("b").ok);
  client.stop(3);
  resolve();
  await client.host.settle();
  assert.equal(shows, 1);
  assert.deepEqual(client.poll(), []);
  assert.equal(attempts, 2);
  assert.ok(show("b").ok);
  close({ isEnded: false });
  assert.equal(client.poll()[0].data.completed, false);
});

test("services: payment failure or cancellation cannot retry an order, success requires verification", async (t) => {
  for (const platform of PLATFORMS) {
    let calls = 0;
    const client = await project(t, platform)((api) => {
      const name = { wechat: "requestMidasPayment", douyin: "requestGamePayment", tiktok: "pay" }[platform];
      api[name] = (args) => {
        calls++;
        if (calls === 1) throw new Error("unknown");
        args.success({ paid: true });
        args.fail({});
      };
    });
    const options = platform === "tiktok" ? { trade_order_id: "fake" } : { mode: "game", buyQuantity: 1 };
    if (platform === "wechat") options.offerId = "test";
    const pay = (orderId) => client.request("payment.request", { orderId, options: platform === "tiktok"
      ? { trade_order_id: "trade-" + orderId } : options });
    assert.ok(pay("a").ok);
    assert.equal(client.poll()[0].error.code, "OUTCOME_UNKNOWN");
    assert.equal(pay("a").error.code, "OUTCOME_UNKNOWN");
    if (platform === "tiktok") {
      assert.equal(client.request("payment.request", {
        orderId: "different", options: { trade_order_id: "trade-a" },
      }).error.code, "OUTCOME_UNKNOWN");
    }
    assert.ok(pay("b").ok);
    assert.deepEqual(client.poll()[0].data, { orderId: "b", requiresVerification: true });
    assert.equal(calls, 2);
  }
});

test("Lua reference distinguishes synchronous and asynchronous handle signatures", () => {
  const api = readLuaApi("minigame/sdk.lua");
  const signatures = api.methods.filter(({ name }) => ["show", "hide", "load"].includes(name));
  assert.deepEqual(signatures.map(({ signature }) => signature).sort(), [
    "club_button:show(owner)", "club_page:load(owner, openlink, callback)", "custom_ad:hide(owner, callback)",
    "object:hide(owner)", "object:load(owner, callback)", "object:show(owner, callback)",
  ]);
});

test("services: platform UI, system and club calls only use declared arguments", async (t) => {
  const seen = [];
  const client = await project(t, "wechat")((api) => {
    for (const name of ["showToast", "hideToast", "showLoading", "hideLoading", "vibrateShort", "vibrateLong",
      "setKeepScreenOn", "exitMiniProgram", "restartMiniProgram"]) {
      api[name] = function (args) {
        if (this !== api) throw new Error("lost receiver");
        seen.push(name);
        args.success({});
      };
    }
  });
  seen.length = 0; // Ignore engine loading UI during startup.
  assert.ok(client.query("wx.getSystemInfoSync").ok);
  assert.ok(client.query("wx.getMenuButtonBoundingClientRect").data.width > 0);
  assert.equal(client.request("wx.showToast", { title: "x", success: 1 }).ok, false);
  assert.equal(seen.length, 0);
  for (const [name, args] of [
    ["wx.showToast", { title: "ok" }], ["wx.hideToast"], ["wx.showLoading", { title: "wait" }],
    ["wx.hideLoading"], ["wx.vibrateShort", { type: "light" }], ["wx.vibrateLong"], ["wx.setKeepScreenOn", { keepScreenOn: false }],
    ["wx.exitMiniProgram"], ["wx.restartMiniProgram"],
  ]) assert.ok(client.request(name, args).ok);
  assert.equal(seen.length, 9);
  assert.equal(client.poll().filter((item) => item.ok).length, 9);
  assert.ok(client.request("wx.showModal", { content: "hello" }).ok);
  assert.ok(client.request("wx.getGameClubData", { dataTypeList: [{ type: 1, subKey: "level" }] }).ok);
  assert.ok(client.request("wx.setClipboardData", { data: "text" }).ok);
  await client.host.settle();
  const results = client.poll();
  assert.ok(results.some((item) => item.data.confirm));
  assert.ok(results.some((item) => item.data.encryptedData));
  assert.ok(client.request("wx.getClipboardData").ok);
  await client.host.settle();
  assert.equal(client.poll()[0].data.data, "text");
});

test("object commands observe native promise rejection without replaying or leaking the reason", async (t) => {
  let calls = 0;
  const client = await project(t, "wechat")((api) => {
    api.createBannerAd = () => ({
      hide() {
        calls++;
        return { then(resolve, reject) { reject(new Error("private host reason")); } };
      },
      destroy() {},
    });
  });
  assert.ok(client.command("ads.banner.create", { ref: 1, adUnitId: "test", style: {} }).ok);
  assert.ok(client.command("ads.banner.hide", { ref: 1 }).ok);
  await client.host.settle();
  assert.equal(calls, 1);
  assert.deepEqual(client.poll(), []);
  assert.ok(client.host.warnings().some((line) => line.includes("object command rejected")));
  assert.doesNotMatch(JSON.stringify(client.host.logs), /private host reason/);
  assert.ok(client.command("ads.banner.release", { ref: 1 }).ok);
});

test("object subscriptions unbind with the original off method and ignore late native events", async (t) => {
  let listener, removed;
  const audio = {
    onPlay(fn) { listener = fn; },
    offPlay(fn) { if (this === audio) removed = fn; },
    destroy() {},
  };
  const client = await project(t, "wechat")((api) => { api.createInnerAudioContext = () => audio; });
  assert.ok(client.command("audio.create", { ref: 1, src: "test" }).ok);
  assert.ok(client.subscribe("audio.on_play", { ref: 1 }).ok);
  delete audio.offPlay;
  assert.ok(client.stop(1).ok);
  assert.equal(removed, listener);
  listener({});
  assert.deepEqual(client.poll(), []);
  assert.ok(client.command("audio.release", { ref: 1 }).ok);
});

test("an inaccessible native member does not hide other object capabilities", async (t) => {
  const client = await project(t, "wechat")((api) => {
    api.createInnerAudioContext = () => ({
      get volume() { throw new Error("not readable"); },
      play() {},
      destroy() {},
    });
  });
  assert.ok(client.command("audio.create", { ref: 1, src: "local" }).ok);
  const info = client.query("runtime.info");
  assert.ok(info.ok);
  assert.ok(info.data.capabilities.includes("audio.play"));
  assert.ok(!info.data.capabilities.includes("audio.get_volume"));
  assert.equal(client.query("audio.get_volume", { ref: 1 }).error.code, "UNSUPPORTED");
  assert.ok(client.command("audio.play", { ref: 1 }).ok);
  assert.ok(client.command("audio.release", { ref: 1 }).ok);
});

test("object action forms reject mismatched operations before touching the host", async (t) => {
  const calls = [];
  const client = await project(t, "wechat")((api) => {
    api.createCustomAd = () => ({
      hide() { calls.push("hide"); return Promise.reject(new Error("host refused")); },
      destroy() {},
    });
    api.createGameClubButton = () => ({ show() { calls.push("show"); }, destroy() {} });
    api.createPageManager = () => ({ load(args) { calls.push(args.openlink); }, destroy() {} });
  });
  assert.ok(client.command("ads.custom.create", { ref: 1, adUnitId: "test", style: {} }).ok);
  assert.ok(client.command("club.button.create", { ref: 2, type: "image", style: {} }).ok);
  assert.ok(client.command("club.page.create", { ref: 3 }).ok);
  assert.equal(client.command("ads.custom.hide", { ref: 1 }).error.code, "INVALID_ARGUMENT");
  assert.equal(client.request("club.button.show", { ref: 2 }).error.code, "INVALID_ARGUMENT");
  assert.equal(client.request("club.page.load", { ref: 3 }).error.code, "INVALID_ARGUMENT");
  assert.deepEqual(calls, []);
  assert.ok(client.request("ads.custom.hide", { ref: 1 }).ok);
  assert.ok(client.command("club.button.show", { ref: 2 }).ok);
  assert.ok(client.request("club.page.load", { ref: 3, openlink: "club" }).ok);
  await client.host.settle();
  assert.deepEqual(calls, ["hide", "show", "club"]);
  assert.deepEqual(client.poll().map((item) => item.ok ? "ok" : item.error.code).sort(), ["HOST_ERROR", "ok"]);
});

test("services: resource actions match live types and native methods, limits recover on release", async (t) => {
  let destroyed = 0;
  let removed = 0;
  let late;
  const client = await project(t, "wechat")((api) => {
    api.createSplashAd = api.createInterstitialAd = () => ({
      destroy() { destroyed++; },
      load() { return Promise.resolve(); },
      show() { return Promise.resolve(); },
      onClose(fn) { late = fn; },
      offClose(fn) { assert.equal(fn, late); removed++; },
    });
  });
  const { command, query, request, subscribe, poll, host } = client;
  assert.ok(command("club.page.create", { ref: 1 }).ok);
  assert.ok(request("club.page.load", { ref: 1, openlink: "test" }).ok);
  assert.ok(request("club.page.show", { ref: 1 }).ok);
  assert.equal(command("ads.banner.release", { ref: 1 }).error.code, "FORBIDDEN");
  assert.equal(command("club.page.release", { ref: 1 }).ok, true);
  assert.ok(host.state.lastPageManager.destroyed);
  assert.ok(command("ads.custom.create", { ref: 2, adUnitId: "test", style: { left: 1 } }).ok);
  assert.ok(request("ads.custom.show", { ref: 2 }).ok);
  assert.ok(query("ads.custom.is_show", { ref: 2 }).data);
  assert.ok(command("ads.custom.style", { ref: 2, style: { left: 3 } }).ok);
  assert.equal(query("ads.custom.get_style", { ref: 2 }).data.left, 3);
  assert.ok(request("ads.custom.hide", { ref: 2 }).ok);
  assert.ok(command("ads.custom.release", { ref: 2 }).ok);
  for (let ref = 3; ref <= 18; ref++) {
    const type = "interstitial";
    assert.ok(command("ads." + type + ".create", { ref, adUnitId: "test" }).ok);
  }
  assert.equal(command("ads.interstitial.create", { ref: 19, adUnitId: "test" }).error.code, "BUSY");
  assert.equal(command("ads.interstitial.hide", { ref: 3 }).error.code, "UNSUPPORTED");
  assert.ok(!query("runtime.info").data.capabilities.includes("ads.interstitial.hide"));
  assert.ok(request("ads.interstitial.load", { ref: 4 }).ok);
  assert.ok(request("ads.interstitial.show", { ref: 3 }).ok);
  assert.ok(subscribe("ads.interstitial.on_close", { ref: 3 }).ok);
  await host.settle();
  assert.equal(poll().filter((item) => item.ok).length, 6);
  assert.ok(command("ads.interstitial.release", { ref: 3 }).ok);
  late({});
  assert.equal(removed, 1);
  assert.equal(destroyed, 1);
  assert.ok(command("ads.interstitial.create", { ref: 19, adUnitId: "test" }).ok);
  assert.deepEqual(poll().map((item) => item.kind), ["end"]);
});

test("services: failed creation and unsupported login do not leave live resources", async (t) => {
  let destroyed = 0;
  const client = await project(t, "wechat")((api) => {
    delete api.login;
    delete api.onShareAppMessage;
    api.createInnerAudioContext = () => ({
      set src(value) { throw new Error("unavailable"); },
      destroy() { destroyed++; },
    });
  });
  assert.equal(client.request("account.login", { mode: "silent" }).error.code, "UNSUPPORTED");
  assert.equal(client.command("share.configure", {}).error.code, "UNSUPPORTED");
  assert.equal(client.command("audio.create", { ref: 1, src: "local" }).error.code, "OUTCOME_UNKNOWN");
  assert.ok(client.command("audio.release", { ref: 1 }).ok);
  assert.equal(destroyed, 1);
  assert.equal(client.command("audio.play", { ref: 1 }).ok, false);
});

test("services: timeout stops delivery but cannot unlock a native ad or authorize another payment", async (t) => {
  let close;
  let settle;
  const client = await project(t, "wechat")((api) => {
    api.createRewardedVideoAd = () => ({ onClose(fn) { close = fn; }, show() {} });
    api.requestMidasPayment = (args) => { settle = args.success; };
  });
  const pending = [];
  client.host.global.setTimeout = (fn, ms) => ms === 120000 ? pending.push(fn) : setTimeout(fn, ms);
  const show = () => client.request("ads.rewarded.show", { adUnitId: "a" });
  const pay = () => client.request("payment.request", {
    orderId: "business", options: { mode: "game", offerId: "fake", buyQuantity: 1 },
  });
  assert.ok(show().ok);
  assert.ok(pay().ok);
  assert.equal(pending.length, 2);
  for (const timeout of pending) timeout();
  assert.deepEqual(client.poll().map((item) => item.error.code), ["TIMEOUT", "OUTCOME_UNKNOWN"]);
  assert.equal(show().error.code, "BUSY");
  assert.equal(pay().error.code, "OUTCOME_UNKNOWN");
  close({ isEnded: true });
  settle({});
  assert.deepEqual(client.poll(), []);
});

test("services: old native callbacks cannot complete a replacement ad", async (t) => {
  const old = [];
  const client = await project(t, "wechat")((api) => {
    api.createRewardedVideoAd = () => ({
      onClose(fn) { old.push(fn); }, offClose() {}, show() {}, destroy() {},
    });
  });
  assert.ok(client.request("ads.rewarded.show", { adUnitId: "first" }).ok);
  old[0]({ isEnded: false });
  client.poll();
  await client.host.settle();
  assert.ok(client.request("ads.rewarded.show", { adUnitId: "second" }).ok);
  old[0]({ isEnded: true });
  old[1]({ isEnded: false });
  assert.deepEqual(client.poll().map((item) => item.data.completed), [false]);
});

test("services: a recycled native object cannot route an old close into a new placement", async (t) => {
  const callbacks = [];
  const ad = { show() {}, onClose(fn) { callbacks.push(fn); }, offClose() {}, destroy() {} };
  const client = await project(t, "wechat")((api) => { api.createRewardedVideoAd = () => ad; });
  assert.ok(client.request("ads.rewarded.show", { adUnitId: "a" }).ok);
  callbacks[0]({ isEnded: false });
  client.poll();
  await client.host.settle();
  assert.ok(client.request("ads.rewarded.show", { adUnitId: "b" }).ok);
  callbacks[0]({ isEnded: true });
  callbacks[1]({ isEnded: false });
  assert.deepEqual(client.poll().map((item) => item.data.completed), [false]);
});

test("services: changing a local order id cannot resubmit a Douyin platform order", async (t) => {
  let submitted = 0;
  const client = await project(t, "douyin")((api) => {
    api.requestGamePayment = () => { submitted++; throw new Error("unknown"); };
  });
  const options = { mode: "game", buyQuantity: 1, orderId: "same" };
  assert.ok(client.request("payment.request", { orderId: "a", options }).ok);
  assert.equal(client.request("payment.request", { orderId: "b", options }).ok, false);
  assert.equal(submitted, 1);
});

test("services: a queued close from the same placement cannot reward a later show", async (t) => {
  const listeners = new Set();
  const client = await project(t, "wechat")((api) => {
    api.createRewardedVideoAd = () => ({
      show() {},
      onClose(fn) { listeners.add(fn); },
      offClose(fn) { listeners.delete(fn); },
    });
  });
  const show = () => client.request("ads.rewarded.show", { adUnitId: "same" });
  assert.ok(show().ok);
  const [previous] = listeners;
  previous({ isEnded: false });
  client.poll();
  await client.host.settle();
  assert.ok(show().ok);
  assert.equal(listeners.size, 1);
  previous({ isEnded: true });
  assert.deepEqual(client.poll(), []);
  const [current] = listeners;
  current({ isEnded: false });
  assert.equal(client.poll()[0].data.completed, false);
});

test("rewarded preload shares the show lock and never settles a viewing", async (t) => {
  let loaded, close, creates = 0;
  const client = await project(t, "wechat")((api) => {
    api.createRewardedVideoAd = () => {
      creates++;
      return {
        load: () => new Promise((resolve) => { loaded = resolve; }),
        onClose(fn) { close = fn; }, show() {},
      };
    };
  });
  const args = { adUnitId: "test" };
  assert.ok(client.request("ads.rewarded.load", args).ok);
  assert.equal(client.request("ads.rewarded.show", args).error.code, "BUSY");
  loaded();
  await client.host.settle();
  assert.deepEqual(client.poll().map((item) => item.data), [{ loaded: true }]);
  assert.ok(client.request("ads.rewarded.show", args).ok);
  close({ isEnded: false });
  assert.equal(client.poll()[0].data.completed, false);
  assert.equal(creates, 1);
});

test("diagnostics and runtime metadata are bounded, including empty package lists", async (t) => {
  const { query, command } = await project(t, "wechat")();
  const info = query("runtime.info").data;
  assert.equal(info.toolVersion, loadSupportMatrix().toolVersion);
  assert.equal(info.engineVersion, "1.14.2");
  assert.equal(info.engineSubpackage, "engine");
  assert.ok(info.pixelRatio > 0);
  assert.deepEqual(query("package.list").data, { names: [], total: 0 });
  assert.equal(query("package.list", { offset: -1 }).ok, false);
  assert.ok(command("diagnostics.log", { message: "ok" }).ok);
  assert.equal(command("diagnostics.log", { message: "test", level: "debug" }).ok, false);
  assert.equal(command("diagnostics.log", { message: "a".repeat(513) }).ok, false);
});

test("timed out preload remains exclusive until native settlement", async (t) => {
  let resolve;
  let timeout;
  const client = await project(t, "wechat")((api) => {
    api.createRewardedVideoAd = () => ({ load: () => new Promise((done) => { resolve = done; }) });
  });
  client.host.global.setTimeout = (fn, ms) => ms === 30000 ? (timeout = fn) : setTimeout(fn, ms);
  const load = (adUnitId) => client.request("ads.rewarded.load", { adUnitId });
  assert.ok(load("one").ok);
  timeout();
  assert.equal(client.poll()[0].error.code, "TIMEOUT");
  assert.equal(load("two").error.code, "BUSY");
  resolve();
  await client.host.settle();
  assert.deepEqual(client.poll(), []);
  assert.ok(load("two").ok);
  resolve();
  await client.host.settle();
  assert.equal(client.poll()[0].data.loaded, true);
});

test("failed native destroy remains retryable and queued events stay inactive", async (t) => {
  let attempts = 0;
  let callback;
  const client = await project(t, "wechat")((api) => {
    api.createCustomAd = () => ({
      onHide(fn) { callback = fn; }, offHide() {},
      show() { return Promise.resolve(); },
      destroy() { if (++attempts === 1) throw new Error("transient failure"); },
    });
  });
  assert.ok(client.command("ads.custom.create", { ref: 1, adUnitId: "test", style: {} }).ok);
  assert.ok(client.subscribe("ads.custom.on_hide", { ref: 1 }).ok);
  callback({});
  assert.equal(client.command("ads.custom.release", { ref: 1 }).error.code, "OUTCOME_UNKNOWN");
  callback({});
  assert.equal(client.request("ads.custom.show", { ref: 1 }).error.code, "RELEASED");
  assert.ok(client.command("ads.custom.release", { ref: 1 }).ok);
  assert.ok(client.command("ads.custom.release", { ref: 1 }).ok);
  assert.equal(attempts, 2);
  const events = client.poll();
  assert.equal(events.filter(event => event.kind === "end").length, 1);
  // Lua invalidates earlier tickets when destroy starts.
  assert.equal(events.filter(event => event.kind === "event").length, 1);
});

test("asynchronous native destruction retains ownership through rejection and success", async (t) => {
  let attempts = 0;
  let succeed;
  let fail;
  const client = await project(t, "wechat")((api) => {
    api.createCustomAd = () => ({
      destroy() { attempts++; return new Promise((resolve, reject) => { succeed = resolve; fail = reject; }); },
    });
  });
  assert.ok(client.command("ads.custom.create", { ref: 1, adUnitId: "test", style: {} }).ok);
  const release = () => client.command("ads.custom.release", { ref: 1 });
  assert.ok(release().ok);
  assert.ok(release().ok);
  assert.ok(client.request("ads.custom.release_result", { ref: 1 }).ok);
  assert.equal(attempts, 1);
  fail(new Error("async native failure"));
  await client.host.settle();
  assert.equal(client.poll()[0].error.code, "HOST_ERROR");
  assert.ok(client.request("ads.custom.release_result", { ref: 1 }).ok);
  assert.equal(attempts, 2);
  succeed();
  await client.host.settle();
  assert.equal(client.poll()[0].ok, true);
  assert.ok(release().ok);
  assert.equal(attempts, 2);
  assert.deepEqual(client.host.errors(), []);
});

test("orphaned resource cleanup retries a rejection once and exposes persistent failures", async (t) => {
  const ws = makeWorkspace(t);
  const attempts = [];
  const host = await ws.run("wechat", { exportOptions: { diagnostics: true }, hostOptions: { extendApi(api) {
    api.createCustomAd = ({ adUnitId }) => {
      const index = attempts.push(0) - 1;
      return { async destroy() {
        if (++attempts[index] === 1 || adUnitId === "persistent") throw new Error("declined");
      } };
    };
  } } });
  const session = await host.require("game.js").default;
  const invoke = text => host.gameGlobal.__sessionFixture.luaRun(text);
  invoke('"defold-minigame:probe"');
  const run = (op, method, args, id) => JSON.parse(invoke(JSON.stringify({ v: 2, op, method, args, id })));
  for (let ref = 1; ref <= 18; ref++) {
    const adUnitId = ref === 18 ? "persistent" : "transient";
    assert.ok(run("command", "ads.custom.create", { ref, adUnitId, style: {} }).ok);
    if (ref === 1) {
      assert.ok(run("request", "ads.custom.release_result", { ref }, 1).ok);
      assert.ok(run("stop", undefined, undefined, 1).ok);
    } else {
      assert.ok(run("command", "ads.custom.release", { ref }).ok);
    }
    assert.equal(session.diagnostics.sdkObjects.releasing, 1);
    await host.settle();
    assert.equal(session.diagnostics.sdkObjects.current, ref === 18 ? 1 : 0);
  }
  assert.equal(session.diagnostics.sdkObjects.failed, 1);
  assert.equal(session.diagnostics.sdkObjects.releasing, 0);
  assert.deepEqual(attempts, Array(18).fill(2));
  assert.deepEqual(run("poll").data.items, []);
});
