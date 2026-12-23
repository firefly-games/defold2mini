import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { runtimeRealm } from "./helpers/runtime_realm.mjs";
import { PLATFORMS, makeWorkspace } from "./helpers/workspace.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));

test("the engine mixer gets a Web Audio context on WeChat and Douyin", async (t) => {
  const workspace = makeWorkspace(t);
  for (const [platform, hostCall] of [["wechat", "createWebAudioContext"], ["douyin", "getAudioContext"]]) {
    const host = await workspace.run(platform);
    assert.equal(host.adapter.engineAudio, true);
    assert.equal(host.engine.audio.available, true);
    assert.equal(host.engine.audio.sampleRate, 48000);
    assert.equal(host.count(hostCall), 1);

    // One mixed block: createBuffer + copyToChannel + createBufferSource + start.
    // The simulated AudioBuffer has no copyToChannel; the adapter supplies it.
    host.engine.queueAudio(512);
    host.engine.queueAudio(512);
    assert.equal(host.state.audioContexts[0].buffers, 2);
    assert.equal(host.state.audioContexts[0].sources, 2);
    assert.deepEqual(host.errors(), []);
  }
});

test("the engine mixer is suspended in the background and resumed in the foreground", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("wechat");
  const audio = host.state.audioContexts[0];
  await host.engine.audioContext.resume();
  assert.equal(audio.state, "running");
  host.hide();
  await host.settle(1);
  assert.equal(audio.state, "suspended");
  host.show();
  await host.settle(1);
  assert.equal(audio.state, "running");
  assert.deepEqual(plain(host.engine.audio.changes), ["running", "suspended", "running"], "the engine is told about each change");
});

test("audio interruption suspends the engine mixer even without onHide and coordinates with visibility", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("wechat");
  const audio = host.state.audioContexts[0];
  await host.engine.audioContext.resume();
  assert.equal(audio.state, "running");

  // Android interactive rewarded video ads may fire audio interruption without onHide.
  host.audioInterruptBegin();
  await host.settle(1);
  assert.equal(audio.state, "suspended");
  host.audioInterruptEnd();
  await host.settle(1);
  assert.equal(audio.state, "running");

  // Returning to foreground while audio is still interrupted waits for audioInterruptEnd.
  host.audioInterruptBegin();
  host.hide();
  await host.settle(1);
  host.show();
  await host.settle(1);
  assert.equal(audio.state, "suspended");
  host.audioInterruptEnd();
  await host.settle(1);
  assert.equal(audio.state, "running");

  // Ending an interruption while hidden waits for onShow.
  host.hide();
  host.audioInterruptBegin();
  await host.settle(1);
  host.audioInterruptEnd();
  await host.settle(1);
  assert.equal(audio.state, "suspended");
  host.show();
  await host.settle(1);
  assert.equal(audio.state, "running");
});

test("on TikTok the engine mixer stays off by default, even though the host has Web Audio", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("tiktok");
  assert.equal(host.adapter.engineAudio, false);
  assert.deepEqual(plain(host.engine.audio), { available: false }, "the engine finds no AudioContext and runs silently");
  assert.equal(host.count("createWebAudioContext"), 0);
  assert.equal(host.bridge.handshake().engineAudio, false, "Lua can ask and fall back to inner_audio()");
  host.frame(3);
  assert.equal(host.engine.frames, 3);
});

test("--engine-audio on enables the mixer on TikTok, and off disables it elsewhere", async (t) => {
  const workspace = makeWorkspace(t);
  const on = await workspace.run("tiktok", { exportOptions: { engineAudio: "on" } });
  assert.equal(on.engine.audio.available, true);
  const off = await workspace.run("wechat", { exportOptions: { engineAudio: "off" } });
  assert.deepEqual(plain(off.engine.audio), { available: false });
  assert.equal(off.count("createWebAudioContext"), 0);
});

test("a host without Web Audio leaves the engine silent instead of failing", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("douyin", { hostOptions: { webAudio: false }, exportOptions: { engineAudio: "on" } });
  assert.equal(host.adapter.engineAudio, false);
  assert.deepEqual(plain(host.engine.audio), { available: false });
  assert.equal(host.loader.state, "running");
});

test("http.request goes through the host's request API", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("wechat");
  host.onRequest((options) => {
    assert.equal(options.url, "https://api.example.test/score");
    assert.equal(options.method, "GET");
    assert.equal(options.responseType, "arraybuffer");
    return { statusCode: 200, header: { "Content-Type": "application/json", "X-Rank": "3" }, data: Buffer.from('{"score":42}') };
  });
  const reply = await new Promise((resolve) => host.engine.http("GET", "https://api.example.test/score", null, resolve));
  assert.equal(reply.status, 200);
  assert.equal(Buffer.from(reply.body).toString("utf8"), '{"score":42}');
  assert.equal(reply.headers, "content-type: application/json\nx-rank: 3\n");
});

