import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readProtectedKeys,
  toggleProtectedKey,
  saveSnapshot,
  listSnapshots,
  deleteSnapshot,
  buildExportPayload,
  parseImportPayload,
} from '../src/storage.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

test('protected key locks persist per room and scope', () => {
  const store = createMemoryStorage();
  assert.equal(readProtectedKeys('room-1', 'scene', store).size, 0);
  toggleProtectedKey('room-1', 'scene', 'com.test/key', store);
  assert.equal(readProtectedKeys('room-1', 'scene', store).has('com.test/key'), true);
  assert.equal(readProtectedKeys('room-1', 'room', store).has('com.test/key'), false);
  toggleProtectedKey('room-1', 'scene', 'com.test/key', store);
  assert.equal(readProtectedKeys('room-1', 'scene', store).size, 0);
});

test('snapshots save, list newest first, and delete cleanly', () => {
  const store = createMemoryStorage();
  const s1 = saveSnapshot('room-1', { scope: 'room', label: '第一次', data: { a: 1 } }, store);
  const s2 = saveSnapshot('room-1', { scope: 'scene', label: '第二次', data: { b: 2 } }, store);
  const list = listSnapshots('room-1', store);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, s2.id);
  assert.equal(list[1].id, s1.id);

  deleteSnapshot('room-1', s2.id, store);
  assert.equal(listSnapshots('room-1', store).length, 1);
});

test('export and import payload round-trip and raw JSON support', () => {
  const exported = buildExportPayload({ scope: 'room', roomId: 'r1', data: { 'x/y': { ok: true } } });
  const parsed = parseImportPayload(JSON.stringify(exported));
  assert.equal(parsed.scope, 'room');
  assert.deepEqual(parsed.data, { 'x/y': { ok: true } });

  const rawParsed = parseImportPayload(JSON.stringify({ 'custom/k': [1, 2, 3] }));
  assert.equal(rawParsed.scope, null);
  assert.deepEqual(rawParsed.data, { 'custom/k': [1, 2, 3] });

  assert.throws(() => parseImportPayload('not json'), /JSON 格式无效/);
  assert.throws(() => parseImportPayload('[1,2,3]'), /必须是 JSON 对象/);
});

test('falls back cleanly to memory storage when localStorage throws SecurityError (Edge strict mode)', () => {
  const blockedStore = {
    getItem() { const err = new Error('Access denied'); err.name = 'SecurityError'; throw err; },
    setItem() { const err = new Error('Access denied'); err.name = 'SecurityError'; throw err; },
  };
  const snap = saveSnapshot('edge-room', { scope: 'scene', label: '安全降级', data: { 'a/b': 1 } }, blockedStore);
  assert.ok(snap.id);
  const loaded = listSnapshots('edge-room', blockedStore);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].label, '安全降级');
  deleteSnapshot('edge-room', snap.id, blockedStore);
  assert.equal(listSnapshots('edge-room', blockedStore).length, 0);
});
