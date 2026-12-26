'use strict';
/**
 * Where executables actually live.
 *
 * THE BUG THIS FIXES
 * ------------------
 * A macOS app launched from Finder inherits a stub PATH:
 *
 *     /usr/bin:/bin:/usr/sbin:/sbin
 *
 * Nothing the user installed through Homebrew, nvm, fnm, volta, asdf, bun or
 * `npm i -g` is on it. The old detection ran `which npm`, so it answered "no
 * npm" on machines that plainly have npm — the user could see it in their own
 * terminal. Worse, the suggested fix (`npm install -g`) then failed with
 * EACCES because the global prefix belongs to root.
 *
 * So: build a real PATH once (login shell + known install roots), and resolve
 * binaries by scanning it directly rather than shelling out to `which`, which
 * would inherit the same stub.
 *
 * Resolution order for any binary:
 *   1. bundled      shipped inside the app (no install needed)
 *   2. app          installed into the app's own data dir by "免费开始"
 *   3. path         found on the augmented PATH
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';

const cfg = {
  packaged: false,
  resourcesPath: process.resourcesPath || '',
  projectRoot: path.join(__dirname, '..'),
  userDataDir: '',
  legacyDir: undefined,
};

let dirsCache = null;
let pathCache = null;

function configure(next) {
  if (!next) return Object.assign({}, cfg);
  if (typeof next.packaged === 'boolean') cfg.packaged = next.packaged;
  if (next.resourcesPath) cfg.resourcesPath = next.resourcesPath;
  if (next.projectRoot) cfg.projectRoot = next.projectRoot;
  if (next.userDataDir) cfg.userDataDir = next.userDataDir;
  // Test hook only: lets the self-test point the legacy lookup at a temp
  // directory instead of the real home directory. Keyed on presence, not on a
  // truthy value, so passing undefined explicitly clears it again.
  if ('legacyDir' in next) cfg.legacyDir = next.legacyDir;
  dirsCache = null;
  pathCache = null;
  pathDiskLoaded = false;
  pathDisk = '';
  pathRefresh = null;
  return Object.assign({}, cfg);
}

function reset() {
  dirsCache = null;
  pathCache = null;
  pathDiskLoaded = false;
  pathDisk = '';
  pathRefresh = null;
}

function platformKey() {
  return process.platform + '-' + process.arch;
}

/** Application data directory (mirrors Electron's userData default). */
function dataDir() {
  if (cfg.userDataDir) return cfg.userDataDir;
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'BiTeam');
  }
  if (IS_WIN) {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'BiTeam');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'BiTeam');
}

/**
 * The app used to be called OmniTeam. Electron derives userData from
 * productName, so on an upgrade the new build looks at a directory that does
 * not exist and the user's rooms appear to be gone. main.js copies the old
 * state file across before the store opens.
 *
 * This must NOT bail out on cfg.userDataDir: main.js always configures
 * userDataDir first, so an early return here would make the whole migration
 * dead code — the exact failure it exists to prevent.
 */
function legacyDataDir() {
  if (cfg.legacyDir !== undefined) return cfg.legacyDir;
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'OmniTeam');
  }
  if (IS_WIN) {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'OmniTeam');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'OmniTeam');
}

/** Directory holding the agent binary that ships with the app. */
function bundledDir() {
  if (cfg.packaged && cfg.resourcesPath) {
    return path.join(cfg.resourcesPath, 'runtime', 'opencode');
  }
  return path.join(cfg.projectRoot, 'vendor', 'opencode', platformKey());
}

