import { limits } from "./transport";
import { matches, nonempty, text, flag, positive, record, scalar, INVALID } from "./arguments";

const styleFields = {
  left: Number.isFinite, top: Number.isFinite, width: Number.isFinite, height: Number.isFinite,
  fixed: flag, color: text, backgroundColor: text, borderRadius: Number.isFinite, fontSize: Number.isFinite,
};
const style = (value) => record(value) && matches(value, {}, styleFields);
const position = (value) => Number.isFinite(value) && value >= 0;
const audioOptions = {
  volume: (value) => position(value) && value <= 1, loop: flag, autoplay: flag, startTime: position,
};
const unit = { adUnitId: nonempty };

function listen(entry, event, send, named = false) {
  const object = entry.object;
  const on = named ? object.on : object["on" + event];
  const off = named ? object.off : object["off" + event];
  if (typeof on !== "function" || typeof off !== "function") throw new Error("Missing listener pair");
  let live = true;
  let removing = false;
  function handler(result) {
    if (!live) return;
    const data = {};
    if (named) {
      if (result && event === "destroy" && typeof result.isRecommended === "boolean") data.isRecommended = result.isRecommended;
      if (result && event === "error" && Number.isFinite(result.errCode)) data.errCode = result.errCode;
    } else {
      for (const key of ["width", "height", "errCode", "isEnded"]) {
        if (result && scalar(result[key])) data[key] = result[key];
      }
    }
    send(data);
  }
  function remove(released = false) {
    if (removing || (!live && !entry.listeners.has(remove))) return;
    removing = true;
    try {
      if (live) {
        live = false;
        if (released) send(null, "RELEASED");
      }
      if (named) off.call(object, event, handler);
      else off.call(object, handler);
      entry.listeners.delete(remove);
    } finally {
      removing = false;
    }
  }
  entry.listeners.add(remove);
  try {
    if (named) on.call(object, event, handler);
    else on.call(object, handler);
  } catch (error) {
    remove();
    throw error;
  }
  return remove;
}

function settleRequest(task, send) {
  if (!task || typeof task.then !== "function") {
    send({});
    return;
  }
  const timer = setTimeout(() => send(null, "TIMEOUT"), 30000);
  Promise.resolve(task).then(() => send({}), () => send(null, "HOST_ERROR"));
  return () => clearTimeout(timer);
}

function initializeAudio(object, options) {
  for (const key of Object.keys(audioOptions)) if (key in options) object[key] = options[key];
  object.src = options.src;
}

function audioMethods({ command, query, event }) {
  command("play", {}, hasMethod("play"), (audio) => audio.play());
  command("pause", {}, hasMethod("pause"), (audio) => audio.pause());
  command("stop", {}, hasMethod("stop"), (audio) => audio.stop());
  command("seek", { seconds: position }, hasMethod("seek"), (audio, args) => audio.seek(args.seconds));
  query("get_volume", (audio) => Number.isFinite(audio.volume), (audio) => audio.volume);
  command("set_volume", { volume: audioOptions.volume }, () => true, (audio, args) => { audio.volume = args.volume; });
  command("set_loop", { loop: flag }, () => true, (audio, args) => { audio.loop = args.loop; });
  event("on_play", "Play");
  event("on_pause", "Pause");
  event("on_ended", "Ended");
  event("on_error", "Error");
  event("on_canplay", "Canplay");
  event("on_stop", "Stop");
}

function layoutMethods({ command, query }) {
  const styled = (object) => Boolean(object.style);
  command("style", { style }, styled, (object, args) => {
    for (const key of Object.keys(args.style)) object.style[key] = args.style[key];
  });
  query("get_style", styled, (object) => {
    const data = {};
    for (const key of [...Object.keys(styleFields), "realWidth", "realHeight"]) {
      const value = object.style[key];
      if (scalar(value)) data[key] = value;
    }
    return data;
  });
}

function bannerMethods(methods) {
  methods.request("show", {}, hasMethod("show"), (ad) => ad.show());
  methods.command("hide", {}, hasMethod("hide"), (ad) => ad.hide());
  layoutMethods(methods);
  methods.event("on_load", "Load");
  methods.event("on_resize", "Resize");
  methods.event("on_error", "Error");
}

