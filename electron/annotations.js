'use strict';
/**
 * Per-line review annotations ("批注").
 *
 * An annotation points at one changed line in the isolated worktree, carries
 * the user's note, and travels back to the agent as an explicit instruction on
 * the next turn. Sent annotations stay in the room as an audit trail; they are
 * only marked sent after a turn actually completed, never when it was merely
 * submitted.
 */
const crypto = require('crypto');
const path = require('path');

const MAX_ANNOTATIONS = 200;
const MAX_TEXT = 2000;
const MAX_SNIPPET = 300;
const MAX_FILE = 400;
const STATUSES = new Set(['open', 'sent', 'dismissed']);

function clip(s, n) {
  const v = String(s == null ? '' : s);
  return v.length > n ? v.slice(0, n) + '…' : v;
}

function safeFile(value) {
  const raw = String(value || '').replace(/\\/g, '/').trim();
  if (!raw || raw.length > MAX_FILE || raw.includes('\0')) return '';
  if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) return '';
  const parts = raw.split('/');
  if (parts.some((p) => p === '..' || p === '')) return '';
  return parts.join('/');
}

function normalizeOne(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const file = safeFile(raw.file);
  if (!file) return null;
  const line = Math.floor(Number(raw.line));
  if (!Number.isFinite(line) || line < 1 || line > 2000000) return null;
  const text = String(raw.text || '').trim();
  if (!text) return null;
  return {
    id: String(raw.id || '').startsWith('ann_') ? String(raw.id) : 'ann_' + crypto.randomBytes(5).toString('hex'),
    file,
    line,
    side: raw.side === 'old' ? 'old' : 'new',
    text: clip(text, MAX_TEXT),
    snippet: clip(raw.snippet || '', MAX_SNIPPET),
    status: STATUSES.has(raw.status) ? raw.status : 'open',
    createdAt: Number(raw.createdAt) || Date.now(),
    sentAt: Number(raw.sentAt) || 0,
    turnId: String(raw.turnId || ''),
  };
}

function normalizeList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const item = normalizeOne(raw);
    if (!item) continue;
    if (seen.has(item.id)) item.id = 'ann_' + crypto.randomBytes(5).toString('hex');
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out.slice(-MAX_ANNOTATIONS);
}

function add(list, input) {
  const target = Array.isArray(list) ? list : [];
  const item = normalizeOne(Object.assign({}, input, { id: '', status: 'open' }));
  if (!item) return { ok: false, error: '批注必须有文件、有效行号和内容。' };
  const duplicate = target.find((x) => x.file === item.file && x.line === item.line
    && x.side === item.side && x.text === item.text && x.status !== 'dismissed');
  if (duplicate) return { ok: true, item: duplicate, duplicate: true };
  if (target.length >= MAX_ANNOTATIONS) {
    return { ok: false, error: `每个群聊最多保留 ${MAX_ANNOTATIONS} 条批注，先删除一些。` };
  }
  target.push(item);
  return { ok: true, item, duplicate: false };
}

function update(list, id, patch) {
  const item = (Array.isArray(list) ? list : []).find((x) => x.id === String(id || ''));
  if (!item) return { ok: false, error: '这条批注已经不存在。' };
  if (patch && patch.text !== undefined) {
    const text = String(patch.text || '').trim();
    if (!text) return { ok: false, error: '批注内容不能为空。' };
    item.text = clip(text, MAX_TEXT);
    // Editing reopens the note: the agent has not seen this version yet.
    item.status = 'open';
    item.sentAt = 0;
  }
  if (patch && STATUSES.has(patch.status)) {
    item.status = patch.status;
    item.sentAt = patch.status === 'sent' ? Date.now() : 0;
  }
  return { ok: true, item };
}

function remove(list, id) {
  if (!Array.isArray(list)) return { ok: false, error: '这条批注已经不存在。' };
  const idx = list.findIndex((x) => x.id === String(id || ''));
  if (idx === -1) return { ok: false, error: '这条批注已经不存在。' };
  list.splice(idx, 1);
  return { ok: true };
}

function pending(list) {
  return (Array.isArray(list) ? list : []).filter((x) => x && x.status === 'open');
}

/** Mark only the annotations that were actually shown to the finished turn. */
function markSent(list, ids, turnId) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).map(String));
  let n = 0;
  for (const item of Array.isArray(list) ? list : []) {
    if (!wanted.has(item.id) || item.status !== 'open') continue;
    item.status = 'sent';
    item.sentAt = Date.now();
    item.turnId = String(turnId || '');
    n++;
  }
  return n;
}

/** Prompt block. Only open notes: a sent note must not be replayed forever. */
function promptBlock(list, opts) {
  const items = pending(list);
  if (!items.length) return '';
  const cap = Math.max(1, Math.min(80, Number(opts && opts.maxItems) || 60));
  const sorted = items.slice().sort((a, b) =>
    (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  const lines = ['【用户对改动行的批注（必须逐条处理）】'];
  lines.push('下面每一条都指向隔离工作区里的真实改动行。请逐条修正；不要只写解释，也不要删掉批注指向的功能。');
  for (const a of sorted.slice(0, cap)) {
    const where = a.file + ':' + a.line + (a.side === 'old' ? '（删除前）' : '（新增/当前）');
    lines.push('- ' + where + ' —「' + clip(a.text, 1200) + '」');
    if (a.snippet) lines.push('  该行内容：' + clip(a.snippet, 300));
  }
  if (sorted.length > cap) lines.push(`（还有 ${sorted.length - cap} 条批注未展开，先处理以上内容。）`);
  lines.push('全部处理完后，用不超过 5 行逐条说明你是怎么改的。');
  return lines.join('\n') + '\n';
}

function summarize(list) {
  const all = Array.isArray(list) ? list : [];
  return {
    total: all.length,
    open: all.filter((x) => x.status === 'open').length,
    sent: all.filter((x) => x.status === 'sent').length,
  };
}

module.exports = {
  normalizeList, add, update, remove, pending, markSent, promptBlock, summarize,
  safeFile, MAX_ANNOTATIONS, MAX_TEXT,
};
