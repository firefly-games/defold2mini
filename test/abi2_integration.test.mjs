import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readLuaApi } from "../scripts/lib/lua_api.mjs";

const root = new URL("../example/api/", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");

test("the SDK shares one delivery module and only the transport crosses the JSON bridge", () => {
  const graph = {
    sdk: ["delivery", "objects", "transport", "wechat_game"],
    "internal/wechat_game": [],
    "internal/objects": ["delivery", "transport"],
    "internal/delivery": ["content_mount", "transport"],
    "internal/content_mount": [],
    "internal/transport": [],
  };
  for (const [file, dependencies] of Object.entries(graph)) {
    const source = read("../../minigame/" + file + ".lua");
    const imports = [...source.matchAll(/require "minigame\.([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(imports.sort(), dependencies.map((name) => "internal." + name), file);
    if (file !== "internal/transport") assert.doesNotMatch(source, /html5\.run|json\.(encode|decode)/, file);
  }
});

// Check the shipped integration fixture's direct component bindings before invoking Bob.
function check(collection, scripts) {
  const pumps = collection.match(/prototype:\s*"\/minigame\/pump\.go"/g) || [];
  assert.equal(pumps.length, 1, "Expected exactly one pump");
  for (const [name, source] of scripts) {
    if (!/(?:sdk\.(?:request|subscribe)|checks\.check_delivery)\(/.test(source)) continue;
    assert.match(source, /function on_message\(self,[^)]*\)(?:(?!\nend)[\s\S])*?sdk\.on_message\(self,/, name + " must forward messages");
    assert.match(source, /function final\(self\)\s+sdk\.detach\(self\)/, name + " must detach");
  }
}

test("Integrated: example scripts declare one pump and wire message forwarding", () => {
  const collection = read("main.collection");
  const scripts = readdirSync(root, { recursive: true }).filter((name) => /\.(gui_)?script$/.test(name)).map((name) => [name, read(name)]);
  check(collection, scripts);
  const controller = read("apitest.script");
  assert.match(controller, /window\.set_listener\(sdk\.on_window_event\)/);
  assert.match(controller, /window\.set_listener\(nil\)/);
  assert.doesNotMatch(read("../../minigame/pump.script"), /window\.set_listener/);
  assert.throws(() => check("", scripts), /exactly one pump/);
  assert.throws(() => check(collection + collection, scripts), /exactly one pump/);
  const broken = read("pause/observer.script").replace("sdk.on_message", "missing");
  assert.throws(() => check(collection, [["observer", broken]]), /must forward/);
});

test("Integrated: example sources reference every public SDK function and package service", () => {
  const sources = readdirSync(root, { recursive: true }).filter((file) => /\.(lua|script|gui_script)$/.test(file))
    .map(read).join("\n").replace(/--[^\n]*/g, "");
  for (const { functions } of readLuaApi().groups) {
    for (const { name } of functions) assert.match(sources, new RegExp("\\bsdk\\." + name + "\\b"), name);
  }
  for (const action of ["list", "status", "progress", "prefetch", "load", "text"]) {
    assert.ok(sources.includes('"package.' + action + '"'), action);
  }
});

test("Integrated: generated example references every WeChat Lua wrapper", () => {
  const wrappers = readLuaApi(fileURLToPath(new URL("../minigame/wechat.lua", import.meta.url)));
  const source = read("wechat_cases.lua");
  for (const { functions } of wrappers.groups) {
    for (const { name } of functions) assert.match(source, new RegExp("\\bwx\\." + name + "\\b"), name);
  }
  assert.ok(wrappers.count > 200);
  for (const name of ["login", "check_session", "off_network_status_change"]) {
    assert.match(source, new RegExp("\\bwx\\." + name + "\\b"));
  }
});
