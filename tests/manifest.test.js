import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('manifest configures top-toolbar popover with unversioned URLs', async () => {
  const manifest = JSON.parse(await readFile(new URL('../public/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, '16KB Manager');
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.tool, undefined);
  assert.equal(manifest.action.popover, '/panel.html');
  assert.equal(manifest.background_url, '/index.html');
  assert.equal(manifest.icon, '/icon.svg');
  assert.equal(manifest.action.icon, '/icon.svg');

  const versionPattern = /v\d+\.\d+/i;
  for (const url of [manifest.icon, manifest.background_url, manifest.action.icon, manifest.action.popover]) {
    assert.equal(versionPattern.test(url), false, `URL should not contain a version: ${url}`);
  }
});

test('icon.svg is a valid 2x2 white silhouette vector', async () => {
  const svg = await readFile(new URL('../public/icon.svg', import.meta.url), 'utf8');
  assert.match(svg, /viewBox="0 0 64 64"/);
  assert.match(svg, /stroke="white"/);
  assert.equal(/<text\b/i.test(svg), false, 'Use pure vector paths instead of system-font <text>');
});
