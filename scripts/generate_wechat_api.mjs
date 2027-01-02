#!/usr/bin/env node
// Scan every official member; generate JSON-shaped calls and inventory every other ownership/shape boundary.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { REPO_ROOT, isMainModule } from "../src/core/meta.mjs";
import { luaName, renderRuntime, renderLua, renderExamples, renderDocumentation } from "./lib/wechat_render.mjs";

const require = createRequire(import.meta.url);
const packageRoot = dirname(require.resolve("minigame-api-typings/package.json"));
const sourcePath = join(packageRoot, "types/wx/lib.wx.api.d.ts");

const engineEvents = new Set(["Show", "Hide", "TouchStart", "TouchMove", "TouchEnd", "TouchCancel", "WindowResize",
  "AudioInterruptionBegin", "AudioInterruptionEnd", "KeyboardInput", "KeyboardConfirm", "KeyboardComplete"]
  .flatMap((name) => ["on" + name, "off" + name]));
function boundary(name) {
  if (engineEvents.has(name)) return "Engine-owned event; needs engine fan-out rather than a second native listener";
  if (["showKeyboard", "hideKeyboard", "updateKeyboard"].includes(name)) return "Keyboard UI is owned by the engine input adapter";
  if (["loadSubpackage", "preDownloadSubpackage"].includes(name)) return "Use package.load/package.prefetch ownership";
  if (/Storage/.test(name) && !/CloudStorage/.test(name)) return "Local storage must retain isolated keys and save protection";
  if (/File|FileSystem/.test(name)) return "File access requires a declared-path owner";
  if (/^(?:requestMidas|requestGamePayment|pay$)/.test(name)) return "Payments require order verification and deduplication";
  if (/Socket|BufferURL/.test(name) || name === "loadFont") return "Task/binary/asset access requires an engine or resource owner";
  if (/^(?:on|off)ShareTimeline$/.test(name)) return "Synchronous timeline provider uses cached share.timeline state";
  if (/^(?:on|off)ShareAppMessage$/.test(name)) return "Synchronous share provider uses cached share.configure state";
  if (name === "shareAppMessage") return "Use share.direct/share.configure for cached sharing policy";
  if (/^create/.test(name)) return "Native object factory requires a resource owner";
  return "";
}

// Selection and manual examples are policy. Argument/result schemas and operation kinds come from Tencent's declarations.
export const selection = [
  { name: "getAppBaseInfo", group: "System" },
  { name: "getDeviceInfo", group: "System" },
  { name: "getWindowInfo", group: "System" },
  { name: "getSystemSetting", group: "System" },
  { name: "getAppAuthorizeSetting", group: "Permissions", manual: true },
  { name: "getNetworkType", group: "Network" },
  { name: "onNetworkStatusChange", group: "Network", manual: true },
  { name: "onMemoryWarning", group: "Memory", manual: true },
  { name: "getBatteryInfo", group: "Battery" },
  { name: "getBatteryInfoSync", group: "Battery" },
  { name: "getSetting", group: "Permissions", manual: true },
  { name: "openSetting", group: "Permissions", manual: true },
  { name: "authorize", group: "Permissions", manual: true },
  { name: "getUserCloudStorage", group: "Cloud storage", manual: true },
  { name: "setUserCloudStorage", group: "Cloud storage", manual: true, failure: "OUTCOME_UNKNOWN" },
  { name: "removeUserCloudStorage", group: "Cloud storage", manual: true, failure: "OUTCOME_UNKNOWN" },
  { name: "getFriendCloudStorage", group: "Cloud storage", manual: true },
  { name: "login", group: "Account", manual: true },
  { name: "checkSession", group: "Account", manual: true },
];
const callbacks = new Set(["success", "fail", "complete"]);
// Official IAnyObject has no value contract. Omit this field instead of generating an untyped pass-through.
const omittedFields = new Set(["SubscriptionsSetting.itemSettings", "OpenCustomerServiceConversationSuccessCallbackResult.query"]);

