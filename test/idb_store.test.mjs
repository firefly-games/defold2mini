import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { loadSupportMatrix } from "../src/core/meta.mjs";
import { listFiles } from "../src/core/fs.mjs";
import { runtimeRealm } from "./helpers/runtime_realm.mjs";

const STORE = "FILE_DATA";
const FILE_MODE = 33206;
const DIR_MODE = 16895;

function fileRecord(contents) {
  return { timestamp: new Date(1), mode: FILE_MODE, contents };
}

/** Promise wrappers around the callback-style IndexedDB API. */
function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = (event) => { event.preventDefault(); reject(req.error); };
  });
}

function completed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = (event) => { event.preventDefault(); reject(transaction.error); };
    transaction.onabort = () => reject(transaction.error || new Error("aborted"));
  });
}

/** Opens a database the way Emscripten's IDBFS does. */
function openLikeIdbfs(indexedDB, name = "/data") {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 21);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      const store = db.objectStoreNames.contains(STORE)
        ? event.target.transaction.objectStore(STORE)
        : db.createObjectStore(STORE);
      if (!store.indexNames.contains("timestamp")) store.createIndex("timestamp", "timestamp", { unique: false });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = (event) => { event.preventDefault(); reject(req.error); };
  });
}

function cursorKeys(index) {
  return new Promise((resolve, reject) => {
    const rows = [];
    const req = index.openKeyCursor();
    req.onsuccess = (event) => {
      const cursor = event.target.result;
      if (!cursor) { resolve(rows); return; }
      rows.push({ path: cursor.primaryKey, time: cursor.key.getTime() });
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

function setup(t, platform, options = {}) {
  const host = runtimeRealm(t, platform, options);
  const module = host.require("js/idb_store.js");
  const runtime = host.runtime();
  const SandboxDate = host.evaluate("Date");
  const config = options.config || loadSupportMatrix().platformContracts[platform].defaults;
  const backend = module.selectBackend(runtime, config);
  return {
    host, module, runtime, backend,
    indexedDB: module.createIndexedDB(backend),
    date: (ms) => new SandboxDate(ms),
    reopen: () => module.createIndexedDB(module.selectBackend(runtime, config)),
  };
}

test("base64 round-trips every tail length", (t) => {
  const { host } = setup(t, "wechat");
  const { BinaryCodec } = host.require("js/primitives.js");
  for (let length = 0; length < 70; length += 1) {
    const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) & 255);
    const text = BinaryCodec.encodeBase64(bytes);
    assert.equal(text, Buffer.from(bytes).toString("base64"), `length ${length}`);
    assert.deepEqual([...BinaryCodec.decodeBase64(text)], [...bytes]);
  }
});

test("picks the backend each host can use safely", (t) => {
  assert.equal(setup(t, "wechat").backend.kind, "fs");
  assert.equal(setup(t, "douyin").backend.kind, "fs");
  assert.equal(setup(t, "tiktok").backend.kind, "storage");
  assert.equal(setup(t, "wechat", { config: { persistence: "storage" } }).backend.kind, "storage");
  assert.equal(setup(t, "wechat", { config: { persistence: "off" } }).backend.kind, "memory");
  const noFs = setup(t, "wechat", { extendApi(api) { delete api.env.USER_DATA_PATH; } });
  assert.equal(noFs.backend.kind, "memory", "missing FS must not select a different durable store");
  const nothing = setup(t, "douyin", { extendApi(api) { delete api.env.USER_DATA_PATH; delete api.setStorageSync; } });
  assert.equal(nothing.backend.kind, "memory");
  assert.equal(nothing.backend.durable, false);
});

test("runs the upgrade once and then opens without it", async (t) => {
  const { indexedDB, reopen } = setup(t, "wechat");
  let upgrades = 0;
  const open = (factory) => new Promise((resolve) => {
    const req = factory.open("/data", 21);
    req.onupgradeneeded = (event) => {
      upgrades += 1;
      assert.equal(event.oldVersion, 0);
      assert.equal(event.newVersion, 21);
      event.target.result.createObjectStore(STORE).createIndex("timestamp", "timestamp", { unique: false });
    };
    req.onsuccess = () => resolve(req.result);
  });
  const first = await open(indexedDB);
  assert.equal(first.version, 21);
  assert.equal(first.objectStoreNames.contains(STORE), true);
  await open(indexedDB);
  await open(reopen());
  assert.equal(upgrades, 1);
});

for (const platform of ["wechat", "tiktok"]) {
  test(`stores and restores files and directories across launches (${platform})`, async (t) => {
    const first = setup(t, platform);
    const db = await openLikeIdbfs(first.indexedDB);
    const contents = Uint8Array.from({ length: 300 }, (_, index) => index & 255);

    const write = db.transaction([STORE], "readwrite");
    const store = write.objectStore(STORE);
    store.put({ timestamp: first.date(2000), mode: DIR_MODE }, "/data/saves");
    store.put({ timestamp: first.date(3000), mode: FILE_MODE, contents }, "/data/saves/slot1");
    store.put({ timestamp: first.date(1000), mode: FILE_MODE, contents: new Uint8Array(0) }, "/data/empty");
    await completed(write);

    // A new launch: a fresh IndexedDB object over the same host storage.
    const second = {
      wechat: () => first.reopen(),
      tiktok: () => setup(t, "tiktok", { storage: first.host.storage }).indexedDB,
    }[platform]();
    const reopened = await openLikeIdbfs(second);
    const read = reopened.transaction([STORE], "readonly");
    const rows = await cursorKeys(read.objectStore(STORE).index("timestamp"));
    assert.deepEqual(rows, [
      { path: "/data/empty", time: 1000 },
      { path: "/data/saves", time: 2000 },
      { path: "/data/saves/slot1", time: 3000 },
    ]);
    const file = await request(reopened.transaction([STORE], "readonly").objectStore(STORE).get("/data/saves/slot1"));
    assert.equal(file.mode, FILE_MODE);
    assert.equal(file.timestamp.getTime(), 3000);
    assert.deepEqual([...file.contents], [...contents]);
    const directory = await request(reopened.transaction([STORE], "readonly").objectStore(STORE).get("/data/saves"));
    assert.equal(directory.mode, DIR_MODE);
    assert.equal("contents" in directory, false);
    assert.equal(await request(reopened.transaction([STORE], "readonly").objectStore(STORE).get("/data/missing")), undefined);
    assert.equal(first.host.crashed, null);
  });
}

test("the fs backend keeps one file per entry and removes replaced contents", async (t) => {
  const { indexedDB, host, date } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const put = async (bytes, time) => {
    const transaction = db.transaction([STORE], "readwrite");
    transaction.objectStore(STORE).put({ timestamp: date(time), mode: FILE_MODE, contents: Uint8Array.from(bytes) }, "/data/save");
    await completed(transaction);
  };
  await put([1, 2, 3], 1);
  await put([4, 5, 6, 7], 2);
  await put([8], 3);

  const files = listFiles(host.userDataDir);
  const blobs = files.filter((file) => /\/b\d+\.bin$/.test(file));
  assert.equal(blobs.length, 1, `one blob remains: ${files.join(", ")}`);
  assert.deepEqual([...readFileSync(join(host.userDataDir, blobs[0]))], [8]);
  assert.ok(files.some((file) => file.endsWith("/index.json")));
  assert.ok(!files.some((file) => file.endsWith(".tmp")), "the temporary index was renamed into place");

  const remove = db.transaction([STORE], "readwrite");
  remove.objectStore(STORE).delete("/data/save");
  await completed(remove);
  assert.deepEqual(listFiles(host.userDataDir).filter((file) => file.endsWith(".bin")), []);
});

test("TikTok persistence never touches the file system or enumerates storage", async (t) => {
  const { indexedDB, host, date } = setup(t, "tiktok");
  const db = await openLikeIdbfs(indexedDB);
  const transaction = db.transaction([STORE], "readwrite");
  transaction.objectStore(STORE).put({ timestamp: date(5), mode: FILE_MODE, contents: Uint8Array.from([9, 9]) }, "/data/save");
  await completed(transaction);
  assert.equal(host.crashed, null);
  assert.equal(host.count("getFileSystemManager"), 1, "only the package reader preflight");
  assert.equal(host.count("getStorageInfoSync"), 0);
  assert.equal(host.count("fs.writeFileSync"), 0);
  const keys = [...host.storage.keys()];
  assert.ok(keys.some((key) => key.endsWith(":index")));
  assert.ok(keys.some((key) => /:b:\d+$/.test(key)));
  assert.deepEqual(readdirSync(host.userDataDir), []);
});

test("a transaction completes after all of its requests, in order", async (t) => {
  const { indexedDB, date } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const order = [];
  const transaction = db.transaction([STORE], "readwrite");
  const store = transaction.objectStore(STORE);
  const done = new Promise(resolve => {
    transaction.oncomplete = () => { order.push("complete"); resolve(); };
  });
  for (const name of ["a", "b", "c"]) {
    store.put({ timestamp: date(1), mode: DIR_MODE }, name).onsuccess = () => {
      order.push(name);
      // A request issued from a success handler keeps the transaction open.
      if (name === "c") store.count().onsuccess = (event) => order.push(`count=${event.target.result}`);
    };
  }
  await done;
  assert.deepEqual(order, ["a", "b", "c", "count=3", "complete"]);
});

test("a read-only transaction rejects writes and still completes", async (t) => {
  const { indexedDB, date } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const transaction = db.transaction([STORE], "readonly");
  const done = completed(transaction);
  await assert.rejects(request(transaction.objectStore(STORE).put({ timestamp: date(1), mode: DIR_MODE }, "x")), /read-only/);
  await done;
  assert.throws(() => db.transaction(["NOPE"], "readonly"), /does not exist/);
});

test("missing contents surface as a request error, not as corrupt data", async (t) => {
  const { indexedDB, host, date } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const write = db.transaction([STORE], "readwrite");
  write.objectStore(STORE).put({ timestamp: date(1), mode: FILE_MODE, contents: Uint8Array.from([1]) }, "/data/save");
  await completed(write);
  for (const file of listFiles(host.userDataDir).filter((name) => name.endsWith(".bin"))) {
    writeFileSync(join(host.userDataDir, file), "");
    // Remove it entirely to simulate a host that evicted the file.
    (await import("node:fs")).unlinkSync(join(host.userDataDir, file));
  }
  await assert.rejects(request(db.transaction([STORE], "readonly").objectStore(STORE).get("/data/save")), /contents of blob \d+ are missing/);
});

test("an unreadable index starts empty and says so", async (t) => {
  const first = setup(t, "wechat");
  const db = await openLikeIdbfs(first.indexedDB);
  const write = db.transaction([STORE], "readwrite");
  write.objectStore(STORE).put({ timestamp: first.date(1), mode: DIR_MODE }, "/data/x");
  await completed(write);
  const index = listFiles(first.host.userDataDir).find((file) => file.endsWith("/index.json"));
  writeFileSync(join(first.host.userDataDir, index), "{ not json");

  const reopened = await openLikeIdbfs(first.reopen());
  assert.equal(await request(reopened.transaction([STORE], "readonly").objectStore(STORE).count()), 0);
  assert.ok(first.host.warnings().some((line) => /stored index is unreadable/.test(line)));
  assert.equal(readFileSync(join(first.host.userDataDir, index), "utf8"), "{ not json");
});

test("refuses to open an older version than the stored one", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  await openLikeIdbfs(indexedDB);
  await assert.rejects(request(indexedDB.open("/data", 3)), /VersionError/);
});

test("deleteDatabase forgets the stored entries", async (t) => {
  const { indexedDB, date, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const write = db.transaction([STORE], "readwrite");
  write.objectStore(STORE).put({ timestamp: date(1), mode: FILE_MODE, contents: Uint8Array.from([1]) }, "/data/x");
  await completed(write);
  await request(indexedDB.deleteDatabase("/data"));
  assert.deepEqual(listFiles(host.userDataDir), []);
  const again = await openLikeIdbfs(indexedDB);
  assert.equal(await request(again.transaction([STORE], "readonly").objectStore(STORE).count()), 0);
  assert.ok(existsSync(host.userDataDir));
});

test("overlapping readwrite transactions are serialized so an abort does not clobber the next write", async (t) => {
  const { indexedDB, date } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);

  const first = db.transaction([STORE], "readwrite");
  const second = db.transaction([STORE], "readwrite");
  const read = db.transaction([STORE], "readonly");

  const firstDone = new Promise((resolve) => { first.onabort = () => resolve("aborted"); });
  const secondDone = completed(second);

  const firstPut = first.objectStore(STORE).put(
    { timestamp: date(1), mode: FILE_MODE, contents: Uint8Array.from([1]) },
    "/data/rolled-back",
  );
  firstPut.onsuccess = () => first.abort();
  second.objectStore(STORE).put(
    { timestamp: date(2), mode: FILE_MODE, contents: Uint8Array.from([2]) },
    "/data/kept",
  );
  const readKeys = request(read.objectStore(STORE).getAllKeys());

  assert.equal(await firstDone, "aborted");
  await secondDone;
  assert.deepEqual([...await readKeys], ["/data/kept"]);
});

test("missing atomic rename keeps existing saves readable and rejects writes before allocating blobs", async (t) => {
  const first = setup(t, "wechat");
  const db = await openLikeIdbfs(first.indexedDB);
  const write = db.transaction([STORE], "readwrite");
  write.objectStore(STORE).put(fileRecord(Uint8Array.of(7)), "/data/save");
  await completed(write);
  const next = setup(t, "wechat", {
    userDataDir: first.host.userDataDir,
    extendApi(api) {
      const fs = api.getFileSystemManager();
      delete fs.rename;
      delete fs.renameSync;
    },
  });
  assert.equal(next.indexedDB.durable, false);
  const reopened = await openLikeIdbfs(next.indexedDB);
  const saved = await request(reopened.transaction([STORE], "readonly").objectStore(STORE).get("/data/save"));
  assert.deepEqual([...saved.contents], [7]);
  const update = reopened.transaction([STORE], "readwrite");
  update.objectStore(STORE).put(fileRecord(Uint8Array.of(8)), "/data/save");
  await assert.rejects(completed(update));
  assert.equal(next.host.count("fs.writeFileSync"), 0);
});

test("async file commits yield and keep the write lock until index replacement finishes", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const fs = host.api.getFileSystemManager();
  const rename = fs.rename;
  let releaseIndex;
  fs.rename = (options) => { releaseIndex = () => rename.call(fs, options); };
  const write = db.transaction([STORE], "readwrite");
  let finished = false;
  const done = completed(write).then(() => { finished = true; });
  const contents = Uint8Array.of(3, 4);
  write.objectStore(STORE).put(fileRecord(contents), "/data/slot");
  const read = db.transaction([STORE], "readonly");
  let readFinished = false;
  const result = request(read.objectStore(STORE).get("/data/slot")).then((value) => {
    readFinished = true;
    return value;
  });
  for (let i = 0; i < 100 && !releaseIndex; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(releaseIndex, "commit reached asynchronous rename");
  assert.equal(finished, false);
  assert.equal(readFinished, false);
  releaseIndex();
  await done;
  assert.deepEqual([...((await result).contents)], [3, 4]);
});

test("read-your-writes and abort work before an asynchronous file commit", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const write = db.transaction([STORE], "readwrite");
  const store = write.objectStore(STORE);
  store.put(fileRecord(Uint8Array.of(7)), "/data/slot");
  const read = store.get("/data/slot");
  const aborted = new Promise(resolve => { write.onabort = resolve; });
  read.onsuccess = () => {
    assert.deepEqual([...read.result.contents], [7]);
    write.abort();
  };
  await aborted;
  assert.equal(listFiles(host.userDataDir).filter(name => name.endsWith(".bin")).length, 0);
});

