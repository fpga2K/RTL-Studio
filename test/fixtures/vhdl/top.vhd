-- Example VHDL top level: packages, a shift register, and a round-robin arbiter.
library IEEE;
use IEEE.STD_LOGIC_1164.ALL;
use IEEE.NUMERIC_STD.ALL;
use work.counter_pkg.all;

entity counter_top is
  port (
    clk       : in  STD_LOGIC;
    rst       : in  STD_LOGIC;
    start     : in  STD_LOGIC;
    request   : in  STD_LOGIC_VECTOR(3 downto 0);
    count     : out STD_LOGIC_VECTOR(WIDTH - 1 downto 0);
    busy      : out STD_LOGIC;
    granted   : out STD_LOGIC
  );
end entity counter_top;

architecture rtl of counter_top is
  signal acc       : unsigned(WIDTH - 1 downto 0) := (others => '0');
  signal running   : STD_LOGIC := '0';
  signal shifted   : STD_LOGIC_VECTOR(7 downto 0);
  signal grant_vec : STD_LOGIC_VECTOR(3 downto 0);
begin
  u_shift : entity work.shift_reg
    generic map (DEPTH => 4)
    port map (
      clk => clk,
      rst => rst,
      en  => running,
      d   => std_logic_vector(acc),
      q   => shifted
    );

  u_arbiter : entity work.arbiter
    port map (
      clk     => clk,
      rst     => rst,
      request => request,
      grant   => grant_vec,
      granted => granted
    );

  process (clk)
  begin
    if rising_edge(clk) then
      if rst = '1' then
        acc <= (others => '0');
        running <= '0';
      elsif start = '1' then
        running <= '1';
        acc <= acc + 1;
      end if;
    end if;
  end process;

  count <= std_logic_vector(acc);
  busy <= running;
end architecture rtl;