'use strict';
/**
 * Runs one agent turn as a child process and streams events back.
 *
 * For opencode we parse its `--format json` event stream (step_start / text /
 * tool_use / step_finish) so the UI can render real incremental output and
 * usage. The 1.19.x `step-finish` payload nests cache counters
 * (`tokens.cache.read`); they are normalised to the `cacheRead` shape the rest
 * of the app uses, and every step in a tool loop is added instead of replacing
 * the previous one.
 * For other adapters we stream raw stdout as plain text — honest about the fact
 * that we cannot parse a format we have not verified.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const agents = require('./agents');
const winrun = require('./winrun');

function buildOpencodeArgs({ prompt, model, sessionId, autoApprove, readOnly }) {
  // `--print-logs --log-level ERROR` puts provider failures on stderr. Without
  // it OpenCode swallows "Free usage limit reached" into its own log file and
  // keeps retrying silently; the only symptom was a 90s stall with no reason.
  // Logs go to stderr only, so the JSON event stream on stdout is unchanged.
  const args = ['run', '--print-logs', '--log-level', 'ERROR', '--format', 'json'];
  if (model) args.push('-m', model);
  if (sessionId) args.push('-s', sessionId);
  // Reviewers must not be able to modify the project they are inspecting.
  // `--agent plan` alone is NOT enough: the plan agent still exposes bash, so
  // `echo … > file` succeeds without --auto. The runner additionally sets
  // OPENCODE_PERMISSION (see runTurn) to deny bash/edit/task/webfetch; read,
  // grep and glob stay available, which is what a reviewer actually needs.
  if (readOnly) args.push('--agent', 'plan');
  if (autoApprove && !readOnly) args.push('--auto');
  args.push('--', prompt);
  return args;
}

/**
 * OpenCode's step-finish usage is `{total,input,output,reasoning,cache:{write,read}}`.
 * The rest of BiTeam expects `{input,output,reasoning,cacheRead}`; convert it
 * and ignore zero-only steps so a title/summary request cannot erase real usage.
 */
function opencodeUsage(tokens) {
  if (!tokens || typeof tokens !== 'object') return null;
  const input = Number(tokens.input) || 0;
  const output = Number(tokens.output) || 0;
  const reasoning = Number(tokens.reasoning) || 0;
  const cache = tokens.cache && typeof tokens.cache === 'object' ? tokens.cache : {};
  const cacheRead = Number(cache.read) || Number(tokens.cacheRead) || 0;
  if (!input && !output && !reasoning && !cacheRead) return null;
  return { input, output, reasoning, cacheRead };
}

function addOpencodeUsage(prev, tokens) {
  const next = opencodeUsage(tokens);
  if (!next) return prev;
  if (!prev) return next;
  return {
    input: prev.input + next.input,
    output: prev.output + next.output,
    reasoning: prev.reasoning + next.reasoning,
    cacheRead: prev.cacheRead + next.cacheRead,
  };
}

/**
 * Codex's `exec --json` emits JSONL too, but with its own event names
 * (thread.started / item.completed / turn.completed), so it needs its own
 * argv builder and reader. `--skip-git-repo-check` matters because BiTeam
 * projects are not always git repositories; without it Codex refuses to run.
 * Review turns get a real read-only sandbox; auto-approved turns get the same
 * "no prompts" behaviour the user asked for, matching opencode --auto.
 */
function buildCodexArgs({ prompt, model, autoApprove, readOnly }) {
  const args = ['exec', '--json', '--skip-git-repo-check', '--color', 'never'];
  if (readOnly) args.push('--sandbox', 'read-only');
  else if (autoApprove) args.push('--dangerously-bypass-approvals-and-sandbox');
  else args.push('--sandbox', 'workspace-write');
  if (model) args.push('--model', model);
  args.push('--', prompt);
  return args;
}

/**
 * WorkBuddy's CLI is Claude-Code-shaped. `stream-json` gives us incremental
 * assistant text, tool calls, a resumable session_id and token usage; plain
 * `-p` text gave us none of that, so every turn was amnesiac.
 *
 * Reviewers run in `plan` mode: the old template always passed
 * `--dangerously-skip-permissions`, which let a reviewer edit the project it
 * was supposed to inspect. In headless `-p` mode `plan` alone denies even
 * Read, so the reviewer cannot inspect the files it is asked to verify; the
 * read-only tools must be pre-authorized explicitly. Write/Edit stay
 * unavailable, and plan mode never grants an edit (verified against the real
 * CLI: `--allowedTools Read,Grep,Glob` can read a file but cannot create one).
 *
 * `--tools` also removes Bash/Write/Edit from the reviewer's tool list. Without
 * it the model still sees Bash, tries `cat`, gets denied, and can wrongly
 * conclude that reading is impossible even though Read itself is allowed.
 *
 * `--allowedTools` is variadic. The CLI accepts `Read,Grep,Glob` in its help
 * text, but the real binary treats that single argument as one unknown tool
 * name and every tool stays denied. Passing `Read`, `Grep`, `Glob` as three
 * argv entries is the form that actually works (verified against 2.181.0).
 */
function buildWorkBuddyArgs({ prompt, model, sessionId, readOnly }) {
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose'];
  if (model) args.push('--model', model);
  if (readOnly) {
    args.push('--permission-mode', 'plan', '--tools', 'Read,Grep,Glob',
      '--allowedTools', 'Read', 'Grep', 'Glob');
  } else {
    args.push('--dangerously-skip-permissions');
  }
  if (sessionId) args.push('--resume', sessionId);
  return args;
}

/**
 * DeepSeek Harness headless invocation (verified against the bundled CLI).
 *
 * `--patch` is a GLOBAL dsh flag: once `--profile headless` has been seen, the
 * remaining words belong to the profile app, and `--patch` is rejected with
 * "unknown option '--patch'". It must therefore come first. `--json` and
 * `--session-id` are headless app flags and belong after `--profile`.
 *
 * There is no `--model` flag in headless mode. `patchPath` is a temporary
 * YAML overlay that reconfigures `agent-default-model` for this one process;
 * without it dsh uses whatever model the profile was configured with.
 */
