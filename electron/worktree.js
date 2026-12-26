'use strict';
/**
 * Git worktree isolation for project rooms.
 *
 * A worktree is a real checkout on its own branch, so two rooms can run agents
 * in parallel without writing over each other's files. The user's original
 * checkout is never modified by create/diff/remove; applying a result back is a
 * separate, explicit action.
 *
 * Dirty tracked changes are carried in through `git stash create` (a commit
 * object, not a stash entry, so the user's stash list is untouched). Untracked
 * files are deliberately not copied: silently duplicating them would make the
 * isolation boundary dishonest. Their count is reported so the UI can say so.
 */
const { execFile } = require('child_process');
const { promisify } = require('util');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 32 * 1024 * 1024;
const GIT_TIMEOUT_MS = 45000;
const MAX_PATCH = 8 * 1024 * 1024;

function gitEnv() {
  const env = Object.assign({}, process.env, {
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    LC_ALL: 'C',
  });
  // Never let a test hook or a parent process redirect git to another repo.
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

async function git(cwd, args) {
  try {
    const res = await execFileAsync('git', args, {
      cwd,
      env: gitEnv(),
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
    });
    return { ok: true, stdout: res.stdout || '', stderr: res.stderr || '', code: 0 };
  } catch (err) {
    return {
      ok: false,
      code: err && err.code,
      stdout: String((err && err.stdout) || ''),
      stderr: String((err && err.stderr) || ''),
      error: String((err && err.stderr) || (err && err.message) || err).trim(),
    };
  }
}

function firstLine(s) {
  return String(s || '').trim().split('\n').filter(Boolean)[0] || '';
}

function assertInside(root, target) {
  const base = realOrResolve(root);
  const full = realOrResolve(target);
  if (full === base) return false;
  return full.startsWith(base + path.sep);
}

/** Canonical existing path; falls back to resolve for paths that are gone. */
function realOrResolve(p) {
  try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); }
}

function safeSlug(s) {
  return String(s || 'room').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 24) || 'room';
}

async function repoInfo(dir) {
  const res = await git(dir, ['rev-parse', '--show-toplevel']);
  if (!res.ok) return { ok: false, error: '这个目录不是 Git 仓库，无法创建隔离工作区。' };
  const root = firstLine(res.stdout);
  if (!root) return { ok: false, error: '无法读取 Git 仓库根目录。' };
  return { ok: true, repoRoot: root };
}

async function untrackedFiles(projectDir) {
  const res = await git(projectDir, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (!res.ok) return [];
  return res.stdout.split('\0').filter(Boolean).filter((p) => p !== '.biteam' && !p.startsWith('.biteam/'));
}

async function worktreeList(repoRoot) {
  const res = await git(repoRoot, ['worktree', 'list', '--porcelain']);
  if (!res.ok) return [];
  const out = [];
  let cur = null;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (cur) out.push(cur);
      cur = { path: line.slice('worktree '.length), head: '', branch: '' };
    } else if (cur && line.startsWith('HEAD ')) {
      cur.head = line.slice(5).trim();
    } else if (cur && line.startsWith('branch ')) {
      cur.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    }
  }
  if (cur) out.push(cur);
  return out;
}

async function isRegistered(repoRoot, wtPath) {
  const want = realOrResolve(wtPath);
  const list = await worktreeList(repoRoot);
  return list.some((w) => realOrResolve(w.path) === want);
}

/**
 * Parse `git diff --cached --unified=3` into clickable line records.
 * `old`/`new` line numbers are the real file line numbers, so an annotation on
 * a changed line survives re-rendering and can be mapped back to the worktree.
 */
