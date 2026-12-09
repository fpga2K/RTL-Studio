'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { elaborateModule, extractModuleName, findInstantiatedDut } = require('./yosysRunner');
const { HdlProjectIndex, isHdlFile } = require('./hdlIndex');
const { registerHdlLanguageFeatures } = require('./hdlLanguageFeatures');
const { HdlDiagnosticsManager } = require('./hdlDiagnostics');
const { HdlHierarchyProvider } = require('./hdlHierarchyView');

let currentPanel = null;
let currentGraph = null;
let currentTargetFile = null;
let navHistory = []; // [{ moduleName, targetFile }]
let navIndex = -1;
const graphCache = new Map(); // moduleName -> graph (cleared on reload)
let sourceViewColumn = vscode.ViewColumn.One;
let highlightDecoration = null;

function getYosysPath() {
  const cfg = vscode.workspace.getConfiguration('rtlSchematic');
  return cfg.get('yosysPath', '/Users/manojv/Documents/oss-cad-suite/bin/yosys');
}

function ensureDecoration() {
  if (!highlightDecoration) {
    highlightDecoration = vscode.window.createTextEditorDecorationType({
      backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
      border: '1px solid',
      borderColor: new vscode.ThemeColor('editor.findMatchBorder'),
      borderRadius: '2px',
      isWholeLine: false
    });
  }
  return highlightDecoration;
}

/**
 * Find the closing line of a SystemVerilog module instantiation starting at startLine (1-based).
 */
function findInstantiationEndLine(doc, startLine1) {
  const maxScan = Math.min(doc.lineCount - 1, startLine1 - 1 + 120);
  let parenDepth = 0;
  let seenParen = false;
  for (let l = startLine1 - 1; l <= maxScan; l++) {
    const text = doc.lineAt(l).text.replace(/\/\/.*/, '');
    for (const ch of text) {
      if (ch === '(') {
        parenDepth++;
        seenParen = true;
      } else if (ch === ')') {
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (ch === ';' && seenParen && parenDepth === 0) {
        return l + 1; // 1-based
      }
    }
  }
  return startLine1;
}

/**
 * Open a source location in the VSCode text editor, highlight it, and bring it into focus.
 */
async function revealSourceLocation(loc, symbolName, isSubmoduleInst) {
  if (!loc || !loc.file || !fs.existsSync(loc.file)) {
    vscode.window.showInformationMessage(
      `No source location recorded for ${symbolName || 'selected element'}.`
    );
    return;
  }

  const uri = vscode.Uri.file(loc.file);
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc, {
    viewColumn: sourceViewColumn,
    preserveFocus: false,
    preview: false
  });

  const startLineIdx = Math.max(0, Math.min(doc.lineCount - 1, (loc.startLine || 1) - 1));
  let endLineIdx = Math.max(startLineIdx, Math.min(doc.lineCount - 1, (loc.endLine || loc.startLine || 1) - 1));
  let startColIdx = Math.max(0, (loc.startCol || 1) - 1);
  let endColIdx = Math.max(startColIdx, (loc.endCol || loc.startCol || 1) - 1);

  if (isSubmoduleInst && endLineIdx === startLineIdx) {
    const instEnd = findInstantiationEndLine(doc, loc.startLine || 1);
    endLineIdx = Math.max(startLineIdx, instEnd - 1);
    startColIdx = 0;
    endColIdx = doc.lineAt(endLineIdx).text.length;
  } else if (startLineIdx === endLineIdx && endColIdx <= startColIdx) {
    const lineText = doc.lineAt(startLineIdx).text;
    const baseSym = symbolName ? symbolName.split('.')[0] : '';
    const idx = baseSym ? lineText.indexOf(baseSym) : -1;
    if (idx >= 0) {
      startColIdx = idx;
      endColIdx = idx + baseSym.length;
    } else {
      const firstNonWs = lineText.search(/\S/);
      startColIdx = firstNonWs >= 0 ? firstNonWs : 0;
      endColIdx = lineText.length;
    }
  }

  const range = new vscode.Range(startLineIdx, startColIdx, endLineIdx, endColIdx);
  editor.selection = new vscode.Selection(range.start, range.start);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
  editor.setDecorations(ensureDecoration(), [range]);
}

