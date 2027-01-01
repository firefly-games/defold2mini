/**
 * AST-based JavaScript source rewriter powered by `acorn` and `magic-string`.
 *
 * Performs exact, minimal-diff rewrites without touching comments, strings,
 * regex literals, template text, or property accesses.
 */

import * as acorn from "acorn";
import MagicString from "magic-string";

import { ExportError } from "../core/errors.mjs";

function walkAst(node, visit) {
  if (!node || typeof node !== "object") return;

  visit(node);

  for (const value of Object.values(node)) {
    if (!value || typeof value !== "object") continue;

    if (typeof value.type === "string") {
      walkAst(value, visit);
      continue;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === "string") walkAst(item, visit);
      }
    }
  }
}

// Defold's release glue exposes stable Module names over minified Wasm exports.
// Match the actual assignment, ignoring comments, strings and feature checks.
/**
 * @param {string} source Emscripten engine glue.
 * @returns {string|null} Export alias when all pump hooks are referenced.
 */
export function notifyExportName(source) {
  if (!source.includes("_NotifyPumpReady")) return null;
  const required = new Set(["mgBindPump", "mgUnbindPump", "mgPumpReady"]);
  function member(node, object) {
    if (node.type !== "MemberExpression" || node.object.name !== object) return null;
    return node.computed ? node.property.value : node.property.name;
  }
  let alias = null;
  walkAst(parseScript(source, "the engine glue"), (node) => {
    required.delete(member(node, "Module"));
    if (node.type === "AssignmentExpression" && node.operator === "=" &&
        member(node.left, "Module") === "_NotifyPumpReady") {
      const name = member(node.right, "wasmExports");
      if (typeof name === "string") alias = name;
    }
  });
  return required.size === 0 ? alias : null;
}

function parseScript(source, label) {
  try {
    return acorn.parse(source, { ecmaVersion: "latest", sourceType: "script" });
  } catch (error) {
    throw new ExportError(
      `${label} does not parse in sloppy mode: ${error.message}`,
      { hint: "Check that the bundle's JavaScript files are complete and not truncated." },
    );
  }
}

/**
 * Rewrites direct `eval(...)` calls (never `obj.eval(...)` or non-code text)
 * to `replacementIdentifier(...)`.
 * @param {string} source JavaScript to parse as a script.
 * @param {string} replacementIdentifier Binding supplied by the adapter.
 * @param {string} [label] Source name for parse errors.
 * @returns {object} Edited text and number of replacements.
 */
export function rewriteDirectEvalCalls(source, replacementIdentifier, label = "the engine glue") {
  const ast = parseScript(source, label);
  const magic = new MagicString(source);
  let count = 0;

  walkAst(ast, (node) => {
    if (node.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === "eval") {
      magic.overwrite(node.callee.start, node.callee.end, replacementIdentifier);
      count += 1;
    }
  });

  return { text: count > 0 ? magic.toString() : source, count };
}

/**
 * Renames duplicate parameter names (e.g. `function(_, _)` -> `function(_, _unused)`)
 * so sloppy-mode scripts also parse cleanly in strict mode.
 * @param {string} source Loader text before strict-mode wrapping.
 * @param {string} [label] Source name for parse errors.
 * @returns {object} Edited text and number of renamed parameters.
 */
export function rewriteDuplicateParameters(source, label = "dmloader.js") {
  const ast = parseScript(source, label);
  const magic = new MagicString(source);
  let count = 0;

  walkAst(ast, (node) => {
    if (
      node.type !== "FunctionDeclaration"
      && node.type !== "FunctionExpression"
      && node.type !== "ArrowFunctionExpression"
    ) {
      return;
    }

    const seen = new Set();
    let renamedInFunction = false;
    for (const param of node.params) {
      if (param.type !== "Identifier") continue;
      if (!seen.has(param.name)) {
        seen.add(param.name);
        continue;
      }

      let candidate = param.name === "_" ? "_unused" : `${param.name}_unused`;
      let suffix = 2;
      while (seen.has(candidate)) {
        candidate = param.name === "_" ? `_unused${suffix}` : `${param.name}_unused${suffix}`;
        suffix += 1;
      }
      
      seen.add(candidate);
      magic.overwrite(param.start, param.end, candidate);
      renamedInFunction = true;
    }

    if (renamedInFunction) count += 1;
  });

  return { text: count > 0 ? magic.toString() : source, count };
}
