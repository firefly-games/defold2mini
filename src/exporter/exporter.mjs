/**
 * Export orchestration facade: composes bundle reading, WebAssembly scanning,
 * engine module composition, package assembly, size enforcement, and
 * transactional publishing.
 */

import { resolve } from "node:path";

import { ExportError } from "../core/errors.mjs";
import { formatBytes, loadSupportMatrix } from "../core/meta.mjs";
import { BundleReader } from "../engine/bundle_reader.mjs";
import { EngineModuleComposer } from "../engine/module_composer.mjs";
import { WasmFeatureScanner, WasmPolicyEvaluator } from "../engine/wasm_scanner.mjs";
import { ExportConfig } from "./config.mjs";
import { PROJECT_FILES, PackageAssembler } from "./contributors.mjs";
import { TransactionalPublisher } from "./publisher.mjs";
import { PackageSizeGuard } from "./size_guard.mjs";

export class MiniGameExporter {
  #bundleReader;
  #wasmScanner;
  #wasmPolicy;
  #engineComposer;
  #assembler;
  #sizeGuard;
  #publisher;
  #session;

  constructor({
    bundleReader = new BundleReader(),
    wasmScanner = new WasmFeatureScanner(),
    wasmPolicy = new WasmPolicyEvaluator(),
    engineComposer = new EngineModuleComposer(),
    assembler = new PackageAssembler(),
    sizeGuard = new PackageSizeGuard(),
    session = false,
    publisher = new TransactionalPublisher(),
  } = {}) {
    this.#bundleReader = bundleReader;
    this.#wasmScanner = wasmScanner;
    this.#wasmPolicy = wasmPolicy;
    this.#engineComposer = engineComposer;
    this.#assembler = assembler;
    this.#sizeGuard = sizeGuard;
    this.#session = session;
    this.#publisher = publisher;
  }

  inspect(bundleDir) {
    const bundle = this.#bundleReader.read(resolve(String(bundleDir)));
    const scan = this.#wasmScanner.scan(new Uint8Array(bundle.wasm));
    const matrix = loadSupportMatrix();
    const engineRecord = matrix.engines.find((entry) => entry.defoldVersion === bundle.dmloader.engineVersion
      && (!this.#session || entry.engineSha1 === bundle.dmloader.engineSdkSha1)) || null;
    return {
      bundle,
      scan,
      policy: this.#wasmPolicy.evaluate(scan),
      engineRecord,
    };
  }

  export(rawOptions) {
    const config = ExportConfig.fromRaw(rawOptions);
    const matrix = { ...loadSupportMatrix() };
    if (this.#session) {
      matrix.bridgeAbi = 2;
      matrix.runtimeSchema = 2;
    }
    const { platform } = config;
    const warnings = [];

    // 1. Bundle
    const bundle = this.#bundleReader.read(config.bundleDir);
    if (bundle.hasThreadedVariant) {
      warnings.push("the bundle also contains a threaded engine; only the single-threaded wasm-web engine is exported");
    }

    // 2. WebAssembly features
    const scan = this.#wasmScanner.scan(new Uint8Array(bundle.wasm));
    const policy = this.#wasmPolicy.evaluate(scan, { allow: config.allowWasmFeatures });
    warnings.push(...policy.warnings);
    if (!policy.ok) {
      throw new ExportError(
        `the engine binary cannot be exported: ${policy.errors.join("; ")}`,
        { hint: "Rebuild the engine without those features, or allow one explicitly with --allow-wasm-feature." },
      );
    }

    // 3. Engine version
    const engineVersion = bundle.dmloader.engineVersion;
    if (this.#session && (engineVersion !== "1.14.2" || config.allowMissingBridge || config.allowWasmFeatures.length)) {
      throw new ExportError("Session export requires Defold 1.14.2 with strict engine checks");
    }
    const engineRecord = matrix.engines.find((entry) => entry.defoldVersion === engineVersion
      && (!this.#session || entry.engineSha1 === bundle.dmloader.engineSdkSha1)) || null;
    if (!engineRecord) {
      warnings.push(
        `Defold ${engineVersion || "(unknown version)"} is not in the support matrix; `
        + "the loader contract matched, but this engine version has not been analysed",
      );
    }

    // 4. Engine module
    const engineModule = this.#engineComposer.compose({
      session: this.#session,
      dmloaderText: bundle.dmloaderText,
      glueText: bundle.glueText,
      engineVersion,
      engineSdkSha1: bundle.dmloader.engineSdkSha1,
      toolVersion: matrix.toolVersion,
      allowMissingBridge: config.allowMissingBridge,
    });
    if (this.#session && engineModule.report.loaderGeneration !== "session") throw new ExportError("Expected session loader");
    if (engineModule.report.evalSites === 0) {
      warnings.push("html5.run() is not bridged; the minigame Lua module will report that no host is available");
    }

    // 5. Assemble package via composable contributors
    const orientation = config.resolveOrientation(bundle.dmloader);
    const templateValues = {
      ORIENTATION: orientation,
      NAME: config.name || bundle.exeName,
      APPID: config.appId,
    };
    const tree = this.#assembler.assemble({
      session: this.#session,
      config,
      bundle,
      matrix,
      engineModule,
      engineVersion,
      templateValues,
    });
    warnings.push(...tree.warnings);

    // 6. Measure & enforce package limits
    const sizes = this.#sizeGuard.measure(tree, { config, bundle, engineModule });
    this.#sizeGuard.enforce(sizes, config);

    if (!config.brotli) {
      warnings.push("the engine binary is not Brotli-compressed; the package is larger than it needs to be");
    }
    const effectiveHeap = config.heapSizeBytes || bundle.dmloader.heapSizeBytes || 0;
    if (effectiveHeap > 512 * 1024 * 1024) {
      warnings.push(`the WebAssembly heap starts at ${formatBytes(effectiveHeap)}; low-memory phones may refuse it`);
    }

    // 7. Publish transactionally
    const manifest = this.#publisher.publish({
      outputDir: config.outputDir,
      files: tree.files,
      force: config.force,
      shared: PROJECT_FILES,
      checkSidecars: platform.name === "wechat" ? (bytes) => {
        this.#sizeGuard.enforce(sizes, config, bytes);
        if (bytes > 0) {
          sizes.sidecars = bytes;
          sizes.main += bytes;
          sizes.startup += bytes;
          sizes.total += bytes;
          warnings.push(`package size estimates include ${formatBytes(bytes)} of retained files outside declared subpackages`);
        }
      } : undefined,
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
}
