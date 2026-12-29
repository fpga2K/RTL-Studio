'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  isTclFile,
  isXdcFile,
  isTclOrXdcFile,
  maskTclComments,
  parseTclXdcFile,
  lintTclXdcText,
  TCL_XDC_DOCS,
  XDC_COMMON_PROPERTIES
} = require('../src/tclXdcSupport');
const { HdlProjectIndex, isHdlFile } = require('../src/hdlIndex');

test('TCL and XDC file detection handles standard extensions case-insensitively', () => {
  assert.equal(isTclFile('/proj/build.tcl'), true);
  assert.equal(isTclFile('/proj/timing.SDC'), true);
  assert.equal(isTclFile('/proj/sim.do'), true);
  assert.equal(isTclFile('/proj/ui.tk'), true);
  assert.equal(isTclFile('/proj/pins.xdc'), false);

  assert.equal(isXdcFile('/proj/pins.xdc'), true);
  assert.equal(isXdcFile('/proj/TIMING.XDC'), true);
  assert.equal(isXdcFile('/proj/build.tcl'), false);

  assert.equal(isTclOrXdcFile('/proj/build.tcl'), true);
  assert.equal(isTclOrXdcFile('/proj/pins.xdc'), true);
  assert.equal(isTclOrXdcFile('/proj/top.sv'), false);

  assert.equal(isHdlFile('/proj/build.tcl'), true);
  assert.equal(isHdlFile('/proj/pins.xdc'), true);
});

test('maskTclComments blanks # comments and quoted strings while preserving line count', () => {
  const src = [
    '# Header comment with set fake 1',
    'set top_mod "hello # not comment"',
    'proc run_build {part} { ; # inline comment',
    '    puts "done"',
    '}'
  ].join('\n');
  const masked = maskTclComments(src);
  assert.equal(masked.split('\n').length, src.split('\n').length);
  assert.equal(masked.includes('fake'), false);
  assert.equal(masked.includes('inline comment'), false);
  assert.equal(masked.includes('hello'), false);
  assert.ok(masked.includes('set top_mod'));
  assert.ok(masked.includes('proc run_build'));
});

test('parseTclXdcFile extracts proc, namespace, set variables, clocks, and pblocks', () => {
  const tclSrc = [
    '# Build helper',
    'namespace eval fpga_flow {',
    '    set target_part xcu250-figd2104-2L-e',
    '    proc synth_top {top} {',
    '        synth_design -top $top -part $target_part',
    '    }',
    '}'
  ].join('\n');
  const tclParsed = parseTclXdcFile('/proj/build.tcl', tclSrc);
  const tclNames = tclParsed.symbols.map(s => `${s.kind}:${s.name}`);
  assert.ok(tclNames.includes('package:fpga_flow'));
  assert.ok(tclNames.includes('signal:target_part'));
  assert.ok(tclNames.includes('function:synth_top'));
  const procSym = tclParsed.symbols.find(s => s.name === 'synth_top');
  assert.equal(procSym.line, 3);
  assert.equal(procSym.endLine, 5);
  assert.equal(procSym.isTcl, true);
  assert.equal(procSym.isXdc, false);

  const xdcSrc = [
    '# Primary 100 MHz clock',
    'create_clock -period 10.000 -name sys_clk [get_ports clk_i]',
    'create_generated_clock -name clk_div2 -source [get_ports clk_i] -divide_by 2 [get_pins u_div/Q]',
    'create_pblock pblock_mac',
    'set_property -dict { PACKAGE_PIN E3 IOSTANDARD LVCMOS33 } [get_ports clk_i]'
  ].join('\n');
  const xdcParsed = parseTclXdcFile('/proj/top.xdc', xdcSrc);
  const xdcNames = xdcParsed.symbols.map(s => `${s.kind}:${s.name}`);
  assert.ok(xdcNames.includes('constant:sys_clk'));
  assert.ok(xdcNames.includes('constant:clk_div2'));
  assert.ok(xdcNames.includes('class:pblock_mac'));
  const clkSym = xdcParsed.symbols.find(s => s.name === 'sys_clk');
  assert.equal(clkSym.isXdc, true);
  assert.match(clkSym.doc, /Primary 100 MHz clock/);
});

test('HdlProjectIndex indexes .tcl and .xdc files and supports definition & reference lookup', () => {
  const idx = new HdlProjectIndex();
  idx.indexFileText('/proj/flow.tcl', [
    'proc build_rtl {} {',
    '    puts "building"',
    '}',
    'build_rtl'
  ].join('\n'));
  idx.indexFileText('/proj/top.xdc', [
    'create_clock -period 8.0 -name core_clk [get_ports clk]',
    'set_input_delay -clock core_clk -max 1.5 [get_ports din]'
  ].join('\n'));

  const procDefs = idx.findDefinitions('build_rtl', { currentFile: '/proj/flow.tcl' });
  assert.equal(procDefs.length, 1);
  assert.equal(procDefs[0].kind, 'function');

  const clkDefs = idx.findDefinitions('core_clk', { currentFile: '/proj/top.xdc' });
  assert.equal(clkDefs.length, 1);
  assert.equal(clkDefs[0].isXdc, true);

  const clkRefs = idx.findReferences('core_clk');
  assert.equal(clkRefs.length, 2);
});