/**
 * Resolve a cursor position + word in a source file to the matching block, net, or port in `graph`.
 */
function findElementForCursor(graph, doc, position) {
  if (!graph) return null;
  const absFile = path.resolve(doc.uri.fsPath);
  const line1 = position.line + 1;

  const wordRange = doc.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_$.]*/);
  const fullWord = wordRange ? doc.getText(wordRange) : '';
  const simpleWordRange = doc.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_$]*/);
  const simpleWord = simpleWordRange ? doc.getText(simpleWordRange) : '';

  // 1. Exact block instance name match
  if (simpleWord) {
    const byInst = graph.blocks.find(b => b.name === simpleWord || b.displayName === simpleWord);
    if (byInst) return { kind: 'block', id: byInst.id, label: byInst.displayName };

    const byType = graph.blocks.filter(b => b.type === simpleWord);
    if (byType.length === 1) return { kind: 'block', id: byType[0].id, label: byType[0].displayName };
  }

  // 2. Exact net or alias match (check dotted fullWord first, then simpleWord)
  for (const candidate of [fullWord, simpleWord].filter(Boolean)) {
    const exactNet = graph.nets.find(
      n => n.name === candidate || (n.aliases && n.aliases.includes(candidate))
    );
    if (exactNet) return { kind: 'net', id: exactNet.id, label: exactNet.name };

    const exactPort = graph.topPorts.find(p => p.name === candidate);
    if (exactPort) return { kind: 'port', id: exactPort.id, label: exactPort.name };

    const prefixNet = graph.nets.find(
      n => n.name.startsWith(candidate + '.') || (n.aliases && n.aliases.some(a => a.startsWith(candidate + '.')))
    );
    if (prefixNet) return { kind: 'net', id: prefixNet.id, label: prefixNet.name };

    const prefixPort = graph.topPorts.find(p => p.name.startsWith(candidate + '.'));
    if (prefixPort) return { kind: 'port', id: prefixPort.id, label: prefixPort.name };
  }

  // 3. Exact src range containment on blocks/cells (most specific span wins)
  let bestCell = null;
  let bestSpan = Infinity;
  for (const b of graph.blocks) {
    for (const loc of b.src || []) {
      if (path.resolve(loc.file) !== absFile) continue;
      if (line1 >= loc.startLine && line1 <= loc.endLine) {
        const span = (loc.endLine - loc.startLine) * 10000 + Math.abs((loc.endCol || 1) - (loc.startCol || 1));
        if (span < bestSpan) {
          bestSpan = span;
          bestCell = b;
        }
      }
    }
  }
  if (bestCell) return { kind: 'block', id: bestCell.id, label: bestCell.displayName };

  // 4. Cursor anywhere inside a submodule instantiation block (from startLine to closing `);`)
  for (const b of graph.blocks) {
    if (!b.isSubmodule) continue;
    for (const loc of b.src || []) {
      if (path.resolve(loc.file) !== absFile) continue;
      if (line1 >= loc.startLine) {
        const endLine = findInstantiationEndLine(doc, loc.startLine);
        if (line1 <= endLine) {
          return { kind: 'block', id: b.id, label: b.displayName };
        }
      }
    }
  }

  // 5. Nearest net or block declaration within ±2 lines
  let bestNear = null;
  let bestDist = 3;
  for (const n of graph.nets) {
    for (const loc of n.src || []) {
      if (path.resolve(loc.file) !== absFile) continue;
      const dist = Math.abs(loc.startLine - line1);
      if (dist < bestDist) {
        bestDist = dist;
        bestNear = { kind: 'net', id: n.id, label: n.name };
      }
    }
  }
  for (const b of graph.blocks) {
    for (const loc of b.src || []) {
      if (path.resolve(loc.file) !== absFile) continue;
      const dist = Math.abs(loc.startLine - line1);
      if (dist < bestDist) {
        bestDist = dist;
        bestNear = { kind: 'block', id: b.id, label: b.displayName };
      }
    }
  }

  return bestNear;
}

