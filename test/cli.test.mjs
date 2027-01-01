import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { main } from "../src/cli.mjs";
import { createLogger } from "../src/core/logger.mjs";
import { REPO_ROOT, loadSupportMatrix } from "../src/core/meta.mjs";
import { findLua } from "../scripts/lib/lua_tools.mjs";
import { buildBundle, buildBobArguments } from "../src/engine/bob_builder.mjs";
import { locateBundle } from "../src/engine/bundle_reader.mjs";
import { DEFOLD_VERSION, makeBundle, readFakeGlue } from "./helpers/bundle_fixture.mjs";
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

test("subcommands own their arguments and forward engine flags without consuming CLI options", (t) => {
  const ws = makeWorkspace(t);
  const args = ["export", "--bundle", ws.bundleDir, "--platform=wechat", "--appid", APP_ID,
    "--output", ws.outputDir("wechat"), "--no-brotli", "--json"];
  const exported = run([...args, "--engine-arg", "--a", "--engine-arg=--json"]);
  assert.equal(exported.code, 0, exported.err);
  assert.equal(JSON.parse(exported.out).platform, "wechat");
  const boot = readFileSync(join(ws.outputDir("wechat"), "js/boot_config.js"), "utf8");
  const config = JSON.parse(boot.slice("export default ".length).trim().replace(/;$/, ""));
  assert.deepEqual(config.extraEngineArguments, ["--a", "--json"]);
  assert.equal(run([...args, "--engine-arg", "--json"]).code, 2);
  assert.match(run(["inspect", "--force", "--bundle", ws.bundleDir]).err, /unknown option.*--force/);
  assert.equal(run(["inspect", "--bundle"]).code, 2);
});

test("prints the version from the support matrix and the help text", () => {
  assert.deepEqual(run(["--version"]), { code: 0, out: loadSupportMatrix().toolVersion, err: "" });
  const help = run(["--help"]);
  assert.equal(help.code, 0);
  for (const word of ["export", "build", "inspect"]) {
    assert.ok(help.out.includes(word), word);
  }
  assert.equal(run([]).code, 2);
  assert.match(run(["build", "--help"]).out, /--bob/);
  assert.match(run(["export", "--help"]).out, /--platform/);
  assert.doesNotMatch(run(["inspect", "--help"]).out, /--bob|--platform|--force/);
});

test("WeChat notification requirement rejects standard engines before publishing", (t) => {
  const ws = makeWorkspace(t);
  const profile = join(ws.root, "export.json");
  writeFileSync(profile, JSON.stringify({ wechat: { requireNotify: true } }));
  const args = ["export", "--bundle", ws.bundleDir, "--platform", "wechat", "--appid", APP_ID,
    "--output", ws.outputDir("wechat")];
  for (const flags of [["--message-delivery", "native"], ["--require-notify"], ["--config", profile]]) {
    const result = run([...args, ...flags]);
    assert.notEqual(result.code, 0);
    assert.match(result.err, /notification extension/);
    assert.equal(existsSync(ws.outputDir("wechat")), false);
  }
  const polling = run([...args, "--config", profile, "--message-delivery", "polling", "--json"]);
  assert.equal(polling.code, 0, polling.err);
  assert.equal(JSON.parse(polling.out).report.messageDelivery, "polling");
  assert.match(run([...args, "--message-delivery", "auto"]).err, /polling or native/);
  assert.throws(() => ws.export("douyin", { messageDelivery: "native" }), /only supported for WeChat/);
  assert.throws(() => ws.export("douyin", { requireNotify: true }), /only supported for WeChat/);
  assert.throws(() => ws.export("wechat", { requireNotify: "false" }), /must be a boolean/);
});

test("diagnostics flags override profile defaults and stay disabled by default", (t) => {
  const ws = makeWorkspace(t);
  const profile = join(ws.root, "export.json");
  writeFileSync(profile, JSON.stringify({ wechat: { diagnostics: true } }));
  const args = ["export", "--bundle", ws.bundleDir, "--platform", "wechat", "--appid", APP_ID,
    "--output", ws.outputDir("wechat"), "--brotli-quality", "4"];
  const config = () => JSON.parse(readFileSync(join(ws.outputDir("wechat"), "js/boot_config.js"), "utf8")
    .slice("export default ".length).trim().replace(/;$/, ""));
  for (const [flags, expected] of [[[], false], [["--diagnostics"], true],
    [["--config", profile], true], [["--config", profile, "--no-diagnostics"], false]]) {
    const result = run([...args, ...flags]);
    assert.equal(result.code, 0, result.err);
    assert.equal(config().diagnostics, expected);
  }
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
  assert.match(result.out, /No validation record for this engine build/);
  assert.ok(existsSync(join(workspace.outputDir("wechat"), "game.json")));
});

