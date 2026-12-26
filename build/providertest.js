#!/usr/bin/env node
'use strict';
/**
 * Provider / model-integration contract tests.
 *
 * These tests are hermetic: every HTTP call goes to a local mock server, every
 * file operation goes to a temp directory. Nothing here contacts a real model
 * provider and nothing touches the user's biteam.json.
 *
 *   node build/providertest.js
 *
 * Covered:
 *   - the presets the user can pick (and the ones we refuse to invent)
 *   - provider normalization: keys are never part of a provider record
 *   - keyvault encryption / honest plaintext fallback / corrupt ciphertext
 *   - safe tools: path containment, reviewer read-only, command gating
 *   - OpenAI / Anthropic / Gemini wire formats, including tool loops
 *   - error taxonomy and the "model rejects tools" degradation
 *   - full build-review orchestration with API assistants: PASS, one FAIL
 *     rework, and unverified (no rework)
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const providers = require(path.join(ROOT, 'electron', 'providers'));
const { createToolbox, describeCall } = require(path.join(ROOT, 'electron', 'project-tools'));
const keyvault = require(path.join(ROOT, 'electron', 'keyvault'));
const { Store } = require(path.join(ROOT, 'electron', 'store'));
const { orchestrate } = require(path.join(ROOT, 'electron', 'orchestrator'));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name +
    (detail ? '  — ' + String(detail).slice(0, 140) : ''));
}
function section(title) {
  console.log('\n[' + title + ']');
}
function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-prov-' + tag + '-'));
}

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', async () => {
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
        try {
          const out = await handler(record, requests);
          if (!out) {
            res.writeHead(204);
            res.end();
            return;
          }
          if (out.sse != null) {
            res.writeHead(out.status || 200, Object.assign({
              'content-type': 'text/event-stream',
              'cache-control': 'no-store',
            }, out.headers || {}));
            const chunks = Array.isArray(out.sse) ? out.sse : [out.sse];
            for (const chunk of chunks) res.write(chunk);
            res.end();
            return;
          }
          res.writeHead(out.status || 200, Object.assign(
            { 'content-type': 'application/json' }, out.headers || {}));
          res.end(JSON.stringify(out.body === undefined ? {} : out.body));
        } catch (err) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: String(err && err.message || err) } }));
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

/** One Server-Sent Events frame, exactly as an OpenAI-compatible gateway sends it. */
function sse(obj) {
  return 'data: ' + (typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n\n';
}

function providerAt(base, dialect, extra) {
  return Object.assign({
    id: 'prov_mock',
    name: '本地 Mock',
    preset: 'custom',
    dialect: dialect || 'openai',
    baseUrl: base,
    models: ['mock-model'],
    defaultModel: 'mock-model',
  }, extra || {});
}

function read(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; }
}

