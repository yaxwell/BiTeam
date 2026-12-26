'use strict';

/* ------------------------------------------------------------------ helpers */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function inlineMd(s) {
  return escapeHtml(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
}

/** Small line-based markdown renderer. Escapes first, so no HTML injection. */
function renderMd(src) {
  const lines = String(src || '').split('\n');
  const out = [];
  let code = null;
  let list = null;
  let para = [];

  const flushPara = () => {
    if (!para.length) return;
    out.push('<p>' + inlineMd(para.join('\n')).replace(/\n/g, '<br>') + '</p>');
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    out.push('<ul>' + list.map((t) => '<li>' + inlineMd(t) + '</li>').join('') + '</ul>');
    list = null;
  };
  const flushCode = () => {
    if (code === null) return;
    out.push('<pre><code>' + escapeHtml(code) + '</code></pre>');
    code = null;
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (code === null) { flushPara(); flushList(); code = ''; }
      else flushCode();
      continue;
    }
    if (code !== null) { code += (code ? '\n' : '') + line; continue; }
    if (!line.trim()) { flushPara(); flushList(); continue; }

    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) { flushPara(); (list = list || []).push(li[1]); continue; }

    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      flushPara(); flushList();
      const n = h[1].length;
      out.push('<h' + n + '>' + inlineMd(h[2]) + '</h' + n + '>');
      continue;
    }

    flushList();
    para.push(line);
  }
  flushPara(); flushList(); flushCode();
  return out.join('');
}

const fmtTime = (ts) => new Date(ts || Date.now())
  .toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

const fmtDay = (ts) => new Date(ts || Date.now())
  .toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });

const fmtBytes = (n) => {
  if (!n && n !== 0) return '';
  if (Math.abs(n) < 1024) return n + 'B';
  if (Math.abs(n) < 1024 * 1024) return (n / 1024).toFixed(1) + 'K';
  return (n / 1024 / 1024).toFixed(1) + 'M';
};

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/* ---------------------------------------------------------------- attachments */
// A pasted screenshot is commonly 1–5 MB and a PDF can be larger. These caps
// keep one IPC message bounded; the main process re-checks every byte count.
const ATTACH_LIMIT = { files: 8, each: 25 * 1024 * 1024, total: 48 * 1024 * 1024 };
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']);

function attachmentKind(name, mime) {
  const m = String(mime || '').toLowerCase();
  const n = String(name || '');
  if (IMAGE_MIME.has(m)) return 'image';
  if (m === 'application/pdf' || /\.pdf$/i.test(n)) return 'pdf';
  if (/^text\//i.test(m)) return 'text';
  if (/\.(md|markdown|txt|json|jsonl|ndjson|js|mjs|cjs|ts|tsx|jsx|css|scss|less|html?|xml|yml|yaml|toml|ini|conf|csv|tsv|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|cs|php|lua|sh|zsh|bash|sql|log|diff|patch)$/i.test(n)) return 'text';
  if (/\.(png|jpe?g|webp|gif|bmp|tiff?|heic)$/i.test(n)) return 'image';
  return 'file';
}

function attachmentIcon(kind) {
  return kind === 'image' ? '图' : kind === 'pdf' ? 'PDF' : kind === 'text' ? '文' : '件';
}

function readDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(fr.error || new Error('读取失败'));
    fr.readAsDataURL(file);
  });
}

let attachSeq = 0;

function draftTotalSize() {
  return S.draftAttachments.reduce((n, x) => n + (x.size || 0), 0);
}

function renderDraftAttachments() {
  const strip = $('#attachStrip');
  if (!strip) return;
  const list = S.draftAttachments;
  strip.hidden = !list.length;
  if (!list.length) { strip.innerHTML = ''; return; }
  strip.innerHTML = list.map((x) => {
    const thumb = x.kind === 'image'
      ? (x.preview
        ? `<img class="attach-thumb" src="${escapeHtml(x.preview)}" alt="">`
        : '<span class="attach-thumb attach-thumb-wait">图</span>')
      : `<span class="attach-thumb attach-thumb-kind">${escapeHtml(attachmentIcon(x.kind))}</span>`;
    return `<span class="attach-chip" title="${escapeHtml(x.name)} · ${escapeHtml(x.mime || '未知类型')} · ${fmtBytes(x.size)}">`
      + thumb
      + `<span class="attach-name">${escapeHtml(x.name)}</span>`
      + `<span class="attach-size">${fmtBytes(x.size)}</span>`
      + `<button class="attach-x" data-id="${escapeHtml(x.id)}" title="移除这个附件">×</button>`
      + '</span>';
  }).join('');
}

function addDraftFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const rejected = [];
  let added = 0;
  for (const f of files) {
    if (!f || typeof f.size !== 'number') continue;
    const label = String(f.name || '粘贴的文件');
    if (S.draftAttachments.length >= ATTACH_LIMIT.files) { rejected.push(`${label}：最多 ${ATTACH_LIMIT.files} 个附件`); continue; }
    if (!f.size) { rejected.push(`${label}：空文件`); continue; }
    if (f.size > ATTACH_LIMIT.each) { rejected.push(`${label}：超过单个 ${fmtBytes(ATTACH_LIMIT.each)} 上限`); continue; }
    if (draftTotalSize() + f.size > ATTACH_LIMIT.total) { rejected.push(`${label}：附件合计超过 ${fmtBytes(ATTACH_LIMIT.total)} 上限`); continue; }
    const name = label;
    const kind = attachmentKind(name, f.type);
    const item = {
      id: 'att_' + (++attachSeq) + '_' + Date.now().toString(36),
      file: f, name, mime: String(f.type || ''), size: f.size, kind, preview: '',
    };
    S.draftAttachments.push(item);
    added++;
    if (kind === 'image') {
      readDataUrl(f)
        .then((url) => { item.preview = url; renderDraftAttachments(); })
        .catch(() => {});
    }
  }
  renderDraftAttachments();
  if (rejected.length) toast(rejected[0]);
  else if (added) toast(`已添加 ${added} 个附件，发送时才写入项目`);
}

function clearDraftAttachments() {
  S.draftAttachments = [];
  renderDraftAttachments();
}

async function draftAttachmentPayload(list) {
  const out = [];
  // Callers pass a snapshot. Reading the live draft array after an await would
  // send whatever the user attached to the *next* room after switching.
  for (const x of (list || S.draftAttachments)) {
    // File.arrayBuffer() is the only way to cross contextIsolation without
    // giving the renderer fs access; main re-validates everything it receives.
    const data = await x.file.arrayBuffer();
    out.push({ name: x.name, mime: x.mime, size: x.size, data });
  }
  return out;
}

/* -------------------------------------------------------------------- state */
const S = {
  info: null,
  agents: [],
  models: [],
  state: null,
  mode: 'single',
  // Rooms the main process is actually running right now. This replaces a
  // single global `busy` flag: two rooms may run in parallel, and switching
  // rooms must not pretend the other one finished.
  runningRooms: new Set(),
  phaseByRoom: new Map(),
  // Chat <-> terminal view and the last scroll position per room.
  view: 'chat',
  scrollByRoom: new Map(),
  pendingScroll: null,
  terminals: new Map(), // roomId -> {text, seq, running, ...}
  terminalHistory: [],
  terminalHistIndex: -1,
  // Isolated worktree pane: per-room diff/annotations and the line being noted.
  worktree: {
    roomId: '', info: null, diff: null, loading: false, diffLoading: false,
    error: '', note: '', busyAction: '', annotate: null, editing: '',
    collapsed: new Set(),
  },
  inbox: { open: false },
  streaming: new Map(), // messageId -> {el, text, tools}
  stick: true,
  expanded: new Set(),  // delivery ids whose file list is expanded
  memScope: 'room',
  memKind: 'note',
  memSearch: '',
  memEditing: '',
  treeRel: '',
  currentFile: '',
  editingAssistant: null,
  editingRoom: null,
  confirmAction: null,
  mention: { open: false, items: [], index: 0, start: -1 },
  ctx: {
    sources: null, source: '', sessions: [], loading: false, sourcesLoading: false, actionBusy: false,
    error: '', sourcesError: '', note: '', requestSeq: 0,
  },
  presets: null,
  secureStorage: null,
  editingProvider: null,
  providerModelsDraft: [],
  // Bumped whenever the assistant form's model source changes. A slow
  // `opencode models` / WorkBuddy `--help` reply must never paint its list over
  // the provider the user selected afterwards.
  assistantModelsSeq: 0,
  // Same rule for the provider editor: an in-flight GET /models belongs to the
  // preset/base URL that was on screen when the button was clicked.
  providerModelsSeq: 0,
  // File preview: a slow read must not paint over a newer selection, and the
  // "open / reveal" buttons follow the file that is actually on screen.
  previewSeq: 0,
  // Install dialog: while a child process is running the dialog cannot be
  // closed and the cancel button is the only exit.
  installBusy: false,
  // Composer model picker: per-CLI discovery is async and cached; the result is
  // only ever "what the CLI actually printed", never a guessed list.
  composer: { models: {}, modelsSeq: 0, saveSeq: 0, customMode: false },
  // Draft attachments belong to the composer, not to the room yet. They are
  // copied into the project by the main process only when Send is pressed.
  draftAttachments: [],
  // Data URLs of sent image attachments, keyed by project-relative path, so a
  // re-render does not re-read the same file through IPC.
  attachPreview: {},
  // One-click login dialog. Events from the main process own this object; the
  // dialog never invents a status the backend did not report.
  login: {
    agentId: '', info: null, busy: false, state: '', message: '',
    url: '', code: '', methods: [], log: [], refreshedFor: '',
  },
  // Hindsight long-term memory. `connection` is the sanitized view the main
  // process returns; `status` is only ever set from a real test/turn — a saved
  // config is "未测试", never "已连接" until the service answered.
  hindsight: {
    connection: null, status: 'unknown', message: '', ms: 0,
    // Per-room activity: with several rooms running at once a global slot let
    // one room's write result paint the other room's status line.
    lastByRoom: {}, lastRecall: null, lastRetain: null, testedSig: '',
  },
  // Usability layer: panel layout, palette, filters and modal focus.
  layout: { sideCollapsed: false, rightCollapsed: false },
  roomFilter: '',
  palette: { items: [], index: 0, open: false },
  settingsSection: 'general',
  lastFocus: null,
  modalFocus: {},
};

const room = () => {
  const rooms = S.state.rooms || [];
  return rooms.find((r) => r.id === S.state.activeRoomId) || rooms[0] || null;
};
const assistants = () => S.state.assistants || [];
const agentOf = (id) => S.agents.find((a) => a.id === id) || null;
const providers = () => S.state.providers || [];
const providerOf = (id) => providers().find((p) => p.id === id) || null;
const colorOf = (a) => (a && a.color) || '#FF6A00';
const roomMessages = () => (room() && room().messages) || [];

/** Is this room genuinely running? Only the main process knows for sure. */
const roomRunning = (id) => !!id && S.runningRooms.has(String(id));
const anyRunning = () => S.runningRooms.size > 0;

/**
 * Reflect the running set in the composer, room list and inbox badge. The
 * send/stop controls belong to the visible room only; destructive global
 * actions use `anyRunning()` instead.
 */
function applyRunUi() {
  if (!$('#sendBtn')) return;
  const r = room();
  const running = !!r && roomRunning(r.id);
  const send = $('#sendBtn');
  const stop = $('#stopBtn');
  if (send) send.disabled = running;
  if (stop) {
    stop.hidden = !running;
    stop.title = running ? '停止「' + (r.name || '当前群聊') + '」；其他群聊继续运行' : '';
  }
  const phase = running ? (S.phaseByRoom.get(String(r.id)) || '正在运行…') : '';
  const bar = $('#phaseBar');
  if (bar) {
    bar.hidden = !phase;
    if (phase) $('#phaseText').textContent = phase;
  }
  renderComposer();
  renderRooms();
  renderInboxBadge();
}

/**
 * Mark one room running/stopped. Called from the main process's own events and
 * from a "run claimed" marker in send(); `idle` is authoritative for stopping.
 */
function setRoomRunning(id, on) {
  const key = String(id || '');
  if (!key) return;
  if (on) S.runningRooms.add(key);
  else {
    S.runningRooms.delete(key);
    S.phaseByRoom.delete(key);
  }
  applyRunUi();
  if (S.view === 'terminal') syncTerminalUi();
}

/** Re-read the authoritative running set (boot, room switch, after send). */
async function resyncRuns() {
  if (!window.api || !window.api.runningRooms) return;
  try {
    const res = await window.api.runningRooms();
    if (!res || !res.ok || !Array.isArray(res.rooms)) return;
    S.runningRooms = new Set(res.rooms.map(String));
    for (const id of Array.from(S.phaseByRoom.keys())) {
      if (!S.runningRooms.has(id)) S.phaseByRoom.delete(id);
    }
    applyRunUi();
  } catch (_) { /* resync is best-effort and never blocks the UI */ }
}

/** The assistant a plain (non-@mentioned) message goes to, same rule as main. */
const composerAssistant = () => {
  const r = room();
  if (!r) return null;
  const list = assistants();
  return list.find((a) => a.id === r.targetAssistantId)
    || list.find((a) => a.role === 'lead')
    || list[0] || null;
};

/** The room-level model pin for this assistant ('' = follow its default). */
const roomModelFor = (a) => {
  const r = room();
  if (!r || !a || !r.modelChoices) return '';
  return String(r.modelChoices[a.id] || '');
};

const ROLE_LABEL = { lead: '牵头', producer: '制作', reviewer: '验收', member: '成员' };
const SUPPORT_CLASS = { verified: 'verified', direct: 'preset', guidance: 'guidance' };
const VERDICT_LABEL = { pass: '验收通过', fail: '验收未通过', unverified: '未给出结论' };
const STATUS_LABEL = { pending: '待核对', accepted: '已确认', rejected: '已退回' };

/* -------------------------------------------------------------------- theme */
function applyTheme(theme, persist) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('biteam.theme', next); } catch (_) { /* private mode */ }
  if (S.state) S.state.theme = next;
  $$('#themeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.theme === next));
  const btn = $('#themeBtn');
  if (btn) {
    btn.classList.toggle('active', next === 'light');
    btn.title = next === 'light' ? '当前：淡白 — 点击切回橙黑' : '当前：橙黑 — 点击切换淡白';
  }
  if (persist) window.api.setTheme(next).catch(() => {});
}

function toggleTheme() {
  const now = document.documentElement.getAttribute('data-theme');
  applyTheme(now === 'light' ? 'dark' : 'light', true);
}

/* ------------------------------------------------------- usability helpers */
function isMacPlatform() {
  return (S.info && S.info.platform === 'darwin') || /Mac/i.test(navigator.platform || '');
}

function isEditableTarget(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
}

function baseName(dir) {
  const parts = String(dir || '').split(/[/\\]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(dir || '');
}

/** Keep collapsible panels and the palette key in one place. */
function loadLayout() {
  try {
    const raw = localStorage.getItem('biteam.layout');
    if (!raw) return;
    const v = JSON.parse(raw);
    S.layout.sideCollapsed = !!v.sideCollapsed;
    S.layout.rightCollapsed = !!v.rightCollapsed;
  } catch (_) { /* a corrupt layout value must never block boot */ }
}

function saveLayout() {
  try { localStorage.setItem('biteam.layout', JSON.stringify(S.layout)); } catch (_) { /* private mode */ }
}

function applyLayout() {
  const shell = $('#shell');
  if (!shell) return;
  shell.classList.toggle('side-collapsed', !!S.layout.sideCollapsed);
  shell.classList.toggle('right-collapsed', !!S.layout.rightCollapsed);
  const sideBtn = $('#sideToggle');
  if (sideBtn) {
    sideBtn.classList.toggle('active', !S.layout.sideCollapsed);
    sideBtn.setAttribute('aria-pressed', String(!S.layout.sideCollapsed));
    sideBtn.title = (S.layout.sideCollapsed ? '展开' : '折叠') + '左侧栏（⌘/Ctrl + \\）';
  }
  const rightBtn = $('#rightToggle');
  if (rightBtn) {
    rightBtn.classList.toggle('active', !S.layout.rightCollapsed);
    rightBtn.setAttribute('aria-pressed', String(!S.layout.rightCollapsed));
    rightBtn.title = (S.layout.rightCollapsed ? '展开' : '折叠') + '右侧面板（⌘/Ctrl + Shift + B）';
  }
  updateJumpLatest();
}

function togglePanel(which) {
  if (which === 'side') S.layout.sideCollapsed = !S.layout.sideCollapsed;
  else if (which === 'right') S.layout.rightCollapsed = !S.layout.rightCollapsed;
  else return;
  saveLayout();
  applyLayout();
  const label = which === 'side' ? '左侧栏' : '右侧面板';
  toast(S.layout[which === 'side' ? 'sideCollapsed' : 'rightCollapsed'] ? label + '已折叠' : label + '已展开');
}

function updateJumpLatest() {
  const btn = $('#jumpLatest');
  const box = $('#messages');
  if (!btn) return;
  const canScroll = box && box.offsetParent && box.scrollHeight - box.clientHeight > 120;
  const away = !!canScroll && (box.scrollHeight - box.scrollTop - box.clientHeight) > 120;
  btn.hidden = !(S.view === 'chat' && away);
}

async function copyText(text, okMsg) {
  const val = String(text == null ? '' : text);
  if (!val) { toast('没有可复制的内容'); return false; }
  try {
    if (window.api && window.api.copyText) await window.api.copyText(val);
    else if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(val);
    else throw new Error('当前环境不支持剪贴板');
    toast(okMsg || '已复制');
    return true;
  } catch (err) {
    toast('复制失败：' + String((err && err.message) || err));
    return false;
  }
}

function fillComposer(text, opts) {
  const input = $('#input');
  if (!input) return;
  const next = String(text == null ? '' : text);
  if (opts && opts.quote) {
    const quoted = next.split(/\r?\n/).map((line) => '> ' + line).join('\n');
    input.value = input.value.trim() ? input.value.replace(/\s+$/, '') + '\n\n' + quoted + '\n\n' : quoted + '\n\n';
  } else {
    input.value = next;
  }
  autoGrow();
  input.focus();
  try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) { /* noop */ }
}

/** Code blocks get a one-click copy button without changing the markdown renderer. */
function decorateCodeBlocks(root) {
  if (!root) return;
  $$('.bubble pre', root).forEach((pre) => {
    if (pre.querySelector('.code-copy')) return;
    pre.classList.add('has-copy');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy';
    btn.dataset.copyCode = '1';
    btn.title = '复制这段代码';
    btn.textContent = '复制代码';
    pre.appendChild(btn);
  });
}

/* ------------------------------------------------------------- onboarding */
function onboardingHtml(r) {
  const dir = (r && r.projectDir) || '';
  const list = assistants();
  const installed = S.agents.some((a) => a.installed);
  const ready = list.filter((a) => {
    if (a.agentId === 'api') return !!providerOf(a.providerId);
    const ag = agentOf(a.agentId);
    return !!(ag && ag.installed);
  });
  const step1 = `<div class="onb-step ${dir ? 'done' : ''}">
      <span class="onb-num">${dir ? '✓' : '1'}</span>
      <div class="onb-main">
        <b>绑定项目目录</b>
        <span>${dir ? '当前：<code>' + escapeHtml(baseName(dir)) + '</code> · 助手会在隔离工作区里修改项目。'
          : '选择要协作的项目文件夹，助手才能读写文件、运行命令和创建隔离工作区。'}</span>
      </div>
      <button type="button" class="${dir ? 'onb-link' : 'onb-cta'}" data-onboard="pick-dir">${dir ? '更换' : '选择目录'}</button>
    </div>`;

  let step2;
  if (list.length) {
    step2 = `<div class="onb-step done">
      <span class="onb-num">✓</span>
      <div class="onb-main">
        <b>准备助手</b>
        <span>已有 ${list.length} 位助手：${escapeHtml(list.slice(0, 3).map((a) => a.name).join('、'))}${list.length > 3 ? ' 等' : ''}${ready.length ? '' : '（部分智能体未安装）'}。</span>
      </div>
      <button type="button" class="onb-link" data-onboard="new-assistant">再建一位</button>
    </div>`;
  } else {
    step2 = `<div class="onb-step">
      <span class="onb-num">2</span>
      <div class="onb-main">
        <b>准备助手</b>
        <span>${installed || providers().length
          ? '新建一位助手并分配职责；也可以在下方选择免费模型或接入自己的 API。'
          : '本机还没有检测到可用的智能体 CLI：可以先安装免费智能体，或接入自己的模型 API。'}</span>
        <div class="onb-actions">
          <button type="button" class="onb-cta" data-onboard="new-assistant">新建助手</button>
          <button type="button" class="onb-link" data-onboard="models">接入模型</button>
          ${installed || providers().length ? '' : '<button type="button" class="onb-link" data-onboard="install">安装免费智能体</button>'}
        </div>
      </div>
    </div>`;
  }

  const prompts = [
    '先看一遍项目结构，告诉我入口和关键模块',
    '定位最近一次报错的原因并给出修复方案',
    '给核心逻辑补一条针对性测试',
    '检查当前改动有没有遗漏或风险',
  ];
  const step3 = `<div class="onb-step">
      <span class="onb-num">3</span>
      <div class="onb-main">
        <b>描述任务</b>
        <span>在下面输入目标，或点一个示例直接填入输入框（不会自动发送）。</span>
        <div class="prompt-chips">
          ${prompts.map((p) => `<button type="button" class="prompt-chip" data-prompt="${escapeHtml(p)}">${escapeHtml(p)}</button>`).join('')}
        </div>
      </div>
    </div>`;

  return `<div class="onboard">
    <div class="onb-hero">
      <div class="eyebrow"><i class="eyebrow-line"></i>QUICK START</div>
      <h3>三步开始协作</h3>
      <p>一个群聊对应一个项目。用 <b>@名字</b> 指定助手；切到「制作 + 验收」会自动安排独立验收。</p>
    </div>
    <div class="onb-steps">${step1}${step2}${step3}</div>
    <div class="onb-foot">
      <span><kbd>@</kbd> 指定助手</span>
      <span><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行</span>
      <button type="button" class="onb-link" data-onboard="palette"><kbd>${isMacPlatform() ? '⌘' : 'Ctrl'}</kbd><kbd>K</kbd> 命令面板</button>
      <button type="button" class="onb-link" data-shortcuts="1"><kbd>?</kbd> 查看快捷键</button>
    </div>
  </div>`;
}

/* ---------------------------------------------------------- command palette */
function paletteCommands() {
  const mod = isMacPlatform() ? '⌘' : 'Ctrl';
  const out = [];
  const add = (group, label, keywords, run, key) => {
    out.push({ group, label, keywords: keywords || '', run, key: key || '' });
  };
  add('操作', '新建群聊', 'new room create 项目 会话', () => openRoomModal(null), mod + '+N');
  add('操作', '新建助手', 'assistant new agent create', () => newAssistantFlow());
  add('操作', '打开设置', 'settings preferences 通用 配色', () => openSettings(), mod + ',');
  add('操作', '模型与接入', 'settings models provider api key 免费 DeepSeek', () => openSettings('models'));
  add('操作', '智能体环境', 'settings agents install detect cli', () => openSettings('agents'));
  add('操作', '长期记忆（Hindsight）', 'settings memory hindsight 记忆库', () => openSettings('memory'));
  add('操作', '打开收件箱', 'inbox 待处理 通知', () => openInbox());
  add('操作', '打开文件预览', 'files drawer 文件 树', () => { if ($('#drawer').hidden) openDrawer(S.currentFile); else closeDrawer(); }, mod + '+B');
  add('操作', '切换到终端', 'terminal shell 终端 命令', () => setView('terminal'));
  add('操作', '切换到聊天', 'chat 对话 聊天', () => setView('chat'));
  add('操作', '切换配色主题', 'theme dark light 橙黑 淡白', () => toggleTheme(), mod + '+Shift+L');
  add('操作', '折叠 / 展开左侧栏', 'sidebar layout 侧栏 面板', () => togglePanel('side'), mod + '+\\');
  add('操作', '折叠 / 展开右侧面板', 'right panel layout 面板', () => togglePanel('right'), mod + '+Shift+B');
  add('操作', '诊断', 'diagnostics debug 环境 日志', () => openDiag());
  add('操作', '安装免费智能体', 'install agent setup 免费', () => openInstall());
  add('操作', '键盘快捷键', 'shortcuts keys help ? 帮助', () => openShortcuts());

  const panes = [
    ['deliveries', '交付', 'delivery 验收 改动 文件'],
    ['isolation', '隔离工作区', 'isolation worktree diff 批注 annotation'],
    ['tasks', '任务', 'tasks todo 待办'],
    ['context', '上下文', 'context 跨平台 会话 导入'],
    ['memory', '记忆', 'memory 手记 记忆'],
    ['perms', '权限', 'permissions 工具 调用'],
  ];
  panes.forEach(([name, label, kw]) => add('面板', '打开面板：' + label, kw, () => openRightPane(name)));

  (S.state && S.state.rooms || []).forEach((r) => {
    add('群聊', '切换到「' + (r.name || '未命名') + '」', 'room switch ' + (r.projectDir || ''), () => switchRoom(r.id));
  });
  (S.state && S.state.assistants || []).forEach((a) => {
    add('助手', '编辑助手：' + (a.name || '未命名'), 'assistant edit ' + (a.agentId || ''), () => openAssistantModal(a));
  });
  return out;
}

function paletteScore(item, q) {
  if (!q) return 1;
  const hay = (item.group + ' ' + item.label + ' ' + (item.keywords || '')).toLowerCase();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return 1;
  if (!terms.every((t) => hay.indexOf(t) !== -1)) return 0;
  const label = item.label.toLowerCase();
  return terms.reduce((n, t) => n + (label.indexOf(t) === 0 ? 8 : label.indexOf(t) !== -1 ? 4 : 1), 0);
}

