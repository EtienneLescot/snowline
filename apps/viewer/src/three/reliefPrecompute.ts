// CPU Precomputation of GPU Heightmap & ReliefMap (`REQ-REND-01`, `REQ-REND-02`).
// Runs once per loaded 3D diorama (< 5 ms for 257x257) with zero per-texel heap allocations.
//
// Texture Orientation & UV Invariant (shared verbatim with `dioramaBuilder.ts` & `terrainShader.ts`):
// - `pack.elevations` is row-major of length `gridX * gridZ`, indexed as `elevations[iz * gridX + ix]`.
// - `ix = 0` is West (`-width_x_m / 2`), `ix = gridX - 1` is East (`+width_x_m / 2`).
// - `iz = 0` is North (`-depth_z_m / 2`), `iz = gridZ - 1` is South (`+depth_z_m / 2`).
// - Both `heightTexData` and `reliefTexData` store row `iz` directly at texture row `row = iz`
//   (`offset = (iz * gridX + ix) * 4`), so texture row 0 is North (`iz = 0`).
// - Three.js `PlaneGeometry(widthWorld, depthWorld, gridX - 1, gridZ - 1)` rotated `-Math.PI / 2`
//   around X places `vUv.y = 1.0` at North (`iz = 0`) and `vUv.y = 0.0` at South (`iz = gridZ - 1`).
// - Therefore both GPU `DataTexture`s MUST use `flipY = false` and `ClampToEdgeWrapping`
//   (`NearestFilter` for `uHeightmapTex`, `LinearFilter` for `uReliefMapTex`), and the shader maps
//   `vUv` to exact grid coordinates via:
//     `gridCoord = vec2(vUv.x * (gridX - 1.0), (1.0 - vUv.y) * (gridZ - 1.0))`

import type { Loaded3DPack } from '../types';

export interface ReliefPrecomputeResult {
  heightTexData: Uint8Array;
  reliefTexData: Uint8Array;
  gridX: number;
  gridZ: number;
  minElevM: number;
  maxElevM: number;
  bakeMs: number;
}

const HORIZON_DIR_X = new Int8Array([1, -1, 0, 0, 1, -1, 1, -1]);
const HORIZON_DIR_Z = new Int8Array([0, 0, 1, -1, 1, 1, -1, -1]);
const HORIZON_STEPS = new Int16Array([1, 2, 4, 8, 16, 28, 44, 64]);
const NUM_DIRS = 8;

const SLOPE_LUT_MAX = Math.tan((70.0 * Math.PI) / 180.0);
const SLOPE_LUT_SIZE = 4096;
const SLOPE_LUT_SCALE = SLOPE_LUT_SIZE / SLOPE_LUT_MAX;
const SLOPE_LUT: Uint8Array = (() => {
  const lut = new Uint8Array(SLOPE_LUT_SIZE + 1);
  const radToByte = (180.0 / Math.PI) * (255.0 / 70.0);
  for (let i = 0; i <= SLOPE_LUT_SIZE; i++) {
    const g = (i / SLOPE_LUT_SIZE) * SLOPE_LUT_MAX;
    const v = Math.round(Math.atan(g) * radToByte);
    lut[i] = v > 255 ? 255 : v < 0 ? 0 : v;
  }
  return lut;
})();

const IS_LITTLE_ENDIAN = new Uint16Array(new Uint8Array([1, 0]).buffer)[0] === 1;

// Precomputed isotropic 5x5 Euclidean dilation kernel (radius <= 2.25 texels) for `pisteMask`:
// d = 0 -> 255, d = 1 -> 164, d = sqrt(2) -> 126, d = 2 -> 73, d = sqrt(5) -> 51.
interface DilationTap {
  dx: number;
  dz: number;
  weight: number;
}

const PISTE_DILATION_TAPS: readonly DilationTap[] = (() => {
  const taps: DilationTap[] = [];
  for (let dz = -2; dz <= 2; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      const dist = Math.hypot(dx, dz);
      if (dist <= 2.25) {
        const weight = Math.max(0, Math.min(255, Math.round(255 * (1.0 - dist / 2.8))));
        if (weight > 0) {
          taps.push({ dx, dz, weight });
        }
      }
    }
  }
  return taps;
})();

