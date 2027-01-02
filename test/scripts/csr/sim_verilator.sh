#!/usr/bin/env bash
# sim_verilator.sh — Self-checking Verilator behavioral simulation & lint script
# Tests generated SystemVerilog (.sv) and Verilog-2005 (.v) CSR blocks across:
#   - Variant A: activeLow, sync, WSTRB=on, ra naming, SLVERR unmapped response
#   - Variant B: activeHigh, async, WSTRB=off, compact naming, OKAY unmapped response
#   - Verilog-2005 (.v): full behavioral simulation of Variant A

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/rtlstudio/oss-cad-suite/bin:$HOME/oss-cad-suite/bin:$PATH"

if ! command -v verilator >/dev/null 2>&1; then
  echo "[sim_verilator] SKIP: verilator not found on PATH"
  exit 77
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[sim_verilator] ERROR: node not found on PATH" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rtl-csr-verilator-XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "[sim_verilator] Using $(verilator --version | head -n 1)"

# 1. Generate SV Variant A, SV Variant B, Verilog-2005 Variant A, Verilog-2005 Variant B
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/sv_a" --language systemverilog --reset-polarity activeLow  --reset-type sync  --wstrb true  --field-naming ra      --unmapped slverr
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/sv_b" --language systemverilog --reset-polarity activeHigh --reset-type async --wstrb false --field-naming compact --unmapped okay
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/v_a"  --language verilog       --reset-polarity activeLow  --reset-type sync  --wstrb true  --field-naming ra      --unmapped slverr
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/v_b"  --language verilog       --reset-polarity activeHigh --reset-type async --wstrb false --field-naming compact --unmapped okay

# 2. Strict lint checks across all 4 variants
echo "[sim_verilator] Running verilator --lint-only -Wall on SV & Verilog variants..."
verilator --lint-only -Wall --top-module ks_csr "$WORK_DIR/sv_a/ks_csr.sv"
verilator --lint-only -Wall --top-module ks_csr "$WORK_DIR/sv_b/ks_csr.sv"
verilator --lint-only -Wall --top-module ks_csr "$WORK_DIR/v_a/ks_csr.v"
verilator --lint-only -Wall --top-module ks_csr "$WORK_DIR/v_b/ks_csr.v"