test("one transaction commits multiple files with one index replacement", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const before = host.count("fs.renameSync");
  const write = db.transaction([STORE], "readwrite");
  const store = write.objectStore(STORE);
  store.put(fileRecord(Uint8Array.of(1)), "/data/config");
  store.put(fileRecord(Uint8Array.of(2)), "/data/feat");
  await completed(write);
  assert.equal(host.count("fs.renameSync") - before, 1);
});

test("file commits use host asynchronous APIs without synchronous writes", async (t) => {
  const calls = [];
  const { indexedDB } = setup(t, "wechat", { extendApi(api) {
    const fs = api.getFileSystemManager();
    for (const [name, fields] of [
      ["access", ["path"]], ["mkdir", ["dirPath", "recursive"]],
      ["writeFile", ["filePath", "data", "encoding"]],
      ["rename", ["oldPath", "newPath"]], ["unlink", ["filePath"]],
    ]) {
      const original = fs[name + "Sync"].bind(fs);
      fs[name] = (options) => setTimeout(() => {
        calls.push(name);
        try { original(...fields.map(field => options[field])); }
        catch (error) { options.fail(error); return; }
        options.success({});
      }, 0);
      if (name === "writeFile" || name === "rename" || name === "unlink") {
        fs[name + "Sync"] = () => { throw new Error("synchronous disk write reached"); };
      }
    }
  } });
  const db = await openLikeIdbfs(indexedDB);
  calls.length = 0;
  for (const value of [1, 2]) {
    const transaction = db.transaction([STORE], "readwrite");
    transaction.objectStore(STORE).put(fileRecord(Uint8Array.of(value)), "/data/slot");
    await completed(transaction);
  }
  assert.equal(calls.filter(name => name === "writeFile").length, 4);
  assert.equal(calls.filter(name => name === "rename").length, 2);
  assert.equal(calls.filter(name => name === "unlink").length, 1);
});

