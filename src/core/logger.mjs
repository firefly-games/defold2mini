/**
 * Shared CLI and script logger powered by `consola`.
 *
 * Uses a plain, deterministic line reporter so CLI output is readable in
 * terminals, CI logs, and automated tests without ANSI escape noise.
 */

import { createConsola } from "consola";

function formatArgs(args) {
  return args.map((item) => (typeof item === "string" ? item : String(item))).join(" ");
}

export function createPlainReporter({
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  return {
    log(logObj) {
      const line = `${formatArgs(logObj.args)}\n`;
      if (logObj.type === "error" || logObj.type === "fatal" || logObj.type === "warn") {
        stderr.write(line);
      } else {
        stdout.write(line);
      }
    },
  };
}

export function createLogger(options = {}) {
  const { reporters, stdout, stderr, level = 3 } = options;
  return createConsola({
    level,
    reporters: reporters || [createPlainReporter({ stdout, stderr })],
  });
}

export const logger = createLogger();
