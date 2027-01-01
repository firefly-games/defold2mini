import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { Command, Option } from "commander";
import { isInside } from "../core/fs.mjs";
import { prepareNativeProject } from "../engine/native_project.mjs";
import { buildBundle } from "../engine/bob_builder.mjs";
import { prepareExportConfig } from "../exporter/config.mjs";
import { exportPreparedBundle } from "../exporter/exporter.mjs";
import { toExportOptions, withExportOptions, writeExportResult } from "./export.mjs";

/**
 * Configure Bob build and export. The build action owns the temporary bundle.
 * @param {object} options Logger and synchronous process runner.
 * @returns {Command} Build action that cleans up its temporary directory on failure.
 */
export function createBuildCommand({ logger, spawn }) {
  return withExportOptions(new Command("build")
    .description("Build with Bob and export the resulting bundle")
    .requiredOption("--project <dir>", "Folder that contains game.project")
    .requiredOption("--bob <path>", "bob.jar or Defold editor's packages/defold-<sha>.jar")
    .option("--java <path>", "Java executable (default: java)")
    .addOption(new Option("--variant <name>", "Bob build variant").choices(["release", "debug"]).default("release"))
    .option("--all-packages", "Build Defold Base and named content archives")
    .option("--settings <file>", "Bob project settings overlay"))
    .action((options) => {
      const exportOptions = toExportOptions(options);
      const allPackages = options.allPackages || exportOptions.allPackages;
      const temporary = mkdtempSync(join(tmpdir(), "defold-minigame-bundle-"));
      try {
        const native = exportOptions.messageDelivery === "native";
        const projectDir = native ? join(temporary, "project") : options.project;
        const config = prepareExportConfig(exportOptions,
          allPackages ? { project: options.project, root: projectDir } : undefined);
        if (native) prepareNativeProject(options.project, projectDir);
        // Bob mounts the parent of an external settings file. Reference the
        // staged copy for in-project overlays to avoid mounting resources twice.
        const settings = options.settings && (native && isInside(options.project, options.settings)
          ? resolve(projectDir, relative(options.project, options.settings)) : resolve(options.settings));
        const bundleDir = buildBundle({
          projectDir,
          bobJar: options.bob,
          java: options.java,
          variant: options.variant,
          extraArguments: [
            ...(settings ? ["--settings", settings] : []),
            ...(allPackages ? ["--all-packages"] : []),
          ],
          bundleOutput: native ? join(temporary, "bundle") : temporary,
          spawn,
          logger,
          diagnosticsOnly: options.json,
        });
        writeExportResult(exportPreparedBundle(config, bundleDir), options.json, logger);
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    });
}
