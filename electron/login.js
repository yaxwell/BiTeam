'use strict';
/**
 * One-click sign-in for the agent CLIs BiTeam can drive.
 *
 * Only flows that were verified against the real CLIs on this machine are
 * advertised. Each flow uses the vendor's own login mechanism; BiTeam never
 * reads, copies, or extracts another app's credentials.
 *
 *   codex      `codex login --device-auth` works over pipes: it prints an
 *              official URL and a one-time code, then waits. We open the URL,
 *              show the code, and confirm with `codex login status`.
 *   workbuddy  The bundled CLI exposes ACP on `--serve --acp --port 0`.
 *              `initialize` returns its real auth methods; `authenticate`
 *              opens the browser itself and returns the signed-in account.
 *              The local HTTP banner contains a password — raw stdout and
 *              stderr never leave this module, only JSON-RPC results and
 *              redacted status lines do.
 *   zcode      Its CLI login needs an OS credential store that this build's
 *              bundled CLI cannot reach (missing @napi-rs/keyring wrapper).
 *              We report that honestly instead of bypassing the store.
 *   opencode   The bundled free models need no login. Paid/provider accounts
 *              use OpenCode's own interactive `auth login`; BiTeam explains
 *              that terminal step instead of pretending to automate it.
 *
 * The module is deliberately free of Electron imports so it can be tested
 * with plain Node against fake CLIs (build/login-test.js).
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const agents = require('./agents');
const winrun = require('./winrun');

const MAX_LOG_LINES = 80;
const ANSI_RE = /\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]|\x1b[()][A-Z0-9]/g;
const URL_RE = /https?:\/\/[^\s<>"'`]+/g;
const CODEX_CODE_RE = /\b[A-Z0-9]{4,8}-[A-Z0-9]{4,8}\b/g;

let active = null;

function stripAnsi(s) {
  return String(s == null ? '' : s).replace(ANSI_RE, '');
}

/**
 * Anything shown in the UI goes through here. WorkBuddy prints its local HTTP
 * password in its banner; Codex never prints a secret, but a future version
 * might, and the cost of redacting is zero.
 */
function redact(s) {
  return stripAnsi(s)
    .replace(/(password\s*(?:[:=]|is)?\s*)\S+/gi, '$1[已隐藏]')
    .replace(/((?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|secret)\s*[:=]\s*)\S+/gi, '$1[已隐藏]')
    .replace(/(Bearer\s+)\S+/gi, '$1[已隐藏]')
    .replace(/\s+$/, '');
}

function tailLines(arr, n) {
  return arr.slice(-n).join(' ').slice(0, 600);
}

function appBundle(binPath) {
  const m = String(binPath || '').match(/^(.*?\.app)(?:[\\/]|$)/i);
  if (!m) return '';
  try { if (fs.statSync(m[1]).isDirectory()) return m[1]; } catch (_) { /* not a mac bundle */ }
  return '';
}

/** The node/Electron runtime a .cjs/.mjs CLI needs, matching runner.js. */
function launchFor(spec, binPath) {
  if (!spec || !spec.interpreter || (process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath || ''))) {
    return { cmd: binPath, args: [], electronNode: false };
  }
  const node = agents.which('node');
  if (node) return { cmd: node, args: [binPath], electronNode: false };
  return { cmd: process.execPath, args: [binPath], electronNode: true };
}

