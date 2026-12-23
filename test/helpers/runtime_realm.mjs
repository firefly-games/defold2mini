/**
 * Loads single runtime modules into a simulated host realm, for unit tests
 * that do not need a whole exported package.
 */

import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { REPO_ROOT } from "../../src/core/meta.mjs";
import { createHost } from "../sim/host.mjs";

/**
 * @param {import("node:test").TestContext} t
 * @param {"wechat"|"douyin"|"tiktok"} platform
 * @param {object} [options] host options, plus `config`
 */
export function runtimeRealm(t, platform, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "dmg-realm-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const userDataDir = options.userDataDir || join(root, "user");
  mkdirSync(userDataDir, { recursive: true });
  cpSync(join(REPO_ROOT, "runtime", "common"), root, { recursive: true });
  copyFileSync(join(REPO_ROOT, "runtime", "session", "host.js"), join(root, "js/host.js"));
  const host = createHost({
    platform,
    packageDir: root,
    userDataDir,
    ...options,
  });
  host.runtime = () => host.require("js/host.js").preflight(platform, {
    schema: 2, bridgeAbi: 2, engineVersion: "1.14.2", loaderGeneration: "session", platform,
    persistence: "off", bootLayout: "engine-subpackage", engineSubpackage: "engine",
    wasm: { size: 1, packagedSize: 1, candidates: ["engine/dmengine.wasm.br"] },
    archive: [{ name: "data", size: 1, pieces: [{ path: "engine/archive/data.bin", size: 1, offset: 0 }] }],
    startTimeoutMs: 100, subpackages: [], contentArchives: [], prefetchSubpackages: [],
  }, host.global, () => {});
  host.environment = () => new (host.require("js/environment.js").BrowserEnvironment)(host.runtime()).toAdapter();
  host.root = root;
  host.userDataDir = userDataDir;
  return host;
}
