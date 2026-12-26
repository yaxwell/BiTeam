'use strict';
/**
 * Read-only access to the bound project directory, for the preview drawer.
 *
 * Two hard rules:
 *   1. Every path is resolved and checked against the project root — no `..`
 *      escape, no absolute paths, no symlink walk out of the tree.
 *   2. Nothing here writes, executes, or evaluates project content. HTML is
 *      previewed with scripts stripped and network access denied by CSP.
 */
const fs = require('fs');
const path = require('path');

const MAX_TEXT_BYTES = 512 * 1024;      // 512 KB of text is plenty to read
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_INLINE_ASSET = 2 * 1024 * 1024;
const MAX_PREVIEW_TOTAL = 6 * 1024 * 1024;

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
};

const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.js', '.mjs', '.cjs', '.ts', '.tsx',
  '.jsx', '.css', '.scss', '.less', '.html', '.htm', '.xml', '.yml', '.yaml', '.toml',
  '.ini', '.cfg', '.conf', '.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd',
  '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.h', '.cc', '.cpp', '.hpp',
  '.m', '.mm', '.cs', '.php', '.lua', '.sql', '.graphql', '.gql', '.vue', '.svelte', '.astro',
  '.lock', '.log', '.csv', '.tsv', '.diff', '.patch', '.properties', '.plist',
]);

// Dotfiles have no extension as far as path.extname is concerned (".env" -> ""),
// so they need to be recognised by name or they show up as binary.
const DOTFILE_TEXT = new Set([
  '.env', '.gitignore', '.gitattributes', '.gitmodules', '.gitconfig', '.dockerignore',
  '.npmrc', '.yarnrc', '.pnpmfile', '.editorconfig', '.prettierrc', '.prettierignore',
  '.eslintrc', '.eslintignore', '.babelrc', '.nvmrc', '.node-version', '.python-version',
  '.ruby-version', '.tool-versions', '.clang-format', '.mailmap', '.htaccess',
]);

class PreviewError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || 'EPREVIEW';
  }
}

/** Real path of the bound project root (the root itself may be a symlink). */
function realRoot(root) {
  try { return fs.realpathSync(path.resolve(root)); }
  catch (_) { throw new PreviewError('项目目录不存在', 'ENOROOT'); }
}

/** realpath() that tolerates a missing tail (the file may be deleted). */
function realpathLoose(p) {
  try { return fs.realpathSync(p); } catch (_) { /* keep walking up */ }
  const parent = path.dirname(p);
  if (parent === p) return p;
  return path.join(realpathLoose(parent), path.basename(p));
}

function within(base, real) {
  return real === base || real.startsWith(base + path.sep);
}

/**
 * Resolve `rel` inside `root`, refusing anything that escapes it.
 *
 * Containment is checked on the REAL path, not the lexical one: a repo can
 * contain `docs -> /Users/me` or `id_rsa -> /etc/ssh/id_rsa`, and the preview
 * must not become a file reader for it. Out-of-tree links are listed (with
 * `escaped: true`) but never opened.
 */
function resolveSafe(root, rel) {
  if (!root) throw new PreviewError('还没有绑定项目目录', 'ENOROOT');
  const base = realRoot(root);
  const lexical = path.resolve(base, String(rel || '').replace(/^[/\\]+/, ''));
  if (!within(base, lexical)) {
    throw new PreviewError('路径超出项目目录范围', 'EOUTSIDE');
  }
  const real = realpathLoose(lexical);
  if (!within(base, real)) {
    throw new PreviewError('路径通过符号链接指向项目目录之外，已拒绝', 'EOUTSIDE');
  }
  return real;
}

/** Same containment for an absolute path we built ourselves (CSS url(), img). */
function resolveInsideAbs(root, absPath) {
  const base = realRoot(root);
  const real = realpathLoose(absPath);
  if (!within(base, real)) {
    throw new PreviewError('资源通过符号链接指向项目目录之外，已拒绝', 'EOUTSIDE');
  }
  return real;
}

function toRel(root, abs) {
  let base;
  try { base = realRoot(root); } catch (_) { base = path.resolve(root); }
  return path.relative(base, abs).split(path.sep).join('/');
}

