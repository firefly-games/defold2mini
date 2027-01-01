import { Command, CommanderError } from "commander";

import { ExportError, UsageError } from "./core/errors.mjs";
import { logger as defaultLogger } from "./core/logger.mjs";
import { loadSupportMatrix } from "./core/meta.mjs";
import { prepareNativeProject } from "./engine/native_project.mjs";
import { createBuildCommand } from "./cli/build.mjs";
import { createExportCommand } from "./cli/export.mjs";
import { createInspectCommand } from "./cli/inspect.mjs";

// Commander owns validation. This moves the legacy options-first spelling
// into the selected command without treating an option value as a command.
function placeCommandFirst(argv, commands, options) {
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (commands.has(token)) return [token, ...argv.slice(0, index), ...argv.slice(index + 1)];
    const [flag] = token.split("=", 1);
    const option = options.get(flag);
    if (!option) break;
    if (option.required && token === flag) index++;
  }
  return argv;
}

function prepareArguments(argv, program) {
  const options = new Map();
  for (const command of program.commands) {
    for (const option of command.options) options.set(option.long, option);
  }
  const commands = new Set(program.commands.map((command) => command.name()));
  argv = placeCommandFirst(argv, commands, options);

  const flags = new Set([...options.keys(), "--help", "-h", "--version", "-v"]);
  const args = [];
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--") return [...args, ...argv.slice(index)];
    if (token !== "--engine-arg") {
      args.push(token);
      continue;
    }

    const value = argv[++index];
    if (!value || value === "--" || flags.has(value.split("=", 1)[0])) {
      throw new UsageError("--engine-arg needs a value; use --engine-arg=<arg> to forward a CLI flag");
    }

    args.push(`--engine-arg=${value}`);
  }
  return args;
}

/**
 * @param {string[]} argv Command arguments without the Node executable and script path.
 * @param {object} [options] Optional Bob runner and output logger.
 * @returns {number} Exit code for success (0), export failure (1) or invalid usage (2).
 */
export function main(argv, { spawn, logger = defaultLogger } = {}) {
  let code = 0;
  const io = { logger, spawn, finish: (status) => { code = status; } };
  const program = new Command("defold-minigame")
    .description("Export a Defold HTML5 bundle as a WeChat, Douyin, or TikTok mini game")
    .version(loadSupportMatrix().toolVersion, "-v, --version")
    .showHelpAfterError("Run defold-minigame --help for usage.")
    .configureOutput({
      writeOut: (message) => logger.log(message.trimEnd()),
      writeErr: (message) => logger.error(message.trimEnd()),
    })
    .exitOverride();

  program
    .addCommand(new Command("stage-native")
      .requiredOption("--output <dir>", "Temporary native project for editor.bob")
      .action(({ output }) => { prepareNativeProject(".", output); })
      .copyInheritedSettings(program), { hidden: true })
    .addCommand(createBuildCommand(io).copyInheritedSettings(program))
    .addCommand(createExportCommand(io).copyInheritedSettings(program))
    .addCommand(createInspectCommand(io).copyInheritedSettings(program));

  if (!argv.length) {
    program.outputHelp();
    return 2;
  }

  try {
    program.parse(prepareArguments(argv, program), { from: "user" });
    return code;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.code === "commander.helpDisplayed" || error.code === "commander.version" ? 0 : 2;
    }

    if (error instanceof UsageError) {
      logger.error(`error: ${error.message}`);
      logger.error("Run defold-minigame --help for usage.");
      return 2;
    }

    if (error instanceof ExportError) {
      logger.error(`error: ${error.message}`);
      if (error.hint) logger.error(`hint: ${error.hint}`);
      return 1;
    }
    throw error;
  }
}