/**
 * Encodes a row-major elevation grid (`elevations[iz * gridX + ix]`) into a 16-bit normalized
 * RGBA8 texture buffer (`R = high byte`, `G = low byte`, `B = 0`, `A = 255`).
 *
 * Texture row `iz` is written directly at `row = iz` (`row 0` = North / `iz = 0`).
 * Consumers MUST upload this buffer with `flipY = false`, `NearestFilter`, and
 * `ClampToEdgeWrapping`, and unpack in GLSL via:
 *   `float t = (texel.r * 255.0 * 256.0 + texel.g * 255.0) / 65535.0;`
 *   `float elevM = mix(uMinElevM, uMaxElevM, t);`
 * mapping `vUv` to `gridZCoord = (1.0 - vUv.y) * (gridZ - 1.0)`.
 */
export function encodeHeightmapRGBA8(
  elevations: Float32Array,
  gridX: number,
  gridZ: number,
): { data: Uint8Array; minElevM: number; maxElevM: number } {
  const total = Math.max(0, gridX * gridZ);
  const data = new Uint8Array(total * 4);
  if (total === 0) {
    return { data, minElevM: 0, maxElevM: 0 };
  }

  const len = Math.min(total, elevations.length);
  let minElevM = Infinity;
  let maxElevM = -Infinity;
  for (let i = 0; i < len; i++) {
    const e = elevations[i];
    if (e < minElevM) minElevM = e;
    if (e > maxElevM) maxElevM = e;
  }

  if (!Number.isFinite(minElevM) || !Number.isFinite(maxElevM)) {
    minElevM = Infinity;
    maxElevM = -Infinity;
    for (let i = 0; i < len; i++) {
      const e = elevations[i];
      if (!Number.isFinite(e)) continue;
      if (e < minElevM) minElevM = e;
      if (e > maxElevM) maxElevM = e;
    }
    if (!Number.isFinite(minElevM) || !Number.isFinite(maxElevM)) {
      minElevM = 0;
      maxElevM = 0;
    }
  }

  const span = maxElevM - minElevM;
  const scale = span > 1e-6 ? 65535.0 / span : 0.0;

  if (IS_LITTLE_ENDIAN && total === len) {
    const dataU32 = new Uint32Array(data.buffer, data.byteOffset, total);
    if (scale > 0.0) {
      for (let i = 0; i < total; i++) {
        const raw = elevations[i];
        let u16 = 0;
        if (raw === raw) {
          const scaled = (raw - minElevM) * scale;
          if (scaled <= 0.0) u16 = 0;
          else if (scaled >= 65535.0) u16 = 65535;
          else u16 = (scaled + 0.5) | 0;
        }
        // RGBA8 little-endian word: R = (u16 >> 8), G = (u16 & 0xff), B = 0, A = 255
        dataU32[i] = 0xff000000 | ((u16 & 0xff) << 8) | ((u16 >> 8) & 0xff);
      }
    } else {
      dataU32.fill(0xff000000);
    }
  } else {
    for (let i = 0; i < total; i++) {
      const raw = i < len ? elevations[i] : minElevM;
      let u16 = 0;
      if (scale > 0.0 && raw === raw) {
        const scaled = (raw - minElevM) * scale;
        if (scaled <= 0.0) u16 = 0;
        else if (scaled >= 65535.0) u16 = 65535;
        else u16 = (scaled + 0.5) | 0;
      }
      const o = i << 2;
      data[o] = (u16 >> 8) & 0xff;
      data[o + 1] = u16 & 0xff;
      data[o + 2] = 0;
      data[o + 3] = 255;
    }
  }

  return { data, minElevM, maxElevM };
}

/**
 * Computes 8-direction horizon hemispherical Sky AO sum (`[0..8]`) using geometric steps
 * `[1, 2, 4, 8, 16, 28, 44, 64]` texels in real metric spacing `(dxM, dzM)`.
 * For grids >= 129x129, evaluates the exact full-res horizon sweep at stride-2 anchor texels
 * (e.g. 129x129 on 257x257, aligning exactly with all 4 borders) for bilinear upsampling
 * directly during relief packing (< 2 ms).
 */
