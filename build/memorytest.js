#!/usr/bin/env node
'use strict';
/**
 * Deterministic tests for the structured memory engine.
 *
 * These cover the parts a live model turn cannot pin down: legacy migration,
 * dedupe, CJK relevance, pinned/standing context, the hard budget, usage
 * counting on the *stored* items, candidate pruning, and bundle merge shapes.
 *
 *   node build/memorytest.js
 */
const path = require('path');

const ROOT = path.join(__dirname, '..');
const memory = require(path.join(ROOT, 'electron', 'memory'));
const context = require(path.join(ROOT, 'electron', 'context'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 160) : ''));
}

function item(text, kind, extra) {
  return Object.assign({ text, kind: kind || 'note' }, extra || {});
}

function stateWith(list) {
  return { memory: memory.normalizeMemoryList(list, 'global'), tasks: [] };
}

function roomWith(list) {
  return { id: 'room_mem', memory: memory.normalizeMemoryList(list, 'room'), messages: [] };
}

console.log('='.repeat(62));
console.log(' BiTeam memory engine');
console.log('='.repeat(62));

// ------------------------------------------------------- legacy migration
console.log('\n[1] legacy {id,text} and plain-string migration');
{
  const list = memory.normalizeMemoryList([
    '采用 pnpm 安装依赖',
    { id: 'mem_keep', text: '接口返回 snake_case', kind: 'repo', tags: ['API', '#api'], pinned: true },
    '   ',
    { text: '采用 pnpm 安装依赖' },
  ], 'room');
  check('migration: one row per distinct text', list.length === 2, list.length + ' rows');
  check('migration: plain string becomes an active note',
    !!(list[0] && list[0].kind === 'note' && list[0].status === 'active' &&
      list[0].source === 'manual' && list[0].id && list[0].fingerprint),
    list[0] && JSON.stringify({ kind: list[0].kind, status: list[0].status, source: list[0].source }));
  check('migration: structured fields survive',
    !!(list[1] && list[1].id === 'mem_keep' && list[1].kind === 'repo' &&
      list[1].pinned === true && list[1].tags.length === 1 && list[1].tags[0] === 'api'),
    list[1] && JSON.stringify(list[1]));
  check('migration: blank rows are dropped', !list.some((m) => !m.text), '');
}

// ---------------------------------------------------------------- add/edit
console.log('\n[2] add, dedupe, update validation');
{
  const list = [];
  const first = memory.addItem(list, item('先跑 selftest 再打包', 'procedure', { tags: ['发布'] }));
  const dup = memory.addItem(list, item('先跑  selftest 再打包', 'code', {
    pinned: true, tags: ['发布', 'ci'], source: 'auto',
  }));
  check('add: first insert succeeds', first.ok && !first.duplicate && list.length === 1, JSON.stringify(first));
  check('add: whitespace-only duplicate is merged', dup.ok && dup.duplicate && list.length === 1,
    list.length + ' rows');
  check('dedupe: pin/kind/tags are merged, not stacked',
    !!(list[0].pinned && list[0].kind === 'code' && list[0].tags.indexOf('ci') !== -1 &&
      list[0].tags.length === 2),
    JSON.stringify({ pinned: list[0].pinned, kind: list[0].kind, tags: list[0].tags }));
  check('add: blank text is rejected', memory.addItem(list, item('   ')).ok === false, '');
  check('update: blank text is rejected',
    memory.updateItem(list, list[0].id, { text: '   ' }).ok === false, '');
  const second = memory.addItem(list, item('回答尽量简短', 'personal'));
  const clash = memory.updateItem(list, second.item.id, { text: '先跑 selftest 再打包' });
  check('update: duplicate text is rejected', clash.ok === false && /相同内容/.test(clash.error), clash.error);
  const pinned = memory.updateItem(list, second.item.id, { pinned: true, status: 'pending' });
  check('update: pin and status apply', pinned.ok && pinned.item.pinned && pinned.item.status === 'pending', '');
  check('public view: fingerprint stays private', !('fingerprint' in memory.publicView(list[0])), '');
}

