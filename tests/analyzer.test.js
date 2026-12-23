import test from 'node:test';
import assert from 'node:assert/strict';
import {
  utf8Bytes,
  entryBytes,
  analyzeMetadata,
  analyzeSubtree,
  pruneSubtree,
  simulateCleanup,
  analyzeItemsMetadata,
} from '../src/analyzer.js';
import { computeBadgeState } from '../src/background.js';

test('utf8Bytes counts multi-byte Chinese characters accurately', () => {
  const meta = { 'ext.test/name': '伪海德拉' };
  const expected = Buffer.byteLength(JSON.stringify(meta), 'utf8');
  assert.equal(utf8Bytes(meta), expected);
  assert.equal(entryBytes('ext.test/name', '伪海德拉'), expected - 2);
});

test('analyzeMetadata groups by namespace, sorts heaviest first, and flags dense false tombstones', () => {
  const bigText = '中文测试内容'.repeat(300);
  const meta = {
    'com.alpha/big': { body: bigText },
    'com.beta/a': false,
    'com.beta/b': false,
    'com.beta/c': false,
    'com.beta/d': false,
    'com.beta/e': false,
    'com.gamma/small': 42,
  };
  const report = analyzeMetadata(meta, {
    activeKeys: new Set(['com.gamma/small']),
    protectedKeys: new Set(['com.alpha/big']),
  });

  assert.equal(report.keyCount, 7);
  assert.equal(report.groups[0].namespace, 'com.alpha');
  assert.equal(report.groups[0].keys[0].huge, true);
  assert.equal(report.groups[0].keys[0].isProtected, true);

  const betaGroup = report.groups.find(g => g.namespace === 'com.beta');
  assert.equal(betaGroup.falseCount, 5);
  assert.ok(betaGroup.hints.some(h => h.includes('false')));

  const gammaKey = report.keys.find(k => k.key === 'com.gamma/small');
  assert.equal(gammaKey.isActive, true);
});

test('analyzeSubtree and pruneSubtree work universally for objects and arrays', () => {
  const obj = {
    keepMe: { name: '保留怪', text: 'a'.repeat(50), _suiteContent: { authored: true } },
    dropMe: { name: '词库怪', text: 'b'.repeat(500) },
  };
  const tree = analyzeSubtree(obj);
  assert.equal(tree.kind, 'object');
  assert.equal(tree.entries[0].pathKey, 'dropMe');
  assert.equal(tree.entries[1].isAuthored, true);

  const prunedObj = pruneSubtree(obj, ['dropMe']);
  assert.deepEqual(Object.keys(prunedObj), ['keepMe']);
  assert.ok('dropMe' in obj, 'original object must not be mutated');

  const arr = [{ name: 'small' }, { name: 'large', pad: 'x'.repeat(200) }];
  const arrTree = analyzeSubtree(arr);
  assert.equal(arrTree.kind, 'array');
  assert.equal(arrTree.entries[0].pathKey, '1');
  const prunedArr = pruneSubtree(arr, ['1']);
  assert.equal(prunedArr.length, 1);
  assert.equal(prunedArr[0].name, 'small');
});

test('simulateCleanup calculates exact byte savings for deletions and subtree pruning', () => {
  const meta = {
    'a/remove': 'x'.repeat(500),
    'b/nested': { keep: 'ok', drop: 'y'.repeat(400) },
    'c/keep': true,
  };
  const sim = simulateCleanup(meta, {
    deleteKeys: ['a/remove'],
    pruneMap: { 'b/nested': ['drop'] },
  });
  assert.ok(sim.savedBytes > 900);
  assert.equal(sim.afterBytes, utf8Bytes({ 'b/nested': { keep: 'ok' }, 'c/keep': true }));
  assert.deepEqual(sim.removedKeys, ['a/remove']);
  assert.equal(sim.prunedKeys.length, 1);
});

test('analyzeItemsMetadata aggregates namespaces across items and ranks heaviest items', () => {
  const items = [
    { id: '1', name: 'Goblin', type: 'IMAGE', layer: 'CHARACTER', metadata: { 'old.ext/a': 'x'.repeat(300) } },
    { id: '2', name: 'Boss', type: 'IMAGE', layer: 'CHARACTER', metadata: { 'old.ext/a': 'y'.repeat(500), 'live.ext/hp': 100 } },
    { id: '3', name: 'Wall', type: 'LINE', layer: 'MAP', metadata: {} },
  ];
  const report = analyzeItemsMetadata(items, { selectedIds: ['1'] });
  assert.equal(report.totalItems, 3);
  assert.equal(report.itemsWithMetadata, 2);
  assert.equal(report.heavyItems[0].id, '2');
  assert.equal(report.heavyItems[1].isSelected, true);
  assert.equal(report.namespaces[0].namespace, 'old.ext');
  assert.equal(report.namespaces[0].itemCount, 2);
});

test('computeBadgeState returns warning/danger thresholds accurately', () => {
  assert.equal(computeBadgeState(5000, 5000).text, undefined);
  const warn = computeBadgeState(13500, 1000);
  assert.equal(warn.text, '82%');
  assert.equal(warn.color, '#c87d1a');
  const danger = computeBadgeState(1000, 15500);
  assert.equal(danger.text, '95%');
  assert.equal(danger.color, '#d9383a');
  const full = computeBadgeState(17000, 1000);
  assert.equal(full.text, '满!');
});
