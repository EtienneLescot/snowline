// Single-Draw-Call Flocked Architectural-Maquette Woodland Cushions (`REQ-MAQ-02`, SDD v2.1).
// Replaces pointy conifer cones with museum-grade Swiss maquette / Apple Maps 3D rounded
// multi-lobe moss/lichen canopy cushions:
// - 45-triangle 3-lobe overlapping soft-dome cluster with smoothed ellipsoidal normals and
//   deep tucked base skirt (`y = -0.72` normalized -> buried into hillside, ZERO floating on
//   slopes < 32 deg, ZERO stick trunks, ZERO pointy cones).
// - True 1:1 low-profile woodland mats (18..30 m wide, 5.5..10.5 m tall) grouped in lush
//   organic groves below adaptive timberline, cleanly carved around ski runs (`ReliefMap.B < 70`).
// - 100% matte Eduard Imhof warm/cool wrap diffuse shading (ZERO specular), muted sage/moss
//   palette, soft bottom-to-top canopy AO, and matte porcelain snow dusting on crown tops
//   coupled strictly to real `uSnowpackCover` / `uSnowpackBaseM`.

import * as THREE from 'three';
import type { AtmosphereMood, Loaded3DPack } from '../types';
import type { ReliefPrecomputeResult } from './reliefPrecompute';
import { atmosphereMoodToInt, getMoodScenePalette } from './terrainShader';

export interface AlpineForestLayer {
  mesh: THREE.InstancedMesh;
  maxInstances: number;
  activeInstances: number;
  updateExag: (exag: number) => void;
  updateMood: (mood: AtmosphereMood, lightTheme: boolean) => void;
  updateSnowpack: (active: boolean, cover: number, baseM: number) => void;
  updateWind: (windSpeedKmh: number, elapsedSec: number) => void;
  setMaxCount: (maxCount: number) => void;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
}

const WORLD_SCALE = 0.01;
const MAX_PISTE_MASK_BYTE = 69; // strictly < 70 (~0.27) for razor-sharp ski-run forest corridors
const MAX_FOREST_SLOPE_DEG = 32.0;
const SLOPE_BYTE_MAX = Math.floor((MAX_FOREST_SLOPE_DEG / 70.0) * 255.0);

function hashString32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function hashInt2(a: number, b: number, seed: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + seed) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296.0;
}

