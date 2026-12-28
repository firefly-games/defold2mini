/**
 * Lua ⇄ JavaScript bridge for the `minigame` Lua module.
 *
 * Mini-game hosts disable eval(), so Defold's html5.run() cannot execute
 * JavaScript. The exporter redirects the engine's single eval call to
 * `bridge.run`, which accepts a fixed handshake string and JSON commands only.
 * Lua sends a command with html5.run() and reads the JSON reply; asynchronous
 * results and host events are queued here and drained by a `poll` command once
 * per frame.
 *
 * The bridge never touches a provider directly: every call goes through the
 * selected PlatformRuntime, is capability-checked first, and respects the
 * host-specific block list below.
 */

import { BRIDGE_ABI_VERSION } from "./platform_runtime";
import { BinaryCodec } from "./primitives";

const BRIDGE_BRAND = "defold-mini-game-bridge";

/**
 * The exact expression the Lua module evaluates to find the bridge. In a
 * normal browser it evaluates to an empty string; in a mini game the bridge
 * recognises it without evaluating anything.
 */
const HANDSHAKE_EXPRESSION = "typeof DefoldMiniGameBridge==='object'?DefoldMiniGameBridge.handshake():''";

const MAX_QUEUED_EVENTS = 2000;

/**
 * Host APIs that must not be reached through the bridge. Each entry records
 * why, so the error returned to Lua explains the restriction.
 */
const BLOCKED_APIS = {
  tiktok: {
    getStorageInfoSync: "it can terminate the TikTok host process",
    getStorageInfo: "it can terminate the TikTok host process",
    getBatteryInfo: "it can terminate the TikTok host process",
    getBatteryInfoSync: "it can terminate the TikTok host process",
    getFileSystemManager: "file-system calls can terminate the TikTok host process",
  },
};

const FORBIDDEN_PROPS = new Set(["__proto__", "constructor", "prototype"]);

function resolvePropertyOwner(target, prop) {
  if (typeof prop !== "string" || prop === "") return { error: "a property name is required" };
  if (!prop.includes(".")) {
    if (FORBIDDEN_PROPS.has(prop)) return { error: `property '${prop}' cannot be accessed` };
    return { owner: target, key: prop };
  }
  const parts = prop.split(".");
  let owner = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const segment = parts[index];
    if (!segment || FORBIDDEN_PROPS.has(segment)) return { error: `property '${prop}' cannot be accessed` };
    owner = owner[segment];
    if (owner == null || (typeof owner !== "object" && typeof owner !== "function")) {
      return { error: `property '${parts.slice(0, index + 1).join(".")}' is not an object` };
    }
  }
  const key = parts[parts.length - 1];
  if (!key || FORBIDDEN_PROPS.has(key)) return { error: `property '${prop}' cannot be accessed` };
  return { owner, key };
}

function formatError(error) {
  if (error == null) return "unknown error";
  if (typeof error === "string") return error;
  const parts = [];
  if (error.errCode !== undefined) parts.push(`code=${error.errCode}`);
  else if (error.errNo !== undefined) parts.push(`code=${error.errNo}`);
  if (error.errMsg) parts.push(String(error.errMsg));
  else if (error.message) parts.push(String(error.message));
  if (parts.length > 0) return parts.join(" ");
  try { return JSON.stringify(error); } catch (_) { return String(error); }
}

/** Converts a host value into something JSON can carry to Lua. */
function toWire(value, depth = 0) {
  if (value === undefined || typeof value === "function") return undefined;
  if (value === null || typeof value !== "object") {
    return (typeof value === "number" && !Number.isFinite(value)) ? null : value;
  }
  const bytes = BinaryCodec.toBytes(value);
  if (bytes) return { __binary: "base64", data: BinaryCodec.encodeBase64(bytes) };
  if (depth > 8) return null;
  if (Array.isArray(value)) return value.map((item) => toWire(item, depth + 1) ?? null);
  const out = {};
  for (const key of Object.keys(value)) {
    let field;
    try { field = value[key]; } catch (_) { continue; }
    const converted = toWire(field, depth + 1);
    if (converted !== undefined) out[key] = converted;
  }
  return out;
}

/** Converts a value decoded from Lua's JSON into what host APIs expect. */
function fromWire(value, depth = 0) {
  if (value === null || typeof value !== "object" || depth > 8) return value;
  if (Array.isArray(value)) return value.map((item) => fromWire(item, depth + 1));
  if (value.__binary === "base64" && typeof value.data === "string") {
    return BinaryCodec.exactBuffer(BinaryCodec.decodeBase64(value.data));
  }
  const out = {};
  for (const key of Object.keys(value)) out[key] = fromWire(value[key], depth + 1);
  return out;
}

