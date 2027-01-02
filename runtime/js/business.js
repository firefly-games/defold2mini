import { text, nonempty, scalar, matches, INVALID } from "./arguments";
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
  // WeChat asks for both cards synchronously. Keep independent snapshots per channel.
  function provider(name, on, off, schema) {
    let content = {};
    let bound = false;
    const provide = () => ({ ...content });
    if (on) methods.set(name, {
      op: "command", check: (args) => !matches(args, {}, schema) && INVALID,
      call(args) {
        content = args;
        if (!bound) {
          on(provide);
          bound = true;
        }
      },
      dispose() {
        content = {};
        if (bound && off) off(provide);
      },
    });
    return provide;
  }
  const card = provider("share.configure", menu || copy, copy ? api.offCopyUrl : api.offShareAppMessage, fields);
  if (platform === "wechat") {
    provider("share.timeline", api.onShareTimeline, api.offShareTimeline,
      { ...fields, imageUrlId: text, imagePreviewUrl: text, imagePreviewUrlId: text });
  }
  if (api.shareAppMessage) methods.set("share.direct", {
    op: "command", check: (args) => !matches(args, {}, fields) && INVALID,
    call(args) {
      // Acknowledges dispatch only. The host may not report a sharing outcome.
      const task = api.shareAppMessage({ ...card(), ...args });
      if (task && typeof task.then === "function") {
        task.then(undefined, () => console.warn("[session] direct share rejected"));
      }
    },
  });
}

/**
 * Register shared logging, game KV and sharing. Session disposal releases menu callbacks.
 * @param {Map<string, import("./transport").SessionService>} methods Service table.
 * @param {object} runtime Bound API and platform name.
 * @returns {void} Adds available services to the supplied table.
 */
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
}
