/**
 * Defold engine loader for mini games.
 *
 * Flow: loading indicator → engine subpackage → read the game archive from the
 * package → open the persistence store → boot dmloader.js and the engine glue
 * inside one scoped module → wait for the engine to call main().
 *
 * dmloader.js and the Emscripten glue run unmodified. The loader replaces the
 * three things a browser page would have done for them: download the archive,
 * download and instantiate the WebAssembly binary, and provide the DOM.
 */

import "./defold_engine";
import { adapter } from "../adapter";
import { createBridge } from "./bridge";
import { createIndexedDB, selectBackend } from "./idb_store";
import { createPackageLoader } from "./packages";
import { PlatformRuntime } from "./platform_runtime";

const _api = PlatformRuntime.requireCapabilities(
  ["canvas", "fileSystem", "lifecycle", "windowInfo"],
  "engine loader",
);
const _global = PlatformRuntime.global;
const _config = _global.__defoldMiniGameConfig;

const BOOT_FUNCTION_KEY = "__defoldMiniGameBootEngine";
const DEFAULT_START_TIMEOUT_MS = 45000;
let startupSequence = 0;

/**
 * Members of dmloader.js the loader relies on, checked before anything runs.
 * Defold has two start-up designs; see LOADER_GENERATIONS in the exporter.
 */
const REQUIRED_DMLOADER_MEMBERS = {
  common: [
    ["CUSTOM_PARAMETERS", "object"],
    ["ProgressView", "object"],
    ["ProgressUpdater", "object"],
    ["Module", "object"],
    ["Module.onArchiveFileLoaded", "function"],
    ["Module.runApp", "function"],
    ["Module.preloadAll", "function"],
    ["Module._callMain", "function"],
  ],
  legacy: [
    ["Module.onArchiveLoaded", "function"],
    ["Module._preloadAndCallMain", "function"],
  ],
  session: [
    ["GameStartup", "object"],
    ["GameStartup.begin", "function"],
    ["GameStartup.fail", "function"],
    ["EngineLoader.selectEngine", "function"],
  ],
};

function _log(...args) { console.log("[DefoldMiniGame][loader]", ...args); }

function _lookup(root, path) {
  return path.split(".").reduce((value, key) => (value == null ? undefined : value[key]), root);
}

function _toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new Error("the host returned a non-binary value for a binary file");
}

/**
 * The WebAssembly object bound inside the engine module. Instantiation goes
 * through Module.instantiateWasm, so the glue only needs Memory, Table,
 * Global, and the error constructors from here.
 */
function _createWebAssemblyFacade() {
  const native = PlatformRuntime.getNativeWebAssembly();
  const standard = PlatformRuntime.getStandardWebAssembly();
  const facade = {};
  for (const name of ["Memory", "Table", "Global", "Module", "Instance", "Tag", "Exception"]) {
    const source = (native && native[name]) ? native : (standard && standard[name]) ? standard : null;
    if (source) facade[name] = source[name];
  }
  for (const name of ["CompileError", "LinkError", "RuntimeError"]) {
    const source = (native && native[name]) ? native : (standard && standard[name]) ? standard : null;
    facade[name] = source ? source[name] : class extends Error {
      constructor(message) { super(message); this.name = name; }
    };
  }
  facade.validate = () => true;
  facade.instantiate = () => Promise.reject(
    new Error("WebAssembly.instantiate is routed through Module.instantiateWasm in mini games"),
  );
  return facade;
}

class Loader {
  constructor(config = _config) {
    if (!config || typeof config !== "object") {
      throw new Error("[DefoldMiniGame] js/boot_config.js did not run before the loader");
    }
    this.config = config;
    if (config.engineSubpackage) PlatformRuntime.requireCapabilities(["subpackage"], "engine loader");
    this.timeout = Number.isFinite(config.startTimeoutMs) && config.startTimeoutMs > 0
      ? config.startTimeoutMs : DEFAULT_START_TIMEOUT_MS;
    this.startedAt = adapter.performance.now();
    this.configEvaluatedAt = _global.__defoldMiniGameConfigAt;
    this.startupId = `${Date.now()}-${++startupSequence}`;
    this.trace = this._trace.bind(this);
    this.trace.now = () => adapter.performance.now();
    this.packages = createPackageLoader(PlatformRuntime, config, this.timeout, this.trace);
    this.contentArchives = new Map((config.contentArchives || []).map((entry) => [entry.name, entry]));
    this.stagedArchives = new Map();
    this.engineFS = null;
    this.firstPlayable = false;
    this.state = "idle";
    this.bridge = null;
    this.indexedDB = null;
    this.module = null;
    this.loaderGeneration = null;
    this._loadPromise = null;
    this._loadingVisible = false;
    this._lastLoadingUpdate = 0;
    // Published for the developer-tool console: state, bridge, and Module.
    this._publish("__defoldMiniGameLoader", this);
  }