function renderPalette() {
  const list = $('#paletteList');
  const input = $('#paletteInput');
  if (!list || !input) return;
  const q = String(input.value || '').trim();
  const all = paletteCommands();
  const ranked = all
    .map((item, order) => ({ item, order, score: paletteScore(item, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, 40)
    .map((x) => x.item);
  S.palette.items = ranked;
  if (S.palette.index >= ranked.length) S.palette.index = 0;
  if (S.palette.index < 0) S.palette.index = 0;
  if (!ranked.length) {
    list.innerHTML = '<div class="palette-empty">没有匹配的命令。试试「设置」「新建群聊」或群聊名字。</div>';
  } else {
    list.innerHTML = ranked.map((it, i) => `<button type="button" class="palette-item${i === S.palette.index ? ' sel' : ''}"
        data-i="${i}" role="option" aria-selected="${i === S.palette.index}">
        <span class="pi-group">${escapeHtml(it.group)}</span>
        <span class="pi-label">${escapeHtml(it.label)}</span>
        ${it.key ? `<kbd>${escapeHtml(it.key)}</kbd>` : '<span class="pi-enter">↵</span>'}
      </button>`).join('');
  }
  const hint = $('#paletteHint');
  if (hint) hint.textContent = q ? (ranked.length + ' 个结果') : '输入关键词筛选';
}

function openPalette() {
  if (!$('#paletteModal')) return;
  S.palette.index = 0;
  S.palette.open = true;
  const input = $('#paletteInput');
  if (input) input.value = '';
  renderPalette();
  openModal('paletteModal');
  if (input) { input.focus(); input.select(); }
}

function closePalette() {
  S.palette.open = false;
  closeModal('paletteModal');
}

function movePalette(delta) {
  const n = S.palette.items.length;
  if (!n) return;
  S.palette.index = (S.palette.index + delta + n) % n;
  renderPalette();
  const sel = $('#paletteList .palette-item.sel');
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
}

function runPalette(index) {
  const it = S.palette.items[Number(index)];
  if (!it) return;
  closePalette();
  try {
    const res = it.run();
    if (res && typeof res.catch === 'function') res.catch((err) => toast(String((err && err.message) || err)));
  } catch (err) {
    toast(String((err && err.message) || err));
  }
}

function openShortcuts() {
  openModal('shortcutsModal');
}

/* ----------------------------------------------------------------- rendering */
function renderRooms() {
  const box = $('#roomList');
  if (!box) return;
  const rooms = S.state.rooms || [];
  const activeId = room() && room().id;
  const q = String(S.roomFilter || '').trim().toLowerCase();
  const shown = q
    ? rooms.filter((r) => [r.name, r.projectDir, r.id].join(' ').toLowerCase().indexOf(q) !== -1)
    : rooms;
  if (!shown.length) {
    box.innerHTML = `<div class="room-empty">
      <span>没有匹配「${escapeHtml(String(S.roomFilter || '').trim())}」的群聊。</span>
      <button type="button" class="onb-link" data-clear-room-filter="1">清除搜索</button>
    </div>`;
  } else {
    box.innerHTML = shown.map((r) => {
      const pending = (r.messages || []).filter(
        (m) => m.kind === 'delivery' && m.meta && m.meta.status === 'pending'
      ).length;
      const notes = (r.annotations || []).filter((a) => a.status === 'open').length;
      const running = roomRunning(r.id);
      const bits = [];
      if (running) bits.push('正在运行');
      if (pending) bits.push(pending + ' 个待核对交付');
      if (notes) bits.push(notes + ' 条待发送批注');
      const sub = running ? '正在运行'
        : (r.projectDir ? baseName(r.projectDir) : '未绑定项目');
      const title = bits.length ? bits.join(' · ') : (r.name || '未命名群聊');
      return `<div class="room ${r.id === activeId ? 'sel' : ''} ${running ? 'running' : ''}"
          data-id="${escapeHtml(r.id)}" title="${escapeHtml(title)}" role="button" tabindex="0"
          aria-current="${r.id === activeId ? 'true' : 'false'}">
        <span class="r-live" ${running ? '' : 'hidden'}></span>
        <div class="r-main">
          <span class="r-name">${escapeHtml(r.name || '未命名')}</span>
          <span class="r-sub">${escapeHtml(sub)}</span>
        </div>
        ${notes ? `<span class="r-note" title="${notes} 条待发送批注">✎${notes}</span>` : ''}
        ${pending ? `<span class="r-pending" title="${pending} 个待核对交付"></span>` : ''}
        <span class="r-count" title="${(r.messages || []).filter((m) => m.role !== 'system').length} 条消息">${(r.messages || []).filter((m) => m.role !== 'system').length}</span>
      </div>`;
    }).join('');
  }
}

function renderAssistants() {
  const box = $('#assistantList');
  const list = assistants();
  const anyAgent = S.agents.some((a) => a.installed);
  if (!list.length) {
    box.innerHTML = (anyAgent || providers().length)
      ? '<div class="empty">还没有助手。点「+ 新建」分配职责。</div>'
      : '<div class="empty">没有可用的智能体。<br>点左下角「诊断」查看原因。</div>';
    return;
  }
  box.innerHTML = list.map((a) => {
    const ag = agentOf(a.agentId);
    const prov = a.agentId === 'api' ? providerOf(a.providerId) : null;
    const initial = (a.name || '?').slice(0, 1);
    let meta;
    if (a.agentId === 'api') {
      const model = a.model || (prov && (prov.defaultModel || (prov.models || [])[0])) || '';
      meta = prov
        ? 'API · ' + prov.name + (model ? ' · ' + model : ' · 默认模型')
        : 'API · 接入已删除，需重新选择';
    } else {
      meta = (ag ? ag.label : a.agentId) + (ag && !ag.installed ? ' · 未安装' : '');
    }
    return `<div class="assistant" data-id="${escapeHtml(a.id)}">
      <div class="avatar" style="background:${escapeHtml(colorOf(a))}">${escapeHtml(initial)}</div>
      <div class="a-main">
        <div class="a-name">${escapeHtml(a.name)}<span class="a-role ${escapeHtml(a.role || 'member')}">${ROLE_LABEL[a.role] || '成员'}</span></div>
        <div class="a-meta">${escapeHtml(meta)}</div>
      </div>
      <button class="edit" title="编辑助手">✎</button>
    </div>`;
  }).join('');
}

function fileRows(files, cap) {
  const rows = [];
  const push = (arr, cls, tag) => arr.forEach((f) => rows.push(
    `<div class="file-row ${cls}" data-path="${escapeHtml(f.path)}" title="点击预览">
      <span class="tag">${tag}</span><span class="p">${escapeHtml(f.path)}</span>
      <span class="s">${fmtBytes(f.size)}${cls === 'mod' && f.delta ? (f.delta > 0 ? ' +' : ' ') + fmtBytes(Math.abs(f.delta)) : ''}</span>
    </div>`));
  push(files.added || [], 'add', 'A');
  push(files.modified || [], 'mod', 'M');
  push(files.deleted || [], 'del', 'D');
  const shown = rows.slice(0, cap);
  return { shown, total: rows.length, hidden: rows.length - shown.length };
}

function deliveryEl(m) {
  const meta = m.meta || {};
  const files = meta.files || { added: [], modified: [], deleted: [], total: 0 };
  const foldAt = clamp(Number((S.state.settings || {}).foldFilesAt) || 5, 3, 100);
  const expanded = S.expanded.has(m.id);
  const { shown, total, hidden } = fileRows(files, expanded ? 9999 : foldAt);
  const v = meta.verdict;
  const status = meta.status || 'pending';
  // File changes from a failed turn are real, but they are not a delivered
  // result. Showing them as an ordinary "pending" card hides that.
  const failed = meta.ok === false;
  const recovered = Array.isArray(meta.recovered) ? meta.recovered : [];
  const recoveredTitle = recovered.map((f) => {
    const leg = (Number(f.index) || 0) + 1;
    return '第 ' + leg + ' 棒 ' + (f.name || '') + '：' + (f.error || '失败');
  }).join('\n');

  const el = document.createElement('div');
  el.className = 'msg';
  el.dataset.id = m.id;
  el.dataset.delivery = '1';
  el.innerHTML = `<div class="body" style="max-width:min(860px,92%)">
    <div class="delivery">
      <div class="delivery-head">
        <span>本次改动</span>
        <span class="badge">${files.total} 个文件</span>
        <span class="sp"></span>
        ${v ? `<span class="verdict ${escapeHtml(v.verdict)}" title="${escapeHtml(v.reason || '')}">${VERDICT_LABEL[v.verdict] || v.verdict}</span>` : ''}
        <span class="dstatus ${failed ? 'rejected' : escapeHtml(status)}">${failed ? '未完成' : (STATUS_LABEL[status] || status)}</span>
      </div>
      <div class="file-list">${shown.join('') || '<div class="delivery-more">这一轮没有文件改动</div>'}</div>
      ${hidden > 0 ? `<div class="delivery-more" data-expand="1">展开其余 ${hidden} 个文件（共 ${total} 个）</div>` : ''}
      ${expanded && total > foldAt ? `<div class="delivery-more" data-collapse="1">收起</div>` : ''}
      <div class="delivery-foot">
        ${meta.producerName ? '<span>制作 · ' + escapeHtml(meta.producerName) + '</span>' : ''}
        ${meta.reviewerName ? '<span>验收 · ' + escapeHtml(meta.reviewerName) + '</span>' : ''}
        ${recovered.length ? `<span class="warn" title="${escapeHtml(recoveredTitle)}">中途失败 ${recovered.length} 棒（已恢复）</span>` : ''}
        ${meta.attempts > 1 ? '<span>尝试 ' + meta.attempts + ' 次</span>' : ''}
        <span>${fmtTime(m.ts)}</span>
        <span class="sp"></span>
        ${status === 'pending' ? `
          <button class="mini-act go" data-accept="1">确认交付</button>
          <button class="mini-act no" data-reject="1">退回</button>` : `
          <button class="mini-act" data-reopen="1">改为待核对</button>`}
      </div>
    </div>
  </div>`;
  return el;
}

function verdictBadge(v) {
  if (!v) return '';
  const cls = v.verdict || 'unverified';
  return `<span class="verdict ${escapeHtml(cls)}" title="${escapeHtml(v.reason || '')}">${VERDICT_LABEL[cls] || cls}</span>`;
}

function attachmentsHtml(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const chips = list.map((f) => {
    const kind = f.kind || attachmentKind(f.name, f.mime);
    const rel = String(f.relPath || '');
    const thumb = kind === 'image'
      ? `<img class="attach-thumb" data-attach-preview="${escapeHtml(rel)}" alt="">`
      : `<span class="attach-thumb attach-thumb-kind">${escapeHtml(attachmentIcon(kind))}</span>`;
    const title = [f.name || '附件', f.mime || '', fmtBytes(f.size), rel].filter(Boolean).join(' · ');
    return `<span class="attach-msg"${rel ? ` data-path="${escapeHtml(rel)}"` : ''} title="${escapeHtml(title)}">`
      + thumb
      + `<span class="attach-name">${escapeHtml(f.name || '附件')}</span>`
      + `<span class="attach-size">${fmtBytes(f.size)}</span>`
      + '</span>';
  }).join('');
  return `<div class="attaches">${chips}</div>`;
}

/** Fill sent-image thumbnails from the real file inside the project. */
async function hydrateAttachmentThumbs(root) {
  const imgs = Array.from(root.querySelectorAll('img[data-attach-preview]'));
  // Capture the room at render time: a fetch that resolves after the user
  // switched rooms must still read the attachments of the message it belongs
  // to, not whatever room happens to be active by then.
  const r = room();
  const roomId = r && r.id;
  for (const img of imgs) {
    const rel = img.dataset.attachPreview;
    if (!rel || !roomId) continue;
    const cached = S.attachPreview[rel];
    if (cached) { img.src = cached; continue; }
    try {
      const res = await window.api.previewFile({ roomId, rel });
      if (res && res.ok && res.kind === 'image' && res.dataUrl) {
        S.attachPreview[rel] = res.dataUrl;
        img.src = res.dataUrl;
      } else {
        const span = document.createElement('span');
        span.className = 'attach-thumb attach-thumb-kind';
        span.textContent = '图';
        img.replaceWith(span);
      }
    } catch (_) { /* a missing thumbnail must not break the message */ }
  }
}

function messageEl(m) {
  if (m.role === 'system') {
    if (m.kind === 'delivery') return deliveryEl(m);
    const el = document.createElement('div');
    el.className = 'msg';
    el.dataset.id = m.id;
    el.innerHTML = `<div class="body"><div class="bubble" style="border-left:2px solid var(--o500);color:var(--fg-3);font-size:12px">${escapeHtml(m.text || '')}</div></div>`;
    return el;
  }

  const isUser = m.role === 'user';
  const a = isUser ? null : assistants().find((x) => x.id === m.assistantId);
  const ag = a ? agentOf(a.agentId) : null;
  const prov = a && a.agentId === 'api' ? providerOf(a.providerId) : null;
  const name = isUser ? '你' : (m.name || (a && a.name) || '助手');
  const initial = name.slice(0, 1);

  const el = document.createElement('div');
  el.className = 'msg ' + (isUser ? 'user' : 'assistant');
  el.dataset.id = m.id;

  const avatar = isUser ? '' :
    `<div class="avatar" style="background:${escapeHtml(colorOf(a))}">${escapeHtml(initial)}</div>`;

  let badge = '';
  if (!isUser && a && a.agentId === 'api') {
    const model = (m.meta && m.meta.model) || a.model || (prov && (prov.defaultModel || (prov.models || [])[0])) || '';
    const label = prov ? prov.name : '接入已删除';
    const title = prov
      ? (model ? '模型：' + model : '使用接入的默认模型') + (prov.keyEncrypted ? ' · Key 已加密保存' : '')
      : '这个助手引用的模型接入已被删除';
    badge = `<span class="badge ${prov ? 'preset' : 'guidance'}" title="${escapeHtml(title)}">${escapeHtml(label)}</span>`;
  } else if (!isUser && ag) {
    badge = `<span class="badge ${SUPPORT_CLASS[ag.support] || 'guidance'}" title="${escapeHtml(ag.note || '')}">${escapeHtml(ag.supportLabel || (ag.verified ? '已验证' : '未验证'))}</span>`;
  }

  el.innerHTML = `${avatar}
    <div class="body">
      <div class="who"><span class="nm">${escapeHtml(name)}</span>${badge}<span>${fmtTime(m.ts)}</span></div>
      <div class="bubble"></div>
      <div class="msg-foot"></div>
      <div class="extra"></div>
    </div>`;

  el.querySelector('.bubble').innerHTML = renderMd(m.text || '');
  // One failure, one card. The error detail belongs inside this assistant's
  // bubble (where it stays after a restart); the footer only carries status.
  // Rendering it in the footer too, plus a transient event bubble, used to
  // show the same sentence three times and leave an empty bubble above it.
  const bubbleEl = el.querySelector('.bubble');
  if (m.status === 'error') {
    bubbleEl.insertAdjacentHTML('beforeend',
      '<div class="msg-error">' + escapeHtml((m.meta && m.meta.error) || '助手没有成功完成。') + '</div>');
  } else if (!String(m.text || '').trim()) {
    // A stopped turn with no output is a status, not an empty speech bubble.
    bubbleEl.hidden = true;
  }
  const attaches = isUser && Array.isArray(m.attachments) ? m.attachments : [];
  if (attaches.length) {
    const bubble = el.querySelector('.bubble');
    // An attachment-only message is legitimate; do not leave an empty bubble.
    if (!String(m.text || '').trim()) bubble.hidden = true;
    bubble.insertAdjacentHTML('afterend', attachmentsHtml(attaches));
    hydrateAttachmentThumbs(el);
  }
  el.querySelector('.msg-foot').innerHTML = footHtml(m);
  const extra = el.querySelector('.extra');
  if (m.meta && m.meta.verdict) extra.insertAdjacentHTML('afterbegin', verdictBadge(m.meta.verdict));
  // Per-turn file list stays, but compact: the full card belongs to the run-level
  // delivery record further down, and two identical cards read as a bug.
  if (m.meta && m.meta.files && m.meta.files.total) {
    const all = [].concat(
      (m.meta.files.added || []).map((f) => ({ ...f, t: 'A' })),
      (m.meta.files.modified || []).map((f) => ({ ...f, t: 'M' })),
      (m.meta.files.deleted || []).map((f) => ({ ...f, t: 'D' }))
    );
    const head = all.slice(0, 4).map((f) =>
      `<span class="flink" data-path="${escapeHtml(f.path)}" title="点击预览"><i class="${f.t === 'A' ? 'add' : f.t === 'D' ? 'del' : 'mod'}">${f.t}</i>${escapeHtml(f.path)}</span>`
    ).join('');
    const more = all.length > 4 ? `<span class="flink more">+${all.length - 4}</span>` : '';
    extra.insertAdjacentHTML('beforeend', `<div class="files-line">本轮改动 ${head}${more}</div>`);
  }
  const msgText = String(m.text || '').trim();
  const actions = [];
  if (msgText) {
    actions.push('<button type="button" data-copy-msg="1" title="复制消息全文">复制</button>');
    actions.push('<button type="button" data-quote-msg="1" title="引用到输入框">引用</button>');
  }
  if (isUser && msgText) actions.push('<button type="button" data-edit-msg="1" title="重新填入输入框">重新编辑</button>');
  if (!isUser && (m.status === 'error' || m.status === 'cancelled')) {
    actions.push('<button type="button" data-retry-msg="1" title="把上一条需求填回输入框">重新发送</button>');
  }
  if (actions.length) {
    el.querySelector('.body').insertAdjacentHTML('beforeend',
      `<div class="msg-actions">${actions.join('')}</div>`);
  }
  decorateCodeBlocks(el);
  return el;
}

/** Agents with a verified in-app login flow; used only for the inline button. */
const ONE_CLICK_LOGIN_AGENTS = new Set(['codex', 'workbuddy']);

/** If this failed turn died on authentication, which agent can log in here? */
function authLoginAgentFor(m) {
  if (!m.meta || m.meta.errorKind !== 'auth') return '';
  const a = assistants().find((x) => x.id === m.assistantId);
  if (!a || !ONE_CLICK_LOGIN_AGENTS.has(a.agentId)) return '';
  const ag = agentOf(a.agentId);
  return ag && ag.installed ? a.agentId : '';
}

function footHtml(m) {
  if (!m.meta) return '';
  const bits = [];
  if (m.status === 'error') {
    // The detail is already inside the bubble. Repeating it here made a single
    // failure read like three separate failures.
    bits.push('<span class="fail" title="' + escapeHtml(m.meta.error || '') + '">未完成</span>');
    const loginAgent = authLoginAgentFor(m);
    if (loginAgent) {
      const ag = agentOf(loginAgent);
      bits.push('<button class="mini-act login-inline" data-login-agent="' + escapeHtml(loginAgent) +
        '">一键登录 ' + escapeHtml((ag && ag.label) || loginAgent) + '</button>');
    }
  }
  if (m.status === 'cancelled') {
    bits.push(m.meta.interrupted
      ? '<span class="warn" title="' + escapeHtml(m.meta.error || '') + '">上次运行中断，未完成</span>'
      : '<span>已停止</span>');
  }
  if (m.meta.ms) bits.push('<span>' + (m.meta.ms / 1000).toFixed(1) + 's</span>');
  if (m.meta.usage && m.meta.usage.output) bits.push('<span>输出 ' + m.meta.usage.output + ' tok</span>');
  if (m.meta.files && m.meta.files.total) bits.push('<span>改动 ' + m.meta.files.total + ' 文件</span>');
  if (m.meta.autoApprove === false) bits.push('<span title="本次运行没有自动放行权限询问">手动确认权限</span>');
  if (m.meta.modelFallback) {
    bits.push('<span title="首选模型报错，已自动换用备用模型重试一次">已换模型：' +
      escapeHtml(m.meta.modelFallback.to) + '</span>');
  }
  if (m.meta.model) {
    const src = m.meta.modelSource === 'room'
      ? '本群聊在对话框里选定的模型'
      : (m.meta.modelSource === 'assistant' ? '助手设置里保存的模型' : '自动选用的默认模型');
    bits.push('<span title="' + src + '">' + escapeHtml(m.meta.model) + '</span>');
  }
  if (m.meta.warning) bits.push('<span class="warn" title="' + escapeHtml(m.meta.warning) + '">已降级</span>');
  return bits.join('<span>·</span>');
}

function renderMessages() {
  const box = $('#messages');
  const r = room();
  const key = r ? String(r.id) : '';
  // Re-rendering the same room (settings, badges, …) must not throw the reader
  // back to the bottom. Switching rooms goes through `pendingScroll`, which
  // restores that room's own position.
  if (box.offsetParent && box.dataset.room === key && key && !S.pendingScroll) {
    S.scrollByRoom.set(key, { top: box.scrollTop, stick: S.stick });
  }
  const msgs = roomMessages();
  box.innerHTML = '';
  dropAllStreams();
  if (!msgs.length) {
    box.innerHTML = onboardingHtml(r);
    box.dataset.room = key;
    applyPendingScroll(box, key);
    updateJumpLatest();
    return;
  }
  for (const m of msgs) box.appendChild(messageEl(m));
  box.dataset.room = key;
  applyPendingScroll(box, key);
  updateJumpLatest();
}

/** Restore a room's scroll position after a switch, or follow a new message. */
function applyPendingScroll(box, key) {
  const pending = S.pendingScroll;
  if (pending && String(pending.roomId) === key) {
    // The chat view may be hidden by the terminal. Hidden elements have no
    // layout, so keep the request until the chat is visible again.
    if (!box.offsetParent) return;
    S.pendingScroll = null;
    if (pending.stick === false && typeof pending.top === 'number') {
      box.scrollTop = pending.top;
      S.stick = false;
      updateJumpLatest();
      return;
    }
    box.scrollTop = box.scrollHeight;
    S.stick = true;
    updateJumpLatest();
    return;
  }
  const saved = key ? S.scrollByRoom.get(key) : null;
  if (saved) {
    S.stick = !!saved.stick;
    if (!saved.stick && box.offsetParent) box.scrollTop = saved.top;
    else box.scrollTop = box.scrollHeight;
    updateJumpLatest();
    return;
  }
  scrollBottom(true);
}

function scrollBottom(force) {
  const box = $('#messages');
  if (!box) return;
  if (force || S.stick) box.scrollTop = box.scrollHeight;
  updateJumpLatest();
}

function renderTasks() {
  const r = room();
  const list = (S.state.tasks || []).filter((t) => !r || t.roomId === r.id);
  const box = $('#taskList');
  if (!list.length) {
    box.innerHTML = '<div class="pane-empty"><b>没有待办</b><span>在上方输入一条待办，回车创建；勾选即可完成。</span></div>';
    renderPanelBadges();
    return;
  }
  box.innerHTML = list.map((t) => `
    <div class="task ${t.status === 'done' ? 'done' : ''}" data-id="${escapeHtml(t.id)}">
      <input type="checkbox" ${t.status === 'done' ? 'checked' : ''} />
      <div class="t">${escapeHtml(t.title)}
        ${t.owner ? '<span class="meta">' + escapeHtml(t.owner) + '</span>' : ''}
      </div>
      <button class="x" title="删除">×</button>
    </div>`).join('');
  renderPanelBadges();
}

const MEM_KIND_LABEL = {
  code: '代码', repo: '仓库', work: '工作', personal: '偏好', procedure: '流程', note: '备注',
};
const MEM_SOURCE_LABEL = { manual: '手记', auto: '自动候选', import: '导入', legacy: '旧版' };

/** The list backing the selected tab. Main owns it; the renderer only mirrors. */
function memListFor(scope, r) {
  return scope === 'room' ? ((r && r.memory) || []) : (S.state.memory || []);
}

function memItemEl(m) {
  const pending = m.status === 'pending';
  const kind = MEM_KIND_LABEL[m.kind] || '备注';
  const tags = (m.tags || []).map((t) => '#' + t).join(' ');
  const src = MEM_SOURCE_LABEL[m.source] || '';
  const used = m.useCount ? '用过 ' + m.useCount + ' 次' : '';
  const when = m.lastUsedAt || m.updatedAt || m.createdAt;
  const prov = m.provenance && m.provenance.assistantName
    ? '来自 ' + m.provenance.assistantName + (m.provenance.mode ? ' · ' + m.provenance.mode : '')
    : '';
  const meta = [kind, pending ? '待确认' : '', m.pinned ? '置顶' : '', src, used, tags, fmtDay(when), prov]
    .filter(Boolean).join(' · ');
  const editing = S.memEditing === m.id;
  const body = editing
    ? `<textarea class="mem-edit" rows="3">${escapeHtml(m.text)}</textarea>`
    : `<div class="mem-text">${escapeHtml(m.text)}</div>`;
  const acts = editing
    ? '<button class="mini-act go" data-save="1">保存</button>'
      + '<button class="mini-act" data-cancel="1">取消</button>'
    : (pending
      ? '<button class="mini-act go" data-accept="1">确认</button>'
        + '<button class="mini-act" data-edit="1">改</button>'
      : '<button class="mini-act" data-edit="1">编辑</button>');
  return `<div class="task mem-item${pending ? ' pending' : ''}" data-id="${escapeHtml(m.id)}">
    <button class="mem-pin${m.pinned ? ' on' : ''}" data-pin="1" title="${m.pinned ? '取消置顶' : '置顶'}">${m.pinned ? '★' : '☆'}</button>
    <div class="t">${body}<span class="meta"${prov ? ' title="' + escapeHtml(prov) + '"' : ''}>${escapeHtml(meta)}</span></div>
    <div class="mem-acts">${acts}<button class="x" data-remove="1" title="${pending ? '丢弃候选' : '删除'}">×</button></div>
  </div>`;
}

function renderMemory() {
  const box = $('#memList');
  if (!box) return;
  const r = room();
  // Scope buttons exist in both the memory and the context pane. Binding to
  // `.scope-row .chip` globally made one pane's click flip the other's state.
  $$('#pane-memory .scope-row .chip').forEach(
    (b) => b.classList.toggle('active', b.dataset.scope === S.memScope)
  );
  const all = memListFor(S.memScope, r);
  const q = String(S.memSearch || '').trim().toLowerCase();
  const list = (q
    ? all.filter((m) => [m.text, m.kind, (m.tags || []).join(' ')]
      .join(' ').toLowerCase().indexOf(q) !== -1)
    : all.slice()
  );
  // Pinned first, then most recently touched. This is presentation only: the
  // stored order (and therefore retrieval order) is left alone.
  list.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)
    || (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  const pending = list.filter((m) => m.status === 'pending');
  const active = list.filter((m) => m.status !== 'pending');
  const note = $('#memNote');
  if (note) {
    note.textContent = '共 ' + all.length + ' 条' + (pending.length ? '，待确认 ' + pending.length + ' 条' : '')
      + '。按相关度选取后注入；自动候选确认后才生效。';
  }
  if (!list.length) {
    box.innerHTML = '<div class="empty">' + (q
      ? '没有匹配「' + escapeHtml(String(S.memSearch || '').trim()) + '」的记忆。'
      : (S.memScope === 'room' ? '本群聊没有记忆条目。' : '全局没有记忆条目。')) + '</div>';
    renderPanelBadges();
    return;
  }
  box.innerHTML = (pending.length
    ? '<div class="mem-sec">待确认 · ' + pending.length + '</div>' + pending.map(memItemEl).join('')
    : '') + (active.length
    ? '<div class="mem-sec">已启用 · ' + active.length + '</div>' + active.map(memItemEl).join('')
    : '');
  renderPanelBadges();
}

/* ------------------------------------------- Hindsight long-term memory (UI) */
function hindsightCfg() {
  return (S.state && S.state.hindsight) || {};
}

/** Same derivation as the main process; used only to show the effective name. */
function hindsightBankFor(r) {
  const explicit = String((r && r.hindsightBank) || '').trim().toLowerCase();
  if (explicit) return explicit;
  const prefix = String(hindsightCfg().bankPrefix || 'biteam').trim().toLowerCase() || 'biteam';
  const id = String((r && r.id) || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  return id ? prefix + '-' + id : '';
}

function hindsightSig(cfg) {
  return [
    cfg.enabled ? 1 : 0,
    cfg.baseUrl || '',
    cfg.bankPrefix || '',
    cfg.recallBudget || '',
    cfg.autoRecall !== false ? 1 : 0,
    cfg.autoRetain !== false ? 1 : 0,
    cfg.retainImports !== false ? 1 : 0,
  ].join('|');
}

function hindsightStateText() {
  const cfg = hindsightCfg();
  if (!cfg.enabled) return { text: '未启用', cls: 'off' };
  const hs = S.hindsight;
  if (hs.status === 'testing') return { text: '测试中…', cls: 'warn' };
  if (hs.status === 'ok') {
    return { text: '已连接' + (hs.ms ? ' · ' + hs.ms + ' ms' : ''), cls: 'on' };
  }
  if (hs.status === 'error') {
    const msg = String(hs.message || '');
    return { text: '不可用' + (msg ? ' · ' + msg : ''), cls: 'warn' };
  }
  return { text: '已配置 · 未测试', cls: 'warn' };
}

const HINDSIGHT_SKIP = {
  disabled: '长期记忆未启用',
  'auto-recall-off': '自动召回已关闭',
  'empty-query': '没有查询内容',
  'retain-off': '自动写入已关闭',
  'failed-turn': '本轮没有成功结果，未写入',
  duplicate: '内容已存在，跳过重复写入',
};

function hindsightActivityText() {
  const out = [];
  const r = room();
  const rid = r && r.id ? String(r.id) : '';
  const byRoom = rid && S.hindsight.lastByRoom && S.hindsight.lastByRoom[rid];
  const lr = byRoom ? byRoom.lastRecall : S.hindsight.lastRecall;
  if (lr) {
    if (lr.skipped) out.push('上一轮未召回（' + (HINDSIGHT_SKIP[lr.skipped] || lr.skipped) + '）');
    else if (lr.ok) out.push('上一轮召回 ' + (lr.items || 0) + ' 条' + (lr.cached ? '（缓存）' : ''));
    else out.push('上一轮召回失败：' + String(lr.error || '未知错误'));
  }
  const lw = byRoom ? byRoom.lastRetain : S.hindsight.lastRetain;
  if (lw) {
    const what = lw.jobKind === 'import' ? '导入的上下文' : '上一轮结果';
    if (lw.queued) out.push(what + '已排入写入队列');
    else if (lw.ok) out.push(what + '已写入长期记忆');
    else if (lw.error) out.push(what + '写入失败：' + String(lw.error));
  }
  return out.join(' · ');
}

/** Record hindsight activity for a room, and keep the legacy global slot. */
function noteHindsightActivity(roomId, patch) {
  const rid = String(roomId || '');
  if (rid) {
    S.hindsight.lastByRoom = S.hindsight.lastByRoom || {};
    S.hindsight.lastByRoom[rid] = Object.assign({}, S.hindsight.lastByRoom[rid] || {}, patch);
  }
  if (patch.lastRecall) S.hindsight.lastRecall = patch.lastRecall;
  if (patch.lastRetain) S.hindsight.lastRetain = patch.lastRetain;
}

function renderHindsightStatus() {
  const cfg = hindsightCfg();
  const st = hindsightStateText();
  const short = st.text.length > 64 ? st.text.slice(0, 63) + '…' : st.text;
  const dot = $('#hsMemDot');
  if (dot) dot.className = 'hs-dot ' + st.cls;
  const mem = $('#hsMemStatus');
  if (mem) mem.textContent = '长期记忆：' + short;
  const badge = $('#hsBadge');
  if (badge) { badge.textContent = short; badge.className = 'hs-badge ' + st.cls; }
  const note = $('#hsStatus');
  if (note) {
    let text;
    if (!cfg.enabled) {
      text = '未启用。到「设置 → Hindsight 长期记忆」启用并保存后生效。';
    } else if (S.hindsight.status === 'testing') {
      text = '正在连接 ' + (cfg.baseUrl || '') + ' …';
    } else if (S.hindsight.status === 'ok') {
      text = '已连接 ' + (cfg.host || cfg.baseUrl || '')
        + (S.hindsight.ms ? ' · ' + S.hindsight.ms + ' ms' : '');
    } else if (S.hindsight.status === 'error') {
      text = '连接失败：' + (S.hindsight.message || '未知错误');
    } else {
      text = '已保存但尚未测试：' + (cfg.baseUrl || '') + '。点「测试连接」验证。';
    }
    const act = hindsightActivityText();
    if (act) text += ' · ' + act;
    note.textContent = text;
    note.classList.toggle('warn', st.cls === 'warn');
    note.classList.toggle('ok', st.cls === 'on');
  }
}

function fillHindsightForm(config) {
  const cfg = config || hindsightCfg();
  if (!$('#hsEnabled')) return;
  $('#hsEnabled').checked = !!cfg.enabled;
  $('#hsUrl').value = cfg.baseUrl || 'http://127.0.0.1:8888';
  $('#hsPrefix').value = cfg.bankPrefix || 'biteam';
  $('#hsBudget').value = cfg.recallBudget || 'mid';
  $('#hsAutoRecall').checked = cfg.autoRecall !== false;
  $('#hsAutoRetain').checked = cfg.autoRetain !== false;
  $('#hsRetainImports').checked = cfg.retainImports !== false;
  $('#hsKey').value = '';
  $('#hsClearKey').checked = false;
  const has = !!cfg.hasKey;
  const enc = !!cfg.keyEncrypted;
  $('#hsKey').placeholder = has
    ? (enc ? '已保存加密 Key；留空沿用' : '已保存 Key（系统未加密）；留空沿用')
    : '远程服务通常需要填写；本机服务可留空';
  const secure = (S.info && S.info.secureStorage) || null;
  let note = 'Hindsight 服务需另行部署，应用不内置运行时。本机地址可用 http://127.0.0.1:8888；远程地址必须使用 HTTPS。';
  if (has) {
    note += enc
      ? ' 已保存的 Key 由系统加密存储。'
      : ' 注意：系统加密不可用，已保存的 Key 以明文存放在权限受限的文件里。';
  } else if (secure && secure.encryptionAvailable === false) {
    note += ' 注意：本机系统加密不可用，保存的 Key 会以明文放在权限受限的文件里。';
  }
  $('#hsNote').textContent = note;
}

function hindsightFormConfig() {
  const base = Object.assign({}, hindsightCfg());
  return Object.assign(base, {
    enabled: !!($('#hsEnabled') && $('#hsEnabled').checked),
    baseUrl: String(($('#hsUrl') && $('#hsUrl').value) || '').trim(),
    bankPrefix: String(($('#hsPrefix') && $('#hsPrefix').value) || '').trim(),
    recallBudget: ($('#hsBudget') && $('#hsBudget').value) || 'mid',
    autoRecall: !!($('#hsAutoRecall') && $('#hsAutoRecall').checked),
    autoRetain: !!($('#hsAutoRetain') && $('#hsAutoRetain').checked),
    retainImports: !!($('#hsRetainImports') && $('#hsRetainImports').checked),
  });
}

function setHindsightOutput(text, warn) {
  const out = $('#hsOutput');
  if (!out) return;
  out.hidden = false;
  out.textContent = text;
  out.classList.toggle('warn', !!warn);
}

/** Query for preview/reflect: the field, then the composer, then last user text. */
function hindsightQuery() {
  const typed = String(($('#hsQuery') && $('#hsQuery').value) || '').trim();
  if (typed) return typed;
  const draft = String(($('#input') && $('#input').value) || '').trim();
  if (draft) return draft;
  const r = room();
  const msgs = (r && r.messages) || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m && m.role === 'user' && String(m.text || '').trim()) return String(m.text).trim();
  }
  return (r && r.name) || '';
}

async function refreshHindsightInfo() {
  try {
    const res = await window.api.hindsightGet();
    if (!res || !res.ok) return;
    if (res.config) {
      S.hindsight.connection = res.config;
      if (S.state) S.state.hindsight = res.config;
    }
    if (res.secureStorage && S.info) S.info.secureStorage = res.secureStorage;
    if (res.status) S.hindsight.manager = res.status;
  } catch (_) { /* the panel still works with the state snapshot */ }
}

async function testHindsight(auto) {
  const btn = $('#hsTestBtn');
  const oldLabel = btn ? btn.textContent : '';
  const cfg = hindsightFormConfig();
  const key = String(($('#hsKey') && $('#hsKey').value) || '').trim();
  S.hindsight.status = 'testing';
  S.hindsight.message = '';
  renderHindsightStatus();
  if (btn && !auto) { btn.disabled = true; btn.textContent = '测试中…'; }
  try {
    const res = await window.api.hindsightTest({ config: cfg, apiKey: key });
    S.hindsight.testedSig = hindsightSig(cfg);
    if (!res || !res.ok) {
      S.hindsight.status = 'error';
      S.hindsight.message = String((res && res.error) || '连接失败');
      S.hindsight.ms = 0;
      setHindsightOutput('测试失败：' + S.hindsight.message, true);
      renderHindsightStatus();
      return;
    }
    S.hindsight.status = 'ok';
    S.hindsight.ms = Number(res.latencyMs) || 0;
    S.hindsight.message = '';
    const lines = [
      '连接成功 · ' + (cfg.baseUrl || '') + (S.hindsight.ms ? ' · ' + S.hindsight.ms + ' ms' : ''),
    ];
    const v = res.version && (res.version.version || res.version.version_string || res.version.build);
    if (v) lines.push('服务版本：' + v);
    lines.push('服务端记忆库：' + (Number(res.bankCount) || 0) + ' 个');
    const r = room();
    const bank = r ? hindsightBankFor(r) : '';
    if (bank) {
      const hit = (res.banks || []).find((b) => b.bankId === bank);
      lines.push(hit
        ? '当前群聊记忆库：' + bank + '（' + (hit.facts || 0) + ' 条事实）'
        : '当前群聊记忆库：' + bank + '（尚未创建，首次写入时自动创建）');
    }
    if (res.hasKey) lines.push('认证：已使用保存的 API Key');
    setHindsightOutput(lines.join('\n'));
    renderHindsightStatus();
  } catch (err) {
    S.hindsight.status = 'error';
    S.hindsight.message = String(err && err.message || err);
    S.hindsight.ms = 0;
    setHindsightOutput('测试失败：' + S.hindsight.message, true);
    renderHindsightStatus();
  } finally {
    if (btn && !auto) { btn.disabled = false; btn.textContent = oldLabel; }
  }
}

async function saveHindsight() {
  // The main process refuses this while any room runs; say so before a round
  // trip and keep the wording consistent with that rule.
  if (anyRunning()) { toast('有群聊正在运行，先停止再修改长期记忆'); return; }
  const btn = $('#hsSaveBtn');
  const cfg = hindsightFormConfig();
  const key = String(($('#hsKey') && $('#hsKey').value) || '').trim();
  const clearKey = !!($('#hsClearKey') && $('#hsClearKey').checked);
  if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
  try {
    const res = await window.api.hindsightSave({ config: cfg, apiKey: key, clearKey });
    if (!res || !res.ok) {
      S.hindsight.status = 'error';
      S.hindsight.message = String((res && res.error) || '保存失败');
      renderHindsightStatus();
      setHindsightOutput('保存失败：' + S.hindsight.message, true);
      toast(S.hindsight.message);
      return;
    }
    S.hindsight.connection = res.config || null;
    if (S.state) S.state.hindsight = res.config || cfg;
    if (res.secureStorage && S.info) S.info.secureStorage = res.secureStorage;
    if (res.status) S.hindsight.manager = res.status;
    fillHindsightForm(res.config);
    S.hindsight.status = 'unknown';
    S.hindsight.message = '';
    S.hindsight.ms = 0;
    S.hindsight.testedSig = '';
    renderHindsightStatus();
    toast('长期记忆设置已保存');
    // Saving an enabled config is immediately verified: an honest "已连接" is
    // worth more than making the user guess whether the URL works.
    if (cfg.enabled) await testHindsight(true);
  } catch (err) {
    S.hindsight.status = 'error';
    S.hindsight.message = String(err && err.message || err);
    renderHindsightStatus();
    setHindsightOutput('保存失败：' + S.hindsight.message, true);
    toast(S.hindsight.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '保存长期记忆'; }
  }
}

async function previewHindsightRecall(fromPane) {
  const r = room();
  if (!r) { toast('先新建一个群聊'); return; }
  const q = hindsightQuery();
  const btn = $(fromPane ? '#hsMemPreview' : '#hsPreviewBtn');
  const out = $(fromPane ? '#memPreview' : '#hsOutput');
  const setOut = (text, warn) => {
    if (!out) return;
    out.hidden = false;
    out.textContent = text;
    out.classList.toggle('warn', !!warn);
    out.scrollTop = 0;
  };
  if (!q) { setOut('先写一个要召回的问题，或在群聊里发过消息。', true); return; }
  const oldLabel = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '召回中…'; }
  try {
    const res = await window.api.hindsightRecall({ roomId: r.id, query: q, force: true });
    if (!res || !res.ok) {
      S.hindsight.status = 'error';
      S.hindsight.message = String((res && res.error) || '召回失败');
      noteHindsightActivity(r.id, { lastRecall: { ok: false, error: S.hindsight.message, at: Date.now() } });
      renderHindsightStatus();
      setOut('长期记忆召回失败：' + S.hindsight.message, true);
      return;
    }
    if (res.skipped) {
      noteHindsightActivity(r.id, { lastRecall: { ok: true, skipped: res.skipped, items: 0, at: Date.now() } });
      renderHindsightStatus();
      setOut('这次没有执行召回：' + (HINDSIGHT_SKIP[res.skipped] || res.skipped), true);
      return;
    }
    S.hindsight.status = 'ok';
    S.hindsight.message = '';
    noteHindsightActivity(r.id, {
      lastRecall: {
        ok: true, items: Number(res.items) || 0, cached: !!res.cached,
        bankId: res.bankId, at: Date.now(),
      },
    });
    renderHindsightStatus();
    const head = '记忆库 ' + (res.bankId || '') + ' · 召回 ' + (Number(res.items) || 0) + ' 条'
      + (res.cached ? '（缓存）' : '');
    setOut(res.block
      ? head + '\n\n' + res.block
      : head + '\n\n没有命中。可以换一个更具体的问题，或先让这个群聊完成几轮任务。');
  } catch (err) {
    S.hindsight.status = 'error';
    S.hindsight.message = String(err && err.message || err);
    noteHindsightActivity(r.id, { lastRecall: { ok: false, error: S.hindsight.message, at: Date.now() } });
    renderHindsightStatus();
    setOut('长期记忆召回失败：' + S.hindsight.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldLabel; }
  }
}

async function reflectHindsight() {
  const r = room();
  if (!r) { toast('先新建一个群聊'); return; }
  const q = hindsightQuery();
  if (!q) { setHindsightOutput('先写一个要总结的问题，或在群聊里发过消息。', true); return; }
  const btn = $('#hsReflectBtn');
  const oldLabel = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '总结中…'; }
  try {
    const res = await window.api.hindsightReflect({ roomId: r.id, query: q });
    if (!res || !res.ok) {
      // A reflect failure may simply mean "nothing relevant stored yet"; it is
      // reported as-is and does not flip the connection badge.
      setHindsightOutput('记忆总结失败：' + String((res && res.error) || '未知错误'), true);
      return;
    }
    setHindsightOutput('记忆库 ' + (res.bankId || '') + ' · 基于长期记忆的总结\n\n'
      + (String(res.text || '').trim() || '服务返回了空总结。'));
  } catch (err) {
    setHindsightOutput('记忆总结失败：' + String(err && err.message || err), true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldLabel; }
  }
}

