'use strict';
/**
 * Fetch a binary straight from the npm registry, with no npm installed.
 *
 * WHY THIS EXISTS
 * ---------------
 * The "免费开始" button used to depend on npm. On a machine without npm — or
 * with a root-owned global prefix — that meant a dead end and an EACCES crash
 * the user had to solve themselves. Downloading the platform tarball and
 * unpacking it ourselves removes npm from the critical path entirely.
 *
 * Only two things are used: Node's https and zlib. No shell, no tar binary,
 * no third-party dependency. Everything runs inside the app's own data dir.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const https = require('https');

const REGISTRY = process.env.BITEAM_NPM_REGISTRY || 'https://registry.npmjs.org';

/* ------------------------------------------------------------------ http ---- */

function abortError() {
  const err = new Error('安装已取消');
  err.code = 'ABORT_ERR';
  err.cancelled = true;
  return err;
}

function httpGet(url, opts) {
  const options = opts || {};
  const maxBytes = options.maxBytes || 512 * 1024 * 1024;
  const timeout = options.timeout || 120000;
  const redirects = options.redirects || 0;
  const signal = options.signal;

  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    let settled = false;
    let onAbort = null;
    const cleanup = () => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(v);
    };

    const req = https.get(url, { timeout }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 5) return done(reject, new Error('重定向次数过多'));
        const next = new URL(res.headers.location, url).toString();
        return httpGet(next, Object.assign({}, options, { redirects: redirects + 1 }))
          .then((b) => done(resolve, b), (e) => done(reject, e));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return done(reject, new Error('HTTP ' + res.statusCode + ' ' + url));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) {
          req.destroy();
          return done(reject, new Error('响应体超过上限 ' + maxBytes + ' 字节'));
        }
        chunks.push(c);
        if (options.onProgress) options.onProgress(total, Number(res.headers['content-length']) || 0);
      });
      res.on('end', () => done(resolve, Buffer.concat(chunks)));
      res.on('error', (e) => done(reject, e));
    });

    // Destroying the request also tears down the response socket, so an
    // in-flight 200 MB tarball stops immediately instead of draining first.
    onAbort = () => { try { req.destroy(); } catch (_) { /* already gone */ } done(reject, abortError()); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => { req.destroy(); done(reject, new Error('请求超时（' + timeout + 'ms）')); });
    req.on('error', (e) => done(reject, e));
  });
}

/* ------------------------------------------------------------------- tar ---- */

function cstr(buf) {
  return buf.toString('utf8').replace(/\0[\s\S]*$/, '');
}

/**
 * Minimal ustar reader: regular files only, GNU long names and pax path
 * overrides honoured. Anything else (devices, fifos, hard links) is skipped —
 * npm tarballs never need them, and skipping is the safe default.
 */
function parseTar(buf) {
  const out = [];
  let off = 0;
  let longName = '';

  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) { if (h[i] !== 0) { allZero = false; break; } }
    if (allZero) break;

    const rawName = cstr(h.subarray(0, 100));
    const sizeField = cstr(h.subarray(124, 136)).trim();
    const size = sizeField ? parseInt(sizeField, 8) || 0 : 0;
    const modeField = cstr(h.subarray(100, 108)).trim();
    const mode = modeField ? parseInt(modeField, 8) || 0o644 : 0o644;
    const type = String.fromCharCode(h[156] || 48);
    const prefix = cstr(h.subarray(345, 500));

    const dataStart = off + 512;
    const data = buf.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'L') { longName = cstr(data); continue; }
    if (type === 'x' || type === 'g') {
      if (type === 'x') {
        const m = cstr(data).match(/(?:^|\n)\d+ path=([^\n]*)\n/);
        if (m) longName = m[1];
      }
      continue;
    }
    if (type !== '0' && type !== '\0' && type !== '7') { longName = ''; continue; }

    const name = longName || (prefix ? prefix + '/' + rawName : rawName);
    longName = '';
    if (!name) continue;
    out.push({ name, mode, data });
  }
  return out;
}

