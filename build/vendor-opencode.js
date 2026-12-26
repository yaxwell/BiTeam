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

function parseArg(argv, name, fallback) {
  const flag = '--' + name;
  const i = argv.findIndex((a) => a === flag || a.startsWith(flag + '='));
  if (i === -1) return fallback;
  const hit = argv[i];
  const eq = hit.indexOf('=');
  if (eq !== -1) return hit.slice(eq + 1);
  // Accept both `--name value` (as used by CI/release workflows) and bare
  // boolean flags like `--all` / `--force`.
  const next = argv[i + 1];
  return (typeof next === 'string' && next && !next.startsWith('-')) ? next : true;
}

const ALL = [
  { key: 'darwin-arm64', file: 'opencode' },
  { key: 'darwin-x64', file: 'opencode' },
  { key: 'win32-x64', file: 'opencode.exe' },
];

const HOST = process.platform + '-' + process.arch;

function selectTargets(argv) {
  if (parseArg(argv, 'all', false)) return ALL;
  const platform = parseArg(argv, 'platform', '');
  if (typeof platform === 'string' && platform.trim()) {
    const keys = platform.split(',').map((s) => s.trim()).filter(Boolean);
    return ALL.filter((t) => keys.includes(t.key));
  }
  return ALL.filter((t) => t.key === HOST);
}

function readVersion(argv) {
  const raw = parseArg(argv, 'version', '');
  if (raw === true) throw new Error('--version 需要一个版本号，例如 --version 1.19.6');
  const version = typeof raw === 'string' ? raw.trim() : '';
  if (version && !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('无效的 --version：' + version);
  }
  return version;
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

async function main(argv) {
  const version = readVersion(argv);
  const targets = selectTargets(argv);
  if (!targets.length) {
    const platform = parseArg(argv, 'platform', '');
    console.error('unsupported target: ' + (typeof platform === 'string' && platform.trim() ? platform.trim() : HOST));
    process.exit(1);
  }

  const local = localCopy();
  if (local) console.log('本机已有 opencode：' + local);

  for (const t of targets) {
    const dir = path.join(ROOT, 'vendor', 'opencode', t.key);
    const dest = path.join(dir, t.file);
    fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(dest) && !parseArg(argv, 'force', false)) {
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
    console.log('  ' + t.key + '  ' + (st.size / 1048576).toFixed(2) + ' MB  sha256 ' + sha256(dest).slice(0, 16));
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => {
    console.error('失败：' + (err && err.message || err));
    process.exit(1);
  });
}

module.exports = { parseArg, selectTargets, readVersion, sha256, ALL };