function gcd(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/**
 * Picks a coprime stride near `total * 0.6180339887` (golden ratio) so visiting cells in
 * `(k * stride + offset) % total` yields uniform spatial coverage for ANY prefix `0..n`
 * when `setMaxCount(n)` dynamically throttles instance count.
 */
function pickCoprimeStride(total: number): number {
  if (total <= 2) return 1;
  let s = Math.max(1, Math.floor(total * 0.6180339887));
  if ((s & 1) === 0 && (total & 1) === 0) s += 1;
  while (gcd(s, total) !== 1) {
    s = (s + 1) % total;
    if (s === 0) s = 1;
  }
  return s;
}

/**
 * Builds a single 45-triangle organic multi-lobe flocked canopy cushion (`REQ-MAQ-02`):
 * 3 overlapping rounded 5-sided soft-dome puffs with smooth ellipsoidal vertex normals and
 * a deeply tucked base skirt (`y = -0.72` normalized) so wide 18..30 m cushions embed cleanly
 * into slopes up to 32 deg without ever floating. Normalized footprint radius ~ 1.0, height ~ 1.0.
 */
function buildFlockedCushionGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const canopyHeightAttr: number[] = [];

  const addSoftLobe = (
    cx: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    angleOffset: number,
  ) => {
    const sides = 5;
    const ySkirt = -0.72;
    const yShoulder = ry * 0.58;
    const yCrown = ry;

    const skirtRing: Array<[number, number, number]> = [];
    const shoulderRing: Array<[number, number, number]> = [];
    const skirtNorm: Array<[number, number, number]> = [];
    const shoulderNorm: Array<[number, number, number]> = [];

    const smoothNorm = (px: number, py: number, pz: number): [number, number, number] => {
      // Smooth flattened-ellipsoid normal for velvety matte pillow shading
      const dx = (px - cx) / (rx * rx);
      const dz = (pz - cz) / (rz * rz);
      const dyRaw = (py - ySkirt * 0.25) / (ry * ry * 1.15);
      const dy = Math.max(0.18, dyRaw);
      const len = Math.hypot(dx, dy, dz) || 1.0;
      return [dx / len, dy / len, dz / len];
    };

    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2.0 + angleOffset;
      const organic = 1.0 + 0.08 * Math.sin(i * 2.3 + angleOffset * 2.7);
      const ca = Math.cos(a) * organic;
      const sa = Math.sin(a) * organic;

      const sx = cx + ca * rx * 1.02;
      const sz = cz + sa * rz * 1.02;
      skirtRing.push([sx, ySkirt, sz]);
      skirtNorm.push(smoothNorm(sx, 0.02, sz));

      const mx = cx + ca * rx * 0.76;
      const mz = cz + sa * rz * 0.76;
      const my = yShoulder + 0.04 * ry * Math.cos(i * 1.9 + angleOffset);
      shoulderRing.push([mx, my, mz]);
      shoulderNorm.push(smoothNorm(mx, my, mz));
    }

    const apex: [number, number, number] = [cx, yCrown, cz];
    const apexNorm: [number, number, number] = [0.0, 1.0, 0.0];

    const pushVert = (p: [number, number, number], n: [number, number, number], aoH: number) => {
      positions.push(p[0], p[1], p[2]);
      normals.push(n[0], n[1], n[2]);
      canopyHeightAttr.push(aoH);
    };

    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      // Outward CCW skirt quad (2 tris: 10 tris per lobe)
      pushVert(skirtRing[j], skirtNorm[j], 0.0);
      pushVert(shoulderRing[j], shoulderNorm[j], 0.65);
      pushVert(skirtRing[i], skirtNorm[i], 0.0);

      pushVert(skirtRing[i], skirtNorm[i], 0.0);
      pushVert(shoulderRing[j], shoulderNorm[j], 0.65);
      pushVert(shoulderRing[i], shoulderNorm[i], 0.65);

      // Smooth rounded crown cap (5 tris per lobe)
      pushVert(shoulderRing[j], shoulderNorm[j], 0.65);
      pushVert(apex, apexNorm, 1.0);
      pushVert(shoulderRing[i], shoulderNorm[i], 0.65);
    }
  };

  // 3 overlapping low-profile rounded cushion puffs (3 x 15 = 45 triangles total)
  addSoftLobe(0.0, 0.0, 0.66, 1.0, 0.62, 0.15);
  addSoftLobe(0.42, 0.24, 0.54, 0.80, 0.52, 1.42);
  addSoftLobe(-0.38, -0.25, 0.52, 0.74, 0.50, 2.85);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aCanopyH', new THREE.Float32BufferAttribute(canopyHeightAttr, 1));
  return geo;
}

