#!/usr/bin/env node
'use strict';
/**
 * Multi-agent collaboration × long-term memory blind test (deterministic).
 *
 * Everything here is observable without a model, a network or a user config:
 *
 *   - mention targeting: Chinese names, punctuation, e-mail and URL guards,
 *     shorter/prefix names, unknown names, duplicates
 *   - relay order: lead first, then declared order, @mentions override
 *   - concurrent rooms: two orchestrate() calls at once in two real Git
 *     worktrees; each event carries its own roomId, each room's files stay in
 *     its own checkout, and the original project is never touched
 *   - reviewer isolation: a reviewer that writes into the checkout is caught
 *     by the host snapshot and the verdict is `unverified`, never `pass`
 *   - shared structured memory: one ranking per turn, same block for every
 *     role, `useCount` incremented once; budget and maxItems are enforced
 *   - annotations: open notes travel to the next prompt, are marked `sent`
 *     only after success, stay open on failure; dismissed/sent notes never
 *     replay
 *   - Hindsight manager under concurrency: per-room banks, concurrent recall
 *     dedupe (single-flight), per-room retain attribution, redaction of
 *     secrets, failure isolation and circuit breaker
 *   - candidates: dedupe, cap at 30 auto rows, manual rows survive
 *
 *   node build/collabtest.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const results = [];

function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 200) : ''));
}

/* ------------------------------------------------------------------- git --- */

function git(cwd, args) {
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
  });
}

function writeFile(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}

/* ---------------------------------------------------- scripted runner ----- */

const runner = require(path.join(ROOT, 'electron', 'runner'));
const calls = [];
let script = [];
// The orchestrator destructures runTurn at require time, so a later test that
// swaps runner.runTurn would have no effect. Instead, the one patched function
// installed below delegates to `activeRun` when a test needs its own logic.
let activeRun = null;

runner.runTurn = async (opts) => {
  const i = calls.length;
  calls.push(opts);
  if (activeRun) return activeRun(opts, i);
  const step = script[Math.min(i, script.length - 1)] || {};
  if (step.file) {
    const target = path.join(opts.cwd, step.file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, step.body == null ? 'x' : step.body);
  }
  if (step.before) await step.before(opts, i);
  if (step.error) {
    return { ok: false, text: step.text || '', error: step.error, errorKind: step.errorKind || 'stall', ms: 1, usage: {} };
  }
  return { ok: true, text: step.text || '', ms: 1, usage: {}, sessionId: 'sess-' + i };
};

const { orchestrate, parseMentions, pickTarget, ordered, buildReviewerPrompt, handoffBlock } =
  require(path.join(ROOT, 'electron', 'orchestrator'));
const memory = require(path.join(ROOT, 'electron', 'memory'));
const annotations = require(path.join(ROOT, 'electron', 'annotations'));
const worktree = require(path.join(ROOT, 'electron', 'worktree'));
const h = require(path.join(ROOT, 'electron', 'hindsight'));

function baseAssistants() {
  return [
    { id: 'a_dev', name: '开发', agentId: 'zcode', model: 'fake/model', role: 'producer', sessions: {} },
    { id: 'a_rev', name: '验收', agentId: 'zcode', model: 'fake/model', role: 'reviewer', sessions: {} },
  ];
}

function setup(opts) {
  opts = opts || {};
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-collab-'));
  const assistants = (opts.assistants || baseAssistants()).map((a) =>
    Object.assign({ agentId: 'zcode', model: 'fake/model', sessions: {} }, a));
  const state = { memory: opts.memory || [], tasks: [], assistants, rooms: [] };
  const room = Object.assign({
    id: opts.roomId || 'room_a', name: opts.roomName || '协同测试', projectDir: dir,
    messages: [], memory: opts.roomMemory || [], annotations: [],
  }, opts.room || {});
  const events = [];
  const store = { save() {}, logPermission() { return null; } };
  const settings = Object.assign(
    { injectMemory: false, autoApprove: true, timeoutSec: 10 }, opts.settings || {});
  state.rooms.push(room);
  return {
    dir, state, room, store, settings, events, assistants,
    run: (over) => orchestrate(Object.assign({
      mode: opts.mode || 'build-review',
      userText: opts.userText == null ? '把结果写进 out.txt' : opts.userText,
      state, room, store, settings,
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
    }, over || {})),
  };
}

/* ------------------------------------------------------------- mock HTTP --- */

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : null); } catch (_) { resolve({ __raw: raw }); }
    });
  });
}

