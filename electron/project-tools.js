'use strict';
/**
 * Tools a directly-integrated API model can use on the bound project.
 *
 * A model reached over HTTP has no shell, no filesystem and no editor of its
 * own. Without tools it can only write prose, which makes the "producer" and
 * "independent reviewer" roles meaningless. These four tools give it the same
 * minimum surface a local CLI agent has:
 *
 *   read_file    read a text file (with line numbers)
 *   list_dir     one directory level
 *   write_file   create / overwrite a text file   (producer only)
 *   run_command  run a shell command              (when auto-approve is on)
 *
 * Hard rules:
 *   - Every path goes through fsview.resolveSafe, so `..`, absolute paths and
 *     symlinks that point outside the project are refused.
 *   - A reviewer gets no write_file tool at all.
 *   - Output is capped. A test suite can print megabytes; the model only needs
 *     the last screenful of it.
 */
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const fsview = require('./fsview');
const agents = require('./agents');

const MAX_READ_LINES = 400;
const MAX_READ_CHARS = 64 * 1024;
const MAX_LIST_ENTRIES = 300;
const MAX_WRITE_BYTES = 2 * 1024 * 1024;
const MAX_COMMAND_OUTPUT = 24 * 1024;
const MAX_COMMAND_TIMEOUT = 120;

function clipText(s, max) {
  s = String(s || '');
  if (s.length <= max) return s;
  return '[前部已截断]\n' + s.slice(-max);
}

function toolDefs(readOnly, autoApprove) {
  const defs = [
    {
      name: 'read_file',
      description: '读取项目目录中的一个文本文件。返回带行号的内容。大文件可用 offset/limit 分段读。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对项目目录的文件路径' },
          offset: { type: 'integer', description: '从第几行开始（1 起）' },
          limit: { type: 'integer', description: '最多读多少行（默认 400）' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
    {
      name: 'list_dir',
      description: '列出项目目录中某一层的内容。path 留空表示项目根目录。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对项目目录的目录路径，留空为根目录' },
        },
        additionalProperties: false,
      },
    },
  ];

  if (!readOnly) {
    defs.push({
      name: 'write_file',
      description: '在项目目录中创建或覆盖一个文本文件。父目录不存在时会自动创建。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对项目目录的文件路径' },
          content: { type: 'string', description: '完整文件内容' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    });
  }

  // Shell is a write tool in practice (rm/redirects/git), so the reviewer's
  // read-only phase must not offer it even when auto-approval is on.
  if (autoApprove && !readOnly) {
    defs.push({
      name: 'run_command',
      description: '在项目目录中运行一条 shell 命令并返回输出。用于构建、测试、搜索等检查。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的命令' },
          timeout_sec: { type: 'integer', description: '超时秒数（默认 60，最大 120）' },
        },
        required: ['command'],
        additionalProperties: false,
      },
    });
  }

  return defs;
}

function execCommand(root, command, timeoutSec, signal) {
  const timeoutMs = Math.max(1, Math.min(MAX_COMMAND_TIMEOUT, Number(timeoutSec) || 60)) * 1000;
  return new Promise((resolve) => {
    exec(command, {
      cwd: root,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: agents.childEnv(),
      signal,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      const out = String(stdout || '');
      const errOut = String(stderr || '');
      const text = clipText((out + (errOut ? (out ? '\n[stderr]\n' : '[stderr]\n') + errOut : '')), MAX_COMMAND_OUTPUT);
      if (err) {
        if (signal && signal.aborted) {
          resolve('ERROR: 命令已停止。\n' + text);
          return;
        }
        if (err.killed || err.signal === 'SIGTERM') {
          resolve('TIMEOUT: 命令超过 ' + (timeoutMs / 1000) + ' 秒被终止。\n' + text);
          return;
        }
        const code = typeof err.code === 'number' ? err.code : 'error';
        resolve('exit=' + code + '\n' + text + (text ? '' : '\n' + String(err.message || err)));
        return;
      }
      resolve('exit=0\n' + text);
    });
  });
}

