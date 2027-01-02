/**
 * Reads SDK functions and handle methods from their Lua doc comments.
 * The README, the generated reference, and the website all read this, so the
 * Lua source stays the single place where a function is described.
 */

import { basename, dirname, join } from "node:path";

import { readText } from "../../src/core/fs.mjs";
import { REPO_ROOT } from "../../src/core/meta.mjs";

const SECTION_RULE = /^-- -{20,}$/;

/**
 * @returns {{ groups: { title: string, functions: object[] }[], methods: object[], count: number }}
 */
export function readLuaApi(path = join(REPO_ROOT, "minigame", "sdk.lua")) {
  const lines = readText(path).split("\n");
  const entryLines = lines.length;
  if (basename(path) === "sdk.lua") {
    lines.push(...readText(join(dirname(path), "internal", "objects.lua")).split("\n"));
    lines.push(...readText(join(dirname(path), "internal", "wechat_game.lua")).split("\n"));
  }
  const groups = [{ title: "Setup", functions: [] }];
  const methods = [];
  let comment = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (SECTION_RULE.test(line) && lines[index + 1] && lines[index + 1].startsWith("-- ") && SECTION_RULE.test(lines[index + 2] || "")) {
      groups.push({ title: lines[index + 1].slice(3).trim(), functions: [] });
      index += 2;
      comment = [];
      continue;
    }
    if (line.startsWith("---")) {
      comment = [line.replace(/^---\s?/, "")];
      continue;
    }
    if (line.startsWith("--") && comment.length > 0) {
      comment.push(line.replace(/^--\s?/, ""));
      continue;
    }
    const publicFunction = index < entryLines;
    const declaration = publicFunction
      ? /^function (M)\.([a-z_]+)\((.*)\)$/.exec(line)
      : /^function ([A-Z][a-zA-Z]*):([a-z_]+)\((.*)\)$/.exec(line);
    if (declaration) {
      const [, type, name, parameters] = declaration;
      if (name.startsWith("_")) continue;
      const description = [];
      const tags = [];
      for (const entry of comment) {
        if (entry.startsWith("@")) tags.push(entry);
        else description.push(entry);
      }
      const receiver = type === "Shared" ? "object" : type.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
      const record = {
        name,
        key: publicFunction ? name : `${receiver}.${name}`,
        signature: publicFunction ? `sdk.${name}(${parameters})` : `${receiver}:${name}(${parameters})`,
        description: description.join(" ").trim(),
        tags,
      };
      if (publicFunction) groups[groups.length - 1].functions.push(record);
      else methods.push(record);
    }
    if (line.trim() !== "" || comment.length === 0) comment = line.startsWith("--") ? comment : [];
  }

  const nonEmpty = groups.filter((group) => group.functions.length > 0);
  return {
    groups: nonEmpty,
    methods,
    count: nonEmpty.reduce((sum, group) => sum + group.functions.length, 0),
  };
}
