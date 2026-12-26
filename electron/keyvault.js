'use strict';
/**
 * API keys live here, not in biteam.json.
 *
 * The renderer never receives a saved key. It sends a new key once over IPC
 * when the user saves a provider; from then on the main process is the only
 * place that can read it, and only when it is about to make an HTTP request.
 *
 * Encryption uses Electron's safeStorage (macOS Keychain / Windows DPAPI /
 * libsecret on Linux). If the OS store is unavailable, the fallback is a
 * 0600 file containing base64 — which is obfuscation, not encryption. The app
 * says so in Settings instead of pretending the key is protected.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_KEY_BYTES = 8192;

function atomicWrite(file, text) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (_) { /* Windows may ignore mode */ }
  fs.renameSync(tmp, file);
}

function createVault({ dir, safeStorage, file = 'secrets.json' } = {}) {
  if (!dir) throw new Error('keyvault: dir is required');
  const filePath = path.join(dir, file);
  let data = { version: 1, providers: {} };
  let loadError = '';

  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = raw.trim() ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        data = {
          version: 1,
          providers: parsed.providers && typeof parsed.providers === 'object' ? parsed.providers : {},
        };
      }
    }
  } catch (err) {
    // Keep a copy for diagnosis, then start empty. Never crash the app because
    // one secret file is unreadable.
    loadError = String(err && err.message || err);
    try {
      if (fs.existsSync(filePath)) {
        fs.copyFileSync(filePath, filePath + '.corrupt-' + Date.now());
      }
    } catch (_) { /* best effort */ }
  }

  function encryptionAvailable() {
    try {
      return !!(safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable());
    } catch (_) {
      return false;
    }
  }

  function persist() {
    fs.mkdirSync(dir, { recursive: true });
    const text = JSON.stringify(data, null, 2);
    atomicWrite(filePath, text);
    try { fs.chmodSync(filePath, 0o600); } catch (_) { /* Windows */ }
  }

  function set(id, key) {
    const value = String(key == null ? '' : key);
    if (!id) throw new Error('缺少接入 ID');
    if (!value) throw new Error('API Key 不能为空');
    if (Buffer.byteLength(value, 'utf8') > MAX_KEY_BYTES) throw new Error('API Key 过长');
    if (value.indexOf('\u0000') !== -1) throw new Error('API Key 含有非法字符');

    let entry;
    if (encryptionAvailable()) {
      const cipher = safeStorage.encryptString(value);
      if (!Buffer.isBuffer(cipher) || !cipher.length) throw new Error('系统密钥库加密失败');
      entry = { enc: 'safeStorage', v: cipher.toString('base64') };
    } else {
      entry = { enc: 'plain', v: Buffer.from(value, 'utf8').toString('base64') };
    }
    data.providers[id] = entry;
    persist();
    return { encrypted: entry.enc === 'safeStorage' };
  }

  function get(id) {
    const entry = data.providers[id];
    if (!entry || typeof entry.v !== 'string') return '';
    try {
      const buf = Buffer.from(entry.v, 'base64');
      if (entry.enc === 'safeStorage') {
        if (!safeStorage || !safeStorage.decryptString) return '';
        return String(safeStorage.decryptString(buf) || '');
      }
      if (entry.enc === 'plain') return buf.toString('utf8');
    } catch (_) {
      // The OS keychain may have been reset or the profile copied to another
      // machine. Treat the key as missing; the user can enter it again.
      return '';
    }
    return '';
  }

  function info(id) {
    const entry = data.providers[id];
    if (!entry) return { has: false, encrypted: false, mode: 'none' };
    const value = get(id);
    return {
      has: !!value,
      encrypted: entry.enc === 'safeStorage',
      mode: entry.enc === 'safeStorage' ? 'safeStorage' : 'plain',
    };
  }

  function remove(id) {
    if (!data.providers[id]) return false;
    delete data.providers[id];
    persist();
    return true;
  }

  function status() {
    const available = encryptionAvailable();
    return {
      encryptionAvailable: available,
      mode: available ? 'safeStorage' : 'plaintext-fallback',
      file: filePath,
      stored: Object.keys(data.providers).length,
      loadError,
    };
  }

  return { get, set, remove, info, has: (id) => info(id).has, status, file: filePath };
}

/** Random, non-guessable provider id. */
function newProviderId() {
  return 'prov_' + crypto.randomBytes(6).toString('hex');
}

module.exports = { createVault, newProviderId, MAX_KEY_BYTES };
