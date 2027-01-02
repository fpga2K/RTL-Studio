![RTLStudio AXI4-Lite CSR Register Generator](axi4_lite_csr_cover.jpg)

# Complete Tutorial: Building, Verifying, and Integrating AXI4-Lite CSR Blocks with RTLStudio

Hand-coding AXI4-Lite control and status register (CSR) slaves—and then manually keeping SystemVerilog/VHDL RTL, cocotb testbench address maps, C firmware headers, and SystemRDL documentation in sync—is one of the most error-prone chores in FPGA and ASIC development. A single off-by-one bit slice, missed `WSTRB` byte lane, or stale `#define` offset in C firmware can cost hours of hardware bring-up.

In **RTLStudio v0.13.1**, the built-in **AXI4-Lite CSR Register Generator** generates your entire register stack from a single CSV source of truth directly inside VS Code, with zero external dependencies:

1. **Synthesizable AXI4-Lite Slave RTL:** **SystemVerilog** (`.sv`), **Verilog-2005** (`.v`), or **VHDL** (`.vhd`)
2. **SystemRDL 2.0 Address Map:** `<block>.rdl` (for PeakRDL HTML docs, UVM RAL, or IP-XACT flows)
3. **Python / cocotb Register Model:** `<block>_csr.py` (async `cocotbext-axi` `AxiLiteMaster` driver + field pack/unpack dataclasses)
4. **C / C++ Firmware Header:** `<block>_regs.h` (C99/C++11 include guards, precomputed bit masks, `GET`/`SET` macros, and `static inline` volatile MMIO accessors)

By the end of this tutorial, you will design a complete multi-mode CSR map in CSV, configure every generator control parameter, customize `csv.js`, run intrinsic DRC checks, generate all four collateral files in one click, wire the RTL into a datapath, verify it with `verilator` and `cocotb`, and drive it from C99/C++11 firmware.

---

## Prerequisites

- **Visual Studio Code** `>= 1.80.0` with **RTLStudio `v0.13.1`** (or newer) installed.
- *(Optional, for the verification sections)* **OSS CAD Suite** (`verilator`, `yosys`, `slang`) for RTL linting/simulation, **Python 3** with `cocotb` and `cocotbext-axi` for Python testbenches, and `cc`/`c++` for compiling the C firmware example.
- For a concise reference of every CSV column, access mode, and setting, see [docs/CSR_GENERATOR_GUIDE.md](../docs/CSR_GENERATOR_GUIDE.md).

---

## Part 1: Designing Your CSR Register Map in CSV

RTLStudio uses a clean two-table CSV schema (modeled on Register Assistant conventions):
- **`*_blocks.csv`** instantiates register components at byte offsets inside one or more named blocks.
- **`*_registers.csv`** defines each register's width, reset value, bit fields, and independent **Software (AXI4-Lite)** and **Hardware** access modes.

Create a folder (for example, `csr_demo/`) and add the two files below. This 7-register design (`t2t_csr_block`) intentionally exercises every major hardware/software register pattern you will encounter in real FPGA designs.

### 1.1 Block Address Map (`t2t_csr_blocks.csv`)

```csv
Block Name,Block Component Name,Block Instance Name,BlockMap Name,BlockMap Instance Name,BlockMap Instance Address,Block Description
t2t_csr_block,REG_BUILD_ID,i_reg_build_id,Default,i_reg_build_id,0x00,Tick2Trade AXI4-Lite CSR block
t2t_csr_block,REG_GLOBAL_CTRL,i_reg_global_ctrl,Default,i_reg_global_ctrl,0x04,Tick2Trade AXI4-Lite CSR block
t2t_csr_block,REG_CH_CTRL,i_reg_ch_ctrl,Default,i_reg_ch_ctrl,0x08,Tick2Trade AXI4-Lite CSR block
t2t_csr_block,REG_RX_COUNTER,i_reg_rx_counter,Default,i_reg_rx_counter,0x0C,Tick2Trade AXI4-Lite CSR block
t2t_csr_block,REG_DOORBELL,i_reg_doorbell,Default,i_reg_doorbell,0x10,Tick2Trade AXI4-Lite CSR block
t2t_csr_block,REG_IRQ_STATUS,i_reg_irq_status,Default,i_reg_irq_status,0x14,Tick2Trade AXI4-Lite CSR block
t2t_csr_block,REG_ERR_LATCH,i_reg_err_latch,Default,i_reg_err_latch,0x18,Tick2Trade AXI4-Lite CSR block
```