function computeSkyAOSumGrid(
  elevations: Float32Array,
  gridX: number,
  gridZ: number,
  dxM: number,
  dzM: number,
): { skySum: Float32Array; sx: number; sz: number; stride: number } {
  const stride = gridX >= 129 && gridZ >= 129 ? 2 : 1;
  const sx = stride === 2 ? ((gridX + 1) >> 1) : gridX;
  const sz = stride === 2 ? ((gridZ + 1) >> 1) : gridZ;
  const skySum = new Float32Array(sx * sz);

  const maxX = gridX - 1;
  const maxZ = gridZ - 1;

  for (let d = 0; d < NUM_DIRS; d++) {
    const dirX = HORIZON_DIR_X[d];
    const dirZ = HORIZON_DIR_Z[d];
    const baseDistM = Math.hypot(dirX * dxM, dirZ * dzM);

    const id0 = 1.0 / (1.0 * baseDistM);
    const id1 = 1.0 / (2.0 * baseDistM);
    const id2 = 1.0 / (4.0 * baseDistM);
    const id3 = 1.0 / (8.0 * baseDistM);
    const id4 = 1.0 / (16.0 * baseDistM);
    const id5 = 1.0 / (28.0 * baseDistM);
    const id6 = 1.0 / (44.0 * baseDistM);
    const id7 = 1.0 / (64.0 * baseDistM);

    const del0 = dirZ * 1 * gridX + dirX * 1;
    const del1 = dirZ * 2 * gridX + dirX * 2;
    const del2 = dirZ * 4 * gridX + dirX * 4;
    const del3 = dirZ * 8 * gridX + dirX * 8;
    const del4 = dirZ * 16 * gridX + dirX * 16;
    const del5 = dirZ * 28 * gridX + dirX * 28;
    const del6 = dirZ * 44 * gridX + dirX * 44;
    const del7 = dirZ * 64 * gridX + dirX * 64;

    const safeMinX = dirX < 0 ? 64 : 0;
    const safeMaxX = dirX > 0 ? gridX - 64 : gridX;
    const safeMinZ = dirZ < 0 ? 64 : 0;
    const safeMaxZ = dirZ > 0 ? gridZ - 64 : gridZ;

    for (let jz = 0; jz < sz; jz++) {
      let iz = jz * stride;
      if (iz > maxZ) iz = maxZ;
      const rowBase = iz * gridX;
      const outRow = jz * sx;
      const inSafeZ = iz >= safeMinZ && iz < safeMaxZ;

      for (let jx = 0; jx < sx; jx++) {
        let ix = jx * stride;
        if (ix > maxX) ix = maxX;
        const idx = rowBase + ix;
        const h0 = elevations[idx];
        let maxSlope = 0.0;

        if (inSafeZ && ix >= safeMinX && ix < safeMaxX) {
          let s: number;
          s = (elevations[idx + del0] - h0) * id0;
          if (s > maxSlope) maxSlope = s;
          s = (elevations[idx + del1] - h0) * id1;
          if (s > maxSlope) maxSlope = s;
          s = (elevations[idx + del2] - h0) * id2;
          if (s > maxSlope) maxSlope = s;
          s = (elevations[idx + del3] - h0) * id3;
          if (s > maxSlope) maxSlope = s;
          s = (elevations[idx + del4] - h0) * id4;
          if (s > maxSlope) maxSlope = s;
          s = (elevations[idx + del5] - h0) * id5;
          if (s > maxSlope) maxSlope = s;
          s = (elevations[idx + del6] - h0) * id6;
          if (s > maxSlope) maxSlope = s;
          s = (elevations[idx + del7] - h0) * id7;
          if (s > maxSlope) maxSlope = s;
        } else {
          for (let k = 0; k < 8; k++) {
            const st = HORIZON_STEPS[k];
            const nx = ix + dirX * st;
            const nz = iz + dirZ * st;
            if (nx < 0 || nx >= gridX || nz < 0 || nz >= gridZ) break;
            const dh = elevations[nz * gridX + nx] - h0;
            if (dh > 0.0) {
              const s = dh / (st * baseDistM);
              if (s > maxSlope) maxSlope = s;
            }
          }
        }

        skySum[outRow + jx] += 1.0 / (1.0 + 1.4 * maxSlope * maxSlope);
      }
    }
  }

  return { skySum, sx, sz, stride };
}

