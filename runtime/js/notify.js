// One wake per nonempty queue. Only the Lua pump reads data, on an engine update.
/**
 * @param {object} module Emscripten Module for this engine.
 * @param {object} lifecycle Current visibility and change hook.
 * @param {function(): boolean} hasItems True while the ABI queue holds work.
 * @returns {object} Notification, binding and cleanup hooks.
 */
export function attachPump(module, lifecycle, hasItems) {
  let epoch = 0;
  let generation = 0;
  let pending = false;
  let reportedUnbound = false;
  let timer;
  const ready = () => Boolean(epoch && lifecycle.visible && hasItems());

  function cancel() {
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = false;
  }

  function wake() {
    if (pending || !ready()) return;
    pending = true;
    const token = ++generation;

    function post(attempt) {
      if (generation !== token || !ready()) return;
      let accepted = false;
      try { accepted = module._NotifyPumpReady(epoch) === 1; }
      catch (_) { /* A failed native post has the same retry policy as a rejection. */ }
      if (generation !== token) return;
      // Successful posting doesn't guarantee dispatch. Keep a single watchdog
      // only until the first read, even if the second wake is also lost.
      const delay = !accepted && attempt < 2 ? 10 * (attempt + 1) : 3000;
      if (!accepted && attempt === 2) console.warn("[session] pump notification delayed");
      timer = setTimeout(() => post(attempt + 1), delay);
    }
    // Do not enter Wasm on a service callback's stack.
    Promise.resolve().then(() => post(0));
  }

  module.mgBindPump = (value) => {
    cancel();
    epoch = value;
    reportedUnbound = false;
    wake();
  };
  module.mgUnbindPump = (value) => {
    if (value !== epoch) return;
    epoch = 0;
    cancel();
  };
  module.mgPumpReady = ready;
  lifecycle.pumpVisibility = () => {
    cancel();
    wake();
  };

  return {
    isBound: () => epoch !== 0,
    changed(consumed) {
      if (consumed && !epoch && !reportedUnbound) {
        reportedUnbound = true;
        console.error("[session] native delivery requested but the Lua pump polled without binding");
      }
      if (!hasItems()) cancel();
      else if (consumed) {
        // Lua will continue a saturated batch on the next update.
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
      } else wake();
    },
    close() {
      cancel();
      epoch = 0;
      lifecycle.pumpVisibility = undefined;
      module.mgBindPump = undefined;
      module.mgUnbindPump = () => {};
      module.mgPumpReady = () => false;
    },
  };
}
