'use strict';
/**
 * Direct model access, without a local CLI in between.
 *
 * The app already drives many CLIs. This module adds the other half: the user
 * pastes an endpoint + key, picks a model, and that model becomes an ordinary
 * assistant — it can produce work, call project tools, and independently
 * review another assistant's work.
 *
 * Three wire protocols cover the endpoints mentioned in the product:
 *   - OpenAI-compatible chat completions (Kimi, Doubao/Ark, Z.ai GLM, Qwen,
 *     DeepSeek, OpenAI, OpenCode inference, OpenRouter, SiliconFlow, Ollama,
 *     LM Studio, and any custom "OpenAI compatible" server)
 *   - Anthropic Messages (Claude)
 *   - Gemini generateContent (Google)
 *
 * OpenAI-compatible turns use `stream:true` (SSE) so text reaches the UI while
 * it is generated; fragmented `tool_calls` are rejoined by index and the same
 * complete message is used for the next request. Gateways that reject or
 * ignore the stream fall back to a whole JSON body with an honest warning.
 * Anthropic and Gemini keep their tested non-streaming path.
 */
const fs = require('fs');
const path = require('path');
const { createToolbox, describeCall } = require('./project-tools');

// A real coding turn often needs more than 16 model round-trips; the old cap
// cut DeepSeek off mid-task. The budget is raised, but a lone big number would
// only let a stuck model spin, so the loop guard below also stops actual
// repetition (identical calls or identical results) long before this limit.
const MAX_TOOL_STEPS = 40;
const MAX_TOOL_CALLS = 96;
const MAX_SAME_CALL = 8;
const MAX_SAME_RESULT = 4;
const MAX_MODELS = 300;
const DEFAULT_MAX_TOKENS = 8192;
const MAX_ERROR_CHARS = 900;

// Inline images are base64-inflated and must fit the provider request cap.
// 5 MB is the strictest of the three (Anthropic); larger files stay on disk
// and are referenced by path in the text prompt instead.
const IMAGE_MEDIA = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_MAX_COUNT = 4;

const DIALECTS = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic Messages',
  gemini: 'Google Gemini',
};

/**
 * Model IDs below are examples, not endorsements or a verified catalogue.
 * Providers rename and retire models constantly; /models is the source of
 * truth, and the UI always allows a manual ID.
 */
const PRESETS = [
  {
    id: 'moonshot',
    label: 'Kimi / 月之暗面（Moonshot）',
    dialect: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    requiresKey: true,
    keyHint: 'sk-...',
    models: ['kimi-k2.5', 'kimi-k2-turbo-preview', 'moonshot-v1-128k'],
    note: 'Kimi 开放平台。模型 ID 以 platform.kimi.com 的控制台为准。',
  },
  {
    id: 'ark',
    label: '豆包 / 火山方舟（Ark）',
    dialect: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    requiresKey: true,
    keyHint: '火山方舟 API Key',
    models: ['doubao-seed-1-6-250615'],
    note: '方舟的 model 通常填「推理接入点 ID」（ep-...）或模型 ID，以控制台为准。',
  },
  {
    id: 'zai',
    label: 'ZCode / Z.ai GLM',
    dialect: 'openai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    requiresKey: true,
    keyHint: 'Z.ai API Key',
    models: ['glm-4.6', 'glm-4.5', 'glm-4.5-air'],
    note: 'Z.ai 开放平台，OpenAI 兼容。ZCode 客户端本身是 CLI 适配器，这里是它的模型后端。',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM（国内 open.bigmodel.cn）',
    dialect: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    requiresKey: true,
    keyHint: '智谱 API Key',
    models: ['glm-4.6', 'glm-4.5', 'glm-4.5-air'],
    note: '国内站与 Z.ai 国际站是不同的域名和账号。',
  },
  {
    id: 'dashscope',
    label: 'Qwen / 通义千问（DashScope，Qoder 同源）',
    dialect: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    requiresKey: true,
    keyHint: 'sk-...',
    models: ['qwen3-max', 'qwen3-coder-plus', 'qwen-plus', 'qwen-turbo'],
    note: 'Qoder 是 IDE，没有公开的模型 API；这里接的是它同源的阿里云 DashScope 模型。',
  },
  {
    id: 'openai',
    label: 'Codex / OpenAI',
    dialect: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    keyHint: 'sk-...',
    models: ['gpt-5', 'gpt-5-mini', 'gpt-4.1'],
    note: 'Codex 的模型后端。需要 OpenAI 平台的 API Key（不是 ChatGPT 订阅）。',
  },
  {
    id: 'anthropic',
    label: 'Claude / Anthropic',
    dialect: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    requiresKey: true,
    keyHint: 'sk-ant-...',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'],
    note: '使用 Anthropic Messages 协议，不是 OpenAI 兼容层。',
  },
  {
    id: 'opencode',
    label: 'OpenCode Inference',
    dialect: 'openai',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    requiresKey: true,
    keyHint: 'OpenCode API Key',
    models: [],
    note: 'OpenCode 官方 OpenAI 兼容端点。模型 ID 以 OpenCode 控制台为准；填不出时用本机 OpenCode CLI 即可。',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek 官方 API（需自己的 Key）',
    dialect: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresKey: true,
    keyHint: 'sk-...',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    note: '这是 DeepSeek 开放平台的付费 API，需要你自己的 Key；常用模型为 deepseek-chat（对话）和 deepseek-reasoner（推理）。' +
      '不想用自己的 Key 时请用上面的「免费模型」：通过本机 DeepSeek Harness 调用，不需要填任何 Key。',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    dialect: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    keyHint: 'sk-or-...',
    models: ['openai/gpt-5', 'anthropic/claude-sonnet-4-5'],
    note: '聚合网关，模型 ID 形如 vendor/model。',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    dialect: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    requiresKey: true,
    keyHint: 'sk-...',
    models: ['Qwen/Qwen3-8B', 'deepseek-ai/DeepSeek-V3'],
    note: '国内聚合网关，模型 ID 形如 vendor/model。',
  },
  {
    id: 'gemini',
    label: 'Gemini / Google',
    dialect: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresKey: true,
    keyHint: 'AIza...',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    note: '使用原生 generateContent 协议。',
  },
  {
    id: 'ollama',
    label: 'Ollama（本机）',
    dialect: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    requiresKey: false,
    keyHint: '通常不需要',
    models: ['qwen3:8b', 'llama3.2', 'deepseek-r1:8b'],
    note: '本机 Ollama 的 OpenAI 兼容端口，不需要 API Key。',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio（本机）',
    dialect: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    requiresKey: false,
    keyHint: '通常不需要',
    models: [],
    note: 'LM Studio 打开 Local Server 后的 OpenAI 兼容端口。',
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容端点',
    dialect: 'openai',
    baseUrl: '',
    requiresKey: false,
    keyHint: '按服务商要求',
    models: [],
    note: '任何兼容 /chat/completions 的服务。地址请填到版本前缀，例如 https://host/v1。',
  },
];

