#!/usr/bin/env node
'use strict';
/**
 * Real model matrix: ask every model the UI would display one minimal
 * question through the same runner the app uses.
 *
 *   node build/modeltest.js                         # every installed CLI
 *   node build/modeltest.js --agent=opencode,codex  # selected adapters
 *   node build/modeltest.js --limit=3               # first 3 models per agent
 *   node build/modeltest.js --timeout=120 --out=MODEL-MATRIX.md
 *
 * What this proves: the model name shown in the picker can actually be parsed
 * and reached by its CLI. A failure is recorded with the runner's own error
 * kind (quota / auth / region / stall / model / exit) instead of being hidden.
 *
 * What this does NOT touch: API providers configured in the app. Their keys are
 * encrypted in the main process and are deliberately unavailable to a plain
 * Node script; test those with the in-app "测试" button.
 *
 * No key is read, printed, or written here. Only local CLIs are spawned.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const agents = require('../electron/agents');
const { runTurn } = require('../electron/runner');

function arg(name, fallback) {
  const hit = process.argv.find((a) => a === '--' + name || a.startsWith('--' + name + '='));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
}

const agentFilter = String(arg('agent', '') || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const limit = Math.max(0, Number(arg('limit', 0)) || 0);
const timeoutSec = Math.max(10, Number(arg('timeout', 120)) || 120);
const outFile = arg('out', '');
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-models-'));

const rows = [];
const startedAt = new Date();

function promptFor() {
  return '只回复两个字：可用。不要使用任何工具，不要修改任何文件。';
}

function family(errorKind, text) {
  const t = String(text || '');
  if (errorKind === 'quota') return '服务端额度';
  if (errorKind === 'auth') return '需要登录';
  if (/not available in your country|地区|region/i.test(t)) return '地区限制';
  if (/workspace routing discovery failed|403|forbidden/i.test(t)) return '上游拒绝';
  if (errorKind === 'stall' || errorKind === 'timeout') return '无响应';
  return errorKind || '未知';
}

async function main() {
  console.log('='.repeat(68));
  console.log(' BiTeam model matrix — real calls through electron/runner.js');
  console.log('='.repeat(68));

  let installed = agents.detect().filter((a) => a.installed);
  if (agentFilter.length) installed = installed.filter((a) => agentFilter.includes(a.id));
  if (!installed.length) {
    console.error('没有匹配的已安装智能体。用 --agent=opencode,codex 指定，或先安装一个。');
    process.exit(2);
  }

  console.log('\n测试目录: ' + project);
  console.log('每个模型: 一句只读提问，不自动放行，超时 ' + timeoutSec + 's\n');

  for (const agent of installed) {
    let models = [];
    let listError = '';
    try {
      models = agents.listModels(agent) || [];
    } catch (err) {
      listError = err && err.message ? err.message : String(err);
    }
    // A turn-based CLI may genuinely have no model flag (ZCode). One default
    // run still proves the adapter works; it is not "unverified".
    const noPicker = agent.modelFlag === false;
    let targets = models.map((m) => ({ model: m, label: m }));
    if (!targets.length) {
      targets = [{
        model: '',
        label: noPicker ? '（CLI 默认模型，不支持枚举）' : '（未枚举到模型，试用默认）',
      }];
    }
    if (limit) targets = targets.slice(0, limit);

    console.log('[' + agent.id + '] ' + agent.label + ' ' + (agent.version || '') +
      ' — ' + targets.length + ' 个模型' + (listError ? '（枚举报错: ' + listError.slice(0, 80) + '）' : ''));
    console.log('  ' + (agent.path || ''));

    for (const target of targets) {
      process.stdout.write('  · ' + target.label + ' … ');
      const t0 = Date.now();
      let r;
      try {
        r = await runTurn({
          agent: agent.id,
          cwd: project,
          prompt: promptFor(),
          model: target.model || undefined,
          autoApprove: false,
          timeoutSec,
        });
      } catch (err) {
        r = { ok: false, text: '', errorKind: 'crash', error: String(err && err.message || err) };
      }
      const ms = Date.now() - t0;
      const reply = String(r.text || '').replace(/\s+/g, ' ').trim();
      const pass = r.ok === true && reply.length > 0;
      const error = String(r.error || '').replace(/\s+/g, ' ').trim();
      const row = {
        agent: agent.id,
        agentLabel: agent.label,
        version: agent.version || '',
        model: target.model || target.label,
        status: pass ? 'pass' : 'fail',
        kind: pass ? '' : (r.errorKind || (r.ok ? 'empty' : 'exit')),
        family: pass ? '' : family(r.errorKind, error),
        ms,
        reply: reply.slice(0, 120),
        error: error.slice(0, 240),
      };
      rows.push(row);
      console.log(pass
        ? 'PASS ' + (ms / 1000).toFixed(1) + 's "' + row.reply.slice(0, 40) + '"'
        : 'FAIL ' + (ms / 1000).toFixed(1) + 's [' + row.kind + '/' + row.family + '] ' + row.error.slice(0, 100));
    }
    console.log('');
  }

  const passed = rows.filter((r) => r.status === 'pass').length;
  const failed = rows.length - passed;

  console.log('='.repeat(68));
  console.log(' MODEL RESULT: ' + passed + '/' + rows.length + ' passed, ' + failed + ' failed');
  console.log('='.repeat(68));

  const md = renderMarkdown(rows, startedAt, passed, failed, timeoutSec);
  if (typeof outFile === 'string' && outFile) {
    const abs = path.resolve(outFile);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, md, 'utf8');
    console.log('报告: ' + abs);
  } else {
    console.log('\n' + md);
  }

  try { fs.rmSync(project, { recursive: true, force: true }); } catch (_) {}
  // Platform limits are data, not a crashing test. A caller that wants a CI
  // gate can inspect the table; the exit code only reports script health.
  process.exit(0);
}

function renderMarkdown(list, at, passed, failed, timeout) {
  const stamp = at.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const out = [];
  out.push('# BiTeam 模型矩阵（真实调用）');
  out.push('');
  out.push('- 生成时间：' + stamp);
  out.push('- 运行环境：' + process.platform + ' ' + process.arch + ' / Node ' + process.versions.node);
  out.push('- 方式：通过 `electron/runner.js` 向每个展示模型发送一句只读提问，不自动放行工具，超时 ' + timeout + 's。');
  out.push('- 结果：**' + passed + ' 通过 / ' + failed + ' 失败 / ' + list.length + ' 个模型**。');
  out.push('');
  out.push('> 失败不等于应用崩溃。额度用完、未登录、地区限制、上游拒绝都会按真实原因记录；界面会在同一轮聊天里显示同样的错误。');
  out.push('');
  out.push('| 智能体 | 版本 | 展示模型 | 结果 | 类别 | 耗时 | 回复 / 错误 |');
  out.push('| --- | --- | --- | --- | --- | ---: | --- |');
  for (const r of list) {
    const note = r.status === 'pass' ? r.reply : r.error;
    const cell = String(note || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    out.push('| ' + r.agentLabel + ' | ' + r.version + ' | `' + r.model + '` | ' +
      (r.status === 'pass' ? '通过' : '失败') + ' | ' + (r.family || '—') + ' | ' +
      (r.ms / 1000).toFixed(1) + 's | ' + cell + ' |');
  }
  out.push('');
  out.push('## 如何使用这份结果');
  out.push('');
  out.push('- **通过**：这个模型在当前机器、当前账号、当前网络下可以真实调用。');
  out.push('- **服务端额度**：不是 BiTeam 的缺陷。OpenCode 免费池的账号级额度用完后，所有 `*-free` 模型会一起拒绝；换模型或等额度重置。');
  out.push('- **需要登录**：CLI 自己的登录态与桌面应用无关。按聊天里给出的 `/login` 命令在终端登录一次。');
  out.push('- **地区限制 / 上游拒绝**：模型提供方按账号、地区或网络拒绝，应用无法绕过，界面会原样显示。');
  out.push('- **API 接入**：没有包含在本表里。密钥只在 Electron 主进程解密，普通 Node 脚本拿不到；在设置里用「测试」按钮验证。');
  out.push('');
  return out.join('\n');
}

main().catch((err) => {
  console.error('MODELTEST crashed:', err);
  try { fs.rmSync(project, { recursive: true, force: true }); } catch (_) {}
  process.exit(1);
});
