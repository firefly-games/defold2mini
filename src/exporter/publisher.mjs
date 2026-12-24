/**
 * Output ownership verification and transactional publish.
 *
 * `DestinationGuard` checks that the destination folder is empty or owned by
 * this exporter with unmodified managed artefacts. `TransactionalPublisher`
 * composes `DestinationGuard` to stage, verify, lock, swap, and roll back on
 * failure without touching user-owned sidecar files.
 */

import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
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

export class DestinationGuard {
  readManifest(outputDir) {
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

  leftoverSiblings(outputDir) {
    const parent = dirname(outputDir);
    const name = basename(outputDir);
    if (!isDirectory(parent)) return [];
    return readdirSync(parent)
      .filter((entry) => entry === `${name}.lock`
        || entry.startsWith(`${name}.staging-`)
        || entry.startsWith(`${name}.backup-`))
      .map((entry) => join(parent, entry));
  }

  check(outputDir, { force = false, shared = [], platform } = {}) {
    if (!existsSync(outputDir)) return { fresh: true, manifest: null };
    if (!isDirectory(outputDir)) throw new ExportError(`the output path exists and is not a directory: ${outputDir}`);

    const entries = readdirSync(outputDir).filter((entry) => !isOsMetadata(entry));
    if (entries.length === 0) return { fresh: true, manifest: null };

    const manifest = this.readManifest(outputDir);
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
    return { fresh: false, manifest };
  }

  measureSidecars(outputDir, existingNames, priorNames) {
    let bytes = 0;
    for (const name of existingNames.values()) {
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
}

export class TransactionalPublisher {
  #guard;

  constructor(guard = new DestinationGuard()) {
    this.#guard = guard;
  }

  publish({ outputDir, files, manifest, force = false, shared = [], checkSidecars }) {
    const leftovers = this.#guard.leftoverSiblings(outputDir);
    if (leftovers.length > 0) {
      throw new ExportError(
        `an earlier export did not finish; these paths were left beside the output: ${leftovers.join(", ")}`,
        { hint: "Compare them with the output folder, archive what you need, then delete them and export again." },
      );
    }
    this.#guard.check(outputDir, { force, shared, platform: manifest.platform });

    const token = `${process.pid}-${randomBytes(4).toString("hex")}`;
    const staging = `${outputDir}.staging-${token}`;
    const backup = `${outputDir}.backup-${token}`;
    const lock = `${outputDir}.lock`;

    const artifacts = [];
    const topLevel = new Set([MANIFEST_NAME]);
    ensureDirectory(dirname(outputDir));
    ensureDirectory(staging);
    try {
      for (const [path, content] of files) {
        if (path.startsWith("/") || path.split("/").includes("..")) {
          throw new Error(`refusing to write outside the output directory: ${path}`);
        }
        const data = typeof content === "string" ? Buffer.from(content, "utf8") : content;
        const full = join(staging, path);
        ensureDirectory(dirname(full));
        writeFileSync(full, data);
        artifacts.push({ path, size: data.length, sha256: sha256(data) });
        topLevel.add(path.split("/")[0]);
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

      let lockHandle;
      try {
        lockHandle = openSync(lock, "wx");
      } catch (error) {
        if (error.code === "EEXIST") {
          throw new ExportError(`another export holds the lock ${lock}`);
        }
        throw error;
      }

      const movedIn = [];
      const movedOut = [];
      try {
        const current = this.#guard.check(outputDir, { force, shared, platform: manifest.platform });
        ensureDirectory(outputDir);
        const existingNames = new Map(readdirSync(outputDir).map((name) => [name.toLowerCase(), name]));
        const priorNames = new Set(current.manifest ? current.manifest.managed : []);
        for (const name of topLevel) {
          const existing = existingNames.get(name.toLowerCase());
          if (existing && !priorNames.has(existing)) {
            throw new ExportError(`the export would replace a path it does not own: ${join(outputDir, existing)}`);
          }
        }
        if (checkSidecars) {
          checkSidecars(this.#guard.measureSidecars(outputDir, existingNames, priorNames));
        }
        mkdirSync(backup);
        const owned = new Set([...(current.manifest ? current.manifest.managed : []), ...topLevel]);
        for (const name of owned) {
          const existing = join(outputDir, name);
          if (existsSync(existing)) {
            renameSync(existing, join(backup, name));
            movedOut.push(name);
          }
        }
        for (const name of topLevel) {
          renameSync(join(staging, name), join(outputDir, name));
          movedIn.push(name);
        }
      } catch (error) {
        for (const name of movedIn) rmSync(join(outputDir, name), { recursive: true, force: true });
        for (const name of movedOut) {
          try { renameSync(join(backup, name), join(outputDir, name)); } catch (_) { /* left in the backup */ }
        }
        try {
          if (existsSync(backup) && readdirSync(backup).length === 0) rmSync(backup, { recursive: true, force: true });
        } catch (_) { /* keep the backup */ }
        throw error;
      } finally {
        closeSync(lockHandle);
        rmSync(lock, { force: true });
      }
      rmSync(backup, { recursive: true, force: true });
      return finalManifest;
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
}