function presetById(id) {
  return PRESETS.find((p) => p.id === id) || null;
}

function clonePresets() {
  return PRESETS.map((p) => Object.assign({}, p, { models: (p.models || []).slice() }));
}

function cleanModels(value) {
  let list = value;
  if (typeof list === 'string') list = list.split(/[\n,]/);
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const m = String(raw || '').trim();
    if (!m || m.length > 200) continue;
    if (seen.has(m)) continue;
    seen.add(m);
    out.push(m);
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

function normalizeBaseUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/\/+$/, '');
  // People copy the URL straight from a provider's curl example, which is the
  // full call endpoint, not the base. Strip the documented call suffix so the
  // same value works for both chat and /models; chatEndpoint re-appends it.
  s = s.replace(/\/chat\/completions$/i, '');
  s = s.replace(/\/messages$/i, '');
  s = s.replace(/\/models\/[^/]+:generateContent$/i, '');
  s = s.replace(/\/models$/i, '');
  s = s.replace(/\/+$/, '');
  return s;
}

/** Keep only the fields the app understands. Never carries a key. */
function normalizeProvider(input) {
  const src = input && typeof input === 'object' ? input : {};
  const preset = presetById(src.preset) || null;
  const dialect = DIALECTS[src.dialect] ? src.dialect : (preset ? preset.dialect : 'openai');
  const models = cleanModels(src.models);
  const defaultModel = String(src.defaultModel || '').trim();
  if (defaultModel && models.indexOf(defaultModel) === -1) models.unshift(defaultModel);
  const out = {
    id: String(src.id || '').trim().slice(0, 120),
    name: String(src.name || (preset && preset.label) || '模型接入').trim().slice(0, 120),
    preset: String(src.preset || (preset && preset.id) || 'custom').slice(0, 60),
    dialect,
    baseUrl: normalizeBaseUrl(src.baseUrl || (preset && preset.baseUrl) || ''),
    models,
    defaultModel: defaultModel || models[0] || '',
  };
  if (src.maxTokens != null) {
    const n = Math.floor(Number(src.maxTokens));
    if (n >= 256 && n <= 65536) out.maxTokens = n;
  }
  if (src.createdAt) out.createdAt = Number(src.createdAt) || Date.now();
  if (src.updatedAt) out.updatedAt = Number(src.updatedAt) || Date.now();
  return out;
}

function validateProvider(provider) {
  const rawName = String((provider && provider.name) || '').trim();
  if (!rawName) return { ok: false, error: '给这个接入起个名字。' };
  const p = normalizeProvider(provider);
  if (!p.name) return { ok: false, error: '给这个接入起个名字。' };
  if (!p.baseUrl) return { ok: false, error: '填写接口地址（Base URL）。' };
  let url;
  try { url = new URL(p.baseUrl); } catch (_) { return { ok: false, error: '接口地址不是合法 URL。' }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: '接口地址只支持 http:// 或 https://。' };
  }
  // Credentials in the URL would be persisted in biteam.json and shown in the
  // renderer. Keys have exactly one home: the encrypted vault.
  if (url.username || url.password) {
    return { ok: false, error: '接口地址不要带用户名或密码；凭据请填到 API Key 一栏。' };
  }
  if (p.dialect === 'gemini' && /\/openai(\/|$)/i.test(url.pathname)) {
    return { ok: false, error: 'Gemini 原生协议不要带 /openai 后缀；OpenAI 兼容层请把协议改成 OpenAI 兼容。' };
  }
  return { ok: true, provider: p };
}

/** Renderer-safe provider object: no key, no ciphertext. */
function publicView(provider, keyInfo) {
  const p = normalizeProvider(provider);
  const k = keyInfo || {};
  return Object.assign({}, p, {
    hasKey: !!k.has,
    keyEncrypted: !!k.encrypted,
    keyMode: k.mode || (k.has ? 'unknown' : 'none'),
  });
}

