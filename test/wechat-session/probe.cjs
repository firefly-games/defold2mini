// Local diagnostic only. Never retain a wx.login response or pass it to the UI.
function describe(error) {
  const fields = [];
  for (const key of ["errCode", "errno", "err_code", "statusCode", "code"]) {
    const value = error && error[key];
    if ((typeof value === "number" || typeof value === "string") && /^-?\d{1,9}$/.test(String(value))) {
      fields.push(key + "=" + value);
    }
  }
  const raw = typeof error === "string" ? error : error && (error.errMsg || error.message);
  const msg = typeof raw === "string" ? raw : "";
  // WeChat can say "session time out, need relogin" even on a healthy connection.
  const tag = /expired|session (?:is )?invalid|invalid session|\bsession\s+time\s*out\b|need\s+re-?login|过期|失效|(?:会话|登录态)超时|重新登录/i.test(msg) ? "EXP"
    : /no session|not login|not logged|未登录/i.test(msg) ? "NONE"
    : /network|网络/i.test(msg) ? "NET"
    : /time\s*out|超时/i.test(msg) ? "TMO"
    : /busy|frequent|频繁/i.test(msg) ? "BUSY" : "?";
  const text = msg.replace(/https?:\/\/\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\S+@\S+/gi, "[…]")
    .replace(/\b(?:openid|unionid|session[_-]?key|token|code|appid|ticket|authorization|cookie|secret|userid|uin|phone|sid|url)\b["'\s:=]+[^,;\n]*/gi, "[…]")
    .replace(/\bwx[a-f0-9]{16}\b|[A-Za-z0-9_+/-]{20,}|\d{10,}/gi, "[…]")
    .replace(/\s+/g, " ").trim().slice(0, 200);
  return { tag, detail: [fields.join(" "), text || "无错误文本"].filter(Boolean).join("  ") };
}

function network(data) {
  const type = String(data && data.networkType || "unknown");
  const flag = v => v === true ? "是" : v === false ? "否" : "?";
  return {
    type: /^(wifi|[2-5]g|none|unknown)$/i.test(type) ? type.toUpperCase() : "?",
    proxy: flag(data && data.hasSystemProxy), weak: flag(data && data.weakNet)
  };
}

function invoke(wx, method, limit = 10000) {
  return new Promise(resolve => {
    const began = Date.now();
    let done = false;
    function finish(stage, value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const result = { stage, ms: Date.now() - began };
      if (stage === "OK") {
        if (method === "getNetworkType") result.net = network(value);
      } else if (stage !== "TIME") {
        try { Object.assign(result, describe(value)); }
        catch (_) { result.detail = "无法读取错误"; }
      } else result.detail = "本地等待超时，未收到微信结果";
      resolve(result);
    }
    const timer = setTimeout(() => finish("TIME"), limit);
    const success = () => finish("OK");
    const accept = method === "getNetworkType" ? value => finish("OK", value) : success;
    try {
      const task = wx[method]({ success: accept, fail: e => finish("F", e) });
      if (task && typeof task.then === "function") task.then(accept, e => finish("R", e));
    } catch (e) { finish("X", e); }
  });
}

function createProbe(wx, render, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  let state;
  let loginAttempted = false;
  function report() { render(state); }
  async function step(index, method = "checkSession") {
    state.rows[index] = { stage: "…" };
    report();
    state.rows[index] = await invoke(wx, method);
    report();
  }
  async function sample() {
    const result = await invoke(wx, "getNetworkType", 3000);
    const net = result.net || { type: result.stage === "OK" ? "?" : result.stage, weak: "?", proxy: "?" };
    if (state.net && state.net.type !== net.type) state.changed = true;
    state.net = net;
    report();
  }
  async function run() {
    if (state && state.busy) return;
    state = { busy: true, rows: [], run: String(Date.now()).slice(-6), loginAttempted };
    await Promise.all([step(0), sample()]);
    await wait(1200);
    await Promise.all([step(1), step(2)]);
    await wait(500);
    await step(3);
    await sample();
    state.busy = false;
    report();
  }
  async function login() {
    if (!state || state.busy || state.rows[4] || state.changed || state.hidden) return;
    state.busy = true;
    loginAttempted = true;
    await step(4, "login");
    if (state.rows[4].stage === "OK") {
      await wait(500);
      await step(5);
    }
    await sample();
    state.busy = false;
    report();
  }
  function interrupt(key) {
    if (!state) return;
    state[key] = true;
    report();
  }
  return { run, login, hide: () => interrupt("hidden"), change: () => interrupt("changed") };
}

module.exports = { createProbe, invoke, describe };
