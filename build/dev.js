'use strict';
/**
 * Development launcher.
 *
 * Uses an Electron runtime from the local @electron/get cache when available,
 * so `npm start` works without downloading anything. Falls back to a
 * node_modules install if present.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor');

const PINNED = require('../package.json').electronVersion || '';

function findCachedZip(platform, arch) {
  const cacheRoot = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Caches', 'electron')
    : process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'electron', 'Cache')
      : path.join(os.homedir(), '.cache', 'electron');

  if (!fs.existsSync(cacheRoot)) return null;
  const suffix = `-${platform}-${arch}.zip`;
  const hits = [];
  for (const dir of fs.readdirSync(cacheRoot)) {
    const full = path.join(cacheRoot, dir);
    if (!fs.statSync(full).isDirectory()) continue;
    for (const f of fs.readdirSync(full)) {
      if (!f.startsWith('electron-v') || !f.endsWith(suffix)) continue;
      const v = f.match(/electron-v(\d+\.\d+\.\d+)/);
      hits.push({ file: path.join(full, f), version: v ? v[1] : '0' });
    }
  }
  if (!hits.length) return null;
  // Prefer the pinned runtime so every machine builds the same binary.
  const pinned = PINNED && hits.find((h) => h.version === PINNED);
  if (pinned) return pinned;
  hits.sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }));
  return hits[hits.length - 1];
}

function ensureRuntime() {
  const platform = process.platform;
  const arch = process.arch;
  const target = path.join(VENDOR, `electron-${platform}-${arch}`);
  const marker = path.join(target, '.ready');
  if (fs.existsSync(marker)) return target;

  const hit = findCachedZip(platform, arch);
  if (!hit) {
    console.error('No cached Electron runtime found for ' + platform + '-' + arch + '.');
    console.error('Install one with:  npm i -D electron');
    process.exit(1);
  }
  console.log('Extracting Electron ' + hit.version + ' from cache…');
  fs.mkdirSync(target, { recursive: true });
  const r = spawnSync('unzip', ['-q', '-o', hit.file, '-d', target], { stdio: 'inherit' });
  if (r.status !== 0) { console.error('unzip failed'); process.exit(1); }
  if (platform === 'darwin') {
    // zip contains Electron.app at the top level
    const appDir = path.join(target, 'Electron.app');
    if (!fs.existsSync(appDir)) { console.error('unexpected archive layout'); process.exit(1); }
  }
  fs.writeFileSync(marker, hit.version);
  return target;
}

function binaryFor(runtimeDir) {
  if (process.platform === 'darwin') {
    return path.join(runtimeDir, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  }
  if (process.platform === 'win32') return path.join(runtimeDir, 'electron.exe');
  return path.join(runtimeDir, 'electron');
}

const runtime = ensureRuntime();
const bin = binaryFor(runtime);
if (!fs.existsSync(bin)) { console.error('Electron binary missing: ' + bin); process.exit(1); }

const args = [ROOT, ...process.argv.slice(2)];

// Some shells export ELECTRON_RUN_AS_NODE=1, which makes the Electron binary
// behave like plain node (no `electron` module). Always launch as a real app.
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(bin, args, { stdio: 'inherit', env });
child.on('close', (code) => process.exit(code == null ? 0 : code));
