// Single-Draw-Call Merged 3D Alpine Village Chalets & Lift Stations (`REQ-BLD-02..03`, `REQ-BLD-07..08`).
// - Merges up to 2,500 OSM building footprints + synthetic lift terminal stations into ONE
//   `THREE.BufferGeometry` / ONE `THREE.Mesh` (strictly 1 draw call per resort!).
// - Bilinearly drapes every ground footprint onto `pack.elevations` with a -2.0 m foundation skirt
//   (or elevates cantilevered `building:part` volumes via `minHeightM`) so zero buildings float.
// - Supports `gabled` (0.75 m eaves overhangs + closed gable end walls), `hipped`, `pyramidal`,
//   `skillion`, L/U-shaped pitched chalet roofs (`<= 10` vertices), and triangulated `flat` roofs.
// - Procedural zero-texture architectural GLSL facade shader (`fwidth`-antialiased):
//   stone base plinth (0..2.8 m), material-coded upper walls (`timber` / `plaster` / `stone` /
//   `modern` / `station`), balcony floor ledges, realistic reflective daytime + warm glowing
//   twilight/night windows, under-eaves ambient occlusion, Exolune `FilmCurve`, and exact sRGB fog.
// - Real Ground Snowpack coupling on roofs (`updateSnowpack`): dry slate/shingle/metal roofs at
//   `0 cm` summer snow vs thick alpine snow cushions in winter (`>= 50 cm`).

import * as THREE from 'three';
import type { AtmosphereMood, BuildingFootprint3D, Loaded3DPack, VectorLift3D } from '../types';
import { atmosphereMoodToInt, getMoodScenePalette } from './terrainShader';

const WORLD_SCALE = 0.01; // 1 Three.js unit = 100 real meters
const FOUNDATION_SKIRT_M = 2.0;
const EAVE_OVERHANG_M = 0.75;
const EAVE_DROP_M = 0.24;
const MAX_BUILDINGS = 2500;
const MAX_SYNTHETIC_STATIONS = 120;

export type ResolvedRoofShape = 'gabled' | 'hipped' | 'pyramidal' | 'skillion' | 'flat';
export type ResolvedWallMat = 'timber' | 'plaster' | 'stone' | 'modern' | 'station';

export interface BuildingsLayer {
  mesh: THREE.Mesh;
  buildingCount: number;
  syntheticStationCount: number;
  updateExag: (exag: number) => void;
  updateMood: (mood: AtmosphereMood, lightTheme: boolean) => void;
  updateSnowline: (enabled: boolean, snowlineM: number) => void;
  updateSnowpack: (active: boolean, cover: number, baseM: number) => void;
  dispose: () => void;
}

/**
 * Exact bilinear elevation sampler matching `snowline_export::sample_heightmap_bilinear`.
 * Convention: `xM` in `[-widthXM/2, +widthXM/2]` (+East),
 * `zM` in `[-depthZM/2, +depthZM/2]` (+South, row 0 = North).
 */
function sampleHeightmapBilinearLocal(
  elevations: Float32Array,
  gridX: number,
  gridZ: number,
  widthXM: number,
  depthZM: number,
  xM: number,
  zM: number,
): number {
  if (gridX < 2 || gridZ < 2 || elevations.length < gridX * gridZ) {
    return elevations[0] ?? 0;
  }
  const uNorm = Math.max(0, Math.min(1, (xM + 0.5 * widthXM) / widthXM));
  const vNorm = Math.max(0, Math.min(1, (zM + 0.5 * depthZM) / depthZM));
  const u = uNorm * (gridX - 1);
  const v = vNorm * (gridZ - 1);

  const x0 = Math.min(Math.floor(u), gridX - 2);
  const z0 = Math.min(Math.floor(v), gridZ - 2);
  const tx = u - x0;
  const tz = v - z0;

  const e00 = elevations[z0 * gridX + x0];
  const e10 = elevations[z0 * gridX + x0 + 1];
  const e01 = elevations[(z0 + 1) * gridX + x0];
  const e11 = elevations[(z0 + 1) * gridX + x0 + 1];

  const e0 = e00 + (e10 - e00) * tx;
  const e1 = e01 + (e11 - e01) * tx;
  return e0 + (e1 - e0) * tz;
}

/**
 * Signed 2D area * 2 in `(xM, zM)` coordinates.
 * In Three.js `(X=East, Y=Up, Z=South)`, a ring viewed CCW from +Y has `signedArea2 < 0`.
 */
function signedArea2XZ(poly: [number, number][]): number {
  let acc = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = poly[i];
    const [x1, z1] = poly[(i + 1) % n];
    acc += x0 * z1 - x1 * z0;
  }
  return acc;
}

/** Check if a ring oriented CCW from +Y (`signedArea2XZ < 0`) is strictly convex. */
function isConvexCCWFromUp(poly: [number, number][]): boolean {
  const n = poly.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const c = poly[(i + 2) % n];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (cross > 1e-4) return false;
  }
  return true;
}

/** Point-in-polygon ray test in XZ coordinates. */
function isPointInPolyXZ(px: number, pz: number, poly: [number, number][]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Offsets a CCW-from-+Y polygon outward by `offsetM` (e.g. `0.75 m` chalet eaves overhang)
 * via mitered edge-normal bisectors with clamped spike guard.
 */
function offsetPolygonCCW(poly: [number, number][], offsetM: number): [number, number][] {
  const n = poly.length;
  const out: [number, number][] = new Array(n);
  const maxMiter = Math.abs(offsetM) * 1.65;

  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];

    const e0x = curr[0] - prev[0];
    const e0z = curr[1] - prev[1];
    const l0 = Math.hypot(e0x, e0z) || 1;
    // Outward normal for CCW-from-+Y is (dz, -dx)
    const n0x = e0z / l0;
    const n0z = -e0x / l0;

    const e1x = next[0] - curr[0];
    const e1z = next[1] - curr[1];
    const l1 = Math.hypot(e1x, e1z) || 1;
    const n1x = e1z / l1;
    const n1z = -e1x / l1;

    let bx = n0x + n1x;
    let bz = n0z + n1z;
    const bLen = Math.hypot(bx, bz);
    if (bLen < 1e-4) {
      out[i] = [curr[0] + n0x * offsetM, curr[1] + n0z * offsetM];
      continue;
    }
    bx /= bLen;
    bz /= bLen;

    const cosHalf = Math.max(0.35, bx * n0x + bz * n0z);
    const miterLen = Math.max(-maxMiter, Math.min(maxMiter, offsetM / cosHalf));
    out[i] = [curr[0] + bx * miterLen, curr[1] + bz * miterLen];
  }
  return out;
}

interface Obb2D {
  ux: number;
  uz: number;
  vx: number;
  vz: number;
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  lenU: number;
  lenV: number;
}

/** Minimum-area 2D oriented bounding box aligned with polygon edges, with `lenU >= lenV`. */
function computeMinObbXZ(poly: [number, number][]): Obb2D {
  let bestArea = Infinity;
  let best: Obb2D = {
    ux: 1,
    uz: 0,
    vx: 0,
    vz: 1,
    minU: 0,
    maxU: 1,
    minV: 0,
    maxV: 1,
    lenU: 1,
    lenV: 1,
  };
  const n = poly.length;

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const ux = dx / len;
    const uz = dz / len;
    const vx = -uz;
    const vz = ux;

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let j = 0; j < n; j++) {
      const px = poly[j][0];
      const pz = poly[j][1];
      const u = px * ux + pz * uz;
      const v = px * vx + pz * vz;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const lu = maxU - minU;
    const lv = maxV - minV;
    const area = lu * lv;
    if (area < bestArea) {
      bestArea = area;
      if (lu >= lv) {
        best = { ux, uz, vx, vz, minU, maxU, minV, maxV, lenU: lu, lenV: lv };
      } else {
        best = {
          ux: vx,
          uz: vz,
          vx: -ux,
          vz: -uz,
          minU: minV,
          maxU: maxV,
          minV: -maxU,
          maxV: -minU,
          lenU: lv,
          lenV: lu,
        };
      }
    }
  }
  return best;
}

