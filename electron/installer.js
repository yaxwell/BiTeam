'use strict';
/**
 * "免费开始" — make an agent available without asking the user to become a
 * sysadmin.
 *
 * THREE TIERS, TRIED IN ORDER
 * ---------------------------
 *   bundled   the binary ships inside the app. Nothing to install. This is the
 *             normal case for OpenCode; the "免费开始" panel simply says so.
 *   app       installed into <userData>/runtime by this module. User-writable,
 *             no sudo, does not touch the system or any shell profile.
 *   path      already present on the machine (Homebrew, nvm, …). Left alone.
 *
 * THE OLD FAILURE MODE
 * --------------------
 * `npm install -g opencode-ai` → EACCES, because the global prefix was
 * /usr/local/lib/node_modules and belongs to root. Never again: this module
 * never passes `-g`, never calls sudo, and if npm is missing entirely it
 * downloads the platform tarball itself (see npmpkg.js).
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const agents = require('./agents');
const runtime = require('./runtime');
const npmpkg = require('./npmpkg');
const winrun = require('./winrun');

const ALLOWED = {
  opencode: { npm: 'opencode-ai', bin: 'opencode', label: 'OpenCode', downloadBase: 'opencode' },
  claude: { npm: '@anthropic-ai/claude-code', bin: 'claude', label: 'Claude Code' },
  codex: { npm: '@openai/codex', bin: 'codex', label: 'Codex' },
  gemini: { npm: '@google/gemini-cli', bin: 'gemini', label: 'Gemini CLI' },
  qwen: { npm: '@qwen-code/qwen-code', bin: 'qwen', label: 'Qwen Code' },
  codebuddy: { npm: '@tencent-ai/codebuddy-code', bin: 'codebuddy', label: 'CodeBuddy CLI' },
  copilot: { npm: '@github/copilot', bin: 'copilot', label: 'GitHub Copilot CLI' },
  // Agent id is `kilo` (the catalog id). The npm package is named `kilocode`
  // and different versions expose `kilo` or `kilocode` as the binary.
  kilo: { npm: 'kilocode', bin: ['kilo', 'kilocode'], label: 'Kilo Code' },
  hermes: { npm: 'hermes-agent', bin: 'hermes', label: 'Hermes Agent' },
  omp: { npm: 'oh-my-pi', bin: 'omp', label: 'Oh My Pi' },
  pi: { npm: 'pi', bin: 'pi', label: 'Pi' },
  cline: { npm: 'cline', bin: 'cline', label: 'Cline' },
  aider: { pip: 'aider-chat', bin: 'aider', label: 'Aider' },
  // These two ship only inside their own applications; installing them via
  // npm is impossible. Listing them here lets the UI say "去装应用/去登录"
  // instead of the generic "没有自动安装方案" dead end.
  zcode: {
    bin: 'zcode', label: 'ZCode',
    // Reuse the catalog's candidate list instead of keeping a second copy in
    // sync by hand. A missed path meant "installed" showed up as "go install".
    appPaths: agents.byId('zcode').appPaths,
    manual: '请先安装 ZCode 应用（https://z.ai），装好后回到这里点「重新检测」。',
  },
  workbuddy: {
    bin: 'codebuddy-lite-wb', label: 'WorkBuddy', appOnly: true,
    appPaths: agents.byId('workbuddy').appPaths,
    manual: '请先安装并登录 WorkBuddy 应用；它自带 CLI，登录后这里即可直接使用。',
  },
  deepseek: {
    // The free DeepSeek path is the dsh CLI bundled inside the DeepSeek
    // Harness desktop app. There is no npm package to install, so listing it
    // here makes the "install" dialog explain that plainly instead of offering
    // a dead end — and never asks for an API key.
    bin: 'dsh', label: 'DeepSeek Harness', appOnly: true,
    appPaths: agents.byId('deepseek').appPaths,
    manual: 'DeepSeek Harness 只随桌面应用提供：请先安装并打开 DeepSeek Harness，登录后回到这里点「重新检测」。' +
      '它自带 dsh，BiTeam 通过它调用 deepseek-flash / deepseek-v4-pro，不需要 DeepSeek API Key。',
  },
};

const SOURCE_LABEL = agents.SOURCE_LABEL;

/** A spec may list several binary names; the first is the canonical one. */
function specBins(spec) {
  return Array.isArray(spec.bin) ? spec.bin : [spec.bin];
}

/**
 * Locate any of the spec's binary names. Kilo ships as `kilo` in some versions
 * and `kilocode` in others, so checking a single name reported "installed but
 * not found" after a perfectly good install.
 */