function parsePatch(patch) {
  const files = [];
  const lines = String(patch || '').split('\n');
  let file = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
      file = {
        path: m ? m[2] : '',
        oldPath: m ? m[1] : '',
        status: 'modified',
        binary: false,
        hunks: [],
      };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (line.startsWith('new file mode ')) { file.status = 'added'; continue; }
    if (line.startsWith('deleted file mode ')) { file.status = 'deleted'; continue; }
    if (line.startsWith('rename from ')) { file.oldPath = line.slice('rename from '.length); file.status = 'renamed'; continue; }
    if (line.startsWith('rename to ')) { file.path = line.slice('rename to '.length); file.status = 'renamed'; continue; }
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      file.binary = true;
      continue;
    }
    if (line.startsWith('--- ')) {
      if (line === '--- /dev/null') file.status = 'added';
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (line === '+++ /dev/null') file.status = 'deleted';
      else file.path = line.slice(4).replace(/^b\//, '');
      continue;
    }
    const hm = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hm) {
      oldNo = Number(hm[1]);
      newNo = Number(hm[3]);
      hunk = {
        header: line,
        section: String(hm[5] || '').trim(),
        oldStart: oldNo,
        newStart: newNo,
        lines: [],
      };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('\\ No newline')) continue;
    const kind = line[0];
    if (kind !== ' ' && kind !== '+' && kind !== '-') continue;
    const text = line.slice(1);
    const rec = { kind, text };
    if (kind === ' ') { rec.oldLine = oldNo++; rec.newLine = newNo++; }
    else if (kind === '+') { rec.newLine = newNo++; }
    else { rec.oldLine = oldNo++; }
    hunk.lines.push(rec);
  }
  return files.filter((f) => f.path);
}

function diffSummary(files) {
  const added = files.filter((f) => f.status === 'added').map((f) => ({ path: f.path }));
  const modified = files.filter((f) => f.status === 'modified' || f.status === 'renamed').map((f) => ({ path: f.path }));
  const deleted = files.filter((f) => f.status === 'deleted').map((f) => ({ path: f.path }));
  return { added, modified, deleted, total: files.length };
}

/**
 * Create an isolated checkout for one room.
 * The branch starts at a temporary commit that includes dirty tracked files.
 */
async function create({ projectDir, roomId, root }) {
  let project = path.resolve(String(projectDir || ''));
  if (!projectDir || !fs.existsSync(project)) return { ok: false, error: '项目目录不存在。' };
  // macOS resolves /tmp to /private/tmp. Comparing the two forms with
  // path.relative would claim the directory is outside its own repository.
  project = realOrResolve(project);
  const info = await repoInfo(project);
  if (!info.ok) return info;
  const repoRoot = realOrResolve(info.repoRoot);
  const rel = path.relative(repoRoot, project);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: '项目目录不在 Git 仓库内。' };
  }
  let baseRoot = path.resolve(String(root || ''));
  try {
    fs.mkdirSync(baseRoot, { recursive: true, mode: 0o700 });
    baseRoot = realOrResolve(baseRoot);
  } catch (err) {
    return { ok: false, error: '无法创建隔离工作区根目录：' + String(err && err.message || err) };
  }
  const headRes = await git(project, ['rev-parse', 'HEAD']);
  if (!headRes.ok) return { ok: false, error: '仓库还没有任何提交，先提交一次再使用隔离工作区。' };
  const head = firstLine(headRes.stdout);
  const stashRes = await git(project, ['stash', 'create', 'biteam: isolated turn baseline']);
  const dirtyCommit = stashRes.ok ? firstLine(stashRes.stdout) : '';
  const base = dirtyCommit || head;
  const stamp = Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
  const slug = safeSlug(roomId);
  const branch = 'biteam/wt/' + slug + '-' + stamp;
  const wtPath = path.join(baseRoot, slug + '-' + stamp);
  if (!assertInside(baseRoot, wtPath)) return { ok: false, error: '隔离工作区路径越界。' };
  const add = await git(repoRoot, ['worktree', 'add', '-b', branch, wtPath, base]);
  if (!add.ok) {
    return { ok: false, error: '创建隔离工作区失败：' + (add.error || 'git worktree add 失败') };
  }
  const workdir = rel ? path.join(wtPath, rel) : wtPath;
  if (!fs.existsSync(workdir)) {
    await remove({ projectDir: project, root: baseRoot, worktree: { path: wtPath, branch, repoRoot } });
    return { ok: false, error: '隔离工作区里找不到项目子目录：' + rel };
  }
  const untracked = await untrackedFiles(project);
  const warning = untracked.length
    ? '主工作区有 ' + untracked.length + ' 个未跟踪文件没有复制进隔离工作区（Git 不跟踪它们）。'
    : '';
  return {
    ok: true,
    worktree: {
      path: wtPath,
      workdir,
      repoRoot,
      projectDir: project,
      branch,
      base,
      head,
      dirtyTracked: !!dirtyCommit,
      untracked: untracked.length,
      warning,
      createdAt: Date.now(),
    },
  };
}

