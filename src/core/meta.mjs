/**
 * Repository metadata, hashing, formatting, and module entry helpers.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import bytes from "bytes";

/** Repository root: two levels above src/core/. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function sha1(data) {
  return createHash("sha1").update(data).digest("hex");
}

export function formatBytes(value) {
  if (value < 1024) return bytes.format(value, { unit: "B", unitSeparator: " " });
  if (value < 1024 * 1024) return bytes.format(value, { unit: "KB", decimalPlaces: 1, fixedDecimals: true, unitSeparator: " " });
  return bytes.format(value, { unit: "MB", decimalPlaces: 2, fixedDecimals: true, unitSeparator: " " });
}

export function formatMegabytes(value) {
  return bytes.format(value, { unit: "MB", decimalPlaces: 1, unitSeparator: " " });
}

/** Converts package.json's repository field into a browsable HTTPS URL. */
export function repositoryUrl(pkg) {
  const raw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository && pkg.repository.url;
  if (!raw) throw new Error("package.json has no repository field; the site links to the repository");
  return raw.replace(/^git\+/, "").replace(/\.git$/, "");
}

let cachedPackage = null;
export function loadPackageJson() {
  if (!cachedPackage) cachedPackage = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  return cachedPackage;
}

export function getRepositoryUrl() {
  return repositoryUrl(loadPackageJson());
}

let cachedMatrix = null;
export function loadSupportMatrix() {
  if (!cachedMatrix) cachedMatrix = JSON.parse(readFileSync(join(REPO_ROOT, "support-matrix.json"), "utf8"));
  return cachedMatrix;
}

/** True when `moduleUrl` (`import.meta.url`) is the file executed directly by Node. */
export function isMainModule(moduleUrl) {
  return Boolean(process.argv[1]) && moduleUrl === pathToFileURL(resolve(process.argv[1])).href;
}
