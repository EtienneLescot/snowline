// Stages the built Vite bundle (`dist/`) + pre-exported viewer data (`../../data/exports/viewer/`)
// into `dist-deploy/` ready for Cloudflare Workers Static Assets (`wrangler deploy`).

import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const viewerRoot = resolve(here, '..');
const distDir = resolve(viewerRoot, 'dist');
const dataExportsDir = resolve(viewerRoot, '..', '..', 'data', 'exports', 'viewer');
const deployDir = resolve(viewerRoot, 'dist-deploy');

if (!existsSync(distDir)) {
  console.error('Missing apps/viewer/dist — run `npm run build` first.');
  process.exit(1);
}
if (!existsSync(resolve(dataExportsDir, 'catalog.json'))) {
  console.error('Missing data/exports/viewer/catalog.json — run `snowline export-catalog` first.');
  process.exit(1);
}

rmSync(deployDir, { recursive: true, force: true });
mkdirSync(deployDir, { recursive: true });
cpSync(distDir, deployDir, { recursive: true });
for (const f of ['catalog.json', 'presets.json', 'sources.json']) {
  const src = resolve(dataExportsDir, f);
  if (existsSync(src)) cpSync(src, resolve(deployDir, f));
}
const packsSrc = resolve(dataExportsDir, 'packs');
if (existsSync(packsSrc)) {
  cpSync(packsSrc, resolve(deployDir, 'packs'), { recursive: true });
}
console.log(`Staged static Cloudflare bundle into ${deployDir}`);
