/**
 * Web Audio host adapter and lifecycle manager.
 *
 * Defold mixes audio in WebAssembly and plays each mixed block through a new
 * AudioBuffer and AudioBufferSourceNode. WeChat and Douyin provide a real Web
 * Audio context for that. On TikTok Native this pattern crashed the client in
 * device tests, so the engine mixer stays off there unless opted in.
 */

export class AudioHost {
  constructor({ api, platform, capabilities, config, logger }) {
    this._api = api;
    this._logger = logger;
    this._contexts = [];

    const setting = String(config.engineAudio || "auto");
    const hasWebAudio = capabilities.webAudio === true;
    this.enabled = setting === "off"
      ? false
      : setting === "on"
        ? hasWebAudio
        : (hasWebAudio && platform !== "tiktok");

    this.AudioContext = this.enabled ? this._createConstructor() : undefined;
  }

  suspendAll() {
    this._forEach("suspend");
  }

  resumeAll() {
    this._forEach("resume");
  }

  _createNativeContext() {
    try {
      if (typeof this._api.createWebAudioContext === "function") return this._api.createWebAudioContext();
      if (typeof this._api.getAudioContext === "function") return this._api.getAudioContext();
    } catch (error) {
      this._logger.warn("the host Web Audio context could not be created:", error && error.message);
    }
    return null;
  }

  _forEach(method) {
    for (const context of this._contexts.slice()) {
      try {
        const result = context[method]();
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch (_) { /* a failing host context must not break the lifecycle */ }
    }
  }

  _createConstructor() {
    const host = this;
    return class MiniGameAudioContext {
      constructor() {
        const native = host._createNativeContext();
        if (!native) throw new Error("Web Audio is not available on this host");
        this._native = native;
        this._onstatechange = null;
        this._notifiedState = native.state;
        this.destination = native.destination;
        this.listener = native.listener;
        try {
          native.onstatechange = () => this._notify();
        } catch (_) { /* some hosts expose a read-only handler slot */ }
        host._contexts.push(this);
      }

      get sampleRate() { return this._native.sampleRate || 44100; }
      get currentTime() { return this._native.currentTime || 0; }
      get state() { return this._native.state || "running"; }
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

      _call(method) {
        let result;
        try { result = this._native[method](); } catch (error) { return Promise.reject(error); }
        const done = (result && typeof result.then === "function") ? result : Promise.resolve(result);
        return done.then((value) => { this._notify(); return value; });
      }

      resume() { return this._call("resume"); }
      suspend() { return this._call("suspend"); }

      close() {
        const index = host._contexts.indexOf(this);
        if (index !== -1) host._contexts.splice(index, 1);
        return typeof this._native.close === "function" ? this._call("close") : Promise.resolve();
      }
    };
  }
}
