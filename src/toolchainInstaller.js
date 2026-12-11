'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const vscode = require('vscode');

/**
 * Check whether a yosys binary (either an explicit path or 'yosys' on PATH) is runnable.
 */
function checkYosysAvailable(yosysPath) {
  return new Promise((resolve) => {
    const bin = (yosysPath || 'yosys').trim();
    if (!bin) {
      resolve(false);
      return;
    }
    const isExplicit = path.isAbsolute(bin) || bin.includes(path.sep) || bin.includes('/');
    if (isExplicit && !fs.existsSync(bin)) {
      resolve(false);
      return;
    }
    execFile(bin, ['-V'], { timeout: 5000 }, (err) => {
      resolve(!err);
    });
  });
}

/**
 * Given a user-selected file or folder (e.g. oss-cad-suite/, oss-cad-suite/bin/, or .../yosys),
 * resolve the yosys executable path if present.
 */
function resolveYosysFromUserSelection(selectedPath) {
  if (!selectedPath) return null;
  const exeName = process.platform === 'win32' ? 'yosys.exe' : 'yosys';
  const resolved = path.resolve(selectedPath);
  if (!fs.existsSync(resolved)) return null;

  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    return resolved;
  }

  const candidates = [
    path.join(resolved, 'bin', exeName),
    path.join(resolved, exeName),
    path.join(resolved, 'oss-cad-suite', 'bin', exeName)
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return c;
    }
  }
  return null;
}

/**
 * Save rtlSchematic.yosysPath in VS Code configuration.
 */
async function saveYosysPath(yosysPath) {
  const cfg = vscode.workspace.getConfiguration('rtlSchematic');
  if (typeof cfg.update === 'function') {
    const target = (vscode.ConfigurationTarget && vscode.ConfigurationTarget.Global) || 1;
    await cfg.update('yosysPath', yosysPath, target);
  }
}

/**
 * Run scripts/install-deps.sh (macOS/Linux) or scripts/install-deps.ps1 (Windows)
 * with live progress and Output channel logging, then configure rtlSchematic.yosysPath.
 */
async function runAutomatedInstaller(context, { logger, onConfigured } = {}) {
  const extRoot = context && context.extensionUri ? context.extensionUri.fsPath : path.resolve(__dirname, '..');
  const isWin = process.platform === 'win32';
  const scriptPath = path.join(extRoot, 'scripts', isWin ? 'install-deps.ps1' : 'install-deps.sh');

  if (!fs.existsSync(scriptPath)) {
    vscode.window.showErrorMessage(`Installer script not found: ${scriptPath}`);
    return null;
  }

  const cmd = isWin ? 'powershell' : 'bash';
  const args = isWin
    ? ['-ExecutionPolicy', 'Bypass', '-File', scriptPath]
    : [scriptPath];

  if (logger) {
    logger.cmd(cmd, args, extRoot);
    logger.show(true);
  }

  const runInstall = (progress, token) => new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: extRoot });
    let stdoutBuf = '';
    let stderrBuf = '';
    let discoveredYosys = null;

    const handleLines = (chunk, isErr) => {
      const text = chunk.toString();
      if (isErr) stderrBuf += text;
      else stdoutBuf += text;

      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (logger) logger.raw(line);
        if (line.startsWith('RTL_STUDIO_YOSYS_PATH=')) {
          discoveredYosys = line.slice('RTL_STUDIO_YOSYS_PATH='.length).trim();
        } else if (progress && line.startsWith('[RTL Studio]')) {
          progress.report({ message: line.replace('[RTL Studio]', '').trim() });
        }
      }
    };

    child.stdout.on('data', (d) => handleLines(d, false));
    child.stderr.on('data', (d) => handleLines(d, true));

    if (token && typeof token.onCancellationRequested === 'function') {
      token.onCancellationRequested(() => {
        try { child.kill(); } catch (_) {}
        reject(new Error('Dependency installation cancelled by user.'));
      });
    }

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0 && discoveredYosys) {
        resolve(discoveredYosys);
      } else if (code === 0) {
        reject(new Error('Installer finished but did not report RTL_STUDIO_YOSYS_PATH.'));
      } else {
        reject(new Error(`Installer exited with code ${code}. See Output → RTL Studio for details.`));
      }
    });
  });

  try {
    const installedYosys = typeof vscode.window.withProgress === 'function'
      ? await vscode.window.withProgress(
          {
            location: (vscode.ProgressLocation && vscode.ProgressLocation.Notification) || 15,
            title: 'RTL Studio: Installing OSS CAD Suite dependencies…',
            cancellable: true
          },
          runInstall
        )
      : await runInstall(null, null);

    await saveYosysPath(installedYosys);
    if (logger) logger.info(`Configured rtlSchematic.yosysPath = ${installedYosys}`);
    if (onConfigured) await onConfigured(installedYosys);
    vscode.window.showInformationMessage(`RTL Studio dependencies installed and configured: ${installedYosys}`);
    return installedYosys;
  } catch (err) {
    if (logger) logger.error(err.message);
    vscode.window.showErrorMessage(`RTL Studio dependency installation failed: ${err.message}`);
    return null;
  }
}