async function statsHindsight() {
  const r = room();
  if (!r) { toast('先新建一个群聊'); return; }
  const btn = $('#hsStatsBtn');
  const oldLabel = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '查询中…'; }
  try {
    const res = await window.api.hindsightStats({ roomId: r.id });
    if (!res || !res.ok) {
      setHindsightOutput('读取记忆库状态失败：' + String((res && res.error) || '未知错误'), true);
      return;
    }
    const q = res.queue || {};
    const lines = [
      '记忆库：' + (res.bankId || ''),
      '本机写入队列：排队 ' + (q.queued || 0) + ' · 已写入 ' + (q.retained || 0)
        + ' · 失败 ' + (q.failed || 0) + ' · 丢弃 ' + (q.dropped || 0),
      '',
      '服务端统计：',
      JSON.stringify(res.stats || {}, null, 2),
    ];
    setHindsightOutput(lines.join('\n'));
  } catch (err) {
    setHindsightOutput('读取记忆库状态失败：' + String(err && err.message || err), true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldLabel; }
  }
}

/** Replace one mirrored memory row with the main process's authoritative copy. */
function adoptMemoryItem(item) {
  if (!item || !item.id) return;
  const list = memListFor(S.memScope, room());
  const idx = list.findIndex((m) => m.id === item.id);
  if (idx !== -1) list[idx] = item; else list.push(item);
}

async function memoryPatch(id, patch) {
  const r = room();
  try {
    const res = await window.api.memoryUpdate({
      scope: S.memScope, roomId: r ? r.id : undefined, id, patch,
    });
    if (!res || !res.ok) { toast((res && res.error) || '更新失败'); return false; }
    adoptMemoryItem(res.item);
    if (S.memEditing === id) S.memEditing = '';
    renderMemory();
    return true;
  } catch (err) {
    toast('更新失败：' + String(err && err.message || err));
    return false;
  }
}

async function memoryDelete(id) {
  const r = room();
  try {
    const res = await window.api.memoryRemove({
      scope: S.memScope, roomId: r ? r.id : undefined, id,
    });
    if (!res || !res.ok) { toast((res && res.error) || '删除失败'); return; }
    const list = memListFor(S.memScope, r);
    const idx = list.findIndex((m) => m.id === id);
    if (idx !== -1) list.splice(idx, 1);
    if (S.memEditing === id) S.memEditing = '';
    renderMemory();
  } catch (err) {
    toast('删除失败：' + String(err && err.message || err));
  }
}

/* --------------------------------------------------- cross-platform context */
function shortDir(p) {
  const s = String(p || '');
  if (!s) return '未知目录';
  const parts = s.split(/[/\\]/).filter(Boolean);
  return parts.length > 1 ? '…/' + parts.slice(-2).join('/') : s;
}

function renderContextSources() {
  const box = $('#ctxSources');
  const list = S.ctx.sources || [];
  if (!list.length) {
    // A first run may still be scanning the disk. Saying "读取中…" is honest and
    // tells the user the click did something; an empty strip looks broken. If
    // the scan itself failed, say that instead of pretending nothing exists.
    box.innerHTML = S.ctx.sourcesLoading
      ? '<div class="empty">正在读取各平台的历史会话…</div>'
      : S.ctx.sourcesError
        ? '<div class="empty">来源扫描失败：' + escapeHtml(S.ctx.sourcesError) + '</div>'
        : '<div class="empty">没有检测到可读的会话来源。</div>';
    return;
  }
  box.innerHTML = list.map((s) => {
    const on = s.id === S.ctx.source ? ' active' : '';
    const dim = s.available ? '' : ' style="opacity:.45"';
    // A platform whose store this build cannot read is labelled "不可读", not
    // "0 条": a zero looks like an empty account, which is a different claim.
    // "部分" means only a secondary journal is readable (e.g. 豆包工作 chat DBs
    // are encrypted); the count is real but is not a chat message count.
    // A failed count is "读取失败", never a fake zero.
    const badge = s.readable === false
      ? '不可读'
      : s.countError
        ? '读取失败'
        : (s.partial ? '部分 ' : '') + String(s.count || 0);
    const tip = [s.note || ''];
    if (s.partial) tip.push('仅部分数据可读');
    if (s.countError) tip.push('统计失败：' + s.countError);
    // Keep a source clickable when its store exists but counting failed: the
    // session request carries the real error the user needs to see.
    const clickable = s.available || (s.exists && s.countError);
    return '<button class="chip' + on + '" data-src="' + escapeHtml(s.id) + '"' + dim +
      (clickable ? '' : ' disabled') +
      ' title="' + escapeHtml(tip.filter(Boolean).join('\n')) + '">' + escapeHtml(s.label) +
      '<span class="n">' + escapeHtml(badge) + '</span></button>';
  }).join('');
}

function renderContextSessions() {
  const box = $('#ctxSessions');
  const list = S.ctx.sessions || [];
  if (S.ctx.loading) {
    box.innerHTML = '<div class="empty">读取中…</div>';
    return;
  }
  if (S.ctx.error) {
    box.innerHTML = '<div class="empty">读取失败：' + escapeHtml(S.ctx.error) + '</div>';
    return;
  }
  if (!list.length) {
    box.innerHTML = '<div class="empty">这个来源没有可读的会话。</div>';
    return;
  }
  const note = S.ctx.note
    ? '<div class="empty" style="text-align:left;padding:8px 2px">' + escapeHtml(S.ctx.note) + '</div>'
    : '';
  box.innerHTML = note + list.map((s) => `
    <div class="ctx-row">
      <div class="body">
        <div class="title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</div>
        <div class="meta">${escapeHtml(shortDir(s.dir))} · ${s.messages} 条 · ${fmtDay(s.ts)}</div>
      </div>
      <button data-import="${escapeHtml(s.id)}">导入</button>
    </div>`).join('');
}

function renderImported() {
  const r = room();
  const list = (r && r.context) || [];
  $('#ctxNote').innerHTML = list.length
    ? '已导入 ' + list.length + ' 段，会注入每次对话。'
    : '还没有导入。上面选一个来源，或从别的机器导入文件。';
  $('#ctxImported').innerHTML = list.slice().reverse().map((c) => `
    <div class="ctx-row">
      <div class="body">
        <div class="title" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</div>
        <div class="meta">${escapeHtml(c.sourceLabel)} · ${c.messages.length} 条 · ${fmtBytes(c.chars || 0)}</div>
      </div>
      <button class="x" data-remove="${escapeHtml(c.id)}" title="移除">×</button>
    </div>`).join('');
}

async function loadContextSessions(sourceId) {
  S.ctx.source = sourceId;
  S.ctx.loading = true;
  S.ctx.error = '';
  S.ctx.note = '';
  const seq = ++S.ctx.requestSeq;
  const src = (S.ctx.sources || []).find((s) => s.id === sourceId);
  if (src && src.partial) S.ctx.note = src.note || '这个来源只有部分数据可读。';
  renderContextSources();
  renderContextSessions();
  try {
    const res = await window.api.ctxSessions({ sourceId, limit: 20 });
    // A slow earlier request must not overwrite the source the user has since
    // clicked. Without this guard the last response wins, not the last click.
    if (seq !== S.ctx.requestSeq || S.ctx.source !== sourceId) return;
    if (Array.isArray(res)) {
      S.ctx.sessions = res;
    } else if (res && res.ok) {
      S.ctx.sessions = res.sessions || [];
      if (res.partial && !S.ctx.note) S.ctx.note = '这个来源只有部分数据可读。';
    } else {
      S.ctx.sessions = [];
      S.ctx.error = (res && res.error) || '读取失败';
    }
  } catch (err) {
    if (seq !== S.ctx.requestSeq || S.ctx.source !== sourceId) return;
    S.ctx.sessions = [];
    S.ctx.error = String(err && err.message || err);
  } finally {
    if (seq === S.ctx.requestSeq) {
      S.ctx.loading = false;
      renderContextSessions();
    }
  }
}

async function refreshContext(force) {
  if (!S.ctx.sources || force) {
    S.ctx.sourcesLoading = true;
    S.ctx.sourcesError = '';
    renderContextSources();
    try {
      const res = await window.api.ctxSources();
      if (Array.isArray(res)) {
        S.ctx.sources = res;
      } else if (res && res.ok) {
        S.ctx.sources = res.sources || [];
      } else {
        S.ctx.sources = [];
        S.ctx.sourcesError = (res && res.error) || '来源扫描失败';
      }
    } catch (err) {
      S.ctx.sources = [];
      S.ctx.sourcesError = String(err && err.message || err);
    }
    S.ctx.sourcesLoading = false;
  }
  const usable = (S.ctx.sources || []).filter((s) => s.available || (s.exists && s.countError));
  if (!S.ctx.source && usable.length) S.ctx.source = usable[0].id;
  // The previously selected source may be gone on refresh; don't leave the
  // pane pointing at a chip that no longer exists.
  if (S.ctx.source && !(S.ctx.sources || []).some((s) => s.id === S.ctx.source)) {
    S.ctx.source = usable.length ? usable[0].id : '';
  }
  renderContextSources();
  if (S.ctx.source) await loadContextSessions(S.ctx.source);
  else { S.ctx.sessions = []; S.ctx.error = ''; renderContextSessions(); }
  renderImported();
}

function adoptRoom(updated) {
  if (!updated || !S.state) return;
  const i = (S.state.rooms || []).findIndex((r) => r.id === updated.id);
  if (i !== -1) S.state.rooms[i] = updated;
}

/**
 * Every context action goes through here. These buttons used to fail silently:
 * a rejected IPC (or a handler that threw) left the button looking dead with
 * no message, which is exactly what was reported. One guard covers busy state,
 * exceptions, and a visible error toast.
 */
async function withCtxAction(btn, busyText, fn) {
  if (S.ctx.actionBusy) return;
  S.ctx.actionBusy = true;
  const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; if (busyText) btn.textContent = busyText; }
  try {
    await fn();
  } catch (err) {
    toast('操作失败：' + String(err && err.message || err));
  } finally {
    S.ctx.actionBusy = false;
    // The row may have been re-rendered while we waited; touching a detached
    // node is harmless but a live one must go back to its normal label.
    if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = old; }
  }
}

async function importSession(sessionId, btn) {
  await withCtxAction(btn, '导入中…', async () => {
    const r = room();
    const res = await window.api.ctxImport({ sourceId: S.ctx.source, sessionId, roomId: r ? r.id : undefined });
    if (!res || !res.ok) { toast((res && res.error) || '导入失败'); return; }
    adoptRoom(res.room);
    renderImported();
    toast('已导入 ' + res.entry.messages.length + ' 条');
  });
}

async function importContextFile() {
  const btn = $('#ctxImportFile');
  await withCtxAction(btn, '选择文件…', async () => {
    const r = room();
    const res = await window.api.ctxImportFile(r ? r.id : undefined);
    if (!res || res.canceled) return;
    if (!res.ok) { toast(res.error || '导入失败'); return; }
    adoptRoom(res.room);
    renderImported();
    const bits = [res.messages + ' 条消息'];
    if (res.merged && res.merged.addedMemory.length) bits.push('群聊记忆 +' + res.merged.addedMemory.length);
    if (res.merged && res.merged.addedGlobal.length) bits.push('全局记忆 +' + res.merged.addedGlobal.length);
    if (res.merged && res.merged.addedTasks.length) bits.push('待办 +' + res.merged.addedTasks.length);
    if (res.hindsightBank) bits.push('记忆库 ' + res.hindsightBank);
    toast('已导入：' + bits.join('，'));
  });
}

async function exportContextFile() {
  const btn = $('#ctxExport');
  await withCtxAction(btn, '准备中…', async () => {
    const r = room();
    const res = await window.api.ctxExport(r ? r.id : undefined);
    if (!res || res.canceled) return;
    if (!res.ok) { toast(res.error || '导出失败'); return; }
    toast('已导出 ' + res.messages + ' 条消息'
      + (res.hindsightBank ? '，记忆库 ' + res.hindsightBank : ''));
  });
}

function renderPermissions() {
  const r = room();
  const list = ((r && r.permissions) || []).slice().reverse();
  const note = $('#permNote');
  const auto = (S.state.settings || {}).autoApprove;
  note.innerHTML = list.length
    ? '共 ' + list.length + ' 条工具调用记录。当前策略：<b style="color:var(--o500)">' +
      (auto ? '自动放行' : '逐项确认') + '</b>'
    : '还没有工具调用记录。';

  const box = $('#permList');
  if (!list.length) {
    box.innerHTML = '<div class="pane-empty"><b>还没有工具调用记录</b><span>助手执行命令或修改文件时，授权策略会记录在这里。</span></div>';
    renderPanelBadges();
    return;
  }
  box.innerHTML = list.slice(0, 200).map((p) => `
    <div class="perm-row">
      <div class="pt">
        <span>${escapeHtml(p.tool || 'tool')}</span>
        <span class="pol ${p.autoApprove ? 'auto' : ''}">${p.autoApprove ? '自动放行' : '逐项确认'}</span>
        <span style="margin-left:auto;color:var(--fg-4)">${fmtTime(p.ts)}</span>
      </div>
      ${p.detail ? '<div class="pd">' + escapeHtml(p.detail) + '</div>' : ''}
      <div class="pw">${escapeHtml(p.assistant || '')}${p.agent ? ' · ' + escapeHtml(p.agent) : ''}</div>
    </div>`).join('');
}

function renderDeliveries() {
  const r = room();
  const all = roomMessages().filter((m) => m.kind === 'delivery');
  const pending = all.filter((m) => (m.meta && m.meta.status) === 'pending');
  const box = $('#deliveryList');
  $('#deliveryNote').innerHTML = all.length
    ? '待核对 <b style="color:var(--o500)">' + pending.length + '</b> / 共 ' + all.length + ' 次交付'
    : '还没有交付记录。';

  if (!all.length) {
    box.innerHTML = '<div class="pane-empty"><b>还没有交付记录</b><span>发送任务后，每次改动的文件、验收结论和确认按钮会汇总在这里。</span></div>';
    renderPanelBadges();
    return;
  }
  box.innerHTML = all.slice().reverse().slice(0, 60).map((m) => {
    const meta = m.meta || {};
    const files = meta.files || { total: 0 };
    const status = meta.status || 'pending';
    const v = meta.verdict;
    const failed = meta.ok === false;
    return `<div class="dcard ${status === 'pending' ? '' : 'done'}" data-id="${escapeHtml(m.id)}">
      <div class="dh">
        <span>${files.total} 个文件</span>
        ${v ? `<span class="verdict ${escapeHtml(v.verdict)}" style="margin-left:auto">${VERDICT_LABEL[v.verdict] || v.verdict}</span>` : '<span style="margin-left:auto"></span>'}
        <span class="dstatus ${failed ? 'rejected' : escapeHtml(status)}">${failed ? '未完成' : (STATUS_LABEL[status] || status)}</span>
      </div>
      <div class="dm">${escapeHtml((meta.userText || '').slice(0, 70) || '(无摘要)')}</div>
      <div class="dm">${fmtDay(m.ts)} ${fmtTime(m.ts)}</div>
    </div>`;
  }).join('');
  renderPanelBadges();
}

function renderEnv() {
  const installed = S.agents.filter((a) => a.installed);
  // One number. Which agent, which version and where it came from belong in
  // 诊断, not repeated under every list in the window.
  $('#envInfo').innerHTML = installed.length
    ? installed.length + ' 个智能体可用'
    : '没有可用的智能体';
}

function renderProject() {
  const r = room();
  const dir = (r && r.projectDir) || '';
  let label = '未绑定项目目录';
  if (dir) {
    const parts = dir.split(/[/\\]/).filter(Boolean);
    label = parts.length > 1 ? '…/' + parts.slice(-2).join('/') : dir;
  }
  $('#projectLabel').textContent = label;
  $('#projectChip').title = dir || '点击选择项目目录';
  $('#projectDot').classList.toggle('on', !!dir);
  $('#roomName').textContent = (r && r.name) || '项目群聊';
}

/**
 * Discover a CLI's models once and cache the real result. An empty list is
 * meaningful: either the CLI cannot enumerate models (modelNote explains it)
 * or discovery failed; the picker stays typeable either way, and says so.
 */
function ensureComposerModels(agentId) {
  const cache = S.composer.models[agentId];
  const ttl = cache && cache.error ? 30 * 1000 : 5 * 60 * 1000;
  if (cache && (cache.loading || Date.now() - cache.at < ttl)) return;
  const seq = ++S.composer.modelsSeq;
  S.composer.models[agentId] = {
    loading: true, at: Date.now(), models: (cache && cache.models) || [], seq,
  };
  window.api.models(agentId).then((list) => {
    const cur = S.composer.models[agentId];
    if (!cur || cur.seq !== seq) return; // a newer request owns the cache
    const rows = Array.isArray(list) ? list.filter((m) => typeof m === 'string' && m) : [];
    S.composer.models[agentId] = { loading: false, at: Date.now(), models: rows, error: '', seq };
    const a = composerAssistant();
    if (a && a.agentId === agentId) renderComposer();
  }).catch((err) => {
    const cur = S.composer.models[agentId];
    if (!cur || cur.seq !== seq) return;
    S.composer.models[agentId] = {
      loading: false, at: Date.now(), models: (cur.models || []),
      error: String((err && err.message) || err), seq,
    };
    const a = composerAssistant();
    if (a && a.agentId === agentId) renderComposer();
  });
}