test("a request body is sent as an exact ArrayBuffer, not as a view into the engine heap", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("douyin");
  let received = null;
  host.onRequest((options) => { received = options; return { statusCode: 204, data: Buffer.alloc(0) }; });
  // Like HEAPU8.subarray(ptr, ptr + length): a small view into a large buffer.
  const heap = host.evaluate("new Uint8Array(4096)");
  heap.set([9, 8, 7], 100);
  const reply = await new Promise((resolve) => host.engine.http("POST", "https://api.example.test/save", heap.subarray(100, 103), resolve));
  assert.equal(reply.status, 204);
  assert.equal(received.method, "POST");
  assert.equal(received.data.byteLength, 3);
  assert.deepEqual([...new Uint8Array(received.data)], [9, 8, 7]);
});

test("a failed request reports status 0, as the engine expects for a network error", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("tiktok");
  const reply = await new Promise((resolve) => host.engine.http("GET", "https://offline.example.test/", null, resolve));
  assert.deepEqual(plain(reply), { status: 0 });
});

test("html5.run reaches the bridge through the engine's own evaluation call", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("wechat");
  const expression = host.require("js/bridge.js").HANDSHAKE_EXPRESSION;
  const info = host.lua(expression);
  assert.equal(info.brand, "defold-mini-game-bridge");
  assert.equal(info.platform, "wechat");
  assert.equal(info.persistence, "fs");
  assert.equal(info.engineAudio, true);
  assert.equal(info.toolVersion, "0.2.0");

  assert.deepEqual(host.lua({ op: "sync", api: "setStorageSync", args: ["k", "v"] }), { ok: true });
  assert.equal(host.storage.get("k"), "v");
  host.lua({ op: "call", api: "login", id: 1 });
  await host.settle();
  assert.deepEqual(host.lua({ op: "poll" }), [{ id: 1, ok: true, data: { errMsg: "login:ok", code: "wechat-login-code" } }]);
  assert.equal(host.lua({ op: "poll" }), "");
});

test("JavaScript passed to html5.run fails the way the engine reports a script error", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("douyin");
  const reply = host.lua("document.title");
  assert.match(reply.thrown, /cannot evaluate JavaScript in a mini game/);
  assert.equal(host.engine.lastRunSuccess, 0);
  assert.equal(host.loader.state, "running");
});

test("the bridge is published for the developer-tool console", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("tiktok");
  assert.equal(host.gameGlobal.DefoldMiniGameBridge, host.bridge);
  assert.equal(host.gameGlobal.__defoldMiniGameLoader.state, "running");
  assert.equal(host.bridge.handshake().persistence, "storage");
});

for (const platform of PLATFORMS) {
  test(`a subpackage of the game is announced, loads on request, and only then has its files (${platform})`, async (t) => {
    const workspace = makeWorkspace(t);
    const levels = join(workspace.root, "levels");
    mkdirSync(levels);
    writeFileSync(join(levels, "map.json"), '{"rooms":3}');
    const host = await workspace.run(platform, { exportOptions: { subpackages: [{ name: "levels", dir: levels }] } });

    // The Lua module learns at the handshake which subpackages it may ask for.
    const info = host.lua(host.require("js/bridge.js").HANDSHAKE_EXPRESSION);
    assert.deepEqual(info.subpackages, ["levels"]);

    // Starting the game downloads the engine and nothing else.
    assert.deepEqual(host.calls.get("loadSubpackage"), [["engine"]]);
    const fileSystem = host.api.getFileSystemManager();
    assert.throws(() => fileSystem.readFileSync("levels/map.json", "utf8"), /subpackage 'levels' is not loaded/);

    // What minigame.load_subpackage() sends.
    host.lua({ op: "call", api: "loadSubpackage", args: { name: "levels" }, id: "c1:1", handle: "c1:h1" });
    host.lua({ op: "listen", handle: "c1:h1", event: "onProgressUpdate", id: "c1:2" });
    await host.settle();
    const events = host.lua({ op: "poll", client: "c1" });
    assert.ok(events.some((event) => event.id === "c1:2" && event.data.progress === 100), JSON.stringify(events));
    assert.ok(events.some((event) => event.id === "c1:1" && event.ok === true), JSON.stringify(events));
    assert.equal(fileSystem.readFileSync("levels/map.json", "utf8"), '{"rooms":3}');

    // A name game.json does not declare is refused by the host, and the game hears why.
    host.lua({ op: "call", api: "loadSubpackage", args: { name: "bonus" }, id: "c1:3", handle: "c1:h2" });
    await host.settle();
    const refused = host.lua({ op: "poll", client: "c1" }).find((event) => event.id === "c1:3");
    assert.equal(refused.ok, false);
    assert.match(refused.error, /'bonus' is not declared in game\.json/);
    assert.equal(host.crashed, null);
  });
}