### 1.2 Register & Field Definitions (`t2t_csr_registers.csv`)

Repeat `Register Name` across consecutive rows to add multiple fields to the same register. If you omit `Field Name` on a register row, RTLStudio automatically creates a single full-width field named `data` at bit offset `0`.

```csv
Register Name,Register Width,Register Access,Register HW Access,Register Reset Value,Register Description,Field Name,Field Offset,Field Width,Field Access,Field HW Access,Field Reset Value,Field Description
REG_BUILD_ID,32,ro,ro,0x20270101,Constant firmware build ID,build_id,0,32,ro,ro,0x20270101,Constant 32-bit build identifier
REG_GLOBAL_CTRL,32,rw,ro,0x00001231,Global datapath control,enable,0,1,rw,ro,0x1,Global block enable
REG_GLOBAL_CTRL,32,rw,ro,0x00001231,Global datapath control,threshold,4,12,rw,ro,0x123,12-bit threshold spanning byte lanes 0 and 1
REG_GLOBAL_CTRL,32,rw,ro,0x00001231,Global datapath control,tag_id,24,8,rw,ro,0xA5,Upper byte tag (lane 3)
REG_CH_CTRL,32,rw,ro,0x00005A00,Secondary channel control,enable,0,1,rw,ro,0x0,Channel enable (same bare field name as REG_GLOBAL_CTRL)
REG_CH_CTRL,32,rw,none,0x00005A00,Secondary channel control,scratch,8,8,rw,none,0x5A,Software-only scratchpad byte (no HW ports)
REG_RX_COUNTER,32,ro,wo,0x00000000,Live RX packet counter,rx_pkt_cnt,0,32,ro,wo,0x0,Wire-through 32-bit hardware counter
REG_DOORBELL,32,wo,ro,0x00000000,Command trigger doorbell,cmd_opcode,0,8,wo,ro,0x0,Write-only command opcode (reads return 0)
REG_IRQ_STATUS,32,rw1c,rw,0x00000000,Sticky interrupt and flag bank,risk_irq,0,1,rw1c,rw,0x0,Write-1-to-clear risk trip flag
REG_IRQ_STATUS,32,rw1c,rw,0x00000000,Sticky interrupt and flag bank,gap_irq,1,1,rw1c,rw,0x0,Write-1-to-clear sequence gap flag
REG_IRQ_STATUS,32,rw1s,ro,0x00000000,Sticky interrupt and flag bank,force_arm,4,4,rw1s,ro,0x1,Write-1-to-set arm mask
REG_IRQ_STATUS,32,rw0c,ro,0x00000000,Sticky interrupt and flag bank,mask_w0c,8,4,rw0c,ro,0xF,Write-0-to-clear enable mask
REG_ERR_LATCH,32,rc,rw,0x00000000,Read-action diagnostic latch,drop_code,0,4,rc,rw,0xA,Read-to-clear drop reason code
REG_ERR_LATCH,32,rs,ro,0x00000000,Read-action diagnostic latch,seen_flag,4,4,rs,ro,0x2,Read-to-set observation flag
```

### 1.3 Understanding SW × HW Access Semantics

Every field combines an AXI4-Lite **Software Access Mode** (`Field Access`) with a datapath **Hardware Access Mode** (`Field HW Access`):

