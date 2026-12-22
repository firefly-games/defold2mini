#!/usr/bin/env node
/**
 * Serves website/dist on this machine only, for a look before publishing.
 *
 *   node website/build.mjs && node website/serve.mjs
 *   PORT=8080 node website/serve.mjs
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { logger } from "../src/core/logger.mjs";
import { startPreviewServer } from "./lib/preview_server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "dist");
const chosen = process.env.PORT;

try {
  const server = await startPreviewServer({
    root,
    port: chosen === undefined ? undefined : Number(chosen),
    strict: chosen !== undefined,
  });
  if (server.skipped.length > 0) {
    logger.log(`Port ${server.skipped.join(", ")} is in use by another program; using ${server.port} instead.`);
  }
  logger.log("Defold Mini Game website");
  logger.log(`  ${server.url}      中文`);
  logger.log(`  ${server.url}en/   English`);
  logger.log("Ctrl+C to stop");
} catch (error) {
  logger.error(`cannot serve the site: ${error.message}`);
  process.exitCode = 1;
}
