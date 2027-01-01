// Local preflight expects a fresh origin/main. Actions additionally supplies
// an existing tag and checks its target before installing anything.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function verifyRelease(cwd, tag) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const version = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).version;
  const expected = "v" + version;
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(expected) ||
      (tag !== undefined && tag !== expected)) throw new Error("Expected release tag " + expected);
  const head = git("rev-parse", "HEAD");
  const main = git("rev-parse", "--verify", "refs/remotes/origin/main");
  if (tag === undefined) {
    if (head !== main) throw new Error("Fetch origin and check out the exact origin/main commit first.");
    if (git("tag", "--list", expected)) throw new Error(expected + " already exists. Never move a release tag.");
    if (git("status", "--porcelain")) throw new Error("Release from a clean checkout.");
  } else {
    if (git("rev-parse", "--verify", "refs/tags/" + tag + "^{commit}") !== head) {
      throw new Error("Tag target differs from the checked out commit.");
    }
    // An intentional retry may be for an older release on main.
    if (git("merge-base", main, head) !== head) throw new Error("Release commit is outside origin/main.");
  }
  return { tag: expected, commit: head };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1) throw new Error("Expected at most one existing tag.");
    const { tag, commit } = verifyRelease(process.cwd(), args[0]);
    console.log("Verified", tag, commit);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
