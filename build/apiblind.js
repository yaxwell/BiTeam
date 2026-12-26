#!/usr/bin/env node
'use strict';
/**
 * End-to-end blind test for the model-API path.
 *
 * The unit suites prove the wire protocols. The UI suite proves the settings
 * dialogs. Neither proves the chain the user actually depends on:
 *
 *   renderer click -> preload IPC -> main process -> keyvault -> HTTP model
 *   -> tool execution on the real project -> persisted message/delivery
 *   -> renderer DOM
 *
 * This test launches the real Electron application, points a provider at a
 * local mock model server, saves a key through the real Settings UI, and sends
 * messages through the real composer. It then verifies what the model received,
 * what was written to disk, what the renderer shows, and what survives in
 * biteam.json — plus that the key never appears in any of those places.
 *
 * The mock server is intentionally strict: every request must carry the exact
 * Bearer key. Before the key is saved it returns 401, so the app has to show a
 * real failure instead of inventing a reply.
 *
 *   node build/apiblind.js
 *
 * Exits non-zero on any failed check or renderer console error.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PINNED = require('../package.json').electronVersion || '';
const { Store } = require('../electron/store');

const SECRET = 'sk-apiblind-' + Date.now().toString(36) + '-DO-NOT-LEAK';
const SINGLE_FILE = 'api-e2e-single.txt';
const REVIEW_FILE = 'api-e2e-review.txt';
const SINGLE_MARK = 'SINGLE-E2E-OK';
const REVIEW_MARK = 'REVIEW-E2E-OK';
const MISSING_KEY_TEXT = 'E2E missing api key';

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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-apiblind-' + tag + '-'));
}
function read(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; }
}

function electronBinary() {
  const dir = path.join(ROOT, 'vendor', `electron-${process.platform}-${process.arch}`);
  if (process.platform === 'darwin') return path.join(dir, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  if (process.platform === 'win32') return path.join(dir, 'electron.exe');
  return path.join(dir, 'electron');
}

function startServer() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
        const record = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body,
          raw,
        };
        requests.push(record);
        const send = (status, obj) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(obj));
        };

        const auth = String(req.headers.authorization || '');
        if (auth !== 'Bearer ' + SECRET) {
          send(401, { error: { message: MISSING_KEY_TEXT, type: 'invalid_request_error' } });
          return;
        }

        if (req.method === 'GET' && /\/models$/.test(req.url || '')) {
          send(200, { data: [{ id: 'mock-model' }, { id: 'mock-model-2' }] });
          return;
        }

        if (req.method !== 'POST' || !/\/chat\/completions$/.test(req.url || '')) {
          send(404, { error: { message: 'not found' } });
          return;
        }

        const messages = Array.isArray(body && body.messages) ? body.messages : [];
        const system = messages.filter((m) => m && m.role === 'system')
          .map((m) => String(m.content || '')).join('\n');
        const userText = messages.filter((m) => m && m.role === 'user')
          .map((m) => String(m.content || '')).join('\n');
        const hasToolResult = messages.some((m) => m && m.role === 'tool');

        // Provider "测试连接" sends this exact prompt with no tools.
        if (userText.indexOf('请只回复两个字符：OK') !== -1) {
          send(200, {
            id: 'chatcmpl-test', object: 'chat.completion', model: body.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 },
          });
          return;
        }

        const reviewer = /独立验收人/.test(system);
        let message;
        if (reviewer) {
          if (!hasToolResult) {
            message = {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'call_review_read',
                type: 'function',
                function: { name: 'read_file', arguments: JSON.stringify({ path: REVIEW_FILE }) },
              }],
            };
          } else {
            message = { role: 'assistant', content: '已读取项目文件并核对内容。\nVERDICT: PASS' };
          }
        } else {
          const isReviewRun = userText.indexOf('BUILD-REVIEW') !== -1;
          const file = isReviewRun ? REVIEW_FILE : SINGLE_FILE;
          const mark = isReviewRun ? REVIEW_MARK : SINGLE_MARK;
          if (!hasToolResult) {
            message = {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'call_write_' + (isReviewRun ? 'review' : 'single'),
                type: 'function',
                function: {
                  name: 'write_file',
                  arguments: JSON.stringify({ path: file, content: mark + '\n' }),
                },
              }],
            };
          } else {
            message = {
              role: 'assistant',
              content: (isReviewRun ? '验收文件已写入。' : '单助手文件已写入。') + mark,
            };
          }
        }

        const finish = () => send(200, {
          id: 'chatcmpl-mock', object: 'chat.completion', model: body.model,
          choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 8, total_tokens: 38 },
        });
        // A deliberately slow turn used by the run-guard checks below.
        if (userText.indexOf('E2E-SLOW') !== -1) {
          const t = setTimeout(finish, 5000);
          t.unref();
        } else {
          finish();
        }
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

function seed(dir, base) {
  const project = path.join(dir, 'project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# apiblind project\n', 'utf8');

  const store = new Store(dir);
  const state = store.get();
  const now = Date.now();
  state.providers = [{
    id: 'prov_e2e', name: 'E2E 本地模型', preset: 'custom', dialect: 'openai',
    baseUrl: base + '/v1', models: ['mock-model'], defaultModel: 'mock-model',
    createdAt: now, updatedAt: now,
  }];
  state.assistants = [{
    id: 'a_e2e_prod', name: 'E2E 制作', agentId: 'api', providerId: 'prov_e2e',
    model: 'mock-model', instructions: '完成用户要求并写文件。', color: '#FF6A00',
    role: 'lead', sessions: {},
  }, {
    id: 'a_e2e_rev', name: 'E2E 验收', agentId: 'api', providerId: 'prov_e2e',
    model: 'mock-model', instructions: '只读检查，给出明确结论。', color: '#3C8CE7',
    role: 'reviewer', sessions: {},
  }];
  const room = {
    id: 'room_e2e', name: 'API 端到端测试', projectDir: project,
    createdAt: now, memory: [], permissions: [], context: [], messages: [],
  };
  state.rooms = [room];
  state.activeRoomId = room.id;
  state.tasks = [];
  state.memory = [];
  state.settings.autoApprove = true;
  state.settings.timeoutSec = 60;
  store.save();
  return project;
}

function rendererScript(base) {
  return `
(async () => {
  const out = [];
  const check = (name, ok, detail) => out.push({
    name, ok: !!ok,
    detail: detail == null ? '' : String(detail).slice(0, 180),
  });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, timeout) => {
    const end = Date.now() + (timeout || 30000);
    while (Date.now() < end) {
      try { if (fn()) return true; } catch (_) {}
      await wait(120);
    }
    return false;
  };
  const room = () => S.state.rooms.find((r) => r.id === S.state.activeRoomId);
  const messages = () => room().messages || [];
  const assistants = () => messages().filter((m) => m.role === 'assistant');
  const setInput = (text) => {
    const el = document.getElementById('input');
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const sendAndWait = async (text) => {
    const before = assistants().length;
    setInput(text);
    document.getElementById('sendBtn').click();
    // S.busy no longer exists: 2.9.0 tracks runs per room so several rooms
    // can run at once. Waiting on the removed flag returned as soon as the
    // producer's placeholder appeared, before the reviewer had run.
    const finished = await waitFor(
      () => !S.runningRooms.has(room().id) && assistants().length > before, 45000);
    if (!finished) throw new Error('send timeout: ' + text);
    await wait(350);
    return assistants().slice(-1)[0];
  };

  // ---- boot ------------------------------------------------------------
  // The app's boot() is async (agent detection scans PATH, context readers
  // touch disk). Wait for the real state instead of racing it.
  const booted = await waitFor(() => S.state && Array.isArray(S.state.rooms), 60000);
  check('boot: renderer state loaded', booted,
    booted ? '' : 'S.state still empty 60s after load');
  if (!booted) {
    return { ok: false, total: out.length, failed: out.filter((o) => !o.ok).map((o) => o.name),
      steps: out, error: 'renderer state never loaded' };
  }
  check('boot: one room is active', !!room(), room() && room().name);
  check('boot: API producer is the lead',
    S.state.assistants.some((a) => a.id === 'a_e2e_prod' && a.role === 'lead'), '');
  check('boot: reviewer is independent',
    S.state.assistants.some((a) => a.id === 'a_e2e_rev' && a.role === 'reviewer'), '');
  check('boot: provider starts with no key',
    S.state.providers[0] && S.state.providers[0].hasKey === false,
    S.state.providers[0] && JSON.stringify(S.state.providers[0]));

  // ---- missing key must fail honestly ---------------------------------
  const failed = await sendAndWait('E2E 未填 Key 请求');
  check('missing key: turn is marked error, not a fake reply',
    failed && failed.status === 'error', failed && failed.status);
  check('missing key: classified as auth',
    failed && failed.meta && failed.meta.errorKind === 'auth',
    failed && failed.meta && failed.meta.errorKind);
  check('missing key: server refusal reaches the DOM exactly once',
    (function () {
      const card = document.querySelector('.msg[data-id="' + failed.id + '"]');
      if (!card) return false;
      const err = card.querySelector('.msg-error');
      const foot = card.querySelector('.fail');
      return !!err && err.textContent.indexOf('${MISSING_KEY_TEXT}') !== -1 &&
        !!foot && foot.textContent.trim() === '未完成' &&
        card.querySelectorAll('.msg-error').length === 1;
    })(),
    (function () {
      const card = document.querySelector('.msg[data-id="' + failed.id + '"]');
      const err = card && card.querySelector('.msg-error');
      const foot = card && card.querySelector('.fail');
      if (err || foot) {
        return JSON.stringify({
          error: err && err.textContent.slice(0, 120),
          foot: foot && foot.textContent.trim(),
          blocks: card.querySelectorAll('.msg-error').length,
        });
      }
      return 'missing .msg-error/.fail; ids=' +
        Array.from(document.querySelectorAll('.msg[data-id]')).map((e) => e.dataset.id).join(',') +
        '; err=' + (failed.meta && failed.meta.error);
    })());
  check('missing key: no fabricated assistant text',
    !failed.text, JSON.stringify(failed.text));

  // ---- save the key through the real settings UI ----------------------
  await openSettings();
  await wait(500);
  const row = document.querySelector('#providerList .provider-row');
  check('settings: provider row starts as 未填 Key',
    !!row && /未填 Key/.test(row.textContent), row && row.textContent);
  if (!row) return { ok: false, total: out.length, steps: out, error: 'no provider row' };
  row.click();
  await wait(350);
  check('provider dialog: key input is write-only and empty',
    document.getElementById('pKey').type === 'password' &&
      document.getElementById('pKey').value === '',
    document.getElementById('pKey').type + '/' + document.getElementById('pKey').value.length);

  document.getElementById('pKey').value = ${JSON.stringify(SECRET)};
  document.getElementById('pTest').click();
  const tested = await waitFor(() => /连接成功/.test(document.getElementById('pResult').textContent), 25000);
  check('provider test: live request succeeds with the fresh key',
    tested, document.getElementById('pResult').textContent);
  check('provider test: reports the model and the reply',
    /mock-model/.test(document.getElementById('pResult').textContent) &&
      /OK/.test(document.getElementById('pResult').textContent),
    document.getElementById('pResult').textContent);

  document.getElementById('pSave').click();
  const saved = await waitFor(() => document.getElementById('providerModal').hidden, 15000);
  check('provider save: dialog closes after a successful save', saved, '');
  check('provider save: UI reflects a stored key',
    !!(S.state.providers[0] && S.state.providers[0].hasKey),
    JSON.stringify(S.state.providers[0]));
  check('provider save: key never appears in renderer state',
    JSON.stringify(S.state).indexOf(${JSON.stringify(SECRET)}) === -1, '');
  check('provider save: key never appears in the DOM',
    document.body.textContent.indexOf(${JSON.stringify(SECRET)}) === -1, '');
  const mode = (S.secureStorage && S.secureStorage.mode) || 'unknown';
  const storedRow = document.querySelector('#providerList .provider-row');
  const rowText = storedRow ? storedRow.textContent : '';
  check('provider save: UI encryption label matches the real vault mode',
    mode === 'safeStorage' ? /Key 已加密/.test(rowText) : /Key 明文/.test(rowText),
    'mode=' + mode + ' row=' + rowText.replace(/\\s+/g, ' ').trim());

  // ---- fetch models using the key from the vault ----------------------
  storedRow.click();
  await wait(350);
  check('reopen: key input is empty again',
    document.getElementById('pKey').value === '', document.getElementById('pKey').value.length);
  check('reopen: dialog says the key is saved',
    /已保存/.test(document.getElementById('pKeyOpt').textContent),
    document.getElementById('pKeyOpt').textContent);
  document.getElementById('pFetchModels').click();
  const fetched = await waitFor(
    () => /已从服务端拉到 2 个模型/.test(document.getElementById('pResult').textContent), 25000);
  check('model discovery: saved key is used to fetch the real list', fetched,
    document.getElementById('pResult').textContent);
  const discovered = Array.from(document.querySelectorAll('#pModelList option')).map((o) => o.value);
  check('model discovery: returned models populate the picker',
    discovered.indexOf('mock-model') !== -1 && discovered.indexOf('mock-model-2') !== -1,
    discovered.join(','));
  // Editing the endpoint without re-entering the key must not send the saved
  // key to the new address. This is the UI path for that rule.
  const savedBase = document.getElementById('pBase').value;
  document.getElementById('pBase').value = savedBase.replace('v1', 'v2');
  document.getElementById('pTest').click();
  const refused = await waitFor(
    () => /接口地址或协议已改动/.test(document.getElementById('pResult').textContent), 6000);
  check('changed endpoint: the saved key is not silently sent to it',
    refused, document.getElementById('pResult').textContent.slice(0, 180));
  document.getElementById('pBase').value = savedBase;
  closeModal('providerModal');
  closeModal('settingsModal');

  // ---- single-assistant run: tools + delivery + persistence -----------
  const ok = await sendAndWait('E2E 单助手请求');
  check('single: turn succeeds', ok && ok.status === 'ok', ok && ok.status);
  check('single: final model text is shown',
    ok && String(ok.text).indexOf('${SINGLE_MARK}') !== -1, ok && ok.text);
  check('single: message records the real provider and model',
    ok && ok.meta && ok.meta.provider && ok.meta.provider.id === 'prov_e2e' &&
      ok.meta.model === 'mock-model',
    ok && JSON.stringify(ok.meta && { provider: ok.meta.provider, model: ok.meta.model }));
  check('single: usage came from the model response',
    ok && ok.meta && ok.meta.usage && ok.meta.usage.output > 0,
    ok && JSON.stringify(ok.meta && ok.meta.usage));
  check('single: host-measured file change is attached',
    ok && ok.meta && ok.meta.files && ok.meta.files.total === 1 &&
      ok.meta.files.added.some((f) => f.path === '${SINGLE_FILE}'),
    ok && JSON.stringify(ok.meta && ok.meta.files));
  check('single: success bubble is rendered without a failure marker',
    (function () {
      const el = document.querySelector('.msg[data-id="' + ok.id + '"]');
      return !!el && /${SINGLE_MARK}/.test(el.textContent) && !el.querySelector('.fail');
    })(),
    (function () {
      const el = document.querySelector('.msg[data-id="' + ok.id + '"]');
      return el ? 'text=' + el.textContent.slice(0, 140) + '; fail=' + !!el.querySelector('.fail')
        : 'missing; ids=' + Array.from(document.querySelectorAll('.msg[data-id]')).map((x) => x.dataset.id).join(',');
    })());
  const dlv1 = messages().filter((m) => m.kind === 'delivery').slice(-1)[0];
  check('single: a pending delivery card is recorded',
    !!dlv1 && dlv1.meta.status === 'pending' &&
      dlv1.meta.files.added.some((f) => f.path === '${SINGLE_FILE}'),
    dlv1 && JSON.stringify(dlv1.meta.files));
  check('single: delivery card is visible with 待核对',
    (function () {
      const cards = document.querySelectorAll('.msg[data-delivery]');
      const card = cards[cards.length - 1];
      return !!card && /待核对/.test(card.textContent) && /1 个文件/.test(card.textContent);
    })(), '');

  const reload1 = await window.api.loadState();
  const room1 = reload1.rooms.find((r) => r.id === room().id);
  const persisted1 = room1.messages.find((m) => m.id === ok.id);
  check('single: assistant reply survives a state reload',
    !!persisted1 && persisted1.status === 'ok' && persisted1.text.indexOf('${SINGLE_MARK}') !== -1,
    persisted1 && persisted1.status);
  check('single: persisted state still carries no key',
    JSON.stringify(reload1).indexOf(${JSON.stringify(SECRET)}) === -1, '');

  // ---- build-review through the real renderer -------------------------
  const modeBtn = document.querySelector('.mode[data-mode=build-review]');
  check('review: build-review mode is available in the composer', !!modeBtn, '');
  if (modeBtn) modeBtn.click();
  const beforeReview = assistants().length;
  const reviewLast = await sendAndWait('BUILD-REVIEW E2E 请制作并验收');
  const reviewMessages = assistants().slice(beforeReview);
  await wait(300);
  check('review: producer and reviewer each produced one message',
    reviewMessages.length === 2, reviewMessages.length);
  check('review: producer ran first',
    reviewMessages[0] && reviewMessages[0].name === 'E2E 制作', reviewMessages[0] && reviewMessages[0].name);
  check('review: independent reviewer ran second',
    reviewMessages[1] && reviewMessages[1].name === 'E2E 验收', reviewMessages[1] && reviewMessages[1].name);
  check('review: reviewer returned an explicit PASS',
    reviewLast && /VERDICT: PASS/.test(reviewLast.text) &&
      reviewLast.meta && reviewLast.meta.verdict && reviewLast.meta.verdict.verdict === 'pass',
    reviewLast && 'text=' + JSON.stringify(String(reviewLast.text).slice(0, 160)) +
      ' verdict=' + JSON.stringify(reviewLast.meta && reviewLast.meta.verdict));
  check('review: reviewer message carries the same real provider',
    reviewLast && reviewLast.meta && reviewLast.meta.provider &&
      reviewLast.meta.provider.id === 'prov_e2e',
    reviewLast && JSON.stringify(reviewLast.meta && reviewLast.meta.provider));
  const dlv2 = messages().filter((m) => m.kind === 'delivery').slice(-1)[0];
  check('review: delivery records the verdict and both roles',
    !!dlv2 && dlv2.meta.verdict && dlv2.meta.verdict.verdict === 'pass' &&
      dlv2.meta.reviewerName === 'E2E 验收' &&
      dlv2.meta.producerName === 'E2E 制作' && dlv2.meta.attempts === 1,
    dlv2 && JSON.stringify({ verdict: dlv2.meta.verdict, attempts: dlv2.meta.attempts }));
  check('review: delivery lists only the review-run file change',
    !!dlv2 && dlv2.meta.files.total === 1 &&
      dlv2.meta.files.added.some((f) => f.path === '${REVIEW_FILE}'),
    dlv2 && JSON.stringify(dlv2.meta.files));
  check('review: delivery card shows 验收通过 and 待核对',
    (function () {
      const cards = document.querySelectorAll('.msg[data-delivery]');
      const card = cards[cards.length - 1];
      return !!card && /验收通过/.test(card.textContent) && /待核对/.test(card.textContent) &&
        /制作 · E2E 制作/.test(card.textContent) && /验收 · E2E 验收/.test(card.textContent);
    })(), '');

  const reload2 = await window.api.loadState();
  const room2 = reload2.rooms.find((r) => r.id === room().id);
  const persisted2 = room2.messages.find((m) => m.id === reviewLast.id);
  const persistedDlv = room2.messages.filter((m) => m.kind === 'delivery').slice(-1)[0];
  check('review: verdict survives a state reload',
    !!persisted2 && persisted2.meta.verdict && persisted2.meta.verdict.verdict === 'pass' &&
      persistedDlv.meta.verdict.verdict === 'pass',
    persisted2 && JSON.stringify(persisted2.meta.verdict));

  // ---- a live run pins its room: no delete / clear underneath it ------
  const guard = await window.api.createRoom({ name: 'E2E 运行保护', projectDir: room().projectDir });
  const guardId = guard.room.id;
  const slowRun = window.api.send({ roomId: guardId, text: 'E2E-SLOW 请稍后', mode: 'single' });
  await wait(400);
  const delBusy = await window.api.deleteRoom(guardId);
  check('running room cannot be deleted',
    !!delBusy && delBusy.ok === false && /正在运行/.test(delBusy.error || ''),
    JSON.stringify(delBusy));
  const clearBusy = await window.api.clearRoom({ id: guardId, what: 'messages' });
  check('running room cannot be cleared',
    !!clearBusy && clearBusy.ok === false && /正在运行/.test(clearBusy.error || ''),
    JSON.stringify(clearBusy));
  const during = await window.api.loadState();
  const duringRoom = during.rooms.find((r) => r.id === guardId);
  check('the running room keeps its input while the guard refuses',
    !!duringRoom && duringRoom.messages.some((m) => m.role === 'user' && /E2E-SLOW/.test(m.text)),
    duringRoom && duringRoom.messages.length);
  await window.api.cancel();
  await slowRun;
  await wait(500);
  const afterStop = await window.api.loadState();
  const stoppedRoom = afterStop.rooms.find((r) => r.id === guardId);
  const stoppedMsg = stoppedRoom && stoppedRoom.messages.filter((m) => m.role === 'assistant').slice(-1)[0];
  check('stop ends the slow run as cancelled, not a fake success',
    !!stoppedMsg && stoppedMsg.status === 'cancelled',
    stoppedMsg && stoppedMsg.status + '/' + (stoppedMsg.meta && stoppedMsg.meta.error));
  const delStopped = await window.api.deleteRoom(guardId);
  check('the room can be deleted once the run has stopped',
    !!delStopped && delStopped.ok !== false, JSON.stringify(delStopped && delStopped.ok));

  return {
    ok: out.every((o) => o.ok),
    total: out.length,
    failed: out.filter((o) => !o.ok).map((o) => o.name),
    steps: out,
    secureMode: mode,
  };
})()
`;
}

async function main() {
  console.log('==============================================================');
  console.log(' BiTeam model-API end-to-end blind test');
  console.log('==============================================================\n');

  const userData = tmpdir('data');
  const server = await startServer();
  const project = seed(userData, server.base);
  const scriptPath = path.join(os.tmpdir(), 'biteam-apiblind-' + Date.now() + '.js');
  fs.writeFileSync(scriptPath, rendererScript(server.base), 'utf8');

  const bin = electronBinary();
  if (!fs.existsSync(bin)) {
    console.error('Electron runtime missing: ' + bin + ' (pin ' + PINNED + ')');
    await server.close();
    process.exit(1);
  }

  console.log('runtime : ' + bin);
  console.log('userData: ' + userData);
  console.log('project : ' + project);
  console.log('mock    : ' + server.base + '\n');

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
  }, 180000);
  const code = await new Promise((resolve) => {
    child.on('exit', (c) => resolve(c == null ? -1 : c));
  });
  clearTimeout(timer);
  await server.close();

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
    check('renderer test produced a result', false,
      (result && result.error) || combined.slice(-1600));
  }
  if (consoleErrors.length) {
    section('renderer console errors');
    for (const e of consoleErrors) console.log('  ' + e);
  }

  section('process outcome');
  check('Electron exited cleanly', !timedOut && code === 0, 'code=' + code + (timedOut ? ' (timeout)' : ''));
  check('renderer reported no script error', !(result && result.error), result && result.error);
  check('renderer emitted no console errors', consoleErrors.length === 0,
    consoleErrors.length + ' errors');

  section('what the mock model actually received');
  const posts = server.requests.filter((r) => r.method === 'POST' && /\/chat\/completions$/.test(r.url || ''));
  const gets = server.requests.filter((r) => r.method === 'GET' && /\/models$/.test(r.url || ''));
  const unauth = server.requests.filter((r) => String(r.headers.authorization || '') !== 'Bearer ' + SECRET);
  const missingKeyPosts = unauth.filter((r) => r.method === 'POST');
  check('missing-key run reached the model without an Authorization header',
    missingKeyPosts.length === 1, missingKeyPosts.length + ' unauthorised POST(s)');
  check('every request after the key was saved carried the exact Bearer key',
    server.requests.filter((r) => r.headers.authorization === 'Bearer ' + SECRET).length >= 5,
    server.requests.length - unauth.length + ' authorised requests');
  check('the key was never sent as anything else',
    server.requests.every((r) => {
      const h = JSON.stringify(r.headers);
      return h.indexOf(SECRET) === -1 || h.indexOf('Bearer ' + SECRET) !== -1;
    }), '');
  check('provider test request used the configured model',
    posts.some((r) => /请只回复两个字符：OK/.test(JSON.stringify(r.body)) && r.body.model === 'mock-model'), '');
  check('model discovery used the vault key',
    gets.length === 1 && gets[0].headers.authorization === 'Bearer ' + SECRET,
    gets.length + ' GET /models');
  check('the changed endpoint never received a request',
    server.requests.every((r) => String(r.url).indexOf('/v2') === -1),
    server.requests.length + ' requests');

  const producerReqs = posts.filter((r) => {
    const body = r.body || {};
    const sys = (body.messages || []).filter((m) => m.role === 'system')
      .map((m) => String(m.content || '')).join('\n');
    return !/独立验收人/.test(sys) && /负责实际动手/.test(sys);
  });
  check('producer requests offered write_file and run_command',
    producerReqs.length >= 2 && producerReqs.every((r) => {
      const names = ((r.body && r.body.tools) || []).map((t) => t.function && t.function.name);
      return names.indexOf('write_file') !== -1 && names.indexOf('run_command') !== -1;
    }), producerReqs.length + ' producer requests');
  check('producer was asked to write the single-run file',
    producerReqs.some((r) => JSON.stringify(r.body).indexOf(SINGLE_FILE) !== -1), '');
  check('producer tool result was sent back before the final answer',
    producerReqs.some((r) => (r.body.messages || []).some((m) => m.role === 'tool' &&
      String(m.content || '').indexOf(SINGLE_FILE) !== -1)), '');

  const reviewerReqs = posts.filter((r) => {
    const body = r.body || {};
    const sys = (body.messages || []).filter((m) => m.role === 'system')
      .map((m) => String(m.content || '')).join('\n');
    return /独立验收人/.test(sys) && !/请只回复两个字符：OK/.test(JSON.stringify(body));
  });
  check('reviewer ran independently against the model', reviewerReqs.length >= 2,
    reviewerReqs.length + ' reviewer requests');
  check('reviewer was offered only read-only tools',
    reviewerReqs.length > 0 && reviewerReqs.every((r) => {
      const names = ((r.body && r.body.tools) || []).map((t) => t.function && t.function.name);
      return names.indexOf('read_file') !== -1 &&
        names.indexOf('list_dir') !== -1 &&
        names.indexOf('write_file') === -1 &&
        names.indexOf('run_command') === -1;
    }), '');
  check('reviewer read the producer file before passing',
    reviewerReqs.some((r) => (r.body.messages || []).some((m) => m.role === 'tool' &&
      String(m.content || '').indexOf(REVIEW_MARK) !== -1)), '');

  section('filesystem and stored state');
  const single = read(path.join(project, SINGLE_FILE));
  const review = read(path.join(project, REVIEW_FILE));
  check('producer really created the single-run file on disk',
    single === SINGLE_MARK + '\n', JSON.stringify(single));
  check('producer really created the review-run file on disk',
    review === REVIEW_MARK + '\n', JSON.stringify(review));

  const stateText = read(path.join(userData, 'biteam.json')) || '';
  const stateObj = (function () { try { return JSON.parse(stateText); } catch (_) { return null; } })();
  check('biteam.json contains the provider and both assistants',
    !!stateObj && stateObj.providers.some((p) => p.id === 'prov_e2e') &&
      stateObj.assistants.some((a) => a.id === 'a_e2e_prod') &&
      stateObj.assistants.some((a) => a.id === 'a_e2e_rev'), '');
  check('biteam.json never contains the API key',
    stateText.indexOf(SECRET) === -1 &&
      stateText.indexOf('apiKey') === -1 &&
      stateText.indexOf('"key"') === -1, stateText.length + ' bytes');
  check('persisted message and delivery are truthful',
    !!stateObj && (function () {
      const room = stateObj.rooms.find((r) => r.id === 'room_e2e');
      if (!room) return false;
      const assistantRows = room.messages.filter((m) => m.role === 'assistant');
      const dlv = room.messages.filter((m) => m.kind === 'delivery').slice(-1)[0];
      return assistantRows.length === 4 &&
        assistantRows[0].status === 'error' && assistantRows[0].meta.errorKind === 'auth' &&
        assistantRows[1].status === 'ok' && assistantRows[1].meta.files.total === 1 &&
        assistantRows[2].status === 'ok' &&
        assistantRows[3].status === 'ok' && assistantRows[3].meta.verdict.verdict === 'pass' &&
        dlv && dlv.meta.verdict.verdict === 'pass' && dlv.meta.attempts === 1;
    })(), '');

  const secretsPath = path.join(userData, 'secrets.json');
  const secretsText = read(secretsPath) || '';
  let secrets = null;
  try { secrets = JSON.parse(secretsText); } catch (_) { secrets = null; }
  const entry = secrets && secrets.providers && secrets.providers.prov_e2e;
  check('secrets.json stores an entry for the provider', !!entry, entry && entry.enc);
  check('secrets.json never contains the raw key', secretsText.indexOf(SECRET) === -1, '');
  check('secrets.json mode matches the mode the UI reported',
    !!entry && ((result && result.secureMode === 'safeStorage' && entry.enc === 'safeStorage') ||
      (result && result.secureMode === 'plaintext-fallback' && entry.enc === 'plain')),
    'reported=' + (result && result.secureMode) + ' stored=' + (entry && entry.enc));
  if (entry && entry.enc === 'plain') {
    check('plaintext fallback still round-trips the exact key',
      Buffer.from(String(entry.v || ''), 'base64').toString('utf8') === SECRET, '');
  }
  if (process.platform !== 'win32') {
    let mode = 0;
    try { mode = fs.statSync(secretsPath).mode & 0o777; } catch (_) { mode = 0; }
    check('secrets.json is 0600', mode === 0o600, mode.toString(8));
  }

  const failed = checks.filter((c) => !c.ok);
  console.log('\n==============================================================');
  console.log(' API BLIND RESULT: ' + (checks.length - failed.length) + '/' + checks.length + ' passed');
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
