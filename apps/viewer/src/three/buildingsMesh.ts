// Single-Draw-Call Merged 3D Alpine Village Buildings (`REQ-BLD-02`, `REQ-BLD-03`).
// - Merges up to 2,500 OSM building footprints into ONE THREE.BufferGeometry / ONE THREE.Mesh (1 draw call).
// - Bilinearly drapes every footprint onto `pack.elevations` with a -2.0 m foundation skirt
//   so buildings never float on steep alpine slopes.
// - Supports both `pitched` (alpine chalet hipped/gable roof aligned along footprint OBB long axis)
//   and `flat` roofs (cleanly triangulated via THREE.ShapeUtils).
// - GPU-driven `updateExag(exag)` keeps foundations anchored on steep slopes without over-stretching roof pitch.
// - GPU-driven `updateMood(mood, lightTheme)` renders crisp slate/chalk alpine architecture in daytime
//   and cozy glowing warm amber chalet windows in `alpenglow` and `night_ski` (zero extra draw calls!).

import * as THREE from 'three';
import type { AtmosphereMood, BuildingFootprint3D, Loaded3DPack } from '../types';
import { atmosphereMoodToInt, getMoodScenePalette } from './terrainShader';

const WORLD_SCALE = 0.01; // 1 Three.js unit = 100 real meters
const FOUNDATION_SKIRT_M = 2.0;
const MAX_BUILDINGS = 2500;

export interface BuildingsLayer {
  mesh: THREE.Mesh;
  buildingCount: number;
  updateExag: (exag: number) => void;
  updateMood: (mood: AtmosphereMood, lightTheme: boolean) => void;
  updateSnowline: (enabled: boolean, snowlineM: number) => void;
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

// Neutral non-commercial alpine architectural palettes (`REQ-BLD-03`)
const FACADE_PALETTE: [number, number, number][] = [
  [0.84, 0.81, 0.76], // Warm alpine plaster #d6cec2
  [0.77, 0.75, 0.71], // Stone grey-cream #c5beb4
  [0.72, 0.66, 0.58], // Weathered larch timber #b8a995
  [0.87, 0.86, 0.84], // Chalk stucco #dedbd6
  [0.67, 0.62, 0.56], // Alpine chalet wood #ab9e8f
];

const ROOF_PALETTE: [number, number, number][] = [
  [0.23, 0.26, 0.32], // Alpine slate #3b4252
  [0.29, 0.27, 0.25], // Dark larch shingle #4a443f
  [0.33, 0.36, 0.41], // Mountain stone tile #545c69
];

interface MeshBuffers {
  positions: number[];
  normals: number[];
  colors: number[];
  elevAnchors: number[];
  buildingData: number[];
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
  );
}

/**
 * Pure geometry builder merging all building footprints into a SINGLE `THREE.BufferGeometry`.
 * Exported so unit tests can inspect vertex counts, draw calls, foundation skirts, and roofs.
 */
