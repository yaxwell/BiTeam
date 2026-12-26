'use strict';
/**
 * Per-room persistent shell for the chat <-> terminal switch.
 *
 * A real pty would need a native module. Instead this uses a system wrapper
 * that allocates a pty for the shell's stdio: `expect` on macOS, `script(1)`
 * on Linux, and a plain interactive shell when neither is available. On macOS
 * `script(1)` rejects the socketpair stdio that Node/Electron hands to child
 * processes ("tcgetattr/ioctl: Operation not supported on socket"), so expect
 * is the working pty path there. Line-oriented input and ANSI output are
 * enough for looking at errors, running tests and git commands; full-screen
 * TUIs are an honest limitation, not something the UI pretends to support.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_BUFFER = 300 * 1024;
const MAX_INPUT = 64 * 1024;
const sessions = new Map();

function shellPath() {
  const s = String(process.env.SHELL || '').trim();
  if (s && fs.existsSync(s)) return s;
  return process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
}

function commandFor() {
  const shell = shellPath();
  if (process.platform === 'win32') {
    // /Q hides the command echo; /K keeps the shell alive between inputs.
    return {
      cmd: 'cmd.exe',
      args: ['/Q', '/K'],
      pty: false,
      note: 'Windows 使用管道式 cmd，全屏程序（vim/top）请用系统终端。',
    };
  }
  if (process.platform === 'darwin') {
    const expectBin = ['/usr/bin/expect', '/bin/expect'].find((p) => fs.existsSync(p));
    if (expectBin) {
      return {
        cmd: expectBin,
        // The shell path travels through the environment, not through the Tcl
        // command string, so a path with spaces or Tcl metacharacters is safe.
        args: ['-c', 'set timeout -1; spawn -noecho $env(BITEAM_SHELL) -i; interact'],
        pty: true,
        note: '通过 expect 分配 pty；全屏程序建议使用系统终端。',
      };
    }
    // macOS script(1) cannot read the socketpair stdio used by Node children,
    // so a direct interactive shell over pipes is the honest fallback.
    return {
      cmd: shell,
      args: ['-i'],
      pty: false,
      note: '没有找到 expect，使用管道式 shell；全屏程序请用系统终端。',
    };
  }
  const scriptBin = ['/usr/bin/script', '/bin/script'].find((p) => fs.existsSync(p)) || 'script';
  // util-linux script: -c takes one shell command string.
  const quoted = shell.replace(/'/g, `'\\''`);
  return {
    cmd: scriptBin,
    args: ['-q', '-c', "'" + quoted + " -i'", '/dev/null'],
    pty: true,
    note: '通过 script(1) 分配 pty；全屏程序建议使用系统终端。',
  };
}

function snapshot(roomId) {
  const s = sessions.get(roomId);
  if (!s) {
    return { ok: true, running: false, buffer: '', seq: 0, cwd: '', shell: '', pty: false, note: '' };
  }
  return {
    ok: true,
    running: !!s.running,
    buffer: s.buffer,
    seq: s.seq,
    cwd: s.cwd,
    shell: s.shell,
    pty: s.pty,
    note: s.note,
    dropped: s.dropped,
  };
}

function append(session, chunk, kind) {
  const text = String(chunk || '');
  if (!text) return;
  session.seq += 1;
  session.buffer += text;
  if (session.buffer.length > MAX_BUFFER) {
    const cut = session.buffer.length - MAX_BUFFER;
    session.buffer = session.buffer.slice(cut);
    session.dropped += cut;
  }
  try {
    if (session.onEvent) {
      session.onEvent({
        type: kind || 'data',
        roomId: session.roomId,
        chunk: text,
        seq: session.seq,
      });
    }
  } catch (_) { /* a closed renderer must not kill the shell */ }
}

function killSession(session) {
  if (!session || session.killing) return;
  session.killing = true;
  session.running = false;
  const child = session.child;
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform !== 'win32' && child.pid) {
      // `script` sits between us and the shell; signalling the process group
      // stops both instead of leaving an orphan shell behind.
      process.kill(-child.pid, 'SIGTERM');
    } else {
      child.kill('SIGTERM');
    }
  } catch (_) {
    try { child.kill('SIGTERM'); } catch (_2) { /* already gone */ }
  }
  const timer = setTimeout(() => {
    try {
      if (child.exitCode === null) {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      }
    } catch (_) { /* best effort */ }
  }, 800);
  if (timer.unref) timer.unref();
}

