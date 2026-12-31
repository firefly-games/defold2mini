/**
 * Browser DOM, navigator, location, performance, crypto, Blob, and URL shims.
 */

import { createStyle } from "./canvas";

const INTEGER_TYPED_ARRAYS = new Set([
  "Int8Array", "Uint8Array", "Uint8ClampedArray",
  "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
  "BigInt64Array", "BigUint64Array",
]);

/**
 * @param {object} options Host API, canvas owner and local event dispatcher.
 * @returns {object} Minimal document used by the engine loader.
 */
function createDocumentShim({ api, canvasHost, events }) {
  function createElement(tag) {
    const name = String(tag || "").toLowerCase();
    if (name === "canvas") {
      const offscreen = api.createCanvas();
      const nativeGet = typeof offscreen.getContext === "function" ? offscreen.getContext.bind(offscreen) : null;
      try {
        offscreen.getContext = function (type, attributes) {
          try { return nativeGet ? nativeGet(type, attributes) : null; } catch (_) { return null; }
        };
      } catch (_) { /* keep the host implementation */ }
      return offscreen;
    }
    if ((name === "img" || name === "image") && typeof api.createImage === "function") {
      return api.createImage();
    }
    return {
      tagName: name.toUpperCase(), style: createStyle(), className: "", id: "", src: "", type: "",
      innerHTML: "", textContent: "", children: [], childNodes: [], parentElement: null, parentNode: null,
      setAttribute() {}, getAttribute() { return null; }, hasAttribute() { return false; }, removeAttribute() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
      appendChild(child) { return child; }, removeChild(child) { return child; },
      insertBefore(node) { return node; }, replaceChild(node) { return node; },
      remove() {}, focus() {}, blur() {}, click() {},
      cloneNode() { return createElement(name); },
      contains() { return false; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    };
  }

  const createContainer = () => ({
    style: createStyle(),
    appendChild(child) { return child; },
    removeChild(child) { return child; },
    insertBefore(node) { return node; },
    contains() { return true; },
    get clientWidth() { return canvasHost.viewportWidth; },
    get clientHeight() { return canvasHost.viewportHeight; },
  });

  const document = {
    readyState: "complete",
    visibilityState: "visible",
    hidden: false,
    title: "",
    activeElement: canvasHost.canvas,
    fullscreenElement: null,
    fullscreenEnabled: false,
    mozFullScreenEnabled: false,
    webkitFullscreenEnabled: false,
    msFullscreenEnabled: false,
    pointerLockElement: null,
    currentScript: { src: "" },
    scripts: [],
    documentElement: createContainer(),
    head: createContainer(),
    body: createContainer(),
    createElement,
    createElementNS(_namespace, tag) { return createElement(tag); },
    createTextNode(text) { return { textContent: String(text) }; },
    createEvent() { return { initEvent() {}, preventDefault() {}, stopPropagation() {} }; },
    getElementById(id) { return id === "canvas" ? canvasHost.canvas : null; },
    getElementsByTagName(tag) {
      if (tag === "canvas") return [canvasHost.canvas];
      if (tag === "head") return [document.head];
      if (tag === "body") return [document.body];
      return [];
    },
    querySelector(selector) {
      if (selector === "canvas" || selector === "#canvas") return canvasHost.canvas;
      if (selector === "body") return document.body;
      if (selector === "head") return document.head;
      return null;
    },
    querySelectorAll(selector) {
      return selector === "canvas" || selector === "#canvas" ? [canvasHost.canvas] : [];
    },
    addEventListener: (type, listener) => events.on(type, listener),
    removeEventListener: (type, listener) => events.off(type, listener),
    dispatchEvent(event) { events.emit(event && event.type, event); return true; },
    exitPointerLock() {},
    exitFullscreen() { return Promise.resolve(); },
    hasFocus() { return !document.hidden; },
  };

  return { document, createElement };
}

function buildUserAgent(platform, systemInfo) {
  const system = String(systemInfo.system || "");
  const hostPlatform = String(systemInfo.platform || "").toLowerCase();
  const model = String(systemInfo.model || "Unknown").replace(/[;()]/g, " ").trim() || "Unknown";
  const suffix = `MiniGame DefoldMiniGame/${platform}`;
  const version = (system.match(/(\d+(?:[._]\d+)*)/) || [])[1] || "";
  // A developer tool reports the system of the device it simulates, but the game
  // runs in Chromium. Passing an old simulated iOS version would send Defold to
  // WebGL 1, so a developer tool gets the generic user agent below.
  const simulated = hostPlatform === "devtools";
  if (!simulated && (hostPlatform === "ios" || /^ios/i.test(system))) {
    const iosVersion = (version || "15.4").replace(/\./g, "_");
    return `Mozilla/5.0 (iPhone; CPU iPhone OS ${iosVersion} like Mac OS X) AppleWebKit/605.1.15 `
      + `(KHTML, like Gecko) Mobile/15E148 ${suffix}`;
  }
  if (!simulated && (hostPlatform === "android" || /^android/i.test(system))) {
    return `Mozilla/5.0 (Linux; Android ${version || "10"}; ${model}) AppleWebKit/537.36 `
      + `(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 ${suffix}`;
  }
  return `Mozilla/5.0 (${hostPlatform || "minigame"}; ${model}) AppleWebKit/537.36 `
    + `(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ${suffix}`;
}

/**
 * @param {object} options Platform and host-reported system information.
 * @returns {object} Navigator fields used for engine feature detection.
 */
function createNavigatorShim({ platform, systemInfo }) {
  const language = String(systemInfo.language || "en").replace("_", "-");
  return {
    userAgent: buildUserAgent(platform, systemInfo),
    platform: String(systemInfo.platform || "MiniGame"),
    language,
    languages: [language],
    onLine: true,
    maxTouchPoints: 10,
    hardwareConcurrency: 4,
    userActivation: { hasBeenActive: true, isActive: true },
    getGamepads: () => [],
    vibrate: () => false,
  };
}

/**
 * @param {string} platform Export target.
 * @returns {object} Synthetic location for resolving packaged resources.
 */
function createLocationShim(platform) {
  return {
    href: `https://${platform}.minigame.localhost/index.html`,
    protocol: "https:",
    host: `${platform}.minigame.localhost`,
    hostname: `${platform}.minigame.localhost`,
    port: "",
    pathname: "/index.html",
    search: "",
    hash: "",
    origin: `https://${platform}.minigame.localhost`,
    assign() {},
    reload() {},
    replace() {},
    toString() { return this.href; },
  };
}

/**
 * @param {object} options Bound host and global clock.
 * @returns {object} Millisecond timer with wall-clock fallback.
 */
function createPerformanceShim({ api, globalObject }) {
  const hostPerformance = (typeof api.getPerformance === "function") ? (() => {
    try { return api.getPerformance(); } catch (_) { return null; }
  })() : null;
  const startTime = Date.now();
  return {
    // WeChat's getPerformance().now() reports microseconds on some clients, so
    // the adapter keeps one millisecond clock for every host.
    now: () => {
      if (globalObject.performance && typeof globalObject.performance.now === "function") {
        return globalObject.performance.now();
      }
      return Date.now() - startTime;
    },
    timing: { navigationStart: startTime },
    mark() {},
    measure() {},
    getEntriesByName: () => [],
    getEntriesByType: () => [],
    clearMarks() {},
    clearMeasures() {},
    host: hostPerformance,
  };
}

/**
 * @param {object} globalObject Host bindings checked before the global scope.
 * @returns {object} Host crypto or a compatibility fallback unsuitable for secrets.
 */
function createCryptoShim(globalObject) {
  if (globalObject.crypto && typeof globalObject.crypto.getRandomValues === "function") {
    return globalObject.crypto;
  }
  if (typeof globalThis.crypto === "object" && globalThis.crypto
      && typeof globalThis.crypto.getRandomValues === "function") {
    return globalThis.crypto;
  }
  return {
    // Compatibility fallback only; never replaces a host implementation.
    getRandomValues(view) {
      const tag = ArrayBuffer.isView(view) ? Object.prototype.toString.call(view).slice(8, -1) : "";
      if (!INTEGER_TYPED_ARRAYS.has(tag)) throw new TypeError("getRandomValues expects an integer TypedArray");
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
      return view;
    },
  };
}

/**
 * @param {Array} [parts] Retained by reference for size accounting.
 * @param {object} [options] Optional MIME type.
 */
class MiniGameBlob {
  constructor(parts, options) {
    this.parts = parts || [];
    this.type = (options && options.type) || "";
    this.size = this.parts.reduce((total, part) => total + ((part && (part.byteLength ?? part.length)) || 0), 0);
  }
}

const MiniGameURL = {
  createObjectURL: () => "",
  revokeObjectURL: () => {},
};

export {
  MiniGameBlob,
  MiniGameURL,
  createCryptoShim,
  createDocumentShim,
  createLocationShim,
  createNavigatorShim,
  createPerformanceShim,
};
