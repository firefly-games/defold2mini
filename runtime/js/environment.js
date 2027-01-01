/**
 * Mini-game browser-compat adapter for the Defold HTML5 engine.
 *
 * Composes canvas, input, audio, network, and DOM shims into the browser
 * environment objects that dmloader.js and Emscripten expect, on top of the
 * selected mini-game provider. Host state stays local to the environment.
 */

import { DomListeners, createLogger, positiveNumber } from "./primitives";
import { CanvasHost, createWebGLConstructors } from "./env/canvas";
import { KeyboardBridge, TouchInputBridge, createBaseEvent } from "./env/input";
import { createAudioHost } from "./env/audio";
import { createNetworkConstructors } from "./env/network";
import {
  MiniGameBlob,
  MiniGameURL,
  createCryptoShim,
  createDocumentShim,
  createLocationShim,
  createNavigatorShim,
  createPerformanceShim,
} from "./env/dom";

export class BrowserEnvironment {
  /**
   * Create the browser bindings and attach native input and lifecycle listeners.
   * @param {object} runtime Preflight result. It retains ownership of the native listeners.
   * @param {object} [config] Canvas and engine audio settings.
   * @param {?object} [indexedDB] Session database facade exposed on window.
   */
  constructor(runtime, config = {}, indexedDB = null) {
    this._api = runtime.api;
    this._global = runtime.global;
    this._platform = runtime.platform;
    const systemInfo = runtime.getSystemInfo();
    const logger = createLogger("adapter");
    this._frameEndTimer = null;
    this._disposed = false;

    // The canvas, document, and window share one registry so DOM bubbling that
    // the engine relies on (e.g. canvas touchend reaching document listeners) works.
    this.events = new DomListeners("adapter");
    this.canvasHost = new CanvasHost({
      api: this._api,
      globalObject: this._global,
      systemInfo,
      config,
      events: this.events,
      logger,
    });
    this.performance = createPerformanceShim({ api: this._api, globalObject: this._global });

    const { document, createElement } = createDocumentShim({
      api: this._api,
      canvasHost: this.canvasHost,
      events: this.events,
    });
    this.document = document;
    this._createElement = createElement;
    this.navigator = createNavigatorShim({ platform: this._platform, systemInfo });
    this.location = createLocationShim(this._platform);
    this.crypto = createCryptoShim(this._global);

    const { XMLHttpRequest, WebSocket, dispose } = createNetworkConstructors(this._api);
    this._disposeNetwork = dispose;
    this.XMLHttpRequest = XMLHttpRequest;
    this.WebSocket = WebSocket;

    this.audio = createAudioHost({
      api: this._api,
      platform: this._platform,
      capabilities: runtime.capabilities,
      config,
      logger,
    });

    const { WebGLRenderingContext, WebGL2RenderingContext } = createWebGLConstructors(this._global);
    this.WebGLRenderingContext = WebGLRenderingContext;
    this.WebGL2RenderingContext = WebGL2RenderingContext;

    this.touchInput = new TouchInputBridge({
      api: this._api,
      canvas: this.canvasHost.canvas,
      events: this.events,
      performance: this.performance,
    });
    this.keyboard = runtime.capabilities.keyboard
      ? new KeyboardBridge({
        api: this._api,
        canvasHost: this.canvasHost,
        events: this.events,
        performance: this.performance,
        logger,
      })
      : null;
    this.canvasHost.setKeyboard(this.keyboard);

    const canvas = this.canvasHost.nativeCanvas;
    const animationHost = runtime.animationHost || (
      typeof canvas.requestAnimationFrame === "function" && typeof canvas.cancelAnimationFrame === "function" ? canvas : null
    );
    this._requestFrame = animationHost
      ? animationHost.requestAnimationFrame.bind(animationHost)
      : (tick) => setTimeout(() => tick(this.performance.now()), 16);
    this.cancelAnimationFrame = animationHost ? animationHost.cancelAnimationFrame.bind(animationHost) : clearTimeout;
    this.requestAnimationFrame = (callback) => this._requestAnimationFrame(callback);

    const canvasHost = this.canvasHost;
    this.screen = {
      get width() { return positiveNumber(systemInfo.screenWidth, canvasHost.viewportWidth); },
      get height() { return positiveNumber(systemInfo.screenHeight, canvasHost.viewportHeight); },
      get availWidth() { return canvasHost.viewportWidth; },
      get availHeight() { return canvasHost.viewportHeight; },
      orientation: { type: "portrait-primary", angle: 0, addEventListener() {}, removeEventListener() {} },
    };

    this.window = this._createWindow(indexedDB);
    this.touchInput.attach();
    this._bindLifecycle(runtime.lifecycle);
  }

