// On-demand OpenStreetMap 3D Building Footprint Client (`REQ-BLD-01..03`).
// Fetches `way["building"]` via Overpass (`overpass-api.de` + `overpass.kumi.systems` fallback),
// simplifies footprints with Ramer-Douglas-Peucker, infers alpine heights & roof styles,
// prioritizes up to `2,500` buildings nearest ski runs/lifts, and caches in memory + localStorage (7d TTL).

import { EnuProjector, hasValidGeoOrigin, type GeoBbox } from '../geo/enu';
import type {
  BuildingFootprint3D,
  BuildingRoofStyle,
  Domain3DVectors,
  Loaded3DPack,
} from '../types';

export const OVERPASS_PRIMARY_URL = 'https://overpass-api.de/api/interpreter';
export const OVERPASS_FALLBACK_URL = 'https://overpass.kumi.systems/api/interpreter';
export const OVERPASS_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';
export const MAX_BUILDINGS_PER_DOMAIN = 2500;
export const BUILDINGS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const OVERPASS_TIMEOUT_MS = 15_000;
const MAX_CONCURRENT_OVERPASS = 2;
const STORAGE_PREFIX = 'snowline:bld:v1:';
const MAX_LOCAL_STORAGE_BYTES = 512 * 1024;
const MIN_FOOTPRINT_AREA_SQM = 18.0;
const DEFAULT_RDP_EPSILON_M = 1.2;
const MAX_POLYGON_VERTICES = 24;

export interface OverpassGeomNode {
  lat: number;
  lon: number;
}

export interface OverpassWayElement {
  type?: string;
  id: number | string;
  tags?: Record<string, string | undefined>;
  geometry?: OverpassGeomNode[];
}

export interface FetchBuildingsResult {
  buildings: BuildingFootprint3D[];
  totalMatched: number;
  truncated: boolean;
  fromCache: boolean;
  attribution: string;
}

interface CachedBuildingsRecord {
  savedAt: number;
  expiresAt: number;
  totalMatched: number;
  truncated: boolean;
  buildings: BuildingFootprint3D[];
}

const memoryCache = new Map<string, CachedBuildingsRecord>();
const inFlightMap = new Map<string, Promise<FetchBuildingsResult>>();

// Concurrency semaphore (`<= 2` simultaneous Overpass requests)
let activeOverpassCount = 0;
const pendingQueue: Array<() => void> = [];

function acquireOverpassSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(makeAbortError());
  }
  if (activeOverpassCount < MAX_CONCURRENT_OVERPASS) {
    activeOverpassCount++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onGrant = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      activeOverpassCount++;
      resolve();
    };
    const onAbort = () => {
      const idx = pendingQueue.indexOf(onGrant);
      if (idx >= 0) pendingQueue.splice(idx, 1);
      reject(makeAbortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    pendingQueue.push(onGrant);
  });
}

function releaseOverpassSlot(): void {
  activeOverpassCount = Math.max(0, activeOverpassCount - 1);
  const next = pendingQueue.shift();
  if (next) next();
}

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

/** Deterministic FNV-1a hash in `[0, 1)` from an OSM element identifier. */
export function hashBuildingId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0x100000000;
}

/**
 * Computes the active skiable + village WGS84 bounding box (`REQ-BLD-01`):
 * envelopes all runs & lifts, expands by `+500 m` (or `+350 m` if area > `180 km²`),
 * and clamps inside the terrain block with a `15 m` inset.
 */
export function computeActiveBuildingBboxGeo(
  originLat: number,
  originLon: number,
  widthXM: number,
  depthZM: number,
  vectors: Domain3DVectors,
): GeoBbox {
  const halfW = Math.max(50, widthXM * 0.5 - 15);
  const halfD = Math.max(50, depthZM * 0.5 - 15);

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const run of vectors.runs) {
    const pts = run.points;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const x = pts[i];
      const z = pts[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  for (const lift of vectors.lifts) {
    const pts = lift.points;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const x = pts[i];
      const z = pts[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }

  if (!Number.isFinite(minX)) {
    minX = -halfW;
    maxX = halfW;
    minZ = -halfD;
    maxZ = halfD;
  }

  const expandAndClamp = (margin: number) => ({
    x0: Math.max(-halfW, minX - margin),
    x1: Math.min(halfW, maxX + margin),
    z0: Math.max(-halfD, minZ - margin),
    z1: Math.min(halfD, maxZ + margin),
  });

  let box = expandAndClamp(500);
  const areaKm2 = ((box.x1 - box.x0) * (box.z1 - box.z0)) / 1_000_000;
  if (areaKm2 > 180) {
    box = expandAndClamp(350);
  }

  const proj = new EnuProjector(originLon, originLat);
  // South is +Z (z1), North is -Z (z0)
  const sw = proj.fromEnu(box.x0, box.z1);
  const ne = proj.fromEnu(box.x1, box.z0);
  return {
    south: sw.lat,
    west: sw.lon,
    north: ne.lat,
    east: ne.lon,
  };
}

function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-12) {
    return (px - ax) * (px - ax) + (pz - az) * (pz - az);
  }
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = ax + t * dx;
  const qz = az + t * dz;
  return (px - qx) * (px - qx) + (pz - qz) * (pz - qz);
}

