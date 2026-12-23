import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('public/manifest.json', root), 'utf8'));

if (!manifest.action || typeof manifest.action.popover !== 'string') {
  throw new Error('Manifest action popover missing');
}
if (manifest.tool) {
  throw new Error('Unexpected right-toolbar tool manifest entry');
}

const versionPattern = /v\d+\.\d+/i;
for (const url of [manifest.icon, manifest.background_url, manifest.action.icon, manifest.action.popover]) {
  if (typeof url !== 'string' || !url) throw new Error('Manifest URL field missing');
  if (versionPattern.test(url)) throw new Error(`Manifest URL must be unversioned: ${url}`);
}

const sourceDir = new URL('src/', root);
for (const file of await readdir(sourceDir)) {
  if (!file.endsWith('.js')) continue;
  const result = spawnSync(process.execPath, ['--check', fileURLToPath(new URL(`src/${file}`, root))], {
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log('manifest and JavaScript syntax OK');