export function buildMergedBuildingsGeometry(
  footprints: BuildingFootprint3D[],
  pack: Loaded3DPack,
): { geometry: THREE.BufferGeometry; count: number } {
  const { manifest, elevations } = pack;
  const gridX = manifest.heightmap.grid_x;
  const gridZ = manifest.heightmap.grid_z;
  const widthXM = manifest.bounds_m.width_x_m;
  const depthZM = manifest.bounds_m.depth_z_m;

  const limit = Math.min(footprints.length, MAX_BUILDINGS);
  const buf: MeshBuffers = {
    positions: [],
    normals: [],
    colors: [],
    elevAnchors: [],
    buildingData: [],
  };

  let builtCount = 0;

  for (let bi = 0; bi < limit; bi++) {
    const b = footprints[bi];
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

    const yBaseM = yMin - FOUNDATION_SKIRT_M;
    const yRefM = Math.max(yCenter, yMax - 1.0);
    const totalH = Math.max(3.0, Math.min(60.0, b.heightM));

    const hash = Number.isFinite(b.hash) ? Math.abs(b.hash) % 1 : (bi * 0.6180339887) % 1;
    const facadeBase = FACADE_PALETTE[Math.floor(hash * FACADE_PALETTE.length) % FACADE_PALETTE.length];
    const roofBase = ROOF_PALETTE[Math.floor(((hash * 7.31) % 1) * ROOF_PALETTE.length) % ROOF_PALETTE.length];

    // Subtle tonal micro-variation per building
    const tint = 0.94 + 0.12 * ((hash * 13.7) % 1);
    const facadeCol: [number, number, number] = [
      Math.min(1, facadeBase[0] * tint),
      Math.min(1, facadeBase[1] * tint),
      Math.min(1, facadeBase[2] * tint),
    ];
    const roofCol: [number, number, number] = [
      Math.min(1, roofBase[0] * (0.95 + 0.1 * hash)),
      Math.min(1, roofBase[1] * (0.95 + 0.1 * hash)),
      Math.min(1, roofBase[2] * (0.95 + 0.1 * hash)),
    ];

    const canPitch =
      b.roofStyle === 'pitched' && n <= 8 && isConvexCCWFromUp(poly);

    let hWall = totalH;
    let hRidge = 0;
    let obb: Obb2D | null = null;
    if (canPitch) {
      obb = computeMinObbXZ(poly);
      hRidge = Math.max(1.4, Math.min(4.5, 0.28 * obb.lenV));
      hWall = Math.max(2.8, totalH - hRidge);
    }

    // 1. Extrude perimeter walls from foundation skirt (`yBaseM`, offset 0) up to eaves (`yRefM`, offset `hWall`)
    let perimU = 0;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const c = poly[(i + 1) % n];
      const dx = c[0] - a[0];
      const dz = c[1] - a[1];
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen < 1e-4) continue;

      // For CCW viewed from +Y, outward horizontal normal is (dz, 0, -dx) normalized
      const nx = dz / edgeLen;
      const nz = -dx / edgeLen;
      const u0 = perimU;
      const u1 = perimU + edgeLen;
      perimU = u1;

      // Wall quad = 2 triangles with outward normal
      pushTri(
        buf,
        a[0],
        yBaseM,
        0,
        a[1],
        u0,
        c[0],
        yBaseM,
        0,
        c[1],
        u1,
        c[0],
        yRefM,
        hWall,
        c[1],
        u1,
        nx,
        0,
        nz,
        facadeCol,
        0,
        hash,
      );
      pushTri(
        buf,
        a[0],
        yBaseM,
        0,
        a[1],
        u0,
        c[0],
        yRefM,
        hWall,
        c[1],
        u1,
        a[0],
        yRefM,
        hWall,
        a[1],
        u0,
        nx,
        0,
        nz,
        facadeCol,
        0,
        hash,
      );
    }

    // 2. Build roof: pitched alpine chalet hipped/gable roof OR flat triangulated roof
    if (canPitch && obb) {
      const uMid = 0.5 * (obb.minU + obb.maxU);
      const ridgeTopOffset = hWall + hRidge;

      // Decide between elongated ridge-line chalet roof vs pyramid roof (near-square / triangle)
      if (n >= 4 && obb.lenU > obb.lenV * 1.15) {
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
          // Compute guaranteed-interior ridge endpoints along the long axis
          const half0X = sum0X / cnt0;
          const half0Z = sum0Z / cnt0;
          const half1X = sum1X / cnt1;
          const half1Z = sum1Z / cnt1;
          const pull = Math.min(0.32, (obb.lenV / Math.max(obb.lenU, 0.1)) * 0.35);
          const r0x = half0X + (b.centroidXM - half0X) * pull;
          const r0z = half0Z + (b.centroidZM - half0Z) * pull;
          const r1x = half1X + (b.centroidXM - half1X) * pull;
          const r1z = half1Z + (b.centroidZM - half1Z) * pull;

          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const a = poly[i];
            const c = poly[j];
            const sa = sideIdx[i];
            const sc = sideIdx[j];
            if (sa === 0 && sc === 0) {
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                hWall,
                a[1],
                c[0],
                yRefM,
                hWall,
                c[1],
                r0x,
                yRefM,
                ridgeTopOffset,
                r0z,
                roofCol,
                hash,
              );
            } else if (sa === 1 && sc === 1) {
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                hWall,
                a[1],
                c[0],
                yRefM,
                hWall,
                c[1],
                r1x,
                yRefM,
                ridgeTopOffset,
                r1z,
                roofCol,
                hash,
              );
            } else if (sa === 0 && sc === 1) {
              // Long eave slope quad (a -> c -> R1 -> R0)
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                hWall,
                a[1],
                c[0],
                yRefM,
                hWall,
                c[1],
                r1x,
                yRefM,
                ridgeTopOffset,
                r1z,
                roofCol,
                hash,
              );
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                hWall,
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
              );
            } else {
              // Opposite long eave slope quad (a -> c -> R0 -> R1)
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                hWall,
                a[1],
                c[0],
                yRefM,
                hWall,
                c[1],
                r0x,
                yRefM,
                ridgeTopOffset,
                r0z,
                roofCol,
                hash,
              );
              pushOrientedRoofTri(
                buf,
                a[0],
                yRefM,
                hWall,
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
              );
            }
          }
          builtCount++;
          continue;
        }
      }

      // Near-square / triangular convex alpine pyramid roof
      for (let i = 0; i < n; i++) {
        const a = poly[i];
        const c = poly[(i + 1) % n];
        pushOrientedRoofTri(
          buf,
          a[0],
          yRefM,
          hWall,
          a[1],
          c[0],
          yRefM,
          hWall,
          c[1],
          b.centroidXM,
          yRefM,
          ridgeTopOffset,
          b.centroidZM,
          roofCol,
          hash,
        );
      }
    } else {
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
          hWall,
          a[1],
          pB[0],
          yRefM,
          hWall,
          pB[1],
          pC[0],
          yRefM,
          hWall,
          pC[1],
          roofCol,
          hash,
        );
      }
    }

    builtCount++;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(buf.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(buf.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(buf.colors, 3));
  geometry.setAttribute('aElevAnchor', new THREE.Float32BufferAttribute(buf.elevAnchors, 2));
  geometry.setAttribute('aBuildingData', new THREE.Float32BufferAttribute(buf.buildingData, 3));
  geometry.computeBoundingSphere();

  return { geometry, count: builtCount };
}