/** Directory "免费开始" installs into — always user-writable, never sudo. */
function runtimeDir() {
  return path.join(dataDir(), 'runtime');
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

function isExec(p) {
  if (!isFile(p)) return false;
  if (IS_WIN) return true;
  try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (_) { return false; }
}

function exts() {
  if (!IS_WIN) return [''];
  const pathext = (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean);
  return [''].concat(pathext.map((e) => e.toLowerCase()));
}

function firstIn(dir, bin) {
  for (const ext of exts()) {
    const p = path.join(dir, bin + ext);
    if (isExec(p)) return p;
  }
  return null;
}

/* ------------------------------------------------------------------ PATH ---- */

/**
 * Ask the user's login shell what its PATH is.
 * `-i` matters: rc files are where nvm/fnm/asdf hook in. Output is fenced with
 * markers because an interactive shell may print a banner first.
 *
 * BLOCKING — this is kept for explicit callers only. `searchDirs()` must NOT
 * call it: an interactive zsh with a heavy framework can take seconds, and the
 * old code ran it synchronously inside agent detection, which blocked the
 * Electron main process and made every button in the window appear dead.
 */
function loginPath() {
  if (IS_WIN) return '';
  const home = os.homedir();
  const shells = [process.env.SHELL, '/bin/zsh', '/bin/bash', '/bin/sh'].filter(Boolean);
  const seen = new Set();
  for (const sh of shells) {
    if (seen.has(sh) || !fs.existsSync(sh)) continue;
    seen.add(sh);
    let r;
    try {
      r = spawnSync(sh, ['-ilc', 'printf "__OTPATH__%s__OTEND__" "$PATH"'], {
        encoding: 'utf8',
        timeout: 8000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: Object.assign({}, process.env, {
          DISABLE_AUTO_UPDATE: 'true',
          HOMEBREW_NO_AUTO_UPDATE: '1',
          ZSH_TMUX_AUTOSTART: 'false',
        }),
      });
    } catch (_) {
      continue;
    }
    const m = String(r.stdout || '').match(/__OTPATH__([\s\S]*?)__OTEND__/);
    if (m && m[1].trim()) return m[1].trim();
  }
  return '';
}

/* -------------------------------------------------- PATH cache (non-blocking) */

const PATH_CACHE_FILE = 'runtime-path.json';
let pathDiskLoaded = false;
let pathDisk = '';
let pathRefresh = null;

function pathCacheFile() {
  return path.join(dataDir(), PATH_CACHE_FILE);
}

/**
 * Last known login-shell PATH, read from disk. Cheap (one small file) so it can
 * run on the first detection without spawning a shell.
 */
function cachedLoginPath() {
  if (pathDiskLoaded) return pathDisk;
  pathDiskLoaded = true;
  try {
    const j = JSON.parse(fs.readFileSync(pathCacheFile(), 'utf8'));
    if (j && typeof j.path === 'string') pathDisk = j.path;
  } catch (_) { /* first run or unreadable: keep '' */ }
  return pathDisk;
}

function loginShellEnv() {
  return Object.assign({}, process.env, {
    DISABLE_AUTO_UPDATE: 'true',
    HOMEBREW_NO_AUTO_UPDATE: '1',
    ZSH_TMUX_AUTOSTART: 'false',
  });
}

/** Async version of loginPath(); one shell at a time, all failures resolve ''. */
function loginPathAsync() {
  if (IS_WIN) return Promise.resolve('');
  const shells = [process.env.SHELL, '/bin/zsh', '/bin/bash', '/bin/sh'].filter(Boolean);
  const seen = new Set();
  const tryNext = (i) => {
    if (i >= shells.length) return Promise.resolve('');
    const sh = shells[i];
    if (seen.has(sh) || !fs.existsSync(sh)) return tryNext(i + 1);
    seen.add(sh);
    return new Promise((resolve) => {
      execFile(sh, ['-ilc', 'printf "__OTPATH__%s__OTEND__" "$PATH"'], {
        encoding: 'utf8',
        timeout: 6000,
        maxBuffer: 1024 * 1024,
        env: loginShellEnv(),
      }, (err, stdout) => {
        const m = String(stdout || '').match(/__OTPATH__([\s\S]*?)__OTEND__/);
        if (!err && m && m[1].trim()) resolve(m[1].trim());
        else resolve(tryNext(i + 1));
      });
    });
  };
  return tryNext(0);
}

/**
 * Resolve the login-shell PATH off the main thread's critical path and cache it
 * for the next launch. Idempotent: repeated calls share one promise.
 */
function refreshLoginPath() {
  if (IS_WIN) return Promise.resolve('');
  if (pathRefresh) return pathRefresh;
  pathRefresh = loginPathAsync().then((lp) => {
    if (lp && lp !== pathDisk) {
      pathDisk = lp;
      pathDiskLoaded = true;
      try {
        fs.mkdirSync(dataDir(), { recursive: true });
        fs.writeFileSync(pathCacheFile(), JSON.stringify({ path: lp, ts: Date.now() }) + '\n', { mode: 0o600 });
      } catch (_) { /* cache is an optimisation, never a requirement */ }
    }
    // The child PATH must be rebuilt with the new directories included.
    dirsCache = null;
    pathCache = null;
    return lp;
  }).catch(() => '');
  return pathRefresh;
}

function cmpVer(a, b) {
  const pa = a.split(/[.\-+]/);
  const pb = b.split(/[.\-+]/);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = parseInt(pa[i], 10);
    const y = parseInt(pb[i], 10);
    if (isNaN(x) || isNaN(y)) {
      const s = String(pa[i] || '').localeCompare(String(pb[i] || ''));
      if (s) return s;
    } else if (x !== y) return x - y;
  }
  return 0;
}

/** nvm keeps one bin dir per installed node version; newest first. */
function nvmDirs() {
  const base = path.join(os.homedir(), '.nvm', 'versions', 'node');
  try {
    return fs.readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort(cmpVer)
      .reverse()
      .map((v) => path.join(base, v, 'bin'));
  } catch (_) {
    return [];
  }
}