function customMethods(methods) {
  methods.request("show", {}, hasMethod("show"), (ad) => ad.show());
  methods.request("hide", {}, hasMethod("hide"), (ad) => ad.hide());
  layoutMethods(methods);
  methods.query("is_show", hasMethod("isShow"), (ad) => ad.isShow());
  methods.event("on_load", "Load");
  methods.event("on_close", "Close");
  methods.event("on_error", "Error");
  methods.event("on_hide", "Hide");
}

function interstitialMethods({ request, event }) {
  request("load", {}, hasMethod("load"), (ad) => ad.load());
  request("show", {}, hasMethod("show"), (ad) => ad.show());
  event("on_load", "Load");
  event("on_close", "Close");
  event("on_error", "Error");
}

function splashMethods({ command, request, event }) {
  request("load", {}, hasMethod("load"), (ad) => ad.load());
  request("show", {}, hasMethod("show"), (ad) => ad.show());
  command("hide", {}, hasMethod("hide"), (ad) => ad.hide());
  event("on_load", "Load");
  event("on_close", "Close");
  event("on_error", "Error");
}

function buttonMethods(methods) {
  methods.command("show", {}, hasMethod("show"), (button) => button.show());
  methods.command("hide", {}, hasMethod("hide"), (button) => button.hide());
  layoutMethods(methods);
  methods.event("on_tap", "Tap");
}

function pageMethods({ request, namedEvent }) {
  namedEvent("on_event", ["ready", "show", "destroy", "error"]);
  request("load", { openlink: nonempty }, hasMethod("load"), (page, args) => page.load({ openlink: args.openlink }));
  request("show", {}, hasMethod("show"), (page) => page.show());
}

const hasMethod = (name) => (object) => typeof object[name] === "function";

// Optional members can be throwing getters. Keep other handles and runtime.info usable.
function supports(object, predicate) {
  try { return predicate(object); } catch (_) { return false; }
}

/**
 * Add per-object services. The JS registry owns native objects and their listeners until release or bridge close.
 * @param {Map<string, import("./transport").SessionService>} methods Session method table.
 * @param {object} runtime Host bindings used to create resources and select platform-specific services.
 * @param {?ReturnType<typeof import("./diagnostics").createDiagnostics>} [diagnostics] Optional SDK object gauges.
 * @returns {void} Registers supported factories. Native resources are created only on request.
 * @throws {Error} A service name is already registered.
 */