function chatEndpoint(provider, model) {
  const base = normalizeBaseUrl(provider.baseUrl);
  if (provider.dialect === 'gemini') {
    const m = String(model || '').replace(/^models\//, '');
    return base + '/models/' + encodeURIComponent(m) + ':generateContent';
  }
  if (provider.dialect === 'anthropic') {
    return /\/messages$/i.test(base) ? base : base + '/messages';
  }
  return /\/chat\/completions$/i.test(base) ? base : base + '/chat/completions';
}

function modelsEndpoint(provider) {
  const base = normalizeBaseUrl(provider.baseUrl);
  if (/\/models$/i.test(base)) return base;
  return base + '/models';
}

function authHeaders(provider, apiKey) {
  const key = String(apiKey || '');
  const h = {};
  if (provider.dialect === 'anthropic') {
    if (key) h['x-api-key'] = key;
    h['anthropic-version'] = '2023-06-01';
  } else if (provider.dialect === 'gemini') {
    if (key) h['x-goog-api-key'] = key;
  } else if (key) {
    h.authorization = 'Bearer ' + key;
  }
  return h;
}

function errorMessage(res) {
  const j = res && res.json;
  if (j && typeof j === 'object') {
    if (j.error && typeof j.error === 'string') return j.error;
    if (j.error && typeof j.error.message === 'string') return j.error.message;
    if (typeof j.message === 'string') return j.message;
    if (j.promptFeedback && j.promptFeedback.blockReason) {
      return '请求被安全策略拦截：' + j.promptFeedback.blockReason;
    }
  }
  const raw = String((res && res.raw) || '').trim();
  if (raw) return raw.slice(0, MAX_ERROR_CHARS);
  if (res && res.error) return String(res.error);
  return 'HTTP ' + (res && res.status ? res.status : 'error');
}

function classifyError(status, message, opts) {
  const text = String(message || '');
  const o = opts || {};
  if (o.timeout) return 'stall';
  if (o.aborted) return 'aborted';
  if (o.network) return 'network';
  if (status === 401 || status === 403) return 'auth';
  if (status === 402 || status === 429 || /quota|balance|billing|insufficient|rate.?limit|额度|余额/i.test(text)) {
    return 'quota';
  }
  if (status === 404 || /model.*(not found|does not exist|not exist|invalid)|invalid.*model|模型.*(不存在|无效)|unknown model/i.test(text)) {
    return 'model';
  }
  if ((status === 400 || status === 422) && /tool|function|schema|unsupported|not support|不支持/i.test(text)) {
    return 'tools';
  }
  return 'api';
}

function isToolUnsupported(res) {
  if (!res || res.ok) return false;
  if (res.status !== 400 && res.status !== 422) return false;
  return /tool|function|schema|unsupported|not support|不支持/i.test(errorMessage(res));
}

/** A gateway that refuses `stream:true` explicitly; retry the same turn once as JSON. */
function isStreamUnsupported(res) {
  if (!res || res.ok) return false;
  if (![400, 404, 415, 422, 501].includes(Number(res.status))) return false;
  return /text\/event-stream|stream|sse|流式/i.test(errorMessage(res));
}

/**
 * In the app the main process swaps this for Electron's net.fetch, which uses
 * Chromium's network stack and therefore honours the OS proxy/PAC settings and
 * the system trust store. Plain `fetch` (undici) ignores both, which is a real
 * cause of "every provider fails" on corporate networks. Unit tests that run
 * under plain Node keep the global fetch.
 */
let httpFetch = (url, init) => fetch(url, init);

function setFetch(fn) {
  if (typeof fn === 'function') httpFetch = fn;
}

function beginRequest(opts = {}) {
  const ctl = new AbortController();
  const outer = opts.signal;
  let timedOut = false;
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 60000);
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, timeoutMs);
  const onAbort = () => ctl.abort();
  if (outer) {
    if (outer.aborted) ctl.abort();
    else outer.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: ctl.signal,
    timeoutMs,
    timedOut: () => timedOut,
    dispose() {
      clearTimeout(timer);
      if (outer) outer.removeEventListener('abort', onAbort);
    },
  };
}

function networkFailure(req, opts, err) {
  const timedOutByUs = req.timedOut();
  const aborted = !!(opts.signal && opts.signal.aborted);
  const cause = (err && err.cause) || {};
  const code = String(cause.code || (err && err.code) || '');
  return {
    ok: false,
    status: 0,
    error: timedOutByUs
      ? '请求超时（' + Math.round(req.timeoutMs / 1000) + ' 秒没有响应）'
      : (aborted ? '已停止' : '网络请求失败：' + String(err && err.message || err)),
    timeout: timedOutByUs,
    aborted,
    network: !timedOutByUs && !aborted,
    code,
  };
}

async function requestJsonOnce(method, url, headers, body, opts = {}) {
  const req = beginRequest(opts);
  try {
    const res = await httpFetch(url, {
      method,
      headers: Object.assign({ 'content-type': 'application/json' }, headers || {}),
      body: body == null ? undefined : JSON.stringify(body),
      signal: req.signal,
    });
    const raw = await res.text();
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch (_) { /* keep raw */ }
    return { ok: res.ok, status: res.status, json, raw };
  } catch (err) {
    return networkFailure(req, opts, err);
  } finally {
    req.dispose();
  }
}

/** Transient gateway/rate-limit failures are worth one more request. */
const RETRY_STATUS = new Set([408, 425, 429, 502, 503, 504]);
const RETRY_DELAY_MS = 350;

function retryableResult(res) {
  if (!res || res.ok || res.aborted || res.timeout) return false;
  if (res.status === 0) {
    if (!res.network) return false;
    // A refused connection or a bad host will never heal in 350 ms.
    if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ERR_CONNECTION_REFUSED/i.test(String(res.code || ''))) return false;
    return /ECONNRESET|EPIPE|ETIMEDOUT|UND_ERR_SOCKET|socket hang up|other side closed|连接.*(重置|中断)/i
      .test(String(res.code || '') + ' ' + String(res.error || ''));
  }
  return RETRY_STATUS.has(Number(res.status));
}

function sleep(ms, signal) {
  if (signal && signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { cleanup(); resolve(true); }, ms);
    const onAbort = () => { cleanup(); resolve(false); };
    function cleanup() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function requestJson(method, url, headers, body, opts = {}) {
  const retries = Number.isFinite(opts.retries) ? Math.max(0, Math.min(2, opts.retries)) : 1;
  let res = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      if (opts.signal && opts.signal.aborted) {
        return { ok: false, status: 0, error: '已停止', aborted: true, attempts: attempt };
      }
      if (!(await sleep(RETRY_DELAY_MS, opts.signal))) {
        return { ok: false, status: 0, error: '已停止', aborted: true, attempts: attempt };
      }
    }
    res = await requestJsonOnce(method, url, headers, body, opts);
    res.attempts = attempt + 1;
    if (!retryableResult(res)) return res;
  }
  res.retried = true;
  return res;
}

