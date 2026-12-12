-- Example VHDL submodule: round-robin arbiter over four requesters.
library IEEE;
use IEEE.STD_LOGIC_1164.ALL;
use IEEE.NUMERIC_STD.ALL;

entity arbiter is
  port (
    clk       : in  STD_LOGIC;
    rst       : in  STD_LOGIC;
    request   : in  STD_LOGIC_VECTOR(3 downto 0);
    grant     : out STD_LOGIC_VECTOR(3 downto 0);
    granted   : out STD_LOGIC
  );
end entity arbiter;

architecture rtl of arbiter is
  signal pointer : unsigned(1 downto 0) := (others => '0');
  signal candidate : STD_LOGIC_VECTOR(3 downto 0);
begin
  process (pointer, request)
    variable sel : STD_LOGIC_VECTOR(3 downto 0);
  begin
    sel := (others => '0');
    for i in 0 to 3 loop
      if request(((i + to_integer(pointer)) mod 4)) = '1' then
        sel(((i + to_integer(pointer)) mod 4)) := '1';
        exit;
      end if;
    end loop;
    candidate <= sel;
  end process;

  process (clk)
  begin
    if rising_edge(clk) then
      if rst = '1' then
        pointer <= (others => '0');
        grant <= (others => '0');
        granted <= '0';
      elsif candidate /= "0000" then
        grant <= candidate;
        granted <= '1';
        pointer <= pointer + 1;
      else
        grant <= (others => '0');
        granted <= '0';
      end if;
    end if;
  end process;
end architecture rtl;