function buildDshArgs({ prompt, sessionId, patchPath }) {
  const args = [];
  if (patchPath) args.push('--patch', patchPath);
  args.push('--profile', 'headless', '--json');
  if (sessionId) args.push('--session-id', String(sessionId));
  args.push(prompt);
  return args;
}

/**
 * Write the model overlay dsh needs. A 0700 directory plus a 0600 file keeps
 * the model name (not a secret, but still per-run state) out of shared temp
 * space. The caller removes the directory when the child exits.
 *
 * Throws instead of silently skipping: if the user chose a model and we
 * cannot hand it to the CLI, running on the profile default would be a lie.
 */
function writeDshPatch(model) {
  if (!model) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-dsh-'));
  try { fs.chmodSync(dir, 0o700); } catch (_) { /* mkdtemp is already 0700 */ }
  const file = path.join(dir, 'model-patch.yml');
  // JSON.stringify produces a valid YAML double-quoted scalar for names like
  // "deepseek-v4-pro" and escapes quotes/newlines instead of letting a model
  // name inject arbitrary YAML.
  const body = '- id: agent-default-model\n'
    + '  config:\n'
    + '    provider: deepseek-official\n'
    + '    model: ' + JSON.stringify(String(model)) + '\n';
  fs.writeFileSync(file, body, { mode: 0o600 });
  return {
    path: file,
    cleanup() {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    },
  };
}

/** Node itself, for a CLI that is a .cjs/.js script with an env shebang. */
function nodeBin() {
  const hit = agents.which('node');
  if (hit) return hit;
  return '';
}

/**
 * A node-based CLI must run even on a machine that never installed Node.
 * Electron's own binary is a full Node runtime when ELECTRON_RUN_AS_NODE=1 is
 * set in the *child's* environment, and we control that environment here.
 */
function interpreterFor(binPath) {
  const node = nodeBin();
  if (node) return { argv0: node, prefix: [binPath], electronNode: false };
  return { argv0: process.execPath, prefix: [binPath], electronNode: true };
}

/**
 * A Windows `.cmd`/`.bat` is a batch shim, not something node can load, even
 * when the catalog marks the adapter `interpreter`. Leave it as the command;
 * `winrun.prepare` then either resolves the Node script behind the shim or
 * starts the shim through the argv-file wrapper.
 */
function launchTarget(spec, binPath, args, platform) {
  const plat = platform || process.platform;
  const batch = plat === 'win32' && /\.(cmd|bat)$/i.test(binPath || '');
  if (spec && spec.interpreter && !batch) {
    const node = interpreterFor(binPath);
    return { argv0: node.argv0, spawnArgs: node.prefix.concat(args), electronNode: node.electronNode };
  }
  return { argv0: binPath, spawnArgs: args, electronNode: false };
}

/** `{cwd}` and `{resume}`/`{sessionArgs}` expansion for scripts we ship. */
function expandTemplate(template, ctx) {
  const out = [];
  for (const part of template) {
    if (part === '{cwd}') out.push(ctx.cwd);
    else if (part === '{resume}') { if (ctx.sessionId) out.push('--resume', ctx.sessionId); }
    else out.push(part.replace('{cwd}', ctx.cwd));
  }
  return out;
}

/**
 * ZCode's `--json` prints ONE object at the end:
 *   {sessionId, turnId, response, usage:{inputTokens,outputTokens,...}, ...}
 * It is not a line-delimited event stream, so it cannot go through
 * handleJsonLine. Returns null when the text is not that shape.
 */
function parseSingleJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let j;
  try { j = JSON.parse(raw.slice(start, end + 1)); } catch (_) { return null; }
  if (!j || typeof j !== 'object') return null;
  if (typeof j.response !== 'string' && typeof j.result !== 'string') return null;
  return j;
}

