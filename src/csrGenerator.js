'use strict';

/**
 * csrGenerator.js — Pure Node.js AXI4-Lite CSR Register Generator
 *
 * Parses Siemens EDA Register Assistant-style CSR CSV files (blocks + registers)
 * using an optional `csv.js` column & access-mode mapping script (auto-creating a
 * default `csv.js` if missing), runs Register Assistant intrinsic DRC checks, and
 * generates synthesizable single-module AXI4-Lite slave RTL in SystemVerilog (.sv),
 * Verilog-2005 (.v), or VHDL (.vhd).
 *
 * Zero `vscode` dependency so it can be unit-tested directly with `node --test`.
 */

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// Canonical Column Keys & Default Mappings (Register Assistant CSV conventions)
// ---------------------------------------------------------------------------

const DEFAULT_COLUMN_MAPPINGS = {
  // Register columns
  'Register Name': 'regName',
  'Register Width': 'regWidth',
  'Register Access': 'regAccess',
  'Register HW Access': 'regHwAccess',
  'Register Reset Value': 'regResetValue',
  'Register Description': 'regDescription',
  'Register Is External': 'regIsExternal',

  // Field columns
  'Field Name': 'fieldName',
  'Field Offset': 'fieldOffset',
  'Field Width': 'fieldWidth',
  'Field Access': 'fieldAccess',
  'Field HW Access': 'fieldHwAccess',
  'Field Reset Value': 'fieldResetValue',
  'Field Description': 'fieldDescription',
  'Field Is Reserved': 'fieldIsReserved',
  'Field Default Readvalue': 'fieldDefaultReadValue',

  // Block / BlockMap columns
  'Block Name': 'blockName',
  'Block Component Name': 'blockComponentName',
  'Block Instance Name': 'blockInstanceName',
  'BlockMap Name': 'blockMapName',
  'BlockMap Instance Name': 'blockMapInstanceName',
  'BlockMap Instance Address': 'blockMapInstanceAddress',
  'Block Description': 'blockDescription'
};

const DEFAULT_ACCESS_MAP = {
  'RW': 'rw',
  'READ-WRITE': 'rw',
  'READ_WRITE': 'rw',
  'RO': 'ro',
  'R': 'ro',
  'READ-ONLY': 'ro',
  'READ_ONLY': 'ro',
  'WO': 'wo',
  'W': 'wo',
  'WRITE-ONLY': 'wo',
  'WRITE_ONLY': 'wo',
  'RW1C': 'rw1c',
  'W1C': 'rw1c',
  'READ-WRITE-1-TO-CLEAR': 'rw1c',
  'RW_WRITE_1_TO_CLEAR': 'rw1c',
  'RW1S': 'rw1s',
  'W1S': 'rw1s',
  'READ-WRITE-1-TO-SET': 'rw1s',
  'RW_WRITE_1_TO_SET': 'rw1s',
  'RW0C': 'rw0c',
  'W0C': 'rw0c',
  'READ-WRITE-0-TO-CLEAR': 'rw0c',
  'RW_WRITE_0_TO_CLEAR': 'rw0c',
  'RC': 'rc',
  'READ-CLEAR': 'rc',
  'READ_CLEAR': 'rc',
  'RS': 'rs',
  'READ-SET': 'rs',
  'READ_SET': 'rs',
  'NONE': 'none',
  'NO-ACCESS': 'none',
  'NO_ACCESS': 'none'
};

const RA_ENUM_TO_CANONICAL = {
  READ_WRITE: 'rw',
  READ_ONLY: 'ro',
  WRITE_ONLY: 'wo',
  RW_WRITE_1_TO_CLEAR: 'rw1c',
  WRITE_1_TO_CLEAR: 'rw1c',
  RW_WRITE_1_TO_SET: 'rw1s',
  WRITE_1_TO_SET: 'rw1s',
  RW_WRITE_0_TO_CLEAR: 'rw0c',
  WRITE_0_TO_CLEAR: 'rw0c',
  READ_CLEAR: 'rc',
  READ_SET: 'rs',
  NO_ACCESS: 'none',
  NONE: 'none'
};

const HDL_RESERVED_KEYWORDS = new Set([
  // Verilog / SystemVerilog
  'module', 'endmodule', 'input', 'output', 'inout', 'wire', 'reg', 'logic',
  'always', 'always_ff', 'always_comb', 'always_latch', 'assign', 'begin', 'end',
  'if', 'else', 'case', 'endcase', 'for', 'while', 'function', 'endfunction',
  'task', 'endtask', 'parameter', 'localparam', 'typedef', 'struct', 'enum',
  'package', 'endpackage', 'interface', 'endinterface', 'generate', 'endgenerate',
  // VHDL
  'entity', 'architecture', 'signal', 'variable', 'constant', 'process', 'port',
  'generic', 'component', 'library', 'use', 'is', 'of', 'in', 'out', 'buffer',
  'downto', 'to', 'then', 'elsif', 'when', 'others', 'select', 'with', 'type'
]);

const DEFAULT_OPTIONS = {
  language: 'systemverilog', // 'systemverilog' | 'verilog' | 'vhdl'
  resetPolarity: 'activeLow', // 'activeLow' | 'activeHigh'
  resetType: 'sync',          // 'sync' | 'async'
  enableWstrb: true,
  fieldNaming: 'ra',          // 'ra' | 'compact'
  unmappedResponse: 'slverr', // 'slverr' | 'okay'
  generateSystemRdl: false,
  generateCocotb: false,
  generateCHeader: false
};

// ---------------------------------------------------------------------------
// Normalization & Numeric Helpers
// ---------------------------------------------------------------------------

function normalizeHeaderKey(header) {
  return String(header || '')
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/\s+/g, '');
}

function parseIntValue(raw, fallback = 0) {
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().replace(/_/g, '');
  if (!s) return fallback;
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s.slice(2), 16);
  if (/^0b[01]+$/i.test(s)) return parseInt(s.slice(2), 2);
  if (/^[0-9]+$/.test(s)) return parseInt(s, 10);
  return NaN;
}

function parseBigIntValue(raw, fallback = 0n) {
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().replace(/_/g, '');
  if (!s) return fallback;
  if (/^0x[0-9a-f]+$/i.test(s)) return BigInt(s);
  if (/^0b[01]+$/i.test(s)) return BigInt(s);
  if (/^[0-9]+$/.test(s)) return BigInt(s);
  return null;
}

function formatHex(val, widthBits) {
  const nibbles = Math.max(1, Math.ceil(widthBits / 4));
  const mask = (1n << BigInt(widthBits)) - 1n;
  const masked = (typeof val === 'bigint' ? val : BigInt(val >>> 0)) & mask;
  return masked.toString(16).toUpperCase().padStart(nibbles, '0');
}

function formatVhdlLiteral(val, widthBits) {
  const mask = (1n << BigInt(widthBits)) - 1n;
  const masked = (typeof val === 'bigint' ? val : BigInt(val >>> 0)) & mask;
  if (widthBits === 1) {
    return `'${masked === 1n ? '1' : '0'}'`;
  }
  if (widthBits % 4 === 0) {
    const nibbles = widthBits / 4;
    return `x"${masked.toString(16).toUpperCase().padStart(nibbles, '0')}"`;
  }
  return `"${masked.toString(2).padStart(widthBits, '0')}"`;
}

function formatVerilogLiteral(val, widthBits) {
  const mask = (1n << BigInt(widthBits)) - 1n;
  const masked = (typeof val === 'bigint' ? val : BigInt(val >>> 0)) & mask;
  if (widthBits === 1) {
    return `1'b${masked === 1n ? '1' : '0'}`;
  }
  return `${widthBits}'h${formatHex(masked, widthBits)}`;
}

function computeAddrWidth(maxAddr, dataWidth = 32) {
  const stride = Math.max(4, Math.ceil(dataWidth / 8));
  const topByte = maxAddr + stride - 1;
  let bits = 4;
  while ((1 << bits) <= topByte && bits < 32) {
    bits++;
  }
  return bits;
}

function sanitizeIdentifier(name) {
  const cleaned = String(name || '').trim().replace(/[^A-Za-z0-9_]/g, '_');
  if (!cleaned) return 'unnamed';
  return /^[0-9]/.test(cleaned) ? `r_${cleaned}` : cleaned;
}

// ---------------------------------------------------------------------------
// Register Assistant `csv.js` Template Generator & Parser
// ---------------------------------------------------------------------------

/**
 * Generate a Register Assistant-compatible `csv.js` column & access-mode mapping script.
 * Can be customized by users and is read directly by RTLStudio's CSR generator.
 */
function generateDefaultCsvJs() {
  return `// Register Assistant-compatible CSV Import Mapping Script (csv.js)
// Auto-generated by RTLStudio for AXI4-Lite CSR Register Generation.
//
// Customize column names in colMapping.put("<Your CSV Header>", CSVImport.COLUMNS.<field>)
// or add custom access-mode aliases in match(access, name, map).
// Column matching is case-insensitive and whitespace-insensitive.

function generate(project, object, params) {
  var colMapping = new HashMap();

  // Register columns
  colMapping.put("Register Name",          CSVImport.COLUMNS.regName);
  colMapping.put("Register Width",         CSVImport.COLUMNS.regWidth);
  colMapping.put("Register Access",        CSVImport.COLUMNS.regAccess);
  colMapping.put("Register HW Access",     CSVImport.COLUMNS.regHwAccess);
  colMapping.put("Register Reset Value",   CSVImport.COLUMNS.regResetValue);
  colMapping.put("Register Description",   CSVImport.COLUMNS.regDescription);
  colMapping.put("Register Is External",   CSVImport.COLUMNS.regIsExternal);

  // Field columns
  colMapping.put("Field Name",             CSVImport.COLUMNS.fieldName);
  colMapping.put("Field Offset",           CSVImport.COLUMNS.fieldOffset);
  colMapping.put("Field Width",            CSVImport.COLUMNS.fieldWidth);
  colMapping.put("Field Access",           CSVImport.COLUMNS.fieldAccess);
  colMapping.put("Field HW Access",        CSVImport.COLUMNS.fieldHwAccess);
  colMapping.put("Field Reset Value",      CSVImport.COLUMNS.fieldResetValue);
  colMapping.put("Field Description",      CSVImport.COLUMNS.fieldDescription);
  colMapping.put("Field Is Reserved",      CSVImport.COLUMNS.fieldIsReserved);
  colMapping.put("Field Default Readvalue", CSVImport.COLUMNS.fieldDefaultReadValue);

  // Block & BlockMap columns
  colMapping.put("Block Name",                CSVImport.COLUMNS.blockName);
  colMapping.put("Block Component Name",      CSVImport.COLUMNS.blockComponentName);
  colMapping.put("Block Instance Name",       CSVImport.COLUMNS.blockInstanceName);
  colMapping.put("BlockMap Name",             CSVImport.COLUMNS.blockMapName);
  colMapping.put("BlockMap Instance Name",    CSVImport.COLUMNS.blockMapInstanceName);
  colMapping.put("BlockMap Instance Address", CSVImport.COLUMNS.blockMapInstanceAddress);
  colMapping.put("Block Description",         CSVImport.COLUMNS.blockDescription);

  function match(access, name, map) {
    switch (String(access || "").trim().toUpperCase()) {
      case "READ-WRITE":
      case "RW":
        return RAAccessType.READ_WRITE;
      case "READ-ONLY":
      case "RO":
      case "R":
        return RAAccessType.READ_ONLY;
      case "WRITE-ONLY":
      case "WO":
      case "W":
        return RAAccessType.WRITE_ONLY;
      case "RW1C":
      case "W1C":
      case "READ-WRITE-1-TO-CLEAR":
        return RAAccessType.RW_WRITE_1_TO_CLEAR;
      case "RW1S":
      case "W1S":
      case "READ-WRITE-1-TO-SET":
        return RAAccessType.RW_WRITE_1_TO_SET;
      case "RW0C":
      case "W0C":
      case "READ-WRITE-0-TO-CLEAR":
        return RAAccessType.RW_WRITE_0_TO_CLEAR;
      case "RC":
      case "READ-CLEAR":
        return RAAccessType.READ_CLEAR;
      case "RS":
      case "READ-SET":
        return RAAccessType.READ_SET;
      case "NONE":
      case "NO-ACCESS":
        return RAAccessType.NO_ACCESS;
      default:
        return RAAccessType.READ_WRITE;
    }
  }

  return 0;
}
`;
}

/**
 * Parse a Register Assistant-style `csv.js` file without executing untrusted code.
 * Extracts `colMapping.put("Header", CSVImport.COLUMNS.key)` and `case "ALIAS": return RAAccessType.ENUM;`.
 */
