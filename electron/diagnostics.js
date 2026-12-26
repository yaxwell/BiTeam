'use strict';
/**
 * Diagnostics: what is actually installed, where data lives, what recently
 * failed. Everything here is observed, not assumed — if we cannot determine a
 * value we say so instead of printing a plausible default.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const agents = require('./agents');
const runtime = require('./runtime');
const context = require('./context');

function probeCommand(bin, args) {
  // Same reason as agents.which: `which` sees the stub PATH a Finder-launched
  // app inherits, so it reports missing tools that are installed.
  const hit = runtime.find(bin);
  if (!hit) return { found: false, path: '', version: '' };
  const binPath = hit.path;
  let version = '';
  try {
    const r = spawnSync(binPath, args, {
      encoding: 'utf8', timeout: 15000,
      shell: process.platform === 'win32', env: agents.childEnv(),
    });
    const out = ((r.stdout || '') + (r.stderr || '')).trim();
    const m = out.match(/\d+\.\d+(\.\d+)?/);
    version = m ? m[0] : (out.split(/\r?\n/)[0] || '').slice(0, 60);
  } catch (_) { /* leave blank */ }
  return { found: true, path: binPath, version, source: hit.source };
}

function fileInfo(p) {
  try {
    const st = fs.statSync(p);
    return { exists: true, path: p, size: st.size, mtime: Math.floor(st.mtimeMs) };
  } catch (_) {
    return { exists: false, path: p, size: 0, mtime: 0 };
  }
}

function collect({ app, store, stateFile }) {
  const state = store.get();

  const agentRows = agents.detect().map((a) => ({
    id: a.id,
    label: a.label,
    support: a.support,
    supportLabel: a.supportLabel,
    verified: a.verified,
    installed: a.installed,
    version: a.version,
    path: a.path || '',
    source: a.source || '',
    sourceLabel: a.sourceLabel || '',
    note: a.note,
  }));

  const node = probeCommand('node', ['--version']);
  const npm = probeCommand('npm', ['--version']);
  const git = probeCommand('git', ['--version']);

  const rooms = (state.rooms || []).map((r) => ({
    id: r.id,
    name: r.name,
    projectDir: r.projectDir || '',
    messages: (r.messages || []).length,
    tasks: (state.tasks || []).filter((t) => t.roomId === r.id).length,
    memory: (r.memory || []).length,
    permissions: (r.permissions || []).length,
    dirExists: !!r.projectDir && fileInfo(r.projectDir).exists,
  }));

  // Last errors, most recent first — the thing you actually want when
  // something breaks.
  const errors = [];
  for (const r of state.rooms || []) {
    for (const m of r.messages || []) {
      if (m.role !== 'assistant') continue;
      if (m.status !== 'error') continue;
      errors.push({
        room: r.name,
        assistant: m.name || '',
        ts: m.ts,
        error: (m.meta && m.meta.error) || '',
        stderr: ((m.meta && m.meta.stderr) || '').slice(-600),
      });
    }
  }
  errors.sort((a, b) => b.ts - a.ts);

  return {
    app: {
      version: app.getVersion(),
      name: app.getName(),
      packaged: app.isPackaged,
    },
    runtime: {
      electron: process.versions.electron || '',
      node: process.versions.node || '',
      chrome: process.versions.chrome || '',
      v8: process.versions.v8 || '',
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
    },
    paths: {
      userData: app.getPath('userData'),
      stateFile: fileInfo(stateFile),
      home: os.homedir(),
      tmp: os.tmpdir(),
    },
    env: runtime.summary(),
    context: context.sources(),
    tools: { node, npm, git },
    agents: agentRows,
    state: {
      schemaVersion: state.version,
      theme: state.theme,
      assistants: (state.assistants || []).length,
      rooms: rooms.length,
      memoryGlobal: (state.memory || []).length,
      migratedThisLaunch: !!store.migrated,
    },
    rooms,
    errors: errors.slice(0, 12),
    generatedAt: Date.now(),
  };
}

