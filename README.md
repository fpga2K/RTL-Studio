# RTL Studio — HDL IDE & Interactive Schematic Viewer

**RTL Studio** brings hardware engineering intelligence and interactive RTL/testbench schematic visualization directly into Visual Studio Code for **SystemVerilog (IEEE 1800-2023)**, **Verilog (IEEE 1364-2005)**, and **VHDL (IEEE 1076-2019)**.

> **Documentation:** See the full **[RTL Studio User Guide](USER_GUIDE.md)** for step-by-step installation, project & library setup, linting, schematic cross-probing, testbench execution, and waveform viewing.

---

## Key Features

### Interactive RTL & Testbench Schematic Viewer
- **RTL Schematics:** Powered by Graphviz `dot`. Dataflow orientation -- placing inputs on the left, outputs on the right, and signals cleanly across stages.
- **IEEE Electrical Gate Symbols:** Renders native electrical symbols for `AND`, `OR`, `XOR`/`XNOR`, `NOT`, `BUF`, `MUX`, `DFF`, and ALU/comparator operators alongside structured submodule cards.
- **Testbench View Support:** Automatically falls back to non-synthesis mode for behavioral testbenches (supporting `$fscanf`, delays, `initial` blocks, tasks, and SystemVerilog interfaces), visualizing clock generators, stimulus drivers, monitors, interface buses, and DUT connections.
- **Bidirectional Source Cross-Probing:**
  - Click any block, gate, port, or net in the schematic to focus and highlight its exact source code.
  - Right-click any symbol or line in the editor (**View in RTL Block Diagram**) to jump to and pulse-highlight the corresponding block or net.
- **Hierarchy Drill-Down & Mouse Navigation:** Double-click any submodule or DUT to dive into its schematic; use **Mouse Back / Forward** buttons (or `Alt+←` / `Alt+→`, `Cmd+[` / `Cmd+]`, or toolbar arrows) to traverse hierarchy instantaneously.
- **Clock/Reset Filter & SVG Export:** One-click **Hide clk/rst** toggle and clean vector **Export SVG**.

### Full-Featured HDL Editing & Code Navigation
- **Full Syntax Highlighting (Latest IEEE Standards):**
  - SystemVerilog (up to IEEE 1800-2023): `always_ff/comb/latch`, `interface`/`modport`, `class`/`extends`/`implements`, `typedef`/`struct`/`enum`/`union`, SVA assertions, `covergroup`, UVM macros, and preprocessor directives.
  - Verilog (IEEE 1364-1995/2001/2005).
  - VHDL (up to IEEE 1076-2019): case-insensitive highlighting including VHDL-2008 block comments and VHDL-2019 Mode Views (`view`, `private`, `interface`).
- **Project-Wide Navigation:** Go to Definition (`F12` / `Cmd+Click`), Go to Declaration, Go to Implementation (`Cmd+F12` for VHDL `entity` ↔ `architecture` and SV instances), Find All References (`Shift+F12`), Document Outline (`Cmd+Shift+O`), and Workspace Symbol Search (`Cmd+T`).
- **Intelligent Code Assist:** Hover documentation, Semantic Occurrence Highlighting, Rename Refactoring (`F2`), Context-Aware Autocomplete with **auto-instantiation port-map snippets**, HDL templates, Signature Help, Code Lenses (`Open Schematic` + `N references`), structural folding, and smart indentation formatting.
- **RTL Studio Project & Settings Sidebar:** Dedicated Activity Bar panel (also reachable from the **editor right title bar** and draggable to the right sidebar) uniting **Projects**, **RTL Source Folders & Libraries** (add/remove folders, define libraries, import/export `filelist.f`), **Hierarchy**, **Watchers**, **Tasks**, **Testbenches & Output**, and **Extension Settings & Configuration** (**Verify Setup**, **Open Global Settings Menu**, **Export/Load Settings**, and **Documentation**).
- **Real-Time Project Linting & Status Bar Progress:** Runs `slang` (SystemVerilog/Verilog) and `ghdl` (VHDL) asynchronously in the background, reporting live indexing, compilation, and elaboration progress in the bottom status bar.

---

## Requirements

RTL Studio relies on open-source HDL tools from the **YosysHQ OSS CAD Suite** for synthesis elaboration, testbench AST analysis, schematic layout, and real-time compiler diagnostics:

