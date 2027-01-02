#!/usr/bin/env bash
# run_all.sh — Master runner for all self-checking CSR simulator & collateral scripts.
#
# Exit code convention per script:
#   0  = PASS
#   77 = SKIP (simulator/tool not installed on this machine)
#   *  = FAIL

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

SCRIPTS=(
  "sim_verilator.sh"
  "sim_iverilog.sh"
  "sim_ghdl.sh"
  "sim_yosys.sh"
  "sim_cocotb.sh"
  "verify_c_header.sh"
)

RESULTS=()
PASS_COUNT=0
SKIP_COUNT=0
FAIL_COUNT=0

echo "================================================================"
echo " RTL Studio — CSR Self-Checking Verification Suite"
echo "================================================================"

for script in "${SCRIPTS[@]}"; do
  echo ""
  echo ">>> Running $script ..."
  bash "$SCRIPT_DIR/$script"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    RESULTS+=("PASS  $script")
    PASS_COUNT=$((PASS_COUNT + 1))
  elif [ "$rc" -eq 77 ]; then
    RESULTS+=("SKIP  $script")
    SKIP_COUNT=$((SKIP_COUNT + 1))
  else
    RESULTS+=("FAIL  $script (exit $rc)")
    FAIL_COUNT=$((FAIL_COUNT + 1))
  fi
done

echo ""
echo "================================================================"
echo " Summary: $PASS_COUNT passed, $SKIP_COUNT skipped, $FAIL_COUNT failed"
echo "================================================================"
for line in "${RESULTS[@]}"; do
  echo "  $line"
done

if [ "$FAIL_COUNT" -ne 0 ]; then
  exit 1
fi
exit 0
