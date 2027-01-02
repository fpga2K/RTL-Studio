#!/usr/bin/env bash
# sim_ghdl.sh — Self-checking GHDL VHDL-2008 behavioral simulation script
# Tests generated VHDL (.vhd) CSR blocks across:
#   - Variant A: activeLow, sync, WSTRB=on, ra naming, SLVERR unmapped response
#   - Variant B: activeHigh, async, WSTRB=off, compact naming, OKAY unmapped response

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/rtlstudio/oss-cad-suite/bin:$HOME/oss-cad-suite/bin:$PATH"

if ! command -v ghdl >/dev/null 2>&1; then
  echo "[sim_ghdl] SKIP: ghdl not found on PATH"
  exit 77
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[sim_ghdl] ERROR: node not found on PATH" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rtl-csr-ghdl-XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "[sim_ghdl] Using $(ghdl --version | head -n 1)"

# 1. Generate VHDL Variant A & Variant B
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/vhd_a" --language vhdl --reset-polarity activeLow  --reset-type sync  --wstrb true  --field-naming ra      --unmapped slverr
node "$SCRIPT_DIR/_generate_csr_collateral.js" --out "$WORK_DIR/vhd_b" --language vhdl --reset-polarity activeHigh --reset-type async --wstrb false --field-naming compact --unmapped okay

# 2. Write self-checking VHDL-2008 testbench for Variant A
cat > "$WORK_DIR/vhd_a/tb_ks_csr_a.vhd" << 'EOF'
library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;
use std.env.all;

entity tb_ks_csr_a is
end entity tb_ks_csr_a;

architecture sim of tb_ks_csr_a is
  constant CLK_PERIOD : time := 10 ns;

  signal aclk             : std_logic := '0';
  signal aresetn          : std_logic := '0';
  signal s_axi_awaddr     : std_logic_vector(5 downto 0) := (others => '0');
  signal s_axi_awprot     : std_logic_vector(2 downto 0) := (others => '0');
  signal s_axi_awvalid    : std_logic := '0';
  signal s_axi_awready    : std_logic;
  signal s_axi_wdata      : std_logic_vector(31 downto 0) := (others => '0');
  signal s_axi_wstrb      : std_logic_vector(3 downto 0) := (others => '1');
  signal s_axi_wvalid     : std_logic := '0';
  signal s_axi_wready     : std_logic;
  signal s_axi_bresp      : std_logic_vector(1 downto 0);
  signal s_axi_bvalid     : std_logic;
  signal s_axi_bready     : std_logic := '0';
  signal s_axi_araddr     : std_logic_vector(5 downto 0) := (others => '0');
  signal s_axi_arprot     : std_logic_vector(2 downto 0) := (others => '0');
  signal s_axi_arvalid    : std_logic := '0';
  signal s_axi_arready    : std_logic;
  signal s_axi_rdata      : std_logic_vector(31 downto 0);
  signal s_axi_rresp      : std_logic_vector(1 downto 0);
  signal s_axi_rvalid     : std_logic;
  signal s_axi_rready     : std_logic := '0';

  signal en_ctrl_a        : std_logic;
  signal thresh_ctrl_a    : std_logic_vector(11 downto 0);
  signal hi_byte_ctrl_a   : std_logic_vector(7 downto 0);
  signal en_ctrl_b        : std_logic;
  signal live_cnt_stat_ip : std_logic_vector(31 downto 0) := x"DEADBEEF";
  signal cmd_code_cmd     : std_logic_vector(7 downto 0);
  signal f_w1c_flags      : std_logic_vector(3 downto 0);
  signal f_w1c_flags_ip   : std_logic_vector(3 downto 0) := x"0";
  signal f_w1c_flags_we   : std_logic := '0';
  signal f_w1s_flags      : std_logic_vector(3 downto 0);
  signal f_w0c_flags      : std_logic_vector(3 downto 0);
  signal f_rc_rdact       : std_logic_vector(3 downto 0);
  signal f_rc_rdact_ip    : std_logic_vector(3 downto 0) := x"0";
  signal f_rc_rdact_we    : std_logic := '0';
  signal f_rs_rdact       : std_logic_vector(3 downto 0);
  signal data_full_reg    : std_logic_vector(31 downto 0);
