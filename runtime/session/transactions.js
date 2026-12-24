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
 * @param {object} runtime Bound host methods and platform policies for ads and payments.
 */
export function registerTransactions(methods, { api, platform }) {
  registerPayment(methods, api, platform);
  if (!api.createRewardedVideoAd) return;
  let ad;
  let unit;
  let active;
  let onClose;
  let onError;
  let settling = false;

  function finish(attempt, data, code) {
    if (!attempt || attempt !== active) return;
    active = null;
    clearTimeout(attempt.timer);
    // A synchronous duplicate close cannot settle another show in the same turn.
    settling = true;
    setTimeout(() => { settling = false; }, 0);
    if (attempt.send) attempt.send(data, code);
  }
  function dispose() {
    if (active) clearTimeout(active.timer);
    active = null;
    if (!ad) return;
    const previous = ad;
    ad = null;
    const close = onClose;
    const error = onError;
    onClose = null;
    onError = null;
    try { if (close && previous.offClose) previous.offClose(close); } catch (_) { /* inert */ }
    try { if (error && previous.offError) previous.offError(error); } catch (_) { /* inert */ }
    if (previous.destroy) previous.destroy();
  }
  function check(args) {
    if (!matches(args, { adUnitId: nonempty })) return INVALID;
    if (active || settling) return "BUSY";
    if (ad && unit !== args.adUnitId && platform === "douyin") return "UNSUPPORTED";
    if (ad && unit !== args.adUnitId && onClose && !ad.offClose) return "BUSY";
  }
  function prepare(adUnitId) {
    if (ad && unit !== adUnitId) dispose();
    if (!ad) {
      ad = api.createRewardedVideoAd({ adUnitId });
      unit = adUnitId;
    }
  }
  methods.set("ads.rewarded.load", {
    op: "request", check,
    call({ adUnitId }, send) {
      prepare(adUnitId);
      if (!ad || typeof ad.load !== "function") {
        send(null, "UNSUPPORTED");
        return;
      }
      const attempt = { send };
      active = attempt;
      const done = (code) => {
        if (active !== attempt) return;
        active = null;
        clearTimeout(attempt.timer);
        if (attempt.send) attempt.send({ loaded: true }, code);
      };
      // Timing out delivery cannot cancel a native preload.
      attempt.timer = setTimeout(() => {
        if (active === attempt && attempt.send) attempt.send(null, "TIMEOUT");
      }, 30000);
      try {
        const task = ad.load();
        if (task && typeof task.then === "function") task.then(() => done(), () => done("HOST_ERROR"));
        else done("OUTCOME_UNKNOWN");
      } catch (_) { done("HOST_ERROR"); }
      return () => { attempt.send = null; };
    },
  });
  methods.set("ads.rewarded.show", {
    op: "request", check,
    call({ adUnitId }, send) {
      prepare(adUnitId);
      try {
        if (!ad || !ad.show || !ad.onClose) throw new Error("Missing rewarded API");
        // A queued callback can outlive offClose, even on the same placement.
        if (!onClose || ad.offClose) {
          if (onClose) ad.offClose(onClose);
          const close = (result) => {
            if (close === onClose && active && active.showing) finish(active, { completed: !!result && result.isEnded === true });
          };
          onClose = close;
          ad.onClose(close);
        }
        if (ad.onError && (!onError || ad.offError)) {
          if (onError) ad.offError(onError);
          const error = () => {
            // An error alone does not prove native presentation has ended.
            if (error === onError && active && active.showing && active.send) active.send(null, "HOST_ERROR");
          };
          onError = error;
          ad.onError(error);
        }
      } catch (error) {
        dispose();
        throw error;
      }
      const attempt = { send, showing: true };
      active = attempt;
      attempt.timer = setTimeout(() => {
        if (active === attempt && attempt.send) attempt.send(null, "TIMEOUT");
      }, 120000);
      const failed = () => finish(attempt, null, "HOST_ERROR");
      try {
        const task = ad.show();
        if (task && typeof task.then === "function") task.then(undefined, failed);
      } catch (_) { failed(); }
      return () => {
        clearTimeout(attempt.timer);
        attempt.send = null;
      };
    },
    dispose,
  });
}
