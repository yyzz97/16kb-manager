import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSmartCleanPlan } from '../src/smart-clean.js';
import { readRetiredNamespaces, toggleRetiredNamespace } from '../src/storage.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

test('smart clean selects retired namespaces, empty shells, superseded leftovers, and respects locks/active keys', () => {
  const plan = buildSmartCleanPlan({
    sceneReady: true,
    sceneMeta: {
      'com.obr-suite/state': { enabled: { dynamicFog: true, bubbles: true } },
      'com.battle-system.smoke/sceneId': 'abc',
      'com.old-custom/data': 'hello',
      'com.old-custom/locked': 'keep-me',
      'com.active/empty': {},
      'com.idle/empty': {},
      'com.unknown/flag': false, // bare false MUST NOT be blindly deleted
    },
    roomMeta: {
      'com.owlbear-rodeo-bubbles-extension/metadata': { offset: 0 },
      'com.keep/setting': { ok: true },
    },
    protectedKeys: {
      scene: new Set(['com.old-custom/locked']),
      room: new Set(),
    },
    activeKeys: {
      scene: new Set(['com.active/empty']),
      room: new Set(),
    },
    retiredNamespaces: new Set(['com.old-custom']),
  });

  const sceneDeleteKeys = plan.impact.sceneOps.deleteKeys;
  assert.ok(sceneDeleteKeys.includes('com.battle-system.smoke/sceneId'));
  assert.ok(sceneDeleteKeys.includes('com.old-custom/data'));
  assert.ok(sceneDeleteKeys.includes('com.idle/empty'));
  assert.equal(sceneDeleteKeys.includes('com.old-custom/locked'), false, 'locked key must be skipped');
  assert.equal(sceneDeleteKeys.includes('com.active/empty'), false, 'active key must be skipped');
  assert.equal(sceneDeleteKeys.includes('com.unknown/flag'), false, 'unknown bare false must never be blindly deleted');

  assert.deepEqual(plan.impact.roomOps.deleteKeys, ['com.owlbear-rodeo-bubbles-extension/metadata']);
  assert.ok(plan.impact.totalSavedBytes > 0);
});

test('smart clean safely handles character-card tombstones without resurrecting list-room cards', () => {
  const plan = buildSmartCleanPlan({
    sceneReady: false,
    roomMeta: {
      'com.obr-suite/workbench/deleted-cards': ['old1'],
      'com.character-cards/list-room': [{ id: 'lr1', name: 'LR' }],
      'com.character-cards/scene-card/old1': { id: 'old1', name: 'Old' },
      'com.character-cards/scene-card/keep1': { id: 'keep1', name: 'Keep' },
      'com.character-cards/shared-card/lr1': false, // MUST KEEP (suppresses list-room)
      'com.character-cards/shared-card/keep1': false, // MUST KEEP (suppresses kept scene-card)
      'com.character-cards/shared-card/old1': false, // SAFE (old1 scene-card is being deleted)
      'com.character-cards/shared-card/orphan1': false, // SAFE (not referenced anywhere)
    },
  });

  const roomDeletes = new Set(plan.impact.roomOps.deleteKeys);
  assert.equal(roomDeletes.has('com.character-cards/scene-card/old1'), true);
  assert.equal(roomDeletes.has('com.character-cards/shared-card/old1'), true);
  assert.equal(roomDeletes.has('com.character-cards/shared-card/orphan1'), true);
  assert.equal(roomDeletes.has('com.character-cards/shared-card/lr1'), false, 'must keep tombstone for list-room');
  assert.equal(roomDeletes.has('com.character-cards/shared-card/keep1'), false, 'must keep tombstone for kept scene-card');
});

test('smart clean prunes reimportable library entries while preserving authored custom entries', () => {
  const plan = buildSmartCleanPlan({
    sceneReady: true,
    sceneMeta: {
      'com.bestiary/monsters': {
        'custom::Boss': { name: '自制Boss', _suiteContent: { authored: true } },
        'lib::Goblin': { name: '词库哥布林', _suiteContent: { authored: false } },
      },
    },
  });

  assert.deepEqual(plan.impact.sceneOps.pruneMap, {
    'com.bestiary/monsters': ['lib::Goblin'],
  });
  const pruneCand = plan.sceneCandidates.find(c => c.action === 'prune');
  assert.ok(pruneCand.reason.includes('保留 1 项自制内容'));
});

test('retired namespaces persist and toggle per room in local storage', () => {
  const store = createMemoryStorage();
  assert.equal(readRetiredNamespaces('r1', store).size, 0);
  toggleRetiredNamespace('r1', 'com.battle-system.mark', store);
  assert.equal(readRetiredNamespaces('r1', store).has('com.battle-system.mark'), true);
  toggleRetiredNamespace('r1', 'com.battle-system.mark', store);
  assert.equal(readRetiredNamespaces('r1', store).size, 0);
});