async function requestOpenAiStreamOnce(url, headers, body, opts, onText) {
  const req = beginRequest(opts);
  let sawBytes = false;
  let reader = null;
  try {
    const res = await httpFetch(url, {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json', accept: 'text/event-stream' }, headers || {}),
      body: JSON.stringify(body),
      signal: req.signal,
    });
    const type = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
    if (!res.ok || !/text\/event-stream/i.test(type)) {
      const raw = await res.text();
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch (_) { /* keep raw */ }
      return { ok: res.ok, status: res.status, json, raw, streamed: false };
    }
    if (!res.body || typeof res.body.getReader !== 'function') {
      return {
        ok: false, status: 0, network: true, streamed: false,
        error: '网关返回了流式响应，但当前网络栈无法读取响应体。',
      };
    }
    reader = res.body.getReader();
    const decoder = new TextDecoder();
    const state = { content: '', finish: '', usage: null, error: null, calls: new Map() };
    let buf = '';
    const handleData = (data) => {
      if (!data || data === '[DONE]') return;
      let chunk;
      try { chunk = JSON.parse(data); } catch (_) { return; }
      if (chunk && chunk.error) {
        state.error = (chunk.error && chunk.error.message) || chunk.error;
        return;
      }
      if (chunk && chunk.usage) state.usage = chunk.usage;
      const choice = chunk && chunk.choices && chunk.choices[0];
      if (!choice) return;
      if (choice.finish_reason) state.finish = choice.finish_reason;
      const delta = choice.delta || choice.message || {};
      const text = openAiText(delta.content);
      if (text) {
        state.content += text;
        if (onText) onText(text);
      }
      const list = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
      for (let i = 0; i < list.length; i += 1) {
        const tc = list[i] || {};
        const idx = Number.isInteger(tc.index) ? tc.index : i;
        let slot = state.calls.get(idx);
        if (!slot) {
          slot = { id: '', type: 'function', function: { name: '', arguments: '' } };
          state.calls.set(idx, slot);
        }
        if (tc.id) slot.id = String(tc.id);
        if (tc.type) slot.type = String(tc.type);
        const fn = tc.function || {};
        if (typeof fn.name === 'string' && fn.name && !slot.function.name) slot.function.name = fn.name;
        if (typeof fn.arguments === 'string') slot.function.arguments += fn.arguments;
        else if (fn.arguments && typeof fn.arguments === 'object') slot.function.arguments += JSON.stringify(fn.arguments);
      }
    };
    const handleLine = (line) => {
      const trimmed = String(line || '').replace(/\r$/, '');
      if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) return;
      handleData(trimmed.slice(5).trim());
    };
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      sawBytes = true;
      buf += decoder.decode(part.value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    buf += decoder.decode();
    if (buf) handleLine(buf);
    if (state.error) {
      return {
        ok: false, status: 0, streamed: true, emitted: !!state.content,
        error: String(state.error),
      };
    }
    const calls = Array.from(state.calls.keys()).sort((a, b) => a - b).map((idx) => {
      const call = state.calls.get(idx);
      if (!call.id) call.id = 'call_stream_' + idx;
      return call;
    });
    return {
      ok: true,
      status: res.status,
      raw: '',
      streamed: true,
      json: {
        choices: [{
          message: { content: state.content, tool_calls: calls },
          finish_reason: state.finish || 'stop',
        }],
        usage: state.usage || null,
      },
    };
  } catch (err) {
    const out = networkFailure(req, opts, err);
    out.streamed = sawBytes;
    out.emitted = sawBytes;
    return out;
  } finally {
    if (reader && typeof reader.cancel === 'function') {
      try { await reader.cancel(); } catch (_) { /* already closed */ }
    }
    req.dispose();
  }
}

async function requestOpenAiStream(url, headers, body, opts, onText) {
  const retries = Number.isFinite(opts.retries) ? Math.max(0, Math.min(1, opts.retries)) : 1;
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0 && !(await sleep(RETRY_DELAY_MS, opts.signal))) {
      return { ok: false, status: 0, error: '已停止', aborted: true, streamed: true, attempts: attempt };
    }
    const result = await requestOpenAiStreamOnce(url, headers, body, opts, onText);
    result.attempts = attempt + 1;
    if (result.streamed || result.ok || !retryableResult(result)) return result;
    last = result;
  }
  if (last) last.retried = true;
  return last;
}

function failure(res, opts = {}) {
  const message = errorMessage(res);
  const errorKind = classifyError(res.status, message, {
    timeout: res.timeout || opts.timeout,
    aborted: res.aborted || opts.aborted,
    network: res.network,
  });
  return { ok: false, status: res.status, error: message, errorKind };
}

function openAiText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part.text === 'string') return part.text;
      return '';
    }).join('');
  }
  return '';
}

function parseToolArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : {};
  } catch (_) {
    return { __parse_error: raw.slice(0, 500) };
  }
}

function addUsage(total, next) {
  if (!next) return total;
  if (!total) return { input: next.input || 0, output: next.output || 0 };
  return { input: (total.input || 0) + (next.input || 0), output: (total.output || 0) + (next.output || 0) };
}

function geminiUsage(usage) {
  if (!usage) return null;
  return {
    input: usage.promptTokenCount || 0,
    output: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
  };
}

function toOpenAiTool(def) {
  return {
    type: 'function',
    function: { name: def.name, description: def.description, parameters: def.parameters },
  };
}

function toAnthropicTool(def) {
  return { name: def.name, description: def.description, input_schema: def.parameters };
}

/** Gemini's Schema subset uses upper-case types and rejects additionalProperties. */
function toGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const key of Object.keys(schema)) {
    if (key === 'additionalProperties') continue;
    if (key === 'type' && typeof schema[key] === 'string') {
      out.type = schema[key].toUpperCase();
    } else if (key === 'properties' && schema.properties && typeof schema.properties === 'object') {
      out.properties = {};
      for (const name of Object.keys(schema.properties)) {
        out.properties[name] = toGeminiSchema(schema.properties[name]);
      }
    } else if (key === 'items') {
      out.items = toGeminiSchema(schema.items);
    } else {
      out[key] = schema[key];
    }
  }
  return out;
}

function toGeminiTool(def) {
  return {
    name: def.name,
    description: def.description,
    parameters: toGeminiSchema(def.parameters),
  };
}

function toolEvent(name, args, onEvent) {
  try {
    onEvent({ type: 'tool', name, detail: describeCall(name, args) });
  } catch (_) { /* UI event handlers must never break a turn */ }
}

/**
 * Detect runaway tool loops without punishing long, productive work.
 *
 * Only two patterns count as a loop: the model calls the exact same tool with
 * the exact same arguments several times in a row, or it keeps receiving the
 * exact same result for that call. Both are cheap to observe and independent
 * of how chatty a legitimately long task is.
 */
function createToolLoopGuard() {
  let total = 0;
  let prevCall = '';
  let sameCall = 0;
  let prevPair = '';
  let samePair = 0;
  return {
    observe(name, args, result) {
      total += 1;
      let argKey;
      try { argKey = JSON.stringify(args || {}); } catch (_) { argKey = String(args || ''); }
      const callKey = String(name || '?') + '\u0000' + argKey;
      const pairKey = callKey + '\u0000' + String(result);
      if (callKey === prevCall) sameCall += 1;
      else { prevCall = callKey; sameCall = 1; }
      if (pairKey === prevPair) samePair += 1;
      else { prevPair = pairKey; samePair = 1; }

      if (samePair >= MAX_SAME_RESULT) {
        return '模型连续 ' + samePair + ' 次收到完全相同的工具结果（' +
          describeCall(name, args) + '），看起来陷入了循环，已停止。请把任务拆小，或换一个模型重试。';
      }
      if (sameCall >= MAX_SAME_CALL) {
        return '模型连续 ' + sameCall + ' 次调用同一个工具（' +
          describeCall(name, args) + '），看起来陷入了循环，已停止。请把任务拆小，或换一个模型重试。';
      }
      if (total >= MAX_TOOL_CALLS) {
        return '本轮工具调用达到 ' + MAX_TOOL_CALLS +
          ' 次上限，已停止。已完成的部分保留在会话里；请把任务拆小后重试。';
      }
      return '';
    },
  };
}

