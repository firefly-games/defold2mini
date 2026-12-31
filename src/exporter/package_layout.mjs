// Paths shared by config validation, assembly, measurement and publication.
export const MANIFEST_NAME = ".defold-mini-game-export.json";
export const ENGINE_SUBPACKAGE = "engine";
export const MAIN_BOOT_DIRECTORY = "boot";
export const ASSETS_DIRECTORY = "assets";

export const PROJECT_FILES = Object.freeze(["project.config.json", "project.private.config.json"]);

/** Runtime files copied verbatim into every export: Each path is relative to both the runtime directory and the export root. */
export const COMMON_RUNTIME_FILES = Object.freeze([
  "js/environment.js",
  "js/env/audio.js",
  "js/env/canvas.js",
  "js/env/dom.js",
  "js/env/input.js",
  "js/env/network.js",
  "js/idb_store.js",
  "js/persistence/backends.js",
  "js/persistence/records.js",
  "js/persistence/transaction.js",
  "js/primitives.js",
  "js/package_loader.js",
  "js/bootstrap.js",
  "js/diagnostics.js",
  "js/engine.js",
  "js/host.js",
  "js/packages.js",
  "js/services.js",
  "js/wechat.js",
  "js/wechat_generated.js",
  "js/transport.js",
  "js/arguments.js",
  "js/content.js",
  "js/business.js",
  "js/objects.js",
  "js/transactions.js",
  "js/project.js",
]);
