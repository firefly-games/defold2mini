import { invoke, matches, nonempty, INVALID } from "./arguments";
import { createRank } from "./wechat_rank";

function updates(methods, manager) {
  if (!manager || typeof manager.applyUpdate !== "function") return;
  let active = true;
  let state = "checking";
  manager.onCheckForUpdate((value) => {
    if (active && state === "checking") state = value.hasUpdate ? "downloading" : "current";
  });
  manager.onUpdateFailed(() => { if (active) state = "failed"; });
  manager.onUpdateReady(() => { if (active) state = "ready"; });
  methods.set("updates.state", { op: "query", call: () => ({ state }), dispose: () => { active = false; } });
  methods.set("updates.apply", { op: "command",
    check: (args) => Object.keys(args).length ? INVALID : state !== "ready" && "NOT_READY",
    call: () => manager.applyUpdate(),
  });
}

function recording(methods, api, recorder, blocked) {
  if (!recorder || !["on", "off", "start", "stop", "abort"].every((name) => typeof recorder[name] === "function")) return;
  let state = "idle";
  let waiting;
  function abort() {
    try { Promise.resolve(recorder.abort()).catch(() => {}); } catch (_) { /* already inactive */ }
  }
  function transition(next) {
    state = next;
    if (!waiting) return;
    const callback = waiting;
    waiting = null;
    if (next === "failed" || next === "idle") callback.fail();
    else callback.success();
  }
  const listeners = {
    start: () => { if (state === "starting") transition("recording"); },
    stop: () => { if (state === "stopping" || state === "recording") transition("ready"); },
    error: () => transition("failed"),
    abort: () => transition("idle"),
  };
  function dispose() {
    for (const name of Object.keys(listeners)) {
      try { recorder.off(name, listeners[name]); } catch (_) { /* already detached */ }
    }
    if (["starting", "recording", "stopping"].includes(state)) abort();
  }
  try {
    for (const name of Object.keys(listeners)) recorder.on(name, listeners[name]);
  } catch (_) { dispose(); return; }
  methods.set("record.state", { op: "query", call: () => ({ state }), dispose });
  for (const action of ["start", "stop"]) {
    const start = action === "start";
    methods.set("record." + action, { op: "request",
      check: (args) => Object.keys(args).length ? INVALID : start && blocked() ? "BUSY" :
        !(start ? ["idle", "ready", "failed"] : ["recording"]).includes(state) && "NOT_READY",
      call(_, send) {
        const pending = start ? "starting" : "stopping";
        state = pending;
        const cancel = invoke((callbacks) => {
          waiting = callbacks;
          return start ? recorder.start({ fps: 24, duration: 60, hookBgm: false }) : recorder.stop();
        }, {},
          (data, code) => {
            waiting = null;
            if (state === pending) {
              state = code ? "failed" : start ? "recording" : "ready";
              if (code) abort();
            }
            if (code || state !== (start ? "recording" : "ready")) send(null, code || "HOST_ERROR");
            else send({ state });
          });
        return () => {
          cancel();
          if (state === pending) {
            waiting = null;
            state = "failed";
            abort();
          }
        };
      },
    });
  }
  methods.set("record.share", { op: "request",
    check: (args) => !matches(args, { title: nonempty }, { query: nonempty }) ? INVALID : state !== "ready" && "NOT_READY",
    call: (args, send) => invoke(api.operateGameRecorderVideo, args, send),
  });
}

function profileButton(methods, api) {
  let current;
  methods.set("profile.button", { op: "request",
    check: (args) => !matches(args, { left: Number.isFinite, top: Number.isFinite }) ? INVALID : current && "BUSY",
    call({ left, top }, send) {
      const button = api.createUserInfoButton({ type: "text", text: "读取微信昵称", withCredentials: false,
        style: { left, top, width: 180, height: 44, lineHeight: 44, fontSize: 16, textAlign: "center",
          backgroundColor: "#197965", color: "#ffffff", borderRadius: 8 } });
      current = button;
      let tap;
      const stop = invoke((callbacks) => {
        tap = (result) => {
          const name = result && result.userInfo && result.userInfo.nickName;
          callbacks.success({ accepted: nonempty(name), nickname: nonempty(name) ? name.slice(0, 64) : "" });
        };
        button.onTap(tap);
        button.show();
      }, {}, send, (result) => result);
      return () => {
        current = null;
        stop();
        try { button.offTap(tap); } finally { button.destroy(); }
      };
    },
  });
}