function rasterizePisteMask(
  pack: Loaded3DPack,
  gridX: number,
  gridZ: number,
): Uint8Array {
  const total = gridX * gridZ;
  const core = new Uint8Array(total);
  const runs = pack.vectors?.runs;
  if (!runs || runs.length === 0 || gridX < 2 || gridZ < 2) {
    return core;
  }

  const widthXM = pack.manifest.bounds_m.width_x_m;
  const depthZM = pack.manifest.bounds_m.depth_z_m;
  if (!(widthXM > 0) || !(depthZM > 0)) {
    return core;
  }

  const halfW = widthXM * 0.5;
  const halfD = depthZM * 0.5;
  const scaleX = (gridX - 1) / widthXM;
  const scaleZ = (gridZ - 1) / depthZM;
  const maxX = gridX - 1;
  const maxZ = gridZ - 1;

  let anyHit = false;

  for (let r = 0; r < runs.length; r++) {
    const pts = runs[r].points;
    if (!pts || pts.length < 3) continue;
    const nPts = Math.floor(pts.length / 3);

    if (nPts === 1) {
      const x0 = pts[0];
      const z0 = pts[2];
      if (Number.isFinite(x0) && Number.isFinite(z0)) {
        const ix = Math.round((x0 + halfW) * scaleX);
        const iz = Math.round((z0 + halfD) * scaleZ);
        if (ix >= 0 && ix <= maxX && iz >= 0 && iz <= maxZ) {
          core[iz * gridX + ix] = 255;
          anyHit = true;
        }
      }
      continue;
    }

    for (let i = 0; i < nPts - 1; i++) {
      const x0M = pts[i * 3];
      const z0M = pts[i * 3 + 2];
      const x1M = pts[(i + 1) * 3];
      const z1M = pts[(i + 1) * 3 + 2];
      if (
        !Number.isFinite(x0M) ||
        !Number.isFinite(z0M) ||
        !Number.isFinite(x1M) ||
        !Number.isFinite(z1M)
      ) {
        continue;
      }

      const gx0 = (x0M + halfW) * scaleX;
      const gz0 = (z0M + halfD) * scaleZ;
      const gx1 = (x1M + halfW) * scaleX;
      const gz1 = (z1M + halfD) * scaleZ;

      const dgx = gx1 - gx0;
      const dgz = gz1 - gz0;
      const span = Math.max(Math.abs(dgx), Math.abs(dgz));
      const steps = Math.max(1, Math.ceil(span * 2.0));
      const invSteps = 1.0 / steps;

      for (let s = 0; s <= steps; s++) {
        const t = s * invSteps;
        const ix = Math.round(gx0 + dgx * t);
        const iz = Math.round(gz0 + dgz * t);
        if (ix >= 0 && ix <= maxX && iz >= 0 && iz <= maxZ) {
          core[iz * gridX + ix] = 255;
          anyHit = true;
        }
      }
    }
  }

  if (!anyHit) {
    return core;
  }

  // Smooth 2-texel isotropic Euclidean dilation around active piste texels only.
  const dilated = new Uint8Array(total);
  const tapCount = PISTE_DILATION_TAPS.length;

  for (let iz = 0; iz < gridZ; iz++) {
    const rowBase = iz * gridX;
    for (let ix = 0; ix < gridX; ix++) {
      if (core[rowBase + ix] === 0) continue;
      for (let k = 0; k < tapCount; k++) {
        const tap = PISTE_DILATION_TAPS[k];
        const nx = ix + tap.dx;
        const nz = iz + tap.dz;
        if (nx < 0 || nx >= gridX || nz < 0 || nz >= gridZ) continue;
        const nIdx = nz * gridX + nx;
        if (tap.weight > dilated[nIdx]) {
          dilated[nIdx] = tap.weight;
        }
      }
    }
  }

  return dilated;
}

