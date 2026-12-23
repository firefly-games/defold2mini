/**
 * Optional step: build the HTML5 bundle from a Defold project with bob.jar,
 * powered by `execa` (`execaSync`).
 */

import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { execaSync } from "execa";

import { ExportError } from "../core/errors.mjs";
import { isDirectory, isFile } from "../core/fs.mjs";

export class BobBuilder {
  #runProcess;

  constructor({ runProcess = null } = {}) {
    this.#runProcess = runProcess;
  }

  /** Arguments for a single-threaded release HTML5 bundle. */
  buildArguments({ bobJar, projectDir, bundleOutput, variant = "release", extraArguments = [] }) {
    return [
      "-Djava.awt.headless=true",
      // Explicit main class supports both standalone bob.jar and Defold Editor's defold-<sha>.jar.
      "-cp", bobJar,
      "com.dynamo.bob.Bob",
      "--root", projectDir,
      "--platform", "wasm-web",
      // Only the single-threaded engine: mini-game hosts have no WebAssembly threads.
      "--architectures", "wasm-web",
      "--variant", variant,
      "--bundle-output", bundleOutput,
      ...extraArguments,
      "resolve", "build", "bundle",
    ];
  }

  /** Finds the folder bob wrote: the one that contains dmloader.js. */
  locateBundle(bundleOutput) {
    if (isFile(join(bundleOutput, "dmloader.js"))) return bundleOutput;
    if (isDirectory(bundleOutput)) {
      for (const entry of readdirSync(bundleOutput)) {
        const candidate = join(bundleOutput, entry);
        if (isFile(join(candidate, "dmloader.js"))) return candidate;
      }
    }
    throw new ExportError(`bob.jar finished, but no HTML5 bundle was found under ${bundleOutput}`);
  }

  /**
   * @param {{ projectDir: string, bobJar: string, bundleOutput: string, java?: string, variant?: string,
   *           extraArguments?: string[], spawn?: Function, logger?: object }} options
   * @returns {string} the HTML5 bundle directory
   */
  build(options) {
    const projectDir = resolve(String(options.projectDir || ""));
    if (!isFile(join(projectDir, "game.project"))) {
      throw new ExportError(`no game.project was found in ${projectDir}`);
    }
    const bobJar = resolve(String(options.bobJar || ""));
    if (!isFile(bobJar)) {
      throw new ExportError(
        `bob jar was not found at ${bobJar}`,
        { hint: "Pass standalone bob.jar or the Defold editor's packages/defold-<sha>.jar via --bob." },
      );
    }
    const bundleOutput = resolve(String(options.bundleOutput));
    const java = options.java || "java";
    const args = this.buildArguments({
      bobJar, projectDir, bundleOutput, variant: options.variant, extraArguments: options.extraArguments,
    });
    if (options.logger) options.logger.warn(`running: ${java} ${args.join(" ")}`);

    const customRunner = options.spawn || this.#runProcess;
    let status;
    let error;
    if (customRunner) {
      const result = customRunner(java, args, { cwd: projectDir, stdio: "inherit" });
      status = result.status;
      error = result.error;
    } else {
      const result = execaSync(java, args, { cwd: projectDir, stdio: "inherit", reject: false });
      status = result.exitCode;
      error = result.failed && result.exitCode == null ? result : null;
    }

    if (error) {
      throw new ExportError(
        `could not start ${java}: ${error.shortMessage || error.message}`,
        { hint: "bob.jar needs the JDK version listed in the Defold manual (OpenJDK 25 for Defold 1.14). Pass --java to select it." },
      );
    }
    if (status !== 0) {
      throw new ExportError(`Bob exited with status ${status}`);
    }
    return this.locateBundle(bundleOutput);
  }
}
