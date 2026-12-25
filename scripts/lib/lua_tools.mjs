import { execaSync } from "execa";

function findTool(candidates, versionPattern, env) {
  for (const command of candidates) {
    const probe = execaSync(command, ["-v"], { env, all: true, reject: false });
    if (!probe.failed && probe.exitCode === 0 && versionPattern.test(probe.all.trim())) return command;
  }
  return "";
}

/** Use native Lua 5.1 semantics; a successful Lua 5.2+ executable is not a compatible test runner. */
export function findLua(env = process.env) {
  return findTool(["luajit", "lua5.1", "lua"], /^(?:LuaJIT 2\.|Lua 5\.1\.)/, env);
}

/** An explicit compiler override must also pass the native Lua 5.1 version check. */
export function findLuac51(env = process.env) {
  return findTool(env.LUAC51 ? [env.LUAC51] : ["luac5.1", "luac51", "luac"], /^Lua 5\.1\./, env);
}
