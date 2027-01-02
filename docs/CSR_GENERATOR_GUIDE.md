# RTLStudio AXI4-Lite CSR Register Generator — Complete User Guide

The **RTLStudio AXI4-Lite CSR Register Generator** converts CSV register maps (`*_blocks.csv` and `*_registers.csv`) into lint-clean, synthesizable 32-bit AXI4-Lite slave RTL (**SystemVerilog**, **Verilog-2005**, or **VHDL**) alongside optional **SystemRDL 2.0** (`.rdl`), **Python / cocotb** (`_csr.py`), and **C / C++ Header** (`_regs.h`) collateral — all directly inside VS Code with zero external dependencies.

---

## Table of Contents
1. [Quick Start](#1-quick-start)
2. [Input CSV Schemas & Worked Example](#2-input-csv-schemas--worked-example)
3. [Customizing `csv.js` Mapping Scripts](#3-customizing-csvjs-mapping-scripts)
4. [Control Parameters (Global Settings) — Complete Reference & Examples](#4-control-parameters-global-settings--complete-reference--examples)
5. [Register & Field Access Modes (SW × HW Matrix)](#5-register--field-access-modes-sw--hw-matrix)
6. [AXI4-Lite Bus Protocol, Timing & Hardware Interfaces](#6-axi4-lite-bus-protocol-timing--hardware-interfaces)
7. [Intrinsic DRC Checks](#7-intrinsic-drc-checks)
8. [Output Formats & End-to-End Integration Examples](#8-output-formats--end-to-end-integration-examples)
9. [Troubleshooting & Best Practices](#9-troubleshooting--best-practices)

---

## 1. Quick Start

1. Place your CSR block map (`*_blocks.csv`) and register/field definitions (`*_registers.csv`) in the same folder.
2. Open **Settings (`Cmd+,` / `Ctrl+,`) → Extensions → RTLStudio** (or filter by `rtlStudio.csr`) and configure your primary HDL language (`rtlStudio.csrOutputLanguage`), bus/reset controls, and any optional companion outputs (`rtlStudio.csrGenerateSystemRdl`, `rtlStudio.csrGenerateCocotb`, `rtlStudio.csrGenerateCHeader`).
3. Run generation from any of three entry points:
   - **Explorer right-click:** Right-click either `.csv` file (or multi-select both) → **RTLStudio: Generate AXI4-Lite Registers from CSR CSV**.
   - **Editor right-click:** With a `.csv` file open, right-click inside the editor → **RTLStudio: Generate AXI4-Lite Registers from CSR CSV**.
   - **Tasks sidebar / Command Palette:** Click **Generate AXI4-Lite Registers (CSR CSV)** in the **Tasks** view, or run `RTLStudio: Generate AXI4-Lite Registers from CSR CSV`.
4. **Automatic Sibling Discovery:** Selecting only one CSV automatically discovers sibling `.csv` files in the same directory whose headers contain `Register Name` or `Block Name`.
5. **Automatic `csv.js` Creation:** If `csv.js` is absent, RTLStudio creates a default Register Assistant-compatible `csv.js` mapping script before parsing.
6. **DRC & Output:** After passing intrinsic DRC checks, RTLStudio writes all enabled outputs next to your CSVs, indexes the generated RTL into the project hierarchy, opens the primary RTL file in the editor, and logs a summary (including any DRC warnings) to **Output → RTL Studio**.

---

## 2. Input CSV Schemas & Worked Example

The generator uses a two-table CSV convention separating **register/field definitions** from **block address-map instantiations** (both tables may also be combined in a single CSV if all columns are present). Header matching is **case-insensitive**, **whitespace-insensitive**, and UTF-8 BOM safe.

### 2.1 Registers & Fields CSV (`*_registers.csv`)

Each row defines a register and one of its bit fields. Repeat the same `Register Name` across consecutive rows to declare multiple fields within a single register. If a register omits `Field Name`, RTLStudio automatically creates a single full-width field named `data` at offset `0`.

| Canonical Header | Required | Default | Description |
| :--- | :---: | :---: | :--- |
| `Register Name` | Yes | — | Unique register component name referenced by `Block Component Name`. |
| `Register Width` | No | `32` | Bit width of the register (`1`–`64`; AXI4-Lite bus width is `32`). |
| `Register Access` | No | `rw` | Default software (AXI4-Lite) access mode inherited by fields that omit `Field Access`. |
| `Register HW Access` | No | `ro` | Default hardware access mode inherited by fields that omit `Field HW Access`. |
| `Register Reset Value` | No | `0x0` | Register-level reset value (decimal, `0x` hex, or `0b` binary; underscores allowed). Used to slice defaults for fields omitting `Field Reset Value`. |
| `Register Description` | No | `""` | Human-readable register description (emitted in SystemRDL `desc` and Python metadata). |
| `Register Is External` | No | `false` | Optional external-register flag (`true`/`1`/`yes`). |
| `Field Name` | No | `data` | Field identifier within the register. |
| `Field Offset` | No | `0` | LSB bit position within the register (`0`–`31`). |
| `Field Width` | No | `Register Width` | Field width in bits (`1`–`32`). |
| `Field Access` | No | `Register Access` | Field-specific software access mode (see [Section 5](#5-register--field-access-modes-sw--hw-matrix)). |
| `Field HW Access` | No | `Register HW Access` | Field-specific hardware access mode (see [Section 5](#5-register--field-access-modes-sw--hw-matrix)). |
| `Field Reset Value` | No | Sliced from register reset | Field-specific reset value (`0x...`, `0b...`, or decimal). |
| `Field Description` | No | `""` | Human-readable field description. |
| `Field Is Reserved` | No | `false` | Marks reserved fields (`true`/`1`/`yes`). |
| `Field Default Readvalue` | No | `0` | Optional default read value metadata. |

### 2.2 Blocks & Address Map CSV (`*_blocks.csv`)

Each row instantiates a register component at a byte address inside a named register block. Multiple blocks in the same CSV emit separate output file sets (one set per block).

| Canonical Header | Required | Default | Description |
| :--- | :---: | :---: | :--- |
| `Block Name` | Yes | — | Top-level module/entity/addrmap name (must not be a Verilog/VHDL reserved keyword). |
| `Block Component Name` | Yes | — | Matches `Register Name` in `*_registers.csv`. |
| `Block Instance Name` | No | `Block Component Name` | Instance name of the register inside the block. |
| `BlockMap Name` | No | `Default` | Logical address map name. |
| `BlockMap Instance Name` | No | `Block Instance Name` | Address-map instance name (used for address constants, port suffixes, RDL instance names, and C/Python identifiers). |
| `BlockMap Instance Address` | Yes | — | Byte offset from block base (`0x00`, `0x04`, `0x08`, ...). Non-4-byte-aligned addresses trigger a DRC warning. |
| `Block Description` | No | `""` | Human-readable block description. |

### 2.3 Worked Multi-Register CSV Example

The examples throughout Section 4 and Section 8 use this 5-register CSR block (`demo_csr`):

**`demo_registers.csv`:**
```csv
Register Name,Register Width,Register Access,Register HW Access,Register Reset Value,Field Name,Field Offset,Field Width,Field Access,Field HW Access,Field Reset Value,Field Description
reg_build_id,32,ro,ro,0x20270101,build_id,0,32,ro,ro,0x20270101,Constant build identifier
reg_ctrl,32,rw,ro,0x00000001,enable,0,1,rw,ro,0x1,Global block enable
reg_ctrl,32,rw,ro,0x00000001,threshold,4,12,rw,ro,0x123,12-bit threshold spanning byte lanes 0 and 1
reg_ctrl2,32,rw,ro,0x00000000,enable,0,1,rw,ro,0x0,Secondary channel enable (same field name as reg_ctrl)
reg_irq_status,32,rw1c,rw,0x00000000,err_flag,0,1,rw1c,rw,0x0,Write-1-to-clear error flag
reg_rx_count,32,ro,wo,0x00000000,rx_cnt,0,32,ro,wo,0x0,Live hardware packet counter
```

**`demo_blocks.csv`:**
```csv
Block Name,Block Component Name,Block Instance Name,BlockMap Name,BlockMap Instance Name,BlockMap Instance Address
demo_csr,reg_build_id,build_id,Default,build_id,0x00
demo_csr,reg_ctrl,ctrl,Default,ctrl,0x04
demo_csr,reg_ctrl2,ctrl2,Default,ctrl2,0x08
demo_csr,reg_irq_status,irq_status,Default,irq_status,0x0C
demo_csr,reg_rx_count,rx_count,Default,rx_count,0x10
```

---

## 3. Customizing `csv.js` Mapping Scripts

RTLStudio supports Register Assistant-compatible `csv.js` mapping scripts so you can map company-specific CSV headers or custom access-mode names without modifying your source CSVs.

- **Auto-Creation:** If `csv.js` does not exist in the CSV folder, RTLStudio creates a default `csv.js` automatically on the first run. You can also create it on demand via **RTLStudio: Create Default CSR csv.js Mapping** (`rtlStudio.createCsrCsvJs`).
- **Safe Static Parsing:** RTLStudio extracts `colMapping.put(...)` and `match(access, ...)` `case` rules statically without executing untrusted JavaScript.

### Custom Column Headers
```javascript
colMapping.put("Reg Title",    CSVImport.COLUMNS.regName);
colMapping.put("Bit Width",    CSVImport.COLUMNS.regWidth);
colMapping.put("SW Policy",    CSVImport.COLUMNS.fieldAccess);
colMapping.put("HW Policy",    CSVImport.COLUMNS.fieldHwAccess);
colMapping.put("Offset Bytes", CSVImport.COLUMNS.blockMapInstanceAddress);
```

### Custom Access-Mode Aliases
```javascript
function match(access, name, map) {
  switch (String(access || "").trim().toUpperCase()) {
    case "W1C_STICKY":
    case "IRQ_CLR":
      return RAAccessType.RW_WRITE_1_TO_CLEAR;
    case "STICKY_SET":
      return RAAccessType.RW_WRITE_1_TO_SET;
    case "CLR_ON_RD":
      return RAAccessType.READ_CLEAR;
    default:
      return RAAccessType.READ_WRITE;
  }
}
```

Supported `RAAccessType` enums: `READ_WRITE`, `READ_ONLY`, `WRITE_ONLY`, `RW_WRITE_1_TO_CLEAR`, `WRITE_1_TO_CLEAR`, `RW_WRITE_1_TO_SET`, `WRITE_1_TO_SET`, `RW_WRITE_0_TO_CLEAR`, `WRITE_0_TO_CLEAR`, `READ_CLEAR`, `READ_SET`, `NO_ACCESS`, `NONE`.

---

## 4. Control Parameters (Global Settings) — Complete Reference & Examples

All **9 control parameters** are scoped to VS Code **Global Settings** (`scope: "application"`), mirrored in `.rtl-studio.json`, and included in **Export Settings** (`rtlStudio.exportSettings`).

### Quick Summary Table

| Setting | Type | Values | Default | Controls |
| :--- | :---: | :--- | :---: | :--- |
| `rtlStudio.csrOutputLanguage` | `string` | `"systemverilog"`, `"verilog"`, `"vhdl"` | `"systemverilog"` | Primary RTL language & file extension (`.sv`, `.v`, `.vhd`). |
| `rtlStudio.csrResetPolarity` | `string` | `"activeLow"`, `"activeHigh"` | `"activeLow"` | Reset port name (`aresetn` vs `areset`) & active level. |
| `rtlStudio.csrResetType` | `string` | `"sync"`, `"async"` | `"sync"` | Synchronous vs asynchronous flip-flop reset sensitivity. |
| `rtlStudio.csrEnableWstrb` | `boolean` | `true`, `false` | `true` | Byte-lane `s_axi_wstrb[3:0]` write gating vs full-word writes. |
| `rtlStudio.csrFieldNaming` | `string` | `"ra"`, `"compact"` | `"ra"` | Hardware port naming style (`_ip` + `<inst>` vs `_in` + collision-only `<inst>`). |
| `rtlStudio.csrUnmappedResponse` | `string` | `"slverr"`, `"okay"` | `"slverr"` | AXI4-Lite `bresp`/`rresp` on unmapped addresses (`2'b10` vs `2'b00`). |
| `rtlStudio.csrGenerateSystemRdl` | `boolean` | `true`, `false` | `false` | Emit companion `<block>.rdl` (SystemRDL 2.0). |
| `rtlStudio.csrGenerateCocotb` | `boolean` | `true`, `false` | `false` | Emit companion `<block>_csr.py` (Python / cocotb). |
| `rtlStudio.csrGenerateCHeader` | `boolean` | `true`, `false` | `false` | Emit companion `<block>_regs.h` (C99 / C++11 header). |

### Example `settings.json` Profile (All Outputs Enabled)
```json
{
  "rtlStudio.csrOutputLanguage": "systemverilog",
  "rtlStudio.csrResetPolarity": "activeLow",
  "rtlStudio.csrResetType": "sync",
  "rtlStudio.csrEnableWstrb": true,
  "rtlStudio.csrFieldNaming": "ra",
  "rtlStudio.csrUnmappedResponse": "slverr",
  "rtlStudio.csrGenerateSystemRdl": true,
  "rtlStudio.csrGenerateCocotb": true,
  "rtlStudio.csrGenerateCHeader": true
}
```

---

### 4.1 `rtlStudio.csrOutputLanguage`

Selects the primary synthesizable RTL output format and file extension:

| Value | Output File | Constructs Used | Best For |
| :--- | :--- | :--- | :--- |
| `"systemverilog"` (default) | `<block>.sv` | `logic`, `always_ff`, `always_comb`, `localparam logic`, `'0` | Modern SV FPGA/ASIC flows, Verilator, Vivado, Quartus Pro |
| `"verilog"` | `<block>.v` | `wire`/`reg`, `always @(*)`, `always @(posedge aclk ...)`, `{W{1'b0}}` | Legacy IEEE 1364-2005 flows, older EDA/synthesis tools |
| `"vhdl"` | `<block>.vhd` | `ieee.std_logic_1164`, `numeric_std`, `entity`/`architecture rtl`, internal `<field>_q` read-back signals | VHDL-93/2008 designs, mixed-language cores, GHDL |

**Header comparison for `demo_csr`:**
- **SystemVerilog (`demo_csr.sv`):**
  ```systemverilog
  module demo_csr #(
    parameter int ADDR_WIDTH = 5,
    parameter int DATA_WIDTH = 32
  ) (
    input  logic                    aclk,
    input  logic                    aresetn,
    ...
  ```
- **Verilog-2005 (`demo_csr.v`):**
  ```verilog
  module demo_csr #(
    parameter ADDR_WIDTH = 5,
    parameter DATA_WIDTH = 32
  ) (
    input  wire                    aclk,
    input  wire                    aresetn,
    ...
  ```
- **VHDL (`demo_csr.vhd`):**
  ```vhdl
  entity demo_csr is
    generic (
      ADDR_WIDTH : integer := 5;
      DATA_WIDTH : integer := 32
    );
    port (
      aclk          : in  std_logic;
      aresetn       : in  std_logic;
      ...
  ```

---

### 4.2 `rtlStudio.csrResetPolarity`

Controls the reset port name and active assertion level across all flip-flops (AXI write handshake, AXI read handshake, and register field storage).

- **`"activeLow"` (default — AXI4-Lite standard):**
  - Port name: `aresetn` (resets when `0`).
  - **SV / Verilog:** `if (!aresetn) begin`
  - **VHDL:** `if aresetn = '0' then`
- **`"activeHigh"` (common in Xilinx/AMD internal fabric blocks):**
  - Port name: `areset` (resets when `1`).
  - **SV / Verilog:** `if (areset) begin`
  - **VHDL:** `if areset = '1' then`

> **Tip:** When connecting to `cocotbext-axi`, match `reset_active_level=False` for `activeLow` (`aresetn`) and `reset_active_level=True` for `activeHigh` (`areset`).

---

### 4.3 `rtlStudio.csrResetType`

Controls whether flip-flops use **synchronous** or **asynchronous** reset. Combines orthogonally with `csrResetPolarity`:

| `csrResetType` | `csrResetPolarity` | SystemVerilog (`always_ff`) | VHDL (`process`) |
| :---: | :---: | :--- | :--- |
| `"sync"` | `"activeLow"` | `always_ff @(posedge aclk)` + `if (!aresetn)` | `process (aclk)` → `if rising_edge(aclk) then if aresetn = '0' then` |
| `"sync"` | `"activeHigh"` | `always_ff @(posedge aclk)` + `if (areset)` | `process (aclk)` → `if rising_edge(aclk) then if areset = '1' then` |
| `"async"` | `"activeLow"` | `always_ff @(posedge aclk or negedge aresetn)` + `if (!aresetn)` | `process (aclk, aresetn)` → `if aresetn = '0' then ... elsif rising_edge(aclk) then` |
| `"async"` | `"activeHigh"` | `always_ff @(posedge aclk or posedge areset)` + `if (areset)` | `process (aclk, areset)` → `if areset = '1' then ... elsif rising_edge(aclk) then` |

**When to choose which:**
- Use **`"sync"`** (default) for modern AMD/Xilinx UltraScale+/Versal FPGAs where synchronous reset avoids routing high-fanout async reset nets and allows better SRL/DSP packing.
- Use **`"async"`** for ASIC flows or systems where the AXI clock may be gated during reset assertion.

---

### 4.4 `rtlStudio.csrEnableWstrb`

Controls whether AXI4-Lite byte write strobes (`s_axi_wstrb[3:0]`) gate individual byte lanes during software writes.

For the 12-bit field `threshold` at bit offset `4` (`bits [15:4]`), which spans **byte lane 0** (`wdata[7:4]`) and **byte lane 1** (`wdata[15:8]`):

- **`true` (default — full AXI4-Lite byte-enable compliance):**
  RTLStudio automatically splits multi-lane fields at every 8-bit boundary so a partial byte write (`WSTRB = 4'b0001`) updates only bits `[3:0]` of `threshold` without disturbing bits `[11:4]`:
  ```systemverilog
  if (wr_fire && ({wr_addr[ADDR_WIDTH-1:2], 2'b00} == ADDR_CTRL)) begin
    if (wr_strb[0]) threshold_ctrl[3:0]  <= wr_data[7:4];
    if (wr_strb[1]) threshold_ctrl[11:4] <= wr_data[15:8];
  end
  ```
  *(In VHDL, equivalent `if wr_strb(0) = '1' then threshold_ctrl_q(3 downto 0) <= wr_data(7 downto 4); end if;` statements are emitted.)*

- **`false` (lightweight 32-bit word-only writes):**
  Omits per-lane `wr_strb` checks to save LUTs/muxes when your host always performs 32-bit aligned writes (`WSTRB` is folded into `_unused_ok` so Verilator stays warning-free):
  ```systemverilog
  if (wr_fire && ({wr_addr[ADDR_WIDTH-1:2], 2'b00} == ADDR_CTRL)) begin
    threshold_ctrl <= wr_data[15:4];
  end
  ```

---

### 4.5 `rtlStudio.csrFieldNaming`

Controls how hardware field ports are named on the generated RTL module/entity.

Using `demo_csr` above — where `enable` appears in **both** `ctrl` and `ctrl2` (collision), while `threshold`, `err_flag`, and `rx_cnt` are unique across the block:

| Field (Instance) | Access (`SW` / `HW`) | `"ra"` (default) | `"compact"` |
| :--- | :---: | :--- | :--- |
| `enable` (`ctrl`) | `rw` / `ro` | `output enable_ctrl` | `output enable_ctrl` *(auto-disambiguated)* |
| `enable` (`ctrl2`) | `rw` / `ro` | `output enable_ctrl2` | `output enable_ctrl2` *(auto-disambiguated)* |
| `threshold` (`ctrl`) | `rw` / `ro` | `output [11:0] threshold_ctrl` | `output [11:0] threshold` |
| `err_flag` (`irq_status`) | `rw1c` / `rw` | `output err_flag_irq_status`<br>`input err_flag_irq_status_ip`<br>`input err_flag_irq_status_we` | `output err_flag`<br>`input err_flag_in`<br>`input err_flag_we` |
| `rx_cnt` (`rx_count`) | `ro` / `wo` | `input [31:0] rx_cnt_rx_count_ip` | `input [31:0] rx_cnt_in` |

**When to choose which:**
- Use **`"ra"`** (default) when migrating from Register Assistant or when you want every port name to remain stable even if a future register adds a field with the same bare name.
- Use **`"compact"`** for shorter, cleaner instantiation port maps in hand-written RTL when field names are mostly unique across the block.

---

### 4.6 `rtlStudio.csrUnmappedResponse`

Controls the AXI4-Lite response code (`s_axi_bresp` on writes, `s_axi_rresp` on reads) when a master accesses an address that does not match any register in the block. In **both** modes, unmapped reads return `32'h0000_0000` and unmapped writes do not modify any register.

- **`"slverr"` (default):**
  ```systemverilog
  s_axi_bresp <= wr_addr_valid ? 2'b00 : 2'b10; // OKAY (00) or SLVERR (10)
  s_axi_rresp <= rd_addr_valid ? 2'b00 : 2'b10;
  ```
  Best for catching software address bugs, PCIe/DMA driver errors, and strict AXI protocol verification.

- **`"okay"`:**
  ```systemverilog
  s_axi_bresp <= wr_addr_valid ? 2'b00 : 2'b00; // Always OKAY (00)
  s_axi_rresp <= rd_addr_valid ? 2'b00 : 2'b00;
  ```
  Best for systems where a host CPU or bus bridge hangs or raises a machine-check exception on `SLVERR` during address-space probes or `devmem`/debug sweeps.

---

### 4.7 Companion Output Toggles (`csrGenerateSystemRdl`, `csrGenerateCocotb`, `csrGenerateCHeader`)

These three booleans are independent and default to `false`. Enabling any combination generates the companion files alongside the primary RTL in a single run:

| Setting | Output File | Typical Consumer |
| :--- | :--- | :--- |
| `rtlStudio.csrGenerateSystemRdl` | `<block>.rdl` | PeakRDL (`peakrdl-html`, `peakrdl-uvm`, `peakrdl-markdown`), SystemRDL 2.0 IP-XACT flows |
| `rtlStudio.csrGenerateCocotb` | `<block>_csr.py` | cocotb + `cocotbext-axi` verification testbenches, Python hardware bring-up scripts |
| `rtlStudio.csrGenerateCHeader` | `<block>_regs.h` | Bare-metal firmware, Linux kernel/userspace PCIe/MMIO drivers, C/C++ HALs |

> **Note:** Companion files (`.rdl`, `_csr.py`, `_regs.h`) are **not** passed to the HDL indexer, and the VS Code notification reports the true register count per block without double-counting across companion outputs.

---

## 5. Register & Field Access Modes (SW × HW Matrix)

Every field has an independent **Software (AXI4-Lite) Access Mode** and **Hardware Access Mode**.

### 5.1 Software (AXI4-Lite) Access Modes

| Canonical Mode | Accepted CSV Aliases | SW Read Behavior | SW Write Expression | Flop? | SystemRDL 2.0 |
| :--- | :--- | :--- | :--- | :---: | :--- |
| `rw` | `RW`, `READ-WRITE`, `READ_WRITE` | Returns `q` | `q <= wdata` | Yes | `sw = rw;` |
| `ro` | `RO`, `R`, `READ-ONLY`, `READ_ONLY` | Returns HW input (`hw=wo`/`rw`) or constant reset (`hw=ro`/`none`) | Ignored | No | `sw = r;` |
| `wo` | `WO`, `W`, `WRITE-ONLY`, `WRITE_ONLY` | Returns `0` | `q <= wdata` | Yes | `sw = w;` |
| `rw1c` | `RW1C`, `W1C`, `READ-WRITE-1-TO-CLEAR`, `RW_WRITE_1_TO_CLEAR` | Returns `q` | `q <= q & ~wdata` | Yes | `sw = rw; onwrite = woclr;` |
| `rw1s` | `RW1S`, `W1S`, `READ-WRITE-1-TO-SET`, `RW_WRITE_1_TO_SET` | Returns `q` | `q <= q \| wdata` | Yes | `sw = rw; onwrite = woset;` |
| `rw0c` | `RW0C`, `W0C`, `READ-WRITE-0-TO-CLEAR`, `RW_WRITE_0_TO_CLEAR` | Returns `q` | `q <= q & wdata` | Yes | `sw = rw; onwrite = wzc;` |
| `rc` | `RC`, `READ-CLEAR`, `READ_CLEAR` | Returns current `q`, then clears `q <= 0` on `rd_fire` | Ignored | Yes | `sw = r; onread = rclr;` |
| `rs` | `RS`, `READ-SET`, `READ_SET` | Returns current `q`, then sets `q <= '1` on `rd_fire` | Ignored | Yes | `sw = r; onread = rset;` |
| `none` | `NONE`, `NO-ACCESS`, `NO_ACCESS` | Returns `0` | Ignored | No | `sw = na;` |

### 5.2 Hardware Access Modes & Generated Ports

| HW Mode | Meaning | Ports (`ra`) | Ports (`compact`) | SystemRDL 2.0 |
| :--- | :--- | :--- | :--- | :--- |
| `ro` | Hardware observes flop value | `output <base>` (if flop exists) | `output <base>` (if flop exists) | `hw = r;` |
| `wo` | Hardware drives status into CSR | `input <base>_ip` | `input <base>_in` | `hw = w;` |
| `rw` | Hardware reads and updates flop | `output <base>`, `input <base>_ip`, `input <base>_we` (if flop exists) | `output <base>`, `input <base>_in`, `input <base>_we` (if flop exists) | `hw = rw; we;` |
| `none` | No HW ports (SW-only scratchpad or constant) | None (internal `<base>_q` flop if SW-writable) | None (internal `<base>_q` flop if SW-writable) | `hw = na;` |

### 5.3 Common SW × HW Design Patterns

| Use Case | SW Mode | HW Mode | Generated RTL Behavior |
| :--- | :---: | :---: | :--- |
| **Build ID / Version Constant** | `ro` | `ro` | No flop, no HW ports; read mux returns constant reset literal (e.g. `32'h20270101`). |
| **Configuration / Control Bit** | `rw` | `ro` | Flop initialized to reset value; `output` port drives user logic. |
| **Live Telemetry / Counter** | `ro` | `wo` | No flop; `input` port feeds AXI read mux directly (registered on `s_axi_rdata`). |
| **Sticky Interrupt Flag** | `rw1c` | `rw` | HW pulses `_we=1, _ip=1` to latch event; SW writes `1` to clear; SW write has priority on same-cycle collision. |
| **Doorbell / Command Trigger** | `wo` | `ro` | SW writes trigger value; SW reads return `0`; `output` drives user logic. |
| **Read-to-Clear Error Counter** | `rc` | `rw` | SW read returns latched value and clears flop to `0` on the same clock edge; HW updates via `_we`. |
| **Software Scratchpad** | `rw` | `none` | Internal `<base>_q` flop; zero HW ports; SW can read and write freely. |

### 5.4 SW vs. HW Same-Cycle Priority
Whenever a flopped field has `hw=rw`, the generated register update uses an `if (sw_event) ... else if (<base>_we) ...` structure:
```systemverilog
if (wr_fire && ({wr_addr[ADDR_WIDTH-1:2], 2'b00} == ADDR_IRQ_STATUS)) begin
  if (wr_strb[0]) err_flag_irq_status <= err_flag_irq_status & ~wr_data[0];
end else if (err_flag_irq_status_we) begin
  err_flag_irq_status <= err_flag_irq_status_ip;
end
```
Software writes (or `rc`/`rs` reads) take deterministic single-cycle priority over simultaneous hardware `_we` updates.

---

## 6. AXI4-Lite Bus Protocol, Timing & Hardware Interfaces

- **Parameters / Generics:** `ADDR_WIDTH` is automatically sized to the minimum width (`>= 4`) that covers `max_register_offset + 3` bytes; `DATA_WIDTH` is `32`.
- **Decoupled Write Address & Write Data (`AW` / `W`):** `s_axi_awvalid` and `s_axi_wvalid` may arrive on the same cycle, `AW` before `W`, or `W` before `AW`. Each channel has its own capture register (`aw_captured`/`aw_addr_q`, `w_captured`/`w_data_q`/`w_strb_q`) and fires `wr_fire` as soon as both are available and `s_axi_bvalid == 0`.
- **Single-Cycle Registered Read:** `s_axi_arready = !s_axi_rvalid`. When `s_axi_arvalid && s_axi_arready`, `s_axi_rdata` and `s_axi_rresp` are registered on the rising edge of `aclk` and held until `s_axi_rready` completes the handshake.
- **Word-Aligned Decoding:** Register addresses decode on `{addr[ADDR_WIDTH-1:2], 2'b00}`.
- **Zero-Warning Lint Hygiene:** Unused `s_axi_awprot`, `s_axi_arprot`, low address bits `[1:0]`, and `wr_strb` (when disabled) are folded into `_unused_ok` in SV/Verilog so generated RTL passes `verilator --lint-only -Wall` with zero warnings.

---

## 7. Intrinsic DRC Checks

Before emitting any files, RTLStudio runs built-in Design Rule Checks:

| Severity | Rule Checked |
| :---: | :--- |
| **Error** | Missing/unreadable CSV files or unrecognized CSV headers (no `Register Name` or `Block Name`). |
| **Error** | Zero block definitions found. |
| **Error** | Register width outside `1..64`. |
| **Error** | Field bit range `[offset + width - 1 : offset]` out of register bounds or `width <= 0`. |
| **Error** | Overlapping bit fields within the same register. |
| **Error** | Unsupported SW access mode or HW access mode. |
| **Error** | Block name is a reserved Verilog/SystemVerilog/VHDL keyword (e.g. `module`, `entity`, `signal`). |
| **Error** | Block references an undefined `Block Component Name`. |
| **Error** | Invalid/negative register address, duplicate register byte offset, or duplicate instance name within a block. |
| **Warning** | Register width is not `32` bits (AXI4-Lite data bus is 32-bit). |
| **Warning** | Register address is not 4-byte aligned (`address % 4 != 0`). |
| **Warning** | Field has `sw=ro` and `hw=ro` (emitted as constant reset literal). |

Any **Error** aborts generation and lists every issue in **Output → RTL Studio**. **Warnings** are logged without blocking output generation.

---

## 8. Output Formats & End-to-End Integration Examples

### 8.1 SystemRDL 2.0 (`<block>.rdl`)
Enable `rtlStudio.csrGenerateSystemRdl: true`. Emits a standards-compliant SystemRDL 2.0 `addrmap` ready for PeakRDL (`peakrdl-html`, `peakrdl-uvm`, `peakrdl-regblock`, etc.):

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
  } irq_status @ 0xC;
};
```

### 8.2 Python / cocotb Register Model (`<block>_csr.py`)
Enable `rtlStudio.csrGenerateCocotb: true`. Emits a self-contained Python 3 module with:
- Block constants (`BLOCK_NAME`, `ADDR_WIDTH`, `DATA_WIDTH`, `REG_COUNT`) and `ADDR_<INST>` byte offsets.
- Frozen dataclasses `FieldSpec` (`mask`, `extract`, `encode`, `insert`) and `RegisterSpec` (`pack`, `unpack`).
- `REGISTERS: Dict[str, RegisterSpec]` keyed by instance name.
- Async `<PascalBlock>Csr` (aliased as `CsrBlock`) compatible with `cocotbext-axi` `AxiLiteMaster` (supporting both `read_dword`/`write_dword` and raw `read(addr, 4)`/`write(addr, bytes)`).

```python
import cocotb
from cocotb.clock import Clock
from cocotb.triggers import RisingEdge
from cocotbext.axi import AxiLiteBus, AxiLiteMaster
from demo_csr_csr import DemoCsrCsr

@cocotb.test()
async def test_demo_csr(dut):
    cocotb.start_soon(Clock(dut.aclk, 10, units="ns").start())

    # Active-low reset (match rtlStudio.csrResetPolarity)
    dut.aresetn.value = 0
    for _ in range(3):
        await RisingEdge(dut.aclk)
    dut.aresetn.value = 1
    await RisingEdge(dut.aclk)

    axil = AxiLiteMaster(
        AxiLiteBus.from_prefix(dut, "s_axi"),
        dut.aclk,
        dut.aresetn,
        reset_active_level=False,
    )
    csr = DemoCsrCsr(axil, base_addr=0x0)

    # 1. Check reset values across all readable registers (skipping live HW inputs)
    mismatches = await csr.check_reset_values(skip=("rx_count",))
    assert not mismatches, f"Reset mismatches: {mismatches}"

    # 2. Field-level read-modify-write
    await csr.write_field("ctrl", "threshold", 0xABC)
    assert await csr.read_field("ctrl", "threshold") == 0xABC
    assert await csr.read_field("ctrl", "enable") == 1  # preserved

    # 3. Direct per-register async helpers
    build_id = await csr.read_build_id()
    assert build_id == 0x20270101
    await csr.write_irq_status(0x1)
```

### 8.3 C / C++ Register Header (`<block>_regs.h`)
Enable `rtlStudio.csrGenerateCHeader: true`. Emits a C99/C++11-compatible header with `#ifndef` include guards, `extern "C"`, precomputed 32-bit field masks (avoiding `1U << 32` undefined behavior on 32-bit fields), `OFFSET`/`RESET`/`SHIFT`/`WIDTH`/`MASK`/`GET`/`SET` macros, and `static inline` volatile MMIO accessors (`<block>_read32`, `<block>_write32`, `<block>_rmw32`):

```c
#include "demo_csr_regs.h"

void configure_demo_csr(uintptr_t bar0_base) {
    /* Read constant build ID */
    uint32_t build_id = demo_csr_read32(bar0_base, DEMO_CSR_BUILD_ID_OFFSET);
    (void)build_id;

    /* Update 12-bit threshold field without disturbing enable bit */
    demo_csr_rmw32(
        bar0_base,
        DEMO_CSR_CTRL_OFFSET,
        DEMO_CSR_CTRL_THRESHOLD_MASK,
        DEMO_CSR_CTRL_THRESHOLD_SET(0xABCU)
    );

    /* Read back and extract field */
    uint32_t ctrl = demo_csr_read32(bar0_base, DEMO_CSR_CTRL_OFFSET);
    uint32_t thresh = DEMO_CSR_CTRL_THRESHOLD_GET(ctrl);
    (void)thresh;

    /* Clear sticky RW1C interrupt flag */
    demo_csr_write32(bar0_base, DEMO_CSR_IRQ_STATUS_OFFSET, DEMO_CSR_IRQ_STATUS_ERR_FLAG_SET(1U));
}
```

---

## 9. Troubleshooting & Best Practices

- **DRC reports `undefined register component`:** Ensure `Block Component Name` in `*_blocks.csv` matches `Register Name` in `*_registers.csv` exactly, and that both CSVs reside in the same directory so sibling discovery finds both.
- **Custom CSV headers not recognized:** Open the auto-generated `csv.js` in the CSV folder and add `colMapping.put("<Your Header>", CSVImport.COLUMNS.<key>)` entries for any non-standard column titles.
- **VHDL synthesis with VHDL-93 vs VHDL-2008:** Generated `.vhd` files always store flops in internal `<field>_q` signals and drive output ports concurrently (`<field> <= <field>_q;`), so they compile cleanly under both VHDL-93 and VHDL-2008 without needing output-port read-back extensions.
- **Keeping RTL, Firmware & Tests in Sync:** Turn on `csrGenerateSystemRdl`, `csrGenerateCocotb`, and `csrGenerateCHeader` so every CSV edit regenerates RTL, RDL, cocotb test models, and C headers in one atomic step.
