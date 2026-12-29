'use strict';

const path = require('path');

const TCL_EXTS = new Set(['.tcl', '.tk', '.do', '.sdc']);
const XDC_EXTS = new Set(['.xdc']);

function isTclFile(filePath) {
  if (!filePath) return false;
  return TCL_EXTS.has(path.extname(filePath).toLowerCase());
}

function isXdcFile(filePath) {
  if (!filePath) return false;
  return XDC_EXTS.has(path.extname(filePath).toLowerCase());
}

function isTclOrXdcFile(filePath) {
  return isTclFile(filePath) || isXdcFile(filePath);
}

/**
 * Mask TCL/XDC `#` comments and double-quoted strings while preserving exact
 * line breaks and character positions for 1:1 line/column indexing.
 */
function maskTclComments(text) {
  const chars = text.split('');
  const n = chars.length;
  let i = 0;
  let atCmdStart = true;

  while (i < n) {
    const ch = chars[i];
    if (ch === '\n') {
      atCmdStart = true;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === ';') {
      atCmdStart = true;
      i++;
      continue;
    }
    if (ch === '#' && atCmdStart) {
      while (i < n && chars[i] !== '\n') {
        chars[i] = ' ';
        i++;
      }
      continue;
    }
    atCmdStart = false;
    if (ch === '"') {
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
    if (ch === '\\' && i + 1 < n) {
      i += 2;
      continue;
    }
    i++;
  }
  return chars.join('');
}

function extractLeadingHashComment(rawLines, lineIdx) {
  const out = [];
  for (let l = lineIdx - 1; l >= Math.max(0, lineIdx - 6); l--) {
    const trimmed = rawLines[l].trim();
    if (trimmed.startsWith('#')) {
      const cleaned = trimmed.replace(/^#+\s*/, '').replace(/^[-=*#\s]+/, '').trim();
      if (cleaned) out.unshift(cleaned);
    } else if (trimmed === '') {
      if (out.length > 0) break;
    } else {
      break;
    }
  }
  return out.join('\n');
}

function findMatchingBraceLine(maskedLines, startLine) {
  let depth = 0;
  const firstLine = maskedLines[startLine] || '';
  for (let c = 0; c < firstLine.length; c++) {
    if (firstLine[c] === '\\') { c++; continue; }
    if (firstLine[c] === '{') depth++;
    else if (firstLine[c] === '}') depth--;
  }
  if (depth <= 0) return startLine;
  for (let i = startLine + 1; i < maskedLines.length; i++) {
    const line = maskedLines[i];
    for (let c = 0; c < line.length; c++) {
      if (line[c] === '\\') { c++; continue; }
      if (line[c] === '{') {
        depth++;
      } else if (line[c] === '}') {
        depth--;
        if (depth <= 0) return i;
      }
    }
  }
  return startLine;
}

/**
 * Parse a TCL, SDC, DO, or Vivado XDC file into symbols (`proc`, `namespace`,
 * `set`/`variable`, `create_clock`, `create_generated_clock`, `create_pblock`)
 * for Document Outline, Workspace Symbols, Go to Definition, Hover, and Rename.
 */
function parseTclXdcFile(filePath, rawText) {
  const isXdc = isXdcFile(filePath);
  const masked = maskTclComments(rawText);
  const rawLines = rawText.split(/\r?\n/);
  const lines = masked.split(/\r?\n/);

  const symbols = [];
  const instantiations = [];
  const seenVars = new Set();

  const pushSym = (name, kind, line, col, detail, container = '', extra = {}) => {
    if (!name) return;
    symbols.push({
      name,
      kind,
      file: filePath,
      line,
      col: Math.max(0, col),
      endLine: extra.endLine !== undefined ? extra.endLine : line,
      detail: detail || '',
      container,
      doc: extractLeadingHashComment(rawLines, line),
      isVhdl: false,
      isTcl: !isXdc,
      isXdc,
      ...extra
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    // 1. proc <name> {<args>} { ... }
    let m = line.match(/^\s*proc\s+([A-Za-z_:][A-Za-z0-9_:]*)\s+/);
    if (m) {
      const name = m[1];
      const col = line.indexOf(name, line.indexOf('proc') + 4);
      const endLine = findMatchingBraceLine(lines, i);
      pushSym(name, 'function', i, col, rawLines[i].trim().slice(0, 140), '', { endLine });
      continue;
    }

    // 2. namespace eval <name> { ... }
    m = line.match(/^\s*namespace\s+eval\s+([A-Za-z_:][A-Za-z0-9_:]*)\b/);
    if (m) {
      const name = m[1];
      const col = line.indexOf(name, line.indexOf('eval') + 4);
      const endLine = findMatchingBraceLine(lines, i);
      pushSym(name, 'package', i, col, rawLines[i].trim().slice(0, 140), '', { endLine });
      continue;
    }

    // 3. create_clock / create_generated_clock ... -name <clk_name>
    m = rawLines[i].match(/^\s*(create_clock|create_generated_clock)\b.*?-name\s+\{?([A-Za-z_][A-Za-z0-9_.:/-]*)\}?/);
    if (m && !rawLines[i].trim().startsWith('#')) {
      const clkName = m[2];
      const col = rawLines[i].indexOf(clkName, rawLines[i].indexOf('-name') + 5);
      pushSym(clkName, 'constant', i, col, rawLines[i].trim().slice(0, 160), '', { xdcKind: m[1] });
      continue;
    }

    // 4. create_pblock <name>
    m = rawLines[i].match(/^\s*create_pblock\s+\{?([A-Za-z_][A-Za-z0-9_.:/-]*)\}?/);
    if (m && !rawLines[i].trim().startsWith('#')) {
      const pbName = m[1];
      const col = rawLines[i].indexOf(pbName, rawLines[i].indexOf('create_pblock') + 13);
      pushSym(pbName, 'class', i, col, rawLines[i].trim().slice(0, 140), '', { xdcKind: 'create_pblock' });
      continue;
    }

    // 5. set <var> <val> / variable <var> <val>
    m = line.match(/^\s*(set|variable)\s+([A-Za-z_:][A-Za-z0-9_:]*)(?:\s+(.+))?$/);
    if (m) {
      const varName = m[2];
      if (!seenVars.has(varName)) {
        seenVars.add(varName);
        const col = line.indexOf(varName, line.indexOf(m[1]) + m[1].length);
        pushSym(varName, 'signal', i, col, rawLines[i].trim().slice(0, 140));
      }
      continue;
    }
  }

  return { symbols, instantiations };
}

/**
 * Pure-JS live syntax & constraint linter for TCL and XDC files (no external tool required).
 * Checks unbalanced `{}` / `[]`, unclosed double-quoted strings, and common XDC constraint errors.
 * Returns array of { startLine, startCol, endLine, endCol, message, severity, code }.
 */
function lintTclXdcText(text, { isXdc = false } = {}) {
  const diags = [];
  const rawLines = String(text || '').split(/\r?\n/);

  const braceStack = [];
  const bracketStack = [];

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const line = rawLines[lineIdx];
    const trimmed = line.trim();
    if (!trimmed) continue;

    let atCmdStart = true;
    let inQuote = false;
    let quoteStartCol = 0;

    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (inQuote) {
        if (ch === '\\' && c + 1 < line.length) { c++; continue; }
        if (ch === '"') { inQuote = false; }
        continue;
      }

      if (ch === ' ' || ch === '\t') continue;
      if (ch === ';') { atCmdStart = true; continue; }
      if (ch === '#' && atCmdStart) break; // rest of line is comment

      atCmdStart = false;

      if (ch === '\\' && c + 1 < line.length) { c++; continue; }

      if (ch === '"') {
        inQuote = true;
        quoteStartCol = c;
        continue;
      }
      if (ch === '{') {
        braceStack.push({ line: lineIdx, col: c });
      } else if (ch === '}') {
        if (braceStack.length === 0) {
          diags.push({
            startLine: lineIdx,
            startCol: c,
            endLine: lineIdx,
            endCol: c + 1,
            message: "Unmatched closing brace '}'",
            severity: 'error',
            code: 'unmatched-brace'
          });
        } else {
          braceStack.pop();
        }
      } else if (ch === '[') {
        bracketStack.push({ line: lineIdx, col: c });
        atCmdStart = true;
      } else if (ch === ']') {
        if (bracketStack.length === 0) {
          diags.push({
            startLine: lineIdx,
            startCol: c,
            endLine: lineIdx,
            endCol: c + 1,
            message: "Unmatched closing bracket ']'",
            severity: 'error',
            code: 'unmatched-bracket'
          });
        } else {
          bracketStack.pop();
        }
      }
    }

    if (inQuote && !trimmed.endsWith('\\')) {
      diags.push({
        startLine: lineIdx,
        startCol: quoteStartCol,
        endLine: lineIdx,
        endCol: line.length,
        message: 'Unclosed double-quoted string',
        severity: 'error',
        code: 'unclosed-string'
      });
    }

    // Command-level XDC / SDC checks (skip comments and line-continued commands)
    if (!trimmed.startsWith('#') && !trimmed.endsWith('\\')) {
      if (/^create_clock\b/.test(trimmed) && !/-period\b/.test(trimmed)) {
        const col = line.indexOf('create_clock');
        diags.push({
          startLine: lineIdx,
          startCol: col,
          endLine: lineIdx,
          endCol: col + 'create_clock'.length,
          message: 'create_clock is missing required -period <value> option',
          severity: 'warning',
          code: 'xdc-missing-period'
        });
      }
      if (/^set_(?:input|output)_delay\b/.test(trimmed) && !/-clock\b/.test(trimmed)) {
        const m = trimmed.match(/^(set_(?:input|output)_delay)\b/);
        const cmd = m[1];
        const col = line.indexOf(cmd);
        diags.push({
          startLine: lineIdx,
          startCol: col,
          endLine: lineIdx,
          endCol: col + cmd.length,
          message: `${cmd} is missing -clock <clock_name> option`,
          severity: 'warning',
          code: 'xdc-missing-clock'
        });
      }
      if (isXdc && /^set_property\b/.test(trimmed)) {
        // Basic check: `set_property` needs either `-dict {...} <objects>` or `<name> <value> <objects>`
        const hasDict = /-dict\b/.test(trimmed);
        const tokens = trimmed.replace(/\[[^\]]*\]/g, 'OBJ').replace(/\{[^}]*\}/g, 'DICT').split(/\s+/);
        if (!hasDict && tokens.length < 4) {
          const col = line.indexOf('set_property');
          diags.push({
            startLine: lineIdx,
            startCol: col,
            endLine: lineIdx,
            endCol: col + 'set_property'.length,
            message: 'set_property expects <property> <value> <objects> (or -dict {...} <objects>)',
            severity: 'warning',
            code: 'xdc-set-property-args'
          });
        }
      }
    }
  }

  for (const b of braceStack) {
    diags.push({
      startLine: b.line,
      startCol: b.col,
      endLine: b.line,
      endCol: b.col + 1,
      message: "Unclosed opening brace '{'",
      severity: 'error',
      code: 'unclosed-brace'
    });
  }
  for (const br of bracketStack) {
    diags.push({
      startLine: br.line,
      startCol: br.col,
      endLine: br.line,
      endCol: br.col + 1,
      message: "Unclosed opening bracket '['",
      severity: 'error',
      code: 'unclosed-bracket'
    });
  }

  return diags;
}

