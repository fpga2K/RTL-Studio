'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Module = require('module');

const EXT_ROOT = path.resolve(__dirname, '..');

function findRealYosys() {
  const candidates = [
    process.env.YOSYS_BIN,
    '/Users/manojv/git_repos/oss-cad-suite/bin/yosys',
    path.join(os.homedir(), 'oss-cad-suite', 'bin', 'yosys'),
    '/opt/homebrew/bin/yosys',
    '/usr/local/bin/yosys'
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return '';
}

const REAL_YOSYS = findRealYosys();

// Create isolated temporary workspace & globalStorage before loading extension.js
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl_studio_regen_ws_'));
const tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl_studio_regen_store_'));

// Seed .rtl-studio.json with an explicit 'work' library so addFilesToLibrary targets it cleanly
fs.writeFileSync(
  path.join(tmpRoot, '.rtl-studio.json'),
  JSON.stringify({
    activeProject: 'regen_proj',
    projects: [
      {
        name: 'regen_proj',
        type: 'Generic Project',
        sourceFolders: [],
        libraries: [{ name: 'work', files: [] }]
      }
    ],
    watchers: []
  }, null, 2),
  'utf8'
);

let openDialogResult = [];
const webviewMessages = [];
let webviewOnMessage = null;
let webviewDisposeCb = null;
const commands = new Map();
const errors = [];

const mockVscode = {
  ViewColumn: { One: 1, Beside: -2 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  SymbolKind: { Module: 1, Interface: 10, Package: 3, Class: 4, Function: 11, Method: 5, Struct: 22, Constant: 13, Field: 7, Object: 18, Variable: 12 },
  CompletionItemKind: { Snippet: 14, Module: 8, Interface: 7, Class: 6, Function: 2, Struct: 21, Constant: 20, Field: 4, Variable: 5 },
  DocumentHighlightKind: { Text: 0 },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  TextEditorRevealType: { InCenter: 2 },
  ThemeColor: class { constructor(id) { this.id = id; } },
  ThemeIcon: class { constructor(id) { this.id = id; } },
  TreeItem: class { constructor(l, s) { this.label = l; this.collapsibleState = s; } },
  EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
  Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
  Selection: class { constructor(a, b) { this.active = a; this.anchor = b; } },
  Location: class { constructor(u, r) { this.uri = u; this.range = r; } },
  Uri: {
    file: (p) => ({ fsPath: path.resolve(p), scheme: 'file', toString: () => `file://${path.resolve(p)}` }),
    joinPath: (a, ...b) => ({ fsPath: path.join(a.fsPath, ...b), scheme: 'file' }),
    parse: (s) => ({ fsPath: s.replace(/^file:\/\//, ''), scheme: 'file', toString: () => s })
  },
  MarkdownString: class { constructor(s = '') { this.value = s; } appendCodeblock(c) { this.value += c; } appendMarkdown(m) { this.value += m; } },
  Hover: class { constructor(c, r) { this.contents = c; this.range = r; } },
  CodeLens: class { constructor(r, c) { this.range = r; this.command = c; } },
  CompletionItem: class { constructor(l, k) { this.label = l; this.kind = k; } },
  SnippetString: class { constructor(v) { this.value = v; } },
  DocumentSymbol: class { constructor(n, d, k, r, sr) { this.name = n; this.detail = d; this.kind = k; this.range = r; this.selectionRange = sr; this.children = []; } },
  SymbolInformation: class { constructor(n, k, c, l) { this.name = n; this.kind = k; this.containerName = c; this.location = l; } },
  DocumentHighlight: class { constructor(r, k) { this.range = r; this.kind = k; } },
  FoldingRange: class { constructor(s, e) { this.start = s; this.end = e; } },
  SignatureHelp: class {},
  SignatureInformation: class { constructor(l) { this.label = l; } },
  WorkspaceEdit: class { constructor() { this.edits = []; } replace(u, r, t) { this.edits.push({ uri: u, range: r, newText: t }); } },
  Diagnostic: class { constructor(r, m, s) { this.range = r; this.message = m; this.severity = s; } },
  TextEdit: { replace: (r, t) => ({ range: r, newText: t }) },
  languages: {
    createDiagnosticCollection: () => ({ set: () => {}, delete: () => {}, clear: () => {}, dispose: () => {} }),
    registerDefinitionProvider: () => ({ dispose() {} }),
    registerDeclarationProvider: () => ({ dispose() {} }),
    registerImplementationProvider: () => ({ dispose() {} }),
    registerReferenceProvider: () => ({ dispose() {} }),
    registerHoverProvider: () => ({ dispose() {} }),
    registerDocumentSymbolProvider: () => ({ dispose() {} }),
    registerWorkspaceSymbolProvider: () => ({ dispose() {} }),
    registerDocumentHighlightProvider: () => ({ dispose() {} }),
    registerRenameProvider: () => ({ dispose() {} }),
    registerCompletionItemProvider: () => ({ dispose() {} }),
    registerSignatureHelpProvider: () => ({ dispose() {} }),
    registerCodeLensProvider: () => ({ dispose() {} }),
    registerFoldingRangeProvider: () => ({ dispose() {} }),
    registerDocumentFormattingEditProvider: () => ({ dispose() {} })
  },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: tmpRoot } }],
    textDocuments: [],
    getConfiguration: () => ({
      get: (k, d) => {
        if (k === 'yosysPath') return REAL_YOSYS;
        if (k === 'enableExternalLsp') return false;
        return d;
      },
      inspect: (k) => ({ key: k, defaultValue: '', globalValue: k === 'yosysPath' ? REAL_YOSYS : undefined }),
      update: async () => {}
    }),
    asRelativePath: (p) => path.relative(tmpRoot, p),
    openTextDocument: async (uri) => ({ uri, lineCount: 1, getText: () => '', lineAt: () => ({ text: '' }) }),
    onDidOpenTextDocument: () => ({ dispose() {} }),
    onDidChangeTextDocument: () => ({ dispose() {} }),
    onDidSaveTextDocument: () => ({ dispose() {} }),
    onDidCloseTextDocument: () => ({ dispose() {} }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
    createFileSystemWatcher: () => ({ onDidCreate: () => {}, onDidDelete: () => {}, dispose() {} })
  },
  window: {
    activeTextEditor: null,
    createTextEditorDecorationType: () => ({ dispose() {} }),
    createTreeView: () => ({ dispose() {} }),
    registerWebviewViewProvider: () => ({ dispose() {} }),
    createOutputChannel: () => ({ appendLine: () => {}, clear: () => {}, show: () => {}, dispose: () => {} }),
    showTextDocument: async () => ({}),
    showOpenDialog: async () => openDialogResult,
    showQuickPick: async () => undefined,
    showInputBox: async () => undefined,
    onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    createWebviewPanel: () => ({
      title: '',
      viewColumn: -2,
      reveal: () => {},
      onDidDispose: (fn) => { webviewDisposeCb = fn; },
      webview: {
        html: '',
        cspSource: 'vscode-webview:',
        asWebviewUri: (u) => u.fsPath,
        postMessage: (m) => webviewMessages.push(m),
        onDidReceiveMessage: (fn) => { webviewOnMessage = fn; }
      }
    }),
    createStatusBarItem: () => ({ text: '', tooltip: '', command: '', show() {}, hide() {}, dispose() {} }),
    showWarningMessage: async () => undefined,
    showErrorMessage: (m) => { errors.push(m); },
    showInformationMessage: () => {}
  },
  extensions: { getExtension: () => undefined },
  commands: {
    registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
    executeCommand: async () => {}
  }
};

const origLoad = Module._load;
Module._load = function (req) {
  if (req === 'vscode') return mockVscode;
  return origLoad.apply(this, arguments);
};

const extension = require('../src/extension');
const { mergeExtraVhdlFiles } = require('../src/yosysRunner');
const { ArtifactCache } = require('../src/artifactCache');
const toolPaths = require('../src/toolPaths');

const ctx = {
  subscriptions: [],
  extensionUri: { fsPath: EXT_ROOT },
  globalStorageUri: { fsPath: tmpStorage },
  globalState: { get: () => true, update: async () => {} }
};
extension.activate(ctx);

test.after(() => {
  if (webviewDisposeCb) webviewDisposeCb();
  extension.deactivate();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.rmSync(tmpStorage, { recursive: true, force: true });
});

test('getWebviewHtml includes Regenerate button next to Reload button', () => {
  const html = extension.getWebviewHtml(ctx, {
    cspSource: 'vscode-webview:',
    asWebviewUri: (u) => u.fsPath
  });
  assert.ok(html.includes('id="btnReload"'), 'toolbar should preserve #btnReload');
  assert.ok(html.includes('id="btnRegenerate"'), 'toolbar should include #btnRegenerate');
  assert.ok(html.includes('>Regenerate</button>'), 'button label should be Regenerate');
});

test('mergeExtraVhdlFiles merges work-library VHDL files in dependency order and excludes unrelated testbenches', () => {
  const dirA = path.join(tmpRoot, 'vhdl_merge_a');
  const dirB = path.join(tmpRoot, 'vhdl_merge_b');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });

  const top = path.join(dirA, 'my_top.vhd');
  const pkg = path.join(dirB, 'types_pkg.vhd');
  const sub = path.join(dirB, 'sub_unit.vhd');
  const otherTb = path.join(dirB, 'tb_other.vhd');
  for (const f of [top, pkg, sub, otherTb]) fs.writeFileSync(f, '-- stub\n', 'utf8');

  const merged = mergeExtraVhdlFiles([top], [sub, pkg, otherTb, top], top);
  assert.equal(merged.length, 3, 'should deduplicate and exclude unrelated testbench');
  assert.equal(merged[0], path.resolve(pkg), 'package should be ranked first');
  assert.ok(merged.includes(path.resolve(top)));
  assert.ok(merged.includes(path.resolve(sub)));
  assert.ok(!merged.includes(path.resolve(otherTb)), 'unrelated testbench should be excluded');

  // If the target itself is a testbench, it must remain included
  const mergedTbTarget = mergeExtraVhdlFiles([otherTb], [pkg], otherTb);
  assert.ok(mergedTbTarget.includes(path.resolve(otherTb)));
  assert.ok(mergedTbTarget.includes(path.resolve(pkg)));
});

