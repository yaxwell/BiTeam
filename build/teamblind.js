#!/usr/bin/env node
'use strict';
/**
 * Real-Electron full-chain blind test for multi-agent collaboration and
 * long-term memory.
 *
 * collabtest.js proves the orchestration and memory modules deterministically
 * with a stubbed runner. This test proves the whole chain the user runs:
 *
 *   renderer composer / IPC -> main process -> keyvault -> real HTTP model
 *   (mock OpenAI-compatible server) -> tool execution in an isolated git
 *   worktree -> verdict + one rework -> delivery + memory candidate
 *   -> Hindsight recall/retain (mock REST server) -> prompt -> renderer DOM
 *   -> biteam.json / secrets.json on disk.
 *
 * Scenarios:
 *   1. build-review: FAIL -> exactly one rework -> PASS, measured delivery
 *   2. annotation on a changed line: injected into the next prompt, consumed
 *      only by a successful turn; a hard-failing turn keeps the note open
 *   3. relay: @mentions pick the order; the second leg inherits the first
 *      leg's host-measured file change
 *   4. two rooms at once: both model requests genuinely overlap in time, each
 *      writes app.js inside its own git worktree, events stay room-tagged
 *   5. cancel a slow run mid-flight: honest stop, no candidate, no write-back
 *   6. apply + remove the temporary worktree: explicit apply to the original
 *      checkout, removal cleans directory, branch and annotations
 *   7. structured memory: ranked once per turn (shared by producer/reviewer),
 *      pending candidates never injected as active memory
 *   8. Hindsight: per-room banks, recall block in prompts, 503 recall degrades
 *      honestly while the turn still runs, retained documents redact pasted
 *      secrets, failed/cancelled turns are never retained
 *   9. secrets: the model key and Hindsight key never appear in the renderer
 *      state, the DOM, biteam.json, mock request bodies/headers or logs
 *
 *   node build/teamblind.js
 *
 * Exits non-zero on any failed check or renderer console error.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PINNED = require('../package.json').electronVersion || '';
const { Store } = require('../electron/store');

const ROOM_A = 'room_blind';
const ROOM_B = 'room_conc_a';
const ROOM_C = 'room_conc_b';
const MODEL_KEY = 'sk-teamblind-' + Date.now().toString(36) + '-MODEL-KEY-DO-NOT-LEAK';
const HKEY = 'hsk-teamblind-' + Date.now().toString(36) + '-HINDSIGHT-KEY-DO-NOT-LEAK';
const LEAK_KEY = 'sk-blind-leak-ABCDEFGH12345678';
const HINDSIGHT_FACT = 'Hindsight 旧记录：支付栏窄屏回归要在 360px 宽度下检查按钮换行。';
const CONC_A_FACT = 'Hindsight 旧记录：甲群负责的版本号是 2。';
const MARKERS = ['BLIND-REVIEW', 'BLIND-ANNOT', 'BLIND-HARDFAIL', 'BLIND-RELAY', 'BLIND-CONC-A', 'BLIND-CONC-B', 'BLIND-SLOW'];

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 180) : ''));
}
function section(title) {
  console.log('\n[' + title + ']');
}
function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-teamblind-' + tag + '-'));
}
function read(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; }
}
function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function electronBinary() {
  const dir = path.join(ROOT, 'vendor', `electron-${process.platform}-${process.arch}`);
  if (process.platform === 'darwin') return path.join(dir, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  if (process.platform === 'win32') return path.join(dir, 'electron.exe');
  return path.join(dir, 'electron');
}

/* ------------------------------------------------------------------ model mock --- */

function startModel() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const meta = { overlap: false, slowArrived: false };
    const waiting = new Map();
    function barrier(marker) {
      return new Promise((resolveBarrier) => {
        waiting.set(marker, resolveBarrier);
        if (waiting.size >= 2) {
          meta.overlap = true;
          const fns = Array.from(waiting.values());
          waiting.clear();
          fns.forEach((fn) => fn());
        } else {
          const t = setTimeout(() => {
            if (waiting.has(marker)) {
              waiting.delete(marker);
              resolveBarrier();
            }
          }, 8000);
          if (t.unref) t.unref();
        }
      });
    }

    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', async () => {
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
        const record = { method: req.method, url: req.url, headers: req.headers, body, raw, status: 0 };
        requests.push(record);
        const send = (status, obj) => {
          record.status = status;
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(obj));
        };
        const sendCompletion = (message) => send(200, {
          id: 'chatcmpl-blind', object: 'chat.completion', model: (body && body.model) || 'mock-model',
          choices: [{
            index: 0, message,
            finish_reason: message && message.tool_calls ? 'tool_calls' : 'stop',
          }],
          usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
        });

        if (String(req.headers.authorization || '') !== 'Bearer ' + MODEL_KEY) {
          send(401, { error: { message: 'mock: wrong or missing key', type: 'invalid_request_error' } });
          return;
        }
        if (req.method === 'GET' && /\/models$/.test(String(req.url || ''))) {
          send(200, { data: [{ id: 'mock-model' }] });
          return;
        }
        if (req.method !== 'POST' || !/\/chat\/completions$/.test(String(req.url || ''))) {
          send(404, { error: { message: 'not found' } });
          return;
        }

        const messages = Array.isArray(body && body.messages) ? body.messages : [];
        const system = messages.filter((m) => m && m.role === 'system').map((m) => String(m.content || '')).join('\n');
        const user = messages.filter((m) => m && m.role === 'user').map((m) => String(m.content || '')).join('\n');
        const toolResults = messages.filter((m) => m && m.role === 'tool').map((m) => String(m.content || ''));
        const hasTool = toolResults.length > 0;
        const isReview = /独立验收人/.test(system);
        let task = user;
        const reqMatch = /【本次要求】\n([\s\S]*?)(?=\n【|$)/.exec(user);
        const revMatch = /【用户原始要求】\n([\s\S]*?)(?=\n【|$)/.exec(user);
        if (reqMatch) task = reqMatch[1];
        else if (revMatch) task = revMatch[1];
        const marker = MARKERS.find((m) => task.indexOf(m) !== -1) || '';
        const writeCall = (id, file, content) => ({
          role: 'assistant', content: '',
          tool_calls: [{ id, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: file, content }) } }],
        });
        const readCall = (id, file) => ({
          role: 'assistant', content: '',
          tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: file }) } }],
        });

        if (isReview) {
          if (marker === 'BLIND-REVIEW') {
            if (!hasTool) { sendCompletion(readCall('call_blind_read', 'blind-review.txt')); return; }
            const text = toolResults.join('\n');
            sendCompletion({ role: 'assistant', content: text.indexOf('DONE') !== -1
              ? '已读取项目文件，内容里确实有 DONE 标记。\nVERDICT: PASS'
              : '文件里没有 DONE 标记，需要返工。\nVERDICT: FAIL: 缺少 DONE 标记' });
            return;
          }
          sendCompletion({ role: 'assistant', content: '没有可验收的内容。\nVERDICT: FAIL: 没有对应的验收任务' });
          return;
        }
        if (marker === 'BLIND-HARDFAIL') {
          send(500, { error: { message: 'mock model exploded (BLIND-HARDFAIL)', type: 'server_error' } });
          return;
        }
        if (marker === 'BLIND-SLOW') {
          meta.slowArrived = true;
          const t = setTimeout(() => sendCompletion({ role: 'assistant', content: '慢慢来终于完成了。' }), 2600);
          if (t.unref) t.unref();
          return;
        }
        if (marker === 'BLIND-CONC-A' || marker === 'BLIND-CONC-B') {
          const run = async () => {
            if (!hasTool) await barrier(marker);
            if (!hasTool) {
              sendCompletion(writeCall(
                marker === 'BLIND-CONC-A' ? 'call_conc_a' : 'call_conc_b', 'app.js',
                marker === 'BLIND-CONC-A' ? 'const version = 2;\n' : 'const version = 3;\n'));
            } else {
              sendCompletion({ role: 'assistant', content: marker === 'BLIND-CONC-A' ? '甲群已改成 2。' : '乙群已改成 3。' });
            }
          };
          run();
          return;
        }
        if (marker === 'BLIND-REVIEW') {
          const rework = user.indexOf('【上一轮验收未通过，请针对性修正】') !== -1;
          if (!hasTool) {
            sendCompletion(writeCall(rework ? 'call_blind_rework' : 'call_blind_write', 'blind-review.txt',
              rework ? 'v2 DONE\n' : 'v1\n'));
          } else {
            sendCompletion({ role: 'assistant', content: rework ? '已按验收意见返工，补齐 DONE。' : '已写入第一版 blind-review.txt。' });
          }
          return;
        }
        if (marker === 'BLIND-ANNOT') {
          if (!hasTool) sendCompletion(writeCall('call_blind_annot', 'blind-review.txt', 'v3 DONE\n'));
          else sendCompletion({ role: 'assistant', content: '已按批注改成 v3。' });
          return;
        }
        if (marker === 'BLIND-RELAY') {
          const nm = /你的名字：([^\n]+)/.exec(user);
          const name = nm ? nm[1].trim() : '';
          const doc = name.indexOf('文档') !== -1;
          if (!hasTool) {
            sendCompletion(writeCall(doc ? 'call_relay_2' : 'call_relay_1',
              doc ? 'blind-relay-2.txt' : 'blind-relay-1.txt',
              doc ? 'relay part 2\n' : 'relay part 1\n'));
          } else {
            sendCompletion({ role: 'assistant', content: doc ? '第二棒写好了。' : '第一棒写好了。' });
          }
          return;
        }
        // Unknown task: fail honestly instead of inventing a reply.
        send(400, { error: { message: 'mock model does not know this task: ' + task.slice(0, 80), type: 'invalid_request_error' } });
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        meta,
        base: 'http://127.0.0.1:' + server.address().port,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/* --------------------------------------------------------------- hindsight mock --- */