function spawnShell({ roomId, cwd, onEvent }) {
  const spec = commandFor();
  const env = Object.assign({}, process.env, {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    // Read by the macOS expect pty wrapper; the shell path never becomes part
    // of the Tcl command string.
    BITEAM_SHELL: shellPath(),
    // Keep the user's locale; only force UTF-8 output for CLIs that look at
    // LC_ALL instead of LANG.
    LC_ALL: process.env.LC_ALL || '',
    PYTHONIOENCODING: process.env.PYTHONIOENCODING || 'utf-8',
  });
  if (!env.LC_ALL) delete env.LC_ALL;
  let child;
  const session = {
    roomId,
    cwd,
    shell: spec.cmd === 'cmd.exe' ? 'cmd.exe' : shellPath(),
    pty: spec.pty,
    note: spec.note,
    buffer: '',
    seq: 0,
    dropped: 0,
    running: true,
    killing: false,
    onEvent,
    child: null,
  };
  try {
    child = spawn(spec.cmd, spec.args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
  } catch (err) {
    return { ok: false, error: '无法启动终端：' + String(err && err.message || err) };
  }
  session.child = child;
  sessions.set(roomId, session);

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => append(session, chunk));
  child.stderr.on('data', (chunk) => append(session, chunk));
  child.on('error', (err) => {
    session.running = false;
    append(session, '\n[无法启动终端：' + String(err && err.message || err) + ']\n');
    if (session.onEvent) {
      try { session.onEvent({ type: 'exit', roomId, code: -1, error: String(err && err.message || err) }); } catch (_) {}
    }
  });
  child.on('exit', (code, signal) => {
    session.running = false;
    append(session, '\n[终端进程已退出' + (signal ? '（' + signal + '）' : '（' + String(code) + '）') + '；点「重启」新开一个 shell]\n');
    if (session.onEvent) {
      try { session.onEvent({ type: 'exit', roomId, code: code == null ? -1 : code, signal: signal || '' }); } catch (_) {}
    }
  });
  // `append` ignores empty text, so the ready marker is emitted explicitly.
  session.seq += 1;
  if (session.onEvent) {
    try {
      session.onEvent({ type: 'ready', roomId, chunk: '', seq: session.seq });
    } catch (_) { /* renderer already gone */ }
  }
  return Object.assign({ ok: true }, snapshot(roomId));
}

function open({ roomId, cwd, onEvent }) {
  const id = String(roomId || '');
  if (!id) return { ok: false, error: '缺少群聊 ID。' };
  let dir = String(cwd || '');
  try {
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      return { ok: false, error: '终端工作目录不存在：' + (dir || '(空)') };
    }
    dir = fs.realpathSync(dir);
  } catch (err) {
    return { ok: false, error: '无法读取终端工作目录：' + String(err && err.message || err) };
  }
  const existing = sessions.get(id);
  if (existing) {
    if (existing.cwd === dir && existing.running) {
      existing.onEvent = onEvent || existing.onEvent;
      return Object.assign({ ok: true, reused: true }, snapshot(id));
    }
    close(id);
  }
  return spawnShell({ roomId: id, cwd: dir, onEvent });
}

function input(roomId, data) {
  const s = sessions.get(String(roomId || ''));
  if (!s || !s.running || !s.child || !s.child.stdin.writable) {
    return { ok: false, error: '终端没有在运行，先打开或重启终端。' };
  }
  const text = String(data == null ? '' : data);
  if (text.length > MAX_INPUT) return { ok: false, error: '一次输入太长。' };
  const payload = process.platform === 'win32' ? text.replace(/\r?\n/g, '\r\n') : text;
  try {
    s.child.stdin.write(payload);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: '写入终端失败：' + String(err && err.message || err) };
  }
}

function interrupt(roomId) {
  return input(roomId, '\x03');
}

function clear(roomId) {
  const s = sessions.get(String(roomId || ''));
  if (!s) return { ok: false, error: '终端没有在运行。' };
  s.buffer = '';
  s.dropped = 0;
  s.seq += 1;
  return { ok: true };
}

function close(roomId) {
  const id = String(roomId || '');
  const s = sessions.get(id);
  if (!s) return { ok: true, removed: false };
  killSession(s);
  sessions.delete(id);
  return { ok: true, removed: true };
}

function restart({ roomId, cwd, onEvent }) {
  close(roomId);
  return open({ roomId, cwd, onEvent });
}

function closeAll() {
  for (const id of Array.from(sessions.keys())) close(id);
}

module.exports = { open, input, interrupt, clear, close, restart, closeAll, snapshot, commandFor };
