/**
 * Builds a synthetic Defold HTML5 bundle for tests.
 *
 * dmloader.js is the real Defold template vendored under test/fixtures/,
 * rendered here the way bob.jar renders it. The engine glue and WebAssembly
 * binary default to stand-ins; the archive is filler with the real layout.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { renderMustache, writeSyntheticBundle } from "../../scripts/lib/defold_release.mjs";
import { engineStandInWasm } from "./wasm_builder.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURES = join(HERE, "..", "fixtures");
/** Defold releases whose real loader template is vendored under test/fixtures/. */
export const DEFOLD_RELEASES = Object.freeze({
  "1.14.0": { sdkSha1: "d295ed4edff2e49072719835713e625f409849f1", loaderGeneration: "legacy" },
  "1.14.1": { sdkSha1: "ee283d4dad9fa451dd6399d83602e1dc25133681", loaderGeneration: "session" },
  "1.14.2": { sdkSha1: "6e41e89fcfe6b560631b4387edbe3740c398f73c", loaderGeneration: "session" },
});
export const DEFOLD_VERSIONS = Object.freeze(Object.keys(DEFOLD_RELEASES));
/** The newest vendored release; tests that are not about a version use it. */
export const DEFOLD_VERSION = DEFOLD_VERSIONS[DEFOLD_VERSIONS.length - 1];
export const DEFOLD_SDK_SHA1 = DEFOLD_RELEASES[DEFOLD_VERSION].sdkSha1;

export { renderMustache };

export function readLoaderTemplate(version = DEFOLD_VERSION) {
  return readFileSync(join(FIXTURES, `defold-${version}`, "dmloader.template.js"), "utf8");
}

export function readFakeGlue() {
  return readFileSync(join(FIXTURES, "fake_engine_glue.js"), "utf8");
}

export function makeBundle(options = {}) {
  const defoldVersion = options.defoldVersion || DEFOLD_VERSION;
  const release = DEFOLD_RELEASES[defoldVersion] || { sdkSha1: DEFOLD_SDK_SHA1 };
  const built = writeSyntheticBundle({
    ...options,
    glue: options.glue ?? readFakeGlue(),
    wasm: options.wasm ?? engineStandInWasm(),
    loaderTemplate: options.loaderTemplate ?? readLoaderTemplate(defoldVersion),
    engineVersion: options.engineVersion ?? defoldVersion,
    sdkSha1: release.sdkSha1,
  });
  return { ...built, defoldVersion, sdkSha1: release.sdkSha1 };
}
