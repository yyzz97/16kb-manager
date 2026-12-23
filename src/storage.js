import { STORAGE_PREFIX, MAX_SNAPSHOTS } from './constants.js';
import { utf8Bytes, isPlainObject } from './analyzer.js';

function getStorage(storage) {
  return storage ?? globalThis.localStorage;
}

function safeRoomKey(roomId) {
  return encodeURIComponent(String(roomId || 'default'));
}

function lockStorageKey(roomId, scope) {
  return `${STORAGE_PREFIX}:locks:${safeRoomKey(roomId)}:${scope}`;
}

function retiredStorageKey(roomId) {
  return `${STORAGE_PREFIX}:retired:${safeRoomKey(roomId)}`;
}

function snapshotStorageKey(roomId) {
  return `${STORAGE_PREFIX}:snapshots:${safeRoomKey(roomId)}`;
}

export function readRetiredNamespaces(roomId, storage) {
  try {
    const raw = getStorage(storage).getItem(retiredStorageKey(roomId));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter(item => typeof item === 'string' && item.length > 0));
  } catch {
    return new Set();
  }
}

export function writeRetiredNamespaces(roomId, namespaces, storage) {
  const list = [...new Set(Array.from(namespaces || []).filter(n => typeof n === 'string' && n.length > 0))].sort();
  try {
    getStorage(storage).setItem(retiredStorageKey(roomId), JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
  return new Set(list);
}

export function toggleRetiredNamespace(roomId, namespace, storage) {
  const next = readRetiredNamespaces(roomId, storage);
  if (next.has(namespace)) next.delete(namespace);
  else next.add(namespace);
  return writeRetiredNamespaces(roomId, next, storage);
}

export function readProtectedKeys(roomId, scope, storage) {
  try {
    const raw = getStorage(storage).getItem(lockStorageKey(roomId, scope));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter(item => typeof item === 'string' && item.length > 0));
  } catch {
    return new Set();
  }
}

export function writeProtectedKeys(roomId, scope, keys, storage) {
  const list = [...new Set(Array.from(keys || []).filter(k => typeof k === 'string' && k.length > 0))].sort();
  try {
    getStorage(storage).setItem(lockStorageKey(roomId, scope), JSON.stringify(list));
  } catch {
    // Ignore storage quota errors for lock list
  }
  return new Set(list);
}

export function toggleProtectedKey(roomId, scope, key, storage) {
  const next = readProtectedKeys(roomId, scope, storage);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return writeProtectedKeys(roomId, scope, next, storage);
}

export function listSnapshots(roomId, storage) {
  try {
    const raw = getStorage(storage).getItem(snapshotStorageKey(roomId));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(s => s && typeof s.id === 'string' && isPlainObject(s.data));
  } catch {
    return [];
  }
}

function persistSnapshots(roomId, snapshots, storage) {
  const store = getStorage(storage);
  const key = snapshotStorageKey(roomId);
  let trimmed = snapshots.slice(0, MAX_SNAPSHOTS);
  while (trimmed.length > 0) {
    try {
      store.setItem(key, JSON.stringify(trimmed));
      return trimmed;
    } catch {
      trimmed = trimmed.slice(0, trimmed.length - 1);
    }
  }
  try {
    store.setItem(key, '[]');
  } catch {
    // Give up gracefully
  }
  return [];
}

export function saveSnapshot(roomId, { scope, label, data }, storage) {
  const safeData = isPlainObject(data) ? JSON.parse(JSON.stringify(data)) : {};
  const snapshot = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    scope,
    label: typeof label === 'string' && label.trim() ? label.trim() : '自动备份',
    byteSize: utf8Bytes(safeData),
    keyCount: Object.keys(safeData).length,
    data: safeData,
  };
  const existing = listSnapshots(roomId, storage);
  const next = [snapshot, ...existing];
  persistSnapshots(roomId, next, storage);
  return snapshot;
}

export function deleteSnapshot(roomId, snapshotId, storage) {
  const next = listSnapshots(roomId, storage).filter(s => s.id !== snapshotId);
  return persistSnapshots(roomId, next, storage);
}

export function clearSnapshots(roomId, storage) {
  return persistSnapshots(roomId, [], storage);
}

export function buildExportPayload({ scope, roomId, data }) {
  return {
    format: '16kb-manager-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    roomId: roomId || '',
    scope,
    byteSize: utf8Bytes(data),
    data: isPlainObject(data) ? data : {},
  };
}

export function parseImportPayload(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('JSON 格式无效，无法解析备份文件。');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('备份内容必须是 JSON 对象。');
  }
  if (parsed.format === '16kb-manager-backup' && isPlainObject(parsed.data)) {
    return {
      scope: ['scene', 'room', 'items'].includes(parsed.scope) ? parsed.scope : null,
      data: parsed.data,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
    };
  }
  // Also accept raw metadata JSON object directly!
  return {
    scope: null,
    data: parsed,
    exportedAt: null,
  };
}