/**
 * Precomputes both GPU textures for a 3D ski domain pack (`REQ-REND-01`, `REQ-REND-02`):
 * - `heightTexData`: 16-bit normalized heightmap in `R`/`G` (`NearestFilter`, `flipY = false`).
 * - `reliefTexData`: `RGBA8` relief channels (`LinearFilter`, `flipY = false`):
 *   - `R`: 8-direction horizon hemispherical **Sky AO** (`0..255`, valleys darker, ridges brighter).
 *   - `G`: Multi-scale **Topographic Curvature** (`0..255`, `128 = flat`, `< 128` concave couloirs, `> 128` convex ridges).
 *   - `B`: Rasterized **Piste Distance Mask** (`0..255`, `pack.vectors.runs` + smooth 2-texel dilation).
 *   - `A`: **Smooth Local Slope** (`0..255`, `clamp(slopeDeg / 70, 0, 1) * 255`).
 */
export function bakeReliefMap(pack: Loaded3DPack): ReliefPrecomputeResult {
  const t0 = performance.now();

  const gridX = pack.manifest.heightmap.grid_x;
  const gridZ = pack.manifest.heightmap.grid_z;
  const elevations = pack.elevations;
  const total = Math.max(0, gridX * gridZ);

  const encoded = encodeHeightmapRGBA8(elevations, gridX, gridZ);
  const reliefTexData = new Uint8Array(total * 4);

  if (total === 0) {
    return {
      heightTexData: encoded.data,
      reliefTexData,
      gridX,
      gridZ,
      minElevM: encoded.minElevM,
      maxElevM: encoded.maxElevM,
      bakeMs: performance.now() - t0,
    };
  }

  const widthXM = pack.manifest.bounds_m.width_x_m;
  const depthZM = pack.manifest.bounds_m.depth_z_m;
  const dxM = gridX > 1 && widthXM > 0 ? widthXM / (gridX - 1) : 1.0;
  const dzM = gridZ > 1 && depthZM > 0 ? depthZM / (gridZ - 1) : 1.0;
  const cellM = 0.5 * (dxM + dzM);
  const invCurvScale1 = 0.55 / Math.max(cellM, 1e-3);
  const invCurvScale3 = 0.45 / Math.max(cellM * 3.0, 1e-3);

  const { skySum, sx, sz, stride } = computeSkyAOSumGrid(elevations, gridX, gridZ, dxM, dzM);
  const pisteMask = rasterizePisteMask(pack, gridX, gridZ);

  const maxX = gridX - 1;
  const maxZ = gridZ - 1;
  const inv2Dx = 1.0 / (2.0 * dxM);
  const invDx = 1.0 / dxM;
  const inv2Dz = 1.0 / (2.0 * dzM);
  const invDz = 1.0 / dzM;
  const aoScale = 255.0 * 0.125;
  const reliefU32 = IS_LITTLE_ENDIAN
    ? new Uint32Array(reliefTexData.buffer, reliefTexData.byteOffset, total)
    : null;

  for (let iz = 0; iz < gridZ; iz++) {
    const rowBase = iz * gridX;
    const izU1 = iz > 0 ? iz - 1 : 0;
    const izD1 = iz < maxZ ? iz + 1 : maxZ;
    const izU3 = iz >= 3 ? iz - 3 : 0;
    const izD3 = iz + 3 <= maxZ ? iz + 3 : maxZ;
    const rowU1 = izU1 * gridX;
    const rowD1 = izD1 * gridX;
    const rowU3 = izU3 * gridX;
    const rowD3 = izD3 * gridX;
    const invSpanZ = iz > 0 && iz < maxZ ? inv2Dz : invDz;

    const jz0 = stride === 2 ? iz >> 1 : iz;
    const jz1 = stride === 2 && (iz & 1) === 1 && jz0 + 1 < sz ? jz0 + 1 : jz0;
    const aoRow0 = jz0 * sx;
    const aoRow1 = jz1 * sx;
    const aoOddZ = jz0 !== jz1;

    // Fast branchless interior pass (ix in [3 .. gridX - 4]) on little-endian hosts
    if (reliefU32 !== null && gridX >= 8) {
      const ixEnd = gridX - 3;
      const packEdge = (ix: number) => {
        const idx = rowBase + ix;
        const h0 = elevations[idx];
        let aoAvg: number;
        if (stride === 1) {
          aoAvg = skySum[aoRow0 + ix];
        } else {
          const jx0 = ix >> 1;
          const aoOddX = (ix & 1) === 1 && jx0 + 1 < sx;
          if (!aoOddZ) {
            aoAvg = aoOddX
              ? 0.5 * (skySum[aoRow0 + jx0] + skySum[aoRow0 + jx0 + 1])
              : skySum[aoRow0 + jx0];
          } else {
            aoAvg = aoOddX
              ? 0.25 *
                (skySum[aoRow0 + jx0] +
                  skySum[aoRow0 + jx0 + 1] +
                  skySum[aoRow1 + jx0] +
                  skySum[aoRow1 + jx0 + 1])
              : 0.5 * (skySum[aoRow0 + jx0] + skySum[aoRow1 + jx0]);
          }
        }
        let aoByte = (aoAvg * aoScale + 0.5) | 0;
        if (aoByte > 255) aoByte = 255;
        else if (aoByte < 0) aoByte = 0;

        const ixL1 = ix > 0 ? ix - 1 : 0;
        const ixR1 = ix < maxX ? ix + 1 : maxX;
        const ixL3 = ix >= 3 ? ix - 3 : 0;
        const ixR3 = ix + 3 <= maxX ? ix + 3 : maxX;

        const hL1 = elevations[rowBase + ixL1];
        const hR1 = elevations[rowBase + ixR1];
        const hU1 = elevations[rowU1 + ix];
        const hD1 = elevations[rowD1 + ix];

        const avg1 = 0.25 * (hL1 + hR1 + hU1 + hD1);
        const avg3 =
          0.25 *
          (elevations[rowBase + ixL3] +
            elevations[rowBase + ixR3] +
            elevations[rowU3 + ix] +
            elevations[rowD3 + ix]);

        const curv = (h0 - avg1) * invCurvScale1 + (h0 - avg3) * invCurvScale3;
        const absCurv = curv >= 0.0 ? curv : -curv;
        let curvByte = (128.0 + 127.0 * (curv / (absCurv + 0.28)) + 0.5) | 0;
        if (curvByte < 0) curvByte = 0;
        else if (curvByte > 255) curvByte = 255;

        const invSpanX = ix > 0 && ix < maxX ? inv2Dx : invDx;
        const dhdx = (hR1 - hL1) * invSpanX;
        const dhdz = (hD1 - hU1) * invSpanZ;
        const grad = Math.sqrt(dhdx * dhdx + dhdz * dhdz);
        const slopeByte =
          grad >= SLOPE_LUT_MAX ? 255 : SLOPE_LUT[(grad * SLOPE_LUT_SCALE + 0.5) | 0];

        reliefU32[idx] =
          aoByte | (curvByte << 8) | (pisteMask[idx] << 16) | (slopeByte << 24);
      };

      packEdge(0);
      packEdge(1);
      packEdge(2);

      if (stride === 2) {
        if (!aoOddZ) {
          for (let ix = 3; ix < ixEnd; ix++) {
            const idx = rowBase + ix;
            const h0 = elevations[idx];
            const jx0 = ix >> 1;
            const aoAvg =
              (ix & 1) === 1
                ? 0.5 * (skySum[aoRow0 + jx0] + skySum[aoRow0 + jx0 + 1])
                : skySum[aoRow0 + jx0];
            let aoByte = (aoAvg * aoScale + 0.5) | 0;
            if (aoByte > 255) aoByte = 255;

            const hL1 = elevations[idx - 1];
            const hR1 = elevations[idx + 1];
            const hU1 = elevations[rowU1 + ix];
            const hD1 = elevations[rowD1 + ix];

            const curv =
              (h0 - 0.25 * (hL1 + hR1 + hU1 + hD1)) * invCurvScale1 +
              (h0 -
                0.25 *
                  (elevations[idx - 3] +
                    elevations[idx + 3] +
                    elevations[rowU3 + ix] +
                    elevations[rowD3 + ix])) *
                invCurvScale3;
            const absCurv = curv >= 0.0 ? curv : -curv;
            const curvByte = (128.0 + 127.0 * (curv / (absCurv + 0.28)) + 0.5) | 0;

            const dhdx = (hR1 - hL1) * inv2Dx;
            const dhdz = (hD1 - hU1) * invSpanZ;
            const grad = Math.sqrt(dhdx * dhdx + dhdz * dhdz);
            const slopeByte =
              grad >= SLOPE_LUT_MAX ? 255 : SLOPE_LUT[(grad * SLOPE_LUT_SCALE + 0.5) | 0];

            reliefU32[idx] =
              aoByte | (curvByte << 8) | (pisteMask[idx] << 16) | (slopeByte << 24);
          }
        } else {
          for (let ix = 3; ix < ixEnd; ix++) {
            const idx = rowBase + ix;
            const h0 = elevations[idx];
            const jx0 = ix >> 1;
            const aoAvg =
              (ix & 1) === 1
                ? 0.25 *
                  (skySum[aoRow0 + jx0] +
                    skySum[aoRow0 + jx0 + 1] +
                    skySum[aoRow1 + jx0] +
                    skySum[aoRow1 + jx0 + 1])
                : 0.5 * (skySum[aoRow0 + jx0] + skySum[aoRow1 + jx0]);
            let aoByte = (aoAvg * aoScale + 0.5) | 0;
            if (aoByte > 255) aoByte = 255;

            const hL1 = elevations[idx - 1];
            const hR1 = elevations[idx + 1];
            const hU1 = elevations[rowU1 + ix];
            const hD1 = elevations[rowD1 + ix];

            const curv =
              (h0 - 0.25 * (hL1 + hR1 + hU1 + hD1)) * invCurvScale1 +
              (h0 -
                0.25 *
                  (elevations[idx - 3] +
                    elevations[idx + 3] +
                    elevations[rowU3 + ix] +
                    elevations[rowD3 + ix])) *
                invCurvScale3;
            const absCurv = curv >= 0.0 ? curv : -curv;
            const curvByte = (128.0 + 127.0 * (curv / (absCurv + 0.28)) + 0.5) | 0;

            const dhdx = (hR1 - hL1) * inv2Dx;
            const dhdz = (hD1 - hU1) * invSpanZ;
            const grad = Math.sqrt(dhdx * dhdx + dhdz * dhdz);
            const slopeByte =
              grad >= SLOPE_LUT_MAX ? 255 : SLOPE_LUT[(grad * SLOPE_LUT_SCALE + 0.5) | 0];

            reliefU32[idx] =
              aoByte | (curvByte << 8) | (pisteMask[idx] << 16) | (slopeByte << 24);
          }
        }
      } else {
        for (let ix = 3; ix < ixEnd; ix++) {
          const idx = rowBase + ix;
          const h0 = elevations[idx];
          let aoByte = (skySum[aoRow0 + ix] * aoScale + 0.5) | 0;
          if (aoByte > 255) aoByte = 255;

          const hL1 = elevations[idx - 1];
          const hR1 = elevations[idx + 1];
          const hU1 = elevations[rowU1 + ix];
          const hD1 = elevations[rowD1 + ix];

          const curv =
            (h0 - 0.25 * (hL1 + hR1 + hU1 + hD1)) * invCurvScale1 +
            (h0 -
              0.25 *
                (elevations[idx - 3] +
                  elevations[idx + 3] +
                  elevations[rowU3 + ix] +
                  elevations[rowD3 + ix])) *
              invCurvScale3;
          const absCurv = curv >= 0.0 ? curv : -curv;
          const curvByte = (128.0 + 127.0 * (curv / (absCurv + 0.28)) + 0.5) | 0;

          const dhdx = (hR1 - hL1) * inv2Dx;
          const dhdz = (hD1 - hU1) * invSpanZ;
          const grad = Math.sqrt(dhdx * dhdx + dhdz * dhdz);
          const slopeByte =
            grad >= SLOPE_LUT_MAX ? 255 : SLOPE_LUT[(grad * SLOPE_LUT_SCALE + 0.5) | 0];

          reliefU32[idx] =
            aoByte | (curvByte << 8) | (pisteMask[idx] << 16) | (slopeByte << 24);
        }
      }

      packEdge(gridX - 3);
      packEdge(gridX - 2);
      packEdge(gridX - 1);
      continue;
    }

    for (let ix = 0; ix < gridX; ix++) {
      const idx = rowBase + ix;
      const h0 = elevations[idx];

      // Channel R: Bilinearly sampled Sky AO
      let aoAvg: number;
      if (stride === 1) {
        aoAvg = skySum[aoRow0 + ix];
      } else {
        const jx0 = ix >> 1;
        const aoOddX = (ix & 1) === 1 && jx0 + 1 < sx;
        if (!aoOddZ) {
          aoAvg = aoOddX
            ? 0.5 * (skySum[aoRow0 + jx0] + skySum[aoRow0 + jx0 + 1])
            : skySum[aoRow0 + jx0];
        } else {
          aoAvg = aoOddX
            ? 0.25 *
              (skySum[aoRow0 + jx0] +
                skySum[aoRow0 + jx0 + 1] +
                skySum[aoRow1 + jx0] +
                skySum[aoRow1 + jx0 + 1])
            : 0.5 * (skySum[aoRow0 + jx0] + skySum[aoRow1 + jx0]);
        }
      }
      let aoByte = (aoAvg * aoScale + 0.5) | 0;
      if (aoByte > 255) aoByte = 255;
      else if (aoByte < 0) aoByte = 0;

      // Channel G: Multi-scale Topographic Curvature (128 = flat, < 128 concave, > 128 convex)
      const ixL1 = ix > 0 ? ix - 1 : 0;
      const ixR1 = ix < maxX ? ix + 1 : maxX;
      const ixL3 = ix >= 3 ? ix - 3 : 0;
      const ixR3 = ix + 3 <= maxX ? ix + 3 : maxX;

      const hL1 = elevations[rowBase + ixL1];
      const hR1 = elevations[rowBase + ixR1];
      const hU1 = elevations[rowU1 + ix];
      const hD1 = elevations[rowD1 + ix];

      const avg1 = 0.25 * (hL1 + hR1 + hU1 + hD1);
      const avg3 =
        0.25 *
        (elevations[rowBase + ixL3] +
          elevations[rowBase + ixR3] +
          elevations[rowU3 + ix] +
          elevations[rowD3 + ix]);

      const curv = (h0 - avg1) * invCurvScale1 + (h0 - avg3) * invCurvScale3;
      const absCurv = curv >= 0.0 ? curv : -curv;
      const curvNorm = curv / (absCurv + 0.28);
      let curvByte = (128.0 + 127.0 * curvNorm + 0.5) | 0;
      if (curvByte < 0) curvByte = 0;
      else if (curvByte > 255) curvByte = 255;

      // Channel A: Smooth Local Slope (central difference, exact LUT for clamp(slopeDeg / 70, 0, 1) * 255)
      const invSpanX = ix > 0 && ix < maxX ? inv2Dx : invDx;
      const dhdx = gridX > 1 ? (hR1 - hL1) * invSpanX : 0.0;
      const dhdz = gridZ > 1 ? (hD1 - hU1) * invSpanZ : 0.0;
      const grad = Math.sqrt(dhdx * dhdx + dhdz * dhdz);
      const slopeByte =
        grad >= SLOPE_LUT_MAX ? 255 : SLOPE_LUT[(grad * SLOPE_LUT_SCALE + 0.5) | 0];

      const o = idx << 2;
      reliefTexData[o] = aoByte;
      reliefTexData[o + 1] = curvByte;
      reliefTexData[o + 2] = pisteMask[idx];
      reliefTexData[o + 3] = slopeByte;
    }
  }

  return {
    heightTexData: encoded.data,
    reliefTexData,
    gridX,
    gridZ,
    minElevM: encoded.minElevM,
    maxElevM: encoded.maxElevM,
    bakeMs: performance.now() - t0,
  };
}
