import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { collectWechatApi, renderWechatFiles } from "../scripts/generate_wechat_api.mjs";
import { loadSupportMatrix } from "../src/core/meta.mjs";
import { descriptions } from "../scripts/lib/wechat_descriptions.mjs";
import { makeWorkspace } from "./helpers/workspace.mjs";
import { installWechatFixture } from "./helpers/wechat_fixture.mjs";
import { runtimeRealm } from "./helpers/runtime_realm.mjs";
import { createTransport } from "../runtime/js/transport.js";
import { WECHAT_APIS, WECHAT_TYPES } from "../runtime/js/wechat_generated.js";

async function client(t, { platform = "wechat", extend } = {}) {
  const ws = makeWorkspace(t);
  ws.export(platform);
  let fixture;
  const host = ws.host(platform, { extendApi(api) {
    fixture = installWechatFixture(api);
    if (extend) extend(api, fixture);
  } });
  await host.require("game.js").default;
  const engine = host.gameGlobal.__sessionFixture;
  engine.luaRun('"defold-minigame:probe"');
  let nextId = 0;
  const call = (op, method, args = {}) => JSON.parse(engine.luaRun(JSON.stringify({ v: 2, op,
    ...(method ? { method, args } : {}), ...(["request", "subscribe"].includes(op) ? { id: ++nextId } : {}),
  })));
  return { host, fixture, call, poll: () => call("poll").data.items,
    stop: (id) => JSON.parse(engine.luaRun(JSON.stringify({ v: 2, op: "stop", id }))) };
}

test("WeChat generation is current, pins the official source, and refuses unknown or untyped APIs", () => {
  for (const [file, content] of renderWechatFiles()) {
    assert.equal(readFileSync(file, "utf8").replace(/\r\n/g, "\n"), content, file);
  }
  const { entries, inventory, officialApiCount } = collectWechatApi();
  assert.deepEqual(Object.keys(descriptions).sort(), entries.map(({ name }) => name).sort());
  const rawLua = readFileSync(new URL("../minigame/wechat.lua", import.meta.url), "utf8");
  for (const line of rawLua.split(/\r?\n/)) {
    if (line.startsWith("--")) assert.equal(line.split('"').length % 2, 1, "split a literal in " + line);
  }
  const lua = rawLua.replace(/\r?\n-- /g, " ");
  assert.doesNotMatch(lua, /; generated;/);
  const byMethod = new Map([...lua.matchAll(/^--- (.+)\r?\nfunction M\.(\w+)\(/gm)]
    .map(([, docs, method]) => [method, docs]));
  for (const { name, lua: method, op, off } of entries) {
    const docs = byMethod.get(method);
    assert.ok(docs.startsWith(descriptions[name] + " (wx." + name + ")"), name);
    if (off) assert.ok(docs.includes("until off_") && docs.includes("or detach"), name);
    if (op === "command") assert.match(docs, /accepted, err immediately/);
    if (op === "request") assert.match(docs, /callback\(self, data, err\) at most once/);
  }
  assert.match(lua, /wx\.login\) args \{timeout\?: number\} Returns id, err.*callback\(self, data, err\).*data \{code: string\}/);
  const memory = byMethod.get("on_memory_warning");
  assert.match(memory, /off_memory_warning\(self, id\).*level: 5\|10\|15/);
  assert.doesNotMatch(memory, /OUTCOME_UNKNOWN/);
  assert.match(lua, /wx\.setUserCloudStorage\).*KVDataList: array<\{key: string, value: string\}>.*OUTCOME_UNKNOWN/);
  assert.match(lua, /open data context\. \(wx\.getUserCloudStorage\)/);
  assert.match(lua, /scope\.interactedUserInfo\. \(wx\.getRelationFriendList\)/);
  assert.equal(officialApiCount, 387);
  assert.ok(entries.every((entry) => entry.provider === "generated" && entry.service === "wx." + entry.name));
  assert.equal(inventory.length, officialApiCount);
  assert.equal(new Set(inventory.map((entry) => entry.name)).size, officialApiCount);
  assert.ok(inventory.every((entry) => entry.status && (entry.service || entry.reason)));
  const generated = entries.filter((entry) => entry.provider === "generated");
  assert.ok(generated.length > 150);
  assert.equal(new Set(generated.map((entry) => entry.service)).size, generated.length);
  for (const [name, service] of [["login", "wx.login"], ["checkSession", "wx.checkSession"]]) {
    assert.equal(entries.find((entry) => entry.name === name).service, service);
    assert.equal(inventory.find((entry) => entry.name === name).status, "generated");
  }
  assert.equal(entries.find((entry) => entry.name === "getClipboardData").service, "wx.getClipboardData");
  assert.ok(officialApiCount > entries.length);
  assert.equal(entries.find((entry) => entry.name === "getNetworkType").op, "request");
  assert.equal(entries.find((entry) => entry.name === "onMemoryWarning").off, "offMemoryWarning");
});

