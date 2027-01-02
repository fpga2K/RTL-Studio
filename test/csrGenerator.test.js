'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  generateDefaultCsvJs,
  parseCsvJsMapping,
  ensureCsvJsFile,
  parseCsrCsvFiles,
  validateCsrModel,
  emitSystemRdl,
  emitCocotbPython,
  emitCHeader,
  generateBlockRtl,
  generateAxiLiteCsrFromCsv,
  discoverSiblingCsrCsvs
} = require('../src/csrGenerator');

const REPO_ROOT = path.resolve(__dirname, '..');
const FIXTURE_DIR = path.join(REPO_ROOT, 'test', 'fixtures', 'csr');
const BLOCKS_CSV = path.join(FIXTURE_DIR, 't2t_csr_blocks.csv');
const REGS_CSV = path.join(FIXTURE_DIR, 't2t_csr_registers.csv');

function makeTempDir(prefix = 'rtl-csr-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function hasBinary(cmd) {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('discoverSiblingCsrCsvs finds both blocks and registers CSVs from either file', () => {
  const foundFromBlocks = discoverSiblingCsrCsvs(BLOCKS_CSV);
  const foundFromRegs = discoverSiblingCsrCsvs(REGS_CSV);
  assert.equal(foundFromBlocks.length, 2);
  assert.equal(foundFromRegs.length, 2);
  assert.ok(foundFromBlocks.includes(BLOCKS_CSV));
  assert.ok(foundFromBlocks.includes(REGS_CSV));
});

test('parses Tick2Trade sample CSVs with 35 registers, 64 fields, and zero DRC errors', () => {
  const model = parseCsrCsvFiles([BLOCKS_CSV, REGS_CSV]);
  const drc = validateCsrModel(model);
  assert.deepEqual(drc.errors, []);
  assert.equal(model.blocks.length, 1);
  assert.equal(model.blocks[0].name, 't2t_csr_block');
  assert.equal(model.blocks[0].instances.length, 35);
  const totalFields = model.registers.reduce((sum, r) => sum + r.fields.length, 0);
  assert.equal(totalFields, 64);
});