function parseCsvJsMapping(sourceText) {
  const columnMap = {};
  for (const [header, key] of Object.entries(DEFAULT_COLUMN_MAPPINGS)) {
    columnMap[normalizeHeaderKey(header)] = key;
  }
  const accessMap = { ...DEFAULT_ACCESS_MAP };

  if (!sourceText || typeof sourceText !== 'string') {
    return { columnMap, accessMap };
  }

  // Strip // and /* */ comments
  const stripped = sourceText
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');

  // Match colMapping.put("Custom Header", CSVImport.COLUMNS.regName)
  const putRe = /\bcolMapping\s*\.\s*put\s*\(\s*["']([^"']+)["']\s*,\s*(?:CSVImport\s*\.\s*COLUMNS\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\)/g;
  let m;
  while ((m = putRe.exec(stripped)) !== null) {
    columnMap[normalizeHeaderKey(m[1])] = m[2];
  }

  // Match switch case groups in match(access, ...)
  const caseBlockRe = /((?:\bcase\s+["'][^"']+["']\s*:\s*)+)return\s+RAAccessType\s*\.\s*([A-Za-z0-9_]+)\s*;/g;
  while ((m = caseBlockRe.exec(stripped)) !== null) {
    const casesStr = m[1];
    const enumName = m[2].toUpperCase();
    const canonical = RA_ENUM_TO_CANONICAL[enumName] || enumName.toLowerCase();
    const singleCaseRe = /\bcase\s+["']([^"']+)["']\s*:/g;
    let cm;
    while ((cm = singleCaseRe.exec(casesStr)) !== null) {
      accessMap[cm[1].trim().toUpperCase()] = canonical;
    }
  }

  return { columnMap, accessMap };
}

/**
 * Ensure `csv.js` exists in `targetDir` (or at `explicitPath`). Creates it if missing.
 */
function ensureCsvJsFile(targetDir, explicitPath = null) {
  const csvJsPath = explicitPath || path.join(targetDir, 'csv.js');
  if (fs.existsSync(csvJsPath)) {
    return { path: csvJsPath, created: false };
  }
  fs.mkdirSync(path.dirname(csvJsPath), { recursive: true });
  fs.writeFileSync(csvJsPath, generateDefaultCsvJs(), 'utf8');
  return { path: csvJsPath, created: true };
}

// ---------------------------------------------------------------------------
// RFC-4180 CSV Parser
// ---------------------------------------------------------------------------

function parseCsvText(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '');

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter(r => r.some(cell => cell !== ''));
}

function mapAccess(raw, accessMap, fallback) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return fallback;
  const key = trimmed.toUpperCase();
  if (Object.prototype.hasOwnProperty.call(accessMap, key)) {
    return accessMap[key];
  }
  return trimmed.toLowerCase();
}

// ---------------------------------------------------------------------------
// CSR Model Builder (Blocks + Registers + Fields)
// ---------------------------------------------------------------------------

function parseCsrCsvFiles(csvPaths, options = {}) {
  const csvJsText = options.csvJsPath && fs.existsSync(options.csvJsPath)
    ? fs.readFileSync(options.csvJsPath, 'utf8')
    : (options.csvJsText || '');
  const { columnMap, accessMap } = parseCsvJsMapping(csvJsText);

  const registersByName = new Map();
  const blocksByName = new Map();
  const parseErrors = [];

  for (const csvFile of csvPaths) {
    if (!fs.existsSync(csvFile)) {
      parseErrors.push(`CSV file not found: ${csvFile}`);
      continue;
    }
    const content = fs.readFileSync(csvFile, 'utf8');
    const rawRows = parseCsvText(content);
    if (rawRows.length < 2) {
      parseErrors.push(`CSV file has no data rows: ${path.basename(csvFile)}`);
      continue;
    }

    const headers = rawRows[0].map(h => columnMap[normalizeHeaderKey(h)] || null);
    const hasRegCols = headers.includes('regName');
    const hasBlockCols = headers.includes('blockName') && headers.includes('blockComponentName');

    if (!hasRegCols && !hasBlockCols) {
      parseErrors.push(`Unrecognized CSV schema in ${path.basename(csvFile)} (missing "Register Name" or "Block Name" columns).`);
      continue;
    }

    const rowToObj = (cells) => {
      const obj = {};
      for (let i = 0; i < headers.length; i++) {
        const key = headers[i];
        if (key && cells[i] !== undefined) {
          obj[key] = cells[i];
        }
      }
      return obj;
    };

    for (let rIdx = 1; rIdx < rawRows.length; rIdx++) {
      const rec = rowToObj(rawRows[rIdx]);

      if (hasRegCols && rec.regName) {
        const regName = rec.regName.trim();
        let reg = registersByName.get(regName);
        if (!reg) {
          const width = parseIntValue(rec.regWidth, 32);
          const resetVal = parseBigIntValue(rec.regResetValue, 0n);
          const swAccess = mapAccess(rec.regAccess, accessMap, 'rw');
          const hwAccess = mapAccess(rec.regHwAccess, accessMap, 'ro');
          reg = {
            name: regName,
            width: Number.isNaN(width) ? 32 : width,
            swAccess,
            hwAccess,
            resetValue: resetVal === null ? 0n : resetVal,
            description: rec.regDescription || '',
            isExternal: /^(true|1|yes)$/i.test(rec.regIsExternal || ''),
            fields: [],
            sourceFile: path.basename(csvFile),
            sourceLine: rIdx + 1
          };
          registersByName.set(regName, reg);
        }

        if (rec.fieldName) {
          const offset = parseIntValue(rec.fieldOffset, 0);
          const width = parseIntValue(rec.fieldWidth, reg.width);
          const fReset = rec.fieldResetValue !== undefined && rec.fieldResetValue !== ''
            ? parseBigIntValue(rec.fieldResetValue, 0n)
            : ((reg.resetValue >> BigInt(Number.isNaN(offset) ? 0 : offset)) & ((1n << BigInt(Number.isNaN(width) ? 1 : width)) - 1n));
          reg.fields.push({
            name: rec.fieldName.trim(),
            offset: Number.isNaN(offset) ? -1 : offset,
            width: Number.isNaN(width) ? 0 : width,
            swAccess: mapAccess(rec.fieldAccess, accessMap, reg.swAccess),
            hwAccess: mapAccess(rec.fieldHwAccess, accessMap, reg.hwAccess),
            resetValue: fReset === null ? 0n : fReset,
            description: rec.fieldDescription || '',
            isReserved: /^(true|1|yes)$/i.test(rec.fieldIsReserved || ''),
            sourceLine: rIdx + 1
          });
        }
      }

      if (hasBlockCols && rec.blockName) {
        const blockName = rec.blockName.trim();
        let block = blocksByName.get(blockName);
        if (!block) {
          block = {
            name: blockName,
            description: rec.blockDescription || '',
            instances: [],
            sourceFile: path.basename(csvFile)
          };
          blocksByName.set(blockName, block);
        }
        const compName = (rec.blockComponentName || '').trim();
        const instName = (rec.blockMapInstanceName || rec.blockInstanceName || compName).trim();
        const mapName = (rec.blockMapName || 'Default').trim();
        const addrRaw = (rec.blockMapInstanceAddress || '').trim();
        const address = parseIntValue(addrRaw, NaN);
        block.instances.push({
          componentName: compName,
          instanceName: instName,
          blockMapName: mapName,
          addressRaw: addrRaw,
          address,
          sourceLine: rIdx + 1
        });
      }
    }
  }

  // Create default full-width field for registers with no explicit fields (RA manual p. 40)
  for (const reg of registersByName.values()) {
    if (reg.fields.length === 0) {
      reg.fields.push({
        name: 'data',
        offset: 0,
        width: reg.width,
        swAccess: reg.swAccess,
        hwAccess: reg.hwAccess,
        resetValue: reg.resetValue,
        description: reg.description,
        isReserved: false,
        sourceLine: reg.sourceLine
      });
    } else {
      reg.fields.sort((a, b) => a.offset - b.offset);
    }
  }

  // Resolve block instances to register definitions
  const blocks = [];
  for (const block of blocksByName.values()) {
    block.instances.sort((a, b) => (a.address || 0) - (b.address || 0));
    for (const inst of block.instances) {
      inst.register = registersByName.get(inst.componentName) || null;
    }
    blocks.push(block);
  }

  return {
    blocks,
    registers: Array.from(registersByName.values()),
    registersByName,
    parseErrors
  };
}

// ---------------------------------------------------------------------------
// Register Assistant Intrinsic DRC Checks (RA Manual pp. 127-128)
// ---------------------------------------------------------------------------

const VALID_SW_ACCESS = new Set(['rw', 'ro', 'wo', 'rw1c', 'rw1s', 'rw0c', 'rc', 'rs', 'none']);
const VALID_HW_ACCESS = new Set(['rw', 'ro', 'wo', 'none']);

