/**
 * Composable package contributors and assembler for mini-game exports.
 *
 * Each contributor owns one slice of the output package (runtime files,
 * developer tool configs, engine binary, game archive, loose assets,
 * subpackages, boot configuration) and writes into a shared `PackageTree`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from "node:zlib";

import { defu } from "defu";

import { ExportError } from "../core/errors.mjs";
import { isDirectory, listFiles } from "../core/fs.mjs";
import { REPO_ROOT } from "../core/meta.mjs";
import { MANIFEST_NAME } from "./publisher.mjs";
import { ASSETS_DIRECTORY, ENGINE_SUBPACKAGE, MAIN_BOOT_DIRECTORY } from "./config.mjs";

const RUNTIME_ROOT = join(REPO_ROOT, "runtime");
const WASM_FILE = "dmengine.wasm";
const SUBPACKAGE_ENTRY = "game.js";

export const PROJECT_FILES = Object.freeze(["project.config.json", "project.private.config.json"]);

/** Runtime files copied verbatim into every export: [source under runtime/common, output path]. */
export const COMMON_RUNTIME_FILES = Object.freeze([
  ["js/environment.js", "js/environment.js"],
  ["adapter.js", "adapter.js"],
  ["js/bootstrap.js", "js/bootstrap.js"],
  ["js/bridge.js", "js/bridge.js"],
  ["js/env/audio.js", "js/env/audio.js"],
  ["js/env/canvas.js", "js/env/canvas.js"],
  ["js/env/dom.js", "js/env/dom.js"],
  ["js/env/input.js", "js/env/input.js"],
  ["js/env/network.js", "js/env/network.js"],
  ["js/idb_store.js", "js/idb_store.js"],
  ["js/loader.js", "js/loader.js"],
  ["js/packages.js", "js/packages.js"],
  ["js/platform_runtime.js", "js/platform_runtime.js"],
  ["js/primitives.js", "js/primitives.js"],
]);

const UPLOADABLE_EXTENSIONS = new Set((
  "png jpg jpeg gif svg js json cer obj dae fbx mtl stl 3ds mp3 pvr wav plist ttf fnt gz ccz m4a mp4 bmp atlas "
  + "swf ani part proto bin sk mipmaps txt zip tt map ogg silk dbbin dbmv etc lmat lm ls lh lani lav lsani ltc "
  + "aac astc br csv cur dat dds glb gltf ico ktx lmani lml pkm prefab scene skel wasm xml"
).split(" "));

function renderJsonTemplate(path, values) {
  const template = readFileSync(path, "utf8");
  const rendered = template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`template ${path} uses an unknown placeholder ${key}`);
    return JSON.stringify(String(values[key])).slice(1, -1);
  });
  return `${JSON.stringify(JSON.parse(rendered), null, 2)}\n`;
}

function compressWasm(wasm, quality) {
  const compressed = brotliCompressSync(wasm, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: wasm.length,
    },
  });
  if (!brotliDecompressSync(compressed).equals(wasm)) {
    throw new Error("the Brotli round trip of the engine binary did not reproduce the input");
  }
  return compressed;
}

/** Mutable package build artefact passed through contributors during assembly. */
export class PackageTree {
  constructor({ bootLayout }) {
    this.files = new Map();
    this.warnings = [];
    this.engineSubpackage = bootLayout === "main" ? null : ENGINE_SUBPACKAGE;
    this.bootDirectory = this.engineSubpackage || MAIN_BOOT_DIRECTORY;
    this.wasmPath = "";
    this.wasmData = null;
    this.archive = [];
    this.contentArchives = [];
    this.subpackageReport = [];
  }

  addLooseFile(targetPath, sourcePath, notUploadable) {
    if (this.files.has(targetPath)) throw new ExportError(`multiple inputs target ${targetPath}`);
    const name = targetPath.slice(targetPath.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    const extension = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
    if (!UPLOADABLE_EXTENSIONS.has(extension)) notUploadable.add(extension === "" ? "(none)" : `.${extension}`);
    this.files.set(targetPath, readFileSync(sourcePath));
  }

  addLooseDirectory(directory, prefix, notUploadable) {
    let count = 0;
    for (const file of listFiles(directory)) {
      if (file.split("/").some((part) => part.startsWith("."))) continue;
      this.addLooseFile(`${prefix}/${file}`, join(directory, file), notUploadable);
      count += 1;
    }
    return count;
  }
}

export class RuntimeContributor {
  #runtimeFiles;

  constructor(runtimeFiles = COMMON_RUNTIME_FILES) {
    this.#runtimeFiles = runtimeFiles;
  }

