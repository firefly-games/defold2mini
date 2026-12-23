/**
 * Command-line interface powered by `commander` and `consola`.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Command, CommanderError } from "commander";

import { ExportError, UsageError } from "./core/errors.mjs";
import { logger as defaultLogger } from "./core/logger.mjs";
import { formatBytes, loadSupportMatrix } from "./core/meta.mjs";
import { BobBuilder } from "./engine/bob_builder.mjs";
import { FEATURE_LABELS } from "./engine/wasm_scanner.mjs";
import { MiniGameExporter } from "./exporter/exporter.mjs";
import { PLATFORM_NAMES, getPlatform } from "./platforms.mjs";

const DASH_VALUE_FLAGS = new Set(["--engine-arg"]);

function collectOption(value, previous) {
  return [...previous, value];
}

/**
 * Joins `--engine-arg <value>` into `--engine-arg=<value>` so forwarded engine
 * flags beginning with `-` are not interpreted as CLI options by Commander.
 */
function packDashValues(argv, flags) {
  const packed = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (flags.has(token) && index + 1 < argv.length) {
      packed.push(`${token}=${argv[index + 1]}`);
      index += 1;
      continue;
    }
    packed.push(token);
  }
  return packed;
}

function createProgram() {
  const program = new Command();
  program
    .name("defold-minigame")
    .description("Export a Defold HTML5 bundle as a WeChat, Douyin, or TikTok mini game")
    .usage("<command> [options]")
    .argument("[command]", "export | build | inspect")
    .helpOption(false)
    .option("-h, --help", "Show help")
    .option("-v, --version", "Print the tool version")
    .option("--bundle <dir>", "(export, inspect) Folder that contains dmloader.js")
    .option("--project <dir>", "(build) Folder that contains game.project")
    .option("--bob <path>", "(build) bob.jar or Defold editor's packages/defold-<sha>.jar")
    .option("--java <path>", "(build) java executable to run bob.jar with (default: java)")
    .option("--variant <name>", "(build) release | debug (default: release)")
    .option("--platform <name>", `Target platform: ${PLATFORM_NAMES.join(" | ")}`)
    .option("--appid <id>", "App ID from the platform console (TikTok: the Client Key)")
    .option("--output <dir>", "Destination folder: empty, or one this tool exported before")
    .option("--name <text>", "Project name shown in the developer tool")
    .option("--lib-version <ver>", "(export, build) WeChat base library version in project.config.json")
    .option("--orientation <mode>", "portrait | landscape | auto (default: auto)")
    .option("--heap-size <MB>", "Initial WebAssembly heap in MB")
    .option("--pixel-ratio <auto|n>", "Canvas backing scale; auto follows display.high_dpi")
    .option("--max-pixel-ratio <n>", "Upper bound for the automatic pixel ratio (default: 2)")
    .option("--engine-audio <mode>", "auto | on | off; auto keeps the engine mixer off on TikTok")
    .option("--persistence <mode>", "auto | fs | storage | off; where sys.save() data is kept")
    .option("--assets <dir>", "Copy a folder of loose files into the package as assets/")
    .option("--package-config <file>", "Assign loose files and content archives to packages")
    .option("--boot-layout <layout>", "WeChat: main or engine-subpackage (default)")
    .option("--all-packages", "Build Defold 1.14.2 Base and named content archives")
    .option("--settings <file>", "Apply a Bob game.project settings overlay for build")
    .option("--subpackage <name>=<dir>", "Ship a folder as a subpackage; repeatable", collectOption, [])
    .option("--loading-text <text>", 'Text of the host loading indicator; "" disables it')
    .option("--engine-arg <arg>", "Extra engine argument; repeatable", collectOption, [])
    .option("--total-limit-mb <MB>", "Override the platform's total package limit")
    .option("--brotli-quality <n>", "Brotli compression quality (0–11, default: 11)")
    .option("--start-timeout-ms <ms>", "Startup timeout in milliseconds")
    .option("--no-brotli", "Ship the engine binary uncompressed")
    .option("--force", "Replace exporter-owned files that were edited by hand")
    .option("--json", "Print the result as JSON")
    .addHelpText("after", [
      "",
      "Commands:",
      "  export     Convert an HTML5 bundle written by Defold (Project > Bundle > HTML5 Application).",
      "  build      Run bob.jar on a Defold project first, then export the bundle it produced.",
      "  inspect    Report what a bundle contains and whether it can be exported. Writes nothing.",
      "",
      "Examples:",
      "  defold-minigame export  --bundle <dir> --platform <name> --appid <id> --output <dir>",
      "  defold-minigame build   --project <dir> --bob <bob.jar|defold-<sha>.jar> --platform <name> --appid <id> --output <dir>",
      "  defold-minigame inspect --bundle <dir>",
    ].join("\n"))
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });

  return program;
}

