// Development-only aggregates. Never retain operation arguments, native errors or payloads.
const stages = new Set([
  "runtime_ready", "storage_ready", "archive_preloaded", "wasm_start", "wasm_ready",
  "main_start", "main_return", "first_frame_callback", "first_playable", "engine_running", "startup_failed",
]);

/**
 * Create bounded session diagnostics. Times are wall-clock milliseconds, not engine dt.
 * @param {function(): number} [now] Clock sampled immediately and on each timing update.
 * @returns {object} Session counters and immutable snapshots. Unknown startup stages are ignored.
 */
export function createDiagnostics(now = Date.now) {
  const started = now();
  const startup = {};
  const frames = { count: 0, lastGapMs: 0, maxGapMs: 0, maxPolls: 0 };
  const objects = { current: 0, peak: 0, releasing: 0, failed: 0 };
  let previousFrame;
  let framePolls = 0;
  return {
    now,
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
    snapshot(transport, lifecycle) {
      return Object.freeze({
        startupMs: Object.freeze({ ...startup }),
        frames: Object.freeze({ ...frames }),
        sdkObjects: Object.freeze({ ...objects }),
        lifecycle: lifecycle ? Object.freeze({ version: lifecycle.version, visible: lifecycle.visible }) : null,
        transport: transport ? transport.snapshot() : null,
      });
    },
  };
}
