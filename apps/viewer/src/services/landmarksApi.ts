// Tier 2 Asynchronous OSM Villages & Summits Overpass Client (`REQ-LMK-02`, SDD v1.6.3).
// - Lightweight Overpass query (`place=town|village|suburb|hamlet` + `natural=peak`, NO `locality`).
// - 3 mirrors with sequential 1-at-a-time queue, polite spacing, 429/504 backoff, and 8 s timeout.
// - Two-tier cache: in-memory Map + 30-day LRU `localStorage` (`snowline.landmarks.v1:<slug>`, max 120 domains).
// - Never throws or blocks initial 3D loading; gracefully returns `[]` on any error or abort.

import {
  enuDomainBboxGeo,
  geoToEnu,
  hasValidGeoOrigin,
  sampleHeightmapBilinear,
  type GeoBbox,
} from '../geo/enu';
import type { DomainLandmark3D } from '../geo/landmarks';
import type { Loaded3DPack } from '../types';

export const LANDMARKS_OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
] as const;

export const LANDMARKS_CACHE_PREFIX = 'snowline.landmarks.v1:';
export const LANDMARKS_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const LANDMARKS_CACHE_MAX_DOMAINS = 120;

const OVERPASS_TIMEOUT_MS = 8_000;
const OVERPASS_MIN_SPACING_MS = 350;
const DEFAULT_RETRY_BASE_DELAY_MS = 500;
const BOUNDS_MARGIN_M = 150;

const PLACE_PRIORITY: Record<string, number> = {
  town: 95,
  village: 90,
  suburb: 84,
  hamlet: 78,
};

export interface OverpassLandmarkNode {
  type?: string;
  id: number | string;
  lat?: number;
  lon?: number;
  tags?: Record<string, string | undefined>;
}

export interface FetchLandmarksOptions {
  /** Override polite spacing between sequential Overpass calls in ms (default `350`). */
  spacingMs?: number;
  /** Override base retry backoff delay in ms after HTTP `429`/`504` (default `500`). */
  retryBaseDelayMs?: number;
  /** Override per-request timeout in ms (default `8000`). */
  timeoutMs?: number;
}

interface CachedLandmarksRecord {
  savedAt: number;
  lastAccessedAt: number;
  expiresAt: number;
  landmarks: DomainLandmark3D[];
}

class LandmarksOverpassHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(status: number, retryAfterMs?: number) {
    super(`Overpass HTTP ${status}`);
    this.name = 'LandmarksOverpassHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const memoryCache = new Map<string, CachedLandmarksRecord>();
const inFlightMap = new Map<string, Promise<DomainLandmark3D[]>>();

// Strict sequential queue (`1` request at a time)
let activeCount = 0;
let lastFinishMs = 0;
const queueWaiters: Array<() => void> = [];

function makeAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return signal?.aborted ? Promise.reject(makeAbortError()) : Promise.resolve();
  }
  if (signal?.aborted) return Promise.reject(makeAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function acquireQueueSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(makeAbortError());
  if (activeCount < 1) {
    activeCount++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onGrant = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      activeCount++;
      resolve();
    };
    const onAbort = () => {
      const idx = queueWaiters.indexOf(onGrant);
      if (idx >= 0) queueWaiters.splice(idx, 1);
      reject(makeAbortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    queueWaiters.push(onGrant);
  });
}

function releaseQueueSlot(): void {
  activeCount = Math.max(0, activeCount - 1);
  const next = queueWaiters.shift();
  if (next) next();
}

/** Builds the lightweight Overpass QL query for places (`town|village|suburb|hamlet`) and peaks. */
export function buildOverpassLandmarksQuery(bbox: GeoBbox): string {
  const box = `${bbox.south.toFixed(5)},${bbox.west.toFixed(5)},${bbox.north.toFixed(5)},${bbox.east.toFixed(5)}`;
  return `[out:json][timeout:8][maxsize:2097152];(node["place"~"^(town|village|suburb|hamlet)$"]["name"](${box});node["natural"="peak"]["name"](${box}););out body;`;
}

