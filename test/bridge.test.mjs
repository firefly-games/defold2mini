import assert from "node:assert/strict";
import test from "node:test";

import { loadSupportMatrix } from "../src/core/meta.mjs";
import { runtimeRealm } from "./helpers/runtime_realm.mjs";

function setup(t, platform = "wechat", options = {}) {
  const host = runtimeRealm(t, platform, options);
  const module = host.require("js/bridge.js");
  const { PlatformRuntime } = host.require("js/platform_runtime.js");
  const bridge = module.createBridge(PlatformRuntime, {
    toolVersion: "9.9.9", engineAudio: true, persistence: "fs", pixelRatio: 2,
  });
  const send = (command) => {
    const reply = bridge.run(JSON.stringify(command));
    return reply === "" ? "" : JSON.parse(reply);
  };
  const poll = () => { const events = send({ op: "poll" }); return events === "" ? [] : events; };
  return { host, module, bridge, send, poll };
}

test("answers the handshake expression without evaluating it", (t) => {
  const { bridge, module, host } = setup(t);
  const info = JSON.parse(bridge.run(module.HANDSHAKE_EXPRESSION));
  assert.equal(info.brand, "defold-mini-game-bridge");
  assert.equal(info.abi, loadSupportMatrix().bridgeAbi);
  assert.equal(info.platform, "wechat");
  assert.equal(info.apiPrefix, "wx");
  assert.equal(info.toolVersion, "9.9.9");
  assert.equal(info.engineAudio, true);
  assert.equal(info.persistence, "fs");
  assert.equal(info.pixelRatio, 2);
  assert.equal(info.capabilities.storage, true);
  assert.deepEqual(info.subpackages, []);
  assert.equal(info.system.model, "iPhone 14");
  assert.equal(info.system.safeArea.top, 47);
  // In a browser the same expression is real JavaScript that yields "".
  assert.equal(new Function(`return ${module.HANDSHAKE_EXPRESSION}`)(), "");
  assert.equal(host.crashed, null);
});

test("refuses arbitrary JavaScript with an explanation", (t) => {
  const { bridge } = setup(t);
  for (const code of ["window.location.href", "1+1", "", "wx.login()"]) {
    assert.throws(() => bridge.run(code), /cannot evaluate JavaScript in a mini game.*minigame Lua module/);
  }
});

test("reports malformed and unknown commands as replies, not exceptions", (t) => {
  const { bridge, send } = setup(t);
  assert.deepEqual(JSON.parse(bridge.run("{not json")).ok, false);
  assert.match(JSON.parse(bridge.run("{not json")).error, /not valid JSON/);
  assert.deepEqual(send({ op: "teleport" }), { ok: false, error: "unknown bridge operation 'teleport'" });
  assert.deepEqual(send({ op: "constructor" }), { ok: false, error: "unknown bridge operation 'constructor'" });
});

test("sync calls pass positional arguments and return the host value", (t) => {
  const { send, host } = setup(t);
  assert.deepEqual(send({ op: "sync", api: "setStorageSync", args: ["level", "7"] }), { ok: true });
  assert.deepEqual(send({ op: "sync", api: "getStorageSync", args: ["level"] }), { ok: true, data: "7" });
  assert.equal(host.storage.get("level"), "7");
  assert.deepEqual(send({ op: "sync", api: "getLaunchOptionsSync" }), { ok: true, data: { scene: 1001, query: { from: "test" } } });
  assert.deepEqual(send({ op: "has", apis: ["login", "nope", "getStorageSync"] }),
    { ok: true, data: { login: true, nope: false, getStorageSync: true } });
});

test("async calls deliver success and failure through the event queue", async (t) => {
  const { send, poll, host } = setup(t);
  assert.equal(send({ op: "poll" }), "", "an empty queue costs nothing to parse");
  assert.deepEqual(send({ op: "call", api: "login", args: { timeout: 3000 }, id: 11 }), { ok: true });
  assert.deepEqual(send({ op: "call", api: "checkSession", id: 12 }), { ok: true });
  await host.settle();
  const events = poll();
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], { id: 11, ok: true, data: { errMsg: "login:ok", code: "wechat-login-code" } });
  assert.equal(events[1].id, 12);
  assert.equal(events[1].ok, false);
  assert.match(events[1].error, /checkSession:fail session expired/);
  assert.deepEqual(poll(), []);
  assert.equal(host.calls.get("login")[0][0].timeout, 3000);
});