function getWebviewHtml(context, webview) {
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', 'webview.js'));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', 'webview.css'));
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data: blob:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>RTL Schematic Viewer</title>
</head>
<body>
  <div id="toolbar">
    <div id="navLeft">
      <div id="navButtons">
        <button id="btnBack" class="nav-btn" title="Back (Mouse Back / Alt+←)" disabled>←</button>
        <button id="btnForward" class="nav-btn" title="Forward (Mouse Forward / Alt+→)" disabled>→</button>
      </div>
      <div id="breadcrumbs"></div>
    </div>
    <div id="controls">
      <input id="searchBox" type="text" placeholder="Search blocks, nets, ports..." />
      <button id="btnClkRst" title="Toggle clock/reset nets">Hide clk/rst</button>
      <button id="btnFit" title="Fit diagram to view">Fit</button>
      <button id="btnZoomIn" title="Zoom in">+</button>
      <button id="btnZoomOut" title="Zoom out">−</button>
      <button id="btnReload" title="Re-elaborate with Yosys read_slang">Reload</button>
      <button id="btnExport" title="Save SVG">Export SVG</button>
    </div>
  </div>
  <div id="canvasWrap">
    <div id="loadingOverlay" class="hidden">Elaborating RTL with Yosys read_slang…</div>
    <svg id="schematicSvg" xmlns="http://www.w3.org/2000/svg">
      <g id="viewport"></g>
    </svg>
  </div>
  <div id="inspector">
    <span id="inspectorText">Click any block, port, or net to jump to its source code. Double-click a submodule to dive in.</span>
    <button id="btnGoToDef" class="hidden">Open Submodule Definition</button>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

