#!/usr/bin/env bash
# sim_iverilog.sh — Self-checking Icarus Verilog (iverilog/vvp) behavioral simulation script
# Tests generated Verilog-2005 (.v) CSR blocks across:
#   - Variant A: activeLow, sync, WSTRB=on, ra naming, SLVERR unmapped response
#   - Variant B: activeHigh, async, WSTRB=off, compact naming, OKAY unmapped response

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/rtlstudio/oss-cad-suite/bin:$HOME/oss-cad-suite/bin:$PATH"

if ! command -v iverilog >/dev/null 2>&1 || ! command -v vvp >/dev/null 2>&1; then
  echo "[sim_iverilog] SKIP: iverilog/vvp not found on PATH"
  exit 77
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[sim_iverilog] ERROR: node not found on PATH" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rtl-csr-iverilog-XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "[sim_iverilog] Using $(iverilog -V | head -n 1)"

# 1. Generate Verilog-2005 Variant A & Variant B
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/v_a" --language verilog --reset-polarity activeLow  --reset-type sync  --wstrb true  --field-naming ra      --unmapped slverr
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/v_b" --language verilog --reset-polarity activeHigh --reset-type async --wstrb false --field-naming compact --unmapped okay

# 2. Write pure Verilog-2005 self-checking testbench for Variant A
cat > "$WORK_DIR/tb_ks_csr_a.v" << 'EOF'
`timescale 1ns/1ps
module tb_ks_csr_a;
  reg         aclk;
  reg         aresetn;
  reg  [5:0]  s_axi_awaddr;
  reg  [2:0]  s_axi_awprot;
  reg         s_axi_awvalid;
  wire        s_axi_awready;
  reg  [31:0] s_axi_wdata;
  reg  [3:0]  s_axi_wstrb;
  reg         s_axi_wvalid;
  wire        s_axi_wready;
  wire [1:0]  s_axi_bresp;
  wire        s_axi_bvalid;
  reg         s_axi_bready;
  reg  [5:0]  s_axi_araddr;
  reg  [2:0]  s_axi_arprot;
  reg         s_axi_arvalid;
  wire        s_axi_arready;
  wire [31:0] s_axi_rdata;
  wire [1:0]  s_axi_rresp;
  wire        s_axi_rvalid;
  reg         s_axi_rready;

  wire        en_ctrl_a;
  wire [11:0] thresh_ctrl_a;
  wire [7:0]  hi_byte_ctrl_a;
  wire        en_ctrl_b;
  reg  [31:0] live_cnt_stat_ip;
  wire [7:0]  cmd_code_cmd;
  wire [3:0]  f_w1c_flags;
  reg  [3:0]  f_w1c_flags_ip;
  reg         f_w1c_flags_we;
  wire [3:0]  f_w1s_flags;
  wire [3:0]  f_w0c_flags;
  wire [3:0]  f_rc_rdact;
  reg  [3:0]  f_rc_rdact_ip;
  reg         f_rc_rdact_we;
  wire [3:0]  f_rs_rdact;
  wire [31:0] data_full_reg;

  integer errors;
  reg [31:0] rdata;
  reg [1:0]  resp;

  initial aclk = 1'b0;
  always #5 aclk = ~aclk;

  ks_csr dut (
    .aclk             (aclk),
    .aresetn          (aresetn),
    .s_axi_awaddr     (s_axi_awaddr),
    .s_axi_awprot     (s_axi_awprot),
    .s_axi_awvalid    (s_axi_awvalid),
    .s_axi_awready    (s_axi_awready),
    .s_axi_wdata      (s_axi_wdata),
    .s_axi_wstrb      (s_axi_wstrb),
    .s_axi_wvalid     (s_axi_wvalid),
    .s_axi_wready     (s_axi_wready),
    .s_axi_bresp      (s_axi_bresp),
    .s_axi_bvalid     (s_axi_bvalid),
    .s_axi_bready     (s_axi_bready),
    .s_axi_araddr     (s_axi_araddr),
    .s_axi_arprot     (s_axi_arprot),
    .s_axi_arvalid    (s_axi_arvalid),
    .s_axi_arready    (s_axi_arready),
    .s_axi_rdata      (s_axi_rdata),
    .s_axi_rresp      (s_axi_rresp),
    .s_axi_rvalid     (s_axi_rvalid),
    .s_axi_rready     (s_axi_rready),
    .en_ctrl_a        (en_ctrl_a),
    .thresh_ctrl_a    (thresh_ctrl_a),
    .hi_byte_ctrl_a   (hi_byte_ctrl_a),
    .en_ctrl_b        (en_ctrl_b),
    .live_cnt_stat_ip (live_cnt_stat_ip),
    .cmd_code_cmd     (cmd_code_cmd),
    .f_w1c_flags      (f_w1c_flags),
    .f_w1c_flags_ip   (f_w1c_flags_ip),
    .f_w1c_flags_we   (f_w1c_flags_we),
    .f_w1s_flags      (f_w1s_flags),
    .f_w0c_flags      (f_w0c_flags),
    .f_rc_rdact       (f_rc_rdact),
    .f_rc_rdact_ip    (f_rc_rdact_ip),
    .f_rc_rdact_we    (f_rc_rdact_we),
    .f_rs_rdact       (f_rs_rdact),
    .data_full_reg    (data_full_reg)
  );

  task axi_write;
    input [5:0]  addr;
    input [31:0] data;
    input [3:0]  strb;
    input integer mode;
    output [1:0] bresp_out;
    begin
      @(negedge aclk);
      if (mode == 0) begin
        s_axi_awaddr = addr; s_axi_awvalid = 1'b1;
        s_axi_wdata  = data; s_axi_wstrb   = strb; s_axi_wvalid = 1'b1;
        s_axi_bready = 1'b1;
        @(posedge aclk); @(negedge aclk);
        s_axi_awvalid = 1'b0; s_axi_wvalid = 1'b0;
      end else if (mode == 1) begin
        s_axi_awaddr = addr; s_axi_awvalid = 1'b1; s_axi_bready = 1'b1;
        @(posedge aclk); @(negedge aclk);
        s_axi_awvalid = 1'b0;
        s_axi_wdata  = data; s_axi_wstrb = strb; s_axi_wvalid = 1'b1;
        @(posedge aclk); @(negedge aclk);
        s_axi_wvalid = 1'b0;
      end else begin
        s_axi_wdata  = data; s_axi_wstrb = strb; s_axi_wvalid = 1'b1; s_axi_bready = 1'b1;
        @(posedge aclk); @(negedge aclk);
        s_axi_wvalid = 1'b0;
        s_axi_awaddr = addr; s_axi_awvalid = 1'b1;
        @(posedge aclk); @(negedge aclk);
        s_axi_awvalid = 1'b0;
      end
      while (!s_axi_bvalid) @(posedge aclk);
      bresp_out = s_axi_bresp;
      @(negedge aclk);
      s_axi_bready = 1'b0;
    end
  endtask

  task axi_read;
    input  [5:0]  addr;
    output [31:0] rdata_out;
    output [1:0]  rresp_out;
    begin
      @(negedge aclk);
      s_axi_araddr = addr; s_axi_arvalid = 1'b1; s_axi_rready = 1'b1;
      @(posedge aclk); @(negedge aclk);
      s_axi_arvalid = 1'b0;
      while (!s_axi_rvalid) @(posedge aclk);
      rdata_out = s_axi_rdata;
      rresp_out = s_axi_rresp;
      @(negedge aclk);
      s_axi_rready = 1'b0;
    end
  endtask

  initial begin
    errors           = 0;
    aresetn          = 1'b0;
    s_axi_awaddr     = 6'h0;
    s_axi_awprot     = 3'h0;
    s_axi_awvalid    = 1'b0;
    s_axi_wdata      = 32'h0;
    s_axi_wstrb      = 4'hF;
    s_axi_wvalid     = 1'b0;
    s_axi_bready     = 1'b0;
    s_axi_araddr     = 6'h0;
    s_axi_arprot     = 3'h0;
    s_axi_arvalid    = 1'b0;
    s_axi_rready     = 1'b0;
    live_cnt_stat_ip = 32'hDEAD_BEEF;
    f_w1c_flags_ip   = 4'h0;
    f_w1c_flags_we   = 1'b0;
    f_rc_rdact_ip    = 4'h0;
    f_rc_rdact_we    = 1'b0;

    repeat (3) @(posedge aclk);
    @(negedge aclk);
    aresetn = 1'b1;
    @(posedge aclk);

    // 1. Constant RO (0x00)
    axi_read(6'h00, rdata, resp);
    if (resp !== 2'b00 || rdata !== 32'hCAFEBABE) begin $display("FAIL: ID mismatch %h", rdata); errors = errors + 1; end
    axi_write(6'h00, 32'h0, 4'hF, 0, resp);
    axi_read(6'h00, rdata, resp);
    if (rdata !== 32'hCAFEBABE) begin $display("FAIL: Constant RO mutated %h", rdata); errors = errors + 1; end

    // 2. Lane-crossing WSTRB + AW-before-W + W-before-AW (0x04)
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA5001231) begin $display("FAIL: ctrl_a reset %h", rdata); errors = errors + 1; end
    axi_write(6'h04, 32'hFFFFFFE0, 4'b0001, 1, resp);
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA50012E0) begin $display("FAIL: WSTRB lane0 %h", rdata); errors = errors + 1; end
    axi_write(6'h04, 32'h0000BC00, 4'b0010, 2, resp);
    axi_read(6'h04, rdata, resp);
    if (rdata !== 32'hA500BCE0 || thresh_ctrl_a !== 12'hBCE) begin $display("FAIL: WSTRB lane1 %h", rdata); errors = errors + 1; end

    // 3. SW-only scratchpad (0x08)
    axi_read(6'h08, rdata, resp);
    if (rdata !== 32'h00005A00) begin $display("FAIL: ctrl_b reset %h", rdata); errors = errors + 1; end
    axi_write(6'h08, 32'h0000A701, 4'hF, 0, resp);
    axi_read(6'h08, rdata, resp);
    if (rdata !== 32'h0000A701 || en_ctrl_b !== 1'b1) begin $display("FAIL: ctrl_b rw %h", rdata); errors = errors + 1; end

    // 4. Live HW wire-through RO (0x0C)
    axi_read(6'h0C, rdata, resp);
    if (rdata !== 32'hDEAD_BEEF) begin $display("FAIL: stat %h", rdata); errors = errors + 1; end
    live_cnt_stat_ip = 32'h1122_3344;
    axi_read(6'h0C, rdata, resp);
    if (rdata !== 32'h1122_3344) begin $display("FAIL: stat update %h", rdata); errors = errors + 1; end

    // 5. WO doorbell (0x10)
    axi_write(6'h10, 32'h0000007E, 4'hF, 0, resp);
    if (cmd_code_cmd !== 8'h7E) begin $display("FAIL: WO port %h", cmd_code_cmd); errors = errors + 1; end
    axi_read(6'h10, rdata, resp);
    if (rdata !== 32'h0) begin $display("FAIL: WO read %h", rdata); errors = errors + 1; end

    // 6. RW1C, RW1S, RW0C + HW _we + SW-over-HW priority (0x14)
    axi_read(6'h14, rdata, resp);
    if (rdata !== 32'h00000F1F) begin $display("FAIL: flags reset %h", rdata); errors = errors + 1; end
    axi_write(6'h14, 32'h00000E43, 4'hF, 0, resp);
    axi_read(6'h14, rdata, resp);
    if (rdata !== 32'h00000E5C) begin $display("FAIL: flags ops %h", rdata); errors = errors + 1; end

    @(negedge aclk);
    f_w1c_flags_ip = 4'h9; f_w1c_flags_we = 1'b1;
    @(posedge aclk); @(negedge aclk);
    f_w1c_flags_we = 1'b0;
    if (f_w1c_flags !== 4'h9) begin $display("FAIL: HW _we %h", f_w1c_flags); errors = errors + 1; end

    @(negedge aclk);
    s_axi_awaddr = 6'h14; s_axi_awvalid = 1'b1;
    s_axi_wdata  = 32'h00000F01; s_axi_wstrb = 4'b0001; s_axi_wvalid = 1'b1; s_axi_bready = 1'b1;
    f_w1c_flags_ip = 4'hF; f_w1c_flags_we = 1'b1;
    @(posedge aclk); @(negedge aclk);
    s_axi_awvalid = 1'b0; s_axi_wvalid = 1'b0; f_w1c_flags_we = 1'b0;
    while (!s_axi_bvalid) @(posedge aclk);
    @(negedge aclk); s_axi_bready = 1'b0;
    if (f_w1c_flags !== 4'h8) begin $display("FAIL: SW>HW priority %h", f_w1c_flags); errors = errors + 1; end

    // 7. RC and RS (0x18)
    axi_read(6'h18, rdata, resp);
    if (rdata !== 32'h0000002A) begin $display("FAIL: rdact read1 %h", rdata); errors = errors + 1; end
    axi_read(6'h18, rdata, resp);
    if (rdata !== 32'h000000F0) begin $display("FAIL: rdact read2 %h", rdata); errors = errors + 1; end

    // 8. NONE (0x1C) & default full-width (0x20)
    axi_write(6'h1C, 32'hFFFFFFFF, 4'hF, 0, resp);
    axi_read(6'h1C, rdata, resp);
    if (rdata !== 32'h0) begin $display("FAIL: NONE read %h", rdata); errors = errors + 1; end
    axi_read(6'h20, rdata, resp);
    if (rdata !== 32'h13579BDF || data_full_reg !== 32'h13579BDF) begin $display("FAIL: full_reg %h", rdata); errors = errors + 1; end

    // 9. Unmapped -> SLVERR
    axi_read(6'h3C, rdata, resp);
    if (resp !== 2'b10 || rdata !== 32'h0) begin $display("FAIL: unmapped read SLVERR"); errors = errors + 1; end
    axi_write(6'h3C, 32'h12345678, 4'hF, 0, resp);
    if (resp !== 2'b10) begin $display("FAIL: unmapped write SLVERR"); errors = errors + 1; end

    if (errors == 0) $display("IVERILOG_VARIANT_A_PASS");
    else             $display("IVERILOG_VARIANT_A_FAIL (%0d errors)", errors);
    $finish;
  end
endmodule
EOF

# 3. Write pure Verilog-2005 self-checking testbench for Variant B
cat > "$WORK_DIR/tb_ks_csr_b.v" << 'EOF'
`timescale 1ns/1ps
module tb_ks_csr_b;
  reg         aclk;
  reg         areset;
  reg  [5:0]  s_axi_awaddr;
  reg  [2:0]  s_axi_awprot;
  reg         s_axi_awvalid;
  wire        s_axi_awready;
  reg  [31:0] s_axi_wdata;
  reg  [3:0]  s_axi_wstrb;
  reg         s_axi_wvalid;
  wire        s_axi_wready;
  wire [1:0]  s_axi_bresp;
  wire        s_axi_bvalid;
  reg         s_axi_bready;
  reg  [5:0]  s_axi_araddr;
  reg  [2:0]  s_axi_arprot;
  reg         s_axi_arvalid;
  wire        s_axi_arready;
  wire [31:0] s_axi_rdata;
  wire [1:0]  s_axi_rresp;
  wire        s_axi_rvalid;
  reg         s_axi_rready;

  wire        en_ctrl_a;
  wire [11:0] thresh;
  wire [7:0]  hi_byte;
  wire        en_ctrl_b;
  reg  [31:0] live_cnt_in;
  wire [7:0]  cmd_code;
  wire [3:0]  f_w1c;
  reg  [3:0]  f_w1c_in;
  reg         f_w1c_we;
  wire [3:0]  f_w1s;
  wire [3:0]  f_w0c;
  wire [3:0]  f_rc;
  reg  [3:0]  f_rc_in;
  reg         f_rc_we;
  wire [3:0]  f_rs;
  wire [31:0] data;

  integer errors;

  initial aclk = 1'b0;
  always #5 aclk = ~aclk;

  ks_csr dut (
    .aclk          (aclk),
    .areset        (areset),
    .s_axi_awaddr  (s_axi_awaddr),
    .s_axi_awprot  (s_axi_awprot),
    .s_axi_awvalid (s_axi_awvalid),
    .s_axi_awready (s_axi_awready),
    .s_axi_wdata   (s_axi_wdata),
    .s_axi_wstrb   (s_axi_wstrb),
    .s_axi_wvalid  (s_axi_wvalid),
    .s_axi_wready  (s_axi_wready),
    .s_axi_bresp   (s_axi_bresp),
    .s_axi_bvalid  (s_axi_bvalid),
    .s_axi_bready  (s_axi_bready),
    .s_axi_araddr  (s_axi_araddr),
    .s_axi_arprot  (s_axi_arprot),
    .s_axi_arvalid (s_axi_arvalid),
    .s_axi_arready (s_axi_arready),
    .s_axi_rdata   (s_axi_rdata),
    .s_axi_rresp   (s_axi_rresp),
    .s_axi_rvalid  (s_axi_rvalid),
    .s_axi_rready  (s_axi_rready),
    .en_ctrl_a     (en_ctrl_a),
    .thresh        (thresh),
    .hi_byte       (hi_byte),
    .en_ctrl_b     (en_ctrl_b),
    .live_cnt_in   (live_cnt_in),
    .cmd_code      (cmd_code),
    .f_w1c         (f_w1c),
    .f_w1c_in      (f_w1c_in),
    .f_w1c_we      (f_w1c_we),
    .f_w1s         (f_w1s),
    .f_w0c         (f_w0c),
    .f_rc          (f_rc),
    .f_rc_in       (f_rc_in),
    .f_rc_we       (f_rc_we),
    .f_rs          (f_rs),
    .data          (data)
  );

  initial begin
    errors        = 0;
    areset        = 1'b0;
    s_axi_awaddr  = 6'h0;
    s_axi_awprot  = 3'h0;
    s_axi_awvalid = 1'b0;
    s_axi_wdata   = 32'h0;
    s_axi_wstrb   = 4'h0;
    s_axi_wvalid  = 1'b0;
    s_axi_bready  = 1'b0;
    s_axi_araddr  = 6'h0;
    s_axi_arprot  = 3'h0;
    s_axi_arvalid = 1'b0;
    s_axi_rready  = 1'b0;
    live_cnt_in   = 32'h0;
    f_w1c_in      = 4'h0;
    f_w1c_we      = 1'b0;
    f_rc_in       = 4'h0;
    f_rc_we       = 1'b0;

    // Async activeHigh reset takes effect without clock edge
    #1; areset = 1'b1; #1;
    if (thresh !== 12'h123 || hi_byte !== 8'hA5 || en_ctrl_a !== 1'b1) begin
      $display("FAIL: Async activeHigh reset failed: thresh=%h hi_byte=%h en=%b", thresh, hi_byte, en_ctrl_a);
      errors = errors + 1;
    end

    @(negedge aclk); areset = 1'b0;

    // WSTRB=off: s_axi_wstrb=4'h0 still writes full 32-bit word
    @(negedge aclk);
    s_axi_awaddr = 6'h04; s_axi_awvalid = 1'b1;
    s_axi_wdata  = 32'h55007890; s_axi_wstrb = 4'h0; s_axi_wvalid = 1'b1; s_axi_bready = 1'b1;
    @(posedge aclk); @(negedge aclk);
    s_axi_awvalid = 1'b0; s_axi_wvalid = 1'b0;
    while (!s_axi_bvalid) @(posedge aclk);
    if (s_axi_bresp !== 2'b00) begin $display("FAIL: write bresp=%b", s_axi_bresp); errors = errors + 1; end
    @(negedge aclk); s_axi_bready = 1'b0;
    if (thresh !== 12'h789 || hi_byte !== 8'h55 || en_ctrl_a !== 1'b0) begin
      $display("FAIL: WSTRB=off write failed");
      errors = errors + 1;
    end

    // Unmapped address -> OKAY (2'b00)
    @(negedge aclk);
    s_axi_araddr = 6'h3C; s_axi_arvalid = 1'b1; s_axi_rready = 1'b1;
    @(posedge aclk); @(negedge aclk);
    s_axi_arvalid = 1'b0;
    while (!s_axi_rvalid) @(posedge aclk);
    if (s_axi_rresp !== 2'b00 || s_axi_rdata !== 32'h0) begin
      $display("FAIL: Unmapped OKAY read failed");
      errors = errors + 1;
    end

    if (errors == 0) $display("IVERILOG_VARIANT_B_PASS");
    else             $display("IVERILOG_VARIANT_B_FAIL (%0d errors)", errors);
    $finish;
  end
endmodule
EOF

# 4. Compile & simulate both variants with strict Verilog-2005 warnings
echo "[sim_iverilog] Compiling & simulating Verilog-2005 Variant A..."
iverilog -g2005 -Wall -o "$WORK_DIR/sim_a.vvp" "$WORK_DIR/v_a/ks_csr.v" "$WORK_DIR/tb_ks_csr_a.v"
OUT_A="$(vvp "$WORK_DIR/sim_a.vvp")"
echo "$OUT_A"
echo "$OUT_A" | grep -q "IVERILOG_VARIANT_A_PASS"

echo "[sim_iverilog] Compiling & simulating Verilog-2005 Variant B..."
iverilog -g2005 -Wall -o "$WORK_DIR/sim_b.vvp" "$WORK_DIR/v_b/ks_csr.v" "$WORK_DIR/tb_ks_csr_b.v"
OUT_B="$(vvp "$WORK_DIR/sim_b.vvp")"
echo "$OUT_B"
echo "$OUT_B" | grep -q "IVERILOG_VARIANT_B_PASS"

echo "[sim_iverilog] PASS (Verilog-2005 Variant A + Variant B behavioral simulations)"
