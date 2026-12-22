/**
 * Shared mini-game entrypoint bootstrapper.
 *
 * Verifies the host platform, wires the optional update manager prompt, and
 * starts the Defold engine loader.
 */

import Loader from "./loader";
import { PlatformRuntime } from "./platform_runtime";

function checkUpdate(api, updateModal) {
  try {
    if (typeof api.getUpdateManager !== "function") return;
    const updater = api.getUpdateManager();
    if (!updater) return;
    if (typeof updater.onCheckForUpdate === "function") updater.onCheckForUpdate(() => {});
    if (typeof updater.onUpdateReady === "function") {
      updater.onUpdateReady(() => {
        if (typeof api.showModal !== "function") return;
        api.showModal({
          title: updateModal.title,
          content: updateModal.content,
          success(res) {
            if (res.confirm && typeof updater.applyUpdate === "function") updater.applyUpdate();
          },
        });
      });
    }
    if (typeof updater.onUpdateFailed === "function") updater.onUpdateFailed(() => {});
  } catch (_) { /* the update manager is optional */ }
}

function startMiniGame({ platform, label, entryTrace, updateModal }) {
  const api = PlatformRuntime.requirePlatform(platform, `${label} entrypoint`);
  const loader = new Loader();
  if (entryTrace) loader.trace(entryTrace);
  checkUpdate(api, updateModal);
  loader.load().catch((error) => console.error(`[DefoldMiniGame] ${label} startup failed:`, error));
  return loader;
}

export { checkUpdate, startMiniGame };
