// On-demand OpenStreetMap 3D Building Footprint Client (`REQ-BLD-01..05`, SDD v1.3).
// 1. Static/R2 pre-baked `buildings.json` fast-path (`/packs/{slug}/buildings.json` or
//    `/api/packs/{slug}/buildings.json` in `local_server` mode) BEFORE touching Overpass.
// 2. Upgraded Overpass fallback on 404:
//    - Clustered village bboxes (`<= 6` tight `1.2 km × 1.2 km` boxes around lift terminals
//      & run bottom endpoints, `< 10 km²` total instead of 800 km² domain bboxes).
//    - Sequential concurrency (`MAX_CONCURRENT_OVERPASS = 1`) with polite `400 ms` spacing.
//    - 3 Overpass mirrors (`overpass-api.de`, `overpass.kumi.systems`, `maps.mail.ru`)
//      with progressive backoff retry on HTTP `429` / `504`.
// 3. Simplifies footprints with Ramer-Douglas-Peucker, infers alpine heights & roof styles,
//    prioritizes up to `2,500` buildings nearest ski runs/lifts, and caches in memory + localStorage (7d TTL).

import { EnuProjector, hasValidGeoOrigin, type GeoBbox } from '../geo/enu';
import type {
  BuildingFootprint3D,
  BuildingRoofShape,
  BuildingRoofStyle,
  BuildingWallMaterial,
  Domain3DVectors,
  Loaded3DPack,
} from '../types';

export const OVERPASS_PRIMARY_URL = 'https://overpass-api.de/api/interpreter';
export const OVERPASS_FALLBACK_URL = 'https://overpass.kumi.systems/api/interpreter';
export const OVERPASS_THIRD_URL = 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
export const OVERPASS_MIRRORS = [
  OVERPASS_PRIMARY_URL,
  OVERPASS_FALLBACK_URL,
  OVERPASS_THIRD_URL,
] as const;

export const OVERPASS_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';
export const MAX_BUILDINGS_PER_DOMAIN = 2500;
export const BUILDINGS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MAX_CONCURRENT_OVERPASS = 1;
export const OVERPASS_MIN_SPACING_MS = 400;
export const MAX_VILLAGE_CLUSTERS = 6;
export const VILLAGE_CLUSTER_RADIUS_M = 1100;
export const VILLAGE_CLUSTER_BOX_M = 1200;

const OVERPASS_TIMEOUT_MS = 22_000;
const DEFAULT_RETRY_BASE_DELAY_MS = 600;
const STORAGE_PREFIX_V1 = 'snowline:bld:v1:';
const STORAGE_PREFIX = 'snowline:bld:v2:';
const MAX_LOCAL_STORAGE_BYTES = 512 * 1024;
const MIN_FOOTPRINT_AREA_SQM = 18.0;
const DEFAULT_RDP_EPSILON_M = 1.2;
const MAX_POLYGON_VERTICES = 24;

export type BuildingsHealthMode = 'local_server' | 'static';
export type BuildingsSource = 'pack' | 'overpass';

export interface FetchBuildingsOptions {
  /** Selects `/api/packs/{slug}/buildings.json` (`local_server`) vs `/packs/{slug}/buildings.json` (`static`, default). */
  healthMode?: BuildingsHealthMode;
  /** Polite inter-request delay in ms between sequential Overpass requests (default `400`). */
  overpassSpacingMs?: number;
  /** Base backoff delay in ms when retrying / failing over after HTTP `429` or `504` (default `600`). */
  retryBaseDelayMs?: number;
}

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
  source: BuildingsSource;
  attribution: string;
}

interface CachedBuildingsRecord {
  savedAt: number;
  expiresAt: number;
  totalMatched: number;
  truncated: boolean;
  source?: BuildingsSource;
  buildings: BuildingFootprint3D[];
}

class OverpassHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(status: number, retryAfterMs?: number) {
    super(`Overpass HTTP ${status}`);
    this.name = 'OverpassHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const memoryCache = new Map<string, CachedBuildingsRecord>();
const inFlightMap = new Map<string, Promise<FetchBuildingsResult>>();

// Strict sequential Overpass queue (`MAX_CONCURRENT_OVERPASS = 1`) + polite spacing (`400 ms`)
let activeOverpassCount = 0;
let lastOverpassFinishMs = 0;
const pendingQueue: Array<() => void> = [];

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
    if (signal?.aborted) return Promise.reject(makeAbortError());
    return Promise.resolve();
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
 * Computes the legacy full skiable + village WGS84 bounding box (`REQ-BLD-01`):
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

interface VillageAnchor {
  x: number;
  z: number;
  weight: number;
}

interface VillageCluster {
  cx: number;
  cz: number;
  sumWX: number;
  sumWZ: number;
  totalW: number;
}

/**
 * Computes compact clustered village WGS84 bounding boxes (`REQ-BLD-05`):
 * 1. Extracts lift start/end terminals (with slight priority on lower base terminals)
 *    and run bottom endpoints.
 * 2. Spatially clusters anchor points at `~1.1 km` grid/radius resolution.
 * 3. Keeps the top `<= 6` densest village clusters.
 * 4. Expands each cluster to a tight `1.2 km × 1.2 km` bbox clamped inside the terrain block
 *    (at most `6 × 1.44 = 8.64 km² < 10 km²`, vs up to `800 km²` for a full mega-domain bbox).
 */
export function computeVillageClusterBboxesGeo(
  originLat: number,
  originLon: number,
  widthXM: number,
  depthZM: number,
  vectors: Domain3DVectors,
  maxClusters = MAX_VILLAGE_CLUSTERS,
): GeoBbox[] {
  const halfW = Math.max(50, widthXM * 0.5 - 15);
  const halfD = Math.max(50, depthZM * 0.5 - 15);
  const anchors: VillageAnchor[] = [];

  const pushIfValid = (x: number, z: number, weight: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    if (Math.abs(x) > halfW + 250 || Math.abs(z) > halfD + 250) return;
    anchors.push({
      x: Math.max(-halfW, Math.min(halfW, x)),
      z: Math.max(-halfD, Math.min(halfD, z)),
      weight,
    });
  };

  // Extract lift start & end terminals (lower base terminal weighted 1.5, upper 1.0)
  for (const lift of vectors.lifts) {
    const pts = lift.points;
    if (pts.length < 6) continue;
    const last = pts.length - 3;
    const x0 = pts[0];
    const y0 = pts[1];
    const z0 = pts[2];
    const x1 = pts[last];
    const y1 = pts[last + 1];
    const z1 = pts[last + 2];
    if (y0 < y1) {
      pushIfValid(x0, z0, 1.5);
      pushIfValid(x1, z1, 1.0);
    } else if (y1 < y0) {
      pushIfValid(x0, z0, 1.0);
      pushIfValid(x1, z1, 1.5);
    } else {
      pushIfValid(x0, z0, 1.25);
      pushIfValid(x1, z1, 1.25);
    }
  }

  // Extract run bottom endpoints (pick lower-elevation end; fallback to last vertex)
  for (const run of vectors.runs) {
    const pts = run.points;
    if (pts.length < 6) continue;
    const last = pts.length - 3;
    const yStart = pts[1];
    const yEnd = pts[last + 1];
    if (yStart < yEnd) {
      pushIfValid(pts[0], pts[2], 1.0);
    } else {
      pushIfValid(pts[last], pts[last + 2], 1.0);
    }
  }

  if (anchors.length === 0) {
    anchors.push({ x: 0, z: 0, weight: 1.0 });
  }

  // 1. Grid bucket anchors at `1.1 km` resolution
  const cellMap = new Map<string, VillageCluster>();
  for (const a of anchors) {
    const gx = Math.floor(a.x / VILLAGE_CLUSTER_RADIUS_M);
    const gz = Math.floor(a.z / VILLAGE_CLUSTER_RADIUS_M);
    const key = `${gx},${gz}`;
    const existing = cellMap.get(key);
    if (existing) {
      existing.sumWX += a.x * a.weight;
      existing.sumWZ += a.z * a.weight;
      existing.totalW += a.weight;
      existing.cx = existing.sumWX / existing.totalW;
      existing.cz = existing.sumWZ / existing.totalW;
    } else {
      cellMap.set(key, {
        cx: a.x,
        cz: a.z,
        sumWX: a.x * a.weight,
        sumWZ: a.z * a.weight,
        totalW: a.weight,
      });
    }
  }

  const cells = Array.from(cellMap.values());
  cells.sort((a, b) => b.totalW - a.totalW || a.cx - b.cx || a.cz - b.cz);

  // 2. Merge adjacent grid cells whose centroids fall within `1.1 km` radius of a denser village
  const radiusSq = VILLAGE_CLUSTER_RADIUS_M * VILLAGE_CLUSTER_RADIUS_M;
  const mergedClusters: VillageCluster[] = [];
  for (const cell of cells) {
    let target: VillageCluster | null = null;
    let bestDistSq = radiusSq;
    for (const cl of mergedClusters) {
      const dx = cell.cx - cl.cx;
      const dz = cell.cz - cl.cz;
      const dSq = dx * dx + dz * dz;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        target = cl;
      }
    }
    if (target) {
      target.sumWX += cell.sumWX;
      target.sumWZ += cell.sumWZ;
      target.totalW += cell.totalW;
      target.cx = target.sumWX / target.totalW;
      target.cz = target.sumWZ / target.totalW;
    } else {
      mergedClusters.push({ ...cell });
    }
  }

