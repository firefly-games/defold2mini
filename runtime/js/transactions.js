import { matches, positive, nonempty, record, INVALID, invoke } from "./arguments";

function registerPayment(methods, api, platform) {
  const pay = platform === "wechat" ? api.requestMidasPayment : platform === "douyin" ? api.requestGamePayment : api.pay;
  if (!pay) return;
  const submitted = new Set();
  const trades = new Set();
  const tradeId = (options) => platform === "tiktok" ? options.trade_order_id : options.orderId;
  function validOptions(options) {
    if (!record(options)) return false;
    if (platform === "tiktok") return matches(options, { trade_order_id: nonempty });
    const required = { mode: (value) => value === "game", buyQuantity: positive };
    const optional = { currencyType: nonempty, platform: nonempty, zoneId: nonempty };
    if (platform === "wechat") {
      required.offerId = nonempty;
      optional.env = (value) => value === 0 || value === 1;
    } else {
      optional.orderId = nonempty;
      optional.extraInfo = nonempty;
    }
    return matches(options, required, optional);
  }
  methods.set("payment.request", {
    op: "request",
    check(args) {
      if (!matches(args, { orderId: (id) => nonempty(id) && id.length <= 128, options: validOptions })) return INVALID;
      if (submitted.has(args.orderId) || trades.has(tradeId(args.options))) {
        return "OUTCOME_UNKNOWN";
      }
      if (submitted.size >= 256) return "BUSY";
    },
    call({ orderId, options }, send) {
      // Never evict a submitted order to make room for another attempt.
      submitted.add(orderId);
      if (tradeId(options)) trades.add(tradeId(options));
      return invoke(pay, options, send, () => ({ orderId, requiresVerification: true }), "OUTCOME_UNKNOWN", 120000);
    },
  });
}

/**
 * Register rewarded ads and payments. The service retains native attempt state after Lua stops waiting.
 * @param {Map<string, import("./transport").SessionService>} methods Session method table.
 * @param {object} runtime Bound host and payment policy selected by platform.
 * @returns {void} Missing host methods stay unavailable. Dispose releases the shared ad.
 * Payment failures can leave the outcome unknown. Verify the order before resubmitting.
 */
export function registerTransactions(methods, { api, platform }) {
  registerPayment(methods, api, platform);
  if (!api.createRewardedVideoAd) return;
  let ad;
  let unit;
  let active;
  let onClose;
  let onError;
  let retiring = false;
  let cleanup;
  const singleUse = typeof WeakSet === "function" ? new WeakSet() : null;

  function needsReplacement() {
    return (onClose && !ad.offClose) || (onError && !ad.offError);
  }

  function finish(attempt, data, code) {
    if (active !== attempt) return;
    active = null;
    clearTimeout(attempt.timer);
    if (attempt.send) attempt.send(data, code);
  }

  function releaseAd() {
    if (!ad || cleanup) return cleanup;
    retiring = true;
    const close = onClose;
    const error = onError;
    onClose = null;
    onError = null;
    try { if (close && ad.offClose) ad.offClose(close); } catch (_) { /* stale callback is inert */ }
    try { if (error && ad.offError) ad.offError(error); } catch (_) { /* stale callback is inert */ }
    const result = ad.destroy && ad.destroy();
    function released() {
      ad = null;
      cleanup = null;
      retiring = false;
    }
    if (!result || typeof result.then !== "function") return released();
    cleanup = Promise.resolve(result).then(released, (error) => {
      cleanup = null;
      throw error;
    });
    return cleanup;
  }

  function dispose() {
    if (active) clearTimeout(active.timer);
    active = null;
    const task = releaseAd();
    if (task) task.catch(() => console.warn("[minigame] rewarded cleanup failed"));
  }

  function check(args) {
    if (!matches(args, { adUnitId: nonempty })) return INVALID;
    if (active) return "BUSY";
    if (ad && unit !== args.adUnitId && platform === "douyin") return "UNSUPPORTED";
    if (needsReplacement() && (platform === "douyin" || !singleUse || !ad.destroy)) return "UNSUPPORTED";
  }

  function load(attempt) {
    if (typeof ad.load !== "function") return finish(attempt, null, "UNSUPPORTED");
    const task = ad.load();
    if (!task || typeof task.then !== "function") return finish(attempt, null, "OUTCOME_UNKNOWN");
    task.then(() => finish(attempt, { loaded: true }), () => finish(attempt, null, "HOST_ERROR"));
  }

  function show(attempt) {
    if (typeof ad.show !== "function" || typeof ad.onClose !== "function") {
      return finish(attempt, null, "UNSUPPORTED");
    }
    if (onClose) ad.offClose(onClose);
    if (singleUse && (!ad.offClose || (ad.onError && !ad.offError))) singleUse.add(ad);
    onClose = (result) => {
      if (attempt.showing) finish(attempt, { completed: !!result && result.isEnded === true });
    };
    ad.onClose(onClose);
    if (ad.onError) {
      if (onError) ad.offError(onError);
      const error = () => {
        // An error alone does not prove native presentation has ended.
        if (active === attempt && attempt.showing && attempt.send) attempt.send(null, "HOST_ERROR");
      };
      onError = error;
      ad.onError(error);
    }
    attempt.showing = true;
    const task = ad.show();
    if (task && typeof task.then === "function") task.then(undefined, () => finish(attempt, null, "HOST_ERROR"));
  }

  function start(adUnitId, send, action) {
    const attempt = { send };
    active = attempt;
    const failed = () => finish(attempt, null, "HOST_ERROR");
    function begin() {
      if (active !== attempt) return;
      if (!attempt.send) return finish(attempt);
      try {
        if (!ad) {
          ad = api.createRewardedVideoAd({ adUnitId });
          unit = adUnitId;
        }
        if (!ad) return finish(attempt, null, "UNSUPPORTED");
        if (singleUse && singleUse.has(ad)) {
          retiring = true;
          return finish(attempt, null, "UNSUPPORTED");
        }
        action(attempt);
      } catch (_) { failed(); }
    }
    // Stop/timeout cancels delivery. A pending replacement must not start a new show afterwards.
    attempt.timer = setTimeout(() => {
      if (active === attempt && attempt.send) attempt.send(null, "TIMEOUT");
    }, action === load ? 30000 : 120000);
    try {
      const replace = retiring || (ad && unit !== adUnitId) || needsReplacement();
      const task = replace && releaseAd();
      if (task) task.then(begin, failed);
      else begin();
    } catch (_) { failed(); }
    return () => {
      clearTimeout(attempt.timer);
      attempt.send = null;
    };
  }

  methods.set("ads.rewarded.load", {
    op: "request", check, call: ({ adUnitId }, send) => start(adUnitId, send, load),
  });
  methods.set("ads.rewarded.show", {
    op: "request", check, call: ({ adUnitId }, send) => start(adUnitId, send, show), dispose,
  });
}
