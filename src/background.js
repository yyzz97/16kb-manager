import {
  LIMIT_BYTES,
  BADGE_WARN_RATIO,
  BADGE_DANGER_RATIO,
  ACTIVITY_CHANNEL,
} from './constants.js';
import { utf8Bytes, isPlainObject } from './analyzer.js';

function diffChangedKeys(prevMeta, nextMeta) {
  const changed = [];
  if (!isPlainObject(prevMeta) || !isPlainObject(nextMeta)) return changed;
  for (const key of Object.keys(nextMeta)) {
    if (!Object.prototype.hasOwnProperty.call(prevMeta, key)
        || JSON.stringify(prevMeta[key]) !== JSON.stringify(nextMeta[key])) {
      changed.push(key);
    }
  }
  return changed;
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

export function startBackgroundMonitor(OBR) {
  const removers = [];
  const gmRemovers = [];
  let closed = false;
  let isGm = false;
  let sceneReady = false;
  let sceneBytes = 0;
  let roomBytes = 0;
  let prevSceneMeta = null;
  let prevRoomMeta = null;
  const activeSceneKeys = new Set();
  const activeRoomKeys = new Set();
  let badgeTimer = null;
  let lastBadgeKey = '';

  function publishActivity() {
    if (!isGm) return;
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

  function scheduleBadgeUpdate() {
    if (closed) return;
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
      if (closed) return;
      const next = isGm ? computeBadgeState(sceneReady ? sceneBytes : 0, roomBytes) : { text: undefined, color: undefined };
      const key = `${next.text ?? ''}|${next.color ?? ''}`;
      if (key === lastBadgeKey) return;
      lastBadgeKey = key;
      void OBR.action.setBadgeText(next.text).catch(() => {});
      if (next.color) {
        void OBR.action.setBadgeBackgroundColor(next.color).catch(() => {});
      }
    }, 250);
  }

  function stopGmWatchers() {
    while (gmRemovers.length > 0) {
      const remove = gmRemovers.pop();
      try { remove(); } catch {}
    }
    sceneReady = false;
    sceneBytes = 0;
    roomBytes = 0;
    prevSceneMeta = null;
    prevRoomMeta = null;
    activeSceneKeys.clear();
    activeRoomKeys.clear();
    scheduleBadgeUpdate();
  }

  function handleSceneMeta(meta, trackChanges) {
    if (!isGm) return;
    const safe = isPlainObject(meta) ? meta : {};
    if (trackChanges && prevSceneMeta) {
      const changed = diffChangedKeys(prevSceneMeta, safe);
      if (changed.length > 0) {
        for (const k of changed) activeSceneKeys.add(k);
        publishActivity();
      }
    }
    prevSceneMeta = safe;
    sceneBytes = utf8Bytes(safe);
    scheduleBadgeUpdate();
  }

  function handleRoomMeta(meta, trackChanges) {
    if (!isGm) return;
    const safe = isPlainObject(meta) ? meta : {};
    if (trackChanges && prevRoomMeta) {
      const changed = diffChangedKeys(prevRoomMeta, safe);
      if (changed.length > 0) {
        for (const k of changed) activeRoomKeys.add(k);
        publishActivity();
      }
    }
    prevRoomMeta = safe;
    roomBytes = utf8Bytes(safe);
    scheduleBadgeUpdate();
  }

  async function syncScene(ready) {
    if (!isGm) return;
    sceneReady = ready;
    activeSceneKeys.clear();
    prevSceneMeta = null;
    sceneBytes = 0;
    if (!ready) {
      scheduleBadgeUpdate();
      publishActivity();
      return;
    }
    try {
      const meta = await OBR.scene.getMetadata();
      if (closed || !isGm || !sceneReady) return;
      handleSceneMeta(meta, false);
    } catch {
      // Scene may have closed mid-flight
    }
  }

  async function startGmWatchers() {
    stopGmWatchers();
    if (closed || !isGm) return;

    gmRemovers.push(
      OBR.scene.onReadyChange(nextReady => {
        void syncScene(nextReady);
      }),
      OBR.scene.onMetadataChange(meta => {
        if (!isGm || !sceneReady) return;
        handleSceneMeta(meta, true);
      }),
      OBR.room.onMetadataChange(meta => {
        if (!isGm) return;
        handleRoomMeta(meta, true);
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
    handleRoomMeta(roomMeta, false);
    await syncScene(ready);
    scheduleBadgeUpdate();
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
        scheduleBadgeUpdate();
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