function appendText(state, chunk, round) {
  if (!chunk) return;
  let prefix = '';
  if (state.text && round > 0) {
    if (!/\s$/.test(state.text)) prefix = '\n\n';
  }
  state.text += prefix + chunk;
  if (prefix) state.onEvent({ type: 'delta', text: prefix });
  state.onEvent({ type: 'delta', text: chunk });
}

function addWarning(cur, next) {
  if (!next) return cur;
  return cur ? cur + ' ' + next : next;
}

/**
 * Only calls that cannot mutate the project may overlap. read_file/list_dir
 * are independent; write_file/run_command keep the model's original order so
 * an edit is never applied before the read it depends on.
 */
const PARALLEL_SAFE_TOOLS = new Set(['read_file', 'list_dir']);

async function runToolCalls(calls, toolbox, onEvent, loopGuard, signal) {
  const results = new Array(calls.length);
  let i = 0;
  while (i < calls.length) {
    if (signal && signal.aborted) return { results, aborted: true };
    const call = calls[i];
    if (!call.error && PARALLEL_SAFE_TOOLS.has(call.name)) {
      let end = i + 1;
      while (end < calls.length && !calls[end].error && PARALLEL_SAFE_TOOLS.has(calls[end].name)) end += 1;
      const batch = calls.slice(i, end);
      for (const item of batch) toolEvent(item.name, item.args, onEvent);
      const outputs = await Promise.all(batch.map((item) => Promise.resolve()
        .then(() => toolbox.run(item.name, item.args))
        .catch((err) => 'ERROR: 工具执行失败：' + String(err && err.message || err))));
      for (let k = 0; k < batch.length; k += 1) {
        results[i + k] = String(outputs[k]);
        if (signal && signal.aborted) return { results, aborted: true };
        const loopError = loopGuard.observe(batch[k].name, batch[k].args, outputs[k]);
        if (loopError) return { results, loopError };
      }
      i = end;
      continue;
    }
    toolEvent(call.name, call.args, onEvent);
    let result;
    if (call.error) {
      result = call.error;
    } else {
      try {
        result = await toolbox.run(call.name, call.args);
      } catch (err) {
        result = 'ERROR: 工具执行失败：' + String(err && err.message || err);
      }
    }
    results[i] = String(result);
    if (signal && signal.aborted) return { results, aborted: true };
    const loopError = loopGuard.observe(call.name, call.args, result);
    if (loopError) return { results, loopError };
    i += 1;
  }
  return { results };
}

/**
 * Read the images that can honestly be sent inline. The main process already
 * wrote them inside the project; this re-checks containment and size because
 * the record crosses a process boundary.
 */
function loadInlineImages(opts) {
  const list = Array.isArray(opts.attachments) ? opts.attachments : [];
  const root = String(opts.cwd || '');
  const resolvedRoot = root ? path.resolve(root) : '';
  const out = [];
  for (const f of list) {
    if (!f || f.kind !== 'image') continue;
    const mime = String(f.mime || '').toLowerCase();
    if (!IMAGE_MEDIA.has(mime)) continue;
    const rel = String(f.relPath || '');
    if (!rel) continue;
    const abs = resolvedRoot ? path.resolve(resolvedRoot, rel) : '';
    if (!abs || !(abs === resolvedRoot || abs.startsWith(resolvedRoot + path.sep))) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || !stat.size || stat.size > IMAGE_MAX_BYTES) continue;
      out.push({ mime, data: fs.readFileSync(abs).toString('base64'), name: String(f.name || '图片') });
      if (out.length >= IMAGE_MAX_COUNT) break;
    } catch (_) { /* missing file: the text prompt still carries its path */ }
  }
  return out;
}

function inlineImageNote(opts, images) {
  const list = Array.isArray(opts.attachments) ? opts.attachments : [];
  const total = list.filter((f) => f && f.kind === 'image').length;
  if (!total || images.length >= total) return '';
  return '有 ' + (total - images.length) + ' 张图片超出内联大小/格式限制或读取失败，已改在文本里给出项目内路径。';
}

function openAiUserContent(prompt, images) {
  if (!images.length) return prompt;
  return [{ type: 'text', text: prompt }].concat(images.map((im) => ({
    type: 'image_url',
    image_url: { url: 'data:' + im.mime + ';base64,' + im.data },
  })));
}

function anthropicUserContent(prompt, images) {
  if (!images.length) return prompt;
  return [{ type: 'text', text: prompt }].concat(images.map((im) => ({
    type: 'image',
    source: { type: 'base64', media_type: im.mime, data: im.data },
  })));
}

function geminiUserParts(prompt, images) {
  const parts = [{ text: prompt }];
  for (const im of images) parts.push({ inlineData: { mimeType: im.mime, data: im.data } });
  return parts;
}

/** A 4xx/5xx that names images is a capability refusal, not a bad key/model. */
function isImageRejected(res) {
  if (!res || res.ok) return false;
  if (![400, 413, 415, 422, 500, 501].includes(Number(res.status))) return false;
  return /(image|vision|multimodal|media|content.?type|图片)/i.test(errorMessage(res));
}

