// Stages the built Vite bundle (`dist/`) + lightweight viewer metadata
// (`catalog.json`, `presets.json`, `sources.json`) into `dist-deploy/` ready for
// Cloudflare Workers Static Assets (`wrangler deploy`).
// 3D packs (`packs/*`) are NOT copied here — they are served directly from Cloudflare R2 (`snowline-packs`)
// via `src/worker.ts` (`REQ-R2-01`), keeping static deploys tiny (~10 files, ~3 s).

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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

function countFiles(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    total += entry.isDirectory() ? countFiles(join(dir, entry.name)) : 1;
  }
  return total;
}

console.log(
  `Staged lightweight Cloudflare Static Assets bundle (${countFiles(deployDir)} files, packs served via R2 snowline-packs) into ${deployDir}`,
);
