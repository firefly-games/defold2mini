import { readFakeGlue } from "./helpers/bundle_fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "acorn";
import { exportBundle } from "../src/exporter/exporter.mjs";
import { APP_ID, PLATFORMS, makeWorkspace } from "./helpers/workspace.mjs";

function candidate(t, platform, options = {}, bundleOptions = {}) {
  const ws = makeWorkspace(t, bundleOptions);
  const outputDir = ws.outputDir(platform);
  const result = exportBundle({
    bundleDir: ws.bundleDir, platform, outputDir, appId: APP_ID, brotliQuality: 4, startTimeoutMs: 2000, ...options,
  });
  const host = (opts = {}) => ws.host(platform, opts);
  return { ws, outputDir, result, host };
}

async function launch(host) {
  const ready = host.require("game.js").default;
  assert.equal(host.require("js/bootstrap.js").start(), ready);
  assert.equal((await ready).state, "running");
  assert.equal(host.count("wasm.instantiate"), 1);
  assert.equal(host.gameGlobal.__defoldMiniGameLoader, undefined);
  return host.gameGlobal.__sessionFixture;
}

for (const [platform, bootLayout] of [...PLATFORMS.map((p) => [p, "engine-subpackage"]), ["wechat", "main"]]) {
  test(`session: ${platform} ${bootLayout} boots, handles input and restores a save`, async (t) => {
    const { host, outputDir } = candidate(t, platform, { bootLayout });
    const files = readdirSync(outputDir, { recursive: true });
    for (const path of files.filter((p) => p.endsWith(".js"))) {
      assert.doesNotMatch(path, /bridge|platform_runtime/);
      parse(readFileSync(join(outputDir, path), "utf8"), { ecmaVersion: 2020, sourceType: "module" });
    }
    const first = host();
    const engine = await launch(first);
    assert.equal(engine.mainCalled, 1);
    assert.equal(first.count("loadSubpackage"), bootLayout === "main" ? 0 : 1);
    assert.equal(first.count("createCanvas"), 1);
    engine.luaRun("1+1");
    assert.equal(engine.lastRunSuccess, 0);
    const touch = [{ identifier: 1, clientX: 16, clientY: 32 }];
    first.touch("start", touch);
    first.touch("end", [], touch);
    first.frame();
    await first.settle();
    assert.equal(engine.touches.length, 2);
    first.hide();
    first.show();
    assert.deepEqual([...engine.focus].slice(-2), ["blur", "focus"]);
    engine.save("save.txt", "one");
    await first.settle(12);
    const next = await launch(host({ storage: first.storage }));
    assert.equal(next.loadedSave, "one");
  });
}

test("plain main leaves unused and service-only WeChat properties alone until first bridge use", async (t) => {
  const reads = [];
  const host = candidate(t, "wechat", { bootLayout: "main" }).host({ extendApi(api) {
    for (const name of ["loadSubpackage", "createCamera", "login", "createCustomAd", "createSplashAd"]) {
      Object.defineProperty(api, name, { get() { reads.push(name); throw new Error("unavailable"); } });
    }
  } });
  const engine = await launch(host);
  assert.deepEqual(reads, []);
  engine.luaRun('"defold-minigame:probe"');
  const call = (op, method) => JSON.parse(engine.luaRun(JSON.stringify({
    v: 2, op, method, args: {}, ...(op === "request" ? { id: 1 } : {}),
  })));
  assert.ok(call("query", "runtime.info").ok);
  assert.equal(call("request", "wx.login").error.code, "UNSUPPORTED");
  assert.equal(call("command", "ads.custom.create").error.code, "UNSUPPORTED");
  assert.deepEqual(reads.sort(), ["createCustomAd", "login"]);
});

test("an inaccessible user data path uses volatile storage without breaking startup", async (t) => {
  const host = candidate(t, "wechat", { persistence: "fs" }).host({ extendApi(api) {
    api.env = { get USER_DATA_PATH() { throw new Error("private user data path"); } };
  } });
  await launch(host);
  assert.equal(host.info().storage.durable, false);
  assert.doesNotMatch(JSON.stringify(host.logs), /private user data path/);
});

