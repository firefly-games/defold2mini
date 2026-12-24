import { flag, text, nonempty, scalar, record, matches, INVALID, invoke } from "./arguments";
import { legacyKeys } from "./project";

const keyName = (key) => nonempty(key) && /^[A-Za-z0-9_.-]{1,96}$/.test(key);
const prefix = "defold-minigame:kv:2:";

function registerStorage(methods, api) {
  if (!api.setStorageSync || !api.getStorageSync || !api.removeStorageSync) return;
  const check = (args) => !matches(args, { key: keyName }) && INVALID;
  function put(key, value) {
    api.setStorageSync(prefix + key, JSON.stringify({ v: 2, value }));
  }
  methods.set("storage.set", {
    op: "command", check: (args) => !matches(args, { key: keyName, value: scalar }) && INVALID,
    call: ({ key, value }) => put(key, value),
  });
  methods.set("storage.get", { op: "query", check, call({ key }) {
    const raw = api.getStorageSync(prefix + key);
    if (raw === "" || raw === undefined) return { found: false };
    const entry = JSON.parse(raw);
    if (entry.v !== 2 || !scalar(entry.value)) throw new Error("Invalid KV value");
    return { found: true, value: entry.value };
  } });
  methods.set("storage.remove", { op: "command", check, call: ({ key }) => api.removeStorageSync(prefix + key) });
  if (!Object.keys(legacyKeys).length) return;
  methods.set("storage.migrate", {
    op: "command",
    check(args) {
      if (check(args)) return INVALID;
      return !(Object.prototype.hasOwnProperty.call(legacyKeys, args.key) && keyName(legacyKeys[args.key])) &&
        "FORBIDDEN";
    },
    call({ key }) {
      const marker = "defold-minigame:migrated:2:" + key;
      if (api.getStorageSync(marker)) return;
      const existing = api.getStorageSync(prefix + key);
      if (existing === "" || existing === undefined) {
        const old = api.getStorageSync(legacyKeys[key]);
        if (old !== "" && scalar(old)) put(key, old);
      }
      api.setStorageSync(marker, "1");
    },
  });
}

function registerSharing(methods, api, platform) {
  const menu = platform !== "tiktok" && api.onShareAppMessage;
  const copy = platform === "tiktok" && api.onCopyUrl;
  const fields = platform === "tiktok" ? { query: text } : { title: text, imageUrl: text, query: text };
  const check = (args) => !matches(args, {}, fields) && INVALID;
  let content = {};
  let bound = false;
  const provide = () => ({ ...content });
  if (menu || copy) methods.set("share.configure", {
    op: "command", check,
    call(args) {
      content = args;
      if (!bound) {
        (menu || copy)(provide);
        bound = true;
      }
    },
    dispose() {
      const off = copy ? api.offCopyUrl : api.offShareAppMessage;
      content = {};
      if (bound && off) off(provide);
    },
  });
  if (api.shareAppMessage) methods.set("share.direct", {
    op: "command", check,
    call(args) {
      // Acknowledges dispatch only. The host may not report a sharing outcome.
      const task = api.shareAppMessage({ ...content, ...args });
      if (task && typeof task.then === "function") {
        task.then(undefined, () => console.warn("[session] direct share rejected"));
      }
    },
  });
}

function pick(source, keys) {
  const data = {};
  for (const key of keys) if (scalar(source[key])) data[key] = source[key];
  return data;
}

export function registerBusiness(methods, runtime) {
  const { api, platform } = runtime;
  methods.set("diagnostics.log", {
    op: "command",
    check: (args) => !matches(args, { message: (value) => text(value) && value.length <= 512 },
      { level: (level) => ["info", "warn", "error"].includes(level) }) && INVALID,
    call({ message, level }) {
      const line = "[MiniGame] " + message.replace(/[\r\n]/g, " ");
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else console.log(line);
    },
  });
  registerStorage(methods, api);
  registerSharing(methods, api, platform);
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
  request("ui.show_toast", api.showToast, { title: text }, { icon: text, duration: Number.isFinite, mask: flag });
  request("ui.hide_toast", api.hideToast);
  request("ui.show_modal", api.showModal, { content: text }, { title: text, showCancel: flag, confirmText: text,
      cancelText: text, confirmColor: text, cancelColor: text },
    (result) => ({ confirm: result.confirm === true, cancel: result.cancel === true }));
  request("ui.show_loading", api.showLoading, { title: text }, { mask: flag });
  request("ui.hide_loading", api.hideLoading);
  request("ui.vibrate_short", api.vibrateShort, {}, { type: text });
  request("ui.vibrate_long", api.vibrateLong);
  request("ui.set_clipboard", api.setClipboardData, { data: text });
  request("ui.get_clipboard", api.getClipboardData, {}, {}, (result) => ({ data: result.data }));
  request("ui.keep_screen_on", api.setKeepScreenOn, { keepScreenOn: flag });
  request("system.exit", api.exitMiniProgram);
  request("system.restart", api.restartMiniProgram);
  if (platform === "wechat") request("club.data", api.getGameClubData, {
    dataTypeList: (list) => Array.isArray(list) && list.length > 0 &&
      list.every((item) => record(item) && matches(item, { type: Number.isSafeInteger }, { subKey: text })),
  }, {}, (result) => pick(result, ["signature", "encryptedData", "iv", "cloudID"]));
}
