/**
 * Domain error types shared across the CLI, exporter, and build scripts.
 */

/**
 * An error whose message is meant for the person running the export.
 * @param {string} message User-facing failure.
 * @param {object} [options] Optional recovery hint.
 */
export class ExportError extends Error {
  constructor(message, { hint } = {}) {
    super(message);
    this.name = "ExportError";
    this.hint = hint || null;
  }
}

/**
 * An error caused by invalid command-line arguments or invocation syntax.
 * @param {string} message Invalid option or invocation to correct.
 */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}
