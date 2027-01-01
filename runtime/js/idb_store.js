// Defold 1.14.2 uses IDBFS version 21, FILE_DATA and the timestamp index.
// Database owns session health, schema changes and recovery after a failed commit.
import { createMemoryBackend, selectBackend } from "./persistence/backends";
import { decodeRecord, emptyIndex, validateIndex } from "./persistence/records";
import { TransactionScheduler, Transaction, ObjectStore, createNameList, createRequest, defer, fireEvent } from "./persistence/transaction";

export { selectBackend };

function dbKeyFor(name) {
  const text = String(name);
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  const safe = text.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40) || "db";
  return `${safe}-${hash.toString(16)}`;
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
    this._index = index || emptyIndex();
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

  _decode(record, blobs) {
    if (!record || record.b == null) return decodeRecord(record);
    try {
      const staged = blobs && blobs.get(record.b);
      const bytes = staged ? staged.slice() : this._backend.readBlob(this._key, record.b);
      if (!bytes || bytes.length !== record.n) {
        throw new Error(`DataError: the stored contents of blob ${record.b} are missing or truncated`);
      }
      return decodeRecord(record, bytes);
    } catch (error) {
      this._protect();
      throw error;
    }
  }

  _requireUpgrade(transaction = this._upgrade) {
    if (!transaction || transaction !== this._upgrade || transaction._finished || transaction._committing) {
      throw new Error("InvalidStateError: schema changes require an active upgrade");
    }
  }

  createObjectStore(name, options = {}) {
    this._requireUpgrade();
    if (options.keyPath != null || options.autoIncrement) throw new Error("NotSupportedError: use out-of-line keys");
    if (this._index.stores[name]) throw new Error("ConstraintError: duplicate object store");
    this._index.stores[name] = { indexes: [], entries: Object.create(null) };
    return new ObjectStore(this._upgrade, name);
  }

  deleteObjectStore(name) {
    this._requireUpgrade();
    const store = this._index.stores[name];
    if (!store) throw new Error("NotFoundError: unknown object store");
    for (const record of Object.values(store.entries)) this._upgrade.discardBlob(record);
    delete this._index.stores[name];
  }

  transaction(storeNames, mode) {
    if (mode !== undefined && mode !== "readonly" && mode !== "readwrite") {
      throw new Error("NotSupportedError: unsupported transaction mode");
    }
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    if (!names.length) throw new Error("InvalidAccessError: empty transaction scope");
    for (const name of names) {
      if (!this._index.stores[name]) throw new Error(`NotFoundError: object store '${name}' does not exist`);
    }
    return new Transaction(this, mode || "readonly", null, names);
  }

  close() {}
}

/**
 * Creates the object the engine sees as `indexedDB`.
 * @param {object} backend Storage selected for this session.
 * @returns {object} Session-local database factory. Open and delete results arrive through request events.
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
