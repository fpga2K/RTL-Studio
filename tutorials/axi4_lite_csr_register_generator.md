![RTLStudio v0.13.0 AXI4-Lite CSR Register Generator](axi4_lite_csr_cover.jpg)

# Stop Hand-Coding AXI4-Lite CSR Blocks: Generate SystemVerilog, Verilog & VHDL Directly from CSV in VS Code

Writing AXI4-Lite control and status register (CSR) blocks by hand is one of the easiest places for subtle FPGA bugs to creep in—off-by-one bit slices, mismatched byte strobes, forgotten `RW1C` interrupt clear logic, or address collisions that only show up during bring-up.

In **RTLStudio v0.13.0**, we added a built-in **AXI4-Lite CSR Register Generator** right inside VS Code. Point it at your CSV register map, choose **SystemVerilog**, **Verilog-2005**, or **VHDL** in Settings, and generate a self-contained, lint-clean AXI4-Lite slave module in one click—no external Python environment or commercial license required.

---

## What You Need

1. **Two CSV files** describing your register map:
   - A **blocks CSV** (mapping register instances to byte offsets)
   - A **registers CSV** (defining register widths, fields, bit offsets, reset values, and SW/HW access modes)
2. **Optional `csv.js` mapping script** — if one doesn't exist in your CSV folder, RTLStudio automatically generates a default Register Assistant-compatible `csv.js` for you.

---

## Step 1: Prepare Your CSR CSV Files

Here is a compact example based on a real 32-bit FPGA control block (`t2t_csr_block`).

**`t2t_csr_blocks.csv`**
```csv
Block Name,Block Component Name,Block Instance Name,BlockMap Name,BlockMap Instance Name,BlockMap Instance Address
t2t_csr_block,REG_BUILD_ID,i_reg_build_id,Default,i_reg_build_id,0x00
t2t_csr_block,REG_GLOBAL_CTRL,i_reg_global_ctrl,Default,i_reg_global_ctrl,0x0C
t2t_csr_block,REG_IRQ_STATUS,i_reg_irq_status,Default,i_reg_irq_status,0x14
t2t_csr_block,REG_RISK_KILL_SWITCH,i_reg_risk_kill_switch,Default,i_reg_risk_kill_switch,0x80
```

**`t2t_csr_registers.csv`**
```csv
Register Name,Register Width,Register Access,Register HW Access,Register Reset Value,Field Name,Field Offset,Field Width,Field Access,Field HW Access,Field Reset Value
REG_BUILD_ID,32,ro,wo,0x010000F2,target_id,0,8,ro,wo,0xF2
REG_BUILD_ID,,,,,major_ver,24,8,ro,wo,0x01
REG_GLOBAL_CTRL,32,rw,ro,0x0,t2t_enable,0,1,rw,ro,0x0
REG_GLOBAL_CTRL,,,,,soft_reset,1,1,rw,ro,0x0
REG_IRQ_STATUS,32,rw,rw,0x0,risk_reject_irq,0,1,rw1c,rw,0x0
REG_IRQ_STATUS,,,,,mdp3_gap_irq,1,1,rw1c,rw,0x0
REG_RISK_KILL_SWITCH,32,rw,rw,0x1,kill_active,0,1,rw,rw,0x1
REG_RISK_KILL_SWITCH,,,,,kill_clear_key,8,8,rw,ro,0x0
```

Notice how cleanly different hardware/software semantics are expressed:
- **`ro` (SW) / `wo` (HW)** (`REG_BUILD_ID`): Wire-through hardware inputs directly into the AXI read mux—zero wasted flip-flops.
- **`rw` (SW) / `ro` (HW)** (`REG_GLOBAL_CTRL`): Software-writable control registers exported as hardware outputs.
- **`rw1c` (SW) / `rw` (HW)** (`REG_IRQ_STATUS`): Write-1-to-clear interrupt status bits with hardware write-enable (`_we`) and data input (`_ip` / `_in`) ports.

