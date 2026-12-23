import {
  LIMIT_BYTES,
  WARN_RATIO,
  DANGER_RATIO,
  LARGE_KEY_BYTES,
  HUGE_KEY_BYTES,
  ITEM_WARN_BYTES,
  ITEM_DANGER_BYTES,
} from './constants.js';
import { extractNamespace, describeNamespace } from './known-namespaces.js';

const encoder = new TextEncoder();

export function utf8Bytes(value) {
  if (value === undefined) return 0;
  const serialized = JSON.stringify(value);
  if (typeof serialized !== 'string') return 0;
  return encoder.encode(serialized).length;
}

export function entryBytes(key, value) {
  if (value === undefined) return 0;
  const wrapped = JSON.stringify({ [key]: value });
  return Math.max(0, encoder.encode(wrapped).length - 2);
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  return `${(bytes / 1024).toFixed(2)} KB`;
}

export function formatPercent(bytes, limit = LIMIT_BYTES) {
  if (!Number.isFinite(bytes) || bytes <= 0 || limit <= 0) return '0.0%';
  return `${((bytes / limit) * 100).toFixed(1)}%`;
}

export function quotaLevel(bytes, limit = LIMIT_BYTES) {
  if (bytes > limit) return 'over';
  const ratio = bytes / limit;
  if (ratio >= DANGER_RATIO) return 'danger';
  if (ratio >= WARN_RATIO) return 'warn';
  return 'ok';
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isEmptyOrFalse(value) {
  if (value === false || value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

export function describeValueType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `数组 (${value.length})`;
  if (typeof value === 'object') return `对象 (${Object.keys(value).length} 项)`;
  if (typeof value === 'boolean') return `布尔 (${String(value)})`;
  if (typeof value === 'number') return '数字';
  if (typeof value === 'string') return `文本 (${value.length} 字)`;
  return typeof value;
}

export function valuePreview(value, maxLen = 72) {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    const trimmed = value.replace(/\s+/g, ' ').trim();
    return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
  }
  if (Array.isArray(value)) {
    return `[${value.length} 项]`;
  }
  if (isPlainObject(value)) {
    const hint = value.name || value.title || value.ENG_name || value.id;
    const count = Object.keys(value).length;
    if (typeof hint === 'string' && hint.trim()) {
      const text = `${hint.trim()} · ${count} 字段`;
      return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
    }
    return `{${count} 字段}`;
  }
  return String(value);
}

export function canPruneChildren(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return false;
}

export function analyzeMetadata(metadata, options = {}) {
  const safeMeta = isPlainObject(metadata) ? metadata : {};
  const activeKeys = options.activeKeys instanceof Set ? options.activeKeys : new Set(options.activeKeys || []);
  const protectedKeys = options.protectedKeys instanceof Set
    ? options.protectedKeys
    : new Set(options.protectedKeys || []);

  const totalBytes = utf8Bytes(safeMeta);
  const ratio = totalBytes / LIMIT_BYTES;
  const remainingBytes = Math.max(0, LIMIT_BYTES - totalBytes);
  const level = quotaLevel(totalBytes, LIMIT_BYTES);

  const groupMap = new Map();
  const flatKeys = [];

  for (const [key, value] of Object.entries(safeMeta)) {
    const bytes = entryBytes(key, value);
    const namespace = extractNamespace(key);
    const isActive = activeKeys.has(key);
    const isProtected = protectedKeys.has(key);
    const huge = bytes >= HUGE_KEY_BYTES;
    const large = bytes >= LARGE_KEY_BYTES;
    const emptyOrFalse = isEmptyOrFalse(value);

    const entry = {
      key,
      namespace,
      bytes,
      ratio: bytes / LIMIT_BYTES,
      value,
      valueType: describeValueType(value),
      preview: valuePreview(value),
      canPrune: canPruneChildren(value),
      isActive,
      isProtected,
      huge,
      large,
      emptyOrFalse,
      isFalseValue: value === false,
      hints: [],
    };
    if (huge) entry.hints.push('超大单键（超过 20% 限额），建议展开子树裁剪');
    if (isActive) entry.hints.push('本次会话发生过变化，属于活跃数据');

    flatKeys.push(entry);

    if (!groupMap.has(namespace)) {
      const info = describeNamespace(namespace);
      groupMap.set(namespace, {
        namespace,
        label: info.label,
        known: info.known,
        totalBytes: 0,
        keyCount: 0,
        falseCount: 0,
        activeCount: 0,
        protectedCount: 0,
        hints: [],
        keys: [],
      });
    }
    const group = groupMap.get(namespace);
    group.totalBytes += bytes;
    group.keyCount += 1;
    if (value === false) group.falseCount += 1;
    if (isActive) group.activeCount += 1;
    if (isProtected) group.protectedCount += 1;
    group.keys.push(entry);
  }

  const groups = [...groupMap.values()].map(group => {
    group.keys.sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key));
    group.ratio = group.totalBytes / LIMIT_BYTES;
    if (group.falseCount >= 5) {
      group.hints.push(
        `含 ${group.falseCount} 条 false 键值：部分扩展用 false 作为删除/隐藏标记，清理前请确认是否关联同扩展的其他列表。`,
      );
    }
    return group;
  });

  groups.sort((a, b) => b.totalBytes - a.totalBytes || a.namespace.localeCompare(b.namespace));
  flatKeys.sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key));

  return {
    totalBytes,
    limitBytes: LIMIT_BYTES,
    remainingBytes,
    overBytes: Math.max(0, totalBytes - LIMIT_BYTES),
    ratio,
    level,
    keyCount: flatKeys.length,
    groups,
    keys: flatKeys,
  };
}

