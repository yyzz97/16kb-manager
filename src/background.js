import {
  LIMIT_BYTES,
  BADGE_WARN_RATIO,
  BADGE_DANGER_RATIO,
  ACTIVITY_CHANNEL,
} from './constants.js';
import { utf8Bytes, isPlainObject } from './analyzer.js';

const DEFAULT_META_DEBOUNCE_MS = 1000;

function diffNewChangedKeys(prevMeta, nextMeta, alreadyActive) {
  const added = [];
  if (!isPlainObject(prevMeta) || !isPlainObject(nextMeta)) return added;
  for (const key of Object.keys(nextMeta)) {
    if (alreadyActive.has(key)) continue;
    const prevVal = prevMeta[key];
    const nextVal = nextMeta[key];
    if (prevVal === nextVal) continue;
    if (!Object.prototype.hasOwnProperty.call(prevMeta, key)
        || JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
      added.push(key);
    }
  }
  return added;
}

export function computeBadgeState(sceneBytes, roomBytes, limit = LIMIT_BYTES) {
  const maxBytes = Math.max(sceneBytes || 0, roomBytes || 0);
  const ratio = limit > 0 ? maxBytes / limit : 0;
  if (ratio >= 1) {
    return { text: '满!', color: '#d9383a' };
  }
  if (ratio >= BADGE_DANGER_RATIO) {
    return { text: `${Math.round(ratio * 100)}%`, color: '#d9383a' };
  }
  if (ratio >= BADGE_WARN_RATIO) {
    return { text: `${Math.round(ratio * 100)}%`, color: '#c87d1a' };
  }
  return { text: undefined, color: undefined };
}

