import { matches, INVALID } from "./arguments";
import { registerBusiness } from "./business";
import { registerTransactions } from "./transactions";
import { registerObjects } from "./objects";
import { registerWechat } from "./wechat";
import { utf8Bytes } from "./transport";

// The session has one handler per service, including content registrations added later.
class ServiceTable extends Map {
  set(name, service) {
    if (this.has(name)) throw new Error("Duplicate service registration: " + name);
    return super.set(name, service);
  }
}

// Host launch options may contain null, undefined and non-JSON properties.
// Only expose the small subset with portable semantics.
function options(source) {
  const result = {};
  if (typeof source.path === "string") result.path = source.path;
  if (typeof source.scene === "string" || Number.isSafeInteger(source.scene)) result.scene = source.scene;
  if (source.query && typeof source.query === "object") {
    result.query = Object.create(null);
    for (const key of Object.keys(source.query)) {
      const value = source.query[key];
      if (typeof value === "string" || typeof value === "boolean" || Number.isSafeInteger(value)) {
        result.query[key] = value;
      }
    }
  }
  return result;
}

/**
 * Build the per-session service table when Lua first uses the bridge.
 * @param {ReturnType<typeof import("./host").preflight>} runtime Host bindings and lifecycle snapshot.
 * @param {object} adapter Engine audio and display properties.
 * @param {object} database IndexedDB facade, used here to report save health.
 * @param {function(): void} markPlayable Idempotent startup callback.
 * @param {object} config Data from boot_config.js.
 * @param {?ReturnType<typeof import("./diagnostics").createDiagnostics>} [diagnostics] Optional SDK object gauges.
 * @returns {Map<string, import("./transport").SessionService>} Named services with their validation and cleanup.
 */
export function sessionMethods(runtime, adapter, database, markPlayable, config, diagnostics) {
  runtime.bindServices();
  const { api, lifecycle } = runtime;
  const listeners = new Set();
  const current = () => ({
    version: lifecycle.version, visible: lifecycle.visible, launch: options(lifecycle.launch), latest: options(lifecycle.latest),
  });

  lifecycle.notify = () => {
    for (const listener of listeners) listener({ version: lifecycle.version, visible: lifecycle.visible });
  };

  const capabilities = () => Array.from(methods).filter(([, value]) => !value.available || value.available())
    .map(([name]) => name);
  const methods = new ServiceTable([
    ["runtime.info", { op: "query", call: (_, limits) => {
      const names = capabilities();
      const info = {
        platform: runtime.platform, engineAudio: adapter.engineAudio, pixelRatio: adapter.pixelRatio,
        toolVersion: config.toolVersion, engineVersion: config.engineVersion, bootLayout: config.bootLayout,
        engineSubpackage: config.engineSubpackage || false, contentMountTimeoutMs: config.startTimeoutMs,
        capabilities: [], capabilitiesTotal: names.length, capabilitiesTruncated: false,
        sharing: {
          menu: runtime.platform !== "tiktok" && !!api.onShareAppMessage,
          copy: runtime.platform === "tiktok" && !!api.onCopyUrl, direct: !!api.shareAppMessage,
        },
        storage: { backend: database.backendKind, durable: database.durable, ...database.health }, limits,
      };
      let size = utf8Bytes(JSON.stringify({ ok: true, data: info }));
      for (const name of names) {
        const additional = utf8Bytes(JSON.stringify(name)) + Number(info.capabilities.length > 0);
        if (size + additional > limits.resultBytes) break;
        info.capabilities.push(name);
        size += additional;
      }
      info.capabilitiesTruncated = info.capabilities.length < names.length;
      return info;
    } }],
    ["runtime.capabilities", { op: "query",
      check: (args) => !matches(args, {}, { offset: (value) => Number.isSafeInteger(value) && value >= 0 }) && INVALID,
      call: ({ offset = 0 }) => {
        const names = capabilities();
        const end = Math.min(offset + 32, names.length);
        return { offset, total: names.length, names: names.slice(offset, end), nextOffset: end < names.length ? end : false };
      },
    }],
    ["package.list", {
      op: "query",
      check: (args) => !matches(args, {}, { offset: (value) => Number.isSafeInteger(value) && value >= 0 }) && INVALID,
      call: ({ offset = 0 }) => ({
        total: config.subpackages.length, names: config.subpackages.slice(offset, offset + 64),
      }),
    }],
    ["startup.first_playable", { op: "command", call: markPlayable }],
    ["lifecycle.current", { op: "query", call: current }],
    ["lifecycle.changed", { op: "subscribe", call(_, send) {
      listeners.add(send);
      return () => listeners.delete(send);
    } }],
  ]);

  if (runtime.platform !== "wechat" && api.checkSession) {
    methods.set("account.check_session", { op: "request", call(_, send) {
      const timer = setTimeout(() => send(null, "TIMEOUT"), 10000);
      const success = () => send({ valid: true });
      const fail = (reason) => {
        const message = String(reason && (reason.errMsg || reason.message) || "");
        if (/expired|invalid session|session invalid/i.test(message)) send({ valid: false });
        else send(null, "HOST_ERROR");
      };
      try {
        const task = api.checkSession({ success, fail });
        if (task && typeof task.then === "function") task.then(success, fail);
      } catch (_) { send(null, "HOST_ERROR"); }
      return () => clearTimeout(timer);
    } });
  }

  // Domain policies retain ownership; plain WeChat native services are generated only below.
  registerBusiness(methods, runtime);
  registerTransactions(methods, runtime);
  registerObjects(methods, runtime, diagnostics);
  registerWechat(methods, runtime);
  return methods;
}
