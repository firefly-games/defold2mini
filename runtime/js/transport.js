// ABI 2 owns only transport state. Host actions live in services.js.
export const limits = Object.freeze({
  requests: 32, subscriptions: 8, resources: 16, requestBytes: 4096, resultBytes: 4096,
  queueItems: 64, queueBytes: 65536, batchItems: 16, batchBytes: 16384,
  deliveryItems: 64, deliveryBytes: 65536, deliveryMs: 5000, depth: 12,
});
export const probe = '"defold-minigame:probe"';
export const identity = '{"brand":"defold-minigame","abi":2}';
const terminalBytes = 192;
const diagnosticErrors = new Set([
  "HOST_ERROR", "BUSY", "UNSUPPORTED", "INVALID_ARGUMENT", "TOO_LARGE", "ABI_MISMATCH",
  "OUTCOME_UNKNOWN", "UNAVAILABLE", "TIMEOUT", "FORBIDDEN", "RELEASED",
]);
const shapes = new Map([
  ["query", ["method", "args"]], ["command", ["method", "args"]],
  ["request", ["method", "args", "id"]], ["subscribe", ["method", "args", "id"]],
  ["stop", ["id"]], ["poll", []],
]);
function error(code) {
  if (typeof code !== "string" || !code || code.length > limits.resultBytes) code = "HOST_ERROR";
  return { code, message: code };
}
function failure(code) {
  const reply = JSON.stringify({ ok: false, error: error(code) });
  return bytes(reply) <= limits.resultBytes ? reply : JSON.stringify({ ok: false, error: error("HOST_ERROR") });
}
const success = (data) => JSON.stringify({ ok: true, data });
const accepted = success({});
const emptyBatch = success({ items: [] });
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * @param {string} text Serialized bridge payload.
 * @returns {number} UTF-8 size charged against the transport quota.
 */
function bytes(text) {
  let count = 0;
  for (const c of text) {
    const code = c.codePointAt(0);
    count += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return count;
}

export { bytes as utf8Bytes };

function valid(value, depth = 0) {
  if (depth > limits.depth || value == null) return false;
  if (typeof value === "number") return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (typeof value === "object" && typeof value.toJSON === "function") return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(value, i) || !valid(value[i], depth + 1)) return false;
    }
    return true;
  }
  if (typeof value === "object") {
    return Object.prototype.toString.call(value) === "[object Object]" &&
      Object.values(value).every((child) => valid(child, depth + 1));
  }
  return typeof value === "boolean" || typeof value === "string";
}

/**
 * @typedef {object} SessionService
 * @property {"query"|"command"|"request"|"subscribe"} op Accepted ABI operation.
 * @property {function(object): (string|undefined|false|null)} [check] Return an error code to reject before calling the host.
 * @property {Function} call Query and command calls receive args and limits. Queries return data.
 *   Requests and subscriptions receive args and send(data, code) and may return a synchronous cleanup function.
 * @property {function(): boolean} [available] Whether runtime.info should list the service.
 * @property {function(object): string} [coalesce] Groups replaceable event snapshots by source within a subscription.
 * @property {function(): void} [dispose] Releases resources owned by the service when the bridge closes.
 */

/**
 * Dispatch ABI 2 messages and hold asynchronous results until Lua polls.
 * @param {Map<string, SessionService>} methods Names and handlers for this session.
 * @param {?ReturnType<typeof import("./diagnostics").createDiagnostics>} [diagnostics] Opt-in aggregate counters.
 * @param {function(boolean): void} [changed] Queue changed, with true for a batch read.
 * @param {{visible: boolean}} [lifecycle] Host visibility, independent of the optional Lua window listener.
 * @returns {object} run() dispatches, close() cleans up, snapshot() returns read-only diagnostic aggregates.
 */
