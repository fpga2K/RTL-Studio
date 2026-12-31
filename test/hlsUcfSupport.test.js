'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');

const {
  isUcfFile,
  isVivadoHlsFile,
  isVivadoHlsContent,
  maskUcfComments,
  parseUcfFile,
  lintUcfText,
  parseVivadoHlsFile,
  lintVivadoHlsText,
  UCF_DOCS,
  HLS_PRAGMA_DOCS
} = require('../src/hlsUcfSupport');
const { HdlProjectIndex, isHdlFile } = require('../src/hdlIndex');

test('UCF and Vivado HLS file detection handles dedicated and content-aware extensions', () => {
  assert.equal(isUcfFile('/proj/constraints/board.ucf'), true);
  assert.equal(isUcfFile('/proj/constraints/BOARD.UCF'), true);
  assert.equal(isUcfFile('/proj/constraints/board.xdc'), false);

  assert.equal(isVivadoHlsFile('/proj/hls/fir.hls'), true);
  assert.equal(isVivadoHlsFile('/proj/hls/fir.hlscpp'), true);
  assert.equal(isVivadoHlsFile('/proj/hls/fir.hls.cpp'), true);
  assert.equal(isVivadoHlsFile('/proj/hls/fir.hls.hpp'), true);

  // Content-aware detection on regular .cpp/.hpp files
  const hlsSrc = '#include <ap_int.h>\n#include <hls_stream.h>\nvoid kernel(hls::stream<ap_uint<32>>& in) {\n#pragma HLS PIPELINE II=1\n}\n';
  const plainCpp = '#include <vector>\nint main() { return 0; }\n';
  assert.equal(isVivadoHlsContent(hlsSrc), true);
  assert.equal(isVivadoHlsContent(plainCpp), false);
  assert.equal(isVivadoHlsFile('/proj/hls/kernel.cpp', hlsSrc), true);
  assert.equal(isVivadoHlsFile('/proj/hls/main.cpp', plainCpp), false);

  assert.equal(isHdlFile('/proj/constraints/board.ucf'), true);
  assert.equal(isHdlFile('/proj/hls/kernel.cpp', hlsSrc), true);
  assert.equal(isHdlFile('/proj/hls/main.cpp', plainCpp), false);
});

test('maskUcfComments blanks #, //, and /* */ comments while preserving lines', () => {
  const src = [
    '# Pin mapping',
    'NET "clk_i" LOC = "E3"; // clock pin',
    '/* multi-line',
    '   comment */',
    'TIMESPEC "TS_clk" = PERIOD "clk_i" 10 ns;'
  ].join('\n');
  const masked = maskUcfComments(src);
  assert.equal(masked.split('\n').length, src.split('\n').length);
  assert.ok(!masked.includes('Pin mapping'));
  assert.ok(!masked.includes('clock pin'));
  assert.ok(!masked.includes('multi-line'));
  assert.ok(masked.includes('TIMESPEC'));
});

test('parseUcfFile extracts TIMESPEC, TIMEGRP, AREA_GROUP, and deduplicated NET symbols', () => {
  const ucf = [
    '# System clock',
    'NET "clk_i" LOC = "E3" | IOSTANDARD = LVCMOS33;',
    'NET "clk_i" TNM_NET = "sys_clk";',
    'TIMESPEC "TS_sys_clk" = PERIOD "sys_clk" 10 ns HIGH 50%;',
    'TIMEGRP "fast_regs" = FFS("u_pipe/*");',
    'AREA_GROUP "pblock_core" RANGE = SLICE_X0Y0:SLICE_X31Y31;'
  ].join('\n');

  const parsed = parseUcfFile('/proj/top.ucf', ucf);
  const byName = new Map(parsed.symbols.map(s => [s.name, s]));
  assert.equal(byName.get('clk_i').kind, 'signal');
  assert.equal(byName.get('TS_sys_clk').kind, 'constant');
  assert.equal(byName.get('fast_regs').kind, 'class');
  assert.equal(byName.get('pblock_core').kind, 'class');
  assert.equal(parsed.symbols.filter(s => s.name === 'clk_i').length, 1);
  assert.ok(UCF_DOCS.TIMESPEC && UCF_DOCS.NET);
});

