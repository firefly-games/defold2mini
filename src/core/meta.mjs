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

/**
 * @param {string|Uint8Array} data Exact manifest input.
 * @returns {string} Lowercase hexadecimal digest.
 */
export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * @param {string|Uint8Array} data Exact archive input.
 * @returns {string} Lowercase hexadecimal digest.
 */
export function sha1(data) {
  return createHash("sha1").update(data).digest("hex");
}

/**
 * @param {number} value Byte count.
 * @returns {string} Size scaled to B, KB or MB.
 */
export function formatBytes(value) {
  if (value < 1024) return bytes.format(value, { unit: "B", unitSeparator: " " });
  if (value < 1024 * 1024) return bytes.format(value, { unit: "KB", decimalPlaces: 1, fixedDecimals: true, unitSeparator: " " });
  return bytes.format(value, { unit: "MB", decimalPlaces: 2, fixedDecimals: true, unitSeparator: " " });
}

/**
 * @param {number} value Byte count.
 * @returns {string} Size reported in MB.
 */
export function formatMegabytes(value) {
  return bytes.format(value, { unit: "MB", decimalPlaces: 1, unitSeparator: " " });
}

/**
 * Converts package.json's repository field into a browsable HTTPS URL.
 * @param {object} pkg Package metadata.
 * @returns {string} Repository link without Git transport markers.
 */
export function repositoryUrl(pkg) {
  const raw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository && pkg.repository.url;
  if (!raw) throw new Error("package.json has no repository field; the site links to the repository");
  return raw.replace(/^git\+/, "").replace(/\.git$/, "");
}

let cachedPackage = null;
/**
 * @returns {object} Cached package metadata shared by callers.
 */
export function loadPackageJson() {
  if (!cachedPackage) cachedPackage = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  return cachedPackage;
}

/**
 * @returns {string} Browser link from the installed package metadata.
 */
export function getRepositoryUrl() {
  return repositoryUrl(loadPackageJson());
}

let cachedMatrix = null;
/**
 * @returns {object} Shared target limits and verification records. Treat as read-only.
 */
export function loadSupportMatrix() {
  if (!cachedMatrix) cachedMatrix = JSON.parse(readFileSync(join(REPO_ROOT, "support-matrix.json"), "utf8"));
  return cachedMatrix;
}

/**
 * True when `moduleUrl` (`import.meta.url`) is the file executed directly by Node.
 * @param {string} moduleUrl URL of the calling module.
 * @returns {boolean} Whether to run the script entry point.
 */
export function isMainModule(moduleUrl) {
  return Boolean(process.argv[1]) && moduleUrl === pathToFileURL(resolve(process.argv[1])).href;
}
