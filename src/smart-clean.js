import {
  entryBytes,
  isPlainObject,
  simulateCleanup,
  analyzeMetadata,
} from './analyzer.js';
import { extractNamespace } from './known-namespaces.js';

function isStrictEmptyValue(value) {
  if (value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

function detectSupersededNamespaces(sceneMeta, roomMeta) {
  const superseded = new Map();
  const suiteState = sceneMeta?.['com.obr-suite/state'] || roomMeta?.['com.obr-suite/state-room'];
  const enabled = isPlainObject(suiteState?.enabled) ? suiteState.enabled : null;
  if (!enabled) return superseded;

  if (enabled.dynamicFog === true) {
    superseded.set('com.battle-system.smoke', '已启用套件动态迷雾，疑似旧迷雾扩展残留');
  }
  if (enabled.bubbles === true) {
    superseded.set('com.owlbear-rodeo-bubbles-extension', '已启用套件血条，疑似旧独立血条残留');
  }
  if (enabled.portals === true) {
    superseded.set('de.resident-uhlig.portals', '已启用套件传送门，疑似旧独立传送门残留');
  }
  return superseded;
}

function collectCharacterCardSafeCleanup(meta, protectedSet, activeSet) {
  const safeKeys = [];
  const deletedIds = new Set(
    Array.isArray(meta['com.obr-suite/workbench/deleted-cards'])
      ? meta['com.obr-suite/workbench/deleted-cards'].filter(x => typeof x === 'string')
      : [],
  );
  const listRoomIds = new Set(
    Array.isArray(meta['com.character-cards/list-room'])
      ? meta['com.character-cards/list-room'].map(c => c?.id).filter(Boolean)
      : [],
  );

  const removedSceneCardIds = new Set();
  const keptSceneCardIds = new Set();

  for (const key of Object.keys(meta)) {
    if (!key.startsWith('com.character-cards/scene-card/')) continue;
    const cid = key.slice('com.character-cards/scene-card/'.length);
    if (deletedIds.has(cid) && !protectedSet.has(key) && !activeSet.has(key)) {
      removedSceneCardIds.add(cid);
      safeKeys.push({
        key,
        bytes: entryBytes(key, meta[key]),
        category: 'stale-record',
        reason: '已在已删名单中的历史卡片残留',
      });
    } else {
      keptSceneCardIds.add(cid);
    }
  }

  for (const [key, val] of Object.entries(meta)) {
    if (!key.startsWith('com.character-cards/shared-card/')) continue;
    if (val !== false) continue;
    if (protectedSet.has(key) || activeSet.has(key)) continue;
    const cid = key.slice('com.character-cards/shared-card/'.length);
    // NEVER remove a false tombstone that still suppresses list-room or a kept scene-card!
    if (listRoomIds.has(cid) || keptSceneCardIds.has(cid)) continue;
    safeKeys.push({
      key,
      bytes: entryBytes(key, val),
      category: 'orphan-tombstone',
      reason: '无关联卡片的孤立 false 封条',
    });
  }

  return safeKeys;
}

function collectReimportableSubtreePrunes(meta, protectedSet, activeSet, alreadyDeleting) {
  const prunes = [];
  for (const [key, value] of Object.entries(meta)) {
    if (alreadyDeleting.has(key) || protectedSet.has(key) || activeSet.has(key)) continue;
    if (!isPlainObject(value)) continue;

    const removableSubKeys = [];
    let savedBytesEstimate = 0;
    let keptAuthoredCount = 0;

    for (const [subKey, subVal] of Object.entries(value)) {
      if (!isPlainObject(subVal) || !isPlainObject(subVal._suiteContent)) continue;
      if (subVal._suiteContent.authored === true) {
        keptAuthoredCount += 1;
      } else if (subVal._suiteContent.authored === false) {
        removableSubKeys.push(subKey);
        savedBytesEstimate += entryBytes(subKey, subVal);
      }
    }

    if (removableSubKeys.length > 0) {
      prunes.push({
        key,
        subKeys: removableSubKeys,
        bytes: savedBytesEstimate,
        category: 'reimportable-cache',
        reason: keptAuthoredCount > 0
          ? `移除 ${removableSubKeys.length} 项可重导词库缓存（已自动保留 ${keptAuthoredCount} 项自制内容）`
          : `移除 ${removableSubKeys.length} 项可重导词库缓存`,
      });
    }
  }
  return prunes;
}

function scanScope(scope, meta, { protectedKeys, activeKeys, retiredNamespaces, supersededMap }) {
  const safeMeta = isPlainObject(meta) ? meta : {};
  const protectedSet = protectedKeys instanceof Set ? protectedKeys : new Set(protectedKeys || []);
  const activeSet = activeKeys instanceof Set ? activeKeys : new Set(activeKeys || []);
  const retiredSet = retiredNamespaces instanceof Set ? retiredNamespaces : new Set(retiredNamespaces || []);

  const candidates = [];
  const seenKeys = new Set();

  const addDeleteCandidate = (key, category, reason) => {
    if (seenKeys.has(key)) return;
    if (!Object.prototype.hasOwnProperty.call(safeMeta, key)) return;
    if (protectedSet.has(key) || activeSet.has(key)) return;
    seenKeys.add(key);
    candidates.push({
      id: `${scope}:del:${key}`,
      scope,
      action: 'delete',
      key,
      namespace: extractNamespace(key),
      bytes: entryBytes(key, safeMeta[key]),
      category,
      reason,
      checked: true,
    });
  };

  for (const [key, value] of Object.entries(safeMeta)) {
    const ns = extractNamespace(key);
    if (retiredSet.has(ns)) {
      addDeleteCandidate(key, 'retired', '已标记为废弃扩展');
      continue;
    }
    if (supersededMap.has(ns)) {
      addDeleteCandidate(key, 'superseded', supersededMap.get(ns));
      continue;
    }
    if (isStrictEmptyValue(value)) {
      addDeleteCandidate(key, 'empty', '空壳键值（null / 空文本 / 空对象 / 空数组）');
    }
  }

  for (const item of collectCharacterCardSafeCleanup(safeMeta, protectedSet, activeSet)) {
    addDeleteCandidate(item.key, item.category, item.reason);
  }

  for (const prune of collectReimportableSubtreePrunes(safeMeta, protectedSet, activeSet, seenKeys)) {
    candidates.push({
      id: `${scope}:prune:${prune.key}`,
      scope,
      action: 'prune',
      key: prune.key,
      subKeys: prune.subKeys,
      namespace: extractNamespace(prune.key),
      bytes: prune.bytes,
      category: prune.category,
      reason: prune.reason,
      checked: true,
    });
  }

  candidates.sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key));
  return candidates;
}

