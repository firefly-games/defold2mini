#!/usr/bin/env node
/**
 * Static verification of a Defold release for the support matrix.
 *
 *   node scripts/verify_engine.mjs --version 1.14.2 [--sha1 <engine sha1>] [--channel stable|beta|alpha] [--keep <dir>]
 *
 * Downloads the stock single-threaded web engine (dmengine_release.js and
 * dmengine_release.wasm) from d.defold.com and dmloader.js from the Defold
 * source tree at that tag, then runs the exporter's own checks on them:
 *
 *   - the loader and glue contract (src/engine/module_composer.mjs)
 *   - the WebAssembly feature scan (src/engine/wasm_scanner.mjs)
 *   - a full export for every platform, including the sloppy and strict
 *     compile check of the composed module
 *
 * Nothing that is downloaded is executed. The engine is only read, parsed,
 * and compiled. This proves the exporter understands the release; it does not
 * prove that the engine runs in a mini-game host. That takes a real bundle in
 * a developer tool and on a device.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Command } from "commander";

import { logger } from "../src/core/logger.mjs";
import { formatBytes } from "../src/core/meta.mjs";
import { exportBundle, inspectBundle } from "../src/exporter/exporter.mjs";
import { PLATFORM_NAMES } from "../src/platforms.mjs";
import { DefoldReleaseClient } from "./lib/defold_release.mjs";
import { writeSyntheticBundle } from "./lib/html5_fixture.mjs";

const client = new DefoldReleaseClient();

async function main() {
  const program = new Command();
  program
    .name("verify_engine")
    .option("--version <version>", "Defold version")
    .option("--sha1 <sha1>", "Engine SHA1")
    .option("--channel <channel>", "stable | beta | alpha", "stable")
    .option("--keep <dir>", "Directory to keep downloaded artefacts")
    .exitOverride();
  try {
    program.parse(process.argv.slice(2), { from: "user" });
  } catch (error) {
    if (error && error.code === "commander.helpDisplayed") return 0;
    return 2;
  }
  const values = program.opts();
  const version = values.version;
  if (!version) {
    logger.error("usage: node scripts/verify_engine.mjs --version <defold version> [--sha1 <sha1>] [--channel stable|beta|alpha] [--keep <dir>]");
    return 2;
  }
  // Releases are published per channel. A pre-release build is only found
  // under its own channel, and its loader only under its commit, not a tag.
  const channel = values.channel || "stable";
  if (!["stable", "beta", "alpha"].includes(channel)) {
    logger.error(`unknown channel '${channel}'; use stable, beta, or alpha`);
    return 2;
  }
  let sha1 = values.sha1;
  if (!sha1) {
    const info = await client.fetchReleaseInfo(channel);
    if (info.version !== version) {
      logger.error(`the current ${channel} release is ${info.version}; pass --sha1 for ${version}`);
      return 2;
    }
    sha1 = info.sha1;
  }

  const keep = values.keep;
  const work = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), "dmg-verify-"));
  mkdirSync(work, { recursive: true });
  try {
    logger.log(`Defold ${version} (${sha1})${channel === "stable" ? "" : `, ${channel} channel`}`);
    const { glue, wasm } = await client.fetchEngine(channel, sha1);
    const loaderTemplate = await client.fetchLoaderTemplate([version, sha1]);
    if (!loaderTemplate) throw new Error(`dmloader.js was not found in the Defold source tree at tag ${version} or commit ${sha1}`);
    if (keep) {
      writeFileSync(join(work, "dmengine_release.js"), glue);
      writeFileSync(join(work, "dmengine_release.wasm"), wasm);
      writeFileSync(join(work, "dmloader.template.js"), loaderTemplate);
    }

    // A bundle with the real loader, glue, and binary; only the archive is filler.
    const bundle = writeSyntheticBundle({
      directory: join(work, "bundle"),
      exeName: "StockEngine",
      glue,
      wasm,
      loaderTemplate,
      engineVersion: version,
      sdkSha1: sha1,
    });
    const inspection = inspectBundle(bundle.directory);
    const features = Object.keys(inspection.scan.features).filter((name) => inspection.scan.features[name]);
    logger.log(`  engine binary   ${formatBytes(wasm.length)}, ${inspection.scan.functions.defined} functions, all decoded: ${inspection.scan.complete}`);
    logger.log(`  wasm features   ${features.join(", ") || "none"}; blocking: ${inspection.scan.blocking.join(", ") || "none"}`);
    logger.log(`  memory          ${JSON.stringify(inspection.scan.memory)}`);
    if (!inspection.policy.ok) {
      for (const error of inspection.policy.errors) logger.error(`  blocked         ${error}`);
      return 1;
    }

    let report = null;
    for (const platform of PLATFORM_NAMES) {
      const result = exportBundle({
        bundleDir: bundle.directory, platform, appId: "verify", outputDir: join(work, `out-${platform}`),
      });
      report = result;
      logger.log(`  ${platform.padEnd(15)} main ${formatBytes(result.sizes.main)}, engine binary packaged ${formatBytes(result.sizes.wasmPackaged)}`);
    }
    logger.log(`  engine module   ${formatBytes(report.sizes.engineModule)}, eval sites ${report.report.engineModule.evalSites}, `
      + `strict-mode rewrites ${report.report.engineModule.duplicateParameterRewrites}`);
    logger.log("  contract        matched; the composed module parses in sloppy and strict mode");
    logger.log("");
    logger.log("support-matrix.json entry:");
    logger.log(JSON.stringify({
      defoldVersion: version,
      engineSha1: sha1,
      variant: "release",
      wasmSha256: inspection.wasmSha256,
      glueSha256: inspection.glueSha256,
      architecture: "wasm-web",
      analysedOn: new Date().toISOString().slice(0, 10),
      wasm: {
        blockingFeatures: inspection.scan.blocking,
        features,
        importedMemory: inspection.scan.memory ? inspection.scan.memory.imported : false,
        initialPages: inspection.scan.memory ? inspection.scan.memory.initialPages : null,
        maximumPages: inspection.scan.memory ? inspection.scan.memory.maximumPages : null,
      },
      validation: {
        staticContract: "verified", wasmFeatureScan: "verified",
        devtool: Object.fromEntries(PLATFORM_NAMES.map((name) => [name, "not-run"])),
        realDevice: Object.fromEntries(PLATFORM_NAMES.map((name) => [name, "not-run"])),
      },
    }, null, 2));
    return 0;
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true });
  }
}

main().then((code) => { process.exitCode = code; }, (error) => {
  logger.error(`error: ${error.message}`);
  process.exitCode = 1;
});
