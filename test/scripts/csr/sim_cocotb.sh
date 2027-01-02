#!/usr/bin/env bash
# sim_cocotb.sh — Self-checking Python / cocotb CSR driver verification script
#
# Phase 1 (always runs if python3 is installed):
#   Imports the generated ks_csr_csr.py driver directly in Python 3 and verifies
#   all 9 registers, both cocotbext-axi bus APIs (read_dword/write_dword and
#   read/write bytes), base_addr offsetting, pack/unpack, field read-modify-write,
#   check_reset_values (with and without skip), and unknown-register KeyError.
#
# Phase 2 (runs automatically when cocotb + cocotbext-axi + a simulator are installed):
#   Launches a live cocotb co-simulation driving the generated ks_csr.sv DUT over
#   AXI4-Lite using cocotbext.axi.AxiLiteMaster + generated KsCsrCsr.
#   Override simulator with SIM=verilator|icarus|ghdl (default: verilator).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/rtlstudio/oss-cad-suite/bin:$HOME/oss-cad-suite/bin:$PATH"

if ! command -v python3 >/dev/null 2>&1; then
  echo "[sim_cocotb] SKIP: python3 not found on PATH"
  exit 77
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[sim_cocotb] ERROR: node not found on PATH" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rtl-csr-cocotb-XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "[sim_cocotb] Using $(python3 --version)"

# 1. Generate SystemVerilog DUT + Python/cocotb driver
node "$SCRIPT_DIR/_generate_csr_collateral.js" \
  --out "$WORK_DIR/gen" \
  --language systemverilog \
  --reset-polarity activeLow \
  --reset-type sync \
  --wstrb true \
  --field-naming ra \
  --unmapped slverr \
  --cocotb true

# 2. Phase 1: Standalone Python 3 self-check of ks_csr_csr.py
echo "[sim_cocotb] Phase 1: Running standalone Python 3 driver self-check..."
python3 - "$WORK_DIR/gen" << 'PYEOF'
import asyncio, sys

sys.path.insert(0, sys.argv[1])
import ks_csr_csr as mod


class MockDwordBus:
    def __init__(self, base):
        self.base = base
        self.mem = {base + r.address: r.reset for r in mod.REGISTERS.values()}

    async def read_dword(self, addr):
        return self.mem.get(addr, 0)

    async def write_dword(self, addr, value):
        self.mem[addr] = value & 0xFFFFFFFF


class MockBytesBus:
    def __init__(self, base):
        self.base = base
        self.mem = {base + r.address: r.reset for r in mod.REGISTERS.values()}

    async def read(self, addr, length):
        assert length == 4
        return self.mem.get(addr, 0).to_bytes(4, "little")

    async def write(self, addr, data):
        assert len(data) == 4
        self.mem[addr] = int.from_bytes(data, "little")


async def run_tests():
    # 1. Register map & reset values
    assert mod.ADDR_WIDTH == 6
    assert mod.DATA_WIDTH == 32
    assert len(mod.REGISTERS) == 9
    assert mod.REGISTERS["id"].reset == 0xCAFEBABE
    assert mod.REGISTERS["ctrl_a"].reset == 0xA5001231
    assert mod.REGISTERS["ctrl_b"].reset == 0x00005A00
    assert mod.REGISTERS["flags"].reset == 0x00000F1F
    assert mod.REGISTERS["rdact"].reset == 0x0000002A
    assert mod.REGISTERS["full_reg"].reset == 0x13579BDF

    # 2. pack / unpack round-trip on multi-field lane-crossing register
    ctrl_a_spec = mod.REGISTERS["ctrl_a"]
    packed = ctrl_a_spec.pack(en=1, thresh=0xABC, hi_byte=0x5E)
    assert packed == 0x5E00ABC1, hex(packed)
    unpacked = ctrl_a_spec.unpack(packed)
    assert unpacked == {"en": 1, "thresh": 0xABC, "hi_byte": 0x5E}, unpacked

    # 3. Exercise both read_dword/write_dword and read/write(bytes) bus styles with base_addr
    for bus_cls in (MockDwordBus, MockBytesBus):
        base = 0x4000_0000
        bus = bus_cls(base)
        csr = mod.KsCsrCsr(bus, base_addr=base)

        assert await csr.check_reset_values() == {}
        await csr.write_field("ctrl_a", "thresh", 0x777)
        assert await csr.read_field("ctrl_a", "thresh") == 0x777
        assert await csr.read_field("ctrl_a", "hi_byte") == 0xA5
        assert await csr.read_field("ctrl_a", "en") == 1
        assert await csr.read_reg("ctrl_a") == 0xA5007771

        # Mismatch detection and skip list
        mismatches = await csr.check_reset_values()
        assert list(mismatches.keys()) == ["ctrl_a"], mismatches
        assert await csr.check_reset_values(skip=("ctrl_a",)) == {}

        # Unknown register must raise KeyError
        try:
            csr.get_register("does_not_exist")
            raise AssertionError("Expected KeyError for unknown register")
        except KeyError:
            pass

    print("PYTHON_DRIVER_SELF_CHECK_PASS")


