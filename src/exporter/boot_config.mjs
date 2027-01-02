/**
 * Build the runtime startup data after the package paths and sizes are known.
 * @param {object} tree Assembled archive, WASM and content paths.
 * @param {object} context Validated export options, bundle and engine metadata.
 * @returns {object} Data for js/boot_config.js.
 */
export function createBootConfig(tree, { config, bundle, matrix, engineModule }) {
  const { platform } = config;
  return {
    schema: matrix.runtimeSchema,
    toolVersion: matrix.toolVersion,
    bridgeAbi: matrix.bridgeAbi,
    platform: platform.name,
    exeName: bundle.exeName,
    engineVersion: bundle.dmloader.engineVersion,
    engineSdkSha1: bundle.dmloader.engineSdkSha1,
    bootLayout: config.bootLayout,
    engineSubpackage: tree.engineSubpackage,
    subpackages: config.subpackages.map((subpackage) => subpackage.name),
    contentArchives: tree.contentArchives,
    packageTexts: config.subpackages.flatMap(({ name, texts }) => texts.map((key) => ({ name, key }))),
    prefetchSubpackages: config.subpackages.filter((subpackage) => subpackage.prefetch).map((subpackage) => subpackage.name),
    wasm: { candidates: [tree.wasmPath], size: bundle.wasm.length, packagedSize: tree.wasmData.length },
    archive: tree.archive,
    heapSizeBytes: config.heapSizeBytes,
    loaderGeneration: engineModule.report.loaderGeneration,
    highDpi: bundle.dmloader.highDpi,
    pixelRatio: config.pixelRatio,
    minPixelRatio: bundle.dmloader.minPixelRatio || 0,
    maxPixelRatio: config.maxPixelRatio ?? (bundle.dmloader.maxPixelRatio > 0 ? bundle.dmloader.maxPixelRatio : 2),
    engineAudio: config.engineAudio,
    persistence: config.persistence === "auto"
      ? matrix.platformContracts[platform.name].defaults.persistence : config.persistence,
    loadingText: config.loadingText,
    failureTitle: platform.text.failureTitle,
    startTimeoutMs: config.startTimeoutMs,
    diagnostics: config.diagnostics,
    messageDelivery: config.messageDelivery,
    ...(config.features && Object.keys(config.features).length && { features: config.features }),
    extraEngineArguments: config.extraEngineArguments,
  };
}
