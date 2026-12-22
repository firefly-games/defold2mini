/**
 * Domain error types shared across the CLI, exporter, and build scripts.
 */

/** An error whose message is meant for the person running the export. */
export class ExportError extends Error {
  constructor(message, { hint } = {}) {
    super(message);
    this.name = "ExportError";
    this.hint = hint || null;
  }
}

/** An error caused by invalid command-line arguments or invocation syntax. */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}