async function status(projectDir, wt) {
  if (!wt || !wt.path) return { ok: false, error: '这个群聊没有隔离工作区。' };
  const project = path.resolve(String(projectDir || wt.projectDir || ''));
  const info = await repoInfo(project);
  if (!info.ok) {
    return {
      ok: true,
      exists: fs.existsSync(wt.path),
      registered: false,
      branch: wt.branch || '',
      dirty: 0,
      warning: '原项目已不是 Git 仓库，无法检查工作区状态。',
    };
  }
  const registered = await isRegistered(info.repoRoot, wt.path);
  if (!registered || !fs.existsSync(wt.path)) {
    return {
      ok: true, exists: false, registered: false,
      branch: wt.branch || '', dirty: 0,
      warning: '工作区目录已被删除或未注册。',
    };
  }
  const st = await git(wt.path, ['status', '--porcelain']);
  const dirty = st.ok ? st.stdout.split('\n').filter(Boolean).length : 0;
  return {
    ok: true, exists: true, registered: true,
    branch: wt.branch || '', dirty,
    workdir: wt.workdir || wt.path,
    base: wt.base || '',
  };
}

/**
 * Stage everything inside the isolated checkout and return a parsed diff.
 * Staging happens only in the temporary worktree; the user's index is untouched.
 */
async function diff(projectDir, wt) {
  if (!wt || !wt.path) return { ok: false, error: '这个群聊没有隔离工作区。' };
  if (!fs.existsSync(wt.path)) return { ok: false, error: '隔离工作区目录已不存在。' };
  const info = await repoInfo(wt.path);
  if (!info.ok) return { ok: false, error: '隔离工作区不是可用的 Git 仓库。' };
  const rel = path.relative(wt.path, wt.workdir || wt.path);
  const spec = rel && !rel.startsWith('..') ? rel : '.';
  const exclude = spec === '.' ? '.biteam' : path.join(spec, '.biteam');
  const add = await git(wt.path, ['add', '-A', '--', spec, ':(exclude)' + exclude]);
  if (!add.ok) return { ok: false, error: '暂存改动失败：' + (add.error || 'git add 失败') };
  const res = await git(wt.path, [
    'diff', '--cached', '--no-color', '--no-ext-diff', '--unified=3', 'HEAD', '--', spec,
  ]);
  if (!res.ok) return { ok: false, error: '读取改动失败：' + (res.error || 'git diff 失败') };
  const patch = res.stdout;
  if (patch.length > MAX_PATCH) {
    return { ok: false, error: '改动补丁超过 ' + Math.round(MAX_PATCH / 1024 / 1024) + 'MB，先在终端里拆分处理。' };
  }
  const files = parsePatch(patch);
  return {
    ok: true,
    files,
    patch,
    summary: diffSummary(files),
    total: files.length,
    workdir: wt.workdir || wt.path,
    truncated: false,
  };
}

async function patchFile(wt) {
  const res = await diff(wt.projectDir, wt);
  if (!res.ok) return res;
  if (!res.patch.trim()) return { ok: true, patch: '', total: 0 };
  return res;
}

