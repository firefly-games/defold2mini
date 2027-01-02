/**
 * Validates and normalizes CLI and
 * programmatic options, package-config manifests (via `zod`), and subpackage entries.
 */

import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import { z } from "zod";
import { wechatFeatures } from "./wechat_features.mjs";

import { ExportError } from "../core/errors.mjs";
import { isDirectory, isFile, isInside } from "../core/fs.mjs";
import { ASSETS_DIRECTORY, ENGINE_SUBPACKAGE, MAIN_BOOT_DIRECTORY, MANIFEST_NAME, PROJECT_FILES } from "./package_layout.mjs";
import { getPlatform } from "../platforms.mjs";
import { locateBundle } from "../engine/bundle_reader.mjs";

const SUBPACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const RESERVED_NAMES = new Set([
  "opendatacontext",
  ENGINE_SUBPACKAGE, MAIN_BOOT_DIRECTORY, ASSETS_DIRECTORY, "js", "game.js", "game.json", "adapter.js",
  ...PROJECT_FILES, MANIFEST_NAME,
].map((name) => name.toLowerCase()));

const ORIENTATIONS = new Set(["portrait", "landscape", "auto"]);
const ENGINE_AUDIO = new Set(["auto", "on", "off"]);
const PERSISTENCE = new Set(["auto", "fs", "storage", "off"]);
const LIB_VERSION = /^(?:latest|\d+\.\d+\.\d+)$/;

const mainEntrySchema = z.strictObject({
  from: z.string().min(1),
  to: z.string().refine(
    (dest) => dest.startsWith("assets/") && dest.split("/").every((part) => /^[\w.-]+$/.test(part) && !part.startsWith(".")),
  ),
});

const subpackageEntrySchema = z.strictObject({
  from: z.string().min(1).optional(),
  texts: z.array(z.string()).optional(),
  archive: z.string().min(1).optional(),
  prefetch: z.enum(["manual", "after-first-playable"]).optional(),
});

const packageConfigSchema = z.strictObject({
  main: z.array(mainEntrySchema).optional(),
  subpackages: z.record(z.string(), subpackageEntrySchema).optional(),
});

function parsePackageConfig(file, outputDir) {
  if (!file) return { main: [], subpackages: [] };

  const path = resolve(file);
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ExportError(`cannot read package config ${path}: ${error.message}`);
  }

  const parsed = packageConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue && issue.path[0] === "main") {
      throw new ExportError("main entries require a from path and a destination under assets/");
    }
    if (issue && issue.path[0] === "subpackages" && typeof issue.path[1] === "string") {
      throw new ExportError(`invalid package config for subpackage '${issue.path[1]}'`);
    }
    throw new ExportError("package config must contain a main array and/or a subpackages object");
  }

  const config = parsed.data;
  const main = (config.main || []).map((entry) => {
    const from = resolve(dirname(path), entry.from);
    if (isInside(from, outputDir) || isInside(outputDir, from) || (!isFile(from) && !isDirectory(from))) {
      throw new ExportError(`invalid main package source: ${from}`);
    }
    return { from, to: entry.to };
  });

  const subpackages = Object.entries(config.subpackages || {}).map(([name, entry]) => ({
    name,
    texts: entry.texts,
    dir: entry.from && resolve(dirname(path), entry.from),
    archive: entry.archive && resolve(dirname(path), entry.archive),
    prefetch: entry.prefetch === "after-first-playable",
  }));
  return { main, subpackages };
}

function normaliseSubpackages(requested, outputDir, bob) {
  if (requested === undefined || requested === null) return [];
  if (!Array.isArray(requested)) throw new ExportError("subpackages must be a list of { name, dir }");
  
  const subpackages = [];
  const seen = new Set();
  for (const entry of requested) {
    const name = String(entry && entry.name !== undefined && entry.name !== null ? entry.name : "");
    if (RESERVED_NAMES.has(name.toLowerCase())) {
      throw new ExportError(
        `the subpackage name '${name}' is used by the export itself`,
        { hint: "Choose another name; the folder of that name in the package holds the engine or the runtime." },
      );
    }
    if (!SUBPACKAGE_NAME.test(name)) {
      throw new ExportError(
        `'${name}' is not a usable subpackage name`,
        { hint: "Start with a letter and use only letters, digits, '-' and '_' (32 characters at most)." },
      );
    }
    if (seen.has(name.toLowerCase())) throw new ExportError(`the subpackage '${name}' is declared twice`);
    seen.add(name.toLowerCase());

    if (!entry.dir && !entry.archive) throw new ExportError(`the subpackage '${name}' needs a folder or ZIP archive`);
    const dir = entry.dir && resolve(String(entry.dir));
    const source = entry.archive && resolve(String(entry.archive));
    // Bob writes named archives relative to its own root. Never pick up a ZIP
    // from a previous stock build when the current build is staged elsewhere.
    const generated = source && bob && isInside(resolve(bob.project, "build/packages"), source);
    const archive = generated ? resolve(bob.root, relative(bob.project, source)) : source;
    if (dir && !isDirectory(dir)) throw new ExportError(`the folder of subpackage '${name}' does not exist: ${dir}`);
    if (archive && ((!generated && !isFile(archive)) || !archive.toLowerCase().endsWith(".zip"))) {
      throw new ExportError(`the subpackage '${name}' needs an existing .zip archive: ${archive}`);
    }
    if ([dir, source, archive].some((path) => path && (isInside(path, outputDir) || isInside(outputDir, path)))) {
      throw new ExportError(`the output directory and the folder of subpackage '${name}' must not contain one another`);
    }
    const texts = entry.texts === undefined ? [] : entry.texts;
    if (!Array.isArray(texts) || new Set(texts).size !== texts.length ||
        texts.some((key) => typeof key !== "string" || !SUBPACKAGE_NAME.test(key))) {
      throw new ExportError("invalid text asset declaration for " + name);
    }
    subpackages.push({ name, dir, archive, texts, prefetch: entry.prefetch === true });
  }
  return subpackages;
}

