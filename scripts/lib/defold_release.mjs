/**
 * Shared Defold release utilities: Mustache rendering for dmloader.js,
 * synthetic bundle writer, and remote Defold release download client.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Mustache from "mustache";

import { sha1 } from "../../src/core/meta.mjs";

export const LOADER_PATHS = Object.freeze([
  "com.dynamo.cr/com.dynamo.cr.bob/src/com/dynamo/bob/bundle/resources/web/dmloader.js",
  "com.dynamo.cr/com.dynamo.cr.bob/src/com/dynamo/bob/bundle/resources/jsweb/dmloader.js",
]);

/** Expands flat dotted keys (e.g. `"html5.retry_time"`) into nested objects for Mustache. */
function expandDottedKeys(view) {
  const expanded = {};
  for (const [key, value] of Object.entries(view)) {
    if (!key.includes(".")) {
      expanded[key] = value;
      continue;
    }
    const parts = key.split(".");
    let cursor = expanded;
    for (let index = 0; index < parts.length - 1; index += 1) {
      if (!cursor[parts[index]] || typeof cursor[parts[index]] !== "object") cursor[parts[index]] = {};
      cursor = cursor[parts[index]];
    }
    cursor[parts[parts.length - 1]] = value;
  }
  return expanded;
}

/** Renders a Defold dmloader.js Mustache template without HTML-escaping JS source. */
export function renderMustache(template, view) {
  return Mustache.render(template, expandDottedKeys(view), {}, { escape: (text) => String(text) });
}

function deterministicFiller(size, seed) {
  const data = Buffer.alloc(size);
  let state = seed >>> 0;
  for (let index = 0; index < size; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[index] = state >>> 24;
  }
  return data;
}

/**
 * Writes an HTML5 bundle folder in the shape bob.jar writes, using the given
 * loader template, Emscripten glue, and WebAssembly binary.
 */