function mapCommanderError(error) {
  if (!(error instanceof CommanderError)) return error;
  if (error.code === "commander.unknownOption") {
    const match = /unknown option '([^']+)'/i.exec(error.message);
    return new UsageError(`unknown option ${match ? match[1] : error.message}`);
  }
  if (error.code === "commander.optionMissingArgument") {
    const match = /option '([^'\s]+)/i.exec(error.message);
    return new UsageError(`${match ? match[1] : "option"} needs a value`);
  }
  return new UsageError(error.message.replace(/^error:\s*/i, ""));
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

function toExportOptions(parsed, bundleDir) {
  const pixelRatio = parsed.pixelRatio;
  return {
    bundleDir,
    platform: parsed.platform,
    appId: parsed.appid,
    outputDir: parsed.output,
    name: parsed.name,
    libVersion: parsed.libVersion,
    orientation: parsed.orientation,
    heapSizeMb: parsed.heapSize,
    pixelRatio: pixelRatio === undefined || pixelRatio === "auto" ? pixelRatio : Number(pixelRatio),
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
    brotliQuality: parsed.brotliQuality === undefined ? undefined : Number(parsed.brotliQuality),
    startTimeoutMs: parsed.startTimeoutMs,
    force: parsed.force === true,
  };
}

export class CliRunner {
  #exporter;
  #bobBuilder;
  #logger;

  constructor({
    exporter = new MiniGameExporter(),
    bobBuilder = new BobBuilder(),
    logger = defaultLogger,
  } = {}) {
    this.#exporter = exporter;
    this.#bobBuilder = bobBuilder;
    this.#logger = logger;
  }

  parse(argv) {
    const program = createProgram();
    try {
      program.parse(packDashValues(argv, DASH_VALUE_FLAGS), { from: "user" });
    } catch (error) {
      throw mapCommanderError(error);
    }
    return {
      command: program.args[0] || null,
      positional: program.args,
      options: program.opts(),
      helpText: program.helpInformation(),
    };
  }

