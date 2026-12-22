#!/usr/bin/env bash
# Runs the full verification suite via scripts/check.mjs (run `npm install` first).
# Set REQUIRE_LUA=1 to fail when no LuaJIT or Lua 5.1 interpreter is on the PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
exec node scripts/check.mjs "$@"
