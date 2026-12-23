import test from 'node:test';
import assert from 'node:assert/strict';
import { startBackgroundMonitor } from '../src/background.js';

function createBackgroundObr(initialRole) {
  let readyCb = null;
  let playerChangeCb = null;
  const calls = {
    sceneGetMetadata: 0,
    roomGetMetadata: 0,
    sceneOnMetadataChange: 0,
    roomOnMetadataChange: 0,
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
      async getMetadata() { calls.sceneGetMetadata += 1; return {}; },
      onReadyChange() { return () => {}; },
      onMetadataChange() { calls.sceneOnMetadataChange += 1; return () => {}; },
    },
    room: {
      async getMetadata() { calls.roomGetMetadata += 1; return {}; },
      onMetadataChange() { calls.roomOnMetadataChange += 1; return () => {}; },
    },
    action: {
      async setBadgeText() {},
      async setBadgeBackgroundColor() {},
    },
    broadcast: {
      onMessage() { return () => {}; },
      async sendMessage() {},
    },
    async triggerReady() { await readyCb?.(); },
    triggerRole(role) { playerChangeCb?.({ role }); },
  };
  return obr;
}

test('background monitor does not read or subscribe to metadata for PLAYER role', async () => {
  const obr = createBackgroundObr('PLAYER');
  const stop = startBackgroundMonitor(obr);
  await obr.triggerReady();
  assert.equal(obr.calls.sceneGetMetadata, 0);
  assert.equal(obr.calls.roomGetMetadata, 0);
  assert.equal(obr.calls.sceneOnMetadataChange, 0);
  assert.equal(obr.calls.roomOnMetadataChange, 0);
  stop();
});

test('background monitor subscribes and reads metadata for GM role', async () => {
  const obr = createBackgroundObr('GM');
  const stop = startBackgroundMonitor(obr);
  await obr.triggerReady();
  assert.equal(obr.calls.sceneGetMetadata, 1);
  assert.equal(obr.calls.roomGetMetadata, 1);
  assert.equal(obr.calls.sceneOnMetadataChange, 1);
  assert.equal(obr.calls.roomOnMetadataChange, 1);
  stop();
});