export function analyzeSubtree(value) {
  if (Array.isArray(value)) {
    const entries = value.map((item, index) => {
      const bytes = utf8Bytes(item);
      const itemLabel = isPlainObject(item) && (item.name || item.title || item.id)
        ? `#${index} · ${String(item.name || item.title || item.id)}`
        : `#${index}`;
      return {
        pathKey: String(index),
        index,
        label: itemLabel,
        bytes,
        valueType: describeValueType(item),
        preview: valuePreview(item, 84),
        isAuthored: Boolean(isPlainObject(item) && item._suiteContent?.authored === true),
        value: item,
      };
    });
    entries.sort((a, b) => b.bytes - a.bytes || a.index - b.index);
    return { kind: 'array', totalBytes: utf8Bytes(value), count: value.length, entries };
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value).map(([k, v]) => {
      const bytes = entryBytes(k, v);
      const subName = isPlainObject(v) && typeof v.name === 'string' && v.name.trim()
        ? `${v.name.trim()} (${k})`
        : k;
      return {
        pathKey: k,
        label: subName,
        bytes,
        valueType: describeValueType(v),
        preview: valuePreview(v, 84),
        isAuthored: Boolean(isPlainObject(v) && v._suiteContent?.authored === true),
        value: v,
      };
    });
    entries.sort((a, b) => b.bytes - a.bytes || a.pathKey.localeCompare(b.pathKey));
    return { kind: 'object', totalBytes: utf8Bytes(value), count: entries.length, entries };
  }

  return { kind: 'primitive', totalBytes: utf8Bytes(value), count: 0, entries: [] };
}

export function pruneSubtree(value, pathKeysToRemove) {
  const removeSet = pathKeysToRemove instanceof Set
    ? pathKeysToRemove
    : new Set(Array.from(pathKeysToRemove || [], String));

  if (Array.isArray(value)) {
    return value.filter((_, index) => !removeSet.has(String(index)));
  }
  if (isPlainObject(value)) {
    const next = {};
    for (const [k, v] of Object.entries(value)) {
      if (!removeSet.has(k)) next[k] = v;
    }
    return next;
  }
  return value;
}