function parseHexColorRgb(hex?: string): [number, number, number] | null {
  if (!hex || typeof hex !== 'string') return null;
  const trimmed = hex.trim();
  const m = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 0xff) / 255, ((v >> 8) & 0xff) / 255, (v & 0xff) / 255];
}

function wallMatToCode(mat: ResolvedWallMat): number {
  switch (mat) {
    case 'timber':
      return 0;
    case 'plaster':
      return 1;
    case 'stone':
      return 2;
    case 'modern':
      return 3;
    case 'station':
      return 4;
  }
}

function inferWallMat(b: BuildingFootprint3D, hash: number): ResolvedWallMat {
  if (
    b.wallMat === 'timber' ||
    b.wallMat === 'plaster' ||
    b.wallMat === 'stone' ||
    b.wallMat === 'modern' ||
    b.wallMat === 'station'
  ) {
    return b.wallMat;
  }
  const bt = (b.buildingType || '').toLowerCase();
  if (bt === 'service' || bt === 'lift_station' || bt === 'station') return 'station';
  if (bt === 'chalet' || bt === 'cabin') return hash < 0.72 ? 'timber' : 'plaster';
  if (bt === 'commercial' || bt === 'retail') return hash < 0.52 ? 'modern' : 'plaster';
  if (bt === 'hotel' || bt === 'apartments') {
    if (hash < 0.44) return 'plaster';
    if (hash < 0.78) return 'timber';
    return 'stone';
  }
  if (hash < 0.42) return 'timber';
  if (hash < 0.76) return 'plaster';
  return 'stone';
}

function inferRoofShape(
  b: BuildingFootprint3D,
  n: number,
  obb: Obb2D,
  hash: number,
): ResolvedRoofShape {
  if (
    b.roofShape === 'gabled' ||
    b.roofShape === 'hipped' ||
    b.roofShape === 'pyramidal' ||
    b.roofShape === 'skillion' ||
    b.roofShape === 'flat'
  ) {
    return b.roofShape;
  }
  if (b.roofStyle === 'flat') return 'flat';
  if (n > 10) return 'flat';
  if (obb.lenU <= obb.lenV * 1.16) return 'pyramidal';
  return hash < 0.58 ? 'gabled' : 'hipped';
}

// Material-coded alpine facade base palettes (`REQ-BLD-08`)
function facadeColorForMat(mat: ResolvedWallMat, hash: number): [number, number, number] {
  const tint = 0.93 + 0.14 * ((hash * 13.7) % 1);
  let base: [number, number, number];
  switch (mat) {
    case 'timber':
      base = hash < 0.5 ? [0.64, 0.50, 0.36] : [0.56, 0.43, 0.31]; // Warm weathered Alpine larch
      break;
    case 'stone':
      base = hash < 0.5 ? [0.62, 0.61, 0.58] : [0.54, 0.53, 0.51]; // Savoyard alpine masonry
      break;
    case 'modern':
      base = hash < 0.5 ? [0.76, 0.78, 0.80] : [0.67, 0.70, 0.74]; // Architectural concrete/glass
      break;
    case 'station':
      base = [0.36, 0.40, 0.46]; // Technical steel / dark anodized lift terminal
      break;
    case 'plaster':
    default:
      base = hash < 0.5 ? [0.87, 0.84, 0.79] : [0.83, 0.81, 0.77]; // Warm Savoyard lime plaster
      break;
  }
  return [
    Math.min(1, base[0] * tint),
    Math.min(1, base[1] * tint),
    Math.min(1, base[2] * tint),
  ];
}

const ROOF_PALETTE: [number, number, number][] = [
  [0.24, 0.27, 0.33], // Alpine slate #3d4554
  [0.32, 0.28, 0.25], // Dark larch shingle #524740
  [0.36, 0.38, 0.42], // Mountain lauze stone tile #5c616b
  [0.44, 0.28, 0.24], // Warm alpine terracotta / oxidized copper #70473d
];

function isMajorLiftForStation(liftType: string): boolean {
  const lt = (liftType || '').toLowerCase();
  return (
    lt === 'gondola' ||
    lt === 'cable_car' ||
    lt === 'mixed_lift' ||
    lt === 'chair_lift' ||
    lt === 'funicular'
  );
}

/**
 * Generates synthetic lift terminal station footprints at major lift endpoints
 * where no existing OSM building lies within `18 m` (`REQ-BLD-07`).
 */