test('Regenerate button clears persistent disk cache and re-elaborates fresh with live Yosys', async (t) => {
  if (!REAL_YOSYS) {
    t.skip('Yosys binary not installed');
    return;
  }

  const svDir = path.join(tmpRoot, 'sv_cache_test');
  fs.mkdirSync(svDir, { recursive: true });
  const adderFile = path.join(svDir, 'adder_top.sv');
  fs.writeFileSync(adderFile, [
    'module adder_top (',
    '  input  logic [7:0] a,',
    '  input  logic [7:0] b,',
    '  output logic [7:0] sum',
    ');',
    '  assign sum = a + b;',
    'endmodule'
  ].join('\n'), 'utf8');

  // Seed persistent disk ArtifactCache with a poisoned/stale schematic graph
  const toolchain = {
    ...toolPaths.resolveToolchain({ 'rtlStudio.yosysPath': REAL_YOSYS }),
    yosys: REAL_YOSYS
  };
  const { DEFAULT_LANGUAGE_STANDARDS } = require('../src/languageStandards');
  const cacheKey = extension.computeSchematicCacheKey({
    targetFile: adderFile,
    modName: 'adder_top',
    standards: DEFAULT_LANGUAGE_STANDARDS,
    toolArgs: extension.getToolArgs(),
    toolchain,
    extraVhdlFiles: [],
    searchFiles: []
  });

  const diskCache = new ArtifactCache({ cacheDir: path.join(tmpStorage, 'artifact-cache') });
  diskCache.set(cacheKey, {
    moduleName: 'adder_top',
    projectRoot: svDir,
    topPorts: [{ id: 'p:a', name: 'a', direction: 'input', width: 8 }],
    blocks: [{ id: 'b:stale', name: 'STALE_CACHED_BLOCK', displayName: 'STALE_CACHED_BLOCK', type: 'stale', symbolKind: 'logic' }],
    nets: []
  });

  // 1. Opening normally hits the seeded disk cache
  webviewMessages.length = 0;
  await extension.loadAndRenderModule(ctx, adderFile, 'adder_top', 'reset');
  const firstRender = [...webviewMessages].reverse().find(m => m.type === 'renderGraph');
  assert.ok(firstRender, 'initial load should post renderGraph');
  assert.ok(
    firstRender.graph.blocks.some(b => b.name === 'STALE_CACHED_BLOCK'),
    'initial load should serve the seeded disk cache entry'
  );

  // 2. Clicking Regenerate clears in-memory + disk caches and runs real Yosys
  webviewMessages.length = 0;
  assert.ok(typeof webviewOnMessage === 'function', 'webview message handler should be registered');
  await webviewOnMessage({ type: 'regenerate' });

  const regenRender = [...webviewMessages].reverse().find(m => m.type === 'renderGraph');
  assert.ok(regenRender, 'regenerate should post a fresh renderGraph');
  assert.equal(regenRender.graph.moduleName, 'adder_top');
  assert.ok(
    !regenRender.graph.blocks.some(b => b.name === 'STALE_CACHED_BLOCK'),
    'stale cached block must be gone after Regenerate'
  );
  assert.deepEqual(
    regenRender.graph.topPorts.map(p => p.name).sort(),
    ['a', 'b', 'sum'],
    'live Yosys elaboration should produce real topPorts a, b, sum'
  );
  assert.ok(
    regenRender.graph.blocks.some(b => b.symbolKind === 'arith' || /add/i.test(b.type || '')),
    'live Yosys elaboration should produce an adder cell'
  );
});