asyncio.run(run_tests())
PYEOF

# 3. Phase 2: Live cocotb + cocotbext-axi co-simulation if installed
if python3 -c "import cocotb, cocotbext.axi" >/dev/null 2>&1; then
  SIM="${SIM:-verilator}"
  echo "[sim_cocotb] Phase 2: cocotb + cocotbext-axi detected; running live co-simulation with SIM=$SIM..."

  cat > "$WORK_DIR/gen/test_ks_csr_cocotb.py" << 'PYEOF'
import cocotb
from cocotb.clock import Clock
from cocotb.triggers import RisingEdge
from cocotbext.axi import AxiLiteBus, AxiLiteMaster
from ks_csr_csr import KsCsrCsr


@cocotb.test()
async def test_ks_csr_end_to_end(dut):
    cocotb.start_soon(Clock(dut.aclk, 10, units="ns").start())

    dut.aresetn.value = 0
    dut.live_cnt_stat_ip.value = 0xDEAD_BEEF
    dut.f_w1c_flags_ip.value = 0
    dut.f_w1c_flags_we.value = 0
    dut.f_rc_rdact_ip.value = 0
    dut.f_rc_rdact_we.value = 0

    for _ in range(3):
        await RisingEdge(dut.aclk)
    dut.aresetn.value = 1
    await RisingEdge(dut.aclk)

    axil = AxiLiteMaster(AxiLiteBus.from_prefix(dut, "s_axi"), dut.aclk, dut.aresetn, reset_active_level=False)
    csr = KsCsrCsr(axil)

    # Check reset values (skip live HW wire-through 'stat' and read-destructive 'rdact')
    mismatches = await csr.check_reset_values(skip=("stat", "rdact"))
    assert mismatches == {}, f"Unexpected reset mismatches: {mismatches}"

    # Live status wire-through
    assert await csr.read_reg("stat") == 0xDEAD_BEEF
    dut.live_cnt_stat_ip.value = 0x1122_3344
    await RisingEdge(dut.aclk)
    assert await csr.read_reg("stat") == 0x1122_3344

    # Field read-modify-write on lane-crossing thresh
    await csr.write_field("ctrl_a", "thresh", 0xBCE)
    assert await csr.read_field("ctrl_a", "thresh") == 0xBCE
    assert await csr.read_field("ctrl_a", "hi_byte") == 0xA5
    assert int(dut.thresh_ctrl_a.value) == 0xBCE

    # RW1C / RW1S / RW0C
    await csr.write_reg("flags", 0x0000_0E43)
    assert await csr.read_reg("flags") == 0x0000_0E5C

    # RC / RS side effects
    assert await csr.read_reg("rdact") == 0x0000_002A
    assert await csr.read_reg("rdact") == 0x0000_00F0
PYEOF

  cat > "$WORK_DIR/gen/Makefile" << EOF
SIM ?= $SIM
TOPLEVEL_LANG ?= verilog
VERILOG_SOURCES += $WORK_DIR/gen/ks_csr.sv
TOPLEVEL = ks_csr
MODULE = test_ks_csr_cocotb
include \$(shell cocotb-config --makefiles)/Makefile.sim
EOF

  (cd "$WORK_DIR/gen" && make SIM="$SIM")
  echo "[sim_cocotb] PASS (Phase 1 Python driver + Phase 2 live cocotb co-simulation via $SIM)"
else
  echo "[sim_cocotb] NOTE: cocotb / cocotbext-axi not installed — Phase 2 live co-sim skipped (install with: pip install cocotb cocotbext-axi)"
  echo "[sim_cocotb] PASS (Phase 1 Python 3 driver self-check)"
fi