export function startBackgroundMonitor(OBR, options = {}) {
  const debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : DEFAULT_META_DEBOUNCE_MS;
  const removers = [];
  const gmRemovers = [];
  let closed = false;
  let isGm = false;
  let popoverOpen = false;
  let sceneReady = false;
  let sceneBytes = 0;
  let roomBytes = 0;
  let prevSceneMeta = null;
  let prevRoomMeta = null;
  let pendingSceneMeta = null;
  let pendingRoomMeta = null;
  const activeSceneKeys = new Set();
  const activeRoomKeys = new Set();
  let sceneTimer = null;
  let roomTimer = null;
  let badgeTimer = null;
  let lastBadgeKey = '';

  function publishActivity() {
    if (closed || !isGm) return;
    void OBR.broadcast.sendMessage(
      ACTIVITY_CHANNEL,
      {
        kind: 'activity-state',
        sceneKeys: [...activeSceneKeys],
        roomKeys: [...activeRoomKeys],
      },
      { destination: 'LOCAL' },
    ).catch(() => {});
  }

  function applyBadgeNow() {
    if (closed) return;
    const next = isGm ? computeBadgeState(sceneReady ? sceneBytes : 0, roomBytes) : { text: undefined, color: undefined };
    const key = `${next.text ?? ''}|${next.color ?? ''}`;
    if (key === lastBadgeKey) return;
    lastBadgeKey = key;
    void OBR.action.setBadgeText(next.text).catch(() => {});
    if (next.color) {
      void OBR.action.setBadgeBackgroundColor(next.color).catch(() => {});
    }
  }

  function scheduleBadgeUpdate(delayMs = 50) {
    if (closed) return;
    clearTimeout(badgeTimer);
    if (delayMs <= 0) {
      applyBadgeNow();
      return;
    }
    badgeTimer = setTimeout(applyBadgeNow, delayMs);
  }

  function clearMetaTimers() {
    clearTimeout(sceneTimer);
    clearTimeout(roomTimer);
    sceneTimer = null;
    roomTimer = null;
    pendingSceneMeta = null;
    pendingRoomMeta = null;
  }

  function stopGmWatchers() {
    clearMetaTimers();
    while (gmRemovers.length > 0) {
      const remove = gmRemovers.pop();
      try { remove(); } catch {}
    }
    popoverOpen = false;
    sceneReady = false;
    sceneBytes = 0;
    roomBytes = 0;
    prevSceneMeta = null;
    prevRoomMeta = null;
    activeSceneKeys.clear();
    activeRoomKeys.clear();
    scheduleBadgeUpdate(0);
  }

  function processSceneMeta(meta, trackChanges) {
    if (closed || !isGm) return;
    const safe = isPlainObject(meta) ? meta : {};
    let addedNew = false;
    if (trackChanges && prevSceneMeta) {
      const added = diffNewChangedKeys(prevSceneMeta, safe, activeSceneKeys);
      if (added.length > 0) {
        for (const k of added) activeSceneKeys.add(k);
        addedNew = true;
      }
    }
    prevSceneMeta = safe;
    sceneBytes = utf8Bytes(safe);
    scheduleBadgeUpdate();
    if (addedNew && popoverOpen) {
      publishActivity();
    }
  }

  function processRoomMeta(meta, trackChanges) {
    if (closed || !isGm) return;
    const safe = isPlainObject(meta) ? meta : {};
    let addedNew = false;
    if (trackChanges && prevRoomMeta) {
      const added = diffNewChangedKeys(prevRoomMeta, safe, activeRoomKeys);
      if (added.length > 0) {
        for (const k of added) activeRoomKeys.add(k);
        addedNew = true;
      }
    }
    prevRoomMeta = safe;
    roomBytes = utf8Bytes(safe);
    scheduleBadgeUpdate();
    if (addedNew && popoverOpen) {
      publishActivity();
    }
  }

  function scheduleSceneMeta(meta) {
    if (closed || !isGm || !sceneReady) return;
    pendingSceneMeta = meta;
    clearTimeout(sceneTimer);
    if (debounceMs <= 0) {
      const next = pendingSceneMeta;
      pendingSceneMeta = null;
      processSceneMeta(next, true);
      return;
    }
    sceneTimer = setTimeout(() => {
      sceneTimer = null;
      if (closed || !isGm || !sceneReady || pendingSceneMeta === null) return;
      const next = pendingSceneMeta;
      pendingSceneMeta = null;
      processSceneMeta(next, true);
    }, debounceMs);
  }

  function scheduleRoomMeta(meta) {
    if (closed || !isGm) return;
    pendingRoomMeta = meta;
    clearTimeout(roomTimer);
    if (debounceMs <= 0) {
      const next = pendingRoomMeta;
      pendingRoomMeta = null;
      processRoomMeta(next, true);
      return;
    }
    roomTimer = setTimeout(() => {
      roomTimer = null;
      if (closed || !isGm || pendingRoomMeta === null) return;
      const next = pendingRoomMeta;
      pendingRoomMeta = null;
      processRoomMeta(next, true);
    }, debounceMs);
  }

  async function syncScene(ready) {
    if (!isGm) return;
    clearTimeout(sceneTimer);
    sceneTimer = null;
    pendingSceneMeta = null;
    sceneReady = ready;
    activeSceneKeys.clear();
    prevSceneMeta = null;
    sceneBytes = 0;
    if (!ready) {
      scheduleBadgeUpdate();
      if (popoverOpen) publishActivity();
      return;
    }
    try {
      const meta = await OBR.scene.getMetadata();
      if (closed || !isGm || !sceneReady) return;
      processSceneMeta(meta, false);
    } catch {
      // Scene may have closed mid-flight
    }
  }

  async function startGmWatchers() {
    stopGmWatchers();
    if (closed || !isGm) return;

    if (typeof OBR.action?.isOpen === 'function') {
      popoverOpen = await OBR.action.isOpen().catch(() => false);
    }
    if (typeof OBR.action?.onOpenChange === 'function') {
      gmRemovers.push(
        OBR.action.onOpenChange(open => {
          popoverOpen = Boolean(open);
          if (popoverOpen && isGm) {
            publishActivity();
          }
        }),
      );
    }

    gmRemovers.push(
      OBR.scene.onReadyChange(nextReady => {
        void syncScene(nextReady);
      }),
      OBR.scene.onMetadataChange(meta => {
        scheduleSceneMeta(meta);
      }),
      OBR.room.onMetadataChange(meta => {
        scheduleRoomMeta(meta);
      }),
      OBR.broadcast.onMessage(ACTIVITY_CHANNEL, ({ data }) => {
        if (isGm && data?.request === 'activity') {
          publishActivity();
        }
      }),
    );

    const [ready, roomMeta] = await Promise.all([
      OBR.scene.isReady(),
      OBR.room.getMetadata(),
    ]);
    if (closed || !isGm) return;
    processRoomMeta(roomMeta, false);
    await syncScene(ready);
    scheduleBadgeUpdate(0);
  }

  OBR.onReady(async () => {
    try {
      const role = await OBR.player.getRole();
      if (closed) return;
      isGm = role === 'GM';

      removers.push(
        OBR.player.onChange(player => {
          const nextGm = player.role === 'GM';
          if (nextGm === isGm) return;
          isGm = nextGm;
          if (isGm) void startGmWatchers();
          else stopGmWatchers();
        }),
      );

      if (isGm) {
        await startGmWatchers();
      } else {
        scheduleBadgeUpdate(0);
      }
    } catch (error) {
      console.warn('[16kb-manager] 后台监控初始化失败', error);
    }
  });

  return () => {
    closed = true;
    clearTimeout(badgeTimer);
    stopGmWatchers();
    for (const remove of removers) remove();
  };
}
