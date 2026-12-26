'use strict';
/**
 * Real file-change tracking for delivery cards.
 *
 * We snapshot size+mtime of the project tree before a producing turn and again
 * after it. This is deliberately simple and honest: it detects changes that
 * happened on disk, it does not claim to know *why* a file changed.
 *
 * What is skipped: version-control internals, dependency trees, tool caches,
 * and editor metadata. Those produce thousands of noise entries and are never
 * the deliverable.
 *
 * What is NOT skipped: `build`, `dist`, `out`, `target`. It is tempting — but
 * in a project whose own source lives in `build/` (this app is one), skipping
 * that name silently reports "no changes" for a real edit. A false empty
 * delivery card is worse than a few generated files in the list.
 *
 * Some agents litter the working directory with their own scratch dirs the
 * moment they start (ZCode creates `.v2c/plugin_root`, `.video_agent/plugin_root`
 * and `out/` before the model has done anything). Those are the agent's own
 * bookkeeping, not the user's deliverable, so they are skipped by name. The
 * test is deliberately narrow: a top-level `out/` written by the user's build
 * still shows up, because only the agent's dotted plugin dirs are listed.
 */
const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'bower_components', '.pnpm-store',
  'coverage', '.nyc_output', '.next', '.nuxt', '.svelte-kit', '.angular',
  '__pycache__', '.venv', 'venv', '.tox', '.idea', '.vscode', '.DS_Store',
  '.cache', '.turbo', '.parcel-cache', '.gradle', '.mypy_cache', '.pytest_cache',
  '.terraform', 'Pods', '.bundle', '.dart_tool', '.expo', '.yarn',
  // Agent runtimes' own scratch space (ZCode / video-agent plugins).
  '.v2c', '.video_agent',
  // Attachments copied into the project by the composer are inputs, not
  // delivery output; they must not appear as "new files" in the run diff.
  '.biteam',
]);

// Inside a build output directory, these subpaths are always generated noise.
const SKIP_UNDER = ['.next/', '.nuxt/'];

const MAX_FILES = 30000;

function snapshot(root) {
  const map = new Map();
  if (!root) return map;
  let count = 0;

  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const ent of entries) {
      if (count > MAX_FILES) return;
      const name = ent.name;
      const childRel = rel ? rel + '/' + name : name;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        walk(path.join(dir, name), childRel);
      } else if (ent.isFile()) {
        if (name === '.DS_Store') continue;
        if (SKIP_UNDER.some((p) => childRel.startsWith(p))) continue;
        const full = path.join(dir, name);
        let st;
        try { st = fs.statSync(full); } catch (_) { continue; }
        map.set(childRel, { size: st.size, mtime: Math.floor(st.mtimeMs) });
        count++;
      }
    }
  };

  walk(root, '');
  return map;
}

function compare(before, after) {
  const added = [];
  const modified = [];
  const deleted = [];

  for (const [rel, meta] of after) {
    const prev = before.get(rel);
    if (!prev) added.push({ path: rel, size: meta.size });
    else if (prev.size !== meta.size || prev.mtime !== meta.mtime) {
      modified.push({ path: rel, size: meta.size, delta: meta.size - prev.size });
    }
  }
  for (const [rel, meta] of before) {
    if (!after.has(rel)) deleted.push({ path: rel, size: meta.size });
  }

  const sortByPath = (a, b) => a.path.localeCompare(b.path);
  added.sort(sortByPath); modified.sort(sortByPath); deleted.sort(sortByPath);

  return {
    added, modified, deleted,
    total: added.length + modified.length + deleted.length,
  };
}

module.exports = { snapshot, compare };
