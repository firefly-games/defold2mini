import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const root = new URL("./fixtures/bridge_smoke/", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");

// Check the shipped integration fixture's direct component bindings before invoking Bob.
function check(collection, scripts) {
  const pumps = collection.match(/prototype:\s*"\/minigame\/pump\.go"/g) || [];
  assert.equal(pumps.length, 1, "Expected exactly one pump");
  for (const [name, source] of scripts) {
    if (!/sdk\.(?:request|subscribe)\(/.test(source)) continue;
    assert.match(source, /function on_message\(self,[^)]*\)(?:(?!\nend)[\s\S])*?sdk\.on_message\(self,/, name + " must forward messages");
    assert.match(source, /function final\(self\)\s+sdk\.detach\(self\)/, name + " must detach");
  }
}

test("ABI 2 smoke project registers one pump and forwards all async callbacks", () => {
  const collection = read("main.collection");
  const scripts = readdirSync(root).filter((name) => /\.(gui_)?script$/.test(name)).map((name) => [name, read(name)]);
  check(collection, scripts);
  assert.throws(() => check("", scripts), /exactly one pump/);
  assert.throws(() => check(collection + collection, scripts), /exactly one pump/);
  const broken = read("observer.script").replace("sdk.on_message", "missing");
  assert.throws(() => check(collection, [["observer", broken]]), /must forward/);
});