test('parseVivadoHlsFile extracts macros, structs, typedefs, functions, ports, hls::stream, and call hierarchy', () => {
  const hls = [
    '#include <ap_int.h>',
    '#include <hls_stream.h>',
    '#define DEPTH 64',
    'typedef ap_uint<32> word_t;',
    'struct OrderPkt {',
    '    word_t price;',
    '};',
    'word_t helper_add(word_t a, word_t b) {',
    '    return a + b;',
    '}',
    '// Top-level HLS kernel',
    'void book_kernel(hls::stream<word_t>& in_s, hls::stream<word_t>& out_s) {',
    '#pragma HLS INTERFACE mode=axis port=in_s',
    '#pragma HLS DATAFLOW',
    '    hls::stream<word_t> mid_fifo;',
    '    word_t v = in_s.read();',
    '    out_s.write(helper_add(v, 1));',
    '}'
  ].join('\n');

  const parsed = parseVivadoHlsFile('/proj/book_kernel.cpp', hls);
  const byName = new Map(parsed.symbols.map(s => [s.name, s]));
  assert.equal(byName.get('DEPTH').kind, 'macro');
  assert.equal(byName.get('word_t').kind, 'typedef');
  assert.equal(byName.get('OrderPkt').kind, 'typedef');
  assert.equal(byName.get('helper_add').kind, 'function');
  const topFn = byName.get('book_kernel');
  assert.equal(topFn.kind, 'function');
  assert.deepEqual(topFn.hlsPragmas, ['INTERFACE', 'DATAFLOW']);
  assert.equal(byName.get('in_s').kind, 'port');
  assert.equal(byName.get('mid_fifo').kind, 'signal');
  assert.ok(parsed.instantiations.some(i => i.parent === 'book_kernel' && i.childType === 'helper_add'));
  assert.ok(HLS_PRAGMA_DOCS.PIPELINE && HLS_PRAGMA_DOCS.ap_uint);
});

test('lintUcfText catches missing semicolons, unclosed strings/comments, and bad TIMESPEC/OFFSET', () => {
  const clean = [
    '# Clean UCF',
    'NET "clk_i" LOC = "E3" | IOSTANDARD = LVCMOS33;',
    'TIMESPEC "TS_clk" = PERIOD "clk_i" 10 ns HIGH 50%;',
    'OFFSET = IN 2.5 ns BEFORE "clk_i" RISING;'
  ].join('\n');
  assert.equal(lintUcfText(clean).length, 0);

  const broken = [
    'NET "clk_i" LOC = "E3"',
    'TIMESPEC "bad_name" = PERIOD "clk_i" 10 ns;',
    'TIMESPEC "TS_no_eq" PERIOD "clk_i" 10 ns;',
    'OFFSET = 2.5 ns "clk_i";',
    'NET "unclosed LOC = "A1";'
  ].join('\n');
  const codes = new Set(lintUcfText(broken).map(d => d.code));
  assert.ok(codes.has('ucf-missing-semicolon'));
  assert.ok(codes.has('ucf-timespec-prefix'));
  assert.ok(codes.has('ucf-timespec-no-equals'));
  assert.ok(codes.has('ucf-offset-syntax'));
  assert.ok(codes.has('ucf-unclosed-string'));
});

test('lintVivadoHlsText catches unknown/deprecated pragmas, invalid II, missing port/variable, and unbalanced braces', () => {
  const clean = [
    '#include <ap_int.h>',
    'void top(ap_uint<32> *a) {',
    '#pragma HLS INTERFACE mode=m_axi port=a bundle=gmem0',
    '#pragma HLS PIPELINE II=1',
    '}'
  ].join('\n');
  assert.equal(lintVivadoHlsText(clean).length, 0);

  const broken = [
    'void top(int a[16]) {',
    '#pragma HLS FOOBAR',
    '#pragma HLS RESOURCE variable=a core=RAM_2P_BRAM',
    '#pragma HLS INTERFACE mode=bogus_mode',
    '#pragma HLS ARRAY_PARTITION complete dim=1',
    '#pragma HLS PIPELINE II=0'
  ].join('\n');
  const codes = new Set(lintVivadoHlsText(broken).map(d => d.code));
  assert.ok(codes.has('hls-unknown-pragma'));
  assert.ok(codes.has('hls-deprecated-pragma'));
  assert.ok(codes.has('hls-interface-missing-port'));
  assert.ok(codes.has('hls-interface-invalid-mode'));
  assert.ok(codes.has('hls-array-partition-missing-var'));
  assert.ok(codes.has('hls-pipeline-invalid-ii'));
  assert.ok(codes.has('hls-unclosed-brace'));
});

