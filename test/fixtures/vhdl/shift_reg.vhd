-- Example VHDL submodule: parameterised shift register.
library IEEE;
use IEEE.STD_LOGIC_1164.ALL;

entity shift_reg is
  generic (
    DEPTH : positive := 4
  );
  port (
    clk   : in  STD_LOGIC;
    rst   : in  STD_LOGIC;
    en    : in  STD_LOGIC;
    d     : in  STD_LOGIC_VECTOR(7 downto 0);
    q     : out STD_LOGIC_VECTOR(7 downto 0)
  );
end entity shift_reg;

architecture rtl of shift_reg is
  signal stage : STD_LOGIC_VECTOR(7 downto 0) := (others => '0');
begin
  process (clk)
  begin
    if rising_edge(clk) then
      if rst = '1' then
        stage <= (others => '0');
      elsif en = '1' then
        stage <= stage(DEPTH - 1 downto 0) & d(7 downto DEPTH);
      end if;
    end if;
  end process;

  q <= stage;
end architecture rtl;