  _requestAnimationFrame(callback) {
    return this._requestFrame((time) => {
      if (this._disposed) return;
      try {
        return callback(time);
      } finally {
        if (!this._disposed && this._frameEndTimer === null && this.touchInput.hasPendingFrameWork()) {
          this._frameEndTimer = setTimeout(() => {
            this._frameEndTimer = null;
            this.touchInput.endOfFrame();
          }, 0);
        }
      }
    });
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._frameEndTimer !== null) clearTimeout(this._frameEndTimer);
    this._disposeNetwork();
    this.audio.closeAll();
  }

  _createWindow(indexedDB) {
    const win = {
      document: this.document,
      navigator: this.navigator,
      location: this.location,
      screen: this.screen,
      performance: this.performance,
      canvas: this.canvasHost.canvas,
      crypto: this.crypto,
      devicePixelRatio: this.canvasHost.pixelRatio,
      innerWidth: this.canvasHost.viewportWidth,
      innerHeight: this.canvasHost.viewportHeight,
      outerWidth: this.canvasHost.viewportWidth,
      outerHeight: this.canvasHost.viewportHeight,
      scrollX: 0, scrollY: 0, pageXOffset: 0, pageYOffset: 0,
      isSecureContext: true,
      crossOriginIsolated: false,
      indexedDB,
      XMLHttpRequest: this.XMLHttpRequest,
      WebSocket: this.WebSocket,
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: (...args) => setInterval(...args),
      clearInterval: (id) => clearInterval(id),
      requestAnimationFrame: this.requestAnimationFrame,
      cancelAnimationFrame: this.cancelAnimationFrame,
      addEventListener: (type, listener) => this.events.on(type, listener),
      removeEventListener: (type, listener) => this.events.off(type, listener),
      dispatchEvent: (event) => { this.events.emit(event && event.type, event); return true; },
      scrollTo() {},
      focus() {}, blur() {},
      open() { return null; },
      alert(message) { console.warn("[alert]", message); },
      confirm() { return false; },
      prompt() { return null; },
      getComputedStyle: () => ({}),
      matchMedia: () => ({
        matches: false,
        addEventListener() {}, removeEventListener() {},
        addListener() {}, removeListener() {},
      }),
    };
    if (this.audio.enabled) {
      win.AudioContext = this.audio.AudioContext;
      win.webkitAudioContext = this.audio.AudioContext;
    }
    win.window = win;
    win.self = win;
    win.top = win;
    win.parent = win;
    win.globalThis = win;
    return win;
  }

  _bindLifecycle(lifecycle) {
    const baseEvent = (type) => createBaseEvent(type, this.canvasHost.canvas, this.performance);

    if (typeof this._api.onWindowResize === "function") {
      this._api.onWindowResize((res) => {
        const size = (res && res.size) || res || {};
        this.canvasHost.setViewportSize(size.windowWidth, size.windowHeight);
        this.window.innerWidth = this.canvasHost.viewportWidth;
        this.window.innerHeight = this.canvasHost.viewportHeight;
        this.window.outerWidth = this.canvasHost.viewportWidth;
        this.window.outerHeight = this.canvasHost.viewportHeight;
        this.events.emit("resize", baseEvent("resize"));
      });
    }

    function updateVisibility(visible, options) {
      lifecycle.visible = visible;
      if (visible) lifecycle.latest = options || {};
      lifecycle.version += 1;
      if (lifecycle.pumpVisibility) lifecycle.pumpVisibility();
      if (lifecycle.notify) lifecycle.notify();
    }
    this._api.onHide(() => {
      updateVisibility(false);
      this.touchInput.cancelAll();
      this.document.hidden = true;
      this.document.visibilityState = "hidden";
      this.events.emit("blur", baseEvent("blur"));
      this.events.emit("visibilitychange", baseEvent("visibilitychange"));
      this.audio.suspendAll();
    });
    this._api.onShow((options) => {
      updateVisibility(true, options);
      this.document.hidden = false;
      this.document.visibilityState = "visible";
      this.audio.resumeAll();
      this.events.emit("focus", baseEvent("focus"));
      this.events.emit("visibilitychange", baseEvent("visibilitychange"));
    });

    if (typeof this._api.onAudioInterruptionBegin === "function") {
      this._api.onAudioInterruptionBegin(() => {
        this.audio.suspendAll();
      });
    }
    if (typeof this._api.onAudioInterruptionEnd === "function") {
      this._api.onAudioInterruptionEnd(() => {
        if (!this.document.hidden) this.audio.resumeAll();
      });
    }
  }

  toAdapter() {
    const createElement = this._createElement;
    return {
      platform: this._platform,
      canvas: this.canvasHost.canvas,
      nativeCanvas: this.canvasHost.nativeCanvas,
      usesProxyCanvas: this.canvasHost.usesProxyCanvas,
      window: this.window,
      document: this.document,
      navigator: this.navigator,
      location: this.location,
      screen: this.screen,
      performance: this.performance,
      crypto: this.crypto,
      XMLHttpRequest: this.XMLHttpRequest,
      WebSocket: this.WebSocket,
      AudioContext: this.audio.AudioContext,
      WebGLRenderingContext: this.WebGLRenderingContext,
      WebGL2RenderingContext: this.WebGL2RenderingContext,
      Blob: MiniGameBlob,
      URL: MiniGameURL,
      Image: function Image() { return createElement("img"); },
      requestAnimationFrame: this.requestAnimationFrame,
      cancelAnimationFrame: this.cancelAnimationFrame,
      pixelRatio: this.canvasHost.pixelRatio,
      hostPixelRatio: this.canvasHost.hostPixelRatio,
      engineAudio: this.audio.enabled,
      closeAudio: this.audio.closeAll,
      dispose: () => this.dispose(),
      keyboard: this.keyboard,
    };
  }
}
