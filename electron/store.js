'use strict';
/**
 * Single-file JSON store in the OS user-data directory.
 * Atomic writes (tmp + rename) so a crash mid-save cannot corrupt state.
 * No native modules, no database — keeps packaging dependency-free.
 *
 * Schema v2 adds: theme, per-room memory, permission log, delivery status.
 * v1 files are migrated in place on load; nothing is dropped.
 *
 * The app was renamed OmniTeam -> BiTeam. The state file is still read from
 * `omniteam.json` when `biteam.json` is absent, so an existing install keeps
 * its rooms instead of silently starting empty.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const providers = require('./providers');
const memory = require('./memory');
const hindsight = require('./hindsight');
const annotations = require('./annotations');

const SCHEMA_VERSION = 5;
const MAX_PERMISSION_ENTRIES = 500;
const STATE_FILE = 'biteam.json';
const LEGACY_STATE_FILE = 'omniteam.json';

const DEFAULT_SETTINGS = {
  timeoutSec: 300,
  injectMemory: true,
  autoApprove: true,
  maxDiffFiles: 40,
  foldFilesAt: 5,
  theme: 'dark',
  // Structured memory: even with hundreds of notes, only the relevant ones and
  // only this many characters reach a prompt.
  memoryBudget: 6000,
  memoryMaxItems: 12,
  memoryCandidates: true,
  // Automatically give every project room a throwaway Git worktree, so two
  // rooms can run agents in parallel without writing over each other.
  worktreeIsolation: true,
};

function emptyState() {
  return {
    version: SCHEMA_VERSION,
    theme: 'dark',
    assistants: [],
    providers: [],
    rooms: [],
    activeRoomId: null,
    tasks: [],
    memory: [],
    // Hindsight connection config. The API key is NOT here: it lives in the
    // encrypted vault under the reserved id `hindsight`.
    hindsight: hindsight.normalizeConfig(hindsight.DEFAULT_CONFIG),
    settings: Object.assign({}, DEFAULT_SETTINGS),
  };
}

/**
 * Provider records are configuration, not secrets. Even so, strip every
 * unknown field on the way in: a hand-edited biteam.json (or an old beta)
 * must never be able to smuggle an API key into the state file, because the
 * whole state is sent to the renderer.
 */
function sanitizeProviders(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const p = providers.normalizeProvider(raw);
    if (!p.id) p.id = 'prov_' + crypto.randomBytes(6).toString('hex');
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
    if (out.length >= 100) break;
  }
  return out;
}

function str(v, n) {
  return typeof v === 'string' ? v.slice(0, n) : '';
}

/**
 * Worktree metadata is a path into BiTeam's own userData root plus the branch
 * it created. Unknown fields are dropped on every load so a hand-edited state
 * file cannot smuggle anything into the renderer.
 */
function normalizeWorktree(w) {
  if (!w || typeof w !== 'object') return null;
  const wtPath = str(w.path, 4096);
  const workdir = str(w.workdir, 4096);
  if (!wtPath || !workdir) return null;
  return {
    path: wtPath,
    workdir,
    repoRoot: str(w.repoRoot, 4096),
    projectDir: str(w.projectDir, 4096),
    branch: str(w.branch, 200),
    base: str(w.base, 80),
    head: str(w.head, 80),
    dirtyTracked: !!w.dirtyTracked,
    untracked: Math.max(0, Math.min(1000000, Math.floor(Number(w.untracked) || 0))),
    warning: str(w.warning, 1000),
    createdAt: Number(w.createdAt) || 0,
  };
}