# 3. Write self-checking testbench for Variant A (reused for both SV and Verilog-2005 DUTs)
cat > "$WORK_DIR/tb_ks_csr_a.sv" << 'EOF'
`timescale 1ns/1ps
module tb_ks_csr_a;
  logic        aclk = 0;
  logic        aresetn = 0;
  logic [5:0]  s_axi_awaddr = '0;
  logic [2:0]  s_axi_awprot = '0;
  logic        s_axi_awvalid = 0;
  logic        s_axi_awready;
  logic [31:0] s_axi_wdata = '0;
  logic [3:0]  s_axi_wstrb = 4'hF;
  logic        s_axi_wvalid = 0;
  logic        s_axi_wready;
  logic [1:0]  s_axi_bresp;
  logic        s_axi_bvalid;
  logic        s_axi_bready = 0;
  logic [5:0]  s_axi_araddr = '0;
  logic [2:0]  s_axi_arprot = '0;
  logic        s_axi_arvalid = 0;
  logic        s_axi_arready;
  logic [31:0] s_axi_rdata;
  logic [1:0]  s_axi_rresp;
  logic        s_axi_rvalid;
  logic        s_axi_rready = 0;

  logic        en_ctrl_a;
  logic [11:0] thresh_ctrl_a;
  logic [7:0]  hi_byte_ctrl_a;
  logic        en_ctrl_b;
  logic [31:0] live_cnt_stat_ip = 32'hDEAD_BEEF;
  logic [7:0]  cmd_code_cmd;
  logic [3:0]  f_w1c_flags;
  logic [3:0]  f_w1c_flags_ip = 4'h0;
  logic        f_w1c_flags_we = 1'b0;
  logic [3:0]  f_w1s_flags;
  logic [3:0]  f_w0c_flags;
  logic [3:0]  f_rc_rdact;
  logic [3:0]  f_rc_rdact_ip = 4'h0;
  logic        f_rc_rdact_we = 1'b0;
  logic [3:0]  f_rs_rdact;
  logic [31:0] data_full_reg;

  always #5 aclk = ~aclk;

  ks_csr dut (.*);

  task automatic axi_write(input logic [5:0] addr, input logic [31:0] data, input logic [3:0] strb, input int mode, output logic [1:0] resp);
    @(negedge aclk);
    if (mode == 0) begin
      s_axi_awaddr = addr; s_axi_awvalid = 1;
      s_axi_wdata  = data; s_axi_wstrb   = strb; s_axi_wvalid = 1;
      s_axi_bready = 1;
      @(posedge aclk); @(negedge aclk);
      s_axi_awvalid = 0; s_axi_wvalid = 0;
    end else if (mode == 1) begin
      s_axi_awaddr = addr; s_axi_awvalid = 1; s_axi_bready = 1;
      @(posedge aclk); @(negedge aclk);
      s_axi_awvalid = 0;
      s_axi_wdata  = data; s_axi_wstrb = strb; s_axi_wvalid = 1;
      @(posedge aclk); @(negedge aclk);
      s_axi_wvalid = 0;
    end else begin
      s_axi_wdata  = data; s_axi_wstrb = strb; s_axi_wvalid = 1; s_axi_bready = 1;
      @(posedge aclk); @(negedge aclk);
      s_axi_wvalid = 0;
      s_axi_awaddr = addr; s_axi_awvalid = 1;
      @(posedge aclk); @(negedge aclk);
      s_axi_awvalid = 0;
    end
    while (!s_axi_bvalid) @(posedge aclk);
    resp = s_axi_bresp;
    @(negedge aclk);
    s_axi_bready = 0;
  endtask

  task automatic axi_read(input logic [5:0] addr, output logic [31:0] data, output logic [1:0] resp);
    @(negedge aclk);
    s_axi_araddr = addr; s_axi_arvalid = 1; s_axi_rready = 1;
    @(posedge aclk); @(negedge aclk);
    s_axi_arvalid = 0;
    while (!s_axi_rvalid) @(posedge aclk);
    data = s_axi_rdata;
    resp = s_axi_rresp;
    @(negedge aclk);
    s_axi_rready = 0;
  endtask

  logic [31:0] rdata;
  logic [1:0]  resp;

  initial begin
    aresetn = 0;
    repeat (3) @(posedge aclk);
    @(negedge aclk);
    aresetn = 1;
    @(posedge aclk);

    // 1. Constant RO (0x00)
    axi_read(6'h00, rdata, resp);
    if (resp !== 2'b00 || rdata !== 32'hCAFEBABE) $fatal(1, "ID mismatch: %h", rdata);
    axi_write(6'h00, 32'h0, 4'hF, 0, resp);
    axi_read(6'h00, rdata, resp);
    if (rdata !== 32'hCAFEBABE) $fatal(1, "Constant RO mutated: %h", rdata);

    // 2. Lane-crossing WSTRB + AW-before-W (mode 1) + W-before-AW (mode 2)
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA5001231) $fatal(1, "ctrl_a reset mismatch: %h", rdata);
    axi_write(6'h04, 32'hFFFFFFE0, 4'b0001, 1, resp);
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA50012E0) $fatal(1, "WSTRB lane0 failed: %h", rdata);
    axi_write(6'h04, 32'h0000BC00, 4'b0010, 2, resp);
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA500BCE0 || thresh_ctrl_a !== 12'hBCE) $fatal(1, "WSTRB lane1 failed: %h", rdata);

    // 3. SW-only scratchpad (0x08)
    axi_read(6'h08, rdata, resp);
    if (rdata !== 32'h00005A00) $fatal(1, "ctrl_b reset mismatch: %h", rdata);
    axi_write(6'h08, 32'h0000A701, 4'hF, 0, resp);
    axi_read(6'h08, rdata, resp);
    if (rdata !== 32'h0000A701 || en_ctrl_b !== 1'b1) $fatal(1, "ctrl_b rw failed: %h", rdata);

    // 4. Live HW wire-through RO (0x0C)
    axi_read(6'h0C, rdata, resp);
    if (rdata !== 32'hDEAD_BEEF) $fatal(1, "stat wire-through failed: %h", rdata);
    live_cnt_stat_ip = 32'h1122_3344;
    axi_read(6'h0C, rdata, resp);
    if (rdata !== 32'h1122_3344) $fatal(1, "stat update failed: %h", rdata);

    // 5. WO doorbell (0x10)
    axi_write(6'h10, 32'h0000007E, 4'hF, 0, resp);
    if (cmd_code_cmd !== 8'h7E) $fatal(1, "WO port mismatch: %h", cmd_code_cmd);
    axi_read(6'h10, rdata, resp);
    if (rdata !== 32'h0) $fatal(1, "WO read must be 0, got %h", rdata);

    // 6. RW1C, RW1S, RW0C + HW _we + SW-over-HW priority (0x14)
    axi_read(6'h14, rdata, resp);
    if (rdata !== 32'h00000F1F) $fatal(1, "flags reset mismatch: %h", rdata);
    axi_write(6'h14, 32'h00000E43, 4'hF, 0, resp);
    axi_read(6'h14, rdata, resp);
    if (rdata !== 32'h00000E5C) $fatal(1, "RW1C/RW1S/RW0C failed: %h", rdata);

    @(negedge aclk);
    f_w1c_flags_ip = 4'h9; f_w1c_flags_we = 1'b1;
    @(posedge aclk); @(negedge aclk);
    f_w1c_flags_we = 1'b0;
    if (f_w1c_flags !== 4'h9) $fatal(1, "HW _we failed: %h", f_w1c_flags);

    @(negedge aclk);
    s_axi_awaddr = 6'h14; s_axi_awvalid = 1;
    s_axi_wdata  = 32'h00000F01; s_axi_wstrb = 4'b0001; s_axi_wvalid = 1; s_axi_bready = 1;
    f_w1c_flags_ip = 4'hF; f_w1c_flags_we = 1'b1;
    @(posedge aclk); @(negedge aclk);
    s_axi_awvalid = 0; s_axi_wvalid = 0; f_w1c_flags_we = 1'b0;
    while (!s_axi_bvalid) @(posedge aclk);
    @(negedge aclk); s_axi_bready = 0;
    if (f_w1c_flags !== 4'h8) $fatal(1, "SW priority over HW _we failed: %h", f_w1c_flags);

    // 7. RC and RS (0x18)
    axi_read(6'h18, rdata, resp);
    if (rdata !== 32'h0000002A) $fatal(1, "rdact first read mismatch: %h", rdata);
    axi_read(6'h18, rdata, resp);
    if (rdata !== 32'h000000F0) $fatal(1, "RC/RS second read mismatch: %h", rdata);

    // 8. NONE (0x1C) & default full-width (0x20)
    axi_write(6'h1C, 32'hFFFFFFFF, 4'hF, 0, resp);
    axi_read(6'h1C, rdata, resp);
    if (rdata !== 32'h0) $fatal(1, "NONE read must be 0: %h", rdata);
    axi_read(6'h20, rdata, resp);
    if (rdata !== 32'h13579BDF || data_full_reg !== 32'h13579BDF) $fatal(1, "full_reg mismatch: %h", rdata);

    // 9. Unmapped address -> SLVERR
    axi_read(6'h3C, rdata, resp);
    if (resp !== 2'b10 || rdata !== 32'h0) $fatal(1, "Unmapped read SLVERR failed");
    axi_write(6'h3C, 32'h12345678, 4'hF, 0, resp);
    if (resp !== 2'b10) $fatal(1, "Unmapped write SLVERR failed");

    $display("VERILATOR_VARIANT_A_PASS");
    $finish;
  end
endmodule
EOF

# 4. Write self-checking testbench for Variant B (activeHigh, async, WSTRB=off, compact, OKAY)
cat > "$WORK_DIR/tb_ks_csr_b.sv" << 'EOF'
`timescale 1ns/1ps
module tb_ks_csr_b;
  logic        aclk = 0;
  logic        areset = 0;
  logic [5:0]  s_axi_awaddr = '0;
  logic [2:0]  s_axi_awprot = '0;
  logic        s_axi_awvalid = 0;
  logic        s_axi_awready;
  logic [31:0] s_axi_wdata = '0;
  logic [3:0]  s_axi_wstrb = 4'h0;
  logic        s_axi_wvalid = 0;
  logic        s_axi_wready;
  logic [1:0]  s_axi_bresp;
  logic        s_axi_bvalid;
  logic        s_axi_bready = 0;
  logic [5:0]  s_axi_araddr = '0;
  logic [2:0]  s_axi_arprot = '0;
  logic        s_axi_arvalid = 0;
  logic        s_axi_arready;
  logic [31:0] s_axi_rdata;
  logic [1:0]  s_axi_rresp;
  logic        s_axi_rvalid;
  logic        s_axi_rready = 0;

  logic        en_ctrl_a;
  logic [11:0] thresh;
  logic [7:0]  hi_byte;
  logic        en_ctrl_b;
  logic [31:0] live_cnt_in = 32'h0;
  logic [7:0]  cmd_code;
  logic [3:0]  f_w1c;
  logic [3:0]  f_w1c_in = 4'h0;
  logic        f_w1c_we = 1'b0;
  logic [3:0]  f_w1s;
  logic [3:0]  f_w0c;
  logic [3:0]  f_rc;
  logic [3:0]  f_rc_in = 4'h0;
  logic        f_rc_we = 1'b0;
  logic [3:0]  f_rs;
  logic [31:0] data;

  always #5 aclk = ~aclk;

  ks_csr dut (.*);

  initial begin
    areset = 0; #1; areset = 1; #1;
    if (thresh !== 12'h123 || hi_byte !== 8'hA5 || en_ctrl_a !== 1'b1)
      $fatal(1, "Async activeHigh reset failed: thresh=%h hi_byte=%h en=%b", thresh, hi_byte, en_ctrl_a);

    @(negedge aclk); areset = 0;

    // WSTRB=off: s_axi_wstrb=4'h0 still writes full 32-bit word
    @(negedge aclk);
    s_axi_awaddr = 6'h04; s_axi_awvalid = 1;
    s_axi_wdata  = 32'h55007890; s_axi_wstrb = 4'h0; s_axi_wvalid = 1; s_axi_bready = 1;
    @(posedge aclk); @(negedge aclk);
    s_axi_awvalid = 0; s_axi_wvalid = 0;
    while (!s_axi_bvalid) @(posedge aclk);
    if (s_axi_bresp !== 2'b00) $fatal(1, "Write bresp=%b", s_axi_bresp);
    @(negedge aclk); s_axi_bready = 0;
    if (thresh !== 12'h789 || hi_byte !== 8'h55 || en_ctrl_a !== 1'b0)
      $fatal(1, "WSTRB=off write failed");

    // Unmapped address -> OKAY (2'b00)
    @(negedge aclk);
    s_axi_araddr = 6'h3C; s_axi_arvalid = 1; s_axi_rready = 1;
    @(posedge aclk); @(negedge aclk);
    s_axi_arvalid = 0;
    while (!s_axi_rvalid) @(posedge aclk);
    if (s_axi_rresp !== 2'b00 || s_axi_rdata !== 32'h0) $fatal(1, "Unmapped OKAY read failed");

    $display("VERILATOR_VARIANT_B_PASS");
    $finish;
  end
endmodule
EOF

# 5. Build and run all 3 live Verilator behavioral simulations
echo "[sim_verilator] Simulating SystemVerilog Variant A..."
verilator --binary -Wno-fatal --top-module tb_ks_csr_a -Mdir "$WORK_DIR/obj_sv_a" "$WORK_DIR/sv_a/ks_csr.sv" "$WORK_DIR/tb_ks_csr_a.sv" >/dev/null
"$WORK_DIR/obj_sv_a/Vtb_ks_csr_a" | grep -q "VERILATOR_VARIANT_A_PASS"

echo "[sim_verilator] Simulating SystemVerilog Variant B..."
verilator --binary -Wno-fatal --top-module tb_ks_csr_b -Mdir "$WORK_DIR/obj_sv_b" "$WORK_DIR/sv_b/ks_csr.sv" "$WORK_DIR/tb_ks_csr_b.sv" >/dev/null
"$WORK_DIR/obj_sv_b/Vtb_ks_csr_b" | grep -q "VERILATOR_VARIANT_B_PASS"

echo "[sim_verilator] Simulating Verilog-2005 Variant A..."
verilator --binary -Wno-fatal --top-module tb_ks_csr_a -Mdir "$WORK_DIR/obj_v_a" "$WORK_DIR/v_a/ks_csr.v" "$WORK_DIR/tb_ks_csr_a.sv" >/dev/null
"$WORK_DIR/obj_v_a/Vtb_ks_csr_a" | grep -q "VERILATOR_VARIANT_A_PASS"

echo "[sim_verilator] PASS (4 lint checks + 3 behavioral simulations)"