function startHindsight() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
        const record = { method: req.method, url: req.url, headers: req.headers, body, raw, status: 0 };
        requests.push(record);
        const send = (status, obj) => {
          record.status = status;
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(obj));
        };
        if (String(req.headers.authorization || '') !== 'Bearer ' + HKEY) {
          send(401, { error: 'unauthorized' });
          return;
        }
        const url = String(req.url || '');
        const m = /^\/v1\/default\/banks\/([^/?]+)(\/.*)?$/.exec(url);
        const bank = m ? decodeURIComponent(m[1]) : '';
        const rest = m ? (m[2] || '') : '';
        if (req.method === 'GET' && url === '/health') { send(200, { status: 'ok' }); return; }
        if (req.method === 'GET' && url === '/version') { send(200, { version: '0.5.0' }); return; }
        if (req.method === 'GET' && /^\/v1\/default\/banks(\?|$)/.test(url)) {
          send(200, {
            banks: [{ bank_id: 'biteam-room_blind', name: 'biteam-room_blind', fact_count: 2, updated_at: '2026-12-01T00:00:00Z' }],
          });
          return;
        }
        if (req.method === 'PUT' && bank && !rest) {
          send(200, { bank_id: bank, name: (body && body.name) || bank });
          return;
        }
        if (req.method === 'POST' && rest === '/memories/recall') {
          if (bank === 'biteam-room_conc_b') {
            send(503, { error: 'temporarily unavailable' });
            return;
          }
          let results = [];
          if (bank === 'biteam-room_blind') {
            results = [{ text: HINDSIGHT_FACT, type: 'experience', occurred_start: '2026-12-01T00:00:00Z' }];
          } else if (bank === 'biteam-room_conc_a') {
            results = [{ text: CONC_A_FACT, type: 'experience', occurred_start: '2026-12-02T00:00:00Z' }];
          }
          send(200, { results });
          return;
        }
        if (req.method === 'POST' && rest === '/memories') {
          send(200, { success: true, items_count: Array.isArray(body && body.items) ? body.items.length : 0 });
          return;
        }
        if (req.method === 'POST' && rest === '/reflect') {
          send(200, { text: 'REFLECT-MOCK 这个群聊做过：写入 blind-review.txt 并通过验收。' });
          return;
        }
        if (req.method === 'GET' && rest === '/stats') {
          send(200, { bank_id: bank, fact_count: 3, pending_operations: 0 });
          return;
        }
        send(404, { error: 'not found: ' + req.method + ' ' + url });
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        base: 'http://127.0.0.1:' + server.address().port,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/* ------------------------------------------------------------------------ seed --- */