function normalizeRoom(r) {
  const room = Object.assign({}, r);
  if (!room.id) room.id = 'room_' + crypto.randomBytes(5).toString('hex');
  if (!room.name) room.name = '项目群聊';
  if (typeof room.projectDir !== 'string') room.projectDir = '';
  if (!Array.isArray(room.messages)) room.messages = [];
  // Memory items used to be plain strings / {id,text}. Normalise on every load
  // so old files keep working and new fields survive a round-trip.
  room.memory = memory.normalizeMemoryList(room.memory, 'room');
  if (!Array.isArray(room.permissions)) room.permissions = [];
  if (!Array.isArray(room.context)) room.context = [];
  // Explicit bank binding travels with an exported bundle, so two machines
  // pointed at the same Hindsight read the same project history. Empty means
  // "derive from the configured prefix + room id".
  room.hindsightBank = hindsight.normalizeBankId(room.hindsightBank);
  // v5: isolated worktree, line annotations, and composer selection. They are
  // normalised here (not only in the IPC) so an old state file upgrades cleanly
  // and a corrupted entry cannot reach the renderer.
  room.worktree = normalizeWorktree(room.worktree);
  room.annotations = annotations.normalizeList(room.annotations);
  room.targetAssistantId = str(room.targetAssistantId, 120);
  const choices = {};
  if (room.modelChoices && typeof room.modelChoices === 'object') {
    for (const key of Object.keys(room.modelChoices).slice(0, 100)) {
      const value = str(room.modelChoices[key], 200);
      if (key && value) choices[str(key, 120)] = value;
    }
  }
  room.modelChoices = choices;
  if (!room.createdAt) room.createdAt = Date.now();
  return room;
}