function rdpOpenChain(points: [number, number][], epsSq: number): [number, number][] {
  if (points.length <= 2) return points;
  const first = points[0];
  const last = points[points.length - 1];
  let maxDistSq = -1;
  let splitIdx = 0;

  for (let i = 1; i < points.length - 1; i++) {
    const dSq = pointToSegmentDistSq(
      points[i][0],
      points[i][1],
      first[0],
      first[1],
      last[0],
      last[1],
    );
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      splitIdx = i;
    }
  }

  if (maxDistSq > epsSq) {
    const left = rdpOpenChain(points.slice(0, splitIdx + 1), epsSq);
    const right = rdpOpenChain(points.slice(splitIdx), epsSq);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

/**
 * Simplifies a closed building footprint ring (without duplicate closing vertex) using
 * Ramer-Douglas-Peucker (`epsilonM = 1.2 m` default, `[3, maxVertices]` distinct vertices).
 */
export function simplifyPolygonRdp(
  ring: [number, number][],
  epsilonM = DEFAULT_RDP_EPSILON_M,
  maxVertices = MAX_POLYGON_VERTICES,
): [number, number][] {
  if (ring.length <= 3) return ring.slice();

  const simplifyOnce = (pts: [number, number][], eps: number): [number, number][] => {
    // Anchor on the two mutually farthest vertices along the ring for rotation-invariant closed RDP
    let idxA = 0;
    let idxB = 0;
    let maxDistSq = -1;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = pts[i][0] - pts[j][0];
        const dz = pts[i][1] - pts[j][1];
        const dSq = dx * dx + dz * dz;
        if (dSq > maxDistSq) {
          maxDistSq = dSq;
          idxA = i;
          idxB = j;
        }
      }
    }
    if (idxA === idxB) return pts.slice(0, 3);

    const chain1: [number, number][] = [];
    for (let k = idxA; ; k = (k + 1) % n) {
      chain1.push(pts[k]);
      if (k === idxB) break;
    }
    const chain2: [number, number][] = [];
    for (let k = idxB; ; k = (k + 1) % n) {
      chain2.push(pts[k]);
      if (k === idxA) break;
    }

    const epsSq = eps * eps;
    const s1 = rdpOpenChain(chain1, epsSq);
    const s2 = rdpOpenChain(chain2, epsSq);
    return s1.slice(0, -1).concat(s2.slice(0, -1));
  };

  let eps = epsilonM;
  let simplified = simplifyOnce(ring, eps);
  let attempts = 0;
  while (simplified.length > maxVertices && attempts < 6) {
    eps *= 1.6;
    const next = simplifyOnce(ring, eps);
    if (next.length < 3) break;
    simplified = next;
    attempts++;
  }

  if (simplified.length > maxVertices) {
    // Uniform decimation fallback preserving vertex order
    const step = simplified.length / maxVertices;
    const decimated: [number, number][] = [];
    for (let i = 0; i < maxVertices; i++) {
      decimated.push(simplified[Math.floor(i * step)]);
    }
    simplified = decimated;
  }

  return simplified.length >= 3 ? simplified : ring.slice(0, Math.min(ring.length, maxVertices));
}

/**
 * Signed twice-area in Three.js `(X, Z)` coordinates.
 * Negative value corresponds to counter-clockwise winding when viewed from `+Y` (outward walls).
 */
function signedDoubleAreaXZ(ring: [number, number][]): number {
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % n];
    sum += x0 * z1 - x1 * z0;
  }
  return sum;
}