function spawnCli(spec, binPath, extraArgs, agentId, stdinMode) {
  const raw = launchFor(spec, binPath);
  const env = agents.childEnv(agentId, binPath);
  if (raw.electronNode) env.ELECTRON_RUN_AS_NODE = '1';
  // .cmd/.bat goes through the argv-file wrapper; never let cmd.exe parse
  // arguments. No credentials are placed in the file or the environment.
  const launch = winrun.prepare(raw.cmd, raw.args.concat(extraArgs), env);
  let child;
  try {
    child = spawn(launch.cmd, launch.args, {
      cwd: os.homedir(),
      env: launch.env,
      shell: false,
      windowsHide: true,
      stdio: [stdinMode || 'ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    launch.cleanup();
    throw err;
  }
  child.once('close', launch.cleanup);
  child.once('error', launch.cleanup);
  // A CLI that exits while we are still writing must not emit an unhandled
  // EPIPE into the main process.
  if (child.stdin) child.stdin.on('error', () => {});
  return child;
}

function stopChild(child) {
  if (!child) return;
  try { if (!child.killed) child.kill('SIGTERM'); } catch (_) { /* already gone */ }
  const t = setTimeout(() => {
    try { child.kill('SIGKILL'); } catch (_) { /* already gone */ }
  }, 2500);
  if (t.unref) t.unref();
}

/**
 * What the UI may offer for this agent. `binPath` is an internal test hook;
 * IPC handlers never pass a renderer-supplied path.
 */
function info(agentId, binPath) {
  const a = agents.detect().find((x) => x.id === agentId);
  const path = binPath || (a && a.path) || '';
  const base = {
    agentId,
    installed: !!(binPath || (a && a.installed)),
    path,
    bin: (a && a.bin) || '',
  };
  if (!base.installed) {
    return Object.assign(base, {
      supported: false,
      mode: 'missing',
      title: '一键登录',
      reason: '本机没有找到 ' + ((a && a.label) || agentId) + ' 的命令行工具。先在助手弹窗里点「去安装」，或安装对应应用后再回来。',
    });
  }
  if (agentId === 'codex') {
    return Object.assign(base, {
      supported: true,
      mode: 'device',
      title: '一键登录 Codex',
      detail: '会打开 OpenAI 官方设备授权页，并把一次性代码显示在这里；在浏览器确认后自动完成，不需要复制命令到终端。注意：完成授权会替换 Codex CLI 当前的登录状态，只在未登录或需要换账号时使用。',
      canSwitchAccount: true,
    });
  }
  if (agentId === 'workbuddy') {
    return Object.assign(base, {
      supported: true,
      mode: 'acp',
      title: '一键登录 WorkBuddy',
      detail: 'WorkBuddy 自带 CLI 会打开浏览器完成授权。注意：CLI 会先退出当前命令行登录，再登录你选择的账号；WorkBuddy 桌面应用本身的登录不受影响。',
      canSwitchAccount: true,
    });
  }
  if (agentId === 'zcode') {
    return Object.assign(base, {
      supported: false,
      mode: 'blocked',
      title: 'ZCode 登录说明',
      reason: 'ZCode 的命令行登录需要操作系统凭证存储，但本机 ZCode.app 内置的 CLI 缺少可用的 @napi-rs/keyring 组件，登录会报「System credential storage is unavailable」。'
        + 'BiTeam 不会绕过或提取 ZCode 的凭证。请在 ZCode 应用里登录并使用它的模型，或在设置里给助手接入你自己的模型 API。',
      appPath: appBundle(path),
    });
  }
  if (agentId === 'opencode') {
    return Object.assign(base, {
      supported: false,
      mode: 'none',
      title: 'OpenCode',
      reason: 'OpenCode 内置的免费模型不需要登录，直接发消息即可。免费额度用完时是 OpenCode 服务端的限制，不是登录问题。'
        + '要使用自己的付费模型服务，请在终端运行 `opencode auth login`（`auth` 是 `providers` 的别名），按提示选择服务商，再回到 BiTeam 重新检测；'
        + 'BiTeam 不会读取、复制或经手 OpenCode 的凭证。',
    });
  }
  return Object.assign(base, {
    supported: false,
    mode: 'guide',
    title: '登录说明',
    reason: '这个智能体还没有经过本机实测的一键登录流程。为避免假装成功，BiTeam 不会自动执行未验证的登录命令；请先在它自己的应用或 CLI 里登录，再回来重试。',
  });
}

/** Only the official Codex device-login host may be opened by the app. */
function isOfficialLoginUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'https:' && (u.hostname === 'auth.openai.com' || u.hostname === 'chatgpt.com');
  } catch (_) {
    return false;
  }
}

function normalizeMethods(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    if (!m || typeof m.id !== 'string' || !/^[A-Za-z][\w.:-]{0,60}$/.test(m.id)) continue;
    if (out.some((x) => x.id === m.id)) continue;
    out.push({
      id: m.id,
      name: redact(typeof m.name === 'string' ? m.name : m.id).slice(0, 80),
      description: redact(typeof m.description === 'string' ? m.description : '').slice(0, 160),
    });
  }
  return out.slice(0, 12);
}

