import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { z } from "zod";

import { ExportError } from "../core/errors.mjs";
import { wechatFeatures } from "../exporter/wechat_features.mjs";
import { normalisePlatform } from "../platforms.mjs";

const fields = {
  diagnostics: z.boolean().optional(),
  appId: z.string().optional(),
  name: z.string().optional(),
  outputDir: z.string().min(1).optional(),
  orientation: z.string().optional(),
  pixelRatio: z.union([z.number(), z.literal("auto")]).optional(),
  maxPixelRatio: z.number().optional(),
  packageConfig: z.string().min(1).optional(),
  allPackages: z.boolean().optional(),
  autoExport: z.boolean().optional(),
};
const profile = z.strictObject(fields);
const profiles = z.strictObject({
  wechat: profile.extend({
    features: wechatFeatures.optional(),
    libVersion: z.string().optional(),
    bootLayout: z.string().optional(),
    messageDelivery: z.enum(["polling", "native"]).optional(),
    requireNotify: z.boolean().optional(),
  }).optional(),
  douyin: profile.optional(),
  tiktok: profile.optional(),
});

/**
 * Read one platform's CLI defaults, resolving profile paths relative to its file.
 * @param {string | undefined} file Shared profile file passed through --config.
 * @param {string} target CLI platform name or alias.
 * @returns {object} Defaults for the selected platform, or an empty object without a file.
 * @throws {ExportError} The configuration is invalid or lacks the selected profile.
 */
export function readExportProfile(file, target) {
  if (!file) return {};
  const platform = normalisePlatform(target);
  const path = resolve(file);
  let json;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ExportError(`cannot read export configuration '${path}': ${error.message}`);
  }
  const parsed = profiles.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(({ path: key, message }) => `${key.join(".") || "config"}: ${message}`);
    throw new ExportError(`invalid export configuration '${path}': ${issues.join("; ")}`);
  }
  const selected = parsed.data[platform];
  if (!selected) throw new ExportError(`export configuration '${path}' has no ${platform} profile`);
  const options = { ...selected };
  // Normalize old profiles before CLI flags override their defaults.
  if (options.requireNotify !== undefined) {
    if (options.messageDelivery !== undefined) throw new ExportError("Choose only messageDelivery in the WeChat profile");
    options.messageDelivery = options.requireNotify ? "native" : "polling";
    delete options.requireNotify;
  }
  if (options.outputDir) options.outputDir = resolve(dirname(path), options.outputDir);
  if (options.packageConfig) options.packageConfig = resolve(dirname(path), options.packageConfig);
  return options;
}
