/**
 * Single source of truth for mini-game platform detection.
 *
 * Every runtime module consumes this provider instead of probing `wx` or `tt`
 * on its own. Keeping the selected API and the platform name together prevents
 * mixed-provider behaviour and turns a missing host into a clear error instead
 * of an undeclared-global ReferenceError.
 *
 * The provider contract is shared with godot_for_minigame: one export targets
 * exactly one of WeChat (`wx`), Douyin (`tt`), or TikTok Native
 * (`TTMinis.game`).
 */

const BRIDGE_ABI_VERSION = 1;
const RUNTIME_SCHEMA_VERSION = 1;
const RUNTIME_BRAND = "defold-mini-game-platform-runtime";
const RUNTIME_KEY = "__defoldMiniGamePlatformRuntime";
const EMPTY_API = Object.freeze({});

function safeSet(target, key, value) {
  if (!target) return;
  try {
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
  } catch (_) {
    try { target[key] = value; } catch (_2) { /* read-only host object */ }
  }
}

function objectOrNull(value) {
  return value && (typeof value === "object" || typeof value === "function") ? value : null;
}

function normalisePlatform(value) {
  const name = String(value || "").toLowerCase();
  if (name === "wechat" || name === "weixin" || name === "wx") return "wechat";
  if (name === "douyin" || name === "tt") return "douyin";
  if (name === "tiktok" || name === "tiktok_native") return "tiktok";
  return "unknown";
}

function callObject(api, methodName) {
  if (!api || typeof api[methodName] !== "function") return null;
  try {
    return objectOrNull(api[methodName].call(api));
  } catch (_) {
    return null;
  }
}

class PlatformProvider {
  constructor(scope) {
    this.brand = RUNTIME_BRAND;
    this.schemaVersion = RUNTIME_SCHEMA_VERSION;
    this.abiVersion = BRIDGE_ABI_VERSION;
    this.scope = scope;
    this.global = objectOrNull(scope.GameGlobal) || scope;

    const configured = objectOrNull(this.global.__defoldMiniGameConfig);
    const explicitPlatform = normalisePlatform(
      this.global.__platform || (configured && configured.platform),
    );
    const wxApi = objectOrNull(scope.wx);
    const ttApi = objectOrNull(scope.tt);
    const scopeTtMinis = objectOrNull(scope.TTMinis);
    const globalTtMinis = objectOrNull(this.global.TTMinis);
    const tiktokApi = objectOrNull(scopeTtMinis && scopeTtMinis.game)
      || objectOrNull(globalTtMinis && globalTtMinis.game);

    if (explicitPlatform === "wechat") {
      this.platform = "wechat";
      this.apiPrefix = "wx";
      this.api = wxApi || EMPTY_API;
    } else if (explicitPlatform === "douyin") {
      this.platform = "douyin";
      this.apiPrefix = "tt";
      this.api = ttApi || EMPTY_API;
    } else if (explicitPlatform === "tiktok") {
      this.platform = "tiktok";
      this.apiPrefix = "TTMinis.game";
      this.api = tiktokApi || EMPTY_API;
    } else if (tiktokApi) {
      // TTMinis.game is a TikTok-specific signal. TikTok may also expose `wx`
      // and `tt` compatibility aliases, so it wins every automatic tie.
      this.platform = "tiktok";
      this.apiPrefix = "TTMinis.game";
      this.api = tiktokApi;
    } else if (wxApi) {
      this.platform = "wechat";
      this.apiPrefix = "wx";
      this.api = wxApi;
    } else if (ttApi) {
      this.platform = "douyin";
      this.apiPrefix = "tt";
      this.api = ttApi;
    } else {
      this.platform = explicitPlatform;
      this.apiPrefix = "platform";
      this.api = EMPTY_API;
    }

    this.available = this.api !== EMPTY_API;
    this.capabilities = Object.freeze(this._detectCapabilities());
    this.bridgeInfo = Object.freeze({
      brand: RUNTIME_BRAND,
      runtimeSchemaVersion: RUNTIME_SCHEMA_VERSION,
      abiVersion: BRIDGE_ABI_VERSION,
      platform: this.platform,
      apiPrefix: this.apiPrefix,
      capabilities: this.capabilities,
    });
  }

  has(apiName) {
    return typeof this.api[apiName] === "function";
  }

  hasAll(apiNames) {
    return apiNames.every((name) => this.has(name));
  }

  requireApi(consumer = "mini-game runtime") {
    if (this.available) return this.api;
    throw new Error(
      `[PlatformRuntime] ${consumer} requires a WeChat (wx), Douyin (tt), or TikTok (TTMinis.game) mini-game API`,
    );
  }

