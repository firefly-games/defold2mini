/**
 * WebAssembly feature scanner and export policy evaluator.
 *
 * Uses `wasmparser` to stream-decode every section and function body directly
 * (release engines strip `target_features`), then `evaluateWasm` refuses
 * features known not to load reliably on mini-game hosts.
 */

import {
  BinaryReader,
  BinaryReaderState,
  ExternalKind,
  OperatorCode,
  SectionCode,
  bytesToString,
} from "wasmparser";

const SECTION_NAMES = {
  [SectionCode.Custom]: "custom",
  [SectionCode.Type]: "type",
  [SectionCode.Import]: "import",
  [SectionCode.Function]: "function",
  [SectionCode.Table]: "table",
  [SectionCode.Memory]: "memory",
  [SectionCode.Global]: "global",
  [SectionCode.Export]: "export",
  [SectionCode.Start]: "start",
  [SectionCode.Element]: "element",
  [SectionCode.Code]: "code",
  [SectionCode.Data]: "data",
  [SectionCode.DataCount]: "datacount",
  [SectionCode.Tag]: "tag",
};

/** Features that make a module unloadable on at least one supported host. */
export const BLOCKING_FEATURES = Object.freeze([
  "simd",
  "threads",
  "exceptionHandling",
  "memory64",
  "tailCall",
  "gc",
  "multiMemory",
]);

export const FEATURE_LABELS = Object.freeze({
  simd: "fixed-width SIMD (v128)",
  threads: "threads / atomics / shared memory",
  exceptionHandling: "WebAssembly exception handling",
  memory64: "64-bit memory",
  tailCall: "tail calls",
  gc: "garbage collection types",
  multiMemory: "multiple memories",
  bulkMemory: "bulk memory operations",
  signExtension: "sign-extension operators",
  nontrappingFptoint: "non-trapping float-to-int conversions",
  referenceTypes: "reference types",
  multiValue: "multi-value",
  mutableGlobals: "imported or exported mutable globals",
  bigIntIntegration: "i64 in imported or exported function signatures",
});

const TYPE_I32 = -1;
const TYPE_I64 = -2;
const TYPE_V128 = -5;
const TYPE_FUNCREF = -16;
const TYPE_EXTERNREF = -17;
const TYPE_EXNREF = -23;
const TYPE_NULLEXNREF = -12;
const TYPE_FUNC_FORM = -32;
const TYPE_EMPTY_BLOCK = -64;

const GC_TYPE_CODES = new Set([-8, -9, -13, -14, -15, -18, -19, -20, -21, -22, -28, -29]);

const EXCEPTION_OPCODES = new Set([
  OperatorCode.try,
  OperatorCode.catch,
  OperatorCode.throw,
  OperatorCode.rethrow,
  OperatorCode.throw_ref,
  OperatorCode.delegate,
  OperatorCode.catch_all,
  OperatorCode.try_table,
]);

const TAIL_CALL_OPCODES = new Set([
  OperatorCode.return_call,
  OperatorCode.return_call_indirect,
  OperatorCode.return_call_ref,
]);

const SIGN_EXT_OPCODES = new Set([
  OperatorCode.i32_extend8_s,
  OperatorCode.i32_extend16_s,
  OperatorCode.i64_extend8_s,
  OperatorCode.i64_extend16_s,
  OperatorCode.i64_extend32_s,
]);

const REFERENCE_OPCODES = new Set([
  OperatorCode.select_with_type,
  OperatorCode.table_get,
  OperatorCode.table_set,
  OperatorCode.ref_null,
  OperatorCode.ref_is_null,
  OperatorCode.ref_func,
]);

const GC_OPCODES = new Set([
  OperatorCode.call_ref,
  OperatorCode.return_call_ref,
  OperatorCode.ref_eq,
  OperatorCode.ref_as_non_null,
  OperatorCode.br_on_null,
  OperatorCode.br_on_non_null,
]);

function createEmptyFeatureFlags() {
  const features = {};
  for (const key of Object.keys(FEATURE_LABELS)) features[key] = false;
  return features;
}

function classifyType(type, features) {
  if (!type) return;
  const code = typeof type === "number" ? type : type.code;
  if (code === TYPE_EMPTY_BLOCK) return;
  if (code === TYPE_V128) {
    features.simd = true;
  } else if (code === TYPE_FUNCREF || code === TYPE_EXTERNREF) {
    features.referenceTypes = true;
  } else if (code === TYPE_EXNREF || code === TYPE_NULLEXNREF) {
    features.exceptionHandling = true;
  } else if (GC_TYPE_CODES.has(code) || (typeof type === "object" && type.isIndex)) {
    features.gc = true;
  }
}

