import assert from "node:assert/strict";
import test from "node:test";

import { makeWorkspace, PLATFORMS } from "./helpers/workspace.mjs";

// Exercise a failed commit after an earlier successful save, not just initial setup.
for (const platform of PLATFORMS) {
  for (const stage of ["blob", "index"]) {
    test(`${platform} preserves the previous save on ${stage} write failure`, async (t) => {
      const workspace = makeWorkspace(t);
      const initial = await workspace.run(platform);
      initial.engine.save("save.txt", "last good");
      await initial.settle(12);
      const storage = initial.storage;
      let armed = false;
      let failures = 0;
      function fail() {
        failures++;
        throw new Error("quota exceeded");
      }
      const interrupted = workspace.host(platform, { storage, extendApi(api) {
        if (platform === "tiktok") {
          const write = api.setStorageSync;
          api.setStorageSync = function (key, value) {
            if (armed && key.endsWith(":index") === (stage === "index")) fail();
            return write.call(this, key, value);
          };
          return;
        }
        const fs = api.getFileSystemManager();
        const method = stage === "index" ? "renameSync" : "writeFileSync";
        const write = fs[method];
        fs[method] = function (path, ...args) {
          if (armed && (stage === "index" || path.endsWith(".bin"))) fail();
          return write.call(this, path, ...args);
        };
      } });
      await interrupted.start();
      assert.equal(interrupted.engine.loadedSave, "last good");
      armed = true;
      interrupted.engine.save("save.txt", "incomplete");
      await interrupted.settle(12);
      assert.ok(failures > 0);
      assert.equal(interrupted.info().storage.write, "failed");
      assert.equal(interrupted.engine.mainCalled, 1);
      const restart = workspace.host(platform, { storage });
      await restart.start();
      assert.equal(restart.engine.loadedSave, "last good");
      assert.equal(restart.info().storage.read, "ok");
    });
  }
}
