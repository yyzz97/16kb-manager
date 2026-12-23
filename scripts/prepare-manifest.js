import { readFile, writeFile } from 'node:fs/promises';

const file = new URL('../dist/manifest.json', import.meta.url);
const manifest = JSON.parse(await readFile(file, 'utf8'));
const rawBase = (process.env.HOSTED_BASE_URL || '').trim();

if (rawBase) {
  const normalizedBase = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  manifest.icon = new URL('icon.svg', normalizedBase).href;
  manifest.action.icon = manifest.icon;
  manifest.background_url = new URL('index.html', normalizedBase).href;
  manifest.action.popover = new URL('panel.html', normalizedBase).href;
} else {
  manifest.icon = './icon.svg';
  manifest.action.icon = manifest.icon;
  manifest.background_url = './index.html';
  manifest.action.popover = './panel.html';
}

await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
