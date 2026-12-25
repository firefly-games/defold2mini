#!/usr/bin/env node
/**
 * Shared Node verification entry for local checks and CI, using execa and consola.
 *
 * Runs the unit test suite, generated-file checks, website build and tests,
 * and (when LuaJIT or Lua 5.1 is on the PATH) the demo game's Lua tests.
 * --strict requires both a Lua 5.1-compatible interpreter and a stock 5.1 compiler.
 * --lua-dir selects a local tool directory (default: .cache/lua when present).
 * REQUIRE_LUA=1 still requires the interpreter; LUAC51 can select the compiler.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { execaSync } from "execa";

import { listFiles } from "../src/core/fs.mjs";
import { logger } from "../src/core/logger.mjs";
import { REPO_ROOT } from "../src/core/meta.mjs";
import { findLua, findLuac51 } from "./lib/lua_tools.mjs";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  logger.error(`Node.js 22.12 or later is required; found ${process.version}.`);
  process.exit(1);
}

const { values } = parseArgs({ options: { strict: { type: "boolean" }, "lua-dir": { type: "string" } } });
const env = { ...process.env };
const luaDir = resolve(REPO_ROOT, values["lua-dir"] || ".cache/lua");
const hasLuaDir = existsSync(luaDir) && statSync(luaDir).isDirectory();
if (values["lua-dir"] && !hasLuaDir) {
  logger.error(`Lua tool directory does not exist: ${luaDir}`);
  process.exit(1);
}
if (hasLuaDir) {
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
  env[pathKey] = [luaDir, env[pathKey]].filter(Boolean).join(delimiter);
}

function testFiles(relativeDir) {
  return readdirSync(join(REPO_ROOT, relativeDir))
    .filter((name) => name.endsWith(".test.mjs"))
    .sort()
    .map((name) => join(relativeDir, name));
}

function run(command, args, { cwd = REPO_ROOT } = {}) {
  const result = execaSync(command, args, { cwd, env, stdio: "inherit", reject: false });
  if (result.failed && result.exitCode == null) {
    logger.error(`failed to start ${command}: ${result.shortMessage || result.message}`);
    process.exit(1);
  }
  if (result.exitCode !== 0) process.exit(result.exitCode || 1);
}

const step = (title) => logger.log(`\n== ${title}`);

const lua = findLua(env);
const compiler = findLuac51(env);
if (!lua && (values.strict || env.REQUIRE_LUA === "1")) {
  logger.error("LuaJIT or Lua 5.1 is required. Install it on PATH or select --lua-dir <directory>.");
  process.exit(1);
}
if (!compiler && (values.strict || env.LUAC51)) {
  logger.error("A native Lua 5.1 compiler is required. Install luac5.1 or set LUAC51 to its path.");
  process.exit(1);
}

// HTML5 uses stock Lua 5.1. LuaJIT accepts additional syntax.
if (compiler) {
  step("Defold Lua 5.1 syntax");
  const version = execaSync(compiler, ["-v"], { env, all: true }).all;
  if (!/^Lua 5\.1\./.test(version)) throw new Error(`Expected Lua 5.1, got ${version}`);
  for (const root of ["minigame", "example", "demo"]) {
    for (const file of listFiles(join(REPO_ROOT, root))) {
      if (/(^|\/)(build|\.internal|dist|node_modules)\//.test(file)) continue;
      if (/\.(lua|script|gui_script|render_script|editor_script)$/.test(file)) run(compiler, ["-p", join(root, file)]);
    }
  }
  run(compiler, ["-p", "hooks.editor_script"]);
}

step(`Test suite (Node.js ${process.version}${lua ? `, ${lua}` : ""})`);
run(process.execPath, ["--test", ...testFiles("test")]);

step("Generated files");
run(process.execPath, ["scripts/generate_wechat_api.mjs", "--check"]);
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
