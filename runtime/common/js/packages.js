/** Tracks downloaded and executed game subpackages for this process. */
class PackageLoader {
  constructor(runtime, config, timeout, trace) {
    this._api = runtime.api;
    this._timeout = timeout;
    this._trace = trace;
    this._known = new Set(config.subpackages || []);
    this._downloaded = new Set();
    this._loaded = new Set();
    this._pending = new Map();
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

  isLoaded(name) {
    return this._loaded.has(name);
  }

  knows(name) {
    return this._known.has(name);
  }

  load(options) {
    return this._request("load", options);
  }

  prefetch(options) {
    return this._request("prefetch", options);
  }

  detach(options) {
    for (const entry of this._pending.values()) entry.callbacks.delete(options);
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
      return null;
    }
    if ((prefetch && !this._canPrefetch) || typeof this._api[method] !== "function") {
      throw new Error(`${method} is not supported by this host`);
    }
    const existing = this._pending.get(key);
    if (existing) {
      existing.callbacks.add(options);
      return existing.task;
    }
    const loading = prefetch && this._pending.get(`load:${name}`);
    if (loading) {
      // An explicit load already provides the download this request needs.
      loading.callbacks.add(options);
      return loading.task;
    }

    const callbacks = new Set([options]);
    const listeners = new Set();
    const task = {
      onProgressUpdate(handler) { listeners.add(handler); },
      offProgressUpdate(handler) { listeners.delete(handler); },
    };
    this._pending.set(key, { callbacks, task });
    const started = this._trace(`${kind}_subpackage_start`, {
      name,
      prefetched: !prefetch && this._downloaded.has(name),
    });
    let settled = false;
    let nativeTask;
    let progress = null;
    const onProgress = (event) => {
      if (settled) return;
      progress = event;
      for (const handler of listeners) handler(event);
    };
    const finish = (ok, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this._pending.delete(key);
      if (nativeTask && typeof nativeTask.offProgressUpdate === "function") {
        try { nativeTask.offProgressUpdate(onProgress); } catch (_) { /* older host */ }
      }
      listeners.clear();
      if (ok) {
        completed.add(name);
        this._downloaded.add(name);
      }
      this._trace(`${kind}_subpackage_${ok ? "ready" : "failed"}`, {
        name,
        durationMs: this._trace.now() - started,
        ...(progress ? { bytesWritten: progress.totalBytesWritten } : {}),
        ...(!ok ? { error: String(value && (value.errMsg || value.message) || value) } : {}),
      });
      for (const callbacksForCall of callbacks) (ok ? callbacksForCall.success : callbacksForCall.fail)(value);
      callbacks.clear();
      this._advanceQueue();
    };
    let timer;
    const startNative = () => {
      if (settled) return;
      timer = setTimeout(() => finish(false, new Error(method + " timed out")), this._timeout);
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
        if (!settled && nativeTask && typeof nativeTask.onProgressUpdate === "function") {
          nativeTask.onProgressUpdate(onProgress);
        }
      } catch (error) {
        finish(false, error);
      }
    };
    const downloading = !prefetch && this._pending.get(`prefetch:${name}`);
    if (downloading) {
      // The host still has to activate the package after a successful prefetch.
      downloading.callbacks.add({ success: startNative, fail: startNative });
    } else {
      startNative();
    }
    return task;
  }
}

export { PackageLoader };