// ------------------------------------------------------- relevance (CJK)
console.log('\n[3] CJK relevance and scope precedence');
{
  check('tokenize: Chinese runs become bigrams',
    memory.tokenize('支付栏').join(',') === '支付,付栏', memory.tokenize('支付栏').join(','));
  const state = stateWith([
    item('支付栏按钮在窄屏会换行，已改用 flex 固定宽度', 'code'),
    item('发布流程：先跑 selftest，再打三平台安装包', 'procedure'),
    item('回答尽量简短，先给结论', 'personal'),
    item('仓库入口在 electron/main.js，模块按领域拆分', 'repo'),
    item('支付栏待确认候选', 'code', { status: 'pending', source: 'auto' }),
  ]);
  const room = roomWith([]);
  const ranked = memory.rankMemories({ state, room, query: '支付栏 窄屏 换行 修复' }).ranked;
  check('ranking: the CJK-matching note scores first',
    !!(ranked[0] && /支付栏按钮/.test(ranked[0].item.text)),
    ranked[0] && ranked[0].item.text);
  check('ranking: scope survives ranking for the injection label',
    ranked.every((r) => r.scope === 'global' || r.scope === 'room'),
    ranked.map((r) => r.scope).join(','));
  const picked = memory.selectMemories({ state, room, query: '支付栏 窄屏 换行 修复', budget: 6000, maxItems: 12 });
  check('selection: the relevant note is included',
    picked.items.some((r) => /支付栏按钮/.test(r.item.text)), '');
  check('ranking: pending candidates are never injected',
    !picked.items.some((r) => r.item.status === 'pending'), '');
  check('ranking: personal/procedure standing context is always considered',
    picked.items.some((r) => r.item.kind === 'personal') &&
    picked.items.some((r) => r.item.kind === 'procedure'), '');

  const both = stateWith([item('同一个仓库约定', 'repo')]);
  both.memory[0].updatedAt = 1;
  const bothRoom = roomWith([item('同一个仓库约定', 'repo')]);
  const scoped = memory.selectMemories({ state: both, room: bothRoom, query: '仓库约定', budget: 6000, maxItems: 12 });
  check('ranking: a duplicated room/global note appears once, room copy wins',
    scoped.items.length === 1 && scoped.items[0].scope === 'room' && scoped.total === 1,
    JSON.stringify(scoped.items.map((r) => ({ scope: r.scope, text: r.item.text }))));
}

// ------------------------------------------------------- pinned and budget
console.log('\n[4] pinned first, hard budget and item cap');
{
  const state = stateWith([
    item('完全无关的置顶约定', 'note', { pinned: true }),
    item('支付栏窄屏换行', 'code'),
  ]);
  const room = roomWith([]);
  const sel = memory.selectMemories({ state, room, query: '支付栏', budget: 6000, maxItems: 1 });
  check('pinned: a pinned note is selected before the relevant one',
    sel.items.length === 1 && sel.items[0].item.pinned === true,
    sel.items[0] && sel.items[0].item.text);

  const long = [];
  for (let i = 0; i < 10; i++) long.push(item('第 ' + i + ' 条：' + '甲'.repeat(480)));
  const tight = memory.selectMemories({
    state: stateWith(long), room: roomWith([]), query: '甲', budget: 800, maxItems: 12,
  });
  const text = memory.formatMemoryBlock(tight, { touch: false });
  check('budget: only what fits is injected', tight.items.length === 1 && tight.omitted === 9,
    tight.items.length + ' included, ' + tight.omitted + ' omitted');
  check('budget: the block discloses the omission',
    /另有 9 条因相关性低或预算上限未注入/.test(text), text.slice(-90));

  const many = [];
  for (let i = 0; i < 5; i++) many.push(item('短记忆 ' + i, 'note'));
  const capped = memory.selectMemories({
    state: stateWith(many), room: roomWith([]), query: '短记忆', budget: 6000, maxItems: 2,
  });
  check('maxItems: the hard item cap is respected', capped.items.length === 2, capped.items.length);
}

// ---------------------------------------------------- usage and preview
console.log('\n[5] usage counting mutates the stored items, preview does not');
{
  const state = stateWith([item('回答先给结论再解释', 'personal')]);
  const room = roomWith([]);
  const preview = memory.previewMemory(state, room, '解释结论', {});
  check('preview: reports counts and text',
    preview.ok && preview.total === 1 && preview.included === 1 && /强化记忆/.test(preview.text),
    JSON.stringify({ total: preview.total, included: preview.included }));
  check('preview: does not touch usage on the stored item',
    state.memory[0].useCount === 0 && state.memory[0].lastUsedAt === 0,
    JSON.stringify({ useCount: state.memory[0].useCount, lastUsedAt: state.memory[0].lastUsedAt }));

  const block = memory.buildMemoryBlock(state, room, '解释结论', {});
  check('inject: produces a block', /回答先给结论再解释/.test(block), block.slice(0, 80));
  check('inject: increments useCount on the stored item, not a copy',
    state.memory[0].useCount === 1 && state.memory[0].lastUsedAt > 0,
    JSON.stringify({ useCount: state.memory[0].useCount, lastUsedAt: state.memory[0].lastUsedAt }));
  check('inject: disabled by settings returns nothing',
    memory.buildMemoryBlock(state, room, '解释结论', { injectMemory: false }) === '', '');
}

