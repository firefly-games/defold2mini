/**
 * XMLHttpRequest and WebSocket adapters backed by the host network APIs.
 */

import { BinaryCodec, DomListeners } from "../primitives";

class MiniGameXMLHttpRequest {
  constructor(api, network) {
    this._api = api;
    this._network = network;
    this.readyState = 0;
    this.status = 0;
    this.statusText = "";
    this.response = null;
    this.responseText = "";
    this.responseType = "";
    this.responseURL = "";
    this.timeout = 0;
    this.withCredentials = false;
    this._method = "GET";
    this._url = "";
    this._headers = {};
    this._responseHeaders = {};
    this._events = new DomListeners("xhr");
    this._task = null;
    this._done = false;
    this._seq = 0;
  }

  open(method, url) {
    this._cancelRequest();
    this._method = String(method || "GET").toUpperCase();
    this._url = String(url);
    this.responseURL = this._url;
    this.status = 0;
    this.statusText = "";
    this.response = null;
    this.responseText = "";
    this._headers = {};
    this._responseHeaders = {};
    this._task = null;
    this._done = false;
    this.readyState = 1;
    this._fire("readystatechange");
  }

  setRequestHeader(key, value) {
    const name = String(key).trim();
    const lower = name.toLowerCase();
    for (const existing of Object.keys(this._headers)) {
      if (existing.toLowerCase() === lower) {
        delete this._headers[existing];
        break;
      }
    }
    this._headers[name] = String(value).trim();
  }

  getResponseHeader(key) {
    const value = this._responseHeaders[String(key).toLowerCase()];
    return value === undefined ? null : value;
  }

  getAllResponseHeaders() {
    return Object.keys(this._responseHeaders)
      .map((key) => `${key}: ${this._responseHeaders[key]}`)
      .join("\r\n");
  }

  overrideMimeType() {}

  send(body) {
    if (this._network.disposed) throw new Error("Network disposed");
    if (this.readyState !== MiniGameXMLHttpRequest.OPENED || this._done || this._network.requests.has(this)) {
      throw new Error("InvalidStateError: call open before each send");
    }
    if (typeof this._api.request !== "function") {
      this._finish(0, "request is not supported by this host", null, "error");
      return;
    }
    const seq = this._seq;
    const binary = this.responseType === "arraybuffer";
    const options = {
      url: this._url,
      method: this._method,
      header: this._headers,
      responseType: binary ? "arraybuffer" : "text",
      success: (res) => {
        if (seq !== this._seq || this._done) return;
        this._responseHeaders = {};
        const headers = res.header || res.headers || {};
        for (const key of Object.keys(headers)) this._responseHeaders[key.toLowerCase()] = headers[key];
        let data = res.data;
        if (!binary && typeof data !== "string") {
          try { data = JSON.stringify(data); } catch (_) { data = String(data); }
        }
        this._finish(Number(res.statusCode) || 0, res.errMsg || "OK", data, "load");
      },
      fail: (error) => {
        if (seq !== this._seq || this._done) return;
        const message = (error && error.errMsg) || "request failed";
        this._finish(0, message, null, /time\s?out/i.test(message) ? "timeout" : "error");
      },
    };
    const data = BinaryCodec.toArrayBuffer(body);
    if (data !== undefined) options.data = data;
    if (this.timeout > 0) options.timeout = this.timeout;
    this._network.requests.add(this);
    try {
      const task = this._api.request(options);
      if (seq === this._seq && !this._done) this._task = task || null;
      else if (seq !== this._seq && task && typeof task.abort === "function") task.abort();
    } catch (error) {
      if (seq !== this._seq) return;
      this._finish(0, String((error && error.message) || error), null, "error");
    }
  }

  _cancelRequest() {
    // Invalidate callbacks before abort(), which may call fail synchronously.
    this._seq += 1;
    this._done = true;
    this._network.requests.delete(this);
    const task = this._task;
    this._task = null;
    try { if (task && typeof task.abort === "function") task.abort(); } catch (_) { /* callbacks are already inert */ }
  }

  abort() {
    if (this._done) return;
    this._cancelRequest();
    const seq = this._seq;
    this.readyState = 0;
    this._fire("abort");
    if (seq === this._seq) this._fire("loadend");
  }

  _finish(status, statusText, data, eventName) {
    if (this._done) return;
    this._done = true;
    const seq = this._seq;
    this._task = null;
    this._network.requests.delete(this);
    this.status = status;
    this.statusText = statusText;
    if (eventName === "load") {
      this.response = data;
      if (this.responseType !== "arraybuffer") this.responseText = data == null ? "" : data;
      const loaded = data && data.byteLength !== undefined ? data.byteLength : String(data || "").length;
      this._fire("progress", { loaded, total: loaded, lengthComputable: true });
    }
    if (seq !== this._seq) return;
    this.readyState = 4;
    this._fire("readystatechange");
    if (seq === this._seq) this._fire(eventName);
    if (seq === this._seq) this._fire("loadend");
  }

  addEventListener(type, listener) { this._events.on(type, listener); }
  removeEventListener(type, listener) { this._events.off(type, listener); }

  _fire(type, detail) {
    const event = Object.assign({ type, target: this, currentTarget: this }, detail || {});
    this._events.emit(type, event, this);
  }
}
MiniGameXMLHttpRequest.UNSENT = 0;
MiniGameXMLHttpRequest.OPENED = 1;
MiniGameXMLHttpRequest.HEADERS_RECEIVED = 2;
MiniGameXMLHttpRequest.LOADING = 3;
MiniGameXMLHttpRequest.DONE = 4;