| SW Mode | HW Mode | Storage Flop? | Hardware Ports (`ra` naming) | Behavior |
| :---: | :---: | :---: | :--- | :--- |
| `ro` | `ro` | No | *(none)* | Constant reset literal returned on AXI read (e.g., `REG_BUILD_ID`). |
| `ro` | `wo` | No | `input <f>_<inst>_ip` | Wire-through live hardware telemetry directly into the AXI read mux. |
| `rw` | `ro` | Yes | `output <f>_<inst>` | Standard control register written by SW and observed by HW. |
| `rw` | `none` | Yes (internal `_q`) | *(none)* | SW-only scratchpad register with zero external hardware ports. |
| `wo` | `ro` | Yes | `output <f>_<inst>` | Doorbell/command register; SW writes update the output, SW reads return `0`. |
| `rw1c` | `rw` | Yes | `output <f>_<inst>`, `input <f>_<inst>_ip`, `input <f>_<inst>_we` | Sticky interrupt bit: HW pulses `_we=1` to latch; SW writes `1` to clear (`q & ~wdata`). |
| `rw1s` | `ro` | Yes | `output <f>_<inst>` | SW write `1` sets bits (`q \| wdata`); writing `0` leaves bits unchanged. |
| `rw0c` | `ro` | Yes | `output <f>_<inst>` | SW write `0` clears bits (`q & wdata`); writing `1` leaves bits unchanged. |
| `rc` | `rw` | Yes | `output <f>_<inst>`, `input <f>_<inst>_ip`, `input <f>_<inst>_we` | SW read returns current value and clears flop to `0` on the same clock edge. |
| `rs` | `ro` | Yes | `output <f>_<inst>` | SW read returns current value and sets flop to all `1`s on the same clock edge. |
| `none` | `none` | No | *(none)* | Reserved/unimplemented field; reads return `0`, writes ignored. |

---

## Part 2: Configuring All 9 Control Parameters

Open **Settings (`Cmd+,` / `Ctrl+,`) → Extensions → RTLStudio** and filter by `rtlStudio.csr`. All 9 settings live in Global Settings (`scope: "application"`) and are mirrored into `.rtl-studio.json`.

Here is a complete `settings.json` profile enabling **SystemVerilog** plus all three companion outputs:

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

### How Each Control Parameter Shapes the Output

1. **`rtlStudio.csrOutputLanguage`** (`"systemverilog"` | `"verilog"` | `"vhdl"`):
   - `"systemverilog"` → `<block>.sv` using `logic`, `always_ff`, `always_comb`, and `'0`.
   - `"verilog"` → `<block>.v` using IEEE 1364-2005 `wire`/`reg` and `always @(*)`.
   - `"vhdl"` → `<block>.vhd` using `ieee.std_logic_1164` / `numeric_std` and internal `<field>_q` read-back signals (clean in both VHDL-93 and VHDL-2008).

2. **`rtlStudio.csrResetPolarity`** (`"activeLow"` | `"activeHigh"`) and **`rtlStudio.csrResetType`** (`"sync"` | `"async"`):
   - `"activeLow"` emits `aresetn` (`!aresetn` / `aresetn = '0'`); `"activeHigh"` emits `areset` (`areset` / `areset = '1'`).
   - `"sync"` resets on `posedge aclk` only (recommended for modern UltraScale+/Versal FPGAs); `"async"` adds `or negedge aresetn` / `or posedge areset` (or `process (aclk, aresetn)` in VHDL) for ASICs or gated-clock domains.

3. **`rtlStudio.csrEnableWstrb`** (`true` | `false`):
   - When `true` (default), fields that cross an 8-bit byte-lane boundary are split automatically. In `REG_GLOBAL_CTRL`, `threshold[15:4]` spans byte lanes `0` and `1`:
     ```systemverilog
     if (wr_fire && ({wr_addr[ADDR_WIDTH-1:2], 2'b00} == ADDR_I_REG_GLOBAL_CTRL)) begin
       if (wr_strb[0]) threshold_i_reg_global_ctrl[3:0]  <= wr_data[7:4];
       if (wr_strb[1]) threshold_i_reg_global_ctrl[11:4] <= wr_data[15:8];
     end
     ```
   - When `false`, `wr_strb` gating is omitted for smaller area and `wr_strb` is folded into `_unused_ok` so `verilator --lint-only -Wall` stays warning-free.

4. **`rtlStudio.csrFieldNaming`** (`"ra"` | `"compact"`):
   - `"ra"` (default) appends `_<instance>` to every port and `_ip` to HW inputs (e.g., `threshold_i_reg_global_ctrl`, `rx_pkt_cnt_i_reg_rx_counter_ip`).
   - `"compact"` uses bare field names and `_in` for HW inputs (`threshold`, `rx_pkt_cnt_in`), **automatically disambiguating** any colliding field name across registers—so `enable` in both `REG_GLOBAL_CTRL` and `REG_CH_CTRL` becomes `enable_i_reg_global_ctrl` and `enable_i_reg_ch_ctrl` with zero port-name collisions.