function renderComposer() {
  const sel = $('#pickAssistant');
  const modelSel = $('#pickModel');
  const custom = $('#pickModelCustom');
  if (!sel || !modelSel) return;
  const r = room();
  const busy = !!r && roomRunning(r.id);
  const attachBtn = $('#attachBtn');
  if (attachBtn) {
    attachBtn.disabled = busy;
    attachBtn.title = busy
      ? '这个群聊正在运行，等这一轮结束再加附件'
      : '添加附件：也可以直接粘贴，或把文件拖进输入框';
  }

  const list = assistants();
  const a = composerAssistant();
  sel.innerHTML = list.length
    ? list.map((x) => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.name)} · ${ROLE_LABEL[x.role] || '成员'}</option>`).join('')
    : '<option value="">还没有助手</option>';
  sel.disabled = busy || !list.length;
  sel.title = list.length ? '选择本轮由哪个助手回答；在输入框里 @名字 仍然优先' : '先新建一个助手';
  if (a) sel.value = a.id;

  if (!a) {
    modelSel.innerHTML = '<option value="">先新建助手</option>';
    modelSel.disabled = true;
    modelSel.title = '';
    if (custom) { custom.hidden = true; custom.value = ''; }
    return;
  }

  let options = [];
  let placeholder = '';
  let disabled = busy;
  let title = '';
  const prov = a.agentId === 'api' ? providerOf(a.providerId) : null;
  const ag = a.agentId === 'api' ? null : agentOf(a.agentId);

  if (a.agentId === 'api') {
    if (!prov) {
      disabled = true;
      placeholder = '接入已删除';
      title = '这个助手引用的模型接入已不存在，到设置里重新选择。';
    } else {
      options = (prov.models || []).filter((m) => typeof m === 'string' && m);
      const def = prov.defaultModel || options[0] || '';
      placeholder = def ? '默认：' + def : '输入或选择模型';
      title = '接入「' + prov.name + '」' + (def ? '，默认模型：' + def : '') + '。留空使用默认。';
    }
  } else if (!ag) {
    disabled = true;
    placeholder = '未知 CLI';
    title = '这个助手使用的 CLI 已不在支持列表。';
  } else if (!ag.installed) {
    disabled = true;
    placeholder = (ag.label || a.agentId) + ' 未安装';
    title = '本机没有找到 ' + (ag.label || a.agentId) + ' 的可执行文件。';
  } else if (ag.modelSupported === false) {
    disabled = true;
    placeholder = '该 CLI 不支持选模型';
    title = ag.modelNote || ((ag.label || a.agentId) + ' 的命令行没有模型参数。');
  } else {
    const cache = S.composer.models[a.agentId];
    ensureComposerModels(a.agentId);
    if (cache && cache.models.length) options = cache.models;
    const def = a.model || (options.length ? options[0] : '');
    if (cache && cache.loading && !options.length) {
      placeholder = '正在读取模型列表…';
      title = '正在向 ' + (ag.label || a.agentId) + ' 查询可用的模型。';
    } else {
      placeholder = def ? '默认：' + def : '输入模型名';
      title = ag.modelNote || ((ag.label || a.agentId) + ' 的模型名；留空使用默认。');
      if (cache && cache.error) title += ' 读取模型列表失败：' + cache.error;
    }
  }

  if (disabled) {
    modelSel.innerHTML = '<option value="">' + escapeHtml(placeholder || '不可用') + '</option>';
    modelSel.disabled = true;
    modelSel.title = title;
    S.composer.customMode = false;
    if (custom) { custom.hidden = true; custom.disabled = true; custom.value = ''; }
    return;
  }

  const pinned = roomModelFor(a);
  const seen = new Set();
  const items = [];
  for (const m of options) {
    const v = String(m || '').trim();
    if (!v || v === '__custom__' || seen.has(v)) continue;
    seen.add(v);
    items.push(v);
  }
  // A room can pin a model that the CLI no longer enumerates (offline, renamed).
  // Keep showing the persisted truth instead of silently dropping the selection.
  if (pinned && pinned !== '__custom__' && !seen.has(pinned)) items.unshift(pinned);
  // API providers with a fetched model list only accept those exact IDs in
  // main, so offering a free-text entry there would be a dead button. CLI
  // adapters accept any syntactically valid model name, and a provider whose
  // /models failed has no list to choose from — both keep the custom entry.
  const allowCustom = a.agentId !== 'api' || !options.length;
  modelSel.innerHTML = '<option value="">' + escapeHtml(placeholder || '默认') + '</option>'
    + items.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('')
    + (allowCustom ? '<option value="__custom__">自定义模型…</option>' : '');
  modelSel.disabled = false;
  modelSel.title = title;
  modelSel.value = pinned;
  if (custom) {
    custom.hidden = !S.composer.customMode;
    custom.disabled = !S.composer.customMode;
    if (S.composer.customMode) {
      custom.value = pinned;
      custom.placeholder = '输入模型名，回车保存';
      custom.title = title;
    } else {
      custom.value = '';
    }
  }
}

const MODE_DESC = {
  single: '单发 · 一位助手回答',
  relay: '接力 · 后者读取前者产出',
  'build-review': '制作 + 验收 · 未通过返工一次',
};
const MODE_HINT = {
  single: '一个助手回答，可用 @名字 指定',
  relay: '按顺序接力，后者看到前者的产出；@ 点名可只让被点的人接力',
  'build-review': '一个制作，另一个独立验收，未通过返工一次',
};

/** Small count badges on the right-panel tabs, derived from the same state. */
function renderPanelBadges() {
  const tabs = $('#rightTabs');
  if (!tabs) return;
  const r = room();
  const msgs = roomMessages();
  const pendingDeliveries = msgs.filter((m) => m.kind === 'delivery' && m.meta && m.meta.status === 'pending').length;
  const openNotes = ((r && r.annotations) || []).filter((a) => a.status === 'open').length;
  const openTasks = (S.state.tasks || []).filter((t) => (!r || t.roomId === r.id) && t.status !== 'done').length;
  const pendingMem = memListFor('room', r).filter((m) => m.status === 'pending').length;
  const perms = ((r && r.permissions) || []).length;
  const counts = {
    deliveries: [pendingDeliveries, '待核对交付'],
    isolation: [openNotes, '待发送批注'],
    tasks: [openTasks, '未完成待办'],
    memory: [pendingMem, '待确认记忆'],
    perms: [0, '工具调用记录'], // a raw history count is noisy; keep the tab clean
  };
  Object.keys(counts).forEach((name) => {
    const tab = $$('.rtab', tabs).find((b) => b.dataset.pane === name);
    if (!tab) return;
    const [n, label] = counts[name];
    let badge = tab.querySelector('.cnt');
    if (n > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'cnt';
        tab.appendChild(badge);
      }
      badge.textContent = String(n);
      badge.title = n + ' ' + label;
    } else if (badge) {
      badge.remove();
    }
  });
}

function renderAll() {
  applyLayout();
  renderProject();
  renderRooms();
  renderAssistants();
  renderComposer();
  renderMessages();
  renderTasks();
  renderMemory();
  renderHindsightStatus();
  renderPermissions();
  renderDeliveries();
  renderImported();
  renderEnv();
  renderWorktree();
  renderInboxBadge();
  renderPanelBadges();
  syncTerminalUi();
  $$('.mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === S.mode));
  const modeHint = $('#composerModeHint');
  if (modeHint) modeHint.textContent = MODE_DESC[S.mode] || '';
}

/* ------------------------------------------------------------------- events */
/**
 * Phase text belongs to a room. A background room's phase is remembered but
 * only painted when that room is visible; otherwise switching into a running
 * room would show the previous room's "正在读取文件" line.
 */
function setPhase(text, roomId) {
  const r = room();
  const id = String(roomId || (r && r.id) || '');
  if (!id) return;
  if (text) S.phaseByRoom.set(id, text);
  else S.phaseByRoom.delete(id);
  if (!isActiveRoom({ roomId: id })) return;
  const now = text ? (S.phaseByRoom.get(id) || '') : '';
  const bar = $('#phaseBar');
  if (!bar) return;
  if (!now) { bar.hidden = true; return; }
  bar.hidden = false;
  $('#phaseText').textContent = now;
}

/** Keep a partial assistant message in S.state so a room switch can render it. */
function streamMessage(ev) {
  const r = roomById(ev.roomId);
  if (!r) return null;
  let m = r.messages.find((x) => x.id === ev.messageId);
  if (!m) {
    m = {
      id: ev.messageId, role: 'assistant', assistantId: ev.assistantId,
      name: ev.name, text: '', ts: Date.now(), status: 'running', meta: {},
    };
    r.messages.push(m);
  }
  return m;
}

/** Small transient line for warnings the main process reports. */
function noticeEl(text, level) {
  const el = document.createElement('div');
  el.className = 'msg notice';
  el.innerHTML = `<div class="body"><div class="bubble${level === 'warn' ? ' notice-warn' : ''}">${escapeHtml(text)}</div></div>`;
  return el;
}

function roomById(id) {
  if (!id) return room();
  return (S.state.rooms || []).find((r) => r.id === id) || null;
}

/** A chat event belongs to the room it names; never apply it to another one. */
function isActiveRoom(ev) {
  const r = room();
  return !ev.roomId || (!!r && r.id === ev.roomId);
}

function syncMessage(m, roomId) {
  const r = roomById(roomId);
  if (!r) return;
  const idx = r.messages.findIndex((x) => x.id === m.id);
  if (idx >= 0) r.messages[idx] = m;
  else r.messages.push(m);
}

/**
 * Streaming placeholders own a pending animation frame. Dropping them without
 * cancelling that frame would let it paint into a detached node after the
 * whole message list has already been rebuilt.
 */
function dropStream(id) {
  const st = S.streaming.get(id);
  if (st) {
    if (st.raf) cancelAnimationFrame(st.raf);
    if (st.timer) clearTimeout(st.timer);
  }
  S.streaming.delete(id);
}

function dropAllStreams() {
  for (const st of S.streaming.values()) {
    if (st.raf) cancelAnimationFrame(st.raf);
    if (st.timer) clearTimeout(st.timer);
  }
  S.streaming.clear();
}

function handleEvent(ev) {
  switch (ev.type) {
    case 'user_message': {
      syncMessage(ev.message, ev.roomId);
      if (!isActiveRoom(ev)) break;
      const box = $('#messages');
      if (box.querySelector('.empty, .onboard')) box.innerHTML = '';
      box.appendChild(messageEl(ev.message));
      scrollBottom(true);
      break;
    }
    case 'assistant_start': {
      // Always mirror the placeholder into S.state. A room that is not visible
      // still accumulates its answer, so switching into it shows live text
      // instead of an empty bubble. The DOM is only built for the active room.
      const m = streamMessage(ev);
      if (!m) break;
      if (!roomRunning(ev.roomId)) { S.runningRooms.add(String(ev.roomId)); }
      if (!isActiveRoom(ev)) { applyRunUi(); break; }
      const box = $('#messages');
      if (box.querySelector('.empty, .onboard')) box.innerHTML = '';
      const el = messageEl(m);
      el.querySelector('.bubble').classList.add('streaming');
      box.appendChild(el);
      S.streaming.set(ev.messageId, { el, text: m.text || '', tools: new Set(), raf: 0, timer: 0 });
      applyRunUi();
      scrollBottom(true);
      break;
    }
    case 'assistant_delta': {
      const m = streamMessage(ev);
      if (!m) break;
      m.text = (m.text || '') + ev.text;
      const st = S.streaming.get(ev.messageId);
      if (!st) break; // background room: S.state already carries the text
      st.text += ev.text;
      // Re-parsing the whole markdown buffer per token is quadratic and can
      // starve the UI on a fast stream. Coalesce updates to one paint per
      // animation frame; assistant_end still renders the final exact text.
      // A timeout backs up the frame: an occluded window throttles rAF, and a
      // live answer must not freeze just because the user switched apps.
      if (!st.raf && !st.timer) {
        const flush = () => {
          if (st.timer) { clearTimeout(st.timer); st.timer = 0; }
          if (st.raf) { cancelAnimationFrame(st.raf); st.raf = 0; }
          const bubble = st.el.querySelector('.bubble');
          if (bubble) bubble.innerHTML = renderMd(st.text);
          decorateCodeBlocks(st.el);
          scrollBottom(false);
        };
        st.raf = requestAnimationFrame(flush);
        st.timer = setTimeout(flush, 80);
      }
      break;
    }
    case 'assistant_reset': {
      // The turn restarted on a fallback model. Keeping the abandoned partial
      // answer visible would mix two different models' output in one bubble.
      const m = roomById(ev.roomId)
        && roomById(ev.roomId).messages.find((x) => x.id === ev.messageId);
      if (m) m.text = '';
      const st = S.streaming.get(ev.messageId);
      if (!st) break;
      if (st.raf) { cancelAnimationFrame(st.raf); st.raf = 0; }
      if (st.timer) { clearTimeout(st.timer); st.timer = 0; }
      st.text = '';
      st.tools.clear();
      const bubble = st.el.querySelector('.bubble');
      if (bubble) bubble.innerHTML = '';
      const tools = st.el.querySelector('.tools');
      if (tools) tools.remove();
      break;
    }
    case 'assistant_tool': {
      const st = S.streaming.get(ev.messageId);
      if (!st) break;
      st.tools.add(ev.name + (ev.detail ? ' · ' + ev.detail : ''));
      const foot = st.el.querySelector('.msg-foot');
      const existing = st.el.querySelector('.tools');
      const html = Array.from(st.tools).slice(-6)
        .map((t) => `<span class="tool">${escapeHtml(t)}</span>`).join('');
      if (existing) existing.innerHTML = html;
      else if (foot) foot.insertAdjacentHTML('beforeend', `<span class="tools">${html}</span>`);
      break;
    }
    case 'assistant_status': {
      // Status lines ("换用备用模型…") are useful while the turn is running.
      // They are shown in the phase bar of the owning room, not persisted.
      if (!ev.text) break;
      setPhase(ev.text, ev.roomId);
      break;
    }
    case 'assistant_end': {
      // Always update the state, even for another room. The DOM is only
      // touched for the visible room, and the final message is rendered even
      // if the stream placeholder is gone (window reloaded mid-run).
      const msgId = ev.messageId || (ev.message && ev.message.id);
      syncMessage(ev.message, ev.roomId);
      if (!isActiveRoom(ev)) { dropStream(msgId); renderInboxBadge(); break; }
      const st = S.streaming.get(msgId);
      const box = $('#messages');
      const next = messageEl(ev.message);
      const existing = box.querySelector('.msg[data-id="' + msgId + '"]');
      if (st && st.el.isConnected) {
        st.el.replaceWith(next);
        // A second node for the same message can survive a re-render race;
        // leaving it behind would print the same answer twice.
        if (existing && existing !== st.el) existing.remove();
      } else if (existing) existing.replaceWith(next);
      else {
        if (box.querySelector('.empty, .onboard')) box.innerHTML = '';
        box.appendChild(next);
      }
      dropStream(msgId);
      renderInboxBadge();
      scrollBottom(false);
      break;
    }
    case 'verdict': {
      const r = roomById(ev.roomId);
      if (r) {
        const m = r.messages.find((x) => x.id === ev.messageId);
        if (m) {
          m.meta = m.meta || {};
          m.meta.verdict = ev.verdict;
        }
      }
      renderInboxBadge();
      if (!isActiveRoom(ev)) break;
      const el = document.querySelector(`.msg[data-id="${ev.messageId}"]`);
      if (el) {
        const extra = el.querySelector('.extra');
        if (extra) {
          extra.querySelectorAll('.verdict').forEach((x) => x.remove());
          extra.insertAdjacentHTML('afterbegin', verdictBadge(ev.verdict));
        }
      }
      break;
    }
    case 'delivery': {
      syncMessage(ev.message, ev.roomId);
      renderInboxBadge();
      if (!isActiveRoom(ev)) break;
      const box = $('#messages');
      if (box.querySelector('.empty, .onboard')) box.innerHTML = '';
      box.appendChild(deliveryEl(ev.message));
      scrollBottom(false);
      renderDeliveries();
      renderRooms();
      break;
    }
    case 'memory_candidate': {
      // A successful run may leave a pending memory candidate. It is not
      // active until the user confirms it, so this only mirrors the row.
      const r = roomById(ev.roomId);
      if (r && ev.item) {
        r.memory = r.memory || [];
        const idx = r.memory.findIndex((m) => m.id === ev.item.id);
        if (idx !== -1) r.memory[idx] = ev.item; else r.memory.push(ev.item);
      }
      if (isActiveRoom(ev) && $('#pane-memory') && !$('#pane-memory').hidden) renderMemory();
      // The tab badge and the inbox both count pending candidates; when the
      // memory pane is hidden neither used to refresh, so a new candidate was
      // invisible until the user happened to open that pane.
      renderPanelBadges();
      renderInboxBadge();
      break;
    }
    case 'permission': {
      const r = roomById((ev.entry && ev.entry.roomId) || ev.roomId);
      if (r) {
        r.permissions = r.permissions || [];
        if (!r.permissions.some((p) => p.id === ev.entry.id)) r.permissions.push(ev.entry);
        if (isActiveRoom(ev) && $('#pane-perms') && !$('#pane-perms').hidden) renderPermissions();
      }
      break;
    }
    case 'hindsight_recall': {
      // Report only what the main process actually got back. A skipped recall
      // is not a connection failure, and a failed one is not silently dropped.
      noteHindsightActivity(ev.roomId, {
        lastRecall: {
          ok: !!ev.ok, items: Number(ev.items) || 0, cached: !!ev.cached,
          skipped: ev.skipped || '', error: ev.error || '', at: Date.now(),
        },
      });
      if (ev.ok && !ev.skipped) { S.hindsight.status = 'ok'; S.hindsight.message = ''; }
      else if (!ev.ok && ev.error) { S.hindsight.status = 'error'; S.hindsight.message = String(ev.error); }
      // A background room's recall must not rewrite the visible room's line.
      if (!ev.skipped && isActiveRoom(ev)) renderHindsightStatus();
      break;
    }
    case 'hindsight_retain': {
      // `queued` means accepted by the local write queue, not written yet.
      const lastRetain = ev.queued
        ? { queued: true, jobKind: ev.kind || ev.jobKind || 'turn', at: Date.now() }
        : {
          ok: !!ev.ok, error: ev.error || '', documentId: ev.documentId || '',
          jobKind: ev.jobKind || 'turn', at: Date.now(),
        };
      noteHindsightActivity(ev.roomId, { lastRetain });
      if (isActiveRoom(ev)) renderHindsightStatus();
      break;
    }
    case 'phase': {
      // A phase is proof the room's run is alive; it also repairs a missed
      // assistant_start after a renderer reload.
      if (ev.roomId && !roomRunning(ev.roomId)) {
        S.runningRooms.add(String(ev.roomId));
        applyRunUi();
      }
      setPhase(ev.text || '', ev.roomId);
      break;
    }
    case 'notice': {
      if (!ev.text) break;
      if (isActiveRoom(ev)) {
        const box = $('#messages');
        if (box.querySelector('.empty, .onboard')) box.innerHTML = '';
        box.appendChild(noticeEl(ev.text, ev.level));
        scrollBottom(true);
      } else {
        const r = roomById(ev.roomId);
        toast((r ? r.name + '：' : '') + ev.text);
      }
      break;
    }
    case 'worktree': {
      const r = roomById(ev.roomId);
      if (r) r.worktree = ev.worktree || null;
      renderRooms();
      renderInboxBadge();
      if (isActiveRoom(ev) && S.worktree.roomId === ev.roomId) {
        if (ev.applied) {
          S.worktree.note = '改动已应用回原项目目录。';
          toast('改动已应用到原项目目录');
        }
        if (ev.removed) {
          S.worktree.diff = null;
          S.worktree.note = '临时工作区已删除，批注一并清空。';
          toast('临时工作区已删除');
        }
        loadWorktree(true);
      }
      break;
    }
    case 'worktree_fallback': {
      if (!ev.warning) break;
      if (isActiveRoom(ev)) {
        const box = $('#messages');
        if (box.querySelector('.empty, .onboard')) box.innerHTML = '';
        box.appendChild(noticeEl(ev.warning, 'warn'));
        scrollBottom(true);
      } else {
        toast(ev.warning);
      }
      break;
    }
    case 'annotations_sent': {
      const r = roomById(ev.roomId);
      const ids = new Set((ev.ids || []).map(String));
      if (r) {
        for (const a of (r.annotations || [])) {
          if (ids.has(String(a.id))) a.status = 'sent';
        }
      }
      renderRooms();
      renderInboxBadge();
      if (isActiveRoom(ev) && S.worktree.roomId === ev.roomId) {
        if (S.worktree.diff && Array.isArray(S.worktree.diff.annotations)) {
          for (const a of S.worktree.diff.annotations) {
            if (ids.has(String(a.id))) a.status = 'sent';
          }
        }
        renderWorktree();
      }
      break;
    }
    case 'terminal_event': {
      handleTerminalEvent(ev);
      break;
    }
    case 'error': {
      if (!isActiveRoom(ev)) break;
      const box = $('#messages');
      if (box.querySelector('.empty, .onboard')) box.innerHTML = '';
      const el = document.createElement('div');
      el.className = 'msg';
      el.innerHTML = `<div class="body"><div class="bubble" style="border-color:rgba(230,162,154,.45);border-left:2px solid var(--salmon);color:var(--salmon)">${escapeHtml(ev.text)}</div></div>`;
      box.appendChild(el);
      scrollBottom(true);
      break;
    }
    case 'install_output': {
      const log = $('#installLog');
      if (log) {
        log.textContent += ev.chunk;
        log.scrollTop = log.scrollHeight;
      }
      break;
    }
    case 'idle': {
      // Only this room finished. Another room's run is still allowed to be
      // going, and its stop button/phase must stay untouched.
      if (ev.roomId) {
        setRoomRunning(ev.roomId, false);
        setPhase('', ev.roomId);
      } else {
        S.runningRooms.clear();
        S.phaseByRoom.clear();
        applyRunUi();
      }
      break;
    }
  }
}

/* ------------------------------------------- chat <-> persistent terminal */
// The authoritative buffer lives in the main process. The renderer mirrors it
// by sequence number, so hiding the chat DOM never destroys either the chat
// scroll position or the shell's scrollback. One shell belongs to one room.
const MAX_TERM_BUFFER = 300 * 1024;
let termFrame = 0;
let termOpening = '';
let termComposing = false;

function termOf(roomId) {
  const key = String(roomId || '');
  if (!key) return null;
  let t = S.terminals.get(key);
  if (!t) {
    t = {
      buffer: '', seq: 0, running: false, cwd: '', shell: '', pty: false,
      note: '', dropped: 0, workdir: '', isolated: false, follow: true,
    };
    S.terminals.set(key, t);
  }
  return t;
}

function adoptTerminal(roomId, res) {
  const t = termOf(roomId);
  if (!t || !res) return t;
  t.buffer = String(res.buffer || '');
  t.seq = Number(res.seq) || 0;
  t.running = !!res.running;
  t.cwd = String(res.cwd || '');
  t.shell = String(res.shell || '');
  t.pty = !!res.pty;
  t.note = String(res.note || '');
  t.dropped = Number(res.dropped) || 0;
  if (res.workdir !== undefined) t.workdir = String(res.workdir || '');
  if (res.isolated !== undefined) t.isolated = !!res.isolated;
  return t;
}

function appendTerminal(roomId, chunk, seq) {
  const t = termOf(roomId);
  if (!t) return;
  if (chunk) {
    t.buffer += String(chunk);
    if (t.buffer.length > MAX_TERM_BUFFER) {
      const cut = t.buffer.length - MAX_TERM_BUFFER;
      t.buffer = t.buffer.slice(cut);
      t.dropped += cut;
    }
  }
  t.running = true;
  if (seq) t.seq = Math.max(t.seq, Number(seq) || 0);
}

function scheduleTermPaint(roomId) {
  if (S.view !== 'terminal') return;
  const r = room();
  if (!r || String(r.id) !== String(roomId)) return;
  if (termFrame) return;
  termFrame = requestAnimationFrame(() => {
    termFrame = 0;
    paintTerminal();
  });
}

/**
 * The shell emits ANSI cursor/color sequences and uses CR/backspace to redraw
 * prompts and progress bars. A <pre> cannot interpret those, so show the text
 * a real terminal would leave on screen: strip escape sequences, let CR
 * overwrite the current line and apply backspaces.
 */
function plainTerminal(raw) {
  let s = String(raw || '');
  s = s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  s = s.replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '');
  s = s.replace(/\x1b[()][A-Za-z0-9]/g, '');
  s = s.replace(/\x1b[@-_]/g, '');
  let out = '';
  let line = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\r') {
      if (s[i + 1] === '\n') {
        out += line.join('') + '\n';
        line = [];
        i++;
      } else {
        line = [];
      }
    } else if (ch === '\n') {
      out += line.join('') + '\n';
      line = [];
    } else if (ch === '\b') {
      line.pop();
    } else if (ch === '\x07') {
      // bell: no text
    } else if (ch < ' ' && ch !== '\t') {
      // other C0 controls have no printable form here
    } else {
      line.push(ch);
    }
  }
  return out + line.join('');
}

function paintTerminal() {
  const out = $('#termOut');
  if (!out) return;
  const r = room();
  if (!r) return;
  const t = termOf(r.id);
  if (!t) return;
  const shown = plainTerminal(t.buffer);
  if (out.textContent !== shown) out.textContent = shown;
  if (t.follow) out.scrollTop = out.scrollHeight;
  const title = $('#termRoom');
  if (title) title.textContent = r.name || '终端';
  const meta = $('#termMeta');
  if (meta) {
    const bits = [];
    if (t.shell) bits.push(t.shell);
    if (t.workdir) bits.push((t.isolated ? '隔离工作区' : '项目目录') + '：' + t.workdir);
    bits.push(t.running ? '运行中' : '未运行');
    meta.textContent = bits.join(' · ');
    meta.title = bits.join('\n');
  }
  const note = $('#termNote');
  if (note) {
    const bits = [t.pty ? 'pty 已连接' : (t.note || '管道模式')];
    if (t.dropped) bits.push('较早的输出已截断（' + fmtBytes(t.dropped) + '）');
    if (!t.running) bits.push('shell 未运行；点「重启」新开一个');
    note.textContent = bits.join(' · ');
  }
  const badge = $('#termIsolation');
  if (badge) {
    badge.textContent = t.isolated ? '隔离工作区' : '项目目录';
    badge.classList.toggle('iso', t.isolated);
  }
}

/** Merge one main-process terminal event; never touch another room's buffer. */
function handleTerminalEvent(ev) {
  if (!ev || !ev.roomId) return;
  const key = String(ev.roomId);
  const t = termOf(key);
  if (!t) return;
  if (ev.event === 'data' || ev.event === 'ready') {
    appendTerminal(key, ev.chunk || '', ev.seq);
  } else if (ev.event === 'exit') {
    t.running = false;
    if (ev.seq) t.seq = Math.max(t.seq, Number(ev.seq) || 0);
  }
  scheduleTermPaint(key);
}

/** Show the terminal view; the chat DOM is only hidden, never rebuilt. */
function syncTerminalUi() {
  const chat = $('#chatView');
  const view = $('#terminalView');
  if (!chat || !view) return;
  const on = S.view === 'terminal';
  chat.hidden = on;
  view.hidden = !on;
  $$('.view-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === S.view));
  if (!on) return;
  const r = room();
  if (!r) return;
  const key = String(r.id);
  paintTerminal();
  const t = S.terminals.get(key);
  if (!t) {
    ensureTerminal();
  } else if (t.running) {
    refreshTerminalMeta();
  } else {
    // After a reload the renderer may not know whether main still has a live
    // shell; ask once instead of spawning a second one.
    refreshTerminalMeta();
  }
  const input = $('#termInput');
  if (input) input.focus();
}

async function ensureTerminal() {
  const r = room();
  if (!r) { toast('先选择一个群聊'); return; }
  if (!r.projectDir) { toast('先绑定项目目录'); return; }
  const key = String(r.id);
  if (termOpening === key) return;
  termOpening = key;
  const out = $('#termOut');
  const t = termOf(key);
  if (out && !t.buffer) out.textContent = '正在启动终端…\n';
  try {
    const res = await window.api.terminalOpen(key);
    const still = room();
    if (!still || String(still.id) !== key) return;
    if (!res || !res.ok) {
      if (out) out.textContent = '终端启动失败：' + ((res && res.error) || '未知错误') + '\n';
      toast((res && res.error) || '终端启动失败');
      return;
    }
    adoptTerminal(key, res);
    paintTerminal();
    refreshTerminalMeta();
  } catch (err) {
    if (out) out.textContent = '终端启动失败：' + String(err && err.message || err) + '\n';
    toast('终端启动失败：' + String(err && err.message || err));
  } finally {
    if (termOpening === key) termOpening = '';
  }
}

async function refreshTerminalMeta() {
  const r = room();
  if (!r) return;
  const key = String(r.id);
  try {
    const res = await window.api.terminalState(key);
    if (!res || !res.ok) return;
    const still = room();
    if (!still || String(still.id) !== key) return;
    const t = termOf(key);
    if (Number(res.seq) >= t.seq) {
      adoptTerminal(key, res);
    } else {
      t.running = !!res.running;
      t.cwd = String(res.cwd || t.cwd);
      t.shell = String(res.shell || t.shell);
      t.pty = res.pty === undefined ? t.pty : !!res.pty;
      t.note = res.note || t.note;
      t.dropped = Number(res.dropped) || t.dropped;
      t.workdir = String(res.workdir || '');
      t.isolated = !!res.isolated;
    }
    paintTerminal();
  } catch (_) { /* keep the last known output; never invent a snapshot */ }
}

function termSend(data) {
  const r = room();
  if (!r || !data) return;
  window.api.terminalInput(r.id, data).then((res) => {
    if (res && res.ok === false) {
      toast(res.error || '终端没有在运行');
      const t = S.terminals.get(String(r.id));
      if (t) { t.running = false; paintTerminal(); }
    }
  }).catch((err) => toast('写入终端失败：' + String(err && err.message || err)));
}

const TERM_KEYS = {
  Enter: '\r', Backspace: '\x7f', Tab: '\t', Escape: '\x1b',
  ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D',
  Home: '\x1b[H', End: '\x1b[F', Delete: '\x1b[3~', PageUp: '\x1b[5~', PageDown: '\x1b[6~',
};

function termKeydown(e) {
  if (e.isComposing || termComposing) return;
  const r = room();
  if (!r) return;
  const key = e.key.toLowerCase();
  const mac = S.info && S.info.platform === 'darwin';
  const control = e.ctrlKey && !e.metaKey;
  if (control && key === 'c') {
    // A terminal must interrupt on Ctrl+C; copying uses Ctrl+Shift+C on
    // Windows/Linux and Cmd+C on macOS, matching a native terminal.
    e.preventDefault();
    e.stopPropagation();
    window.api.terminalInterrupt(r.id).catch(() => {});
    return;
  }
  if (mac && e.metaKey && !e.ctrlKey && key === 'c') {
    const sel = window.getSelection();
    const text = sel ? sel.toString() : '';
    if (text) {
      e.preventDefault();
      window.api.copyText(text).then(() => toast('已复制终端选中内容')).catch(() => {});
    }
    return;
  }
  if (!mac && control && e.shiftKey && key === 'c') {
    const sel = window.getSelection();
    const text = sel ? sel.toString() : '';
    if (text) {
      e.preventDefault();
      window.api.copyText(text).then(() => toast('已复制终端选中内容')).catch(() => {});
    }
    return;
  }
  if (control && !e.shiftKey && /^[a-z]$/.test(key) && key !== 'l' && key !== 'v') {
    e.preventDefault();
    e.stopPropagation();
    termSend(String.fromCharCode(key.toUpperCase().charCodeAt(0) - 64));
    return;
  }
  if (control && key === 'l') {
    e.preventDefault();
    e.stopPropagation();
    termSend('\x0c');
    return;
  }
  if (control && key === 'v') {
    // Windows/Linux paste is Ctrl+V. Let the paste event deliver the text;
    // translating the key here would send a literal "v" instead.
    return;
  }
  // Leave Cmd/Ctrl+V to the paste event, and app-level shortcuts (Cmd+W, …)
  // untouched. Option/Alt combos are likewise the OS input method's business.
  if (e.metaKey || e.altKey || (e.ctrlKey && e.shiftKey)) return;
  const seq = TERM_KEYS[e.key];
  if (seq) {
    e.preventDefault();
    e.stopPropagation();
    termSend(seq);
    return;
  }
  if (e.key.length === 1) {
    e.preventDefault();
    e.stopPropagation();
    termSend(e.key);
  }
}

function setView(view) {
  S.view = view === 'terminal' ? 'terminal' : 'chat';
  syncTerminalUi();
  updateJumpLatest();
  if (S.view === 'chat') {
    // A room switch performed while the terminal was open keeps its scroll
    // request pending until the chat has layout again.
    const box = $('#messages');
    const r = room();
    if (box && r && S.pendingScroll) applyPendingScroll(box, String(r.id));
    const input = $('#input');
    if (input) input.focus();
  }
}

/* --------------------------------------------------- isolated worktree pane */
// The diff is read from the room's own worktree, never the user's checkout.
// Annotations attach to one changed line and are injected by the main process
// into the next prompt; they only become "已发送" after a successful turn.
function annotationList() {
  if (S.worktree.diff && Array.isArray(S.worktree.diff.annotations)) {
    return S.worktree.diff.annotations;
  }
  const r = room();
  return (r && r.annotations) || [];
}

function applyAnnotations(list) {
  const r = room();
  const next = Array.isArray(list) ? list : [];
  if (r) r.annotations = next;
  if (S.worktree.diff) S.worktree.diff.annotations = next;
}

function pendingAnnotations() {
  return annotationList().filter((a) => a && a.status === 'open');
}

async function loadWorktree(force) {
  const r = room();
  if (!r) return;
  const key = String(r.id);
  const wt = S.worktree;
  if (!force && wt.roomId === key && (wt.info || wt.loading)) {
    renderWorktree();
    return;
  }
  if (!force && wt.roomId && wt.roomId !== key) {
    S.worktree = Object.assign({}, wt, {
      roomId: key, info: null, diff: null, error: '', annotate: null,
      editing: '', collapsed: new Set(),
    });
  }
  S.worktree.roomId = key;
  S.worktree.loading = true;
  S.worktree.error = '';
  if (force) S.worktree.diff = null;
  renderWorktree();
  try {
    const res = await window.api.worktreeGet(key);
    const still = room();
    if (!still || String(still.id) !== key) return;
    if (!res || !res.ok) {
      S.worktree.info = null;
      S.worktree.error = (res && res.error) || '读取隔离工作区失败';
      return;
    }
    S.worktree.info = {
      worktree: res.worktree || null,
      status: res.status || null,
      enabled: res.enabled !== false,
      root: res.root || '',
    };
    if (res.worktree && res.status && res.status.exists === false) {
      S.worktree.error = '隔离工作区目录已不存在；删除这条记录后可以重建。';
    }
  } catch (err) {
    S.worktree.error = '读取隔离工作区失败：' + String(err && err.message || err);
  } finally {
    if (room() && String(room().id) === key) {
      S.worktree.loading = false;
      renderWorktree();
      if (S.worktree.info && S.worktree.info.worktree && !S.worktree.diff) {
        loadWorktreeDiff();
      }
    }
  }
}

async function loadWorktreeDiff() {
  const r = room();
  if (!r) return;
  const key = String(r.id);
  if (S.worktree.diffLoading) return;
  S.worktree.diffLoading = true;
  S.worktree.error = '';
  renderWorktree();
  try {
    const res = await window.api.worktreeDiff(key);
    const still = room();
    if (!still || String(still.id) !== key) return;
    if (!res || !res.ok) {
      S.worktree.diff = null;
      S.worktree.error = (res && res.error) || '读取改动失败';
      return;
    }
    S.worktree.diff = res;
    if (Array.isArray(res.annotations)) applyAnnotations(res.annotations);
    renderRooms();
    renderInboxBadge();
  } catch (err) {
    S.worktree.error = '读取改动失败：' + String(err && err.message || err);
  } finally {
    if (room() && String(room().id) === key) {
      S.worktree.diffLoading = false;
      renderWorktree();
    }
  }
}

function annotationRows(file, side, line, anns) {
  const rows = [];
  const ed = S.worktree.annotate;
  for (const a of anns) {
    rows.push(`<div class="wt-ann ${escapeHtml(a.status || 'open')}" data-ann="${escapeHtml(a.id)}">
      <div class="wt-ann-text">${escapeHtml(a.text || '')}</div>
      <div class="wt-ann-meta">
        <span>${a.status === 'open' ? '待发送' : (a.status === 'sent' ? '已发送' : '已忽略')}</span>
        <button class="mini-act" data-act="ann-edit" data-id="${escapeHtml(a.id)}">编辑</button>
        <button class="mini-act no" data-act="ann-del" data-id="${escapeHtml(a.id)}">删除</button>
      </div>
    </div>`);
    if (ed && ed.id && String(ed.id) === String(a.id)) {
      rows.push(`<div class="wt-editor">
      <textarea id="wtAnnText" rows="3" placeholder="这一行哪里不对，或希望改成什么">${escapeHtml(ed.text || '')}</textarea>
      <div class="wt-editor-actions">
        <button class="ghost sm" data-act="ann-cancel" type="button">取消</button>
        <button class="primary sm" data-act="ann-save" type="button">保存批注</button>
      </div>
    </div>`);
    }
  }
  if (ed && !ed.id && ed.file === file && ed.side === side && ed.line === line) {
    rows.push(`<div class="wt-editor">
      <textarea id="wtAnnText" rows="3" placeholder="这一行哪里不对，或希望改成什么">${escapeHtml(ed.text || '')}</textarea>
      <div class="wt-editor-actions">
        <button class="ghost sm" data-act="ann-cancel" type="button">取消</button>
        <button class="primary sm" data-act="ann-save" type="button">保存批注</button>
      </div>
    </div>`);
  }
  return rows.join('');
}

function diffHtml(diff) {
  if (!diff) return '';
  const files = Array.isArray(diff.files) ? diff.files : [];
  const anns = Array.isArray(diff.annotations) ? diff.annotations : [];
  if (!files.length) {
    return '<div class="empty">这个隔离工作区还没有改动。<br>在聊天窗下指令，或直接在终端里改。</div>';
  }
  let shownLines = 0;
  const MAX_LINES = 4000;
  const parts = [];
  for (const f of files) {
    const collapsed = S.worktree.collapsed.has(f.path);
    const fileAnns = anns.filter((a) => a.file === f.path);
    parts.push(`<div class="wt-file">
      <button class="wt-file-head" data-act="wt-toggle" data-file="${escapeHtml(f.path)}" type="button">
        <span class="wt-caret">${collapsed ? '▸' : '▾'}</span>
        <span class="wt-path">${escapeHtml(f.path)}${f.oldPath ? ' ← ' + escapeHtml(f.oldPath) : ''}</span>
        <span class="wt-stat">${f.status === 'added' ? '新增' : (f.status === 'deleted' ? '删除' : '修改')}${fileAnns.length ? ' · ✎' + fileAnns.length : ''}</span>
      </button>`);
    if (!collapsed) {
      for (const h of (f.hunks || [])) {
        parts.push(`<div class="wt-hunk"><div class="wt-hunk-head">${escapeHtml(h.header || '')}</div>`);
        for (const ln of (h.lines || [])) {
          if (shownLines >= MAX_LINES) break;
          shownLines += 1;
          const kind = ln.kind === '+' ? 'add' : (ln.kind === '-' ? 'del' : 'ctx');
          const side = kind === 'del' ? 'old' : 'new';
          const lineNo = kind === 'del' ? ln.oldLine : ln.newLine;
          const lineAnns = lineNo
            ? anns.filter((a) => a.file === f.path && a.side === side && a.line === lineNo)
            : [];
          parts.push(`<div class="wt-line ${kind}" ${lineNo ? `data-file="${escapeHtml(f.path)}" data-side="${side}" data-line="${lineNo}" data-snippet="${escapeHtml((ln.text || '').slice(0, 200))}"` : ''}>
            <span class="wt-ln">${lineNo || ''}</span>
            <span class="wt-sign">${kind === 'add' ? '+' : (kind === 'del' ? '−' : ' ')}</span>
            <span class="wt-code">${escapeHtml(ln.text || '')}</span>
          </div>`);
          if (lineNo) parts.push(annotationRows(f.path, side, lineNo, lineAnns));
        }
        parts.push('</div>');
      }
      if (!f.hunks || !f.hunks.length) {
        parts.push('<div class="empty">二进制文件或没有可显示的行改动。</div>');
      }
    }
    parts.push('</div>');
  }
  if (shownLines >= MAX_LINES) {
    parts.push(`<div class="field-note warn">改动太多，只显示前 ${MAX_LINES} 行；完整内容可以在终端里用 git diff 查看。</div>`);
  }
  return parts.join('');
}

function renderWorktree() {
  const note = $('#wtNote');
  if (!note) return;
  const r = room();
  const wt = S.worktree;
  const meta = $('#wtMeta');
  const box = $('#wtDiff');
  const create = $('#wtCreate');
  const refresh = $('#wtRefresh');
  const apply = $('#wtApply');
  const remove = $('#wtRemove');
  const cont = $('#wtContinue');
  if (!r) {
    note.textContent = '先选择一个群聊。';
    if (meta) meta.innerHTML = '';
    if (box) box.innerHTML = '';
    return;
  }
  if (wt.roomId && wt.roomId !== String(r.id)) {
    note.textContent = '这个群聊的隔离工作区还没读取；点「刷新」或重新打开「隔离」页。';
    if (meta) meta.innerHTML = '';
    if (box) box.innerHTML = '';
    if (cont) cont.hidden = true;
    return;
  }
  const info = wt.info;
  const tree = info && info.worktree;
  const status = info && info.status;
  if (wt.error) {
    note.textContent = wt.error;
    note.classList.add('warn');
  } else {
    note.classList.remove('warn');
    if (!info) note.textContent = wt.loading ? '正在读取隔离工作区…' : '点「刷新」读取当前群聊的隔离工作区。';
    else if (!tree) {
      note.textContent = info.enabled
        ? '这个群聊还没有隔离工作区。下一条消息会自动创建；也可以现在手动创建。'
        : '自动隔离已在设置中关闭；你仍然可以为这个群聊手动创建隔离工作区。';
    } else if (status && status.exists === false) {
      note.textContent = '隔离工作区目录已不存在，删除记录后可以重建。';
    } else {
      note.textContent = '改动只发生在这个临时工作区；逐行写批注让助手继续改，确认后再应用回原项目。';
    }
  }
  if (meta) {
    const bits = [];
    if (tree) {
      bits.push('<div><b>分支</b> <span class="mono">' + escapeHtml(tree.branch || '') + '</span></div>');
      bits.push('<div><b>目录</b> <span class="mono">' + escapeHtml(tree.workdir || tree.path || '') + '</span></div>');
      if (status) {
        bits.push('<div><b>状态</b> ' + (status.dirty ? '有未提交改动' : '干净')
          + (status.registered === false ? ' · 记录失效' : '') + '</div>');
      }
      const sum = wt.diff && wt.diff.summary;
      if (sum) {
        bits.push('<div><b>改动</b> ' + sum.total + ' 文件 · +' + sum.added + ' −' + sum.deleted + '</div>');
      }
    } else {
      bits.push('<div>自动隔离：' + (info && info.enabled ? '开启' : '关闭') + '</div>');
      if (info && info.root) {
        bits.push('<div><b>临时目录</b> <span class="mono">' + escapeHtml(info.root) + '</span></div>');
      }
    }
    meta.innerHTML = bits.join('');
  }
  if (create) create.hidden = !!tree;
  if (refresh) refresh.hidden = !tree;
  if (apply) apply.hidden = !tree;
  if (remove) remove.hidden = !tree;
  const running = roomRunning(r.id);
  if (apply) apply.disabled = !!running || wt.busyAction === 'apply' || !wt.diff || !(wt.diff.total > 0);
  if (remove) remove.disabled = !!running || wt.busyAction === 'remove';
  if (cont) {
    const n = pendingAnnotations().length;
    cont.hidden = !tree || !n;
    cont.textContent = n ? '带着 ' + n + ' 条批注继续改' : '带着批注继续改';
    cont.disabled = !!running || !n;
  }
  if (box) {
    if (wt.diffLoading) box.innerHTML = '<div class="empty">正在读取改动…</div>';
    else if (!tree) box.innerHTML = '<div class="empty">没有隔离工作区，也就没有可批注的改动。</div>';
    else box.innerHTML = diffHtml(wt.diff);
  }
  renderPanelBadges();
}

function openAnnotate(file, line, side, snippet) {
  if (!file || !line) return;
  S.worktree.annotate = {
    id: '', file, line, side: side === 'old' ? 'old' : 'new',
    snippet: String(snippet || '').slice(0, 300), text: '',
  };
  renderWorktree();
  const ta = $('#wtAnnText');
  if (ta) ta.focus();
}

function editAnnotation(id) {
  const item = annotationList().find((a) => String(a.id) === String(id));
  if (!item) return;
  S.worktree.annotate = {
    id: item.id, file: item.file, line: item.line, side: item.side,
    snippet: item.snippet || '', text: item.text || '',
  };
  renderWorktree();
  const ta = $('#wtAnnText');
  if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
}

function cancelAnnotate() {
  S.worktree.annotate = null;
  renderWorktree();
}

async function saveAnnotation() {
  const r = room();
  const ed = S.worktree.annotate;
  if (!r || !ed) return;
  if (S.worktree.busyAction) return;
  const el = $('#wtAnnText');
  const text = el ? el.value.trim() : String(ed.text || '').trim();
  if (!text) { toast('批注内容不能为空'); return; }
  S.worktree.busyAction = 'annotation';
  try {
    const res = ed.id
      ? await window.api.annotationUpdate({ roomId: r.id, id: ed.id, patch: { text } })
      : await window.api.annotationAdd({
        roomId: r.id, file: ed.file, line: ed.line, side: ed.side,
        snippet: ed.snippet, text,
      });
    if (!res || !res.ok) { toast((res && res.error) || '保存批注失败'); return; }
    applyAnnotations(res.annotations);
    S.worktree.annotate = null;
    S.worktree.editing = '';
    renderWorktree();
    renderRooms();
    renderInboxBadge();
    toast(res.duplicate ? '这条批注已经存在' : '批注已保存；发送下一条消息时会交给助手');
  } catch (err) {
    toast('保存批注失败：' + String(err && err.message || err));
  } finally {
    S.worktree.busyAction = '';
  }
}

async function deleteAnnotation(id) {
  const r = room();
  if (!r || !id) return;
  if (S.worktree.busyAction) return;
  S.worktree.busyAction = 'annotation';
  try {
    const res = await window.api.annotationRemove({ roomId: r.id, id });
    if (!res || !res.ok) { toast((res && res.error) || '删除批注失败'); return; }
    applyAnnotations(res.annotations);
    if (S.worktree.annotate && String(S.worktree.annotate.id) === String(id)) {
      S.worktree.annotate = null;
    }
    renderWorktree();
    renderRooms();
    renderInboxBadge();
  } catch (err) {
    toast('删除批注失败：' + String(err && err.message || err));
  } finally {
    S.worktree.busyAction = '';
  }
}

async function continueWithAnnotations() {
  const r = room();
  if (!r) return;
  const n = pendingAnnotations().length;
  if (!n) { toast('先在改动行上写一条批注'); return; }
  if (roomRunning(r.id)) { toast('这个群聊正在运行，等它结束再发送批注'); return; }
  if (S.view !== 'chat') setView('chat');
  const input = $('#input');
  input.value = '请按本轮附带的 ' + n + ' 条批注逐条修改；改完逐条说明对应改动。';
  autoGrow();
  await send();
}

async function createWorktree() {
  const r = room();
  if (!r || S.worktree.busyAction) return;
  S.worktree.busyAction = 'create';
  renderWorktree();
  try {
    const res = await window.api.worktreeCreate(r.id);
    if (!res || !res.ok) { toast((res && res.error) || '创建隔离工作区失败'); return; }
    toast(res.created ? '已创建隔离工作区' : '隔离工作区已存在');
    await loadWorktree(true);
  } catch (err) {
    toast('创建隔离工作区失败：' + String(err && err.message || err));
  } finally {
    S.worktree.busyAction = '';
    renderWorktree();
  }
}

async function applyWorktree() {
  const r = room();
  if (!r || S.worktree.busyAction) return;
  const sum = S.worktree.diff && S.worktree.diff.summary;
  if (!sum || !sum.total) { toast('没有可应用的改动'); return; }
  S.worktree.busyAction = 'apply';
  renderWorktree();
  try {
    const res = await window.api.worktreeApply(r.id);
    if (!res || !res.ok) { toast((res && res.error) || '应用改动失败'); return; }
    toast('改动已应用回原项目（' + (res.applied || 0) + ' 个文件）');
    await loadWorktree(true);
  } catch (err) {
    toast('应用改动失败：' + String(err && err.message || err));
  } finally {
    S.worktree.busyAction = '';
    renderWorktree();
  }
}

function removeWorktree() {
  const r = room();
  if (!r) return;
  const sum = S.worktree.diff && S.worktree.diff.summary;
  const text = (sum && sum.total)
    ? `临时工作区里还有 ${sum.total} 个文件的改动和 ${pendingAnnotations().length} 条批注。删除后全部丢失，原项目不受影响。`
    : '删除这个群聊的临时工作区记录和批注。原项目不受影响。';
  askConfirm('删除临时工作区', text, async () => {
    closeModal('confirmModal');
    if (S.worktree.busyAction) return;
    S.worktree.busyAction = 'remove';
    try {
      const res = await window.api.worktreeRemove(r.id);
      if (!res || !res.ok) { toast((res && res.error) || '删除临时工作区失败'); return; }
      S.worktree.diff = null;
      S.worktree.annotate = null;
      applyAnnotations([]);
      if (roomById(r.id)) roomById(r.id).worktree = null;
      toast('临时工作区已删除');
      await loadWorktree(true);
      renderRooms();
      renderInboxBadge();
    } catch (err) {
      toast('删除临时工作区失败：' + String(err && err.message || err));
    } finally {
      S.worktree.busyAction = '';
      renderWorktree();
    }
  });
}

/* ------------------------------------------------------------- unified inbox */
// One place to see what needs attention across rooms. The list is derived from
// state the main process actually reported; nothing here is a guessed status.
function inboxItems() {
  const out = [];
  for (const r of S.state.rooms || []) {
    const name = r.name || '未命名群聊';
    if (roomRunning(r.id)) {
      out.push({
        roomId: r.id, roomName: name, kind: 'running', badge: '运行中',
        title: '正在运行', detail: S.phaseByRoom.get(String(r.id)) || '等待输出…',
        ts: Date.now(),
      });
    }
    for (const m of (r.messages || [])) {
      if (m.kind === 'delivery' && m.meta && m.meta.status === 'pending') {
        const sum = m.meta.files && m.meta.files.total;
        out.push({
          roomId: r.id, roomName: name, kind: 'delivery', badge: '待核对',
          title: '有交付等你确认', detail: (sum ? sum + ' 个文件改动' : '交付结果'),
          ts: m.ts || 0, messageId: m.id,
        });
      }
      if (m.role === 'assistant' && m.status === 'error') {
        out.push({
          roomId: r.id, roomName: name, kind: 'error', badge: '未完成',
          title: '有一轮没有完成',
          detail: String((m.meta && m.meta.error) || m.text || '').slice(0, 120),
          ts: m.ts || 0, messageId: m.id,
        });
      }
      // Verdicts are stored as {verdict, reason} objects. Comparing the object
      // to the string 'fail' was never true, so a FAIL verdict never reached
      // the inbox even though the changelog promised it would.
      const vd = m.meta && m.meta.verdict;
      if (vd && typeof vd === 'object' && vd.verdict === 'fail') {
        out.push({
          roomId: r.id, roomName: name, kind: 'verdict', badge: '验收未通过',
          title: '验收发现不通过',
          detail: String(vd.reason || m.text || '').slice(0, 120),
          ts: m.ts || 0, messageId: m.id,
        });
      }
    }
    const pendingMem = ((r.memory || []).filter((m) => m && m.status === 'pending') || []).length;
    if (pendingMem) {
      out.push({
        roomId: r.id, roomName: name, kind: 'memory', badge: '待确认记忆',
        title: pendingMem + ' 条记忆待确认',
        detail: '打开右栏「记忆」，确认或删除自动候选。', ts: 0,
      });
    }
    const notes = (r.annotations || []).filter((a) => a && a.status === 'open').length;
    if (notes) {
      out.push({
        roomId: r.id, roomName: name, kind: 'note', badge: '批注',
        title: notes + ' 条批注待发送',
        detail: '打开「隔离」页，带着批注让助手继续改。', ts: 0,
      });
    }
  }
  out.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return out;
}

function renderInboxBadge() {
  const badge = $('#inboxBadge');
  if (!badge) return;
  const items = inboxItems();
  const n = items.length;
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = !n;
  const btn = $('#inboxBtn');
  if (btn) btn.title = n ? n + ' 条需要你看一眼' : '收件箱：没有待处理事项';
  if ($('#inboxModal') && !$('#inboxModal').hidden) renderInbox();
}

function renderInbox() {
  const box = $('#inboxList');
  if (!box) return;
  const items = inboxItems();
  S.inbox.items = items;
  const note = $('#inboxNote');
  if (note) {
    note.textContent = items.length
      ? '按时间排列；点一条跳到对应群聊和位置。'
      : '没有需要处理的事项。运行、交付、失败、批注和待确认记忆都会汇总到这里。';
  }
  if (!items.length) {
    box.innerHTML = '<div class="empty">现在没有需要你处理的事。</div>';
    return;
  }
  box.innerHTML = items.map((it, i) => `
    <button class="inbox-item k-${escapeHtml(it.kind)}" data-inbox="${i}" type="button">
      <span class="inbox-kind">${escapeHtml(it.badge)}</span>
      <span class="inbox-main">
        <b>${escapeHtml(it.roomName)}</b>
        <span>${escapeHtml(it.title)}</span>
        <span class="inbox-detail">${escapeHtml(it.detail || '')}</span>
      </span>
      <span class="inbox-arrow">›</span>
    </button>`).join('');
}

function openInbox() {
  S.inbox.open = true;
  renderInbox();
  openModal('inboxModal');
}

async function openInboxItem(index) {
  const it = (S.inbox.items || [])[index];
  if (!it) return;
  closeModal('inboxModal');
  S.inbox.open = false;
  if (!room() || room().id !== it.roomId) {
    await switchRoom(it.roomId);
  }
  if (it.kind === 'note') {
    openRightPane('isolation');
    return;
  }
  if (it.kind === 'memory') {
    openRightPane('memory');
    return;
  }
  setView('chat');
  if (it.kind === 'delivery') {
    openRightPane('deliveries');
    return;
  }
  if (it.messageId) {
    const el = document.querySelector('.msg[data-id="' + it.messageId + '"]');
    if (el) el.scrollIntoView({ block: 'center' });
  }
}

/** Activate a right-hand pane by name, running its normal loader. */
function openRightPane(name) {
  if (S.layout.rightCollapsed) {
    S.layout.rightCollapsed = false;
    saveLayout();
    applyLayout();
  }
  const tab = $$('.rtab').find((b) => b.dataset.pane === name);
  if (tab) tab.click();
}

/* -------------------------------------------------------------------- actions */
async function send() {
  if (S.installBusy) { toast('正在安装智能体，等安装结束再发送'); return; }
  if (S.login.busy) { toast('正在登录智能体，先完成或取消登录再发送'); return; }
  const input = $('#input');
  const text = input.value.trim();
  const drafts = S.draftAttachments.slice();
  // Attachments alone are a valid message: "look at this screenshot and tell
  // me what is wrong" often needs no typed text at all.
  if (!text && !drafts.length) return;
  if (!assistants().length) { toast('先新建一个助手'); return; }
  const r = room();
  if (!r || !r.projectDir) { toast('先绑定项目目录'); return; }
  if (roomRunning(r.id)) return;

  // Capture everything that belongs to *this* send before any await. The user
  // is allowed to switch rooms during a run; a late read of the composer would
  // then address the wrong room with the wrong assistant/model.
  const sendRoomId = r.id;
  const target = composerAssistant();
  const pickEl = $('#pickModel');
  const customEl = $('#pickModelCustom');
  const modelValue = (pickEl && !pickEl.disabled)
    ? (pickEl.value === '__custom__'
      ? (customEl ? customEl.value.trim() : '')
      : pickEl.value.trim())
    : '';

  input.value = '';
  autoGrow();
  clearDraftAttachments();
  // Show the run immediately; main's `idle` is authoritative for stopping it.
  S.runningRooms.add(String(sendRoomId));
  applyRunUi();
  setPhase('准备中…', sendRoomId);

  try {
    const attachments = await draftAttachmentPayload(drafts);
    const payload = { text, mode: S.mode, roomId: sendRoomId, attachments };
    if (target) {
      payload.assistantId = target.id;
      // A disabled picker has no honest value to send; the assistant default
      // applies instead of a stale model name for a CLI that cannot use one.
      if (modelValue) payload.model = modelValue;
    }
    const res = await window.api.send(payload);
    if (res && !res.ok && res.error) {
      // Restore the draft only when main rejected the message before storing
      // it. Once `accepted` is true the user message and its attachments are
      // already in the transcript; putting them back would cause a duplicate
      // send after a model failure.
      const active = room();
      if (!res.accepted) {
        if (active && active.id === sendRoomId) {
          if (!input.value.trim()) { input.value = text; autoGrow(); updateMention(); }
          if (!S.draftAttachments.length && drafts.length) {
            S.draftAttachments = drafts;
            renderDraftAttachments();
          }
        }
        // Rejected before storing: there is no assistant message to carry the
        // error, so a transient bubble is the only honest place for it.
        handleEvent({ type: 'error', roomId: sendRoomId, text: res.error });
      }
    }
  } catch (err) {
    const active = room();
    if (active && active.id === sendRoomId) {
      if (!input.value.trim()) { input.value = text; autoGrow(); updateMention(); }
      if (!S.draftAttachments.length && drafts.length) {
        S.draftAttachments = drafts;
        renderDraftAttachments();
      }
    }
    handleEvent({ type: 'error', roomId: sendRoomId, text: String(err && err.message || err) });
  } finally {
    // Reconcile with what main actually has. This covers an IPC failure before
    // the run was registered and an `idle` event that raced with a reload.
    await resyncRuns();
  }
}

/** Save the composer's assistant/model choice for the current room. */
async function persistComposerSelection(patch) {
  const r = room();
  if (!r) return false;
  const seq = ++S.composer.saveSeq;
  try {
    const res = await window.api.selectRoomTarget(Object.assign({ roomId: r.id }, patch));
    if (!res || !res.ok) {
      toast((res && res.error) || '保存选择失败');
      if (seq === S.composer.saveSeq) renderComposer();
      return false;
    }
    // The response is the persisted truth. Ignore an older reply that arrived
    // after a newer click.
    if (seq === S.composer.saveSeq) {
      r.targetAssistantId = res.room.targetAssistantId;
      r.modelChoices = res.room.modelChoices || {};
    }
    return true;
  } catch (err) {
    toast('保存选择失败：' + String(err && err.message || err));
    if (seq === S.composer.saveSeq) renderComposer();
    return false;
  }
}

function toast(text) {
  const hint = $('#hint');
  if (hint) {
    hint.textContent = text;
    hint.style.color = 'var(--salmon)';
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { hint.textContent = '尚未发送'; hint.style.color = ''; }, 2800);
  }
  // A floating toast keeps feedback visible in the terminal view, in settings
  // and whenever the composer itself is off-screen. #hint stays for tests and
  // for the inline composer status.
  const host = $('#toastHost');
  if (host) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = String(text == null ? '' : text);
    host.appendChild(el);
    while (host.children.length > 3) host.removeChild(host.firstElementChild);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 180);
    }, 2800);
  }
}

function autoGrow() {
  const t = $('#input');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 190) + 'px';
}

async function pickProjectForRoom() {
  // Guard against double-clicks and always surface a failure. Previously an
  // IPC rejection here was an unhandled promise: the chip simply did nothing
  // and the user had no way to tell whether the click registered.
  if (S.projectBusy) return;
  const r = room();
  if (!r) { toast('先选择一个会话，再绑定项目目录'); return; }
  if (roomRunning(r.id)) { toast('这个群聊正在运行，先停止再更换项目目录'); return; }
  if (r.worktree) { toast('先在工作区面板里应用或删除隔离工作区，再更换项目目录'); return; }
  S.projectBusy = true;
  const chip = $('#projectChip');
  if (chip) chip.classList.add('busy');
  try {
    const dir = await window.api.pickProject();
    if (!dir) return;
    const res = await window.api.updateRoom({ id: r.id, patch: { projectDir: dir } });
    if (!res || !res.ok) { toast((res && res.error) || '绑定项目目录失败'); return; }
    r.projectDir = dir;
    // The preview and tree were relative to the old directory; never carry a
    // stale path into the new one.
    resetDrawer();
    renderProject();
    renderMessages();
    toast('已绑定项目目录');
  } catch (err) {
    toast('无法打开目录选择：' + String(err && err.message || err));
  } finally {
    S.projectBusy = false;
    if (chip) chip.classList.remove('busy');
  }
}

/* --------------------------------------------------------------------- modals */
function firstFocusable(root) {
  if (!root) return null;
  const fieldSel = 'input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled])';
  const fields = $$(fieldSel, root).filter((el) => el.offsetParent !== null);
  if (fields.length) return fields[0];
  return $$('button:not([disabled])', root).find((el) => el.offsetParent !== null) || null;
}

function openModal(id) {
  const modal = $('#' + id);
  if (!modal) return;
  const anyOpen = $$('.modal').some((m) => !m.hidden);
  if (!anyOpen) S.lastFocus = document.activeElement;
  S.modalFocus[id] = document.activeElement;
  if (!modal.hasAttribute('role')) modal.setAttribute('role', 'dialog');
  if (!modal.hasAttribute('aria-modal')) modal.setAttribute('aria-modal', 'true');
  modal.hidden = false;
  if (id === 'paletteModal') {
    const input = $('#paletteInput');
    if (input) input.focus();
    return;
  }
  const target = firstFocusable(modal);
  if (target) {
    try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
  }
}

function closeModal(id) {
  // A running child process owns its dialog: closing it would hide the live log
  // and the only cancel button while the process keeps running in the dark.
  if (id === 'installModal' && S.installBusy) {
    toast('正在安装，先点「取消安装」或等它结束');
    return;
  }
  if (id === 'loginModal' && S.login.busy) {
    toast('登录还在进行，先点「取消登录」');
    return;
  }
  const modal = $('#' + id);
  if (!modal) return;
  modal.hidden = true;
  if (id === 'paletteModal') S.palette.open = false;
  // Return focus to where the user was. When one modal opens over another,
  // that is the control in the earlier modal; otherwise the composer/button.
  const prev = S.modalFocus[id] || S.lastFocus;
  delete S.modalFocus[id];
  const stillOpen = $$('.modal').some((m) => !m.hidden);
  if (prev && prev.isConnected && typeof prev.focus === 'function') {
    if (stillOpen && !prev.closest('.modal')) return;
    try { prev.focus({ preventScroll: true }); } catch (_) { /* noop */ }
  } else if (!stillOpen) {
    const input = $('#input');
    if (input && S.view === 'chat') input.focus();
  }
}

function askConfirm(title, text, onOk) {
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  S.confirmAction = onOk;
  openModal('confirmModal');
}

/* ---- assistant ---- */
function assistantApiProviderOptions(existing) {
  const sel = $('#aProvider');
  const list = providers();
  const orphan = existing && existing.providerId && !list.some((p) => p.id === existing.providerId)
    ? `<option value="${escapeHtml(existing.providerId)}" data-orphan="1">（接入已删除，需重新选择）</option>`
    : '';
  sel.innerHTML = orphan + (list.length
    ? list.map((p) => {
      const model = p.defaultModel || (p.models || [])[0] || '';
      return `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}${model ? ' · ' + escapeHtml(model) : ''}${p.hasKey ? '' : ' · 未填 Key'}</option>`;
    }).join('')
    : '<option value="">（还没有接入，先去设置里添加）</option>');
  if (existing && existing.providerId) sel.value = existing.providerId;
  else if (list.length) sel.value = list[0].id;
  return list.length > 0;
}

function updateAssistantProviderPreview() {
  // The provider owns the datalist from now on. Bumping the sequence makes any
  // still-running CLI model query a no-op instead of overwriting this list.
  S.assistantModelsSeq++;
  const p = providerOf($('#aProvider').value);
  const note = $('#aProviderNote');
  const modelInput = $('#aModel');
  const mode = S.secureStorage && S.secureStorage.mode;
  if (!p) {
    note.textContent = '还没有模型接入。到「设置 → 模型接入」里选择 Kimi、豆包、Z.ai、通义、OpenAI、Claude、DeepSeek、本地 Ollama 等。';
    note.classList.remove('ok');
    $('#modelList').innerHTML = '';
    modelInput.placeholder = '先添加一个模型接入';
    return;
  }
  const list = p.models || [];
  $('#aModel').setAttribute('list', 'modelList');
  $('#modelList').innerHTML = list.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
  const fallback = p.defaultModel || list[0] || '';
  modelInput.placeholder = fallback ? '留空使用 ' + fallback : '填写模型 ID（必填）';
  const keyText = p.hasKey
    ? (p.keyEncrypted ? 'Key 已用系统安全存储加密' : 'Key 以明文保存在本机')
    : (p.preset === 'ollama' || p.preset === 'lmstudio' ? '本地服务，通常不需要 Key' : '尚未填写 Key，调用会失败');
  note.textContent = p.name + ' · ' + (p.dialect === 'anthropic' ? 'Anthropic' : p.dialect === 'gemini' ? 'Gemini' : 'OpenAI 兼容') +
    ' · ' + keyText + (mode === 'plaintext-fallback' ? '（系统加密不可用）' : '') + '。Key 不会显示在界面里，请求只在主进程发出。';
  note.classList.toggle('ok', !!p.hasKey || p.preset === 'ollama' || p.preset === 'lmstudio');
}

function syncAssistantLogin() {
  const btn = $('#aGoLogin');
  const agentId = $('#aAgent').value;
  const ag = agentOf(agentId);
  const can = ONE_CLICK_LOGIN_AGENTS.has(agentId) && !!(ag && ag.installed);
  btn.hidden = !can;
  if (can) btn.textContent = '一键登录 / 换账号（' + ((ag && ag.label) || agentId) + '）';
}

function syncAssistantMode(existing) {
  const isApi = $('#aAgent').value === 'api';
  $('#aApiFields').hidden = !isApi;
  $('#aTemplateRow').hidden = isApi;
  if (isApi) {
    $('#aGoLogin').hidden = true;
    // An API assistant always uses a concrete model: the field must be usable.
    $('#aModel').disabled = false;
    const has = assistantApiProviderOptions(existing && existing.agentId === 'api' ? existing : null);
    $('#aAgentNote').textContent = has
      ? '这个助手直接调用你接入的模型 API；制作时会用项目内的读/写/执行工具，验收时只读。'
      : '还没有模型接入。先到「设置 → 模型接入」里添加一个。';
    $('#aAgentNote').classList.remove('ok');
    updateAssistantProviderPreview();
    return;
  }
  syncAssistantLogin();
  loadModelsFor($('#aAgent').value);
}

/**
 * Rebuild only the agent <select> (and the "缺 N 个" affordance), preserving
 * the user's current choice. Called again after an install finishes while the
 * assistant dialog is open — rebuilding the whole modal would discard the
 * name and instructions the user had already typed.
 */
function fillAssistantAgentOptions(existing, keepValue) {
  const sel = $('#aAgent');
  const installed = S.agents.filter((a) => a.installed);
  const missing = S.agents.filter((a) => !a.installed);
  const cur = keepValue || sel.value;

  // An assistant can point at an agent that was uninstalled since it was
  // created. Keep that option selectable so editing does not silently rebind it.
  const orphan = existing && existing.agentId !== 'api' &&
    !installed.some((a) => a.id === existing.agentId)
    ? `<option value="${escapeHtml(existing.agentId)}" data-orphan="1">${escapeHtml(existing.agentId)}（已不在本机，需重新选择）</option>`
    : '';
  const apiOpt = '<option value="api">直接调用模型 API（用户自选服务商）</option>';

  sel.innerHTML = orphan +
    installed.map((a) => `<option value="${a.id}">${escapeHtml(a.label)}${a.version ? ' · ' + a.version : ''} — ${escapeHtml(a.supportLabel || '')}</option>`).join('') +
    apiOpt +
    missing.map((a) => `<option value="${a.id}" disabled>${escapeHtml(a.label)}（未安装）</option>`).join('');

  if (cur && Array.prototype.some.call(sel.options, (o) => o.value === cur)) sel.value = cur;
  else if (!installed.length && !existing) sel.value = 'api';

  const goInstall = $('#aGoInstall');
  S.missingAgents = missing.map((a) => a.id);
  goInstall.hidden = !missing.length;
  if (missing.length) {
    goInstall.textContent = '安装其他智能体（本机还有 ' + missing.length + ' 个未安装）…';
  }
  return missing;
}

const ROLE_INSTRUCTIONS = {
  lead: '负责拆解需求、给出方案并协调其他助手；完成后说明改动与验证结果。',
  producer: '负责动手实现；改完必须运行构建或测试，并报告真实结果。',
  reviewer: '负责独立验收：只读检查改动，挑出错误、遗漏和风险，并明确给出通过或未通过结论。',
  member: '',
};

function syncRolePresetUi() {
  const role = ($('#aRole') && $('#aRole').value) || 'member';
  $$('#aRolePresets .role-preset').forEach((b) => {
    const on = b.dataset.role === role;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function newAssistantFlow() {
  if (!S.agents.some((a) => a.installed) && !providers().length) {
    askConfirm('还没有可用的智能体', '本机没有检测到任何智能体 CLI。要现在装一个免费的吗？', () => {
      closeModal('confirmModal');
      openInstall();
    });
    return;
  }
  openAssistantModal(null);
}

function openAssistantModal(existing) {
  S.editingAssistant = existing || null;
  const sel = $('#aAgent');
  fillAssistantAgentOptions(existing);

  $('#assistantModalTitle').textContent = existing ? '编辑助手' : '新建助手';
  $('#assistantDelete').hidden = !existing;
  $('#aName').value = existing ? existing.name : '';
  $('#aModel').value = existing ? (existing.model || '') : '';
  $('#aInstructions').value = existing ? (existing.instructions || '') : '';
  // Older assistant records may still carry the template as a string; accept
  // both shapes so editing one does not crash the modal.
  const tpl = existing && existing.runTemplate;
  $('#aTemplate').value = Array.isArray(tpl) ? tpl.join(' ') : (tpl || '');
  $('#aRole').value = existing ? existing.role : (assistants().length ? 'member' : 'lead');
  if (existing) sel.value = existing.agentId;
  $('#aAgentNote').textContent = '';
  syncRolePresetUi();
  openModal('assistantModal');
  syncAssistantMode(existing);
}

/**
 * A custom run template can opt into a model argument even when the agent's
 * preset has no model flag (e.g. the user adds `--model {model}` for a CLI
 * version newer than the preset). Keep the field in sync with what the
 * template actually uses instead of leaving it permanently disabled.
 */
function syncTemplateModelField() {
  const ag = agentOf($('#aAgent').value);
  if (!ag) return;
  const modelInput = $('#aModel');
  const custom = $('#aTemplate').value.trim();
  const usesModel = custom.split(/\s+/).some((t) => t.indexOf('{model') !== -1);
  // An empty template falls back to the agent preset, whose own model support
  // decides the field. A non-empty custom template is authoritative.
  if (custom && !usesModel) {
    modelInput.value = '';
    modelInput.disabled = true;
    modelInput.placeholder = '当前自定义模板没有使用 {model}';
    return;
  }
  if (!custom && ag.modelSupported === false) {
    modelInput.value = '';
    modelInput.disabled = true;
    modelInput.placeholder = '该智能体不支持在命令行里指定模型';
    return;
  }
  modelInput.disabled = false;
  if (usesModel && ag.modelSupported === false) {
    modelInput.placeholder = '自定义模板使用了 {model}，这里填写模型 ID';
  }
}

async function loadModelsFor(agentId) {
  const seq = ++S.assistantModelsSeq;
  // Drop the previous selection's suggestions synchronously. Otherwise the
  // datalist keeps showing another provider's/agent's model IDs until the CLI
  // answers, which is exactly how "新建助手" appeared to mix models up.
  $('#modelList').innerHTML = '';
  const ag = agentOf(agentId);
  const note = $('#aAgentNote');
  const modelInput = $('#aModel');
  if (ag) {
    note.textContent = (ag.verified ? '✓ ' : '⚠ ') + (ag.note || '') +
      (ag.modelNote ? ' ' + ag.modelNote : '');
    note.classList.toggle('ok', !!ag.verified);
    // If the CLI has no model flag, leave the field disabled with the reason
    // in the note. A silently ignored value is worse than no field.
    if (ag.modelSupported === false) {
      modelInput.value = '';
      modelInput.disabled = true;
      modelInput.placeholder = '该智能体不支持在命令行里指定模型';
    } else {
      modelInput.disabled = false;
    }
  } else {
    note.textContent = '';
    note.classList.remove('ok');
    modelInput.disabled = false;
  }
  const list = await window.api.models(agentId);
  // The user may have picked another agent, or switched to "直接调用模型 API",
  // while discovery was running. The answer belongs to the old selection.
  if (seq !== S.assistantModelsSeq || $('#aAgent').value !== agentId || agentId === 'api') return;
  $('#modelList').innerHTML = list.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
  // Don't advertise models[0]: the free tier rotates and some entries answer
  // with a server error. Prefer a known-good one, same rule as the backend.
  const PREF = ['opencode/big-pickle', 'opencode/deepseek-v4.1-flash-free', 'opencode/flint-v1.1-free'];
  const best = PREF.find((m) => list.indexOf(m) !== -1) ||
    list.find((m) => /-free$/.test(m)) || list[0] || '';
  // Do not overwrite the "no model flag" placeholder set above.
  if (!modelInput.disabled) {
    modelInput.placeholder = list.length ? best : '该智能体不支持列出模型，可留空';
  }
}

// Avatar tones drawn from the jishangtech palette (dark glyph on warm fill).
const PALETTE = ['#FF6A00', '#FF8A3E', '#E6A29A', '#FFB27A', '#D9CFC0', '#E2DBD0', '#CFC8BD', '#FFD9B8'];

async function saveAssistant() {
  if (anyRunning()) { toast('有群聊正在运行，先停止再修改助手'); return; }
  const name = $('#aName').value.trim();
  const agentId = $('#aAgent').value;
  if (!name) { toast('给助手起个名字'); return; }
  if (!agentId) { toast('没有可用的智能体'); return; }

  const templateStr = $('#aTemplate').value.trim();
  const base = S.editingAssistant || {
    id: 'asst_' + Date.now().toString(36),
    color: PALETTE[assistants().length % PALETTE.length],
    sessions: {},
  };
  const payload = Object.assign({}, base, {
    name,
    agentId,
    model: $('#aModel').value.trim(),
    instructions: $('#aInstructions').value.trim(),
    role: $('#aRole').value,
  });
  // sessions are runtime state owned by the main process. The renderer's copy
  // may be stale after a run, so sending it back could silently roll back the
  // newest session (or resurrect one cleared by "新开对话").
  delete payload.sessions;
  if (agentId === 'api') {
    const providerId = $('#aProvider').value;
    if (!providerId || !providerOf(providerId)) { toast('先选择一个模型接入'); return; }
    payload.providerId = providerId;
    delete payload.runTemplate;
    delete payload.binPath;
  } else {
    delete payload.providerId;
    // A custom template replaces the preset; an empty one restores it.
    if (templateStr) {
      payload.runTemplate = templateStr.split(/\s+/).filter(Boolean);
    } else {
      delete payload.runTemplate;
    }
  }

  try {
    const res = await window.api.saveAssistant(payload);
    if (!res || !res.ok) { toast((res && res.error) || '保存失败'); return; }
    S.state = await window.api.loadState();
    closeModal('assistantModal');
    renderAssistants();
    S.editingAssistant = null;
    toast('已保存助手：' + name);
  } catch (err) {
    toast('保存失败：' + String(err && err.message || err));
  }
}

function uniqueAssistantName(base) {
  const used = new Set(assistants().map((a) => a.name));
  if (!used.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const n = base + ' ' + i;
    if (!used.has(n)) return n;
  }
  return base + ' ' + Date.now().toString(36);
}

/**
 * The genuinely free DeepSeek route. It is the dsh CLI bundled with the
 * DeepSeek Harness desktop app — no API key, no provider record. One click
 * creates or reuses an assistant and pins it in the current room's composer.
 */
async function enableFreeDeepSeek(opts) {
  const fromProvider = !!(opts && opts.fromProvider);
  if (anyRunning()) { toast('有群聊正在运行，先停止再切换模型'); return; }
  if (fromProvider) closeModal('providerModal');
  const ag = agentOf('deepseek');
  if (!ag || !ag.installed) {
    const note = $('#freeDeepSeekNote');
    if (note) {
      note.className = 'field-note warn';
      note.textContent = '本机未检测到 DeepSeek Harness。请先安装并打开 DeepSeek Harness 应用；' +
        '它自带 dsh，检测到后即可免 Key 使用 deepseek-flash / deepseek-v4-pro。';
    }
    toast('未检测到 DeepSeek Harness，先安装并打开该应用');
    openInstall('deepseek');
    return;
  }

  let a = assistants().find((x) => x.agentId === 'deepseek' && x.model === 'deepseek-flash')
    || assistants().find((x) => x.agentId === 'deepseek');
  if (!a) {
    try {
      const res = await window.api.saveAssistant({
        name: uniqueAssistantName('DeepSeek 免费助手'),
        agentId: 'deepseek',
        model: 'deepseek-flash',
        instructions: '',
        role: assistants().length ? 'member' : 'lead',
        color: PALETTE[assistants().length % PALETTE.length],
      });
      if (!res || !res.ok) {
        toast((res && res.error) || '创建 DeepSeek 免费助手失败');
        return;
      }
      S.state = await window.api.loadState();
      renderAssistants();
      a = res.assistant;
    } catch (err) {
      toast('创建 DeepSeek 免费助手失败：' + String(err && err.message || err));
      return;
    }
  }

  closeModal('settingsModal');
  const model = a.model || 'deepseek-flash';
  if (!room()) {
    renderComposer();
    toast('已创建 DeepSeek 免费助手（' + model + '），新建群聊后即可使用');
    return;
  }
  const ok = await persistComposerSelection({ assistantId: a.id, model });
  renderComposer();
  toast(ok
    ? '已启用 DeepSeek 免费模型 ' + model + '（无需 API Key）'
    : '已存在 DeepSeek 免费助手；当前群聊未能切换，请在上方助手列表里选择');
}

async function removeAssistant() {
  if (anyRunning()) { toast('有群聊正在运行，先停止再修改助手'); return; }
  const a = S.editingAssistant;
  if (!a) return;
  askConfirm('删除助手', '确定删除「' + a.name + '」吗？聊天记录会保留。', async () => {
    if (anyRunning()) { closeModal('confirmModal'); toast('有群聊正在运行，先停止再修改助手'); return; }
    try {
      const res = await window.api.removeAssistant(a.id);
      if (!res || !res.ok) { closeModal('confirmModal'); toast((res && res.error) || '删除失败'); return; }
      S.state = await window.api.loadState();
      closeModal('assistantModal');
      closeModal('confirmModal');
      renderAssistants();
      S.editingAssistant = null;
      toast('已删除助手：' + a.name);
    } catch (err) {
      closeModal('confirmModal');
      toast('删除失败：' + String(err && err.message || err));
    }
  });
}

/* ---- model providers ---- */
const PROVIDER_ERROR_LABEL = {
  auth: '认证失败', quota: '额度或限流', model: '模型不可用', tools: '不支持工具调用',
  api: '接口报错', stall: '响应停滞', network: '网络不通', config: '配置有误',
  aborted: '已取消', empty: '没有返回内容', blocked: '被服务商拦截',
};

function providerErrorText(res) {
  const kind = res && res.errorKind ? (PROVIDER_ERROR_LABEL[res.errorKind] || res.errorKind) : '失败';
  return kind + '：' + String((res && res.error) || '未知错误');
}

function setProviderResult(text, kind) {
  const el = $('#pResult');
  el.textContent = text || '';
  el.className = 'field-note' + (kind ? ' ' + kind : '');
}

async function ensurePresets() {
  if (S.presets) return S.presets;
  try { S.presets = await window.api.providerPresets(); } catch (_) { S.presets = []; }
  return S.presets;
}

function providerPreset(id) {
  return (S.presets || []).find((p) => p.id === id) || null;
}

function fillProviderModelList() {
  const list = S.providerModelsDraft || [];
  $('#pModelList').innerHTML = list.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
  const best = $('#pModel').value.trim() || list[0] || '';
  $('#pModel').placeholder = best ? best : '可留空；也可手填模型 ID';
}

function updateProviderPresetNote() {
  const p = providerPreset($('#pPreset').value);
  $('#pPresetNote').textContent = p
    ? (p.note || '') + (p.requiresKey ? '' : ' 本地服务通常不需要 Key。')
    : '';
  if (p && p.keyHint) $('#pKey').placeholder = p.keyHint;
  // The paid DeepSeek API preset is easy to reach by mistake. Keep the free
  // route visible right where the key field would otherwise be demanded.
  const free = $('#pFreeDeepSeek');
  if (free) free.hidden = !p || p.id !== 'deepseek';
}

function applyProviderPreset() {
  const p = providerPreset($('#pPreset').value);
  if (!p) return;
  // A pending "拉取模型列表" request for the previous preset must not land in
  // this preset's form.
  S.providerModelsSeq++;
  $('#pName').value = p.label;
  $('#pDialect').value = p.dialect;
  $('#pBase').value = p.baseUrl || '';
  S.providerModelsDraft = (p.models || []).slice();
  $('#pModel').value = p.defaultModel || (p.models || [])[0] || '';
  fillProviderModelList();
  updateProviderPresetNote();
  setProviderResult('');
}

async function openProviderModal(existing) {
  S.providerModelsSeq++;
  S.editingProvider = existing || null;
  S.providerModelsDraft = existing ? (existing.models || []).slice() : [];
  await ensurePresets();

  const sel = $('#pPreset');
  const list = S.presets || [];
  sel.innerHTML = list.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`).join('');
  if (existing && existing.preset && !list.some((p) => p.id === existing.preset)) {
    sel.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(existing.preset)}">${escapeHtml(existing.preset)}（自定义）</option>`);
  }

  $('#providerModalTitle').textContent = existing ? '编辑模型接入' : '接入模型';
  $('#pName').value = existing ? existing.name : '';
  $('#pPreset').value = existing ? existing.preset : (list[0] ? list[0].id : 'custom');
  $('#pDialect').value = existing ? existing.dialect : 'openai';
  $('#pBase').value = existing ? existing.baseUrl : '';
  $('#pModel').value = existing ? (existing.defaultModel || (existing.models || [])[0] || '') : '';
  $('#pKey').value = '';
  $('#pClearKey').checked = false;
  $('#pClearKeyWrap').hidden = !(existing && existing.hasKey);
  // The button itself is always implemented and bound; it was simply never
  // unhidden, which made "删除接入" a permanently invisible dead control.
  $('#pDelete').hidden = !existing;
  $('#pKeyOpt').textContent = existing && existing.hasKey
    ? (existing.keyEncrypted ? '已保存 · 系统加密' : '已保存 · 明文')
    : '未保存';
  const secure = S.secureStorage || S.info.secureStorage || {};
  $('#pKeyNote').textContent = existing && existing.hasKey
    ? '留空表示保留现有 Key；只有输入新 Key 才会替换。' +
      (secure.mode === 'plaintext-fallback' ? ' 注意：本机系统加密不可用，Key 以明文保存。' : '')
    : (secure.mode === 'plaintext-fallback'
      ? '⚠ 本机系统安全存储不可用：Key 会以明文保存在本机的 secrets.json（权限 0600），不会写进 biteam.json 或发回界面。'
      : 'Key 只保存在本机，用系统安全存储加密，不会写进主状态文件，也不会回传到界面。');
  if (!existing && list.length) applyProviderPreset();
  else {
    fillProviderModelList();
    updateProviderPresetNote();
  }
  setProviderResult('');
  openModal('providerModal');
}