  mergedClusters.sort((a, b) => b.totalW - a.totalW || a.cx - b.cx || a.cz - b.cz);
  const kept = mergedClusters.slice(0, Math.max(1, Math.min(MAX_VILLAGE_CLUSTERS, maxClusters)));

  // 3. Expand each cluster to a tight `1.2 km × 1.2 km` bbox clamped strictly inside terrain bounds
  const proj = new EnuProjector(originLon, originLat);
  const halfBox = VILLAGE_CLUSTER_BOX_M * 0.5; // 600 m
  const effHalfW = Math.min(halfBox, halfW);
  const effHalfD = Math.min(halfBox, halfD);

  return kept.map((cl) => {
    const cx = Math.max(-halfW + effHalfW, Math.min(halfW - effHalfW, cl.cx));
    const cz = Math.max(-halfD + effHalfD, Math.min(halfD - effHalfD, cl.cz));
    const x0 = cx - effHalfW;
    const x1 = cx + effHalfW;
    const z0 = cz - effHalfD;
    const z1 = cz + effHalfD;
    // South is +Z (z1), North is -Z (z0)
    const sw = proj.fromEnu(x0, z1);
    const ne = proj.fromEnu(x1, z0);
    return {
      south: sw.lat,
      west: sw.lon,
      north: ne.lat,
      east: ne.lon,
    };
  });
}