test("a required host getter is read once and bound to its owner", async (t) => {
  let reads = 0;
  const instance = candidate(t, "wechat").host({ extendApi(api) {
    const create = api.createCanvas;
    Object.defineProperty(api, "createCanvas", { get() {
      if (++reads > 1) throw new Error("second read");
      return function() { assert.equal(this, api); return create.call(this); };
    } });
  } });
  await launch(instance);
  assert.equal(reads, 1);
});

test("startup logging never forwards the native error text", async (t) => {
  const instance = candidate(t, "wechat").host({ extendApi(api) {
    api.createCanvas = () => { throw new Error("private-canvas-data"); };
  } });
  await assert.rejects(instance.require("game.js").default);
  assert.doesNotMatch(instance.errors().join(" "), /private-canvas-data/);
  assert.match(instance.errors().join(" "), /STARTUP_FAILED/);
});

test("session: reject incompatible loader", (t) => {
  assert.throws(() => candidate(t, "wechat", {}, { defoldVersion: "1.14.0" }), /1.14.2/);
});

for (const platform of ["wechat", "douyin"]) {
  test(`session: TikTok aliases cannot start ${platform}`, async (t) => {
    const { ws, outputDir } = candidate(t, platform);
    const wrong = ws.host("tiktok", { packageDir: outputDir });
    await assert.rejects(wrong.require("game.js").default, /conflicts/);
    assert.equal(wrong.count("createCanvas"), 0);
    assert.equal(wrong.count("loadSubpackage"), 0);
    assert.equal(wrong.state.hideHandlers.length, 0);
    assert.equal(wrong.count("fs.readFileSync"), 0);
  });
}

test("session: reject compressed WASM without a path loader before allocation", async (t) => {
  const host = candidate(t, "wechat").host();
  host.global.WXWebAssembly = undefined;
  await assert.rejects(host.require("game.js").default, /WASM loader/);
  assert.equal(host.count("createCanvas"), 0);
});

test("session: standard WASM fallback for raw bytes", async (t) => {
  const host = candidate(t, "wechat", { brotli: false }).host();
  host.global.WXWebAssembly = undefined;
  await host.require("game.js").default;
  assert.equal(host.gameGlobal.__sessionFixture.mainCalled, 1);
});

test("session: failed index read never writes through to the original store", async (t) => {
  const { host } = candidate(t, "tiktok");
  const first = host();
  (await launch(first)).save("save.txt", "keep");
  await first.settle(12);
  const storage = first.storage;
  const before = [...storage];
  const failed = host({ storage, extendApi(api) {
    const read = api.getStorageSync;
    api.getStorageSync = (key) => {
      if (key.endsWith(":index")) throw new Error("read failed");
      return read.call(api, key);
    };
  } });
  (await launch(failed)).save("save.txt", "discard");
  await failed.settle(12);
  assert.deepEqual([...storage], before);
  assert.equal((await launch(host({ storage }))).loadedSave, "keep");
});

test("session: failed writes are observable and preserve old data", async (t) => {
  const { host } = candidate(t, "tiktok");
  const first = host();
  (await launch(first)).save("save.txt", "keep");
  await first.settle(12);
  const storage = first.storage;
  const failed = host({ storage, extendApi(api) {
    api.setStorageSync = () => { throw new Error("quota exceeded"); };
  } });
  (await launch(failed)).save("save.txt", "discard");
  await failed.settle(12);
  assert.match(failed.warnings().join(" "), /write failed/);
  assert.equal((await launch(host({ storage }))).loadedSave, "keep");
});

test("session: late package success cannot start an expired session", async (t) => {
  let complete;
  const host = candidate(t, "wechat", { startTimeoutMs: 40 }).host({
    extendApi(api) { api.loadSubpackage = ({ success }) => { complete = success; }; },
  });
  await assert.rejects(host.require("game.js").default, /TIMEOUT/);
  complete();
  await host.settle();
  assert.equal(host.count("wasm.instantiate"), 0);
  assert.equal(host.state.loading.at(-1).shown, false);
  host.hide();
  host.show();
  assert.equal(host.gameGlobal.__sessionFixture, undefined);
});