export function simulateCleanup(metadata, { deleteKeys = [], pruneMap = {}, transformMap = {} } = {}) {
  const safeMeta = isPlainObject(metadata) ? metadata : {};
  const deleteSet = new Set(deleteKeys);
  const nextMetadata = {};
  const removedKeys = [];
  const prunedKeys = [];
  const transformedKeys = [];

  for (const [k, v] of Object.entries(safeMeta)) {
    if (deleteSet.has(k)) {
      removedKeys.push(k);
      continue;
    }
    let current = v;
    const subKeys = pruneMap[k];
    if (subKeys && (Array.isArray(subKeys) ? subKeys.length > 0 : subKeys.size > 0)) {
      const pruned = pruneSubtree(current, subKeys);
      prunedKeys.push({
        key: k,
        removedCount: Array.isArray(subKeys) ? subKeys.length : subKeys.size,
        beforeBytes: entryBytes(k, current),
        afterBytes: entryBytes(k, pruned),
      });
      current = pruned;
    }
    const transform = transformMap[k];
    if (typeof transform === 'function') {
      const beforeT = entryBytes(k, current);
      const next = transform(current);
      const afterT = entryBytes(k, next);
      if (afterT !== beforeT) {
        transformedKeys.push({ key: k, beforeBytes: beforeT, afterBytes: afterT });
      }
      current = next;
    }
    nextMetadata[k] = current;
  }

  const beforeBytes = utf8Bytes(safeMeta);
  const afterBytes = utf8Bytes(nextMetadata);
  const savedBytes = Math.max(0, beforeBytes - afterBytes);

  return {
    beforeBytes,
    afterBytes,
    savedBytes,
    beforeRatio: beforeBytes / LIMIT_BYTES,
    afterRatio: afterBytes / LIMIT_BYTES,
    remainingAfter: Math.max(0, LIMIT_BYTES - afterBytes),
    removedKeys,
    prunedKeys,
    transformedKeys,
    nextMetadata,
  };
}

export function analyzeItemsMetadata(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const selectedSet = new Set(options.selectedIds || []);
  const nsMap = new Map();
  const analyzedItems = [];
  let itemsWithMetadata = 0;

  for (const item of list) {
    const meta = isPlainObject(item?.metadata) ? item.metadata : {};
    const keys = Object.keys(meta);
    const bytes = keys.length ? utf8Bytes(meta) : 0;
    if (keys.length > 0) itemsWithMetadata += 1;

    const itemNamespaces = new Set();
    for (const [k, v] of Object.entries(meta)) {
      const ns = extractNamespace(k);
      itemNamespaces.add(ns);
      const kBytes = entryBytes(k, v);
      if (!nsMap.has(ns)) {
        const info = describeNamespace(ns);
        nsMap.set(ns, {
          namespace: ns,
          label: info.label,
          known: info.known,
          totalBytes: 0,
          entryCount: 0,
          itemIds: new Set(),
          keys: new Set(),
        });
      }
      const bucket = nsMap.get(ns);
      bucket.totalBytes += kBytes;
      bucket.entryCount += 1;
      bucket.itemIds.add(item.id);
      bucket.keys.add(k);
    }

    if (keys.length > 0 || selectedSet.has(item.id)) {
      const level = bytes > LIMIT_BYTES
        ? 'over'
        : bytes >= ITEM_DANGER_BYTES
          ? 'danger'
          : bytes >= ITEM_WARN_BYTES
            ? 'warn'
            : 'ok';
      analyzedItems.push({
        id: item.id,
        name: (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : `${item.type || 'ITEM'} (${String(item.id).slice(0, 6)})`,
        type: item.type || 'ITEM',
        layer: item.layer || '',
        bytes,
        ratio: bytes / LIMIT_BYTES,
        level,
        keyCount: keys.length,
        namespaces: [...itemNamespaces],
        isSelected: selectedSet.has(item.id),
        metadata: meta,
      });
    }
  }

  analyzedItems.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  const namespaces = [...nsMap.values()]
    .map(b => ({
      namespace: b.namespace,
      label: b.label,
      known: b.known,
      totalBytes: b.totalBytes,
      entryCount: b.entryCount,
      itemCount: b.itemIds.size,
      itemIds: [...b.itemIds],
      keys: [...b.keys].sort(),
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes || b.itemCount - a.itemCount);

  return {
    totalItems: list.length,
    itemsWithMetadata,
    maxItemBytes: analyzedItems[0]?.bytes ?? 0,
    heavyItems: analyzedItems,
    namespaces,
  };
}
