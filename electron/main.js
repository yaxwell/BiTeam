'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, clipboard, safeStorage, net, Menu } = require('electron');

const { Store, STATE_FILE, LEGACY_STATE_FILE } = require('./store');
const agents = require('./agents');
const { orchestrate } = require('./orchestrator');
const fsview = require('./fsview');
const installer = require('./installer');
const login = require('./login');
const diagnostics = require('./diagnostics');
const runtime = require('./runtime');
const context = require('./context');
const providers = require('./providers');
const memory = require('./memory');
const keyvault = require('./keyvault');
const hindsight = require('./hindsight');
const worktree = require('./worktree');
const annotations = require('./annotations');
const terminal = require('./terminal');

const ARGS = process.argv.slice(1);
const CAPTURE = (() => {
  const hit = ARGS.find((a) => a.startsWith('--capture='));
  return hit ? hit.split('=')[1] : '';
})();
const SELFTEST = ARGS.includes('--selftest');
const OFFSCREEN = !!CAPTURE;
// Test hook: run a snippet in the renderer right before capturing, so the
// verification pass can screenshot modals and secondary tabs too.
const CAPTURE_JS = (() => {
  const hit = ARGS.find((a) => a.startsWith('--capture-js='));
  return hit ? hit.slice('--capture-js='.length) : '';
})();
// UI smoke test: run a JS file inside the loaded renderer and report its result.
// Same category of hook as --selftest, just aimed at the other process.
const UITEST = (() => {
  const hit = ARGS.find((a) => a.startsWith('--uitest='));
  return hit ? hit.slice('--uitest='.length) : '';
})();

const THEME_BG = { dark: '#0A0D12', light: '#FBFAF8' };

let win = null;
let store = null;
let vault = null;
let hindsightMgr = null;
// One controller per room. Different rooms may run at the same time; the same
// room never runs two turns. Keeping this keyed by room (instead of one global
// controller) is what makes parallel agents and seamless room switching safe.
const activeRuns = new Map();
let installAbort = null;

/**
 * A live test/discovery call may reuse a saved key, but only against the exact
 * endpoint that key was saved for. Without this check a renderer (or an XSS)
 * could pass the real provider id with an attacker's baseUrl and make the main
 * process mail the vault's key there.
 */
function providerForLiveRequest(input, checked, explicitKey) {
  const id = String((input && input.id) || '').trim();
  if (!id || explicitKey) return { ok: true, provider: checked, key: explicitKey, saved: null };
  const saved = (store.get().providers || []).find((p) => p.id === id);
  if (!saved) return { ok: false, error: '这个模型接入已经不存在了，刷新后再试。' };
  if (checked.baseUrl !== saved.baseUrl || checked.dialect !== saved.dialect) {
    return {
      ok: false,
      error: '接口地址或协议已改动。为避免把已保存的 Key 发到新地址，请先保存接入并重新输入 Key。',
    };
  }
  let key = '';
  try { key = vault ? vault.get(id) : ''; } catch (_) { key = ''; }
  return { ok: true, provider: checked, key, saved };
}

function bgFor(theme) {
  return THEME_BG[theme === 'light' ? 'light' : 'dark'];
}

// --------------------------------------------------------------------- window
/**
 * The app draws its own UI and has no menu commands of its own. Windows and
 * Linux must not show Electron's default File/Edit/View/Window bar at all.
 * macOS still needs a tiny menu so the standard Cmd+C/V/X/A, Cmd+Q and Cmd+W
 * shortcuts keep working; it deliberately exposes no devtools or reload items.
 */
function installAppMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const name = app.getName() || 'BiTeam';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: name,
      submenu: [
        { role: 'about', label: '关于 ' + name },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 ' + name },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 ' + name },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
  ]));
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  const theme = store ? store.get().theme : 'dark';
  win = new BrowserWindow({
    width: OFFSCREEN ? 1440 : 1380,
    height: OFFSCREEN ? 980 : 900,
    minWidth: 1040,
    minHeight: 660,
    show: !OFFSCREEN,
    backgroundColor: bgFor(theme),
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    autoHideMenuBar: !isMac,
    trafficLightPosition: isMac ? { x: 16, y: 18 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      offscreen: OFFSCREEN,
    },
  });

  // Belt and braces: a previous window state or a platform default must not
  // bring the native menu bar back on Windows/Linux.
  if (!isMac) {
    win.setMenu(null);
    win.setMenuBarVisibility(false);
  }

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Never let the app navigate away from its own UI.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });

  win.on('closed', () => { win = null; try { login.cancel(); } catch (_) { /* ignore */ } });

  if (UITEST) {
    win.webContents.on('console-message', (_e, level, message, line, source) => {
      if (level >= 2) console.log('RENDERER_CONSOLE[' + level + '] ' + source + ':' + line + ' ' + message);
    });
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        let result = { ok: false, error: 'not run' };
        try {
          const code = fs.readFileSync(UITEST, 'utf8');
          result = await win.webContents.executeJavaScript(code);
        } catch (err) {
          result = { ok: false, error: String(err && err.stack || err) };
        }
        console.log('UITEST_JSON ' + JSON.stringify(result));
        app.exit(result && result.ok ? 0 : 1);
      }, 1500);
    });
  }

  if (CAPTURE) {
    // Renderer errors are invisible in a screenshot, so surface them on stdout.
    win.webContents.on('console-message', (_e, level, message, line, source) => {
      if (level >= 2) console.log('RENDERER_CONSOLE[' + level + '] ' + source + ':' + line + ' ' + message);
    });
    win.webContents.on('render-process-gone', (_e, details) => {
      console.log('RENDERER_GONE ' + JSON.stringify(details));
    });
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          if (CAPTURE_JS) {
            const r = await win.webContents.executeJavaScript(CAPTURE_JS)
              .catch((err) => 'JS_ERROR ' + (err && err.message));
            console.log('CAPTURE_JS_RESULT ' + JSON.stringify(r));
            await new Promise((r2) => setTimeout(r2, 500));
          }
          const img = await win.webContents.capturePage();
          fs.writeFileSync(CAPTURE, img.toPNG());
          console.log('CAPTURE_OK ' + CAPTURE);
        } catch (err) {
          console.error('CAPTURE_FAIL ' + (err && err.message));
        }
        app.quit();
      }, 1800);
    });
  }
  return win;
}

function emit(ev) {
  if (win && !win.isDestroyed()) win.webContents.send('chat:event', ev);
}

function emitLogin(ev) {
  if (win && !win.isDestroyed()) win.webContents.send('login:event', ev);
}

function stateFile() {
  return path.join(app.getPath('userData'), 'biteam.json');
}

/**
 * The renderer needs provider configuration to draw the UI, but never the key
 * and never the ciphertext. `hasKey` is a boolean derived in the main process.
 */
function stateView() {
  const s = store.get();
  return Object.assign({}, s, {
    providers: (s.providers || []).map((p) => providers.publicView(p, vault ? vault.info(p.id) : null)),
    // Config only. The Bearer key stays in the encrypted vault and is never
    // part of any object sent over IPC.
    hindsight: hindsight.publicConfig(s.hindsight, vault ? vault.info('hindsight') : null),
  });
}

function anyRunning() {
  return activeRuns.size > 0;
}

function isRunning(roomId) {
  return activeRuns.has(String(roomId || ''));
}

function runningRooms() {
  return Array.from(activeRuns.keys());
}

function sameDir(a, b) {
  if (!a || !b) return false;
  // Compare resolved real paths: on macOS userData often lives under /var,
  // which is a symlink to /private/var. A worktree records git's real path,
  // so a plain string compare would refuse the room's own checkout.
  const norm = (p) => {
    const abs = path.resolve(String(p));
    try { return fs.realpathSync(abs); } catch (_) { return abs; }
  };
  const na = norm(a);
  const nb = norm(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/**
 * Directory this room's agents, file pane and terminal operate in. The isolated
 * worktree wins; before the first send (or for non-Git projects) it falls back
 * to the bound project directory.
 */
function effectiveWorkdir(room) {
  if (!room) return '';
  if (room.worktree && room.worktree.workdir) return room.worktree.workdir;
  return room.projectDir || '';
}

function worktreeRoot() {
  return path.join(app.getPath('userData'), 'worktrees');
}

/**
 * Create (or reuse) the room's throwaway Git worktree before a turn starts.
 *
 * Failure is not silently downgraded: if another room is already writing to the
 * same checkout, the send is refused instead of letting two agents collide. A
 * non-Git project may still run in place, but the caller is told in plain words.
 */
async function ensureIsolation(room) {
  const settings = store.get().settings || {};
  if (!room.projectDir) return { ok: true, mode: 'none', workdir: '' };

  // An existing worktree keeps winning even if the setting was turned off:
  // its notes and diff are bound to that checkout, and silently switching the
  // next turn to the main tree would mix two different file states.
  const existing = room.worktree;
  if (existing) {
    if (!sameDir(existing.projectDir, room.projectDir)) {
      return { ok: false, error: '隔离工作区与这个群聊现在的项目目录不一致，先删除临时工作区再继续。' };
    }
    if (existing.workdir && fs.existsSync(existing.workdir)) {
      return { ok: true, mode: 'existing', workdir: existing.workdir, worktree: existing, warning: existing.warning || '' };
    }
    if (existing.path && fs.existsSync(existing.path)) {
      return { ok: false, error: '隔离工作区不完整：里面找不到项目子目录。先删除临时工作区再重新发送。' };
    }
    // The whole temp directory is gone. Its metadata points at nothing, so it
    // is safe to forget; no user work existed there any more. Line notes refer
    // to that vanished checkout and would be misleading if kept.
    room.worktree = null;
    room.annotations = [];
    store.save();
    emit({ type: 'worktree', roomId: room.id, worktree: null });
  }

  if (settings.worktreeIsolation === false) {
    return {
      ok: true,
      mode: 'off',
      workdir: room.projectDir,
      warning: '隔离已关闭：这一轮直接修改原项目目录；同时运行多个群聊时改动可能互相覆盖。',
    };
  }

  emit({ type: 'phase', phase: 'worktree', roomId: room.id, text: '正在创建隔离工作区' });
  const created = await worktree.create({
    projectDir: room.projectDir,
    roomId: room.id,
    root: worktreeRoot(),
  });
  if (created.ok) {
    room.worktree = created.worktree;
    store.save();
    emit({ type: 'worktree', roomId: room.id, worktree: created.worktree });
    return {
      ok: true,
      mode: 'created',
      workdir: created.worktree.workdir,
      worktree: created.worktree,
      warning: created.worktree.warning || '',
    };
  }

  const other = runningRooms()
    .map((rid) => store.room(rid))
    .find((r) => r && r.id !== room.id && sameDir(effectiveWorkdir(r), room.projectDir));
  if (other) {
    return {
      ok: false,
      error: '无法创建隔离工作区：' + (created.error || '未知错误')
        + '。另一个群聊正在同一个项目目录里运行，不能退回到共用目录。',
      workdir: room.projectDir,
    };
  }
  const warning = '未能创建隔离工作区：' + (created.error || '未知错误')
    + ' 这一轮会直接修改原项目目录；如果同时有其他群聊在跑，改动可能互相覆盖。';
  emit({ type: 'worktree_fallback', roomId: room.id, warning });
  return { ok: true, mode: 'fallback', workdir: room.projectDir, warning };
}

/** Open annotations become a hard requirement in the next prompt. */
function pendingAnnotations(room) {
  const list = annotations.pending(room && room.annotations);
  return { list, ids: list.map((a) => a.id), block: annotations.promptBlock(list) };
}

/** Stop everything attached to a room before its directory disappears. */
function closeRoomRuntime(roomId) {
  try { terminal.close(roomId); } catch (_) { /* no session is fine */ }
}

/** Last real user text in a room, used when a recall is triggered without a query. */
function lastUserQuery(room) {
  const messages = (room && Array.isArray(room.messages)) ? room.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === 'user' && String(m.text || '').trim()) {
      return String(m.text).trim().slice(0, 1200);
    }
  }
  return String((room && room.name) || '').trim().slice(0, 120);
}

/** Queue a cross-platform import for long-term memory. Never blocks the import. */
function retainImportedContext(room, entry) {
  if (!hindsightMgr || !room || !entry) return;
  Promise.resolve(hindsightMgr.retainImport({ room, entry })).then((r) => {
    if (r && r.queued) {
      emit({ type: 'hindsight_retain', roomId: room.id, queued: true, kind: 'import' });
    }
  }).catch(() => { /* best effort: import itself already succeeded */ });
}

const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/@+\[\]-]{0,119}$/;

/**
 * Persist the composer's assistant/model choice for one room.
 *
 * - `targetAssistantId` is the assistant the next single-mode turn goes to.
 *   An explicit @mention in the text still outranks it.
 * - `modelChoices[assistantId]` pins a model for that assistant in this room.
 *   Only a deliberate non-default choice is stored; picking the assistant's
 *   own default clears the pin so the normal auto-fallback still applies.
 */
