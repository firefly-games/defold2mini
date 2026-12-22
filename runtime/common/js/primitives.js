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

function createLogger(tag) {
  const prefix = `[DefoldMiniGame][${tag}]`;
  return {
    log(...args) { console.log(prefix, ...args); },
    warn(...args) { console.warn(prefix, ...args); },
    error(...args) { console.error(prefix, ...args); },
  };
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function defineSafeProperty(target, key, value) {
  if (!target) return;
  try {
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
  } catch (_) {
    try { target[key] = value; } catch (_2) { /* read-only host object */ }
  }
}

function publishGlobal(targets, key, value) {
  for (const target of new Set(targets)) {
    defineSafeProperty(target, key, value);
  }
}

class EventBus {
  constructor(tag = "runtime") {
    this._tag = tag;
    this._listeners = new Map();
  }

  on(type, listener) {
    if (!type || !listener) return;
    let list = this._listeners.get(type);
    if (!list) {
      list = [];
      this._listeners.set(type, list);
    }
    if (list.indexOf(listener) === -1) list.push(listener);
  }

  off(type, listener) {
    const list = this._listeners.get(type);
    if (!list) return;
    const index = list.indexOf(listener);
    if (index !== -1) list.splice(index, 1);
  }

  has(type) {
    const list = this._listeners.get(type);
    return !!list && list.length > 0;
  }

  emit(type, event, options = {}) {
    const { thisArg = undefined, onHandler = null } = options;
    if (typeof onHandler === "function") {
      try {
        onHandler.call(thisArg, event);
      } catch (error) {
        console.error(`[DefoldMiniGame][${this._tag}]`, error);
      }
    }
    const list = this._listeners.get(type);
    if (!list || list.length === 0) return;
    for (const listener of list.slice()) {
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

const BinaryCodec = {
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

export {
  BinaryCodec,
  EventBus,
  createLogger,
  defineSafeProperty,
  positiveNumber,
  publishGlobal,
};
