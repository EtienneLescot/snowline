// Single-Draw-Call Instanced 3D Alpine Conifer Forest (`REQ-REND-05`).
// - Stylized 34-triangle alpine conifer mesh with buried root (`-2.0 m`..-4.6 m underground)
//   so ZERO trees float on steep slopes at any vertical exaggeration.
// - Fast deterministic quasi-uniform placement (< 8 ms CPU) strictly filtered by adaptive
//   timberline (matching `terrainShader.ts`), smooth slope (< 32 deg), and ski-piste clearance
//   (`ReliefMap.B < 75`), carving authentic ski-run corridors through forests.
// - Dynamic real-snowpack branch dusting, wind sway, Exolune FilmCurve & sRGB fog parity,
//   and instant `setMaxCount(n)` throttling without reallocating GPU buffers.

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
const MAX_PISTE_MASK_BYTE = 74; // strictly < 75 (~0.29) for crisp ski-run forest corridors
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
 * when `setMaxCount(n)` dynamically throttles instance count!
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
 * Builds a single stylized 34-triangle alpine spruce/conifer geometry normalized to unit
 * height `[y = -0.22 .. +1.00]` with vertex attribute `aTreePart`:
 * - `0`: buried tapered trunk (`y = -0.22..0.34`, 8 tris) — prevents floating on steep slopes
 * - `1`: lower & mid layered asymmetric conifer boughs (20 tris with closed undersides)
 * - `2`: slender upper alpine crown spire (6 tris)
 */
function buildConiferGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const parts: number[] = [];

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    part: number,
    upBias = 0.0,
  ) => {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz + upBias;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1.0;
    nx /= len;
    ny /= len;
    nz /= len;

    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    parts.push(part, part, part);
  };

  // 1. Buried tapered 4-sided trunk (8 triangles, y = -0.22 .. +0.34)
  const trunkSides = 4;
  const rBot = 0.068;
  const rTop = 0.032;
  const yBot = -0.22;
  const yTop = 0.34;
  for (let i = 0; i < trunkSides; i++) {
    const a0 = (i / trunkSides) * Math.PI * 2.0 + 0.35;
    const a1 = ((i + 1) / trunkSides) * Math.PI * 2.0 + 0.35;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    pushTri(
      c0 * rBot, yBot, s0 * rBot,
      c0 * rTop, yTop, s0 * rTop,
      c1 * rBot, yBot, s1 * rBot,
      0.0,
    );
    pushTri(
      c1 * rBot, yBot, s1 * rBot,
      c0 * rTop, yTop, s0 * rTop,
      c1 * rTop, yTop, s1 * rTop,
      0.0,
    );
  }

  // Helper to emit a 6-sided slightly irregular conifer bough cone + optional underside cap
  const addBoughCone = (
    yBase: number,
    yTip: number,
    radius: number,
    angleOffset: number,
    part: number,
    includeCap: boolean,
  ) => {
    const sides = 6;
    const ringX: number[] = [];
    const ringY: number[] = [];
    const ringZ: number[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2.0 + angleOffset;
      // Subtle organic radial & vertical asymmetry so silhouettes never look mechanical
      const rJitter = 1.0 + 0.11 * Math.sin(i * 2.4 + angleOffset * 3.0);
      const yJitter = 0.015 * Math.cos(i * 3.1 + angleOffset * 2.0);
      ringX.push(Math.cos(a) * radius * rJitter);
      ringY.push(yBase + yJitter);
      ringZ.push(Math.sin(a) * radius * rJitter);
    }

    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      // Outward-facing CCW triangle: (ring[j], apex, ring[i])
      pushTri(
        ringX[j], ringY[j], ringZ[j],
        0.0, yTip, 0.0,
        ringX[i], ringY[i], ringZ[i],
        part,
        0.18,
      );
    }

    if (includeCap) {
      // Closed underside fan (4 triangles for 6-gon) so looking up in FPV never shows gaps
      for (let i = 1; i < sides - 1; i++) {
        pushTri(
          ringX[0], ringY[0], ringZ[0],
          ringX[i], ringY[i], ringZ[i],
          ringX[i + 1], ringY[i + 1], ringZ[i + 1],
          part,
          -0.25,
        );
      }
    }
  };

  // 2. Lower bough tier (10 tris, part = 1)
  addBoughCone(0.16, 0.60, 0.31, 0.0, 1.0, true);
  // 3. Mid bough tier (10 tris, part = 1, rotated 30 deg for staggered branches)
  addBoughCone(0.41, 0.83, 0.24, Math.PI / 6.0, 1.0, true);
  // 4. Upper alpine spire crown (6 tris, part = 2)
  addBoughCone(0.65, 1.00, 0.165, Math.PI / 3.0, 2.0, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aTreePart', new THREE.Float32BufferAttribute(parts, 1));
  return geo;
}

