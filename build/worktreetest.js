#!/usr/bin/env node
'use strict';
/**
 * Deterministic Git worktree tests. Uses a throwaway repository under the OS
 * temp directory; no network and no user files are touched.
 *
 *   node build/worktreetest.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const wt = require(path.join(ROOT, 'electron', 'worktree'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 220) : ''));
}

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: Object.assign({}, process.env, {
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'BiTeam Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'BiTeam Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    }),
    ...opts,
  });
}

function write(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-wt-test-'));
  const repo = path.join(tmp, 'repo');
  const managed = path.join(tmp, 'managed');
  fs.mkdirSync(repo, { recursive: true });
  try {
    git(repo, ['init', '-q']);
    write(path.join(repo, 'src', 'app.js'), 'function one() {\n  return 1;\n}\n');
    write(path.join(repo, 'README.md'), '# demo\n');
    write(path.join(repo, 'src', 'old.txt'), 'old file\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'initial']);

    // The user has uncommitted tracked work and an untracked note. The worktree
    // must see the tracked state, and must say that the untracked file is absent.
    write(path.join(repo, 'src', 'app.js'), 'function one() {\n  return 2;\n}\n// local edit\n');
    write(path.join(repo, 'notes.txt'), 'scratch\n');

    const created = await wt.create({ projectDir: repo, roomId: 'room one', root: managed });
    check('worktree is created', created.ok === true, JSON.stringify(created).slice(0, 240));
    const w = created.worktree || {};
    check('worktree lives under the managed root', wt.assertInside(managed, w.path) && fs.existsSync(w.path), w.path || '');
    check('branch is namespaced and room-specific', /^biteam\/wt\/room_one-/.test(w.branch || ''), w.branch || '');
    check('dirty tracked changes are carried in', w.dirtyTracked === true, String(w.dirtyTracked));
    check('untracked files are counted, not silently copied',
      w.untracked === 1 && !fs.existsSync(path.join(w.path, 'notes.txt')) && /未跟踪/.test(w.warning || ''),
      w.warning || '');
    check('isolated checkout has the user\'s dirty content',
      fs.readFileSync(path.join(w.workdir, 'src', 'app.js'), 'utf8').includes('local edit'),
      fs.readFileSync(path.join(w.workdir, 'src', 'app.js'), 'utf8').slice(0, 80));
    check('the original checkout is not moved', fs.existsSync(path.join(repo, '.git')) && fs.existsSync(path.join(repo, 'src', 'app.js')));

    // An agent edits the isolated checkout. The main checkout must stay untouched.
    write(path.join(w.workdir, 'src', 'app.js'),
      'function one() {\n  return 3;\n}\n// local edit\n// agent fix\n');
    write(path.join(w.workdir, 'src', 'new.js'), 'export const added = true;\n');
    fs.unlinkSync(path.join(w.workdir, 'src', 'old.txt'));
    check('agent edits do not leak into the main checkout',
      !fs.readFileSync(path.join(repo, 'src', 'app.js'), 'utf8').includes('agent fix')
        && fs.existsSync(path.join(repo, 'src', 'old.txt'))
        && !fs.existsSync(path.join(repo, 'src', 'new.js')));

    const st = await wt.status(repo, w);
    check('status sees the isolated checkout', st.ok && st.exists && st.registered && st.dirty >= 3,
      JSON.stringify(st));

    const d = await wt.diff(repo, w);
    check('diff is produced', d.ok === true && d.total === 3, JSON.stringify(d.summary || d).slice(0, 240));
    const app = (d.files || []).find((f) => f.path === 'src/app.js');
    check('modified file has a parsed hunk with real line numbers',
      !!app && app.hunks.length > 0 && app.hunks[0].lines.some((l) => l.kind === '+' && l.newLine === 2),
      JSON.stringify(app && app.hunks[0]).slice(0, 220));
    const added = (d.files || []).find((f) => f.path === 'src/new.js');
    check('new file is marked added', !!added && added.status === 'added', JSON.stringify(added && added.status));
    const deleted = (d.files || []).find((f) => f.path === 'src/old.txt');
    check('deleted file is marked deleted', !!deleted && deleted.status === 'deleted', JSON.stringify(deleted && deleted.status));

    // Applying is explicit, and writes only to the original checkout.
    const applied = await wt.apply(repo, w);
    check('apply succeeds', applied.ok === true && applied.applied === 3, JSON.stringify(applied).slice(0, 220));
    check('applied result is in the main checkout',
      fs.readFileSync(path.join(repo, 'src', 'app.js'), 'utf8').includes('agent fix')
        && fs.existsSync(path.join(repo, 'src', 'new.js'))
        && !fs.existsSync(path.join(repo, 'src', 'old.txt')));

    // Removal keeps the branch table clean and never touches the project.
    const removed = await wt.remove({ projectDir: repo, root: managed, worktree: w });
    check('worktree is removed', removed.ok === true && !fs.existsSync(w.path), JSON.stringify(removed));
    const branches = git(repo, ['branch', '--list']) || '';
    check('temporary branch is deleted', !branches.includes(w.branch), branches.trim());
    check('main checkout survives removal', fs.existsSync(path.join(repo, 'src', 'app.js')));

    const unsafe = await wt.remove({
      projectDir: repo,
      root: managed,
      worktree: { path: path.join(tmp, 'outside'), branch: '', repoRoot: repo },
    });
    check('removal refuses paths outside the managed root',
      unsafe.ok === false && /拒绝删除/.test(unsafe.error || ''), unsafe.error || '');

    // Two rooms get two independent checkouts.
    const a = await wt.create({ projectDir: repo, roomId: 'a', root: managed });
    const b = await wt.create({ projectDir: repo, roomId: 'b', root: managed });
    check('two rooms get separate worktrees', a.ok && b.ok && a.worktree.path !== b.worktree.path,
      ((a.worktree || {}).path || (a.error || '')) + ' / ' + ((b.worktree || {}).path || (b.error || '')));
    if (a.ok && b.ok) {
      write(path.join(a.worktree.workdir, 'src', 'app.js'), '// only A\n');
      check('one room cannot see the other room\'s edit',
        !fs.readFileSync(path.join(b.worktree.workdir, 'src', 'app.js'), 'utf8').includes('only A'));
      await wt.remove({ projectDir: repo, root: managed, worktree: a.worktree });
      await wt.remove({ projectDir: repo, root: managed, worktree: b.worktree });
    }

    // parsePatch: a new file's added lines map to new numbers, not zero.
    const parsed = wt.parsePatch([
      'diff --git a/x.txt b/x.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/x.txt',
      '@@ -0,0 +1,2 @@',
      '+first',
      '+second',
      '',
    ].join('\n'));
    check('parsePatch maps new-file lines starting at 1',
      parsed.length === 1 && parsed[0].status === 'added'
        && parsed[0].hunks[0].lines[0].newLine === 1
        && parsed[0].hunks[0].lines[1].newLine === 2,
      JSON.stringify(parsed));
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\nWorktree tests: ' + passed + '/' + results.length + ' passed' +
    (failed ? ', ' + failed + ' failed' : ''));
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err && err.stack || err);
  process.exitCode = 1;
});
