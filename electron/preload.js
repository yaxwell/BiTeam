'use strict';
/**
 * Secure bridge between the renderer and the main process.
 * The renderer never gets `require`, `fs`, or `child_process` — only this API.
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('api', {
  info: () => invoke('app:info'),

  // agents
  detect: () => invoke('agents:detect'),
  probe: () => invoke('agents:probe'),
  models: (agentId) => invoke('agents:models', { agentId }),
  installable: () => invoke('agents:installable'),
  planInstall: (agentId) => invoke('agents:plan-install', { agentId }),
  install: (agentId) => invoke('agents:install', { agentId }),
  cancelInstall: () => invoke('agents:install-cancel'),
  loginInfo: (agentId) => invoke('agents:login-info', { agentId }),
  login: (agentId, methodId) => invoke('agents:login', { agentId, methodId }),
  cancelLogin: (agentId) => invoke('agents:login-cancel', { agentId }),
  openLoginUrl: (url) => invoke('agents:login-open-url', { url }),

  // state
  loadState: () => invoke('state:load'),
  saveState: (patch) => invoke('state:save', patch),
  // Registered only when the app is launched with --uitest=...; used by the UI
  // test to seed sessions/messages that a real user creates by running a turn.
  testSeedState: (patch) => invoke('test:seed-state', patch),
  testSetRunning: (payload) => invoke('test:set-running', payload),
  testEmitEvent: (ev) => invoke('test:emit-event', ev),
  setTheme: (theme) => invoke('theme:set', { theme }),

  // rooms
  createRoom: (payload) => invoke('room:create', payload),
  updateRoom: (payload) => invoke('room:update', payload),
  deleteRoom: (id) => invoke('room:delete', { id }),
  switchRoom: (id) => invoke('room:switch', { id }),
  selectRoomTarget: (payload) => invoke('room:select', payload),
  clearRoom: (payload) => invoke('room:clear', payload),
  resetSessions: (id) => invoke('room:reset-sessions', { id }),
  exportRoom: (id) => invoke('room:export', { id }),

  // model providers (API keys go in, never come back)
  providerPresets: () => invoke('providers:presets'),
  providers: () => invoke('providers:list'),
  providerSave: (payload) => invoke('providers:save', payload),
  providerDelete: (id) => invoke('providers:delete', { id }),
  providerModels: (payload) => invoke('providers:models', payload),
  providerTest: (payload) => invoke('providers:test', payload),

  // assistants
  saveAssistant: (assistant) => invoke('assistant:save', { assistant }),
  removeAssistant: (id) => invoke('assistant:remove', { id }),

  // chat
  send: (payload) => invoke('chat:send', payload),
  // No roomId stops every running room (global shortcut). A room id stops only
  // that conversation, which is what the per-room stop button uses.
  cancel: (roomId) => invoke('chat:cancel', roomId ? { roomId } : {}),

  // Rooms that are genuinely running in the main process (not just a stale
  // message status). Used after a renderer reload to restore per-room spinners.
  runningRooms: () => invoke('runs:list'),

  // tasks
  taskAdd: (payload) => invoke('task:add', payload),
  taskUpdate: (payload) => invoke('task:update', payload),
  taskRemove: (payload) => invoke('task:remove', payload),

  // memory
  memoryAdd: (payload) => invoke('memory:add', payload),
  memoryUpdate: (payload) => invoke('memory:update', payload),
  memoryRemove: (payload) => invoke('memory:remove', payload),
  memoryPreview: (payload) => invoke('memory:preview', payload),

  // files
  listDir: (payload) => invoke('file:list', payload),
  previewFile: (payload) => invoke('file:preview', payload),
  absolutePath: (payload) => invoke('file:absolute', payload),

  // isolated Git worktree (one per room, never the user's checkout)
  worktreeGet: (roomId) => invoke('worktree:get', { roomId }),
  worktreeCreate: (roomId) => invoke('worktree:create', { roomId }),
  worktreeDiff: (roomId) => invoke('worktree:diff', { roomId }),
  worktreeApply: (roomId) => invoke('worktree:apply', { roomId }),
  worktreeRemove: (roomId) => invoke('worktree:remove', { roomId }),

  // line annotations on a changed line
  annotationAdd: (payload) => invoke('annotation:add', payload),
  annotationUpdate: (payload) => invoke('annotation:update', payload),
  annotationRemove: (payload) => invoke('annotation:remove', payload),

  // per-room persistent terminal (chat <-> terminal, same context)
  terminalOpen: (roomId) => invoke('terminal:open', { roomId }),
  terminalState: (roomId) => invoke('terminal:state', { roomId }),
  terminalInput: (roomId, data) => invoke('terminal:input', { roomId, data }),
  terminalInterrupt: (roomId) => invoke('terminal:interrupt', { roomId }),
  terminalClear: (roomId) => invoke('terminal:clear', { roomId }),
  terminalRestart: (roomId) => invoke('terminal:restart', { roomId }),
  terminalClose: (roomId) => invoke('terminal:close', { roomId }),

  // delivery
  setDeliveryStatus: (payload) => invoke('delivery:status', payload),

  // cross-platform context
  ctxSources: () => invoke('ctx:sources'),
  ctxSessions: (payload) => invoke('ctx:sessions', payload),
  ctxImport: (payload) => invoke('ctx:import', payload),
  // Every context write names its room explicitly. Relying on the main
  // process's idea of the "active room" let a slow dialog import into the
  // wrong conversation after a room switch.
  ctxImportFile: (roomId) => invoke('ctx:import-file', { roomId }),
  ctxExport: (roomId) => invoke('ctx:export', { roomId }),
  // ctxRemove carries the room explicitly: relying on the "active room" made a
  // fast room switch delete the entry from the wrong conversation.
  ctxRemove: (roomId, id) => invoke('ctx:remove', { roomId, id }),

  // long-term memory (Hindsight). The key never travels back through this API.
  hindsightGet: () => invoke('hindsight:get'),
  hindsightSave: (payload) => invoke('hindsight:save', payload),
  hindsightTest: (payload) => invoke('hindsight:test', payload),
  hindsightRecall: (payload) => invoke('hindsight:recall', payload),
  hindsightReflect: (payload) => invoke('hindsight:reflect', payload),
  hindsightStats: (payload) => invoke('hindsight:stats', payload),

  // diagnostics
  diagnostics: () => invoke('diag:collect'),
  copyDiagnostics: () => invoke('diag:copy'),
  saveDiagnostics: () => invoke('diag:save'),

  // shell
  pickProject: () => invoke('project:pick'),
  openPath: (p) => invoke('shell:openPath', { path: p }),
  revealPath: (p) => invoke('shell:reveal', { path: p }),
  copyText: (text) => invoke('clipboard:write', { text }),

  onEvent: (handler) => {
    const listener = (_e, ev) => handler(ev);
    ipcRenderer.on('chat:event', listener);
    return () => ipcRenderer.removeListener('chat:event', listener);
  },
  onLoginEvent: (handler) => {
    const listener = (_e, ev) => handler(ev);
    ipcRenderer.on('login:event', listener);
    return () => ipcRenderer.removeListener('login:event', listener);
  },
});
