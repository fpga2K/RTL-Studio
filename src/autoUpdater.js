'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');
const vscode = require('vscode');

const GITHUB_REPO = 'fpga2K/RTL-Studio';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const USER_AGENT = 'RTL-Studio-Updater';

/**
 * Compare two semver strings (e.g. "0.8.3" vs "0.8.2", with optional leading "v").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
function compareSemver(a, b) {
  const parse = (s) => String(s || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map(n => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function getLocalVersion(context) {
  try {
    const extRoot = context && context.extensionUri ? context.extensionUri.fsPath : path.resolve(__dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch (_) {
    return '0.0.0';
  }
}

function httpsRequest(url, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/vnd.github+json'
        },
        timeout: 12000
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(httpsRequest(nextUrl, maxRedirects - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
          return;
        }
        resolve(res);
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Timeout fetching ${url}`));
    });
    req.on('error', reject);
  });
}

async function httpsGetJson(url) {
  const res = await httpsRequest(url);
  return new Promise((resolve, reject) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { body += c; });
    res.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
    res.on('error', reject);
  });
}

async function httpsDownloadFile(url, destPath) {
  const res = await httpsRequest(url);
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destPath);
    res.pipe(out);
    out.on('finish', () => out.close(() => resolve(destPath)));
    out.on('error', (err) => {
      try { fs.unlinkSync(destPath); } catch (_) {}
      reject(err);
    });
    res.on('error', (err) => {
      try { fs.unlinkSync(destPath); } catch (_) {}
      reject(err);
    });
  });
}

/**
 * Fetch the latest RTL Studio version from GitHub Releases first, falling back to
 * main branch package.json if no Release has been published yet.
 */
async function fetchLatestReleaseInfo() {
  try {
    const rel = await httpsGetJson(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`);
    const version = String(rel.tag_name || '').replace(/^v/i, '').trim();
    if (version) {
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const vsixAsset = assets.find(a => a && typeof a.name === 'string' && a.name.endsWith('.vsix'));
      return {
        version,
        vsixUrl: vsixAsset ? vsixAsset.browser_download_url : null,
        tarballUrl: `https://github.com/${GITHUB_REPO}/archive/refs/heads/main.tar.gz`,
        releaseUrl: rel.html_url || `https://github.com/${GITHUB_REPO}/releases`,
        source: 'release'
      };
    }
  } catch (_) {
    // Fall back to raw package.json on main
  }

  const pkg = await httpsGetJson(`https://raw.githubusercontent.com/${GITHUB_REPO}/main/package.json`);
  const version = String(pkg.version || '').trim();
  if (!version) {
    throw new Error('Could not determine latest RTL Studio version from GitHub.');
  }
  return {
    version,
    vsixUrl: null,
    tarballUrl: `https://github.com/${GITHUB_REPO}/archive/refs/heads/main.tar.gz`,
    releaseUrl: `https://github.com/${GITHUB_REPO}/blob/main/CHANGELOG.md`,
    source: 'main'
  };
}

function execAsync(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: 60000 }, (err, stdout, stderr) => {
      if (err) {
        const msg = ((stderr || '') + '\n' + (stdout || '') || err.message).trim();
        return reject(new Error(msg));
      }
      resolve(stdout);
    });
  });
}

/**
 * Download (or build from main tarball if no Release VSIX is attached yet) and install
 * the new VSIX into VS Code via workbench.extensions.installExtension.
 */
