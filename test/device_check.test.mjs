import assert from "node:assert/strict";
import test from "node:test";
import { createDeviceCheck } from "./notify/device.js";

function prepare() {
  let now = 1000000;
  let version = 1;
  const device = createDeviceCheck({ platform: "android", SDKVersion: "3.18.1" }, () => now);
  const q = { polls: 1, emptyPolls: 0, deferredPolls: 0, requests: 0, subscriptions: 0, queueItems: 0, rejected: 0, dropped: 0, failedResults: 0 };
  const screen = failures => device.screen(1, q, 0, 60000, failures);
  function visit(ms, extraReads = 0, deferred = 0) {
    device.visibility({ visible: false, version: ++version }, q);
    now += ms;
    q.polls += extraReads;
    q.deferredPolls += deferred;
    device.visibility({ visible: true, version: ++version }, q);
    now += 25;
    return () => device.mark("visibility " + version + " true");
  }
  device.mark("sample 1 gone=4 replay=0 beforeKiB=456 luaKiB=365");
  return { device, screen, visit };
}

test("device check requires two matching Lua resumes after sufficiently long hides", () => {
  const { device, screen, visit } = prepare();
  device.mark("session one_go success");
  device.mark("session one_gui success");
  visit(250)();
  assert.equal(screen().title, "HOME  5s");
  const first = visit(5000);
  assert.equal(screen().title, "HOME  5s");
  first();
  assert.equal(screen().title, "HOME  15s");
  visit(9000)();
  assert.equal(device.resumed(), false);
  const second = visit(15000);
  assert.equal(device.resumed(), false);
  second();
  assert.equal(device.resumed(), true);
  assert.equal(screen().title, "RUN  60s");
  assert.equal(screen().lines[2], "15.0s / 25ms");
  device.complete();
  assert.equal(screen().title, "PASS");
});

test("device check flags hidden polling even when JS kept the queue intact", () => {
  const { screen, visit } = prepare();
  visit(5000, 0, 1)();
  assert.equal(screen().title, "FAIL");
  assert.equal(screen().hint, "Poll attempted while hidden");
});

test("device check flags hidden reads and separates WeChat session errors", () => {
  const failed = prepare();
  failed.visit(5000, 1)();
  assert.equal(failed.screen().title, "FAIL");
  const { device, screen, visit } = prepare();
  device.mark("session one_go HOST_ERROR");
  device.mark("session one_gui success");
  visit(5000)();
  visit(15000)();
  device.complete();
  assert.equal(device.sessionErrors(), 1);
  assert.equal(screen({ fail: 1, reject: 0 }).hint, "fail 1");
  assert.equal(screen().title, "REVIEW");
});
