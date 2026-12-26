'use strict';
/**
 * Agent catalog + on-machine detection.
 *
 * HONESTY CONTRACT
 * ----------------
 * `verified: true` means the adapter was actually executed against the real
 * binary on a real machine during development, and its streamed output was
 * checked. In this build that is opencode, zcode, codex and the bundled
 * DeepSeek Harness `dsh`; workbuddy has also been exercised end-to-end against a
 * `custom-local:*` model. The rest are presets whose argument syntax may differ
 * between versions. `support` records
 * how much we claim:
 *   'direct'   we ship a run template and will spawn it
 *   'guidance' we only recognise the binary and hand you the command to fix
 * The UI labels each one accordingly and never claims an untested path works.
 */
const { spawnSync, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const winrun = require('./winrun');
const runtime = require('./runtime');

const CATALOG = [
  // ---------------------------------------------------------------- verified
  {
    id: 'opencode',
    label: 'OpenCode',
    vendor: 'opencode',
    support: 'direct',
    bins: ['opencode'],
    verified: true,
    jsonEvents: true,
    modelsCmd: ['models'],
    // `opencode models` talks to the provider catalogue and can time out on a
    // cold machine or a blocked network. The free pool itself rotates between
    // runs (the audit on 2026-12-14 saw 12 entries in the morning and 11
    // different entries in the afternoon), so this is only the most recent
    // observed snapshot, never a claim about what the account owns. A live
    // `opencode models` run always wins.
    modelsStatic: [
      'opencode/big-pickle',
      'opencode/deepseek-v4.1-flash-free',
      'opencode/flint-v1.1-free',
      'opencode/hy4-flash-free',
      'opencode/iceman-free',
      'opencode/mimo-v2.6-flash-free',
      'opencode/muse-ember-1.1-free',
      'opencode/nemotron-3.5-lightning-free',
      'opencode/nemotron-3.5-super-vl-free',
      'opencode/subq-savant-1.4-free',
      'opencode/tidepool-alpha-free',
    ],
    runTemplate: ['run', '--format', 'json', '{modelArgs}', '--', '{prompt}'],
    note: '本机构建已实测：流式事件、多轮会话续接、模型枚举。',
    install: { npm: 'opencode-ai', bin: 'opencode' },
  },

  // ------------------------------------------------------------------ direct
  {
    // The CLI ships inside ZCode.app; it is not on PATH. A macOS app bundle is
    // a directory, so `firstIn()` cannot find it — hence `appPaths`, resolved
    // by runtime.find(). The script has a `#!/usr/bin/env node` shebang, so it
    // must be launched through node (see `interpreter`).
    id: 'zcode',
    label: 'ZCode',
    vendor: 'Z.ai',
    support: 'direct',
    bins: ['zcode'],
    appPaths: [
      '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs',
      '~/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs',
      // Windows Electron builders install either per-user or machine-wide.
      '%LOCALAPPDATA%/Programs/ZCode/resources/glm/zcode.cjs',
      '%PROGRAMFILES%/ZCode/resources/glm/zcode.cjs',
    ],
    interpreter: true,
    verified: true,
    jsonEvents: false,
    jsonSingle: true,
    runTemplate: ['-p', '{prompt}', '--json', '--mode', 'yolo', '--cwd', '{cwd}', '{resume}'],
    note: '本机（macOS）已实测：真实改文件、单对象 JSON 输出（response/sessionId/usage）。会话续接靠 --resume。' +
      'Windows 安装路径按 Electron 布局预设，未在本机实测。',
    // ZCode has no --model flag: the model comes from its own provider config.
    // The UI must say so instead of offering a field that is silently ignored.
    modelFlag: false,
    modelNote: 'ZCode 的模型由 ZCode 应用内的配置决定，命令行不支持切换模型。',
  },
  {
    // WorkBuddy ships a complete codebuddy CLI inside its .app bundle. It is
    // not on PATH and its bin/codebuddy launcher is broken in some builds, so
    // we point at the working dist/codebuddy-lite-wb.mjs entry and run it with
    // node (`interpreter`). `appOnly` keeps a standalone `codebuddy` on PATH
    // from being mistaken for this product.
    id: 'workbuddy',
    label: 'WorkBuddy',
    vendor: 'Tencent',
    support: 'direct',
    bins: ['codebuddy-lite-wb'],
    appPaths: [
      '/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
      '~/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
      '/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
      '~/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
      // Windows Electron layout (per-user and machine-wide installs).
      '%LOCALAPPDATA%/Programs/WorkBuddy/resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
      '%LOCALAPPDATA%/Programs/WorkBuddy AI/resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
      '%PROGRAMFILES%/WorkBuddy/resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
      '%PROGRAMFILES%/WorkBuddy AI/resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
    ],
    appOnly: true,
    interpreter: true,
    // Ran a real stream-json turn on macOS against a `custom-local:*` model:
    // session_id resumed, token usage parsed. Static vendor models still need
    // the CLI's own `/login`, which is an account state, not adapter evidence.
    verified: true,
    // `--output-format stream-json` has been probed on the bundled CLI: it emits
    // system/assistant/tool/result events, including a resumable session_id and
    // token usage. Plain text gave us neither, so every WorkBuddy turn used to
    // start from zero and the multi-turn relay had no working memory.
    jsonEvents: true,
    jsonKind: 'workbuddy',
    // `--help` lists the models this install actually exposes. Custom providers
    // configured inside WorkBuddy appear as `custom-local:<id>`, which a static
    // list can never know about. Prefer the live list, fall back to the names
    // the bundled CLI is known to ship.
    modelsCmd: ['--help'],
    modelsHelp: true,
    // The CLI's own --help advertises these. They are names, not a guarantee
    // that the signed-in account is entitled to each one, so the selector is
    // still editable and the CLI's real error is shown verbatim.
    modelsStatic: [
      'auto', 'glm-5v-turbo', 'glm-5.1', 'glm-5.0-turbo', 'glm-5.0',
      'glm-4.7', 'kimi-k2.5', 'minimax-m2.7', 'deepseek-v3-2-volc',
    ],
    runTemplate: [
      '-p', '{prompt}', '--model', '{model}', '--output-format', 'stream-json',
      '--verbose', '{resume}',
    ],
    note: 'WorkBuddy 自带 CLI。命令行需要单独登录：WorkBuddy 应用里已登录，不等于 CLI 已登录。' +
      '未登录时在 BiTeam 里点「一键登录 WorkBuddy」即可，应用会走它自带的 ACP 授权并打开浏览器；' +
      '终端 `/login` 只作为兜底。账号里已配置的 custom-local 模型不依赖这次登录。' +
      '本版在 macOS 已实测 stream-json 事件流、会话续接（session_id）与 token 用量；' +
      'Windows 安装路径与 ACP 登录流程未在本机实测。' +
      '留空模型时会优先选一个已配置的自定义模型，而不是 `auto` 或名字里带 free 的失效项。',
    modelNote: '可填 WorkBuddy 的模型名：auto、glm-5v-turbo、glm-5.1、glm-5.0-turbo、glm-5.0、glm-4.7、' +
      'kimi-k2.5、minimax-m2.7、deepseek-v3-2-volc；自定义模型用 custom-local:模型ID。' +
      '留空时优先 custom-local:deepseek-v4-pro（若存在），否则选其他 custom-local 模型；' +
      'auto 和静态模型需要先在应用内一键登录。个别 custom-local 模型可能对当前账号不可用，CLI 的 404 会如实显示。',
  },
  {
    id: 'codex',
    label: 'Codex',
    vendor: 'OpenAI',
    support: 'direct',
    bins: ['codex'],
    appPaths: [
      // ChatGPT.app ships its own codex build; users who installed the desktop
      // app should not have to install the npm package a second time.
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
      '~/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    ],
    verified: true,
    jsonEvents: true,
    // `codex exec --json` is a different event shape from opencode's; the
    // runner has a dedicated reader instead of guessing at one common format.
    jsonKind: 'codex',
    // `codex debug models` prints one JSON catalog. Only the advertised
    // (visibility:list) slugs are offered; the account's entitlement is still
    // decided by Codex itself and its error is shown verbatim.
    modelsCmd: ['debug', 'models'],
    modelsJson: 'codex',
    runTemplate: [
      'exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write',
      '--model', '{model}', '{prompt}',
    ],
    note: '本机 0.174.0 已实测：--json 事件流、--skip-git-repo-check、--sandbox。' +
      '非 git 项目也能运行；留空模型时会从 `codex debug models` 里挑选可用项。' +
      'ChatGPT 账号与 API Key 账号可用的模型不同，CLI 的报错原文会显示在消息里。',
    modelNote: '留空自动选用 `codex debug models` 中可见的模型；也可填账号实际可用的模型名。' +
      '若使用 ~/.codex/config.toml 的默认模型而它与登录方式不匹配，Codex 会明确报错。',
    install: { npm: '@openai/codex', bin: 'codex' },
  },
  {
    id: 'claude',
    label: 'Claude Code',
    vendor: 'Anthropic',
    support: 'direct',
    bins: ['claude'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['-p', '{prompt}', '--model', '{model}'],
    note: '预设 `claude -p`（非交互模式）。',
    install: { npm: '@anthropic-ai/claude-code', bin: 'claude' },
  },
  {
    id: 'cursor-agent',
    label: 'Cursor Agent',
    vendor: 'Cursor',
    support: 'direct',
    bins: ['cursor-agent'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['-p', '{prompt}', '--model', '{model}'],
    note: '预设 `cursor-agent -p`。',
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    vendor: 'Google',
    support: 'direct',
    bins: ['antigravity'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['-p', '{prompt}'],
    modelFlag: false,
    note: '预设 `antigravity -p`；该工具的模型由它自己的配置决定，先核对命令。',
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    vendor: 'Google',
    support: 'direct',
    bins: ['gemini'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['-p', '{prompt}', '--model', '{model}'],
    note: '预设 `gemini -p`；个人 Google 账号已不再支持，需 API key 或企业账号。',
    install: { npm: '@google/gemini-cli', bin: 'gemini' },
  },
  {
    id: 'qwen',
    label: 'Qwen Code',
    vendor: 'Alibaba',
    support: 'direct',
    bins: ['qwen'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['-p', '{prompt}', '--model', '{model}'],
    note: '预设 `qwen -p`。',
    install: { npm: '@qwen-code/qwen-code', bin: 'qwen' },
  },
  {
    id: 'codebuddy',
    label: 'CodeBuddy CLI',
    vendor: 'Tencent',
    support: 'direct',
    bins: ['codebuddy'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['-p', '{prompt}', '--model', '{model}'],
    note: '预设 `codebuddy -p`。',
    install: { npm: '@tencent-ai/codebuddy-code', bin: 'codebuddy' },
  },
  {
    id: 'kiro',
    label: 'Kiro CLI',
    vendor: 'AWS',
    support: 'direct',
    bins: ['kiro-cli', 'kiro'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['chat', '--no-interactive', '{prompt}'],
    note: '预设 `kiro-cli chat --no-interactive`。',
  },
  {
    id: 'cline',
    label: 'Cline',
    vendor: 'Cline',
    support: 'direct',
    bins: ['cline'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['{prompt}'],
    note: '预设把提示词作为唯一参数；需按实际 CLI 调整。',
    install: { npm: 'cline', bin: 'cline' },
  },
  {
    id: 'kilo',
    label: 'Kilo Code',
    vendor: 'Kilo',
    support: 'direct',
    bins: ['kilo', 'kilocode'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['{prompt}'],
    note: '预设把提示词作为唯一参数；需按实际 CLI 调整。',
    install: { npm: 'kilocode', bin: 'kilocode' },
  },
  {
    id: 'hermes',
    label: 'Hermes Agent',
    vendor: 'Hermes',
    support: 'direct',
    bins: ['hermes'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['run', '{prompt}'],
    note: '预设 `hermes run`；需按实际 CLI 调整。',
    install: { npm: 'hermes-agent', bin: 'hermes' },
  },
  {
    id: 'omp',
    label: 'Oh My Pi',
    vendor: 'Oh My Pi',
    support: 'direct',
    bins: ['omp', 'oh-my-pi'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['{prompt}'],
    note: '预设把提示词作为唯一参数；需按实际 CLI 调整。',
    install: { npm: 'oh-my-pi', bin: 'omp' },
  },

  // ---------------------------------------------------------------- guidance
  {
    id: 'copilot',
    label: 'GitHub Copilot CLI',
    vendor: 'GitHub',
    support: 'guidance',
    bins: ['copilot'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['-p', '{prompt}', '--model', '{model}'],
    note: '仅识别二进制，未验证调用方式。请先在终端手动跑通再填命令模板。',
    install: { npm: '@github/copilot', bin: 'copilot' },
  },
  {
    id: 'grok',
    label: 'Grok Build',
    vendor: 'xAI',
    support: 'guidance',
    bins: ['grok'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['{prompt}'],
    note: '仅识别二进制，未验证调用方式。',
  },
  {
    // DeepSeek Harness ships its `dsh` launcher inside the .app bundle; it is
    // not on PATH. The launcher is a POSIX shell script that re-executes the
    // app binary with ELECTRON_RUN_AS_NODE, so it must be spawned directly
    // (`interpreter` would try to run the shell script with node).
    //
    // Two headless facts were verified against the real CLI:
    //   * `--patch` is a GLOBAL flag and must appear BEFORE `--profile`;
    //     `dsh --profile headless --patch x.yml` fails with "unknown option".
    //   * headless has no `--model` flag. Model switching is done by a temp
    //     patch overlay on `agent-default-model` (see runner.buildDshArgs).
    id: 'deepseek',
    label: 'DeepSeek Harness',
    vendor: 'DeepSeek',
    support: 'direct',
    bins: ['dsh'],
    appPaths: [
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
      '~/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
      // Windows layout is included for parity but was NOT executed on this
      // machine; the Mac paths above are the ones actually verified.
      '%LOCALAPPDATA%/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd',
      '%PROGRAMFILES%/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd',
    ],
    verified: true,
    jsonEvents: true,
    jsonKind: 'dsh',
    // The names below came from the provider's own 400 response, not from a
    // guessed catalogue: "The supported API model names are deepseek-flash,
    // deepseek-v4-pro". The picker is still editable.
    modelsStatic: ['deepseek-flash', 'deepseek-v4-pro'],
    modelFlag: true,
    runTemplate: ['--profile', 'headless', '--json', '{prompt}'],
    note: '本机（macOS）已实测：DeepSeek Harness 自带 dsh、headless NDJSON 事件、会话续接（--session-id）、' +
      '模型切换（全局 --patch 覆盖 agent-default-model）与只读沙箱（DSH_PERMISSION_MODE=read-only）。' +
      '不需要单独安装：检测到 DeepSeek Harness 应用即可用。Windows 路径按 Electron 布局预设，未在本机实测。',
    modelNote: '可选 deepseek-flash / deepseek-v4-pro（服务端实际支持的名称）。' +
      'headless 没有 --model 参数，BiTeam 会写一个临时 patch，通过全局 --patch 覆盖 agent-default-model；' +
      '选到账号不支持的模型时，CLI 的真实 400 报错会原样显示。留空默认 deepseek-flash。',
  },
  {
    id: 'goose',
    label: 'Goose',
    vendor: 'Block',
    support: 'guidance',
    bins: ['goose'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['run', '-t', '{prompt}'],
    note: '预设 `goose run -t`；未实测。',
  },
  {
    id: 'aider',
    label: 'Aider',
    vendor: 'Aider',
    support: 'guidance',
    bins: ['aider'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['--message', '{prompt}', '--yes', '--model', '{model}'],
    note: '预设 `aider --message ... --yes`；未实测。',
    install: { pip: 'aider-chat', bin: 'aider' },
  },
  {
    id: 'pi',
    label: 'Pi',
    vendor: 'Pi',
    support: 'guidance',
    bins: ['pi'],
    verified: false,
    jsonEvents: false,
    runTemplate: ['{prompt}'],
    note: '仅识别二进制，未验证调用方式。',
    install: { npm: 'pi', bin: 'pi' },
  },
];

const SUPPORT_LABEL = {
  verified: '已验证',
  direct: '预设',
  guidance: '仅识别',
};

/** Where a working binary came from — shown next to the agent in the UI. */
const SOURCE_LABEL = {
  bundled: '应用内置',
  app: '已装到应用目录',
  'app-bundle': '随所属应用提供',
  path: '本机已安装',
};

function supportOf(spec) {
  if (spec.verified) return 'verified';
  return spec.support || 'guidance';
}

/**
 * Whether this agent's CLI actually accepts a model selection. The template is
 * the source of truth: a `{model}` placeholder means the flag exists. `modelNote`
 * alone is NOT evidence — ZCode carries such a note precisely to explain that
 * it cannot switch models, and treating that as support would offer a field
 * whose value is silently dropped.
 */
function modelSupported(spec) {
  if (spec.modelFlag === false) return false;
  if (spec.modelFlag === true) return true;
  return (spec.runTemplate || []).some((t) => t.indexOf('{model') !== -1);
}

/**
 * Locate a binary: bundled first, then the app's own runtime dir, then PATH.
 * Returns { path, source } where source is 'bundled' | 'app' | 'path'.
 *
 * Do NOT use the `which` command here. A Finder-launched app has a stub PATH,
 * so `which` reports "not found" for things the user can plainly run in their
 * own terminal. runtime.js scans a reconstructed PATH instead.
 *
 * `appPaths` covers CLIs that ship inside another application's bundle (ZCode's
 * zcode.cjs lives in /Applications/ZCode.app and is never on PATH).
 */
/**
 * Expand the path forms an app bundle can take across platforms:
 * `~/…` on macOS/Linux, `%LOCALAPPDATA%` on Windows, `${HOME}` anywhere.
 * Unknown variables are left untouched so a bogus path simply fails stat().
 */
function expandHome(p) {
  if (!p) return p;
  let s = p;
  if (s === '~') return os.homedir();
  if (s.startsWith('~/')) s = path.join(os.homedir(), s.slice(2));
  s = s.replace(/%([^%]+)%/g, (m, name) => process.env[name] || m);
  s = s.replace(/\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => process.env[a || b] || m);
  return s;
}

function locateApp(appPaths) {
  for (const raw of appPaths || []) {
    const p = expandHome(raw);
    try {
      if (p && fs.statSync(p).isFile()) return { path: p, source: 'app-bundle' };
    } catch (_) { /* keep looking */ }
  }
  return null;
}

function locate(bin, appPaths) {
  const hit = runtime.find(bin);
  if (hit) return hit;
  const app = locateApp(appPaths);
  if (app) return Object.assign(app, { source: 'app' });
  return null;
}

/** Resolve a whole catalog entry (honours `appOnly`). */
function locateSpec(spec) {
  if (!spec) return null;
  if (spec.appOnly) return locateApp(spec.appPaths);
  for (const b of spec.bins || []) {
    const hit = locate(b, spec.appPaths);
    if (hit) return Object.assign({ bin: b }, hit);
  }
  return null;
}

function which(bin) {
  const hit = locate(bin);
  return hit ? hit.path : null;
}

/**
 * Environment for a spawned agent CLI.
 *
 * ZCode ships inside an application bundle and, when it is not started by its
 * own launcher, guesses the provider-config paths relative to the wrong
 * directory. The result is the reported failure:
 *   "无法定位 CLI ZCode Built-in Provider Config: .../glm/provider/zcode-builtin.json"
 * It expects these two variables; derive them from the actual binary location
 * so the fix works wherever ZCode.app is installed.
 */
function zcodeEnv(e, binPath) {
  if (!binPath) return e;
  const resources = path.resolve(path.dirname(path.dirname(binPath)));
  const builtin = path.join(resources, 'config', 'provider', 'zcode-builtin.json');
  try {
    if (fs.statSync(builtin).isFile()) e.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtin;
  } catch (_) { /* older/newer layout: let the CLI report it honestly */ }
  const personal = path.join(os.homedir(), '.zcode', 'v2', 'provider_config.json');
  try {
    if (fs.statSync(personal).isFile()) e.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = personal;
  } catch (_) { /* first run before login: leave it unset */ }
  return e;
}

function childEnv(agentId, binPath) {
  const e = Object.assign({}, process.env);
  // A node-based CLI must never inherit Electron's "run as plain node" flag.
  delete e.ELECTRON_RUN_AS_NODE;
  // WorkBuddy's launcher sets these to force the headless bundle. They make the
  // CLI print `-p` results, but they also break anything that needs the normal
  // bundle (notably the manual /login TUI). A parent shell may have exported
  // them, so never pass them through: BiTeam always calls the CLI in -p mode.
  if (agentId === 'workbuddy') {
    delete e.CODEBUDDY_FORCE_HEADLESS_BUNDLE;
    delete e.CODEBUDDY_FORCE_LITE_WB_BUNDLE;
  }
  // Give children the reconstructed PATH, otherwise `npm`, `node` and anything
  // a tool shells out to are invisible from a Finder-launched app.
  e.PATH = runtime.pathEnv();
  if (process.platform === 'win32') e.Path = e.PATH;
  if (agentId === 'zcode') zcodeEnv(e, binPath);
  return e;
}

/* ------------------------------------------------ version cache (non-blocking) */

const VERSION_TTL = 24 * 60 * 60 * 1000;
// A probe that failed (timeout, binary busy, path temporarily missing) used to
// be cached as version "" for a full day, so the UI showed no version until the
// next day. Retry empty results quickly instead of persisting the failure.
const VERSION_RETRY_TTL = 10 * 60 * 1000;
let versionCache = null;

function versionCacheFile() {
  return path.join(runtime.dataDir(), 'agent-versions.json');
}

function loadVersions() {
  if (versionCache) return versionCache;
  try {
    const j = JSON.parse(fs.readFileSync(versionCacheFile(), 'utf8'));
    versionCache = j && typeof j === 'object' ? j : {};
  } catch (_) {
    versionCache = {};
  }
  return versionCache;
}

function saveVersions() {
  try {
    fs.mkdirSync(runtime.dataDir(), { recursive: true });
    fs.writeFileSync(versionCacheFile(), JSON.stringify(versionCache || {}) + '\n', { mode: 0o600 });
  } catch (_) { /* cache only */ }
}

function cachedVersion(binPath) {
  const e = loadVersions()[binPath];
  return e && typeof e.version === 'string' ? e.version : '';
}

/** Is a cache entry recent enough to skip a new `--version` probe? */
function versionEntryFresh(entry, now) {
  if (!entry || typeof entry.ts !== 'number') return false;
  const ttl = typeof entry.version === 'string' && entry.version
    ? VERSION_TTL
    : VERSION_RETRY_TTL;
  return (now == null ? Date.now() : now) - entry.ts < ttl;
}

/**
 * How to execute a script that may need an interpreter. When no system node
 * exists, reuse Electron's own binary in Node mode — this is what makes a
 * node-based CLI work on a machine that never installed Node.
 */
function launchFor(spec, binPath) {
  if (!spec || !spec.interpreter || process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath || '')) {
    return { cmd: binPath, args: [] };
  }
  if (!spec.interpreter) return { cmd: binPath, args: [] };
  const node = runtime.find('node');
  if (node) return { cmd: node.path, args: [binPath] };
  return { cmd: process.execPath, args: [binPath], electronNode: true };
}

function probeVersionAsync(spec, binPath) {
  return new Promise((resolve) => {
    const l = launchFor(spec, binPath);
    const env = childEnv(spec && spec.id, binPath);
    if (l.electronNode) env.ELECTRON_RUN_AS_NODE = '1';
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let launch;
    try {
      launch = winrun.prepare(l.cmd, l.args.concat(['--version']), env);
      const child = execFile(launch.cmd, launch.args, {
        encoding: 'utf8',
        // The 182–213 MB single-file CLIs can take well over 6 s on their
        // first launch (Rosetta translation, Windows AV scanning a new exe).
        // This runs off the UI path, so a longer bound is cheaper than
        // reporting "no version" for a binary that is actually fine.
        timeout: 20000,
        maxBuffer: 1024 * 1024,
        shell: false,
        env: launch.env,
      }, (err, stdout, stderr) => {
        launch.cleanup();
        const out = ((stdout || '') + (stderr || '')).trim();
        const m = out.match(/\d+\.\d+(\.\d+)?/);
        finish(m ? m[0] : (out.split(/\r?\n/)[0] || '').slice(0, 40));
      });
      // execFile already enforces timeout, but a hung child can outlive it;
      // make sure we never leave the promise pending or the argv file behind.
      child.on('error', () => { launch.cleanup(); finish(''); });
    } catch (_) {
      if (launch) launch.cleanup();
      finish('');
    }
  });
}

/** Blocking version probe kept for plain-node scripts; prefers the cache. */
function probeVersion(binPath) {
  let launch;
  try {
    launch = winrun.prepare(binPath, ['--version'], childEnv());
    const r = spawnSync(launch.cmd, launch.args, {
      encoding: 'utf8',
      timeout: 15000,
      shell: false,
      env: launch.env,
    });
    const out = ((r.stdout || '') + (r.stderr || '')).trim();
    const m = out.match(/\d+\.\d+(\.\d+)?/);
    return m ? m[0] : (out.split(/\r?\n/)[0] || '').slice(0, 40);
  } catch (_) {
    return '';
  } finally {
    if (launch) launch.cleanup();
  }
}

/**
 * Fast, side-effect-free detection: filesystem lookups and cached versions
 * only. This runs on every boot and on every assistant-modal open, so it must
 * never spawn a process — the old version spawned `--version` synchronously
 * inside the Electron main process and froze the whole window on slow machines.
 */
function detect() {
  return CATALOG.map((a) => {
    const hit = locateSpec(a);
    const support = supportOf(a);
    return {
      id: a.id,
      label: a.label,
      vendor: a.vendor,
      support,
      supportLabel: SUPPORT_LABEL[support],
      verified: !!a.verified,
      note: a.note,
      modelNote: a.modelNote || '',
      modelSupported: modelSupported(a),
      jsonEvents: !!a.jsonEvents,
      jsonSingle: !!a.jsonSingle,
      interpreter: !!a.interpreter,
      runTemplate: a.runTemplate,
      install: a.install || null,
      installed: !!hit,
      bin: hit ? hit.bin : null,
      path: hit ? hit.path : null,
      source: hit ? hit.source : '',
      sourceLabel: hit ? (SOURCE_LABEL[hit.source] || '') : '',
      version: hit ? cachedVersion(hit.path) : '',
    };
  });
}

/**
 * Fill in versions off the critical path and return a refreshed detection.
 * Called by the renderer after first paint; the UI can show "检测中…" and then
 * update in place. Bounded concurrency keeps a machine with many adapters from
 * spawning a dozen processes at once.
 *
 * opts.only   — restrict probes to these adapter ids
 * opts.force  — ignore the cache for these adapter ids (self-test uses this to
 *               prove that the shipped binary really answers `--version`)
 */
async function probeVersions(opts) {
  await runtime.refreshLoginPath().catch(() => '');
  const cache = loadVersions();
  const only = opts && Array.isArray(opts.only) ? new Set(opts.only) : null;
  const force = new Set(opts && Array.isArray(opts.force) ? opts.force : []);
  const todo = [];
  for (const a of CATALOG) {
    if (only && !only.has(a.id)) continue;
    const hit = locateSpec(a);
    if (!hit) continue;
    if (!force.has(a.id) && versionEntryFresh(cache[hit.path])) continue;
    todo.push({ spec: a, binPath: hit.path });
  }
  const queue = todo.slice();
  const worker = async () => {
    while (queue.length) {
      const job = queue.shift();
      const v = await probeVersionAsync(job.spec, job.binPath);
      cache[job.binPath] = { version: v, ts: Date.now() };
    }
  };
  const n = Math.min(3, Math.max(1, queue.length));
  await Promise.all(Array.from({ length: n }, worker));
  if (todo.length) saveVersions();
  return detect();
}

function byId(id) {
  return CATALOG.find((a) => a.id === id) || null;
}

/**
 * Model list for agents that can enumerate them.
 * Async version used by the IPC handler: `opencode models` can take seconds and
 * must not block the main process while the user is looking at the modal.
 */
function staticModels(spec) {
  return Array.isArray(spec.modelsStatic)
    ? spec.modelsStatic.filter((s) => typeof s === 'string' && s).slice(0, 200)
    : [];
}

/**
 * Codex's `debug models` is one JSON document (the raw catalog), not one model
 * per line. Only offer the advertised entries; hidden/internal models stay out
 * of the picker — Codex still has the final say on what the account can use.
 */
function parseCodexModels(stdout) {
  let j;
  try { j = JSON.parse(String(stdout || '').trim()); } catch (_) { return []; }
  const rows = j && Array.isArray(j.models) ? j.models : [];
  const out = [];
  for (const m of rows) {
    if (!m || typeof m.slug !== 'string') continue;
    const slug = m.slug.trim();
    if (!/^[\w.:-]+$/.test(slug)) continue;
    if (m.visibility === 'hide') continue;
    if (out.indexOf(slug) === -1) out.push(slug);
  }
  return out.slice(0, 200);
}

/**
 * WorkBuddy's `--help` prints the accepted IDs in one parenthesised list:
 *   --model <model>   Model for the current session... Currently supported:
 *                     (auto, glm-5.1, custom-local:my-model)
 * Account-specific `custom-local:*` entries only appear here, so this output
 * is the account's real menu. Parse just the `--model` line — not
 * `--fallback-model` or `--text-to-image-model`.
 */
function parseHelpModels(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    // `\b` after `<model>` is wrong: `>` and the following space are both
    // non-word characters, so the boundary never matches. Require whitespace
    // or end-of-line instead.
    if (!/^\s*--model\s+<model>(?:\s|$)/.test(lines[i])) continue;
    // The list can be on the same line or wrapped onto the next one.
    let block = lines[i];
    for (let j = i + 1; j < lines.length && block.indexOf(')') === -1; j++) {
      if (/^\s*-{1,2}[A-Za-z]/.test(lines[j])) break;
      block += ' ' + lines[j];
    }
    const m = block.match(/\(([^()]*)\)\s*$/);
    if (!m) return [];
    const out = [];
    for (const raw of m[1].split(/[,，]/)) {
      const id = raw.trim().replace(/^['"]|['"]$/g, '');
      if (!id || id.length > 160) continue;
      // Model IDs we can pass safely as a single argv token. custom-local:...
      // and vendor/model forms are both valid; flags/whitespace are not.
      if (!/^[A-Za-z0-9][\w.:/@+-]*$/.test(id)) continue;
      if (out.indexOf(id) === -1) out.push(id);
    }
    return out.slice(0, 200);
  }
  return [];
}

function parseModelsOutput(spec, stdout) {
  if (spec && spec.modelsHelp) {
    const live = parseHelpModels(stdout);
    // An older build may not print the list; the known-good names are still a
    // better starting point than an empty selector. Both are only suggestions.
    return live.length ? live : staticModels(spec);
  }
  if (spec && spec.modelsJson === 'codex') {
    const live = parseCodexModels(stdout);
    return live.length ? live : staticModels(spec);
  }
  const live = String(stdout || '').split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && /^[\w.-]+\/[\w.\-/]+$/.test(s))
    .slice(0, 200);
  // An enumeration that returns nothing (CLI timeout, blocked network, older
  // build) must not empty the picker when the adapter ships known-good names.
  return live.length ? live : staticModels(spec);
}

function listModelsAsync(agent) {
  return new Promise((resolve) => {
    if (!agent) return resolve([]);
    const spec = byId(agent.id) || {};
    const cmd = spec.modelsCmd;
    if (!cmd) return resolve(staticModels(spec));
    const binPath = agent.path || (agent.bin && which(agent.bin));
    // A CLI we cannot locate still has its bundled names when the adapter
    // declares them; an empty picker is worse than a suggestion.
    if (!binPath) return resolve(staticModels(spec));
    const l = launchFor(spec, binPath);
    const env = childEnv(agent.id, binPath);
    if (l.electronNode) env.ELECTRON_RUN_AS_NODE = '1';
    let launch;
    try {
      launch = winrun.prepare(l.cmd, l.args.concat(cmd), env);
      const child = execFile(launch.cmd, launch.args, {
        encoding: 'utf8',
        timeout: 10000,
        maxBuffer: 2 * 1024 * 1024,
        shell: false,
        env: launch.env,
      }, (err, stdout) => {
        launch.cleanup();
        // A CLI that fails to enumerate its models is not proof the account has
        // none: fall back to the adapter's known-good names (help-based agents
        // only) instead of showing an empty model picker.
        if (err || !stdout) return resolve(parseModelsOutput(spec, ''));
        resolve(parseModelsOutput(spec, stdout));
      });
      child.on('error', () => { launch.cleanup(); resolve(parseModelsOutput(spec, '')); });
    } catch (_) {
      if (launch) launch.cleanup();
      resolve([]);
    }
  });
}

/** Synchronous variant for command-line test scripts. */
function listModels(agent) {
  if (!agent) return [];
  // detect() returns a trimmed view, so recover the catalog entry for modelsCmd.
  const spec = byId(agent.id) || {};
  if (!spec.modelsCmd) return staticModels(spec);
  const binPath = agent.path || (agent.bin && which(agent.bin));
  if (!binPath) return staticModels(spec);
  const l = launchFor(spec, binPath);
  const env = childEnv(agent.id, binPath);
  if (l.electronNode) env.ELECTRON_RUN_AS_NODE = '1';
  let launch;
  try {
    launch = winrun.prepare(l.cmd, l.args.concat(spec.modelsCmd), env);
    const r = spawnSync(launch.cmd, launch.args, {
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 2 * 1024 * 1024,
      shell: false,
      env: launch.env,
    });
    if (r.status !== 0 || !r.stdout) return parseModelsOutput(spec, '');
    return parseModelsOutput(spec, r.stdout);
  } catch (_) {
    return staticModels(spec);
  } finally {
    if (launch) launch.cleanup();
  }
}

/**
 * Pick a default model from an enumerated list.
 *
 * `models[0]` is not safe: opencode's free tier lists a rotating set, and some
 * entries answer `Unexpected server error`. Choosing the first line blindly
 * produced a run that failed with a bare exit code 1. Prefer a known-good
 * model, then any free one, then whatever exists.
 */
const MODEL_PREFERENCE = [
  'opencode/big-pickle',
  'opencode/deepseek-v4.1-flash-free',
  'opencode/flint-v1.1-free',
];

/**
 * Per-agent known-good defaults.
 *
 * The curated OpenCode list cannot be applied to every adapter: WorkBuddy's
 * `custom-local:*` names are per-account, and a `*-free` suffix there does not
 * mean "works without login" — one of them answers 404 on this machine.
 * Codex likewise advertises more models than a given ChatGPT plan can run.
 * These are preferences, not promises: a model the account rejects still
 * produces the CLI's own error, and the orchestrator can fall back.
 */
const AGENT_MODEL_PREFERENCE = {
  opencode: MODEL_PREFERENCE,
  // flash is the cheaper/default DeepSeek endpoint and was verified to answer
  // through the headless profile; v4-pro is the fallback.
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  workbuddy: ['custom-local:deepseek-v4-pro'],
  codex: ['gpt-6-luna', 'gpt-5.6-luna'],
};

/**
 * Entries observed to fail for this adapter's current account. Used only to
 * order defaults and fallbacks — an explicit room/assistant choice is still
 * sent as-is, because another account may have access to the same model name.
 */
const AGENT_MODEL_DEPRECATED = {
  workbuddy: ['custom-local:agnes', 'custom-local:z-ai/glm-5.3-free'],
};

/** OpenCode names free entries `*-free`; keep the test narrow but tolerant. */
function isFreeModel(id) {
  return /(?:^|[-/:])free(?:$|[-/:])/i.test(String(id || ''));
}

/**
 * Default model for an assistant that did not choose one.
 *
 * OpenCode: the curated free entries are tried first, then any other `-free`
 * entry, then a paid/unknown model. That order is correct there because the
 * names are global.
 *
 * WorkBuddy: do NOT apply the free heuristic. Its `custom-local:…-free` entries
 * are account-specific; one of them 404s. Prefer the known-good custom model,
 * then any other configured custom-local entry, and only then `auto` (which
 * needs the CLI's own login).
 *
 * `agentId` is optional so existing callers/tests without an adapter keep the
 * original generic behaviour.
 */
function pickModel(models, agentId) {
  const list = Array.isArray(models) ? models : [];
  if (!list.length) return '';
  const preferred = AGENT_MODEL_PREFERENCE[agentId] || MODEL_PREFERENCE;
  for (const want of preferred) {
    if (list.indexOf(want) !== -1) return want;
  }
  if (agentId === 'workbuddy') {
    const deprecated = AGENT_MODEL_DEPRECATED.workbuddy || [];
    const local = list.find((m) => /^custom-local:/.test(m) && deprecated.indexOf(m) === -1);
    if (local) return local;
    if (list.indexOf('auto') !== -1) return 'auto';
    return list[0];
  }
  // The curated entries are known-free even when their id does not contain
  // "free" (OpenCode's big-pickle). Try those first, then any other entry the
  // name marks as free, and only then a paid/unknown model.
  const free = list.find(isFreeModel);
  if (free) return free;
  return list[0];
}

/**
 * Next usable model after `current`, for a bounded fallback.
 *
 * With `agentId`, per-agent preferences win and the known-dead entries are
 * skipped. WorkBuddy additionally prefers another `custom-local:*` model: those
 * bypass its separate CLI login, so an auth failure on `auto` can still be
 * recovered without sending the user to a browser.
 */
function nextModel(models, current, opts) {
  const agentId = opts && opts.agentId;
  const all = Array.isArray(models) ? models : [];
  const exclude = [current].concat((opts && Array.isArray(opts.exclude)) ? opts.exclude : []);
  const list = all.filter((m) => m && exclude.indexOf(m) === -1);
  if (!list.length) return '';
  const preferred = AGENT_MODEL_PREFERENCE[agentId] || [];
  for (const want of preferred) {
    if (list.indexOf(want) !== -1) return want;
  }
  const deprecated = (agentId && AGENT_MODEL_DEPRECATED[agentId]) || [];
  const clean = list.filter((m) => deprecated.indexOf(m) === -1);
  const pool = clean.length ? clean : list;
  if (agentId === 'workbuddy') {
    const local = pool.find((m) => /^custom-local:/.test(m));
    if (local) return local;
  }
  if (opts && opts.freeFirst) {
    const free = pool.find(isFreeModel);
    if (free) return free;
  }
  const idx = all.indexOf(current);
  for (let i = idx + 1; i < all.length; i++) {
    if (pool.indexOf(all[i]) !== -1) return all[i];
  }
  return pool[0];
}

/**
 * Build argv from a template.
 * Placeholders: {prompt} {model} {modelArgs} {cwd} {resume}
 *
 * A placeholder with no value expands to NOTHING. If it was the value of a
 * preceding flag, the flag goes too — otherwise `['-m','{model}']` with no
 * model becomes `['-m','-p','P']`, and the CLI reads `-p` as the model name.
 * `{modelArgs}` expands to `-m <model>`. `{resume}` expands to
 * `--resume <sessionId>` when a session exists, and to nothing otherwise.
 */
function buildArgs(template, ctx) {
  const value = { prompt: ctx.prompt, model: ctx.model, cwd: ctx.cwd };
  const isFlag = (t) => /^-{1,2}[A-Za-z]/.test(t);
  const out = [];

  const emit = (tok) => {
    if (tok === '' || tok == null) {
      // Drop the flag this empty token was supposed to feed.
      if (out.length && isFlag(out[out.length - 1])) out.pop();
      return;
    }
    out.push(String(tok));
  };

  for (const part of template) {
    if (part === '{prompt}' || part === '{model}' || part === '{cwd}') {
      emit(value[part.slice(1, -1)] || '');
    } else if (part === '{modelArgs}') {
      if (ctx.model) out.push('-m', String(ctx.model));
    } else if (part === '{resume}') {
      if (ctx.sessionId) out.push('--resume', String(ctx.sessionId));
    } else if (part.indexOf('{') !== -1) {
      // A token that embeds a placeholder (`--model={model}`). If the value is
      // empty the whole token is dropped: `--model=` would silently override
      // the CLI's chosen model with an empty string.
      const filled = part.replace(/\{(\w+)\}/g, (m, k) => (value[k] != null ? String(value[k]) : ''));
      if (!filled || /=(?:\s*)$/.test(filled) || /^{-/.test(filled)) continue;
      out.push(filled);
    } else {
      out.push(part);
    }
  }
  return out;
}

/** Parse a user-edited command template string into argv tokens. */
function parseTemplate(str) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(str || '')))) {
    tokens.push(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
  }
  return tokens;
}

module.exports = {
  CATALOG, detect, byId, listModels, listModelsAsync, probeVersions,
  versionEntryFresh, buildArgs,
  which, locate, locateApp, locateSpec, childEnv, modelSupported,
  parseTemplate, supportOf, SUPPORT_LABEL, SOURCE_LABEL,
  parseHelpModels, parseModelsOutput,
  pickModel, nextModel, MODEL_PREFERENCE, isFreeModel,
  AGENT_MODEL_PREFERENCE, AGENT_MODEL_DEPRECATED,
};
