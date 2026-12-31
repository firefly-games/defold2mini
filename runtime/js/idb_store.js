/**
 * IndexedDB stand-in for Emscripten's IDBFS.
 *
 * Defold keeps sys.save() files and anything written through io.* under a
 * persistent root that dmloader mounts as IDBFS. IDBFS mirrors that directory
 * into IndexedDB with a small, stable subset of the API: one object store,
 * out-of-line keys, a `timestamp` index walked with a key cursor, and
 * get/put/delete. This module implements exactly that subset on top of a
 * mini-game host, so the engine's own persistence code runs unchanged.
 *
 * Two durable backends exist because hosts differ:
 *   - `fs`      one file per entry under USER_DATA_PATH (WeChat, Douyin)
 *   - `storage` key-value storage with base64 payloads (TikTok Native, where
 *               file-system writes crashed the client in device tests)
 * A volatile `memory` backend keeps the engine running when neither exists.
 */

import { BinaryCodec } from "./primitives";

const INDEX_SCHEMA = 1;
const FILE_TYPE_MASK = 0xf000;
const REGULAR_FILE = 0x8000;
const DIRECTORY = 0x4000;
const IO_WARNING_MS = 30000;
const STORAGE_BLOB_WARN_BYTES = 700 * 1024;

function defer(task) {
  Promise.resolve().then(task);
}

function dbKeyFor(name) {
  const text = String(name);
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  const safe = text.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40) || "db";
  return `${safe}-${hash.toString(16)}`;
}

// ── Backends ──────────────────────────────────────────────────────
function createMemoryBackend() {
  const indexes = new Map();
  const blobs = new Map();
  return {
    kind: "memory",
    durable: false,
    loadIndex(dbKey) { return indexes.has(dbKey) ? JSON.parse(indexes.get(dbKey)) : null; },
    saveIndex(dbKey, index) { indexes.set(dbKey, JSON.stringify(index)); },
    readBlob(dbKey, id) {
      const bytes = blobs.get(`${dbKey}/${id}`);
      return bytes ? bytes.slice() : null;
    },
    writeBlob(dbKey, id, bytes) { blobs.set(`${dbKey}/${id}`, bytes.slice()); },
    removeBlob(dbKey, id) { blobs.delete(`${dbKey}/${id}`); },
    removeDatabase(dbKey) {
      indexes.delete(dbKey);
      for (const key of [...blobs.keys()]) if (key.startsWith(`${dbKey}/`)) blobs.delete(key);
    },
  };
}

function parseIndex(text) {
  const index = JSON.parse(text);
  if (!index) throw new Error("Invalid stored index");
  return index;
}

// Missing timestamps disappear from IDBFS's cursor. Missing modes make the
// engine skip the entry even when its blob is intact.
function validateFileRecord(record) {
  const mode = record.m;
  if (!Number.isSafeInteger(record.t) || Math.abs(record.t) > 8640000000000000 ||
      !Number.isInteger(mode) || mode < 0 || mode > 0xffff || "v" in record) {
    throw new Error("Invalid IDBFS metadata");
  }
  const type = mode & FILE_TYPE_MASK;
  if (type === DIRECTORY ? record.b !== null || record.n !== 0 : type !== REGULAR_FILE || record.b == null) {
    throw new Error("Invalid IDBFS file contents");
  }
}

function validateIndex(index) {
  const dictionary = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (!dictionary(index) || index.schema !== INDEX_SCHEMA || !dictionary(index.stores) ||
      !Number.isSafeInteger(index.version) || index.version < 1 ||
      !Number.isSafeInteger(index.nextBlobId) || index.nextBlobId < 1) throw new Error("Invalid database index");
  if (index.version === 21 && (!index.stores.FILE_DATA || !Array.isArray(index.stores.FILE_DATA.indexes)
      || !index.stores.FILE_DATA.indexes.includes("timestamp"))) throw new Error("Incomplete IDBFS index");
  const ids = new Set();
  for (const [name, store] of Object.entries(index.stores)) {
    if (!dictionary(store.entries) || !Array.isArray(store.indexes)) throw new Error("Invalid store");
    for (const record of Object.values(store.entries)) {
      if (!dictionary(record)) throw new Error("Invalid record");
      if (name === "FILE_DATA") validateFileRecord(record);
      if (record.b == null) {
        if (record.n !== 0) throw new Error("Invalid inline record");
        continue;
      }
      if (!Number.isSafeInteger(record.b) || record.b < 1 || record.b >= index.nextBlobId ||
          ids.has(record.b) || !Number.isSafeInteger(record.n) || record.n < 0) throw new Error("Invalid blob");
      ids.add(record.b);
    }
  }
}

