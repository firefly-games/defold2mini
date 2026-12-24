/**
 * XMLHttpRequest and WebSocket adapters backed by the host network APIs.
 */

import { BinaryCodec, DomListeners } from "../primitives";

class MiniGameXMLHttpRequest {
  constructor(api) {
    this._api = api;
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
    // abort() may synchronously invoke the old request's fail callback.
    this._seq += 1;
    if (this._task && !this._done) {
      try { if (typeof this._task.abort === "function") this._task.abort(); } catch (_) { /* ignore */ }
    }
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
    try {
      const task = this._api.request(options);
      if (seq === this._seq && !this._done) this._task = task || null;
    } catch (error) {
      if (seq !== this._seq) return;
      this._finish(0, String((error && error.message) || error), null, "error");
    }
  }

  abort() {
    if (this._done) return;
    this._done = true;
    try { if (this._task && typeof this._task.abort === "function") this._task.abort(); } catch (_) { /* ignore */ }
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

class MiniGameWebSocket {
  constructor(api, url, protocols) {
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
    this._task.onOpen(() => {
      if (this.readyState !== MiniGameWebSocket.CONNECTING) return;
      this.readyState = MiniGameWebSocket.OPEN;
      this._fire("open");
    });
    this._task.onMessage((res) => {
      if (this.readyState === MiniGameWebSocket.OPEN) this._fire("message", { data: res.data });
    });
    this._task.onError((error) => {
      if (this.readyState === MiniGameWebSocket.CLOSED) return;
      this._fire("error", { message: (error && error.errMsg) || "socket error" });
    });
    this._task.onClose((res) => {
      if (this.readyState === MiniGameWebSocket.CLOSED) return;
      this.readyState = MiniGameWebSocket.CLOSED;
      this._fire("close", { code: (res && res.code) || 1000, reason: (res && res.reason) || "", wasClean: true });
    });
  }

  send(data) {
    if (this.readyState !== 1) throw new Error("WebSocket is not open");
    this._task.send({ data: typeof data === "string" ? data : BinaryCodec.toArrayBuffer(data) });
  }

  close(code, reason) {
    if (this.readyState >= MiniGameWebSocket.CLOSING) return;
    const previous = this.readyState;
    this.readyState = MiniGameWebSocket.CLOSING;
    try {
      this._task.close({ code: code || 1000, reason: reason || "" });
    } catch (error) {
      if (this.readyState === MiniGameWebSocket.CLOSING) this.readyState = previous;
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

// Defold constructs these without a host argument. Bind only the receiver here.
export function createNetworkConstructors(api) {
  class XMLHttpRequest extends MiniGameXMLHttpRequest {
    constructor() { super(api); }
  }
  class WebSocket extends MiniGameWebSocket {
    constructor(url, protocols) { super(api, url, protocols); }
  }
  return { XMLHttpRequest, WebSocket };
}
