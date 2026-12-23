/**
 * Composes dmloader.js and the Emscripten glue into one scoped mini-game module.
 *
 * Both sources are kept verbatim apart from two counted AST rewrites:
 *   1. the engine's eval() call is redirected to the Lua bridge;
 *   2. duplicate parameter names are renamed so the file parses in strict mode.
 */

import { Script } from "node:vm";

import { ExportError } from "../core/errors.mjs";
import { JsSourceRewriter } from "./source_rewriter.mjs";

export const BOOT_FUNCTION_KEY = "__defoldMiniGameBootEngine";

const HOST_IDENTIFIER = "__defoldMiniGameHost";
const EVAL_BRIDGE_IDENTIFIER = "__defoldMiniGameEval";

const DMLOADER_CONTRACT = [
  ["var CUSTOM_PARAMETERS", /\bvar CUSTOM_PARAMETERS\s*=/],
  ["var FileLoader", /\bvar FileLoader\s*=/],
  ["var EngineLoader", /\bvar EngineLoader\s*=/],
  ["var GameArchiveLoader", /\bvar GameArchiveLoader\s*=/],
  ["var ProgressView", /\bvar ProgressView\s*=/],
  ["var ProgressUpdater", /\bvar ProgressUpdater\s*=/],
  ["var Module", /\bvar Module\s*=\s*\{/],
  ["Module.onArchiveFileLoaded", /\bonArchiveFileLoaded\s*:\s*function/],
  ["Module.runApp", /\brunApp\s*:\s*function/],
  ["Module.preloadAll", /\bpreloadAll\s*:\s*function/],
  ["Module._callMain", /\b_callMain\s*:\s*function/],
  ["Module.preInit", /\bpreInit\s*:\s*\[/],
  ["Module.onRuntimeInitialized", /Module\[['"]onRuntimeInitialized['"]\]\s*=/],
];

export const LOADER_GENERATIONS = Object.freeze({
  legacy: {
    marker: /\b_preloadAndCallMain\s*:\s*function/,
    contract: [
      ["Module._preloadAndCallMain", /\b_preloadAndCallMain\s*:\s*function/],
      ["Module.onArchiveLoaded", /\bonArchiveLoaded\s*:\s*function/],
    ],
  },
  session: {
    marker: /\bvar GameStartup\s*=/,
    contract: [
      ["var GameStartup", /\bvar GameStartup\s*=/],
      ["GameStartup.begin", /\bbegin\s*:\s*function/],
      ["GameStartup.fail", /\bfail\s*:\s*function/],
      ["EngineLoader.selectEngine", /\bselectEngine\s*:\s*function/],
    ],
  },
});

const GLUE_CONTRACT = [
  ["var Module (reuses the loader's Module)", /\bvar Module\s*=\s*typeof Module\s*!==?\s*["']undefined["']\s*\?\s*Module\s*:\s*\{\s*\}/],
  ["Module.instantiateWasm hook", /Module\[["']instantiateWasm["']\]/],
  ["Module.preInit hook", /Module\[["']preInit["']\]/],
  ["var FS", /\bvar FS\s*=/],
  ["var IDBFS", /\bvar IDBFS\s*=/],
  ["var DMSYS", /\bvar DMSYS\s*=/],
];

const SCOPED_BINDINGS = [
  ["window", "H.window"],
  ["self", "H.window"],
  ["globalThis", "H.window"],
  ["document", "H.document"],
  ["navigator", "H.navigator"],
  ["location", "H.location"],
  ["screen", "H.screen"],
  ["performance", "H.performance"],
  ["crypto", "H.crypto"],
  ["indexedDB", "H.indexedDB"],
  ["XMLHttpRequest", "H.XMLHttpRequest"],
  ["WebSocket", "H.WebSocket"],
  ["WebAssembly", "H.WebAssembly"],
  ["WebGLRenderingContext", "H.WebGLRenderingContext"],
  ["WebGL2RenderingContext", "H.WebGL2RenderingContext"],
  ["Blob", "H.Blob"],
  ["URL", "H.URL"],
  ["Image", "H.Image"],
  ["requestAnimationFrame", "H.requestAnimationFrame"],
  ["cancelAnimationFrame", "H.cancelAnimationFrame"],
  ["setTimeout", "H.window.setTimeout"],
  ["clearTimeout", "H.window.clearTimeout"],
  ["setInterval", "H.window.setInterval"],
  ["clearInterval", "H.window.clearInterval"],
  ["addEventListener", "H.window.addEventListener"],
  ["removeEventListener", "H.window.removeEventListener"],
  ["alert", "H.window.alert"],
  ["confirm", "H.window.confirm"],
  ["prompt", "H.window.prompt"],
  ["fetch", "undefined"],
  ["process", "undefined"],
  ["require", "undefined"],
  ["module", "undefined"],
  ["exports", "undefined"],
  ["define", "undefined"],
  ["importScripts", "undefined"],
  ["WorkerGlobalScope", "undefined"],
  [EVAL_BRIDGE_IDENTIFIER, "H.runScript"],
];

const IMPLICIT_GLOBALS = ["i", "total", "downloaded"];

export class EngineModuleComposer {
  #rewriter;

  constructor(rewriter = new JsSourceRewriter()) {
    this.#rewriter = rewriter;
  }

  detectLoaderGeneration(dmloaderText) {
    if (LOADER_GENERATIONS.session.marker.test(dmloaderText)) return "session";
    if (LOADER_GENERATIONS.legacy.marker.test(dmloaderText)) return "legacy";
    return null;
  }

  #assertContract(label, text, contract) {
    const missing = contract.filter(([, pattern]) => !pattern.test(text)).map(([name]) => name);
    if (missing.length > 0) {
      throw new ExportError(
        `${label} does not match the layout this exporter understands; missing: ${missing.join(", ")}`,
        { hint: "This Defold version changed its HTML5 loader. Check the support matrix or report the engine version." },
      );
    }
  }

  #assertCompiles(text, label) {
    for (const [mode, prefix] of [["sloppy", ""], ["strict", "\"use strict\";\n"]]) {
      try {
        new Script(prefix + text, { filename: `defold_engine.${mode}.js` });
      } catch (error) {
        throw new ExportError(
          `${label} does not parse in ${mode} mode: ${error.message}`,
          { hint: "Mini-game toolchains may compile every file in strict mode." },
        );
      }
    }
  }

  compose(input) {
    const { dmloaderText, glueText } = input;
    for (const [label, text] of [["dmloader.js", dmloaderText], ["the engine glue", glueText]]) {
      if (text.includes(HOST_IDENTIFIER) || text.includes(EVAL_BRIDGE_IDENTIFIER) || text.includes(BOOT_FUNCTION_KEY)) {
        throw new ExportError(`${label} already contains identifiers reserved by the exporter`);
      }
    }
    if (/\bimport\.meta\b/.test(glueText) || /^\s*export\s+default\b/m.test(glueText)) {
      throw new ExportError("the engine glue is an ES module; only the classic script build is supported");
    }

    this.#assertContract("dmloader.js", dmloaderText, DMLOADER_CONTRACT);
    const generation = this.detectLoaderGeneration(dmloaderText);
    if (!generation) {
      throw new ExportError(
        "dmloader.js does not match the layout this exporter understands; "
        + "missing: Module._preloadAndCallMain (Defold up to 1.14.0) or GameStartup (Defold 1.14.1 and later)",
        { hint: "This Defold version changed its HTML5 loader. Check the support matrix or report the engine version." },
      );
    }
    this.#assertContract("dmloader.js", dmloaderText, LOADER_GENERATIONS[generation].contract);
    this.#assertContract("The engine glue", glueText, GLUE_CONTRACT);

    const { text: patchedGlue, count: evalSites } = this.#rewriter.rewriteDirectEvalCalls(
      glueText,
      EVAL_BRIDGE_IDENTIFIER,
      "the engine glue",
    );
    if (evalSites === 0 && !input.allowMissingBridge) {
      throw new ExportError(
        "the engine glue contains no eval() call to route html5.run() through",
        { hint: "The minigame Lua module needs html5.run(). Pass --allow-missing-bridge to export without it." },
      );
    }
    if (this.#rewriter.rewriteDirectEvalCalls(patchedGlue, EVAL_BRIDGE_IDENTIFIER, "the patched engine glue").count !== 0) {
      throw new ExportError("an eval() call survived the bridge rewrite");
    }

    const { text: patchedLoader, count: duplicateParameters } = this.#rewriter.rewriteDuplicateParameters(
      dmloaderText,
      "dmloader.js",
    );

    const bindings = SCOPED_BINDINGS
      .map(([name, source]) => `var ${name} = ${source.replace(/^H\./, `${HOST_IDENTIFIER}.`)};`)
      .join("\n");
    const banner = [
      "/**",
      ` * Generated by defold-minigame ${input.toolVersion}. Do not edit.`,
      ` * Defold ${input.engineVersion || "unknown"} (${input.engineSdkSha1 || "unknown sdk"}):`,
      " * dmloader.js and the engine glue, verbatim, inside one scoped module.",
      " * Defold is licensed under the Defold License 1.0, https://defold.com/license",
      " */",
    ].join("\n");

    const text = `${banner}
${input.session ? "" : ";(function (root) {"}
function bootDefoldEngine(${HOST_IDENTIFIER}) {
${bindings}
var ${IMPLICIT_GLOBALS.join(", ")};

/* ---------------------------------------------------------------- dmloader.js */
${patchedLoader}

/* ------------------------------------------------------------ host configuration */
;${HOST_IDENTIFIER}.configure({
  CUSTOM_PARAMETERS: CUSTOM_PARAMETERS,
  FileLoader: FileLoader,
  EngineLoader: EngineLoader,
  GameArchiveLoader: GameArchiveLoader,
  ProgressView: ProgressView,
  ProgressUpdater: ProgressUpdater,
  Module: Module,
  GameStartup: typeof GameStartup !== "undefined" ? GameStartup : undefined,
  generation: "${generation}"
});

/* ---------------------------------------------------------------- engine glue */
${patchedGlue}

;${HOST_IDENTIFIER}.onGlueLoaded({ Module: Module, FS: typeof FS === "undefined" ? null : FS });
}
${input.session ? "" : `root.${BOOT_FUNCTION_KEY} = bootDefoldEngine;
})(typeof GameGlobal !== "undefined" ? GameGlobal : globalThis);`}
`;

    this.#assertCompiles(text, "the composed engine module");

    return {
      text: input.session ? text + "export default bootDefoldEngine;\n" : text,
      report: {
        loaderGeneration: generation,
        evalSites,
        duplicateParameterRewrites: duplicateParameters,
        scopedBindings: SCOPED_BINDINGS.map(([name]) => name),
        bytes: Buffer.byteLength(text, "utf8"),
      },
    };
  }
}
