import { BinaryCodec } from "../primitives";

const INDEX_SCHEMA = 1;
const FILE_TYPE_MASK = 0xf000;
const REGULAR_FILE = 0x8000;
const DIRECTORY = 0x4000;

/**
 * Start a database without persistent data. Version zero is never written to the host.
 * @returns {object} Mutable index reserved for the first upgrade.
 */
export function emptyIndex() {
  return { schema: INDEX_SCHEMA, version: 0, nextBlobId: 1, stores: Object.create(null) };
}

/**
 * Missing timestamps disappear from IDBFS's cursor. Missing modes make the engine skip intact files.
 * @param {object} record Encoded FILE_DATA entry.
 * @returns {void}
 * @throws {Error} If reconciliation would lose this file or directory.
 */
export function validateFileRecord(record) {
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

/**
 * Verify a complete stored index before exposing it to the engine.
 * @param {object} index Parsed metadata and blob references.
 * @returns {void} Replaces stored dictionaries with prototype-free copies in place.
 * @throws {Error} If the session must isolate unreadable data.
 */
export function validateIndex(index) {
  const dictionary = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (!dictionary(index) || index.schema !== INDEX_SCHEMA || !dictionary(index.stores) ||
      !Number.isSafeInteger(index.version) || index.version < 1 ||
      !Number.isSafeInteger(index.nextBlobId) || index.nextBlobId < 1) throw new Error("Invalid database index");
  if (index.version === 21 && (!index.stores.FILE_DATA || !Array.isArray(index.stores.FILE_DATA.indexes)
      || !index.stores.FILE_DATA.indexes.includes("timestamp"))) throw new Error("Incomplete IDBFS index");
  const ids = new Set();
  // JSON restores ordinary prototypes. Treat every store name and path as a data key.
  index.stores = Object.assign(Object.create(null), index.stores);
  for (const [name, store] of Object.entries(index.stores)) {
    if (!dictionary(store.entries) || !Array.isArray(store.indexes)) throw new Error("Invalid store");
    store.entries = Object.assign(Object.create(null), store.entries);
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

/**
 * Snapshot the caller's bytes before queuing behind another writer.
 * @param {*} value IDBFS entry or inline value.
 * @returns {{record: object, bytes?: Uint8Array}} Metadata and optional bytes, without allocating a blob id.
 */
export function encodeRecord(value) {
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

/**
 * @param {object} [record] Encoded entry, absent for unknown keys.
 * @param {Uint8Array} [bytes] Private copy of this record's blob.
 * @returns {*} Engine value or undefined for a missing entry.
 */
export function decodeRecord(record, bytes) {
  if (!record) return undefined;
  if ("v" in record) return record.v;
  const value = Object.assign({}, record.x || {});
  if (record.t != null) value.timestamp = new Date(record.t);
  if (record.m != null) value.mode = record.m;
  if (record.b != null) value.contents = bytes;
  return value;
}
