// Reproduce the tag ZIP consumed by Defold, then resolve it from a clean project.
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Command } from "commander";
import { execa } from "execa";

import { logger } from "../src/core/logger.mjs";
import { isFile } from "../src/core/fs.mjs";
import { REPO_ROOT } from "../src/core/meta.mjs";
import { buildBobArguments } from "../src/engine/bob_builder.mjs";
import { locateBundle } from "../src/engine/bundle_reader.mjs";
import { inspectBundle } from "../src/exporter/exporter.mjs";

async function verify({ bob, java, ref }) {
  const { stdout: source } = await execa("git", ["rev-parse", "--verify", "--end-of-options", ref + "^{}"], {
    cwd: REPO_ROOT,
    stderr: "inherit",
  });
  const root = mkdtempSync(join(tmpdir(), "defold-library-consumer-"));
  const zipPath = join(root, "sdk.zip");
  const consumerArchive = join(root, "consumer.tar");
  const bundleOutput = join(root, "html");
  const server = createServer();
  try {
    await execa("git", ["archive", "--format=zip", "--prefix=defold2mini/", "--output=" + zipPath, source], {
      cwd: REPO_ROOT, stdio: "inherit",
    });
    await execa("git", ["archive", "--format=tar", "--output=" + consumerArchive, source, "game.project", "example/api"], {
      cwd: REPO_ROOT, stdio: "inherit",
    });
    await execa("tar", ["-xf", consumerArchive], { cwd: root, stdio: "inherit" });

    const library = readFileSync(zipPath);
    let downloads = 0;
    server.on("request", (request, response) => {
      if (request.method !== "GET" || request.url !== "/sdk.zip") {
        response.writeHead(404).end();
        return;
      }
      downloads++;
      response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": library.length });
      response.end(library);
    });
    const listening = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await listening;

    const project = join(root, "game.project");
    const config = readFileSync(project, "utf8");
    if (!/^\[project\]$/m.test(config)) throw new Error("consumer game.project is missing its project section");
    const url = "http://127.0.0.1:" + server.address().port + "/sdk.zip";
    const dependencies = Array.from(config.matchAll(/^dependencies#(\d+)\s*=/gm), ([, index]) => Number(index));
    const index = Math.max(-1, ...dependencies) + 1;
    writeFileSync(project, config.replace(/^\[project\]$/m, "[project]\ndependencies#" + index + " = " + url));

    // Run Bob asynchronously so the loopback server can respond to its resolver.
    const args = buildBobArguments({
      bobJar: resolve(bob), projectDir: root, bundleOutput,
    });
    await execa(java, args, { cwd: root, stdio: "inherit" });
    if (downloads === 0) throw new Error("Bob did not request the library ZIP");
    for (const resource of ["sdk.luac", "internal/content_mount.luac", "internal/delivery.luac",
      "internal/objects.luac", "internal/transport.luac", "internal/wechat_game.luac", "pump.scriptc", "pump.goc"]) {
      if (!isFile(join(root, "build", "default", "minigame", resource))) {
        throw new Error("the consumer project did not compile SDK resource " + resource);
      }
    }
    const inspection = inspectBundle(locateBundle(bundleOutput));
    if (!inspection.policy.ok || !inspection.engineRecord) {
      throw new Error("the consumer bundle does not match the verified release engine");
    }
    logger.log("Defold library ZIP resolves, builds and bundles from " + source);
  } finally {
    try {
      if (server.listening) await new Promise((done) => server.close(done));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

const program = new Command("verify-defold-consumer")
  .requiredOption("--bob <path>", "Bob jar from the supported Defold release")
  .option("--java <path>", "Java executable", "java")
  .option("--ref <ref>", "Git commit or tree to archive", "HEAD");
program.parse();
try {
  await verify(program.opts());
} catch (error) {
  logger.error(error.message);
  process.exitCode = 1;
}
