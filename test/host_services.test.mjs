import assert from "node:assert/strict";
import test from "node:test";

import { runtimeRealm } from "./helpers/runtime_realm.mjs";
import { makeWorkspace } from "./helpers/workspace.mjs";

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

test("WeChat Web Audio fallback capability uses the same bound factory as the mixer", async (t) => {
  const host = await makeWorkspace(t).run("wechat", { hostOptions: { extendApi(api) {
    api.getAudioContext = api.createWebAudioContext;
    delete api.createWebAudioContext;
  } } });
  assert.equal(host.adapter.engineAudio, true);
  assert.equal(host.engine.audio.available, true);
  assert.equal(host.state.audioContexts.length, 1);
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

test("engine retries and late contexts cannot restart the mixer while the host has paused it", async (t) => {
  const host = await makeWorkspace(t).run("wechat");
  const context = host.engine.audioContext;
  await context.resume();
  host.hide();
  await context.resume();
  assert.equal(context.state, "suspended");
  const late = new host.adapter.AudioContext();
  await late.resume();
  assert.equal(late.state, "suspended");
  host.show();
  await host.settle(1);
  assert.deepEqual([context.state, late.state], ["running", "running"]);
  host.audioInterruptBegin();
  await context.resume();
  assert.equal(context.state, "suspended");
  host.audioInterruptEnd();
  await host.settle(1);
  assert.equal(context.state, "running");
});

test("late audio completion cannot reverse a more recent hide or show", async (t) => {
  const host = await makeWorkspace(t).run("wechat");
  const context = host.engine.audioContext;
  const native = host.state.audioContexts[0];
  let finish;
  function delayNext(method) {
    const invoke = native[method].bind(native);
    native[method] = () => new Promise((resolve) => {
      native[method] = invoke;
      finish = () => resolve(invoke());
    });
  }
  delayNext("resume");
  const pending = context.resume();
  host.hide();
  finish();
  await pending;
  assert.equal(context.state, "suspended");
  host.show();
  await host.settle(1);
  delayNext("suspend");
  host.hide();
  host.show();
  finish();
  await host.settle(1);
  assert.equal(context.state, "running");
});

test("a late resume does not issue a second suspend while the first one is pending", async (t) => {
  const host = await makeWorkspace(t).run("wechat");
  const context = host.engine.audioContext;
  const native = host.state.audioContexts[0];
  const resume = native.resume.bind(native);
  const suspend = native.suspend.bind(native);
  let finishResume, finishSuspend, suspends = 0;
  native.resume = () => new Promise((resolve) => { finishResume = () => resolve(resume()); });
  native.suspend = () => {
    suspends++;
    return new Promise((resolve) => { finishSuspend = () => resolve(suspend()); });
  };
  const first = context.resume();
  host.hide();
  finishResume();
  await host.settle(1);
  assert.equal(suspends, 1);
  finishSuspend();
  await first;
  assert.equal(context.state, "suspended");
  native.suspend = suspend;
  native.resume = resume;
  host.show();
  await host.settle(1);
  assert.equal(context.state, "running");
});

test("a pending suspend can change state before a late resume and acknowledge it afterwards", async (t) => {
  const host = await makeWorkspace(t).run("wechat");
  const context = host.engine.audioContext;
  const native = host.state.audioContexts[0];
  const resume = native.resume.bind(native);
  const suspend = native.suspend.bind(native);
  let finishResume, acknowledge;
  native.resume = () => new Promise((resolve) => { finishResume = () => resolve(resume()); });
  native.suspend = () => {
    suspend();
    native.suspend = suspend;
    return new Promise((resolve) => { acknowledge = resolve; });
  };
  const first = context.resume();
  host.hide();
  finishResume();
  await first;
  acknowledge();
  await host.settle(1);
  assert.equal(context.state, "suspended");
});

test("a rejected resume allows retry and a late success after close cannot restart the mixer", async (t) => {
  const host = await makeWorkspace(t).run("wechat");
  const context = host.engine.audioContext;
  const native = host.state.audioContexts[0];
  const resume = native.resume.bind(native);
  native.resume = () => Promise.reject(new Error("blocked"));
  await assert.rejects(context.resume(), /blocked/);
  native.resume = resume;
  await context.resume();
  assert.equal(context.state, "running");
  let finishResume;
  native.resume = () => new Promise((resolve) => { finishResume = () => resolve(resume()); });
  const pending = context.resume();
  host.hide();
  await context.close();
  let calls = 0;
  native.suspend = () => { calls++; };
  finishResume();
  await pending;
  assert.equal(calls, 0);
  assert.equal(context.state, "closed");
});

test("audio interruption suspends the engine mixer without latching against missed end events", async (t) => {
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

  // If the host drops onAudioInterruptionEnd, returning to foreground via onShow still recovers audio.
  host.audioInterruptBegin();
  host.hide();
  await host.settle(1);
  assert.equal(audio.state, "suspended");
  host.show();
  await host.settle(1);
  assert.equal(audio.state, "running");

  // Ending an interruption while hidden does not resume audio in the background; onShow resumes it.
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
  assert.equal(host.info().engineAudio, false, "Lua can ask and fall back to create_audio()");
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
  const info = host.info();
  assert.equal(info.platform, "wechat");
  assert.equal(info.storage.backend, "fs");
  assert.equal(info.engineAudio, true);
});

test("JavaScript passed to html5.run fails the way the engine reports a script error", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("douyin");
  const reply = host.lua("document.title");
  assert.match(reply.thrown, /Expected ABI 2 probe/);
  assert.equal(host.engine.lastRunSuccess, 0);
  assert.equal(host.loader.state, "running");
});

test("the bridge stays private on the host", async (t) => {
  const workspace = makeWorkspace(t);
  const host = await workspace.run("tiktok");
  assert.equal(host.gameGlobal.DefoldMiniGameBridge, undefined);
  assert.equal(host.gameGlobal.__defoldMiniGameLoader, undefined);
  assert.equal(host.info().storage.backend, "storage");
});


test("adapter fallback crypto fills every byte of multi-byte TypedArrays", (t) => {
  const host = runtimeRealm(t, "wechat");
  const adapter = host.environment();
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
  const adapter = host.environment();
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
  const adapter = host.environment();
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
  const adapter = host.environment();
  assert.throws(() => new adapter.WebSocket("wss://example.test"), /did not return a socket task/);

  host.api.connectSocket = () => ({
    onOpen(fn) { handlers.open = fn; },
    onMessage(fn) { handlers.message = fn; },
    onError(fn) { handlers.error = fn; },
    onClose(fn) { handlers.close = fn; },
    send() {},
    close() {},
  });
  const ws = new (host.environment().WebSocket)("wss://example.test");
  const received = [];
  ws.addEventListener("message", () => { throw new Error("boom"); });
  ws.addEventListener("message", (event) => received.push(event.data));
  handlers.open();
  handlers.message({ data: "hello" });
  assert.deepEqual(received, ["hello"]);
});

test("adapter WebGLRenderingContext only matches WebGL 1 contexts", (t) => {
  const host = runtimeRealm(t, "wechat");
  const adapter = host.environment();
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

test("Web Audio close unlinks callbacks once and ignores late state changes", async (t) => {
  const host = await makeWorkspace(t).run("wechat");
  const context = host.engine.audioContext;
  const native = host.state.audioContexts[0];
  const late = native.onstatechange;
  let count = 0;
  native.close = () => { count++; };
  const states = [];
  context.onstatechange = () => states.push(context.state);
  await Promise.all([context.close(), context.close()]);
  assert.equal(count, 1);
  assert.equal(native.onstatechange, null);
  native.state = "running";
  late();
  host.show();
  assert.deepEqual(states, ["closed"]);
  await assert.rejects(context.resume(), /closed/);
});

test("browser constructors retain their own prototypes and environment bindings", async (t) => {
  const realm = runtimeRealm(t, "wechat");
  const first = realm.environment();
  const second = realm.environment();
  for (const key of ["AudioContext", "XMLHttpRequest", "WebSocket"]) {
    assert.equal(first.window[key], first[key]);
    assert.notEqual(first[key], second[key]);
    assert.equal(first[key].prototype.constructor, first[key]);
  }
  const one = new first.AudioContext();
  const two = new second.AudioContext();
  assert.ok(one instanceof first.AudioContext);
  assert.ok(!(one instanceof second.AudioContext));
  first.closeAudio();
  assert.equal(one.state, "closed");
  assert.notEqual(two.state, "closed");
  await two.close();
});

test("XHR abort, duplicate delivery and reentrant open cannot change the next request", (t) => {
  const realm = runtimeRealm(t, "wechat");
  const pending = [];
  realm.api.request = (options) => {
    pending.push(options);
    return { abort: () => options.fail({ errMsg: "aborted" }) };
  };
  const xhr = new (realm.environment().XMLHttpRequest)();
  const events = [];
  for (const type of ["error", "load", "loadend"]) xhr.addEventListener(type, () => events.push(type));
  xhr.open("GET", "one");
  xhr.send();
  xhr.open("GET", "two");
  xhr.send();
  xhr.onprogress = () => xhr.open("GET", "three");
  pending[1].success({ statusCode: 200, data: "old" });
  assert.equal(xhr.readyState, 1);
  assert.deepEqual(events, []);
  xhr.onprogress = null;
  xhr.send();
  pending[2].success({ statusCode: 200, header: { value: "first" }, data: "new" });
  pending[2].success({ statusCode: 200, header: { value: "duplicate" } });
  assert.equal(xhr.getResponseHeader("value"), "first");
  assert.deepEqual(events, ["load", "loadend"]);
});

test("a duplicate XHR send cannot replace the task owned by environment teardown", (t) => {
  const host = runtimeRealm(t, "wechat");
  let started = 0;
  let aborted = 0;
  host.api.request = () => { started++; return { abort() { aborted++; } }; };
  const env = host.environment();
  const xhr = new env.XMLHttpRequest();
  xhr.open("POST", "https://example.test");
  xhr.send();
  assert.throws(() => xhr.send(), /InvalidStateError/);
  env.dispose();
  assert.equal(started, 1);
  assert.equal(aborted, 1);
});

test("a rejected socket close reports one error and allows explicit retry", async (t) => {
  const host = runtimeRealm(t, "wechat");
  let opened, closed;
  let calls = 0;
  host.api.connectSocket = () => ({
    onOpen(fn) { opened = fn; }, onMessage() {}, onError() {}, onClose(fn) { closed = fn; },
    close() {
      if (++calls === 1) return Promise.reject(new Error("private-error"));
      closed({ code: 1000 });
    },
  });
  const env = host.environment();
  const socket = new env.WebSocket("wss://example.test");
  opened();
  const errors = [];
  socket.onerror = event => errors.push(event.message);
  socket.close();
  await host.settle();
  assert.deepEqual(errors, ["HOST_ERROR"]);
  assert.equal(socket.readyState, env.WebSocket.OPEN);
  socket.close();
  assert.equal(socket.readyState, env.WebSocket.CLOSED);
  env.dispose();
  assert.equal(calls, 2);
});

test("socket open during a refused close restores the actual connection state", (t) => {
  const host = runtimeRealm(t, "wechat");
  let open, close;
  host.api.connectSocket = () => ({
    onOpen(fn) { open = fn; }, onMessage() {}, onError() {}, onClose() {},
    close(options) { close = options; },
  });
  const env = host.environment();
  const ws = new env.WebSocket("wss://example.test");
  const events = [];
  ws.onopen = () => events.push("open");
  ws.onerror = () => events.push("error");
  ws.close();
  open();
  assert.deepEqual(events, []);
  close.fail();
  assert.equal(ws.readyState, env.WebSocket.OPEN);
  assert.deepEqual(events, ["open", "error"]);
  ws.close();
  close.success();
  close.fail();
  assert.equal(ws.readyState, env.WebSocket.CLOSING);
  env.dispose();
});

test("a refused in-flight close after teardown gets one silent cleanup attempt", async (t) => {
  const host = runtimeRealm(t, "wechat");
  let reject, calls = 0, errors = 0;
  host.api.connectSocket = () => ({
    onOpen() {}, onMessage() {}, onError() {}, onClose() {},
    close() {
      if (++calls === 1) return new Promise((_, fail) => { reject = fail; });
      return Promise.reject(new Error("cleanup failed"));
    },
  });
  const env = host.environment();
  const ws = new env.WebSocket("wss://example.test");
  ws.onerror = () => { errors++; };
  ws.close();
  env.dispose();
  assert.equal(calls, 1);
  reject(new Error("refused"));
  await host.settle();
  assert.equal(calls, 2);
  assert.equal(errors, 0);
  assert.equal(ws.readyState, env.WebSocket.CLOSED);
});

test("native close before teardown makes a late close failure inert", (t) => {
  const host = runtimeRealm(t, "wechat");
  let closed, fail, calls = 0;
  host.api.connectSocket = () => ({
    onOpen() {}, onMessage() {}, onError() {}, onClose(fn) { closed = fn; },
    close(options) { calls++; fail = options.fail; },
  });
  const env = host.environment();
  const ws = new env.WebSocket("wss://example.test");
  ws.close();
  closed({ code: 1000 });
  env.dispose();
  fail();
  assert.equal(calls, 1);
});

test("partial socket setup detaches even the listener that threw, then closes only once", (t) => {
  const realm = runtimeRealm(t, "wechat");
  const live = new Map();
  let closed = 0;
  const task = { close() { closed++; } };
  for (const event of ["Open", "Message", "Error", "Close"]) {
    task["on" + event] = fn => {
      live.set(event, fn);
      if (event === "Error") throw new Error("registration failed");
    };
    task["off" + event] = fn => {
      if (live.get(event) === fn) live.delete(event);
      if (event === "Message") throw new Error("late off failure");
    };
  }
  realm.api.connectSocket = () => task;
  const env = realm.environment();
  assert.throws(() => new env.WebSocket("wss://example.test"), /registration failed/);
  assert.equal(closed, 1);
  assert.equal(live.size, 0);
  env.dispose();
  assert.equal(closed, 1);
});

test("socket close preserves abnormal outcomes and unbinds exactly the installed listeners", (t) => {
  const realm = runtimeRealm(t, "wechat");
  const live = new Map();
  realm.api.connectSocket = () => {
    const task = { close() {} };
    for (const event of ["Open", "Message", "Error", "Close"]) {
      task["on" + event] = fn => live.set(event, fn);
      task["off" + event] = fn => { if (live.get(event) === fn) live.delete(event); };
    }
    return task;
  };
  const env = realm.environment();
  for (const [native, code, clean, error] of [
    [{}, 1006, false], [{ code: 1006, wasClean: true }, 1006, false],
    [{ code: 1000, wasClean: false }, 1000, false], [{ code: 1000 }, 1000, true],
    [{ code: 1000 }, 1000, false, true], [{ code: 4001, reason: "end", wasClean: true }, 4001, true],
  ]) {
    const ws = new env.WebSocket("wss://example.test");
    const events = [];
    ws.onclose = event => events.push([event.code, event.wasClean, event.reason]);
    live.get("Open")();
    if (error) live.get("Error")({});
    const finish = live.get("Close");
    finish(native);
    finish({ code: 1000 });
    assert.deepEqual(events, [[code, clean, native.reason || ""]]);
    assert.equal(live.size, 0);
  }
  env.dispose();
});

test("a closed socket ignores queued host callbacks and repeated close", (t) => {
  const realm = runtimeRealm(t, "wechat");
  const pending = {};
  let calls = 0;
  realm.api.connectSocket = () => ({
    onOpen(fn) { pending.open = fn; },
    onClose(fn) { pending.close = fn; },
    onMessage(fn) { pending.message = fn; },
    onError(fn) { pending.error = fn; },
    close() { calls++; },
  });
  const { WebSocket } = realm.environment();
  const socket = new WebSocket("wss://example.test");
  const events = [];
  for (const type of ["open", "message", "error", "close"]) socket.addEventListener(type, () => events.push(type));
  socket.close();
  socket.close();
  pending.open();
  pending.close({});
  pending.message({ data: "late" });
  pending.error({});
  pending.close({});
  assert.equal(calls, 1);
  assert.equal(socket.readyState, WebSocket.CLOSED);
  assert.deepEqual(events, ["close"]);
});

test("DOM dispatch snapshots additions but respects removal before delivery", (t) => {
  const { window } = runtimeRealm(t, "wechat").environment();
  const events = [];
  const later = () => events.push("later");
  const removed = () => events.push("removed");
  function first() {
    events.push("first");
    window.removeEventListener("resize", removed);
    window.addEventListener("resize", later);
  }
  window.addEventListener("resize", first);
  window.addEventListener("resize", first);
  window.addEventListener("resize", removed);
  window.dispatchEvent({ type: "resize" });
  assert.deepEqual(events, ["first"]);
  window.dispatchEvent({ type: "resize" });
  assert.deepEqual(events, ["first", "first", "later"]);
});

test("a blocked GameGlobal scheduler falls back to a single bound pair from the entry scope", (t) => {
  const host = runtimeRealm(t, "tiktok");
  Object.defineProperty(host.gameGlobal, "requestAnimationFrame", { get() { throw new Error("blocked"); } });
  let reads = 0;
  const calls = [];
  for (const name of ["requestAnimationFrame", "cancelAnimationFrame"]) {
    Object.defineProperty(host.global, name, { get() {
      reads++;
      return function (value) {
        calls.push([this.GameGlobal === host.gameGlobal, name, typeof value === "function" ? "callback" : value]);
        return 42;
      };
    } });
  }
  const adapter = host.environment();
  adapter.cancelAnimationFrame(adapter.requestAnimationFrame(() => {}));
  assert.deepEqual(calls, [[true, "requestAnimationFrame", "callback"], [true, "cancelAnimationFrame", 42]]);
  assert.equal(reads, 2);
});

test("canvas frame ids are cancelled by the canvas even if the host has a cancellation method", (t) => {
  const host = runtimeRealm(t, "wechat");
  delete host.global.requestAnimationFrame;
  const cancelled = [];
  const pending = new Map();
  const canvas = host.api.createCanvas();
  host.global.GameGlobal.canvas = canvas;
  canvas.requestAnimationFrame = function (callback) {
    assert.equal(this, canvas);
    pending.set(42, callback);
    return 42;
  };
  canvas.cancelAnimationFrame = function (id) {
    assert.equal(this, canvas);
    cancelled.push(id);
    pending.delete(id);
  };
  host.global.cancelAnimationFrame = () => { throw new Error("wrong scheduler"); };
  const adapter = host.environment();
  let calls = 0;
  adapter.cancelAnimationFrame(adapter.requestAnimationFrame(() => { calls++; }));
  for (const callback of pending.values()) callback(1);
  assert.deepEqual(cancelled, [42]);
  assert.equal(calls, 0);

  adapter.requestAnimationFrame(() => { calls++; });
  const queued = pending.get(42);
  assert.equal(typeof queued, "function");
  adapter.dispose();
  queued(2);
  assert.equal(calls, 0);
});

test("environment teardown closes a pending socket once and silences queued events", (t) => {
  const host = runtimeRealm(t, "wechat");
  const callbacks = {};
  let closed = 0;
  host.api.connectSocket = () => ({
    onOpen(fn) { callbacks.open = fn; },
    onMessage(fn) { callbacks.message = fn; },
    onError(fn) { callbacks.error = fn; },
    onClose(fn) { callbacks.close = fn; },
    close() { closed++; callbacks.close({ code: 1000 }); },
  });
  const env = host.environment();
  const socket = new env.WebSocket("wss://example.test");
  const events = [];
  for (const name of ["open", "message", "error", "close"]) socket.addEventListener(name, () => events.push(name));
  env.dispose();
  env.dispose();
  callbacks.open();
  callbacks.message({ data: "late" });
  callbacks.error({});
  assert.equal(closed, 1);
  assert.equal(socket.readyState, env.WebSocket.CLOSED);
  assert.deepEqual(events, []);
});
