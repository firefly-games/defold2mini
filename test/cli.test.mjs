import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { parseArguments, main } from "../src/cli.mjs";
import { createLogger } from "../src/core/logger.mjs";
import { REPO_ROOT, loadSupportMatrix } from "../src/core/meta.mjs";
import { buildBundle, buildBobArguments, locateBundle } from "../src/engine/bob_builder.mjs";
import { DEFOLD_VERSION, makeBundle } from "./helpers/bundle_fixture.mjs";
import { APP_ID, makeWorkspace } from "./helpers/workspace.mjs";


function run(argv, options = {}) {
  const out = [];
  const err = [];
  const logger = createLogger({
    reporters: [{
      log(logObj) {
        const line = logObj.args.map(String).join(" ");
        if (logObj.type === "error" || logObj.type === "fatal" || logObj.type === "warn") err.push(line);
        else out.push(line);
      },
    }],
  });
  const code = main(argv, { logger, ...options });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** What the summary says about validation follows the support matrix, platform by platform. */
function validationNote(platform) {
  const { devtoolCompile, realDevice } = loadSupportMatrix().platformContracts[platform].validation;
  if (devtoolCompile === "verified" && realDevice === "verified") return /have run with .* and on phones, iOS and Android/;
  if (devtoolCompile === "verified") return /have run in the simulator of .*, and on no phone yet/;
  return /simulated host only/;
}

test("parses flags, values, inline values, and repeatable options", () => {
  const { positional, options } = parseArguments([
    "export", "--bundle", "b", "--platform=wechat", "--engine-arg", "--a", "--engine-arg=--b", "--no-brotli",
  ]);
  assert.deepEqual(positional, ["export"]);
  assert.equal(options.bundle, "b");
  assert.equal(options.platform, "wechat");
  assert.deepEqual(options.engineArg, ["--a", "--b"]);
  assert.deepEqual(
    parseArguments(["export", "--subpackage", "levels=res/levels", "--subpackage=voices=/abs/a=b"]).options.subpackage,
    ["levels=res/levels", "voices=/abs/a=b"],
  );
  assert.equal(options.brotli, false);
  assert.throws(() => parseArguments(["--nope"]), /unknown option --nope/);
  assert.throws(() => parseArguments(["--bundle"]), /--bundle needs a value/);
});

test("prints the version from the support matrix and the help text", () => {
  assert.deepEqual(run(["--version"]), { code: 0, out: loadSupportMatrix().toolVersion, err: "" });
  const help = run(["--help"]);
  assert.equal(help.code, 0);
  for (const word of ["export", "build", "inspect", "--platform", "wechat | douyin | tiktok", "--appid"]) {
    assert.ok(help.out.includes(word), word);
  }
  assert.equal(run([]).code, 2);
});

test("export writes a project and prints the sizes and next steps", (t) => {
  const workspace = makeWorkspace(t);
  const result = run(["export", "--bundle", workspace.bundleDir, "--platform", "wechat", "--appid", APP_ID,
    "--output", workspace.outputDir("wechat"), "--brotli-quality", "4"]);
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes(`Exported HelloMiniGame (Defold ${DEFOLD_VERSION}) for WeChat Mini Game`));
  assert.match(result.out, /main package\s+\d/);
  assert.match(result.out, /html5\.run\s+bridged to the minigame Lua module/);
  assert.match(result.out, /Open .* in WeChat DevTools/);
  assert.match(result.out, validationNote("wechat"));
  assert.ok(existsSync(join(workspace.outputDir("wechat"), "game.json")));
});

test("--subpackage name=dir adds a subpackage and the summary lists it", (t) => {
  const workspace = makeWorkspace(t);
  const levels = join(workspace.root, "my levels=1");
  mkdirSync(levels);
  writeFileSync(join(levels, "map.json"), "{}");
  const base = ["export", "--bundle", workspace.bundleDir, "--platform", "douyin", "--appid", APP_ID,
    "--output", workspace.outputDir("douyin"), "--brotli-quality", "4"];

  const result = run([...base, "--subpackage", `levels=${levels}`]);
  assert.equal(result.code, 0, result.err);
  // The name ends at the first "="; the rest is the folder, whatever it contains.
  assert.match(result.out, /subpackage\s+levels\s+\d+ B in 2 files/);
  assert.ok(existsSync(join(workspace.outputDir("douyin"), "levels/map.json")));
  const game = JSON.parse(readFileSync(join(workspace.outputDir("douyin"), "game.json"), "utf8"));
  assert.deepEqual(game.subPackages.map((entry) => entry.name), ["engine", "levels"]);

  const json = run([...base, "--subpackage", `levels=${levels}`, "--json"]);
  assert.equal(JSON.parse(json.out).sizes.subpackages.levels > 0, true);

  for (const value of ["levels", "=dir", "levels="]) {
    const wrong = run([...base, "--subpackage", value]);
    assert.equal(wrong.code, 2, value);
    assert.match(wrong.err, /--subpackage expects <name>=<dir>/);
  }
  const reserved = run([...base, "--subpackage", `engine=${levels}`]);
  assert.equal(reserved.code, 1);
  assert.match(reserved.err, /used by the export itself/);
  assert.ok(run(["--help"]).out.includes("--subpackage <name>=<dir>"));
});

