#!/usr/bin/env node
'use strict';
/**
 * Put the OpenCode binary into vendor/opencode/<platform>-<arch>/ so the
 * packaging scripts can bake it into the app.
 *
 *   node build/vendor-opencode.js                      # host platform only
 *   node build/vendor-opencode.js --all                # all three targets
 *   node build/vendor-opencode.js --platform win32-x64 --version 1.19.6
 *
 * On the host platform an already-installed copy is reused (byte-identical,
 * and it is the exact build the test suite ran against). Other platforms are
 * downloaded from the npm registry and unpacked by electron/npmpkg.js — the
 * same code path the app uses when npm is missing, so this doubles as a test.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const npmpkg = require(path.join(ROOT, 'electron', 'npmpkg'));
const runtime = require(path.join(ROOT, 'electron', 'runtime'));
const agents = require(path.join(ROOT, 'electron', 'agents'));

function arg(name, fallback) {
  const hit = process.argv.find((a) => a === '--' + name || a.startsWith('--' + name + '='));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
}

const ALL = [
  { key: 'darwin-arm64', file: 'opencode' },
  { key: 'darwin-x64', file: 'opencode' },
  { key: 'win32-x64', file: 'opencode.exe' },
];

const HOST = process.platform + '-' + process.arch;
const version = arg('version', '') || '';
const targets = arg('all', false) ? ALL : ALL.filter((t) => t.key === HOST);

if (!targets.length) {
  console.error('unsupported host: ' + HOST);
  process.exit(1);
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function localCopy() {
  const hit = runtime.find('opencode');
  if (!hit) return '';
  // Only trust a copy that actually runs, and only for the host platform.
  const v = agents.detect().find((a) => a.id === 'opencode');
  if (!v || !v.installed) return '';
  return hit.path;
}

(async () => {
  const local = localCopy();
  if (local) console.log('本机已有 opencode：' + local);

  for (const t of targets) {
    const dir = path.join(ROOT, 'vendor', 'opencode', t.key);
    const dest = path.join(dir, t.file);
    fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(dest) && !arg('force', false)) {
      console.log('跳过（已存在）' + t.key + ' ' + (fs.statSync(dest).size / 1048576).toFixed(0) + ' MB');
      continue;
    }

    if (t.key === HOST && local) {
      fs.copyFileSync(local, dest);
      try { fs.chmodSync(dest, 0o755); } catch (_) { /* windows */ }
      console.log('复制本机副本 → ' + dest);
    } else {
      process.stdout.write('下载 ' + t.key + ' …\n');
      await npmpkg.fetchBinary('opencode', dest, {
        platformKey: t.key,
        version: version || undefined,
        onLog: (l) => console.log('  ' + l),
        onProgress: (got, total) => {
          if (!total) return;
          process.stdout.write('\r  ' + Math.floor((got / total) * 100) + '%  ' +
            (got / 1048576).toFixed(1) + '/' + (total / 1048576).toFixed(0) + ' MB');
        },
      });
      process.stdout.write('\n');
    }

    const st = fs.statSync(dest);
    console.log('  ' + t.key + '  ' + (st.size / 1048576).toFixed(1) + ' MB  sha256 ' + sha256(dest).slice(0, 16));
  }
})().catch((err) => {
  console.error('失败：' + (err && err.message || err));
  process.exit(1);
});
