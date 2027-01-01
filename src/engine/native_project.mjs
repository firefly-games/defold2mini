import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ExportError } from "../core/errors.mjs";
import { REPO_ROOT } from "../core/meta.mjs";

// Bob discovers ext.manifest before exporting. Keep the source template inert
// even when the CLI is installed under the game's node_modules directory.
const extension = join(REPO_ROOT, "minigame_notify");

/**
 * Build an isolated input for native delivery. Callers own the scratch directory.
 * @param {string} project Folder containing game.project.
 * @param {string} destination Fresh project root below a build directory or OS temp.
 * @returns {string} Absolute path to pass to Bob as root.
 */
export function prepareNativeProject(project, destination) {
  const source = resolve(project);
  const root = resolve(destination);
  if (!existsSync(join(source, "game.project"))) throw new ExportError("Missing game.project in " + source);
  if (existsSync(join(source, "minigame_notify/ext.manifest"))) {
    throw new ExportError("Remove the manually installed minigame_notify extension before switching delivery modes");
  }
  const skip = new Set([".git", ".internal", ".cache", ".editor_settings", ".vscode", "build", "node_modules"]);
  const ignore = join(source, ".defignore");
  if (existsSync(ignore)) {
    for (const line of readFileSync(ignore, "utf8").split(/\r?\n/)) {
      const path = line.trim();
      if (path.startsWith("/")) skip.add(path.slice(1).replace(/\/+$/, ""));
    }
  }
  mkdirSync(dirname(root), { recursive: true });
  mkdirSync(root);
  function copy(relative) {
    for (const entry of readdirSync(join(source, relative), { withFileTypes: true })) {
      const name = relative ? relative + "/" + entry.name : entry.name;
      const input = join(source, name);
      if (skip.has(name) || input === root || input === extension) continue;
      const target = join(root, name);
      if (entry.isDirectory()) {
        mkdirSync(target);
        copy(name);
      } else if (entry.isFile()) {
        copyFileSync(input, target);
      } else {
        throw new ExportError("Unsupported link or special file in the native build input: " + name);
      }
    }
  }
  try {
    copy("");
    const native = join(root, "defold2mini_notify");
    mkdirSync(native);
    mkdirSync(join(native, "src"));
    copyFileSync(join(extension, "ext.manifest.in"), join(native, "ext.manifest"));
    copyFileSync(join(extension, "src/notify.cpp"), join(native, "src/notify.cpp"));
    return root;
  } catch (error) {
    // mkdirSync(root) above exclusively created this scratch directory.
    rmSync(root, { recursive: true, force: true });
    if (error instanceof ExportError) throw error;
    throw new ExportError("Cannot prepare native build inputs: " + error.message);
  }
}