  contribute(tree, { config, engineModule, templateValues, session }) {
    const { platform } = config;
    const platformRoot = join(RUNTIME_ROOT, platform.name);
    const files = session ? this.#runtimeFiles.filter(([source]) =>
      source.startsWith("js/env/") || ["js/environment.js", "js/primitives.js", "js/idb_store.js"].includes(source))
      : this.#runtimeFiles;
    for (const [source, target] of files) {
      tree.files.set(target, readFileSync(join(RUNTIME_ROOT, "common", source)));
    }
    if (session) {
      tree.files.set("js/package_loader.js", readFileSync(join(RUNTIME_ROOT, "common", "js/packages.js")));
      for (const file of [
        "bootstrap", "engine", "host", "packages", "services", "transport",
        "arguments", "content", "business", "objects", "transactions", "project",
      ]) {
        tree.files.set("js/" + file + ".js", readFileSync(join(RUNTIME_ROOT, "session", file + ".js")));
      }
      tree.files.set("game.js", [
        'import config from "./js/boot_config";',
        'import boot from "./js/defold_engine";',
        'import { start } from "./js/bootstrap";',
        'const ready = start("' + platform.name + '", config, globalThis, boot);',
        'ready.catch((error) => console.error("[DefoldMiniGame] startup failed", error));',
        'export default ready;',
        "",
      ].join("\n"));
    } else {
      tree.files.set("game.js", readFileSync(join(platformRoot, "game.js")));
    }
    tree.files.set("js/defold_engine.js", engineModule.text);

    const gameJson = JSON.parse(renderJsonTemplate(join(platformRoot, "game.json.template"), templateValues));
    const subpackageEntry = readFileSync(join(RUNTIME_ROOT, "common", "engine_game.js"));
    if (tree.engineSubpackage) {
      tree.files.set(`${tree.engineSubpackage}/game.js`, subpackageEntry);
    } else {
      gameJson[platform.subpackageField] = gameJson[platform.subpackageField]
        .filter(({ name }) => name !== ENGINE_SUBPACKAGE);
    }
    for (const subpackage of config.subpackages) {
      gameJson[platform.subpackageField].push({ root: `${subpackage.name}/`, name: subpackage.name });
    }
    tree.files.set("game.json", `${JSON.stringify(gameJson, null, 2)}\n`);
  }
}

export class ProjectConfigContributor {
  contribute(tree, { config, templateValues }) {
    const { platform } = config;
    const platformRoot = join(RUNTIME_ROOT, platform.name);
    for (const name of PROJECT_FILES) {
      if (name === "project.private.config.json" && !platform.hasPrivateConfig) continue;
      const rendered = renderJsonTemplate(join(platformRoot, `${name}.template`), templateValues);
      const effective = name === "project.config.json" && config.libVersion !== null
        ? `${JSON.stringify({ ...JSON.parse(rendered), libVersion: config.libVersion }, null, 2)}\n`
        : rendered;
      tree.files.set(name, this.#mergeExisting(name, effective, config, tree.warnings));
    }
  }

  #mergeExisting(name, rendered, config, warnings) {
    const path = join(config.outputDir, name);
    const ours = existsSync(join(config.outputDir, MANIFEST_NAME));
    if (config.force || !ours || !existsSync(path)) return rendered;
    let existing;
    try {
      existing = JSON.parse(readFileSync(path, "utf8"));
    } catch (_) {
      existing = null;
    }
    if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
      warnings.push(`${name} was not valid JSON and was written anew`);
      return rendered;
    }
    const fresh = JSON.parse(rendered);
    const merged = defu(existing, fresh);
    merged.appid = fresh.appid;
    if ("compileType" in fresh) merged.compileType = fresh.compileType;
    if (config.libVersion !== null) {
      if ("libVersion" in fresh) {
        merged.libVersion = fresh.libVersion;
      } else if (name === "project.private.config.json" && typeof existing.libVersion === "string"
        && existing.libVersion !== config.libVersion) {
        warnings.push(
          `project.private.config.json sets libVersion '${existing.libVersion}', which overrides `
          + `'${config.libVersion}' in WeChat DevTools`,
        );
      }
    }
    if (config.name) {
      merged.projectname = fresh.projectname;
      if (fresh.description) merged.description = fresh.description;
    }
    return `${JSON.stringify(merged, null, 2)}\n`;
  }
}

export class EngineBinaryContributor {
  contribute(tree, { config, bundle }) {
    tree.wasmPath = `${tree.bootDirectory}/${WASM_FILE}${config.brotli ? ".br" : ""}`;
    tree.wasmData = config.brotli ? compressWasm(bundle.wasm, config.brotliQuality) : bundle.wasm;
    tree.files.set(tree.wasmPath, tree.wasmData);
  }
}

export class ArchiveContributor {
  contribute(tree, { bundle }) {
    for (const file of bundle.archive.files) {
      const pieces = [];
      for (const piece of file.pieces) {
        // Hosts only upload whitelisted extensions; `.bin` is on every list.
        const path = `${tree.bootDirectory}/archive/${piece.name}.bin`;
        tree.files.set(path, piece.data);
        pieces.push({ path, offset: piece.offset, size: piece.size });
      }
      tree.archive.push({ name: file.name, size: file.size, pieces });
    }
  }
}

