'use strict';

/**
 * Pure (no `vscode` import) language support for:
 *  - Xilinx ISE User Constraints Files (`.ucf`)
 *  - Vivado / Vitis HLS C/C++ hardware kernels (`.hls`, `.hlscpp`, `.hlsh`,
 *    `.hls.cpp`/`.hls.hpp`/`.hls.c`/`.hls.h`, and content-aware `.cpp`/`.hpp`/`.c`/`.h`)
 */

const fs = require('fs');
const path = require('path');
const { maskCComments } = require('./pipelinecSupport');

const UCF_EXTS = new Set(['.ucf']);
const HLS_DEDICATED_EXTS = new Set(['.hls', '.hlscpp', '.hlsh']);
const HLS_COMPOUND_RE = /\.hls\.(?:cpp|hpp|cc|hh|cxx|hxx|c|h)$/i;
const HLS_SHARED_EXTS = new Set(['.cpp', '.hpp', '.cc', '.hh', '.cxx', '.hxx', '.c', '.h']);

const HLS_MARKER_RE = /#\s*pragma\s+HLS\b|#\s*include\s*["<](?:ap_int\.h|ap_fixed\.h|ap_axi_sdata\.h|ap_shift_reg\.h|ap_utils\.h|hls_stream\.h|hls_math\.h|hls_vector\.h|hls_task\.h|hls_burst_maxi\.h|hls_streamofblocks\.h|hls_fft\.h|hls_fir\.h|hls_linear_algebra\.h|hls_dsp\.h|etc\/autopilot_ssdm_op\.h)[>"]|\bhls::(?:stream|vector|axis|burst_maxi|task|stream_of_blocks)\b|\bap_(?:u?int|u?fixed|float|axis|axiu)\s*</;

const HLS_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break',
  'continue', 'return', 'struct', 'class', 'enum', 'union', 'typedef', 'using',
  'namespace', 'template', 'typename', 'static', 'const', 'constexpr', 'volatile',
  'extern', 'inline', 'void', 'sizeof', 'int', 'unsigned', 'signed', 'char',
  'short', 'long', 'float', 'double', 'bool', 'true', 'false', 'auto', 'public',
  'private', 'protected', 'virtual', 'override', 'final', 'new', 'delete'
]);

const HLS_VALID_DIRECTIVES = new Set([
  'PIPELINE', 'UNROLL', 'INTERFACE', 'DATAFLOW', 'ARRAY_PARTITION', 'ARRAY_RESHAPE',
  'ARRAY_MAP', 'INLINE', 'LATENCY', 'LOOP_TRIPCOUNT', 'LOOP_FLATTEN', 'LOOP_MERGE',
  'DEPENDENCE', 'STREAM', 'BIND_STORAGE', 'BIND_OP', 'ALLOCATION', 'DISAGGREGATE',
  'AGGREGATE', 'STABLE', 'RESET', 'PROTOCOL', 'OCCURRENCE', 'EXPRESSION_BALANCE',
  'TOP', 'FUNCTION_INSTANTIATE', 'CACHE', 'PERFORMANCE', 'SHARED', 'ALIAS',
  'CLOCK', 'RESOURCE', 'DATA_PACK', 'LOOP_UNROLL'
]);

const HLS_DEPRECATED_DIRECTIVES = {
  RESOURCE: 'BIND_STORAGE or BIND_OP',
  DATA_PACK: 'AGGREGATE'
};

const HLS_INTERFACE_MODES = new Set([
  'm_axi', 's_axilite', 'axis', 'ap_fifo', 'ap_memory', 'bram', 'ap_none',
  'ap_vld', 'ap_ovld', 'ap_ack', 'ap_hs', 'ap_stable', 'ap_ctrl_hs',
  'ap_ctrl_chain', 'ap_ctrl_none'
]);

function isUcfFile(filePath) {
  if (!filePath) return false;
  return UCF_EXTS.has(path.extname(String(filePath)).toLowerCase());
}

function isDedicatedHlsExt(filePath) {
  if (!filePath) return false;
  const s = String(filePath);
  if (HLS_COMPOUND_RE.test(s)) return true;
  return HLS_DEDICATED_EXTS.has(path.extname(s).toLowerCase());
}

function isVivadoHlsContent(text) {
  if (!text || typeof text !== 'string') return false;
  return HLS_MARKER_RE.test(text);
}

