#!/usr/bin/env node
// Incremental parallel uploader for `data/exports/viewer/packs/<slug>/<file>` -> Cloudflare R2 (`REQ-R2-01`).
// - Uploads `manifest.json`, `heightmap.bin`, `vectors.json`, and optional `buildings.json`
//   to R2 bucket `snowline-packs` under keys `packs/<slug>/<file>`.
// - Tracks uploaded file SHA-256 stamps in `data/cache/r2-upload-manifest.json` (gitignored)
//   so repeat runs skip unchanged objects immediately.
// - Supports fast parallel Cloudflare R2 REST API uploads (using `CLOUDFLARE_API_TOKEN` or
//   Wrangler's local OAuth config silently in-memory — NEVER prints or logs credentials!)
//   with optional `--via-wrangler` fallback (`wrangler r2 object put --remote`).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const viewerRoot = resolve(here, '..');
const repoRoot = resolve(viewerRoot, '..', '..');
const packsDir = resolve(repoRoot, 'data', 'exports', 'viewer', 'packs');
const stampPath = resolve(repoRoot, 'data', 'cache', 'r2-upload-manifest.json');

const DEFAULT_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '49f0ef8f15d646deb80a7e7d675a4910';
const DEFAULT_BUCKET = process.env.R2_BUCKET || 'snowline-packs';

const PACK_CONTENT_TYPES = {
  'manifest.json': 'application/json; charset=utf-8',
  'vectors.json': 'application/json; charset=utf-8',
  'buildings.json': 'application/json; charset=utf-8',
  'heightmap.bin': 'application/octet-stream',
};

const CACHE_CONTROL = 'public, max-age=86400';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const opts = {
    accountId: DEFAULT_ACCOUNT_ID,
    bucket: DEFAULT_BUCKET,
    concurrency: 10,
    force: false,
    dryRun: false,
    viaWrangler: false,
    limit: null,
    slugs: null,
    onlyFile: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--account-id' && argv[i + 1]) opts.accountId = argv[++i];
    else if (a === '--bucket' && argv[i + 1]) opts.bucket = argv[++i];
    else if (a === '--concurrency' && argv[i + 1]) {
      opts.concurrency = Math.max(1, parseInt(argv[++i], 10));
    } else if (a === '--limit' && argv[i + 1]) {
      opts.limit = Math.max(1, parseInt(argv[++i], 10));
    } else if (a === '--slugs' && argv[i + 1]) {
      opts.slugs = new Set(
        argv[++i]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else if (a === '--only' && argv[i + 1]) opts.onlyFile = argv[++i].trim();
    else if (a === '--force') opts.force = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--via-wrangler') opts.viaWrangler = true;
  }
  return opts;
}

function getWranglerConfigCandidates() {
  const candidates = [];
  if (process.env.WRANGLER_HOME) {
    candidates.push(join(process.env.WRANGLER_HOME, 'config', 'default.toml'));
  }
  if (process.env.XDG_CONFIG_HOME) {
    candidates.push(join(process.env.XDG_CONFIG_HOME, '.wrangler', 'config', 'default.toml'));
  }
  if (process.env.APPDATA) {
    candidates.push(join(process.env.APPDATA, 'xdg.config', '.wrangler', 'config', 'default.toml'));
  }
  const home = homedir();
  candidates.push(join(home, '.config', '.wrangler', 'config', 'default.toml'));
  candidates.push(join(home, 'Library', 'Preferences', '.wrangler', 'config', 'default.toml'));
  return candidates;
}

function readWranglerOAuthSilently() {
  for (const cfgPath of getWranglerConfigCandidates()) {
    if (!existsSync(cfgPath)) continue;
    try {
      const content = readFileSync(cfgPath, 'utf8');
      const tokenMatch = /^\s*oauth_token\s*=\s*"([^"]+)"/m.exec(content);
      const expMatch = /^\s*expiration_time\s*=\s*"([^"]+)"/m.exec(content);
      if (tokenMatch?.[1]) {
        const expiresMs = expMatch?.[1] ? Date.parse(expMatch[1]) : Infinity;
        return { token: tokenMatch[1], expiresMs };
      }
    } catch {
      // ignore unreadable candidate
    }
  }
  return null;
}

function runNpxWrangler(args, extraOpts = {}) {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return spawnSync(comspec, ['/d', '/s', '/c', 'npx', '--no-install', 'wrangler', ...args], {
      cwd: viewerRoot,
      ...extraOpts,
    });
  }
  return spawnSync('npx', ['--no-install', 'wrangler', ...args], {
    cwd: viewerRoot,
    ...extraOpts,
  });
}