function createFsBackend(fs, rootDirectory) {
  const writable = ["access", "mkdir", "writeFile", "rename"].every(
    (name) => typeof fs[name] === "function" || typeof fs[name + "Sync"] === "function",
  );
  const ensured = new Set();

  function perform(method, options, args) {
    return new Promise((resolve, reject) => {
      if (typeof fs[method] === "function") {
        // A slow rename may still succeed. Never release the writer on a timer.
        const warning = setTimeout(() => console.warn("[persistence] still waiting for " + method), IO_WARNING_MS);
        const success = (value) => { clearTimeout(warning); resolve(value); };
        const fail = (error) => { clearTimeout(warning); reject(error); };
        try {
          const task = fs[method]({ ...options, success, fail });
          if (task && typeof task.then === "function") task.then(success, fail);
        } catch (error) { fail(error); }
      } else {
        // Older hosts yield between individual operations.
        setTimeout(() => {
          try { resolve(fs[method + "Sync"](...args)); } catch (error) { reject(error); }
        }, 0);
      }
    });
  }

  async function ensureDirectory(directory) {
    if (ensured.has(directory)) return;
    try {
      await perform("access", { path: directory }, [directory]);
    } catch (_) {
      await perform("mkdir", { dirPath: directory, recursive: true }, [directory, true]);
    }
    ensured.add(directory);
  }

  async function directoryFor(dbKey) {
    if (!writable) throw new Error("Atomic file storage unavailable");
    const directory = rootDirectory + "/" + dbKey;
    await ensureDirectory(rootDirectory);
    await ensureDirectory(directory);
    return directory;
  }

  return {
    kind: "fs",
    durable: writable,
    loadIndex(dbKey) {
      const path = `${rootDirectory}/${dbKey}/index.json`;
      let text;
      try {
        text = fs.readFileSync(path, "utf8");
      } catch (error) {
        const message = String(error.errMsg || error.message || error);
        if (error.code === "ENOENT" || /\bENOENT\b|no such file or directory/i.test(message)) return null;
        throw error;
      }
      return parseIndex(text);
    },
    async saveIndex(dbKey, index) {
      const directory = await directoryFor(dbKey);
      const path = directory + "/index.json";
      const temporary = path + ".tmp";
      const text = JSON.stringify(index);
      try {
        await perform("writeFile", { filePath: temporary, data: text, encoding: "utf8" }, [temporary, text, "utf8"]);
        await perform("rename", { oldPath: temporary, newPath: path }, [temporary, path]);
      } catch (error) {
        await this.removeFile(temporary);
        throw error;
      }
    },
    readBlob(dbKey, id) {
      try {
        return BinaryCodec.toBytes(fs.readFileSync(rootDirectory + "/" + dbKey + "/b" + id + ".bin"));
      } catch (_) { return null; }
    },
    async writeBlob(dbKey, id, bytes) {
      const directory = await directoryFor(dbKey);
      const filePath = directory + "/b" + id + ".bin";
      const data = BinaryCodec.exactBuffer(bytes);
      await perform("writeFile", { filePath, data }, [filePath, data]);
    },
    async removeFile(filePath) {
      try { await perform("unlink", { filePath }, [filePath]); } catch (_) { /* best effort */ }
    },
    removeBlob(dbKey, id) {
      return this.removeFile(rootDirectory + "/" + dbKey + "/b" + id + ".bin");
    },
    async removeDatabase(dbKey) {
      const directory = rootDirectory + "/" + dbKey;
      try {
        await perform("rmdir", { dirPath: directory, recursive: true }, [directory, true]);
      } catch (error) {
        const message = String(error.errMsg || error.message || error);
        if (error.code !== "ENOENT" && !/no such file|not exist|ENOENT/i.test(message)) throw error;
      }
      ensured.delete(directory);
    },
  };
}

