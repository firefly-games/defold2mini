// DevTools reports milliseconds for a WeChat API documented in microseconds.
// Compare deltas over several wall ticks to distinguish the two scales.
const CALIBRATION_MS = 8;
const STALLED_MS = 1000;
const MAX_STALL_SAMPLE_MS = 100;
const MAX_WALL_GAP_MS = 10000;

function elapsedWallMs(previous, current) {
  const delta = current - previous;
  return delta >= 0 && delta <= MAX_WALL_GAP_MS ? delta : 0;
}

function readTicks(read) {
  try {
    const ticks = read();
    if (Number.isFinite(ticks) && ticks >= 0 && ticks <= Number.MAX_SAFE_INTEGER) return ticks;
  } catch (_) { /* An optional platform timer can disappear during a session. */ }
  return null;
}

function wallNow() {
  // An unavailable wall sample must not look like the start of the Unix epoch.
  const value = readTicks(Date.now);
  return value === null ? NaN : value;
}

function readTimer(read, previous = 0, ticksPerMs = 0) {
  const ticks = readTicks(read);
  // Confirm a fault or a long pause before switching sources or advancing the engine.
  if (ticks === null || (ticksPerMs && ticks - previous > MAX_WALL_GAP_MS * ticksPerMs)) {
    return readTicks(read);
  }
  return ticks;
}

function openTimer(sources) {
  while (sources.length) {
    const { get, ticksPerMs } = sources.shift();
    try {
      const source = get();
      if (!source) continue;
      const read = source.now.bind(source);
      const previous = readTimer(read);
      if (previous !== null) {
        return {
          read, previous, ticksPerMs, beforeReset: null, tiedAt: null, stalledMs: 0,
          base: previous, wall: wallNow(), candidate: 0,
        };
      }
    } catch (_) { /* Missing or inaccessible timer. */ }
  }
  return null;
}

// A wall adjustment or a pause between two reads can imitate the other unit.
// Commit only after two non-overlapping windows agree.
function calibrate(timer, ticks, wall) {
  const ms = wall - timer.wall;
  if (ms >= 0 && ms < CALIBRATION_MS && ticks >= timer.base) return;
  let unit = 0;
  if (ms >= CALIBRATION_MS && ms <= MAX_WALL_GAP_MS) {
    const ratio = (ticks - timer.base) / ms;
    if (ratio >= 0.5 && ratio <= 2) unit = 1;
    if (ratio >= 500 && ratio <= 2000) unit = 1000;
  }
  if (unit && unit === timer.candidate) timer.ticksPerMs = unit;
  timer.candidate = unit;
  timer.wall = wall;
  timer.base = ticks;
}

function timerStep(timer, ticks) {
  // Repeated stale samples (often zero) may be followed by the old timeline.
  // Only forward movement below the old value confirms a new origin.
  const previous = timer.previous;
  timer.previous = ticks;
  if (ticks > previous) {
    const restored = timer.beforeReset !== null && ticks >= timer.beforeReset;
    const step = ticks - (restored ? timer.beforeReset : previous);
    timer.beforeReset = null;
    timer.tiedAt = null;
    timer.stalledMs = 0;
    return step;
  }
  if (ticks < previous && timer.beforeReset === null) timer.beforeReset = previous;
  // A long pause or a wall correction on a single tie is not proof of a stalled timer.
  const wall = wallNow();
  if (timer.tiedAt !== null) timer.stalledMs += Math.min(elapsedWallMs(timer.tiedAt, wall), MAX_STALL_SAMPLE_MS);
  timer.tiedAt = wall;
  return timer.stalledMs >= STALLED_MS ? null : 0;
}

/**
 * Bind a session-relative millisecond clock. A replacement timer starts at the last
 * elapsed value. With no working timer, ignore backwards and implausible wall steps.
 * @param {object} api Bound mini-game API.
 * @param {object} game GameGlobal, which may be distinct from the entry scope.
 * @param {object} scope Entry scope supplied by the platform template.
 * @returns {object} Local performance API shared by the engine and diagnostics.
 */
export function createPerformanceShim(api, game, scope) {
  const navigationStart = wallNow();
  const sources = [{ get: () => game.performance, ticksPerMs: 1 }];
  if (scope !== game) sources.push({ get: () => scope.performance, ticksPerMs: 1 });
  if (api.getPerformance) sources.push({ get: api.getPerformance, ticksPerMs: 0 });
  let timer = openTimer(sources);
  let elapsed = 0;
  let wall = timer ? timer.wall : navigationStart;

  function now() {
    if (timer) {
      const ticks = readTimer(timer.read, timer.previous, timer.ticksPerMs);
      const step = ticks === null ? null : timerStep(timer, ticks);
      if (step === null) {
        timer = openTimer(sources);
        wall = timer ? timer.wall : wallNow();
        return elapsed;
      }
      if (timer.ticksPerMs) {
        elapsed += step / timer.ticksPerMs;
        return elapsed;
      }
    }
    const current = wallNow();
    if (timer) calibrate(timer, timer.previous, current);
    elapsed += elapsedWallMs(wall, current);
    wall = current;
    return elapsed;
  }

  return {
    now, timing: { navigationStart: Number.isFinite(navigationStart) ? navigationStart : 0 },
    mark() {}, measure() {}, clearMarks() {}, clearMeasures() {},
    getEntriesByName: () => [], getEntriesByType: () => [],
  };
}