function kindOf(abs) {
  const ext = path.extname(abs).toLowerCase();
  if (IMAGE_MIME[ext]) return 'image';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (ext === '.pdf') return 'binary';
  if (TEXT_EXT.has(ext)) return 'text';
  const name = path.basename(abs).toLowerCase();
  if (DOTFILE_TEXT.has(name)) return 'text';
  // `LICENSE-MIT`, `README.zh-CN` and friends: no extension, still text.
  if (/^(readme|license|licence|changelog|authors|contributors|notice)([.\-_].*)?$/.test(name)) return 'text';
  if (['dockerfile', 'makefile', 'gnumakefile', 'procfile', 'gemfile', 'rakefile', 'justfile', 'vagrantfile'].includes(name)) return 'text';
  return 'binary';
}

/** One directory level. Hidden files included but flagged. */
function listDir(root, rel) {
  const abs = resolveSafe(root, rel || '');
  let st;
  try { st = fs.statSync(abs); } catch (_) { throw new PreviewError('目录不存在', 'ENOENT'); }
  if (!st.isDirectory()) throw new PreviewError('不是目录', 'ENOTDIR');

  let entries;
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch (err) {
    throw new PreviewError('无法读取目录：' + (err && err.message), 'EACCES');
  }

  const rows = entries.map((ent) => {
    const childAbs = path.join(abs, ent.name);
    let size = 0;
    let mtime = 0;
    let isDir = ent.isDirectory();
    try {
      const s = fs.statSync(childAbs);
      // A symlink is shown as a link; we never follow it out of the tree.
      if (ent.isSymbolicLink()) {
        const real = fs.realpathSync(childAbs);
        if (!within(realRoot(root), real)) {
          return { name: ent.name, type: 'link', size: 0, mtime: 0, escaped: true };
        }
        isDir = s.isDirectory();
      }
      size = s.size;
      mtime = Math.floor(s.mtimeMs);
    } catch (_) { /* unreadable entry, still list it */ }
    return {
      name: ent.name,
      type: ent.isSymbolicLink() ? 'link' : (isDir ? 'dir' : 'file'),
      size,
      mtime,
      kind: isDir ? 'dir' : kindOf(childAbs),
      hidden: ent.name.startsWith('.'),
    };
  });

  rows.sort((a, b) => {
    if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { rel: toRel(root, abs), parent: toRel(root, path.dirname(abs)) === '.' ? '' : toRel(root, path.dirname(abs)), entries: rows };
}

function readText(root, rel) {
  const abs = resolveSafe(root, rel);
  let st;
  try { st = fs.statSync(abs); } catch (_) { throw new PreviewError('文件不存在', 'ENOENT'); }
  if (st.isDirectory()) throw new PreviewError('这是一个目录', 'EISDIR');
  if (st.size > MAX_TEXT_BYTES) {
    const fd = fs.openSync(abs, 'r');
    try {
      const buf = Buffer.alloc(MAX_TEXT_BYTES);
      const read = fs.readSync(fd, buf, 0, MAX_TEXT_BYTES, 0);
      return {
        ok: true, kind: 'text', rel: toRel(root, abs), size: st.size,
        truncated: true, text: buf.slice(0, read).toString('utf8'),
      };
    } finally { fs.closeSync(fd); }
  }
  const text = fs.readFileSync(abs, 'utf8');
  return { ok: true, kind: 'text', rel: toRel(root, abs), size: st.size, truncated: false, text };
}

function readImage(root, rel) {
  const abs = resolveSafe(root, rel);
  let st;
  try { st = fs.statSync(abs); } catch (_) { throw new PreviewError('文件不存在', 'ENOENT'); }
  if (st.size > MAX_IMAGE_BYTES) throw new PreviewError('图片超过 8MB，不预览', 'ETOOBIG');
  const mime = IMAGE_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  const buf = fs.readFileSync(abs);
  return {
    ok: true, kind: 'image', rel: toRel(root, abs), size: st.size, mime,
    dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64'),
  };
}

function dataUrlFor(abs) {
  const st = fs.statSync(abs);
  if (st.size > MAX_INLINE_ASSET) return null;
  const mime = IMAGE_MIME[path.extname(abs).toLowerCase()];
  if (!mime) return null;
  return 'data:' + mime + ';base64,' + fs.readFileSync(abs).toString('base64');
}

/**
 * Turn a saved .html file into something safe to show in a sandboxed iframe:
 *   - <script> removed entirely (inline and external)
 *   - inline event handlers (onclick=…) stripped
 *   - <link rel=stylesheet> replaced by an inline <style> when the CSS lives
 *     inside the project, otherwise dropped
 *   - <img src="relative"> replaced by a data: URL when inside the project
 *   - <base>, meta refresh, iframes/objects/embeds, srcset, form actions and
 *     CSS @import removed: they are navigation or fetch vectors that survive
 *     naive script stripping
 *   - a CSP meta that denies network and every script source
 * Relative CSS `url(...)` references are inlined too, so a page that looked
 * right on disk still looks right here — without a dev server running.
 */
function buildStaticPreview(root, rel) {
  const abs = resolveSafe(root, rel);
  let st;
  try { st = fs.statSync(abs); } catch (_) { throw new PreviewError('文件不存在', 'ENOENT'); }
  if (st.size > MAX_PREVIEW_TOTAL) throw new PreviewError('页面超过 6MB，不预览', 'ETOOBIG');

  const dir = path.dirname(abs);
  let html = fs.readFileSync(abs, 'utf8');
  const notes = [];
  let budget = MAX_PREVIEW_TOTAL;
  const changed = (before, note) => { if (html.length !== before) notes.push(note); };

  // 1. Drop every script element, including JSON-LD and module scripts.
  let mark = html.length;
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  html = html.replace(/<script\b[^>]*\/?>/gi, '');
  changed(mark, '已移除页面脚本');

  // 2. Strip inline event handlers and javascript: URLs.
  mark = html.length;
  html = html.replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '');
  html = html.replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '');
  html = html.replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '');
  html = html.replace(/javascript:/gi, 'about:blank#');
  changed(mark, '已移除内联事件');

  // 3. Remove navigation / embedding vectors. A sandboxed iframe plus our CSP
  //    already block these, but the file still must not try: belt and braces.
  mark = html.length;
  html = html.replace(/<base\b[^>]*>/gi, '');
  html = html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(refresh|set-cookie)["']?[^>]*>/gi, '');
  const paired = ['iframe', 'object', 'applet', 'frameset', 'template'];
  for (const tag of paired) {
    html = html.replace(new RegExp('<' + tag + '\\b[^>]*>[\\s\\S]*?<\\/' + tag + '\\s*>', 'gi'), '');
    html = html.replace(new RegExp('<' + tag + '\\b[^>]*\\/?>', 'gi'), '');
  }
  html = html.replace(/<(frame|embed|portal|param)\b[^>]*\/?>/gi, '');
  if (html.length !== mark) notes.push('已移除内嵌页面/跳转标签');

  // 4. srcset and form targets: drop the attribute, keep the element.
  mark = html.length;
  html = html.replace(/\ssrcset\s*=\s*"[^"]*"/gi, '');
  html = html.replace(/\ssrcset\s*=\s*'[^']*'/gi, '');
  html = html.replace(/\s(formaction|action)\s*=\s*"[^"]*"/gi, '');
  html = html.replace(/\s(formaction|action)\s*=\s*'[^']*'/gi, '');
  changed(mark, '已移除外部资源候选与表单提交目标');

  // 5. Inline local stylesheets; drop every other <link> (all are fetches).
  html = html.replace(/<link\b([^>]*?)rel\s*=\s*["']?stylesheet["']?([^>]*?)>/gi, (m, a, b) => {
    const attrs = a + ' ' + b;
    const href = (attrs.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!href || /^(https?:)?\/\//i.test(href) || href.startsWith('data:')) {
      notes.push('已跳过外部样式表 ' + (href || '').slice(0, 60));
      return '';
    }
    try {
      const cssAbs = resolveInsideAbs(root, path.resolve(dir, href.split('?')[0].split('#')[0]));
      const cssRaw = fs.readFileSync(cssAbs, 'utf8');
      const css = sanitizeCss(root, path.dirname(cssAbs), cssRaw, () => budget);
      budget -= css.length;
      return '<style>' + css + '</style>';
    } catch (_) {
      notes.push('样式表未找到 ' + href.slice(0, 60));
      return '';
    }
  });
  html = html.replace(/<link\b[^>]*\/?>/gi, '');

  // 6. Inline local images.
  html = html.replace(/<img\b([^>]*?)src\s*=\s*["']([^"']+)["']([^>]*?)>/gi, (m, a, src, b) => {
    if (/^(https?:)?\/\//i.test(src) || src.startsWith('data:')) {
      notes.push('已跳过外部图片 ' + src.slice(0, 60));
      return m.replace(/src\s*=\s*["'][^"']+["']/i, 'src="data:,"');
    }
    try {
      const imgAbs = resolveInsideAbs(root, path.resolve(dir, src.split('?')[0].split('#')[0]));
      const url = dataUrlFor(imgAbs);
      if (!url) return m;
      budget -= url.length;
      return m.replace(src, url);
    } catch (_) { return m.replace(/src\s*=\s*["'][^"']+["']/i, 'src="data:,"'); }
  });

  // 6b. Neutralise remaining off-tree loads: SVG <use>/<image>, media sources,
  //     posters, tracks. CSP would block them too; doing it here keeps the
  //     promise literal and the preview free of broken-resource noise.
  mark = html.length;
  const attrRe = /\s((?:xlink:)?href|src|poster|data)\s*=\s*["']([^"']*)["']/gi;
  html = html.replace(/<(use|image|video|audio|source|track|input|svg|a)\b[^>]*>/gi, (tag) =>
    tag.replace(attrRe, (m, name, val) => {
      const isExternal = /^(https?:)?\/\//i.test(val) || /^data:/i.test(val);
      if (!isExternal && !/^blob:|^file:/i.test(val)) return m;
      return ' ' + name + '="data:,"';
    }));
  changed(mark, '已阻断页面内的外部媒体/资源引用');
  mark = html.length;
  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi, (m, attrs, css) => {
    return '<style' + attrs + '>' + sanitizeCss(root, dir, css, () => budget) + '</style>';
  });
  html = html.replace(/\sstyle\s*=\s*"([^"]*)"/gi, (m, css) => ' style="' + sanitizeCss(root, dir, css, () => budget) + '"');
  html = html.replace(/\sstyle\s*=\s*'([^']*)'/gi, (m, css) => " style='" + sanitizeCss(root, dir, css, () => budget) + "'");
  changed(mark, '已清理内联样式中的外链');

  // 8. Force a policy that forbids scripts and the network.
  const csp = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; " +
    "script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; " +
    "media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; " +
    "form-action 'none'; base-uri 'none'\">";
  // Drop anything before <html> is left alone; the CSP must sit in <head>.
  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head([^>]*)>/i, '<head$1>' + csp);
  else html = csp + html;

  return {
    ok: true, kind: 'html', rel: toRel(root, abs), size: st.size,
    html, notes: Array.from(new Set(notes)),
  };
}