function createStorageBackend(api, prefix) {
  const indexKey = (dbKey) => `${prefix}:${dbKey}:index`;
  const blobKey = (dbKey, id) => `${prefix}:${dbKey}:b:${id}`;
  return {
    kind: "storage",
    durable: true,
    loadIndex(dbKey) {
      const text = api.getStorageSync(indexKey(dbKey));
      if (text === "" || text === undefined) return null;
      return parseIndex(text);
    },
    saveIndex(dbKey, index) {
      api.setStorageSync(indexKey(dbKey), JSON.stringify(index));
    },
    readBlob(dbKey, id) {
      const text = api.getStorageSync(blobKey(dbKey, id));
      if (typeof text !== "string") return null;
      const bytes = BinaryCodec.decodeBase64(text);
      if (BinaryCodec.encodeBase64(bytes) !== text) throw new Error("Invalid stored blob encoding");
      return bytes;
    },
    writeBlob(dbKey, id, bytes) {
      if (bytes.length > STORAGE_BLOB_WARN_BYTES) {
        console.warn(
          `[DefoldMiniGame][persistence] a ${bytes.length}-byte save file is stored in key-value storage; `
          + "hosts limit the size of a single key, so keep save files small on this platform",
        );
      }
      api.setStorageSync(blobKey(dbKey, id), BinaryCodec.encodeBase64(bytes));
    },
    removeBlob(dbKey, id) {
      try { api.removeStorageSync(blobKey(dbKey, id)); } catch (_) { /* already gone */ }
    },
    removeDatabase(dbKey) {
      // Enumerating storage is unsafe on TikTok Native, so only the index is
      // dropped; orphaned blobs are unreachable and overwritten on reuse.
      const key = indexKey(dbKey);
      const current = api.getStorageSync(key);
      if (current === "" || current === undefined) return;
      api.removeStorageSync(key);
      const remaining = api.getStorageSync(key);
      if (remaining !== "" && remaining !== undefined) throw new Error("Storage index was not removed");
    },
  };
}

// The exporter resolves auto from the support matrix. Never switch stores here.
export function selectBackend({ api, fs }, { persistence }) {
  if (persistence === "fs") {
    const root = api.env && api.env.USER_DATA_PATH;
    if (typeof root === "string" && root) return createFsBackend(fs, root + "/defold-minigame/idb");
  }
  if (persistence === "storage" && api.getStorageSync && api.setStorageSync && api.removeStorageSync) {
    return createStorageBackend(api, "defold-minigame:idb");
  }
  return createMemoryBackend();
}

// ── IndexedDB objects ─────────────────────────────────────────────
function createEvent(type, target, extra) {
  return Object.assign({
    type,
    target,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
  }, extra || {});
}

function fireEvent(target, type, extra) {
  const event = createEvent(type, target, extra);
  const handler = target[`on${type}`];
  if (typeof handler === "function") {
    try {
      handler.call(target, event);
    } catch (error) {
      event.handlerError = error;
      console.error(`[DefoldMiniGame][persistence] on${type} handler failed:`, error);
    }
  }
  return event;
}

function createRequest(source, transaction) {
  return {
    result: undefined, error: null, readyState: "pending", source, transaction,
    onsuccess: null, onerror: null,
  };
}

function createNameList(getNames) {
  return {
    contains: (name) => getNames().includes(name),
    item: (index) => getNames()[index] || null,
    get length() { return getNames().length; },
  };
}

/**
 * FIFO readers-writer transaction scheduler composed inside Database.
 * Concurrent readonly transactions share access; readwrite/versionchange
 * transactions run exclusively and block later arrivals until complete.
 */
class TransactionScheduler {
  constructor() {
    this._active = new Set();
    this._activeWrite = null;
    this._queue = [];
  }

  acquire(transaction) {
    const isWrite = transaction.mode !== "readonly";
    const blocked = this._activeWrite !== null
      || this._queue.length > 0
      || (isWrite && this._active.size > 0);
    if (blocked) {
      this._queue.push(transaction);
      return false;
    }
    this._active.add(transaction);
    if (isWrite) this._activeWrite = transaction;
    return true;
  }

  release(transaction) {
    this._active.delete(transaction);
    if (this._activeWrite === transaction) this._activeWrite = null;
    const queuedIndex = this._queue.indexOf(transaction);
    if (queuedIndex !== -1) this._queue.splice(queuedIndex, 1);

    while (this._queue.length > 0) {
      const next = this._queue[0];
      if (next._finished) {
        this._queue.shift();
        continue;
      }
      const nextIsWrite = next.mode !== "readonly";
      if (this._activeWrite !== null || (nextIsWrite && this._active.size > 0)) break;
      this._queue.shift();
      this._active.add(next);
      if (nextIsWrite) this._activeWrite = next;
      next._activate();
      if (nextIsWrite) break;
    }
  }
}

