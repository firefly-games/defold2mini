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

function listen(entry, event, send) {
  const object = entry.object;
  const on = "on" + event;
  const off = "off" + event;
  let live = true;
  let removing = false;
  function handler(result) {
    if (!live) return;
    const data = {};
    for (const key of ["width", "height", "errCode", "isEnded"]) {
      if (result && scalar(result[key])) data[key] = result[key];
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
      if (object[off]) object[off](handler);
      entry.listeners.delete(remove);
    } finally {
      removing = false;
    }
  }
  entry.listeners.add(remove);
  try { object[on](handler); } catch (error) {
    remove();
    throw error;
  }
  return remove;
}

function supports(object, member) {
  if (member === "get_volume") return Number.isFinite(object.volume);
  if (member === "style" || member === "get_style") return !!object.style;
  if (member === "set_volume" || member === "set_loop") return true;
  if (typeof object[member] !== "function") return false;
  return !member.startsWith("on") || typeof object["off" + member.slice(2)] === "function";
}

function invokeObject(object, action, op, args, send) {
  if (action === "get_volume") return object.volume;
  if (action === "isShow") return object.isShow();
  if (action === "get_style") {
    const data = {};
    for (const key of [...Object.keys(styleFields), "realWidth", "realHeight"]) {
      if (scalar(object.style[key])) data[key] = object.style[key];
    }
    return data;
  }
  if (action === "set_loop") object.loop = args.loop;
  else if (action === "set_volume") object.volume = args.volume;
  else if (action === "style") {
    for (const key of Object.keys(args.style)) object.style[key] = args.style[key];
  } else if (action === "seek") object.seek(args.seconds);
  else if (op === "request") {
    const task = args.openlink ? object.load({ openlink: args.openlink }) : object[action]();
    if (!task || typeof task.then !== "function") {
      send({});
      return;
    }
    const timer = setTimeout(() => send(null, "TIMEOUT"), 30000);
    task.then(() => send({}), () => send(null, "HOST_ERROR"));
    return () => clearTimeout(timer);
  } else object[action]();
}

/**
 * Add per-object services. The JS registry owns native objects and their listeners until release or bridge close.
 * @param {Map<string, import("./transport").SessionService>} methods Session method table.
 * @param {object} runtime Host bindings used to create resources and select platform-specific services.
 * @param {?ReturnType<typeof import("./diagnostics").createDiagnostics>} [diagnostics] Optional SDK object gauges.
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

  function register(type, create, required, optional, actions, events) {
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
        const object = type === "audio" || type === "club.page" ? create() : create(options);
        if (!object || typeof object.destroy !== "function") throw new Error("Missing resource");
        for (const other of objects.values()) {
          if (object === other.object) throw new Error("Native resource already owned");
        }
        objects.set(ref, { type, object, listeners: new Set(), observers: new Set() });
        reportObjects();
        if (type === "audio") {
          try {
            for (const key of Object.keys(audioOptions)) if (key in options) object[key] = options[key];
            object.src = options.src;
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
    function check(args, fields, member, optional) {
      if (!matches(args, { ref: positive, ...fields }, optional)) return INVALID;
      const entry = objects.get(args.ref);
      if (!entry) return member === "destroy" ? null : "INVALID_ARGUMENT";
      if (entry.type !== type) return "FORBIDDEN";
      if (entry.releasing && member !== "destroy") return "RELEASED";
      if (!supports(entry.object, member)) return "UNSUPPORTED";
    }
    methods.set(name + "release", {
      op: "command", check: (args) => check(args, {}, "destroy", { abandoned: flag }),
      call({ ref, abandoned }) {
        // A rejection may already be queued when the receiving component goes away.
        const entry = objects.get(ref);
        if (abandoned && (!entry || !entry.retryOnDetach)) return;
        destroy(ref, undefined, abandoned);
      },
    });
    methods.set(name + "release_result", {
      op: "request", check: (args) => check(args, {}, "destroy"),
      call: ({ ref }, send) => destroy(ref, send),
    });
    for (const action of actions) {
      const fields = {};
      if (action === "style") fields.style = style;
      if (action === "seek") fields.seconds = position;
      if (action === "load" && type === "club.page") fields.openlink = nonempty;
      if (action === "set_volume") fields.volume = audioOptions.volume;
      if (action === "set_loop") fields.loop = flag;
      const query = action === "get_volume" || action === "get_style" || action === "isShow";
      const async = action === "load" || (action === "show" && type !== "club.button") ||
        (action === "hide" && type === "ads.custom");
      const op = query ? "query" : async ? "request" : "command";
      methods.set(name + (action === "isShow" ? "is_show" : action), {
        op,
        available: () => available(action),
        check: (args) => check(args, fields, action),
        call(args, send) {
          const object = objects.get(args.ref).object;
          return invokeObject(object, action, op, args, send);
        },
      });
    }
    for (const event of events) {
      methods.set(name + "on_" + event.toLowerCase(), {
        op: "subscribe", available: () => available("on" + event),
        check: (args) => check(args, {}, "on" + event),
        call: ({ ref }, send) => listen(objects.get(ref), event, send),
      });
    }
  }

  register("audio", api.createInnerAudioContext, { src: nonempty }, audioOptions,
    ["play", "pause", "stop", "seek", "get_volume", "set_volume", "set_loop"], ["Play", "Pause", "Ended", "Error", "Canplay", "Stop"]);
  register("ads.banner", api.createBannerAd, { ...unit, style }, { adIntervals: positive },
    ["show", "hide", "style", "get_style"], ["Load", "Resize", "Error"]);
  register("ads.custom", api.createCustomAd, { ...unit, style }, { adIntervals: positive },
    ["show", "hide", "style", "get_style", "isShow"], ["Load", "Close", "Error", "Hide"]);
  register("ads.interstitial", api.createInterstitialAd, unit, {},
    ["load", "show"], ["Load", "Close", "Error"]);
  register("ads.splash", api.createSplashAd, unit, {},
    ["load", "show", "hide"], ["Load", "Close", "Error"]);
  if (platform === "wechat") {
    register("club.button", api.createGameClubButton, { type: (value) => value === "image" || value === "text", style },
      { text, image: text, icon: text, openlink: text, hasRedDot: flag }, ["show", "hide", "style", "get_style"], ["Tap"]);
    register("club.page", api.createPageManager, {}, {}, ["load", "show"], []);
  }
}