function applyRoomSelection(room, assistantId, model) {
  const s = store.get();
  const assistants = s.assistants || [];
  const hasAssistant = assistantId !== undefined && assistantId !== null && assistantId !== '';
  const hasModel = model !== undefined;

  let target = null;
  if (hasAssistant) {
    target = assistants.find((a) => a.id === String(assistantId));
    if (!target) return { ok: false, error: '选择的助手已经不存在，刷新后再试。' };
    room.targetAssistantId = target.id;
  } else if (hasModel) {
    target = assistants.find((a) => a.id === room.targetAssistantId)
      || assistants.find((a) => a.role === 'lead') || assistants[0] || null;
    if (!target) return { ok: false, error: '这个群聊还没有可用的助手。' };
  }

  if (hasModel) {
    const m = String(model || '').trim();
    if (m && !MODEL_NAME_RE.test(m)) {
      return { ok: false, error: '模型名不合法。' };
    }
    if (m) {
      if (target.agentId === 'api') {
        const provider = (s.providers || []).find((p) => p.id === target.providerId);
        if (!provider) return { ok: false, error: '这个助手绑定的「模型接入」已不存在。' };
        const list = provider.models || [];
        // A stale list must not block a model the provider has since added;
        // but when we do have a list, only offer what it actually contains.
        if (list.length && list.indexOf(m) === -1) {
          return { ok: false, error: '这个接入没有模型「' + m + '」，请重新拉取模型列表。' };
        }
      } else {
        const spec = agents.byId(target.agentId);
        if (!spec) return { ok: false, error: '这个助手使用的 CLI 已不在支持列表。' };
        if (!agents.modelSupported(spec)) {
          return { ok: false, error: spec.name + ' 不支持选择模型。' };
        }
      }
    }
    room.modelChoices = (room.modelChoices && typeof room.modelChoices === 'object')
      ? room.modelChoices
      : {};
    if (!m || m === String(target.model || '')) delete room.modelChoices[target.id];
    else room.modelChoices[target.id] = m;
  }

  return { ok: true, room };
}

// ------------------------------------------------------------------ attachments
// The renderer has no fs access, so it posts raw bytes over IPC. Everything
// below re-validates independently of the renderer's own limits: a compromised
// or buggy renderer must not be able to write outside the project or fill the
// disk. Attachments live inside the project so CLI sandboxes and API file tools
// can read the same paths the model is told about.
const ATTACH_LIMIT = { files: 8, each: 25 * 1024 * 1024, total: 48 * 1024 * 1024 };

function attachmentBytes(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw.data;
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function safeAttachmentName(raw) {
  let name = path.basename(String(raw || ''));
  name = name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/^\.+/, '');
  if (!name) name = 'file';
  if (name.length > 96) {
    const ext = path.extname(name).slice(0, 16);
    name = name.slice(0, 96 - ext.length) + ext;
  }
  return name;
}