class Transaction {
  constructor(db, mode, start) {
    this.db = db;
    this.mode = mode;
    this.error = null;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this._pending = 0;
    this._finished = false;
    this._committing = false;
    this._generation = db._generation;
    this._start = start;
    this._requests = new Set();
    this._dirty = false;
    this._garbage = [];
    this._written = [];
    this._stagedBlobs = new Map();
    this._tasks = [];
    this._active = db._scheduler.acquire(this);
    // A transaction that never receives a request still completes once active.
    if (this._active) defer(() => this._begin());
  }

  _activate() {
    if (this._active || this._finished) return;
    defer(() => {
      if (this._finished) return;
      this._active = true;
      this._begin();
    });
  }

  _begin() {
    if (this._finished) return;
    if (!this._start && this._generation !== this.db._generation) {
      this.error = new Error("InvalidStateError: database was deleted");
      this.abort();
      return;
    }
    if (this._start) {
      const start = this._start;
      this._start = null;
      try { start(this); } catch (error) {
        this.error = error;
        this.abort();
        return;
      }
    }
    const queued = this._tasks.splice(0, this._tasks.length);
    for (const task of queued) defer(task);
    this._scheduleCommit();
  }

  objectStore(name) {
    if (!this.db._index.stores[name]) {
      throw new Error(`NotFoundError: object store '${name}' does not exist`);
    }
    return new ObjectStore(this, name);
  }

  abort() {
    if (this._finished || this._committing) throw new Error("InvalidStateError: transaction is committing or finished");
    const wasActive = this._active;
    this._finished = true;
    this._tasks.length = 0;
    this._stagedBlobs.clear();
    if (wasActive && this.mode !== "readonly") this.db._reload();
    for (const request of this._requests) {
      if (request.readyState === "done") continue;
      request.error = this.error || new Error("AbortError: transaction aborted");
      request.readyState = "done";
      fireEvent(request, "error");
    }
    this._requests.clear();
    this.db._scheduler.release(this);
    this._notifyFinished("abort");
  }

  _notifyFinished(type, extra) {
    fireEvent(this, type, extra);
    if (this._onFinish) this._onFinish(type);
  }

  _run(request, operation) {
    if (this._finished || this._committing) throw new Error("TransactionInactiveError");
    request.readyState = "pending";
    this._requests.add(request);
    this._pending += 1;
    const execute = () => {
      if (!this._finished) {
        try {
          request.result = operation();
          request.readyState = "done";
          const event = fireEvent(request, "success");
          if (event.handlerError && !this._finished) {
            this.error = event.handlerError;
            this.abort();
          }
        } catch (error) {
          request.error = error;
          request.readyState = "done";
          this.error = error;
          const event = fireEvent(request, "error");
          if (event.handlerError && !this._finished) {
            this.error = event.handlerError;
            this.abort();
          } else if (!this._finished && !event.defaultPrevented) {
            const transactionEvent = fireEvent(this, "error", { target: request });
            if (!this._finished && (!transactionEvent.defaultPrevented || transactionEvent.handlerError)) {
              this.error = transactionEvent.handlerError || error;
              this.abort();
            }
          }
        }
      }
      if (request.readyState === "done") this._requests.delete(request);
      this._pending -= 1;
      this._scheduleCommit();
    };
    if (this._active) defer(execute);
    else this._tasks.push(execute);
    return request;
  }

  _scheduleCommit() {
    if (!this._active || this._pending !== 0 || this._finished || this._committing) return;
    defer(() => {
      if (this._active && this._pending === 0 && !this._finished && !this._committing) this._commit();
    });
  }