function parseOsmElevationM(rawEle: string | undefined): number | null {
  if (!rawEle) return null;
  const cleaned = rawEle.trim().toLowerCase().replace(/\s+/g, '').replace(/,/g, '.');
  const match = cleaned.match(/^([+-]?\d+(?:\.\d+)?)(m|meter|meters|metre|metres|ft|feet|foot|')?$/);
  if (!match) return null;
  let val = parseFloat(match[1]);
  if (!Number.isFinite(val)) return null;
  const unit = match[2] ?? 'm';
  if (unit === 'ft' || unit === 'feet' || unit === 'foot' || unit === "'") {
    val *= 0.3048;
  }
  if (val < 150 || val > 8900) return null;
  return Math.round(val);
}

/** Projects raw Overpass place & peak nodes into `DomainLandmark3D[]` in local ENU coordinates. */
export function parseOverpassLandmarks(
  elements: OverpassLandmarkNode[],
  pack: Loaded3DPack,
): DomainLandmark3D[] {
  if (!hasValidGeoOrigin(pack.manifest) || !Array.isArray(elements) || elements.length === 0) {
    return [];
  }

  const originLat = pack.manifest.origin_lat!;
  const originLon = pack.manifest.origin_lon!;
  const widthXM = pack.manifest.bounds_m.width_x_m;
  const depthZM = pack.manifest.bounds_m.depth_z_m;
  const halfW = widthXM * 0.5;
  const halfD = depthZM * 0.5;
  const maxX = halfW + BOUNDS_MARGIN_M;
  const maxZ = halfD + BOUNDS_MARGIN_M;
  const minY = pack.manifest.bounds_m.skiable_min_y_m;
  const maxY = pack.manifest.bounds_m.skiable_max_y_m;
  const spanY = Math.max(200, maxY - minY);

  const seenIds = new Set<string>();
  const landmarks: DomainLandmark3D[] = [];

  for (const el of elements) {
    if (el.type && el.type !== 'node') continue;
    if (
      typeof el.lat !== 'number' ||
      typeof el.lon !== 'number' ||
      !Number.isFinite(el.lat) ||
      !Number.isFinite(el.lon)
    ) {
      continue;
    }
    const tags = el.tags;
    if (!tags) continue;
    const rawName = tags.name?.trim();
    if (!rawName || rawName.length < 2 || rawName.length > 48) continue;

    const enu = geoToEnu(originLat, originLon, el.lat, el.lon);
    if (Math.abs(enu.xM) > maxX || Math.abs(enu.zM) > maxZ) continue;

    const clampedX = Math.max(-halfW, Math.min(halfW, enu.xM));
    const clampedZ = Math.max(-halfD, Math.min(halfD, enu.zM));
    const elevM = sampleHeightmapBilinear(
      pack.elevations,
      pack.manifest.heightmap.grid_x,
      pack.manifest.heightmap.grid_z,
      widthXM,
      depthZM,
      clampedX,
      clampedZ,
    );

    const place = (tags.place ?? '').trim().toLowerCase();
    const placeBasePriority = PLACE_PRIORITY[place];
    const hasWiki = Boolean(tags.wikidata || tags.wikipedia);

    if (placeBasePriority !== undefined) {
      const id = `osm:place:${el.id}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      landmarks.push({
        id,
        name: rawName,
        kind: 'village',
        xM: Math.round(enu.xM * 10) / 10,
        zM: Math.round(enu.zM * 10) / 10,
        elevM: Math.round(elevM * 10) / 10,
        priority: Math.min(97, placeBasePriority + (hasWiki ? 2 : 0)),
        source: 'osm',
      });
      continue;
    }

    if ((tags.natural ?? '').trim().toLowerCase() === 'peak') {
      const id = `osm:peak:${el.id}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const parsedEle = parseOsmElevationM(tags.ele);
      const displayElevM = parsedEle ?? Math.round(elevM);
      const relAlt = Math.max(0, Math.min(1.4, (displayElevM - minY) / spanY));
      const prominenceM = parseOsmElevationM(tags.prominence) ?? 0;
      const prominenceBonus = prominenceM >= 300 ? 4 : prominenceM >= 150 ? 2 : 0;
      const priority = Math.max(
        50,
        Math.min(74, Math.round(50 + relAlt * 10 + (hasWiki ? 6 : 0) + prominenceBonus)),
      );

      landmarks.push({
        id,
        name: rawName,
        kind: 'peak',
        xM: Math.round(enu.xM * 10) / 10,
        zM: Math.round(enu.zM * 10) / 10,
        elevM: Math.round(elevM * 10) / 10,
        displayElevM,
        priority,
        source: 'osm',
      });
    }
  }

  landmarks.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  return landmarks;
}

function readLocalStorageCache(key: string): CachedLandmarksRecord | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedLandmarksRecord>;
    if (!parsed || !Array.isArray(parsed.landmarks) || typeof parsed.expiresAt !== 'number') {
      localStorage.removeItem(key);
      return null;
    }
    const now = Date.now();
    if (now > parsed.expiresAt) {
      localStorage.removeItem(key);
      return null;
    }
    const record: CachedLandmarksRecord = {
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : now,
      lastAccessedAt: now,
      expiresAt: parsed.expiresAt,
      landmarks: parsed.landmarks,
    };
    try {
      localStorage.setItem(key, JSON.stringify(record));
    } catch {
      /* ignore LRU touch failures */
    }
    return record;
  } catch {
    return null;
  }
}

