import { BinaryCodec, createLogger } from "./primitives";

const logger = createLogger("session");
const REQUIRED_DMLOADER_MEMBERS = [
  ["CUSTOM_PARAMETERS", "object"],
  ["ProgressView", "object"],
  ["ProgressUpdater", "object"],
  ["Module", "object"],
  ["Module.onArchiveFileLoaded", "function"],
  ["Module.runApp", "function"],
  ["Module.preloadAll", "function"],
  ["Module._callMain", "function"],
  ["GameStartup", "object"],
  ["GameStartup.begin", "function"],
  ["GameStartup.fail", "function"],
  ["EngineLoader.selectEngine", "function"],
];

function lookupMember(root, path) {
  return path.split(".").reduce((value, key) => (value == null ? undefined : value[key]), root);
}

/**
 * The WebAssembly object bound inside the engine module. Instantiation goes
 * through Module.instantiateWasm, so the glue only needs Memory, Table,
 * Global, and the error constructors from here.
 */
function createWebAssemblyFacade(runtime) {
  const native = runtime.nativeWasm;
  const standard = runtime.standardWasm;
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

function startSession({ dm, files, config, trace, finish, state }) {
  const module = dm.Module;
  // GameStartup would download the archive and the engine with XHR.
  // The loader keeps its session object, which the Emscripten hooks
  // resolve, and supplies those two inputs itself.
  const session = dm.GameStartup.begin();
  session.engine = dm.EngineLoader.selectEngine(config.exeName);
  for (const file of files) module.onArchiveFileLoaded({ name: file.name, data: file.data });
  const runtimeReady = session.runtime.promise.then(() => { if (!state.settled) trace("runtime_ready"); });
  const storageReady = session.storage.promise.then(() => { if (!state.settled) trace("storage_ready"); });
  Promise.all([runtimeReady, storageReady]).then(() => {
    if (state.settled) return;
    session.scope.check();
    module.preloadAll();
    trace("archive_preloaded");
    dm.ProgressUpdater.complete();
    module._callMain();
    if (state.mainError) throw state.mainError;
    if (state.bootFailed) return;
    session.state = "started";
  }).catch((error) => {
    try { dm.GameStartup.fail(session, error); } catch (_) { /* reported below */ }
    finish(error);
  });
}

function instantiateWasm({ runtime, config, trace, module, imports, successCallback, finish, state }) {
  const native = runtime.nativeWasm;
  const standard = runtime.standardWasm;
  const [path] = config.wasm.candidates;

  const loadFromBytes = (path) => {
    // Development fallback for a host without a path-based WebAssembly API.
    if (!standard || path.endsWith(".br")) {
      return Promise.reject(new Error(`no host API can load ${path}`));
    }
    const bytes = BinaryCodec.requireBytes(runtime.fs.readFileSync(path));
    if (bytes.length !== config.wasm.size) throw new Error("Incorrect WASM length");
    return standard.instantiate(bytes, imports);
  };

  const started = trace("wasm_start", { path });
  Promise.resolve().then(() => {
    if (state.settled) return;
    return native && typeof native.instantiate === "function"
      ? native.instantiate(path, imports) : loadFromBytes(path);
  }).then((output) => {
    if (state.settled) return;
    trace("wasm_ready", { path, durationMs: trace.now() - started });
    module.instance = output.instance;
    successCallback(output.instance, output.module);
  }).catch(finish);
}

function bindContentFiles(content, FS) {
  if (content && FS && typeof FS.mkdirTree === "function" &&
      typeof FS.writeFile === "function" && typeof FS.unlink === "function") {
    content.bindFiles({
      write(path, bytes) {
        FS.mkdirTree("/tmp/defold-minigame-content");
        FS.writeFile(path, bytes, { canOwn: true });
      },
      remove: (path) => FS.unlink(path),
    });
  }
}

function configureEngine(dm, { runtime, config, adapter, trace }, state, finish) {
  if (dm.generation !== "session") throw new Error("Expected session loader");
  for (const [path, type] of REQUIRED_DMLOADER_MEMBERS) {
    if (typeof lookupMember(dm, path) !== type) {
      throw new Error(
        `dmloader.js from Defold ${config.engineVersion} does not expose ${path}; `
        + "this engine version is not supported by the exported runtime",
      );
    }
  }
  const parameters = dm.CUSTOM_PARAMETERS;
  const module = dm.Module;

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
    instantiateWasm({ runtime, config, trace, module, imports, successCallback, finish, state });
    return {}; // compiled asynchronously
  };

  // The start is reported only once main() has returned: dmloader calls
  // start_success before main(), and an engine that exits with an
  // error must not be reported as running.
  const callMain = module._callMain;
  module._callMain = (...args) => {
    if (state.settled || state.mainStarted) return;
    state.mainStarted = true;
    const started = trace("main_start");
    try {
      callMain.apply(module, args);
    } catch (error) {
      // Reported through the loader; rethrowing would only surface it
      // again in whichever host callback happened to reach main().
      state.mainError = error;
      finish(error);
      return;
    }
    trace("main_return", { durationMs: trace.now() - started });
    finish(null);
  };
}