function validateCsrModel(model) {
  const errors = [...(model.parseErrors || [])];
  const warnings = [];

  if (!model.blocks || model.blocks.length === 0) {
    errors.push('No CSR block definitions found in the provided CSV files.');
  }

  for (const reg of model.registers || []) {
    if (reg.width <= 0 || reg.width > 64) {
      errors.push(`Register '${reg.name}' has unsupported width '${reg.width}' (expected 1..64).`);
    }
    if (reg.width !== 32) {
      warnings.push(`Register '${reg.name}' width is ${reg.width} bits; AXI4-Lite slave uses 32-bit data bus.`);
    }

    // Field bit-range and overlap checks
    const occupied = new Map();
    for (const f of reg.fields) {
      if (f.offset < 0 || f.width <= 0 || f.offset + f.width > reg.width) {
        errors.push(`Field '${f.name}' in register '${reg.name}' has out-of-range bits [${f.offset + f.width - 1}:${f.offset}] for width ${reg.width}.`);
      }
      if (!VALID_SW_ACCESS.has(f.swAccess)) {
        errors.push(`Field '${f.name}' in register '${reg.name}' has unsupported SW access mode '${f.swAccess}'.`);
      }
      if (!VALID_HW_ACCESS.has(f.hwAccess)) {
        errors.push(`Field '${f.name}' in register '${reg.name}' has unsupported HW access mode '${f.hwAccess}'.`);
      }
      if (f.swAccess === 'ro' && f.hwAccess === 'ro') {
        warnings.push(`Field '${f.name}' in register '${reg.name}' has SW='ro' and HW='ro'; it will return its constant reset value.`);
      }
      for (let bit = f.offset; bit < f.offset + f.width; bit++) {
        if (occupied.has(bit)) {
          errors.push(`Register '${reg.name}' has overlapping fields '${occupied.get(bit)}' and '${f.name}' at bit ${bit}.`);
          break;
        }
        occupied.set(bit, f.name);
      }
    }
  }

  for (const block of model.blocks || []) {
    if (HDL_RESERVED_KEYWORDS.has(block.name.toLowerCase())) {
      errors.push(`Block name '${block.name}' is a reserved Verilog/VHDL keyword.`);
    }
    const seenAddrs = new Map();
    const seenInstNames = new Set();
    for (const inst of block.instances) {
      if (!inst.register) {
        errors.push(`Block '${block.name}' references undefined register component '${inst.componentName}' (instance '${inst.instanceName}').`);
      }
      if (Number.isNaN(inst.address) || inst.address < 0) {
        errors.push(`Block '${block.name}' instance '${inst.instanceName}' has invalid address '${inst.addressRaw}'.`);
        continue;
      }
      if (inst.address % 4 !== 0) {
        warnings.push(`Block '${block.name}' instance '${inst.instanceName}' address 0x${inst.address.toString(16)} is not 4-byte aligned.`);
      }
      if (seenAddrs.has(inst.address)) {
        errors.push(`Block '${block.name}' has duplicate address 0x${inst.address.toString(16)} for '${seenAddrs.get(inst.address)}' and '${inst.instanceName}'.`);
      } else {
        seenAddrs.set(inst.address, inst.instanceName);
      }
      if (seenInstNames.has(inst.instanceName)) {
        errors.push(`Block '${block.name}' has duplicate instance name '${inst.instanceName}'.`);
      } else {
        seenInstNames.add(inst.instanceName);
      }
    }
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------------------
// Field Plan Builder (Shared across SV, Verilog, and VHDL Emitters)
// ---------------------------------------------------------------------------

function swCanWrite(sw) {
  return sw === 'rw' || sw === 'wo' || sw === 'rw1c' || sw === 'rw1s' || sw === 'rw0c';
}

function swCanRead(sw) {
  return sw !== 'wo' && sw !== 'none';
}

function buildBlockPlan(block, rawOptions = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...rawOptions };
  const dataWidth = 32;
  const maxAddr = block.instances.reduce((mx, i) => Math.max(mx, i.address || 0), 0);
  const addrWidth = computeAddrWidth(maxAddr, dataWidth);
  const resetName = opts.resetPolarity === 'activeHigh' ? 'areset' : 'aresetn';
  const resetActiveExprSv = opts.resetPolarity === 'activeHigh' ? 'areset' : '!aresetn';
  const resetActiveExprVhdl = opts.resetPolarity === 'activeHigh' ? "areset = '1'" : "aresetn = '0'";

  // Detect duplicate bare field names across the block for compact naming disambiguation
  const bareFieldCounts = new Map();
  for (const inst of block.instances) {
    if (!inst.register) continue;
    for (const f of inst.register.fields) {
      const bare = sanitizeIdentifier(f.name);
      bareFieldCounts.set(bare, (bareFieldCounts.get(bare) || 0) + 1);
    }
  }

  const instPlans = [];
  const allFields = [];

  for (const inst of block.instances) {
    const reg = inst.register;
    if (!reg) continue;
    const instId = sanitizeIdentifier(inst.instanceName);
    const addrConstName = `ADDR_${instId.toUpperCase()}`;
    const regHasSwWrite = reg.fields.some(f => swCanWrite(f.swAccess));
    const regHasSwRead = reg.fields.some(f => swCanRead(f.swAccess));

    const fieldPlans = [];
    for (const f of reg.fields) {
      const bare = sanitizeIdentifier(f.name);
      const baseName = opts.fieldNaming === 'compact'
        ? (bareFieldCounts.get(bare) > 1 ? `${bare}_${instId}` : bare)
        : `${bare}_${instId}`;
      const inSuffix = opts.fieldNaming === 'compact' ? '_in' : '_ip';

      const swWr = swCanWrite(f.swAccess);
      const swRd = swCanRead(f.swAccess);
      const hwCanRead = f.hwAccess === 'ro' || f.hwAccess === 'rw';
      const hwCanWrite = f.hwAccess === 'wo' || f.hwAccess === 'rw';

      // A register storage flip-flop is needed whenever SW can write OR SW can read-clear/set
      // Pure status fields (sw=ro, hw=wo) are wire-through inputs directly into the read mux.
      const hasFlop = swWr || f.swAccess === 'rc' || f.swAccess === 'rs';
      const isConstRo = !hasFlop && f.swAccess === 'ro' && !hwCanWrite;

      const hasOutPort = hasFlop && hwCanRead;
      const hasInPort = hwCanWrite;
      const hasHwWePort = hasFlop && f.hwAccess === 'rw';

      const fp = {
        ...f,
        instName: inst.instanceName,
        instId,
        regName: reg.name,
        baseName,
        regSigName: hasOutPort ? baseName : `${baseName}_q`,
        inPortName: `${baseName}${inSuffix}`,
        hwWePortName: `${baseName}_we`,
        hasFlop,
        isConstRo,
        hasOutPort,
        hasInPort,
        hasHwWePort,
        swWr,
        swRd
      };
      fieldPlans.push(fp);
      allFields.push(fp);
    }

    instPlans.push({
      ...inst,
      instId,
      addrConstName,
      regHasSwWrite,
      regHasSwRead,
      fields: fieldPlans
    });
  }

  return {
    blockName: sanitizeIdentifier(block.name),
    dataWidth,
    addrWidth,
    maxAddr,
    opts,
    resetName,
    resetActiveExprSv,
    resetActiveExprVhdl,
    instPlans,
    allFields
  };
}

// ---------------------------------------------------------------------------
// SystemVerilog Emitter (.sv)
// ---------------------------------------------------------------------------

function emitSystemVerilog(block, rawOptions = {}) {
  const plan = buildBlockPlan(block, rawOptions);
  const { blockName, dataWidth, addrWidth, opts, resetName, resetActiveExprSv, instPlans, allFields } = plan;
  const asyncEdge = opts.resetType === 'async'
    ? (opts.resetPolarity === 'activeHigh' ? ' or posedge areset' : ' or negedge aresetn')
    : '';
  const slverrVal = opts.unmappedResponse === 'okay' ? "2'b00" : "2'b10";

  const lines = [];
  lines.push('// =============================================================================');
  lines.push(`// AXI4-Lite CSR Register Block: ${blockName}`);
  lines.push(`// Generated by RTLStudio (SystemVerilog, ${instPlans.length} registers, ADDR_WIDTH=${addrWidth})`);
  lines.push(`// Reset: ${opts.resetPolarity} (${opts.resetType}) | WSTRB: ${opts.enableWstrb ? 'enabled' : 'disabled'} | Unmapped: ${opts.unmappedResponse.toUpperCase()}`);
  lines.push('// =============================================================================');
  lines.push('');
  lines.push(`module ${blockName} #(`);
  lines.push(`  parameter int ADDR_WIDTH = ${addrWidth},`);
  lines.push(`  parameter int DATA_WIDTH = ${dataWidth}`);
  lines.push(') (');
  lines.push('  // Clock and Reset');
  lines.push('  input  logic                    aclk,');
  lines.push(`  input  logic                    ${resetName},`);
  lines.push('');
  lines.push('  // AXI4-Lite Slave Interface');
  lines.push('  input  logic [ADDR_WIDTH-1:0]   s_axi_awaddr,');
  lines.push('  input  logic [2:0]              s_axi_awprot,');
  lines.push('  input  logic                    s_axi_awvalid,');
  lines.push('  output logic                    s_axi_awready,');
  lines.push('  input  logic [DATA_WIDTH-1:0]   s_axi_wdata,');
  lines.push('  input  logic [DATA_WIDTH/8-1:0] s_axi_wstrb,');
  lines.push('  input  logic                    s_axi_wvalid,');
  lines.push('  output logic                    s_axi_wready,');
  lines.push('  output logic [1:0]              s_axi_bresp,');
  lines.push('  output logic                    s_axi_bvalid,');
  lines.push('  input  logic                    s_axi_bready,');
  lines.push('  input  logic [ADDR_WIDTH-1:0]   s_axi_araddr,');
  lines.push('  input  logic [2:0]              s_axi_arprot,');
  lines.push('  input  logic                    s_axi_arvalid,');
  lines.push('  output logic                    s_axi_arready,');
  lines.push('  output logic [DATA_WIDTH-1:0]   s_axi_rdata,');
  lines.push('  output logic [1:0]              s_axi_rresp,');
  lines.push('  output logic                    s_axi_rvalid,');
  lines.push('  input  logic                    s_axi_rready');

  // Hardware field ports
  const hwPortDecls = [];
  for (const f of allFields) {
    const rng = f.width > 1 ? `[${f.width - 1}:0] ` : '';
    const pad = f.width > 1 ? ' '.repeat(Math.max(0, 12 - rng.length)) : ' '.repeat(12);
    if (f.hasOutPort) {
      hwPortDecls.push(`  output logic ${rng}${pad}${f.baseName}`);
    }
    if (f.hasInPort) {
      hwPortDecls.push(`  input  logic ${rng}${pad}${f.inPortName}`);
    }
    if (f.hasHwWePort) {
      hwPortDecls.push(`  input  logic ${' '.repeat(12)}${f.hwWePortName}`);
    }
  }
  if (hwPortDecls.length > 0) {
    lines[lines.length - 1] += ',';
    lines.push('');
    lines.push('  // Hardware Register Field Ports');
    for (let i = 0; i < hwPortDecls.length; i++) {
      lines.push(hwPortDecls[i] + (i < hwPortDecls.length - 1 ? ',' : ''));
    }
  }

  lines.push(');');
  lines.push('');
  lines.push('  // Register Address Offsets');
  for (const ip of instPlans) {
    lines.push(`  localparam logic [ADDR_WIDTH-1:0] ${ip.addrConstName.padEnd(32)} = ${formatVerilogLiteral(ip.address, addrWidth)}; // ${ip.register.name}`);
  }
  lines.push('');


  // Internal flop declarations for fields without output ports
  const internalFlops = allFields.filter(f => f.hasFlop && !f.hasOutPort);
  if (internalFlops.length > 0) {
    lines.push('  // Internal Register Storage');
    for (const f of internalFlops) {
      const rng = f.width > 1 ? `[${f.width - 1}:0] ` : '';
      lines.push(`  logic ${rng}${f.regSigName};`);
    }
    lines.push('');
  }

  // AXI4-Lite Write Channel State
  lines.push('  // ---------------------------------------------------------------------------');
  lines.push('  // AXI4-Lite Write Channel Handshake');
  lines.push('  // ---------------------------------------------------------------------------');
  lines.push('  logic                    aw_captured;');
  lines.push('  logic [ADDR_WIDTH-1:0]   aw_addr_q;');
  lines.push('  logic                    w_captured;');
  lines.push('  logic [DATA_WIDTH-1:0]   w_data_q;');
  lines.push('  logic [DATA_WIDTH/8-1:0] w_strb_q;');
  lines.push('');
  lines.push('  logic                    wr_fire;');
  lines.push('  logic [ADDR_WIDTH-1:0]   wr_addr;');
  lines.push('  logic [DATA_WIDTH-1:0]   wr_data;');
  lines.push('  logic [DATA_WIDTH/8-1:0] wr_strb;');
  lines.push('  logic                    wr_addr_valid;');
  lines.push('');
  lines.push('  assign s_axi_awready = !aw_captured && !s_axi_bvalid;');
  lines.push('  assign s_axi_wready  = !w_captured  && !s_axi_bvalid;');
  lines.push('  assign wr_fire       = !s_axi_bvalid && (aw_captured || s_axi_awvalid) && (w_captured || s_axi_wvalid);');
  lines.push('  assign wr_addr       = aw_captured ? aw_addr_q : s_axi_awaddr;');
  lines.push('  assign wr_data       = w_captured  ? w_data_q  : s_axi_wdata;');
  lines.push('  assign wr_strb       = w_captured  ? w_strb_q  : s_axi_wstrb;');
  lines.push('  logic _unused_ok;');
  lines.push(opts.enableWstrb
    ? '  assign _unused_ok    = &{1\'b0, s_axi_awprot, s_axi_arprot, s_axi_araddr[1:0], wr_addr[1:0]};'
    : '  assign _unused_ok    = &{1\'b0, s_axi_awprot, s_axi_arprot, s_axi_araddr[1:0], wr_addr[1:0], wr_strb};');
  lines.push('');
  lines.push('  always_comb begin');
  lines.push('    wr_addr_valid = 1\'b0;');
  lines.push('    case ({wr_addr[ADDR_WIDTH-1:2], 2\'b00})');
  for (const ip of instPlans) {
    lines.push(`      ${ip.addrConstName}: wr_addr_valid = 1'b1;`);
  }
  lines.push('      default: wr_addr_valid = 1\'b0;');
  lines.push('    endcase');
  lines.push('  end');
  lines.push('');
  lines.push(`  always_ff @(posedge aclk${asyncEdge}) begin`);
  lines.push(`    if (${resetActiveExprSv}) begin`);
  lines.push('      aw_captured  <= 1\'b0;');
  lines.push('      aw_addr_q    <= \'0;');
  lines.push('      w_captured   <= 1\'b0;');
  lines.push('      w_data_q     <= \'0;');
  lines.push('      w_strb_q     <= \'0;');
  lines.push('      s_axi_bvalid <= 1\'b0;');
  lines.push('      s_axi_bresp  <= 2\'b00;');
  lines.push('    end else begin');
  lines.push('      if (wr_fire) begin');
  lines.push('        aw_captured  <= 1\'b0;');
  lines.push('        w_captured   <= 1\'b0;');
  lines.push('        s_axi_bvalid <= 1\'b1;');
  lines.push(`        s_axi_bresp  <= wr_addr_valid ? 2'b00 : ${slverrVal};`);
  lines.push('      end else begin');
  lines.push('        if (s_axi_awvalid && s_axi_awready) begin');
  lines.push('          aw_captured <= 1\'b1;');
  lines.push('          aw_addr_q   <= s_axi_awaddr;');
  lines.push('        end');
  lines.push('        if (s_axi_wvalid && s_axi_wready) begin');
  lines.push('          w_captured <= 1\'b1;');
  lines.push('          w_data_q   <= s_axi_wdata;');
  lines.push('          w_strb_q   <= s_axi_wstrb;');
  lines.push('        end');
  lines.push('        if (s_axi_bvalid && s_axi_bready) begin');
  lines.push('          s_axi_bvalid <= 1\'b0;');
  lines.push('        end');
  lines.push('      end');
  lines.push('    end');
  lines.push('  end');
  lines.push('');

  // AXI4-Lite Read Channel Handshake
  lines.push('  // ---------------------------------------------------------------------------');
  lines.push('  // AXI4-Lite Read Channel Handshake');
  lines.push('  // ---------------------------------------------------------------------------');
  lines.push('  logic                  rd_fire;');
  lines.push('  logic [DATA_WIDTH-1:0] rd_mux_data;');
  lines.push('  logic                  rd_addr_valid;');
  lines.push('');
  lines.push('  assign s_axi_arready = !s_axi_rvalid;');
  lines.push('  assign rd_fire       = s_axi_arvalid && s_axi_arready;');
  lines.push('');
  lines.push('  always_comb begin');
  lines.push('    rd_mux_data   = \'0;');
  lines.push('    rd_addr_valid = 1\'b0;');
  lines.push('    case ({s_axi_araddr[ADDR_WIDTH-1:2], 2\'b00})');
  for (const ip of instPlans) {
    lines.push(`      ${ip.addrConstName}: begin`);
    lines.push('        rd_addr_valid = 1\'b1;');
    for (const f of ip.fields) {
      if (!f.swRd) continue;
      const slice = f.width > 1 ? `[${f.offset + f.width - 1}:${f.offset}]` : `[${f.offset}]`;
      const src = f.hasFlop
        ? f.regSigName
        : (f.isConstRo ? formatVerilogLiteral(f.resetValue, f.width) : f.inPortName);
      lines.push(`        rd_mux_data${slice} = ${src};`);
    }
    lines.push('      end');
  }
  lines.push('      default: begin');
  lines.push('        rd_mux_data   = \'0;');
  lines.push('        rd_addr_valid = 1\'b0;');
  lines.push('      end');
  lines.push('    endcase');
  lines.push('  end');
  lines.push('');
  lines.push(`  always_ff @(posedge aclk${asyncEdge}) begin`);
  lines.push(`    if (${resetActiveExprSv}) begin`);
  lines.push('      s_axi_rvalid <= 1\'b0;');
  lines.push('      s_axi_rdata  <= \'0;');
  lines.push('      s_axi_rresp  <= 2\'b00;');
  lines.push('    end else begin');
  lines.push('      if (rd_fire) begin');
  lines.push('        s_axi_rvalid <= 1\'b1;');
  lines.push('        s_axi_rdata  <= rd_mux_data;');
  lines.push(`        s_axi_rresp  <= rd_addr_valid ? 2'b00 : ${slverrVal};`);
  lines.push('      end else if (s_axi_rvalid && s_axi_rready) begin');
  lines.push('        s_axi_rvalid <= 1\'b0;');
  lines.push('      end');
  lines.push('    end');
  lines.push('  end');
  lines.push('');

  // Register Field Storage Logic
  lines.push('  // ---------------------------------------------------------------------------');
  lines.push('  // Register Field Update Logic');
  lines.push('  // ---------------------------------------------------------------------------');
  const flopFields = allFields.filter(f => f.hasFlop);
  if (flopFields.length > 0) {
    lines.push(`  always_ff @(posedge aclk${asyncEdge}) begin`);
    lines.push(`    if (${resetActiveExprSv}) begin`);
    for (const f of flopFields) {
      lines.push(`      ${f.regSigName} <= ${formatVerilogLiteral(f.resetValue, f.width)};`);
    }
    lines.push('    end else begin');
    for (const ip of instPlans) {
      const regFlops = ip.fields.filter(f => f.hasFlop);
      if (regFlops.length === 0) continue;
      lines.push(`      // ${ip.register.name} (${ip.instanceName} @ 0x${ip.address.toString(16).toUpperCase()})`);
      for (const f of regFlops) {
        const swMatch = `wr_fire && ({wr_addr[ADDR_WIDTH-1:2], 2'b00} == ${ip.addrConstName})`;
        const rdMatch = `rd_fire && ({s_axi_araddr[ADDR_WIDTH-1:2], 2'b00} == ${ip.addrConstName})`;
        emitVerilogStyleFieldUpdate(lines, f, swMatch, rdMatch, opts.enableWstrb, '      ');
      }
    }
    lines.push('    end');
    lines.push('  end');
  }

  lines.push('');
  lines.push('endmodule');
  lines.push('');
  return lines.join('\n');
}

function emitVerilogStyleFieldUpdate(lines, f, swMatch, rdMatch, enableWstrb, indent) {
  const sig = f.regSigName;
  if (f.swAccess === 'rc' || f.swAccess === 'rs') {
    const val = f.swAccess === 'rc' ? formatVerilogLiteral(0n, f.width) : formatVerilogLiteral((1n << BigInt(f.width)) - 1n, f.width);
    lines.push(`${indent}if (${rdMatch}) begin`);
    lines.push(`${indent}  ${sig} <= ${val};`);
    if (f.hasHwWePort) {
      lines.push(`${indent}end else if (${f.hwWePortName}) begin`);
      lines.push(`${indent}  ${sig} <= ${f.inPortName};`);
    }
    lines.push(`${indent}end`);
    return;
  }

  lines.push(`${indent}if (${swMatch}) begin`);
  if (enableWstrb) {
    // Group bits by byte lane so WSTRB is respected cleanly
    const laneGroups = groupBitsByByteLane(f.offset, f.width);
    for (const g of laneGroups) {
      const dstSlice = f.width === 1 ? '' : (g.fHi === g.fLo ? `[${g.fLo}]` : `[${g.fHi}:${g.fLo}]`);
      const srcSlice = g.wHi === g.wLo ? `[${g.wLo}]` : `[${g.wHi}:${g.wLo}]`;
      lines.push(`${indent}  if (wr_strb[${g.lane}]) ${sig}${dstSlice} <= ${buildSwAssignExpr(`${sig}${dstSlice}`, `wr_data${srcSlice}`, f.swAccess)};`);
    }
  } else {
    const srcSlice = f.width === 1 ? `[${f.offset}]` : `[${f.offset + f.width - 1}:${f.offset}]`;
    lines.push(`${indent}  ${sig} <= ${buildSwAssignExpr(sig, `wr_data${srcSlice}`, f.swAccess)};`);
  }
  if (f.hasHwWePort) {
    lines.push(`${indent}end else if (${f.hwWePortName}) begin`);
    lines.push(`${indent}  ${sig} <= ${f.inPortName};`);
  }
  lines.push(`${indent}end`);
}

function buildSwAssignExpr(curExpr, wdataExpr, swAccess) {
  if (swAccess === 'rw1c') return `${curExpr} & ~${wdataExpr}`;
  if (swAccess === 'rw1s') return `${curExpr} | ${wdataExpr}`;
  if (swAccess === 'rw0c') return `${curExpr} & ${wdataExpr}`;
  return wdataExpr;
}

function groupBitsByByteLane(offset, width) {
  const groups = [];
  let bit = 0;
  while (bit < width) {
    const wLo = offset + bit;
    const lane = Math.floor(wLo / 8);
    const laneEnd = (lane + 1) * 8 - 1;
    const wHi = Math.min(offset + width - 1, laneEnd);
    const span = wHi - wLo + 1;
    groups.push({
      lane,
      wLo,
      wHi,
      fLo: bit,
      fHi: bit + span - 1
    });
    bit += span;
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Verilog-2005 Emitter (.v)
// ---------------------------------------------------------------------------

function emitVerilog(block, rawOptions = {}) {
  const plan = buildBlockPlan(block, rawOptions);
  const { blockName, dataWidth, addrWidth, opts, resetName, resetActiveExprSv, instPlans, allFields } = plan;
  const asyncEdge = opts.resetType === 'async'
    ? (opts.resetPolarity === 'activeHigh' ? ' or posedge areset' : ' or negedge aresetn')
    : '';
  const slverrVal = opts.unmappedResponse === 'okay' ? "2'b00" : "2'b10";

  const lines = [];
  lines.push('// =============================================================================');
  lines.push(`// AXI4-Lite CSR Register Block: ${blockName}`);
  lines.push(`// Generated by RTLStudio (Verilog-2005, ${instPlans.length} registers, ADDR_WIDTH=${addrWidth})`);
  lines.push(`// Reset: ${opts.resetPolarity} (${opts.resetType}) | WSTRB: ${opts.enableWstrb ? 'enabled' : 'disabled'} | Unmapped: ${opts.unmappedResponse.toUpperCase()}`);
  lines.push('// =============================================================================');
  lines.push('');
  lines.push(`module ${blockName} #(`);
  lines.push(`  parameter ADDR_WIDTH = ${addrWidth},`);
  lines.push(`  parameter DATA_WIDTH = ${dataWidth}`);
  lines.push(') (');
  lines.push('  // Clock and Reset');
  lines.push('  input  wire                    aclk,');
  lines.push(`  input  wire                    ${resetName},`);
  lines.push('');
  lines.push('  // AXI4-Lite Slave Interface');
  lines.push('  input  wire [ADDR_WIDTH-1:0]   s_axi_awaddr,');
  lines.push('  input  wire [2:0]              s_axi_awprot,');
  lines.push('  input  wire                    s_axi_awvalid,');
  lines.push('  output wire                    s_axi_awready,');
  lines.push('  input  wire [DATA_WIDTH-1:0]   s_axi_wdata,');
  lines.push('  input  wire [DATA_WIDTH/8-1:0] s_axi_wstrb,');
  lines.push('  input  wire                    s_axi_wvalid,');
  lines.push('  output wire                    s_axi_wready,');
  lines.push('  output reg  [1:0]              s_axi_bresp,');
  lines.push('  output reg                     s_axi_bvalid,');
  lines.push('  input  wire                    s_axi_bready,');
  lines.push('  input  wire [ADDR_WIDTH-1:0]   s_axi_araddr,');
  lines.push('  input  wire [2:0]              s_axi_arprot,');
  lines.push('  input  wire                    s_axi_arvalid,');
  lines.push('  output wire                    s_axi_arready,');
  lines.push('  output reg  [DATA_WIDTH-1:0]   s_axi_rdata,');
  lines.push('  output reg  [1:0]              s_axi_rresp,');
  lines.push('  output reg                     s_axi_rvalid,');
  lines.push('  input  wire                    s_axi_rready');

  const hwPortDecls = [];
  for (const f of allFields) {
    const rng = f.width > 1 ? `[${f.width - 1}:0] ` : '';
    const pad = f.width > 1 ? ' '.repeat(Math.max(0, 12 - rng.length)) : ' '.repeat(12);
    if (f.hasOutPort) {
      hwPortDecls.push(`  output reg  ${rng}${pad}${f.baseName}`);
    }
    if (f.hasInPort) {
      hwPortDecls.push(`  input  wire ${rng}${pad}${f.inPortName}`);
    }
    if (f.hasHwWePort) {
      hwPortDecls.push(`  input  wire ${' '.repeat(12)}${f.hwWePortName}`);
    }
  }
  if (hwPortDecls.length > 0) {
    lines[lines.length - 1] += ',';
    lines.push('');
    lines.push('  // Hardware Register Field Ports');
    for (let i = 0; i < hwPortDecls.length; i++) {
      lines.push(hwPortDecls[i] + (i < hwPortDecls.length - 1 ? ',' : ''));
    }
  }

  lines.push(');');
  lines.push('');
  lines.push('  // Register Address Offsets');
  for (const ip of instPlans) {
    lines.push(`  localparam [ADDR_WIDTH-1:0] ${ip.addrConstName.padEnd(32)} = ${formatVerilogLiteral(ip.address, addrWidth)}; // ${ip.register.name}`);
  }
  lines.push('');

  const internalFlops = allFields.filter(f => f.hasFlop && !f.hasOutPort);
  if (internalFlops.length > 0) {
    lines.push('  // Internal Register Storage');
    for (const f of internalFlops) {
      const rng = f.width > 1 ? `[${f.width - 1}:0] ` : '';
      lines.push(`  reg ${rng}${f.regSigName};`);
    }
    lines.push('');
  }

  lines.push('  // AXI4-Lite Write Channel Handshake');
  lines.push('  reg                    aw_captured;');
  lines.push('  reg  [ADDR_WIDTH-1:0]  aw_addr_q;');
  lines.push('  reg                    w_captured;');
  lines.push('  reg  [DATA_WIDTH-1:0]  w_data_q;');
  lines.push('  reg  [DATA_WIDTH/8-1:0] w_strb_q;');
  lines.push('');
  lines.push('  wire                   wr_fire;');
  lines.push('  wire [ADDR_WIDTH-1:0]  wr_addr;');
  lines.push('  wire [DATA_WIDTH-1:0]  wr_data;');
  lines.push('  wire [DATA_WIDTH/8-1:0] wr_strb;');
  lines.push('  reg                    wr_addr_valid;');
  lines.push('');
  lines.push('  assign s_axi_awready = !aw_captured && !s_axi_bvalid;');
  lines.push('  assign s_axi_wready  = !w_captured  && !s_axi_bvalid;');
  lines.push('  assign wr_fire       = !s_axi_bvalid && (aw_captured || s_axi_awvalid) && (w_captured || s_axi_wvalid);');
  lines.push('  assign wr_addr       = aw_captured ? aw_addr_q : s_axi_awaddr;');
  lines.push('  assign wr_data       = w_captured  ? w_data_q  : s_axi_wdata;');
  lines.push('  assign wr_strb       = w_captured  ? w_strb_q  : s_axi_wstrb;');
  lines.push('  wire _unused_ok;');
  lines.push(opts.enableWstrb
    ? '  assign _unused_ok    = &{1\'b0, s_axi_awprot, s_axi_arprot, s_axi_araddr[1:0], wr_addr[1:0]};'
    : '  assign _unused_ok    = &{1\'b0, s_axi_awprot, s_axi_arprot, s_axi_araddr[1:0], wr_addr[1:0], wr_strb};');
  lines.push('');
  lines.push('  always @(*) begin');
  lines.push('    wr_addr_valid = 1\'b0;');
  lines.push('    case ({wr_addr[ADDR_WIDTH-1:2], 2\'b00})');
  for (const ip of instPlans) {
    lines.push(`      ${ip.addrConstName}: wr_addr_valid = 1'b1;`);
  }
  lines.push('      default: wr_addr_valid = 1\'b0;');
  lines.push('    endcase');
  lines.push('  end');
  lines.push('');
  lines.push(`  always @(posedge aclk${asyncEdge}) begin`);
  lines.push(`    if (${resetActiveExprSv}) begin`);
  lines.push('      aw_captured  <= 1\'b0;');
  lines.push('      aw_addr_q    <= {ADDR_WIDTH{1\'b0}};');
  lines.push('      w_captured   <= 1\'b0;');
  lines.push('      w_data_q     <= {DATA_WIDTH{1\'b0}};');
  lines.push('      w_strb_q     <= {(DATA_WIDTH/8){1\'b0}};');
  lines.push('      s_axi_bvalid <= 1\'b0;');
  lines.push('      s_axi_bresp  <= 2\'b00;');
  lines.push('    end else begin');
  lines.push('      if (wr_fire) begin');
  lines.push('        aw_captured  <= 1\'b0;');
  lines.push('        w_captured   <= 1\'b0;');
  lines.push('        s_axi_bvalid <= 1\'b1;');
  lines.push(`        s_axi_bresp  <= wr_addr_valid ? 2'b00 : ${slverrVal};`);
  lines.push('      end else begin');
  lines.push('        if (s_axi_awvalid && s_axi_awready) begin');
  lines.push('          aw_captured <= 1\'b1;');
  lines.push('          aw_addr_q   <= s_axi_awaddr;');
  lines.push('        end');
  lines.push('        if (s_axi_wvalid && s_axi_wready) begin');
  lines.push('          w_captured <= 1\'b1;');
  lines.push('          w_data_q   <= s_axi_wdata;');
  lines.push('          w_strb_q   <= s_axi_wstrb;');
  lines.push('        end');
  lines.push('        if (s_axi_bvalid && s_axi_bready) begin');
  lines.push('          s_axi_bvalid <= 1\'b0;');
  lines.push('        end');
  lines.push('      end');
  lines.push('    end');
  lines.push('  end');
  lines.push('');

  lines.push('  // AXI4-Lite Read Channel Handshake');
  lines.push('  wire                  rd_fire;');
  lines.push('  reg  [DATA_WIDTH-1:0] rd_mux_data;');
  lines.push('  reg                   rd_addr_valid;');
  lines.push('');
  lines.push('  assign s_axi_arready = !s_axi_rvalid;');
  lines.push('  assign rd_fire       = s_axi_arvalid && s_axi_arready;');
  lines.push('');
  lines.push('  always @(*) begin');
  lines.push('    rd_mux_data   = {DATA_WIDTH{1\'b0}};');
  lines.push('    rd_addr_valid = 1\'b0;');
  lines.push('    case ({s_axi_araddr[ADDR_WIDTH-1:2], 2\'b00})');
  for (const ip of instPlans) {
    lines.push(`      ${ip.addrConstName}: begin`);
    lines.push('        rd_addr_valid = 1\'b1;');
    for (const f of ip.fields) {
      if (!f.swRd) continue;
      const slice = f.width > 1 ? `[${f.offset + f.width - 1}:${f.offset}]` : `[${f.offset}]`;
      const src = f.hasFlop
        ? f.regSigName
        : (f.isConstRo ? formatVerilogLiteral(f.resetValue, f.width) : f.inPortName);
      lines.push(`        rd_mux_data${slice} = ${src};`);
    }
    lines.push('      end');
  }
  lines.push('      default: begin');
  lines.push('        rd_mux_data   = {DATA_WIDTH{1\'b0}};');
  lines.push('        rd_addr_valid = 1\'b0;');
  lines.push('      end');
  lines.push('    endcase');
  lines.push('  end');
  lines.push('');
  lines.push(`  always @(posedge aclk${asyncEdge}) begin`);
  lines.push(`    if (${resetActiveExprSv}) begin`);
  lines.push('      s_axi_rvalid <= 1\'b0;');
  lines.push('      s_axi_rdata  <= {DATA_WIDTH{1\'b0}};');
  lines.push('      s_axi_rresp  <= 2\'b00;');
  lines.push('    end else begin');
  lines.push('      if (rd_fire) begin');
  lines.push('        s_axi_rvalid <= 1\'b1;');
  lines.push('        s_axi_rdata  <= rd_mux_data;');
  lines.push(`        s_axi_rresp  <= rd_addr_valid ? 2'b00 : ${slverrVal};`);
  lines.push('      end else if (s_axi_rvalid && s_axi_rready) begin');
  lines.push('        s_axi_rvalid <= 1\'b0;');
  lines.push('      end');
  lines.push('    end');
  lines.push('  end');
  lines.push('');

  const flopFields = allFields.filter(f => f.hasFlop);
  if (flopFields.length > 0) {
    lines.push('  // Register Field Update Logic');
    lines.push(`  always @(posedge aclk${asyncEdge}) begin`);
    lines.push(`    if (${resetActiveExprSv}) begin`);
    for (const f of flopFields) {
      lines.push(`      ${f.regSigName} <= ${formatVerilogLiteral(f.resetValue, f.width)};`);
    }
    lines.push('    end else begin');
    for (const ip of instPlans) {
      const regFlops = ip.fields.filter(f => f.hasFlop);
      if (regFlops.length === 0) continue;
      lines.push(`      // ${ip.register.name} (${ip.instanceName} @ 0x${ip.address.toString(16).toUpperCase()})`);
      for (const f of regFlops) {
        const swMatch = `wr_fire && ({wr_addr[ADDR_WIDTH-1:2], 2'b00} == ${ip.addrConstName})`;
        const rdMatch = `rd_fire && ({s_axi_araddr[ADDR_WIDTH-1:2], 2'b00} == ${ip.addrConstName})`;
        emitVerilogStyleFieldUpdate(lines, f, swMatch, rdMatch, opts.enableWstrb, '      ');
      }
    }
    lines.push('    end');
    lines.push('  end');
  }

  lines.push('');
  lines.push('endmodule');
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// VHDL Emitter (.vhd)
// ---------------------------------------------------------------------------

function emitVhdl(block, rawOptions = {}) {
  const plan = buildBlockPlan(block, rawOptions);
  const { blockName, dataWidth, addrWidth, opts, resetName, resetActiveExprVhdl, instPlans, allFields } = plan;
  const slverrVal = opts.unmappedResponse === 'okay' ? '"00"' : '"10"';
  const procSens = opts.resetType === 'async' ? `(aclk, ${resetName})` : '(aclk)';

  const lines = [];
  lines.push('-- =============================================================================');
  lines.push(`-- AXI4-Lite CSR Register Block: ${blockName}`);
  lines.push(`-- Generated by RTLStudio (VHDL, ${instPlans.length} registers, ADDR_WIDTH=${addrWidth})`);
  lines.push(`-- Reset: ${opts.resetPolarity} (${opts.resetType}) | WSTRB: ${opts.enableWstrb ? 'enabled' : 'disabled'} | Unmapped: ${opts.unmappedResponse.toUpperCase()}`);
  lines.push('-- =============================================================================');
  lines.push('');
  lines.push('library ieee;');
  lines.push('use ieee.std_logic_1164.all;');
  lines.push('use ieee.numeric_std.all;');
  lines.push('');
  lines.push(`entity ${blockName} is`);
  lines.push('  generic (');
  lines.push(`    ADDR_WIDTH : integer := ${addrWidth};`);
  lines.push(`    DATA_WIDTH : integer := ${dataWidth}`);
  lines.push('  );');
  lines.push('  port (');
  lines.push('    -- Clock and Reset');
  lines.push('    aclk          : in  std_logic;');
  lines.push(`    ${resetName.padEnd(13)} : in  std_logic;`);
  lines.push('');
  lines.push('    -- AXI4-Lite Slave Interface');
  lines.push('    s_axi_awaddr  : in  std_logic_vector(ADDR_WIDTH-1 downto 0);');
  lines.push('    s_axi_awprot  : in  std_logic_vector(2 downto 0);');
  lines.push('    s_axi_awvalid : in  std_logic;');
  lines.push('    s_axi_awready : out std_logic;');
  lines.push('    s_axi_wdata   : in  std_logic_vector(DATA_WIDTH-1 downto 0);');
  lines.push('    s_axi_wstrb   : in  std_logic_vector((DATA_WIDTH/8)-1 downto 0);');
  lines.push('    s_axi_wvalid  : in  std_logic;');
  lines.push('    s_axi_wready  : out std_logic;');
  lines.push('    s_axi_bresp   : out std_logic_vector(1 downto 0);');
  lines.push('    s_axi_bvalid  : out std_logic;');
  lines.push('    s_axi_bready  : in  std_logic;');
  lines.push('    s_axi_araddr  : in  std_logic_vector(ADDR_WIDTH-1 downto 0);');
  lines.push('    s_axi_arprot  : in  std_logic_vector(2 downto 0);');
  lines.push('    s_axi_arvalid : in  std_logic;');
  lines.push('    s_axi_arready : out std_logic;');
  lines.push('    s_axi_rdata   : out std_logic_vector(DATA_WIDTH-1 downto 0);');
  lines.push('    s_axi_rresp   : out std_logic_vector(1 downto 0);');
  lines.push('    s_axi_rvalid  : out std_logic;');
  lines.push('    s_axi_rready  : in  std_logic');

  const hwPorts = [];
  for (const f of allFields) {
    const vhdlType = f.width > 1 ? `std_logic_vector(${f.width - 1} downto 0)` : 'std_logic';
    if (f.hasOutPort) {
      hwPorts.push(`    ${f.baseName.padEnd(36)} : out ${vhdlType}`);
    }
    if (f.hasInPort) {
      hwPorts.push(`    ${f.inPortName.padEnd(36)} : in  ${vhdlType}`);
    }
    if (f.hasHwWePort) {
      hwPorts.push(`    ${f.hwWePortName.padEnd(36)} : in  std_logic`);
    }
  }
  if (hwPorts.length > 0) {
    lines[lines.length - 1] += ';';
    lines.push('');
    lines.push('    -- Hardware Register Field Ports');
    for (let i = 0; i < hwPorts.length; i++) {
      lines.push(hwPorts[i] + (i < hwPorts.length - 1 ? ';' : ''));
    }
  }

  lines.push('  );');
  lines.push(`end entity ${blockName};`);
  lines.push('');
  lines.push(`architecture rtl of ${blockName} is`);
  lines.push('  -- Register Address Offsets (locally static width for VHDL case statements)');
  for (const ip of instPlans) {
    lines.push(`  constant ${ip.addrConstName.padEnd(32)} : std_logic_vector(${addrWidth - 1} downto 0) := ${formatVhdlLiteral(ip.address, addrWidth)}; -- ${ip.register.name}`);
  }
  lines.push('');

  // Internal register signals (VHDL uses internal signals for outputs so they can be read back in the read mux)
  const flopFields = allFields.filter(f => f.hasFlop);
  if (flopFields.length > 0) {
    lines.push('  -- Register Field Storage');
    for (const f of flopFields) {
      const vhdlType = f.width > 1 ? `std_logic_vector(${f.width - 1} downto 0)` : 'std_logic';
      lines.push(`  signal ${f.baseName}_q : ${vhdlType} := ${formatVhdlLiteral(f.resetValue, f.width)};`);
    }
    lines.push('');
  }

  lines.push('  -- AXI4-Lite Handshake Signals');
  lines.push("  signal aw_captured    : std_logic := '0';");
  lines.push("  signal aw_addr_q      : std_logic_vector(ADDR_WIDTH-1 downto 0) := (others => '0');");
  lines.push("  signal w_captured     : std_logic := '0';");
  lines.push("  signal w_data_q       : std_logic_vector(DATA_WIDTH-1 downto 0) := (others => '0');");
  lines.push("  signal w_strb_q       : std_logic_vector((DATA_WIDTH/8)-1 downto 0) := (others => '0');");
  lines.push("  signal bvalid_q       : std_logic := '0';");
  lines.push('  signal bresp_q        : std_logic_vector(1 downto 0) := "00";');
  lines.push("  signal rvalid_q       : std_logic := '0';");
  lines.push("  signal rdata_q        : std_logic_vector(DATA_WIDTH-1 downto 0) := (others => '0');");
  lines.push('  signal rresp_q        : std_logic_vector(1 downto 0) := "00";');
  lines.push('');
  lines.push('  signal awready_s      : std_logic;');
  lines.push('  signal wready_s       : std_logic;');
  lines.push('  signal arready_s      : std_logic;');
  lines.push('  signal wr_fire        : std_logic;');
  lines.push('  signal wr_addr        : std_logic_vector(ADDR_WIDTH-1 downto 0);');
  lines.push(`  signal wr_addr_aligned: std_logic_vector(${addrWidth - 1} downto 0);`);
  lines.push('  signal wr_data        : std_logic_vector(DATA_WIDTH-1 downto 0);');
  lines.push('  signal wr_strb        : std_logic_vector((DATA_WIDTH/8)-1 downto 0);');
  lines.push('  signal wr_addr_valid  : std_logic;');
  lines.push('  signal rd_fire        : std_logic;');
  lines.push(`  signal rd_addr_aligned: std_logic_vector(${addrWidth - 1} downto 0);`);
  lines.push('  signal rd_mux_data    : std_logic_vector(DATA_WIDTH-1 downto 0);');
  lines.push('  signal rd_addr_valid  : std_logic;');
  lines.push('');
  lines.push('begin');
  lines.push('');

  // Drive output ports from internal _q signals
  for (const f of flopFields) {
    if (f.hasOutPort) {
      lines.push(`  ${f.baseName} <= ${f.baseName}_q;`);
    }
  }
  if (flopFields.some(f => f.hasOutPort)) lines.push('');

  lines.push("  awready_s       <= '1' when (aw_captured = '0' and bvalid_q = '0') else '0';");
  lines.push("  wready_s        <= '1' when (w_captured  = '0' and bvalid_q = '0') else '0';");
  lines.push("  arready_s       <= '1' when (rvalid_q = '0') else '0';");
  lines.push('  s_axi_awready   <= awready_s;');
  lines.push('  s_axi_wready    <= wready_s;');
  lines.push('  s_axi_bvalid    <= bvalid_q;');
  lines.push('  s_axi_bresp     <= bresp_q;');
  lines.push('  s_axi_arready   <= arready_s;');
  lines.push('  s_axi_rvalid    <= rvalid_q;');
  lines.push('  s_axi_rdata     <= rdata_q;');
  lines.push('  s_axi_rresp     <= rresp_q;');
  lines.push('');
  lines.push("  wr_fire         <= '1' when (bvalid_q = '0' and (aw_captured = '1' or s_axi_awvalid = '1') and (w_captured = '1' or s_axi_wvalid = '1')) else '0';");
  lines.push("  wr_addr         <= aw_addr_q when aw_captured = '1' else s_axi_awaddr;");
  lines.push(`  wr_addr_aligned <= wr_addr(${addrWidth - 1} downto 2) & "00";`);
  lines.push("  wr_data         <= w_data_q  when w_captured  = '1' else s_axi_wdata;");
  lines.push("  wr_strb         <= w_strb_q  when w_captured  = '1' else s_axi_wstrb;");
  lines.push("  rd_fire         <= '1' when (s_axi_arvalid = '1' and arready_s = '1') else '0';");
  lines.push(`  rd_addr_aligned <= s_axi_araddr(${addrWidth - 1} downto 2) & "00";`);
  lines.push('');

  // Write Address Decode
  lines.push('  p_wr_decode : process (wr_addr_aligned)');
  lines.push('  begin');
  lines.push("    wr_addr_valid <= '0';");
  lines.push('    case wr_addr_aligned is');
  for (const ip of instPlans) {
    lines.push(`      when ${ip.addrConstName} => wr_addr_valid <= '1';`);
  }
  lines.push("      when others => wr_addr_valid <= '0';");
  lines.push('    end case;');
  lines.push('  end process p_wr_decode;');
  lines.push('');

  // Write Channel Handshake Process
  lines.push(`  p_axi_write : process ${procSens}`);
  lines.push('  begin');
  if (opts.resetType === 'async') {
    lines.push(`    if ${resetActiveExprVhdl} then`);
  } else {
    lines.push('    if rising_edge(aclk) then');
    lines.push(`      if ${resetActiveExprVhdl} then`);
  }
  const wi = opts.resetType === 'async' ? '      ' : '        ';
  lines.push(`${wi}aw_captured <= '0';`);
  lines.push(`${wi}aw_addr_q   <= (others => '0');`);
  lines.push(`${wi}w_captured  <= '0';`);
  lines.push(`${wi}w_data_q    <= (others => '0');`);
  lines.push(`${wi}w_strb_q    <= (others => '0');`);
  lines.push(`${wi}bvalid_q    <= '0';`);
  lines.push(`${wi}bresp_q     <= "00";`);
  if (opts.resetType === 'async') {
    lines.push('    elsif rising_edge(aclk) then');
  } else {
    lines.push('      else');
  }
  lines.push(`${wi}if wr_fire = '1' then`);
  lines.push(`${wi}  aw_captured <= '0';`);
  lines.push(`${wi}  w_captured  <= '0';`);
  lines.push(`${wi}  bvalid_q    <= '1';`);
  lines.push(`${wi}  if wr_addr_valid = '1' then`);
  lines.push(`${wi}    bresp_q <= "00";`);
  lines.push(`${wi}  else`);
  lines.push(`${wi}    bresp_q <= ${slverrVal};`);
  lines.push(`${wi}  end if;`);
  lines.push(`${wi}else`);
  lines.push(`${wi}  if s_axi_awvalid = '1' and awready_s = '1' then`);
  lines.push(`${wi}    aw_captured <= '1';`);
  lines.push(`${wi}    aw_addr_q   <= s_axi_awaddr;`);
  lines.push(`${wi}  end if;`);
  lines.push(`${wi}  if s_axi_wvalid = '1' and wready_s = '1' then`);
  lines.push(`${wi}    w_captured <= '1';`);
  lines.push(`${wi}    w_data_q   <= s_axi_wdata;`);
  lines.push(`${wi}    w_strb_q   <= s_axi_wstrb;`);
  lines.push(`${wi}  end if;`);
  lines.push(`${wi}  if bvalid_q = '1' and s_axi_bready = '1' then`);
  lines.push(`${wi}    bvalid_q <= '0';`);
  lines.push(`${wi}  end if;`);
  lines.push(`${wi}end if;`);
  if (opts.resetType === 'sync') lines.push('      end if;');
  lines.push('    end if;');
  lines.push('  end process p_axi_write;');
  lines.push('');

  // Read Mux Process
  const rdSensList = ['rd_addr_aligned'];
  for (const f of allFields) {
    if (!f.swRd) continue;
    if (f.hasFlop) rdSensList.push(`${f.baseName}_q`);
    else if (!f.isConstRo) rdSensList.push(f.inPortName);
  }
  lines.push(`  p_rd_mux : process (${rdSensList.join(', ')})`);
  lines.push('  begin');
  lines.push("    rd_mux_data   <= (others => '0');");
  lines.push("    rd_addr_valid <= '0';");
  lines.push('    case rd_addr_aligned is');
  for (const ip of instPlans) {
    lines.push(`      when ${ip.addrConstName} =>`);
    lines.push("        rd_addr_valid <= '1';");
    for (const f of ip.fields) {
      if (!f.swRd) continue;
      const slice = f.width > 1 ? `(${f.offset + f.width - 1} downto ${f.offset})` : `(${f.offset})`;
      const src = f.hasFlop
        ? `${f.baseName}_q`
        : (f.isConstRo ? formatVhdlLiteral(f.resetValue, f.width) : f.inPortName);
      lines.push(`        rd_mux_data${slice} <= ${src};`);
    }
  }
  lines.push('      when others =>');
  lines.push("        rd_mux_data   <= (others => '0');");
  lines.push("        rd_addr_valid <= '0';");
  lines.push('    end case;');
  lines.push('  end process p_rd_mux;');
  lines.push('');

  // Read Channel Handshake Process
  lines.push(`  p_axi_read : process ${procSens}`);
  lines.push('  begin');
  if (opts.resetType === 'async') {
    lines.push(`    if ${resetActiveExprVhdl} then`);
  } else {
    lines.push('    if rising_edge(aclk) then');
    lines.push(`      if ${resetActiveExprVhdl} then`);
  }
  lines.push(`${wi}rvalid_q <= '0';`);
  lines.push(`${wi}rdata_q  <= (others => '0');`);
  lines.push(`${wi}rresp_q  <= "00";`);
  if (opts.resetType === 'async') {
    lines.push('    elsif rising_edge(aclk) then');
  } else {
    lines.push('      else');
  }
  lines.push(`${wi}if rd_fire = '1' then`);
  lines.push(`${wi}  rvalid_q <= '1';`);
  lines.push(`${wi}  rdata_q  <= rd_mux_data;`);
  lines.push(`${wi}  if rd_addr_valid = '1' then`);
  lines.push(`${wi}    rresp_q <= "00";`);
  lines.push(`${wi}  else`);
  lines.push(`${wi}    rresp_q <= ${slverrVal};`);
  lines.push(`${wi}  end if;`);
  lines.push(`${wi}elsif rvalid_q = '1' and s_axi_rready = '1' then`);
  lines.push(`${wi}  rvalid_q <= '0';`);
  lines.push(`${wi}end if;`);
  if (opts.resetType === 'sync') lines.push('      end if;');
  lines.push('    end if;');
  lines.push('  end process p_axi_read;');
  lines.push('');

  // Register Field Storage Process
  if (flopFields.length > 0) {
    lines.push(`  p_regs : process ${procSens}`);
    lines.push('  begin');
    if (opts.resetType === 'async') {
      lines.push(`    if ${resetActiveExprVhdl} then`);
    } else {
      lines.push('    if rising_edge(aclk) then');
      lines.push(`      if ${resetActiveExprVhdl} then`);
    }
    for (const f of flopFields) {
      lines.push(`${wi}${f.baseName}_q <= ${formatVhdlLiteral(f.resetValue, f.width)};`);
    }
    if (opts.resetType === 'async') {
      lines.push('    elsif rising_edge(aclk) then');
    } else {
      lines.push('      else');
    }
    for (const ip of instPlans) {
      const regFlops = ip.fields.filter(f => f.hasFlop);
      if (regFlops.length === 0) continue;
      lines.push(`${wi}-- ${ip.register.name} (${ip.instanceName} @ 0x${ip.address.toString(16).toUpperCase()})`);
      for (const f of regFlops) {
        const sig = `${f.baseName}_q`;
        if (f.swAccess === 'rc' || f.swAccess === 'rs') {
          const val = f.swAccess === 'rc' ? formatVhdlLiteral(0n, f.width) : formatVhdlLiteral((1n << BigInt(f.width)) - 1n, f.width);
          lines.push(`${wi}if rd_fire = '1' and rd_addr_aligned = ${ip.addrConstName} then`);
          lines.push(`${wi}  ${sig} <= ${val};`);
          if (f.hasHwWePort) {
            lines.push(`${wi}elsif ${f.hwWePortName} = '1' then`);
            lines.push(`${wi}  ${sig} <= ${f.inPortName};`);
          }
          lines.push(`${wi}end if;`);
        } else {
          lines.push(`${wi}if wr_fire = '1' and wr_addr_aligned = ${ip.addrConstName} then`);
          if (opts.enableWstrb) {
            const laneGroups = groupBitsByByteLane(f.offset, f.width);
            for (const g of laneGroups) {
              const dstSlice = f.width === 1 ? '' : (g.fHi === g.fLo ? `(${g.fLo})` : `(${g.fHi} downto ${g.fLo})`);
              const srcSlice = g.wHi === g.wLo ? `(${g.wLo})` : `(${g.wHi} downto ${g.wLo})`;
              lines.push(`${wi}  if wr_strb(${g.lane}) = '1' then`);
              lines.push(`${wi}    ${sig}${dstSlice} <= ${buildVhdlSwAssignExpr(`${sig}${dstSlice}`, `wr_data${srcSlice}`, f.swAccess)};`);
              lines.push(`${wi}  end if;`);
            }
          } else {
            const srcSlice = f.width === 1 ? `(${f.offset})` : `(${f.offset + f.width - 1} downto ${f.offset})`;
            lines.push(`${wi}  ${sig} <= ${buildVhdlSwAssignExpr(sig, `wr_data${srcSlice}`, f.swAccess)};`);
          }
          if (f.hasHwWePort) {
            lines.push(`${wi}elsif ${f.hwWePortName} = '1' then`);
            lines.push(`${wi}  ${sig} <= ${f.inPortName};`);
          }
          lines.push(`${wi}end if;`);
        }
      }
    }
    if (opts.resetType === 'sync') lines.push('      end if;');
    lines.push('    end if;');
    lines.push('  end process p_regs;');
  }

  lines.push('');
  lines.push('end architecture rtl;');
  lines.push('');
  return lines.join('\n');
}

function buildVhdlSwAssignExpr(curExpr, wdataExpr, swAccess) {
  if (swAccess === 'rw1c') return `${curExpr} and (not ${wdataExpr})`;
  if (swAccess === 'rw1s') return `${curExpr} or ${wdataExpr}`;
  if (swAccess === 'rw0c') return `${curExpr} and ${wdataExpr}`;
  return wdataExpr;
}

// ---------------------------------------------------------------------------
// SystemRDL 2.0 Emitter (.rdl)
// ---------------------------------------------------------------------------

function escapeRdlString(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function toRdlSwAccess(sw) {
  if (sw === 'ro' || sw === 'rc' || sw === 'rs') return 'r';
  if (sw === 'wo') return 'w';
  if (sw === 'none') return 'na';
  return 'rw';
}

function toRdlHwAccess(hw) {
  if (hw === 'ro') return 'r';
  if (hw === 'wo') return 'w';
  if (hw === 'none') return 'na';
  return 'rw';
}

function emitSystemRdl(block, rawOptions = {}) {
  const plan = buildBlockPlan(block, rawOptions);
  const { blockName, dataWidth, addrWidth, instPlans } = plan;
  const lines = [];

  lines.push('// =============================================================================');
  lines.push(`// SystemRDL 2.0 Address Map: ${blockName}`);
  lines.push(`// Generated by RTLStudio (${instPlans.length} registers, ADDR_WIDTH=${addrWidth}, DATA_WIDTH=${dataWidth})`);
  lines.push('// =============================================================================');
  lines.push('');
  lines.push(`addrmap ${blockName} {`);
  if (block.description) {
    lines.push(`  desc = "${escapeRdlString(block.description)}";`);
  }
  lines.push(`  default regwidth = ${dataWidth};`);
  lines.push(`  default accesswidth = ${dataWidth};`);
  lines.push('');

  for (const ip of instPlans) {
    lines.push(`  // ${ip.register.name} (${ip.instanceName} @ 0x${ip.address.toString(16).toUpperCase()})`);
    lines.push('  reg {');
    if (ip.register.description) {
      lines.push(`    desc = "${escapeRdlString(ip.register.description)}";`);
    }
    for (const f of ip.fields) {
      const fId = sanitizeIdentifier(f.name);
      const hi = f.offset + f.width - 1;
      lines.push('    field {');
      if (f.description) {
        lines.push(`      desc = "${escapeRdlString(f.description)}";`);
      }
      lines.push(`      sw = ${toRdlSwAccess(f.swAccess)};`);
      lines.push(`      hw = ${toRdlHwAccess(f.hwAccess)};`);
      if (f.swAccess === 'rw1c') lines.push('      onwrite = woclr;');
      else if (f.swAccess === 'rw1s') lines.push('      onwrite = woset;');
      else if (f.swAccess === 'rw0c') lines.push('      onwrite = wzc;');
      if (f.swAccess === 'rc') lines.push('      onread = rclr;');
      else if (f.swAccess === 'rs') lines.push('      onread = rset;');
      if (f.hasHwWePort) lines.push('      we;');
      lines.push(`      reset = ${f.width}'h${formatHex(f.resetValue, f.width)};`);
      lines.push(`    } ${fId}[${hi}:${f.offset}];`);
    }
    lines.push(`  } ${ip.instId} @ 0x${ip.address.toString(16).toUpperCase()};`);
    lines.push('');
  }

  lines.push('};');
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Python / cocotb Register Model Emitter (_csr.py)
// ---------------------------------------------------------------------------

function toPascalCase(name) {
  return sanitizeIdentifier(name)
    .split('_')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join('') || 'Csr';
}

function escapePyString(text) {
  return JSON.stringify(String(text || '').replace(/\r?\n/g, ' ').trim());
}

function computeRegResetValue(fields) {
  let acc = 0n;
  for (const f of fields) {
    const mask = (1n << BigInt(f.width)) - 1n;
    acc |= (f.resetValue & mask) << BigInt(f.offset);
  }
  return acc & 0xFFFFFFFFn;
}

function emitCocotbPython(block, rawOptions = {}) {
  const plan = buildBlockPlan(block, rawOptions);
  const { blockName, dataWidth, addrWidth, instPlans } = plan;
  const className = `${toPascalCase(blockName)}Csr`;
  const lines = [];

  lines.push('"""');
  lines.push(`Python / cocotb AXI4-Lite CSR Register Model: ${blockName}`);
  lines.push(`Generated by RTLStudio (${instPlans.length} registers, ADDR_WIDTH=${addrWidth}, DATA_WIDTH=${dataWidth})`);
  lines.push('');
  lines.push('Usage with cocotbext-axi:');
  lines.push('    from cocotbext.axi import AxiLiteBus, AxiLiteMaster');
  lines.push(`    from ${blockName}_csr import ${className}`);
  lines.push('');
  lines.push('    axil = AxiLiteMaster(AxiLiteBus.from_prefix(dut, "s_axi"), dut.aclk, dut.aresetn, reset_active_level=False)');
  lines.push(`    csr = ${className}(axil, base_addr=0x0)`);
  lines.push('    val = await csr.read_reg("<reg_instance>")');
  lines.push('"""');
  lines.push('');
  lines.push('from __future__ import annotations');
  lines.push('from dataclasses import dataclass');
  lines.push('from typing import Any, Dict, Tuple');
  lines.push('');
  lines.push(`BLOCK_NAME = ${escapePyString(blockName)}`);
  lines.push(`ADDR_WIDTH = ${addrWidth}`);
  lines.push(`DATA_WIDTH = ${dataWidth}`);
  lines.push(`REG_COUNT = ${instPlans.length}`);
  lines.push('');
  lines.push('# Register Byte Offsets');
  for (const ip of instPlans) {
    lines.push(`${ip.addrConstName} = 0x${ip.address.toString(16).toUpperCase().padStart(2, '0')}`);
  }
  lines.push('');
  lines.push('');
  lines.push('@dataclass(frozen=True)');
  lines.push('class FieldSpec:');
  lines.push('    name: str');
  lines.push('    offset: int');
  lines.push('    width: int');
  lines.push('    sw_access: str');
  lines.push('    hw_access: str');
  lines.push('    reset: int');
  lines.push('    description: str = ""');
  lines.push('');
  lines.push('    @property');
  lines.push('    def mask(self) -> int:');
  lines.push('        return ((1 << self.width) - 1) << self.offset');
  lines.push('');
  lines.push('    def extract(self, reg_val: int) -> int:');
  lines.push('        return (reg_val & self.mask) >> self.offset');
  lines.push('');
  lines.push('    def encode(self, field_val: int) -> int:');
  lines.push('        return (int(field_val) << self.offset) & self.mask');
  lines.push('');
  lines.push('    def insert(self, reg_val: int, field_val: int) -> int:');
  lines.push('        return (int(reg_val) & ~self.mask) | self.encode(field_val)');
  lines.push('');
  lines.push('');
  lines.push('@dataclass(frozen=True)');
  lines.push('class RegisterSpec:');
  lines.push('    name: str');
  lines.push('    instance_name: str');
  lines.push('    address: int');
  lines.push('    width: int');
  lines.push('    reset: int');
  lines.push('    fields: Dict[str, FieldSpec]');
  lines.push('    description: str = ""');
  lines.push('');
  lines.push('    def pack(self, **field_values: int) -> int:');
  lines.push('        val = self.reset');
  lines.push('        for fname, fval in field_values.items():');
  lines.push('            if fname not in self.fields:');
  lines.push('                raise KeyError(f"Unknown field {fname!r} in register {self.instance_name!r}")');
  lines.push('            val = self.fields[fname].insert(val, fval)');
  lines.push('        return val & 0xFFFFFFFF');
  lines.push('');
  lines.push('    def unpack(self, reg_val: int) -> Dict[str, int]:');
  lines.push('        return {fname: spec.extract(reg_val) for fname, spec in self.fields.items()}');
  lines.push('');
  lines.push('');
  lines.push('REGISTERS: Dict[str, RegisterSpec] = {');
  for (const ip of instPlans) {
    const regReset = computeRegResetValue(ip.fields);
    lines.push(`    ${escapePyString(ip.instId)}: RegisterSpec(`);
    lines.push(`        name=${escapePyString(ip.register.name)},`);
    lines.push(`        instance_name=${escapePyString(ip.instId)},`);
    lines.push(`        address=${ip.addrConstName},`);
    lines.push(`        width=${ip.register.width || dataWidth},`);
    lines.push(`        reset=0x${formatHex(regReset, 32)},`);
    lines.push(`        description=${escapePyString(ip.register.description || '')},`);
    lines.push('        fields={');
    for (const f of ip.fields) {
      const fId = sanitizeIdentifier(f.name);
      lines.push(`            ${escapePyString(fId)}: FieldSpec(`);
      lines.push(`                name=${escapePyString(fId)},`);
      lines.push(`                offset=${f.offset},`);
      lines.push(`                width=${f.width},`);
      lines.push(`                sw_access=${escapePyString(f.swAccess)},`);
      lines.push(`                hw_access=${escapePyString(f.hwAccess)},`);
      lines.push(`                reset=0x${formatHex(f.resetValue, f.width)},`);
      lines.push(`                description=${escapePyString(f.description || '')},`);
      lines.push('            ),');
    }
    lines.push('        },');
    lines.push('    ),');
  }
  lines.push('}');
  lines.push('');
  lines.push('');
  lines.push(`class ${className}:`);
  lines.push('    """Async cocotb AXI4-Lite CSR helper compatible with cocotbext-axi AxiLiteMaster."""');
  lines.push('');
  lines.push('    def __init__(self, axil_master: Any, base_addr: int = 0) -> None:');
  lines.push('        self.axil = axil_master');
  lines.push('        self.base_addr = int(base_addr)');
  lines.push('        self.registers = REGISTERS');
  lines.push('');
  lines.push('    async def read_raw(self, offset: int) -> int:');
  lines.push('        addr = self.base_addr + int(offset)');
  lines.push('        if hasattr(self.axil, "read_dword"):');
  lines.push('            return int(await self.axil.read_dword(addr)) & 0xFFFFFFFF');
  lines.push('        resp = await self.axil.read(addr, 4)');
  lines.push('        raw = resp.data if hasattr(resp, "data") else bytes(resp)');
  lines.push('        return int.from_bytes(raw, "little") & 0xFFFFFFFF');
  lines.push('');
  lines.push('    async def write_raw(self, offset: int, value: int) -> None:');
  lines.push('        addr = self.base_addr + int(offset)');
  lines.push('        word = int(value) & 0xFFFFFFFF');
  lines.push('        if hasattr(self.axil, "write_dword"):');
  lines.push('            await self.axil.write_dword(addr, word)');
  lines.push('            return');
  lines.push('        await self.axil.write(addr, word.to_bytes(4, "little"))');
  lines.push('');
  lines.push('    def get_register(self, reg_name: str) -> RegisterSpec:');
  lines.push('        if reg_name not in self.registers:');
  lines.push('            raise KeyError(f"Unknown register {reg_name!r} in block {BLOCK_NAME!r}")');
  lines.push('        return self.registers[reg_name]');
  lines.push('');
  lines.push('    async def read_reg(self, reg_name: str) -> int:');
  lines.push('        spec = self.get_register(reg_name)');
  lines.push('        return await self.read_raw(spec.address)');
  lines.push('');
  lines.push('    async def write_reg(self, reg_name: str, value: int) -> None:');
  lines.push('        spec = self.get_register(reg_name)');
  lines.push('        await self.write_raw(spec.address, value)');
  lines.push('');
  lines.push('    async def read_fields(self, reg_name: str) -> Dict[str, int]:');
  lines.push('        spec = self.get_register(reg_name)');
  lines.push('        return spec.unpack(await self.read_raw(spec.address))');
  lines.push('');
  lines.push('    async def read_field(self, reg_name: str, field_name: str) -> int:');
  lines.push('        spec = self.get_register(reg_name)');
  lines.push('        if field_name not in spec.fields:');
  lines.push('            raise KeyError(f"Unknown field {field_name!r} in register {reg_name!r}")');
  lines.push('        return spec.fields[field_name].extract(await self.read_raw(spec.address))');
  lines.push('');
  lines.push('    async def write_fields(self, reg_name: str, **field_values: int) -> int:');
  lines.push('        spec = self.get_register(reg_name)');
  lines.push('        readable = any(f.sw_access not in ("wo", "none") for f in spec.fields.values())');
  lines.push('        val = await self.read_raw(spec.address) if readable else spec.reset');
  lines.push('        for fname, fval in field_values.items():');
  lines.push('            if fname not in spec.fields:');
  lines.push('                raise KeyError(f"Unknown field {fname!r} in register {reg_name!r}")');
  lines.push('            val = spec.fields[fname].insert(val, fval)');
  lines.push('        await self.write_raw(spec.address, val)');
  lines.push('        return val & 0xFFFFFFFF');
  lines.push('');
  lines.push('    async def write_field(self, reg_name: str, field_name: str, value: int) -> int:');
  lines.push('        return await self.write_fields(reg_name, **{field_name: value})');
  lines.push('');
  lines.push('    async def check_reset_values(self, skip: Tuple[str, ...] = ()) -> Dict[str, Tuple[int, int]]:');
  lines.push('        """Verify readable register reset values. Returns {reg_name: (expected, actual)} for mismatches."""');
  lines.push('        mismatches: Dict[str, Tuple[int, int]] = {}');
  lines.push('        skip_set = set(skip)');
  lines.push('        for rname, spec in self.registers.items():');
  lines.push('            if rname in skip_set:');
  lines.push('                continue');
  lines.push('            if not any(f.sw_access not in ("wo", "none") for f in spec.fields.values()):');
  lines.push('                continue');
  lines.push('            actual = await self.read_raw(spec.address)');
  lines.push('            if actual != spec.reset:');
  lines.push('                mismatches[rname] = (spec.reset, actual)');
  lines.push('        return mismatches');
  lines.push('');

  for (const ip of instPlans) {
    lines.push(`    async def read_${ip.instId}(self) -> int:`);
    lines.push(`        return await self.read_raw(${ip.addrConstName})`);
    lines.push('');
    lines.push(`    async def write_${ip.instId}(self, value: int) -> None:`);
    lines.push(`        await self.write_raw(${ip.addrConstName}, value)`);
    lines.push('');
  }

  lines.push(`CsrBlock = ${className}`);
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// C / C++ Register Header Emitter (_regs.h)
// ---------------------------------------------------------------------------

function emitCHeader(block, rawOptions = {}) {
  const plan = buildBlockPlan(block, rawOptions);
  const { blockName, dataWidth, addrWidth, instPlans } = plan;
  const prefix = blockName.toUpperCase();
  const guard = `${prefix}_REGS_H`;
  const lines = [];

  lines.push('/* =============================================================================');
  lines.push(` * C / C++ AXI4-Lite CSR Register Header: ${blockName}`);
  lines.push(` * Generated by RTLStudio (${instPlans.length} registers, ADDR_WIDTH=${addrWidth}, DATA_WIDTH=${dataWidth})`);
  lines.push(' * ============================================================================= */');
  lines.push('');
  lines.push(`#ifndef ${guard}`);
  lines.push(`#define ${guard}`);
  lines.push('');
  lines.push('#include <stdint.h>');
  lines.push('');
  lines.push('#ifdef __cplusplus');
  lines.push('extern "C" {');
  lines.push('#endif');
  lines.push('');
  lines.push(`#define ${prefix}_ADDR_WIDTH  (${addrWidth}U)`);
  lines.push(`#define ${prefix}_DATA_WIDTH  (${dataWidth}U)`);
  lines.push(`#define ${prefix}_REG_COUNT   (${instPlans.length}U)`);
  lines.push('');

  for (const ip of instPlans) {
    const instUpper = ip.instId.toUpperCase();
    const regPrefix = `${prefix}_${instUpper}`;
    const regReset = computeRegResetValue(ip.fields);
    lines.push(`/* ${ip.register.name} (${ip.instanceName}) @ 0x${ip.address.toString(16).toUpperCase()} */`);
    lines.push(`#define ${regPrefix}_OFFSET  (0x${ip.address.toString(16).toUpperCase().padStart(2, '0')}U)`);
    lines.push(`#define ${regPrefix}_RESET   (0x${formatHex(regReset, 32)}U)`);
    for (const f of ip.fields) {
      const fUpper = sanitizeIdentifier(f.name).toUpperCase();
      const fp = `${regPrefix}_${fUpper}`;
      const maskVal = (((1n << BigInt(f.width)) - 1n) << BigInt(f.offset)) & 0xFFFFFFFFn;
      lines.push(`#define ${fp}_SHIFT  (${f.offset}U)`);
      lines.push(`#define ${fp}_WIDTH  (${f.width}U)`);
      lines.push(`#define ${fp}_MASK   (0x${formatHex(maskVal, 32)}U)`);
      lines.push(`#define ${fp}_RESET  (0x${formatHex(f.resetValue, f.width)}U)`);
      lines.push(`#define ${fp}_GET(reg)  (((uint32_t)(reg) & ${fp}_MASK) >> ${fp}_SHIFT)`);
      lines.push(`#define ${fp}_SET(val)  ((((uint32_t)(val)) << ${fp}_SHIFT) & ${fp}_MASK)`);
    }
    lines.push('');
  }

  lines.push('/* Volatile 32-bit MMIO Accessors */');
  lines.push(`static inline uint32_t ${blockName}_read32(uintptr_t base_addr, uint32_t offset) {`);
  lines.push('  return *(const volatile uint32_t *)(base_addr + (uintptr_t)offset);');
  lines.push('}');
  lines.push('');
  lines.push(`static inline void ${blockName}_write32(uintptr_t base_addr, uint32_t offset, uint32_t value) {`);
  lines.push('  *(volatile uint32_t *)(base_addr + (uintptr_t)offset) = value;');
  lines.push('}');
  lines.push('');
  lines.push(`static inline void ${blockName}_rmw32(uintptr_t base_addr, uint32_t offset, uint32_t mask, uint32_t value) {`);
  lines.push(`  uint32_t cur = ${blockName}_read32(base_addr, offset);`);
  lines.push(`  ${blockName}_write32(base_addr, offset, (cur & ~mask) | (value & mask));`);
  lines.push('}');
  lines.push('');
  lines.push('#ifdef __cplusplus');
  lines.push('}');
  lines.push('#endif');
  lines.push('');
  lines.push(`#endif /* ${guard} */`);
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Top-Level Generation Entry Point
// ---------------------------------------------------------------------------

function getExtensionForLanguage(language) {
  const lang = String(language || 'systemverilog').toLowerCase();
  if (lang === 'vhdl') return '.vhd';
  if (lang === 'verilog') return '.v';
  return '.sv';
}

function generateBlockRtl(block, rawOptions = {}) {
  const lang = String(rawOptions.language || DEFAULT_OPTIONS.language).toLowerCase();
  if (lang === 'vhdl') return emitVhdl(block, rawOptions);
  if (lang === 'verilog') return emitVerilog(block, rawOptions);
  return emitSystemVerilog(block, rawOptions);
}

/**
 * End-to-end CSR generation from CSV file paths:
 *  1. Ensures `csv.js` exists (creating default if missing, unless `autoCreateCsvJs: false`).
 *  2. Parses all CSV files using `csv.js` mappings.
 *  3. Runs intrinsic DRC checks.
 *  4. Emits `<blockName>.{sv|v|vhd}` plus optional SystemRDL (`.rdl`), Python/cocotb (`_csr.py`),
 *     and C/C++ header (`_regs.h`) into `outputDir`.
 */
function generateAxiLiteCsrFromCsv(csvPaths, options = {}) {
  if (!Array.isArray(csvPaths) || csvPaths.length === 0) {
    return {
      ok: false,
      errors: ['No CSV files provided.'],
      warnings: [],
      generatedFiles: [],
      csvJsPath: null,
      csvJsCreated: false
    };
  }

  const baseDir = path.dirname(csvPaths[0]);
  const outputDir = options.outputDir || baseDir;
  const autoCreateCsvJs = options.autoCreateCsvJs !== false;

  let csvJsPath = options.csvJsPath || path.join(baseDir, 'csv.js');
  let csvJsCreated = false;
  if (!fs.existsSync(csvJsPath) && autoCreateCsvJs) {
    const ensured = ensureCsvJsFile(baseDir, csvJsPath);
    csvJsPath = ensured.path;
    csvJsCreated = ensured.created;
  }

  const model = parseCsrCsvFiles(csvPaths, {
    csvJsPath: fs.existsSync(csvJsPath) ? csvJsPath : null
  });
  const { errors, warnings } = validateCsrModel(model);

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      warnings,
      generatedFiles: [],
      csvJsPath: fs.existsSync(csvJsPath) ? csvJsPath : null,
      csvJsCreated,
      model
    };
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const ext = getExtensionForLanguage(options.language);
  const generatedFiles = [];

  for (const block of model.blocks) {
    const safeBlock = sanitizeIdentifier(block.name);

    // 1. Primary RTL output (.sv / .v / .vhd)
    const code = generateBlockRtl(block, options);
    const outFile = path.join(outputDir, `${safeBlock}${ext}`);
    fs.writeFileSync(outFile, code, 'utf8');
    generatedFiles.push({
      blockName: block.name,
      filePath: outFile,
      registerCount: block.instances.length,
      language: options.language || DEFAULT_OPTIONS.language,
      kind: 'rtl'
    });

    // 2. Optional SystemRDL 2.0 (.rdl)
    if (options.generateSystemRdl) {
      const rdlCode = emitSystemRdl(block, options);
      const rdlFile = path.join(outputDir, `${safeBlock}.rdl`);
      fs.writeFileSync(rdlFile, rdlCode, 'utf8');
      generatedFiles.push({
        blockName: block.name,
        filePath: rdlFile,
        registerCount: block.instances.length,
        language: 'systemrdl',
        kind: 'systemrdl'
      });
    }

    // 3. Optional Python / cocotb register model (_csr.py)
    if (options.generateCocotb) {
      const pyCode = emitCocotbPython(block, options);
      const pyFile = path.join(outputDir, `${safeBlock}_csr.py`);
      fs.writeFileSync(pyFile, pyCode, 'utf8');
      generatedFiles.push({
        blockName: block.name,
        filePath: pyFile,
        registerCount: block.instances.length,
        language: 'python',
        kind: 'cocotb'
      });
    }

    // 4. Optional C / C++ header (_regs.h)
    if (options.generateCHeader) {
      const cCode = emitCHeader(block, options);
      const cFile = path.join(outputDir, `${safeBlock}_regs.h`);
      fs.writeFileSync(cFile, cCode, 'utf8');
      generatedFiles.push({
        blockName: block.name,
        filePath: cFile,
        registerCount: block.instances.length,
        language: 'c',
        kind: 'cheader'
      });
    }
  }

  return {
    ok: true,
    errors: [],
    warnings,
    generatedFiles,
    csvJsPath: fs.existsSync(csvJsPath) ? csvJsPath : null,
    csvJsCreated,
    model
  };
}

/**
 * Discover sibling CSR CSV files in the same directory when a user invokes the command on one CSV.
 */
function discoverSiblingCsrCsvs(selectedCsvPath) {
  const dir = path.dirname(selectedCsvPath);
  if (!fs.existsSync(dir)) return [selectedCsvPath];
  const entries = fs.readdirSync(dir)
    .filter(f => /\.csv$/i.test(f))
    .map(f => path.join(dir, f));

  // Filter to CSVs that look like RA register/block CSR maps
  const matched = [];
  for (const f of entries) {
    try {
      const firstLine = fs.readFileSync(f, 'utf8').split(/\r?\n/, 1)[0] || '';
      const norm = normalizeHeaderKey(firstLine);
      if (norm.includes('registername') || norm.includes('blockname')) {
        matched.push(f);
      }
    } catch { /* ignore unreadable */ }
  }
  if (!matched.includes(selectedCsvPath)) {
    matched.unshift(selectedCsvPath);
  }
  return matched;
}

module.exports = {
  DEFAULT_OPTIONS,
  DEFAULT_COLUMN_MAPPINGS,
  DEFAULT_ACCESS_MAP,
  generateDefaultCsvJs,
  parseCsvJsMapping,
  ensureCsvJsFile,
  parseCsvText,
  parseCsrCsvFiles,
  validateCsrModel,
  buildBlockPlan,
  emitSystemVerilog,
  emitVerilog,
  emitVhdl,
  emitSystemRdl,
  emitCocotbPython,
  emitCHeader,
  generateBlockRtl,
  generateAxiLiteCsrFromCsv,
  discoverSiblingCsrCsvs,
  getExtensionForLanguage
};