function safeAccount(result) {
  const bits = [];
  const push = (v) => {
    if (typeof v === 'string' && v.trim()) {
      const s = redact(v.trim()).slice(0, 120);
      if (s && bits.indexOf(s) === -1) bits.push(s);
    }
  };
  if (result && typeof result === 'object') {
    push(result.name);
    push(result.email);
    push(result.account);
    push(result.plan);
    if (result.user && typeof result.user === 'object') {
      push(result.user.name);
      push(result.user.email);
    }
  }
  return bits.join(' · ');
}

/** Shared state: one login at a time, cancellable from any window. */
function makeSession(agentId, emit) {
  const logs = [];
  const session = {
    agentId,
    child: null,
    canceled: false,
    settled: false,
    methodWait: null,
    timer: null,
    finish: null,
    log(line) {
      const clean = redact(line).slice(0, 300);
      if (!clean) return;
      logs.push(clean);
      if (logs.length > MAX_LOG_LINES) logs.shift();
      emit({ type: 'login_log', agentId, line: clean });
    },
    send(ev) {
      try { emit(Object.assign({ agentId }, ev)); } catch (_) { /* UI is optional */ }
    },
  };
  return session;
}

function resolveBin(agentId, override) {
  if (override) return override;
  const a = agents.detect().find((x) => x.id === agentId);
  return a && a.installed ? a.path : '';
}

/* ------------------------------------------------------------------- Codex */

function verifyCodex(session, spec, binPath, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCli(spec, binPath, ['login', 'status'], 'codex', 'ignore');
    } catch (err) {
      resolve({ ok: false, error: redact(err && err.message || err) });
      return;
    }
    session.verifyChild = child;
    let out = '';
    let errOut = '';
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stopChild(child);
      resolve(v);
    };
    const timer = setTimeout(() => finish({ ok: false, error: '查询 Codex 登录状态超时。' }), timeoutMs || 15000);
    if (timer.unref) timer.unref();
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { errOut += d.toString('utf8'); });
    child.on('error', (err) => finish({ ok: false, error: redact(err && err.message || err) }));
    child.on('close', (code) => {
      const text = redact(out + ' ' + errOut).replace(/\s+/g, ' ').trim();
      if (session.canceled) { finish({ ok: false, canceled: true, error: '已取消' }); return; }
      const notLogged = /not\s+(?:logged|signed)\s+in|未登录|尚未登录/i.test(text);
      if (code === 0 && !notLogged) {
        finish({ ok: true, detail: text.split(/\r?\n/)[0].slice(0, 160) });
      } else {
        finish({ ok: false, error: 'Codex 官方 CLI 报告登录未完成：' + (text || '退出码 ' + code) });
      }
    });
  });
}

