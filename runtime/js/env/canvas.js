/**
 * Canvas host, viewport sizing, Proxy fallback, and WebGL constructor stand-ins.
 */

import { positiveNumber } from "../primitives";

/**
 * An element's inline style. Besides plain properties it has the methods of
 * CSSStyleDeclaration that engine code calls: Emscripten's Browser module
 * removes and sets the canvas's width and height through them every time the
 * engine sizes its window, which is on the first frame at the latest.
 * @param {object} [initial] Properties to copy.
 * @returns {object} Mutable style local to one element.
 */
function createStyle(initial) {
  const style = Object.assign({}, initial);
  const toCamel = (name) => String(name).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  Object.defineProperties(style, {
    setProperty: {
      value(name, value) {
        style[toCamel(name)] = value === null || value === undefined ? "" : String(value);
      },
    },
    removeProperty: {
      value(name) {
        const previous = style[toCamel(name)];
        delete style[toCamel(name)];
        return previous === undefined ? "" : String(previous);
      },
    },
    getPropertyValue: {
      value(name) {
        const value = style[toCamel(name)];
        return value === undefined ? "" : String(value);
      },
    },
  });
  return style;
}

/**
 * @param {object} options Host API, globals, metrics, configuration and event sinks for the primary canvas.
 */
class CanvasHost {
  constructor({ api, globalObject, systemInfo, config, events, logger }) {
    this._events = events;
    this._logger = logger;
    this._keyboard = null;
    this._contentEditable = false;
    this._overrides = new Map();
    this._contextCache = new Map();
    this._directInstallFailed = false;

    this.hostPixelRatio = positiveNumber(systemInfo.pixelRatio ?? systemInfo.devicePixelRatio, 1);
    const maxDpr = positiveNumber(config.maxPixelRatio, 2);
    const minDpr = positiveNumber(config.minPixelRatio, 0);
    this.pixelRatio = typeof config.pixelRatio === "number"
      ? positiveNumber(config.pixelRatio, 1)
      : (config.highDpi ? Math.min(Math.max(this.hostPixelRatio, minDpr), maxDpr) : 1);

    this.nativeCanvas = globalObject.canvas || api.createCanvas();
    this.viewportWidth = positiveNumber(
      systemInfo.windowWidth || systemInfo.screenWidth,
      positiveNumber(this.nativeCanvas.width, 1),
    );
    this.viewportHeight = positiveNumber(
      systemInfo.windowHeight || systemInfo.screenHeight,
      positiveNumber(this.nativeCanvas.height, 1),
    );

    this._nativeGetContext = typeof this.nativeCanvas.getContext === "function"
      ? this.nativeCanvas.getContext.bind(this.nativeCanvas)
      : () => null;

    this._fakeParent = {
      style: createStyle(),
      children: [],
      appendChild(child) { return child; },
      removeChild(child) { return child; },
      insertBefore(node) { return node; },
    };
    this._canvasStyle = createStyle({
      width: `${this.viewportWidth}px`,
      height: `${this.viewportHeight}px`,
      background: "",
    });

    this._installOverrides();
    this.canvas = this._directInstallFailed ? this._createProxyCanvas() : this.nativeCanvas;
    this.usesProxyCanvas = this.canvas !== this.nativeCanvas;
    this._fakeParent.children.push(this.canvas);
    this.applySize();
  }

  setKeyboard(keyboard) {
    this._keyboard = keyboard;
  }

  clearContentEditable() {
    this._contentEditable = false;
  }

  setViewportSize(width, height) {
    this.viewportWidth = positiveNumber(width, this.viewportWidth);
    this.viewportHeight = positiveNumber(height, this.viewportHeight);
    this.applySize();
  }

  applySize() {
    const width = Math.max(1, Math.floor(this.viewportWidth * this.pixelRatio));
    const height = Math.max(1, Math.floor(this.viewportHeight * this.pixelRatio));
    if (this.nativeCanvas.width !== width) this.nativeCanvas.width = width;
    if (this.nativeCanvas.height !== height) this.nativeCanvas.height = height;
    this._canvasStyle.width = `${this.viewportWidth}px`;
    this._canvasStyle.height = `${this.viewportHeight}px`;
  }

  _getContext(type, attributes) {
    if (this._contextCache.has(type)) return this._contextCache.get(type);
    let context = null;
    try {
      context = this._nativeGetContext(type, attributes);
    } catch (_) {
      this._logger.warn(`getContext('${type}') failed: HOST_ERROR`);
    }
    if (context) this._contextCache.set(type, context);
    return context || null;
  }

  _boundingRect() {
    return {
      x: 0, y: 0, left: 0, top: 0,
      right: this.viewportWidth, bottom: this.viewportHeight,
      width: this.viewportWidth, height: this.viewportHeight,
    };
  }

  _overrideValue(key, value) {
    this._overrides.set(key, { value });
    try {
      Object.defineProperty(this.nativeCanvas, key, { value, configurable: true, writable: true });
    } catch (_) {
      try { this.nativeCanvas[key] = value; } catch (_2) { /* checked below */ }
    }
    let installed = false;
    try { installed = this.nativeCanvas[key] === value; } catch (_) { installed = false; }
    if (!installed) this._directInstallFailed = true;
  }

