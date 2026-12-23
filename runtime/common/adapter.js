/**
 * Mini-game browser-compat adapter for the Defold HTML5 engine.
 *
 * Composes canvas, input, audio, network, and DOM shims into the browser
 * environment objects that dmloader.js and Emscripten expect, on top of the
 * selected mini-game provider. Nothing here is written to the global scope
 * except the debug handle on GameGlobal.
 */

import { PlatformRuntime } from "./js/platform_runtime";
import { EventBus, createLogger, defineSafeProperty, positiveNumber } from "./js/primitives";
import { CanvasHost, createWebGLConstructors } from "./js/env/canvas";
import { KeyboardBridge, TouchInputBridge, createBaseEvent } from "./js/env/input";
import { AudioHost } from "./js/env/audio";
import { createNetworkConstructors } from "./js/env/network";
import {
  MiniGameBlob,
  MiniGameURL,
  createCryptoShim,
  createDocumentShim,
  createLocationShim,
  createNavigatorShim,
  createPerformanceShim,
} from "./js/env/dom";

class BrowserEnvironment {
  constructor(runtime) {
    this._runtime = runtime;
    this._api = runtime.requireCapabilities(["canvas", "windowInfo", "touch"], "adapter");
    this._global = runtime.global;
    this._config = (this._global.__defoldMiniGameConfig && typeof this._global.__defoldMiniGameConfig === "object")
      ? this._global.__defoldMiniGameConfig
      : {};
    this._platform = runtime.platform;
    this._systemInfo = runtime.getSystemInfo();
    this._logger = createLogger("adapter");
    this._frameEndScheduled = false;
    this._audioInterrupted = false;

    // The canvas, document, and window share one registry so DOM bubbling that
    // the engine relies on (e.g. canvas touchend reaching document listeners) works.
    this.events = new EventBus("adapter");
    this.canvasHost = new CanvasHost({
      api: this._api,
      globalObject: this._global,
      systemInfo: this._systemInfo,
      config: this._config,
      events: this.events,
      logger: this._logger,
    });
    this.performance = createPerformanceShim({ api: this._api, globalObject: this._global });

    const { document, createElement } = createDocumentShim({
      api: this._api,
      canvasHost: this.canvasHost,
      events: this.events,
    });
    this.document = document;
    this._createElement = createElement;
    this.navigator = createNavigatorShim({ platform: this._platform, systemInfo: this._systemInfo });
    this.location = createLocationShim(this._platform);
    this.crypto = createCryptoShim(this._global);

    const { XMLHttpRequest, WebSocket } = createNetworkConstructors(this._api);
    this.XMLHttpRequest = XMLHttpRequest;
    this.WebSocket = WebSocket;

    this.audio = new AudioHost({
      api: this._api,
      platform: this._platform,
      capabilities: runtime.capabilities,
      config: this._config,
      logger: this._logger,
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
        logger: this._logger,
      })
      : null;
    this.canvasHost.setKeyboard(this.keyboard);

    this.requestAnimationFrame = (callback) => this._requestAnimationFrame(callback);
    this.cancelAnimationFrame = (id) => this._cancelAnimationFrame(id);

    const canvasHost = this.canvasHost;
    const systemInfo = this._systemInfo;
    this.screen = {
      get width() { return positiveNumber(systemInfo.screenWidth, canvasHost.viewportWidth); },
      get height() { return positiveNumber(systemInfo.screenHeight, canvasHost.viewportHeight); },
      get availWidth() { return canvasHost.viewportWidth; },
      get availHeight() { return canvasHost.viewportHeight; },
      orientation: { type: "portrait-primary", angle: 0, addEventListener() {}, removeEventListener() {} },
    };

    this.window = this._createWindow();
    this.touchInput.attach();
    this._bindLifecycle();
  }

  _endOfFrame() {
    this._frameEndScheduled = false;
    this.touchInput.endOfFrame();
  }

  _requestAnimationFrame(callback) {
    const tick = (time) => {
      try {
        return callback(time);
      } finally {
        // Schedule an end-of-frame pass only when touch state needs advancing.
        if (!this._frameEndScheduled && this.touchInput.hasPendingFrameWork()) {
          this._frameEndScheduled = true;
          setTimeout(() => this._endOfFrame(), 0);
        }
      }
    };
    if (typeof this._global.requestAnimationFrame === "function") return this._global.requestAnimationFrame(tick);
    if (typeof requestAnimationFrame === "function") return requestAnimationFrame(tick);
    if (typeof this.canvasHost.nativeCanvas.requestAnimationFrame === "function") {
      return this.canvasHost.nativeCanvas.requestAnimationFrame(tick);
    }
    return setTimeout(() => tick(this.performance.now()), 16);
  }

  _cancelAnimationFrame(id) {
    if (typeof this._global.cancelAnimationFrame === "function") return this._global.cancelAnimationFrame(id);
    if (typeof cancelAnimationFrame === "function") return cancelAnimationFrame(id);
    if (typeof this.canvasHost.nativeCanvas.cancelAnimationFrame === "function") {
      return this.canvasHost.nativeCanvas.cancelAnimationFrame(id);
    }
    return clearTimeout(id);
  }

  _createWindow() {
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
      indexedDB: null,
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

  _bindLifecycle() {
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

    if (this._runtime.capabilities.lifecycle) {
      this._api.onHide(() => {
        this.document.hidden = true;
        this.document.visibilityState = "hidden";
        this.events.emit("blur", baseEvent("blur"));
        this.events.emit("visibilitychange", baseEvent("visibilitychange"));
        this.audio.suspendAll();
      });
      this._api.onShow(() => {
        this.document.hidden = false;
        this.document.visibilityState = "visible";
        if (!this._audioInterrupted) this.audio.resumeAll();
        this.events.emit("focus", baseEvent("focus"));
        this.events.emit("visibilitychange", baseEvent("visibilitychange"));
      });
    }

    if (typeof this._api.onAudioInterruptionBegin === "function") {
      this._api.onAudioInterruptionBegin(() => {
        this._audioInterrupted = true;
        this.audio.suspendAll();
      });
    }
    if (typeof this._api.onAudioInterruptionEnd === "function") {
      this._api.onAudioInterruptionEnd(() => {
        this._audioInterrupted = false;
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
      keyboard: this.keyboard,
      getViewport: () => this.canvasHost.getViewport(),
      setIndexedDB: (indexedDB) => { this.window.indexedDB = indexedDB; },
      dispatch: (type, event) => this.events.emit(type, event),
      hasListeners: (type) => this.events.has(type),
    };
  }
}

const environment = new BrowserEnvironment(PlatformRuntime);
const adapter = environment.toAdapter();

defineSafeProperty(PlatformRuntime.global, "__defoldMiniGameAdapter", adapter);

createLogger("adapter").log(
  `ready: ${adapter.platform}, viewport ${adapter.getViewport().width}x${adapter.getViewport().height},`
  + ` pixel ratio ${adapter.pixelRatio} (host ${adapter.hostPixelRatio}),`
  + ` canvas ${adapter.nativeCanvas.width}x${adapter.nativeCanvas.height}`
  + `${adapter.usesProxyCanvas ? " via Proxy" : ""}, engine audio ${adapter.engineAudio ? "on" : "off"}`,
);

export { BrowserEnvironment, adapter };
export default adapter;