test('auto-creates csv.js when missing and generates SystemVerilog, Verilog, and VHDL from Tick2Trade CSVs', () => {
  const tmp = makeTempDir();
  try {
    const tmpBlocks = path.join(tmp, 't2t_csr_blocks.csv');
    const tmpRegs = path.join(tmp, 't2t_csr_registers.csv');
    fs.copyFileSync(BLOCKS_CSV, tmpBlocks);
    fs.copyFileSync(REGS_CSV, tmpRegs);

    // 1. SystemVerilog (should auto-create csv.js)
    const svRes = generateAxiLiteCsrFromCsv([tmpBlocks, tmpRegs], { language: 'systemverilog' });
    assert.equal(svRes.ok, true, `SV errors: ${svRes.errors.join('; ')}`);
    assert.equal(svRes.csvJsCreated, true);
    assert.ok(fs.existsSync(path.join(tmp, 'csv.js')));
    assert.equal(svRes.generatedFiles.length, 1);
    const svPath = svRes.generatedFiles[0].filePath;
    assert.equal(path.basename(svPath), 't2t_csr_block.sv');
    const svCode = fs.readFileSync(svPath, 'utf8');
    assert.match(svCode, /module t2t_csr_block #/);
    assert.match(svCode, /parameter int ADDR_WIDTH = 8/);
    assert.match(svCode, /localparam logic \[ADDR_WIDTH-1:0\] ADDR_I_REG_BUILD_ID/);
    assert.match(svCode, /s_axi_awaddr/);
    assert.match(svCode, /s_axi_rdata/);
    assert.match(svCode, /wr_strb\[/);

    // 2. Verilog-2005 (csv.js already exists -> csvJsCreated === false)
    const vRes = generateAxiLiteCsrFromCsv([tmpBlocks, tmpRegs], { language: 'verilog' });
    assert.equal(vRes.ok, true, `Verilog errors: ${vRes.errors.join('; ')}`);
    assert.equal(vRes.csvJsCreated, false);
    const vPath = vRes.generatedFiles[0].filePath;
    assert.equal(path.basename(vPath), 't2t_csr_block.v');
    const vCode = fs.readFileSync(vPath, 'utf8');
    assert.match(vCode, /module t2t_csr_block #/);
    assert.match(vCode, /always @\(\*\)/);
    assert.doesNotMatch(vCode, /always_ff/);

    // 3. VHDL
    const vhdRes = generateAxiLiteCsrFromCsv([tmpBlocks, tmpRegs], { language: 'vhdl' });
    assert.equal(vhdRes.ok, true, `VHDL errors: ${vhdRes.errors.join('; ')}`);
    const vhdPath = vhdRes.generatedFiles[0].filePath;
    assert.equal(path.basename(vhdPath), 't2t_csr_block.vhd');
    const vhdCode = fs.readFileSync(vhdPath, 'utf8');
    assert.match(vhdCode, /entity t2t_csr_block is/);
    assert.match(vhdCode, /architecture rtl of t2t_csr_block is/);
    assert.match(vhdCode, /s_axi_awaddr\s*:\s*in\s+std_logic_vector/);
    assert.match(vhdCode, /end architecture rtl;/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('custom csv.js column and access-mode aliases are honored during parsing', () => {
  const tmp = makeTempDir();
  try {
    const customCsvJs = `
      function generate() {
        var colMapping = new HashMap();
        colMapping.put("MyReg", CSVImport.COLUMNS.regName);
        colMapping.put("MyBits", CSVImport.COLUMNS.regWidth);
        colMapping.put("MySw", CSVImport.COLUMNS.regAccess);
        colMapping.put("MyHw", CSVImport.COLUMNS.regHwAccess);
        colMapping.put("MyRst", CSVImport.COLUMNS.regResetValue);
        colMapping.put("MyField", CSVImport.COLUMNS.fieldName);
        colMapping.put("MyOff", CSVImport.COLUMNS.fieldOffset);
        colMapping.put("MyFW", CSVImport.COLUMNS.fieldWidth);
        function match(access) {
          switch (access) {
            case "CUST_CLR":
              return RAAccessType.RW_WRITE_1_TO_CLEAR;
            default:
              return RAAccessType.READ_WRITE;
          }
        }
      }
    `;
    const parsed = parseCsvJsMapping(customCsvJs);
    assert.equal(parsed.columnMap['myreg'], 'regName');
    assert.equal(parsed.accessMap['CUST_CLR'], 'rw1c');

    const csvJsPath = path.join(tmp, 'csv.js');
    fs.writeFileSync(csvJsPath, customCsvJs, 'utf8');

    const regsPath = path.join(tmp, 'regs.csv');
    fs.writeFileSync(regsPath, [
      'MyReg,MyBits,MySw,MyHw,MyRst,MyField,MyOff,MyFW',
      'irq_reg,32,CUST_CLR,rw,0x0,irq_flag,0,1'
    ].join('\n'), 'utf8');

    const blocksPath = path.join(tmp, 'blocks.csv');
    fs.writeFileSync(blocksPath, [
      'Block Name,Block Component Name,Block Instance Name,BlockMap Name,BlockMap Instance Name,BlockMap Instance Address',
      'mini_csr,irq_reg,irq,Default,irq,0x0'
    ].join('\n'), 'utf8');

    const res = generateAxiLiteCsrFromCsv([blocksPath, regsPath], {
      language: 'systemverilog',
      csvJsPath
    });
    assert.equal(res.ok, true, `Custom csv.js errors: ${res.errors.join('; ')}`);
    const code = fs.readFileSync(res.generatedFiles[0].filePath, 'utf8');
    // RW1C logic uses `& ~wr_data`
    assert.match(code, /irq_flag_irq <= irq_flag_irq & ~wr_data\[0\]/);
    // HW RW generates _ip and _we ports
    assert.match(code, /irq_flag_irq_ip/);
    assert.match(code, /irq_flag_irq_we/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DRC catches overlapping fields, out-of-range bits, duplicate addresses, and missing register references', () => {
  const tmp = makeTempDir();
  try {
    const badRegs = path.join(tmp, 'regs.csv');
    fs.writeFileSync(badRegs, [
      'Register Name,Register Width,Register Access,Register HW Access,Register Reset Value,Field Name,Field Offset,Field Width,Field Access,Field HW Access,Field Reset Value',
      'r_bad,32,rw,ro,0x0,f1,0,8,rw,ro,0x0',
      'r_bad,32,rw,ro,0x0,f2,4,8,rw,ro,0x0',
      'r_oob,32,rw,ro,0x0,f_big,28,8,rw,ro,0x0'
    ].join('\n'), 'utf8');

    const badBlocks = path.join(tmp, 'blocks.csv');
    fs.writeFileSync(badBlocks, [
      'Block Name,Block Component Name,Block Instance Name,BlockMap Name,BlockMap Instance Name,BlockMap Instance Address',
      'module,r_bad,u0,Default,u0,0x0',
      'module,r_missing,u1,Default,u1,0x0'
    ].join('\n'), 'utf8');

    const model = parseCsrCsvFiles([badBlocks, badRegs]);
    const drc = validateCsrModel(model);
    assert.ok(drc.errors.some(e => /overlapping fields/i.test(e)), 'Expected overlap error');
    assert.ok(drc.errors.some(e => /out-of-range/i.test(e)), 'Expected out-of-range error');
    assert.ok(drc.errors.some(e => /reserved Verilog\/VHDL keyword/i.test(e)), 'Expected keyword error');
    assert.ok(drc.errors.some(e => /undefined register component/i.test(e)), 'Expected undefined ref error');
    assert.ok(drc.errors.some(e => /duplicate address/i.test(e)), 'Expected duplicate address error');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('supports all configuration option permutations (reset polarity/type, WSTRB off, compact naming, OKAY response)', () => {
  const model = parseCsrCsvFiles([BLOCKS_CSV, REGS_CSV]);
  const block = model.blocks[0];

  const svAlt = generateBlockRtl(block, {
    language: 'systemverilog',
    resetPolarity: 'activeHigh',
    resetType: 'async',
    enableWstrb: false,
    fieldNaming: 'compact',
    unmappedResponse: 'okay'
  });
  assert.match(svAlt, /input\s+logic\s+areset,/);
  assert.match(svAlt, /always_ff @\(posedge aclk or posedge areset\)/);
  assert.match(svAlt, /if \(areset\) begin/);
  assert.doesNotMatch(svAlt, /if \(wr_strb\[/);
  assert.match(svAlt, /s_axi_bresp\s*<=\s*wr_addr_valid \? 2'b00 : 2'b00;/);

  const vhdAlt = generateBlockRtl(block, {
    language: 'vhdl',
    resetPolarity: 'activeHigh',
    resetType: 'async',
    enableWstrb: false,
    fieldNaming: 'compact',
    unmappedResponse: 'okay'
  });
  assert.match(vhdAlt, /areset\s*:\s*in\s+std_logic;/);
  assert.match(vhdAlt, /process \(aclk, areset\)/);
  assert.match(vhdAlt, /elsif rising_edge\(aclk\) then/);
});

test('generated SystemVerilog and Verilog pass live Verilator --lint-only -Wall and Yosys elaboration', (t) => {
  const hasVerilator = hasBinary('verilator');
  const hasYosys = hasBinary('yosys');
  if (!hasVerilator && !hasYosys) {
    t.skip('Neither verilator nor yosys found on PATH');
    return;
  }

  const tmp = makeTempDir();
  try {
    const tmpBlocks = path.join(tmp, 't2t_csr_blocks.csv');
    const tmpRegs = path.join(tmp, 't2t_csr_registers.csv');
    fs.copyFileSync(BLOCKS_CSV, tmpBlocks);
    fs.copyFileSync(REGS_CSV, tmpRegs);

    const svRes = generateAxiLiteCsrFromCsv([tmpBlocks, tmpRegs], { language: 'systemverilog' });
    assert.equal(svRes.ok, true);
    const svFile = svRes.generatedFiles[0].filePath;

    const vRes = generateAxiLiteCsrFromCsv([tmpBlocks, tmpRegs], { language: 'verilog' });
    assert.equal(vRes.ok, true);
    const vFile = vRes.generatedFiles[0].filePath;

    if (hasVerilator) {
      execFileSync('verilator', ['--lint-only', '-Wall', '--top-module', 't2t_csr_block', svFile], {
        stdio: 'pipe'
      });
      execFileSync('verilator', ['--lint-only', '-Wall', '--top-module', 't2t_csr_block', vFile], {
        stdio: 'pipe'
      });
    }

    if (hasYosys) {
      execFileSync('yosys', ['-q', '-p', `read_verilog -sv "${svFile}"; hierarchy -check -top t2t_csr_block; proc; opt`], {
        stdio: 'pipe'
      });
      execFileSync('yosys', ['-q', '-p', `read_verilog "${vFile}"; hierarchy -check -top t2t_csr_block; proc; opt`], {
        stdio: 'pipe'
      });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('emitSystemRdl emits valid SystemRDL 2.0 addrmap with access modes, onwrite/onread, and we', () => {
  const model = parseCsrCsvFiles([BLOCKS_CSV, REGS_CSV]);
  const rdl = emitSystemRdl(model.blocks[0]);
  assert.match(rdl, /addrmap t2t_csr_block \{/);
  assert.match(rdl, /default regwidth = 32;/);
  assert.match(rdl, /default accesswidth = 32;/);
  assert.match(rdl, /onwrite = woclr;/);
  assert.match(rdl, /we;/);
  assert.match(rdl, /\} i_reg_build_id @ 0x0;/);

  const synthBlock = {
    name: 'mode_test',
    description: 'All access modes',
    instances: [{
      componentName: 'r_modes',
      instanceName: 'modes',
      address: 0x04,
      register: {
        name: 'r_modes',
        width: 32,
        description: 'Mode register',
        fields: [
          { name: 'f_rw1s', offset: 0, width: 1, swAccess: 'rw1s', hwAccess: 'ro', resetValue: 0n, description: '' },
          { name: 'f_rw0c', offset: 1, width: 1, swAccess: 'rw0c', hwAccess: 'ro', resetValue: 1n, description: '' },
          { name: 'f_rc', offset: 2, width: 1, swAccess: 'rc', hwAccess: 'rw', resetValue: 0n, description: '' },
          { name: 'f_rs', offset: 3, width: 1, swAccess: 'rs', hwAccess: 'ro', resetValue: 0n, description: '' },
          { name: 'f_wo', offset: 4, width: 4, swAccess: 'wo', hwAccess: 'ro', resetValue: 0n, description: '' },
          { name: 'f_na', offset: 8, width: 2, swAccess: 'none', hwAccess: 'none', resetValue: 0n, description: '' }
        ]
      }
    }]
  };
  const synthRdl = emitSystemRdl(synthBlock);
  assert.match(synthRdl, /onwrite = woset;/);
  assert.match(synthRdl, /onwrite = wzc;/);
  assert.match(synthRdl, /onread = rclr;/);
  assert.match(synthRdl, /onread = rset;/);
  assert.match(synthRdl, /sw = w;/);
  assert.match(synthRdl, /sw = na;/);
  assert.match(synthRdl, /hw = na;/);
});

test('emitCocotbPython generates valid Python 3 module and passes live python3 functional test', (t) => {
  const tmp = makeTempDir();
  try {
    const tmpBlocks = path.join(tmp, 't2t_csr_blocks.csv');
    const tmpRegs = path.join(tmp, 't2t_csr_registers.csv');
    fs.copyFileSync(BLOCKS_CSV, tmpBlocks);
    fs.copyFileSync(REGS_CSV, tmpRegs);

    const res = generateAxiLiteCsrFromCsv([tmpBlocks, tmpRegs], {
      language: 'systemverilog',
      generateSystemRdl: true,
      generateCocotb: true,
      generateCHeader: true
    });
    assert.equal(res.ok, true, `Multi-output errors: ${res.errors.join('; ')}`);
    assert.equal(res.generatedFiles.length, 4);
    assert.deepEqual(
      res.generatedFiles.map(f => f.kind),
      ['rtl', 'systemrdl', 'cocotb', 'cheader']
    );

    const pyFile = res.generatedFiles.find(f => f.kind === 'cocotb').filePath;
    const pyCode = fs.readFileSync(pyFile, 'utf8');
    assert.match(pyCode, /class T2tCsrBlockCsr:/);
    assert.match(pyCode, /CsrBlock = T2tCsrBlockCsr/);
    assert.match(pyCode, /ADDR_I_REG_BUILD_ID = 0x00/);

    if (!hasBinary('python3')) {
      t.skip('python3 not found on PATH');
      return;
    }

    const harness = [
      'import asyncio, sys',
      `sys.path.insert(0, ${JSON.stringify(tmp)})`,
      'import t2t_csr_block_csr as m',
      'assert m.BLOCK_NAME == "t2t_csr_block"',
      'assert m.REG_COUNT == 35',
      'assert m.ADDR_WIDTH == 8',
      'assert "i_reg_build_id" in m.REGISTERS',
      'class MockAxiLiteMaster:',
      '    def __init__(self):',
      '        self.mem = {spec.address: spec.reset for spec in m.REGISTERS.values()}',
      '    async def read_dword(self, addr):',
      '        return self.mem.get(addr, 0)',
      '    async def write_dword(self, addr, val):',
      '        self.mem[addr] = val & 0xFFFFFFFF',
      'async def run():',
      '    axil = MockAxiLiteMaster()',
      '    csr = m.CsrBlock(axil, base_addr=0)',
      '    mismatches = await csr.check_reset_values()',
      '    assert mismatches == {}, f"Unexpected reset mismatches: {mismatches}"',
      '    first_reg = next(iter(m.REGISTERS.values()))',
      '    val = await csr.read_reg(first_reg.instance_name)',
      '    assert val == first_reg.reset',
      '    first_field = next(iter(first_reg.fields.values()))',
      '    await csr.write_field(first_reg.instance_name, first_field.name, 1)',
      '    got = await csr.read_field(first_reg.instance_name, first_field.name)',
      '    assert got == 1',
      'asyncio.run(run())'
    ].join('\n');
    execFileSync('python3', ['-c', harness], { stdio: 'pipe' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('emitCHeader generates warning-free C99 header verified with live cc -fsyntax-only', (t) => {
  const tmp = makeTempDir();
  try {
    const model = parseCsrCsvFiles([BLOCKS_CSV, REGS_CSV]);
    const header = emitCHeader(model.blocks[0]);
    assert.match(header, /#ifndef T2T_CSR_BLOCK_REGS_H/);
    assert.match(header, /#define T2T_CSR_BLOCK_REG_COUNT\s+\(35U\)/);
    assert.match(header, /#define T2T_CSR_BLOCK_I_REG_BUILD_ID_OFFSET\s+\(0x00U\)/);
    assert.match(header, /static inline uint32_t t2t_csr_block_read32/);
    assert.match(header, /static inline void t2t_csr_block_write32/);
    assert.match(header, /static inline void t2t_csr_block_rmw32/);
    assert.doesNotMatch(header, /1U\s*<<\s*32/);

    const hFile = path.join(tmp, 't2t_csr_block_regs.h');
    fs.writeFileSync(hFile, header, 'utf8');
    const cFile = path.join(tmp, 'check_regs.c');
    fs.writeFileSync(cFile, [
      '#include "t2t_csr_block_regs.h"',
      'uint32_t check_macros(uint32_t raw) {',
      '  uint32_t v = T2T_CSR_BLOCK_I_REG_BUILD_ID_OFFSET + T2T_CSR_BLOCK_REG_COUNT;',
      '  return v ^ raw;',
      '}'
    ].join('\n'), 'utf8');

    if (!hasBinary('cc')) {
      t.skip('cc compiler not found on PATH');
      return;
    }
    execFileSync('cc', ['-std=c99', '-fsyntax-only', '-Wall', '-Wextra', '-Werror', cFile], {
      stdio: 'pipe'
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('docs/CSR_GENERATOR_GUIDE.md documents all 9 CSR settings, access modes, and 6 outputs', () => {
  const guidePath = path.join(REPO_ROOT, 'docs', 'CSR_GENERATOR_GUIDE.md');
  assert.ok(fs.existsSync(guidePath), 'Missing docs/CSR_GENERATOR_GUIDE.md');
  const doc = fs.readFileSync(guidePath, 'utf8');
  for (const token of [
    'rtlStudio.csrOutputLanguage',
    'rtlStudio.csrResetPolarity',
    'rtlStudio.csrResetType',
    'rtlStudio.csrEnableWstrb',
    'rtlStudio.csrFieldNaming',
    'rtlStudio.csrUnmappedResponse',
    'rtlStudio.csrGenerateSystemRdl',
    'rtlStudio.csrGenerateCocotb',
    'rtlStudio.csrGenerateCHeader',
    'rw1c', 'rw1s', 'rw0c', 'rc', 'rs',
    'SystemRDL', 'cocotb', 'C / C++ Header'
  ]) {
    assert.ok(doc.includes(token), `docs/CSR_GENERATOR_GUIDE.md missing '${token}'`);
  }
});

test('package.json and sidebarViews.js register v0.13.1 AXI4-Lite CSR commands, menus, and settings', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.13.1');

  const cmdIds = new Set(pkg.contributes.commands.map(c => c.command));
  assert.ok(cmdIds.has('rtlStudio.generateAxiLiteCsr'));
  assert.ok(cmdIds.has('rtlStudio.createCsrCsvJs'));

  assert.ok(pkg.activationEvents.includes('onCommand:rtlStudio.generateAxiLiteCsr'));
  assert.ok(pkg.activationEvents.includes('onCommand:rtlStudio.createCsrCsvJs'));

  const props = pkg.contributes.configuration.properties;
  for (const key of [
    'rtlStudio.csrOutputLanguage',
    'rtlStudio.csrResetPolarity',
    'rtlStudio.csrResetType',
    'rtlStudio.csrEnableWstrb',
    'rtlStudio.csrFieldNaming',
    'rtlStudio.csrUnmappedResponse',
    'rtlStudio.csrGenerateSystemRdl',
    'rtlStudio.csrGenerateCocotb',
    'rtlStudio.csrGenerateCHeader'
  ]) {
    assert.ok(props[key], `Missing setting ${key}`);
    assert.equal(props[key].scope, 'application');
  }
  assert.deepEqual(props['rtlStudio.csrOutputLanguage'].enum, ['systemverilog', 'verilog', 'vhdl']);

  assert.ok(
    pkg.contributes.menus['explorer/context'].some(m => m.command === 'rtlStudio.generateAxiLiteCsr'),
    'Expected explorer/context entry for CSR generator'
  );
  assert.ok(
    pkg.contributes.menus['editor/context'].some(m => m.command === 'rtlStudio.generateAxiLiteCsr'),
    'Expected editor/context entry for CSR generator'
  );

  const sidebarSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sidebarViews.js'), 'utf8');
  assert.match(sidebarSrc, /rtlStudio\.generateAxiLiteCsr/);
  assert.match(sidebarSrc, /'csrOutputLanguage'/);
  assert.match(sidebarSrc, /'csrGenerateSystemRdl'/);
  assert.match(sidebarSrc, /'csrGenerateCocotb'/);
  assert.match(sidebarSrc, /'csrGenerateCHeader'/);
});