/** Builds a compact Overpass union query over clustered village bboxes (`REQ-BLD-05`, `REQ-BLD-06`). */
export function buildOverpassBuildingsQuery(bboxes: GeoBbox[]): string {
  const clauses = bboxes
    .map((b) => {
      const box = `${b.south.toFixed(5)},${b.west.toFixed(5)},${b.north.toFixed(5)},${b.east.toFixed(5)}`;
      return `way["building"](${box});way["building:part"](${box});`;
    })
    .join('');
  return `[out:json][timeout:20][maxsize:12582912];(${clauses});out tags geom;`;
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

const VALID_ROOF_SHAPES = new Set<BuildingRoofShape>([
  'gabled',
  'hipped',
  'pyramidal',
  'skillion',
  'flat',
]);

const VALID_WALL_MATERIALS = new Set<BuildingWallMaterial>([
  'timber',
  'plaster',
  'stone',
  'modern',
  'station',
]);

const NAMED_ROOF_HEX: Record<string, string> = {
  slate: '#475569',
  grey: '#64748b',
  gray: '#64748b',
  darkgrey: '#334155',
  darkgray: '#334155',
  charcoal: '#334155',
  black: '#262d38',
  anthracite: '#2f3844',
  brown: '#5c4033',
  darkbrown: '#463026',
  saddlebrown: '#6b4226',
  red: '#8b3a2b',
  darkred: '#6f2c22',
  terracotta: '#9c4a35',
  maroon: '#6d2b2b',
  orange: '#a85532',
  copper: '#4a6b5d',
  green: '#3f5f4e',
  darkgreen: '#2d4739',
  silver: '#94a3b8',
  lightgrey: '#94a3b8',
  lightgray: '#94a3b8',
  white: '#e2e8f0',
  blue: '#3b5978',
};

function parseOsmMetricMeters(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase().replace(',', '.');
  const match = cleaned.match(
    /^([+-]?\d+(?:\.\d+)?)\s*(m|meter|meters|metre|metres|ft|feet|foot|')?/,
  );
  if (!match) return undefined;
  let val = parseFloat(match[1]);
  if (!Number.isFinite(val)) return undefined;
  const unit = match[2] ?? 'm';
  if (unit === 'ft' || unit === 'feet' || unit === 'foot' || unit === "'") {
    val *= 0.3048;
  }
  return val;
}

/** Parses explicit `building:levels` as a clamped `[1, 20]` integer (undefined when absent). */
export function parseBuildingLevels(
  tags: Record<string, string | undefined>,
): number | undefined {
  const raw = tags['building:levels'];
  if (!raw) return undefined;
  const val = parseFloat(raw.trim().replace(',', '.'));
  if (!Number.isFinite(val) || val <= 0) return undefined;
  return Math.max(1, Math.min(20, Math.round(val)));
}

/** Maps explicit OSM `roof:shape` to our compact v2 enum (`undefined` when unmapped/absent). */
export function parseRoofShape(
  tags: Record<string, string | undefined>,
): BuildingRoofShape | undefined {
  const raw = (tags['roof:shape'] ?? '').trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === 'flat') return 'flat';
  if (raw === 'gabled' || raw === 'gambrel' || raw === 'saltbox' || raw === 'pitched') {
    return 'gabled';
  }
  if (raw === 'hipped' || raw === 'half-hipped' || raw === 'mansard') {
    return 'hipped';
  }
  if (raw === 'pyramidal' || raw === 'cone' || raw === 'dome' || raw === 'onion') {
    return 'pyramidal';
  }
  if (raw === 'skillion' || raw === 'lean_to') {
    return 'skillion';
  }
  return undefined;
}

/** Parses explicit `roof:height` clamped to `[0.5, min(20, heightM * 0.75)]` rounded to 0.1 m. */
export function parseRoofHeightM(
  tags: Record<string, string | undefined>,
  heightM: number,
): number | undefined {
  const val = parseOsmMetricMeters(tags['roof:height']);
  if (val === undefined || val < 0.5) return undefined;
  const maxRoof = Math.max(0.5, Math.min(20.0, heightM * 0.75));
  const clamped = Math.max(0.5, Math.min(maxRoof, val));
  return Math.round(clamped * 10) / 10;
}

/** Parses `min_height` (or `building:min_level * 3.2`) for stepped `building:part` volumes. */
export function parseMinHeightM(
  tags: Record<string, string | undefined>,
  heightM: number,
): number | undefined {
  let val = parseOsmMetricMeters(tags.min_height);
  if (val === undefined && tags['building:min_level']) {
    const minLvl = parseFloat(tags['building:min_level'].trim().replace(',', '.'));
    if (Number.isFinite(minLvl) && minLvl > 0) {
      val = minLvl * 3.2;
    }
  }
  if (val === undefined || val <= 0.1 || val >= heightM - 1.0) return undefined;
  return Math.round(val * 10) / 10;
}

/** Infers explicit facade material class from OSM `building:material`/`building:colour`/station tags. */
export function parseWallMaterial(
  tags: Record<string, string | undefined>,
): BuildingWallMaterial | undefined {
  const aerialway = (tags.aerialway ?? '').trim().toLowerCase();
  const bType = (tags.building ?? tags['building:part'] ?? '').trim().toLowerCase();
  if (aerialway === 'station' || bType === 'station' || bType === 'train_station') {
    return 'station';
  }

  const mat = (
    tags['building:material'] ??
    tags['building:facade:material'] ??
    tags.material ??
    ''
  )
    .trim()
    .toLowerCase();
  if (mat) {
    if (/wood|timber|log|plank|larch|pine|cedar/.test(mat)) return 'timber';
    if (/stone|granite|limestone|masonry|slate|brick|sandstone|rubble/.test(mat)) return 'stone';
    if (/plaster|stucco|render|lime|adobe|clay/.test(mat)) return 'plaster';
    if (/glass|metal|steel|concrete|mirror|alumin|panel|cladding/.test(mat)) return 'modern';
  }

  const col = (tags['building:colour'] ?? tags.colour ?? '').trim().toLowerCase();
  if (col) {
    if (/brown|sienna|peru|tan|ochre|wood|chestnut|mahogany/.test(col)) return 'timber';
    if (/white|cream|ivory|beige|linen|yellow|peach|sand|bisque/.test(col)) return 'plaster';
    if (/grey|gray|silver|slate|anthracite|charcoal/.test(col)) return 'stone';
  }

  return undefined;
}

/** Sanitizes OSM `roof:colour` into a strict lowercase `#rrggbb` hex string (or `undefined`). */
export function sanitizeRoofColorHex(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return undefined;
  const fullHex = /^#?([0-9a-f]{6})$/.exec(cleaned);
  if (fullHex) return `#${fullHex[1]}`;
  const shortHex = /^#?([0-9a-f]{3})$/.exec(cleaned);
  if (shortHex) {
    const [r, g, b] = shortHex[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const compact = cleaned.replace(/[\s_-]+/g, '');
  return NAMED_ROOF_HEX[compact];
}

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
 * `BuildingFootprint3D[]` in local metric Three.js ENU coordinates, deduplicated by OSM ID
 * and capped at `2,500` buildings prioritized by proximity to ski runs and lifts (`REQ-BLD-02..03`).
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
  const seenIds = new Set<string>();
  const parsed: BuildingFootprint3D[] = [];

  for (const el of elements) {
    const geom = el.geometry;
    if (!geom || geom.length < 4) continue;

    const id = `way/${el.id}`;
    if (seenIds.has(id)) continue;

    const tags = el.tags ?? {};
    if (tags.building === 'no' || tags['building:part'] === 'no') continue;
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

    const heightM = Math.round(inferBuildingHeightM(tags) * 10) / 10;
    const roofStyle = classifyRoofStyle(tags, simplified, areaSqM, heightM);
    const buildingType = (
      tags.tourism ||
      tags.building ||
      tags['building:part'] ||
      'yes'
    )
      .trim()
      .toLowerCase();

    // Compact 0.1 m coordinate quantization (`REQ-BLD-06`, keeps R2 gzip < 150 KB/resort)
    const roundedPoly: [number, number][] = simplified.map(([x, z]) => [
      Math.round(x * 10) / 10,
      Math.round(z * 10) / 10,
    ]);

    const footprint: BuildingFootprint3D = {
      id,
      polygon: roundedPoly,
      centroidXM: Math.round(cx * 10) / 10,
      centroidZM: Math.round(cz * 10) / 10,
      heightM,
      roofStyle,
      buildingType,
      areaSqM: Math.round(areaSqM * 10) / 10,
      hash: Math.round(hashBuildingId(id) * 10000) / 10000,
    };

    // Optional v2 architectural tags omitted when absent/default for lean JSON payloads
    const levels = parseBuildingLevels(tags);
    if (levels !== undefined) footprint.levels = levels;
    const roofShape = parseRoofShape(tags);
    if (roofShape !== undefined) footprint.roofShape = roofShape;
    const roofHeightM = parseRoofHeightM(tags, heightM);
    if (roofHeightM !== undefined) footprint.roofHeightM = roofHeightM;
    const minHeightM = parseMinHeightM(tags, heightM);
    if (minHeightM !== undefined) footprint.minHeightM = minHeightM;
    const wallMat = parseWallMaterial(tags);
    if (wallMat !== undefined) footprint.wallMat = wallMat;
    const roofColor = sanitizeRoofColorHex(tags['roof:colour']);
    if (roofColor !== undefined) footprint.roofColor = roofColor;

    seenIds.add(id);
    parsed.push(footprint);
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

function isJsonContentType(res: Response): boolean {
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  return ct.includes('application/json') || ct.includes('+json');
}

function normalizePackBuilding(raw: unknown): BuildingFootprint3D | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !Array.isArray(obj.polygon) || obj.polygon.length < 3) {
    return null;
  }
  const polygon: [number, number][] = [];
  for (const pt of obj.polygon) {
    if (
      !Array.isArray(pt) ||
      pt.length < 2 ||
      typeof pt[0] !== 'number' ||
      typeof pt[1] !== 'number' ||
      !Number.isFinite(pt[0]) ||
      !Number.isFinite(pt[1])
    ) {
      return null;
    }
    polygon.push([pt[0], pt[1]]);
  }
  if (
    typeof obj.centroidXM !== 'number' ||
    !Number.isFinite(obj.centroidXM) ||
    typeof obj.centroidZM !== 'number' ||
    !Number.isFinite(obj.centroidZM) ||
    typeof obj.heightM !== 'number' ||
    !Number.isFinite(obj.heightM)
  ) {
    return null;
  }
  const roofStyle: BuildingRoofStyle = obj.roofStyle === 'flat' ? 'flat' : 'pitched';
  const buildingType = typeof obj.buildingType === 'string' ? obj.buildingType : 'yes';
  const areaSqM =
    typeof obj.areaSqM === 'number' && Number.isFinite(obj.areaSqM) ? obj.areaSqM : 0;
  const hash =
    typeof obj.hash === 'number' && Number.isFinite(obj.hash)
      ? obj.hash
      : hashBuildingId(obj.id);
  const out: BuildingFootprint3D = {
    id: obj.id,
    polygon,
    centroidXM: obj.centroidXM,
    centroidZM: obj.centroidZM,
    heightM: obj.heightM,
    roofStyle,
    buildingType,
    areaSqM,
    hash,
  };

  // Preserve optional v2 architectural metadata while remaining 100% v1-compatible (`REQ-BLD-06`)
  if (typeof obj.levels === 'number' && Number.isFinite(obj.levels) && obj.levels >= 1) {
    out.levels = Math.max(1, Math.min(20, Math.round(obj.levels)));
  }
  if (
    typeof obj.roofShape === 'string' &&
    VALID_ROOF_SHAPES.has(obj.roofShape as BuildingRoofShape)
  ) {
    out.roofShape = obj.roofShape as BuildingRoofShape;
  }
  if (
    typeof obj.roofHeightM === 'number' &&
    Number.isFinite(obj.roofHeightM) &&
    obj.roofHeightM >= 0.5
  ) {
    out.roofHeightM = Math.round(Math.min(20, obj.roofHeightM) * 10) / 10;
  }
  if (
    typeof obj.minHeightM === 'number' &&
    Number.isFinite(obj.minHeightM) &&
    obj.minHeightM > 0 &&
    obj.minHeightM < obj.heightM - 0.5
  ) {
    out.minHeightM = Math.round(obj.minHeightM * 10) / 10;
  }
  if (
    typeof obj.wallMat === 'string' &&
    VALID_WALL_MATERIALS.has(obj.wallMat as BuildingWallMaterial)
  ) {
    out.wallMat = obj.wallMat as BuildingWallMaterial;
  }
  if (typeof obj.roofColor === 'string') {
    const cleanHex = sanitizeRoofColorHex(obj.roofColor);
    if (cleanHex) out.roofColor = cleanHex;
  }

  return out;
}

async function tryFetchPrebakedPackBuildings(
  slug: string,
  healthMode: BuildingsHealthMode,
  signal?: AbortSignal,
): Promise<{ buildings: BuildingFootprint3D[]; totalMatched: number; truncated: boolean } | null> {
  if (signal?.aborted) throw makeAbortError();
  const encodedSlug = encodeURIComponent(slug);
  const url =
    healthMode === 'local_server'
      ? `/api/packs/${encodedSlug}/buildings.json`
      : `/packs/${encodedSlug}/buildings.json`;

  try {
    const res = await fetch(url, { method: 'GET', signal });
    if (!res.ok || !isJsonContentType(res)) {
      return null;
    }
    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) {
      return null;
    }
    const validated: BuildingFootprint3D[] = [];
    for (const item of raw) {
      const normalized = normalizePackBuilding(item);
      if (normalized) validated.push(normalized);
    }
    if (raw.length > 0 && validated.length === 0) {
      return null;
    }
    const truncated = validated.length > MAX_BUILDINGS_PER_DOMAIN;
    return {
      buildings: truncated ? validated.slice(0, MAX_BUILDINGS_PER_DOMAIN) : validated,
      totalMatched: validated.length,
      truncated,
    };
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) throw makeAbortError();
    return null;
  }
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
      if (!k || (!k.startsWith(STORAGE_PREFIX) && !k.startsWith(STORAGE_PREFIX_V1))) continue;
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
      const retryHeader = res.headers.get('retry-after');
      const retrySec = retryHeader ? parseFloat(retryHeader) : NaN;
      const retryAfterMs =
        Number.isFinite(retrySec) && retrySec > 0
          ? Math.min(4000, Math.round(retrySec * 1000))
          : undefined;
      throw new OverpassHttpError(res.status, retryAfterMs);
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

function isRetryableOverpassError(err: unknown): err is OverpassHttpError {
  return err instanceof OverpassHttpError && (err.status === 429 || err.status === 504);
}

async function fetchOverpassWithMirrorsAndBackoff(
  query: string,
  signal: AbortSignal | undefined,
  overpassSpacingMs: number,
  retryBaseDelayMs: number,
): Promise<{ elements?: OverpassWayElement[] }> {
  await acquireOverpassSlot(signal);
  try {
    // Enforce polite spacing between sequential Overpass calls (`400 ms` default)
    if (lastOverpassFinishMs > 0 && overpassSpacingMs > 0) {
      const elapsed = Date.now() - lastOverpassFinishMs;
      const waitMs = overpassSpacingMs - elapsed;
      if (waitMs > 0) {
        await sleepAbortable(waitMs, signal);
      }
    }

    let lastErr: unknown = null;
    const retryableMirrorIndices: number[] = [];

    // Pass 1: try all 3 mirrors with progressive backoff after 429 / 504
    for (let i = 0; i < OVERPASS_MIRRORS.length; i++) {
      const url = OVERPASS_MIRRORS[i];
      try {
        return await fetchOverpassEndpoint(url, query, signal);
      } catch (err) {
        if (signal?.aborted && isAbortError(err)) throw err;
        lastErr = err;
        if (isRetryableOverpassError(err)) {
          retryableMirrorIndices.push(i);
          if (i < OVERPASS_MIRRORS.length - 1) {
            const delayMs = Math.min(
              4000,
              Math.max(retryBaseDelayMs * (i + 1), err.retryAfterMs ?? 0),
            );
            await sleepAbortable(delayMs, signal);
          }
        }
      }
    }

    // Pass 2: backoff retry for mirrors that reported transient HTTP 429 / 504
    if (retryableMirrorIndices.length > 0) {
      await sleepAbortable(Math.min(4000, retryBaseDelayMs * 2), signal);
      for (let k = 0; k < retryableMirrorIndices.length; k++) {
        const url = OVERPASS_MIRRORS[retryableMirrorIndices[k]];
        try {
          return await fetchOverpassEndpoint(url, query, signal);
        } catch (err) {
          if (signal?.aborted && isAbortError(err)) throw err;
          lastErr = err;
          if (isRetryableOverpassError(err) && k < retryableMirrorIndices.length - 1) {
            const delayMs = Math.min(
              4000,
              Math.max(retryBaseDelayMs * (k + 2), err.retryAfterMs ?? 0),
            );
            await sleepAbortable(delayMs, signal);
          }
        }
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error('All Overpass mirrors failed');
  } finally {
    lastOverpassFinishMs = Date.now();
    releaseOverpassSlot();
  }
}

/**
 * Fetches 3D village building footprints for a loaded `Domain3DPack` (`REQ-BLD-01..05`).
 * 1. Checks memory + localStorage (7d TTL) cache.
 * 2. Tries pre-baked static/R2 `buildings.json` (`/packs/{slug}/buildings.json` or
 *    `/api/packs/{slug}/buildings.json` when `opts.healthMode === 'local_server'`).
 * 3. Falls back on 404 to sequential clustered-village Overpass (`<= 6` tight `1.2 km × 1.2 km`
 *    bboxes across 3 mirrors with 429/504 backoff retry).
 */
export async function fetchDomainBuildings(
  pack: Loaded3DPack,
  signal?: AbortSignal,
  opts?: FetchBuildingsOptions,
): Promise<FetchBuildingsResult> {
  const { manifest, vectors } = pack;
  if (!hasValidGeoOrigin(manifest)) {
    throw new Error('PACK_MISSING_GEO_ORIGIN');
  }
  if (signal?.aborted) throw makeAbortError();

  const healthMode: BuildingsHealthMode = opts?.healthMode ?? 'static';
  const overpassSpacingMs = opts?.overpassSpacingMs ?? OVERPASS_MIN_SPACING_MS;
  const retryBaseDelayMs = opts?.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;

  const originLat = manifest.origin_lat!;
  const originLon = manifest.origin_lon!;
  const clusterBboxes = computeVillageClusterBboxesGeo(
    originLat,
    originLon,
    manifest.bounds_m.width_x_m,
    manifest.bounds_m.depth_z_m,
    vectors,
  );

  const clusterKey = clusterBboxes
    .map((b) => `${b.south.toFixed(3)},${b.west.toFixed(3)}`)
    .join(';');
  const cacheKey = `${STORAGE_PREFIX}${manifest.slug}:${clusterKey}`;

  // Tier 1: Memory cache
  const memHit = memoryCache.get(cacheKey);
  if (memHit && Date.now() <= memHit.expiresAt) {
    return {
      buildings: memHit.buildings,
      totalMatched: memHit.totalMatched,
      truncated: memHit.truncated,
      fromCache: true,
      source: memHit.source ?? 'overpass',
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
      source: lsHit.source ?? 'overpass',
      attribution: OVERPASS_ATTRIBUTION,
    };
  }

  // Deduplicate in-flight requests per cacheKey + healthMode
  const flightKey = `${cacheKey}|${healthMode}`;
  let shared = inFlightMap.get(flightKey);
  if (!shared) {
    shared = (async (): Promise<FetchBuildingsResult> => {
      try {
        // Fast-path (`REQ-BLD-05`): pre-baked static/R2 or local-server `buildings.json`
        const prebaked = await tryFetchPrebakedPackBuildings(manifest.slug, healthMode, signal);
        if (prebaked !== null) {
          const now = Date.now();
          const record: CachedBuildingsRecord = {
            savedAt: now,
            expiresAt: now + BUILDINGS_CACHE_TTL_MS,
            totalMatched: prebaked.totalMatched,
            truncated: prebaked.truncated,
            source: 'pack',
            buildings: prebaked.buildings,
          };
          memoryCache.set(cacheKey, record);
          writeLocalStorageCache(cacheKey, record);
          return {
            buildings: prebaked.buildings,
            totalMatched: prebaked.totalMatched,
            truncated: prebaked.truncated,
            fromCache: false,
            source: 'pack',
            attribution: OVERPASS_ATTRIBUTION,
          };
        }

        // Fallback (`REQ-BLD-05`): compact clustered-village Overpass union query across 3 mirrors
        const query = buildOverpassBuildingsQuery(clusterBboxes);
        const data = await fetchOverpassWithMirrorsAndBackoff(
          query,
          signal,
          overpassSpacingMs,
          retryBaseDelayMs,
        );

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
          source: 'overpass',
          buildings,
        };
        memoryCache.set(cacheKey, record);
        writeLocalStorageCache(cacheKey, record);

        return {
          buildings,
          totalMatched,
          truncated,
          fromCache: false,
          source: 'overpass',
          attribution: OVERPASS_ATTRIBUTION,
        };
      } finally {
        inFlightMap.delete(flightKey);
      }
    })();

    inFlightMap.set(flightKey, shared);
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

/** Clears memory cache, localStorage building cache, and resets Overpass spacing timer (useful for tests or manual refresh). */
export function clearBuildingsCache(): void {
  memoryCache.clear();
  inFlightMap.clear();
  lastOverpassFinishMs = 0;
  if (typeof localStorage !== 'undefined') {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith(STORAGE_PREFIX) || k.startsWith(STORAGE_PREFIX_V1))) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  }
}