5. **`rtlStudio.csrUnmappedResponse`** (`"slverr"` | `"okay"`):
   - `"slverr"` (default) drives `2'b10` (`SLVERR`) on `s_axi_bresp` and `s_axi_rresp` for unmapped addresses (great for catching firmware bugs during bring-up).
   - `"okay"` drives `2'b00` (`OKAY`) on unmapped addresses while still returning `0x00000000` on reads (useful when host PCIe/AXI bridges hang or fault on `SLVERR`).

6. **Companion Output Toggles (`csrGenerateSystemRdl`, `csrGenerateCocotb`, `csrGenerateCHeader`):**
   - Enable any combination to emit `<block>.rdl`, `<block>_csr.py`, and `<block>_regs.h` in the same one-click run alongside your RTL.

---

## Part 3: Customizing `csv.js` for Existing Team Spreadsheets (Optional)

If your organization's register spreadsheets already use custom column titles or access-mode abbreviations, you do not need to rename your CSV columns.

When you run the generator for the first time, RTLStudio checks for `csv.js` in the CSV directory and **auto-creates a default `csv.js`** if none exists (you can also create one manually via **RTLStudio: Create Default CSR csv.js Mapping**). Edit `csv.js` to map your headers and access aliases:

```javascript
function generate(project, object, params) {
  var colMapping = new HashMap();
  colMapping.put("Reg Title",    CSVImport.COLUMNS.regName);
  colMapping.put("Byte Offset",  CSVImport.COLUMNS.blockMapInstanceAddress);
  colMapping.put("SW Policy",    CSVImport.COLUMNS.fieldAccess);
  colMapping.put("HW Policy",    CSVImport.COLUMNS.fieldHwAccess);

  function match(access, name, map) {
    switch (String(access || "").trim().toUpperCase()) {
      case "W1C":
      case "STICKY_CLR":
        return RAAccessType.RW_WRITE_1_TO_CLEAR;
      case "CLR_ON_READ":
        return RAAccessType.READ_CLEAR;
      default:
        return RAAccessType.READ_WRITE;
    }
  }
  return 0;
}
```

RTLStudio parses `csv.js` **statically** without executing arbitrary JavaScript, so it is safe on untrusted repositories.

---

## Part 4: Running Generation & Intrinsic DRC Checks

1. Right-click either `t2t_csr_blocks.csv` or `t2t_csr_registers.csv` in the VS Code Explorer (or inside the open editor) and choose **`RTLStudio: Generate AXI4-Lite Registers from CSR CSV`** (or click **Generate AXI4-Lite Registers (CSR CSV)** in the **Tasks** sidebar).
2. RTLStudio automatically:
   - Discovers the sibling CSV in the same directory.
   - Auto-creates `csv.js` if missing and applies all column/access mappings.
   - Runs **intrinsic DRC checks** before writing any file:
     - **Blocking Errors:** Overlapping fields in the same register, out-of-range bit slices (`offset + width > regWidth`), duplicate byte offsets or instance names, undefined `Block Component Name`, invalid access modes, or reserved Verilog/VHDL keywords used as a block name.
     - **Non-Blocking Warnings:** Unaligned byte offsets (`address % 4 != 0`), non-32-bit register widths, and constant `sw=ro` / `hw=ro` fields (logged to **Output → RTL Studio**).
   - Writes all enabled outputs into `csr_demo/`:
     - `t2t_csr_block.sv` *(or `.v` / `.vhd`)*
     - `t2t_csr_block.rdl`
     - `t2t_csr_block_csr.py`
     - `t2t_csr_block_regs.h`
   - Indexes only the RTL file into the **Hierarchy** view and opens `t2t_csr_block.sv` in the editor.

---

## Part 5: Inspecting & Integrating the Generated RTL

### 5.1 What's Inside `t2t_csr_block.sv`