test("WeChat codegen fails closed when official signatures become unsupported", (t) => {
  const ws = makeWorkspace(t);
  const path = join(ws.root, "wx.d.ts");
  for (const definition of ["missing(): void", "sample(value: any): void", "sample(): any",
    "sample(): string | null", "sample(): { x: string", "sample(): { call: () => void }",
    "sample(a: string): void; sample(a: number): void"]) {
    writeFileSync(path, `declare namespace WechatMinigame { interface Wx { ${definition} } }`);
    assert.throws(() => collectWechatApi(path, [{ name: "sample", group: "fixture" }]),
      /not found|Unsupported|untyped|ownership|overloaded|Invalid official declarations|requires an explicit ABI adapter/);
  }
});

test("event generation requires a single listener argument and no return value for removal", (t) => {
  const file = join(makeWorkspace(t).root, "wx.d.ts");
  for (const off of ["(key: string): void", "(listener: (data: number) => void): number"]) {
    writeFileSync(file, `declare namespace WechatMinigame { interface Wx {
      onSample(listener: (data: number) => void): void
      offSample${off}
    } }`);
    assert.throws(() => collectWechatApi(file, [{ name: "onSample" }]), /matching event cleanup/);
  }
});

test("generated runtime data is compact and excludes documentation metadata", () => {
  const source = readFileSync(new URL("../runtime/js/wechat_generated.js", import.meta.url), "utf8");
  const pretty = JSON.stringify(WECHAT_TYPES, null, 2) + JSON.stringify(WECHAT_APIS, null, 2);
  assert.doesNotMatch(source, /WECHAT_NATIVE_METHODS|createCamera/);
  assert.ok(Buffer.byteLength(source) < Buffer.byteLength(pretty) * 0.65);
  assert.ok(WECHAT_TYPES.length > 0);
  for (const entry of WECHAT_APIS) {
    for (const key of ["lua", "group", "manual", "provider", "expose", "service"]) assert.equal(key in entry, false);
    assert.equal(typeof entry.args, "number");
  }
  assert.match(source, /Copyright/);
});

test("large service inventories remain discoverable within transport response limits", (t) => {
  const host = runtimeRealm(t, "wechat");
  const runtime = host.runtime();
  t.after(() => runtime.dispose());
  const { sessionMethods } = host.require("js/services.js");
  const methods = sessionMethods(runtime, { engineAudio: false, pixelRatio: 1 },
    { backendKind: "off", durable: false, health: {} }, () => {},
    { subpackages: [], toolVersion: loadSupportMatrix().toolVersion, engineVersion: "1.14.2", bootLayout: "main", startTimeoutMs: 100 });
  for (let i = 0; i < 500; i++) methods.set("ext.测试_" + i, { op: "query", call: () => ({}) });
  const bridge = createTransport(methods);
  t.after(() => bridge.close());
  const query = (method, args = {}) => bridge.run(JSON.stringify({ v: 2, op: "query", method, args }));
  const raw = query("runtime.info");
  assert.ok(Buffer.byteLength(raw) <= 4096);
  const info = JSON.parse(raw).data;
  assert.equal(info.capabilitiesTruncated, true);
  const names = [];
  let offset = 0;
  while (offset !== false) {
    const pageRaw = query("runtime.capabilities", { offset });
    assert.ok(Buffer.byteLength(pageRaw) <= 4096);
    const page = JSON.parse(pageRaw).data;
    assert.ok(page.names.length <= 32);
    names.push(...page.names);
    offset = page.nextOffset;
  }
  assert.equal(names.length, info.capabilitiesTotal);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(info.capabilities, names.slice(0, info.capabilities.length));
  assert.ok(names.includes("ext.测试_499"));
  for (const offset of [-1, 0.5, "0"]) {
    assert.equal(JSON.parse(query("runtime.capabilities", { offset })).error.code, "INVALID_ARGUMENT");
  }
});