  load() {
    if (!this._loadPromise) {
      this.state = "loading";
      this._loadPromise = this._loadOnce();
    }
    return this._loadPromise;
  }

  async _loadOnce() {
    try {
      this.trace("loader_start");
      this._showLoading(0);

      if (this.config.engineSubpackage) {
        _log(`1/5 loading subpackage '${this.config.engineSubpackage}'`);
        await this._loadEngineSubpackage();
      } else {
        this.trace("engine_subpackage_skipped");
      }

      _log("2/5 reading the game archive");
      const started = this.trace("archive_read_start");
      const files = this._readArchive();
      this.trace("archive_read_ready", {
        durationMs: this.trace.now() - started,
        files: files.length,
        bytes: files.reduce((total, file) => total + file.data.length, 0),
      });

      _log("3/5 opening the persistence store");
      const backend = selectBackend(PlatformRuntime, this.config);
      this.indexedDB = createIndexedDB(backend);
      adapter.setIndexedDB(this.indexedDB);
      if (!backend.durable) {
        console.warn("[DefoldMiniGame][loader] no durable storage is available; saved data will not survive a restart");
      }

      this.bridge = createBridge(PlatformRuntime, {
        toolVersion: this.config.toolVersion,
        engineAudio: adapter.engineAudio,
        persistence: backend.kind,
        pixelRatio: adapter.pixelRatio,
        subpackages: this.config.subpackages,
        engineSubpackage: this.config.engineSubpackage,
        packages: this.packages,
        stageArchive: (name) => this._stageArchive(name),
        releaseArchive: (name, path) => this._releaseArchive(name, path),
        contentMountTimeoutMs: this.timeout,
        markFirstPlayable: () => this._firstPlayable(),
      });
      this._publish("DefoldMiniGameBridge", this.bridge);

      _log(`4/5 booting Defold ${this.config.engineVersion} (${this.config.exeName})`);
      await this._bootEngine(files);

      this.state = "running";
      this._hideLoading();
      _log("5/5 the engine is running");
      this.trace("engine_running");
      if (this.firstPlayable) this.packages.startAutomatic();
      return this;
    } catch (error) {
      this.state = "failed";
      this._hideLoading();
      this.trace("startup_failed", { error: String(error && error.message || error) });
      console.error("[DefoldMiniGame][loader] startup failed:", error);
      if (error && error.stack) console.error(error.stack);
      this._reportFailure(error);
      throw error;
    }
  }

  _trace(stage, details = {}) {
    const now = adapter.performance.now();
    console.log("[DefoldMiniGame][startup]", JSON.stringify({
      id: this.startupId, stage, elapsedMs: now - this.startedAt,
      ...(Number.isFinite(this.configEvaluatedAt) ? { sinceConfigMs: Date.now() - this.configEvaluatedAt } : {}),
      layout: this.config.bootLayout || "engine-subpackage", ...details,
    }));
    return now;
  }

  _firstPlayable() {
    if (this.firstPlayable || this.state === "failed") return;
    this.firstPlayable = true;
    this.trace("first_playable");
    if (this.state === "running") this.packages.startAutomatic();
  }