const BUILDING_VERTEX_SHADER = /* glsl */ `
  attribute vec2 aElevAnchor;   // x = terrain anchor elevation (m), y = architectural height offset (m)
  attribute vec3 aBuildingData; // x = isRoof (0|1), y = wall perimeter U (m), z = building hash [0,1)

  uniform float uExag;

  varying vec3 vColor;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vElevM;
  varying float vArchHeightM;
  varying float vWallUM;
  varying float vIsRoof;
  varying float vHash;

  void main() {
    vColor = color;
    vIsRoof = aBuildingData.x;
    vWallUM = aBuildingData.y;
    vHash = aBuildingData.z;
    vArchHeightM = aElevAnchor.y;
    vElevM = aElevAnchor.x + aElevAnchor.y;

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

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  void main() {
    vec3 n = normalize(vWorldNormal);
    float diff = max(dot(n, normalize(uSunDir)), 0.0);
    float skyFill = 0.5 + 0.5 * n.y;

    vec3 baseCol = vColor;

    // Roof snow dusting above rain-snow line or in winter atmospheric moods
    if (vIsRoof > 0.5) {
      float roofSnow = 0.0;
      if (uMood == 1 || uMood == 3) {
        roofSnow = 0.68;
      } else if (uMood == 2 || uMood == 4) {
        roofSnow = 0.45;
      } else {
        roofSnow = uLightTheme == 1 ? 0.20 : 0.28;
      }
      if (uSnowlineEnabled == 1 && vElevM < uSnowlineM) {
        roofSnow *= 0.12;
      }
      vec3 snowRoofCol = uMood == 4
        ? vec3(0.56, 0.68, 0.84)
        : (uMood == 2 ? vec3(0.95, 0.86, 0.82) : vec3(0.90, 0.94, 0.98));
      baseCol = mix(baseCol, snowRoofCol, roofSnow * smoothstep(0.15, 0.75, n.y));
    }

    vec3 col = baseCol * (uAmbientColor * (0.62 + 0.38 * skyFill) + uSunColor * (0.78 * diff));

    // Subtle warm amber chalet windows & cozy facade glow in alpenglow & night_ski (REQ-BLD-03)
    if (uEmissiveStrength > 0.01 && vIsRoof < 0.5 && vArchHeightM > 1.2) {
      float floorIdx = floor(vElevM / 3.1);
      float bayIdx = floor(vWallUM / 2.7);
      float fy = fract(vElevM / 3.1);
      float fx = fract(vWallUM / 2.7);

      // Anti-aliased procedural window grid fading smoothly into warm village twinkle at overview distance
      float fw = max(fwidth(vWallUM) / 2.7, fwidth(vElevM) / 3.1);
      float detailFade = 1.0 - smoothstep(0.28, 0.95, fw);

      float winBox =
        smoothstep(0.24, 0.32, fy) * (1.0 - smoothstep(0.68, 0.76, fy)) *
        smoothstep(0.24, 0.32, fx) * (1.0 - smoothstep(0.68, 0.76, fx));

      float winSeed = hash21(vec2(bayIdx + vHash * 43.0, floorIdx + vHash * 29.0));
      float litThreshold = uMood == 4 ? 0.34 : 0.52;
      float isLit = step(litThreshold, winSeed);

      vec3 amberA = vec3(0.96, 0.62, 0.09); // #f59e0b
      vec3 amberB = vec3(0.99, 0.89, 0.56); // #fde68a
      vec3 winCol = mix(amberA, amberB, hash21(vec2(bayIdx * 1.7, floorIdx + vHash * 11.0)));

      // Crisp windows up close + subtle warm village glow at long range
      float closeGlow = winBox * isLit * 1.25;
      float farGlow = (0.16 + 0.16 * vHash) * smoothstep(0.2, 0.85, hash21(vec2(vHash * 97.0, 1.3)));
      float glowMask = mix(farGlow, closeGlow, detailFade);

      col += winCol * glowMask * uEmissiveStrength;
    }

    // Cohesive fog matching terrainShader.ts
    if (uFogDensity > 0.00001) {
      float dist = length(cameraPosition - vWorldPos);
      float fd = dist * uFogDensity;
      float fogFactor = 1.0 - exp(-(fd * fd));
      col = mix(col, uFogColor, clamp(fogFactor, 0.0, 0.84));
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
  },
): BuildingsLayer {
  const { geometry, count } = buildMergedBuildingsGeometry(footprints, pack);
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

  const dispose = () => {
    geometry.dispose();
    material.dispose();
  };

  return {
    mesh,
    buildingCount: count,
    updateExag,
    updateMood,
    updateSnowline,
    dispose,
  };
}
