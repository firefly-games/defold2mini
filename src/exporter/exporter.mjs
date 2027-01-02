import { resolve } from "node:path";

import { ExportError } from "../core/errors.mjs";
import { formatBytes, loadSupportMatrix, sha256 } from "../core/meta.mjs";
import { readBundle } from "../engine/bundle_reader.mjs";
import { composeEngineModule } from "../engine/module_composer.mjs";
import { scanWasm, evaluateWasm } from "../engine/wasm_scanner.mjs";
import { notifyExportName } from "../engine/source_rewriter.mjs";
import { bindBundle, prepareExportConfig, resolveOrientation } from "./config.mjs";
import { assemblePackage, mergeProjectConfig } from "./contributors.mjs";
import { PROJECT_FILES } from "./package_layout.mjs";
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
  const scan = scanWasm(bundle.wasm, notifyExportName(bundle.glueText));
  const notifyAvailable = scan.hasUnaryI32Export === true;
  const policy = evaluateWasm(scan);
  const wasmSha256 = sha256(bundle.wasm);
  const glueSha256 = sha256(bundle.glueText);
  const engineRecord = matrix.engines.find((entry) =>
    entry.defoldVersion === bundle.dmloader.engineVersion &&
    entry.engineSha1 === bundle.dmloader.engineSdkSha1 &&
    entry.architecture === "wasm-web" && entry.variant === "release" &&
    entry.wasmSha256 === wasmSha256 && entry.glueSha256 === glueSha256) || null;
  return { bundle, scan, policy, engineRecord, wasmSha256, glueSha256, notifyAvailable };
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
  return exportPreparedBundle(prepareExportConfig(rawOptions), rawOptions.bundleDir);
}

/**
 * Export a bundle using options checked before Bob ran.
 * @param {object} prepared Validated export configuration.
 * @param {string} bundleDir Bob output directory.
 * @returns {object} Report returned after successful publication.
 */
export function exportPreparedBundle(prepared, bundleDir) {
  const config = bindBundle(prepared, bundleDir);
  const matrix = loadSupportMatrix();
  const { platform } = config;
  const warnings = [];

  // 1. Bundle
  const { bundle, scan, policy, engineRecord, wasmSha256, glueSha256, notifyAvailable } = analyzeBundle(config.bundleDir, matrix);
  if (bundle.hasThreadedVariant) {
    warnings.push("the bundle also contains a threaded engine; only the single-threaded wasm-web engine is exported");
  }

  if (config.messageDelivery === "polling" && notifyAvailable) {
    throw new ExportError("polling requires an engine without minigame_notify", {
      hint: "Rebuild with polling selected. Remove any manually installed copy of minigame_notify.",
    });
  }
  if (config.messageDelivery === "native" && !notifyAvailable) {
    throw new ExportError("required WeChat notification extension is missing or incompatible", {
      hint: "Use Save and Export or build --message-delivery native to rebuild the wasm-web engine.",
    });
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
  if (config.engineOverrideRequested) throw new ExportError("ABI 2 requires strict engine checks");
  const engineVersion = bundle.dmloader.engineVersion;
  if (!engineRecord) {
    const version = engineVersion || "(unknown version)";
    warnings.push(notifyAvailable
      ? `Defold ${version} Native Extension uses a custom engine. This build is unverified. Test it on devices before shipping.`
      : `This build of Defold ${version} is unverified. The WASM binary, JS glue and SDK SHA must match a verified release.`);
  }

  // 4. Engine module
  const engineModule = compose(bundle, matrix);

  // 5. Assemble package
  const orientation = resolveOrientation(config.orientation, bundle.dmloader);
  const templateValues = {
    NAME: config.name || bundle.exeName,
    APPID: config.appId,
  };
  const tree = assemblePackage({
    config,
    bundle,
    matrix,
    engineModule,
    orientation,
    templateValues,
  });
  const assemblyWarnings = [];
  const { manifest, sizes } = publishPackage({
    outputDir: config.outputDir,
    files: tree.files,
    force: config.force,
    shared: PROJECT_FILES,
    mergeShared: (name, generated, previous) => mergeProjectConfig(name, generated, previous, config, assemblyWarnings),
    checkBudget: (files, bytes) => {
      const measured = measurePackage({ ...tree, files }, { config, bundle, engineModule });
      enforcePackageLimits(measured, config, bytes);
      if (!bytes) return measured;
      const { main, startup, total } = measured;
      return { ...measured, main: main + bytes, startup: startup + bytes, total: total + bytes, sidecars: bytes };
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

  warnings.push(...assemblyWarnings, ...tree.warnings);
  if (!config.brotli) warnings.push("the engine binary is not Brotli-compressed; the package is larger than it needs to be");
  const effectiveHeap = config.heapSizeBytes || bundle.dmloader.heapSizeBytes || 0;
  if (effectiveHeap > 512 * 1024 * 1024) {
    warnings.push(`the WebAssembly heap starts at ${formatBytes(effectiveHeap)}; low-memory phones may refuse it`);
  }
  if (sizes.sidecars) {
    warnings.push(`package size estimates include ${formatBytes(sizes.sidecars)} of retained files outside declared subpackages`);
  }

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
      notifyAvailable,
      messageDelivery: config.messageDelivery,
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