test("session: late WASM completion cannot call main", async (t) => {
  const host = candidate(t, "wechat", { startTimeoutMs: 100 }).host();
  const native = host.global.WXWebAssembly;
  const instantiate = native.instantiate.bind(native);
  let complete;
  native.instantiate = (...args) => new Promise((resolve) => {
    complete = () => resolve(instantiate(...args));
  });
  await assert.rejects(host.require("game.js").default, /did not start/);
  complete();
  await host.settle();
  assert.equal(host.gameGlobal.__sessionFixture.mainCalled, 0);
});

test("session: a single transient index error is retried before any write", async (t) => {
  const { host } = candidate(t, "tiktok");
  const first = host();
  (await launch(first)).save("save.txt", "keep");
  await first.settle(12);
  let failed = false;
  const retry = host({ storage: first.storage, extendApi(api) {
    const read = api.getStorageSync;
    api.getStorageSync = (key) => {
      if (!failed && key.endsWith(":index")) {
        failed = true;
        throw new Error("temporary");
      }
      return read.call(api, key);
    };
  } });
  assert.equal((await launch(retry)).loadedSave, "keep");
  assert.ok(failed);
  assert.equal(retry.count("setStorageSync"), 0);
});

test("session: wrong schema and traversal fail before acquiring any canvas", async (t) => {
  const { host } = candidate(t, "wechat");
  for (const mutate of [
    (config) => { config.schema = 1; },
    (config) => { config.bridgeAbi = 1; },
    (config) => { config.persistence = "invalid"; },
    (config) => { config.wasm.size = 0; },
    (config) => { config.archive[0].pieces[0].path = "engine/archive/../private.bin"; },
    (config) => { config.archive[0].pieces[0].offset = 1; },
  ]) {
    const instance = host();
    mutate(instance.require("js/boot_config.js").default);
    await assert.rejects(instance.require("game.js").default);
    assert.equal(instance.count("createCanvas"), 0);
  }
});

test("session: fs read errors isolate writes and leave the last good save intact", async (t) => {
  const { host } = candidate(t, "wechat");
  const first = host();
  (await launch(first)).save("save.txt", "safe");
  await first.settle(12);
  const failed = host({ extendApi(api) {
    const fs = api.getFileSystemManager();
    const read = fs.readFileSync.bind(fs);
    fs.readFileSync = (path, ...args) => {
      if (path.endsWith("index.json")) throw new Error("EACCES");
      return read(path, ...args);
    };
  } });
  const game = await launch(failed);
  assert.equal((await failed.require("game.js").default).storage.isolated, true);
  game.save("save.txt", "discard");
  await failed.settle(12);
  assert.equal(failed.count("fs.writeFileSync"), 0);
  assert.equal((await launch(host())).loadedSave, "safe");
});

test("session: v0.4.0 storage fixture survives upgrade and a second launch", async (t) => {
  const { host } = candidate(t, "tiktok");
  const old = JSON.parse(readFileSync(new URL("./fixtures/session_save_v040.json", import.meta.url)));
  const storage = new Map(Object.entries(old));
  const first = host({ storage });
  const engine = await launch(first);
  assert.equal(engine.loadedSave, "old");
  engine.save("save.txt", "new");
  await first.settle(12);
  assert.equal((await launch(host({ storage }))).loadedSave, "new");
});

