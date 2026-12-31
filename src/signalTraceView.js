'use strict';

const path = require('path');
const vscode = require('vscode');

/**
 * TreeView provider for the RTLStudio "Signal Trace" sidebar view
 * (`rtlStudio.signalTraceView`). Displays the active traced signal's
 * Writers / Drivers and Readers / Loads hierarchically across modules
 * and SV/Verilog <-> VHDL language boundaries.
 */
class SignalTraceTreeProvider {
  constructor() {
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    this._result = null;
  }

  setTraceResult(result) {
    this._result = result || null;
    this._onDidChangeTreeData.fire();
  }

  getTraceResult() {
    return this._result;
  }

  clear() {
    this._result = null;
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  getChildren(element) {
    if (!this._result) {
      const empty = new vscode.TreeItem(
        'Click a signal CodeLens or right-click a signal to trace',
        vscode.TreeItemCollapsibleState.None
      );
      empty.iconPath = new vscode.ThemeIcon('info');
      empty.contextValue = 'signalTraceEmpty';
      return [empty];
    }

    if (!element) {
      const r = this._result;
      const scopeBadge = r.scope === 'module' ? 'Module Only' : 'Recursive';
      const widthStr = r.width > 1 ? `[${r.width - 1}:0]` : '';
      const root = new vscode.TreeItem(
        `${r.moduleName}.${r.signalName}${widthStr}`,
        vscode.TreeItemCollapsibleState.Expanded
      );
      const xlangNote = r.summary && r.summary.crossLanguageHops > 0
        ? ` · ${r.summary.crossLanguageHops} cross-lang`
        : '';
      root.description = `${r.language.toUpperCase()} · ${scopeBadge}${xlangNote}`;
      root.iconPath = new vscode.ThemeIcon('pulse');
      root.contextValue = 'signalTraceRoot';
      if (r.loc && r.loc.file) {
        root.command = {
          command: 'rtlStudio.jumpToTraceLocation',
          title: 'Jump to Signal Declaration',
          arguments: [r.loc]
        };
      }
      root._kind = 'root';
      return [root];
    }

    if (element._kind === 'root') {
      const r = this._result;
      if (r.notFoundInNetlist) {
        const nf = new vscode.TreeItem(
          `Signal '${r.signalName}' was optimized away or not found in netlist`,
          vscode.TreeItemCollapsibleState.None
        );
        nf.iconPath = new vscode.ThemeIcon('warning');
        return [nf];
      }

      const writersGroup = new vscode.TreeItem(
        `Writers / Drivers (${r.writers.length})`,
        r.writers.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None
      );
      writersGroup.iconPath = new vscode.ThemeIcon('arrow-down', new vscode.ThemeColor('charts.green'));
      writersGroup.description = r.summary && r.summary.writerLeaf !== r.writers.length
        ? `${r.summary.writerLeaf} leaf`
        : '';
      writersGroup.contextValue = 'signalTraceWritersGroup';
      writersGroup._kind = 'group';
      writersGroup._nodes = r.writers;

      const readersGroup = new vscode.TreeItem(
        `Readers / Loads (${r.readers.length})`,
        r.readers.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None
      );
      readersGroup.iconPath = new vscode.ThemeIcon('arrow-up', new vscode.ThemeColor('charts.blue'));
      readersGroup.description = r.summary && r.summary.readerLeaf !== r.readers.length
        ? `${r.summary.readerLeaf} leaf`
        : '';
      readersGroup.contextValue = 'signalTraceReadersGroup';
      readersGroup._kind = 'group';
      readersGroup._nodes = r.readers;

      return [writersGroup, readersGroup];
    }

    if (element._kind === 'group') {
      return (element._nodes || []).map(n => this._makeNodeItem(n));
    }

    if (element._kind === 'node') {
      return (element._children || []).map(n => this._makeNodeItem(n));
    }

    return [];
  }

  _makeNodeItem(node) {
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    const item = new vscode.TreeItem(
      node.label,
      hasChildren ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None
    );

    const locStr = node.loc && node.loc.file
      ? `${path.basename(node.loc.file)}:${node.loc.startLine}`
      : '';
    const xBadge = node.crossLanguage
      ? (node.crossLanguage === 'sv->vhdl' ? '[SV → VHDL]' : '[VHDL → SV]')
      : '';
    item.description = [xBadge, locStr].filter(Boolean).join(' · ') || node.detail || '';
    item.tooltip = new vscode.MarkdownString(
      `**${node.role === 'writer' ? 'Writer' : 'Reader'}** (${node.kind})\n\n` +
      `${node.detail || node.label}` +
      (locStr ? `\n\n\`${node.loc.file}:${node.loc.startLine}\`` : '')
    );

    if (node.crossLanguage) {
      item.iconPath = new vscode.ThemeIcon('arrow-swap', new vscode.ThemeColor('charts.purple'));
    } else if (node.kind === 'submodule' || node.kind === 'parent_port') {
      item.iconPath = new vscode.ThemeIcon('symbol-module', new vscode.ThemeColor('charts.yellow'));
    } else if (node.kind === 'port') {
      item.iconPath = new vscode.ThemeIcon('symbol-interface');
    } else if (node.kind === 'constant') {
      item.iconPath = new vscode.ThemeIcon('symbol-constant');
    } else {
      item.iconPath = new vscode.ThemeIcon(
        node.role === 'writer' ? 'edit' : 'eye',
        new vscode.ThemeColor(node.role === 'writer' ? 'charts.green' : 'charts.blue')
      );
    }

    if (node.loc && node.loc.file) {
      item.command = {
        command: 'rtlStudio.jumpToTraceLocation',
        title: 'Jump to Source',
        arguments: [node.loc]
      };
    }

    item.contextValue = 'signalTraceNode';
    item._kind = 'node';
    item._children = node.children || [];
    return item;
  }
}

module.exports = { SignalTraceTreeProvider };
