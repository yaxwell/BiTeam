#!/usr/bin/env node
'use strict';
/**
 * Live end-to-end test: a real model endpoint, real network, no mock.
 *
 * build/apiblind.js proves the whole chain against a local scripted model
 * server. That is deterministic and keeps CI honest, but a mock can only prove
 * the app talks to something that behaves like a model — it cannot prove the
 * app works against a real provider.
 *
 * This test removes the mock. It takes a real OpenAI-compatible endpoint from
 * the environment, then:
 *
 *   [protocol]  calls the endpoint through the real provider layer:
 *               model discovery, provider test, a real tool call writing a
 *               file on disk, and a read-back whose answer can only come from
 *               the real file (the token is never sent to the model).
 *
 *   [app]       launches the real Electron app and drives the real UI:
 *               settings dialog -> key typed in -> save -> keyvault ->
 *               "测试连接" -> real HTTPS with the real key -> real model
 *               -> real tool_calls executed on a real project directory
 *               -> independent reviewer with read-only tools -> verdict
 *               -> delivery card -> persisted biteam.json (never the key)
 *
 * Usage (keys stay in the process environment; nothing is written to the repo):
 *
 *   BITEAM_LIVE_BASE_URL=https://example.com/v1 \
 *   BITEAM_LIVE_API_KEY=sk-... \
 *   BITEAM_LIVE_MODEL=some-model \
 *   node build/realtest.js
 *
 * Optional:
 *   BITEAM_LIVE_DIALECT=openai|anthropic|gemini   (default openai)
 *   BITEAM_LIVE_TIMEOUT_SEC=240                   (per-turn timeout in the app)
 *   BITEAM_LIVE_EXTRA_ENDPOINTS='[{"label":"...","baseUrl":"...","apiKey":"...","model":"..."}]'
 *       Additional real endpoints, probed and reported informationally.
 *       Third-party availability is not a product defect, so extras never
 *       fail the run.
 *
 * Without BITEAM_LIVE_BASE_URL/API_KEY/MODEL it prints SKIP and exits 0 —
 * the deterministic mock suite (build/apiblind.js) stays the default gate.
 *
 * Exits non-zero on any failed check or renderer console error.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PINNED = require('../package.json').electronVersion || '';
const { Store } = require('../electron/store');
const providers = require('../electron/providers');

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 220) : ''));
}
function info(line) {
  console.log('  [info] ' + line);
}
function section(title) {
  console.log('\n[' + title + ']');
}
function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-realtest-' + tag + '-'));
}
function read(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; }
}
function rand(n) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < n; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
}

function electronBinary() {
  const dir = path.join(ROOT, 'vendor', `electron-${process.platform}-${process.arch}`);
  if (process.platform === 'darwin') return path.join(dir, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  if (process.platform === 'win32') return path.join(dir, 'electron.exe');
  return path.join(dir, 'electron');
}

function liveConfig() {
  const baseUrl = String(process.env.BITEAM_LIVE_BASE_URL || '').trim();
  const apiKey = String(process.env.BITEAM_LIVE_API_KEY || '').trim();
  const model = String(process.env.BITEAM_LIVE_MODEL || '').trim();
  if (!baseUrl || !apiKey || !model) return null;
  return {
    baseUrl,
    apiKey,
    model,
    dialect: String(process.env.BITEAM_LIVE_DIALECT || 'openai').trim() || 'openai',
  };
}

function extraConfigs() {
  const raw = String(process.env.BITEAM_LIVE_EXTRA_ENDPOINTS || '').trim();
  if (!raw) return [];
  let list = null;
  try { list = JSON.parse(raw); } catch (err) {
    console.log('  [warn] BITEAM_LIVE_EXTRA_ENDPOINTS is not valid JSON: ' + err.message);
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((e) => e && e.baseUrl && e.apiKey && e.model)
    .map((e) => ({
      label: String(e.label || e.baseUrl),
      baseUrl: String(e.baseUrl),
      apiKey: String(e.apiKey),
      model: String(e.model),
      dialect: String(e.dialect || 'openai'),
    }));
}

function toProvider(cfg) {
  return {
    id: 'prov_live', name: 'Live endpoint', preset: 'custom', dialect: cfg.dialect,
    baseUrl: cfg.baseUrl, models: [cfg.model], defaultModel: cfg.model,
  };
}

// ---------------------------------------------------------------------------
// Phase 1: the real endpoint through the real provider layer.
// ---------------------------------------------------------------------------
async function protocolChecks(cfg, project, timeoutSec) {
  const provider = toProvider(cfg);
  const token = 'LIVE-TOOL-' + rand(8);
  const system = [
    '你是「Live 探针」，在 BiTeam 的多智能体项目群聊中工作。',
    '你负责实际动手完成用户的要求。',
    '项目目录里的文件必须用工具读写：read_file 看文件，list_dir 看目录，write_file 写文件。',
    '不要编造工具结果，也不要声称完成了没有实际执行的操作。',
  ].join('\n');

  // -- model discovery -----------------------------------------------------
  const lm = await providers.listModels(provider, cfg.apiKey, { timeoutSec: 30 });
  if (lm.ok) {
    check('live: model discovery returned a real remote list',
      lm.remote === true && Array.isArray(lm.models) && lm.models.length > 0,
      lm.models.length + ' models; e.g. ' + lm.models.slice(0, 4).join(', '));
  } else {
    // A provider without /models is fine; inventing entries would not be.
    check('live: model discovery failed honestly, fallback is the configured list only',
      !!lm.error && lm.remote === false &&
        JSON.stringify(lm.models) === JSON.stringify(provider.models),
      'errorKind=' + lm.errorKind + ' error=' + lm.error);
  }

  // -- provider test -------------------------------------------------------
  // A real model answers in its own words ("OK", "好的", …). The proof is a
  // real round trip with a real reply, not the literal string a mock echoes.
  const t = await providers.testProvider(provider, cfg.apiKey, { model: cfg.model, timeoutSec: 60 });
  check('live: "测试连接" gets a real reply from the real model',
    t.ok && String(t.reply || '').trim().length > 0 && t.ms > 0,
    'ms=' + t.ms + ' reply=' + JSON.stringify(String(t.reply || '').slice(0, 60)) +
      (t.ok ? '' : ' errorKind=' + t.errorKind + ' ' + t.error));

  // -- real tool call: the model must create the file itself ---------------
  const w = await providers.runTurn({
    provider, apiKey: cfg.apiKey, model: cfg.model,
    prompt: '请用 write_file 工具创建文件 live-tool.txt，内容为一行：' + token + '。直接调用工具，不要问确认。',
    system, cwd: project, readOnly: false, autoApprove: true,
    timeoutSec,
  });
  const wDisk = read(path.join(project, 'live-tool.txt'));
  check('live: real tool_call executed and the file is on disk',
    w.ok && wDisk !== null && wDisk.trim() === token,
    (w.ok ? '' : 'err=' + w.error + ' ') + 'disk=' + JSON.stringify(wDisk));

  // -- read-back: the token is not in this prompt, only in the file --------
  const r = await providers.runTurn({
    provider, apiKey: cfg.apiKey, model: cfg.model,
    prompt: '请用 read_file 读取项目目录里的 live-tool.txt，然后只回复这个文件的完整内容。',
    system, cwd: project, readOnly: true, autoApprove: false,
    timeoutSec,
  });
  check('live: read-back returns the token the model could only get from disk',
    r.ok && String(r.text || '').indexOf(token) !== -1,
    r.ok ? 'reply=' + JSON.stringify(String(r.text).slice(0, 90)) : 'err=' + r.error);

  return {
    reachable: t.ok && String(t.reply || '').trim().length > 0,
    modelsRemote: lm.ok === true && lm.remote === true,
    modelCount: lm.ok ? lm.models.length : 0,
  };
}

// ---------------------------------------------------------------------------
// Phase 1b: extra endpoints, informational only.
// ---------------------------------------------------------------------------
async function extraChecks(list) {
  if (!list.length) {
    info('no BITEAM_LIVE_EXTRA_ENDPOINTS set; skipping extra endpoint sweep');
    return;
  }
  section('extra real endpoints (informational)');
  let ok = 0;
  for (const e of list) {
    const t = await providers.testProvider(toProvider(e), e.apiKey, { model: e.model, timeoutSec: 40 });
    const good = t.ok && String(t.reply || '').trim().length > 0;
    if (good) ok++;
    info((good ? 'reachable    ' : 'UNREACHABLE  ') + e.label + '  [' + e.model + ']  ' +
      (good ? t.ms + 'ms reply=' + JSON.stringify(String(t.reply).slice(0, 24))
        : 'errorKind=' + t.errorKind + ' ' + String(t.error || '').slice(0, 140)));
  }
  info('extra endpoints reachable: ' + ok + '/' + list.length +
    ' (third-party availability is not a product defect; not part of the exit code)');
}

// ---------------------------------------------------------------------------
// Phase 2: the real Electron application, end to end.
// ---------------------------------------------------------------------------
function seed(userData, cfg, marks) {
  const project = path.join(userData, 'project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# live test project\n', 'utf8');

  const store = new Store(userData);
  const state = store.get();
  const now = Date.now();
  state.providers = [{
    id: 'prov_live', name: 'Live 真实端点', preset: 'custom', dialect: cfg.dialect,
    baseUrl: cfg.baseUrl, models: [cfg.model], defaultModel: cfg.model,
    createdAt: now, updatedAt: now,
  }];
  state.assistants = [{
    id: 'a_live_prod', name: 'LIVE 制作', agentId: 'api', providerId: 'prov_live',
    model: cfg.model,
    instructions: '你必须用工具真实修改项目文件：写文件用 write_file，读文件用 read_file。不要只描述计划或声称完成。',
    color: '#FF6A00', role: 'lead', sessions: {},
  }, {
    id: 'a_live_rev', name: 'LIVE 验收', agentId: 'api', providerId: 'prov_live',
    model: cfg.model,
    instructions: '验收标准：项目目录里必须存在文件 live-e2e-review.txt，且内容恰为一行「' + marks.review +
      '」。必须先用 read_file 读取这个真实文件再下结论，不要相信制作方的自述。' +
      '最后单独一行输出 VERDICT: PASS 或 VERDICT: FAIL: <原因>。',
    color: '#3C8CE7', role: 'reviewer', sessions: {},
  }];
  const room = {
    id: 'room_live', name: '真实端点端到端', projectDir: project,
    createdAt: now, memory: [], permissions: [], context: [], messages: [],
  };
  state.rooms = [room];
  state.activeRoomId = room.id;
  state.tasks = [];
  state.memory = [];
  state.settings.autoApprove = true;
  state.settings.timeoutSec = Math.max(60, Math.min(3600, Number(process.env.BITEAM_LIVE_TIMEOUT_SEC) || 240));
  store.save();
  return project;
}

function rendererScript(cfg, marks, expect) {
  return `
(async () => {
  const out = [];
  const check = (name, ok, detail) => out.push({
    name, ok: !!ok,
    detail: detail == null ? '' : String(detail).slice(0, 220),
  });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, timeout) => {
    const end = Date.now() + (timeout || 30000);
    while (Date.now() < end) {
      try { if (fn()) return true; } catch (_) {}
      await wait(150);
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
  const sendAndWait = async (text, timeout) => {
    const before = assistants().length;
    setInput(text);
    document.getElementById('sendBtn').click();
    const finished = await waitFor(
      () => !S.busy && assistants().length > before, timeout || 300000);
    if (!finished) throw new Error('send timeout: ' + text);
    await wait(400);
    return assistants().slice(-1)[0];
  };
  const sendAndWaitCount = async (text, count, timeout) => {
    const before = assistants().length;
    setInput(text);
    document.getElementById('sendBtn').click();
    const finished = await waitFor(
      () => !S.busy && assistants().length >= before + count, timeout || 420000);
    if (!finished) throw new Error('send timeout: ' + text);
    await wait(400);
    return assistants().slice(before);
  };
  const pResult = () => document.getElementById('pResult').textContent || '';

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
    S.state.assistants.some((a) => a.id === 'a_live_prod' && a.role === 'lead'), '');
  check('boot: reviewer is independent',
    S.state.assistants.some((a) => a.id === 'a_live_rev' && a.role === 'reviewer'), '');
  check('boot: provider starts with no key',
    S.state.providers[0] && S.state.providers[0].hasKey === false,
    S.state.providers[0] && JSON.stringify(S.state.providers[0]));

  // ---- missing key must fail honestly (no fabricated reply) ------------
  const failed = await sendAndWait('请回复：这条消息不应该有任何真实回答。', 120000);
  check('missing key: turn is marked error, not a fake reply',
    failed && failed.status === 'error' && !failed.text,
    failed && failed.status + ' text=' + JSON.stringify(String(failed.text || '').slice(0, 60)));
  check('missing key: classified as a credential/remote failure',
    failed && failed.meta && ['auth', 'api', 'model', 'blocked'].indexOf(failed.meta.errorKind) !== -1,
    failed && failed.meta && failed.meta.errorKind);
  check('missing key: the failure is visible in the DOM',
    (function () {
      const el = document.querySelector('.msg[data-id="' + (failed && failed.id) + '"] .fail');
      return !!el;
    })(),
    (function () {
      const el = document.querySelector('.msg[data-id="' + (failed && failed.id) + '"] .fail');
      return el ? el.textContent.slice(0, 160) : 'missing .fail';
    })());

  // ---- save the real key through the real settings UI -------------------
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

  document.getElementById('pKey').value = ${JSON.stringify(cfg.apiKey)};
  document.getElementById('pTest').click();
  const tested = await waitFor(() => /连接成功/.test(pResult()), 90000);
  check('provider test: live request to the real endpoint succeeds', tested,
    pResult().slice(0, 200));
  check('provider test: result shows the real model and its own reply wording',
    tested && pResult().indexOf(${JSON.stringify(cfg.model)}) !== -1 && /回复「[^」]+」/.test(pResult()),
    pResult().slice(0, 200));

  document.getElementById('pSave').click();
  const saved = await waitFor(() => document.getElementById('providerModal').hidden, 15000);
  check('provider save: dialog closes after a successful save', saved, '');
  check('provider save: UI reflects a stored key',
    !!(S.state.providers[0] && S.state.providers[0].hasKey),
    JSON.stringify(S.state.providers[0]));
  check('provider save: key never appears in renderer state',
    JSON.stringify(S.state).indexOf(${JSON.stringify(cfg.apiKey)}) === -1, '');
  check('provider save: key never appears in the DOM',
    document.body.textContent.indexOf(${JSON.stringify(cfg.apiKey)}) === -1, '');
  const mode = (S.secureStorage && S.secureStorage.mode) || 'unknown';
  const storedRow = document.querySelector('#providerList .provider-row');
  const rowText = storedRow ? storedRow.textContent : '';
  check('provider save: UI encryption label matches the real vault mode',
    mode === 'safeStorage' ? /Key 已加密/.test(rowText) : /Key 明文/.test(rowText),
    'mode=' + mode + ' row=' + rowText.replace(/\\s+/g, ' ').trim());

  // ---- model discovery with the vault key ------------------------------
  storedRow.click();
  await wait(350);
  check('reopen: key input is empty again',
    document.getElementById('pKey').value === '', document.getElementById('pKey').value.length);
  check('reopen: dialog says the key is saved',
    /已保存/.test(document.getElementById('pKeyOpt').textContent),
    document.getElementById('pKeyOpt').textContent);
  document.getElementById('pFetchModels').click();
  if (${expect.modelsRemote ? 'true' : 'false'}) {
    const fetched = await waitFor(() => /已从服务端拉到/.test(pResult()), 60000);
    check('model discovery: the real /models list arrives', fetched, pResult().slice(0, 200));
    const discovered = Array.from(document.querySelectorAll('#pModelList option')).map((o) => o.value);
    check('model discovery: picker is populated with real entries',
      discovered.length > 0, discovered.length + ' entries; first=' + discovered.slice(0, 4).join(','));
  } else {
    const failedFetch = await waitFor(
      () => !/已从服务端拉到/.test(pResult()) &&
        /失败|错误|不可用|不支持|没有返回|无法/.test(pResult()), 60000);
    check('model discovery: endpoint without a usable /models is reported honestly',
      failedFetch, pResult().slice(0, 200));
    const discovered = Array.from(document.querySelectorAll('#pModelList option')).map((o) => o.value);
    check('model discovery: no invented models appear when the fetch fails',
      discovered.every((v) => v === ${JSON.stringify(cfg.model)}),
      discovered.join(','));
  }
  // Editing the endpoint without re-entering the key must not send the saved
  // key to the new address. This path is local and deterministic.
  const savedBase = document.getElementById('pBase').value;
  document.getElementById('pBase').value = savedBase.replace(/v1$/, 'v2');
  document.getElementById('pTest').click();
  const refused = await waitFor(
    () => /接口地址或协议已改动/.test(pResult()), 8000);
  check('changed endpoint: the saved key is not silently sent to it',
    refused, pResult().slice(0, 180));
  document.getElementById('pBase').value = savedBase;
  closeModal('providerModal');
  closeModal('settingsModal');

  // ---- single run: real tools, real files, real delivery ---------------
  const single = await sendAndWait(
    '请创建文件 live-e2e-single.txt，内容为一行：${marks.single}。用 write_file 工具写入，完成后用一句话说明。',
    300000);
  check('single: turn succeeds', single && single.status === 'ok',
    single && single.status + ' err=' + JSON.stringify(String(single.meta && single.meta.error || '').slice(0, 140)));
  check('single: final model text is shown',
    single && String(single.text || '').length > 0,
    single && JSON.stringify(String(single.text || '').slice(0, 120)));
  check('single: message records the real provider and model',
    single && single.meta && single.meta.provider && single.meta.provider.id === 'prov_live' &&
      single.meta.model === ${JSON.stringify(cfg.model)},
    single && JSON.stringify(single.meta && { provider: single.meta.provider && single.meta.provider.id, model: single.meta.model }));
  check('single: usage came from the real model response',
    single && single.meta && single.meta.usage && single.meta.usage.output > 0,
    single && JSON.stringify(single.meta && single.meta.usage));
  check('single: host-measured file change is attached',
    single && single.meta && single.meta.files && single.meta.files.total >= 1 &&
      single.meta.files.added.some((f) => f.path === 'live-e2e-single.txt'),
    single && JSON.stringify(single.meta && single.meta.files));
  check('single: success bubble is rendered without a failure marker',
    (function () {
      const el = document.querySelector('.msg[data-id="' + (single && single.id) + '"]');
      return !!el && !el.querySelector('.fail') && el.textContent.length > 0;
    })(), '');
  const dlv1 = messages().filter((m) => m.kind === 'delivery').slice(-1)[0];
  check('single: a pending delivery card is recorded',
    !!dlv1 && dlv1.meta.status === 'pending' &&
      dlv1.meta.files.added.some((f) => f.path === 'live-e2e-single.txt'),
    dlv1 && JSON.stringify(dlv1.meta.files));
  check('single: delivery card is visible with 待核对',
    (function () {
      const cards = document.querySelectorAll('.msg[data-delivery]');
      const card = cards[cards.length - 1];
      return !!card && /待核对/.test(card.textContent);
    })(), '');

  const reload1 = await window.api.loadState();
  const room1 = reload1.rooms.find((r) => r.id === room().id);
  const persisted1 = room1.messages.find((m) => m.id === (single && single.id));
  check('single: assistant reply survives a state reload',
    !!persisted1 && persisted1.status === 'ok' && String(persisted1.text || '').length > 0,
    persisted1 && persisted1.status);
  check('single: persisted state still carries no key',
    JSON.stringify(reload1).indexOf(${JSON.stringify(cfg.apiKey)}) === -1, '');

  // ---- build-review: real producer, real independent reviewer ----------
  const modeBtn = document.querySelector('.mode[data-mode=build-review]');
  check('review: build-review mode is available in the composer', !!modeBtn, '');
  if (modeBtn) modeBtn.click();
  const reviewPair = await sendAndWaitCount(
    '请创建文件 live-e2e-review.txt，内容为一行：${marks.review}。用 write_file 工具完成。',
    2, 420000);
  const producer = reviewPair[0];
  const reviewer = reviewPair[1];
  check('review: producer ran first',
    producer && producer.name === 'LIVE 制作' && producer.status === 'ok',
    producer && producer.name + '/' + producer.status);
  check('review: independent reviewer ran second',
    reviewer && reviewer.name === 'LIVE 验收',
    reviewer && reviewer.name);
  check('review: reviewer returned an explicit PASS',
    reviewer && /VERDICT:\\s*PASS/i.test(String(reviewer.text || '')) &&
      reviewer.meta && reviewer.meta.verdict && reviewer.meta.verdict.verdict === 'pass',
    reviewer && 'text=' + JSON.stringify(String(reviewer.text || '').slice(-140)) +
      ' verdict=' + JSON.stringify(reviewer.meta && reviewer.meta.verdict));
  check('review: reviewer really read the project files (permission log)',
    (function () {
      const perms = room().permissions || [];
      return perms.some((p) => p.assistant === 'LIVE 验收' &&
        (p.tool === 'read_file' || p.tool === 'list_dir'));
    })(),
    JSON.stringify((room().permissions || []).filter((p) => p.assistant === 'LIVE 验收')
      .map((p) => p.tool + ' ' + String(p.detail || '').slice(0, 50))));
  const dlv2 = messages().filter((m) => m.kind === 'delivery').slice(-1)[0];
  check('review: delivery records the verdict and both roles',
    !!dlv2 && dlv2.meta.verdict && dlv2.meta.verdict.verdict === 'pass' &&
      dlv2.meta.reviewerName === 'LIVE 验收' &&
      dlv2.meta.producerName === 'LIVE 制作' && dlv2.meta.attempts === 1,
    dlv2 && JSON.stringify({ verdict: dlv2.meta.verdict, attempts: dlv2.meta.attempts }));
  check('review: delivery lists the review-run file change',
    !!dlv2 && dlv2.meta.files.added.some((f) => f.path === 'live-e2e-review.txt'),
    dlv2 && JSON.stringify(dlv2.meta.files));
  check('review: delivery card shows 验收通过 and 待核对',
    (function () {
      const cards = document.querySelectorAll('.msg[data-delivery]');
      const card = cards[cards.length - 1];
      return !!card && /验收通过/.test(card.textContent) && /待核对/.test(card.textContent) &&
        /制作 · LIVE 制作/.test(card.textContent) && /验收 · LIVE 验收/.test(card.textContent);
    })(), '');

  const reload2 = await window.api.loadState();
  const room2 = reload2.rooms.find((r) => r.id === room().id);
  const persisted2 = room2.messages.find((m) => m.id === (reviewer && reviewer.id));
  const persistedDlv = room2.messages.filter((m) => m.kind === 'delivery').slice(-1)[0];
  check('review: verdict survives a state reload',
    !!persisted2 && persisted2.meta.verdict && persisted2.meta.verdict.verdict === 'pass' &&
      persistedDlv.meta.verdict.verdict === 'pass',
    persisted2 && JSON.stringify(persisted2.meta.verdict));

  // ---- cancel a real in-flight request --------------------------------
  const beforeCancel = assistants().length;
  setInput('请用中文写一篇至少 600 字的散文，主题：清晨。直接输出正文。');
  document.getElementById('sendBtn').click();
  await wait(1200);
  await window.api.cancel();
  const stopped = await waitFor(() => !S.busy && assistants().length > beforeCancel, 120000);
  await wait(400);
  const stoppedMsg = assistants().slice(-1)[0];
  check('cancel: real in-flight request ends in a truthful terminal state',
    stopped && stoppedMsg &&
      (stoppedMsg.status === 'cancelled' ||
        (stoppedMsg.status === 'ok' && String(stoppedMsg.text || '').length > 0)),
    stoppedMsg && stoppedMsg.status +
      (stoppedMsg.status === 'ok' ? ' (endpoint answered before cancel)' : ''));
  check('cancel: cancelled turn is not dressed up as an answer',
    stoppedMsg && (stoppedMsg.status !== 'cancelled' || !String(stoppedMsg.text || '').length),
    stoppedMsg && JSON.stringify(String(stoppedMsg.text || '').slice(0, 60)));

  return {
    ok: out.every((o) => o.ok),
    total: out.length,
    failed: out.filter((o) => !o.ok).map((o) => o.name),
    steps: out,
    secureMode: mode,
  };
})()`;
}

// ---------------------------------------------------------------------------
async function main() {
  console.log('==============================================================');
  console.log(' BiTeam live end-to-end test (real endpoint, no mock)');
  console.log('==============================================================\n');

  const cfg = liveConfig();
  if (!cfg) {
    console.log('SKIP: no live endpoint configured.\n');
    console.log('Set BITEAM_LIVE_BASE_URL, BITEAM_LIVE_API_KEY and BITEAM_LIVE_MODEL');
    console.log('(optionally BITEAM_LIVE_DIALECT, BITEAM_LIVE_TIMEOUT_SEC,');
    console.log('BITEAM_LIVE_EXTRA_ENDPOINTS) and run again.');
    console.log('\nWithout them there is no way to prove the chain against a real machine;');
    console.log('the deterministic mock suite (node build/apiblind.js) still covers the');
    console.log('same chain offline.');
    process.exit(0);
  }

  console.log('endpoint: ' + cfg.baseUrl + '  [' + cfg.model + ']  dialect=' + cfg.dialect +
    '  key=env(len ' + cfg.apiKey.length + ')');
  console.log('');

  const timeoutSec = Math.max(60, Math.min(3600, Number(process.env.BITEAM_LIVE_TIMEOUT_SEC) || 240));
  const marks = {
    single: 'LIVE-SINGLE-' + rand(8),
    review: 'LIVE-REVIEW-' + rand(8),
  };

  const probeProject = tmpdir('probe');
  section('phase 1: real endpoint through the provider layer');
  const p1 = await protocolChecks(cfg, probeProject, timeoutSec);

  await extraChecks(extraConfigs());

  if (!p1.reachable) {
    check('phase 2 skipped: endpoint unreachable, app chain cannot be proven now', false,
      'provider test failed; see the phase 1 failure above');
  } else {
    const userData = tmpdir('data');
    const project = seed(userData, cfg, marks);
    const scriptDir = tmpdir('script');
    const scriptPath = path.join(scriptDir, 'renderer.js');
    fs.writeFileSync(scriptPath, rendererScript(cfg, marks, {
      modelsRemote: p1.modelsRemote, modelCount: p1.modelCount,
    }), { mode: 0o600 });

    const bin = electronBinary();
    if (!fs.existsSync(bin)) {
      console.error('Electron runtime missing: ' + bin + ' (pin ' + PINNED + ')');
      process.exit(1);
    }

    section('phase 2: real Electron app, real model, real files');
    console.log('  runtime : ' + bin);
    console.log('  project : ' + project);
    console.log('  marks   : ' + marks.single + ' / ' + marks.review + '\n');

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
    const budgetMs = Math.max(300000, Number(process.env.BITEAM_LIVE_CHILD_TIMEOUT_MS) || 1500000);
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch (_) {}
    }, budgetMs);
    const code = await new Promise((resolve) => {
      child.on('exit', (c) => resolve(c == null ? -1 : c));
    });
    clearTimeout(timer);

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
    check('Electron exited cleanly', !timedOut && code === 0,
      'code=' + code + (timedOut ? ' (timeout)' : ''));
    check('renderer reported no script error', !(result && result.error), result && result.error);
    check('renderer emitted no console errors', consoleErrors.length === 0,
      consoleErrors.length + ' errors');

    section('files on disk (the real model wrote these through tools)');
    const singleDisk = read(path.join(project, 'live-e2e-single.txt'));
    const reviewDisk = read(path.join(project, 'live-e2e-review.txt'));
    check('single-run file exists with exactly the requested line',
      singleDisk !== null && singleDisk.trim() === marks.single, JSON.stringify(singleDisk));
    check('review-run file exists with exactly the requested line',
      reviewDisk !== null && reviewDisk.trim() === marks.review, JSON.stringify(reviewDisk));

    section('stored state');
    const stateText = read(path.join(userData, 'biteam.json')) || '';
    const stateObj = (function () { try { return JSON.parse(stateText); } catch (_) { return null; } })();
    check('biteam.json contains the provider and both assistants',
      !!stateObj && stateObj.providers.some((p) => p.id === 'prov_live') &&
        stateObj.assistants.some((a) => a.id === 'a_live_prod') &&
        stateObj.assistants.some((a) => a.id === 'a_live_rev'), '');
    check('biteam.json never contains the API key',
      stateText.indexOf(cfg.apiKey) === -1 &&
        stateText.indexOf('apiKey') === -1 &&
        stateText.indexOf('"key"') === -1, stateText.length + ' bytes');
    check('persisted messages are truthful (no fabricated success)',
      !!stateObj && (function () {
        const room = stateObj.rooms.find((r) => r.id === 'room_live');
        if (!room) return false;
        const rows = room.messages.filter((m) => m.role === 'assistant');
        const dlv = room.messages.filter((m) => m.kind === 'delivery').slice(-1)[0];
        const okRow = (m) => m && m.status === 'ok';
        const produced = rows.filter(okRow);
        return rows.length >= 5 &&
          rows[0].status === 'error' &&
          produced.some((m) => m.name === 'LIVE 制作' && m.meta.files &&
            m.meta.files.added.some((f) => f.path === 'live-e2e-single.txt')) &&
          produced.some((m) => m.name === 'LIVE 验收' && m.meta.verdict &&
            m.meta.verdict.verdict === 'pass') &&
          dlv && dlv.meta.verdict.verdict === 'pass' && dlv.meta.attempts === 1;
      })(), '');

    const secretsPath = path.join(userData, 'secrets.json');
    const secretsText = read(secretsPath) || '';
    let secrets = null;
    try { secrets = JSON.parse(secretsText); } catch (_) { secrets = null; }
    const entry = secrets && secrets.providers && secrets.providers.prov_live;
    check('secrets.json stores an entry for the provider', !!entry, entry && entry.enc);
    check('secrets.json never contains the raw key', secretsText.indexOf(cfg.apiKey) === -1, '');
    check('secrets.json mode matches the mode the UI reported',
      !!entry && ((result && result.secureMode === 'safeStorage' && entry.enc === 'safeStorage') ||
        (result && result.secureMode === 'plaintext-fallback' && entry.enc === 'plain')),
      'reported=' + (result && result.secureMode) + ' stored=' + (entry && entry.enc));
    if (process.platform !== 'win32') {
      let mode = 0;
      try { mode = fs.statSync(secretsPath).mode & 0o777; } catch (_) { mode = 0; }
      check('secrets.json is 0600', mode === 0o600, mode.toString(8));
    }

    try { fs.rmSync(scriptDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
  }

  try { fs.rmSync(probeProject, { recursive: true, force: true }); } catch (_) {}

  const failed = checks.filter((c) => !c.ok);
  console.log('\n==============================================================');
  console.log(' LIVE RESULT: ' + (checks.length - failed.length) + '/' + checks.length + ' passed');
  if (failed.length) console.log(' failed: ' + failed.map((f) => f.name).join(' | '));
  console.log('==============================================================');
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
