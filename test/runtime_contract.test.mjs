import { readFakeGlue } from "./helpers/bundle_fixture.mjs";
import assert from "node:assert/strict";
import { join, posix } from "node:path";
import test from "node:test";

import { parse } from "acorn";
import ts from "typescript";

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

test("the SDK, runtime and example ship without native extensions or libraries", () => {
  const native = /(?:^|\/)ext\.manifest$|\.(?:c|cc|cpp|cxx|m|mm|a|lib|dll|dylib|so(?:\.\d+)*)$/i;
  for (const dir of ["minigame", "runtime", "example"]) {
    const files = listFiles(join(REPO_ROOT, dir));
    assert.deepEqual(files.filter((file) => native.test(file)), [], dir);
  }
});

test("runtime source paths match the export list and resolve before packaging", () => {
  const root = join(REPO_ROOT, "runtime");
  const sourceFiles = listFiles(join(root, "js")).map((file) => "js/" + file);
  assert.deepEqual([...new Set([...PLATFORM_NAMES.flatMap(name => runtimeFiles(name)), ...runtimeFiles("wechat", "native")])].sort(), sourceFiles);
  const modules = new Map(sourceFiles.map((file) => [file, dependencies(file, readText(join(root, file)))]));
  checkGraph(modules);
});

const targets = PLATFORM_NAMES.map((platform) => [platform, "engine-subpackage"]);
targets.push(["wechat", "main"], ["wechat", "main", "native"], ["wechat", "engine-subpackage", "native"]);
for (const [platform, bootLayout, messageDelivery = "polling"] of targets) {
  test(`${platform} ${bootLayout} ${messageDelivery} exports self-contained runtime modules within the JS syntax budget`, (t) => {
    const native = messageDelivery === "native";
    const ws = makeWorkspace(t, native ? { glue: readFakeGlue() +
      '\nModule.mgBindPump; Module.mgUnbindPump; Module.mgPumpReady; Module._NotifyPumpReady=wasmExports.run;' } : {});
    const outputDir = ws.outputDir(platform);
    exportBundle({
      platform, bootLayout, messageDelivery, outputDir, bundleDir: ws.bundleDir, appId: APP_ID, brotliQuality: 4,
    });
    for (const file of runtimeFiles(platform, messageDelivery)) {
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
    assert.equal(modules.has("js/notify.js"), native);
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

// Use the same parser as the WeChat generator. Resolve local aliases without following imports.
function checkEntryDocs(file, source) {
  const options = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest };
  const host = ts.createCompilerHost(options);
  const ast = ts.createSourceFile("entry.js", source, options.target, true);
  host.getSourceFile = (path) => path === ast.fileName ? ast : undefined;
  const program = ts.createProgram([ast.fileName], options, host);
  const checker = program.getTypeChecker();
  const module = checker.getSymbolAtLocation(ast);
  if (!module) return;
  for (const symbol of checker.getExportsOfModule(module)) {
    const type = checker.getTypeOfSymbolAtLocation(symbol, ast);
    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      const fn = signature.getDeclaration();
      if (!fn || fn.getSourceFile() !== ast) continue;
      const ctor = ts.isConstructorDeclaration(fn);
      const doc = ctor && !fn.jsDoc?.length ? fn.parent : fn;
      const at = file + " " + symbol.name;
      assert.ok(ts.getJSDocCommentsAndTags(doc).length, at + " requires JSDoc");
      const tags = ts.getJSDocTags(doc);
      if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body) && tags.some((tag) => tag.tagName.text === "internal")) continue;
      const params = tags.filter(ts.isJSDocParameterTag);
      assert.equal(params.length, fn.parameters.length, at + " must document each parameter");
      for (const [i, param] of fn.parameters.entries()) {
        assert.ok(params[i].typeExpression?.type.getWidth(), at + " parameter type");
        if (ts.isIdentifier(param.name)) assert.equal(params[i].name.getText(), param.name.text, at + " parameter name");
      }
      if (!ctor) assert.ok(tags.find(ts.isJSDocReturnTag)?.typeExpression?.type.getWidth(),
        at + " must document its return value");
    }
  }
}

test("runtime and tooling exports document parameters and return values at their definition", () => {
  for (const dir of ["runtime/js", "src"]) {
    const root = join(REPO_ROOT, dir);
    for (const file of listFiles(root)) {
      if (/\.m?js$/.test(file)) checkEntryDocs(dir + "/" + file, readText(join(root, file)));
    }
  }
});

test("JSDoc follows local exports, including aliases, constructors and default exports", () => {
  for (const input of [
    "export function start(config) {}",
    "function helper() {} export { helper as start };",
    "const start = (config) => config; export default start;",
    "export default function () {}",
    "export class Service { constructor(host) {} }",
    "export const start = function () {};",
    "const run = () => 1; export const start = run;",
    "const run = () => 1; const start = run; export { start as default };",
  ]) assert.throws(() => checkEntryDocs("fixture", input), /requires JSDoc/);
  checkEntryDocs("fixture", "function helper() {} export const limit = 2; export { api } from './api';");
  checkEntryDocs("fixture", "/** @internal */ export const flag = (value) => typeof value === 'boolean';");
  assert.throws(() => checkEntryDocs("fixture", "/** @internal */ export function start(host) {}"), /each parameter/);
  const input = "export function start(config) {}";
  assert.throws(() => checkEntryDocs("fixture", "/** @param {object} options */ " + input), /parameter name/);
  assert.throws(() => checkEntryDocs("fixture", "/** @param {object} config */ " + input), /return value/);
  assert.throws(() => checkEntryDocs("fixture", "/** @param {...number} values @returns {void} */ " +
    "export function start(...args) {}"), /parameter name/);
  assert.throws(() => checkEntryDocs("fixture", "/** @param config @returns {void} */ " + input), /parameter type/);
  checkEntryDocs("fixture", "/** @param {import('@team/api').Host} config @returns {void} */ " + input);
});