function runCodex(session, opts, binPath) {
  const spec = agents.byId('codex');
  return new Promise((resolve) => {
    let child;
    try {
      // stdin stays open: the CLI waits here until the browser authorization
      // completes, which is exactly what we want.
      child = spawnCli(spec, binPath, ['login', '--device-auth'], 'codex', 'pipe');
    } catch (err) {
      resolve({ ok: false, error: redact(err && err.message || err) });
      return;
    }
    session.child = child;

    let out = '';
    let err = '';
    let outBuf = '';
    let errBuf = '';
    let url = '';
    let code = '';
    let urlSig = '';
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      session.settled = true;
      if (active === session) active = null;
      clearTimeout(timer);
      stopChild(child);
      session.send({
        type: 'login_state',
        state: result.ok ? 'success' : (result.canceled ? 'canceled' : 'failed'),
        message: result.message || result.error || '登录结束',
      });
      resolve(result);
    };
    session.finish = finish;

    const timer = setTimeout(() => {
      finish({ ok: false, error: '等待授权超时（15 分钟）。设备代码可能已过期，请重新发起登录。' });
    }, Math.min(opts.timeoutMs || 15 * 60 * 1000, 20 * 60 * 1000));
    if (timer.unref) timer.unref();

    const scan = () => {
      const all = stripAnsi(out + '\n' + err);
      if (!url) {
        const hits = all.match(URL_RE) || [];
        for (const raw of hits) {
          const u = raw.replace(/[.,;:!?)\]]+$/, '');
          if (isOfficialLoginUrl(u)) { url = u; break; }
        }
      }
      if (!code) {
        const hits = all.match(CODEX_CODE_RE) || [];
        if (hits.length) code = hits[hits.length - 1];
      }
      if ((url || code) && urlSig !== url + '|' + code) {
        urlSig = url + '|' + code;
        session.send({ type: 'login_url', url, code });
        if (url) {
          session.send({ type: 'login_state', state: 'waiting-browser', message: '已打开浏览器，请在 OpenAI 页面确认；一次性代码已显示在这里。' });
          try { if (typeof opts.openExternal === 'function') opts.openExternal(url); } catch (_) { /* user can copy it */ }
        }
      }
    };

    const consume = (which, chunk) => {
      const text = chunk.toString('utf8');
      if (which === 'out') out += text; else err += text;
      const buf = which === 'out' ? outBuf + text : errBuf + text;
      const lines = buf.split(/\r?\n/);
      const rest = lines.pop();
      if (which === 'out') outBuf = rest; else errBuf = rest;
      for (const line of lines) {
        if (stripAnsi(line).trim()) session.log(line);
      }
      scan();
    };

    child.stdout.on('data', (d) => consume('out', d));
    child.stderr.on('data', (d) => consume('err', d));
    child.on('error', (e) => finish({ ok: false, error: redact(e && e.message || e) }));
    child.on('close', async (exitCode) => {
      if (settled) return;
      if (session.canceled) {
        finish({ ok: false, canceled: true, error: '已取消登录。' });
        return;
      }
      const last = redact(err).replace(/\s+/g, ' ').trim();
      if (exitCode !== 0) {
        finish({
          ok: false,
          error: 'Codex 登录进程退出（退出码 ' + exitCode + '）'
            + (last ? '：' + last.slice(-300) : '。') + ' 可以重新点「一键登录」再试一次。',
        });
        return;
      }
      session.send({ type: 'login_state', state: 'verifying', message: '授权已返回，正在用 Codex 官方命令核对登录状态…' });
      const v = await verifyCodex(session, spec, binPath, opts.verifyTimeoutMs);
      if (settled) return;
      if (!v.ok) {
        finish({ ok: false, error: v.error || '登录状态核对失败。' });
        return;
      }
      const msg = 'Codex 登录完成' + (v.detail ? '：' + v.detail : '。');
      finish({ ok: true, status: 'success', message: msg, account: v.detail || '' });
    });
  });
}

/* --------------------------------------------------------------- WorkBuddy */

