import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeMetadataCleanup,
  restoreMetadataFromSnapshot,
  executeItemsMetadataCleanup,
  restoreItemsFromSnapshot,
} from '../src/cleaner.js';
import { listSnapshots } from '../src/storage.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

function createMockObr({ role = 'GM', sceneMeta = {}, roomMeta = {}, items = [], writeBackKeys = [] } = {}) {
  const state = {
    role,
    sceneMeta: JSON.parse(JSON.stringify(sceneMeta)),
    roomMeta: JSON.parse(JSON.stringify(roomMeta)),
    items: JSON.parse(JSON.stringify(items)),
  };
  const applyUpdate = (target, update) => {
    for (const [k, v] of Object.entries(update)) {
      if (v === undefined) delete target[k];
      else target[k] = JSON.parse(JSON.stringify(v));
    }
    for (const wbKey of writeBackKeys) {
      if (wbKey in update && update[wbKey] === undefined) {
        target[wbKey] = 'rewritten-by-active-ext';
      }
    }
  };
  return {
    state,
    player: {
      async getRole() { return state.role; },
    },
    scene: {
      async getMetadata() { return JSON.parse(JSON.stringify(state.sceneMeta)); },
      async setMetadata(update) { applyUpdate(state.sceneMeta, update); },
      items: {
        async getItems(ids) {
          const src = Array.isArray(ids) ? state.items.filter(i => ids.includes(i.id)) : state.items;
          return JSON.parse(JSON.stringify(src));
        },
        async updateItems(ids, updater) {
          const subset = state.items.filter(i => ids.includes(i.id));
          updater(subset);
        },
      },
    },
    room: {
      async getMetadata() { return JSON.parse(JSON.stringify(state.roomMeta)); },
      async setMetadata(update) { applyUpdate(state.roomMeta, update); },
    },
  };
}

test('rejects cleanup when user is not GM', async () => {
  const obr = createMockObr({ role: 'PLAYER', roomMeta: { 'a/b': 1 } });
  const store = createMemoryStorage();
  await assert.rejects(
    executeMetadataCleanup(obr, { scope: 'room', deleteKeys: ['a/b'], roomId: 'r1', storage: store, waitMs: 0 }),
    /仅房主（GM）/,
  );
});

test('deletes keys, prunes subtrees, saves snapshot, detects write-backs, and restores cleanly', async () => {
  const obr = createMockObr({
    role: 'GM',
    roomMeta: {
      'dead.ext/old': 'x'.repeat(200),
      'sticky.ext/live': 'y'.repeat(100),
      'bag.ext/items': { keep: 'a', drop: 'z'.repeat(300) },
    },
    writeBackKeys: ['sticky.ext/live'],
  });
  const store = createMemoryStorage();

  const res = await executeMetadataCleanup(obr, {
    scope: 'room',
    deleteKeys: ['dead.ext/old', 'sticky.ext/live'],
    pruneMap: { 'bag.ext/items': ['drop'] },
    roomId: 'r1',
    storage: store,
    waitMs: 0,
  });

  assert.ok(res.snapshot);
  assert.equal(listSnapshots('r1', store).length, 1);
  assert.equal('dead.ext/old' in obr.state.roomMeta, false);
  assert.deepEqual(obr.state.roomMeta['bag.ext/items'], { keep: 'a' });
  assert.deepEqual(res.writtenBackKeys, ['sticky.ext/live']);

  // Single-key restore brings back only dead.ext/old
  await restoreMetadataFromSnapshot(obr, {
    scope: 'room',
    snapshotData: res.snapshot.data,
    keys: ['dead.ext/old'],
    roomId: 'r1',
    storage: store,
  });
  assert.equal(obr.state.roomMeta['dead.ext/old'], 'x'.repeat(200));
  assert.deepEqual(obr.state.roomMeta['bag.ext/items'], { keep: 'a' });
});

test('batch cleans item metadata by namespace and restores from snapshot', async () => {
  const obr = createMockObr({
    role: 'GM',
    items: [
      { id: 'i1', metadata: { 'old.ext/a': 1, 'keep.ext/hp': 10 } },
      { id: 'i2', metadata: { 'old.ext/b': 2, 'keep.ext/hp': 20 } },
    ],
  });
  const store = createMemoryStorage();

  const res = await executeItemsMetadataCleanup(obr, {
    namespace: 'old.ext',
    roomId: 'r1',
    storage: store,
  });
  assert.equal(res.affectedItemCount, 2);
  assert.equal(res.removedEntriesCount, 2);
  assert.deepEqual(obr.state.items[0].metadata, { 'keep.ext/hp': 10 });
  assert.deepEqual(obr.state.items[1].metadata, { 'keep.ext/hp': 20 });

  const restoreRes = await restoreItemsFromSnapshot(obr, { snapshotData: res.snapshot.data });
  assert.equal(restoreRes.restoredItemCount, 2);
  assert.equal(obr.state.items[0].metadata['old.ext/a'], 1);
  assert.equal(obr.state.items[1].metadata['old.ext/b'], 2);
});
