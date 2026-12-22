/**
 * Loads repository data, diagrams, Lua API metadata, code snippets, and
 * screenshot dimensions for the static documentation site.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { imageSize } from "image-size";

import { REFERENCE_SIZES, renderFigures } from "../../scripts/generate_diagrams.mjs";
import { readLuaApi } from "../../scripts/lib/lua_api.mjs";
import { readText } from "../../src/core/fs.mjs";
import { REPO_ROOT, formatMegabytes, repositoryUrl } from "../../src/core/meta.mjs";

export { repositoryUrl };

/** Width and height of a PNG file, read via `image-size`. */
export function pngSize(path) {
  const info = imageSize(readFileSync(path));
  if (info.type !== "png" || !info.width || !info.height) throw new Error(`${path} is not a PNG file`);
  return { width: info.width, height: info.height };
}

export function compareVersions(leftVersion, rightVersion) {
  return String(leftVersion).localeCompare(String(rightVersion), undefined, { numeric: true });
}

/** Every fenced code block of one language in a document, without list indentation. */
export function codeBlocks(markdown, language) {
  const lines = markdown.split("\n");
  const blocks = [];
  for (let start = 0; start < lines.length; start += 1) {
    if (lines[start].trim() !== `\`\`\`${language}`) continue;
    const indent = lines[start].search(/\S/);
    const body = [];
    let index = start + 1;
    for (; index < lines.length && lines[index].trim() !== "```"; index += 1) {
      body.push(lines[index].slice(Math.min(indent, lines[index].search(/\S|$/))));
    }
    blocks.push(body.join("\n"));
    start = index;
  }
  return blocks;
}

/** The first fenced block of a language in a document, without its list indentation. */
export function firstCodeBlock(markdown, language) {
  const blocks = codeBlocks(markdown, language);
  if (blocks.length === 0) throw new Error(`no ${language} code block to show on the home page`);
  return blocks[0];
}

export class SiteDataLoader {
  #repoRoot;

  constructor({ repoRoot = REPO_ROOT } = {}) {
    this.#repoRoot = repoRoot;
  }

  get repoRoot() {
    return this.#repoRoot;
  }

  readRepoFile(relativePath) {
    return readText(join(this.#repoRoot, relativePath));
  }

  readScreenshotSize(fileName) {
    const file = join(this.#repoRoot, "docs", "screenshots", fileName);
    if (!existsSync(file)) throw new Error(`docs/screenshots/${fileName} is missing`);
    return pngSize(file);
  }

  load() {
    const matrix = JSON.parse(this.readRepoFile("support-matrix.json"));
    const pkg = JSON.parse(this.readRepoFile("package.json"));
    const api = readLuaApi();
    const mainLimits = new Set(Object.values(matrix.platformContracts).map((platform) => platform.packageLimitsBytes.main));
    if (mainLimits.size !== 1) throw new Error("the site copy assumes one main-package limit for every platform");
    return {
      matrix,
      api,
      figures: renderFigures(matrix),
      repository: repositoryUrl(pkg),
      values: {
        version: matrix.toolVersion,
        abi: String(matrix.bridgeAbi),
        platforms: String(Object.keys(matrix.platformContracts).length),
        functions: String(api.count),
        mainLimit: formatMegabytes([...mainLimits][0]),
        referenceDefold: REFERENCE_SIZES.defoldVersion,
      },
    };
  }

  extractHomeSnippets(lang, documents) {
    const quickStart = this.readRepoFile(documents.find((doc) => doc.id === "quick-start").source[lang]);
    const agentsGuide = this.readRepoFile(documents.find((doc) => doc.id === "agents").source[lang]);
    return {
      luaSnippet: firstCodeBlock(quickStart, "lua"),
      exportExample: this.#extractExportExample(quickStart),
      agentInstall: this.#extractAgentInstall(agentsGuide),
    };
  }

  #extractExportExample(markdown) {
    const command = firstCodeBlock(markdown, "bash").split("\n");
    const start = command.findIndex((line) => line.startsWith("node bin/defold-minigame.mjs export"));
    const output = firstCodeBlock(markdown, "text");
    if (start < 0 || !output.startsWith("Exported ")) {
      throw new Error("the quick start no longer shows the export command and its output; the home page quotes them");
    }
    return { command: command.slice(start).join("\n"), output };
  }

  #extractAgentInstall(markdown) {
    const textBlocks = codeBlocks(markdown, "text");
    const bashBlocks = codeBlocks(markdown, "bash");
    const install = {
      plugin: textBlocks.find((block) => block.startsWith("/plugin install ") && block.includes(" --marketplace ")),
      link: bashBlocks.find((block) => block.includes("ln -s ") && block.includes(".agents/skills")),
      installer: bashBlocks.find((block) => block.startsWith("npx skills add ")),
      read: textBlocks.find((block) => block.endsWith("/SKILL.md")),
    };
    for (const [name, block] of Object.entries(install)) {
      if (!block) throw new Error(`the agent guide no longer shows the "${name}" line; the home page quotes it`);
    }
    return install;
  }
}
