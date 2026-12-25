import { WECHAT_NATIVE_METHODS } from "./wechat_generated";

function validate(target, config) {
  if (config.diagnostics !== undefined && typeof config.diagnostics !== "boolean") {
    throw new Error("Invalid diagnostics mode");
  }
  if (config.schema !== 2 || config.bridgeAbi !== 2 || config.platform !== target ||
      config.engineVersion !== "1.14.2" || config.loaderGeneration !== "session") {
    throw new Error("Incompatible session configuration");
  }
  if (target === "tiktok" && config.persistence === "fs") throw new Error("Unsafe TikTok storage mode");
  if (!["off", "storage", "fs"].includes(config.persistence)) throw new Error("Invalid storage mode");
  for (const size of [config.wasm.size, config.wasm.packagedSize]) {
    if (!Number.isSafeInteger(size) || size < 1) throw new Error("Invalid WASM length");
  }
  const main = config.bootLayout === "main";
  if (main ? target !== "wechat" || config.engineSubpackage !== null
    : config.bootLayout !== "engine-subpackage" || config.engineSubpackage !== "engine") {
    throw new Error("Invalid package layout");
  }
  const root = main ? "boot/" : "engine/";
  const paths = config.wasm.candidates;
  if (paths.length !== 1 || ![root + "dmengine.wasm", root + "dmengine.wasm.br"].includes(paths[0])) {
    throw new Error("Invalid WASM path");
  }
  if (!Number.isFinite(config.startTimeoutMs) || config.startTimeoutMs <= 0) throw new Error("Invalid timeout");
  const names = new Set(config.subpackages);
  const archives = new Set();
  if (!Array.isArray(config.subpackages) || names.size !== config.subpackages.length ||
      !Array.isArray(config.contentArchives) || !Array.isArray(config.prefetchSubpackages) ||
      (target !== "wechat" && (config.contentArchives.length || config.prefetchSubpackages.length))) {
    throw new Error("Invalid content configuration");
  }
  const normalized = new Set();
  for (const name of names) {
    if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name) ||
        /^(engine|boot|assets|js)$/i.test(name) || normalized.has(name.toLowerCase())) {
      throw new Error("Invalid package name");
    }
    normalized.add(name.toLowerCase());
  }
  if (config.packageTexts !== undefined && (!Array.isArray(config.packageTexts) ||
      config.packageTexts.some(({ name, key }) => target === "tiktok" || !names.has(name) ||
        typeof key !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(key)))) {
    throw new Error("Invalid text assets");
  }
  for (const entry of config.contentArchives) {
    if (!names.has(entry.name) || archives.has(entry.name) || entry.path !== entry.name + "/content.zip" ||
        !Number.isSafeInteger(entry.size) || entry.size <= 0) throw new Error("Invalid content archive");
    archives.add(entry.name);
  }
  for (const name of config.prefetchSubpackages) {
    if (!names.has(name)) throw new Error("Unknown prefetch package");
  }
  if (!config.archive.length) throw new Error("Missing archive");
  for (const file of config.archive) {
    if (!/^[\w.-]+$/.test(file.name) || file.name === "." || file.name === "..") throw new Error("Invalid file name");
    let offset = 0;
    for (const piece of file.pieces) {
      if (!piece.path.startsWith(root + "archive/") || !/^[\w.-]+\.bin$/.test(piece.path.slice(root.length + 8)) ||
          !Number.isSafeInteger(piece.size) || piece.size < 0 || piece.offset !== offset) {
        throw new Error("Invalid archive piece");
      }
      offset += piece.size;
    }
    if (!file.pieces.length || offset !== file.size) throw new Error("Invalid archive length");
  }
}

/**
 * Check the package and bind host methods before creating a canvas or attaching listeners.
 * @param {"wechat"|"douyin"|"tiktok"} target Platform selected at export.
 * @param {object} config Data from boot_config.js.
 * @param {object} scope Game entry globals.
 * @param {Function} boot Generated engine entry, checked here and called later by runEngine.
 * @returns {object} Host bindings. The caller must call dispose() on startup failure.
 * @throws {Error} The config or host lacks a required capability.
 */