function runWorkBuddy(session, opts, binPath) {
  const spec = agents.byId('workbuddy');
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCli(spec, binPath, ['--serve', '--acp', '--port', '0'], 'workbuddy', 'pipe');
    } catch (err) {
      resolve({ ok: false, error: redact(err && err.message || err) });
      return;
    }
    session.child = child;

    let buf = '';
    let stderrTail = [];
    let methods = [];
    let settled = false;
    let nextId = 1;
    let codeSeen = '';
    const pending = new Map();

    const finish = (result) => {
      if (settled) return;
      settled = true;
      session.settled = true;
      if (active === session) active = null;
      clearTimeout(timer);
      if (session.methodWait) {
        clearTimeout(session.methodWait.timer);
        session.methodWait = null;
      }
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('登录流程已结束'));
      }
      pending.clear();
      stopChild(child);
      session.send({
        type: 'login_state',
        state: result.ok ? 'success' : (result.canceled ? 'canceled' : 'failed'),
        message: result.message || result.error || '登录结束',
      });
      resolve(result);
    };
    session.finish = finish;

    const timer = setTimeout(() => {
      finish({ ok: false, error: '等待 WorkBuddy 授权超时（15 分钟）。请重新发起登录；如果浏览器没有打开，可以重试一次。' });
    }, Math.min(opts.timeoutMs || 15 * 60 * 1000, 20 * 60 * 1000));
    if (timer.unref) timer.unref();

    const request = (method, params, timeoutMs) => new Promise((res, rej) => {
      const id = nextId++;
      const t = setTimeout(() => {
        pending.delete(id);
        rej(new Error('等待 WorkBuddy 的 ' + method + ' 响应超时。'));
      }, timeoutMs);
      if (t.unref) t.unref();
      pending.set(id, { resolve: res, reject: rej, timer: t });
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (err) {
        pending.delete(id);
        clearTimeout(t);
        rej(err);
      }
    });

    const onMessage = (line) => {
      const text = line.trim();
      if (!text || text[0] !== '{') return; // HTTP banner / human log
      let msg;
      try { msg = JSON.parse(text); } catch (_) { return; }
      if (!msg || msg.jsonrpc !== '2.0') return;
      if (msg.id != null && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(String((msg.error && msg.error.message) || 'WorkBuddy 返回错误')));
        else p.resolve(msg.result || {});
        return;
      }
      // Server-initiated requests are not used by the auth flow; answer them so
      // the CLI does not wait forever for a capability we do not have.
      if (msg.id != null && typeof msg.method === 'string') {
        try {
          child.stdin.write(JSON.stringify({
            jsonrpc: '2.0', id: msg.id,
            error: { code: -32601, message: 'Method not supported by BiTeam' },
          }) + '\n');
        } catch (_) { /* closing */ }
      }
    };

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        onMessage(line);
      }
      // The password banner and anything else that is not JSON-RPC is dropped
      // here; it is never forwarded to the renderer.
    });
    child.stderr.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        // Never keep a raw line: the CLI may echo its local HTTP password.
        stderrTail.push(redact(line).slice(0, 240));
        if (stderrTail.length > 20) stderrTail.shift();
        if (/(登录|授权|login|sign.?in|auth|browser|success)/i.test(line) && !/password/i.test(line)) {
          session.send({ type: 'login_log', line: redact(line).slice(0, 240) });
        }
      }
    });
    child.on('error', (e) => finish({ ok: false, error: redact(e && e.message || e) }));
    child.on('close', (exitCode) => {
      if (settled) return;
      if (session.canceled) {
        finish({ ok: false, canceled: true, error: '已取消登录。' });
        return;
      }
      const why = tailLines(stderrTail, 4);
      finish({
        ok: false,
        error: 'WorkBuddy 的登录进程提前结束（退出码 ' + exitCode + '）'
          + (why ? '：' + why : '。') + ' 请重试；如果反复失败，请在 WorkBuddy 应用里确认版本完整。',
      });
    });

    (async () => {
      session.send({ type: 'login_state', state: 'starting', message: '正在启动 WorkBuddy 自带的登录服务…' });
      const init = await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'BiTeam', version: String(opts.version || '') },
      }, 30000);
      if (settled) return;
      methods = normalizeMethods(init && init.authMethods);
      if (!methods.length) {
        finish({
          ok: true,
          status: 'success',
          message: 'WorkBuddy CLI 报告已经处于登录状态，不需要再次登录。',
        });
        return;
      }
      session.send({
        type: 'login_methods',
        methods,
        message: '请选择 WorkBuddy 的登录方式（CLI 会先退出当前命令行登录，再登录你选择的账号）：',
      });
      session.send({ type: 'login_state', state: 'waiting-method', message: '等待选择登录方式…' });

      const wanted = String(opts.methodId || '');
      let methodId = methods.some((m) => m.id === wanted) ? wanted : '';
      if (!methodId) {
        methodId = await new Promise((res, rej) => {
          const w = { methods, resolve: res, reject: rej, timer: null };
          w.timer = setTimeout(() => {
            session.methodWait = null;
            rej(new Error('120 秒内没有选择登录方式，已取消。'));
          }, 120000);
          if (w.timer.unref) w.timer.unref();
          session.methodWait = w;
        });
      }
      if (settled) return;
      if (session.methodWait) session.methodWait = null;

      session.send({
        type: 'login_state',
        state: 'waiting-browser',
        message: '已开始授权，WorkBuddy 会打开浏览器；请在浏览器里完成登录。',
      });
      const result = await request('authenticate', { methodId }, 15 * 60 * 1000);
      if (settled) return;
      const acct = safeAccount(result);
      finish({
        ok: true,
        status: 'success',
        message: 'WorkBuddy 登录完成。' + (acct ? '账号：' + acct : '') + ' 回到对话框重新发送即可。',
        account: acct,
      });
    })().catch((err) => {
      if (settled) return;
      if (session.canceled) finish({ ok: false, canceled: true, error: '已取消登录。' });
      else finish({ ok: false, error: redact(err && err.message || err) });
    });
  });
}

