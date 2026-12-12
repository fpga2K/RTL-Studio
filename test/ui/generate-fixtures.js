#!/usr/bin/env node
'use strict';
/**
 * Generate schematic-graph fixtures for the Playwright UI tests.
 *
 * The fixtures are elaborated with the real toolchain (Yosys + slang / GHDL) so
 * the UI tests exercise genuine viewer output rather than guessed JSON. Regenerate
 * with:  node test/ui/generate-fixtures.js
 *
 * Handcrafted edge-case graphs (fallback layout, constants only, empty design)
 * are written verbatim so the UI suite stays runnable without the CAD tools.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const { elaborateModule, extractModuleName } = require(path.join(REPO, 'src', 'yosysRunner.js'));
const { elaborateTestbenchWithSlang } = require(path.join(REPO, 'src', 'slangTbRunner.js'));
const OUT_DIR = path.join(__dirname, 'fixtures');

// Every location comes from the single settings file named by RTL_STUDIO_CONFIG
// (see ../testEnv.js); nothing is hardcoded or guessed.
const testEnv = require(path.join(REPO, 'test', 'testEnv.js'));
const YOSYS = () => testEnv.tool('yosysPath');
const COMPANION_TB = () => {
  try { return testEnv.testFile('testbenchFile'); } catch (_) { return ''; }
};

const files = {
  'pkg.sv': `package arith_pkg;
  localparam int WIDTH = 8;
endpackage
`,
  'and_gate.sv': `module and_gate (
  input  wire a,
  input  wire b,
  output wire y
);
  assign y = a & b;
endmodule
`,
  'dff_cell.sv': `module dff_cell (
  input  wire clk,
  input  wire d,
  output reg  q
);
  always @(posedge clk) q <= d;
endmodule
`,
  'mux4.sv': `module mux4 (
  input  wire [1:0] sel,
  input  wire [3:0] data,
  output wire       y
);
  assign y = data[sel];
endmodule
`,
  'cmp_logic.sv': `module cmp_logic (
  input  wire [7:0] x,
  input  wire [7:0] y,
  output wire       gt,
  output wire [7:0] sum
);
  assign gt  = x > y;
  assign sum = x + y;
endmodule
`,
  'top.sv': `module rtl_top (
  input  wire       clk,
  input  wire       rst,
  input  wire [7:0] data_in,
  input  wire       enable,
  output wire [7:0] data_out,
  output wire       flag
);
  wire [7:0] and_result;
  wire [7:0] sum;
  wire       gt;
  wire [7:0] muxed;

  and_gate u_and (.a(data_in[0]), .b(enable), .y(and_result[0]));
  dff_cell  u_dff (.clk(clk), .d(sum[0]), .q(flag));
  mux4      u_mux (.sel(data_in[1:0]), .data(data_out), .y(muxed[0]));
  cmp_logic u_cmp (.x(data_in), .y(and_result), .gt(gt), .sum(sum));

  assign data_out = enable ? sum : 8'h00;
  assign flag = gt | enable;
endmodule
`
};

const vhdlFiles = {
  'mux_pkg.vhd': `library ieee;
use ieee.std_logic_1164.all;

package mux_pkg is
  constant WIDTH : integer := 8;
end package mux_pkg;
`,
  'mux_reg.ent.vhd': `library ieee;
use ieee.std_logic_1164.all;

entity my_mux_reg is
  generic (
    G_WIDTH : integer := 8
  );
  port (
    clk   : in  std_logic;
    rst   : in  std_logic;
    sel   : in  std_logic;
    d_in  : in  std_logic_vector(G_WIDTH - 1 downto 0);
    q_out : out std_logic_vector(G_WIDTH - 1 downto 0)
  );
end entity my_mux_reg;
`,
  'mux_reg.bhv.vhd': `library ieee;
use ieee.std_logic_1164.all;

architecture bhv of my_mux_reg is
begin
  process (clk)
  begin
    if rising_edge(clk) then
      if rst = '1' then
        q_out <= (others => '0');
      else
        q_out <= d_in when sel = '1' else (others => '0');
      end if;
    end if;
  end process;
end architecture bhv;
`
};

const vhdlSynopsysFiles = {
  'legacy_pkg.vhd': `library ieee;
use ieee.std_logic_1164.all;
use ieee.std_logic_arith.all;
use ieee.std_logic_unsigned.all;

package legacy_pkg is
  constant WIDTH : integer := 8;
  function saturate(x : std_logic_vector) return std_logic_vector;
end package legacy_pkg;

package body legacy_pkg is
  function saturate(x : std_logic_vector) return std_logic_vector is
    variable r : std_logic_vector(WIDTH - 1 downto 0);
  begin
    r := x + 1;
    return r;
  end function;
end package body legacy_pkg;
`,
  'legacy_counter_ent.vhd': `library ieee;
use ieee.std_logic_1164.all;
use ieee.std_logic_arith.all;
use ieee.std_logic_unsigned.all;

entity legacy_counter is
  port (
    clk   : in  std_logic;
    rst   : in  std_logic;
    en    : in  std_logic;
    count : out std_logic_vector(7 downto 0)
  );
end entity legacy_counter;
`,
  'legacy_counter_arch.vhd': `library ieee;
use ieee.std_logic_1164.all;
use ieee.std_logic_arith.all;
use ieee.std_logic_unsigned.all;

architecture rtl of legacy_counter is
  signal cnt : std_logic_vector(7 downto 0) := (others => '0');
begin
  process (clk)
  begin
    if rising_edge(clk) then
      if rst = '1' then
        cnt <= (others => '0');
      elsif en = '1' then
        cnt <= cnt + 1;
      end if;
    end if;
  end process;
  count <= cnt;
end architecture rtl;
`,
  'legacy_top_ent.vhd': `library ieee;
use ieee.std_logic_1164.all;
use ieee.std_logic_arith.all;
use ieee.std_logic_unsigned.all;

entity legacy_top is
  port (
    clk    : in  std_logic;
    rst    : in  std_logic;
    start  : in  std_logic;
    result : out std_logic_vector(7 downto 0)
  );
end entity legacy_top;
`,
  'legacy_top_arch.vhd': `library ieee;
use ieee.std_logic_1164.all;
use ieee.std_logic_arith.all;
use ieee.std_logic_unsigned.all;
use work.legacy_pkg.all;

architecture structural of legacy_top is
  component legacy_counter is
    port (
      clk   : in  std_logic;
      rst   : in  std_logic;
      en    : in  std_logic;
      count : out std_logic_vector(7 downto 0)
    );
  end component;

  signal cnt_q : std_logic_vector(7 downto 0);
begin
  u_cnt : component legacy_counter
    port map (
      clk   => clk,
      rst   => rst,
      en    => start,
      count => cnt_q
    );

  result <= saturate(cnt_q);
end architecture structural;
`
};

const vhdlMixedFiles = {
  'dsp_pkg.vhd': `library ieee;
use ieee.std_logic_1164.all;

package dsp_pkg is
  constant DATA_W : integer := 8;
  type state_t is (IDLE, RUN, DONE);
end package dsp_pkg;
`,
  'acc_ent.vhd': `library ieee;
use ieee.std_logic_1164.all;

entity accumulator is
  port (
    clk : in  std_logic;
    rst : in  std_logic;
    en  : in  std_logic;
    d   : in  std_logic_vector(7 downto 0);
    q   : out std_logic_vector(7 downto 0)
  );
end entity accumulator;
`,
  'acc_arch.vhd': `library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;

architecture rtl of accumulator is
  signal acc : std_logic_vector(7 downto 0) := (others => '0');
begin
  process (clk)
  begin
    if rising_edge(clk) then
      if rst = '1' then
        acc <= (others => '0');
      elsif en = '1' then
        acc <= std_logic_vector(unsigned(acc) + unsigned(d));
      end if;
    end if;
  end process;
  q <= acc;
end architecture rtl;
`,
  'dsp_top_ent.vhd': `library ieee;
use ieee.std_logic_1164.all;
use work.dsp_pkg.all;

entity dsp_top is
  port (
    clk    : in  std_logic;
    rst    : in  std_logic;
    start  : in  std_logic;
    sample : in  std_logic_vector(7 downto 0);
    valid  : out std_logic;
    result : out std_logic_vector(7 downto 0)
  );
end entity dsp_top;
`,
  'dsp_top_arch.vhd': `library ieee;
use ieee.std_logic_1164.all;

architecture structural of dsp_top is
  component accumulator is
    port (
      clk : in  std_logic;
      rst : in  std_logic;
      en  : in  std_logic;
      d   : in  std_logic_vector(7 downto 0);
      q   : out std_logic_vector(7 downto 0)
    );
  end component;

  signal acc_q : std_logic_vector(7 downto 0);
  signal run   : std_logic;
begin
  u_acc : component accumulator
    port map (
      clk => clk,
      rst => rst,
      en  => start,
      d   => sample,
      q   => acc_q
    );

  process (clk)
  begin
    if rising_edge(clk) then
      if rst = '1' then
        run <= '0';
        valid <= '0';
      else
        run <= start;
        valid <= start and run;
      end if;
    end if;
  end process;

  result <= acc_q;
end architecture structural;
`
};

const vhdlTbFiles = {
  'tb_mux_reg.ent.vhd': `library ieee;
use ieee.std_logic_1164.all;

entity parser_cme_tb is
end entity parser_cme_tb;
`,
  'tb_mux_reg.bhv.vhd': `library ieee;
use ieee.std_logic_1164.all;

architecture bhv of parser_cme_tb is
  component my_mux_reg is
    generic (
      G_WIDTH : integer := 8
    );
    port (
      clk   : in  std_logic;
      rst   : in  std_logic;
      sel   : in  std_logic;
      d_in  : in  std_logic_vector(7 downto 0);
      q_out : out std_logic_vector(7 downto 0)
    );
  end component;

  signal clk   : std_logic := '0';
  signal rst   : std_logic := '1';
  signal sel   : std_logic := '0';
  signal d_in  : std_logic_vector(7 downto 0) := (others => '0');
  signal q_out : std_logic_vector(7 downto 0);
begin
  u_dut : my_mux_reg
    port map (
      clk   => clk,
      rst   => rst,
      sel   => sel,
      d_in  => d_in,
      q_out => q_out
    );

  p_clk : process
  begin
    clk <= '0'; wait for 5 ns;
    clk <= '1'; wait for 5 ns;
  end process p_clk;

  p_stim : process
  begin
    rst <= '1'; wait for 20 ns;
    rst <= '0'; sel <= '1'; d_in <= x"A5"; wait;
  end process p_stim;
end architecture bhv;
`
};

const svTbFiles = {
  'ctrl_if.sv': `interface ctrl_if;
  logic        clk;
  logic        rst;
  logic [7:0]  data;
  logic        valid;

  modport driver (
    output clk,
    output rst,
    output data,
    output valid
  );

  modport monitor (
    input clk,
    input rst,
    input data,
    input valid
  );
endinterface
`,
  'tb_top.sv': `module tb_top;
  timeunit 1ns;
  timeprecision 1ps;

  logic clk = 0;
  logic rst;
  logic [7:0] data_in;
  logic [7:0] data_out;
  logic       enable;
  logic       flag;

  ctrl_if bus_if();

  rtl_top dut (
    .clk(clk),
    .rst(rst),
    .data_in(data_in),
    .data_out(data_out),
    .enable(enable),
    .flag(flag)
  );

  always #5 clk = ~clk;

  initial begin
    rst = 1'b1;
    enable = 1'b0;
    data_in = 8'h00;
    repeat (2) @(posedge clk);
    rst = 1'b0;
    enable = 1'b1;
    data_in = 8'hA5;
    @(posedge clk);
    #20;
    $finish;
  end
endmodule
`
};

function writeProject(dir, fileMap) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(fileMap)) {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
}

const VERBOSE = process.env.FIXTURES_VERBOSE === '1';

async function elaborate(root, targetName, topModule, extra = {}) {
  const targetFile = path.join(root, targetName);
  const logger = VERBOSE
    ? {
      cmd: (c, a) => console.log('CMD', c, JSON.stringify(a).slice(0, 200)),
      info: (m) => console.log('INFO', m),
      warn: () => {},
      error: (m) => console.log('ERR', String(m).slice(0, 300)),
      raw: () => {}
    }
    : undefined;
  return elaborateModule({ yosysPath: YOSYS(), targetFile, topModule, toolchain: testEnv.toolchain, ...extra, logger });
}

function relativize(value, tempRoot) {
  if (typeof value !== 'string') return value;
  if (tempRoot && value.includes(tempRoot)) {
    return value.split(tempRoot + path.sep).join('');
  }
  return path.isAbsolute(value) ? path.basename(value) : value;
}

function stripAbsolutePaths(graph, tempRoot) {
  const clean = JSON.parse(JSON.stringify(graph));
  const walk = (obj) => {
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i += 1) {
        if (typeof obj[i] === 'string') obj[i] = relativize(obj[i], tempRoot);
        else walk(obj[i]);
      }
      return;
    }
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string') obj[k] = relativize(v, tempRoot);
      else walk(v);
    }
  };
  walk(clean);
  return clean;
}

/** Checked-in example design directories, relative to the repository root. */
const EXAMPLE_DIRS = {
  vhdl: path.join(REPO, 'test', 'fixtures', 'vhdl'),
  verilog: path.join(REPO, 'test', 'fixtures', 'verilog')
};

