import { createContent } from "./content";
import { createTransport, probe, identity } from "./transport";
import { sessionMethods } from "./services";
import { BrowserEnvironment } from "./environment";
import { StartupPackage } from "./packages";
import { runEngine } from "./engine";
import { createIndexedDB, selectBackend } from "./idb_store";
import { preflight } from "./host";
import { createDiagnostics } from "./diagnostics";

let task;

/**
 * Start the exported game once. Later calls share the same promise, even after failure.
 * @param {"wechat"|"douyin"|"tiktok"} target Platform selected at export.
 * @param {object} config Data from boot_config.js.
 * @param {object} scope Game entry globals used to find the native APIs.
 * @param {function(object): void} boot Entry point from the generated engine module.
 * @param {object} platformServices Native service module selected at export.
 * @param {Function} [attachPump] WeChat notification factory, only in native builds.
 * @returns {Promise<object>} Resolves after main returns; opt-in diagnostics is a fresh read-only snapshot on each read.
 */
export function start(target, config, scope, boot, platformServices, attachPump) {
  if (!task) task = Promise.resolve().then(() => launch(target, config, scope, boot, platformServices, attachPump));
  return task;
}

async function launch(target, config, scope, boot, platformServices, attachPump) {
  const runtime = preflight(target, config, scope, boot, platformServices);
  const { now, timing } = runtime.performance;
  const started = now();
  const diagnostics = config.diagnostics === true ? createDiagnostics(now) : null;
  const trace = (stage, details = {}) => {
    if (diagnostics) diagnostics.stage(stage);
    const time = now();
    console.log("[DefoldMiniGame][startup]", JSON.stringify({
      startupId: timing.navigationStart, platform: target, engine: config.engineVersion, layout: config.bootLayout,
      stage, elapsedMs: time - started, ...details,
    }));
    return time;
  };
  trace.now = now;
  const loading = new StartupPackage(runtime, config, trace);
  const content = config.subpackages.length ? createContent(runtime, config, trace) : null;
  let bridge;
  let pump;
  let adapter;
  try {
    const backend = selectBackend(runtime, config);
    const database = createIndexedDB(backend);
    adapter = new BrowserEnvironment(runtime, config, database).toAdapter();
    loading.showLoading(0);
    if (config.engineSubpackage) await loading.loadEngineSubpackage();
    const files = loading.readArchive();
    if (!backend.durable) console.warn("[session] volatile storage");
    let playable = false;
    function markPlayable() {
      if (playable) return;
      playable = true;
      trace("first_playable");
      if (content) content.playable();
    }
    let probed = false;
    const prepareModule = (module) => {
      if (diagnostics) diagnostics.attachEngine(module);
      if (config.messageDelivery === "native") {
        pump = attachPump(module, runtime.lifecycle, () => bridge && bridge.hasItems());
      }
    };
    function runScript(text) {
      if (text === probe) {
        probed = true;
        return identity;
      }
      if (!bridge) {
        if (!probed) throw new Error("Expected ABI 2 probe");
        const methods = sessionMethods(runtime, adapter, database, markPlayable, config, diagnostics);
        if (content) content.register(methods);
        bridge = createTransport(methods, diagnostics, pump && pump.changed, runtime.lifecycle);
      }
      return bridge.run(text);
    }
    await runEngine({ runtime, config, adapter, boot, trace, files, runScript, content, diagnostics, prepareModule });
    trace("engine_running", { backend: backend.kind, durable: database.durable, ...database.health });
    if (content) content.running();
    console.log("[DefoldMiniGame] 5/5 the engine is running");
    const session = {
      state: "running",
      platform: target,
      get messageDelivery() { return pump ? (pump.isBound() ? "native" : "unbound") : "polling"; },
      get storage() { return database.health; },
    };
    if (diagnostics) {
      Object.defineProperty(session, "diagnostics", {
        enumerable: true, get: () => diagnostics.snapshot(bridge, runtime.lifecycle, pump),
      });
    }
    return Object.freeze(session);
  } catch (error) {
    if (pump) pump.close();
    if (bridge) bridge.close();
    if (adapter) adapter.dispose();
    runtime.dispose();
    trace("startup_failed");
    if (diagnostics && error && typeof error === "object" && Object.isExtensible(error) &&
        !Object.prototype.hasOwnProperty.call(error, "diagnostics")) {
      Object.defineProperty(error, "diagnostics", { get: () => diagnostics.snapshot(bridge, runtime.lifecycle, pump) });
    }
    throw error;
  } finally {
    loading.hideLoading();
  }
}