/* ----------------------------------------------------------- public control */

function start(opts) {
  const o = opts || {};
  const agentId = String(o.agentId || '');
  if (active) {
    return Promise.resolve({ ok: false, busy: true, error: '已有一个登录流程在进行中，请先完成或取消。' });
  }
  const cap = info(agentId, o.binPath);
  if (!cap.supported) {
    return Promise.resolve({ ok: false, error: cap.reason || '这个智能体不支持一键登录。', info: cap });
  }
  const emit = typeof o.emit === 'function' ? o.emit : () => {};
  const session = makeSession(agentId, emit);
  active = session;

  const binPath = resolveBin(agentId, o.binPath);
  if (!binPath) {
    active = null;
    return Promise.resolve({ ok: false, error: '没有找到可执行的命令行工具。' });
  }

  session.send({ type: 'login_state', state: 'starting', message: '正在启动官方登录流程…' });
  let promise;
  if (agentId === 'codex') promise = runCodex(session, o, binPath);
  else if (agentId === 'workbuddy') promise = runWorkBuddy(session, o, binPath);
  else promise = Promise.resolve({ ok: false, error: '这个智能体没有可用的登录流程。' });

  return Promise.resolve(promise).then((result) => {
    if (!session.settled) {
      // The generic branch (an agent with no dedicated flow) never called
      // finish(); emit the terminal event here so the UI cannot stay busy.
      session.settled = true;
      if (active === session) active = null;
      session.send({
        type: 'login_state',
        state: result && result.ok ? 'success' : (result && result.canceled ? 'canceled' : 'failed'),
        message: (result && (result.message || result.error)) || '登录结束',
      });
    }
    return result;
  }, (err) => {
    if (!session.settled) {
      session.settled = true;
      if (active === session) active = null;
      session.send({ type: 'login_state', state: 'failed', message: redact(err && err.message || err) });
    }
    return { ok: false, error: redact(err && err.message || err) };
  });
}

function chooseMethod(agentId, methodId) {
  const s = active;
  if (!s || s.agentId !== String(agentId || '') || !s.methodWait) {
    return { ok: false, error: '当前没有等待选择登录方式的流程。' };
  }
  const id = String(methodId || '');
  const hit = s.methodWait.methods.find((m) => m.id === id);
  if (!hit) return { ok: false, error: '这个登录方式不在 WorkBuddy CLI 返回的列表里。' };
  const w = s.methodWait;
  s.methodWait = null;
  clearTimeout(w.timer);
  w.resolve(hit.id);
  return { ok: true, method: hit };
}

function cancel(agentId) {
  const s = active;
  if (!s) return { ok: false, error: '当前没有进行中的登录。' };
  if (agentId && s.agentId !== String(agentId)) return { ok: false, error: '当前登录的不是这个智能体。' };
  s.canceled = true;
  if (s.methodWait) {
    const w = s.methodWait;
    s.methodWait = null;
    clearTimeout(w.timer);
    w.reject(new Error('已取消登录。'));
  }
  if (s.verifyChild) stopChild(s.verifyChild);
  if (s.finish) {
    s.finish({ ok: false, canceled: true, error: '已取消登录。' });
  } else {
    stopChild(s.child);
  }
  return { ok: true };
}

function busy() {
  return !!active;
}

module.exports = {
  info,
  start,
  chooseMethod,
  cancel,
  busy,
  isOfficialLoginUrl,
  // Exported for deterministic tests; not part of the IPC surface.
  _redact: redact,
  _stripAnsi: stripAnsi,
};