export function writeSyntheticBundle(options) {
  const directory = options.directory || mkdtempSync(join(tmpdir(), "dmg-bundle-"));
  const exeName = options.exeName || "HelloMiniGame";
  const glue = options.glue;
  const wasm = Buffer.from(options.wasm);
  mkdirSync(join(directory, "archive"), { recursive: true });

  const arcdSize = options.archiveSize ?? 5000;
  const firstPiece = Math.floor(arcdSize * 0.6);
  const sources = [
    ["game.projectc", [Buffer.from("[project]\ntitle = Hello Mini Game\n[display]\nwidth = 640\n", "utf8")]],
    ["game.arci", [deterministicFiller(256, 1)]],
    ["game.arcd", [deterministicFiller(firstPiece, 2), deterministicFiller(arcdSize - firstPiece, 3)]],
    ["game.dmanifest", [deterministicFiller(128, 4)]],
    ["game.public.der", [deterministicFiller(162, 5)]],
  ];
  const archive = new Map();
  const content = [];
  let totalSize = 0;
  for (const [name, parts] of sources) {
    const dot = name.indexOf(".");
    const stem = name.slice(0, dot);
    const extension = name.slice(dot);
    const pieces = [];
    let offset = 0;
    parts.forEach((part, index) => {
      const pieceName = `${stem}${index}${extension}`;
      writeFileSync(join(directory, "archive", pieceName), part);
      pieces.push({ name: pieceName, offset });
      offset += part.length;
    });
    const whole = Buffer.concat(parts);
    archive.set(name, whole);
    const entry = { name, size: whole.length, pieces };
    if (options.archiveSha1) entry.sha1 = sha1(whole);
    content.push(entry);
    totalSize += whole.length;
  }
  const archiveDescription = { content, total_size: totalSize };
  options.changeArchiveDescription?.(archiveDescription);
  const description = JSON.stringify(archiveDescription);
  writeFileSync(join(directory, "archive", "archive_files.json"), description);

  const glueBuffer = Buffer.from(glue, "utf8");
  writeFileSync(join(directory, `${exeName}_wasm.js`), glueBuffer);
  writeFileSync(join(directory, `${exeName}.wasm`), wasm);
  if (options.threadedVariant) {
    writeFileSync(join(directory, `${exeName}_pthread_wasm.js`), "// threaded engine glue stand-in\n");
    writeFileSync(join(directory, `${exeName}_pthread.wasm`), wasm);
  }

  const view = {
    DEFOLD_ARCHIVE_LOCATION_PREFIX: "archive",
    DEFOLD_ARCHIVE_LOCATION_SUFFIX: "",
    DEFOLD_ENGINE_ARGUMENTS: ["--verify-graphics-calls=false"],
    DEFOLD_HEAP_SIZE: options.heapSize ?? 268435456,
    "html5.retry_time": 1,
    "html5.retry_count": 10,
    "html5.show_made_with_defold": false,
    "html5.show_fullscreen_button": false,
    "html5.wasm_streaming": "false",
    "html5.verify_downloaded_file_size": true,
    "display.width": options.width ?? 640,
    "display.height": options.height ?? 1136,
    "display.high_dpi": options.highDpi === true ? 1 : "",
    DEFOLD_MIN_PIXEL_RATIO: options.minPixelRatio ?? 0,
    DEFOLD_MAX_PIXEL_RATIO: options.maxPixelRatio ?? 0,
    DEFOLD_HAS_WEBGPU: false,
    DEFOLD_SCALE_MODE_IS_DOWNSCALE_FIT: true,
    DEFOLD_SCALE_MODE_IS_STRETCH: false,
    DEFOLD_SCALE_MODE_IS_FIT: false,
    DEFOLD_SCALE_MODE_IS_NO_SCALE: false,
    DEFOLD_ARCHIVE_SHA1: sha1(description),
    DEFOLD_WASM_SHA1: sha1(wasm),
    DEFOLD_WASM_SIZE: wasm.length,
    DEFOLD_WASMJS_SHA1: sha1(glueBuffer),
    DEFOLD_WASMJS_SIZE: glueBuffer.length,
    DEFOLD_WASM_PTHREAD_SHA1: "",
    DEFOLD_WASM_PTHREAD_SIZE: 0,
    DEFOLD_WASMJS_PTHREAD_SHA1: "",
    DEFOLD_WASMJS_PTHREAD_SIZE: 0,
    DEFOLD_ENGINE_VERSION: options.engineVersion ?? "",
    DEFOLD_SDK_SHA1: options.sdkSha1 ?? "",
    DEFOLD_HAS_WASM_ENGINE: true,
    DEFOLD_HAS_WASM_PTHREAD_ENGINE: options.threadedVariant ? "true" : "false",
    "exe-name": exeName,
  };
  writeFileSync(join(directory, "dmloader.js"), renderMustache(options.loaderTemplate, view));
  writeFileSync(join(directory, "index.html"), '<!DOCTYPE html><html><body><canvas id="canvas"></canvas></body></html>\n');

  return { directory, exeName, archive };
}

/** HTTP client for downloading official Defold release artefacts and loader templates. */
export class DefoldReleaseClient {
  #fetchImpl;

  constructor(fetchImpl = fetch) {
    this.#fetchImpl = fetchImpl;
  }

  async download(url, { binary = false, optional = false } = {}) {
    const response = await this.#fetchImpl(url);
    if (!response.ok) {
      if (optional) return null;
      throw new Error(`GET ${url} → ${response.status}`);
    }
    return binary ? Buffer.from(await response.arrayBuffer()) : response.text();
  }

  async fetchReleaseInfo(channel) {
    return JSON.parse(await this.download(`https://d.defold.com/${channel}/info.json`));
  }

  async fetchEngine(channel, sha1Hash) {
    const base = `https://d.defold.com/archive/${channel}/${sha1Hash}/engine/wasm-web`;
    const [glue, wasm] = await Promise.all([
      this.download(`${base}/dmengine_release.js`),
      this.download(`${base}/dmengine_release.wasm`, { binary: true }),
    ]);
    return { glue, wasm };
  }

  async fetchLoaderTemplate(refs) {
    for (const ref of refs) {
      for (const path of LOADER_PATHS) {
        const template = await this.download(
          `https://raw.githubusercontent.com/defold/defold/${ref}/${path}`,
          { optional: true },
        );
        if (template) return template;
      }
    }
    return null;
  }
}
