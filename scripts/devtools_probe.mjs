#!/usr/bin/env node
/**
 * Evidence from a run in a developer tool: WeChat DevTools or Douyin DevTools.
 *
 *   node scripts/devtools_probe.mjs inject  --project <export> [--label <name>]
 *        [--capture <ms> ...] [--touch <type>:<x>,<y>@<ms> ...] [--finish <ms>]
 *        [--capture-frames <first>-<last>]
 *        [--storage <key>=<value> ...] [--audible] [--capture-size <pixels>]
 *   node scripts/devtools_probe.mjs collect --storage <simulator user data> --out <folder> [--label <name>]
 *   node scripts/devtools_probe.mjs remove  --project <export>
 *
 * `inject` copies scripts/devtools/probe.js into an exported WeChat or Douyin
 * project and makes game.js load it first. The probe mirrors the console to a file,
 * saves what the canvas shows at the --capture times, and replays the --touch
 * steps (type is start, move, or end; x and y are fractions of the window).
 * Times are milliseconds after the engine is reported running.
 * --capture-frames saves every frame of a range instead, counted from the
 * first frame after the engine started, and ends the run after the last one:
 * that is how a recording is made that drops no frame. A probed run
 * is silent unless --audible is given. --storage overlays ABI 2 KV reads until the probe ends.
 *
 * `collect` reads the newest run with that label from the simulator's storage
 * (…/WeappSimulator/WeappFileSystem/<user>/<appid>/usr), turns the saved
 * frames into PNG files, and prints the console log and the summary.
 *
 * `remove` takes the probe out again and leaves the project as it was
 * exported.
 *
 * A probed project is for the developer tool only. Remove the probe before
 * you upload anything.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Command } from "commander";
import { PNG } from "pngjs";

import { logger } from "../src/core/logger.mjs";
import { isMainModule, sha256 } from "../src/core/meta.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MARKER = 'import "./dmg-probe";';

function fail(message) {
  logger.error(`error: ${message}`);
  return 1;
}

// ── inject ───────────────────────────────────────────────────────────────────

const TOUCH_TYPES = { start: "onTouchStart", move: "onTouchMove", end: "onTouchEnd" };

export function parseTouch(text) {
  const match = /^(start|move|end):([0-9.]+),([0-9.]+)@(\d+)$/.exec(text);
  if (!match) throw new Error(`"${text}" is not a touch step; write it as start:0.5,0.5@2000`);
  const x = Number(match[2]);
  const y = Number(match[3]);
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) throw new Error(`"${text}": x and y are fractions of the window, from 0 to 1`);
  return { type: TOUCH_TYPES[match[1]], x, y, at: Number(match[4]) };
}

export function parseStorage(text) {
  const split = text.indexOf("=");
  if (split < 1) throw new Error(`"${text}" is not a storage entry; write it as key=value`);
  return [text.slice(0, split), text.slice(split + 1)];
}

function checkProbe(project, source) {
  const path = join(project, "dmg-probe.js");
  const injected = source.startsWith(MARKER + "\n");
  if (!existsSync(path)) {
    if (source.includes(MARKER)) throw new Error("probe entry and script do not match");
    return false;
  }
  const script = readFileSync(path, "utf8");
  const body = script.slice(script.indexOf("\n") + 1);
  if (!injected || script !== "// dmg-probe " + sha256(body) + "\n" + body) {
    throw new Error("refusing to replace or remove an unrecognized or edited probe script");
  }
  return true;
}

export function inject({ project, label = "run", captures, captureFrames = null, touches = [], finishAt, mute = true, lifecycle = false, storage = {}, captureSize = 720 }) {
  if (!/^[A-Za-z0-9_-]+$/.test(label)) throw new Error("invalid probe label");
  const directory = resolve(project);
  const entry = join(directory, "game.js");
  if (!existsSync(entry) || !existsSync(join(directory, ".defold-mini-game-export.json"))) {
    throw new Error(`${directory} is not a project this tool exported`);
  }
  const manifest = JSON.parse(readFileSync(join(directory, ".defold-mini-game-export.json"), "utf8"));
  // TikTok is left out on purpose: writing files there can end the client.
  if (manifest.platform && !["wechat", "douyin"].includes(manifest.platform)) {
    throw new Error(`the probe is written for WeChat and Douyin DevTools; this project was exported for ${manifest.platform}`);
  }
  if (captureFrames !== null) {
    const valid = Array.isArray(captureFrames) && captureFrames.length === 2 && captureFrames.every(Number.isInteger)
      && captureFrames[0] >= 1 && captureFrames[1] >= captureFrames[0];
    if (!valid) throw new Error("--capture-frames is a range of frames, written as <first>-<last>, counted from 1");
  }
  // Without a range of frames, two pictures by the clock are the default.
  if (captures === undefined) captures = captureFrames === null ? [1500, 4000] : [];
  const last = Math.max(0, ...captures, ...touches.map((step) => step.at));
  if (!Number.isInteger(captureSize) || captureSize < 16) throw new Error("--capture-size is the longer side of a saved frame, in pixels");
  // A range of frames ends the run itself, after its last frame.
  const ends = captureFrames === null ? finishAt ?? last + 1500 : null;
  const config = { label, captures, captureFrames, touches, finishAt: ends, mute, lifecycle, storage, captureSize };
  const probe = readFileSync(join(HERE, "devtools", "probe.js"), "utf8");
  const placeholder = /\/\*CONFIG\*\/\{[^\n]*\};/;
  if (!placeholder.test(probe)) throw new Error("scripts/devtools/probe.js has no CONFIG placeholder");
  const source = readFileSync(entry, "utf8");
  const injected = checkProbe(directory, source);
  const body = probe.replace(placeholder, () => JSON.stringify(config) + ";");
  writeFileSync(join(directory, "dmg-probe.js"), "// dmg-probe " + sha256(body) + "\n" + body,
    { flag: injected ? "w" : "wx" });
  if (!injected) writeFileSync(entry, `${MARKER}\n${source}`);
  return config;
}

/** Undoes inject(): the project is byte for byte what the exporter wrote. */
export function remove({ project }) {
  const directory = resolve(project);
  const entry = join(directory, "game.js");
  if (!existsSync(entry)) throw new Error(`${directory} has no game.js`);
  const source = readFileSync(entry, "utf8");
  if (!checkProbe(directory, source)) return;
  writeFileSync(entry, source.slice(MARKER.length + 1));
  rmSync(join(directory, "dmg-probe.js"), { force: true });
}