async function loadAndRenderModule(context, targetFile, topModule, mode = 'push') {
  if (!currentPanel) {
    currentPanel = vscode.window.createWebviewPanel(
      'rtlSchematicViewer',
      'RTL Schematic',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
      }
    );

    currentPanel.webview.html = getWebviewHtml(context, currentPanel.webview);

    currentPanel.onDidDispose(() => {
      currentPanel = null;
      currentGraph = null;
      navHistory = [];
      navIndex = -1;
      graphCache.clear();
    });

    currentPanel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg) return;

      if (msg.type === 'openDut' && msg.file && msg.moduleName) {
        try {
          await loadAndRenderModule(context, msg.file, msg.moduleName, 'reset');
        } catch (err) {
          vscode.window.showErrorMessage(err.message);
        }
        return;
      }

      if (msg.type === 'goBack') {
        if (navIndex > 0) {
          navIndex -= 1;
          const entry = navHistory[navIndex];
          await loadAndRenderModule(context, entry.targetFile, entry.moduleName, 'navigate');
        }
        return;
      }

      if (msg.type === 'goForward') {
        if (navIndex < navHistory.length - 1) {
          navIndex += 1;
          const entry = navHistory[navIndex];
          await loadAndRenderModule(context, entry.targetFile, entry.moduleName, 'navigate');
        }
        return;
      }

      if (msg.type === 'navigateBreadcrumb') {
        const idx = msg.index;
        if (idx >= 0 && idx < navHistory.length && idx !== navIndex) {
          navIndex = idx;
          const entry = navHistory[navIndex];
          await loadAndRenderModule(context, entry.targetFile, entry.moduleName, 'navigate');
        }
        return;
      }

      if (!currentGraph) return;

      if (msg.type === 'selectBlock') {
        const block = currentGraph.blocks.find(b => b.id === msg.id);
        if (!block) return;
        const loc = (block.src && block.src[0]) || block.defSrc || currentGraph.moduleSrc;
        await revealSourceLocation(loc, block.displayName, block.isSubmodule);
      } else if (msg.type === 'openBlockDefinition') {
        const block = currentGraph.blocks.find(b => b.id === msg.id);
        if (!block) return;
        const loc = block.defSrc || (block.src && block.src[0]);
        await revealSourceLocation(loc, block.type, false);
      } else if (msg.type === 'selectNet') {
        const net = currentGraph.nets.find(n => n.id === msg.id);
        if (!net) return;
        let loc = net.src && net.src[0];
        if (!loc && net.driver) {
          if (net.driver.isTopPort) {
            const p = currentGraph.topPorts.find(tp => tp.id === net.driver.nodeId);
            loc = p && p.src && p.src[0];
          } else {
            const b = currentGraph.blocks.find(bl => bl.id === net.driver.nodeId);
            loc = b && b.src && b.src[0];
          }
        }
        await revealSourceLocation(loc || currentGraph.moduleSrc, net.name, false);
      } else if (msg.type === 'selectPort') {
        const port = currentGraph.topPorts.find(p => p.id === msg.id);
        if (!port) return;
        const loc = (port.src && port.src[0]) || currentGraph.moduleSrc;
        await revealSourceLocation(loc, port.name, false);
      } else if (msg.type === 'diveSubmodule') {
        const block = currentGraph.blocks.find(b => b.id === msg.id);
        if (!block || !block.isSubmodule) return;
        const subFile = (block.defSrc && block.defSrc.file) || currentTargetFile;
        await loadAndRenderModule(context, subFile, block.type, 'push');
      } else if (msg.type === 'reload') {
        if (currentTargetFile && currentGraph) {
          graphCache.clear();
          await loadAndRenderModule(context, currentTargetFile, currentGraph.moduleName, 'reload');
        }
      } else if (msg.type === 'exportSvg') {
        const defaultUri = vscode.Uri.file(
          path.join(currentGraph.projectRoot, `${currentGraph.moduleName}_schematic.svg`)
        );
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { 'SVG Image': ['svg'] }
        });
        if (saveUri && msg.svgText) {
          fs.writeFileSync(saveUri.fsPath, msg.svgText, 'utf8');
          vscode.window.showInformationMessage(`Saved schematic to ${saveUri.fsPath}`);
        }
      }
    });
  }

  const modName = topModule || extractModuleName(targetFile);
  currentPanel.title = `RTL: ${modName}`;

  let graph = mode !== 'reload' ? graphCache.get(modName) : null;
  if (!graph) {
    currentPanel.webview.postMessage({ type: 'loading', message: `Elaborating ${modName} with read_slang…` });
    try {
      graph = await elaborateModule({
        yosysPath: getYosysPath(),
        targetFile,
        topModule: modName
      });
      graphCache.set(graph.moduleName, graph);
    } catch (err) {
      const dut = findInstantiatedDut(targetFile);
      currentPanel.webview.postMessage({
        type: 'error',
        moduleName: modName,
        message: err.message,
        dut
      });
      throw err;
    }
  }

  currentGraph = graph;
  currentTargetFile = targetFile;

  if (mode === 'reset') {
    navHistory = [{ moduleName: graph.moduleName, targetFile }];
    navIndex = 0;
  } else if (mode === 'push') {
    navHistory = navHistory.slice(0, navIndex + 1);
    navHistory.push({ moduleName: graph.moduleName, targetFile });
    navIndex = navHistory.length - 1;
  } else if (navHistory.length === 0) {
    navHistory = [{ moduleName: graph.moduleName, targetFile }];
    navIndex = 0;
  }

  currentPanel.webview.postMessage({
    type: 'renderGraph',
    graph,
    breadcrumbs: navHistory.slice(0, navIndex + 1).map(h => h.moduleName),
    canGoBack: navIndex > 0,
    canGoForward: navIndex < navHistory.length - 1
  });

  return graph;
}