function createToolbox({ root, readOnly = false, autoApprove = false, signal } = {}) {
  const defs = root ? toolDefs(!!readOnly, !!autoApprove) : [];
  const names = new Set(defs.map((d) => d.name));

  async function run(name, args) {
    if (!root) return 'ERROR: 没有绑定项目目录，文件工具不可用。';
    if (!names.has(name)) return 'ERROR: 工具 "' + name + '" 在当前模式不可用。';
    const a = args && typeof args === 'object' ? args : {};
    try {
      if (name === 'read_file') {
        const rel = String(a.path || '');
        const abs = fsview.resolveSafe(root, rel);
        const kind = fsview.kindOf(abs);
        if (kind === 'binary' || kind === 'image') {
          return 'ERROR: ' + rel + ' 不是文本文件（' + kind + '），已拒绝读取。';
        }
        const res = fsview.readText(root, rel);
        const text = String(res.text || '');
        if (text.indexOf('\u0000') !== -1) return 'ERROR: ' + rel + ' 含有二进制内容，已拒绝读取。';
        const lines = text.split('\n');
        const offset = Math.max(1, Math.floor(Number(a.offset) || 1));
        const limit = Math.max(1, Math.min(MAX_READ_LINES, Math.floor(Number(a.limit) || MAX_READ_LINES)));
        const end = Math.min(lines.length, offset - 1 + limit);
        const picked = lines.slice(offset - 1, end);
        let body = picked.map((line, i) => String(offset + i).padStart(5) + '| ' + line).join('\n');
        if (body.length > MAX_READ_CHARS) body = body.slice(0, MAX_READ_CHARS) + '\n[内容过长，已截断]';
        const head = res.rel + ' — ' + res.size + ' bytes，共 ' + lines.length + ' 行' +
          (res.truncated ? '（文件超过 512KB，只读到了前部）' : '') +
          '；本次显示第 ' + offset + '–' + end + ' 行';
        return head + '\n' + body;
      }

      if (name === 'list_dir') {
        const rel = String(a.path || '');
        const res = fsview.listDir(root, rel);
        const rows = res.entries.slice(0, MAX_LIST_ENTRIES).map((e) => {
          if (e.type === 'dir') return '[dir]  ' + e.name + '/';
          if (e.type === 'link') return '[link] ' + e.name + (e.escaped ? '（指向目录外，不可打开）' : '');
          return '[file] ' + e.name + (e.size ? '  (' + e.size + ' bytes)' : '');
        });
        const more = res.entries.length > MAX_LIST_ENTRIES
          ? '\n…（还有 ' + (res.entries.length - MAX_LIST_ENTRIES) + ' 项未显示）' : '';
        return (res.rel || '.') + '\n' + (rows.join('\n') || '(空目录)') + more;
      }

      if (name === 'write_file') {
        if (readOnly) return 'ERROR: 验收模式是只读的，不允许写文件。';
        const rel = String(a.path || '');
        if (!rel) return 'ERROR: path 不能为空。';
        const content = typeof a.content === 'string' ? a.content : String(a.content == null ? '' : a.content);
        if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) {
          return 'ERROR: 内容超过 2MB，拒绝写入。';
        }
        const abs = fsview.resolveSafe(root, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
        const size = Buffer.byteLength(content, 'utf8');
        return '已写入 ' + fsview.toRel(root, abs) + '（' + size + ' bytes）。';
      }

      if (name === 'run_command') {
        if (readOnly) return 'ERROR: 验收模式是只读的，不允许运行命令。';
        if (!autoApprove) return 'ERROR: 设置里关闭了自动放行，API 模型不能运行命令。';
        const command = String(a.command || '').trim();
        if (!command) return 'ERROR: command 不能为空。';
        return await execCommand(root, command, a.timeout_sec, signal);
      }

      return 'ERROR: 未知工具 ' + name;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      return 'ERROR: ' + msg;
    }
  }

  return { defs, names, run };
}

/** One-line summary for the permission log; never includes file contents. */
function describeCall(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (name === 'read_file') return String(a.path || '');
  if (name === 'list_dir') return String(a.path || '.');
  if (name === 'write_file') return String(a.path || '') + ' (' + Buffer.byteLength(String(a.content || ''), 'utf8') + ' bytes)';
  if (name === 'run_command') return String(a.command || '').slice(0, 400);
  return '';
}

module.exports = { createToolbox, describeCall, toolDefs };
