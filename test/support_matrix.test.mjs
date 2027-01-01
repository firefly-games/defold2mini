/**
 * support-matrix.json is the single source of truth for versions, platform
 * contracts, and how far each of them has been validated. These tests fail
 * when the code, the Lua module, or the documents say something else.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { renderApi } from "../scripts/generate_api_docs.mjs";
import { readLuaApi } from "../scripts/lib/lua_api.mjs";
import { readRepoText } from "../src/core/fs.mjs";
import { REPO_ROOT, getRepositoryUrl, loadPackageJson, loadSupportMatrix } from "../src/core/meta.mjs";
import { detectLoaderGeneration, LOADER_GENERATIONS } from "../src/engine/module_composer.mjs";
import { BLOCKING_FEATURES } from "../src/engine/wasm_scanner.mjs";
import { MANIFEST_SCHEMA } from "../src/exporter/publisher.mjs";
import { getPlatform, PLATFORM_NAMES } from "../src/platforms.mjs";
import { DEFOLD_RELEASES, FIXTURES, readLoaderTemplate } from "./helpers/bundle_fixture.mjs";

const matrix = loadSupportMatrix();
const read = readRepoText;
const pkg = loadPackageJson();
const lua = read("minigame/sdk.lua");
const platformRuntime = read("runtime/js/host.js");

const READMES = ["README.md", "README_zh.md"];
const DOCUMENTS = [
  ...READMES,
  "THIRD_PARTY_NOTICES.md",
  ...readdirSync(join(REPO_ROOT, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`),
  // What an AI coding agent reads instead of the documents; test/skill.test.mjs covers the rest of it.
  "skills/defold-minigame/SKILL.md",
];

test("the tool version is the same everywhere it is written", () => {
  assert.match(matrix.toolVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.version, matrix.toolVersion, "package.json version");
  assert.ok(lua.includes(`VERSION = "${matrix.toolVersion}"`));
  assert.ok(read("game.project").includes("version = " + matrix.toolVersion));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, matrix.toolVersion);
  assert.equal(lock.packages[""].version, matrix.toolVersion);
  for (const file of READMES) {
    assert.ok(read(file).includes(`v${matrix.toolVersion}`), `${file} does not name v${matrix.toolVersion}`);
  }
});

test("both sides of the Lua bridge speak the ABI in the matrix", () => {
  assert.ok(Number.isInteger(matrix.bridgeAbi) && matrix.bridgeAbi >= 1);
  assert.ok(platformRuntime.includes(`config.bridgeAbi !== ${matrix.bridgeAbi}`));
  assert.ok(read("runtime/js/transport.js").includes(`"abi":${matrix.bridgeAbi}}`));
  assert.ok(lua.includes("ABI = transport.ABI"));
  assert.ok(read("minigame/internal/transport.lua").includes(`ABI = ${matrix.bridgeAbi},`));
});

test("the runtime and manifest schemas match the matrix", () => {
  assert.ok(platformRuntime.includes(`config.schema !== ${matrix.runtimeSchema}`));
  assert.equal(MANIFEST_SCHEMA, matrix.outputManifestSchema);
});

test("every platform has a contract, a runtime entry, and the same values in the exporter", () => {
  assert.deepEqual(Object.keys(matrix.platformContracts).sort(), [...PLATFORM_NAMES].sort());
  for (const name of PLATFORM_NAMES) {
    const contract = matrix.platformContracts[name];
    for (const field of ["displayName", "apiNamespace", "nativeWebAssembly", "subpackageField", "devtool", "supportTier"]) {
      assert.equal(typeof contract[field], "string", `${name}.${field}`);
    }
    const limits = contract.packageLimitsBytes;
    assert.ok(Number.isInteger(limits.main) && Number.isInteger(limits.total) && limits.main <= limits.total, `${name} limits`);
    assert.ok(["fs", "storage", "memory"].includes(contract.defaults.persistence), `${name} persistence`);
    assert.equal(typeof contract.defaults.engineAudio, "boolean", `${name} engineAudio`);

    const platform = getPlatform(name);
    assert.equal(platform.apiNamespace, contract.apiNamespace);
    assert.equal(platform.subpackageField, contract.subpackageField);
    assert.deepEqual(platform.limits, limits);
    assert.deepEqual(platform.defaults, contract.defaults);

    const templates = join(REPO_ROOT, "src", "exporter", "templates", name);
    assert.ok(existsSync(join(templates, "project.config.json.template")));
    assert.equal(existsSync(join(templates, "project.private.config.json.template")), platform.hasPrivateConfig);
    assert.ok(platformRuntime.includes(contract.nativeWebAssembly), `host.js knows ${contract.nativeWebAssembly}`);
  }
});

test("candidate docs distinguish the local package from published versions", () => {
  for (const file of READMES) {
    assert.match(read(file), /npm pack/);
    assert.match(read(file), /minigame\.sdk/);
    assert.doesNotMatch(read(file), /minigame\.minigame|allow-missing-bridge/);
  }
});
test("validation levels use the agreed words, and a tier is not ahead of its evidence", () => {
  for (const [name, contract] of Object.entries(matrix.platformContracts)) {
    assert.deepEqual(Object.keys(contract.validation).sort(), ["devtoolCompile", "exportSmoke", "realDevice", "simulatedHost"], name);
    for (const [level, value] of Object.entries(contract.validation)) {
      assert.ok(["automated", "verified", "not-run"].includes(value), `${name}.${level} = ${value}`);
    }
    assert.ok(["experimental", "supported"].includes(contract.supportTier), `${name}.supportTier`);
    if (contract.supportTier !== "experimental") {
      assert.equal(contract.validation.devtoolCompile, "verified", `${name} is ${contract.supportTier} without a developer-tool run`);
      assert.equal(contract.validation.realDevice, "verified", `${name} is ${contract.supportTier} without a device run`);
    }
  }
  for (const engine of matrix.engines) {
    assert.match(engine.wasmSha256, /^[a-f0-9]{64}$/);
    assert.match(engine.glueSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(
      Object.keys(engine.validation).sort(),
      ["devtool", "realDevice", "staticContract", "wasmFeatureScan"],
      engine.defoldVersion,
    );
    for (const level of ["staticContract", "wasmFeatureScan"]) {
      assert.ok(["verified", "not-run"].includes(engine.validation[level]), `${engine.defoldVersion}.${level}`);
    }
    // A developer tool and a device are a platform's: each level is kept per platform.
    for (const level of ["devtool", "realDevice"]) {
      assert.deepEqual(Object.keys(engine.validation[level]).sort(), [...PLATFORM_NAMES].sort(), `${engine.defoldVersion}.${level}`);
      for (const [name, value] of Object.entries(engine.validation[level])) {
        assert.ok(["verified", "not-run"].includes(value), `${engine.defoldVersion}.${level}.${name} = ${value}`);
      }
    }
  }
});

test("every claim of a run in a host has a recorded run, and the reverse", () => {
  assert.ok(Array.isArray(matrix.hostRuns));
  const versions = new Set(matrix.engines.map((engine) => engine.defoldVersion));
  for (const run of matrix.hostRuns) {
    assert.match(run.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(PLATFORM_NAMES.includes(run.platform), `host run on an unknown platform ${run.platform}`);
    assert.match(run.engineSha1, /^[0-9a-f]{40}$/);
    assert.ok(["stable", "beta", "alpha"].includes(run.channel));
    for (const field of ["host", "defoldVersion", "bundle", "result"]) assert.ok(String(run[field]).length > 3, `host run ${field}`);
    assert.ok(Array.isArray(run.checks) && run.checks.length > 0);
    assert.ok(run.zh && run.zh.bundle && run.zh.result, "a host run is described in Chinese as well");
    // A run on phones names the systems it ran on.
    if (run.devices !== undefined) {
      assert.ok(Array.isArray(run.devices) && run.devices.length > 0, "devices lists the phone systems of a run");
      for (const system of run.devices) assert.ok(["iOS", "Android"].includes(system), `unknown phone system ${system}`);
    }
    if (run.channel === "stable") {
      assert.ok(versions.has(run.defoldVersion), `a stable run of Defold ${run.defoldVersion}, which the matrix does not list`);
      const engine = matrix.engines.find((entry) => entry.defoldVersion === run.defoldVersion);
      assert.equal(engine.engineSha1, run.engineSha1);
      assert.equal(engine.validation.devtool[run.platform], "verified", `${run.defoldVersion} ran in the ${run.platform} tool`);
    }
  }
  // Nothing is "verified" on the strength of a claim alone.
  const ran = (version, platform) => matrix.hostRuns.some((run) => run.defoldVersion === version && run.platform === platform && run.channel === "stable");
  for (const engine of matrix.engines) {
    for (const [platform, value] of Object.entries(engine.validation.devtool)) {
      if (value === "verified") assert.ok(ran(engine.defoldVersion, platform), `${engine.defoldVersion} claims the ${platform} tool without a recorded run`);
    }
  }
  // A device is claimed exactly where a recorded run names an iOS and an Android phone.
  const onPhones = (version, platform) => matrix.hostRuns.some((run) => run.defoldVersion === version && run.platform === platform
    && run.channel === "stable" && ["iOS", "Android"].every((system) => (run.devices || []).includes(system)));
  for (const engine of matrix.engines) {
    for (const [platform, value] of Object.entries(engine.validation.realDevice)) {
      assert.equal(value === "verified", onPhones(engine.defoldVersion, platform), `${engine.defoldVersion}: realDevice.${platform} and the recorded runs disagree`);
    }
  }
  for (const [name, contract] of Object.entries(matrix.platformContracts)) {
    const anywhere = matrix.hostRuns.some((run) => run.platform === name);
    assert.equal(contract.validation.devtoolCompile === "verified", anywhere, `${name}: devtoolCompile and the recorded runs disagree`);
    const onDevice = matrix.engines.some((engine) => engine.validation.realDevice[name] === "verified");
    assert.equal(contract.validation.realDevice === "verified", onDevice, `${name}: realDevice and the engines disagree`);
  }
});

test("no listed engine needs a custom build", () => {
  assert.equal(matrix.requiresCustomEngineBuild, false);
  for (const engine of matrix.engines) {
    assert.deepEqual(engine.wasm.blockingFeatures, [], engine.defoldVersion);
    for (const feature of engine.wasm.features) {
      assert.ok(!BLOCKING_FEATURES.includes(feature), `${engine.defoldVersion} lists the blocking feature ${feature}`);
    }
    assert.equal(engine.architecture, "wasm-web");
  }
});

test("every engine in the matrix has its real loader vendored for the host tests, for each active version", () => {
  const versions = matrix.engines.map((engine) => engine.defoldVersion);
  assert.equal(new Set(versions).size, versions.length, "a Defold version is listed twice");
  assert.deepEqual(versions, ["1.14.2"]);

  for (const engine of matrix.engines) {
    const release = DEFOLD_RELEASES[engine.defoldVersion];
    assert.match(engine.engineSha1, /^[0-9a-f]{40}$/);
    assert.equal(release.sdkSha1, engine.engineSha1, `${engine.defoldVersion}: sha1 in test/helpers/bundle_fixture.mjs`);
    assert.equal(release.loaderGeneration, engine.loaderGeneration, `${engine.defoldVersion}: loader generation in the fixtures`);
    assert.ok(engine.loaderGeneration in LOADER_GENERATIONS, `${engine.defoldVersion}: unknown loader generation`);
    assert.ok(existsSync(join(FIXTURES, `defold-${engine.defoldVersion}`, "dmloader.template.js")));
    // What the matrix says about the loader is what the exporter detects in the real file.
    assert.equal(detectLoaderGeneration(readLoaderTemplate(engine.defoldVersion)), engine.loaderGeneration);
    assert.match(engine.analysedOn, /^\d{4}-\d{2}-\d{2}$/);
  }
});

test("README status and active engine match the candidate", () => {
  for (const file of READMES) {
    const text = read(file);
    for (const [name, contract] of Object.entries(matrix.platformContracts)) {
      assert.ok(text.includes(`| ${name} | ${contract.validation.devtoolCompile} | ${contract.validation.realDevice} |`));
    }
    assert.ok(text.includes(matrix.engines[0].engineSha1));
  }
});
test("the documents point at the repository named in package.json", () => {
  assert.equal(pkg.repository.type, "git");
  const repository = getRepositoryUrl();
  assert.match(repository, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
  const others = new Set([
    "https://github.com/AnranS/godot_for_minigame",
    "https://github.com/defold/defold",
    "https://github.com/wechat-miniprogram/minigame-api-typings",
    "https://github.com/wechat-miniprogram/minigame-tuanjie-transform-sdk",
  ]);
  let own = 0;
  for (const file of DOCUMENTS) {
    for (const [address] of read(file).matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+/g)) {
      const bare = address.replace(/\.git$/, "");
      if (bare === repository) own += 1;
      else assert.ok(others.has(bare), `${file}: ${address} is neither this repository nor a known reference`);
    }
  }
  assert.ok(own >= 4, "the quick starts and READMEs tell the reader where to clone from");
});

test("the API reference is generated from the Lua module and is current", () => {
  assert.equal(read("docs/API.md"), renderApi("en"), "docs/API.md is stale; run node scripts/generate_api_docs.mjs");
  assert.equal(read("docs/API_zh.md"), renderApi("zh"), "docs/API_zh.md is stale; run node scripts/generate_api_docs.mjs");

  const api = readLuaApi();
  const zh = JSON.parse(read("scripts/lib/api_zh.json"));
  const names = api.groups.flatMap((group) => group.functions.map((record) => record.name));
  assert.deepEqual(Object.keys(zh.functions).sort(), [...names].sort(), "scripts/lib/api_zh.json: one description per function");
  assert.deepEqual(Object.keys(zh.methods).sort(), api.methods.map((record) => record.key).sort());
  for (const language of ["en", "zh"]) {
    const destroy = renderApi(language).split("object:destroy(owner, callback)")[1]?.split("###")[0];
    for (const term of ["accepted", "callback(owner, data, err)", "BUSY", "HOST_ERROR", "OUTCOME_UNKNOWN", "detach", "Promise"]) {
      assert.ok(destroy?.includes(term), language + " destroy contract missing " + term);
    }
  }
  for (const group of api.groups) assert.ok(zh.groups[group.title], `scripts/lib/api_zh.json: no translation for the group "${group.title}"`);
  for (const record of [...api.groups.flatMap((group) => group.functions), ...api.methods]) {
    assert.ok(record.description.length > 0, `${record.signature} has no doc comment`);
  }
});

test("example uses one pump and forwards messages from both component types", () => {
  assert.equal(read("example/api/main.collection").match(/pump\.go/g).length, 1);
  for (const ext of ["script", "gui_script"]) {
    const source = read("example/api/apitest." + ext);
    assert.match(source, /sdk\.on_message/);
    assert.match(source, /sdk\.detach/);
  }
});
test("the example project's files point at files that exist", () => {
  const project = read("game.project");
  assert.match(project, /^main_collection = \/example\/api\/main\.collectionc$/m);
  assert.match(project, /^game_binding = \/example\/api\/input\/game\.input_bindingc$/m);
  assert.ok(existsSync(join(REPO_ROOT, "example/api/input/game.input_binding")));
  assert.ok(read(".defignore").split("\n").includes("/example/island"));
  assert.match(project, /^include_dirs = minigame$/m, "the repository is also the library a game depends on");
  assert.match(project, /^shared_state = 1$/m);
  assert.equal(JSON.parse(read("minigame.export.json")).wechat.messageDelivery, "native");
  assert.match(read("minigame/editor/export.editor_script"), /values\.messageDelivery/);
  assert.ok(!existsSync(join(REPO_ROOT, "minigame_notify/ext.manifest")));
  assert.match(read("minigame_notify/ext.manifest.in"), /MinigameNotify/);
  assert.ok(pkg.files.includes("minigame_notify"));
  assert.doesNotMatch(read("minigame_notify/src/notify.cpp"), /Soak|mallinfo/);
  for (const [file, pattern] of [
    ["example/api/main.collection", /prototype: "(\/[^"]+)"/g],
    ["example/api/apitest.go", /component: "(\/[^"]+)"/g],
    ["example/api/apitest.go", /sound: \\"(\/[^"\\]+)\\"/g],
    ["example/api/apitest.gui", /(?:script|font): "(\/example\/api\/[^"]+)"/g],
  ]) {
    const references = [...read(file).matchAll(pattern)].map((match) => match[1]);
    assert.ok(references.length > 0, `${file}: no references found`);
    for (const reference of references) assert.ok(existsSync(join(REPO_ROOT, reference)), `${file} refers to ${reference}`);
  }
  // Folders that are not part of the Defold project are kept out of its build.
  for (const entry of read(".defignore").split("\n").filter(Boolean)) {
    assert.ok(entry.startsWith("/"), `.defignore: ${entry}`);
  }
  assert.ok(read(".defignore").includes("/test\n") && read(".defignore").includes("/website\n"));
});

test("no real App ID or client key is written into the repository", () => {
  // Examples and tests use one placeholder. A developer's own App ID belongs in
  // their command line, never in a file here: not in the test app, a document,
  // a test, or evidence copied from a developer tool.
  const PLACEHOLDER = "wx0123456789abcdef";
  const folders = ["bin", "docs", "example", "minigame", "minigame_notify", "runtime", "scripts", "skills", "src", "test", "website", ".github", ".claude-plugin"];
  const files = ["README.md", "README_zh.md", "THIRD_PARTY_NOTICES.md", "game.project", "package.json", "support-matrix.json", ".defignore"];
  const walk = (directory) => readdirSync(join(REPO_ROOT, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    // Build products are not in the repository; an export made for trying the demo carries its maker's App ID.
    if (entry.isDirectory()) return ["dist", "node_modules", "output", "build", ".internal"].includes(entry.name) ? [] : walk(path);
    return /\.(png|wav|ico|ttf|mp4)$/.test(entry.name) ? [] : [path];
  });
  const found = [];
  for (const path of [...files, ...folders.flatMap(walk)]) {
    const text = read(path);
    // WeChat: wx + 16 hex; Douyin: tt + 16 hex; TikTok client keys: aw or sbaw + letters and digits.
    for (const [match] of text.matchAll(/\b(?:wx|tt)[0-9a-f]{16}\b|\b(?:sb)?aw[0-9a-z]{14,}\b/g)) {
      if (match !== PLACEHOLDER) found.push(`${path}: ${match}`);
    }
  }
  assert.deepEqual(found, []);
});

test("the package ships what it lists and keeps the mini-game runtime free of external dependencies", () => {
  assert.ok(existsSync(join(REPO_ROOT, pkg.bin["defold-minigame"])));
  for (const entry of pkg.files) assert.ok(existsSync(join(REPO_ROOT, entry)), `package.json files: ${entry}`);
  assert.equal(pkg.engines.node, ">=22.12.0");

  // Mini-game runtime files must only use relative imports (no npm dependencies).
  const runtimeDir = join(REPO_ROOT, "runtime");
  const walkJs = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) return walkJs(full);
    return entry.name.endsWith(".js") ? [full] : [];
  });
  for (const file of walkJs(runtimeDir)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/^\s*import\s+(?:[^"']+\s+from\s+)?["']([^"']+)["']/gm)) {
      assert.ok(match[1].startsWith("."), `${file}: runtime must not import external package '${match[1]}'`);
    }
  }
});