| Dependency | Version Tested | Purpose |
| :--- | :--- | :--- |
| **Visual Studio Code** | `>= 1.80.0` | Extension host |
| **[VaporView](https://marketplace.visualstudio.com/items?itemName=lramseyer.vaporview)** (`lramseyer.vaporview`) | Latest | Required VS Code extension for viewing `.fst`, `.vcd`, and `.ghw` simulation waveforms from **Testbenches - Output** |
| **OSS CAD Suite** | `2026-12-08` (`darwin-arm64`) | Bundled HDL synthesis, AST, layout, and linting toolchain below |
| — `yosys` (with `read_slang` & `-m ghdl`) | `0.71+218` | Synthesizable SystemVerilog/Verilog (`read_slang`) and VHDL (`-m ghdl`) RTL elaboration |
| — `slang` | `12.1.0` | Non-synthesizable SV/Verilog testbench AST schematics & project-wide linting |
| — `dot` (Graphviz) | Bundled in OSS CAD Suite | Landscape (`rankdir=LR`) schematic graph layout |
| — `ghdl` (VHDL prerequisite) | `7.0.0-dev` | Required for VHDL (`--std=08`) linting, testbench checks, and `yosys -m ghdl` VHDL schematics |

### Automated Dependency Installation (OSS CAD Suite & VaporView)
On first launch, RTL Studio checks whether `yosys` is already installed (configured path, `~/oss-cad-suite/bin/yosys`, `PATH`, or standard locations). If not found, it prompts you to either:
- **Install Dependencies** — asks you to pick an installation folder (defaulting to your home directory, e.g., `/home/<username>` on Linux or `/Users/<username>` on macOS), runs the bundled installer (`scripts/install-deps.sh` or `scripts/install-deps.ps1`) to download the latest [YosysHQ/oss-cad-suite-build](https://github.com/YosysHQ/oss-cad-suite-build/releases) into `<selected-dir>/oss-cad-suite`, and sets `rtlSchematic.yosysPath` automatically.
- **Locate Existing...** — lets you select an existing `oss-cad-suite` folder or `yosys` binary on disk.

You can also run the installer scripts directly from a terminal:
```bash
# macOS / Linux (installs to ~/oss-cad-suite by default)
bash scripts/install-deps.sh --with-vaporview
```
```powershell
# Windows (PowerShell, installs to %USERPROFILE%\oss-cad-suite by default)
powershell -ExecutionPolicy Bypass -File scripts\install-deps.ps1 -WithVaporView
```

### Installing VaporView (Waveform Viewer)
Install via VS Code Extensions Marketplace (`lramseyer.vaporview`) or command line:
```bash
code --install-extension lramseyer.vaporview
```

### Installing OSS CAD Suite Manually (macOS / Linux / Windows)
1. Download the latest release for your platform from [YosysHQ/oss-cad-suite-build](https://github.com/YosysHQ/oss-cad-suite-build/releases).
2. Extract it to your home directory (e.g., `/home/<username>/oss-cad-suite` on Linux or `/Users/<username>/oss-cad-suite` on macOS).
3. Set **`rtlSchematic.yosysPath`** in VS Code Settings to `<install-dir>/oss-cad-suite/bin/yosys`. RTL Studio automatically resolves `slang`, `dot`, and `ghdl` from the same `bin/` directory; override any of them with `rtlSchematic.slangPath`, `rtlSchematic.ghdlPath`, or `rtlSchematic.dotPath`.

---

## Extension Settings

Configure RTL Studio via **Settings (`Cmd+,`) → Extensions → RTL Studio & Schematic Viewer**:

| Setting | Default | Description |
| :--- | :--- | :--- |
| `rtlSchematic.yosysPath` | `~/oss-cad-suite/bin/yosys` | Path to the `yosys` binary. A leading `~` is expanded. |
| `rtlSchematic.slangPath` | `""` | Path to `slang`. Leave empty to auto-detect next to `yosys`, in a standard install location, or on `PATH`. |
| `rtlSchematic.ghdlPath` | `""` | Path to `ghdl`. Leave empty to auto-detect next to `yosys`, in a standard install location, or on `PATH`. |
| `rtlSchematic.dotPath` | `""` | Path to Graphviz `dot`. Leave empty to auto-detect next to `yosys`, in a standard install location, or on `PATH`. |
| `rtlSchematic.enableLinting` | `true` | Enable real-time project-wide SystemVerilog/Verilog linting (`slang`) and VHDL linting (`ghdl`). |
| `rtlSchematic.lintOnOpen` | `true` | Automatically run compiler linting when opening an HDL file (in addition to on save). |
| `rtlSchematic.showCodeLenses` | `true` | Show `Open Schematic` and reference-count Code Lenses above `module`, `entity`, and `interface` declarations. |
| `rtlSchematic.hideClkRstByDefault` | `false` | Hide clock and reset nets by default when opening a schematic. |

### Settings File (single source of truth)

Every location and parameter above is mirrored into the `settings` block of the workspace
`.rtl-studio.json`, which the extension writes on activation and on every configuration
change. The file is the authoritative record of your configuration:

```json
{
  "settings": {
    "toolchain": {
      "yosysPath": "/path/to/oss-cad-suite/bin/yosys",
      "slangPath": "",
      "ghdlPath": "",
      "dotPath": ""
    },
    "parameters": {
      "enableLinting": true,
      "lintOnOpen": true,
      "showCodeLenses": true,
      "hideClkRstByDefault": false
    },
    "test": {
      "projectRoot": "",
      "testbenchFile": "",
      "topFile": "",
      "packageFile": "",
      "muxFile": ""
    }
  }
}
```

`toolchain` holds tool locations and `parameters` holds the product parameters; the
extension maintains both. The `test` block declares the files the automated test suites
exercise and is the one part you declare yourself — start from
[test/rtl-studio.test.example.json](test/rtl-studio.test.example.json). Entries the user
never set are left out rather than written back as empty strings.

---

## Quick Start

1. Open any SystemVerilog (`.sv`), Verilog (`.v`), or VHDL (`.vhd`) project in VS Code.
2. Watch the bottom status bar (**RTL Studio**) — indexing completes asynchronously in the background so menus and navigation are available immediately.
3. Click the **circuit-board icon** in the editor title bar (or click **Open Schematic** above any module) to launch the interactive schematic viewer.
4. Right-click any signal, block, or instantiation in your HDL editor and choose **View in RTL Block Diagram** to cross-probe directly into the schematic.
