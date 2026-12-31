import assert from "node:assert/strict";
import { join, posix } from "node:path";
import test from "node:test";

import { parse } from "acorn";

import { readFileSync } from "node:fs";

import { listFiles, readText } from "../src/core/fs.mjs";
import { REPO_ROOT } from "../src/core/meta.mjs";
import { PLATFORM_NAMES } from "../src/platforms.mjs";
import { exportBundle } from "../src/exporter/exporter.mjs";
import { runtimeFiles } from "../src/exporter/package_layout.mjs";
import { APP_ID, makeWorkspace } from "./helpers/workspace.mjs";

// Keep class implementations at module scope. A local subclass can adapt a
// browser constructor signature to dependencies owned by that environment.
function checkClass(node, nested, at) {
  const members = node.body.body;
  if (nested) {
    assert.ok(node.superClass && members.length === 1 && members[0].kind === "constructor",
      at + ": move nested class behavior to module scope");
  }
  if (!node.superClass) {
    assert.ok(members.some((item) => item.kind === "constructor" || (!item.static && item.type === "PropertyDefinition")),
      at + ": use functions for stateless operations");
  }
}

function checkToolClasses(file, source) {
  const ast = parse(source, { sourceType: "module", ecmaVersion: 2023, locations: true });
  for (const statement of ast.body) {
    const node = statement.declaration || statement;
    if (node.type !== "ClassDeclaration") continue;
    const at = file + ":" + node.loc.start.line;
    checkClass(node, false, at);
    const ctor = node.body.body.find((item) => item.kind === "constructor");
    if (!ctor) continue;
    for (const param of ctor.value.params) {
      const input = param.type === "AssignmentPattern" ? param.left : param;
      const defaults = input.type === "ObjectPattern" ? input.properties.map((item) => item.value) : [];
      for (const value of [param, ...defaults]) {
        assert.notEqual(value?.right?.type, "NewExpression", at + ": avoid default dependency construction");
      }
    }
  }
}

