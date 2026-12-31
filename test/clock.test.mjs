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
  wall += 20;
  ticks += 20000;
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
  ticks += 8000;
  assert.equal(now(), 37);
  assert.equal(calls, 1);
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