class MiniGameBridge {
  constructor(runtime, details = {}) {
    this._runtime = runtime;
    this._api = runtime.api;
    this._details = details;
    this._blocked = BLOCKED_APIS[runtime.platform] || {};
    this._queue = [];
    this._subscriptions = new Map();
    this._handles = new Map();
    this._releasing = new Set();
    this._destroying = new Map();
    this._dropped = 0;
    // Every Lua state that finds the bridge is a client of its own.
    this._nextClient = 1;
    this._shareContent = null;
    this._shareBound = false;

    this.brand = BRIDGE_BRAND;
    this.abi = BRIDGE_ABI_VERSION;
    this.handshake = this.handshake.bind(this);
    this.run = this.run.bind(this);
    this.emit = this.emit.bind(this);
    this._operations = this._buildOperations();
  }

  get pending() { return this._queue.length; }
  get handleCount() { return this._handles.size; }
  get subscriptionCount() { return this._subscriptions.size; }

  emit(event) {
    if (this._queue.length >= MAX_QUEUED_EVENTS) {
      this._queue.shift();
      this._dropped += 1;
      if (this._dropped === 1 || this._dropped % 500 === 0) {
        console.warn(
          `[DefoldMiniGame][bridge] ${this._dropped} events were dropped; call minigame.update() every frame to drain them`,
        );
      }
    }
    this._queue.push(event);
  }

  _ok(data) {
    const reply = { ok: true };
    const wire = toWire(data);
    if (wire !== undefined) reply.data = wire;
    return reply;
  }

  _fail(message) {
    return { ok: false, error: String(message) };
  }

  _resolveApi(name) {
    if (typeof name !== "string" || name === "") return { error: "an API name is required" };
    if (!this._runtime.available) return { error: "no mini-game host API is available" };
    if (Object.prototype.hasOwnProperty.call(this._blocked, name)) {
      return {
        error: `${this._runtime.apiPrefix}.${name} is blocked on ${this._runtime.platform}: ${this._blocked[name]}`,
      };
    }
    if (typeof this._api[name] !== "function") {
      return { error: `${this._runtime.apiPrefix}.${name} is not supported by this host` };
    }
    return { fn: this._api[name] };
  }

  _unsubscribe(subscription) {
    subscription.active = false;
    const offName = subscription.event.replace(/^on/, "off");
    const off = subscription.target[offName];
    if (typeof off === "function") {
      try { off.call(subscription.target, subscription.handler); } catch (_) { /* best effort */ }
    }
  }

  _resolveHandle(handle) {
    const target = this._handles.get(handle);
    if (this._releasing.has(handle)) return { error: "the object is being released" };
    return target ? { target } : { error: `unknown object handle ${handle}` };
  }

  _settle(id, result, live) {
    if (id == null) return false;
    if (result && typeof result.then === "function") {
      result.then(
        (value) => { if (!live || live()) this.emit({ id, ok: true, data: toWire(value) }); },
        (error) => { if (!live || live()) this.emit({ id, ok: false, error: formatError(error), data: toWire(error) }); },
      );
      return true;
    }
    return false;
  }

  handshake() {
    const system = this._runtime.getSystemInfo();
    const details = this._details;
    return {
      brand: BRIDGE_BRAND,
      abi: BRIDGE_ABI_VERSION,
      platform: this._runtime.platform,
      apiPrefix: this._runtime.apiPrefix,
      capabilities: this._runtime.capabilities,
      toolVersion: details.toolVersion || "",
      engineAudio: details.engineAudio === true,
      persistence: details.persistence || "memory",
      pixelRatio: details.pixelRatio || 1,
      subpackages: Array.isArray(details.subpackages) ? details.subpackages.map(String) : [],
      engineSubpackage: details.engineSubpackage || false,
      contentMountTimeoutMs: details.contentMountTimeoutMs,
      system: toWire({
        platform: system.platform, system: system.system, model: system.model, brand: system.brand,
        language: system.language, version: system.version, SDKVersion: system.SDKVersion,
        pixelRatio: system.pixelRatio, windowWidth: system.windowWidth, windowHeight: system.windowHeight,
        screenWidth: system.screenWidth, screenHeight: system.screenHeight,
        statusBarHeight: system.statusBarHeight, safeArea: system.safeArea,
      }),
    };
  }

