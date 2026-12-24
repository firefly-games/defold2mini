// The lock covers destination reads, staging, budget checks and publication.

import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";

import { ExportError } from "../core/errors.mjs";
import { ensureDirectory, isDirectory, listFiles } from "../core/fs.mjs";
import { sha256 } from "../core/meta.mjs";

export const MANIFEST_NAME = ".defold-mini-game-export.json";
export const MANIFEST_SCHEMA = 1;
export const GENERATOR = "defold-minigame";

const OS_METADATA_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
const isOsMetadata = (path) => OS_METADATA_FILES.has(basename(path).toLowerCase());

function readManifest(outputDir) {
  const path = join(outputDir, MANIFEST_NAME);
  if (!existsSync(path)) return null;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (_) {
    return { invalid: true };
  }
  const valid = manifest && manifest.generator === GENERATOR && manifest.schema === MANIFEST_SCHEMA
    && Array.isArray(manifest.managed) && Array.isArray(manifest.artifacts);
  if (!valid) return { invalid: true };

  // Never move a top-level path based on the managed list alone, even with --force.
  const roots = new Set([MANIFEST_NAME]);
  const paths = new Set();
  for (const artifact of manifest.artifacts) {
    const file = artifact?.path;
    if (typeof file !== "string" || /[\\:\0]/.test(file) || paths.has(file)
      || file.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new ExportError("invalid artifact path in export manifest");
    }
    paths.add(file);
    roots.add(file.split("/")[0]);
  }
  if (manifest.managed.length !== roots.size || !manifest.managed.every((name) => roots.delete(name))) {
    throw new ExportError("export manifest ownership does not match its artifacts");
  }
  return manifest;
}

function leftoverSiblings(outputDir) {
  const parent = dirname(outputDir);
  const name = pathKey(basename(outputDir));
  if (!isDirectory(parent)) return [];
  return readdirSync(parent)
    .filter((entry) => {
      const key = pathKey(entry);
      return key === name + ".lock" || key.startsWith(name + ".staging-") || key.startsWith(name + ".backup-");
    })
    .map((entry) => join(parent, entry));
}

function checkDestination(outputDir, { force = false, shared = [], platform } = {}) {
  if (!existsSync(outputDir)) return { entries: [], manifest: null };
  if (!isDirectory(outputDir)) throw new ExportError(`the output path exists and is not a directory: ${outputDir}`);

  const entries = readdirSync(outputDir);
  if (entries.every(isOsMetadata)) return { entries, manifest: null };

  const manifest = readManifest(outputDir);
  if (!manifest || manifest.invalid) {
    throw new ExportError(
      `the output directory is not empty and was not created by ${GENERATOR}: ${outputDir}`,
      { hint: "Export to a new empty folder once, then keep exporting into that folder." },
    );
  }

  if (platform && manifest.platform !== platform) {
    throw new ExportError("output belongs to a different platform; choose a separate project directory");
  }
  const known = new Map(manifest.artifacts.map((artifact) => [artifact.path, artifact]));
  const problems = [];
  for (const name of manifest.managed) {
    const full = join(outputDir, name);
    if (!existsSync(full)) continue;
    const files = isDirectory(full) ? listFiles(full).map((file) => `${name}/${file}`) : [name];
    for (const file of files) {
      if (file === MANIFEST_NAME || isOsMetadata(file) || shared.includes(file)) continue;
      const artifact = known.get(file);
      if (!artifact) {
        problems.push(`${file} was not written by the exporter`);
      } else if (sha256(readFileSync(join(outputDir, file))) !== artifact.sha256) {
        problems.push(`${file} was modified after the last export`);
      }
    }
  }
  if (problems.length > 0 && !force) {
    const shown = problems.slice(0, 8).join("; ");
    const more = problems.length > 8 ? `; and ${problems.length - 8} more` : "";
    throw new ExportError(
      `the exporter-owned paths in ${outputDir} changed: ${shown}${more}`,
      { hint: "Move your own files to another top-level name, or pass --force to discard those changes." },
    );
  }
  return { entries, manifest };
}