test('HdlProjectIndex and HdlDiagnosticsManager route .ucf and Vivado HLS cleanly without slang/ghdl', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-hls-ucf-'));
  const ucfFile = path.join(tmpDir, 'pins.ucf');
  const hlsFile = path.join(tmpDir, 'kernel.hls.cpp');
  fs.writeFileSync(ucfFile, 'NET "clk_i" LOC = "E3"\n', 'utf8');
  fs.writeFileSync(hlsFile, 'void k() {\n#pragma HLS PIPELINE II=0\n}\n', 'utf8');

  const idx = new HdlProjectIndex();
  idx.scanDirectory(tmpDir);
  assert.ok(idx.findDefinitions('clk_i').length >= 1);
  assert.ok(idx.findDefinitions('k').length >= 1);

  const origLoad = Module._load;
  const published = new Map();
  const mockVscode = {
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    Uri: { file: (p) => ({ fsPath: p, scheme: 'file', toString: () => `file://${p}` }) },
    Range: class Range {
      constructor(sl, sc, el, ec) { this.start = { line: sl, character: sc }; this.end = { line: el, character: ec }; }
    },
    Diagnostic: class Diagnostic {
      constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; }
    },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri, diags) => published.set(uri.fsPath, diags),
        delete: (uri) => published.delete(uri.fsPath),
        clear: () => published.clear(),
        dispose: () => {}
      })
    },
    workspace: {
      getConfiguration: () => ({ get: (_k, def) => def })
    }
  };

  try {
    Module._load = function (request, parent, isMain) {
      if (request === 'vscode') return mockVscode;
      return origLoad.call(this, request, parent, isMain);
    };
    delete require.cache[require.resolve('../src/hdlDiagnostics')];
    const { HdlDiagnosticsManager } = require('../src/hdlDiagnostics');
    const mgr = new HdlDiagnosticsManager(() => 'yosys');

    let badCall = false;
    mgr._lintSv = () => { badCall = true; };
    mgr._lintVhdl = () => { badCall = true; };
    mgr._lintDslx = () => { badCall = true; };

    mgr.lintFile(ucfFile, { force: true });
    mgr.lintFile(hlsFile, { force: true });
    assert.equal(badCall, false);

    const ucfDiags = published.get(path.resolve(ucfFile)) || [];
    const hlsDiags = published.get(path.resolve(hlsFile)) || [];
    assert.ok(ucfDiags.some(d => d.code === 'ucf-missing-semicolon' && d.source === 'RTL Studio (ucf)'));
    assert.ok(hlsDiags.some(d => d.code === 'hls-pipeline-invalid-ii' && d.source === 'RTL Studio (vivado-hls)'));
    mgr.dispose();
  } finally {
    Module._load = origLoad;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('package.json, grammars, and language-configuration-ucf.json are valid for v0.12.9', () => {
  const root = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.12.9');

  const langIds = new Set(pkg.contributes.languages.map(l => l.id));
  assert.ok(langIds.has('ucf'));
  assert.ok(langIds.has('vivado-hls'));

  const ucfCfg = JSON.parse(fs.readFileSync(path.join(root, 'language-configuration-ucf.json'), 'utf8'));
  assert.equal(ucfCfg.comments.lineComment, '#');

  const ucfGrammar = JSON.parse(fs.readFileSync(path.join(root, 'syntaxes/ucf.tmLanguage.json'), 'utf8'));
  assert.equal(ucfGrammar.scopeName, 'source.ucf');

  const hlsGrammar = JSON.parse(fs.readFileSync(path.join(root, 'syntaxes/vivado-hls.tmLanguage.json'), 'utf8'));
  assert.equal(hlsGrammar.scopeName, 'source.vivado-hls');

  const hlsInj = JSON.parse(fs.readFileSync(path.join(root, 'syntaxes/vivado-hls.injection.tmLanguage.json'), 'utf8'));
  assert.equal(hlsInj.scopeName, 'vivado-hls.injection');
});
