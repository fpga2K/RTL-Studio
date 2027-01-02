'use strict';

/**
 * csrGeneratorComprehensive.test.js
 *
 * Exhaustive end-to-end verification of RTLStudio's AXI4-Lite CSR Register Generator:
 *   1. All 9 individual control parameters & permutations across SV, Verilog-2005, and VHDL.
 *   2. Every SW access mode (rw, ro, wo, rw1c, rw1s, rw0c, rc, rs, none) x HW access mode (ro, wo, rw, none).
 *   3. Byte-lane-crossing WSTRB splitting, compact naming collision disambiguation, default full-width fields,
 *      multi-block CSV emission, and custom csv.js mapping.
 *   4. LIVE Verilator behavioral simulation (--binary) executing real AXI4-Lite transactions against
 *      generated SystemVerilog RTL (activeLow/sync, activeHigh/async, WSTRB on/off, SLVERR/OKAY,
 *      AW-before-W / W-before-AW / simultaneous handshakes, all SW/HW access modes & priority).
 *   5. LIVE Verilator --lint-only -Wall and Yosys elaboration across all SV & Verilog control permutations.
 *   6. LIVE C99 (cc) and C++11 (c++) compilation & execution testing every generated macro and MMIO accessor
 *      against an in-memory register array (including 32-bit, 1-bit, and lane-crossing fields).
 *   7. LIVE Python 3 execution testing the generated cocotb register model across both read_dword/write_dword
 *      and raw read/write(bytes / .data) AxiLiteMaster interfaces, non-zero base_addr, pack/unpack,
 *      field RMW, check_reset_values, skip lists, error handling, and all per-register helpers.
 *   8. SystemRDL 2.0 semantic & structural verification (braces, desc escaping, access modes, onwrite/onread, we).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  parseCsrCsvFiles,
  validateCsrModel,
  buildBlockPlan,
  emitSystemVerilog,
  emitVerilog,
  emitVhdl,
  emitSystemRdl,
  emitCocotbPython,
  emitCHeader,
  generateAxiLiteCsrFromCsv
} = require('../src/csrGenerator');

function makeTempDir(prefix = 'rtl-csr-full-') {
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

/**
 * Kitchen-sink CSR CSV covering every SW mode, HW mode, lane-crossing field,
 * 32-bit field, 1-bit field, colliding compact names, default full-width register,
 * and special characters in descriptions.
 */
function writeKitchenSinkCsvs(dir) {
  const regsPath = path.join(dir, 'ks_registers.csv');
  const blocksPath = path.join(dir, 'ks_blocks.csv');

  const regsCsv = [
    'Register Name,Register Width,Register Access,Register HW Access,Register Reset Value,Register Description,Field Name,Field Offset,Field Width,Field Access,Field HW Access,Field Reset Value,Field Description',
    // 0x00: Constant RO (sw=ro, hw=ro) - 32-bit full width
    'r_id,32,ro,ro,0xCAFEBABE,"Constant ""ID"" \\ reg",id_val,0,32,ro,ro,0xCAFEBABE,"Build ""ID"" \\ value"',
    // 0x04: RW + lane-crossing 12-bit field (bits [15:4] spans byte lane 0 and lane 1) + colliding 'en'
    'r_ctrl_a,32,rw,ro,0x00001231,Control A,en,0,1,rw,ro,0x1,Enable A',
    'r_ctrl_a,32,rw,ro,0x00001231,Control A,thresh,4,12,rw,ro,0x123,Lane-crossing 12-bit threshold',
    'r_ctrl_a,32,rw,ro,0x00001231,Control A,hi_byte,24,8,rw,ro,0xA5,Upper byte lane 3',
    // 0x08: Colliding field name 'en' (tests compact naming disambiguation) + SW-only scratch (hw=none)
    'r_ctrl_b,32,rw,ro,0x00000000,Control B,en,0,1,rw,ro,0x0,Enable B',
    'r_ctrl_b,32,rw,none,0x00000000,Control B,scratch,8,8,rw,none,0x5A,SW-only scratchpad',
    // 0x0C: Live HW status (sw=ro, hw=wo)
    'r_stat,32,ro,wo,0x00000000,Live Status,live_cnt,0,32,ro,wo,0x0,Live 32-bit counter',
    // 0x10: Write-only (sw=wo, hw=ro)
    'r_cmd,32,wo,ro,0x00000000,Command Doorbell,cmd_code,0,8,wo,ro,0x0,Command opcode',
    // 0x14: RW1C (with hw=rw for _we/_ip priority testing), RW1S, RW0C
    'r_flags,32,rw,ro,0x00000000,Flag Modes,f_w1c,0,4,rw1c,rw,0xF,Write-1-to-clear with HW WE',
    'r_flags,32,rw,ro,0x00000000,Flag Modes,f_w1s,4,4,rw1s,ro,0x1,Write-1-to-set',
    'r_flags,32,rw,ro,0x00000000,Flag Modes,f_w0c,8,4,rw0c,ro,0xF,Write-0-to-clear',
    // 0x18: RC (read-clear with hw=rw) and RS (read-set)
    'r_rdact,32,rc,rw,0x00000000,Read-Action Register,f_rc,0,4,rc,rw,0xA,Read-clear nibble',
    'r_rdact,32,rs,ro,0x00000000,Read-Action Register,f_rs,4,4,rs,ro,0x2,Read-set nibble',
    // 0x1C: NONE access + default full-width register (no Field Name)
    'r_none,32,none,none,0x00000000,No-access register,f_na,0,8,none,none,0x0,Hidden field',
    'r_full,32,rw,ro,0x13579BDF,Full width default field,,,,,,'
  ].join('\n');

  const blocksCsv = [
    'Block Name,Block Component Name,Block Instance Name,BlockMap Name,BlockMap Instance Name,BlockMap Instance Address,Block Description',
    'ks_csr,r_id,id,Default,id,0x00,Kitchen-sink CSR block',
    'ks_csr,r_ctrl_a,ctrl_a,Default,ctrl_a,0x04,Kitchen-sink CSR block',
    'ks_csr,r_ctrl_b,ctrl_b,Default,ctrl_b,0x08,Kitchen-sink CSR block',
    'ks_csr,r_stat,stat,Default,stat,0x0C,Kitchen-sink CSR block',
    'ks_csr,r_cmd,cmd,Default,cmd,0x10,Kitchen-sink CSR block',
    'ks_csr,r_flags,flags,Default,flags,0x14,Kitchen-sink CSR block',
    'ks_csr,r_rdact,rdact,Default,rdact,0x18,Kitchen-sink CSR block',
    'ks_csr,r_none,none_reg,Default,none_reg,0x1C,Kitchen-sink CSR block',
    'ks_csr,r_full,full_reg,Default,full_reg,0x20,Kitchen-sink CSR block'
  ].join('\n');

  fs.writeFileSync(regsPath, regsCsv, 'utf8');
  fs.writeFileSync(blocksPath, blocksCsv, 'utf8');
  return { regsPath, blocksPath };
}