begin
  aclk <= not aclk after CLK_PERIOD / 2;

  dut : entity work.ks_csr
    port map (
      aclk             => aclk,
      aresetn          => aresetn,
      s_axi_awaddr     => s_axi_awaddr,
      s_axi_awprot     => s_axi_awprot,
      s_axi_awvalid    => s_axi_awvalid,
      s_axi_awready    => s_axi_awready,
      s_axi_wdata      => s_axi_wdata,
      s_axi_wstrb      => s_axi_wstrb,
      s_axi_wvalid     => s_axi_wvalid,
      s_axi_wready     => s_axi_wready,
      s_axi_bresp      => s_axi_bresp,
      s_axi_bvalid     => s_axi_bvalid,
      s_axi_bready     => s_axi_bready,
      s_axi_araddr     => s_axi_araddr,
      s_axi_arprot     => s_axi_arprot,
      s_axi_arvalid    => s_axi_arvalid,
      s_axi_arready    => s_axi_arready,
      s_axi_rdata      => s_axi_rdata,
      s_axi_rresp      => s_axi_rresp,
      s_axi_rvalid     => s_axi_rvalid,
      s_axi_rready     => s_axi_rready,
      en_ctrl_a        => en_ctrl_a,
      thresh_ctrl_a    => thresh_ctrl_a,
      hi_byte_ctrl_a   => hi_byte_ctrl_a,
      en_ctrl_b        => en_ctrl_b,
      live_cnt_stat_ip => live_cnt_stat_ip,
      cmd_code_cmd     => cmd_code_cmd,
      f_w1c_flags      => f_w1c_flags,
      f_w1c_flags_ip   => f_w1c_flags_ip,
      f_w1c_flags_we   => f_w1c_flags_we,
      f_w1s_flags      => f_w1s_flags,
      f_w0c_flags      => f_w0c_flags,
      f_rc_rdact       => f_rc_rdact,
      f_rc_rdact_ip    => f_rc_rdact_ip,
      f_rc_rdact_we    => f_rc_rdact_we,
      f_rs_rdact       => f_rs_rdact,
      data_full_reg    => data_full_reg
    );

  stim : process
    procedure axi_write(
      constant addr : in  std_logic_vector(5 downto 0);
      constant data : in  std_logic_vector(31 downto 0);
      constant strb : in  std_logic_vector(3 downto 0);
      constant mode : in  integer;
      variable resp : out std_logic_vector(1 downto 0)
    ) is
    begin
      wait until falling_edge(aclk);
      if mode = 0 then
        s_axi_awaddr  <= addr; s_axi_awvalid <= '1';
        s_axi_wdata   <= data; s_axi_wstrb   <= strb; s_axi_wvalid <= '1';
        s_axi_bready  <= '1';
        wait until rising_edge(aclk);
        wait until falling_edge(aclk);
        s_axi_awvalid <= '0'; s_axi_wvalid <= '0';
      elsif mode = 1 then
        s_axi_awaddr  <= addr; s_axi_awvalid <= '1'; s_axi_bready <= '1';
        wait until rising_edge(aclk);
        wait until falling_edge(aclk);
        s_axi_awvalid <= '0';
        s_axi_wdata   <= data; s_axi_wstrb <= strb; s_axi_wvalid <= '1';
        wait until rising_edge(aclk);
        wait until falling_edge(aclk);
        s_axi_wvalid  <= '0';
      else
        s_axi_wdata   <= data; s_axi_wstrb <= strb; s_axi_wvalid <= '1'; s_axi_bready <= '1';
        wait until rising_edge(aclk);
        wait until falling_edge(aclk);
        s_axi_wvalid  <= '0';
        s_axi_awaddr  <= addr; s_axi_awvalid <= '1';
        wait until rising_edge(aclk);
        wait until falling_edge(aclk);
        s_axi_awvalid <= '0';
      end if;
      while s_axi_bvalid /= '1' loop
        wait until rising_edge(aclk);
      end loop;
      resp := s_axi_bresp;
      wait until falling_edge(aclk);
      s_axi_bready <= '0';
    end procedure;

    procedure axi_read(
      constant addr : in  std_logic_vector(5 downto 0);
      variable data : out std_logic_vector(31 downto 0);
      variable resp : out std_logic_vector(1 downto 0)
    ) is
    begin
      wait until falling_edge(aclk);
      s_axi_araddr  <= addr;
      s_axi_arvalid <= '1';
      s_axi_rready  <= '1';
      wait until rising_edge(aclk);
      wait until falling_edge(aclk);
      s_axi_arvalid <= '0';
      while s_axi_rvalid /= '1' loop
        wait until rising_edge(aclk);
      end loop;
      data := s_axi_rdata;
      resp := s_axi_rresp;
      wait until falling_edge(aclk);
      s_axi_rready <= '0';
    end procedure;

    variable rdata : std_logic_vector(31 downto 0);
    variable resp  : std_logic_vector(1 downto 0);
  begin
    aresetn <= '0';
    for i in 1 to 3 loop
      wait until rising_edge(aclk);
    end loop;
    wait until falling_edge(aclk);
    aresetn <= '1';
    wait until rising_edge(aclk);

    -- 1. Constant RO (0x00)
    axi_read("000000", rdata, resp);
    assert resp = "00" and rdata = x"CAFEBABE" report "ID mismatch" severity error;
    axi_write("000000", x"00000000", x"F", 0, resp);
    axi_read("000000", rdata, resp);
    assert rdata = x"CAFEBABE" report "Constant RO mutated" severity error;

    -- 2. Lane-crossing WSTRB + AW-before-W + W-before-AW (0x04)
    axi_read("000100", rdata, resp);
    assert rdata = x"A5001231" report "ctrl_a reset mismatch" severity error;
    axi_write("000100", x"FFFFFFE0", "0001", 1, resp);
    axi_read("000100", rdata, resp);
    assert rdata = x"A50012E0" report "WSTRB lane0 failed" severity error;
    axi_write("000100", x"0000BC00", "0010", 2, resp);
    axi_read("000100", rdata, resp);
    assert rdata = x"A500BCE0" and thresh_ctrl_a = x"BCE" report "WSTRB lane1 failed" severity error;

    -- 3. SW-only scratchpad (0x08)
    axi_read("001000", rdata, resp);
    assert rdata = x"00005A00" report "ctrl_b reset mismatch" severity error;
    axi_write("001000", x"0000A701", x"F", 0, resp);
    axi_read("001000", rdata, resp);
    assert rdata = x"0000A701" and en_ctrl_b = '1' report "ctrl_b rw failed" severity error;

    -- 4. Live HW wire-through RO (0x0C)
    axi_read("001100", rdata, resp);
    assert rdata = x"DEADBEEF" report "stat wire-through failed" severity error;
    live_cnt_stat_ip <= x"11223344";
    axi_read("001100", rdata, resp);
    assert rdata = x"11223344" report "stat update failed" severity error;

    -- 5. WO doorbell (0x10)
    axi_write("010000", x"0000007E", x"F", 0, resp);
    assert cmd_code_cmd = x"7E" report "WO port mismatch" severity error;
    axi_read("010000", rdata, resp);
    assert rdata = x"00000000" report "WO read must be 0" severity error;

    -- 6. RW1C, RW1S, RW0C + HW _we + SW-over-HW priority (0x14)
    axi_read("010100", rdata, resp);
    assert rdata = x"00000F1F" report "flags reset mismatch" severity error;
    axi_write("010100", x"00000E43", x"F", 0, resp);
    axi_read("010100", rdata, resp);
    assert rdata = x"00000E5C" report "flags ops failed" severity error;

    wait until falling_edge(aclk);
    f_w1c_flags_ip <= x"9"; f_w1c_flags_we <= '1';
    wait until rising_edge(aclk);
    wait until falling_edge(aclk);
    f_w1c_flags_we <= '0';
    assert f_w1c_flags = x"9" report "HW _we failed" severity error;

    wait until falling_edge(aclk);
    s_axi_awaddr <= "010100"; s_axi_awvalid <= '1';
    s_axi_wdata  <= x"00000F01"; s_axi_wstrb <= "0001"; s_axi_wvalid <= '1'; s_axi_bready <= '1';
    f_w1c_flags_ip <= x"F"; f_w1c_flags_we <= '1';
    wait until rising_edge(aclk);
    wait until falling_edge(aclk);
    s_axi_awvalid <= '0'; s_axi_wvalid <= '0'; f_w1c_flags_we <= '0';
    while s_axi_bvalid /= '1' loop
      wait until rising_edge(aclk);
    end loop;
    wait until falling_edge(aclk);
    s_axi_bready <= '0';
    assert f_w1c_flags = x"8" report "SW priority over HW _we failed" severity error;

    -- 7. RC and RS (0x18)
    axi_read("011000", rdata, resp);
    assert rdata = x"0000002A" report "rdact read1 mismatch" severity error;
    axi_read("011000", rdata, resp);
    assert rdata = x"000000F0" report "rdact read2 mismatch" severity error;

    -- 8. NONE (0x1C) & default full-width (0x20)
    axi_write("011100", x"FFFFFFFF", x"F", 0, resp);
    axi_read("011100", rdata, resp);
    assert rdata = x"00000000" report "NONE read must be 0" severity error;
    axi_read("100000", rdata, resp);
    assert rdata = x"13579BDF" and data_full_reg = x"13579BDF" report "full_reg mismatch" severity error;

    -- 9. Unmapped -> SLVERR
    axi_read("111100", rdata, resp);
    assert resp = "10" and rdata = x"00000000" report "unmapped read SLVERR failed" severity error;
    axi_write("111100", x"12345678", x"F", 0, resp);
    assert resp = "10" report "unmapped write SLVERR failed" severity error;

    report "GHDL_VARIANT_A_PASS" severity note;
    stop;
  end process;
