// Project-owned, reviewed source. No raw host, file or storage handles are injected.
export const legacyKeys = Object.freeze({});

export function registerProject(methods, platform) {
  // Add reviewed static entries here. A project has no extensions by default.
  const entries = [];
  for (const entry of entries) {
    if (!/^ext\.[a-z][a-z0-9_]*$/.test(entry.name) || methods.has(entry.name) ||
        !["query", "command", "request", "subscribe"].includes(entry.op) ||
        typeof entry.check !== "function" || typeof entry.call !== "function") {
      throw new Error("Invalid project extension");
    }
    if (entry.platforms.includes(platform)) methods.set(entry.name, entry);
  }
}