- **Auto-Sized `ADDR_WIDTH`:** Computed from the highest register offset (`0x18` → `ADDR_WIDTH = 5` bits covering `0x00..0x1F`).
- **Decoupled `AW` and `W` Handshakes:** Independent `aw_captured` and `w_captured` registers accept `AW` and `W` on the same cycle, `AW` before `W`, or `W` before `AW`.
- **Single-Cycle Registered Read:** `s_axi_arready = !s_axi_rvalid`; reads register `s_axi_rdata` and `s_axi_rresp` cleanly on `posedge aclk`.
- **Deterministic SW-over-HW Priority:** For `hw=rw` fields like `risk_irq`, an AXI software write takes priority over a simultaneous hardware `_we` pulse:
  ```systemverilog
  if (wr_fire && ({wr_addr[ADDR_WIDTH-1:2], 2'b00} == ADDR_I_REG_IRQ_STATUS)) begin
    if (wr_strb[0]) risk_irq_i_reg_irq_status <= risk_irq_i_reg_irq_status & ~wr_data[0];
  end else if (risk_irq_i_reg_irq_status_we) begin
    risk_irq_i_reg_irq_status <= risk_irq_i_reg_irq_status_ip;
  end
  ```
- **Lint-Clean Hygiene:** Unused `s_axi_awprot`, `s_axi_arprot`, and low address bits `[1:0]` are folded into `_unused_ok`.

### 5.2 Wiring the CSR Block Into Your Datapath

```systemverilog
t2t_csr_block #(
  .ADDR_WIDTH (5),
  .DATA_WIDTH (32)
) u_csr (
  .aclk                           (aclk),
  .aresetn                        (aresetn),

  // AXI4-Lite Slave Bus
  .s_axi_awaddr                   (axil_awaddr[4:0]),
  .s_axi_awprot                   (axil_awprot),
  .s_axi_awvalid                  (axil_awvalid),
  .s_axi_awready                  (axil_awready),
  .s_axi_wdata                    (axil_wdata),
  .s_axi_wstrb                    (axil_wstrb),
  .s_axi_wvalid                   (axil_wvalid),
  .s_axi_wready                   (axil_wready),
  .s_axi_bresp                    (axil_bresp),
  .s_axi_bvalid                   (axil_bvalid),
  .s_axi_bready                   (axil_bready),
  .s_axi_araddr                   (axil_araddr[4:0]),
  .s_axi_arprot                   (axil_arprot),
  .s_axi_arvalid                  (axil_arvalid),
  .s_axi_arready                  (axil_arready),
  .s_axi_rdata                    (axil_rdata),
  .s_axi_rresp                    (axil_rresp),
  .s_axi_rvalid                   (axil_rvalid),
  .s_axi_rready                   (axil_rready),

  // Control Outputs (SW -> HW)
  .enable_i_reg_global_ctrl       (cfg_enable),
  .threshold_i_reg_global_ctrl    (cfg_threshold),
  .tag_id_i_reg_global_ctrl       (cfg_tag_id),
  .enable_i_reg_ch_ctrl           (cfg_ch_enable),
  .cmd_opcode_i_reg_doorbell      (cmd_opcode),
  .force_arm_i_reg_irq_status     (cfg_force_arm),
  .mask_w0c_i_reg_irq_status      (cfg_mask_w0c),
  .seen_flag_i_reg_err_latch      (seen_flag_q),

  // Live Hardware Telemetry Input (HW -> SW)
  .rx_pkt_cnt_i_reg_rx_counter_ip (rx_pkt_counter),

  // Bidirectional Interrupt & Diagnostic Latch (HW <-> SW)
  .risk_irq_i_reg_irq_status      (risk_irq_q),
  .risk_irq_i_reg_irq_status_ip   (1'b1),
  .risk_irq_i_reg_irq_status_we   (risk_trip_pulse),
  .gap_irq_i_reg_irq_status       (gap_irq_q),
  .gap_irq_i_reg_irq_status_ip    (1'b1),
  .gap_irq_i_reg_irq_status_we    (seq_gap_pulse),
  .drop_code_i_reg_err_latch      (drop_code_q),
  .drop_code_i_reg_err_latch_ip   (latest_drop_code),
  .drop_code_i_reg_err_latch_we   (drop_event_pulse)
);
```

### 5.3 Lint, Elaborate & Visualize in RTLStudio