/** Extract a .tar.gz into destDir. Returns the list of written relative paths. */
function extractTgz(tgz, destDir, opts) {
  const strip = (opts && opts.strip) || 0;
  const root = path.resolve(destDir);
  const entries = parseTar(zlib.gunzipSync(tgz));
  const written = [];

  for (const e of entries) {
    const parts = e.name.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
    if (strip) parts.splice(0, strip);
    if (!parts.length) continue;
    if (parts.some((p) => p === '..')) continue;      // traversal
    const rel = parts.join('/');
    const abs = path.resolve(root, rel);
    if (abs !== root && abs.indexOf(root + path.sep) !== 0) continue;

    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, e.data);
    try { fs.chmodSync(abs, e.mode & 0o777 || 0o644); } catch (_) { /* best effort */ }
    written.push(rel);
  }
  return written;
}

/* --------------------------------------------------------------- registry ---- */

function platformPackage(base, platformKey) {
  // opencode publishes one optional dependency per platform: opencode-darwin-arm64 …
  const key = platformKey || (process.platform + '-' + process.arch);
  const dash = key.indexOf('-');
  const plat = key.slice(0, dash);
  const arch = key.slice(dash + 1);
  if (plat === 'darwin') return base + '-darwin-' + arch;
  if (plat === 'win32') return base + '-windows-' + arch;
  return base + '-linux-' + arch;
}

async function resolveTarball(pkg, version, opts) {
  const spec = version ? '/' + version : '/latest';
  const body = await httpGet(REGISTRY + '/' + encodeURIComponent(pkg).replace('%40', '@') + spec, {
    timeout: 30000,
    maxBytes: 8 * 1024 * 1024,
    signal: opts && opts.signal,
  });
  let j;
  try { j = JSON.parse(body.toString('utf8')); } catch (_) {
    throw new Error('registry 返回的不是 JSON：' + pkg);
  }
  if (!j.dist || !j.dist.tarball) throw new Error('registry 没有给出 ' + pkg + ' 的下载地址');
  return { tarball: j.dist.tarball, version: j.version || version || '' };
}

/**
 * Download a platform binary package and place the executable at destFile.
 * Progress is reported through onProgress(bytesSoFar, bytesTotal).
 */
async function fetchBinary(base, destFile, opts) {
  const options = opts || {};
  const log = options.onLog || (() => {});
  const key = options.platformKey || (process.platform + '-' + process.arch);
  const pkg = platformPackage(base, key);

  log('查询 registry：' + pkg + (options.version ? '@' + options.version : ''));
  const meta = await resolveTarball(pkg, options.version, { signal: options.signal });
  if (options.signal && options.signal.aborted) throw abortError();
  log('下载 ' + meta.tarball + '（' + meta.version + '）');

  const tgz = await httpGet(meta.tarball, {
    timeout: 600000,
    onProgress: options.onProgress,
    signal: options.signal,
  });
  // The signal may have fired between the last chunk and this line; never
  // install a binary the user just cancelled.
  if (options.signal && options.signal.aborted) throw abortError();
  log('已下载 ' + Math.round(tgz.length / 1024 / 1024) + ' MB，解包中');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-pkg-'));
  try {
    const files = extractTgz(tgz, tmp, { strip: 1 });
    const want = key.indexOf('win32') === 0 ? 'opencode.exe' : 'opencode';
    const hit = files.find((f) => path.basename(f) === want) ||
                files.find((f) => path.basename(f).replace(/\.exe$/i, '') === 'opencode');
    if (!hit) throw new Error('包里没有找到可执行文件（已解出 ' + files.length + ' 个文件）');

    const src = path.join(tmp, hit);
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    const staging = destFile + '.part';
    fs.copyFileSync(src, staging);
    try { fs.chmodSync(staging, 0o755); } catch (_) { /* windows */ }
    fs.renameSync(staging, destFile);
    log('已就位：' + destFile);
    return { ok: true, path: destFile, version: meta.version, bytes: tgz.length };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

module.exports = {
  httpGet, parseTar, extractTgz, resolveTarball, fetchBinary,
  platformPackage, REGISTRY,
};
