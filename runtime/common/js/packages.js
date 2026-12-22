/** Tracks downloaded and executed game subpackages for this process. */
function createPackageLoader(runtime, config, timeout, trace) {
  const { api } = runtime;
  const known = new Set(config.subpackages || []);
  const downloaded = new Set();
  const loaded = new Set();
  const pending = new Map();
  const waiting = (config.prefetchSubpackages || []).slice();
  let automaticStarted = false;
  let automaticBusy = false;
  let canPrefetch = runtime.platform === "wechat" && typeof api.preDownloadSubpackage === "function";
  if (canPrefetch) {
    const version = String(runtime.getSystemInfo().SDKVersion || "").match(/^(\d+)\.(\d+)\.(\d+)/);
    if (version) {
      const [, major, minor, patch] = version.map(Number);
      canPrefetch = major > 3 || (major === 3 && (minor > 4 || (minor === 4 && patch >= 9)));
    }
  }

  function next() {
    if (!automaticStarted || automaticBusy || waiting.length === 0 || !canPrefetch) return;
    for (const key of pending.keys()) if (key.startsWith("load:")) return;
    const name = waiting.shift();
    automaticBusy = true;
    const onDone = () => {
      automaticBusy = false;
      next();
    };
    request("prefetch", { name, success: onDone, fail: onDone });
  }

  function request(kind, options) {
    const { name, success, fail } = options;
    if (!known.has(name)) throw new Error(`unknown subpackage '${name}'`);
    const prefetch = kind === "prefetch";
    const method = prefetch ? "preDownloadSubpackage" : "loadSubpackage";
    const completed = prefetch ? downloaded : loaded;
    const key = `${kind}:${name}`;
    if (completed.has(name)) {
      Promise.resolve().then(() => success({ name, cached: true }));
      return null;
    }
    if ((prefetch && !canPrefetch) || typeof api[method] !== "function") {
      throw new Error(`${method} is not supported by this host`);
    }
    const existing = pending.get(key);
    if (existing) {
      existing.callbacks.push({ success, fail });
      return existing.task;
    }
    const loading = prefetch && pending.get(`load:${name}`);
    if (loading) {
      // An explicit load already provides the download this request needs.
      loading.callbacks.push({ success, fail });
      return loading.task;
    }

    const callbacks = [{ success, fail }];
    const listeners = new Set();
    const task = {
      onProgressUpdate(handler) { listeners.add(handler); },
      offProgressUpdate(handler) { listeners.delete(handler); },
    };
    pending.set(key, { callbacks, task });
    const started = trace(`${kind}_subpackage_start`, { name, prefetched: !prefetch && downloaded.has(name) });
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
      pending.delete(key);
      if (nativeTask && typeof nativeTask.offProgressUpdate === "function") {
        try { nativeTask.offProgressUpdate(onProgress); } catch (_) { /* older host */ }
      }
      listeners.clear();
      if (ok) {
        completed.add(name);
        downloaded.add(name);
      }
      trace(`${kind}_subpackage_${ok ? "ready" : "failed"}`, {
        name, durationMs: trace.now() - started,
        ...(progress ? { bytesWritten: progress.totalBytesWritten } : {}),
        ...(!ok ? { error: String(value && (value.errMsg || value.message) || value) } : {}),
      });
      for (const callbacksForCall of callbacks) (ok ? callbacksForCall.success : callbacksForCall.fail)(value);
      next();
    };
    const timer = setTimeout(() => finish(false, new Error(`${method}('${name}') timed out`)), timeout);
    const startNative = () => {
      if (settled) return;
      try {
        nativeTask = api[method]({
          name,
          ...(prefetch ? { packageType: "normal" } : {}),
          success: (value) => finish(true, value),
          fail: (error) => finish(false, error),
        });
        if (!settled && nativeTask && typeof nativeTask.onProgressUpdate === "function") nativeTask.onProgressUpdate(onProgress);
      } catch (error) {
        finish(false, error);
      }
    };
    const downloading = !prefetch && pending.get(`prefetch:${name}`);
    if (downloading) {
      // The host still has to activate the package after a successful prefetch.
      downloading.callbacks.push({ success: startNative, fail: startNative });
    } else {
      startNative();
    }
    return task;
  }

  return {
    isLoaded: (name) => loaded.has(name),
    knows: (name) => known.has(name),
    load: (options) => request("load", options),
    prefetch: (options) => request("prefetch", options),
    startAutomatic() {
      if (automaticStarted) return;
      automaticStarted = true;
      if (waiting.length && !canPrefetch) trace("prefetch_skipped", { reason: "unsupported" });
      next();
    },
  };
}

export { createPackageLoader };