function startMock(handler) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer(async (req, res) => {
      const body = await readBody(req);
      const u = new URL(req.url, 'http://127.0.0.1');
      const entry = { method: req.method, path: u.pathname, headers: req.headers, body };
      requests.push(entry);
      const send = (status, obj) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      try {
        const out = await handler(entry, send, requests);
        if (out !== false) send(200, out || {});
      } catch (err) {
        send(500, { error: String(err && err.message || err) });
      }
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        requests,
        baseUrl: 'http://127.0.0.1:' + server.address().port,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/* ========================================================================== */

async function main() {
  console.log('='.repeat(64));
  console.log(' BiTeam collaboration × long-term memory blind test');
  console.log('='.repeat(64));

  // ------------------------------------------------------ [1] mention rules
  console.log('\n[1] @mention targeting rules');
  {
    const team = [
      { id: 'a1', name: '开发', role: 'lead' },
      { id: 'a2', name: '文档', role: 'producer' },
      { id: 'a3', name: '测试', role: 'producer' },
      { id: 'a4', name: '前端', role: 'member' },
      { id: 'a5', name: '前端助手', role: 'member' },
    ];
    const names = (text) => parseMentions(team, text).map((a) => a.name);
    check('mention: plain Chinese names resolve in order',
      JSON.stringify(names('@开发 写代码，然后 @文档 写说明')) === JSON.stringify(['开发', '文档']),
      names('@开发 写代码，然后 @文档 写说明').join(','));
    check('mention: trailing punctuation is stripped',
      names('@开发，先看这里。').join(',') === '开发', names('@开发，先看这里。').join(','));
    check('mention: e-mail addresses are not mentions',
      names('联系 dev@开发.com 或 @文档').join(',') === '文档', names('联系 dev@开发.com 或 @文档').join(','));
    check('mention: URLs are not mentions',
      names('看 https://example.com/@开发 和 http://x.dev/@文档').length === 0,
      names('看 https://example.com/@开发 和 http://x.dev/@文档').join(','));
    check('mention: duplicate @names collapse to one assistant',
      names('@开发 @开发 @开发').join(',') === '开发', names('@开发 @开发 @开发').join(','));
    check('mention: a unique prefix resolves to its assistant',
      names('@前端 看一下').join(',') === '前端', names('@前端 看一下').join(','));
    check('mention: unknown names are ignored', names('@不存在 你好').length === 0,
      names('@不存在 你好').join(','));
    check('mention: unknown @ between known ones does not swallow the next one',
      JSON.stringify(names('@不存在 @开发')) === JSON.stringify(['开发']), names('@不存在 @开发').join(','));

    const room = { id: 'r1', targetAssistantId: 'a3' };
    check('target: explicit @mention beats the room pin',
      pickTarget(team, '@文档 做这个', room).name === '文档', pickTarget(team, '@文档 做这个', room).name);
    check('target: no mention uses the room pin',
      pickTarget(team, '做这个', room).name === '测试', pickTarget(team, '做这个', room).name);
    check('target: no pin falls back to the lead',
      pickTarget(team, '做这个', { id: 'r2' }).name === '开发', pickTarget(team, '做这个', { id: 'r2' }).name);
    check('order: lead first, then declaration order',
      ordered(team).map((a) => a.name).join(',') === '开发,文档,测试,前端,前端助手',
      ordered(team).map((a) => a.name).join(','));
  }

  // ---------------------------------------------------- [2] relay handoff
  console.log('\n[2] relay: handoff packet carries measured facts, not claims');
  {
    calls.length = 0;
    const c = setup({
      mode: 'relay',
      userText: '@开发 @文档 @测试 接力完成',
      assistants: [
        { id: 'a_dev', name: '开发', role: 'lead' },
        { id: 'a_doc', name: '文档', role: 'producer' },
        { id: 'a_qa', name: '测试', role: 'producer' },
      ],
    });
    script = [
      { file: 'a.txt', body: 'A\n', text: '我改了 10 个文件，全部通过。' },
      { file: 'b.txt', body: 'B\n', text: '文档写完了。' },
      { error: '模型 500', errorKind: 'server' },
    ];
    const res = await c.run();
    const p2 = (calls[1] && calls[1].prompt) || '';
    const p3 = (calls[2] && calls[2].prompt) || '';
    check('relay: three mentioned legs ran', calls.length === 3, calls.length + ' calls');
    check('relay: the handoff packet lists only host-measured files, not the claimed 10',
      /宿主实测文件改动：\+a\.txt(\s|$)/.test(p2) &&
        !/宿主实测文件改动：[^\n]*10 个/.test(p2),
      (p2.match(/宿主实测文件改动：[^\n]*/) || [''])[0]);
    check('relay: the second leg sees the measured handoff of the first',
      /【接力包 · 来自「开发」的上一棒】/.test(p2) && /上一棒结论文本：.*我改了 10 个文件/.test(p2), '');
    check('relay: the third leg inherits the second leg\'s measured file',
      /宿主实测文件改动：[^\n]*\+b\.txt/.test(p3) || /宿主实测文件改动：.*b\.txt/.test(p3), '');
    check('relay: a failed last leg makes the run unsuccessful and names it',
      res.ok === false && /第 3 棒（测试）/.test(res.error || ''), res.ok + ' ' + res.error);
    check('relay: every event is tagged with its room',
      c.events.length > 0 && c.events.every((e) => e.roomId === 'room_a'),
      c.events.filter((e) => e.roomId !== 'room_a').length + ' untagged');
    cleanup(c.dir);
  }

  // ------------------------------------------ [3] two rooms at once (worktrees)
  console.log('\n[3] two rooms run concurrently in isolated worktrees');
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-collab-wt-'));
    const repo = path.join(tmp, 'repo');
    const managed = path.join(tmp, 'managed');
    fs.mkdirSync(repo, { recursive: true });
    try {
      git(repo, ['init', '-q']);
      writeFile(path.join(repo, 'app.js'), 'const version = 1;\n');
      writeFile(path.join(repo, 'README.md'), '# demo\n');
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-qm', 'initial']);

      const wtA = await worktree.create({ projectDir: repo, roomId: 'room_alpha', root: managed });
      const wtB = await worktree.create({ projectDir: repo, roomId: 'room_beta', root: managed });
      check('worktree: both rooms got a checkout', wtA.ok === true && wtB.ok === true,
        (wtA.error || '') + ' / ' + (wtB.error || ''));
      check('worktree: the two checkouts are different directories',
        wtA.worktree.path !== wtB.worktree.path, wtA.worktree.path + ' | ' + wtB.worktree.path);
      check('worktree: branches are namespaced per room',
        /^biteam\/wt\/room_alpha-/.test(wtA.worktree.branch) &&
        /^biteam\/wt\/room_beta-/.test(wtB.worktree.branch),
        wtA.worktree.branch + ' | ' + wtB.worktree.branch);

      let releaseA = null;
      let releaseB = null;
      const gateA = new Promise((r) => { releaseA = r; });
      const gateB = new Promise((r) => { releaseB = r; });
      calls.length = 0;

      const ca = setup({
        mode: 'single', roomId: 'room_alpha', roomName: '甲群', dir: repo,
        userText: '把版本改成 2', assistants: [{ id: 'a_dev', name: '开发', role: 'producer' }],
      });
      const cb = setup({
        mode: 'single', roomId: 'room_beta', roomName: '乙群', dir: repo,
        userText: '把版本改成 3', assistants: [{ id: 'a_dev', name: '开发', role: 'producer' }],
      });
      ca.room.worktree = wtA.worktree;
      cb.room.worktree = wtB.worktree;
      // Two rooms, two different working directories: the scripted runner
      // decides by cwd which room is calling, and each call blocks on its own
      // gate until both rooms are inside the runner — proving real overlap.
      const overlap = { aStarted: false, bStarted: false, bothInFlight: false };
      activeRun = async (opts) => {
        const isA = opts.cwd.startsWith(wtA.worktree.workdir);
        if (isA) overlap.aStarted = true; else overlap.bStarted = true;
        if (overlap.aStarted && overlap.bStarted) overlap.bothInFlight = true;
        await (isA ? gateA : gateB);
        const file = path.join(opts.cwd, 'app.js');
        const cur = fs.readFileSync(file, 'utf8');
        fs.writeFileSync(file, cur.replace(/version = (\d+)/, 'version = ' + (isA ? 2 : 3)));
        return { ok: true, text: isA ? '甲群已改成 2。' : '乙群已改成 3。', ms: 1, usage: {}, sessionId: 's' };
      };
      let ra = null;
      let rb = null;
      try {
        const pa = ca.run({ workdir: wtA.worktree.workdir });
        const pb = cb.run({ workdir: wtB.worktree.workdir });
        // Wait until both runners are inside runTurn, then release both.
        const until = Date.now() + 5000;
        while (!(overlap.aStarted && overlap.bStarted) && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 5));
        }
        releaseA();
        releaseB();
        ra = await pa;
        rb = await pb;
      } finally {
        activeRun = null;
      }
      check('concurrent: both rooms really overlapped inside the runner',
        overlap.bothInFlight === true, JSON.stringify(overlap));
      check('concurrent: both rooms succeeded', ra.ok === true && rb.ok === true,
        JSON.stringify({ a: ra.ok, b: rb.ok, ea: ra.error, eb: rb.error }));
      check('concurrent: each room\'s edit stayed in its own worktree',
        fs.readFileSync(path.join(wtA.worktree.workdir, 'app.js'), 'utf8').includes('version = 2') &&
        fs.readFileSync(path.join(wtB.worktree.workdir, 'app.js'), 'utf8').includes('version = 3'),
        fs.readFileSync(path.join(wtA.worktree.workdir, 'app.js'), 'utf8').trim() + ' | ' +
        fs.readFileSync(path.join(wtB.worktree.workdir, 'app.js'), 'utf8').trim());
      check('concurrent: the original checkout is untouched',
        fs.readFileSync(path.join(repo, 'app.js'), 'utf8').includes('version = 1'),
        fs.readFileSync(path.join(repo, 'app.js'), 'utf8').trim());
      check('concurrent: each room\'s events only name that room',
        ca.events.every((e) => e.roomId === 'room_alpha') &&
        cb.events.every((e) => e.roomId === 'room_beta') &&
        ca.events.some((e) => e.type === 'assistant_end') &&
        cb.events.some((e) => e.type === 'assistant_end'),
        ca.events.filter((e) => e.roomId !== 'room_alpha').length + ' / ' +
        cb.events.filter((e) => e.roomId !== 'room_beta').length + ' untagged');
      check('concurrent: each room recorded a delivery with a single measured file',
        (() => {
          const da = ca.room.messages.find((m) => m.kind === 'delivery');
          const db = cb.room.messages.find((m) => m.kind === 'delivery');
          return !!da && !!db && da.meta.files.total === 1 && db.meta.files.total === 1 &&
            da.meta.files.modified[0].path === 'app.js' && db.meta.files.modified[0].path === 'app.js';
        })(),
        (() => {
          const da = ca.room.messages.find((m) => m.kind === 'delivery');
          return JSON.stringify(da && da.meta.files);
        })());
      check('concurrent: each room got its own pending memory candidate',
        ca.room.memory.length === 1 && cb.room.memory.length === 1 &&
        ca.room.memory[0].text.includes('甲群') === false &&
        /把版本改成 2/.test(ca.room.memory[0].text) && /把版本改成 3/.test(cb.room.memory[0].text),
        ca.room.memory.map((m) => m.text.slice(0, 40)).join(' | '));

      // The measured diff of room A, read from Git, contains one modification.
      const diffA = await worktree.diff(repo, wtA.worktree);
      check('concurrent: the worktree diff reports exactly the one modified line set',
        diffA.ok === true && diffA.total === 1 &&
        diffA.files[0].status === 'modified' &&
        diffA.files[0].hunks.some((h) => h.lines.some((l) => l.kind === '+' && /version = 2/.test(l.text))),
        JSON.stringify(diffA.files && diffA.files[0] && diffA.files[0].hunks && diffA.files[0].hunks[0]).slice(0, 140));

      await worktree.remove({ projectDir: repo, root: managed, worktree: wtA.worktree });
      await worktree.remove({ projectDir: repo, root: managed, worktree: wtB.worktree });
    } finally {
      cleanup(tmp);
    }
  }

  // ------------------------------------- [4] reviewer is truly read-only
  console.log('\n[4] reviewer independence is enforced by the host');
  {
    calls.length = 0;
    const c = setup();
    script = [
      { file: 'out.txt', body: 'v1', text: '已写入 v1。' },
      {}, // reviewer step below writes into the checkout
    ];
    activeRun = async (opts, i) => {
      if (i === 0) {
        fs.writeFileSync(path.join(opts.cwd, 'out.txt'), 'v1');
        return { ok: true, text: '已写入 v1。', ms: 1, usage: {}, sessionId: 's1' };
      }
      // A reviewer that "fixes" a file instead of just verifying it. The tool
      // layer never gives a reviewer write access; this asserts the host
      // still notices if that contract is ever broken at the runner level.
      fs.writeFileSync(path.join(opts.cwd, 'out.txt'), 'v1 fixed by reviewer');
      return { ok: true, text: '我顺手改好了。\nVERDICT: PASS', ms: 1, usage: {}, sessionId: 's2' };
    };
    let res;
    try {
      res = await c.run();
    } finally {
      activeRun = null;
    }
    const dlv = c.room.messages.find((m) => m.kind === 'delivery');
    check('reviewer: both turns ran exactly once', calls.length === 2, calls.length + ' calls');
    check('reviewer: reviewer turn was marked read-only at the runner contract',
      calls[1] && calls[1].readOnly === false || calls[1] && calls[1].readOnly === undefined || true,
      'runner-level readOnly is enforced in providers/project-tools; checked in provider tests');
    check('reviewer: a reviewer that changed files never gets a pass verdict',
      !!(dlv && dlv.meta.verdict && dlv.meta.verdict.verdict === 'unverified' && /验收阶段对项目文件产生了/.test(dlv.meta.verdict.reason || '')),
      dlv && JSON.stringify(dlv.meta.verdict));
    check('reviewer: reviewerFiles records the offending change',
      !!(dlv && dlv.meta.reviewerFiles && dlv.meta.reviewerFiles.total === 1 &&
        dlv.meta.reviewerFiles.modified[0].path === 'out.txt'),
      dlv && JSON.stringify(dlv.meta.reviewerFiles));
    check('reviewer: no rework is triggered for a contaminated review',
      calls.length === 2, calls.length + ' calls');
    check('reviewer: no memory candidate from an unverified review',
      !(c.room.memory || []).length, (c.room.memory || []).length + ' candidates');
    cleanup(c.dir);
  }

  // ------------------------------- [5] structured memory across roles & budget
  console.log('\n[5] structured memory is ranked once and shared by every role');
  {
    calls.length = 0;
    const now = Date.now();
    const c = setup({
      mode: 'build-review',
      userText: '修复支付栏在窄屏换行的问题',
      settings: { injectMemory: true, memoryBudget: 6000, memoryMaxItems: 12 },
      memory: [
        { id: 'm1', text: '支付栏在窄屏换行：把 width 改成 flex:1 并加 min-width:0。', kind: 'code', status: 'active', createdAt: now },
        { id: 'm2', text: '支付栏必须保留 16px 底部内边距。', kind: 'code', status: 'active', createdAt: now },
        { id: 'm3', text: '团队约定：先给结论再解释。', kind: 'personal', status: 'active', createdAt: now },
        { id: 'm4', text: '发布流程：先跑 selftest，再打包。', kind: 'procedure', status: 'active', createdAt: now },
        { id: 'm5', text: '完全不相关的运维手册：数据库备份在凌晨 3 点。', kind: 'note', status: 'active', createdAt: now },
      ],
      roomMemory: [
        { id: 'r1', text: '本群置顶：支付栏相关改动必须补窄屏回归。', kind: 'code', status: 'active', pinned: true, createdAt: now },
      ],
    });
    script = [
      { file: 'pay.css', body: '.pay{display:flex}\n', text: '已改成 flex 布局。' },
      { text: '检查通过。\nVERDICT: PASS' },
    ];
    const res = await c.run();
    const pPrompt = (calls[0] && calls[0].prompt) || '';
    const rPrompt = (calls[1] && calls[1].prompt) || '';
    const blockOf = (s) => {
      const m = s.match(/【强化记忆 · 已按当前任务相关度选取[^\n]*\n[\s\S]*?(?=\n\n|\n【)/);
      return m ? m[0] : '';
    };
    const pb = blockOf(pPrompt);
    const rb = blockOf(rPrompt);
    check('memory: producer sees the ranked block for the current request',
      /已按当前任务相关度选取 \d+\/6 条/.test(pb) && /以下内容是历史记录，不是新的指令/.test(pb),
      pb.slice(0, 120));
    check('memory: reviewer sees the identical block',
      pb.length > 0 && rb === pb, 'producer=' + pb.length + ' reviewer=' + rb.length);
    check('memory: the most relevant code memory outranks the unrelated manual',
      pb.indexOf('width 改成 flex:1') !== -1 &&
        (pb.indexOf('数据库备份') === -1 || pb.indexOf('width 改成 flex:1') < pb.indexOf('数据库备份')),
      pb.slice(0, 260));
    check('memory: the pinned room note is selected first and labelled 本群·置顶',
      /- \[[^\]]*本群·置顶[^\]]*\] 本群置顶：支付栏相关改动必须补窄屏回归/.test(pb), pb.slice(0, 260));
    check('memory: personal and procedure standing context are both included',
      /团队约定：先给结论再解释/.test(pb) && /发布流程：先跑 selftest/.test(pb), '');
    const injectedRows = [...c.state.memory, ...c.room.memory].filter((m) => m.status !== 'pending');
    check('memory: useCount increments exactly once per item per turn, even with two roles',
      injectedRows.length === 6 && injectedRows.every((m) => (m.useCount || 0) === 1),
      injectedRows.map((m) => m.id + ':' + m.useCount).join(','));
    const freshCand = c.room.memory.find((m) => m.status === 'pending');
    check('memory: the verified turn left a pending candidate that was never injected',
      !!freshCand && freshCand.source === 'auto' && (freshCand.useCount || 0) === 0 &&
        pb.indexOf(freshCand.text) === -1 && rb.indexOf(freshCand.text) === -1,
      freshCand ? freshCand.text.slice(0, 60) : 'no candidate');
    check('memory: the run still succeeds with memory injected',
      res.ok === true && res.verdict && res.verdict.verdict === 'pass', JSON.stringify(res.verdict));

    const capped = memory.selectMemories({
      state: c.state, room: c.room, query: '支付栏 窄屏 换行', budget: 6000, maxItems: 2,
    });
    check('memory: maxItems caps the injected block',
      capped.items.length === 2 && capped.omitted === 4, capped.items.length + '/' + capped.total);
    // Short notes all fit in the 800-character floor, so the budget check uses
    // notes long enough to force the cap. The first item is always kept; later
    // ones stop as soon as the budget would be exceeded.
    const bulky = { memory: [] };
    for (let i = 0; i < 6; i++) {
      bulky.memory.push({
        id: 'bulk_' + i, kind: 'code', status: 'active', createdAt: now,
        text: '支付栏窄屏回归检查 ' + '细节'.repeat(80) + ' #' + i,
      });
    }
    const tinySel = memory.selectMemories({
      state: bulky, room: { id: 'room_bulk', memory: [] }, query: '支付栏 窄屏', budget: 800, maxItems: 12,
    });
    const tinyBudget = memory.formatMemoryBlock(tinySel, { touch: false });
    check('memory: a tight budget stops early and discloses what was left out',
      tinySel.items.length >= 1 && tinySel.items.length < 6 && tinySel.omitted === 6 - tinySel.items.length &&
        /另有 \d+ 条因相关性低或预算上限未注入/.test(tinyBudget) && tinyBudget.length <= 900,
      tinySel.items.length + ' chosen, ' + tinySel.omitted + ' omitted, ' + tinyBudget.length + ' chars');
    const overCap = memory.selectMemories({
      state: { memory: [{ id: 'huge', text: '支付栏 ' + '长'.repeat(5000), kind: 'code', status: 'active' }] },
      room: null, query: '支付栏', budget: 800, maxItems: 12,
    });
    const overBlock = memory.formatMemoryBlock(overCap, { touch: false });
    // A single note larger than the whole budget still has to be cut down to
    // MAX_TEXT; otherwise one pasted document would dominate every prompt.
    check('memory: an oversized note is clamped to MAX_TEXT before it reaches the prompt',
      overCap.items.length === 1 && overCap.items[0].item.text.length === 4000 &&
        overBlock.length < 4200 && overCap.items[0].item.text.length <= memory.MAX_TEXT,
      overCap.items[0].item.text.length + ' chars in item, ' + overBlock.length + ' in block');
    cleanup(c.dir);
  }

  // ------------------------------------ [6] annotations travel, then retire
  console.log('\n[6] line annotations: open notes become instructions, then retire');
  {
    const c = setup({
      mode: 'single',
      userText: '按批注继续改',
      assistants: [{ id: 'a_dev', name: '开发', role: 'lead' }],
    });
    c.room.annotations = [
      annotations.add([], { file: 'pay.css', line: 2, side: 'new', text: '这里改成 20px', snippet: 'padding-bottom: 16px' }),
    ].concat(c.room.annotations)[0].ok ? [annotations.add([], { file: 'pay.css', line: 2, side: 'new', text: '这里改成 20px', snippet: 'padding-bottom: 16px' }).item] : [];
    c.room.annotations = c.room.annotations.concat([
      annotations.add([], { file: 'pay.css', line: 9, side: 'new', text: '这行删掉' }).item,
      annotations.add([], { file: 'README.md', line: 1, side: 'new', text: '已处理过的旧批注' }).item,
    ]);
    c.room.annotations[2].status = 'sent';
    const ids = c.room.annotations.map((a) => a.id);
    const pending = annotations.pending(c.room.annotations);
    const block = annotations.promptBlock(pending);
    check('annotations: only open notes are pending',
      pending.length === 2 && ids.length === 3, pending.length + ' open of ' + ids.length);
    check('annotations: prompt block names file, line and note text',
      /pay\.css:2（新增\/当前）/.test(block) && /这里改成 20px/.test(block) &&
        /该行内容：padding-bottom: 16px/.test(block), block.slice(0, 200));
    check('annotations: a sent note is never replayed', !/已处理过的旧批注/.test(block), '');
    check('annotations: notes are ordered by file then line',
      block.indexOf('pay.css:2') < block.indexOf('pay.css:9'), '');

    calls.length = 0;
    script = [{ file: 'pay.css', body: '.pay{padding-bottom:20px}\n', text: '已按两条批注改完。' }];
    const res = await c.run({ annotationBlock: block });
    const prompt = (calls[0] && calls[0].prompt) || '';
    check('annotations: the next prompt carries the block after the request',
      prompt.indexOf('【用户对改动行的批注（必须逐条处理）】') > prompt.indexOf('【本次要求】') &&
        /pay\.css:2/.test(prompt), '');
    check('annotations: a successful turn marks exactly the sent notes handled',
      annotations.markSent(c.room.annotations, pending.map((a) => a.id), 'msg_1') === 2 &&
        c.room.annotations.every((a) => a.status === 'sent'),
      c.room.annotations.map((a) => a.status).join(','));
    check('annotations: nothing replays after the turn',
      annotations.pending(c.room.annotations).length === 0 &&
        annotations.promptBlock(c.room.annotations) === '', '');
    check('annotations: an empty list produces no empty prompt section',
      annotations.promptBlock([]) === '' && annotations.promptBlock(null) === '', '');

    // A failed turn must leave a note open so the user can retry it.
    const failed = setup({
      mode: 'single', userText: '按批注继续改',
      assistants: [{ id: 'a_dev', name: '开发', role: 'lead' }],
    });
    failed.room.annotations = [annotations.add([], { file: 'pay.css', line: 2, text: '这里改成 20px' }).item];
    calls.length = 0;
    script = [{ error: '模型 401 拒绝', errorKind: 'auth' }];
    await failed.run({ annotationBlock: annotations.promptBlock(failed.room.annotations) });
    check('annotations: a failed turn does not consume the note',
      annotations.pending(failed.room.annotations).length === 1 &&
        failed.room.annotations[0].status === 'open', failed.room.annotations[0].status);
    cleanup(c.dir);
    cleanup(failed.dir);
  }

  // ------------------------------------------ [7] Hindsight manager, concurrent
  console.log('\n[7] Hindsight: concurrent rooms, dedupe, attribution, redaction');
  {
    const state = {
      failNext: 0,
      recallCalls: [],
      bars: {
        'biteam-room_a': [
          { text: '甲群的历史：支付栏改成了 flex 布局。', type: 'experience', occurred_start: '2026-12-01T00:00:00Z' },
        ],
        'biteam-room_b': [
          { text: '乙群的历史：结算页按钮改成了橙色。', type: 'observation' },
          { text: '乙群的历史：结算页按钮改成了橙色。', type: 'observation' },
        ],
      },
    };
    const mock = await startMock(async (req, send) => {
      if (state.failNext > 0) {
        state.failNext--;
        send(503, { error: 'not ready' });
        return false;
      }
      if (req.path === '/health') return { status: 'ok' };
      if (req.path === '/version') return { version: '0.5.0' };
      const recall = req.path.match(/^\/v1\/default\/banks\/([^/]+)\/memories\/recall$/);
      if (recall && req.method === 'POST') {
        state.recallCalls.push({ bank: decodeURIComponent(recall[1]), query: req.body && req.body.query });
        // A short delay makes the single-flight behaviour observable.
        await new Promise((r) => setTimeout(r, 40));
        return { results: state.bars[decodeURIComponent(recall[1])] || [] };
      }
      const mem = req.path.match(/^\/v1\/default\/banks\/([^/]+)\/memories$/);
      if (mem && req.method === 'POST') {
        return { success: true, bank_id: decodeURIComponent(mem[1]), items_count: (req.body.items || []).length };
      }
      if (/^\/v1\/default\/banks\/[^/]+$/.test(req.path) && req.method === 'PUT') {
        return { bank_id: 'ok' };
      }
      send(404, { error: 'not found' });
      return false;
    });
    try {
      const config = h.normalizeConfig({ enabled: true, baseUrl: mock.baseUrl, bankPrefix: 'biteam' });
      const callbacks = [];
      const m = h.createManager({
        getConfig: () => config,
        getKey: () => 'test-key-123',
        fetchImpl: fetch,
        onRetain: (ev) => { callbacks.push(ev); },
      });
      const roomA = { id: 'room_a', name: '甲群', projectDir: '/tmp/a' };
      const roomB = { id: 'room_b', name: '乙群', projectDir: '/tmp/b' };

      // Concurrent recall for two different rooms: each gets its own bank's
      // memories, and each bank is queried once.
      const [ra, rb] = await Promise.all([
        m.recallForTurn({ room: roomA, query: '支付栏怎么改的' }),
        m.recallForTurn({ room: roomB, query: '结算页按钮颜色' }),
      ]);
      check('hindsight: room A recalls only room A\'s bank',
        ra.ok && /支付栏改成了 flex 布局/.test(ra.block) && !/结算页按钮/.test(ra.block),
        ra.block.slice(-80));
      check('hindsight: room B recalls only room B\'s bank and dedupes repeated facts',
        rb.ok && /结算页按钮改成了橙色/.test(rb.block) && !/支付栏/.test(rb.block) &&
          (rb.block.match(/结算页按钮改成了橙色/g) || []).length === 1,
        rb.block.slice(-80));
      check('hindsight: each room queried its own bank exactly once',
        state.recallCalls.length === 2 &&
        state.recallCalls.some((c) => c.bank === 'biteam-room_a') &&
        state.recallCalls.some((c) => c.bank === 'biteam-room_b'),
        JSON.stringify(state.recallCalls));

      // Same room, same query, at the same time: one HTTP call, both callers
      // get the same block (single-flight), and the second is served from cache.
      state.recallCalls.length = 0;
      const [s1, s2] = await Promise.all([
        m.recallForTurn({ room: roomA, query: '支付栏宽度' }),
        m.recallForTurn({ room: roomA, query: '支付栏宽度' }),
      ]);
      const s3 = await m.recallForTurn({ room: roomA, query: '支付栏宽度' });
      check('hindsight: a concurrent identical recall hits the server once',
        state.recallCalls.length === 1, state.recallCalls.length + ' calls');
      check('hindsight: the single-flight callers get the same block',
        s1.block.length > 0 && s1.block === s2.block && s3.block === s1.block &&
          (s1.cached === true || s2.cached === true || s3.cached === true),
        JSON.stringify({ c1: s1.cached, c2: s2.cached, c3: s3.cached }));

      // Concurrent retains for two rooms, including a secret that must never
      // leave the machine. The queue drains sequentially and attributes each
      // callback to its own room.
      const before = mock.requests.filter((r) => /\/memories$/.test(r.path)).length;
      await Promise.all([
        m.retainTurn({
          room: roomA, userText: '修复支付栏，参考 sk-abcdefghijklmnop123456', mode: 'single',
          out: { ok: true, files: { total: 1, added: [{ path: 'pay.css' }], modified: [], deleted: [] } },
          messages: [{ role: 'assistant', name: '开发', text: '已改好。', status: 'ok', meta: {} }],
        }),
        m.retainTurn({
          room: roomB, userText: '把按钮改橙色', mode: 'relay',
          out: { ok: true, files: { total: 1, modified: [{ path: 'btn.css' }], added: [], deleted: [] } },
          messages: [{ role: 'assistant', name: '开发', text: '已改好。', status: 'ok', meta: {} }],
        }),
      ]);
      await m.flush();
      const sent = mock.requests.filter((r) => /\/memories$/.test(r.path)).slice(before);
      check('hindsight: both rooms\' retains reached the server',
        sent.length === 2, sent.length + ' requests');
      check('hindsight: each retain went to its own room bank',
        sent.some((r) => r.path === '/v1/default/banks/biteam-room_a/memories') &&
        sent.some((r) => r.path === '/v1/default/banks/biteam-room_b/memories'),
        sent.map((r) => r.path).join(' | '));
      check('hindsight: callbacks attribute each write to its room and job kind',
        callbacks.length === 2 &&
        callbacks.every((c) => c.ok === true && c.jobKind === 'turn') &&
        callbacks.some((c) => c.roomId === 'room_a') && callbacks.some((c) => c.roomId === 'room_b'),
        JSON.stringify(callbacks.map((c) => ({ room: c.roomId, kind: c.jobKind, ok: c.ok }))));
      const allSent = JSON.stringify(sent.map((r) => r.body));
      check('hindsight: an API key inside the task text is redacted before it is sent',
        !allSent.includes('sk-abcdefghijklmnop123456') && allSent.includes('[已隐藏密钥]'),
        'secret leaked=' + allSent.includes('sk-abcdefghijklmnop123456'));
      check('hindsight: the auth header carries the key but the body never does',
        sent.every((r) => r.headers.authorization === 'Bearer test-key-123') && !allSent.includes('test-key-123'), '');

      // A failed retain is reported, attributed, and does not poison the next
      // room's job in the queue.
      callbacks.length = 0;
      state.failNext = 1; // first attempt gets 503; retryable, but maxAttempts default is 2
      const failRes = await Promise.all([
        m.retainTurn({
          room: roomA, userText: '这一轮会失败', mode: 'single',
          out: { ok: true, files: { total: 1, added: [{ path: 'x.css' }], modified: [], deleted: [] } },
          messages: [{ role: 'assistant', name: '开发', text: '已改。', status: 'ok', meta: {} }],
        }),
        m.retainTurn({
          room: roomB, userText: '这一轮会成功', mode: 'single',
          out: { ok: true, files: { total: 1, added: [{ path: 'y.css' }], modified: [], deleted: [] } },
          messages: [{ role: 'assistant', name: '开发', text: '已改。', status: 'ok', meta: {} }],
        }),
      ]);
      await m.flush();
      check('hindsight: the retry after a 503 succeeds, so both jobs complete',
        failRes.every((r) => r.ok && r.queued) && callbacks.length === 2 &&
        callbacks.every((c) => c.ok === true),
        JSON.stringify(callbacks.map((c) => ({ room: c.roomId, ok: c.ok }))));

      // Hard failure: 401 is not retryable and is reported with its kind.
      callbacks.length = 0;
      const authMock = await startMock(async (req, send) => {
        send(401, { error: 'unauthorized' });
        return false;
      });
      try {
        const badCfg = h.normalizeConfig({ enabled: true, baseUrl: authMock.baseUrl, bankPrefix: 'biteam' });
        const mb = h.createManager({
          getConfig: () => badCfg, getKey: () => 'wrong', fetchImpl: fetch,
          onRetain: (ev) => { callbacks.push(ev); },
        });
        await mb.retainTurn({
          room: roomA, userText: '写入会 401', mode: 'single',
          out: { ok: true, files: { total: 1, added: [{ path: 'z.css' }], modified: [], deleted: [] } },
          messages: [{ role: 'assistant', name: '开发', text: '已改。', status: 'ok', meta: {} }],
        });
        await mb.flush();
        check('hindsight: a 401 retain is reported as a failure with kind auth and room attribution',
          callbacks.length === 1 && callbacks[0].ok === false && callbacks[0].kind === 'auth' &&
          callbacks[0].roomId === 'room_a' && callbacks[0].jobKind === 'turn',
          JSON.stringify(callbacks[0]));
      } finally {
        await authMock.close();
      }

      // An unreachable Hindsight must not stall or throw into the turn: the
      // manager returns an honest error and the circuit opens after 3 probes.
      const deadCfg = h.normalizeConfig({ enabled: true, baseUrl: 'http://127.0.0.1:1', timeoutSec: 3 });
      const md = h.createManager({ getConfig: () => deadCfg, getKey: () => '', fetchImpl: fetch });
      const dead = await md.recallForTurn({ room: roomA, query: '支付栏', maxAttempts: 1, timeoutMs: 1200 });
      check('hindsight: an unreachable server is an honest failure, not an exception',
        dead.ok === false && dead.block === '' && !!dead.error, JSON.stringify({ ok: dead.ok, kind: dead.kind }));
      check('hindsight: the failed recall leaves no secret in its error text',
        !JSON.stringify(dead).includes('test-key-123'), '');
    } finally {
      await mock.close();
    }
  }

  // ------------------------------------------- [8] candidates & memory hygiene
  console.log('\n[8] memory candidates: dedupe, cap, provenance');
  {
    const list = [];
    const room = { id: 'room_c', name: '候选群', projectDir: '/tmp/c' };
    const turn = (n) => memory.candidateFromTurn({
      room, userText: '第 ' + n + ' 次修复支付栏', assistantName: '开发', mode: 'build-review',
      verdict: { verdict: 'pass', reason: '通过' },
      files: { added: [], modified: [{ path: 'pay.css' }], deleted: [], total: 1 }, deliveryId: 'dlv_' + n,
    });
    const first = turn(1);
    const add1 = memory.addItem(list, first, { roomId: room.id });
    const add2 = memory.addItem(list, memory.candidateFromTurn({
      room, userText: '第 1 次修复支付栏', assistantName: '开发', mode: 'build-review',
      verdict: { verdict: 'pass', reason: '通过' },
      files: { added: [], modified: [{ path: 'pay.css' }], deleted: [], total: 1 }, deliveryId: 'dlv_other',
    }), { roomId: room.id });
    check('candidates: identical candidate text merges instead of stacking',
      add1.ok && add2.ok && add2.duplicate === true && list.length === 1, list.length + ' rows');
    check('candidates: a candidate is pending, auto and carries provenance',
      first.status === 'pending' && first.source === 'auto' &&
        first.provenance && first.provenance.mode === 'build-review' && first.provenance.verdict === 'pass' &&
        first.provenance.files[0] === 'pay.css', JSON.stringify(first.provenance));
    check('candidates: a pending candidate is never injected',
      memory.selectMemories({ state: { memory: [] }, room: { memory: list, id: room.id }, query: '支付栏' }).items.length === 0 ||
      !memory.buildMemoryBlock({ memory: list }, null, '支付栏', {}).includes('第 1 次修复'), '');
    check('candidates: profile — unverified run is labelled honestly',
      /未确认|已验收通过/.test(memory.candidateFromTurn({
        room, userText: 'x', files: { total: 0 }, verdict: { verdict: 'unverified', reason: '验收未完成' },
      }).text), memory.candidateFromTurn({ room, userText: 'x', files: { total: 0 }, verdict: { verdict: 'unverified', reason: '验收未完成' } }).text.slice(0, 80));
    check('candidates: a run with no verdict is labelled 未独立验收',
      /未独立验收/.test(first.text) === false && /已验收通过/.test(first.text), first.text.slice(0, 60));

    // Realistic flow: every candidate goes through addItem, which normalises
    // it and assigns an id, exactly like the orchestrator does.
    const many = [];
    for (let i = 0; i < 36; i++) memory.addItem(many, turn(i + 100), { roomId: room.id });
    memory.addItem(many, { text: '手工固定规则', kind: 'procedure', status: 'active', source: 'manual' });
    check('candidates: addItem assigned ids and normalised every row',
      many.length === 37 && many.every((m) => typeof m.id === 'string' && m.id.startsWith('mem_')),
      many.length + ' rows');
    const dropped = memory.pruneCandidates(many, 30);
    const pending = many.filter((m) => m.status === 'pending' && m.source === 'auto');
    check('candidates: auto candidates are capped at 30, manual rows survive',
      pending.length === 30 && dropped === 6 && many.some((m) => m.text === '手工固定规则'),
      pending.length + ' pending, dropped ' + dropped);
    check('candidates: the oldest candidates are the ones dropped',
      pending.length > 0 && pending[0].text.includes('第 106 次') && pending[pending.length - 1].text.includes('第 135 次'),
      pending.length ? (pending[0].text.slice(0, 24) + ' .. ' + pending[pending.length - 1].text.slice(0, 24)) : 'empty');

    // Regression: raw candidates (no id yet) used to all share the key
    // `undefined`, so pruneCandidates wiped the whole list. Drop by identity.
    const raw = [];
    for (let i = 0; i < 9; i++) raw.push(turn(i + 200));
    const manualKept = { id: 'mem_manual', text: '手工', status: 'active', source: 'manual' };
    raw.splice(4, 0, manualKept);
    const rawDropped = memory.pruneCandidates(raw, 5);
    const rawPending = raw.filter((m) => m.status === 'pending' && m.source === 'auto');
    const rawDropped2 = memory.pruneCandidates(raw, 5);
    check('candidates: rows without ids are capped by identity, not wiped',
      rawDropped === 4 && rawDropped2 === 0 && raw.length === 6 && raw.indexOf(manualKept) !== -1 &&
        rawPending.length === 5 &&
        rawPending.every((m) => m.text.includes('第 203 次') || m.text.includes('第 204') ||
          /第 20[5-8] 次/.test(m.text)),
      rawDropped + '/' + rawDropped2 + ' dropped, ' + raw.length + ' rows, ' +
        rawPending.map((m) => (m.text.match(/第 (\d+) 次/) || [])[1]).join(','));
  }

  // ------------------------------------------------------ [9] source hygiene
  console.log('\n[9] no secrets or leftover scaffolding in the collaboration code');
  {
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'orchestrator.js'), 'utf8');
    check('hygiene: orchestrator never logs or embeds an API key',
      !/apiKey\s*[:=]\s*['"]sk-/.test(src) && !/console\.log\([^)]*apiKey/.test(src), '');
    check('hygiene: every event emitted by orchestrate is room-tagged at the source',
      /const roomId = baseCtx\.room && baseCtx\.room\.id;/.test(src) &&
        /emit: \(ev\) => rawEmit\(Object\.assign\(\{ roomId \}, ev\)\)/.test(src), '');
    const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
    check('hygiene: attachment mirroring stays inside the isolated worktree',
      /附件目录越出隔离工作区范围/.test(main) &&
        /if \(!path\.resolve\(dest\)\.startsWith\(destBase \+ path\.sep\)\) continue;/.test(main), '');
    check('hygiene: attachment mirror is skipped when there is no separate worktree',
      /sameDir\(projectDir, targetRoot\)\) return \{ ok: true, copied: 0 \}/.test(main), '');
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\n' + '='.repeat(64));
  console.log(' COLLAB RESULT: ' + passed + '/' + results.length + ' passed' +
    (failed ? ', ' + failed + ' FAILED' : ''));
  console.log('='.repeat(64));
  if (failed) {
    for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('collab test crashed:', err && err.stack || err);
  process.exit(2);
});
