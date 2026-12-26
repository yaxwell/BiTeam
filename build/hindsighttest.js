#!/usr/bin/env node
'use strict';
/**
 * Deterministic Hindsight tests. No network, no API key, no real server:
 * a local mock speaks the documented Hindsight REST contract and records every
 * request so the test can prove what BiTeam actually sent.
 *
 *   node build/hindsighttest.js
 */
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const h = require(path.join(ROOT, 'electron', 'hindsight'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 180) : ''));
}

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
      const entry = {
        method: req.method,
        path: u.pathname,
        query: Object.fromEntries(u.searchParams),
        headers: req.headers,
        body,
      };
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
        server,
        requests,
        baseUrl: 'http://127.0.0.1:' + server.address().port,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function main() {
  console.log('='.repeat(64));
  console.log(' BiTeam Hindsight client');
  console.log('='.repeat(64));

  // ------------------------------------------------------------- pure helpers
  console.log('\n[1] URL, config and redaction');
  {
    check('url: root is preserved', h.normalizeBaseUrl('http://localhost:8888') === 'http://localhost:8888');
    check('url: /v1 is stripped',
      h.normalizeBaseUrl('https://api.hindsight.ai/v1/') === 'https://api.hindsight.ai');
    check('url: copied banks endpoint is stripped',
      h.normalizeBaseUrl('http://localhost:8888/v1/default/banks/foo/memories') === 'http://localhost:8888');
    const bad = h.validateConfig({ baseUrl: 'http://192.168.1.10:8888' });
    check('config: non-loopback HTTP is rejected', !bad.ok && /HTTPS/.test(bad.error), bad.error);
    const good = h.validateConfig({ baseUrl: 'http://127.0.0.1:8888' });
    check('config: loopback HTTP is accepted', good.ok, good.error);
    check('config: defaults are bounded',
      h.normalizeConfig({ timeoutSec: 9999, recallMaxChars: 1 }).timeoutSec === 120 &&
      h.normalizeConfig({ timeoutSec: 9999, recallMaxChars: 1 }).recallMaxChars === 600);
    check('bank: deterministic for a room',
      h.roomBankId({ bankPrefix: 'BiTeam' }, { id: 'room_ab12' }) === 'biteam-room_ab12');
    check('bank: explicit room binding wins',
      h.roomBankId({ bankPrefix: 'biteam' }, { id: 'room_ab12', hindsightBank: 'shared-demo' }) === 'shared-demo');

    const red = h.redact([
      'OPENAI_API_KEY=sk-abcdefghijklmnop',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
      'password: hunter2secret',
      'https://user:pass@example.com/x',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----',
    ].join('\n'));
    check('redact: sk-/bearer/password/url/private key all removed',
      !/sk-abcdefghijklmnop/.test(red) &&
      !/abcdefghijklmnopqrstuvwxyz123456/.test(red) &&
      !/hunter2secret/.test(red) &&
      !/user:pass/.test(red) &&
      !/MIIEabc/.test(red), red);
  }

  // ------------------------------------------------------------- mock server
  const state = {
    failNext: 0,
    recallDelay: 0,
    recallResults: [
      { text: '支付栏在窄屏会换行，已改用 flex 固定宽度。', type: 'experience', occurred_start: '2026-12-01T00:00:00Z' },
      { text: '支付栏在窄屏会换行，已改用 flex 固定宽度。', type: 'observation' },
      { text: '先跑 selftest 再打包。', type: 'world' },
    ],
    stats: { bank_id: 'biteam-room_ab12', fact_count: 2 },
  };
  const mock = await startMock(async (req, send) => {
    if (state.failNext > 0) {
      state.failNext--;
      send(503, { error: 'not ready' });
      return false;
    }
    if (req.path === '/health') return { status: 'ok' };
    if (req.path === '/version') return { version: '0.5.0', features: { reflect: true } };
    if (req.path === '/v1/default/banks' && req.method === 'GET') {
      return { banks: [{ bank_id: 'biteam-room_ab12', name: 'Room', fact_count: 3 }], total: 1 };
    }
    if (req.path === '/v1/default/banks/biteam-room_ab12' && req.method === 'PUT') {
      return { bank_id: 'biteam-room_ab12', name: req.body && req.body.name };
    }
    if (req.path === '/v1/default/banks/biteam-room_ab12/memories/recall') {
      if (state.recallDelay) await new Promise((r) => setTimeout(r, state.recallDelay));
      return { results: state.recallResults };
    }
    if (req.path === '/v1/default/banks/biteam-room_ab12/memories') {
      return { success: true, bank_id: 'biteam-room_ab12', items_count: (req.body.items || []).length, async: true };
    }
    if (req.path === '/v1/default/banks/biteam-room_ab12/reflect') {
      return { text: '这个项目最近主要在修窄屏布局。' };
    }
    if (req.path === '/v1/default/banks/biteam-room_ab12/stats') return state.stats;
    if (req.path === '/v1/default/banks/missing/memories/recall') {
      send(404, { detail: 'bank not found' });
      return false;
    }
    send(404, { error: 'not found' });
    return false;
  });

  try {
    // -------------------------------------------------------------- connection
    console.log('\n[2] real request shape: auth, health, version, banks');
    {
      const c = new h.HindsightClient({ baseUrl: mock.baseUrl, apiKey: 'test-key-123', fetchImpl: fetch });
      const t = await c.test();
      const health = mock.requests.find((r) => r.path === '/health');
      const banks = mock.requests.find((r) => r.path === '/v1/default/banks');
      check('test: health + version + bank list succeed', t.ok === true && t.bankCount === 1, JSON.stringify({ bankCount: t.bankCount }));
      check('test: API key is sent as Bearer',
        health && health.headers.authorization === 'Bearer test-key-123',
        health && health.headers.authorization);
      check('test: version is parsed', t.version && t.version.version === '0.5.0', JSON.stringify(t.version));
      check('test: bank row is normalized',
        t.banks[0] && t.banks[0].bankId === 'biteam-room_ab12' && t.banks[0].facts === 3,
        JSON.stringify(t.banks[0]));
      check('test: no key in the result', !JSON.stringify(t).includes('test-key-123'));
    }

    // ----------------------------------------------------------------- recall
    console.log('\n[3] recall body, formatting, cache and single-flight');
    {
      const c = new h.HindsightClient({ baseUrl: mock.baseUrl, apiKey: 'test-key-123', fetchImpl: fetch });
      const term = '支付栏 窄屏 换行 修复 ' + Date.now();
      const first = await c.recall('biteam-room_ab12', term, { budget: 'mid' });
      const second = await c.recall('biteam-room_ab12', term, { budget: 'mid' });
      const calls = mock.requests.filter((r) => r.path.endsWith('/memories/recall'));
      const req = calls[calls.length - 1];
      check('recall: results are returned', first.results.length === 3, first.results.length + ' rows');
      check('recall: second identical query is cached', second.cached === true && calls.length === 1,
        calls.length + ' HTTP calls');
      check('recall: documented body fields',
        req && req.body.query === term && req.body.budget === 'mid' &&
        req.body.prefer_observations === true && req.body.include.entities === null,
        JSON.stringify(req && req.body));

      const block = h.formatRecallBlock(first.results, 4500);
      check('block: header says memory may be stale', /可能已经过时/.test(block), '');
      check('block: duplicate facts appear once',
        (block.match(/支付栏在窄屏会换行/g) || []).length === 1,
        block.match(/支付栏在窄屏会换行/g));
      check('block: date is shown', /2026-12-01/.test(block), '');
      check('block: hard cap is respected', h.formatRecallBlock(
        Array.from({ length: 20 }, (_, i) => ({ text: 'x'.repeat(2000) + i })), 800
      ).length <= 800);

      const c2 = new h.HindsightClient({ baseUrl: mock.baseUrl, apiKey: 'test-key-123', fetchImpl: fetch });
      state.recallDelay = 40;
      const term2 = '并发 single-flight ' + Date.now();
      const all = await Promise.all(Array.from({ length: 6 }, () => c2.recall('biteam-room_ab12', term2, {})));
      state.recallDelay = 0;
      const calls2 = mock.requests.filter((r) => r.path.endsWith('/memories/recall') && r.body.query === term2);
      check('recall: concurrent identical calls share one request',
        all.length === 6 && calls2.length === 1, calls2.length + ' HTTP calls');
    }

    // ----------------------------------------------------------------- retain
    console.log('\n[4] retain: async operation, redaction, 404 bank self-heal');
    {
      const c = new h.HindsightClient({ baseUrl: mock.baseUrl, apiKey: 'test-key-123', fetchImpl: fetch });
      const out = await c.retain('biteam-room_ab12', [{
        content: '任务记录 password=hunter2secret token: sk-abcdefghijklmnop',
        document_id: 'doc-1',
        tags: ['biteam', 'mode:single'],
        metadata: { room_id: 'room_ab12' },
      }], { operationId: 'op-test-1' });
      const req = mock.requests.filter((r) => r.path.endsWith('/memories') && r.method === 'POST').pop();
      check('retain: returns success', out.success === true, JSON.stringify(out));
      check('retain: async + operation_id',
        req && req.body.async === true && req.body.operation_id === 'op-test-1',
        JSON.stringify(req && req.body));
      check('retain: secret is redacted before it leaves BiTeam',
        req && !JSON.stringify(req.body).includes('hunter2secret') &&
        !JSON.stringify(req.body).includes('sk-abcdefghijklmnop'),
        req && req.body.items[0].content);
      check('retain: metadata and document id survive',
        req && req.body.items[0].document_id === 'doc-1' &&
        req.body.items[0].metadata.room_id === 'room_ab12', '');

      let ensured = false;
      const c3 = new h.HindsightClient({ baseUrl: mock.baseUrl, apiKey: 'test-key-123', fetchImpl: fetch });
      const original = mock.requests.length;
      try {
        await c3.recall('missing', 'anything', {});
      } catch (_) { /* expected: mock 404s this path */ }
      const after = mock.requests.slice(original);
      ensured = after.some((r) => r.method === 'PUT' && r.path === '/v1/default/banks/missing');
      check('recall: a missing bank triggers one idempotent create then retries', ensured,
        after.map((r) => r.method + ' ' + r.path).join(', '));
    }

    // ---------------------------------------------------------- reflect/stats
    console.log('\n[5] reflect and stats');
    {
      const c = new h.HindsightClient({ baseUrl: mock.baseUrl, apiKey: 'test-key-123', fetchImpl: fetch });
      const r = await c.reflect('biteam-room_ab12', '这个项目最近在做什么？');
      check('reflect: text is returned', /窄屏/.test(r.text || ''), JSON.stringify(r));
      const fake = await c.stats('missing', {});
      check('stats: missing bank reports exists:false without throwing',
        fake && fake.exists === false, JSON.stringify(fake));
      state.stats = { bank_id: 'biteam-room_ab12', fact_count: 9 };
      const real = await c.stats('biteam-room_ab12', {});
      check('stats: real stats pass through', real.fact_count === 9, JSON.stringify(real));
    }

    // ------------------------------------------------------------ auth errors
    console.log('\n[6] auth failure is classified without leaking the key');
    {
      const authMock = await startMock(async (req, send) => {
        if (req.path === '/health') return { status: 'ok' };
        send(401, { error: 'invalid token' });
        return false;
      });
      try {
        const c = new h.HindsightClient({ baseUrl: authMock.baseUrl, apiKey: 'super-secret-key', fetchImpl: fetch });
        let err = null;
        try { await c.test(); } catch (e) { err = e; }
        check('auth: 401 maps to kind auth', err && err.kind === 'auth', err && err.kind);
        check('auth: error text never contains the key',
          err && !String(err.message).includes('super-secret-key'), err && err.message);
      } finally {
        await authMock.close();
      }
    }

    // --------------------------------------------------------- circuit breaker
    console.log('\n[7] circuit breaker');
    {
      const c = new h.HindsightClient({
        baseUrl: 'http://127.0.0.1:1', apiKey: '', timeoutMs: 1200, fetchImpl: fetch,
      });
      let kinds = [];
      for (let i = 0; i < 3; i++) {
        try { await c.health({ maxAttempts: 1 }); } catch (e) { kinds.push(e.kind); }
      }
      let fourth = '';
      try { await c.health({ maxAttempts: 1 }); } catch (e) { fourth = e.kind; }
      check('breaker: three failed probes open the circuit', fourth === 'circuit',
        kinds.join(',') + ' -> ' + fourth);
      c.resetBreaker();
      check('breaker: reset clears the open state', c.status().circuitOpen === false);
    }

    // ---------------------------------------------------------- manager queue
    console.log('\n[8] manager: non-blocking retain queue, dedupe, recall block');
    {
      const config = h.normalizeConfig({ enabled: true, baseUrl: mock.baseUrl, bankPrefix: 'biteam' });
      let callback = null;
      const m = h.createManager({
        getConfig: () => config,
        getKey: () => 'test-key-123',
        fetchImpl: fetch,
        onRetain: (ev) => { callback = ev; },
      });
      const room = { id: 'room_ab12', name: '测试群聊', projectDir: '/tmp/biteam-demo' };
      const before = mock.requests.filter((r) => r.path.endsWith('/memories')).length;
      const q = await m.retainTurn({
        room,
        userText: '修复支付栏，key sk-abcdefghijklmnop',
        mode: 'single',
        out: { ok: true, files: { total: 1, added: [{ path: 'src/pay.ts' }], modified: [], deleted: [] } },
        messages: [{ role: 'assistant', name: '阿码', text: '已把支付栏改成 flex。', status: 'ok', meta: {} }],
      });
      check('manager: retain is queued, not awaited inline', q.ok && q.queued, JSON.stringify(q));
      await m.flush();
      const sent = mock.requests.filter((r) => r.path.endsWith('/memories')).slice(before);
      check('manager: queued retain reaches Hindsight exactly once', sent.length === 1, sent.length + ' calls');
      check('manager: callback reports success', callback && callback.ok === true, JSON.stringify(callback));
      check('manager: callback is attributed to its room and job kind',
        !!(callback && callback.roomId === 'room_ab12' && callback.jobKind === 'turn'),
        JSON.stringify({ roomId: callback && callback.roomId, jobKind: callback && callback.jobKind }));
      check('manager: retained document has task/verdict/file context',
        sent[0] && /修复支付栏/.test(sent[0].body.items[0].content) &&
        /验收/.test(sent[0].body.items[0].content) &&
        /src\/pay/.test(sent[0].body.items[0].content), '');
      check('manager: manager never leaks the key to its stats',
        !JSON.stringify(m.stats()).includes('test-key-123'), '');

      const dup = await m.retainTurn({
        room,
        userText: '修复支付栏，key sk-abcdefghijklmnop',
        mode: 'single',
        out: { ok: true, files: { total: 1, added: [{ path: 'src/pay.ts' }], modified: [], deleted: [] } },
        messages: [{ role: 'assistant', name: '阿码', text: '已把支付栏改成 flex。', status: 'ok', meta: {} }],
      });
      // document_id includes Date.now(), so two separate calls are distinct turns;
      // this check is about a same-AT retry, exercised through retainImport below.
      check('manager: a new turn is queued (not mistaken for an import duplicate)', dup.ok !== false, JSON.stringify(dup));

      const recall = await m.recallForTurn({ room, query: '支付栏怎么修', timeoutMs: 3000 });
      check('manager: recall returns a prompt block', recall.ok && /Hindsight 长期记忆/.test(recall.block), recall.error || '');
      check('manager: recall dedupes repeated facts', (recall.block.match(/支付栏在窄屏会换行/g) || []).length === 1, '');

      const offConfig = h.normalizeConfig({ enabled: false, baseUrl: mock.baseUrl });
      const m2 = h.createManager({ getConfig: () => offConfig, getKey: () => '', fetchImpl: fetch });
      const skipped = await m2.recallForTurn({ room, query: 'x' });
      check('manager: disabled Hindsight is an honest skip, not an error',
        skipped.ok && skipped.skipped === 'disabled', JSON.stringify(skipped));
    }

    // ------------------------------------------------------------ import job
    console.log('\n[9] imported cross-platform context');
    {
      const config = h.normalizeConfig({ enabled: true, baseUrl: mock.baseUrl });
      let importCb = null;
      const m = h.createManager({
        getConfig: () => config, getKey: () => 'test-key-123', fetchImpl: fetch,
        onRetain: (ev) => { importCb = ev; },
      });
      const room = { id: 'room_ab12', name: '测试群聊', projectDir: '/tmp/biteam-demo' };
      const entry = {
        id: 'ctx_1', source: 'opencode', sourceLabel: 'OpenCode', sessionId: 'ses_1',
        title: '支付栏修复', dir: '/tmp/other', importedAt: 123,
        messages: [
          { role: 'user', text: '支付栏窄屏换行' },
          { role: 'assistant', text: '把宽度改成 flex: 1 并加 min-width: 0。' },
        ],
      };
      const q = await m.retainImport({ room, entry });
      await m.flush();
      const req = mock.requests.filter((r) => r.path.endsWith('/memories')).pop();
      check('import: queued and sent', q.ok && req && /导入的跨平台任务上下文/.test(req.body.items[0].content), '');
      check('import: callback names the room and import kind, not turn',
        !!(importCb && importCb.ok === true && importCb.roomId === 'room_ab12' && importCb.jobKind === 'import'),
        JSON.stringify(importCb));
      check('import: source and document id are stable',
        req && req.body.items[0].document_id.indexOf('biteam-import-opencode-ses_1') !== -1 &&
        req.body.items[0].tags.indexOf('source:import') !== -1, req && req.body.items[0].document_id);
      const again = await m.retainImport({ room, entry });
      check('import: same importedAt is deduped', again.ok && again.skipped === 'duplicate', JSON.stringify(again));
    }

    // ------------------------------------------------------------- test IPC
    console.log('\n[10] connection test before saving');
    {
      const config = h.normalizeConfig({ enabled: true, baseUrl: mock.baseUrl, timeoutSec: 5 });
      const m = h.createManager({ getConfig: () => config, getKey: () => '', fetchImpl: fetch });
      const bad = await m.testConnection({ baseUrl: 'http://10.0.0.2:8888' }, '');
      check('testConnection: rejects insecure remote URL before any request',
        !bad.ok && /HTTPS/.test(bad.error), bad.error);
      const good = await m.testConnection({ baseUrl: mock.baseUrl, timeoutSec: 5 }, 'test-key-123');
      check('testConnection: reports latency/version/banks',
        good.ok && Number(good.latencyMs) >= 0 && good.version.version === '0.5.0' && good.bankCount === 1,
        JSON.stringify({ ok: good.ok, version: good.version, banks: good.bankCount }));
    }
  } finally {
    await mock.close();
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\n' + '='.repeat(64));
  console.log(' HINDSIGHT RESULT: ' + passed + '/' + results.length + ' passed' +
    (failed ? ', ' + failed + ' FAILED' : ''));
  console.log('='.repeat(64));
  if (failed) {
    for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