  run(argv, { spawn } = {}) {
    let parsed;
    try {
      parsed = this.parse(argv);
    } catch (error) {
      this.#logger.error(`error: ${error.message}`);
      this.#logger.error("Run defold-minigame --help for usage.");
      return 2;
    }

    const { command, positional, options, helpText } = parsed;
    if (options.version) {
      this.#logger.log(loadSupportMatrix().toolVersion);
      return 0;
    }
    if (options.help || positional.length === 0) {
      this.#logger.log(helpText);
      return positional.length === 0 && !options.help ? 2 : 0;
    }

    let temporary = null;
    try {
      if (command === "inspect") {
        if (!options.bundle) throw new UsageError("inspect needs --bundle <dir>");
        const inspection = this.#exporter.inspect(options.bundle);
        if (options.json) {
          const { bundle, scan, policy, engineRecord } = inspection;
          this.#logger.log(JSON.stringify({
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
            bridgeAbi: inspection.bridgeAbi, runtimeSchema: inspection.runtimeSchema,
            engineModule: inspection.engineModule,
          }, null, 2));
        } else {
          this.#printInspection(inspection);
        }
        return inspection.policy.ok ? 0 : 1;
      }

      if (command === "export" || command === "build") {
        let bundleDir = options.bundle;
        if (command === "build") {
          if (!options.project) throw new UsageError("build needs --project <dir>");
          if (!options.bob) throw new UsageError("build needs --bob <path to bob.jar or defold-<sha>.jar>");
          temporary = mkdtempSync(join(tmpdir(), "defold-minigame-bundle-"));
          bundleDir = this.#bobBuilder.build({
            projectDir: options.project,
            bobJar: options.bob,
            java: options.java,
            variant: options.variant,
            extraArguments: [
              ...(options.settings ? ["--settings", resolve(options.settings)] : []),
              ...(options.allPackages ? ["--all-packages"] : []),
            ],
            bundleOutput: temporary,
            spawn,
            logger: this.#logger,
          });
        } else if (!bundleDir) {
          throw new UsageError("export needs --bundle <dir>");
        }
        const result = this.#exporter.export(toExportOptions(options, bundleDir));
        if (options.json) {
          this.#logger.log(JSON.stringify({
            outputDir: result.outputDir,
            platform: result.platform,
            orientation: result.orientation,
            sizes: result.sizes,
            warnings: result.warnings,
            report: result.report,
          }, null, 2));
        } else {
          this.#printExportResult(result);
        }
        return 0;
      }

      throw new UsageError(`unknown command '${command}'`);
    } catch (error) {
      if (error instanceof UsageError) {
        this.#logger.error(`error: ${error.message}`);
        this.#logger.error("Run defold-minigame --help for usage.");
        return 2;
      }
      if (error instanceof ExportError) {
        this.#logger.error(`error: ${error.message}`);
        if (error.hint) this.#logger.error(`hint: ${error.hint}`);
        return 1;
      }
      throw error;
    } finally {
      if (temporary) rmSync(temporary, { recursive: true, force: true });
    }
  }

  #printExportResult(result) {
    const platform = getPlatform(result.platform);
    const { sizes, report } = result;
    this.#logger.log(`Exported ${report.exeName} (Defold ${report.engineVersion || "unknown"}) for ${platform.displayName}`);
    this.#logger.log(`  output          ${result.outputDir}`);
    this.#logger.log(`  orientation     ${result.orientation}`);
    this.#logger.log(`  main package    ${formatBytes(sizes.main)} of ${formatBytes(sizes.limits.main)}`);
    this.#logger.log(`  startup layout  ${report.bootLayout}; ${formatBytes(sizes.startup)} required`);
    this.#logger.log(`  engine files    ${formatBytes(sizes.engineSubpackage || sizes.wasmPackaged + sizes.archive)}`
      + ` (engine ${formatBytes(sizes.wasmPackaged)} from ${formatBytes(sizes.wasm)}, archive ${formatBytes(sizes.archive)})`);
    for (const subpackage of report.subpackages) {
      this.#logger.log(`  subpackage      ${subpackage.name}  ${formatBytes(subpackage.bytes)} in ${subpackage.files} files`);
    }
    this.#logger.log(`  total           ${formatBytes(sizes.total)} of ${formatBytes(sizes.limits.total)}`);
    this.#logger.log(`  html5.run       bridged to the minigame Lua module (ABI ${report.bridgeAbi}, schema ${report.runtimeSchema})`);
    for (const warning of result.warnings) this.#logger.log(`  warning         ${warning}`);
    this.#logger.log("");
    this.#logger.log("Next steps:");
    if (platform.name === "tiktok") {
      this.#logger.log(`  1. cd ${result.outputDir}`);
      this.#logger.log("  2. ttmg init with the same Client Key, then ttmg dev");
    } else {
      this.#logger.log(`  1. Open ${result.outputDir} in ${platform.devtool}`);
      this.#logger.log("  2. Preview on a phone before you submit");
    }
    if (!report.engineInSupportMatrix) {
      this.#logger.log("  No validation record for this engine SHA.");
      return;
    }
    const { devtoolCompile, realDevice } = platform.validation;
    if (devtoolCompile === "verified" && realDevice === "verified") {
      this.#logger.log(`  Exports of this tool have run with ${platform.devtool} and on phones, iOS and Android.`);
      this.#logger.log("  That was a test app: try your own game on a device before you submit.");
    } else if (devtoolCompile === "verified") {
      this.#logger.log(`  Exports of this tool have run in the simulator of ${platform.devtool}, and on no phone yet;`);
      this.#logger.log("  a real device is the acceptance gate.");
    } else {
      this.#logger.log("  The export is checked by automated tests against a simulated host only;");
      this.#logger.log("  the developer tool and a real device are the acceptance gates.");
    }
  }

  #printInspection(inspection) {
    const { bundle, scan, policy, engineRecord } = inspection;
    const used = Object.keys(scan.features).filter((name) => scan.features[name]);
    this.#logger.log(`Bundle          ${bundle.directory}`);
    this.#logger.log(`Executable      ${bundle.exeName}`);
    this.#logger.log(`Defold          ${bundle.dmloader.engineVersion || "unknown"} (${bundle.dmloader.engineSdkSha1 || "unknown sdk"})`);
    this.#logger.log(`Bridge          ABI ${inspection.bridgeAbi}, runtime schema ${inspection.runtimeSchema}`);
    this.#logger.log(`Support matrix  ${engineRecord ? "listed" : "not listed"}`);
    this.#logger.log(`Engine binary   ${formatBytes(bundle.wasm.length)}, ${scan.functions.defined} functions`);
    this.#logger.log(`Engine glue     ${formatBytes(Buffer.byteLength(bundle.glueText, "utf8"))}`);
    this.#logger.log(`Game archive    ${formatBytes(bundle.archive.totalSize)} in ${bundle.archive.files.length} files`);
    this.#logger.log(`Heap            ${bundle.dmloader.heapSizeBytes ? formatBytes(bundle.dmloader.heapSizeBytes) : "unknown"}`);
    this.#logger.log(`High DPI        ${bundle.dmloader.highDpi ? "on" : "off"}`);
    this.#logger.log(`Wasm features   ${used.length ? used.map((name) => FEATURE_LABELS[name] || name).join("; ") : "none beyond the MVP"}`);
    this.#logger.log(`Threaded build  ${bundle.hasThreadedVariant ? "present (ignored)" : "absent"}`);
    if (policy.ok) this.#logger.log("Result          exportable");
    else for (const error of policy.errors) this.#logger.log(`Blocked         ${error}`);
    for (const warning of policy.warnings) this.#logger.log(`Warning         ${warning}`);
  }
}

export function main(argv, options = {}) {
  const runner = new CliRunner({ logger: options.logger || defaultLogger });
  return runner.run(argv, { spawn: options.spawn });
}
