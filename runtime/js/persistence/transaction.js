import { emptyIndex, encodeRecord, validateFileRecord } from "./records";

/**
 * @param {Function} task Run after the caller has installed request handlers.
 * @returns {void} Queues one microtask.
 */
function defer(task) {
  Promise.resolve().then(task);
}

function createEvent(type, target, extra) {
  return Object.assign({
    type,
    target,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
  }, extra || {});
}

/**
 * @param {object} target Request or transaction receiving the event synchronously.
 * @param {string} type Event name without the on prefix.
 * @param {object} [extra] Additional event fields.
 * @returns {object} Carries cancellation and any handler error back to the transaction.
 */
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

/**
 * @param {object} source Owner of the operation.
 * @param {?object} transaction Associated transaction when available.
 * @returns {object} Pending request whose event handlers may be assigned before dispatch.
 */
function createRequest(source, transaction) {
  return {
    result: undefined, error: null, readyState: "pending", source, transaction,
    onsuccess: null, onerror: null,
  };
}

/**
 * @param {Function} getNames Reads names from the current schema.
 * @returns {object} Live list that reflects an upgrade immediately.
 */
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

/**
 * @param {object} db Scheduler and commit owner.
 * @param {string} mode Read, write or schema upgrade access.
 * @param {Function} [start] Upgrade work invoked after acquiring the scheduler.
 * @param {string[]} [names] Snapshot of the store scope. Omitted for schema upgrades.
 */
class Transaction {
  constructor(db, mode, start, names) {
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
    this._scope = names ? new Set(names) : null;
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
    if ((this._scope && !this._scope.has(name)) || !this.db._index.stores[name]) {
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
        this.db._index = emptyIndex();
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

  // Uncommitted blobs can be dropped now. Published ones survive until the new index is durable.
  discardBlob(record) {
    if (record && record.b != null && !this._stagedBlobs.delete(record.b)) this._garbage.push(record.b);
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

function requireFullScan(range, direction = "next") {
  if (range != null || direction !== "next") throw new Error("NotSupportedError: only full forward scans are supported");
}

/**
 * @param {Transaction} transaction Owns this handle until commit, abort or store removal.
 * @param {string} name Store in the transaction scope.
 */
class ObjectStore {
  constructor(transaction, name) {
    this.transaction = transaction;
    this.name = name;
    this.keyPath = null;
    this.autoIncrement = false;
    this.indexNames = createNameList(() => this._state().indexes);
    // Only upgrades can replace a store while the transaction holds its lock.
    this._upgradeStore = transaction.mode === "versionchange" ? transaction.db._index.stores[name] : null;
  }

  _state() {
    const state = this.transaction.db._index.stores[this.name];
    if (!state || (this._upgradeStore && this._upgradeStore !== state)) {
      throw new Error("InvalidStateError: object store was deleted");
    }
    return state;
  }

  _request() {
    if (this._upgradeStore) this._state();
    return createRequest(this, this.transaction);
  }

  _assertWritable() {
    if (this.transaction.mode === "readonly") {
      throw new Error("ReadOnlyError: the transaction is read-only");
    }
  }

  createIndex(name, keyPath = name, options = {}) {
    this.transaction.db._requireUpgrade(this.transaction);
    if (name !== "timestamp" || keyPath !== name || options.unique || options.multiEntry) {
      throw new Error("NotSupportedError: only the IDBFS timestamp index is supported");
    }
    const state = this._state();
    if (state.indexes.includes(name)) throw new Error("ConstraintError: duplicate index");
    state.indexes.push(name);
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
    const request = this._request();
    return this.transaction._run(request, () => this.transaction.db._decode(this._state().entries[String(key)], this.transaction._stagedBlobs));
  }

  put(value, key) { return this._write(value, key, false); }

  add(value, key) { return this._write(value, key, true); }

  _write(value, key, insertOnly) {
    const request = this._request();
    const transaction = this.transaction;
    if (transaction._finished || transaction._committing) throw new Error("TransactionInactiveError");
    // Capture the caller's view now. Allocate the blob id only after acquiring the write lock.
    const { record, bytes } = encodeRecord(value);
    return this.transaction._run(request, () => {
      this._assertWritable();
      if (key === undefined || key === null) throw new Error("DataError: this store uses out-of-line keys");
      const entries = this._state().entries;
      const previous = entries[String(key)];
      if (insertOnly && previous) throw new Error("ConstraintError: duplicate key");
      if (bytes) record.b = transaction.db._index.nextBlobId;
      if (this.name === "FILE_DATA") validateFileRecord(record);
      if (bytes) {
        transaction.db._index.nextBlobId++;
        transaction._stagedBlobs.set(record.b, bytes);
      }
      transaction.discardBlob(previous);
      entries[String(key)] = record;
      transaction._dirty = true;
      return key;
    });
  }

  delete(key) {
    const request = this._request();
    return this.transaction._run(request, () => {
      this._assertWritable();
      const entries = this._state().entries;
      const previous = entries[String(key)];
      if (previous) {
        this.transaction.discardBlob(previous);
        delete entries[String(key)];
        this.transaction._dirty = true;
      }
      return undefined;
    });
  }

  clear() {
    const request = this._request();
    return this.transaction._run(request, () => {
      this._assertWritable();
      const state = this._state();
      for (const entry of Object.values(state.entries)) this.transaction.discardBlob(entry);
      state.entries = Object.create(null);
      this.transaction._dirty = true;
      return undefined;
    });
  }

  count(range) {
    requireFullScan(range);
    const request = this._request();
    return this.transaction._run(request, () => Object.keys(this._state().entries).length);
  }

  getAllKeys(range, limit) {
    requireFullScan(range);
    if (limit !== undefined) throw new Error("NotSupportedError: key limits are not supported");
    const request = this._request();
    return this.transaction._run(request, () => Object.keys(this._state().entries).sort());
  }

  _openCursor(order, withValues) {
    const transaction = this.transaction;
    const request = this._request();
    let position = 0;
    let rows = null;
    const cursor = {
      key: undefined, primaryKey: undefined, value: undefined, source: this,
      continue(key) {
        if (key !== undefined) throw new Error("NotSupportedError: seeking a cursor is not supported");
        this.advance(1);
      },
      advance(count) {
        if (request.readyState !== "done" || !request.result) throw new Error("InvalidStateError: cursor not ready");
        if (!Number.isSafeInteger(count) || count <= 0) throw new TypeError("Expected a positive cursor count");
        position += count;
        advance();
      },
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

  openCursor(range, direction) {
    requireFullScan(range, direction);
    return this._openCursor((entries) => Object.keys(entries).sort().map((key) => ({ key, primaryKey: key })), true);
  }

  openKeyCursor(range, direction) {
    requireFullScan(range, direction);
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

  openKeyCursor(range, direction) {
    requireFullScan(range, direction);
    return this.objectStore._openCursor((entries) => this._rows(entries), false);
  }

  openCursor(range, direction) {
    requireFullScan(range, direction);
    return this.objectStore._openCursor((entries) => this._rows(entries), true);
  }
}

export { TransactionScheduler, Transaction, ObjectStore, createNameList, createRequest, defer, fireEvent };