test('Regenerate recovers from a missing-file Yosys error after adding the file to the work library (SystemVerilog)', async (t) => {
  if (!REAL_YOSYS) {
    t.skip('Yosys binary not installed');
    return;
  }

  const rtlDir = path.join(tmpRoot, 'sv_work_rtl');
  const extLibDir = path.join(tmpRoot, 'sv_work_ext_lib');
  fs.mkdirSync(rtlDir, { recursive: true });
  fs.mkdirSync(extLibDir, { recursive: true });

  const pkgFile = path.join(extLibDir, 'ext_consts_pkg.sv');
  fs.writeFileSync(pkgFile, [
    'package ext_consts_pkg;',
    '  localparam int DATA_W = 8;',
    'endpackage'
  ].join('\n'), 'utf8');

  const topFile = path.join(rtlDir, 'top_pkg_user.sv');
  fs.writeFileSync(topFile, [
    'module top_pkg_user (',
    '  input  logic [ext_consts_pkg::DATA_W-1:0] din,',
    '  output logic [ext_consts_pkg::DATA_W-1:0] dout',
    ');',
    '  assign dout = ~din;',
    'endmodule'
  ].join('\n'), 'utf8');

  // Reset panel state so currentGraph starts null
  if (webviewDisposeCb) webviewDisposeCb();
  webviewMessages.length = 0;

  // 1. First elaboration fails because ext_consts_pkg.sv is not in rtlDir or work library
  await assert.rejects(
    () => extension.loadAndRenderModule(ctx, topFile, 'top_pkg_user', 'reset'),
    /ext_consts_pkg|elaborat|slang|yosys|error/i,
    'elaboration should fail when package is missing from work library'
  );
  const errMsg = [...webviewMessages].reverse().find(m => m.type === 'error');
  assert.ok(errMsg, 'webview should receive an error message');

  // 2. User adds ext_consts_pkg.sv to the 'work' library
  openDialogResult = [mockVscode.Uri.file(pkgFile)];
  await commands.get('rtlStudio.addFilesToLibrary')({ libraryName: 'work' });

  // 3. User clicks Regenerate while on the error screen (currentGraph is still null)
  webviewMessages.length = 0;
  await webviewOnMessage({ type: 'regenerate' });

  const okRender = [...webviewMessages].reverse().find(m => m.type === 'renderGraph');
  assert.ok(okRender, 'Regenerate after updating work library should succeed and post renderGraph');
  assert.equal(okRender.graph.moduleName, 'top_pkg_user');
  assert.deepEqual(
    okRender.graph.topPorts.map(p => p.name).sort(),
    ['din', 'dout'],
    'regenerated schematic should have real ports din and dout'
  );
  assert.equal(okRender.graph.topPorts.find(p => p.name === 'din').width, 8);
});