/** Write a whole project directory tree (already on disk) into the temp root. */
function copyTree(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) copyTree(src, dest);
    else fs.copyFileSync(src, dest);
  }
}

async function elaborateFromDir(srcDir, topFile, topModule) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-studio-example-'));
  try {
    copyTree(srcDir, root);
    const graph = await elaborate(root, topFile, topModule);
    // Strip against this temp root while it still exists, so no absolute path leaks.
    return stripAbsolutePaths(graph, root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function main() {
  return (async () => {
  let yosys = '';
  try {
    yosys = YOSYS();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  if (!fs.existsSync(yosys)) {
    console.error(`yosysPath points at a missing binary: ${yosys}`);
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-studio-fixtures-'));

  const out = {};
  try {
    // --- SystemVerilog / Verilog -------------------------------------------
    const svRoot = path.join(tmpRoot, 'sv');
    writeProject(svRoot, files);
    out.rtlSv = stripAbsolutePaths(await elaborate(svRoot, 'top.sv', 'rtl_top'), svRoot);

    const svTbRoot = path.join(tmpRoot, 'svtb');
    writeProject(svTbRoot, { ...files, ...svTbFiles });
    // Behavioral testbenches go through the slang AST path. Prefer the companion
    // test workspace (real slang-AST output with Graphviz layout) when present.
    let svTbGraph = null;
    if (COMPANION_TB() && fs.existsSync(COMPANION_TB())) {
      svTbGraph = await elaborateModule({
        yosysPath: YOSYS(),
        toolchain: testEnv.toolchain,
        targetFile: COMPANION_TB(),
        topModule: 'tb_mdp3_mbp_top'
      });
    }
    if (!svTbGraph) {
      const svTbFileList = Object.keys(svTbFiles).map(n => path.join(svTbRoot, n));
      svTbGraph = await elaborateTestbenchWithSlang({
        slangPath: testEnv.tool('slangPath'),
        yosysPath: YOSYS,
        targetFile: path.join(svTbRoot, 'tb_top.sv'),
        topModule: 'tb_top',
        files: svTbFileList,
        projectRoot: svTbRoot
      });
    }
    out.tbSv = stripAbsolutePaths(svTbGraph, path.dirname(COMPANION_TB()));

    // --- VHDL ---------------------------------------------------------------
    const vhdlRoot = path.join(tmpRoot, 'vhdl');
    writeProject(vhdlRoot, { ...vhdlFiles });
    out.rtlVhdl = stripAbsolutePaths(await elaborate(vhdlRoot, 'mux_reg.bhv.vhd', undefined), vhdlRoot);

    const vhdlSynopsysRoot = path.join(tmpRoot, 'vhdl_synopsys');
    writeProject(vhdlSynopsysRoot, vhdlSynopsysFiles);
    out.rtlVhdlSynopsys = stripAbsolutePaths(
      await elaborate(vhdlSynopsysRoot, 'legacy_top_arch.vhd', 'legacy_top'),
      vhdlSynopsysRoot
    );

    const vhdlMixedRoot = path.join(tmpRoot, 'vhdl_mixed');
    writeProject(vhdlMixedRoot, vhdlMixedFiles);
    out.rtlVhdlMixed = stripAbsolutePaths(
      await elaborate(vhdlMixedRoot, 'dsp_top_arch.vhd', 'dsp_top'),
      vhdlMixedRoot
    );

    const vhdlTbRoot = path.join(tmpRoot, 'vhdl_tb');
    writeProject(vhdlTbRoot, { ...vhdlFiles, ...vhdlTbFiles });
    out.tbVhdl = stripAbsolutePaths(await elaborate(vhdlTbRoot, 'tb_mux_reg.bhv.vhd', undefined), vhdlTbRoot);

    // --- Checked-in example designs (VHDL and Verilog-2001) -----------------
    out.exampleVhdl = await elaborateFromDir(EXAMPLE_DIRS.vhdl, 'top.vhd', 'counter_top');
    out.exampleVerilog = await elaborateFromDir(EXAMPLE_DIRS.verilog, 'top.v', 'counter_top');

    // --- Self-test over the declared project files --------------------------
    // Each entry declares a file in the settings file under settings.test.designFiles,
    // so the suite exercises the designer's own project rather than synthetic samples.
    const declaredFiles = testEnv.requireDesignFiles(1);
    const declaredRoot = testEnv.requireProject();
    for (const file of declaredFiles) {
      const rel = path.relative(declaredRoot, file) || path.basename(file);
      const key = `project_${rel.replace(/[^A-Za-z0-9]+/g, '_')}`;
      const module = extractModuleName(file);
      out[key] = stripAbsolutePaths(await elaborateModule({
        yosysPath: YOSYS(),
        targetFile: file,
        topModule: module,
        toolchain: testEnv.toolchain
      }), declaredRoot);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // --- Handcrafted edge cases (no toolchain required) -----------------------
  const src = { file: 'rtl/edge_case.sv', startLine: 1, startCol: 1, endLine: 1, endCol: 1 };

  out.noLayout = {
    moduleName: 'flat_rtl',
    moduleSrc: src,
    projectRoot: '/virtual',
    projectFiles: ['rtl/flat_rtl.sv'],
    topPorts: [
      { id: 'port:clk', name: 'clk', direction: 'input', width: 1, bits: [0], src: [src] },
      { id: 'port:a', name: 'a', direction: 'input', width: 1, bits: [1], src: [src] },
      { id: 'port:b', name: 'b', direction: 'input', width: 1, bits: [2], src: [src] },
      { id: 'port:y', name: 'y', direction: 'output', width: 1, bits: [3], src: [src] }
    ],
    blocks: [
      {
        id: 'cell:u_or', name: 'u_or', displayName: 'u_or', type: 'or', isSubmodule: false,
        symbolKind: 'or', src: [src], defSrc: null,
        inputs: [
          { name: 'A', direction: 'input', width: 1, bits: [1] },
          { name: 'B', direction: 'input', width: 1, bits: [2] }
        ],
        outputs: [{ name: 'Y', direction: 'output', width: 1, bits: [3] }]
      },
      {
        id: 'cell:u_not', name: 'u_not', displayName: 'u_not', type: 'not', isSubmodule: false,
        symbolKind: 'not', src: [src], defSrc: null,
        inputs: [{ name: 'A', direction: 'input', width: 1, bits: [1] }],
        outputs: [{ name: 'Y', direction: 'output', width: 1, bits: [3] }]
      }
    ],
    nets: [
      {
        id: 'net:0', name: 'a', aliases: ['a'], width: 1, isClkRst: false, src: [src],
        driver: { nodeId: 'port:a', portName: 'a', isTopPort: true },
        sinks: [{ nodeId: 'cell:u_or', portName: 'A', isTopPort: false, bitCount: 1 }]
      },
      {
        id: 'net:1', name: 'b', aliases: ['b'], width: 1, isClkRst: false, src: [src],
        driver: { nodeId: 'port:b', portName: 'b', isTopPort: true },
        sinks: [{ nodeId: 'cell:u_or', portName: 'B', isTopPort: false, bitCount: 1 }]
      },
      {
        id: 'net:2', name: 'y', aliases: ['y'], width: 1, isClkRst: false, src: [src],
        driver: { nodeId: 'cell:u_or', portName: 'Y', isTopPort: false },
        sinks: [{ nodeId: 'port:y', portName: 'y', isTopPort: true, bitCount: 1 }]
      }
    ]
  };

  out.constantsOnly = {
    moduleName: 'const_rtl',
    moduleSrc: src,
    projectRoot: '/virtual',
    projectFiles: ['rtl/const_rtl.sv'],
    topPorts: [
      { id: 'port:one', name: 'one', direction: 'output', width: 1, bits: ['1'], src: [src] },
      { id: 'port:zero', name: 'zero', direction: 'output', width: 1, bits: ['0'], src: [src] },
      { id: 'port:wide', name: 'wide', direction: 'output', width: 8, bits: ['0', '0', '0', '0', '0', '0', '0', '0'], src: [src] }
    ],
    blocks: [
      {
        id: 'const:0', name: "VCC", displayName: 'VCC', type: 'VCC', isSubmodule: false,
        symbolKind: 'vcc', constValue: "1'b1", src: [src], defSrc: null, inputs: [],
        outputs: [{ name: 'Y', direction: 'output', width: 1, bits: ['1'] }]
      },
      {
        id: 'const:1', name: 'GND', displayName: 'GND', type: 'GND', isSubmodule: false,
        symbolKind: 'gnd', constValue: "1'b0", src: [src], defSrc: null, inputs: [],
        outputs: [{ name: 'Y', direction: 'output', width: 1, bits: ['0'] }]
      },
      {
        id: 'const:2', name: "8'hA5", displayName: "8'hA5", type: 'CONST', isSubmodule: false,
        symbolKind: 'const', constValue: "8'hA5", src: [src], defSrc: null, inputs: [],
        outputs: [{ name: 'Y', direction: 'output', width: 8, bits: ['1', '0', '1', '0', '0', '1', '0', '1'] }]
      }
    ],
    nets: [
      {
        id: 'net:0', name: "1'b1", aliases: ['VCC'], width: 1, isClkRst: false, isConst: true,
        src: [src], driver: { nodeId: 'const:0', portName: 'Y', isTopPort: false },
        sinks: [{ nodeId: 'port:one', portName: 'one', isTopPort: true, bitCount: 1 }]
      },
      {
        id: 'net:1', name: "1'b0", aliases: ['GND'], width: 1, isClkRst: false, isConst: true,
        src: [src], driver: { nodeId: 'const:1', portName: 'Y', isTopPort: false },
        sinks: [{ nodeId: 'port:zero', portName: 'zero', isTopPort: true, bitCount: 1 }]
      },
      {
        id: 'net:2', name: "8'hA5", aliases: ['wide'], width: 8, isClkRst: false, isConst: true,
        src: [src], driver: { nodeId: 'const:2', portName: 'Y', isTopPort: false },
        sinks: [{ nodeId: 'port:wide', portName: 'wide', isTopPort: true, bitCount: 8 }]
      }
    ]
  };

  out.empty = {
    moduleName: 'empty_rtl',
    moduleSrc: src,
    projectRoot: '/virtual',
    projectFiles: ['rtl/empty_rtl.sv'],
    topPorts: [],
    blocks: [],
    nets: []
  };

  out.specialChars = {
    moduleName: 'weird\\names',
    moduleSrc: src,
    projectRoot: '/virtual',
    projectFiles: ['rtl/weird.sv'],
    topPorts: [
      { id: 'port:in "x"', name: 'in "x"', direction: 'input', width: 1, bits: [0], src: [src] },
      { id: 'port:out[0]', name: 'out[0]', direction: 'output', width: 1, bits: [1], src: [src] }
    ],
    blocks: [
      {
        id: 'cell:u_buf', name: 'u_buf', displayName: 'u_buf', type: 'buf', isSubmodule: false,
        symbolKind: 'buf', src: [src], defSrc: null,
        inputs: [{ name: 'A', direction: 'input', width: 1, bits: [0] }],
        outputs: [{ name: 'Y', direction: 'output', width: 1, bits: [1] }]
      }
    ],
    nets: [
      {
        id: 'net:0', name: 'in "x"', aliases: ['in x'], width: 1, isClkRst: false, src: [src],
        driver: { nodeId: 'port:in "x"', portName: 'in "x"', isTopPort: true },
        sinks: [{ nodeId: 'cell:u_buf', portName: 'A', isTopPort: false, bitCount: 1 }]
      }
    ]
  };

  // Every IEEE symbol renderer in one graph (deterministic, toolchain-free).
  const gate = (id, name, type, symbolKind, inputs, outputs, extra = {}) => ({
    id, name, displayName: name, type, isSubmodule: false, symbolKind,
    src: [src], defSrc: null, inputs, outputs, ...extra
  });
  const inPin = (n) => ({ name: n, direction: 'input', width: 1, bits: [0] });
  const outPin = (n) => ({ name: n, direction: 'output', width: 1, bits: [1] });

  out.allGates = {
    moduleName: 'gate_zoo',
    moduleSrc: src,
    projectRoot: '/virtual',
    projectFiles: ['rtl/gate_zoo.sv'],
    topPorts: [
      { id: 'port:clk', name: 'clk', direction: 'input', width: 1, bits: [0], src: [src] },
      { id: 'port:a', name: 'a', direction: 'input', width: 1, bits: [1], src: [src] },
      { id: 'port:b', name: 'b', direction: 'input', width: 1, bits: [2], src: [src] },
      { id: 'port:bus', name: 'bus', direction: 'input', width: 8, bits: [3, 4, 5, 6, 7, 8, 9, 10], src: [src] },
      { id: 'port:y', name: 'y', direction: 'output', width: 1, bits: [11], src: [src] }
    ],
    blocks: [
      gate('cell:u_and', 'u_and', 'and', 'and', [inPin('A'), inPin('B')], [outPin('Y')]),
      gate('cell:u_or', 'u_or', 'or', 'or', [inPin('A'), inPin('B')], [outPin('Y')]),
      gate('cell:u_xor', 'u_xor', 'xor', 'xor', [inPin('A'), inPin('B')], [outPin('Y')]),
      gate('cell:u_xnor', 'u_xnor', 'xnor', 'xnor', [inPin('A'), inPin('B')], [outPin('Y')]),
      gate('cell:u_not', 'u_not', 'not', 'not', [inPin('A')], [outPin('Y')]),
      gate('cell:u_buf', 'u_buf', 'buf', 'buf', [inPin('A')], [outPin('Y')]),
      gate('cell:u_mux', 'u_mux', 'mux', 'mux', [inPin('A'), inPin('B'), inPin('S')], [outPin('Y')]),
      gate('cell:u_dff', 'u_dff', '$dff', 'dff', [inPin('D'), inPin('CLK')], [outPin('Q')]),
      gate('cell:u_cmp', 'u_cmp', '$eq', 'cmp', [inPin('A'), inPin('B')], [outPin('Y')]),
      gate('cell:u_add', 'u_add', '$add', 'arith', [inPin('A'), inPin('B')], [outPin('Y')]),
      gate('cell:u_vcc', 'VCC', 'VCC', 'vcc', [], [outPin('Y')], { constValue: "1'b1" }),
      gate('cell:u_gnd', 'GND', 'GND', 'gnd', [], [outPin('Y')], { constValue: "1'b0" }),
      gate('cell:u_const', "8'hA5", 'CONST', 'const', [], [outPin('Y')], { constValue: "8'hA5" }),
      {
        id: 'cell:u_sub', name: 'u_sub', displayName: 'u_sub', type: 'child_mod', isSubmodule: true,
        symbolKind: 'submodule', src: [src], defSrc: { file: 'rtl/child_mod.sv', startLine: 3, startCol: 1, endLine: 9, endCol: 10 },
        inputs: [{ name: 'in_a', direction: 'input', width: 8, bits: [3, 4, 5, 6, 7, 8, 9, 10] }],
        outputs: [{ name: 'out_y', direction: 'output', width: 8, bits: [11, 12, 13, 14, 15, 16, 17, 18] }]
      }
    ],
    nets: [
      {
        id: 'net:0', name: 'clk', aliases: ['clk'], width: 1, isClkRst: true, src: [src],
        driver: { nodeId: 'port:clk', portName: 'clk', isTopPort: true },
        sinks: [{ nodeId: 'cell:u_dff', portName: 'CLK', isTopPort: false, bitCount: 1 }]
      },
      {
        id: 'net:1', name: 'a', aliases: ['a'], width: 1, isClkRst: false, src: [src],
        driver: { nodeId: 'port:a', portName: 'a', isTopPort: true },
        sinks: [{ nodeId: 'cell:u_and', portName: 'A', isTopPort: false, bitCount: 1 }]
      },
      {
        id: 'net:2', name: 'bus', aliases: ['bus'], width: 8, isClkRst: false, src: [src],
        driver: { nodeId: 'port:bus', portName: 'bus', isTopPort: true },
        sinks: [{ nodeId: 'cell:u_sub', portName: 'in_a', isTopPort: false, bitCount: 8 }]
      },
      {
        id: 'net:3', name: 'y', aliases: ['y'], width: 1, isClkRst: false, src: [src],
        driver: { nodeId: 'cell:u_and', portName: 'Y', isTopPort: false },
        sinks: [{ nodeId: 'port:y', portName: 'y', isTopPort: true, bitCount: 1 }]
      }
    ]
  };

  const target = path.join(OUT_DIR, 'graphs.json');
  fs.writeFileSync(target, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`Wrote fixtures to ${target}`);
  for (const [name, g] of Object.entries(out)) {
    console.log(`  ${name}: module=${g.moduleName} ports=${g.topPorts.length} blocks=${g.blocks.length} nets=${g.nets.length} tb=${Boolean(g.isTestbench)}`);
  }
  })();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});