  async _commit() {
    if (this._finished || this._committing) return;
    this._committing = true;
    try {
      if (this._deleting) {
        await this.db._write(() => this.db._backend.removeDatabase(this.db._key));
        this.db._health.write = "ok";
        this.db._generation++;
        this.db._index = { schema: INDEX_SCHEMA, version: 0, nextBlobId: 1, stores: {} };
      } else if (this._dirty) {
        for (const [id, bytes] of this._stagedBlobs) {
          this._written.push(id);
          await this.db._write(() => this.db._backend.writeBlob(this.db._key, id, bytes));
        }
        await this.db._persist();
      }
    } catch (error) {
      this.error = error;
      await this._discardWrites();
      this.db._reload();
      this._committing = false;
      this._finished = true;
      this.db._scheduler.release(this);
      fireEvent(this, "error", { target: { error } });
      this._notifyFinished("abort", { target: { error } });
      return;
    }
    for (const id of this._garbage) {
      try { await this.db._backend.removeBlob(this.db._key, id); } catch (_) { /* best effort */ }
    }
    this._stagedBlobs.clear();
    this._committing = false;
    this._finished = true;
    this.db._scheduler.release(this);
    this._notifyFinished("complete");
  }

  async _discardWrites() {
    for (const id of this._written) {
      try { await this.db._backend.removeBlob(this.db._key, id); } catch (_) { /* best effort */ }
    }
    this._written = [];
    this._garbage = [];
    this._stagedBlobs.clear();
  }
}

class ObjectStore {
  constructor(transaction, name) {
    this.transaction = transaction;
    this.name = name;
    this.keyPath = null;
    this.autoIncrement = false;
    this.indexNames = createNameList(() => this._state().indexes);
  }

  _state() { return this.transaction.db._index.stores[this.name]; }

  _assertWritable() {
    if (this.transaction.mode === "readonly") {
      throw new Error("ReadOnlyError: the transaction is read-only");
    }
  }

  createIndex(name) {
    this.transaction.db._requireUpgrade(this.transaction);
    const state = this._state();
    if (!state.indexes.includes(name)) state.indexes.push(name);
    this.transaction._dirty = true;
    return new StoreIndex(this, name);
  }

  index(name) {
    if (!this._state().indexes.includes(name)) {
      throw new Error(`NotFoundError: index '${name}' does not exist`);
    }
    return new StoreIndex(this, name);
  }

  get(key) {
    const request = createRequest(this, this.transaction);
    return this.transaction._run(request, () => this.transaction.db._decode(this._state().entries[String(key)], this.transaction._stagedBlobs));
  }

  put(value, key) {
    const request = createRequest(this, this.transaction);
    const transaction = this.transaction;
    if (transaction._finished || transaction._committing) throw new Error("TransactionInactiveError");
    // Capture the caller's view now. Allocate the blob id only after acquiring the write lock.
    const { record, bytes } = transaction.db._encode(value);
    return this.transaction._run(request, () => {
      this._assertWritable();
      if (key === undefined || key === null) throw new Error("DataError: this store uses out-of-line keys");
      const entries = this._state().entries;
      const previous = entries[String(key)];
      if (bytes) record.b = transaction.db._index.nextBlobId;
      if (this.name === "FILE_DATA") validateFileRecord(record);
      if (bytes) {
        transaction.db._index.nextBlobId++;
        transaction._stagedBlobs.set(record.b, bytes);
      }
      if (previous && previous.b != null && !transaction._stagedBlobs.delete(previous.b)) {
        transaction._garbage.push(previous.b);
      }
      entries[String(key)] = record;
      transaction._dirty = true;
      return key;
    });
  }

  add(value, key) { return this.put(value, key); }

  delete(key) {
    const request = createRequest(this, this.transaction);
    return this.transaction._run(request, () => {
      this._assertWritable();
      const entries = this._state().entries;
      const previous = entries[String(key)];
      if (previous) {
        if (previous.b != null && !this.transaction._stagedBlobs.delete(previous.b)) {
          this.transaction._garbage.push(previous.b);
        }
        delete entries[String(key)];
        this.transaction._dirty = true;
      }
      return undefined;
    });
  }

  clear() {
    const request = createRequest(this, this.transaction);
    return this.transaction._run(request, () => {
      this._assertWritable();
      const state = this._state();
      for (const entry of Object.values(state.entries)) {
        if (entry.b != null && !this.transaction._stagedBlobs.delete(entry.b)) {
          this.transaction._garbage.push(entry.b);
        }
      }
      state.entries = {};
      this.transaction._dirty = true;
      return undefined;
    });
  }

  count() {
    const request = createRequest(this, this.transaction);
    return this.transaction._run(request, () => Object.keys(this._state().entries).length);
  }

  getAllKeys() {
    const request = createRequest(this, this.transaction);
    return this.transaction._run(request, () => Object.keys(this._state().entries).sort());
  }