function providerDraft() {
  return {
    id: S.editingProvider ? S.editingProvider.id : undefined,
    name: $('#pName').value.trim(),
    preset: $('#pPreset').value,
    dialect: $('#pDialect').value,
    baseUrl: $('#pBase').value.trim(),
    models: (S.providerModelsDraft || []).slice(),
    defaultModel: $('#pModel').value.trim(),
  };
}

async function refreshProviders() {
  try {
    const res = await window.api.providers();
    if (res && Array.isArray(res.providers)) S.state.providers = res.providers;
    if (res && res.secureStorage) S.secureStorage = res.secureStorage;
  } catch (_) { /* fall back to the state copy */ }
  renderProviders();
}

function renderSecureNote() {
  const box = $('#secureNote');
  if (!box) return;
  const ss = S.secureStorage || (S.info && S.info.secureStorage) || {};
  const n = providers().length;
  if (ss.mode === 'plaintext-fallback') {
    box.className = 'field-note warn';
    box.textContent = '⚠ 这台机器的系统安全存储不可用：API Key 会以明文保存在本机的 secrets.json（权限 0600），不会写进 biteam.json，也不会回传界面。' +
      (ss.loadError ? ' 读取密钥文件时出错：' + ss.loadError : '');
  } else if (ss.mode === 'safeStorage') {
    box.className = 'field-note';
    box.textContent = n
      ? 'API Key 只保存在本机，用系统安全存储加密；主状态文件里没有 Key，界面拿到的只有「已保存」标记。'
      : '添加后 Key 只保存在本机，用系统安全存储加密；不会写进主状态文件。';
  } else {
    box.className = 'field-note';
    box.textContent = 'API Key 只保存在本机，不写进主状态文件。';
  }
}

