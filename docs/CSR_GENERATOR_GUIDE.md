# RTLStudio AXI4-Lite CSR Register Generator — User Guide

The **RTLStudio AXI4-Lite CSR Register Generator** converts CSV register maps (`*_blocks.csv` and `*_registers.csv`) into lint-clean, synthesizable 32-bit AXI4-Lite slave RTL (**SystemVerilog**, **Verilog-2005**, or **VHDL**) alongside optional **SystemRDL 2.0** (`.rdl`), **Python / cocotb** (`_csr.py`), and **C / C++ Header** (`_regs.h`) collateral — all directly inside VS Code with zero external dependencies.

---

## 1. Quick Start

1. Place your CSR block map (`*_blocks.csv`) and register/field definitions (`*_registers.csv`) in the same folder.
2. Open **Settings (`Cmd+,` / `Ctrl+,`) → Extensions → RTLStudio** and pick your primary HDL output language (`rtlStudio.csrOutputLanguage`: `systemverilog`, `verilog`, or `vhdl`) plus any optional companion outputs (`rtlStudio.csrGenerateSystemRdl`, `rtlStudio.csrGenerateCocotb`, `rtlStudio.csrGenerateCHeader`).
3. Trigger generation from any of three entry points:
   - **Explorer right-click:** Right-click either `.csv` file (or multi-select both) → **RTLStudio: Generate AXI4-Lite Registers from CSR CSV**.
   - **Editor right-click:** With a `.csv` file open, right-click inside the editor → **RTLStudio: Generate AXI4-Lite Registers from CSR CSV**.
   - **Tasks sidebar / Command Palette:** Click **Generate AXI4-Lite Registers (CSR CSV)** in the **Tasks** view, or run `RTLStudio: Generate AXI4-Lite Registers from CSR CSV`.
4. When only one CSV is selected, RTLStudio automatically discovers sibling CSV files in the same folder whose headers contain `Register Name` or `Block Name`.
5. If no `csv.js` exists in that folder, RTLStudio automatically creates a default `csv.js` mapping script before parsing.
6. After passing intrinsic DRC checks, RTLStudio writes the generated files next to your CSVs, indexes the generated RTL into the project hierarchy, opens the primary RTL file in the editor, and logs a full summary (including any warnings) to **Output → RTL Studio**.

---

## 2. Input CSV Schemas

The generator uses a two-table CSV convention separating **register/field definitions** from **block address-map instantiations** (both tables may also be combined if all columns are present). Header matching is **case-insensitive** and **whitespace-insensitive** (UTF-8 BOM safe).

### 2.1 Registers & Fields CSV (`*_registers.csv`)

Each row defines a register and one of its bit fields. Repeat the same `Register Name` across consecutive rows to declare multiple fields within a single register. If a register has no `Field Name` column or value, RTLStudio creates a single full-width field named `data` at offset `0`.