function parseTargetFeaturesSection(payload) {
  const decoder = new TextDecoder("utf-8");
  let offset = 0;
  const readUleb = () => {
    let value = 0;
    let shift = 0;
    while (offset < payload.length) {
      const byte = payload[offset++];
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return value >>> 0;
      shift += 7;
    }
    throw new Error("unexpected end of target_features section");
  };
  const readName = () => {
    const length = readUleb();
    const slice = payload.subarray(offset, offset + length);
    offset += length;
    return decoder.decode(slice);
  };
  const count = readUleb();
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    const prefix = String.fromCharCode(payload[offset++]);
    entries.push(prefix + readName());
  }
  return entries;
}

function formatParserError(error) {
  const message = (error && error.message) || String(error);
  const match = /^Unknown operator:\s*(\d+)/.exec(message);
  if (match) return `unknown opcode 0x${Number(match[1]).toString(16)}`;
  return message;
}

/**
 * Decodes a WebAssembly module far enough to report every proposal it needs.
 * @param {Uint8Array} bytes Uncompressed module including the WASM header.
 * @param {string|null} [requiredUnaryI32] Optional name of a defined (i32) -> i32 export to check.
 * @returns {object} Detected features and decoding diagnostics.
 * @throws {Error} Missing or invalid module header.
 */
