import { WRITE_BACK_CHECK_MS } from './constants.js';
import { utf8Bytes, isPlainObject, pruneSubtree } from './analyzer.js';
import { extractNamespace } from './known-namespaces.js';
import { saveSnapshot } from './storage.js';

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function assertGmRole(OBR) {
  const role = await OBR.player.getRole();
  if (role !== 'GM') {
    throw new Error('仅房主（GM）可执行元数据清理或还原操作。');
  }
  return role;
}

async function readScopeMetadata(OBR, scope) {
  if (scope === 'scene') return (await OBR.scene.getMetadata()) || {};
  if (scope === 'room') return (await OBR.room.getMetadata()) || {};
  throw new Error(`不支持的作用域: ${scope}`);
}

async function writeScopeMetadata(OBR, scope, update) {
  if (scope === 'scene') {
    await OBR.scene.setMetadata(update);
    return;
  }
  if (scope === 'room') {
    await OBR.room.setMetadata(update);
    return;
  }
  throw new Error(`不支持的作用域: ${scope}`);
}

/**
 * Safely deletes selected top-level keys and/or prunes nested entries inside objects/arrays.
 * Automatically saves a pre-cleanup local snapshot and checks for extension write-backs after waitMs.
 */
export async function executeMetadataCleanup(
  OBR,
  {
    scope,
    deleteKeys = [],
    pruneMap = {},
    transformMap = {},
    deleteIfEmpty = false,
    roomId,
    storage,
    label,
    waitMs = WRITE_BACK_CHECK_MS,
  },
) {
  await assertGmRole(OBR);

  const beforeMeta = await readScopeMetadata(OBR, scope);
  const beforeBytes = utf8Bytes(beforeMeta);

  const update = {};
  const actualDeletedKeys = [];
  const actualPrunedKeys = [];
  const actualTransformedKeys = [];

  for (const key of deleteKeys) {
    if (Object.prototype.hasOwnProperty.call(beforeMeta, key)) {
      update[key] = undefined;
      actualDeletedKeys.push(key);
    }
  }

  const candidateModifyKeys = new Set([
    ...Object.keys(pruneMap || {}),
    ...Object.keys(transformMap || {}),
  ]);

  for (const key of candidateModifyKeys) {
    if (actualDeletedKeys.includes(key)) continue;
    if (!Object.prototype.hasOwnProperty.call(beforeMeta, key)) continue;

    let current = beforeMeta[key];
    let changed = false;

    const rawSubKeys = pruneMap?.[key];
    const subKeys = Array.isArray(rawSubKeys) ? rawSubKeys : Array.from(rawSubKeys || []);
    if (subKeys.length > 0) {
      current = pruneSubtree(current, subKeys);
      changed = true;
      actualPrunedKeys.push({ key, removedCount: subKeys.length });
    }

    const transform = transformMap?.[key];
    if (typeof transform === 'function') {
      const beforeT = JSON.stringify(current);
      const next = transform(current);
      if (JSON.stringify(next) !== beforeT) {
        current = next;
        changed = true;
        actualTransformedKeys.push(key);
      }
    }

    if (!changed) continue;

    const isNowEmpty = (Array.isArray(current) && current.length === 0)
      || (isPlainObject(current) && Object.keys(current).length === 0);

    if (deleteIfEmpty && isNowEmpty) {
      update[key] = undefined;
      actualDeletedKeys.push(key);
    } else {
      update[key] = current;
    }
  }

  if (Object.keys(update).length === 0) {
    return {
      snapshot: null,
      beforeBytes,
      afterBytes: beforeBytes,
      savedBytes: 0,
      deletedKeys: [],
      prunedKeys: [],
      transformedKeys: [],
      writtenBackKeys: [],
      afterMeta: beforeMeta,
    };
  }

  const scopeLabel = scope === 'scene' ? '场景' : '房间';
  const parts = [];
  if (actualDeletedKeys.length) parts.push(`删 ${actualDeletedKeys.length} 键`);
  if (actualPrunedKeys.length) parts.push(`裁剪 ${actualPrunedKeys.length} 键`);
  if (actualTransformedKeys.length) parts.push(`无损瘦身 ${actualTransformedKeys.length} 键`);
  const defaultLabel = `清理前自动备份（${scopeLabel} · ${parts.join(' / ')}）`;
  const snapshot = saveSnapshot(roomId, {
    scope,
    label: label || defaultLabel,
    data: beforeMeta,
  }, storage);

  await writeScopeMetadata(OBR, scope, update);

  if (waitMs > 0) {
    await delay(waitMs);
  }

  const afterMeta = await readScopeMetadata(OBR, scope);
  const afterBytes = utf8Bytes(afterMeta);

  const writtenBackKeys = actualDeletedKeys.filter(
    key => Object.prototype.hasOwnProperty.call(afterMeta, key) && afterMeta[key] !== undefined,
  );

  return {
    snapshot,
    beforeBytes,
    afterBytes,
    savedBytes: Math.max(0, beforeBytes - afterBytes),
    deletedKeys: actualDeletedKeys,
    prunedKeys: actualPrunedKeys,
    transformedKeys: actualTransformedKeys,
    writtenBackKeys,
    afterMeta,
  };
}

