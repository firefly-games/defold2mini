import test from "node:test";
import assert from "node:assert/strict";
import probe from "./wechat-session/probe.cjs";

test("S1 separates callback, rejection, exception, local timeout and late results", async () => {
  const call = checkSession => probe.invoke({ checkSession }, "checkSession", 10);
  const fail = await call(({fail, success}) => {
    fail({ errMsg: "checkSession:fail network error", errCode: -1, errno: 123 });
    success({});
    return Promise.reject(new Error("late"));
  });
  assert.equal(fail.stage + fail.tag, "FNET");
  assert.match(fail.detail, /errCode=-1 errno=123.*network error/);
  const reject = await call(() => Promise.reject({ errMsg: "request timeout" }));
  assert.equal(reject.stage + reject.tag, "RTMO");
  const thrown = await call(() => { throw new Error("invalid session"); });
  assert.equal(thrown.stage + thrown.tag, "XEXP");
  const timer = await call(() => {});
  assert.equal(timer.stage, "TIME");
  assert.equal(timer.tag, undefined);
});

test("S1 distinguishes the iOS session timeout from network failures and unspecified timeouts", () => {
  const msg = "checkSession:fail session time out, need relogin";
  const observed = probe.describe({errCode: -13001, errMsg: msg});
  assert.equal(observed.tag, "EXP");
  assert.equal(observed.detail, "errCode=-13001  " + msg);
  assert.equal(probe.describe("checkSession:fail session timeout").tag, "EXP");
  assert.equal(probe.describe("checkSession:fail 会话超时，请重新登录").tag, "EXP");
  assert.equal(probe.describe("checkSession:fail network timeout").tag, "NET");
  assert.equal(probe.describe("checkSession:fail time out").tag, "TMO");
  assert.equal(probe.describe({errCode: -13001}).tag, "?");
});

test("S1 excludes login credentials and strips common sensitive values from diagnostic text", async () => {
  const secret = "privatevalue";
  const result = await probe.invoke({ login({success}) {
    success({ code: secret, get errMsg() { throw Error("must not read success payload"); } });
  } }, "login");
  assert.equal(result.stage, "OK");
  assert.ok(!JSON.stringify(result).includes(secret));
  const message = probe.describe({code: secret, errMsg: "network timeout https://test.invalid/abc?a=b 192.168.0.7 openid=privatevalue, code=privatevalue"});
  assert.doesNotMatch(message.detail, /privatevalue|test.invalid|192\.168/);
});

test("S1 runs solo, concurrent pair and delayed control, login only on separate action", async () => {
  const order = [];
  let active = 0, max = 0, state;
  const wx = {
    getNetworkType({success}) { success({networkType:"wifi", hasSystemProxy:false, weakNet:true}); },
    checkSession({success}) {
      order.push("check");
      max = Math.max(max, ++active);
      queueMicrotask(() => { active--; success({}); });
    },
    login({success}) { order.push("login"); success({code:"never-save"}); }
  };
  const p = probe.createProbe(wx, s => {state = s;}, async delay => {order.push(delay);});
  await Promise.all([p.run(),p.run(),p.login()]);
  assert.deepEqual(order, ["check",1200,"check","check",500,"check"]);
  assert.equal(max,2);
  assert.deepEqual(state.net,{type:"WIFI",proxy:"否",weak:"是"});
  assert.equal(state.rows.length,4);
  await p.login();
  await p.login();
  assert.deepEqual(order.slice(6),["login",500,"check"]);
  assert.equal(state.rows.length,6);
  assert.ok(!JSON.stringify(state).includes("never-save"));
  await p.run();
  assert.equal(state.loginAttempted,true);
  assert.equal(state.rows.length,4);
});

test("S1 blocks login in interrupted samples and skips post-check on login failure", async () => {
  let state, count=0;
  const wx = {
    getNetworkType({success}) { success({networkType:"4g"}); },
    checkSession({fail}) { fail({errMsg:"网络错误"}); },
    login({fail}) { count++; fail({errMsg:"no session"}); }
  };
  const p = probe.createProbe(wx, s => { state = s; }, async () => {});
  await p.run();
  p.change();
  await p.login();
  await p.run();
  p.hide();
  await p.login();
  assert.equal(count,0);
  await p.run();
  await p.login();
  assert.equal(count,1);
  assert.equal(state.rows[4].tag,"NONE");
  assert.equal(state.rows.length,5);
  assert.equal(state.rows[0].tag,"NET");
});