test("overwritten and deleted transaction-local blobs never reach disk", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const before = host.count("fs.writeFileSync");
  const write = db.transaction([STORE], "readwrite");
  const store = write.objectStore(STORE);
  store.put(fileRecord(Uint8Array.of(1)), "/data/slot");
  store.put(fileRecord(Uint8Array.of(2)), "/data/slot");
  store.put(fileRecord(Uint8Array.of(3)), "/data/discard");
  store.delete("/data/discard");
  await completed(write);
  assert.equal(host.count("fs.writeFileSync") - before, 2, "one blob and one index");
  const read = db.transaction([STORE], "readonly").objectStore(STORE).get("/data/slot");
  assert.deepEqual([...(await request(read)).contents], [2]);
  assert.equal(listFiles(host.userDataDir).filter(name => name.endsWith(".bin")).length, 1);
});

test("asynchronous index failure rolls back before the next transaction", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const put = (value) => {
    const transaction = db.transaction([STORE], "readwrite");
    transaction.objectStore(STORE).put(fileRecord(Uint8Array.of(value)), "/data/slot");
    return transaction;
  };
  await completed(put(1));
  const fs = host.api.getFileSystemManager();
  const rename = fs.rename;
  fs.rename = (options) => {
    fs.rename = rename;
    setTimeout(() => options.fail(new Error("injected rename rejection")), 0);
  };
  const failed = completed(put(2));
  const next = completed(put(3));
  await assert.rejects(failed);
  await next;
  const saved = await request(db.transaction([STORE], "readonly").objectStore(STORE).get("/data/slot"));
  assert.deepEqual([...saved.contents], [3]);
  assert.equal(listFiles(host.userDataDir).filter(name => name.endsWith(".bin")).length, 1);
});