/** Render a diagnostics blob as a pasteable Markdown report. */
function toMarkdown(d) {
  const L = [];
  L.push('# BiTeam 诊断报告');
  L.push('');
  L.push('生成时间：' + new Date(d.generatedAt).toISOString());
  L.push('');
  L.push('## 运行时');
  L.push('');
  L.push('| 项 | 值 |');
  L.push('| --- | --- |');
  L.push('| 版本 | ' + d.app.version + (d.app.packaged ? '（已打包）' : '（源码运行）') + ' |');
  L.push('| Electron | ' + d.runtime.electron + ' |');
  L.push('| Node | ' + d.runtime.node + ' |');
  L.push('| Chromium | ' + d.runtime.chrome + ' |');
  L.push('| 系统 | ' + d.runtime.platform + ' / ' + d.runtime.arch + ' / ' + d.runtime.osRelease + ' |');
  L.push('');
  L.push('## 运行环境');
  L.push('');
  L.push('| 项 | 值 |');
  L.push('| --- | --- |');
  L.push('| 内置智能体 | ' + (d.env.bundledOpencode ? '有（' + d.env.bundledDir + '）' : '无') + ' |');
  L.push('| 应用安装目录 | `' + d.env.runtimeDir + '` |');
  L.push('| PATH 条目 | ' + d.env.pathEntries + '（登录 shell ' + (d.env.loginPathFound ? '已取得' : '未取得') + '） |');
  L.push('| node | `' + (d.env.node || '—') + '` |');
  L.push('| npm | `' + (d.env.npm || '—') + '` |');
  L.push('');
  L.push('## 跨平台上下文来源');
  L.push('');
  L.push('| 来源 | 存在 | 会话数 | 路径 |');
  L.push('| --- | --- | --- | --- |');
  for (const c of d.context || []) {
    L.push('| ' + c.label + ' | ' + (c.exists ? '是' : '否') + ' | ' + c.count + ' | `' + (c.root || '—') + '` |');
  }
  L.push('');
  L.push('## 外部工具');
  L.push('');
  L.push('| 工具 | 状态 | 版本 | 路径 |');
  L.push('| --- | --- | --- | --- |');
  for (const k of ['node', 'npm', 'git']) {
    const t = d.tools[k];
    L.push('| ' + k + ' | ' + (t.found ? '已安装' : '未找到') + ' | ' + (t.version || '—') + ' | ' + (t.path || '—') + ' |');
  }
  L.push('');
  L.push('## 智能体');
  L.push('');
  L.push('| 名称 | 支持级别 | 已安装 | 来源 | 版本 | 路径 |');
  L.push('| --- | --- | --- | --- | --- | --- |');
  for (const a of d.agents) {
    L.push('| ' + a.label + ' | ' + a.supportLabel + ' | ' + (a.installed ? '是' : '否') + ' | ' +
      (a.sourceLabel || '—') + ' | ' + (a.version || '—') + ' | ' + (a.path || '—') + ' |');
  }
  L.push('');
  L.push('## 数据');
  L.push('');
  L.push('- 数据目录：`' + d.paths.userData + '`');
  L.push('- 状态文件：`' + d.paths.stateFile.path + '`（' +
    (d.paths.stateFile.exists ? d.paths.stateFile.size + ' 字节' : '不存在') + '）');
  L.push('- 数据结构版本：' + d.state.schemaVersion);
  L.push('- 主题：' + d.state.theme);
  L.push('- 助手 ' + d.state.assistants + ' 个 / 群聊 ' + d.state.rooms + ' 个');
  L.push('');
  L.push('## 群聊');
  L.push('');
  for (const r of d.rooms) {
    L.push('- **' + r.name + '** — 消息 ' + r.messages + ' · 待办 ' + r.tasks + ' · 记忆 ' + r.memory +
      ' · 权限记录 ' + r.permissions + ' · 目录 ' + (r.projectDir || '(未绑定)') +
      (r.projectDir ? (r.dirExists ? ' ✓存在' : ' ✗不存在') : ''));
  }
  if (d.errors.length) {
    L.push('');
    L.push('## 最近的失败');
    L.push('');
    for (const e of d.errors) {
      L.push('### ' + new Date(e.ts).toLocaleString('zh-CN') + ' · ' + (e.assistant || '助手') + ' · ' + e.room);
      L.push('');
      L.push('```');
      L.push(e.error || '(无错误摘要)');
      if (e.stderr) L.push(e.stderr);
      L.push('```');
      L.push('');
    }
  }
  return L.join('\n');
}

module.exports = { collect, toMarkdown, probeCommand, fileInfo };
