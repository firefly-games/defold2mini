import { Command, Option } from "commander";
import { UsageError } from "../core/errors.mjs";
import { formatBytes } from "../core/meta.mjs";
import { prepareExportConfig } from "../exporter/config.mjs";
import { exportPreparedBundle } from "../exporter/exporter.mjs";
import { PLATFORM_NAMES, getPlatform } from "../platforms.mjs";
import { readExportProfile } from "./export_profiles.mjs";

function collectOption(value, previous) {
  return [...previous, value];
}

/**
 * Add the package options shared by export and build.
 * @param {Command} command Destination for flags and parsers.
 * @returns {Command} Same command for chaining.
 */
export function withExportOptions(command) {
  return command
    .option("--platform <name>", `Target platform: ${PLATFORM_NAMES.join(" | ")}`)
    .option("--config <file>", "Read export defaults for the selected platform from JSON")
    .option("--appid <id>", "App ID from the platform console (TikTok: the Client Key)")
    .option("--output <dir>", "Destination folder: empty, or one this tool exported before")
    .option("--name <text>", "Project name shown in the developer tool")
    .option("--lib-version <ver>", "WeChat base library version in project.config.json")
    .option("--orientation <mode>", "portrait | landscape | auto (default: auto)")
    .option("--heap-size <MB>", "Initial WebAssembly heap in MB")
    .option("--pixel-ratio <auto|n>", "Canvas backing scale; auto follows display.high_dpi")
    .option("--max-pixel-ratio <n>", "Upper bound for the automatic pixel ratio (default: 2)")
    .option("--engine-audio <mode>", "auto | on | off; auto keeps the engine mixer off on TikTok")
    .option("--persistence <mode>", "auto | fs | storage | off; where sys.save() data is kept")
    .option("--assets <dir>", "Copy a folder of loose files into the package as assets/")
    .option("--package-config <file>", "Assign loose files and content archives to packages")
    .option("--boot-layout <layout>", "WeChat: main or engine-subpackage (default)")
    .option("--subpackage <name>=<dir>", "Ship a folder as a subpackage; repeatable", collectOption, [])
    .option("--loading-text <text>", 'Text of the host loading indicator; "" disables it')
    .option("--engine-arg <arg>", "Extra engine argument; repeatable", collectOption, [])
    .option("--total-limit-mb <MB>", "Override the platform's total package limit")
    .option("--brotli-quality <n>", "Brotli compression quality (0–11, default: 11)")
    .option("--start-timeout-ms <ms>", "Startup timeout in milliseconds")
    .option("--diagnostics", "Collect a read-only runtime diagnostic snapshot for development")
    .option("--message-delivery <mode>", "Message delivery: polling (default) or native (WeChat)")
    .option("--require-notify", "Deprecated alias for --message-delivery native")
    .option("--no-diagnostics", "Disable runtime diagnostics, including a profile default")
    .option("--no-brotli", "Ship the engine binary uncompressed")
    .option("--force", "Replace exporter-owned files that were edited by hand")
    .option("--json", "Print the result as JSON");
}

/** "levels=res/levels" → { name: "levels", dir: "res/levels" }; the name ends at the first "=". */
function parseSubpackageSpecs(values) {
  return (values || []).map((value) => {
    const split = value.indexOf("=");
    if (split <= 0 || split === value.length - 1) {
      throw new UsageError(`--subpackage expects <name>=<dir>, got '${value}'`);
    }
    return { name: value.slice(0, split), dir: value.slice(split + 1) };
  });
}

/**
 * Translate Commander options to exporter options, overriding profile defaults explicitly.
 * @param {object} parsed Options from the export or build command.
 * @returns {object} Exporter options and any Bob archive selection from the profile.
 * @throws {UsageError | ExportError} An option or profile could not be read.
 */
export function toExportOptions(parsed) {
  if (parsed.requireNotify && parsed.messageDelivery) throw new UsageError("Choose only --message-delivery");
  const profile = readExportProfile(parsed.config, parsed.platform);
  const flags = {
    platform: parsed.platform,
    appId: parsed.appid,
    outputDir: parsed.output,
    name: parsed.name,
    libVersion: parsed.libVersion,
    orientation: parsed.orientation,
    heapSizeMb: parsed.heapSize,
    pixelRatio: parsed.pixelRatio,
    maxPixelRatio: parsed.maxPixelRatio,
    engineAudio: parsed.engineAudio,
    persistence: parsed.persistence,
    loadingText: parsed.loadingText,
    assetsDir: parsed.assets,
    packageConfig: parsed.packageConfig,
    bootLayout: parsed.bootLayout,
    subpackages: parseSubpackageSpecs(parsed.subpackage),
    engineArguments: parsed.engineArg,
    totalLimitMb: parsed.totalLimitMb,
    brotli: parsed.brotli !== false,
    brotliQuality: parsed.brotliQuality,
    startTimeoutMs: parsed.startTimeoutMs,
    diagnostics: parsed.diagnostics,
    messageDelivery: parsed.requireNotify ? "native" : parsed.messageDelivery,
    force: parsed.force === true,
  };
  return { ...profile, ...Object.fromEntries(Object.entries(flags).filter(([, value]) => value !== undefined)) };
}

