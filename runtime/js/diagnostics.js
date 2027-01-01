// Development-only aggregates. Never retain operation arguments, native errors or payloads.
const stages = new Set([
  "runtime_ready", "storage_ready", "archive_preloaded", "wasm_start", "wasm_ready",
  "main_start", "main_return", "first_frame_callback", "first_playable", "engine_running", "startup_failed",
]);

/**
 * Create bounded diagnostics on the same millisecond clock as the engine.
 * @param {function(): number} now Clock sampled immediately and on each timing update.
 * @returns {object} Session counters and immutable snapshots. Unknown startup stages are ignored.
 */
export function createDiagnostics(now) {
  const started = now();
  const startup = {};
  const frames = { count: 0, lastGapMs: 0, maxGapMs: 0, maxPolls: 0 };
  const objects = { current: 0, peak: 0, releasing: 0, failed: 0 };
  const sessionFailures = { fail: 0, reject: 0, exception: 0, projection: 0 };
  let engine;
  let previousFrame;
  let framePolls = 0;
  return {
    now,
    attachEngine(module) {
      engine = module;
    },
    stage(name) {
      if (stages.has(name) && startup[name] === undefined) startup[name] = Math.max(0, now() - started);
    },
    frame() {
      const time = now();
      if (previousFrame !== undefined) {
        frames.lastGapMs = Math.max(0, time - previousFrame);
        frames.maxGapMs = Math.max(frames.maxGapMs, frames.lastGapMs);
      }
      previousFrame = time;
      framePolls = 0;
      frames.count++;
    },
    poll() {
      framePolls++;
      frames.maxPolls = Math.max(frames.maxPolls, framePolls);
    },
    objects(count, releasing, failed) {
      objects.current = count;
      objects.peak = Math.max(objects.peak, count);
      objects.releasing = releasing;
      objects.failed = failed;
    },
    checkSessionFailed(stage) {
      sessionFailures[stage]++;
    },
    snapshot(transport, lifecycle, pump) {
      // Emscripten replaces the heap view on growth. Read the current buffer,
      // never retain a detached view or confuse capacity with live allocations.
      const heap = engine && engine.HEAPU8;
      const capacity = heap && heap.buffer && heap.buffer.byteLength;
      return Object.freeze({
        notifyBound: Boolean(pump && pump.isBound()),
        messageDelivery: pump ? (pump.isBound() ? "native" : "unbound") : "polling",
        checkSessionFailures: Object.freeze({ ...sessionFailures }),
        wasmMemoryBytes: Number.isSafeInteger(capacity) && capacity > 0 ? capacity : null,
        startupMs: Object.freeze({ ...startup }),
        frames: Object.freeze({ ...frames }),
        sdkObjects: Object.freeze({ ...objects }),
        lifecycle: lifecycle ? Object.freeze({ version: lifecycle.version, visible: lifecycle.visible }) : null,
        transport: transport ? transport.snapshot() : null,
      });
    },
  };
}
