'use strict';

/**
 * Timestamped command and activity logger backed by the VS Code "RTL Studio" OutputChannel.
 */
class RtlStudioLogger {
  constructor(outputChannel) {
    this.channel = outputChannel || {
      appendLine: () => {},
      clear: () => {},
      show: () => {},
      dispose: () => {}
    };
    this.entries = [];
  }

  _stamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  _write(level, message) {
    const line = `[${this._stamp()}] [${level}] ${message}`;
    this.entries.push(line);
    if (this.entries.length > 500) this.entries.shift();
    try {
      this.channel.appendLine(line);
    } catch (_) {}
  }

  info(message) {
    this._write('INFO', message);
  }

  cmd(bin, args = [], cwd = '') {
    const argStr = Array.isArray(args) ? args.join(' ') : String(args || '');
    const suffix = cwd ? ` (cwd: ${cwd})` : '';
    this._write('CMD', `${bin}${argStr ? ' ' + argStr : ''}${suffix}`);
  }

  warn(message) {
    this._write('WARN', message);
  }

  error(message) {
    this._write('ERROR', message);
  }

  raw(text) {
    if (!text) return;
    for (const line of String(text).split(/\r?\n/)) {
      this.entries.push(line);
      try { this.channel.appendLine(line); } catch (_) {}
    }
  }

  show(preserveFocus = true) {
    try {
      this.channel.show(preserveFocus);
    } catch (_) {}
  }

  dispose() {
    try { this.channel.dispose(); } catch (_) {}
  }
}

module.exports = { RtlStudioLogger };
