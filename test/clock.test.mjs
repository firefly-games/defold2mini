import assert from "node:assert/strict";
import test from "node:test";
import { runtimeRealm } from "./helpers/runtime_realm.mjs";
import { makeWorkspace } from "./helpers/workspace.mjs";

test("the engine, RAF and focus events share a session clock even with a separate GameGlobal", (t) => {
  const host = runtimeRealm(t, "tiktok");
  let wall = 1700000000000;
  host.global.Date.now = () => wall;
  const source = { time: 500, now() { return this.time; } };
  Object.defineProperty(host.gameGlobal, "performance", { get() { throw new Error("blocked"); } });
  host.global.performance = source;
  const adapter = host.environment();
  const { now } = adapter.performance;
  const start = now();
  assert.equal(adapter.window.performance, adapter.performance);
  let frame, focus;
  adapter.requestAnimationFrame((time) => { frame = time; });
  adapter.window.addEventListener("focus", (event) => { focus = event.timeStamp; });
  wall -= 3600000;
  source.time += 27;
  host.frame();
  assert.equal(frame - start, 27);
  wall += 7200000;
  source.time += 16;
  host.show();
  assert.equal(focus - start, 43);
  assert.equal(now(), focus);
});

for (const platform of ["wechat", "douyin", "tiktok"]) {
  for (const units of [1, 1000]) {
    test(`${platform} normalizes a host-only clock with ${units} ticks per ms and ignores later wall changes`, (t) => {
      const host = runtimeRealm(t, platform);
      let wall = 1700000000000;
      host.global.Date.now = () => wall;
      const source = { time: 930000000, now() { return this.time; } };
      host.api.getPerformance = function () {
        assert.equal(this, host.api);
        return source;
      };
      const { now } = host.environment().performance;
      const start = now();
      for (let i = 0; i < 12; i++) {
        wall += 2;
        source.time += 2 * units;
        assert.equal(now() - start, (i + 1) * 2);
      }
      wall -= 3600000;
      source.time += 16 * units;
      assert.equal(now() - start, 40);
      wall += 7200000;
      source.time += 15.5 * units;
      assert.equal(now() - start, 55.5);
    });
  }
}

for (const units of [1, 1000]) {
  test(`one misleading calibration window cannot lock the wrong unit (${units} ticks/ms)`, (t) => {
    const host = runtimeRealm(t, "wechat");
    let wall = 1700000000000, ticks = 0;
    host.global.Date.now = () => wall;
    host.api.getPerformance = () => ({ now: () => ticks });
    const { now } = host.environment().performance;
    // A clock correction or a stalled process between reads can produce the other ratio once.
    wall += units === 1 ? 8 : 8000;
    ticks += 8000;
    const provisional = now();
    for (let i = 0; i < 6; i++) {
      wall += 1;
      ticks += units;
      now();
    }
    assert.equal(now() - provisional, 6);
    for (let i = 0; i < 3; i++) {
      wall += 16;
      ticks += 16 * units;
      now();
    }
    const before = now();
    wall -= 3600000;
    ticks += 16 * units;
    assert.equal(now() - before, 16);
  });
}

test("repeated stale performance samples do not add the entire time origin on recovery", (t) => {
  const host = runtimeRealm(t, "wechat");
  let time = 900000;
  host.global.performance = { now: () => time };
  const { now } = host.environment().performance;
  const start = now();
  time = 0;
  assert.equal(now(), start);
  assert.equal(now(), start);
  time = 900016;
  assert.equal(now() - start, 16);
});

test("an unchanging web timer yields to a working host timer without treating a short tie as failure", (t) => {
  const host = runtimeRealm(t, "wechat");
  let wall = 1000, ticks = 0, opens = 0;
  host.global.Date.now = () => wall;
  host.global.performance = { now: () => 0 };
  host.api.getPerformance = () => { opens++; return { now: () => ticks }; };
  const { now } = host.environment().performance;
  now();
  wall += 4;
  now();
  assert.equal(opens, 0);
  for (let i = 0; i < 100; i++) {
    wall += 16;
    ticks += 16000;
    now();
  }
  const before = now();
  wall -= 3600000;
  ticks += 16000;
  assert.equal(now() - before, 16);
  assert.equal(opens, 1);
});

test("a single wall step while a coarse timer repeats cannot disqualify it", (t) => {
  const host = runtimeRealm(t, "wechat");
  let wall = 1000, time = 42;
  host.global.Date.now = () => wall;
  host.global.performance = { now: () => time };
  const { now } = host.environment().performance;
  now();
  wall += 2000;
  now();
  time += 16;
  wall -= 3600000;
  assert.equal(now(), 16);
});

test("a clock reset or failed read cannot reverse or poison elapsed time", (t) => {
  const host = runtimeRealm(t, "wechat");
  let wall = 800;
  host.global.Date.now = () => wall;
  const source = { time: 2000, now() { return this.time; } };
  host.global.performance = source;
  host.api.getPerformance = () => { throw new Error("unsupported"); };
  const { now } = host.environment().performance;
  const start = now();
  source.time += 40;
  assert.equal(now() - start, 40);
  source.time = 0;
  assert.equal(now() - start, 40);
  source.time = 18;
  assert.equal(now() - start, 58);
  source.time = NaN;
  assert.equal(now() - start, 58);
  wall += 12;
  assert.equal(now() - start, 70);
});