test("generated positional commands and boolean queries preserve the native signature", async (t) => {
  const calls = [];
  const c = await client(t, { extend(api) {
    api.isPointerLocked = function() { assert.equal(this, api); return false; };
    api.setPreferredFramesPerSecond = function(fps) { assert.equal(this, api); calls.push(fps); };
  } });
  assert.deepEqual(c.call("query", "wx.isPointerLocked"), { ok: true, data: false });
  assert.equal(c.call("command", "wx.setPreferredFramesPerSecond", { fps: "30" }).error.code, "INVALID_ARGUMENT");
  assert.deepEqual(calls, []);
  assert.ok(c.call("command", "wx.setPreferredFramesPerSecond", { fps: 30 }).ok);
  assert.deepEqual(calls, [30]);
});

test("game support excludes untyped query data and event reporting accepts only flat metrics", async (t) => {
  const calls = [];
  const c = await client(t, { extend(api) {
    api.openCustomerServiceConversation = ({ sessionFrom, success }) => {
      assert.equal(sessionFrom, "island");
      success({ path: "game", query: { ignored: true } });
    };
    api.reportEvent = (name, fields) => calls.push([name, { ...fields }]);
  } });
  assert.ok(c.call("request", "wx.openCustomerServiceConversation", { sessionFrom: "island" }).ok);
  assert.deepEqual(c.poll()[0].data, { path: "game" });
  const report = data => c.call("command", "wx.reportEvent", { eventId: "round", data });
  assert.equal(report({ extra: { nested: 1 } }).error.code, "INVALID_ARGUMENT");
  const stats = { stage: 2, won: false, world: "ocean" };
  assert.ok(report(stats).ok);
  assert.deepEqual(calls, [["round", stats]]);
});

test("login uses the generated official options and code result without legacy mode or loggedIn", async (t) => {
  const timeouts = [];
  const c = await client(t, { extend(api) {
    api.login = (args) => { timeouts.push(args.timeout); args.success({ code: "fixture" }); };
  } });
  for (const timeout of [false, {}, "1000"]) {
    assert.equal(c.call("request", "wx.login", { timeout }).error.code, "INVALID_ARGUMENT");
  }
  assert.deepEqual(timeouts, []);
  assert.ok(c.call("request", "wx.login", { timeout: 1000 }).ok);
  assert.deepEqual(c.poll()[0].data, { code: "fixture" });
  assert.deepEqual(timeouts, [1000]);
  assert.equal(c.call("request", "account.login", { mode: "silent" }).error.code, "UNSUPPORTED");
  assert.equal(c.call("request", "wx.login", { mode: "silent" }).error.code, "INVALID_ARGUMENT");
});

test("login requires a nonblank code on callback and Promise success", async (t) => {
  let result;
  const c = await client(t, { extend(api) {
    api.login = ({ success }) => {
      if (!result) success({});
      return Promise.resolve(result);
    };
  } });
  for (result of [null, {}, { code: "" }, { code: "   " }, { code: 42 }]) {
    assert.ok(c.call("request", "wx.login").ok);
    await c.host.settle();
    assert.deepEqual(c.poll().map(item => item.error?.code), ["HOST_ERROR"]);
  }
});

test("WeChat generation keeps domain ownership boundaries and forbids service aliases", () => {
  for (const name of ["getStorageSync", "createRewardedVideoAd", "requestMidasPayment", "onShow", "onTouchStart"]) {
    assert.throws(() => collectWechatApi(undefined, [{ name, group: "fixture" }]), /requires|require|owned|ownership|Payments|storage/);
  }
  assert.throws(() => collectWechatApi(undefined, [{ name: "getClipboardData", service: "ui.get_clipboard" }]), /must use wx/);
});

test("session registration rejects duplicate names across generated and hand-written services", (t) => {
  const host = runtimeRealm(t, "wechat");
  const runtime = host.runtime();
  t.after(() => runtime.dispose());
  const { sessionMethods } = host.require("js/services.js");
  const { registerWechat } = host.require("js/wechat.js");
  const methods = sessionMethods(runtime, {}, {}, () => {}, { subpackages: [] });
  const original = methods.get("runtime.info");
  assert.throws(() => methods.set("runtime.info", {}), /Duplicate service registration/);
  assert.equal(methods.get("runtime.info"), original);
  const size = methods.size;
  assert.throws(() => registerWechat(methods, runtime), /Duplicate service registration/);
  assert.equal(methods.size, size);
});

