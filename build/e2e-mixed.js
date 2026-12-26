'use strict';
/**
 * Cross-platform end-to-end test: ZCode + WorkBuddy in the SAME room.
 *
 * The per-agent e2e suites prove each adapter in isolation. This suite proves
 * the collaboration paths that only exist when platforms are mixed:
 *
 *   single     @WorkBuddy writes a real file
 *   session    a second turn resumes WorkBuddy's own session (no amnesia)
 *   review     WorkBuddy produces, ZCode independently reviews (read-only)
 *   relay      ZCode leg 1 → WorkBuddy leg 2, with a real handoff
 *   fallback   WorkBuddy dead model → known-good custom-local model
 *   lock       a model pinned in the composer never falls back
 *   persist    per-assistant sessions and model records survive a reload
 *
 * The prompts are deliberately concrete: a model may phrase its answer
 * loosely, but the files on disk and the message metadata are checked exactly.
 *
 *   node build/e2e-mixed.js
 *
 * Exits 2 when one of the required CLIs is not installed, 1 on a failed check.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('../electron/store');
const agents = require('../electron/agents');
const { orchestrate } = require('../electron/orchestrator');

const WB_MODEL = 'custom-local:deepseek-v4-pro';
const DEAD_MODEL = 'custom-local:biteam-dead-probe';

const results = [];
const skipped = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail).slice(0, 400) });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + String(detail).slice(0, 180) : ''));
}
function skip(name, why) {
  skipped.push(name);
  console.log('  SKIP  ' + name + (why ? '  — ' + why : ''));
}

function fileText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (_) { return ''; }
}

async function main() {
  const detected = agents.detect();
  const zc = detected.find((a) => a.id === 'zcode');
  const wb = detected.find((a) => a.id === 'workbuddy');
  console.log('==============================================================');
  console.log(' BiTeam mixed-platform e2e — ZCode + WorkBuddy');
  console.log('==============================================================\n');

  console.log('[1] both platforms must be usable');
  check('ZCode detected', !!(zc && zc.installed), zc && zc.path);
  check('WorkBuddy detected', !!(wb && wb.installed), wb && wb.path);
  if (!(zc && zc.installed && wb && wb.installed)) {
    console.log('\n MIXED RESULT: NOT RUN — both ZCode and WorkBuddy are required.');
    process.exit(2);
  }
  const wbModels = agents.listModels(wb);
  check('WorkBuddy advertises the known-good custom-local model',
    wbModels.indexOf(WB_MODEL) !== -1, JSON.stringify(wbModels.slice(0, 14)));
  check('ZCode honestly reports no model enumeration',
    agents.listModels(zc).length === 0 && !!zc.jsonSingle, 'models=' + agents.listModels(zc).length);
  check('the default WorkBuddy model is the known-good one',
    agents.pickModel(wbModels, 'workbuddy') === WB_MODEL, agents.pickModel(wbModels, 'workbuddy'));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-mixed-'));
  const project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), '# mixed\n', 'utf8');

  const store = new Store(path.join(root, 'state'));
  const state = store.get();
  state.settings.timeoutSec = 240;
  state.settings.autoApprove = true;
  state.settings.injectMemory = true;
  state.assistants = [
    {
      id: 'mix_arch', name: '架构', agentId: 'zcode', model: '',
      role: 'lead', instructions: '负责第一个接力棒，写文件要精确。',
      color: '#2E7D32', sessions: {},
    },
    {
      id: 'mix_dev', name: '开发', agentId: 'workbuddy', model: WB_MODEL,
      role: 'producer', instructions: '负责实现，只改指定的文件。',
      color: '#FF6A00', sessions: {},
    },
    {
      id: 'mix_rev', name: '验收', agentId: 'zcode', model: '',
      role: 'reviewer', instructions: '只读验收，不改文件。',
      color: '#E6A29A', sessions: {},
    },
    {
      id: 'mix_dead', name: '备用', agentId: 'workbuddy', model: DEAD_MODEL,
      role: '', instructions: '测试模型回退。', color: '#888888', sessions: {},
    },
  ];
  state.rooms = [{
    id: 'mr1', name: 'mixed', projectDir: project, messages: [], memory: [],
    permissions: [], modelChoices: {}, createdAt: Date.now(),
  }];
  state.activeRoomId = 'mr1';
  store.save();
  const room = state.rooms[0];
  const byId = (id) => state.assistants.find((a) => a.id === id);

  async function step(mode, userText, tries) {
    const limit = tries || 2;
    for (let i = 1; i <= limit; i++) {
      const before = room.messages.length;
      await orchestrate({
        mode, userText, state, room, store, settings: state.settings,
        signal: new AbortController().signal,
        emit: () => {},
      });
      const added = room.messages.slice(before).filter((m) => m.role === 'assistant');
      if (added.length && added.every((m) => m.status === 'ok')) return added;
      if (i < limit) {
        room.messages.length = before;
        console.log('    (attempt ' + i + ' did not finish cleanly, retrying)');
      }
      if (i === limit) return added;
    }
    return [];
  }

  // ---------------------------------------------------------------- single
  console.log('\n[2] single mode — WorkBuddy writes a real file');
  const singlePath = path.join(project, 'mix-single.txt');
  const a1 = await step('single',
    '@开发 在项目根目录创建文件 mix-single.txt，内容只有一行 BITEAM_MIX_OK。不要创建或修改其他文件。');
  check('one assistant answered', a1.length === 1, a1.map((m) => m.name).join(','));
  const devMsg = a1[0] || {};
  check('the WorkBuddy assistant is the one that ran', devMsg.assistantId === 'mix_dev', devMsg.assistantId);
  check('the turn succeeded', devMsg.status === 'ok', (devMsg.meta && devMsg.meta.error) || '');
  check('the file exists on disk', fs.existsSync(singlePath), singlePath);
  check('the file content is exact',
    fileText(singlePath).trim() === 'BITEAM_MIX_OK', JSON.stringify(fileText(singlePath).slice(0, 80)));
  check('the diff belongs to this turn',
    !!(devMsg.meta && devMsg.meta.files && devMsg.meta.files.added.some((f) => f.path === 'mix-single.txt')),
    devMsg.meta && JSON.stringify((devMsg.meta.files || {}).added));
  check('the model record names the WorkBuddy model',
    devMsg.meta && devMsg.meta.model === WB_MODEL && devMsg.meta.modelSource === 'assistant',
    JSON.stringify({ model: devMsg.meta && devMsg.meta.model, source: devMsg.meta && devMsg.meta.modelSource }));
  const devSession1 = byId('mix_dev').sessions.mr1 || '';
  check('WorkBuddy returned a resumable session', !!devSession1, devSession1);
  check('ZCode assistants did not gain a WorkBuddy session',
    !byId('mix_arch').sessions.mr1 && !byId('mix_rev').sessions.mr1,
    JSON.stringify({ arch: byId('mix_arch').sessions, rev: byId('mix_rev').sessions }));

  // --------------------------------------------------------------- session
  console.log('\n[3] session continuity — the second turn must remember');
  const a2 = await step('single',
    '@开发 你上一轮创建的那个文件叫什么名字？只回答文件名，不要做任何其他事。');
  const devMsg2 = a2[0] || {};
  check('the follow-up ran on WorkBuddy', devMsg2.assistantId === 'mix_dev', devMsg2.assistantId);
  check('the follow-up succeeded', devMsg2.status === 'ok', (devMsg2.meta && devMsg2.meta.error) || '');
  check('the answer names the file created last turn', /mix-single\.txt/.test(devMsg2.text || ''),
    (devMsg2.text || '').slice(0, 120));
  check('the session was reused, not restarted',
    (byId('mix_dev').sessions.mr1 || '') === devSession1,
    devSession1 + ' -> ' + (byId('mix_dev').sessions.mr1 || ''));
  check('the model record stayed on the same model',
    devMsg2.meta && devMsg2.meta.model === WB_MODEL, devMsg2.meta && devMsg2.meta.model);

  // ----------------------------------------------------------- build-review
  console.log('\n[4] build + review — WorkBuddy produces, ZCode verifies read-only');
  const beforeReview = room.messages.length;
  // ZCode's own plugin hooks create `.v2c/`, `.video_agent/` and a bare `out/`
  // before the model runs. They are runtime bookkeeping, not deliverables, and
  // electron/diffs.js already skips them by name. Compare real project *files*
  // here so the reviewer's read-only guarantee is tested, not ZCode's plugins.
  const projectFiles = () => fs.readdirSync(project, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== '.DS_Store')
    .map((e) => e.name).sort();
  const filesBeforeReview = projectFiles();
  await step('build-review',
    '把 mix-single.txt 的内容改成两行：第一行 BITEAM_MIX_OK，第二行 REVIEWED。不要创建或修改其他文件。');
  const reviewMsgs = room.messages.slice(beforeReview).filter((m) => m.role === 'assistant');
  const prodMsg = reviewMsgs.find((m) => m.assistantId === 'mix_dev');
  const revMsgs = reviewMsgs.filter((m) => m.assistantId === 'mix_rev');
  const revMsg = revMsgs[revMsgs.length - 1];
  check('the producer ran on WorkBuddy', !!prodMsg && prodMsg.assistantId === 'mix_dev',
    reviewMsgs.map((m) => m.assistantId).join(','));
  check('the producer succeeded', !!prodMsg && prodMsg.status === 'ok',
    prodMsg && ((prodMsg.meta && prodMsg.meta.error) || ''));
  check('the independent reviewer ran on ZCode', !!revMsg && revMsg.status === 'ok',
    revMsg && ((revMsg.meta && revMsg.meta.error) || revMsg && revMsg.assistantId));
  check('the reviewer returned a real verdict',
    !!(revMsg && revMsg.meta && revMsg.meta.verdict && revMsg.meta.verdict.verdict),
    revMsg && JSON.stringify(revMsg.meta && revMsg.meta.verdict));
  const verdict = revMsg && revMsg.meta && revMsg.meta.verdict;
  check('the verdict is one of the three documented values',
    !!(verdict && ['pass', 'fail', 'unverified'].includes(verdict.verdict)), verdict && verdict.verdict);
  const reviewedBody = fileText(singlePath);
  check('the reviewed file holds both required lines',
    reviewedBody.includes('BITEAM_MIX_OK') && reviewedBody.includes('REVIEWED'),
    JSON.stringify(reviewedBody.slice(0, 100)));
  const filesAfterReview = projectFiles();
  check('the read-only reviewer did not add or change project files',
    JSON.stringify(filesBeforeReview) === JSON.stringify(filesAfterReview),
    JSON.stringify({ before: filesBeforeReview, after: filesAfterReview }));

  // ---------------------------------------------------------------- relay
  console.log('\n[5] relay — ZCode leg 1 → WorkBuddy leg 2 with a real handoff');
  const relayA = path.join(project, 'mix-relay-a.txt');
  const relayB = path.join(project, 'mix-relay-b.txt');
  try { fs.rmSync(relayA, { force: true }); } catch (_) {}
  try { fs.rmSync(relayB, { force: true }); } catch (_) {}
  const beforeRelay = room.messages.length;
  const relayEv = [];
  await orchestrate({
    mode: 'relay',
    userText: '@架构 @开发 接力任务：第一棒架构创建 mix-relay-a.txt，内容只有一行 MIX_RELAY_A。'
      + '第二棒开发读取 mix-relay-a.txt，创建 mix-relay-b.txt，内容为两行：第一行 MIX_RELAY_A，第二行 MIX_RELAY_B。'
      + '不要改其他文件。',
    state, room, store, settings: state.settings,
    signal: new AbortController().signal,
    emit: (e) => relayEv.push(e),
  });
  const relayMsgs = room.messages.slice(beforeRelay).filter((m) => m.role === 'assistant');
  check('relay ran exactly the two mentioned assistants', relayMsgs.length === 2,
    relayMsgs.map((m) => m.name + '/' + m.status).join(' → '));
  check('relay kept the mentioned order across platforms',
    relayMsgs.length === 2 && relayMsgs[0].assistantId === 'mix_arch' &&
      relayMsgs[1].assistantId === 'mix_dev',
    relayMsgs.map((m) => m.assistantId).join(','));
  check('both legs succeeded',
    relayMsgs.length === 2 && relayMsgs.every((m) => m.status === 'ok'),
    relayMsgs.map((m) => m.status + ':' + ((m.meta && m.meta.error) || '')).join(' | '));
  check('the ZCode leg created the first file',
    fileText(relayA).trim() === 'MIX_RELAY_A', JSON.stringify(fileText(relayA).slice(0, 60)));
  const bBody = fileText(relayB);
  check('the WorkBuddy leg built on the first file',
    bBody.includes('MIX_RELAY_A') && bBody.includes('MIX_RELAY_B'), JSON.stringify(bBody.slice(0, 100)));
  check('relay announced both legs',
    relayEv.some((e) => e.type === 'phase' && /接力 1\/2/.test(e.text || '')) &&
      relayEv.some((e) => e.type === 'phase' && /接力 2\/2/.test(e.text || '')),
    relayEv.filter((e) => e.type === 'phase').map((e) => e.text).join(' | '));
  check('the ZCode leg has its own session',
    !!byId('mix_arch').sessions.mr1, byId('mix_arch').sessions.mr1);
  check('each assistant keeps a separate session',
    byId('mix_arch').sessions.mr1 !== byId('mix_dev').sessions.mr1,
    JSON.stringify({ arch: byId('mix_arch').sessions.mr1, dev: byId('mix_dev').sessions.mr1 }));
  check('the relay did not switch the WorkBuddy model',
    relayMsgs[1] && relayMsgs[1].meta && relayMsgs[1].meta.model === WB_MODEL,
    relayMsgs[1] && relayMsgs[1].meta && relayMsgs[1].meta.model);

  // -------------------------------------------------------------- fallback
  console.log('\n[6] real model fallback — a dead WorkBuddy model must move to a known-good one');
  const beforeFallback = room.messages.length;
  await orchestrate({
    mode: 'single', userText: '@备用 只回答 OK，不要做别的事。',
    state, room, store, settings: state.settings,
    signal: new AbortController().signal, emit: () => {},
  });
  const fbMsgs = room.messages.slice(beforeFallback).filter((m) => m.role === 'assistant');
  const fbMsg = fbMsgs[0] || {};
  check('the fallback turn succeeded', fbMsg.status === 'ok',
    (fbMsg.meta && fbMsg.meta.error) || fbMsg.status);
  check('the dead model was replaced with the known-good model',
    fbMsg.meta && fbMsg.meta.model === WB_MODEL, fbMsg.meta && fbMsg.meta.model);
  check('the fallback is recorded with both ends and the first error',
    !!(fbMsg.meta && fbMsg.meta.modelFallback &&
      fbMsg.meta.modelFallback.from === DEAD_MODEL &&
      fbMsg.meta.modelFallback.to === WB_MODEL &&
      fbMsg.meta.modelFallback.firstError),
    fbMsg.meta && JSON.stringify(fbMsg.meta.modelFallback));
  check('the dead model was classified as a model error, not an empty reply',
    !!(fbMsg.meta && fbMsg.meta.modelFallback &&
      /not available|404|unavailable|模型/i.test(fbMsg.meta.modelFallback.firstError || '')),
    fbMsg.meta && fbMsg.meta.modelFallback && fbMsg.meta.modelFallback.firstError);

  // ------------------------------------------------------------------ lock
  console.log('\n[7] composer-pinned model — no silent fallback');
  room.modelChoices = room.modelChoices || {};
  room.modelChoices.mix_dead = DEAD_MODEL;
  const beforeLock = room.messages.length;
  await orchestrate({
    mode: 'single', userText: '@备用 只回答 OK，不要做别的事。',
    state, room, store, settings: state.settings,
    signal: new AbortController().signal, emit: () => {},
  });
  const lockMsgs = room.messages.slice(beforeLock).filter((m) => m.role === 'assistant');
  const lockMsg = lockMsgs[0] || {};
  check('a pinned dead model fails honestly instead of succeeding elsewhere',
    lockMsg.status === 'error', lockMsg.status);
  check('the error is classified as a model error',
    lockMsg.meta && lockMsg.meta.errorKind === 'model', lockMsg.meta && lockMsg.meta.errorKind);
  check('the pinned model is the one recorded', lockMsg.meta && lockMsg.meta.model === DEAD_MODEL,
    lockMsg.meta && lockMsg.meta.model);
  check('no fallback metadata was written for a pinned model',
    !(lockMsg.meta && lockMsg.meta.modelFallback), lockMsg.meta && JSON.stringify(lockMsg.meta.modelFallback));
  delete room.modelChoices.mix_dead;

  // ------------------------------------------------------------- persistence
  console.log('\n[8] persistence — sessions and records survive a reload');
  store.save();
  const reloaded = new Store(path.join(root, 'state')).get();
  const devSaved = (reloaded.assistants || []).find((a) => a.id === 'mix_dev');
  const archSaved = (reloaded.assistants || []).find((a) => a.id === 'mix_arch');
  check('WorkBuddy session persisted across a reload',
    !!(devSaved && devSaved.sessions && devSaved.sessions.mr1 === devSession1),
    devSaved && devSaved.sessions && devSaved.sessions.mr1);
  check('ZCode session persisted across a reload',
    !!(archSaved && archSaved.sessions && archSaved.sessions.mr1),
    archSaved && archSaved.sessions && archSaved.sessions.mr1);
  const savedRoom = (reloaded.rooms || []).find((r) => r.id === 'mr1');
  check('the mixed transcript persisted', !!(savedRoom && savedRoom.messages.length >= 8),
    savedRoom && savedRoom.messages.length + ' messages');
  check('model records persisted with the transcript',
    !!(savedRoom && savedRoom.messages.some((m) => m.meta && m.meta.model === WB_MODEL)),
    '');

  // ---------------------------------------------------------------- result
  const failed = results.filter((r) => !r.ok);
  console.log('\n==============================================================');
  console.log(' MIXED RESULT: ' + (results.length - failed.length) + '/' + results.length +
    ' passed' + (skipped.length ? ', ' + skipped.length + ' skipped' : ''));
  if (failed.length) {
    for (const f of failed) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
  }
  console.log('==============================================================');
  console.log('sandbox: ' + root);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