function homeDirs() {
  const h = os.homedir();
  return [
    path.join(h, '.local', 'bin'),
    path.join(h, '.npm-global', 'bin'),
    path.join(h, '.volta', 'bin'),
    path.join(h, '.bun', 'bin'),
    path.join(h, '.cargo', 'bin'),
    path.join(h, '.asdf', 'shims'),
    path.join(h, '.fnm', 'aliases', 'default', 'bin'),
    path.join(h, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    path.join(h, 'n', 'bin'),
    path.join(h, '.opencode', 'bin'),
    path.join(h, '.deno', 'bin'),
  ];
}

function winDirs() {
  const h = os.homedir();
  const out = [];
  if (process.env.APPDATA) out.push(path.join(process.env.APPDATA, 'npm'));
  if (process.env.LOCALAPPDATA) {
    out.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs'));
    out.push(path.join(process.env.LOCALAPPDATA, 'Volta', 'bin'));
    out.push(path.join(process.env.LOCALAPPDATA, 'fnm', 'aliases', 'default', 'bin'));
  }
  if (process.env.ProgramFiles) out.push(path.join(process.env.ProgramFiles, 'nodejs'));
  if (process.env['ProgramFiles(x86)']) out.push(path.join(process.env['ProgramFiles(x86)'], 'nodejs'));
  out.push(path.join(h, '.bun', 'bin'), path.join(h, 'scoop', 'shims'));
  return out;
}

function systemDirs() {
  if (IS_WIN) {
    return [
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'),
      process.env.SystemRoot || 'C:\\Windows',
    ];
  }
  if (process.platform === 'darwin') {
    return ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/local/sbin',
      '/opt/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  }
  return ['/usr/local/bin', '/usr/bin', '/bin', '/usr/local/sbin', '/usr/sbin', '/sbin', '/snap/bin'];
}

/** Ordered, de-duplicated search path. Login shell first: it reflects intent. */
function searchDirs() {
  if (dirsCache) return dirsCache;
  const ordered = [];
  const push = (d) => {
    if (!d) return;
    const norm = path.resolve(d);
    if (ordered.indexOf(norm) === -1) ordered.push(norm);
  };

  // Cached only — spawning the login shell here blocked the main process (and
  // with it every IPC call) for seconds on machines with heavy shell rc files.
  // refreshLoginPath() fills this in, asynchronously, right after startup.
  const lp = cachedLoginPath();
  if (lp) lp.split(IS_WIN ? ';' : ':').forEach(push);
  String(process.env.PATH || '').split(IS_WIN ? ';' : ':').forEach(push);

  if (IS_WIN) winDirs().forEach(push);
  else homeDirs().concat(nvmDirs()).forEach(push);

  systemDirs().forEach(push);
  dirsCache = ordered;
  return ordered;
}

/** PATH string for child processes — the fix for spawn() with a stub PATH. */
function pathEnv() {
  if (pathCache) return pathCache;
  pathCache = searchDirs().join(IS_WIN ? ';' : ':');
  return pathCache;
}

/* ------------------------------------------------------------------ find ---- */

/**
 * Locate a binary. Returns { path, source } or null.
 * `source` is what the UI shows, so the user knows why something is available.
 */
function find(bin) {
  if (!bin) return null;

  const bundled = firstIn(bundledDir(), bin);
  if (bundled) return { path: bundled, source: 'bundled' };

  const appBins = [path.join(runtimeDir(), 'bin'), path.join(runtimeDir(), 'node_modules', '.bin')];
  for (const d of appBins) {
    const p = firstIn(d, bin);
    if (p) return { path: p, source: 'app' };
  }

  for (const d of searchDirs()) {
    const p = firstIn(d, bin);
    if (p) return { path: p, source: 'path' };
  }
  return null;
}

/** True when the agent binary that ships with this build is present and runnable. */
function hasBundled(bin) {
  return !!firstIn(bundledDir(), bin);
}

function summary() {
  return {
    platform: platformKey(),
    packaged: cfg.packaged,
    dataDir: dataDir(),
    bundledDir: bundledDir(),
    runtimeDir: runtimeDir(),
    bundledOpencode: hasBundled('opencode'),
    pathEntries: searchDirs().length,
    loginPathFound: !!cachedLoginPath().trim(),
    node: (find('node') || {}).path || '',
    npm: (find('npm') || {}).path || '',
  };
}

module.exports = {
  configure, reset, platformKey, dataDir, legacyDataDir, bundledDir, runtimeDir,
  searchDirs, pathEnv, find, hasBundled, summary, loginPath, loginPathAsync,
  cachedLoginPath, refreshLoginPath,
  isExec, isFile, firstIn, cfg,
};
