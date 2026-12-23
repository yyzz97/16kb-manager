import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSmartCleanPlan, compactUnusedMonsterMap, VERIFIED_UNUSED_MONSTER_FIELDS } from '../src/smart-clean.js';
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

test('compactUnusedMonsterMap strips strictly verified unused fields and preserves all used fields', () => {
  for (const usedField of ['page', 'hasToken', 'tokenHref', 'ENG_name', '_suiteAliases', '_suiteContent']) {
    assert.equal(VERIFIED_UNUSED_MONSTER_FIELDS.includes(usedField), false, `Must never strip used field: ${usedField}`);
  }

  const input = {
    'MonstersOfDrakkenheim::Zealot': {
      ENG_name: 'Zealot',
      name: '狂热者',
      page: 343,
      ac: [13],
      hp: { average: 75 },
      tokenHref: { type: 'external', url: 'https://example.com/zealot.webp' },
      hasToken: true,
      altArt: [{ name: 'Roll20', tokenHref: { type: 'external', url: 'https://example.com/dup.webp' } }],
      referenceSources: ['ABH', 'EFA'],
      miscTags: ['MA', 'MLW'],
      damageTags: ['R', 'S'],
      soundClip: { type: 'internal', path: 'bestiary/zealot.opus' },
      hasFluff: true,
      hasFluffImages: true,
      translator: '不全书',
      _suiteContent: { version: 1, authored: true },
      _suiteAliases: ['Zealot', '狂热者'],
    },
    notAMonster: {
      environment: 'keep-this-non-monster-setting',
      treasure: true,
    },
  };

  const { nextValue, removedFieldCount, affectedEntries } = compactUnusedMonsterMap(input);
  assert.equal(affectedEntries, 1);
  assert.equal(removedFieldCount, 8);

  const m = nextValue['MonstersOfDrakkenheim::Zealot'];
  assert.equal(m.ENG_name, 'Zealot');
  assert.equal(m.page, 343);
  assert.equal(m.hasToken, true);
  assert.deepEqual(m.tokenHref, input['MonstersOfDrakkenheim::Zealot'].tokenHref);
  assert.deepEqual(m._suiteAliases, ['Zealot', '狂热者']);
  assert.deepEqual(m._suiteContent, { version: 1, authored: true });
  assert.equal('altArt' in m, false);
  assert.equal('referenceSources' in m, false);
  assert.equal('miscTags' in m, false);
  assert.equal('soundClip' in m, false);
  assert.equal('hasFluff' in m, false);
  assert.equal('translator' in m, false);

  // Non-monster objects are completely untouched
  assert.deepEqual(nextValue.notAMonster, input.notAMonster);
});

test('smart clean includes lossless compact candidate alongside prune and computes combined savings', () => {
  const plan = buildSmartCleanPlan({
    sceneReady: true,
    sceneMeta: {
      'com.bestiary/monsters': {
        'custom::Boss': {
          name: '自制Boss',
          hp: { average: 100 },
          altArt: [{ name: 'Roll20', url: 'https://example.com/long-unused-url.webp' }],
          miscTags: ['MA'],
          _suiteContent: { authored: true },
        },
        'lib::Goblin': {
          name: '哥布林',
          hp: { average: 7 },
          referenceSources: ['A', 'B'],
          _suiteContent: { authored: false },
        },
      },
    },
  });

  const compactCand = plan.sceneCandidates.find(c => c.action === 'compact');
  assert.ok(compactCand);
  assert.equal(compactCand.key, 'com.bestiary/monsters');
  assert.equal(typeof plan.impact.sceneOps.transformMap['com.bestiary/monsters'], 'function');

  // If user unchecks prune (to keep all monsters cached) and keeps compact checked, both monsters remain compacted!
  const nextMonsters = plan.impact.sceneOps.transformMap['com.bestiary/monsters'](
    plan.impact.sceneSim.nextMetadata['com.bestiary/monsters'],
  );
  assert.equal('altArt' in nextMonsters['custom::Boss'], false);
  assert.equal(nextMonsters['custom::Boss'].hp.average, 100);
});

test('smart clean immediately detects newly added monsters even when key is in activeKeys (no F5 required)', () => {
  const plan = buildSmartCleanPlan({
    sceneReady: true,
    sceneMeta: {
      'com.bestiary/monsters': {
        'XMM::Goblin': {
          name: '哥布林',
          hp: { average: 7 },
          miscTags: ['MA'],
          soundClip: { type: 'internal', path: 'bestiary/goblin.opus' },
          _suiteContent: { authored: false },
        },
      },
    },
    activeKeys: {
      scene: new Set(['com.bestiary/monsters']),
      room: new Set(),
    },
  });

  assert.ok(plan.sceneCandidates.some(c => c.action === 'prune' && c.key === 'com.bestiary/monsters'));
  assert.ok(plan.sceneCandidates.some(c => c.action === 'compact' && c.key === 'com.bestiary/monsters'));

  // Locked key must still be skipped
  const lockedPlan = buildSmartCleanPlan({
    sceneReady: true,
    sceneMeta: {
      'com.bestiary/monsters': {
        'XMM::Goblin': { name: '哥布林', hp: { average: 7 }, miscTags: ['MA'], _suiteContent: { authored: false } },
      },
    },
    protectedKeys: { scene: new Set(['com.bestiary/monsters']), room: new Set() },
  });
  assert.equal(lockedPlan.sceneCandidates.length, 0);
});
