import { BrowserEnvironment } from "./environment";
import { StartupPackage } from "./packages";
import { SessionEngine } from "./engine";
import { createIndexedDB, selectBackend } from "./idb_store";
import { preflight } from "./host";

let task;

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
  try {
    const backend = selectBackend(runtime, config);
    const adapter = new BrowserEnvironment(runtime, config).toAdapter();
    loading.showLoading(0);
    if (config.engineSubpackage) await loading.loadEngineSubpackage();
    const files = loading.readArchive();
    if (!backend.durable) console.warn("[session] volatile storage");
    const database = createIndexedDB(backend);
    adapter.setIndexedDB(database);
    await new SessionEngine(runtime, config, adapter, boot, trace).run(files);
    trace("engine_running", { backend: backend.kind, durable: database.durable, ...database.health });
    console.log("[DefoldMiniGame] 5/5 the engine is running");
    return Object.freeze({ state: "running", platform: target, get storage() { return database.health; } });
  } catch (error) {
    runtime.dispose();
    trace("startup_failed");
    throw error;
  } finally {
    loading.hideLoading();
  }
}