/**
 * Restores either selected keys (cherry-pick), merge-all, or exact snapshot rollback.
 */
export async function restoreMetadataFromSnapshot(
  OBR,
  {
    scope,
    snapshotData,
    keys = null,
    exact = false,
    roomId,
    storage,
    label,
  },
) {
  await assertGmRole(OBR);
  if (!isPlainObject(snapshotData)) {
    throw new Error('快照数据格式无效。');
  }

  const currentMeta = await readScopeMetadata(OBR, scope);
  const preRestoreSnapshot = saveSnapshot(roomId, {
    scope,
    label: label || `还原前自动备份（${scope === 'scene' ? '场景' : '房间'}）`,
    data: currentMeta,
  }, storage);

  const update = {};
  const targetKeys = Array.isArray(keys) && keys.length > 0
    ? keys.filter(k => Object.prototype.hasOwnProperty.call(snapshotData, k))
    : Object.keys(snapshotData);

  for (const key of targetKeys) {
    update[key] = snapshotData[key];
  }

  if (exact && !(Array.isArray(keys) && keys.length > 0)) {
    for (const currentKey of Object.keys(currentMeta)) {
      if (!Object.prototype.hasOwnProperty.call(snapshotData, currentKey)) {
        update[currentKey] = undefined;
      }
    }
  }

  if (Object.keys(update).length > 0) {
    await writeScopeMetadata(OBR, scope, update);
  }

  const afterMeta = await readScopeMetadata(OBR, scope);
  return {
    preRestoreSnapshot,
    restoredKeys: targetKeys,
    afterBytes: utf8Bytes(afterMeta),
    afterMeta,
  };
}

/**
 * Batch cleans keys belonging to a namespace (or specific keys) across scene items.
 * Saves a local snapshot of affected items' metadata before mutating.
 */
export async function executeItemsMetadataCleanup(
  OBR,
  {
    namespace = null,
    keys = null,
    itemIds = null,
    roomId,
    storage,
    label,
  },
) {
  await assertGmRole(OBR);
  const allItems = await OBR.scene.items.getItems(itemIds ? itemIds : undefined);
  const keySet = Array.isArray(keys) && keys.length > 0 ? new Set(keys) : null;

  const affectedIds = [];
  const backupData = {};
  let removedEntriesCount = 0;
  let beforeBytesTotal = 0;
  let afterBytesTotal = 0;

  for (const item of allItems) {
    const meta = isPlainObject(item?.metadata) ? item.metadata : {};
    const matchingKeys = Object.keys(meta).filter(k => {
      if (keySet) return keySet.has(k);
      if (namespace) return extractNamespace(k) === namespace;
      return false;
    });
    if (matchingKeys.length === 0) continue;

    affectedIds.push(item.id);
    backupData[item.id] = JSON.parse(JSON.stringify(meta));
    beforeBytesTotal += utf8Bytes(meta);

    const nextMeta = { ...meta };
    for (const k of matchingKeys) delete nextMeta[k];
    afterBytesTotal += utf8Bytes(nextMeta);
    removedEntriesCount += matchingKeys.length;
  }

  if (affectedIds.length === 0) {
    return {
      snapshot: null,
      affectedItemCount: 0,
      removedEntriesCount: 0,
      savedBytes: 0,
    };
  }

  const snapshot = saveSnapshot(roomId, {
    scope: 'items',
    label: label || `清理图元前备份（${namespace || `${keys?.length || 0} 键`} · ${affectedIds.length} 个图元）`,
    data: backupData,
  }, storage);

  await OBR.scene.items.updateItems(affectedIds, drafts => {
    for (const draft of drafts) {
      if (!isPlainObject(draft.metadata)) continue;
      for (const k of Object.keys(draft.metadata)) {
        const shouldRemove = keySet ? keySet.has(k) : (namespace ? extractNamespace(k) === namespace : false);
        if (shouldRemove) {
          delete draft.metadata[k];
        }
      }
    }
  });

  return {
    snapshot,
    affectedItemCount: affectedIds.length,
    removedEntriesCount,
    savedBytes: Math.max(0, beforeBytesTotal - afterBytesTotal),
  };
}

/**
 * Restores backed-up item metadata from an 'items' snapshot for all items still in the current scene.
 */
export async function restoreItemsFromSnapshot(OBR, { snapshotData }) {
  await assertGmRole(OBR);
  if (!isPlainObject(snapshotData)) {
    throw new Error('图元快照数据无效。');
  }
  const ids = Object.keys(snapshotData);
  if (ids.length === 0) return { restoredItemCount: 0 };

  const existing = await OBR.scene.items.getItems(ids);
  const existingIds = existing.map(item => item.id);
  if (existingIds.length === 0) {
    return { restoredItemCount: 0 };
  }

  await OBR.scene.items.updateItems(existingIds, drafts => {
    for (const draft of drafts) {
      const saved = snapshotData[draft.id];
      if (!isPlainObject(saved)) continue;
      draft.metadata = { ...draft.metadata, ...JSON.parse(JSON.stringify(saved)) };
    }
  });

  return { restoredItemCount: existingIds.length };
}