test("an unsupported API fails immediately and names the provider", (t) => {
  const { send } = setup(t, "douyin");
  assert.deepEqual(send({ op: "call", api: "requestMidasPayment", id: 1 }),
    { ok: false, error: "tt.requestMidasPayment is not supported by this host" });
  assert.deepEqual(send({ op: "sync", api: "" }), { ok: false, error: "an API name is required" });
});

test("host events are subscribed, delivered, and unsubscribed", (t) => {
  const { send, poll, host, bridge } = setup(t);
  assert.deepEqual(send({ op: "on", event: "onShow", id: 5 }), { ok: true });
  assert.deepEqual(send({ op: "on", event: "onHide", id: 6 }), { ok: true });
  host.show();
  host.hide();
  assert.deepEqual(poll(), [{ id: 5, ok: true, data: { scene: 1001 } }, { id: 6, ok: true, data: {} }]);
  assert.equal(bridge.subscriptionCount, 2);
  send({ op: "off", id: 5 });
  host.show();
  assert.deepEqual(poll(), []);
  assert.equal(bridge.subscriptionCount, 1);
});

test("objects are driven through handles: create, listen, invoke, read, release", async (t) => {
  const { send, poll, host, bridge } = setup(t);
  assert.deepEqual(send({ op: "new", api: "createRewardedVideoAd", args: { adUnitId: "adunit-1" }, handle: 3 }), { ok: true });
  assert.deepEqual(send({ op: "listen", handle: 3, event: "onClose", id: 20 }), { ok: true });
  assert.deepEqual(send({ op: "get", handle: 3, prop: "adUnitId" }), { ok: true, data: "adunit-1" });
  assert.deepEqual(send({ op: "invoke", handle: 3, method: "show", id: 21 }), { ok: true, async: true });
  await host.settle();
  const events = poll();
  assert.deepEqual(events.find((event) => event.id === 21), { id: 21, ok: true });
  assert.deepEqual(events.find((event) => event.id === 20), { id: 20, ok: true, data: { isEnded: true } });

  assert.deepEqual(send({ op: "set", handle: 3, prop: "tag", value: "x" }), { ok: true });
  assert.equal(host.state.lastAd.tag, "x");
  assert.deepEqual(send({ op: "invoke", handle: 3, method: "explode" }), { ok: false, error: "the object has no method 'explode'" });
  assert.deepEqual(send({ op: "invoke", handle: 99, method: "show" }), { ok: false, error: "unknown object handle 99" });
  assert.deepEqual(send({ op: "release", handle: 3 }), { ok: true });
  assert.equal(host.state.lastAd.destroyed, true);
  assert.equal(bridge.handleCount, 0);
  assert.equal(bridge.subscriptionCount, 0);
});

test("TikTok has no hook for its share menu: setting the content is refused with the reason", (t) => {
  // Found on phones: TTMinis.game has shareAppMessage and no onShareAppMessage.
  const { send, host } = setup(t, "tiktok");
  const reply = send({ op: "share", content: { title: "Play with me" } });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /TTMinis\.game\.onShareAppMessage is not supported by this host/);
  assert.deepEqual(send({ op: "has", apis: ["onShareAppMessage", "shareAppMessage"] }).data, { onShareAppMessage: false, shareAppMessage: true });
  assert.equal(host.crashed, null);
});

test("share content is set ahead of time and can be replaced", (t) => {
  const { send, host } = setup(t);
  assert.deepEqual(send({ op: "share", content: { title: "Play with me", query: "from=share" } }), { ok: true });
  assert.deepEqual({ ...host.state.shareHandler() }, { title: "Play with me", query: "from=share" });
  send({ op: "share", content: { title: "New title" } });
  assert.deepEqual({ ...host.state.shareHandler() }, { title: "New title" });
  assert.equal(host.count("onShareAppMessage"), 1);
});

test("binary values cross the bridge as base64", async (t) => {
  const { send, poll, host, module } = setup(t);
  host.onRequest(() => ({ statusCode: 200, data: Buffer.from([1, 2, 250]) }));
  send({ op: "call", api: "request", args: { url: "https://example.test", responseType: "arraybuffer",
    data: { __binary: "base64", data: Buffer.from([7, 8]).toString("base64") } }, id: 1 });
  await host.settle();
  const [event] = poll();
  assert.deepEqual(event.data.data, { __binary: "base64", data: Buffer.from([1, 2, 250]).toString("base64") });
  const sent = host.calls.get("request")[0][0].data;
  assert.deepEqual([...new Uint8Array(sent)], [7, 8]);
  // Values built inside the simulated realm have that realm's prototypes; compare them as JSON.
  const wire = JSON.parse(JSON.stringify(module.toWire({ a: undefined, f() {}, n: NaN, list: [1, undefined] })));
  assert.deepEqual(wire, { n: null, list: [1, null] });
});

