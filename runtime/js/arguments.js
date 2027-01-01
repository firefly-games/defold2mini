/** @internal */
export const text = (value) => typeof value === "string";
/** @internal */
export const nonempty = (value) => text(value) && value.trim().length > 0;
/** @internal */
export const flag = (value) => typeof value === "boolean";
/** @internal */
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
/** @internal */
export const scalar = (value) => text(value) || flag(value) || Number.isFinite(value);
/** @internal */
export const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const INVALID = "INVALID_ARGUMENT";

/**
 * @param {object} args Decoded ABI arguments.
 * @param {object} required Validators for mandatory keys.
 * @param {object} [optional] Validators applied only to supplied keys.
 * @returns {boolean} False for missing, invalid or undeclared fields.
 */
export function matches(args, required, optional = {}) {
  const keys = Object.keys(args);
  return Object.keys(required).every((key) => keys.includes(key) && required[key](args[key])) &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(required, key) ||
      (Object.prototype.hasOwnProperty.call(optional, key) && optional[key](args[key])));
}

/**
 * Accept the first callback, promise settlement or timeout from a host operation.
 * @param {Function} call Host method already bound to its receiver.
 * @param {object} args Arguments forwarded with success and fail callbacks attached.
 * @param {Function} send Enqueue the terminal result or its ABI error code.
 * @param {Function} [project] Select the allowed fields from a successful response.
 * @param {string} [failure] Error code used for a host failure.
 * @param {number} [timeoutMs] Maximum time to wait for delivery, in milliseconds.
 * @param {Function} [onFailure] Optional diagnostic counter. Receives only a fixed stage name.
 * @returns {function(): void} Stops delivery and clears the timer. Native work may continue.
 */
export function invoke(call, args, send, project = () => ({}), failure = "HOST_ERROR", timeoutMs = 30000, onFailure) {
  let waiting = true;
  const timer = setTimeout(() => finish(null, failure === "OUTCOME_UNKNOWN" ? failure : "TIMEOUT"), timeoutMs);
  function finish(data, code) {
    if (!waiting) return;
    waiting = false;
    clearTimeout(timer);
    send(data, code);
  }
  function failed(stage) {
    if (waiting && onFailure) onFailure(stage);
    finish(null, failure);
  }
  function success(result) {
    if (!waiting) return;
    try { finish(project(result || {})); } catch (_) { failed("projection"); }
  }
  try {
    const task = call({ ...args, success, fail: () => failed("fail") });
    if (task && typeof task.then === "function") task.then(success, () => failed("reject"));
  } catch (_) { failed("exception"); }
  return () => {
    waiting = false;
    clearTimeout(timer);
  };
}
