import {
  entryBytes,
  isPlainObject,
  simulateCleanup,
  analyzeMetadata,
} from './analyzer.js';
import { extractNamespace } from './known-namespaces.js';

/**
 * 26 5etools search/catalog metadata fields verified to have ZERO references
 * across the Bestiary renderer, panel, token-source, and background bundles.
 * Explicitly PRESERVES used fields: page, hasToken, tokenHref, ENG_name,
 * _suiteAliases, _suiteContent, and all combat/statblock fields.
 */
export const VERIFIED_UNUSED_MONSTER_FIELDS = Object.freeze([
  'srd',
  'srd52',
  'basicRules',
  'basicRules2024',
  'otherSources',
  'referenceSources',
  'reprintedAs',
  'environment',
  'treasure',
  'familiar',
  'soundClip',
  'traitTags',
  'senseTags',
  'actionTags',
  'languageTags',
  'damageTags',
  'spellcastingTags',
  'miscTags',
  'conditionInflict',
  'conditionInflictSpell',
  'savingThrowForced',
  'savingThrowForcedSpell',
  'hasFluff',
  'hasFluffImages',
  'translator',
  'altArt',
]);

const UNUSED_MONSTER_FIELD_SET = new Set(VERIFIED_UNUSED_MONSTER_FIELDS);

