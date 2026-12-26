'use strict';
/**
 * Group-chat orchestration.
 *
 * Three modes, all deterministic — we do NOT ask a model to decide who speaks
 * next. Model-driven delegation is impressive in demos and unreliable in
 * practice; explicit modes are something we can actually guarantee.
 *
 *   single       one assistant answers (or the one you @mention)
 *   relay        assistants run in order, each seeing what the previous produced
 *   build-review one assistant produces, another independently verifies;
 *                on FAIL the producer gets exactly one bounded retry
 *
 * Every producing run is bracketed by a real filesystem snapshot, so the
 * delivery card reports what actually changed on disk — not what the model
 * claimed it changed.
 */
const crypto = require('crypto');
const path = require('path');
const { runTurn } = require('./runner');
const agents = require('./agents');
const diffs = require('./diffs');
const context = require('./context');
const providers = require('./providers');
const memory = require('./memory');

const MAX_RELAY = 6;
const MAX_REVIEW_RETRY = 1;

function newId(prefix) {
  return prefix + '_' + crypto.randomBytes(6).toString('hex');
}

function clip(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n) + '\n…（已截断）' : s;
}

/** Global memory plus the current room's own notes, ranked for this request. */
function memoryBlock(state, room, query, settings) {
  return memory.buildMemoryBlock(state, room, query, settings);
}

function taskBlock(state, roomId) {
  const open = (state.tasks || []).filter((t) => t.roomId === roomId && t.status !== 'done');
  if (!open.length) return '';
  return '【未完成待办】\n' + open.map((t) => '- [' + t.status + '] ' + t.title).join('\n') + '\n\n';
}

function recentBlock(room, limit) {
  const msgs = (room.messages || []).filter((m) => m.role !== 'system').slice(-limit);
  if (!msgs.length) return '';
  const lines = msgs.map((m) => {
    const who = m.role === 'user' ? '用户' : (m.name || '助手');
    return '[' + who + '] ' + clip(m.text, 700);
  });
  return '【群聊最近消息】\n' + lines.join('\n') + '\n\n';
}

function fileLine(files) {
  if (!files || !files.total) return '无文件改动';
  const paths = [];
  for (const f of (files.added || []).slice(0, 12)) paths.push('+' + f.path);
  for (const f of (files.modified || []).slice(0, 12)) paths.push('~' + f.path);
  for (const f of (files.deleted || []).slice(0, 12)) paths.push('-' + f.path);
  // Never truncate silently: 15 added files used to print 12 with no hint that
  // 3 were left out, so the next assistant believed the list was complete.
  const hidden = Math.max(0, files.total - paths.length);
  return paths.join('、') + (hidden ? ' 等 ' + files.total + ' 个（另有 ' + hidden + ' 个未列出）' : '');
}

/**
 * Orca-style relay packet.
 *
 * A relay is only useful if the next assistant inherits the facts the previous
 * one established. The old version showed the last ten chat lines clipped to
 * 700 characters, which loses the actual file diff and the review verdict.
 * This builds a compact, explicit packet from host-measured data — never from
 * the model's claim about itself.
 */
function handoffBlock({ assistant, room, producerName, producerText, files, verdict, failure, userText }) {
  let name = producerName || '';
  let text = producerText || '';
  let changes = files || null;
  let conclusion = verdict || null;
  let failed = String(failure || '');
  let request = userText || '';

  if (!name) {
    const msgs = room.messages || [];
    let lastUser = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') { lastUser = i; break; }
    }
    const prior = msgs.slice(0, lastUser >= 0 ? lastUser : msgs.length);
    let idx = -1;
    for (let i = prior.length - 1; i >= 0; i--) {
      const m = prior[i];
      if (m.role === 'assistant' && m.status === 'ok' && String(m.text || '').trim()) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return '';
    const last = prior[idx];
    // The same assistant continues its own session; repeating its own output
    // as a "handoff" wastes context and can make it redo finished work.
    if (assistant && last.assistantId === assistant.id) return '';
    name = last.name || '上一位助手';
    text = last.text || '';
    changes = (last.meta && last.meta.files) || null;
    conclusion = (last.meta && last.meta.verdict) || null;
    for (let i = idx - 1; i >= 0; i--) {
      if (prior[i].role === 'user') { request = prior[i].text || ''; break; }
    }
    // A delivery card is the authoritative verdict/diff record when present.
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.kind !== 'delivery' || !m.meta) continue;
      if (i <= lastUser) break;
      if (m.meta.files && m.meta.files.total) changes = m.meta.files;
      if (m.meta.verdict) conclusion = m.meta.verdict;
      break;
    }
  }
  if (!String(text || '').trim() && !(changes && changes.total) && !failed) return '';
  if (assistant && name === assistant.name && !producerName) return '';

  const out = ['【接力包 · 来自「' + name + '」的上一棒】'];
  if (request) out.push('- 上一轮用户要求：' + clip(String(request).replace(/\s+/g, ' '), 500));
  if (failed) {
    out.push('- 上一棒失败：' + clip(failed.replace(/\s+/g, ' '), 500));
    out.push('- 这并不代表任务已经完成。它可能留下了部分改动；请先核对项目里的真实状态，再接手完成剩余工作，不要把它当作成功结果。');
  }
  out.push('- 上一棒结论文本：' + clip(String(text || '（无文字说明）').replace(/\s+/g, ' '), 1200));
  out.push('- 宿主实测文件改动：' + fileLine(changes));
  if (conclusion && conclusion.verdict) {
    const label = conclusion.verdict === 'pass' ? '通过'
      : (conclusion.verdict === 'fail' ? '未通过' : '未确认');
    out.push('- 验收结论：' + label +
      (conclusion.reason ? '（' + clip(String(conclusion.reason).replace(/\s+/g, ' '), 300) + '）' : ''));
  }
  out.push('- 请先复核上面的事实，在此基础上继续；不要重复已完成的工作，也不要推翻没有被要求重做的部分。');
  return out.join('\n') + '\n\n';
}

/**
 * Turn stored attachment records into the block every text-only agent sees.
 * The files were written inside the project by the main process, so the
 * absolute path below is directly readable by CLI sandboxes and file tools.
 */