test("unit calibration restarts after a wall rollback and survives a long pause", (t) => {
  const host = runtimeRealm(t, "wechat");
  let wall = 1700000000000, ticks = 0;
  host.global.Date.now = () => wall;
  host.api.getPerformance = () => ({ now: () => ticks });
  const { now } = host.environment().performance;
  wall -= 3600000;
  ticks += 3000;
  assert.equal(now(), 0);
  for (let i = 0; i < 2; i++) {
    wall += 10;
    ticks += 10000;
    now();
  }
  assert.equal(now(), 20);
  ticks += 86400000000;
  assert.equal(now(), 86400020);
  ticks = 100;
  assert.equal(now(), 86400020);
  ticks += 10500;
  assert.equal(now(), 86400030.5);
});

test("a replacement host timer is bound once, with its own unit and origin", (t) => {
  const host = runtimeRealm(t, "wechat");
  let wall = 140000, web = 30, ticks = 69000000, calls = 0;
  host.global.Date.now = () => wall;
  host.global.performance = { now: () => web };
  host.api.getPerformance = () => {
    calls++;
    return { now: () => ticks };
  };
  const { now } = host.environment().performance;
  web += 17;
  assert.equal(now(), 17);
  assert.equal(calls, 0);
  web = Infinity;
  assert.equal(now(), 17);
  wall += 12;
  ticks += 12000;
  assert.equal(now(), 29);
  wall += 8;
  ticks += 8000;
  assert.equal(now(), 37);
  wall -= 3600000;
  ticks += 12000;
  assert.equal(now(), 49);
  assert.equal(calls, 1);
});

test("a transient timer fault or forward spike cannot poison the rest of a session", (t) => {
  const host = runtimeRealm(t, "wechat");
  let ticks = 1000, wall = 1700000000000, fault;
  host.global.Date.now = () => wall;
  host.global.performance = { now() {
    const sample = fault;
    fault = undefined;
    if (sample === "throw") throw new Error("one failed read");
    return sample === undefined ? ticks : sample;
  } };
  const { now } = host.environment().performance;
  const initial = now();
  for (const glitch of [1700000000000, NaN, "throw"]) {
    const before = now();
    fault = glitch;
    wall -= 3600000;
    ticks += 16;
    assert.equal(now() - before, 16);
    ticks += 12;
    assert.equal(now() - before, 28);
  }
  ticks += 20000;
  assert.equal(now() - initial, 20084, "a confirmed long gap is real");
});

test("a single invalid initial sample does not discard the only monotonic source", (t) => {
  const host = runtimeRealm(t, "wechat");
  let wall = 1700000000000, ticks = 200, reads = 0;
  host.global.Date.now = () => wall;
  host.global.performance = { now() { return ++reads === 1 ? NaN : ticks; } };
  const { now } = host.environment().performance;
  const start = now();
  ticks += 16;
  wall -= 3600000;
  assert.equal(now() - start, 16);
});

test("invalid wall readings cannot break a healthy timer or leak into the last resort", (t) => {
  const host = runtimeRealm(t, "wechat");
  let ticks = 12, wall = null;
  host.global.Date.now = () => {
    if (wall === null) throw new Error("clock unavailable");
    return wall;
  };
  host.global.performance = { now: () => ticks };
  const { now } = host.environment().performance;
  assert.equal(now(), 0);
  ticks += 16;
  assert.equal(now(), 16);
  ticks = NaN;
  assert.equal(now(), 16);
  wall = NaN;
  assert.equal(now(), 16);
  wall = 500;
  assert.equal(now(), 16);
  wall += 12;
  assert.equal(now(), 28);
});

test("a throwing timer falls back without transferring its absolute origin", (t) => {
  const host = runtimeRealm(t, "wechat");
  let wall = 10000, working = true;
  host.global.Date.now = () => wall;
  host.global.performance = { now() { if (!working) throw new Error("gone"); return 100000; } };
  host.api.getPerformance = () => ({ now: () => Infinity });
  const { now } = host.environment().performance;
  const start = now();
  working = false;
  assert.equal(now(), start);
  wall += 16;
  assert.equal(now(), start + 16);
});

test("the last-resort wall clock rebases after jumps in either direction without waiting an hour", (t) => {
  const host = runtimeRealm(t, "wechat");
  let wall = 1700000000000;
  host.global.Date.now = () => wall;
  const { now } = host.environment().performance;
  const start = now();
  for (const jump of [-3600000, 7200000]) {
    const before = now();
    wall += jump;
    assert.equal(now(), before);
    wall += 16;
    assert.equal(now(), before + 16);
  }
  assert.equal(now() - start, 32);
});

test("exported diagnostics measure frame gaps on the engine clock", async (t) => {
  const ws = makeWorkspace(t);
  ws.export("wechat", { diagnostics: true });
  const host = ws.host("wechat");
  let wall = 1700000000000, elapsed = 0;
  host.global.Date.now = () => wall;
  host.global.performance = { now: () => elapsed };
  const session = await host.require("game.js").default;
  host.frame();
  elapsed += 21;
  wall += 3600000;
  host.frame();
  assert.equal(session.diagnostics.frames.lastGapMs, 21);
});