  _openCursor(order, withValues) {
    const transaction = this.transaction;
    const request = createRequest(this, transaction);
    let position = 0;
    let rows = null;
    const cursor = {
      key: undefined, primaryKey: undefined, value: undefined, source: this,
      continue: () => { position += 1; advance(); },
      advance: (count) => { position += Math.max(1, count | 0); advance(); },
    };
    const advance = () => transaction._run(request, () => {
      if (rows === null) rows = order(this._state().entries);
      if (position >= rows.length) return null;
      const row = rows[position];
      cursor.key = row.key;
      cursor.primaryKey = row.primaryKey;
      if (withValues) cursor.value = transaction.db._decode(this._state().entries[row.primaryKey], transaction._stagedBlobs);
      return cursor;
    });
    advance();
    return request;
  }

  openCursor() {
    return this._openCursor((entries) => Object.keys(entries).sort().map((key) => ({ key, primaryKey: key })), true);
  }

  openKeyCursor() {
    return this._openCursor((entries) => Object.keys(entries).sort().map((key) => ({ key, primaryKey: key })), false);
  }
}

class StoreIndex {
  constructor(store, name) {
    this.objectStore = store;
    this.name = name;
    this.keyPath = name;
    this.unique = false;
  }

  _rows(entries) {
    // Only `timestamp` is ever indexed by IDBFS; it is stored as `t`.
    const field = this.name === "timestamp" ? "t" : null;
    return Object.keys(entries)
      .filter((key) => field && entries[key][field] != null)
      .map((key) => ({ sort: entries[key][field], key: new Date(entries[key][field]), primaryKey: key }))
      .sort((a, b) => (a.sort - b.sort) || (a.primaryKey < b.primaryKey ? -1 : a.primaryKey > b.primaryKey ? 1 : 0));
  }

  openKeyCursor() { return this.objectStore._openCursor((entries) => this._rows(entries), false); }
  openCursor() { return this.objectStore._openCursor((entries) => this._rows(entries), true); }
}

class Database {
  constructor(name, backend, health) {
    this._health = health;
    this.name = name;
    this._key = dbKeyFor(name);
    this._backend = backend;
    this._index = null;
    this._scheduler = new TransactionScheduler();
    this._generation = 0;
    this.objectStoreNames = createNameList(() => Object.keys(this._index.stores));
    this.onversionchange = null;
    this.onclose = null;
    this._reload();
  }

  get version() { return this._index.version; }

  _reload() {
    let index;
    try {
      try {
        index = this._backend.loadIndex(this._key);
      } catch (error) {
        if (error instanceof SyntaxError) throw error;
        index = this._backend.loadIndex(this._key);
        if (index === null) throw error;
      }
      if (index !== null) validateIndex(index);
      if (!this._isolated) this._health.read = index === null ? "missing" : "ok";
    } catch (_) {
      this._protect();
      index = null;
    }
    this._index = index || { schema: INDEX_SCHEMA, version: 0, nextBlobId: 1, stores: {} };
  }

  _protect() {
    console.warn("[persistence] stored index is unreadable or incomplete; isolating session");
    this._health.read = "failed";
    this._health.isolated = true;
    this._isolated = true;
    this._backend = createMemoryBackend();
  }

  async _write(operation) {
    try {
      await operation();
    } catch (error) {
      this._health.write = "failed";
      console.warn("[persistence] write failed");
      throw error;
    }
  }

  async _persist() {
    await this._write(() => this._backend.saveIndex(this._key, this._index));
    if (!this._isolated) this._health.write = "ok";
  }