function renderFreeModels() {
  const row = $('#freeDeepSeek');
  const act = $('#freeDeepSeekAct');
  const note = $('#freeDeepSeekNote');
  if (!row || !act || !note) return;
  const ag = agentOf('deepseek');
  const ready = !!(ag && ag.installed);
  act.textContent = ready ? '启用' : '先安装';
  act.classList.toggle('on', ready);
  note.className = 'field-note' + (ready ? '' : ' warn');
  if (!ag) {
    note.textContent = '当前版本没有 DeepSeek Harness 适配器。';
  } else if (!ready) {
    note.textContent = '本机未检测到 DeepSeek Harness。请先安装并打开 DeepSeek Harness 应用；' +
      '它自带 dsh，检测到后即可免 Key 使用 deepseek-flash / deepseek-v4-pro。';
  } else {
    const v = ag.version ? ' · ' + ag.version : '';
    note.textContent = '已检测到 DeepSeek Harness' + v + '。点击「启用」会创建或切换到一个免费助手；' +
      '不需要填写任何 API Key，免费额度由 DeepSeek Harness 应用提供。';
  }
}

function renderProviders() {
  const box = $('#providerList');
  if (!box) return;
  renderFreeModels();
  const list = providers();
  if (!list.length) {
    box.innerHTML = '<div class="provider-empty">还没有接入模型。点下面添加；支持 Kimi/月之暗面、豆包/火山方舟、Z.ai/智谱、通义/DashScope、OpenAI、Claude、DeepSeek、OpenCode、OpenRouter、SiliconFlow、Gemini、Ollama、LM Studio 和自定义 OpenAI 兼容接口。</div>';
  } else {
    box.innerHTML = list.map((p) => {
      const model = p.defaultModel || (p.models || [])[0] || '';
      const preset = providerPreset(p.preset);
      const key = p.hasKey
        ? (p.keyEncrypted ? 'Key 已加密' : 'Key 明文')
        : (p.preset === 'ollama' || p.preset === 'lmstudio' ? '本地 · 无需 Key' : '未填 Key');
      const stateCls = p.hasKey ? (p.keyEncrypted ? 'on' : 'plain') : 'off';
      return `<div class="provider-row" data-provider="${escapeHtml(p.id)}" title="点击编辑">
        <div class="pv-main">
          <div class="pv-name">${escapeHtml(p.name)}<span class="pv-preset">${escapeHtml(preset ? preset.label : p.preset)}</span></div>
          <div class="pv-meta">${escapeHtml(p.dialect)} · ${escapeHtml(model || '未设默认模型')} · ${escapeHtml(p.baseUrl)}</div>
        </div>
        <span class="pv-state ${stateCls}">${escapeHtml(key)}</span>
        <span class="edit">✎</span>
      </div>`;
    }).join('');
  }
  renderSecureNote();
}

async function saveProvider() {
  if (anyRunning()) { setProviderResult('有群聊正在运行，先停止再修改模型接入。', 'warn'); return; }
  const provider = providerDraft();
  if (!provider.name) { setProviderResult('给这个接入起个名字。', 'warn'); return; }
  const key = $('#pKey').value.trim();
  const clear = $('#pClearKey').checked;
  const payload = { provider };
  if (key) payload.apiKey = key;
  else if (clear) payload.clearKey = true;

  try {
    const res = await window.api.providerSave(payload);
    if (!res || !res.ok) { setProviderResult((res && res.error) || '保存失败', 'warn'); return; }
    await refreshProviders();
    closeModal('providerModal');
    renderAssistants();
    updateAssistantProviderPreviewIfOpen();
    toast('已保存模型接入：' + res.provider.name);
  } catch (err) {
    setProviderResult('保存失败：' + String(err && err.message || err), 'warn');
  }
}

function updateAssistantProviderPreviewIfOpen() {
  if ($('#assistantModal').hidden) return;
  if ($('#aAgent').value === 'api') updateAssistantProviderPreview();
}

async function deleteProvider() {
  if (anyRunning()) { setProviderResult('有群聊正在运行，先停止再删除模型接入。', 'warn'); return; }
  const p = S.editingProvider;
  if (!p) return;
  askConfirm('删除模型接入',
    '确定删除「' + p.name + '」吗？保存的 Key 会一起删除。引用它的助手不会自动删除，但需要重新选择接入。',
    async () => {
      if (anyRunning()) { closeModal('confirmModal'); setProviderResult('有群聊正在运行，先停止再删除模型接入。', 'warn'); return; }
      try {
        const res = await window.api.providerDelete(p.id);
        closeModal('confirmModal');
        if (!res || !res.ok) { setProviderResult((res && res.error) || '删除失败', 'warn'); return; }
        S.state = await window.api.loadState();
        await refreshProviders();
        closeModal('providerModal');
        renderAssistants();
        toast(res.usedBy
          ? '已删除接入；有 ' + res.usedBy + ' 个助手仍引用它，请重新选择'
          : '已删除接入');
      } catch (err) {
        closeModal('confirmModal');
        setProviderResult('删除失败：' + String(err && err.message || err), 'warn');
      }
    });
}

async function fetchProviderModels() {
  const provider = providerDraft();
  const key = $('#pKey').value.trim();
  const btn = $('#pFetchModels');
  // This response is only valid for the preset/base URL that is on screen now.
  // Changing preset (or opening another provider) invalidates it, even if the
  // edit happened while the request was still running.
  const seq = ++S.providerModelsSeq;
  btn.disabled = true;
  setProviderResult('正在向服务商拉取模型列表…');
  try {
    const res = await window.api.providerModels({ provider, apiKey: key });
    if (seq !== S.providerModelsSeq || $('#providerModal').hidden) return;
    const now = providerDraft();
    if (now.preset !== provider.preset || now.dialect !== provider.dialect ||
        now.baseUrl !== provider.baseUrl) return;
    if (res.models && res.models.length) {
      S.providerModelsDraft = res.models.slice();
      // Keep a model that the server actually listed; otherwise adopt the
      // first real entry. Leaving the previous preset's ID here was how a
      // fresh provider ended up saving a model its endpoint never offered.
      const cur = $('#pModel').value.trim();
      if (S.providerModelsDraft.indexOf(cur) === -1) {
        $('#pModel').value = S.providerModelsDraft[0] || '';
      }
      fillProviderModelList();
    }
    if (res.ok) {
      setProviderResult('已从服务端拉到 ' + res.models.length + ' 个模型。选择或手填一个作为默认模型。', 'ok');
    } else if (res.models && res.models.length) {
      setProviderResult(providerErrorText(res) + '。已保留 ' + res.models.length + ' 个预设/已保存模型，可手填。', 'warn');
    } else {
      setProviderResult(providerErrorText(res) + '。请手动填写模型 ID。', 'warn');
    }
  } catch (err) {
    if (seq === S.providerModelsSeq) {
      setProviderResult('拉取失败：' + String(err && err.message || err), 'warn');
    }
  } finally {
    btn.disabled = false;
  }
}

async function testProviderConnection() {
  const provider = providerDraft();
  const key = $('#pKey').value.trim();
  const model = $('#pModel').value.trim();
  const btn = $('#pTest');
  btn.disabled = true;
  setProviderResult('正在发一条极小请求测试连接…');
  try {
    const res = await window.api.providerTest({ provider, apiKey: key, model: model || undefined });
    if (res.ok) {
      const bits = ['连接成功', res.model, (res.ms / 1000).toFixed(1) + 's'];
      if (res.reply) bits.push('回复「' + res.reply.replace(/\s+/g, ' ').slice(0, 60) + '」');
      if (res.warning) bits.push('提示：' + res.warning);
      setProviderResult(bits.join(' · '), 'ok');
    } else {
      setProviderResult(providerErrorText(res) + (res.model ? '（模型 ' + res.model + '）' : ''), 'warn');
    }
  } catch (err) {
    setProviderResult('测试失败：' + String(err && err.message || err), 'warn');
  } finally {
    btn.disabled = false;
  }
}

/* ---- room ---- */
function renderRecentDirs(existing) {
  const box = $('#rRecentDirs');
  if (!box) return;
  if (existing) { box.hidden = true; box.innerHTML = ''; return; }
  const seen = new Set();
  const dirs = [];
  (S.state.rooms || []).forEach((r) => {
    const d = String(r.projectDir || '').trim();
    if (d && !seen.has(d)) { seen.add(d); dirs.push(d); }
  });
  if (!dirs.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<span class="recent-dirs-label">最近项目</span>' + dirs.slice(0, 6).map((d) =>
    `<button type="button" class="recent-dir" data-dir="${escapeHtml(d)}" title="${escapeHtml(d)}">${escapeHtml(baseName(d))}</button>`
  ).join('');
}

function openRoomModal(existing) {
  // Creating a room is safe while other rooms run; renaming is also safe. The
  // main process refuses a project-directory move or memory-bank switch while
  // this specific room is running, and that honest error is shown on save.
  S.editingRoom = existing || null;
  const currentDir = (room() && room().projectDir) || '';
  $('#roomModalTitle').textContent = existing ? '编辑群聊' : '新建群聊';
  $('#rName').value = existing ? existing.name : '';
  // Creating another room for the same project is the common case; prefill
  // the current room's directory instead of forcing a fresh folder picker.
  $('#rDir').value = existing ? (existing.projectDir || '') : currentDir;
  $('#rBank').value = existing ? (existing.hindsightBank || '') : '';
  renderRecentDirs(existing);
  $('#rBankNote').textContent = existing
    ? '当前实际使用：' + (hindsightBankFor(existing) || '（还没有）')
      + (existing.hindsightBank ? '（群聊里显式绑定）' : '（按前缀自动生成）')
      + '。两个群聊填同一个记忆库名，会共享长期记忆。'
    : '留空时按「记忆库前缀-群聊ID」自动生成；群聊 ID 创建后固定不变。';
  openModal('roomModal');
}

async function saveRoom() {
  const dir = $('#rDir').value.trim();
  const name = $('#rName').value.trim() || (dir ? baseName(dir) : '未命名群聊');
  const bank = $('#rBank').value.trim();
  const prev = room();
  const prevId = prev && prev.id;
  const prevDir = prev && prev.projectDir;
  try {
    if (S.editingRoom) {
      const res = await window.api.updateRoom({
        id: S.editingRoom.id,
        patch: { name, projectDir: dir, hindsightBank: bank },
      });
      if (!res || !res.ok) { toast((res && res.error) || '保存失败'); return; }
      S.state = await window.api.loadState();
    } else {
      const res = await window.api.createRoom({ name, projectDir: dir, hindsightBank: bank });
      if (!res || !res.ok || !res.state) { toast((res && res.error) || '新建失败'); return; }
      S.state = res.state;
    }
  } catch (err) {
    toast('保存失败：' + String(err && err.message || err));
    return;
  }
  closeModal('roomModal');
  const now = room();
  if (!S.editingRoom || !now || now.id !== prevId || now.projectDir !== prevDir) {
    resetDrawer();
  }
  renderAll();
  S.editingRoom = null;
}

async function switchRoom(id) {
  if (!id) return;
  const prev = room();
  if (prev && String(prev.id) === String(id)) {
    // Clicking the active room just returns to its chat view.
    setView('chat');
    return;
  }
  const box = $('#messages');
  // Remember where the reader was in the outgoing room. A running room stays
  // selectable: the main process keys runs by room and allows parallel work.
  if (prev && box && box.dataset.room === String(prev.id) && box.offsetParent) {
    S.scrollByRoom.set(String(prev.id), { top: box.scrollTop, stick: S.stick });
  }
  try {
    const res = await window.api.switchRoom(id);
    if (!res || !res.ok) { toast((res && res.error) || '切换群聊失败'); return; }
    S.state = res.state;
    const now = room();
    const key = now ? String(now.id) : '';
    const saved = key ? S.scrollByRoom.get(key) : null;
    // The incoming room restores its own position, or follows the newest
    // message the first time it is opened in this session.
    S.pendingScroll = key
      ? { roomId: key, top: saved ? saved.top : 0, stick: saved ? saved.stick : true }
      : null;
    S.stick = saved ? !!saved.stick : true;
    S.expanded.clear();
    // Drafts belong to the room that was open when they were added.
    clearDraftAttachments();
    S.composer.customMode = false;
    // The previous room's file tree and preview do not describe this room.
    resetDrawer();
    // Worktree metadata is room-scoped too; terminal buffers stay in
    // S.terminals so switching back keeps the same scrollback.
    S.worktree = {
      roomId: key, info: null, diff: null, loading: false, diffLoading: false,
      error: '', note: '', busyAction: '', annotate: null, editing: '',
      collapsed: new Set(),
    };
    renderAll();
    resyncRuns();
    syncTerminalUi();
    const iso = $('#pane-isolation');
    if (iso && !iso.hidden) loadWorktree(true);
  } catch (err) {
    toast('切换群聊失败：' + String(err && err.message || err));
  }
}

function toggleRoomMenu(force) {
  const menu = $('#roomMenu');
  const next = force !== undefined ? force : menu.hidden;
  menu.hidden = !next;
}

async function roomAction(act) {
  toggleRoomMenu(false);
  const r = room();
  if (!r) return;
  // The guard is per room, not global: another room may keep running while this
  // one is renamed, exported, or inspected. Only operations on *this* room that
  // would delete or repoint the data a run is writing to are blocked here; the
  // main process enforces the same rules.
  const running = roomRunning(r.id);
  if (running && (act === 'reset' || act === 'clear-messages'
    || act === 'clear-perms' || act === 'delete')) {
    toast('这个群聊正在运行，先停止再操作');
    return;
  }

  try {
    if (act === 'rename') { openRoomModal(r); return; }
    if (act === 'isolation') {
      // Activating the tab runs its normal loader; calling it here too would
      // race two reads of the same worktree.
      openRightPane('isolation');
      return;
    }
    if (act === 'bind') {
      if (running) { toast('这个群聊正在运行，先停止再更换项目目录'); return; }
      if (r.worktree) { toast('先在工作区面板里应用或删除隔离工作区，再更换项目目录'); return; }
      pickProjectForRoom();
      return;
    }

    if (act === 'export') {
      const res = await window.api.exportRoom(r.id);
      if (res.ok) toast('已导出到 ' + res.path);
      else if (!res.canceled) toast(res.error || '导出失败');
      return;
    }

    if (act === 'reset') {
      askConfirm('新开对话', '会清空助手在这个群聊里的上下文，聊天记录保留。', async () => {
        try {
          const res = await window.api.resetSessions(r.id);
          closeModal('confirmModal');
          if (!res || !res.ok) { toast((res && res.error) || '清空失败'); return; }
          toast('已清空智能体上下文');
        } catch (err) {
          closeModal('confirmModal');
          toast('清空失败：' + String(err && err.message || err));
        }
      });
      return;
    }

    if (act === 'clear-messages') {
      askConfirm('清空聊天记录', '这个群聊的全部消息和交付卡片都会被删除，无法恢复。', async () => {
        try {
          const res = await window.api.clearRoom({ id: r.id, what: 'messages' });
          if (!res || !res.ok) { closeModal('confirmModal'); toast((res && res.error) || '清空失败'); return; }
          S.state = await window.api.loadState();
          closeModal('confirmModal');
          renderAll();
          toast('聊天记录已清空');
        } catch (err) {
          closeModal('confirmModal');
          toast('清空失败：' + String(err && err.message || err));
        }
      });
      return;
    }

    if (act === 'clear-perms') {
      const res = await window.api.clearRoom({ id: r.id, what: 'permissions' });
      if (!res || !res.ok) { toast((res && res.error) || '清空失败'); return; }
      S.state = await window.api.loadState();
      renderPermissions();
      toast('权限记录已清空');
      return;
    }

    if (act === 'delete') {
      askConfirm('删除群聊', '「' + r.name + '」的消息、待办、记忆都会删除，项目目录里的文件不受影响。', async () => {
        try {
          const res = await window.api.deleteRoom(r.id);
          closeModal('confirmModal');
          if (!res || !res.ok) { toast((res && res.error) || '删除失败'); return; }
          S.state = res.state;
          renderAll();
          toast('群聊已删除');
        } catch (err) {
          closeModal('confirmModal');
          toast('删除失败：' + String(err && err.message || err));
        }
      });
    }
  } catch (err) {
    toast('操作失败：' + String(err && err.message || err));
  }
}

/* ---- delivery ---- */
async function setDelivery(messageId, status) {
  const r = room();
  if (!r) return;
  try {
    const res = await window.api.setDeliveryStatus({ roomId: r.id, messageId, status });
    if (!res || !res.ok) { toast((res && res.error) || '操作失败'); return; }
    const idx = r.messages.findIndex((m) => m.id === messageId);
    if (idx >= 0) r.messages[idx] = res.message;
    const el = document.querySelector(`.msg[data-id="${messageId}"]`);
    if (el && el.dataset.delivery) el.replaceWith(deliveryEl(res.message));
    renderDeliveries();
    renderRooms();
  } catch (err) {
    toast('操作失败：' + String(err && err.message || err));
  }
}

/* ---- file drawer ---- */
/**
 * "打开 / 定位" act on the file currently on screen. They start disabled so a
 * click can never silently do nothing; every selection change re-syncs them.
 */
function syncDrawerActions() {
  const r = room();
  const has = !!(S.currentFile && r && r.projectDir);
  const targets = [
    ['drawerOpen', '用本机应用打开'],
    ['drawerReveal', '在访达 / 资源管理器中显示'],
  ];
  for (const [id, title] of targets) {
    const btn = $('#' + id);
    if (!btn) continue;
    btn.disabled = !has;
    btn.title = has ? title : '先在左侧选择一个文件';
  }
}

/** Drop the preview state when the underlying room/project changes. */
function resetDrawer() {
  S.previewSeq++;
  S.currentFile = '';
  S.treeRel = '';
  closeDrawer();
  syncDrawerActions();
}

async function openDrawer(rel) {
  const r = room();
  if (!r || !r.projectDir) { toast('先绑定项目目录'); return; }
  $('#drawer').hidden = false;
  $('#filesBtn').classList.add('active');
  try {
    await loadTree(rel ? parentOf(rel) : (S.treeRel || ''));
    if (rel) await previewFile(rel);
  } catch (err) {
    $('#fileTree').innerHTML = '<div class="empty">读取目录失败：' + escapeHtml(String(err && err.message || err)) + '</div>';
  } finally {
    syncDrawerActions();
  }
}

function closeDrawer() {
  $('#drawer').hidden = true;
  $('#filesBtn').classList.remove('active');
  syncDrawerActions();
}

