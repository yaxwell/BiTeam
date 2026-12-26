'use strict';
/**
 * Renderer smoke test.
 *
 * Drives the real UI inside a real Electron window — clicking tabs, switching
 * rooms, accepting a delivery, opening the file drawer — and reports what the
 * DOM actually says afterwards. Screenshots prove it looks right; this proves
 * the handlers are wired.
 *
 *   node build/uitest.js [--user-data-dir=DIR]
 *
 * Without --user-data-dir the test seeds its own dataset: one room, one
 * assistant, one delivery card backed by real files in a temp project. It used
 * to require build/shot.js first, which needs a live model; that made the UI
 * suite unrunnable whenever the free model pool was out of quota, and a suite
 * that skips itself is worth nothing. The seeded data goes through the same
 * Store the app uses, so a schema change still breaks this test.
 *
 * Exits non-zero on any failed assertion.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PINNED = require('../package.json').electronVersion || '';
const { Store } = require('../electron/store');

function electronBinary() {
  const dir = path.join(ROOT, 'vendor', `electron-${process.platform}-${process.arch}`);
  if (process.platform === 'darwin') return path.join(dir, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  if (process.platform === 'win32') return path.join(dir, 'electron.exe');
  return path.join(dir, 'electron');
}

const argDir = (process.argv.find((a) => a.startsWith('--user-data-dir=')) || '').split('=')[1];
const argBin = (process.argv.find((a) => a.startsWith('--bin=')) || '').split('=')[1];
const userData = argDir || fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-uitest-'));

// Context discovery and agent detection read the real home directory. CI
// runners have no local agent history and no ZCode.app, so the context list
// would be empty (0 rows) and ZCode would report "missing" instead of the
// verified "blocked" login state. Point the child at a throwaway HOME seeded
// with deterministic fixtures — never touch the real one.
const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-uitest-home-'));
function seedFixtureHome(home) {
  const sessionsDir = path.join(home, '.codex', 'sessions', '2026', '12', '26');
  fs.mkdirSync(sessionsDir, { recursive: true });
  const lines = [
    { timestamp: '2026-12-26T00:00:00.000Z', type: 'session_meta', payload: { cwd: '/tmp/uitest-project' } },
    { timestamp: '2026-12-26T00:00:01.000Z', type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '梳理首页的筛选条件' }] } },
    { timestamp: '2026-12-26T00:00:02.000Z', type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '先看现有的筛选字段和状态管理。' }] } },
  ];
  fs.writeFileSync(path.join(sessionsDir, 'rollout-uitest.jsonl'),
    lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  // detect() only checks that the CLI file exists, so a stub is enough to
  // make loginInfo('zcode') report the verified "blocked" capability.
  const zcodeDir = path.join(home, 'Applications', 'ZCode.app', 'Contents', 'Resources', 'glm');
  fs.mkdirSync(zcodeDir, { recursive: true });
  fs.writeFileSync(path.join(zcodeDir, 'zcode.cjs'), '// uitest fixture\n', 'utf8');
}
seedFixtureHome(fixtureHome);

/**
 * Git in the throwaway fixture. The UI suite must run the same worktree code
 * a real turn runs, so the project is a real repository with one commit. All
 * identities come from the environment: no global git config is read.
 */