export function scanWasm(bytes, requiredUnaryI32 = null) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("scanWasm expects a Uint8Array");

  if (bytes.length < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    throw new Error("not a WebAssembly binary: missing \\0asm magic");
  }

  const version = bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24);
  if (version !== 1) throw new Error(`unsupported WebAssembly binary version ${version}`);

  const features = createEmptyFeatureFlags();
  const opcodes = { simd: 0, atomics: 0, exceptions: 0, fc: 0 };
  const result = {
    size: bytes.length,
    version,
    sections: [],
    customSections: [],
    memory: null,
    imports: { functions: 0, memories: 0, tables: 0, globals: 0, tags: 0, modules: [] },
    exports: { functions: 0, memories: 0, tables: 0, globals: 0, tags: 0 },
    functions: { defined: 0, decoded: 0, undecodable: 0, firstDecodeError: null },
    features,
    referenceEvidence: { tables: 0, elementOperators: 0, codeOperators: 0 },
    opcodes,
  };

  const functionSignatures = [];
  const importedFunctionTypes = [];
  const definedFunctionTypes = [];
  const importModules = new Set();
  const exportedFunctionIndices = [];
  let tableCount = 0;
  let memoryCount = 0;
  let currentSection = null;
  let currentFuncIndex = 0;
  let inCodeSection = false;
  let inFunctionBody = false;

  const reader = new BinaryReader();
  // BinaryReader compares its absolute cursor to an exclusive end offset.
  reader.setData(bytes.buffer, bytes.byteOffset, bytes.byteOffset + bytes.byteLength, true);

  while (reader.read()) {
    switch (reader.state) {
      case BinaryReaderState.ERROR: {
        const formatted = formatParserError(reader.error);
        if (inCodeSection || inFunctionBody) {
          result.functions.undecodable += 1;
          if (!result.functions.firstDecodeError) {
            result.functions.firstDecodeError = `function ${currentFuncIndex}: ${formatted}`;
          }
        } else {
          throw new Error(formatted);
        }
        break;
      }

      case BinaryReaderState.BEGIN_SECTION: {
        const info = reader.result;
        const entry = {
          id: info.id,
          name: SECTION_NAMES[info.id] || `unknown-${info.id}`,
        };
        currentSection = entry;
        result.sections.push(entry);
        inCodeSection = info.id === SectionCode.Code;
        if (info.id === SectionCode.Custom) {
          const customName = bytesToString(info.name);
          entry.customName = customName;
          result.customSections.push(customName);
          if (customName === "target_features") reader.fetchSectionRawData();
          else reader.skipSection();
        } else if (info.id === SectionCode.DataCount) {
          features.bulkMemory = true;
        } else if (info.id === SectionCode.Tag) {
          features.exceptionHandling = true;
        }
        break;
      }

      case BinaryReaderState.SECTION_RAW_DATA: {
        if (currentSection && currentSection.customName === "target_features") {
          currentSection.targetFeatures = parseTargetFeaturesSection(reader.result);
        }
        break;
      }

      case BinaryReaderState.END_SECTION:
        inCodeSection = false;
        currentSection = null;
        break;

      case BinaryReaderState.BEGIN_REC_GROUP:
        features.gc = true;
        break;

      case BinaryReaderState.TYPE_SECTION_ENTRY: {
        const entry = reader.result;
        if (entry.form !== TYPE_FUNC_FORM) {
          features.gc = true;
          break;
        }

        const params = entry.params || [];
        const returns = entry.returns || [];
        for (const type of params) classifyType(type, features);
        for (const type of returns) classifyType(type, features);
        if (returns.length > 1) features.multiValue = true;
        functionSignatures.push({ params, returns });
        break;
      }

      case BinaryReaderState.IMPORT_SECTION_ENTRY: {
        const entry = reader.result;
        importModules.add(bytesToString(entry.module));
        if (entry.kind === ExternalKind.Function) {
          importedFunctionTypes.push(entry.funcTypeIndex);
          result.imports.functions += 1;
        } else if (entry.kind === ExternalKind.Table) {
          classifyType(entry.type.elementType, features);
          if (entry.type.is64) features.memory64 = true;
          result.imports.tables += 1;
        } else if (entry.kind === ExternalKind.Memory) {
          const mem = entry.type;
          if (mem.shared) features.threads = true;
          if (mem.is64) features.memory64 = true;
          result.imports.memories += 1;
          if (result.imports.memories > 1) features.multiMemory = true;
          result.memory = {
            imported: true,
            shared: Boolean(mem.shared),
            memory64: Boolean(mem.is64),
            initialPages: mem.limits.initial,
            maximumPages: mem.limits.maximum ?? null,
          };
        } else if (entry.kind === ExternalKind.Global) {
          classifyType(entry.type.contentType, features);
          if (entry.type.mutability === 1) features.mutableGlobals = true;
          result.imports.globals += 1;
        } else if (entry.kind === ExternalKind.Tag) {
          features.exceptionHandling = true;
          result.imports.tags += 1;
        }
        break;
      }

      case BinaryReaderState.FUNCTION_SECTION_ENTRY:
        definedFunctionTypes.push(reader.result.typeIndex);
        result.functions.defined += 1;
        break;

      case BinaryReaderState.TABLE_SECTION_ENTRY: {
        result.referenceEvidence.tables += 1;
        tableCount += 1;
        classifyType(reader.result.elementType, features);
        if (reader.result.is64) features.memory64 = true;
        if (tableCount + result.imports.tables > 1) features.referenceTypes = true;
        break;
      }

      case BinaryReaderState.MEMORY_SECTION_ENTRY: {
        const mem = reader.result;
        memoryCount += 1;
        if (memoryCount + result.imports.memories > 1) features.multiMemory = true;
        if (mem.shared) features.threads = true;
        if (mem.is64) features.memory64 = true;
        if (!result.memory) {
          result.memory = {
            imported: false,
            shared: Boolean(mem.shared),
            memory64: Boolean(mem.is64),
            initialPages: mem.limits.initial,
            maximumPages: mem.limits.maximum ?? null,
          };
        }
        break;
      }

      case BinaryReaderState.BEGIN_GLOBAL_SECTION_ENTRY:
        classifyType(reader.result.type.contentType, features);
        break;

      case BinaryReaderState.EXPORT_SECTION_ENTRY: {
        const entry = reader.result;
        if (entry.kind === ExternalKind.Function) {
          result.exports.functions += 1;
          exportedFunctionIndices.push(entry.index);
          if (requiredUnaryI32 && bytesToString(entry.field) === requiredUnaryI32) {
            const local = entry.index - importedFunctionTypes.length;
            const signature = functionSignatures[definedFunctionTypes[local]];
            result.hasUnaryI32Export = signature?.params.length === 1 && signature.params[0].code === TYPE_I32
              && signature.returns.length === 1 && signature.returns[0].code === TYPE_I32;
          }
        } else if (entry.kind === ExternalKind.Table) {
          result.exports.tables += 1;
        } else if (entry.kind === ExternalKind.Memory) {
          result.exports.memories += 1;
        } else if (entry.kind === ExternalKind.Global) {
          result.exports.globals += 1;
        } else if (entry.kind === ExternalKind.Tag) {
          result.exports.tags += 1;
          features.exceptionHandling = true;
        }
        break;
      }

      case BinaryReaderState.BEGIN_FUNCTION_BODY:
        inFunctionBody = true;
        for (const local of reader.result.locals || []) classifyType(local.type, features);
        break;

      case BinaryReaderState.END_FUNCTION_BODY:
        inFunctionBody = false;
        result.functions.decoded += 1;
        currentFuncIndex += 1;
        break;

      case BinaryReaderState.CODE_OPERATOR:
      case BinaryReaderState.INIT_EXPRESSION_OPERATOR:
      case BinaryReaderState.OFFSET_EXPRESSION_OPERATOR:
        // wasmparser also expands element function indices into synthetic ref.func operators.
        if (REFERENCE_OPCODES.has(reader.result.code)) {
          if (inFunctionBody) result.referenceEvidence.codeOperators += 1;
          else if (currentSection && currentSection.id === SectionCode.Element) result.referenceEvidence.elementOperators += 1;
        }
        classifyOperator(reader.result, features, opcodes, functionSignatures);
        break;

      default:
        break;
    }
    if (reader.state === BinaryReaderState.ERROR) break;
  }

  const boundaryTypes = [
    ...importedFunctionTypes,
    ...exportedFunctionIndices
      .map((index) => index - importedFunctionTypes.length)
      .filter((index) => index >= 0 && index < definedFunctionTypes.length)
      .map((index) => definedFunctionTypes[index]),
  ];
  
  for (const typeIndex of boundaryTypes) {
    const signature = functionSignatures[typeIndex];
    if (
      signature
      && (signature.params.some((type) => type.code === TYPE_I64)
        || signature.returns.some((type) => type.code === TYPE_I64))
    ) {
      features.bigIntIntegration = true;
      break;
    }
  }

  result.imports.modules = [...importModules].sort();
  result.blocking = BLOCKING_FEATURES.filter((name) => features[name]);
  result.complete = result.functions.undecodable === 0;
  return result;
}