function locateBin(spec) {
  if (!spec) return null;
  if (spec.appOnly) {
    const app = agents.locateApp(spec.appPaths);
    return app ? Object.assign({ bin: specBins(spec)[0] }, app) : null;
  }
  for (const bin of specBins(spec)) {
    const hit = agents.locate(bin, spec.appPaths);
    if (hit) return Object.assign({ bin }, hit);
  }
  return null;
}

/** Write a package.json so `npm install --prefix` has a root to work in. */
function ensurePrefix(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const pj = path.join(dir, 'package.json');
  if (!fs.existsSync(pj)) {
    fs.writeFileSync(pj, JSON.stringify({ name: 'biteam-runtime', private: true }, null, 2) + '\n');
  }
  return dir;
}

/**
 * Decide how (and whether) this agent can be made available here.
 * Returns a plan the UI shows before anything runs.
 */
function plan(agentId) {
  const spec = ALLOWED[agentId];
  if (!spec) {
    return {
      ok: false,
      reason: 'unsupported',
      message: '这个智能体没有自动安装方案，请按官方文档手动安装。',
    };
  }

  const found = locateBin(spec);
  if (found && found.source === 'bundled') {
    return {
      ok: false,
      reason: 'bundled',
      bin: found.bin,
      path: found.path,
      message: spec.label + ' 已随应用内置，直接可用。',
    };
  }
  if (found) {
    return {
      ok: false,
      reason: 'already-installed',
      bin: found.bin,
      path: found.path,
      source: found.source,
      sourceLabel: SOURCE_LABEL[found.source] || '',
      message: spec.label + ' 已可用（' + (SOURCE_LABEL[found.source] || '') + '）。',
    };
  }

  const target = runtime.runtimeDir();

  if (spec.npm) {
    const npm = agents.locate('npm');
    if (npm) {
      return {
        ok: true,
        method: 'npm',
        bin: specBins(spec)[0],
        label: spec.label,
        packageName: spec.npm,
        installDir: target,
        command: 'npm install --prefix ' + target + ' ' + spec.npm,
        argv: ['install', '--prefix', target, '--no-fund', '--no-audit', '--no-save', spec.npm],
        npmPath: npm.path,
        sudo: false,
        message: '会装进应用自己的目录，不需要 sudo，也不会改动系统里的全局环境。',
      };
    }
    if (spec.downloadBase) {
      return {
        ok: true,
        method: 'download',
        bin: specBins(spec)[0],
        label: spec.label,
        downloadBase: spec.downloadBase,
        packageName: npmpkg.platformPackage(spec.downloadBase),
        installDir: path.join(target, 'bin'),
        command: '从 registry.npmjs.org 直接下载 ' + npmpkg.platformPackage(spec.downloadBase),
        sudo: false,
        message: '这台机器没有可用的 npm。应用会自己从 npm registry 下载官方二进制包并解包，不需要 npm、不需要 sudo。',
      };
    }
    return {
      ok: false,
      reason: 'no-npm',
      message: '这台机器没有找到 npm，也没有可直连的二进制包。' +
        '可以装一个 Node.js（含 npm）后回到这里重试；' + spec.label + ' 的官方安装方式见其文档。',
      manual: spec.npm,
    };
  }

  if (spec.pip) {
    const py = agents.locate('python3') || agents.locate('python');
    if (!py) {
      return { ok: false, reason: 'no-python', message: '没有找到 python3，无法自动安装。', manual: 'pip install ' + spec.pip };
    }
    return {
      ok: true,
      method: 'pip',
      bin: specBins(spec)[0],
      label: spec.label,
      packageName: spec.pip,
      installDir: target,
      command: py.path + ' -m pip install --user ' + spec.pip,
      argv: ['-m', 'pip', 'install', '--user', spec.pip],
      binPath: py.path,
      sudo: false,
      message: '用 pip 装到当前用户目录（--user），不需要 sudo。',
    };
  }

  return {
    ok: false,
    reason: 'unsupported',
    message: spec.manual || '没有可用的安装方式。',
    manual: spec.manual || '',
  };
}

/**
 * Run the install, streaming every line back.
 * Resolves once the child exits; the caller re-detects afterwards.
 */