  requirePlatform(expectedPlatform, consumer = "mini-game runtime") {
    const expected = normalisePlatform(expectedPlatform);
    if (expected === "unknown") {
      throw new Error(`[PlatformRuntime] ${consumer} declared an invalid platform: ${expectedPlatform}`);
    }
    this.requireApi(consumer);
    if (this.platform !== expected) {
      throw new Error(
        `[PlatformRuntime] ${consumer} requires ${expected}, but detected ${this.platform}`,
      );
    }
    return this.api;
  }

  requireCapabilities(capabilityNames, consumer = "mini-game runtime") {
    this.requireApi(consumer);
    const requested = Array.isArray(capabilityNames) ? capabilityNames : [capabilityNames];
    const missing = requested.filter((name) => this.capabilities[name] !== true);
    if (missing.length > 0) {
      throw new Error(
        `[PlatformRuntime] ${consumer} is missing required capabilities: ${missing.join(", ")}`,
      );
    }
    return this.api;
  }

  getSystemInfo() {
    const legacy = callObject(this.api, "getSystemInfoSync") || {};
    const device = callObject(this.api, "getDeviceInfo") || {};
    const modern = callObject(this.api, "getWindowInfo") || {};
    return Object.assign({}, legacy, device, modern);
  }

  getBridgeInfo() {
    return this.bridgeInfo;
  }

  /** The host WebAssembly object that loads a module from a package path. */
  getNativeWebAssembly() {
    const wxWebAssembly = objectOrNull(this.scope.WXWebAssembly)
      || objectOrNull(this.global.WXWebAssembly);
    const ttWebAssembly = objectOrNull(this.scope.TTWebAssembly)
      || objectOrNull(this.global.TTWebAssembly);
    if (this.platform === "wechat") return wxWebAssembly;
    if (this.platform === "douyin" || this.platform === "tiktok") return ttWebAssembly;
    return null;
  }

  getStandardWebAssembly() {
    return objectOrNull(this.scope.WebAssembly);
  }

  _detectCapabilities() {
    return {
      canvas: this.has("createCanvas"),
      image: this.has("createImage"),
      request: this.has("request"),
      socket: this.has("connectSocket"),
      fileSystem: this.has("getFileSystemManager"),
      storage: this.hasAll(["getStorageSync", "setStorageSync"]),
      touch: this.hasAll(["onTouchStart", "onTouchMove", "onTouchEnd"]),
      touchCancel: this.has("onTouchCancel"),
      windowInfo: this.has("getWindowInfo") || this.has("getSystemInfoSync"),
      windowResize: this.has("onWindowResize"),
      subpackage: this.has("loadSubpackage"),
      updateManager: this.has("getUpdateManager"),
      // TikTok Native exposes the show/hide lifecycle but does not guarantee a
      // global onError hook. Engine startup must not depend on that optional API.
      lifecycle: this.hasAll(["onShow", "onHide"]),
      runtimeError: this.has("onError"),
      keyboard: this.hasAll(["showKeyboard", "hideKeyboard", "onKeyboardInput"]),
      loading: this.hasAll(["showLoading", "hideLoading"]),
      webAudio: this.has("createWebAudioContext") || this.has("getAudioContext"),
      innerAudio: this.has("createInnerAudioContext"),
      webAssembly: this.getNativeWebAssembly() !== null || this.getStandardWebAssembly() !== null,
    };
  }
}

function isCompatibleRuntime(candidate, scope, runtimeGlobal) {
  return !!candidate
    && candidate.brand === RUNTIME_BRAND
    && candidate.schemaVersion === RUNTIME_SCHEMA_VERSION
    && candidate.abiVersion === BRIDGE_ABI_VERSION
    && candidate.scope === scope
    && candidate.global === runtimeGlobal
    && typeof candidate.requireApi === "function"
    && typeof candidate.requirePlatform === "function"
    && typeof candidate.requireCapabilities === "function"
    && typeof candidate.getSystemInfo === "function"
    && typeof candidate.getBridgeInfo === "function";
}

const runtimeScope = typeof globalThis === "object" && globalThis ? globalThis : {};
const runtimeGlobal = objectOrNull(runtimeScope.GameGlobal) || runtimeScope;
let PlatformRuntime = objectOrNull(runtimeGlobal[RUNTIME_KEY]) || objectOrNull(runtimeScope[RUNTIME_KEY]);

if (!isCompatibleRuntime(PlatformRuntime, runtimeScope, runtimeGlobal)) {
  PlatformRuntime = new PlatformProvider(runtimeScope);
}

safeSet(runtimeScope, RUNTIME_KEY, PlatformRuntime);
safeSet(runtimeGlobal, RUNTIME_KEY, PlatformRuntime);

export {
  BRIDGE_ABI_VERSION,
  PlatformProvider,
  PlatformRuntime,
  RUNTIME_BRAND,
  RUNTIME_SCHEMA_VERSION,
};