function classifyOperator(operator, features, opcodes, functionSignatures) {
  const code = operator.code;

  if (code >= 0xfd000 && code < 0xfe000) {
    features.simd = true;
    opcodes.simd += 1;
    return;
  }

  if (code >= 0xfe00 && code < 0xff00) {
    features.threads = true;
    opcodes.atomics += 1;
    return;
  }

  if (code >= 0xfb00 && code < 0xfc00) {
    features.gc = true;
    return;
  }

  if (code >= 0xfc00 && code < 0xfd00) {
    opcodes.fc += 1;
    const subop = code & 0xff;
    if (subop <= 7) features.nontrappingFptoint = true;
    else if (subop <= 11) features.bulkMemory = true;
    else if (subop <= 17) features.referenceTypes = true;
    return;
  }

  if (EXCEPTION_OPCODES.has(code)) {
    features.exceptionHandling = true;
    opcodes.exceptions += 1;
  }

  if (TAIL_CALL_OPCODES.has(code)) features.tailCall = true;
  if (SIGN_EXT_OPCODES.has(code)) features.signExtension = true;
  if (REFERENCE_OPCODES.has(code)) features.referenceTypes = true;
  if (GC_OPCODES.has(code)) features.gc = true;

  if (operator.blockType) {
    if (operator.blockType.isIndex) {
      const signature = functionSignatures[operator.blockType.index];
      if (signature && (signature.params.length > 0 || signature.returns.length > 1)) {
        features.multiValue = true;
      }
    } else {
      classifyType(operator.blockType, features);
    }
  }

  if (operator.selectType) classifyType(operator.selectType, features);
  if ((operator.memoryAddress && operator.memoryAddress.memoryIndex > 0) || operator.memoryIndex > 0) {
    features.multiMemory = true;
  }
}

/**
 * @param {object} scan Feature report for one engine.
 * @returns {object} Blocking errors and non-blocking warnings under the current runtime policy.
 */
export function evaluateWasm(scan) {
  const errors = [];
  const warnings = [];
  for (const feature of scan.blocking) {
    const label = FEATURE_LABELS[feature] || feature;
    errors.push(`the engine uses ${label}, which mini-game hosts do not load reliably`);
  }

  if (!scan.complete) {
    errors.push(
      `${scan.functions.undecodable} of ${scan.functions.defined} function bodies could not be decoded `
      + `(${scan.functions.firstDecodeError}); the feature scan is incomplete`,
    );
  }

  if (!scan.memory) warnings.push("the engine declares no linear memory");
  return { ok: errors.length === 0, errors, warnings };
}