test("adapter fallback crypto fills every byte of multi-byte TypedArrays", (t) => {
  const host = runtimeRealm(t, "wechat");
  const { adapter } = host.require("adapter.js");
  const words = host.evaluate("new Uint32Array(32)");
  adapter.crypto.getRandomValues(words);
  // With 32 random 32-bit words, at least one must have non-zero upper bytes (> 0xff).
  assert.ok([...words].some((word) => word > 0xff), "upper bytes of Uint32Array are filled");
  // A sub-view only mutates its own slice and respects byteOffset.
  const buffer = host.evaluate("new Uint8Array(16)");
  const slice = host.evaluate("((b) => new Uint16Array(b.buffer, 4, 4))")(buffer);
  adapter.crypto.getRandomValues(slice);
  assert.deepEqual([...buffer.subarray(0, 4)], [0, 0, 0, 0]);
  assert.deepEqual([...buffer.subarray(12, 16)], [0, 0, 0, 0]);
  assert.throws(() => adapter.crypto.getRandomValues({}), { name: "TypeError", message: /integer TypedArray/ });
  assert.throws(() => adapter.crypto.getRandomValues(host.evaluate("new Float32Array(4)")), { name: "TypeError", message: /integer TypedArray/ });
  assert.throws(() => adapter.crypto.getRandomValues(host.evaluate("new DataView(new ArrayBuffer(8))")), { name: "TypeError", message: /integer TypedArray/ });
});

test("adapter XMLHttpRequest resets state on reuse and deduplicates header casing", async (t) => {
  const host = runtimeRealm(t, "wechat");
  const { adapter } = host.require("adapter.js");
  const seen = [];
  host.onRequest((options) => {
    seen.push({ url: options.url, header: { ...options.header } });
    return { statusCode: 200, data: `ok:${seen.length}` };
  });

  const xhr = new adapter.XMLHttpRequest();
  const send = (url, headers) => new Promise((resolve) => {
    xhr.onload = () => resolve(xhr.responseText);
    xhr.open("POST", url);
    for (const [k, v] of headers) xhr.setRequestHeader(k, v);
    xhr.send("body");
  });

  assert.equal(await send("https://example.test/1", [["content-type", "text/plain"], ["Content-Type", "application/json"]]), "ok:1");
  assert.equal(await send("https://example.test/2", [["X-Trace", "2"]]), "ok:2");
  assert.deepEqual(seen[0].header, { "Content-Type": "application/json" });
  assert.deepEqual(seen[1].header, { "X-Trace": "2" }, "headers from the previous request are cleared on open()");
});

test("reopening an in-flight XMLHttpRequest aborts the previous task and ignores stale callbacks", (t) => {
  const host = runtimeRealm(t, "wechat");
  const pending = [];
  let aborted = 0;
  host.api.request = (options) => {
    pending.push(options);
    return { abort() { aborted += 1; } };
  };
  const { adapter } = host.require("adapter.js");
  const xhr = new adapter.XMLHttpRequest();
  const responses = [];
  xhr.onload = () => responses.push(xhr.responseText);

  xhr.open("GET", "https://example.test/first");
  xhr.send();
  xhr.open("GET", "https://example.test/second");
  xhr.send();
  assert.equal(aborted, 1, "reopening aborts the in-flight request");

  // Even if the host still invokes the old callback, it must not touch the new request.
  pending[0].success({ statusCode: 200, data: "stale" });
  assert.deepEqual(responses, []);
  pending[1].success({ statusCode: 200, data: "fresh" });
  assert.deepEqual(responses, ["fresh"]);
});

test("adapter WebSocket validates connectSocket task and isolates listener errors", (t) => {
  const host = runtimeRealm(t, "wechat");
  let handlers = {};
  host.api.connectSocket = () => null;
  const { adapter } = host.require("adapter.js");
  assert.throws(() => new adapter.WebSocket("wss://example.test"), /did not return a socket task/);

  host.api.connectSocket = () => ({
    onOpen(fn) { handlers.open = fn; },
    onMessage(fn) { handlers.message = fn; },
    onError(fn) { handlers.error = fn; },
    onClose(fn) { handlers.close = fn; },
    send() {},
    close() {},
  });
  const ws = new adapter.WebSocket("wss://example.test");
  const received = [];
  ws.addEventListener("message", () => { throw new Error("boom"); });
  ws.addEventListener("message", (event) => received.push(event.data));
  handlers.open();
  handlers.message({ data: "hello" });
  assert.deepEqual(received, ["hello"]);
});

test("adapter WebGLRenderingContext only matches WebGL 1 contexts", (t) => {
  const host = runtimeRealm(t, "wechat");
  const { adapter } = host.require("adapter.js");
  const gl1 = { getParameter() { return null; } };
  const gl2 = { getParameter() { return null; }, createVertexArray() {}, texStorage2D() {} };
  const ctx2d = { fillRect() {}, drawImage() {} };

  assert.equal(gl1 instanceof adapter.WebGLRenderingContext, true);
  assert.equal(gl1 instanceof adapter.WebGL2RenderingContext, false);
  assert.equal(gl2 instanceof adapter.WebGLRenderingContext, false);
  assert.equal(gl2 instanceof adapter.WebGL2RenderingContext, true);
  assert.equal(ctx2d instanceof adapter.WebGLRenderingContext, false);
  assert.equal(({}) instanceof adapter.WebGLRenderingContext, false);
});