  _buildOperations() {
    const self = this;
    const details = this._details;
    return {
      info() {
        return self._ok(self.handshake());
      },

      poll(command) {
        if (self._queue.length === 0) return "";
        const client = command && command.client != null ? `${command.client}:` : null;
        if (client === null) return self._queue.splice(0, self._queue.length);
        const mine = [];
        const others = [];
        for (const event of self._queue) (String(event.id).startsWith(client) ? mine : others).push(event);
        if (mine.length === 0) return "";
        self._queue.length = 0;
        for (const event of others) self._queue.push(event);
        return mine;
      },

      has(command) {
        const names = Array.isArray(command.apis) ? command.apis : [];
        const result = {};
        for (const name of names) result[name] = !self._resolveApi(name).error;
        return self._ok(result);
      },

      call(command) {
        const resolved = self._resolveApi(command.api);
        if (resolved.error) return self._fail(resolved.error);
        const id = command.id;
        const options = Object.assign({}, fromWire(command.args) || {});
        options.success = (res) => self.emit({ id, ok: true, data: toWire(res) });
        options.fail = (error) => self.emit({ id, ok: false, error: formatError(error), data: toWire(error) });
        let task;
        try {
          if (details.packages && details.packages.knows(options.name) && command.api === "loadSubpackage") {
            task = details.packages.load(options);
          } else if (details.packages && command.api === "preDownloadSubpackage" && options.packageType === "normal") {
            task = details.packages.prefetch(options);
          } else {
            task = resolved.fn.call(self._api, options);
          }
        } catch (error) {
          return self._fail(formatError(error));
        }
        if (command.handle != null && task && typeof task === "object") self._handles.set(command.handle, task);
        return self._ok();
      },

      first_playable() {
        if (typeof details.markFirstPlayable === "function") details.markFirstPlayable();
        return self._ok();
      },

      stage_archive(command) {
        if (typeof details.stageArchive !== "function" || command.id == null) {
          return self._fail("content archive staging is not available");
        }
        self._settle(command.id, details.stageArchive(command.name));
        return self._ok();
      },

      release_archive(command) {
        if (typeof details.releaseArchive !== "function") {
          return self._fail("content archive release is not available");
        }
        details.releaseArchive(command.name, command.path);
        return self._ok();
      },

      sync(command) {
        const resolved = self._resolveApi(command.api);
        if (resolved.error) return self._fail(resolved.error);
        const args = Array.isArray(command.args) ? fromWire(command.args) : [];
        try {
          return self._ok(resolved.fn.apply(self._api, args));
        } catch (error) {
          return self._fail(formatError(error));
        }
      },

      on(command) {
        const resolved = self._resolveApi(command.event);
        if (resolved.error) return self._fail(resolved.error);
        const id = command.id;
        const subscription = { target: resolved.target || self._api, event: command.event, active: true };
        const handler = (res) => {
          if (subscription.active) self.emit({ id, ok: true, data: toWire(res) });
        };
        subscription.handler = handler;
        try {
          resolved.fn.call(self._api, handler);
        } catch (error) {
          return self._fail(formatError(error));
        }
        self._subscriptions.set(id, subscription);
        return self._ok();
      },

      off(command) {
        const subscription = self._subscriptions.get(command.id);
        if (!subscription) return self._ok();
        self._subscriptions.delete(command.id);
        self._unsubscribe(subscription);
        return self._ok();
      },

      new(command) {
        const resolved = self._resolveApi(command.api);
        if (resolved.error) return self._fail(resolved.error);
        if (command.handle == null) return self._fail("an object handle is required");
        if (self._handles.has(command.handle)) return self._fail("object handle already owned");
        const args = Array.isArray(command.args)
          ? fromWire(command.args)
          : (command.args === undefined ? [] : [fromWire(command.args)]);
        let object;
        try {
          object = resolved.fn.apply(self._api, args);
        } catch (error) {
          return self._fail(formatError(error));
        }
        if (!object || (typeof object !== "object" && typeof object !== "function")) {
          return self._fail(`${self._runtime.apiPrefix}.${command.api} did not return an object`);
        }
        self._handles.set(command.handle, object);
        return self._ok();
      },

      invoke(command) {
        const resolved = self._resolveHandle(command.handle);
        if (resolved.error) return self._fail(resolved.error);
        const method = resolved.target[command.method];
        if (typeof method !== "function") return self._fail(`the object has no method '${command.method}'`);
        const args = Array.isArray(command.args) ? fromWire(command.args) : [];
        let result;
        try {
          result = method.apply(resolved.target, args);
        } catch (error) {
          return self._fail(formatError(error));
        }
        if (self._settle(command.id, result, () => self._handles.get(command.handle) === resolved.target && !self._releasing.has(command.handle))) return { ok: true, async: true };
        if (result && typeof result.then === "function") {
          result.then(() => {}, () => {});
          return { ok: true, async: true };
        }
        return self._ok(result);
      },

      listen(command) {
        const resolved = self._resolveHandle(command.handle);
        if (resolved.error) return self._fail(resolved.error);
        const register = resolved.target[command.event];
        if (typeof register !== "function") return self._fail(`the object has no event '${command.event}'`);
        const id = command.id;
        const subscription = { target: resolved.target || self._api, event: command.event, active: true };
        const handler = (res) => {
          if (subscription.active) self.emit({ id, ok: true, data: toWire(res) });
        };
        subscription.handler = handler;
        try {
          register.call(resolved.target, handler);
        } catch (error) {
          return self._fail(formatError(error));
        }
        self._subscriptions.set(id, subscription);
        return self._ok();
      },

      get(command) {
        const resolved = self._resolveHandle(command.handle);
        if (resolved.error) return self._fail(resolved.error);
        const path = resolvePropertyOwner(resolved.target, command.prop);
        if (path.error) return self._fail(path.error);
        try {
          return self._ok(path.owner[path.key]);
        } catch (error) {
          return self._fail(formatError(error));
        }
      },

      set(command) {
        const resolved = self._resolveHandle(command.handle);
        if (resolved.error) return self._fail(resolved.error);
        const path = resolvePropertyOwner(resolved.target, command.prop);
        if (path.error) return self._fail(path.error);
        try {
          path.owner[path.key] = fromWire(command.value);
        } catch (error) {
          return self._fail(formatError(error));
        }
        return self._ok();
      },

      release(command) {
        const target = self._handles.get(command.handle);
        self._releasing.add(command.handle);
        for (const [id, subscription] of [...self._subscriptions]) {
          if (subscription.target === target) {
            self._subscriptions.delete(id);
            self._unsubscribe(subscription);
            self._queue = self._queue.filter((event) => event.id !== id);
          }
        }
        let cleanup = self._destroying.get(command.handle);
        if (!cleanup && target && command.destroy !== false && typeof target.destroy === "function") {
          let result;
          try { result = target.destroy(); } catch (error) {
            console.warn("[minigame] native resource cleanup failed");
            return self._fail(formatError(error));
          }
          if (result && typeof result.then === "function") {
            cleanup = Promise.resolve(result).then(() => {
              self._handles.delete(command.handle);
              self._releasing.delete(command.handle);
              self._destroying.delete(command.handle);
            }, (error) => {
              self._destroying.delete(command.handle);
              throw error;
            });
            self._destroying.set(command.handle, cleanup);
            cleanup.catch(() => console.warn("[minigame] native resource cleanup failed"));
          }
        }
        if (cleanup) {
          if (self._settle(command.id, cleanup)) return { ok: true, async: true };
          return self._ok();
        }
        self._handles.delete(command.handle);
        self._releasing.delete(command.handle);
        return self._ok();
      },

      share(command) {
        const resolved = self._resolveApi("onShareAppMessage");
        if (resolved.error) return self._fail(resolved.error);
        self._shareContent = fromWire(command.content) || {};
        if (!self._shareBound) {
          try {
            resolved.fn.call(self._api, () => self._shareContent);
          } catch (error) {
            return self._fail(formatError(error));
          }
          self._shareBound = true;
        }
        return self._ok();
      },

      log(command) {
        const level = command.level === "error" ? "error" : command.level === "warn" ? "warn" : "log";
        console[level]("[DefoldMiniGame][lua]", String(command.message));
        return self._ok();
      },
    };
  }