// ── collect ──────────────────────────────────────────────────────────────────

/** An 8-bit RGB PNG from rows of RGBA pixels, encoded with `pngjs`. */
export function encodePng(width, height, rgba) {
  const png = new PNG({ width, height, colorType: 2, inputHasAlpha: true });
  Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).copy(png.data);
  return PNG.sync.write(png, { colorType: 2, filterType: 0 });
}

/** What a saved frame shows, in numbers: how much of it differs from its most common colour. */
export function describeFrame(width, height, rgba) {
  const counts = new Map();
  for (let index = 0; index < width * height; index += 1) {
    const key = (rgba[index * 4] << 16) | (rgba[index * 4 + 1] << 8) | rgba[index * 4 + 2];
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let background = 0;
  let most = 0;
  for (const [key, count] of counts) if (count > most) { most = count; background = key; }
  return {
    colours: counts.size,
    background: `#${background.toString(16).padStart(6, "0")}`,
    drawnShare: Math.round((1 - most / (width * height)) * 1000) / 1000,
  };
}

export function collect({ storage, out, label = "run" }) {
  const root = join(resolve(storage), "dmg-probe");
  if (!existsSync(root)) throw new Error(`${root} does not exist; has the probed project run in the simulator?`);
  const runs = readdirSync(root)
    .filter((name) => name.startsWith(`${label}-`) && /^\d+$/.test(name.slice(label.length + 1))
      && statSync(join(root, name)).isDirectory())
    .sort((a, b) => Number(a.slice(label.length + 1)) - Number(b.slice(label.length + 1)));
  if (runs.length === 0) throw new Error(`no run labelled "${label}" in ${root}`);
  const run = runs[runs.length - 1];
  const directory = join(root, run);
  const target = resolve(out);
  if (existsSync(target) && readdirSync(target).length) {
    throw new Error("collect requires an empty evidence directory for each launch");
  }
  mkdirSync(target, { recursive: true });

  const result = { run, directory, log: "", summary: null, frames: [] };
  if (existsSync(join(directory, "console.log"))) {
    result.log = readFileSync(join(directory, "console.log"), "utf8");
    writeFileSync(join(target, "console.log"), result.log);
  }
  if (existsSync(join(directory, "summary.json"))) {
    result.summary = JSON.parse(readFileSync(join(directory, "summary.json"), "utf8"));
    writeFileSync(join(target, "summary.json"), JSON.stringify(result.summary, null, 2));
  }
  for (const name of readdirSync(directory).filter((entry) => entry.endsWith(".rgba")).sort()) {
    const data = readFileSync(join(directory, name));
    const width = data.readUInt32LE(0);
    const height = data.readUInt32LE(4);
    const rgba = data.subarray(8);
    if (rgba.length !== width * height * 4) throw new Error(`${name} is truncated`);
    const file = join(target, name.replace(/\.rgba$/, ".png"));
    writeFileSync(file, encodePng(width, height, rgba));
    result.frames.push({ file, width, height, ...describeFrame(width, height, rgba) });
  }
  return result;
}

// The capture timer can expire while a throttled simulator is still on the first scene.
export function verifyExample({ summary, frames, log }) {
  if (!summary?.finished || summary.errors !== 0 || !frames.some((frame) => frame.colours > 1) ||
      !Array.isArray(summary.captures) || summary.captures.length !== frames.length ||
      summary.captures.some((frame) => frame.error || !frame.file)) {
    throw new Error("Incomplete example capture or simulator errors");
  }
  const once = (marker) => log.split(marker).length === 2;
  if (!once('"stage":"main_return"') || !once('"stage":"engine_running"') ||
      !once('"stage":"content_archive_staged"') || !once('"stage":"content_archive_released"')) {
    throw new Error("Expected one main, ZIP activation and final release");
  }
  const planned = log.match(/\[apitest\] start tests=(\d+) platform=wechat/);
  const done = log.match(/\[apitest\] done pass=(\d+) fail=0 skip=0 info=0 total=(\d+)\b/);
  const passes = [...log.matchAll(/\[apitest\] pass (\S+) ([^\r\n]+)/g)];
  const details = new Map(passes.map(([, id, detail]) => [id, detail.trim()]));
  if (!planned || !done || !once("[apitest] start ") || planned.index >= done.index ||
      passes.length !== Number(planned[1]) || details.size !== passes.length || planned[1] !== done[1] ||
      passes.length > Number(done[2]) ||
      passes.some(({ index }) => index <= planned.index || index >= done.index) ||
      !once("[apitest] done ") || /\[apitest\] (fail|skip|info) /.test(log)) {
    throw new Error("WeChat example did not finish all automatic checks");
  }
  // A missing case shrinks both the planned and completed counts. Check the release checklist independently.
  const evidence = {
    "runtime.capabilities": /^[1-9]\d* services$/,
    "runtime.info": /^(main|engine-subpackage) \/ [1-9]\d* services$/,
    delivery: /^OK \/ (CHECKED|HOST_ERROR) \+ OK \/ (CHECKED|HOST_ERROR)$/,
    subscribe: /^stop accepted$/,
    unknown: /^UNSUPPORTED$/,
    log: /^sent$/,
    first_playable: /^idempotent$/,
    save: /^SAVE [1-9]\d*$/,
    kv: /^typed values \+ remove$/,
    health: /^(fs|storage) (missing|ok)\/ok$/,
    "package.list": /^(extras, next|next, extras)$/,
    "package.status": /^(active|downloaded|not loaded)$/,
    "package.prefetch": /^completed$/,
    "package.load": /^active$/,
    subpackage_read: /^declared text verified$/,
    load_content: /^LEVEL 2 \/ ZIP OK$/,
    unload_content: /^RELEASE OK$/,
    "lifecycle.current": /^version \d+$/,
    window: /^[1-9]\d* x [1-9]\d*$/,
    audio: /^gain 0 \+ destroy completed$/,
    "club.page": /^created and released$/,
  };
  for (const name of ["getAppBaseInfo", "getBatteryInfoSync", "getDeviceInfo", "getSystemSetting",
    "getWindowInfo", "getBatteryInfo", "getNetworkType"]) {
    evidence["wx." + name] = /^response checked$/;
  }
  for (const [id, expected] of Object.entries(evidence)) {
    if (!expected.test(details.get(id))) throw new Error("Missing example evidence for " + id);
  }
  if (details.size !== Object.keys(evidence).length) throw new Error("Unexpected automatic example case");
  const staged = log.indexOf('"stage":"content_archive_staged"');
  const loaded = log.indexOf("[apitest] pass load_content ");
  const released = log.indexOf('"stage":"content_archive_released"');
  const unloaded = log.indexOf("[apitest] pass unload_content ");
  if (!(planned.index < staged && staged < loaded && loaded < released && released < unloaded)) {
    throw new Error("ZIP activation and release are out of order");
  }
  return { sessionChecked: !details.get("delivery").includes("HOST_ERROR") };
}

// ── command line ─────────────────────────────────────────────────────────────

function collectOption(value, previous) {
  return [...previous, value];
}

function main(argv) {
  let exitCode = 0;
  const program = new Command();
  program
    .name("devtools_probe")
    .exitOverride()
    .configureOutput({ writeErr: (message) => process.stderr.write(message) });

  program
    .command("inject")
    .requiredOption("--project <export>", "Exported WeChat or Douyin project folder")
    .option("--label <name>", "Run label", "run")
    .option("--capture <ms>", "Capture timestamp in ms (repeatable)", collectOption, [])
    .option("--capture-frames <first-last>", "Capture a frame range")
    .option("--touch <spec>", "Touch event <type>:<x>,<y>@<ms> (repeatable)", collectOption, [])
    .option("--finish <ms>", "Stop the probed run after ms")
    .option("--lifecycle", "Replay hide and show callbacks after startup")
    .option("--audible", "Keep audio unmuted")
    .option("--capture-size <pixels>", "Longer side of saved frames in pixels", "720")
    .option("--storage <key=value>", "Override ABI 2 KV reads during capture (repeatable)", collectOption, [])
    .action((options) => {
      const captures = options.capture.map(Number);
      const config = inject({
        project: options.project,
        label: options.label,
        captures: captures.length > 0 ? captures : undefined,
        captureFrames: options.captureFrames === undefined ? null : options.captureFrames.split("-").map(Number),
        touches: options.touch.map(parseTouch),
        finishAt: options.finish === undefined ? undefined : Number(options.finish),
        mute: !options.audible,
        lifecycle: !!options.lifecycle,
        captureSize: Number(options.captureSize),
        storage: Object.fromEntries(options.storage.map(parseStorage)),
      });
      logger.log(`probe injected into ${resolve(options.project)}: ${JSON.stringify({ ...config, storage: Object.keys(config.storage).length })}`);
      logger.log("This project is for the developer tool only; remove the probe before uploading.");
    });

  program
    .command("remove")
    .requiredOption("--project <export>", "Exported project folder")
    .action((options) => {
      remove({ project: options.project });
      logger.log(`probe removed from ${resolve(options.project)}`);
    });

  program
    .command("collect")
    .requiredOption("--storage <dir>", "Simulator user data folder")
    .requiredOption("--out <folder>", "Output folder")
    .option("--verify-example", "Require the full WeChat example run, including ZIP release")
    .option("--label <name>", "Run label", "run")
    .action((options) => {
      const result = collect({ storage: options.storage, out: options.out, label: options.label });
      logger.log(`run ${result.run}`);
      logger.log(result.log.trimEnd());
      logger.log("");
      for (const frame of result.frames) {
        logger.log(`${frame.file}  ${frame.width}x${frame.height}  ${frame.colours} colours, ${Math.round(frame.drawnShare * 100)}% differs from the background ${frame.background}`);
      }
      if (result.summary) logger.log(`summary: ${JSON.stringify(result.summary)}`);
      if (options.verifyExample) {
        try {
          const { sessionChecked } = verifyExample(result);
          if (!sessionChecked) logger.warn("Both components received callbacks. WeChat session validity is unconfirmed.");
        } catch (error) { exitCode = fail(error.message); }
      }
    });

  try {
    program.parse(argv, { from: "user" });
  } catch (error) {
    if (error && error.code === "commander.helpDisplayed") return 0;
    exitCode = error && typeof error.exitCode === "number" ? Math.min(2, error.exitCode) : 2;
  }
  return exitCode;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.exitCode = fail(error.message);
  }
}
