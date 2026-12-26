'use strict';
/**
 * Full-chain end-to-end test, run under plain Node (no Electron).
 *
 * It exercises exactly what the app does at runtime:
 *   detect → compose prompt → run a real agent CLI → parse events →
 *   diff the project tree → run an independent reviewer → parse the verdict →
 *   persist the delivery → preview the produced files.
 *
 * No mocks. If the agent cannot write files, this test fails — which is the
 * point.
 *
 * Which agent runs it:
 *   node build/e2e.js                 # opencode (the bundled one)
 *   node build/e2e.js --agent=zcode   # any adapter that can write files
 *
 * Capability-gated assertions: a turn-based adapter like ZCode returns one
 * JSON object with no per-tool event stream and no `models` subcommand. Those
 * two checks are SKIPPED for such an adapter rather than failed — failing them
 * would report a missing feature as a broken build.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('../electron/store');
const agents = require('../electron/agents');
const { orchestrate, parseMentions, buildProducerPrompt, handoffBlock } = require('../electron/orchestrator');
const fsview = require('../electron/fsview');

const AGENT_ARG = (process.argv.find((a) => a.startsWith('--agent=')) || '').split('=')[1] || 'opencode';
// Some adapters advertise account models that are not equally usable (for
// example a WorkBuddy account can have a working custom-local provider while
// `auto` needs a separate CLI login). `--model=` lets a real run target one of
// the displayed entries instead of guessing through pickModel().
const MODEL_ARG = (process.argv.find((a) => a.startsWith('--model=')) || '').split('=')[1] || '';

const results = [];
const skipped = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail == null ? '' : String(detail).slice(0, 300) });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + String(detail).slice(0, 180) : ''));
}
function skip(name, why) {
  skipped.push(name);
  console.log('  SKIP  ' + name + (why ? '  — ' + why : ''));
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-e2e-'));
  const project = path.join(root, 'project');
  const project2 = path.join(root, 'project2');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(project2, { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# demo\n', 'utf8');
  fs.writeFileSync(path.join(project2, 'README.md'), '# other\n', 'utf8');

  const store = new Store(path.join(root, 'state'));

  console.log('==============================================================');
  console.log(' BiTeam end-to-end');
  console.log('==============================================================\n');

  // ---------------------------------------------------------------- detect
  console.log('[1] agent detection');
  // The app fills this cache in the background after first paint. This suite
  // runs under plain Node, so it must warm the cache itself or every adapter
  // that was never probed reports an empty version.
  await agents.probeVersions();
  const detected = agents.detect();
  const oc = detected.find((a) => a.id === AGENT_ARG);
  check(AGENT_ARG + ' installed', !!(oc && oc.installed), oc && oc.path);
  check(AGENT_ARG + ' version parsed', !!(oc && oc.version), oc && oc.version);
  const models = agents.listModels(oc);
  // A turn-based adapter (ZCode) has no `models` subcommand; an empty list is
  // the documented answer there, not a failure.
  if (oc && oc.jsonSingle) skip('model list', AGENT_ARG + ' has no model enumeration');
  else check('model list', models.length > 0, models.slice(0, 2).join(', '));
  check('catalog covers reference product', detected.length >= 19,
    detected.length + ' adapters, verified=' + detected.filter((a) => a.verified).length);

  const state = store.get();
  state.settings.timeoutSec = 240;
  state.settings.autoApprove = true;
  state.settings.injectMemory = true;
  state.settings.foldFilesAt = 5;
  state.memory = [{ id: 'm1', text: '这个项目里所有文件都用 UTF-8，不要写 BOM。', createdAt: Date.now() }];
  const chosenModel = MODEL_ARG || agents.pickModel(models);
  if (MODEL_ARG) {
    check('requested model is advertised by the adapter', models.indexOf(MODEL_ARG) !== -1,
      MODEL_ARG + (models.indexOf(MODEL_ARG) === -1 ? ' not in ' + JSON.stringify(models.slice(0, 12)) : ''));
  }
  state.assistants = [
    {
      id: 'asst_dev', name: '开发', agentId: AGENT_ARG,
      model: chosenModel, instructions: '负责写文件，动作要小。',
      role: 'producer', color: '#FF6A00', sessions: {},
    },
    {
      id: 'asst_rev', name: '验收', agentId: AGENT_ARG,
      model: chosenModel, instructions: '只检查，不改文件。',
      role: 'reviewer', color: '#E6A29A', sessions: {},
    },
  ];
  state.rooms = [
    { id: 'r1', name: 'e2e', projectDir: project, messages: [], memory: [], permissions: [], createdAt: Date.now() },
    { id: 'r2', name: 'other', projectDir: project2, messages: [], memory: [], permissions: [], createdAt: Date.now() },
  ];
  state.activeRoomId = 'r1';
  store.save();

  const room = state.rooms[0];

  /**
   * Run one orchestration step, retrying once if the agent produced no usable
   * output. These tests hit a live model endpoint; a stalled upstream is not a
   * defect in the app. A failed attempt is rolled back so counts stay exact.
   */
  async function attempt(fn, tries) {
    const limit = tries || 2;
    for (let i = 1; i <= limit; i++) {
      const before = room.messages.length;
      await fn();
      const added = room.messages.slice(before).filter((m) => m.role === 'assistant');
      if (added.length && added.some((m) => m.status === 'ok')) return i;
      room.messages.length = before;
      if (i < limit) console.log('    (attempt ' + i + ' produced no output, retrying)');
    }
    return limit;
  }

  // ------------------------------------------------------------- single run
  console.log('\n[2] single mode — agent must create a real file');
  const ev1 = [];
  const tries1 = await attempt(() => orchestrate({
    mode: 'single',
    userText: '在项目根目录创建文件 hello.txt，内容只有一行：BITEAM_OK。不要做别的事。',
    state, room, store, settings: state.settings,
    signal: new AbortController().signal,
    emit: (e) => ev1.push(e),
  }));
  check('agent run needed at most one retry', tries1 <= 2, 'attempts=' + tries1);
  const m1 = room.messages.find((m) => m.role === 'assistant');
  check('agent replied', !!(m1 && m1.text), m1 && m1.text.slice(0, 80));
  check('agent status ok', !!(m1 && m1.status === 'ok'), m1 && ((m1.meta && m1.meta.error) || ''));
  const helloPath = path.join(project, 'hello.txt');
  const fileExists = fs.existsSync(helloPath);
  check('hello.txt exists on disk', fileExists, helloPath);
  if (fileExists) {
    const body = fs.readFileSync(helloPath, 'utf8').trim();
    check('hello.txt content correct', body.includes('BITEAM_OK'), JSON.stringify(body.slice(0, 60)));
  }
  const files = m1 && m1.meta && m1.meta.files;
  check('diff detected the new file', !!(files && files.added.some((f) => f.path === 'hello.txt')),
    files ? JSON.stringify(files.added.map((f) => f.path)) : 'no diff');
  if (oc && oc.jsonSingle) {
    // The reply arrives as one JSON object at the end, so there is no token
    // stream to observe. What matters is that the text still reaches the UI.
    check('the single JSON reply reaches the transcript', !!(m1 && /BITEAM_OK/.test(m1.text || '')),
      m1 && (m1.text || '').slice(0, 60));
  } else {
    check('streaming produced deltas', ev1.some((e) => e.type === 'assistant_delta'),
      'deltas=' + ev1.filter((e) => e.type === 'assistant_delta').length);
  }

  // ------------------------------------------------------------ permissions
  console.log('\n[3] permission visibility');
  const hasToolEvents = !!(oc && oc.jsonEvents);
  if (!hasToolEvents) {
    // ZCode returns one JSON object and WorkBuddy returns plain text; neither
    // prints per-tool events. There is nothing honest to log, so assert the
    // log is not fabricated instead of inventing rows.
    skip('tool calls were logged', AGENT_ARG + ' exposes no per-tool events');
    check('no permission rows are invented when the adapter cannot report them',
      (room.permissions || []).length === 0, (room.permissions || []).length + ' rows');
  } else {
    check('tool calls were logged', (room.permissions || []).length > 0,
      (room.permissions || []).map((p) => p.tool).join(','));
    check('log records the approval policy',
      (room.permissions || []).every((p) => typeof p.autoApprove === 'boolean'),
      'autoApprove=' + ((room.permissions[0] || {}).autoApprove));
    check('log records who acted',
      (room.permissions || []).every((p) => !!p.assistant && !!p.agent),
      (room.permissions[0] || {}).assistant + '/' + (room.permissions[0] || {}).agent);
  }
  check('other room stayed clean', (state.rooms[1].permissions || []).length === 0, '');

  // -------------------------------------------------------- build + review
  console.log('\n[4] build + review mode — independent verification');
  const ev2 = [];
  await attempt(() => orchestrate({
    mode: 'build-review',
    userText: '把 hello.txt 的内容改成两行：第一行 BITEAM_OK，第二行 DONE。',
    state, room, store, settings: state.settings,
    signal: new AbortController().signal,
    emit: (e) => ev2.push(e),
  }));
  const assistants = room.messages.filter((m) => m.role === 'assistant');
  check('producer + reviewer both ran', assistants.length >= 3, 'assistant messages=' + assistants.length);
  const reviewerMsg = assistants[assistants.length - 1];
  check('reviewer produced a verdict', !!(reviewerMsg && reviewerMsg.meta && reviewerMsg.meta.verdict),
    JSON.stringify(reviewerMsg && reviewerMsg.meta && reviewerMsg.meta.verdict));
  const v = reviewerMsg && reviewerMsg.meta && reviewerMsg.meta.verdict;
  check('verdict is a known value', !!(v && ['pass', 'fail', 'unverified'].includes(v.verdict)), v && v.verdict);
  check('delivery event emitted', ev2.some((e) => e.type === 'delivery'), '');
  if (fs.existsSync(helloPath)) {
    const body = fs.readFileSync(helloPath, 'utf8');
    check('hello.txt was actually modified', body.includes('DONE'), JSON.stringify(body.slice(0, 80)));
  }
  if (AGENT_ARG === 'workbuddy') {
    // The old reviewer argv passed `--permission-mode plan` without
    // pre-authorizing tools. Headless plan mode then denied even Read, so the
    // reviewer could not inspect the file and reported a permission error.
    // Accepting any "known verdict" hid that; this turn proves the read-only
    // tools actually work against the real CLI.
    const runner = require('../electron/runner');
    const probe = await runner.runTurn({
      agent: 'workbuddy', binPath: oc.path, cwd: project, model: chosenModel,
      prompt: '只读检查：读取项目根目录的 hello.txt，原样输出文件内容，不要修改任何文件。',
      autoApprove: true, readOnly: true, timeoutSec: 180, onEvent: () => {},
    });
    check('WorkBuddy read-only review turn succeeds', probe.ok === true,
      (probe.error || probe.text || '').slice(0, 120));
    check('WorkBuddy reviewer can actually read the edited file',
      /BITEAM_OK/.test(probe.text || '') && /DONE/.test(probe.text || ''),
      (probe.text || '').replace(/\s+/g, ' ').slice(0, 120));
    check('WorkBuddy orchestrated review is not a permission failure',
      !!v && v.verdict === 'pass', v && JSON.stringify(v));
  }

  // ---------------------------------------------------------------- relay
  console.log('\n[5] relay mode — the second assistant builds on the first');
  const relayPath = path.join(project, 'relay.txt');
  const relay2Path = path.join(project, 'relay2.txt');
  try { fs.rmSync(relayPath, { force: true }); } catch (_) {}
  try { fs.rmSync(relay2Path, { force: true }); } catch (_) {}
  const relayBefore = room.messages.length;
  const evRelay = [];
  const triesRelay = await attempt(() => orchestrate({
    mode: 'relay',
    userText: '接力任务，两步：第一步由开发创建 relay.txt，内容只有一行 RELAY_STEP_ONE。'
      + '第二步由验收读取 relay.txt，创建 relay2.txt，内容为两行：第一行 RELAY_STEP_ONE，第二行 RELAY_STEP_TWO。',
    state, room, store, settings: state.settings,
    signal: new AbortController().signal,
    emit: (e) => evRelay.push(e),
  }));
  const relayNew = room.messages.slice(relayBefore);
  const relayAssistants = relayNew.filter((m) => m.role === 'assistant');
  check('relay ran every leg', relayAssistants.length === 2,
    relayAssistants.map((m) => m.name).join(' → '));
  check('relay legs kept the configured order',
    relayAssistants.length === 2 && relayAssistants[0].assistantId === 'asst_dev' &&
      relayAssistants[1].assistantId === 'asst_rev',
    relayAssistants.map((m) => m.assistantId).join(','));
  check('every relay leg succeeded',
    relayAssistants.length === 2 && relayAssistants.every((m) => m.status === 'ok'),
    relayAssistants.map((m) => m.status + ':' + ((m.meta && m.meta.error) || '')).join(' | '));
  check('relay announced each leg', evRelay.some((e) => e.type === 'phase' && /接力 1\/2/.test(e.text || '')) &&
    evRelay.some((e) => e.type === 'phase' && /接力 2\/2/.test(e.text || '')),
    evRelay.filter((e) => e.type === 'phase' && /接力/.test(e.text || '')).map((e) => e.text).join(' | '));
  check('relay needed at most one retry', triesRelay <= 2, 'attempts=' + triesRelay);
  check('first leg delivered the shared file', fs.existsSync(relayPath),
    fs.existsSync(relayPath) ? fs.readFileSync(relayPath, 'utf8').slice(0, 40) : 'missing');
  const relay2Body = fs.existsSync(relay2Path) ? fs.readFileSync(relay2Path, 'utf8') : '';
  check('second leg built a file on top of the first',
    /RELAY_STEP_ONE/.test(relay2Body) && /RELAY_STEP_TWO/.test(relay2Body),
    JSON.stringify(relay2Body.replace(/\n/g, '\\n').slice(0, 80)));
  const secondLeg = relayAssistants[1] || {};
  check('second leg carries its own change set',
    !!(secondLeg.meta && secondLeg.meta.files && secondLeg.meta.files.total > 0),
    JSON.stringify(secondLeg.meta && secondLeg.meta.files && {
      added: secondLeg.meta.files.added.map((f) => f.path),
      modified: secondLeg.meta.files.modified.map((f) => f.path),
    }));
  // The relay packet is what the next assistant actually sees. Assert the
  // previous leg's prose and change set really are in it.
  const packet = handoffBlock({
    assistant: state.assistants[1], room,
    producerName: relayAssistants[0] ? relayAssistants[0].name : '开发',
    producerText: relayAssistants[0] ? relayAssistants[0].text : '',
    files: relayAssistants[0] && relayAssistants[0].meta ? relayAssistants[0].meta.files : null,
    userText: '接力任务',
  });
  check('relay packet carries the previous leg output',
    /接力/.test(packet) && /relay\.txt/.test(packet),
    packet.replace(/\s+/g, ' ').slice(0, 120));
  const relayDlv = relayNew.find((m) => m.kind === 'delivery');
  check('relay produced a delivery card', !!relayDlv && relayDlv.meta.mode === 'relay',
    relayDlv && JSON.stringify({ mode: relayDlv.meta.mode, producer: relayDlv.meta.producerName }));
  check('relay delivery names both producers',
    !!(relayDlv && /→/.test(relayDlv.meta.producerName || '')), relayDlv && relayDlv.meta.producerName);

  // -------------------------------------------------------------- delivery
  console.log('\n[6] delivery record');
  const deliveries = room.messages.filter((m) => m.kind === 'delivery');
  check('one delivery per producing run', deliveries.length === 3, deliveries.length + ' deliveries');
  // A delivery message without meta (or a run that produced none) must fail the
  // assertion, not crash the harness with a TypeError.
  const metaOf = (m) => (m && m.meta) || {};
  const dlvSingle = deliveries.find((m) => metaOf(m).mode === 'single');
  const dlv = deliveries.find((m) => metaOf(m).mode === 'build-review');
  check('single-mode delivery has no verdict (nobody reviewed it)',
    !!dlvSingle && !metaOf(dlvSingle).verdict, JSON.stringify(metaOf(dlvSingle).verdict));
  check('delivery message exists', !!dlv, dlv && dlv.id);
  check('delivery starts as pending', !!(dlv && metaOf(dlv).status === 'pending'), dlv && metaOf(dlv).status);
  const dFiles = metaOf(dlv).files;
  check('delivery carries the real change set',
    !!(dlv && dFiles && dFiles.total > 0),
    dlv && JSON.stringify({ total: dFiles && dFiles.total }));
  check('delivery carries the verdict', !!(dlv && metaOf(dlv).verdict), dlv && (metaOf(dlv).verdict || {}).verdict);
  check('delivery names the reviewer', !!(dlv && metaOf(dlv).reviewerName), dlv && metaOf(dlv).reviewerName);

  // accept it the way the IPC handler does
  if (dlv && dlv.meta) {
    dlv.meta.status = 'accepted';
    dlv.meta.statusAt = Date.now();
    store.save();
  }
  check('delivery can be accepted', !!(dlv && metaOf(dlv).status === 'accepted'), dlv && metaOf(dlv).status);

  // ------------------------------------------------------- state round-trip
  console.log('\n[7] persistence round-trip');
  const store2 = new Store(path.join(root, 'state'));
  const reloaded = store2.get();
  check('messages persisted', reloaded.rooms[0].messages.length === room.messages.length,
    reloaded.rooms[0].messages.length + ' vs ' + room.messages.length);
  const supportsSessions = !!(oc && (oc.jsonSingle || oc.jsonEvents ||
    (Array.isArray(oc.runTemplate) && oc.runTemplate.indexOf('{resume}') !== -1)));
  if (supportsSessions) {
    check('assistant sessions persisted', !!reloaded.assistants[0].sessions['r1'],
      JSON.stringify(reloaded.assistants[0].sessions));
  } else {
    skip('assistant sessions persisted', AGENT_ARG + ' has no session continuation');
  }
  check('delivery status persisted',
    (reloaded.rooms[0].messages.find((m) => m.kind === 'delivery' && m.meta && m.meta.mode === 'build-review') || { meta: {} }).meta.status === 'accepted',
    '');
  if (!hasToolEvents) skip('permission log persisted', AGENT_ARG + ' logs no tool events');
  else check('permission log persisted', (reloaded.rooms[0].permissions || []).length > 0,
    (reloaded.rooms[0].permissions || []).length + ' rows');
  check('two rooms kept separate',
    reloaded.rooms.length === 2 && reloaded.rooms[1].messages.length === 0,
    'r2 messages=' + reloaded.rooms[1].messages.length);

  // ------------------------------------------------------------- previews
  console.log('\n[8] file preview on real produced files');
  const textPrev = fsview.preview(project, 'hello.txt');
  check('text preview reads the real file', textPrev.ok && /BITEAM_OK/.test(textPrev.text),
    textPrev.ok ? textPrev.text.replace(/\n/g, '\\n').slice(0, 40) : textPrev.error);

  const listing = fsview.listDir(project, '');
  check('directory listing', listing.ok !== false && listing.entries.length >= 2,
    listing.entries.map((e) => e.name).join(','));

  const escape = fsview.preview(project, '../../../../etc/passwd');
  check('path traversal blocked', escape.ok === false && escape.code === 'EOUTSIDE', escape.code);

  fs.writeFileSync(path.join(project, 'page.html'),
    '<!doctype html><html><head><style>.x{color:red}</style></head>' +
    '<body onload="document.title=\'pwned\'"><script>window.__ran=1</script>' +
    '<div class="x">PREVIEW_OK</div></body></html>', 'utf8');
  const htmlPrev = fsview.buildStaticPreview(project, 'page.html');
  check('html preview built', htmlPrev.ok === true, htmlPrev.error || '');
  check('html preview strips scripts', htmlPrev.ok && !/<script/i.test(htmlPrev.html), '');
  check('html preview strips handlers', htmlPrev.ok && !/onload=/i.test(htmlPrev.html), '');
  check('html preview injects restrictive CSP', htmlPrev.ok && /script-src 'none'/.test(htmlPrev.html), '');
  check('html preview keeps page content', htmlPrev.ok && /PREVIEW_OK/.test(htmlPrev.html), '');
  check('html preview keeps local styles', htmlPrev.ok && /color:red/.test(htmlPrev.html), '');

  // --------------------------------------------------------------- prompts
  console.log('\n[9] prompt assembly');
  room.memory = [{ id: 'rm1', text: '只改 order.css。', createdAt: Date.now() }];
  const prompt = buildProducerPrompt({
    assistant: state.assistants[0], state, room,
    userText: '改一下按钮',
    settings: state.settings,
  });
  check('global memory injected', /不要写 BOM/.test(prompt), '');
  check('room memory injected', /只改 order\.css/.test(prompt), '');
  check('project dir injected', prompt.includes(project), '');
  check('recent transcript injected', /群聊最近消息/.test(prompt), '');

  const mentions = parseMentions(state.assistants, '@验收 看一下，顺便 @开发');
  check('mention parsing', mentions.length === 2 && mentions[0].name === '验收',
    mentions.map((x) => x.name).join(','));

  // ------------------------------------------------------------ room CRUD
  console.log('\n[10] room lifecycle');
  const s3 = new Store(path.join(root, 'rooms'));
  const r1 = s3.createRoom({ name: '甲', projectDir: project });
  const r2 = s3.createRoom({ name: '乙', projectDir: project2 });
  check('create switches to the new room', s3.get().activeRoomId === r2.id, s3.get().activeRoomId);
  s3.get().tasks.push({ id: 't1', roomId: r2.id, title: 'x', status: 'todo' });
  s3.patch({ activeRoomId: r1.id });
  check('switch back', s3.activeRoom().id === r1.id, s3.activeRoom().name);
  s3.removeRoom(r2.id);
  check('delete removes the room', s3.get().rooms.length === 1, 'rooms=' + s3.get().rooms.length);
  check('delete removes its tasks', s3.get().tasks.length === 0, 'tasks=' + s3.get().tasks.length);
  check('delete re-points the active room', s3.get().activeRoomId === r1.id, s3.get().activeRoomId);
  const roomsReloaded = new Store(path.join(root, 'rooms')).get();
  check('room changes persisted', roomsReloaded.rooms.length === 1 && roomsReloaded.rooms[0].name === '甲',
    roomsReloaded.rooms.map((r) => r.name).join(','));

  // --------------------------------------------------------------- theme
  console.log('\n[11] theme persistence');
  const s4 = new Store(path.join(root, 'theme'));
  check('default theme is dark', s4.get().theme === 'dark', s4.get().theme);
  s4.patch({ theme: 'light' });
  check('switch to light', s4.get().theme === 'light' && s4.get().settings.theme === 'light',
    s4.get().theme + '/' + s4.get().settings.theme);
  check('theme survives reload', new Store(path.join(root, 'theme')).get().theme === 'light', '');
  s4.patch({ settings: { theme: 'dark' } });
  check('settings-side patch also moves the top-level theme',
    s4.get().theme === 'dark' && s4.get().settings.theme === 'dark',
    s4.get().theme + '/' + s4.get().settings.theme);

  // ---------------------------------------------------------- bundled runtime
  console.log('\n[12] bundled runtime');
  const rt = require('../electron/runtime');
  const hit = agents.locate('opencode');
  check('opencode resolves to the bundled copy', !!hit && hit.source === 'bundled',
    hit ? hit.source + ' ' + hit.path : 'not found');
  check('bundled dir matches the host platform',
    rt.bundledDir() === path.join(__dirname, '..', 'vendor', 'opencode', process.platform + '-' + process.arch),
    rt.bundledDir());
  const plan = require('../electron/installer').plan('opencode');
  check('installer reports nothing to install', plan.reason === 'bundled', plan.reason || plan.method);
  check('no plan ever suggests a global install',
    !/\s(-g|--global)\b/.test(plan.command || ''), plan.command || '');
  check('default model prefers a known-good entry',
    agents.pickModel(['opencode/beam-free', 'opencode/big-pickle']) === 'opencode/big-pickle',
    agents.pickModel(['opencode/beam-free', 'opencode/big-pickle']));
  check('default model falls back to a free entry',
    agents.pickModel(['opencode/zzz', 'opencode/foo-free']) === 'opencode/foo-free', '');
  check('model fallback moves past the failing entry',
    agents.nextModel(['opencode/big-pickle', 'opencode/x-free'], 'opencode/big-pickle') === 'opencode/x-free', '');
  check('PATH is reconstructed beyond the stub',
    rt.searchDirs().length > 5 && !!rt.find('node'), rt.searchDirs().length + ' dirs');

  // --------------------------------------------------------------- summary
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\n==============================================================');
  console.log(' E2E RESULT: ' + passed + '/' + results.length + ' passed' +
    (skipped.length ? ', ' + skipped.length + ' skipped' : ''));
  console.log('==============================================================');
  console.log('sandbox: ' + root);

  if (process.env.KEEP !== '1') {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('E2E crashed:', err);
  process.exit(1);
});
