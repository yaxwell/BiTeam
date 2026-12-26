#!/usr/bin/env node
'use strict';
/**
 * Deterministic tests for build/vendor-opencode.js argument handling.
 *
 * CI and the release workflow invoke the script as
 * `node build/vendor-opencode.js --all --version 1.19.6` (space separated).
 * Regression: the old parser only understood `--version=1.19.6`, returned
 * `true` for the space form and asked the npm registry for `/true` → HTTP 404.
 *
 * Runs offline; nothing is downloaded.
 *
 *   node build/vendortest.js
 */
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const V = require(path.join(ROOT, 'build', 'vendor-opencode.js'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 160) : ''));
}

function runCli(args) {
  return spawnSync(process.execPath, [path.join(ROOT, 'build', 'vendor-opencode.js')].concat(args), {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000,
  });
}

(async () => {
  /* ---- parseArg: flags, = form, and space-separated values ---- */
  check('parseArg: --version=1.19.6',
    V.parseArg(['--version=1.19.6'], 'version', '') === '1.19.6');
  check('parseArg: --version 1.19.6 (space separated)',
    V.parseArg(['--version', '1.19.6'], 'version', '') === '1.19.6');
  check('parseArg: --all before --version stays a boolean flag',
    V.parseArg(['--all', '--version', '1.19.6'], 'all', false) === true);
  check('parseArg: --force at end of argv is true',
    V.parseArg(['--version', '1.19.6', '--force'], 'force', false) === true);
  check('parseArg: --force followed by another flag',
    V.parseArg(['--force', '--all'], 'force', false) === true);
  check('parseArg: missing flag returns fallback',
    V.parseArg([], 'version', '') === '');

  /* ---- readVersion: validates the version before any registry lookup ---- */
  check('readVersion: space form', V.readVersion(['--version', '1.19.6']) === '1.19.6');
  check('readVersion: equals form', V.readVersion(['--version=1.19.6']) === '1.19.6');
  check('readVersion: absent is empty', V.readVersion([]) === '');
  const throws = (fn) => { try { fn(); return false; } catch (_) { return true; } };
  check('readVersion: bare --version rejected (never queries /true)',
    throws(() => V.readVersion(['--version'])));
  check('readVersion: garbage rejected', throws(() => V.readVersion(['--version', 'true'])));

  /* ---- selectTargets: --all, --platform, default host ---- */
  const keys = (list) => list.map((t) => t.key).join(',');
  check('selectTargets: --all selects all three targets',
    keys(V.selectTargets(['--all', '--version', '1.19.6'])) ===
      'darwin-arm64,darwin-x64,win32-x64');
  check('selectTargets: --platform win32-x64 --version 1.19.6',
    keys(V.selectTargets(['--platform', 'win32-x64', '--version', '1.19.6'])) === 'win32-x64');
  check('selectTargets: --platform=darwin-x64',
    keys(V.selectTargets(['--platform=darwin-x64'])) === 'darwin-x64');
  check('selectTargets: unknown platform selects nothing',
    V.selectTargets(['--platform', 'plan9-mips']).length === 0);

  /* ---- CLI exits cleanly on bad arguments, offline ---- */
  const bare = runCli(['--version']);
  check('CLI: bare --version exits non-zero with a clear message',
    bare.status === 1 && /--version/.test(bare.stderr) && !/registry|HTTP/i.test(bare.stderr),
    (bare.stderr || '').trim());
  const badPlatform = runCli(['--platform', 'plan9-mips', '--version', '1.19.6']);
  check('CLI: unsupported target exits non-zero before downloading',
    badPlatform.status === 1 && /unsupported target/.test(badPlatform.stderr),
    (badPlatform.stderr || '').trim());

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\nVendor tests: ' + passed + '/' + results.length + ' passed' +
    (failed ? ', ' + failed + ' failed' : ''));
  if (failed) process.exitCode = 1;
})().catch((err) => {
  console.error(err && err.stack || err);
  process.exitCode = 1;
});