function buildSyntheticLiftStations(
  footprints: BuildingFootprint3D[],
  lifts: VectorLift3D[],
  widthXM: number,
  depthZM: number,
): BuildingFootprint3D[] {
  if (!lifts || lifts.length === 0) return [];
  const halfW = widthXM * 0.5 - 12;
  const halfD = depthZM * 0.5 - 12;
  if (halfW <= 0 || halfD <= 0) return [];

  const stations: BuildingFootprint3D[] = [];
  const placedCenters: [number, number][] = [];
  const osmClearSq = 18 * 18;
  const stationClearSq = 20 * 20;

  for (let li = 0; li < lifts.length && stations.length < MAX_SYNTHETIC_STATIONS; li++) {
    const lift = lifts[li];
    if (!isMajorLiftForStation(lift.lift_type)) continue;
    const pts = lift.points;
    if (!pts || pts.length < 6) continue;
    const nPts = Math.floor(pts.length / 3);
    if (nPts < 2) continue;

    const isMajorCab =
      lift.lift_type === 'gondola' ||
      lift.lift_type === 'cable_car' ||
      lift.lift_type === 'mixed_lift' ||
      lift.lift_type === 'funicular';
    const lenU = isMajorCab ? 15.5 : 10.5;
    const lenV = isMajorCab ? 8.8 : 6.2;
    const stationH = isMajorCab ? 7.0 : 5.0;

    const endpoints: Array<{ x: number; z: number; tx: number; tz: number; tag: string }> = [
      {
        x: pts[0],
        z: pts[2],
        tx: pts[3] - pts[0],
        tz: pts[5] - pts[2],
        tag: 'base',
      },
      {
        x: pts[(nPts - 1) * 3],
        z: pts[(nPts - 1) * 3 + 2],
        tx: pts[(nPts - 1) * 3] - pts[(nPts - 2) * 3],
        tz: pts[(nPts - 1) * 3 + 2] - pts[(nPts - 2) * 3 + 2],
        tag: 'top',
      },
    ];

    for (const ep of endpoints) {
      if (stations.length >= MAX_SYNTHETIC_STATIONS) break;
      if (!Number.isFinite(ep.x) || !Number.isFinite(ep.z)) continue;
      if (Math.abs(ep.x) > halfW || Math.abs(ep.z) > halfD) continue;

      let blocked = false;
      for (let bi = 0; bi < footprints.length; bi++) {
        const dx = footprints[bi].centroidXM - ep.x;
        const dz = footprints[bi].centroidZM - ep.z;
        if (dx * dx + dz * dz < osmClearSq) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      for (let si = 0; si < placedCenters.length; si++) {
        const dx = placedCenters[si][0] - ep.x;
        const dz = placedCenters[si][1] - ep.z;
        if (dx * dx + dz * dz < stationClearSq) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      const tLen = Math.hypot(ep.tx, ep.tz) || 1;
      const ux = ep.tx / tLen;
      const uz = ep.tz / tLen;
      const vx = -uz;
      const vz = ux;
      const hu = lenU * 0.5;
      const hv = lenV * 0.5;

      // Rectangle aligned with cable axis (CCW viewed from +Y)
      const poly: [number, number][] = [
        [ep.x - ux * hu - vx * hv, ep.z - uz * hu - vz * hv],
        [ep.x - ux * hu + vx * hv, ep.z - uz * hu + vz * hv],
        [ep.x + ux * hu + vx * hv, ep.z + uz * hu + vz * hv],
        [ep.x + ux * hu - vx * hv, ep.z + uz * hu - vz * hv],
      ];

      placedCenters.push([ep.x, ep.z]);
      stations.push({
        id: `station:${lift.id}:${ep.tag}`,
        polygon: poly,
        centroidXM: ep.x,
        centroidZM: ep.z,
        heightM: stationH,
        roofStyle: 'pitched',
        buildingType: 'service',
        areaSqM: lenU * lenV,
        hash: ((li * 0.6180339887 + (ep.tag === 'top' ? 0.37 : 0.11)) % 1),
        levels: isMajorCab ? 2 : 1,
        roofShape: 'skillion',
        roofHeightM: isMajorCab ? 1.8 : 1.3,
        wallMat: 'station',
        roofColor: '#2d3748',
      });
    }
  }

  return stations;
}

interface MeshBuffers {
  positions: number[];
  normals: number[];
  colors: number[];
  elevAnchors: number[];
  buildingData: number[];
  archMeta: number[];
}

function pushTri(
  buf: MeshBuffers,
  ax: number,
  ayAnchor: number,
  ayOffset: number,
  az: number,
  aU: number,
  bx: number,
  byAnchor: number,
  byOffset: number,
  bz: number,
  bU: number,
  cx: number,
  cyAnchor: number,
  cyOffset: number,
  cz: number,
  cU: number,
  nx: number,
  ny: number,
  nz: number,
  col: [number, number, number],
  isRoof: number,
  hash: number,
  wallMatCode: number,
  eaveTopOffsetM: number,
  minHeightM: number,
  levels: number,
): void {
  const ay = (ayAnchor + ayOffset) * WORLD_SCALE;
  const by = (byAnchor + byOffset) * WORLD_SCALE;
  const cy = (cyAnchor + cyOffset) * WORLD_SCALE;

  buf.positions.push(
    ax * WORLD_SCALE,
    ay,
    az * WORLD_SCALE,
    bx * WORLD_SCALE,
    by,
    bz * WORLD_SCALE,
    cx * WORLD_SCALE,
    cy,
    cz * WORLD_SCALE,
  );
  buf.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  buf.colors.push(col[0], col[1], col[2], col[0], col[1], col[2], col[0], col[1], col[2]);
  buf.elevAnchors.push(ayAnchor, ayOffset, byAnchor, byOffset, cyAnchor, cyOffset);
  buf.buildingData.push(isRoof, aU, hash, isRoof, bU, hash, isRoof, cU, hash);
  buf.archMeta.push(
    wallMatCode,
    eaveTopOffsetM,
    minHeightM,
    levels,
    wallMatCode,
    eaveTopOffsetM,
    minHeightM,
    levels,
    wallMatCode,
    eaveTopOffsetM,
    minHeightM,
    levels,
  );
}

function pushOrientedRoofTri(
  buf: MeshBuffers,
  ax: number,
  ayAnchor: number,
  ayOffset: number,
  az: number,
  bx: number,
  byAnchor: number,
  byOffset: number,
  bz: number,
  cx: number,
  cyAnchor: number,
  cyOffset: number,
  cz: number,
  col: [number, number, number],
  hash: number,
  wallMatCode: number,
  eaveTopOffsetM: number,
  minHeightM: number,
  levels: number,
): void {
  const ay = ayAnchor + ayOffset;
  const by = byAnchor + byOffset;
  const cy = cyAnchor + cyOffset;

  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;

  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;

  // Guarantee upward-facing roof normal (+Y)
  if (ny < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
    const len = Math.hypot(nx, ny, nz) || 1;
    pushTri(
      buf,
      ax,
      ayAnchor,
      ayOffset,
      az,
      0,
      cx,
      cyAnchor,
      cyOffset,
      cz,
      0,
      bx,
      byAnchor,
      byOffset,
      bz,
      0,
      nx / len,
      ny / len,
      nz / len,
      col,
      1,
      hash,
      wallMatCode,
      eaveTopOffsetM,
      minHeightM,
      levels,
    );
    return;
  }

  const len = Math.hypot(nx, ny, nz) || 1;
  pushTri(
    buf,
    ax,
    ayAnchor,
    ayOffset,
    az,
    0,
    bx,
    byAnchor,
    byOffset,
    bz,
    0,
    cx,
    cyAnchor,
    cyOffset,
    cz,
    0,
    nx / len,
    ny / len,
    nz / len,
    col,
    1,
    hash,
    wallMatCode,
    eaveTopOffsetM,
    minHeightM,
    levels,
  );
}

function pushVerticalWallQuad(
  buf: MeshBuffers,
  ax: number,
  az: number,
  cx: number,
  cz: number,
  baseAnchor: number,
  baseOffset: number,
  topAnchor: number,
  topOffsetA: number,
  topOffsetC: number,
  u0: number,
  u1: number,
  nx: number,
  nz: number,
  facadeCol: [number, number, number],
  hash: number,
  wallMatCode: number,
  eaveTopOffsetM: number,
  minHeightM: number,
  levels: number,
): void {
  pushTri(
    buf,
    ax,
    baseAnchor,
    baseOffset,
    az,
    u0,
    cx,
    baseAnchor,
    baseOffset,
    cz,
    u1,
    cx,
    topAnchor,
    topOffsetC,
    cz,
    u1,
    nx,
    0,
    nz,
    facadeCol,
    0,
    hash,
    wallMatCode,
    eaveTopOffsetM,
    minHeightM,
    levels,
  );
  pushTri(
    buf,
    ax,
    baseAnchor,
    baseOffset,
    az,
    u0,
    cx,
    topAnchor,
    topOffsetC,
    cz,
    u1,
    ax,
    topAnchor,
    topOffsetA,
    az,
    u0,
    nx,
    0,
    nz,
    facadeCol,
    0,
    hash,
    wallMatCode,
    eaveTopOffsetM,
    minHeightM,
    levels,
  );
}

/**
 * Pure geometry builder merging all building footprints (+ optional synthetic lift terminal
 * stations) into a SINGLE `THREE.BufferGeometry` (1 draw call).
 */
export function buildMergedBuildingsGeometry(
  footprints: BuildingFootprint3D[],
  pack: Loaded3DPack,
  lifts?: VectorLift3D[],
): { geometry: THREE.BufferGeometry; count: number; syntheticStationCount: number } {
  const { manifest, elevations } = pack;
  const gridX = manifest.heightmap.grid_x;
  const gridZ = manifest.heightmap.grid_z;
  const widthXM = manifest.bounds_m.width_x_m;
  const depthZM = manifest.bounds_m.depth_z_m;

  const baseList = footprints.slice(0, MAX_BUILDINGS);
  const syntheticStations = lifts
    ? buildSyntheticLiftStations(baseList, lifts, widthXM, depthZM)
    : [];
  const allItems =
    syntheticStations.length > 0 ? [...baseList, ...syntheticStations] : baseList;

  const buf: MeshBuffers = {
    positions: [],
    normals: [],
    colors: [],
    elevAnchors: [],
    buildingData: [],
    archMeta: [],
  };

  let builtCount = 0;
  let builtSyntheticStations = 0;
  const osmLimit = baseList.length;

  for (let bi = 0; bi < allItems.length; bi++) {
    const isSynthetic = bi >= osmLimit;
    const b = allItems[bi];
    if (!b.polygon || b.polygon.length < 3) continue;

    // Normalize polygon orientation so it is strictly CCW viewed from +Y (`signedArea2XZ < 0`)
    const area2 = signedArea2XZ(b.polygon);
    if (Math.abs(area2) < 1.0) continue;
    const poly: [number, number][] =
      area2 < 0 ? b.polygon : [...b.polygon].reverse();
    const n = poly.length;

    // Sample terrain heightmap bilinearly at every footprint vertex & centroid
    let yMin = Infinity;
    let yMax = -Infinity;
    for (let i = 0; i < n; i++) {
      const e = sampleHeightmapBilinearLocal(
        elevations,
        gridX,
        gridZ,
        widthXM,
        depthZM,
        poly[i][0],
        poly[i][1],
      );
      if (e < yMin) yMin = e;
      if (e > yMax) yMax = e;
    }
    const yCenter = sampleHeightmapBilinearLocal(
      elevations,
      gridX,
      gridZ,
      widthXM,
      depthZM,
      b.centroidXM,
      b.centroidZM,
    );
    if (yCenter < yMin) yMin = yCenter;
    if (yCenter > yMax) yMax = yCenter;

    const minHeightM =
      typeof b.minHeightM === 'number' && Number.isFinite(b.minHeightM)
        ? Math.max(0, Math.min(40, b.minHeightM))
        : 0;
    const yRefM = Math.max(yCenter, yMax - 1.0);
    const totalH = Math.max(3.0, Math.min(65.0, b.heightM));
    const structH = Math.max(2.6, totalH - minHeightM);

    const hash = Number.isFinite(b.hash) ? Math.abs(b.hash) % 1 : (bi * 0.6180339887) % 1;
    const wallMat = inferWallMat(b, hash);
    const wallMatCode = wallMatToCode(wallMat);
    const levels =
      typeof b.levels === 'number' && Number.isFinite(b.levels) && b.levels >= 1
        ? Math.min(20, Math.round(b.levels))
        : Math.max(1, Math.round(structH / 3.1));

    const facadeCol = facadeColorForMat(wallMat, hash);
    const parsedRoof = parseHexColorRgb(b.roofColor);
    const roofBase =
      parsedRoof ??
      ROOF_PALETTE[Math.floor(((hash * 7.31) % 1) * ROOF_PALETTE.length) % ROOF_PALETTE.length];
    const roofCol: [number, number, number] = parsedRoof
      ? roofBase
      : [
          Math.min(1, roofBase[0] * (0.94 + 0.12 * hash)),
          Math.min(1, roofBase[1] * (0.94 + 0.12 * hash)),
          Math.min(1, roofBase[2] * (0.94 + 0.12 * hash)),
        ];

    const obb = computeMinObbXZ(poly);
    const convex = isConvexCCWFromUp(poly);
    const roofShape = inferRoofShape(b, n, obb, hash);

    const hasPitchedRoof = roofShape !== 'flat' && n <= 10;
    let hRidge = 0;
    if (hasPitchedRoof) {
      if (typeof b.roofHeightM === 'number' && Number.isFinite(b.roofHeightM) && b.roofHeightM > 0.4) {
        hRidge = Math.max(0.9, Math.min(7.5, Math.min(b.roofHeightM, structH * 0.62)));
      } else {
        hRidge = Math.max(1.5, Math.min(4.8, 0.30 * obb.lenV));
      }
    }
    const hWall = hasPitchedRoof ? Math.max(2.6, structH - hRidge) : structH;
    const baseAnchor = minHeightM > 0.05 ? yRefM : yMin - FOUNDATION_SKIRT_M;
    const baseOffset = minHeightM > 0.05 ? minHeightM : 0;
    const eaveOffset = minHeightM + hWall;
    const ridgeTopOffset = eaveOffset + hRidge;

    // Helper for skillion per-vertex top height along OBB short axis (`v`)
    const skillionOffsetAt = (x: number, z: number): number => {
      const v = x * obb.vx + z * obb.vz;
      const frac = obb.lenV > 1e-3 ? Math.max(0, Math.min(1, (v - obb.minV) / obb.lenV)) : 0;
      return eaveOffset + frac * hRidge;
    };

    // 1. Extrude perimeter walls from foundation skirt (or `minHeightM`) up to eaves
    let perimU = 0;
    const edgeU0 = new Float32Array(n);
    const edgeU1 = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const c = poly[(i + 1) % n];
      const dx = c[0] - a[0];
      const dz = c[1] - a[1];
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen < 1e-4) continue;

      const nx = dz / edgeLen;
      const nz = -dx / edgeLen;
      const u0 = perimU;
      const u1 = perimU + edgeLen;
      edgeU0[i] = u0;
      edgeU1[i] = u1;
      perimU = u1;

      const topA = roofShape === 'skillion' && convex ? skillionOffsetAt(a[0], a[1]) : eaveOffset;
      const topC = roofShape === 'skillion' && convex ? skillionOffsetAt(c[0], c[1]) : eaveOffset;

      pushVerticalWallQuad(
        buf,
        a[0],
        a[1],
        c[0],
        c[1],
        baseAnchor,
        baseOffset,
        yRefM,
        topA,
        topC,
        u0,
        u1,
        nx,
        nz,
        facadeCol,
        hash,
        wallMatCode,
        eaveOffset,
        minHeightM,
        levels,
      );
    }

    // 2. Build roof: 0.75 m eave overhangs, closed gables, hipped, skillion, L/U chalet, or flat
    if (roofShape === 'skillion' && convex) {
      const eavePoly = offsetPolygonCCW(poly, EAVE_OVERHANG_M);
      const contour = eavePoly.map(([x, z]) => new THREE.Vector2(x, z));
      const faces = THREE.ShapeUtils.triangulateShape(contour, []);
      for (const [ia, ib, ic] of faces) {
        const pA = eavePoly[ia];
        const pB = eavePoly[ib];
        const pC = eavePoly[ic];
        pushOrientedRoofTri(
          buf,
          pA[0],
          yRefM,
          skillionOffsetAt(pA[0], pA[1]) - EAVE_DROP_M * 0.5,
          pA[1],
          pB[0],
          yRefM,
          skillionOffsetAt(pB[0], pB[1]) - EAVE_DROP_M * 0.5,
          pB[1],
          pC[0],
          yRefM,
          skillionOffsetAt(pC[0], pC[1]) - EAVE_DROP_M * 0.5,
          pC[1],
          roofCol,
          hash,
          wallMatCode,
          eaveOffset,
          minHeightM,
          levels,
        );
      }
      if (isSynthetic) builtSyntheticStations++;
      else builtCount++;
      continue;
    }

    if (hasPitchedRoof && convex && n <= 8) {
      const eavePoly = offsetPolygonCCW(poly, EAVE_OVERHANG_M);
      const eaveOuterOffset = eaveOffset - EAVE_DROP_M;
      const uMid = 0.5 * (obb.minU + obb.maxU);

      if (roofShape !== 'pyramidal' && n >= 4 && obb.lenU > obb.lenV * 1.12) {
        const sideIdx = new Int8Array(n);
        let transitions = 0;
        let sum0X = 0;
        let sum0Z = 0;
        let cnt0 = 0;
        let sum1X = 0;
        let sum1Z = 0;
        let cnt1 = 0;

        for (let i = 0; i < n; i++) {
          const u = poly[i][0] * obb.ux + poly[i][1] * obb.uz;
          if (u <= uMid) {
            sideIdx[i] = 0;
            sum0X += poly[i][0];
            sum0Z += poly[i][1];
            cnt0++;
          } else {
            sideIdx[i] = 1;
            sum1X += poly[i][0];
            sum1Z += poly[i][1];
            cnt1++;
          }
        }
        for (let i = 0; i < n; i++) {
          if (sideIdx[i] !== sideIdx[(i + 1) % n]) transitions++;
        }

        if (transitions === 2 && cnt0 >= 1 && cnt1 >= 1) {
          const half0X = sum0X / cnt0;
          const half0Z = sum0Z / cnt0;
          const half1X = sum1X / cnt1;
          const half1Z = sum1Z / cnt1;

          if (roofShape === 'gabled') {
            // Classic 2-slope Alpine chalet: closed vertical gable end walls + 0.75 m eave overhangs!
            const axisDx = half1X - half0X;
            const axisDz = half1Z - half0Z;
            const axisLen = Math.hypot(axisDx, axisDz) || 1;
            const axX = axisDx / axisLen;
            const axZ = axisDz / axisLen;

            // Roof ridge extends outward by EAVE_OVERHANG_M past both gable walls
            const r0ExtX = half0X - axX * EAVE_OVERHANG_M;
            const r0ExtZ = half0Z - axZ * EAVE_OVERHANG_M;
            const r1ExtX = half1X + axX * EAVE_OVERHANG_M;
            const r1ExtZ = half1Z + axZ * EAVE_OVERHANG_M;

            for (let i = 0; i < n; i++) {
              const j = (i + 1) % n;
              const sa = sideIdx[i];
              const sc = sideIdx[j];
              const aWall = poly[i];
              const cWall = poly[j];
              const aEave = eavePoly[i];
              const cEave = eavePoly[j];

              if (sa === 0 && sc === 0) {
                // Closed vertical gable triangle wall (`isRoof = 0`, wall material!)
                const dx = cWall[0] - aWall[0];
                const dz = cWall[1] - aWall[1];
                const len = Math.hypot(dx, dz) || 1;
                pushTri(
                  buf,
                  aWall[0],
                  yRefM,
                  eaveOffset,
                  aWall[1],
                  edgeU0[i],
                  cWall[0],
                  yRefM,
                  eaveOffset,
                  cWall[1],
                  edgeU1[i],
                  half0X,
                  yRefM,
                  ridgeTopOffset,
                  half0Z,
                  0.5 * (edgeU0[i] + edgeU1[i]),
                  dz / len,
                  0,
                  -dx / len,
                  facadeCol,
                  0,
                  hash,
                  wallMatCode,
                  ridgeTopOffset,
                  minHeightM,
                  levels,
                );
              } else if (sa === 1 && sc === 1) {
                // Opposite closed vertical gable triangle wall
                const dx = cWall[0] - aWall[0];
                const dz = cWall[1] - aWall[1];
                const len = Math.hypot(dx, dz) || 1;
                pushTri(
                  buf,
                  aWall[0],
                  yRefM,
                  eaveOffset,
                  aWall[1],
                  edgeU0[i],
                  cWall[0],
                  yRefM,
                  eaveOffset,
                  cWall[1],
                  edgeU1[i],
                  half1X,
                  yRefM,
                  ridgeTopOffset,
                  half1Z,
                  0.5 * (edgeU0[i] + edgeU1[i]),
                  dz / len,
                  0,
                  -dx / len,
                  facadeCol,
                  0,
                  hash,
                  wallMatCode,
                  ridgeTopOffset,
                  minHeightM,
                  levels,
                );
              } else if (sa === 0 && sc === 1) {
                // Long eave overhanging roof plane (aEave -> cEave -> r1Ext -> r0Ext)
                pushOrientedRoofTri(
                  buf,
                  aEave[0],
                  yRefM,
                  eaveOuterOffset,
                  aEave[1],
                  cEave[0],
                  yRefM,
                  eaveOuterOffset,
                  cEave[1],
                  r1ExtX,
                  yRefM,
                  ridgeTopOffset,
                  r1ExtZ,
                  roofCol,
                  hash,
                  wallMatCode,
                  eaveOffset,
                  minHeightM,
                  levels,
                );
                pushOrientedRoofTri(
                  buf,
                  aEave[0],
                  yRefM,
                  eaveOuterOffset,
                  aEave[1],
                  r1ExtX,
                  yRefM,
                  ridgeTopOffset,
                  r1ExtZ,
                  r0ExtX,
                  yRefM,
                  ridgeTopOffset,
                  r0ExtZ,
                  roofCol,
                  hash,
                  wallMatCode,
                  eaveOffset,
                  minHeightM,
                  levels,
                );
              } else {
                // Opposite long eave overhanging roof plane (aEave -> cEave -> r0Ext -> r1Ext)
                pushOrientedRoofTri(
                  buf,
                  aEave[0],
                  yRefM,
                  eaveOuterOffset,
                  aEave[1],
                  cEave[0],
                  yRefM,
                  eaveOuterOffset,
                  cEave[1],
                  r0ExtX,
                  yRefM,
                  ridgeTopOffset,
                  r0ExtZ,
                  roofCol,
                  hash,
                  wallMatCode,
                  eaveOffset,
                  minHeightM,
                  levels,
                );
                pushOrientedRoofTri(
                  buf,
                  aEave[0],
                  yRefM,
                  eaveOuterOffset,
                  aEave[1],
                  r0ExtX,
                  yRefM,
                  ridgeTopOffset,
                  r0ExtZ,
                  r1ExtX,
                  yRefM,
                  ridgeTopOffset,
                  r1ExtZ,
                  roofCol,
                  hash,
                  wallMatCode,
                  eaveOffset,
                  minHeightM,
                  levels,
                );
              }
            }
            if (isSynthetic) builtSyntheticStations++;
            else builtCount++;
            continue;
          }

          // Hipped 4-slope alpine chalet roof with 0.75 m eave overhangs all around
          const pull = Math.min(0.32, (obb.lenV / Math.max(obb.lenU, 0.1)) * 0.35);
          const r0x = half0X + (b.centroidXM - half0X) * pull;
          const r0z = half0Z + (b.centroidZM - half0Z) * pull;
          const r1x = half1X + (b.centroidXM - half1X) * pull;
          const r1z = half1Z + (b.centroidZM - half1Z) * pull;

          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const a = eavePoly[i];
            const c = eavePoly[j];
            const sa = sideIdx[i];
            const sc = sideIdx[j];
            if (sa === 0 && sc === 0) {
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                eaveOuterOffset,
                a[1],
                c[0],
                yRefM,
                eaveOuterOffset,
                c[1],
                r0x,
                yRefM,
                ridgeTopOffset,
                r0z,
                roofCol,
                hash,
                wallMatCode,
                eaveOffset,
                minHeightM,
                levels,
              );
            } else if (sa === 1 && sc === 1) {
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                eaveOuterOffset,
                a[1],
                c[0],
                yRefM,
                eaveOuterOffset,
                c[1],
                r1x,
                yRefM,
                ridgeTopOffset,
                r1z,
                roofCol,
                hash,
                wallMatCode,
                eaveOffset,
                minHeightM,
                levels,
              );
            } else if (sa === 0 && sc === 1) {
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                eaveOuterOffset,
                a[1],
                c[0],
                yRefM,
                eaveOuterOffset,
                c[1],
                r1x,
                yRefM,
                ridgeTopOffset,
                r1z,
                roofCol,
                hash,
                wallMatCode,
                eaveOffset,
                minHeightM,
                levels,
              );
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                eaveOuterOffset,
                a[1],
                r1x,
                yRefM,
                ridgeTopOffset,
                r1z,
                r0x,
                yRefM,
                ridgeTopOffset,
                r0z,
                roofCol,
                hash,
                wallMatCode,
                eaveOffset,
                minHeightM,
                levels,
              );
            } else {
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                eaveOuterOffset,
                a[1],
                c[0],
                yRefM,
                eaveOuterOffset,
                c[1],
                r0x,
                yRefM,
                ridgeTopOffset,
                r0z,
                roofCol,
                hash,
                wallMatCode,
                eaveOffset,
                minHeightM,
                levels,
              );
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                eaveOuterOffset,
                a[1],
                r0x,
                yRefM,
                ridgeTopOffset,
                r0z,
                r1x,
                yRefM,
                ridgeTopOffset,
                r1z,
                roofCol,
                hash,
                wallMatCode,
                eaveOffset,
                minHeightM,
                levels,
              );
            }
          }
          if (isSynthetic) builtSyntheticStations++;
          else builtCount++;
          continue;
        }
      }

      // Near-square / triangular convex alpine pyramid roof with 0.75 m eave overhang
      for (let i = 0; i < n; i++) {
        const a = eavePoly[i];
        const c = eavePoly[(i + 1) % n];
        pushOrientedRoofTri(
          buf,
          a[0],
          yRefM,
          eaveOuterOffset,
          a[1],
          c[0],
          yRefM,
          eaveOuterOffset,
          c[1],
          b.centroidXM,
          yRefM,
          ridgeTopOffset,
          b.centroidZM,
          roofCol,
          hash,
          wallMatCode,
          eaveOffset,
          minHeightM,
          levels,
        );
      }
      if (isSynthetic) builtSyntheticStations++;
      else builtCount++;
      continue;
    }

    // Non-convex L/U-shaped chalets (`<= 10` vertices, pitched): stepped hipped crown + inner ridge cap
    if (hasPitchedRoof && !convex && n <= 10) {
      const insetM = Math.max(0.85, Math.min(2.2, obb.lenV * 0.22));
      const innerPoly = offsetPolygonCCW(poly, -insetM);
      const innerArea2 = signedArea2XZ(innerPoly);
      let innerValid = innerArea2 < -0.5;
      if (innerValid) {
        for (let i = 0; i < n; i++) {
          if (!isPointInPolyXZ(innerPoly[i][0], innerPoly[i][1], poly)) {
            innerValid = false;
            break;
          }
        }
      }

      if (innerValid) {
        const eavePoly = offsetPolygonCCW(poly, EAVE_OVERHANG_M * 0.85);
        const eaveOuterOffset = eaveOffset - EAVE_DROP_M * 0.8;
        const crownOffset = eaveOffset + hRidge * 0.88;

        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const a = eavePoly[i];
          const c = eavePoly[j];
          const qa = innerPoly[i];
          const qc = innerPoly[j];
          pushOrientedRoofTri(
            buf,
            a[0],
            yRefM,
            eaveOuterOffset,
            a[1],
            c[0],
            yRefM,
            eaveOuterOffset,
            c[1],
            qc[0],
            yRefM,
            crownOffset,
            qc[1],
            roofCol,
            hash,
            wallMatCode,
            eaveOffset,
            minHeightM,
            levels,
          );
          pushOrientedRoofTri(
            buf,
            a[0],
            yRefM,
            eaveOuterOffset,
            a[1],
            qc[0],
            yRefM,
            crownOffset,
            qc[1],
            qa[0],
            yRefM,
            crownOffset,
            qa[1],
            roofCol,
            hash,
            wallMatCode,
            eaveOffset,
            minHeightM,
            levels,
          );
        }

        const innerContour = innerPoly.map(([x, z]) => new THREE.Vector2(x, z));
        const innerFaces = THREE.ShapeUtils.triangulateShape(innerContour, []);
        for (const [ia, ib, ic] of innerFaces) {
          const pA = innerPoly[ia];
          const pB = innerPoly[ib];
          const pC = innerPoly[ic];
          pushOrientedRoofTri(
            buf,
            pA[0],
            yRefM,
            crownOffset,
            pA[1],
            pB[0],
            yRefM,
            crownOffset,
            pB[1],
            pC[0],
            yRefM,
            crownOffset,
            pC[1],
            roofCol,
            hash,
            wallMatCode,
            eaveOffset,
            minHeightM,
            levels,
          );
        }
        if (isSynthetic) builtSyntheticStations++;
        else builtCount++;
        continue;
      }
    }

    // Flat roof triangulated cleanly with THREE.ShapeUtils.triangulateShape
    const contour = poly.map(([x, z]) => new THREE.Vector2(x, z));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const [ia, ib, ic] of faces) {
      const a = poly[ia];
      const pB = poly[ib];
      const pC = poly[ic];
      pushOrientedRoofTri(
        buf,
        a[0],
        yRefM,
        eaveOffset,
        a[1],
        pB[0],
        yRefM,
        eaveOffset,
        pB[1],
        pC[0],
        yRefM,
        eaveOffset,
        pC[1],
        roofCol,
        hash,
        wallMatCode,
        eaveOffset,
        minHeightM,
        levels,
      );
    }

    if (isSynthetic) builtSyntheticStations++;
    else builtCount++;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(buf.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(buf.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(buf.colors, 3));
  geometry.setAttribute('aElevAnchor', new THREE.Float32BufferAttribute(buf.elevAnchors, 2));
  geometry.setAttribute('aBuildingData', new THREE.Float32BufferAttribute(buf.buildingData, 3));
  geometry.setAttribute('aArchMeta', new THREE.Float32BufferAttribute(buf.archMeta, 4));
  geometry.computeBoundingSphere();

  return {
    geometry,
    count: builtCount,
    syntheticStationCount: builtSyntheticStations,
  };
}

