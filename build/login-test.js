#!/usr/bin/env node
'use strict';
/**
 * Deterministic tests for the one-click login manager.
 *
 * Fake CLIs on disk stand in for Codex and WorkBuddy, so these tests do not
 * depend on either product being installed, logged in, or reachable. They pin
 * the parts that would be dangerous to get wrong:
 *
 *   - only the official Codex device URL is ever opened
 *   - the one-time code survives ANSI colour codes and CRLF
 *   - WorkBuddy's local HTTP password never reaches an event
 *   - ACP auth methods are real, selectable, and validated
 *   - cancel really kills the child and resolves quickly
 *   - failures keep the CLI's own reason instead of inventing success
 *
 *   node build/login-test.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const login = require(path.join(ROOT, 'electron', 'login'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 160) : ''));
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-login-'));
let seq = 0;

function script(body) {
  const p = path.join(TMP, 'fake-' + (++seq) + '.js');
  fs.writeFileSync(p, '#!' + process.execPath + '\n' + body + '\n', { mode: 0o755 });
  return p;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) {
  const end = Date.now() + (ms || 5000);
  while (Date.now() < end) {
    if (fn()) return true;
    await delay(25);
  }
  return false;
}

function run(opts) {
  const events = [];
  const opened = [];
  const p = login.start(Object.assign({
    timeoutMs: 8000,
    verifyTimeoutMs: 3000,
    openExternal: (u) => opened.push(u),
    emit: (ev) => events.push(ev),
  }, opts));
  return { p, events, opened };
}

(async () => {
  console.log('='.repeat(62));
  console.log(' BiTeam one-click login');
  console.log('='.repeat(62));

  console.log('\n[1] capability report is honest');
  {
    const codex = script('process.exit(0);');
    const c = login.info('codex', codex);
    check('codex advertises the verified device flow', c.supported && c.mode === 'device', JSON.stringify(c));
    const z = login.info('zcode', codex);
    check('zcode is not advertised as one-click',
      z.supported === false && z.mode === 'blocked', JSON.stringify(z));
    check('zcode explains the real credential-store failure',
      /credential storage is unavailable/.test(z.reason || ''), z.reason);
    const o = login.info('opencode', codex);
    check('opencode says the free pool needs no login',
      o.supported === false && o.mode === 'none' && /免费模型/.test(o.reason || ''), o.reason);
    const missing = login.info('not-an-agent', '');
    check('an unknown/missing agent is reported, not faked',
      missing.supported === false && missing.installed === false && /没有找到/.test(missing.reason || ''),
      JSON.stringify(missing));
  }

  console.log('\n[2] Codex device flow: URL + code + verified success');
  {
    const bin = script(`
const a = process.argv.slice(2);
if (a[0] === 'login' && a[1] === '--device-auth') {
  process.stdout.write('\\x1b[36mhttps://evil.example/steal\\x1b[0m\\r\\n');
  process.stdout.write('\\x1b[36mhttps://auth.openai.com/codex/device\\x1b[0m\\r\\n');
  process.stdout.write('Enter this one-time code: T5HH-1E0DR\\r\\n');
  setTimeout(() => process.exit(0), 200);
} else if (a[0] === 'login' && a[1] === 'status') {
  process.stdout.write('Logged in using ChatGPT\\n');
  process.exit(0);
} else {
  process.exit(2);
}
`);
    const { p, events, opened } = run({ agentId: 'codex', binPath: bin });
    const r = await p;
    check('login succeeds', r.ok === true && r.status === 'success', JSON.stringify(r));
    check('URL is the official one, ANSI stripped',
      opened.length === 1 && opened[0] === 'https://auth.openai.com/codex/device',
      JSON.stringify(opened));
    const urlEv = events.find((e) => e.type === 'login_url');
    check('code is captured intact', urlEv && urlEv.code === 'T5HH-1E0DR', JSON.stringify(urlEv));
    check('no ANSI escape reaches the UI',
      !events.some((e) => /\\x1b/.test(JSON.stringify(e))), 'events contain ESC');
    check('terminal event is success',
      events.some((e) => e.type === 'login_state' && e.state === 'success'), JSON.stringify(events.slice(-2)));
    check('account is reported from the official status command',
      /ChatGPT/.test(r.account || ''), r.account);
  }

  console.log('\n[3] Codex failure keeps the CLI reason');
  {
    const bin = script(`
const a = process.argv.slice(2);
if (a[0] === 'login') {
  process.stderr.write('device code expired, please start again\\n');
  process.exit(1);
}
process.exit(0);
`);
    const { p, events } = run({ agentId: 'codex', binPath: bin });
    const r = await p;
    check('not marked ok', r.ok === false, JSON.stringify(r));
    check('reason is the CLI output', /device code expired/.test(r.error || ''), r.error);
    check('terminal event is failed',
      events.some((e) => e.type === 'login_state' && e.state === 'failed'),
      JSON.stringify(events.slice(-2)));
  }

  console.log('\n[4] Codex cancel kills the waiting process');
  {
    const bin = script(`
const a = process.argv.slice(2);
if (a[0] === 'login' && a[1] === '--device-auth') {
  process.stdout.write('https://auth.openai.com/codex/device\\n');
  process.stdout.write('code ABCD-1234\\n');
  setInterval(() => {}, 1000);
} else {
  process.stdout.write('Logged in using ChatGPT\\n');
  process.exit(0);
}
`);
    const started = Date.now();
    const { p, events } = run({ agentId: 'codex', binPath: bin, timeoutMs: 60000 });
    await until(() => events.some((e) => e.type === 'login_url'), 4000);
    const c = login.cancel('codex');
    const r = await p;
    check('cancel accepted', c.ok === true, JSON.stringify(c));
    check('result is canceled', r.canceled === true && r.ok === false, JSON.stringify(r));
    check('cancel does not wait for the timeout', Date.now() - started < 5000, (Date.now() - started) + 'ms');
    check('terminal event is canceled',
      events.some((e) => e.type === 'login_state' && e.state === 'canceled'),
      JSON.stringify(events.slice(-2)));
  }

  const wbBody = `
const readline = require('readline');
const args = process.argv.slice(2);
if (!args.includes('--serve') || !args.includes('--acp')) process.exit(2);
process.stdout.write('Server listening on http://127.0.0.1:0\\n');
process.stdout.write('Password supersecret123\\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch (_) { return; }
  if (m.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: m.id,
      result: {
        protocolVersion: 1,
        authMethods: [
          { id: 'iOA', name: 'Login with iOA' },
          { id: 'external', name: 'Login with Google/Github' },
        ],
      },
    }) + '\\n');
  } else if (m.method === 'authenticate') {
    process.stderr.write('Opening browser for login...\\n');
    setTimeout(() => {
      if (m.params.methodId === 'iOA') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0', id: m.id,
          result: { ok: true, user: { name: 'Tester', email: 'tester@example.com' }, accessToken: 'do-not-leak' },
        }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0', id: m.id,
          error: { code: 401, message: 'Authentication failed' },
        }) + '\\n');
      }
    }, 150);
  }
});
setInterval(() => {}, 1000);
`;

  console.log('\n[5] WorkBuddy ACP: real methods, success, no password leak');
  {
    const bin = script(wbBody);
    const { p, events } = run({ agentId: 'workbuddy', binPath: bin });
    await until(() => events.some((e) => e.type === 'login_methods'), 5000);
    const mEv = events.find((e) => e.type === 'login_methods');
    check('CLI auth methods are surfaced', mEv && mEv.methods.length === 2 &&
      mEv.methods[0].id === 'iOA', JSON.stringify(mEv));
    const pick = login.chooseMethod('workbuddy', 'iOA');
    check('method selection is validated by id', pick.ok === true, JSON.stringify(pick));
    const r = await p;
    check('login succeeds', r.ok === true && r.status === 'success', JSON.stringify(r));
    check('account is reported without tokens',
      /Tester/.test(r.account || '') && !/do-not-leak/.test(r.account || ''), r.account);
    const blob = JSON.stringify(events) + JSON.stringify(r);
    check('local HTTP password never reaches the UI',
      !/supersecret123/.test(blob), blob.slice(0, 200));
    check('access token is never forwarded', !/do-not-leak/.test(blob), blob.slice(0, 200));
    check('invalid method ids are refused',
      login.chooseMethod('workbuddy', 'iOA').ok === false, 'no waiting flow');
  }

  console.log('\n[6] WorkBuddy ACP: auth error is not success');
  {
    const bin = script(wbBody);
    const { p, events } = run({ agentId: 'workbuddy', binPath: bin });
    await until(() => events.some((e) => e.type === 'login_methods'), 5000);
    login.chooseMethod('workbuddy', 'external');
    const r = await p;
    check('not marked ok', r.ok === false, JSON.stringify(r));
    check('CLI error text is kept', /Authentication failed/.test(r.error || ''), r.error);
    check('terminal event is failed',
      events.some((e) => e.type === 'login_state' && e.state === 'failed'),
      JSON.stringify(events.slice(-2)));
    check('password still absent', !/supersecret123/.test(JSON.stringify(events) + JSON.stringify(r)));
  }

  console.log('\n[7] WorkBuddy cancel while choosing a method');
  {
    const bin = script(wbBody);
    const { p, events } = run({ agentId: 'workbuddy', binPath: bin, timeoutMs: 60000 });
    await until(() => events.some((e) => e.type === 'login_methods'), 5000);
    const c = login.cancel('workbuddy');
    const r = await p;
    check('cancel accepted', c.ok === true, JSON.stringify(c));
    check('result is canceled', r.canceled === true, JSON.stringify(r));
    check('waiting selection is released',
      events.some((e) => e.type === 'login_state' && e.state === 'canceled'),
      JSON.stringify(events.slice(-2)));
  }

  console.log('\n[8] URL allowlist and redaction');
  {
    check('official Codex URL allowed', login.isOfficialLoginUrl('https://auth.openai.com/codex/device'));
    check('lookalike host refused', !login.isOfficialLoginUrl('https://auth.openai.com.evil.example/x'));
    check('http refused', !login.isOfficialLoginUrl('http://auth.openai.com/codex/device'));
    const r = login._redact('Password abc123 and access_token=zzz Bearer qqq');
    check('password redacted', !/abc123/.test(r), r);
    check('token redacted', !/zzz/.test(r) && !/qqq/.test(r), r);
  }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\n' + '='.repeat(62));
  console.log(' LOGIN RESULT: ' + passed + '/' + results.length + ' passed' +
    (failed ? ', ' + failed + ' FAILED' : ''));
  console.log('='.repeat(62));
  if (failed) {
    for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
  }
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error('login test crashed:', err && err.stack || err);
  try { login.cancel(); } catch (_) { /* ignore */ }
  process.exit(2);
});