/** OpenAI-compatible /chat/completions with a tool loop. */
async function runOpenAi(opts) {
  const { p, model, prompt, system, timeoutMs, deadlineAt, timeoutSec, signal, onEvent } = opts;
  const toolbox = opts.toolbox;
  let images = loadInlineImages(opts);
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: openAiUserContent(prompt, images) });
  const state = { text: '', onEvent };
  let usage = null;
  let toolsEnabled = toolbox.defs.length > 0;
  let warning = inlineImageNote(opts, images);
  const loopGuard = createToolLoopGuard();
  const url = chatEndpoint(p, model);
  let streamMode = true;

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    if (signal && signal.aborted) {
      return { ok: false, text: state.text, usage, error: '已停止', errorKind: 'aborted', aborted: true };
    }
    // The limit is for the whole turn, not for each of up to 40 requests.
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) {
      return {
        ok: false, text: state.text, usage, warning,
        error: '整轮调用超过 ' + timeoutSec + ' 秒，已停止。', errorKind: 'stall',
      };
    }
    const body = { model, messages, stream: streamMode };
    if (toolsEnabled) {
      body.tools = toolbox.defs.map(toOpenAiTool);
      body.tool_choice = 'auto';
    }
    const reqOpts = { timeoutMs: remaining, signal };
    const res = streamMode
      ? await requestOpenAiStream(url, authHeaders(p, opts.apiKey), body, reqOpts,
        (chunk) => appendText(state, chunk, step))
      : await requestJson('POST', url, authHeaders(p, opts.apiKey), body, reqOpts);
    if (!res.ok) {
      if (streamMode && step === 0 && isStreamUnsupported(res)) {
        streamMode = false;
        warning = addWarning(warning, '这个网关不支持流式响应，已改为整段返回（不影响结果）。');
        continue;
      }
      if (step === 0 && images.length && isImageRejected(res)) {
        images = [];
        messages[system ? 1 : 0].content = prompt;
        warning = addWarning(warning, '这个模型/网关不接受图片，已去掉图片改用纯文本重试；附件路径仍在提示词里，模型可自行读取。');
        continue;
      }
      if (step === 0 && toolsEnabled && isToolUnsupported(res)) {
        toolsEnabled = false;
        warning = addWarning(warning, '该模型不支持工具调用，已降级为纯文本回复；它无法直接读写项目文件。');
        continue;
      }
      return Object.assign(failure(res), { text: state.text, usage, warning });
    }
    const choice = res.json && res.json.choices && res.json.choices[0];
    const msg = (choice && choice.message) || {};
    const content = openAiText(msg.content);
    if (!res.streamed) appendText(state, content, step);
    usage = addUsage(usage, res.json && res.json.usage ? {
      input: res.json.usage.prompt_tokens || 0,
      output: res.json.usage.completion_tokens || 0,
    } : null);

    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (!rawCalls.length) {
      if (!state.text.trim()) {
        return { ok: false, text: '', usage, error: '模型返回了空内容。', errorKind: 'empty', warning };
      }
      return { ok: true, text: state.text, usage, model, warning };
    }

    const calls = rawCalls.map((call, i) => {
      const rawArgs = typeof (call.function && call.function.arguments) === 'string'
        ? call.function.arguments
        : JSON.stringify((call.function && call.function.arguments) || {});
      const args = parseToolArgs(rawArgs);
      return {
        id: call.id || ('call_' + step + '_' + i),
        name: call.function && call.function.name,
        args,
        rawArgs,
        error: args && args.__parse_error ? 'ERROR: 工具参数不是合法 JSON：' + args.__parse_error : '',
      };
    });
    messages.push({
      role: 'assistant',
      content: content || null,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.rawArgs },
      })),
    });

    const ran = await runToolCalls(calls, toolbox, onEvent, loopGuard, signal);
    for (let k = 0; k < calls.length; k += 1) {
      const result = ran.results[k] == null ? 'ERROR: 工具没有返回结果。' : ran.results[k];
      messages.push({ role: 'tool', tool_call_id: calls[k].id, content: String(result) });
    }
    if (ran.aborted) {
      return { ok: false, text: state.text, usage, error: '已停止', errorKind: 'aborted', aborted: true };
    }
    if (ran.loopError) {
      return { ok: false, text: state.text, usage, error: ran.loopError, errorKind: 'tools', warning };
    }
  }

  return {
    ok: false, text: state.text, usage,
    error: '工具调用达到 ' + MAX_TOOL_STEPS + ' 轮上限，已停止。已完成的部分保留在会话里；请把任务拆小后重试。',
    errorKind: 'tools',
    warning,
  };
}

/** Anthropic Messages API with tool_use / tool_result blocks. */
async function runAnthropic(opts) {
  const { p, model, prompt, system, timeoutMs, deadlineAt, timeoutSec, signal, onEvent } = opts;
  const toolbox = opts.toolbox;
  let images = loadInlineImages(opts);
  const messages = [{ role: 'user', content: anthropicUserContent(prompt, images) }];
  const state = { text: '', onEvent };
  let usage = null;
  let toolsEnabled = toolbox.defs.length > 0;
  let warning = inlineImageNote(opts, images);
  const loopGuard = createToolLoopGuard();
  const url = chatEndpoint(p, model);
  const maxTokens = Math.max(256, Math.min(65536, Number(p.maxTokens) || DEFAULT_MAX_TOKENS));

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    if (signal && signal.aborted) {
      return { ok: false, text: state.text, usage, error: '已停止', errorKind: 'aborted', aborted: true };
    }
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) {
      return {
        ok: false, text: state.text, usage, warning,
        error: '整轮调用超过 ' + timeoutSec + ' 秒，已停止。', errorKind: 'stall',
      };
    }
    const body = { model, max_tokens: maxTokens, messages };
    if (system) body.system = system;
    if (toolsEnabled) body.tools = toolbox.defs.map(toAnthropicTool);
    const res = await requestJson('POST', url, authHeaders(p, opts.apiKey), body, { timeoutMs: remaining, signal });
    if (!res.ok) {
      if (step === 0 && images.length && isImageRejected(res)) {
        images = [];
        messages[0].content = prompt;
        warning = addWarning(warning, '这个模型/网关不接受图片，已去掉图片改用纯文本重试；附件路径仍在提示词里，模型可自行读取。');
        continue;
      }
      if (step === 0 && toolsEnabled && isToolUnsupported(res)) {
        toolsEnabled = false;
        warning = addWarning(warning, '该模型不支持工具调用，已降级为纯文本回复；它无法直接读写项目文件。');
        continue;
      }
      return Object.assign(failure(res), { text: state.text, usage, warning });
    }
    const data = res.json || {};
    const blocks = Array.isArray(data.content) ? data.content : [];
    const textBlocks = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string');
    const toolUses = blocks.filter((b) => b && b.type === 'tool_use');
    for (const block of textBlocks) appendText(state, block.text, step);
    usage = addUsage(usage, data.usage ? {
      input: data.usage.input_tokens || 0,
      output: data.usage.output_tokens || 0,
    } : null);

    if (!toolUses.length) {
      if (!state.text.trim()) {
        return { ok: false, text: '', usage, error: '模型返回了空内容。', errorKind: 'empty', warning };
      }
      return { ok: true, text: state.text, usage, model, warning };
    }

    messages.push({ role: 'assistant', content: blocks });
    const calls = toolUses.map((use) => ({
      name: use.name,
      args: use.input && typeof use.input === 'object' ? use.input : {},
    }));
    const ran = await runToolCalls(calls, toolbox, onEvent, loopGuard, signal);
    if (ran.aborted) {
      return { ok: false, text: state.text, usage, error: '已停止', errorKind: 'aborted', aborted: true };
    }
    if (ran.loopError) {
      return { ok: false, text: state.text, usage, error: ran.loopError, errorKind: 'tools', warning };
    }
    const results = toolUses.map((use, k) => ({
      type: 'tool_result',
      tool_use_id: use.id,
      content: ran.results[k] == null ? 'ERROR: 工具没有返回结果。' : String(ran.results[k]),
    }));
    messages.push({ role: 'user', content: results });
  }

  return {
    ok: false, text: state.text, usage,
    error: '工具调用达到 ' + MAX_TOOL_STEPS + ' 轮上限，已停止。已完成的部分保留在会话里；请把任务拆小后重试。',
    errorKind: 'tools',
    warning,
  };
}

