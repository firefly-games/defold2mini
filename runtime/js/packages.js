import { BinaryCodec } from "./primitives";

/**
 * @param {object} runtime Host that owns startup UI and archive reads.
 * @param {object} config Boot paths and deadline in milliseconds.
 * @param {Function} trace Records startup phases and returns their start time.
 */
export class StartupPackage {
  constructor(runtime, config, trace) {
    this.runtime = runtime;
    this.config = config;
    this.trace = trace;
    this.timeout = config.startTimeoutMs;
    this._lastLoadingUpdate = 0;
  }

  showLoading(fraction) {
    if (!this.runtime.capabilities.loading || this.config.loadingText === "") return;
    const now = this.trace.now();
    if (this._loadingVisible && now - this._lastLoadingUpdate < 250) return;
    this._lastLoadingUpdate = now;
    const percent = Math.max(0, Math.min(100, Math.round(fraction * 100)));
    const title = percent > 0 ? `${this.config.loadingText} ${percent}%` : this.config.loadingText;
    try {
      this.runtime.api.showLoading({ title, mask: true });
      this._loadingVisible = true;
    } catch (_) { /* the indicator is cosmetic */ }
  }

  hideLoading() {
    if (!this._loadingVisible) return;
    this._loadingVisible = false;
    try { this.runtime.api.hideLoading({}); } catch (_) { /* the indicator is cosmetic */ }
  }

  loadEngineSubpackage() {
    return new Promise((resolve, reject) => {
      const name = this.config.engineSubpackage;
      const started = this.trace("engine_subpackage_start", { name });
      let task;
      let lastProgress = 0;
      let finished = false;
      const onProgress = (progress) => {
        if (finished) return;
        const value = Number(progress && progress.progress);
        if (!Number.isFinite(value)) return;
        lastProgress = value;
        this.showLoading(value / 100);
      };
      const finish = (ok, code = "HOST_ERROR") => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try {
          if (task && typeof task.offProgressUpdate === "function") task.offProgressUpdate(onProgress);
        } catch (_) { /* progress is already inert */ }
        this.trace(ok ? "engine_subpackage_ready" : "engine_subpackage_failed", {
          name, lastProgress, durationMs: this.trace.now() - started,
          ...(!ok ? { error: code } : {}),
        });
        if (ok) resolve();
        else reject(new Error(`loadSubpackage('${name}') failed: ${code}`));
      };
      const timer = setTimeout(() => finish(false, "TIMEOUT"), this.timeout);
      try {
        task = this.runtime.api.loadSubpackage({
          name,
          success: () => finish(true),
          fail: () => finish(false),
        });
        if (task && typeof task.then === "function") {
          task.then(() => finish(true), () => finish(false));
        }
        try {
          if (!finished && task && typeof task.onProgressUpdate === "function") task.onProgressUpdate(onProgress);
        } catch (_) { /* optional */ }
      } catch (_) {
        finish(false);
      }
    });
  }

  // ── Archive ─────────────────────────────────────────────────────
  readArchive() {
    const fs = this.runtime.fs;
    const files = [];
    let slowest = null;
    const readPiece = (piece) => {
      const started = this.trace.now();
      const bytes = BinaryCodec.requireBytes(fs.readFileSync(piece.path));
      const durationMs = this.trace.now() - started;
      if (!slowest || durationMs > slowest.durationMs) slowest = { path: piece.path, bytes: bytes.length, durationMs };
      return bytes;
    };
    for (const entry of this.config.archive) {
      let data;
      if (entry.pieces.length === 1) {
        data = readPiece(entry.pieces[0]);
      } else {
        data = new Uint8Array(entry.size);
        let offset = 0;
        for (const piece of entry.pieces) {
          const bytes = readPiece(piece);
          if (bytes.length !== piece.size || piece.offset !== offset || offset + bytes.length > data.length) {
            throw new Error(
              `archive piece ${piece.path}: got ${bytes.length} bytes at ${piece.offset}, `
              + `expected ${piece.size} bytes at ${offset}`,
            );
          }
          data.set(bytes, offset);
          offset += bytes.length;
        }
        if (offset !== entry.size) throw new Error(`archive pieces do not fill ${entry.name}`);
      }
      if (data.length !== entry.size) {
        throw new Error(
          `archive file ${entry.name} is ${data.length} bytes in the package, but the export recorded ${entry.size}`,
        );
      }
      files.push({ name: entry.name, data });
    }
    if (slowest) this.trace("archive_slowest_piece", slowest);
    return files;
  }
}
