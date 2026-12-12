'use strict';

/**
 * Back-annotation of schematic elements to source locations.
 *
 * `read_slang` exports a `src` attribute per cell, so SystemVerilog schematics already
 * carry exact positions. GHDL's Yosys plugin exports none, which left every VHDL block
 * falling back to line 1 of the file — clicking a gate did not reveal the logic it came
 * from. This module resolves an element to its source line by scanning the project's
 * HDL sources for the signal or instance label the element is connected to.
 *
 * Resolution order for a name:
 *   1. the driving assignment (`name <= ...` in VHDL, `assign name = ...` in SV),
 *   2. the declaration (`signal name : ...`, `wire/reg/logic name`),
 *   3. an instance label (`name : entity work.foo`, `foo u_name (`).
 */

const fs = require('fs');
const path = require('path');
const { isVhdlFile, maskCommentsAndStrings } = require('./hdlIndex');

const VHDL_DECL_RE = /^\s*(signal|constant|variable|shared\s+variable)\s+([^:;]+)/i;
const VHDL_ASSIGN_RE = /^\s*([A-Za-z_][A-Za-z0-9_:]*)\s*(?:\([^)]*\))?\s*<=/;
const VHDL_PROC_RE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(?:postponed\s+)?process\b/i;
const VHDL_INST_DIRECT_RE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*entity\s+/i;
const SV_DECL_RE = /^\s*(wire|reg|logic|tri|wand)\b([^;]*)/i;
const SV_ASSIGN_RE = /^\s*assign\s+([A-Za-z_][A-Za-z0-9_]*)/i;

/** Split a comma-separated declaration list into identifiers. */
function splitNames(text) {
  return String(text || '')
    .split(',')
    .map(s => s.trim())
    .filter(s => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s));
}

/** Index one source file: every interesting identifier mapped to its line. */
function indexFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (_) {
    return null;
  }
  const isVhdl = isVhdlFile(filePath);
  const lines = maskCommentsAndStrings(raw, isVhdl).split(/\r?\n/);
  const rawLines = raw.split(/\r?\n/);

  const index = {
    file: filePath,
    isVhdl,
    drivers: new Map(),      // name -> { file, startLine, ... , container }
    declarations: new Map(),
    processes: new Map(),
    instances: new Map()
  };

  // `container` is the enclosing process header for a line, so a click can open the
  // process that produces the logic rather than an unrelated earlier assignment.
  let currentProcess = null;

  const loc = (lineIdx, col, container = null) => ({
    file: filePath,
    startLine: lineIdx + 1,
    startCol: col + 1,
    endLine: lineIdx + 1,
    endCol: (rawLines[lineIdx] || '').length + 1,
    container: container || null
  });

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;

    if (isVhdl) {
      let m = line.match(/^\s*end\s+process\b/i);
      if (m) {
        currentProcess = null;
        continue;
      }
      m = line.match(VHDL_PROC_RE);
      if (m) {
        if (!index.processes.has(m[1])) index.processes.set(m[1], loc(i, line.indexOf(m[1])));
        currentProcess = index.processes.get(m[1]);
        continue;
      }
      m = line.match(VHDL_ASSIGN_RE);
      if (m) {
        const name = m[1].split(':').pop();
        if (!index.drivers.has(name)) {
          index.drivers.set(name, loc(i, line.indexOf(name), currentProcess));
        }
        continue;
      }
      m = line.match(VHDL_INST_DIRECT_RE);
      if (m && !index.instances.has(m[1])) {
        index.instances.set(m[1], loc(i, line.indexOf(m[1])));
        continue;
      }
      m = line.match(VHDL_DECL_RE);
      if (m) {
        // `signal a, b : t;` declares several names on one line.
        for (const name of splitNames(m[2])) {
          if (!index.declarations.has(name)) index.declarations.set(name, loc(i, line.indexOf(name)));
        }
      }
      continue;
    }

    // SystemVerilog / Verilog
    let m = line.match(SV_ASSIGN_RE);
    if (m && !index.drivers.has(m[1])) {
      index.drivers.set(m[1], loc(i, line.indexOf(m[1])));
      continue;
    }
    m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(|#)/);
    if (m && !index.instances.has(m[2])) {
      index.instances.set(m[2], loc(i, line.indexOf(m[2])));
      continue;
    }
    m = line.match(SV_DECL_RE);
    if (m) {
      for (const name of splitNames(m[2].replace(/\[[^\]]*\]/g, ' ').replace(/=.*$/, ''))) {
        if (!index.declarations.has(name)) index.declarations.set(name, loc(i, line.indexOf(name)));
      }
    }
  }

  return index;
}

/**
 * Lazily-built index over a project's HDL sources.
 */
class HdlSourceIndex {
  constructor(projectFiles) {
    this._files = new Map();
    this._projectFiles = (projectFiles || []).filter(Boolean);
  }

  _fileIndex(filePath) {
    if (this._files.has(filePath)) return this._files.get(filePath);
    const built = indexFile(filePath);
    this._files.set(filePath, built);
    return built;
  }

  /**
   * Best source location for `name`. Prefers the line that *drives* the signal (and
   * the process containing it), since that is the logic a schematic click maps to.
   */
  find(name) {
    if (!name) return null;
    const target = String(name).split(':').pop();
    if (!target) return null;

    for (const filePath of this._projectFiles) {
      const idx = this._fileIndex(filePath);
      if (!idx) continue;
      const driver = idx.drivers.get(target);
      if (driver) return driver.container || driver;
      const hit = idx.declarations.get(target) || idx.instances.get(target) || idx.processes.get(target);
      if (hit) return hit;
    }
    return null;
  }

  /** Instance label location (e.g. `u_arbiter : entity work.arbiter`). */
  findInstance(label) {
    if (!label) return null;
    for (const filePath of this._projectFiles) {
      const idx = this._fileIndex(filePath);
      if (idx && idx.instances.has(label)) return idx.instances.get(label);
    }
    return null;
  }
}

module.exports = { HdlSourceIndex, indexFile };