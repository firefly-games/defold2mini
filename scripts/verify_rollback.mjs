// Run against an isolated git archive of the pinned 0.4.0 tree, never a live project.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { APP_ID, PLATFORMS, makeWorkspace } from "../test/helpers/workspace.mjs";

const baseline = resolve(process.argv[2]);
const previous = (file) => import(pathToFileURL(join(baseline, file)));
assert.equal(JSON.parse(readFileSync(join(baseline, "package.json"))).version, "0.4.0");
const { MiniGameExporter } = await previous("src/exporter/exporter.mjs");
const { createHost } = await previous("test/sim/host.mjs");

for (const platform of PLATFORMS) {
  test(`${platform} whole-package rollback retains files and saves`, async (t) => {
    const ws = makeWorkspace(t);
    const outputDir = ws.outputDir(platform);
    const options = { platform, outputDir, bundleDir: ws.bundleDir, appId: APP_ID, brotliQuality: 4 };
    const storage = new Map();
    const old = async () => {
      new MiniGameExporter().export(options);
      assert.ok(existsSync(join(outputDir, "js/bridge.js")));
      const host = createHost({ platform, packageDir: outputDir, userDataDir: ws.userDataDir, storage });
      await host.start();
      return host;
    };
    const before = await old();
    const projectFile = join(outputDir, "project.config.json");
    const project = () => JSON.parse(readFileSync(projectFile, "utf8"));
    writeFileSync(projectFile, JSON.stringify({ ...project(), editorNote: "retain" }));
    const legacyProbe = readFileSync(join(baseline, "minigame/minigame.lua"), "utf8")
      .match(/^local HANDSHAKE = "(.+)"$/m)[1];
    before.engine.luaRun('"defold-minigame:probe"');
    assert.equal(before.engine.lastRunSuccess, 0);
    assert.equal(before.count("login"), 0);
    storage.set("legacy.score", "17");
    const user = join(outputDir, "keep.txt");
    writeFileSync(user, "user");
    before.engine.save("save.txt", "before");
    await before.settle(12);
    ws.export(platform);
    assert.equal(readFileSync(user, "utf8"), "user");
    assert.ok(!existsSync(join(outputDir, "js/bridge.js")));
    const current = ws.host(platform, { storage });
    await current.start();
    assert.equal(project().editorNote, "retain");
    current.engine.luaRun(legacyProbe);
    assert.equal(current.engine.lastRunSuccess, 0);
    assert.equal(current.count("login"), 0);
    assert.equal(current.info().platform, platform);
    assert.ok(current.lua({ v: 2, op: "command", method: "storage.set",
      args: { key: "legacy.score", value: 18 } }).ok);
    assert.equal(current.engine.loadedSave, "before");
    current.engine.save("save.txt", "after");
    await current.settle(12);
    const restored = await old();
    assert.equal(project().editorNote, "retain");
    assert.equal(storage.get("legacy.score"), "17");
    assert.equal(JSON.parse(storage.get("defold-minigame:kv:2:legacy.score")).value, 18);
    assert.equal(restored.engine.loadedSave, "after");
    assert.equal(readFileSync(user, "utf8"), "user");
    assert.ok(!existsSync(join(outputDir, "js/transport.js")));
  });
}
