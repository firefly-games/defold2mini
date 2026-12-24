import { createContent } from "./content";
import { createTransport, probe, identity } from "./transport";
import { sessionMethods } from "./services";
import { BrowserEnvironment } from "./environment";
import { StartupPackage } from "./packages";
import { runEngine } from "./engine";
import { createIndexedDB, selectBackend } from "./idb_store";
import { preflight } from "./host";

let task;

/**
 * Start the exported game once. Later calls share the same promise, even after failure.
 * @param {"wechat"|"douyin"|"tiktok"} target Platform selected at export.
 * @param {object} config Data from boot_config.js.
 * @param {object} scope Game entry globals used to find the native APIs.
 * @param {function(object): void} boot Entry point from the generated engine module.
 * @returns {Promise<{state: string, platform: string, storage: object}>} Resolves after main returns.
 */
export function start(target, config, scope, boot) {
  if (!task) task = Promise.resolve().then(() => launch(target, config, scope, boot));
  return task;
}

async function launch(target, config, scope, boot) {
  const runtime = preflight(target, config, scope, boot);
  const started = Date.now();
  const trace = (stage, details = {}) => {
    const now = Date.now();
    console.log("[DefoldMiniGame][startup]", JSON.stringify({
      startupId: started, platform: target, engine: config.engineVersion, layout: config.bootLayout,
      stage, elapsedMs: now - started, ...details,
    }));
    return now;
  };
  trace.now = Date.now;
  const loading = new StartupPackage(runtime, config, trace);
  const content = config.subpackages.length ? createContent(runtime, config, trace) : null;
  let bridge;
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
    function runScript(text) {
      if (text === probe) {
        probed = true;
        return identity;
      }
      if (!bridge) {
        if (!probed) throw new Error("Expected ABI 2 probe");
        const methods = sessionMethods(runtime, adapter, database, markPlayable, config);
        if (content) content.register(methods);
        bridge = createTransport(methods);
      }
      return bridge.run(text);
    }
    await runEngine({ runtime, config, adapter, boot, trace, files, runScript, content });
    trace("engine_running", { backend: backend.kind, durable: database.durable, ...database.health });
    if (content) content.running();
    console.log("[DefoldMiniGame] 5/5 the engine is running");
    return Object.freeze({ state: "running", platform: target, get storage() { return database.health; } });
  } catch (error) {
    if (bridge) bridge.close();
    if (adapter) adapter.dispose();
    runtime.dispose();
    trace("startup_failed");
    throw error;
  } finally {
    loading.hideLoading();
  }
}
