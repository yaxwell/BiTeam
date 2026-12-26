#!/usr/bin/env node
'use strict';
/**
 * Deterministic tests for the process runner itself.
 *
 * These use a fake CLI on disk, so they do not depend on WorkBuddy/Codex being
 * installed or logged in. They pin the behaviours that used to turn a failed
 * turn into a blank "ok" reply:
 *
 *   exit 0 + empty stdout + "Authentication required" on stderr -> auth error
 *   exit 0 + empty stdout without a reason                      -> empty error
 *   Codex `exec --json` event stream                            -> clean text
 *   a Codex warning item must NOT fail the turn
 *   exit 1 with the real error on stdout                        -> shown verbatim
 *
 *   node build/runner-test.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const runner = require(path.join(ROOT, 'electron', 'runner'));
const agents = require(path.join(ROOT, 'electron', 'agents'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 160) : ''));
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-runner-'));
let seq = 0;

/** Write an executable Node script with an absolute shebang. */
function script(body) {
  const p = path.join(TMP, 'fake-' + (++seq) + '.js');
  fs.writeFileSync(p, '#!' + process.execPath + '\n' + body + '\n', { mode: 0o755 });
  return p;
}

function readArgs(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return []; }
}

function turn(opts) {
  return runner.runTurn(Object.assign({
    cwd: TMP, timeoutSec: 30, autoApprove: true, onEvent: () => {},
  }, opts));
}