// Inspect the exported tree: the exporter copies runtime modules without
// transpiling them, and their paths are relative to the output, not the repo.
function dependencies(file, source) {
  const imports = [];
  const ast = parse(source, { sourceType: "module", ecmaVersion: 2020, locations: true, sourceFile: file });

  function visit(node, nested = false) {
    if (!node || typeof node.type !== "string") return;
    const at = `${file}:${node.loc.start.line}`;
    if (node.type === "ClassDeclaration" || node.type === "ClassExpression") checkClass(node, nested, at);
    const insideFunction = nested || ["FunctionExpression", "FunctionDeclaration", "ArrowFunctionExpression"].includes(node.type);
    if ((node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.init && node.init.type === "ThisExpression") ||
        (node.type === "AssignmentExpression" && node.left.type === "Identifier" && node.right.type === "ThisExpression")) {
      assert.fail(at + ": avoid aliasing this, use explicit dependencies or lexical callbacks");
    }
    if (node.type === "ImportExpression" || (node.type === "MetaProperty" && node.meta.name === "import")) {
      assert.fail(`${at}: only static imports are supported`);
    }
    if (node.type === "ChainExpression" || node.bigint !== undefined) {
      assert.fail(`${at}: avoid optional chaining and bigint literals in the runtime`);
    }
    if (node.type === "CallExpression" || node.type === "NewExpression") {
      const first = node.arguments[0];
      if (node.callee.type === "Identifier" && ["setTimeout", "setInterval"].includes(node.callee.name) &&
          first && (first.type === "TemplateLiteral" || (first.type === "Literal" && typeof first.value === "string"))) {
        assert.fail(at + ": timers require a function");
      }
      if (node.callee.type === "Identifier" && ["eval", "Function", "require"].includes(node.callee.name)) {
        assert.fail(`${at}: forbidden call to ${node.callee.name}`);
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach((element) => visit(element, insideFunction));
      else visit(child, insideFunction);
    }
  }

  visit(ast);
  for (const statement of ast.body) {
    // Only static imports and re-exports have a source on the statement.
    if (!statement.source) continue;
    const path = statement.source.value;
    assert.match(path, /^\.{1,2}\//, `${file}: external dependency ${path}`);
    const target = posix.join(posix.dirname(file), path);
    imports.push(target.endsWith(".js") ? target : `${target}.js`);
  }
  return imports;
}

function checkGraph(modules, roots = modules.keys()) {
  const checked = new Set();
  function visit(file, path) {
    if (checked.has(file)) return;
    assert.ok(modules.has(file), `missing module: ${[...path, file].join(" -> ")}`);
    assert.ok(!path.includes(file), `circular dependency: ${[...path, file].join(" -> ")}`);
    for (const dependency of modules.get(file)) visit(dependency, [...path, file]);
    checked.add(file);
  }
  for (const file of roots) visit(file, []);
  for (const file of modules.keys()) {
    if (file.startsWith("js/")) assert.ok(checked.has(file), "unreachable runtime module: " + file);
  }
}

test("runtime source paths match the export list and resolve before packaging", () => {
  const root = join(REPO_ROOT, "runtime");
  const sourceFiles = listFiles(join(root, "js")).map((file) => "js/" + file);
  assert.deepEqual([...new Set(PLATFORM_NAMES.flatMap(runtimeFiles))].sort(), sourceFiles);
  const modules = new Map(sourceFiles.map((file) => [file, dependencies(file, readText(join(root, file)))]));
  checkGraph(modules);
});

const targets = PLATFORM_NAMES.map((platform) => [platform, "engine-subpackage"]);
targets.push(["wechat", "main"]);
for (const [platform, bootLayout] of targets) {
  test(`${platform} ${bootLayout} exports self-contained runtime modules within the JS syntax budget`, (t) => {
    const ws = makeWorkspace(t);
    const outputDir = ws.outputDir(platform);
    exportBundle({
      platform, bootLayout, outputDir, bundleDir: ws.bundleDir, appId: APP_ID, brotliQuality: 4,
    });
    for (const file of runtimeFiles(platform)) {
      assert.deepEqual(readFileSync(join(outputDir, file)), readFileSync(join(REPO_ROOT, "runtime", file)), file);
    }
    const modules = new Map();
    for (const file of listFiles(outputDir)) {
      if (!file.endsWith(".js")) continue;
      // The engine is vendor code with its own parser and contract tests.
      const deps = file === "js/defold_engine.js" ? [] : dependencies(file, readText(join(outputDir, file)));
      modules.set(file, deps);
    }
    assert.ok(modules.has("game.js"));
    const wechat = platform === "wechat";
    assert.equal(modules.has("js/wechat.js"), wechat);
    assert.equal(modules.has("js/wechat_generated.js"), wechat);
    assert.equal(modules.has("js/tt.js"), !wechat);
    assert.ok(modules.get("game.js").includes(wechat ? "js/wechat.js" : "js/tt.js"));
    checkGraph(modules, ["game.js"]);
  });
}

test("runtime checks reject unsupported code, missing modules and cycles", () => {
  for (const source of [
    'import "node:fs"', 'export * from "pkg"', 'import("./lazy")', "import.meta.url",
    "new Function('')", "eval(code)", "require('./other')", "a?.b", "1n", "x ||= 1",
  ]) {
    assert.throws(() => dependencies("game.js", source), undefined, source);
  }
  const modules = new Map([["game.js", dependencies("game.js", 'import "./js/start"')]]);
  assert.throws(() => checkGraph(modules), /missing module: game.js -> js\/start.js/);
  modules.set("js/start.js", dependencies("js/start.js", 'export * from "../game"'));
  assert.throws(() => checkGraph(modules), /circular dependency/);
  modules.set("js/start.js", []);
  modules.set("js/orphan.js", []);
  assert.throws(() => checkGraph(modules, ["game.js"]), /unreachable runtime module: js\/orphan/);
});

test("runtime rejects direct this aliases without rejecting lexical callbacks", () => {
  for (const code of ["const host = this;", "let that; that = this;"]) {
    assert.throws(() => dependencies("fixture", code), /avoid aliasing this/);
  }
  assert.throws(() => dependencies("fixture", 'setTimeout("run()", 10)'), /timers require/);
  dependencies("fixture", "const { api } = this; const close = () => this.close();");
});

test("tooling stays free of stateless class wrappers and default dependency chains", () => {
  const root = join(REPO_ROOT, "src");
  for (const path of listFiles(root)) {
    if (path.endsWith(".mjs")) checkToolClasses(path, readText(join(root, path)));
  }
  assert.throws(() => checkToolClasses("test", "class Step { run() {} }"), /stateless/);
  assert.throws(() => checkToolClasses("test", "class A { constructor({ b = new B() } = {}) {} }"), /dependency/);
  assert.throws(() => dependencies("test", "function f() { return class extends A { run() {} }; }"), /nested class/);
  dependencies("test", "function f(api) { return class extends A { constructor() { super(api); } }; }");
});

const documentedEntries = {
  "runtime/js/bootstrap.js": ["start"],
  "runtime/js/host.js": ["preflight"],
  "runtime/js/engine.js": ["runEngine"],
  "runtime/js/content.js": ["createContent"],
  "runtime/js/services.js": ["sessionMethods"],
  "runtime/js/objects.js": ["registerObjects"],
  "runtime/js/business.js": ["registerBusiness"],
  "runtime/js/tt.js": ["bindPlatform", "registerServices"],
  "runtime/js/wechat.js": ["bindPlatform", "registerServices"],
  "runtime/js/idb_store.js": ["createIndexedDB"],
  "runtime/js/persistence/backends.js": ["selectBackend"],
  "runtime/js/persistence/records.js": ["encodeRecord", "decodeRecord"],
  "src/exporter/package_layout.mjs": ["runtimeFiles"],
  "runtime/js/arguments.js": ["invoke"],
  "runtime/js/transport.js": ["createTransport"],
  "runtime/js/env/audio.js": ["createAudioHost"],
  "runtime/js/env/network.js": ["createNetworkConstructors"],
  "src/cli/export.mjs": ["toExportOptions"],
  "src/cli/export_profiles.mjs": ["readExportProfile"],
  "src/engine/bundle_reader.mjs": ["locateBundle"],
  "src/exporter/exporter.mjs": ["inspectBundle", "exportBundle"],
  "src/exporter/boot_config.mjs": ["createBootConfig"],
  "src/exporter/publisher.mjs": ["publishPackage"],
};

function checkEntryDocs(file, source, entries) {
  const comments = [];
  const ast = parse(source, { sourceType: "module", ecmaVersion: 2023, onComment: comments });
  for (const name of entries) {
    const statement = ast.body.find((node) => node.type === "ExportNamedDeclaration" && node.declaration?.id?.name === name);
    const at = file + " " + name;
    assert.ok(statement, at + " is missing");
    const doc = comments.find((comment) => comment.type === "Block" && comment.value.startsWith("*") &&
      comment.end <= statement.start && !source.slice(comment.end, statement.start).trim());
    assert.ok(doc, at + " requires JSDoc");
    const paramNames = Array.from(doc.value.matchAll(/^[ \t]*\*[ \t]*@param[ \t]+\{[^\n]+\}[ \t]+\[?(\w+)(?=[ \t\]=]|$)/gm),
      (match) => match[1]);
    const params = statement.declaration.params.map((param) => param.type === "AssignmentPattern" ? param.left : param);
    assert.equal(paramNames.length, params.length, at + " must document each parameter");
    for (const [index, param] of params.entries()) {
      if (param.type === "Identifier") assert.equal(paramNames[index], param.name, at + " parameter name");
    }
    assert.match(doc.value, /^[ \t]*\*[ \t]*@returns[ \t]+\{/m, at + " must document its return value");
  }
}

test("cross-module entry points document parameters and return values", () => {
  for (const [file, entries] of Object.entries(documentedEntries)) {
    checkEntryDocs(file, readText(join(REPO_ROOT, file)), entries);
  }

  const input = "export function start(config) {}";
  assert.throws(() => checkEntryDocs("fixture", input, ["start"]), /requires JSDoc/);
  const incorrect = "/**\n * @param {object} options\n * @returns {object}\n */\n" + input;
  assert.throws(() => checkEntryDocs("fixture", incorrect, ["start"]), /parameter name/);
});
