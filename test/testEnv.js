'use strict';

/**
 * Single source of truth for the test suites.
 *
 * The suites make no assumptions about where anything lives. Everything they need —
 * tool locations and parameters — is read from the same settings file the extension
 * writes (`.rtl-studio.json`, `settings` block). The only thing this module is told is
 * where that file is, via `RTL_STUDIO_CONFIG`.
 *
 *   export RTL_STUDIO_CONFIG=/path/to/workspace/.rtl-studio.json
 *
 * with a file like:
 *   {
 *     "settings": {
 *       "toolchain": {
 *         "yosysPath": "/path/to/oss-cad-suite/bin/yosys",
 *         "slangPath": "/path/to/oss-cad-suite/bin/slang",
 *         "ghdlPath":  "/path/to/oss-cad-suite/bin/ghdl",
 *         "dotPath":   "/path/to/oss-cad-suite/bin/dot"
 *       },
 *       "parameters": {
 *         "enableLinting": true, "lintOnOpen": true,
 *         "showCodeLenses": true, "hideClkRstByDefault": false
 *       },
 *       "test": {
 *         "projectRoot": "/path/to/rtl-project",
 *         "testbenchFile": "/path/to/rtl-project/tb/tb_mdp3_mbp_top.sv",
 *         "topFile": "/path/to/rtl-project/rtl/mdp3_mbp_top.sv",
 *         "packageFile": "/path/to/rtl-project/rtl/mdp3_pkg.sv",
 *         "muxFile": "/path/to/rtl-project/rtl/mdp3_sbe_decoder.sv",
 *         "designFiles": ["/path/to/file.sv", "/path/to/another.sv"]
 *       }
 *     }
 *   }
 */

const fs = require('fs');
const path = require('path');
const settingsStore = require('../src/settingsStore');

const CONFIG_PATH = (process.env.RTL_STUDIO_CONFIG || '').trim();

let cached = null;

/** Read and cache the settings block, or fail with a message naming the file. */
function loadSettings() {
  if (cached) return cached;
  if (!CONFIG_PATH) {
    throw new Error(
      'RTL_STUDIO_CONFIG is not set. Point it at the RTL Studio settings file that '
      + 'describes the toolchain and project under test, e.g. '
      + 'export RTL_STUDIO_CONFIG=/path/to/workspace/.rtl-studio.json'
    );
  }
  const doc = settingsStore.readSettingsFile(CONFIG_PATH);
  if (!doc) {
    throw new Error(`Settings file not found or unreadable: ${CONFIG_PATH}`);
  }
  if (!doc.settings || typeof doc.settings !== 'object') {
    throw new Error(`Settings file ${CONFIG_PATH} has no "settings" block.`);
  }
  cached = settingsStore.normalizeSettings(doc.settings);
  return cached;
}

/** True when a value points at an existing file on disk. */
function isFile(value) {
  return typeof value === 'string' && value.trim() !== '' && fs.existsSync(value);
}

/**
 * Resolve one tool location from the settings file. Throws when the file does not
 * declare it, so no caller can silently fall back to a guessed location.
 */
function tool(name) {
  const value = (loadSettings().toolchain[name] || '').trim();
  if (!value) {
    throw new Error(`"${name}" is not set in ${CONFIG_PATH} (settings.toolchain.${name}).`);
  }
  return value;
}

/** Read one product parameter from the settings file. */
function parameter(name) {
  const settings = loadSettings();
  if (!(name in settings.parameters)) {
    throw new Error(`"${name}" is not a known parameter in ${CONFIG_PATH}.`);
  }
  return settings.parameters[name];
}

/** Read one test file declaration from the settings file. */
function testFile(name) {
  const settings = loadSettings();
  if (!(name in settings.test)) {
    throw new Error(`"${name}" is not a known test entry in ${CONFIG_PATH}.`);
  }
  return settings.test[name];
}

/** Fail unless the settings file declares all four tool locations. */
function requireToolchain() {
  const settings = loadSettings();
  const missing = settingsStore.TOOL_KEYS.filter(k => !(settings.toolchain[k] || '').trim());
  if (missing.length) {
    throw new Error(
      `Missing toolchain entries in ${CONFIG_PATH}: ${missing.map(k => `settings.toolchain.${k}`).join(', ')}.`
    );
  }
  return settings.toolchain;
}

/**
 * Paths the suites should elaborate, declared in the settings file.
 * Entries are filtered to existing files, so a stale declaration is skipped
 * instead of producing a confusing toolchain error.
 */
function designFiles() {
  const list = loadSettings().test.designFiles || [];
  return list.filter(p => fs.existsSync(p));
}

/** Fail unless the settings file declares at least `count` usable design files. */
function requireDesignFiles(minCount = 1) {
  const files = designFiles();
  if (files.length < minCount) {
    throw new Error(
      `settings.test.designFiles in ${CONFIG_PATH} must list at least ${minCount} existing file(s); found ${files.length}.`
    );
  }
  return files;
}

/** Fail unless the settings file declares a project root that exists. */
function requireProject() {
  const value = (testFile('projectRoot') || '').trim();
  if (!value || !fs.existsSync(value)) {
    throw new Error(`settings.test.projectRoot in ${CONFIG_PATH} does not point at an existing directory.`);
  }
  return value;
}

module.exports = {
  CONFIG_PATH,
  /** Tool locations plus the shared bin directory, in the shape `elaborateModule` expects. */
  get toolchain() {
    const tc = requireToolchain();
    const binDir = path.dirname(tc.yosysPath);
    return { ...tc, binDir: fs.existsSync(binDir) ? binDir : '' };
  },
  tool,
  parameter,
  testFile,
  designFiles,
  requireToolchain,
  requireProject,
  requireDesignFiles,
  isFile
};