async function main() {
  /* ------------------------------------------------------------- presets */
  section('1 presets and endpoint mapping');
  const ids = providers.PRESETS.map((p) => p.id);
  const expected = [
    'moonshot', 'ark', 'zai', 'zhipu', 'dashscope', 'openai', 'anthropic',
    'opencode', 'deepseek', 'openrouter', 'siliconflow', 'gemini', 'ollama',
    'lmstudio', 'custom',
  ];
  check('every requested provider has a preset',
    expected.every((id) => ids.indexOf(id) !== -1), expected.filter((id) => ids.indexOf(id) < 0).join(','));
  check('no fabricated preset for products without a public model API',
    ['workbuddy', 'cursor', 'qoder'].every((id) => ids.indexOf(id) === -1), ids.join(','));
  check('Ark uses the OpenAI-compatible v3 path',
    providers.presetById('ark').baseUrl === 'https://ark.cn-beijing.volces.com/api/v3',
    providers.presetById('ark').baseUrl);
  check('Moonshot / Z.ai / DashScope / OpenCode endpoints are preserved',
    providers.presetById('moonshot').baseUrl === 'https://api.moonshot.cn/v1' &&
    providers.presetById('zai').baseUrl === 'https://api.z.ai/api/paas/v4' &&
    providers.presetById('dashscope').baseUrl === 'https://dashscope.aliyuncs.com/compatible-mode/v1' &&
    providers.presetById('opencode').baseUrl === 'https://opencode.ai/inference/openai/v1', '');
  check('domestic presets keep their own domains and OpenAI protocol',
    ['zhipu', 'deepseek', 'siliconflow'].every((id) => {
      const p = providers.presetById(id);
      return p && p.dialect === 'openai' && /^https:\/\//.test(p.baseUrl);
    }) &&
    providers.presetById('zhipu').baseUrl === 'https://open.bigmodel.cn/api/paas/v4' &&
    providers.presetById('deepseek').baseUrl === 'https://api.deepseek.com/v1' &&
    providers.presetById('siliconflow').baseUrl === 'https://api.siliconflow.cn/v1', '');
  const dsPreset = providers.presetById('deepseek');
  check('DeepSeek preset uses the current official model names',
    dsPreset.models.join(',') === 'deepseek-chat,deepseek-reasoner' &&
      dsPreset.requiresKey === true,
    JSON.stringify({ models: dsPreset.models, requiresKey: dsPreset.requiresKey }));
  check('DeepSeek paid preset points at the no-key local Harness route',
    /免费/.test(dsPreset.note) && /Harness/.test(dsPreset.note) && /不需要填/.test(dsPreset.note),
    dsPreset.note);
  check('every domestic preset resolves to its own chat and /models endpoint',
    ['moonshot', 'ark', 'zai', 'zhipu', 'dashscope', 'deepseek', 'siliconflow'].every((id) => {
      const p = providers.normalizeProvider(providers.presetById(id));
      return providers.chatEndpoint(p, 'm') === p.baseUrl + '/chat/completions' &&
        providers.modelsEndpoint(p) === p.baseUrl + '/models';
    }), '');
  check('a pasted full endpoint is accepted like its base URL',
    (function () {
      const pasted = providers.normalizeProvider({
        name: 'x', preset: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1/chat/completions',
      });
      return pasted.baseUrl === 'https://api.deepseek.com/v1' &&
        providers.chatEndpoint(pasted, 'deepseek-chat') ===
          'https://api.deepseek.com/v1/chat/completions' &&
        providers.modelsEndpoint(pasted) === 'https://api.deepseek.com/v1/models';
    })(), '');
  check('pasted Anthropic / Gemini call endpoints are normalized too',
    providers.normalizeProvider({
      name: 'a', preset: 'anthropic', baseUrl: 'https://api.anthropic.com/v1/messages',
    }).baseUrl === 'https://api.anthropic.com/v1' &&
    providers.normalizeProvider({
      name: 'g', preset: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent',
    }).baseUrl === 'https://generativelanguage.googleapis.com/v1beta', '');
  check('presets() returns a copy, not the shared table',
    providers.presets() !== providers.PRESETS &&
    (function () {
      const copy = providers.presets();
      copy[0].models.push('MUTATED');
      return providers.PRESETS[0].models.indexOf('MUTATED') === -1;
    })(), '');
  check('OpenAI chat endpoint is appended exactly once',
    providers.chatEndpoint({ dialect: 'openai', baseUrl: 'https://x/v1/chat/completions' }, 'm') ===
      'https://x/v1/chat/completions' &&
    providers.chatEndpoint({ dialect: 'openai', baseUrl: 'https://x/v1' }, 'm') ===
      'https://x/v1/chat/completions', '');
  check('Anthropic and Gemini endpoints use their native paths',
    providers.chatEndpoint({ dialect: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' }, 'claude') ===
      'https://api.anthropic.com/v1/messages' &&
    providers.chatEndpoint({ dialect: 'gemini', baseUrl: 'https://g/v1beta' }, 'models/gemini-x') ===
      'https://g/v1beta/models/gemini-x:generateContent', '');
  check('auth headers are dialect-specific',
    providers.authHeaders({ dialect: 'openai' }, 'K').authorization === 'Bearer K' &&
    providers.authHeaders({ dialect: 'anthropic' }, 'K')['x-api-key'] === 'K' &&
    providers.authHeaders({ dialect: 'anthropic' }, 'K')['anthropic-version'] &&
    providers.authHeaders({ dialect: 'gemini' }, 'K')['x-goog-api-key'] === 'K', '');
  check('classifyError keeps failures actionable',
    providers.classifyError(401, '') === 'auth' &&
    providers.classifyError(429, '') === 'quota' &&
    providers.classifyError(404, '') === 'model' &&
    providers.classifyError(0, '', { network: true }) === 'network' &&
    providers.classifyError(0, '', { timeout: true }) === 'stall', '');

  /* ------------------------------------------------------ normalization */
  section('2 provider records never carry secrets');
  const polluted = providers.normalizeProvider({
    id: 'prov_x',
    name: '测试',
    preset: 'moonshot',
    baseUrl: 'https://api.moonshot.cn/v1/',
    models: ['kimi-k2', 'kimi-k2', ' kimi-k2-turbo ', ''],
    defaultModel: 'kimi-k2-turbo',
    apiKey: 'sk-SHOULD-NOT-SURVIVE',
    key: 'sk-ALSO-NOT',
    hasKey: true,
    encrypted: 'ciphertext',
    secret: 'nope',
  });
  check('normalizeProvider strips apiKey/key/hasKey/ciphertext',
    !('apiKey' in polluted) && !('key' in polluted) && !('hasKey' in polluted) &&
    !('encrypted' in polluted) && !('secret' in polluted) &&
    JSON.stringify(polluted).indexOf('SHOULD-NOT-SURVIVE') === -1, JSON.stringify(polluted));
  check('normalizeProvider dedupes models and keeps the default model',
    polluted.defaultModel === 'kimi-k2-turbo' &&
    polluted.models.filter((m) => m === 'kimi-k2').length === 1 &&
    polluted.models.indexOf('kimi-k2-turbo') !== -1 &&
    polluted.models.indexOf('') === -1, polluted.models.join(','));
  check('normalizeProvider trims trailing slashes from the base URL',
    polluted.baseUrl === 'https://api.moonshot.cn/v1', polluted.baseUrl);
  check('publicView exposes only key state flags',
    (function () {
      const v = providers.publicView(polluted, { has: true, encrypted: true, mode: 'safeStorage' });
      return v.hasKey === true && v.keyEncrypted === true && v.keyMode === 'safeStorage' &&
        !('apiKey' in v) && !('key' in v) && !('v' in v);
    })(), '');
  check('validateProvider rejects missing name/url and non-http protocols',
    providers.validateProvider({ name: '', baseUrl: 'https://x' }).ok === false &&
    providers.validateProvider({ name: 'x', baseUrl: '' }).ok === false &&
    providers.validateProvider({ name: 'x', baseUrl: 'file:///etc/passwd' }).ok === false &&
    providers.validateProvider({ name: 'x', baseUrl: 'https://x/v1' }).ok === true, '');
  check('Gemini base URL with /openai suffix is rejected, not silently rewritten',
    providers.validateProvider({
      name: 'g', dialect: 'gemini', baseUrl: 'https://g/v1beta/openai',
    }).ok === false, '');
  check('credentials embedded in the base URL are rejected, not persisted',
    providers.validateProvider({
      name: 'x', baseUrl: 'https://user:secret@api.example.com/v1',
    }).ok === false &&
      providers.validateProvider({
        name: 'x', baseUrl: 'https://api.example.com/v1@not-a-user',
      }).ok === true, '');

  /* ---------------------------------------------------- store isolation */
  section('3 provider state isolation');
  const storeDir = tmpdir('store');
  const store = new Store(storeDir);
  const st = store.get();
  st.providers = [Object.assign({}, polluted, {
    apiKey: 'sk-STORE-LEAK', key: 'sk-STORE-LEAK-2', v: 'cipher',
  })];
  store.save();
  const stateFile = path.join(storeDir, 'biteam.json');
  const stateText = read(stateFile) || '';
  check('biteam.json never contains a provider key',
    stateText.indexOf('sk-STORE-LEAK') === -1 && stateText.indexOf('cipher') === -1, '');
  const savedFile = JSON.parse(stateText);
  check('providers are persisted after sanitization',
    Array.isArray(savedFile.providers) && savedFile.providers.length === 1 &&
    !('apiKey' in savedFile.providers[0]), JSON.stringify(savedFile.providers[0]));
  const beforePatch = JSON.stringify(store.get().providers);
  store.patch({ providers: [{ id: 'evil', name: 'evil', baseUrl: 'https://evil.example' }] });
  check('a renderer-style patch cannot rewrite providers',
    JSON.stringify(store.get().providers) === beforePatch, '');
  fs.rmSync(storeDir, { recursive: true, force: true });

  const recDir = tmpdir('recover');
  fs.writeFileSync(path.join(recDir, 'biteam.json'), JSON.stringify({
    version: 2,
    rooms: [{
      id: 'room_rec', name: '中断恢复', projectDir: '',
      messages: [{
        id: 'msg_rec', role: 'assistant', name: '助手', ts: 1,
        status: 'running', text: '', meta: {},
      }],
    }],
    settings: {},
  }));
  const recStore = new Store(recDir);
  const recMsg = recStore.get().rooms[0].messages[0];
  check('an interrupted running message is recovered honestly',
    recMsg.status === 'cancelled' && recMsg.meta.interrupted === true &&
      /中断/.test(recMsg.meta.error || ''), JSON.stringify(recMsg));
  const recDisk = JSON.parse(read(path.join(recDir, 'biteam.json')) || '{}');
  check('the recovered status is persisted, not just in memory',
    recDisk.rooms && recDisk.rooms[0].messages[0].status === 'cancelled', '');
  fs.rmSync(recDir, { recursive: true, force: true });

  /* ----------------------------------------------------------- keyvault */
  section('4 keyvault: encrypted storage, honest fallback');
  const kvDir = tmpdir('vault');
  const fakeSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: (b) => {
      const s = b.toString('utf8');
      if (s.indexOf('ENC:') !== 0) throw new Error('bad ciphertext');
      return s.slice(4);
    },
  };
  const vault = keyvault.createVault({ dir: kvDir, safeStorage: fakeSafe });
  const setInfo = vault.set('prov_a', 'sk-vault-secret');
  check('safeStorage mode reports encrypted',
    setInfo.encrypted === true && vault.info('prov_a').encrypted === true &&
    vault.info('prov_a').mode === 'safeStorage', JSON.stringify(vault.info('prov_a')));
  check('key round-trips through the vault', vault.get('prov_a') === 'sk-vault-secret', '');
  const vaultText = read(vault.file) || '';
  check('secrets.json does not contain the raw key or biteam state',
    vaultText.indexOf('sk-vault-secret') === -1 && vaultText.indexOf('"assistants"') === -1, '');
  if (process.platform !== 'win32') {
    const mode = fs.statSync(vault.file).mode & 0o777;
    check('secrets.json is written 0600', mode === 0o600, 'mode=' + mode.toString(8));
  }
  const tampered = JSON.parse(vaultText);
  tampered.providers.prov_a.v = Buffer.from('not-a-cipher').toString('base64');
  fs.writeFileSync(vault.file, JSON.stringify(tampered));
  const vault2 = keyvault.createVault({ dir: kvDir, safeStorage: fakeSafe });
  check('undecryptable ciphertext is treated as missing, not crashed',
    vault2.get('prov_a') === '' && vault2.info('prov_a').has === false, '');

  const fallbackDir = tmpdir('vault-plain');
  const noSafe = {
    isEncryptionAvailable: () => false,
    encryptString: () => { throw new Error('must not be called'); },
    decryptString: () => { throw new Error('must not be called'); },
  };
  const plainVault = keyvault.createVault({ dir: fallbackDir, safeStorage: noSafe });
  const plainInfo = plainVault.set('prov_b', 'sk-plain-secret');
  check('no OS encryption falls back to base64 with an honest mode',
    plainInfo.encrypted === false && plainVault.info('prov_b').mode === 'plain' &&
    plainVault.status().mode === 'plaintext-fallback' &&
    plainVault.status().encryptionAvailable === false, '');
  check('plaintext fallback still round-trips', plainVault.get('prov_b') === 'sk-plain-secret', '');
  const plainText = read(plainVault.file) || '';
  check('plaintext fallback is not a raw key on disk (and says so in status)',
    plainText.indexOf('sk-plain-secret') === -1 &&
    plainText.indexOf(Buffer.from('sk-plain-secret').toString('base64')) !== -1, '');
  const failingSafe = {
    isEncryptionAvailable: () => true,
    encryptString: () => { throw new Error('keychain locked'); },
    decryptString: () => '',
  };
  const failingVault = keyvault.createVault({ dir: tmpdir('vault-fail'), safeStorage: failingSafe });
  let threw = false;
  try { failingVault.set('prov_c', 'sk-secret'); } catch (_) { threw = true; }
  check('an encryption failure never silently downgrades to plaintext',
    threw && failingVault.info('prov_c').has === false, '');
  fs.rmSync(kvDir, { recursive: true, force: true });
  fs.rmSync(fallbackDir, { recursive: true, force: true });

  /* -------------------------------------------------------------- tools */
  section('5 project tools: containment and read-only');
  const toolRoot = tmpdir('tools');
  const outside = tmpdir('outside');
  fs.writeFileSync(path.join(toolRoot, 'a.txt'), 'alpha\nbeta\n');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE');
  fs.mkdirSync(path.join(toolRoot, 'sub'));
  const producerBox = createToolbox({ root: toolRoot, readOnly: false, autoApprove: false });
  const reviewerBox = createToolbox({ root: toolRoot, readOnly: true, autoApprove: false });
  const readRes = await producerBox.run('read_file', { path: 'a.txt' });
  check('read_file returns numbered text', readRes.indexOf('1| alpha') !== -1, readRes.split('\n')[0]);
  check('read_file refuses ../ escape',
    (await producerBox.run('read_file', { path: '../' + path.basename(outside) + '/secret.txt' }))
      .indexOf('ERROR') === 0, '');
  check('read_file refuses an absolute path outside the root',
    (await producerBox.run('read_file', { path: path.join(outside, 'secret.txt') }))
      .indexOf('ERROR') === 0, '');
  check('write_file refuses ../ escape and writes nothing',
    (await producerBox.run('write_file', { path: '../escape.txt', content: 'X' })).indexOf('ERROR') === 0 &&
    !fs.existsSync(path.join(toolRoot, '..', 'escape.txt')), '');
  check('write_file creates parent directories inside the root',
    (await producerBox.run('write_file', { path: 'sub/new.txt', content: 'ok' })).indexOf('ERROR') !== 0 &&
    read(path.join(toolRoot, 'sub', 'new.txt')) === 'ok', '');
  check('reviewer toolbox has no write_file definition',
    reviewerBox.names.has('write_file') === false && producerBox.names.has('write_file') === true,
    Array.from(reviewerBox.names).join(','));
  check('reviewer cannot invoke write_file even directly',
    (await reviewerBox.run('write_file', { path: 'x.txt', content: 'X' })).indexOf('ERROR') === 0 &&
    !fs.existsSync(path.join(toolRoot, 'x.txt')), '');
  check('run_command stays unavailable without auto-approve',
    producerBox.names.has('run_command') === false &&
    (await producerBox.run('run_command', { command: 'echo hi' })).indexOf('ERROR') === 0, '');
  const autoBox = createToolbox({ root: toolRoot, autoApprove: true });
  check('run_command is exposed only with auto-approve',
    autoBox.names.has('run_command') === true &&
    (await autoBox.run('run_command', { command: 'echo tool-ok' })).indexOf('tool-ok') !== -1, '');
  const reviewerAutoBox = createToolbox({ root: toolRoot, readOnly: true, autoApprove: true });
  check('a reviewer gets no write_file or shell even with auto-approve on',
    reviewerAutoBox.names.has('write_file') === false &&
    reviewerAutoBox.names.has('run_command') === false &&
    (await reviewerAutoBox.run('run_command', { command: 'echo SHOULD-NOT-RUN' }))
      .indexOf('ERROR') === 0, Array.from(reviewerAutoBox.names).join(','));
  check('describeCall never includes file contents or command output',
    (function () {
      const s = describeCall('write_file', { path: 'a.txt', content: 'DO-NOT-LOG' });
      return s.indexOf('DO-NOT-LOG') === -1 && s.indexOf('a.txt') !== -1;
    })(), '');

  /* ------------------------------------------------------ OpenAI dialect */
  section('6 OpenAI-compatible tool loop');
  const oaRoot = tmpdir('openai');
  fs.writeFileSync(path.join(oaRoot, 'in.txt'), 'INPUT');
  const oa = await startServer((req, all) => {
    const body = req.body || {};
    const hasToolResult = (body.messages || []).some((m) => m.role === 'tool');
    if (!hasToolResult) {
      return {
        body: {
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'call_1', type: 'function',
                function: {
                  name: 'write_file',
                  arguments: JSON.stringify({ path: 'out.txt', content: 'hello-from-tool' }),
                },
              }],
            },
          }],
          usage: { prompt_tokens: 11, completion_tokens: 7 },
        },
      };
    }
    return {
      body: {
        choices: [{ message: { content: '已写入 out.txt。' } }],
        usage: { prompt_tokens: 20, completion_tokens: 5 },
      },
    };
  });
  try {
    const events = [];
    const res = await providers.runTurn({
      provider: providerAt(oa.base, 'openai'),
      apiKey: 'sk-openai-test',
      model: 'mock-model',
      prompt: '写文件',
      system: 'SYS-PROMPT',
      cwd: oaRoot,
      onEvent: (e) => events.push(e),
    });
    check('OpenAI turn succeeds and returns final text',
      res.ok === true && /已写入/.test(res.text), res.error || res.text);
    check('OpenAI request carries Bearer key and system message',
      oa.requests[0].headers.authorization === 'Bearer sk-openai-test' &&
      oa.requests[0].body.messages[0].role === 'system' &&
      oa.requests[0].body.messages[0].content === 'SYS-PROMPT', '');
    check('OpenAI tools are offered with function schemas',
      Array.isArray(oa.requests[0].body.tools) &&
      oa.requests[0].body.tools.some((t) => t.function && t.function.name === 'write_file'), '');
    check('OpenAI tool call actually wrote the file',
      read(path.join(oaRoot, 'out.txt')) === 'hello-from-tool', '');
    check('OpenAI tool result is sent back with the call id',
      oa.requests[1].body.messages.some((m) =>
        m.role === 'tool' && m.tool_call_id === 'call_1' && /已写入 out\.txt/.test(m.content)), '');
    check('tool events are emitted without content leakage',
      events.some((e) => e.type === 'tool' && e.name === 'write_file') &&
      !events.some((e) => JSON.stringify(e).indexOf('hello-from-tool') !== -1), '');
    check('usage from both requests is aggregated',
      res.usage && res.usage.input === 31 && res.usage.output === 12, JSON.stringify(res.usage));
  } finally {
    await oa.close();
  }
  fs.rmSync(oaRoot, { recursive: true, force: true });

  section('6b long productive tool work survives; real loops still stop');
  check('the old 16-round cap is gone', providers.MAX_TOOL_STEPS >= 32,
    'MAX_TOOL_STEPS=' + providers.MAX_TOOL_STEPS);
  // 20 distinct reads > the old cap of 16. This must complete normally.
  const longRoot = tmpdir('longloop');
  for (let i = 1; i <= 20; i++) fs.writeFileSync(path.join(longRoot, 'f' + i + '.txt'), 'VALUE-' + i);
  const longSrv = await startServer((req, all) => {
    const n = all.length;
    if (n <= 20) {
      return {
        body: {
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'call_' + n, type: 'function',
                function: { name: 'read_file', arguments: JSON.stringify({ path: 'f' + n + '.txt' }) },
              }],
            },
          }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        },
      };
    }
    return { body: { choices: [{ message: { content: '二十个文件都读完了。' } }] } };
  });
  try {
    const res = await providers.runTurn({
      provider: providerAt(longSrv.base, 'openai'), apiKey: 'k', model: 'm',
      prompt: '读二十个文件', cwd: longRoot, timeoutSec: 60,
    });
    check('a 20-round productive tool turn completes instead of being cut off',
      res.ok === true && /二十个文件/.test(res.text) && longSrv.requests.length === 21,
      res.error || (longSrv.requests.length + ' requests'));
  } finally {
    await longSrv.close();
    fs.rmSync(longRoot, { recursive: true, force: true });
  }

  // A model that asks for the same read forever must stop early, with a
  // sentence that says why — not after silently burning the whole budget.
  const repeatRoot = tmpdir('repeatloop');
  fs.writeFileSync(path.join(repeatRoot, 'x.txt'), 'SAME-CONTENT');
  const repeatSrv = await startServer(() => ({
    body: {
      choices: [{
        message: {
          content: '',
          tool_calls: [{
            id: 'call_same', type: 'function',
            function: { name: 'read_file', arguments: JSON.stringify({ path: 'x.txt' }) },
          }],
        },
      }],
    },
  }));
  try {
    const res = await providers.runTurn({
      provider: providerAt(repeatSrv.base, 'openai'), apiKey: 'k', model: 'm',
      prompt: 'loop', cwd: repeatRoot, timeoutSec: 60,
    });
    check('OpenAI repeated identical tool results stop as a loop',
      res.ok === false && res.errorKind === 'tools' &&
        /完全相同的工具结果/.test(res.error) && repeatSrv.requests.length === 4,
      repeatSrv.requests.length + ' requests ' + res.error);
  } finally {
    await repeatSrv.close();
  }

  const repeatAnt = await startServer(() => ({
    body: {
      content: [{ type: 'tool_use', id: 'tu_same', name: 'read_file', input: { path: 'x.txt' } }],
    },
  }));
  try {
    const res = await providers.runTurn({
      provider: providerAt(repeatAnt.base, 'anthropic'), apiKey: 'k', model: 'm',
      prompt: 'loop', cwd: repeatRoot, timeoutSec: 60,
    });
    check('Anthropic repeated identical tool results stop as a loop',
      res.ok === false && res.errorKind === 'tools' &&
        /完全相同的工具结果/.test(res.error) && repeatAnt.requests.length === 4,
      repeatAnt.requests.length + ' requests ' + res.error);
  } finally {
    await repeatAnt.close();
  }

  const repeatGem = await startServer(() => ({
    body: {
      candidates: [{
        content: {
          parts: [{ functionCall: { name: 'read_file', args: { path: 'x.txt' } } }],
        },
        finishReason: 'STOP',
      }],
    },
  }));
  try {
    const res = await providers.runTurn({
      provider: providerAt(repeatGem.base, 'gemini'), apiKey: 'k', model: 'm',
      prompt: 'loop', cwd: repeatRoot, timeoutSec: 60,
    });
    check('Gemini repeated identical tool results stop as a loop',
      res.ok === false && res.errorKind === 'tools' &&
        /完全相同的工具结果/.test(res.error) && repeatGem.requests.length === 4,
      repeatGem.requests.length + ' requests ' + res.error);
  } finally {
    await repeatGem.close();
    fs.rmSync(repeatRoot, { recursive: true, force: true });
  }

  // A model that keeps asking for *different* files is making progress, so the
  // repetition guard must not fire; the absolute call budget is the backstop.
  const manyRoot = tmpdir('manycalls');
  const manySrv = await startServer((req, all) => {
    const n = (all.length - 1) * 3;
    return {
      body: {
        choices: [{
          message: {
            content: '',
            tool_calls: [0, 1, 2].map((j) => ({
              id: 'call_' + n + '_' + j, type: 'function',
              function: {
                name: 'read_file',
                arguments: JSON.stringify({ path: 'missing-' + (n + j) + '.txt' }),
              },
            })),
          },
        }],
      },
    };
  });
  try {
    const res = await providers.runTurn({
      provider: providerAt(manySrv.base, 'openai'), apiKey: 'k', model: 'm',
      prompt: 'keep reading', cwd: manyRoot, timeoutSec: 60,
    });
    check('the absolute call budget stops an endless but non-repeating loop',
      res.ok === false && res.errorKind === 'tools' &&
        /96 次上限/.test(res.error) && manySrv.requests.length === 32,
      manySrv.requests.length + ' requests ' + res.error);
  } finally {
    await manySrv.close();
    fs.rmSync(manyRoot, { recursive: true, force: true });
  }

  section('6c OpenAI SSE streaming, fragmented tool calls, transient retry');
  const streamRoot = tmpdir('stream');
  fs.writeFileSync(path.join(streamRoot, 'in.txt'), 'STREAM-INPUT');
  const streamSrv = await startServer((req) => {
    const body = req.body || {};
    if (body.stream !== true) {
      return { status: 400, body: { error: { message: 'this client must request a stream' } } };
    }
    const hasToolResult = (body.messages || []).some((m) => m.role === 'tool');
    if (!hasToolResult) {
      return {
        sse: [
          sse({ choices: [{ delta: { role: 'assistant', content: '先' } }] }),
          sse({ choices: [{ delta: { content: '读文件，' } }] }),
          // A real gateway splits one tool call over several frames. The pieces
          // must be joined by `index`, not treated as separate calls.
          sse({
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0, id: 'call_s1', type: 'function',
                  function: { name: 'read_file', arguments: '{"path":"in.t' },
                }],
              },
            }],
          }),
          sse({
            choices: [{
              delta: { tool_calls: [{ index: 0, function: { arguments: 'xt"}' } }] },
            }],
          }),
          sse({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
          sse({ choices: [{ delta: {} }], usage: { prompt_tokens: 5, completion_tokens: 2 } }),
          sse('[DONE]'),
        ],
      };
    }
    return {
      sse: [
        sse({ choices: [{ delta: { content: '流式完成。' } }] }),
        sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        sse('[DONE]'),
      ],
    };
  });
  try {
    const streamEvents = [];
    const sres = await providers.runTurn({
      provider: providerAt(streamSrv.base, 'openai'), apiKey: 'k', model: 'm',
      prompt: '流式读文件', cwd: streamRoot, timeoutSec: 60,
      onEvent: (e) => streamEvents.push(e),
    });
    check('SSE deltas assemble into the final answer',
      sres.ok === true && /先读文件，/.test(sres.text) && /流式完成/.test(sres.text),
      sres.error || sres.text);
    check('the request really asks for an event stream',
      streamSrv.requests.length === 2 && streamSrv.requests[0].body.stream === true &&
        /text\/event-stream/.test(streamSrv.requests[0].headers.accept || ''), '');
    check('tool_calls split across frames are reassembled by index',
      streamSrv.requests[1].body.messages.some((m) =>
        m.role === 'tool' && m.tool_call_id === 'call_s1' && /STREAM-INPUT/.test(m.content)), '');
    check('streamed text is forwarded to the UI while it arrives',
      streamEvents.filter((e) => e.type === 'delta').map((e) => e.text).join('')
        .indexOf('先读文件，') !== -1, '');
    check('usage from a streaming frame is kept',
      sres.usage && sres.usage.input === 5 && sres.usage.output === 2, JSON.stringify(sres.usage));
  } finally {
    await streamSrv.close();
    fs.rmSync(streamRoot, { recursive: true, force: true });
  }

  const downgradeSrv = await startServer((req) => {
    if (req.body.stream === true) {
      return { status: 400, body: { error: { message: 'stream is not supported; set stream=false' } } };
    }
    return { body: { choices: [{ message: { content: '整段返回成功。' } }] } };
  });
  try {
    const dres = await providers.runTurn({
      provider: providerAt(downgradeSrv.base, 'openai'), apiKey: 'k', model: 'm',
      prompt: 'P', cwd: '',
    });
    check('a gateway that rejects stream=true falls back to a whole JSON body',
      dres.ok === true && /整段返回/.test(dres.text) && downgradeSrv.requests.length === 2 &&
        downgradeSrv.requests[0].body.stream === true && downgradeSrv.requests[1].body.stream === false,
      dres.error || (downgradeSrv.requests.length + ' requests'));
    check('stream downgrade is disclosed as a warning, not hidden',
      /不支持流式/.test(dres.warning || ''), dres.warning || '');
  } finally {
    await downgradeSrv.close();
  }

  let retryCalls = 0;
  const retrySrv = await startServer(() => {
    retryCalls += 1;
    if (retryCalls === 1) return { status: 429, body: { error: { message: 'rate limited' } } };
    return { body: { choices: [{ message: { content: '重试后成功。' } }] } };
  });
  try {
    const rres = await providers.runTurn({
      provider: providerAt(retrySrv.base, 'openai'), apiKey: 'k', model: 'm',
      prompt: 'P', cwd: '',
    });
    check('429 is retried once and the turn still completes',
      rres.ok === true && /重试后成功/.test(rres.text) && retrySrv.requests.length === 2,
      rres.error || (retrySrv.requests.length + ' requests'));
  } finally {
    await retrySrv.close();
  }

  section('6d intra-turn tool concurrency keeps reads parallel and writes ordered');
  const parEvents = [];
  const parDelay = (ms) => new Promise((r) => setTimeout(r, ms));
  const parToolbox = {
    defs: [],
    async run(name, args) {
      const label = name + ':' + args.path;
      parEvents.push('start:' + label);
      await parDelay(name === 'read_file' ? 120 : 60);
      parEvents.push('end:' + label);
      return name === 'read_file' ? 'TEXT-' + args.path : 'WROTE-' + args.path;
    },
  };
  const ran = await providers.runToolCalls([
    { id: '1', name: 'read_file', args: { path: 'a' } },
    { id: '2', name: 'read_file', args: { path: 'b' } },
    { id: '3', name: 'write_file', args: { path: 'c' } },
    { id: '4', name: 'read_file', args: { path: 'd' } },
  ], parToolbox, () => {}, { observe: () => '' }, null);
  check('two independent reads overlap instead of waiting one by one',
    parEvents.indexOf('start:read_file:b') < parEvents.indexOf('end:read_file:a'),
    parEvents.join(' '));
  check('a write waits for the preceding reads, and the following read waits for the write',
    parEvents.indexOf('start:write_file:c') > parEvents.indexOf('end:read_file:b') &&
      parEvents.indexOf('start:read_file:d') > parEvents.indexOf('end:write_file:c'),
    parEvents.join(' '));
  check('results keep the model\'s original call order',
    ran.results.length === 4 && ran.results[0] === 'TEXT-a' && ran.results[1] === 'TEXT-b' &&
      ran.results[2] === 'WROTE-c' && ran.results[3] === 'TEXT-d', ran.results.join(','));

  const partial = await providers.runToolCalls([
    { id: '5', name: 'read_file', args: { path: 'missing' } },
    { id: '6', name: 'read_file', args: { path: 'b' } },
  ], {
    defs: [],
    async run(name, args) {
      if (args.path === 'missing') throw new Error('不存在');
      return 'OK';
    },
  }, () => {}, { observe: () => '' }, null);
  check('one failing read in a batch becomes an honest ERROR string without losing the other result',
    /ERROR:/.test(partial.results[0]) && partial.results[1] === 'OK', partial.results.join(' | '));

  section('7 model rejects tools: one retry, honest warning');
  const noTool = await startServer((req, all) => {
    if (all.length === 1) {
      return { status: 400, body: { error: { message: 'tools are not supported by this model' } } };
    }
    return { body: { choices: [{ message: { content: '纯文本也能回答。' } }] } };
  });
  const noToolRoot = tmpdir('notools');
  fs.writeFileSync(path.join(noToolRoot, 'x.txt'), 'x');
  try {
    const res = await providers.runTurn({
      provider: providerAt(noTool.base, 'openai'),
      apiKey: 'k', model: 'mock-model', prompt: 'P', cwd: noToolRoot,
    });
    check('tool-unsupported 400 degrades to a plain-text retry',
      res.ok === true && /纯文本/.test(res.text) && noTool.requests.length === 2, res.error || '');
    check('retry drops the tools array and records a warning',
      !noTool.requests[1].body.tools && /不支持工具调用/.test(res.warning || ''), res.warning || '');
  } finally {
    await noTool.close();
    fs.rmSync(noToolRoot, { recursive: true, force: true });
  }

  section('8 error taxonomy over HTTP');
  const errSrv = await startServer((req) => {
    const model = req.body && req.body.model;
    if (model === 'auth') return { status: 401, body: { error: { message: 'invalid api key' } } };
    if (model === 'quota') return { status: 429, body: { error: { message: 'rate limit' } } };
    if (model === 'missing') return { status: 404, body: { error: { message: 'model not found' } } };
    return { status: 500, body: { error: { message: 'boom' } } };
  });
  try {
    const base = errSrv.base;
    const failKind = async (model) => {
      const r = await providers.runTurn({
        provider: providerAt(base, 'openai'), apiKey: 'k', model, prompt: 'P', cwd: '',
      });
      return r.ok ? 'ok' : r.errorKind;
    };
    check('401 maps to auth', await failKind('auth') === 'auth', '');
    check('429 maps to quota', await failKind('quota') === 'quota', '');
    check('404 maps to model', await failKind('missing') === 'model', '');
    check('500 maps to api', await failKind('server') === 'api', '');
    const byModel = (m) => errSrv.requests.filter((r) => r.body && r.body.model === m).length;
    check('429 is retried exactly once before reporting quota', byModel('quota') === 2,
      byModel('quota') + ' requests');
    check('500 is not retried, so a broken gateway fails fast', byModel('server') === 1,
      byModel('server') + ' requests');
    check('401 is not retried', byModel('auth') === 1, byModel('auth') + ' requests');
    const netSrv = await startServer(() => ({ body: {} }));
    const deadBase = netSrv.base;
    await netSrv.close();
    const net = await providers.runTurn({
      provider: providerAt(deadBase, 'openai'), apiKey: 'k', model: 'm', prompt: 'P', cwd: '',
    });
    check('a refused connection maps to network, not a crash',
      net.ok === false && net.errorKind === 'network', net.errorKind + ' ' + net.error);
  } finally {
    await errSrv.close();
  }

  section('8b whole-turn timeout is a hard cap');
  const slowSrv = await startServer(async (req, all) => {
    await new Promise((r) => setTimeout(r, 700));
    return {
      body: {
        choices: [{
          message: {
            content: '',
            tool_calls: [{
              id: 'call_' + all.length, type: 'function',
              // Vary the call each time so the duplicate-call guard cannot fire;
              // this test is specifically about the wall-clock deadline.
              function: { name: 'read_file', arguments: JSON.stringify({ path: 'x' + all.length + '.txt' }) },
            }],
          },
        }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      },
    };
  });
  const slowRoot = tmpdir('deadline');
  for (let i = 0; i < 20; i += 1) fs.writeFileSync(path.join(slowRoot, 'x' + i + '.txt'), 'DEADLINE ' + i);
  try {
    const startedAt = Date.now();
    const capped = await providers.runTurn({
      provider: providerAt(slowSrv.base, 'openai'), apiKey: 'k', model: 'm',
      prompt: 'loop forever', cwd: slowRoot, timeoutSec: 5,
    });
    const elapsed = Date.now() - startedAt;
    check('the whole-turn deadline stops a tool loop that never ends',
      capped.ok === false && capped.errorKind === 'stall' &&
        /整轮调用超过 5 秒/.test(capped.error || '') &&
        elapsed >= 4500 && elapsed < 9000,
      elapsed + 'ms ' + capped.errorKind + ' ' + capped.error);
    check('the cap is wall-clock, not reset for every tool step',
      slowSrv.requests.length < 10, slowSrv.requests.length + ' requests in 5s');

    const beforeExpired = slowSrv.requests.length;
    const expired = await providers.runTurn({
      provider: providerAt(slowSrv.base, 'openai'), apiKey: 'k', model: 'm',
      prompt: 'already too late', cwd: slowRoot, timeoutSec: 5, deadlineAt: Date.now() - 1,
    });
    check('an already-expired deadline fails before another request',
      expired.ok === false && expired.errorKind === 'stall' &&
        /整轮调用超过 5 秒/.test(expired.error || '') &&
        slowSrv.requests.length === beforeExpired,
      expired.error);
  } finally {
    await slowSrv.close();
    fs.rmSync(slowRoot, { recursive: true, force: true });
  }

  section('9 Anthropic Messages dialect');
  const anRoot = tmpdir('anthropic');
  fs.writeFileSync(path.join(anRoot, 'in.txt'), 'ANTHROPIC-INPUT');
  const an = await startServer((req, all) => {
    const body = req.body || {};
    const hasToolResult = (body.messages || []).some((m) =>
      Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
    if (!hasToolResult) {
      return {
        body: {
          content: [
            { type: 'text', text: '先读文件。' },
            { type: 'tool_use', id: 'tu_1', name: 'read_file', input: { path: 'in.txt' } },
          ],
          usage: { input_tokens: 9, output_tokens: 4 },
        },
      };
    }
    return { body: { content: [{ type: 'text', text: '读到了 ANTHROPIC-INPUT。' }] } };
  });
  try {
    const res = await providers.runTurn({
      provider: providerAt(an.base, 'anthropic'),
      apiKey: 'sk-ant-test', model: 'claude-mock', prompt: '读文件', system: 'ANT-SYS', cwd: anRoot,
    });
    check('Anthropic turn succeeds with native message path',
      res.ok === true && an.requests[0].url === '/messages' && /读到了/.test(res.text), res.error || '');
    check('Anthropic headers and system field are correct',
      an.requests[0].headers['x-api-key'] === 'sk-ant-test' &&
      an.requests[0].headers['anthropic-version'] === '2023-06-01' &&
      an.requests[0].body.system === 'ANT-SYS' &&
      an.requests[0].body.max_tokens >= 256, '');
    check('Anthropic tool_use is executed and returned as tool_result',
      an.requests[1].body.messages.some((m) =>
        m.role === 'user' && Array.isArray(m.content) &&
        m.content.some((b) => b.type === 'tool_result' && b.tool_use_id === 'tu_1' &&
          /ANTHROPIC-INPUT/.test(b.content))), '');
  } finally {
    await an.close();
  }
  fs.rmSync(anRoot, { recursive: true, force: true });

  section('10 Gemini native dialect');
  const gm = await startServer((req, all) => {
    const body = req.body || {};
    const hasFunctionResponse = (body.contents || []).some((c) =>
      (c.parts || []).some((p) => p.functionResponse));
    if (!hasFunctionResponse) {
      return {
        body: {
          candidates: [{
            content: {
              parts: [
                { text: '检查一下。', thoughtSignature: 'SIG-KEEP' },
                { functionCall: { name: 'read_file', args: { path: 'in.txt' } } },
              ],
            },
            finishReason: 'STOP',
          }],
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 },
        },
      };
    }
    return {
      body: {
        candidates: [{ content: { parts: [{ text: '文件内容正确。' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2 },
      },
    };
  });
  const gmRoot = tmpdir('gemini');
  fs.writeFileSync(path.join(gmRoot, 'in.txt'), 'GEMINI-INPUT');
  try {
    const res = await providers.runTurn({
      provider: providerAt(gm.base, 'gemini'),
      apiKey: 'gm-key', model: 'gemini-mock', prompt: '读文件', system: 'GM-SYS', cwd: gmRoot,
    });
    check('Gemini turn succeeds with generateContent URL',
      res.ok === true && gm.requests[0].url === '/models/gemini-mock:generateContent' &&
      /文件内容正确/.test(res.text), res.error || '');
    check('Gemini uses x-goog-api-key and systemInstruction',
      gm.requests[0].headers['x-goog-api-key'] === 'gm-key' &&
      gm.requests[0].body.systemInstruction.parts[0].text === 'GM-SYS', '');
    check('Gemini tool response preserves thoughtSignature',
      gm.requests[1].body.contents.some((c) =>
        c.role === 'model' && c.parts.some((p) => p.thoughtSignature === 'SIG-KEEP')), '');
    check('Gemini functionResponse is sent back by name',
      gm.requests[1].body.contents.some((c) =>
        c.role === 'user' && c.parts.some((p) =>
          p.functionResponse && p.functionResponse.name === 'read_file' &&
          /GEMINI-INPUT/.test(p.functionResponse.response.result))), '');
  } finally {
    await gm.close();
  }
  fs.rmSync(gmRoot, { recursive: true, force: true });

  section('11 Gemini safety block');
  const blocked = await startServer(() => ({
    body: { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] },
  }));
  try {
    const res = await providers.runTurn({
      provider: providerAt(blocked.base, 'gemini'), apiKey: 'k',
      model: 'gemini-mock', prompt: 'P', cwd: '',
    });
    check('promptFeedback.blockReason is surfaced as blocked, not empty',
      res.ok === false && res.errorKind === 'blocked' && /SAFETY/.test(res.error), res.error);
  } finally {
    await blocked.close();
  }

  section('12 model discovery');
  const listSrv = await startServer((req) => {
    if (req.url.indexOf('/v1beta/models') === 0) {
      return {
        body: {
          models: [
            { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embed-only', supportedGenerationMethods: ['embedContent'] },
            { name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] },
          ],
        },
      };
    }
    return { body: { data: [{ id: 'model-a' }, { id: 'model-b' }, { id: 'model-a' }] } };
  });
  try {
    const openaiList = await providers.listModels(providerAt(listSrv.base, 'openai'), 'k');
    check('OpenAI /models list is parsed and deduped',
      openaiList.ok === true && openaiList.remote === true &&
      openaiList.models.join(',') === 'model-a,model-b', openaiList.error || openaiList.models.join(','));
    const geminiList = await providers.listModels(providerAt(listSrv.base + '/v1beta', 'gemini'), 'k');
    check('Gemini /models filters out non-generateContent models',
      geminiList.ok === true && geminiList.models.join(',') === 'gemini-a,gemini-b',
      geminiList.models.join(','));
    const badList = await providers.listModels(providerAt('http://127.0.0.1:1', 'openai'), 'k', { timeoutSec: 5 });
    check('a failed discovery falls back to saved model IDs',
      badList.ok === false && Array.isArray(badList.models) &&
      badList.models.indexOf('mock-model') !== -1, badList.error || '');
  } finally {
    await listSrv.close();
  }

  /* ------------------------------------------------ multimodal images */
  section('12b multimodal image content parts');
  const mmRoot = tmpdir('multimodal');
  const pngBuf = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64');
  fs.writeFileSync(path.join(mmRoot, 'shot.png'), pngBuf);
  const pngAtt = {
    name: 'shot.png', mime: 'image/png', kind: 'image', size: pngBuf.length, relPath: 'shot.png',
  };
  const mm = await startServer((req) => {
    if (req.url.indexOf(':generateContent') !== -1) {
      return { body: { candidates: [{ content: { parts: [{ text: 'Gemini 看到了图片。' }] }, finishReason: 'STOP' }] } };
    }
    if (req.url === '/messages') {
      return { body: { content: [{ type: 'text', text: 'Anthropic 看到了图片。' }] } };
    }
    return { body: { choices: [{ message: { content: 'OpenAI 看到了图片。' } }] } };
  });
  try {
    const oaMm = await providers.runTurn({
      provider: providerAt(mm.base, 'openai'), apiKey: 'k', model: 'mock-model',
      prompt: '看图', cwd: mmRoot, attachments: [pngAtt],
    });
    const oaUser = mm.requests[0] && mm.requests[0].body.messages[0];
    const oaParts = oaUser && Array.isArray(oaUser.content) ? oaUser.content : [];
    check('OpenAI sends a real image_url content part',
      oaMm.ok === true && oaParts[0] && oaParts[0].type === 'text' &&
      oaParts.some((p) => p.type === 'image_url' &&
        p.image_url && p.image_url.url === 'data:image/png;base64,' + pngBuf.toString('base64')),
      JSON.stringify(oaParts.map((p) => p.type)));
    check('an inlinable image adds no warning', !oaMm.warning, oaMm.warning || '');

    const anMm = await providers.runTurn({
      provider: providerAt(mm.base, 'anthropic'), apiKey: 'k', model: 'claude-mock',
      prompt: '看图', cwd: mmRoot, attachments: [pngAtt],
    });
    const anUser = mm.requests[1] && mm.requests[1].body.messages[0];
    const anParts = anUser && Array.isArray(anUser.content) ? anUser.content : [];
    check('Anthropic sends a base64 image block',
      anMm.ok === true && anParts.some((p) => p.type === 'image' && p.source &&
        p.source.type === 'base64' && p.source.media_type === 'image/png' &&
        p.source.data === pngBuf.toString('base64')),
      JSON.stringify(anParts.map((p) => p.type)));

    const gmMm = await providers.runTurn({
      provider: providerAt(mm.base, 'gemini'), apiKey: 'k', model: 'gemini-mock',
      prompt: '看图', cwd: mmRoot, attachments: [pngAtt],
    });
    const gmUser = mm.requests[2] && mm.requests[2].body.contents[0];
    const gmParts = gmUser && Array.isArray(gmUser.parts) ? gmUser.parts : [];
    check('Gemini sends inlineData with the image bytes',
      gmMm.ok === true && gmParts.some((p) => p.inlineData &&
        p.inlineData.mimeType === 'image/png' && p.inlineData.data === pngBuf.toString('base64')),
      JSON.stringify(gmParts.map((p) => Object.keys(p)[0])));

    const capped = [0, 1, 2, 3, 4].map((i) => Object.assign({}, pngAtt, { name: 'shot-' + i + '.png' }));
    const capMm = await providers.runTurn({
      provider: providerAt(mm.base, 'openai'), apiKey: 'k', model: 'mock-model',
      prompt: '五张图', cwd: mmRoot, attachments: capped,
    });
    const capUser = mm.requests[3] && mm.requests[3].body.messages[0];
    const capParts = capUser && Array.isArray(capUser.content) ? capUser.content : [];
    check('only four images are inlined per turn and the rest are disclosed',
      capMm.ok === true && capParts.filter((p) => p.type === 'image_url').length === 4 &&
      /有 1 张图片/.test(capMm.warning || ''), capMm.warning || '');
  } finally {
    await mm.close();
  }

  section('12c image rejection degrades to text for all three dialects');
  const fb = await startServer((req) => {
    const body = req.body || {};
    const imageInMessages = Array.isArray(body.messages) && body.messages.some((m) =>
      Array.isArray(m.content) && m.content.some((b) => b.type === 'image_url' || b.type === 'image'));
    const imageInParts = Array.isArray(body.contents) && body.contents.some((c) =>
      (c.parts || []).some((p) => p.inlineData));
    if (imageInMessages || imageInParts) {
      return { status: 400, body: { error: { message: 'this model does not support image input' } } };
    }
    if (Array.isArray(body.contents)) {
      return { body: { candidates: [{ content: { parts: [{ text: 'Gemini 纯文本成功' }] }, finishReason: 'STOP' }] } };
    }
    if (req.url === '/messages') {
      return { body: { content: [{ type: 'text', text: 'Anthropic 纯文本成功' }] } };
    }
    return { body: { choices: [{ message: { content: 'OpenAI 纯文本成功' } }] } };
  });
  try {
    const oa = await providers.runTurn({
      provider: providerAt(fb.base, 'openai'), apiKey: 'k', model: 'mock-model',
      prompt: '看图', cwd: mmRoot, attachments: [pngAtt],
    });
    check('OpenAI retries text-only when the endpoint refuses images',
      oa.ok === true && /纯文本成功/.test(oa.text) && fb.requests.length === 2 &&
      typeof fb.requests[1].body.messages[0].content === 'string' &&
      /不接受图片/.test(oa.warning || ''),
      fb.requests.length + ' requests / ' + (oa.warning || ''));

    const an = await providers.runTurn({
      provider: providerAt(fb.base, 'anthropic'), apiKey: 'k', model: 'claude-mock',
      prompt: '看图', cwd: mmRoot, attachments: [pngAtt],
    });
    const anSecond = fb.requests[3] && fb.requests[3].body.messages[0];
    check('Anthropic retries text-only when the endpoint refuses images',
      an.ok === true && /纯文本成功/.test(an.text) && fb.requests.length === 4 &&
      anSecond && anSecond.content === '看图' && /不接受图片/.test(an.warning || ''),
      fb.requests.length + ' requests / ' + (an.warning || ''));

    const gm = await providers.runTurn({
      provider: providerAt(fb.base, 'gemini'), apiKey: 'k', model: 'gemini-mock',
      prompt: '看图', cwd: mmRoot, attachments: [pngAtt],
    });
    const gmSecond = fb.requests[5] && fb.requests[5].body.contents[0];
    check('Gemini retries text-only when the endpoint refuses images',
      gm.ok === true && /纯文本成功/.test(gm.text) && fb.requests.length === 6 &&
      gmSecond && !(gmSecond.parts || []).some((p) => p.inlineData) &&
      /不接受图片/.test(gm.warning || ''),
      fb.requests.length + ' requests / ' + (gm.warning || ''));
  } finally {
    await fb.close();
    fs.rmSync(mmRoot, { recursive: true, force: true });
  }

  /* ------------------------------------------------------- orchestration */
  section('13 build-review with API producer and reviewer');
  async function runReviewScenario(mode) {
    const dir = tmpdir('orchestra');
    const calls = { producerTurns: 0, reviewerTurns: 0, reviewerTools: [] };
    const srv = await startServer((req) => {
      const body = req.body || {};
      const model = body.model;
      if (model === 'producer-model') {
        const toolMsgs = (body.messages || []).filter((m) => m.role === 'tool');
        if (!toolMsgs.length) {
          calls.producerTurns++;
          const content = 'v' + calls.producerTurns;
          return {
            body: {
              choices: [{
                message: {
                  content: '',
                  tool_calls: [{
                    id: 'pw_' + calls.producerTurns,
                    type: 'function',
                    function: {
                      name: 'write_file',
                      arguments: JSON.stringify({ path: 'result.txt', content }),
                    },
                  }],
                },
              }],
            },
          };
        }
        return { body: { choices: [{ message: { content: '已写入 result.txt（第 ' + calls.producerTurns + ' 次）。' } }] } };
      }
      // reviewer-model
      calls.reviewerTurns++;
      calls.reviewerTools.push((body.tools || []).map((t) => t.function && t.function.name));
      let verdict;
      if (mode === 'unverified') verdict = '看起来改得不错，但我没有下结论。';
      else if (mode === 'fail-once' && calls.reviewerTurns === 1) verdict = 'VERDICT: FAIL: result.txt 内容还是旧版本';
      else verdict = 'VERDICT: PASS';
      return { body: { choices: [{ message: { content: verdict } }] } };
    });
    const storeDir2 = tmpdir('orchestra-store');
    const st2 = new Store(storeDir2);
    const state = st2.get();
    const room = st2.createRoom({ name: '验收测试', projectDir: dir });
    state.providers = [providerAt(srv.base, 'openai', {
      id: 'prov_orch',
      models: ['producer-model', 'reviewer-model'],
      defaultModel: 'producer-model',
    })];
    state.assistants = [
      {
        id: 'a_producer', name: '制作者', agentId: 'api', providerId: 'prov_orch',
        model: 'producer-model', role: 'producer', instructions: '', sessions: {},
      },
      {
        id: 'a_reviewer', name: '验收者', agentId: 'api', providerId: 'prov_orch',
        model: 'reviewer-model', role: 'reviewer', instructions: '', sessions: {},
      },
    ];
    state.settings.autoApprove = false;
    state.settings.timeoutSec = 30;
    state.settings.injectMemory = false;
    st2.save();
    const events = [];
    let out;
    try {
      out = await orchestrate({
        mode: 'build-review',
        userText: '创建 result.txt',
        state, room, store: st2,
        settings: state.settings,
        signal: new AbortController().signal,
        emit: (e) => events.push(e),
      });
    } finally {
      await srv.close();
    }
    const resultText = read(path.join(dir, 'result.txt'));
    const producer = room.messages.find((m) => m.role === 'assistant' && m.assistantId === 'a_producer');
    const reviewer = room.messages.find((m) => m.role === 'assistant' && m.assistantId === 'a_reviewer');
    fs.rmSync(storeDir2, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
    return { out, calls, events, resultText, producer, reviewer, room };
  }

  const passRun = await runReviewScenario('pass');
  check('API producer used write_file on the real project',
    passRun.resultText === 'v1', String(passRun.resultText));
  check('API reviewer ran independently and returned PASS',
    passRun.out && passRun.out.verdict && passRun.out.verdict.verdict === 'pass' &&
    passRun.reviewer && passRun.reviewer.meta.verdict.verdict === 'pass', '');
  check('reviewer was offered read-only tools only',
    passRun.calls.reviewerTools.length > 0 &&
    passRun.calls.reviewerTools.every((names) =>
      names.indexOf('write_file') === -1 && names.indexOf('run_command') === -1),
    JSON.stringify(passRun.calls.reviewerTools));
  check('messages record the real provider/model',
    passRun.producer.meta.provider && passRun.producer.meta.provider.id === 'prov_orch' &&
    passRun.producer.meta.model === 'producer-model' &&
    passRun.reviewer.meta.model === 'reviewer-model', '');
  check('tool permissions are logged without file contents',
    passRun.room.permissions.some((p) => p.tool === 'write_file') &&
    !passRun.room.permissions.some((p) => String(p.detail).indexOf('v1') !== -1), '');
  check('a delivery record carries the verdict',
    passRun.out.deliveryId && passRun.room.messages.some((m) =>
      m.kind === 'delivery' && m.meta && m.meta.verdict &&
      m.meta.verdict.verdict === 'pass'), '');

  const failRun = await runReviewScenario('fail-once');
  const failDelivery = failRun.room.messages.find((m) => m.kind === 'delivery');
  check('an explicit FAIL triggers exactly one rework',
    failRun.calls.producerTurns === 2 && failRun.calls.reviewerTurns === 2 &&
    failDelivery && failDelivery.meta.attempts === 2,
    'producer=' + failRun.calls.producerTurns +
      ' reviewer=' + failRun.calls.reviewerTurns +
      ' deliveryAttempts=' + (failDelivery && failDelivery.meta.attempts));
  check('the rework actually changed the file and ended with PASS',
    failRun.resultText === 'v2' &&
    failRun.out.verdict.verdict === 'pass', String(failRun.resultText));

  const unvRun = await runReviewScenario('unverified');
  const unvDelivery = unvRun.room.messages.find((m) => m.kind === 'delivery');
  check('no VERDICT means unverified and no wasted rework',
    unvRun.out.verdict.verdict === 'unverified' && unvRun.calls.producerTurns === 1 &&
    unvRun.calls.reviewerTurns === 1 && unvDelivery && unvDelivery.meta.attempts === 1,
    JSON.stringify(unvRun.out.verdict));

  /* -------------------------------------------------------------- summary */
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log('\n' + '='.repeat(66));
  console.log(' PROVIDER RESULT: ' + passed + '/' + results.length + ' passed' +
    (failed ? ', ' + failed + ' FAILED' : ''));
  console.log('='.repeat(66));
  if (failed) {
    for (const f of results.filter((r) => !r.ok)) console.log(' FAILED: ' + f.name + ' :: ' + f.detail);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('provider test crashed:', err && err.stack || err);
  process.exit(2);
});