export function buildSmartCleanPlan({
  sceneReady = false,
  sceneMeta = {},
  roomMeta = {},
  protectedKeys = { scene: new Set(), room: new Set() },
  activeKeys = { scene: new Set(), room: new Set() },
  retiredNamespaces = new Set(),
} = {}) {
  const supersededMap = detectSupersededNamespaces(sceneReady ? sceneMeta : {}, roomMeta);

  const sceneCandidates = sceneReady
    ? scanScope('scene', sceneMeta, {
        protectedKeys: protectedKeys.scene,
        activeKeys: activeKeys.scene,
        retiredNamespaces,
        supersededMap,
      })
    : [];

  const roomCandidates = scanScope('room', roomMeta, {
    protectedKeys: protectedKeys.room,
    activeKeys: activeKeys.room,
    retiredNamespaces,
    supersededMap,
  });

  const allCandidates = [...sceneCandidates, ...roomCandidates];
  const impact = evaluateSmartCleanSelection(allCandidates, { sceneReady, sceneMeta, roomMeta });

  // Helpful fallback suggestions when no auto-clean candidates exist
  const topHeavy = [];
  if (sceneReady) {
    for (const entry of analyzeMetadata(sceneMeta).keys.slice(0, 3)) {
      if (entry.bytes >= 1024) topHeavy.push({ scope: 'scene', ...entry });
    }
  }
  for (const entry of analyzeMetadata(roomMeta).keys.slice(0, 3)) {
    if (entry.bytes >= 1024) topHeavy.push({ scope: 'room', ...entry });
  }
  topHeavy.sort((a, b) => b.bytes - a.bytes);

  return {
    candidates: allCandidates,
    sceneCandidates,
    roomCandidates,
    impact,
    topHeavy: topHeavy.slice(0, 4),
  };
}

export function evaluateSmartCleanSelection(candidates, { sceneReady = false, sceneMeta = {}, roomMeta = {} } = {}) {
  const selected = (candidates || []).filter(c => c.checked !== false);
  const buildOps = scope => {
    const deleteKeys = [];
    const pruneMap = {};
    for (const c of selected) {
      if (c.scope !== scope) continue;
      if (c.action === 'delete') deleteKeys.push(c.key);
      else if (c.action === 'prune' && Array.isArray(c.subKeys) && c.subKeys.length > 0) {
        pruneMap[c.key] = c.subKeys;
      }
    }
    return { deleteKeys, pruneMap };
  };

  const sceneOps = buildOps('scene');
  const roomOps = buildOps('room');
  const sceneSim = sceneReady ? simulateCleanup(sceneMeta, sceneOps) : null;
  const roomSim = simulateCleanup(roomMeta, roomOps);

  const totalSavedBytes = (sceneSim?.savedBytes || 0) + roomSim.savedBytes;
  return {
    selectedCount: selected.length,
    sceneOps,
    roomOps,
    sceneSim,
    roomSim,
    totalSavedBytes,
  };
}