const BUILDING_VERTEX_SHADER = /* glsl */ `
  attribute vec2 aElevAnchor;   // x = terrain anchor elevation (m), y = architectural height offset (m)
  attribute vec3 aBuildingData; // x = isRoof (0|1), y = wall perimeter U (m), z = building hash [0,1)
  attribute vec4 aArchMeta;     // x = wallMatCode (0..4), y = eaveTopOffsetM, z = minHeightM, w = levels

  uniform float uExag;

  varying vec3 vColor;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vElevM;
  varying float vArchHeightM;
  varying float vWallUM;
  varying float vIsRoof;
  varying float vHash;
  varying vec4 vArchMeta;

  void main() {
    vColor = color;
    vIsRoof = aBuildingData.x;
    vWallUM = aBuildingData.y;
    vHash = aBuildingData.z;
    vArchHeightM = aElevAnchor.y;
    vElevM = aElevAnchor.x + aElevAnchor.y;
    vArchMeta = aArchMeta;

    // Terrain foundation tracks exact uExag (zero floating on slopes);
    // architectural roof/wall proportions scale softly so chalets never stretch into spikes.
    float archScale = mix(1.0, uExag, 0.35);
    vec3 displaced = vec3(
      position.x,
      (aElevAnchor.x * uExag + aElevAnchor.y * archScale) * 0.01,
      position.z
    );

    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const BUILDING_FRAGMENT_SHADER = /* glsl */ `
  uniform int uMood;
  uniform int uLightTheme;
  uniform int uSnowlineEnabled;
  uniform float uSnowlineM;
  uniform float uSnowpackActive; // 0.0 = stylized winter default, 1.0 = driven by real snowDepthCm
  uniform float uSnowpackCover;  // 0.0 = dry bare summer roof .. 1.0 = deep winter snow cushion
  uniform float uSnowpackBaseM;  // estimated ground snowpack base elevation (m)
  uniform float uEmissiveStrength;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uAmbientColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec3 vColor;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vElevM;
  varying float vArchHeightM;
  varying float vWallUM;
  varying float vIsRoof;
  varying float vHash;
  varying vec4 vArchMeta;

  // Exact IEC 61966-2-1 inverse decoding linear THREE.Color uniforms back to sRGB
  vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), clamped));
  }

  // Exolune C1 hue-preserving Naka-Rushton highlight shoulder matching terrainShader.ts
  vec3 filmCurve(vec3 c) {
    vec3 pos = max(c, vec3(0.0));
    float peak = max(pos.r, max(pos.g, pos.b));
    if (peak <= 0.72) {
      return pos;
    }
    float x = peak - 0.72;
    float mapped = 0.72 + (0.28 * x) / (0.22 + x);
    return pos * (mapped / peak);
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 sunDir = normalize(uSunDir);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float diff = max(dot(n, sunDir), 0.0);
    float skyFill = 0.5 + 0.5 * n.y;

    vec3 sunColSrgb = linearToSrgb(uSunColor);
    vec3 ambColSrgb = linearToSrgb(uAmbientColor);
    vec3 baseCol = vColor;
    float emissiveBoost = 0.0;
    vec3 emissiveCol = vec3(0.0);
    float glassSpec = 0.0;

    if (vIsRoof > 0.5) {
      // Roof tile / shingle subtle course detail filtered by pixel footprint
      float fwRoof = max(length(fwidth(vWorldPos.xz)) * 100.0, 0.2);
      float roofDetailFade = 1.0 - smoothstep(1.2, 6.0, fwRoof);
      float shingle = sin(vWorldPos.x * 165.0 + vWorldPos.z * 165.0 + vHash * 19.0) * 0.5 + 0.5;
      baseCol *= 1.0 + (shingle - 0.5) * 0.12 * roofDetailFade;

      // Real Ground Snowpack coupling on roofs (REQ-BLD-08):
      // 0 cm summer date -> 100% dry bare slate/shingle/metal roofs; >= 50 cm winter -> thick snow cushion!
      float roofSnow = 0.0;
      if (uSnowpackActive > 0.5) {
        float cover = clamp(uSnowpackCover, 0.0, 1.0);
        if (cover > 0.001) {
          float elevMask = smoothstep(uSnowpackBaseM - 120.0, uSnowpackBaseM + 140.0, vElevM);
          float pitchHold = smoothstep(0.28, 0.84, n.y);
          roofSnow = clamp(cover * 1.12, 0.0, 1.0) * elevMask * pitchHold;
        }
      } else {
        if (uMood == 1 || uMood == 3) {
          roofSnow = 0.72 * smoothstep(0.25, 0.82, n.y);
        } else if (uMood == 2 || uMood == 4) {
          roofSnow = 0.48 * smoothstep(0.25, 0.82, n.y);
        } else {
          roofSnow = (uLightTheme == 1 ? 0.22 : 0.28) * smoothstep(0.25, 0.82, n.y);
        }
        if (uSnowlineEnabled == 1 && vElevM < uSnowlineM) {
          roofSnow *= 0.12;
        }
      }

      vec3 snowRoofCol = uMood == 4
        ? vec3(0.58, 0.70, 0.86)
        : (uMood == 2 ? vec3(0.95, 0.86, 0.82) : vec3(0.94, 0.96, 0.99));
      baseCol = mix(baseCol, snowRoofCol, roofSnow);
    } else {
      // Procedural Zero-Texture Architectural Alpine Facade Shader (REQ-BLD-08)
      float matCode = vArchMeta.x;
      float eaveTopM = vArchMeta.y;
      float minHeightM = vArchMeta.z;
      float hLocalM = max(0.0, vArchHeightM - minHeightM);
      float storyH = (matCode > 3.5) ? 3.5 : 3.05;
      float bayW = (matCode > 3.5) ? 2.4 : (matCode > 2.5 ? 2.3 : 2.65);

      float fwU = max(fwidth(vWallUM), 0.02);
      float fwH = max(fwidth(vArchHeightM), 0.02);
      float fwGrid = max(fwU / bayW, fwH / storyH);
      float detailFade = 1.0 - smoothstep(0.26, 0.92, fwGrid);
      float fineFade = 1.0 - smoothstep(0.08, 0.36, fwGrid);

      // 1. Stone base plinth (0..2.8 m above ground for ground-anchored volumes)
      if (minHeightM < 0.2 && hLocalM < 2.85) {
        float plinthMask = 1.0 - smoothstep(2.45, 2.85, hLocalM);
        float stoneCourse = 0.5 + 0.5 * sin(hLocalM * 8.5 + vHash * 12.0) * cos(vWallUM * 3.8);
        vec3 stonePlinthCol = mix(vec3(0.42, 0.42, 0.41), vec3(0.56, 0.54, 0.51), stoneCourse * fineFade + 0.4 * (1.0 - fineFade));
        baseCol = mix(baseCol, stonePlinthCol, plinthMask * (matCode > 3.5 ? 0.55 : 0.85));
      }

      // 2. Material-coded upper wall micro-texture (timber siding, plaster, stone ashlar, modern, lift station)
      if (fineFade > 0.01) {
        if (matCode < 0.5) {
          // Timber: horizontal alpine larch planks
          float plank = 0.5 + 0.5 * sin(hLocalM * 19.0 + vHash * 7.0);
          baseCol *= 1.0 + (plank - 0.5) * 0.14 * fineFade;
        } else if (matCode > 1.5 && matCode < 2.5) {
          // Stone masonry courses
          float ashlar = 0.5 + 0.5 * sin(hLocalM * 9.5) * sin(vWallUM * 5.2 + floor(hLocalM * 1.5) * 1.7);
          baseCol *= 1.0 + (ashlar - 0.5) * 0.15 * fineFade;
        } else if (matCode > 2.5 && matCode < 3.5) {
          // Modern concrete/glass bands
          float band = smoothstep(0.10, 0.20, fract(hLocalM / storyH));
          baseCol *= mix(0.86, 1.03, band * fineFade + (1.0 - fineFade));
        }
      }

      // 3. Multi-story balcony slabs / floor ledges every ~3.05 m
      float fy = fract(hLocalM / storyH);
      float fx = fract(vWallUM / bayW);
      if (hLocalM > 2.4 && hLocalM < eaveTopM - 0.5 && detailFade > 0.01) {
        float slabLine = 1.0 - smoothstep(0.0, 0.11, fy);
        float balconyMask = (matCode < 1.5) ? 0.26 : 0.16;
        baseCol *= 1.0 - slabLine * balconyMask * detailFade;
      }

      // 4. Realistic Daytime Reflective + Twilight/Night Glowing Windows
      if (hLocalM > 1.15 && hLocalM < eaveTopM - 0.45) {
        float floorIdx = floor(hLocalM / storyH);
        float bayIdx = floor(vWallUM / bayW);

        // Lift stations & modern buildings feature wider panoramic glazed bays
        float xPad = (matCode > 2.5) ? 0.13 : 0.23;
        float yBot = (matCode > 3.5) ? 0.18 : 0.24;
        float yTop = (matCode > 3.5) ? 0.84 : 0.74;

        float winBox =
          smoothstep(yBot, yBot + 0.06, fy) * (1.0 - smoothstep(yTop - 0.06, yTop, fy)) *
          smoothstep(xPad, xPad + 0.06, fx) * (1.0 - smoothstep(1.0 - xPad - 0.06, 1.0 - xPad, fx));

        // Window panes (daytime cool reflective slate glass so walls are never flat/blind!)
        float paneMask = winBox * detailFade;
        if (paneMask > 0.01) {
          vec3 dayGlass = (uMood == 4)
            ? vec3(0.06, 0.10, 0.18)
            : mix(vec3(0.13, 0.19, 0.27), vec3(0.32, 0.45, 0.58), clamp(0.25 + 0.45 * skyFill, 0.0, 1.0));
          baseCol = mix(baseCol, dayGlass, paneMask * 0.86);
          glassSpec = paneMask * 0.42;
        }

        // Warm glowing amber interiors in alpenglow & night_ski
        if (uEmissiveStrength > 0.01) {
          float winSeed = hash21(vec2(bayIdx + vHash * 43.0, floorIdx + vHash * 29.0));
          float litThreshold = (matCode > 3.5) ? 0.22 : (uMood == 4 ? 0.34 : 0.50);
          float isLit = step(litThreshold, winSeed);

          vec3 amberA = vec3(0.96, 0.62, 0.09); // #f59e0b
          vec3 amberB = vec3(0.99, 0.89, 0.56); // #fde68a
          vec3 winCol = mix(amberA, amberB, hash21(vec2(bayIdx * 1.7, floorIdx + vHash * 11.0)));

          float closeGlow = winBox * isLit * 1.32;
          float farGlow = (0.16 + 0.16 * vHash) * smoothstep(0.2, 0.85, hash21(vec2(vHash * 97.0, 1.3)));
          emissiveBoost = mix(farGlow, closeGlow, detailFade) * uEmissiveStrength;
          emissiveCol = winCol;
        }
      }

      // 5. Under-eaves ambient occlusion darkening the top ~1.15 m below overhanging eaves
      float distBelowEave = max(0.0, eaveTopM - vArchHeightM);
      float eaveAO = mix(0.62, 1.0, smoothstep(0.0, 1.15, distBelowEave));
      baseCol *= eaveAO;
    }

    vec3 lighting = ambColSrgb * (0.56 + 0.36 * skyFill) + sunColSrgb * (0.82 * diff);
    vec3 col = baseCol * lighting;

    // Subtle crisp glass reflection on daytime windows
    if (glassSpec > 0.01 && uMood != 4) {
      vec3 halfVec = normalize(sunDir + viewDir);
      float spec = pow(max(dot(n, halfVec), 0.0001), 42.0);
      col += sunColSrgb * spec * glassSpec;
    }

    if (emissiveBoost > 0.001) {
      col += emissiveCol * emissiveBoost;
    }

    if (uMood > 0) {
      col = filmCurve(col);
    }

    // Cohesive sRGB atmospheric perspective matching terrainShader.ts (no linear blackout!)
    if (uFogDensity > 0.00001) {
      float dist = length(cameraPosition - vWorldPos);
      float valleyWeight = 1.0 - smoothstep(1100.0, 2900.0, vElevM);
      float altFogScale = mix(0.76, 1.24, valleyWeight);
      float fd = dist * uFogDensity * 0.52 * altFogScale;
      float fogFactor = 1.0 - exp(-(fd * fd));
      col = mix(col, linearToSrgb(uFogColor), clamp(fogFactor, 0.0, 0.38));
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

function moodBuildingLighting(mood: AtmosphereMood, lightTheme: boolean) {
  const palette = getMoodScenePalette(mood, lightTheme);
  const sunDir = new THREE.Vector3(...palette.sunPos).normalize();
  let emissive = 0.0;
  let sunColor = new THREE.Color(palette.sunColorHex);
  let ambientColor = new THREE.Color(palette.ambientHex);

  if (mood === 'alpenglow') {
    emissive = 0.55;
    sunColor.setHex(0xff9c6b);
    ambientColor.setHex(0x4f568f);
  } else if (mood === 'night_ski') {
    emissive = 0.95;
    sunColor.setHex(0x6d98d6);
    ambientColor.setHex(0x213159);
  } else if (mood === 'bluebird_snow') {
    sunColor.setHex(0xfff9ee);
    ambientColor.setHex(0x9bc0e8);
  } else if (mood === 'storm_powder') {
    sunColor.setHex(0xcbd5e1);
    ambientColor.setHex(0x8a99ad);
  } else {
    sunColor.setHex(lightTheme ? 0xfffdf8 : 0xe2e8f0);
    ambientColor.setHex(lightTheme ? 0xb8c4d1 : 0x64748b);
  }

  return {
    sunDir,
    sunColor,
    ambientColor,
    emissive,
    fogColor: new THREE.Color(palette.fogHex),
    fogDensity: palette.fogDensity,
  };
}

export function createBuildingsLayer(
  footprints: BuildingFootprint3D[],
  pack: Loaded3DPack,
  opts: {
    exag: number;
    mood: AtmosphereMood;
    lightTheme: boolean;
    snowlineEnabled: boolean;
    snowlineM: number;
    lifts?: VectorLift3D[];
    snowpack?: { active: boolean; cover: number; baseM: number };
  },
): BuildingsLayer {
  const { geometry, count, syntheticStationCount } = buildMergedBuildingsGeometry(
    footprints,
    pack,
    opts.lifts,
  );
  const lightCfg = moodBuildingLighting(opts.mood, opts.lightTheme);

  const material = new THREE.ShaderMaterial({
    vertexShader: BUILDING_VERTEX_SHADER,
    fragmentShader: BUILDING_FRAGMENT_SHADER,
    vertexColors: true,
    uniforms: {
      uExag: { value: opts.exag },
      uMood: { value: atmosphereMoodToInt(opts.mood) },
      uLightTheme: { value: opts.lightTheme ? 1 : 0 },
      uSnowlineEnabled: { value: opts.snowlineEnabled ? 1 : 0 },
      uSnowlineM: { value: opts.snowlineM },
      uSnowpackActive: { value: opts.snowpack?.active ? 1.0 : 0.0 },
      uSnowpackCover: { value: opts.snowpack?.cover ?? 1.0 },
      uSnowpackBaseM: { value: opts.snowpack?.baseM ?? 0.0 },
      uEmissiveStrength: { value: lightCfg.emissive },
      uSunDir: { value: lightCfg.sunDir },
      uSunColor: { value: lightCfg.sunColor },
      uAmbientColor: { value: lightCfg.ambientColor },
      uFogColor: { value: lightCfg.fogColor },
      uFogDensity: { value: lightCfg.fogDensity },
    },
    side: THREE.FrontSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `buildings:${pack.manifest.slug}`;
  // Displaced vertically by uExag in vertex shader — disable tight culling so high exag never clips
  mesh.frustumCulled = false;

  const updateExag = (exag: number) => {
    material.uniforms.uExag.value = exag;
  };

  const updateMood = (mood: AtmosphereMood, lightTheme: boolean) => {
    const cfg = moodBuildingLighting(mood, lightTheme);
    material.uniforms.uMood.value = atmosphereMoodToInt(mood);
    material.uniforms.uLightTheme.value = lightTheme ? 1 : 0;
    material.uniforms.uEmissiveStrength.value = cfg.emissive;
    (material.uniforms.uSunDir.value as THREE.Vector3).copy(cfg.sunDir);
    (material.uniforms.uSunColor.value as THREE.Color).copy(cfg.sunColor);
    (material.uniforms.uAmbientColor.value as THREE.Color).copy(cfg.ambientColor);
    (material.uniforms.uFogColor.value as THREE.Color).copy(cfg.fogColor);
    material.uniforms.uFogDensity.value = cfg.fogDensity;
  };

  const updateSnowline = (enabled: boolean, snowlineM: number) => {
    material.uniforms.uSnowlineEnabled.value = enabled ? 1 : 0;
    material.uniforms.uSnowlineM.value = snowlineM;
  };

  const updateSnowpack = (active: boolean, cover: number, baseM: number) => {
    material.uniforms.uSnowpackActive.value = active ? 1.0 : 0.0;
    material.uniforms.uSnowpackCover.value = Math.max(0, Math.min(1, cover));
    material.uniforms.uSnowpackBaseM.value = Number.isFinite(baseM) ? baseM : 0.0;
  };

  const dispose = () => {
    geometry.dispose();
    material.dispose();
  };

  return {
    mesh,
    buildingCount: count,
    syntheticStationCount,
    updateExag,
    updateMood,
    updateSnowline,
    updateSnowpack,
    dispose,
  };
}