test("each client gets a name at the handshake and polls only its own results", async (t) => {
  const { bridge, module, send } = setup(t, "wechat");
  const handshake = () => JSON.parse(bridge.run(module.HANDSHAKE_EXPRESSION));
  const first = handshake().client;
  const second = handshake().client;
  assert.equal(first, "c1");
  assert.equal(second, "c2");
  // The info operation describes the bridge; it does not hand out a name.
  assert.equal(send({ op: "info" }).data.client, undefined);

  send({ op: "call", api: "login", id: `${first}:1` });
  send({ op: "call", api: "login", id: `${second}:1` });
  send({ op: "call", api: "checkSession", id: `${first}:2` });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const mine = send({ op: "poll", client: first });
  assert.deepEqual(mine.map((event) => event.id), [`${first}:1`, `${first}:2`]);
  assert.equal(send({ op: "poll", client: first }), "", "nothing left for the first client");
  assert.equal(bridge.pending, 1, "the second client's result is still queued");
  // A name is matched whole: "c" is not the owner of "c2:1".
  assert.equal(send({ op: "poll", client: "c" }), "");
  assert.deepEqual(send({ op: "poll", client: second }).map((event) => event.id), [`${second}:1`]);
  assert.equal(bridge.pending, 0);

  // A module from before clients existed polls without a name and gets everything.
  send({ op: "call", api: "login", id: 7 });
  send({ op: "call", api: "login", id: `${first}:3` });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(send({ op: "poll" }).map((event) => event.id), [7, `${first}:3`]);
});

test("TikTok blocks the host calls that can terminate the client", (t) => {
  const { send, host } = setup(t, "tiktok");
  for (const api of ["getStorageInfoSync", "getFileSystemManager"]) {
    const reply = send({ op: "sync", api });
    assert.equal(reply.ok, false);
    assert.match(reply.error, new RegExp(`TTMinis\\.game\\.${api} is blocked on tiktok`));
  }
  assert.match(send({ op: "call", api: "getBatteryInfo", id: 1 }).error, /blocked on tiktok/);
  assert.equal(host.crashed, null);
  assert.equal(host.count("getStorageInfoSync"), 0);
  // The same call is allowed where it is safe.
  assert.equal(setup(t, "wechat").send({ op: "sync", api: "getStorageInfoSync" }).ok, true);
});

test("an undrained queue drops the oldest events and warns", (t) => {
  const { send, poll, host } = setup(t);
  send({ op: "on", event: "onShow", id: 1 });
  for (let n = 0; n < 2100; n += 1) host.show();
  const events = poll();
  assert.equal(events.length, 2000);
  assert.ok(host.warnings().some((line) => /events were dropped/.test(line)));
});

test("log forwards to the console with a prefix", (t) => {
  const { send, host } = setup(t);
  send({ op: "log", level: "warn", message: "careful" });
  assert.ok(host.warnings().some((line) => line.includes("[DefoldMiniGame][lua] careful")));
});

test("releasing a handle unsubscribes its host event listeners", (t) => {
  const { send, poll, bridge, host } = setup(t);
  const listeners = new Set();
  let offCalls = 0;
  host.api.createEmitter = () => ({
    onPing(fn) { listeners.add(fn); },
    offPing(fn) { offCalls += 1; listeners.delete(fn); },
  });

  assert.equal(send({ op: "new", api: "createEmitter", handle: "h1" }).ok, true);
  assert.equal(send({ op: "listen", handle: "h1", event: "onPing", id: "e1" }).ok, true);
  for (const fn of listeners) fn({ n: 1 });
  assert.equal(poll().length, 1);

  assert.equal(send({ op: "release", handle: "h1", destroy: false }).ok, true);
  assert.equal(offCalls, 1);
  assert.equal(listeners.size, 0);
  assert.equal(bridge.subscriptionCount, 0);
  for (const fn of listeners) fn({ n: 2 });
  assert.deepEqual(poll(), []);
});