function isConvexRing(ring: [number, number][]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % n];
    const [x2, z2] = ring[(i + 2) % n];
    const cross = (x1 - x0) * (z2 - z1) - (z1 - z0) * (x2 - x1);
    if (Math.abs(cross) < 1e-6) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * Deterministic alpine building height inference (`REQ-BLD-02`):
 * 1. Explicit `height` / `building:height` tag (meters or feet) -> `[3.0, 60.0] m`
 * 2. `building:levels` (+ `roof:levels * 0.65`) × `3.2 m` -> `[3.5, 55.0] m`
 * 3. Architectural default by `building` / `tourism` tag:
 *    - hotel / apartments / resort / commercial / public / train_station -> `10.5 m`
 *    - garage / shed / barn / service / roof -> `4.2 m`
 *    - chalet / house / residential / cabin / hut / yes -> `7.5 m`
 */
export function inferBuildingHeightM(tags: Record<string, string | undefined>): number {
  const rawHeight = tags.height ?? tags['building:height'];
  if (rawHeight) {
    const cleaned = rawHeight.trim().toLowerCase().replace(',', '.');
    const match = cleaned.match(/^([+-]?\d+(?:\.\d+)?)\s*(m|meter|meters|metre|metres|ft|feet|foot|')?/);
    if (match) {
      let val = parseFloat(match[1]);
      const unit = match[2] ?? 'm';
      if (Number.isFinite(val) && val > 0) {
        if (unit === 'ft' || unit === 'feet' || unit === 'foot' || unit === "'") {
          val *= 0.3048;
        }
        return Math.max(3.0, Math.min(60.0, val));
      }
    }
  }

  const rawLevels = tags['building:levels'];
  if (rawLevels) {
    const levels = parseFloat(rawLevels.trim().replace(',', '.'));
    if (Number.isFinite(levels) && levels > 0) {
      const rawRoofLevels = tags['roof:levels'];
      const roofLevels = rawRoofLevels ? parseFloat(rawRoofLevels.trim().replace(',', '.')) : 0;
      const effectiveLevels =
        levels + (Number.isFinite(roofLevels) && roofLevels > 0 ? roofLevels * 0.65 : 0);
      return Math.max(3.5, Math.min(55.0, effectiveLevels * 3.2));
    }
  }

  const bType = (tags.building ?? 'yes').trim().toLowerCase();
  const tourism = (tags.tourism ?? '').trim().toLowerCase();
  const amenity = (tags.amenity ?? '').trim().toLowerCase();

  const tallTypes = new Set([
    'hotel',
    'apartments',
    'commercial',
    'resort',
    'public',
    'train_station',
    'civic',
    'retail',
    'office',
    'hospital',
    'school',
    'university',
  ]);
  if (tallTypes.has(bType) || tourism === 'hotel' || tourism === 'apartment' || tourism === 'resort') {
    return 10.5;
  }

  const lowTypes = new Set([
    'garage',
    'garages',
    'shed',
    'barn',
    'service',
    'roof',
    'carport',
    'kiosk',
    'toilets',
  ]);
  if (lowTypes.has(bType) || amenity === 'toilets' || amenity === 'shelter') {
    return 4.2;
  }

  return 7.5;
}

const PITCHED_ROOF_SHAPES = new Set([
  'gabled',
  'hipped',
  'pyramidal',
  'pitched',
  'half-hipped',
  'skillion',
  'gambrel',
  'mansard',
  'saltbox',
]);

/**
 * Classifies a building roof as `'pitched'` (alpine chalet gable/hipped) or `'flat'` (`REQ-BLD-02`).
 */
export function classifyRoofStyle(
  tags: Record<string, string | undefined>,
  polygon: [number, number][],
  areaSqM: number,
  heightM: number,
): BuildingRoofStyle {
  const shape = (tags['roof:shape'] ?? '').trim().toLowerCase();
  if (shape === 'flat') return 'flat';
  if (PITCHED_ROOF_SHAPES.has(shape)) return 'pitched';

  // Heuristic for alpine chalets & small simple roofs
  if (polygon.length <= 6 && areaSqM <= 900 && heightM <= 18 && isConvexRing(polygon)) {
    return 'pitched';
  }
  return 'flat';
}

function collectAnchorPointsXZ(vectors: Domain3DVectors): Float32Array {
  // Sample vertices from runs & lifts (strided if huge to stay fast < 5 ms)
  let totalPts = 0;
  for (const r of vectors.runs) totalPts += Math.floor(r.points.length / 3);
  for (const l of vectors.lifts) totalPts += Math.floor(l.points.length / 3);
  if (totalPts === 0) return new Float32Array(0);

  const stride = totalPts > 4000 ? Math.ceil(totalPts / 4000) : 1;
  const coords: number[] = [];
  for (const l of vectors.lifts) {
    const n = Math.floor(l.points.length / 3);
    for (let i = 0; i < n; i++) {
      // Always include lift terminals (first & last) plus strided points
      if (i === 0 || i === n - 1 || i % stride === 0) {
        coords.push(l.points[i * 3], l.points[i * 3 + 2]);
      }
    }
  }
  for (const r of vectors.runs) {
    const n = Math.floor(r.points.length / 3);
    for (let i = 0; i < n; i += stride) {
      coords.push(r.points[i * 3], r.points[i * 3 + 2]);
    }
  }
  return new Float32Array(coords);
}

function minDistSqToAnchors(x: number, z: number, anchors: Float32Array): number {
  let best = Infinity;
  for (let i = 0; i + 1 < anchors.length; i += 2) {
    const dx = x - anchors[i];
    const dz = z - anchors[i + 1];
    const dSq = dx * dx + dz * dz;
    if (dSq < best) best = dSq;
  }
  return best;
}

/**
 * Parses raw Overpass `way["building"]` elements into clean, simplified, CCW-oriented
 * `BuildingFootprint3D[]` in local metric Three.js ENU coordinates, capped at `2,500` buildings
 * prioritized by proximity to ski runs and lifts (`REQ-BLD-02..03`).
 */
export function parseOverpassBuildings(
  elements: OverpassWayElement[],
  originLat: number,
  originLon: number,
  widthXM: number,
  depthZM: number,
  vectors: Domain3DVectors,
  maxBuildings = MAX_BUILDINGS_PER_DOMAIN,
): { buildings: BuildingFootprint3D[]; totalMatched: number; truncated: boolean } {
  const proj = new EnuProjector(originLon, originLat);
  const maxX = Math.max(0, widthXM * 0.5 - 10);
  const maxZ = Math.max(0, depthZM * 0.5 - 10);
  const parsed: BuildingFootprint3D[] = [];

  for (const el of elements) {
    const geom = el.geometry;
    if (!geom || geom.length < 4) continue;

    const tags = el.tags ?? {};
    if (tags.building === 'no') continue;
    if (tags.location === 'underground') continue;
    if (tags['building:levels'] === '0' && parseFloat(tags.layer ?? '0') < 0) continue;

    // Verify closed ring (first & last node within 2 m) and drop duplicate closing vertex
    const first = proj.toEnu(geom[0].lat, geom[0].lon);
    const last = proj.toEnu(geom[geom.length - 1].lat, geom[geom.length - 1].lon);
    const closeDistSq = (first.xM - last.xM) ** 2 + (first.zM - last.zM) ** 2;
    if (closeDistSq > 4.0) continue;

    const rawRing: [number, number][] = [];
    for (let i = 0; i < geom.length - 1; i++) {
      const p = proj.toEnu(geom[i].lat, geom[i].lon);
      // Skip consecutive duplicate points
      if (rawRing.length > 0) {
        const prev = rawRing[rawRing.length - 1];
        if ((p.xM - prev[0]) ** 2 + (p.zM - prev[1]) ** 2 < 0.04) continue;
      }
      rawRing.push([p.xM, p.zM]);
    }
    if (rawRing.length < 3) continue;

    const twiceArea = signedDoubleAreaXZ(rawRing);
    const areaSqM = Math.abs(twiceArea) * 0.5;
    if (areaSqM < MIN_FOOTPRINT_AREA_SQM) continue;

    // Compute centroid
    let cx = 0;
    let cz = 0;
    for (const [x, z] of rawRing) {
      cx += x;
      cz += z;
    }
    cx /= rawRing.length;
    cz /= rawRing.length;
    if (Math.abs(cx) > maxX || Math.abs(cz) > maxZ) continue;

    // Normalize winding to CCW viewed from +Y (`signedDoubleAreaXZ < 0`)
    if (twiceArea > 0) {
      rawRing.reverse();
    }

    const simplified = simplifyPolygonRdp(rawRing, DEFAULT_RDP_EPSILON_M, MAX_POLYGON_VERTICES);
    if (simplified.length < 3) continue;
    // Ensure winding stayed CCW after simplification
    if (signedDoubleAreaXZ(simplified) > 0) {
      simplified.reverse();
    }

    const heightM = inferBuildingHeightM(tags);
    const roofStyle = classifyRoofStyle(tags, simplified, areaSqM, heightM);
    const id = `way/${el.id}`;
    const buildingType = (tags.tourism || tags.building || 'yes').trim().toLowerCase();

    // Round to 0.01 m for compact caching & deterministic output
    const roundedPoly: [number, number][] = simplified.map(([x, z]) => [
      Math.round(x * 100) / 100,
      Math.round(z * 100) / 100,
    ]);

    parsed.push({
      id,
      polygon: roundedPoly,
      centroidXM: Math.round(cx * 100) / 100,
      centroidZM: Math.round(cz * 100) / 100,
      heightM: Math.round(heightM * 10) / 10,
      roofStyle,
      buildingType,
      areaSqM: Math.round(areaSqM * 10) / 10,
      hash: hashBuildingId(id),
    });
  }

  const totalMatched = parsed.length;
  if (parsed.length <= maxBuildings) {
    return { buildings: parsed, totalMatched, truncated: false };
  }

  // Prioritize closest buildings to ski runs and lift terminals (`REQ-BLD-03`)
  const anchors = collectAnchorPointsXZ(vectors);
  const scored = parsed.map((b) => ({
    b,
    distSq:
      anchors.length > 0
        ? minDistSqToAnchors(b.centroidXM, b.centroidZM, anchors)
        : b.centroidXM * b.centroidXM + b.centroidZM * b.centroidZM,
  }));
  scored.sort((a, b) => a.distSq - b.distSq || a.b.id.localeCompare(b.b.id));

  return {
    buildings: scored.slice(0, maxBuildings).map((s) => s.b),
    totalMatched,
    truncated: true,
  };
}

function readLocalStorageCache(key: string): CachedBuildingsRecord | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedBuildingsRecord;
    if (!parsed || !Array.isArray(parsed.buildings) || typeof parsed.expiresAt !== 'number') {
      localStorage.removeItem(key);
      return null;
    }
    if (Date.now() > parsed.expiresAt) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function evictOldestBuildingCacheEntry(): boolean {
  if (typeof localStorage === 'undefined') return false;
  let oldestKey: string | null = null;
  let oldestSavedAt = Infinity;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(STORAGE_PREFIX)) continue;
      try {
        const raw = localStorage.getItem(k);
        const rec = raw ? (JSON.parse(raw) as Partial<CachedBuildingsRecord>) : null;
        const savedAt = typeof rec?.savedAt === 'number' ? rec.savedAt : 0;
        if (savedAt < oldestSavedAt) {
          oldestSavedAt = savedAt;
          oldestKey = k;
        }
      } catch {
        // Corrupt entry: evict immediately
        localStorage.removeItem(k);
        return true;
      }
    }
    if (oldestKey) {
      localStorage.removeItem(oldestKey);
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

function writeLocalStorageCache(key: string, record: CachedBuildingsRecord): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const serialized = JSON.stringify(record);
    if (serialized.length > MAX_LOCAL_STORAGE_BYTES) {
      // Exceeds per-entry 512 KB cap; keep in memory cache only (`REQ-BLD-01`)
      return;
    }
    try {
      localStorage.setItem(key, serialized);
    } catch {
      // QuotaExceededError: evict up to 3 oldest building cache entries and retry once
      for (let i = 0; i < 3; i++) {
        if (!evictOldestBuildingCacheEntry()) break;
        try {
          localStorage.setItem(key, serialized);
          return;
        } catch {
          /* continue evicting */
        }
      }
    }
  } catch {
    /* degrade silently to memory cache */
  }
}