test('Regenerate recovers from a missing-file GHDL error after adding the VHDL package to the work library', async (t) => {
  if (!REAL_YOSYS) {
    t.skip('Yosys binary not installed');
    return;
  }

  const rtlDir = path.join(tmpRoot, 'vhdl_work_rtl');
  const extLibDir = path.join(tmpRoot, 'vhdl_work_ext_lib');
  fs.mkdirSync(rtlDir, { recursive: true });
  fs.mkdirSync(extLibDir, { recursive: true });

  const pkgFile = path.join(extLibDir, 'ext_vhdl_pkg.vhd');
  fs.writeFileSync(pkgFile, [
    'library ieee;',
    'use ieee.std_logic_1164.all;',
    'package ext_vhdl_pkg is',
    '  constant W_DATA : integer := 8;',
    'end package ext_vhdl_pkg;'
  ].join('\n'), 'utf8');

  const topFile = path.join(rtlDir, 'vhdl_pkg_top.vhd');
  fs.writeFileSync(topFile, [
    'library ieee;',
    'use ieee.std_logic_1164.all;',
    'use work.ext_vhdl_pkg.all;',
    'entity vhdl_pkg_top is',
    '  port (',
    '    din  : in  std_logic_vector(W_DATA-1 downto 0);',
    '    dout : out std_logic_vector(W_DATA-1 downto 0)',
    '  );',
    'end entity vhdl_pkg_top;',
    'architecture rtl of vhdl_pkg_top is',
    'begin',
    '  dout <= not din;',
    'end architecture rtl;'
  ].join('\n'), 'utf8');

  // Reset panel state so currentGraph starts null
  if (webviewDisposeCb) webviewDisposeCb();
  webviewMessages.length = 0;

  // 1. First elaboration fails because ext_vhdl_pkg.vhd is not in rtlDir or work library
  await assert.rejects(
    () => extension.loadAndRenderModule(ctx, topFile, 'vhdl_pkg_top', 'reset'),
    /ext_vhdl_pkg|ghdl|yosys|error/i,
    'VHDL elaboration should fail when package is missing from work library'
  );
  const errMsg = [...webviewMessages].reverse().find(m => m.type === 'error');
  assert.ok(errMsg, 'webview should receive an error message for missing VHDL package');

  // 2. User adds ext_vhdl_pkg.vhd to the 'work' library
  openDialogResult = [mockVscode.Uri.file(pkgFile)];
  await commands.get('rtlStudio.addFilesToLibrary')({ libraryName: 'work' });

  // 3. User clicks Regenerate while on the error screen
  webviewMessages.length = 0;
  await webviewOnMessage({ type: 'regenerate' });

  const okRender = [...webviewMessages].reverse().find(m => m.type === 'renderGraph');
  assert.ok(okRender, 'Regenerate after adding VHDL package to work library should succeed');
  assert.equal(okRender.graph.moduleName.toLowerCase(), 'vhdl_pkg_top');
  assert.deepEqual(
    okRender.graph.topPorts.map(p => p.name.toLowerCase()).sort(),
    ['din', 'dout']
  );
});