/**
 * Configure the export command for an already built HTML5 bundle.
 * @param {object} options Logger shared with the CLI.
 * @returns {Command} Export action. Invalid options fail before publication.
 */
export function createExportCommand({ logger }) {
  return withExportOptions(new Command("export")
    .description("Convert a Defold HTML5 bundle")
    .addOption(new Option("--bob-root <path>", "Isolated editor.bob root for named archives").hideHelp())
    .requiredOption("--bundle <dir>", "HTML5 bundle folder, or Bob output containing one bundle"))
    .action((options) => {
      const bob = options.bobRoot ? { project: process.cwd(), root: options.bobRoot } : undefined;
      const result = exportPreparedBundle(prepareExportConfig(toExportOptions(options), bob), options.bundle);
      writeExportResult(result, options.json, logger);
    });
}

/**
 * Write the package report in the format requested by the command.
 * @param {object} result Published package report.
 * @param {boolean} json Emit one machine-readable value.
 * @param {object} logger Output sink.
 * @returns {void}
 */
export function writeExportResult(result, json, logger) {
  if (json) {
    const { outputDir, platform, orientation, sizes, warnings, report } = result;
    logger.log(JSON.stringify({ outputDir, platform, orientation, sizes, warnings, report }, null, 2));
  } else {
    printExportResult(result, logger);
  }
}

function printExportResult(result, logger) {
  const platform = getPlatform(result.platform);
  const { sizes, report } = result;
  logger.log(`Exported ${report.exeName} (Defold ${report.engineVersion || "unknown"}) for ${platform.displayName}`);
  logger.log(`  output          ${result.outputDir}`);
  logger.log(`  delivery        ${report.messageDelivery}`);
  if (platform.name === "wechat") logger.log(`  native notify   ${report.notifyAvailable ? "available" : "absent"}`);
  logger.log(`  orientation     ${result.orientation}`);
  logger.log(`  main package    ${formatBytes(sizes.main)} of ${formatBytes(sizes.limits.main)}`);
  logger.log(`  startup layout  ${report.bootLayout}; ${formatBytes(sizes.startup)} required`);
  logger.log(`  engine files    ${formatBytes(sizes.engineSubpackage || sizes.wasmPackaged + sizes.archive)}`
    + ` (engine ${formatBytes(sizes.wasmPackaged)} from ${formatBytes(sizes.wasm)}, archive ${formatBytes(sizes.archive)})`);
  for (const subpackage of report.subpackages) {
    logger.log(`  subpackage      ${subpackage.name}  ${formatBytes(subpackage.bytes)} in ${subpackage.files} files`);
  }
  logger.log(`  total           ${formatBytes(sizes.total)} of ${formatBytes(sizes.limits.total)}`);
  logger.log(`  html5.run       bridged to the minigame Lua module (ABI ${report.bridgeAbi}, schema ${report.runtimeSchema})`);
  for (const warning of result.warnings) logger.log(`  warning         ${warning}`);
  logger.log("");
  logger.log("Next steps:");
  if (platform.name === "tiktok") {
    logger.log(`  1. cd ${result.outputDir}`);
    logger.log("  2. ttmg init with the same Client Key, then ttmg dev");
  } else {
    logger.log(`  1. Open ${result.outputDir} in ${platform.devtool}`);
    logger.log("  2. Preview on a phone before you submit");
  }
  if (!report.engineInSupportMatrix) {
    logger.log("  No validation record for this engine build.");
    return;
  }
  const devtoolCompile = report.engineValidation.devtool[platform.name];
  const realDevice = report.engineValidation.realDevice[platform.name];
  if (devtoolCompile === "verified" && realDevice === "verified") {
    logger.log(`  Exports of this tool have run with ${platform.devtool} and on phones, iOS and Android.`);
    logger.log("  That was a test app: try your own game on a device before you submit.");
  } else if (devtoolCompile === "verified") {
    logger.log(`  Exports of this tool have run in the simulator of ${platform.devtool}, and on no phone yet;`);
    logger.log("  a real device is the acceptance gate.");
  } else {
    logger.log("  The export is checked by automated tests against a simulated host only;");
    logger.log("  the developer tool and a real device are the acceptance gates.");
  }
}