  /**
   * Entry point the engine calls in place of eval().
   * @param {string} code the string passed to html5.run()
   * @returns {string}
   */
  run(code) {
    if (code === HANDSHAKE_EXPRESSION) {
      const reply = this.handshake();
      reply.client = `c${this._nextClient}`;
      this._nextClient += 1;
      return JSON.stringify(reply);
    }
    if (typeof code !== "string" || code.charCodeAt(0) !== 123 /* { */) {
      throw new Error(
        "html5.run() cannot evaluate JavaScript in a mini game because the host disables eval(); "
        + "use the minigame Lua module instead",
      );
    }
    let command;
    try {
      command = JSON.parse(code);
    } catch (error) {
      return JSON.stringify(this._fail(`the bridge command is not valid JSON: ${error.message}`));
    }
    const operation = Object.prototype.hasOwnProperty.call(this._operations, command.op)
      ? this._operations[command.op]
      : null;
    if (!operation) return JSON.stringify(this._fail(`unknown bridge operation '${command.op}'`));
    let reply;
    try {
      reply = operation(command);
    } catch (error) {
      reply = this._fail(formatError(error));
    }
    return typeof reply === "string" ? reply : JSON.stringify(reply);
  }
}

function createBridge(runtime, details = {}) {
  return new MiniGameBridge(runtime, details);
}

export {
  BLOCKED_APIS,
  BRIDGE_BRAND,
  HANDSHAKE_EXPRESSION,
  MiniGameBridge,
  createBridge,
  formatError,
  fromWire,
  toWire,
};