test("WeChat generated basics own wx service names and remove legacy forwarding handlers", async (t) => {
  const calls = [];
  const c = await client(t, { extend(api) {
    api.showToast = function(args) { assert.equal(this, api); calls.push(args.title); args.success({}); };
  } });
  const capabilities = c.call("query", "runtime.info").data.capabilities;
  assert.equal(capabilities.filter((name) => name === "wx.showToast").length, 1);
  assert.equal(capabilities.includes("ui.show_toast"), false);
  assert.ok(c.call("request", "wx.showToast", { title: "one" }).ok);
  assert.deepEqual(c.poll().map((item) => item.ok), [true]);
  assert.deepEqual(calls, ["one"]);
  assert.equal(c.call("request", "ui.show_toast", { title: "duplicate" }).error.code, "UNSUPPORTED");
  assert.deepEqual(calls, ["one"]);
});

test("WeChat queries preserve false/zero and strip undeclared host data without losing the receiver", async (t) => {
  const c = await client(t, { extend(_, fixture) { fixture.responses.getDeviceInfo.privateToken = "hidden"; } });
  const result = c.call("query", "wx.getDeviceInfo");
  assert.deepEqual(result, { ok: true, data: { benchmarkLevel: 0, model: "fixture", platform: "devtools" } });
  assert.deepEqual(c.call("query", "wx.getBatteryInfoSync").data, { isCharging: false, level: 0 });
  assert.equal(c.call("query", "wx.getDeviceInfo", { unexpected: true }).error.code, "INVALID_ARGUMENT");
  assert.equal(c.call("query", "wx.getStorageSync", { key: "any" }).error.code, "UNSUPPORTED");
  assert.equal(c.call("query", "wx.getFileSystemManager").error.code, "UNSUPPORTED");
});

test("WeChat DevTools numeric memorySize follows the string contract only for getDeviceInfo", async (t) => {
  const c = await client(t);
  const device = c.fixture.responses.getDeviceInfo;
  Object.defineProperty(device, "private", { enumerable: true, get() { throw new Error("private"); } });
  for (const value of [0, 4096, "8192"]) {
    device.memorySize = value;
    assert.deepEqual(c.call("query", "wx.getDeviceInfo").data, {
      benchmarkLevel: 0, model: "fixture", platform: "devtools", memorySize: String(value),
    });
    assert.equal(device.memorySize, value);
  }
  for (const value of [false, {}, Infinity]) {
    device.memorySize = value;
    assert.equal(c.call("query", "wx.getDeviceInfo").error.code, "HOST_ERROR");
  }
  device.memorySize = 4096;
  device.model = 1;
  assert.equal(c.call("query", "wx.getDeviceInfo").error.code, "HOST_ERROR");
});

test("WeChat requests validate official fields before side effects and settle callback/Promise exactly once", async (t) => {
  const c = await client(t);
  for (const args of [{}, { scope: 2 }, { scope: "scope.record", success: {} }]) {
    assert.equal(c.call("request", "wx.authorize", args).error.code, "INVALID_ARGUMENT");
  }
  assert.equal(c.fixture.calls.includes("authorize"), false);
  assert.ok(c.call("request", "wx.getNetworkType").ok);
  await c.host.settle();
  assert.deepEqual(c.poll().map((item) => item.data), [{ networkType: "wifi", signalStrength: 0 }]);
  assert.deepEqual(c.poll(), []);
  assert.ok(c.call("request", "wx.getSetting").ok);
  assert.deepEqual(c.poll()[0].data, { authSetting: { "scope.record": false }, subscriptionsSetting: { mainSwitch: false } });
});