async function waitForHostOperation(ready) {
  for (let i = 0; i < 200; i++) {
    if (ready()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error("Expected host operation did not start");
}

test("committing and finished transactions reject abort and new requests", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const fs = host.api.getFileSystemManager();
  const writeFile = fs.writeFile;
  let resume;
  fs.writeFile = options => {
    if (options.filePath.endsWith(".bin")) resume = () => writeFile(options);
    else writeFile(options);
  };
  const transaction = db.transaction([STORE], "readwrite");
  const store = transaction.objectStore(STORE);
  const done = completed(transaction);
  store.put(fileRecord(Uint8Array.of(1)), "slot");
  await waitForHostOperation(() => resume);
  assert.throws(() => transaction.abort(), /InvalidStateError/);
  assert.throws(() => store.get("slot"), /TransactionInactiveError/);
  resume();
  await done;
  assert.throws(() => transaction.abort(), /InvalidStateError/);
});

test("an aborted queued upgrade cannot alter an earlier file commit", async (t) => {
  const { indexedDB, host, reopen } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const fs = host.api.getFileSystemManager();
  const writeFile = fs.writeFile;
  let resume;
  fs.writeFile = options => {
    if (options.filePath.endsWith(".bin")) resume = () => writeFile(options);
    else writeFile(options);
  };
  const write = db.transaction([STORE], "readwrite");
  const done = completed(write);
  write.objectStore(STORE).put(fileRecord(Uint8Array.of(9)), "slot");
  await waitForHostOperation(() => resume);
  let upgraded = false;
  const opening = indexedDB.open("/data", 22);
  const rejected = request(opening);
  opening.onupgradeneeded = () => {
    upgraded = true;
    opening.result.createObjectStore("ABORTED");
    opening.transaction.abort();
  };
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(upgraded, false);
  resume();
  await done;
  await assert.rejects(rejected, /AbortError/);
  const restored = await openLikeIdbfs(reopen());
  assert.equal(restored.version, 21);
  assert.equal(restored.objectStoreNames.contains("ABORTED"), false);
  const saved = await request(restored.transaction([STORE], "readonly").objectStore(STORE).get("slot"));
  assert.deepEqual([...saved.contents], [9]);
});

test("deletion waits for writes and invalidates transactions queued behind it", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const fs = host.api.getFileSystemManager();
  const rename = fs.rename;
  let resume;
  fs.rename = options => {
    fs.rename = rename;
    resume = () => rename(options);
  };
  const write = db.transaction([STORE], "readwrite");
  const written = completed(write);
  write.objectStore(STORE).put(fileRecord(Uint8Array.of(1)), "slot");
  await waitForHostOperation(() => resume);
  let deleted = false;
  const deletion = request(indexedDB.deleteDatabase("/data")).then(() => { deleted = true; });
  assert.equal(deleted, false);
  const stale = db.transaction([STORE], "readwrite");
  const staleRequest = request(stale.objectStore(STORE).put(fileRecord(Uint8Array.of(2)), "stale"));
  const staleDone = completed(stale);
  // Attach rejection handlers before releasing the host operation.
  const failedRequest = assert.rejects(staleRequest, /database was deleted/);
  const failedTransaction = assert.rejects(staleDone, /database was deleted/);
  const reopened = openLikeIdbfs(indexedDB);
  resume();
  await written;
  await deletion;
  await failedRequest;
  await failedTransaction;
  const fresh = await reopened;
  assert.equal(await request(fresh.transaction([STORE], "readonly").objectStore(STORE).count()), 0);
});