function parentOf(rel) {
  const parts = String(rel || '').split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

async function loadTree(rel) {
  const r = room();
  if (!r) return;
  S.treeRel = rel || '';
  const res = await window.api.listDir({ roomId: r.id, rel: S.treeRel });
  const box = $('#fileTree');
  if (!res.ok) {
    box.innerHTML = '<div class="empty">' + escapeHtml(res.error || '读取失败') + '</div>';
    return;
  }
  const up = S.treeRel
    ? `<div class="tnode dir" data-rel="${escapeHtml(res.parent)}"><span class="ti">↰</span><span class="tn">..</span></div>`
    : '';
  const rows = res.entries.map((e) => {
    const icon = e.type === 'dir' ? '▸' : (e.kind === 'image' ? '◫' : (e.kind === 'html' ? '◧' : '·'));
    return `<div class="tnode ${e.type === 'dir' ? 'dir' : ''}" data-rel="${escapeHtml((S.treeRel ? S.treeRel + '/' : '') + e.name)}" data-type="${e.type}">
      <span class="ti">${icon}</span>
      <span class="tn">${escapeHtml(e.name)}</span>
      ${e.type === 'dir' ? '' : '<span class="ts">' + fmtBytes(e.size) + '</span>'}
    </div>`;
  }).join('');
  box.innerHTML = up + rows;
  $('#drawerPath').textContent = r.projectDir + (S.treeRel ? '/' + S.treeRel : '');
}

async function previewFile(rel) {
  const r = room();
  if (!r) return;
  const seq = ++S.previewSeq;
  S.currentFile = rel;
  syncDrawerActions();
  $$('#fileTree .tnode').forEach((n) => n.classList.toggle('sel', n.dataset.rel === rel));
  const viewer = $('#fileViewer');
  viewer.innerHTML = '<div class="notice">读取中…</div>';
  let res;
  try {
    res = await window.api.previewFile({ roomId: r.id, rel });
  } catch (err) {
    res = { ok: false, error: String(err && err.message || err) };
  }
  // A slower earlier read must not replace the file the user selected later.
  if (seq !== S.previewSeq) return;
  if (!res.ok) {
    // Keep no stale selection: open/reveal would otherwise act on a file the
    // viewer could not read.
    S.currentFile = '';
    syncDrawerActions();
    viewer.innerHTML = '<div class="notice">打不开：<b>' + escapeHtml(res.error || '未知错误') + '</b></div>';
    return;
  }
  $('#drawerPath').textContent = r.projectDir + '/' + res.rel;

  if (res.kind === 'image') {
    viewer.innerHTML = `<div class="vhead">${escapeHtml(res.rel)} · ${fmtBytes(res.size)}</div>
      <img class="shot" src="${res.dataUrl}" alt="${escapeHtml(res.rel)}" />`;
    return;
  }
  if (res.kind === 'html') {
    const notes = (res.notes || []).length
      ? `<div class="notes">预览限制：<span>${res.notes.map(escapeHtml).join(' · ')}</span></div>`
      : '<div class="notes">预览限制：<span>脚本已禁用 · 外部资源已阻断</span></div>';
    const frame = document.createElement('iframe');
    frame.className = 'preview';
    frame.setAttribute('sandbox', '');      // no scripts, no same-origin, no forms
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.srcdoc = res.html;
    viewer.innerHTML = `<div class="vhead">${escapeHtml(res.rel)} · ${fmtBytes(res.size)} · 静态预览</div>` + notes;
    viewer.appendChild(frame);
    return;
  }
  if (res.kind === 'binary') {
    viewer.innerHTML = `<div class="vhead">${escapeHtml(res.rel)} · ${fmtBytes(res.size)}</div>
      <div class="notice">${escapeHtml(res.note || '二进制文件不在这里预览。')}</div>`;
    return;
  }
  const lines = String(res.text || '').split('\n');
  const body = lines.map((line, i) =>
    `<span class="ln">${i + 1}</span>${escapeHtml(line)}`).join('\n');
  viewer.innerHTML = `<div class="vhead">${escapeHtml(res.rel)} · ${fmtBytes(res.size)}${res.truncated ? ' · 已截断' : ''}</div>
    <pre class="code">${body}</pre>`;
}

/* ---- install ---- */
/** Long absolute paths break mid-token in a narrow modal; keep the tail. */
function elidePath(p, keep) {
  const s = String(p || '');
  const parts = s.split(/[/\\]/).filter(Boolean);
  if (parts.length <= (keep || 3)) return s;
  return '…/' + parts.slice(-(keep || 3)).join('/');
}

/** Empty subtitle = no subtitle. A blank paragraph still eats a line. */
function setInstallSub(text) {
  const el = $('#installSub');
  el.textContent = text || '';
  el.hidden = !text;
}

/** One-line status suffix for the install picker. */
function installBadge(row) {
  if (row.reason === 'bundled') return '已内置';
  if (row.reason === 'already-installed') return '已可用';
  if (row.method) return '可安装';
  return '需手动';
}

/**
 * Render the plan for the selected agent. Kept separate from openInstall so
 * switching the picker does not refill the picker or wipe the log.
 */
async function applyInstallPlan(agentId) {
  const box = $('#installPlan');
  const go = $('#installGo');
  go.hidden = true;
  go.disabled = true;
  go.textContent = '开始安装';
  box.innerHTML = '<div class="empty">正在检查…</div>';
  $('#installLog').textContent = '';

  let plan;
  try { plan = await window.api.planInstall(agentId); } catch (err) {
    box.innerHTML = '<div class="warnline">检查失败：' +
      escapeHtml(String(err && err.message || err)) + '</div>';
    return;
  }
  if (!plan) {
    box.innerHTML = '<div class="warnline">没有拿到安装方案。</div>';
    return;
  }

  if (plan.reason === 'bundled' || plan.reason === 'already-installed') {
    // Nothing to do: the binary is already there. Say where it came from
    // instead of offering an install button that would be a no-op.
    box.innerHTML =
      '<div class="okline">✓ ' + escapeHtml(plan.message) + '</div>' +
      (plan.path
        ? '<div class="pathline" title="' + escapeHtml(plan.path) + '">' +
          escapeHtml(elidePath(plan.path, 3)) + '</div>'
        : '');
    $('#installTitle').textContent = '开箱即用';
    setInstallSub('');
  } else if (!plan.ok) {
    box.innerHTML = '<div class="warnline">' + escapeHtml(plan.message || '无法自动安装。') + '</div>' +
      (plan.manual ? '<div class="pathline">' + escapeHtml(plan.manual) + '</div>' : '');
    $('#installTitle').textContent = '当前环境';
    setInstallSub('');
  } else {
    box.innerHTML =
      escapeHtml(plan.message || '') +
      '<div class="kv"><span>方式</span><b>' + escapeHtml(plan.method === 'npm' ? 'npm（装到应用目录）' :
        plan.method === 'download' ? '直接下载官方二进制包' : plan.method) + '</b></div>' +
      '<div class="kv"><span>位置</span><b class="mono">' + escapeHtml(plan.installDir || '') + '</b></div>' +
      '<div class="kv"><span>命令</span><b class="mono">' + escapeHtml(plan.command || '') + '</b></div>' +
      '<div class="okline">不会用 sudo，也不会写进系统全局目录。</div>';
    go.hidden = false;
    go.disabled = false;
    $('#installTitle').textContent = '安装智能体';
    setInstallSub('');
  }
}

async function openInstall(agentId) {
  if (anyRunning()) { toast('有群聊正在运行，先停止再安装智能体'); return; }
  if (S.login.busy) { toast('正在登录智能体，先完成或取消登录再安装'); return; }
  const sel = $('#installAgent');
  let rows = [];
  try { rows = (await window.api.installable()) || []; } catch (_) { rows = []; }

  // Installable targets first, then the ones already present, then those that
  // need a manual step. A picker that buried the actionable entries made the
  // dialog look like it only ever handled OpenCode.
  const rank = (r) => (r.method ? 0 : r.reason === 'bundled' || r.reason === 'already-installed' ? 1 : 2);
  const sorted = rows.slice().sort((a, b) => rank(a) - rank(b));
  if (sorted.length) {
    sel.innerHTML = sorted.map((r) =>
      `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label)} · ${installBadge(r)}</option>`).join('');
    sel.disabled = false;
  } else {
    // The list IPC failed. Keep the dialog usable for the one target the app
    // always ships.
    sel.innerHTML = '<option value="opencode">OpenCode</option>';
    sel.disabled = true;
  }

  // Default to the agent this build ships with. Opening the dialog on an
  // arbitrary npm target made the shipped runtime look like it still needed
  // installing; the picker is there when the user wants another agent.
  const ids = sorted.map((r) => r.id);
  const wanted = agentId ||
    ['opencode', 'zcode', 'workbuddy'].find((id) => ids.indexOf(id) !== -1) ||
    (sorted.find((r) => r.method) || {}).id || 'opencode';
  if ([...sel.options].some((o) => o.value === wanted)) sel.value = wanted;

  $('#installLog').textContent = '';
  openModal('installModal');
  await applyInstallPlan(sel.value || wanted);
}

async function runInstall() {
  if (S.installBusy) return;
  if (anyRunning()) { toast('有群聊正在运行，先停止再安装智能体'); return; }
  const go = $('#installGo');
  const sel = $('#installAgent');
  const cancel = $('#installCancel');
  const close = $('#installClose');
  const agentId = (sel && sel.value) || 'opencode';
  S.installBusy = true;
  go.disabled = true;
  go.textContent = '安装中…';
  if (sel) sel.disabled = true;
  if (close) close.disabled = true;
  if (cancel) { cancel.hidden = false; cancel.disabled = false; cancel.textContent = '取消安装'; }
  $('#installLog').textContent = '';
  let res;
  try {
    res = await window.api.install(agentId);
  } catch (err) {
    res = { ok: false, error: String(err && err.message || err) };
  } finally {
    S.installBusy = false;
    if (cancel) cancel.hidden = true;
    if (sel) sel.disabled = false;
    if (close) close.disabled = false;
  }
  go.disabled = false;
  go.textContent = '开始安装';
  if (res && res.cancelled) {
    const prior = $('#installLog').textContent;
    // Re-check the real state: a kill can still leave a usable binary (or a
    // partial npm tree), and the panel must say which one it is.
    try { await applyInstallPlan(agentId); } catch (_) { /* keep the note below */ }
    const usable = !!$('#installPlan .okline');
    setInstallSub(usable ? '安装已取消；检查结果显示这个智能体已经可用。' : '安装已取消。');
    $('#installLog').textContent = prior + '\n[已取消] 已请求停止安装' +
      (usable ? '；检查结果显示它已经装好了。' : res.partial
        ? '；npm / pip 可能留下了不完整的文件，重新安装会覆盖它们。' : '。') +
      '\n';
    return;
  }
  if (!res || !res.ok) {
    $('#installLog').textContent += '\n[失败] ' + ((res && res.error) || '未知错误') + '\n';
    if (res && res.plan && res.plan.installDir) {
      $('#installLog').textContent += '[目录] ' + res.plan.installDir + '\n';
    }
    return;
  }
  $('#installLog').textContent += '\n[完成] ' + res.binPath + '\n';
  // Fast fs-only detect paints immediately; versions arrive in the background.
  const repaintAgents = () => {
    renderEnv();
    renderAssistants();
    // The assistant dialog may be open behind the install modal: rebuild only
    // its agent list so the freshly installed CLI becomes selectable without
    // discarding a half-typed assistant.
    if (!$('#assistantModal').hidden) {
      fillAssistantAgentOptions(S.editingAssistant);
      syncAssistantMode(S.editingAssistant);
    }
  };
  S.agents = await window.api.detect();
  repaintAgents();
  window.api.probe().then((rows) => {
    if (!Array.isArray(rows) || !rows.length) return;
    S.agents = rows;
    repaintAgents();
  }).catch(() => {});
  go.hidden = true;
  $('#installPlan').innerHTML = '<div class="okline">✓ 已就绪：' + escapeHtml(res.binPath) + '</div>';
}

/* ---- one-click login ---- */
function loginStateLabel(state) {
  return ({
    starting: '正在启动',
    'waiting-method': '等待选择登录方式',
    'waiting-browser': '等待浏览器确认',
    verifying: '正在核对登录状态',
    success: '登录成功',
    failed: '登录失败',
    canceled: '已取消',
  })[state] || '';
}

function renderLogin() {
  const L = S.login;
  const info = L.info;
  const title = $('#loginTitle');
  const sub = $('#loginSub');
  const plan = $('#loginPlan');
  const go = $('#loginGo');
  const cancel = $('#loginCancel');
  const installBtn = $('#loginInstall');
  if (!title) return;

  title.textContent = (info && info.title) || '一键登录';
  if (!info) {
    sub.textContent = '正在检查这个智能体的登录能力…';
    plan.innerHTML = '';
    go.hidden = true;
    installBtn.hidden = true;
    cancel.textContent = '关闭';
  } else {
    sub.textContent = info.detail || info.reason || '';
    if (info.supported) {
      plan.innerHTML = '<div class="okline">✓ 已在本机验证这条登录流程：' +
        escapeHtml(info.mode === 'device' ? '官方设备授权' : 'WorkBuddy 自带 CLI 授权') +
        '。全程不需要手动打开终端。</div>' +
        (info.bin ? '<div class="pathline mono" title="' + escapeHtml(info.path || '') + '">' +
          escapeHtml(info.bin) + '</div>' : '');
    } else {
      const tone = info.mode === 'blocked' ? 'warnline' : 'okline';
      plan.innerHTML = '<div class="' + tone + '">' + escapeHtml(info.reason || '这个智能体不支持一键登录。') + '</div>';
    }
    go.hidden = !info.supported;
    go.disabled = !!L.busy;
    go.textContent = L.busy ? '登录中…' : '开始登录';
    installBtn.hidden = !(info.mode === 'missing' || info.mode === 'guide');
  }

  const methods = $('#loginMethods');
  methods.hidden = !L.methods.length;
  methods.innerHTML = L.methods.map((m) =>
    '<button class="ghost login-method" data-login-method="' + escapeHtml(m.id) + '"' +
    (L.busy ? ' disabled' : '') + ' title="' + escapeHtml(m.description || '') + '">' +
    escapeHtml(m.name || m.id) + '</button>').join('');

  const urlWrap = $('#loginUrlWrap');
  urlWrap.hidden = !L.url;
  if (L.url) {
    $('#loginUrl').value = L.url;
    $('#loginCodeWrap').hidden = !L.code;
    $('#loginCode').textContent = L.code || '';
    $('#loginOpen').disabled = !L.url;
  }

  const stateEl = $('#loginState');
  const label = loginStateLabel(L.state);
  stateEl.hidden = !(label || L.message);
  stateEl.className = 'login-state' + (L.state === 'success' ? ' ok'
    : (L.state === 'failed' ? ' bad' : ''));
  stateEl.innerHTML = (label ? '<b>' + escapeHtml(label) + '</b>' : '') +
    (L.message ? '<span>' + escapeHtml(L.message) + '</span>' : '');

  const log = $('#loginLog');
  log.hidden = !L.log.length;
  log.textContent = L.log.join('\n');
  log.scrollTop = log.scrollHeight;

  cancel.textContent = L.busy ? '取消登录' : '关闭';
}

async function openLogin(agentId) {
  if (!agentId) return;
  // Starting a login rewrites the CLI's credential store, which a run may be
  // using right now (and WorkBuddy's ACP handshake would collide too).
  if (anyRunning()) { toast('有群聊正在运行，先停止再登录'); return; }
  if (S.installBusy) { toast('正在安装智能体，等安装结束再登录'); return; }
  const L = S.login;
  if (L.busy) {
    toast('已有一个登录流程在进行中，请先完成或取消。');
    return;
  }
  Object.assign(L, {
    agentId, info: null, state: '', message: '', url: '', code: '',
    methods: [], log: [], refreshedFor: '',
  });
  openModal('loginModal');
  renderLogin();
  let info = null;
  try {
    info = await window.api.loginInfo(agentId);
  } catch (err) {
    L.info = {
      supported: false, mode: 'guide',
      title: '一键登录',
      reason: '读取登录能力失败：' + String(err && err.message || err),
    };
    renderLogin();
    return;
  }
  if (L.agentId !== agentId) return; // user closed/switched while checking
  L.info = info;
  renderLogin();
}

async function startLogin(methodId) {
  const L = S.login;
  const info = L.info;
  if (!info || !info.supported || L.busy) return;
  L.busy = true;
  L.state = 'starting';
  L.message = '正在启动官方登录流程…';
  L.url = '';
  L.code = '';
  L.methods = [];
  L.log = [];
  renderLogin();

  let res;
  try {
    res = await window.api.login(L.agentId, methodId || '');
  } catch (err) {
    res = { ok: false, error: '启动登录失败：' + String(err && err.message || err) };
  }
  // Terminal events normally arrive before the promise resolves. Reconcile
  // from the return value too, so an IPC hiccup cannot leave the dialog busy.
  L.busy = false;
  if (res && res.ok) {
    L.state = 'success';
    L.message = res.message || '登录完成。回到对话框重新发送即可。';
  } else if (res && res.canceled) {
    L.state = 'canceled';
    L.message = res.error || '已取消登录。';
  } else if (res) {
    L.state = (L.state === 'canceled') ? 'canceled' : 'failed';
    L.message = res.error || res.message || '登录没有完成。';
  }
  renderLogin();
  if (res && res.ok) refreshAfterLogin(L.agentId);
}

function handleLoginEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  const L = S.login;
  if (ev.agentId && L.agentId && ev.agentId !== L.agentId) return;
  if (ev.type === 'login_state') {
    L.state = String(ev.state || '');
    L.message = String(ev.message || '');
    if (ev.state === 'success' || ev.state === 'failed' || ev.state === 'canceled') L.busy = false;
    else L.busy = true;
  } else if (ev.type === 'login_url') {
    L.url = String(ev.url || '');
    L.code = String(ev.code || '');
    L.busy = true;
  } else if (ev.type === 'login_methods') {
    L.methods = Array.isArray(ev.methods) ? ev.methods : [];
    L.busy = true;
  } else if (ev.type === 'login_log') {
    if (typeof ev.line === 'string' && ev.line) L.log.push(ev.line);
    if (L.log.length > 80) L.log = L.log.slice(-80);
  }
  renderLogin();
  if (ev.type === 'login_state' && ev.state === 'success') refreshAfterLogin(L.agentId);
}

/**
 * Re-detect after a successful login. Model lists are re-read from the CLI —
 * a successful login does not guarantee every model, but the UI must never
 * keep showing a pre-login list it now knows is stale.
 */
async function refreshAfterLogin(agentId) {
  const L = S.login;
  if (!agentId || L.refreshedFor === agentId) return;
  L.refreshedFor = agentId;
  try {
    S.agents = await window.api.detect();
    renderEnv();
    renderAssistants();
    if (!$('#assistantModal').hidden) {
      fillAssistantAgentOptions(S.editingAssistant, $('#aAgent').value);
      const cur = $('#aAgent').value;
      if (cur && cur !== 'api') loadModelsFor(cur);
    }
    if (agentId) delete S.composer.models[agentId];
    renderComposer();
    toast('登录成功，模型列表已重新读取');
    window.api.probe().then((rows) => {
      if (!Array.isArray(rows) || !rows.length) return;
      S.agents = rows;
      renderEnv();
      renderAssistants();
    }).catch(() => {});
  } catch (_) { /* the login itself already succeeded; refresh is best-effort */ }
}

function cancelOrCloseLogin() {
  const L = S.login;
  if (L.busy && L.agentId) {
    window.api.cancelLogin(L.agentId).catch(() => {});
    return;
  }
  closeModal('loginModal');
}

async function copyLoginCode() {
  const code = S.login.code;
  if (!code) return;
  try { await window.api.copyText(code); toast('一次性代码已复制'); }
  catch (_) { toast('复制失败，请手动选择代码'); }
}

function openLoginUrl() {
  const url = S.login.url;
  if (!url) return;
  window.api.openLoginUrl(url).then((res) => {
    if (res && res.ok === false) toast(res.error || '打不开这个地址');
  }).catch(() => toast('打不开这个地址'));
}

/* ---- diagnostics ---- */
async function openDiag() {
  let d;
  try {
    d = await window.api.diagnostics();
  } catch (err) {
    toast('读取诊断信息失败：' + String(err && err.message || err));
    return;
  }
  if (!d || !d.app) { toast('诊断信息不完整，无法显示'); return; }
  // Defensive defaults: a partial report must not throw halfway through and
  // leave the user staring at an empty modal.
  d = d || {};
  d.runtime = d.runtime || {};
  d.env = d.env || {};
  d.tools = d.tools || {};
  d.agents = d.agents || [];
  d.paths = d.paths || { stateFile: {} };
  d.state = d.state || {};
  d.rooms = d.rooms || [];
  d.errors = d.errors || [];
  const yes = (v) => v ? '<span class="ok">是</span>' : '<span class="no">否</span>';
  const rows = [];
  rows.push('<h3>运行时</h3><table>');
  rows.push('<tr><th>版本</th><td>' + escapeHtml(d.app.version) + (d.app.packaged ? '（已打包）' : '（源码运行）') + '</td></tr>');
  rows.push('<tr><th>Electron</th><td>' + escapeHtml(d.runtime.electron) + '</td></tr>');
  rows.push('<tr><th>Node</th><td>' + escapeHtml(d.runtime.node) + '</td></tr>');
  rows.push('<tr><th>Chromium</th><td>' + escapeHtml(d.runtime.chrome) + '</td></tr>');
  rows.push('<tr><th>系统</th><td>' + escapeHtml(d.runtime.platform + ' / ' + d.runtime.arch + ' / ' + d.runtime.osRelease) + '</td></tr>');
  rows.push('</table>');

  rows.push('<h3>运行环境</h3><table>');
  rows.push('<tr><th>内置智能体</th><td>' + (d.env.bundledOpencode
    ? '有 · ' + escapeHtml(elidePath(d.env.bundledDir, 4)) : '无') + '</td></tr>');
  rows.push('<tr><th>安装目录</th><td>' + escapeHtml(elidePath(d.env.runtimeDir, 4)) + '</td></tr>');
  rows.push('<tr><th>PATH</th><td>' + d.env.pathEntries + ' 个目录 · 登录 shell ' +
    (d.env.loginPathFound ? '已取得' : '未取得') + '</td></tr>');
  rows.push('</table>');

  rows.push('<h3>外部工具</h3><table><tr><th>工具</th><th>状态</th><th>版本</th><th>路径</th></tr>');
  for (const k of ['node', 'npm', 'git']) {
    const t = d.tools[k];
    rows.push('<tr><td>' + k + '</td><td>' + yes(t.found) + '</td><td>' + escapeHtml(t.version || '—') +
      '</td><td>' + escapeHtml(t.path || '—') + '</td></tr>');
  }
  rows.push('</table>');

  rows.push('<h3>智能体</h3><table><tr><th>名称</th><th>支持</th><th>已装</th><th>来源</th><th>版本</th></tr>');
  for (const a of d.agents) {
    rows.push('<tr><td>' + escapeHtml(a.label) + '</td><td>' + escapeHtml(a.supportLabel) + '</td><td>' +
      yes(a.installed) + '</td><td>' + escapeHtml(a.sourceLabel || '—') + '</td><td>' +
      escapeHtml(a.version || '—') + '</td></tr>');
  }
  rows.push('</table>');

  rows.push('<h3>数据</h3><table>');
  rows.push('<tr><th>数据目录</th><td>' + escapeHtml(d.paths.userData) + '</td></tr>');
  rows.push('<tr><th>状态文件</th><td>' + escapeHtml(d.paths.stateFile.path) + '（' +
    (d.paths.stateFile.exists ? fmtBytes(d.paths.stateFile.size) : '不存在') + '）</td></tr>');
  rows.push('<tr><th>结构版本</th><td>' + d.state.schemaVersion + '</td></tr>');
  rows.push('<tr><th>主题</th><td>' + escapeHtml(d.state.theme) + '</td></tr>');
  rows.push('</table>');

  rows.push('<h3>群聊</h3><table><tr><th>名称</th><th>消息</th><th>待办</th><th>目录</th></tr>');
  for (const r of d.rooms) {
    rows.push('<tr><td>' + escapeHtml(r.name) + '</td><td>' + r.messages + '</td><td>' + r.tasks +
      '</td><td>' + escapeHtml(r.projectDir || '—') + ' ' + (r.projectDir ? (r.dirExists ? '✓' : '✗') : '') + '</td></tr>');
  }
  rows.push('</table>');

  if (d.errors.length) {
    rows.push('<h3>最近的失败</h3>');
    for (const e of d.errors.slice(0, 6)) {
      rows.push('<div style="border-left:2px solid var(--salmon);padding:4px 0 4px 9px;margin:6px 0">' +
        escapeHtml(new Date(e.ts).toLocaleString('zh-CN') + ' · ' + (e.assistant || '') + ' · ' + e.room) +
        '<div style="color:var(--fg-4)">' + escapeHtml((e.error || '').slice(0, 300)) + '</div></div>');
    }
  }

  $('#diagBody').innerHTML = rows.join('');
  openModal('diagModal');
}

/* ---- mention autocomplete ---- */
function updateMention() {
  const ta = $('#input');
  const pos = ta.selectionStart;
  const before = ta.value.slice(0, pos);
  const m = before.match(/@([^\s@]*)$/);
  const pop = $('#mentionPop');
  if (!m) { pop.hidden = true; S.mention.open = false; return; }

  const q = m[1].toLowerCase();
  const items = assistants().filter((a) => !q || a.name.toLowerCase().includes(q));
  if (!items.length) { pop.hidden = true; S.mention.open = false; return; }

  S.mention = { open: true, items, index: 0, start: pos - m[0].length };
  pop.innerHTML = items.map((a, i) =>
    `<button data-i="${i}" class="${i === 0 ? 'sel' : ''}">
      <span class="av" style="background:${escapeHtml(colorOf(a))}">${escapeHtml(a.name.slice(0, 1))}</span>
      <span>${escapeHtml(a.name)}</span>
    </button>`).join('');
  pop.hidden = false;
}

function acceptMention(i) {
  const ta = $('#input');
  const item = S.mention.items[i];
  if (!item) return;
  const pos = ta.selectionStart;
  ta.value = ta.value.slice(0, S.mention.start) + '@' + item.name + ' ' + ta.value.slice(pos);
  const caret = S.mention.start + item.name.length + 2;
  ta.setSelectionRange(caret, caret);
  $('#mentionPop').hidden = true;
  S.mention.open = false;
  ta.focus();
  autoGrow();
}

/* ----------------------------------------------------------------------- boot */
function bootBanner(text) {
  let el = $('#bootError');
  if (!el) {
    el = document.createElement('div');
    el.id = 'bootError';
    el.className = 'boot-error';
    document.body.appendChild(el);
  }
  el.innerHTML = '<span class="msg"></span><button class="x" title="关闭">×</button>';
  el.querySelector('.msg').textContent = text;
  el.querySelector('.x').addEventListener('click', () => el.remove());
}

/** Minimal in-memory state so the UI still responds if the store is unreadable. */
function blankState() {
  const id = 'local';
  return {
    rooms: [{ id, name: '项目群聊（未保存）', projectDir: '', messages: [], createdAt: Date.now(), memory: [], permissions: [] }],
    activeRoomId: id, assistants: [], tasks: [], memory: [], providers: [],
    settings: { timeoutSec: 300, injectMemory: true, autoApprove: false, foldFilesAt: 5 },
    theme: 'dark',
  };
}

