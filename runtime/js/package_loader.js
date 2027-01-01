/**
 * Tracks downloaded and executed game subpackages for this process.
 * @param {object} runtime Host that owns download tasks.
 * @param {object} config Allowed names and prefetch order.
 * @param {number} timeout Milliseconds to wait for the host.
 * @param {Function} trace Records the start and outcome of each attempt.
 */
export class PackageLoader {
  constructor(runtime, config, timeout, trace) {
    this._api = runtime.api;
    this._timeout = timeout;
    this._trace = trace;
    this._known = new Set(config.subpackages || []);
    this._downloaded = new Set();
    this._loaded = new Set();
    this._pending = new Map();
    this._listeners = new Map();
    this._waiting = (config.prefetchSubpackages || []).slice();
    this._automaticStarted = false;
    this._automaticBusy = false;
    this._canPrefetch = this._supportsPrefetch(runtime);
  }

  _supportsPrefetch(runtime) {
    if (runtime.platform !== "wechat" || typeof runtime.api.preDownloadSubpackage !== "function") {
      return false;
    }
    const version = String(runtime.getSystemInfo().SDKVersion || "").match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!version) return true;
    const [, major, minor, patch] = version.map(Number);
    return major > 3 || (major === 3 && (minor > 4 || (minor === 4 && patch >= 9)));
  }

  canPrefetch() {
    return this._canPrefetch;
  }

  knows(name) {
    return this._known.has(name);
  }

  status(name) {
    return {
      name, loaded: this._loaded.has(name), downloaded: this._downloaded.has(name),
      loading: this._pending.has("load:" + name), prefetching: this._pending.has("prefetch:" + name),
    };
  }

  subscribe(name, send) {
    if (!this._listeners.has(name)) this._listeners.set(name, new Set());
    const listeners = this._listeners.get(name);
    listeners.add(send);
    return () => {
      listeners.delete(send);
      if (!listeners.size) this._listeners.delete(name);
    };
  }

  load(options) {
    this._request("load", options);
  }

  prefetch(options) {
    this._request("prefetch", options);
  }

  detach(options) {
    for (const callbacks of this._pending.values()) callbacks.delete(options);
  }

  startAutomatic() {
    if (this._automaticStarted) return;
    this._automaticStarted = true;
    if (this._waiting.length && !this._canPrefetch) {
      this._trace("prefetch_skipped", { reason: "unsupported" });
    }
    this._advanceQueue();
  }

  _advanceQueue() {
    if (!this._automaticStarted || this._automaticBusy || this._waiting.length === 0 || !this._canPrefetch) {
      return;
    }
    for (const key of this._pending.keys()) {
      if (key.startsWith("load:")) return;
    }
    const name = this._waiting.shift();
    this._automaticBusy = true;
    const onDone = () => {
      this._automaticBusy = false;
      this._advanceQueue();
    };
    this._request("prefetch", { name, success: onDone, fail: onDone });
  }

  _request(kind, options) {
    const { name, success } = options;
    if (!this._known.has(name)) throw new Error(`unknown subpackage '${name}'`);
    const prefetch = kind === "prefetch";
    const method = prefetch ? "preDownloadSubpackage" : "loadSubpackage";
    const completed = prefetch ? this._downloaded : this._loaded;
    const key = `${kind}:${name}`;
    if (completed.has(name)) {
      Promise.resolve().then(() => success({ name, cached: true }));
      return;
    }
    if ((prefetch && !this._canPrefetch) || typeof this._api[method] !== "function") {
      throw new Error(`${method} is not supported by this host`);
    }
    const existing = this._pending.get(key);
    if (existing) {
      existing.add(options);
      return;
    }
    const loading = prefetch && this._pending.get(`load:${name}`);
    if (loading) {
      // An explicit load already provides the download this request needs.
      loading.add(options);
      return;
    }

    const callbacks = new Set([options]);
    this._pending.set(key, callbacks);
    const started = this._trace(`${kind}_subpackage_start`, {
      name,
      prefetched: !prefetch && this._downloaded.has(name),
    });
    let settled = false;
    let nativeTask;
    let progress = null;
    const onProgress = (event) => {
      if (settled || !event || !Number.isFinite(event.progress)) return;
      progress = { name, phase: kind, progress: Math.max(0, Math.min(100, event.progress)) };
      for (const field of ["totalBytesWritten", "totalBytesExpectedToWrite"]) {
        if (Number.isSafeInteger(event[field]) && event[field] >= 0) progress[field] = event[field];
      }
      const listeners = this._listeners.get(name);
      if (listeners) for (const send of listeners) send(progress);
    };
    const finish = (ok, value, code = "HOST_ERROR") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this._pending.delete(key);
      try {
        if (nativeTask && typeof nativeTask.offProgressUpdate === "function") nativeTask.offProgressUpdate(onProgress);
      } catch (_) { /* progress is already inert */ }
      if (ok) {
        completed.add(name);
        this._downloaded.add(name);
      }
      this._trace(`${kind}_subpackage_${ok ? "ready" : "failed"}`, {
        name,
        durationMs: this._trace.now() - started,
        ...(progress ? { bytesWritten: progress.totalBytesWritten } : {}),
        ...(!ok ? { error: code } : {}),
      });
      for (const callbacksForCall of callbacks) (ok ? callbacksForCall.success : callbacksForCall.fail)(value);
      callbacks.clear();
      this._advanceQueue();
    };
    let timer;
    const startNative = () => {
      if (settled) return;
      timer = setTimeout(() => finish(false, new Error(method + " timed out"), "TIMEOUT"), this._timeout);
      try {
        nativeTask = this._api[method]({
          name,
          ...(prefetch ? { packageType: "normal" } : {}),
          success: (value) => finish(true, value),
          fail: (error) => finish(false, error),
        });
        if (nativeTask && typeof nativeTask.then === "function") {
          nativeTask.then((value) => finish(true, value), (error) => finish(false, error));
        }
        try {
          if (!settled && nativeTask && typeof nativeTask.onProgressUpdate === "function") nativeTask.onProgressUpdate(onProgress);
        } catch (_) { /* progress is optional */ }
      } catch (error) {
        finish(false, error);
      }
    };
    const downloading = !prefetch && this._pending.get(`prefetch:${name}`);
    if (downloading) {
      // The host still has to activate the package after a successful prefetch.
      downloading.add({ success: startNative, fail: startNative });
    } else {
      startNative();
    }
  }
}