test("host deletion failure is reported without clearing the stored index", async (t) => {
  const { indexedDB, host, reopen } = setup(t, "wechat");
  await openLikeIdbfs(indexedDB);
  const fs = host.api.getFileSystemManager();
  fs.rmdir = options => setTimeout(() => options.fail(new Error("permission denied")), 0);
  await assert.rejects(request(indexedDB.deleteDatabase("/data")), /permission denied/);
  const fresh = await openLikeIdbfs(reopen());
  assert.equal(fresh.version, 21);
});

test("an exception in the upgrade handler rolls back version and schema", async (t) => {
  const { indexedDB, reopen } = setup(t, "wechat");
  await openLikeIdbfs(indexedDB);
  const opening = indexedDB.open("/data", 22);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore("ABORTED");
    throw new Error("injected upgrade exception");
  };
  await assert.rejects(request(opening), /injected upgrade exception/);
  const restored = await openLikeIdbfs(reopen());
  assert.equal(restored.version, 21);
  assert.equal(restored.objectStoreNames.contains("ABORTED"), false);
});

test("a request callback exception aborts the write before persistence", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const initial = db.transaction([STORE], "readwrite");
  initial.objectStore(STORE).put(fileRecord(Uint8Array.of(1)), "slot");
  await completed(initial);
  const transaction = db.transaction([STORE], "readwrite");
  const outcome = new Promise(resolve => {
    transaction.onabort = () => resolve("abort");
    transaction.oncomplete = () => resolve("complete");
  });
  transaction.objectStore(STORE).put(fileRecord(Uint8Array.of(2)), "slot").onsuccess = () => {
    throw new Error("injected request callback exception");
  };
  assert.equal(await outcome, "abort");
  const saved = await request(db.transaction([STORE], "readonly").objectStore(STORE).get("slot"));
  assert.deepEqual([...saved.contents], [1]);
});

