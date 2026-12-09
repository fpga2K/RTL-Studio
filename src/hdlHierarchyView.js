'use strict';

const vscode = require('vscode');

class HierarchyNode extends vscode.TreeItem {
  constructor(label, moduleType, file, line, hasChildren, isVhdl) {
    super(
      label,
      hasChildren
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None
    );
    this.moduleType = moduleType;
    this.file = file;
    this.line = line;
    this.isVhdl = isVhdl;
    this.description = label === moduleType ? '' : `: ${moduleType}`;
    this.tooltip = `${label} (${moduleType}) — ${file || 'external'}:${(line || 0) + 1}`;
    this.iconPath = new vscode.ThemeIcon(hasChildren ? 'symbol-module' : 'symbol-class');
    this.contextValue = isVhdl ? 'vhdlUnit' : 'svUnit';
    if (file) {
      this.command = {
        command: 'vscode.open',
        title: 'Open Source',
        arguments: [
          vscode.Uri.file(file),
          { selection: new vscode.Range(line || 0, 0, line || 0, 0) }
        ]
      };
    }
  }
}

class HdlHierarchyProvider {
  constructor(index) {
    this.index = index;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
  }

  refresh() {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  getChildren(element) {
    const allSyms = this.index.getAllSymbols();
    const designUnits = allSyms.filter(
      s => s.kind === 'module' || s.kind === 'entity'
    );
    const unitByName = new Map();
    for (const u of designUnits) {
      unitByName.set(u.isVhdl ? u.name.toLowerCase() : u.name, u);
    }

    const insts = this.index.getAllInstantiations();
    const childrenOf = new Map(); // parentName -> [inst]
    const instantiatedTypes = new Set();

    for (const inst of insts) {
      const parentKey = inst.parent;
      if (!childrenOf.has(parentKey)) childrenOf.set(parentKey, []);
      childrenOf.get(parentKey).push(inst);
      instantiatedTypes.add(inst.childType);
      instantiatedTypes.add(inst.childType.toLowerCase());
    }

    if (!element) {
      // Top-level roots: design units not instantiated by any other unit (plus fallback all units)
      let roots = designUnits.filter(
        u => !instantiatedTypes.has(u.name) && !instantiatedTypes.has(u.name.toLowerCase())
      );
      if (roots.length === 0) roots = designUnits;
      return roots.map(u => {
        const kids = (childrenOf.get(u.name) || []).filter(k =>
          unitByName.has(k.childType) || unitByName.has(k.childType.toLowerCase())
        );
        return new HierarchyNode(u.name, u.name, u.file, u.line, kids.length > 0, u.isVhdl);
      });
    }

    const rawKids = childrenOf.get(element.moduleType) || [];
    const seen = new Set();
    const nodes = [];
    for (const k of rawKids) {
      const key = `${k.instName}:${k.childType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const def = unitByName.get(k.childType) || unitByName.get(k.childType.toLowerCase());
      if (!def) continue; // skip interface instances in module hierarchy
      const grandKids = (childrenOf.get(def.name) || []).filter(gk =>
        unitByName.has(gk.childType) || unitByName.has(gk.childType.toLowerCase())
      );
      nodes.push(new HierarchyNode(
        k.instName,
        def.name,
        def.file,
        def.line,
        grandKids.length > 0,
        def.isVhdl
      ));
    }
    return nodes;
  }
}

module.exports = { HdlHierarchyProvider };
