#!/usr/bin/env node
/**
 * Cross-platform equivalent of scripts/test.sh, powered by `execa` and `consola`.
 *
 * Runs the unit test suite, generated-file checks, website build and tests,
 * and (when LuaJIT or Lua 5.1 is on the PATH) the demo game's Lua tests.
 * Set REQUIRE_LUA=1 to fail when no Lua interpreter is installed.
 * Set LUAC51 to a stock Lua 5.1 compiler to check Defold source syntax.
 */

import { readdirSync } from "node:fs";
import { join } from "node:path";

import { execaSync } from "execa";

import { listFiles } from "../src/core/fs.mjs";
import { logger } from "../src/core/logger.mjs";
import { REPO_ROOT } from "../src/core/meta.mjs";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  logger.error(`Node.js 22.12 or later is required; found ${process.version}.`);
  process.exit(1);
}

function findLua() {
  for (const candidate of ["luajit", "lua5.1", "lua"]) {
    const probe = execaSync(candidate, ["-v"], { stdio: "ignore", reject: false });
    if (!probe.failed && probe.exitCode === 0) return candidate;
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
  const result = execaSync(command, args, { cwd, stdio: "inherit", reject: false });
  if (result.failed && result.exitCode == null) {
    logger.error(`failed to start ${command}: ${result.shortMessage || result.message}`);
    process.exit(1);
  }
  if (result.exitCode !== 0) process.exit(result.exitCode || 1);
}

const step = (title) => logger.log(`\n== ${title}`);

const lua = findLua();
if (!lua && process.env.REQUIRE_LUA === "1") {
  logger.error("REQUIRE_LUA=1, but no LuaJIT or Lua 5.1 interpreter is on the PATH.");
  process.exit(1);
}

// HTML5 uses stock Lua 5.1. LuaJIT accepts additional syntax.
if (process.env.LUAC51) {
  const compiler = process.env.LUAC51;
  step("Defold Lua 5.1 syntax");
  const version = execaSync(compiler, ["-v"], { all: true }).all;
  if (!/^Lua 5\.1\./.test(version)) throw new Error(`Expected Lua 5.1, got ${version}`);
  for (const root of [
    "minigame", "example", "demo", "test/fixtures/session_smoke", "test/fixtures/bridge_smoke", "test/fixtures/content_smoke",
  ]) {
    for (const file of listFiles(join(REPO_ROOT, root))) {
      if (/(^|\/)(build|\.internal|dist|node_modules)\//.test(file)) continue;
      if (/\.(lua|script|gui_script|render_script)$/.test(file)) run(compiler, ["-p", join(root, file)]);
    }
  }
}

step(`Test suite (Node.js ${process.version}${lua ? `, ${lua}` : ""})`);
run(process.execPath, ["--test", ...testFiles("test")]);

step("Generated files");
run(process.execPath, ["scripts/generate_api_docs.mjs", "--check"]);
logger.log("docs/API.md and docs/API_zh.md are current");
run(process.execPath, ["scripts/generate_diagrams.mjs", "--check"]);
logger.log("docs/images is current");
run(process.execPath, ["scripts/generate_skill_references.mjs", "--check"]);
logger.log("skills/defold-minigame/references is current");

step("Website");
run(process.execPath, ["website/build.mjs"]);
run(process.execPath, ["--test", ...testFiles("website/tests")]);

if (lua) {
  step("Demo game");
  run(lua, ["test/run.lua"], { cwd: join(REPO_ROOT, "demo", "island") });
}

logger.log("");
if (!lua) {
  logger.log("All checks passed, except that the Lua integration tests were skipped:");
  logger.log("no LuaJIT or Lua 5.1 interpreter is on the PATH.");
} else {
  logger.log("All checks passed.");
}