const FOREST_VERTEX_SHADER = /* glsl */ `
  attribute float aTreePart;
  attribute vec4 aInstanceAnchor; // (xWorld, anchorElevM, zWorld, heightM)
  attribute vec4 aInstanceMeta;   // (yawRad, tint01, snowBias01, swayPhase)

  uniform float uExag;
  uniform float uWindStrength;
  uniform float uTime;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vTreePart;
  varying float vLocalY;
  varying float vElevM;
  varying float vTint;
  varying float vSnowBias;

  void main() {
    float heightM = aInstanceAnchor.w;
    float scaleWorld = heightM * 0.01;
    float yaw = aInstanceMeta.x;
    float cy = cos(yaw);
    float sy = sin(yaw);

    vec3 localPos = position;
    vec3 rotPos = vec3(
      localPos.x * cy - localPos.z * sy,
      localPos.y,
      localPos.x * sy + localPos.z * cy
    );
    vec3 rotNorm = normalize(vec3(
      normal.x * cy - normal.z * sy,
      normal.y,
      normal.x * sy + normal.z * cy
    ));

    // Gentle wind sway on upper foliage only (buried root & lower trunk remain pinned)
    float swayMask = clamp(localPos.y, 0.0, 1.0);
    float phase = aInstanceMeta.w;
    float windAmp = min(uWindStrength, 1.8) * 0.042 * swayMask * swayMask;
    rotPos.x += sin(uTime * 1.85 + phase) * windAmp;
    rotPos.z += cos(uTime * 1.42 + phase * 1.27) * windAmp * 0.72;

    // Exact ground anchoring with moderated vertical tree stretch under exaggeration
    float yScale = mix(1.0, uExag, 0.25);
    vec3 contentPos = vec3(
      aInstanceAnchor.x + rotPos.x * scaleWorld,
      aInstanceAnchor.y * 0.01 * uExag + rotPos.y * scaleWorld * yScale,
      aInstanceAnchor.z + rotPos.z * scaleWorld
    );

    vec4 worldPos = modelMatrix * vec4(contentPos, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * rotNorm);
    vTreePart = aTreePart;
    vLocalY = localPos.y;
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
  varying float vTreePart;
  varying float vLocalY;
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

  // Smooth ordered 4x4 Bayer screen-door fade ONLY beyond 540 world units (54 km) so trees
  // never pop abruptly at extreme zoom-out while staying opaque & early-Z sorted up close.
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
      float vis = 1.0 - smoothstep(540.0, 920.0, camDist);
      if (vis < 0.02 || vis < bayer4(gl_FragCoord.xy)) {
        discard;
      }
    }

    vec3 n = normalize(vWorldNormal);
    float crownAO = mix(0.64, 1.08, clamp(vLocalY, 0.0, 1.0));

    // Base conifer palette: dark bark trunk vs Norway spruce / alpine larch boughs
    vec3 barkCol = vec3(0.22, 0.16, 0.12);
    vec3 spruceDark = vec3(0.065, 0.165, 0.105);
    vec3 spruceMid = vec3(0.115, 0.245, 0.145);
    vec3 larchTint = vec3(0.185, 0.305, 0.155);
    vec3 foliageCol = mix(spruceDark, spruceMid, smoothstep(0.0, 0.72, vTint));
    foliageCol = mix(foliageCol, larchTint, smoothstep(0.72, 1.0, vTint) * 0.65);
    // Slightly brighter needles toward upper spire
    foliageCol *= mix(0.88, 1.10, smoothstep(0.5, 2.0, vTreePart));

    vec3 albedo = mix(barkCol, foliageCol, step(0.5, vTreePart));

    // Dynamic snow dusting on upward-facing foliage coupled strictly to real snowpack (REQ-REND-05)
    if (vTreePart > 0.5) {
      float baseSnow = 0.0;
      if (uSnowpackActive < 0.5) {
        baseSnow = smoothstep(850.0, 1750.0, vElevM) * 0.74;
      } else {
        float elevSnow = smoothstep(uSnowpackBaseM - 160.0, uSnowpackBaseM + 260.0, vElevM);
        baseSnow = clamp(uSnowpackCover, 0.0, 1.0) * mix(0.28, 1.0, elevSnow);
      }
      float upFace = smoothstep(0.16, 0.76, n.y);
      float topBias = mix(0.58, 1.05, smoothstep(0.20, 0.96, vLocalY));
      float snowOnBranch = clamp(baseSnow * upFace * topBias * (0.82 + 0.34 * vSnowBias), 0.0, 0.88);
      vec3 branchSnow = vec3(0.92, 0.96, 1.00);
      albedo = mix(albedo, branchSnow, snowOnBranch);
    }

    // Mood-synchronized lighting matching terrainShader.ts verbatim
    vec3 col;
    if (uMood == 1) {
      vec3 sunDir = normalize(vec3(0.52, 0.76, 0.39));
      float diff = max(dot(n, sunDir), 0.0);
      vec3 skyAmb = vec3(0.42, 0.62, 0.90) * (0.44 * crownAO);
      vec3 sunLit = vec3(1.16, 1.06, 0.90) * (0.88 * diff * crownAO);
      col = albedo * (skyAmb + sunLit);
    } else if (uMood == 2) {
      vec3 sunDir = normalize(vec3(-0.82, 0.24, 0.52));
      float diff = max(dot(n, sunDir), 0.0);
      vec3 cobaltAmb = vec3(0.22, 0.28, 0.52) * (0.58 * crownAO);
      vec3 coralSun = vec3(1.02, 0.58, 0.38) * (0.98 * diff * crownAO);
      col = albedo * (cobaltAmb + coralSun);
    } else if (uMood == 3) {
      vec3 sunDir = normalize(vec3(0.22, 0.92, 0.28));
      float diff = max(dot(n, sunDir), 0.0);
      vec3 overcast = vec3(0.76, 0.83, 0.90) * ((0.58 + 0.34 * diff) * crownAO);
      col = albedo * overcast;
    } else if (uMood == 4) {
      vec3 moonDir = normalize(vec3(0.45, 0.65, -0.60));
      float diff = max(dot(n, moonDir), 0.0);
      vec3 indigoAmb = vec3(0.045, 0.080, 0.190) * (0.72 * crownAO);
      vec3 moonLit = vec3(0.24, 0.39, 0.66) * (0.68 * diff * crownAO);
      col = albedo * (indigoAmb + moonLit);
    } else {
      vec3 sunDir = normalize(vec3(0.50, 0.78, 0.36));
      float diff = max(dot(n, sunDir), 0.0);
      col = albedo * ((0.50 + 0.55 * diff) * crownAO);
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
 * Generates deterministic 3D conifer instances across the terrain below adaptive timberline,
 * strictly excluding ski pistes (`ReliefMap.B >= 75`) and steep slopes (`>= 32 deg`).
 * Instances are emitted in golden-ratio coprime spatial order so any prefix `0..n`
 * (`setMaxCount(n)`) remains uniformly distributed across the whole ski domain.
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
  const targetCells = Math.min(56_000, Math.max(budget * 6, 4_500));
  const spacingM = Math.max(14.0, Math.min(90.0, Math.sqrt(areaSqM / targetCells)));
  const cols = Math.max(4, Math.min(280, Math.floor(widthXM / spacingM)));
  const rows = Math.max(4, Math.min(280, Math.floor(depthZM / spacingM)));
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

  const anchors = new Float32Array(budget * 4);
  const metas = new Float32Array(budget * 4);
  let count = 0;

  for (let k = 0; k < totalCells && count < budget; k++) {
    const cellIdx = (startOffset + k * stride) % totalCells;
    const cz = (cellIdx / cols) | 0;
    const cx = cellIdx - cz * cols;

    // Jittered normalized coordinate inset slightly from diorama edges (zero skirt overhang)
    const jx = hashInt2(cx, cz, seed ^ 0x9e3779b9);
    const jz = hashInt2(cx, cz, seed ^ 0x85ebca6b);
    const u = (cx + 0.12 + jx * 0.76) * invCols;
    const v = (cz + 0.12 + jz * 0.76) * invRows;
    if (u <= 0.015 || u >= 0.985 || v <= 0.015 || v >= 0.985) continue;

    // Bilinear grid index in [0..gridX-1] x [0..gridZ-1] (row 0 = North)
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

    // 1. Strict ski-piste exclusion across all 4 bilinear surrounding texels (B < 75)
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

    // Fast organic macro timberline & glade clustering (matches alpine stands)
    const macroWave =
      0.5 * Math.sin(xM * 0.0011 + zM * 0.0007) +
      0.5 * Math.cos(xM * 0.0008 - zM * 0.0013);
    const localTimberlineM =
      baseTimberline + macroWave * 140.0 - Math.max(0.0, curvNorm) * 75.0;

    if (elevM >= localTimberlineM) continue;

    // Natural feathered density taper right below timberline + subtle alpine glades
    const rDens = hashInt2(cx, cz, seed ^ 0xc2b2ae35);
    const belowTimberMargin = localTimberlineM - elevM;
    if (belowTimberMargin < 160.0 && rDens > belowTimberMargin / 160.0) {
      continue;
    }
    const gladeWave =
      0.5 +
      0.5 *
        Math.sin(xM * 0.0042 + Math.cos(zM * 0.0037) * 1.4) *
        Math.cos(zM * 0.0045 - xM * 0.0021);
    if (gladeWave < 0.24 && rDens > 0.35) {
      continue;
    }

    // 4. Emit true 1:1 conifer instance (9..21 m height, shorter near treeline)
    const rSize = hashInt2(cx, cz, seed ^ 0x27d4eb2f);
    const rMeta = hashInt2(cx, cz, seed ^ 0x165667b1);
    const treelineScale =
      belowTimberMargin < 180.0 ? 0.68 + 0.32 * (belowTimberMargin / 180.0) : 1.0;
    const heightM = (9.0 + rSize * 12.0) * treelineScale;

    const o = count << 2;
    anchors[o] = xM * WORLD_SCALE;
    anchors[o + 1] = elevM;
    anchors[o + 2] = zM * WORLD_SCALE;
    anchors[o + 3] = heightM;

    const yaw = rMeta * Math.PI * 2.0;
    const tint = (rSize * 0.6 + rDens * 0.4) % 1.0;
    const snowBias = (rMeta * 1.73205) % 1.0;
    const phase = (jx + jz) * Math.PI * 2.0;

    metas[o] = yaw;
    metas[o + 1] = tint;
    metas[o + 2] = snowBias;
    metas[o + 3] = phase;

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

  const geometry = buildConiferGeometry();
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
      uWindStrength: { value: 0.2 },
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
      material.uniforms.uWindStrength.value = Math.min(1.8, clampedKmh / 35.0);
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