end architecture sim;
EOF

# 3. Write self-checking VHDL-2008 testbench for Variant B
cat > "$WORK_DIR/vhd_b/tb_ks_csr_b.vhd" << 'EOF'
library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;
use std.env.all;

entity tb_ks_csr_b is
end entity tb_ks_csr_b;

architecture sim of tb_ks_csr_b is
  constant CLK_PERIOD : time := 10 ns;

  signal aclk          : std_logic := '0';
  signal areset        : std_logic := '0';
  signal s_axi_awaddr  : std_logic_vector(5 downto 0) := (others => '0');
  signal s_axi_awprot  : std_logic_vector(2 downto 0) := (others => '0');
  signal s_axi_awvalid : std_logic := '0';
  signal s_axi_awready : std_logic;
  signal s_axi_wdata   : std_logic_vector(31 downto 0) := (others => '0');
  signal s_axi_wstrb   : std_logic_vector(3 downto 0) := (others => '0');
  signal s_axi_wvalid  : std_logic := '0';
  signal s_axi_wready  : std_logic;
  signal s_axi_bresp   : std_logic_vector(1 downto 0);
  signal s_axi_bvalid  : std_logic;
  signal s_axi_bready  : std_logic := '0';
  signal s_axi_araddr  : std_logic_vector(5 downto 0) := (others => '0');
  signal s_axi_arprot  : std_logic_vector(2 downto 0) := (others => '0');
  signal s_axi_arvalid : std_logic := '0';
  signal s_axi_arready : std_logic;
  signal s_axi_rdata   : std_logic_vector(31 downto 0);
  signal s_axi_rresp   : std_logic_vector(1 downto 0);
  signal s_axi_rvalid  : std_logic;
  signal s_axi_rready  : std_logic := '0';

  signal en_ctrl_a     : std_logic;
  signal thresh        : std_logic_vector(11 downto 0);
  signal hi_byte       : std_logic_vector(7 downto 0);
  signal en_ctrl_b     : std_logic;
  signal live_cnt_in   : std_logic_vector(31 downto 0) := (others => '0');
  signal cmd_code      : std_logic_vector(7 downto 0);
  signal f_w1c         : std_logic_vector(3 downto 0);
  signal f_w1c_in      : std_logic_vector(3 downto 0) := x"0";
  signal f_w1c_we      : std_logic := '0';
  signal f_w1s         : std_logic_vector(3 downto 0);
  signal f_w0c         : std_logic_vector(3 downto 0);
  signal f_rc          : std_logic_vector(3 downto 0);
  signal f_rc_in       : std_logic_vector(3 downto 0) := x"0";
  signal f_rc_we       : std_logic := '0';
  signal f_rs          : std_logic_vector(3 downto 0);
  signal data          : std_logic_vector(31 downto 0);
