'use strict';

/**
 * Environment-driven locations for the test suites.
 *
 * The tests run outside the VS Code extension host, so `rtlSchematic.*` settings
 * are not reachable. The same names are used here as environment variables, which
 * keeps one convention for both the extension (settings UI / Settings editor) and
 * the CLI suites (env vars). Nothing is hardcoded to a particular machine.
 *
 *   RTL_STUDIO_YOSYS         path to the yosys binary
 *   RTL_STUDIO_SLANG         path to the slang binary
 *   RTL_STUDIO_GHDL          path to the ghdl binary
 *   RTL_STUDIO_DOT           path to the graphviz dot binary
 *   RTL_STUDIO_TOOLCHAIN_BIN directory containing the tools (shared bin dir)
 *   RTL_STUDIO_RTL_PROJECT   root of the SystemVerilog project under test
 *   RTL_STUDIO_TB_FILE       testbench source used for the testbench-schematic cases
 *
 * Any value that is not set falls back to the same resolution the extension uses
 * (shared bin directory -> well-known OSS CAD Suite installs -> PATH).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const toolPaths = require('../src/toolPaths');

const env = process.env;

/** Directory shared by all tools, when the caller set one explicitly. */
const explicitBinDir = env.RTL_STUDIO_TOOLCHAIN_BIN && env.RTL_STUDIO_TOOLCHAIN_BIN.trim()
  ? path.resolve(toolPaths.expandHome(env.RTL_STUDIO_TOOLCHAIN_BIN))
  : '';

/** Resolve one tool, preferring its dedicated variable, then the shared bin dir. */
function resolveTool(tool, envKey) {
  const fromEnv = env[envKey] && env[envKey].trim() ? toolPaths.expandHome(env[envKey]) : '';
  if (fromEnv) return fromEnv;
  const fromBinDir = explicitBinDir ? path.join(explicitBinDir, toolPaths.exeName(tool)) : '';
  return toolPaths.resolveToolPath(tool, fromBinDir, fromBinDir ? path.join(explicitBinDir, toolPaths.exeName('yosys')) : '');
}

const TOOLCHAIN = {
  yosys: resolveTool('yosys', 'RTL_STUDIO_YOSYS'),
  slang: resolveTool('slang', 'RTL_STUDIO_SLANG'),
  ghdl: resolveTool('ghdl', 'RTL_STUDIO_GHDL'),
  dot: resolveTool('dot', 'RTL_STUDIO_DOT')
};

/** Root of the RTL project under test; tests that need it skip when absent. */
function resolveProjectRoot() {
  const fromEnv = env.RTL_STUDIO_RTL_PROJECT && env.RTL_STUDIO_RTL_PROJECT.trim()
    ? path.resolve(toolPaths.expandHome(env.RTL_STUDIO_RTL_PROJECT))
    : '';
  return fromEnv && fs.existsSync(fromEnv) ? fromEnv : null;
}

/** Testbench source path, defaulting to a conventional name inside the project root. */
function resolveTbFile(projectRoot) {
  const fromEnv = env.RTL_STUDIO_TB_FILE && env.RTL_STUDIO_TB_FILE.trim()
    ? path.resolve(toolPaths.expandHome(env.RTL_STUDIO_TB_FILE))
    : '';
  if (fromEnv) return fromEnv;
  return projectRoot ? path.join(projectRoot, 'tb', 'tb_mdp3_mbp_top.sv') : null;
}

/** True when a resolved tool path is a concrete file rather than a bare command name. */
const PROJECT_ROOT = resolveProjectRoot();
const TB_FILE = resolveTbFile(PROJECT_ROOT);

function isAvailable(bin) {
  return Boolean(bin) && path.isAbsolute(bin) && fs.existsSync(bin);
}

function describeEnv() {
  return [
    'RTL_STUDIO_YOSYS=/path/to/oss-cad-suite/bin/yosys',
    'RTL_STUDIO_TOOLCHAIN_BIN=/path/to/oss-cad-suite/bin',
    'RTL_STUDIO_RTL_PROJECT=/path/to/rtl-project'
  ].join('\n  ');
}

/** Throw a descriptive error when the toolchain under test is not configured. */
function requireToolchain() {
  if (isAvailable(TOOLCHAIN.yosys)) return TOOLCHAIN;
  throw new Error(`No yosys binary configured. Set one of:\n  ${describeEnv()}`);
}

/** Throw a descriptive error when the RTL project under test is not configured. */
function requireProject() {
  if (PROJECT_ROOT) return PROJECT_ROOT;
  throw new Error(`No RTL project configured. Set one of:\n  ${describeEnv()}`);
}

module.exports = {
  TOOLCHAIN,
  requireToolchain,
  requireProject,
  PROJECT_ROOT,
  TB_FILE,
  isAvailable,
  /** Copy of the resolved toolchain for the extension's `elaborateModule({ toolchain })`. */
  toolchain: { ...TOOLCHAIN, binDir: explicitBinDir || toolPaths.binDirOf(TOOLCHAIN.yosys) },
  home: os.homedir()
};