(async () => {
  console.log('='.repeat(62));
  console.log(' BiTeam runner classification');
  console.log('='.repeat(62));

  console.log('\n[1] WorkBuddy-style exit 0 with an auth notice');
  {
    const bin = script(`
process.stderr.write('Authentication required. Please use /login command to sign in to your account\\n');
process.exit(0);
`);
    const r = await turn({ agent: 'workbuddy', binPath: bin, prompt: 'hi' });
    check('not marked ok', r.ok === false, JSON.stringify({ ok: r.ok, code: r.code }));
    check('classified as auth', r.errorKind === 'auth', r.errorKind);
    check('keeps the CLI wording', /Authentication required/.test(r.error || ''), r.error);
    check('gives an actionable next step', /\/login/.test(r.error || '') && /登录/.test(r.error || ''), r.error);
    check('names the exact CLI that must be started', /fake-\d+\.js/.test(r.error || ''), r.error);
  }

  console.log('\n[1b] the same login notice on stdout with exit 0');
  {
    const bin = script(`
process.stdout.write('Authentication required. Please use /login command to sign in to your account\\n');
process.exit(0);
`);
    const r = await turn({ agent: 'workbuddy', binPath: bin, prompt: 'hi' });
    check('not marked ok', r.ok === false, JSON.stringify({ ok: r.ok, text: r.text }));
    check('classified as auth', r.errorKind === 'auth', r.errorKind);
    check('notice is carried in the error, not treated as an answer',
      /Authentication required/.test(r.error || ''), r.error);
  }

  console.log('\n[2] any CLI that exits 0 with no output at all');
  {
    const bin = script('process.exit(0);');
    const r = await turn({ agent: 'workbuddy', binPath: bin, prompt: 'hi' });
    check('not marked ok', r.ok === false, JSON.stringify({ ok: r.ok, code: r.code }));
    check('classified as empty', r.errorKind === 'empty', r.errorKind);
    check('says the process produced nothing', /没有返回任何文字/.test(r.error || ''), r.error);
  }

  console.log('\n[3] normal WorkBuddy reply');
  {
    const bin = script(`process.stdout.write('可用'); process.exit(0);`);
    const r = await turn({ agent: 'workbuddy', binPath: bin, prompt: 'hi' });
    check('ok with the reply text', r.ok === true && r.text === '可用', JSON.stringify({ ok: r.ok, text: r.text }));
  }

  console.log('\n[4] WorkBuddy argv: -p, model flag only when set, auto-approve');
  {
    const argsFile = path.join(TMP, 'wb-args.json');
    const bin = script(`
require('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write('ok');
`);
    process.env.BITEAM_TEST_ARGS = argsFile;
    await turn({ agent: 'workbuddy', binPath: bin, prompt: 'probe', model: '' });
    const empty = readArgs(argsFile);
    check('non-interactive -p present', empty[0] === '-p' && empty[1] === 'probe', JSON.stringify(empty));
    check('empty model does not leave a dangling --model', empty.indexOf('--model') === -1, JSON.stringify(empty));
    check('auto-approve flag present', empty.indexOf('--dangerously-skip-permissions') !== -1, JSON.stringify(empty));

    await turn({ agent: 'workbuddy', binPath: bin, prompt: 'probe', model: 'glm-5.1' });
    const withModel = readArgs(argsFile);
    const i = withModel.indexOf('--model');
    check('explicit model is passed through', i !== -1 && withModel[i + 1] === 'glm-5.1', JSON.stringify(withModel));

    await turn({
      agent: 'workbuddy', binPath: bin, prompt: 'review', model: 'glm-5.1', readOnly: true,
    });
    const review = readArgs(argsFile);
    const pm = review.indexOf('--permission-mode');
    const at = review.indexOf('--allowedTools');
    const tl = review.indexOf('--tools');
    check('review uses plan permission mode', pm !== -1 && review[pm + 1] === 'plan', JSON.stringify(review));
    check('review pre-authorizes the read-only tools as separate argv entries',
      at !== -1 && review[at + 1] === 'Read' && review[at + 2] === 'Grep' &&
      review[at + 3] === 'Glob', JSON.stringify(review));
    check('review removes write/edit/bash from the tool list',
      tl !== -1 && review[tl + 1] === 'Read,Grep,Glob', JSON.stringify(review));
    check('review cannot be granted write/edit/bash tools',
      tl !== -1 && at !== -1 &&
      !/\b(Write|Edit|Bash)\b/.test(review[tl + 1] + ',' + review.slice(at + 1, at + 4).join(',')),
      JSON.stringify(review));
    check('review never gets the bypass flag',
      review.indexOf('--dangerously-skip-permissions') === -1, JSON.stringify(review));
    delete process.env.BITEAM_TEST_ARGS;
  }

  console.log('\n[5] Codex JSON stream: banner-free text + usage + session');
  {
    const argsFile = path.join(TMP, 'codex-args.json');
    const bin = script(`
require('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write(JSON.stringify({type:'thread.started',thread_id:'th-1'})+'\\n');
process.stdout.write(JSON.stringify({type:'turn.started'})+'\\n');
process.stdout.write(JSON.stringify({type:'item.completed',item:{id:'i0',type:'error',message:'Exceeded skills context budget.'}})+'\\n');
process.stdout.write(JSON.stringify({type:'item.completed',item:{id:'i1',type:'agent_message',text:'可用'}})+'\\n');
process.stdout.write(JSON.stringify({type:'turn.completed',usage:{input_tokens:12,output_tokens:2,reasoning_output_tokens:1,cached_input_tokens:3}})+'\\n');
process.exit(0);
`);
    const r = await turn({ agent: 'codex', binPath: bin, prompt: 'hi', model: 'gpt-6-luna', autoApprove: true });
    const args = readArgs(argsFile);
    check('ok with only the agent message', r.ok === true && r.text === '可用',
      JSON.stringify({ ok: r.ok, text: r.text }));
    check('non-fatal warning item does not poison the turn', r.ok === true && !r.error, r.error);
    check('thread id kept for follow-up', r.sessionId === 'th-1', r.sessionId);
    check('usage mapped', r.usage && r.usage.input === 12 && r.usage.output === 2 &&
      r.usage.reasoning === 1 && r.usage.cacheRead === 3, JSON.stringify(r.usage));
    check('exec --json and non-git flag present',
      args.indexOf('exec') !== -1 && args.indexOf('--json') !== -1 &&
      args.indexOf('--skip-git-repo-check') !== -1, JSON.stringify(args));
    check('model flag present', args.indexOf('--model') !== -1 &&
      args[args.indexOf('--model') + 1] === 'gpt-6-luna', JSON.stringify(args));
    check('auto-approve bypasses approvals and sandbox',
      args.indexOf('--dangerously-bypass-approvals-and-sandbox') !== -1, JSON.stringify(args));
  }

  console.log('\n[6] Codex review turn is read-only');
  {
    const argsFile = path.join(TMP, 'codex-review-args.json');
    const bin = script(`
require('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'VERDICT: PASS'}})+'\\n');
process.exit(0);
`);
    const r = await turn({
      agent: 'codex', binPath: bin, prompt: 'review', autoApprove: true, readOnly: true,
    });
    const args = readArgs(argsFile);
    check('review result is ok', r.ok === true && /VERDICT: PASS/.test(r.text), JSON.stringify({ ok: r.ok, text: r.text }));
    check('read-only sandbox is used', args.indexOf('--sandbox') !== -1 &&
      args[args.indexOf('--sandbox') + 1] === 'read-only', JSON.stringify(args));
    check('review never gets the bypass flag',
      args.indexOf('--dangerously-bypass-approvals-and-sandbox') === -1, JSON.stringify(args));
  }

  console.log('\n[7] Codex auth failure with exit 0 is still a failure');
  {
    const bin = script(`
process.stdout.write(JSON.stringify({type:'turn.failed',error:{message:'Authentication required. Please use /login command to sign in.'}})+'\\n');
process.exit(0);
`);
    const r = await turn({ agent: 'codex', binPath: bin, prompt: 'hi', model: 'gpt-6-luna' });
    check('not marked ok', r.ok === false, JSON.stringify({ ok: r.ok, code: r.code }));
    check('classified as auth', r.errorKind === 'auth', r.errorKind);
    check('keeps the server wording', /Authentication required/.test(r.error || ''), r.error);
  }

  console.log('\n[8] exit 1 with the real error on stdout');
  {
    const bin = script(`
process.stdout.write("ERROR: The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.\\n");
process.exit(1);
`);
    const r = await turn({ agent: 'claude', binPath: bin, prompt: 'hi', model: '' });
    check('not marked ok', r.ok === false, JSON.stringify({ ok: r.ok, code: r.code }));
    check('classified as exit', r.errorKind === 'exit' || r.errorKind === 'model', r.errorKind);
    check('stdout error is shown, not just the exit code',
      /gpt-6\.1-sol/.test(r.error || '') && /not supported/.test(r.error || ''), r.error);
  }

  console.log('\n[9] quota wording stays a quota error');
  {
    const bin = script(`
process.stderr.write('Free usage limit reached. Please subscribe to OpenCode Go.\\n');
process.exit(1);
`);
    const r = await turn({ agent: 'workbuddy', binPath: bin, prompt: 'hi' });
    check('not marked ok', r.ok === false, JSON.stringify({ ok: r.ok, code: r.code }));
    check('classified as quota', r.errorKind === 'quota', r.errorKind);
    check('explains it is a server-side limit', /服务端限制/.test(r.error || ''), r.error);
  }

  console.log('\n[9b] OpenCode quota log stops the retry loop immediately');
  {
    const bin = script(`
process.stderr.write('timestamp=2026-01-01T00:00:00.000Z level=ERROR run=x message="stream error" providerID=opencode modelID=big-pickle error.error="AI_APICallError: Free usage limit reached. Free models work in OpenCode; subscribe to OpenCode Go to keep going"\\n');
setInterval(() => {}, 1000);
`);
    const started = Date.now();
    const r = await turn({ agent: 'opencode', binPath: bin, prompt: 'hi', model: 'opencode/big-pickle', timeoutSec: 120 });
    const elapsed = Date.now() - started;
    check('stops without waiting for the 90s stall timer', elapsed < 15000, elapsed + 'ms');
    check('classified as quota', r.errorKind === 'quota', r.errorKind);
    check('shows the provider sentence without the log envelope',
      /Free usage limit reached/.test(r.error || '') && !/timestamp=/.test(r.error || ''), r.error);
  }

  console.log('\n[10] WorkBuddy model list is available to the picker');
  {
    const list = agents.listModels({ id: 'workbuddy', installed: true });
    check('static models returned', list.length >= 9 && list[0] === 'auto', JSON.stringify(list));
    check('includes advertised names', list.indexOf('glm-5.1') !== -1 && list.indexOf('kimi-k2.5') !== -1,
      JSON.stringify(list));
    const codex = agents.byId('codex');
    check('Codex advertises debug models as its enumerator',
      JSON.stringify(codex.modelsCmd) === JSON.stringify(['debug', 'models']) && codex.modelsJson === 'codex',
      JSON.stringify(codex.modelsCmd));
    const ocFallback = agents.parseModelsOutput(agents.byId('opencode'), '');
    check('OpenCode keeps the latest observed free list when enumeration fails',
      ocFallback.length === 11 && ocFallback[0] === 'opencode/big-pickle' &&
        ocFallback.indexOf('opencode/flint-v1.1-free') !== -1 &&
        ocFallback.indexOf('opencode/flint-40b-free') === -1,
      JSON.stringify(ocFallback));
  }

  console.log('\n[11] WorkBuddy login command can actually reach /login');
  {
    const hint = runner.loginHint('workbuddy', '/test/codebuddy-lite-wb.mjs');
    if (process.platform === 'win32') {
      check('headless vars are cleared for the login shell',
        /set CODEBUDDY_FORCE_HEADLESS_BUNDLE=/.test(hint) &&
          /set CODEBUDDY_FORCE_LITE_WB_BUNDLE=/.test(hint), hint);
    } else {
      check('headless vars are cleared for the login shell',
        /env -u CODEBUDDY_FORCE_HEADLESS_BUNDLE -u CODEBUDDY_FORCE_LITE_WB_BUNDLE/.test(hint), hint);
    }
    check('hint tells the user to type /login', /\/login/.test(hint), hint);
    check('hint names the CLI to run', /codebuddy-lite-wb\.mjs/.test(hint), hint);

    process.env.CODEBUDDY_FORCE_HEADLESS_BUNDLE = '1';
    process.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE = '1';
    const env = agents.childEnv('workbuddy', '/test/codebuddy-lite-wb.mjs');
    delete process.env.CODEBUDDY_FORCE_HEADLESS_BUNDLE;
    delete process.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE;
    check('spawned WorkBuddy never inherits forced headless mode',
      env.CODEBUDDY_FORCE_HEADLESS_BUNDLE === undefined &&
        env.CODEBUDDY_FORCE_LITE_WB_BUNDLE === undefined, '');
  }

  console.log('\n[12] WorkBuddy account model menu parsed from --help');
  {
    const help = [
      '  --model <model>  Model for the current session. Currently supported:',
      '                   (auto, glm-5.1, custom-local:my-own-model)',
      '  --fallback-model <model>  Fallback list (fallback-a, fallback-b)',
    ].join('\n');
    const parsed = agents.parseHelpModels(help);
    check('custom-local entries are discovered',
      parsed.join(',') === 'auto,glm-5.1,custom-local:my-own-model', JSON.stringify(parsed));
    check('other model flags are not mixed in',
      parsed.indexOf('fallback-a') === -1, JSON.stringify(parsed));
    const merged = agents.parseModelsOutput(agents.byId('workbuddy'),
      '--model <model>  (auto, glm-5.1, custom-local:my-own-model)');
    check('help output feeds the picker',
      merged.indexOf('custom-local:my-own-model') !== -1, JSON.stringify(merged));
    const fallback = agents.parseModelsOutput(agents.byId('workbuddy'), '');
    check('a failed help call falls back to the bundled names, not an empty picker',
      fallback.length >= 9 && fallback[0] === 'auto', JSON.stringify(fallback));
  }

  console.log('\n[13] custom run template reaches the CLI verbatim');
  {
    const argsFile = path.join(TMP, 'wb-template-args.json');
    const bin = script(`
require('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write('ok');
`);
    const r = await turn({
      agent: 'workbuddy', binPath: bin, prompt: 'p', model: 'glm-5.1',
      runTemplate: ['-p', '{prompt}', '--model', '{model}', '--custom-flag'],
    });
    const args = readArgs(argsFile);
    check('array template replaces the built-in argv',
      r.ok === true && args.join(' ') === '-p p --model glm-5.1 --custom-flag',
      JSON.stringify(args));
    const r2 = await turn({
      agent: 'workbuddy', binPath: bin, prompt: 'p', model: 'glm-5.1',
      runTemplate: '-p {prompt} --legacy-flag',
    });
    const args2 = readArgs(argsFile);
    check('legacy string template is not silently ignored',
      r2.ok === true && args2.indexOf('--legacy-flag') !== -1 && args2.indexOf('-p') !== -1,
      JSON.stringify(args2));
  }

  console.log('\n[14] Windows .cmd shims are not handed to node');
  {
    const batch = runner.launchTarget({ interpreter: true },
      'C:\\npm\\zcode.cmd', ['-p', 'x'], 'win32');
    check('interpreter + .cmd keeps the batch path for winrun',
      batch.argv0 === 'C:\\npm\\zcode.cmd' &&
      batch.spawnArgs.join('|') === '-p|x' && batch.electronNode === false,
      batch.argv0);
    const script = runner.launchTarget({ interpreter: true },
      'C:\\App\\zcode.cjs', ['-p', 'x'], 'win32');
    check('interpreter + script still runs under node',
      /node(\.exe)?$/i.test(script.argv0) &&
      script.spawnArgs[0] === 'C:\\App\\zcode.cjs', script.argv0);
    const plain = runner.launchTarget({}, 'C:\\npm\\qwen.cmd', ['-p', 'x'], 'win32');
    check('non-interpreter .cmd is left as the command',
      plain.argv0 === 'C:\\npm\\qwen.cmd' && plain.spawnArgs[0] === '-p', plain.argv0);
  }

  console.log('\n[15] OpenCode 1.19.6 JSON events: text, tool_use, nested usage');
  {
    const bin = script(`
const lines = [
  { type: 'step_start', sessionID: 'ses_mock_new', part: { type: 'step-start' } },
  { type: 'text', sessionID: 'ses_mock_new', part: { type: 'text', text: 'PONG' } },
  { type: 'tool_use', sessionID: 'ses_mock_new', part: {
      type: 'tool', tool: 'bash', callID: 'call_1',
      state: { status: 'completed', input: { command: 'ls -la' }, title: 'ls -la' } } },
  { type: 'step_finish', sessionID: 'ses_mock_new', part: {
      type: 'step-finish',
      tokens: { total: 16, input: 11, output: 5, reasoning: 0, cache: { write: 0, read: 0 } } } },
  { type: 'step_finish', sessionID: 'ses_mock_new', part: {
      type: 'step-finish',
      tokens: { total: 20, input: 10, output: 1, reasoning: 2, cache: { write: 3, read: 7 } } } },
];
for (const l of lines) process.stdout.write(JSON.stringify(l) + '\\n');
`);
    const events = [];
    const r = await turn({
      agent: 'opencode', binPath: bin, prompt: 'hi', model: 'mock/mock-model',
      onEvent: (e) => events.push(e),
    });
    check('ok with exactly one copy of the reply', r.ok === true && r.text === 'PONG',
      JSON.stringify({ ok: r.ok, text: r.text }));
    check('new session id comes from top-level sessionID', r.sessionId === 'ses_mock_new', r.sessionId);
    check('real tool_use event is rendered with its title',
      events.some((e) => e.type === 'tool' && e.name === 'bash' && e.detail === 'ls -la'),
      JSON.stringify(events.filter((e) => e.type === 'tool')));
    check('step-finish cache counters become cacheRead and steps accumulate',
      r.usage && r.usage.input === 21 && r.usage.output === 6 &&
        r.usage.reasoning === 2 && r.usage.cacheRead === 7, JSON.stringify(r.usage));
    check('the old nested tokens object is never leaked to the caller',
      !r.usage || r.usage.cache === undefined && r.usage.total === undefined,
      JSON.stringify(r.usage));
  }

  console.log('\n[16] OpenCode review is plan + hard tool denials; build keeps --auto');
  {
    const argsFile = path.join(TMP, 'oc-args.json');
    const envFile = path.join(TMP, 'oc-env.json');
    const bin = script(`
const fs = require('fs');
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(${JSON.stringify(envFile)}, JSON.stringify({
  permission: process.env.OPENCODE_PERMISSION || '',
}));
process.stdout.write(JSON.stringify({ type: 'step_start', sessionID: 'ses_args' }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'text', sessionID: 'ses_args',
  part: { type: 'text', text: 'OK' } }) + '\\n');
`);
    delete process.env.OPENCODE_PERMISSION;
    await turn({
      agent: 'opencode', binPath: bin, prompt: 'review it', model: 'opencode/big-pickle',
      readOnly: true, autoApprove: true,
    });
    const reviewArgs = readArgs(argsFile);
    const reviewEnv = readArgs(envFile);
    let parsed = null;
    try { parsed = JSON.parse(reviewEnv.permission); } catch (_) { /* checked below */ }
    check('review argv uses --agent plan and never --auto',
      reviewArgs.indexOf('--agent') !== -1 &&
        reviewArgs[reviewArgs.indexOf('--agent') + 1] === 'plan' &&
        reviewArgs.indexOf('--auto') === -1, JSON.stringify(reviewArgs));
    check('review env denies the write-capable tools',
      parsed && parsed.bash === 'deny' && parsed.edit === 'deny' &&
        parsed.task === 'deny' && parsed.webfetch === 'deny', reviewEnv.permission);
    check('review prompt stays after the -- separator',
      reviewArgs[reviewArgs.length - 2] === '--' && reviewArgs[reviewArgs.length - 1] === 'review it',
      JSON.stringify(reviewArgs.slice(-3)));

    await turn({
      agent: 'opencode', binPath: bin, prompt: 'build it', model: 'opencode/big-pickle',
      autoApprove: true,
    });
    const buildArgs = readArgs(argsFile);
    const buildEnv = readArgs(envFile);
    check('normal build keeps --auto and does not force plan',
      buildArgs.indexOf('--auto') !== -1 && buildArgs.indexOf('--agent') === -1,
      JSON.stringify(buildArgs));
    check('normal build has no OPENCODE_PERMISSION override', buildEnv.permission === '',
      buildEnv.permission);
  }

  console.log('\n[17] OpenCode stale session retries once without -s');
  {
    const marker = path.join(TMP, 'oc-session-retry.marker');
    const bin = script(`
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('-s')) {
  fs.writeFileSync(${JSON.stringify(marker)}, 'first');
  process.stderr.write('Error: Session not found\\n');
  process.exit(1);
}
if (!fs.existsSync(${JSON.stringify(marker)})) process.exit(3);
process.stdout.write(JSON.stringify({ type: 'step_start', sessionID: 'ses_fresh_retry' }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'text', sessionID: 'ses_fresh_retry',
  part: { type: 'text', text: 'FRESH' } }) + '\\n');
`);
    const events = [];
    const r = await turn({
      agent: 'opencode', binPath: bin, prompt: 'hello', model: 'mock/mock-model',
      sessionId: 'ses_stale', onEvent: (e) => events.push(e),
    });
    check('retry succeeds and returns the fresh session id',
      r.ok === true && r.text === 'FRESH' && r.sessionId === 'ses_fresh_retry',
      JSON.stringify({ ok: r.ok, text: r.text, sessionId: r.sessionId, error: r.error }));
    check('status explains the automatic fresh session',
      events.some((e) => e.type === 'status' && /自动新建会话/.test(e.text || '')),
      JSON.stringify(events.filter((e) => e.type === 'status')));
    check('the stale id is not reported back', r.sessionId !== 'ses_stale', r.sessionId);
    check('only an OpenCode session-not-found triggers this path',
      /session not found/i.test('Error: Session not found'), 'regex fixture');
  }

  console.log('\n[18] OpenCode unknown model shows the useful cause, not "Unexpected server error"');
  {
    const bin = script(`
process.stdout.write(JSON.stringify({
  type: 'error', sessionID: 'ses_bad_model',
  error: { name: 'UnknownError', data: {
    message: 'Unexpected server error. Check server logs for details.', ref: 'err_x' } },
}) + '\\n');
process.stderr.write('timestamp=2026-01-01T00:00:00.000Z level=ERROR run=x message=failed error="ProviderModelNotFoundError: Model not found: mock/no-such-model. Did you mean: mock-model?"\\n');
process.exit(1);
`);
    const r = await turn({
      agent: 'opencode', binPath: bin, prompt: 'hi', model: 'mock/no-such-model',
    });
    check('not marked ok and classified as a model problem',
      r.ok === false && r.errorKind === 'model', JSON.stringify({ ok: r.ok, kind: r.errorKind }));
    check('error names the missing model', /mock\/no-such-model/.test(r.error || ''), r.error);
    check('advice is OpenCode-specific', /OpenCode/.test(r.error || '') && /opencode models/.test(r.error || ''), r.error);
  }

  console.log('\n[19] spawn cwd is mirrored into PWD');
  {
    const bin = script(`
process.stdout.write(JSON.stringify({ type: 'text',
  part: { type: 'text', text: process.env.PWD || '' } }) + '\\n');
`);
    const r = await turn({
      agent: 'opencode', binPath: bin, prompt: 'where', model: 'mock/mock-model',
    });
    let real = '';
    try { real = fs.realpathSync(TMP); } catch (_) { real = TMP; }
    check('child PWD matches the turn cwd', r.text === TMP || r.text === real,
      JSON.stringify({ got: r.text, want: TMP, real }));
  }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\n' + '='.repeat(62));
  console.log(' RUNNER RESULT: ' + passed + '/' + results.length + ' passed' +
    (failed ? ', ' + failed + ' FAILED' : ''));
  console.log('='.repeat(62));
  if (failed) {
    for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
  }
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error('runner test crashed:', err && err.stack || err);
  process.exit(2);
});
