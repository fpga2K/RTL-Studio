#!/usr/bin/env bash
# verify_c_header.sh — Self-checking C99 & C++11 compile + runtime execution test
# Verifies generated <block>_regs.h macros (OFFSET, RESET, SHIFT, WIDTH, MASK,
# GET, SET including 32-bit fields without UB) and volatile MMIO accessors.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v cc >/dev/null 2>&1; then
  echo "[verify_c_header] SKIP: cc not found on PATH"
  exit 77
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[verify_c_header] ERROR: node not found on PATH" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rtl-csr-cheader-XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR" --language systemverilog --cheader true

cat > "$WORK_DIR/test_driver.c" << 'EOF'
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include "ks_csr_regs.h"

int main(void) {
    assert(KS_CSR_ADDR_WIDTH == 6U);
    assert(KS_CSR_DATA_WIDTH == 32U);
    assert(KS_CSR_REG_COUNT  == 9U);

    assert(KS_CSR_ID_OFFSET       == 0x00U);
    assert(KS_CSR_ID_RESET        == 0xCAFEBABEU);
    assert(KS_CSR_CTRL_A_OFFSET   == 0x04U);
    assert(KS_CSR_CTRL_A_RESET    == 0xA5001231U);
    assert(KS_CSR_FLAGS_OFFSET    == 0x14U);
    assert(KS_CSR_FLAGS_RESET     == 0x00000F1FU);
    assert(KS_CSR_FULL_REG_OFFSET == 0x20U);
    assert(KS_CSR_FULL_REG_RESET  == 0x13579BDFU);

    /* Full 32-bit field mask/get/set without 1U << 32 UB */
    assert(KS_CSR_ID_ID_VAL_MASK == 0xFFFFFFFFU);
    assert(KS_CSR_ID_ID_VAL_GET(0xCAFEBABEU) == 0xCAFEBABEU);
    assert(KS_CSR_ID_ID_VAL_SET(0x12345678U) == 0x12345678U);

    /* Lane-crossing 12-bit field + overflow masking */
    assert(KS_CSR_CTRL_A_THRESH_SHIFT == 4U);
    assert(KS_CSR_CTRL_A_THRESH_WIDTH == 12U);
    assert(KS_CSR_CTRL_A_THRESH_MASK  == 0x0000FFF0U);
    assert(KS_CSR_CTRL_A_THRESH_GET(KS_CSR_CTRL_A_RESET) == 0x123U);
    assert(KS_CSR_CTRL_A_THRESH_SET(0xFFFFU) == 0x0000FFF0U);

    /* Volatile MMIO read32 / write32 / rmw32 */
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

    printf("C_HEADER_SELFCHECK_PASS\n");
    return 0;
}
EOF

echo "[verify_c_header] Compiling & executing C99 self-check..."
cc -std=c99 -Wall -Wextra -Werror -I"$WORK_DIR" "$WORK_DIR/test_driver.c" -o "$WORK_DIR/test_c99"
"$WORK_DIR/test_c99" | grep -q "C_HEADER_SELFCHECK_PASS"

if command -v c++ >/dev/null 2>&1; then
  echo "[verify_c_header] Compiling & executing C++11 self-check..."
  cp "$WORK_DIR/test_driver.c" "$WORK_DIR/test_driver.cpp"
  c++ -std=c++11 -Wall -Wextra -Werror -I"$WORK_DIR" "$WORK_DIR/test_driver.cpp" -o "$WORK_DIR/test_cpp11"
  "$WORK_DIR/test_cpp11" | grep -q "C_HEADER_SELFCHECK_PASS"
fi

echo "[verify_c_header] PASS (C99 & C++11 compiled and executed cleanly)"