async function fetchOverpassEndpoint(
  url: string,
  query: string,
  signal?: AbortSignal,
): Promise<{ elements?: OverpassWayElement[] }> {
  if (signal?.aborted) throw makeAbortError();

  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), OVERPASS_TIMEOUT_MS);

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
      throw new Error(`Overpass HTTP ${res.status}`);
    }
    return (await res.json()) as { elements?: OverpassWayElement[] };
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Fetches 3D village building footprints for a loaded `Domain3DPack` on demand (`REQ-BLD-01..03`).
 * Requires a v1.2 manifest with valid `origin_lat` / `origin_lon`.
 */
export async function fetchDomainBuildings(
  pack: Loaded3DPack,
  signal?: AbortSignal,
): Promise<FetchBuildingsResult> {
  const { manifest, vectors } = pack;
  if (!hasValidGeoOrigin(manifest)) {
    throw new Error('PACK_MISSING_GEO_ORIGIN');
  }
  if (signal?.aborted) throw makeAbortError();

  const originLat = manifest.origin_lat!;
  const originLon = manifest.origin_lon!;
  const bbox = computeActiveBuildingBboxGeo(
    originLat,
    originLon,
    manifest.bounds_m.width_x_m,
    manifest.bounds_m.depth_z_m,
    vectors,
  );

  const bboxKey = `${bbox.south.toFixed(4)},${bbox.west.toFixed(4)},${bbox.north.toFixed(4)},${bbox.east.toFixed(4)}`;
  const cacheKey = `${STORAGE_PREFIX}${manifest.slug}:${bboxKey}`;

  // Tier 1: Memory cache
  const memHit = memoryCache.get(cacheKey);
  if (memHit && Date.now() <= memHit.expiresAt) {
    return {
      buildings: memHit.buildings,
      totalMatched: memHit.totalMatched,
      truncated: memHit.truncated,
      fromCache: true,
      attribution: OVERPASS_ATTRIBUTION,
    };
  }

  // Tier 2: localStorage cache (7-day TTL)
  const lsHit = readLocalStorageCache(cacheKey);
  if (lsHit) {
    memoryCache.set(cacheKey, lsHit);
    return {
      buildings: lsHit.buildings,
      totalMatched: lsHit.totalMatched,
      truncated: lsHit.truncated,
      fromCache: true,
      attribution: OVERPASS_ATTRIBUTION,
    };
  }

  // Deduplicate in-flight requests per cacheKey
  let shared = inFlightMap.get(cacheKey);
  if (!shared) {
    const query =
      `[out:json][timeout:18][maxsize:12582912];` +
      `way["building"](${bbox.south.toFixed(5)},${bbox.west.toFixed(5)},${bbox.north.toFixed(5)},${bbox.east.toFixed(5)});` +
      `out tags geom;`;

    shared = (async (): Promise<FetchBuildingsResult> => {
      await acquireOverpassSlot(signal);
      try {
        let data: { elements?: OverpassWayElement[] };
        try {
          data = await fetchOverpassEndpoint(OVERPASS_PRIMARY_URL, query, signal);
        } catch (primaryErr) {
          if (isAbortError(primaryErr) && signal?.aborted) throw primaryErr;
          data = await fetchOverpassEndpoint(OVERPASS_FALLBACK_URL, query, signal);
        }

        const elements = Array.isArray(data.elements) ? data.elements : [];
        const { buildings, totalMatched, truncated } = parseOverpassBuildings(
          elements,
          originLat,
          originLon,
          manifest.bounds_m.width_x_m,
          manifest.bounds_m.depth_z_m,
          vectors,
        );

        const now = Date.now();
        const record: CachedBuildingsRecord = {
          savedAt: now,
          expiresAt: now + BUILDINGS_CACHE_TTL_MS,
          totalMatched,
          truncated,
          buildings,
        };
        memoryCache.set(cacheKey, record);
        writeLocalStorageCache(cacheKey, record);

        return {
          buildings,
          totalMatched,
          truncated,
          fromCache: false,
          attribution: OVERPASS_ATTRIBUTION,
        };
      } finally {
        releaseOverpassSlot();
        inFlightMap.delete(cacheKey);
      }
    })();

    inFlightMap.set(cacheKey, shared);
  }

  if (!signal) return shared;
  return new Promise<FetchBuildingsResult>((resolve, reject) => {
    if (signal.aborted) {
      reject(makeAbortError());
      return;
    }
    const onAbort = () => reject(makeAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    shared!.then(
      (res) => {
        signal.removeEventListener('abort', onAbort);
        resolve(res);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** Clears both memory and localStorage building caches (useful for tests or manual refresh). */
export function clearBuildingsCache(): void {
  memoryCache.clear();
  inFlightMap.clear();
  if (typeof localStorage !== 'undefined') {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) toRemove.push(k);
      }
      for (const k of toRemove) localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  }
}
