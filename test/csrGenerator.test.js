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

test('package.json and sidebarViews.js register v0.13.0 AXI4-Lite CSR commands, menus, and settings', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.13.0');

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
    'rtlStudio.csrUnmappedResponse'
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
});