export function createTransport(methods, diagnostics, changed, lifecycle) {
  const pending = new Map();
  let lastId = 0;
  let queue = [];
  let used = 0;
  let closed = false;
  const stats = diagnostics ? {
    polls: 0, emptyPolls: 0, deferredPolls: 0, pollBytes: 0, maxBatchItems: 0, maxBatchBytes: 0, maxQueueWaitMs: 0,
    peakQueueItems: 0, peakQueueBytes: 0, peakTerminalItems: 0, peakPending: 0,
    coalesced: 0, dropped: 0, rejected: 0, failedResults: 0, lastError: "",
  } : null;

  function noteError(code) {
    if (stats) stats.lastError = diagnosticErrors.has(code) ? code : "OTHER";
  }

  function reject(code) {
    if (stats) stats.rejected++;
    noteError(code);
    return failure(code);
  }

  function updatePeaks() {
    if (!stats) return;
    stats.peakQueueItems = Math.max(stats.peakQueueItems, queue.length);
    stats.peakQueueBytes = Math.max(stats.peakQueueBytes, used);
    stats.peakTerminalItems = Math.max(stats.peakTerminalItems, queue.filter((item) => item.terminal).length);
    stats.peakPending = Math.max(stats.peakPending, pending.size);
  }

  function remove(id) {
    const entry = pending.get(id);
    pending.delete(id);
    if (entry && entry.cleanup) {
      try { entry.cleanup(); } catch (_) { /* all further notifications are inert */ }
    }
  }

  function stop(id) {
    remove(id);
    queue = queue.filter((item) => {
      if (item.id !== id) return true;
      used -= item.size;
      return false;
    });
    if (changed) changed(false);
  }

  function deliver(id, data, code) {
    const entry = pending.get(id);
    if (!entry) return;
    const stream = entry.op === "subscribe";
    const failed = (reason) => stream
      ? { kind: "end", id, error: error(reason) }
      : { kind: "result", id, ok: false, error: error(reason) };
    let text;
    let source;
    let previous = -1;
    try {
      if (!code && !valid(data, 4)) code = "HOST_ERROR";
      if (stream && !code && entry.coalesce) {
        source = entry.coalesce(data);
        previous = queue.findIndex((item) => item.id === id && item.source === source);
      }
      text = JSON.stringify(code ? failed(code) : stream
        ? { kind: "event", id, data } : { kind: "result", id, ok: true, data });
      const size = bytes(text);
      const replaced = previous >= 0 ? queue[previous].size : 0;
      if (size > limits.resultBytes) code = "TOO_LARGE";
      else if (queue.length + pending.size + Number(stream && previous < 0) > limits.queueItems ||
          used - replaced + size + (pending.size - Number(!stream)) * terminalBytes > limits.queueBytes) {
        // Progress is a snapshot. Keep the prior sample and subscription under pressure.
        if (stream && entry.coalesce && !code) {
          if (stats) stats.dropped++;
          return;
        }
        code = "BUSY";
      }
    } catch (_) { code = "HOST_ERROR"; }
    if (code) text = JSON.stringify(failed(code));
    const size = bytes(text);
    if (!code && previous >= 0) {
      used -= queue.splice(previous, 1)[0].size;
      if (stats) stats.coalesced++;
    }
    if (stats && code) {
      stats.failedResults++;
      noteError(code);
    }
    const item = { id, text, size, source };
    if (stats) {
      item.queuedAt = diagnostics.now();
      item.terminal = Boolean(code || !stream);
    }
    queue.push(item);
    used += size;
    if (changed) changed(false);
    updatePeaks();
    if (code || !stream) remove(id);
  }

  function poll() {
    let size = 32;
    const items = [];
    for (const item of queue) {
      if (items.length >= limits.batchItems || size + item.size + 1 > limits.batchBytes) break;
      items.push(item.text);
      size += item.size + 1;
    }
    const result = '{"ok":true,"data":{"items":[' + items.join(",") + ']}}';
    for (const item of queue.splice(0, items.length)) {
      used -= item.size;
      if (stats) stats.maxQueueWaitMs = Math.max(stats.maxQueueWaitMs, diagnostics.now() - item.queuedAt);
    }
    if (stats) {
      diagnostics.poll();
      stats.polls++;
      if (!items.length) stats.emptyPolls++;
      const sizeBytes = bytes(result);
      stats.pollBytes += sizeBytes;
      stats.maxBatchBytes = Math.max(stats.maxBatchBytes, sizeBytes);
      stats.maxBatchItems = Math.max(stats.maxBatchItems, items.length);
    }
    if (changed) changed(true);
    return result;
  }

  function run(text) {
    if (closed) return reject("UNAVAILABLE");
    if (text === probe) return identity;
    if (typeof text !== "string" || text[0] !== "{") throw new Error("Arbitrary scripts are disabled");
    if (text.length > limits.requestBytes || bytes(text) > limits.requestBytes) return reject("TOO_LARGE");
    let msg;
    try { msg = JSON.parse(text); } catch (_) { return reject("INVALID_ARGUMENT"); }
    if (msg.v !== 2) return reject("ABI_MISMATCH");
    const { op, method, args, id } = msg;
    const fields = shapes.get(op);
    if (!fields || !valid(msg) || Object.keys(msg).length !== fields.length + 2 ||
        fields.some((key) => !Object.prototype.hasOwnProperty.call(msg, key)) ||
        (fields.includes("id") && (!Number.isSafeInteger(id) || id < 1))) return reject("INVALID_ARGUMENT");
    if (op === "poll") {
      // Hide may precede blur, or the game may not forward window events at all.
      if (lifecycle && !lifecycle.visible) {
        if (stats) stats.deferredPolls++;
        return emptyBatch;
      }
      return poll();
    }
    if (op === "stop") { stop(id); return accepted; }
    if (!object(args) || typeof method !== "string") return reject("INVALID_ARGUMENT");
    const service = methods.get(method);
    if (!service) return reject("UNSUPPORTED");
    if (service.op !== op) return reject("INVALID_ARGUMENT");
    try {
      const issue = service.check ? service.check(args) : Object.keys(args).length && "INVALID_ARGUMENT";
      if (issue) return reject(issue);
    } catch (_) { return reject("INVALID_ARGUMENT"); }
    if (op === "query" || op === "command") {
      try {
        const data = service.call(args, limits);
        if (op === "command") return accepted;
        if (!valid(data, 1)) return reject("HOST_ERROR");
        const result = success(data);
        return bytes(result) <= limits.resultBytes ? result : reject("TOO_LARGE");
      } catch (_) { return reject(op === "command" ? "OUTCOME_UNKNOWN" : "HOST_ERROR"); }
    }
    if (id <= lastId) return reject("INVALID_ARGUMENT");
    const max = op === "request" ? limits.requests : limits.subscriptions;
    if (Array.from(pending.values()).filter((entry) => entry.op === op).length >= max ||
        queue.length + pending.size >= limits.queueItems ||
        used + (pending.size + 1) * terminalBytes > limits.queueBytes) return reject("BUSY");
    lastId = id;
    const entry = { op, coalesce: service.coalesce };
    pending.set(id, entry);
    updatePeaks();
    try {
      const cleanup = service.call(args, (data, code) => deliver(id, data, code));
      if (typeof cleanup === "function") {
        if (pending.has(id)) entry.cleanup = cleanup;
        else cleanup();
      }
    } catch (_) {
      if (op === "subscribe") { stop(id); return reject("HOST_ERROR"); }
      deliver(id, null, "HOST_ERROR");
    }
    return accepted;
  }

  return {
    run,
    hasItems: () => queue.length > 0,
    snapshot() {
      if (!stats) return null;
      const requests = Array.from(pending.values()).filter((entry) => entry.op === "request").length;
      return Object.freeze({
        ...stats, closed, queueItems: queue.length, queueBytes: used,
        terminalItems: queue.filter((item) => item.terminal).length,
        requests, subscriptions: pending.size - requests,
        oldestQueuedMs: queue.reduce((oldest, item) => Math.max(oldest, diagnostics.now() - item.queuedAt), 0),
      });
    },
    close() {
      if (closed) return;
      closed = true;
      for (const id of pending.keys()) remove(id);
      for (const service of methods.values()) {
        if (service.dispose) {
          try { service.dispose(); } catch (_) { /* continue releasing independent services */ }
        }
      }
      queue = [];
      used = 0;
    },
  };
}
