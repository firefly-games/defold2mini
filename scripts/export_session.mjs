// Isolated candidate. Keep the public CLI on the released runtime until M5.
import { Command } from "commander";
import { MiniGameExporter } from "../src/exporter/exporter.mjs";

const options = new Command()
  .requiredOption("--bundle-dir <dir>")
  .requiredOption("--output-dir <dir>")
  .requiredOption("--platform <name>")
  .requiredOption("--app-id <id>")
  .option("--package-config <file>")
  .option("--boot-layout <layout>")
  .option("--lib-version <version>")
  .parse().opts();
const { sizes, warnings, report } = new MiniGameExporter({ session: true }).export(options);
console.log(JSON.stringify({ sizes, warnings, report }, null, 2));