begin
  aclk <= not aclk after CLK_PERIOD / 2;

  dut : entity work.ks_csr
    port map (
      aclk          => aclk,
      areset        => areset,
      s_axi_awaddr  => s_axi_awaddr,
      s_axi_awprot  => s_axi_awprot,
      s_axi_awvalid => s_axi_awvalid,
      s_axi_awready => s_axi_awready,
      s_axi_wdata   => s_axi_wdata,
      s_axi_wstrb   => s_axi_wstrb,
      s_axi_wvalid  => s_axi_wvalid,
      s_axi_wready  => s_axi_wready,
      s_axi_bresp   => s_axi_bresp,
      s_axi_bvalid  => s_axi_bvalid,
      s_axi_bready  => s_axi_bready,
      s_axi_araddr  => s_axi_araddr,
      s_axi_arprot  => s_axi_arprot,
      s_axi_arvalid => s_axi_arvalid,
      s_axi_arready => s_axi_arready,
      s_axi_rdata   => s_axi_rdata,
      s_axi_rresp   => s_axi_rresp,
      s_axi_rvalid  => s_axi_rvalid,
      s_axi_rready  => s_axi_rready,
      en_ctrl_a     => en_ctrl_a,
      thresh        => thresh,
      hi_byte       => hi_byte,
      en_ctrl_b     => en_ctrl_b,
      live_cnt_in   => live_cnt_in,
      cmd_code      => cmd_code,
      f_w1c         => f_w1c,
      f_w1c_in      => f_w1c_in,
      f_w1c_we      => f_w1c_we,
      f_w1s         => f_w1s,
      f_w0c         => f_w0c,
      f_rc          => f_rc,
      f_rc_in       => f_rc_in,
      f_rc_we       => f_rc_we,
      f_rs          => f_rs,
      data          => data
    );

  stim : process
  begin
    -- Async activeHigh reset takes effect without a clock edge
    areset <= '0'; wait for 1 ns;
    areset <= '1'; wait for 1 ns;
    assert thresh = x"123" and hi_byte = x"A5" and en_ctrl_a = '1'
      report "Async activeHigh reset failed" severity error;

    wait until falling_edge(aclk);
    areset <= '0';

    -- WSTRB=off: s_axi_wstrb=0 still writes full 32-bit word
    wait until falling_edge(aclk);
    s_axi_awaddr <= "000100"; s_axi_awvalid <= '1';
    s_axi_wdata  <= x"55007890"; s_axi_wstrb <= x"0"; s_axi_wvalid <= '1'; s_axi_bready <= '1';
    wait until rising_edge(aclk);
    wait until falling_edge(aclk);
    s_axi_awvalid <= '0'; s_axi_wvalid <= '0';
    while s_axi_bvalid /= '1' loop
      wait until rising_edge(aclk);
    end loop;
    assert s_axi_bresp = "00" report "Write bresp not OKAY" severity error;
    wait until falling_edge(aclk);
    s_axi_bready <= '0';
    assert thresh = x"789" and hi_byte = x"55" and en_ctrl_a = '0'
      report "WSTRB=off write failed" severity error;

    -- Unmapped address -> OKAY ("00")
    wait until falling_edge(aclk);
    s_axi_araddr <= "111100"; s_axi_arvalid <= '1'; s_axi_rready <= '1';
    wait until rising_edge(aclk);
    wait until falling_edge(aclk);
    s_axi_arvalid <= '0';
    while s_axi_rvalid /= '1' loop
      wait until rising_edge(aclk);
    end loop;
    assert s_axi_rresp = "00" and s_axi_rdata = x"00000000"
      report "Unmapped OKAY read failed" severity error;

    report "GHDL_VARIANT_B_PASS" severity note;
    stop;
  end process;
end architecture sim;
EOF

# 4. Analyze, elaborate, and simulate both VHDL-2008 variants
echo "[sim_ghdl] Analyzing & simulating VHDL-2008 Variant A..."
(
  cd "$WORK_DIR/vhd_a"
  ghdl -a --std=08 ks_csr.vhd tb_ks_csr_a.vhd
  ghdl -e --std=08 tb_ks_csr_a
  ghdl -r --std=08 tb_ks_csr_a --assert-level=error
)

echo "[sim_ghdl] Analyzing & simulating VHDL-2008 Variant B..."
(
  cd "$WORK_DIR/vhd_b"
  ghdl -a --std=08 ks_csr.vhd tb_ks_csr_b.vhd
  ghdl -e --std=08 tb_ks_csr_b
  ghdl -r --std=08 tb_ks_csr_b --assert-level=error
)

echo "[sim_ghdl] PASS (VHDL-2008 Variant A + Variant B behavioral simulations)"