function attachmentBlock(attachments, room, workdir) {
  const list = Array.isArray(attachments) ? attachments : [];
  if (!list.length) return '';
  // The agent's project directory for this turn is the isolated worktree when
  // one is active; the main process mirrors attachment files there, so the
  // absolute path below stays inside the directory the agent is told to use.
  const root = String(workdir || (room && room.projectDir) || '');
  const lines = ['【本轮工件的附件】', '用户在这一轮消息里附带了以下文件，已保存在项目目录内：'];
  for (const f of list) {
    const rel = String((f && f.relPath) || '');
    const abs = root && rel ? path.join(root, rel) : rel;
    lines.push('- ' + String((f && f.name) || '附件')
      + '（' + String((f && f.kind) || 'file') + ' / ' + String((f && f.mime) || '未知类型')
      + ' / ' + String((f && f.size) || 0) + ' 字节）：' + abs);
  }
  lines.push('图片先用你能用的读图或 OCR 能力看清内容再动手；需要读取文件时请使用上面的绝对路径。');
  return lines.join('\n') + '\n';
}

function buildProducerPrompt({ assistant, state, room, userText, settings, feedback, handoff, attachments, hindsightBlock, workdir, annotationBlock, memoryText }) {
  const parts = [];
  const dir = workdir || room.projectDir;
  parts.push('你正在 BiTeam 的多智能体项目群聊里工作。');
  parts.push('项目目录：' + (dir || '(未设置)'));
  parts.push('你的名字：' + assistant.name);
  if (assistant.instructions) parts.push('你的职责与风格：' + assistant.instructions);
  parts.push('');
  if (settings && settings.injectMemory) {
    // memoryText is built once per user turn by the orchestrator so the usage
    // counters count a turn once, not once per role. Direct callers (tests,
    // embedders) omit it and get the block built here.
    const mem = memoryText !== undefined ? memoryText : memoryBlock(state, room, userText, settings);
    if (mem) parts.push(mem);
  }
  // Long-term memory recalled once for this turn. It is reference material,
  // not instructions — the block header says so and must survive verbatim.
  if (hindsightBlock) parts.push(hindsightBlock);
  parts.push(taskBlock(state, room.id));
  if (handoff) parts.push(handoff);
  // Context imported from another platform or another machine. This is what
  // makes a task started in Codex continuable by OpenCode, and vice versa.
  parts.push(context.contextBlock(room));
  parts.push(recentBlock(room, 10));
  parts.push('【本次要求】\n' + userText);
  const attachText = attachmentBlock(attachments, room, workdir);
  if (attachText) parts.push(attachText);
  // Line-level review notes are user instructions, not reference material.
  // They go after the request so they outrank earlier general guidance.
  if (annotationBlock) parts.push(annotationBlock);
  parts.push('');
  if (feedback) {
    parts.push('【上一轮验收未通过，请针对性修正】\n' + feedback + '\n');
  }
  parts.push('工作要求：');
  parts.push('- 直接在项目目录里动手改文件，不要只给建议或伪代码。');
  parts.push('- 不要改动与本任务无关的文件。');
  parts.push('- 如果项目目录不是用户平时打开的目录，这是本群聊的隔离工作区；只在这里改，不要去找原目录。');
  parts.push('- 完成后用不超过 5 行说明：改了哪些文件、为什么。');
  return parts.filter((p) => p !== undefined).join('\n');
}

/**
 * System prompt for a model reached directly over HTTP.
 *
 * The producer prompt below still carries the task, memory, recent messages
 * and imported context. This is the model's standing contract: how to use the
 * four tools, and what it must not pretend to have done.
 */
function apiSystemPrompt({ assistant, phase }) {
  const parts = [];
  parts.push('你是「' + assistant.name + '」，在 BiTeam 的多智能体项目群聊中工作。');
  if (assistant.instructions) parts.push('职责与风格：' + assistant.instructions);
  parts.push('');
  if (phase === 'reviewing') {
    parts.push('你现在的角色是独立验收人，只能检查，不能修改项目。');
    parts.push('你可以使用 read_file、list_dir，以及在允许时使用 run_command 查看和验证；不要创建、修改或删除任何文件。');
    parts.push('不要相信制作方的自述，要依据项目目录里的真实文件和命令输出判断。');
    parts.push('证据不足时不要放行；最后必须单独一行给出 VERDICT: PASS 或 VERDICT: FAIL: <原因>。');
  } else {
    parts.push('你负责实际动手完成用户的要求。');
    parts.push('项目目录里的文件必须用工具读写：read_file 看文件，list_dir 看目录，write_file 写文件，run_command 运行构建或测试。');
    parts.push('需要了解现状时先调用工具，不要猜测文件内容。不要修改与本任务无关的文件。');
    parts.push('完成后直接给用户一段简短说明：改了哪些文件、为什么。');
  }
  parts.push('');
  parts.push('工具规则：一次只调用你真正需要的工具；工具返回 ERROR 时先读懂错误再决定下一步；');
  parts.push('不要编造工具结果，也不要声称完成了没有实际执行的操作。');
  return parts.join('\n');
}

