// Build a test-only WeChat project with the production exporter and optional extension.
// JAVA, BOB_JAR and WX_APP_ID are supplied by the caller. Bob builds the extension via Extender.
import { cpSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { exportBundle } from "../../src/exporter/exporter.mjs";

const { JAVA = "java", BOB_JAR, WX_APP_ID } = process.env;
const device = process.argv[2] === "--device";
const duration = device ? 60000 : Number(process.argv[2] ?? 360000);
if (!BOB_JAR || !WX_APP_ID || !Number.isSafeInteger(duration) || duration < 0) {
  throw new Error("Set BOB_JAR and WX_APP_ID, then pass an optional duration in milliseconds");
}
const mode = process.argv[3] ?? "native";
if (!["polling", "native"].includes(mode)) throw new Error("Expected polling or native");
const prefix = device ? "build/d3-" + mode : "build/notify-" + mode;
const root = resolve(prefix + "-project");
const bundleDir = resolve(prefix + "-engine");
const outputDir = resolve(prefix + "-wechat");
mkdirSync(root, { recursive: true });
for (const file of readdirSync("test/notify")) {
  if (/\.(project|collection|collectionproxy|go|gui|gui_script|script|lua)$/.test(file)) {
    cpSync(join("test/notify", file), join(root, file));
  }
}
cpSync("example/api/input/game.input_binding", join(root, "game.input_binding"));
if (device) {
  cpSync("test/notify/device", join(root, "device"), { recursive: true });
  cpSync("example/api/apitest.font", join(root, "device/ui.font"));
  const go = join(root, "director.go");
  writeFileSync(go, readFileSync(go, "utf8") + '\ncomponents { id: "screen" component: "/device/screen.gui" }\n');
}
if (mode === "native") {
  mkdirSync(join(root, "notify/src"), { recursive: true });
  cpSync("minigame_notify/ext.manifest.in", join(root, "notify/ext.manifest"));
  // Extender links native extensions as archives. Keep the probes in the registered
  // translation unit so that the linker actually pulls them into the test engine.
  writeFileSync(join(root, "notify/src/notify.cpp"),
    readFileSync("minigame_notify/src/notify.cpp", "utf8") + "\n" + readFileSync("test/notify/memory.cpp", "utf8"));
}
cpSync("minigame", join(root, "minigame"), { recursive: true });
execFileSync(JAVA, ["-Djava.awt.headless=true", "-cp", resolve(BOB_JAR), "com.dynamo.bob.Bob",
  "--root", root, "--platform", "wasm-web", "--architectures", "wasm-web", "--variant", "release",
  "--bundle-output", bundleDir, "resolve", "build", "bundle"], { cwd: root, stdio: "inherit" });
const glue = readFileSync(join(bundleDir, "SessionSmoke/SessionSmoke_wasm.js"), "utf8");
for (const name of ["_NotifyPumpReady", "_SoakCapacity", "_SoakAllocated", "_SoakCalibrate"]) {
  if (glue.includes(name) !== (mode === "native")) throw new Error("Unexpected engine capability for " + mode + ": " + name);
}
exportBundle({ bundleDir, outputDir, platform: "wechat", appId: WX_APP_ID, diagnostics: true, messageDelivery: mode,
  name: device ? "Defold Device Check" : "Defold Notify Soak", force: true, persistence: "off" });

// Only the local test export gets these services. Never ship them in the runtime.
const file = join(outputDir, "js/bootstrap.js");
let code = readFileSync(file, "utf8");
function insert(after, text) {
  if (code.split(after).length !== 2) throw new Error("Unexpected bootstrap structure at " + after);
  code = code.replace(after, () => after + text);
}
insert("let bridge;", "\n  let testModule;");
insert("const prepareModule = (module) => {", "\n      testModule = module;");
const buildId = (mode === "polling" ? "P-" : "N-") + randomUUID().slice(0, 8).toUpperCase();
const panel = device ? `createDeviceCheck(runtime.getSystemInfo(), Date.now, config.messageDelivery, "${buildId}")` : "null";
insert("bridge = createTransport(methods, diagnostics, pump && pump.changed, runtime.lifecycle);",
  "\n        prepare(methods, bridge, runtime.lifecycle, testModule, diagnostics, " + duration + ", " + panel + ", pump);");
if (device) code += "\n" + readFileSync("test/notify/device.js", "utf8").replace("export function", "function");
writeFileSync(file, code + "\n" + readFileSync("test/notify/case.js", "utf8").replace("export function", "function"));
if (device) console.log("D3 build", buildId);
console.log(outputDir);
