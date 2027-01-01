/**
 * Computes package sizes by partition (main, engine subpackage, named
 * subpackages, total) and enforces platform size limits.
 */

import { ExportError } from "../core/errors.mjs";
import { formatBytes } from "../core/meta.mjs";
import { ENGINE_SUBPACKAGE } from "./package_layout.mjs";

/**
 * @param {object} tree Assembled package with compressed payloads.
 * @param {object} context Engine, source bundle and resolved platform configuration.
 * @returns {object} Byte counts before retained project files are added.
 */
export function measurePackage(tree, { config, bundle, engineModule }) {
  let mainBytes = 0;
  let engineBytes = 0;
  let totalBytes = 0;
  const subpackageBytes = new Map(config.subpackages.map((subpackage) => [subpackage.name, 0]));

  for (const [path, content] of tree.files) {
    const size = typeof content === "string" ? Buffer.byteLength(content, "utf8") : content.length;
    const slash = path.indexOf("/");
    const top = slash === -1 ? null : path.slice(0, slash);
    totalBytes += size;
    if (top === ENGINE_SUBPACKAGE) engineBytes += size;
    else if (subpackageBytes.has(top)) subpackageBytes.set(top, subpackageBytes.get(top) + size);
    else mainBytes += size;
  }
  for (const entry of tree.subpackageReport) entry.bytes = subpackageBytes.get(entry.name);

  return {
    main: mainBytes,
    startup: mainBytes + engineBytes,
    engineSubpackage: engineBytes,
    subpackages: Object.fromEntries(subpackageBytes),
    total: totalBytes,
    wasm: bundle.wasm.length,
    wasmPackaged: tree.wasmData.length,
    archive: bundle.archive.totalSize,
    engineModule: engineModule.report.bytes,
    limits: { main: config.platform.limits.main, total: config.totalLimit },
  };
}

/**
 * @param {object} sizes Measured package bytes.
 * @param {object} config Effective platform limits.
 * @param {number} [sidecarBytes] Retained files counted toward both budgets.
 * @returns {void}
 * @throws {ExportError} Main or total size exceeds its budget.
 */
export function enforcePackageLimits(sizes, config, sidecarBytes = 0) {
  const { platform } = config;
  const sidecarHint = sidecarBytes > 0
    ? ` The estimate includes ${formatBytes(sidecarBytes)} of retained main-package files.`
    : "";
  if (sizes.main + sidecarBytes > platform.limits.main) {
    throw new ExportError(
      `the main package is ${formatBytes(sizes.main + sidecarBytes)}, above the ${formatBytes(platform.limits.main)} limit of ${platform.displayName}`,
      { hint: `Reduce the startup archive or main package assets, or use --boot-layout engine-subpackage.${sidecarHint}` },
    );
  }
  if (sizes.total + sidecarBytes > config.totalLimit) {
    throw new ExportError(
      `the package is ${formatBytes(sizes.total + sidecarBytes)}, above the ${formatBytes(config.totalLimit)} limit of ${platform.displayName}`,
      { hint: `Reduce the archive or subpackages, or set the appropriate --total-limit-mb.${sidecarHint}` },
    );
  }
}
