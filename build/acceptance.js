#!/usr/bin/env node
'use strict';
/**
 * Deterministic test for the collaboration state machine.
 *
 * The live e2e can only observe whatever verdict the model happened to give.
 * The rules that matter most are the unhappy paths, so here the agent runner
 * is replaced by a scripted fake and the outcomes are exercised exactly:
 *
 *   build-review: pass -> no rework; fail -> exactly one rework; unverified
 *                 -> no rework; a crashed reviewer -> unverified
 *   single:       success -> delivery + pending memory candidate; failure
 *                 -> honest error, no candidate
 *   relay:        the measured handoff packet reaches the next assistant;
 *                 a failed leg stops the chain and names the leg
 *   models:       free OpenCode entries are preferred by default
 *
 *   node build/acceptance.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const results = [];

function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 140) : ''));
}

/* The orchestrator captures runTurn at require time, so patch it first. */
const runner = require(path.join(ROOT, 'electron', 'runner'));
const calls = [];
let script = [];

runner.runTurn = async (opts) => {
  const i = calls.length;
  calls.push(opts);
  const step = script[Math.min(i, script.length - 1)] || {};
  if (step.file) {
    fs.writeFileSync(path.join(opts.cwd, step.file), step.body == null ? 'x' : step.body);
  }
  if (step.error) {
    if (typeof step.onCall === 'function') step.onCall(i);
    return { ok: false, text: step.text || '', error: step.error, errorKind: step.errorKind || 'stall', ms: 1, usage: {} };
  }
  if (typeof step.onCall === 'function') step.onCall(i);
  return { ok: true, text: step.text || '', ms: 1, usage: {}, sessionId: 'sess-' + i };
};

const { orchestrate } = require(path.join(ROOT, 'electron', 'orchestrator'));

function setup(opts) {
  opts = opts || {};
  calls.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-accept-'));
  const base = [
    { id: 'asst_dev', name: '开发', agentId: 'zcode', model: 'fake/model', role: 'producer', sessions: {} },
    { id: 'asst_rev', name: '验收', agentId: 'zcode', model: 'fake/model', role: 'reviewer', sessions: {} },
  ];
  const assistants = (opts.assistants || base).map((a) =>
    Object.assign({ agentId: 'zcode', model: 'fake/model', sessions: {} }, a));
  const state = { memory: [], tasks: [], assistants };
  const room = { id: 'room_test', name: '验收测试', projectDir: dir, messages: [], memory: [] };
  const events = [];
  const store = { save() {}, logPermission() { return null; } };
  const settings = Object.assign(
    { injectMemory: false, autoApprove: true, timeoutSec: 10 }, opts.settings || {});
  const mode = opts.mode || 'build-review';
  const userText = opts.userText == null ? '把结果写进 out.txt' : opts.userText;
  const run = () => orchestrate({
    mode,
    userText,
    state, room, store, settings,
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
  });
  return { dir, state, room, store, settings, events, mode, userText, run };
}

function deliveryOf(room) {
  return room.messages.find((m) => m.kind === 'delivery') || null;
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
}