test("export reads a selected profile relative to its file and flags override its defaults", (t) => {
  const workspace = makeWorkspace(t);
  const dir = join(workspace.root, "profile folder");
  mkdirSync(dir);
  const config = join(dir, "minigame.export.json");
  const profile = {
    wechat: { appId: "profile-id", outputDir: "out", orientation: "portrait", bootLayout: "main", autoExport: false },
    douyin: { appId: "different-id", outputDir: "other" },
  };
  writeFileSync(config, JSON.stringify(profile));
  const bundleOutput = join(workspace.root, "html5 output");
  cpSync(workspace.bundleDir, join(bundleOutput, "HelloMiniGame"), { recursive: true });
  const args = ["export", "--bundle", bundleOutput, "--platform", "wx", "--config", config, "--no-brotli"];
  const result = run([...args, "--orientation", "landscape", "--appid", APP_ID]);
  assert.equal(result.code, 0, result.err);
  const game = JSON.parse(readFileSync(join(dir, "out/game.json"), "utf8"));
  assert.deepEqual(game, { deviceOrientation: "landscape", iOSHighPerformance: true, subpackages: [] });
  assert.equal(JSON.parse(readFileSync(join(dir, "out/project.config.json"), "utf8")).appid, APP_ID);
  assert.equal(existsSync(join(dir, "other")), false);

  assert.match(run([...args, "--platform", "tiktok"]).err, /has no tiktok profile/);
  writeFileSync(config, JSON.stringify({ ...profile, douyin: { bootLayout: "main" } }));
  assert.match(run(args).err, /douyin.*bootLayout/);
});