for (const persistence of ["storage", "fs"]) {
  test(`invalid IDBFS metadata isolates WeChat ${persistence} before reconciliation`, async (t) => {
    const { host } = candidate(t, "wechat", { persistence });
    const initial = host({});
    (await launch(initial)).save("save.txt", "old");
    await initial.settle(15);
    const { storage } = initial;
    for (const damage of [{ t: undefined }, { t: "1000" }, { t: 9e15 }, { m: undefined }, { m: 16895 },
      { m: 0 }, { b: null, n: 0 }, { v: "inline" }]) {
      const corrupt = (text) => {
        const index = JSON.parse(text);
        Object.assign(index.stores.FILE_DATA.entries["/data/save.txt"], damage);
        return JSON.stringify(index);
      };
      const client = host({ storage, extendApi(api) {
        if (persistence === "fs") {
          const fs = api.getFileSystemManager();
          const read = fs.readFileSync;
          fs.readFileSync = function (path, ...args) {
            const data = read.call(this, path, ...args);
            return path.endsWith("/index.json") ? corrupt(data) : data;
          };
        } else {
          const read = api.getStorageSync;
          api.getStorageSync = function (key) {
            const data = read.call(this, key);
            return key.endsWith(":index") ? corrupt(data) : data;
          };
        }
      } });
      const engine = await launch(client);
      assert.equal(client.info().storage.read, "failed");
      assert.equal(client.info().storage.isolated, true);
      assert.equal(client.info().storage.durable, false);
      engine.save("save.txt", "discard");
      await client.settle(12);
      assert.equal((await launch(host({ storage }))).loadedSave, "old");
    }
  });
}

test("session: damaged storage is protected from writes", async (t) => {
  const { host } = candidate(t, "tiktok");
  const old = JSON.parse(readFileSync(new URL("./fixtures/session_save_v040.json", import.meta.url)));
  for (const damage of ["schema", "nextBlobId", "blob", "badEncoding", "missingStore"]) {
    const storage = new Map(Object.entries(old));
    const [indexKey, blobKey] = storage.keys();
    if (damage === "blob") storage.delete(blobKey);
    else if (damage === "badEncoding") storage.set(blobKey, "b2!xk");
    else {
      const index = JSON.parse(storage.get(indexKey));
      if (damage === "missingStore") index.stores = {};
      else index[damage] = damage === "schema" ? 999 : 1;
      storage.set(indexKey, JSON.stringify(index));
    }
    const before = [...storage];
    const client = host({ storage });
    (await launch(client)).save("save.txt", "discard");
    await client.settle(12);
    assert.deepEqual([...storage], before);
  }
});

for (const platform of PLATFORMS) {
  test(`ABI 2: ${platform} lifecycle, absent session API and early playable signal`, async (t) => {
    const client = candidate(t, platform).host({ extendApi(api) {
      delete api.checkSession;
      api.getLaunchOptionsSync = () => ({
        scene: 1001, path: "test", referrerInfo: null, query: { name: "你好", missing: undefined, disabled: false },
      });
    } });
    const game = await launch(client);
    assert.equal(JSON.parse(game.luaRun('"defold-minigame:probe"')).abi, 2);
    const call = (op, method, id) => JSON.parse(game.luaRun(JSON.stringify({
      v: 2, op, method, id, args: method ? {} : undefined,
    })));
    const info = call("query", "runtime.info").data;
    assert.equal(info.platform, platform);
    assert.equal(info.capabilities.includes("account.check_session"), false);
    assert.equal(call("request", "account.check_session", 1).error.code, "UNSUPPORTED");
    assert.ok(call("command", "startup.first_playable").ok);
    assert.ok(call("command", "startup.first_playable").ok);
    assert.equal(client.logs.filter(({ line }) => line.includes("first_playable")).length, 1);
    assert.ok(call("subscribe", "lifecycle.changed", 2).ok);
    client.hide();
    assert.deepEqual(call("poll").data.items, []);
    client.show();
    assert.deepEqual(call("poll").data.items.map((i) => i.data.visible), [false, true]);
    const snapshot = call("query", "lifecycle.current").data;
    assert.equal(snapshot.visible, true);
    assert.equal(snapshot.version, 2);
    assert.deepEqual(snapshot.launch.query, { name: "你好", disabled: false });
    assert.ok(call("stop", undefined, 2).ok);
    client.hide();
    assert.deepEqual(call("poll").data.items, []);
  });
}

test("session: Promise-only engine subpackage completion starts main once", async (t) => {
  const { host } = candidate(t, "wechat");
  const engine = await launch(host({ extendApi(api) {
    const load = api.loadSubpackage;
    api.loadSubpackage = ({ name }) => new Promise((success, fail) => load({ name, success, fail }));
  } }));
  assert.equal(engine.mainCalled, 1);
});

