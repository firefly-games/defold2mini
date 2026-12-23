export const text = (value) => typeof value === "string";
export const nonempty = (value) => text(value) && value.trim().length > 0;
export const flag = (value) => typeof value === "boolean";
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const scalar = (value) => text(value) || flag(value) || Number.isFinite(value);
export const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const INVALID = "INVALID_ARGUMENT";

export function matches(args, required, optional = {}) {
  const keys = Object.keys(args);
  return Object.keys(required).every((key) => keys.includes(key) && required[key](args[key])) &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(required, key) ||
      (Object.prototype.hasOwnProperty.call(optional, key) && optional[key](args[key])));
}

// Only for callback APIs. Promise and callback completion may both fire.
export function invoke(call, args, send, project = () => ({}), failure = "HOST_ERROR", timeoutMs = 30000) {
  let waiting = true;
  const timer = setTimeout(() => finish(null, failure === "OUTCOME_UNKNOWN" ? failure : "TIMEOUT"), timeoutMs);
  function finish(data, code) {
    if (!waiting) return;
    waiting = false;
    clearTimeout(timer);
    send(data, code);
  }
  const fail = () => finish(null, failure);
  function success(result) {
    if (!waiting) return;
    try { finish(project(result || {})); } catch (_) { fail(); }
  }
  try {
    const task = call({ ...args, success, fail });
    if (task && typeof task.then === "function") task.then(success, fail);
  } catch (_) { fail(); }
  return () => {
    waiting = false;
    clearTimeout(timer);
  };
}