(async () => {
  console.log('='.repeat(62));
  console.log(' BiTeam acceptance state machine');
  console.log('='.repeat(62));

  // ------------------------------------------------------- verdict: PASS
  console.log('\n[1] reviewer says PASS');
  {
    const c = setup();
    script = [
      { file: 'out.txt', body: 'v1', text: '已写入 v1。' },
      { text: '文件和内容都对。\nVERDICT: PASS' },
    ];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    check('producer and reviewer ran once each', calls.length === 2, calls.length + ' calls');
    check('no rework on PASS', calls.length === 2, calls.length + ' calls');
    check('delivery exists', !!dlv, dlv && dlv.id);
    check('delivery verdict is pass', !!(dlv && dlv.meta.verdict && dlv.meta.verdict.verdict === 'pass'),
      dlv && JSON.stringify(dlv.meta.verdict));
    check('delivery names the reviewer', !!(dlv && dlv.meta.reviewerName === '验收'), dlv && dlv.meta.reviewerName);
    check('delivery records one attempt', !!(dlv && dlv.meta.attempts === 1), dlv && dlv.meta.attempts);
    check('orchestrate result carries the verdict', res.ok && res.verdict && res.verdict.verdict === 'pass',
      res && JSON.stringify(res.verdict));
    cleanup(c.dir);
  }

  // --------------------------------------------- verdict: FAIL -> rework
  console.log('\n[2] reviewer says FAIL, producer reworks once');
  {
    const c = setup();
    script = [
      { file: 'out.txt', body: 'v1', text: '已写入 v1。' },
      { text: '少了第二行。\nVERDICT: FAIL: 缺少第二行 DONE' },
      { file: 'out.txt', body: 'BITEAM_OK\nDONE\n', text: '已补上第二行。' },
      { text: '这次对了。\nVERDICT: PASS' },
    ];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    check('exactly one rework: four turns total', calls.length === 4, calls.length + ' calls');
    const feedback = calls[2] && calls[2].prompt;
    check('rework prompt carries the reviewer reason',
      !!feedback && /上一轮验收未通过/.test(feedback) && /缺少第二行 DONE/.test(feedback),
      feedback ? feedback.slice(-160) : 'no third call');
    check('rework actually changed the file',
      fs.readFileSync(path.join(c.dir, 'out.txt'), 'utf8').includes('DONE'), 'out.txt');
    check('final delivery verdict is pass', !!(dlv && dlv.meta.verdict && dlv.meta.verdict.verdict === 'pass'),
      dlv && JSON.stringify(dlv.meta.verdict));
    check('delivery records two attempts', !!(dlv && dlv.meta.attempts === 2), dlv && dlv.meta.attempts);
    check('orchestrate result carries the final verdict',
      res.ok && res.verdict && res.verdict.verdict === 'pass', res && JSON.stringify(res.verdict));
    cleanup(c.dir);
  }

  // ----------------------------------------------- verdict: unverified
  console.log('\n[3] reviewer gives no conclusion');
  {
    const c = setup();
    script = [
      { file: 'out.txt', body: 'v1', text: '已写入 v1。' },
      { text: '看起来没问题，我没跑测试。' },
    ];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    check('unverified does not trigger rework', calls.length === 2, calls.length + ' calls');
    check('delivery verdict is unverified',
      !!(dlv && dlv.meta.verdict && dlv.meta.verdict.verdict === 'unverified'),
      dlv && JSON.stringify(dlv.meta.verdict));
    check('delivery says the review is incomplete',
      !!(dlv && /验收未完成/.test(dlv.meta.verdict.reason || '')), dlv && dlv.meta.verdict.reason);
    check('orchestrate result says unverified',
      res.ok && res.verdict && res.verdict.verdict === 'unverified', res && JSON.stringify(res.verdict));
    cleanup(c.dir);
  }

  // ------------------------------------------- reviewer crashed/timed out
  console.log('\n[4] reviewer crashes');
  {
    const c = setup();
    script = [
      { file: 'out.txt', body: 'v1', text: '已写入 v1。' },
      { error: '模型 180s 没有新输出，已中止', errorKind: 'stall' },
    ];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    check('a crashed reviewer does not trigger rework', calls.length === 2, calls.length + ' calls');
    check('delivery verdict is unverified',
      !!(dlv && dlv.meta.verdict && dlv.meta.verdict.verdict === 'unverified'),
      dlv && JSON.stringify(dlv.meta.verdict));
    check('the reviewer error is preserved',
      !!(dlv && /180s 没有新输出/.test(dlv.meta.verdict.reason || '')), dlv && dlv.meta.verdict.reason);
    check('orchestrate result says unverified',
      res.ok && res.verdict && res.verdict.verdict === 'unverified', res && JSON.stringify(res.verdict));
    cleanup(c.dir);
  }

  // ----------------------------------------------- producer crashed/failed
  console.log('\n[5] producer crashes mid-work');
  {
    const c = setup();
    script = [{
      file: 'out.txt', body: 'half', error: '模型 401 拒绝：key 无效', errorKind: 'auth',
      text: 'Authentication required. Please run /login',
    }];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    const producerRow = c.room.messages.find((m) => m.role === 'assistant' && m.name === '开发');
    const reviewerRows = c.room.messages.filter((m) => m.role === 'assistant' && m.name === '验收');
    check('a failed producer never reaches the reviewer',
      calls.length === 1 && reviewerRows.length === 0,
      calls.length + ' calls, ' + reviewerRows.length + ' reviewer messages');
    check('failed production is unverified, never PASS',
      !!(dlv && dlv.meta.verdict && dlv.meta.verdict.verdict === 'unverified'),
      dlv && JSON.stringify(dlv.meta.verdict));
    check('the unverified reason names the producer failure',
      !!(dlv && /制作方未完成/.test(dlv.meta.verdict.reason || '') &&
        /401/.test(dlv.meta.verdict.reason || '')),
      dlv && dlv.meta.verdict.reason);
    check('orchestrate result reports the producer failure',
      res.ok === false && /401/.test(res.error || ''), res.ok + ' ' + res.error);
    check('the producer message is marked as an error',
      c.room.messages.some((m) => m.role === 'assistant' && m.status === 'error'), '');
    check('an auth notice returned with a failure never becomes the bubble text',
      !!(producerRow && producerRow.status === 'error' && producerRow.text === ''),
      producerRow && JSON.stringify({ status: producerRow.status, text: producerRow.text }));
    cleanup(c.dir);
  }

  // --------------------------------------- producer returned an empty answer
  console.log('\n[5b] an empty answer is an error even when it carries stray text');
  {
    const c = setup();
    script = [{
      error: '模型没有返回任何文字', errorKind: 'empty', text: '   ',
    }];
    const res = await c.run();
    const producerRow = c.room.messages.find((m) => m.role === 'assistant' && m.name === '开发');
    check('empty failure: bubble is an error with cleared text',
      !!(producerRow && producerRow.status === 'error' && producerRow.text === ''),
      producerRow && JSON.stringify({ status: producerRow.status, text: producerRow.text }));
    check('empty failure: result reports the empty error',
      res.ok === false && /没有返回任何文字/.test(res.error || ''), res.ok + ' ' + res.error);
    cleanup(c.dir);
  }

  // ------------------------- partial output from a stall must not be cleared
  console.log('\n[5c] a stall keeps the partial output in the bubble');
  {
    const c = setup();
    script = [{
      error: '模型 180s 没有新输出，已中止', errorKind: 'stall', text: '已写一半的说明',
    }];
    const res = await c.run();
    const producerRow = c.room.messages.find((m) => m.role === 'assistant' && m.name === '开发');
    check('stall failure: partial text is preserved, not cleared',
      !!(producerRow && producerRow.status === 'error' && producerRow.text === '已写一半的说明'),
      producerRow && JSON.stringify({ status: producerRow.status, text: producerRow.text }));
    check('stall failure: result still reports the stall',
      res.ok === false && /180s/.test(res.error || ''), res.ok + ' ' + res.error);
    cleanup(c.dir);
  }

  // ------------------------------------------- single: success + memory
  console.log('\n[6] single run writes a file and proposes a memory candidate');
  {
    const c = setup({
      mode: 'single',
      userText: '新增 note.txt',
      assistants: [{ id: 'asst_dev', name: '开发', role: 'producer' }],
    });
    script = [{ file: 'note.txt', body: 'hello\n', text: '已新增 note.txt。' }];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    const cand = (c.room.memory || [])[0];
    const ev = c.events.find((e) => e.type === 'memory_candidate');
    const added = (dlv && dlv.meta.files && dlv.meta.files.added) || [];
    check('single: one assistant ran once', calls.length === 1, calls.length + ' calls');
    check('single: result is successful', res.ok === true, JSON.stringify(res));
    check('single: delivery records the host-measured file',
      !!(dlv && dlv.meta.mode === 'single' && added.some((f) => f.path === 'note.txt')),
      dlv && JSON.stringify(dlv.meta.files));
    check('single: candidate is pending, auto, kind=code',
      !!(cand && cand.status === 'pending' && cand.source === 'auto' && cand.kind === 'code'),
      cand && JSON.stringify({ status: cand.status, source: cand.source, kind: cand.kind }));
    check('single: provenance names assistant, file and delivery',
      !!(cand && cand.provenance && cand.provenance.assistantName === '开发' &&
        cand.provenance.files.indexOf('note.txt') !== -1 &&
        cand.provenance.deliveryId === dlv.id),
      cand && JSON.stringify(cand.provenance));
    check('single: memory_candidate event carries the same item',
      !!(ev && ev.item && cand && ev.item.id === cand.id), ev && ev.item && ev.item.id);
    cleanup(c.dir);
  }

  // ------------------------------------------------ single: honest failure
  console.log('\n[7] single run fails after a partial file change');
  {
    const c = setup({
      mode: 'single',
      userText: '写一半就报错',
      assistants: [{ id: 'asst_dev', name: '开发', role: 'producer' }],
    });
    script = [{
      file: 'partial.txt', body: 'half',
      error: '模型 403 拒绝：没有权限', errorKind: 'auth', text: '模型 403 拒绝：没有权限',
    }];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    const producerRow = c.room.messages.find((m) => m.role === 'assistant');
    check('single failure: exactly one call', calls.length === 1, calls.length + ' calls');
    check('single failure: result reports the error',
      res.ok === false && /403/.test(res.error || ''), res.ok + ' ' + res.error);
    check('single failure: assistant message is marked error',
      c.room.messages.some((m) => m.role === 'assistant' && m.status === 'error'), '');
    check('single failure: auth/error text is not left in the bubble',
      !!(producerRow && producerRow.text === ''),
      producerRow && JSON.stringify({ status: producerRow.status, text: producerRow.text }));
    check('single failure: delivery is not ok and keeps the partial diff',
      !!(dlv && dlv.meta.ok === false && /403/.test(dlv.meta.error || '') &&
        dlv.meta.files.added.some((f) => f.path === 'partial.txt')),
      dlv && JSON.stringify(dlv.meta));
    check('single failure: no memory candidate is proposed',
      !(c.room.memory || []).length && !c.events.some((e) => e.type === 'memory_candidate'),
      (c.room.memory || []).length + ' candidates');
    cleanup(c.dir);
  }

  // ------------------------------------------ single: candidates disabled
  console.log('\n[8] memoryCandidates=false suppresses writeback');
  {
    const c = setup({
      mode: 'single',
      userText: '新增 off.txt',
      assistants: [{ id: 'asst_dev', name: '开发', role: 'producer' }],
      settings: { memoryCandidates: false },
    });
    script = [{ file: 'off.txt', body: 'x', text: '已新增 off.txt。' }];
    const res = await c.run();
    check('candidates off: the run still succeeds', res.ok === true, JSON.stringify(res));
    check('candidates off: delivery still persisted', !!deliveryOf(c.room), '');
    check('candidates off: no memory item and no event',
      !(c.room.memory || []).length && !c.events.some((e) => e.type === 'memory_candidate'),
      (c.room.memory || []).length + ' items');
    cleanup(c.dir);
  }

  // ------------------------------------- relay: measured handoff, 2 legs
  console.log('\n[9] relay carries host-measured files to the next leg');
  {
    const c = setup({
      mode: 'relay',
      userText: '@开发 先写 a.txt，然后 @文档 接着写 b.txt',
      assistants: [
        { id: 'asst_dev', name: '开发', role: 'lead' },
        { id: 'asst_doc', name: '文档', role: 'producer' },
      ],
    });
    script = [
      { file: 'a.txt', body: 'A\n', text: '第一棒完成 a.txt。' },
      { file: 'b.txt', body: 'B\n', text: '第二棒完成 b.txt。' },
    ];
    const diffsMod = require(path.join(ROOT, 'electron', 'diffs'));
    const realSnapshot = diffsMod.snapshot;
    let snapCount = 0;
    diffsMod.snapshot = function patchedSnapshot(...args) {
      snapCount += 1;
      return realSnapshot.apply(diffsMod, args);
    };
    let res;
    try {
      res = await c.run();
    } finally {
      diffsMod.snapshot = realSnapshot;
    }
    const dlv = deliveryOf(c.room);
    const dev = c.room.messages.find((m) => m.role === 'assistant' && m.name === '开发');
    const doc = c.room.messages.find((m) => m.role === 'assistant' && m.name === '文档');
    const p2 = (calls[1] && calls[1].prompt) || '';
    const cand = (c.room.memory || [])[0];
    check('relay: both mentioned assistants ran once', calls.length === 2, calls.length + ' calls');
    check('relay: a two-leg run scans the tree three times, not six',
      snapCount === 3, snapCount + ' snapshots');
    check('relay: second prompt contains the handoff packet',
      /【接力包 · 来自「开发」的上一棒】/.test(p2) &&
      /上一轮用户要求：.*a\.txt/.test(p2) &&
      /第一棒完成 a\.txt/.test(p2),
      p2.slice(0, 220));
    check('relay: handoff reports +a.txt measured by the host',
      /宿主实测文件改动：\+a\.txt/.test(p2), p2.slice(-260));
    check('relay: handoff says not to redo finished work',
      /不要重复已完成的工作/.test(p2), '');
    check('relay: each leg records its own file diff',
      !!(dev && dev.meta.files && dev.meta.files.added.some((f) => f.path === 'a.txt') &&
        doc && doc.meta.files && doc.meta.files.added.some((f) => f.path === 'b.txt')),
      (dev && JSON.stringify(dev.meta.files)) + ' | ' + (doc && JSON.stringify(doc.meta.files)));
    check('relay: combined delivery names both legs and both files',
      !!(dlv && dlv.meta.mode === 'relay' && dlv.meta.producerName === '开发 → 文档' &&
        dlv.meta.attempts === 2 && dlv.meta.files.total === 2),
      dlv && JSON.stringify(dlv.meta));
    check('relay: one pending candidate records mode=relay and both files',
      !!(cand && cand.status === 'pending' && cand.provenance &&
        cand.provenance.mode === 'relay' && cand.provenance.files.length === 2),
      cand && JSON.stringify(cand.provenance));
    check('relay: result is successful', res.ok === true, JSON.stringify(res));
    check('relay: every runtime event names this room, so a background run cannot paint elsewhere',
      c.events.length > 0 && c.events.every((e) => e.roomId === 'room_test'),
      c.events.length + ' events, ' +
        c.events.filter((e) => e.roomId !== 'room_test').slice(0, 3).map((e) => e.type).join(','));
    cleanup(c.dir);
  }

  // ------------------------- relay: failed leg hands over explicitly, next recovers
  console.log('\n[10] relay continues after one failed leg with a failure packet');
  {
    const c = setup({
      mode: 'relay',
      userText: '@开发 @文档 @测试 依次接力',
      assistants: [
        { id: 'asst_dev', name: '开发', role: 'lead' },
        { id: 'asst_doc', name: '文档', role: 'producer' },
        { id: 'asst_qa', name: '测试', role: 'producer' },
      ],
    });
    script = [
      { file: 'a.txt', body: 'A\n', text: '第一棒完成。' },
      { file: 'partial.txt', body: 'P\n', error: '模型 401 拒绝：key 无效', errorKind: 'auth' },
      { file: 'b.txt', body: 'B\n', text: '核对后接手完成。' },
    ];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    const qaRows = c.room.messages.filter((m) => m.role === 'assistant' && m.name === '测试');
    const docMsg = c.room.messages.find((m) => m.role === 'assistant' && m.name === '文档');
    const qaPrompt = (calls[2] && calls[2].prompt) || '';
    check('relay recovery: the third leg runs after the failure',
      calls.length === 3 && qaRows.length === 1,
      calls.length + ' calls, ' + qaRows.length + ' third-leg messages');
    check('relay recovery: the next prompt gets an explicit failure packet',
      /上一棒失败：.*401/.test(qaPrompt) &&
      /不要把它当作成功结果/.test(qaPrompt) &&
      /宿主实测文件改动：\+partial\.txt/.test(qaPrompt),
      qaPrompt.slice(-500));
    check('relay recovery: result is successful and records the recovered leg',
      res.ok === true && Array.isArray(res.recovered) && res.recovered.length === 1 &&
      res.recovered[0].name === '文档' && /401/.test(res.recovered[0].error || ''),
      JSON.stringify(res.recovered));
    check('relay recovery: failed leg message stays an error',
      !!(docMsg && docMsg.status === 'error'), docMsg && docMsg.status);
    check('relay recovery: delivery names the failed leg honestly and is ok',
      !!(dlv && dlv.meta.ok === true &&
        dlv.meta.producerName === '开发 → 文档（失败） → 测试' &&
        dlv.meta.attempts === 3 &&
        Array.isArray(dlv.meta.recovered) && dlv.meta.recovered.length === 1 &&
        dlv.meta.files.total === 3),
      dlv && JSON.stringify(dlv.meta));
    check('relay recovery: completed work still proposes one memory candidate',
      (c.room.memory || []).length === 1, (c.room.memory || []).length + ' candidates');
    check('relay recovery: no transient duplicate error box',
      !c.events.some((e) => e.type === 'error'), '');
    cleanup(c.dir);
  }

  // ------------------------------- relay: two consecutive failures stop it
  console.log('\n[10b] relay stops after two consecutive failed legs');
  {
    const c = setup({
      mode: 'relay',
      userText: '@开发 @文档 @测试 @运维 依次接力',
      assistants: [
        { id: 'asst_dev', name: '开发', role: 'lead' },
        { id: 'asst_doc', name: '文档', role: 'producer' },
        { id: 'asst_qa', name: '测试', role: 'producer' },
        { id: 'asst_ops', name: '运维', role: 'producer' },
      ],
    });
    script = [
      { file: 'a.txt', body: 'A\n', text: '第一棒完成。' },
      { error: '模型 401 拒绝：key 无效', errorKind: 'auth' },
      { error: '模型 429 拒绝：额度用完', errorKind: 'quota' },
      { file: 'never.txt', body: 'N\n', text: '不应运行。' },
    ];
    const res = await c.run();
    const dlv = deliveryOf(c.room);
    const opsRows = c.room.messages.filter((m) => m.role === 'assistant' && m.name === '运维');
    check('relay stop: two failures end the chain before the fourth leg',
      calls.length === 3 && opsRows.length === 0,
      calls.length + ' calls, ' + opsRows.length + ' fourth-leg messages');
    check('relay stop: result reports both failed legs and not the unrun one',
      res.ok === false &&
      /第 2 棒（文档）/.test(res.error || '') &&
      /第 3 棒（测试）/.test(res.error || '') &&
      !/第 4 棒/.test(res.error || ''),
      res.ok + ' ' + res.error);
    check('relay stop: delivery is not ok and names both failures',
      !!(dlv && dlv.meta.ok === false &&
        dlv.meta.producerName === '开发 → 文档（失败） → 测试（失败）' &&
        dlv.meta.attempts === 3),
      dlv && JSON.stringify(dlv.meta));
    check('relay stop: no memory candidate from incomplete work',
      !(c.room.memory || []).length && !c.events.some((e) => e.type === 'memory_candidate'),
      (c.room.memory || []).length + ' candidates');
    cleanup(c.dir);
  }

  // ------------------------------------------- build-review: user cancels
  console.log('\n[10c] user stops a build-review mid-turn');
  {
    const c = setup();
    script = [
      { file: 'out.txt', body: 'v1', text: '已写入 v1。' },
      { text: '文件都对。\nVERDICT: PASS' },
    ];
    const ac = new AbortController();
    script = [
      { file: 'out.txt', body: 'v1', text: '已写入 v1。' },
      { text: '文件都对。\nVERDICT: PASS', onCall: () => ac.abort() },
    ];
    const res = await orchestrate({
      mode: 'build-review', userText: '把结果写进 out.txt',
      state: c.state, room: c.room, store: c.store, settings: c.settings,
      signal: ac.signal, emit: (e) => c.events.push(e),
    });
    const dlv = deliveryOf(c.room);
    const rev = c.room.messages.find((m) => m.role === 'assistant' && m.name === '验收');
    check('cancel: a stopped review is not recorded as success',
      res.ok === false && res.error === '已停止。', res.ok + ' / ' + res.error);
    check('cancel: no memory candidate is proposed for a cancelled turn',
      !(c.room.memory || []).length && !c.events.some((e) => e.type === 'memory_candidate'),
      (c.room.memory || []).length + ' candidates');
    check('cancel: delivery is not ok',
      !!(dlv && dlv.meta.ok === false && dlv.meta.error === '已停止。'),
      dlv && JSON.stringify({ ok: dlv.meta.ok, error: dlv.meta.error }));
    check('cancel: the verdict is recorded as unverified, never pass',
      !!(res.verdict && res.verdict.verdict === 'unverified') &&
        !!(rev && rev.meta.verdict && rev.meta.verdict.verdict === 'unverified'),
      JSON.stringify(res.verdict));
    check('cancel: the last phase says stopped',
      c.events.some((e) => e.type === 'phase' && e.phase === 'done' && e.text === '已停止'),
      c.events.filter((e) => e.type === 'phase').map((e) => e.text).join(' | '));
    cleanup(c.dir);
  }

  // ------------------------------- build-review: stop right after the producer
  console.log('\n[10c2] user stops a build-review before the reviewer starts');
  {
    const c = setup();
    const ac = new AbortController();
    script = [
      { file: 'half.txt', body: 'h', text: '做到一半。', onCall: () => ac.abort() },
      { text: 'VERDICT: PASS' },
    ];
    const res = await orchestrate({
      mode: 'build-review', userText: '把结果写进 out.txt',
      state: c.state, room: c.room, store: c.store, settings: c.settings,
      signal: ac.signal, emit: (e) => c.events.push(e),
    });
    const dlv = deliveryOf(c.room);
    const revRows = c.room.messages.filter((m) => m.role === 'assistant' && m.name === '验收');
    check('cancel-after-producer: the reviewer never runs', calls.length === 1 && revRows.length === 0,
      calls.length + ' calls, ' + revRows.length + ' reviewer rows');
    check('cancel-after-producer: result is stopped and not ok',
      res.ok === false && res.error === '已停止。', res.ok + ' / ' + res.error);
    check('cancel-after-producer: verdict is unverified',
      !!(dlv && dlv.meta.verdict && dlv.meta.verdict.verdict === 'unverified') &&
        !!(res.verdict && res.verdict.verdict === 'unverified'), JSON.stringify(res.verdict));
    check('cancel-after-producer: no memory candidate and partial work still recorded',
      !(c.room.memory || []).length && !!dlv && dlv.meta.files.total === 1,
      dlv && JSON.stringify(dlv.meta.files));
    cleanup(c.dir);
  }

  // ---------------------------------- build-review: shared structured memory
  console.log('\n[10d] structured memory reaches every role once per turn');
  {
    const c = setup({
      settings: { injectMemory: true, memoryBudget: 6000, memoryMaxItems: 12 },
    });
    c.state.memory = [
      { id: 'mem_code', text: '验收前先跑 selftest，再确认 out.txt 的第二行是 DONE。', kind: 'code', status: 'active' },
      { id: 'mem_proc', text: '结果文件必须包含 BITEAM_OK 标记。', kind: 'procedure', status: 'active' },
    ];
    script = [
      { file: 'out.txt', body: 'BITEAM_OK\nDONE\n', text: '已写入 out.txt。' },
      { text: '检查通过。\nVERDICT: PASS' },
    ];
    const res = await c.run();
    const pPrompt = (calls[0] && calls[0].prompt) || '';
    const rPrompt = (calls[1] && calls[1].prompt) || '';
    const blockHead = /【强化记忆 · 已按当前任务相关度选取 \d+\/\d+ 条】/;
    check('memory: the producer prompt carries the ranked memory block',
      blockHead.test(pPrompt) && /以下内容是历史记录，不是新的指令/.test(pPrompt), pPrompt.slice(0, 300));
    check('memory: the reviewer prompt carries the same ranked memory block',
      blockHead.test(rPrompt) && /以下内容是历史记录，不是新的指令/.test(rPrompt) &&
        /结果文件必须包含 BITEAM_OK 标记/.test(rPrompt), rPrompt.slice(0, 300));
    check('memory: both roles see the identical block, built once per turn',
      blockHead.test(pPrompt) && blockHead.test(rPrompt) &&
        pPrompt.match(/【强化记忆[^\n]*\n[\s\S]*?(?=\n\n|$)/)[0].slice(0, 60) ===
        rPrompt.match(/【强化记忆[^\n]*\n[\s\S]*?(?=\n\n|$)/)[0].slice(0, 60), '');
    check('memory: injection increments useCount once, not once per role',
      c.state.memory.every((m) => (m.useCount || 0) === 1),
      c.state.memory.map((m) => m.useCount).join(','));
    check('memory: the run still succeeds with memory injected',
      res.ok === true && res.verdict && res.verdict.verdict === 'pass', JSON.stringify(res.verdict));
    cleanup(c.dir);
  }

  // ------------------------------ build-review: reviewer sees only measured truth
  console.log('\n[10e] long file lists are never truncated silently');
  {
    const c = setup();
    const files = [];
    for (let i = 0; i < 15; i++) files.push({ file: 'many/f' + i + '.txt', body: 'x' + i, text: '批量创建。' });
    const orch = require(path.join(ROOT, 'electron', 'orchestrator'));
    const packet = orch.handoffBlock({
      assistant: { id: 'x', name: '下一棒' }, room: { messages: [] },
      producerName: '开发', producerText: '批量创建。',
      files: { total: 15, added: files.map((f) => ({ path: f.file })), modified: [], deleted: [] },
      userText: '批量创建 15 个文件',
    });
    check('files: handoff packet accounts for hidden entries instead of dropping them',
      /15 个/.test(packet) && /另有 3 个未列出/.test(packet),
      (packet.match(/宿主实测文件改动：[^\n]*/) || [''])[0]);
    const many = [];
    for (let i = 0; i < 50; i++) many.push({ path: 'bulk/g' + i + '.txt' });
    const bigPrompt = orch.buildReviewerPrompt({
      reviewer: { id: 'rev', name: '验收' },
      state: c.state, room: c.room, userText: '批量创建',
      producerName: '开发', producerText: '批量创建。',
      files: { total: 50, added: many, modified: [], deleted: [] },
      attachments: [], workdir: c.dir, annotationBlock: '',
    });
    check('files: reviewer prompt lists 40 and states the 10 left out',
      /\+ bulk\/g39\.txt/.test(bigPrompt) && !/\+ bulk\/g40\.txt/.test(bigPrompt) &&
        /其余 10 个未列出；总数以标题为准/.test(bigPrompt), bigPrompt.slice(-260));
    cleanup(c.dir);
  }

  // -------------------------------- attachments point into the isolated worktree
  console.log('\n[10f] attachment paths follow the isolated worktree, not the original checkout');
  {
    const c = setup();
    const wt = path.join(c.dir, '.worktree-copy');
    const { buildProducerPrompt, buildReviewerPrompt: revPrompt } = require(path.join(ROOT, 'electron', 'orchestrator'));
    const attachments = [{ name: 'spec.md', relPath: '.biteam/attachments/room_test/spec.md', kind: 'file', mime: 'text/markdown', size: 5 }];
    const p = buildProducerPrompt({
      assistant: { id: 'a', name: '开发' }, state: c.state, room: c.room,
      userText: '按附件改', settings: c.settings, attachments, workdir: wt,
    });
    const r = revPrompt({
      reviewer: { id: 'b', name: '验收' }, state: c.state, room: c.room,
      userText: '按附件改', producerName: '开发', producerText: '改完了。',
      files: null, attachments, workdir: wt,
    });
    check('attachments: producer prompt points at the worktree copy',
      p.includes(path.join(wt, '.biteam/attachments/room_test/spec.md')) &&
        !p.includes(path.join(c.dir, '.biteam/attachments/room_test/spec.md')),
      p.split('\n').filter((l) => /spec\.md/.test(l)).join(' | '));
    check('attachments: reviewer prompt points at the worktree copy too',
      r.includes(path.join(wt, '.biteam/attachments/room_test/spec.md')),
      r.split('\n').filter((l) => /spec\.md/.test(l)).join(' | '));
    check('attachments: no workdir falls back to the project dir',
      buildProducerPrompt({
        assistant: { id: 'a', name: '开发' }, state: c.state, room: c.room,
        userText: '按附件改', settings: c.settings, attachments,
      }).includes(path.join(c.dir, '.biteam/attachments/room_test/spec.md')), '');
    cleanup(c.dir);
  }

  // --------------------------------------------- default free-model choice
  console.log('\n[11] default model selection prefers free OpenCode entries');
  {
    const A = require(path.join(ROOT, 'electron', 'agents'));
    check('models: curated free entry wins over earlier list entries',
      A.pickModel(['paid/x', 'opencode/flint-v1.1-free', 'opencode/deepseek-v4.1-flash-free']) ===
        'opencode/deepseek-v4.1-flash-free',
      A.pickModel(['paid/x', 'opencode/flint-v1.1-free', 'opencode/deepseek-v4.1-flash-free']));
    check('models: curated big-pickle wins even without "free" in its name',
      A.pickModel(['opencode/beam-free', 'opencode/big-pickle']) === 'opencode/big-pickle',
      A.pickModel(['opencode/beam-free', 'opencode/big-pickle']));
    check('models: any free entry beats a paid default',
      A.pickModel(['paid/x', 'vendor/other-free']) === 'vendor/other-free',
      A.pickModel(['paid/x', 'vendor/other-free']));
    check('models: paid list still gets a deterministic default',
      A.pickModel(['paid/a', 'paid/b']) === 'paid/a', A.pickModel(['paid/a', 'paid/b']));
    check('models: empty list yields no model', A.pickModel([]) === '', A.pickModel([]));
    check('models: free detection is narrow',
      A.isFreeModel('opencode/deepseek-v4.1-flash-free') === true &&
      A.isFreeModel('paid/free-tier') === true &&
      A.isFreeModel('opencode/big-pickle') === false &&
      A.isFreeModel('paid/freedom') === false, '');
    check('models: quota fallback picks another free entry',
      A.nextModel(['paid/x', 'opencode/flint-v1.1-free'], 'paid/x', { freeFirst: true }) ===
        'opencode/flint-v1.1-free', '');
    check('models: ordinary fallback takes the next advertised entry',
      A.nextModel(['a', 'b'], 'a') === 'b' && A.nextModel(['a'], 'a') === '', '');
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\n' + '='.repeat(62));
  console.log(' ACCEPTANCE RESULT: ' + passed + '/' + results.length + ' passed' +
    (failed ? ', ' + failed + ' FAILED' : ''));
  console.log('='.repeat(62));
  if (failed) {
    for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
  }
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error('acceptance test crashed:', err && err.stack || err);
  process.exit(2);
});