function isStrictEmptyValue(value) {
  if (value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

function isMonsterStatblockEntry(entry) {
  if (!isPlainObject(entry)) return false;
  if (typeof entry.name !== 'string' || !entry.name.trim()) return false;
  return entry.hp !== undefined
    || entry.ac !== undefined
    || entry.cr !== undefined
    || isPlainObject(entry._suiteContent);
}

/**
 * Losslessly strips only the 26 verified unused 5etools catalog/index fields
 * from monster entries inside a dictionary object. Never mutates input.
 */
export function compactUnusedMonsterMap(value) {
  if (!isPlainObject(value)) {
    return { nextValue: value, removedFieldCount: 0, affectedEntries: 0 };
  }
  const nextValue = {};
  let removedFieldCount = 0;
  let affectedEntries = 0;

  for (const [slug, entry] of Object.entries(value)) {
    if (!isMonsterStatblockEntry(entry)) {
      nextValue[slug] = entry;
      continue;
    }
    const cleaned = {};
    let entryRemoved = 0;
    for (const [fk, fv] of Object.entries(entry)) {
      if (UNUSED_MONSTER_FIELD_SET.has(fk)) {
        entryRemoved += 1;
      } else {
        cleaned[fk] = fv;
      }
    }
    if (entryRemoved > 0) {
      removedFieldCount += entryRemoved;
      affectedEntries += 1;
      nextValue[slug] = cleaned;
    } else {
      nextValue[slug] = entry;
    }
  }

  return { nextValue, removedFieldCount, affectedEntries };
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

function collectCharacterCardSafeCleanup(meta, protectedSet) {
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

  const keptSceneCardIds = new Set();

  for (const key of Object.keys(meta)) {
    if (!key.startsWith('com.character-cards/scene-card/')) continue;
    const cid = key.slice('com.character-cards/scene-card/'.length);
    if (deletedIds.has(cid) && !protectedSet.has(key)) {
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
    if (protectedSet.has(key)) continue;
    const cid = key.slice('com.character-cards/shared-card/'.length);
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

function collectReimportableSubtreePrunes(meta, protectedSet, alreadyDeleting) {
  const prunes = [];
  for (const [key, value] of Object.entries(meta)) {
    if (alreadyDeleting.has(key) || protectedSet.has(key)) continue;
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
          ? `移除 ${removableSubKeys.length} 项可重导词库缓存（保留 ${keptAuthoredCount} 项自制内容；取消勾选可保留词库秒开）`
          : `移除 ${removableSubKeys.length} 项可重导词库缓存（取消勾选可保留词库秒开）`,
      });
    }
  }
  return prunes;
}

function collectLosslessMonsterCompactions(meta, protectedSet, alreadyDeleting) {
  const compactions = [];
  for (const [key, value] of Object.entries(meta)) {
    if (alreadyDeleting.has(key) || protectedSet.has(key)) continue;
    if (!isPlainObject(value)) continue;

    const { nextValue, removedFieldCount, affectedEntries } = compactUnusedMonsterMap(value);
    if (removedFieldCount === 0) continue;

    const before = entryBytes(key, value);
    const after = entryBytes(key, nextValue);
    const saved = Math.max(0, before - after);
    if (saved === 0) continue;

    compactions.push({
      key,
      bytes: saved,
      removedFieldCount,
      affectedEntries,
      category: 'lossless-compact',
      reason: `无损剥离 ${affectedEntries} 只怪物的 ${removedFieldCount} 个无用词库检索字段（altArt、soundClip、*Tags 等），不删怪、保留头像与全部属性`,
    });
  }
  return compactions;
}

function scanScope(scope, meta, { protectedKeys, activeKeys, retiredNamespaces, supersededMap }) {
  const safeMeta = isPlainObject(meta) ? meta : {};
  const protectedSet = protectedKeys instanceof Set ? protectedKeys : new Set(protectedKeys || []);
  const activeSet = activeKeys instanceof Set ? activeKeys : new Set(activeKeys || []);
  const retiredSet = retiredNamespaces instanceof Set ? retiredNamespaces : new Set(retiredNamespaces || []);

  const candidates = [];
  const seenKeys = new Set();

  const addDeleteCandidate = (key, category, reason, { respectActive = true } = {}) => {
    if (seenKeys.has(key)) return;
    if (!Object.prototype.hasOwnProperty.call(safeMeta, key)) return;
    if (protectedSet.has(key)) return;
    if (respectActive && activeSet.has(key)) return;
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
      addDeleteCandidate(key, 'retired', '已标记为废弃扩展', { respectActive: false });
      continue;
    }
    if (supersededMap.has(ns)) {
      addDeleteCandidate(key, 'superseded', supersededMap.get(ns), { respectActive: true });
      continue;
    }
    if (isStrictEmptyValue(value)) {
      addDeleteCandidate(key, 'empty', '空壳键值（null / 空文本 / 空对象 / 空数组）', { respectActive: true });
    }
  }

  for (const item of collectCharacterCardSafeCleanup(safeMeta, protectedSet)) {
    addDeleteCandidate(item.key, item.category, item.reason, { respectActive: false });
  }

  for (const prune of collectReimportableSubtreePrunes(safeMeta, protectedSet, seenKeys)) {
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

  for (const compact of collectLosslessMonsterCompactions(safeMeta, protectedSet, seenKeys)) {
    candidates.push({
      id: `${scope}:compact:${compact.key}`,
      scope,
      action: 'compact',
      key: compact.key,
      namespace: extractNamespace(compact.key),
      bytes: compact.bytes,
      removedFieldCount: compact.removedFieldCount,
      affectedEntries: compact.affectedEntries,
      category: compact.category,
      reason: compact.reason,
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
  sceneAnalysis = null,
  roomAnalysis = null,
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

  const topHeavy = [];
  if (sceneReady) {
    const sa = sceneAnalysis || analyzeMetadata(sceneMeta);
    for (const entry of sa.keys.slice(0, 3)) {
      if (entry.bytes >= 1024) topHeavy.push({ scope: 'scene', ...entry });
    }
  }
  const ra = roomAnalysis || analyzeMetadata(roomMeta);
  for (const entry of ra.keys.slice(0, 3)) {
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
    const transformMap = {};
    const compactKeys = [];
    for (const c of selected) {
      if (c.scope !== scope) continue;
      if (c.action === 'delete') deleteKeys.push(c.key);
      else if (c.action === 'prune' && Array.isArray(c.subKeys) && c.subKeys.length > 0) {
        pruneMap[c.key] = c.subKeys;
      } else if (c.action === 'compact') {
        compactKeys.push(c.key);
        transformMap[c.key] = current => compactUnusedMonsterMap(current).nextValue;
      }
    }
    return { deleteKeys, pruneMap, transformMap, compactKeys };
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
