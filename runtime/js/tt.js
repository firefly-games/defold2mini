import { flag, text, nonempty, scalar, matches, INVALID, invoke } from "./arguments";
import { registerBusiness } from "./business";
import { registerTransactions } from "./transactions";
import { registerObjects } from "./objects";

const TT_METHODS = [
  "login", "checkSession", "showToast", "hideToast", "showModal", "vibrateLong", "vibrateShort",
  "setClipboardData", "getClipboardData", "setKeepScreenOn", "getMenuButtonBoundingClientRect",
  "exitMiniProgram", "restartMiniProgram", "createSplashAd",
];

/**
 * Bind only the native methods owned by this platform at first SDK use.
 * @param {string} target Exported host name.
 * @param {function(string): void} bind Capture a host method with its original receiver.
 * @returns {void} Binds methods without registering any listeners.
 * @throws {Error} The entry selected the wrong platform module.
 */
export function bindPlatform(target, bind) {
  if (target !== "douyin" && target !== "tiktok") throw new Error("Expected a TT platform");
  const names = target === "tiktok" ? ["onCopyUrl", "offCopyUrl", "pay"] :
    ["onShareAppMessage", "offShareAppMessage", "requestGamePayment"];
  for (const name of names) bind(name);
  for (const name of TT_METHODS) bind(name);
}

function pick(source, keys) {
  const data = {};
  for (const key of keys) if (scalar(source[key])) data[key] = source[key];
  return data;
}

function registerNative(methods, runtime) {
  const { api, platform } = runtime;
  if (api.login) methods.set("account.login", {
    op: "request",
    check(args) {
      if (!matches(args, { mode: (value) => value === "silent" || value === "interactive" })) return INVALID;
      if (args.mode === "interactive" && platform !== "douyin") return "UNSUPPORTED";
    },
    call({ mode }, send) {
      const options = platform === "douyin" ? { force: mode === "interactive" } : {};
      return invoke(api.login, options, send, (result) =>
        nonempty(result.code) ? { loggedIn: true, code: result.code } : { loggedIn: false });
    },
  });
  const rect = ["left", "top", "right", "bottom", "width", "height"];
  methods.set("system.info", { op: "query", call: () => pick(runtime.getSystemInfo(),
    ["platform", "system", "version", "SDKVersion", "model", "brand", "language", "screenWidth", "screenHeight",
      "statusBarHeight", "windowWidth", "windowHeight", "pixelRatio"]) });
  if (runtime.getSystemInfo().safeArea) methods.set("system.safe_area", {
    op: "query", call: () => pick(runtime.getSystemInfo().safeArea, rect),
  });
  if (api.getMenuButtonBoundingClientRect) methods.set("system.menu_rect", {
    op: "query", call: () => pick(api.getMenuButtonBoundingClientRect(), rect),
  });

  function request(name, call, required = {}, optional = {}, project) {
    if (!call) return;
    methods.set(name, {
      op: "request", check: (args) => !matches(args, required, optional) && INVALID,
      call: (args, send) => invoke(call, args, send, project),
    });
  }
  request("ui.show_modal", api.showModal, { content: text }, { title: text, showCancel: flag, confirmText: text,
    cancelText: text, confirmColor: text, cancelColor: text },
    (result) => ({ confirm: result.confirm === true, cancel: result.cancel === true }));
  request("ui.vibrate_short", api.vibrateShort, {}, { type: text });
  request("ui.show_toast", api.showToast, { title: text }, { icon: text, duration: Number.isFinite, mask: flag });
  request("ui.hide_toast", api.hideToast);
  request("ui.show_loading", api.showLoading, { title: text }, { mask: flag });
  request("ui.hide_loading", api.hideLoading);
  request("ui.vibrate_long", api.vibrateLong);
  request("ui.set_clipboard", api.setClipboardData, { data: text });
  request("ui.get_clipboard", api.getClipboardData, {}, {}, (result) => ({ data: result.data }));
  request("ui.keep_screen_on", api.setKeepScreenOn, { keepScreenOn: flag });
  request("system.exit", api.exitMiniProgram);
  request("system.restart", api.restartMiniProgram);
}

/**
 * Register this platform's SDK methods in capability discovery order.
 * @param {Map<string, import("./transport").SessionService>} methods Session-owned service table.
 * @param {object} runtime Bound host methods and lifecycle state.
 * @param {object|null} [diagnostics] Optional resource counters.
 * @returns {void} Installs handlers in the session table. The bridge disposes them at shutdown.
 * @throws {Error} A service name is already registered.
 */
export function registerServices(methods, runtime, diagnostics) {
  const { api } = runtime;
  if (api.checkSession) {
    methods.set("account.check_session", { op: "request", call(_, send) {
      const timer = setTimeout(() => send(null, "TIMEOUT"), 10000);
      const success = () => send({ valid: true });
      const fail = (reason) => {
        const message = String(reason && (reason.errMsg || reason.message) || "");
        if (/expired|invalid session|session invalid/i.test(message)) send({ valid: false });
        else send(null, "HOST_ERROR");
      };
      try {
        const task = api.checkSession({ success, fail });
        if (task && typeof task.then === "function") task.then(success, fail);
      } catch (_) { send(null, "HOST_ERROR"); }
      return () => clearTimeout(timer);
    } });
  }
  registerBusiness(methods, runtime);
  registerNative(methods, runtime);
  registerTransactions(methods, runtime);
  registerObjects(methods, runtime, diagnostics);
}