test("TikTok next steps name ttmg, and --json prints machine-readable output", (t) => {
  const workspace = makeWorkspace(t);
  const text = run(["export", "--bundle", workspace.bundleDir, "--platform", "tiktok", "--appid", "client-key",
    "--output", workspace.outputDir("tiktok"), "--brotli-quality", "4"]);
  assert.match(text.out, /ttmg init/);
  assert.match(text.out, validationNote("tiktok"));
  const json = run(["export", "--bundle", workspace.bundleDir, "--platform", "douyin", "--appid", "tt1",
    "--output", workspace.outputDir("douyin"), "--brotli-quality", "4", "--json"]);
  const parsed = JSON.parse(json.out);
  assert.equal(parsed.platform, "douyin");
  assert.equal(parsed.report.engineModule.evalSites, 1);
});

test("export errors are reported with a hint and exit code 1; usage errors with 2", (t) => {
  const workspace = makeWorkspace(t);
  const missing = run(["export", "--bundle", workspace.bundleDir, "--platform", "wechat", "--output", workspace.outputDir("w")]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /error: an App ID is required/);
  assert.match(missing.err, /hint: /);
  assert.equal(run(["export", "--platform", "wechat"]).code, 2);
  assert.equal(run(["frobnicate"]).code, 2);
  assert.equal(run(["inspect"]).code, 2);
});

test("inspect describes a bundle and writes nothing", (t) => {
  const workspace = makeWorkspace(t);
  const result = run(["inspect", "--bundle", workspace.bundleDir]);
  assert.equal(result.code, 0);
  assert.match(result.out, /Executable\s+HelloMiniGame/);
  assert.match(result.out, /Support matrix\s+listed/);
  assert.match(result.out, /Bridge\s+ABI 2, runtime schema 2/);
  assert.match(result.out, /Result\s+exportable/);
  const json = JSON.parse(run(["inspect", "--bundle", workspace.bundleDir, "--json"]).out);
  assert.equal(json.policy.ok, true);
  assert.equal(json.inSupportMatrix, true);
});

test("the executable entry point works as a process", () => {
  const result = spawnSync(process.execPath, [join(REPO_ROOT, "bin", "defold-minigame.mjs"), "--version"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), loadSupportMatrix().toolVersion);
});

test("bob arguments request a single-threaded release HTML5 bundle", () => {
  const args = buildBobArguments({ bobJar: "/x/bob.jar", projectDir: "/p", bundleOutput: "/o", extraArguments: ["--verbose"] });
  assert.deepEqual(args, ["-Djava.awt.headless=true", "-cp", "/x/bob.jar", "com.dynamo.bob.Bob", "--root", "/p", "--platform", "wasm-web",
    "--architectures", "wasm-web", "--variant", "release", "--bundle-output", "/o", "--verbose", "resolve", "build", "bundle"]);
});

test("build runs bob.jar, finds the bundle it wrote, and exports it", (t) => {
  const workspace = makeWorkspace(t);
  const project = join(workspace.root, "project");
  mkdirSync(project);
  writeFileSync(join(project, "game.project"), "[project]\ntitle = Hello\n");
  const jar = join(workspace.root, "bob.jar");
  writeFileSync(jar, "not a real jar");

  const seen = [];
  const bundleDir = buildBundle({
    projectDir: project, bobJar: jar, bundleOutput: join(workspace.root, "bob-out"), java: "/opt/java",
    spawn(command, args, options) {
      seen.push({ command, args, cwd: options.cwd });
      // bob writes <bundle-output>/<Project Title>/
      makeBundle({ directory: join(args[args.indexOf("--bundle-output") + 1], "Hello") });
      return { status: 0 };
    },
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].command, "/opt/java");
  assert.equal(seen[0].cwd, project);
  assert.equal(bundleDir, join(workspace.root, "bob-out", "Hello"));
  assert.equal(locateBundle(bundleDir), bundleDir);
});