/**
 * @param {string} orientation Explicit orientation or auto.
 * @param {object} dmloader Embedded display dimensions.
 * @returns {string} Defaults to portrait if auto lacks dimensions.
 */
export function resolveOrientation(orientation, dmloader) {
  if (orientation !== "auto") return orientation;
  const { displayWidth, displayHeight } = dmloader;
  return displayWidth && displayHeight && displayWidth > displayHeight ? "landscape" : "portrait";
}

/**
 * Validate package options before build or export. The bundle directory is bound later.
 * @param {object} options CLI or programmatic input.
 * @param {{project:string,root:string}} [bob] Original and actual Bob roots for an all-packages build.
 * @returns {object} Frozen settings for the selected target.
 * @throws {ExportError} Invalid export options.
 */
export function prepareExportConfig(options, bob) {
  if (!options || typeof options !== "object") throw new ExportError("export options are required");
  const platform = getPlatform(options.platform);

  if (!options.outputDir) throw new ExportError("the output directory is required (--output)");
  const outputDir = resolve(String(options.outputDir));

  const appId = String(options.appId || "").trim();
  if (appId === "") {
    throw new ExportError(
      "an App ID is required (--appid)",
      { hint: "Use the App ID from the platform console; for TikTok this is the Client Key." },
    );
  }

  const orientation = String(options.orientation || "auto");
  if (!ORIENTATIONS.has(orientation)) throw new ExportError(`unknown orientation '${orientation}'`);
  const engineAudio = String(options.engineAudio || "auto");
  if (!ENGINE_AUDIO.has(engineAudio)) throw new ExportError(`unknown engine audio mode '${engineAudio}'`);
  const persistence = String(options.persistence || "auto");
  if (!PERSISTENCE.has(persistence)) throw new ExportError(`unknown persistence mode '${persistence}'`);

  if (platform.name === "tiktok" && persistence === "fs") {
    throw new ExportError("TikTok forbids --persistence fs. Use storage, auto or off.");
  }

  let pixelRatio = options.pixelRatio === undefined ? "auto" : options.pixelRatio;
  if (pixelRatio !== "auto") {
    pixelRatio = Number(pixelRatio);
    if (!Number.isFinite(pixelRatio) || pixelRatio <= 0 || pixelRatio > 4) {
      throw new ExportError("the pixel ratio must be 'auto' or a number between 0 and 4");
    }
  }
  const maxPixelRatio = options.maxPixelRatio === undefined || options.maxPixelRatio === null
    ? null
    : Number(options.maxPixelRatio);
  if (maxPixelRatio !== null && (!Number.isFinite(maxPixelRatio) || maxPixelRatio < 1 || maxPixelRatio > 4)) {
    throw new ExportError("the maximum pixel ratio must be between 1 and 4");
  }

  let heapSizeBytes = 0;
  if (options.heapSizeMb !== undefined && options.heapSizeMb !== null) {
    const megabytes = Number(options.heapSizeMb);
    if (!Number.isFinite(megabytes) || megabytes < 32 || megabytes > 2048) {
      throw new ExportError("the heap size must be between 32 and 2048 MB");
    }
    heapSizeBytes = Math.ceil((megabytes * 1024 * 1024) / 65536) * 65536;
  }

  let totalLimit = platform.limits.total;
  if (options.totalLimitMb !== undefined && options.totalLimitMb !== null) {
    const megabytes = Number(options.totalLimitMb);
    if (!Number.isFinite(megabytes) || megabytes <= 0) throw new ExportError("the total package limit must be positive");
    totalLimit = Math.round(megabytes * 1024 * 1024);
  }

  const brotliQuality = options.brotliQuality === undefined ? 11 : Number(options.brotliQuality);
  if (!Number.isInteger(brotliQuality) || brotliQuality < 0 || brotliQuality > 11) {
    throw new ExportError("the Brotli quality must be an integer from 0 to 11");
  }

  let assetsDir = null;
  if (options.assetsDir !== undefined && options.assetsDir !== null && options.assetsDir !== "") {
    assetsDir = resolve(String(options.assetsDir));
    if (!isDirectory(assetsDir)) throw new ExportError(`the assets directory does not exist: ${assetsDir}`);
    if (isInside(assetsDir, outputDir) || isInside(outputDir, assetsDir)) {
      throw new ExportError("the output directory and the assets directory must not contain one another");
    }
  }

  const bootLayout = options.bootLayout ?? "engine-subpackage";
  if (bootLayout !== "engine-subpackage" && (bootLayout !== "main" || platform.name !== "wechat")) {
    throw new ExportError("boot layout must be engine-subpackage, or main on WeChat");
  }
  let libVersion = null;
  if (options.libVersion !== undefined && options.libVersion !== null) {
    if (platform.name !== "wechat") {
      throw new ExportError("--lib-version is supported on WeChat only");
    }
    libVersion = String(options.libVersion).trim();
    if (!LIB_VERSION.test(libVersion)) {
      throw new ExportError("the base library version must be 'latest' or a semantic version like 3.5.1");
    }
  }
  const packageConfig = parsePackageConfig(options.packageConfig, outputDir);
  if (options.subpackages != null && !Array.isArray(options.subpackages)) {
    throw new ExportError("subpackages must be a list of { name, dir }");
  }
  const subpackages = normaliseSubpackages(
    [...(options.subpackages || []), ...packageConfig.subpackages],
    outputDir,
    bob,
  );
  if (platform.name === "tiktok" && subpackages.some((entry) => entry.texts.length)) {
    throw new ExportError("TikTok does not expose packaged text assets to the SDK");
  }
  if (platform.name !== "wechat" && subpackages.some((entry) => entry.archive || entry.prefetch)) {
    throw new ExportError("content archives and prefetch policies are currently supported on WeChat only");
  }

  const startTimeoutMs = options.startTimeoutMs === undefined ? 45000 : Number(options.startTimeoutMs);
  if (options.requireNotify !== undefined && typeof options.requireNotify !== "boolean") {
    throw new ExportError("requireNotify must be a boolean");
  }
  if (options.requireNotify !== undefined && options.messageDelivery !== undefined) {
    throw new ExportError("Choose only messageDelivery, without requireNotify");
  }
  const messageDelivery = options.messageDelivery === undefined
    ? (options.requireNotify ? "native" : "polling") : options.messageDelivery;
  if (messageDelivery !== "polling" && messageDelivery !== "native") {
    throw new ExportError("messageDelivery must be polling or native");
  }
  if (messageDelivery === "native" && platform.name !== "wechat") {
    throw new ExportError("native message delivery is only supported for WeChat");
  }
  if (options.diagnostics !== undefined && typeof options.diagnostics !== "boolean") {
    throw new ExportError("diagnostics must be a boolean");
  }
  if (!Number.isFinite(startTimeoutMs) || startTimeoutMs <= 0) {
    throw new ExportError("the startup timeout must be a positive number of milliseconds");
  }

  const features = wechatFeatures.optional().safeParse(options.features);
  if (!features.success) throw new ExportError("Invalid WeChat features: " + features.error.message);
  if (features.data && platform.name !== "wechat") throw new ExportError("features requires WeChat");
  return Object.freeze({
    features: features.data,
    platform,
    outputDir,
    assetsDir,
    mainFiles: packageConfig.main,
    bootLayout,
    subpackages,
    appId,
    orientation,
    name: options.name ? String(options.name) : null,
    libVersion,
    engineAudio,
    persistence,
    pixelRatio,
    maxPixelRatio,
    heapSizeBytes,
    totalLimit,
    brotli: options.brotli !== false,
    brotliQuality,
    loadingText: options.loadingText === undefined ? platform.text.loadingText : String(options.loadingText),
    startTimeoutMs,
    diagnostics: options.diagnostics === true,
    messageDelivery,
    extraEngineArguments: Array.isArray(options.engineArguments) ? options.engineArguments.map(String) : [],
    force: options.force === true,
    engineOverrideRequested: Boolean(options.allowMissingBridge || options.allowWasmFeatures?.length),
  });
}

/**
 * Bind the HTML5 bundle after checking that its directory and the destination are disjoint.
 * @param {object} config Validated export settings.
 * @param {string} bundleDir Bundle or containing directory.
 * @returns {object} Frozen settings with the located bundle root.
 */
export function bindBundle(config, bundleDir) {
  if (!bundleDir) throw new ExportError("the HTML5 bundle directory is required (--bundle)");
  for (const { name, archive } of config.subpackages) {
    if (archive && !isFile(archive)) {
      throw new ExportError(`the subpackage '${name}' needs an existing .zip archive: ${archive}`);
    }
  }
  bundleDir = resolve(String(bundleDir));
  const { outputDir } = config;
  if (isInside(bundleDir, outputDir) || isInside(outputDir, bundleDir)) {
    throw new ExportError(
      "the output directory and the HTML5 bundle must not contain one another",
      { hint: "Export to a folder outside the bundle, for example ../minigame-wechat." },
    );
  }

  return Object.freeze({ ...config, bundleDir: locateBundle(bundleDir) });
}
