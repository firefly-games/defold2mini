import { createPerformanceShim } from "./env/clock";

const ENGINE_METHODS = [
  "createCanvas", "createImage", "getFileSystemManager", "getPerformance", "getLaunchOptionsSync",
  "getWindowInfo", "getSystemInfoSync", "getDeviceInfo", "request", "connectSocket",
  "getStorageSync", "setStorageSync", "removeStorageSync", "showLoading", "hideLoading",
  "createWebAudioContext", "getAudioContext", "showKeyboard", "hideKeyboard",
];
const SERVICE_METHODS = [
  "shareAppMessage", "createRewardedVideoAd", "createBannerAd", "createCustomAd",
  "createInterstitialAd", "createInnerAudioContext",
];

// Optional properties can be throwing accessors on older hosts.
function readProperty(host, name) {
  try { return host && host[name]; } catch (_) { return undefined; }
}

function boundMethod(host, name) {
  const method = readProperty(host, name);
  if (typeof method !== "function") return undefined;
  try { return method.bind(host); } catch (_) { return undefined; }
}

function bindMethod(host, api, name) {
  if (!Object.prototype.hasOwnProperty.call(api, name)) api[name] = boundMethod(host, name);
}

function frameScheduler(global, scope, canvas) {
  // Frame IDs only belong to the scheduler that issued them.
  for (const source of new Set([global, scope, canvas])) {
    const request = boundMethod(source, "requestAnimationFrame");
    if (!request) continue;
    const cancel = boundMethod(source, "cancelAnimationFrame");
    if (cancel) return { request, cancel };
  }
  return { request: (tick) => setTimeout(tick, 16), cancel: clearTimeout };
}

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
 * @param {object} platformServices Statically imported SDK bindings for the export target.
 * @returns {object} Host bindings. The caller must call dispose() on startup failure.
 * @throws {Error} The config or host lacks a required capability.
 */
export function preflight(target, config, scope, boot, platformServices) {
  validate(target, config);
  const global = scope.GameGlobal || scope;
  const game = (scope.TTMinis && scope.TTMinis.game) || (global.TTMinis && global.TTMinis.game);
  if (game && target !== "tiktok") throw new Error("TikTok host conflicts with " + target);
  const host = target === "wechat" ? scope.wx : target === "douyin" ? scope.tt : target === "tiktok" ? game : null;
  if (!host || typeof boot !== "function") throw new Error("Missing host or engine entry");
  const wasmName = target === "wechat" ? "WXWebAssembly" : "TTWebAssembly";
  const native = readProperty(scope, wasmName) || (scope !== global && readProperty(global, wasmName));
  const standard = readProperty(scope, "WebAssembly");
  const instantiatePath = boundMethod(native, "instantiate");
  let instantiateBytes;
  if (!instantiatePath) {
    if (!config.wasm.candidates[0].endsWith(".br")) instantiateBytes = boundMethod(standard, "instantiate");
    if (!instantiateBytes) throw new Error("Unavailable WASM loader");
  }
  const api = Object.create(null);
  for (const name of ENGINE_METHODS) bindMethod(host, api, name);
  try {
    const env = host.env;
    if (env) api.env = { USER_DATA_PATH: env.USER_DATA_PATH };
  } catch (_) { /* storage falls back to memory */ }
  if (config.subpackages.length && target === "wechat") bindMethod(host, api, "preDownloadSubpackage");
  const has = (name) => typeof api[name] === "function";
  const required = ["createCanvas", "getFileSystemManager", "onShow", "onHide", "onTouchStart", "onTouchMove", "onTouchEnd"];
  if (config.engineSubpackage || config.subpackages.length) required.push("loadSubpackage");
  if (!has("getWindowInfo")) required.push("getSystemInfoSync");
  for (const name of required) {
    bindMethod(host, api, name);
    if (!has(name)) throw new Error("Missing host method " + name);
  }
  const fs = api.getFileSystemManager();
  if (!fs || typeof fs.readFileSync !== "function") throw new Error("Missing package reader");

  // Bind native methods to their actual receiver. Invalidate handlers even on hosts without off*.
  const cleanup = [];
  let active = true;
  for (const event of ["Show", "Hide", "TouchStart", "TouchMove", "TouchEnd", "TouchCancel", "WindowResize",
    "AudioInterruptionBegin", "AudioInterruptionEnd", "KeyboardInput", "KeyboardConfirm", "KeyboardComplete"]) {
    const on = "on" + event;
    const off = "off" + event;
    bindMethod(host, api, on);
    if (!has(on)) continue;
    bindMethod(host, api, off);
    const register = api[on];
    api[on] = (fn) => {
      const handler = (...args) => { if (active) fn(...args); };
      if (has(off)) cleanup.push(() => api[off](handler));
      register(handler);
    };
  }
  const info = (name) => {
    try { return has(name) ? api[name]() : {}; } catch (_) { return {}; }
  };
  const launch = info("getLaunchOptionsSync") || {};
  const lifecycle = { launch, latest: launch, visible: true, version: 0 };
  return {
    api, fs, global, lifecycle, platform: target,
    frameScheduler: (canvas) => frameScheduler(global, scope, canvas),
    performance: createPerformanceShim(api, global, scope),
    platformServices,
    bindServices() {
      if (target === "wechat") api.cloud = () => readProperty(host, "cloud");
      for (const name of SERVICE_METHODS) bindMethod(host, api, name);
      platformServices.bindPlatform(target, (name) => bindMethod(host, api, name));
    },
    capabilities: {
      loading: has("showLoading") && has("hideLoading"),
      keyboard: has("showKeyboard") && has("hideKeyboard") && has("onKeyboardInput"),
      webAudio: has("createWebAudioContext") || has("getAudioContext"),
    },
    getSystemInfo: () => Object.assign({}, info("getSystemInfoSync"), info("getDeviceInfo"), info("getWindowInfo")),
    instantiatePath, instantiateBytes,
    wasmConstructor: (name) => readProperty(native, name) || readProperty(standard, name),
    dispose() {
      active = false;
      while (cleanup.length) {
        try { cleanup.pop()(); } catch (_) { /* callback is already inert */ }
      }
    },
  };
}