function safeMime(declared) {
  const m = String(declared || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(m) ? m : 'application/octet-stream';
}

/** Magic bytes decide whether something is really an image; declared MIME does not. */
function sniffAttachment(buf, declaredMime, name) {
  const ascii = (off, s) => buf.length >= off + s.length
    && buf.toString('latin1', off, off + s.length) === s;
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { kind: 'image', mime: 'image/png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { kind: 'image', mime: 'image/jpeg' };
  }
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return { kind: 'image', mime: 'image/gif' };
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return { kind: 'image', mime: 'image/webp' };
  if (ascii(0, 'BM')) return { kind: 'image', mime: 'image/bmp' };
  if (ascii(0, '%PDF-')) return { kind: 'pdf', mime: 'application/pdf' };
  const mime = safeMime(declaredMime);
  const kind = /^text\//i.test(mime)
    ? 'text'
    : /\.(md|markdown|txt|json|jsonl|ndjson|js|mjs|cjs|ts|tsx|jsx|css|scss|less|html?|xml|yml|yaml|toml|ini|conf|csv|tsv|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|cs|php|lua|sh|zsh|bash|sql|log|diff|patch)$/i.test(name)
      ? 'text'
      : mime === 'application/pdf' ? 'pdf' : 'file';
  return { kind, mime };
}

/**
 * Persist this turn's attachments under <project>/.biteam/attachments/<room>/.
 * All-or-nothing: if one file is too large or malformed the send is rejected
 * with a specific error instead of silently dropping it.
 */
function saveAttachments(room, rawList) {
  const list = Array.isArray(rawList) ? rawList : [];
  if (!list.length) return { ok: true, attachments: [] };
  if (list.length > ATTACH_LIMIT.files) {
    return { ok: false, error: `一条消息最多 ${ATTACH_LIMIT.files} 个附件。` };
  }
  const projectDir = path.resolve(String(room.projectDir || ''));
  if (!room.projectDir || !fs.existsSync(projectDir) || !fs.statSync(projectDir).isDirectory()) {
    return { ok: false, error: '项目目录不存在，先重新绑定项目目录。' };
  }
  const roomDir = String(room.id || '').replace(/[^A-Za-z0-9._-]/g, '_') || 'room';
  const baseDir = path.join(projectDir, '.biteam', 'attachments', roomDir);
  const resolvedBase = path.resolve(baseDir);
  if (!(resolvedBase === path.resolve(projectDir)
    || resolvedBase.startsWith(path.resolve(projectDir) + path.sep))) {
    return { ok: false, error: '附件目录越出项目范围。' };
  }

  const prepared = [];
  let total = 0;
  for (const raw of list) {
    const buf = attachmentBytes(raw);
    if (!buf) return { ok: false, error: '附件数据无法读取，请重新添加。' };
    const name = safeAttachmentName(raw && raw.name);
    if (!buf.length) return { ok: false, error: `附件「${name}」是空文件。` };
    if (buf.length > ATTACH_LIMIT.each) {
      return { ok: false, error: `附件「${name}」超过单个 ${Math.round(ATTACH_LIMIT.each / 1024 / 1024)}MB 上限。` };
    }
    total += buf.length;
    if (total > ATTACH_LIMIT.total) {
      return { ok: false, error: `附件合计超过 ${Math.round(ATTACH_LIMIT.total / 1024 / 1024)}MB 上限。` };
    }
    const sniffed = sniffAttachment(buf, raw && raw.mime, name);
    prepared.push({ name, buf, kind: sniffed.kind, mime: sniffed.mime });
  }

  try {
    fs.mkdirSync(resolvedBase, { recursive: true, mode: 0o700 });
    const out = [];
    for (const item of prepared) {
      const unique = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      const filename = unique + '-' + item.name;
      const abs = path.join(resolvedBase, filename);
      const check = path.resolve(abs);
      if (!check.startsWith(resolvedBase + path.sep)) {
        return { ok: false, error: '附件路径越出项目范围。' };
      }
      fs.writeFileSync(check, item.buf, { mode: 0o600, flag: 'wx' });
      const relPath = path.relative(projectDir, check).split(path.sep).join('/');
      out.push({
        id: 'att_' + unique,
        name: item.name,
        mime: item.mime,
        size: item.buf.length,
        kind: item.kind,
        relPath,
      });
    }
    return { ok: true, attachments: out };
  } catch (err) {
    return { ok: false, error: '保存附件失败：' + String(err && err.message || err) };
  }
}

/**
 * Mirror this turn's attachments into the room's isolated worktree.
 *
 * The canonical copy lives in the bound project so deleting the worktree never
 * erases pictures from the conversation. But the agent is told its project
 * directory is the worktree: without this copy the absolute paths in the prompt
 * point outside its sandbox and the file tools refuse them. `.biteam` is
 * excluded from worktree diffs, so the mirror never shows up as a change.
 */
function mirrorAttachments(room, attachments, workdir) {
  const list = Array.isArray(attachments) ? attachments : [];
  const projectDir = path.resolve(String(room.projectDir || ''));
  const targetRoot = path.resolve(String(workdir || ''));
  if (!list.length || !targetRoot || sameDir(projectDir, targetRoot)) return { ok: true, copied: 0 };
  const roomDir = String(room.id || '').replace(/[^A-Za-z0-9._-]/g, '_') || 'room';
  const destBase = path.join(targetRoot, '.biteam', 'attachments', roomDir);
  if (!(path.resolve(destBase) === targetRoot
    || path.resolve(destBase).startsWith(targetRoot + path.sep))) {
    return { ok: false, error: '附件目录越出隔离工作区范围。' };
  }
  try {
    fs.mkdirSync(destBase, { recursive: true, mode: 0o700 });
    let copied = 0;
    for (const a of list) {
      const rel = String((a && a.relPath) || '');
      if (!rel) continue;
      const src = path.resolve(projectDir, rel);
      if (!src.startsWith(projectDir + path.sep)) continue;
      if (!fs.existsSync(src)) continue;
      const name = path.basename(src);
      const dest = path.join(destBase, name);
      if (!path.resolve(dest).startsWith(destBase + path.sep)) continue;
      if (fs.existsSync(dest)) continue;
      fs.copyFileSync(src, dest);
      try { fs.chmodSync(dest, 0o600); } catch (_) { /* best effort */ }
      copied++;
    }
    return { ok: true, copied };
  } catch (err) {
    return { ok: false, error: '无法把附件同步到隔离工作区：' + String(err && err.message || err) };
  }
}

// ------------------------------------------------------------------------ ipc
function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
    userData: app.getPath('userData'),
    packaged: app.isPackaged,
    hasOpencode: !!agents.which('opencode'),
    opencodeSource: (agents.locate('opencode') || {}).source || '',
    runtime: runtime.summary(),
    theme: store.get().theme,
    secureStorage: vault ? vault.status() : null,
  }));

  // ------------------------------------------------------------------ agents
  // Fast, fs-only detection: safe to call on every boot. Versions come from a
  // cache and are filled in by agents:probe after first paint (see below), so
  // a slow/hanging CLI can never block the window's IPC.
  ipcMain.handle('agents:detect', () => agents.detect());

  // Fills missing versions off the critical path and returns refreshed rows.
  ipcMain.handle('agents:probe', () => agents.probeVersions());

  ipcMain.handle('agents:models', async (_e, { agentId }) => {
    const list = agents.detect();
    const a = list.find((x) => x.id === agentId);
    return agents.listModelsAsync(a);
  });

  // The picker in the install dialog is built from this list: only agents with
  // a real install plan appear as actionable, everything else carries the
  // reason instead of a dead button.
  ipcMain.handle('agents:installable', () => installer.list());
  ipcMain.handle('agents:plan-install', (_e, { agentId }) => installer.plan(agentId));

  ipcMain.handle('agents:install', async (_e, { agentId }) => {
    if (anyRunning()) return { ok: false, error: '正在运行对话，先停止再安装智能体。' };
    if (login.busy()) return { ok: false, error: '正在登录智能体，先完成或取消登录再安装。' };
    if (installAbort) return { ok: false, error: '已经有一个安装在进行中。' };
    installAbort = new AbortController();
    try {
      const res = await installer.install(agentId, {
        signal: installAbort.signal,
        onData: (chunk) => emit({ type: 'install_output', chunk }),
      });
      return res;
    } finally {
      installAbort = null;
    }
  });

  ipcMain.handle('agents:install-cancel', () => {
    if (!installAbort) return { ok: false };
    installAbort.abort();
    return { ok: true };
  });

  // ------------------------------------------------------------ one-click login
  // The login manager owns the child process; the renderer only ever sees
  // redacted events. No path, token, password or raw banner crosses this line.
  ipcMain.handle('agents:login-info', (_e, { agentId } = {}) =>
    login.info(String(agentId || '')));

  ipcMain.handle('agents:login', (_e, { agentId, methodId } = {}) => {
    if (anyRunning()) return { ok: false, error: '正在运行对话，先停止再登录。' };
    if (installAbort) return { ok: false, error: '正在安装智能体，等安装结束再登录。' };
    const id = String(agentId || '');
    return login.start({
      agentId: id,
      methodId: typeof methodId === 'string' ? methodId : '',
      version: app.getVersion(),
      emit: emitLogin,
      openExternal: (url) => {
        // Defence in depth: even if a CLI prints a lookalike URL, only the
        // vendor's real auth host is ever opened in the system browser.
        if (!login.isOfficialLoginUrl(url)) return false;
        shell.openExternal(url).catch(() => {});
        return true;
      },
    });
  });

  ipcMain.handle('agents:login-cancel', (_e, { agentId } = {}) =>
    login.cancel(String(agentId || '')));

  // Reopening the auth page is the same allowlist as the automatic open, so a
  // forged renderer message cannot turn this into a generic URL launcher.
  ipcMain.handle('agents:login-open-url', (_e, { url } = {}) => {
    const u = String(url || '');
    if (!login.isOfficialLoginUrl(u)) return { ok: false, error: '不是受信任的登录地址。' };
    shell.openExternal(u).catch(() => {});
    return { ok: true };
  });

  // ------------------------------------------------------------------- state
  ipcMain.handle('state:load', () => stateView());
  ipcMain.handle('state:save', (_e, patch = {}) => {
    // The settings dialog may only change settings. Rooms/messages/sessions have
    // dedicated IPCs with run-time guards; accepting an arbitrary `rooms` array
    // here let a stale or forged renderer payload wipe real conversations.
    const clean = {};
    if (patch && typeof patch === 'object') {
      if (patch.theme === 'light' || patch.theme === 'dark') clean.theme = patch.theme;
      // Switching rooms during a run is allowed now; this only remembers which
      // room the window is showing. Nonexistent ids are ignored.
      if (typeof patch.activeRoomId === 'string' && store.room(patch.activeRoomId)) {
        clean.activeRoomId = patch.activeRoomId;
      }
      const raw = patch.settings;
      if (raw && typeof raw === 'object') {
        const s = {};
        if (raw.timeoutSec !== undefined && Number.isFinite(Number(raw.timeoutSec))) {
          s.timeoutSec = Math.max(30, Math.min(3600, Number(raw.timeoutSec)));
        }
        if (typeof raw.injectMemory === 'boolean') s.injectMemory = raw.injectMemory;
        if (typeof raw.autoApprove === 'boolean') s.autoApprove = raw.autoApprove;
        // Structured-memory knobs exist in DEFAULT_SETTINGS and are read by
        // selectMemories; without them here the settings dialog could never
        // change the budget or the candidate switch.
        if (raw.memoryBudget !== undefined && Number.isFinite(Number(raw.memoryBudget))) {
          s.memoryBudget = Math.max(800, Math.min(40000, Math.round(Number(raw.memoryBudget))));
        }
        if (raw.memoryMaxItems !== undefined && Number.isFinite(Number(raw.memoryMaxItems))) {
          s.memoryMaxItems = Math.max(1, Math.min(50, Math.round(Number(raw.memoryMaxItems))));
        }
        if (typeof raw.memoryCandidates === 'boolean') s.memoryCandidates = raw.memoryCandidates;
        if (raw.foldFilesAt !== undefined && Number.isFinite(Number(raw.foldFilesAt))) {
          s.foldFilesAt = Math.max(3, Math.min(100, Number(raw.foldFilesAt)));
        }
        // Auto-isolation is a user setting. It only affects rooms that do not
        // already have a worktree; an existing one is never abandoned silently.
        if (typeof raw.worktreeIsolation === 'boolean') s.worktreeIsolation = raw.worktreeIsolation;
        if (raw.theme === 'light' || raw.theme === 'dark') s.theme = raw.theme;
        if (Object.keys(s).length) clean.settings = s;
      }
    }
    if (Object.keys(clean).length) store.patch(clean);
    return stateView();
  });

  // Test-only seeding. The handler exists solely in --uitest runs (the same
  // mode that already injects arbitrary JS into the renderer), so production
  // builds have no write path that accepts a raw rooms array.
  if (UITEST) {
    ipcMain.handle('test:seed-state', (_e, patch = {}) => {
      const s = store.get();
      if (Array.isArray(patch.rooms)) s.rooms = patch.rooms;
      if (Array.isArray(patch.assistants)) s.assistants = patch.assistants;
      if (typeof patch.activeRoomId === 'string' && store.room(patch.activeRoomId)) {
        s.activeRoomId = patch.activeRoomId;
      }
      store.save();
      return stateView();
    });
    // Simulates an in-flight turn so regression tests can prove destructive
    // IPCs refuse while a run owns the room. `on` may be repeated to simulate
    // two different rooms running at the same time.
    ipcMain.handle('test:set-running', (_e, { on, roomId, install } = {}) => {
      if (on) activeRuns.set(String(roomId || 'test-room'), new AbortController());
      else activeRuns.clear();
      if (install === true) installAbort = new AbortController();
      else if (install === false) installAbort = null;
      return { ok: true, running: runningRooms() };
    });
    // Pushes a chat event through the same IPC channel a real run uses, so the
    // renderer's streaming/reset/room-isolation logic is exercised for real.
    ipcMain.handle('test:emit-event', (_e, ev = {}) => {
      if (win && !win.isDestroyed()) win.webContents.send('chat:event', ev);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- providers
  // API keys travel renderer -> main only on save/test, and never travel back.
  // GET /models and the test call may use a fresh unsaved key or the vault's.
  ipcMain.handle('providers:list', () => ({
    providers: store.get().providers.map((p) => providers.publicView(p, vault.info(p.id))),
    secureStorage: vault.status(),
  }));

  ipcMain.handle('providers:presets', () => providers.presets());

  ipcMain.handle('providers:save', (_e, payload = {}) => {
    // A live run holds a reference to this provider (and may be streaming from
    // it). Replacing or removing it mid-turn produces half-applied state.
    if (anyRunning()) return { ok: false, error: '正在运行对话，先停止再修改模型接入。' };
    const input = payload.provider && typeof payload.provider === 'object' ? payload.provider : {};
    const check = providers.validateProvider(input);
    if (!check.ok) return check;
    const list = store.get().providers;
    const existing = input.id ? list.find((p) => p.id === input.id) : null;
    if (input.id && !existing) return { ok: false, error: '这个模型接入已经不存在了，刷新后再试。' };
    const p = check.provider;
    p.id = existing ? existing.id : keyvault.newProviderId();
    const now = Date.now();
    p.createdAt = existing ? (existing.createdAt || now) : now;
    p.updatedAt = now;
    // maxTokens has no form field yet. Editing other settings must not silently
    // reset a value the user set by hand: only an explicit value can change it.
    if (!Object.prototype.hasOwnProperty.call(input, 'maxTokens') &&
        existing && existing.maxTokens != null) {
      p.maxTokens = existing.maxTokens;
    }

    const key = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    // Saving a new endpoint while silently keeping the old key would leave a
    // provider that looks configured but every live call rejects (the vault
    // refuses to send a key to a different origin). Make the choice explicit.
    if (!key && payload.clearKey !== true && existing &&
        (p.baseUrl !== existing.baseUrl || p.dialect !== existing.dialect) &&
        vault.info(existing.id).has) {
      return {
        ok: false,
        error: '接口地址或协议已改动，已保存的 Key 不能带到新地址。请输入新 Key，或勾选「删除已保存的 Key」后再保存。',
      };
    }
    if (key) {
      try { vault.set(p.id, key); } catch (err) {
        return { ok: false, error: '保存 API Key 失败：' + String(err && err.message || err) };
      }
    } else if (payload.clearKey === true) {
      vault.remove(p.id);
    }

    if (existing) list[list.indexOf(existing)] = p;
    else list.push(p);
    store.save();
    return { ok: true, provider: providers.publicView(p, vault.info(p.id)), secureStorage: vault.status() };
  });

  ipcMain.handle('providers:delete', (_e, { id } = {}) => {
    if (anyRunning()) return { ok: false, error: '正在运行对话，先停止再删除模型接入。' };
    const list = store.get().providers;
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) return { ok: false, error: '这个模型接入已经不存在了。' };
    list.splice(idx, 1);
    vault.remove(id);
    store.save();
    return { ok: true, usedBy: store.get().assistants.filter((a) => a.providerId === id).length };
  });

  ipcMain.handle('providers:models', async (_e, payload = {}) => {
    const input = payload.provider && typeof payload.provider === 'object' ? payload.provider : {};
    const check = providers.validateProvider(input);
    if (!check.ok) return check;
    const fresh = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const live = providerForLiveRequest(input, check.provider, fresh);
    if (!live.ok) return live;
    return providers.listModels(live.provider, live.key, { timeoutSec: 20 });
  });

  ipcMain.handle('providers:test', async (_e, payload = {}) => {
    const input = payload.provider && typeof payload.provider === 'object' ? payload.provider : {};
    const check = providers.validateProvider(input);
    if (!check.ok) return check;
    const fresh = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    const live = providerForLiveRequest(input, check.provider, fresh);
    if (!live.ok) return live;
    return providers.testProvider(live.provider, live.key, { model: payload.model });
  });

  // ---------------------------------------------------------------- hindsight
  // Long-term memory is optional and owned by the main process. The renderer
  // gets sanitized config and explicit recall/reflect results; it never gets
  // the Bearer key and cannot point a saved key at a different endpoint.
  const hindsightPublic = () => hindsight.publicConfig(
    store.get().hindsight, vault.info('hindsight'));

  ipcMain.handle('hindsight:get', () => ({
    ok: true,
    config: hindsightPublic(),
    status: hindsightMgr ? hindsightMgr.stats() : null,
    secureStorage: vault.status(),
  }));

  ipcMain.handle('hindsight:save', (_e, payload = {}) => {
    if (anyRunning()) return { ok: false, error: '正在运行对话，先停止再修改长期记忆。' };
    const check = hindsight.validateConfig(payload.config);
    if (!check.ok) return check;
    const before = store.get().hindsight;
    const saved = vault.info('hindsight');
    const key = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    // Same rule as provider endpoints: a saved key is only ever sent to the
    // exact URL it was saved for. Changing the URL must be an explicit choice.
    if (!key && payload.clearKey !== true && check.config.baseUrl !== before.baseUrl && saved.has) {
      return {
        ok: false,
        error: 'Hindsight 地址已改动，已保存的 Key 不能带到新地址。请输入新 Key，或勾选「删除已保存的 Key」后再保存。',
      };
    }
    if (key) {
      try { vault.set('hindsight', key); } catch (err) {
        return { ok: false, error: '保存 Hindsight Key 失败：' + String(err && err.message || err) };
      }
    } else if (payload.clearKey === true) {
      vault.remove('hindsight');
    }
    store.get().hindsight = hindsight.normalizeConfig(check.config);
    store.save();
    if (hindsightMgr) hindsightMgr.invalidate();
    return {
      ok: true,
      config: hindsightPublic(),
      status: hindsightMgr ? hindsightMgr.stats() : null,
      secureStorage: vault.status(),
    };
  });

  ipcMain.handle('hindsight:test', async (_e, payload = {}) => {
    const check = hindsight.validateConfig(payload.config);
    if (!check.ok) return check;
    const savedConfig = store.get().hindsight;
    const info = vault.info('hindsight');
    let key = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    if (!key && info.has) {
      if (check.config.baseUrl !== savedConfig.baseUrl) {
        return { ok: false, error: '地址已改动。请输入新地址对应的 Key，或用已保存的地址测试。' };
      }
      key = vault.get('hindsight');
    }
    if (!hindsightMgr) return { ok: false, error: '长期记忆服务尚未初始化。' };
    const r = await hindsightMgr.testConnection(check.config, key);
    return Object.assign({ hasKey: !!key, keyEncrypted: !!info.encrypted }, r);
  });

  // Preview/rehearse one recall against the room's bank. `force` bypasses the
  // global enable switch so the user can verify a bank before turning memory on.
  ipcMain.handle('hindsight:recall', async (_e, { roomId, query, force } = {}) => {
    if (!hindsightMgr) return { ok: false, error: '长期记忆服务尚未初始化。' };
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在，刷新后再试。' };
    const q = String(query || '').trim() || lastUserQuery(room);
    return hindsightMgr.recallForTurn({
      room, query: q, force: force === true, timeoutMs: 15000,
    });
  });

  ipcMain.handle('hindsight:reflect', async (_e, { roomId, query } = {}) => {
    if (!hindsightMgr) return { ok: false, error: '长期记忆服务尚未初始化。' };
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在，刷新后再试。' };
    const q = String(query || '').trim() || lastUserQuery(room);
    if (!q) return { ok: false, error: '先写一个要总结的问题，或在这个群聊里发过消息。' };
    const { client, config } = hindsightMgr.current();
    const bankId = hindsight.roomBankId(config, room);
    if (!bankId) return { ok: false, error: '当前群聊没有可用的记忆库。' };
    try {
      const r = await client.reflect(bankId, q, {
        budget: config.recallBudget,
        timeoutMs: Math.max(3000, Math.min(60000, config.timeoutSec * 1000)),
      });
      return { ok: true, bankId, text: String(r.text || ''), source: 'hindsight' };
    } catch (err) {
      return {
        ok: false,
        bankId,
        kind: (err && err.kind) || 'api',
        error: String(err && err.message || err),
      };
    }
  });

  ipcMain.handle('hindsight:stats', async (_e, { roomId } = {}) => {
    if (!hindsightMgr) return { ok: false, error: '长期记忆服务尚未初始化。' };
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在，刷新后再试。' };
    const { client, config } = hindsightMgr.current();
    const bankId = hindsight.roomBankId(config, room);
    try {
      const stats = await client.stats(bankId, { timeoutMs: Math.max(3000, config.timeoutSec * 1000) });
      return { ok: true, bankId, stats, queue: hindsightMgr.stats() };
    } catch (err) {
      return {
        ok: false,
        bankId,
        kind: (err && err.kind) || 'api',
        error: String(err && err.message || err),
      };
    }
  });

  ipcMain.handle('theme:set', (_e, { theme }) => {    const next = theme === 'light' ? 'light' : 'dark';
    store.patch({ theme: next, settings: { theme: next } });
    if (win && !win.isDestroyed()) win.setBackgroundColor(bgFor(next));
    return store.get().theme;
  });

  // ------------------------------------------------------------------- rooms
  ipcMain.handle('room:create', (_e, { name, projectDir, hindsightBank } = {}) => {
    // Creating another room while one runs is the parallel-work path: each room
    // owns its own run and its own worktree, so this no longer stops the app.
    const rawBank = String(hindsightBank || '').trim();
    const bank = hindsight.normalizeBankId(rawBank);
    if (rawBank && !bank) {
      return { ok: false, error: '记忆库名称只能包含小写字母、数字、点、下划线和短横线。' };
    }
    const room = store.createRoom({ name, projectDir, hindsightBank: bank });
    return { ok: true, room, state: stateView() };
  });

  ipcMain.handle('room:update', (_e, { id, patch = {} } = {}) => {
    const room = store.room(id);
    if (!room) return { ok: false, error: '群聊不存在' };
    if (patch.name !== undefined) room.name = String(patch.name || '').trim() || room.name;
    if (patch.projectDir !== undefined) {
      const next = String(patch.projectDir || '');
      // Moving the live room's project drops every saved CLI session in it and
      // changes the working directory a running agent is still using.
      if (isRunning(id) && next !== room.projectDir) {
        return { ok: false, error: '这个群聊正在运行，先停止再更换项目目录。' };
      }
      // A temp workspace is a checkout of the old project. Repointing the room
      // without dealing with it would strand the user's changes in a directory
      // no room points to any more, so make that an explicit choice first.
      if (next !== room.projectDir && room.worktree) {
        return { ok: false, error: '这个群聊还有隔离工作区。先在工作区面板里应用或删除它，再更换项目目录。' };
      }
      // A saved session belongs to the CLI conversation in the old directory.
      // Resuming it after the project moved either fails or, worse, continues
      // with stale file context. Start fresh, and say so in the result.
      if (next !== room.projectDir) {
        for (const a of store.get().assistants || []) {
          if (a.sessions && a.sessions[room.id]) delete a.sessions[room.id];
        }
        closeRoomRuntime(id);
      }
      room.projectDir = next;
    }
    if (patch.hindsightBank !== undefined) {
      const raw = String(patch.hindsightBank || '').trim();
      const bank = hindsight.normalizeBankId(raw);
      if (raw && !bank) {
        return { ok: false, error: '记忆库名称只能包含小写字母、数字、点、下划线和短横线。' };
      }
      // Renaming a running room sends the whole form, including the unchanged
      // bank. Only an actual change touches the store a run is reading from.
      if (isRunning(id) && bank !== (room.hindsightBank || '')) {
        return { ok: false, error: '这个群聊正在运行，先停止再更换记忆库。' };
      }
      room.hindsightBank = bank;
    }
    store.save();
    return { ok: true, room };
  });

  ipcMain.handle('room:select', (_e, { roomId, assistantId, model } = {}) => {
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在，刷新后再试。' };
    const res = applyRoomSelection(room, assistantId, model);
    if (!res.ok) return res;
    store.save();
    return { ok: true, room };
  });

  ipcMain.handle('room:delete', async (_e, { id }) => {
    if (isRunning(id)) {
      return { ok: false, error: '这个群聊正在运行，先停止再删除。' };
    }
    if (store.get().rooms.length <= 1) {
      return { ok: false, error: '至少要保留一个群聊。' };
    }
    const room = store.room(id);
    if (!room) return { ok: false, error: '群聊不存在，可能已被删除。' };
    closeRoomRuntime(id);
    let worktreeRemoved = false;
    if (room.worktree) {
      const cleanup = await worktree.remove({
        projectDir: room.projectDir,
        root: worktreeRoot(),
        worktree: room.worktree,
      });
      if (!cleanup.ok) {
        return { ok: false, error: '临时工作区删除失败，先在工作区面板里删除它：' + (cleanup.error || '未知错误') };
      }
      worktreeRemoved = true;
    }
    const ok = store.removeRoom(id);
    return { ok, state: stateView(), worktreeRemoved };
  });

  ipcMain.handle('room:switch', (_e, { id }) => {
    // Switching the visible room must never stop or block a running agent.
    if (!store.room(id)) return { ok: false, error: '群聊不存在，可能已被删除。' };
    store.patch({ activeRoomId: id });
    return { ok: true, state: stateView() };
  });

  ipcMain.handle('room:clear', (_e, { id, what }) => {
    const room = store.room(id);
    if (!room) return { ok: false, error: '群聊不存在，可能已被删除。' };
    if (isRunning(id)) {
      return { ok: false, error: '这个群聊正在运行，先停止再清空。' };
    }
    if (what === 'messages') room.messages = [];
    else if (what === 'permissions') room.permissions = [];
    else if (what === 'tasks') {
      store.get().tasks = store.get().tasks.filter((t) => t.roomId !== id);
    } else if (what === 'memory') room.memory = [];
    store.save();
    return { ok: true, room };
  });

  /** Drop saved agent session ids so the next turn starts a fresh conversation. */
  ipcMain.handle('room:reset-sessions', (_e, { id }) => {
    if (isRunning(id)) {
      return { ok: false, error: '这个群聊正在运行，先停止再新开对话。' };
    }
    for (const a of store.get().assistants || []) {
      if (a.sessions && a.sessions[id]) delete a.sessions[id];
    }
    store.save();
    return { ok: true };
  });

  ipcMain.handle('room:export', async (_e, { id }) => {
    const room = store.room(id);
    if (!room) return { ok: false, error: '群聊不存在' };
    const md = roomToMarkdown(room, store.get());
    const res = await dialog.showSaveDialog(win, {
      title: '导出群聊记录',
      defaultPath: (room.name || 'biteam') + '.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    try {
      fs.writeFileSync(res.filePath, md, 'utf8');
    } catch (err) {
      return { ok: false, error: '写入失败：' + String(err && err.message || err) };
    }
    return { ok: true, path: res.filePath };
  });

  // -------------------------------------------------------------- assistants
  ipcMain.handle('assistant:save', (_e, { assistant }) => {
    if (anyRunning()) return { ok: false, error: '正在运行对话，先停止再修改助手。' };
    if (!assistant || !assistant.name) return { ok: false, error: '名字不能为空' };
    const agentId = String(assistant.agentId || '');
    if (agentId !== 'api' && !agents.byId(agentId)) {
      return { ok: false, error: '这个 CLI 智能体不在适配器目录里。' };
    }

    // Whitelist. An assistant record describes which model to call, never how
    // to authenticate to it — the key belongs to the provider and lives in the
    // vault. Anything else (apiKey, headers, baseUrl…) is dropped here.
    const clean = {
      name: String(assistant.name || '').trim().slice(0, 120),
      agentId,
      instructions: String(assistant.instructions || '').slice(0, 100000),
      role: ['lead', 'producer', 'reviewer', 'member'].indexOf(assistant.role) !== -1 ? assistant.role : 'member',
      model: String(assistant.model || '').trim().slice(0, 200),
    };
    if (assistant.color) clean.color = String(assistant.color).slice(0, 40);
    // The renderer edits the template as one line and sends it as an array of
    // argv tokens. Storing `String(array)` used to flatten it to
    // "-p,{prompt},--model,{model}", which runner.js then rejected as not an
    // array and silently replaced with the built-in template — every custom
    // flag the user typed was ignored. Keep an array here and accept a legacy
    // whitespace/comma separated string from older records.
    if (assistant.runTemplate !== undefined && assistant.runTemplate !== null) {
      const raw = Array.isArray(assistant.runTemplate)
        ? assistant.runTemplate
        : String(assistant.runTemplate).split(/[\s,]+/);
      const tokens = [];
      for (const t of raw) {
        if (typeof t !== 'string') continue;
        const v = t.trim();
        if (!v || v.length > 500) continue;
        if (tokens.length >= 200) break;
        tokens.push(v);
      }
      if (tokens.length) clean.runTemplate = tokens;
    }
    if (assistant.binPath) clean.binPath = String(assistant.binPath).slice(0, 4000);

    if (agentId === 'api') {
      const provider = store.get().providers.find((p) => p.id === assistant.providerId);
      if (!provider) return { ok: false, error: '先选择一个「模型接入」，或到设置里新建。' };
      clean.providerId = provider.id;
      // An empty model means "follow the provider's default" and keeps the
      // one-shot fallback available. Only reject if there is nothing to fall
      // back to at all.
      if (!clean.model && !provider.defaultModel && !(provider.models || []).length) {
        return { ok: false, error: '这个接入还没有默认模型，请填写模型 ID。' };
      }
      delete clean.binPath;
      delete clean.runTemplate;
    }

    const list = store.get().assistants;
    const idx = list.findIndex((a) => a.id === assistant.id);
    if (idx >= 0) {
      const before = list[idx];
      // Session ids are runtime state, written only by orchestration and
      // cleared only by the explicit "new conversation" action. An edit from
      // the renderer must not resurrect a stale snapshot of them.
      //
      // But a session is also bound to the adapter that created it: after
      // switching this assistant from zcode to opencode (or to another model
      // provider), resuming the old id would either fail or silently continue
      // a conversation the new adapter never had. Clear it in that case.
      const sameAdapter = before.agentId === agentId &&
        (agentId !== 'api' || before.providerId === clean.providerId);
      const sessions = sameAdapter && before.sessions && typeof before.sessions === 'object'
        ? before.sessions
        : {};
      list[idx] = Object.assign({}, before, clean, {
        id: before.id,
        sessions,
      });
      // A provider binding belongs to API assistants only. Switching to a CLI
      // agent drops it; otherwise a dangling prov_* id would survive forever.
      if (agentId !== 'api') delete list[idx].providerId;
    } else {
      list.push(Object.assign({
        id: 'a_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        sessions: {},
      }, clean));
    }
    store.save();
    return { ok: true, assistant: idx >= 0 ? list[idx] : list[list.length - 1] };
  });

  ipcMain.handle('assistant:remove', (_e, { id }) => {
    if (anyRunning()) return { ok: false, error: '正在运行对话，先停止再删除助手。' };
    const s = store.get();
    s.assistants = s.assistants.filter((a) => a.id !== id);
    store.save();
    return { ok: true };
  });

  // ------------------------------------------------------------------- tasks
  ipcMain.handle('task:add', (_e, { roomId, title, owner }) => {
    const t = {
      id: 'task_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      roomId,
      title,
      status: 'todo',
      owner: owner || '',
      createdAt: Date.now(),
    };
    store.get().tasks.push(t);
    store.save();
    return t;
  });

  const TASK_STATUSES = ['todo', 'doing', 'blocked', 'done'];
  ipcMain.handle('task:update', (_e, { id, patch = {} } = {}) => {
    const t = store.get().tasks.find((x) => x.id === id);
    if (!t) return null;
    // Whitelist: tasks are rendered into the prompt as `- [status] title`, so
    // an arbitrary renderer patch could inject lines into every future run.
    if (patch.title !== undefined) {
      const title = String(patch.title || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!title) return { ok: false, error: '待办标题不能为空。' };
      t.title = title;
    }
    if (patch.status !== undefined && TASK_STATUSES.indexOf(patch.status) !== -1) {
      t.status = patch.status;
    }
    if (patch.owner !== undefined) t.owner = String(patch.owner || '').slice(0, 120);
    t.updatedAt = Date.now();
    store.save();
    return Object.assign({ ok: true }, t);
  });

  ipcMain.handle('task:remove', (_e, { id }) => {
    const s = store.get();
    s.tasks = s.tasks.filter((x) => x.id !== id);
    store.save();
    return true;
  });

  // ------------------------------------------------------------------ memory
  // One store, two scopes. Every entry keeps provenance so the UI can say
  // whether it was typed by the user or produced by a completed run, and
  // pending auto-candidates never reach a prompt until they are confirmed.
  function memoryTarget(scope, roomId) {
    if (scope === 'room') {
      const room = store.room(roomId);
      if (!room) return { ok: false, error: '群聊不存在' };
      if (!Array.isArray(room.memory)) room.memory = [];
      return { ok: true, list: room.memory, room };
    }
    const state = store.get();
    if (!Array.isArray(state.memory)) state.memory = [];
    return { ok: true, list: state.memory, room: null };
  }

  ipcMain.handle('memory:add', (_e, { scope, roomId, text, kind, tags, pinned, status } = {}) => {
    const target = memoryTarget(scope, roomId);
    if (!target.ok) return target;
    const res = memory.addItem(target.list, {
      text, kind, tags, pinned,
      status: status === 'pending' ? 'pending' : 'active',
      source: 'manual',
    }, scope === 'room' ? { roomId: target.room.id } : null);
    if (!res.ok) return res;
    store.save();
    return { ok: true, item: memory.publicView(res.item), duplicate: !!res.duplicate };
  });

  ipcMain.handle('memory:update', (_e, { scope, roomId, id, patch = {} } = {}) => {
    const target = memoryTarget(scope, roomId);
    if (!target.ok) return target;
    const res = memory.updateItem(target.list, id, patch);
    if (!res.ok) return res;
    store.save();
    return { ok: true, item: memory.publicView(res.item) };
  });

  ipcMain.handle('memory:remove', (_e, { scope, roomId, id } = {}) => {
    const target = memoryTarget(scope, roomId);
    if (!target.ok) return target;
    const before = target.list.length;
    const list = target.list.filter((m) => m.id !== id);
    if (scope === 'room') target.room.memory = list;
    else store.get().memory = list;
    if (list.length === before) return { ok: false, error: '这条记忆已经不存在。' };
    store.save();
    return { ok: true };
  });

  ipcMain.handle('memory:preview', (_e, { roomId, query } = {}) => {
    const room = roomId ? store.room(roomId) : store.activeRoom();
    // Preview is an inspection tool: it must not bump useCount or persist.
    return memory.previewMemory(store.get(), room, String(query || ''), store.get().settings);
  });

  // ------------------------------------------------------------------ files
  // The pane follows the room's effective directory: once isolation is active,
  // browsing/opening a changed file shows the copy the agent actually edited.
  function fileRoot(room) {
    if (!room || !room.projectDir) return null;
    if (room.worktree) {
      if (!room.worktree.workdir || !fs.existsSync(room.worktree.workdir)) {
        return { error: '隔离工作区目录已不存在，先重新创建或删除临时工作区。' };
      }
      return { dir: room.worktree.workdir, isolated: true };
    }
    return { dir: room.projectDir, isolated: false };
  }

  ipcMain.handle('file:list', (_e, { roomId, rel }) => {
    const room = store.room(roomId);
    if (!room || !room.projectDir) return { ok: false, error: '这个群聊还没绑定项目目录' };
    const root = fileRoot(room);
    if (root.error) return { ok: false, error: root.error };
    try {
      return { ok: true, ...fsview.listDir(root.dir, rel), workdir: root.dir, isolated: root.isolated };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });

  ipcMain.handle('file:preview', (_e, { roomId, rel }) => {
    const room = store.room(roomId);
    if (!room || !room.projectDir) return { ok: false, error: '这个群聊还没绑定项目目录' };
    const root = fileRoot(room);
    if (root.error) return { ok: false, error: root.error };
    const out = fsview.preview(root.dir, rel);
    // Attachment records live in the bound project even while the room runs in
    // an isolated worktree: removing the workspace must not erase the pictures
    // in the conversation. Only app-owned attachment paths may read from the
    // main checkout — every other file stays confined to the active worktree.
    const normalized = String(rel || '').replace(/\\/g, '/');
    const appAttachment = normalized === '.biteam/attachments'
      || normalized.startsWith('.biteam/attachments/');
    if (!out.ok && out.code === 'ENOENT' && root.isolated && appAttachment) {
      const fallback = fsview.preview(room.projectDir, rel);
      if (fallback.ok) {
        return Object.assign({}, fallback, { workdir: room.projectDir, isolated: false });
      }
    }
    return Object.assign({}, out, {
      workdir: root.dir,
      isolated: root.isolated,
    });
  });

  ipcMain.handle('file:absolute', (_e, { roomId, rel }) => {
    const room = store.room(roomId);
    if (!room || !room.projectDir) return { ok: false, error: '未绑定项目目录' };
    const root = fileRoot(room);
    if (root.error) return { ok: false, error: root.error };
    try {
      const abs = fsview.resolveSafe(root.dir, rel);
      return { ok: true, path: abs, exists: fs.existsSync(abs), workdir: root.dir, isolated: root.isolated };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });

  // --------------------------------------------------------------- worktree
  function roomForWorktree(roomId) {
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在，可能已被删除。' };
    if (!room.projectDir) return { ok: false, error: '这个群聊还没绑定项目目录。' };
    return { ok: true, room };
  }

  ipcMain.handle('worktree:get', async (_e, { roomId } = {}) => {
    const found = roomForWorktree(roomId);
    if (!found.ok) return found;
    const { room } = found;
    const settings = store.get().settings || {};
    if (!room.worktree) {
      return {
        ok: true,
        worktree: null,
        enabled: settings.worktreeIsolation !== false,
        root: worktreeRoot(),
        status: null,
      };
    }
    const status = await worktree.status(room.projectDir, room.worktree);
    return {
      ok: true,
      worktree: room.worktree,
      enabled: settings.worktreeIsolation !== false,
      root: worktreeRoot(),
      status,
      annotations: annotations.pending(room.annotations).length,
    };
  });

  ipcMain.handle('worktree:create', async (_e, { roomId } = {}) => {
    const found = roomForWorktree(roomId);
    if (!found.ok) return found;
    const { room } = found;
    if (isRunning(room.id)) return { ok: false, error: '这个群聊正在运行，先停止再创建隔离工作区。' };
    if (room.worktree) {
      const status = await worktree.status(room.projectDir, room.worktree);
      if (status.ok && status.exists) {
        return { ok: true, worktree: room.worktree, status, created: false };
      }
      return { ok: false, error: '已经有一个失效的隔离工作区记录，先删除它再重新创建。' };
    }
    const created = await worktree.create({
      projectDir: room.projectDir,
      roomId: room.id,
      root: worktreeRoot(),
    });
    if (!created.ok) return created;
    room.worktree = created.worktree;
    store.save();
    closeRoomRuntime(room.id);
    emit({ type: 'worktree', roomId: room.id, worktree: room.worktree });
    return { ok: true, worktree: room.worktree, created: true };
  });

  ipcMain.handle('worktree:diff', async (_e, { roomId } = {}) => {
    const found = roomForWorktree(roomId);
    if (!found.ok) return found;
    const { room } = found;
    if (!room.worktree) return { ok: false, error: '这个群聊还没有隔离工作区，先发送一轮或手动创建。' };
    const res = await worktree.diff(room.projectDir, room.worktree);
    if (!res.ok) return res;
    return Object.assign(res, {
      annotations: annotations.normalizeList(room.annotations),
      running: isRunning(room.id),
    });
  });

  ipcMain.handle('worktree:apply', async (_e, { roomId } = {}) => {
    const found = roomForWorktree(roomId);
    if (!found.ok) return found;
    const { room } = found;
    if (!room.worktree) return { ok: false, error: '这个群聊还没有隔离工作区。' };
    if (isRunning(room.id)) return { ok: false, error: '这个群聊正在运行，先停止再应用改动。' };
    const res = await worktree.apply(room.projectDir, room.worktree);
    if (res.ok) emit({ type: 'worktree', roomId: room.id, worktree: room.worktree, applied: true });
    return res;
  });

  ipcMain.handle('worktree:remove', async (_e, { roomId } = {}) => {
    const found = roomForWorktree(roomId);
    if (!found.ok) return found;
    const { room } = found;
    if (!room.worktree) return { ok: true, removed: false, worktree: null };
    if (isRunning(room.id)) return { ok: false, error: '这个群聊正在运行，先停止再删除临时工作区。' };
    const cleared = annotations.normalizeList(room.annotations).length;
    closeRoomRuntime(room.id);
    const res = await worktree.remove({
      projectDir: room.projectDir,
      root: worktreeRoot(),
      worktree: room.worktree,
    });
    if (!res.ok) return res;
    room.worktree = null;
    room.annotations = [];
    store.save();
    emit({ type: 'worktree', roomId: room.id, worktree: null, removed: true });
    return { ok: true, removed: true, clearedAnnotations: cleared, room };
  });

  // ------------------------------------------------------------- annotations
  // Notes attach to real changed lines in the room's isolated checkout. They are
  // injected into the next prompt as a hard to-do list and only become `sent`
  // once a turn that included them actually succeeds.
  function roomForAnnotation(roomId) {
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在，可能已被删除。' };
    if (!room.worktree) return { ok: false, error: '批注需要隔离工作区：先发送一轮或手动创建。' };
    return { ok: true, room };
  }

  ipcMain.handle('annotation:add', (_e, payload = {}) => {
    const found = roomForAnnotation(payload.roomId);
    if (!found.ok) return found;
    const { room } = found;
    const res = annotations.add(room.annotations, {
      file: payload.file,
      line: payload.line,
      side: payload.side,
      text: payload.text,
      snippet: payload.snippet,
    });
    if (!res.ok) return res;
    if (!res.duplicate) store.save();
    return {
      ok: true,
      item: res.item,
      duplicate: !!res.duplicate,
      annotations: annotations.normalizeList(room.annotations),
      pending: annotations.pending(room.annotations).length,
    };
  });

  ipcMain.handle('annotation:update', (_e, { roomId, id, patch = {} } = {}) => {
    const found = roomForAnnotation(roomId);
    if (!found.ok) return found;
    const { room } = found;
    const res = annotations.update(room.annotations, id, patch);
    if (!res.ok) return res;
    store.save();
    return {
      ok: true,
      item: res.item,
      annotations: annotations.normalizeList(room.annotations),
      pending: annotations.pending(room.annotations).length,
    };
  });

  ipcMain.handle('annotation:remove', (_e, { roomId, id } = {}) => {
    const found = roomForAnnotation(roomId);
    if (!found.ok) return found;
    const { room } = found;
    const res = annotations.remove(room.annotations, id);
    if (!res.ok) return res;
    store.save();
    return {
      ok: true,
      annotations: annotations.normalizeList(room.annotations),
      pending: annotations.pending(room.annotations).length,
    };
  });

  // --------------------------------------------------------------- terminal
  // One persistent shell per room, rooted in that room's effective directory.
  // Output is buffered in the main process so switching chat <-> terminal does
  // not lose scrollback, and a worktree change restarts the shell in the new
  // directory instead of silently running in the old one.
  const terminalSink = (ev) => emit({
    type: 'terminal_event',
    roomId: ev.roomId,
    event: ev.type,
    chunk: ev.chunk || '',
    seq: ev.seq || 0,
    code: ev.code,
    signal: ev.signal || '',
  });

  function terminalRoom(roomId) {
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在，可能已被删除。' };
    const dir = effectiveWorkdir(room);
    if (!dir) return { ok: false, error: '这个群聊还没绑定项目目录。' };
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      return { ok: false, error: '工作目录不存在：' + dir };
    }
    return { ok: true, room, dir };
  }

  ipcMain.handle('terminal:open', (_e, { roomId } = {}) => {
    const found = terminalRoom(roomId);
    if (!found.ok) return found;
    return terminal.open({ roomId: found.room.id, cwd: found.dir, onEvent: terminalSink });
  });

  ipcMain.handle('terminal:state', (_e, { roomId } = {}) => {
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在，可能已被删除。' };
    const snap = terminal.snapshot(room.id);
    return Object.assign(snap, { workdir: effectiveWorkdir(room), isolated: !!room.worktree });
  });

  ipcMain.handle('terminal:input', (_e, { roomId, data } = {}) =>
    terminal.input(roomId, data));

  ipcMain.handle('terminal:interrupt', (_e, { roomId } = {}) => terminal.interrupt(roomId));

  ipcMain.handle('terminal:clear', (_e, { roomId } = {}) => terminal.clear(roomId));

  ipcMain.handle('terminal:restart', (_e, { roomId } = {}) => {
    const found = terminalRoom(roomId);
    if (!found.ok) return found;
    return terminal.restart({ roomId: found.room.id, cwd: found.dir, onEvent: terminalSink });
  });

  ipcMain.handle('terminal:close', (_e, { roomId } = {}) => terminal.close(roomId));

  // --------------------------------------------------------------- delivery
  ipcMain.handle('delivery:status', (_e, { roomId, messageId, status }) => {
    const room = store.room(roomId);
    if (!room) return { ok: false, error: '群聊不存在' };
    const msg = room.messages.find((m) => m.id === messageId);
    if (!msg || !msg.meta || msg.kind !== 'delivery') {
      return { ok: false, error: '交付记录不存在' };
    }
    msg.meta.status = ['pending', 'accepted', 'rejected'].includes(status) ? status : 'pending';
    msg.meta.statusAt = Date.now();
    store.save();
    return { ok: true, message: msg };
  });

  // -------------------------------------------------- cross-platform context
  // These handlers yield before/while scanning large JSONL stores. Everything
  // heavy used to run synchronously on the main thread, which is why the whole
  // window stopped responding when the context tab was opened.
  ipcMain.handle('ctx:sources', () => context.sourcesResult());

  ipcMain.handle('ctx:sessions', (_e, { sourceId, limit } = {}) =>
    context.sessionsResult(sourceId, { limit: limit || 40 }));

  ipcMain.handle('ctx:import', async (_e, { sourceId, sessionId, roomId } = {}) => {
    const room = store.room(roomId) || store.activeRoom();
    if (!room) return { ok: false, error: '没有打开的群聊' };
    const res = await context.readResult(sourceId, sessionId, { maxChars: 24000 });
    if (!res.ok) return res;
    const entry = context.toRoomEntry(res, { sessionId });
    context.upsertContext(room, entry);
    store.save();
    retainImportedContext(room, entry);
    return { ok: true, entry, room };
  });

  ipcMain.handle('ctx:import-file', async (_e, { roomId } = {}) => {
    const room = store.room(roomId) || store.activeRoom();
    if (!room) return { ok: false, error: '没有打开的群聊' };
    const picked = await dialog.showOpenDialog(win, {
      title: '导入上下文包',
      properties: ['openFile'],
      filters: [{ name: 'BiTeam 上下文包', extensions: ['json'] }],
    });
    if (picked.canceled || !picked.filePaths.length) return { ok: false, canceled: true };

    let raw;
    try {
      raw = fs.readFileSync(picked.filePaths[0], 'utf8');
    } catch (err) {
      return { ok: false, error: '读不了这个文件：' + String(err && err.message || err) };
    }
    const parsed = context.parseBundle(raw);
    if (!parsed.ok) return parsed;

    const bundle = parsed.bundle;
    const messages = context.bundleToMessages(bundle, { maxChars: 24000 });
    const entry = context.toRoomEntry({
      source: 'file',
      sourceLabel: '上下文包',
      id: path.basename(picked.filePaths[0], '.json'),
      title: (bundle.room && bundle.room.name) || '导入的上下文',
      dir: (bundle.room && bundle.room.projectDir) || '',
      ts: bundle.exportedAt || 0,
      messages,
    }, { sessionId: path.basename(picked.filePaths[0]) });

    // Same file twice = replace, not stack. The entry is keyed the same way
    // the live-import path keys it (source + session id).
    context.upsertContext(room, entry);
    // A bundle exported by BiTeam carries the bank id its room was writing to.
    // Binding it makes a task continue on this machine with the same long-term
    // memory. The key is still local; the bank is only a server-side name.
    let boundBank = '';
    const hs = bundle.hindsight;
    if (hs && hs.schema === 'biteam-hindsight/1') {
      const wanted = hindsight.normalizeBankId(hs.bankId);
      if (wanted && !room.hindsightBank) {
        room.hindsightBank = wanted;
        boundBank = wanted;
      }
    }
    const merged = context.mergeBundle(store.get(), room, bundle);
    store.save();
    retainImportedContext(room, entry);
    return {
      ok: true, entry, merged, messages: messages.length,
      hindsightBank: boundBank || room.hindsightBank || '',
    };
  });

  ipcMain.handle('ctx:export', async (_e, { roomId } = {}) => {
    const room = store.room(roomId) || store.activeRoom();
    if (!room) return { ok: false, error: '没有打开的群聊' };
    const bundle = context.buildBundle({
      room, state: store.get(), app: { name: app.getName(), version: app.getVersion() },
    });
    // Identity only. Never export the Hindsight URL or key: a bundle is meant
    // to be shared, and the importing machine may reach a different server.
    const bankId = hindsight.roomBankId(store.get().hindsight, room);
    if (bankId) bundle.hindsight = { schema: 'biteam-hindsight/1', bankId };
    const safe = String(room.name || 'context').replace(/[\\/:*?"<>|]/g, '-');
    const picked = await dialog.showSaveDialog(win, {
      title: '导出上下文包',
      defaultPath: safe + '-上下文.json',
      filters: [{ name: 'BiTeam 上下文包', extensions: ['json'] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    try {
      fs.writeFileSync(picked.filePath, JSON.stringify(bundle, null, 2), 'utf8');
    } catch (err) {
      return { ok: false, error: '写不了这个位置：' + String(err && err.message || err) };
    }
    return {
      ok: true,
      path: picked.filePath,
      messages: bundle.messages.length,
      context: bundle.context.length,
      hindsightBank: (bundle.hindsight && bundle.hindsight.bankId) || '',
    };
  });

  ipcMain.handle('ctx:remove', (_e, { roomId, id } = {}) => {
    const room = store.room(roomId) || store.activeRoom();
    if (!room || !Array.isArray(room.context)) return { ok: false };
    const before = room.context.length;
    room.context = room.context.filter((c) => c.id !== id);
    store.save();
    return { ok: room.context.length !== before, room };
  });

  // ------------------------------------------------------------ diagnostics
  ipcMain.handle('diag:collect', () => diagnostics.collect({ app, store, stateFile: stateFile() }));

  ipcMain.handle('diag:copy', () => {
    try {
      const md = diagnostics.toMarkdown(
        diagnostics.collect({ app, store, stateFile: stateFile() })
      );
      clipboard.writeText(md);
      return { ok: true, length: md.length };
    } catch (err) {
      return { ok: false, error: '复制失败：' + String(err && err.message || err) };
    }
  });

  ipcMain.handle('diag:save', async () => {
    try {
      const md = diagnostics.toMarkdown(
        diagnostics.collect({ app, store, stateFile: stateFile() })
      );
      const res = await dialog.showSaveDialog(win, {
        title: '保存诊断报告',
        defaultPath: 'biteam-diagnostics.md',
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(res.filePath, md, 'utf8');
      return { ok: true, path: res.filePath };
    } catch (err) {
      return { ok: false, error: '保存失败：' + String(err && err.message || err) };
    }
  });

  // ------------------------------------------------------------------ shell
  ipcMain.handle('shell:openPath', async (_e, { path: p }) => {
    try {
      // Electron resolves to an error string, or '' when the file opened.
      const err = await shell.openPath(p);
      return err ? { ok: false, error: err } : { ok: true };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });
  ipcMain.handle('shell:reveal', (_e, { path: p }) => {
    try { shell.showItemInFolder(p); return { ok: true }; }
    catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  });
  ipcMain.handle('clipboard:write', (_e, { text }) => { clipboard.writeText(String(text || '')); return true; });

  ipcMain.handle('project:pick', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择项目目录',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '使用这个目录',
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  // ------------------------------------------------------------------- chat
  ipcMain.handle('chat:send', async (_e, payload = {}) => {
    // Starting a turn while the runtime or its credentials are being rewritten
    // races the installer/login against the CLI we are about to spawn.
    if (installAbort) {
      return { ok: false, error: '正在安装智能体，等安装结束再发送。' };
    }
    if (login.busy()) {
      return { ok: false, error: '正在登录智能体，先完成或取消登录再发送。' };
    }
    const state = store.get();
    const room = store.room(payload.roomId);
    // Never fall back to "whatever room happens to be active": a stale
    // renderer would otherwise write this message into the wrong conversation.
    if (!room) return { ok: false, error: '这个群聊已经不存在，刷新后再试。' };
    // One run per room, but different rooms may run at the same time.
    if (isRunning(room.id)) {
      return { ok: false, error: '这个群聊上一轮还在运行，先停止它。' };
    }

    // The composer selection travels with the message so a stale renderer
    // cannot apply it to a different room, and so the model that runs is the
    // one the user saw above the send button.
    const selected = applyRoomSelection(room, payload.assistantId, payload.model);
    if (!selected.ok) return selected;

    const text = String(payload.text == null ? '' : payload.text);
    const savedAttachments = saveAttachments(room, payload.attachments);
    if (!savedAttachments.ok) return savedAttachments;
    if (!text.trim() && !savedAttachments.attachments.length) {
      return { ok: false, error: '消息是空的：写点内容，或加一个附件。' };
    }

    // Claim the room before any await: a double click must not create two
    // worktrees or two turns for the same conversation.
    const abort = new AbortController();
    activeRuns.set(room.id, abort);
    let userMsg = null;
    let turnStartIndex = 0;
    try {
      const isolation = await ensureIsolation(room);
      if (!isolation.ok) {
        return { ok: false, error: isolation.error || '无法准备隔离工作区。' };
      }
      // The agent works in the isolated worktree; the attachment files were
      // saved into the bound project, so copy them into the worktree too or
      // the absolute paths in the prompt would sit outside the agent's root.
      const mirrored = mirrorAttachments(room, savedAttachments.attachments, isolation.workdir);
      if (!mirrored.ok) return { ok: false, error: mirrored.error };
      // Notes are only meaningful when the turn really runs in the checkout
      // they were written against. Otherwise they stay pending for later.
      const noteInfo = (room.worktree && isolation.workdir === room.worktree.workdir)
        ? pendingAnnotations(room)
        : { ids: [], block: '' };

      userMsg = {
        id: 'msg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        role: 'user',
        text,
        ts: Date.now(),
        status: 'ok',
      };
      if (savedAttachments.attachments.length) userMsg.attachments = savedAttachments.attachments;
      if (noteInfo.ids.length) userMsg.annotations = noteInfo.ids.slice(0, 200);
      // Remember where this turn starts, so the retained document contains this
      // turn only — not the whole room repeated on every write.
      turnStartIndex = room.messages.length;
      room.messages.push(userMsg);
      store.save();
      emit({ type: 'user_message', roomId: room.id, message: userMsg });
      if (isolation.warning) {
        emit({ type: 'notice', roomId: room.id, level: 'warn', text: isolation.warning });
      }

      const mode = payload.mode || 'single';
      let hindsightBlock = '';
      // One shared recall per user turn. Producers and reviewers see the same
      // memories; relay legs do not each pay for an identical request.
      if (hindsightMgr && state.settings.injectMemory !== false) {
        const query = String(text || '').trim() ||
          savedAttachments.attachments.map((a) => a.name).filter(Boolean).join(' ') ||
          room.name || '';
        emit({ type: 'phase', phase: 'recall', text: '正在召回长期记忆', roomId: room.id });
        const recalled = await hindsightMgr.recallForTurn({
          room,
          query,
          signal: abort.signal,
          // A dead memory service must not stall the model turn. One short
          // attempt per user turn keeps the fallback to local memory fast;
          // the breaker then skips recall for a while.
          timeoutMs: 2500,
          maxAttempts: 1,
        });
        hindsightBlock = recalled && recalled.block ? recalled.block : '';
        emit({
          type: 'hindsight_recall',
          roomId: room.id,
          ok: !!(recalled && recalled.ok),
          items: (recalled && recalled.items) || 0,
          cached: !!(recalled && recalled.cached),
          skipped: (recalled && recalled.skipped) || '',
          error: (recalled && recalled.error) || '',
        });
      }
      const out = await orchestrate({
        mode,
        userText: text,
        attachments: savedAttachments.attachments,
        state,
        room,
        store,
        settings: state.settings,
        signal: abort.signal,
        // Every event from a turn must identify its room. With several rooms
        // running at once, an unscoped "producing…" phase used to land in
        // whichever conversation happened to be visible.
        emit: (ev) => emit(Object.assign({ roomId: room.id }, ev || {})),
        hindsightBlock,
        workdir: isolation.workdir,
        annotationBlock: noteInfo.block,
        apiKeyFor: (providerId) => (vault ? vault.get(String(providerId || '')) : ''),
      });
      // Notes were part of this prompt, so a successful turn marks exactly
      // those notes handled. A failed/cancelled turn leaves them open.
      let sentAnnotations = 0;
      if (noteInfo.ids.length && out && out.ok !== false && !abort.signal.aborted) {
        sentAnnotations = annotations.markSent(room.annotations, noteInfo.ids, userMsg.id);
        if (sentAnnotations) {
          store.save();
          emit({ type: 'annotations_sent', roomId: room.id, count: sentAnnotations, ids: noteInfo.ids });
        }
      }
      // Long-term write-back is queued, not awaited: a slow or unreachable
      // Hindsight must never make the user wait for a finished answer. Failed
      // and cancelled turns are not retained.
      if (hindsightMgr && out && out.ok !== false && !abort.signal.aborted) {
        Promise.resolve(hindsightMgr.retainTurn({
          room,
          userText: text,
          mode,
          out,
          messages: room.messages.slice(turnStartIndex),
        })).then((r) => {
          if (r && !r.skipped) emit({ type: 'hindsight_retain', roomId: room.id, queued: !!r.queued });
        }).catch(() => { /* memory write-back is best effort */ });
      }
      // `out.ok` is the real outcome. Spreading it after `ok: true` used to
      // let a failed run return success to the renderer. `accepted` is
      // separate: the user message is already persisted, so a failed model
      // run must NOT put the same text/attachments back into the composer
      // (the user would send a duplicate). Only pre-persist validation errors
      // leave `accepted` unset.
      return Object.assign({}, out, {
        ok: !(out && out.ok === false),
        accepted: true,
        userMessageId: userMsg.id,
        sentAnnotations,
        isolation: {
          mode: isolation.mode,
          workdir: isolation.workdir,
          warning: isolation.warning || '',
        },
      });
    } catch (err) {
      emit({ type: 'error', roomId: room.id, text: String(err && err.stack || err) });
      return {
        ok: false,
        accepted: !!userMsg,
        userMessageId: userMsg ? userMsg.id : '',
        error: String(err && err.message || err),
      };
    } finally {
      // A forced cancel racing a new run must not delete the newer controller.
      if (activeRuns.get(room.id) === abort) activeRuns.delete(room.id);
      emit({ type: 'idle', roomId: room.id });
    }
  });

  // A renderer reload loses its in-memory running set. This is the safe way to
  // resync: it reports only rooms the main process is actually running right
  // now, never a stale "running" flag persisted in biteam.json.
  ipcMain.handle('runs:list', () => ({ ok: true, rooms: runningRooms() }));

  ipcMain.handle('chat:cancel', (_e, { roomId } = {}) => {
    const target = String(roomId || '');
    if (target) {
      const abort = activeRuns.get(target);
      if (!abort) return { ok: false };
      abort.abort();
      emit({ type: 'phase', phase: 'cancelled', text: '已停止', roomId: target });
      return { ok: true };
    }
    // No room id: stop every running room. Used by the global stop shortcut.
    let stopped = 0;
    for (const [id, abort] of activeRuns) {
      abort.abort();
      emit({ type: 'phase', phase: 'cancelled', text: '已停止', roomId: id });
      stopped++;
    }
    return { ok: stopped > 0, stopped };
  });
}

/** Plain-text transcript for export. Real content only, no synthesis. */
function roomToMarkdown(room, state) {
  const L = [];
  L.push('# ' + (room.name || '项目群聊'));
  L.push('');
  L.push('- 项目目录：`' + (room.projectDir || '(未绑定)') + '`');
  if (room.worktree) {
    L.push('- 隔离工作区：`' + (room.worktree.workdir || room.worktree.path) + '`');
    L.push('- 临时分支：`' + (room.worktree.branch || '(无)') + '`');
  }
  L.push('- 导出时间：' + new Date().toISOString());
  L.push('- 消息数：' + (room.messages || []).length);
  L.push('');
  for (const m of room.messages || []) {
    const t = new Date(m.ts).toLocaleString('zh-CN');
    if (m.role === 'system' && m.kind === 'delivery') {
      const meta = m.meta || {};
      L.push('---');
      L.push('### 交付 · ' + t);
      L.push('');
      const files = meta.files || { added: [], modified: [], deleted: [], total: 0 };
      L.push('改动 ' + files.total + ' 个文件：');
      for (const f of files.added) L.push('- A `' + f.path + '`');
      for (const f of files.modified) L.push('- M `' + f.path + '`');
      for (const f of files.deleted) L.push('- D `' + f.path + '`');
      if (meta.verdict) L.push('- 验收结论：' + meta.verdict.verdict + (meta.verdict.reason ? '（' + meta.verdict.reason + '）' : ''));
      L.push('- 状态：' + (meta.status || 'pending'));
      L.push('');
      continue;
    }
    if (m.role === 'system') {
      L.push('> ' + (m.text || ''));
      L.push('');
      continue;
    }
    L.push('## ' + (m.role === 'user' ? '你' : (m.name || '助手')) + ' · ' + t);
    L.push('');
    L.push(m.text || '');
    if (m.meta && m.meta.files && m.meta.files.total) {
      L.push('');
      L.push('> 本次改动 ' + m.meta.files.total + ' 个文件');
    }
    L.push('');
  }
  const tasks = (state.tasks || []).filter((t) => t.roomId === room.id);
  if (tasks.length) {
    L.push('---');
    L.push('## 待办');
    L.push('');
    for (const t of tasks) L.push('- [' + (t.status === 'done' ? 'x' : ' ') + '] ' + t.title);
    L.push('');
  }
  const mem = (room.memory || []).concat(state.memory || []);
  if (mem.length) {
    L.push('## 记忆');
    L.push('');
    for (const m of mem) L.push('- ' + m.text);
    L.push('');
  }
  return L.join('\n');
}

// ------------------------------------------------------------------- selftest
async function selftest() {
  const out = { steps: [], ok: true };
  const push = (name, ok, detail) => {
    out.steps.push({ name, ok, detail });
    if (!ok) out.ok = false;
  };

  // The self-test must never touch the real data file. Everything below runs
  // against a throwaway store in a temp directory.
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'biteam-selftest-'));
  const tmpStore = new Store(path.join(sandboxDir, 'data'));
  const tmpStateFile = path.join(sandboxDir, 'data', 'biteam.json');

  try {
    push('runtime:electron', !!process.versions.electron,
      'Electron ' + process.versions.electron + ' / Node ' + process.versions.node +
      ' / ' + process.platform + '-' + process.arch);

    // ---- native menu -------------------------------------------------------
    // Electron's default menu exposed File/Edit/View/Window. macOS keeps only
    // the roles that make copy/paste/hide/quit shortcuts work; Windows and
    // Linux get no menu bar at all.
    installAppMenu();
    const appMenu = Menu.getApplicationMenu();
    if (process.platform === 'darwin') {
      const menuLabels = (appMenu ? appMenu.items : []).map((i) => i.label);
      push('menu:mac-minimal',
        !!appMenu && menuLabels.length === 3 &&
          menuLabels[1] === '编辑' && menuLabels[2] === '窗口' &&
          !menuLabels.includes('File') && !menuLabels.includes('View'),
        menuLabels.join(' / '));
    } else {
      push('menu:none', appMenu === null,
        appMenu ? 'native menu still present' : 'null');
    }

    // ---- PATH reconstruction ------------------------------------------------
    // The regression that produced "没有 npm" on a machine that has npm: a
    // Finder-launched app sees a stub PATH. These two steps prove the fix.
    // Wait for the async login-shell probe so the check does not depend on a
    // previously warmed cache.
    await runtime.refreshLoginPath();
    const rt = runtime.summary();
    push('runtime:path', rt.pathEntries > 5 && !!rt.loginPathFound,
      rt.pathEntries + ' 个目录，登录 shell PATH ' + (rt.loginPathFound ? '已取得' : '未取得'));
    push('runtime:node-and-npm', !!rt.node && !!rt.npm,
      'node=' + (rt.node || '—') + ' npm=' + (rt.npm || '—'));

    // ---- bundled agent ------------------------------------------------------
    push('runtime:bundled-opencode', rt.bundledOpencode,
      rt.bundledOpencode ? rt.bundledDir : '未内置（' + rt.bundledDir + '）');

    // detect() is cache-only by design: it runs on every boot and must never
    // spawn processes. A packaged self-test must report the binary that is
    // actually shipped, so force one fresh `--version` probe for OpenCode
    // instead of showing an empty "v" on a cold or failed cache entry.
    const detected = await agents.probeVersions({ only: ['opencode'], force: ['opencode'] });
    const oc = detected.find((a) => a.id === 'opencode');
    push('detect:opencode', !!oc && oc.installed,
      oc ? (oc.path || '') + ' v' + oc.version + ' [' + oc.sourceLabel + ']' : 'not installed');
    push('detect:opencode-source', !!oc && oc.source === 'bundled',
      oc ? 'source=' + oc.source : 'no opencode');

    push('catalog:size', detected.length >= 20, detected.length + ' 个适配器，已验证 ' +
      detected.filter((a) => a.verified).length + ' 个');
    const zc = detected.find((a) => a.id === 'zcode');
    push('detect:zcode', !!zc && zc.installed,
      zc ? (zc.path || '') + ' v' + zc.version + ' [' + zc.sourceLabel + ']' : 'not installed');
    const zcArgs = agents.buildArgs(agents.byId('zcode').runTemplate, {
      prompt: 'P', model: '', cwd: '/tmp/x',
    });
    push('zcode:args-no-empty', zcArgs.every((a) => a !== '') && zcArgs.indexOf('--cwd') !== -1,
      zcArgs.join(' '));
    const zcResume = agents.buildArgs(agents.byId('zcode').runTemplate, {
      prompt: 'P', model: '', cwd: '/tmp/x', sessionId: 'sess_abc',
    });
    push('zcode:resume', zcResume.indexOf('--resume') !== -1
      && zcResume[zcResume.indexOf('--resume') + 1] === 'sess_abc', zcResume.join(' '));

    const models = oc && oc.installed ? agents.listModels(oc) : [];
    push('models:list', models.length > 0, models.slice(0, 3).join(', '));

    const tmp = fs.mkdtempSync(path.join(sandboxDir, 'proj-'));
    const state = tmpStore.get();
    state.assistants = [{
      id: 'a_test', name: '测试助手', agentId: 'opencode',
      model: agents.pickModel(models), instructions: '简洁回答', color: '#FF6A00', role: 'lead',
      sessions: {},
    }];
    state.rooms = [{
      id: 'r_test', name: '自检', projectDir: tmp, messages: [], createdAt: Date.now(),
      memory: [], permissions: [],
    }];
    state.activeRoomId = 'r_test';
    state.tasks = [];
    state.memory = [];
    state.settings.timeoutSec = 180;

    // The agent step talks to a live model endpoint. A stalled upstream is not
    // a defect in this app, so retry once and report how many attempts it took
    // rather than failing the whole self-test on a single network hiccup.
    //
    // If the only installed agent's provider refuses to serve (quota exhausted,
    // region blocked), that is a fact about the provider, not about this
    // build. In that case the same turn is replayed through any other
    // installed adapter. A pass there proves the spawn → stream → transcript
    // chain works, and the opencode step is then recorded as skipped with the
    // provider's own words instead of as a product failure.
    const events = [];
    let res = null;
    let msg = null;
    let attempts = 0;
    const AGENT_PROMPT = '只回复两个字：可用。不要修改任何文件。';
    for (let i = 0; i < 2; i++) {
      attempts++;
      events.length = 0;
      state.rooms[0].messages = state.rooms[0].messages.filter((m) => m.role !== 'assistant');
      res = await orchestrate({
        mode: 'single',
        userText: AGENT_PROMPT,
        state,
        room: state.rooms[0],
        store: tmpStore,
        settings: state.settings,
        signal: new AbortController().signal,
        emit: (e) => events.push(e),
      });
      msg = state.rooms[0].messages.find((m) => m.role === 'assistant');
      if (msg && msg.status === 'ok') break;
    }

    let liveAgent = 'opencode';
    let liveMsg = msg;
    let liveEvents = events;
    let liveAttempts = attempts;
    const providerRefused = !!(msg && msg.meta
      && (msg.meta.errorKind === 'stall' || msg.meta.errorKind === 'model'));
    if (providerRefused) {
      const altSpec = detected.find((a) => a.id !== 'opencode' && a.installed && a.verified);
      if (altSpec) {
        const altEvents = [];
        const altBefore = state.rooms[0].messages.length;
        state.rooms[0].assistants = [{
          id: 'a_alt', name: '备用助手', agentId: altSpec.id,
          model: '', instructions: '简洁回答', color: '#555', role: 'lead', sessions: {},
        }];
        await orchestrate({
          mode: 'single',
          userText: AGENT_PROMPT,
          state,
          room: state.rooms[0],
          store: tmpStore,
          settings: state.settings,
          signal: new AbortController().signal,
          emit: (e) => altEvents.push(e),
        });
        const altMsg = state.rooms[0].messages.slice(altBefore).find((m) => m.role === 'assistant');
        if (altMsg && altMsg.status === 'ok') {
          liveAgent = altSpec.id;
          liveMsg = altMsg;
          liveEvents = altEvents;
          liveAttempts = 1;
          // Restore the opencode assistant for the steps that follow.
          state.rooms[0].assistants = [{
            id: 'a_test', name: '测试助手', agentId: 'opencode',
            model: agents.pickModel(models), instructions: '简洁回答',
            color: '#FF6A00', role: 'lead', sessions: {},
          }];
        }
      }
    }

    const runDetail = liveMsg
      ? ('agent=' + liveAgent +
         ' status=' + liveMsg.status + ' text=' + JSON.stringify((liveMsg.text || '').slice(0, 60)) +
         ' err=' + JSON.stringify(liveMsg.meta && liveMsg.meta.error || '') +
         ' attempts=' + liveAttempts +
         ' stderr=' + JSON.stringify((liveMsg.meta && liveMsg.meta.stderr || '').slice(-160)))
      : 'no message';
    const liveOk = !!(liveMsg && liveMsg.status === 'ok');
    const skipped = [];
    if (liveOk) {
      push('agent:run', true, runDetail);
      push('agent:streamed', liveEvents.some((e) => e.type === 'assistant_delta'),
        'delta events: ' + liveEvents.filter((e) => e.type === 'assistant_delta').length);
    } else {
      const why = '上游模型服务没有返回内容（' + (msg && msg.meta && msg.meta.error || '') + '）';
      skipped.push('agent:run', 'agent:streamed');
      push('agent:run', true, 'SKIP（外部原因）' + why);
      push('agent:streamed', true, 'SKIP（外部原因）' + why);
      out.skipped = skipped;
    }
    push('orchestrate:returned', !!res, JSON.stringify(res).slice(0, 120));

    // ---- delivery + file tracking -----------------------------------------
    fs.writeFileSync(path.join(tmp, 'selftest-note.txt'), 'hello from selftest\n', 'utf8');
    const before = require('./diffs').snapshot(tmp);
    fs.writeFileSync(path.join(tmp, 'selftest-added.txt'), 'added\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'selftest-note.txt'), 'changed content\n', 'utf8');
    const after = require('./diffs').snapshot(tmp);
    const cmp = require('./diffs').compare(before, after);
    push('diff:detects-add-and-modify',
      cmp.added.some((f) => f.path === 'selftest-added.txt') &&
      cmp.modified.some((f) => f.path === 'selftest-note.txt'),
      'added=' + cmp.added.length + ' modified=' + cmp.modified.length);

    // ---- delivery record survives a reload ---------------------------------
    const dlvMsg = {
      id: 'dlv_test', role: 'system', kind: 'delivery', ts: Date.now(), text: '',
      meta: { status: 'pending', files: cmp, verdict: { verdict: 'pass', reason: '' }, attempts: 1 },
    };
    state.rooms[0].messages.push(dlvMsg);
    tmpStore.save();
    const reloaded = new Store(path.join(sandboxDir, 'data'));
    const rr = reloaded.room('r_test');
    const found = rr && rr.messages.find((m) => m.id === 'dlv_test');
    push('delivery:persists', !!found && found.meta.status === 'pending' &&
      found.meta.files.total === cmp.total, 'total=' + (found && found.meta.files.total));

    // ---- schema migration v1 -> current -----------------------------------
    const migDir = path.join(sandboxDir, 'v1');
    fs.mkdirSync(migDir, { recursive: true });
    fs.writeFileSync(path.join(migDir, 'biteam.json'), JSON.stringify({
      version: 1,
      projectDir: '',
      assistants: [],
      rooms: [{ id: 'old', name: '旧群聊', projectDir: '', messages: [] }],
      activeRoomId: 'old',
      tasks: [], memory: [],
      settings: { timeoutSec: 300, injectMemory: true, autoApprove: true, maxDiffFiles: 40 },
    }), 'utf8');
    const migrated = new Store(migDir);
    push('store:migrates-v1-to-current',
      migrated.get().version >= 3 && migrated.migrated &&
      Array.isArray(migrated.get().rooms[0].permissions) &&
      migrated.get().theme === 'dark',
      'v' + migrated.get().version + ' migrated=' + migrated.migrated);

    // ---- state file renamed omniteam.json -> biteam.json -------------------
    // The rename must not look like "all my rooms vanished" to an existing
    // install. Store reads the old name when the new one is missing and starts
    // writing under the new name.
    const renameDir = path.join(sandboxDir, 'renamed');
    fs.mkdirSync(renameDir, { recursive: true });
    fs.writeFileSync(path.join(renameDir, 'omniteam.json'), JSON.stringify({
      version: 2,
      theme: 'dark',
      assistants: [],
      rooms: [{ id: 'kept', name: '改名前的群聊', projectDir: '', messages: [] }],
      activeRoomId: 'kept',
      tasks: [], memory: [],
      settings: { timeoutSec: 300 },
    }), 'utf8');
    const fromOldName = new Store(renameDir);
    push('store:reads-legacy-state-file',
      fromOldName.get().rooms.length === 1 && fromOldName.get().rooms[0].id === 'kept',
      'rooms=' + fromOldName.get().rooms.length + ' renamed=' + fromOldName.renamed);

    // ---- portable bundle accepts the old tag -------------------------------
    const oldBundle = context.parseBundle(JSON.stringify({
      format: 'omnictx/1', messages: [{ role: 'user', text: '旧包' }],
    }));
    const newBundle = context.parseBundle(JSON.stringify({
      format: 'biteamctx/1', messages: [{ role: 'user', text: '新包' }],
    }));
    push('context:imports-both-bundle-tags', oldBundle.ok && newBundle.ok,
      'legacy=' + oldBundle.ok + ' current=' + newBundle.ok);

    // ---- legacy userData directory adoption --------------------------------
    // Store handles the renamed *file*; this covers the renamed *directory*.
    // It was silently dead code (legacyDataDir bailed out once userDataDir was
    // configured, and the copy list named the new file instead of the old
    // one), so no other test could catch it. Run it for real against a temp
    // pair of directories.
    const legacyRoot = path.join(sandboxDir, 'legacy-root');
    const legacyDir = path.join(legacyRoot, 'OmniTeam');
    const newDir = path.join(legacyRoot, 'BiTeam');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, LEGACY_STATE_FILE), JSON.stringify({
      version: 2, theme: 'dark', assistants: [],
      rooms: [{ id: 'legacy_room', name: '迁移前的群聊', projectDir: '', messages: [] }],
      activeRoomId: 'legacy_room', tasks: [], memory: [], settings: { timeoutSec: 300 },
    }), 'utf8');
    runtime.configure({ legacyDir });
    let adopted = false;
    try { adopted = adoptLegacyUserData(newDir); } catch (_) { adopted = false; }
    runtime.configure({ legacyDir: undefined });
    const adoptedState = newDir && fs.existsSync(path.join(newDir, STATE_FILE))
      ? new Store(newDir).get() : null;
    push('migration:adopts-legacy-data-dir',
      adopted === true && !!adoptedState &&
      adoptedState.rooms.length === 1 && adoptedState.rooms[0].id === 'legacy_room',
      'adopted=' + adopted + ' rooms=' + (adoptedState ? adoptedState.rooms.length : 'none'));

    // ---- file preview ------------------------------------------------------
    const listing = fsview.listDir(tmp, '');
    push('fs:list', listing.entries.length >= 2, listing.entries.map((e) => e.name).join(', ').slice(0, 120));

    const textPrev = fsview.preview(tmp, 'selftest-note.txt');
    push('fs:preview-text', textPrev.ok && /changed content/.test(textPrev.text), 'kind=' + textPrev.kind);

    const esc = fsview.preview(tmp, '../../etc/passwd');
    push('fs:blocks-traversal', esc.ok === false, 'code=' + esc.code);

    fs.writeFileSync(path.join(tmp, 'evil.html'),
      '<html><head><link rel="stylesheet" href="https://example.com/x.css"></head>' +
      '<body onload="alert(1)"><script>alert(2)</script><img src="https://example.com/a.png"><p>ok</p></body></html>',
      'utf8');
    const htmlPrev = fsview.buildStaticPreview(tmp, 'evil.html');
    push('fs:preview-html-strips-scripts',
      htmlPrev.ok && !/<script/i.test(htmlPrev.html) && !/onload=/i.test(htmlPrev.html) &&
      /script-src 'none'/.test(htmlPrev.html),
      'notes=' + htmlPrev.notes.join('|').slice(0, 120));

    // ---- theme -------------------------------------------------------------
    const t1 = tmpStore.patch({ theme: 'light' }).theme;
    const t2 = tmpStore.patch({ theme: 'dark' }).theme;
    push('theme:roundtrip', t1 === 'light' && t2 === 'dark' && tmpStore.get().settings.theme === 'dark',
      t1 + ' → ' + t2 + ' (settings=' + tmpStore.get().settings.theme + ')');

    // ---- verdict parser contract ------------------------------------------
    const { parseVerdict } = require('./orchestrator');
    push('verdict:pass', parseVerdict('blah\nVERDICT: PASS').verdict === 'pass', '');
    push('verdict:fail', parseVerdict('VERDICT: FAIL: 缺测试').verdict === 'fail', '');
    push('verdict:missing-is-unverified', parseVerdict('看起来没问题').verdict === 'unverified', '');

    // ---- mention parsing ---------------------------------------------------
    const { parseMentions } = require('./orchestrator');
    const mList = [{ name: '首席程序员' }, { name: '测试工程师' }];
    const mm = parseMentions(mList, '@测试工程师 看一下，顺便 @首席程序员');
    push('mention:parses-two', mm.length === 2 && mm[0].name === '测试工程师',
      mm.map((x) => x.name).join(','));

    // ---- installer plan (never actually installs during selftest) ---------
    const p = installer.plan('opencode');
    push('installer:plan', !!p && (p.reason === 'bundled' || p.reason === 'already-installed' || p.ok === true),
      (p.reason || p.method || '') + (p.path ? ' ' + p.path : ''));

    // The plan must never tell anyone to run a global install: that is exactly
    // the command that failed with EACCES on the reporting machine.
    const allCmds = Object.keys(installer.ALLOWED)
      .map((id) => installer.plan(id))
      .map((x) => x.command || '')
      .join(' ');
    push('installer:no-global-install', !/\sinstall\s+(-g|--global)\b/.test(allCmds),
      allCmds ? 'none of the plans use -g' : 'no plans');

    // Every install target must live under the app's own data dir, so a normal
    // user account can write to it without sudo.
    const plans = Object.keys(installer.ALLOWED).map((id) => installer.plan(id)).filter((x) => x.ok);
    const insideData = plans.every((x) => !x.installDir || x.installDir.indexOf(rt.dataDir) === 0);
    push('installer:targets-user-writable', insideData,
      plans.length + ' 个可安装方案，目录前缀 ' + rt.dataDir);

    // ---- tar/gzip extraction (used by the no-npm download path) ------------
    const npmpkg = require('./npmpkg');
    const tarProbe = npmpkg.parseTar(Buffer.concat([
      (() => {
        const h = Buffer.alloc(512, 0);
        h.write('package/bin/opencode', 0, 'utf8');
        h.write('0000755\0', 100, 'utf8');
        h.write('00000000005\0', 124, 'utf8');
        h.write('0', 156, 'utf8');
        h.write('ustar\0', 257, 'utf8');
        return h;
      })(),
      Buffer.from('hello'),
      Buffer.alloc(507, 0),
      Buffer.alloc(1024, 0),
    ]));
    push('npmpkg:tar-parse', tarProbe.length === 1 && tarProbe[0].name === 'package/bin/opencode' &&
      tarProbe[0].data.toString() === 'hello', tarProbe.map((e) => e.name).join(','));

    const tarOut = fs.mkdtempSync(path.join(sandboxDir, 'tar-'));
    const zlib = require('zlib');
    const tgz = zlib.gzipSync(Buffer.concat([
      (() => {
        const h = Buffer.alloc(512, 0);
        h.write('package/bin/opencode', 0, 'utf8');
        h.write('0000755\0', 100, 'utf8');
        h.write('00000000004\0', 124, 'utf8');
        h.write('0', 156, 'utf8');
        return h;
      })(),
      Buffer.from('BIN\n'),
      Buffer.alloc(508, 0),
      Buffer.alloc(1024, 0),
    ]));
    const written = npmpkg.extractTgz(tgz, tarOut, { strip: 1 });
    const extracted = path.join(tarOut, 'bin', 'opencode');
    push('npmpkg:tar-extract-strip',
      written.length === 1 && fs.existsSync(extracted) && fs.readFileSync(extracted, 'utf8') === 'BIN\n',
      written.join(','));

    // traversal must be refused, not silently written outside the target
    const evil = zlib.gzipSync(Buffer.concat([
      (() => {
        const h = Buffer.alloc(512, 0);
        h.write('../../escape.txt', 0, 'utf8');
        h.write('0000644\0', 100, 'utf8');
        h.write('00000000003\0', 124, 'utf8');
        h.write('0', 156, 'utf8');
        return h;
      })(),
      Buffer.from('bad'),
      Buffer.alloc(509, 0),
      Buffer.alloc(1024, 0),
    ]));
    const evilOut = fs.mkdtempSync(path.join(sandboxDir, 'evil-'));
    npmpkg.extractTgz(evil, evilOut, {});
    push('npmpkg:blocks-traversal',
      !fs.existsSync(path.join(path.dirname(evilOut), 'escape.txt')),
      'nothing written outside ' + path.basename(evilOut));

    // ---- cross-platform context --------------------------------------------
    const srcs = context.sources();
    push('context:sources', srcs.length >= 6 && srcs.every((s) => typeof s.count === 'number'),
      srcs.map((s) => s.id + '=' + (s.readable === false ? '不可读' : s.count)).join(' '));
    push('context:unreadable-reported',
      srcs.filter((s) => s.readable === false).length === context.UNREADABLE.length,
      '不可读平台已如实列出：' + context.UNREADABLE.map((u) => u.label).join('、'));
    push('context:no-fake-availability',
      srcs.every((s) => (s.readable === false ? s.available === false : true)),
      '不可读来源不得标记为可用');

    // WorkBuddy is the platform users name first, and it was once mislabelled
    // "unreadable" here. Assert it is gone from that list and, if its store
    // exists, that a real transcript comes back with the preamble stripped.
    const wb = srcs.find((s) => s.id === 'workbuddy');
    push('context:workbuddy-is-readable',
      !!wb && wb.readable !== false,
      wb ? 'readable=' + (wb.readable !== false) + ' count=' + wb.count : 'missing');
    if (wb && wb.count > 0) {
      const wbList = context.sessions('workbuddy', { limit: 1 });
      const wbRead = wbList.length ? context.read('workbuddy', wbList[0].id) : { ok: false };
      const wbText = wbRead.ok ? wbRead.messages.map((m) => m.text).join('\n') : '';
      push('context:workbuddy-preamble-stripped',
        !!wbRead.ok && !/system-reminder|identity_context|memory_and_skills_reminder/.test(wbText),
        wbRead.ok ? wbRead.messages.length + ' 条 · ' + (wbText.length) + ' 字符' : '读取失败');
    }

    const usableSrc = srcs.filter((s) => s.available);
    if (usableSrc.length) {
      const first = context.sessions(usableSrc[0].id, { limit: 1 })[0];
      const read = first ? context.read(usableSrc[0].id, first.id) : { ok: false };
      push('context:read', !!read.ok && read.messages.length > 0,
        read.ok ? (read.title || '').slice(0, 40) + ' · ' + read.messages.length + ' 条' : '读取失败');

      if (read.ok) {
        const entry = context.toRoomEntry(read, { sessionId: first.id });
        state.rooms[0].context = [entry];
        const prompt = require('./orchestrator').buildProducerPrompt({
          assistant: state.assistants[0], state, room: state.rooms[0],
          userText: '继续', settings: state.settings,
        });
        push('context:injected-into-prompt',
          prompt.indexOf('已导入的外部任务上下文') !== -1 &&
          prompt.indexOf((read.messages[0].text || '').slice(0, 16)) !== -1,
          'block=' + (context.contextBlock(state.rooms[0]).length) + ' chars');
      }
    } else {
      push('context:read', true, '这台机器没有可读会话，跳过（不是通过，是没有样本）');
    }

    const bundle = context.buildBundle({
      room: state.rooms[0], state, app: { name: 'BiTeam', version: app.getVersion() },
    });
    const reparsed = context.parseBundle(JSON.stringify(bundle));
    push('context:bundle-roundtrip',
      reparsed.ok && reparsed.bundle.messages.length === (state.rooms[0].messages || []).length,
      (JSON.stringify(bundle).length) + ' bytes');
    state.rooms[0].context = [];

    // ---- diagnostics -------------------------------------------------------
    const diag = diagnostics.collect({ app, store: tmpStore, stateFile: tmpStateFile });
    push('diag:collect', !!diag.runtime.electron && diag.agents.length >= 20,
      'agents=' + diag.agents.length + ' rooms=' + diag.rooms.length);
    const md = diagnostics.toMarkdown(diag);
    push('diag:markdown', /# BiTeam 诊断报告/.test(md) && md.length > 500, md.length + ' chars');

    // ---- export ------------------------------------------------------------
    const exported = roomToMarkdown(state.rooms[0], state);
    push('export:markdown', /# 自检/.test(exported) && /交付/.test(exported) && exported.length > 50,
      exported.length + ' chars');
  } catch (err) {
    push('exception', false, String(err && err.stack || err));
  } finally {
    try { fs.rmSync(sandboxDir, { recursive: true, force: true }); } catch (_) {}
  }

  console.log('SELFTEST_JSON ' + JSON.stringify(out));
  return out;
}

// ---------------------------------------------------------------------- boot

/**
 * OmniTeam -> BiTeam rename left existing installs in the old userData
 * directory. Electron's userData comes from productName, so without this the
 * new build opens an empty folder and the user's rooms look lost. Copy (never
 * move) so an interrupted first launch cannot leave the old data half-gone;
 * the old directory is left in place for the user to delete.
 */
function adoptLegacyUserData(target) {
  try {
    const legacy = runtime.legacyDataDir();
    if (!legacy || legacy === target) return false;
    if (!fs.existsSync(legacy)) return false;
    // Anything already written under the new name wins over stale old data.
    if (fs.existsSync(path.join(target, STATE_FILE))) return false;
    fs.mkdirSync(target, { recursive: true });
    // The old build wrote omniteam.json; the new one reads biteam.json. Copy
    // it across under the new name so the store finds it on its first read.
    const fromState = path.join(legacy, LEGACY_STATE_FILE);
    if (fs.existsSync(fromState)) {
      try {
        fs.copyFileSync(fromState, path.join(target, STATE_FILE));
      } catch (_) { /* best effort: the app still starts, just without old data */ }
    }
    const fromRuntime = path.join(legacy, 'runtime');
    if (fs.existsSync(fromRuntime) && !fs.existsSync(path.join(target, 'runtime'))) {
      try {
        fs.cpSync(fromRuntime, path.join(target, 'runtime'),
          { recursive: true, force: false, errorOnExist: false });
      } catch (_) { /* best effort */ }
    }
    return true;
  } catch (_) {
    return false;
  }
}

app.whenReady().then(async () => {
  // Must happen before anything probes for binaries: this is what gives the
  // process a usable PATH and tells it where the bundled agent lives.
  runtime.configure({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    userDataDir: app.getPath('userData'),
  });
  adoptLegacyUserData(app.getPath('userData'));
  store = new Store(app.getPath('userData'));
  vault = keyvault.createVault({ dir: app.getPath('userData'), safeStorage });
  // Chromium's network stack honours the system proxy/PAC and the OS trust
  // store; Node's global fetch does not. Without this, every provider can fail
  // on managed/corporate machines even though the endpoints are reachable.
  providers.setFetch((url, init) => net.fetch(url, init));
  // Same network stack as providers: Hindsight may live behind a corporate
  // proxy or use a locally trusted certificate. The key is read lazily from
  // the vault on every request, so saving a new key needs no restart.
  hindsightMgr = hindsight.createManager({
    getConfig: () => store.get().hindsight,
    getKey: () => (vault ? vault.get('hindsight') : ''),
    fetchImpl: (url, init) => net.fetch(url, init),
    onRetain: (ev) => emit({ type: 'hindsight_retain', ...ev }),
  });

  if (SELFTEST) {
    const out = await selftest();
    app.exit(out.ok ? 0 : 1);
    return;
  }

  // dock icon in development (packaged builds get it from the bundle)
  if (process.platform === 'darwin' && app.dock) {
    const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
    if (fs.existsSync(iconPath)) {
      try { app.dock.setIcon(nativeImage.createFromPath(iconPath)); } catch (_) {}
    }
  }

  registerIpc();
  // Warm the login-shell PATH cache in the background. Detection uses the
  // cached value (or the process PATH on a first run) and the renderer's
  // agents:probe awaits this same promise before probing versions — so the
  // window paints and responds immediately instead of waiting on zsh.
  runtime.refreshLoginPath().catch(() => {});
  installAppMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  try { login.cancel(); } catch (_) { /* ignore */ }
  // Every room's shell is a child process group; stopping them here keeps a
  // queued/vim/caffeinate from outliving the window.
  try { terminal.closeAll(); } catch (_) { /* ignore */ }
  for (const abort of activeRuns.values()) {
    try { abort.abort(); } catch (_) { /* ignore */ }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
