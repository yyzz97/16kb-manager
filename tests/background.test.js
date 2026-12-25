import test from 'node:test';
import assert from 'node:assert/strict';
import { startBackgroundMonitor } from '../src/background.js';

function createBackgroundObr(initialRole, { popoverInitiallyOpen = false } = {}) {
  let readyCb = null;
  let playerChangeCb = null;
  let sceneMetaCb = null;
  let roomMetaCb = null;
  let openChangeCb = null;
  let broadcastCb = null;
  const calls = {
    sceneGetMetadata: 0,
    roomGetMetadata: 0,
    sceneOnMetadataChange: 0,
    roomOnMetadataChange: 0,
    broadcastSend: [],
    badgeText: [],
  };
  const obr = {
    calls,
    onReady(cb) { readyCb = cb; },
    player: {
      async getRole() { return initialRole; },
      onChange(cb) { playerChangeCb = cb; return () => {}; },
    },
    scene: {
      async isReady() { return true; },
      async getMetadata() { calls.sceneGetMetadata += 1; return { 'init/k': 1 }; },
      onReadyChange() { return () => {}; },
      onMetadataChange(cb) {
        calls.sceneOnMetadataChange += 1;
        sceneMetaCb = cb;
        return () => { sceneMetaCb = null; };
      },
    },
    room: {
      async getMetadata() { calls.roomGetMetadata += 1; return {}; },
      onMetadataChange(cb) {
        calls.roomOnMetadataChange += 1;
        roomMetaCb = cb;
        return () => { roomMetaCb = null; };
      },
    },
    action: {
      async isOpen() { return popoverInitiallyOpen; },
      onOpenChange(cb) { openChangeCb = cb; return () => { openChangeCb = null; }; },
      async setBadgeText(text) { calls.badgeText.push(text); },
      async setBadgeBackgroundColor() {},
    },
    broadcast: {
      onMessage(_ch, cb) { broadcastCb = cb; return () => { broadcastCb = null; }; },
      async sendMessage(channel, data, options) {
        calls.broadcastSend.push({ channel, data, options });
      },
    },
    async triggerReady() { await readyCb?.(); },
    triggerRole(role) { playerChangeCb?.({ role }); },
    emitSceneMeta(meta) { sceneMetaCb?.(meta); },
    emitRoomMeta(meta) { roomMetaCb?.(meta); },
    emitOpenChange(open) { openChangeCb?.(open); },
    emitBroadcast(data) { broadcastCb?.({ data }); },
  };
  return obr;
}

test('background monitor does not read or subscribe to metadata for PLAYER role', async () => {
  const obr = createBackgroundObr('PLAYER');
  const stop = startBackgroundMonitor(obr, { debounceMs: 10 });
  await obr.triggerReady();
  assert.equal(obr.calls.sceneGetMetadata, 0);
  assert.equal(obr.calls.roomGetMetadata, 0);
  assert.equal(obr.calls.sceneOnMetadataChange, 0);
  assert.equal(obr.calls.roomOnMetadataChange, 0);
  stop();
});

test('background monitor subscribes and reads metadata for GM role', async () => {
  const obr = createBackgroundObr('GM');
  const stop = startBackgroundMonitor(obr, { debounceMs: 10 });
  await obr.triggerReady();
  assert.equal(obr.calls.sceneGetMetadata, 1);
  assert.equal(obr.calls.roomGetMetadata, 1);
  assert.equal(obr.calls.sceneOnMetadataChange, 1);
  assert.equal(obr.calls.roomOnMetadataChange, 1);
  stop();
});

test('background monitor sends zero broadcasts during metadata bursts while popover is closed', async () => {
  const obr = createBackgroundObr('GM', { popoverInitiallyOpen: false });
  const stop = startBackgroundMonitor(obr, { debounceMs: 25 });
  await obr.triggerReady();

  // Simulate 30 rapid metadata updates from another extension
  for (let i = 0; i < 30; i += 1) {
    obr.emitSceneMeta({ 'init/k': 1, 'noisy/ext': i });
  }
  await new Promise(r => setTimeout(r, 60));

  // Popover is closed -> ZERO broadcasts sent!
  assert.equal(obr.calls.broadcastSend.length, 0);

  // When popover opens, accumulated active keys are published once
  obr.emitOpenChange(true);
  assert.equal(obr.calls.broadcastSend.length, 1);
  assert.deepEqual(obr.calls.broadcastSend[0].data.sceneKeys, ['noisy/ext']);

  // Further updates to already-active 'noisy/ext' do NOT spam broadcasts even while open
  obr.emitSceneMeta({ 'init/k': 1, 'noisy/ext': 999 });
  await new Promise(r => setTimeout(r, 60));
  assert.equal(obr.calls.broadcastSend.length, 1);

  stop();
});
