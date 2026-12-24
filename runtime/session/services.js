import { registerBusiness } from "./business";
import { registerTransactions } from "./transactions";
import { registerObjects } from "./objects";
import { registerProject } from "./project";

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

export function sessionMethods(runtime, adapter, database, markPlayable, config) {
  const { api, lifecycle } = runtime;
  const listeners = new Set();
  const current = () => ({
    version: lifecycle.version, visible: lifecycle.visible, launch: options(lifecycle.launch), latest: options(lifecycle.latest),
  });
  lifecycle.notify = () => {
    for (const listener of listeners) listener({ version: lifecycle.version, visible: lifecycle.visible });
  };
  const methods = new Map([
    ["runtime.info", { op: "query", call: (_, limits) => ({
      platform: runtime.platform, engineAudio: adapter.engineAudio, pixelRatio: adapter.pixelRatio,
      toolVersion: config.toolVersion, engineVersion: config.engineVersion, bootLayout: config.bootLayout,
      engineSubpackage: config.engineSubpackage || false, contentMountTimeoutMs: config.startTimeoutMs,
      capabilities: Array.from(methods).filter(([, value]) => !value.available || value.available())
        .map(([name]) => name),
      sharing: {
        menu: runtime.platform !== "tiktok" && !!api.onShareAppMessage,
        copy: runtime.platform === "tiktok" && !!api.onCopyUrl, direct: !!api.shareAppMessage,
      },
      storage: { backend: database.backendKind, durable: database.durable, ...database.health }, limits,
    }) }],
    ["package.list", {
      op: "query",
      check: (args) => Object.keys(args).length && !(Object.keys(args).length === 1 &&
        Number.isSafeInteger(args.offset) && args.offset >= 0) && "INVALID_ARGUMENT",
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
  if (api.checkSession) {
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
  registerBusiness(methods, runtime);
  registerTransactions(methods, runtime);
  registerObjects(methods, runtime);
  registerProject(methods, runtime.platform);
  return methods;
}
