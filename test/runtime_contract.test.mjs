import assert from "node:assert/strict";
import { join, posix } from "node:path";
import test from "node:test";

import { parse } from "acorn";

import { listFiles, readText } from "../src/core/fs.mjs";
import { REPO_ROOT } from "../src/core/meta.mjs";
import { PLATFORM_NAMES } from "../src/platforms.mjs";
import { exportBundle } from "../src/exporter/exporter.mjs";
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

function checkGraph(modules) {
  const checked = new Set();
  function visit(file, path) {
    if (checked.has(file)) return;
    assert.ok(modules.has(file), `missing module: ${[...path, file].join(" -> ")}`);
    assert.ok(!path.includes(file), `circular dependency: ${[...path, file].join(" -> ")}`);
    for (const dependency of modules.get(file)) visit(dependency, [...path, file]);
    checked.add(file);
  }
  for (const file of modules.keys()) visit(file, []);
}

const targets = PLATFORM_NAMES.map((platform) => [platform, "engine-subpackage"]);
targets.push(["wechat", "main"]);
for (const [platform, bootLayout] of targets) {
  test(`${platform} ${bootLayout} exports self-contained runtime modules within the JS syntax budget`, (t) => {
    const ws = makeWorkspace(t);
    const outputDir = ws.outputDir(platform);
    exportBundle({
      platform, bootLayout, outputDir, bundleDir: ws.bundleDir, appId: APP_ID, brotliQuality: 4,
    });
    const modules = new Map();
    for (const file of listFiles(outputDir)) {
      if (!file.endsWith(".js")) continue;
      // The engine is vendor code with its own parser and contract tests.
      const deps = file === "js/defold_engine.js" ? [] : dependencies(file, readText(join(outputDir, file)));
      modules.set(file, deps);
    }
    assert.ok(modules.has("game.js"));
    checkGraph(modules);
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