  _overrideAccessor(key, get, set) {
    this._overrides.set(key, { get, set });
    try {
      Object.defineProperty(this.nativeCanvas, key, { get, set, configurable: true });
    } catch (_) {
      this._directInstallFailed = true;
    }
  }

  _installOverrides() {
    this._overrideValue("getContext", (type, attributes) => this._getContext(type, attributes));
    this._overrideValue("addEventListener", (type, listener) => this._events.on(type, listener));
    this._overrideValue("removeEventListener", (type, listener) => this._events.off(type, listener));
    this._overrideValue("dispatchEvent", (event) => {
      this._events.emit(event && event.type, event);
      return true;
    });
    this._overrideValue("getBoundingClientRect", () => this._boundingRect());
    this._overrideValue("id", "canvas");
    this._overrideValue("tagName", "CANVAS");
    this._overrideValue("style", this._canvasStyle);
    this._overrideValue("parentElement", this._fakeParent);
    this._overrideValue("parentNode", this._fakeParent);
    this._overrideValue("tabIndex", -1);
    this._overrideValue("focus", () => {});
    this._overrideValue("blur", () => {});
    this._overrideValue("setCapture", () => {});
    this._overrideValue("releaseCapture", () => {});
    this._overrideValue("insertAdjacentHTML", () => {});
    this._overrideValue("requestPointerLock", () => {});
    this._overrideValue("exitPointerLock", () => {});
    this._overrideValue("requestFullscreen", () => Promise.resolve());
    this._overrideValue("exitFullscreen", () => Promise.resolve());
    this._overrideAccessor("clientWidth", () => this.viewportWidth);
    this._overrideAccessor("clientHeight", () => this.viewportHeight);
    this._overrideAccessor("offsetWidth", () => this.viewportWidth);
    this._overrideAccessor("offsetHeight", () => this.viewportHeight);
    // Defold's glfwShowKeyboard() toggles contentEditable on the canvas. Mini games
    // have no editable DOM, so that write is what opens the host keyboard.
    this._overrideAccessor("contentEditable", () => this._contentEditable, (value) => {
      this._contentEditable = value === true || value === "true";
      if (this._keyboard) this._keyboard.setVisible(this._contentEditable);
    });
  }

  _createProxyCanvas() {
    this._logger.warn("the host canvas rejected property overrides; using a Proxy canvas");
    const nativeCanvas = this.nativeCanvas;
    const overrides = this._overrides;
    // The Proxy wraps an empty object, not the canvas: a Proxy must report the
    // real value of every non-configurable property of its target, which is
    // exactly what a canvas that rejects overrides has.
    return new Proxy({}, {
      get(_target, key) {
        const override = overrides.get(key);
        if (override) return override.get ? override.get() : override.value;
        const value = nativeCanvas[key];
        return typeof value === "function" ? value.bind(nativeCanvas) : value;
      },
      set(_target, key, value) {
        const override = overrides.get(key);
        if (override) {
          if (override.set) override.set(value);
          else if (!override.get) override.value = value;
          return true;
        }
        try { nativeCanvas[key] = value; } catch (_) { overrides.set(key, { value }); }
        // A host that silently ignores the write still has to read it back.
        if (nativeCanvas[key] !== value) overrides.set(key, { value });
        return true;
      },
      has(_target, key) {
        return overrides.has(key) || key in nativeCanvas;
      },
    });
  }
}

/**
 * @param {object} globalObject Host bindings to reuse when available.
 * @returns {object} Constructor bindings for engine type checks.
 */
function createWebGLConstructors(globalObject) {
  function isWebGL2(context) {
    if (!context) return false;
    const HostWebGL2 = globalObject.WebGL2RenderingContext || globalThis.WebGL2RenderingContext;
    if (typeof HostWebGL2 === "function") {
      try { if (context instanceof HostWebGL2) return true; } catch (_) { /* fall through */ }
    }
    return typeof context.createVertexArray === "function" && typeof context.texStorage2D === "function";
  }

  function isWebGL(context) {
    if (!context || typeof context !== "object") return false;
    const HostWebGL = globalObject.WebGLRenderingContext || globalThis.WebGLRenderingContext;
    if (typeof HostWebGL === "function") {
      try { if (context instanceof HostWebGL) return true; } catch (_) { /* fall through */ }
    }
    return typeof context.getParameter === "function";
  }

  function contextType(name, predicate) {
    const type = function () { throw new TypeError(`${name} is not constructible`); };
    Object.defineProperty(type, Symbol.hasInstance, { value: predicate });
    Object.defineProperty(type, "name", { value: name });
    return type;
  }

  return {
    WebGLRenderingContext: contextType("WebGLRenderingContext", (value) => isWebGL(value) && !isWebGL2(value)),
    WebGL2RenderingContext: contextType("WebGL2RenderingContext", (value) => isWebGL2(value)),
  };
}

export {
  CanvasHost,
  createStyle,
  createWebGLConstructors,
};