let statusBarItem = null;
let statusBusyCount = 0;

function setStatusBusy(text) {
  statusBusyCount++;
  if (statusBarItem) {
    statusBarItem.text = `$(sync~spin) RTL Studio: ${text}`;
    statusBarItem.tooltip = text;
    statusBarItem.show();
  }
}

function setStatusReady(hdlIndex) {
  statusBusyCount = Math.max(0, statusBusyCount - 1);
  if (statusBarItem && statusBusyCount === 0) {
    const fileCnt = hdlIndex ? hdlIndex.fileData.size : 0;
    const symCnt = hdlIndex ? hdlIndex.getAllSymbols().length : 0;
    statusBarItem.text = `$(circuit-board) RTL Studio: Ready (${fileCnt} files · ${symCnt} symbols)`;
    statusBarItem.tooltip = 'RTL Studio is indexed and ready. Click to re-index HDL workspace.';
    statusBarItem.show();
  }
}

function activate(context) {
  const hdlIndex = new HdlProjectIndex();

  // 1. Create bottom status bar progress indicator immediately
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = 'rtlSchematic.refreshHierarchy';
  statusBarItem.text = '$(sync~spin) RTL Studio: Indexing HDL workspace…';
  statusBarItem.tooltip = 'RTL Studio is indexing HDL files for Go to Definition & Find References.';
  statusBarItem.show();

  // 2. Register ALL commands, menus, providers, and views IMMEDIATELY (0 ms blocking!)
  registerHdlLanguageFeatures(context, hdlIndex);

  const hierarchyProvider = new HdlHierarchyProvider(hdlIndex);
  const treeView = vscode.window.createTreeView('rtlSchematic.hierarchyView', {
    treeDataProvider: hierarchyProvider,
    showCollapseAll: true
  });

  const diagManager = new HdlDiagnosticsManager(getYosysPath, {
    onStart: (msg) => setStatusBusy(msg),
    onEnd: () => setStatusReady(hdlIndex)
  });

  const onOpenSub = vscode.workspace.onDidOpenTextDocument((doc) => {
    if (doc.uri.scheme === 'file' && isHdlFile(doc.uri.fsPath)) {
      hdlIndex.indexFileText(doc.uri.fsPath, doc.getText());
      hierarchyProvider.refresh();
      diagManager.scheduleLint(doc, 400, { isOpenEvent: true });
    }
  });
  const onChangeSub = vscode.workspace.onDidChangeTextDocument((e) => {
    const doc = e.document;
    if (doc.uri.scheme === 'file' && isHdlFile(doc.uri.fsPath)) {
      hdlIndex.indexFileText(doc.uri.fsPath, doc.getText());
    }
  });
  const onSaveSub = vscode.workspace.onDidSaveTextDocument((doc) => {
    if (doc.uri.scheme === 'file' && isHdlFile(doc.uri.fsPath)) {
      hdlIndex.indexFileText(doc.uri.fsPath, doc.getText());
      hierarchyProvider.refresh();
      diagManager.scheduleLint(doc, 250);
    }
  });
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{sv,svh,sva,svp,v,vh,vl,vhd,vhdl,vho,vht}');
  watcher.onDidCreate((uri) => { hdlIndex.indexFileFromDisk(uri.fsPath); hierarchyProvider.refresh(); });
  watcher.onDidDelete((uri) => { hdlIndex.removeFile(uri.fsPath); hierarchyProvider.refresh(); });

  const runBackgroundIndex = async () => {
    setStatusBusy('Indexing HDL workspace…');
    try {
      for (const doc of vscode.workspace.textDocuments) {
        if (doc.uri.scheme === 'file' && isHdlFile(doc.uri.fsPath)) {
          hdlIndex.indexFileText(doc.uri.fsPath, doc.getText());
        }
      }
      for (const folder of vscode.workspace.workspaceFolders || []) {
        await hdlIndex.scanDirectoryAsync(folder.uri.fsPath, (done, total) => {
          if (statusBarItem && total > 0) {
            statusBarItem.text = `$(sync~spin) RTL Studio: Indexing HDL (${done}/${total})…`;
          }
        });
      }
      hierarchyProvider.refresh();
    } finally {
      setStatusReady(hdlIndex);
    }
  };

  const refreshHierCmd = vscode.commands.registerCommand('rtlSchematic.refreshHierarchy', async () => {
    await runBackgroundIndex();
  });

  const openHierSchematicCmd = vscode.commands.registerCommand('rtlSchematic.openHierarchyItemSchematic', async (node) => {
    if (!node || !node.file) return;
    setStatusBusy(`Elaborating ${node.moduleType}…`);
    try {
      await loadAndRenderModule(context, node.file, node.moduleType, 'reset');
    } catch (err) {
      vscode.window.showErrorMessage(err.message);
    } finally {
      setStatusReady(hdlIndex);
    }
  });

  const openCmd = vscode.commands.registerCommand('rtlSchematic.openDiagram', async (uri) => {
    const editor = vscode.window.activeTextEditor;
    const targetFile = (uri && uri.fsPath) || (editor && editor.document.uri.fsPath);
    if (!targetFile) {
      vscode.window.showWarningMessage('Open a SystemVerilog/Verilog file first.');
      return;
    }
    if (editor && editor.viewColumn) {
      sourceViewColumn = editor.viewColumn;
    }
    setStatusBusy(`Elaborating ${path.basename(targetFile)}…`);
    try {
      await loadAndRenderModule(context, targetFile, null, 'reset');
    } catch (err) {
      vscode.window.showErrorMessage(err.message);
    } finally {
      setStatusReady(hdlIndex);
    }
  });

  const viewInDiagramCmd = vscode.commands.registerCommand('rtlSchematic.viewInDiagram', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('Place the cursor in a SystemVerilog/Verilog file first.');
      return;
    }
    if (editor.viewColumn) {
      sourceViewColumn = editor.viewColumn;
    }

    const doc = editor.document;
    const targetFile = doc.uri.fsPath;
    const fileMod = extractModuleName(targetFile);

    setStatusBusy(`Syncing ${fileMod} schematic…`);
    try {
      if (!currentPanel || !currentGraph || currentGraph.moduleName !== fileMod) {
        const mode = currentPanel && currentGraph ? 'push' : 'reset';
        await loadAndRenderModule(context, targetFile, fileMod, mode);
      } else {
        currentPanel.reveal(currentPanel.viewColumn || vscode.ViewColumn.Beside, false);
      }

      const match = findElementForCursor(currentGraph, doc, editor.selection.active);
      if (match) {
        currentPanel.reveal(currentPanel.viewColumn || vscode.ViewColumn.Beside, false);
        currentPanel.webview.postMessage({
          type: 'focusElement',
          kind: match.kind,
          id: match.id
        });
      } else {
        vscode.window.showInformationMessage(
          `Could not match line ${editor.selection.active.line + 1} to a specific block or net in ${currentGraph.moduleName}.`
        );
      }
    } catch (err) {
      vscode.window.showErrorMessage(err.message);
    } finally {
      setStatusReady(hdlIndex);
    }
  });

  context.subscriptions.push(
    statusBarItem,
    openCmd,
    viewInDiagramCmd,
    refreshHierCmd,
    openHierSchematicCmd,
    treeView,
    diagManager,
    onOpenSub,
    onChangeSub,
    onSaveSub,
    watcher
  );

  // 3. Kick off non-blocking background indexing & active-file linting AFTER registration
  runBackgroundIndex().then(() => {
    if (vscode.window.activeTextEditor) {
      diagManager.scheduleLint(vscode.window.activeTextEditor.document, 300, { isOpenEvent: true });
    }
  });
}

function deactivate() {
  if (highlightDecoration) {
    highlightDecoration.dispose();
  }
}

module.exports = { activate, deactivate };