test("queued upgrades report completion before the next upgrade handler runs", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  await openLikeIdbfs(indexedDB);
  const events = [];
  const open = version => new Promise((resolve, reject) => {
    const opening = indexedDB.open("/data", version);
    opening.onupgradeneeded = () => events.push("upgrade " + version);
    opening.onsuccess = () => {
      events.push("success " + opening.result.version);
      resolve();
    };
    opening.onerror = () => reject(opening.error);
  });
  await Promise.all([open(22), open(23)]);
  assert.deepEqual(events, ["upgrade 22", "success 22", "upgrade 23", "success 23"]);
});

test("requests appended while a queued transaction activates retain issuance order", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const first = db.transaction([STORE], "readwrite");
  first.objectStore(STORE).put(fileRecord(Uint8Array.of(1)), "first");
  const second = db.transaction([STORE], "readwrite");
  const store = second.objectStore(STORE);
  const events = [];
  store.put(fileRecord(Uint8Array.of(2)), "earlier").onsuccess = () => events.push("earlier");
  first.oncomplete = () => {
    store.put(fileRecord(Uint8Array.of(3)), "later").onsuccess = () => events.push("later");
  };
  await completed(second);
  assert.deepEqual(events, ["earlier", "later"]);
});

test("aborting a transaction reports an error to a pending cursor continuation", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const initial = db.transaction([STORE], "readwrite");
  initial.objectStore(STORE).put(fileRecord(Uint8Array.of(1)), "a");
  initial.objectStore(STORE).put(fileRecord(Uint8Array.of(2)), "b");
  await completed(initial);
  const transaction = db.transaction([STORE], "readonly");
  const store = transaction.objectStore(STORE);
  const cursor = store.openKeyCursor();
  let errors = 0;
  cursor.onsuccess = () => { if (cursor.result) cursor.result.continue(); };
  cursor.onerror = () => { errors++; };
  store.count().onsuccess = () => transaction.abort();
  await new Promise(resolve => { transaction.onabort = resolve; });
  assert.equal(errors, 1);
  assert.match(cursor.error.message, /AbortError/);
});

test("upgrade rollback is visible inside aborted request error handlers", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  await openLikeIdbfs(indexedDB);
  const seen = [];
  const opening = indexedDB.open("/data", 22);
  opening.onupgradeneeded = () => {
    const db = opening.result;
    db.createObjectStore("ABORTED");
    const transaction = opening.transaction;
    const pending = transaction.objectStore(STORE).put(1, "cancelled");
    pending.onerror = () => { seen.push(db.version, db.objectStoreNames.contains("ABORTED")); };
    transaction.abort();
  };
  await assert.rejects(request(opening), /AbortError/);
  assert.deepEqual(seen, [21, false]);
});

for (const source of ["request", "transaction"]) {
  test(`aborting inside ${source} onerror reports one terminal event and releases the queue`, async (t) => {
    const { indexedDB } = setup(t, "wechat");
    const db = await openLikeIdbfs(indexedDB);
    const transaction = db.transaction([STORE], "readwrite");
    const failed = transaction.objectStore(STORE).put(1);
    const events = [];
    const outcome = new Promise(resolve => {
      transaction.onabort = () => { events.push("abort"); resolve(); };
      transaction.oncomplete = () => { events.push("complete"); resolve(); };
    });
    const target = source === "request" ? failed : transaction;
    target.onerror = () => {
      events.push("error");
      transaction.abort();
    };
    const next = db.transaction([STORE], "readwrite");
    next.objectStore(STORE).put(fileRecord(Uint8Array.of(2)), "next");
    await Promise.all([outcome, completed(next)]);
    const saved = await request(db.transaction([STORE], "readonly").objectStore(STORE).get("next"));
    assert.equal(saved.contents[0], 2);
    assert.deepEqual(events, ["error", "abort"]);
  });
}