/** Parse the official namespace; unknown, function, handle and recursive shapes fail generation instead of widening to any. */
export function collectWechatApi(definitions = sourcePath, selected = null) {
  const program = ts.createProgram([definitions === sourcePath ? join(packageRoot, "index.d.ts") : definitions], {
    strictNullChecks: true, skipLibCheck: true, target: ts.ScriptTarget.ES2020,
  });
  const syntaxErrors = program.getSyntacticDiagnostics();
  if (syntaxErrors.length) {
    throw new Error("Invalid official declarations: " + ts.flattenDiagnosticMessageText(syntaxErrors[0].messageText, " "));
  }
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(definitions);
  const namespace = source.statements.find((node) => ts.isModuleDeclaration(node) && node.name.text === "WechatMinigame");
  if (!namespace) throw new Error("Missing WechatMinigame namespace");
  const exports = checker.getExportsOfModule(checker.getSymbolAtLocation(namespace.name));
  const wxSymbol = exports.find((symbol) => symbol.name === "Wx");
  if (!wxSymbol) throw new Error("Missing Wx interface");
  const wx = checker.getDeclaredTypeOfSymbol(wxSymbol);
  const symbolType = (symbol) => checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration || symbol.declarations[0]);
  const concrete = (type) => {
    type = checker.getNonNullableType(type);
    return checker.getBaseConstraintOfType(type) || type;
  };
  const schema = (type, trail = [], omit = new Set()) => {
    if (trail.length > 8 || trail.includes(type)) throw new Error("Recursive or overly deep type: " + checker.typeToString(type));
    if (type.flags & ts.TypeFlags.Any || type.flags & ts.TypeFlags.Unknown) {
      throw new Error("Unsupported untyped value: " + checker.typeToString(type));
    }
    if (type.isUnion()) {
      const alternatives = type.types.filter((child) => !(child.flags & ts.TypeFlags.Undefined));
      const members = alternatives.map((child) => schema(child, [...trail, type]));
      return members.length === 1 ? members[0] : { union: members };
    }
    if (type.flags & ts.TypeFlags.StringLiteral || type.flags & ts.TypeFlags.NumberLiteral) return { literal: type.value };
    if (type.flags & ts.TypeFlags.BooleanLiteral) return { literal: type.intrinsicName === "true" };
    if (type.flags & ts.TypeFlags.String) return "string";
    if (type.flags & ts.TypeFlags.Number) return "number";
    if (type.flags & ts.TypeFlags.Boolean) return "boolean";
    if (type.flags & ts.TypeFlags.Null) throw new Error("Unsupported null value in ABI 2");
    if (checker.getSignaturesOfType(type, ts.SignatureKind.Call).length) throw new Error("Unsupported function value");
    if (checker.isArrayType(type)) return { array: schema(checker.getTypeArguments(type)[0], [...trail, type]) };
    if (!(type.flags & ts.TypeFlags.Object)) throw new Error("Unsupported type: " + checker.typeToString(type));
    // Audited upstream declaration correction: MSG_TYPE is a dynamic key, not a literal field.
    if (type.symbol?.name === "RequestSubscribeSystemMessageSuccessCallbackResult") {
      return { fields: {}, record: { union: ["accept", "reject", "ban"].map((literal) => ({ literal })) }, omit: ["errMsg", "errno"] };
    }
    // Promise objects cannot cross ABI 2; the runtime projects only a bounded reason string.
    if (type.symbol?.name === "OnUnhandledRejectionListenerResult") return { fields: { reason: { type: "string" } } };
    const fields = Object.create(null);
    for (const property of type.getProperties()) {
      if (omit.has(property.name) || omittedFields.has((type.symbol ? type.symbol.name : "") + "." + property.name)) continue;
      if (/^(?:filePath|tempFilePath|savedFilePath|tempFiles|tempFilePaths)$/.test(property.name)) {
        throw new Error("File path fields require an asset/file owner");
      }
      fields[property.name] = {
        type: schema(symbolType(property), [...trail, type]),
        ...(property.flags & ts.SymbolFlags.Optional ? { optional: true } : {}),
      };
    }
    const index = checker.getIndexTypeOfType(type, ts.IndexKind.String);
    return { fields, ...(index ? { record: schema(index, [...trail, type]), ...(omit.size ? { omit: [...omit] } : {}) } : {}) };
  };
  const signature = (name) => {
    const symbol = wx.getProperty(name);
    if (!symbol) throw new Error("Official API not found: wx." + name);
    const signatures = checker.getSignaturesOfType(symbolType(symbol), ts.SignatureKind.Call);
    if (signatures.length !== 1) throw new Error("Review overloaded API: wx." + name);
    return signatures[0];
  };
  const callbackResult = (type) => {
    const calls = checker.getSignaturesOfType(concrete(type), ts.SignatureKind.Call);
    if (calls.length !== 1 || calls[0].parameters.length > 1 || !(calls[0].getReturnType().flags & ts.TypeFlags.Void)) {
      throw new Error("Unsupported callback signature or synchronous provider return");
    }
    return calls[0].parameters.length ? schema(symbolType(calls[0].parameters[0]), [], new Set(["errMsg", "errno"])) : { fields: {} };
  };
  const build = (policy) => {
    const issue = boundary(policy.name);
    if (issue) throw new Error(issue);
    if (policy.service) throw new Error("Native services must use wx.* names");
    const sig = signature(policy.name);
    const entry = { name: policy.name, service: "wx." + policy.name,
      provider: "generated", lua: luaName(policy.name), group: policy.group || "Official API", manual: !!policy.manual,
      ...(policy.failure ? { failure: policy.failure } : {}) };
    const returnType = sig.getReturnType();
    const isRead = /^(?:get|is|can|check)/.test(policy.name);
    if (!policy.group && !isRead) entry.failure = "OUTCOME_UNKNOWN";
    if (!sig.parameters.length && (returnType.flags & ts.TypeFlags.Void) && isRead) {
      throw new Error("Read-like API has a void declaration; requires signature review");
    }
    if (!isRead && !(returnType.flags & ts.TypeFlags.Void) &&
        !(sig.declaration.type && ts.isTypeReferenceNode(sig.declaration.type) &&
          sig.declaration.type.typeName.getText().endsWith("PromisifySuccessResult"))) {
      throw new Error("Synchronous mutation with a result requires an explicit ABI adapter");
    }
    if (!sig.parameters.length) return { ...entry, form: "positional", parameters: [],
      op: returnType.flags & ts.TypeFlags.Void ? "command" : "query", args: { fields: {} },
      result: returnType.flags & ts.TypeFlags.Void ? { fields: {} } : schema(returnType) };
    const argument = concrete(symbolType(sig.parameters[0]));
    if (sig.parameters.length === 1 && checker.getSignaturesOfType(argument, ts.SignatureKind.Call).length) {
      const off = policy.name.replace(/^on/, "off");
      if (!policy.name.startsWith("on")) {
        if (!policy.name.startsWith("get")) throw new Error("Unsupported callback ownership");
        return { ...entry, form: "callback", op: "request", args: { fields: {} }, result: callbackResult(argument) };
      }
      const cleanup = signature(off);
      // WeChat types some off callbacks with GeneralCallbackResult. Removal uses the function identity,
      // so only check the remover's call form. The event payload belongs to the on declaration.
      const listener = cleanup.parameters.length === 1 && concrete(symbolType(cleanup.parameters[0]));
      if (!listener || !(cleanup.getReturnType().flags & ts.TypeFlags.Void) ||
          checker.getSignaturesOfType(listener, ts.SignatureKind.Call).length !== 1) {
        throw new Error("Missing matching event cleanup: " + policy.name);
      }
      return { ...entry, op: "subscribe", off, ...(policy.name === "onUnhandledRejection" ? { projection: "rejection" } : {}), args: { fields: {} }, result: callbackResult(argument) };
    }
    const success = argument.getProperty("success");
    if (success && sig.parameters.length === 1) {
      const declaration = sig.declaration.type;
      if (!(returnType.flags & ts.TypeFlags.Void) &&
          !(declaration && ts.isTypeReferenceNode(declaration) && declaration.typeName.getText().endsWith("PromisifySuccessResult"))) {
        throw new Error("Native Task or object return requires a resource owner");
      }
      return { ...entry, form: "options", op: "request", args: schema(argument, [], callbacks), result: callbackResult(symbolType(success)) };
    }
    const fields = {};
    for (const parameter of sig.parameters) {
      const type = concrete(symbolType(parameter));
      // This single analytics parameter is declared IAnyObject. Permit flat metrics only.
      const metrics = policy.name === "reportEvent" && parameter.name === "data" &&
        parameter.valueDeclaration.type?.getText() === "IAnyObject";
      fields[parameter.name] = { type: metrics ? { fields: {}, record: { union: ["string", "number", "boolean"] } } : schema(type),
        ...(parameter.valueDeclaration.questionToken ? { optional: true } : {}) };
    }
    return { ...entry, form: "positional", parameters: sig.parameters.map((parameter) => parameter.name),
      op: returnType.flags & ts.TypeFlags.Void ? "command" : "query", args: { fields },
      result: returnType.flags & ts.TypeFlags.Void ? { fields: {} } : schema(returnType) };
  };
  const inventory = [];
  const entries = [];
  if (selected) {
    for (const policy of selected) entries.push(build(policy));
  } else {
    const policies = new Map(selection.map((policy) => [policy.name, policy]));
    for (const symbol of wx.getProperties()) {
      const name = symbol.name;
      if (policies.has(name)) {
        entries.push(build(policies.get(name)));
        inventory.push({ name, status: "generated", service: entries[entries.length - 1].service });
        continue;
      }
      const issue = boundary(name);
      if (issue || name.startsWith("off")) {
        inventory.push({ name, status: "needs-adapter",
          reason: issue || "Event cleanup; requires a supported on/listener pair" });
        continue;
      }
      try {
        entries.push(build({ name, manual: true }));
        inventory.push({ name, status: "generated", service: entries[entries.length - 1].service });
      } catch (error) {
        inventory.push({ name, status: "needs-adapter", reason: error.message });
      }
    }
    for (const entry of entries.filter((item) => item.off)) {
      const row = inventory.find((item) => item.name === entry.off);
      if (row) Object.assign(row, { status: "stop-alias", service: "stop", reason: "Release the id from " + entry.name });
    }
  }
  if (new Set(entries.map((entry) => entry.lua)).size !== entries.length) {
    throw new Error("Duplicate Lua wrapper name in WeChat selection");
  }
  const generated = entries.filter((entry) => entry.provider === "generated");
  if (new Set(generated.map((entry) => entry.service)).size !== generated.length) {
    throw new Error("Duplicate service in WeChat selection");
  }
  return { entries, inventory, officialApiCount: wx.getProperties().length };
}