---

## Step 2: Choose Your Output Language & RTL Options

Open **VS Code Settings (`Cmd+,` / `Ctrl+,`) → Extensions → RTLStudio** and configure the generator once in Global Settings:

| Setting | Options | Default |
| :--- | :--- | :--- |
| `rtlStudio.csrOutputLanguage` | `systemverilog` · `verilog` · `vhdl` | `systemverilog` |
| `rtlStudio.csrResetPolarity` | `activeLow` (`aresetn`) · `activeHigh` (`areset`) | `activeLow` |
| `rtlStudio.csrResetType` | `sync` · `async` | `sync` |
| `rtlStudio.csrEnableWstrb` | `true` · `false` | `true` |
| `rtlStudio.csrFieldNaming` | `ra` (`<field>_<inst>`) · `compact` (`<field>`) | `ra` |
| `rtlStudio.csrUnmappedResponse` | `slverr` · `okay` | `slverr` |

---

## Step 3: Generate the AXI4-Lite Module in One Click

1. Right-click either `t2t_csr_blocks.csv` or `t2t_csr_registers.csv` in the VS Code Explorer (or Editor), and choose:
   **`RTLStudio: Generate AXI4-Lite Registers from CSR CSV`**
   *(You can also launch it from the RTLStudio **Tasks** sidebar.)*
2. RTLStudio automatically:
   - Discovers the sibling CSV in the same directory.
   - Auto-creates `csv.js` if missing (so you can customize column header names or custom access-mode aliases anytime without changing your spreadsheets).
   - Runs **intrinsic DRC checks**—catching overlapping bit fields, out-of-range bit slices, duplicate addresses or instance names, unaligned 4-byte offsets, undefined register references, and reserved HDL keywords before writing a single line of RTL.
   - Emits `t2t_csr_block.sv` (or `.v` / `.vhd`), indexes it into your **Hierarchy** view, and opens it in the editor.

---

## Step 4: Customize `csv.js` (Optional)

If your team uses different CSV column headers or custom access abbreviations (for example, `W1C` or `READ-WRITE-1-TO-CLEAR`), edit the auto-generated `csv.js`:

```javascript
colMapping.put("Reg Name",     CSVImport.COLUMNS.regName);
colMapping.put("Byte Offset",  CSVImport.COLUMNS.blockMapInstanceAddress);

// Custom access-mode alias
case "W1C":
case "RW1C":
  return RAAccessType.RW_WRITE_1_TO_CLEAR;
```

RTLStudio parses `csv.js` statically—no arbitrary script execution—and applies your mappings on the next run.

---

## Verified Out of the Box

Every generated AXI4-Lite slave module includes:
- Independent `AW` and `W` channel capture (handling split address/data handshakes cleanly)
- Per-byte-lane `s_axi_wstrb` masking
- Configurable `SLVERR` (`2'b10`) or `OKAY` (`2'b00`) responses for unmapped addresses
- Zero warnings under strict **`verilator --lint-only -Wall`** and clean **`yosys`** elaboration

Once generated, you can immediately open the block in RTLStudio's **Interactive Schematic Viewer** or trace any register field's readers and writers across your design.

---

## Try RTLStudio

RTLStudio is open source and built for SystemVerilog, Verilog, VHDL, PipelineC, Google XLS (DSLX), Vivado/Vitis HLS, and TCL/XDC/UCF workflows in VS Code:

🔗 **GitHub:** https://github.com/fpga2K/RTL-Studio

If you use CSV or spreadsheet-based register maps in your FPGA flow, what feature would you want next—C/C++ header generation, SystemRDL export, or Markdown register docs? Let me know in the comments!

#FPGA #RTL #SystemVerilog #Verilog #VHDL #AXI4Lite #HardwareEngineering #VSCode #OpenSourceEDA #RTLStudio