function closeSilently(task) {
  try {
    const result = task.close({ code: 1000 });
    if (result && typeof result.then === "function") result.then(undefined, () => {});
  } catch (_) { /* best effort after teardown */ }
}

class MiniGameWebSocket {
  constructor(api, network, url, protocols) {
    if (network.disposed) throw new Error("Network disposed");
    this._network = network;
    this.url = String(url);
    this.readyState = 0;
    this.binaryType = "arraybuffer";
    this.bufferedAmount = 0;
    this.extensions = "";
    this.protocol = "";
    this._events = new DomListeners("ws");
    if (typeof api.connectSocket !== "function") {
      throw new Error("connectSocket is not supported by this host");
    }
    const list = protocols ? (Array.isArray(protocols) ? protocols : [protocols]) : [];
    this._task = api.connectSocket({ url: this.url, protocols: list });
    if (!this._task) {
      throw new Error("connectSocket did not return a socket task");
    }
    this._listeners = [];
    this._hadError = false;
    this._opened = false;
    network.sockets.add(this);
    try {
      this._attach();
    } catch (error) {
      this._dispose();
      throw error;
    }
  }

  _listen(event, handler) {
    // A host can install the callback and then throw during registration.
    this._listeners.push([event, handler]);
    this._task["on" + event](handler);
  }

  _attach() {
    this._listen("Open", () => {
      this._opened = true;
      if (this.readyState !== MiniGameWebSocket.CONNECTING) return;
      this.readyState = MiniGameWebSocket.OPEN;
      this._fire("open");
    });
    this._listen("Message", (res) => {
      if (this.readyState === MiniGameWebSocket.OPEN) this._fire("message", { data: res.data });
    });
    this._listen("Error", (error) => {
      if (this.readyState === MiniGameWebSocket.CLOSED) return;
      this._hadError = true;
      this._fire("error", { message: (error && error.errMsg) || "socket error" });
    });
    this._listen("Close", (res) => {
      if (this.readyState === MiniGameWebSocket.CLOSED) return;
      this._detach();
      const code = res && Number.isInteger(res.code) && res.code >= 1000 && res.code < 5000 ? res.code : 1006;
      const clean = res && typeof res.wasClean === "boolean" ? res.wasClean : code === 1000;
      const wasClean = clean && !this._hadError && code !== 1005 && code !== 1006 && code !== 1015;
      this._fire("close", { code, reason: (res && res.reason) || "", wasClean });
    });
  }

  _detach() {
    this.readyState = MiniGameWebSocket.CLOSED;
    this._network.sockets.delete(this);
    const task = this._task;
    this._task = null;
    for (const [event, handler] of this._listeners) {
      try {
        const off = task["off" + event];
        if (typeof off === "function") off.call(task, handler);
      } catch (_) { /* queued handlers already see CLOSED */ }
    }
    this._listeners.length = 0;
    return task;
  }

  _dispose() {
    if (this.readyState === MiniGameWebSocket.CLOSED) return;
    this._disposedWhileClosing = this.readyState === MiniGameWebSocket.CLOSING;
    const task = this._detach();
    if (!this._disposedWhileClosing) closeSilently(task);
  }

  send(data) {
    if (this.readyState !== 1) throw new Error("WebSocket is not open");
    this._task.send({ data: typeof data === "string" ? data : BinaryCodec.toArrayBuffer(data) });
  }

  close(code, reason) {
    if (this.readyState >= MiniGameWebSocket.CLOSING) return;
    const previous = this.readyState;
    const task = this._task;
    this.readyState = MiniGameWebSocket.CLOSING;
    let settled = false;
    const success = () => { settled = true; };
    const restore = () => {
      this.readyState = this._opened ? MiniGameWebSocket.OPEN : previous;
      if (this.readyState !== previous) this._fire("open");
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      if (this.readyState === MiniGameWebSocket.CLOSING) {
        restore();
        this._fire("error", { message: "HOST_ERROR" });
      } else if (this._disposedWhileClosing) {
        closeSilently(task);
      }
    };
    try {
      const result = task.close({ code: code || 1000, reason: reason || "", success, fail });
      if (result && typeof result.then === "function") result.then(success, fail);
    } catch (error) {
      if (settled) return;
      settled = true;
      if (this.readyState === MiniGameWebSocket.CLOSING) restore();
      throw error;
    }
  }

  addEventListener(type, listener) { this._events.on(type, listener); }
  removeEventListener(type, listener) { this._events.off(type, listener); }

  _fire(type, detail) {
    const event = Object.assign({ type, target: this, currentTarget: this }, detail || {});
    this._events.emit(type, event, this);
  }
}
MiniGameWebSocket.CONNECTING = 0;
MiniGameWebSocket.OPEN = 1;
MiniGameWebSocket.CLOSING = 2;
MiniGameWebSocket.CLOSED = 3;

/**
 * Bind Defold's browser constructors to this environment's host APIs.
 * @param {object} api Preflight bindings for request and connectSocket.
 * @returns {{XMLHttpRequest: Function, WebSocket: Function, dispose: function(): void}} Browser constructors and their shared network teardown.
 */
export function createNetworkConstructors(api) {
  const network = { disposed: false, requests: new Set(), sockets: new Set() };
  class XMLHttpRequest extends MiniGameXMLHttpRequest {
    constructor() { super(api, network); }
  }
  class WebSocket extends MiniGameWebSocket {
    constructor(url, protocols) { super(api, network, url, protocols); }
  }
  function dispose() {
    if (network.disposed) return;
    network.disposed = true;
    for (const request of network.requests) request._cancelRequest();
    for (const socket of network.sockets) socket._dispose();
  }
  return { XMLHttpRequest, WebSocket, dispose };
}
