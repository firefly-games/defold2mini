import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { findLua, findLuac51 } from "../scripts/lib/lua_tools.mjs";
import { makeWorkspace } from "./helpers/workspace.mjs";

test("Lua tool discovery rejects newer interpreters and non-5.1 compilers", (t) => {
  const { root } = makeWorkspace(t);
  const windows = process.platform === "win32";
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
  env[pathKey] = root;
  delete env.LUAC51;
  const tool = (name, version) => {
    const path = join(root, name + (windows ? ".cmd" : ""));
    writeFileSync(path, windows ? `@echo ${version}\r\n` : `#!/bin/sh\necho '${version}'\n`);
    chmodSync(path, 0o755);
    return path;
  };
  tool("lua", "Lua 5.4.8");
  tool("luac", "Lua 5.4.8");
  assert.equal(findLua(env), "");
  assert.equal(findLuac51(env), "");
  tool("lua5.1", "Lua 5.1.4");
  tool("luac5.1", "Lua 5.1.4");
  assert.equal(findLua(env), "lua5.1");
  assert.equal(findLuac51(env), "luac5.1");
  env.LUAC51 = tool("wrong-compiler", "LuaJIT 2.1.0");
  assert.equal(findLuac51(env), "", "an invalid explicit compiler never falls back silently");
});
