import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

const appid = process.env.WX_APP_ID;
if (!/^wx[0-9a-f]{16}$/i.test(appid || "")) throw Error("Set WX_APP_ID");
const dir = resolve("build/qa050-session-s1/session-game");
const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const probe = read("probe.cjs");
const game = read("game.js");
const config = JSON.stringify({ deviceOrientation: "portrait", iOSHighPerformance: true });
const id = "S1-" + createHash("sha256").update(probe + game + config).digest("hex").slice(0, 8).toUpperCase();
mkdirSync(dir, { recursive: true });
const write = (name, data) => writeFileSync(resolve(dir, name), data);
write("probe.js", probe);
write("game.js", game.replace("__BUILD__", id));
write("game.json", config);
write("project.config.json", JSON.stringify({
  appid, projectname: "WeChat Session " + id, compileType: "game", libVersion: "latest",
  setting: { es6: true, minified: true, enhance: true }
}, null, 2));
console.log(id);
