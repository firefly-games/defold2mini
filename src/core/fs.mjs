/**
 * Cross-platform file-system helpers backed by Node.js >= 20 built-ins.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { REPO_ROOT } from "./meta.mjs";

/**
 * Reads a UTF-8 text file with line endings normalized to LF.
 * @param {string} path UTF-8 source file.
 * @returns {string} Text with CRLF normalized to LF.
 */
export function readText(path) {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

/**
 * Reads a UTF-8 text file relative to the repository root, normalized to LF.
 * @param {string} relativePath Source path relative to the installed package.
 * @returns {string} UTF-8 text with normalized newlines.
 */
export function readRepoText(relativePath) {
  return readText(join(REPO_ROOT, relativePath));
}

/**
 * @param {string} path UTF-8 JSON document.
 * @returns {*} Parsed data. Syntax and read errors propagate.
 */
export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * @param {string} path Directory to prepare including missing parents.
 * @returns {void}
 */
export function ensureDirectory(path) {
  mkdirSync(path, { recursive: true });
}

/**
 * @param {string} path Path to inspect.
 * @returns {boolean} False for unreadable or missing directories.
 */
export function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch (_) { return false; }
}

/**
 * @param {string} path Path to inspect.
 * @returns {boolean} False for unreadable or missing files.
 */
export function isFile(path) {
  try { return statSync(path).isFile(); } catch (_) { return false; }
}

/**
 * Lists every file below `root` as a POSIX-style relative path, sorted.
 * @param {string} root Tree to enumerate recursively.
 * @returns {string[]} Sorted relative paths, empty if the root is missing.
 */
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

/**
 * True when `child` is `parent` or lies inside it.
 * @param {string} parent Reference directory.
 * @param {string} child Candidate path.
 * @returns {boolean} Includes the directory itself. Does not resolve symbolic links.
 */
export function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