function cloudServices(methods, cloud, features) {
  if (!cloud || !cloud.init || !cloud.callFunction) return;
  let initialized = false;
  let buffer = "";
  let generation = 0;
  const chunk = 3000;
  const limit = 98304;
  const version = (n) => Number.isSafeInteger(n) && n >= 0;
  const valid = (s) => typeof s === "string" && s.length <= limit && /^[\w.-]+$/.test(s);
  function remote(name, fields, project) {
    methods.set(name, { op: "request",
      check: (args) => !matches(args, fields) && INVALID,
      call(args, send) {
        if (!initialized) {
          cloud.init({ env: features.cloud_env, traceUser: false });
          initialized = true;
        }
        const data = { ...args, action: name };
        if (name === "cloud.save") {
          if (args.generation !== generation || !valid(buffer)) return send(null, INVALID);
          data.code = buffer;
          delete data.generation;
        }
        const serial = generation;
        return invoke((options) => cloud.callFunction(options), { name: features.cloud_function, data },
          send, ({ result }) => {
            if (!result || result.ok !== true) throw new Error("Cloud rejected request");
            if (name !== "payment.verify" && !version(result.version)) throw new Error("Invalid version");
            return project(result, serial);
          });
      },
    });
  }
  // A single, versioned staging area. No save text or payment data is logged.
  methods.set("cloud.begin", { op: "query", call() {
    buffer = "";
    return { generation: ++generation };
  } });
  methods.set("cloud.append", { op: "command",
    check: (a) => (!matches(a, { generation: version, offset: version, text: nonempty }) ||
      a.generation !== generation || a.offset !== buffer.length || a.text.length > chunk ||
      !valid(a.text) || buffer.length + a.text.length > limit) && INVALID,
    call: (a) => { buffer += a.text; },
  });
  methods.set("cloud.chunk", { op: "query",
    check: (a) => (!matches(a, { generation: version, offset: version }) ||
      a.generation !== generation || a.offset >= buffer.length) && INVALID,
    call: (a) => ({ text: buffer.slice(a.offset, a.offset + chunk) }),
  });
  remote("cloud.read", {}, (r, serial) => {
    if (serial !== generation || (r.version ? !valid(r.code) : r.code !== "")) throw new Error("Invalid save");
    buffer = r.code;
    return { generation: ++generation, version: r.version, size: buffer.length };
  });
  remote("cloud.save", { generation: version, version }, (r) => ({ version: r.version, conflict: r.conflict === true }));
  remote("payment.verify", { orderId: (s) => nonempty(s) && /^[\w-]{1,64}$/.test(s) },
    (r) => ({ fulfilled: r.fulfilled === true }));
}

/**
 * @param {Map} methods Session service registry.
 * @param {object} runtime Bound host.
 * @param {object} features Opt-in settings.
 * @param {object} adapter Display hooks.
 * @returns {void} Adds only configured services.
 */
export function registerGameServices(methods, { api }, features, adapter) {
  if (!features) return;
  let rank;
  const ranking = () => !!rank && rank.visible();
  const recordingActive = () => methods.has("record.state") &&
    ["starting", "recording", "stopping"].includes(methods.get("record.state").call().state);
  methods.set("wechat.features", { op: "query", call: () => features });
  if (features.profile_button && api.createUserInfoButton) profileButton(methods, api);
  // Optional host services must never block startup of the game.
  if (features.updates && api.getUpdateManager) {
    try { updates(methods, api.getUpdateManager()); } catch (_) { /* unavailable */ }
  }
  if (features.recorder && api.getGameRecorder && api.operateGameRecorderVideo) {
    try { recording(methods, api, api.getGameRecorder(), ranking); } catch (_) { /* unavailable */ }
  }
  if (features.cloud_env && api.cloud) {
    try { cloudServices(methods, api.cloud(), features); } catch (_) { /* unavailable */ }
  }
  if (!adapter || !adapter.afterRender) return;
  const canvas = adapter.nativeCanvas;
  let snapshot;
  let capturing = false;
  if (features.ranking && api.getOpenDataContext) {
    rank = createRank(methods, api, adapter, () => capturing || recordingActive(), features);
  }
  if (features.screenshot && canvas && canvas.toTempFilePath) {
    methods.set("share.capture", { op: "request",
      check: (args) => Object.keys(args).length ? INVALID : (capturing || ranking()) && "BUSY",
      call(_, send) {
        // Keep the slot until encoding finishes, the request times out or the owner detaches.
        capturing = true;
        const capture = (options) => {
          snapshot = () => {
            snapshot = null;
            try {
              const width = Math.floor(Math.min(canvas.width, canvas.height * 1.25));
              const height = Math.floor(width * 0.8);
              canvas.toTempFilePath({ ...options, x: Math.floor((canvas.width - width) / 2),
                y: Math.floor((canvas.height - height) / 2), width, height, destWidth: 600, destHeight: 480,
                fileType: "jpg", quality: 0.9 });
            } catch (_) { options.fail(); }
          };
        };
        const cancel = invoke(capture, {}, send, (r) => {
          if (!nonempty(r.tempFilePath)) throw new Error("Missing image");
          return { imageUrl: r.tempFilePath };
        });
        return () => { snapshot = null; capturing = false; cancel(); };
      },
    });
  }
  if (rank || methods.has("share.capture")) {
    adapter.afterRender(() => {
      if (snapshot) snapshot();
      if (rank && rank.visible()) rank.draw();
    });
    methods.get("wechat.features").dispose = () => { adapter.afterRender(null); if (rank) rank.dispose(); };
  }
}
