/**
 * Cross-platform file-system helpers backed by Node.js >= 20 built-ins.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { REPO_ROOT } from "./meta.mjs";

/** Reads a UTF-8 text file with line endings normalized to LF. */
export function readText(path) {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

/** Reads a UTF-8 text file relative to the repository root, normalized to LF. */
export function readRepoText(relativePath) {
  return readText(join(REPO_ROOT, relativePath));
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function ensureDirectory(path) {
  mkdirSync(path, { recursive: true });
}

export function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch (_) { return false; }
}

export function isFile(path) {
  try { return statSync(path).isFile(); } catch (_) { return false; }
}

/** Lists every file below `root` as a POSIX-style relative path, sorted. */
export function listFiles(root) {
  if (!existsSync(root)) return [];

  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    const parent = entry.parentPath ?? entry.path ?? root;
    files.push(relative(root, join(parent, entry.name)).split(sep).join("/"));
  }
  
  return files.sort();
}

/** True when `child` is `parent` or lies inside it. */
export function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