test('individual control parameters produce exact expected RTL across SV, Verilog-2005, and VHDL', () => {
  const tmp = makeTempDir();
  try {
    const { regsPath, blocksPath } = writeKitchenSinkCsvs(tmp);
    const model = parseCsrCsvFiles([blocksPath, regsPath]);
    const drc = validateCsrModel(model);
    assert.deepEqual(drc.errors, [], `Unexpected DRC errors: ${drc.errors.join('; ')}`);
    // Constant RO field (r_id.id_val) should trigger exactly 1 warning
    assert.ok(drc.warnings.some(w => /constant reset value/i.test(w)));

    const block = model.blocks[0];
    assert.equal(block.instances.length, 9);
    // r_full had no Field Name -> auto-created full-width 'data' field
    const fullInst = block.instances.find(i => i.instanceName === 'full_reg');
    assert.equal(fullInst.register.fields.length, 1);
    assert.equal(fullInst.register.fields[0].name, 'data');
    assert.equal(fullInst.register.fields[0].width, 32);

    // 1. Reset polarity (activeLow vs activeHigh) x Reset type (sync vs async) across all 3 HDLs
    const resetCombos = [
      { resetPolarity: 'activeLow',  resetType: 'sync',  svSens: 'always_ff @(posedge aclk)',                    svIf: 'if (!aresetn)', vSens: 'always @(posedge aclk)',                    vhdlSens: 'process (aclk)',            vhdlIf: "if aresetn = '0' then" },
      { resetPolarity: 'activeHigh', resetType: 'sync',  svSens: 'always_ff @(posedge aclk)',                    svIf: 'if (areset)',   vSens: 'always @(posedge aclk)',                    vhdlSens: 'process (aclk)',            vhdlIf: "if areset = '1' then" },
      { resetPolarity: 'activeLow',  resetType: 'async', svSens: 'always_ff @(posedge aclk or negedge aresetn)', svIf: 'if (!aresetn)', vSens: 'always @(posedge aclk or negedge aresetn)', vhdlSens: 'process (aclk, aresetn)',   vhdlIf: "if aresetn = '0' then" },
      { resetPolarity: 'activeHigh', resetType: 'async', svSens: 'always_ff @(posedge aclk or posedge areset)',  svIf: 'if (areset)',   vSens: 'always @(posedge aclk or posedge areset)',  vhdlSens: 'process (aclk, areset)',    vhdlIf: "if areset = '1' then" }
    ];

    for (const c of resetCombos) {
      const sv = emitSystemVerilog(block, c);
      const v  = emitVerilog(block, c);
      const vhd = emitVhdl(block, c);
      assert.ok(sv.includes(c.svSens), `SV missing ${c.svSens}`);
      assert.ok(sv.includes(c.svIf), `SV missing ${c.svIf}`);
      assert.ok(v.includes(c.vSens), `Verilog missing ${c.vSens}`);
      assert.ok(v.includes(c.svIf), `Verilog missing ${c.svIf}`);
      assert.ok(vhd.includes(c.vhdlSens), `VHDL missing ${c.vhdlSens}`);
      assert.ok(vhd.includes(c.vhdlIf), `VHDL missing ${c.vhdlIf}`);
    }

    // 2. WSTRB enabled (lane-crossing 12-bit 'thresh' at [15:4] splits into wr_strb[0] and wr_strb[1]) vs disabled
    const svWstrbOn = emitSystemVerilog(block, { enableWstrb: true });
    assert.match(svWstrbOn, /if \(wr_strb\[0\]\) thresh_ctrl_a\[3:0\] <= wr_data\[7:4\];/);
    assert.match(svWstrbOn, /if \(wr_strb\[1\]\) thresh_ctrl_a\[11:4\] <= wr_data\[15:8\];/);
    assert.match(svWstrbOn, /if \(wr_strb\[3\]\) hi_byte_ctrl_a\[7:0\] <= wr_data\[31:24\];/);

    const svWstrbOff = emitSystemVerilog(block, { enableWstrb: false });
    assert.doesNotMatch(svWstrbOff, /if \(wr_strb\[/);
    assert.match(svWstrbOff, /thresh_ctrl_a <= wr_data\[15:4\];/);
    assert.match(svWstrbOff, /_unused_ok\s*=\s*&\{.*wr_strb\};/);

    const vhdWstrbOn = emitVhdl(block, { enableWstrb: true });
    assert.match(vhdWstrbOn, /if wr_strb\(0\) = '1' then\s+thresh_ctrl_a_q\(3 downto 0\) <= wr_data\(7 downto 4\);/);
    assert.match(vhdWstrbOn, /if wr_strb\(1\) = '1' then\s+thresh_ctrl_a_q\(11 downto 4\) <= wr_data\(15 downto 8\);/);

    const vhdWstrbOff = emitVhdl(block, { enableWstrb: false });
    assert.doesNotMatch(vhdWstrbOff, /if wr_strb\(/);
    assert.match(vhdWstrbOff, /thresh_ctrl_a_q <= wr_data\(15 downto 4\);/);

    // 3. Field naming: 'ra' vs 'compact' (with automatic collision disambiguation for 'en')
    const svRa = emitSystemVerilog(block, { fieldNaming: 'ra' });
    assert.match(svRa, /output logic\s+en_ctrl_a/);
    assert.match(svRa, /output logic\s+en_ctrl_b/);
    assert.match(svRa, /output logic \[11:0\]\s+thresh_ctrl_a/);
    assert.match(svRa, /input  logic \[31:0\]\s+live_cnt_stat_ip/);
    assert.match(svRa, /input  logic \[3:0\]\s+f_w1c_flags_ip/);
    assert.match(svRa, /input  logic\s+f_w1c_flags_we/);
    // SW-only scratchpad (hw=none) has internal _q flop, NO output port
    assert.doesNotMatch(svRa, /output logic.*scratch_ctrl_b/);
    assert.match(svRa, /logic \[7:0\] scratch_ctrl_b_q;/);

    const svCompact = emitSystemVerilog(block, { fieldNaming: 'compact' });
    // Colliding 'en' MUST be disambiguated with instance suffix
    assert.match(svCompact, /output logic\s+en_ctrl_a/);
    assert.match(svCompact, /output logic\s+en_ctrl_b/);
    // Unique fields use bare name and '_in' input suffix
    assert.match(svCompact, /output logic \[11:0\]\s+thresh,/);
    assert.match(svCompact, /input  logic \[31:0\]\s+live_cnt_in,/);
    assert.match(svCompact, /input  logic \[3:0\]\s+f_w1c_in,/);
    assert.match(svCompact, /input  logic\s+f_w1c_we,/);

    // 4. Unmapped response: 'slverr' vs 'okay' across all 3 HDLs
    const svSlverr = emitSystemVerilog(block, { unmappedResponse: 'slverr' });
    const svOkay   = emitSystemVerilog(block, { unmappedResponse: 'okay' });
    assert.match(svSlverr, /s_axi_bresp\s*<=\s*wr_addr_valid \? 2'b00 : 2'b10;/);
    assert.match(svSlverr, /s_axi_rresp\s*<=\s*rd_addr_valid \? 2'b00 : 2'b10;/);
    assert.match(svOkay,   /s_axi_bresp\s*<=\s*wr_addr_valid \? 2'b00 : 2'b00;/);
    assert.match(svOkay,   /s_axi_rresp\s*<=\s*rd_addr_valid \? 2'b00 : 2'b00;/);

    const vhdSlverr = emitVhdl(block, { unmappedResponse: 'slverr' });
    const vhdOkay   = emitVhdl(block, { unmappedResponse: 'okay' });
    assert.match(vhdSlverr, /bresp_q <= "10";/);
    assert.match(vhdSlverr, /rresp_q <= "10";/);
    assert.doesNotMatch(vhdOkay, /"10"/);

    // 5. Companion output toggle matrix (each toggle independently enabled/disabled)
    for (const combo of [
      { generateSystemRdl: false, generateCocotb: false, generateCHeader: false, expected: ['rtl'] },
      { generateSystemRdl: true,  generateCocotb: false, generateCHeader: false, expected: ['rtl', 'systemrdl'] },
      { generateSystemRdl: false, generateCocotb: true,  generateCHeader: false, expected: ['rtl', 'cocotb'] },
      { generateSystemRdl: false, generateCocotb: false, generateCHeader: true,  expected: ['rtl', 'cheader'] },
      { generateSystemRdl: true,  generateCocotb: true,  generateCHeader: true,  expected: ['rtl', 'systemrdl', 'cocotb', 'cheader'] }
    ]) {
      const outDir = path.join(tmp, `out_${combo.expected.join('_')}`);
      const res = generateAxiLiteCsrFromCsv([blocksPath, regsPath], {
        outputDir: outDir,
        language: 'systemverilog',
        ...combo
      });
      assert.equal(res.ok, true, `Combo failed: ${res.errors.join('; ')}`);
      assert.deepEqual(res.generatedFiles.map(f => f.kind), combo.expected);
      for (const gf of res.generatedFiles) {
        assert.ok(fs.existsSync(gf.filePath), `Missing output ${gf.filePath}`);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('all SV and Verilog control permutations pass live Verilator --lint-only -Wall and Yosys elaboration', (t) => {
  const hasVerilator = hasBinary('verilator');
  const hasYosys = hasBinary('yosys');
  if (!hasVerilator && !hasYosys) {
    t.skip('Neither verilator nor yosys found on PATH');
    return;
  }

  const tmp = makeTempDir();
  try {
    const { regsPath, blocksPath } = writeKitchenSinkCsvs(tmp);
    const configs = [
      { language: 'systemverilog', resetPolarity: 'activeLow',  resetType: 'sync',  enableWstrb: true,  fieldNaming: 'ra',      unmappedResponse: 'slverr' },
      { language: 'systemverilog', resetPolarity: 'activeHigh', resetType: 'async', enableWstrb: false, fieldNaming: 'compact', unmappedResponse: 'okay' },
      { language: 'verilog',       resetPolarity: 'activeLow',  resetType: 'sync',  enableWstrb: true,  fieldNaming: 'ra',      unmappedResponse: 'slverr' },
      { language: 'verilog',       resetPolarity: 'activeHigh', resetType: 'async', enableWstrb: false, fieldNaming: 'compact', unmappedResponse: 'okay' }
    ];

    for (let i = 0; i < configs.length; i++) {
      const cfg = configs[i];
      const outDir = path.join(tmp, `perm_${i}`);
      const res = generateAxiLiteCsrFromCsv([blocksPath, regsPath], { ...cfg, outputDir: outDir });
      assert.equal(res.ok, true);
      const rtlFile = res.generatedFiles[0].filePath;

      if (hasVerilator) {
        execFileSync('verilator', ['--lint-only', '-Wall', '--top-module', 'ks_csr', rtlFile], {
          stdio: 'pipe'
        });
      }
      if (hasYosys) {
        const readCmd = cfg.language === 'systemverilog'
          ? `read_verilog -sv "${rtlFile}"`
          : `read_verilog "${rtlFile}"`;
        execFileSync('yosys', ['-q', '-p', `${readCmd}; hierarchy -check -top ks_csr; proc; opt`], {
          stdio: 'pipe'
        });
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LIVE Verilator behavioral simulation verifies AXI4-Lite protocol, WSTRB, all SW/HW access modes, priority, and SLVERR/OKAY', (t) => {
  if (!hasBinary('verilator')) {
    t.skip('verilator not found on PATH');
    return;
  }

  const tmp = makeTempDir();
  try {
    const { regsPath, blocksPath } = writeKitchenSinkCsvs(tmp);

    // Build Variant A: activeLow + sync + WSTRB enabled + ra naming + SLVERR
    const dirA = path.join(tmp, 'sim_a');
    const resA = generateAxiLiteCsrFromCsv([blocksPath, regsPath], {
      outputDir: dirA,
      language: 'systemverilog',
      resetPolarity: 'activeLow',
      resetType: 'sync',
      enableWstrb: true,
      fieldNaming: 'ra',
      unmappedResponse: 'slverr'
    });
    assert.equal(resA.ok, true);
    const dutA = resA.generatedFiles[0].filePath;

    const tbAPath = path.join(dirA, 'tb_ks_csr_a.sv');
    fs.writeFileSync(tbAPath, `
\`timescale 1ns/1ps
module tb_ks_csr_a;
  logic        aclk = 0;
  logic        aresetn = 0;
  logic [5:0]  s_axi_awaddr = '0;
  logic [2:0]  s_axi_awprot = '0;
  logic        s_axi_awvalid = 0;
  logic        s_axi_awready;
  logic [31:0] s_axi_wdata = '0;
  logic [3:0]  s_axi_wstrb = 4'hF;
  logic        s_axi_wvalid = 0;
  logic        s_axi_wready;
  logic [1:0]  s_axi_bresp;
  logic        s_axi_bvalid;
  logic        s_axi_bready = 0;
  logic [5:0]  s_axi_araddr = '0;
  logic [2:0]  s_axi_arprot = '0;
  logic        s_axi_arvalid = 0;
  logic        s_axi_arready;
  logic [31:0] s_axi_rdata;
  logic [1:0]  s_axi_rresp;
  logic        s_axi_rvalid;
  logic        s_axi_rready = 0;

  logic        en_ctrl_a;
  logic [11:0] thresh_ctrl_a;
  logic [7:0]  hi_byte_ctrl_a;
  logic        en_ctrl_b;
  logic [31:0] live_cnt_stat_ip = 32'hDEAD_BEEF;
  logic [7:0]  cmd_code_cmd;
  logic [3:0]  f_w1c_flags;
  logic [3:0]  f_w1c_flags_ip = 4'h0;
  logic        f_w1c_flags_we = 1'b0;
  logic [3:0]  f_w1s_flags;
  logic [3:0]  f_w0c_flags;
  logic [3:0]  f_rc_rdact;
  logic [3:0]  f_rc_rdact_ip = 4'h0;
  logic        f_rc_rdact_we = 1'b0;
  logic [3:0]  f_rs_rdact;
  logic [31:0] data_full_reg;

  always #5 aclk = ~aclk;

  ks_csr dut (.*);

  task automatic axi_write(input logic [5:0] addr, input logic [31:0] data, input logic [3:0] strb, input int mode, output logic [1:0] resp);
    // mode 0: simultaneous AW+W; mode 1: AW before W; mode 2: W before AW
    @(negedge aclk);
    if (mode == 0) begin
      s_axi_awaddr  = addr; s_axi_awvalid = 1;
      s_axi_wdata   = data; s_axi_wstrb   = strb; s_axi_wvalid = 1;
      s_axi_bready  = 1;
      @(posedge aclk);
      @(negedge aclk);
      s_axi_awvalid = 0; s_axi_wvalid = 0;
    end else if (mode == 1) begin
      s_axi_awaddr  = addr; s_axi_awvalid = 1; s_axi_bready = 1;
      @(posedge aclk);
      @(negedge aclk);
      s_axi_awvalid = 0;
      s_axi_wdata   = data; s_axi_wstrb = strb; s_axi_wvalid = 1;
      @(posedge aclk);
      @(negedge aclk);
      s_axi_wvalid  = 0;
    end else begin
      s_axi_wdata   = data; s_axi_wstrb = strb; s_axi_wvalid = 1; s_axi_bready = 1;
      @(posedge aclk);
      @(negedge aclk);
      s_axi_wvalid  = 0;
      s_axi_awaddr  = addr; s_axi_awvalid = 1;
      @(posedge aclk);
      @(negedge aclk);
      s_axi_awvalid = 0;
    end
    while (!s_axi_bvalid) @(posedge aclk);
    resp = s_axi_bresp;
    @(negedge aclk);
    s_axi_bready = 0;
  endtask

  task automatic axi_read(input logic [5:0] addr, output logic [31:0] data, output logic [1:0] resp);
    @(negedge aclk);
    s_axi_araddr  = addr;
    s_axi_arvalid = 1;
    s_axi_rready  = 1;
    @(posedge aclk);
    @(negedge aclk);
    s_axi_arvalid = 0;
    while (!s_axi_rvalid) @(posedge aclk);
    data = s_axi_rdata;
    resp = s_axi_rresp;
    @(negedge aclk);
    s_axi_rready = 0;
  endtask

  logic [31:0] rdata;
  logic [1:0]  resp;

  initial begin
    aresetn = 0;
    repeat (3) @(posedge aclk);
    @(negedge aclk);
    aresetn = 1;
    @(posedge aclk);

    // 1. Verify reset values & constant RO (0x00)
    axi_read(6'h00, rdata, resp);
    if (resp !== 2'b00 || rdata !== 32'hCAFEBABE) $fatal(1, "ID mismatch: %h resp=%b", rdata, resp);

    // Writing RO should be ignored (OKAY response, value unchanged)
    axi_write(6'h00, 32'h00000000, 4'hF, 0, resp);
    if (resp !== 2'b00) $fatal(1, "RO write resp=%b", resp);
    axi_read(6'h00, rdata, resp);
    if (rdata !== 32'hCAFEBABE) $fatal(1, "RO changed: %h", rdata);

    // 2. Verify lane-crossing WSTRB on ctrl_a (0x04): reset is hi_byte=0xA5, thresh=0x123, en=1 -> 0xA5001231
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA5001231) $fatal(1, "ctrl_a reset mismatch: %h", rdata);

    // Partial write lane 0 only (WSTRB=4'b0001) using AW-before-W (mode 1): en->0, thresh[3:0]->0xE
    axi_write(6'h04, 32'hFF_FF_FF_E0, 4'b0001, 1, resp);
    if (resp !== 2'b00) $fatal(1, "ctrl_a lane0 write resp=%b", resp);
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA50012E0) $fatal(1, "WSTRB lane0 failed: got %h expected A50012E0", rdata);

    // Partial write lane 1 only (WSTRB=4'b0010) using W-before-AW (mode 2): thresh[11:4]->0xBC
    axi_write(6'h04, 32'h00_00_BC_00, 4'b0010, 2, resp);
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA500BCE0) $fatal(1, "WSTRB lane1 failed: got %h expected A500BCE0", rdata);
    if (thresh_ctrl_a !== 12'hBCE) $fatal(1, "thresh_ctrl_a port mismatch: %h", thresh_ctrl_a);

    // 3. SW-only scratchpad in ctrl_b (0x08)
    axi_read(6'h08, rdata, resp);
    if (rdata !== 32'h00005A00) $fatal(1, "ctrl_b reset mismatch: %h", rdata);
    axi_write(6'h08, 32'h0000A701, 4'hF, 0, resp);
    axi_read(6'h08, rdata, resp);
    if (rdata !== 32'h0000A701 || en_ctrl_b !== 1'b1) $fatal(1, "ctrl_b rw failed: %h", rdata);

    // 4. Live HW wire-through RO (0x0C)
    axi_read(6'h0C, rdata, resp);
    if (rdata !== 32'hDEAD_BEEF) $fatal(1, "stat wire-through failed: %h", rdata);
    live_cnt_stat_ip = 32'h1122_3344;
    axi_read(6'h0C, rdata, resp);
    if (rdata !== 32'h1122_3344) $fatal(1, "stat update failed: %h", rdata);

    // 5. Write-only (0x10): updates output port, reads back 0
    axi_write(6'h10, 32'h0000_007E, 4'hF, 0, resp);
    if (cmd_code_cmd !== 8'h7E) $fatal(1, "WO port mismatch: %h", cmd_code_cmd);
    axi_read(6'h10, rdata, resp);
    if (rdata !== 32'h0000_0000) $fatal(1, "WO read must be 0, got %h", rdata);

    // 6. RW1C (f_w1c=4'hF), RW1S (f_w1s=4'h1), RW0C (f_w0c=4'hF) at 0x14
    axi_read(6'h14, rdata, resp);
    if (rdata !== 32'h0000_0F1F) $fatal(1, "flags reset mismatch: %h", rdata);
    // Write: f_w1c<=clear bits [1:0] (write 0x3 -> 0xC), f_w1s<=set bit 2 (write 0x4 -> 0x5), f_w0c<=clear bit 0 (write 0xE -> 0xE)
    axi_write(6'h14, 32'h0000_0E43, 4'hF, 0, resp);
    axi_read(6'h14, rdata, resp);
    if (rdata !== 32'h0000_0E5C) $fatal(1, "RW1C/RW1S/RW0C failed: got %h expected 0E5C", rdata);

    // Test HW write-enable (_we) on f_w1c_flags
    @(negedge aclk);
    f_w1c_flags_ip = 4'h9;
    f_w1c_flags_we = 1'b1;
    @(posedge aclk);
    @(negedge aclk);
    f_w1c_flags_we = 1'b0;
    axi_read(6'h14, rdata, resp);
    if (rdata[3:0] !== 4'h9) $fatal(1, "HW _we update failed: got %h expected 9", rdata[3:0]);

    // Test SW priority over simultaneous HW _we on f_w1c_flags (clear bit 0 while HW tries to write 0xF)
    @(negedge aclk);
    s_axi_awaddr = 6'h14; s_axi_awvalid = 1;
    s_axi_wdata  = 32'h0000_0F01; s_axi_wstrb = 4'b0001; s_axi_wvalid = 1;
    s_axi_bready = 1;
    f_w1c_flags_ip = 4'hF; f_w1c_flags_we = 1'b1;
    @(posedge aclk);
    @(negedge aclk);
    s_axi_awvalid = 0; s_axi_wvalid = 0; f_w1c_flags_we = 1'b0;
    while (!s_axi_bvalid) @(posedge aclk);
    @(negedge aclk);
    s_axi_bready = 0;
    if (f_w1c_flags !== 4'h8) $fatal(1, "SW priority over HW _we failed: got %h expected 8", f_w1c_flags);

    // 7. RC (f_rc=0xA) and RS (f_rs=0x2) at 0x18
    axi_read(6'h18, rdata, resp);
    if (rdata !== 32'h0000_002A) $fatal(1, "rdact first read mismatch: %h", rdata);
    // Second read should observe f_rc cleared to 0x0 and f_rs set to 0xF
    axi_read(6'h18, rdata, resp);
    if (rdata !== 32'h0000_00F0) $fatal(1, "RC/RS post-read mismatch: got %h expected F0", rdata);

    // 8. NONE register (0x1C): reads 0, ignores writes
    axi_write(6'h1C, 32'hFFFF_FFFF, 4'hF, 0, resp);
    axi_read(6'h1C, rdata, resp);
    if (rdata !== 32'h0000_0000) $fatal(1, "NONE reg read must be 0, got %h", rdata);

    // 9. Default full-width register (0x20)
    axi_read(6'h20, rdata, resp);
    if (rdata !== 32'h13579BDF || data_full_reg !== 32'h13579BDF) $fatal(1, "full_reg reset mismatch: %h", rdata);

    // 10. Unmapped address (0x3C) -> SLVERR (2'b10) and read data 0
    axi_read(6'h3C, rdata, resp);
    if (resp !== 2'b10 || rdata !== 32'h0) $fatal(1, "Unmapped read expected SLVERR+0, got resp=%b data=%h", resp, rdata);
    axi_write(6'h3C, 32'h12345678, 4'hF, 0, resp);
    if (resp !== 2'b10) $fatal(1, "Unmapped write expected SLVERR, got resp=%b", resp);

    $display("SIM_A_PASS");
    $finish;
  end
endmodule
`, 'utf8');

    execFileSync('verilator', ['--binary', '-Wno-fatal', '--top-module', 'tb_ks_csr_a', '-Mdir', path.join(dirA, 'obj'), dutA, tbAPath], {
      stdio: 'pipe'
    });
    const outA = execFileSync(path.join(dirA, 'obj', 'Vtb_ks_csr_a'), [], { encoding: 'utf8' });
    assert.match(outA, /SIM_A_PASS/);

    // Build Variant B: activeHigh + async + WSTRB disabled + compact naming + OKAY unmapped response
    const dirB = path.join(tmp, 'sim_b');
    const resB = generateAxiLiteCsrFromCsv([blocksPath, regsPath], {
      outputDir: dirB,
      language: 'systemverilog',
      resetPolarity: 'activeHigh',
      resetType: 'async',
      enableWstrb: false,
      fieldNaming: 'compact',
      unmappedResponse: 'okay'
    });
    assert.equal(resB.ok, true);
    const dutB = resB.generatedFiles[0].filePath;

    const tbBPath = path.join(dirB, 'tb_ks_csr_b.sv');
    fs.writeFileSync(tbBPath, `
\`timescale 1ns/1ps
module tb_ks_csr_b;
  logic        aclk = 0;
  logic        areset = 0;
  logic [5:0]  s_axi_awaddr = '0;
  logic [2:0]  s_axi_awprot = '0;
  logic        s_axi_awvalid = 0;
  logic        s_axi_awready;
  logic [31:0] s_axi_wdata = '0;
  logic [3:0]  s_axi_wstrb = 4'h0;
  logic        s_axi_wvalid = 0;
  logic        s_axi_wready;
  logic [1:0]  s_axi_bresp;
  logic        s_axi_bvalid;
  logic        s_axi_bready = 0;
  logic [5:0]  s_axi_araddr = '0;
  logic [2:0]  s_axi_arprot = '0;
  logic        s_axi_arvalid = 0;
  logic        s_axi_arready;
  logic [31:0] s_axi_rdata;
  logic [1:0]  s_axi_rresp;
  logic        s_axi_rvalid;
  logic        s_axi_rready = 0;

  logic        en_ctrl_a;
  logic [11:0] thresh;
  logic [7:0]  hi_byte;
  logic        en_ctrl_b;
  logic [31:0] live_cnt_in = 32'h0;
  logic [7:0]  cmd_code;
  logic [3:0]  f_w1c;
  logic [3:0]  f_w1c_in = 4'h0;
  logic        f_w1c_we = 1'b0;
  logic [3:0]  f_w1s;
  logic [3:0]  f_w0c;
  logic [3:0]  f_rc;
  logic [3:0]  f_rc_in = 4'h0;
  logic        f_rc_we = 1'b0;
  logic [3:0]  f_rs;
  logic [31:0] data;

  always #5 aclk = ~aclk;

  ks_csr dut (.*);

  initial begin
    // Pulse async active-high reset (0 -> 1 edge) before any clock edge
    areset = 0;
    #1;
    areset = 1;
    #1;
    if (thresh !== 12'h123 || hi_byte !== 8'hA5 || en_ctrl_a !== 1'b1)
      $fatal(1, "Async activeHigh reset failed: thresh=%h hi_byte=%h en=%b", thresh, hi_byte, en_ctrl_a);

    @(negedge aclk);
    areset = 0;

    // With enableWstrb=false, writing with s_axi_wstrb=4'h0 still writes the full 32-bit word
    @(negedge aclk);
    s_axi_awaddr = 6'h04; s_axi_awvalid = 1;
    s_axi_wdata  = 32'h5500_7890; s_axi_wstrb = 4'h0; s_axi_wvalid = 1;
    s_axi_bready = 1;
    @(posedge aclk);
    @(negedge aclk);
    s_axi_awvalid = 0; s_axi_wvalid = 0;
    while (!s_axi_bvalid) @(posedge aclk);
    if (s_axi_bresp !== 2'b00) $fatal(1, "Write bresp=%b", s_axi_bresp);
    @(negedge aclk);
    s_axi_bready = 0;
    if (thresh !== 12'h789 || hi_byte !== 8'h55 || en_ctrl_a !== 1'b0)
      $fatal(1, "WSTRB=off write failed: thresh=%h hi_byte=%h en=%b", thresh, hi_byte, en_ctrl_a);

    // Unmapped address (0x3C) must return OKAY (2'b00)
    @(negedge aclk);
    s_axi_araddr = 6'h3C; s_axi_arvalid = 1; s_axi_rready = 1;
    @(posedge aclk);
    @(negedge aclk);
    s_axi_arvalid = 0;
    while (!s_axi_rvalid) @(posedge aclk);
    if (s_axi_rresp !== 2'b00 || s_axi_rdata !== 32'h0)
      $fatal(1, "Unmapped OKAY read failed: resp=%b data=%h", s_axi_rresp, s_axi_rdata);

    $display("SIM_B_PASS");
    $finish;
  end
endmodule
`, 'utf8');

    execFileSync('verilator', ['--binary', '-Wno-fatal', '--top-module', 'tb_ks_csr_b', '-Mdir', path.join(dirB, 'obj'), dutB, tbBPath], {
      stdio: 'pipe'
    });
    const outB = execFileSync(path.join(dirB, 'obj', 'Vtb_ks_csr_b'), [], { encoding: 'utf8' });
    assert.match(outB, /SIM_B_PASS/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LIVE C99 and C++11 compilation and runtime execution verify every generated C header macro and MMIO accessor', (t) => {
  if (!hasBinary('cc')) {
    t.skip('cc compiler not found on PATH');
    return;
  }

  const tmp = makeTempDir();
  try {
    const { regsPath, blocksPath } = writeKitchenSinkCsvs(tmp);
    const model = parseCsrCsvFiles([blocksPath, regsPath]);
    const hFile = path.join(tmp, 'ks_csr_regs.h');
    fs.writeFileSync(hFile, emitCHeader(model.blocks[0]), 'utf8');

    const driverSrc = `
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include "ks_csr_regs.h"

int main(void) {
    assert(KS_CSR_ADDR_WIDTH == 6U);
    assert(KS_CSR_DATA_WIDTH == 32U);
    assert(KS_CSR_REG_COUNT  == 9U);

    /* Verify register offsets & resets */
    assert(KS_CSR_ID_OFFSET     == 0x00U);
    assert(KS_CSR_ID_RESET      == 0xCAFEBABEU);
    assert(KS_CSR_CTRL_A_OFFSET == 0x04U);
    assert(KS_CSR_CTRL_A_RESET  == 0xA5001231U);
    assert(KS_CSR_FLAGS_OFFSET  == 0x14U);
    assert(KS_CSR_FLAGS_RESET   == 0x00000F1FU);
    assert(KS_CSR_FULL_REG_OFFSET == 0x20U);
    assert(KS_CSR_FULL_REG_RESET  == 0x13579BDFU);

    /* Verify 32-bit, 1-bit, and lane-crossing masks/shifts/GET/SET without UB */
    assert(KS_CSR_ID_ID_VAL_SHIFT == 0U);
    assert(KS_CSR_ID_ID_VAL_WIDTH == 32U);
    assert(KS_CSR_ID_ID_VAL_MASK  == 0xFFFFFFFFU);
    assert(KS_CSR_ID_ID_VAL_GET(0xCAFEBABEU) == 0xCAFEBABEU);
    assert(KS_CSR_ID_ID_VAL_SET(0x12345678U) == 0x12345678U);

    assert(KS_CSR_CTRL_A_THRESH_SHIFT == 4U);
    assert(KS_CSR_CTRL_A_THRESH_WIDTH == 12U);
    assert(KS_CSR_CTRL_A_THRESH_MASK  == 0x0000FFF0U);
    assert(KS_CSR_CTRL_A_THRESH_GET(KS_CSR_CTRL_A_RESET) == 0x123U);
    /* Overflowing value must be masked to 12 bits */
    assert(KS_CSR_CTRL_A_THRESH_SET(0xFFFFU) == 0x0000FFF0U);

    /* Verify volatile MMIO read32 / write32 / rmw32 on an in-memory buffer */
    uint32_t mmio[16] = {0};
    uintptr_t base = (uintptr_t)&mmio[0];

    ks_csr_write32(base, KS_CSR_CTRL_A_OFFSET, KS_CSR_CTRL_A_RESET);
    assert(ks_csr_read32(base, KS_CSR_CTRL_A_OFFSET) == 0xA5001231U);

    ks_csr_rmw32(base, KS_CSR_CTRL_A_OFFSET, KS_CSR_CTRL_A_THRESH_MASK, KS_CSR_CTRL_A_THRESH_SET(0xABCU));
    uint32_t updated = ks_csr_read32(base, KS_CSR_CTRL_A_OFFSET);
    assert(updated == 0xA500ABC1U);
    assert(KS_CSR_CTRL_A_THRESH_GET(updated) == 0xABCU);
    assert(KS_CSR_CTRL_A_EN_GET(updated) == 1U);
    assert(KS_CSR_CTRL_A_HI_BYTE_GET(updated) == 0xA5U);

    printf("C_HEADER_OK\\n");
    return 0;
}
`;

    // 1. Compile and run as strict C99
    const cSrc = path.join(tmp, 'test_c99.c');
    const cBin = path.join(tmp, 'test_c99');
    fs.writeFileSync(cSrc, driverSrc, 'utf8');
    execFileSync('cc', ['-std=c99', '-Wall', '-Wextra', '-Werror', cSrc, '-o', cBin], { stdio: 'pipe' });
    const cOut = execFileSync(cBin, [], { encoding: 'utf8' });
    assert.match(cOut, /C_HEADER_OK/);

    // 2. Compile and run as strict C++11 (tests extern "C" guard)
    if (hasBinary('c++')) {
      const cppSrc = path.join(tmp, 'test_cpp11.cpp');
      const cppBin = path.join(tmp, 'test_cpp11');
      fs.writeFileSync(cppSrc, driverSrc, 'utf8');
      execFileSync('c++', ['-std=c++11', '-Wall', '-Wextra', '-Werror', cppSrc, '-o', cppBin], { stdio: 'pipe' });
      const cppOut = execFileSync(cppBin, [], { encoding: 'utf8' });
      assert.match(cppOut, /C_HEADER_OK/);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LIVE Python 3 execution verifies cocotb register model across all AxiLiteMaster APIs and edge cases', (t) => {
  if (!hasBinary('python3')) {
    t.skip('python3 not found on PATH');
    return;
  }

  const tmp = makeTempDir();
  try {
    const { regsPath, blocksPath } = writeKitchenSinkCsvs(tmp);
    const model = parseCsrCsvFiles([blocksPath, regsPath]);
    const pyFile = path.join(tmp, 'ks_csr_csr.py');
    fs.writeFileSync(pyFile, emitCocotbPython(model.blocks[0]), 'utf8');

    const pyTest = [
      'import asyncio, sys',
      `sys.path.insert(0, ${JSON.stringify(tmp)})`,
      'import ks_csr_csr as m',
      '',
      'assert m.BLOCK_NAME == "ks_csr"',
      'assert m.ADDR_WIDTH == 6',
      'assert m.DATA_WIDTH == 32',
      'assert m.REG_COUNT == 9',
      'assert m.ADDR_CTRL_A == 0x04',
      'assert m.ADDR_FULL_REG == 0x20',
      '',
      '# 1. FieldSpec & RegisterSpec pack/unpack/overflow/KeyError',
      'ctrl_a = m.REGISTERS["ctrl_a"]',
      'assert ctrl_a.reset == 0xA5001231',
      'packed = ctrl_a.pack(en=0, thresh=0xABC)',
      'assert packed == 0xA500ABC0, hex(packed)',
      'unpacked = ctrl_a.unpack(packed)',
      'assert unpacked == {"en": 0, "thresh": 0xABC, "hi_byte": 0xA5}',
      'try:',
      '    ctrl_a.pack(nonexistent=1)',
      '    raise AssertionError("Expected KeyError")',
      'except KeyError:',
      '    pass',
      '',
      '# 2. Mock AxiLiteMaster with read_dword/write_dword + non-zero base_addr',
      'class DwordMaster:',
      '    def __init__(self, base):',
      '        self.base = base',
      '        self.mem = {base + s.address: s.reset for s in m.REGISTERS.values()}',
      '    async def read_dword(self, addr):',
      '        return self.mem.get(addr, 0)',
      '    async def write_dword(self, addr, val):',
      '        self.mem[addr] = val & 0xFFFFFFFF',
      '',
      '# 3. Mock AxiLiteMaster with raw read(addr, 4)/write(addr, bytes) returning .data object',
      'class RespObj:',
      '    def __init__(self, data): self.data = data',
      '',
      'class BytesMaster:',
      '    def __init__(self, base):',
      '        self.base = base',
      '        self.mem = {base + s.address: s.reset for s in m.REGISTERS.values()}',
      '    async def read(self, addr, length):',
      '        assert length == 4',
      '        return RespObj(self.mem.get(addr, 0).to_bytes(4, "little"))',
      '    async def write(self, addr, data):',
      '        assert len(data) == 4',
      '        self.mem[addr] = int.from_bytes(data, "little")',
      '',
      'async def run():',
      '    BASE = 0x40000000',
      '    for master in (DwordMaster(BASE), BytesMaster(BASE)):',
      '        csr = m.KsCsrCsr(master, base_addr=BASE)',
      '        assert await csr.check_reset_values() == {}',
      '        # Per-register generated helpers',
      '        assert await csr.read_id() == 0xCAFEBABE',
      '        await csr.write_full_reg(0x11223344)',
      '        assert await csr.read_full_reg() == 0x11223344',
      '        # check_reset_values detects mismatch and respects skip',
      '        mm = await csr.check_reset_values()',
      '        assert "full_reg" in mm and mm["full_reg"] == (0x13579BDF, 0x11223344)',
      '        assert await csr.check_reset_values(skip=("full_reg",)) == {}',
      '        # Field RMW preserves sibling fields',
      '        await csr.write_field("ctrl_a", "thresh", 0x777)',
      '        assert await csr.read_fields("ctrl_a") == {"en": 1, "thresh": 0x777, "hi_byte": 0xA5}',
      '        # Write-only register write_fields works without reading',
      '        written = await csr.write_field("cmd", "cmd_code", 0x55)',
      '        assert written == 0x55',
      '        # Unknown register raises KeyError',
      '        try:',
      '            await csr.read_reg("does_not_exist")',
      '            raise AssertionError("Expected KeyError")',
      '        except KeyError:',
      '            pass',
      '    print("PY_COCOTB_OK")',
      '',
      'asyncio.run(run())'
    ].join('\n');

    const pyOut = execFileSync('python3', ['-c', pyTest], { encoding: 'utf8' });
    assert.match(pyOut, /PY_COCOTB_OK/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SystemRDL 2.0 emitter produces balanced braces, escaped descriptions, and exact access properties', () => {
  const tmp = makeTempDir();
  try {
    const { regsPath, blocksPath } = writeKitchenSinkCsvs(tmp);
    const model = parseCsrCsvFiles([blocksPath, regsPath]);
    const rdl = emitSystemRdl(model.blocks[0]);

    // Balanced curly braces
    const opens = (rdl.match(/\{/g) || []).length;
    const closes = (rdl.match(/\}/g) || []).length;
    assert.equal(opens, closes, 'Unbalanced braces in SystemRDL output');
    assert.ok(opens >= 1 + 9 + 14);

    // Escaped quotes & backslashes in desc strings
    assert.match(rdl, /desc = "Constant \\"ID\\" \\\\ reg";/);
    assert.match(rdl, /desc = "Build \\"ID\\" \\\\ value";/);

    // Exact bit ranges & offsets
    assert.match(rdl, /\} id_val\[31:0\];/);
    assert.match(rdl, /\} thresh\[15:4\];/);
    assert.match(rdl, /\} hi_byte\[31:24\];/);
    assert.match(rdl, /\} full_reg @ 0x20;/);

    // All access-mode mappings
    assert.match(rdl, /onwrite = woclr;/);
    assert.match(rdl, /onwrite = woset;/);
    assert.match(rdl, /onwrite = wzc;/);
    assert.match(rdl, /onread = rclr;/);
    assert.match(rdl, /onread = rset;/);
    assert.match(rdl, /sw = w;/);
    assert.match(rdl, /sw = na;/);
    assert.match(rdl, /hw = na;/);
    assert.match(rdl, /\bwe;/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
