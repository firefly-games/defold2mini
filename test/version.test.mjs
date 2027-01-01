import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { planVersion } from "../scripts/version.mjs";
import { verifyRelease } from "../scripts/verify_release.mjs";
import { loadSupportMatrix } from "../src/core/meta.mjs";

test("candidate version pins move together without changing ABI or locked dependencies", () => {
  const { current, files } = planVersion();
  const [major, minor, patch] = current.split(".").map(Number);
  const next = [major, minor, patch + 1].join(".");
  const updated = planVersion(next).files;
  for (const [file, before] of files) {
    const after = updated.get(file);
    assert.notEqual(after, before, file);
    assert.ok(after.includes(next), file);
  }
  const lock = text => Object.entries(JSON.parse(text).packages).filter(([name]) => name !== "");
  assert.deepEqual(lock(updated.get("package-lock.json")), lock(files.get("package-lock.json")));
  assert.deepEqual(JSON.parse(updated.get("support-matrix.json")), { ...loadSupportMatrix(), toolVersion: next });
  for (const bad of [current, "0.0.0", "0.5", "01.0.0", "1.0.0-rc.1", "v1.0.0"]) {
    assert.throws(() => planVersion(bad), /version/);
  }
});

test("release preflight distinguishes a clean main commit, an off-main tag and a historic retry", t => {
  const cwd = mkdtempSync(join(tmpdir(), "defold-release-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", ...args], { cwd, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(cwd, "package.json"), '{"version":"0.8.1"}\n');
  git("add", "package.json");
  git("commit", "-qm", "base");
  const main = "refs/remotes/origin/main";
  git("update-ref", main, "HEAD");
  const tag = "v0.8.1";
  assert.equal(verifyRelease(cwd).tag, tag);
  writeFileSync(join(cwd, "untracked.txt"), "local");
  assert.throws(() => verifyRelease(cwd), /clean checkout/);
  rmSync(join(cwd, "untracked.txt"));
  git("switch", "-qc", "feature");
  git("commit", "--allow-empty", "-qm", "candidate");
  const candidate = git("rev-parse", "HEAD");
  assert.throws(() => verifyRelease(cwd), /origin\/main/);
  git("tag", "-a", tag, "-m", "test");
  assert.throws(() => verifyRelease(cwd, "v0.8.2"), /Expected release tag/);
  assert.throws(() => verifyRelease(cwd, tag), /outside origin\/main/);
  git("update-ref", main, candidate);
  assert.throws(() => verifyRelease(cwd), /already exists/);
  git("commit", "--allow-empty", "-qm", "later");
  git("update-ref", main, "HEAD");
  assert.throws(() => verifyRelease(cwd, tag), /target differs/);
  git("checkout", "-q", "--detach", candidate);
  assert.equal(verifyRelease(cwd, tag).commit, candidate);
});