// Server-side allowance messages. Kept broad on purpose: each provider words
// it differently, and mislabelling it as a crash is what leaves users staring
// at "退出码 1".
const QUOTA_RE = /(free usage limit|usage limit reached|quota (?:exceeded|reached)|insufficient (?:balance|credits|quota)|额度|配额|payment required|subscription required|subscribe to opencode|429 too many requests|status(?:code)?["':\s=]*429)/i;

// OpenCode retries a quota rejection for minutes without printing anything on
// stdout. When its error log shows one of these, waiting for the stall timer
// only makes the user sit in front of a spinner: the run is already dead.
const OPENCODE_QUOTA_RE = /(free usage limit reached|subscribe to opencode go|insufficient (?:balance|credits|quota))/i;

// "Not signed in" is not a crash, and it is not success either. WorkBuddy's
// CLI exits 0 with an empty stdout when it has no login (it only writes
// "Authentication required. Please use /login ..." to stderr), which used to
// become a blank assistant bubble marked as ok. Match the phrasings the CLIs
// we ship presets for actually print, plus generic 401s.
const AUTH_RE = /(authentication required|authentication failed|please (?:use \/login|log ?in|sign ?in)|not (?:logged|signed) in|login required|unauthorized|invalid (?:api[- ]?key|access token|auth token|token)|missing (?:api[- ]?key|credentials|auth)|status(?:code)?["':\s=]*401|请先登录|未登录|尚未登录|登录已过期)/i;

// Some CLI builds print the same notice on stdout and exit 0. Only a *short*
// reply that starts with the notice is treated as auth; a real model answer
// that merely mentions "authentication" must not be swallowed.
const AUTH_NOTICE_RE = /^(?:authentication required|authentication failed|please (?:use \/login|log ?in|sign ?in)|not (?:logged|signed) in|login required|unauthorized|invalid (?:api[- ]?key|access token|auth token|token)|missing (?:api[- ]?key|credentials|auth)|status(?:code)?["':\s=]*401|请先登录|未登录|尚未登录|登录已过期)/i;

// A rejected model name is a configuration fallback, not an empty reply. The
// WorkBuddy CLI exits 0 with only stderr like
//   "404 Model agnes is not available for your current group. Please switch…"
// which used to be filed as `empty`, so the orchestrator never tried another
// model and the user just saw a blank bubble with a generic hint.
const MODEL_GONE_RE = /(model\s+[^\s"'，。]+\s+is not available|not available for your current group|please switch to another model|unknown model|invalid model|model(?:\s+[^\s"'，。]+)?\s+(?:does not exist|not found)|404\s+not found|404\s+model)/i;

// Concrete next step per agent. Deliberately honest: BiTeam cannot reuse the
// WorkBuddy app's internal login, so we point at the CLI's own /login instead
// of pretending the app login is enough.
const LOGIN_HINTS = {
  workbuddy: '请点这条消息下方的「一键登录 WorkBuddy」；应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权。登录成功后再回到对话框重新发送。',
  codex: '请点这条消息下方的「一键登录 Codex」；应用会打开 OpenAI 官方设备授权页并显示一次性代码，确认后自动核对登录状态。也可以在终端运行 `codex login`。',
  claude: '请在终端运行 `claude` 按提示登录，或先用 `claude setup-token` 配置令牌。',
  cursor: '请在终端运行 `cursor-agent login` 完成登录。',
  'cursor-agent': '请在终端运行 `cursor-agent login` 完成登录。',
  gemini: '请在终端运行 `gemini` 按提示登录，或设置对应的 API Key 环境变量。',
  qwen: '请在终端运行 `qwen` 按提示登录，或配置 DashScope API Key。',
  iflow: '请在终端运行 `iflow` 按提示登录。',
  opencode: '请运行 `opencode auth login` 配置模型服务，或切换到 opencode 的免费模型。',
  deepseek: '请先打开 DeepSeek Harness 应用完成登录；BiTeam 调用的是它自带的 dsh，与桌面应用共用登录状态。登录后重新发送即可。',
};

// Quote a path for a command the user will paste into a shell. This is only
// ever displayed, never executed by BiTeam, but it must survive spaces (macOS
// app bundles) and Windows user-profile paths.
function displayQuote(s) {
  const v = String(s == null ? '' : s);
  if (/^[\w@%+=:,./\\-]+$/.test(v)) return v;
  return '"' + v.replace(/(["\\$`])/g, '\\$1') + '"';
}

/**
 * The exact command that starts the agent's CLI for a manual `/login`.
 * WorkBuddy's CLI is an .mjs inside the app bundle; it needs a Node runtime.
 * Reuse the runner's interpreter selection so the printed command can actually
 * start. It is shown, not run: signing in needs the user at a real terminal.
 *
 * WorkBuddy also exports two variables that force its headless bundle. With
 * either set, the CLI refuses to start the TUI and prints "Interactive mode is
 * unavailable", so `/login` can never be reached. The printed command clears
 * them for that one process; nothing is changed in the user's shell.
 */
const WB_HEADLESS_VARS = ['CODEBUDDY_FORCE_HEADLESS_BUNDLE', 'CODEBUDDY_FORCE_LITE_WB_BUNDLE'];

function loginInvocation(spec, binPath) {
  if (!binPath) return '';
  const clearVars = !!(spec && spec.id === 'workbuddy');
  const winPrefix = clearVars
    ? WB_HEADLESS_VARS.map((v) => 'set ' + v + '= && ').join('')
    : '';
  const posixPrefix = clearVars
    ? 'env ' + WB_HEADLESS_VARS.map((v) => '-u ' + v).join(' ') + ' '
    : '';
  if (!spec || !spec.interpreter) {
    return process.platform === 'win32'
      ? winPrefix + displayQuote(binPath)
      : posixPrefix + displayQuote(binPath);
  }
  const node = nodeBin();
  if (node) {
    return process.platform === 'win32'
      ? winPrefix + displayQuote(node) + ' ' + displayQuote(binPath)
      : posixPrefix + displayQuote(node) + ' ' + displayQuote(binPath);
  }
  if (process.platform === 'win32') {
    return winPrefix + 'set ELECTRON_RUN_AS_NODE=1 && '
      + displayQuote(process.execPath) + ' ' + displayQuote(binPath);
  }
  return posixPrefix + 'ELECTRON_RUN_AS_NODE=1 '
    + displayQuote(process.execPath) + ' ' + displayQuote(binPath);
}

function loginHint(agentId, binPath) {
  if (agentId === 'workbuddy') {
    const cmd = loginInvocation(agents.byId(agentId), binPath);
    return 'WorkBuddy 应用里已登录，不等于它的命令行已登录，两者是分开的。'
      + '在 BiTeam 里点这条消息下方的「一键登录 WorkBuddy」，应用会调用 WorkBuddy 自带的 CLI 打开浏览器授权，不需要手动开终端。'
      + '如果一键登录不可用，再'
      + (cmd
        ? '在终端运行：' + cmd
          + ' （命令已清除强制 headless 的 CODEBUDDY_FORCE_* 变量，否则不会出现登录提示）'
          + '，出现输入提示后键入 /login 回车。'
        : '在终端运行 WorkBuddy 自带的 codebuddy-lite-wb，并在提示符输入 /login。')
      + '完成后回到 BiTeam 重试。';
  }
  return LOGIN_HINTS[agentId]
    || '请先在对应应用的 CLI 里完成登录（通常是在终端运行该 CLI 后输入 /login），再回到 BiTeam 重试。';
}

function runTurn(opts) {
  const {
    agent, cwd, prompt, model, sessionId, autoApprove, readOnly, runTemplate,
    timeoutSec = 300, onEvent = () => {}, signal,
  } = opts;

  return new Promise((resolve) => {
    const started = Date.now();
    const spec = agents.byId(agent);
    if (!spec) {
      resolve({ ok: false, error: '未知智能体: ' + agent, text: '' });
      return;
    }

    let binPath = opts.binPath;
    if (!binPath) {
      for (const b of spec.bins) {
        const hit = agents.locate(b, spec.appPaths);
        if (hit) { binPath = hit.path; break; }
      }
    }
    if (!binPath) {
      resolve({ ok: false, error: '未找到可执行文件: ' + spec.bins.join(' / '), text: '' });
      return;
    }

    // An explicit per-assistant template always wins — that is how a user fixes
    // an adapter whose flags changed between CLI versions. Older records stored
    // it as a comma/whitespace separated string; normalise both shapes so the
    // flags are not silently dropped.
    let template = spec.runTemplate;
    let customTemplate = false;
    if (Array.isArray(runTemplate)) {
      const tokens = runTemplate.filter((t) => typeof t === 'string' && t.trim());
      if (tokens.length) { template = tokens; customTemplate = true; }
    } else if (typeof runTemplate === 'string' && runTemplate.trim()) {
      template = runTemplate.trim().split(/[\s,]+/).filter(Boolean);
      customTemplate = template.length > 0;
    }
    const jsonKind = spec.jsonKind || (spec.jsonEvents ? 'opencode' : '');
    const jsonMode = !!jsonKind && !customTemplate;
    const singleMode = !!spec.jsonSingle;

    // dsh has no --model flag in headless mode; a temp patch overlay is the
    // only verified way to pin a model for one turn. Create it before argv so
    // a write failure becomes a clear config error instead of silently using
    // the profile default.
    let dshPatch = null;
    if (jsonMode && jsonKind === 'dsh' && model) {
      try {
        dshPatch = writeDshPatch(model);
      } catch (err) {
        resolve({
          ok: false,
          error: '无法创建 DeepSeek 模型切换临时文件：' + String(err && err.message || err),
          errorKind: 'config',
          text: '',
        });
        return;
      }
    }
    const cleanupDshPatch = () => {
      if (!dshPatch) return;
      try { dshPatch.cleanup(); } catch (_) { /* best effort */ }
      dshPatch = null;
    };

    const args = jsonMode
      ? (jsonKind === 'codex'
        ? buildCodexArgs({ prompt, model, autoApprove, readOnly })
        : (jsonKind === 'workbuddy'
          ? buildWorkBuddyArgs({ prompt, model, sessionId, readOnly })
          : (jsonKind === 'dsh'
            ? buildDshArgs({ prompt, sessionId, patchPath: dshPatch && dshPatch.path })
            : buildOpencodeArgs({ prompt, model, sessionId, autoApprove, readOnly }))))
      : agents.buildArgs(
        expandTemplate(template, { cwd, sessionId }),
        { prompt, model });

    // ZCode's built-in template runs in `yolo` mode, which lets the reviewer
    // edit files while reviewing. Reviewing must run in `plan` (its read-only
    // permission mode). A custom template that asks for yolo is corrected too;
    // other CLIs have no verified read-only switch, so the orchestrator also
    // snapshots the project around the review and rejects a modified tree.
    if (readOnly && agent === 'zcode') {
      const mi = args.indexOf('--mode');
      if (mi !== -1 && args[mi + 1]) args[mi + 1] = 'plan';
      else args.push('--mode', 'plan');
    }

    // A .cjs/.js script with `#!/usr/bin/env node` must be run by node: on
    // Windows there is no shebang handling at all, and the packaged app does
    // not put node on the child's PATH for us. A .cmd shim is left alone so
    // winrun can resolve it. These must be the values passed to spawn —
    // computing them and then calling spawn(binPath, args) would leave this
    // branch dead and only work by accident on macOS.
    const target = launchTarget(spec, binPath, args);
    let argv0 = target.argv0;
    let spawnArgs = target.spawnArgs;
    let electronNode = target.electronNode;

    let child;
    // Windows .cmd/.bat shims are launched through a constant PowerShell
    // wrapper; the real argv (including the user's prompt) travels in a
    // private JSON file, never on cmd.exe's command line. `cleanup` removes
    // that file once the child exits. It is a no-op on macOS/Linux.
    let cleanupLaunch = () => {};
    try {
      // childEnv() carries the reconstructed PATH (runtime.js scans the dirs a
      // Finder-launched app does not inherit) and the ZCode provider-config
      // variables derived from the real binary location.
      const env = agents.childEnv(agent, binPath);
      if (electronNode) env.ELECTRON_RUN_AS_NODE = '1';
      // spawn's cwd changes the process directory but not the inherited PWD.
      // OpenCode's bash tool resolves relative paths through PWD, so a Finder-
      // launched app (PWD=/ or the .app bundle) made `cmd > file` write outside
      // the room. Keep PWD in sync with the cwd the turn was given.
      if (cwd) env.PWD = cwd;
      // Verified on the real CLI: read-only mode denies write and fails closed
      // if the model tries to escalate without an approval channel, which is
      // exactly the guarantee a reviewer needs. Non-review turns inherit the
      // profile's own permission mode (workspace-write by default).
      if (jsonKind === 'dsh' && readOnly) env.DSH_PERMISSION_MODE = 'read-only';
      // Verified against 1.19.6: with these denials the model receives
      // "Model tried to call unavailable tool 'bash'"; no file is written while
      // read/grep/glob still work. `--agent plan` alone let bash through.
      if (jsonKind === 'opencode' && readOnly) {
        env.OPENCODE_PERMISSION = JSON.stringify({
          bash: 'deny', edit: 'deny', task: 'deny', webfetch: 'deny',
        });
      }
      const launch = winrun.prepare(argv0, spawnArgs, env);
      cleanupLaunch = launch.cleanup;
      child = spawn(launch.cmd, launch.args, {
        cwd,
        env: launch.env,
        // `prepare` already handled .cmd/.bat safely and returns shell:false.
        // Forcing a shell for every Windows spawn re-joins the command line
        // without quoting, which breaks paths such as "C:\Program Files\...".
        shell: false,
        windowsHide: true,
        // stdin must be closed: several agent CLIs block forever waiting for
        // piped input if they inherit an open stdin pipe.
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      cleanupLaunch();
      cleanupDshPatch();
      resolve({ ok: false, error: String(err && err.message || err), text: '' });
      return;
    }

    let text = '';
    let stderr = '';
    let newSessionId = sessionId || '';
    let usage = null;
    let settled = false;
    let timedOut = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    // opencode reports model/server failures as an `error` event on stdout and
    // then exits 1. Without this the UI could only say "退出码 1", which tells
    // the user nothing and was the actual complaint being reported.
    let failureDetail = '';
    // dsh exits 1 with {"type":"error","message":"session … does not exist"}
    // when a stored session was deleted, and with "session … was recorded in
    // <other cwd>, not <cwd>" when the room's project directory changed. Both
    // are recoverable: start one fresh session once instead of making the user
    // delete the assistant.
    let dshSessionUnusable = false;
    // A dsh session remembers the permission mode it was created under. A
    // review turn is spawned read-only; resuming that session for a producing
    // task silently keeps the sandbox read-only, so the model can claim success
    // while every write is denied. That is recoverable: start one fresh,
    // writable session. Orchestrator also avoids storing review sessions, so
    // this is the safety net for ids persisted by older builds.
    let dshSessionReadOnly = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch (_) {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 3000);
    }, Math.max(30, timeoutSec) * 1000);

    // A CLI that finishes a tool call and then goes silent is not "thinking":
    // opencode emits step_start before the model call, so a long gap means the
    // follow-up request never came back. Waiting for the full timeout wastes
    // minutes and hides the partial result, so cut it here and let the caller
    // retry on another model.
    let lastEventAt = Date.now();
    let stalled = false;
    let quotaKilled = false;
    // ZCode prints one JSON object only when the turn is finished. Silence in
    // between is expected work, not a stalled provider; applying the 90s
    // "no output" rule there killed legitimate 100s runs. Single-output agents
    // keep the overall timeout instead. Streaming agents still get the guard.
    const silenceIsExpected = !!spec.jsonSingle;
    // 90s floor: a slow first token is not a stall. 180s cap: past that the
    // run is dead even on a generous timeout.
    const stallMs = Math.min(180000, Math.max(90000, Math.round((timeoutSec * 1000) / 3)));
    const stallTimer = setInterval(() => {
      if (settled || stalled || silenceIsExpected) return;
      if (Date.now() - lastEventAt < stallMs) return;
      stalled = true;
      try { child.kill('SIGTERM'); } catch (_) {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 2000);
    }, 2000);

    const onAbort = () => {
      try { child.kill('SIGTERM'); } catch (_) {}
      // A CLI that ignores SIGTERM would keep running (and keep modifying
      // files) after the UI already said "已停止". Escalate like timeout does.
      setTimeout(() => {
        if (!settled) { try { child.kill('SIGKILL'); } catch (_) {} }
      }, 2000);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    /**
     * opencode emits `{"type":"tool_use","part":{"type":"tool","tool":"bash",
     * "state":{"input":{...}}}}`. Older builds used `type:"tool"`, so accept
     * both — the shape of `part` is what actually identifies a tool call.
     */
    function toolEvent(ev) {
      const p = ev.part;
      if (!p) return null;
      const st = p.state || {};
      const inp = st.input || {};
      const detail = st.title
        || inp.filePath
        || inp.command
        || inp.pattern
        || inp.url
        || inp.path
        || '';
      return {
        type: 'tool',
        name: String(p.tool || p.name || 'tool'),
        detail: String(detail).replace(/\s+/g, ' ').slice(0, 160),
        status: st.status || '',
      };
    }

    /**
     * Codex `exec --json` events. Unlike opencode this format only publishes
     * the assistant message when the item completes, and its `item.error`
     * entries are non-fatal warnings (e.g. the skills-context notice), so they
     * must not poison the turn. Fatal failures arrive as `turn.failed`.
     */
    function handleCodexEvent(ev) {
      const type = String(ev.type || '');
      if (type === 'thread.started' && ev.thread_id) {
        newSessionId = String(ev.thread_id);
        return;
      }
      if (type === 'item.completed' || type === 'item.started') {
        const item = ev.item || {};
        const itemType = String(item.type || '');
        if (itemType === 'agent_message' && typeof item.text === 'string' && item.text) {
          if (text && !text.endsWith('\n')) {
            text += '\n';
            onEvent({ type: 'delta', text: '\n' });
          }
          text += item.text;
          onEvent({ type: 'delta', text: item.text });
        } else if (itemType === 'command_execution') {
          onEvent({
            type: 'tool', name: 'shell',
            detail: String(item.command || '').replace(/\s+/g, ' ').slice(0, 160),
            status: item.status || '',
          });
        } else if (itemType === 'file_change') {
          const changes = Array.isArray(item.changes) ? item.changes : [];
          onEvent({
            type: 'tool', name: 'file_change',
            detail: changes.map((c) => c && c.path).filter(Boolean).join(', ').slice(0, 160),
            status: item.status || '',
          });
        } else if (itemType === 'reasoning' && item.text) {
          onEvent({ type: 'status', text: String(item.text).replace(/\s+/g, ' ').slice(0, 160) });
        } else if (itemType === 'error' && item.message) {
          // Warning, not a failed turn.
          onEvent({ type: 'log', text: String(item.message).slice(0, 400) });
        }
        return;
      }
      if (type === 'turn.completed' && ev.usage) {
        usage = {
          input: Number(ev.usage.input_tokens) || 0,
          output: Number(ev.usage.output_tokens) || 0,
          reasoning: Number(ev.usage.reasoning_output_tokens) || 0,
          cacheRead: Number(ev.usage.cached_input_tokens) || 0,
        };
        return;
      }
      if (type === 'turn.failed' || type === 'thread.failed' || type === 'error') {
        const e = ev.error || {};
        const msg = (e.data && (e.data.message || e.data.name)) || e.message || e.name || '';
        if (msg) failureDetail = String(msg).replace(/\s+/g, ' ').slice(0, 300);
        onEvent({ type: 'log', text: JSON.stringify(ev).slice(0, 400) });
      }
    }

    /**
     * WorkBuddy `--output-format stream-json` events. Shapes verified on the
     * bundled CLI:
     *   {type:"assistant", session_id, message:{content:[{type:"text"|"tool_use"}], usage}}
     *   {type:"result", session_id, is_error, result, usage}
     * Text is emitted as deltas; the final `result` only fills in a reply when
     * no assistant event carried one (otherwise it would duplicate the answer).
     */
    function wbUsage(u) {
      if (!u) return null;
      const input = Number(u.input_tokens) || 0;
      const output = Number(u.output_tokens) || 0;
      if (!input && !output) return null;
      return {
        input,
        output,
        reasoning: Number(u.reasoning_output_tokens) || 0,
        cacheRead: Number(u.cache_read_input_tokens) || 0,
      };
    }

    function handleWorkBuddyEvent(ev) {
      const type = String(ev.type || '');
      if (ev.session_id) newSessionId = String(ev.session_id);
      if (type === 'assistant') {
        const msg = ev.message || {};
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        for (const b of blocks) {
          if (!b) continue;
          if (b.type === 'text' && typeof b.text === 'string' && b.text) {
            text += b.text;
            onEvent({ type: 'delta', text: b.text });
          } else if (b.type === 'tool_use') {
            const inp = b.input || {};
            const detail = inp.file_path || inp.path || inp.command || inp.pattern
              || inp.url || inp.query || inp.description || '';
            onEvent({
              type: 'tool',
              name: String(b.name || 'tool'),
              detail: String(detail).replace(/\s+/g, ' ').slice(0, 160),
              status: 'running',
            });
          }
        }
        const u = wbUsage(msg.usage);
        if (u) usage = u;
        return;
      }
      if (type === 'result') {
        if (ev.is_error) {
          // WorkBuddy leaves `result` empty for provider failures and puts the
          // real sentence in `errors` (e.g. "404 Model agnes is not available…").
          const listed = Array.isArray(ev.errors) ? ev.errors.filter(Boolean).join(' ') : '';
          const msg = listed || ev.result || ev.subtype || '模型返回错误';
          failureDetail = String(msg).replace(/\s+/g, ' ').slice(0, 300);
        } else if (!text && typeof ev.result === 'string' && ev.result) {
          text += ev.result;
          onEvent({ type: 'delta', text: ev.result });
        }
        const u = wbUsage(ev.usage);
        if (u) usage = u;
      }
      // system/init and usage snapshots are progress metadata, not answers.
    }

    function dshUsage(u) {
      if (!u) return null;
      const input = Number(u.inputTokens) || 0;
      const output = Number(u.outputTokens) || 0;
      if (!input && !output) return null;
      return {
        input,
        output,
        reasoning: 0,
        cacheRead: Number(u.cacheReadTokens) || 0,
      };
    }

    // dsh emits one usage snapshot per step; a turn can have several model
    // calls (tool loop). Summing them is the honest token count for the turn.
    function addDshUsage(u) {
      const one = dshUsage(u);
      if (!one) return;
      if (!usage) usage = { input: 0, output: 0, reasoning: 0, cacheRead: 0 };
      usage.input += one.input;
      usage.output += one.output;
      usage.cacheRead += one.cacheRead;
    }

    function dshToolDetail(input) {
      if (!input || typeof input !== 'object') return '';
      return input.file_path || input.path || input.command || input.pattern
        || input.query || input.url || input.description || '';
    }

    /**
     * DeepSeek Harness `--json` events, verified against the bundled CLI:
     *   {type:"session", sessionId, cwd}
     *   {type:"status", phase:"step_end", usage:{inputTokens,outputTokens,…}}
     *   {type:"status", phase:"turn_end", reason:{kind:"completed"|"error", error:{message}}}
     *   {type:"text", text} / {type:"final", text}
     *   {type:"tool_call", callId, tool, input}
     *   {type:"tool_result", callId, status, result}
     *   {type:"error", message}  (unknown session, bad flags, provider failures)
     *
     * `final` repeats the last assistant text verbatim, so it is only used as a
     * fallback when no `text` event arrived. `thinking` is deliberately not
     * streamed: it is internal reasoning, not the answer.
     */
    const dshToolNames = new Map();
    function handleDshEvent(ev) {
      const type = String(ev.type || '');
      if (type === 'session') {
        if (ev.sessionId) newSessionId = String(ev.sessionId);
        return;
      }
      if (type === 'text') {
        if (typeof ev.text === 'string' && ev.text) {
          text += ev.text;
          onEvent({ type: 'delta', text: ev.text });
        }
        return;
      }
      if (type === 'final') {
        if (!text && typeof ev.text === 'string' && ev.text) {
          text += ev.text;
          onEvent({ type: 'delta', text: ev.text });
        }
        return;
      }
      if (type === 'tool_call') {
        const callId = String(ev.callId || '');
        const name = String(ev.tool || 'tool');
        if (callId) dshToolNames.set(callId, name);
        onEvent({
          type: 'tool',
          name,
          detail: String(dshToolDetail(ev.input)).replace(/\s+/g, ' ').slice(0, 160),
          status: 'running',
        });
        return;
      }
      if (type === 'tool_result') {
        // A denied/failed tool is not automatically a failed turn: dsh can
        // recover and continue. Report it as status instead of a fatal error.
        const status = String(ev.status || '');
        if (status && status !== 'completed') {
          const name = dshToolNames.get(String(ev.callId || '')) || 'tool';
          const resultText = typeof ev.result === 'string' ? ev.result : '';
          // dsh words the same sandbox refusal two ways: the direct denial
          // names "read-only mode", while a model that pre-emptively asks for
          // workspace-write gets "escalation … requires approval". Both mean
          // the resumed session is stuck read-only.
          if (!readOnly && /read-only mode|sandbox escalation .* requires approval|requires approval, but no approval channel/i.test(resultText)) {
            dshSessionReadOnly = true;
          }
          onEvent({
            type: 'status',
            text: '工具 ' + name + ' 返回 ' + status + '（智能体继续处理）',
          });
        }
        return;
      }
      if (type === 'status') {
        if (ev.phase === 'step_end') addDshUsage(ev.usage);
        if (ev.phase === 'turn_end') {
          const reason = ev.reason || {};
          if (reason.kind === 'error') {
            const e = reason.error || {};
            const msg = e.message || e.code || '';
            failureDetail = String(msg || '模型返回错误').replace(/\s+/g, ' ').slice(0, 300);
          }
        }
        return;
      }
      if (type === 'error') {
        const msg = String(ev.message || '').replace(/\s+/g, ' ').slice(0, 300);
        if (msg) failureDetail = msg;
        if (sessionId && /(?:does not exist|unknown session|was recorded in)/i.test(msg)) dshSessionUnusable = true;
        onEvent({ type: 'log', text: JSON.stringify(ev).slice(0, 400) });
      }
    }

    function handleJsonLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;
      let ev;
      try { ev = JSON.parse(trimmed); } catch (_) {
        if (jsonKind === 'workbuddy' || jsonKind === 'dsh') {
          // An older/fallback CLI build may ignore the JSON flag and still
          // print plain text (or a login notice). Keep it as the reply instead
          // of dropping it into a log line, so the turn is not misclassified
          // as "no output".
          text += (text ? '\n' : '') + trimmed;
          onEvent({ type: 'delta', text: trimmed });
        } else {
          // Not every line is JSON (banners, warnings). Surface as log.
          onEvent({ type: 'log', text: trimmed });
        }
        return;
      }
      if (jsonKind === 'codex') { handleCodexEvent(ev); return; }
      if (jsonKind === 'workbuddy') { handleWorkBuddyEvent(ev); return; }
      if (jsonKind === 'dsh') { handleDshEvent(ev); return; }
      if (ev.sessionID) newSessionId = ev.sessionID;

      if (ev.type === 'text' && ev.part && typeof ev.part.text === 'string') {
        text += ev.part.text;
        onEvent({ type: 'delta', text: ev.part.text });
      } else if (ev.type === 'tool' || ev.type === 'tool_use') {
        const t = toolEvent(ev);
        if (t) onEvent(t);
      } else if (ev.type === 'step_finish' && ev.part && ev.part.tokens) {
        usage = addOpencodeUsage(usage, ev.part.tokens);
      } else if (ev.type === 'error') {
        const e = ev.error || {};
        const msg = (e.data && (e.data.message || e.data.name)) || e.message || e.name || '';
        if (msg) failureDetail = String(msg).replace(/\s+/g, ' ').slice(0, 300);
        onEvent({ type: 'log', text: JSON.stringify(ev).slice(0, 400) });
      }
    }

    child.stdout.on('data', (chunk) => {
      lastEventAt = Date.now();
      const s = chunk.toString('utf8');
      // Single-object JSON (ZCode --json) is parsed once, on close; streaming
      // the raw bytes into the bubble would show JSON to the user.
      if (!jsonMode && !singleMode) {
        text += s;
        onEvent({ type: 'delta', text: s });
        return;
      }
      if (jsonMode) {
        stdoutBuf += s;
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          handleJsonLine(line);
        }
      } else {
        stdoutBuf += s;
      }
    });

    child.stderr.on('data', (chunk) => {
      lastEventAt = Date.now();
      const s = chunk.toString('utf8');
      stderr += s;
      stderrBuf += s;
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
      // opencode prints the model banner here; useful as a status hint.
      const first = stderrBuf.split(/\r?\n/).filter(Boolean).pop();
      if (first) onEvent({ type: 'status', text: first.slice(0, 160) });
      stderrBuf = stderrBuf.split(/\r?\n/).pop() || '';
      // Stop a doomed run as soon as the provider's own log says the quota is
      // gone. Only OpenCode is treated this way: other CLIs may print a quota
      // warning and then succeed on a fallback account.
      if (agent === 'opencode' && !quotaKilled && OPENCODE_QUOTA_RE.test(stderr)) {
        quotaKilled = true;
        try { child.kill('SIGTERM'); } catch (_) {}
        setTimeout(() => { if (!settled) { try { child.kill('SIGKILL'); } catch (_) {} } }, 2000);
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(stallTimer);
      cleanupLaunch();
      cleanupDshPatch();
      resolve({ ok: false, error: String(err && err.message || err), text, sessionId: newSessionId });
    });

    child.on('close', (code, sig) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(stallTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (jsonMode && stdoutBuf.trim()) handleJsonLine(stdoutBuf);
      // The child has exited; the overlay and argv file have done their job.
      cleanupLaunch();
      cleanupDshPatch();

      // OpenCode 1.19.6 exits 1 with stderr "Session not found" when the
      // stored `-s ses_…` no longer exists (database cleaned, another machine,
      // or a session removed while BiTeam still had the id). Retry once without
      // -s and keep the new id instead of turning the room into a dead end.
      const aborted = !!(signal && signal.aborted);
      if (jsonKind === 'opencode' && sessionId && code !== 0 && !aborted
          && /session not found|unknown session/i.test(stderr)
          && !opts._opencodeFreshRetry) {
        onEvent({ type: 'status', text: 'OpenCode 的旧会话已不存在，已自动新建会话重试。' });
        runTurn(Object.assign({}, opts, { sessionId: undefined, _opencodeFreshRetry: true })).then(resolve);
        return;
      }

      // A stored dsh session can disappear (user cleaned ~/.dsh, session
      // rotated). dsh then exits 1 with "session … does not exist". Retry once
      // without --session-id and keep the new id, so the room keeps working
      // instead of recording a permanent failure.
      if (jsonKind === 'dsh' && sessionId && (dshSessionUnusable || dshSessionReadOnly) && !opts._dshFreshRetry) {
        onEvent({
          type: 'status',
          text: dshSessionReadOnly && !readOnly
            ? 'DeepSeek Harness 的旧会话记录为只读模式，写操作被沙箱拒绝；已自动新建可写会话重试。'
            : 'DeepSeek Harness 的旧会话已失效（被删除或属于其他项目目录），已自动新建会话重试。',
        });
        runTurn(Object.assign({}, opts, { sessionId: undefined, _dshFreshRetry: true })).then(resolve);
        return;
      }

      // ZCode prints one JSON object; extract the fields the app needs and
      // emit the reply as a single delta so the bubble gets the text.
      if (singleMode) {
        const parsed = parseSingleJson(stdoutBuf);
        if (parsed) {
          if (parsed.sessionId) newSessionId = parsed.sessionId;
          const reply = String(parsed.response != null ? parsed.response : parsed.result);
          text = reply;
          if (reply) onEvent({ type: 'delta', text: reply });
          if (parsed.usage) {
            usage = {
              input: Number(parsed.usage.inputTokens) || 0,
              output: Number(parsed.usage.outputTokens) || 0,
              reasoning: Number(parsed.usage.reasoningTokens) || 0,
              cacheRead: Number(parsed.usage.cacheReadTokens) || 0,
            };
          }
        } else if (stdoutBuf.trim()) {
          // Not the documented shape (older/newer CLI, or a crash banner):
          // keep the bytes rather than pretend the turn produced nothing.
          text = stdoutBuf;
          onEvent({ type: 'delta', text: stdoutBuf });
        }
      }
      const emptyOut = !text.trim();
      // A few CLI builds write the login notice to stdout instead of stderr.
      // Restrict this to a short, notice-shaped reply so a real answer that
      // discusses authentication is not misclassified.
      const stdoutNotice = (() => {
        const one = text.trim().replace(/\s+/g, ' ');
        if (!one || one.length > 500 || failureDetail) return '';
        return AUTH_NOTICE_RE.test(one) ? one : '';
      })();
      // Exit 0 alone does not prove the turn produced an answer. WorkBuddy's
      // CLI exits 0 with empty stdout when it is not logged in, and an
      // opencode `error` event can arrive with exit 0 as well. Both must be
      // failures, otherwise the room records a blank "ok" reply.
      const ok = code === 0 && !timedOut && !aborted && !emptyOut && !failureDetail && !stdoutNotice;
      let error = '';
      let errorKind = '';
      if (!ok) {
        // OpenCode's free pool answers with a JSON error event or plain stderr
        // ("Free usage limit reached … subscribe to OpenCode Go"). Classify it
        // before the generic stall/timeout buckets so the user is told the real
        // cause instead of "no output for 90s".
        const tailText = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-4).join(' ');
        const quotaText = [failureDetail, tailText].filter(Boolean).join(' ');
        const quotaHit = QUOTA_RE.test(quotaText);
        // OpenCode's --print-logs prefix is `timestamp=… level=ERROR … error.error="AI_APICallError: …"`.
        // Show the provider's sentence, not the log envelope.
        const quotaDetailMatch = quotaText.match(/error\.error="([^"]+)"/);
        const quotaDetail = (quotaDetailMatch ? quotaDetailMatch[1] : quotaText).replace(/\s+/g, ' ').trim();
        const authText = [failureDetail, stderr.trim(), emptyOut ? stdoutBuf.trim() : stdoutNotice]
          .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 320);
        const authHit = AUTH_RE.test(authText);
        const modelText = [failureDetail, stderr.trim(), text.trim()]
          .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 320);
        const modelGone = MODEL_GONE_RE.test(modelText);
        if (aborted) { error = '已停止'; errorKind = 'aborted'; }
        else if (authHit) {
          errorKind = 'auth';
          error = '需要先登录才能调用这个智能体。'
            + (authText ? 'CLI 的提示：' + authText + '。' : '')
            + loginHint(agent, binPath);
        }
        else if (quotaHit) {
          errorKind = 'quota';
          error = '模型的免费额度或配额已用完：' + quotaDetail.slice(0, 320)
            + '。这是服务端限制，不是项目或本应用出错；可以切换到其他模型，或等额度重置。';
        }
        else if (timedOut) {
          errorKind = 'timeout';
          error = '超时（' + timeoutSec + 's）：模型服务无响应，或这个智能体正在等你确认权限。'
            + '可以调大超时、检查网络与模型配额，或在设置里打开「自动放行」。';
        } else if (stalled) {
          errorKind = 'stall';
          error = '模型 ' + Math.round(stallMs / 1000) + 's 没有新输出，已中止'
            + (text.trim() ? '（保留了已产生的部分输出）' : '（一个字都没返回）')
            + '。常见原因：模型配额用完、网络被拦、或 CLI 内部正在重试。'
            + '开一个终端手动跑一次同一个 CLI 通常能看到它自己打印的原因。';
        } else if (modelGone) {
          // OpenCode puts the useful cause ("ProviderModelNotFoundError: Model
          // not found: … Did you mean …") on stderr, while its JSON error event
          // only says "Unexpected server error". Classify the model case before
          // the generic failureDetail so the user sees the actionable sentence.
          errorKind = 'model';
          error = agent === 'opencode'
            ? '这个模型对当前 OpenCode 配置不可用：' + modelText.slice(0, 240)
              + '。可以运行 `opencode models` 查看当前可用模型，或换一个模型重试。'
            : '这个模型对当前账号不可用：' + modelText
              + '。请换一个模型重试（WorkBuddy 已配置的 custom-local 模型不需要登录；auto/静态模型需要先完成一键登录）。';
        } else if (failureDetail) {
          errorKind = 'model';
          error = '模型/服务端报错：' + failureDetail;
        } else if (emptyOut) {
          errorKind = 'empty';
          const outTail = stdoutBuf.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' / ');
          const why = [tailText, outTail].filter(Boolean).join(' / ');
          error = '智能体进程正常退出（退出码 0），但没有返回任何文字。'
            + (why ? '它最后的输出：' + why.slice(0, 240) + '。' : '它也没有给出原因。')
            + '常见原因是 CLI 尚未登录、当前模型没有权限，或配置不完整。'
            + '请在「助手」里重新检测，或在终端手动运行一次这个 CLI 查看它自己的提示。';
        } else {
          errorKind = 'exit';
          const errTail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' / ');
          // Some CLIs (Codex among them) print the real model/auth error on
          // stdout instead of stderr; include it so the user is not left with
          // a bare "exit code 1".
          const textTail = text.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' / ');
          const tail = [errTail, textTail].filter(Boolean).join(' / ');
          error = '退出码 ' + (code === null ? (sig || 'null') : code) + (tail ? '：' + tail.slice(0, 300) : '');
        }
      }
      resolve({
        ok,
        code,
        aborted,
        text: text.trim(),
        stderr: stderr.trim().slice(-4000),
        sessionId: newSessionId,
        usage,
        timedOut,
        ms: Date.now() - started,
        error,
        errorKind,
      });
    });
  });
}

module.exports = { runTurn, loginInvocation, loginHint, launchTarget };