// ------------------------------------------------------- candidate pruning
console.log('\n[6] pending auto candidates are capped, manual rows survive');
{
  const list = [];
  for (let i = 0; i < 35; i++) {
    list.push(memory.normalizeItem(item('候选 ' + i, 'code', {
      status: 'pending', source: 'auto', createdAt: 1000 + i,
    })));
  }
  list.push(memory.normalizeItem(item('手记不能删', 'note')));
  list.push(memory.normalizeItem(item('已确认的自动项', 'code', { source: 'auto' })));
  const dropped = memory.pruneCandidates(list, 30);
  const pending = list.filter((m) => m.status === 'pending' && m.source === 'auto');
  check('prune: drops the oldest overflow only', dropped === 5 && pending.length === 30,
    dropped + ' dropped, ' + pending.length + ' pending');
  check('prune: keeps manual and active rows',
    list.some((m) => m.text === '手记不能删') && list.some((m) => m.text === '已确认的自动项'), '');
  check('prune: oldest auto candidates are the ones removed',
    !pending.some((m) => m.text === '候选 0') && pending.some((m) => m.text === '候选 34'), '');
}

// ---------------------------------------------------------- bundle merge
console.log('\n[7] portable bundle merge accepts all memory shapes');
{
  const state = { memory: [], tasks: [] };
  const room = { id: 'room_import', memory: [], messages: [] };
  const out = context.mergeBundle(state, room, {
    memory: {
      global: ['全局偏好：中文回答'],
      globalItems: [
        item('全局偏好：中文回答', 'personal', { source: 'auto' }),
        item('不认识的来源', 'note', { source: 'weird' }),
      ],
      roomItems: [item('导入的发布流程', 'procedure', { tags: ['发布'] })],
    },
  });
  check('bundle: structured + text forms dedupe to one row per text',
    out.addedGlobal.length === 2 && state.memory.length === 2 &&
    state.memory.filter((m) => m.text === '全局偏好：中文回答').length === 1,
    out.addedGlobal.length + ' added, ' + state.memory.length + ' total');
  check('bundle: unknown sources are marked import, never trusted blindly',
    state.memory.some((m) => m.text === '不认识的来源' && m.source === 'import'), '');
  check('bundle: room items keep their kind and get the owning roomId',
    !!(room.memory[0] && room.memory[0].kind === 'procedure' && room.memory[0].roomId === 'room_import'),
    room.memory[0] && JSON.stringify({ kind: room.memory[0].kind, roomId: room.memory[0].roomId }));

  const pendingRoom = { id: 'room_dup', memory: memory.normalizeMemoryList([
    item('旧候选', 'code', { status: 'pending', source: 'auto' }),
  ], 'room'), messages: [] };
  const dupOut = context.mergeBundle({ memory: [], tasks: [] }, pendingRoom, {
    memory: { roomItems: [item('旧候选', 'code', { status: 'active' })] },
  });
  check('bundle: an explicit active import promotes a local pending duplicate',
    dupOut.addedMemory.length === 0 && pendingRoom.memory[0].status === 'active',
    pendingRoom.memory[0] && pendingRoom.memory[0].status);

  const flatRoom = { id: 'room_flat', memory: [], messages: [] };
  const flatOut = context.mergeBundle({ memory: [], tasks: [] }, flatRoom, { memory: ['扁平导入记忆'] });
  check('bundle: the legacy flat array shape still imports into the room',
    flatOut.addedMemory.length === 1 && /扁平导入记忆/.test(flatRoom.memory[0].text), '');
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log('\n' + '='.repeat(62));
console.log(' MEMORY RESULT: ' + passed + '/' + results.length + ' passed' +
  (failed ? ', ' + failed + ' FAILED' : ''));
console.log('='.repeat(62));
if (failed) {
  for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
}
process.exit(failed ? 1 : 0);