function refreshWranglerSessionSilently() {
  runNpxWrangler(['whoami'], { stdio: 'ignore' });
}

function resolveBearerToken(forceRefresh = false) {
  if (process.env.CLOUDFLARE_API_TOKEN) {
    return process.env.CLOUDFLARE_API_TOKEN.trim();
  }
  if (forceRefresh) {
    refreshWranglerSessionSilently();
  }
  let oauth = readWranglerOAuthSilently();
  if (!oauth || (Number.isFinite(oauth.expiresMs) && oauth.expiresMs - Date.now() < 120_000)) {
    refreshWranglerSessionSilently();
    oauth = readWranglerOAuthSilently();
  }
  return oauth?.token ?? null;
}

function loadStampManifest() {
  if (!existsSync(stampPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(stampPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveStampManifest(stamps) {
  mkdirSync(dirname(stampPath), { recursive: true });
  const tmp = `${stampPath}.part`;
  writeFileSync(tmp, JSON.stringify(stamps), 'utf8');
  renameSync(tmp, stampPath);
}

function encodeR2ObjectPath(key) {
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function collectPackFiles(opts) {
  if (!existsSync(packsDir)) {
    throw new Error(`Packs directory not found: ${packsDir}`);
  }
  const slugDirs = readdirSync(packsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const items = [];
  for (const slug of slugDirs) {
    if (opts.slugs && !opts.slugs.has(slug)) continue;
    const dir = join(packsDir, slug);
    for (const [filename, contentType] of Object.entries(PACK_CONTENT_TYPES)) {
      if (opts.onlyFile && filename !== opts.onlyFile) continue;
      const fullPath = join(dir, filename);
      if (!existsSync(fullPath)) continue;
      const bytes = readFileSync(fullPath);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      items.push({
        slug,
        filename,
        key: `packs/${slug}/${filename}`,
        fullPath,
        contentType,
        size: bytes.length,
        sha256,
      });
    }
  }
  return items;
}

function uploadViaWranglerCli(bucket, item) {
  const res = runNpxWrangler(
    [
      'r2',
      'object',
      'put',
      `${bucket}/${item.key}`,
      '--file',
      item.fullPath,
      '--content-type',
      item.contentType,
      '--cache-control',
      CACHE_CONTROL,
      '--remote',
    ],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) {
    throw new Error(`wrangler put exited with code ${res.status}`);
  }
}

let globalRateLimitUntil = 0;
let lastRateLimitLogUntil = 0;

async function ensureFreshToken(tokenHolder) {
  if (Date.now() - tokenHolder.lastRefreshedAt < 60_000) {
    return tokenHolder.token;
  }
  if (!tokenHolder.refreshPromise) {
    tokenHolder.refreshPromise = Promise.resolve().then(() => {
      const fresh = resolveBearerToken(true);
      tokenHolder.lastRefreshedAt = Date.now();
      if (fresh) tokenHolder.token = fresh;
      tokenHolder.refreshPromise = null;
      return tokenHolder.token;
    });
  }
  return tokenHolder.refreshPromise;
}

async function uploadViaRestApi(accountId, bucket, item, tokenHolder, onPauseFlush) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects/${encodeR2ObjectPath(item.key)}`;
  const body = readFileSync(item.fullPath);

  let lastStatus = 0;
  let lastErr = 'unknown error';
  let errorAttempts = 0;
  let rateLimitWaits = 0;

  while (true) {
    const waitMs = globalRateLimitUntil - Date.now();
    if (waitMs > 0) {
      await sleep(waitMs + Math.floor(Math.random() * 250));
    }
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tokenHolder.token}`,
          'Content-Type': item.contentType,
          'Cache-Control': CACHE_CONTROL,
        },
        body,
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) return;

      lastStatus = res.status;
      if (res.status === 401 && errorAttempts < 3) {
        errorAttempts++;
        const fresh = await ensureFreshToken(tokenHolder);
        if (fresh) continue;
      }

      if (res.status === 429 && rateLimitWaits < 30) {
        rateLimitWaits++;
        lastErr = 'R2 API HTTP 429';
        const retryAfterSec = parseInt(res.headers.get('retry-after') ?? '', 10);
        const pauseMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(310_000, retryAfterSec * 1000)
            : Math.min(30_000, 12_000 + rateLimitWaits * 4_000);
        const until = Date.now() + pauseMs;
        if (until > globalRateLimitUntil) {
          globalRateLimitUntil = until;
        }
        if (globalRateLimitUntil > lastRateLimitLogUntil) {
          lastRateLimitLogUntil = globalRateLimitUntil;
          onPauseFlush?.();
          console.log(
            `R2 rate-limited (429), pausing all workers ~${(pauseMs / 1000).toFixed(0)}s...`,
          );
        }
        continue;
      }

      if (res.status >= 500 && errorAttempts < 6) {
        errorAttempts++;
        lastErr = `R2 API HTTP ${res.status}`;
        await sleep(500 * errorAttempts * errorAttempts);
        continue;
      }
      throw new Error(`R2 API HTTP ${res.status} for ${item.key}`);
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      if (lastStatus >= 400 && lastStatus < 500 && lastStatus !== 429 && lastStatus !== 401) {
        throw new Error(lastErr);
      }
      if (errorAttempts < 6) {
        errorAttempts++;
        await sleep(500 * errorAttempts * errorAttempts);
        continue;
      }
      throw new Error(`Failed after retries for ${item.key}: ${lastErr}`);
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const allItems = collectPackFiles(opts);
  const stamps = loadStampManifest();

  let pending = allItems.filter((item) => {
    if (opts.force) return true;
    const prev = stamps[item.key];
    return !prev || prev.sha256 !== item.sha256 || prev.size !== item.size;
  });

  const skippedCount = allItems.length - pending.length;
  if (opts.limit !== null) {
    pending = pending.slice(0, opts.limit);
  }

  const totalBytes = pending.reduce((acc, it) => acc + it.size, 0);
  const uniqueSlugs = new Set(allItems.map((it) => it.slug)).size;
  console.log(
    `R2 upload plan (${opts.bucket}): ${pending.length} to upload (${(totalBytes / (1024 * 1024)).toFixed(1)} MB), ${skippedCount} unchanged skipped, ${uniqueSlugs} total packs on disk`,
  );

  if (opts.dryRun || pending.length === 0) {
    console.log(opts.dryRun ? 'Dry run complete — no objects uploaded.' : 'All objects up to date.');
    return;
  }

  let useWrangler = opts.viaWrangler;
  const tokenHolder = { token: null, lastRefreshedAt: 0, refreshPromise: null };

  if (!useWrangler) {
    tokenHolder.token = resolveBearerToken(false);
    tokenHolder.lastRefreshedAt = Date.now();
    if (!tokenHolder.token) {
      console.log('No bearer token available for REST API; falling back to wrangler CLI.');
      useWrangler = true;
    }
  }

  const concurrency = useWrangler ? Math.min(opts.concurrency, 4) : opts.concurrency;
  let nextIdx = 0;
  let uploaded = 0;
  let failed = 0;
  let bytesUploaded = 0;
  let dirtySinceFlush = 0;

  const flushIfDirty = () => {
    if (dirtySinceFlush > 0) {
      dirtySinceFlush = 0;
      saveStampManifest(stamps);
    }
  };

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= pending.length) return;
      const item = pending[idx];
      try {
        if (useWrangler) {
          uploadViaWranglerCli(opts.bucket, item);
        } else {
          await uploadViaRestApi(opts.accountId, opts.bucket, item, tokenHolder, flushIfDirty);
        }
        stamps[item.key] = {
          size: item.size,
          sha256: item.sha256,
          uploadedAt: new Date().toISOString(),
        };
        uploaded++;
        bytesUploaded += item.size;
        dirtySinceFlush++;

        if (dirtySinceFlush >= 50) {
          dirtySinceFlush = 0;
          saveStampManifest(stamps);
        }
        if (uploaded % 100 === 0 || uploaded === pending.length) {
          const mb = (bytesUploaded / (1024 * 1024)).toFixed(1);
          const sec = ((Date.now() - t0) / 1000).toFixed(1);
          console.log(`R2 progress: ${uploaded}/${pending.length} objects (${mb} MB) in ${sec}s`);
        }
      } catch (err) {
        failed++;
        console.error(
          `R2 ERROR ${item.key}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, pending.length) }, () => worker());
  await Promise.all(workers);
  saveStampManifest(stamps);

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `R2 upload complete in ${elapsed}s: uploaded=${uploaded}, skipped=${skippedCount}, failed=${failed}, total_tracked=${Object.keys(stamps).length}`,
  );
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Fatal upload-r2 error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
