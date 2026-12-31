'use strict';

/**
 * Signal Readers & Writers Tracer (`src/signalTracer.js`)
 *
 * Uses Yosys (`read_slang` / `read_verilog`) for Verilog/SystemVerilog and
 * GHDL (`yosys -m ghdl`, with `ghdl --synth --out=verilog` + Yosys fallback)
 * for VHDL to extract bit-accurate drivers (writers) and loads (readers) for
 * every port and signal in a design.
 *
 * Mixed-language boundary crossing (SV/Verilog <-> VHDL):
 *  - SV/Verilog -> VHDL: `vhdlStubGen.generateVhdlBlackboxStubs()` maps VHDL
 *    entity instantiations in SV/Verilog to `stubOriginMap`. When tracing hits
 *    a stubbed VHDL submodule port, the tracer elaborates the target VHDL entity
 *    via GHDL, matches the port case-insensitively, and continues recursively.
 *  - VHDL -> SV/Verilog: When tracing hits a VHDL component/entity instance
 *    whose implementation is a Verilog/SV module in the project, the tracer
 *    elaborates the target SV/Verilog module via Yosys, matches the port
 *    case-insensitively, and continues recursively.
 *  - Upward parent crossing: When tracing a port of the current module/entity
 *    in recursive mode, the tracer locates parent instantiations (both SV and
 *    VHDL), finds the net wired to that port, elaborates the parent with the
 *    appropriate backend (Yosys or GHDL), and traces the parent's writers/readers.
 */

const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  isVhdlFile,
  extractModuleName,
  collectProjectFiles,
  parseSrcAttr,
  findVhdlEntityDefSrc,
  vhdlEntityNameFromModule,
  resolveDesignClosure
} = require('./yosysRunner');
const { generateVhdlBlackboxStubs, collectMixedVhdlFiles } = require('./vhdlStubGen');
const { generateMissingModuleStubs } = require('./blackboxStubs');
const { HdlSourceIndex } = require('./hdlSourceIndex');
const { maskCommentsAndStrings, isSvFile } = require('./hdlIndex');
const toolPaths = require('./toolPaths');
const { ghdlStdFlag, slangStdValue, hasSystemVerilogFiles } = require('./languageStandards');
const { getCompileArgs, formatYosysScriptArgs } = require('./toolArgs');

function yosysQuote(s) {
  return String(s).replace(/ /g, '\\ ');
}

function buildSuiteEnv(yosysPath, ghdlPath) {
  const binDir = toolPaths.binDirOf(yosysPath) || toolPaths.binDirOf(ghdlPath);
  return toolPaths.buildToolEnv({ binDir });
}

function stripLeadingSlash(name) {
  return String(name || '').replace(/^\\/, '');
}

/**
 * Clean a Yosys cell type name (e.g. `$paramod\alu\WIDTH=32` -> `alu`,
 * `my_mod$123` -> `my_mod`, `$adff` -> `$adff`).
 */
function cleanCellType(rawType) {
  const t = stripLeadingSlash(rawType);
  if (!t || t.startsWith('$paramod')) {
    const m = t.match(/^\$paramod(?:\\|\/)?([^\\/$]+)/);
    return m ? m[1] : t;
  }
  if (t.startsWith('$')) return t;
  const idx = t.indexOf('$');
  return idx > 0 ? t.slice(0, idx) : t;
}

/**
 * Human-readable label for a Yosys primitive cell type.
 */
function describePrimitiveCell(cellType) {
  const t = String(cellType || '');
  const map = {
    '$dff': 'Flip-Flop ($dff)',
    '$adff': 'Async-Reset Flip-Flop ($adff)',
    '$sdff': 'Sync-Reset Flip-Flop ($sdff)',
    '$dffe': 'Enabled Flip-Flop ($dffe)',
    '$adffe': 'Async-Reset Enabled FF ($adffe)',
    '$sdffe': 'Sync-Reset Enabled FF ($sdffe)',
    '$dffsr': 'Set/Reset Flip-Flop ($dffsr)',
    '$dlatch': 'Latch ($dlatch)',
    '$mux': 'Mux ($mux)',
    '$pmux': 'Priority Mux ($pmux)',
    '$bmux': 'Bit Mux ($bmux)',
    '$bwmux': 'Bitwise Mux ($bwmux)',
    '$add': 'Adder ($add)',
    '$sub': 'Subtractor ($sub)',
    '$mul': 'Multiplier ($mul)',
    '$div': 'Divider ($div)',
    '$mod': 'Modulo ($mod)',
    '$and': 'AND ($and)',
    '$or': 'OR ($or)',
    '$xor': 'XOR ($xor)',
    '$xnor': 'XNOR ($xnor)',
    '$not': 'NOT ($not)',
    '$logic_and': 'Logical AND ($logic_and)',
    '$logic_or': 'Logical OR ($logic_or)',
    '$logic_not': 'Logical NOT ($logic_not)',
    '$reduce_and': 'Reduction AND ($reduce_and)',
    '$reduce_or': 'Reduction OR ($reduce_or)',
    '$reduce_xor': 'Reduction XOR ($reduce_xor)',
    '$reduce_bool': 'Reduction OR ($reduce_bool)',
    '$eq': 'Equals ($eq)',
    '$ne': 'Not-Equals ($ne)',
    '$lt': 'Less-Than ($lt)',
    '$le': 'Less-Or-Equal ($le)',
    '$gt': 'Greater-Than ($gt)',
    '$ge': 'Greater-Or-Equal ($ge)',
    '$shl': 'Shift Left ($shl)',
    '$shr': 'Shift Right ($shr)',
    '$sshr': 'Arith Shift Right ($sshr)',
    '$memrd': 'Memory Read ($memrd)',
    '$memrd_v2': 'Memory Read ($memrd_v2)',
    '$memwr': 'Memory Write ($memwr)',
    '$memwr_v2': 'Memory Write ($memwr_v2)',
    '$buf': 'Buffer ($buf)',
    '$pos': 'Assign ($pos)'
  };
  return map[t] || t;
}

/**
 * Scan source lines of a file to find concrete assignment (writer) and
 * expression/condition (reader) sites for a signal. Used to enrich VHDL
 * netlists (where GHDL omits Yosys `src` attributes) and as a fallback
 * when a primitive has no `src` attribute.
 */