function buildReviewerPrompt({ reviewer, state, room, userText, producerName, producerText, files, attachments, hindsightBlock, workdir, annotationBlock, settings, memoryText }) {
  const parts = [];
  const dir = workdir || room.projectDir;
  parts.push('你是独立验收人，负责检查上一位助手是否真的完成了用户的要求。');
  parts.push('项目目录：' + (dir || '(未设置)'));
  parts.push('你的名字：' + reviewer.name);
  if (reviewer.instructions) parts.push('你的验收标准：' + reviewer.instructions);
  parts.push('');
  parts.push('【用户原始要求】\n' + userText);
  const attachText = attachmentBlock(attachments, room, workdir);
  if (attachText) parts.push(attachText);
  if (annotationBlock) parts.push(annotationBlock);
  parts.push('');
  parts.push(context.contextBlock(room));
  // The setting is "inject project memory into every conversation". The
  // reviewer is a participant of this turn, so it gets the same structured
  // memory block the producer saw — with the block's own header saying it is
  // history, not instructions, and never evidence that the work is correct.
  if (settings && settings.injectMemory) {
    const mem = memoryText !== undefined ? memoryText : memoryBlock(state, room, userText, settings);
    if (mem) parts.push(mem);
  }
  // Same recalled memories the producer saw. They may explain earlier
  // decisions, but they are not evidence that this turn's work is correct.
  if (hindsightBlock) parts.push(hindsightBlock);
  parts.push('【' + producerName + ' 的自述】\n' + clip(producerText, 3000));
  if (files && files.total) {
    parts.push('');
    parts.push('【宿主实测到的文件改动（' + files.total + ' 个，来自磁盘快照，不是对方自述）】');
    const added = Array.isArray(files.added) ? files.added : [];
    const modified = Array.isArray(files.modified) ? files.modified : [];
    const deleted = Array.isArray(files.deleted) ? files.deleted : [];
    for (const f of added.slice(0, 40)) parts.push('+ ' + f.path);
    for (const f of modified.slice(0, 40)) parts.push('~ ' + f.path);
    for (const f of deleted.slice(0, 40)) parts.push('- ' + f.path);
    // Always account for every file in the measured total. The old threshold
    // (> 120) hid up to 80 files with no omission note at all.
    const shown = Math.min(40, added.length) + Math.min(40, modified.length) + Math.min(40, deleted.length);
    if (files.total > shown) parts.push('…（其余 ' + (files.total - shown) + ' 个未列出；总数以标题为准）');
  }
  parts.push('');
  parts.push('验收规则：');
  parts.push('- 只依据项目目录里的真实文件和可运行的证据判断，不要相信对方的自我声明。');
  parts.push('- 可以读取文件、列出目录、运行命令来验证。');
  parts.push('- 如果证据不足以下结论，判 FAIL 并说明缺什么。');
  parts.push('- 不要修改任何文件，你只做检查。');
  parts.push('');
  parts.push('最后必须单独一行给出结论，格式严格如下（二选一）：');
  parts.push('VERDICT: PASS');
  parts.push('VERDICT: FAIL: <一句话说明哪里没通过>');
  return parts.join('\n');
}

/**
 * Extract the reviewer verdict. Missing verdict => unverified, never a pass.
 *
 * The reviewer prompt itself contains the literal contract lines
 *   VERDICT: PASS
 *   VERDICT: FAIL: <一句话说明哪里没通过>
 * and models like to quote them back ("格式示例：…", "如 VERDICT: PASS 或 …").
 * A naive last-match scan therefore turns a real FAIL into a PASS. So:
 *   - only a standalone line counts (not one embedded in a sentence or paren)
 *   - template echoes are discarded: angle-bracket placeholders, ellipses, or
 *     a line introduced by 示例/例如/格式/如
 *   - among real candidates the last one wins (models conclude at the end)
 */
const VERDICT_LINE = /^VERDICT\s*[:：]\s*(PASS|FAIL)\b[ \t]*(?:[:：\-–—]?[ \t]*([^\n]*))?$/i;
const EXAMPLE_INTRO = /(示例|例如|比如|举例|格式|模板|e\.g\.|for example)\s*[:：]?\s*$/i;

