#!/usr/bin/env node
/**
 * Builds the documentation site into website/dist, or into --out <folder>.
 */

import { Command } from "commander";

import { logger } from "../src/core/logger.mjs";
import { isMainModule } from "../src/core/meta.mjs";
import { SiteRenderer, relativeHref, resolveDocumentLink } from "./lib/renderer.mjs";
import { SiteBuilder } from "./lib/site_builder.mjs";
import { SiteDataLoader, repositoryUrl } from "./lib/site_data.mjs";

export {
  SiteBuilder,
  SiteDataLoader,
  SiteRenderer,
  relativeHref,
  repositoryUrl,
  resolveDocumentLink,
};

function main(argv) {
  const program = new Command();
  program
    .name("website/build")
    .option("--out <folder>", "Destination folder")
    .exitOverride()
    .configureOutput({ writeErr: () => {} });
  try {
    program.parse(argv, { from: "user" });
  } catch (error) {
    if (error && error.code === "commander.helpDisplayed") return 0;
    logger.error("usage: node website/build.mjs [--out <folder>]");
    return 2;
  }
  const result = new SiteBuilder().build({ outDir: program.opts().out });
  for (const page of result.pages) logger.log(`  ${page.lang}  /${page.route}`);
  logger.log(`Built ${result.pages.length} pages into ${result.outDir}`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    logger.error(`site build failed: ${error.message}`);
    process.exitCode = 1;
  }
}
