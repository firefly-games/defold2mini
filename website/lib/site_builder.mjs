/**
 * Composable static site builder: loads data, renders all HTML pages in memory,
 * guards the destination path, and writes output files + assets.
 */

import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isInside } from "../../src/core/fs.mjs";
import { REPO_ROOT } from "../../src/core/meta.mjs";
import { SiteRenderer } from "./renderer.mjs";
import { SiteDataLoader } from "./site_data.mjs";

const WEBSITE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export class SiteBuilder {
  #dataLoader;
  #renderer;
  #repoRoot;
  #websiteDir;

  constructor({
    repoRoot = REPO_ROOT,
    websiteDir = WEBSITE_ROOT,
    dataLoader = new SiteDataLoader({ repoRoot }),
    renderer = new SiteRenderer({ dataLoader, websiteDir }),
  } = {}) {
    this.#repoRoot = repoRoot;
    this.#websiteDir = websiteDir;
    this.#dataLoader = dataLoader;
    this.#renderer = renderer;
  }

  load() {
    return this.#dataLoader.load();
  }

  /** Renders every page without touching the disk. */
  render(site = this.load()) {
    return this.#renderer.renderAll(site);
  }

  /**
   * @param {{ outDir?: string }} [options]
   * @returns {{ outDir: string, pages: object[] }}
   */
  build(options = {}) {
    const outDir = resolve(options.outDir || join(this.#websiteDir, "dist"));
    if (isInside(outDir, this.#repoRoot) || isInside(outDir, this.#websiteDir)) {
      throw new Error(`refusing to build the site into ${outDir}: the folder is emptied first`);
    }
    // Render everything before the old output is removed: a broken link then
    // leaves the previous build in place.
    const site = this.load();
    const pages = this.render(site);
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    for (const page of pages) {
      const file = join(outDir, page.route, "index.html");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, page.html);
      page.file = file;
    }
    cpSync(join(this.#websiteDir, "assets"), join(outDir, "assets"), { recursive: true });
    mkdirSync(join(outDir, "images"), { recursive: true });
    for (const drawn of site.figures) writeFileSync(join(outDir, "images", drawn.file), drawn.svg);
    cpSync(join(this.#repoRoot, "docs", "screenshots"), join(outDir, "screenshots"), { recursive: true });
    cpSync(join(this.#repoRoot, "docs", "videos"), join(outDir, "videos"), { recursive: true });
    // Tells GitHub Pages to serve the files as they are.
    writeFileSync(join(outDir, ".nojekyll"), "");
    return { outDir, pages };
  }
}
