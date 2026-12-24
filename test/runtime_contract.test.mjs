import assert from "node:assert/strict";
import { join, posix } from "node:path";
import test from "node:test";

import { parse } from "acorn";

import { listFiles, readText } from "../src/core/fs.mjs";
import { PLATFORM_NAMES } from "../src/platforms.mjs";
import { MiniGameExporter } from "../src/exporter/exporter.mjs";
import { APP_ID, makeWorkspace } from "./helpers/workspace.mjs";

// Inspect the exported tree: the exporter copies runtime modules without
// transpiling them, and their paths are relative to the output, not the repo.
function dependencies(file, source) {
  const imports = [];
  const ast = parse(source, { sourceType: "module", ecmaVersion: 2020, locations: true, sourceFile: file });

  function visit(node) {
    if (!node || typeof node.type !== "string") return;
    const at = `${file}:${node.loc.start.line}`;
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
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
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
    new MiniGameExporter().export({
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
