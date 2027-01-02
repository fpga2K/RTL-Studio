#!/usr/bin/env node
'use strict';

/**
 * _generate_csr_collateral.js
 *
 * Shared helper used by test/scripts/csr/sim_*.sh scripts.
 * Writes the 9-register "kitchen-sink" CSV register map (covering every SW mode,
 * HW mode, lane-crossing field, compact-naming collision, and default full-width
 * register) and invokes src/csrGenerator.js to emit requested collateral.
 *
 * Usage:
 *   node _generate_csr_collateral.js --out <dir> [options]
 *     --language systemverilog|verilog|vhdl
 *     --reset-polarity activeLow|activeHigh
 *     --reset-type sync|async
 *     --wstrb true|false
 *     --field-naming ra|compact
 *     --unmapped slverr|okay
 *     --rdl true|false
 *     --cocotb true|false
 *     --cheader true|false
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const { generateAxiLiteCsrFromCsv } = require(path.join(REPO_ROOT, 'src', 'csrGenerator'));

function parseArgs(argv) {
  const args = {
    out: null,
    language: 'systemverilog',
    resetPolarity: 'activeLow',
    resetType: 'sync',
    enableWstrb: true,
    fieldNaming: 'ra',
    unmappedResponse: 'slverr',
    generateSystemRdl: false,
    generateCocotb: false,
    generateCHeader: false
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--out') { args.out = v; i++; }
    else if (k === '--language') { args.language = v; i++; }
    else if (k === '--reset-polarity') { args.resetPolarity = v; i++; }
    else if (k === '--reset-type') { args.resetType = v; i++; }
    else if (k === '--wstrb') { args.enableWstrb = v !== 'false'; i++; }
    else if (k === '--field-naming') { args.fieldNaming = v; i++; }
    else if (k === '--unmapped') { args.unmappedResponse = v; i++; }
    else if (k === '--rdl') { args.generateSystemRdl = v === 'true'; i++; }
    else if (k === '--cocotb') { args.generateCocotb = v === 'true'; i++; }
    else if (k === '--cheader') { args.generateCHeader = v === 'true'; i++; }
  }
  if (!args.out) {
    console.error('Error: --out <dir> is required');
    process.exit(2);
  }
  return args;
}

function writeKitchenSinkCsvs(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const regsPath = path.join(dir, 'ks_registers.csv');
  const blocksPath = path.join(dir, 'ks_blocks.csv');

  const regsCsv = [
    'Register Name,Register Width,Register Access,Register HW Access,Register Reset Value,Register Description,Field Name,Field Offset,Field Width,Field Access,Field HW Access,Field Reset Value,Field Description',
    'r_id,32,ro,ro,0xCAFEBABE,Constant ID reg,id_val,0,32,ro,ro,0xCAFEBABE,Build ID value',
    'r_ctrl_a,32,rw,ro,0x00001231,Control A,en,0,1,rw,ro,0x1,Enable A',
    'r_ctrl_a,32,rw,ro,0x00001231,Control A,thresh,4,12,rw,ro,0x123,Lane-crossing 12-bit threshold',
    'r_ctrl_a,32,rw,ro,0x00001231,Control A,hi_byte,24,8,rw,ro,0xA5,Upper byte lane 3',
    'r_ctrl_b,32,rw,ro,0x00000000,Control B,en,0,1,rw,ro,0x0,Enable B',
    'r_ctrl_b,32,rw,none,0x00000000,Control B,scratch,8,8,rw,none,0x5A,SW-only scratchpad',
    'r_stat,32,ro,wo,0x00000000,Live Status,live_cnt,0,32,ro,wo,0x0,Live 32-bit counter',
    'r_cmd,32,wo,ro,0x00000000,Command Doorbell,cmd_code,0,8,wo,ro,0x0,Command opcode',
    'r_flags,32,rw,ro,0x00000000,Flag Modes,f_w1c,0,4,rw1c,rw,0xF,Write-1-to-clear with HW WE',
    'r_flags,32,rw,ro,0x00000000,Flag Modes,f_w1s,4,4,rw1s,ro,0x1,Write-1-to-set',
    'r_flags,32,rw,ro,0x00000000,Flag Modes,f_w0c,8,4,rw0c,ro,0xF,Write-0-to-clear',
    'r_rdact,32,rc,rw,0x00000000,Read-Action Register,f_rc,0,4,rc,rw,0xA,Read-clear nibble',
    'r_rdact,32,rs,ro,0x00000000,Read-Action Register,f_rs,4,4,rs,ro,0x2,Read-set nibble',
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
  return [blocksPath, regsPath];
}

const opts = parseArgs(process.argv);
const csvPaths = writeKitchenSinkCsvs(opts.out);
const res = generateAxiLiteCsrFromCsv(csvPaths, {
  outputDir: opts.out,
  language: opts.language,
  resetPolarity: opts.resetPolarity,
  resetType: opts.resetType,
  enableWstrb: opts.enableWstrb,
  fieldNaming: opts.fieldNaming,
  unmappedResponse: opts.unmappedResponse,
  generateSystemRdl: opts.generateSystemRdl,
  generateCocotb: opts.generateCocotb,
  generateCHeader: opts.generateCHeader
});

if (!res.ok) {
  console.error('CSR generation failed:', res.errors.join('; '));
  process.exit(1);
}

for (const f of res.generatedFiles) {
  console.log(`GENERATED [${f.kind}]: ${f.filePath}`);
}