test("export refuses to guess between multiple bundles in the Bob output directory", (t) => {
  const workspace = makeWorkspace(t);
  const bundleOutput = join(workspace.root, "html5 output");
  for (const name of ["first", "second"]) {
    cpSync(workspace.bundleDir, join(bundleOutput, name), { recursive: true });
  }
  const result = run(["export", "--bundle", bundleOutput, "--platform", "tiktok",
    "--appid", APP_ID, "--output", workspace.outputDir("out"), "--no-brotli"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /multiple HTML5 bundles/);
});

test("Bob output discovery does not follow links out of the specified container", (t) => {
  const workspace = makeWorkspace(t);
  const bundleOutput = join(workspace.root, "html5 output");
  mkdirSync(bundleOutput);
  const alias = join(bundleOutput, "linked bundle");
  symlinkSync(workspace.bundleDir, alias, "junction");
  assert.throws(() => locateBundle(bundleOutput), /no HTML5 bundle/);
  assert.equal(locateBundle(alias), alias);
});

test("the Defold 1.14.2 Release hook passes its native output directory to the CLI", (t) => {
  const lua = findLua();
  if (!lua) return t.skip("no Lua interpreter is installed");
  const result = spawnSync(lua, ["test/lua/editor_hook.lua"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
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
  assert.ok(run(["export", "--help"]).out.includes("--subpackage <name>=<dir>"));
});

test("TikTok next steps name ttmg, and --json prints machine-readable output", (t) => {
  const workspace = makeWorkspace(t);
  const text = run(["export", "--bundle", workspace.bundleDir, "--platform", "tiktok", "--appid", "client-key",
    "--output", workspace.outputDir("tiktok"), "--brotli-quality", "4"]);
  assert.match(text.out, /ttmg init/);
  assert.match(text.out, /No validation record for this engine build/);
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
  assert.match(result.out, /Support matrix\s+not listed/);
  assert.match(result.out, /Bridge\s+ABI 2, runtime schema 2/);
  assert.match(result.out, /Result\s+exportable/);
  const json = JSON.parse(run(["inspect", "--bundle", workspace.bundleDir, "--json"]).out);
  assert.equal(json.policy.ok, true);
  assert.equal(json.inSupportMatrix, false);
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

test("build validates export options before invoking Bob", (t) => {
  const ws = makeWorkspace(t);
  const output = ws.outputDir("wechat");
  const inputs = ["build", "--project", ws.root, "--bob", "unused.jar", "--appid", APP_ID, "--output", output];
  for (const [flags, message] of [
    [["--platform", "constructor"], /unknown platform/],
    [["--platform", "wechat", "--start-timeout-ms", "abc"], /startup timeout/],
    [["--platform", "wechat", "--variant", "profile"], /variant/],
  ]) {
    let invocations = 0;
    const result = run([...inputs, ...flags], { spawn() { invocations++; } });
    assert.notEqual(result.code, 0);
    assert.match(result.err, message);
    assert.equal(invocations, 0);
    assert.equal(existsSync(output), false);
  }
});

test("JSON build assigns both Bob output streams to diagnostics", (t) => {
  const ws = makeWorkspace(t);
  writeFileSync(join(ws.root, "game.project"), "[project]\ntitle = Hello\n");
  const jar = join(ws.root, "bob.jar");
  writeFileSync(jar, "");
  const result = run(["build", "--project", ws.root, "--bob", jar, "--platform", "wechat",
    "--appid", APP_ID, "--output", ws.outputDir("wechat"), "--brotli-quality", "4", "--json"], {
    spawn(_java, args, { stdio }) {
      assert.deepEqual(stdio, ["ignore", process.stderr, process.stderr]);
      const output = args[args.indexOf("--bundle-output") + 1];
      cpSync(ws.bundleDir, join(output, "Hello"), { recursive: true });
      return { status: 0 };
    },
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(JSON.parse(result.out).platform, "wechat");
});

test("legacy options before a command select the same scoped action", (t) => {
  const ws = makeWorkspace(t);
  const normal = run(["inspect", "--bundle", ws.bundleDir, "--json"]);
  assert.equal(normal.code, 0);
  assert.deepEqual(run(["--json", "--bundle", ws.bundleDir, "inspect"]), normal);
  assert.deepEqual(run(["--bundle=" + ws.bundleDir, "inspect", "--json"]), normal);
  const result = run(["--name", "inspect", "--platform", "wechat", "export", "--bundle", ws.bundleDir,
    "--appid", APP_ID, "--output", ws.outputDir("wechat"), "--brotli-quality", "4"]);
  assert.equal(result.code, 0, result.err);
  const config = JSON.parse(readFileSync(join(ws.outputDir("wechat"), "project.config.json"), "utf8"));
  assert.equal(config.projectname, "inspect");
});

test("native, polling and failed native builds isolate inputs and keep the last good output", (t) => {
  const ws = makeWorkspace(t);
  const project = join(ws.root, "game");
  const output = ws.outputDir("wechat");
  const jar = join(ws.root, "bob.jar");
  mkdirSync(join(project, "other"), { recursive: true });
  writeFileSync(jar, "");
  writeFileSync(join(project, "game.project"), "[project]\ntitle = Sample\n");
  writeFileSync(join(project, "other/ext.manifest"), "name: Other");
  writeFileSync(join(project, ".defignore"), "/omit\n");
  writeFileSync(join(project, "omit"), "ignore me");
  const packages = join(project, "packages.json");
  const settings = join(project, "overlay.settings");
  writeFileSync(settings, "[liveupdate]\nenabled = 1\n");
  writeFileSync(packages, JSON.stringify({ subpackages: { next: { archive: "build/packages/next.zip" } } }));
  const nativeBundle = makeBundle({ directory: join(ws.root, "native"), glue: readFakeGlue() +
    "\nModule.mgBindPump; Module.mgUnbindPump; Module.mgPumpReady; Module._NotifyPumpReady=wasmExports.run;" });
  let staged;
  let failure;
  const io = { spawn(_, args) {
    const root = args[args.indexOf("--root") + 1];
    const native = root !== project;
    assert.equal(readFileSync(join(root, "other/ext.manifest"), "utf8"), "name: Other");
    if (native) {
      staged = root;
      assert.equal(existsSync(join(root, "omit")), false);
      assert.match(readFileSync(join(root, "defold2mini_notify/ext.manifest"), "utf8"), /MinigameNotify/);
      assert.match(readFileSync(join(root, "defold2mini_notify/src/notify.cpp"), "utf8"), /NotifyPumpReady/);
    }
    assert.equal(args[args.indexOf("--settings") + 1], join(root, "overlay.settings"));
    if (failure === "bob") return { status: 1 };
    assert.ok(args.includes("--all-packages"));
    if (failure !== "archive") {
      mkdirSync(join(root, "build/packages"), { recursive: true });
      writeFileSync(join(root, "build/packages/next.zip"), native ? "native" : "polling");
    }
    const out = args[args.indexOf("--bundle-output") + 1];
    cpSync(native ? nativeBundle.directory : ws.bundleDir, join(out, "App"), { recursive: true });
    return { status: 0 };
  } };
  for (const [mode, issue] of [["native"], ["polling"], ["native", "archive"], ["native", "bob"], ["native"]]) {
    failure = issue;
    const result = run(["build", "--project", project, "--bob", jar, "--platform", "wechat", "--appid", APP_ID,
      "--output", output, "--message-delivery", mode, "--settings", settings,
      "--all-packages", "--package-config", packages, "--json"], io);
    assert.equal(result.code, failure ? 1 : 0, result.err);
    if (failure === "archive") assert.match(result.err, /needs an existing .zip archive/);
    if (!failure) assert.equal(JSON.parse(result.out).report.messageDelivery, mode);
    assert.equal(readFileSync(join(output, "next/content.zip"), "utf8"), failure ? "polling" : mode);
    assert.equal(existsSync(staged), false);
    assert.equal(existsSync(join(project, "defold2mini_notify")), false);
    assert.equal(existsSync(join(output, "js/notify.js")), !failure && mode === "native");
    assert.equal(readFileSync(join(project, ".defignore"), "utf8"), "/omit\n");
  }
});