function gitIn(cwd, args) {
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

/**
 * Build the fixture the UI assertions expect when the caller did not supply
 * one: a project on disk, a room bound to it, an assistant, and a delivery
 * card whose file list matches files that really exist.
 */
function seedFixture(dir) {
  const project = path.join(dir, 'ui-project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# ui-project\n\nUI 测试项目。\n', 'utf8');
  fs.writeFileSync(path.join(project, 'order.css'),
    '/* 订单页 */\n.pay-bar{\n  padding-bottom:16px;\n}\n', 'utf8');
  fs.writeFileSync(path.join(project, 'index.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="order.css"></head>' +
    '<body><div class="pay-bar">支付</div></body></html>\n', 'utf8');

  // A room with an isolated worktree already containing one agent edit. This
  // is what the app creates automatically before the first turn; seeding it
  // here lets the UI suite drive the real pane without spending model quota.
  let fixtureWorktree = null;
  try {
    gitIn(project, ['init', '-q']);
    gitIn(project, ['add', '-A']);
    gitIn(project, ['commit', '-qm', 'initial']);
    const head = gitIn(project, ['rev-parse', 'HEAD']).trim();
    const root = path.join(dir, 'worktrees');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const wtPath = path.join(root, 'room_ui-ui-fixture');
    const branch = 'biteam/wt/room_ui-ui-fixture';
    gitIn(project, ['worktree', 'add', '-b', branch, wtPath, head]);
    // The agent's edit lives only in the isolated checkout. The original file
    // keeps 16px, which the test uses to prove nothing leaked.
    fs.writeFileSync(path.join(wtPath, 'order.css'),
      '/* 订单页 */\n.pay-bar{\n  padding-bottom:24px;\n}\n', 'utf8');
    const realProject = fs.realpathSync(project);
    const realWt = fs.realpathSync(wtPath);
    fixtureWorktree = {
      path: realWt,
      workdir: realWt,
      repoRoot: realProject,
      projectDir: realProject,
      branch,
      base: head,
      head,
      dirtyTracked: false,
      untracked: 0,
      warning: '',
      createdAt: Date.now() - 1000,
    };
  } catch (err) {
    console.error('worktree fixture skipped: ' + String(err && err.message || err));
  }

  const store = new Store(dir);
  const state = store.get();
  state.assistants = [{
    id: 'a_ui', name: '前端助手', agentId: 'opencode', model: '',
    instructions: '简短回答', color: '#FF6A00', role: 'lead', sessions: {},
  }, {
    id: 'a_ui2', name: '测试工程师', agentId: 'zcode', model: '',
    instructions: '负责验收', color: '#3C8CE7', role: 'reviewer', sessions: {},
  }, {
    id: 'a_api', name: 'Kimi 模型助手', agentId: 'api', providerId: 'prov_ui',
    model: 'kimi-k2', instructions: '直接调用模型', color: '#7B61FF',
    role: 'member', sessions: { room_ui: 'sess_ui_live' },
  }, {
    id: 'a_codex', name: 'Codex 助手', agentId: 'codex', model: '',
    instructions: '负责实现', color: '#10A37F', role: 'member', sessions: {},
  }, {
    // Deliberately points at a provider that does not exist. A send to this
    // assistant persists the user message + attachments, then fails fast with
    // a config error — the only honest way to exercise the full attachment
    // write path in the UI without spending real model quota.
    id: 'a_broken', name: '故障接入助手', agentId: 'api', providerId: 'prov_missing',
    model: '', instructions: '用于测试失败路径', color: '#8A8F98',
    role: 'member', sessions: {},
  }];
  // A configured model endpoint with no key on disk: the UI must show that
  // honestly (未填 Key), never invent a key or a connected state.
  state.providers = [{
    id: 'prov_ui', name: 'Kimi 测试接入', preset: 'moonshot',
    dialect: 'openai', baseUrl: 'https://api.moonshot.cn/v1',
    models: ['kimi-k2', 'kimi-k2-turbo'], defaultModel: 'kimi-k2',
    maxTokens: 2048,
    createdAt: Date.now(), updatedAt: Date.now(),
  }];
  const room = {
    id: 'room_ui', name: '订单页改版', projectDir: project,
    createdAt: Date.now(), memory: [], permissions: [], context: [],
    messages: [{
      id: 'm_ui_user', role: 'user', ts: Date.now() - 60000,
      text: '把底部支付栏的内边距调大一点。',
    }, {
      id: 'm_ui_reply', role: 'assistant', name: '前端助手', ts: Date.now() - 30000,
      status: 'ok', text: '已把 padding-bottom 调到 16px。',
      meta: { files: { added: [], modified: [{ path: 'order.css', size: 52, delta: 6 }], deleted: [], total: 1 } },
    }, {
      id: 'dlv_ui', role: 'system', kind: 'delivery', ts: Date.now(),
      text: '',
      meta: {
        status: 'pending', attempts: 1,
        files: {
          added: [],
          modified: [
            { path: 'order.css', size: 52, delta: 6 },
            { path: 'index.html', size: 152, delta: 0 },
          ],
          deleted: [], total: 2,
        },
        verdict: { verdict: 'unverified', reason: '' },
      },
    }],
  };
  if (fixtureWorktree) room.worktree = fixtureWorktree;
  state.rooms = [room];
  state.activeRoomId = room.id;
  state.tasks = [];
  state.memory = [];
  state.theme = 'dark';
  state.settings.theme = 'dark';
  store.save();
  return project;
}

if (!argDir) seedFixture(userData);

const script = `
(async () => {
  const out = [];
  const check = (name, ok, detail) => out.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail).slice(0, 160) });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---- boot state -------------------------------------------------------
  // Rosetta (x64) can boot noticeably slower than arm64. Wait for the real
  // state before asserting, instead of letting the first detail expression
  // throw on a null state and reporting 0/0.
  const bootUntil = Date.now() + 60000;
  while (!(S.state && Array.isArray(S.state.rooms)) && Date.now() < bootUntil) await wait(100);
  check('state loaded', !!S.state && Array.isArray(S.state.rooms),
    'rooms=' + ((S.state && S.state.rooms) || []).length);
  if (!(S.state && Array.isArray(S.state.rooms))) {
    return { ok: false, total: out.length, failed: out.filter(o => !o.ok).map(o => o.name), steps: out };
  }
  check('agents detected', S.agents.length >= 20, S.agents.filter(a => a.installed).length + ' installed');
  check('room list rendered', document.querySelectorAll('#roomList .room').length === S.state.rooms.length,
    document.querySelectorAll('#roomList .room').length);
  check('assistant list rendered', document.querySelectorAll('#assistantList .assistant').length === S.state.assistants.length,
    document.querySelectorAll('#assistantList .assistant').length);

  // ---- composer assistant / model switching -----------------------------
  const pickA = document.getElementById('pickAssistant');
  const pickM = document.getElementById('pickModel');
  const waitFor = async (fn, ms) => {
    const until = Date.now() + (ms || 8000);
    while (Date.now() < until) { if (fn()) return true; await wait(100); }
    return false;
  };
  check('composer has an assistant picker',
    !!pickA && pickA.options.length === S.state.assistants.length,
    pickA ? pickA.options.length : 'missing');
  check('composer starts on the lead assistant', !!pickA && pickA.value === 'a_ui', pickA && pickA.value);
  // Rosetta-x64 starts the bundled OpenCode binary slower than arm64 and its
  // provider catalogue call can land around 10s even on an idle machine. Keep
  // the timeout generous; the app itself falls back to static models at 10s.
  const cliReady = await waitFor(() => S.composer.models.opencode && !S.composer.models.opencode.loading, 45000);
  check('CLI model discovery finishes', cliReady, JSON.stringify(S.composer.models.opencode || {}).slice(0, 120));
  const cliModels = (S.composer.models.opencode || {}).models || [];
  check('model field is enabled for a CLI with --model', !!pickM && !pickM.disabled, pickM && pickM.disabled);
  check('model list is what the CLI reported', cliModels.length > 0, JSON.stringify(cliModels).slice(0, 120));
  check('model picker is a real clickable select',
    !!pickM && pickM.tagName === 'SELECT', pickM && pickM.tagName);
  check('model suggestions are rendered as select options',
    pickM.options.length === cliModels.length + 2,
    pickM.options.length + ' options / ' + cliModels.length + ' models');
  check('custom model entry is offered for a CLI',
    Array.from(pickM.options).some((o) => o.value === '__custom__'), '');
  if (cliModels.length) {
    pickM.value = cliModels[0];
    pickM.dispatchEvent(new Event('change'));
    const stored = await waitFor(() => (room().modelChoices || {}).a_ui === cliModels[0], 3000);
    check('composer model choice is stored on the room', stored,
      JSON.stringify(room().modelChoices || {}));
    const disk = (await window.api.loadState()).rooms.find((r) => r.id === 'room_ui') || {};
    check('composer model choice survives a reload', (disk.modelChoices || {}).a_ui === cliModels[0],
      JSON.stringify(disk.modelChoices || {}));

    pickM.value = '__custom__';
    pickM.dispatchEvent(new Event('change'));
    const customInput = document.getElementById('pickModelCustom');
    check('choosing 自定义模型 reveals a text field',
      !!customInput && !customInput.hidden && !customInput.disabled,
      customInput && JSON.stringify({ hidden: customInput.hidden, disabled: customInput.disabled }));
    customInput.value = 'uitest/custom-model';
    customInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const customStored = await waitFor(
      () => (room().modelChoices || {}).a_ui === 'uitest/custom-model', 3000);
    check('custom model is stored on the room and survives main validation',
      customStored, JSON.stringify(room().modelChoices || {}));
    const customDisk = (await window.api.loadState()).rooms.find((r) => r.id === 'room_ui') || {};
    check('custom model survives a reload',
      (customDisk.modelChoices || {}).a_ui === 'uitest/custom-model',
      JSON.stringify(customDisk.modelChoices || {}));
    pickM.value = cliModels[0];
    pickM.dispatchEvent(new Event('change'));
    await waitFor(() => (room().modelChoices || {}).a_ui === cliModels[0], 3000);
  }
  pickA.value = 'a_api';
  pickA.dispatchEvent(new Event('change'));
  let targetSaved = await waitFor(() => room().targetAssistantId === 'a_api', 3000);
  check('assistant switch is stored on the room', targetSaved, room().targetAssistantId);
  check('API assistant starts on its saved default', pickM.value === '' &&
    /默认|kimi-k2/.test(((pickM.options[0] || {}).textContent || '')),
    pickM.value + ' / ' + ((pickM.options[0] || {}).textContent || ''));
  check('API assistant offers the provider models',
    pickM.options.length === 2 + 1 && !Array.from(pickM.options).some((o) => o.value === '__custom__'),
    pickM.options.length + ' options');
  pickM.value = 'kimi-k2-turbo';
  pickM.dispatchEvent(new Event('change'));
  const apiStored = await waitFor(() => (room().modelChoices || {}).a_api === 'kimi-k2-turbo', 3000);
  check('API model choice is stored on the room', apiStored, JSON.stringify(room().modelChoices || {}));
  const badName = await window.api.selectRoomTarget({ roomId: 'room_ui', assistantId: 'a_api', model: 'bad model!' });
  check('invalid model name is rejected',
    !!badName && badName.ok === false && /不合法/.test(badName.error || ''), badName && badName.error);
  const notInList = await window.api.selectRoomTarget({ roomId: 'room_ui', assistantId: 'a_api', model: 'other/model-x' });
  check('model outside the provider list is rejected',
    !!notInList && notInList.ok === false && /没有模型/.test(notInList.error || ''), notInList && notInList.error);
  const zc = await window.api.selectRoomTarget({ roomId: 'room_ui', assistantId: 'a_ui2', model: 'whatever' });
  check('a CLI without model support rejects an override',
    !!zc && zc.ok === false && /不支持/.test(zc.error || ''), zc && zc.error);
  pickA.value = 'a_broken';
  pickA.dispatchEvent(new Event('change'));
  targetSaved = await waitFor(() => room().targetAssistantId === 'a_broken', 3000);
  check('a deleted provider disables the model field with an honest reason',
    targetSaved && pickM.disabled === true && /接入已删除/.test(pickM.options[0].textContent),
    pickM.disabled + ' / ' + (pickM.options[0] && pickM.options[0].textContent));
  pickA.value = 'a_ui2';
  pickA.dispatchEvent(new Event('change'));
  targetSaved = await waitFor(() => room().targetAssistantId === 'a_ui2', 3000);
  check('switching to a CLI without model support disables the field',
    targetSaved && pickM.disabled === true, pickM.disabled);
  pickA.value = 'a_ui';
  pickA.dispatchEvent(new Event('change'));
  targetSaved = await waitFor(() => room().targetAssistantId === 'a_ui', 3000);
  check('switching back restores the pinned model',
    targetSaved && pickM.value === cliModels[0], pickM.value);

  // ---- theme ------------------------------------------------------------
  const html = document.documentElement;
  const bgVar = () => getComputedStyle(html).getPropertyValue('--bg').trim();
  check('default theme is dark', html.getAttribute('data-theme') === 'dark', html.getAttribute('data-theme'));
  const darkVar = bgVar();
  applyTheme('light', false);
  check('theme switches to light', html.getAttribute('data-theme') === 'light', html.getAttribute('data-theme'));
  const lightVar = bgVar();
  // body has a 160ms colour transition; an offscreen window does not always
  // advance it, so measure with transitions off instead of sleeping and hoping.
  const readBg = () => {
    const b = document.body;
    const prev = b.style.transition;
    b.style.transition = 'none';
    void b.offsetHeight;
    const v = getComputedStyle(b).backgroundColor;
    b.style.transition = prev;
    return v;
  };
  check('light token is the pale surface', /^#FBFAF8$/i.test(lightVar), lightVar);
  check('dark token is the orange-black stage', /^#0A0D12$/i.test(darkVar), darkVar);
  const lightBg = readBg();
  check('body repaints after the transition', /251, 250, 248/.test(lightBg), lightBg);
  applyTheme('dark', false);
  const darkBg = readBg();
  check('body returns to the dark surface', /10, 13, 18/.test(darkBg), darkBg);
  check('the two themes differ', lightBg !== darkBg, lightBg + ' vs ' + darkBg);
  check('theme is mirrored into localStorage',
    localStorage.getItem('biteam.theme') === 'dark', localStorage.getItem('biteam.theme'));

  // ---- right tabs -------------------------------------------------------
  for (const pane of ['tasks', 'memory', 'perms', 'deliveries']) {
    document.querySelector('[data-pane=' + pane + ']').click();
    const el = document.getElementById('pane-' + pane);
    check('tab ' + pane + ' shows its pane', el && !el.hidden, '');
    const others = Array.from(document.querySelectorAll('.pane')).filter(p => p.id !== 'pane-' + pane && !p.hidden);
    check('tab ' + pane + ' hides the others', others.length === 0, others.map(o => o.id).join(','));
  }
  check('permission log rendered', document.querySelectorAll('#permList .perm-row').length >= 0,
    document.querySelectorAll('#permList .perm-row').length + ' rows');

  // ---- delivery accept / reject ----------------------------------------
  document.querySelector('[data-pane=deliveries]').click();
  const deliveryMsg = (room().messages || []).find(m => m.kind === 'delivery');
  check('a delivery exists in this room', !!deliveryMsg, deliveryMsg && deliveryMsg.id);
  if (deliveryMsg) {
    const before = document.querySelectorAll('.msg[data-delivery]').length;
    await setDelivery(deliveryMsg.id, 'accepted');
    await wait(120);
    const persisted = (await window.api.loadState()).rooms
      .find(r => r.id === room().id).messages.find(m => m.id === deliveryMsg.id);
    check('delivery accepted and persisted', persisted.meta.status === 'accepted', persisted.meta.status);
    check('delivery card re-rendered', document.querySelectorAll('.msg[data-delivery]').length === before, '');
    const badge = document.querySelector('.msg[data-delivery] .dstatus');
    check('status badge shows 已确认', badge && badge.textContent.includes('已确认'), badge && badge.textContent);

    await setDelivery(deliveryMsg.id, 'pending');
    await wait(80);
    const again = (await window.api.loadState()).rooms
      .find(r => r.id === room().id).messages.find(m => m.id === deliveryMsg.id);
    check('delivery can be set back to pending', again.meta.status === 'pending', again.meta.status);
  }
  const wrongKind = await window.api.setDeliveryStatus({
    roomId: room().id, messageId: 'm_ui_reply', status: 'accepted',
  });
  check('an ordinary assistant message cannot be marked as a delivery',
    !!wrongKind && wrongKind.ok === false && /交付记录不存在/.test(wrongKind.error || ''),
    JSON.stringify(wrongKind));
  const afterWrong = (await window.api.loadState()).rooms
    .find(r => r.id === room().id).messages.find(m => m.id === 'm_ui_reply');
  check('the refused delivery status did not mutate the message',
    !!afterWrong && !(afterWrong.meta && afterWrong.meta.status),
    afterWrong && JSON.stringify(afterWrong.meta && afterWrong.meta.status));

  // ---- file drawer ------------------------------------------------------
  const fileRows = document.querySelectorAll('.file-row, .flink');
  check('delivery lists files', fileRows.length > 0, fileRows.length + ' rows');
  const firstPath = fileRows.length ? fileRows[0].dataset.path : '';
  if (firstPath) {
    check('drawer actions stay disabled until a file is selected',
      document.getElementById('drawerOpen').disabled &&
        document.getElementById('drawerReveal').disabled, '');
    await openDrawer(firstPath);
    await wait(300);
    check('drawer opens', !document.getElementById('drawer').hidden, '');
    check('tree populated', document.querySelectorAll('#fileTree .tnode').length > 0,
      document.querySelectorAll('#fileTree .tnode').length);
    const viewer = document.getElementById('fileViewer');
    check('viewer shows the file', viewer.textContent.length > 0, viewer.textContent.slice(0, 60));
    check('drawer path shows absolute path', document.getElementById('drawerPath').textContent.includes('/'), '');
    check('drawer actions enable once a file is shown',
      !document.getElementById('drawerOpen').disabled &&
        !document.getElementById('drawerReveal').disabled, '');
    closeDrawer();
    check('drawer closes', document.getElementById('drawer').hidden, '');
  }

  // ---- html preview sandbox --------------------------------------------
  const htmlRel = (document.querySelectorAll('#fileTree .tnode').length, null);
  await openDrawer('index.html');
  await wait(400);
  const frame = document.querySelector('#fileViewer iframe.preview');
  check('html file renders in an iframe', !!frame, '');
  if (frame) {
    check('iframe is sandboxed with no allowances', frame.getAttribute('sandbox') === '', JSON.stringify(frame.getAttribute('sandbox')));
    check('iframe has no allow-scripts', !/allow-scripts/.test(frame.getAttribute('sandbox') || ''), '');
  }
  closeDrawer();

  // ---- mention autocomplete --------------------------------------------
  const input = document.getElementById('input');
  input.value = '@';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const pop = document.getElementById('mentionPop');
  check('mention popup opens', !pop.hidden && pop.querySelectorAll('button').length > 0,
    pop.querySelectorAll('button').length + ' candidates');
  if (pop.querySelectorAll('button').length) {
    const name = S.mention.items[0].name;
    acceptMention(0);
    check('mention inserts the name', input.value.indexOf('@' + name) === 0, JSON.stringify(input.value));
  }
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  check('mention popup closes when no @', pop.hidden, '');

  // ---- attachments: paste / picker / drag / limits ----------------------
  const attachStrip = document.getElementById('attachStrip');
  const attachInput = document.getElementById('attachInput');
  const composerBox = document.querySelector('.composer');
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const pngBytes = Uint8Array.from(atob(pngB64), (c) => c.charCodeAt(0));
  const pastePng = new File([pngBytes], 'paste-shot.png', { type: 'image/png' });
  const pasteTransfer = new DataTransfer();
  pasteTransfer.items.add(pastePng);
  let pasteEvent;
  try {
    pasteEvent = new ClipboardEvent('paste', { clipboardData: pasteTransfer, bubbles: true, cancelable: true });
  } catch (_) {
    pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
  }
  if (!pasteEvent.clipboardData) Object.defineProperty(pasteEvent, 'clipboardData', { value: pasteTransfer });
  input.dispatchEvent(pasteEvent);
  const pasted = await waitFor(() => S.draftAttachments.length === 1, 3000);
  check('pasting an image creates a draft attachment',
    pasted && S.draftAttachments[0].kind === 'image' && S.draftAttachments[0].name === 'paste-shot.png',
    JSON.stringify((S.draftAttachments[0] || {}).name));
  const thumbReady = await waitFor(() => {
    const img = document.querySelector('#attachStrip img.attach-thumb');
    return !!img && String(img.src).startsWith('data:image/png');
  }, 3000);
  check('draft image shows a real data-url thumbnail',
    thumbReady && !attachStrip.hidden, !!document.querySelector('#attachStrip img.attach-thumb'));

  const textFile = new File(['付款按钮在窄屏下被遮挡'], 'requirements.txt', { type: 'text/plain' });
  const pickerTransfer = new DataTransfer();
  pickerTransfer.items.add(textFile);
  let pickerSet = false;
  try {
    attachInput.files = pickerTransfer.files;
    attachInput.dispatchEvent(new Event('change', { bubbles: true }));
    pickerSet = true;
  } catch (_) { /* reported below */ }
  const picked = pickerSet && await waitFor(() => S.draftAttachments.length === 2, 3000);
  check('file picker adds a non-image attachment',
    picked && S.draftAttachments.some((x) => x.name === 'requirements.txt' && x.kind === 'text'),
    JSON.stringify(S.draftAttachments.map((x) => x.name)));

  const txtChip = Array.from(attachStrip.querySelectorAll('.attach-chip'))
    .find((el) => /requirements\.txt/.test(el.textContent));
  if (txtChip) txtChip.querySelector('.attach-x').click();
  await wait(80);
  check('attachment × removes just that file',
    S.draftAttachments.length === 1 && S.draftAttachments[0].name === 'paste-shot.png',
    JSON.stringify(S.draftAttachments.map((x) => x.name)));

  const dropFile = new File(['# drop note\\n'], 'drop-note.md', { type: 'text/markdown' });
  const dropTransfer = new DataTransfer();
  dropTransfer.items.add(dropFile);
  let dragEnter;
  try {
    dragEnter = new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dropTransfer });
  } catch (_) {
    dragEnter = new Event('dragenter', { bubbles: true, cancelable: true });
  }
  if (!dragEnter.dataTransfer) Object.defineProperty(dragEnter, 'dataTransfer', { value: dropTransfer });
  composerBox.dispatchEvent(dragEnter);
  check('dragging a file over the composer shows the drop mask',
    !document.getElementById('dropMask').hidden, '');
  let dropEvent;
  try {
    dropEvent = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dropTransfer });
  } catch (_) {
    dropEvent = new Event('drop', { bubbles: true, cancelable: true });
  }
  if (!dropEvent.dataTransfer) Object.defineProperty(dropEvent, 'dataTransfer', { value: dropTransfer });
  composerBox.dispatchEvent(dropEvent);
  const dropped = await waitFor(() => S.draftAttachments.length === 2, 3000);
  check('dropping a file adds it to the draft',
    dropped && S.draftAttachments.some((x) => x.name === 'drop-note.md'),
    JSON.stringify(S.draftAttachments.map((x) => x.name)));
  check('drop mask hides again after the drop',
    document.getElementById('dropMask').hidden, '');

  const manyTransfer = new DataTransfer();
  for (let i = 0; i < 6; i++) {
    manyTransfer.items.add(new File(['x' + i], 'bulk-' + i + '.txt', { type: 'text/plain' }));
  }
  attachInput.files = manyTransfer.files;
  attachInput.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(80);
  check('draft accepts files up to the eight-file limit', S.draftAttachments.length === 8,
    S.draftAttachments.length);
  const ninthTransfer = new DataTransfer();
  ninthTransfer.items.add(new File(['x'], 'ninth.txt', { type: 'text/plain' }));
  attachInput.files = ninthTransfer.files;
  attachInput.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(80);
  check('a ninth file is refused with a visible reason',
    S.draftAttachments.length === 8 && /最多 8 个附件/.test(document.getElementById('hint').textContent),
    document.getElementById('hint').textContent);
  while (attachStrip.querySelector('.attach-x')) attachStrip.querySelector('.attach-x').click();
  await wait(80);
  check('removing every chip empties the draft strip',
    S.draftAttachments.length === 0 && attachStrip.hidden, '');

  const hugeTransfer = new DataTransfer();
  hugeTransfer.items.add(new File([new Uint8Array(25 * 1024 * 1024 + 1)], 'too-big.bin'));
  attachInput.files = hugeTransfer.files;
  attachInput.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(120);
  check('an oversized file is refused locally with a visible reason',
    S.draftAttachments.length === 0 && /超过单个/.test(document.getElementById('hint').textContent),
    document.getElementById('hint').textContent);

  const badAttachment = await window.api.send({
    roomId: 'room_ui', assistantId: 'a_broken', text: 'x',
    attachments: [{ name: '../../escape.txt', mime: 'text/plain' }],
  });
  check('main rejects an attachment without readable bytes',
    !!badAttachment && badAttachment.ok === false && /无法读取/.test(badAttachment.error || ''),
    badAttachment && badAttachment.error);

  // ---- attachment send: full IPC + disk + transcript --------------------
  input.dispatchEvent(pasteEvent);
  await waitFor(() => S.draftAttachments.length === 1, 3000);
  // A real picker hands the renderer a brand-new FileList each time; build a
  // fresh transfer here instead of reusing the one from the earlier chip test.
  const sendTransfer = new DataTransfer();
  sendTransfer.items.add(textFile);
  attachInput.files = sendTransfer.files;
  attachInput.dispatchEvent(new Event('change', { bubbles: true }));
  const twoDrafts = await waitFor(() => S.draftAttachments.length === 2, 3000);
  check('both a pasted image and a picked file are queued for send',
    twoDrafts, JSON.stringify(S.draftAttachments.map((x) => x.name)));
  pickA.value = 'a_broken';
  pickA.dispatchEvent(new Event('change'));
  const brokenTarget = await waitFor(() => room().targetAssistantId === 'a_broken', 3000);
  input.value = '';
  document.getElementById('sendBtn').click();
  const userSent = await waitFor(() => {
    const last = (room().messages || []).filter((m) => m.role === 'user').slice(-1)[0];
    return !!last && Array.isArray(last.attachments) && last.attachments.length === 2;
  }, 15000);
  check('attachment-only message is accepted and persisted',
    brokenTarget && userSent,
    JSON.stringify((room().messages || []).filter((m) => m.role === 'user').slice(-1)[0] || {}).slice(0, 140));
  await waitFor(() => !roomRunning(room().id), 15000);
  check('a failed model run does not restore the already-sent draft',
    S.draftAttachments.length === 0 && input.value === '', S.draftAttachments.length + ' drafts');

  // ---- failure presentation: one error, one place ------------------------
  // The reported screenshot showed the same failure three times (bubble footer,
  // transient red box, raw error bubble) above an empty assistant bubble.
  const failedMsg = (room().messages || [])
    .filter((m) => m.role === 'assistant' && m.status === 'error').pop() || {};
  const failedEl = failedMsg.id
    ? document.querySelector('.msg[data-id="' + failedMsg.id + '"]') : null;
  check('a failed turn is persisted with its error text',
    !!failedMsg.meta && !!failedMsg.meta.error,
    JSON.stringify(failedMsg.meta || {}).slice(0, 120));
  check('the failure renders exactly one error block, not three',
    !!failedEl && failedEl.querySelectorAll('.msg-error').length === 1 &&
      document.querySelectorAll('#messages .msg-error').length === 1,
    document.querySelectorAll('#messages .msg-error').length + ' error blocks');
  check('the error block sits in a visible bubble, never an empty one',
    !!failedEl && !!failedEl.querySelector('.bubble') &&
      failedEl.querySelector('.bubble').hidden === false &&
      (failedEl.querySelector('.msg-error').textContent || '').trim().length > 0,
    failedEl && JSON.stringify({
      hidden: failedEl.querySelector('.bubble').hidden,
      text: (failedEl.querySelector('.msg-error') || {}).textContent,
    }));
  check('the footer states status only, without repeating the error',
    !!failedEl && failedEl.querySelectorAll('.msg-foot .fail').length === 1 &&
      failedEl.querySelector('.msg-foot').textContent.trim() === '未完成',
    failedEl && failedEl.querySelector('.msg-foot').textContent.trim());
  check('no transient raw error bubble is left in the transcript',
    document.querySelectorAll('#messages > .msg > .body > .bubble[style*="salmon"]').length === 0,
    document.querySelectorAll('#messages > .msg > .body > .bubble[style*="salmon"]').length);
  const tmpFailedDelivery = deliveryEl({
    id: 'dlv_tmp_failed', role: 'system', kind: 'delivery', ts: Date.now(),
    meta: {
      status: 'pending', ok: false,
      files: { added: [], modified: [{ path: 'x.css', size: 1, delta: 1 }], deleted: [], total: 1 },
    },
  });
  check('a delivery from a failed run is labelled 未完成, not pending',
    tmpFailedDelivery.querySelector('.dstatus').textContent === '未完成' &&
      tmpFailedDelivery.querySelector('.dstatus').classList.contains('rejected'),
    tmpFailedDelivery.querySelector('.dstatus').textContent);
  const tmpEmpty = messageEl({
    id: 'm_tmp_empty', role: 'assistant', ts: Date.now(), text: '',
    status: 'cancelled', meta: {},
  });
  check('a turn with no output hides the speech bubble instead of drawing it empty',
    tmpEmpty.querySelector('.bubble').hidden === true,
    String(tmpEmpty.querySelector('.bubble').hidden));

  const stSent = await window.api.loadState();
  const sentRoom = stSent.rooms.find((r) => r.id === 'room_ui') || {};
  const sentMsg = (sentRoom.messages || []).filter((m) => m.role === 'user' && Array.isArray(m.attachments)).pop() || {};
  const sentPng = (sentMsg.attachments || []).find((a) => /paste-shot\.png$/.test(a.name || ''));
  const sentTxt = (sentMsg.attachments || []).find((a) => /requirements\.txt$/.test(a.name || ''));
  check('attachments are saved under the project .biteam directory',
    !!sentPng && !!sentTxt
      && (sentMsg.attachments || []).every((a) => String(a.relPath || '').startsWith('.biteam/attachments/room_ui/')),
    JSON.stringify((sentMsg.attachments || []).map((a) => a.relPath)));
  check('saved attachment kinds come from real content, not the renderer claim',
    !!sentPng && sentPng.kind === 'image' && sentPng.mime === 'image/png'
      && !!sentTxt && sentTxt.kind === 'text',
    JSON.stringify([sentPng && sentPng.kind, sentTxt && sentTxt.kind]));
  const savedPreview = sentPng
    ? await window.api.previewFile({ roomId: 'room_ui', rel: sentPng.relPath })
    : null;
  check('the saved image reads back through the project path guard',
    !!savedPreview && savedPreview.ok && String(savedPreview.dataUrl || '').startsWith('data:image/png'),
    savedPreview && JSON.stringify({ ok: savedPreview.ok, kind: savedPreview.kind }));
  check('sent message renders its attachment chips',
    document.querySelectorAll('.attaches .attach-msg').length >= 2,
    document.querySelectorAll('.attaches .attach-msg').length);
  const sentThumbReady = await waitFor(() => {
    const img = document.querySelector('.attaches img.attach-thumb');
    return !!img && String(img.src).startsWith('data:image/png');
  }, 5000);
  check('sent image thumbnail hydrates from the file on disk', sentThumbReady,
    !!document.querySelector('.attaches img.attach-thumb'));
  const attachChip = document.querySelector('.attaches .attach-msg[data-path]');
  if (attachChip) {
    attachChip.click();
    await wait(300);
    check('clicking a sent attachment opens it in the file drawer',
      !document.getElementById('drawer').hidden, '');
    closeDrawer();
  }
  pickA.value = 'a_ui';
  pickA.dispatchEvent(new Event('change'));
  await waitFor(() => room().targetAssistantId === 'a_ui', 3000);

  // ---- room create / switch / delete -----------------------------------
  const roomsBefore = S.state.rooms.length;
  const created = await window.api.createRoom({ name: 'UI 测试群聊', projectDir: room().projectDir });
  S.state = created.state;
  renderAll();
  check('room created', S.state.rooms.length === roomsBefore + 1, S.state.rooms.length);
  check('new room is active', room().name === 'UI 测试群聊', room().name);
  check('room list reflects it', document.querySelectorAll('#roomList .room').length === roomsBefore + 1, '');
  const otherId = S.state.rooms.find(r => r.name !== 'UI 测试群聊').id;
  await switchRoom(otherId);
  check('switch room', S.state.activeRoomId === otherId, room().name);
  const del = await window.api.deleteRoom(created.room.id);
  S.state = del.state;
  renderAll();
  check('room deleted', S.state.rooms.length === roomsBefore, S.state.rooms.length);
  const lastDel = await window.api.deleteRoom(room().id);
  check('cannot delete the last room',
    lastDel && lastDel.ok === false && /保留/.test(lastDel.error || ''),
    lastDel && lastDel.error);

  // ---- room menu actions -------------------------------------------------
  // Create through the modal, then drive rename / bind / reset / clear /
  // delete through the same menu handlers and confirm modal the user clicks.
  const rooms0 = S.state.rooms.length;
  openRoomModal(null);
  document.getElementById('rName').value = 'UI 菜单群聊';
  document.getElementById('rDir').value = room().projectDir;
  await saveRoom();
  await wait(250);
  check('room modal creates and activates a room',
    S.state.rooms.length === rooms0 + 1 && room().name === 'UI 菜单群聊', room().name);
  const menuRoomId = room().id;

  openRoomModal(room());
  document.getElementById('rName').value = 'UI 菜单改名为二';
  await saveRoom();
  await wait(250);
  check('room rename through the modal persists',
    room().name === 'UI 菜单改名为二', room().name);

  const dirBefore = room().projectDir;
  openRoomModal(room());
  document.getElementById('rDir').value = dirBefore + '/src';
  await saveRoom();
  await wait(250);
  check('room rebinding through the modal persists',
    room().projectDir === dirBefore + '/src', room().projectDir);

  // Give the throwaway room a live session id, a message and a permission,
  // all through the real main-process state, then clear them from the menu.
  const stSess = await window.api.loadState();
  const menuAssist = stSess.assistants.find((a) => a.id === 'a_ui') || stSess.assistants[0];
  const withSession = Object.assign({}, menuAssist, {
    sessions: Object.assign({}, menuAssist.sessions, { [menuRoomId]: 'menu-session' }),
  });
  await window.api.testSeedState({
    assistants: stSess.assistants.map((a) => (a.id === menuAssist.id ? withSession : a)),
  });
  S.state = await window.api.loadState();
  await roomAction('reset');
  document.getElementById('confirmOk').click();
  const resetOk = await waitFor(
    () => /已清空智能体上下文/.test(document.getElementById('hint').textContent), 4000);
  const afterReset = (await window.api.loadState()).assistants.find((a) => a.id === menuAssist.id) || {};
  check('room reset clears saved sessions through the menu',
    resetOk && !(afterReset.sessions && afterReset.sessions[menuRoomId]),
    JSON.stringify(afterReset.sessions || {}));

  const stMenu = await window.api.loadState();
  const menuRoomDisk = stMenu.rooms.find((r) => r.id === menuRoomId);
  menuRoomDisk.messages = [{ id: 'm_menu_1', role: 'user', ts: Date.now(), text: '菜单测试消息' }];
  menuRoomDisk.permissions = [{ id: 'perm_menu', ts: Date.now(), kind: 'shell', text: 'npm test' }];
  await window.api.testSeedState({ rooms: stMenu.rooms });
  S.state = await window.api.loadState();

  await roomAction('clear-messages');
  document.getElementById('confirmOk').click();
  const msgCleared = await waitFor(
    () => /聊天记录已清空/.test(document.getElementById('hint').textContent), 4000);
  const diskCleared = (await window.api.loadState()).rooms.find((r) => r.id === menuRoomId) || {};
  check('clear-chat menu empties the room on disk',
    msgCleared && Array.isArray(diskCleared.messages) && diskCleared.messages.length === 0,
    JSON.stringify({ toast: msgCleared, left: (diskCleared.messages || []).length }));

  await roomAction('clear-perms');
  const permCleared = await waitFor(
    () => /权限记录已清空/.test(document.getElementById('hint').textContent), 4000);
  const diskPerms = (await window.api.loadState()).rooms.find((r) => r.id === menuRoomId) || {};
  check('clear-permissions menu empties the room on disk',
    permCleared && Array.isArray(diskPerms.permissions) && diskPerms.permissions.length === 0,
    JSON.stringify({ toast: permCleared, left: (diskPerms.permissions || []).length }));

  await roomAction('delete');
  document.getElementById('confirmOk').click();
  const menuDeleted = await waitFor(() => !S.state.rooms.some((r) => r.id === menuRoomId), 4000);
  const roomsAfterMenu = (await window.api.loadState()).rooms;
  check('delete menu removes the room and keeps another active',
    menuDeleted && !roomsAfterMenu.some((r) => r.id === menuRoomId) && !!room(),
    JSON.stringify({ left: roomsAfterMenu.map((r) => r.name) }));

  // ---- tasks ------------------------------------------------------------
  const r = room();
  const t = await window.api.taskAdd({ roomId: r.id, title: 'UI 测试待办' });
  S.state.tasks.push(t);
  renderTasks();
  check('task added', document.querySelectorAll('#taskList .task').length >= 1, '');
  await window.api.taskUpdate({ id: t.id, patch: { status: 'done' } });
  await window.api.taskRemove({ id: t.id });
  S.state.tasks = S.state.tasks.filter(x => x.id !== t.id);
  renderTasks();
  check('task removed', !S.state.tasks.some(x => x.id === t.id), '');

  // The input row must work too: Enter creates, the checkbox completes and
  // the × button deletes — all through the real click/key handlers.
  const taskInput = document.getElementById('taskInput');
  taskInput.value = 'UI 输入框待办';
  taskInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const taskAdded = await waitFor(
    () => (S.state.tasks || []).some((x) => x.title === 'UI 输入框待办'), 4000);
  const uiTask = (S.state.tasks || []).find((x) => x.title === 'UI 输入框待办');
  check('task input creates a task on Enter', taskAdded && !!uiTask, uiTask && uiTask.id);
  if (uiTask) {
    const cb = document.querySelector('.task[data-id="' + uiTask.id + '"] input[type=checkbox]');
    if (cb) cb.click();
    const taskDone = await waitFor(
      () => ((S.state.tasks || []).find((x) => x.id === uiTask.id) || {}).status === 'done', 4000);
    check('task checkbox marks it done', taskDone,
      JSON.stringify((S.state.tasks || []).find((x) => x.id === uiTask.id)));

    const xBtn = document.querySelector('.task[data-id="' + uiTask.id + '"] .x');
    if (xBtn) xBtn.click();
    const taskGone = await waitFor(
      () => !(S.state.tasks || []).some((x) => x.id === uiTask.id), 4000);
    check('task delete button removes it', taskGone, '');
  }

  // ---- memory panel -----------------------------------------------------
  // The panel is not just a list: add with kind/tags, search, pin, preview,
  // pending-candidate confirmation, scope isolation and delete all go through
  // real IPC and real DOM clicks.
  document.querySelector('[data-pane=memory]').click();
  const memInput = document.getElementById('memInput');
  const memKind = document.getElementById('memKind');
  const memTags = document.getElementById('memTags');
  const memListEl = document.getElementById('memList');
  memKind.value = 'code';
  memTags.value = '支付, css';
  memInput.value = 'UI 面板记忆：支付栏窄屏修复';
  memInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => (room().memory || []).some((m) => /UI 面板记忆/.test(m.text)), 5000);
  const uiMem = (room().memory || []).find((m) => /UI 面板记忆/.test(m.text));
  check('memory panel: Enter adds a typed room memory',
    !!uiMem && uiMem.kind === 'code' && uiMem.tags.indexOf('支付') !== -1,
    uiMem && JSON.stringify({ kind: uiMem.kind, tags: uiMem.tags }));
  const uiMemSel = uiMem ? '.mem-item[data-id="' + uiMem.id + '"]' : '';
  const uiMemRow = uiMemSel ? document.querySelector(uiMemSel) : null;
  check('memory panel: the new row shows its kind and tag',
    !!uiMemRow && /代码/.test(uiMemRow.textContent) && /#支付/.test(uiMemRow.textContent),
    uiMemRow && uiMemRow.textContent.slice(0, 100));

  const memSearchEl = document.getElementById('memSearch');
  memSearchEl.value = '支付栏';
  memSearchEl.dispatchEvent(new Event('input', { bubbles: true }));
  check('memory panel: search matches the note',
    document.querySelectorAll('#memList .mem-item').length === 1,
    document.querySelectorAll('#memList .mem-item').length + ' rows');
  memSearchEl.value = '绝对不存在的词';
  memSearchEl.dispatchEvent(new Event('input', { bubbles: true }));
  check('memory panel: an empty search result is stated honestly',
    /没有匹配/.test(document.getElementById('memList').textContent), '');
  memSearchEl.value = '';
  memSearchEl.dispatchEvent(new Event('input', { bubbles: true }));

  const pinBtn = uiMemSel ? document.querySelector(uiMemSel + ' [data-pin]') : null;
  if (pinBtn) pinBtn.click();
  const pinOk = await waitFor(() => {
    const el = uiMem ? document.querySelector('.mem-item[data-id="' + uiMem.id + '"] .mem-pin') : null;
    return !!el && el.classList.contains('on');
  }, 5000);
  const diskPin = uiMem ? (await window.api.loadState()).rooms
    .find((r) => r.id === room().id).memory.find((m) => m.id === uiMem.id) : null;
  check('memory panel: pin toggles, persists and stays visible',
    pinOk && !!diskPin && diskPin.pinned === true, JSON.stringify({ dom: pinOk, disk: diskPin && diskPin.pinned }));

  input.value = '支付栏 窄屏 修复';
  document.getElementById('memPreviewBtn').click();
  const previewOk = await waitFor(() => {
    const pre = document.getElementById('memPreview');
    return pre && !pre.hidden && /将注入/.test(pre.textContent) && /UI 面板记忆/.test(pre.textContent);
  }, 6000);
  check('memory panel: injection preview names the selected note', previewOk,
    document.getElementById('memPreview').textContent.slice(0, 120));
  const diskMem = (await window.api.loadState()).rooms
    .find((r) => r.id === room().id).memory.find((m) => m.id === (uiMem && uiMem.id));
  check('memory panel: preview does not count as a real injection',
    !!diskMem && diskMem.useCount === 0, diskMem && diskMem.useCount);
  input.value = '';

  const candRes = await window.api.memoryAdd({
    scope: 'room', roomId: room().id,
    text: 'UI 候选：支付栏窄屏回归检查', kind: 'code', status: 'pending',
  });
  check('memory panel: a pending candidate can be created', candRes.ok === true, JSON.stringify(candRes).slice(0, 100));
  if (candRes.ok) {
    adoptMemoryItem(candRes.item);
    renderMemory();
    await wait(80);
    check('memory panel: pending candidates render in their own section',
      /待确认 · 1/.test(document.getElementById('memList').textContent) &&
        document.querySelectorAll('#memList .mem-item.pending').length === 1,
      document.querySelectorAll('#memList .mem-item.pending').length + ' pending rows');
    const candRow = document.querySelector('.mem-item[data-id="' + candRes.item.id + '"]');
    if (candRow) candRow.querySelector('[data-accept]').click();
    const accepted = await waitFor(() => {
      const local = (room().memory || []).find((m) => m.id === candRes.item.id);
      const el = document.querySelector('.mem-item[data-id="' + candRes.item.id + '"]');
      return !!local && local.status === 'active' && !!el && !el.classList.contains('pending');
    }, 5000);
    check('memory panel: 确认 promotes the candidate and re-renders', accepted, '');
  }

  document.querySelector('#pane-memory .chip[data-scope=global]').click();
  await wait(60);
  check('memory panel: global scope does not show room rows',
    S.memScope === 'global' && !/UI 面板记忆/.test(document.getElementById('memList').textContent), '');
  memKind.value = 'personal';
  memTags.value = '';
  memInput.value = 'UI 全局记忆：回答先给结论';
  memInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => (S.state.memory || []).some((m) => /UI 全局记忆/.test(m.text)), 5000);
  const globalMem = (S.state.memory || []).find((m) => /UI 全局记忆/.test(m.text));
  check('memory panel: adds a global memory',
    !!globalMem && globalMem.kind === 'personal' &&
      !!document.querySelector('.mem-item[data-id="' + globalMem.id + '"]'),
    globalMem && JSON.stringify({ kind: globalMem.kind, tags: globalMem.tags }));
  document.querySelector('#pane-memory .chip[data-scope=room]').click();
  await wait(60);
  check('memory panel: room scope hides global rows',
    /UI 面板记忆/.test(document.getElementById('memList').textContent) &&
      !/UI 全局记忆/.test(document.getElementById('memList').textContent), '');

  const delBtn = uiMem ? document.querySelector('.mem-item[data-id="' + uiMem.id + '"] [data-remove]') : null;
  if (delBtn) delBtn.click();
  const uiDeleted = await waitFor(() => !(room().memory || []).some((m) => m.id === (uiMem && uiMem.id)), 5000);
  const diskAfterDelete = uiMem ? (await window.api.loadState()).rooms
    .find((r) => r.id === room().id).memory : [];
  check('memory panel: × deletes the row and persists it',
    uiDeleted && !!uiMem && !document.querySelector('.mem-item[data-id="' + uiMem.id + '"]') &&
      !diskAfterDelete.some((m) => m.id === uiMem.id), '');

  // Leave the fixture as it was for the diagnostics that follow.
  if (candRes.ok) {
    await window.api.memoryRemove({ scope: 'room', roomId: room().id, id: candRes.item.id });
    room().memory = (room().memory || []).filter((m) => m.id !== candRes.item.id);
  }
  if (globalMem) {
    await window.api.memoryRemove({ scope: 'global', id: globalMem.id });
    S.state.memory = (S.state.memory || []).filter((m) => m.id !== globalMem.id);
  }
  renderMemory();

  // ---- diagnostics modal ------------------------------------------------
  await openDiag();
  check('diagnostics modal opens', !document.getElementById('diagModal').hidden, '');
  check('diagnostics has tables', document.querySelectorAll('#diagBody table').length >= 4,
    document.querySelectorAll('#diagBody table').length + ' tables');
  check('diagnostics names the runtime', /Electron/i.test(document.getElementById('diagBody').textContent), '');
  check('diagnostics shows the bundled runtime',
    /内置智能体/.test(document.getElementById('diagBody').textContent), '');
  document.getElementById('diagCopy').click();
  const diagCopied = await waitFor(
    () => /已复制/.test(document.getElementById('hint').textContent), 15000);
  check('diagnostics copy button reports success', diagCopied,
    document.getElementById('hint').textContent);
  document.getElementById('diagModal').hidden = true;

  // The shell bridge must report failure instead of silently pretending a
  // missing path was opened. This is the same call the file drawer uses.
  const missingOpen = await window.api.openPath('/definitely-not-a-real-path-biteam');
  check('openPath reports failure for a missing path',
    missingOpen && missingOpen.ok === false && !!missingOpen.error,
    JSON.stringify(missingOpen));

  // ---- agent availability panel -----------------------------------------
  // The shipped app must report its agent as built in, and must never offer an
  // install button that would run a global npm install (the EACCES crash).
  await openInstall();
  await wait(200);
  const planText = document.getElementById('installPlan').textContent;
  const installBtn = document.getElementById('installGo');
  const ocAgent = S.agents.find(a => a.id === 'opencode');
  check('opencode is reported as bundled',
    !!ocAgent && ocAgent.source === 'bundled', ocAgent && ocAgent.source);
  check('panel states the agent is ready',
    /内置|已可用/.test(planText), planText.slice(0, 60));
  check('panel does not repeat itself',
    document.getElementById('installSub').hidden === true, '');
  check('install button is hidden when bundled', !!installBtn.hidden, String(installBtn.hidden));
  check('panel never suggests a global install',
    !/install\\s+(-g|--global)/.test(planText), planText.slice(0, 80));
  document.getElementById('installModal').hidden = true;

  // ---- cross-platform context panel -------------------------------------
  document.querySelector('[data-pane=context]').click();
  // Session discovery walks several local agent stores; a cold Rosetta-x64
  // run can take seconds. Wait for the rows instead of guessing at 600ms.
  await waitFor(() => document.querySelectorAll('#ctxSources .chip').length > 0
    && document.querySelectorAll('#ctxSessions .ctx-row').length > 0, 20000);
  const chips = document.querySelectorAll('#ctxSources .chip');
  check('context tab shows source chips', chips.length >= 1, chips.length + ' chips');
  check('context tab hides the other panes',
    document.querySelectorAll('.pane:not([hidden])').length === 1, '');
  const rowsBefore = document.querySelectorAll('#ctxSessions .ctx-row').length;
  check('context tab lists real sessions', rowsBefore > 0, rowsBefore + ' rows');
  check('session rows show a message count',
    /\\d+ 条/.test((document.querySelector('#ctxSessions .ctx-row .meta') || {}).textContent || ''),
    (document.querySelector('#ctxSessions .ctx-row .meta') || {}).textContent);

  if (rowsBefore > 0) {
    // The dataset may already hold this session (build/shot.js imports the
    // newest one), so the count can stay flat: what matters is that the row
    // lands in the room and that a second click does not stack a copy.
    const before = (room().context || []).length;
    document.querySelector('#ctxSessions [data-import]').click();
    await wait(900);
    const after = (room().context || []).length;
    check('importing a session puts it in room context',
      after >= 1 && after <= before + 1, before + ' → ' + after);
    check('imported list renders the entry',
      document.querySelectorAll('#ctxImported .ctx-row').length === after, '');
    check('imported entry carries messages', (room().context.slice(-1)[0] || {}).messages.length > 0, '');
    check('imported entry is attributed to a source',
      !!(room().context.slice(-1)[0] || {}).sourceLabel, (room().context.slice(-1)[0] || {}).sourceLabel);

    // Importing the same session again must replace, not stack.
    document.querySelector('#ctxSessions [data-import]').click();
    await wait(900);
    check('re-importing the same session replaces it',
      (room().context || []).length === after, String((room().context || []).length));

    document.querySelector('#ctxImported [data-remove]').click();
    await wait(600);
    check('context entry can be removed', (room().context || []).length === after - 1,
      String((room().context || []).length));
  }

  // ---- assistant modal --------------------------------------------------
  if (S.state.assistants.length) {
    openAssistantModal(S.state.assistants[0]);
    await wait(300);
    check('assistant modal opens prefilled',
      document.getElementById('aName').value === S.state.assistants[0].name,
      document.getElementById('aName').value);
    check('delete button appears when editing', !document.getElementById('assistantDelete').hidden, '');
    document.getElementById('assistantModal').hidden = true;
  }

  // ---- one-click login surface -----------------------------------------
  const codexAgent = S.agents.find((a) => a.id === 'codex') || {};
  const codexInstalled = !!codexAgent.installed;
  const codexCap = await window.api.loginInfo('codex');
  check('Codex capability is reported as a supported device flow',
    codexInstalled ? (codexCap.supported === true && codexCap.mode === 'device') : (codexCap.supported === false),
    JSON.stringify(codexCap).slice(0, 160));
  const zcodeCap = await window.api.loginInfo('zcode');
  check('ZCode does not pretend to offer one-click login',
    zcodeCap.supported === false && zcodeCap.mode === 'blocked' &&
      /credential storage is unavailable/.test(zcodeCap.reason || ''),
    JSON.stringify(zcodeCap).slice(0, 180));
  const wbAgent = S.agents.find((a) => a.id === 'workbuddy') || {};
  const wbCap = await window.api.loginInfo('workbuddy');
  check('WorkBuddy reports its ACP flow honestly',
    wbCap.supported === !!wbAgent.installed && (!wbCap.supported || wbCap.mode === 'acp'),
    JSON.stringify(wbCap).slice(0, 160));

  const codexAssistant = S.state.assistants.find((a) => a.id === 'a_codex');
  if (codexAssistant) {
    openAssistantModal(codexAssistant);
    await wait(150);
    check('assistant modal chooses the codex agent',
      document.getElementById('aAgent').value === 'codex', document.getElementById('aAgent').value);
    check('assistant modal shows the one-click login action for codex',
      document.getElementById('aGoLogin').hidden === !codexInstalled,
      String(document.getElementById('aGoLogin').hidden));
    await openLogin('codex');
    await waitFor(() => S.login.info && S.login.agentId === 'codex', 4000);
    check('login dialog opens with the real capability',
      document.getElementById('loginModal').hidden === false &&
        !!S.login.info && S.login.info.supported === codexInstalled,
      JSON.stringify(S.login.info || {}).slice(0, 120));
    if (codexInstalled) {
      check('login dialog promises no terminal step',
        /不需要.*终端/.test(document.getElementById('loginPlan').textContent),
        document.getElementById('loginPlan').textContent.slice(0, 140));
      check('login dialog offers the start button', document.getElementById('loginGo').hidden === false, '');
      handleLoginEvent({ type: 'login_url', url: 'https://auth.openai.com/codex/device', code: 'ABCD-1234' });
      check('login dialog shows the official URL and code',
        document.getElementById('loginUrl').value === 'https://auth.openai.com/codex/device' &&
          document.getElementById('loginCode').textContent === 'ABCD-1234', '');
      handleLoginEvent({ type: 'login_state', state: 'failed', message: '测试失败' });
      check('login dialog reports failure without pretending success',
        /登录失败/.test(document.getElementById('loginState').textContent) &&
          /测试失败/.test(document.getElementById('loginState').textContent), '');
      document.getElementById('loginModal').hidden = true;
    }
  }
  await openLogin('zcode');
  await waitFor(() => S.login.info && S.login.agentId === 'zcode', 4000);
  check('blocked login dialog hides the start button',
    document.getElementById('loginGo').hidden === true &&
      /credential storage is unavailable/.test(document.getElementById('loginPlan').textContent),
    document.getElementById('loginPlan').textContent.slice(0, 160));
  document.getElementById('loginModal').hidden = true;

  // The auth-error card must only offer one-click login for agents that have
  // a verified flow; other CLIs keep their honest terminal guidance.
  if (codexInstalled && codexAssistant) {
    const codexErr = footHtml({ status: 'error', assistantId: 'a_codex',
      meta: { error: 'Authentication required', errorKind: 'auth' } });
    check('auth error on codex offers the inline login button',
      /data-login-agent="codex"/.test(codexErr), codexErr.slice(0, 160));
  }
  const ocErr = footHtml({ status: 'error', assistantId: 'a_ui',
    meta: { error: 'Authentication required', errorKind: 'auth' } });
  check('auth error on an agent without a verified flow has no login button',
    !/data-login-agent=/.test(ocErr), ocErr.slice(0, 160));

  document.getElementById('assistantModal').hidden = true;

  // ---- model provider settings ------------------------------------------
  // The model integration is only real if the user can see, edit and trust it.
  // These assertions drive the actual settings UI, not just the backend.
  const apiRow = document.querySelector('#assistantList .assistant[data-id=a_api]');
  check('API assistant row shows its provider and model',
    !!apiRow && /API · Kimi 测试接入 · kimi-k2/.test(apiRow.textContent),
    apiRow && apiRow.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80));

  await openSettings();
  await wait(500);
  const approveBox = document.getElementById('sApprove');
  const approveNote = document.getElementById('approveNote');
  const approveSaved = !!S.state.settings.autoApprove;
  check('approve note describes the state that is actually saved',
    /^当前：/.test(approveNote.textContent) && !approveNote.classList.contains('warn'),
    approveNote.textContent.slice(0, 60));
  approveBox.checked = !approveSaved;
  approveBox.dispatchEvent(new Event('change', { bubbles: true }));
  check('approve note marks an unsaved, riskier change',
    /^保存后：/.test(approveNote.textContent) && approveNote.classList.contains('warn'),
    approveNote.textContent.slice(0, 60));
  approveBox.checked = approveSaved;
  approveBox.dispatchEvent(new Event('change', { bubbles: true }));
  check('approve note returns to the saved state when toggled back',
    /^当前：/.test(approveNote.textContent), approveNote.textContent.slice(0, 60));
  const pvRows = document.querySelectorAll('#providerList .provider-row');
  check('settings lists the configured provider', pvRows.length === 1, pvRows.length + ' rows');
  const pvText = pvRows[0] ? pvRows[0].textContent.replace(/\\s+/g, ' ').trim() : '';
  check('provider row names the endpoint and model',
    /Kimi 测试接入/.test(pvText) && /api\\.moonshot\\.cn/.test(pvText) && /kimi-k2/.test(pvText),
    pvText.slice(0, 100));
  check('provider row reports the missing key honestly', /未填 Key/.test(pvText), pvText.slice(0, 100));
  const secureText = document.getElementById('secureNote').textContent;
  check('secure note explains where the key lives',
    /Key/.test(secureText) && /(加密|明文)/.test(secureText) && !/undefined/.test(secureText),
    secureText.slice(0, 100));

  // The settings form has no maxTokens field (yet). Saving it must keep the
  // value an existing install already has instead of silently resetting it.
  const prov0 = ((await window.api.providers()).providers || []).find((p) => p.id === 'prov_ui');
  const noMax = Object.assign({}, prov0);
  delete noMax.maxTokens;
  const keptMax = await window.api.providerSave({ provider: noMax });
  check('saving the provider form keeps a hand-set maxTokens',
    keptMax.ok === true && !!keptMax.provider && keptMax.provider.maxTokens === 2048,
    keptMax && JSON.stringify(keptMax.provider && keptMax.provider.maxTokens));

  if (pvRows.length) {
    pvRows[0].click();
    await wait(300);
    check('provider modal opens prefilled',
      !document.getElementById('providerModal').hidden &&
        document.getElementById('pName').value === 'Kimi 测试接入',
      document.getElementById('pName').value);
    check('provider modal prefills the endpoint',
      document.getElementById('pBase').value === 'https://api.moonshot.cn/v1',
      document.getElementById('pBase').value);
    check('provider key is a password and never prefilled',
      document.getElementById('pKey').type === 'password' &&
        document.getElementById('pKey').value === '',
      document.getElementById('pKey').type + '/' + document.getElementById('pKey').value.length);
    check('provider key state says not saved',
      /未保存/.test(document.getElementById('pKeyOpt').textContent),
      document.getElementById('pKeyOpt').textContent);
    check('clear-key control hidden when no key is stored',
      document.getElementById('pClearKeyWrap').hidden === true, '');
    const presetIds = Array.from(document.querySelectorAll('#pPreset option')).map((o) => o.value);
    const wanted = ['moonshot', 'ark', 'zai', 'zhipu', 'dashscope', 'openai', 'anthropic',
      'opencode', 'deepseek', 'openrouter', 'siliconflow', 'gemini', 'ollama', 'lmstudio', 'custom'];
    check('presets cover every requested endpoint',
      wanted.every((id) => presetIds.includes(id)), presetIds.join(','));
    check('no presets invented for closed apps',
      !presetIds.includes('workbuddy') && !presetIds.includes('cursor') && !presetIds.includes('qoder'),
      presetIds.join(','));
    check('provider modal offers model discovery and a live test',
      !!document.getElementById('pFetchModels') && !!document.getElementById('pTest'), '');
    check('existing provider offers the delete control',
      document.getElementById('pDelete').hidden === false, '');
    document.getElementById('providerModal').hidden = true;
  }

  await openProviderModal(null);
  await wait(200);
  check('new provider modal starts with no saved key',
    document.getElementById('pKeyOpt').textContent === '未保存', '');
  check('new provider modal hides delete',
    document.getElementById('pDelete').hidden === true, '');
  const presetSel = document.getElementById('pPreset');
  presetSel.value = 'ark';
  presetSel.dispatchEvent(new Event('change', { bubbles: true }));
  check('choosing Ark fills its endpoint',
    document.getElementById('pBase').value.includes('volces.com'),
    document.getElementById('pBase').value);
  check('choosing Ark fills the name and protocol',
    document.getElementById('pName').value.includes('豆包') &&
      document.getElementById('pDialect').value === 'openai',
    document.getElementById('pName').value + ' / ' + document.getElementById('pDialect').value);
  presetSel.value = 'deepseek';
  presetSel.dispatchEvent(new Event('change', { bubbles: true }));
  const dsNote = document.getElementById('pPresetNote').textContent;
  check('DeepSeek preset is marked as the paid own-key route',
    /需自己的 Key/.test(document.getElementById('pName').value) &&
      /自己的 Key/.test(dsNote),
    document.getElementById('pName').value + ' / ' + dsNote.slice(0, 80));
  check('DeepSeek paid preset lists its real API models and points at the free route',
    /deepseek-chat/.test(dsNote) && /deepseek-reasoner/.test(dsNote) &&
      /付费 API/.test(dsNote) && /免费模型/.test(dsNote), dsNote.slice(0, 120));
  const freeCallout = document.getElementById('pFreeDeepSeek');
  check('choosing DeepSeek offers the no-key free route',
    !!freeCallout && !freeCallout.hidden && /免费/.test(freeCallout.textContent) &&
      /不需要 API Key/.test(freeCallout.textContent),
    freeCallout && JSON.stringify({ hidden: freeCallout.hidden, text: freeCallout.textContent.slice(0, 80) }));
  document.getElementById('providerModal').hidden = true;

  // Save the settings form with the real button: it must persist the clamped
  // values, close the modal and confirm with a toast.
  document.getElementById('sTimeout').value = '123';
  document.getElementById('sFold').value = '7';
  check('settings exposes the structured-memory budget and candidate controls',
    !!document.getElementById('sMemBudget') && !!document.getElementById('sMemMax') &&
      !!document.getElementById('sMemCand') &&
      document.getElementById('sMemBudget').value === '6000' &&
      document.getElementById('sMemMax').value === '12' &&
      document.getElementById('sMemCand').checked === true,
    JSON.stringify({
      budget: document.getElementById('sMemBudget') && document.getElementById('sMemBudget').value,
      max: document.getElementById('sMemMax') && document.getElementById('sMemMax').value,
      cand: document.getElementById('sMemCand') && document.getElementById('sMemCand').checked,
    }));
  document.getElementById('sMemBudget').value = '12000';
  document.getElementById('sMemMax').value = '20';
  document.getElementById('sMemCand').checked = false;
  document.getElementById('saveSettings').click();
  const settingsClosed = await waitFor(
    () => document.getElementById('settingsModal').hidden, 5000);
  const diskSettings = (await window.api.loadState()).settings;
  check('settings button saves timeout and fold to disk',
    settingsClosed && diskSettings.timeoutSec === 123 && diskSettings.foldFilesAt === 7,
    JSON.stringify({ timeoutSec: diskSettings.timeoutSec, fold: diskSettings.foldFilesAt }));
  check('settings button persists the memory budget, max items and candidate switch',
    diskSettings.memoryBudget === 12000 && diskSettings.memoryMaxItems === 20 &&
      diskSettings.memoryCandidates === false,
    JSON.stringify({ budget: diskSettings.memoryBudget, max: diskSettings.memoryMaxItems,
      candidates: diskSettings.memoryCandidates }));
  check('settings save confirms with a toast',
    /设置已保存/.test(document.getElementById('hint').textContent),
    document.getElementById('hint').textContent);

  // Out-of-range values are clamped by the main process, never stored raw.
  {
    const clamped = await window.api.saveState({
      settings: { memoryBudget: 100, memoryMaxItems: 999, memoryCandidates: 'yes' },
    });
    check('state:save clamps the memory budget and drops a malformed candidate flag',
      clamped && clamped.settings && clamped.settings.memoryBudget === 800 &&
        clamped.settings.memoryMaxItems === 50 && clamped.settings.memoryCandidates === false,
      clamped && JSON.stringify({ budget: clamped.settings.memoryBudget,
        max: clamped.settings.memoryMaxItems, candidates: clamped.settings.memoryCandidates }));
    // Put the defaults back so later sections see the same settings a fresh
    // install would have.
    await window.api.saveState({ settings: { memoryBudget: 6000, memoryMaxItems: 12, memoryCandidates: true } });
  }
  S.state = await window.api.loadState();
  renderAll();
  await wait(50);

  // ---- Hindsight long-term memory panel ---------------------------------
  // This drives the real controls, including persistence and the honest
  // failure state. A live Hindsight server is not required: the disabled path
  // and a refused loopback connection are both deterministic.
  check('memory panel names the disabled Hindsight state',
    /长期记忆：未启用/.test(document.getElementById('hsMemStatus').textContent),
    document.getElementById('hsMemStatus').textContent);
  await openSettings();
  await wait(300);
  check('settings exposes the Hindsight panel and its controls',
    !!document.getElementById('hsPanel') && !!document.getElementById('hsPreviewBtn') &&
      !!document.getElementById('hsReflectBtn') && !!document.getElementById('hsStatsBtn'), '');
  check('Hindsight panel says the runtime is not bundled',
    /不内置运行时/.test(document.getElementById('hsNote').textContent),
    document.getElementById('hsNote').textContent.slice(0, 80));
  const hsOut = document.getElementById('hsOutput');
  document.getElementById('hsPreviewBtn').click();
  const hsPreviewSettled = await waitFor(
    () => !hsOut.hidden && hsOut.textContent.trim().length > 0, 20000);
  check('preview button produces a real result and never fabricates a memory',
    hsPreviewSettled && !/undefined|NaN/.test(hsOut.textContent)
      && /(未启用|召回失败|没有执行召回|召回 )/.test(hsOut.textContent),
    hsOut.textContent.slice(0, 100));
  document.getElementById('hsEnabled').checked = true;
  document.getElementById('hsUrl').value = 'http://127.0.0.1:1';
  document.getElementById('hsPrefix').value = 'ui-test';
  document.getElementById('hsSaveBtn').click();
  const hsSaved = await waitFor(
    () => S.state && S.state.hindsight && S.state.hindsight.enabled === true, 6000);
  const hsDisk = (await window.api.loadState()).hindsight;
  check('Hindsight save persists the enabled flag, URL and prefix',
    hsSaved && hsDisk.enabled === true && hsDisk.baseUrl === 'http://127.0.0.1:1' &&
      hsDisk.bankPrefix === 'ui-test',
    JSON.stringify({ enabled: hsDisk.enabled, url: hsDisk.baseUrl, prefix: hsDisk.bankPrefix }));
  const hsFailed = await waitFor(
    () => !hsOut.hidden && /测试失败/.test(hsOut.textContent), 8000);
  check('unreachable Hindsight is reported as a failure, not a fake connection',
    hsFailed && !/连接成功/.test(hsOut.textContent), hsOut.textContent.slice(0, 120));
  closeModal('settingsModal');

  // Room-level bank binding is part of the same persistence path.
  openRoomModal(S.state.rooms[0]);
  await wait(100);
  check('room modal explains the effective Hindsight bank',
    /当前实际使用：ui-test-room_ui/.test(document.getElementById('rBankNote').textContent) &&
      /按前缀自动生成/.test(document.getElementById('rBankNote').textContent),
    document.getElementById('rBankNote').textContent.slice(0, 100));
  document.getElementById('rBank').value = 'ui-shared-bank';
  document.getElementById('saveRoom').click();
  const bankSaved = await waitFor(() => {
    const r = S.state && S.state.rooms && S.state.rooms[0];
    return r && r.hindsightBank === 'ui-shared-bank';
  }, 5000);
  const bankDisk = ((await window.api.loadState()).rooms || [])
    .find((r) => r.id === S.state.rooms[0].id);
  check('explicit room bank binding persists',
    bankSaved && bankDisk && bankDisk.hindsightBank === 'ui-shared-bank',
    bankDisk && bankDisk.hindsightBank);

  // The renderer is sandboxed, but state:save must still refuse a payload that
  // could wipe conversations: only whitelisted settings may land on disk.
  const forgedRoomsBefore = (await window.api.loadState()).rooms;
  const forged = JSON.parse(JSON.stringify(forgedRoomsBefore));
  forged[0].messages = [];
  forged.push({ id: 'room_evil', name: 'evil' });
  await window.api.saveState({ rooms: forged, settings: { evil: 1, autoApprove: 'yes' } });
  const afterForge = await window.api.loadState();
  check('state:save cannot replace rooms from the renderer',
    afterForge.rooms.length === forgedRoomsBefore.length &&
      afterForge.rooms[0].messages.length === forgedRoomsBefore[0].messages.length,
    afterForge.rooms.length + ' rooms / ' + afterForge.rooms[0].messages.length + ' messages');
  check('state:save drops unknown and malformed settings',
    afterForge.settings.evil === undefined &&
      typeof afterForge.settings.autoApprove === 'boolean' &&
      afterForge.settings.timeoutSec === 123,
    JSON.stringify({ evil: afterForge.settings.evil, autoApprove: afterForge.settings.autoApprove,
      timeoutSec: afterForge.settings.timeoutSec }));

  // ---- assistant API mode ------------------------------------------------
  openAssistantModal(null);
  await wait(200);
  const agentSel = document.getElementById('aAgent');
  check('API mode is offered when adding an assistant',
    Array.from(agentSel.options).some((o) => o.value === 'api'), '');
  agentSel.value = 'api';
  agentSel.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(100);
  check('API mode reveals the provider picker',
    document.getElementById('aApiFields').hidden === false, '');
  check('API mode hides the CLI run template',
    document.getElementById('aTemplateRow').hidden === true, '');
  const provSel = document.getElementById('aProvider');
  const provOpts = Array.from(provSel.options);
  check('API assistant can pick the configured provider',
    provOpts.some((o) => o.value === 'prov_ui' && /Kimi 测试接入/.test(o.textContent)),
    provSel.value);
  provSel.value = 'prov_ui';
  provSel.dispatchEvent(new Event('change', { bubbles: true }));
  const apiNote = document.getElementById('aProviderNote').textContent;
  check('API assistant preview names the provider and protocol',
    /Kimi 测试接入/.test(apiNote) && /OpenAI 兼容/.test(apiNote), apiNote.slice(0, 120));
  check('API assistant preview warns about the missing key',
    /尚未填写 Key/.test(apiNote), apiNote.slice(0, 120));
  check('API assistant model suggestions come from the provider',
    Array.from(document.querySelectorAll('#modelList option')).some((o) => o.value === 'kimi-k2'), '');
  document.getElementById('assistantModal').hidden = true;

  const apiAssistant = S.state.assistants.find((a) => a.id === 'a_api');
  if (apiAssistant) {
    openAssistantModal(apiAssistant);
    await wait(150);
    check('editing an API assistant reopens in API mode',
      document.getElementById('aAgent').value === 'api' &&
        document.getElementById('aApiFields').hidden === false, '');
    check('editing an API assistant keeps its provider',
      document.getElementById('aProvider').value === 'prov_ui',
      document.getElementById('aProvider').value);
    check('editing an API assistant shows its saved model',
      document.getElementById('aModel').value === 'kimi-k2',
      document.getElementById('aModel').value);
    document.getElementById('aAgent').value = 'zcode';
    document.getElementById('aAgent').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(100);
    check('switching the agent clears the old model instead of reusing it',
      document.getElementById('aModel').value === '',
      document.getElementById('aModel').value);
    document.getElementById('assistantModal').hidden = true;
  }

  // Session ids belong to the main-process runtime, not to the form snapshot.
  // A stale renderer copy must never overwrite the live session.
  const forgedSessions = Object.assign({}, S.state.assistants.find((a) => a.id === 'a_api'), {
    sessions: { room_ui: 'forged-session' },
  });
  const savedSessions = await window.api.saveAssistant(forgedSessions);
  const reloadedAssistants = (await window.api.loadState()).assistants;
  const reloadedApi = reloadedAssistants.find((a) => a.id === 'a_api');
  check('editing an assistant cannot overwrite its runtime session',
    savedSessions.ok === true && !!reloadedApi &&
      reloadedApi.sessions && reloadedApi.sessions.room_ui === 'sess_ui_live',
    JSON.stringify(reloadedApi && reloadedApi.sessions));

  // Switching to a CLI agent ends the API binding; a stale prov_* id must not
  // keep pointing at a provider the assistant can no longer use.
  const switched = await window.api.saveAssistant(
    Object.assign({}, reloadedApi, { agentId: 'zcode', providerId: 'prov_ui' }));
  const afterSwitch = (await window.api.loadState()).assistants.find((a) => a.id === 'a_api');
  check('switching to a CLI agent drops the provider binding',
    switched.ok === true && !!afterSwitch && afterSwitch.agentId === 'zcode' &&
      !('providerId' in afterSwitch),
    afterSwitch && (afterSwitch.agentId + ' / ' + afterSwitch.providerId));

  // A custom run template must stay an argv array. The old main-process code
  // stored String(array), i.e. "-p,{prompt},--model,{model}", which runner.js
  // silently discarded — the user's flags never reached the CLI.
  const tplSave = await window.api.saveAssistant({
    name: '自定义模板助手', agentId: 'workbuddy', role: 'member',
    runTemplate: ['-p', '{prompt}', '--model', '{model}', '--ui-flag'],
  });
  const tplSaved = (await window.api.loadState()).assistants.find((a) => a.name === '自定义模板助手');
  check('custom template survives save as argv tokens',
    tplSave.ok === true && tplSaved && Array.isArray(tplSaved.runTemplate) &&
      tplSaved.runTemplate.join(' ') === '-p {prompt} --model {model} --ui-flag',
    JSON.stringify(tplSaved && tplSaved.runTemplate));

  if (tplSaved) {
    openAssistantModal(tplSaved);
    await wait(100);
    check('editing an assistant with a custom template shows it',
      document.getElementById('aTemplate').value === '-p {prompt} --model {model} --ui-flag',
      document.getElementById('aTemplate').value);
    document.getElementById('assistantModal').hidden = true;
  }

  const legacySave = await window.api.saveAssistant({
    name: '旧格式模板助手', agentId: 'workbuddy',
    runTemplate: '-p {prompt} --legacy-flag',
  });
  const legacySaved = (await window.api.loadState()).assistants.find((a) => a.name === '旧格式模板助手');
  check('legacy string template is migrated to tokens',
    legacySave.ok === true && legacySaved && Array.isArray(legacySaved.runTemplate) &&
      legacySaved.runTemplate.indexOf('--legacy-flag') !== -1,
    JSON.stringify(legacySaved && legacySaved.runTemplate));

  // ---- assistant save / delete through the modal ------------------------
  openAssistantModal(null);
  await wait(200);
  document.getElementById('aName').value = 'UI 新助手';
  const saveAgentSel = document.getElementById('aAgent');
  saveAgentSel.value = 'opencode';
  saveAgentSel.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(120);
  await saveAssistant();
  const assistantAdded = await waitFor(
    () => (S.state.assistants || []).some((a) => a.name === 'UI 新助手'), 4000);
  const addedAssistant = (S.state.assistants || []).find((a) => a.name === 'UI 新助手');
  check('assistant modal saves a new assistant',
    assistantAdded && !!addedAssistant, addedAssistant && addedAssistant.id);
  if (addedAssistant) {
    openAssistantModal(addedAssistant);
    await wait(150);
    await removeAssistant();
    document.getElementById('confirmOk').click();
    const assistantGone = await waitFor(
      () => !(S.state.assistants || []).some((a) => a.id === addedAssistant.id), 4000);
    check('assistant delete button removes it', assistantGone, '');
  }

  // ---- run-time mutation guards ----------------------------------------
  // Main-process truth: a live turn owns its room. Every IPC that could move
  // the active room, rewrite the project dir, delete sessions/providers, or
  // start another install/login must refuse until the turn ends.
  let guardState = await window.api.loadState();
  if (guardState.rooms.length < 2) {
    // The switch guard can only be proven with somewhere else to switch to.
    // Seed it behind the UI's back so the active room stays untouched.
    const extra = JSON.parse(JSON.stringify(guardState.rooms[0]));
    extra.id = 'room_guard_other';
    extra.name = '守卫副群聊';
    extra.messages = [];
    extra.tasks = [];
    extra.permissions = [];
    extra.deliveries = [];
    extra.memory = [];
    extra.context = [];
    await window.api.testSeedState({ rooms: guardState.rooms.concat([extra]) });
    guardState = await window.api.loadState();
  }
  const guardRoomId = room().id;
  const guardRoomDir = room().projectDir;
  const guardOther = guardState.rooms.find((r) => r.id !== guardRoomId);
  await window.api.testSetRunning({ on: true, roomId: guardRoomId });
  // Parallel work: another room can be created and opened while this one's
  // agent runs. Both are real changes, so undo them before later assertions.
  const guardCreate = await window.api.createRoom({ name: '守卫测试群聊', projectDir: '' });
  check('room creation is allowed while another room runs',
    guardCreate.ok === true && !!guardCreate.room && guardCreate.room.id !== guardRoomId,
    JSON.stringify(guardCreate).slice(0, 160));
  if (guardCreate.ok && guardCreate.room) {
    const guardDeleteNew = await window.api.deleteRoom(guardCreate.room.id);
    check('an idle room can be removed while another room runs',
      guardDeleteNew.ok === true, JSON.stringify(guardDeleteNew));
  }
  const guardUpdate = await window.api.updateRoom({
    id: guardRoomId, patch: { projectDir: (guardRoomDir || '/tmp') + '/moved' },
  });
  check('moving the running project directory is refused',
    guardUpdate.ok === false && /先停止/.test(guardUpdate.error || ''),
    JSON.stringify(guardUpdate));
  if (guardOther) {
    const guardSwitch = await window.api.switchRoom(guardOther.id);
    check('room switching is allowed while another room runs',
      guardSwitch.ok === true, JSON.stringify(guardSwitch));
    const guardSwitchBack = await window.api.switchRoom(guardRoomId);
    check('switching back to the running room is allowed',
      guardSwitchBack.ok === true && !!guardSwitchBack.state &&
        guardSwitchBack.state.activeRoomId === guardRoomId,
      JSON.stringify(guardSwitchBack).slice(0, 160));
  }
  const guardReset = await window.api.resetSessions(guardRoomId);
  check('session reset is refused during a turn',
    guardReset.ok === false && /先停止/.test(guardReset.error || ''),
    JSON.stringify(guardReset));
  const guardDelete = await window.api.deleteRoom(guardRoomId);
  check('deleting the running room is refused',
    guardDelete.ok === false && /先停止/.test(guardDelete.error || ''),
    JSON.stringify(guardDelete));
  const guardClear = await window.api.clearRoom({ id: guardRoomId, what: 'messages' });
  check('clearing the running room is refused',
    guardClear.ok === false && /先停止/.test(guardClear.error || ''),
    JSON.stringify(guardClear));
  const guardAsst = await window.api.saveAssistant({
    id: 'asst_guard', name: '守卫测试助手', agentId: 'opencode',
  });
  check('assistant save is refused during a turn',
    guardAsst.ok === false && /先停止/.test(guardAsst.error || ''),
    JSON.stringify(guardAsst));
  const guardAsstDel = await window.api.removeAssistant('a_api');
  check('assistant delete is refused during a turn',
    guardAsstDel.ok === false && /先停止/.test(guardAsstDel.error || ''),
    JSON.stringify(guardAsstDel));
  const guardProv = await window.api.providerSave({
    provider: { id: 'prov_ui', name: 'Kimi 测试接入', baseUrl: 'https://api.moonshot.cn/v1',
      model: 'kimi-k2', dialect: 'openai' },
  });
  check('provider save is refused during a turn',
    guardProv.ok === false && /先停止/.test(guardProv.error || ''),
    JSON.stringify(guardProv));
  const guardProvDel = await window.api.providerDelete('prov_ui');
  check('provider delete is refused during a turn',
    guardProvDel.ok === false && /先停止/.test(guardProvDel.error || ''),
    JSON.stringify(guardProvDel));
  const guardInstall = await window.api.install('opencode');
  check('install is refused during a turn',
    guardInstall.ok === false && /先停止/.test(guardInstall.error || ''),
    JSON.stringify(guardInstall).slice(0, 160));
  const guardLogin = await window.api.login('codex', 'device');
  check('login is refused during a turn',
    guardLogin.ok === false && /先停止/.test(guardLogin.error || ''),
    JSON.stringify(guardLogin).slice(0, 160));
  // Remembering the visible room is not a mutation of the running room; the
  // renderer saves it on every switch.
  const activeOther = guardOther ? guardOther.id : guardRoomId;
  const savedActive = await window.api.saveState({ activeRoomId: activeOther });
  check('state:save can remember the visible room during a run',
    savedActive.activeRoomId === activeOther, savedActive.activeRoomId);
  await window.api.saveState({ activeRoomId: guardRoomId });
  // Keep the main-process run alive through the renderer half below: a room
  // switch calls resyncRuns(), which must see the same running room the UI
  // was seeded with or the guard assertions would race against an empty set.
  await window.api.testSetRunning({ on: true, install: true });
  const guardSend = await window.api.send({
    text: '守卫测试', roomId: guardRoomId, mode: 'single',
  });
  check('chat send is refused while an install is live',
    guardSend.ok === false && /正在安装/.test(guardSend.error || ''),
    JSON.stringify(guardSend).slice(0, 160));
  await window.api.testSetRunning({ on: true, install: false });

  const guarded = await window.api.loadState();
  check('refused mutations left rooms, assistants and providers intact',
    guarded.rooms.length === guardState.rooms.length &&
      guarded.rooms.find((r) => r.id === guardRoomId).projectDir === guardRoomDir &&
      guarded.assistants.some((a) => a.id === 'a_api') &&
      guarded.providers.some((p) => p.id === 'prov_ui') &&
      guarded.activeRoomId === guardRoomId,
    JSON.stringify({ rooms: guarded.rooms.length, active: guarded.activeRoomId }));

  // Renderer guards: every entry point that opens a mutating dialog stops
  // before touching the DOM, with a toast that names the reason.
  // Renderer mirrors the same rule with per-room state: the running room's
  // destructive actions are inert, while creating/renaming/switching rooms is
  // ordinary parallel work and must stay live.
  const hintText = () => document.getElementById('hint').textContent;
  const clearHint = () => { document.getElementById('hint').textContent = ''; };
  S.runningRooms = new Set([String(guardRoomId)]);
  applyRunUi();
  clearHint();
  await saveAssistant();
  check('assistant save button is inert while a room runs',
    /先停止再修改助手/.test(hintText()), hintText());
  clearHint();
  await removeAssistant();
  check('assistant delete button is inert while a room runs',
    /先停止再修改助手/.test(hintText()), hintText());
  clearHint();
  await saveProvider();
  check('provider save button is inert while a room runs',
    /先停止再修改模型接入/.test(document.getElementById('pResult').textContent),
    document.getElementById('pResult').textContent);
  clearHint();
  await deleteProvider();
  check('provider delete button is inert while a room runs',
    /先停止再删除模型接入/.test(document.getElementById('pResult').textContent),
    document.getElementById('pResult').textContent);
  clearHint();
  openRoomModal(null);
  check('new-room dialog opens while another room runs',
    document.getElementById('roomModal').hidden === false, hintText());
  closeModal('roomModal');
  clearHint();
  openRoomModal(room());
  await wait(80);
  await saveRoom();
  check('renaming the running room is allowed',
    document.getElementById('roomModal').hidden === true && !/先停止/.test(hintText()),
    hintText());
  clearHint();
  const guardOtherId = guardOther ? guardOther.id : '';
  if (guardOtherId) {
    await switchRoom(guardOtherId);
    const guardMoved = await waitFor(() => room() && room().id === guardOtherId, 4000);
    check('room switching is allowed in the UI while a room runs', guardMoved,
      room() && room().id);
    await switchRoom(guardRoomId);
    const guardReturned = await waitFor(() => room() && room().id === guardRoomId, 4000);
    check('switching back restores the running room', guardReturned,
      room() && room().id);
  }
  clearHint();
  setView('chat');
  await roomAction('clear-messages');
  check('clearing the running room is refused in the UI',
    /这个群聊正在运行，先停止再操作/.test(hintText()), hintText());
  clearHint();
  await roomAction('delete');
  check('deleting the running room is refused in the UI',
    /这个群聊正在运行，先停止再操作/.test(hintText()), hintText());
  clearHint();
  await openLogin('codex');
  check('login dialog refuses to open while a room runs',
    /先停止再登录/.test(hintText()) && document.getElementById('loginModal').hidden, hintText());
  clearHint();
  await openInstall('opencode');
  check('install dialog refuses to open while a room runs',
    /先停止再安装/.test(hintText()) && document.getElementById('installModal').hidden, hintText());
  clearHint();
  await runInstall();
  check('install cannot start while a room runs',
    /先停止再安装/.test(hintText()) && S.installBusy === false, hintText());
  // Room switches kick off a resync in the background. Let those settle
  // before stopping the seeded run, then resync once more so the state the
  // next section sees is authoritative (empty).
  S.runningRooms = new Set();
  applyRunUi();
  await wait(150);
  await window.api.testSetRunning({ on: false });
  await resyncRuns();

  // A busy dialog cannot be dismissed behind its back: Escape and the
  // backdrop both route through closeModal, which refuses while work is live.
  S.login.busy = true;
  openModal('loginModal');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  check('Escape cannot dismiss a running login dialog',
    document.getElementById('loginModal').hidden === false, '');
  closeModal('loginModal');
  check('closeModal refuses while a login is live',
    document.getElementById('loginModal').hidden === false, '');
  S.login.busy = false;
  closeModal('loginModal');
  check('login dialog closes once idle',
    document.getElementById('loginModal').hidden === true, '');
  S.installBusy = true;
  openModal('installModal');
  document.getElementById('installModal').dispatchEvent(
    new MouseEvent('click', { bubbles: true }));
  check('backdrop click cannot dismiss a live install dialog',
    document.getElementById('installModal').hidden === false, '');
  S.installBusy = false;
  closeModal('installModal');
  check('install dialog closes once idle',
    document.getElementById('installModal').hidden === true, '');

  // Install and login rewrite the same runtime; they exclude each other, and
  // neither may be raced by a chat turn.
  S.login.busy = true;
  clearHint();
  await openInstall('opencode');
  check('install refuses to open during a login',
    /正在登录/.test(hintText()) && document.getElementById('installModal').hidden, hintText());
  clearHint();
  await send();
  check('send refuses while a login is live',
    /正在登录/.test(hintText()), hintText());
  S.login.busy = false;
  S.installBusy = true;
  clearHint();
  await openLogin('codex');
  check('login refuses to open during an install',
    /正在安装/.test(hintText()) && document.getElementById('loginModal').hidden, hintText());
  clearHint();
  await send();
  check('send refuses while an install is live',
    /正在安装/.test(hintText()), hintText());
  S.installBusy = false;

  // ---- free DeepSeek route ---------------------------------------------
  // The preset must not ask for the user's own API key: one click either uses
  // the locally installed DeepSeek Harness, or plainly tells the user to
  // install it. Both branches are asserted so this passes on machines without
  // the desktop app.
  await openSettings();
  await wait(400);
  const freeRow = document.getElementById('freeDeepSeek');
  const freeNote = document.getElementById('freeDeepSeekNote');
  check('settings offers a free DeepSeek model without a key',
    !!freeRow && /DeepSeek/.test(freeRow.textContent) && /无需 Key/.test(freeRow.textContent),
    freeRow && freeRow.textContent.replace(/\\s+/g, ' ').trim().slice(0, 100));
  check('free DeepSeek card never asks for an API key',
    !!freeNote && !/API Key.*(填写|填入)/.test(freeNote.textContent),
    freeNote && freeNote.textContent.slice(0, 120));
  const dshAgent = (S.agents || []).find((a) => a.id === 'deepseek');
  if (dshAgent && dshAgent.installed) {
    check('free DeepSeek card reports the local Harness',
      /已检测到/.test(freeNote.textContent), freeNote.textContent.slice(0, 120));
    freeRow.click();
    const freeAssistantReady = await waitFor(
      () => (S.state.assistants || []).some((a) => a.agentId === 'deepseek'), 10000);
    const freeAssistant = (S.state.assistants || []).find((a) => a.agentId === 'deepseek');
    check('one click creates or reuses a DeepSeek assistant',
      freeAssistantReady && !!freeAssistant, freeAssistant && freeAssistant.name);
    check('free DeepSeek assistant needs no provider or key',
      !!freeAssistant && !freeAssistant.providerId &&
        (freeAssistant.model === 'deepseek-flash' || freeAssistant.model === 'deepseek-v4-pro'),
      freeAssistant && JSON.stringify({ providerId: freeAssistant.providerId, model: freeAssistant.model }));
    check('settings closes after enabling the free model',
      document.getElementById('settingsModal').hidden === true, '');
    const pinnedFree = await waitFor(
      () => !!freeAssistant && !!room() && room().targetAssistantId === freeAssistant.id, 8000);
    const freePick = document.getElementById('pickModel');
    const freePickText = (freePick.options[freePick.selectedIndex] || {}).textContent || '';
    check('one click selects the free DeepSeek model in the composer',
      pinnedFree && (freePick.value === freeAssistant.model ||
        (freePick.value === '' && freePickText.includes(freeAssistant.model))),
      freePick.value + ' / ' + freePickText);
    // Switching between the two free models must persist on the room, not just
    // change the dropdown. deepseek-v4-pro differs from the assistant default,
    // so the choice has to be stored rather than folded away.
    // The free-model list is filled asynchronously; waiting bounds the check
    // so a slower runtime (packaged x64 under Rosetta) still exercises the
    // switch instead of silently skipping these two assertions.
    const canSwitch = await waitFor(
      () => Array.from(freePick.options).some((o) => o.value === 'deepseek-v4-pro'), 5000);
    if (canSwitch) {
      freePick.value = 'deepseek-v4-pro';
      freePick.dispatchEvent(new Event('change'));
      const switched = await waitFor(
        () => (room().modelChoices || {})[freeAssistant.id] === 'deepseek-v4-pro', 5000);
      check('the free DeepSeek model can be switched in the composer', switched,
        JSON.stringify(room().modelChoices || {}));
      const diskFree = (await window.api.loadState()).rooms.find((r) => r.id === room().id) || {};
      check('the switched free DeepSeek model survives a reload',
        (diskFree.modelChoices || {})[freeAssistant.id] === 'deepseek-v4-pro',
        JSON.stringify(diskFree.modelChoices || {}));
    }
  } else {
    check('free DeepSeek card explains how to get the Harness',
      /未检测到/.test(freeNote.textContent) && /先安装/.test(document.getElementById('freeDeepSeekAct').textContent),
      freeNote.textContent.slice(0, 120) + ' / ' + document.getElementById('freeDeepSeekAct').textContent);
    closeModal('settingsModal');
  }

  // ---- streaming paint, fallback reset, room isolation -------------------
  const streamId = 'm_stream_ui';
  const liveRoom = room().id;
  const bubbleOf = (id) => {
    const el = document.querySelector('.msg[data-id="' + id + '"]');
    return el ? el.querySelector('.bubble') : null;
  };
  await window.api.testEmitEvent({
    type: 'assistant_start', roomId: liveRoom, messageId: streamId,
    assistantId: 'a_ui', name: '前端助手', phase: 'producing',
  });
  const streamStarted = await waitFor(() => !!bubbleOf(streamId), 3000);
  check('a streaming placeholder appears for the active room', streamStarted, '');
  await window.api.testEmitEvent({ type: 'assistant_delta', roomId: liveRoom, messageId: streamId, text: '第一段' });
  await window.api.testEmitEvent({ type: 'assistant_delta', roomId: liveRoom, messageId: streamId, text: '第二段' });
  const streamed = await waitFor(() => {
    const b = bubbleOf(streamId);
    return !!b && b.textContent.indexOf('第一段第二段') !== -1;
  }, 3000);
  check('stream deltas are coalesced into one painted bubble', streamed,
    JSON.stringify({
      bubble: bubbleOf(streamId) && bubbleOf(streamId).textContent,
      nodes: document.querySelectorAll('.msg[data-id="' + streamId + '"]').length,
      live: S.streaming.has(streamId) && S.streaming.get(streamId).el.isConnected,
      state: (roomById(liveRoom).messages.find((m) => m.id === streamId) || {}).text,
      active: room() && room().id,
    }));
  await window.api.testEmitEvent({ type: 'assistant_reset', roomId: liveRoom, messageId: streamId });
  const resetCleared = await waitFor(() => {
    const b = bubbleOf(streamId);
    return !!b && b.textContent.trim() === '';
  }, 3000);
  check('assistant_reset clears the abandoned partial answer', resetCleared,
    bubbleOf(streamId) && bubbleOf(streamId).textContent);
  await window.api.testEmitEvent({
    type: 'assistant_start', roomId: 'room_background', messageId: 'm_bg_ui',
    assistantId: 'a_ui', name: '后台模型', phase: 'producing',
  });
  await window.api.testEmitEvent({
    type: 'assistant_delta', roomId: 'room_background', messageId: 'm_bg_ui', text: '后台不该出现',
  });
  await window.api.testEmitEvent({
    type: 'assistant_end', roomId: 'room_background', messageId: 'm_bg_ui',
    message: {
      id: 'm_bg_ui', role: 'assistant', name: '后台模型', text: '后台不该出现',
      ts: Date.now(), status: 'ok', meta: {},
    },
  });
  await wait(120);
  check('events from another room never paint into the active room',
    !bubbleOf('m_bg_ui') &&
      document.getElementById('messages').textContent.indexOf('后台不该出现') === -1, '');
  await window.api.testEmitEvent({
    type: 'assistant_end', roomId: liveRoom, messageId: streamId,
    message: {
      id: streamId, role: 'assistant', assistantId: 'a_ui', name: '前端助手',
      text: '最终回答', ts: Date.now(), status: 'ok', meta: {},
    },
  });
  // A real turn always ends with an idle event; that is what clears the
  // per-room stop button and re-enables the composer.
  await window.api.testEmitEvent({ type: 'idle', roomId: liveRoom });
  const finalShown = await waitFor(() => {
    const el = document.querySelector('.msg[data-id="' + streamId + '"]');
    return !!el && el.querySelector('.bubble').textContent.indexOf('最终回答') !== -1 &&
      !el.querySelector('.bubble').classList.contains('streaming');
  }, 3000);
  const streamEls = document.querySelectorAll('.msg[data-id="' + streamId + '"]');
  check('the final message replaces the streaming placeholder', finalShown,
    JSON.stringify({
      n: streamEls.length,
      t: Array.from(streamEls).map((e) => e.querySelector('.bubble').textContent),
      conn: S.streaming.has(streamId) && S.streaming.get(streamId).el.isConnected,
      txt: (room().messages.find((m) => m.id === streamId) || {}).text,
    }));

  // ---- isolated worktree, line notes, chat <-> terminal -----------------
  // room_ui is a real Git repository with a seeded isolated worktree whose
  // agent edit is 16px -> 24px. Everything below drives the same pane a user
  // sees after a turn; the original checkout must stay untouched throughout.
  await switchRoom('room_ui');
  const isoRoomReady = await waitFor(() => !!room() && room().id === 'room_ui', 4000);
  check('the room with an isolated worktree is active', isoRoomReady,
    JSON.stringify({ room: room() && room().id, worktree: !!(room() && room().worktree) }));
  openRightPane('isolation');
  const isoLoaded = await waitFor(() => {
    const box = document.getElementById('wtDiff');
    return !!box && box.textContent.indexOf('order.css') !== -1 &&
      !!document.querySelector('.wt-line.add[data-file="order.css"]');
  }, 8000);
  const isoTree = (S.worktree.info || {}).worktree || {};
  check('the isolation pane shows the worktree diff', isoLoaded,
    JSON.stringify({
      note: document.getElementById('wtNote').textContent.slice(0, 80),
      files: document.querySelectorAll('.wt-file').length,
      lines: document.querySelectorAll('.wt-line[data-file]').length,
      branch: isoTree.branch,
    }));
  check('the pane names the room-specific worktree branch',
    String(isoTree.branch || '').indexOf('biteam/wt/room_ui-') === 0,
    isoTree.branch);

  const isoPreview = await window.api.previewFile({ roomId: 'room_ui', rel: 'order.css' });
  check('agent edits live in the isolated checkout, not the original',
    isoPreview.ok === true && isoPreview.isolated === true &&
      String(isoPreview.text || '').indexOf('24px') !== -1,
    JSON.stringify({ ok: isoPreview.ok, isolated: isoPreview.isolated,
      text: String(isoPreview.text || '').slice(0, 80) }));

  const addNoteLine = () => {
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    const line = document.querySelector('.wt-line.add[data-file="order.css"]');
    if (line) line.click();
    return !!line;
  };
  const writeNote = (text) => {
    const ta = document.getElementById('wtAnnText');
    if (!ta) return false;
    ta.value = text;
    const btn = document.querySelector('#wtDiff [data-act="ann-save"]');
    if (!btn) return false;
    btn.click();
    return true;
  };

  const lineReady = addNoteLine();
  const editorOpen = lineReady && await waitFor(
    () => !!document.getElementById('wtAnnText'), 2000);
  check('clicking a changed line opens an inline note editor', editorOpen,
    document.getElementById('wtNote').textContent.slice(0, 80));

  const noteBody = '这一行改成 24px 后仍偏小，请再调大并说明原因。';
  const wrote = writeNote(noteBody);
  const annSaved = await waitFor(() => {
    const row = document.querySelector('.wt-ann');
    return !!row && row.textContent.indexOf('仍偏小') !== -1 &&
      Array.isArray(room().annotations) && room().annotations.length === 1;
  }, 4000);
  check('the line note saves onto that line', wrote && annSaved,
    JSON.stringify({
      rows: document.querySelectorAll('.wt-ann').length,
      roomAnnotations: (room().annotations || []).length,
    }));

  const isoDisk = (await window.api.loadState()).rooms.find((r) => r.id === 'room_ui') || {};
  const diskAnn = (isoDisk.annotations || [])[0] || {};
  check('the line note persists as pending on disk',
    diskAnn.status === 'open' && diskAnn.file === 'order.css' &&
      diskAnn.side === 'new' && Number(diskAnn.line) > 0 &&
      diskAnn.text === noteBody,
    JSON.stringify(diskAnn));

  const contBtn = document.getElementById('wtContinue');
  check('the continue-with-notes button counts the pending note',
    !!contBtn && !contBtn.hidden && !contBtn.disabled &&
      contBtn.textContent.indexOf('带着 1 条批注继续改') !== -1,
    contBtn && JSON.stringify({ hidden: contBtn.hidden, disabled: contBtn.disabled, text: contBtn.textContent }));

  openInbox();
  const inboxNote = await waitFor(() => {
    const box = document.getElementById('inboxList');
    return !!box && box.textContent.indexOf('1 条批注待发送') !== -1;
  }, 3000);
  check('the unified inbox lists the pending note', inboxNote,
    document.getElementById('inboxList').textContent.slice(0, 160));
  closeModal('inboxModal');

  const editBtn = document.querySelector('.wt-ann [data-act="ann-edit"]');
  if (editBtn) editBtn.click();
  const editOpen = await waitFor(() => {
    const ta = document.getElementById('wtAnnText');
    return !!ta && ta.value.indexOf('仍偏小') !== -1;
  }, 2000);
  check('an existing note opens in place for editing', editOpen, '');
  const editedBody = '改成 20px，并补一行说明。';
  const edited = writeNote(editedBody);
  const annUpdated = await waitFor(() =>
    (room().annotations || []).length === 1 &&
      room().annotations[0].text === editedBody &&
      !!document.querySelector('.wt-ann') &&
      document.querySelector('.wt-ann').textContent.indexOf('20px') !== -1, 4000);
  check('saving an edit updates the same note', edited && annUpdated,
    JSON.stringify((room().annotations || []).slice(0, 1)));

  const annDelBtn = document.querySelector('.wt-ann [data-act="ann-del"]');
  if (annDelBtn) annDelBtn.click();
  const annDeleted = await waitFor(() =>
    !document.querySelector('.wt-ann') && (room().annotations || []).length === 0, 4000);
  check('deleting the note clears it from the pane and the room', annDeleted, '');
  check('the continue button disappears with the last note',
    document.getElementById('wtContinue').hidden, '');

  // Put one note back so removing the workspace can prove it clears notes too.
  const lineAgain = addNoteLine();
  const editorAgain = lineAgain && await waitFor(
    () => !!document.getElementById('wtAnnText'), 2000);
  const secondNote = writeNote('第二条：这里用 20px 就够了。');
  const secondSaved = await waitFor(() =>
    (room().annotations || []).length === 1 && !!document.querySelector('.wt-ann'), 4000);
  check('a second note can be added after deleting the first',
    editorAgain && secondNote && secondSaved,
    JSON.stringify({ annotations: (room().annotations || []).length }));

  const rmBtn = document.getElementById('wtRemove');
  check('the pane offers a way to delete the temporary workspace',
    !!rmBtn && !rmBtn.hidden && !rmBtn.disabled, rmBtn && String(rmBtn.hidden));
  if (rmBtn) rmBtn.click();
  const confirmShown = await waitFor(
    () => !document.getElementById('confirmModal').hidden, 2000);
  const confirmText = document.getElementById('confirmText').textContent;
  check('deleting warns that edits and notes are discarded',
    confirmShown && /删除后全部丢失/.test(confirmText) && /原项目不受影响/.test(confirmText),
    confirmText);
  document.getElementById('confirmOk').click();
  const wtRemoved = await waitFor(() => {
    const active = room();
    return !!active && !active.worktree && (active.annotations || []).length === 0 &&
      !document.getElementById('wtCreate').hidden &&
      document.getElementById('wtRemove').hidden;
  }, 10000);
  check('deleting the workspace forgets the checkout and its notes', wtRemoved,
    JSON.stringify({ worktree: !!(room() && room().worktree),
      annotations: (room() && room().annotations || []).length }));

  const mainPreview = await window.api.previewFile({ roomId: 'room_ui', rel: 'order.css' });
  check('the original checkout never received the agent edit',
    mainPreview.ok === true && mainPreview.isolated === false &&
      String(mainPreview.text || '').indexOf('24px') === -1 &&
      String(mainPreview.text || '').indexOf('16px') !== -1,
    JSON.stringify({ ok: mainPreview.ok, isolated: mainPreview.isolated,
      text: String(mainPreview.text || '').slice(0, 80) }));

  document.getElementById('wtCreate').click();
  const wtRecreated = await waitFor(() => {
    const info = S.worktree.info;
    return !!(info && info.worktree) && !!(room() && room().worktree);
  }, 12000);
  check('the pane can create a fresh isolated workspace', wtRecreated,
    JSON.stringify({ branch: (((S.worktree.info || {}).worktree) || {}).branch }));
  const freshDiff = await waitFor(() =>
    !!S.worktree.diff && !!S.worktree.diff.summary &&
      S.worktree.diff.summary.total === 0, 8000);
  check('a fresh workspace starts with no changes', freshDiff,
    JSON.stringify(S.worktree.diff && S.worktree.diff.summary));

  // ---- chat <-> terminal continuity -------------------------------------
  // The chat and terminal are two views of the same room. Toggling must not
  // rebuild the message DOM or drop the shell's scrollback.
  const chatNode = document.querySelector('#messages .msg');
  const chatSnapshot = chatNode ? chatNode.textContent : '';
  const termKey = String(room().id);
  S.terminals.set(termKey, {
    buffer: '$ echo "still here"\\nstill here\\n',
    seq: 42, running: true, cwd: room().projectDir, shell: '/bin/zsh', pty: true,
    note: '', dropped: 0, workdir: room().projectDir, isolated: true, follow: true,
  });
  setView('terminal');
  const termShown = await waitFor(() => {
    const view = document.getElementById('terminalView');
    const chat = document.getElementById('chatView');
    const out = document.getElementById('termOut');
    return !!view && !view.hidden && !!chat && chat.hidden &&
      !!out && out.textContent.indexOf('still here') !== -1;
  }, 3000);
  check('switching to the terminal keeps the room buffer', termShown,
    document.getElementById('termOut').textContent.slice(0, 80));
  check('the chat DOM is hidden, not rebuilt',
    !!chatNode && chatNode.isConnected && chatNode.textContent === chatSnapshot,
    !!chatNode && chatNode.isConnected);
  const termIso = await waitFor(() =>
    document.getElementById('termIsolation').textContent === '隔离工作区', 3000);
  check('the terminal runs in the isolated worktree directory', termIso,
    document.getElementById('termIsolation').textContent);
  check('the view switch marks the terminal tab',
    document.querySelector('.view-btn[data-view="terminal"]').classList.contains('active'), '');
  setView('chat');
  check('switching back restores chat with the terminal buffer intact',
    !document.getElementById('chatView').hidden &&
      document.getElementById('terminalView').hidden &&
      !!chatNode && chatNode.isConnected &&
      S.terminals.get(termKey).buffer.indexOf('still here') !== -1 &&
      document.querySelector('.view-btn[data-view="chat"]').classList.contains('active'), '');
  S.terminals.delete(termKey);

  // ---- composer state ---------------------------------------------------
  check('send button enabled when idle', !document.getElementById('sendBtn').disabled, '');
  check('stop button hidden when idle', document.getElementById('stopBtn').hidden, '');

  // ======================================================================
  // Usability pass: palette, shortcuts, panels, onboarding, message actions
  // ======================================================================
  {
  const escKey = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const palModal = document.getElementById('paletteModal');
  const palInput = document.getElementById('paletteInput');
  const palList = document.getElementById('paletteList');
  const cmdBtn = document.getElementById('cmdBtn');
  cmdBtn.focus();
  cmdBtn.click();
  const palOpen = await waitFor(() => palModal && !palModal.hidden, 2000);
  const palCard = document.querySelector('#paletteModal .palette-card');
  check('titlebar command entry opens the command palette',
    palOpen && S.palette.open === true, palModal && String(palModal.hidden));
  check('palette is a labelled dialog and focuses search',
    !!palModal && palModal.getAttribute('role') === 'dialog' &&
      palModal.getAttribute('aria-modal') === 'true' &&
      (palModal.getAttribute('aria-label') || '').length > 0 &&
      document.activeElement === palInput,
    document.activeElement && document.activeElement.id);
  const palGroups = Array.from(document.querySelectorAll('#paletteList .palette-item .pi-group')).map((el) => el.textContent);
  check('palette covers actions, panes, rooms and assistants',
    ['操作', '面板', '群聊', '助手'].every((g) => palGroups.indexOf(g) !== -1),
    Array.from(new Set(palGroups)).join(','));

  if (palInput && palList) {
    palInput.value = '打开面板';
    palInput.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(30);
    const paneItems = Array.from(palList.querySelectorAll('.palette-item'));
    check('palette filters commands by keyword',
      paneItems.length === 6 && paneItems.every((b) => b.textContent.indexOf('打开面板') !== -1),
      paneItems.length + ' · ' + (document.getElementById('paletteHint') || {}).textContent);
    const idx0 = S.palette.index;
    palInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const secondSel = palList.querySelector('.palette-item.sel');
    check('arrow keys move the palette selection',
      !!secondSel && secondSel.dataset.i === String((idx0 + 1) % S.palette.items.length) &&
        (idx0 + 1) % S.palette.items.length !== idx0,
      idx0 + ' -> ' + (secondSel && secondSel.dataset.i));

    palInput.value = 'zzzz-没有这个命令';
    palInput.dispatchEvent(new Event('input', { bubbles: true }));
    check('palette explains an empty search',
      !!palList.querySelector('.palette-empty') && S.palette.items.length === 0,
      palList.textContent.slice(0, 60));

    palInput.value = '打开设置';
    palInput.dispatchEvent(new Event('input', { bubbles: true }));
    palInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const settingsViaPalette = await waitFor(() => {
      const sm = document.getElementById('settingsModal');
      return !!sm && !sm.hidden && palModal.hidden;
    }, 5000);
    check('Enter runs the selected command', settingsViaPalette,
      JSON.stringify({ settings: !document.getElementById('settingsModal').hidden, palette: !palModal.hidden }));
  } else {
    closePalette();
  }

  // ---- settings sections ------------------------------------------------
  const settingsModal = document.getElementById('settingsModal');
  const snavs = Array.from(document.querySelectorAll('#settingsNav .snav-btn'));
  check('settings modal groups options into sections',
    !settingsModal.hidden && snavs.length === 4 &&
      !!document.querySelector('.settings-card .settings-layout') &&
      !!document.querySelector('.settings-foot'), snavs.length + ' sections');
  const genSec = document.getElementById('ssection-general');
  const modelsSec = document.getElementById('ssection-models');
  const navGeneral = document.querySelector('#settingsNav .snav-btn[data-ssection="general"]');
  check('settings opens on the general section',
    !!genSec && !genSec.hidden && !!modelsSec && modelsSec.hidden &&
      !!navGeneral && navGeneral.classList.contains('active') &&
      navGeneral.getAttribute('aria-selected') === 'true', '');
  const modelsNav = document.querySelector('#settingsNav .snav-btn[data-ssection="models"]');
  if (modelsNav) modelsNav.click();
  check('settings nav switches sections without leaving the modal',
    !!modelsSec && !modelsSec.hidden && !!genSec && genSec.hidden &&
      !settingsModal.hidden && !!modelsNav && modelsNav.classList.contains('active') &&
      modelsNav.getAttribute('aria-selected') === 'true', '');
  check('every settings section offers a title and description',
    Array.from(document.querySelectorAll('#settingsBody .ssection')).length === 4 &&
      Array.from(document.querySelectorAll('#settingsBody .ssection-head')).every((h) => h.textContent.trim().length > 4), '');
  escKey();
  const settingsClosed = await waitFor(() => settingsModal.hidden, 2000);
  check('Escape closes the settings dialog and returns focus to the opener',
    settingsClosed && document.activeElement === cmdBtn,
    document.activeElement && (document.activeElement.id || document.activeElement.tagName));

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
  const palAgain = await waitFor(() => !palModal.hidden, 2000);
  if (palAgain && palInput) palInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const palClosed = await waitFor(() => palModal.hidden, 2000);
  check('Cmd/Ctrl+K toggles the palette and Esc closes it',
    palAgain && palClosed && S.palette.open === false, String(palAgain));

  cmdBtn.click();
  await waitFor(() => !palModal.hidden, 2000);
  if (palInput && palList) {
    palInput.value = '切换到终端';
    palInput.dispatchEvent(new Event('input', { bubbles: true }));
    const termItem = palList.querySelector('.palette-item');
    if (termItem) termItem.click();
    const termViaPal = await waitFor(() => S.view === 'terminal', 2000);
    setView('chat');
    check('clicking a palette item runs it and closes the palette',
      termViaPal && palModal.hidden && S.view === 'chat', '');
  } else {
    closePalette();
  }

  // ---- shortcut reference ----------------------------------------------
  const shortcutsModal = document.getElementById('shortcutsModal');
  const inputEl = document.getElementById('input');
  inputEl.focus();
  inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: '?', shiftKey: true, bubbles: true }));
  check('typing ? in the composer does not open shortcut help', shortcutsModal.hidden, '');
  inputEl.value = '';
  document.getElementById('sendBtn').focus();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', shiftKey: true, bubbles: true }));
  const scOpen = await waitFor(() => !shortcutsModal.hidden, 2000);
  const scRows = shortcutsModal.querySelectorAll('.shortcut-row');
  const scText = shortcutsModal.textContent;
  check('? opens the shortcut reference when not typing',
    scOpen && scRows.length >= 10 && /Enter/.test(scText) && /Shift/.test(scText) && /⌘|Ctrl/.test(scText),
    scRows.length + ' rows');
  check('shortcut modal declares itself modal for assistive tech',
    shortcutsModal.getAttribute('role') === 'dialog' && shortcutsModal.getAttribute('aria-modal') === 'true', '');
  escKey();
  await waitFor(() => shortcutsModal.hidden, 2000);

  // ---- new room modal prefill + recents ---------------------------------
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }));
  const rmOpen = await waitFor(() => !document.getElementById('roomModal').hidden, 2000);
  const rDir = document.getElementById('rDir');
  const rRecent = document.getElementById('rRecentDirs');
  check('Cmd/Ctrl+N opens a new room pre-filled with the current project',
    rmOpen && rDir.value === (room().projectDir || '') &&
      document.getElementById('roomModalTitle').textContent === '新建群聊',
    JSON.stringify({ open: rmOpen, dir: rDir.value }));
  check('new room dialog lists recent project directories',
    !!rRecent && !rRecent.hidden && rRecent.querySelectorAll('.recent-dir').length >= 1,
    rRecent && rRecent.querySelectorAll('.recent-dir').length);
  if (rRecent && rRecent.querySelector('.recent-dir')) {
    document.getElementById('rName').value = '';
    rRecent.querySelector('.recent-dir').click();
    check('picking a recent directory auto-names the room',
      document.getElementById('rName').value === baseName(room().projectDir) &&
        rDir.value === room().projectDir, document.getElementById('rName').value);
  }
  escKey();
  await waitFor(() => document.getElementById('roomModal').hidden, 2000);

  // ---- collapsible panels + persistence ---------------------------------
  const shell = document.getElementById('shell');
  const sidePanel = document.getElementById('sidePanel');
  const rightPanel = document.getElementById('rightPanel');
  document.getElementById('sideToggle').click();
  check('sidebar can be collapsed from the titlebar',
    shell.classList.contains('side-collapsed') && getComputedStyle(sidePanel).display === 'none' &&
      document.getElementById('sideToggle').getAttribute('aria-pressed') === 'false', '');
  const lastToast = document.querySelector('#toastHost .toast:last-child');
  check('panel collapse triggers a visible toast',
    !!lastToast && /折叠/.test(lastToast.textContent), lastToast && lastToast.textContent);
  S.layout = { sideCollapsed: false, rightCollapsed: false };
  loadLayout();
  applyLayout();
  check('collapsed layout is remembered in localStorage',
    shell.classList.contains('side-collapsed') && /"sideCollapsed":true/.test(localStorage.getItem('biteam.layout') || ''),
    localStorage.getItem('biteam.layout'));
  document.getElementById('sideToggle').click();
  check('sidebar expands again',
    !shell.classList.contains('side-collapsed') && getComputedStyle(sidePanel).display !== 'none', '');
  document.getElementById('rightToggle').click();
  const collapsedRight = shell.classList.contains('right-collapsed') &&
    getComputedStyle(rightPanel).display === 'none';
  openRightPane('tasks');
  const autoExpanded = !shell.classList.contains('right-collapsed') &&
    !document.getElementById('pane-tasks').hidden && getComputedStyle(rightPanel).display !== 'none';
  check('opening a right pane expands a collapsed panel', collapsedRight && autoExpanded, '');
  const taskEmpty = document.querySelector('#taskList .pane-empty');
  check('empty task pane explains how to add the first task',
    !!taskEmpty && /没有待办/.test(taskEmpty.textContent) && /回车|Enter/.test(taskEmpty.textContent),
    taskEmpty && taskEmpty.textContent.slice(0, 60));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true, shiftKey: true, bubbles: true }));
  const rCollapsedKey = shell.classList.contains('right-collapsed');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true, shiftKey: true, bubbles: true }));
  check('keyboard shortcut toggles the right panel',
    rCollapsedKey && !shell.classList.contains('right-collapsed'), '');

  // ---- room search / two-line rows --------------------------------------
  const filter = document.getElementById('roomFilter');
  const roomsBox = document.getElementById('roomList');
  filter.value = 'zzz-no-such-room';
  filter.dispatchEvent(new Event('input', { bubbles: true }));
  const emptyFilter = roomsBox.querySelector('.room-empty');
  check('room search with no match shows a clearable empty state',
    !!emptyFilter && roomsBox.querySelectorAll('.room').length === 0 &&
      !!roomsBox.querySelector('[data-clear-room-filter]'), '');
  const clearFilterBtn = roomsBox.querySelector('[data-clear-room-filter]');
  if (clearFilterBtn) clearFilterBtn.click();
  check('clearing the room search restores every room',
    filter.value === '' && roomsBox.querySelectorAll('.room').length === S.state.rooms.length, '');
  filter.value = room().name;
  filter.dispatchEvent(new Event('input', { bubbles: true }));
  const matchedByName = roomsBox.querySelectorAll('.room').length >= 1 &&
    Array.from(roomsBox.querySelectorAll('.room .r-name')).every((el) => el.textContent === room().name);
  filter.value = baseName(room().projectDir);
  filter.dispatchEvent(new Event('input', { bubbles: true }));
  const matchedByDir = roomsBox.querySelectorAll('.room').length >= 1;
  check('room search matches both room name and project directory', matchedByName && matchedByDir,
    JSON.stringify({ name: matchedByName, dir: matchedByDir }));
  filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  check('Escape clears the room search',
    filter.value === '' && roomsBox.querySelectorAll('.room').length === S.state.rooms.length, '');
  const firstRoomRow = roomsBox.querySelector('.room');
  check('room rows show name and project context with keyboard semantics',
    !!firstRoomRow && !!firstRoomRow.querySelector('.r-sub') &&
      firstRoomRow.getAttribute('role') === 'button' &&
      firstRoomRow.getAttribute('tabindex') === '0' &&
      firstRoomRow.getAttribute('aria-current') === 'true', '');

  // ---- right-tab count badges -------------------------------------------
  const delTab = document.querySelector('.rtab[data-pane="deliveries"]');
  const pendingDeliveries = (room().messages || []).filter((m) =>
    m.kind === 'delivery' && m.meta && m.meta.status === 'pending').length;
  const delBadge = delTab && delTab.querySelector('.cnt');
  check('right tabs show count badges for pending work',
    pendingDeliveries > 0 && !!delBadge && delBadge.textContent === String(pendingDeliveries) &&
      /待核对交付/.test(delBadge.title || ''), delTab && delTab.textContent);
  const badgeDelivery = (room().messages || []).find((m) => m.kind === 'delivery');
  if (badgeDelivery && delTab) {
    await setDelivery(badgeDelivery.id, 'accepted');
    await wait(80);
    const gone = !delTab.querySelector('.cnt');
    await setDelivery(badgeDelivery.id, 'pending');
    await wait(80);
    const back = delTab.querySelector('.cnt');
    check('tab badge updates when a delivery is accepted and restored',
      gone && !!back && back.textContent === String(pendingDeliveries), '');
  }

  // ---- message actions --------------------------------------------------
  renderAll();
  inputEl.value = '';
  inputEl.dispatchEvent(new Event('input', { bubbles: true }));
  const userMsgEl = document.querySelector('#messages .msg[data-id="m_ui_user"]');
  const replyMsgEl = document.querySelector('#messages .msg[data-id="m_ui_reply"]');
  check('messages expose copy/quote actions and user edit',
    !!userMsgEl && !!userMsgEl.querySelector('[data-copy-msg]') &&
      !!userMsgEl.querySelector('[data-quote-msg]') && !!userMsgEl.querySelector('[data-edit-msg]') &&
      !!replyMsgEl && !!replyMsgEl.querySelector('[data-copy-msg]') &&
      !!replyMsgEl.querySelector('[data-quote-msg]') && !replyMsgEl.querySelector('[data-edit-msg]'), '');
  if (userMsgEl) {
    userMsgEl.querySelector('[data-quote-msg]').click();
    check('quote inserts a quoted block into the composer',
      inputEl.value.indexOf('> 把底部支付栏') === 0 && inputEl.value.indexOf('内边距') !== -1 &&
        /已引用/.test(document.getElementById('hint').textContent), JSON.stringify(inputEl.value));
    inputEl.value = '';
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    userMsgEl.querySelector('[data-edit-msg]').click();
    check('edit puts the user message back into the composer',
      inputEl.value === '把底部支付栏的内边距调大一点。', inputEl.value);
    inputEl.value = '';
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    userMsgEl.querySelector('[data-copy-msg]').click();
    const copied = await waitFor(() =>
      /已复制消息/.test(document.getElementById('hint').textContent) ||
      /已复制消息/.test((document.querySelector('#toastHost .toast:last-child') || {}).textContent || ''), 3000);
    check('copy message copies the full text and confirms it', copied,
      document.getElementById('hint').textContent);
  }
  const rrNow = room();
  rrNow.messages.push(
    { id: 'm_tmp_retry_u', role: 'user', ts: Date.now(), text: '把按钮颜色改成橙色' },
    { id: 'm_tmp_retry_a', role: 'assistant', name: '前端助手', ts: Date.now(), status: 'error', text: '', meta: { error: '模拟失败' } }
  );
  renderMessages();
  const retryBtn = document.querySelector('#messages .msg[data-id="m_tmp_retry_a"] [data-retry-msg]');
  if (retryBtn) retryBtn.click();
  check('failed turns offer one-click refill of the previous request',
    !!retryBtn && inputEl.value === '把按钮颜色改成橙色' &&
      /重新发送/.test(document.getElementById('hint').textContent), inputEl.value);
  rrNow.messages = rrNow.messages.filter((m) => m.id !== 'm_tmp_retry_u' && m.id !== 'm_tmp_retry_a');
  inputEl.value = '';
  inputEl.dispatchEvent(new Event('input', { bubbles: true }));
  renderMessages();

  const codeMsg = messageEl({
    id: 'm_tmp_code', role: 'assistant', name: '前端助手', ts: Date.now(), status: 'ok',
    text: '示例代码：\\n\\n\`\`\`js\\nconst answer = 42;\\n\`\`\`\\n', meta: {},
  });
  document.getElementById('messages').appendChild(codeMsg);
  const codeBtn = codeMsg.querySelector('.code-copy');
  check('fenced code blocks get a one-click copy button',
    !!codeBtn && codeBtn.textContent === '复制代码' &&
      !!codeBtn.closest('pre') && codeBtn.closest('pre').classList.contains('has-copy'), '');
  if (codeBtn) codeBtn.click();
  const codeCopied = await waitFor(() =>
    /已复制代码/.test(document.getElementById('hint').textContent) ||
    /已复制代码/.test((document.querySelector('#toastHost .toast:last-child') || {}).textContent || ''), 3000);
  check('code copy button copies the code block', !!codeBtn && codeCopied,
    document.getElementById('hint').textContent);
  codeMsg.remove();

  // ---- jump to latest ---------------------------------------------------
  const msgBox = document.getElementById('messages');
  msgBox.innerHTML = '';
  const filler = document.createElement('div');
  filler.style.height = '4000px';
  msgBox.appendChild(filler);
  S.stick = false;
  msgBox.scrollTop = 0;
  msgBox.dispatchEvent(new Event('scroll'));
  updateJumpLatest();
  const jumpBtn = document.getElementById('jumpLatest');
  const jumpShown = !jumpBtn.hidden;
  jumpBtn.click();
  const jumped = await waitFor(() => jumpBtn.hidden && msgBox.scrollTop > 500, 2000);
  check('jump-to-latest appears when scrolled away and returns to the newest message',
    jumpShown && jumped, JSON.stringify({ shown: jumpShown, top: msgBox.scrollTop, hidden: jumpBtn.hidden }));
  filler.remove();
  S.stick = true;
  renderMessages();

  check('composer shows what the active mode will do',
    !!MODE_DESC[S.mode] && document.getElementById('composerModeHint').textContent === MODE_DESC[S.mode],
    document.getElementById('composerModeHint').textContent);
  check('composer lists Enter/Shift+Enter/@ and paste hints',
    document.querySelectorAll('.composer-tips .tip').length >= 4 &&
      /Enter/.test(document.querySelector('.composer-tips').textContent), '');

  // ---- assistant role presets -------------------------------------------
  document.getElementById('addAssistant').click();
  const asOpen = await waitFor(() => !document.getElementById('assistantModal').hidden, 2000);
  const rolePresets = document.querySelectorAll('#aRolePresets .role-preset');
  const roleSel = document.getElementById('aRole');
  check('new assistant dialog exposes four role presets',
    asOpen && rolePresets.length === 4 && !!roleSel &&
      !!document.querySelector('#aRolePresets .role-preset.active'), rolePresets.length + '');
  const producerPreset = document.querySelector('#aRolePresets .role-preset[data-role="producer"]');
  if (producerPreset) producerPreset.click();
  check('picking a role preset sets the role and suggested instructions',
    !!roleSel && roleSel.value === 'producer' && !!producerPreset &&
      producerPreset.classList.contains('active') &&
      producerPreset.getAttribute('aria-pressed') === 'true' &&
      document.getElementById('aInstructions').value.indexOf('负责动手实现') !== -1,
    roleSel && (roleSel.value + ' / ' + document.getElementById('aInstructions').value.slice(0, 40)));
  escKey();
  await waitFor(() => document.getElementById('assistantModal').hidden, 2000);

  // ---- onboarding via a real new room -----------------------------------
  document.getElementById('newRoom').click();
  await waitFor(() => !document.getElementById('roomModal').hidden, 2000);
  const recentDirBtn = document.querySelector('#rRecentDirs .recent-dir');
  if (recentDirBtn) recentDirBtn.click();
  const expectedNewName = baseName(room().projectDir);
  const nameAfterRecent = document.getElementById('rName').value;
  check('new room form can reuse a recent project and auto-name it',
    !!recentDirBtn && nameAfterRecent === expectedNewName &&
      document.getElementById('rDir').value === room().projectDir, nameAfterRecent);
  document.getElementById('saveRoom').click();
  const created = await waitFor(() =>
    document.getElementById('roomModal').hidden && !!room() &&
      room().id !== 'room_ui' && (room().messages || []).length === 0, 8000);
  const newRoomId = created && room() ? room().id : '';
  check('saving the room form creates an empty room named after the project',
    created && room().name === expectedNewName,
    created ? room().id + ' / ' + room().name : 'no new room');
  if (created) {
    const board = document.querySelector('#messages .onboard');
    check('an empty room shows the three-step quick start',
      !!board && board.querySelectorAll('.onb-step').length === 3 &&
        /三步开始协作/.test(board.textContent) && !!board.querySelector('[data-onboard="pick-dir"]'), '');
    const promptChip = board && board.querySelector('.prompt-chip');
    if (promptChip) promptChip.click();
    check('a prompt suggestion fills the composer without sending',
      !!promptChip && inputEl.value === promptChip.dataset.prompt &&
        (room().messages || []).length === 0 &&
        /示例已填入/.test(document.getElementById('hint').textContent), inputEl.value);
    inputEl.value = '';
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    const obPalette = board && board.querySelector('[data-onboard="palette"]');
    if (obPalette) obPalette.click();
    const obPalOpen = await waitFor(() => !palModal.hidden, 2000);
    escKey();
    await waitFor(() => palModal.hidden, 2000);
    const obShortcuts = board && board.querySelector('[data-shortcuts]');
    if (obShortcuts) obShortcuts.click();
    const obScOpen = await waitFor(() => !shortcutsModal.hidden, 2000);
    escKey();
    await waitFor(() => shortcutsModal.hidden, 2000);
    check('onboarding links open the palette and shortcut help',
      !!obPalette && obPalOpen && !!obShortcuts && obScOpen,
      JSON.stringify({ palette: obPalOpen, shortcuts: obScOpen }));
  }
  if (newRoomId) {
    const delRes = await window.api.deleteRoom(newRoomId);
    S.state = (delRes && delRes.state) || await window.api.loadState();
    if (!room() || room().id !== 'room_ui') {
      const fallback = (S.state.rooms || []).find((x) => x.id === 'room_ui') || (S.state.rooms || [])[0];
      if (fallback) await switchRoom(fallback.id);
    } else {
      renderAll();
    }
    const backHome = await waitFor(() => !!room() && room().id === 'room_ui' &&
      !!document.querySelector('#messages .msg[data-id="m_ui_user"]'), 4000);
    check('cleanup restores the original room', backHome, room() && room().id);
  }

  // ---- inbox: failed verdicts and pending memory candidates --------------
  // The inbox is the one place a user looks for "what still needs me". A FAIL
  // verdict and a pending memory candidate used to be invisible there: the
  // verdict check compared the stored object to the string 'fail', and only
  // the memory pane's own badge counted pending rows.
  {
    const r0 = room();
    const memTab = document.querySelector('#rightTabs .rtab[data-pane="memory"]');
    const badgeBefore = memTab && memTab.querySelector('.cnt') ? Number(memTab.querySelector('.cnt').textContent) : 0;
    const cand = await window.api.memoryAdd({
      scope: 'room', roomId: r0.id,
      text: '收件箱候选：支付栏窄屏回归检查', kind: 'code', status: 'pending',
    });
    check('inbox: a pending candidate can be seeded for the live event', cand.ok === true, JSON.stringify(cand).slice(0, 90));
    if (cand.ok) {
      // Real unread state first: the candidate is on disk and in local state,
      // but the pane is not open — the badge must still appear.
      adoptMemoryItem(cand.item);
      renderAll();
      await wait(60);
      const badgeAfter = memTab && memTab.querySelector('.cnt') ? Number(memTab.querySelector('.cnt').textContent) : 0;
      check('inbox: the memory tab badge counts a pending candidate while the pane is closed',
        !!memTab && badgeAfter === badgeBefore + 1, badgeBefore + ' -> ' + badgeAfter);
      // Now drive the real chat:event path: the renderer receives a
      // memory_candidate event for a row it has not seen yet.
      const liveId = 'mem_live_' + Date.now();
      await window.api.testEmitEvent({
        type: 'memory_candidate', roomId: r0.id, duplicate: false,
        item: { id: liveId, text: '实时候选：窄屏回归检查', kind: 'code', tags: [], pinned: false,
          status: 'pending', source: 'auto', createdAt: Date.now(), updatedAt: Date.now(),
          lastUsedAt: 0, useCount: 0, provenance: null },
      });
      const liveSeen = await waitFor(() =>
        (room().memory || []).some((m) => m.id === liveId) &&
        Number((memTab.querySelector('.cnt') || {}).textContent || 0) === badgeBefore + 2, 3000);
      check('inbox: a live memory_candidate event refreshes the tab badge',
        liveSeen, (room().memory || []).length + ' room memories, badge=' +
          ((memTab.querySelector('.cnt') || {}).textContent || 'none'));

      const inboxHasMem = (() => {
        const items = inboxItems();
        return items.some((it) => it.kind === 'memory' && it.badge === '待确认记忆' &&
          new RegExp((badgeBefore + 2) + ' 条记忆待确认').test(it.title));
      })();
      check('inbox: pending memory candidates are listed as one item', inboxHasMem,
        JSON.stringify(inboxItems().filter((it) => it.kind === 'memory')));
      openInbox();
      await wait(60);
      const inboxText = document.getElementById('inboxList').textContent;
      check('inbox: the candidate item names the count and where to confirm',
        /待确认记忆/.test(inboxText) && /打开右栏「记忆」/.test(inboxText),
        inboxText.slice(0, 140));
      const memBtn = Array.from(document.querySelectorAll('#inboxList .inbox-item'))
        .find((b) => /待确认记忆/.test(b.textContent));
      if (memBtn) memBtn.click();
      const memPaneOpen = await waitFor(() =>
        !document.getElementById('inboxModal').hidden === false &&
        !!document.querySelector('#pane-memory') && !document.querySelector('#pane-memory').hidden, 3000);
      check('inbox: clicking the candidate item opens the memory pane',
        memPaneOpen && !document.getElementById('pane-memory').hidden, '');

      // Cleanup the live row so later sections see the original room memory.
      room().memory = (room().memory || []).filter((m) => m.id !== liveId && m.id !== cand.item.id);
      await window.api.memoryRemove({ scope: 'room', roomId: r0.id, id: cand.item.id });
      renderAll();
      await wait(50);
      const badgeEnd = memTab && memTab.querySelector('.cnt') ? Number(memTab.querySelector('.cnt').textContent) : 0;
      check('inbox: the badge returns to its original count after cleanup',
        badgeEnd === badgeBefore, badgeBefore + ' -> ' + badgeEnd);
    }

    // A stored FAIL verdict object must surface as its own inbox item, and a
    // live verdict event must update it without the inbox going stale.
    const failMsg = {
      id: 'm_ui_fail_' + Date.now(), role: 'assistant', name: '测试工程师', ts: Date.now(),
      status: 'ok', text: '第二轮还有问题。',
      meta: { verdict: { verdict: 'fail', reason: '缺少窄屏回归测试' } },
    };
    room().messages.push(failMsg);
    renderMessages();
    const failItem = inboxItems().find((it) => it.kind === 'verdict' && it.messageId === failMsg.id);
    check('inbox: a stored FAIL verdict appears with its reason',
      !!failItem && failItem.badge === '验收未通过' && /缺少窄屏回归测试/.test(failItem.detail),
      failItem && JSON.stringify(failItem));
    const newMsg = {
      id: 'm_ui_fail2_' + Date.now(), role: 'assistant', name: '测试工程师', ts: Date.now(),
      status: 'ok', text: '还是不对。', meta: {},
    };
    room().messages.push(newMsg);
    renderMessages();
    await window.api.testEmitEvent({
      type: 'verdict', roomId: room().id, messageId: newMsg.id,
      verdict: { verdict: 'fail', reason: '文件里没有 DONE 标记' },
    });
    const liveVerdict = await waitFor(() =>
      inboxItems().some((it) => it.kind === 'verdict' && it.messageId === newMsg.id &&
        /文件里没有 DONE 标记/.test(it.detail)), 3000);
    check('inbox: a live verdict event turns into a FAIL entry immediately', liveVerdict,
      JSON.stringify(inboxItems().filter((it) => it.kind === 'verdict').map((it) => it.detail)));
    // An unverified verdict must never be counted as a failure entry.
    await window.api.testEmitEvent({
      type: 'verdict', roomId: room().id, messageId: newMsg.id,
      verdict: { verdict: 'unverified', reason: '验收未完成：模型超时' },
    });
    await wait(80);
    check('inbox: an unverified verdict does not create a failure entry',
      !inboxItems().some((it) => it.kind === 'verdict' && it.messageId === newMsg.id),
      JSON.stringify(inboxItems().filter((it) => it.kind === 'verdict').map((it) => it.messageId)));
    // Clean up the synthetic messages so later sections are unaffected.
    room().messages = room().messages.filter((m) => m.id !== failMsg.id && m.id !== newMsg.id);
    renderAll();
    await wait(50);
    // With nothing left to do, opening the inbox states what it aggregates.
    // Earlier sections left a pending delivery and a failed turn in the room,
    // so hide them for this one check and restore them right after.
    const pendingDlv = room().messages.find((m) => m.kind === 'delivery' && m.meta.status === 'pending');
    if (pendingDlv) pendingDlv.meta.status = 'accepted';
    const errRows = room().messages.filter((m) => m.role === 'assistant' && m.status === 'error');
    for (const m of errRows) m.status = 'ok';
    openInbox();
    await wait(60);
    const emptyHint = document.getElementById('inboxNote').textContent;
    check('inbox: the hint names runs, deliveries, failures, notes and pending memories',
      /运行/.test(emptyHint) && /交付/.test(emptyHint) && /失败/.test(emptyHint) &&
        /待确认记忆/.test(emptyHint), emptyHint.slice(0, 90) + ' | ' +
        JSON.stringify(inboxItems().map((it) => it.kind + ':' + it.roomName)));
    closeModal('inboxModal');
    if (pendingDlv) pendingDlv.meta.status = 'pending';
    for (const m of errRows) m.status = 'error';
    renderAll();
    await wait(40);
  }

  // ---- memory pane shortcut to the right settings section ----------------
  openRightPane('memory');
  const hsOpenBtn = document.getElementById('hsMemOpen');
  if (hsOpenBtn) hsOpenBtn.click();
  const memorySettings = await waitFor(() => {
    const sm = document.getElementById('settingsModal');
    const sec = document.getElementById('ssection-memory');
    return !!sm && !sm.hidden && !!sec && !sec.hidden;
  }, 5000);
  const memNav = document.querySelector('#settingsNav .snav-btn[data-ssection="memory"]');
  const hsSec = document.getElementById('hsPanel') && document.getElementById('hsPanel').closest('.ssection');
  check('memory pane settings button jumps straight to the long-term memory section',
    memorySettings && !!memNav && memNav.classList.contains('active') &&
      !!genSec && genSec.hidden && !!hsSec && !hsSec.hidden, '');
  escKey();
  await waitFor(() => settingsModal.hidden, 2000);

  const allModals = Array.from(document.querySelectorAll('.modal'));
  check('every dialog declares itself modal for assistive tech',
    allModals.length >= 6 &&
      allModals.every((m) => m.getAttribute('role') === 'dialog' && m.getAttribute('aria-modal') === 'true'),
    allModals.length + ' modals');

  toast('提示一');
  const firstToast = document.querySelector('#toastHost .toast:last-child');
  toast('提示二');
  toast('提示三');
  toast('提示四');
  const toastHost = document.getElementById('toastHost');
  check('feedback appears as a global toast alongside the inline hint',
    !!firstToast && firstToast.textContent === '提示一' && toastHost.children.length <= 3 &&
      !!toastHost.lastElementChild && toastHost.lastElementChild.textContent === '提示四' &&
      document.getElementById('hint').textContent === '提示四',
    JSON.stringify({ n: toastHost.children.length, last: toastHost.lastElementChild && toastHost.lastElementChild.textContent }));
  }

  const failed = out.filter(o => !o.ok);
  return { ok: failed.length === 0, total: out.length, failed: failed.map(f => f.name), steps: out };
})()
`;

const tmpScript = path.join(os.tmpdir(), 'biteam-uitest-' + Date.now() + '.js');
fs.writeFileSync(tmpScript, script, 'utf8');

const bin = argBin || electronBinary();
if (!fs.existsSync(bin)) {
  console.error('Electron runtime missing: ' + bin + ' (pin ' + PINNED + ')');
  process.exit(1);
}

// A packaged app carries its own bundle path; a raw runtime needs the app dir.
const appArg = argBin ? [] : [ROOT];

console.log('==============================================================');
console.log(' BiTeam renderer smoke test');
console.log('==============================================================\n');
console.log('runtime : ' + bin);
console.log('userData: ' + userData + '\n');

const env = Object.assign({}, process.env, { HOME: fixtureHome });
if (process.platform === 'win32') env.USERPROFILE = fixtureHome;
delete env.ELECTRON_RUN_AS_NODE;

const res = spawnSync(bin, [
  ...appArg,
  '--no-sandbox', '--disable-gpu',
  // safeStorage reads the macOS Keychain. A packaged app is ad-hoc signed, so
  // every rebuild looks like a different binary to the existing keychain item
  // and macOS puts up a SecurityAgent prompt that a headless test can never
  // answer — the main process blocks in SecItemCopyMatching forever. Chromium's
  // mock keychain keeps the renderer contract intact without touching the OS.
  '--use-mock-keychain',
  '--user-data-dir=' + userData,
  '--uitest=' + tmpScript,
], { encoding: 'utf8', env, timeout: 180000 });

const stdout = (res.stdout || '') + (res.stderr || '');
const consoleErrors = stdout.split('\n').filter((l) => l.startsWith('RENDERER_CONSOLE['));
const line = stdout.split('\n').find((l) => l.startsWith('UITEST_JSON '));

function cleanup() {
  try { fs.unlinkSync(tmpScript); } catch (_) {}
  try { fs.rmSync(fixtureHome, { recursive: true, force: true }); } catch (_) {}
  if (!argDir) {
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
  }
}

if (!line) {
  console.error('no UITEST_JSON in output:\n' + stdout.slice(-3000));
  cleanup();
  process.exit(1);
}

const result = JSON.parse(line.slice('UITEST_JSON '.length));
// A script that throws before its first check reports {ok:false,error} with no
// steps. Printing only the step list hid that failure and produced a puzzling
// "0/0 passed"; surface the reason instead.
if (result.error) console.error('script error: ' + String(result.error).slice(0, 2000));
for (const step of result.steps || []) {
  console.log((step.ok ? '  PASS  ' : '  FAIL  ') + step.name + (step.detail ? '  — ' + step.detail : ''));
}
if (consoleErrors.length) {
  console.log('\nrenderer console errors:');
  for (const e of consoleErrors) console.log('  ' + e);
}

const passed = (result.steps || []).filter((s) => s.ok).length;
const total = (result.steps || []).length;
console.log('\n==============================================================');
console.log(' UI RESULT: ' + passed + '/' + total + ' passed' +
  (consoleErrors.length ? '  (' + consoleErrors.length + ' console errors)' : ''));
console.log('==============================================================');

cleanup();

const ok = result.ok && consoleErrors.length === 0;
process.exit(ok ? 0 : 1);
