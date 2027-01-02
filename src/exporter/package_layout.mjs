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
  "js/env/clock.js",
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
  "js/transport.js",
  "js/arguments.js",
  "js/content.js",
  "js/business.js",
  "js/objects.js",
  "js/transactions.js",
  "js/project.js",
]);

// The entry template imports the matching module. Keep vendor declarations out of other hosts.
export const PLATFORM_SERVICES = Object.freeze({
  wechat: "wechat",
  douyin: "tt",
  tiktok: "tt",
});

/**
 * @param {"wechat"|"douyin"|"tiktok"} platform Validated export target.
 * @param {string} [delivery] Native delivery adds the optional notification module.
 * @returns {string[]} Static runtime sources, relative to both runtime/ and the export root.
 */
export function runtimeFiles(platform, delivery = "polling") {
  const files = [...COMMON_RUNTIME_FILES, "js/" + PLATFORM_SERVICES[platform] + ".js"];
  if (platform === "wechat") files.push("js/wechat_generated.js", "js/wechat_game.js", "js/wechat_rank.js");
  if (platform === "wechat" && delivery === "native") files.push("js/notify.js");
  return files;
}
