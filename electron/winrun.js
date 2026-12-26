'use strict';
/**
 * Start a Windows `.cmd`/`.bat` CLI without putting user text on cmd.exe's
 * command line.
 *
 * WHY THIS EXISTS
 * ---------------
 * Node's `spawn(..., { shell: true })` on Windows re-joins the command and its
 * arguments into one string and lets cmd.exe parse it. A prompt containing
 * `&`, `|`, `"`, `%VAR%` or a newline can therefore turn into a second command,
 * or simply make the CLI receive the wrong bytes. That is unacceptable for a
 * chat box: the prompt is user-controlled.
 *
 * The wrapper below keeps the PowerShell script constant and sends the real
 * argv through a private JSON file read by PowerShell. This keeps the prompt
 * out of the command line we build. Batch files still receive `%*` as text, so
 * a shim that re-expands it is not fully safe; `nodeShim()` recognises the
 * common npm/pnpm/yarn wrapper and launches the Node script directly instead.
 * Anything else falls back to the PowerShell wrapper, with that residual limit.
 * The file lives in a fresh 0700 temp directory, is deleted when the child
 * exits, and never contains credentials (only the argv the caller built).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const BATCH_RE = /\.(cmd|bat)$/i;

function isBatchFile(file) {
  return BATCH_RE.test(String(file || ''));
}

/**
 * npm/pnpm/yarn install a `.cmd` shim that re-expands `%*` inside cmd.exe.
 * Even if PowerShell quotes our arguments correctly, cmd's `%*` substitution
 * parses them again, so an embedded `"` plus `&` can still turn into a second
 * command. Those shims hide a plain Node script, and running that script with
 * node directly keeps every argument in a real argv array.
 *
 * Returns `{ jsFile, nodeExe }` only when the shim is recognisably a Node
 * wrapper and the target file exists; anything else falls back to the
 * PowerShell path.
 */
function nodeShim(file) {
  let text;
  try {
    if (fs.statSync(file).size > 64 * 1024) return null;
    text = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
  if (!/%\*/.test(text) || !/node(?:\.exe)?/i.test(text)) return null;
  const dir = path.dirname(file);
  const re = /"([^"\r\n]*?\.(?:js|mjs|cjs))"/gi;
  let m;
  while ((m = re.exec(text))) {
    if (!/%~?dp0%?/i.test(m[1])) continue;
    // A function replacer keeps `$&`/`$'` in a real install path literal
    // instead of letting String.replace treat them as replacement patterns.
    let raw = m[1].replace(/%~?dp0%?/gi, () => dir).replace(/[\\/]+/g, path.sep);
    let jsFile;
    try {
      jsFile = path.normalize(raw);
      if (!fs.statSync(jsFile).isFile()) continue;
    } catch (_) {
      continue;
    }
    const localNode = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    let nodeExe = 'node';
    try {
      if (fs.statSync(localNode).isFile()) nodeExe = localNode;
    } catch (_) { /* use PATH */ }
    return { jsFile, nodeExe };
  }
  return null;
}

/** Absolute Windows PowerShell path, with a PATH fallback for unusual images. */
function powershellPath(env) {
  const e = env || process.env;
  const root = e.SystemRoot || e.windir || 'C:\\Windows';
  const absolute = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    if (fs.statSync(absolute).isFile()) return absolute;
  } catch (_) { /* fall through to PATH */ }
  return 'powershell.exe';
}

/**
 * Build a safe launcher for a batch file. Exported for deterministic tests;
 * callers normally use `prepare()`.
 */
function wrapBatch(file, args, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-argv-'));
  const argvFile = path.join(dir, 'argv-' + crypto.randomBytes(8).toString('hex') + '.json');
  const payload = { file: String(file), args: (args || []).map((a) => String(a)) };
  fs.writeFileSync(argvFile, JSON.stringify(payload), { mode: 0o600, encoding: 'utf8' });

  // The script is fixed text. User data is only in the JSON file and in the
  // child environment, never in this command string. Encoding setup and the
  // JSON load are best-effort/fenced so a host without a console, or a corrupt
  // handoff file, still reports a normal error instead of dying silently.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding } catch { $null = $null }",
    '$code = 1',
    'try {',
    '  $job = Get-Content -LiteralPath $env:BITEAM_ARGV_FILE -Raw -Encoding UTF8 | ConvertFrom-Json',
    '  $argv = @($job.args)',
    '  & $job.file @argv',
    '  $code = $LASTEXITCODE',
    '} catch {',
    '  [Console]::Error.WriteLine($_.Exception.Message)',
    '  $code = 1',
    '}',
    'exit $code',
  ].join('; ');

  const childEnv = Object.assign({}, env || process.env, { BITEAM_ARGV_FILE: argvFile });
  let cleaned = false;
  return {
    cmd: powershellPath(env),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    env: childEnv,
    shell: false,
    wrapped: true,
    argvFile,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    },
  };
}

/**
 * Build the launcher for a batch file: prefer the Node script behind a
 * standard shim, otherwise the PowerShell argv-file wrapper.
 */
function prepareBatch(file, args, env) {
  const shim = nodeShim(file);
  if (shim) {
    return {
      cmd: shim.nodeExe,
      args: [shim.jsFile].concat((args || []).map((a) => String(a))),
      env: env || process.env,
      shell: false,
      wrapped: false,
      viaShim: true,
      viaPowerShell: false,
      cleanup() {},
    };
  }
  const launch = wrapBatch(file, args, env);
  launch.viaShim = false;
  launch.viaPowerShell = true;
  return launch;
}

/**
 * Return the command, arguments and environment to spawn. On non-Windows, or
 * for a real executable, this is a no-op and `shell` is always false.
 */
function prepare(file, args, env) {
  if (process.platform !== 'win32' || !isBatchFile(file)) {
    return { cmd: file, args: (args || []).slice(), env: env || process.env, shell: false, wrapped: false, viaShim: false, viaPowerShell: false, cleanup() {} };
  }
  return prepareBatch(file, args, env);
}

module.exports = {
  isBatchFile, nodeShim, wrapBatch, prepareBatch, prepare, powershellPath, BATCH_RE,
};
