#!/usr/bin/env bash
# sim_yosys.sh — Self-checking Yosys elaboration & netlist consistency check
# Elaborates SV and Verilog-2005 CSR outputs across control permutations and
# asserts zero undriven/multi-driven/latch/comb-loop errors via `check -assert`.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/rtlstudio/oss-cad-suite/bin:$HOME/oss-cad-suite/bin:$PATH"

if ! command -v yosys >/dev/null 2>&1; then
  echo "[sim_yosys] SKIP: yosys not found on PATH"
  exit 77
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[sim_yosys] ERROR: node not found on PATH" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rtl-csr-yosys-XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "[sim_yosys] Using $(yosys -V | head -n 1)"

node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/sv_a" --language systemverilog --reset-polarity activeLow  --reset-type sync  --wstrb true  --field-naming ra      --unmapped slverr
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/sv_b" --language systemverilog --reset-polarity activeHigh --reset-type async --wstrb false --field-naming compact --unmapped okay
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/v_a"  --language verilog       --reset-polarity activeLow  --reset-type sync  --wstrb true  --field-naming ra      --unmapped slverr
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/v_b"  --language verilog       --reset-polarity activeHigh --reset-type async --wstrb false --field-naming compact --unmapped okay

yosys -q -p "read_verilog -sv \"$WORK_DIR/sv_a/ks_csr.sv\"; hierarchy -check -top ks_csr; proc; opt; check -assert"
yosys -q -p "read_verilog -sv \"$WORK_DIR/sv_b/ks_csr.sv\"; hierarchy -check -top ks_csr; proc; opt; check -assert"
yosys -q -p "read_verilog \"$WORK_DIR/v_a/ks_csr.v\"; hierarchy -check -top ks_csr; proc; opt; check -assert"
yosys -q -p "read_verilog \"$WORK_DIR/v_b/ks_csr.v\"; hierarchy -check -top ks_csr; proc; opt; check -assert"

echo "[sim_yosys] PASS (4 SV & Verilog permutations elaborated + check -assert clean)"