function isVivadoHlsFile(filePath, text) {
  if (!filePath) return false;
  if (isDedicatedHlsExt(filePath)) return true;
  const ext = path.extname(String(filePath)).toLowerCase();
  if (!HLS_SHARED_EXTS.has(ext)) return false;

  let content = typeof text === 'string' ? text : '';
  if (!content && fs.existsSync(filePath)) {
    try {
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.alloc(16384);
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
        content = buf.toString('utf8', 0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    } catch (_) {
      return false;
    }
  }
  return isVivadoHlsContent(content);
}

/**
 * Mask UCF `#`, `//`, and `/* ... *\/` comments and double-quoted strings while
 * preserving exact line breaks and character positions.
 */
function maskUcfComments(text) {
  const chars = String(text || '').split('');
  const n = chars.length;
  let i = 0;
  while (i < n) {
    if (chars[i] === '/' && chars[i + 1] === '*') {
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i += 2;
      while (i < n && !(chars[i] === '*' && chars[i + 1] === '/')) {
        if (chars[i] !== '\n') chars[i] = ' ';
        i++;
      }
      if (i < n) {
        chars[i] = ' ';
        chars[i + 1] = ' ';
        i += 2;
      }
      continue;
    }
    if (chars[i] === '#' || (chars[i] === '/' && chars[i + 1] === '/')) {
      while (i < n && chars[i] !== '\n') {
        chars[i] = ' ';
        i++;
      }
      continue;
    }
    if (chars[i] === '"') {
      chars[i] = ' ';
      i++;
      while (i < n && chars[i] !== '"') {
        if (chars[i] === '\\' && i + 1 < n) {
          if (chars[i] !== '\n') chars[i] = ' ';
          if (chars[i + 1] !== '\n') chars[i + 1] = ' ';
          i += 2;
          continue;
        }
        if (chars[i] !== '\n') chars[i] = ' ';
        i++;
      }
      if (i < n) {
        chars[i] = ' ';
        i++;
      }
      continue;
    }
    i++;
  }
  return chars.join('');
}

function extractLeadingComment(rawLines, lineIdx, prefixes) {
  const out = [];
  for (let l = lineIdx - 1; l >= Math.max(0, lineIdx - 6); l--) {
    const trimmed = rawLines[l].trim();
    const matchPref = prefixes.find(p => trimmed.startsWith(p));
    if (matchPref) {
      const cleaned = trimmed.slice(matchPref.length).replace(/^[-=*#\s]+/, '').trim();
      if (cleaned) out.unshift(cleaned);
    } else if (trimmed === '' || trimmed.startsWith('#pragma')) {
      if (out.length > 0 && trimmed === '') break;
    } else {
      break;
    }
  }
  return out.join('\n');
}

/**
 * Parse a Xilinx ISE `.ucf` file into symbols (`TIMESPEC`, `TIMEGRP`, `AREA_GROUP`, `NET`).
 */
function parseUcfFile(filePath, rawText) {
  const masked = maskUcfComments(rawText);
  const rawLines = String(rawText || '').split(/\r?\n/);
  const lines = masked.split(/\r?\n/);

  const symbols = [];
  const instantiations = [];
  const seenNets = new Set();

  const pushSym = (name, kind, line, col, detail, extra = {}) => {
    if (!name) return;
    symbols.push({
      name,
      kind,
      file: filePath,
      line,
      col: Math.max(0, col),
      endLine: line,
      detail: detail || '',
      container: '',
      doc: extractLeadingComment(rawLines, line, ['#', '//']),
      isVhdl: false,
      isUcf: true,
      ...extra
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = rawLines[i];
    const trimmedMask = lines[i].trim();
    if (!trimmedMask) continue;

    // 1. TIMESPEC "TS_clk" = PERIOD ... or TIMESPEC TS_clk = ...
    let m = raw.match(/^\s*TIMESPEC\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=/i);
    if (m) {
      const name = m[1];
      const col = raw.indexOf(name);
      pushSym(name, 'constant', i, col, raw.trim().slice(0, 160), { ucfKind: 'TIMESPEC' });
      continue;
    }

    // 2. TIMEGRP "grp_name" = ... or TIMEGRP grp_name = ...
    m = raw.match(/^\s*TIMEGRP\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=/i);
    if (m) {
      const name = m[1];
      const col = raw.indexOf(name);
      pushSym(name, 'class', i, col, raw.trim().slice(0, 160), { ucfKind: 'TIMEGRP' });
      continue;
    }

    // 3. AREA_GROUP "pblock_name" ...
    m = raw.match(/^\s*AREA_GROUP\s+"([^"]+)"/i);
    if (m) {
      const name = m[1];
      const col = raw.indexOf(name);
      pushSym(name, 'class', i, col, raw.trim().slice(0, 160), { ucfKind: 'AREA_GROUP' });
      continue;
    }

    // 4. NET "sig_name" LOC = ... (deduplicated per net name)
    m = raw.match(/^\s*NET\s+"([^"]+)"/i);
    if (m) {
      const netName = m[1];
      if (!seenNets.has(netName)) {
        seenNets.add(netName);
        const col = raw.indexOf(netName);
        pushSym(netName, 'signal', i, col, raw.trim().slice(0, 160), { ucfKind: 'NET' });
      }
      continue;
    }
  }

  return { symbols, instantiations };
}

/**
 * Pure-JS live syntax & constraint linter for Xilinx ISE `.ucf` files.
 */
function lintUcfText(text) {
  const diags = [];
  const rawLines = String(text || '').split(/\r?\n/);

  let inBlockComment = false;
  let blockCommentStartLine = 0;
  let blockCommentStartCol = 0;
  let stmtBuffer = '';
  let stmtStartLine = -1;

  const checkStatement = (stmt, lineIdx, rawLine) => {
    const s = stmt.trim();
    if (!s) return;

    // TIMESPEC checks
    if (/^TIMESPEC\b/i.test(s)) {
      if (!/=/.test(s)) {
        const col = Math.max(0, rawLine.search(/\S/));
        diags.push({
          startLine: lineIdx,
          startCol: col,
          endLine: lineIdx,
          endCol: col + 8,
          message: 'TIMESPEC constraint is missing "=" assignment',
          severity: 'error',
          code: 'ucf-timespec-no-equals'
        });
      } else {
        const m = s.match(/^TIMESPEC\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=/i);
        if (m && !/^TS_/i.test(m[1])) {
          const col = Math.max(0, rawLine.indexOf(m[1]));
          diags.push({
            startLine: lineIdx,
            startCol: col,
            endLine: lineIdx,
            endCol: col + m[1].length,
            message: `TIMESPEC identifier "${m[1]}" should begin with "TS_"`,
            severity: 'warning',
            code: 'ucf-timespec-prefix'
          });
        }
      }
    }

    // OFFSET checks
    if (/^OFFSET\b/i.test(s)) {
      if (!/\b(IN|OUT)\b/i.test(s) || !/\b(BEFORE|AFTER)\b/i.test(s)) {
        const col = Math.max(0, rawLine.search(/\S/));
        diags.push({
          startLine: lineIdx,
          startCol: col,
          endLine: lineIdx,
          endCol: col + 6,
          message: 'OFFSET constraint requires IN/OUT and BEFORE/AFTER clauses',
          severity: 'warning',
          code: 'ucf-offset-syntax'
        });
      }
    }
  };

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const line = rawLines[lineIdx];
    let code = '';
    let inQuote = false;
    let quoteStartCol = 0;

    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (inBlockComment) {
        if (ch === '*' && line[c + 1] === '/') {
          inBlockComment = false;
          c++;
        }
        continue;
      }
      if (inQuote) {
        code += ch;
        if (ch === '\\' && c + 1 < line.length) { code += line[c + 1]; c++; continue; }
        if (ch === '"') inQuote = false;
        continue;
      }
      if (ch === '/' && line[c + 1] === '*') {
        inBlockComment = true;
        blockCommentStartLine = lineIdx;
        blockCommentStartCol = c;
        c++;
        continue;
      }
      if (ch === '#' || (ch === '/' && line[c + 1] === '/')) {
        break;
      }
      if (ch === '"') {
        inQuote = true;
        quoteStartCol = c;
      }
      code += ch;
    }

    if (inQuote) {
      diags.push({
        startLine: lineIdx,
        startCol: quoteStartCol,
        endLine: lineIdx,
        endCol: line.length,
        message: 'Unclosed double-quoted string in UCF constraint',
        severity: 'error',
        code: 'ucf-unclosed-string'
      });
    }

    const trimmedCode = code.trim();
    if (!trimmedCode) continue;

    // If a new UCF top-level directive starts while a previous statement never ended with ';'
    const startsDirective = /^(?:NET|INST|PIN|TIMEGRP|TIMESPEC|AREA_GROUP|CONFIG|OFFSET)\b/i.test(trimmedCode);
    if (stmtBuffer && startsDirective) {
      const prevLine = rawLines[stmtStartLine] || '';
      diags.push({
        startLine: stmtStartLine,
        startCol: Math.max(0, prevLine.length - 1),
        endLine: stmtStartLine,
        endCol: prevLine.length,
        message: 'Missing trailing semicolon ";" on UCF constraint',
        severity: 'error',
        code: 'ucf-missing-semicolon'
      });
      checkStatement(stmtBuffer, stmtStartLine, prevLine);
      stmtBuffer = '';
      stmtStartLine = -1;
    }

    if (!stmtBuffer) stmtStartLine = lineIdx;
    stmtBuffer = stmtBuffer ? `${stmtBuffer} ${trimmedCode}` : trimmedCode;

    if (trimmedCode.endsWith(';')) {
      checkStatement(stmtBuffer, stmtStartLine, rawLines[stmtStartLine] || line);
      stmtBuffer = '';
      stmtStartLine = -1;
    }
  }

  if (stmtBuffer && stmtStartLine >= 0) {
    const prevLine = rawLines[stmtStartLine] || '';
    diags.push({
      startLine: stmtStartLine,
      startCol: Math.max(0, prevLine.length - 1),
      endLine: stmtStartLine,
      endCol: prevLine.length,
      message: 'Missing trailing semicolon ";" on UCF constraint',
      severity: 'error',
      code: 'ucf-missing-semicolon'
    });
    checkStatement(stmtBuffer, stmtStartLine, prevLine);
  }

  if (inBlockComment) {
    diags.push({
      startLine: blockCommentStartLine,
      startCol: blockCommentStartCol,
      endLine: blockCommentStartLine,
      endCol: blockCommentStartCol + 2,
      message: 'Unclosed block comment "/*"',
      severity: 'error',
      code: 'ucf-unclosed-comment'
    });
  }

  return diags;
}

function parseHlsParams(paramStr) {
  const ports = [];
  const trimmed = String(paramStr || '').trim();
  if (!trimmed || trimmed === 'void') return ports;
  // Split on top-level commas (respecting template angle brackets `ap_uint<32>`, `hls::stream<ap_axiu<64,0,0,0>>`)
  let angleDepth = 0;
  let parenDepth = 0;
  let cur = '';
  const parts = [];
  for (const ch of trimmed) {
    if (ch === '<') angleDepth++;
    else if (ch === '>') angleDepth = Math.max(0, angleDepth - 1);
    else if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    if (ch === ',' && angleDepth === 0 && parenDepth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);

  for (const raw of parts) {
    const p = raw.replace(/=[^,]*$/, '').trim();
    if (!p) continue;
    const m = p.match(/([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\])*\s*$/);
    if (m && !HLS_KEYWORDS.has(m[1])) {
      ports.push({ name: m[1], direction: 'in', type: p.slice(0, m.index).trim() });
    }
  }
  return ports;
}

/**
 * Parse a Vivado / Vitis HLS C/C++ file into symbols (`#define`, `struct`/`typedef`,
 * functions, `hls::stream` signals, and call hierarchy).
 */
function parseVivadoHlsFile(filePath, rawText) {
  const masked = maskCComments(rawText);
  const rawLines = String(rawText || '').split(/\r?\n/);
  const lines = masked.split(/\r?\n/);

  const symbols = [];
  const instantiations = [];
  const funcDefs = new Set();
  const fnBodies = [];

  let currentFn = null;
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const raw = rawLines[i];
    const trimmed = line.trim();

    // #define MACRO
    let m = raw.match(/^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)(.*)$/);
    if (m) {
      symbols.push({
        name: m[1],
        kind: 'macro',
        file: filePath,
        line: i,
        col: raw.indexOf(m[1]),
        endLine: i,
        detail: `#define ${m[1]}${m[2].trim() ? ' ' + m[2].trim().slice(0, 80) : ''}`,
        container: '',
        doc: extractLeadingComment(rawLines, i, ['//']),
        isVhdl: false,
        isVivadoHls: true
      });
      continue;
    }

    if (!trimmed) continue;

    // Record #pragma HLS directives on the active function
    if (currentFn && /^\s*#\s*pragma\s+HLS\s+([A-Za-z_][A-Za-z0-9_]*)/i.test(raw)) {
      const pm = raw.match(/^\s*#\s*pragma\s+HLS\s+([A-Za-z_][A-Za-z0-9_]*)/i);
      if (pm && currentFn.sym.hlsPragmas) {
        const dir = pm[1].toUpperCase();
        if (!currentFn.sym.hlsPragmas.includes(dir)) currentFn.sym.hlsPragmas.push(dir);
      }
      continue;
    }

    // struct / class declaration at top level
    if (braceDepth === 0) {
      m = line.match(/^\s*(?:typedef\s+)?(struct|class)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\{|:)/);
      if (m && !HLS_KEYWORDS.has(m[2])) {
        symbols.push({
          name: m[2],
          kind: 'typedef',
          file: filePath,
          line: i,
          col: line.indexOf(m[2]),
          endLine: i,
          detail: raw.trim().slice(0, 120),
          container: '',
          doc: extractLeadingComment(rawLines, i, ['//']),
          isVhdl: false,
          isVivadoHls: true
        });
      }
      // typedef closing `} name_t;`
      m = line.match(/^\s*\}\s*([A-Za-z_][A-Za-z0-9_]*)\s*;/);
      if (m) {
        symbols.push({
          name: m[1],
          kind: 'typedef',
          file: filePath,
          line: i,
          col: line.indexOf(m[1]),
          endLine: i,
          detail: `typedef ${m[1]}`,
          container: '',
          doc: extractLeadingComment(rawLines, i, ['//']),
          isVhdl: false,
          isVivadoHls: true
        });
      }
      // using / typedef alias: `typedef ap_uint<32> word_t;` or `using word_t = ap_uint<32>;`
      m = line.match(/^\s*using\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/);
      if (m && !HLS_KEYWORDS.has(m[1])) {
        symbols.push({
          name: m[1],
          kind: 'typedef',
          file: filePath,
          line: i,
          col: line.indexOf(m[1]),
          endLine: i,
          detail: raw.trim().slice(0, 120),
          container: '',
          doc: extractLeadingComment(rawLines, i, ['//']),
          isVhdl: false,
          isVivadoHls: true
        });
      } else {
        m = line.match(/^\s*typedef\s+(?!struct\b|class\b|enum\b|union\b).*?\b([A-Za-z_][A-Za-z0-9_]*)\s*;/);
        if (m && !HLS_KEYWORDS.has(m[1])) {
          symbols.push({
            name: m[1],
            kind: 'typedef',
            file: filePath,
            line: i,
            col: line.lastIndexOf(m[1]),
            endLine: i,
            detail: raw.trim().slice(0, 120),
            container: '',
            doc: extractLeadingComment(rawLines, i, ['//']),
            isVhdl: false,
            isVivadoHls: true
          });
        }
      }

      // Top-level C/C++ function definition
      const fnMatch = line.match(/^\s*(?:(?:static|inline|extern\s+"C"|volatile|constexpr)\s+)*([A-Za-z_][A-Za-z0-9_:<>,\s*&]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:const\s*)?(\{)?\s*$/);
      if (fnMatch && !HLS_KEYWORDS.has(fnMatch[2])) {
        const retType = fnMatch[1].trim();
        const fnName = fnMatch[2];
        const paramsStr = fnMatch[3];
        const hasOpenBrace = Boolean(fnMatch[4]) || (i + 1 < lines.length && /^\s*\{/.test(lines[i + 1]));
        if (hasOpenBrace && !retType.startsWith('return') && !retType.startsWith('typedef') && !retType.startsWith('namespace')) {
          const ports = parseHlsParams(paramsStr);
          const sym = {
            name: fnName,
            kind: 'function',
            file: filePath,
            line: i,
            col: line.indexOf(fnName),
            endLine: i,
            detail: raw.trim().slice(0, 140),
            container: '',
            doc: extractLeadingComment(rawLines, i, ['//']),
            isVhdl: false,
            isVivadoHls: true,
            hlsPragmas: [],
            ports,
            params: []
          };
          symbols.push(sym);
          funcDefs.add(fnName);
          for (const p of ports) {
            symbols.push({
              name: p.name,
              kind: 'port',
              file: filePath,
              line: i,
              col: Math.max(0, line.indexOf(p.name)),
              endLine: i,
              detail: `${p.type || 'auto'} ${p.name}`,
              container: fnName,
              direction: p.direction,
              isVhdl: false,
              isVivadoHls: true
            });
          }
          currentFn = { name: fnName, sym, startLine: i };
        }
      }
    } else if (currentFn) {
      // hls::stream<...> var_name;
      m = line.match(/^\s*(?:static\s+)?hls::stream\s*<[^>]+>\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (m && !HLS_KEYWORDS.has(m[1])) {
        symbols.push({
          name: m[1],
          kind: 'signal',
          file: filePath,
          line: i,
          col: line.indexOf(m[1]),
          endLine: i,
          detail: raw.trim().slice(0, 120),
          container: currentFn.name,
          dataType: 'hls::stream',
          isVhdl: false,
          isVivadoHls: true
        });
      }
    }

    const opens = (line.match(/\{/g) || []).length;
    const closes = (line.match(/\}/g) || []).length;
    braceDepth = Math.max(0, braceDepth + opens - closes);
    if (currentFn && braceDepth === 0 && (opens > 0 || closes > 0)) {
      currentFn.sym.endLine = i;
      fnBodies.push({ name: currentFn.name, startLine: currentFn.startLine, endLine: i });
      currentFn = null;
    }
  }

  // Pass 2: discover helper function calls inside function bodies
  for (const body of fnBodies) {
    const seenCalls = new Set();
    for (let l = body.startLine + 1; l <= body.endLine; l++) {
      const callRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
      let cm;
      while ((cm = callRe.exec(lines[l])) !== null) {
        const callee = cm[1];
        if (callee === body.name || HLS_KEYWORDS.has(callee)) continue;
        if (funcDefs.has(callee) && !seenCalls.has(callee)) {
          seenCalls.add(callee);
          instantiations.push({
            parent: body.name,
            parentFile: filePath,
            childType: callee,
            instName: callee,
            line: l,
            col: cm.index
          });
        }
      }
    }
  }

  return { symbols, instantiations };
}

/**
 * Pure-JS live syntax & `#pragma HLS` linter for Vivado / Vitis HLS C/C++ files.
 */
function lintVivadoHlsText(text) {
  const diags = [];
  const rawLines = String(text || '').split(/\r?\n/);
  const masked = maskCComments(text);
  const maskedLines = masked.split(/\r?\n/);

  // 1. Check unbalanced braces & parentheses on comment/string-masked text
  const braceStack = [];
  const parenStack = [];
  for (let lineIdx = 0; lineIdx < maskedLines.length; lineIdx++) {
    const line = maskedLines[lineIdx];
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === '{') {
        braceStack.push({ line: lineIdx, col: c });
      } else if (ch === '}') {
        if (braceStack.length === 0) {
          diags.push({
            startLine: lineIdx, startCol: c, endLine: lineIdx, endCol: c + 1,
            message: "Unmatched closing brace '}'",
            severity: 'error', code: 'hls-unmatched-brace'
          });
        } else {
          braceStack.pop();
        }
      } else if (ch === '(') {
        parenStack.push({ line: lineIdx, col: c });
      } else if (ch === ')') {
        if (parenStack.length === 0) {
          diags.push({
            startLine: lineIdx, startCol: c, endLine: lineIdx, endCol: c + 1,
            message: "Unmatched closing parenthesis ')'",
            severity: 'error', code: 'hls-unmatched-paren'
          });
        } else {
          parenStack.pop();
        }
      }
    }
  }
  for (const b of braceStack) {
    diags.push({
      startLine: b.line, startCol: b.col, endLine: b.line, endCol: b.col + 1,
      message: "Unclosed opening brace '{'",
      severity: 'error', code: 'hls-unclosed-brace'
    });
  }
  for (const p of parenStack) {
    diags.push({
      startLine: p.line, startCol: p.col, endLine: p.line, endCol: p.col + 1,
      message: "Unclosed opening parenthesis '('",
      severity: 'error', code: 'hls-unclosed-paren'
    });
  }

  // 2. Validate `#pragma HLS ...` directives and common option errors
  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const raw = rawLines[lineIdx];
    const m = raw.match(/^\s*#\s*pragma\s+HLS\s+([A-Za-z_][A-Za-z0-9_]*)(.*)$/i);
    if (!m) continue;
    const directive = m[1].toUpperCase();
    const rest = (m[2] || '').trim();
    const dirCol = raw.indexOf(m[1]);

    if (!HLS_VALID_DIRECTIVES.has(directive)) {
      diags.push({
        startLine: lineIdx,
        startCol: dirCol,
        endLine: lineIdx,
        endCol: dirCol + m[1].length,
        message: `Unknown Vivado/Vitis HLS pragma directive "${m[1]}"`,
        severity: 'warning',
        code: 'hls-unknown-pragma'
      });
      continue;
    }

    if (HLS_DEPRECATED_DIRECTIVES[directive]) {
      diags.push({
        startLine: lineIdx,
        startCol: dirCol,
        endLine: lineIdx,
        endCol: dirCol + m[1].length,
        message: `#pragma HLS ${directive} is deprecated in Vitis HLS; prefer ${HLS_DEPRECATED_DIRECTIVES[directive]}`,
        severity: 'warning',
        code: 'hls-deprecated-pragma'
      });
    }

    if (directive === 'INTERFACE') {
      if (!/\bport\s*=/i.test(rest)) {
        diags.push({
          startLine: lineIdx,
          startCol: dirCol,
          endLine: lineIdx,
          endCol: dirCol + m[1].length,
          message: '#pragma HLS INTERFACE is missing required port=<name> argument',
          severity: 'warning',
          code: 'hls-interface-missing-port'
        });
      }
      const modeM = rest.match(/\bmode\s*=\s*([A-Za-z0-9_]+)/i);
      if (modeM && !HLS_INTERFACE_MODES.has(modeM[1].toLowerCase())) {
        const mCol = raw.indexOf(modeM[1]);
        diags.push({
          startLine: lineIdx,
          startCol: mCol,
          endLine: lineIdx,
          endCol: mCol + modeM[1].length,
          message: `Unrecognized HLS INTERFACE mode "${modeM[1]}"`,
          severity: 'warning',
          code: 'hls-interface-invalid-mode'
        });
      }
    }

    if (directive === 'ARRAY_PARTITION' && !/\bvariable\s*=/i.test(rest)) {
      diags.push({
        startLine: lineIdx,
        startCol: dirCol,
        endLine: lineIdx,
        endCol: dirCol + m[1].length,
        message: '#pragma HLS ARRAY_PARTITION is missing required variable=<name> argument',
        severity: 'warning',
        code: 'hls-array-partition-missing-var'
      });
    }

    if (directive === 'PIPELINE') {
      const iiM = rest.match(/\bII\s*=\s*(-?\d+)/i);
      if (iiM && parseInt(iiM[1], 10) <= 0) {
        const iiCol = raw.indexOf(iiM[0]);
        diags.push({
          startLine: lineIdx,
          startCol: iiCol,
          endLine: lineIdx,
          endCol: iiCol + iiM[0].length,
          message: `PIPELINE initiation interval must be >= 1 (got ${iiM[1]})`,
          severity: 'error',
          code: 'hls-pipeline-invalid-ii'
        });
      }
    }
  }

  return diags;
}

const UCF_DOCS = {
  NET: {
    signature: 'NET "<net_name>" <attribute> = <value> [| <attribute> = <value>];',
    summary: 'Applies physical, I/O, or timing constraints to a top-level port or internal net in Xilinx ISE.',
    example: 'NET "clk_i" LOC = "E3" | IOSTANDARD = LVCMOS33;'
  },
  INST: {
    signature: 'INST "<instance_name>" <attribute> = <value>;',
    summary: 'Applies placement, timing, or synthesis constraints to a specific cell or module instance.',
    example: 'INST "u_mmcm" LOC = MMCME2_ADV_X0Y0;'
  },
  TIMESPEC: {
    signature: 'TIMESPEC "TS_<name>" = PERIOD "<tnm_group>" <period> [HIGH <50%>] | FROM "<src>" TO "<dst>" <delay> [DATAPATHONLY];',
    summary: 'Defines a timing specification (clock period, multi-cycle path, max delay, or false path TIG).',
    example: 'TIMESPEC "TS_sys_clk" = PERIOD "sys_clk" 10 ns HIGH 50%;'
  },
  TIMEGRP: {
    signature: 'TIMEGRP "<group_name>" = <elements_or_groups>;',
    summary: 'Groups registers, RAMs, DSPs, pads, or existing TNM groups for use in TIMESPEC constraints.',
    example: 'TIMEGRP "fast_regs" = FFS("u_pipe/*");'
  },
  OFFSET: {
    signature: 'OFFSET = {IN | OUT} <time> [VALID <time>] {BEFORE | AFTER} "<clk_net>" [RISING | FALLING];',
    summary: 'Specifies external input setup/hold or output clock-to-pad timing relative to a clock.',
    example: 'OFFSET = IN 2.5 ns VALID 5.0 ns BEFORE "clk_i" RISING;'
  },
  TNM_NET: {
    signature: 'NET "<clock_net>" TNM_NET = "<group_name>";',
    summary: 'Tags all synchronous elements driven by a clock net into a Timing Name (TNM) group for a PERIOD TIMESPEC.',
    example: 'NET "clk_i" TNM_NET = "sys_clk";'
  },
  TNM: {
    signature: 'NET "<net>" TNM = "<group_name>";',
    summary: 'Assigns a Timing Name (TNM) group to synchronous elements directly attached to a net or instance.',
    example: 'INST "u_mac/*" TNM = "mac_cells";'
  },
  TIG: {
    signature: 'TIMESPEC "TS_ign" = FROM "<src>" TO "<dst>" TIG; | NET "<net>" TIG;',
    summary: 'Timing Ignore — exempts a net or clock-domain crossing path from static timing analysis.',
    example: 'NET "rst_n" TIG;'
  },
  DATAPATHONLY: {
    signature: 'TIMESPEC "TS_cdc" = FROM "<src>" TO "<dst>" <delay> DATAPATHONLY;',
    summary: 'Constrains only the combinational datapath delay between two groups, ignoring clock skew (used for CDC).',
    example: 'TIMESPEC "TS_cdc" = FROM "clk_a_grp" TO "clk_b_grp" 4 ns DATAPATHONLY;'
  },
  LOC: {
    signature: 'LOC = "<pin_or_site>"',
    summary: 'Assigns a top-level port to a package pin or an instance to a physical FPGA site.',
    example: 'NET "led<0>" LOC = "H17" | IOSTANDARD = LVCMOS33;'
  },
  IOSTANDARD: {
    signature: 'IOSTANDARD = <standard>',
    summary: 'Sets the electrical I/O standard for a pin (e.g. LVCMOS33, LVCMOS18, LVDS_25, SSTL15).',
    example: 'NET "uart_tx" LOC = "D4" | IOSTANDARD = LVCMOS33;'
  },
  AREA_GROUP: {
    signature: 'AREA_GROUP "<name>" RANGE = <slice_or_clockregion_range>;',
    summary: 'Defines a physical floorplanning region and assigns instances to it.',
    example: 'AREA_GROUP "pblock_core" RANGE = SLICE_X0Y0:SLICE_X31Y31;'
  },
  CLOCK_DEDICATED_ROUTE: {
    signature: 'NET "<clk_net>" CLOCK_DEDICATED_ROUTE = FALSE;',
    summary: 'Controls whether ISE enforces dedicated clock-capable routing from a clock pin to a BUFG/MMCM.',
    example: 'NET "ext_clk" CLOCK_DEDICATED_ROUTE = FALSE;'
  },
  DIFF_TERM: {
    signature: 'DIFF_TERM = TRUE | FALSE',
    summary: 'Enables the internal 100-ohm differential termination resistor on LVDS inputs.',
    example: 'NET "rx_p" IOSTANDARD = LVDS_25 | DIFF_TERM = TRUE;'
  },
  SLEW: {
    signature: 'SLEW = FAST | SLOW | QUIETIO',
    summary: 'Sets the output driver slew rate.',
    example: 'NET "spi_sck" IOSTANDARD = LVCMOS33 | SLEW = FAST;'
  },
  DRIVE: {
    signature: 'DRIVE = <2|4|6|8|12|16|24>',
    summary: 'Sets the output current drive strength in milliamps (mA).',
    example: 'NET "data_out<0>" IOSTANDARD = LVCMOS33 | DRIVE = 12;'
  },
  IOB: {
    signature: 'IOB = TRUE | FALSE | FORCE',
    summary: 'Forces or prevents packing a flip-flop into the I/O Block (IOB) register.',
    example: 'INST "tx_reg*" IOB = TRUE;'
  },
  MAXDELAY: {
    signature: 'NET "<net>" MAXDELAY = <time>;',
    summary: 'Constrains the maximum routing delay on a specific net.',
    example: 'NET "sync_net" MAXDELAY = 2 ns;'
  }
};

const UCF_IOSTANDARDS = [
  'LVCMOS33', 'LVCMOS25', 'LVCMOS18', 'LVCMOS15', 'LVCMOS12', 'LVTTL',
  'LVDS_25', 'LVDS_33', 'SSTL15', 'SSTL18_I', 'SSTL18_II', 'DIFF_SSTL15',
  'HSTL_I', 'HSTL_II', 'TMDS_33'
];

const HLS_PRAGMA_DOCS = {
  PIPELINE: {
    signature: '#pragma HLS PIPELINE II=<N> [rewind] [style=stp|frp|flp]',
    summary: 'Pipelining directive that overlaps loop iterations or function calls to achieve the target Initiation Interval (`II`).',
    example: '#pragma HLS PIPELINE II=1'
  },
  UNROLL: {
    signature: '#pragma HLS UNROLL [factor=<N>] [skip_exit_check] [off]',
    summary: 'Unrolls a loop completely or by a specified `factor` to create parallel hardware instances.',
    example: '#pragma HLS UNROLL factor=4'
  },
  INTERFACE: {
    signature: '#pragma HLS INTERFACE mode=<mode> port=<arg> [bundle=<name>] [depth=<N>] [offset=slave|direct]',
    summary: 'Specifies the RTL port protocol (`m_axi`, `s_axilite`, `axis`, `ap_fifo`, `ap_memory`, `ap_none`, `ap_ctrl_hs`, `ap_ctrl_none`) for a top-level argument or `return`.',
    example: '#pragma HLS INTERFACE mode=m_axi port=in_buf bundle=gmem0 offset=slave depth=1024'
  },
  DATAFLOW: {
    signature: '#pragma HLS DATAFLOW',
    summary: 'Enables task-level pipelining so consecutive functions and loops execute concurrently via FIFO/PIPO channels.',
    example: '#pragma HLS DATAFLOW'
  },
  ARRAY_PARTITION: {
    signature: '#pragma HLS ARRAY_PARTITION variable=<arr> type=<complete|cyclic|block> [factor=<N>] [dim=<D>]',
    summary: 'Splits an array into smaller RAMs or individual registers to increase concurrent read/write memory bandwidth.',
    example: '#pragma HLS ARRAY_PARTITION variable=weights complete dim=1'
  },
  ARRAY_RESHAPE: {
    signature: '#pragma HLS ARRAY_RESHAPE variable=<arr> type=<complete|cyclic|block> [factor=<N>] [dim=<D>]',
    summary: 'Combines array partitioning with vertical word-widening into a single wider RAM to save BRAMs while boosting bandwidth.',
    example: '#pragma HLS ARRAY_RESHAPE variable=buf cyclic factor=4 dim=1'
  },
  INLINE: {
    signature: '#pragma HLS INLINE [recursive | off]',
    summary: 'Removes a function hierarchy boundary (or prevents auto-inlining with `off`) to allow cross-function optimization.',
    example: '#pragma HLS INLINE off'
  },
  LATENCY: {
    signature: '#pragma HLS LATENCY [min=<N>] [max=<N>]',
    summary: 'Constrains the minimum and/or maximum clock-cycle latency of a function, loop, or region.',
    example: '#pragma HLS LATENCY min=1 max=4'
  },
  LOOP_TRIPCOUNT: {
    signature: '#pragma HLS LOOP_TRIPCOUNT min=<N> max=<N> [avg=<N>]',
    summary: 'Supplies variable-bound loop iteration counts for accurate latency estimation in HLS synthesis reports (no effect on RTL).',
    example: '#pragma HLS LOOP_TRIPCOUNT min=16 max=256 avg=64'
  },
  DEPENDENCE: {
    signature: '#pragma HLS DEPENDENCE variable=<arr> type=<inter|intra> [direction=<RAW|WAR|WAW>] dependent=<true|false>',
    summary: 'Overrides HLS loop-carried dependency analysis when you know memory accesses do not alias.',
    example: '#pragma HLS DEPENDENCE variable=hist inter false'
  },
  STREAM: {
    signature: '#pragma HLS STREAM variable=<var> depth=<N> [type=fifo|pipo]',
    summary: 'Sets FIFO depth or channel type for an `hls::stream` or dataflow array.',
    example: '#pragma HLS STREAM variable=pkt_fifo depth=64'
  },
  BIND_STORAGE: {
    signature: '#pragma HLS BIND_STORAGE variable=<arr> type=<ram_1p|ram_2p|ram_s2p|ram_t2p|rom_1p|fifo> impl=<bram|uram|lutram|srl>',
    summary: 'Binds an array or stream to a specific FPGA memory primitive (BRAM, URAM, LUTRAM, SRL).',
    example: '#pragma HLS BIND_STORAGE variable=book type=ram_2p impl=uram'
  },
  BIND_OP: {
    signature: '#pragma HLS BIND_OP variable=<var> op=<add|sub|mul|fmul|fadd> impl=<dsp|fabric>',
    summary: 'Forces an arithmetic operation onto a DSP slice or LUT fabric.',
    example: '#pragma HLS BIND_OP variable=acc op=mul impl=dsp'
  },
  AGGREGATE: {
    signature: '#pragma HLS AGGREGATE variable=<struct_var> [compact=bit|byte|auto]',
    summary: 'Packs all fields of a struct into a single wide scalar bit-vector (replaces deprecated `DATA_PACK`).',
    example: '#pragma HLS AGGREGATE variable=order_pkt compact=bit'
  },
  DISAGGREGATE: {
    signature: '#pragma HLS DISAGGREGATE variable=<struct_var>',
    summary: 'Splits a struct variable or port into separate scalar RTL signals for each field.',
    example: '#pragma HLS DISAGGREGATE variable=cfg'
  },
  ap_uint: {
    signature: 'ap_uint<W>',
    summary: 'Vivado/Vitis HLS arbitrary-precision unsigned integer of exact bit-width `W` (`#include <ap_int.h>`).',
    example: 'ap_uint<24> price_ticks = 0;'
  },
  ap_int: {
    signature: 'ap_int<W>',
    summary: 'Vivado/Vitis HLS arbitrary-precision signed two\'s-complement integer of exact bit-width `W` (`#include <ap_int.h>`).',
    example: 'ap_int<18> signed_delta = -42;'
  },
  ap_fixed: {
    signature: 'ap_fixed<W, I [, Q, O, N]>',
    summary: 'Vivado/Vitis HLS signed fixed-point type with total width `W` and integer bits `I` (`#include <ap_fixed.h>`).',
    example: 'ap_fixed<16, 6> alpha = 0.25;'
  },
  ap_ufixed: {
    signature: 'ap_ufixed<W, I [, Q, O, N]>',
    summary: 'Vivado/Vitis HLS unsigned fixed-point type with total width `W` and integer bits `I` (`#include <ap_fixed.h>`).',
    example: 'ap_ufixed<16, 4> weight = 1.5;'
  },
  ap_axiu: {
    signature: 'ap_axiu<D, U, TI, TD>',
    summary: 'AXI4-Stream unsigned sideband packet struct (`data`, `keep`, `strb`, `user`, `last`, `id`, `dest`) from `<ap_axi_sdata.h>`.',
    example: 'hls::stream<ap_axiu<64, 0, 0, 0>>& s_axis_rx'
  },
  ap_axis: {
    signature: 'ap_axis<D, U, TI, TD>',
    summary: 'AXI4-Stream signed sideband packet struct from `<ap_axi_sdata.h>`.',
    example: 'hls::stream<ap_axis<32, 0, 0, 0>>& m_axis_tx'
  },
  stream: {
    signature: 'hls::stream<T> [name]',
    summary: 'Blocking/non-blocking FIFO stream channel (`read()`, `write()`, `read_nb()`, `write_nb()`, `empty()`, `full()`) from `<hls_stream.h>`.',
    example: 'hls::stream<ap_uint<64>> pkt_stream("pkt_stream");'
  }
};

module.exports = {
  UCF_EXTS,
  HLS_DEDICATED_EXTS,
  HLS_SHARED_EXTS,
  HLS_VALID_DIRECTIVES,
  isUcfFile,
  isDedicatedHlsExt,
  isVivadoHlsContent,
  isVivadoHlsFile,
  maskUcfComments,
  parseUcfFile,
  lintUcfText,
  parseVivadoHlsFile,
  lintVivadoHlsText,
  UCF_DOCS,
  UCF_IOSTANDARDS,
  HLS_PRAGMA_DOCS
};