const TCL_XDC_DOCS = {
  create_clock: {
    signature: 'create_clock -period <ns> [-name <clock_name>] [-waveform {<rise> <fall>}] [-add] <source_objects>',
    summary: 'Defines a primary clock with the specified period (in ns) on a port, pin, or net.',
    example: 'create_clock -period 10.000 -name sys_clk [get_ports clk_i]'
  },
  create_generated_clock: {
    signature: 'create_generated_clock -name <name> -source <master_pin> [-divide_by <N> | -multiply_by <N>] <objects>',
    summary: 'Defines a generated clock derived from a master clock source (e.g. MMCM/PLL or clock divider).',
    example: 'create_generated_clock -name clk_div2 -source [get_ports clk_i] -divide_by 2 [get_pins u_div/Q]'
  },
  set_clock_groups: {
    signature: 'set_clock_groups [-asynchronous | -logically_exclusive | -physically_exclusive] -group <clks1> -group <clks2>',
    summary: 'Disables timing analysis between unrelated or mutually exclusive clock domains.',
    example: 'set_clock_groups -asynchronous -group [get_clocks clk_a] -group [get_clocks clk_b]'
  },
  set_clock_uncertainty: {
    signature: 'set_clock_uncertainty [-setup | -hold] [-from <clk>] [-to <clk>] <value> [<objects>]',
    summary: 'Specifies additional clock skew or jitter margin (in ns) for setup/hold timing analysis.',
    example: 'set_clock_uncertainty -setup 0.15 [get_clocks sys_clk]'
  },
  set_clock_latency: {
    signature: 'set_clock_latency [-source] [-min | -max] <delay> <clocks>',
    summary: 'Specifies source or network insertion latency for a clock.',
    example: 'set_clock_latency -source -max 1.2 [get_clocks sys_clk]'
  },
  set_input_delay: {
    signature: 'set_input_delay -clock <clock> [-max | -min] [-add_delay] <delay> <ports>',
    summary: 'Constrains external arrival delay at top-level input ports relative to a reference clock.',
    example: 'set_input_delay -clock sys_clk -max 2.5 [get_ports {data_in[*]}]'
  },
  set_output_delay: {
    signature: 'set_output_delay -clock <clock> [-max | -min] [-add_delay] <delay> <ports>',
    summary: 'Constrains external setup/hold requirements at top-level output ports relative to a reference clock.',
    example: 'set_output_delay -clock sys_clk -max 2.0 [get_ports {data_out[*]}]'
  },
  set_false_path: {
    signature: 'set_false_path [-setup | -hold] [-from <start>] [-through <mid>] [-to <end>]',
    summary: 'Exempts the specified timing paths from static timing analysis.',
    example: 'set_false_path -from [get_ports rst_n]'
  },
  set_multicycle_path: {
    signature: 'set_multicycle_path <multiplier> [-setup | -hold] [-start | -end] [-from <start>] [-to <end>]',
    summary: 'Relaxes setup or hold timing requirements to span multiple clock cycles.',
    example: 'set_multicycle_path 2 -setup -from [get_cells u_src/*] -to [get_cells u_dst/*]'
  },
  set_max_delay: {
    signature: 'set_max_delay <delay> [-datapath_only] [-from <start>] [-to <end>]',
    summary: 'Overrides the maximum allowed propagation delay on a path (use `-datapath_only` for CDC buses).',
    example: 'set_max_delay -datapath_only -from [get_cells src_reg*] -to [get_cells dst_reg*] 4.0'
  },
  set_min_delay: {
    signature: 'set_min_delay <delay> [-from <start>] [-to <end>]',
    summary: 'Overrides the minimum allowed propagation delay on a path.',
    example: 'set_min_delay 0.5 -from [get_ports rx_d] -to [get_cells u_rx/*]'
  },
  set_bus_skew: {
    signature: 'set_bus_skew -from <start> -to <end> <value>',
    summary: 'Constrains maximum bit-to-bit skew across a multi-bit asynchronous CDC bus.',
    example: 'set_bus_skew -from [get_cells src_ptr*] -to [get_cells dst_sync*] 3.0'
  },
  set_property: {
    signature: 'set_property <property> <value> <objects> | set_property -dict {<prop> <val> ...} <objects>',
    summary: 'Assigns physical, placement, I/O, or synthesis properties (e.g. PACKAGE_PIN, IOSTANDARD, ASYNC_REG) to design objects.',
    example: 'set_property -dict { PACKAGE_PIN E3 IOSTANDARD LVCMOS33 } [get_ports clk_i]'
  },
  get_ports: {
    signature: 'get_ports [-hierarchical] [-regexp] [-filter <expr>] <patterns>',
    summary: 'Returns top-level design port objects matching the given pattern(s).',
    example: 'get_ports {led[*]}'
  },
  get_pins: {
    signature: 'get_pins [-hierarchical] [-regexp] [-filter <expr>] <patterns>',
    summary: 'Returns cell pin objects matching the given pattern(s).',
    example: 'get_pins -hierarchical -filter {NAME =~ *clk_buf*/O}'
  },
  get_nets: {
    signature: 'get_nets [-hierarchical] [-regexp] [-filter <expr>] <patterns>',
    summary: 'Returns net objects matching the given pattern(s).',
    example: 'get_nets -hierarchical *rst_sync*'
  },
  get_cells: {
    signature: 'get_cells [-hierarchical] [-regexp] [-filter <expr>] <patterns>',
    summary: 'Returns cell/instance objects matching the given pattern(s).',
    example: 'get_cells -hierarchical -filter {IS_SEQUENTIAL == 1}'
  },
  get_clocks: {
    signature: 'get_clocks [-of_objects <objects>] [-include_generated_clocks] <patterns>',
    summary: 'Returns clock objects defined in the design.',
    example: 'get_clocks -of_objects [get_pins u_mmcm/CLKOUT0]'
  },
  create_pblock: {
    signature: 'create_pblock <name>',
    summary: 'Creates a physical floorplanning Pblock region.',
    example: 'create_pblock pblock_mac'
  },
  add_cells_to_pblock: {
    signature: 'add_cells_to_pblock <pblock> <cells>',
    summary: 'Assigns cells or hierarchical modules to a Pblock region.',
    example: 'add_cells_to_pblock [get_pblocks pblock_mac] [get_cells u_mac]'
  },
  resize_pblock: {
    signature: 'resize_pblock <pblock> -add {<ranges>}',
    summary: 'Sets or expands the physical slice/clock-region ranges of a Pblock.',
    example: 'resize_pblock [get_pblocks pblock_mac] -add {CLOCKREGION_X0Y0:CLOCKREGION_X0Y1}'
  },
  set_case_analysis: {
    signature: 'set_case_analysis <0|1|rising|falling> <objects>',
    summary: 'Propagates a constant logic value through a port or pin during static timing analysis.',
    example: 'set_case_analysis 0 [get_ports test_mode]'
  },
  set_disable_timing: {
    signature: 'set_disable_timing [-from <pin>] [-to <pin>] <objects>',
    summary: 'Disables specific timing arcs through a cell or port.',
    example: 'set_disable_timing -from S -to O [get_cells u_clk_mux]'
  },
  all_inputs: {
    signature: 'all_inputs [-no_clocks]',
    summary: 'Returns all input and inout ports in the current design.',
    example: 'set_input_delay -clock sys_clk 2.0 [all_inputs]'
  },
  all_outputs: {
    signature: 'all_outputs',
    summary: 'Returns all output and inout ports in the current design.',
    example: 'set_output_delay -clock sys_clk 2.0 [all_outputs]'
  },
  all_registers: {
    signature: 'all_registers [-clock <clk>] [-edge_triggered]',
    summary: 'Returns all sequential register cells in the current design.',
    example: 'all_registers -clock sys_clk'
  },
  proc: {
    signature: 'proc <name> {<args>} {<body>}',
    summary: 'Defines a reusable Tcl procedure.',
    example: 'proc add_rtl {dir} { add_files [glob -nocomplain $dir/*.sv] }'
  },
  set: {
    signature: 'set <varName> [<newValue>]',
    summary: 'Reads or assigns the value of a Tcl variable.',
    example: 'set top_module "mdp3_mbp_top"'
  },
  foreach: {
    signature: 'foreach <varList> <list> {<body>}',
    summary: 'Iterates over elements of one or more Tcl lists.',
    example: 'foreach f [glob rtl/*.sv] { read_verilog -sv $f }'
  },
  source: {
    signature: 'source <fileName>',
    summary: 'Reads and evaluates another Tcl script file in the current interpreter.',
    example: 'source scripts/common_settings.tcl'
  },
  synth_design: {
    signature: 'synth_design -top <module> -part <fpga_part> [options]',
    summary: 'Runs Vivado RTL synthesis in non-project Tcl mode.',
    example: 'synth_design -top top_module -part xcu250-figd2104-2L-e'
  },
  read_verilog: {
    signature: 'read_verilog [-sv] [-library <lib>] <files>',
    summary: 'Reads Verilog or SystemVerilog (`-sv`) source files into the Vivado/EDA in-memory design.',
    example: 'read_verilog -sv [glob rtl/*.sv]'
  },
  read_vhdl: {
    signature: 'read_vhdl [-vhdl2008] [-library <lib>] <files>',
    summary: 'Reads VHDL source files into the Vivado/EDA in-memory design.',
    example: 'read_vhdl -vhdl2008 [glob rtl/*.vhd]'
  },
  read_xdc: {
    signature: 'read_xdc <files>',
    summary: 'Reads Xilinx Design Constraints (`.xdc`) files into the in-memory design.',
    example: 'read_xdc constraints/timing.xdc'
  },
  report_timing_summary: {
    signature: 'report_timing_summary [-delay_type min_max] [-max_paths <N>] [-file <out.rpt>]',
    summary: 'Generates a static timing summary report (WNS, TNS, WHS, THS).',
    example: 'report_timing_summary -max_paths 10 -file reports/timing.rpt'
  },
  report_utilization: {
    signature: 'report_utilization [-hierarchical] [-file <out.rpt>]',
    summary: 'Generates a resource utilization report (LUT, FF, BRAM, URAM, DSP).',
    example: 'report_utilization -hierarchical -file reports/util.rpt'
  }
};

const XDC_COMMON_PROPERTIES = [
  'PACKAGE_PIN', 'IOSTANDARD', 'SLEW', 'DRIVE', 'PULLUP', 'PULLDOWN', 'DIFF_TERM',
  'IOB', 'LOC', 'BEL', 'MARK_DEBUG', 'ASYNC_REG', 'DONT_TOUCH', 'KEEP_HIERARCHY',
  'CLOCK_DEDICATED_ROUTE', 'CFGBVS', 'CONFIG_VOLTAGE', 'RAM_STYLE', 'USE_DSP',
  'BITSTREAM.GENERAL.COMPRESS', 'BITSTREAM.CONFIG.SPI_BUSWIDTH'
];

module.exports = {
  TCL_EXTS,
  XDC_EXTS,
  isTclFile,
  isXdcFile,
  isTclOrXdcFile,
  maskTclComments,
  parseTclXdcFile,
  lintTclXdcText,
  TCL_XDC_DOCS,
  XDC_COMMON_PROPERTIES
};