async function boot() {
  // Fail-soft bootstrap.
  // The old version awaited info/detect/loadState before attaching a single
  // listener. Any rejection — a slow CLI probe, an unreadable state file, a
  // render error on an unexpected shape — left the window painted but every
  // button dead, which is exactly the "导入按钮没有反应" report. Each step is
  // now isolated, listeners are attached before the first render, and a
  // failure is shown in a banner instead of killing the window.
  const problems = [];
  try { S.info = await window.api.info(); } catch (err) {
    S.info = {};
    problems.push('读取应用信息失败：' + String(err && err.message || err));
  }
  S.secureStorage = S.info.secureStorage || null;
  if (S.info.platform === 'darwin') document.body.classList.add('darwin');

  try { S.agents = await window.api.detect(); } catch (err) {
    S.agents = [];
    problems.push('检测智能体失败：' + String(err && err.message || err));
  }

  try {
    S.state = await window.api.loadState();
  } catch (err) {
    problems.push('读取项目数据失败：' + String(err && err.message || err));
    try {
      const res = await window.api.createRoom({ name: '项目群聊', projectDir: '' });
      S.state = res.state;
    } catch (err2) {
      S.state = blankState();
      problems.push('无法创建项目，当前改动不会保存：' + String(err2 && err2.message || err2));
    }
  }

  try {
    if (!S.state.rooms || !S.state.rooms.length) {
      const res = await window.api.createRoom({ name: '项目群聊', projectDir: '' });
      S.state = res.state;
    }
    if (!S.state.activeRoomId) {
      S.state = await window.api.saveState({ activeRoomId: S.state.rooms[0].id });
    }
  } catch (err) {
    problems.push('初始化项目失败：' + String(err && err.message || err));
    if (!S.state.rooms || !S.state.rooms.length) S.state = blankState();
    if (!S.state.activeRoomId) S.state.activeRoomId = S.state.rooms[0].id;
  }

  try { applyTheme(S.state.theme || 'dark', false); } catch (_) { /* keep default */ }

  window.api.onEvent(handleEvent);
  if (window.api.onLoginEvent) window.api.onLoginEvent(handleLoginEvent);

  // ---- theme / shell / command palette
  loadLayout();
  applyLayout();
  const cmdKey = $('#cmdKey');
  if (cmdKey) cmdKey.textContent = isMacPlatform() ? '⌘K' : 'Ctrl K';
  $('#themeBtn').addEventListener('click', toggleTheme);
  $$('#themeSeg button').forEach((b) => b.addEventListener('click', () => {
    applyTheme(b.dataset.theme, true);
  }));
  $('#cmdBtn').addEventListener('click', openPalette);
  $('#sideToggle').addEventListener('click', () => togglePanel('side'));
  $('#rightToggle').addEventListener('click', () => togglePanel('right'));
  $('#helpBtn').addEventListener('click', openShortcuts);
  $('#paletteInput').addEventListener('input', () => {
    S.palette.index = 0;
    renderPalette();
  });
  $('#paletteInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); movePalette(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); movePalette(-1); return; }
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (S.palette.items.length) runPalette(S.palette.index);
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePalette(); }
  });
  $('#paletteList').addEventListener('click', (e) => {
    const item = e.target.closest('.palette-item');
    if (item) runPalette(Number(item.dataset.i));
  });
  $('#paletteList').addEventListener('mousemove', (e) => {
    const item = e.target.closest('.palette-item');
    if (!item) return;
    const i = Number(item.dataset.i);
    if (Number.isNaN(i) || i === S.palette.index) return;
    S.palette.index = i;
    $$('#paletteList .palette-item').forEach((el) => {
      const on = Number(el.dataset.i) === i;
      el.classList.toggle('sel', on);
      el.setAttribute('aria-selected', String(on));
    });
  });
  $$('.modal').forEach((m) => {
    if (!m.hasAttribute('role')) m.setAttribute('role', 'dialog');
    if (!m.hasAttribute('aria-modal')) m.setAttribute('aria-modal', 'true');
  });

  // ---- composer
  $('#input').addEventListener('input', () => { autoGrow(); updateMention(); });
  $('#input').addEventListener('click', updateMention);
  $('#input').addEventListener('keydown', (e) => {
    if (S.mention.open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = S.mention.items.length;
        S.mention.index = (S.mention.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
        $$('#mentionPop button').forEach((b, i) => b.classList.toggle('sel', i === S.mention.index));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acceptMention(S.mention.index); return; }
      if (e.key === 'Escape') { $('#mentionPop').hidden = true; S.mention.open = false; return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  $('#mentionPop').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) acceptMention(Number(b.dataset.i));
  });
  $('#sendBtn').addEventListener('click', send);
  $('#stopBtn').addEventListener('click', () => {
    // Stop only the room on screen; other rooms keep working. The main process
    // keys runs by room, so no global stop is needed here.
    const r = room();
    if (r) window.api.cancel(r.id).catch(() => {});
  });

  // ---- chat <-> terminal: one shell per room, kept alive while hidden
  $$('.view-btn').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  $('#termInput').addEventListener('keydown', termKeydown);
  $('#termInput').addEventListener('compositionstart', () => { termComposing = true; });
  $('#termInput').addEventListener('compositionend', (e) => {
    termComposing = false;
    if (e.data) termSend(e.data);
    if (e.target) e.target.value = '';
  });
  $('#termInput').addEventListener('input', (e) => {
    // Normal keys are consumed in keydown. This fallback covers IME text that
    // was committed without a keydown we could translate.
    if (termComposing || !e.target || !e.target.value) return;
    const text = e.target.value;
    e.target.value = '';
    termSend(text);
  });
  $('#termInput').addEventListener('paste', (e) => {
    const text = e.clipboardData ? e.clipboardData.getData('text') : '';
    if (!text) return;
    e.preventDefault();
    // A paste is one terminal input, but typed Enter in a shell is CR. Turn
    // pasted newlines into CR so multi-line commands run line by line.
    termSend(text.replace(/\r?\n/g, '\r'));
  });
  $('#termOut').addEventListener('scroll', () => {
    const r = room();
    const out = $('#termOut');
    const t = r && termOf(r.id);
    if (!t || !out) return;
    // New output follows only while the reader is at the bottom, exactly like a
    // native terminal. Scrolling up pins the current view.
    t.follow = out.scrollTop + out.clientHeight >= out.scrollHeight - 24;
  });
  $('#termOut').addEventListener('mouseup', () => {
    const sel = window.getSelection();
    if (!sel || !sel.toString()) $('#termInput').focus();
  });
  $('#termInterrupt').addEventListener('click', () => {
    const r = room();
    if (!r) return;
    window.api.terminalInterrupt(r.id)
      .catch((err) => toast('中断失败：' + String(err && err.message || err)));
  });
  $('#termClear').addEventListener('click', async () => {
    const r = room();
    if (!r) return;
    try {
      const res = await window.api.terminalClear(r.id);
      if (!res || !res.ok) { toast((res && res.error) || '清屏失败'); return; }
      const t = termOf(r.id);
      // Main cleared its own scrollback; drop the renderer copy too so a later
      // snapshot cannot resurrect old output.
      if (t) { t.buffer = ''; t.dropped = 0; t.follow = true; }
      paintTerminal();
    } catch (err) {
      toast('清屏失败：' + String(err && err.message || err));
    }
  });
  $('#termRestart').addEventListener('click', async () => {
    const r = room();
    if (!r) return;
    try {
      const res = await window.api.terminalRestart(r.id);
      if (!res || !res.ok) { toast((res && res.error) || '重启终端失败'); return; }
      adoptTerminal(String(r.id), res);
      paintTerminal();
      refreshTerminalMeta();
    } catch (err) {
      toast('重启终端失败：' + String(err && err.message || err));
    }
  });

  // ---- composer assistant / model picks
  $('#pickAssistant').addEventListener('change', async () => {
    const id = $('#pickAssistant').value;
    if (!id) return;
    S.composer.customMode = false;
    await persistComposerSelection({ assistantId: id });
    renderComposer();
  });
  $('#pickModel').addEventListener('change', async () => {
    const a = composerAssistant();
    const el = $('#pickModel');
    if (!a || !el || el.disabled) return;
    if (el.value === '__custom__') {
      S.composer.customMode = true;
      renderComposer();
      const custom = $('#pickModelCustom');
      if (custom) { custom.focus(); custom.select(); }
      return;
    }
    S.composer.customMode = false;
    const ok = await persistComposerSelection({ assistantId: a.id, model: el.value.trim() });
    if (ok) renderComposer();
  });
  const commitCustomModel = async () => {
    const a = composerAssistant();
    const custom = $('#pickModelCustom');
    if (!a || !custom || custom.hidden || custom.disabled) return;
    const model = custom.value.trim();
    S.composer.customMode = false;
    const ok = await persistComposerSelection({ assistantId: a.id, model });
    if (ok) renderComposer();
  };
  $('#pickModelCustom').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); commitCustomModel(); }
    if (e.key === 'Escape') { e.preventDefault(); S.composer.customMode = false; renderComposer(); }
  });
  $('#pickModelCustom').addEventListener('blur', () => { commitCustomModel(); });

  // ---- composer attachments: button, paste, drag & drop
  $('#attachBtn').addEventListener('click', () => $('#attachInput').click());
  $('#attachInput').addEventListener('change', (e) => {
    addDraftFiles(e.target.files);
    e.target.value = '';
  });
  $('#attachStrip').addEventListener('click', (e) => {
    const x = e.target.closest('.attach-x');
    if (!x) return;
    S.draftAttachments = S.draftAttachments.filter((a) => a.id !== x.dataset.id);
    renderDraftAttachments();
  });
  document.addEventListener('paste', (e) => {
    const box = $('.composer');
    const t = e.target;
    if (!box || !(t === $('#input') || (t && box.contains(t)))) return;
    const files = e.clipboardData && e.clipboardData.files;
    if (files && files.length) {
      // Only take over the paste when it really carries files; normal text
      // pasting into the textarea must keep working exactly as before.
      e.preventDefault();
      addDraftFiles(files);
    }
  });
  const isFileDrag = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
  let dragDepth = 0;
  const composerEl = $('.composer');
  composerEl.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth++;
    $('#dropMask').hidden = false;
  });
  composerEl.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  composerEl.addEventListener('dragleave', (e) => {
    if (!isFileDrag(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('#dropMask').hidden = true;
  });
  composerEl.addEventListener('drop', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('#dropMask').hidden = true;
    if (e.dataTransfer && e.dataTransfer.files) addDraftFiles(e.dataTransfer.files);
  });
  // Electron would otherwise navigate the whole window to a dropped file.
  window.addEventListener('dragover', (e) => { if (isFileDrag(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (isFileDrag(e)) e.preventDefault(); });

  // ---- modes
  $$('.mode').forEach((b) => b.addEventListener('click', () => {
    S.mode = b.dataset.mode;
    $$('.mode').forEach((x) => x.classList.toggle('active', x === b));
    $('#hint').textContent = MODE_HINT[S.mode] || '尚未发送';
    const modeHint = $('#composerModeHint');
    if (modeHint) modeHint.textContent = MODE_DESC[S.mode] || '';
  }));

  // ---- rooms
  $('#newRoom').addEventListener('click', () => openRoomModal(null));
  $('#roomFilter').addEventListener('input', (e) => {
    S.roomFilter = e.target.value || '';
    renderRooms();
  });
  $('#roomFilter').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.target.value = '';
      S.roomFilter = '';
      renderRooms();
    }
  });
  $('#roomList').addEventListener('click', (e) => {
    const clear = e.target.closest('[data-clear-room-filter]');
    if (clear) {
      S.roomFilter = '';
      const input = $('#roomFilter');
      if (input) { input.value = ''; input.focus(); }
      renderRooms();
      return;
    }
    const row = e.target.closest('.room');
    if (row) switchRoom(row.dataset.id);
  });
  $('#roomList').addEventListener('keydown', (e) => {
    const row = e.target.closest('.room');
    if (!row) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchRoom(row.dataset.id); }
  });
  $('#roomMenuBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleRoomMenu(); });
  $('#roomMenu').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) roomAction(b.dataset.act);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.room-menu-wrap')) toggleRoomMenu(false);
  });

  // ---- project / settings
  $('#projectChip').addEventListener('click', pickProjectForRoom);
  $('#redetectBtn').addEventListener('click', async () => {
    try {
      S.agents = await window.api.detect();
      renderEnv();
      renderAssistants();
      renderFreeModels();
      toast('已重新检测');
    } catch (err) {
      toast('重新检测失败：' + String(err && err.message || err));
    }
  });
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#saveSettings').addEventListener('click', saveSettings);
  $('#sApprove').addEventListener('change', syncApproveNote);
  $('#sWorktree').addEventListener('change', syncWorktreeNote);

  // ---- assistants
  $('#addAssistant').addEventListener('click', newAssistantFlow);
  $('#aRolePresets').addEventListener('click', (e) => {
    const btn = e.target.closest('.role-preset');
    if (!btn) return;
    const role = btn.dataset.role || 'member';
    $('#aRole').value = role;
    const inst = $('#aInstructions');
    const suggestion = ROLE_INSTRUCTIONS[role] || '';
    if (inst && suggestion && !inst.value.trim()) inst.value = suggestion;
    syncRolePresetUi();
  });
  $('#aRole').addEventListener('change', syncRolePresetUi);
  $('#assistantList').addEventListener('click', (e) => {
    const row = e.target.closest('.assistant');
    if (!row) return;
    const a = assistants().find((x) => x.id === row.dataset.id);
    if (a) openAssistantModal(a);
  });
  $('#aAgent').addEventListener('change', () => {
    // Model IDs are agent-specific. Reusing the previous agent's model after a
    // switch would send e.g. a CLI model name to an API endpoint (or vice
    // versa). Clearing means "use the new agent's default".
    const existing = S.editingAssistant;
    if (!existing || existing.agentId !== $('#aAgent').value) $('#aModel').value = '';
    syncAssistantMode(existing);
  });
  $('#aTemplate').addEventListener('input', syncTemplateModelField);
  $('#aProvider').addEventListener('change', () => {
    const p = providerOf($('#aProvider').value);
    const m = $('#aModel');
    // Same rule across providers: an ID from the old provider is not assumed
    // valid at the new one. An empty field follows the new provider default.
    if (m.value && (!p || (p.models || []).indexOf(m.value) === -1)) m.value = '';
    updateAssistantProviderPreview();
  });
  $('#saveAssistant').addEventListener('click', saveAssistant);
  $('#assistantDelete').addEventListener('click', removeAssistant);
  $('#aGoInstall').addEventListener('click', () => {
    // Prefer an id the installer knows; openInstall falls back to the first
    // actionable target when this one has no automatic plan.
    const missing = S.missingAgents || [];
    openInstall(missing[0] || undefined);
  });
  $('#aGoLogin').addEventListener('click', () => openLogin($('#aAgent').value));

  // ---- one-click login
  $('#loginGo').addEventListener('click', () => startLogin(''));
  $('#loginCancel').addEventListener('click', cancelOrCloseLogin);
  $('#loginOpen').addEventListener('click', openLoginUrl);
  $('#loginCopyCode').addEventListener('click', copyLoginCode);
  $('#loginMethods').addEventListener('click', (e) => {
    const b = e.target.closest('[data-login-method]');
    if (b && !b.disabled) startLogin(b.dataset.loginMethod);
  });
  $('#loginInstall').addEventListener('click', () => {
    if (S.login.busy) { toast('登录还在进行，先取消再安装'); return; }
    const agentId = S.login.agentId;
    closeModal('loginModal');
    openInstall(agentId);
  });

  // ---- free DeepSeek (bundled dsh, no API key) and paid providers
  $('#freeDeepSeek').addEventListener('click', () => enableFreeDeepSeek());
  $('#pUseFreeDeepSeek').addEventListener('click', () => enableFreeDeepSeek({ fromProvider: true }));
  $('#providerNew').addEventListener('click', () => openProviderModal(null));
  $('#providerList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-provider]');
    if (row) openProviderModal(providerOf(row.dataset.provider));
  });
  $('#pPreset').addEventListener('change', applyProviderPreset);
  $('#pFetchModels').addEventListener('click', fetchProviderModels);
  $('#pTest').addEventListener('click', testProviderConnection);
  $('#pSave').addEventListener('click', saveProvider);
  $('#pDelete').addEventListener('click', deleteProvider);

  // ---- modal close
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.close)));
  $$('.modal').forEach((m) => m.addEventListener('click', (e) => {
    if (e.target !== m) return;
    // closeModal enforces the busy rules: login and install dialogs cannot be
    // dismissed out from under their running child process.
    if (m.id !== 'confirmModal') closeModal(m.id);
  }));
  $('#confirmOk').addEventListener('click', () => {
    const fn = S.confirmAction;
    S.confirmAction = null;
    if (fn) fn();
    else closeModal('confirmModal');
  });

  // ---- right tabs
  $$('.rtab').forEach((b) => b.addEventListener('click', () => {
    $$('.rtab').forEach((x) => {
      const on = x === b;
      x.classList.toggle('active', on);
      x.setAttribute('aria-selected', String(on));
    });
    $$('.pane').forEach((p) => { p.hidden = p.id !== 'pane-' + b.dataset.pane; });
    if (b.dataset.pane === 'perms') renderPermissions();
    if (b.dataset.pane === 'deliveries') renderDeliveries();
    if (b.dataset.pane === 'context') refreshContext(false);
    if (b.dataset.pane === 'memory') renderMemory();
    // Worktree metadata is room-scoped and can go stale while the tab is
    // hidden; load it on activation rather than trusting an old diff.
    if (b.dataset.pane === 'isolation') loadWorktree(true);
    renderPanelBadges();
  }));

  // ---- isolated worktree and line annotations
  $('#wtCreate').addEventListener('click', createWorktree);
  $('#wtRefresh').addEventListener('click', () => loadWorktreeDiff());
  $('#wtApply').addEventListener('click', applyWorktree);
  $('#wtRemove').addEventListener('click', removeWorktree);
  $('#wtContinue').addEventListener('click', continueWithAnnotations);
  $('#wtDiff').addEventListener('input', (e) => {
    // Keep the draft text on state so a repaint (new terminal chunk, room
    // refresh) does not silently discard what the user already typed.
    if (e.target && e.target.id === 'wtAnnText' && S.worktree.annotate) {
      S.worktree.annotate.text = e.target.value;
    }
  });
  $('#wtDiff').addEventListener('keydown', (e) => {
    if (!e.target || e.target.id !== 'wtAnnText') return;
    if (e.key === 'Escape') { e.preventDefault(); cancelAnnotate(); return; }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveAnnotation(); }
  });
  $('#wtDiff').addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'wt-toggle') {
        const f = act.dataset.file || '';
        if (S.worktree.collapsed.has(f)) S.worktree.collapsed.delete(f);
        else S.worktree.collapsed.add(f);
        renderWorktree();
        return;
      }
      if (a === 'ann-edit') { editAnnotation(act.dataset.id); return; }
      if (a === 'ann-del') { deleteAnnotation(act.dataset.id); return; }
      if (a === 'ann-cancel') { cancelAnnotate(); return; }
      if (a === 'ann-save') { saveAnnotation(); return; }
      return;
    }
    // A plain click on a changed line opens the note editor for that exact
    // side/line. A text selection means the user is copying, not annotating.
    const line = e.target.closest('.wt-line[data-file]');
    if (!line) return;
    const sel = window.getSelection();
    if (sel && sel.toString()) return;
    openAnnotate(
      line.dataset.file,
      Number(line.dataset.line),
      line.dataset.side,
      line.dataset.snippet,
    );
  });

  // ---- Orca-style unified inbox
  $('#inboxBtn').addEventListener('click', openInbox);
  $('#inboxList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-inbox]');
    if (b) openInboxItem(Number(b.dataset.inbox));
  });

  // ---- cross-platform context -------------------------------------------
  $('#ctxSources').addEventListener('click', (e) => {
    const b = e.target.closest('[data-src]');
    if (b) loadContextSessions(b.dataset.src);
  });
  $('#ctxSessions').addEventListener('click', (e) => {
    const b = e.target.closest('[data-import]');
    if (b) importSession(b.dataset.import, b);
  });
  $('#ctxImported').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-remove]');
    if (!b || S.ctx.actionBusy) return;
    // The room id is sent explicitly. Letting the main process use whatever it
    // thinks is "active" deleted the entry from the wrong room when the user
    // switched conversations quickly.
    const r = room();
    if (!r) return;
    S.ctx.actionBusy = true;
    b.disabled = true;
    try {
      const res = await window.api.ctxRemove(r.id, b.dataset.remove);
      if (!res || !res.ok) { toast((res && res.error) || '移除失败'); return; }
      if (res.room) adoptRoom(res.room);
      renderImported();
    } catch (err) {
      toast('移除失败：' + String(err && err.message || err));
    } finally {
      S.ctx.actionBusy = false;
      if (b.isConnected) b.disabled = false;
    }
  });
  $('#ctxImportFile').addEventListener('click', importContextFile);
  $('#ctxExport').addEventListener('click', exportContextFile);

  // ---- tasks
  $('#taskInput').addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const title = e.target.value.trim();
    if (!title) return;
    const r = room();
    if (!r) { toast('先新建一个群聊'); return; }
    try {
      const t = await window.api.taskAdd({ roomId: r.id, title });
      if (!t) { toast('待办没有保存'); return; }
      S.state.tasks.push(t);
      e.target.value = '';
      renderTasks();
    } catch (err) {
      toast('添加待办失败：' + String(err && err.message || err));
    }
  });
  $('#taskList').addEventListener('click', async (e) => {
    const row = e.target.closest('.task');
    if (!row) return;
    const id = row.dataset.id;
    try {
      if (e.target.matches('input[type=checkbox]')) {
        const t = S.state.tasks.find((x) => x.id === id);
        const status = e.target.checked ? 'done' : 'todo';
        const res = await window.api.taskUpdate({ id, patch: { status } });
        if (res && res.ok === false) { toast(res.error || '更新失败'); return; }
        if (t) t.status = status;
        renderTasks();
      } else if (e.target.matches('.x')) {
        const res = await window.api.taskRemove({ id });
        if (res && res.ok === false) { toast(res.error || '删除失败'); return; }
        S.state.tasks = S.state.tasks.filter((x) => x.id !== id);
        renderTasks();
      }
    } catch (err) {
      toast('待办操作失败：' + String(err && err.message || err));
      renderTasks();
    }
  });

  // ---- memory
  $$('#pane-memory .scope-row .chip').forEach((b) => b.addEventListener('click', () => {
    S.memScope = b.dataset.scope === 'global' ? 'global' : 'room';
    S.memEditing = '';
    renderMemory();
  }));
  $('#memSearch').addEventListener('input', (e) => {
    S.memSearch = e.target.value || '';
    renderMemory();
  });
  $('#memKind').addEventListener('change', (e) => {
    S.memKind = e.target.value || 'note';
  });
  $('#memInput').addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const text = e.target.value.trim();
    if (!text) return;
    const r = room();
    if (!r) { toast('先新建一个群聊'); return; }
    const tags = String($('#memTags').value || '')
      .split(/[,，;；\s]+/).map((t) => t.trim()).filter(Boolean).slice(0, 8);
    try {
      const res = await window.api.memoryAdd({
        scope: S.memScope, roomId: r.id, text,
        kind: $('#memKind').value || 'note', tags,
      });
      if (!res || !res.ok) { toast((res && res.error) || '保存失败'); return; }
      adoptMemoryItem(res.item);
      e.target.value = '';
      $('#memTags').value = '';
      renderMemory();
      if (res.duplicate) toast('已有相同内容的记忆，已合并显示。');
    } catch (err) {
      toast('保存失败：' + String(err && err.message || err));
    }
  });
  $('#memPreviewBtn').addEventListener('click', async () => {
    const pre = $('#memPreview');
    const r = room();
    const input = $('#input');
    // The real prompt is what matters: preview against the draft in the
    // composer first, then fall back to the memory search box.
    const query = (input && input.value.trim()) || String(S.memSearch || '').trim();
    if (!query) {
      pre.hidden = false;
      pre.textContent = '先在对话框输入任务，或在上方搜索框输入关键词，再点预览。';
      return;
    }
    let res;
    try {
      res = await window.api.memoryPreview({ roomId: r ? r.id : undefined, query });
    } catch (err) {
      toast('预览失败：' + String(err && err.message || err));
      return;
    }
    if (!res || !res.ok) { toast((res && res.error) || '预览失败'); return; }
    pre.hidden = false;
    if (!res.items || !res.items.length) {
      pre.textContent = '这次没有记忆会进入提示词（范围内共 ' + res.total + ' 条，未命中）。';
      return;
    }
    pre.textContent = '将注入 ' + res.included + ' / ' + res.total + ' 条'
      + (res.omitted ? '，另有 ' + res.omitted + ' 条超出预算或数量上限' : '') + '：\n\n' + res.text;
  });
  $('#memList').addEventListener('click', async (e) => {
    const row = e.target.closest('.mem-item');
    if (!row) return;
    const id = row.dataset.id;
    if (e.target.closest('[data-pin]')) {
      const list = memListFor(S.memScope, room());
      const item = list.find((m) => m.id === id);
      if (item) await memoryPatch(id, { pinned: !item.pinned });
      return;
    }
    if (e.target.closest('[data-accept]')) { await memoryPatch(id, { status: 'active' }); return; }
    if (e.target.closest('[data-edit]')) { S.memEditing = id; renderMemory(); return; }
    if (e.target.closest('[data-cancel]')) { S.memEditing = ''; renderMemory(); return; }
    if (e.target.closest('[data-save]')) {
      const ta = row.querySelector('.mem-edit');
      const text = ta ? ta.value.trim() : '';
      if (!text) { toast('记忆内容不能为空'); return; }
      await memoryPatch(id, { text });
      return;
    }
    if (e.target.closest('[data-remove]')) { await memoryDelete(id); }
  });

  // ---- messages: onboarding, message actions, delivery actions + file preview
  $('#messages').addEventListener('click', (e) => {
    const onboardBtn = e.target.closest('[data-onboard]');
    if (onboardBtn) {
      const act = onboardBtn.dataset.onboard;
      if (act === 'pick-dir') { pickProjectForRoom(); return; }
      if (act === 'new-assistant') { newAssistantFlow(); return; }
      if (act === 'models') { openSettings('models'); return; }
      if (act === 'install') { openInstall(); return; }
      if (act === 'palette') { openPalette(); return; }
      return;
    }
    if (e.target.closest('[data-shortcuts]')) { openShortcuts(); return; }
    const promptBtn = e.target.closest('[data-prompt]');
    if (promptBtn) {
      fillComposer(promptBtn.dataset.prompt || '');
      toast('示例已填入输入框，按 Enter 发送');
      return;
    }
    const copyCodeBtn = e.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      const pre = copyCodeBtn.closest('pre');
      const code = pre && pre.querySelector('code');
      if (pre) copyText(code ? code.textContent : pre.textContent, '已复制代码');
      return;
    }
    const msgAction = e.target.closest('[data-copy-msg],[data-quote-msg],[data-edit-msg],[data-retry-msg]');
    if (msgAction) {
      const holder = msgAction.closest('.msg');
      const m = holder && roomMessages().find((x) => x.id === holder.dataset.id);
      if (!m) return;
      if (msgAction.dataset.copyMsg) { copyText(m.text || '', '已复制消息'); return; }
      if (msgAction.dataset.quoteMsg) {
        fillComposer(m.text || '', { quote: true });
        toast('已引用到输入框');
        return;
      }
      if (msgAction.dataset.editMsg) {
        fillComposer(m.text || '');
        toast('已填回输入框，按 Enter 发送');
        return;
      }
      if (msgAction.dataset.retryMsg) {
        const ms = roomMessages();
        const idx = ms.findIndex((x) => x.id === m.id);
        let prev = null;
        for (let i = idx; i >= 0; i -= 1) {
          if (ms[i] && ms[i].role === 'user') { prev = ms[i]; break; }
        }
        if (!prev || !String(prev.text || '').trim()) { toast('没有找到上一条文字需求'); return; }
        fillComposer(prev.text);
        toast('已把上一条需求填回输入框，按 Enter 重新发送');
        return;
      }
    }
    const dEl = e.target.closest('[data-delivery]');
    if (dEl) {
      const id = dEl.dataset.id;
      if (e.target.closest('[data-accept]')) { setDelivery(id, 'accepted'); return; }
      if (e.target.closest('[data-reject]')) { setDelivery(id, 'rejected'); return; }
      if (e.target.closest('[data-reopen]')) { setDelivery(id, 'pending'); return; }
      if (e.target.closest('[data-expand]')) {
        S.expanded.add(id);
        const m = roomMessages().find((x) => x.id === id);
        if (m) dEl.replaceWith(deliveryEl(m));
        return;
      }
      if (e.target.closest('[data-collapse]')) {
        S.expanded.delete(id);
        const m = roomMessages().find((x) => x.id === id);
        if (m) dEl.replaceWith(deliveryEl(m));
        return;
      }
    }
    const loginBtn = e.target.closest('[data-login-agent]');
    if (loginBtn) { openLogin(loginBtn.dataset.loginAgent); return; }
    const row = e.target.closest('.file-row, .flink, .attach-msg');
    if (row && row.dataset.path) openDrawer(row.dataset.path);
  });

  $('#messages').addEventListener('scroll', () => {
    const box = $('#messages');
    S.stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    updateJumpLatest();
  });
  $('#jumpLatest').addEventListener('click', () => {
    S.stick = true;
    scrollBottom(true);
    const input = $('#input');
    if (input) input.focus();
  });

  // ---- deliveries pane
  $('#deliveryList').addEventListener('click', (e) => {
    const card = e.target.closest('.dcard');
    if (!card) return;
    const el = document.querySelector(`.msg[data-id="${card.dataset.id}"]`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });

  // ---- file drawer
  $('#filesBtn').addEventListener('click', () => {
    if ($('#drawer').hidden) openDrawer(S.currentFile);
    else closeDrawer();
  });
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#fileTree').addEventListener('click', (e) => {
    const node = e.target.closest('.tnode');
    if (!node) return;
    const rel = node.dataset.rel;
    if (node.dataset.type === 'dir') loadTree(rel);
    else previewFile(rel);
  });
  $('#drawerOpen').addEventListener('click', async () => {
    if (!S.currentFile) return;
    const r = room();
    try {
      const res = await window.api.absolutePath({ roomId: r.id, rel: S.currentFile });
      if (!res || !res.ok) { toast((res && res.error) || '打不开'); return; }
      const opened = await window.api.openPath(res.path);
      if (!opened || !opened.ok) toast((opened && opened.error) || '系统没有打开这个文件');
    } catch (err) {
      toast('打不开：' + String(err && err.message || err));
    }
  });
  $('#drawerReveal').addEventListener('click', async () => {
    if (!S.currentFile) return;
    const r = room();
    try {
      const res = await window.api.absolutePath({ roomId: r.id, rel: S.currentFile });
      if (!res || !res.ok) { toast((res && res.error) || '找不到'); return; }
      const shown = await window.api.revealPath(res.path);
      if (!shown || !shown.ok) toast((shown && shown.error) || '系统没有定位到这个文件');
    } catch (err) {
      toast('找不到：' + String(err && err.message || err));
    }
  });

  // ---- install / diagnostics
  $('#installGo').addEventListener('click', runInstall);
  $('#installCancel').addEventListener('click', async () => {
    if (!S.installBusy) return;
    const btn = $('#installCancel');
    btn.disabled = true;
    btn.textContent = '取消中…';
    try {
      const res = await window.api.cancelInstall();
      if (!res || !res.ok) {
        btn.disabled = false;
        btn.textContent = '取消安装';
        toast((res && res.error) || '取消失败');
      }
      // On success the install promise settles and runInstall restores the
      // dialog; keep the button disabled until then so one click is one cancel.
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '取消安装';
      toast('取消失败：' + String(err && err.message || err));
    }
  });
  $('#installAgent').addEventListener('change', (e) => {
    applyInstallPlan(e.target.value).catch((err) => toast('检查失败：' + String(err && err.message || err)));
  });
  $('#sInstall').addEventListener('click', () => {
    closeModal('settingsModal');
    openInstall();
  });
  $('#sDetect').addEventListener('click', async () => {
    try {
      S.agents = await window.api.detect();
      renderEnv();
      renderAssistants();
      renderFreeModels();
      toast('已重新检测');
    } catch (err) {
      toast('重新检测失败：' + String(err && err.message || err));
    }
  });
  $('#diagBtn').addEventListener('click', openDiag);
  $('#diagCopy').addEventListener('click', async () => {
    try {
      const res = await window.api.copyDiagnostics();
      if (res && res.ok) toast('诊断报告已复制（' + res.length + ' 字符）');
      else toast((res && res.error) || '复制失败');
    } catch (err) {
      toast('复制失败：' + String(err && err.message || err));
    }
  });
  $('#diagSave').addEventListener('click', async () => {
    try {
      const res = await window.api.saveDiagnostics();
      if (res && res.ok) toast('已保存到 ' + res.path);
      else if (!res || !res.canceled) toast((res && res.error) || '保存失败');
    } catch (err) {
      toast('保存失败：' + String(err && err.message || err));
    }
  });
  $('#diagOpenDir').addEventListener('click', async () => {
    try {
      const d = await window.api.diagnostics();
      if (!d || !d.paths || !d.paths.userData) { toast('没有取得数据目录'); return; }
      const opened = await window.api.openPath(d.paths.userData);
      if (opened && opened.ok === false) toast(opened.error || '打不开数据目录');
    } catch (err) {
      toast('打不开数据目录：' + String(err && err.message || err));
    }
  });

  // ---- room modal
  $('#rPick').addEventListener('click', async () => {
    try {
      const dir = await window.api.pickProject();
      if (dir) {
        $('#rDir').value = dir;
        const nameInput = $('#rName');
        if (nameInput && !nameInput.value.trim()) nameInput.value = baseName(dir);
      }
    } catch (err) {
      toast('无法打开目录选择：' + String(err && err.message || err));
    }
  });
  $('#rRecentDirs').addEventListener('click', (e) => {
    const btn = e.target.closest('.recent-dir');
    if (!btn) return;
    const dir = btn.dataset.dir || '';
    $('#rDir').value = dir;
    const nameInput = $('#rName');
    if (nameInput && !nameInput.value.trim()) nameInput.value = baseName(dir);
  });
  $('#saveRoom').addEventListener('click', saveRoom);

  // ---- Hindsight long-term memory
  $('#hsSaveBtn').addEventListener('click', saveHindsight);
  $('#hsTestBtn').addEventListener('click', () => testHindsight(false));
  $('#hsPreviewBtn').addEventListener('click', () => previewHindsightRecall(false));
  $('#hsReflectBtn').addEventListener('click', reflectHindsight);
  $('#hsStatsBtn').addEventListener('click', statsHindsight);
  $('#hsMemPreview').addEventListener('click', () => previewHindsightRecall(true));
  $('#hsMemOpen').addEventListener('click', async () => {
    await openSettings('memory');
    const panel = $('#hsPanel');
    if (panel) panel.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  $('#settingsNav').addEventListener('click', (e) => {
    const btn = e.target.closest('.snav-btn');
    if (btn) selectSettingsSection(btn.dataset.ssection);
  });

  // ---- shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#confirmModal').hidden) { closeModal('confirmModal'); return; }
      const open = $$('.modal').filter((m) => !m.hidden);
      if (open.length) { closeModal(open[open.length - 1].id); return; }
      if (!$('#drawer').hidden) { closeDrawer(); return; }
      if (!$('#roomMenu').hidden) { toggleRoomMenu(false); return; }
      // Escape stops the visible room only. In the terminal view it belongs to
      // the shell (or to nothing, if output is focused), never to chat.
      if (S.view === 'chat') {
        const r = room();
        if (r && roomRunning(r.id)) window.api.cancel(r.id).catch(() => {});
      }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (S.palette.open) closePalette(); else openPalette();
      return;
    }
    if (mod && (e.key === 'n' || e.key === 'N') && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      openRoomModal(null);
      return;
    }
    if (mod && e.shiftKey && (e.key === 'b' || e.key === 'B')) {
      e.preventDefault();
      togglePanel('right');
      return;
    }
    if (mod && (e.key === '\\' || e.code === 'Backslash')) {
      e.preventDefault();
      togglePanel('side');
      return;
    }
    if (mod && e.key === ',') { e.preventDefault(); openSettings(); return; }
    if (mod && e.shiftKey && (e.key === 'L' || e.key === 'l')) { e.preventDefault(); toggleTheme(); return; }
    if (mod && (e.key === 'b' || e.key === 'B') && !e.shiftKey) {
      e.preventDefault();
      if ($('#drawer').hidden) openDrawer(S.currentFile); else closeDrawer();
      return;
    }
    if (mod && (e.key === '/' || e.key === '?')) { e.preventDefault(); openShortcuts(); return; }
    // "?" opens shortcut help when the user is not typing in a field.
    if ((e.key === '?' || (e.shiftKey && e.key === '/')) && !isEditableTarget(e.target)) {
      const anyModal = $$('.modal').some((m) => !m.hidden);
      if (!anyModal) { e.preventDefault(); openShortcuts(); }
      return;
    }
    // Keep keyboard focus inside the topmost dialog.
    if (e.key === 'Tab') {
      const open = $$('.modal').filter((m) => !m.hidden);
      if (!open.length) return;
      const top = open[open.length - 1];
      const root = top.querySelector('.palette-card') || top;
      const focusables = $$('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', root)
        .filter((el) => el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  // Render only after every listener is attached: a render bug can no longer
  // leave the window interactive-looking but dead.
  try { renderAll(); } catch (err) {
    problems.push('界面渲染失败：' + String(err && err.message || err));
    console.error('renderAll failed', err);
  }
  // The saved messages can say "running" long after a turn ended (crash, app
  // reload, or a run started from another window). The main process is the
  // only authority for the per-room spinners, so ask it once at boot.
  resyncRuns().catch(() => {});
  if (problems.length) bootBanner('启动时遇到问题：' + problems.join('；'));

  // Versions are not needed for first paint. Fill them in in the background
  // (bounded, cached) and update the two panels that show them.
  window.api.probe().then((rows) => {
    if (!Array.isArray(rows) || !rows.length) return;
    S.agents = rows;
    renderEnv();
    renderAssistants();
  }).catch(() => { /* detection is an optimisation, never a blocker */ });

  autoGrow();
  $('#input').focus();
}

// The checkbox and its explanation must never drift apart. Compare the draft
// value with what is actually saved: "当前：" describes live behaviour, while a
// changed box says "保存后：" so the user knows it is not in effect yet.
function syncApproveNote() {
  const box = $('#sApprove');
  const note = $('#approveNote');
  if (!box || !note) return;
  const saved = !!(S.state && S.state.settings && S.state.settings.autoApprove);
  const want = !!box.checked;
  const base = want
    ? '智能体的权限询问会被自动放行，助手可以不经你确认直接执行命令和改文件。'
    : '智能体每次需要权限时都会停下来等你确认（在终端里看不到，可能表现为卡住）。';
  note.textContent = (want === saved ? '当前：' : '保存后：') + base;
  note.classList.toggle('warn', want !== saved);
  note.classList.toggle('ok', want === saved);
}

/** The worktree checkbox describes exactly what the saved setting will do. */
function syncWorktreeNote() {
  const box = $('#sWorktree');
  const note = $('#worktreeNote');
  if (!box || !note) return;
  note.textContent = box.checked
    ? '发送消息时，还没有隔离工作区的群聊会自动创建 Git worktree；多个群聊可以同时改不同副本，互不覆盖。'
    : '不会自动创建；已经存在的隔离工作区仍继续使用，也可以在「隔离」页手动创建。';
  note.classList.toggle('ok', box.checked);
}

function selectSettingsSection(name) {
  const allowed = ['general', 'models', 'agents', 'memory'];
  const next = allowed.indexOf(name) !== -1 ? name : 'general';
  S.settingsSection = next;
  $$('#settingsNav .snav-btn').forEach((b) => {
    const on = b.dataset.ssection === next;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $$('#settingsBody .ssection').forEach((s) => {
    s.hidden = s.dataset.ssection !== next;
  });
  const body = $('#settingsBody');
  if (body) body.scrollTop = 0;
}

async function openSettings(section) {
  if (!S.presets) await ensurePresets();
  await refreshProviders();
  await refreshHindsightInfo();
  if (!S.secureStorage) S.secureStorage = S.info.secureStorage || null;
  const st = S.state.settings || {};
  $('#sTimeout').value = st.timeoutSec;
  $('#sMemory').checked = !!st.injectMemory;
  if ($('#sMemBudget')) $('#sMemBudget').value = st.memoryBudget || 6000;
  if ($('#sMemMax')) $('#sMemMax').value = st.memoryMaxItems || 12;
  if ($('#sMemCand')) $('#sMemCand').checked = st.memoryCandidates !== false;
  $('#sApprove').checked = !!st.autoApprove;
  $('#sFold').value = st.foldFilesAt || 5;
  $('#sWorktree').checked = st.worktreeIsolation !== false;
  syncApproveNote();
  syncWorktreeNote();
  $$('#themeSeg button').forEach((b) =>
    b.classList.toggle('active', b.dataset.theme === (S.state.theme || 'dark')));
  $('#sMeta').innerHTML = [
    'BiTeam ' + S.info.version,
    'Electron ' + S.info.electron + ' · Node ' + S.info.node,
    S.info.platform + '/' + S.info.arch,
    '数据：' + escapeHtml(S.info.userData),
  ].join('<br>');
  renderProviders();
  fillHindsightForm();
  renderHindsightStatus();
  selectSettingsSection(section || 'general');
  openModal('settingsModal');
  // Verify an enabled config once per app session; the badge must not say
  // "已连接" from a saved URL alone, and must not say "不可用" forever after a
  // service restart without the user pressing anything.
  if (hindsightCfg().enabled && S.hindsight.status === 'unknown') {
    testHindsight(true).catch(() => {});
  }
}

async function saveSettings() {
  const settings = Object.assign({}, S.state.settings, {
    timeoutSec: clamp(Number($('#sTimeout').value) || 300, 30, 3600),
    injectMemory: $('#sMemory').checked,
    memoryBudget: clamp(Number($('#sMemBudget') && $('#sMemBudget').value) || 6000, 800, 40000),
    memoryMaxItems: clamp(Number($('#sMemMax') && $('#sMemMax').value) || 12, 1, 50),
    memoryCandidates: $('#sMemCand') ? $('#sMemCand').checked : true,
    autoApprove: $('#sApprove').checked,
    foldFilesAt: clamp(Number($('#sFold').value) || 5, 3, 100),
    worktreeIsolation: $('#sWorktree').checked,
    theme: document.documentElement.getAttribute('data-theme') || 'dark',
  });
  const btn = $('#saveSettings');
  if (btn) btn.disabled = true;
  try {
    const res = await window.api.saveState({ settings });
    if (!res || !res.rooms) throw new Error('主进程没有返回保存后的状态');
    S.state = res;
    closeModal('settingsModal');
    renderAll();
    toast('设置已保存');
  } catch (err) {
    toast('保存设置失败：' + String(err && err.message || err));
  } finally {
    if (btn) btn.disabled = false;
  }
}

boot().catch((err) => {
  // Last-resort path only. Keep the DOM alive: wiping body.innerHTML made the
  // app look crashed and offered no way back.
  console.error('boot failed', err);
  bootBanner('启动失败：' + String(err && err.message || err) + '。请把这条信息发给我们。');
});