/** Gemini generateContent with functionCall / functionResponse parts. */
async function runGemini(opts) {
  const { p, model, prompt, system, timeoutMs, deadlineAt, timeoutSec, signal, onEvent } = opts;
  const toolbox = opts.toolbox;
  let images = loadInlineImages(opts);
  const contents = [{ role: 'user', parts: geminiUserParts(prompt, images) }];
  const state = { text: '', onEvent };
  let usage = null;
  let toolsEnabled = toolbox.defs.length > 0;
  let warning = inlineImageNote(opts, images);
  const loopGuard = createToolLoopGuard();
  const url = chatEndpoint(p, model);

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    if (signal && signal.aborted) {
      return { ok: false, text: state.text, usage, error: '已停止', errorKind: 'aborted', aborted: true };
    }
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) {
      return {
        ok: false, text: state.text, usage, warning,
        error: '整轮调用超过 ' + timeoutSec + ' 秒，已停止。', errorKind: 'stall',
      };
    }
    const body = { contents };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (toolsEnabled) body.tools = [{ functionDeclarations: toolbox.defs.map(toGeminiTool) }];
    const res = await requestJson('POST', url, authHeaders(p, opts.apiKey), body, { timeoutMs: remaining, signal });
    if (!res.ok) {
      if (step === 0 && images.length && isImageRejected(res)) {
        images = [];
        contents[0].parts = geminiUserParts(prompt, []);
        warning = addWarning(warning, '这个模型/网关不接受图片，已去掉图片改用纯文本重试；附件路径仍在提示词里，模型可自行读取。');
        continue;
      }
      if (step === 0 && toolsEnabled && isToolUnsupported(res)) {
        toolsEnabled = false;
        warning = addWarning(warning, '该模型不支持工具调用，已降级为纯文本回复；它无法直接读写项目文件。');
        continue;
      }
      return Object.assign(failure(res), { text: state.text, usage, warning });
    }
    const data = res.json || {};
    if (data.promptFeedback && data.promptFeedback.blockReason) {
      return {
        ok: false, text: state.text, usage, warning,
        error: '请求被安全策略拦截：' + data.promptFeedback.blockReason,
        errorKind: 'blocked',
      };
    }
    usage = addUsage(usage, geminiUsage(data.usageMetadata));
    const cand = (data.candidates || [])[0];
    if (!cand) {
      return {
        ok: false, text: state.text, usage, warning,
        error: 'Gemini 没有返回候选内容（finishReason=' +
          ((data.candidates && data.candidates[0] && data.candidates[0].finishReason) || 'none') + '）。',
        errorKind: 'empty',
      };
    }
    const parts = (cand.content && Array.isArray(cand.content.parts)) ? cand.content.parts : [];
    for (const part of parts) {
      if (part && typeof part.text === 'string' && !part.thought) {
        appendText(state, part.text, step);
      }
    }
    const calls = parts.filter((part) => part && part.functionCall);
    if (!calls.length) {
      if (cand.finishReason && cand.finishReason !== 'STOP') {
        return {
          ok: false, text: state.text, usage, warning,
          error: 'Gemini 生成中断：' + cand.finishReason,
          errorKind: 'api',
        };
      }
      if (!state.text.trim()) {
        return { ok: false, text: '', usage, error: '模型返回了空内容。', errorKind: 'empty', warning };
      }
      return { ok: true, text: state.text, usage, model, warning };
    }

    // Keep the full model parts: Gemini 3 attaches thoughtSignature to the
    // function call and expects it back on the next request.
    contents.push({ role: 'model', parts });
    const toolCalls = calls.map((part) => ({
      name: part.functionCall.name,
      args: part.functionCall.args && typeof part.functionCall.args === 'object'
        ? part.functionCall.args : {},
    }));
    const ran = await runToolCalls(toolCalls, toolbox, onEvent, loopGuard, signal);
    if (ran.aborted) {
      return { ok: false, text: state.text, usage, error: '已停止', errorKind: 'aborted', aborted: true };
    }
    if (ran.loopError) {
      return { ok: false, text: state.text, usage, error: ran.loopError, errorKind: 'tools', warning };
    }
    const responseParts = toolCalls.map((call, k) => ({
      functionResponse: {
        name: call.name,
        response: {
          result: ran.results[k] == null ? 'ERROR: 工具没有返回结果。' : String(ran.results[k]),
        },
      },
    }));
    contents.push({ role: 'user', parts: responseParts });
  }

  return {
    ok: false, text: state.text, usage,
    error: '工具调用达到 ' + MAX_TOOL_STEPS + ' 轮上限，已停止。已完成的部分保留在会话里；请把任务拆小后重试。',
    errorKind: 'tools',
    warning,
  };
}

/**
 * Run one model turn, with tools, against a saved provider configuration.
 *
 * opts: { provider, apiKey, model, prompt, system, cwd, readOnly, autoApprove,
 *         timeoutSec, signal, onEvent }
 */
