import { WECHAT_APIS, WECHAT_TYPES } from "./wechat_generated";
import { invoke, INVALID } from "./arguments";
import { registerBusiness } from "./business";
import { registerTransactions } from "./transactions";
import { registerObjects } from "./objects";
import { registerGameServices } from "./wechat_game";

/**
 * Bind only the native methods owned by this platform at first SDK use.
 * @param {string} target Exported host name.
 * @param {function(string): void} bind Capture a host method with its original receiver.
 * @returns {void} Binds methods without registering any listeners.
 * @throws {Error} The entry selected the wrong platform module.
 */
export function bindPlatform(target, bind) {
  if (target !== "wechat") throw new Error("Expected WeChat");
  for (const { name, off } of WECHAT_APIS) {
    bind(name);
    if (off) bind(off);
  }
  for (const name of ["onShareAppMessage", "offShareAppMessage", "onShareTimeline", "offShareTimeline",
    "getUpdateManager", "getGameRecorder", "operateGameRecorderVideo", "getOpenDataContext", "createUserInfoButton",
    "requestMidasPayment", "createGameClubButton", "createPageManager"]) {
    bind(name);
  }
}

/**
 * Register this platform's SDK methods in capability discovery order.
 * @param {Map<string, import("./transport").SessionService>} methods Session-owned service table.
 * @param {object} runtime Bound host methods and lifecycle state.
 * @param {object|null} [diagnostics] Optional resource counters.
 * @param {object} [config] Exported public settings.
 * @param {object} [adapter] Display and frame hooks.
 * @returns {void} Installs handlers in the session table. The bridge disposes them at shutdown.
 * @throws {Error} A service name is already registered.
 */
export function registerServices(methods, runtime, diagnostics, config = {}, adapter) {
  registerGameServices(methods, runtime, config.features, adapter);
  registerBusiness(methods, runtime);
  registerTransactions(methods, runtime);
  registerObjects(methods, runtime, diagnostics);
  registerWechat(methods, runtime, diagnostics);
}

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Upstream calls promise/reason strings, but hosts deliver native Promise/Error objects.
// Keep only a bounded message; never serialize the promise or arbitrary object properties.
function rejectionReason(value) {
  let reason = "Unknown rejection";
  try {
    if (["string", "number", "boolean"].includes(typeof value)) reason = String(value);
    else if (value && typeof value.message === "string") reason = value.message;
  } catch (_) { /* unreadable host object */ }
  return Array.from(reason.slice(0, 1024)).slice(0, 512).join("");
}

// Inputs are strict; outputs copy only declared JSON fields actually supplied by this host version.
function typed(schema, value, input = false, resultMethod) {
  if (typeof schema === "number") schema = WECHAT_TYPES[schema];
  if (typeof schema === "string") {
    if (typeof value === schema && (schema !== "number" || Number.isFinite(value))) return value;
    throw new Error(INVALID);
  }

  if (own(schema, "literal")) {
    if (value === schema.literal) return value;
    throw new Error(INVALID);
  }

  if (schema.union) {
    for (const member of schema.union) {
      try { return typed(member, value, input); } catch (_) { /* try the next declared alternative */ }
    }
    throw new Error(INVALID);
  }

  if (own(schema, "array")) {
    if (input && object(value) && Object.keys(value).length === 0) return [];
    if (!Array.isArray(value)) throw new Error(INVALID);
    // Array.from visits holes too, so sparse host arrays cannot turn into JSON null entries.
    return Array.from(value, (child) => typed(schema.array, child, input));
  }
  if (!object(value)) throw new Error(INVALID);

  const result = Object.create(null);
  for (const key of Object.keys(schema.fields)) {
    const field = schema.fields[key];
    let child = own(value, key) ? value[key] : undefined;
    if (child === undefined) {
      if (input && !field.optional) throw new Error(INVALID);
      continue;
    }
    // WeChat DevTools 3.18.1 returns a number where the declaration promises a string.
    if (resultMethod === "getDeviceInfo" && key === "memorySize" && Number.isFinite(child)) {
      child = String(child);
    }
    result[key] = typed(field.type, child, input);
  }

  for (const key of Object.keys(value)) {
    if (own(schema.fields, key)) continue;
    if (!input && schema.omit && schema.omit.includes(key)) continue;
    if (own(schema, "record")) result[key] = typed(schema.record, value[key], input);
    else if (input) throw new Error(INVALID);
  }

  return result;
}

/**
 * Register the reviewed WeChat declaration subset. Each event owns one exact native listener until stop/detach.
 * @param {Map<string, import("./transport").SessionService>} methods Session method table.
 * @param {object} runtime Bound API and platform. Skip missing methods and incomplete listener pairs.
 * @param {object} [diagnostics] Optional failure stage counters.
 * @returns {void} Invalid inputs fail before dispatch. Stopping a request cancels delivery only.
 */
export function registerWechat(methods, { platform, api }, diagnostics) {
  if (platform !== "wechat") return;

  for (const entry of WECHAT_APIS) {
    if (typeof api[entry.name] !== "function" || entry.off && typeof api[entry.off] !== "function") continue;
    methods.set("wx." + entry.name, {
      op: entry.op,
      check(args) {
        try { typed(entry.args, args, true); } catch (_) { return INVALID; }
      },

      call(args, send) {
        const project = (value) => {
          // A non-editable dialog has no text field on some clients.
          if (entry.name === "showModal" && !args.editable && value && value.content === undefined) {
            value = { ...value, content: "" };
          }
          const result = typed(entry.result, entry.projection === "rejection"
            ? { reason: rejectionReason(value && value.reason) } : value, false, entry.name);
          if (entry.name === "login" && (!result.code || !result.code.trim())) throw new Error("Missing login code");
          return result;
        };
        const input = typed(entry.args, args, true);
        const parameters = entry.form === "positional" ? entry.parameters.map((name) => input[name]) : [];
        if (entry.op === "query") return project(api[entry.name](...parameters));
        if (entry.op === "command") {
          const result = api[entry.name](...parameters);
          if (result && typeof result.then === "function") result.then(undefined, () => console.warn("[wechat] command rejected"));
          return;
        }
        if (entry.op === "request") {
          const call = entry.form === "callback" ? (options) => api[entry.name](options.success) : api[entry.name];
          const failed = diagnostics && entry.name === "checkSession" ? diagnostics.checkSessionFailed : undefined;
          return invoke(call, input, send, project, entry.failure || "HOST_ERROR", undefined, failed);
        }

        let live = true;
        const listener = (value) => {
          if (!live) return;
          try { send(project(value === undefined ? {} : value)); } catch (_) { send(null, "HOST_ERROR"); }
        };

        const stop = () => {
          if (!live) return;
          live = false;
          api[entry.off](listener);
        };

        try { api[entry.name](listener); } catch (error) {
          stop();
          throw error;
        }
        return stop;
      },
    });
  }
}