export function renderWechatFiles() {
  const { entries, inventory, officialApiCount } = collectWechatApi();
  const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
  const sha256 = createHash("sha256").update(readFileSync(sourcePath)).digest("hex");
  const banner = `Generated by scripts/generate_wechat_api.mjs from minigame-api-typings ${pkg.version}. Do not edit.`;
  const license = readFileSync(sourcePath, "utf8").match(/^\/\*![\s\S]*?\*\//)[0];
  return new Map([
    ["runtime/js/wechat_generated.js", renderRuntime(entries, banner, license)],
    ["minigame/wechat.lua", renderLua(entries, banner, sha256)],
    ["example/api/wechat_cases.lua", renderExamples(entries, banner)],
    ["docs/WECHAT_API.md", renderDocumentation({ entries, inventory, officialApiCount, version: pkg.version, hash: sha256, banner })],
    ["docs/WECHAT_API_COVERAGE.json", JSON.stringify({ version: pkg.version, declarationSha256: sha256,
      officialApiCount, members: inventory }, null, 2) + "\n"],
  ]);
}

if (isMainModule(import.meta.url)) {
  const check = process.argv.includes("--check");
  for (const [file, content] of renderWechatFiles()) {
    const path = join(REPO_ROOT, file);
    if (check) {
      let current;
      try { current = readFileSync(path, "utf8").replace(/\r\n/g, "\n"); } catch (_) { /* reported below */ }
      if (current !== content) throw new Error(file + " is stale; run npm run generate:wechat");
    } else writeFileSync(path, content);
  }
  console.log(check ? "WeChat generated wrappers are current" : "Generated WeChat wrappers and examples");
}