test('lintTclXdcText catches unbalanced braces/brackets, unclosed strings, and missing XDC options', () => {
  const cleanXdc = [
    '# Valid constraints',
    'create_clock -period 10.0 -name sys_clk [get_ports clk]',
    'set_input_delay -clock sys_clk -max 2.0 [get_ports {din[*]}]',
    'set_property -dict { PACKAGE_PIN E3 IOSTANDARD LVCMOS33 } [get_ports clk]'
  ].join('\n');
  assert.deepEqual(lintTclXdcText(cleanXdc, { isXdc: true }), []);

  const brokenXdc = [
    'create_clock -name sys_clk [get_ports clk]',
    'set_input_delay -max 2.0 [get_ports din]',
    'set_property PACKAGE_PIN [get_ports clk]',
    'set bad "unterminated string',
    'proc foo {x} {',
    '    puts [get_ports clk'
  ].join('\n');
  const issues = lintTclXdcText(brokenXdc, { isXdc: true });
  const codes = new Set(issues.map(i => i.code));
  assert.ok(codes.has('xdc-missing-period'));
  assert.ok(codes.has('xdc-missing-clock'));
  assert.ok(codes.has('xdc-set-property-args'));
  assert.ok(codes.has('unclosed-string'));
  assert.ok(codes.has('unclosed-brace'));
  assert.ok(codes.has('unclosed-bracket'));
});

test('HdlDiagnosticsManager routes .tcl and .xdc to _lintTclXdc and never invokes slang or ghdl', () => {
  const Module = require('module');
  const origResolve = Module._resolveFilename;
  const published = new Map();
  const fakeVscode = {
    Uri: { file: (p) => ({ scheme: 'file', fsPath: p, toString: () => `file://${p}` }) },
    Range: class { constructor(sl, sc, el, ec) { this.start = { line: sl, character: sc }; this.end = { line: el, character: ec }; } },
    Diagnostic: class { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } },
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri, diags) => published.set(uri.fsPath, diags),
        delete: (uri) => published.delete(uri.fsPath),
        clear: () => published.clear(),
        dispose: () => {}
      })
    }
  };
  Module._resolveFilename = function (request, ...rest) {
    if (request === 'vscode') return 'vscode';
    return origResolve.call(this, request, ...rest);
  };
  require.cache['vscode'] = { id: 'vscode', filename: 'vscode', loaded: true, exports: fakeVscode };
  delete require.cache[require.resolve('../src/hdlDiagnostics')];
  try {
    const { HdlDiagnosticsManager } = require('../src/hdlDiagnostics');
    const mgr = new HdlDiagnosticsManager(() => '');
    let svCalled = 0;
    let vhdlCalled = 0;
    let dslxCalled = 0;
    mgr._lintSv = () => { svCalled += 1; };
    mgr._lintVhdl = () => { vhdlCalled += 1; };
    mgr._lintDslx = () => { dslxCalled += 1; };

    mgr.lintFile('/tmp/constraints.xdc', { unsavedText: 'create_clock -name clk [get_ports clk]\n' });
    assert.equal(svCalled, 0);
    assert.equal(vhdlCalled, 0);
    assert.equal(dslxCalled, 0);
    const xdcDiags = published.get('/tmp/constraints.xdc') || [];
    assert.equal(xdcDiags.length, 1);
    assert.equal(xdcDiags[0].source, 'RTL Studio (xdc)');

    mgr.lintFile('/tmp/build.tcl', { unsavedText: 'proc a {} {\n  puts "ok"\n}\n' });
    assert.equal((published.get('/tmp/build.tcl') || []).length, 0);
    mgr.dispose();
  } finally {
    Module._resolveFilename = origResolve;
    delete require.cache['vscode'];
    delete require.cache[require.resolve('../src/hdlDiagnostics')];
  }
});

test('package.json, grammars, and language-configuration-tcl.json are valid for v0.12.8', () => {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.12.8');

  const langs = pkg.contributes.languages;
  const tclLang = langs.find(l => l.id === 'tcl');
  const xdcLang = langs.find(l => l.id === 'xdc');
  assert.ok(tclLang, 'tcl language must be registered');
  assert.ok(xdcLang, 'xdc language must be registered');
  assert.ok(tclLang.extensions.includes('.tcl'));
  assert.ok(tclLang.extensions.includes('.sdc'));
  assert.ok(xdcLang.extensions.includes('.xdc'));

  const grammars = pkg.contributes.grammars;
  assert.ok(grammars.some(g => g.language === 'tcl' && g.scopeName === 'source.tcl'));
  assert.ok(grammars.some(g => g.language === 'xdc' && g.scopeName === 'source.xdc'));

  // Validate JSON syntax of grammars and language config
  const tclGrammar = JSON.parse(fs.readFileSync(path.join(root, 'syntaxes', 'tcl.tmLanguage.json'), 'utf8'));
  const xdcGrammar = JSON.parse(fs.readFileSync(path.join(root, 'syntaxes', 'xdc.tmLanguage.json'), 'utf8'));
  const tclConfig = JSON.parse(fs.readFileSync(path.join(root, 'language-configuration-tcl.json'), 'utf8'));
  assert.equal(tclGrammar.scopeName, 'source.tcl');
  assert.equal(xdcGrammar.scopeName, 'source.xdc');
  assert.equal(tclConfig.comments.lineComment, '#');
  assert.ok(Object.keys(TCL_XDC_DOCS).length >= 30);
  assert.ok(XDC_COMMON_PROPERTIES.includes('PACKAGE_PIN'));
});