test("build reports a missing project, a missing jar, and a failing bob", (t) => {
  const workspace = makeWorkspace(t);
  const project = join(workspace.root, "project");
  mkdirSync(project);
  const jar = join(workspace.root, "bob.jar");
  const output = join(workspace.root, "bob-out");
  assert.throws(() => buildBundle({ projectDir: project, bobJar: jar, bundleOutput: output }), /no game\.project/);
  writeFileSync(join(project, "game.project"), "[project]\n");
  assert.throws(() => buildBundle({ projectDir: project, bobJar: jar, bundleOutput: output }), /bob jar was not found/);
  writeFileSync(jar, "");
  assert.throws(() => buildBundle({ projectDir: project, bobJar: jar, bundleOutput: output, spawn: () => ({ status: 3 }) }),
    /Bob exited with status 3/);
  assert.throws(() => buildBundle({ projectDir: project, bobJar: jar, bundleOutput: output, spawn: () => ({ error: new Error("ENOENT") }) }),
    /could not start java/);
  assert.throws(() => buildBundle({ projectDir: project, bobJar: jar, bundleOutput: output, spawn: () => ({ status: 0 }) }),
    /no HTML5 bundle was found/);
});

test("the build command goes from a project folder to an exported package", (t) => {
  const workspace = makeWorkspace(t);
  const project = join(workspace.root, "project");
  mkdirSync(project);
  writeFileSync(join(project, "game.project"), "[project]\ntitle = Hello\n");
  const jar = join(workspace.root, "bob.jar");
  writeFileSync(jar, "");
  // A stand-in for `java`: copies a prepared bundle to where bob would write it.
  const settings = join(project, "wechat.settings");
  writeFileSync(settings, "[liveupdate]\nenabled = 1\n");
  const prepared = makeBundle({ directory: join(workspace.root, "prepared", "Hello") });
  const fakeJava = join(workspace.root, process.platform === "win32" ? "fake-java.exe" : "fake-java.sh");
  let io = {};
  if (process.platform === "win32") {
    io = {
      spawn(command, args) {
        assert.equal(command, fakeJava);
        const out = args[args.indexOf("--bundle-output") + 1];
        mkdirSync(out, { recursive: true });
        cpSync(prepared.directory, join(out, "Hello"), { recursive: true });
        return { status: 0 };
      },
    };
  } else {
    writeFileSync(fakeJava, [
      "#!/bin/sh",
      "out=\"\"",
      "while [ $# -gt 0 ]; do",
      "  if [ \"$1\" = \"--bundle-output\" ]; then out=\"$2\"; fi",
      "  shift",
      "done",
      `mkdir -p "$out" && cp -R "${prepared.directory}" "$out/Hello"`,
      "",
    ].join("\n"));
    chmodSync(fakeJava, 0o755);
  }

  const result = run(["build", "--project", project, "--bob", jar, "--java", fakeJava, "--platform", "wechat",
    "--appid", APP_ID, "--output", workspace.outputDir("wechat"), "--brotli-quality", "4",
    "--settings", settings, "--all-packages", "--lib-version", "3.5.1"], io);
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /running: .*fake-java\.(?:sh|exe) -Djava\.awt\.headless=true -cp .* com\.dynamo\.bob\.Bob/);
  assert.ok(result.err.includes(`--settings ${settings} --all-packages`));
  assert.match(result.out, /Exported HelloMiniGame/);
  const projectConfig = JSON.parse(readFileSync(join(workspace.outputDir("wechat"), "project.config.json"), "utf8"));
  assert.equal(projectConfig.appid, APP_ID);
  assert.equal(projectConfig.libVersion, "3.5.1");
  assert.ok(prepared.directory);
});

test("inspection and export reject legacy input and do not inherit SHA evidence", (t) => {
  const legacy = makeWorkspace(t, { defoldVersion: "1.14.1" });
  assert.equal(run(["inspect", "--bundle", legacy.bundleDir]).code, 1);
  const ws = makeWorkspace(t);
  const file = join(ws.bundleDir, "dmloader.js");
  const sha = loadSupportMatrix().engines[0].engineSha1;
  writeFileSync(file, readFileSync(file, "utf8").replaceAll(sha, "a".repeat(40)));
  const inspected = JSON.parse(run(["inspect", "--bundle", ws.bundleDir, "--json"]).out);
  assert.equal(inspected.bridgeAbi, 2);
  assert.equal(inspected.runtimeSchema, 2);
  assert.equal(inspected.inSupportMatrix, false);
  const args = ["export", "--bundle", ws.bundleDir, "--appid", APP_ID, "--platform", "wechat",
    "--output", ws.outputDir("wechat")];
  const result = run(args);
  assert.equal(result.code, 0);
  assert.match(result.out, /No validation record/);
  assert.doesNotMatch(result.out, /have run in the simulator/);
  assert.notEqual(run([...args, "--allow-missing-bridge"]).code, 0);
});
