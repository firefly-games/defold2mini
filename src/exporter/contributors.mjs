import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from "node:zlib";

import { defu } from "defu";

import { ExportError } from "../core/errors.mjs";
import { isDirectory, listFiles } from "../core/fs.mjs";
import { REPO_ROOT } from "../core/meta.mjs";
import { createBootConfig } from "./boot_config.mjs";
import { ASSETS_DIRECTORY, ENGINE_SUBPACKAGE, MAIN_BOOT_DIRECTORY, PLATFORM_SERVICES, PROJECT_FILES, runtimeFiles } from "./package_layout.mjs";

const RUNTIME_ROOT = join(REPO_ROOT, "runtime");
const TEMPLATES_ROOT = join(REPO_ROOT, "src", "exporter", "templates");
const WASM_FILE = "dmengine.wasm";
const SUBPACKAGE_ENTRY = "game.js";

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

/** Mutable package build artefact passed through steps during assembly. */
class PackageTree {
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

function addRuntime(tree, { config, engineModule, orientation }) {
  const { platform } = config;
  for (const file of runtimeFiles(platform.name, config.messageDelivery)) {
    tree.files.set(file, readFileSync(join(RUNTIME_ROOT, file)));
  }
  const entry = readFileSync(join(RUNTIME_ROOT, "game.js.template"), "utf8");
  const native = config.messageDelivery === "native";
  tree.files.set("game.js", entry.replace("{{PLATFORM}}", platform.name)
    .replace("{{SERVICES}}", PLATFORM_SERVICES[platform.name])
    .replace("{{NOTIFY_IMPORT}}", native ? 'import { attachPump } from "./js/notify";' : "")
    .replace("{{NOTIFY_ARGUMENT}}", native ? ", attachPump" : ""));
  tree.files.set("js/defold_engine.js", engineModule.text);

  const subpackages = [];
  if (tree.engineSubpackage) {
    tree.files.set(`${tree.engineSubpackage}/game.js`, readFileSync(join(RUNTIME_ROOT, "engine_game.js")));
    subpackages.push({ root: `${tree.engineSubpackage}/`, name: tree.engineSubpackage });
  }
  for (const { name } of config.subpackages) {
    subpackages.push({ root: `${name}/`, name });
  }
  const gameJson = {
    deviceOrientation: orientation,
    ...(platform.name === "wechat" && { iOSHighPerformance: true }),
    [platform.subpackageField]: subpackages,
  };
  if (config.features?.ranking) {
    gameJson.openDataContext = "openDataContext";
    tree.files.set("openDataContext/index.js", readFileSync(join(RUNTIME_ROOT, "wechat_rank.open.js")));
  }
  tree.files.set("game.json", `${JSON.stringify(gameJson, null, 2)}\n`);
}

function addProjectConfig(tree, { config, templateValues }) {
  const { platform } = config;
  const platformRoot = join(TEMPLATES_ROOT, platform.name);
  for (const name of PROJECT_FILES) {
    if (name === "project.private.config.json" && !platform.hasPrivateConfig) continue;
    const rendered = renderJsonTemplate(join(platformRoot, `${name}.template`), templateValues);
    const effective = name === "project.config.json" && config.libVersion !== null
      ? `${JSON.stringify({ ...JSON.parse(rendered), libVersion: config.libVersion }, null, 2)}\n`
      : rendered;
    tree.files.set(name, effective);
  }
}

/**
 * Merge the current developer tool settings with the generated defaults.
 * @param {string} name Platform config file name.
 * @param {string} rendered Generated defaults.
 * @param {string} previous Existing project text.
 * @param {object} config Resolved export settings.
 * @param {string[]} warnings Receives merge diagnostics.
 * @returns {string} Serialized settings to publish.
 */
export function mergeProjectConfig(name, rendered, previous, config, warnings) {
  let existing;
  try {
    existing = JSON.parse(previous);
  } catch (_) {
    existing = null;
  }
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
    throw new ExportError(`invalid ${name}. Repair the project file before re-exporting.`);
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

function addEngineBinary(tree, { config, bundle }) {
  tree.wasmPath = `${tree.bootDirectory}/${WASM_FILE}${config.brotli ? ".br" : ""}`;
  tree.wasmData = config.brotli ? compressWasm(bundle.wasm, config.brotliQuality) : bundle.wasm;
  tree.files.set(tree.wasmPath, tree.wasmData);
}

function addArchive(tree, { bundle }) {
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

function addLooseAssets(tree, { config }) {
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

function addSubpackages(tree, { config }) {
  const subpackageEntry = readFileSync(join(RUNTIME_ROOT, "engine_game.js"));
  for (const subpackage of config.subpackages) {
    const skipped = new Set();
    let count = subpackage.dir ? tree.addLooseDirectory(subpackage.dir, subpackage.name, skipped) : 0;
    for (const key of subpackage.texts) {
      const file = tree.files.get(subpackage.name + "/" + key + ".txt");
      if (!file || !Buffer.from(file.toString("utf8")).equals(file) ||
          Buffer.byteLength(JSON.stringify({ ok: true, data: { text: file.toString("utf8") } })) > 4096) {
        throw new ExportError("missing, invalid UTF-8 or oversized text asset: " + key);
      }
    }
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

/**
 * @param {object} context Bundle, engine and resolved build settings.
 * @returns {object} In-memory package ready for size checks before publication.
 */
export function assemblePackage(context) {
  const tree = new PackageTree(context.config);
  addRuntime(tree, context);
  addProjectConfig(tree, context);
  addEngineBinary(tree, context);
  addArchive(tree, context);
  addLooseAssets(tree, context);
  addSubpackages(tree, context);
  const bootConfig = createBootConfig(tree, context);
  tree.files.set("js/boot_config.js", `export default ${JSON.stringify(bootConfig, null, 2)};\n`);
  return tree;
}
