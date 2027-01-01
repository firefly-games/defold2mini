import { Command } from "commander";
import { formatBytes } from "../core/meta.mjs";
import { FEATURE_LABELS } from "../engine/wasm_scanner.mjs";
import { inspectBundle } from "../exporter/exporter.mjs";

/**
 * Configure read-only bundle diagnostics, including a failure code for a blocked build.
 * @param {object} options Report logger and exit code sink.
 * @returns {Command} Inspection action.
 */
export function createInspectCommand({ logger, finish }) {
  return new Command("inspect")
    .description("Check a Defold HTML5 bundle without writing files")
    .requiredOption("--bundle <dir>", "Folder that contains dmloader.js")
    .option("--json", "Print the result as JSON")
    .action((options) => {
      const inspection = inspectBundle(options.bundle);
      if (options.json) {
        const { bundle, scan, policy, engineRecord } = inspection;
        logger.log(JSON.stringify({
          exeName: bundle.exeName,
          dmloader: bundle.dmloader,
          archive: bundle.archive.files.map(({ name, size }) => ({ name, size })),
          wasm: {
            size: bundle.wasm.length,
            features: scan.features,
            blocking: scan.blocking,
            memory: scan.memory,
            functions: scan.functions,
          },
          policy,
          inSupportMatrix: engineRecord !== null,
          notifyAvailable: inspection.notifyAvailable,
          bridgeAbi: inspection.bridgeAbi, runtimeSchema: inspection.runtimeSchema,
          engineModule: inspection.engineModule,
        }, null, 2));
      } else {
        printInspection(inspection, logger);
      }
      finish(inspection.policy.ok ? 0 : 1);
    });
}

function printInspection(inspection, logger) {
  const { bundle, scan, policy, engineRecord } = inspection;
  const used = Object.keys(scan.features).filter((name) => scan.features[name]);
  logger.log(`Bundle          ${bundle.directory}`);
  logger.log(`Executable      ${bundle.exeName}`);
  logger.log(`Defold          ${bundle.dmloader.engineVersion || "unknown"} (${bundle.dmloader.engineSdkSha1 || "unknown sdk"})`);
  logger.log(`Bridge          ABI ${inspection.bridgeAbi}, runtime schema ${inspection.runtimeSchema}`);
  logger.log(`Support matrix  ${engineRecord ? "listed" : "not listed"}`);
  logger.log(`Native notify   ${inspection.notifyAvailable ? "available" : "absent"}`);
  logger.log(`Engine binary   ${formatBytes(bundle.wasm.length)}, ${scan.functions.defined} functions`);
  logger.log(`Engine glue     ${formatBytes(Buffer.byteLength(bundle.glueText, "utf8"))}`);
  logger.log(`Game archive    ${formatBytes(bundle.archive.totalSize)} in ${bundle.archive.files.length} files`);
  logger.log(`Heap            ${bundle.dmloader.heapSizeBytes ? formatBytes(bundle.dmloader.heapSizeBytes) : "unknown"}`);
  logger.log(`High DPI        ${bundle.dmloader.highDpi ? "on" : "off"}`);
  logger.log(`Wasm features   ${used.length ? used.map((name) => FEATURE_LABELS[name] || name).join("; ") : "none beyond the MVP"}`);
  logger.log(`Threaded build  ${bundle.hasThreadedVariant ? "present (ignored)" : "absent"}`);
  if (policy.ok) logger.log("Result          exportable");
  else for (const error of policy.errors) logger.log(`Blocked         ${error}`);
  for (const warning of policy.warnings) logger.log(`Warning         ${warning}`);
}
