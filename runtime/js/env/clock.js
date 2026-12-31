// DevTools reports milliseconds for a WeChat API documented in microseconds.
// Compare deltas over several wall ticks to distinguish the two scales.
const CALIBRATION_MS = 8;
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

function openTimer(sources) {
  while (sources.length) {
    const { get, ticksPerMs } = sources.shift();
    try {
      const source = get();
      if (!source) continue;
      const read = source.now.bind(source);
      const previous = readTicks(read);
      if (previous !== null) return { read, previous, ticksPerMs, base: previous, wall: Date.now() };
    } catch (_) { /* Missing or inaccessible timer. */ }
  }
  return null;
}

// Only the initial unit check uses wall time. Discard a window interrupted by a clock adjustment.
function calibrate(timer, ticks, wall) {
  const ms = wall - timer.wall;
  if (ms >= 0 && ms < CALIBRATION_MS && ticks >= timer.base) return;
  if (ms >= CALIBRATION_MS && ms <= MAX_WALL_GAP_MS) {
    const ratio = (ticks - timer.base) / ms;
    if (ratio >= 0.5 && ratio <= 2) timer.ticksPerMs = 1;
    if (ratio >= 500 && ratio <= 2000) timer.ticksPerMs = 1000;
  }
  timer.wall = wall;
  timer.base = ticks;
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
  const navigationStart = Date.now();
  const sources = [{ get: () => game.performance, ticksPerMs: 1 }];
  if (scope !== game) sources.push({ get: () => scope.performance, ticksPerMs: 1 });
  if (api.getPerformance) sources.push({ get: api.getPerformance, ticksPerMs: 0 });
  let timer = openTimer(sources);
  let elapsed = 0;
  let wall = timer ? timer.wall : navigationStart;

  function now() {
    if (timer) {
      const ticks = readTicks(timer.read);
      if (ticks === null) {
        timer = openTimer(sources);
        wall = timer ? timer.wall : Date.now();
        return elapsed;
      }
      const delta = ticks - timer.previous;
      timer.previous = ticks;
      if (timer.ticksPerMs) {
        if (delta > 0) elapsed += delta / timer.ticksPerMs;
        return elapsed;
      }
    }
    const current = Date.now();
    if (timer) calibrate(timer, timer.previous, current);
    elapsed += elapsedWallMs(wall, current);
    wall = current;
    return elapsed;
  }

  return {
    now, timing: { navigationStart },
    mark() {}, measure() {}, clearMarks() {}, clearMeasures() {},
    getEntriesByName: () => [], getEntriesByType: () => [],
  };
}