export class LooseAssetsContributor {
  contribute(tree, { config }) {
    if (!config.assetsDir && config.mainFiles.length === 0) return;
    const skipped = new Set();
    if (config.assetsDir) tree.addLooseDirectory(config.assetsDir, ASSETS_DIRECTORY, skipped);
    for (const { from, to } of config.mainFiles) {
      if (isDirectory(from)) tree.addLooseDirectory(from, to, skipped);
      else tree.addLooseFile(to, from, skipped);
    }
    if (skipped.size > 0) {
      tree.warnings.push(
        `assets with these extensions are not on the upload whitelist and may be left out by the developer tool: ${[...skipped].sort().join(", ")}`,
      );
    }
  }
}

export class SubpackageContributor {
  contribute(tree, { config }) {
    const subpackageEntry = readFileSync(join(RUNTIME_ROOT, "common", "engine_game.js"));
    for (const subpackage of config.subpackages) {
      const skipped = new Set();
      let count = subpackage.dir ? tree.addLooseDirectory(subpackage.dir, subpackage.name, skipped) : 0;
      if (subpackage.archive) {
        const path = `${subpackage.name}/content.zip`;
        tree.addLooseFile(path, subpackage.archive, skipped);
        tree.contentArchives.push({ name: subpackage.name, path, size: tree.files.get(path).length });
        count += 1;
      }
      if (count === 0) {
        throw new ExportError(`the folder of subpackage '${subpackage.name}' has no files: ${subpackage.dir}`);
      }
      if (skipped.size > 0) {
        tree.warnings.push(
          `files in subpackage '${subpackage.name}' with these extensions are not on the upload whitelist `
          + `and may be left out by the developer tool: ${[...skipped].sort().join(", ")}`,
        );
      }
      const entry = `${subpackage.name}/${SUBPACKAGE_ENTRY}`;
      const generated = !tree.files.has(entry);
      if (generated) tree.files.set(entry, subpackageEntry);
      tree.subpackageReport.push({
        name: subpackage.name,
        files: count + (generated ? 1 : 0),
        bytes: 0,
        ...(subpackage.prefetch ? { prefetch: "after-first-playable" } : {}),
      });
    }
  }
}

export class BootConfigContributor {
  contribute(tree, { config, bundle, matrix, engineModule, engineVersion, session }) {
    const { platform } = config;
    const bootConfig = {
      schema: matrix.runtimeSchema,
      toolVersion: matrix.toolVersion,
      bridgeAbi: matrix.bridgeAbi,
      platform: platform.name,
      exeName: bundle.exeName,
      engineVersion,
      engineSdkSha1: bundle.dmloader.engineSdkSha1,
      bootLayout: config.bootLayout,
      engineSubpackage: tree.engineSubpackage,
      subpackages: config.subpackages.map((subpackage) => subpackage.name),
      contentArchives: tree.contentArchives,
      prefetchSubpackages: config.subpackages.filter((subpackage) => subpackage.prefetch).map((subpackage) => subpackage.name),
      wasm: { candidates: [tree.wasmPath], size: bundle.wasm.length, packagedSize: tree.wasmData.length },
      archive: tree.archive,
      heapSizeBytes: config.heapSizeBytes,
      loaderGeneration: engineModule.report.loaderGeneration,
      highDpi: bundle.dmloader.highDpi,
      pixelRatio: config.pixelRatio,
      minPixelRatio: bundle.dmloader.minPixelRatio || 0,
      maxPixelRatio: config.maxPixelRatio ?? (bundle.dmloader.maxPixelRatio > 0 ? bundle.dmloader.maxPixelRatio : 2),
      engineAudio: config.engineAudio,
      persistence: session && config.persistence === "auto"
        ? matrix.platformContracts[platform.name].defaults.persistence : config.persistence,
      loadingText: config.loadingText,
      failureTitle: platform.text.failureTitle,
      startTimeoutMs: config.startTimeoutMs,
      extraEngineArguments: config.extraEngineArguments,
    };
    const source = session ? `export default ${JSON.stringify(bootConfig, null, 2)};\n`
      : `// Generated by defold-minigame ${bootConfig.toolVersion}. Do not edit.
const config = ${JSON.stringify(bootConfig, null, 2)};
const root = typeof GameGlobal !== "undefined" ? GameGlobal : globalThis;
root.__defoldMiniGameConfig = config;
root.__defoldMiniGameConfigAt = Date.now();
export default config;
`;
    tree.files.set("js/boot_config.js", source);
  }
}

export class PackageAssembler {
  #contributors;

  constructor(contributors = [
    new RuntimeContributor(),
    new ProjectConfigContributor(),
    new EngineBinaryContributor(),
    new ArchiveContributor(),
    new LooseAssetsContributor(),
    new SubpackageContributor(),
    new BootConfigContributor(),
  ]) {
    this.#contributors = contributors;
  }

  assemble(context) {
    const tree = new PackageTree({ bootLayout: context.config.bootLayout });
    for (const contributor of this.#contributors) contributor.contribute(tree, context);
    return tree;
  }
}
