import { resolve } from "node:path";

import { ExportError } from "../core/errors.mjs";
import { formatBytes, loadSupportMatrix, sha256 } from "../core/meta.mjs";
import { readBundle } from "../engine/bundle_reader.mjs";
import { composeEngineModule } from "../engine/module_composer.mjs";
import { scanWasm, evaluateWasm } from "../engine/wasm_scanner.mjs";
import { parseExportConfig, resolveOrientation } from "./config.mjs";
import { PROJECT_FILES, assemblePackage } from "./contributors.mjs";
import { publishPackage } from "./publisher.mjs";
import { measurePackage, enforcePackageLimits } from "./size_guard.mjs";

function compose(bundle, matrix) {
  const engineVersion = bundle.dmloader.engineVersion;
  if (engineVersion !== "1.14.2") throw new ExportError("ABI 2 requires Defold 1.14.2");
  const engineModule = composeEngineModule({
    dmloaderText: bundle.dmloaderText,
    glueText: bundle.glueText,
    engineVersion,
    engineSdkSha1: bundle.dmloader.engineSdkSha1,
    toolVersion: matrix.toolVersion,
  });
  if (engineModule.report.loaderGeneration !== "session") throw new ExportError("Expected session loader");
  return engineModule;
}

function analyzeBundle(directory, matrix) {
  const bundle = readBundle(directory);
  const scan = scanWasm(bundle.wasm);
  const policy = evaluateWasm(scan);
  const wasmSha256 = sha256(bundle.wasm);
  const glueSha256 = sha256(bundle.glueText);
  const engineRecord = matrix.engines.find((entry) =>
    entry.defoldVersion === bundle.dmloader.engineVersion &&
    entry.engineSha1 === bundle.dmloader.engineSdkSha1 &&
    entry.architecture === "wasm-web" && entry.variant === "release" &&
    entry.wasmSha256 === wasmSha256 && entry.glueSha256 === glueSha256) || null;
  return { bundle, scan, policy, engineRecord, wasmSha256, glueSha256 };
}

/**
 * Inspect loader compatibility and WASM features without publishing a package.
 * @param {string} bundleDir Bob HTML5 output directory.
 * @returns {object} Bundle data, feature policy and engine compatibility report.
 */
export function inspectBundle(bundleDir) {
  const matrix = loadSupportMatrix();
  const analysis = analyzeBundle(resolve(String(bundleDir)), matrix);
  return {
    ...analysis,
    engineModule: compose(analysis.bundle, matrix).report,
    bridgeAbi: matrix.bridgeAbi,
    runtimeSchema: matrix.runtimeSchema,
  };
}

/**
 * Build and publish a mini-game package. Publication owns the destination checks and rollback.
 * @param {object} rawOptions Export options before path, platform and package config validation.
 * @returns {object} Output path, package sizes, warnings, manifest and engine report.
 * @throws {ExportError} The input, package limits or publication checks failed.
 */
export function exportBundle(rawOptions) {
  const config = parseExportConfig(rawOptions);
  const matrix = loadSupportMatrix();
  const { platform } = config;
  const warnings = [];

  // 1. Bundle
  const { bundle, scan, policy, engineRecord, wasmSha256, glueSha256 } = analyzeBundle(config.bundleDir, matrix);
  if (bundle.hasThreadedVariant) {
    warnings.push("the bundle also contains a threaded engine; only the single-threaded wasm-web engine is exported");
  }

  // 2. WebAssembly features
  warnings.push(...policy.warnings);
  if (!policy.ok) {
    throw new ExportError(
      `the engine binary cannot be exported: ${policy.errors.join("; ")}`,
      { hint: "Rebuild the engine without those features." },
    );
  }

  // 3. Engine version
  const engineVersion = bundle.dmloader.engineVersion;
  if (rawOptions.allowMissingBridge || rawOptions.allowWasmFeatures?.length) {
    throw new ExportError("ABI 2 requires strict engine checks");
  }
  if (!engineRecord) {
    warnings.push(
      `Defold ${engineVersion || "(unknown version)"} is not in the support matrix; `
      + "the WASM binary and JS glue must match the verified release, including the SDK SHA. Treat this build as unverified.",
    );
  }

  // 4. Engine module
  const engineModule = compose(bundle, matrix);

  // 5. Assemble package
  const orientation = resolveOrientation(config.orientation, bundle.dmloader);
  const templateValues = {
    ORIENTATION: orientation,
    NAME: config.name || bundle.exeName,
    APPID: config.appId,
  };
  const tree = assemblePackage({
    config,
    bundle,
    matrix,
    engineModule,
    engineVersion,
    templateValues,
  });
  warnings.push(...tree.warnings);

  // 6. Measure & enforce package limits
  const sizes = measurePackage(tree, { config, bundle, engineModule });
  enforcePackageLimits(sizes, config);

  if (!config.brotli) {
    warnings.push("the engine binary is not Brotli-compressed; the package is larger than it needs to be");
  }
  const effectiveHeap = config.heapSizeBytes || bundle.dmloader.heapSizeBytes || 0;
  if (effectiveHeap > 512 * 1024 * 1024) {
    warnings.push(`the WebAssembly heap starts at ${formatBytes(effectiveHeap)}; low-memory phones may refuse it`);
  }

  // 7. Publish transactionally
  const manifest = publishPackage({
    outputDir: config.outputDir,
    files: tree.files,
    force: config.force,
    shared: PROJECT_FILES,
    checkSidecars: (bytes) => {
      enforcePackageLimits(sizes, config, bytes);
      if (bytes > 0) {
        sizes.sidecars = bytes;
        sizes.main += bytes;
        sizes.startup += bytes;
        sizes.total += bytes;
        warnings.push(`package size estimates include ${formatBytes(bytes)} of retained files outside declared subpackages`);
      }
    },
    manifest: {
      toolVersion: matrix.toolVersion,
      bridgeAbi: matrix.bridgeAbi,
      platform: platform.name,
      appId: config.appId,
      orientation,
      bootLayout: config.bootLayout,
      engine: {
        defoldVersion: engineVersion,
        loaderGeneration: engineModule.report.loaderGeneration,
        sdkSha1: bundle.dmloader.engineSdkSha1,
        exeName: bundle.exeName,
        inSupportMatrix: engineRecord !== null,
      },
    },
  });

  return {
    outputDir: config.outputDir,
    platform: platform.name,
    orientation,
    sizes,
    warnings,
    manifest,
    report: {
      exeName: bundle.exeName,
      bridgeAbi: matrix.bridgeAbi,
      runtimeSchema: matrix.runtimeSchema,
      engineSdkSha1: bundle.dmloader.engineSdkSha1,
      engineVersion,
      bootLayout: config.bootLayout,
      engineInSupportMatrix: engineRecord !== null,
      engineVariant: engineRecord ? engineRecord.variant : null,
      engineValidation: engineRecord ? engineRecord.validation : null,
      wasmSha256,
      glueSha256,
      engineModule: engineModule.report,
      wasm: {
        features: Object.keys(scan.features).filter((name) => scan.features[name]),
        referenceEvidence: scan.referenceEvidence,
        blocking: scan.blocking,
        functions: scan.functions.defined,
        memory: scan.memory,
      },
      archiveFiles: tree.archive.map((file) => ({ name: file.name, size: file.size, pieces: file.pieces.length })),
      subpackages: tree.subpackageReport,
      fileCount: tree.files.size,
    },
  };
}