/** Apply the isolated result to the user's original checkout, explicitly. */
async function apply(projectDir, wt) {
  if (!wt || !wt.path) return { ok: false, error: '这个群聊没有隔离工作区。' };
  const d = await patchFile(Object.assign({}, wt, { projectDir: wt.projectDir || projectDir }));
  if (!d.ok) return d;
  if (!d.patch.trim()) return { ok: true, applied: 0, total: 0 };
  const info = await repoInfo(projectDir);
  if (!info.ok) return { ok: false, error: info.error };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-apply-'));
  const file = path.join(tmp, 'changes.patch');
  try {
    fs.writeFileSync(file, d.patch, { mode: 0o600 });
    // The user's checkout may have the same uncommitted tracked edits the
    // isolated worktree started from. In that case the patch context matches
    // the working tree but not the index, so a direct apply is the correct
    // first attempt. Three-way is the fallback when the main checkout moved on.
    const direct = await git(info.repoRoot, ['apply', '--check', '--whitespace=nowarn', file]);
    if (direct.ok) {
      const out = await git(info.repoRoot, ['apply', '--whitespace=nowarn', file]);
      if (!out.ok) return { ok: false, error: '应用失败：' + (out.error || 'git apply 失败'), total: d.total };
      return { ok: true, applied: d.total, total: d.total, strategy: 'direct' };
    }
    const check = await git(info.repoRoot, ['apply', '--check', '--3way', '--whitespace=nowarn', file]);
    if (!check.ok) {
      return {
        ok: false,
        error: '无法直接应用回主工作区（可能有冲突或主工作区已改动）：' + (check.error || direct.error || 'git apply --check 失败'),
        total: d.total,
      };
    }
    const out = await git(info.repoRoot, ['apply', '--3way', '--whitespace=nowarn', file]);
    if (!out.ok) return { ok: false, error: '应用失败：' + (out.error || 'git apply 失败'), total: d.total };
    return { ok: true, applied: d.total, total: d.total, strategy: '3way' };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
}

/**
 * Delete a temporary worktree. Refuses anything outside the managed root or
 * equal to the user's project directory; the original checkout is never a
 * candidate.
 */
async function remove({ projectDir, root, worktree: wt }) {
  if (!wt || !wt.path) return { ok: false, error: '没有可删除的隔离工作区。' };
  const baseRoot = realOrResolve(String(root || ''));
  const target = realOrResolve(wt.path);
  const project = projectDir ? realOrResolve(projectDir) : '';
  if (!assertInside(baseRoot, target)) {
    return { ok: false, error: '拒绝删除：工作区不在 BiTeam 管理的隔离目录内。' };
  }
  if (project && target === project) {
    return { ok: false, error: '拒绝删除：这是用户自己的项目目录。' };
  }
  let repoRoot = String(wt.repoRoot || '');
  if (!repoRoot || !fs.existsSync(repoRoot)) {
    const info = await repoInfo(projectDir || wt.projectDir || '');
    repoRoot = info.ok ? info.repoRoot : '';
  }
  let removedByGit = false;
  if (repoRoot && fs.existsSync(target)) {
    const res = await git(repoRoot, ['worktree', 'remove', '--force', target]);
    removedByGit = res.ok;
    if (!res.ok) {
      // A broken worktree can still be removed from disk, but only after the
      // path checks above. Never fall back to `rm -rf` outside our own root.
      try { fs.rmSync(target, { recursive: true, force: true }); } catch (err) {
        return { ok: false, error: '删除工作区失败：' + String(err && err.message || err) };
      }
    }
  } else if (fs.existsSync(target)) {
    try { fs.rmSync(target, { recursive: true, force: true }); } catch (err) {
      return { ok: false, error: '删除工作区目录失败：' + String(err && err.message || err) };
    }
  }
  if (repoRoot && fs.existsSync(repoRoot)) {
    // Only branches this module created may be deleted. A tampered state file
    // must never turn "delete temporary workspace" into `git branch -D main`.
    if (wt.branch && /^biteam\/wt\//.test(String(wt.branch))) {
      await git(repoRoot, ['branch', '-D', wt.branch]);
    }
    await git(repoRoot, ['worktree', 'prune']);
  }
  return { ok: true, removed: true, byGit: removedByGit };
}

module.exports = {
  create, status, diff, apply, remove, parsePatch, repoInfo,
  // exported for deterministic tests
  assertInside, safeSlug,
};