  _encode(value) {
    const record = { t: null, m: null, b: null, n: 0 };
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      record.v = value;
      return { record };
    }
    let bytes;
    const extra = {};
    let hasExtra = false;
    for (const key of Object.keys(value)) {
      const field = value[key];
      if (key === "timestamp" && Object.prototype.toString.call(field) === "[object Date]") {
        record.t = Date.prototype.getTime.call(field);
      } else if (key === "mode" && typeof field === "number") record.m = field;
      else if (key === "contents" && BinaryCodec.toBytes(field)) {
        bytes = new Uint8Array(BinaryCodec.toBytes(field));
        record.n = bytes.length;
      } else {
        extra[key] = field;
        hasExtra = true;
      }
    }
    if (hasExtra) record.x = extra;
    return { record, bytes };
  }

  _decode(record, blobs) {
    if (!record) return undefined;
    if ("v" in record) return record.v;
    const value = Object.assign({}, record.x || {});
    if (record.t != null) value.timestamp = new Date(record.t);
    if (record.m != null) value.mode = record.m;
    if (record.b != null) {
      let bytes;
      try {
        const staged = blobs && blobs.get(record.b);
        bytes = staged ? staged.slice() : this._backend.readBlob(this._key, record.b);
      } catch (error) {
        this._protect();
        throw error;
      }
      if (!bytes || bytes.length !== record.n) {
        this._protect();
        throw new Error(`DataError: the stored contents of blob ${record.b} are missing or truncated`);
      }
      value.contents = bytes;
    }
    return value;
  }

  _requireUpgrade(transaction = this._upgrade) {
    if (!transaction || transaction !== this._upgrade || transaction._finished || transaction._committing) {
      throw new Error("InvalidStateError: schema changes require an active upgrade");
    }
  }

  createObjectStore(name) {
    this._requireUpgrade();
    if (!this._index.stores[name]) this._index.stores[name] = { indexes: [], entries: {} };
    return new ObjectStore(this._upgrade, name);
  }

  deleteObjectStore(name) {
    this._requireUpgrade();
    delete this._index.stores[name];
  }

  transaction(storeNames, mode) {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    for (const name of names) {
      if (!this._index.stores[name]) throw new Error(`NotFoundError: object store '${name}' does not exist`);
    }
    return new Transaction(this, mode === "readwrite" ? "readwrite" : "readonly");
  }

  close() {}
}

/**
 * Creates the object the engine sees as `indexedDB`.
 * @param {object} backend one of the backends above
 */
export function createIndexedDB(backend) {
  const databases = new Map();
  const health = { read: "unknown", write: "unknown", isolated: false };

  function getDatabase(name) {
    let database = databases.get(name);
    if (!database) {
      database = new Database(name, backend, health);
      databases.set(name, database);
    }
    return database;
  }

  return {
    backendKind: backend.kind,
    get durable() { return backend.durable && !health.isolated; },
    get health() { return { ...health }; },

    open(name, version) {
      const request = createRequest(null, null);
      request.onupgradeneeded = null;
      request.onblocked = null;
      let database;
      try {
        database = getDatabase(String(name));
      } catch (error) {
        request.error = error;
        request.readyState = "done";
        defer(() => fireEvent(request, "error"));
        return request;
      }
      const operation = new Transaction(database, "versionchange", (transaction) => {
        const oldVersion = database.version;
        const requested = version === undefined ? Math.max(oldVersion, 1) : Number(version);
        if (!Number.isSafeInteger(requested) || requested < 1 || requested < oldVersion) {
          throw new Error("VersionError: invalid or older database version");
        }
        request.result = database;
        request.readyState = "done";
        if (requested === oldVersion) return;
        database._upgrade = transaction;
        database._index.version = requested;
        transaction._dirty = true;
        request.transaction = transaction;
        transaction._pending++;
        try {
          const event = fireEvent(request, "upgradeneeded", { oldVersion, newVersion: requested });
          if (event.handlerError && !transaction._finished) {
            transaction.error = event.handlerError;
            transaction.abort();
          }
        } finally {
          transaction._pending--;
        }
      });
      operation._onFinish = (type) => {
        if (database._upgrade === operation) database._upgrade = null;
        request.transaction = null;
        request.readyState = "done";
        if (type === "complete") {
          request.result = database;
          fireEvent(request, "success");
        } else {
          request.error = operation.error || new Error("AbortError: upgrade aborted");
          request.result = undefined;
          fireEvent(request, "error");
        }
      };
      return request;
    },

    deleteDatabase(name) {
      const request = createRequest(null, null);
      try {
        const database = getDatabase(String(name));
        const operation = new Transaction(database, "versionchange", (transaction) => {
          if (health.isolated) throw new Error("Stored data protected");
          transaction._deleting = true;
        });
        operation.oncomplete = () => {
          request.readyState = "done";
          fireEvent(request, "success");
        };
        operation.onabort = () => {
          request.error = operation.error || new Error("AbortError: deletion aborted");
          request.readyState = "done";
          fireEvent(request, "error");
        };
      } catch (error) {
        request.error = error;
        request.readyState = "done";
        defer(() => fireEvent(request, "error"));
      }

      return request;
    },
  };
}