test("nested property get/set mutates sub-objects like ad.style and rejects prototype paths", (t) => {
  const { send, host } = setup(t);
  let lastTop = 0;
  host.api.createStyled = () => ({
    style: {
      left: 10,
      get top() { return lastTop; },
      set top(value) { lastTop = value; },
      get realWidth() { return 320; },
      get realHeight() { return 100; },
    },
  });

  assert.equal(send({ op: "new", api: "createStyled", handle: "s1" }).ok, true);
  assert.deepEqual(send({ op: "get", handle: "s1", prop: "style.left" }), { ok: true, data: 10 });
  assert.deepEqual(send({ op: "get", handle: "s1", prop: "style.realWidth" }), { ok: true, data: 320 });
  assert.deepEqual(send({ op: "set", handle: "s1", prop: "style.top", value: 480 }), { ok: true });
  assert.equal(lastTop, 480);
  assert.deepEqual(send({ op: "get", handle: "s1", prop: "style.top" }), { ok: true, data: 480 });

  for (const bad of ["", "__proto__.polluted", "style.constructor", "constructor", "missing.top"]) {
    assert.equal(send({ op: "set", handle: "s1", prop: bad, value: 1 }).ok, false, `must reject set '${bad}'`);
    assert.equal(send({ op: "get", handle: "s1", prop: bad }).ok, false, `must reject get '${bad}'`);
  }
});

test("failed native destroy keeps the handle for retry and discards retired listener events", (t) => {
  let attempts = 0;
  let notify;
  const { send, bridge, poll } = setup(t, "wechat", { extendApi(api) {
    api.createCustomAd = () => ({
      show() {},
      onHide(fn) { notify = fn; }, offHide() {},
      destroy() { if (++attempts === 1) throw new Error("transient failure"); },
    });
  } });
  assert.ok(send({op:"new",api:"createCustomAd",handle:"ad",args:{adUnitId:"test"}}).ok);
  assert.ok(send({op:"listen",handle:"ad",event:"onHide",id:"listener"}).ok);
  notify({});
  assert.equal(send({op:"release",handle:"ad"}).ok,false);
  assert.equal(bridge.handleCount,1);
  assert.equal(bridge.subscriptionCount,0);
  notify({});
  assert.equal(send({op:"invoke",handle:"ad",method:"show"}).ok,false);
  assert.deepEqual(poll(),[]);
  assert.ok(send({op:"release",handle:"ad"}).ok);
  assert.equal(bridge.handleCount,0);
  assert.ok(send({op:"release",handle:"ad"}).ok);
  assert.equal(attempts,2);
});

test("asynchronous destroy only drops the native handle after fulfillment", async (t) => {
  let attempts = 0;
  let succeed;
  let fail;
  const { send, bridge, host, poll } = setup(t, "wechat", { extendApi(api) {
    api.createCustomAd = () => ({
      destroy() { attempts++; return new Promise((resolve, reject) => { succeed = resolve; fail = reject; }); },
    });
  } });
  assert.ok(send({op:"new",api:"createCustomAd",handle:"ad",args:{adUnitId:"test"}}).ok);
  const release = () => send({op:"release",handle:"ad"});
  assert.ok(release().ok);
  assert.ok(release().ok);
  assert.ok(send({op:"release",handle:"ad",id:"notice1"}).async);
  assert.equal(attempts, 1);
  assert.equal(bridge.handleCount, 1);
  fail(new Error("async native failure"));
  await host.settle();
  assert.equal(bridge.handleCount, 1);
  assert.equal(poll()[0].ok, false);
  assert.ok(send({op:"release",handle:"ad",id:"notice2"}).async);
  assert.equal(attempts, 2);
  succeed();
  await host.settle();
  assert.equal(bridge.handleCount, 0);
  assert.equal(poll()[0].ok, true);
  assert.ok(release().ok);
  assert.equal(attempts, 2);
});

test("release suppresses late native method Promise results", async (t) => {
  let finish;
  const { send, poll, host } = setup(t, "wechat", { extendApi(api) {
    api.createCustomAd = () => ({
      show() { return new Promise(resolve => { finish = resolve; }); },
      destroy() {},
    });
  } });
  assert.ok(send({op:"new",api:"createCustomAd",handle:"ad",args:{adUnitId:"test"}}).ok);
  assert.ok(send({op:"invoke",handle:"ad",method:"show",id:"show-result"}).async);
  assert.ok(send({op:"release",handle:"ad"}).ok);
  finish({ retiredPayload: "not forwarded" });
  await host.settle();
  assert.deepEqual(poll(), []);
});
