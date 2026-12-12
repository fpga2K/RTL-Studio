-- Example VHDL package used by the schematic viewer tests.
library IEEE;
use IEEE.STD_LOGIC_1164.ALL;
use IEEE.NUMERIC_STD.ALL;

package counter_pkg is
  constant WIDTH : positive := 8;
  constant MAX_COUNT : unsigned(WIDTH - 1 downto 0) := (others => '1');
end package counter_pkg;