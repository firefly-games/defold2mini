/**
 * Web Audio host adapter and lifecycle manager.
 *
 * Defold mixes audio in WebAssembly and plays each mixed block through a new
 * AudioBuffer and AudioBufferSourceNode. WeChat and Douyin provide a real Web
 * Audio context for that. On TikTok Native this pattern crashed the client in
 * device tests, so the engine mixer stays off there unless opted in.
 */

function createNativeContext(api, logger) {
  try {
    if (typeof api.createWebAudioContext === "function") return api.createWebAudioContext();
    if (typeof api.getAudioContext === "function") return api.getAudioContext();
  } catch (_) {
    logger.warn("the host Web Audio context could not be created: HOST_ERROR");
  }
  return null;
}

class MiniGameAudioContext {
  constructor(native, release, isPaused) {
    if (!native) throw new Error("Web Audio is not available on this host");
    this._native = native;
    this._release = release;
    this._isPaused = isPaused;
    this._onstatechange = null;
    this._notifiedState = native.state;
    this.destination = native.destination;
    this.listener = native.listener;
    this._listener = () => this._notify();
    try {
      native.onstatechange = this._listener;
    } catch (_) { /* some hosts expose a read-only handler slot */ }
  }

  get sampleRate() { return this._native.sampleRate || 44100; }
  get currentTime() { return this._native.currentTime || 0; }
  get state() { return this._closed ? "closed" : this._native.state || "running"; }
  get onstatechange() { return this._onstatechange; }
  set onstatechange(handler) { this._onstatechange = handler; }

  _notify() {
    const current = this.state;
    if (current === this._notifiedState) return;
    this._notifiedState = current;
    if (typeof this._onstatechange === "function") {
      try { this._onstatechange({ type: "statechange", target: this }); } catch (error) { console.error(error); }
    }
  }

  createBuffer(channels, length, sampleRate) {
    const buffer = this._native.createBuffer(channels, length, sampleRate);
    if (buffer && typeof buffer.copyToChannel !== "function" && typeof buffer.getChannelData === "function") {
      buffer.copyToChannel = function (source, channel, offset) {
        buffer.getChannelData(channel).set(source, offset || 0);
      };
    }
    return buffer;
  }

  createBufferSource() { return this._native.createBufferSource(); }
  createGain() { return this._native.createGain(); }

  async _call(method) {
    if (this._closed) throw new Error("Audio context closed");
    // The engine retries resume while suspended, even during an interruption.
    if (method === "resume" && this._isPaused()) return;
    const transition = { method, pending: true, overlapped: false };
    this._transition = transition;
    let value;
    try {
      value = await this._native[method]();
    } finally {
      transition.pending = false;
    }
    if (this._closed) return value;
    // A host can change state before resolving its promise. Check for an
    // out-of-order change only after the latest request has settled.
    const latest = this._transition;
    if (method !== latest.method) latest.overlapped = true;
    if (latest.pending) return value;
    const opposite = latest.method === "resume" ? "suspended" : "running";
    if (latest.overlapped && this._native.state === opposite) return this._call(latest.method);
    this._notify();
    return value;
  }

  resume() { return this._call("resume"); }
  suspend() { return this._call("suspend"); }

  close() {
    if (this._closing) return this._closing;
    this._release(this);
    try {
      if (this._native.onstatechange === this._listener) this._native.onstatechange = null;
    } catch (_) { /* read-only handler slot */ }
    this._closed = true;
    try {
      this._closing = Promise.resolve(this._native.close && this._native.close());
    } catch (error) {
      this._closing = Promise.reject(error);
    }
    this._notify();
    this._onstatechange = null;
    return this._closing;
  }
}

/**
 * Bind the engine's AudioContext constructor and track contexts for suspend, resume and close.
 * @param {object} options Host bindings, audio capability, platform policy and logger.
 * @returns {object} Constructor and lifecycle controls for one browser environment.
 */
export function createAudioHost({ api, platform, capabilities, config, logger }) {
  const contexts = new Set();
  let paused = false;
  let disposed = false;
  const isPaused = () => paused;
  const setting = config.engineAudio;
  const enabled = capabilities.webAudio === true && setting !== "off" &&
    (platform !== "tiktok" || setting === "on");

  function applyToAll(method) {
    for (const context of Array.from(contexts)) {
      context[method]().catch(() => { /* one host failure must not interrupt other contexts */ });
    }
  }

  const release = (context) => contexts.delete(context);
  class AudioContext extends MiniGameAudioContext {
    constructor() {
      if (disposed) throw new Error("Audio host disposed");
      super(createNativeContext(api, logger), release, isPaused);
      contexts.add(this);
      if (paused && this.state === "running") this.suspend().catch(() => {});
    }
  }

  return {
    enabled,
    AudioContext: enabled ? AudioContext : undefined,
    suspendAll() {
      paused = true;
      applyToAll("suspend");
    },
    resumeAll() {
      paused = false;
      applyToAll("resume");
    },
    closeAll: () => applyToAll("close"),
    dispose() {
      disposed = true;
      applyToAll("close");
    },
  };
}