/**
 * Strip CSS constructs that reach outside the document: @import (loads another
 * sheet) and url() pointing at http(s)/protocol-relative/data-with-svg (the
 * last can carry script in some contexts). Local url()s become data: URLs.
 */
function sanitizeCss(root, cssDir, css, takeBudget) {
  let out = String(css);
  // @import "x.css"; / @import url(x.css); / @import layer(x) url(...)
  out = out.replace(/@import\b[^;]*;?/gi, '');
  out = out.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q, ref) => {
    const raw = ref.trim();
    if (/^(https?:)?\/\//i.test(raw)) return 'url("data:,")';
    if (/^data:/i.test(raw)) {
      // Only raster images survive as data:; data:text/html and data:image/svg
      // are script carriers in some engines.
      return /^data:image\/(png|jpe?g|gif|webp|bmp|avif);/i.test(raw) ? m : 'url("data:,")';
    }
    if (raw.startsWith('#')) return m;
    try {
      const abs = resolveInsideAbs(root, path.resolve(cssDir, raw.split('?')[0].split('#')[0]));
      const url = dataUrlFor(abs);
      if (!url) return 'url("data:,")';
      if (takeBudget() - url.length < 0) return 'url("data:,")';
      return 'url("' + url + '")';
    } catch (_) { return 'url("data:,")'; }
  });
  return out;
}

/** Dispatch on file kind. Never throws past this boundary. */
function preview(root, rel) {
  try {
    const abs = resolveSafe(root, rel);
    const kind = kindOf(abs);
    if (kind === 'image') return readImage(root, rel);
    if (kind === 'html') return buildStaticPreview(root, rel);
    if (kind === 'binary') {
      const st = fs.statSync(abs);
      return {
        ok: true, kind: 'binary', rel: toRel(root, abs), size: st.size,
        note: '二进制文件，不在这里预览。可以「在访达中显示」用本机应用打开。',
      };
    }
    return readText(root, rel);
  } catch (err) {
    return { ok: false, error: String(err && err.message || err), code: err && err.code || 'EPREVIEW' };
  }
}

module.exports = {
  resolveSafe, resolveInsideAbs, toRel, listDir, readText, readImage, buildStaticPreview, preview, kindOf,
  PreviewError,
  LIMITS: { MAX_TEXT_BYTES, MAX_IMAGE_BYTES, MAX_PREVIEW_TOTAL },
};
