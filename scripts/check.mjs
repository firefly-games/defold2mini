#!/usr/bin/env node
/**
 * Cross-platform equivalent of scripts/test.sh.
 *
 * Runs the unit test suite, generated-file checks, website build and tests,
 * and (when LuaJIT or Lua 5.1 is on the PATH) the demo game's Lua tests.
 * Set REQUIRE_LUA=1 to fail when no Lua interpreter is installed.
 */

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { REPO_ROOT } from "../src/util.mjs";

const major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error(`Node.js 20 or later is required; found ${process.version}.`);
  process.exit(1);
}

function findLua() {
  for (const candidate of ["luajit", "lua5.1", "lua"]) {
    const probe = spawnSync(candidate, ["-v"], { stdio: "ignore" });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return "";
}

function testFiles(relativeDir) {
  return readdirSync(join(REPO_ROOT, relativeDir))
    .filter((name) => name.endsWith(".test.mjs"))
    .sort()
    .map((name) => join(relativeDir, name));
}

function run(command, args, { cwd = REPO_ROOT } = {}) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) {
    console.error(`failed to start ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status || 1);
}

const step = (title) => console.log(`\n== ${title}`);

const lua = findLua();
if (!lua && process.env.REQUIRE_LUA === "1") {
  console.error("REQUIRE_LUA=1, but no LuaJIT or Lua 5.1 interpreter is on the PATH.");
  process.exit(1);
}

step(`Test suite (Node.js ${process.version}${lua ? `, ${lua}` : ""})`);
run(process.execPath, ["--test", ...testFiles("test")]);

step("Generated files");
run(process.execPath, ["scripts/generate_api_docs.mjs", "--check"]);
console.log("docs/API.md and docs/API_zh.md are current");
run(process.execPath, ["scripts/generate_diagrams.mjs", "--check"]);
console.log("docs/images is current");
run(process.execPath, ["scripts/generate_skill_references.mjs", "--check"]);
console.log("skills/defold-minigame/references is current");

step("Website");
run(process.execPath, ["website/build.mjs"]);
run(process.execPath, ["--test", ...testFiles("website/tests")]);

if (lua) {
  step("Demo game");
  run(lua, ["test/run.lua"], { cwd: join(REPO_ROOT, "demo", "island") });
}

console.log("");
if (!lua) {
  console.log("All checks passed, except that the Lua integration tests were skipped:");
  console.log("no LuaJIT or Lua 5.1 interpreter is on the PATH.");
} else {
  console.log("All checks passed.");
}