test("queued writes snapshot the view and timestamp at put, and reads cannot mutate staged bytes", async (t) => {
  const { indexedDB, reopen } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const first = db.transaction(STORE, "readwrite");
  const write = db.transaction(STORE, "readwrite");
  const store = write.objectStore(STORE);
  const bytes = Uint8Array.of(99, 1, 2, 99);
  const record = fileRecord(bytes.subarray(1, 3));
  store.put(record, "slot");
  record.timestamp.setTime(99);
  record.mode = DIR_MODE;
  bytes[1] = 8;
  const staged = store.get("slot");
  staged.onsuccess = () => { staged.result.contents[1] = 9; };
  await Promise.all([completed(first), completed(write)]);
  const fresh = await openLikeIdbfs(reopen());
  const saved = await request(fresh.transaction(STORE).objectStore(STORE).get("slot"));
  assert.deepEqual([...saved.contents], [1, 2]);
  assert.equal(saved.timestamp.getTime(), 1);
  assert.equal(saved.mode, FILE_MODE);
});

test("storage deletion errors preserve the database and fail the request", async (t) => {
  const { indexedDB, runtime, reopen } = setup(t, "tiktok");
  const db = await openLikeIdbfs(indexedDB);
  const write = db.transaction(STORE, "readwrite");
  write.objectStore(STORE).put(fileRecord(Uint8Array.of(7)), "slot");
  await completed(write);
  runtime.api.removeStorageSync = () => { throw new Error("storage unavailable"); };
  await assert.rejects(request(indexedDB.deleteDatabase("/data")), /storage unavailable/);
  assert.equal(indexedDB.health.write, "failed");
  const fresh = await openLikeIdbfs(reopen());
  assert.equal((await request(fresh.transaction(STORE).objectStore(STORE).get("slot"))).contents[0], 7);
});

test("a storage host that silently keeps the index cannot report a successful deletion", async (t) => {
  const { indexedDB, runtime, reopen } = setup(t, "tiktok");
  await openLikeIdbfs(indexedDB);
  runtime.api.removeStorageSync = () => {};
  await assert.rejects(request(indexedDB.deleteDatabase("/data")), /index/);
  assert.equal(indexedDB.health.write, "failed");
  assert.equal((await request(reopen().open("/data"))).version, 21);
});

test("add rejects duplicate staged and committed keys without overwriting their blobs", async (t) => {
  const { indexedDB, reopen } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const first = db.transaction(STORE, "readwrite");
  const store = first.objectStore(STORE);
  const done = completed(first);
  store.add(fileRecord(Uint8Array.of(1)), "slot");
  const duplicate = request(store.add(fileRecord(Uint8Array.of(2)), "slot"));
  const next = db.transaction(STORE, "readwrite");
  const later = request(next.objectStore(STORE).add(fileRecord(Uint8Array.of(3)), "slot"));
  await Promise.all([done, completed(next), assert.rejects(duplicate, /ConstraintError/), assert.rejects(later, /ConstraintError/)]);
  const fresh = await openLikeIdbfs(reopen());
  const saved = await request(fresh.transaction(STORE).objectStore(STORE).get("slot"));
  assert.deepEqual([...saved.contents], [1]);
});

test("the IDBFS subset rejects unsupported schema and range options before reading or changing data", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const opening = indexedDB.open("/data", 22);
  opening.onupgradeneeded = () => {
    const store = opening.transaction.objectStore(STORE);
    assert.throws(() => store.createIndex("other", "other"), /NotSupportedError/);
    assert.throws(() => db.createObjectStore("extra", { autoIncrement: true }), /NotSupportedError/);
    assert.throws(() => db.createObjectStore(STORE), /ConstraintError/);
    assert.throws(() => db.deleteObjectStore("missing"), /NotFoundError/);
  };
  await request(opening);
  const tx = db.transaction(STORE);
  const store = tx.objectStore(STORE);
  assert.throws(() => store.openCursor(null, "prev"), /NotSupportedError/);
  assert.throws(() => store.index("timestamp").openKeyCursor("only"), /NotSupportedError/);
  assert.throws(() => store.getAllKeys(null, 1), /NotSupportedError/);
  assert.throws(() => store.count("only"), /NotSupportedError/);
  await completed(tx);
});

test("full scans keep string keys and cursor values across reopen, and clear removes them", async (t) => {
  const { indexedDB, reopen } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const write = db.transaction(STORE, "readwrite");
  const keys = ["__proto__", "constructor", "slot"];
  for (const key of keys) write.objectStore(STORE).add(fileRecord(Uint8Array.of(8)), key);
  await completed(write);
  const fresh = await openLikeIdbfs(reopen());
  const read = fresh.transaction(STORE);
  const store = read.objectStore(STORE);
  const rows = [];
  const cursor = store.index("timestamp").openCursor();
  cursor.onsuccess = () => {
    const row = cursor.result;
    if (!row) return;
    rows.push([row.primaryKey, row.value.contents[0]]);
    row.continue();
  };
  await completed(read);
  assert.deepEqual(rows, keys.map((key) => [key, 8]));
  const clear = fresh.transaction(STORE, "readwrite");
  clear.objectStore(STORE).clear();
  await completed(clear);
  const empty = await openLikeIdbfs(reopen());
  assert.equal(await request(empty.transaction(STORE).objectStore(STORE).count()), 0);
});

