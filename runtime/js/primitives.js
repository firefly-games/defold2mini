/**
 * Shared low-level primitives for the mini-game runtime.
 *
 * Kept dependency-free and compatible with mini-game JavaScript engines
 * (no Node built-ins, no class private fields, bottom ES exports).
 */

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = (() => {
  const table = new Uint8Array(128).fill(255);
  for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
    table[BASE64_ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

/**
 * @param {string} tag Subsystem label printed on every line.
 * @returns {object} Synchronous console writer.
 */
export function createLogger(tag) {
  const prefix = `[DefoldMiniGame][${tag}]`;
  return {
    log(...args) { console.log(prefix, ...args); },
    warn(...args) { console.warn(prefix, ...args); },
    error(...args) { console.error(prefix, ...args); },
  };
}

/**
 * @param {*} value Host setting to coerce.
 * @param {number} fallback Default for non-positive or non-finite values.
 * @returns {number} Usable setting or fallback.
 */
export function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

// Local DOM listeners only. No application events or cross-session routing.
/**
 * @param {string} [tag] Identifies the local event target in listener errors.
 */
export class DomListeners {
  constructor(tag = "runtime") {
    this._tag = tag;
    this._listeners = new Map();
  }

  on(type, listener) {
    if (!type || !listener) return;
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(listener);
  }

  off(type, listener) {
    const list = this._listeners.get(type);
    if (!list) return;
    list.delete(listener);
    if (!list.size) this._listeners.delete(type);
  }

  has(type) {
    return this._listeners.has(type);
  }

  emit(type, event, thisArg) {
    const onHandler = thisArg && thisArg["on" + type];
    if (typeof onHandler === "function") {
      try {
        onHandler.call(thisArg, event);
      } catch (error) {
        console.error(`[DefoldMiniGame][${this._tag}]`, error);
      }
    }
    const list = this._listeners.get(type);
    if (!list) return;
    for (const listener of Array.from(list)) {
      if (!list.has(listener)) continue;
      try {
        if (typeof listener === "function") {
          listener.call(thisArg, event);
        } else if (listener && typeof listener.handleEvent === "function") {
          listener.handleEvent(event);
        }
      } catch (error) {
        console.error(`[DefoldMiniGame][${this._tag}] event handler failed:`, type, error);
      }
    }
  }
}

export const BinaryCodec = {
  toBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    return null;
  },

  requireBytes(value) {
    const bytes = BinaryCodec.toBytes(value);
    if (!bytes) throw new Error("the host returned a non-binary value for a binary file");
    return bytes;
  },

  toArrayBuffer(value) {
    if (value == null) return undefined;
    if (value instanceof ArrayBuffer) return value;
    if (ArrayBuffer.isView(value)) {
      return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    }
    return value;
  },

  exactBuffer(bytes) {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  },

  encodeBase64(bytes) {
    let out = "";
    const length = bytes.length;
    for (let index = 0; index < length; index += 3) {
      const a = bytes[index];
      const b = index + 1 < length ? bytes[index + 1] : 0;
      const c = index + 2 < length ? bytes[index + 2] : 0;
      out += BASE64_ALPHABET[a >> 2] + BASE64_ALPHABET[((a & 3) << 4) | (b >> 4)];
      out += index + 1 < length ? BASE64_ALPHABET[((b & 15) << 2) | (c >> 6)] : "=";
      out += index + 2 < length ? BASE64_ALPHABET[c & 63] : "=";
    }
    return out;
  },

  decodeBase64(text) {
    const clean = String(text).replace(/[^A-Za-z0-9+/]/g, "");
    const length = Math.floor((clean.length * 3) / 4);
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (let index = 0; index < clean.length; index += 4) {
      const a = BASE64_LOOKUP[clean.charCodeAt(index)];
      const b = BASE64_LOOKUP[clean.charCodeAt(index + 1)];
      const c = index + 2 < clean.length ? BASE64_LOOKUP[clean.charCodeAt(index + 2)] : 0;
      const d = index + 3 < clean.length ? BASE64_LOOKUP[clean.charCodeAt(index + 3)] : 0;
      if (offset < length) bytes[offset++] = (a << 2) | (b >> 4);
      if (offset < length) bytes[offset++] = ((b & 15) << 4) | (c >> 2);
      if (offset < length) bytes[offset++] = ((c & 3) << 6) | d;
    }
    return bytes;
  },
};
