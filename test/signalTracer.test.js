'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  cleanCellType,
  describePrimitiveCell,
  scanSourceReadersWriters,
  findParentConnectedSignal,
  analyzeYosysModuleSignals,
  summarizeTraceTree,
  flattenTraceNodes,
  SignalTraceManager
} = require('../src/signalTracer');
const { HdlProjectIndex } = require('../src/hdlIndex');

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('cleanCellType and describePrimitiveCell handle Yosys cell names', () => {
  assert.equal(cleanCellType('\\alu$42'), 'alu');
  assert.equal(cleanCellType('$paramod\\fifo\\DEPTH=16'), 'fifo');
  assert.equal(cleanCellType('$adff'), '$adff');
  assert.match(describePrimitiveCell('$adff'), /Flip-Flop/);
  assert.match(describePrimitiveCell('$add'), /Adder/);
});

test('analyzeYosysModuleSignals extracts writers and readers for SV ports, primitives, submodules, and constants', () => {
  const tmp = mkTmpDir('rtl_sigtrace_sv_');
  const svFile = path.join(tmp, 'top.sv');
  fs.writeFileSync(svFile, [
    'module top(',
    '  input logic clk,',
    '  input logic [7:0] a,',
    '  output logic [7:0] y',
    ');',
    '  logic [7:0] sum_w;',
    '  logic [7:0] const_w;',
    '  assign sum_w = a + 8\'d1;',
    '  assign const_w = 8\'h5A;',
    '  sub u_sub(.in_d(sum_w), .out_q(y));',
    'endmodule'
  ].join('\n'), 'utf8');

  const yosysJson = {
    modules: {
      top: {
        attributes: { src: `${svFile}:1.1-11.10` },
        ports: {
          clk: { direction: 'input', bits: [2] },
          a: { direction: 'input', bits: [3, 4] },
          y: { direction: 'output', bits: [7, 8] }
        },
        cells: {
          '$add$top.sv:8$1': {
            type: '$add',
            attributes: { src: `${svFile}:8.18-8.26` },
            port_directions: { A: 'input', B: 'input', Y: 'output' },
            connections: { A: [3, 4], B: ['1', '0'], Y: [5, 6] }
          },
          u_sub: {
            type: 'sub',
            attributes: { src: `${svFile}:10.3-10.38` },
            port_directions: { in_d: 'input', out_q: 'output' },
            connections: { in_d: [5, 6], out_q: [7, 8] }
          }
        },
        netnames: {
          clk: { bits: [2], attributes: { src: `${svFile}:2.15-2.18` } },
          a: { bits: [3, 4], attributes: { src: `${svFile}:3.21-3.22` } },
          y: { bits: [7, 8], attributes: { src: `${svFile}:4.22-4.23` } },
          sum_w: { bits: [5, 6], attributes: { src: `${svFile}:6.15-6.20` } },
          const_w: { bits: ['0', '1', '0', '1'], attributes: { src: `${svFile}:7.15-7.22` } }
        }
      }
    }
  };

  try {
    const analysis = analyzeYosysModuleSignals(yosysJson, 'top', {
      projectRoot: tmp,
      projectFiles: [svFile],
      targetFile: svFile,
      isVhdl: false
    });
    assert.ok(analysis);
    assert.equal(analysis.moduleName, 'top');
    assert.equal(analysis.language, 'sv');

    const sumSig = analysis.signals.get('sum_w');
    assert.ok(sumSig);
    assert.equal(sumSig.width, 2);
    assert.equal(sumSig.writers.length, 1);
    assert.equal(sumSig.writers[0].kind, 'primitive');
    assert.equal(sumSig.writers[0].cellType, '$add');
    assert.equal(sumSig.writers[0].loc.startLine, 8);
    assert.equal(sumSig.readers.length, 1);
    assert.equal(sumSig.readers[0].kind, 'submodule');
    assert.equal(sumSig.readers[0].instanceName, 'u_sub');
    assert.equal(sumSig.readers[0].portName, 'in_d');

    const constSig = analysis.signals.get('const_w');
    assert.ok(constSig);
    assert.equal(constSig.writers.length, 1);
    assert.equal(constSig.writers[0].kind, 'constant');

    const aSig = analysis.signals.get('a');
    assert.ok(aSig);
    assert.equal(aSig.isPort, true);
    assert.equal(aSig.writers.some(w => w.kind === 'port'), true);
    assert.equal(aSig.readers.some(r => r.cellType === '$add'), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('analyzeYosysModuleSignals back-annotates VHDL primitive locations when GHDL omits src', () => {
  const tmp = mkTmpDir('rtl_sigtrace_vhdl_');
  const vhdFile = path.join(tmp, 'adder.vhd');
  fs.writeFileSync(vhdFile, [
    'library ieee;',
    'use ieee.std_logic_1164.all;',
    'entity adder is',
    '  port (',
    '    a : in std_logic_vector(7 downto 0);',
    '    y : out std_logic_vector(7 downto 0)',
    '  );',
    'end entity adder;',
    'architecture rtl of adder is',
    '  signal tmp_s : std_logic_vector(7 downto 0);',
    'begin',
    '  tmp_s <= a;',
    '  y <= tmp_s;',
    'end architecture rtl;'
  ].join('\n'), 'utf8');

  const yosysJson = {
    modules: {
      adder: {
        ports: {
          a: { direction: 'input', bits: [2, 3] },
          y: { direction: 'output', bits: [4, 5] }
        },
        cells: {
          '$buf$1': {
            type: '$buf',
            port_directions: { A: 'input', Y: 'output' },
            connections: { A: [2, 3], Y: [4, 5] }
          }
        },
        netnames: {
          a: { bits: [2, 3] },
          tmp_s: { bits: [4, 5] },
          y: { bits: [4, 5] }
        }
      }
    }
  };

  try {
    const analysis = analyzeYosysModuleSignals(yosysJson, 'adder', {
      projectRoot: tmp,
      projectFiles: [vhdFile],
      targetFile: vhdFile,
      isVhdl: true
    });
    assert.ok(analysis);
    assert.equal(analysis.language, 'vhdl');
    const tmpSig = analysis.signals.get('tmp_s');
    assert.ok(tmpSig);
    assert.equal(tmpSig.writers.length, 1);
    assert.ok(tmpSig.writers[0].loc);
    assert.equal(tmpSig.writers[0].loc.startLine, 12);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('findParentConnectedSignal parses both SV and VHDL port maps', () => {
  const tmp = mkTmpDir('rtl_sigtrace_pm_');
  const svParent = path.join(tmp, 'sv_parent.sv');
  const vhdParent = path.join(tmp, 'vhd_parent.vhd');
  fs.writeFileSync(svParent, [
    'module sv_parent;',
    '  logic sig_in, sig_out;',
    '  vhdl_child #(.W(8)) u_vc (',
    '    .din(sig_in),',
    '    .dout(sig_out)',
    '  );',
    'endmodule'
  ].join('\n'), 'utf8');
  fs.writeFileSync(vhdParent, [
    'architecture rtl of vhd_parent is',
    'begin',
    '  u_sv : entity work.sv_child',
    '    port map (',
    '      din  => v_in,',
    '      dout => v_out',
    '    );',
    'end architecture;'
  ].join('\n'), 'utf8');

  try {
    const svHits = findParentConnectedSignal(svParent, 'vhdl_child', 'din');
    assert.equal(svHits.length, 1);
    assert.equal(svHits[0].instanceName, 'u_vc');
    assert.equal(svHits[0].parentSignal, 'sig_in');

    const vhdHits = findParentConnectedSignal(vhdParent, 'sv_child', 'dout');
    assert.equal(vhdHits.length, 1);
    assert.equal(vhdHits[0].instanceName, 'u_sv');
    assert.equal(vhdHits[0].parentSignal, 'v_out');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SignalTraceManager crosses SV -> VHDL and VHDL -> SV boundaries recursively, respects module scope, and caches live counts', async () => {
  const tmp = mkTmpDir('rtl_sigtrace_mixed_');
  const svTop = path.join(tmp, 'sv_top.sv');
  const vhdMid = path.join(tmp, 'vhd_mid.vhd');
  const svLeaf = path.join(tmp, 'sv_leaf.sv');

  fs.writeFileSync(svTop, [
    'module sv_top(input logic in_a, output logic out_y);',
    '  logic mid_bus;',
    '  assign mid_bus = in_a;',
    '  vhd_mid u_mid(.d_in(mid_bus), .d_out(out_y));',
    'endmodule'
  ].join('\n'), 'utf8');

  fs.writeFileSync(vhdMid, [
    'entity vhd_mid is',
    '  port (d_in : in std_logic; d_out : out std_logic);',
    'end entity vhd_mid;',
    'architecture rtl of vhd_mid is',
    'begin',
    '  u_leaf : entity work.sv_leaf',
    '    port map (x => d_in, y => d_out);',
    'end architecture rtl;'
  ].join('\n'), 'utf8');

  fs.writeFileSync(svLeaf, [
    'module sv_leaf(input logic x, output logic y);',
    '  assign y = ~x;',
    'endmodule'
  ].join('\n'), 'utf8');

  const hdlIndex = new HdlProjectIndex();
  hdlIndex.indexFileFromDisk(svTop);
  hdlIndex.indexFileFromDisk(vhdMid);
  hdlIndex.indexFileFromDisk(svLeaf);

  const mockElaborate = async ({ targetFile, topModule }) => {
    const base = path.basename(targetFile);
    if (base === 'sv_top.sv') {
      return {
        moduleName: 'sv_top',
        projectRoot: tmp,
        projectFiles: [svTop],
        isVhdl: false,
        stubOriginMap: new Map([['vhd_mid', { file: vhdMid, startLine: 1 }]]),
        yosysJson: {
          modules: {
            sv_top: {
              attributes: { src: `${svTop}:1.1-5.10` },
              ports: {
                in_a: { direction: 'input', bits: [2] },
                out_y: { direction: 'output', bits: [3] }
              },
              cells: {
                u_mid: {
                  type: 'vhd_mid',
                  attributes: { src: `${svTop}:4.3-4.46` },
                  port_directions: { d_in: 'input', d_out: 'output' },
                  connections: { d_in: [2], d_out: [3] }
                }
              },
              netnames: {
                in_a: { bits: [2], attributes: { src: `${svTop}:1.27-1.31` } },
                mid_bus: { bits: [2], attributes: { src: `${svTop}:2.9-2.16` } },
                out_y: { bits: [3], attributes: { src: `${svTop}:1.46-1.51` } }
              }
            }
          }
        }
      };
    }
    if (base === 'vhd_mid.vhd') {
      return {
        moduleName: 'vhd_mid',
        projectRoot: tmp,
        projectFiles: [vhdMid],
        isVhdl: true,
        stubOriginMap: new Map(),
        yosysJson: {
          modules: {
            vhd_mid: {
              ports: {
                d_in: { direction: 'input', bits: [2] },
                d_out: { direction: 'output', bits: [3] }
              },
              cells: {
                u_leaf: {
                  type: 'sv_leaf',
                  port_directions: { x: 'input', y: 'output' },
                  connections: { x: [2], y: [3] }
                }
              },
              netnames: {
                d_in: { bits: [2] },
                d_out: { bits: [3] }
              }
            }
          }
        }
      };
    }
    return {
      moduleName: topModule || 'sv_leaf',
      projectRoot: tmp,
      projectFiles: [svLeaf],
      isVhdl: false,
      stubOriginMap: new Map(),
      yosysJson: {
        modules: {
          sv_leaf: {
            attributes: { src: `${svLeaf}:1.1-3.10` },
            ports: {
              x: { direction: 'input', bits: [2] },
              y: { direction: 'output', bits: [3] }
            },
            cells: {
              '$not$1': {
                type: '$not',
                attributes: { src: `${svLeaf}:2.14-2.16` },
                port_directions: { A: 'input', Y: 'output' },
                connections: { A: [2], Y: [3] }
              }
            },
            netnames: {
              x: { bits: [2], attributes: { src: `${svLeaf}:1.28-1.29` } },
              y: { bits: [3], attributes: { src: `${svLeaf}:1.44-1.45` } }
            }
          }
        }
      }
    };
  };

  try {
    const mgr = new SignalTraceManager({ elaborate: mockElaborate });
    let cacheUpdates = 0;
    mgr.onDidUpdateCache(() => { cacheUpdates += 1; });

    // Before elaboration, cache returns null
    assert.equal(mgr.getCachedSignalCounts(svTop, 'sv_top', 'mid_bus'), null);

    // 1. Recursive trace from SV top -> VHDL mid -> SV leaf
    const rec = await mgr.traceSignal({
      filePath: svTop,
      moduleName: 'sv_top',
      signalName: 'mid_bus',
      scope: 'recursive',
      hdlIndex
    });
    assert.equal(rec.moduleName, 'sv_top');
    assert.equal(rec.writers.length, 1);
    assert.equal(rec.readers.length, 1);
    assert.equal(rec.readers[0].instanceName, 'u_mid');
    assert.equal(rec.readers[0].crossLanguage, 'sv->vhdl');
    // Inside VHDL mid, u_leaf crosses VHDL -> SV
    assert.equal(rec.readers[0].children.length, 1);
    assert.equal(rec.readers[0].children[0].instanceName, 'u_leaf');
    assert.equal(rec.readers[0].children[0].crossLanguage, 'vhdl->sv');
    // Inside SV leaf, leaf reader is `$not` primitive
    assert.equal(rec.readers[0].children[0].children.length, 1);
    assert.equal(rec.readers[0].children[0].children[0].cellType, '$not');
    assert.equal(rec.summary.crossLanguageHops, 2);

    // Live cache counts are now populated
    const cached = mgr.getCachedSignalCounts(svTop, 'sv_top', 'mid_bus');
    assert.deepEqual(cached, { writerCount: 1, readerCount: 1, width: 1, isPort: false });
    assert.ok(cacheUpdates >= 3);

    // 2. Module-only scope stops at current module boundary
    const modOnly = await mgr.traceSignal({
      filePath: svTop,
      moduleName: 'sv_top',
      signalName: 'mid_bus',
      scope: 'module',
      hdlIndex
    });
    assert.equal(modOnly.readers.length, 1);
    assert.equal(modOnly.readers[0].children.length, 0);

    // 3. Upward trace from VHDL port `d_in` crosses upward to SV parent `sv_top.mid_bus`
    const up = await mgr.traceSignal({
      filePath: vhdMid,
      moduleName: 'vhd_mid',
      signalName: 'd_in',
      scope: 'recursive',
      hdlIndex
    });
    const parentWriter = up.writers.find(w => w.kind === 'parent_port');
    assert.ok(parentWriter);
    assert.equal(parentWriter.moduleName, 'sv_top');
    assert.equal(parentWriter.signalName, 'mid_bus');
    assert.equal(parentWriter.crossLanguage, 'vhdl->sv');

    // 4. flattenTraceNodes + summarizeTraceTree
    const flatR = flattenTraceNodes(rec.readers, 'reader');
    assert.equal(flatR.length, 3);
    assert.equal(flatR[2].isLeaf, true);
    const sum = summarizeTraceTree(rec.readers);
    assert.equal(sum.directCount, 1);
    assert.equal(sum.leafCount, 1);
    assert.equal(sum.crossLanguageHops, 2);

    // 5. Cache invalidation clears cached counts
    mgr.invalidateFile(svTop);
    assert.equal(mgr.getCachedSignalCounts(svTop, 'sv_top', 'mid_bus'), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('package.json declares Signal Trace view, commands, menus, and settings for v0.13.0', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.13.0');
  const views = pkg.contributes.views.rtlStudio || [];
  assert.ok(views.some(v => v.id === 'rtlStudio.signalTraceView'));

  const cmds = new Set((pkg.contributes.commands || []).map(c => c.command));
  assert.ok(cmds.has('rtlStudio.traceSignal'));
  assert.ok(cmds.has('rtlStudio.toggleSignalTraceScope'));
  assert.ok(cmds.has('rtlStudio.refreshSignalTrace'));
  assert.ok(cmds.has('rtlStudio.clearSignalTrace'));

  const props = pkg.contributes.configuration.properties;
  assert.equal(props['rtlStudio.showSignalTraceCodeLens'].default, true);
  assert.equal(props['rtlStudio.signalTraceScope'].default, 'recursive');
  assert.deepEqual(props['rtlStudio.signalTraceScope'].enum, ['recursive', 'module']);
  assert.equal(props['rtlStudio.signalTraceMaxDepth'].default, 8);
});