async function downloadAndInstallUpdate(info, { logger } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl_studio_update_'));
  let vsixPath = null;

  const doInstall = async (progress) => {
    if (info.vsixUrl) {
      if (progress) progress.report({ message: `Downloading rtl-studio-${info.version}.vsix…` });
      if (logger) logger.info(`Downloading update VSIX from ${info.vsixUrl}`);
      vsixPath = path.join(tmpDir, `rtl-studio-${info.version}.vsix`);
      await httpsDownloadFile(info.vsixUrl, vsixPath);
    } else {
      if (progress) progress.report({ message: 'Downloading latest source from GitHub…' });
      const tarPath = path.join(tmpDir, 'rtl-studio-main.tar.gz');
      if (logger) logger.info(`Downloading update archive from ${info.tarballUrl}`);
      await httpsDownloadFile(info.tarballUrl, tarPath);

      if (progress) progress.report({ message: 'Extracting and packaging VSIX…' });
      await execAsync('tar', ['-xzf', tarPath, '-C', tmpDir], tmpDir);
      const extracted = fs.readdirSync(tmpDir)
        .map(d => path.join(tmpDir, d))
        .find(p => fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, 'build_vsix.py')));
      if (!extracted) {
        throw new Error('Downloaded archive did not contain build_vsix.py.');
      }
      const py = process.platform === 'win32' ? 'python' : 'python3';
      await execAsync(py, ['build_vsix.py'], extracted);
      const built = fs.readdirSync(extracted).find(f => f.endsWith('.vsix'));
      if (!built) {
        throw new Error('build_vsix.py did not produce a .vsix file.');
      }
      vsixPath = path.join(extracted, built);
    }

    if (progress) progress.report({ message: `Installing RTL Studio v${info.version}…` });
    if (logger) logger.cmd('workbench.extensions.installExtension', [vsixPath], tmpDir);
    await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(vsixPath));
  };

  try {
    if (typeof vscode.window.withProgress === 'function') {
      await vscode.window.withProgress(
        {
          location: (vscode.ProgressLocation && vscode.ProgressLocation.Notification) || 15,
          title: `RTL Studio: Updating to v${info.version}…`,
          cancellable: false
        },
        doInstall
      );
    } else {
      await doInstall(null);
    }

    if (logger) logger.info(`Installed RTL Studio v${info.version} successfully.`);
    const reloadChoice = await vscode.window.showInformationMessage(
      `RTL Studio v${info.version} has been installed. Reload VS Code to activate the update?`,
      'Reload Window',
      'Later'
    );
    if (reloadChoice === 'Reload Window') {
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
    }
    return true;
  } catch (err) {
    if (logger) logger.error(`RTL Studio auto-update failed: ${err.message}`);
    vscode.window.showErrorMessage(`RTL Studio update failed: ${err.message}`);
    return false;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

/**
 * Check GitHub for a newer RTL Studio version (throttled to once per 24h unless force=true).
 */
async function checkForUpdates(context, { logger, force = false, fetchFn, installFn } = {}) {
  const localVersion = getLocalVersion(context);
  const state = context && context.globalState;

  if (!force && state && typeof state.get === 'function') {
    const lastCheck = state.get('rtlStudio.lastUpdateCheck', 0);
    if (Date.now() - lastCheck < CHECK_INTERVAL_MS) {
      return { status: 'throttled', localVersion };
    }
  }

  let latest;
  try {
    latest = await (fetchFn || fetchLatestReleaseInfo)();
    if (state && typeof state.update === 'function') {
      await state.update('rtlStudio.lastUpdateCheck', Date.now());
    }
  } catch (err) {
    if (logger) logger.warn(`Update check skipped: ${err.message}`);
    if (force) {
      vscode.window.showWarningMessage(`Could not check GitHub for updates: ${err.message}`);
    }
    return { status: 'error', localVersion, error: err.message };
  }

  if (compareSemver(latest.version, localVersion) <= 0) {
    if (force) {
      vscode.window.showInformationMessage(`RTL Studio v${localVersion} is up to date.`);
    }
    return { status: 'up_to_date', localVersion, remoteVersion: latest.version };
  }

  if (!force && state && typeof state.get === 'function') {
    const skipped = state.get('rtlStudio.skippedVersion', '');
    if (skipped === latest.version) {
      return { status: 'skipped', localVersion, remoteVersion: latest.version };
    }
  }

  if (logger) logger.info(`Update available: RTL Studio v${latest.version} (installed: v${localVersion})`);

  const choice = await vscode.window.showInformationMessage(
    `RTL Studio v${latest.version} is available (installed: v${localVersion}).`,
    'Update Now',
    'Release Notes',
    'Skip This Version'
  );

  if (choice === 'Update Now') {
    const ok = await (installFn || downloadAndInstallUpdate)(latest, { logger });
    return { status: ok ? 'updated' : 'install_failed', localVersion, remoteVersion: latest.version };
  }

  if (choice === 'Release Notes') {
    if (vscode.env && typeof vscode.env.openExternal === 'function' && vscode.Uri && typeof vscode.Uri.parse === 'function') {
      await vscode.env.openExternal(vscode.Uri.parse(latest.releaseUrl));
    }
    return { status: 'opened_notes', localVersion, remoteVersion: latest.version };
  }

  if (choice === 'Skip This Version' && state && typeof state.update === 'function') {
    await state.update('rtlStudio.skippedVersion', latest.version);
    return { status: 'skipped', localVersion, remoteVersion: latest.version };
  }

  return { status: 'dismissed', localVersion, remoteVersion: latest.version };
}

module.exports = {
  GITHUB_REPO,
  compareSemver,
  getLocalVersion,
  fetchLatestReleaseInfo,
  downloadAndInstallUpdate,
  checkForUpdates
};