test("deleting a store reclaims its published blobs only after a successful upgrade", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const create = indexedDB.open("/data", 22);
  create.onupgradeneeded = () => {
    db.createObjectStore("temporary").put(fileRecord(Uint8Array.of(7)), "slot");
  };
  await request(create);
  const blobs = () => listFiles(host.userDataDir).filter((name) => name.endsWith(".bin"));
  assert.equal(blobs().length, 1);
  const aborted = indexedDB.open("/data", 23);
  aborted.onupgradeneeded = () => {
    db.deleteObjectStore("temporary");
    aborted.transaction.abort();
  };
  await assert.rejects(request(aborted), /AbortError/);
  assert.equal(blobs().length, 1);
  const retry = indexedDB.open("/data", 23);
  retry.onupgradeneeded = () => db.deleteObjectStore("temporary");
  await request(retry);
  assert.equal(blobs().length, 0);
  assert.equal(db.objectStoreNames.contains("temporary"), false);
});

test("a transaction can access only the stores it requested", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const upgrade = indexedDB.open("/data", 22);
  upgrade.onupgradeneeded = () => db.createObjectStore("extra");
  await request(upgrade);
  const scope = [STORE];
  const tx = db.transaction(scope, "readwrite");
  scope.push("extra");
  assert.throws(() => tx.objectStore("extra"), /NotFoundError/);
  await completed(tx);
  assert.throws(() => db.transaction([]), /InvalidAccessError/);
});

test("a stale store cannot overwrite a same-name replacement during upgrade", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const upgrade = indexedDB.open("/data", 22);
  upgrade.onupgradeneeded = () => {
    const stale = db.createObjectStore("extra");
    db.deleteObjectStore("extra");
    const current = db.createObjectStore("extra");
    current.put(42, "slot");
    assert.throws(() => stale.clear(), /InvalidStateError/);
    assert.throws(() => stale.createIndex("timestamp"), /InvalidStateError/);
  };
  await request(upgrade);
  assert.equal(await request(db.transaction("extra").objectStore("extra").get("slot")), 42);
});

test("schema changes require the active upgrade and cannot use stale store handles", async (t) => {
  const { indexedDB } = setup(t, "wechat");
  const db = await openLikeIdbfs(indexedDB);
  const read = db.transaction(STORE);
  const store = read.objectStore(STORE);
  assert.throws(() => store.createIndex("bad"), /InvalidStateError/);
  assert.throws(() => db.createObjectStore("bad"), /InvalidStateError/);
  assert.throws(() => db.deleteObjectStore(STORE), /InvalidStateError/);
  await completed(read);
  const opening = indexedDB.open("/data", 22);
  opening.onupgradeneeded = () => {
    assert.throws(() => store.createIndex("bad"), /InvalidStateError/);
    db.createObjectStore("temporary");
    db.deleteObjectStore("temporary");
  };
  await request(opening);
  assert.equal(store.indexNames.contains("bad"), false);
});

for (const abort of [false, true]) {
  test(`public upgrade handlers cannot suppress open ${abort ? "error" : "success"}`, async (t) => {
    const { indexedDB } = setup(t, "wechat");
    const db = await openLikeIdbfs(indexedDB);
    const events = [];
    const opening = indexedDB.open("/data", 22);
    opening.onupgradeneeded = () => {
      opening.transaction.oncomplete = () => events.push("complete");
      opening.transaction.onabort = () => events.push("abort");
      if (abort) opening.transaction.abort();
    };
    opening.onsuccess = () => events.push("success");
    opening.onerror = () => events.push("error");
    await request(indexedDB.open("/data"));
    assert.deepEqual(events, abort ? ["abort", "error"] : ["complete", "success"]);
    assert.equal(opening.transaction, null);
    assert.equal(db.version, abort ? 21 : 22);
  });
}

test("promise-only FS calls settle, including rejection and callback plus promise completion", async (t) => {
  const { indexedDB, host } = setup(t, "wechat");
  const fs = host.api.getFileSystemManager();
  fs.access = async ({ path }) => fs.accessSync(path);
  fs.mkdir = async ({ dirPath }) => fs.mkdirSync(dirPath, true);
  fs.writeFile = async ({ filePath, data, encoding }) => fs.writeFileSync(filePath, data, encoding);
  fs.rename = async ({ oldPath, newPath, success }) => {
    fs.renameSync(oldPath, newPath);
    success();
    throw new Error("late rejection");
  };
  const db = await openLikeIdbfs(indexedDB);
  fs.rename = async () => { throw new Error("rename rejected"); };
  const write = db.transaction(STORE, "readwrite");
  write.objectStore(STORE).put(fileRecord(Uint8Array.of(1)), "slot");
  await assert.rejects(completed(write), /rename rejected/);
  assert.equal(await request(db.transaction(STORE).objectStore(STORE).count()), 0);
});