/**
 * Prompt the user to locate an existing yosys / oss-cad-suite installation.
 */
async function promptLocateExisting({ logger, onConfigured } = {}) {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: 'Select yosys binary or oss-cad-suite folder'
  });
  if (!picked || !picked[0]) return null;

  const resolved = resolveYosysFromUserSelection(picked[0].fsPath);
  if (!resolved || !(await checkYosysAvailable(resolved))) {
    vscode.window.showErrorMessage(
      `Could not find a runnable yosys binary in "${picked[0].fsPath}". Select the oss-cad-suite folder or bin/yosys executable.`
    );
    return null;
  }

  await saveYosysPath(resolved);
  if (logger) logger.info(`Configured existing yosysPath = ${resolved}`);
  if (onConfigured) await onConfigured(resolved);
  vscode.window.showInformationMessage(`RTL Studio toolchain configured: ${resolved}`);
  return resolved;
}

/**
 * On startup (or via rtlStudio.setupToolchain), check whether OSS CAD Suite is available.
 * If missing, ask the user whether to install dependencies automatically or point to an existing install.
 */
async function promptToolchainSetupIfNeeded(context, { getYosysPath, logger, onConfigured, forcePrompt = false } = {}) {
  const current = getYosysPath ? getYosysPath() : 'yosys';
  const ok = await checkYosysAvailable(current);
  if (ok && !forcePrompt) {
    return { status: 'already_configured', yosysPath: current };
  }

  const dismissed = context && context.globalState && context.globalState.get('rtlStudio.toolchainPromptDismissed');
  if (!forcePrompt && dismissed) {
    return { status: 'dismissed' };
  }

  const message = ok
    ? `RTL Studio toolchain is configured (${current}). Reinstall OSS CAD Suite or point to a different location?`
    : 'RTL Studio requires OSS CAD Suite (yosys, slang, dot, ghdl) for schematics and real-time linting. Install dependencies automatically or locate an existing installation?';

  const choice = await vscode.window.showInformationMessage(
    message,
    'Install Dependencies',
    'Locate Existing...',
    'Later'
  );

  if (choice === 'Install Dependencies') {
    if (context && context.globalState) {
      await context.globalState.update('rtlStudio.toolchainPromptDismissed', false);
    }
    const yosysPath = await runAutomatedInstaller(context, { logger, onConfigured });
    return { status: yosysPath ? 'installed' : 'failed', yosysPath };
  }

  if (choice === 'Locate Existing...') {
    if (context && context.globalState) {
      await context.globalState.update('rtlStudio.toolchainPromptDismissed', false);
    }
    const yosysPath = await promptLocateExisting({ logger, onConfigured });
    return { status: yosysPath ? 'located' : 'cancelled', yosysPath };
  }

  if (choice === 'Later' && context && context.globalState) {
    await context.globalState.update('rtlStudio.toolchainPromptDismissed', true);
  }
  return { status: 'dismissed' };
}

module.exports = {
  checkYosysAvailable,
  resolveYosysFromUserSelection,
  runAutomatedInstaller,
  promptLocateExisting,
  promptToolchainSetupIfNeeded
};