test("system subscription replies retain dynamic choices and exclude host metadata", async (t) => {
  const c = await client(t, { extend(api) {
    api.requestSubscribeSystemMessage = ({ success }) => success({
      SYS_MSG_TYPE_INTERACTIVE: "accept", SYS_MSG_TYPE_RANK: "reject", SYS_MSG_TYPE_WHATS_NEW: "ban",
      errMsg: "host internal message", errno: 0,
    });
    api.requestSubscribeMessage = ({ success }) => success({
      template_one: "accept", template_two: "filter", errMsg: "host internal message", errno: 0,
    });
  } });
  assert.ok(c.call("request", "wx.requestSubscribeSystemMessage", { msgTypeList: ["SYS_MSG_TYPE_INTERACTIVE"] }).ok);
  assert.deepEqual(c.poll()[0].data, {
    SYS_MSG_TYPE_INTERACTIVE: "accept", SYS_MSG_TYPE_RANK: "reject", SYS_MSG_TYPE_WHATS_NEW: "ban",
  });
  assert.ok(c.call("request", "wx.requestSubscribeMessage", { tmplIds: ["template_one"] }).ok);
  assert.deepEqual(c.poll()[0].data, { template_one: "accept", template_two: "filter" });
});

test("Promise rejection events project a bounded reason and retain listener ownership", async (t) => {
  let listener, removed = 0;
  const c = await client(t, { extend(api) {
    api.onUnhandledRejection = (callback) => { listener = callback; };
    api.offUnhandledRejection = (callback) => { assert.equal(callback, listener); removed++; };
  } });
  assert.ok(c.call("subscribe", "wx.onUnhandledRejection").ok);
  const unreadable = Object.defineProperty({}, "message", { get() { throw new Error("getter"); } });
  const cycle = {}; cycle.reason = cycle;
  for (const [reason, expected] of [[new Error("fixture failure"), "fixture failure"],
    ["plain", "plain"], [false, "false"], [0, "0"], [cycle, "Unknown rejection"],
    [unreadable, "Unknown rejection"], ["😀".repeat(10000), "😀".repeat(512)]]) {
    listener({ reason, promise: Promise.resolve(), secret: "not copied" });
    const [event] = c.poll();
    assert.equal(event.kind, "event");
    assert.deepEqual(event.data, { reason: expected });
    assert.equal(removed, 0);
  }
  c.stop(1);
  assert.equal(removed, 1);
  listener({ reason: new Error("late"), promise: Promise.resolve() });
  assert.deepEqual(c.poll(), []);
});

test("native account and UI contracts have no hand-written WeChat service duplicates", async (t) => {
  const c = await client(t, { extend(api) {
    api.login = ({ success }) => success({ code: "code", loggedIn: true, errMsg: "hidden" });
    api.checkSession = ({ success, fail }) => { success({ errMsg: "hidden" }); fail({ errMsg: "late" }); };
  } });
  assert.ok(c.call("request", "wx.login").ok);
  assert.deepEqual(c.poll()[0].data, { code: "code" });
  assert.ok(c.call("request", "wx.checkSession").ok);
  assert.deepEqual(c.poll().map((item) => item.data), [{}]);
  for (const [op, name] of [["request", "account.login"], ["request", "account.check_session"],
    ["request", "ui.show_toast"], ["request", "ui.show_modal"], ["request", "ui.vibrate_short"],
    ["request", "club.data"], ["query", "system.menu_rect"], ["query", "system.info"],
    ["query", "system.safe_area"], ["request", "system.exit"], ["query", "ext.level"]]) {
    assert.equal(c.call(op, name).error.code, "UNSUPPORTED", name);
  }
  for (const platform of ["douyin", "tiktok"]) {
    let sideEffects = 0;
    const other = await client(t, { platform, extend(api) {
      for (const name of ["login", "checkSession", "showToast", "requestGamePayment", "requestMidasPayment", "pay"]) {
        api[name] = () => { sideEffects++; };
      }
    } });
    for (const name of ["login", "checkSession", "showToast", "requestMidasPayment"]) {
      assert.equal(other.call("request", "wx." + name).error.code, "UNSUPPORTED");
    }
    assert.equal(sideEffects, 0);
  }
});

test("WeChat cloud wrappers enforce nested types, normalize declared empty arrays and preserve size limits", async (t) => {
  const c = await client(t);
  const set = (args) => c.call("request", "wx.setUserCloudStorage", args);
  assert.equal(set({ KVDataList: [{ key: "test", value: 1 }] }).error.code, "INVALID_ARGUMENT");
  assert.equal(c.fixture.calls.includes("setUserCloudStorage"), false);
  assert.ok(set({ KVDataList: [{ key: "test", value: "data" }] }).ok);
  c.poll();
  assert.ok(c.call("request", "wx.getUserCloudStorage", { keyList: ["test"] }).ok);
  assert.deepEqual(c.poll()[0].data.KVDataList, [{ key: "test", value: "data" }]);
  assert.ok(c.call("request", "wx.getUserCloudStorage", { keyList: {} }).ok);
  assert.deepEqual(c.poll()[0].data.KVDataList, []);
  c.fixture.cloud.set("large", "x".repeat(5000));
  assert.ok(c.call("request", "wx.getUserCloudStorage", { keyList: ["large"] }).ok);
  assert.equal(c.poll()[0].error.code, "TOO_LARGE");
});

