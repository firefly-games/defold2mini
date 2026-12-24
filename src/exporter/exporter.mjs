import { resolve } from "node:path";

import { ExportError } from "../core/errors.mjs";
import { formatBytes, loadSupportMatrix } from "../core/meta.mjs";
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
  const engineRecord = matrix.engines.find((entry) => entry.defoldVersion === bundle.dmloader.engineVersion
    && entry.engineSha1 === bundle.dmloader.engineSdkSha1) || null;
  return { bundle, scan, policy, engineRecord };
}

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

export function exportBundle(rawOptions) {
  const config = parseExportConfig(rawOptions);
  const matrix = loadSupportMatrix();
  const { platform } = config;
  const warnings = [];

  // 1. Bundle
  const { bundle, scan, policy, engineRecord } = analyzeBundle(config.bundleDir, matrix);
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
      + "the loader contract matched, but SDK SHA does not match the tested engine",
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