const pathKey = (name) => name.normalize("NFC").toLowerCase();

function checkConflicts(outputDir, entries, nextNames, priorNames) {
  const nextKeys = new Set(Array.from(nextNames, pathKey));
  for (const existing of entries) {
    if (nextKeys.has(pathKey(existing)) && !priorNames.has(existing)) {
      throw new ExportError("the export would replace a path it does not own: " + join(outputDir, existing));
    }
  }
}

function measureSidecars(outputDir, entries, priorNames) {
  let bytes = 0;
  for (const name of entries) {
    if (priorNames.has(name) || name.startsWith(".") || isOsMetadata(name)) continue;
    const full = join(outputDir, name);
    const paths = isDirectory(full) ? listFiles(full).map((file) => `${name}/${file}`) : [name];
    for (const path of paths) {
      if (!isOsMetadata(path) && !path.split("/").some((segment) => segment.startsWith("."))) {
        bytes += statSync(join(outputDir, path)).size;
      }
    }
  }
  return bytes;
}

function validatePaths(paths) {
  const entries = new Map();
  for (const path of paths) {
    const parts = path.split("/");
    let parent = "";
    for (let index = 0; index < parts.length; index++) {
      const name = parts[index];
      if (!name || /[<>:"\\|?*\u0000-\u001f]|[. ]$/.test(name) ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
        throw new ExportError("invalid output path: " + path);
      }
      const full = parent + name;
      const key = pathKey(full);
      const directory = index < parts.length - 1;
      const existing = entries.get(key);
      if (existing && (existing.full !== full || !directory || !existing.directory)) {
        throw new ExportError("conflicting output paths: " + existing.full + " and " + full);
      }
      if (!existing) entries.set(key, { full, directory });
      parent = full + "/";
    }
  }
}

// Check the directory entry itself; a dangling link must also be left alone.
function existsAt(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function readSharedFile(outputDir, name) {
  const path = join(outputDir, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/**
 * Publish files under the destination lock and restore prior files on failure.
 * @param {object} options
 * @param {string} options.outputDir Destination directory.
 * @param {Map<string, Buffer|string>} options.files Assembled files keyed by package path.
 * @param {object} options.manifest Metadata for the ownership manifest.
 * @param {boolean} [options.force] Allow replacing modified exporter-owned files.
 * @param {string[]} [options.shared] Project settings owned jointly with the developer tool.
 * @param {function(string, string, string): string} [options.mergeShared] Merge generated and current settings under the lock.
 * @param {function(Map, number): object} options.checkBudget Validate the final files and retained byte count before writing.
 * @returns {{manifest: object, sizes: object}} Published manifest and checked package sizes.
 */
export function publishPackage({ outputDir, files, manifest, force = false, shared = [], mergeShared, checkBudget }) {
  validatePaths([MANIFEST_NAME, ...files.keys()]);
  const leftovers = leftoverSiblings(outputDir);
  if (leftovers.length > 0) {
    throw new ExportError(
      `an earlier export did not finish; these paths were left beside the output: ${leftovers.join(", ")}`,
      { hint: "Compare them with the output folder, archive what you need, then delete them and export again." },
    );
  }
  const token = `${process.pid}-${randomBytes(4).toString("hex")}`;
  const staging = `${outputDir}.staging-${token}`;
  const backup = `${outputDir}.backup-${token}`;
  const lock = `${outputDir}.lock`;
  const artifacts = [];
  const topLevel = new Set(Array.from(files.keys(), (path) => path.split("/")[0]));
  topLevel.add(MANIFEST_NAME);
  const snapshots = new Map();
  const movedIn = [];
  const movedOut = [];
  let staged = false;
  let backedUp = false;
  let recoveryNeeded = false;

  ensureDirectory(dirname(outputDir));
  let lockHandle;
  try {
    lockHandle = openSync(lock, "wx");
  } catch (error) {
    if (error.code === "EEXIST") throw new ExportError(`another export holds the lock ${lock}`);
    throw error;
  }

  try {
    const destinationOptions = { force, shared, platform: manifest.platform };
    const original = checkDestination(outputDir, destinationOptions);
    const priorNames = new Set(original.manifest?.managed);
    checkConflicts(outputDir, original.entries, topLevel, priorNames);

    files = new Map(files);
    if (!force && original.manifest && mergeShared) {
      for (const name of shared) {
        if (!files.has(name)) continue;
        const previous = readSharedFile(outputDir, name);
        snapshots.set(name, previous);
        if (previous !== null) files.set(name, mergeShared(name, files.get(name), previous));
      }
    }
    const sidecarBytes = measureSidecars(outputDir, original.entries, priorNames);
    let sizes = checkBudget(files, sidecarBytes);
    mkdirSync(staging);
    staged = true;
    for (const [path, content] of files) {
      const data = typeof content === "string" ? Buffer.from(content, "utf8") : content;
      const full = join(staging, path);
      ensureDirectory(dirname(full));
      writeFileSync(full, data);
      artifacts.push({ path, size: data.length, sha256: sha256(data) });
    }
    artifacts.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const finalManifest = {
      schema: MANIFEST_SCHEMA,
      generator: GENERATOR,
      ...manifest,
      managed: [...topLevel].sort(),
      artifacts,
    };
    writeFileSync(join(staging, MANIFEST_NAME), `${JSON.stringify(finalManifest, null, 2)}\n`);

    for (const artifact of artifacts) {
      const data = readFileSync(join(staging, artifact.path));
      if (data.length !== artifact.size || sha256(data) !== artifact.sha256) {
        throw new Error(`the staged file ${artifact.path} does not match its manifest entry`);
      }
    }

    const current = checkDestination(outputDir, destinationOptions);
    if (JSON.stringify(current.manifest) !== JSON.stringify(original.manifest)) {
      throw new ExportError("export ownership changed during staging; retry the export");
    }
    checkConflicts(outputDir, current.entries, topLevel, priorNames);
    const retainedBytes = measureSidecars(outputDir, current.entries, priorNames);
    if (retainedBytes !== sidecarBytes) sizes = checkBudget(files, retainedBytes);

    ensureDirectory(outputDir);
    mkdirSync(backup);
    backedUp = true;
    const owned = new Set([...priorNames, ...topLevel]);
    const present = new Set(current.entries);
    for (const name of owned) {
      if (snapshots.has(name) && readSharedFile(outputDir, name) !== snapshots.get(name)) {
        throw new ExportError(name + " changed during export; retry to keep the latest settings");
      }
      const existing = join(outputDir, name);
      if (present.has(name)) {
        renameSync(existing, join(backup, name));
        movedOut.push(name);
      }
    }
    for (const name of topLevel) {
      const destination = join(outputDir, name);
      if (existsAt(destination)) {
        throw new ExportError(name + " appeared during publication; retry the export");
      }
      renameSync(join(staging, name), destination);
      movedIn.push(name);
    }
    return { manifest: finalManifest, sizes };
  } catch (error) {
    const failures = [];
    for (const name of movedIn.reverse()) {
      try { renameSync(join(outputDir, name), join(staging, name)); }
      catch (failure) { failures.push(failure); }
    }
    for (const name of movedOut.reverse()) {
      const destination = join(outputDir, name);
      try {
        if (existsAt(destination)) throw new Error("recovery destination is occupied: " + name);
        renameSync(join(backup, name), destination);
      } catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      recoveryNeeded = true;
      throw new ExportError(`publication failed and rollback was incomplete: ${error.message}`, {
        hint: `Inspect the output and recovery files in ${backup} and ${staging} before retrying.`,
      });
    }
    throw error;
  } finally {
    try {
      if (!recoveryNeeded) {
        if (backedUp) rmSync(backup, { recursive: true, force: true });
        if (staged) rmSync(staging, { recursive: true, force: true });
      }
    } finally {
      closeSync(lockHandle);
      rmSync(lock, { force: true });
    }
  }
}
