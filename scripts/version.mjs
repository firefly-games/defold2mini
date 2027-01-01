// Keep candidate versions in sync without creating a Git commit, tag or release.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRepoText } from "../src/core/fs.mjs";
import { REPO_ROOT, isMainModule } from "../src/core/meta.mjs";
import { REFERENCES, SKILL_DIR, renderReference } from "./generate_skill_references.mjs";

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function validate(version) {
  if (!stable.test(version) || !version.split(".").every(n => Number.isSafeInteger(Number(n)))) {
    throw new Error("Expected a numeric X.Y.Z version, got " + version);
  }
}

// Only touch explicitly maintained pins. Historical reports, engine versions,
// protocol numbers and dependency versions stay independent.
export function planVersion(next) {
  const current = JSON.parse(readRepoText("support-matrix.json")).toolVersion;
  validate(current);
  if (next !== undefined) {
    validate(next);
    const parts = current.split(".").map(Number);
    const delta = next.split(".").map((n, i) => Number(n) - parts[i]).find(n => n !== 0);
    if (!(delta > 0)) throw new Error("Choose a version newer than " + current);
  }
  const version = next ?? current;
  const files = new Map();
  function pin(file, pattern, count = 1) {
    const text = files.get(file) ?? readRepoText(file);
    const matches = [...text.matchAll(pattern)];
    if (matches.length !== count || matches.some(m => m[2] !== current)) {
      throw new Error(file + " must contain " + count + " matching version pin(s) for " + current);
    }
    files.set(file, text.replace(pattern, (_, prefix) => prefix + version));
  }
  pin("support-matrix.json", /^(  "toolVersion": ")([^"]+)/gm);
  for (const file of ["package.json", ".claude-plugin/plugin.json"]) pin(file, /^(  "version": ")([^"]+)/gm);
  const lock = JSON.parse(readRepoText("package-lock.json"));
  if (lock.version !== current || lock.packages[""].version !== current) throw new Error("Stale lockfile version");
  lock.version = lock.packages[""].version = version;
  files.set("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
  pin("game.project", /^(version = )([^\r\n]+)/gm);
  pin("minigame/sdk.lua", /(VERSION = ")([^"]+)/g);
  pin("example/island/game.project", /(\/refs\/tags\/v)([\d.]+)(?=\.zip)/g);
  // Keep pins independent of candidate/release wording in either language.
  const tag = /(\bv)(\d+\.\d+\.\d+)(?![\d+-])/g;
  for (const file of ["README.md", "README_zh.md", "example/island/README.md", "docs/ACCEPTANCE_zh.md"]) {
    pin(file, tag);
  }
  for (const file of ["docs/QUICK_START.md", "docs/QUICK_START_zh.md", "docs/USAGE.md", "docs/USAGE_zh.md"]) {
    pin(file, tag, 2);
  }
  pin(SKILL_DIR + "/SKILL.md", /(  version: "|This skill describes version |--branch v|#v|\/tags\/v)(\d+\.\d+\.\d+)/g, 5);
  for (const reference of REFERENCES) {
    const file = SKILL_DIR + "/" + reference.target;
    if (readRepoText(file) !== renderReference(reference)) {
      throw new Error("Stale " + file + ". Run node scripts/generate_skill_references.mjs first.");
    }
    if (files.has(reference.source)) files.set(file, renderReference(reference, files.get(reference.source)));
  }
  return { current, version, files };
}

if (isMainModule(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    // npm.ps1 can consume --dry-run itself. Honour the forwarded npm setting too.
    const [action, next, ...extra] = args.filter(arg => arg !== "--dry-run");
    const dryRun = action === "--preview" || args.includes("--dry-run") || process.env.npm_config_dry_run === "true";
    const valid = action === "--check" ? next === undefined : ["--preview", "--set"].includes(action) && next;
    if (extra.length || !valid) {
      throw new Error("Use --check, --preview X.Y.Z or --set X.Y.Z");
    }
    const { current, version, files } = planVersion(next);
    if (next) {
      for (const [file, text] of files) {
        if (!dryRun) writeFileSync(join(REPO_ROOT, file), text);
        console.log(file);
      }
    }
    console.log(next ? (dryRun ? "Preview " : "Updated ") + current + " -> " + version : "Version pins agree at " + current);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