function install(agentId, opts) {
  const options = opts || {};
  const onData = options.onData || (() => {});
  const signal = options.signal;
  const p = plan(agentId);
  if (!p.ok) return Promise.resolve(Object.assign({ ok: false }, p));

  const started = Date.now();

  if (p.method === 'download') {
    return npmpkg.fetchBinary(p.downloadBase || 'opencode', path.join(p.installDir, p.bin), {
      signal,
      onLog: (line) => onData(line + '\n'),
      onProgress: (got, total) => {
        if (!total) return;
        const pct = Math.floor((got / total) * 100);
        onData('\r下载中 ' + pct + '%（' + Math.round(got / 1048576) + '/' + Math.round(total / 1048576) + ' MB）');
      },
    }).then((res) => {
      const after = locateBin(ALLOWED[agentId]);
      return {
        ok: !!after,
        code: 0,
        method: 'download',
        output: '',
        plan: p,
        bin: p.bin,
        binPath: after ? after.path : res.path,
        ms: Date.now() - started,
        error: after ? '' : '下载完成，但没有在预期位置找到 ' + p.bin,
      };
    }).catch((err) => ({
      ok: false,
      cancelled: !!(err && err.cancelled) || !!(signal && signal.aborted),
      // Nothing is executed during a download; a killed transfer leaves no
      // installed tree, unlike npm. Say which case the user is in.
      partial: false,
      method: 'download',
      error: (err && err.cancelled) || (signal && signal.aborted) ? '安装已取消' : String(err && err.message || err),
      output: '',
      plan: p,
      ms: Date.now() - started,
    }));
  }

  const binPath = p.binPath || p.npmPath || 'npm';
  try {
    if (p.method === 'npm') ensurePrefix(p.installDir);
  } catch (err) {
    return Promise.resolve({ ok: false, error: '无法创建安装目录：' + String(err && err.message || err), output: '', plan: p });
  }

  return new Promise((resolve) => {
    let child;
    let launch;
    try {
      // npm ships as npm.cmd on Windows. Never let cmd.exe re-parse the command
      // line: winrun resolves standard npm shims to their Node script, and
      // otherwise hands the argv to a constant PowerShell script through a
      // private 0600 JSON file. Every branch keeps shell:false.
      launch = winrun.prepare(binPath, p.argv, agents.childEnv());
      child = spawn(launch.cmd, launch.args, {
        env: launch.env,
        cwd: p.installDir || undefined,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      if (launch) launch.cleanup();
      resolve({ ok: false, error: String(err && err.message || err), output: '', plan: p });
      return;
    }

    let output = '';
    const push = (s) => {
      output += s;
      if (output.length > 200000) output = output.slice(-200000);
      onData(s);
    };
    child.stdout.on('data', (c) => push(c.toString('utf8')));
    child.stderr.on('data', (c) => push(c.toString('utf8')));

    let killedForAbort = false;
    let timedOut = false;
    let killTimer = null;
    const onAbort = () => {
      killedForAbort = true;
      try { child.kill('SIGTERM'); } catch (_) { /* already gone */ }
      // npm can ignore SIGTERM while it is writing node_modules; escalate so
      // the promise settles and the dialog does not stay in "取消中…" forever.
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch (_) { /* already gone */ }
      }, 3000);
      if (killTimer.unref) killTimer.unref();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
    }, 10 * 60 * 1000);

    const settleError = (err) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (launch) launch.cleanup();
      const cancelled = killedForAbort || !!(signal && signal.aborted);
      resolve({
        ok: false,
        cancelled,
        partial: cancelled,
        error: cancelled ? '安装已取消' : String(err && err.message || err),
        output,
        plan: p,
        ms: Date.now() - started,
      });
    };

    child.on('error', settleError);

    child.on('close', (code) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (launch) launch.cleanup();
      const after = locateBin(ALLOWED[agentId]);
      const cancelled = killedForAbort || !!(signal && signal.aborted);
      const ok = code === 0 && !!after;
      resolve({
        ok,
        cancelled,
        // A non-zero npm/pip exit can leave a half-populated install dir, so
        // "reinstall to repair" is the honest advice. A clean finish is not
        // partial even if the cancel button was pressed late.
        partial: !ok && (cancelled || code !== 0),
        code,
        output,
        plan: p,
        bin: p.bin,
        binPath: after ? after.path : '',
        ms: Date.now() - started,
        error: ok
          ? ''
          : code !== 0
            ? (cancelled ? '安装已取消' : timedOut ? '安装超时（10 分钟）' : '安装命令退出码 ' + code)
            : '安装命令执行成功，但没有找到 ' + p.bin + '。请点「诊断」查看安装目录。',
      });
    });
  });
}

/**
 * Every agent this build can install (or explain why it cannot), with the
 * current state of this machine. The install dialog renders its picker from
 * this list, so the UI can never offer a target the backend does not support.
 */
function list() {
  return Object.keys(ALLOWED).map((id) => {
    const spec = ALLOWED[id];
    const p = plan(id);
    return {
      id,
      label: spec.label,
      bin: specBins(spec)[0],
      method: p.ok ? p.method : '',
      reason: p.ok ? '' : p.reason,
      message: p.message || '',
      manual: p.manual || spec.manual || '',
    };
  });
}

module.exports = { plan, install, list, ALLOWED, SOURCE_LABEL, ensurePrefix };