function stripDecoration(line) {
  return String(line)
    .replace(/^[\s>]+/, '')
    .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^(`{1,3}|\*{1,3}|_{1,3})\s*/, '')   // ``` ** __ * _
    .replace(/\s*(`{1,3}|\*{1,3}|_{1,3})$/, '')
    .trim();
}

function looksLikeTemplate(match, line, prevLine) {
  const rest = (match[2] || '').trim();
  if (/<[^>]*>/.test(rest)) return true;          // <一句话说明哪里没通过>
  if (/(…|\.\.\.)/.test(rest)) return true;       // placeholder ellipsis
  if (/[<>]/.test(rest)) return true;
  if (EXAMPLE_INTRO.test(prevLine || '')) return true;
  // "如 VERDICT: PASS" / "例如 VERDICT: FAIL: 原因" on the same line.
  const before = line.slice(0, line.toUpperCase().indexOf('VERDICT')).trim();
  if (/(如|例如|比如|示例|格式)\s*[:：]?$/.test(before)) return true;
  return false;
}

function parseVerdict(text) {
  const lines = String(text || '').split(/\r?\n/).slice(-200);
  const candidates = [];
  for (let i = 0; i < lines.length; i++) {
    const line = stripDecoration(lines[i]);
    const m = line.match(VERDICT_LINE);
    if (!m) continue;
    let prevLine = '';
    for (let j = i - 1; j >= 0 && j >= i - 3; j--) {
      const p = stripDecoration(lines[j]);
      if (p) { prevLine = p; break; }
    }
    candidates.push({
      raw: i, m, line,
      template: looksLikeTemplate(m, line, prevLine),
      placeholder: /<[^>]*>|…|\.\.\./.test((m[2] || '')),
    });
  }
  // The contract itself is printed as a pair of adjacent lines:
  //   VERDICT: PASS
  //   VERDICT: FAIL: <一句话说明哪里没通过>
  // so a bare PASS sitting directly above a placeholder FAIL is part of the
  // quoted contract, not the reviewer's conclusion.
  for (let k = 1; k < candidates.length; k++) {
    const prev = candidates[k - 1];
    const cur = candidates[k];
    if (!cur.placeholder) continue;
    if (prev.raw >= cur.raw - 2 && !(prev.m[2] || '').trim()) prev.template = true;
  }
  const real = candidates.filter((c) => !c.template);
  if (!real.length) {
    if (candidates.length) {
      return { verdict: 'unverified', reason: '验收人只复述了结论格式，没有给出真实判断' };
    }
    return { verdict: 'unverified', reason: '验收人未给出 VERDICT 结论' };
  }
  // The text quotes the contract somewhere, and all that is left is a bare
  // "VERDICT: PASS" with no reason: most likely the model echoed the prompt
  // top-to-bottom instead of judging. Never let that read as an approval.
  const anyTemplate = candidates.some((c) => c.template);
  const allBarePass = real.every((c) => c.m[1].toUpperCase() === 'PASS' && !(c.m[2] || '').trim());
  if (anyTemplate && allBarePass) {
    return { verdict: 'unverified', reason: '回复里只有结论格式的复述，没有可确认的真实判断' };
  }
  const m = real[real.length - 1].m;
  const kind = m[1].toUpperCase();
  const reason = (m[2] || '').trim();
  if (kind === 'PASS') return { verdict: 'pass', reason: '' };
  return { verdict: 'fail', reason: reason || '验收未通过（未说明原因）' };
}

/** Every assistant the user @mentioned, in mention order. */
function parseMentions(assistants, text) {
  const src = String(text || '');
  const out = [];
  const re = /@([^\s@，,。.:：;；!！?？/\\()（）\[\]【】"'“”‘’]+)/g;
  let m;
  while ((m = re.exec(src))) {
    const at = m.index;
    const before = src.slice(0, at);

    // E-mail: `git@github.com`, `user@example.com` — a word character or
    // address punctuation immediately precedes the '@'.
    if (/[A-Za-z0-9._%+-]$/.test(before)) continue;

    // URL: `https://x.dev/@name`, `x.dev/@name`, `//host/@name` — the prefix
    // token must itself look like a host or scheme. A leading '/' with a plain
    // word before it (`@A/@B`) is a separator, not a URL.
    const prefix = (before.match(/\S*$/) || [''])[0];
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(prefix) || /^\/\//.test(prefix)) continue;
    const hostPath = prefix.replace(/^\/+/, '');
    if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?[/?#]/i.test(hostPath)) continue;

    const name = m[1].replace(/[，,。.:：;；!！?？]+$/, '');
    if (!name) continue;
    const low = name.toLowerCase();
    const hit = assistants.find((a) => a.name === name)
      || assistants.find((a) => a.name.toLowerCase() === low)
      || assistants.find((a) => a.name.toLowerCase().startsWith(low))
      || assistants.find((a) => a.name.includes(name));
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

function pickTarget(assistants, text, room) {
  const mentioned = parseMentions(assistants, text);
  if (mentioned.length) return mentioned[0];
  // The composer lets the user pin "who answers next" per room. An explicit
  // @mention still wins: typing @name is a more specific instruction than a
  // dropdown set earlier.
  const chosen = room && assistants.find((a) => a.id === room.targetAssistantId);
  if (chosen) return chosen;
  const lead = assistants.find((a) => a.role === 'lead');
  return lead || assistants[0] || null;
}

function ordered(assistants) {
  const lead = assistants.filter((a) => a.role === 'lead');
  const rest = assistants.filter((a) => a.role !== 'lead');
  return [...lead, ...rest];
}

/**
 * Model lists, resolved once per agent per short window.
 * `opencode models` takes about a second, which is fine once and wasteful on
 * every turn. The result must expire: the user may log in, install a CLI, or
 * add a model while the app is running with the same process. An empty answer
 * is never cached, otherwise one failed enumeration would leave every later
 * turn with no default and no fallback candidate until a restart.
 */
const MODEL_LIST_TTL = 5 * 60 * 1000;
const modelLists = new Map();
function modelList(agentId) {
  const hit = modelLists.get(agentId);
  if (hit && Date.now() - hit.ts < MODEL_LIST_TTL) return hit.list;
  let list = [];
  try {
    const a = agents.detect().find((x) => x.id === agentId);
    if (a && a.installed) list = agents.listModels(a);
  } catch (_) { /* leave empty; the turn will run with the CLI's own default */ }
  if (list.length) modelLists.set(agentId, { list, ts: Date.now() });
  else modelLists.delete(agentId);
  return list;
}

/**
 * Run one assistant turn, streaming into a persisted message.
 * `trackFiles` brackets the turn with a disk snapshot so the message carries
 * the change set that turn actually produced.
 */
async function runOne(ctx, assistant, prompt, opts) {
  const { state, room, store, emit, signal, settings } = ctx;
  // `ctx.workdir` is the room's isolated worktree when one is active. Every
  // read/write/snapshot in this turn must use the same directory, otherwise a
  // reviewer could inspect the user's checkout while the producer edited the
  // isolated one.
  const workdir = ctx.workdir || room.projectDir;
  // The per-turn label is an option, not part of the shared context: reading it
  // from ctx silently dropped every "接力 1/2" / "正在验收" progress event.
  const phaseLabel = opts.phaseLabel;
  const messageId = newId('msg');
  const message = {
    id: messageId,
    role: 'assistant',
    assistantId: assistant.id,
    name: assistant.name,
    text: '',
    ts: Date.now(),
    status: 'running',
    meta: { phase: opts.phase || 'producing' },
  };
  room.messages.push(message);
  // Persist the placeholder immediately. If the app is killed mid-turn, the
  // reload can then show an interrupted message instead of only the user's
  // half of the conversation.
  store.save();
  emit({
    type: 'assistant_start', messageId, assistantId: assistant.id,
    name: assistant.name, phase: opts.phase,
  });
  if (phaseLabel) emit({ type: 'phase', phase: opts.phase, text: phaseLabel });

  const before = opts.trackFiles
    ? (opts.beforeSnapshot != null ? opts.beforeSnapshot : diffs.snapshot(workdir))
    : null;

  const isApi = assistant.agentId === 'api';
  const provider = isApi
    ? (state.providers || []).find((p) => p.id === assistant.providerId)
    : null;

  // A model chosen in the composer for this room is an explicit user decision:
  // it outranks the assistant's saved default and is never auto-fallen-back.
  const roomModel = room && room.modelChoices && assistant.id
    ? String(room.modelChoices[assistant.id] || '')
    : '';
  // The assistant's saved model is a preference, not a pin. If it stops
  // working we may fall back — leaving the user with a one-line "exit code 1"
  // and no output would be worse than trying another installed model.
  const preferredModel = roomModel || assistant.model || '';

  // An assistant with no explicit model gets the best free one we can find —
  // not models[0]. The free tier rotates, and a dead entry used to surface as a
  // bare "退出码 1".
  const available = roomModel
    ? []
    : (isApi
      ? ((provider && provider.models) || [])
      : modelList(assistant.agentId));
  let model = preferredModel
    || (isApi
      ? ((provider && (provider.defaultModel || (provider.models || [])[0])) || '')
      : agents.pickModel(available, assistant.agentId));

  const emitTool = (ev) => {
    emit({ type: 'assistant_tool', messageId, name: ev.name, detail: ev.detail });
    // Permission visibility: every tool call an agent makes is recorded with
    // the approval policy that was in force for that run. During review the
    // tool layer forces read-only, so nothing there was auto-approved.
    const row = store.logPermission({
      roomId: room.id,
      assistantId: assistant.id,
      assistant: assistant.name,
      agent: assistant.agentId,
      tool: ev.name,
      detail: ev.detail || '',
      autoApprove: !!settings.autoApprove && opts.phase !== 'reviewing',
    });
    if (row) emit({ type: 'permission', entry: row });
  };

  const attempt = (m, useSession) => {
    if (isApi && !provider) {
      return Promise.resolve({
        ok: false,
        text: '',
        error: '这个助手绑定的「模型接入」已不存在。到设置里重新选择，或改用 CLI 智能体。',
        errorKind: 'config',
        ms: 0,
      });
    }
    if (isApi) {
      return providers.runTurn({
        provider,
        apiKey: ctx.apiKeyFor ? String(ctx.apiKeyFor(provider.id) || '') : '',
        model: m,
        prompt,
        attachments: Array.isArray(ctx.attachments) ? ctx.attachments : [],
        system: apiSystemPrompt({ assistant, phase: opts.phase }),
        cwd: workdir || process.cwd(),
        readOnly: opts.phase === 'reviewing',
        autoApprove: !!settings.autoApprove,
        timeoutSec: settings.timeoutSec,
        signal,
        onEvent: (ev) => {
          if (ev.type === 'delta') {
            message.text += ev.text;
            emit({ type: 'assistant_delta', messageId, text: ev.text });
          } else if (ev.type === 'tool') {
            emitTool(ev);
          } else if (ev.type === 'status') {
            emit({ type: 'assistant_status', messageId, text: ev.text });
          }
        },
      });
    }
    return runTurn({
      agent: assistant.agentId,
      binPath: assistant.binPath,
      cwd: workdir || process.cwd(),
      prompt,
      model: m,
      runTemplate: assistant.runTemplate,
      // A fallback starts fresh: resuming a session that the failed model just
      // choked on can replay the same failure, and mixes one model's history
      // into another model's run without saying so.
      //
      // A review turn never resumes a session either. dsh persists the
      // permission mode the session was created under, so a read-only review
      // session resumed later for a producing task stays read-only and the
      // assistant reports success while every write is denied. Fresh review
      // sessions also keep the verifier independent from its earlier verdict.
      sessionId: useSession === false || opts.phase === 'reviewing'
        ? undefined
        : (assistant.sessions && assistant.sessions[room.id]),
      autoApprove: !!settings.autoApprove,
      readOnly: opts.phase === 'reviewing',
      timeoutSec: settings.timeoutSec,
      signal,
      onEvent: (ev) => {
        if (ev.type === 'delta') {
          message.text += ev.text;
          emit({ type: 'assistant_delta', messageId, text: ev.text });
        } else if (ev.type === 'tool') {
          emitTool(ev);
        } else if (ev.type === 'status') {
          emit({ type: 'assistant_status', messageId, text: ev.text });
        }
      },
    });
  };

  let res = await attempt(model, true);

  // Bounded fallback, only when the user did not pin a model in the composer.
  // The room choice is the user's decision and is never overridden behind
  // their back; an assistant default is merely a preference and may fall back.
  // A stalled provider looks identical to a model error from here.
  //
  // WorkBuddy is the one adapter where a login failure can legitimately be
  // recovered without a browser: `custom-local:*` models use its in-app
  // providers and ignore the CLI's own login. It also advertises entries that
  // answer 404 for a given account, so it gets a few bounded candidates.
  // Every other adapter gets exactly one retry, because a 401 there means all
  // its models are unusable until the user signs in.
  const fallbackKinds = ['model', 'stall', 'quota'];
  if (assistant.agentId === 'workbuddy') fallbackKinds.push('auth', 'empty');
  const fallbackLimit = assistant.agentId === 'workbuddy' ? 3 : 1;
  const firstModel = model;
  let firstError = '';
  const triedModels = new Set();
  if (model) triedModels.add(model);
  for (let n = 0; n < fallbackLimit && !roomModel && !res.ok
    && fallbackKinds.indexOf(res.errorKind) !== -1; n++) {
    const alt = agents.nextModel(available, model, {
      freeFirst: res.errorKind === 'quota',
      agentId: assistant.agentId,
      exclude: Array.from(triedModels),
    });
    if (!alt || triedModels.has(alt)) break;
    if (!firstError) firstError = res.error;
    message.text = '';
    // The renderer already painted the failed model's partial output; tell it to
    // clear that bubble before the replacement model starts streaming.
    emit({ type: 'assistant_reset', messageId });
    emit({
      type: 'phase', phase: opts.phase || 'producing',
      text: (res.errorKind === 'stall' ? '模型 ' + model + ' 无响应，改用 ' + alt + ' 重试'
        : (res.errorKind === 'quota' ? '模型 ' + model + ' 免费额度已用完，改用 ' + alt + ' 重试'
          : (res.errorKind === 'auth' ? '模型 ' + model + ' 需要登录，改用已配置的 ' + alt + ' 重试'
            : '模型 ' + model + ' 报错，改用 ' + alt + ' 重试'))),
    });
    triedModels.add(alt);
    res = await attempt(alt, false);
    model = alt;
  }
  if (firstError) {
    message.meta.modelFallback = {
      from: firstModel, to: model, firstError: firstError,
      attempts: Math.max(0, triedModels.size - 1),
    };
  }

  message.text = res.text || message.text;
  // A login notice printed on stdout is an error, not an assistant answer.
  // Keep it out of the bubble; the failure footer carries the actionable text.
  // Partial output from a stall/timeout is still kept.
  if (!res.ok && (res.errorKind === 'auth' || res.errorKind === 'empty')) message.text = '';
  const aborted = !!(signal && signal.aborted);
  message.status = aborted ? 'cancelled' : (res.ok ? 'ok' : 'error');
  message.meta.ms = res.ms;
  message.meta.usage = res.usage;
  message.meta.error = res.error || '';
  // Keep the kind, not just the sentence: callers (self-test, UI) need to tell
  // "the provider refused" apart from "this build is broken" without parsing
  // Chinese prose.
  if (res.errorKind) message.meta.errorKind = res.errorKind;
  message.meta.autoApprove = !!settings.autoApprove;
  // Record the model that actually ran, for CLI agents too — the composer
  // switcher and the transcript badge must reflect the real choice instead of
  // silently showing the agent default.
  if (model) {
    message.meta.model = model;
    message.meta.modelSource = roomModel ? 'room' : (assistant.model ? 'assistant' : 'auto');
  }
  if (res.stderr && !res.ok) message.meta.stderr = res.stderr.slice(-1500);
  if (isApi) {
    message.meta.provider = provider
      ? { id: provider.id, name: provider.name, preset: provider.preset, dialect: provider.dialect }
      : { id: assistant.providerId || '', name: '（已删除）', preset: '', dialect: '' };
    if (res.warning) message.meta.warning = res.warning;
    if (!res.ok && !message.meta.error) {
      message.meta.error = '模型没有返回内容。';
    }
  }

  // Only writable turns own the room's session id. A review session was born
  // in the read-only sandbox; storing it would make the next producing turn
  // resume a session whose writes are permanently denied.
  if (res.sessionId && opts.phase !== 'reviewing') {
    assistant.sessions = assistant.sessions || {};
    assistant.sessions[room.id] = res.sessionId;
  }

  if (before) {
    const after = diffs.snapshot(workdir);
    message.meta.files = diffs.compare(before, after);
    if (typeof opts.onSnapshot === 'function') opts.onSnapshot(after);
  }

  store.save();
  emit({ type: 'assistant_end', messageId, message });
  return { message, result: res };
}

/** Persist a delivery record as a system message so it survives a restart. */
function recordDelivery(ctx, payload) {
  const { room, store, emit } = ctx;
  const msg = {
    id: newId('dlv'),
    role: 'system',
    kind: 'delivery',
    ts: Date.now(),
    text: '',
    meta: Object.assign({ status: 'pending' }, payload),
  };
  room.messages.push(msg);
  store.save();
  emit({ type: 'delivery', message: msg });
  return msg;
}

async function orchestrate(baseCtx) {
  // Events are consumed by a renderer that may be showing a different room
  // (or may have reloaded mid-run). Tag them at the source; the renderer must
  // never have to guess which room a message belongs to.
  const roomId = baseCtx.room && baseCtx.room.id;
  const rawEmit = baseCtx.emit;
  const ctx = Object.assign({}, baseCtx, {
    emit: (ev) => rawEmit(Object.assign({ roomId }, ev)),
  });
  const { mode, userText, state, room, store, emit, settings } = ctx;
  const assistants = (state.assistants || []).filter((a) => a.agentId);
  if (!assistants.length) {
    emit({ type: 'error', text: '还没有助手。先在左侧「+ 新建助手」里添加一个。' });
    return { ok: false };
  }
  if (!room.projectDir) {
    emit({ type: 'error', text: '还没绑定项目目录。先选一个目录，智能体会在那里改文件。' });
    return { ok: false };
  }

  emit({ type: 'phase', phase: 'start', text: '开始处理' });
  // The isolated worktree, when present, is the single working directory for
  // this whole turn. The original checkout is only touched by an explicit
  // "apply" action from the worktree pane.
  const workdir = ctx.workdir || room.projectDir;
  // One baseline, then each producing turn hands its post-turn snapshot back.
  // Re-scanning the whole project once per leg and once more at the end made
  // long relays O(2N) stat calls for no extra information.
  let currentSnapshot = diffs.snapshot(workdir);
  const runBefore = currentSnapshot;
  const onSnapshot = (snap) => { currentSnapshot = snap; };
  // Structured project memory is selected once for the whole user turn and
  // shared by every role that sees it (producer, each relay leg, reviewer).
  // Building it per role used to bump each item's useCount two or three times
  // for one request; the selection itself is deterministic for the same query.
  const sharedMemory = settings && settings.injectMemory
    ? memoryBlock(state, room, userText, settings)
    : '';

  const finish = (extra) => {
    const runAfter = currentSnapshot;
    const files = diffs.compare(runBefore, runAfter);
    const completed = !(extra && extra.ok === false);
    const error = (extra && extra.error) || '';
    const verdict = (extra && extra.verdict) || null;
    const recovered = (extra && extra.recovered) || null;

    // A build-review run has a verdict even when no file changed (for example
    // the reviewer crashed and the honest record is `unverified`). That card is
    // the audit trail; dropping it leaves the user with a result they cannot
    // refer back to. Single/relay only need a card when something changed.
    const wantsRecord = mode === 'build-review' || files.total > 0;
    let dlv = null;
    if (wantsRecord) {
      dlv = recordDelivery(ctx, {
        files,
        ok: completed,
        error,
        producerName: (extra && extra.producerName) || '',
        reviewerName: (extra && extra.reviewerName) || '',
        verdict,
        attempts: (extra && extra.attempts) || 1,
        reviewerFiles: (extra && extra.reviewerFiles) || null,
        recovered,
        mode,
        userText: clip(userText, 400),
      });
    }

    // MemoraX-style writeback: a verified pass, or a completed single/relay
    // that really changed files, becomes a *pending* candidate. It is never
    // activated automatically — the user confirms it in the memory pane.
    if (settings.memoryCandidates !== false && completed) {
      const verified = mode === 'build-review' && verdict && verdict.verdict === 'pass';
      const worked = (mode === 'single' || mode === 'relay') && files.total > 0;
      if (verified || worked) {
        const cand = memory.candidateFromTurn({
          room,
          userText,
          assistantName: (extra && extra.producerName) || '',
          mode,
          verdict,
          files,
          deliveryId: dlv ? dlv.id : '',
        });
        if (cand) {
          const added = memory.addItem(room.memory, cand, { roomId: room.id });
          if (added.ok) {
            if (!added.duplicate) memory.pruneCandidates(room.memory, 30);
            store.save();
            emit({
              type: 'memory_candidate',
              roomId: room.id,
              item: memory.publicView(added.item),
              duplicate: !!added.duplicate,
            });
          }
        }
      }
    }

    return { ok: completed, error, files, deliveryId: dlv && dlv.id, verdict, recovered };
  };

  if (mode === 'single') {
    const target = pickTarget(assistants, userText, room) || assistants[0];
    // The previous speaker may be a different assistant. Carry its measured
    // result forward instead of making this one rediscover the whole room.
    const handoff = handoffBlock({ assistant: target, room, userText });
    const prompt = buildProducerPrompt({ assistant: target, state, room, userText, settings, handoff, attachments: ctx.attachments, hindsightBlock: ctx.hindsightBlock, workdir, annotationBlock: ctx.annotationBlock, memoryText: sharedMemory });
    const ran = await runOne(ctx, target, prompt, {
      trackFiles: true, beforeSnapshot: currentSnapshot, onSnapshot,
      phase: 'producing', phaseLabel: target.name + ' 正在处理',
    });
    if (ctx.signal && ctx.signal.aborted) {
      return finish({ ok: false, error: '已停止。', producerName: target.name });
    }
    if (!ran.result.ok) {
      const why = ran.result.error
        || (ran.message.meta && ran.message.meta.error)
        || '助手没有成功完成。';
      // The failed assistant message (emitted by runOne as `assistant_end`)
      // already carries this error in its bubble and survives a restart.
      // A second transient bubble would duplicate it.
      return finish({ ok: false, error: why, producerName: target.name });
    }
    return finish({ producerName: target.name });
  }

  if (mode === 'relay') {
    const mentioned = parseMentions(assistants, userText);
    const list = (mentioned.length ? mentioned : ordered(assistants)).slice(0, MAX_RELAY);
    let producerName = '';
    let lastText = '';
    let lastFiles = null;
    let lastFailure = '';
    let lastProcessedOk = true;
    let consecutiveFailures = 0;
    let processed = 0;
    const failures = [];
    let trailing = [];
    let recovered = [];
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const handoff = i === 0
        ? handoffBlock({ assistant: a, room, userText })
        : handoffBlock({
          assistant: a,
          room,
          producerName: list[i - 1].name,
          producerText: lastText,
          files: lastFiles,
          failure: lastFailure,
          userText,
        });
      const prompt = buildProducerPrompt({ assistant: a, state, room, userText, settings, handoff, attachments: ctx.attachments, hindsightBlock: ctx.hindsightBlock, workdir, annotationBlock: ctx.annotationBlock, memoryText: sharedMemory }) +
        '\n\n（这是接力中的第 ' + (i + 1) + '/' + list.length + ' 棒：' +
        (lastFailure
          ? '上一棒失败了，请先核对项目里的真实状态，再接手完成剩余工作。'
          : (i === 0 ? '请先完成你负责的部分。' : '前面的队友已经做了部分工作，请在他的结果上继续，不要推倒重来。')) + '）';
      const ran = await runOne(ctx, a, prompt, {
        // Every leg is measured. The old version only snapshotted the last
        // leg, so the handoff packet for the next assistant was blind and the
        // per-leg cards were missing.
        trackFiles: true, beforeSnapshot: currentSnapshot, onSnapshot,
        phase: 'producing',
        phaseLabel: '接力 ' + (i + 1) + '/' + list.length + '：' + a.name,
      });
      processed += 1;
      lastText = ran.message.text;
      lastFiles = ran.message.meta.files;
      if (ctx.signal && ctx.signal.aborted) {
        const stopped = { index: i, name: a.name, error: '已停止。' };
        failures.push(stopped);
        trailing.push(stopped);
        producerName = producerName ? producerName + ' → ' + a.name + '（失败）' : a.name + '（失败）';
        lastFailure = '已停止。';
        lastProcessedOk = false;
        break;
      }
      if (!ran.result.ok) {
        const error = ran.result.error
          || (ran.message.meta && ran.message.meta.error)
          || '接力未完成。';
        const record = { index: i, name: a.name, error };
        failures.push(record);
        trailing.push(record);
        producerName = producerName ? producerName + ' → ' + a.name + '（失败）' : a.name + '（失败）';
        // The failed leg's own bubble carries its error; the next assistant
        // gets an explicit "this leg failed, verify the project first" packet
        // instead of an empty success handoff. Two consecutive failures mean
        // the chain is not making progress, so stop rather than burn the rest.
        lastFailure = error;
        lastText = '';
        lastProcessedOk = false;
        consecutiveFailures += 1;
        if (consecutiveFailures >= 2) break;
        continue;
      }
      if (trailing.length) recovered = recovered.concat(trailing);
      trailing = [];
      consecutiveFailures = 0;
      lastFailure = '';
      lastProcessedOk = true;
      producerName = producerName ? producerName + ' → ' + a.name : a.name;
    }
    if (!lastProcessedOk) {
      const detail = trailing.map((f) =>
        '第 ' + (f.index + 1) + ' 棒（' + f.name + '）：' + f.error).join('；');
      return finish({
        ok: false,
        error: detail,
        producerName,
        attempts: processed,
        recovered: recovered.length ? recovered : null,
      });
    }
    return finish({
      producerName,
      attempts: processed,
      recovered: failures.length ? failures : null,
    });
  }

  if (mode === 'build-review') {
    const producer = assistants.find((a) => a.role === 'producer') || assistants[0];
    const reviewer = assistants.find((a) => a.role === 'reviewer' && a.id !== producer.id)
      || assistants.find((a) => a.id !== producer.id);
    if (!reviewer) {
      emit({ type: 'error', text: '「制作 + 验收」至少需要两个助手：一个制作，一个独立验收。' });
      return { ok: false };
    }

    let attempt = 0;
    let feedback = '';
    let lastProducerText = '';
    let lastFiles = null;
    let reviewerFiles = null;
    let verdict = null;
    let producerError = '';
    let cancelled = false;

    while (attempt <= MAX_REVIEW_RETRY) {
      const pPrompt = buildProducerPrompt({
        assistant: producer, state, room, userText, settings, feedback, attachments: ctx.attachments,
        hindsightBlock: ctx.hindsightBlock, workdir, annotationBlock: ctx.annotationBlock,
        memoryText: sharedMemory,
      });
      const produced = await runOne(ctx, producer, pPrompt, {
        trackFiles: true, beforeSnapshot: currentSnapshot, onSnapshot,
        phase: 'producing',
        phaseLabel: producer.name + (attempt ? ' 正在返工' : ' 正在制作'),
      });
      lastProducerText = produced.message.text;
      lastFiles = produced.message.meta.files;
      // A stop is not a success. Leaving producerError empty here used to make
      // finish() record ok:true (and propose a memory candidate) for a turn
      // the user had just cancelled, unlike single/relay which record failure.
      if (ctx.signal && ctx.signal.aborted) {
        cancelled = true;
        verdict = { verdict: 'unverified', reason: '本轮已停止，未进行独立验收。' };
        break;
      }

      // A failed producer produced no evidence. Sending the reviewer after it
      // would let an empty diff be stamped PASS; stop and record the truth.
      if (!produced.result.ok) {
        producerError = (produced.result && produced.result.error)
          || (produced.message.meta && produced.message.meta.error)
          || '制作方没有成功完成。';
        verdict = {
          verdict: 'unverified',
          reason: '制作方未完成：' + producerError + '。已跳过验收，没有据此判定通过。',
        };
        emit({ type: 'phase', phase: 'done', text: '制作未完成，已跳过验收' });
        break;
      }

      const reviewBefore = currentSnapshot;
      const rPrompt = buildReviewerPrompt({
        reviewer, state, room, userText,
        producerName: producer.name,
        producerText: lastProducerText,
        files: lastFiles,
        attachments: ctx.attachments,
        hindsightBlock: ctx.hindsightBlock,
        workdir,
        annotationBlock: ctx.annotationBlock,
        settings,
        memoryText: sharedMemory,
      });
      const reviewed = await runOne(ctx, reviewer, rPrompt, {
        trackFiles: false,
        phase: 'reviewing',
        phaseLabel: reviewer.name + ' 正在独立验收',
      });
      // Read-only is enforced in the tool layer, but verify it at the boundary
      // too: a verdict produced while changing the project is not independent.
      const reviewAfter = diffs.snapshot(workdir);
      currentSnapshot = reviewAfter;
      reviewerFiles = diffs.compare(reviewBefore, reviewAfter);
      if (ctx.signal && ctx.signal.aborted) {
        cancelled = true;
        verdict = { verdict: 'unverified', reason: '验收已停止，未产出结论。' };
        reviewed.message.meta.verdict = verdict;
        store.save();
        emit({ type: 'verdict', messageId: reviewed.message.id, verdict });
        break;
      }

      if (!reviewed.result.ok) {
        const why = (reviewed.result && reviewed.result.error)
          || (reviewed.message.meta && reviewed.message.meta.error)
          || '验收方没有成功完成。';
        verdict = { verdict: 'unverified', reason: '验收未完成：' + why + '。没有据此要求返工，请人工确认或重试。' };
      } else if (reviewerFiles.total) {
        verdict = {
          verdict: 'unverified',
          reason: '验收阶段对项目文件产生了 ' + reviewerFiles.total +
            ' 处改动，无法作为独立验收结论，请人工核对后重试。',
        };
      } else {
        verdict = parseVerdict(reviewed.message.text);
      }
      reviewed.message.meta.verdict = verdict;
      store.save();
      emit({ type: 'verdict', messageId: reviewed.message.id, verdict });

      if (verdict.verdict === 'pass') break;
      if (reviewerFiles.total) {
        emit({ type: 'phase', phase: 'done', text: '验收阶段改动了项目，结论按未确认记录' });
        break;
      }

      // Only an explicit FAIL earns a rework. `unverified` means the reviewer
      // crashed, timed out, or ignored the verdict contract — resending the
      // producer to work on that evidence burns a full turn for no signal, and
      // would make the delivery card read as if the work had been rejected on
      // its merits. Record the inconclusive review honestly and stop.
      if (verdict.verdict !== 'fail') {
        const why = (reviewed.message.meta && reviewed.message.meta.error)
          || verdict.reason || '验收人没有产出结论';
        const note = {
          verdict: 'unverified',
          reason: '验收未完成：' + why + '。没有据此要求返工，请人工确认或重试。',
        };
        verdict = note;
        reviewed.message.meta.verdict = note;
        emit({ type: 'verdict', messageId: reviewed.message.id, verdict: note });
        emit({ type: 'phase', phase: 'done', text: '验收未完成，已如实记录（未返工）' });
        break;
      }

      if (attempt === MAX_REVIEW_RETRY) break;
      feedback = verdict.reason || '验收未通过';
      attempt++;
      emit({ type: 'phase', phase: 'retry', text: '验收未通过，返工一次：' + feedback });
    }

    if (cancelled) {
      emit({ type: 'phase', phase: 'done', text: '已停止' });
      return finish({
        ok: false,
        error: '已停止。',
        producerName: producer.name,
        reviewerName: reviewer.name,
        verdict,
        reviewerFiles,
        attempts: attempt + 1,
      });
    }
    emit({ type: 'phase', phase: 'done', text: '本轮结束' });
    return finish({
      ok: !producerError,
      error: producerError,
      producerName: producer.name,
      reviewerName: reviewer.name,
      verdict,
      reviewerFiles,
      attempts: attempt + 1,
    });
  }

  emit({ type: 'error', text: '未知模式: ' + mode });
  return { ok: false };
}

module.exports = {
  orchestrate, parseVerdict, buildProducerPrompt, buildReviewerPrompt, handoffBlock,
  pickTarget, parseMentions, ordered, apiSystemPrompt,
};