const FOREST_VERTEX_SHADER = /* glsl */ `
  attribute float aCanopyH;
  attribute vec4 aInstanceAnchor; // (xWorld, anchorElevM, zWorld, radiusM)
  attribute vec4 aInstanceMeta;   // (yawRad, tint01, snowBias01, heightM)

  uniform float uExag;
  uniform float uWindStrength;
  uniform float uTime;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vCanopyH;
  varying float vElevM;
  varying float vTint;
  varying float vSnowBias;

  void main() {
    float radiusWorld = aInstanceAnchor.w * 0.01;
    float heightWorld = aInstanceMeta.w * 0.01;
    float yaw = aInstanceMeta.x;
    float cy = cos(yaw);
    float sy = sin(yaw);

    vec3 rotPos = vec3(
      position.x * cy - position.z * sy,
      position.y,
      position.x * sy + position.z * cy
    );
    // Transform normal accounting for non-uniform wide cushion proportions (radius vs height)
    vec3 rotNorm = vec3(
      normal.x * cy - normal.z * sy,
      normal.y,
      normal.x * sy + normal.z * cy
    );
    float yScale = mix(1.0, uExag, 0.22);
    vec3 scaledNorm = normalize(vec3(
      rotNorm.x / max(radiusWorld, 1e-4),
      rotNorm.y / max(heightWorld * yScale, 1e-4),
      rotNorm.z / max(radiusWorld, 1e-4)
    ));

    // Calm architectural maquette feel: imperceptible gentle breathing only in strong wind
    float sway = min(uWindStrength, 1.4) * 0.004 * aCanopyH;
    rotPos.x += sin(uTime * 0.9 + yaw * 3.1) * sway;

    vec3 contentPos = vec3(
      aInstanceAnchor.x + rotPos.x * radiusWorld,
      aInstanceAnchor.y * 0.01 * uExag + rotPos.y * heightWorld * yScale,
      aInstanceAnchor.z + rotPos.z * radiusWorld
    );

    vec4 worldPos = modelMatrix * vec4(contentPos, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * scaledNorm);
    vCanopyH = aCanopyH;
    vElevM = aInstanceAnchor.y;
    vTint = aInstanceMeta.y;
    vSnowBias = aInstanceMeta.z;

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FOREST_FRAGMENT_SHADER = /* glsl */ `
  uniform int uMood;             // 0 = carto, 1 = bluebird, 2 = alpenglow, 3 = storm, 4 = night
  uniform int uLightTheme;
  uniform float uSnowpackActive; // 0.0 = stylized winter default, 1.0 = driven by real snowDepthCm
  uniform float uSnowpackCover;  // [0..1]
  uniform float uSnowpackBaseM;  // meters
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vCanopyH;
  varying float vElevM;
  varying float vTint;
  varying float vSnowBias;

  vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), clamped));
  }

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

  // Smooth ordered 4x4 Bayer screen-door fade ONLY beyond 540 world units (54 km) so flocked
  // woodland cushions dissolve softly into the terrain woodland base at extreme zoom-out.
  float bayer4(vec2 p) {
    vec2 f = mod(floor(p), 4.0);
    int idx = int(f.x) + int(f.y) * 4;
    if (idx == 0) return 0.03125;
    if (idx == 1) return 0.53125;
    if (idx == 2) return 0.15625;
    if (idx == 3) return 0.65625;
    if (idx == 4) return 0.78125;
    if (idx == 5) return 0.28125;
    if (idx == 6) return 0.90625;
    if (idx == 7) return 0.40625;
    if (idx == 8) return 0.21875;
    if (idx == 9) return 0.71875;
    if (idx == 10) return 0.09375;
    if (idx == 11) return 0.59375;
    if (idx == 12) return 0.96875;
    if (idx == 13) return 0.46875;
    if (idx == 14) return 0.84375;
    return 0.34375;
  }

  void main() {
    float camDist = length(cameraPosition - vWorldPos);
    if (camDist > 540.0) {
      float vis = 1.0 - smoothstep(540.0, 900.0, camDist);
      if (vis < 0.02 || vis < bayer4(gl_FragCoord.xy)) {
        discard;
      }
    }

    vec3 n = normalize(vWorldNormal);

    // Soft airy bottom-to-top canopy AO (never near-black against porcelain snow!)
    float cushionAO = mix(0.80, 1.04, smoothstep(0.0, 0.92, vCanopyH));

    // Harmonized matte Swiss architectural sage / alpine pine palette (#618066..#879e80)
    vec3 pineMatte = vec3(0.380, 0.495, 0.400);
    vec3 sageMatte = vec3(0.455, 0.565, 0.455);
    vec3 mossLight = vec3(0.535, 0.625, 0.505);
    vec3 albedo = mix(pineMatte, sageMatte, smoothstep(0.0, 0.68, vTint));
    albedo = mix(albedo, mossLight, smoothstep(0.68, 1.0, vTint) * 0.72);
    albedo *= mix(0.95, 1.04, vCanopyH);

    // Fuller, gentler frosted porcelain snow cap on winter cushions (normal.y > 0.20) + subtle
    // winter snow-bounce lift on sides; 100% lush matte green in summer (uSnowpackCover == 0)
    float baseSnow = 0.0;
    if (uSnowpackActive < 0.5) {
      baseSnow = smoothstep(850.0, 1750.0, vElevM) * 0.76;
    } else {
      float elevSnow = smoothstep(uSnowpackBaseM - 160.0, uSnowpackBaseM + 260.0, vElevM);
      baseSnow = clamp(uSnowpackCover, 0.0, 1.0) * mix(0.30, 1.0, elevSnow);
    }
    // Gentle winter snow-bounce veil softens dark sage sides against white porcelain slopes
    vec3 winterSageFrost = vec3(0.76, 0.83, 0.87);
    albedo = mix(albedo, winterSageFrost, baseSnow * 0.30);

    float crownTop = smoothstep(0.20, 0.68, n.y) * smoothstep(0.16, 0.82, vCanopyH);
    float snowFrost = clamp(baseSnow * crownTop * (0.86 + 0.22 * vSnowBias), 0.0, 0.90);
    vec3 porcelainSnow = vec3(0.945, 0.961, 0.976); // #f1f5f9 matte snow porcelain
    albedo = mix(albedo, porcelainSnow, snowFrost);

    // 100% Matte Eduard Imhof wrap-diffuse shading (warm ivory sun vs airy glacial blue-grey shadow, ZERO gloss!)
    vec3 col;
    if (uMood == 1) {
      vec3 sunDir = normalize(vec3(0.52, 0.76, 0.39));
      float wrapDiff = clamp((dot(n, sunDir) + 0.42) / 1.42, 0.0, 1.0);
      vec3 coolShadow = vec3(0.64, 0.75, 0.87) * (0.66 * cushionAO);
      vec3 warmSun = vec3(1.04, 1.01, 0.95) * (0.56 * wrapDiff * cushionAO);
      col = albedo * (coolShadow + warmSun);
    } else if (uMood == 2) {
      vec3 sunDir = normalize(vec3(-0.82, 0.24, 0.52));
      float wrapDiff = clamp((dot(n, sunDir) + 0.38) / 1.38, 0.0, 1.0);
      vec3 lavenderShadow = vec3(0.46, 0.50, 0.68) * (0.66 * cushionAO);
      vec3 roseGoldSun = vec3(1.02, 0.74, 0.60) * (0.64 * wrapDiff * cushionAO);
      col = albedo * (lavenderShadow + roseGoldSun);
    } else if (uMood == 3) {
      vec3 sunDir = normalize(vec3(0.22, 0.92, 0.28));
      float wrapDiff = clamp((dot(n, sunDir) + 0.48) / 1.48, 0.0, 1.0);
      vec3 silverOvercast = vec3(0.82, 0.86, 0.91) * ((0.68 + 0.28 * wrapDiff) * cushionAO);
      col = albedo * silverOvercast;
    } else if (uMood == 4) {
      vec3 moonDir = normalize(vec3(0.45, 0.65, -0.60));
      float wrapDiff = clamp((dot(n, moonDir) + 0.38) / 1.38, 0.0, 1.0);
      vec3 indigoAmb = vec3(0.11, 0.17, 0.31) * (0.76 * cushionAO);
      vec3 moonSoft = vec3(0.28, 0.40, 0.60) * (0.52 * wrapDiff * cushionAO);
      col = albedo * (indigoAmb + moonSoft);
    } else {
      vec3 sunDir = normalize(vec3(0.50, 0.78, 0.36));
      float wrapDiff = clamp((dot(n, sunDir) + 0.40) / 1.40, 0.0, 1.0);
      col = albedo * ((0.58 + 0.44 * wrapDiff) * cushionAO);
    }

    if (uMood > 0) {
      col = filmCurve(col);
    }

    if (uFogDensity > 0.00001) {
      float fd = camDist * uFogDensity * 0.52;
      float fogFactor = 1.0 - exp(-(fd * fd));
      col = mix(col, linearToSrgb(uFogColor), clamp(fogFactor, 0.0, 0.38));
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * Generates deterministic low-profile flocked woodland cushions across forested mountain
 * slopes below adaptive timberline, strictly excluding ski runs (`ReliefMap.B >= 70`) and
 * steep slopes (`>= 32 deg`), emitted in golden-ratio coprime order so any `setMaxCount(n)`
 * prefix remains uniformly distributed across the whole ski domain.
 */
function generateForestInstances(
  pack: Loaded3DPack,
  relief: ReliefPrecomputeResult,
  maxBudget: number,
): { anchors: Float32Array; metas: Float32Array; count: number } {
  const budget = Math.max(0, Math.floor(maxBudget));
  if (budget === 0) {
    return { anchors: new Float32Array(0), metas: new Float32Array(0), count: 0 };
  }

  const gridX = relief.gridX;
  const gridZ = relief.gridZ;
  const elevs = pack.elevations;
  const reliefData = relief.reliefTexData;
  const widthXM = pack.manifest.bounds_m.width_x_m;
  const depthZM = pack.manifest.bounds_m.depth_z_m;

  if (
    gridX < 2 ||
    gridZ < 2 ||
    widthXM <= 0 ||
    depthZM <= 0 ||
    elevs.length < gridX * gridZ ||
    reliefData.length < gridX * gridZ * 4
  ) {
    return { anchors: new Float32Array(0), metas: new Float32Array(0), count: 0 };
  }

  const minElevM = pack.manifest.bounds_m.terrain_min_y_m;
  const maxElevM = pack.manifest.bounds_m.terrain_max_y_m;
  const elevSpan = Math.max(maxElevM - minElevM, 1.0);

  // Adaptive timberline matching `terrainShader.ts` verbatim
  let baseTimberline = 2050.0;
  if (maxElevM < 2050.0) {
    baseTimberline = minElevM + elevSpan * 0.58;
  } else if (minElevM > 2050.0) {
    baseTimberline = minElevM + elevSpan * 0.42;
  }

  const areaSqM = widthXM * depthZM;
  const targetCells = Math.min(54_000, Math.max(budget * 5.5, 4_200));
  const spacingM = Math.max(14.0, Math.min(82.0, Math.sqrt(areaSqM / targetCells)));
  const cols = Math.max(4, Math.min(270, Math.floor(widthXM / spacingM)));
  const rows = Math.max(4, Math.min(270, Math.floor(depthZM / spacingM)));
  const totalCells = cols * rows;

  const seed = hashString32(pack.manifest.slug || 'snowline');
  const stride = pickCoprimeStride(totalCells);
  const startOffset = seed % totalCells;

  const halfW = widthXM * 0.5;
  const halfD = depthZM * 0.5;
  const maxGx = gridX - 1;
  const maxGz = gridZ - 1;
  const invCols = 1.0 / cols;
  const invRows = 1.0 / rows;
  const nStepX = Math.max(1, Math.min(2, Math.round((45.0 * maxGx) / widthXM)));
  const nStepZ = Math.max(1, Math.min(2, Math.round((45.0 * maxGz) / depthZM)));

  const anchors = new Float32Array(budget * 4);
  const metas = new Float32Array(budget * 4);
  let count = 0;

  for (let k = 0; k < totalCells && count < budget; k++) {
    const cellIdx = (startOffset + k * stride) % totalCells;
    const cz = (cellIdx / cols) | 0;
    const cx = cellIdx - cz * cols;

    // Jittered normalized coordinate inset cleanly from diorama borders
    const jx = hashInt2(cx, cz, seed ^ 0x9e3779b9);
    const jz = hashInt2(cx, cz, seed ^ 0x85ebca6b);
    const u = (cx + 0.14 + jx * 0.72) * invCols;
    const v = (cz + 0.14 + jz * 0.72) * invRows;
    if (u <= 0.018 || u >= 0.982 || v <= 0.018 || v >= 0.982) continue;

    // Bilinear grid coordinates (row 0 = North)
    const fx = u * maxGx;
    const fz = v * maxGz;
    const x0 = fx >= maxGx ? maxGx - 1 : fx | 0;
    const z0 = fz >= maxGz ? maxGz - 1 : fz | 0;
    const tx = fx - x0;
    const tz = fz - z0;

    const row0 = z0 * gridX;
    const row1 = (z0 + 1) * gridX;
    const i00 = row0 + x0;
    const i10 = i00 + 1;
    const i01 = row1 + x0;
    const i11 = i01 + 1;

    // 1. Strict ski-piste corridor carving across all 4 bilinear surrounding texels (B < 70)
    const p00 = reliefData[(i00 << 2) + 2];
    const p10 = reliefData[(i10 << 2) + 2];
    const p01 = reliefData[(i01 << 2) + 2];
    const p11 = reliefData[(i11 << 2) + 2];
    if (
      p00 > MAX_PISTE_MASK_BYTE ||
      p10 > MAX_PISTE_MASK_BYTE ||
      p01 > MAX_PISTE_MASK_BYTE ||
      p11 > MAX_PISTE_MASK_BYTE
    ) {
      continue;
    }

    // 2. Smooth local slope filter (< 32 deg) from ReliefMap.A
    const ixNear = tx >= 0.5 ? x0 + 1 : x0;
    const izNear = tz >= 0.5 ? z0 + 1 : z0;
    const nearOff = (izNear * gridX + ixNear) << 2;
    const slopeByte = reliefData[nearOff + 3];
    if (slopeByte >= SLOPE_BYTE_MAX) continue;

    // 3. Exact bilinear elevation & adaptive timberline filter
    const e00 = elevs[i00];
    const e10 = elevs[i10];
    const e01 = elevs[i01];
    const e11 = elevs[i11];
    const e0 = e00 + (e10 - e00) * tx;
    const e1 = e01 + (e11 - e01) * tx;
    const elevM = e0 + (e1 - e0) * tz;

    const curvNorm = (reliefData[nearOff + 1] - 128.0) / 127.0;
    const xM = -halfW + u * widthXM;
    const zM = -halfD + v * depthZM;

    const macroWave =
      0.5 * Math.sin(xM * 0.0010 + zM * 0.0007) +
      0.5 * Math.cos(xM * 0.0008 - zM * 0.0012);
    const localTimberlineM =
      baseTimberline + macroWave * 110.0 - Math.max(0.0, curvNorm) * 75.0;

    // Require a clean buffer below timberline so zero stray blobs dot upper open snowfields
    const belowTimberMargin = localTimberlineM - elevM;
    if (belowTimberMargin < 45.0) continue;

    // Cohesive woodland groves only (hard organic patch floor eliminates isolated lone dots!)
    const groveWave =
      0.5 +
      0.5 *
        Math.sin(xM * 0.0030 + Math.cos(zM * 0.0028) * 1.25) *
        Math.cos(zM * 0.0032 - xM * 0.0018);
    if (groveWave < 0.34) continue;

    const rDens = hashInt2(cx, cz, seed ^ 0xc2b2ae35);
    if (belowTimberMargin < 165.0 && rDens > (belowTimberMargin - 45.0) / 120.0) {
      continue;
    }

    // Neighborhood cohesion check: at least 2 of 4 adjacent grid texels must also be valid
    // forested ground (below timberline, < 32 deg slope, off-piste) -> eliminates stray isolated tufts!
    let validNeighbors = 0;
    const neighborLimitM = localTimberlineM - 25.0;
    if (ixNear >= nStepX) {
      const ni = izNear * gridX + (ixNear - nStepX);
      const no = ni << 2;
      if (reliefData[no + 2] <= MAX_PISTE_MASK_BYTE && reliefData[no + 3] < SLOPE_BYTE_MAX && elevs[ni] < neighborLimitM) validNeighbors++;
    }
    if (ixNear + nStepX <= maxGx) {
      const ni = izNear * gridX + (ixNear + nStepX);
      const no = ni << 2;
      if (reliefData[no + 2] <= MAX_PISTE_MASK_BYTE && reliefData[no + 3] < SLOPE_BYTE_MAX && elevs[ni] < neighborLimitM) validNeighbors++;
    }
    if (izNear >= nStepZ) {
      const ni = (izNear - nStepZ) * gridX + ixNear;
      const no = ni << 2;
      if (reliefData[no + 2] <= MAX_PISTE_MASK_BYTE && reliefData[no + 3] < SLOPE_BYTE_MAX && elevs[ni] < neighborLimitM) validNeighbors++;
    }
    if (izNear + nStepZ <= maxGz) {
      const ni = (izNear + nStepZ) * gridX + ixNear;
      const no = ni << 2;
      if (reliefData[no + 2] <= MAX_PISTE_MASK_BYTE && reliefData[no + 3] < SLOPE_BYTE_MAX && elevs[ni] < neighborLimitM) validNeighbors++;
    }
    if (validNeighbors < 2) continue;

    // 4. Emit wide, low-profile flocked architectural cushion (18..30 m diameter, 5.5..10.5 m tall)
    const rSize = hashInt2(cx, cz, seed ^ 0x27d4eb2f);
    const rMeta = hashInt2(cx, cz, seed ^ 0x165667b1);
    const treelineScale =
      belowTimberMargin < 170.0 ? 0.72 + 0.28 * (belowTimberMargin / 170.0) : 1.0;

    const radiusM = (9.0 + rSize * 6.0) * treelineScale; // 18..30 m wide rounded mat
    const heightM = (5.5 + (0.65 * rSize + 0.35 * rMeta) * 5.0) * treelineScale; // 5.5..10.5 m tall

    // Slightly nestle wide cushions into steeper slopes so downhill rim stays firmly grounded
    const slopeRad = ((slopeByte / 255.0) * 70.0 * Math.PI) / 180.0;
    const slopeNestleM = Math.min(2.2, radiusM * Math.tan(slopeRad) * 0.22);

    const o = count << 2;
    anchors[o] = xM * WORLD_SCALE;
    anchors[o + 1] = elevM - slopeNestleM;
    anchors[o + 2] = zM * WORLD_SCALE;
    anchors[o + 3] = radiusM;

    const yaw = rMeta * Math.PI * 2.0;
    const tint = (rSize * 0.55 + rDens * 0.45) % 1.0;
    const snowBias = (rMeta * 1.73205) % 1.0;

    metas[o] = yaw;
    metas[o + 1] = tint;
    metas[o + 2] = snowBias;
    metas[o + 3] = heightM;

    count += 1;
  }

  return {
    anchors: count === budget ? anchors : anchors.subarray(0, count * 4),
    metas: count === budget ? metas : metas.subarray(0, count * 4),
    count,
  };
}

export function createAlpineForestLayer(
  pack: Loaded3DPack,
  relief: ReliefPrecomputeResult,
  maxBudget: number,
): AlpineForestLayer {
  const { anchors, metas, count: placedCount } = generateForestInstances(
    pack,
    relief,
    maxBudget,
  );

  const geometry = buildFlockedCushionGeometry();
  const capacity = Math.max(1, placedCount);
  const anchorBuf =
    placedCount > 0 ? new Float32Array(anchors) : new Float32Array(4);
  const metaBuf =
    placedCount > 0 ? new Float32Array(metas) : new Float32Array(4);

  geometry.setAttribute('aInstanceAnchor', new THREE.InstancedBufferAttribute(anchorBuf, 4));
  geometry.setAttribute('aInstanceMeta', new THREE.InstancedBufferAttribute(metaBuf, 4));

  const initialPalette = getMoodScenePalette('bluebird_snow', false);
  const material = new THREE.ShaderMaterial({
    vertexShader: FOREST_VERTEX_SHADER,
    fragmentShader: FOREST_FRAGMENT_SHADER,
    transparent: false,
    depthWrite: true,
    depthTest: true,
    uniforms: {
      uExag: { value: 1.0 },
      uWindStrength: { value: 0.1 },
      uTime: { value: 0.0 },
      uMood: { value: atmosphereMoodToInt('bluebird_snow') },
      uLightTheme: { value: 0 },
      uSnowpackActive: { value: 0.0 },
      uSnowpackCover: { value: 0.0 },
      uSnowpackBaseM: { value: 1400.0 },
      uFogColor: { value: new THREE.Color(initialPalette.fogHex) },
      uFogDensity: { value: initialPalette.fogDensity },
    },
  });

  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'alpine-forest-instanced';
  mesh.frustumCulled = false;
  mesh.count = placedCount;
  mesh.visible = placedCount > 0;

  let userVisible = true;
  let currentMaxCount = placedCount;

  const syncVisibility = () => {
    const active = Math.min(placedCount, currentMaxCount);
    mesh.count = active;
    layer.activeInstances = active;
    mesh.visible = userVisible && active > 0;
  };

  const layer: AlpineForestLayer = {
    mesh,
    maxInstances: placedCount,
    activeInstances: placedCount,
    updateExag(exag) {
      material.uniforms.uExag.value = Math.max(0.5, Math.min(3.0, exag));
    },
    updateMood(mood, lightTheme) {
      const palette = getMoodScenePalette(mood, lightTheme);
      const u = material.uniforms;
      u.uMood.value = atmosphereMoodToInt(mood);
      u.uLightTheme.value = lightTheme ? 1 : 0;
      (u.uFogColor.value as THREE.Color).setHex(palette.fogHex);
      u.uFogDensity.value = palette.fogDensity;
    },
    updateSnowpack(active, cover, baseM) {
      const u = material.uniforms;
      u.uSnowpackActive.value = active ? 1.0 : 0.0;
      u.uSnowpackCover.value = Math.max(0.0, Math.min(1.0, cover));
      u.uSnowpackBaseM.value = Number.isFinite(baseM) ? baseM : 1400.0;
    },
    updateWind(windSpeedKmh, elapsedSec) {
      const clampedKmh = Number.isFinite(windSpeedKmh) ? Math.max(0, windSpeedKmh) : 0;
      material.uniforms.uWindStrength.value = Math.min(1.4, clampedKmh / 40.0);
      material.uniforms.uTime.value = elapsedSec;
    },
    setMaxCount(maxCount) {
      currentMaxCount = Math.max(0, Math.floor(maxCount));
      syncVisibility();
    },
    setVisible(visible) {
      userVisible = visible;
      syncVisibility();
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };

  return layer;
}