| Canonical Header | Required | Default | Description |
| :--- | :---: | :---: | :--- |
| `Register Name` | Yes | — | Unique register component name referenced by `Block Component Name`. |
| `Register Width` | No | `32` | Bit width of the register (`1`–`64`; AXI4-Lite bus width is `32`). |
| `Register Access` | No | `rw` | Default software (AXI4-Lite) access mode inherited by fields that omit `Field Access`. |
| `Register HW Access` | No | `ro` | Default hardware access mode inherited by fields that omit `Field HW Access`. |
| `Register Reset Value` | No | `0x0` | Register-level reset value (decimal, `0x` hex, or `0b` binary; underscores allowed). Used to slice defaults for fields omitting `Field Reset Value`. |
| `Register Description` | No | `""` | Human-readable register description (emitted in SystemRDL `desc` and Python doc metadata). |
| `Register Is External` | No | `false` | Optional external-register flag (`true`/`1`/`yes`). |
| `Field Name` | No | `data` | Field identifier within the register. |
| `Field Offset` | No | `0` | LSB bit position within the register (`0`–`31`). |
| `Field Width` | No | `Register Width` | Field width in bits (`1`–`32`). |
| `Field Access` | No | `Register Access` | Field-specific software access mode (see [Section 5](#5-register--field-access-modes)). |
| `Field HW Access` | No | `Register HW Access` | Field-specific hardware access mode (see [Section 5](#5-register--field-access-modes)). |
| `Field Reset Value` | No | Sliced from register reset | Field-specific reset value (`0x...`, `0b...`, or decimal). |
| `Field Description` | No | `""` | Human-readable field description. |
| `Field Is Reserved` | No | `false` | Marks reserved fields (`true`/`1`/`yes`). |
| `Field Default Readvalue` | No | `0` | Optional default read value metadata. |

Example `my_registers.csv`:
```csv
Register Name,Register Width,Register Access,Register HW Access,Register Reset Value,Field Name,Field Offset,Field Width,Field Access,Field HW Access,Field Reset Value,Field Description
reg_build_id,32,ro,ro,0x20270101,build_id,0,32,ro,ro,0x20270101,Constant build identifier
reg_ctrl,32,rw,ro,0x00000001,enable,0,1,rw,ro,0x1,Global block enable
reg_ctrl,32,rw,ro,0x00000001,mode,1,3,rw,ro,0x0,Operating mode select
reg_irq_status,32,rw1c,rw,0x00000000,err_flag,0,1,rw1c,rw,0x0,Write-1-to-clear error flag
reg_rx_count,32,ro,wo,0x00000000,rx_cnt,0,32,ro,wo,0x0,Live hardware packet counter
```

### 2.2 Blocks & Address Map CSV (`*_blocks.csv`)

Each row instantiates a register component at a byte address inside a named register block. Multiple blocks in the same CSV emit separate output file sets (one per block).

| Canonical Header | Required | Default | Description |
| :--- | :---: | :---: | :--- |
| `Block Name` | Yes | — | Top-level module/entity/addrmap name (must not be a Verilog/VHDL reserved keyword). |
| `Block Component Name` | Yes | — | Matches `Register Name` in `*_registers.csv`. |
| `Block Instance Name` | No | `Block Component Name` | Instance name of the register inside the block. |
| `BlockMap Name` | No | `Default` | Logical address map name. |
| `BlockMap Instance Name` | No | `Block Instance Name` | Address-map instance name (used for address constants, port suffixes, RDL instance names, and C/Python identifiers). |
| `BlockMap Instance Address` | Yes | — | Byte offset from block base (`0x00`, `0x04`, `0x08`, ...). Non-4-byte-aligned addresses trigger a DRC warning. |
| `Block Description` | No | `""` | Human-readable block description. |

Example `my_blocks.csv`:
```csv
Block Name,Block Component Name,Block Instance Name,BlockMap Name,BlockMap Instance Name,BlockMap Instance Address
demo_csr,reg_build_id,build_id,Default,build_id,0x00
demo_csr,reg_ctrl,ctrl,Default,ctrl,0x04
demo_csr,reg_irq_status,irq_status,Default,irq_status,0x08
demo_csr,reg_rx_count,rx_count,Default,rx_count,0x0C
```

---

## 3. Customizing `csv.js` Mapping Scripts

RTLStudio supports Register Assistant-compatible `csv.js` mapping scripts so you can map arbitrary company CSV column headers or custom access-mode names without modifying your CSVs.

- **Auto-Creation:** If `csv.js` is not present in the CSV folder, RTLStudio automatically creates a ready-to-edit `csv.js` on the first run. You can also generate one explicitly via **RTLStudio: Create Default CSR csv.js Mapping** (`rtlStudio.createCsrCsvJs`).
- **Safe Static Parsing:** RTLStudio parses `colMapping.put(...)` and `match(access, ...)` switch statements statically without executing untrusted JavaScript.

### Custom Column Headers
Map your custom CSV header string to any canonical `CSVImport.COLUMNS.<key>`:
```javascript
colMapping.put("Reg Title", CSVImport.COLUMNS.regName);
colMapping.put("SW Policy", CSVImport.COLUMNS.fieldAccess);
colMapping.put("Offset Bytes", CSVImport.COLUMNS.blockMapInstanceAddress);
```

### Custom Access-Mode Aliases
Add `case` labels returning a `RAAccessType` enum inside `match(access, name, map)`:
```javascript
case "W1C_STICKY":
  return RAAccessType.RW_WRITE_1_TO_CLEAR;
case "PULSE_SET":
  return RAAccessType.RW_WRITE_1_TO_SET;
```

Supported `RAAccessType` enums: `READ_WRITE`, `READ_ONLY`, `WRITE_ONLY`, `RW_WRITE_1_TO_CLEAR`, `WRITE_1_TO_CLEAR`, `RW_WRITE_1_TO_SET`, `WRITE_1_TO_SET`, `RW_WRITE_0_TO_CLEAR`, `WRITE_0_TO_CLEAR`, `READ_CLEAR`, `READ_SET`, `NO_ACCESS`, `NONE`.

---

## 4. Global Settings Reference

All 9 CSR generator settings are scoped to VS Code **Global Settings** (`scope: "application"`, mirrored in `.rtl-studio.json` and `rtlStudio.exportSettings`). Open **Settings → Extensions → RTLStudio** and filter by `csr`:

| Setting | Type | Options | Default | Description |
| :--- | :---: | :--- | :---: | :--- |
| `rtlStudio.csrOutputLanguage` | `string` | `systemverilog`, `verilog`, `vhdl` | `"systemverilog"` | Primary synthesizable AXI4-Lite RTL output language (`<block>.sv`, `<block>.v`, or `<block>.vhd`). |
| `rtlStudio.csrResetPolarity` | `string` | `activeLow`, `activeHigh` | `"activeLow"` | Reset port name and active level: `activeLow` emits `aresetn` (active `0`); `activeHigh` emits `areset` (active `1`). |
| `rtlStudio.csrResetType` | `string` | `sync`, `async` | `"sync"` | Flip-flop reset style: synchronous (`always_ff @(posedge aclk)` / `process (aclk)`) or asynchronous (`posedge aclk or negedge aresetn` / `process (aclk, aresetn)`). |
| `rtlStudio.csrEnableWstrb` | `boolean` | `true`, `false` | `true` | Enables AXI4-Lite `s_axi_wstrb[3:0]` per-byte-lane write gating (fields spanning multiple byte lanes are automatically split per byte lane). When `false`, full 32-bit `s_axi_wdata` slices are written unconditionally. |
| `rtlStudio.csrFieldNaming` | `string` | `ra`, `compact` | `"ra"` | Hardware port naming style: `ra` uses `<field>_<instance>` (inputs `<field>_<instance>_ip`); `compact` uses bare `<field>` (inputs `<field>_in`), auto-appending `_<instance>` only when two registers share the same field name. |
| `rtlStudio.csrUnmappedResponse` | `string` | `slverr`, `okay` | `"slverr"` | AXI4-Lite `s_axi_bresp` / `s_axi_rresp` response on unmapped addresses: `slverr` (`2'b10`) or `okay` (`2'b00`). Unmapped reads always return `0x00000000`. |
| `rtlStudio.csrGenerateSystemRdl` | `boolean` | `true`, `false` | `false` | Also emit a **SystemRDL 2.0** address map (`<block>.rdl`) alongside the RTL. |
| `rtlStudio.csrGenerateCocotb` | `boolean` | `true`, `false` | `false` | Also emit a **Python / cocotb** async register model (`<block>_csr.py`) compatible with `cocotbext-axi` `AxiLiteMaster`. |
| `rtlStudio.csrGenerateCHeader` | `boolean` | `true`, `false` | `false` | Also emit a **C / C++ Header** (`<block>_regs.h`) with offsets, shift/mask/get/set macros, and `static inline` volatile MMIO accessors. |

---

## 5. Register & Field Access Modes

Every field has an independent **Software (AXI4-Lite) Access Mode** and **Hardware Access Mode**.

### 5.1 Software (AXI4-Lite) Access Modes

| Canonical Mode | Accepted CSV Aliases (case-insensitive) | SW Read Behavior | SW Write Behavior | RTL Storage Flop | SystemRDL 2.0 Properties |
| :--- | :--- | :--- | :--- | :---: | :--- |
| `rw` | `RW`, `READ-WRITE`, `READ_WRITE` | Returns stored value | Writes `wdata` (gated by `wstrb` if enabled) | Yes | `sw = rw;` |
| `ro` | `RO`, `R`, `READ-ONLY`, `READ_ONLY` | Returns HW input port (if `hw=wo`/`rw`) or constant reset literal (if `hw=ro`/`none`) | Ignored (no flop update) | No (wire-through or constant) | `sw = r;` |
| `wo` | `WO`, `W`, `WRITE-ONLY`, `WRITE_ONLY` | Returns `0` (omitted from read mux) | Writes `wdata` into flop | Yes | `sw = w;` |
| `rw1c` | `RW1C`, `W1C`, `READ-WRITE-1-TO-CLEAR`, `RW_WRITE_1_TO_CLEAR` | Returns stored value | Bitwise clear-on-1: `q <= q & ~wdata` | Yes | `sw = rw; onwrite = woclr;` |
| `rw1s` | `RW1S`, `W1S`, `READ-WRITE-1-TO-SET`, `RW_WRITE_1_TO_SET` | Returns stored value | Bitwise set-on-1: `q <= q \| wdata` | Yes | `sw = rw; onwrite = woset;` |
| `rw0c` | `RW0C`, `W0C`, `READ-WRITE-0-TO-CLEAR`, `RW_WRITE_0_TO_CLEAR` | Returns stored value | Bitwise clear-on-0: `q <= q & wdata` | Yes | `sw = rw; onwrite = wzc;` |
| `rc` | `RC`, `READ-CLEAR`, `READ_CLEAR` | Returns current value, then clears flop to `0` on `rd_fire` | Ignored | Yes | `sw = r; onread = rclr;` |
| `rs` | `RS`, `READ-SET`, `READ_SET` | Returns current value, then sets flop to all `1`s on `rd_fire` | Ignored | Yes | `sw = r; onread = rset;` |
| `none` | `NONE`, `NO-ACCESS`, `NO_ACCESS` | Returns `0` | Ignored | No | `sw = na;` |

### 5.2 Hardware Access Modes & Generated Ports

| HW Access Mode | Meaning | Generated RTL Ports (`ra` naming) | Generated RTL Ports (`compact` naming) | SystemRDL 2.0 |
| :--- | :--- | :--- | :--- | :--- |
| `ro` | Hardware reads register value | `output <base>` (when flop exists) | `output <base>` (when flop exists) | `hw = r;` |
| `wo` | Hardware drives status value into CSR | `input <base>_ip` | `input <base>_in` | `hw = w;` |
| `rw` | Hardware both reads and updates register | `output <base>`, `input <base>_ip`, `input <base>_we` (when flop exists) | `output <base>`, `input <base>_in`, `input <base>_we` (when flop exists) | `hw = rw; we;` |
| `none` | No hardware port (SW-only scratchpad or constant) | None (internal `<base>_q` flop if SW-writable) | None (internal `<base>_q` flop if SW-writable) | `hw = na;` |

### 5.3 SW + HW Interaction & Priority Rules

- **SW Priority Over HW Write Enable:** When a field has both a storage flop (`hasFlop`) and `hw=rw`, the generated flop checks the AXI4-Lite software transaction (`wr_fire` for `rw`/`wo`/`rw1c`/`rw1s`/`rw0c`, or `rd_fire` for `rc`/`rs`) in the `if` branch and the hardware write-enable (`<base>_we`) in the `else if` branch. Software writes/read-clears take deterministic single-cycle priority on simultaneous cycles.
- **Constant Read-Only Fields (`sw=ro`, `hw=ro` or `hw=none`):** No flip-flop and no hardware ports are emitted. The read mux returns the field's exact reset value literal (for example, a build ID or hardware version register). A non-blocking DRC warning is logged to confirm this is intentional.
- **Pure Wire-Through Status Fields (`sw=ro`, `hw=wo`):** No flip-flop is emitted; `<base>_ip` (or `<base>_in`) feeds directly into the registered AXI4-Lite read mux (`s_axi_rdata`).

---

## 6. AXI4-Lite Bus Architecture & Port Naming

### 6.1 AXI4-Lite Slave Interface
Every generated RTL module/entity exposes:
- Parameters / Generics: `ADDR_WIDTH` (auto-sized to cover the highest byte offset, minimum 4 bits) and `DATA_WIDTH` (`32`).
- Clock & Reset: `aclk`, plus `aresetn` (`activeLow`) or `areset` (`activeHigh`).
- Standard 5-channel AXI4-Lite slave ports: `s_axi_awaddr`, `s_axi_awprot`, `s_axi_awvalid`, `s_axi_awready`, `s_axi_wdata`, `s_axi_wstrb`, `s_axi_wvalid`, `s_axi_wready`, `s_axi_bresp`, `s_axi_bvalid`, `s_axi_bready`, `s_axi_araddr`, `s_axi_arprot`, `s_axi_arvalid`, `s_axi_arready`, `s_axi_rdata`, `s_axi_rresp`, `s_axi_rvalid`, `s_axi_rready`.
- **Decoupled AW/W Capture:** `s_axi_awvalid` and `s_axi_wvalid` may arrive on the same cycle or in either order (`AW` before `W`, or `W` before `AW`). Both are captured independently and fire together when both are present and `s_axi_bvalid` is low.
- **Word-Aligned Address Decoding:** Addresses are decoded on `{addr[ADDR_WIDTH-1:2], 2'b00}`.
- **Lint-Clean Unused Signal Handling:** In SystemVerilog and Verilog-2005, unused protection and low address bits (`s_axi_awprot`, `s_axi_arprot`, `s_axi_araddr[1:0]`, `wr_addr[1:0]`, and `wr_strb` when `WSTRB` is disabled) are folded into `_unused_ok` so generated RTL passes `verilator --lint-only -Wall` with zero warnings.

### 6.2 Field Port Naming (`ra` vs `compact`)

For a field `enable` inside register instance `ctrl`:
- **`ra` (default):** `enable_ctrl` (output), `enable_ctrl_ip` (HW input), `enable_ctrl_we` (HW write-enable).
- **`compact`:** `enable` (output), `enable_in` (HW input), `enable_we` (HW write-enable). If another register in the same block also defines a field named `enable`, RTLStudio automatically disambiguates both as `enable_<instance>`.

---

## 7. Intrinsic DRC Checks

Before emitting any files, RTLStudio runs built-in Design Rule Checks (modeled on Register Assistant intrinsic checks):

| Severity | Check |
| :---: | :--- |
| **Error** | Missing or unreadable CSV files, or unrecognized CSV schema (missing `Register Name` and `Block Name`). |
| **Error** | No block definitions found. |
| **Error** | Register width outside `1..64`. |
| **Error** | Field bit range `[offset + width - 1 : offset]` out of register bounds or `width <= 0`. |
| **Error** | Overlapping bit fields within the same register. |
| **Error** | Unsupported SW access mode or HW access mode. |
| **Error** | Block name is a reserved Verilog/SystemVerilog/VHDL keyword. |
| **Error** | Block references an undefined `Block Component Name`. |
| **Error** | Invalid/negative register address, duplicate register byte offset, or duplicate instance name within a block. |
| **Warning** | Register width is not `32` bits (AXI4-Lite data bus is 32-bit). |
| **Warning** | Register address is not 4-byte aligned (`address % 4 != 0`). |
| **Warning** | Field has `sw=ro` and `hw=ro` (emitted as constant reset value). |

Generation aborts cleanly if any **Error** is present; **Warnings** are logged to **Output → RTL Studio** without blocking file generation.

---

## 8. Output Formats & Usage Examples

### 8.1 SystemVerilog (`.sv`), Verilog-2005 (`.v`) & VHDL (`.vhd`)
- **`<block>.sv`**: Uses `logic`, `always_ff`, `always_comb`, `localparam logic [ADDR_WIDTH-1:0]`, and `'0` literals. Verified with `verilator --lint-only -Wall` and `yosys read_verilog -sv`.
- **`<block>.v`**: Pure IEEE 1364-2005 Verilog using `wire`/`reg`, `always @(*)`, `always @(posedge aclk ...)`, and `{DATA_WIDTH{1'b0}}` replications.
- **`<block>.vhd`**: Pure IEEE `std_logic_1164` / `numeric_std` VHDL entity + `architecture rtl`, using internal `<field>_q` signals so output ports can be read back cleanly in `p_rd_mux` under VHDL-93/2008.

### 8.2 SystemRDL 2.0 (`<block>.rdl`)
Enable via `rtlStudio.csrGenerateSystemRdl: true`. Emits a standards-compliant SystemRDL 2.0 `addrmap` compatible with PeakRDL (`peakrdl-html`, `peakrdl-uvm`, `peakrdl-regblock`, `peakrdl-cheader`, etc.):

```rdl
addrmap demo_csr {
  default regwidth = 32;
  default accesswidth = 32;

  reg {
    field {
      desc = "Write-1-to-clear error flag";
      sw = rw;
      hw = rw;
      onwrite = woclr;
      we;
      reset = 1'h0;
    } err_flag[0:0];
  } irq_status @ 0x8;
};
```

### 8.3 Python / cocotb Register Model (`<block>_csr.py`)
Enable via `rtlStudio.csrGenerateCocotb: true`. Emits a self-contained Python 3 module with `ADDR_*` constants, immutable `FieldSpec` and `RegisterSpec` dataclasses (`extract`, `encode`, `insert`, `pack`, `unpack`), a `REGISTERS` dictionary, and an async `<PascalBlock>Csr` (aliased as `CsrBlock`) driver class compatible with `cocotbext-axi`'s `AxiLiteMaster` (both `read_dword`/`write_dword` and raw `read(addr, 4)`/`write(addr, bytes)`):

```python
import cocotb
from cocotbext.axi import AxiLiteBus, AxiLiteMaster
from demo_csr_csr import DemoCsrCsr

@cocotb.test()
async def test_csr(dut):
    axil = AxiLiteMaster(
        AxiLiteBus.from_prefix(dut, "s_axi"),
        dut.aclk,
        dut.aresetn,
        reset_active_level=False,
    )
    csr = DemoCsrCsr(axil, base_addr=0x0)

    # Verify reset values across all readable registers
    mismatches = await csr.check_reset_values(skip=("rx_count",))
    assert not mismatches, f"Reset mismatches: {mismatches}"

    # Field-level read-modify-write and typed register helpers
    await csr.write_field("ctrl", "mode", 3)
    mode = await csr.read_field("ctrl", "mode")
    assert mode == 3

    # Direct per-register async methods
    raw = await csr.read_build_id()
    await csr.write_irq_status(0x1)
```

### 8.4 C / C++ Register Header (`<block>_regs.h`)
Enable via `rtlStudio.csrGenerateCHeader: true`. Emits a C99/C++11-compatible header with `#ifndef` include guards, `extern "C"`, precomputed 32-bit field masks (avoiding `1U << 32` undefined behavior on 32-bit fields), `OFFSET`/`RESET`/`SHIFT`/`WIDTH`/`MASK`/`GET`/`SET` macros, and `static inline` volatile MMIO accessors (`<block>_read32`, `<block>_write32`, `<block>_rmw32`):

```c
#include "demo_csr_regs.h"

void init_demo(uintptr_t base) {
    uint32_t id = demo_csr_read32(base, DEMO_CSR_BUILD_ID_OFFSET);
    (void)id;

    /* Set mode=3 while preserving other bits in ctrl */
    demo_csr_rmw32(
        base,
        DEMO_CSR_CTRL_OFFSET,
        DEMO_CSR_CTRL_MODE_MASK,
        DEMO_CSR_CTRL_MODE_SET(3U)
    );

    /* Extract a field from a register value */
    uint32_t ctrl_val = demo_csr_read32(base, DEMO_CSR_CTRL_OFFSET);
    uint32_t mode = DEMO_CSR_CTRL_MODE_GET(ctrl_val);
    (void)mode;
}
```