function enforceLocalStorageLruCap(keepMax = LANDMARKS_CACHE_MAX_DOMAINS): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries: Array<{ key: string; lastAccessedAt: number }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(LANDMARKS_CACHE_PREFIX)) continue;
      try {
        const raw = localStorage.getItem(k);
        const rec = raw ? (JSON.parse(raw) as Partial<CachedLandmarksRecord>) : null;
        const ts =
          typeof rec?.lastAccessedAt === 'number'
            ? rec.lastAccessedAt
            : typeof rec?.savedAt === 'number'
              ? rec.savedAt
              : 0;
        entries.push({ key: k, lastAccessedAt: ts });
      } catch {
        localStorage.removeItem(k);
      }
    }
    if (entries.length <= keepMax) return;
    entries.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    const excess = entries.length - keepMax;
    for (let i = 0; i < excess; i++) {
      localStorage.removeItem(entries[i].key);
    }
  } catch {
    /* ignore */
  }
}

function writeLocalStorageCache(key: string, record: CachedLandmarksRecord): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const serialized = JSON.stringify(record);
    try {
      localStorage.setItem(key, serialized);
    } catch {
      // QuotaExceededError: evict 5 oldest landmark entries and retry once
      enforceLocalStorageLruCap(Math.max(1, LANDMARKS_CACHE_MAX_DOMAINS - 5));
      try {
        localStorage.setItem(key, serialized);
      } catch {
        return;
      }
    }
    enforceLocalStorageLruCap(LANDMARKS_CACHE_MAX_DOMAINS);
  } catch {
    /* degrade silently to memory cache */
  }
}

async function fetchOverpassEndpoint(
  url: string,
  query: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ elements?: OverpassLandmarkNode[] }> {
  if (signal?.aborted) throw makeAbortError();

  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const retryHeader = res.headers.get('retry-after');
      const retrySec = retryHeader ? parseFloat(retryHeader) : NaN;
      const retryAfterMs =
        Number.isFinite(retrySec) && retrySec > 0
          ? Math.min(3000, Math.round(retrySec * 1000))
          : undefined;
      throw new LandmarksOverpassHttpError(res.status, retryAfterMs);
    }
    return (await res.json()) as { elements?: OverpassLandmarkNode[] };
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

function isRetryableStatus(err: unknown): err is LandmarksOverpassHttpError {
  return err instanceof LandmarksOverpassHttpError && (err.status === 429 || err.status === 504);
}