/**
 * Feed the local archive to Defold and wait for its runtime and storage signals before main.
 * @param {object} options
 * @param {ReturnType<typeof import("./host").preflight>} options.runtime Validated host bindings.
 * @param {object} options.config Data from boot_config.js.
 * @param {object} options.adapter Browser bindings for this engine.
 * @param {function(object): void} options.boot Generated engine entry.
 * @param {Function} options.trace Startup logger returning a timestamp and exposing now().
 * @param {{name: string, data: Uint8Array}[]} options.files Archive files in loader order.
 * @param {function(string): string} options.runScript ABI entry used by html5.run.
 * @param {function(object): void} [options.prepareModule] Install host functions before the engine initializes.
 * @param {?ReturnType<typeof import("./content").createContent>} options.content Optional package services.
 * @param {?ReturnType<typeof import("./diagnostics").createDiagnostics>} [options.diagnostics] Development counters.
 * @returns {Promise<void>} Rejects if boot fails or the engine does not reach main before the timeout.
 */
export function runEngine(options) {
  const { runtime, config, adapter, boot, trace, files, runScript, content, diagnostics } = options;
  return new Promise((resolve, reject) => {
    const state = {
      settled: false,
      bootFailed: false,
      mainStarted: false,
      firstFrame: false,
      mainError: null,
    };
    const timeout = config.startTimeoutMs;
    const watchdog = setTimeout(() => {
      finish(new Error(
        `the engine did not start within ${timeout} ms; check the console for the last log line`,
      ));
    }, timeout);

    function finish(error) {
      if (state.settled) return;
      state.settled = true;
      state.bootFailed = Boolean(error);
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
      indexedDB: adapter.window.indexedDB,
      XMLHttpRequest: adapter.XMLHttpRequest,
      WebSocket: adapter.WebSocket,
      WebAssembly: createWebAssemblyFacade(runtime),
      WebGLRenderingContext: adapter.WebGLRenderingContext,
      WebGL2RenderingContext: adapter.WebGL2RenderingContext,
      Blob: adapter.Blob,
      URL: adapter.URL,
      Image: adapter.Image,
      requestAnimationFrame: (callback) => adapter.requestAnimationFrame((time) => {
        if (state.bootFailed) return;
        if (diagnostics) diagnostics.frame();
        callback(time);
        if (state.mainStarted && !state.firstFrame && !state.bootFailed) {
          state.firstFrame = true;
          trace("first_frame_callback");
        }
      }),
      cancelAnimationFrame: adapter.cancelAnimationFrame,
      runScript,

      configure(dm) {
        configureEngine(dm, options, state, finish);
        if (options.prepareModule) options.prepareModule(dm.Module);
        startSession({ dm, files, config, trace, finish, state });
      },
      onGlueLoaded({ FS }) {
        bindContentFiles(content, FS);
        logger.log("the engine glue is loaded; waiting for the runtime");
      },
    };

    try {
      boot(host);
    } catch (error) {
      finish(error);
    }
  });
}