  _stageArchive(name) {
    const archive = this.contentArchives.get(name);
    if (!archive || !this.packages.isLoaded(name) || this.state !== "running" || !this.engineFS) {
      return Promise.reject(new Error(`content archive '${name}' is not available`));
    }
    if (this.stagedArchives.has(name)) {
      return Promise.reject(new Error(`content archive '${name}' is already staged`));
    }
    const fs = _api.getFileSystemManager();
    const path = `/tmp/defold-minigame-content/${name}.zip`;
    const record = { path, ready: false };
    this.stagedArchives.set(name, record);
    const staged = new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error(`reading content archive '${name}' timed out`)), this.timeout);
      let finished = false;
      const finish = (error, data) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (error) { reject(error); return; }
        try {
          const bytes = _toBytes(data);
          if (bytes.length !== archive.size) throw new Error(`content archive '${name}' has an unexpected size`);
          this.engineFS.mkdirTree("/tmp/defold-minigame-content");
          this.engineFS.writeFile(path, bytes, { canOwn: true });
          record.ready = true;
          this.trace("content_archive_staged", { name, bytes: bytes.length });
          resolve(path);
        } catch (writeError) {
          try { this.engineFS.unlink(path); } catch (_) { /* no partial file was left */ }
          reject(writeError);
        }
      };
      try {
        fs.readFile({
          filePath: archive.path,
          success: (event) => finish(null, event.data),
          fail: (error) => finish(error || new Error(`cannot read '${archive.path}'`)),
        });
      } catch (error) { finish(error); }
    }).catch((error) => {
      this.stagedArchives.delete(name);
      throw error;
    });
    return staged;
  }

  _releaseArchive(name, path) {
    const record = this.stagedArchives.get(name);
    if (!record || !record.ready || path !== record.path) throw new Error(`content archive '${name}' is not staged at that path`);
    this.engineFS.unlink(record.path);
    this.stagedArchives.delete(name);
    this.trace("content_archive_released", { name });
  }

  _publish(key, value) {
    for (const target of new Set([_global, globalThis])) {
      try {
        Object.defineProperty(target, key, { value, configurable: true, writable: true });
      } catch (_) {
        try { target[key] = value; } catch (_2) { /* read-only realm */ }
      }
    }
  }

  // ── Loading indicator ───────────────────────────────────────────
  _showLoading(fraction) {
    if (!PlatformRuntime.capabilities.loading || this.config.loadingText === "") return;
    const now = Date.now();
    if (this._loadingVisible && now - this._lastLoadingUpdate < 250) return;
    this._lastLoadingUpdate = now;
    const percent = Math.max(0, Math.min(100, Math.round(fraction * 100)));
    const title = percent > 0 ? `${this.config.loadingText} ${percent}%` : this.config.loadingText;
    try {
      _api.showLoading({ title, mask: true });
      this._loadingVisible = true;
    } catch (_) { /* the indicator is cosmetic */ }
  }

  _hideLoading() {
    if (!this._loadingVisible) return;
    this._loadingVisible = false;
    try { _api.hideLoading({}); } catch (_) { /* the indicator is cosmetic */ }
  }

  _reportFailure(error) {
    if (typeof _api.showModal !== "function") return;
    try {
      _api.showModal({
        title: this.config.failureTitle,
        content: String((error && error.message) || error).slice(0, 200),
        showCancel: false,
      });
    } catch (_) { /* nothing more can be shown */ }
  }

  // ── Subpackage ──────────────────────────────────────────────────
  _loadEngineSubpackage() {
    return new Promise((resolve, reject) => {
      const name = this.config.engineSubpackage;
      const started = this.trace("engine_subpackage_start", { name });
      let task;
      let lastProgress = 0;
      let finished = false;
      const onProgress = (progress) => {
        if (finished) return;
        const value = Number(progress && progress.progress);
        if (!Number.isFinite(value)) return;
        lastProgress = value;
        this._showLoading(value / 100);
      };
      const finish = (ok, error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (task && typeof task.offProgressUpdate === "function") {
          try { task.offProgressUpdate(onProgress); } catch (_) { /* older host */ }
        }
        this.trace(ok ? "engine_subpackage_ready" : "engine_subpackage_failed", {
          name, lastProgress, durationMs: this.trace.now() - started,
        });
        if (ok) resolve();
        else reject(new Error(`loadSubpackage('${name}') failed: ${error && (error.errMsg || error.message) || error}`));
      };
      const timer = setTimeout(() => finish(false, new Error(`timed out after ${this.timeout} ms`)), this.timeout);
      try {
        task = _api.loadSubpackage({
          name,
          success: () => finish(true),
          fail: (error) => finish(false, error),
        });
        if (!finished && task && typeof task.onProgressUpdate === "function") task.onProgressUpdate(onProgress);
      } catch (error) {
        finish(false, error);
      }
    });
  }

  // ── Archive ─────────────────────────────────────────────────────
  _readArchive() {
    const fs = _api.getFileSystemManager();
    const files = [];
    let slowest = null;
    const readPiece = (piece) => {
      const started = this.trace.now();
      const bytes = _toBytes(fs.readFileSync(piece.path));
      const durationMs = this.trace.now() - started;
      if (!slowest || durationMs > slowest.durationMs) slowest = { path: piece.path, bytes: bytes.length, durationMs };
      return bytes;
    };
    for (const entry of this.config.archive) {
      let data;
      if (entry.pieces.length === 1) {
        data = readPiece(entry.pieces[0]);
      } else {
        data = new Uint8Array(entry.size);
        let offset = 0;
        for (const piece of entry.pieces) {
          const bytes = readPiece(piece);
          if (bytes.length !== piece.size || piece.offset !== offset || offset + bytes.length > data.length) {
            throw new Error(`archive piece ${piece.path}: got ${bytes.length} bytes at ${piece.offset}, expected ${piece.size} bytes at ${offset}`);
          }
          data.set(bytes, offset);
          offset += bytes.length;
        }
        if (offset !== entry.size) throw new Error(`archive pieces do not fill ${entry.name}`);
      }
      if (data.length !== entry.size) {
        throw new Error(
          `archive file ${entry.name} is ${data.length} bytes in the package, but the export recorded ${entry.size}`,
        );
      }
      files.push({ name: entry.name, data });
    }
    if (slowest) this.trace("archive_slowest_piece", slowest);
    return files;
  }

  // ── Engine boot ─────────────────────────────────────────────────
  _instantiateWasm(module, imports, successCallback, fail, active) {
    const native = PlatformRuntime.getNativeWebAssembly();
    const standard = PlatformRuntime.getStandardWebAssembly();
    const candidates = this.config.wasm.candidates.slice();

    const loadFromBytes = (path) => {
      // Development fallback for a host without a path-based WebAssembly API.
      if (!standard || path.endsWith(".br")) {
        return Promise.reject(new Error(`no host API can load ${path}`));
      }
      const bytes = _toBytes(_api.getFileSystemManager().readFileSync(path));
      return standard.instantiate(bytes, imports);
    };

    const attempt = (index, lastError) => {
      if (!active()) return;
      if (index >= candidates.length) {
        fail(new Error(
          `the engine WebAssembly could not be instantiated (${candidates.join(", ")}): `
          + `${(lastError && (lastError.message || lastError.errMsg)) || lastError}`,
        ));
        return;
      }
      const path = candidates[index];
      _log("instantiating", path);
      const started = this.trace("wasm_start", { path });
      let pending;
      try {
        pending = (native && typeof native.instantiate === "function")
          ? native.instantiate(path, imports)
          : loadFromBytes(path);
      } catch (error) {
        attempt(index + 1, error);
        return;
      }
      Promise.resolve(pending).then((output) => {
        if (!active()) return;
        this.trace("wasm_ready", { path, durationMs: this.trace.now() - started });
        module.instance = output.instance;
        successCallback(output.instance, output.module);
      }, (error) => attempt(index + 1, error)).catch(fail);
    };
    attempt(0, null);
  }

  _bootEngine(files) {
    const boot = _global[BOOT_FUNCTION_KEY] || globalThis[BOOT_FUNCTION_KEY];
    if (typeof boot !== "function") {
      throw new Error("js/defold_engine.js did not register the engine boot function");
    }
    const config = this.config;

    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = this.timeout;
      let bootFailed = false;
      let mainStarted = false;
      let firstFrame = false;
      const watchdog = setTimeout(() => {
        finish(new Error(
          `the engine did not start within ${Math.round(timeout / 1000)} s; check the console for the last log line`,
        ));
      }, timeout);

      function finish(error) {
        if (settled) return;
        settled = true;
        bootFailed = Boolean(error);
        clearTimeout(watchdog);
        if (error) reject(error instanceof Error ? error : new Error(String(error)));
        else resolve();
      }

      const host = {
        window: adapter.window,
        document: adapter.document,
        navigator: adapter.navigator,
        location: adapter.location,
        screen: adapter.screen,
        performance: adapter.performance,
        crypto: adapter.crypto,
        indexedDB: this.indexedDB,
        XMLHttpRequest: adapter.XMLHttpRequest,
        WebSocket: adapter.WebSocket,
        WebAssembly: _createWebAssemblyFacade(),
        WebGLRenderingContext: adapter.WebGLRenderingContext,
        WebGL2RenderingContext: adapter.WebGL2RenderingContext,
        Blob: adapter.Blob,
        URL: adapter.URL,
        Image: adapter.Image,
        requestAnimationFrame: (callback) => adapter.requestAnimationFrame((time) => {
          if (bootFailed) return;
          callback(time);
          if (mainStarted && !firstFrame && !bootFailed) {
            firstFrame = true;
            this.trace("first_frame_callback");
          }
        }),
        cancelAnimationFrame: adapter.cancelAnimationFrame,
        runScript: this.bridge.run,

        configure: (dm) => {
          const generation = dm.generation === "session" ? "session" : "legacy";
          const required = REQUIRED_DMLOADER_MEMBERS.common.concat(REQUIRED_DMLOADER_MEMBERS[generation]);
          for (const [path, type] of required) {
            if (typeof _lookup(dm, path) !== type) {
              throw new Error(
                `dmloader.js from Defold ${config.engineVersion} does not expose ${path}; `
                + "this engine version is not supported by the exported runtime",
              );
            }
          }
          const parameters = dm.CUSTOM_PARAMETERS;
          const module = dm.Module;
          this.module = module;
          this.loaderGeneration = generation;

          parameters.exe_name = config.exeName;
          parameters.disable_context_menu = false;
          parameters.resize_window_callback = function () {};
          parameters.unsupported_webgl_callback = () => finish(new Error("the host did not provide a WebGL context"));
          parameters.start_success = function () {};
          parameters.start_error = (error) => finish((error && (error.error || error.message)) || error);
          parameters.can_not_download_file_callback = undefined;
          if (Array.isArray(config.extraEngineArguments) && config.extraEngineArguments.length > 0) {
            parameters.engine_arguments = (parameters.engine_arguments || []).concat(config.extraEngineArguments);
          }
          if (Number(config.heapSizeBytes) > 0) {
            parameters.custom_heap_size = Number(config.heapSizeBytes);
            module.INITIAL_MEMORY = Number(config.heapSizeBytes);
          }

          // The page progress bar is DOM markup; the host loading indicator replaces it.
          dm.ProgressView.addProgress = function () {};
          dm.ProgressView.updateProgress = function () {};
          dm.ProgressView.removeProgress = function () {};

          module.hasWebGLSupport = function () { return true; };
          module.isWASMSupported = true;
          module.isWASMPthreadSupported = false;
          module.onAbort = (reason) => finish(new Error(`the engine aborted: ${reason}`));
          // window.get_display_scale() must describe the canvas the adapter created.
          if (typeof module.getPixelRatio === "function") {
            module.getPixelRatio = function () { return adapter.pixelRatio; };
          }
          module.instantiateWasm = (imports, successCallback) => {
            if (typeof parameters.update_imports === "function") parameters.update_imports(imports);
            this._instantiateWasm(module, imports, successCallback, finish, () => !settled);
            return {}; // compiled asynchronously
          };

          // The start is reported only once main() has returned: dmloader calls
          // start_success before main(), and an engine that exits with an
          // error must not be reported as running.
          const callMain = module._callMain;
          let mainError = null;
          module._callMain = (...args) => {
            if (settled || mainStarted) return;
            mainStarted = true;
            const started = this.trace("main_start");
            try {
              callMain.apply(module, args);
            } catch (error) {
              // Reported through the loader; rethrowing would only surface it
              // again in whichever host callback happened to reach main().
              mainError = error;
              finish(error);
              return;
            }
            this.trace("main_return", { durationMs: this.trace.now() - started });
            finish(null);
          };

          if (generation === "session") {
            // GameStartup would download the archive and the engine with XHR.
            // The loader keeps its session object, which the Emscripten hooks
            // resolve, and supplies those two inputs itself.
            const session = dm.GameStartup.begin();
            session.engine = dm.EngineLoader.selectEngine(config.exeName);
            for (const file of files) module.onArchiveFileLoaded({ name: file.name, data: file.data });
            const runtimeReady = session.runtime.promise.then(() => { if (!settled) this.trace("runtime_ready"); });
            const storageReady = session.storage.promise.then(() => { if (!settled) this.trace("storage_ready"); });
            Promise.all([runtimeReady, storageReady]).then(() => {
              if (settled) return;
              session.scope.check();
              module.preloadAll();
              this.trace("archive_preloaded");
              dm.ProgressUpdater.complete();
              module._callMain();
              if (mainError) throw mainError;
              if (bootFailed) return;
              session.state = "started";
            }).catch((error) => {
              try { dm.GameStartup.fail(session, error); } catch (_) { /* reported below */ }
              finish(error);
            });
            return;
          }

          for (const file of files) module.onArchiveFileLoaded({ name: file.name, data: file.data });
          if (module.persistentStorage === true) {
            module.onArchiveLoaded();
          } else {
            // Without a persistent mount dmloader would touch the file system
            // before the glue has created it; preRun picks the archive up instead.
            module._archiveLoaded = true;
          }
        },

        onGlueLoaded: ({ FS }) => {
          this.engineFS = FS;
          _log("the engine glue is loaded; waiting for the runtime");
        },
      };

      try {
        boot(host);
      } catch (error) {
        finish(error);
      }
    });
  }
}

export { Loader };
export default Loader;