async function fetchWithMirrorsAndBackoff(
  query: string,
  signal: AbortSignal | undefined,
  spacingMs: number,
  retryBaseDelayMs: number,
  timeoutMs: number,
): Promise<{ elements?: OverpassLandmarkNode[] }> {
  await acquireQueueSlot(signal);
  try {
    if (lastFinishMs > 0 && spacingMs > 0) {
      const waitMs = spacingMs - (Date.now() - lastFinishMs);
      if (waitMs > 0) {
        await sleepAbortable(waitMs, signal);
      }
    }

    let lastErr: unknown = null;
    const retryableIndices: number[] = [];

    // Pass 1 across all 3 mirrors
    for (let i = 0; i < LANDMARKS_OVERPASS_MIRRORS.length; i++) {
      try {
        return await fetchOverpassEndpoint(LANDMARKS_OVERPASS_MIRRORS[i], query, timeoutMs, signal);
      } catch (err) {
        if (signal?.aborted && isAbortError(err)) throw err;
        lastErr = err;
        if (isRetryableStatus(err)) {
          retryableIndices.push(i);
          if (i < LANDMARKS_OVERPASS_MIRRORS.length - 1) {
            const delayMs = Math.min(
              3000,
              Math.max(retryBaseDelayMs * (i + 1), err.retryAfterMs ?? 0),
            );
            await sleepAbortable(delayMs, signal);
          }
        }
      }
    }

    // Pass 2 backoff retry for mirrors that returned HTTP 429 / 504
    if (retryableIndices.length > 0) {
      await sleepAbortable(Math.min(3000, retryBaseDelayMs * 2), signal);
      for (let k = 0; k < retryableIndices.length; k++) {
        try {
          return await fetchOverpassEndpoint(
            LANDMARKS_OVERPASS_MIRRORS[retryableIndices[k]],
            query,
            timeoutMs,
            signal,
          );
        } catch (err) {
          if (signal?.aborted && isAbortError(err)) throw err;
          lastErr = err;
          if (isRetryableStatus(err) && k < retryableIndices.length - 1) {
            const delayMs = Math.min(
              3000,
              Math.max(retryBaseDelayMs * (k + 2), err.retryAfterMs ?? 0),
            );
            await sleepAbortable(delayMs, signal);
          }
        }
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('All Overpass mirrors failed');
  } finally {
    lastFinishMs = Date.now();
    releaseQueueSlot();
  }
}

/**
 * Asynchronously fetches OSM village (`place=town|village|suburb|hamlet`) and summit
 * (`natural=peak`) landmark candidates for a loaded `Domain3DPack` (`REQ-LMK-02`).
 * Uses memory + 30-day LRU `localStorage` cache (`snowline.landmarks.v1:<slug>`),
 * sequential 1-at-a-time mirror failover, and degrades cleanly to `[]` on any error.
 */
export async function fetchOsmLandmarksForDomain(
  pack: Loaded3DPack,
  signal?: AbortSignal,
  opts?: FetchLandmarksOptions,
): Promise<DomainLandmark3D[]> {
  if (!hasValidGeoOrigin(pack.manifest) || signal?.aborted) {
    return [];
  }

  const slug = pack.manifest.slug;
  const cacheKey = `${LANDMARKS_CACHE_PREFIX}${slug}`;

  // Tier 1: Memory cache
  const memHit = memoryCache.get(cacheKey);
  if (memHit && Date.now() <= memHit.expiresAt) {
    memHit.lastAccessedAt = Date.now();
    return memHit.landmarks;
  }

  // Tier 2: 30-day LRU localStorage cache
  const lsHit = readLocalStorageCache(cacheKey);
  if (lsHit) {
    memoryCache.set(cacheKey, lsHit);
    return lsHit.landmarks;
  }

  const spacingMs = opts?.spacingMs ?? OVERPASS_MIN_SPACING_MS;
  const retryBaseDelayMs = opts?.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const timeoutMs = opts?.timeoutMs ?? OVERPASS_TIMEOUT_MS;

  let shared = inFlightMap.get(cacheKey);
  if (!shared) {
    shared = (async (): Promise<DomainLandmark3D[]> => {
      try {
        const bbox = enuDomainBboxGeo(
          pack.manifest.origin_lat!,
          pack.manifest.origin_lon!,
          pack.manifest.bounds_m.width_x_m,
          pack.manifest.bounds_m.depth_z_m,
          BOUNDS_MARGIN_M,
        );
        const query = buildOverpassLandmarksQuery(bbox);
        const data = await fetchWithMirrorsAndBackoff(
          query,
          signal,
          spacingMs,
          retryBaseDelayMs,
          timeoutMs,
        );
        const elements = Array.isArray(data?.elements) ? data.elements : [];
        const landmarks = parseOverpassLandmarks(elements, pack);

        const now = Date.now();
        const record: CachedLandmarksRecord = {
          savedAt: now,
          lastAccessedAt: now,
          expiresAt: now + LANDMARKS_CACHE_TTL_MS,
          landmarks,
        };
        memoryCache.set(cacheKey, record);
        writeLocalStorageCache(cacheKey, record);
        return landmarks;
      } catch {
        // Never throw or block 3D rendering on Overpass unavailability / abort / timeout
        return [];
      } finally {
        inFlightMap.delete(cacheKey);
      }
    })();

    inFlightMap.set(cacheKey, shared);
  }

  if (!signal) {
    return shared.catch(() => []);
  }

  return new Promise<DomainLandmark3D[]>((resolve) => {
    if (signal.aborted) {
      resolve([]);
      return;
    }
    const onAbort = () => resolve([]);
    signal.addEventListener('abort', onAbort, { once: true });
    shared!.then(
      (res) => {
        signal.removeEventListener('abort', onAbort);
        resolve(res);
      },
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve([]);
      },
    );
  });
}

/** Clears memory & `localStorage` landmark caches and resets the sequential spacing timer (for tests). */
export function clearLandmarksCache(): void {
  memoryCache.clear();
  inFlightMap.clear();
  lastFinishMs = 0;
  if (typeof localStorage !== 'undefined') {
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LANDMARKS_CACHE_PREFIX)) {
          keys.push(k);
        }
      }
      for (const k of keys) localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  }
}