function seed(dir, modelBase) {
  const repo = path.join(dir, 'project');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.email', 'blind@example.invalid']);
  git(repo, ['config', 'user.name', 'BiTeam Blind']);
  fs.writeFileSync(path.join(repo, 'app.js'), 'const version = 1;\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'README.md'), '# teamblind project\n', 'utf8');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-m', 'init']);

  const store = new Store(dir);
  const state = store.get();
  const now = Date.now();
  state.providers = [{
    id: 'prov_blind', name: '盲测本地模型', preset: 'custom', dialect: 'openai',
    baseUrl: modelBase + '/v1', models: ['mock-model'], defaultModel: 'mock-model',
    createdAt: now, updatedAt: now,
  }];
  state.assistants = [{
    id: 'a_blind_prod', name: '制作', agentId: 'api', providerId: 'prov_blind',
    model: 'mock-model', instructions: '完成用户要求并写文件。', color: '#FF6A00',
    role: 'lead', sessions: {},
  }, {
    id: 'a_blind_rev', name: '验收', agentId: 'api', providerId: 'prov_blind',
    model: 'mock-model', instructions: '只读检查，给出明确结论。', color: '#3C8CE7',
    role: 'reviewer', sessions: {},
  }, {
    id: 'a_blind_doc', name: '文档', agentId: 'api', providerId: 'prov_blind',
    model: 'mock-model', instructions: '负责整理与写作；接力时接着前面队友的成果继续。', color: '#4CAF7A',
    role: 'member', sessions: {},
  }];
  const mkRoom = (id, name) => ({
    id, name, projectDir: repo, createdAt: now, memory: [], permissions: [], context: [],
    messages: [], annotations: [],
  });
  const rooms = [
    mkRoom(ROOM_A, '盲测主群'),
    mkRoom(ROOM_B, '并发甲群'),
    mkRoom(ROOM_C, '并发乙群'),
  ];
  state.rooms = rooms;
  state.activeRoomId = ROOM_A;
  state.tasks = [];
  state.memory = [
    {
      id: 'mem_blind_1', text: '盲测约定：改动 blind-review.txt 之后必须保留 DONE 标记，再由验收核对。',
      kind: 'procedure', status: 'active', source: 'manual', tags: ['blind-review.txt'],
      pinned: false, useCount: 0, createdAt: now - 2000, updatedAt: now - 2000,
    },
    {
      id: 'mem_blind_2', text: '盲测偏好：回答用中文，先给结论，再列出改动的文件。',
      kind: 'personal', status: 'active', source: 'manual', tags: [],
      pinned: false, useCount: 0, createdAt: now - 1000, updatedAt: now - 1000,
    },
  ];
  state.settings.autoApprove = true;
  state.settings.timeoutSec = 60;
  state.settings.injectMemory = true;
  state.settings.memoryBudget = 6000;
  state.settings.memoryMaxItems = 12;
  state.settings.memoryCandidates = true;
  state.settings.worktreeIsolation = true;
  state.hindsight = Object.assign({}, state.hindsight || {}, { enabled: false });
  store.save();
  return repo;
}

/* -------------------------------------------------------------- renderer script --- */

function rendererScript(hindsightBase) {
  return `
(async () => {
  const out = [];
  const check = (name, ok, detail) => out.push({
    name, ok: !!ok,
    detail: detail == null ? '' : String(detail).slice(0, 200),
  });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, timeout) => {
    const end = Date.now() + (timeout || 30000);
    while (Date.now() < end) {
      try { if (fn()) return true; } catch (_) {}
      await wait(100);
    }
    return false;
  };
  const events = [];
  window.api.onEvent((ev) => { events.push(ev); });
  const evCount = (fn) => events.filter(fn).length;
  const room = (id) => S.state.rooms.find((r) => r.id === (id || S.state.activeRoomId));
  const messages = () => room().messages || [];
  const assistants = () => messages().filter((m) => m.role === 'assistant');
  const setInput = (text) => {
    const el = document.getElementById('input');
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const clickMode = (mode) => {
    const btn = document.querySelector('.mode[data-mode="' + mode + '"]');
    if (btn) btn.click();
    return !!btn;
  };
  const sendViaComposer = async (text, expectAssistants, timeout) => {
    const before = assistants().length;
    setInput(text);
    document.getElementById('sendBtn').click();
    const done = await waitFor(
      () => !S.runningRooms.has(room().id) && assistants().length >= before + (expectAssistants || 1), timeout || 45000);
    if (!done) throw new Error('composer send timeout: ' + text.slice(0, 40));
    await wait(400);
    return assistants().slice(before);
  };
  const stateOf = async () => window.api.loadState();
  const roomOf = (st, id) => st.rooms.find((r) => r.id === id);
  const MODEL_KEY = ${JSON.stringify(MODEL_KEY)};
  const HKEY = ${JSON.stringify(HKEY)};
  const LEAK_KEY = ${JSON.stringify(LEAK_KEY)};
  const H_FACT = ${JSON.stringify(HINDSIGHT_FACT)};
  const C_FACT = ${JSON.stringify(CONC_A_FACT)};
  const H_BASE = ${JSON.stringify(hindsightBase)};
  const A_ID = ${JSON.stringify(ROOM_A)};
  const B_ID = ${JSON.stringify(ROOM_B)};
  const C_ID = ${JSON.stringify(ROOM_C)};

  // ---- boot --------------------------------------------------------------
  const booted = await waitFor(() => S.state && Array.isArray(S.state.rooms) && S.state.rooms.length >= 3, 60000);
  check('boot: renderer state loaded with three rooms', booted,
    booted ? '' : 'S.state still empty 60s after load');
  if (!booted) {
    return { ok: false, total: out.length, failed: out.filter((o) => !o.ok).map((o) => o.name),
      steps: out, error: 'renderer state never loaded' };
  }
  const A = room(A_ID);
  const B = room(B_ID);
  const C = room(C_ID);
  check('boot: blind room is active with the seeded assistants',
    !!A && S.state.activeRoomId === A_ID && S.state.assistants.length === 3 &&
    S.state.assistants.map((a) => a.name).join(',') === '制作,验收,文档',
    A && (S.state.activeRoomId + ' / ' + S.state.assistants.map((a) => a.name).join(',')));
  check('boot: structured memory is seeded and unused',
    S.state.memory.length === 2 && S.state.memory.every((m) => (m.useCount || 0) === 0),
    S.state.memory.map((m) => m.id + ':' + m.useCount).join(','));
  check('boot: provider and Hindsight start with no key and Hindsight disabled',
    !!S.state.providers[0] && S.state.providers[0].hasKey === false &&
    !!S.state.hindsight && S.state.hindsight.enabled === false && S.state.hindsight.hasKey === false,
    JSON.stringify({ provKey: S.state.providers[0] && S.state.providers[0].hasKey, hs: S.state.hindsight && { enabled: S.state.hindsight.enabled, hasKey: S.state.hindsight.hasKey } }));

  // ---- provider key through the real main-process vault --------------------
  const prov = S.state.providers[0];
  const provRes = await window.api.providerSave({
    provider: {
      id: prov.id, name: prov.name, preset: prov.preset, dialect: prov.dialect,
      baseUrl: prov.baseUrl, models: prov.models, defaultModel: prov.defaultModel,
    },
    apiKey: MODEL_KEY,
  });
  check('provider: key saved through the main-process vault',
    !!provRes && provRes.ok === true && provRes.provider && provRes.provider.hasKey === true,
    provRes && JSON.stringify({ ok: provRes.ok, hasKey: provRes.provider && provRes.provider.hasKey, err: provRes.error }));
  check('provider: save response never echoes the key', JSON.stringify(provRes).indexOf(MODEL_KEY) === -1, '');
  const stProv = await stateOf();
  check('provider: reloaded state sees a stored key but not the key itself',
    stProv.providers[0].hasKey === true && JSON.stringify(stProv).indexOf(MODEL_KEY) === -1, '');

  // ---- Hindsight config, connection, preview recall/reflect/stats ----------
  const hsCfg = {
    enabled: true, baseUrl: H_BASE, bankPrefix: 'biteam', autoRecall: true, autoRetain: true,
    retainImports: true, recallBudget: 'low', recallMaxChars: 4000, timeoutSec: 10,
  };
  const hsSave = await window.api.hindsightSave({ config: hsCfg, apiKey: HKEY });
  check('hindsight: config saved with the key in the vault',
    !!hsSave && hsSave.ok === true && !!hsSave.config && hsSave.config.enabled === true &&
    hsSave.config.hasKey === true && hsSave.config.baseUrl === H_BASE,
    hsSave && JSON.stringify({ ok: hsSave.ok, hasKey: hsSave.config && hsSave.config.hasKey, baseUrl: hsSave.config && hsSave.config.baseUrl, err: hsSave.error }));
  check('hindsight: save response never contains the key', JSON.stringify(hsSave).indexOf(HKEY) === -1, '');
  const hsGet = await window.api.hindsightGet();
  check('hindsight: get returns sanitized config only',
    !!hsGet && hsGet.ok === true && !!hsGet.config && hsGet.config.hasKey === true &&
    hsGet.config.enabled === true && JSON.stringify(hsGet).indexOf(HKEY) === -1, '');
  const hsTest = await window.api.hindsightTest({ config: hsGet.config });
  check('hindsight: connection test uses the vault key and reports the version and banks',
    !!hsTest && hsTest.ok === true && hsTest.hasKey === true &&
    !!hsTest.version && hsTest.version.version === '0.5.0' &&
    hsTest.bankCount === 1 && Array.isArray(hsTest.banks) && hsTest.banks[0] && hsTest.banks[0].bankId === 'biteam-room_blind' &&
    JSON.stringify(hsTest).indexOf(HKEY) === -1,
    hsTest && JSON.stringify({ ok: hsTest.ok, version: hsTest.version, bankCount: hsTest.bankCount, err: hsTest.error }));
  const hsRecall = await window.api.hindsightRecall({ roomId: A_ID, query: '支付栏之前怎么改的' });
  check('hindsight: on-demand recall returns a labelled block containing the recalled fact',
    !!hsRecall && hsRecall.ok === true && hsRecall.bankId === 'biteam-room_blind' &&
    hsRecall.items === 1 && String(hsRecall.block || '').indexOf(H_FACT) !== -1 &&
    String(hsRecall.block || '').indexOf('【Hindsight 长期记忆（跨机器 / 跨平台，按当前任务召回）】') === 0,
    hsRecall && JSON.stringify({ ok: hsRecall.ok, items: hsRecall.items, bankId: hsRecall.bankId, err: hsRecall.error }));
  const hsReflect = await window.api.hindsightReflect({ roomId: A_ID, query: '这个群做过什么' });
  check('hindsight: reflect returns the service answer attributed to Hindsight',
    !!hsReflect && hsReflect.ok === true && hsReflect.source === 'hindsight' &&
    hsReflect.bankId === 'biteam-room_blind' && String(hsReflect.text || '').indexOf('REFLECT-MOCK') !== -1,
    hsReflect && JSON.stringify({ ok: hsReflect.ok, source: hsReflect.source, text: String(hsReflect.text || '').slice(0, 40) }));
  const hsStats = await window.api.hindsightStats({ roomId: A_ID });
  check('hindsight: stats reports the room bank and the local queue',
    !!hsStats && hsStats.ok === true && hsStats.bankId === 'biteam-room_blind' &&
    !!hsStats.stats && hsStats.stats.fact_count === 3 && !!hsStats.queue && typeof hsStats.queue.queued === 'number',
    hsStats && JSON.stringify({ ok: hsStats.ok, bankId: hsStats.bankId, stats: hsStats.stats, err: hsStats.error }));

  // ---- build-review: FAIL -> exactly one rework -> PASS ---------------------
  check('composer: build-review mode can be selected', clickMode('build-review') && S.mode === 'build-review', S.mode);
  let reviewRuns = null;
  try {
    reviewRuns = await sendViaComposer('BLIND-REVIEW 请制作 blind-review.txt 并让验收通过', 4, 60000);
  } catch (err) {
    check('review: composer turn finished', false, String(err && err.message || err));
  }
  if (reviewRuns) {
    check('review: four messages in order (制作, 验收, 制作返工, 验收), all ok',
      reviewRuns.length === 4 && reviewRuns.map((m) => m.name).join(',') === '制作,验收,制作,验收' &&
      reviewRuns.every((m) => m.status === 'ok'),
      reviewRuns.map((m) => m.name + ':' + m.status).join(','));
    const vFail = reviewRuns[1] && reviewRuns[1].meta && reviewRuns[1].meta.verdict;
    const vPass = reviewRuns[3] && reviewRuns[3].meta && reviewRuns[3].meta.verdict;
    check('review: first independent review failed with the real reason',
      !!vFail && vFail.verdict === 'fail' && String(vFail.reason || '').indexOf('缺少 DONE 标记') !== -1,
      JSON.stringify(vFail));
    check('review: after one rework the reviewer passed with an explicit verdict',
      !!vPass && vPass.verdict === 'pass' && String(reviewRuns[3].text || '').indexOf('VERDICT: PASS') !== -1,
      JSON.stringify(vPass) + ' text=' + String(reviewRuns[3] && reviewRuns[3].text || '').slice(0, 60));
    const dlv = messages().filter((m) => m.kind === 'delivery').slice(-1)[0];
    check('review: one delivery records pass, 2 attempts, both roles and 1 file',
      !!dlv && !!dlv.meta && dlv.meta.verdict && dlv.meta.verdict.verdict === 'pass' &&
      dlv.meta.attempts === 2 && dlv.meta.producerName === '制作' && dlv.meta.reviewerName === '验收' &&
      !!dlv.meta.files && dlv.meta.files.total === 1 &&
      (dlv.meta.files.added || []).some((f) => f.path === 'blind-review.txt') && dlv.meta.status === 'pending',
      dlv && JSON.stringify({ verdict: dlv.meta.verdict, attempts: dlv.meta.attempts, files: dlv.meta.files, status: dlv.meta.status }));
    check('review: delivery card in the DOM shows verdict, attempt count, roles and file',
      (function () {
        const cards = document.querySelectorAll('.msg[data-delivery]');
        const card = cards[cards.length - 1];
        if (!card) return false;
        const t = card.textContent;
        return t.indexOf('验收通过') !== -1 && t.indexOf('待核对') !== -1 &&
          t.indexOf('制作 · 制作') !== -1 && t.indexOf('验收 · 验收') !== -1 &&
          t.indexOf('尝试 2 次') !== -1 && t.indexOf('blind-review.txt') !== -1;
      })(), '');
    check('review: renderer received one retry phase and both verdict events tagged to the room',
      evCount((e) => e.type === 'phase' && e.phase === 'retry' && e.roomId === A_ID) === 1 &&
      evCount((e) => e.type === 'verdict' && e.roomId === A_ID && e.verdict && e.verdict.verdict === 'fail') === 1 &&
      evCount((e) => e.type === 'verdict' && e.roomId === A_ID && e.verdict && e.verdict.verdict === 'pass') === 1,
      'retry=' + evCount((e) => e.type === 'phase' && e.phase === 'retry' && e.roomId === A_ID));
  }
  const stReview = await stateOf();
  const rReview = roomOf(stReview, A_ID);
  const aRows = rReview ? rReview.messages.filter((m) => m.role === 'assistant') : [];
  check('review: persisted room keeps 4 assistant rows with fail then pass verdicts',
    !!rReview && aRows.length === 4 && aRows.every((m) => m.status === 'ok') &&
    aRows[1].meta.verdict.verdict === 'fail' && aRows[3].meta.verdict.verdict === 'pass', aRows.map((m) => m.status).join(','));
  const dlvA1 = rReview && rReview.messages.filter((m) => m.kind === 'delivery').slice(-1)[0];
  check('review: persisted delivery is truthful after reload',
    !!dlvA1 && dlvA1.meta.verdict.verdict === 'pass' && dlvA1.meta.attempts === 2 &&
    dlvA1.meta.reviewerName === '验收' && dlvA1.meta.files.total === 1 && dlvA1.meta.status === 'pending',
    dlvA1 && JSON.stringify({ attempts: dlvA1.meta.attempts, files: dlvA1.meta.files }));
  check('review: a git worktree was created for the room under the managed root',
    !!rReview && !!rReview.worktree && String(rReview.worktree.workdir).indexOf('worktrees') !== -1 &&
    String(rReview.worktree.branch).indexOf('biteam/wt/') === 0 &&
    String(rReview.worktree.workdir).indexOf(A_ID) !== -1 &&
    rReview.worktree.projectDir && String(rReview.worktree.workdir) !== String(rReview.projectDir),
    rReview && rReview.worktree && JSON.stringify({ branch: rReview.worktree.branch, dir: String(rReview.worktree.workdir).split('worktrees').pop() }));
  const cand1 = rReview && (rReview.memory || []).find((m) => m.status === 'pending');
  check('review: a verified PASS produces one pending memory candidate with provenance',
    !!rReview && (rReview.memory || []).filter((m) => m.status === 'pending').length === 1 &&
    !!cand1 && cand1.source === 'auto' && String(cand1.text || '').indexOf('已验收通过') !== -1 &&
    String(cand1.text || '').indexOf('blind-review.txt') !== -1 && (cand1.useCount || 0) === 0 &&
    !!cand1.provenance && cand1.provenance.mode === 'build-review' &&
    cand1.provenance.verdict === 'pass' && (cand1.provenance.files || []).indexOf('blind-review.txt') !== -1,
    JSON.stringify({ pending: rReview && (rReview.memory || []).filter((m) => m.status === 'pending').length, text: cand1 && String(cand1.text || '').slice(0, 60) }));
  check('review: shared structured memory was counted once for the whole two-role turn',
    stReview.memory.length === 2 && stReview.memory.every((m) => m.useCount === 1),
    stReview.memory.map((m) => m.id + ':' + m.useCount).join(','));
  const inboxNow = inboxItems();
  check('review: inbox surfaces the failed verdict and the pending memory candidate',
    inboxNow.some((it) => it.kind === 'verdict' && it.roomId === A_ID && String(it.detail).indexOf('缺少 DONE 标记') !== -1) &&
    inboxNow.some((it) => it.kind === 'memory' && it.roomId === A_ID && it.badge === '待确认记忆'),
    inboxNow.map((it) => it.kind).join(','));
  openInbox();
  await wait(200);
  check('review: inbox modal lists the pending items in the DOM',
    (function () {
      const box = document.getElementById('inboxList');
      const t = box ? box.textContent : '';
      return t.indexOf('验收未通过') !== -1 && t.indexOf('待确认记忆') !== -1 && t.indexOf('缺少 DONE 标记') !== -1;
    })(), '');
  closeModal('inboxModal');
  const retainOkA = (min) => waitFor(() =>
    evCount((e) => e.type === 'hindsight_retain' && e.roomId === A_ID && e.ok === true) >= min, 12000);
  const gotRetain1 = await retainOkA(1);
  const actA = S.hindsight.lastByRoom[A_ID] || {};
  check('hindsight: the successful turn queued a write and then confirmed it landed',
    gotRetain1 && evCount((e) => e.type === 'hindsight_retain' && e.roomId === A_ID && e.queued === true) >= 1 &&
    !!actA.lastRetain && actA.lastRetain.ok === true && actA.lastRetain.jobKind === 'turn',
    JSON.stringify(actA.lastRetain));
  check('hindsight: the turn remembered the recall result (1 item) for the room',
    !!actA.lastRecall && actA.lastRecall.ok === true && actA.lastRecall.items === 1, JSON.stringify(actA.lastRecall));

  // ---- annotations: consumed only by a successful annotated turn -----------
  const ann1 = await window.api.annotationAdd({
    roomId: A_ID, file: 'blind-review.txt', line: 1, side: 'new', text: '请把版本改成 v3', snippet: 'v2 DONE',
  });
  check('annotation: added against a changed line in the isolated checkout',
    !!ann1 && ann1.ok === true && ann1.pending === 1 && !!ann1.item && String(ann1.item.id).indexOf('ann_') === 0,
    ann1 && JSON.stringify({ ok: ann1.ok, pending: ann1.pending, err: ann1.error }));
  const ann1Dup = await window.api.annotationAdd({
    roomId: A_ID, file: 'blind-review.txt', line: 1, side: 'new', text: '请把版本改成 v3', snippet: 'v2 DONE',
  });
  check('annotation: an identical note is deduplicated, not stacked',
    !!ann1Dup && ann1Dup.ok === true && ann1Dup.duplicate === true && ann1Dup.pending === 1,
    ann1Dup && JSON.stringify({ dup: ann1Dup.duplicate, pending: ann1Dup.pending }));
  check('composer: single mode can be selected', clickMode('single') && S.mode === 'single', S.mode);
  let annotRuns = null;
  try {
    annotRuns = await sendViaComposer('BLIND-ANNOT 按批注继续改，顺便记下 ' + LEAK_KEY + ' 这个别外传', 1, 45000);
  } catch (err) {
    check('annot: composer turn finished', false, String(err && err.message || err));
  }
  if (annotRuns && annotRuns.length) {
    const am = annotRuns[annotRuns.length - 1];
    check('annot: the annotated turn succeeded and wrote v3',
      am && am.status === 'ok' && am.name === '制作' && String(am.text || '').indexOf('v3') !== -1 &&
      !!am.meta && !!am.meta.files && (am.meta.files.modified || []).some((f) => f.path === 'blind-review.txt'),
      am && JSON.stringify({ status: am.status, files: am.meta && am.meta.files }));
    check('annot: the renderer saw annotations_sent for the pending note',
      evCount((e) => e.type === 'annotations_sent' && e.roomId === A_ID && (e.ids || []).indexOf(ann1.item.id) !== -1) === 1, '');
  }
  const stAnn = await stateOf();
  const rAnn = roomOf(stAnn, A_ID);
  const annRow = rAnn && (rAnn.annotations || []).find((a) => ann1 && a.id === ann1.item.id);
  check('annot: a successful turn marks the note sent with the turn id',
    !!annRow && annRow.status === 'sent' && annRow.sentAt > 0 && !!annRow.turnId,
    annRow && JSON.stringify({ status: annRow.status, sentAt: annRow.sentAt }));
  check('annot: room memory now has two distinct pending candidates',
    !!rAnn && (rAnn.memory || []).filter((m) => m.status === 'pending').length === 2,
    rAnn && (rAnn.memory || []).filter((m) => m.status === 'pending').length);
  check('annot: structured memory counted the turn once more (not once per role)',
    stAnn.memory.every((m) => m.useCount === 2), stAnn.memory.map((m) => m.id + ':' + m.useCount).join(','));
  const diffA1 = await window.api.worktreeDiff(A_ID);
  check('worktree: diff lists blind-review.txt with the v3 content and the sent note',
    !!diffA1 && diffA1.ok === true && Array.isArray(diffA1.files) &&
    diffA1.files.some((f) => f.path === 'blind-review.txt') &&
    String(diffA1.patch || '').indexOf('v3 DONE') !== -1 &&
    (diffA1.annotations || []).some((a) => a.id === ann1.item.id && a.status === 'sent') && diffA1.running === false,
    diffA1 && JSON.stringify({ files: (diffA1.files || []).map((f) => f.path), ann: (diffA1.annotations || []).map((a) => a.status) }));
  await retainOkA(2);

  // ---- a failed turn must not consume the annotation or create a candidate ----
  const ann2 = await window.api.annotationAdd({
    roomId: A_ID, file: 'blind-review.txt', line: 1, side: 'new',
    text: '这条批注在失败轮后应保持待发送', snippet: 'v3 DONE',
  });
  check('annotation: a second note is queued as pending', !!ann2 && ann2.ok === true && ann2.pending === 1,
    JSON.stringify({ pending: ann2 && ann2.pending }));
  let failRuns = null;
  try {
    failRuns = await sendViaComposer('BLIND-HARDFAIL 这一轮模型会失败', 1, 45000);
  } catch (err) {
    check('fail: composer turn finished', false, String(err && err.message || err));
  }
  if (failRuns && failRuns.length) {
    const fm = failRuns[failRuns.length - 1];
    check('fail: the model error is shown as a failed turn with no invented text',
      fm && fm.status === 'error' && !String(fm.text || '').trim() &&
      !!fm.meta && String(fm.meta.error || '').indexOf('mock model exploded') !== -1,
      fm && JSON.stringify({ status: fm.status, error: fm.meta && fm.meta.error }));
  }
  await wait(500);
  const stFail = await stateOf();
  const rFail = roomOf(stFail, A_ID);
  const ann2Row = rFail && (rFail.annotations || []).find((a) => ann2 && a.id === ann2.item.id);
  check('fail: the open annotation stays open after a failed turn',
    !!ann2Row && ann2Row.status === 'open' && !ann2Row.turnId, ann2Row && ann2Row.status);
  check('fail: no memory candidate is created for a failed turn',
    !!rFail && (rFail.memory || []).filter((m) => m.status === 'pending').length === 2,
    rFail && (rFail.memory || []).filter((m) => m.status === 'pending').length);
  check('fail: no delivery card is recorded for a turn with no measured result',
    !!rFail && rFail.messages.filter((m) => m.kind === 'delivery').length === 2,
    rFail && rFail.messages.filter((m) => m.kind === 'delivery').length);
  check('fail: no Hindsight write was queued for the failed turn',
    evCount((e) => e.type === 'hindsight_retain' && e.roomId === A_ID && e.queued === true) === 2,
    evCount((e) => e.type === 'hindsight_retain' && e.roomId === A_ID && e.queued === true));

  // ---- relay: mentions choose the order; measured facts travel to leg 2 ------
  check('composer: relay mode can be selected', clickMode('relay') && S.mode === 'relay', S.mode);
  let relayRuns = null;
  try {
    relayRuns = await sendViaComposer('@制作 @文档 BLIND-RELAY 请接力写两个文件', 2, 60000);
  } catch (err) {
    check('relay: composer turn finished', false, String(err && err.message || err));
  }
  if (relayRuns) {
    check('relay: mentioned assistants ran in mention order and both succeeded',
      relayRuns.length === 2 && relayRuns[0].name === '制作' && relayRuns[1].name === '文档' &&
      relayRuns[0].status === 'ok' && relayRuns[1].status === 'ok',
      relayRuns.map((m) => m.name + ':' + m.status).join(','));
    const dlvR = messages().filter((m) => m.kind === 'delivery').slice(-1)[0];
    check('relay: one delivery records both legs and both measured files',
      !!dlvR && !!dlvR.meta && dlvR.meta.producerName === '制作 → 文档' && dlvR.meta.attempts === 2 &&
      !!dlvR.meta.files && dlvR.meta.files.total === 2 &&
      (dlvR.meta.files.added || []).some((f) => f.path === 'blind-relay-1.txt') &&
      (dlvR.meta.files.added || []).some((f) => f.path === 'blind-relay-2.txt'),
      dlvR && JSON.stringify({ producerName: dlvR.meta && dlvR.meta.producerName, attempts: dlvR.meta && dlvR.meta.attempts, files: dlvR.meta && dlvR.meta.files }));
  }
  const stRelay = await stateOf();
  const rRelay = roomOf(stRelay, A_ID);
  check('relay: room memory accumulates one candidate per passing turn',
    !!rRelay && (rRelay.memory || []).filter((m) => m.status === 'pending').length === 3,
    rRelay && (rRelay.memory || []).filter((m) => m.status === 'pending').length);
  const gotRetain3 = await retainOkA(3);
  check('relay: the shared turn queued exactly one Hindsight write',
    gotRetain3 && evCount((e) => e.type === 'hindsight_retain' && e.roomId === A_ID && e.queued === true) === 3,
    evCount((e) => e.type === 'hindsight_retain' && e.roomId === A_ID && e.queued === true));

  // ---- two rooms at once, each in its own isolated worktree -----------------
  await wait(400);
  const evStart = events.length;
  let rB = null; let rC = null;
  try {
    const pB = window.api.send({ roomId: B_ID, text: 'BLIND-CONC-A 把版本改成 2', mode: 'single' });
    const pC = window.api.send({ roomId: C_ID, text: 'BLIND-CONC-B 把版本改成 3', mode: 'single' });
    const both = await Promise.all([pB, pC]);
    rB = both[0]; rC = both[1];
  } catch (err) {
    check('concurrent: both direct sends resolved', false, String(err && err.message || err));
  }
  const concSettled = await waitFor(() => !S.runningRooms.has(B_ID) && !S.runningRooms.has(C_ID), 10000);
  await wait(900);
  check('concurrent: both rooms completed',
    !!rB && !!rC && rB.ok === true && rC.ok === true,
    JSON.stringify({ b: rB && { ok: rB.ok, err: rB.error }, c: rC && { ok: rC.ok, err: rC.error } }));
  check('concurrent: each room got its own isolated workdir under the managed root',
    !!rB && !!rC && !!rB.isolation && !!rC.isolation &&
    rB.isolation.mode === 'created' && rC.isolation.mode === 'created' &&
    String(rB.isolation.workdir).indexOf('worktrees') !== -1 && String(rC.isolation.workdir).indexOf('worktrees') !== -1 &&
    String(rB.isolation.workdir).indexOf(B_ID) !== -1 && String(rC.isolation.workdir).indexOf(C_ID) !== -1 &&
    rB.isolation.workdir !== rC.isolation.workdir,
    JSON.stringify({ b: rB && rB.isolation, c: rC && rC.isolation }));
  check('concurrent: each room measured only its own app.js change',
    !!rB && !!rC && !!rB.files && !!rC.files && rB.files.total === 1 && rC.files.total === 1 &&
    (rB.files.modified || []).some((f) => f.path === 'app.js') &&
    (rC.files.modified || []).some((f) => f.path === 'app.js'),
    JSON.stringify({ b: rB && rB.files && rB.files.total, c: rC && rC.files && rC.files.total }));
  const win = events.slice(evStart);
  check('concurrent: every event in the overlap window carried the right room id',
    win.length >= 10 && win.every((e) => e.roomId === B_ID || e.roomId === C_ID) &&
    win.some((e) => e.roomId === B_ID) && win.some((e) => e.roomId === C_ID),
    win.length + ' events; rooms=' + Array.from(new Set(win.map((e) => e.roomId))).join(','));
  check('concurrent: the renderer settled with no room left running',
    concSettled && S.runningRooms.size === 0, 'running=' + Array.from(S.runningRooms).join(','));
  check('concurrent: room B recalled its own fact while room C honestly recorded a failed recall',
    !!S.hindsight.lastByRoom[B_ID] && !!S.hindsight.lastByRoom[B_ID].lastRecall &&
    S.hindsight.lastByRoom[B_ID].lastRecall.ok === true && S.hindsight.lastByRoom[B_ID].lastRecall.items >= 1 &&
    !!S.hindsight.lastByRoom[C_ID] && !!S.hindsight.lastByRoom[C_ID].lastRecall &&
    S.hindsight.lastByRoom[C_ID].lastRecall.ok === false && !!S.hindsight.lastByRoom[C_ID].lastRecall.error,
    JSON.stringify({ b: S.hindsight.lastByRoom[B_ID] && S.hindsight.lastByRoom[B_ID].lastRecall, c: S.hindsight.lastByRoom[C_ID] && S.hindsight.lastByRoom[C_ID].lastRecall }));
  const stConc = await stateOf();
  const rB1 = roomOf(stConc, B_ID);
  const rC1 = roomOf(stConc, C_ID);
  check('concurrent: persisted state keeps two separate worktrees and one reply each',
    !!rB1 && !!rC1 && !!rB1.worktree && !!rC1.worktree &&
    rB1.worktree.path !== rC1.worktree.path && rB1.worktree.workdir !== rC1.worktree.workdir &&
    rB1.messages.filter((m) => m.role === 'assistant').length === 1 &&
    rC1.messages.filter((m) => m.role === 'assistant').length === 1 &&
    rB1.messages.filter((m) => m.role === 'assistant')[0].status === 'ok' &&
    rC1.messages.filter((m) => m.role === 'assistant')[0].status === 'ok', '');
  check('concurrent: each room has its own pending memory candidate',
    !!rB1 && !!rC1 && rB1.memory.filter((m) => m.status === 'pending').length === 1 &&
    rC1.memory.filter((m) => m.status === 'pending').length === 1, '');
  const gotRetainsBC = await waitFor(() =>
    evCount((e) => e.type === 'hindsight_retain' && e.roomId === B_ID && e.ok === true) === 1 &&
    evCount((e) => e.type === 'hindsight_retain' && e.roomId === C_ID && e.ok === true) === 1, 12000);
  check('concurrent: both successful turns wrote back to their own room banks', gotRetainsBC, '');

  // ---- cancel a slow run: honest stop, no candidate, no write-back ---------
  const slowPromise = window.api.send({ roomId: B_ID, text: 'BLIND-SLOW 请慢慢想很久', mode: 'single' });
  const started = await waitFor(() => S.runningRooms.has(B_ID), 10000);
  check('stop: the slow run enters the running state', started, '');
  await wait(250);
  const cRes = await window.api.cancel(B_ID);
  const slowRes = await slowPromise.catch((e) => ({ ok: false, error: String(e) }));
  const stopped = await waitFor(() => !S.runningRooms.has(B_ID), 8000);
  await wait(500);
  check('stop: cancel accepted for the running room', !!cRes && cRes.ok === true, JSON.stringify(cRes));
  check('stop: the send returns a real stop instead of a fake success',
    !!slowRes && slowRes.ok === false && String(slowRes.error || '').indexOf('已停止') !== -1,
    JSON.stringify({ ok: slowRes && slowRes.ok, err: slowRes && slowRes.error }));
  check('stop: the renderer clears the running state', stopped && !S.runningRooms.has(B_ID), '');
  const stSlow = await stateOf();
  const rSlow = roomOf(stSlow, B_ID);
  const lastSlow = rSlow ? rSlow.messages.filter((m) => m.role === 'assistant').slice(-1)[0] : null;
  check('stop: the assistant row is cancelled with no invented text',
    !!lastSlow && lastSlow.status === 'cancelled' && !String(lastSlow.text || '').trim(),
    lastSlow && JSON.stringify({ status: lastSlow.status, text: lastSlow.text }));
  check('stop: a cancelled turn adds no candidate and no delivery',
    !!rSlow && rSlow.memory.filter((m) => m.status === 'pending').length === 1 &&
    rSlow.messages.filter((m) => m.kind === 'delivery').length === 1,
    rSlow && JSON.stringify({ mem: rSlow.memory.filter((m) => m.status === 'pending').length, dlv: rSlow.messages.filter((m) => m.kind === 'delivery').length }));
  check('stop: no Hindsight write was queued for the cancelled turn',
    evCount((e) => e.type === 'hindsight_retain' && e.roomId === B_ID) === 2,
    'B retain events=' + evCount((e) => e.type === 'hindsight_retain' && e.roomId === B_ID));

  // ---- apply the isolated changes, then remove the temporary worktree ------
  const diffA = await window.api.worktreeDiff(A_ID);
  check('worktree: diff lists all three files and both notes before applying',
    !!diffA && diffA.ok === true && Array.isArray(diffA.files) &&
    ['blind-review.txt', 'blind-relay-1.txt', 'blind-relay-2.txt'].every((p) => diffA.files.some((f) => f.path === p)) &&
    (diffA.annotations || []).length === 2,
    diffA && JSON.stringify({ files: (diffA.files || []).map((f) => f.path), ann: (diffA.annotations || []).length }));
  const applyRes = await window.api.worktreeApply(A_ID);
  check('worktree: apply copies all three measured files back to the original checkout',
    !!applyRes && applyRes.ok === true && applyRes.applied === 3,
    JSON.stringify(applyRes).slice(0, 160));
  const diffB = await window.api.worktreeDiff(B_ID);
  check('worktree: room B keeps its own app.js change in its own checkout',
    !!diffB && diffB.ok === true && (diffB.files || []).some((f) => f.path === 'app.js'),
    JSON.stringify({ ok: diffB && diffB.ok, files: diffB && (diffB.files || []).map((f) => f.path), err: diffB && diffB.error }));
  const rmRes = await window.api.worktreeRemove(A_ID);
  check('worktree: remove clears the worktree and its annotations',
    !!rmRes && rmRes.ok === true && rmRes.removed === true && rmRes.clearedAnnotations === 2 &&
    !!rmRes.room && rmRes.room.worktree === null && (rmRes.room.annotations || []).length === 0,
    JSON.stringify({ ok: rmRes && rmRes.ok, removed: rmRes && rmRes.removed, cleared: rmRes && rmRes.clearedAnnotations }));
  const stEnd = await stateOf();
  const rAEnd = roomOf(stEnd, A_ID);
  check('worktree: reloaded room record has no worktree and no stale annotations',
    !!rAEnd && rAEnd.worktree === null && (rAEnd.annotations || []).length === 0 && rAEnd.messages.length > 10,
    rAEnd && JSON.stringify({ worktree: rAEnd.worktree, ann: (rAEnd.annotations || []).length, msgs: rAEnd.messages.length }));
  const wgEnd = await window.api.worktreeGet(A_ID);
  check('worktree: get reports no worktree after removal', !!wgEnd && wgEnd.ok === true && wgEnd.worktree === null,
    JSON.stringify({ ok: wgEnd && wgEnd.ok, wt: !!wgEnd && wgEnd.worktree }));
  check('worktree: renderer received applied and removed events tagged to the room',
    evCount((e) => e.type === 'worktree' && e.roomId === A_ID && e.applied === true) === 1 &&
    evCount((e) => e.type === 'worktree' && e.roomId === A_ID && e.removed === true) === 1, '');

  // ---- secrets never reached the renderer, the state, or the DOM -----------
  const finalText = JSON.stringify(stEnd);
  check('secrets: neither the model key nor the Hindsight key is in persisted state',
    finalText.indexOf(MODEL_KEY) === -1 && finalText.indexOf(HKEY) === -1, '');
  check('secrets: neither key is in the live renderer state', (function () {
    const t = JSON.stringify(S.state);
    return t.indexOf(MODEL_KEY) === -1 && t.indexOf(HKEY) === -1;
  })(), '');
  check('secrets: neither key is anywhere in the DOM text', (function () {
    const t = document.body.textContent || '';
    return t.indexOf(MODEL_KEY) === -1 && t.indexOf(HKEY) === -1;
  })(), '');
  check('state: the live renderer state mirrors the removed worktree', (function () {
    const liveA = room(A_ID);
    return !!liveA && liveA.worktree === null;
  })(), '');

  return {
    ok: out.every((o) => o.ok),
    total: out.length,
    failed: out.filter((o) => !o.ok).map((o) => o.name),
    steps: out,
    secureMode: (S.secureStorage && S.secureStorage.mode) || 'unknown',
  };
})()
`;
}

/* ------------------------------------------------------------------ model parse --- */

function classifyModelRequest(req) {
  const body = req.body || {};
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const sys = messages.filter((m) => m && m.role === 'system').map((m) => String(m.content || '')).join('\n');
  const user = messages.filter((m) => m && m.role === 'user').map((m) => String(m.content || '')).join('\n');
  const tools = messages.filter((m) => m && m.role === 'tool').map((m) => String(m.content || ''));
  const toolNames = (body.tools || []).map((t) => t && t.function && t.function.name).filter(Boolean);
  const isReview = /独立验收人/.test(sys);
  let task = user;
  const reqMatch = /【本次要求】\n([\s\S]*?)(?=\n【|$)/.exec(user);
  const revMatch = /【用户原始要求】\n([\s\S]*?)(?=\n【|$)/.exec(user);
  if (reqMatch) task = reqMatch[1];
  else if (revMatch) task = revMatch[1];
  return { req, body, sys, user, tools, toolNames, isReview, task };
}

function writeCalls(parsed) {
  const out = [];
  for (const p of parsed) {
    for (const m of (p.body.messages || [])) {
      if (!m || m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
      for (const tc of m.tool_calls) {
        if (!tc || !tc.function || tc.function.name !== 'write_file') continue;
        let args = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch (_) { args = {}; }
        out.push({ path: args.path, content: args.content });
      }
    }
  }
  return out;
}

/* ----------------------------------------------------------------------- main --- */

async function main() {
  console.log('==============================================================');
  console.log(' BiTeam collaboration + long-term memory full-chain blind test');
  console.log('==============================================================\n');

  const userData = tmpdir('data');
  const model = await startModel();
  const hindsight = await startHindsight();
  const repo = seed(userData, model.base);
  const scriptPath = path.join(os.tmpdir(), 'biteam-teamblind-' + Date.now() + '.js');
  fs.writeFileSync(scriptPath, rendererScript(hindsight.base), 'utf8');

  const bin = electronBinary();
  if (!fs.existsSync(bin)) {
    console.error('Electron runtime missing: ' + bin + ' (pin ' + PINNED + ')');
    await model.close();
    await hindsight.close();
    process.exit(1);
  }

  console.log('runtime : ' + bin);
  console.log('userData: ' + userData);
  console.log('project : ' + repo);
  console.log('model   : ' + model.base);
  console.log('hindsight: ' + hindsight.base + '\n');

  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(bin, [
    ROOT,
    '--no-sandbox', '--disable-gpu',
    '--user-data-dir=' + userData,
    '--uitest=' + scriptPath,
  ], { env });

  let stdout = '';
  let stderr = '';
  let timedOut = false;
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const timer = setTimeout(() => {
    timedOut = true;
    try { child.kill('SIGKILL'); } catch (_) {}
  }, 240000);
  const code = await new Promise((resolve) => {
    child.on('exit', (c) => resolve(c == null ? -1 : c));
  });
  clearTimeout(timer);
  await model.close();
  await hindsight.close();

  const combined = stdout + stderr;
  const consoleErrors = combined.split('\n').filter((l) => l.startsWith('RENDERER_CONSOLE['));
  const line = combined.split('\n').find((l) => l.startsWith('UITEST_JSON '));
  let result = null;
  if (line) {
    try { result = JSON.parse(line.slice('UITEST_JSON '.length)); } catch (_) { result = null; }
  }

  if (result && result.steps) {
    for (const step of result.steps) check(step.name, step.ok, step.detail);
  } else {
    check('renderer test produced a result', false, (result && result.error) || combined.slice(-1600));
  }
  if (consoleErrors.length) {
    section('renderer console errors');
    for (const e of consoleErrors) console.log('  ' + e);
  }

  section('process outcome');
  check('Electron exited cleanly', !timedOut && code === 0, 'code=' + code + (timedOut ? ' (timeout)' : ''));
  check('renderer reported no script error', !(result && result.error), result && result.error);
  check('renderer emitted no console errors', consoleErrors.length === 0, consoleErrors.length + ' errors');

  /* ---- what the mock model actually received ---------------------------- */
  section('what the mock model actually received');
  const posts = model.requests.filter((r) => r.method === 'POST' && /\/chat\/completions$/.test(r.url || ''));
  const parsed = posts.map(classifyModelRequest);
  const producers = parsed.filter((p) => !p.isReview);
  const reviewers = parsed.filter((p) => p.isReview);
  const withMarker = (list, marker) => list.filter((p) => p.task.indexOf(marker) !== -1);

  check('model: every request carried the exact Bearer key from the vault',
    posts.length >= 10 && posts.every((r) => r.headers.authorization === 'Bearer ' + MODEL_KEY),
    posts.length + ' posts, ' + posts.filter((r) => r.headers.authorization !== 'Bearer ' + MODEL_KEY).length + ' unauthorised');
  check('model: the model key was never placed in a request body',
    model.requests.every((r) => String(r.raw || '').indexOf(MODEL_KEY) === -1), '');
  check('model: the Hindsight key never reached the model server',
    model.requests.every((r) => JSON.stringify(r.headers || {}).indexOf(HKEY) === -1 && String(r.raw || '').indexOf(HKEY) === -1), '');
  check('model: producer kept write/run tools while reviewer stayed read-only',
    producers.length > 0 && producers.every((p) =>
      p.toolNames.indexOf('write_file') !== -1 && p.toolNames.indexOf('run_command') !== -1) &&
    reviewers.length >= 4 && reviewers.every((p) =>
      p.toolNames.indexOf('read_file') !== -1 && p.toolNames.indexOf('list_dir') !== -1 &&
      p.toolNames.indexOf('write_file') === -1 && p.toolNames.indexOf('run_command') === -1),
    producers.length + ' producer / ' + reviewers.length + ' reviewer requests');

  const prReview = withMarker(producers, 'BLIND-REVIEW');
  const rvReview = withMarker(reviewers, 'BLIND-REVIEW');
  check('review: producer ran exactly two drafts (initial + one rework), each with a tool step and final answer',
    prReview.length === 4 && prReview.filter((p) => !p.tools.length).length === 2,
    prReview.length + ' requests');
  check('review: reviewer ran exactly two independent checks',
    rvReview.length === 4 && rvReview.filter((p) => !p.tools.length).length === 2, rvReview.length + ' requests');
  const prWrites = writeCalls(prReview);
  check('review: the first draft wrote v1 and the rework wrote v2 DONE to blind-review.txt',
    prWrites.length === 2 && prWrites[0].path === 'blind-review.txt' && prWrites[0].content === 'v1\n' &&
    prWrites[1].path === 'blind-review.txt' && prWrites[1].content === 'v2 DONE\n',
    JSON.stringify(prWrites));
  const reworkPrompts = prReview.filter((p) => p.user.indexOf('【上一轮验收未通过，请针对性修正】') !== -1);
  check('review: only the second draft prompt carried the reviewer failure reason',
    reworkPrompts.length === 2 && reworkPrompts.every((p) => p.user.indexOf('缺少 DONE 标记') !== -1),
    reworkPrompts.length + ' rework prompts');
  check('review: reviewer saw host-measured file facts, not just the producer claim',
    rvReview.length === 4 && rvReview.every((p) =>
      p.user.indexOf('【宿主实测到的文件改动（1 个，来自磁盘快照，不是对方自述）】') !== -1 &&
      p.user.indexOf('【制作 的自述】') !== -1) &&
    rvReview.slice(0, 2).every((p) => p.user.indexOf('+ blind-review.txt') !== -1) &&
    rvReview.slice(2).every((p) => p.user.indexOf('~ blind-review.txt') !== -1),
    rvReview.map((p) => (p.user.indexOf('+ blind-review.txt') !== -1 ? '+' : (p.user.indexOf('~ blind-review.txt') !== -1 ? '~' : '?'))).join(''));

  check('memory: every producer and reviewer prompt carried the ranked structured memory block',
    producers.length > 0 && producers.every((p) => p.user.indexOf('【强化记忆 · 已按当前任务相关度选取 2/2 条】') !== -1) &&
    reviewers.length > 0 && reviewers.every((p) => p.user.indexOf('【强化记忆 · 已按当前任务相关度选取 2/2 条】') !== -1),
    '');
  check('memory: pending candidates were never injected as active memory',
    prReview.every((p) => p.user.indexOf('已验收通过') === -1), '');

  const prAnnot = withMarker(producers, 'BLIND-ANNOT');
  const prHard = withMarker(producers, 'BLIND-HARDFAIL');
  const prRelay = withMarker(producers, 'BLIND-RELAY');
  const prConcA = withMarker(producers, 'BLIND-CONC-A');
  const prConcB = withMarker(producers, 'BLIND-CONC-B');
  const prSlow = withMarker(producers, 'BLIND-SLOW');

  check('hindsight: room A producer and reviewer prompts carried the labelled recalled fact',
    prReview.concat(rvReview).every((p) =>
      p.user.indexOf('【Hindsight 长期记忆（跨机器 / 跨平台，按当前任务召回）】') !== -1 &&
      p.user.indexOf(HINDSIGHT_FACT) !== -1), '');
  check('hindsight: annot, hard-fail and relay turns still carried the room A recalled fact',
    prAnnot.concat(prHard, prRelay).every((p) => p.user.indexOf(HINDSIGHT_FACT) !== -1),
    JSON.stringify({ annot: prAnnot.length, hard: prHard.length, relay: prRelay.length }));
  check('hindsight: room B got its own recalled fact; room C ran on without a memory block after the 503',
    prConcA.length === 2 && prConcA.every((p) => p.user.indexOf(CONC_A_FACT) !== -1) &&
    prConcB.length === 2 && prConcB.every((p) => p.user.indexOf('【Hindsight 长期记忆') === -1),
    JSON.stringify({ a: prConcA.length, b: prConcB.length }));

  check('annot: the next producer prompt contained the annotation as a hard to-do line',
    prAnnot.length === 2 && prAnnot.every((p) =>
      p.user.indexOf('【用户对改动行的批注（必须逐条处理）】') !== -1 &&
      p.user.indexOf('- blind-review.txt:1（新增/当前） —「请把版本改成 v3」') !== -1 &&
      p.user.indexOf('该行内容：v2 DONE') !== -1),
    '');
  check('annot: the earlier pending candidate text was not injected on the annotated turn',
    prAnnot.every((p) => p.user.indexOf('任务「BLIND-REVIEW') === -1), '');

  check('hardfail: the failing model was called once and returned HTTP 500',
    prHard.length === 1 && prHard[0].req.status === 500,
    prHard.length + ' requests; statuses=' + prHard.map((p) => p.req.status).join(','));
  check('slow: the cancelled task reached the model before the user stopped it',
    prSlow.length === 1 && model.meta.slowArrived === true, prSlow.length + ' requests');
  check('concurrent: the two rooms\' model requests genuinely overlapped in time',
    model.meta.overlap === true && prConcA.length === 2 && prConcB.length === 2,
    'overlap=' + model.meta.overlap);
  check('concurrent: each room\'s prompt pointed at its own isolated worktree, not the shared checkout',
    prConcA.length > 0 && prConcA.every((p) => /项目目录：[^\n]*worktrees[\\/]room_conc_a/.test(p.user) && !/worktrees[\\/]room_conc_b/.test(p.user)) &&
    prConcB.length > 0 && prConcB.every((p) => /项目目录：[^\n]*worktrees[\\/]room_conc_b/.test(p.user) && !/worktrees[\\/]room_conc_a/.test(p.user)),
    '');
  check('relay: the second leg prompt carried the handoff packet with the first leg\'s measured file',
    prRelay.length === 4 &&
    prRelay.filter((p) => /你的名字：文档/.test(p.user)).every((p) =>
      p.user.indexOf('【接力包 · 来自「制作」的上一棒】') !== -1 &&
      p.user.indexOf('宿主实测文件改动：+blind-relay-1.txt') !== -1) &&
    prRelay.filter((p) => /你的名字：制作/.test(p.user)).every((p) => p.user.indexOf('【接力包') === -1),
    'relay requests=' + prRelay.length);

  /* ---- what the mock Hindsight actually received ------------------------ */
  section('what the mock Hindsight actually received');
  const hsReqs = hindsight.requests;
  const bankOf = (r) => {
    const m = /\/banks\/([^/?]+)/.exec(r.url || '');
    return m ? decodeURIComponent(m[1]) : '';
  };
  const recalls = hsReqs.filter((r) => r.method === 'POST' && /\/memories\/recall$/.test(r.url || ''));
  const retains = hsReqs.filter((r) => r.method === 'POST' && /\/memories$/.test(r.url || ''));
  const recallFor = (bank) => recalls.filter((r) => bankOf(r) === bank);
  const retainFor = (bank) => retains.filter((r) => bankOf(r) === bank);
  const retainText = (r) => {
    try { return (r.body.items || []).map((x) => String(x.content || '')).join('\n'); } catch (_) { return ''; }
  };

  check('hindsight: every request carried the exact Bearer key from the vault',
    hsReqs.length >= 8 && hsReqs.every((r) => r.headers.authorization === 'Bearer ' + HKEY),
    hsReqs.length + ' requests');
  check('hindsight: the model key never reached the Hindsight server',
    hsReqs.every((r) => JSON.stringify(r.headers || {}).indexOf(MODEL_KEY) === -1 && String(r.raw || '').indexOf(MODEL_KEY) === -1), '');
  // Room B recalls once for BLIND-CONC-A and once for the cancelled BLIND-SLOW
  // turn (recall happens before the model call, so a cancelled turn still
  // looked up memory); room C recalls once and gets the honest 503.
  check('hindsight: each room recalled only from its own bank id',
    recallFor('biteam-room_blind').length >= 5 && recallFor('biteam-room_conc_a').length === 2 &&
    recallFor('biteam-room_conc_b').length === 1 &&
    recallFor('biteam-room_blind').every((r) => r.status === 200) &&
    recallFor('biteam-room_conc_a').every((r) => r.status === 200) &&
    recallFor('biteam-room_conc_a').some((r) => r.body && String(r.body.query || '').indexOf('BLIND-CONC-A') !== -1) &&
    recallFor('biteam-room_conc_a').some((r) => r.body && String(r.body.query || '').indexOf('BLIND-SLOW') !== -1) &&
    recallFor('biteam-room_conc_b')[0].status === 503 &&
    recallFor('biteam-room_blind').some((r) => r.body && r.body.query === '支付栏之前怎么改的'),
    'blind=' + recallFor('biteam-room_blind').length + ' a=' + recallFor('biteam-room_conc_a').length + ' b=' + recallFor('biteam-room_conc_b').length);
  check('hindsight: exactly one write-back per successful turn and none for failed or cancelled turns',
    retainFor('biteam-room_blind').length === 3 && retainFor('biteam-room_conc_a').length === 1 &&
    retainFor('biteam-room_conc_b').length === 1,
    'blind=' + retainFor('biteam-room_blind').length + ' a=' + retainFor('biteam-room_conc_a').length + ' b=' + retainFor('biteam-room_conc_b').length);
  check('hindsight: no write-back contains the hard-fail or cancelled task',
    retains.every((r) => {
      const t = retainText(r);
      return t.indexOf('BLIND-HARDFAIL') === -1 && t.indexOf('BLIND-SLOW') === -1;
    }), '');
  const blindRetains = retainFor('biteam-room_blind');
  check('hindsight: the annotated turn write-back redacted the pasted secret before sending',
    blindRetains.some((r) => retainText(r).indexOf('BLIND-ANNOT') !== -1 && retainText(r).indexOf('[已隐藏密钥]') !== -1) &&
    blindRetains.every((r) => retainText(r).indexOf(LEAK_KEY) === -1 && String(r.raw || '').indexOf(LEAK_KEY) === -1), '');
  const reviewRetain = blindRetains.find((r) => retainText(r).indexOf('BLIND-REVIEW') !== -1);
  check('hindsight: the build-review write-back records the verdict and the measured file',
    !!reviewRetain && retainText(reviewRetain).indexOf('验收通过') !== -1 &&
    retainText(reviewRetain).indexOf('blind-review.txt') !== -1 &&
    Array.isArray(reviewRetain.body.items) && reviewRetain.body.items[0] &&
    reviewRetain.body.items[0].metadata && reviewRetain.body.items[0].metadata.verdict === 'pass', '');
  check('hindsight: reflect and stats reached the right bank',
    hsReqs.some((r) => r.method === 'POST' && /\/reflect$/.test(r.url || '') && bankOf(r) === 'biteam-room_blind' && r.status === 200) &&
    hsReqs.some((r) => r.method === 'GET' && /\/stats$/.test(r.url || '') && bankOf(r) === 'biteam-room_blind' && r.status === 200), '');
  check('hindsight: no request was made to a wrong or hard-coded bank',
    hsReqs.filter((r) => /^\/v1\/default\/banks\//.test(r.url || ''))
      .every((r) => ['biteam-room_blind', 'biteam-room_conc_a', 'biteam-room_conc_b'].indexOf(bankOf(r)) !== -1),
    Array.from(new Set(hsReqs.map(bankOf).filter(Boolean))).join(','));

  /* ---- filesystem and stored state -------------------------------------- */
  section('filesystem and stored state');
  check('the original checkout was never touched by isolated turns (app.js still v1)',
    read(path.join(repo, 'app.js')) === 'const version = 1;\n', JSON.stringify(read(path.join(repo, 'app.js'))));
  check('the explicit apply copied the final reviewed file back to the user project',
    read(path.join(repo, 'blind-review.txt')) === 'v3 DONE\n', JSON.stringify(read(path.join(repo, 'blind-review.txt'))));
  check('the explicit apply copied both relay files back to the user project',
    read(path.join(repo, 'blind-relay-1.txt')) === 'relay part 1\n' &&
    read(path.join(repo, 'blind-relay-2.txt')) === 'relay part 2\n',
    JSON.stringify([read(path.join(repo, 'blind-relay-1.txt')), read(path.join(repo, 'blind-relay-2.txt'))]));

  let stateObj = null;
  const stateText = read(path.join(userData, 'biteam.json')) || '';
  try { stateObj = JSON.parse(stateText); } catch (_) { stateObj = null; }
  const bWt = stateObj && stateObj.rooms.find((x) => x.id === ROOM_B).worktree;
  const cWt = stateObj && stateObj.rooms.find((x) => x.id === ROOM_C).worktree;
  check('the two concurrent rooms really wrote different versions into their own checkouts',
    !!bWt && !!cWt &&
    read(path.join(bWt.workdir, 'app.js')) === 'const version = 2;\n' &&
    read(path.join(cWt.workdir, 'app.js')) === 'const version = 3;\n', '');
  const wtRoot = path.join(fs.realpathSync(userData), 'worktrees');
  const left = fs.existsSync(wtRoot) ? fs.readdirSync(wtRoot) : [];
  check('the removed worktree directory is gone while the two concurrent ones remain',
    !left.some((n) => n.startsWith('room_blind-')) &&
    left.some((n) => n.startsWith('room_conc_a-')) && left.some((n) => n.startsWith('room_conc_b-')),
    left.join(','));
  const branches = git(repo, ['branch', '--list', 'biteam/wt/*']);
  check('the removed worktree branch was deleted while the concurrent branches stayed',
    branches.indexOf('room_blind') === -1 && branches.indexOf('room_conc_a') !== -1 && branches.indexOf('room_conc_b') !== -1,
    branches.trim().split('\n').map((s) => s.trim()).join(' | '));
  const wtList = git(repo, ['worktree', 'list', '--porcelain']);
  check('git no longer registers room A\'s worktree',
    wtList.indexOf('room_blind-') === -1 && wtList.indexOf('room_conc_a-') !== -1 && wtList.indexOf('room_conc_b-') !== -1, '');

  check('biteam.json never contains either key or an apiKey field',
    stateText.indexOf(MODEL_KEY) === -1 && stateText.indexOf(HKEY) === -1 &&
    stateText.indexOf('apiKey') === -1 && stateText.indexOf('"key"') === -1, stateText.length + ' bytes');
  check('biteam.json persists the truthful room A record (messages, verdicts, candidates, no worktree)',
    !!stateObj && (function () {
      const r = stateObj.rooms.find((x) => x.id === ROOM_A);
      if (!r) return false;
      const asst = r.messages.filter((m) => m.role === 'assistant');
      const dlvs = r.messages.filter((m) => m.kind === 'delivery');
      const users = r.messages.filter((m) => m.role === 'user');
      const pending = (r.memory || []).filter((m) => m.status === 'pending');
      const reviewDlv = dlvs[0];
      return asst.length === 8 &&
        asst[0].status === 'ok' && asst[1].meta && asst[1].meta.verdict && asst[1].meta.verdict.verdict === 'fail' &&
        asst[2].status === 'ok' && asst[3].meta && asst[3].meta.verdict && asst[3].meta.verdict.verdict === 'pass' &&
        asst[4].status === 'ok' &&
        asst[5].status === 'error' && asst[5].meta && asst[5].meta.errorKind === 'api' &&
        asst[6].name === '制作' && asst[7].name === '文档' &&
        dlvs.length === 3 && !!reviewDlv.meta &&
        reviewDlv.meta.attempts === 2 && reviewDlv.meta.verdict && reviewDlv.meta.verdict.verdict === 'pass' &&
        dlvs[2].meta.producerName === '制作 → 文档' && dlvs[2].meta.attempts === 2 &&
        dlvs[2].meta.files && dlvs[2].meta.files.total === 2 &&
        users.length === 4 &&
        pending.length === 3 &&
        (r.annotations || []).length === 0 &&
        r.worktree === null;
    })(), '');
  check('biteam.json keeps rooms B and C isolated with their own worktrees and reply rows',
    !!stateObj && (function () {
      const b = stateObj.rooms.find((x) => x.id === ROOM_B);
      const c = stateObj.rooms.find((x) => x.id === ROOM_C);
      if (!b || !c || !b.worktree || !c.worktree) return false;
      const bAsst = b.messages.filter((m) => m.role === 'assistant');
      const cAsst = c.messages.filter((m) => m.role === 'assistant');
      return b.worktree.path !== c.worktree.path && b.worktree.workdir !== c.worktree.workdir &&
        bAsst.length === 2 && cAsst.length === 1 &&
        bAsst[0].status === 'ok' && bAsst[1].status === 'cancelled' &&
        cAsst[0].status === 'ok' &&
        (b.memory || []).filter((m) => m.status === 'pending').length === 1 &&
        (c.memory || []).filter((m) => m.status === 'pending').length === 1;
    })(), '');
  // Seven turns were sent to the model (review, annot, hard-fail, relay, two
  // concurrent rooms, cancelled slow run). Every one of them injected the
  // ranked memory block into its prompt, so the usage count is 7 — the failed
  // and cancelled turns still consumed the memory block, they just produced no
  // candidate and no Hindsight write.
  check('biteam.json keeps the structured memory usage count from the turns',
    !!stateObj && Array.isArray(stateObj.memory) && stateObj.memory.length === 2 &&
    stateObj.memory[0].useCount === 7 && stateObj.memory[1].useCount === 7,
    stateObj && (stateObj.memory || []).map((m) => m.id + ':' + m.useCount).join(','));

  const secretsPath = path.join(userData, 'secrets.json');
  const secretsText = read(secretsPath) || '';
  let secrets = null;
  try { secrets = JSON.parse(secretsText); } catch (_) { secrets = null; }
  const provEntry = secrets && secrets.providers && secrets.providers.prov_blind;
  const hsEntry = secrets && secrets.providers && secrets.providers.hindsight;
  check('secrets.json stores both the provider key and the Hindsight key', !!provEntry && !!hsEntry,
    JSON.stringify({ prov: provEntry && provEntry.enc, hs: hsEntry && hsEntry.enc }));
  check('secrets.json never contains either raw key',
    secretsText.indexOf(MODEL_KEY) === -1 && secretsText.indexOf(HKEY) === -1, '');
  check('secrets.json encryption matches the mode the UI reported for both entries',
    !!provEntry && !!hsEntry &&
    ((result && result.secureMode === 'safeStorage' && provEntry.enc === 'safeStorage' && hsEntry.enc === 'safeStorage') ||
      (result && result.secureMode === 'plaintext-fallback' && provEntry.enc === 'plain' && hsEntry.enc === 'plain')),
    'reported=' + (result && result.secureMode) + ' prov=' + (provEntry && provEntry.enc) + ' hs=' + (hsEntry && hsEntry.enc));
  if (provEntry && provEntry.enc === 'plain') {
    check('plaintext fallback still round-trips the exact provider key',
      Buffer.from(String(provEntry.v || ''), 'base64').toString('utf8') === MODEL_KEY, '');
  }
  if (hsEntry && hsEntry.enc === 'plain') {
    check('plaintext fallback still round-trips the exact Hindsight key',
      Buffer.from(String(hsEntry.v || ''), 'base64').toString('utf8') === HKEY, '');
  }
  if (process.platform !== 'win32') {
    let mode = 0;
    try { mode = fs.statSync(secretsPath).mode & 0o777; } catch (_) { mode = 0; }
    check('secrets.json is 0600', mode === 0o600, mode.toString(8));
  }

  const failed = checks.filter((c) => !c.ok);
  console.log('\n==============================================================');
  console.log(' TEAM BLIND RESULT: ' + (checks.length - failed.length) + '/' + checks.length + ' passed');
  if (failed.length) console.log(' failed: ' + failed.map((f) => f.name).join(' | '));
  console.log('==============================================================');

  try { fs.unlinkSync(scriptPath); } catch (_) {}
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}

  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