export function preflight(target, config, scope, boot) {
  validate(target, config);
  const global = scope.GameGlobal || scope;
  const game = (scope.TTMinis && scope.TTMinis.game) || (global.TTMinis && global.TTMinis.game);
  if (game && target !== "tiktok") throw new Error("TikTok host conflicts with " + target);
  const host = target === "wechat" ? scope.wx : target === "douyin" ? scope.tt : target === "tiktok" ? game : null;
  if (!host || typeof boot !== "function") throw new Error("Missing host or engine entry");
  const wasmName = target === "wechat" ? "WXWebAssembly" : "TTWebAssembly";
  const native = scope[wasmName] || global[wasmName];
  const standard = scope.WebAssembly;
  if ((!native || typeof native.instantiate !== "function") &&
      (config.wasm.candidates[0].endsWith(".br") || !standard || typeof standard.instantiate !== "function")) {
    throw new Error("Unavailable WASM loader");
  }
  const has = (name) => typeof host[name] === "function";
  const required = ["createCanvas", "getFileSystemManager", "onShow", "onHide", "onTouchStart", "onTouchMove", "onTouchEnd"];
  if (config.engineSubpackage) required.push("loadSubpackage");
  if (!has("getWindowInfo")) required.push("getSystemInfoSync");
  for (const name of required) if (!has(name)) throw new Error("Missing host method " + name);
  const fs = host.getFileSystemManager();
  if (!fs || typeof fs.readFileSync !== "function") throw new Error("Missing package reader");

  // Bind native methods to their actual receiver. Invalidate handlers even on hosts without off*.
  const api = { env: host.env };
  const cleanup = [];
  let active = true;
  const nativeMethods = target === "wechat" ? WECHAT_NATIVE_METHODS : [
    "login", "shareAppMessage", "onShareAppMessage", "offShareAppMessage", "onCopyUrl", "offCopyUrl",
    "showToast", "hideToast", "showModal", "vibrateLong", "vibrateShort", "setClipboardData", "getClipboardData",
    "setKeepScreenOn", "getMenuButtonBoundingClientRect", "exitMiniProgram", "restartMiniProgram",
    "createRewardedVideoAd", "createBannerAd", "createCustomAd", "createSplashAd", "createInterstitialAd",
    "createInnerAudioContext", "createGameClubButton", "createPageManager", "getGameClubData",
    "requestMidasPayment", "requestGamePayment", "pay", "checkSession", "createCanvas", "createImage", "getPerformance", "request", "connectSocket",
    "getStorageSync", "setStorageSync", "removeStorageSync", "showLoading", "hideLoading", "loadSubpackage", "preDownloadSubpackage",
    "createWebAudioContext", "getAudioContext", "showKeyboard", "hideKeyboard", "updateKeyboard"];
  for (const name of new Set(nativeMethods)) {
    if (has(name)) api[name] = host[name].bind(host);
  }
  for (const event of ["Show", "Hide", "TouchStart", "TouchMove", "TouchEnd", "TouchCancel", "WindowResize",
    "AudioInterruptionBegin", "AudioInterruptionEnd", "KeyboardInput", "KeyboardConfirm", "KeyboardComplete"]) {
    const on = "on" + event;
    const off = "off" + event;
    if (!has(on)) continue;
    api[on] = (fn) => {
      const handler = (...args) => { if (active) fn(...args); };
      cleanup.push(() => { if (has(off)) host[off](handler); });
      host[on](handler);
    };
  }
  const info = (name) => {
    try { return has(name) ? host[name]() : {}; } catch (_) { return {}; }
  };
  const animationHost = [global, scope].find((candidate) =>
    typeof candidate.requestAnimationFrame === "function" && typeof candidate.cancelAnimationFrame === "function");
  const launch = info("getLaunchOptionsSync") || {};
  const lifecycle = { launch, latest: launch, visible: true, version: 0 };
  return {
    api, fs, global, animationHost, lifecycle, platform: target,
    capabilities: {
      loading: has("showLoading") && has("hideLoading"),
      keyboard: has("showKeyboard") && has("hideKeyboard") && has("onKeyboardInput"),
      webAudio: has("createWebAudioContext") || has("getAudioContext"),
    },
    getSystemInfo: () => Object.assign({}, info("getSystemInfoSync"), info("getDeviceInfo"), info("getWindowInfo")),
    nativeWasm: native, standardWasm: standard,
    dispose() {
      active = false;
      while (cleanup.length) {
        try { cleanup.pop()(); } catch (_) { /* callback is already inert */ }
      }
    },
  };
}