class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, STATE_FILE);
    this.legacyFile = path.join(dir, LEGACY_STATE_FILE);
    this.state = emptyState();
    this.migrated = false;
    this.renamed = false;
    this._load();
  }

  _load() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      // Renamed app, same data. Read the old name if the new one is missing,
      // then write it back under the new name on the next save so the
      // migration happens exactly once.
      let source = this.file;
      if (!fs.existsSync(source) && fs.existsSync(this.legacyFile)) {
        source = this.legacyFile;
        this.migrated = true;
        this.renamed = true;
      }
      if (!fs.existsSync(source)) return;
      const raw = fs.readFileSync(source, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      this.state = Object.assign(emptyState(), parsed);
      this.state.settings = Object.assign({}, DEFAULT_SETTINGS, parsed.settings || {});

      if (!Array.isArray(this.state.assistants)) this.state.assistants = [];
      this.state.providers = sanitizeProviders(this.state.providers);
      if (!Array.isArray(this.state.rooms)) this.state.rooms = [];
      if (!Array.isArray(this.state.tasks)) this.state.tasks = [];
      this.state.memory = memory.normalizeMemoryList(this.state.memory, 'global');
      this.state.hindsight = hindsight.normalizeConfig(this.state.hindsight);
      this.state.rooms = this.state.rooms.map(normalizeRoom);

      // A run that was still `running` when the app exited cannot continue.
      // Mark it as interrupted instead of leaving a spinner that never stops.
      // The work did not complete, so this is reported as interrupted — not
      // as a success and not as a user-requested stop.
      let interrupted = 0;
      for (const room of this.state.rooms) {
        for (const msg of room.messages) {
          if (!msg || msg.status !== 'running') continue;
          msg.status = 'cancelled';
          msg.meta = Object.assign({}, msg.meta, {
            interrupted: true,
            error: (msg.meta && msg.meta.error) || '上次运行在应用退出时中断，结果未完成。',
          });
          interrupted++;
        }
      }
      this.recovered = interrupted;

      if (this.state.theme !== 'light') this.state.theme = 'dark';
      if (this.state.settings.theme !== 'light') this.state.settings.theme = 'dark';
      // Keep the two copies of the theme in sync after a migration.
      this.state.settings.theme = this.state.theme;

      const needsMigration = (parsed.version || 1) < SCHEMA_VERSION;
      if (needsMigration || interrupted) {
        this.state.version = SCHEMA_VERSION;
        this.migrated = this.migrated || needsMigration;
        this.save();
      }
    } catch (err) {
      // A corrupt file must not brick the app: keep a copy and start clean.
      try {
        if (fs.existsSync(this.file)) {
          fs.copyFileSync(this.file, this.file + '.corrupt-' + Date.now());
        }
      } catch (_) { /* best effort */ }
      this.state = emptyState();
    }
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.mkdirSync(this.dir, { recursive: true });
    // Last line of defence: even if some future caller assigns a raw provider
    // object (with apiKey in it) to state.providers, the disk file only ever
    // receives the sanitized shape. Keys belong in secrets.json.
    if (Array.isArray(this.state.providers)) {
      this.state.providers = sanitizeProviders(this.state.providers);
    }
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  get() {
    return this.state;
  }

  /** Shallow merge of top-level keys. Nested objects are replaced wholesale. */
  patch(patch) {
    if (!patch || typeof patch !== 'object') return this.state;
    for (const key of Object.keys(patch)) {
      if (key === 'version') continue;
      // Provider config only changes through the provider IPC, which can
      // validate it and keep the key out of this file. A renderer patch must
      // not be able to rewrite endpoints behind the main process's back.
      if (key === 'providers') continue;
      // Hindsight config changes through its own IPC. Allowing a renderer patch
      // here would let a compromised renderer point an already-saved Bearer key
      // at an attacker-controlled endpoint.
      if (key === 'hindsight') continue;
      if (key === 'settings') {
        this.state.settings = Object.assign({}, this.state.settings, patch.settings || {});
      } else {
        this.state[key] = patch[key];
      }
    }
    if (Array.isArray(this.state.rooms)) this.state.rooms = this.state.rooms.map(normalizeRoom);
    if (Array.isArray(this.state.memory)) {
      this.state.memory = memory.normalizeMemoryList(this.state.memory, 'global');
    }

    // The theme lives in two places for convenience. Whichever one the caller
    // touched wins, and the other is copied from it — never the reverse, or a
    // single-key patch would be silently reverted by the stale copy.
    const touchedTheme = Object.prototype.hasOwnProperty.call(patch, 'theme');
    const touchedSettingTheme = Object.prototype.hasOwnProperty.call(patch, 'settings')
      && patch.settings && patch.settings.theme !== undefined;
    if (touchedTheme) {
      this.state.theme = patch.theme === 'light' ? 'light' : 'dark';
      this.state.settings.theme = this.state.theme;
    } else if (touchedSettingTheme) {
      this.state.theme = patch.settings.theme === 'light' ? 'light' : 'dark';
      this.state.settings.theme = this.state.theme;
    } else if (this.state.settings.theme !== this.state.theme) {
      this.state.settings.theme = this.state.theme;
    }

    this.save();
    return this.state;
  }

  room(id) {
    return this.state.rooms.find((r) => r.id === id) || null;
  }

  activeRoom() {
    return this.room(this.state.activeRoomId) || this.state.rooms[0] || null;
  }

  createRoom({ name, projectDir, hindsightBank }) {
    const room = normalizeRoom({
      id: 'room_' + crypto.randomBytes(5).toString('hex'),
      name: name || '项目群聊',
      projectDir: projectDir || '',
      hindsightBank: hindsightBank || '',
      messages: [],
      createdAt: Date.now(),
    });
    this.state.rooms.push(room);
    this.state.activeRoomId = room.id;
    this.save();
    return room;
  }

  removeRoom(id) {
    const before = this.state.rooms.length;
    this.state.rooms = this.state.rooms.filter((r) => r.id !== id);
    this.state.tasks = this.state.tasks.filter((t) => t.roomId !== id);
    // Session ids are keyed by room. Deleting the room must delete its keys,
    // otherwise every assistant slowly accumulates dead entries.
    for (const a of this.state.assistants || []) {
      if (a.sessions && a.sessions[id]) delete a.sessions[id];
    }
    if (this.state.activeRoomId === id) {
      this.state.activeRoomId = this.state.rooms.length ? this.state.rooms[0].id : null;
    }
    this.save();
    return this.state.rooms.length !== before;
  }

  /** Append a permission-log entry, trimming the oldest beyond the cap. */
  logPermission(entry) {
    const room = this.room(entry.roomId) || this.activeRoom();
    if (!room) return null;
    const row = {
      id: 'perm_' + crypto.randomBytes(4).toString('hex'),
      ts: Date.now(),
      ...entry,
    };
    delete row.roomId;
    room.permissions.push(row);
    if (room.permissions.length > MAX_PERMISSION_ENTRIES) {
      room.permissions = room.permissions.slice(-MAX_PERMISSION_ENTRIES);
    }
    return row;
  }

  ensureRoom(name, projectDir) {
    let room = this.activeRoom();
    if (!room) {
      room = this.createRoom({ name: name || '项目群聊', projectDir });
    }
    return room;
  }
}

module.exports = {
  Store, emptyState, sanitizeProviders, SCHEMA_VERSION, DEFAULT_SETTINGS,
  MAX_PERMISSION_ENTRIES, STATE_FILE, LEGACY_STATE_FILE,
};
