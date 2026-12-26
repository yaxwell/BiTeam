#!/usr/bin/env node
'use strict';
/**
 * Blind test for cross-platform context.
 *
 * "Blind" here means: the assertions are written against invariants, not
 * against fixtures. The test does not know which sessions exist, what they
 * are called, or how many messages they hold — it discovers whatever is on
 * this machine and checks that the contract holds for all of it. If a store
 * is empty the check is SKIPPED, never silently passed.
 *
 *   node build/blind.js
 *   node build/blind.js --verbose
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const ctx = require(path.join(ROOT, 'electron', 'context'));
const { Store } = require(path.join(ROOT, 'electron', 'store'));
const { buildProducerPrompt, buildReviewerPrompt } = require(path.join(ROOT, 'electron', 'orchestrator'));

const VERBOSE = process.argv.includes('--verbose');
const results = [];
let skipped = 0;

function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log('  ' + mark + '  ' + name + (detail ? '  — ' + String(detail).slice(0, 120) : ''));
}

function skip(name, why) {
  skipped++;
  console.log('  SKIP  ' + name + (why ? '  — ' + why : ''));
}

function section(title) {
  console.log('\n[' + title + ']');
}

function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-blind-' + tag + '-'));
}

(async () => {
  /* ---------------------------------------------------------- 1. discovery */
  section('1 discovery');
  const sources = ctx.sources();
  const readable = sources.filter((s) => s.readable !== false);
  check('sources() returns every known store', readable.length >= 5,
    readable.map((s) => s.id).join(','));
  check('named-but-unreadable platforms are reported, not omitted',
    sources.filter((s) => s.readable === false).length === ctx.UNREADABLE.length,
    sources.filter((s) => s.readable === false).map((s) => s.id).join(','));
  check('every source reports existence explicitly',
    sources.every((s) => typeof s.exists === 'boolean' && typeof s.count === 'number'),
    readable.map((s) => s.id + '=' + s.count).join(' '));
  check('a store that exists but is empty is not called available',
    sources.every((s) => !(s.exists && s.count === 0 && s.available)), '');
  check('no source claims availability without a store',
    sources.every((s) => !s.available || s.exists), '');
  check('unreadable platforms are never marked available',
    sources.every((s) => s.readable !== false || s.available === false), '');

  const usable = sources.filter((s) => s.available);
  if (!usable.length) {
    skip('session contracts', '这台机器上没有任何可读的会话库');
  }

  /* ------------------------------------------------- 2. session invariants */
  section('2 session invariants');
  const picked = [];
  for (const src of usable) {
    const list = ctx.sessions(src.id, { limit: 5 });
    check(src.id + ': list returns rows', list.length > 0, list.length + ' 行');
    if (!list.length) continue;
    check(src.id + ': every row has id/title/count',
      list.every((r) => r.id && typeof r.title === 'string' && r.title.length > 0 && r.messages >= 0),
      '');
    check(src.id + ': ids are unique within the list',
      new Set(list.map((r) => r.id)).size === list.length,
      list.length + ' 行 / ' + new Set(list.map((r) => r.id)).size + ' 个 id');
    check(src.id + ': rows carry the source name',
      list.every((r) => r.source === src.id), '');
    picked.push({ src, row: list[0] });
  }

  /* --------------------------------------------------- 3. read contracts */
  section('3 read contracts');
  for (const { src, row } of picked) {
    const res = ctx.read(src.id, row.id);
    check(src.id + ': read succeeds', res.ok, res.error || '');
    if (!res.ok) continue;
    check(src.id + ': title matches the list row', res.title === row.title,
      JSON.stringify(res.title) + ' vs ' + JSON.stringify(row.title));
    check(src.id + ': message count matches the list row', res.messages.length === row.messages,
      res.messages.length + ' vs ' + row.messages);
    check(src.id + ': no empty message bodies',
      res.messages.every((m) => typeof m.text === 'string' && m.text.trim().length > 0), '');
    check(src.id + ': roles are only user/assistant',
      res.messages.every((m) => m.role === 'user' || m.role === 'assistant'),
      [...new Set(res.messages.map((m) => m.role))].join(','));
    check(src.id + ': source label present', !!res.sourceLabel, res.sourceLabel);
    // Reading twice must give identical bytes — no time-dependent output.
    const again = ctx.read(src.id, row.id);
    check(src.id + ': read is deterministic',
      JSON.stringify(again.messages) === JSON.stringify(res.messages), '');
  }

  /* ------------------------------------------------------- 4. error paths */
  section('4 error paths');
  check('unknown source is refused', ctx.read('nope', 'x').ok === false, ctx.read('nope', 'x').error);
  check('unknown session is refused',
    ctx.read(picked.length ? picked[0].src.id : 'opencode', 'definitely-not-a-session').ok === false, '');
  check('unknown source lists no sessions', ctx.sessions('nope').length === 0, '');
  check('parseBundle rejects non-JSON', ctx.parseBundle('{oops').ok === false, '');
  check('parseBundle rejects foreign JSON',
    ctx.parseBundle('{"hello":1}').ok === false, ctx.parseBundle('{"hello":1}').error);
  check('parseBundle rejects a bundle with no messages',
    ctx.parseBundle('{"format":"omnictx/1"}').ok === false, '');

  /* ------------------------------------------------------ 5. room entries */
  section('5 room entries');
  if (!picked.length) {
    skip('room entry contracts', '没有可读会话');
  } else {
    const { src, row } = picked[0];
    const read = ctx.read(src.id, row.id);
    const entry = ctx.toRoomEntry(read, { sessionId: row.id });
    check('entry carries a fresh id', /^ctx_/.test(entry.id), entry.id);
    check('entry keeps the source label', entry.sourceLabel === read.sourceLabel, entry.sourceLabel);
    check('entry keeps the session id for de-duplication', entry.sessionId === row.id, entry.sessionId);
    check('entry counts characters', entry.chars > 0, entry.chars + ' chars');
    check('entry keeps every message', entry.messages.length === read.messages.length, '');

    // Re-importing the same session must replace, not stack. This is the path
    // both the live import and the file import go through.
    const target = { id: 'r_dup', context: [] };
    const first = ctx.upsertContext(target, entry);
    const second = ctx.upsertContext(target, ctx.toRoomEntry(read, { sessionId: row.id }));
    check('first import adds one entry', first.replaced === false && target.context.length === 1, '');
    check('re-import replaces instead of stacking',
      second.replaced === true && target.context.length === 1, target.context.length + ' entries');
    const other = ctx.toRoomEntry(read, { sessionId: row.id + '-other' });
    ctx.upsertContext(target, other);
    check('a different session is kept alongside', target.context.length === 2, '');

    /* -------------------------------------------------- 6. prompt injection */
    section('6 prompt injection');
    const room = {
      id: 'r_blind', name: '盲测', projectDir: '/tmp/does-not-matter',
      messages: [{ role: 'user', text: '继续之前的工作', ts: Date.now() }],
      memory: [], context: [entry],
    };
    const state = { assistants: [], memory: [], tasks: [], rooms: [room] };
    const assistant = { id: 'a1', name: '开发者', agentId: 'opencode', model: '', instructions: '' };
    const settings = { injectMemory: true };

    const prompt = buildProducerPrompt({ assistant, state, room, userText: '继续', settings });
    check('producer prompt contains the imported block',
      prompt.indexOf('已导入的外部任务上下文') !== -1, '');
    check('producer prompt names the origin platform',
      prompt.indexOf(entry.sourceLabel) !== -1, entry.sourceLabel);

    // Take a distinctive slice of the real transcript and require it verbatim.
    const sample = entry.messages[0].text.slice(0, 24).trim();
    check('producer prompt carries real text from the other platform',
      sample.length > 0 && prompt.indexOf(sample) !== -1, JSON.stringify(sample));

    const reviewer = buildReviewerPrompt({
      reviewer: { name: '验收', instructions: '' }, state, room,
      userText: '继续', producerName: '开发者', producerText: '做完了',
      files: { total: 0, added: [], modified: [], deleted: [] },
    });
    check('reviewer sees the same imported context',
      reviewer.indexOf('已导入的外部任务上下文') !== -1, '');

    const noCtx = buildProducerPrompt({
      assistant, state, room: Object.assign({}, room, { context: [] }), userText: '继续', settings,
    });
    check('no context means no empty section', noCtx.indexOf('已导入的外部任务上下文') === -1, '');

    /* ------------------------------------------------------- 7. budget */
    section('7 budget');
    const many = [];
    for (let i = 0; i < 8; i++) {
      many.push({
        id: 'ctx_' + i, source: 'x', sourceLabel: 'X', sessionId: 's' + i, title: 't' + i,
        dir: '', ts: 0, importedAt: 0, chars: 4000,
        messages: [{ role: 'user', text: ('内容' + i + ' ').repeat(3000) }],
      });
    }
    const bigRoom = Object.assign({}, room, { context: many });
    const block = ctx.contextBlock(bigRoom);
    check('context block is capped', block.length < 9000, block.length + ' chars');
    check('at most four blocks are used',
      (block.match(/— 来源：/g) || []).length <= 4, (block.match(/— 来源：/g) || []).length + ' blocks');
    check('the newest block wins', block.indexOf('t7') !== -1 && block.indexOf('t0') === -1, '');
  }

  /* ---------------------------------------------------- 8. bundle round trip */
  section('8 bundle round trip');
  const room2 = {
    id: 'r2', name: '订单页适配', projectDir: '/tmp/shop',
    messages: [
      { role: 'user', text: '把支付栏改成安全区适配', ts: 1 },
      { role: 'assistant', name: '开发', text: '已改 order.css', ts: 2, status: 'ok',
        meta: { files: { total: 1, added: [], modified: [{ path: 'order.css' }], deleted: [] } } },
      { role: 'assistant', name: '验收', text: 'VERDICT: PASS', ts: 3, status: 'ok',
        meta: { verdict: { verdict: 'pass', reason: '' } } },
    ],
    memory: [{ id: 'm1', text: '不要写 BOM' }],
    context: picked.length ? [ctx.toRoomEntry(ctx.read(picked[0].src.id, picked[0].row.id))] : [],
  };
  const bundleState = {
    memory: [{ id: 'gm1', text: '统一用 pnpm' }],
    tasks: [{ id: 't1', roomId: 'r2', title: '补 iPhone SE 适配', status: 'todo' },
      { id: 't9', roomId: 'other', title: '不属于这个群聊', status: 'todo' }],
    rooms: [room2],
  };
  const bundle = ctx.buildBundle({ room: room2, state: bundleState, app: { name: 'BiTeam', version: require(path.join(ROOT, 'package.json')).version } });
  const json = JSON.stringify(bundle);
  const parsed = ctx.parseBundle(json);

  check('bundle parses back', parsed.ok, parsed.error || '');
  check('bundle keeps every message', parsed.bundle.messages.length === 3, '');
  check('bundle keeps file change sets',
    !!(parsed.bundle.messages[1].files && parsed.bundle.messages[1].files.total === 1), '');
  check('bundle keeps verdicts', parsed.bundle.messages[2].verdict.verdict === 'pass', '');
  check('bundle keeps memory scopes apart',
    parsed.bundle.memory.global.length === 1 && parsed.bundle.memory.room.length === 1,
    JSON.stringify(parsed.bundle.memory));
  check('bundle only carries this room\'s tasks',
    parsed.bundle.tasks.length === 1 && parsed.bundle.tasks[0].title.indexOf('iPhone') !== -1,
    JSON.stringify(parsed.bundle.tasks));
  check('bundle records the exporting platform', /darwin|win32|linux/.test(parsed.bundle.platform),
    parsed.bundle.platform);
  check('bundle keeps imported context', parsed.bundle.context.length === room2.context.length, '');

  const flat = ctx.bundleToMessages(parsed.bundle, { maxChars: 24000 });
  check('flatten keeps order and roles',
    flat.length === 3 && flat[0].role === 'user' && flat[1].role === 'assistant', flat.length + ' msgs');
  check('flatten preserves text verbatim',
    flat[0].text === '把支付栏改成安全区适配', JSON.stringify(flat[0].text));

  const capped = ctx.bundleToMessages(parsed.bundle, { maxChars: 10 });
  check('flatten respects the char budget',
    capped.reduce((n, m) => n + m.text.length, 0) <= 10,
    capped.reduce((n, m) => n + m.text.length, 0) + ' chars');

  /* --------------------------------------------- 9. two-machine collaboration */
  section('9 two machines');
  const dirA = tmpdir('a');
  const dirB = tmpdir('b');
  const storeA = new Store(dirA);
  const storeB = new Store(dirB);

  const roomA = storeA.createRoom({ name: '甲机群聊', projectDir: '/tmp/shop' });
  roomA.messages.push({ id: 'm1', role: 'user', text: '先定方案：用 env() 做安全区', ts: Date.now() });
  // A produced turn with a real change set and a reviewer verdict: both must
  // survive the trip, otherwise the other machine loses the delivery facts.
  roomA.messages.push({
    id: 'm2', role: 'assistant', name: '开发', text: '已改 order.css', ts: Date.now(), status: 'ok',
    meta: { files: { total: 2, added: [], modified: [{ path: 'order.css' }, { path: 'index.html' }], deleted: [] } },
  });
  roomA.messages.push({
    id: 'm3', role: 'assistant', name: '验收', text: 'VERDICT: PASS', ts: Date.now(), status: 'ok',
    meta: { verdict: { verdict: 'pass', reason: '' } },
  });
  if (picked.length) {
    const e = ctx.toRoomEntry(ctx.read(picked[0].src.id, picked[0].row.id), { sessionId: picked[0].row.id });
    roomA.context.push(e);
  }
  storeA.get().memory.push({ id: 'g1', text: '只用 CSS，不引入依赖' });
  roomA.memory.push({ id: 'r1', text: '支付栏只动 padding-bottom' });
  storeA.get().tasks.push({ id: 'k1', roomId: roomA.id, title: '补 SE 适配', status: 'todo' });
  storeA.save();

  const exported = ctx.buildBundle({
    room: storeA.room(roomA.id), state: storeA.get(), app: { name: 'BiTeam', version: require(path.join(ROOT, 'package.json')).version },
  });
  const file = path.join(dirA, 'ctx.json');
  fs.writeFileSync(file, JSON.stringify(exported, null, 2));

  // Machine B has never seen machine A: new store, new room, only the file.
  const roomB = storeB.createRoom({ name: '乙机群聊', projectDir: '/tmp/other' });
  const inbound = ctx.parseBundle(fs.readFileSync(file, 'utf8'));
  check('second machine can parse the file', inbound.ok, inbound.error || '');

  const msgs = ctx.bundleToMessages(inbound.bundle, { maxChars: 24000 });
  const entryB = ctx.toRoomEntry({
    source: 'file', sourceLabel: '上下文包', id: 'ctx', title: inbound.bundle.room.name,
    dir: inbound.bundle.room.projectDir, ts: inbound.bundle.exportedAt, messages: msgs,
  }, { sessionId: 'ctx.json' });
  roomB.context.push(entryB);
  const merged = ctx.mergeBundle(storeB.get(), roomB, inbound.bundle);
  storeB.save();

  const reloaded = new Store(dirB).get();
  const roomB2 = reloaded.rooms[0];
  check('second machine persisted the imported context', roomB2.context.length === 1, '');
  check('second machine sees the original transcript text',
    roomB2.context[0].messages.some((m) => m.text.indexOf('先定方案') !== -1), '');
  check('global memory stays global after import',
    merged.addedGlobal.length === 1 &&
    reloaded.memory.some((m) => m.text === '只用 CSS，不引入依赖'),
    merged.addedGlobal.length + ' 条全局');
  check('room memory stays in the room after import',
    merged.addedMemory.length === 1 &&
    roomB2.memory.some((m) => m.text === '支付栏只动 padding-bottom'),
    merged.addedMemory.length + ' 条本群聊');
  check('tasks crossed the machine boundary',
    merged.addedTasks.length === 1 && reloaded.tasks.some((t) => t.title === '补 SE 适配'), '');
  check('importing the same bundle twice does not duplicate',
    (() => {
      const again = ctx.mergeBundle(storeB.get(), roomB2, inbound.bundle);
      return again.addedMemory.length === 0 && again.addedTasks.length === 0;
    })(), '');

  const promptB = buildProducerPrompt({
    assistant: { id: 'a2', name: '乙机助手', agentId: 'opencode', model: '', instructions: '' },
    state: reloaded, room: roomB2, userText: '接着做', settings: { injectMemory: true },
  });
  check('second machine\'s prompt contains the carried context',
    promptB.indexOf('先定方案') !== -1 && promptB.indexOf('已导入的外部任务上下文') !== -1, '');

  const carried = roomB2.context[0].messages;
  check('the other machine\'s file change set survived',
    !!carried.find((m) => m.files && m.files.total === 2 &&
      (m.files.modified || []).indexOf('order.css') !== -1),
    JSON.stringify(carried.map((m) => m.files && m.files.total)));
  check('the other machine\'s verdict survived',
    !!carried.find((m) => m.verdict === 'pass'), '');
  check('prompt tells the agent what the other machine changed',
    promptB.indexOf('这次改了 2 个文件') !== -1 && promptB.indexOf('验收结论：通过') !== -1, '');

  /* ---------------------------------------------------- 10. platform mix */
  section('10 mixed platforms');
  if (usable.length < 2) {
    skip('two different platforms in one room', '这台机器上只有一个平台有会话');
  } else {
    const a = usable[0];
    const b = usable[1];
    const ra = ctx.read(a.id, ctx.sessions(a.id, { limit: 1 })[0].id);
    const rb = ctx.read(b.id, ctx.sessions(b.id, { limit: 1 })[0].id);
    const mixed = Object.assign({}, room2, {
      context: [ctx.toRoomEntry(ra), ctx.toRoomEntry(rb)],
    });
    const blk = ctx.contextBlock(mixed);
    check('both platforms appear in the prompt block',
      blk.indexOf(a.label) !== -1 && blk.indexOf(b.label) !== -1, a.label + ' + ' + b.label);
    check('each block is attributed separately',
      (blk.match(/— 来源：/g) || []).length === 2, (blk.match(/— 来源：/g) || []).length + ' blocks');
    const sa = ra.messages[0].text.slice(0, 16).trim();
    const sb = rb.messages[0].text.slice(0, 16).trim();
    check('text from both platforms survives into the prompt',
      (!sa || blk.indexOf(sa) !== -1) && (!sb || blk.indexOf(sb) !== -1), '');
  }

  /* --------------------------------------------------------- 11. read-only */
  section('11 read-only guarantee');
  for (const src of usable) {
    const before = statOf(src.root);
    ctx.sessions(src.id, { limit: 3 });
    if (ctx.sessions(src.id, { limit: 1 }).length) {
      ctx.read(src.id, ctx.sessions(src.id, { limit: 1 })[0].id);
    }
    const after = statOf(src.root);
    check(src.id + ': source store unchanged by reading',
      before === after, before + ' → ' + after);
  }

  /* ----------------------------------------- 12. ZCode synthetic messages */
  section('12 ZCode visibility filter');
  const zcSrc = sources.find((s) => s.id === 'zcode');
  if (!zcSrc || !zcSrc.available) {
    skip('ZCode synthetic-message filter', '这台机器上没有 ZCode 会话库');
  } else {
    const zRow = ctx.sessions('zcode', { limit: 1 })[0];
    const zRes = ctx.read('zcode', zRow.id);
    const SYNTH = [
      /^# Environment\b/,
      /^You are powered by the model named\b/,
      /^Available agent types for the Agent tool:/,
      /^<INSTRUCTIONS>/,
    ];
    check('ZCode read never contains model-only preamble messages',
      zRes.ok && zRes.messages.every((m) => !SYNTH.some((re) => re.test(m.text))),
      zRes.messages.length + ' 条有效消息');
    // The raw table does contain them; prove the filter is doing work rather
    // than the store simply having none.
    let rawSynthetic = 0;
    try {
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(ctx.zcodeDbPath(), { readOnly: true });
      const row = db.prepare(
        'select count(*) n from message where json_extract(data, \'$.synthetic\') = 1'
      ).get();
      rawSynthetic = Number(row && row.n) || 0;
      db.close();
    } catch (_) { rawSynthetic = -1; }
    if (rawSynthetic > 0) {
      check('ZCode store really does contain synthetic rows (filter is non-trivial)',
        rawSynthetic > 0, rawSynthetic + ' 条 synthetic 已跳过');
    } else {
      skip('ZCode synthetic rows present in raw store', '原始库里没有 synthetic 行');
    }
  }

  /* --------------------------------------------- 13. verdict parser truth */
  section('13 verdict parser');
  const { parseVerdict } = require(path.join(ROOT, 'electron', 'orchestrator'));
  const vCases = [
    ['plain PASS', '检查通过。\nVERDICT: PASS', 'pass'],
    ['plain FAIL keeps its reason', '缺测试。\nVERDICT: FAIL: 没有测试', 'fail'],
    ['echoed contract cannot fake a PASS', '格式示例：\nVERDICT: PASS\nVERDICT: FAIL: <一句话说明哪里没通过>', 'unverified'],
    ['quoted two-line contract alone', 'VERDICT: PASS\nVERDICT: FAIL: <一句话说明哪里没通过>', 'unverified'],
    ['real FAIL after an echo of PASS', '格式是 VERDICT: PASS 或 VERDICT: FAIL: 原因\n\n实际：\nVERDICT: FAIL: 文件没建', 'fail'],
    ['real PASS with a reason beats later template text',
      '检查完成。\nVERDICT: PASS: 文件齐全\n\n（格式示意：VERDICT: FAIL: <原因>）', 'pass'],
    ['inline mention is not a verdict', '我给出的结论是 VERDICT: PASS 这样。', 'unverified'],
    ['bold-wrapped standalone line', '  **VERDICT: PASS**  ', 'pass'],
    ['blockquote verdict', '> VERDICT: PASS\n\n结论：\nVERDICT: FAIL: 单元测试失败', 'fail'],
    ['no verdict at all', '看起来没问题，我没跑测试。', 'unverified'],
  ];
  for (const [label, text, want] of vCases) {
    const got = parseVerdict(text).verdict;
    check('verdict: ' + label, got === want, got + ' (want ' + want + ')');
  }

  /* ----------------------------------- 14. preview containment + sanitiser */
  section('14 preview containment');
  const fsview = require(path.join(ROOT, 'electron', 'fsview'));
  const sandbox = tmpdir('fsview');
  const proj = path.join(sandbox, 'proj');
  const outside = path.join(sandbox, 'outside');
  fs.mkdirSync(proj);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP-SECRET-OUTSIDE-TREE');
  fs.writeFileSync(path.join(proj, 'inside.txt'), 'inside-ok');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(proj, 'leak.txt'));
  fs.symlinkSync(outside, path.join(proj, 'leakdir'));
  fs.symlinkSync(path.join(proj, 'inside.txt'), path.join(proj, 'safe-link.txt'));

  const leakFile = fsview.preview(proj, 'leak.txt');
  check('symlink to an outside file is refused', leakFile.ok === false && leakFile.code === 'EOUTSIDE',
    leakFile.ok ? 'LEAKED: ' + String(leakFile.text).slice(0, 40) : leakFile.code);
  const leakDir = fsview.preview(proj, 'leakdir/secret.txt');
  check('path through a symlinked directory is refused',
    leakDir.ok === false && leakDir.code === 'EOUTSIDE',
    leakDir.ok ? 'LEAKED: ' + String(leakDir.text).slice(0, 40) : leakDir.code);
  let listLeak = null;
  try { listLeak = fsview.listDir(proj, 'leakdir'); } catch (e) { listLeak = { ok: false, code: e.code }; }
  check('listing a symlinked outside directory is refused',
    listLeak && listLeak.ok === false && listLeak.code === 'EOUTSIDE', '');
  check('symlink inside the tree still works',
    fsview.preview(proj, 'safe-link.txt').ok === true, '');
  const listing = fsview.listDir(proj, '');
  const links = listing.entries.filter((e) => e.type === 'link');
  check('escaping links are flagged in the listing',
    links.filter((e) => e.escaped).length === 2, links.map((e) => e.name + ':' + !!e.escaped).join(','));
  check('dotfiles are classified as text, not binary',
    fsview.kindOf(path.join(proj, '.env')) === 'text'
      && fsview.kindOf(path.join(proj, '.gitignore')) === 'text', '');

  const html = [
    '<html><head>',
    '<base href="https://evil.example/">',
    '<meta http-equiv="refresh" content="0;url=https://evil.example/">',
    '<link rel="stylesheet" href="https://evil.example/x.css">',
    '<link rel="preload" href="https://evil.example/x.js" as="script">',
    '<style>@import url("https://evil.example/a.css"); .a{background:url(https://evil.example/b.png)}</style>',
    '<script>alert(1)</script></head>',
    '<body onload="alert(2)">',
    '<iframe src="https://evil.example/f"></iframe>',
    '<object data="https://evil.example/o"></object>',
    '<embed src="https://evil.example/e">',
    '<img src="https://evil.example/i.png" srcset="https://evil.example/2x.png 2x">',
    '<form action="https://evil.example/post"><input></form>',
    '<video poster="https://evil.example/p.jpg"><source src="https://evil.example/v.mp4"></video>',
    '</body></html>',
  ].join('');
  fs.writeFileSync(path.join(proj, 'page.html'), html);
  const prev = fsview.preview(proj, 'page.html');
  check('html preview builds', prev.ok === true, prev.error || '');
  if (prev.ok) {
    const out = prev.html;
    const vectors = {
      'no script': /<script/i,
      'no <base>': /<base\b/i,
      'no meta refresh': /http-equiv\s*=\s*["']?refresh/i,
      'no iframe': /<iframe\b/i,
      'no object': /<object\b/i,
      'no embed': /<embed\b/i,
      'no srcset': /\ssrcset\s*=/i,
      'no external form action': /action\s*=\s*["']https?:/i,
      'no css @import': /@import/i,
      'no css external url()': /url\(\s*["']?https?:/i,
      'no inline handler': /\son(load|error)\s*=/i,
      'no external host anywhere': /evil\.example/i,
      'no external media': /(poster|src)\s*=\s*["']https?:/i,
    };
    for (const [name, re] of Object.entries(vectors)) {
      check('html preview: ' + name, !re.test(out), re.test(out) ? (out.match(re) || [''])[0] : '');
    }
    check('html preview keeps a restrictive CSP',
      /default-src 'none'/.test(out) && /object-src 'none'/.test(out) && /base-uri 'none'/.test(out), '');
  }
  fs.rmSync(sandbox, { recursive: true, force: true });

  /* -------------------------------------------- 15. delivery diff coverage */
  section('15 delivery diff coverage');
  const diffs = require(path.join(ROOT, 'electron', 'diffs'));
  const dproj = tmpdir('diffs');
  for (const d of ['build', 'dist', 'out', 'src', 'node_modules', '.git']) {
    fs.mkdirSync(path.join(dproj, d), { recursive: true });
  }
  fs.writeFileSync(path.join(dproj, 'src', 'a.js'), 'a');
  fs.writeFileSync(path.join(dproj, 'build', 'make.js'), 'one');
  fs.writeFileSync(path.join(dproj, 'dist', 'bundle.js'), 'one');
  fs.writeFileSync(path.join(dproj, 'node_modules', 'x.js'), 'one');
  fs.writeFileSync(path.join(dproj, '.git', 'HEAD'), 'ref');
  const before = diffs.snapshot(dproj);
  fs.writeFileSync(path.join(dproj, 'src', 'a.js'), 'a2');
  fs.writeFileSync(path.join(dproj, 'build', 'make.js'), 'two!!');
  fs.writeFileSync(path.join(dproj, 'dist', 'bundle.js'), 'two!!');
  fs.writeFileSync(path.join(dproj, 'node_modules', 'x.js'), 'two!!');
  const after = diffs.snapshot(dproj);
  const cmp = diffs.compare(before, after);
  const paths = cmp.modified.map((f) => f.path);
  check('a change under src/ is reported', paths.indexOf('src/a.js') !== -1, paths.join(','));
  check('a change under build/ is reported', paths.indexOf('build/make.js') !== -1, paths.join(','));
  check('a change under dist/ is reported', paths.indexOf('dist/bundle.js') !== -1, paths.join(','));
  check('dependency changes stay out of the delivery card',
    paths.indexOf('node_modules/x.js') === -1, paths.join(','));
  fs.rmSync(dproj, { recursive: true, force: true });

  /* ------------------------------------- 15b agent scratch dirs stay out */
  section('15b agent scratch dirs');
  const sproj = tmpdir('scratch');
  // ZCode creates these the moment it starts, before the model does anything.
  // They must never look like a deliverable.
  for (const d of ['.v2c/plugin_root', '.video_agent/plugin_root', '.biteam/attachments/room_1', 'out', 'src']) {
    fs.mkdirSync(path.join(sproj, d), { recursive: true });
  }
  fs.writeFileSync(path.join(sproj, '.v2c', 'plugin_root', 'cache.bin'), 'x');
  fs.writeFileSync(path.join(sproj, '.video_agent', 'plugin_root', 'cache.bin'), 'x');
  // Composer attachments are inputs copied into the project, not deliverables.
  fs.writeFileSync(path.join(sproj, '.biteam', 'attachments', 'room_1', 'shot.png'), 'x');
  fs.writeFileSync(path.join(sproj, 'out', 'artifact.js'), 'x');
  fs.writeFileSync(path.join(sproj, 'src', 'a.js'), 'x');
  const ssnap = diffs.snapshot(sproj);
  const skeys = Array.from(ssnap.keys());
  check('ZCode plugin dirs are not part of the delivery set',
    !skeys.some((k) => k.startsWith('.v2c/') || k.startsWith('.video_agent/')), skeys.join(','));
  check('composer attachments stay out of the delivery card',
    !skeys.some((k) => k.startsWith('.biteam/')), skeys.join(','));
  check('a user build output named out/ is still reported',
    skeys.indexOf('out/artifact.js') !== -1, skeys.join(','));
  check('real source next to the scratch dirs is still reported',
    skeys.indexOf('src/a.js') !== -1, skeys.join(','));
  fs.rmSync(sproj, { recursive: true, force: true });

  /* ----------------------------------------------------- 16. argv building */
  section('16 adapter argv');
  const agentsMod = require(path.join(ROOT, 'electron', 'agents'));
  const zcodeArgs = agentsMod.buildArgs(agentsMod.byId('zcode').runTemplate, {
    prompt: 'P', model: '', cwd: '/tmp/x',
  });
  check('ZCode template never emits an empty argv element',
    zcodeArgs.every((a) => a !== ''), JSON.stringify(zcodeArgs));
  check('ZCode template passes --cwd', zcodeArgs.indexOf('--cwd') !== -1
    && zcodeArgs[zcodeArgs.indexOf('--cwd') + 1] === '/tmp/x', JSON.stringify(zcodeArgs));
  const zcodeResume = agentsMod.buildArgs(agentsMod.byId('zcode').runTemplate, {
    prompt: 'P', model: '', cwd: '/tmp/x', sessionId: 'sess_1',
  });
  check('ZCode template resumes an existing session',
    zcodeResume.indexOf('--resume') !== -1
      && zcodeResume[zcodeResume.indexOf('--resume') + 1] === 'sess_1', JSON.stringify(zcodeResume));
  const emptyModel = agentsMod.buildArgs(['-m', '{model}', '-p', '{prompt}'], {
    prompt: 'P', model: '',
  });
  check('an unset model drops its flag too', JSON.stringify(emptyModel) === JSON.stringify(['-p', 'P']),
    JSON.stringify(emptyModel));
  check('an unset model never leaves a dangling flag at the end',
    !emptyModel.some((a, i) => /^-[A-Za-z]/.test(a) && i === emptyModel.length - 1),
    JSON.stringify(emptyModel));
  check('ZCode is in the catalog and marked verified',
    !!agentsMod.byId('zcode') && !!agentsMod.byId('zcode').verified, '');

  /* ------------------------------------- 16b interpreter adapters use node */
  section('16b interpreter adapters launch through node');
  // A .cjs adapter is a script, not a binary. On macOS the kernel honours the
  // shebang, so a runner that ignores `interpreter` still works there; on
  // Windows there is no shebang handling and the same bug surfaces as
  // "cannot execute". The fixture removes the accident: the script is written
  // without the execute bit, so only an explicit `node <script>` can run it.
  {
    const { runTurn } = require(path.join(ROOT, 'electron', 'runner'));
    const dir = tmpdir('interp');
    const script = path.join(dir, 'fake-cli.cjs');
    fs.writeFileSync(script, "'use strict';\nprocess.stdout.write('INTERP_OK');\n");
    try { fs.chmodSync(script, 0o644); } catch (_) {}

    const specOf = (interpreter) => ({
      id: 'fake-interp', label: 'Fake', bins: [script], interpreter,
      runTemplate: ['{prompt}'], jsonEvents: false, jsonSingle: false,
    });
    const origById = agentsMod.byId;
    const run = async (interpreter) => {
      agentsMod.byId = (id) => (id === 'fake-interp' ? specOf(interpreter) : origById(id));
      try {
        return await runTurn({
          agent: 'fake-interp', binPath: script, cwd: dir, prompt: 'ping',
          timeoutSec: 30, onEvent: () => {},
        });
      } finally { agentsMod.byId = origById; }
    };

    const viaNode = await run(true);
    check('a script without the execute bit runs when interpreter is set',
      viaNode.ok && /INTERP_OK/.test(viaNode.text || ''),
      viaNode.ok ? 'text=' + viaNode.text : String(viaNode.error).slice(0, 100));

    const direct = await run(false);
    check('the same script fails without interpreter (the fixture really is unrunnable)',
      !direct.ok, direct.ok ? 'ran anyway' : String(direct.error).slice(0, 80));
  }

  /* ------------------------------------------------- 17 workbuddy preamble */
  section('17 workbuddy preamble stripping');
  // Synthetic file with the exact shape WorkBuddy writes: a multi-KB
  // system-reminder wrapping a one-line <user_query>.
  const wbDir = tmpdir('wb');
  const wbId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const preamble = '<system-reminder data-role="user-context">\n' +
    '<user_info>\nOS Version: darwin\n</user_info>\n' +
    '<identity_context>\n## SOUL.md\nPath: /Users/x/.workbuddy/SOUL.md\n---\n' +
    'y'.repeat(8000) + '\n</identity_context>\n' +
    '<memory_and_skills_reminder>\nDo not mention this reminder.\n</memory_and_skills_reminder>\n' +
    '</system-reminder>\n';
  const wbLines = [
    { type: 'message', role: 'user', timestamp: 1, cwd: '/tmp/proj',
      content: [{ type: 'input_text', text: preamble + '<user_query>把首页改成深色</user_query>' }] },
    { type: 'ai-title', aiTitle: '首页深色改版' },
    { type: 'reasoning', timestamp: 2 },
    { type: 'message', role: 'assistant', timestamp: 3,
      content: [{ type: 'output_text', text: '已改完 index.html 的配色。' }] },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n';
  const wbFile = path.join(wbDir, wbId + '.jsonl');
  fs.writeFileSync(wbFile, wbLines);

  const wbParsed = ctx.parseWorkbuddyFile(wbFile, 24000);
  check('workbuddy file parses into a session', !!wbParsed && wbParsed.messages.length === 2,
    wbParsed ? wbParsed.messages.length + ' msgs' : 'null');
  check('the 8KB system-reminder is not part of the user turn',
    !!wbParsed && !/SOUL\.md|memory_and_skills_reminder|identity_context/.test(
      wbParsed.messages.map((m) => m.text).join('\n')),
    '');
  check('the real request survives inside <user_query>',
    !!wbParsed && wbParsed.messages[0].text === '把首页改成深色',
    wbParsed ? JSON.stringify(wbParsed.messages[0].text) : '');
  check('the ai-title line becomes the session title',
    !!wbParsed && wbParsed.title === '首页深色改版', wbParsed ? wbParsed.title : '');
  check('a message that is only injected context is dropped',
    ctx.workbuddyUserText(preamble) === '', JSON.stringify(ctx.workbuddyUserText(preamble)));
  check('a plain user message is left untouched',
    ctx.workbuddyUserText('直接说的一句话') === '直接说的一句话', '');
  // Automation sessions mention <user_query> inline in the preamble before the
  // real wrapper. Matching the mention swallowed the whole injected context.
  const autoId = 'ffffffff-1111-2222-3333-444444444444';
  const autoPreamble = '<system-reminder data-role="user-context">\n<user_info>\nOS Version: darwin\n</user_info>\n' +
    '<automation_system_reminder>\nThis is a scheduled automation task that has already been triggered. ' +
    'The task instructions are provided in <user_query>.\nDo not create a new automation for any trigger ' +
    'time, trigger date, or recurrence described in <user_query>; perform the task now.\n' +
    '</automation_system_reminder>\n<connector-status>\nagent-mail: connected\n</connector-status>\n' +
    '<system-reminder data-role="additional-data">\n<current_time>\nMonday, December 7, 2026\n</current_time>\n</system-reminder>\n';
  const autoFile = path.join(wbDir, autoId + '.jsonl');
  fs.writeFileSync(autoFile, [
    { type: 'message', role: 'user', timestamp: 1, cwd: '/tmp/proj',
      content: [{ type: 'input_text', text: autoPreamble + '<user_query>检查今日积分领取状态</user_query>' }] },
    { type: 'message', role: 'assistant', timestamp: 2,
      content: [{ type: 'output_text', text: '今日积分未领取。' }] },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n');
  const autoParsed = ctx.parseWorkbuddyFile(autoFile, 24000);
  check('an inline <user_query> mention does not swallow the preamble',
    !!autoParsed && autoParsed.messages[0].text === '检查今日积分领取状态',
    autoParsed ? JSON.stringify(autoParsed.messages[0].text).slice(0, 140) : 'null');
  check('automation preambles leave no system-reminder residue',
    !!autoParsed && !/system-reminder|automation_system_reminder|connector-status|current_time/.test(
      autoParsed.messages.map((m) => m.text).join('\n')), '');
  // A file larger than the read cap must still yield its tail, not vanish.
  const bigFile = path.join(wbDir, 'big.jsonl');
  const filler = JSON.stringify({ type: 'message', role: 'assistant', timestamp: 1,
    content: [{ type: 'output_text', text: 'z'.repeat(2000) }] }) + '\n';
  fs.writeFileSync(bigFile, filler.repeat(40) + wbLines.split('\n').slice(0, 2).join('\n') + '\n');
  const bigParsed = ctx.parseWorkbuddyFile(bigFile, 24000, 0, 12000);
  check('an oversized transcript is read from the tail, not skipped',
    !!bigParsed && bigParsed.messages.length > 0, bigParsed ? bigParsed.messages.length + ' msgs' : 'null');
  fs.rmSync(wbDir, { recursive: true, force: true });

  /* --------------------------------------------- 17b deepseek harness log */
  section('17b deepseek harness session log');
  // dsh appends a concatenated zstd stream whose frames can split a JSON line.
  // Build the fixture with the split deliberately inside the assistant text.
  const dshDir = tmpdir('dsh');
  const dshId = 'session-11111111-2222-3333-4444-555555555555';
  const dshSessionDir = path.join(dshDir, '--tmp-dsh-proj--', dshId);
  fs.mkdirSync(dshSessionDir, { recursive: true });
  const dshEvents = [
    { type: 'session', version: 4, id: dshId, createdAt: 1, cwd: '/tmp/dsh-proj' },
    { type: 'user/message', time: 1,
      data: { source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt' },
        content: [{ type: 'text', text: 'Current runtime context. This snapshot supersedes earlier ones.' }] } },
    { type: 'user/message', time: 2,
      data: { source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '<system-reminder>skills</system-reminder>' }] } },
    { type: 'user/message', time: 3,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '把导入功能修好' }] } },
    { type: 'assistant/message', time: 4,
      data: { message: { content: [
        { type: 'reasoning', text: '先定位' },
        { type: 'tool-call', name: 'write', arguments: '{}' },
      ] } } },
    { type: 'tool/call', time: 5, data: { name: 'write', arguments: '{}' } },
    { type: 'tool/result', time: 6, data: { message: { content: [{ type: 'text', text: 'Created file' }] } } },
    { type: 'assistant/message', time: 7,
      data: { message: { content: [
        { type: 'reasoning', text: '完成' },
        { type: 'text', text: '已修复并验证。' },
      ] } } },
    { type: 'session/title', time: 8, data: { title: '导入功能修复' } },
    { type: 'user/message', time: 9,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '再跑一遍全链' }] } },
    { type: 'assistant/message', time: 10,
      data: { message: { content: [{ type: 'text', text: '全链通过。' }] } } },
  ];
  const dshRaw = dshEvents.map((o) => JSON.stringify(o)).join('\n') + '\n';
  const dshCut = dshRaw.indexOf('已修复') + 2;   // inside a JSON line, not at \n
  const dshFile = path.join(dshSessionDir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(dshFile, Buffer.concat([
    zlib.zstdCompressSync(Buffer.from(dshRaw.slice(0, dshCut))),
    zlib.zstdCompressSync(Buffer.from(dshRaw.slice(dshCut))),
  ]));
  const dshParsed = ctx.parseDshFile(dshFile, 24000);
  check('dsh concatenated-zstd log parses into a session',
    !!dshParsed && dshParsed.messages.length === 4,
    dshParsed ? dshParsed.messages.length + ' msgs' : 'null');
  check('dsh keeps human turns and drops injected source kinds',
    !!dshParsed && dshParsed.messages[0].text === '把导入功能修好' &&
      !/Current runtime context|system-reminder/.test(dshParsed.messages.map((m) => m.text).join('\n')),
    dshParsed ? JSON.stringify(dshParsed.messages.map((m) => m.text)).slice(0, 160) : '');
  check('dsh skips reasoning/tool-only steps but keeps text steps',
    !!dshParsed && dshParsed.messages[1].text === '已修复并验证。' &&
      dshParsed.messages[3].text === '全链通过。',
    dshParsed ? JSON.stringify(dshParsed.messages.map((m) => m.text)) : '');
  check('dsh title and cwd come from the session events',
    !!dshParsed && dshParsed.title === '导入功能修复' && dshParsed.dir === '/tmp/dsh-proj',
    dshParsed ? dshParsed.title + ' @ ' + dshParsed.dir : '');
  check('a JSON line split across zstd frames is reassembled',
    !!dshParsed && dshParsed.messages.some((m) => m.text === '已修复并验证。'), '');
  fs.rmSync(dshDir, { recursive: true, force: true });

  /* ------------------------------------------- 18 context tail-first order */
  section('18 imported context keeps the latest progress');
  const longMsgs = [];
  // 40 turns x 600 chars = 24000 chars, well past the 6000-char team budget,
  // so truncation is guaranteed. Each turn is also under the per-turn clip so
  // the assertion measures ordering, not the 600-char cap.
  for (let i = 1; i <= 40; i++) {
    longMsgs.push({ role: i % 2 ? 'user' : 'assistant', text: 'MSG' + String(i).padStart(2, '0') + ' ' + 'x'.repeat(590) });
  }
  const longBlock = ctx.contextBlock({
    context: [{ source: 'workbuddy', sourceLabel: 'WorkBuddy', title: 'T', dir: '/p', messages: longMsgs }],
  });
  const seen = longBlock.match(/MSG\d\d/g) || [];
  check('the newest turn is included when the session exceeds the budget',
    seen.indexOf('MSG40') !== -1, 'last=' + seen[seen.length - 1]);
  check('the oldest turn is the one dropped',
    seen.indexOf('MSG01') === -1, 'first=' + seen[0]);
  check('emitted turns stay in chronological order',
    seen.join(',') === seen.slice().sort().join(','), seen.slice(0, 3).join(',') + '…');
  check('the omission is stated in the prompt',
    /省略了较早的 \d+ 条/.test(longBlock), '');
  const shortBlock = ctx.contextBlock({
    context: [{ source: 'x', sourceLabel: 'X', title: 'T', messages: [{ role: 'user', text: '只有一句' }] }],
  });
  check('a short session is not annotated as truncated',
    !/省略了较早的/.test(shortBlock), '');

  /* ---------------------------------------------------- 19 kimi wire parse */
  section('19 kimi wire parsing');
  // Synthetic wire.jsonl with Kimi Work's event-log shape: human turns,
  // injected preambles, thinking parts, and assistant prose split into parts.
  const kimiDir = tmpdir('kimi');
  const kimiFile = path.join(kimiDir, 'wire.jsonl');
  const kimiLines = [
    { type: 'context.append_message', time: 100,
      message: { role: 'user', origin: { kind: 'user' },
        content: [{ type: 'text', text: '<meta awareness="low" timestamp="2026-12-07 10:00" />\n把 README 的安装步骤补齐' }] } },
    { type: 'context.append_message', time: 110,
      message: { role: 'user', origin: { kind: 'system_trigger' },
        content: [{ type: 'text', text: '<system-reminder>INJECTED-PREAMBLE</system-reminder>' }] } },
    { type: 'context.append_loop_event', time: 120,
      event: { type: 'content.part', part: { type: 'think', think: 'THINK-SECRET' } } },
    { type: 'context.append_loop_event', time: 130,
      event: { type: 'content.part', part: { type: 'text', text: '我先看现有 README。' } } },
    { type: 'context.append_loop_event', time: 140,
      event: { type: 'content.part', part: { type: 'text', text: '然后补安装章节。' } } },
    { type: 'context.append_message', time: 200,
      message: { role: 'user', origin: { kind: 'user' },
        content: [{ type: 'text', text: '再加一节 Windows 注意事项' }] } },
    { type: 'context.append_loop_event', time: 210,
      event: { type: 'content.part', part: { type: 'text', text: '好，已补上。' } } },
  ];
  fs.writeFileSync(kimiFile, kimiLines.map((o) => JSON.stringify(o)).join('\n') + '\n');
  const kimiParsed = ctx.kimiTranscript(kimiFile, 24000);
  check('kimi wire parses into user/assistant turns',
    !!kimiParsed && kimiParsed.messages.length === 4,
    kimiParsed ? kimiParsed.messages.length + ' msgs' : 'null');
  check('kimi thinking parts are excluded',
    !!kimiParsed && !/THINK-SECRET/.test(kimiParsed.messages.map((m) => m.text).join('\n')), '');
  check('kimi system-trigger injections are excluded',
    !!kimiParsed && !/INJECTED-PREAMBLE|system-reminder/.test(
      kimiParsed.messages.map((m) => m.text).join('\n')), '');
  check('kimi meta preamble is stripped from the user turn',
    !!kimiParsed && kimiParsed.messages[0].text === '把 README 的安装步骤补齐',
    kimiParsed ? JSON.stringify(kimiParsed.messages[0].text) : '');
  check('kimi text parts of one turn merge into one assistant message',
    !!kimiParsed && kimiParsed.messages[1].role === 'assistant' &&
    kimiParsed.messages[1].text === '我先看现有 README。然后补安装章节。',
    kimiParsed ? JSON.stringify(kimiParsed.messages[1].text) : '');
  fs.rmSync(kimiDir, { recursive: true, force: true });

  const kimiSrc = sources.find((s) => s.id === 'kimi');
  if (kimiSrc && kimiSrc.available) {
    const kimiRow = ctx.sessions('kimi', { limit: 1 })[0];
    const kimiRead = kimiRow ? ctx.read('kimi', kimiRow.id) : { ok: false };
    check('kimi: live read returns only clean human/assistant text',
      kimiRead.ok && kimiRead.messages.every((m) =>
        (m.role === 'user' || m.role === 'assistant') &&
        !/<system-reminder|<meta /.test(m.text)),
      kimiRead.ok ? kimiRead.messages.length + ' 条' : String(kimiRead.error || ''));
  } else {
    skip('kimi: live read', '这台机器上没有 Kimi Work 会话');
  }

  /* ------------------------------------------------------------- summary */
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\n' + '='.repeat(62));
  console.log(' BLIND RESULT: ' + passed + '/' + results.length + ' passed' +
    (skipped ? ', ' + skipped + ' skipped' : '') + (failed ? ', ' + failed + ' FAILED' : ''));
  console.log('='.repeat(62));
  if (failed) {
    for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
  }
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error('blind test crashed:', err && err.stack || err);
  process.exit(2);
});

/** Cheap fingerprint of a store: path, size and mtime, without opening it. */
function statOf(p) {
  try {
    const st = fs.statSync(p);
    return [st.size, Math.round(st.mtimeMs)].join(':');
  } catch (_) {
    return 'absent';
  }
}