async function runTurn(opts) {
  const started = Date.now();
  const v = validateProvider(opts && opts.provider);
  if (!v.ok) {
    return { ok: false, text: '', error: v.error, errorKind: 'config', ms: 0 };
  }
  const p = v.provider;
  const model = String(opts.model || '').trim();
  if (!model) {
    return {
      ok: false, text: '',
      error: '还没有选择模型 ID。打开「设置 → 模型接入」填写模型，或在助手里指定。',
      errorKind: 'config', ms: 0,
    };
  }
  if (p.dialect === 'gemini' && /^models\//.test(model)) {
    // chatEndpoint strips it; keep the user's form harmless.
  }
  const toolbox = createToolbox({
    root: opts.cwd,
    readOnly: !!opts.readOnly,
    autoApprove: !!opts.autoApprove,
    signal: opts.signal,
  });
  const timeoutSec = Math.max(5, Math.min(3600, Number(opts.timeoutSec) || 300));
  // A caller-provided absolute deadline can only make the turn shorter, never
  // longer. This is what makes "no work starts after the deadline" testable
  // and lets a batching caller share one wall-clock budget between turns.
  const requestedDeadline = Number(opts.deadlineAt);
  const deadline = Number.isFinite(requestedDeadline) && requestedDeadline > 0
    ? Math.min(started + timeoutSec * 1000, requestedDeadline)
    : started + timeoutSec * 1000;
  const timeoutMs = Math.max(1000, deadline - Date.now());
  const shared = {
    p,
    model,
    prompt: String(opts.prompt || ''),
    system: String(opts.system || ''),
    apiKey: String(opts.apiKey || ''),
    cwd: String(opts.cwd || ''),
    attachments: Array.isArray(opts.attachments) ? opts.attachments : [],
    toolbox,
    timeoutMs,
    deadlineAt: deadline,
    timeoutSec,
    signal: opts.signal,
    onEvent: typeof opts.onEvent === 'function' ? opts.onEvent : () => {},
  };
  let res;
  try {
    if (p.dialect === 'anthropic') res = await runAnthropic(shared);
    else if (p.dialect === 'gemini') res = await runGemini(shared);
    else res = await runOpenAi(shared);
  } catch (err) {
    res = {
      ok: false,
      text: '',
      error: '模型调用异常：' + String(err && err.message || err),
      errorKind: 'api',
    };
  }
  res.ms = Date.now() - started;
  if (res.ok) {
    res.usage = res.usage || { input: 0, output: 0 };
    res.model = model;
  } else if (!res.error) {
    res.error = '模型调用失败';
    res.errorKind = res.errorKind || 'api';
  }
  return res;
}

/** GET /models, with the provider's saved model list as a fallback. */
async function listModels(provider, apiKey, opts = {}) {
  const v = validateProvider(provider);
  if (!v.ok) return { ok: false, models: [], error: v.error, errorKind: 'config' };
  const p = v.provider;
  if (!p.baseUrl) return { ok: false, models: p.models, error: '还没有填写接口地址。', errorKind: 'config' };
  if (p.dialect === 'gemini' && p.baseUrl) {
    try {
      const u = new URL(p.baseUrl);
      if (/\/openai(\/|$)/i.test(u.pathname)) {
        return { ok: false, models: p.models, error: 'Gemini 原生协议不要带 /openai 后缀。', errorKind: 'config' };
      }
    } catch (_) { /* validated above */ }
  }
  const url = modelsEndpoint(p);
  const timeoutMs = Math.min(30000, Math.max(5000, Number(opts.timeoutSec || 20) * 1000));
  const res = await requestJson('GET', url, authHeaders(p, apiKey), null, {
    timeoutMs,
    signal: opts.signal,
  });
  if (!res.ok) {
    return Object.assign(failure(res), { models: p.models, remote: false });
  }
  const data = res.json || {};
  let names = [];
  if (Array.isArray(data.data)) {
    names = data.data.map((m) => (m && (m.id || m.name)) || '').filter(Boolean);
  } else if (Array.isArray(data.models)) {
    names = data.models.filter((m) => {
      if (!m) return false;
      const methods = m.supportedGenerationMethods;
      if (Array.isArray(methods) && methods.indexOf('generateContent') === -1) return false;
      return true;
    }).map((m) => String(m.name || '').replace(/^models\//, ''));
  } else if (Array.isArray(data)) {
    names = data.map((m) => (m && (m.id || m.name)) || '').filter(Boolean);
  }
  names = cleanModels(names);
  if (!names.length) {
    return {
      ok: false, models: p.models, remote: true,
      error: '接口没有返回可识别的模型列表；请手动填写模型 ID。',
      errorKind: 'empty',
      replyModels: names,
    };
  }
  return { ok: true, models: names, remote: true, count: names.length };
}

/** One tiny request, to prove the endpoint + key + model actually work. */
async function testProvider(provider, apiKey, opts = {}) {
  const v = validateProvider(provider);
  if (!v.ok) return { ok: false, error: v.error, errorKind: 'config', ms: 0 };
  const p = v.provider;
  const model = String(opts.model || p.defaultModel || (p.models || [])[0] || '').trim();
  if (!model) return { ok: false, error: '先填写模型 ID，再测试连接。', errorKind: 'config', ms: 0 };
  const res = await runTurn({
    provider: p,
    apiKey,
    model,
    prompt: '请只回复两个字符：OK',
    system: '这是一次连接测试。不要调用工具，只回复 OK。',
    cwd: '',
    readOnly: true,
    autoApprove: false,
    timeoutSec: Math.min(60, Number(opts.timeoutSec) || 45),
    signal: opts.signal,
  });
  return {
    ok: !!res.ok,
    ms: res.ms,
    model,
    reply: res.ok ? String(res.text || '').slice(0, 400) : '',
    error: res.error || '',
    errorKind: res.errorKind || '',
    usage: res.usage || null,
    warning: res.warning || '',
  };
}

module.exports = {
  PRESETS,
  DIALECTS,
  MAX_TOOL_STEPS,
  presetById,
  presets: clonePresets,
  normalizeProvider,
  validateProvider,
  publicView,
  runTurn,
  listModels,
  testProvider,
  chatEndpoint,
  modelsEndpoint,
  authHeaders,
  classifyError,
  setFetch,
  runToolCalls,
  PARALLEL_SAFE_TOOLS,
};