Verify the generated RTL immediately from your terminal:
```bash
verilator --lint-only -Wall --top-module t2t_csr_block csr_demo/t2t_csr_block.sv
yosys -q -p "read_verilog -sv csr_demo/t2t_csr_block.sv; hierarchy -check -top t2t_csr_block; proc; opt"
```
Inside VS Code, click **Open Schematic** above `module t2t_csr_block` to inspect the generated muxes and flip-flops in RTLStudio's interactive block diagram, or click the inline **Signal Trace** CodeLens above any field port to trace its readers and writers across your design.

---

## Part 6: Using the Generated SystemRDL 2.0 Output (`t2t_csr_block.rdl`)

The emitted `.rdl` file is standard SystemRDL 2.0:

```rdl
addrmap t2t_csr_block {
  desc = "Tick2Trade AXI4-Lite CSR block";
  default regwidth = 32;
  default accesswidth = 32;

  reg {
    desc = "Sticky interrupt and flag bank";
    field {
      desc = "Write-1-to-clear risk trip flag";
      sw = rw;
      hw = rw;
      onwrite = woclr;
      we;
      reset = 1'h0;
    } risk_irq[0:0];
    field {
      desc = "Write-1-to-set arm mask";
      sw = rw;
      hw = r;
      onwrite = woset;
      reset = 4'h1;
    } force_arm[7:4];
    field {
      desc = "Write-0-to-clear enable mask";
      sw = rw;
      hw = r;
      onwrite = wzc;
      reset = 4'hF;
    } mask_w0c[11:8];
  } i_reg_irq_status @ 0x14;
};
```

You can feed `t2t_csr_block.rdl` directly into PeakRDL tools to generate interactive HTML register documentation, Markdown specs, or UVM RAL packages:

```bash
peakrdl html csr_demo/t2t_csr_block.rdl -o docs/csr_html
peakrdl markdown csr_demo/t2t_csr_block.rdl -o docs/t2t_csr_registers.md
```

---

## Part 7: Verifying the RTL with Python / cocotb (`t2t_csr_block_csr.py`)

The generated `t2t_csr_block_csr.py` exports `ADDR_*` constants, immutable `FieldSpec`/`RegisterSpec` dataclasses, a `REGISTERS` dictionary, and an async `T2tCsrBlockCsr` (aliased as `CsrBlock`) class that works out of the box with `cocotbext-axi` `AxiLiteMaster`.

Create `test_t2t_csr.py` next to your generated files:

```python
import cocotb
from cocotb.clock import Clock
from cocotb.triggers import RisingEdge
from cocotbext.axi import AxiLiteBus, AxiLiteMaster
from t2t_csr_block_csr import T2tCsrBlockCsr


@cocotb.test()
async def test_t2t_csr_end_to_end(dut):
    cocotb.start_soon(Clock(dut.aclk, 10, units="ns").start())

    # Drive inputs and assert active-low synchronous reset
    dut.rx_pkt_cnt_i_reg_rx_counter_ip.value = 0x11223344
    dut.risk_irq_i_reg_irq_status_we.value = 0
    dut.gap_irq_i_reg_irq_status_we.value = 0
    dut.drop_code_i_reg_err_latch_we.value = 0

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
    csr = T2tCsrBlockCsr(axil, base_addr=0x0)

    # 1. Verify reset values across all readable registers (skip live HW counter)
    mismatches = await csr.check_reset_values(skip=("i_reg_rx_counter",))
    assert not mismatches, f"Reset value mismatches: {mismatches}"

    # 2. Verify constant build ID and live wire-through telemetry
    assert await csr.read_i_reg_build_id() == 0x20270101
    assert await csr.read_i_reg_rx_counter() == 0x11223344

    # 3. Field-level RMW on lane-crossing 12-bit threshold (preserves enable & tag_id)
    await csr.write_field("i_reg_global_ctrl", "threshold", 0xABC)
    fields = await csr.read_fields("i_reg_global_ctrl")
    assert fields == {"enable": 1, "threshold": 0xABC, "tag_id": 0xA5}
    assert int(dut.threshold_i_reg_global_ctrl.value) == 0xABC

    # 4. Pulse HW risk_irq_we, verify latched bit, then clear via RW1C write-1
    dut.risk_irq_i_reg_irq_status_ip.value = 1
    dut.risk_irq_i_reg_irq_status_we.value = 1
    await RisingEdge(dut.aclk)
    dut.risk_irq_i_reg_irq_status_we.value = 0
    assert await csr.read_field("i_reg_irq_status", "risk_irq") == 1
    await csr.write_field("i_reg_irq_status", "risk_irq", 1)
    assert await csr.read_field("i_reg_irq_status", "risk_irq") == 0

    # 5. Read-to-clear (RC) and read-to-set (RS) diagnostic register
    first = await csr.read_fields("i_reg_err_latch")
    assert first == {"drop_code": 0xA, "seen_flag": 0x2}
    second = await csr.read_fields("i_reg_err_latch")
    assert second == {"drop_code": 0x0, "seen_flag": 0xF}
```

