# CSR Generator Self-Checking Simulation Scripts

Standalone, self-checking verification scripts for RTL Studio's AXI4-Lite CSR Generator (`src/csrGenerator.js`), with one dedicated script per simulator/toolchain.

Each script generates a 9-register "kitchen-sink" CSR block (`ks_csr`) via `_generate_csr_collateral.js` covering every software access mode (`ro`, `rw`, `wo`, `rw1c`, `rw1s`, `rw0c`, `rc`, `rs`, `none`), hardware access mode (`ro`, `wo`, `rw`, `none`), lane-crossing `WSTRB` fields, AXI4-Lite AW/W channel skew (simultaneous, AW-before-W, W-before-AW), SW-over-HW priority, reset polarity/type (`activeLow`/`activeHigh`, `sync`/`async`), field naming (`ra`/`compact`), and unmapped address response (`SLVERR`/`OKAY`).

## Scripts

| Script | Tool / Simulator | What It Verifies |
| :--- | :--- | :--- |
| `sim_verilator.sh` | Verilator (`verilator --lint-only -Wall` + `--binary`) | Strict lint on 4 SV/Verilog variants + 3 live behavioral simulations (SV Variant A, SV Variant B, Verilog-2005 Variant A) |
| `sim_iverilog.sh` | Icarus Verilog (`iverilog -g2005 -Wall` + `vvp`) | Strict Verilog-2005 compile + live behavioral simulations of Variant A and Variant B |
| `sim_ghdl.sh` | GHDL (`ghdl -a/-e/-r --std=08 --assert-level=error`) | VHDL-2008 analysis, elaboration, and live behavioral simulations of Variant A and Variant B |
| `sim_yosys.sh` | Yosys (`read_verilog`, `hierarchy`, `proc`, `opt`, `check -assert`) | Synthesis elaboration and zero-error structural check across 4 SV and Verilog-2005 control permutations |
| `sim_cocotb.sh` | Python 3 + optional `cocotb` / `cocotbext-axi` | Phase 1 (always): Python 3 self-check of `ks_csr_csr.py` (`pack`/`unpack`, field RMW, `check_reset_values`, both bus APIs). Phase 2 (when installed): live AXI4-Lite co-simulation against `ks_csr.sv` |
| `verify_c_header.sh` | `cc` (`-std=c99 -Werror`) & `c++` (`-std=c++11 -Werror`) | Strict C99 & C++11 compile and runtime assertion check of `ks_csr_regs.h` (offsets, masks, shifts, `FIELD_GET`/`FIELD_SET`, reset constants) |
| `run_all.sh` | Master runner | Runs all 6 scripts and prints a `PASS` / `SKIP` / `FAIL` summary |

## Usage

Run everything installed on your machine:

```bash
./test/scripts/csr/run_all.sh
```

Or run an individual simulator script:

```bash
./test/scripts/csr/sim_verilator.sh
./test/scripts/csr/sim_iverilog.sh
./test/scripts/csr/sim_ghdl.sh
./test/scripts/csr/sim_yosys.sh
SIM=verilator ./test/scripts/csr/sim_cocotb.sh
./test/scripts/csr/verify_c_header.sh
```

## Exit Codes

- `0` — All checks passed.
- `77` — Tool/simulator not found on `PATH` (cleanly skipped by `run_all.sh`).
- Non-zero (other than `77`) — Compilation, lint, elaboration, or simulation assertion failure.