test("session: inaccessible optional WASM constructors do not prevent startup", async (t) => {
  const instance = candidate(t, "wechat").host();
  Object.defineProperty(instance.global.WXWebAssembly, "Tag", { get() { throw new Error("unsupported"); } });
  await launch(instance);
});

test("session: WASM instantiation uses the exact method checked before allocation", async (t) => {
  const instance = candidate(t, "wechat").host();
  const native = instance.global.WXWebAssembly;
  const load = native.instantiate;
  let reads = 0;
  Object.defineProperty(native, "instantiate", { get() {
    if (++reads > 1) throw new Error("second read of instantiate");
    return function (...args) {
      assert.equal(this, native);
      return load.apply(this, args);
    };
  } });
  await launch(instance);
  assert.equal(reads, 1);
});

test("session: a WASM rejection with no reason never reports a running engine", async (t) => {
  const instance = candidate(t, "wechat").host();
  instance.global.WXWebAssembly.instantiate = () => Promise.reject();
  const ready = instance.require("game.js").default;
  await assert.rejects(ready);
  assert.equal(instance.gameGlobal.__sessionFixture.mainCalled, 0);
  assert.doesNotMatch(JSON.stringify(instance.logs), /engine_running/);
  assert.equal(instance.state.loading.at(-1).shown, false);
});

test("session: a falsy exception from main fails startup and releases the mixer", async (t) => {
  const glue = readFakeGlue().replace("fakeEngineMain(args);", "fakeEngineMain(args); throw 0;");
  const instance = candidate(t, "wechat", {}, { glue }).host();
  await assert.rejects(instance.require("game.js").default);
  assert.equal(instance.state.audioContexts[0].onstatechange, null);
  assert.doesNotMatch(JSON.stringify(instance.logs), /engine_running|main_return/);
});

test("a failed main cannot reactivate the SDK through a retained engine binding", async (t) => {
  const glue = readFakeGlue().replace("fakeEngineMain(args);", 'fakeEngineMain(args); throw new Error("abort");');
  const instance = candidate(t, "wechat", {}, { glue }).host();
  await assert.rejects(instance.require("game.js").default, /abort/);
  const engine = instance.gameGlobal.__sessionFixture;
  engine.luaRun('"defold-minigame:probe"');
  assert.equal(engine.lastRunSuccess, 0);
  engine.luaRun(JSON.stringify({ v: 2, op: "query", method: "runtime.info", args: {} }));
  assert.equal(engine.lastRunSuccess, 0);
});

test("failed main releases already opened audio contexts", async (t) => {
  const glue = readFakeGlue().replace("fakeEngineMain(args);", 'fakeEngineMain(args); throw new Error("after audio");');
  const instance = candidate(t, "wechat", {}, { glue }).host();
  await assert.rejects(instance.require("game.js").default, /after audio/);
  assert.equal(instance.state.audioContexts[0].onstatechange, null);
  assert.throws(() => new instance.adapter.window.AudioContext(), /disposed/);
  assert.equal(instance.state.audioContexts.length, 1);
});


test("startup failure cancels XHR and ignores synchronous and late callbacks", async (t) => {
  const glue = readFakeGlue().replace("fakeEngineMain(args);", [
    "fakeEngineMain(args);",
    "var xhr = new XMLHttpRequest();",
    'xhr.open("GET", "https://example.test");',
    "xhr.onload = xhr.onerror = xhr.onabort = function () { window.lateNetwork = true; };",
    "xhr.send();",
    'Module.onAbort("stop during main");',
  ].join("\n"));
  let callbacks;
  let aborts = 0;
  const instance = candidate(t, "wechat", {}, { glue }).host({ extendApi(api) {
    api.request = (options) => {
      callbacks = options;
      return { abort() { aborts++; options.fail({ errMsg: "aborted" }); } };
    };
  } });
  await assert.rejects(instance.require("game.js").default, /stop during main/);
  assert.doesNotMatch(JSON.stringify(instance.logs), /main_return|engine_running/);
  callbacks.success({ statusCode: 200, data: "late" });
  assert.equal(aborts, 1);
  assert.equal(instance.adapter.window.lateNetwork, undefined);
});