export function registerObjects(methods, { api, platform }, diagnostics) {
  const objects = new Map();
  let lastRef = 0;

  function reportObjects() {
    if (!diagnostics) return;
    let releasing = 0;
    let failed = 0;
    for (const entry of objects.values()) {
      if (entry.failed) failed++;
      else if (entry.releasing) releasing++;
    }
    diagnostics.objects(objects.size, releasing, failed);
  }

  function finishRelease(ref, entry, code) {
    if (code) {
      entry.failed = true;
      entry.retryOnDetach = code === "HOST_ERROR" && entry.observers.size > 0;
      console.warn("[minigame] native resource cleanup failed");
    } else {
      objects.delete(ref);
    }
    reportObjects();
    for (const send of entry.observers) send({}, code);
    entry.observers.clear();
  }

  function destroy(ref, observer, retry = false) {
    const entry = objects.get(ref);
    if (!entry) {
      if (observer) observer({});
      return;
    }
    if (observer) entry.observers.add(observer);
    const stop = observer ? () => entry.observers.delete(observer) : undefined;
    if (entry.releasing && !entry.failed) return stop;
    entry.failed = false;
    entry.retryOnDetach = false;
    entry.releasing = true;
    reportObjects();
    for (const remove of entry.listeners) {
      try { remove(true); } catch (_) { /* retry on the next release */ }
    }
    try {
      const result = entry.object.destroy();
      if (result && typeof result.then === "function") {
        Promise.resolve(result).then(() => finishRelease(ref, entry), () => {
          // No observer can request a retry after detach. Only retry a settled
          // rejection once, on the same inactive object, never a throw or timeout.
          if (!retry && !entry.observers.size) {
            entry.failed = true;
            try { destroy(ref, undefined, true); } catch (_) { /* already reported */ }
          } else {
            finishRelease(ref, entry, "HOST_ERROR");
          }
        });
      } else {
        finishRelease(ref, entry);
      }
    } catch (error) {
      finishRelease(ref, entry, "OUTCOME_UNKNOWN");
      throw error;
    }
    return stop;
  }

  function register(type, create, required, optional, define, initialize) {
    if (!create) return;
    const name = type + ".";
    methods.set(name + "create", {
      op: "command",
      check(args) {
        if (!matches(args, { ref: positive, ...required }, optional) || args.ref <= lastRef) return INVALID;
        if (objects.size >= limits.resources) return "BUSY";
      },
      call({ ref, ...options }) {
        lastRef = ref;
        const object = create(options);
        if (!object || typeof object.destroy !== "function") throw new Error("Missing resource");
        for (const other of objects.values()) {
          if (object === other.object) throw new Error("Native resource already owned");
        }
        objects.set(ref, { type, object, listeners: new Set(), observers: new Set() });
        reportObjects();
        if (initialize) {
          try {
            initialize(object, options);
          } catch (error) {
            destroy(ref);
            throw error;
          }
        }
      },
      dispose() {
        for (const [ref, entry] of objects) {
          if (entry.type !== type || (entry.releasing && !entry.retryOnDetach)) continue;
          try { destroy(ref, undefined, entry.retryOnDetach); } catch (_) { /* continue unloading other native resources */ }
        }
      },
    });

    function available(member) {
      for (const entry of objects.values()) {
        if (entry.type === type && !entry.releasing && supports(entry.object, member)) return true;
      }
      return false;
    }
    function check(args, fields, member, optional, release = false) {
      if (!matches(args, { ref: positive, ...fields }, optional)) return INVALID;
      const entry = objects.get(args.ref);
      if (!entry) return release ? null : "INVALID_ARGUMENT";
      if (entry.type !== type) return "FORBIDDEN";
      if (entry.releasing && !release) return "RELEASED";
      if (!supports(entry.object, member)) return "UNSUPPORTED";
    }
    methods.set(name + "release", {
      op: "command", check: (args) => check(args, {}, hasMethod("destroy"), { abandoned: flag }, true),
      call({ ref, abandoned }) {
        // A rejection may already be queued when the receiving component goes away.
        const entry = objects.get(ref);
        if (abandoned && (!entry || !entry.retryOnDetach)) return;
        destroy(ref, undefined, abandoned);
      },
    });
    methods.set(name + "release_result", {
      op: "request", check: (args) => check(args, {}, hasMethod("destroy"), {}, true),
      call: ({ ref }, send) => destroy(ref, send),
    });
    function add(action, op, fields, supported, call) {
      methods.set(name + action, {
        op,
        available: () => available(supported),
        check: (args) => check(args, fields, supported),
        call: (args, send) => call(objects.get(args.ref), args, send),
      });
    }

    define({
      command(action, fields, supported, call) {
        add(action, "command", fields, supported, (entry, args) => {
          // The command acknowledges dispatch. A late rejection cannot change its reply.
          const task = call(entry.object, args);
          if (task && typeof task.then === "function") {
            Promise.resolve(task).catch(() => console.warn("[minigame] object command rejected"));
          }
        });
      },
      query(action, supported, read) {
        add(action, "query", {}, supported, (entry) => read(entry.object));
      },
      request(action, fields, supported, call) {
        add(action, "request", fields, supported, (entry, args, send) => settleRequest(call(entry.object, args), send));
      },
      event(action, event) {
        const paired = (object) => typeof object["on" + event] === "function" && typeof object["off" + event] === "function";
        add(action, "subscribe", {}, paired, (entry, _, send) => listen(entry, event, send));
      },
      namedEvent(action, events) {
        const paired = (object) => typeof object.on === "function" && typeof object.off === "function";
        add(action, "subscribe", { event: (value) => events.includes(value) }, paired,
          (entry, args, send) => listen(entry, args.event, send, true));
      },
    });
  }

  if (api.createInnerAudioContext) {
    register("audio", () => api.createInnerAudioContext(), { src: nonempty }, audioOptions, audioMethods, initializeAudio);
  }
  register("ads.banner", api.createBannerAd, { ...unit, style }, { adIntervals: positive }, bannerMethods);
  register("ads.custom", api.createCustomAd, { ...unit, style }, { adIntervals: positive }, customMethods);
  register("ads.interstitial", api.createInterstitialAd, unit, {}, interstitialMethods);
  register("ads.splash", api.createSplashAd, unit, {}, splashMethods);
  if (platform === "wechat") {
    register("club.button", api.createGameClubButton, { type: (value) => value === "image" || value === "text", style },
      { text, image: text, icon: text, openlink: text, hasRedDot: flag }, buttonMethods);
    if (api.createPageManager) register("club.page", () => api.createPageManager(), {}, {}, pageMethods);
  }
}