function scanSourceReadersWriters(filePath, signalName, isVhdl) {
  const writers = [];
  const readers = [];
  if (!filePath || !signalName) return { writers, readers };
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (_) {
    return { writers, readers };
  }
  const maskedLines = maskCommentsAndStrings(raw, isVhdl).split(/\r?\n/);
  const rawLines = raw.split(/\r?\n/);
  const esc = String(signalName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRe = new RegExp(`\\b${esc}\\b`, isVhdl ? 'i' : '');
  const vhdlAssignRe = new RegExp(`^\\s*${esc}\\s*(?:\\([^)]*\\)|\\.[A-Za-z0-9_]+)*\\s*(?:<=|:=)`, 'i');
  const svAssignRe = new RegExp(`(?:^|[;:]|\\bassign\\s+)\\s*(?:\\{[^}]*\\b${esc}\\b[^}]*\\}|${esc}(?:\\s*\\[[^\\]]*\\]|\\.[A-Za-z0-9_]+)*)\\s*(?:<=|=)(?!=)`);
  const declRe = isVhdl
    ? /^\s*(?:signal|constant|variable|shared\s+variable|port\s*\(|generic\s*\()\b/i
    : /^\s*(?:input|output|inout|wire|reg|logic|bit|int|integer|localparam|parameter|typedef)\b/;

  for (let i = 0; i < maskedLines.length; i++) {
    const line = maskedLines[i];
    if (!line || !wordRe.test(line)) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Skip pure declaration lines without inline assignment
    if (declRe.test(trimmed) && !/=/.test(trimmed)) continue;
    if (isVhdl && new RegExp(`^\\s*${esc}\\s*:\\s*(?:in|out|inout|buffer)\\b`, 'i').test(trimmed)) continue;

    const col = line.search(wordRe) + 1;
    const loc = {
      file: path.resolve(filePath),
      startLine: i + 1,
      startCol: Math.max(1, col),
      endLine: i + 1,
      endCol: Math.max(1, col + signalName.length)
    };
    const snippet = (rawLines[i] || '').trim().slice(0, 120);

    if (isVhdl ? vhdlAssignRe.test(line) : svAssignRe.test(line)) {
      writers.push({ loc, snippet });
      // Check if signal is also read on the RHS (e.g., `cnt <= cnt + 1`)
      const opIdx = isVhdl ? line.search(/<=|:=/) : line.search(/<=|=(?!=)/);
      if (opIdx >= 0 && wordRe.test(line.slice(opIdx + 2))) {
        readers.push({ loc, snippet });
      }
    } else if (!declRe.test(trimmed)) {
      readers.push({ loc, snippet });
    }
  }
  return { writers, readers };
}

/**
 * Find the exact line of a module/entity instantiation in `filePath` for `instName`.
 */
function findInstanceLocation(filePath, instName, modType, isVhdl) {
  if (!filePath) return null;
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (_) {
    return null;
  }
  const lines = maskCommentsAndStrings(raw, isVhdl).split(/\r?\n/);
  const escInst = instName ? String(instName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  const escType = modType ? String(modType).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  const instRe = isVhdl
    ? (escInst ? new RegExp(`^\\s*${escInst}\\s*:`, 'i') : null)
    : (escInst ? new RegExp(`\\b${escInst}\\s*\\(`) : null);
  const typeRe = escType ? new RegExp(`\\b${escType}\\b`, isVhdl ? 'i' : '') : null;

  for (let i = 0; i < lines.length; i++) {
    if (instRe && instRe.test(lines[i])) {
      const col = lines[i].search(instRe) + 1;
      return { file: path.resolve(filePath), startLine: i + 1, startCol: Math.max(1, col), endLine: i + 1, endCol: lines[i].length + 1 };
    }
  }
  if (typeRe) {
    for (let i = 0; i < lines.length; i++) {
      if (typeRe.test(lines[i]) && !/^\s*(?:module|entity|component|architecture)\b/i.test(lines[i])) {
        const col = lines[i].search(typeRe) + 1;
        return { file: path.resolve(filePath), startLine: i + 1, startCol: Math.max(1, col), endLine: i + 1, endCol: lines[i].length + 1 };
      }
    }
  }
  return null;
}

/**
 * Find the exact port declaration line inside `filePath` for `portName`.
 */
function findPortOrSignalDeclLocation(filePath, name, isVhdl) {
  if (!filePath || !name) return null;
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (_) {
    return null;
  }
  const lines = maskCommentsAndStrings(raw, isVhdl).split(/\r?\n/);
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = isVhdl
    ? new RegExp(`\\b${esc}\\b\\s*(?:,|:\\s*(?:in|out|inout|buffer|std_logic|unsigned|signed|integer|boolean|bit))`, 'i')
    : new RegExp(`(?:\\b(?:input|output|inout|wire|reg|logic|bit)\\b[^;]*\\b${esc}\\b|\\b${esc}\\b\\s*(?:,|\\)|;))`);
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) {
      const col = lines[i].search(new RegExp(`\\b${esc}\\b`, isVhdl ? 'i' : '')) + 1;
      return { file: path.resolve(filePath), startLine: i + 1, startCol: Math.max(1, col), endLine: i + 1, endCol: Math.max(1, col + name.length) };
    }
  }
  return null;
}

/**
 * Resolve a Yosys module entry from `yosysJson.modules` by name (exact, case-insensitive,
 * or `<entity>_B<arch>` VHDL suffix).
 */
function resolveModuleEntry(yosysJson, modName) {
  const modules = (yosysJson && yosysJson.modules) || {};
  const keys = Object.keys(modules);
  if (keys.length === 0) return null;
  if (modName && modules[modName]) return { name: modName, mod: modules[modName] };
  const targetLow = String(modName || '').toLowerCase();
  if (targetLow) {
    for (const k of keys) {
      const clean = cleanCellType(k);
      if (k.toLowerCase() === targetLow || clean.toLowerCase() === targetLow) {
        return { name: k, mod: modules[k] };
      }
      if (vhdlEntityNameFromModule(clean).toLowerCase() === targetLow) {
        return { name: k, mod: modules[k] };
      }
    }
  }
  if (keys.length === 1) return { name: keys[0], mod: modules[keys[0]] };
  return null;
}

/**
 * Analyze a single Yosys JSON module to build a complete bit-accurate map of
 * writers (drivers) and readers (loads) for every port and named signal.
 *
 * Returns:
 *   {
 *     moduleName,
 *     language: 'sv' | 'vhdl',
 *     moduleFile,
 *     signals: Map<lowerOrExactName, SignalInfo>,
 *     signalsByLower: Map<lowerName, SignalInfo>
 *   }
 */
function analyzeYosysModuleSignals(yosysJson, modName, opts = {}) {
  const resolved = resolveModuleEntry(yosysJson, modName);
  if (!resolved) return null;

  const { name: actualModName, mod } = resolved;
  const projectRoot = opts.projectRoot || process.cwd();
  const projectFiles = opts.projectFiles || [];
  const isVhdl = Boolean(opts.isVhdl);
  const stubOriginMap = opts.stubOriginMap || new Map();
  const modules = yosysJson.modules || {};

  const modSrcs = parseSrcAttr(mod.attributes && mod.attributes.src, projectRoot);
  let moduleFile = modSrcs.length > 0 ? modSrcs[0].file : (opts.targetFile ? path.resolve(opts.targetFile) : null);
  if (!moduleFile && isVhdl) {
    const def = findVhdlEntityDefSrc(vhdlEntityNameFromModule(cleanCellType(actualModName)), projectFiles);
    if (def) moduleFile = def.file;
  }

  const vhdlSourceIndex = isVhdl && projectFiles.length > 0 ? new HdlSourceIndex(projectFiles) : null;

  // Map every numeric bit ID to its writers and readers
  const bitWriters = new Map(); // bit -> Array<Endpoint>
  const bitReaders = new Map(); // bit -> Array<Endpoint>
  const pushMap = (map, bit, ep) => {
    if (typeof bit !== 'number') return;
    let arr = map.get(bit);
    if (!arr) {
      arr = [];
      map.set(bit, arr);
    }
    arr.push(ep);
  };

  // 1. Collect module ports
  const portMap = new Map(); // pName -> { name, direction, bits, loc }
  for (const [rawPName, pVal] of Object.entries(mod.ports || {})) {
    const pName = stripLeadingSlash(rawPName);
    const dir = pVal.direction || 'input';
    const bits = Array.isArray(pVal.bits) ? pVal.bits : [];
    const nn = (mod.netnames || {})[rawPName] || (mod.netnames || {})[pName];
    const nnSrc = parseSrcAttr(nn && nn.attributes && nn.attributes.src, projectRoot);
    const loc = nnSrc[0] || findPortOrSignalDeclLocation(moduleFile, pName, isVhdl) || (modSrcs[0] || null);
    portMap.set(pName, { name: pName, direction: dir, bits, loc });

    if (dir === 'input' || dir === 'inout') {
      const ep = {
        role: 'writer',
        kind: 'port',
        id: `port:${pName}:in`,
        label: `${pName} (${dir} port)`,
        detail: `${dir} port of ${cleanCellType(actualModName)}`,
        moduleName: cleanCellType(actualModName),
        signalName: pName,
        portName: pName,
        portDirection: dir,
        cellType: 'port',
        language: isVhdl ? 'vhdl' : 'sv',
        loc
      };
      for (const b of bits) pushMap(bitWriters, b, ep);
    }
    if (dir === 'output' || dir === 'inout') {
      const ep = {
        role: 'reader',
        kind: 'port',
        id: `port:${pName}:out`,
        label: `${pName} (${dir} port)`,
        detail: `${dir} port of ${cleanCellType(actualModName)}`,
        moduleName: cleanCellType(actualModName),
        signalName: pName,
        portName: pName,
        portDirection: dir,
        cellType: 'port',
        language: isVhdl ? 'vhdl' : 'sv',
        loc
      };
      for (const b of bits) pushMap(bitReaders, b, ep);
    }
  }

  // 2. Collect all cells (primitives & submodule instances)
  for (const [rawCellName, cVal] of Object.entries(mod.cells || {})) {
    const cellName = stripLeadingSlash(rawCellName);
    const rawType = cVal.type || '';
    const isPrimitive = rawType.startsWith('$') && !rawType.startsWith('$paramod');
    const cType = cleanCellType(rawType);
    const isSubmodule = !isPrimitive;
    const portDirs = cVal.port_directions || {};
    const conns = cVal.connections || {};
    const cellSrcs = parseSrcAttr(cVal.attributes && cVal.attributes.src, projectRoot);
    let cellLoc = cellSrcs[0] || null;

    if (!cellLoc && isSubmodule) {
      cellLoc = (vhdlSourceIndex && vhdlSourceIndex.findInstance(cellName))
        || findInstanceLocation(moduleFile, cellName, cType, isVhdl);
    }

    // Determine target file & cross-language info for submodules
    let targetFile = null;
    let targetLanguage = isVhdl ? 'vhdl' : 'sv';
    let crossLanguage = null;
    if (isSubmodule) {
      const vhdlOrigin = stubOriginMap.get(rawType) || stubOriginMap.get(cType);
      if (vhdlOrigin) {
        targetFile = vhdlOrigin.file;
        targetLanguage = 'vhdl';
        if (!isVhdl) crossLanguage = 'sv->vhdl';
      } else if (modules[rawType]) {
        const subSrc = parseSrcAttr(modules[rawType].attributes && modules[rawType].attributes.src, projectRoot);
        if (subSrc.length > 0) targetFile = subSrc[0].file;
        if (targetFile && isVhdlFile(targetFile)) targetLanguage = 'vhdl';
        else if (isVhdl) {
          const def = findVhdlEntityDefSrc(vhdlEntityNameFromModule(cType), projectFiles);
          if (def) targetFile = def.file;
        }
      } else if (isVhdl) {
        const def = findVhdlEntityDefSrc(vhdlEntityNameFromModule(cType), projectFiles);
        if (def) {
          targetFile = def.file;
          targetLanguage = 'vhdl';
        }
      }
    }

    for (const [rawPin, pinBits] of Object.entries(conns)) {
      if (!Array.isArray(pinBits) || pinBits.length === 0) continue;
      const pinName = stripLeadingSlash(rawPin);
      const dir = portDirs[rawPin] || portDirs[pinName] || (pinName === 'Y' || pinName === 'Q' ? 'output' : 'input');

      if (dir === 'output' || dir === 'inout') {
        const ep = {
          role: 'writer',
          kind: isSubmodule ? 'submodule' : 'primitive',
          id: `cell:${cellName}:${pinName}:out`,
          label: isSubmodule ? `${cellName}.${pinName}` : describePrimitiveCell(cType),
          detail: isSubmodule
            ? `output pin of ${cellName} (${cType})${crossLanguage ? ` [${crossLanguage === 'sv->vhdl' ? 'SV → VHDL' : 'VHDL → SV'}]` : ''}`
            : `drives via ${cType}.${pinName}`,
          moduleName: cleanCellType(actualModName),
          instanceName: isSubmodule ? cellName : null,
          targetModuleType: isSubmodule ? cType : null,
          rawTargetModuleType: isSubmodule ? rawType : null,
          targetFile,
          portName: pinName,
          cellName,
          cellType: cType,
          language: isVhdl ? 'vhdl' : 'sv',
          targetLanguage: isSubmodule ? targetLanguage : (isVhdl ? 'vhdl' : 'sv'),
          crossLanguage,
          loc: cellLoc
        };
        for (const b of pinBits) pushMap(bitWriters, b, ep);
      }

      if (dir === 'input' || dir === 'inout') {
        const ep = {
          role: 'reader',
          kind: isSubmodule ? 'submodule' : 'primitive',
          id: `cell:${cellName}:${pinName}:in`,
          label: isSubmodule ? `${cellName}.${pinName}` : describePrimitiveCell(cType),
          detail: isSubmodule
            ? `input pin of ${cellName} (${cType})${crossLanguage ? ` [${crossLanguage === 'sv->vhdl' ? 'SV → VHDL' : 'VHDL → SV'}]` : ''}`
            : `reads via ${cType}.${pinName}`,
          moduleName: cleanCellType(actualModName),
          instanceName: isSubmodule ? cellName : null,
          targetModuleType: isSubmodule ? cType : null,
          rawTargetModuleType: isSubmodule ? rawType : null,
          targetFile,
          portName: pinName,
          cellName,
          cellType: cType,
          language: isVhdl ? 'vhdl' : 'sv',
          targetLanguage: isSubmodule ? targetLanguage : (isVhdl ? 'vhdl' : 'sv'),
          crossLanguage,
          loc: cellLoc
        };
        for (const b of pinBits) pushMap(bitReaders, b, ep);
      }
    }
  }

  // 3. Build per-signal summary for every named net & port
  const signals = new Map();
  const signalsByLower = new Map();

  const candidateNets = new Map();
  for (const [rawNName, nVal] of Object.entries(mod.netnames || {})) {
    const nName = stripLeadingSlash(rawNName);
    if (nVal.hide_name && !portMap.has(nName)) continue;
    if (nName.startsWith('$')) continue;
    const bits = Array.isArray(nVal.bits) ? nVal.bits : [];
    const nSrc = parseSrcAttr(nVal.attributes && nVal.attributes.src, projectRoot);
    candidateNets.set(nName, { name: nName, bits, src: nSrc });
  }
  for (const [pName, pInfo] of portMap.entries()) {
    if (!candidateNets.has(pName)) {
      candidateNets.set(pName, { name: pName, bits: pInfo.bits, src: pInfo.loc ? [pInfo.loc] : [] });
    }
  }

  for (const [sigName, sigMeta] of candidateNets.entries()) {
    const portInfo = portMap.get(sigName) || null;
    const writerMap = new Map();
    const readerMap = new Map();
    const constBits = [];

    for (const b of sigMeta.bits) {
      if (typeof b === 'string') {
        constBits.push(b);
        continue;
      }
      for (const w of bitWriters.get(b) || []) {
        // Don't report a signal's own output port as its writer, or its own input port as its reader
        if (w.kind === 'port' && w.portName === sigName && portInfo && portInfo.direction === 'output') continue;
        const prev = writerMap.get(w.id);
        if (prev) prev.bitWidth += 1;
        else writerMap.set(w.id, { ...w, bitWidth: 1, children: [] });
      }
      for (const r of bitReaders.get(b) || []) {
        if (r.kind === 'port' && r.portName === sigName && portInfo && portInfo.direction === 'input') continue;
        const prev = readerMap.get(r.id);
        if (prev) prev.bitWidth += 1;
        else readerMap.set(r.id, { ...r, bitWidth: 1, children: [] });
      }
    }

    const writers = Array.from(writerMap.values());
    const readers = Array.from(readerMap.values());

    if (constBits.length > 0 && writers.length === 0) {
      const valStr = constBits.slice().reverse().join('');
      writers.push({
        role: 'writer',
        kind: 'constant',
        id: `const:${sigName}`,
        label: `Constant (${sigMeta.bits.length}'b${valStr.length > 8 ? valStr.slice(0, 8) + '…' : valStr})`,
        detail: `driven by static constant`,
        moduleName: cleanCellType(actualModName),
        signalName: sigName,
        cellType: 'CONST',
        language: isVhdl ? 'vhdl' : 'sv',
        bitWidth: constBits.length,
        loc: sigMeta.src[0] || findPortOrSignalDeclLocation(moduleFile, sigName, isVhdl),
        children: []
      });
    }

    // Back-annotate missing primitive locations (common in VHDL where GHDL omits `src`)
    if (moduleFile && (writers.some(w => !w.loc) || readers.some(r => !r.loc))) {
      const scanned = scanSourceReadersWriters(moduleFile, sigName, isVhdl);
      let wi = 0;
      for (const w of writers) {
        if (!w.loc && w.kind === 'primitive') {
          const hit = scanned.writers[wi++] || scanned.writers[0] || null;
          if (hit) {
            w.loc = hit.loc;
            if (hit.snippet) w.detail = `${w.detail} — ${hit.snippet}`;
          } else if (vhdlSourceIndex) {
            w.loc = vhdlSourceIndex.find(sigName);
          }
        }
      }
      let ri = 0;
      for (const r of readers) {
        if (!r.loc && r.kind === 'primitive') {
          const hit = scanned.readers[ri++] || scanned.readers[0] || null;
          if (hit) {
            r.loc = hit.loc;
            if (hit.snippet) r.detail = `${r.detail} — ${hit.snippet}`;
          } else if (vhdlSourceIndex) {
            r.loc = vhdlSourceIndex.find(sigName);
          }
        }
      }
    }

    const entry = {
      name: sigName,
      width: sigMeta.bits.length || 1,
      isPort: Boolean(portInfo),
      portDirection: portInfo ? portInfo.direction : null,
      loc: sigMeta.src[0] || (portInfo && portInfo.loc) || findPortOrSignalDeclLocation(moduleFile, sigName, isVhdl),
      writers,
      readers
    };
    signals.set(sigName, entry);
    signalsByLower.set(sigName.toLowerCase(), entry);
  }

  return {
    moduleName: cleanCellType(actualModName),
    rawModuleName: actualModName,
    language: isVhdl ? 'vhdl' : 'sv',
    moduleFile,
    signals,
    signalsByLower
  };
}

/**
 * Parse a port-map / named-port connection from an instantiation of `childModName`
 * inside `parentFile` to find which parent signal is connected to `childPortName`.
 * Supports both SV/Verilog (`.port(sig)`) and VHDL (`port => sig`).
 */
function findParentConnectedSignal(parentFile, childModName, childPortName) {
  if (!parentFile || !childModName || !childPortName) return null;
  let raw;
  try {
    raw = fs.readFileSync(parentFile, 'utf8');
  } catch (_) {
    return null;
  }
  const isVhdl = isVhdlFile(parentFile);
  const clean = maskCommentsAndStrings(raw, isVhdl);
  const escMod = String(childModName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escPort = String(childPortName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  if (isVhdl) {
    // Match `u_inst : [entity work.]<childModName> ... port map ( ... <port> => <sig> ... )`
    const instRe = new RegExp(`([A-Za-z_][A-Za-z0-9_]*)\\s*:\\s*(?:entity\\s+[A-Za-z_][A-Za-z0-9_]*\\.)?${escMod}\\b[\\s\\S]*?\\bport\\s+map\\s*\\(([\\s\\S]*?)\\)\\s*;`, 'gi');
    const results = [];
    let m;
    while ((m = instRe.exec(clean)) !== null) {
      const instName = m[1];
      const portBlock = m[2];
      const line = clean.slice(0, m.index).split('\n').length;
      const pm = new RegExp(`\\b${escPort}\\s*=>\\s*([A-Za-z_][A-Za-z0-9_]*)`, 'i').exec(portBlock);
      if (pm && pm[1].toLowerCase() !== 'open') {
        results.push({
          instanceName: instName,
          parentSignal: pm[1],
          loc: { file: path.resolve(parentFile), startLine: line, startCol: 1, endLine: line, endCol: 1 }
        });
      }
    }
    return results;
  }

  // SV/Verilog: `<childModName> [#(...)] <instName> ( ... .<port>(<sig>) ... );`
  const instRe = new RegExp(`\\b${escMod}\\s*(?:#\\s*\\([\\s\\S]*?\\)\\s*)?([A-Za-z_][A-Za-z0-9_$]*)\\s*\\(([\\s\\S]*?)\\)\\s*;`, 'g');
  const results = [];
  let m;
  while ((m = instRe.exec(clean)) !== null) {
    const instName = m[1];
    const portBlock = m[2];
    const line = clean.slice(0, m.index).split('\n').length;
    const pm = new RegExp(`\\.${escPort}\\s*\\(\\s*([A-Za-z_][A-Za-z0-9_$]*)`, 'i').exec(portBlock);
    if (pm) {
      results.push({
        instanceName: instName,
        parentSignal: pm[1],
        loc: { file: path.resolve(parentFile), startLine: line, startCol: 1, endLine: line, endCol: 1 }
      });
    }
  }
  return results;
}

/**
 * Elaborate `targetFile` / `topModule` into raw Yosys JSON using Yosys (SV/Verilog)
 * or GHDL (`yosys -m ghdl` with `ghdl --synth --out=verilog` + Yosys fallback for VHDL).
 */
function elaborateModuleNetlistJson({
  yosysPath,
  ghdlPath,
  targetFile,
  topModule,
  toolchain,
  languageStandards,
  toolArgs,
  extraVhdlFiles = [],
  searchFiles = [],
  logger
}) {
  const tc = toolchain && typeof toolchain === 'object' ? toolchain : {};
  const yosysBin = yosysPath || toolPaths.resolveToolPath('yosys', tc.yosys || '');
  const ghdlBin = ghdlPath || toolPaths.resolveToolPath('ghdl', tc.ghdl || '', yosysBin);
  const yosysExtra = getCompileArgs('yosys', toolArgs);
  const ghdlExtra = getCompileArgs('ghdl', toolArgs);
  const ghdlExtraStr = formatYosysScriptArgs(ghdlExtra);
  const slangExtraStr = formatYosysScriptArgs(getCompileArgs('slang', toolArgs));

  return new Promise((resolve, reject) => {
    const vhdlMode = isVhdlFile(targetFile);
    const { files: localFiles, projectRoot } = collectProjectFiles(targetFile);
    const modName = topModule || extractModuleName(targetFile);
    const closure = vhdlMode ? null : resolveDesignClosure({ targetFile, topModule: modName, files: localFiles, searchFiles });
    const files = closure ? [...closure.extraFiles, ...localFiles] : localFiles;
    const includeArgs = closure ? closure.includeDirs.map(d => ` -I ${yosysQuote(d)}`).join('') : '';

    const randTag = `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const tmpJson = path.join(os.tmpdir(), `rtl_trace_${randTag}.json`);
    const tmpSynthV = path.join(os.tmpdir(), `rtl_trace_ghdl_${randTag}.v`);

    const vhdlStubs = vhdlMode
      ? { stubFile: null, stubbedModules: [], stubOriginMap: new Map(), vhdlFiles: [], cleanup: () => {} }
      : generateVhdlBlackboxStubs({ targetFile, svFiles: files, extraVhdlFiles });

    const execOpts = {
      cwd: projectRoot,
      maxBuffer: 64 * 1024 * 1024,
      env: buildSuiteEnv(yosysBin, ghdlBin)
    };

    const runCmd = (bin, args) => new Promise((res) => {
      execFile(bin, args, execOpts, (err, stdout, stderr) => res({ err, stdout, stderr }));
    });

    let missing = null;

    (async () => {
      try {
        let effectiveFiles = vhdlStubs.stubFile ? [...files, vhdlStubs.stubFile] : files;
        if (!vhdlMode) {
          missing = await generateMissingModuleStubs({
            targetFile,
            topModule: modName,
            files: effectiveFiles,
            closure,
            knownModules: new Set(vhdlStubs.stubbedModules),
            yosysPath: yosysBin,
            slangPath: tc.slang,
            projectRoot,
            languageStandards,
            toolArgs,
            logger
          });
          if (missing.stubFile) effectiveFiles = [missing.stubFile, ...effectiveFiles];
        }

        const fArgs = effectiveFiles.map(yosysQuote).join(' ');
        let res;

        if (vhdlMode) {
          const vhdlStd = ghdlStdFlag(languageStandards);
          const ghdlExtraPart = ghdlExtraStr ? ` ${ghdlExtraStr}` : '';
          const script = [
            `ghdl ${vhdlStd} -fsynopsys --no-formal${ghdlExtraPart} ${fArgs} -e ${yosysQuote(modName)}`,
            `hierarchy -check`,
            `proc`,
            `opt_clean`,
            `write_json ${yosysQuote(tmpJson)}`
          ].join('; ');
          if (logger) logger.cmd(yosysBin, ['-m', 'ghdl', ...yosysExtra, '-p', `"${script}"`], projectRoot);
          res = await runCmd(yosysBin, ['-m', 'ghdl', ...yosysExtra, '-p', script]);

          // Fallback: standalone `ghdl --synth --out=verilog` -> `yosys read_verilog`
          // (works on platforms where `yosys -m ghdl` plugin is unavailable, e.g. Windows)
          if ((res.err || !fs.existsSync(tmpJson)) && ghdlBin) {
            if (logger) logger.info(`yosys -m ghdl unavailable for ${modName}; trying ghdl --synth --out=verilog…`);
            const ghdlArgs = ['--synth', vhdlStd, '-fsynopsys', '--out=verilog', ...ghdlExtra, ...effectiveFiles, '-e', modName];
            const gRes = await runCmd(ghdlBin, ghdlArgs);
            if (!gRes.err && gRes.stdout && gRes.stdout.trim()) {
              fs.writeFileSync(tmpSynthV, gRes.stdout, 'utf8');
              const vScript = `read_verilog ${yosysQuote(tmpSynthV)}; hierarchy -check; proc; opt_clean; write_json ${yosysQuote(tmpJson)}`;
              res = await runCmd(yosysBin, [...yosysExtra, '-p', vScript]);
            }
          }
        } else {
          const slangStd = slangStdValue(effectiveFiles, languageStandards);
          const slangExtraPart = slangExtraStr ? ` ${slangExtraStr}` : '';
          const slangScript = [
            `read_slang --std ${slangStd} --keep-hierarchy --allow-toplevel-iface-ports --ignore-timing --ignore-initial --ignore-assertions${includeArgs}${slangExtraPart} --top ${yosysQuote(modName)} ${fArgs}`,
            `hierarchy -top ${yosysQuote(modName)}`,
            `proc`,
            `opt_clean`,
            `write_json ${yosysQuote(tmpJson)}`
          ].join('; ');
          if (logger) logger.cmd(yosysBin, [...yosysExtra, '-p', `"${slangScript}"`], projectRoot);
          res = await runCmd(yosysBin, [...yosysExtra, '-p', slangScript]);

          if (res.err && /No such command:\s*read_slang/i.test((res.stderr || '') + (res.stdout || ''))) {
            res = await runCmd(yosysBin, ['-m', 'slang', ...yosysExtra, '-p', slangScript]);
          }
          if (res.err && /No such command:\s*read_slang|Can't load module/i.test((res.stderr || '') + (res.stdout || ''))) {
            const readCmd = hasSystemVerilogFiles(effectiveFiles) ? 'read_verilog -sv' : 'read_verilog';
            const vScript = [
              `${readCmd} ${fArgs}`,
              `hierarchy -check -top ${yosysQuote(modName)}`,
              `proc`,
              `opt_clean`,
              `write_json ${yosysQuote(tmpJson)}`
            ].join('; ');
            res = await runCmd(yosysBin, [...yosysExtra, '-p', vScript]);
          }
        }

        if (res.err || !fs.existsSync(tmpJson)) {
          const msg = (res.stderr || res.stdout || (res.err && res.err.message) || 'Elaboration failed').trim();
          return reject(new Error(`Signal trace elaboration failed for ${modName}: ${msg.slice(-1000)}`));
        }

        const yosysJson = JSON.parse(fs.readFileSync(tmpJson, 'utf8'));
        resolve({
          yosysJson,
          moduleName: modName,
          projectRoot,
          projectFiles: files,
          isVhdl: vhdlMode,
          stubOriginMap: vhdlStubs.stubOriginMap
        });
      } catch (err) {
        reject(err);
      } finally {
        try { fs.unlinkSync(tmpJson); } catch (_) {}
        try { fs.unlinkSync(tmpSynthV); } catch (_) {}
        vhdlStubs.cleanup();
        if (missing) missing.cleanup();
      }
    })();
  });
}

/**
 * Count total leaf/direct endpoints and cross-language hops in a trace tree.
 */
function summarizeTraceTree(nodes) {
  let directCount = nodes.length;
  let leafCount = 0;
  let crossLanguageHops = 0;
  const walk = (arr) => {
    for (const n of arr || []) {
      if (n.crossLanguage) crossLanguageHops += 1;
      if (n.children && n.children.length > 0) {
        walk(n.children);
      } else {
        leafCount += 1;
      }
    }
  };
  walk(nodes);
  return { directCount, leafCount, crossLanguageHops };
}

/**
 * Flatten a trace tree into a list of jumpable items for QuickPick / Peek View.
 */
function flattenTraceNodes(nodes, role, pathPrefix = []) {
  const out = [];
  for (const n of nodes || []) {
    const hierarchy = [...pathPrefix, n.instanceName || n.moduleName].filter(Boolean);
    out.push({
      role,
      kind: n.kind,
      label: n.label,
      detail: n.detail,
      moduleName: n.moduleName,
      signalName: n.signalName || n.portName || '',
      language: n.language,
      crossLanguage: n.crossLanguage || null,
      hierarchyPath: hierarchy.join('.'),
      loc: n.loc || null,
      isLeaf: !n.children || n.children.length === 0
    });
    if (n.children && n.children.length > 0) {
      out.push(...flattenTraceNodes(n.children, role, hierarchy));
    }
  }
  return out;
}

/**
 * Stateful, cached SignalTraceManager supporting:
 *  - Per-module LRU caching of Yosys/GHDL netlist analysis for live CodeLens counts
 *  - Full recursive hierarchy + mixed-language (SV/Verilog <-> VHDL) boundary tracing
 *  - Module-only scope toggle
 */
class SignalTraceManager {
  constructor(options = {}) {
    this._maxCache = options.maxCache || 24;
    this._elaborate = options.elaborate || elaborateModuleNetlistJson;
    // Key: `${absFile}::${modName.toLowerCase()}` -> { hash, yosysJson, analysis, projectRoot, projectFiles, stubOriginMap, isVhdl }
    this._cache = new Map();
    this._inFlight = new Map();
    this._listeners = new Set();
  }

  onDidUpdateCache(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emitUpdate(filePath) {
    for (const fn of this._listeners) {
      try { fn(filePath); } catch (_) {}
    }
  }

  _cacheKey(filePath, modName) {
    return `${path.resolve(filePath)}::${String(modName || '').toLowerCase()}`;
  }

  _fileHash(filePath) {
    try {
      const st = fs.statSync(filePath);
      return `${st.mtimeMs}:${st.size}`;
    } catch (_) {
      return '';
    }
  }

  invalidateFile(filePath) {
    if (!filePath) return;
    const prefix = `${path.resolve(filePath)}::`;
    let removed = false;
    for (const k of Array.from(this._cache.keys())) {
      if (k.startsWith(prefix)) {
        this._cache.delete(k);
        removed = true;
      }
    }
    if (removed) this._emitUpdate(filePath);
  }

  clearCache() {
    this._cache.clear();
    this._emitUpdate(null);
  }

  /**
   * Synchronous cache lookup for live CodeLens badges (`1 writer · 3 readers`).
   * Returns `{ writerCount, readerCount, width, isPort }` or `null` if not yet elaborated.
   */
  getCachedSignalCounts(filePath, modName, signalName) {
    if (!filePath || !signalName) return null;
    const resolvedMod = modName || extractModuleName(filePath);
    const key = this._cacheKey(filePath, resolvedMod);
    const entry = this._cache.get(key);
    if (!entry || !entry.analysis) return null;
    const sig = entry.analysis.signals.get(signalName) || entry.analysis.signalsByLower.get(signalName.toLowerCase());
    if (!sig) return null;
    return {
      writerCount: sig.writers.length,
      readerCount: sig.readers.length,
      width: sig.width,
      isPort: sig.isPort
    };
  }

  /**
   * Elaborate (or return cached) netlist + signal analysis for `(filePath, modName)`.
   */
  async ensureModuleAnalyzed(filePath, modName, env = {}) {
    const absFile = path.resolve(filePath);
    const resolvedMod = modName || extractModuleName(absFile);
    const key = this._cacheKey(absFile, resolvedMod);
    const curHash = this._fileHash(absFile);

    const existing = this._cache.get(key);
    if (existing && (!curHash || existing.hash === curHash) && !env.force) {
      return existing;
    }

    if (this._inFlight.has(key)) {
      return this._inFlight.get(key);
    }

    const promise = (async () => {
      const elab = await this._elaborate({
        targetFile: absFile,
        topModule: resolvedMod,
        yosysPath: env.yosysPath,
        ghdlPath: env.ghdlPath,
        toolchain: env.toolchain,
        languageStandards: env.languageStandards,
        toolArgs: env.toolArgs,
        extraVhdlFiles: env.extraVhdlFiles || [],
        searchFiles: env.searchFiles || [],
        logger: env.logger
      });

      const analysis = analyzeYosysModuleSignals(elab.yosysJson, elab.moduleName || resolvedMod, {
        projectRoot: elab.projectRoot,
        projectFiles: elab.projectFiles,
        targetFile: absFile,
        isVhdl: elab.isVhdl,
        stubOriginMap: elab.stubOriginMap
      });

      const record = {
        hash: curHash,
        yosysJson: elab.yosysJson,
        analysis,
        projectRoot: elab.projectRoot,
        projectFiles: elab.projectFiles,
        stubOriginMap: elab.stubOriginMap || new Map(),
        isVhdl: elab.isVhdl
      };

      if (this._cache.size >= this._maxCache) {
        const oldestKey = this._cache.keys().next().value;
        this._cache.delete(oldestKey);
      }
      this._cache.set(key, record);
      this._emitUpdate(absFile);
      return record;
    })();

    this._inFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      this._inFlight.delete(key);
    }
  }

  /**
   * Resolve the source file for a submodule type across both SV/Verilog and VHDL
   * (enabling VHDL -> SV/Verilog and SV/Verilog -> VHDL boundary resolution).
   */
  _resolveModuleFile(moduleType, currentRecord, hdlIndex) {
    if (!moduleType) return null;
    const clean = cleanCellType(moduleType);
    const lower = clean.toLowerCase();

    // 1. Check VHDL blackbox origin map (SV -> VHDL)
    if (currentRecord && currentRecord.stubOriginMap) {
      const origin = currentRecord.stubOriginMap.get(moduleType) || currentRecord.stubOriginMap.get(clean);
      if (origin && origin.file) return { file: origin.file, language: 'vhdl' };
    }

    // 2. Check HdlProjectIndex (covers both SV/Verilog modules and VHDL entities)
    if (hdlIndex && typeof hdlIndex.getAllSymbols === 'function') {
      const syms = hdlIndex.getAllSymbols();
      for (const s of syms) {
        if (s.kind !== 'module' && s.kind !== 'entity') continue;
        if (s.name.toLowerCase() === lower || vhdlEntityNameFromModule(clean).toLowerCase() === s.name.toLowerCase()) {
          return { file: path.resolve(s.file), language: s.isVhdl ? 'vhdl' : 'sv', exactName: s.name };
        }
      }
    }

    // 3. Check project files for VHDL entity
    if (currentRecord && currentRecord.projectFiles) {
      const def = findVhdlEntityDefSrc(vhdlEntityNameFromModule(clean), currentRecord.projectFiles);
      if (def) return { file: def.file, language: 'vhdl', exactName: vhdlEntityNameFromModule(clean) };
    }
    return null;
  }

  /**
   * Find parent modules/entities in the workspace that instantiate `childModName`.
   */
  _findParentUnits(childModName, childFile, hdlIndex) {
    const parents = [];
    if (!hdlIndex || typeof hdlIndex.getAllSymbols !== 'function') return parents;
    const targetLow = String(childModName || '').toLowerCase();
    const seen = new Set();

    for (const s of hdlIndex.getAllSymbols()) {
      if (s.kind !== 'instance' || !s.targetType) continue;
      if (s.targetType.toLowerCase() !== targetLow) continue;
      const parentFile = path.resolve(s.file);
      if (childFile && parentFile === path.resolve(childFile)) continue;
      const parentMod = s.container || extractModuleName(parentFile);
      const key = `${parentFile}::${parentMod.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      parents.push({
        file: parentFile,
        moduleName: parentMod,
        isVhdl: Boolean(s.isVhdl || isVhdlFile(parentFile))
      });
    }
    return parents;
  }

  /**
   * Trace all writers (drivers) and readers (loads) of `signalName` in `(filePath, modName)`.
   *
   * Options:
   *  - `scope`: `'recursive'` (default) | `'module'`
   *  - `maxDepth`: number (default 8)
   *  - `hdlIndex`: optional HdlProjectIndex for cross-file & mixed-language lookup
   *  - `env`: toolchain/languageStandards/toolArgs/logger/extraVhdlFiles/searchFiles
   */
  async traceSignal({ filePath, moduleName, signalName, scope = 'recursive', maxDepth = 8, hdlIndex = null, env = {} }) {
    const absFile = path.resolve(filePath);
    const modName = moduleName || extractModuleName(absFile);
    const record = await this.ensureModuleAnalyzed(absFile, modName, env);
    if (!record || !record.analysis) {
      throw new Error(`Could not analyze module '${modName}' in ${path.basename(absFile)}.`);
    }

    const sig = record.analysis.signals.get(signalName) || record.analysis.signalsByLower.get(String(signalName || '').toLowerCase());
    if (!sig) {
      return {
        moduleName: record.analysis.moduleName,
        file: absFile,
        language: record.analysis.language,
        signalName,
        width: 1,
        isPort: false,
        portDirection: null,
        scope,
        writers: [],
        readers: [],
        summary: { writerDirect: 0, writerLeaf: 0, readerDirect: 0, readerLeaf: 0, crossLanguageHops: 0 },
        notFoundInNetlist: true
      };
    }

    const cloneEndpoint = (ep) => ({ ...ep, children: [] });
    const writers = sig.writers.map(cloneEndpoint);
    const readers = sig.readers.map(cloneEndpoint);

    if (scope === 'recursive' && maxDepth > 0) {
      const visited = new Set([`${record.analysis.moduleName.toLowerCase()}::${sig.name.toLowerCase()}`]);

      const expandDownward = async (endpoints, role, parentRecord, depth) => {
        if (depth >= maxDepth) return;
        for (const ep of endpoints) {
          if (ep.kind !== 'submodule' || !ep.targetModuleType || !ep.portName) continue;

          // Resolve child target (inline in same Yosys JSON OR separate file / other language)
          const inlineSub = resolveModuleEntry(parentRecord.yosysJson, ep.rawTargetModuleType || ep.targetModuleType);
          const resolvedTarget = this._resolveModuleFile(ep.targetModuleType, parentRecord, hdlIndex);

          // Determine if crossing a language boundary
          const parentLang = parentRecord.isVhdl ? 'vhdl' : 'sv';
          const targetLang = (resolvedTarget && resolvedTarget.language) || ep.targetLanguage || parentLang;
          if (parentLang !== targetLang) {
            ep.crossLanguage = `${parentLang}->${targetLang}`;
            ep.targetLanguage = targetLang;
            if (!ep.detail.includes('→')) {
              ep.detail = `${ep.detail} [${parentLang === 'sv' ? 'SV → VHDL' : 'VHDL → SV'}]`;
            }
          }
          if (resolvedTarget && resolvedTarget.file && !ep.targetFile) {
            ep.targetFile = resolvedTarget.file;
          }

          const visitKey = `${ep.targetModuleType.toLowerCase()}::${ep.portName.toLowerCase()}::${role}`;
          if (visited.has(visitKey)) continue;
          visited.add(visitKey);

          let childAnalysis = null;
          let childRecord = null;

          // If same language AND already elaborated inside parentRecord.yosysJson (with cells/netnames), use it directly!
          const hasInlineBody = inlineSub && inlineSub.mod && Object.keys(inlineSub.mod.cells || {}).length > 0 && !ep.crossLanguage;
          if (hasInlineBody) {
            childAnalysis = analyzeYosysModuleSignals(parentRecord.yosysJson, inlineSub.name, {
              projectRoot: parentRecord.projectRoot,
              projectFiles: parentRecord.projectFiles,
              targetFile: ep.targetFile || parentRecord.analysis.moduleFile,
              isVhdl: parentRecord.isVhdl,
              stubOriginMap: parentRecord.stubOriginMap
            });
            childRecord = { ...parentRecord, analysis: childAnalysis };
          } else if (ep.targetFile && fs.existsSync(ep.targetFile)) {
            // Cross-language boundary (SV -> VHDL via GHDL, or VHDL -> SV via Yosys) or separately compiled submodule!
            try {
              const targetModName = (resolvedTarget && resolvedTarget.exactName) || cleanCellType(ep.targetModuleType);
              childRecord = await this.ensureModuleAnalyzed(ep.targetFile, targetModName, env);
              childAnalysis = childRecord && childRecord.analysis;
            } catch (_) {
              childAnalysis = null;
            }
          }

          if (!childAnalysis) continue;
          const childSig = childAnalysis.signals.get(ep.portName) || childAnalysis.signalsByLower.get(ep.portName.toLowerCase());
          if (!childSig) continue;

          // Inside the child module:
          // - If we came through a writer (child's output port), follow the child's internal WRITERS of that port.
          // - If we came through a reader (child's input port), follow the child's internal READERS of that port.
          const rawNext = (role === 'writer' ? childSig.writers : childSig.readers)
            .filter(n => !(n.kind === 'port' && n.portName && n.portName.toLowerCase() === ep.portName.toLowerCase()));
          ep.children = rawNext.map(cloneEndpoint);
          if (ep.children.length > 0) {
            await expandDownward(ep.children, role, childRecord, depth + 1);
          }
        }
      };

      // 1. Expand downward into submodules (same language + SV<->VHDL)
      await expandDownward(writers, 'writer', record, 0);
      await expandDownward(readers, 'reader', record, 0);

      // 2. Expand upward into parent modules/entities if `sig` is a port of the current module
      if (sig.isPort && hdlIndex) {
        const parents = this._findParentUnits(record.analysis.moduleName, absFile, hdlIndex);
        for (const p of parents) {
          const conns = findParentConnectedSignal(p.file, record.analysis.moduleName, sig.name);
          if (!conns || conns.length === 0) continue;
          const childLang = record.isVhdl ? 'vhdl' : 'sv';
          const parentLang = p.isVhdl ? 'vhdl' : 'sv';
          const crossLang = childLang !== parentLang ? `${childLang}->${parentLang}` : null;

          let parentRecord = null;
          try {
            parentRecord = await this.ensureModuleAnalyzed(p.file, p.moduleName, env);
          } catch (_) {
            parentRecord = null;
          }

          for (const c of conns) {
            // If current port is input/inout, look for writers of `c.parentSignal` in parent
            if (sig.portDirection === 'input' || sig.portDirection === 'inout') {
              const hop = {
                role: 'writer',
                kind: 'parent_port',
                id: `parent:${p.moduleName}:${c.instanceName}:${c.parentSignal}:w`,
                label: `${p.moduleName}.${c.parentSignal} (parent)`,
                detail: `connected to ${c.instanceName}.${sig.name}${crossLang ? ` [${childLang === 'sv' ? 'SV → VHDL' : 'VHDL → SV'}]` : ''}`,
                moduleName: p.moduleName,
                instanceName: c.instanceName,
                signalName: c.parentSignal,
                language: parentLang,
                crossLanguage: crossLang,
                bitWidth: sig.width,
                loc: c.loc,
                children: []
              };
              if (parentRecord && parentRecord.analysis) {
                const pSig = parentRecord.analysis.signals.get(c.parentSignal)
                  || parentRecord.analysis.signalsByLower.get(c.parentSignal.toLowerCase());
                if (pSig) {
                  hop.children = pSig.writers
                    .filter(w => !(w.kind === 'submodule' && w.instanceName === c.instanceName))
                    .map(cloneEndpoint);
                  await expandDownward(hop.children, 'writer', parentRecord, 1);
                }
              }
              writers.push(hop);
            }

            // If current port is output/inout, look for readers of `c.parentSignal` in parent
            if (sig.portDirection === 'output' || sig.portDirection === 'inout') {
              const hop = {
                role: 'reader',
                kind: 'parent_port',
                id: `parent:${p.moduleName}:${c.instanceName}:${c.parentSignal}:r`,
                label: `${p.moduleName}.${c.parentSignal} (parent)`,
                detail: `connected from ${c.instanceName}.${sig.name}${crossLang ? ` [${childLang === 'sv' ? 'SV → VHDL' : 'VHDL → SV'}]` : ''}`,
                moduleName: p.moduleName,
                instanceName: c.instanceName,
                signalName: c.parentSignal,
                language: parentLang,
                crossLanguage: crossLang,
                bitWidth: sig.width,
                loc: c.loc,
                children: []
              };
              if (parentRecord && parentRecord.analysis) {
                const pSig = parentRecord.analysis.signals.get(c.parentSignal)
                  || parentRecord.analysis.signalsByLower.get(c.parentSignal.toLowerCase());
                if (pSig) {
                  hop.children = pSig.readers
                    .filter(r => !(r.kind === 'submodule' && r.instanceName === c.instanceName))
                    .map(cloneEndpoint);
                  await expandDownward(hop.children, 'reader', parentRecord, 1);
                }
              }
              readers.push(hop);
            }
          }
        }
      }
    }

    const wSum = summarizeTraceTree(writers);
    const rSum = summarizeTraceTree(readers);

    return {
      moduleName: record.analysis.moduleName,
      file: absFile,
      language: record.analysis.language,
      signalName: sig.name,
      width: sig.width,
      isPort: sig.isPort,
      portDirection: sig.portDirection,
      loc: sig.loc,
      scope,
      writers,
      readers,
      summary: {
        writerDirect: wSum.directCount,
        writerLeaf: wSum.leafCount,
        readerDirect: rSum.directCount,
        readerLeaf: rSum.leafCount,
        crossLanguageHops: wSum.crossLanguageHops + rSum.crossLanguageHops
      }
    };
  }
}

module.exports = {
  cleanCellType,
  describePrimitiveCell,
  scanSourceReadersWriters,
  findParentConnectedSignal,
  analyzeYosysModuleSignals,
  elaborateModuleNetlistJson,
  summarizeTraceTree,
  flattenTraceNodes,
  SignalTraceManager
};