test("WeChat subscriptions own the exact listener, reject bad event types and ignore stale callbacks", async (t) => {
  const c = await client(t);
  assert.ok(c.call("subscribe", "wx.onNetworkStatusChange").ok);
  const id = 1;
  const stale = [...c.fixture.events.get("NetworkStatusChange")][0];
  c.fixture.emit("NetworkStatusChange", { isConnected: false, networkType: "none", privateField: "hidden" });
  assert.deepEqual(c.poll()[0].data, { isConnected: false, networkType: "none" });
  c.stop(id);
  assert.equal(c.fixture.events.get("NetworkStatusChange").size, 0);
  stale({ isConnected: true, networkType: "wifi" });
  assert.deepEqual(c.poll(), []);
  assert.ok(c.call("subscribe", "wx.onMemoryWarning").ok);
  c.fixture.emit("MemoryWarning", { level: 999 });
  assert.equal(c.poll()[0].error.code, "HOST_ERROR");
  assert.equal(c.fixture.events.get("MemoryWarning").size, 0);
});

test("WeChat capability registration requires native methods and matching event cleanup", async (t) => {
  const c = await client(t, { extend(api) { delete api.getBatteryInfo; delete api.offNetworkStatusChange; } });
  const info = c.call("query", "runtime.info").data;
  assert.equal(info.capabilities.includes("wx.getBatteryInfo"), false);
  assert.equal(info.capabilities.includes("wx.onNetworkStatusChange"), false);
  assert.equal(c.call("subscribe", "wx.onNetworkStatusChange").error.code, "UNSUPPORTED");
  assert.equal(c.fixture.events.get("NetworkStatusChange").size, 0);
  for (const platform of ["douyin", "tiktok"]) {
    const other = await client(t, { platform });
    other.call("query", "runtime.info");
    const before = other.fixture.calls.length;
    assert.equal(other.call("query", "wx.getDeviceInfo").error.code, "UNSUPPORTED");
    assert.equal(other.fixture.calls.length, before);
  }
});

test("WeChat event setup failure unregisters a partially installed native callback", async (t) => {
  const c = await client(t, { extend(api) {
    const on = api.onNetworkStatusChange;
    api.onNetworkStatusChange = function(callback) { on.call(this, callback); throw new Error("setup failed"); };
  } });
  assert.equal(c.call("subscribe", "wx.onNetworkStatusChange").error.code, "HOST_ERROR");
  assert.equal(c.fixture.events.get("NetworkStatusChange").size, 0);
  assert.deepEqual(c.poll(), []);
});

test("WeChat callback-only requests stop delivery and time out without retrying native actions", async (t) => {
  const options = [];
  const writes = [];
  const c = await client(t, { extend(api) {
    api.getNetworkType = (args) => { options.push(args); };
    api.setUserCloudStorage = (args) => { writes.push(args); };
  } });
  let timeout;
  const setTimer = c.host.global.setTimeout;
  c.host.global.setTimeout = (fn, ms) => ms === 30000 ? (timeout = fn, 1) : setTimer(fn, ms);
  assert.ok(c.call("request", "wx.getNetworkType").ok);
  c.stop(1);
  options[0].success({ networkType: "wifi" });
  assert.deepEqual(c.poll(), []);
  assert.ok(c.call("request", "wx.getNetworkType").ok);
  timeout();
  assert.equal(c.poll()[0].error.code, "TIMEOUT");
  options[1].success({ networkType: "wifi" });
  assert.deepEqual(c.poll(), []);
  assert.equal(options.length, 2);
  assert.ok(c.call("request", "wx.setUserCloudStorage", { KVDataList: [{ key: "test", value: "value" }] }).ok);
  timeout();
  assert.equal(c.poll()[0].error.code, "OUTCOME_UNKNOWN");
  writes[0].success({});
  assert.deepEqual(c.poll(), []);
  assert.equal(writes.length, 1);
});