> **Tip:** If your CSR block lives behind an AXI interconnect at a non-zero offset (for example, `0x4000_0000`), pass `base_addr=0x4000_0000` to `T2tCsrBlockCsr(axil, base_addr=0x4000_0000)`.

---

## Part 8: Writing C / C++ Firmware with `t2t_csr_block_regs.h`

The generated C header compiles cleanly under strict C99 (`-std=c99 -Wall -Wextra -Werror`) and C++11 (`-std=c++11 -Wall -Wextra -Werror`) with precomputed 32-bit masks (eliminating `1U << 32` undefined behavior on full-width fields) and `static inline` volatile MMIO accessors:

```c
#include <stdint.h>
#include <stdio.h>
#include "t2t_csr_block_regs.h"

int t2t_csr_init(uintptr_t bar0_base) {
    /* 1. Verify hardware build ID */
    uint32_t build_id = t2t_csr_block_read32(bar0_base, T2T_CSR_BLOCK_I_REG_BUILD_ID_OFFSET);
    if (build_id != T2T_CSR_BLOCK_I_REG_BUILD_ID_RESET) {
        return -1;
    }

    /* 2. Update 12-bit threshold while preserving enable and tag_id */
    t2t_csr_block_rmw32(
        bar0_base,
        T2T_CSR_BLOCK_I_REG_GLOBAL_CTRL_OFFSET,
        T2T_CSR_BLOCK_I_REG_GLOBAL_CTRL_THRESHOLD_MASK,
        T2T_CSR_BLOCK_I_REG_GLOBAL_CTRL_THRESHOLD_SET(0xABCU)
    );

    /* 3. Read back and extract a single field */
    uint32_t ctrl = t2t_csr_block_read32(bar0_base, T2T_CSR_BLOCK_I_REG_GLOBAL_CTRL_OFFSET);
    uint32_t thresh = T2T_CSR_BLOCK_I_REG_GLOBAL_CTRL_THRESHOLD_GET(ctrl);
    printf("Configured threshold: 0x%03X\n", thresh);

    /* 4. Clear sticky RW1C risk interrupt flag */
    t2t_csr_block_write32(
        bar0_base,
        T2T_CSR_BLOCK_I_REG_IRQ_STATUS_OFFSET,
        T2T_CSR_BLOCK_I_REG_IRQ_STATUS_RISK_IRQ_SET(1U)
    );

    /* 5. Ring write-only doorbell command */
    t2t_csr_block_write32(
        bar0_base,
        T2T_CSR_BLOCK_I_REG_DOORBELL_OFFSET,
        T2T_CSR_BLOCK_I_REG_DOORBELL_CMD_OPCODE_SET(0x42U)
    );

    return 0;
}
```

Compile-check your firmware driver against the generated header:
```bash
cc  -std=c99   -Wall -Wextra -Werror -c driver.c
c++ -std=c++11 -Wall -Wextra -Werror -c driver.cpp
```

---

## Next Steps

- **Full Reference Documentation:** Read [docs/CSR_GENERATOR_GUIDE.md](../docs/CSR_GENERATOR_GUIDE.md) for the complete CSV column table, access-mode matrix, and DRC error list.
- **Full RTLStudio Guide:** See [USER_GUIDE.md](../USER_GUIDE.md) for interactive schematics, FSM diagrams, Signal Readers & Writers tracing, and Verilator/GHDL simulation workflows.
- **Automated Verification Suite:** Run `node --test test/csrGenerator.test.js test/csrGeneratorComprehensive.test.js` in the RTLStudio repository to execute the full live Verilator, Yosys, C99, C++11, Python/cocotb, and SystemRDL verification suite.
