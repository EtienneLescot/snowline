// Custom GLSL Alpine Cartography & Exolune-Grade Atmospheric Terrain Shader
// (`REQ-3D-05`, `REQ-MOOD-01..03`, `REQ-LIVE-06`, `REQ-VIS-02`, `REQ-REND-01..03`).
// Pure 100% GPU procedural GLSL driven by per-diorama heightmap & ReliefMap textures:
// - Per-pixel Cubic B-Spline analytical normals (`uHeightmapTex`, NearestFilter 16-bit RG8)
//   eliminating close-up triangle faceting & Mach bands across all 4,158 live R2 packs
// - Horizon Cast Relief Shadows raymarched in `uHeightmapTex` (0 Eco, 6 Balanced, 10 High)
// - Precomputed `uReliefMapTex` (R = Sky AO, G = Curvature, B = Piste Mask, A = Smooth Slope)
// - 5-band `OctaveFade` 2D Simplex noise (900m, 180m, 36m, 8m, 1.5m) gated by pixel footprint
// - Triplanar organic mineral cliffs (vertical diaclase fractures, oblique beds, concave scree)
// - Decoupled Real Ground Snowpack (`uSnowpackActive`, `uSnowpackCover`, `uSnowpackBaseM`)
// - Exolune C1 hue-preserving Naka-Rushton `FilmCurve` tone mapping on atmospheric moods
// - Non-exclusive analytical `aspect` / `hypsometry` Pass 2 overlays, anti-aliased 100m/500m
//   contours, cyan LPN isoline, opt-in hover contour, and exact sRGB exponential fog.

import * as THREE from 'three';
import type { AtmosphereMood } from '../types';

export interface MoodScenePalette {
  backgroundHex: number;
  fogHex: number;
  fogDensity: number;
  sunColorHex: number;
  sunIntensity: number;
  sunPos: [number, number, number];
  ambientHex: number;
  ambientIntensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
}

export interface TerrainQualityUniforms {
  qualityInt: number;
  bsplineMode: number;
  shadowSteps: number;
}

let cachedFallbackHeightTex: THREE.DataTexture | null = null;
let cachedFallbackReliefTex: THREE.DataTexture | null = null;

function getFallbackHeightTex(): THREE.DataTexture {
  if (!cachedFallbackHeightTex) {
    const data = new Uint8Array([0, 0, 0, 255]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.flipY = false;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    cachedFallbackHeightTex = tex;
  }
  return cachedFallbackHeightTex;
}

function getFallbackReliefTex(): THREE.DataTexture {
  if (!cachedFallbackReliefTex) {
    // R=255 (full skyAO), G=128 (flat curvature), B=0 (no piste), A=0 (flat slope)
    const data = new Uint8Array([255, 128, 0, 0]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.flipY = false;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    cachedFallbackReliefTex = tex;
  }
  return cachedFallbackReliefTex;
}

export function atmosphereMoodToInt(mood: AtmosphereMood): number {
  switch (mood) {
    case 'bluebird_snow':
      return 1;
    case 'alpenglow':
      return 2;
    case 'storm_powder':
      return 3;
    case 'night_ski':
      return 4;
    case 'carto_alpine':
    default:
      return 0;
  }
}

export function getMoodScenePalette(
  mood: AtmosphereMood,
  lightTheme: boolean,
): MoodScenePalette {
  switch (mood) {
    case 'bluebird_snow':
      return {
        backgroundHex: lightTheme ? 0xcbe4f9 : 0x1c3a5e,
        fogHex: lightTheme ? 0xdbeeff : 0x264b75,
        fogDensity: 0.00032,
        sunColorHex: 0xfff8eb,
        sunIntensity: 1.35,
        sunPos: [220, 360, 170],
        ambientHex: 0xdbeafe,
        ambientIntensity: 0.72,
        hemiSkyHex: 0x93c5fd,
        hemiGroundHex: 0x334155,
      };
    case 'alpenglow':
      return {
        backgroundHex: lightTheme ? 0x2b2546 : 0x171836,
        fogHex: lightTheme ? 0x3d2e50 : 0x231e42,
        fogDensity: 0.00105,
        sunColorHex: 0xff8c5a,
        sunIntensity: 1.3,
        sunPos: [-320, 96, 200],
        ambientHex: 0x6366a8,
        ambientIntensity: 0.56,
        hemiSkyHex: 0xfb923c,
        hemiGroundHex: 0x1e2554,
      };
    case 'storm_powder':
      return {
        backgroundHex: lightTheme ? 0x64748b : 0x3b4859,
        fogHex: lightTheme ? 0x76859b : 0x475569,
        fogDensity: 0.00105,
        sunColorHex: 0xdbeafe,
        sunIntensity: 0.76,
        sunPos: [80, 340, 100],
        ambientHex: 0xcbd5e1,
        ambientIntensity: 0.92,
        hemiSkyHex: 0xe2e8f0,
        hemiGroundHex: 0x334155,
      };
    case 'night_ski':
      return {
        backgroundHex: 0x050a18,
        fogHex: 0x081126,
        fogDensity: 0.00095,
        sunColorHex: 0x93c5fd,
        sunIntensity: 0.82,
        sunPos: [180, 260, -240],
        ambientHex: 0x3b5998,
        ambientIntensity: 0.44,
        hemiSkyHex: 0x60a5fa,
        hemiGroundHex: 0x090f20,
      };
    case 'carto_alpine':
    default:
      if (lightTheme) {
        return {
          backgroundHex: 0xf1f0ea,
          fogHex: 0xf1f0ea,
          fogDensity: 0,
          sunColorHex: 0xfffcf5,
          sunIntensity: 0.98,
          sunPos: [200, 350, 180],
          ambientHex: 0xffffff,
          ambientIntensity: 0.68,
          hemiSkyHex: 0xf8fafc,
          hemiGroundHex: 0x94a3b8,
        };
      }
      return {
        backgroundHex: 0x0b1017,
        fogHex: 0x0b1017,
        fogDensity: 0,
        sunColorHex: 0xffffff,
        sunIntensity: 0.92,
        sunPos: [200, 350, 180],
        ambientHex: 0xffffff,
        ambientIntensity: 0.75,
        hemiSkyHex: 0xcbd5e1,
        hemiGroundHex: 0x1e293b,
      };
  }
}

const VERTEX_SHADER = /* glsl */ `
  attribute float aElevM;

  varying float vElevM;
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vLocalNormal;
  varying vec3 vLocalPosM;
  varying vec3 vWorldPos;
  varying vec3 vWorldBasisX;
  varying vec3 vWorldBasisZ;

  void main() {
    vElevM = aElevM;
    vUv = uv;
    vLocalNormal = normalize(normal);
    mat3 rotM = mat3(modelMatrix);
    vWorldNormal = normalize(rotM * normal);
    // Exact rotated local East (+X) and South (+Z) axes in world space for B-Spline normals
    // and horizon relief shadow raymarching, automatically tracking contentGroup.rotation.y!
    vWorldBasisX = normalize(rotM * vec3(1.0, 0.0, 0.0));
    vWorldBasisZ = normalize(rotM * vec3(0.0, 0.0, 1.0));
    // WORLD_SCALE = 0.01 -> multiply XZ by 100.0 for exact metric coords invariant to exag
    vLocalPosM = vec3(position.x * 100.0, aElevM, position.z * 100.0);
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform int uTerrainMode;      // 0 = alpine_topo, 1 = aspect, 2 = hypsometry
  uniform int uMood;             // 0 = carto, 1 = bluebird, 2 = alpenglow, 3 = storm, 4 = night
  uniform int uLightTheme;       // 0 = dark alpine, 1 = topo paper light
  uniform float uExag;           // active vertical exaggeration [1.0..2.5]
  uniform int uSnowlineEnabled;  // 0 or 1 (precipitation Rain-Snow Line / LPN)
  uniform float uSnowlineM;      // rain-snow line elevation in meters
  uniform float uSnowpackActive; // 0.0 = stylized winter default, 1.0 = driven by real snowDepthCm
  uniform float uSnowpackCover;  // 0.0 = bare ground .. 1.0 = deep snowpack blanket
  uniform float uSnowpackBaseM;  // estimated ground snowpack lower altitude (m)
  uniform float uRainWetness;    // 0.0..1.0 wet rock/meadow darkening & sheen below LPN (REQ-REND-06)
  uniform float uHoverElevM;     // >= 0.0 renders opt-in ~1.5 px laser hover contour (REQ-3D-12)
  uniform float uMinElevM;
  uniform float uMaxElevM;
  uniform float uBandMin;        // > -1e5 when hovering a 200 m hypsometry bar
  uniform float uBandMax;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  // Exolune Phase 1 GPU Heightmap & ReliefMap uniforms (REQ-REND-01..03, REQ-PERF-01)
  uniform sampler2D uHeightmapTex; // NearestFilter 16-bit RG8 heightmap, flipY=false
  uniform sampler2D uReliefMapTex; // LinearFilter RGBA8 (R=skyAO, G=curvature, B=pisteMask, A=slope)
  uniform int uHasHeightTex;       // 1 when diorama textures are bound, 0 for fallback
  uniform vec2 uGridSize;          // (gridX, gridZ)
  uniform vec2 uCellSizeM;         // (width_x_m / (gridX - 1), depth_z_m / (gridZ - 1))
  uniform vec2 uDomainSizeM;       // (width_x_m, depth_z_m)
  uniform float uHeightTexMinM;    // exact minElevM used to encode uHeightmapTex
  uniform float uHeightTexMaxM;    // exact maxElevM used to encode uHeightmapTex
  uniform int uQualityLevel;       // 0 = eco, 1 = balanced, 2 = high
  uniform int uBsplineMode;        // 0 = fast 4-tap central diff, 1..2 = exact 4x4 cubic B-spline
  uniform int uShadowSteps;        // 0 = off (eco), 6 = balanced, 10 = high

  varying float vElevM;
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vLocalNormal;
  varying vec3 vLocalPosM;
  varying vec3 vWorldPos;
  varying vec3 vWorldBasisX;
  varying vec3 vWorldBasisZ;

  // Three.js ColorManagement uploads THREE.Color uniforms in linear space while this custom
  // shader outputs sRGB directly: exact IEC 61966-2-1 inverse recovers true hex sRGB values.
  vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), clamped));
  }

  // Exolune C1 hue-preserving Naka-Rushton highlight shoulder (DisplayResponse.hlsli):
  // preserves shadows & midtones exactly up to 0.72 while rolling bright sunlit snow smoothly
  // below 1.0 so ridges & micro-relief never clip into flat white!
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

  // Ashima/Gustavson 2D Simplex Gradient Noise (zero axial square grid artifacts)
  vec3 mod289v3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec2 mod289v2(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec3 permute3(vec3 x) { return mod289v3(((x * 34.0) + 1.0) * x); }

  float snoise(vec2 v) {
    const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
    vec2 i = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;
    i = mod289v2(i);
    vec3 p = permute3(permute3(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
    m = m * m;
    m = m * m;
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;
    m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
    vec3 g;
    g.x = a0.x * x0.x + h.x * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 130.0 * dot(m, g);
  }

  // Normalized simplex sample in [0, 1]
  float sn01(vec2 p) {
    return 0.5 + 0.5 * snoise(p);
  }

  // Two-octave simplex FBM in [0, 1]
  float sfbm2(vec2 p) {
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    float v = 0.66 * snoise(p);
    v += 0.34 * snoise(rot * p * 2.07 + vec2(17.3, 9.2));
    return clamp(0.5 + 0.5 * v, 0.0, 1.0);
  }

  // Exact 16-bit RG8 heightmap texel decode (NearestFilter, flipY=false -> zero wrap spikes!)
  float sampleHeightTexelM(float ix, float iz) {
    float cx = clamp(ix, 0.0, uGridSize.x - 1.0);
    float cz = clamp(iz, 0.0, uGridSize.y - 1.0);
    vec4 tex = texture2D(uHeightmapTex, (vec2(cx, cz) + 0.5) / uGridSize);
    float hi = floor(tex.r * 255.0 + 0.5);
    float lo = floor(tex.g * 255.0 + 0.5);
    float t = (hi * 256.0 + lo) / 65535.0;
    return mix(uHeightTexMinM, uHeightTexMaxM, t);
  }

  // Uniform cubic B-Spline row evaluation returning vec2(rowHeightM, rowDhDgx)
  vec2 evalBsplineRow(float iz, float ix0, float ix1, float ix2, float ix3, vec4 bx, vec4 dbx) {
    float h0 = sampleHeightTexelM(ix0, iz);
    float h1 = sampleHeightTexelM(ix1, iz);
    float h2 = sampleHeightTexelM(ix2, iz);
    float h3 = sampleHeightTexelM(ix3, iz);
    float h = h0 * bx.x + h1 * bx.y + h2 * bx.z + h3 * bx.w;
    float dh = h0 * dbx.x + h1 * dbx.y + h2 * dbx.z + h3 * dbx.w;
    return vec2(h, dh);
  }

  // Per-pixel Cubic B-Spline analytical height & metric gradient (Exolune spec-normales-spline.md):
  // returns vec3(dhdxM, dhdzM, smoothElevM). Eliminates square faceting & Mach bands at close zoom!
  vec3 evalBsplineSurface(vec2 gCoord) {
    vec2 base = floor(gCoord);
    vec2 f = gCoord - base;
    vec2 f2 = f * f;
    vec2 f3 = f2 * f;
    vec2 omf = 1.0 - f;

    vec4 bx = vec4(
      (omf.x * omf.x * omf.x) / 6.0,
      (3.0 * f3.x - 6.0 * f2.x + 4.0) / 6.0,
      (-3.0 * f3.x + 3.0 * f2.x + 3.0 * f.x + 1.0) / 6.0,
      f3.x / 6.0
    );
    vec4 dbx = vec4(
      -(omf.x * omf.x) * 0.5,
      (3.0 * f2.x - 4.0 * f.x) * 0.5,
      (-3.0 * f2.x + 2.0 * f.x + 1.0) * 0.5,
      f2.x * 0.5
    );

    vec4 bz = vec4(
      (omf.y * omf.y * omf.y) / 6.0,
      (3.0 * f3.y - 6.0 * f2.y + 4.0) / 6.0,
      (-3.0 * f3.y + 3.0 * f2.y + 3.0 * f.y + 1.0) / 6.0,
      f3.y / 6.0
    );
    vec4 dbz = vec4(
      -(omf.y * omf.y) * 0.5,
      (3.0 * f2.y - 4.0 * f.y) * 0.5,
      (-3.0 * f2.y + 2.0 * f.y + 1.0) * 0.5,
      f2.y * 0.5
    );

    float ix0 = base.x - 1.0;
    float ix1 = base.x;
    float ix2 = base.x + 1.0;
    float ix3 = base.x + 2.0;

    vec2 r0 = evalBsplineRow(base.y - 1.0, ix0, ix1, ix2, ix3, bx, dbx);
    vec2 r1 = evalBsplineRow(base.y,       ix0, ix1, ix2, ix3, bx, dbx);
    vec2 r2 = evalBsplineRow(base.y + 1.0, ix0, ix1, ix2, ix3, bx, dbx);
    vec2 r3 = evalBsplineRow(base.y + 2.0, ix0, ix1, ix2, ix3, bx, dbx);

    float hSmooth = r0.x * bz.x + r1.x * bz.y + r2.x * bz.z + r3.x * bz.w;
    float dhDgx = r0.y * bz.x + r1.y * bz.y + r2.y * bz.z + r3.y * bz.w;
    float dhDgz = r0.x * dbz.x + r1.x * dbz.y + r2.x * dbz.z + r3.x * dbz.w;

    return vec3(
      dhDgx / max(uCellSizeM.x, 0.1),
      dhDgz / max(uCellSizeM.y, 0.1),
      hSmooth
    );
  }

  // Horizon Cast Relief Shadows raymarched exponentially in uHeightmapTex (REQ-REND-02):
  // returns sun visibility in [0.0 (deep cast shadow) .. 1.0 (full direct sun)].
  float computeHorizonShadow(vec2 gCoord, float startElevM, vec3 sunDirWorld, float strength) {
    if (uHasHeightTex == 0 || uShadowSteps <= 0 || strength <= 0.001) {
      return 1.0;
    }
    // Transform world sun direction into diorama-local coordinates (accounts for contentGroup.rotation.y)
    vec3 sunLocal = normalize(vec3(
      dot(sunDirWorld, vWorldBasisX),
      sunDirWorld.y,
      dot(sunDirWorld, vWorldBasisZ)
    ));
    float horizLen = length(sunLocal.xz);
    if (horizLen < 0.03 || sunLocal.y <= 0.02) {
      return 1.0;
    }
    vec2 sunXZ = sunLocal.xz / horizLen;
    // Account for vertical exaggeration so exaggerated peaks cast visually coherent shadows
    float sunSlopeMPerM = sunLocal.y / (horizLen * max(uExag, 0.5));
    float cellAvgM = 0.5 * (uCellSizeM.x + uCellSizeM.y);
    float maxDistM = min(max(uDomainSizeM.x, uDomainSizeM.y) * 0.36, 6500.0);
    float originElevM = startElevM + max(cellAvgM * 0.09, 2.5);
    float invSteps = 1.0 / float(uShadowSteps);
    float occ = 0.0;

    for (int s = 1; s <= 10; s++) {
      if (s > uShadowSteps) break;
      float frac = float(s) * invSteps;
      float distM = cellAvgM * 1.15 + pow(frac, 1.85) * maxDistM;
      vec2 sampleGrid = gCoord + (sunXZ * distM) / max(uCellSizeM, vec2(0.1));
      if (
        sampleGrid.x < 0.0 ||
        sampleGrid.y < 0.0 ||
        sampleGrid.x > uGridSize.x - 1.0 ||
        sampleGrid.y > uGridSize.y - 1.0
      ) {
        break;
      }
      float hSampleM = sampleHeightTexelM(floor(sampleGrid.x + 0.5), floor(sampleGrid.y + 0.5));
      float rayElevM = originElevM + distM * sunSlopeMPerM;
      float penumbraM = max(18.0, distM * 0.085);
      float hit = smoothstep(-penumbraM * 0.35, penumbraM, hSampleM - rayElevM);
      occ = max(occ, hit);
      if (occ >= 0.99) break;
    }

    return 1.0 - occ * strength;
  }

  float contourLine(float elev, float interval, float widthPx) {
    float scaled = elev / interval;
    float dist = abs(fract(scaled - 0.5) - 0.5) / max(fwidth(scaled), 1e-4);
    return 1.0 - smoothstep(0.0, widthPx, dist);
  }

  vec3 hypsometricRamp(float e) {
    vec3 cLow = vec3(0.16, 0.30, 0.25);     // Valley pine (< 1200m)
    vec3 cMid = vec3(0.32, 0.42, 0.35);     // Subalpine (1700m)
    vec3 cRock = vec3(0.50, 0.54, 0.60);    // Alpine rock (2400m)
    vec3 cSnow = vec3(0.86, 0.91, 0.96);    // High alpine snow (3000m)
    vec3 cGlac = vec3(0.75, 0.91, 1.00);    // Glacier (> 3500m)
    if (e < 1700.0) return mix(cLow, cMid, clamp((e - 1000.0) / 700.0, 0.0, 1.0));
    if (e < 2400.0) return mix(cMid, cRock, (e - 1700.0) / 700.0);
    if (e < 3100.0) return mix(cRock, cSnow, (e - 2400.0) / 700.0);
    return mix(cSnow, cGlac, clamp((e - 3100.0) / 700.0, 0.0, 1.0));
  }

  // Real Ground Snowpack coverage mask in [0, 1], decoupled from precipitation LPN (REQ-LIVE-06)
  // and modulated by topographic curvature (gullies trap snow, windswept crests scour it; REQ-REND-03).
  float computeGroundSnowMask(
    float elevM,
    float macroN,
    float midN,
    float fineN,
    float northness,
    float slopeFactor,
    float curvature
  ) {
    if (uSnowpackActive < 0.5) {
      return 1.0;
    }
    float cover = clamp(uSnowpackCover, 0.0, 1.0);
    if (cover <= 0.001) {
      return 0.0;
    }
    float snowNoise = (macroN - 0.5) * 180.0 + (midN - 0.5) * 70.0;
    // North-facing slopes (-Z) hold snowpack lower; concave couloirs (curvature < 0) trap snow lower
    float aspectBiasM = northness * 85.0 * smoothstep(0.05, 0.35, slopeFactor);
    float curvBiasM = -curvature * 105.0;
    float elevSnow = smoothstep(
      uSnowpackBaseM - 130.0 + snowNoise - aspectBiasM - curvBiasM,
      uSnowpackBaseM + 150.0 + snowNoise - aspectBiasM - curvBiasM,
      elevM
    );
    float patchNoise = clamp(macroN * 0.50 + midN * 0.34 + fineN * 0.16 - curvature * 0.14, 0.0, 1.0);
    float threshold = mix(0.82, 0.08, smoothstep(0.0, 0.85, cover));
    float patchMask = smoothstep(threshold - 0.14, threshold + 0.14, patchNoise);
    float depthFill = mix(patchMask * (0.35 + 0.65 * cover), 1.0, smoothstep(0.55, 0.92, cover));
    return clamp(elevSnow * depthFill, 0.0, 1.0);
  }

  void main() {
    // Continuous grid coordinates aligned with PlaneGeometry rotated -PI/2 around X (row 0 = North)
    vec2 gCoord = vec2(
      vUv.x * max(uGridSize.x - 1.0, 1.0),
      (1.0 - vUv.y) * max(uGridSize.y - 1.0, 1.0)
    );

    // Reconstruct smooth per-pixel topographic normals from uHeightmapTex (REQ-REND-01)
    vec3 nLocalFallback = normalize(vLocalNormal);
    vec3 nTrueLocal = normalize(vec3(nLocalFallback.x, nLocalFallback.y * max(uExag, 0.01), nLocalFallback.z));
    vec3 nWorld = normalize(vWorldNormal);
    float hSmoothM = vElevM;

    if (uHasHeightTex == 1) {
      if (uBsplineMode >= 1) {
        vec3 surf = evalBsplineSurface(gCoord);
        float dhdx = surf.x;
        float dhdz = surf.y;
        hSmoothM = surf.z;
        nTrueLocal = normalize(vec3(-dhdx, 1.0, -dhdz));
        vec3 nExagLocal = normalize(vec3(-dhdx * uExag, 1.0, -dhdz * uExag));
        nWorld = normalize(
          vWorldBasisX * nExagLocal.x +
          vec3(0.0, nExagLocal.y, 0.0) +
          vWorldBasisZ * nExagLocal.z
        );
      } else {
        // Eco fast 4-sample central diff on uHeightmapTex smoothly blended with vertex normal
        vec2 cIdx = floor(gCoord + 0.5);
        float hL = sampleHeightTexelM(cIdx.x - 1.0, cIdx.y);
        float hR = sampleHeightTexelM(cIdx.x + 1.0, cIdx.y);
        float hU = sampleHeightTexelM(cIdx.x, cIdx.y - 1.0);
        float hD = sampleHeightTexelM(cIdx.x, cIdx.y + 1.0);
        float dhdx = (hR - hL) / max(2.0 * uCellSizeM.x, 0.1);
        float dhdz = (hD - hU) / max(2.0 * uCellSizeM.y, 0.1);
        vec3 nCdTrue = normalize(vec3(-dhdx, 1.0, -dhdz));
        nTrueLocal = normalize(mix(nTrueLocal, nCdTrue, 0.65));
        vec3 nExagLocal = normalize(vec3(-dhdx * uExag, 1.0, -dhdz * uExag));
        vec3 nCdWorld = normalize(
          vWorldBasisX * nExagLocal.x +
          vec3(0.0, nExagLocal.y, 0.0) +
          vWorldBasisZ * nExagLocal.z
        );
        nWorld = normalize(mix(nWorld, nCdWorld, 0.65));
      }
    }

    // Sample precomputed ReliefMap (R=skyAO, G=curvature, B=pisteMask, A=smoothSlope; REQ-REND-02)
    float skyAO = 1.0;
    float curvature = 0.0;
    float pisteMask = 0.0;
    if (uHasHeightTex == 1) {
      vec4 relief = texture2D(uReliefMapTex, (gCoord + 0.5) / uGridSize);
      skyAO = mix(0.46, 1.0, relief.r);
      curvature = clamp((relief.g - 0.5) * 2.0, -1.0, 1.0);
      pisteMask = relief.b;
    }

    float slopeDeg = degrees(acos(clamp(nTrueLocal.y, 0.0, 1.0)));
    float trueSlopeFactor = clamp(1.0 - nTrueLocal.y, 0.0, 1.0);

    float elevSpan = max(uMaxElevM - uMinElevM, 1.0);
    float tElev = clamp((vElevM - uMinElevM) / elevSpan, 0.0, 1.0);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    vec3 col;
    float c100Alpha = uLightTheme == 1 ? 0.22 : 0.14;
    float c500Alpha = uLightTheme == 1 ? 0.45 : 0.34;
    vec3 contourCol = uLightTheme == 1 ? vec3(0.34, 0.40, 0.46) : vec3(0.68, 0.78, 0.88);

    // Pass 1: Full base surface & lighting strictly driven by uMood (REQ-VIS-02, REQ-REND-01..03)
    if (uMood == 0) {
      // Default Carto Alpine (Crisp Swiss Topo Relief enhanced with B-Spline normals, Sky AO & soft cast relief)
      vec3 sunDir = normalize(vec3(0.55, 0.72, 0.42));
      vec3 fillDir = normalize(vec3(-0.45, 0.55, -0.55));
      float diff = max(dot(nWorld, sunDir), 0.0);
      float fill = max(dot(nWorld, fillDir), 0.0);
      float sunVis = (diff > 0.02) ? computeHorizonShadow(gCoord, hSmoothM, sunDir, 0.32) : 1.0;
      float shade = (0.40 + 0.15 * fill) * mix(0.74, 1.0, skyAO) + 0.54 * diff * sunVis;

      vec3 baseColor;
      if (uLightTheme == 1) {
        vec3 valley = vec3(0.82, 0.85, 0.82);
        vec3 ridge = vec3(0.95, 0.96, 0.97);
        vec3 cliff = vec3(0.56, 0.58, 0.62);
        baseColor = mix(valley, ridge, smoothstep(0.0, 0.85, tElev));
        baseColor = mix(baseColor, cliff, smoothstep(0.26, 0.58, trueSlopeFactor) * 0.58);
        // Subtle convex ridge crispness & concave gully depth in carto paper mode
        baseColor *= 1.0 + curvature * 0.045;
        if (uSnowpackActive > 0.5) {
          float macroN = sn01(vLocalPosM.xz * (1.0 / 900.0));
          float midN = sn01(vLocalPosM.xz * (1.0 / 180.0));
          float gsm = computeGroundSnowMask(vElevM, macroN, midN, 0.5, -nTrueLocal.z, trueSlopeFactor, curvature);
          vec3 bareCarto = mix(vec3(0.68, 0.75, 0.62), vec3(0.66, 0.64, 0.59), smoothstep(0.25, 0.85, tElev));
          vec3 snowCarto = vec3(0.97, 0.98, 1.00);
          baseColor = mix(mix(baseColor, bareCarto, 0.52), mix(baseColor, snowCarto, 0.55), gsm);
        }
      } else {
        vec3 valley = vec3(0.15, 0.20, 0.26);
        vec3 midSlope = vec3(0.27, 0.34, 0.42);
        vec3 highSnow = vec3(0.56, 0.64, 0.73);
        vec3 rockCliff = vec3(0.20, 0.23, 0.28);
        baseColor = mix(valley, midSlope, smoothstep(0.0, 0.55, tElev));
        baseColor = mix(baseColor, highSnow, smoothstep(0.45, 0.98, tElev));
        baseColor = mix(baseColor, rockCliff, smoothstep(0.28, 0.60, trueSlopeFactor) * 0.58);
        baseColor *= 1.0 + curvature * 0.06;
        if (uSnowpackActive > 0.5) {
          float macroN = sn01(vLocalPosM.xz * (1.0 / 900.0));
          float midN = sn01(vLocalPosM.xz * (1.0 / 180.0));
          float gsm = computeGroundSnowMask(vElevM, macroN, midN, 0.5, -nTrueLocal.z, trueSlopeFactor, curvature);
          vec3 bareCarto = mix(vec3(0.19, 0.27, 0.19), vec3(0.32, 0.31, 0.28), smoothstep(0.25, 0.85, tElev));
          vec3 snowCarto = vec3(0.74, 0.82, 0.90);
          baseColor = mix(mix(baseColor, bareCarto, 0.58), mix(baseColor, snowCarto, 0.48), gsm);
        }
      }

      col = baseColor * shade;
    } else {
      // 5-Band OctaveFade Simplex Noise (900m, 180m, 36m, 8m, 1.5m) gated by pixel footprint (REQ-REND-03)
      vec2 posXZ = vLocalPosM.xz;
      float fwM = max(length(fwidth(posXZ)), 0.1);
      float w180 = 1.0 - smoothstep(80.0, 340.0, fwM);
      float w36  = 1.0 - smoothstep(16.0, 72.0, fwM);
      float w8   = (uQualityLevel >= 1) ? (1.0 - smoothstep(3.5, 16.0, fwM)) : 0.0;
      float w1_5 = (uQualityLevel >= 2) ? (1.0 - smoothstep(0.6, 3.2, fwM)) : 0.0;

      // Band 0 (900 m) — macro landform & mineral regions (always evaluated)
      float b900 = sfbm2(posXZ * (1.0 / 900.0));
      // Band 1 (180 m) — meso snowdrifts, alpine meadows & timberline modulation
      float b180 = (w180 > 0.01) ? mix(0.5, sn01(posXZ * (1.0 / 180.0) + vec2(4.1, -2.7)), w180) : 0.5;
      // Band 2 (36 m) — ridges, crags & forest canopy glades
      float b36  = (w36 > 0.01) ? mix(0.5, sn01(posXZ * (1.0 / 36.0) + vec2(-9.3, 6.4)), w36) : 0.5;
      // Band 3 (8 m) — wind-carved sastrugi & talus boulders (Balanced & High)
      float b8   = (w8 > 0.01) ? mix(0.5, sn01(posXZ * (1.0 / 8.0) + vec2(13.7, 2.9)), w8) : 0.5;
      // Band 4 (1.5 m) — micro crystal snow grain & fine rock fissures (High)
      float b1_5 = (w1_5 > 0.01) ? mix(0.5, sn01(posXZ * (1.0 / 1.5) + vec2(-5.4, 19.1)), w1_5) : 0.5;

      float macroN = b900;
      float midN = clamp(b180 * 0.62 + b36 * 0.38, 0.0, 1.0);
      float fineN = clamp(b36 * 0.45 + b8 * 0.38 + b1_5 * 0.17, 0.0, 1.0);
      float grainN = clamp(b8 * 0.55 + b1_5 * 0.45, 0.0, 1.0);

      // Metric-scale procedural normal micro-perturbation (wind sastrugi & rocky crags, gated by fwM)
      vec2 microGrad = vec2(0.0);
      if (w36 > 0.02) {
        float eps = mix(12.0, 3.0, w8);
        float freq = mix(1.0 / 32.0, 1.0 / 11.0, w8);
        float nC = snoise(posXZ * freq);
        float nX = snoise((posXZ + vec2(eps, 0.0)) * freq);
        float nZ = snoise((posXZ + vec2(0.0, eps)) * freq);
        microGrad = vec2(nX - nC, nZ - nC) * w36;
      }

      // Exag-invariant cliff & concave scree masks (convex ridges expose rock earlier; REQ-REND-03)
      float ridgeRockBoost = clamp(curvature, 0.0, 1.0) * 5.2;
      float rockMask = smoothstep(34.5, 42.5, slopeDeg + ridgeRockBoost + (midN - 0.5) * 4.5);
      float screeBias = clamp(-curvature, 0.0, 1.0) * 4.5;
      float screeMask = smoothstep(28.0, 37.0, slopeDeg + screeBias + (midN - 0.5) * 4.2) * (1.0 - rockMask);

      // Adaptive timberline carved cleanly around ski pistes via ReliefMap.B (pisteMask)
      float baseTimberline = 2050.0;
      if (uMaxElevM < 2050.0) {
        baseTimberline = uMinElevM + elevSpan * 0.58;
      } else if (uMinElevM > 2050.0) {
        baseTimberline = uMinElevM + elevSpan * 0.42;
      }
      float timberlineM = baseTimberline + (macroN - 0.5) * 230.0 - clamp(curvature, 0.0, 1.0) * 75.0;
      float belowTimber = 1.0 - smoothstep(timberlineM - 150.0, timberlineM + 110.0, vElevM);
      float forestSlopeOk = 1.0 - smoothstep(27.0, 35.5, slopeDeg);
      float canopyPattern = smoothstep(0.28, 0.72, midN + (fineN - 0.5) * 0.42);
      float pisteClearing = 1.0 - smoothstep(0.18, 0.58, pisteMask);
      float forestMask = belowTimber * forestSlopeOk * canopyPattern * (1.0 - rockMask) * pisteClearing;

      // Real Ground Snowpack coverage mask (strictly independent of precipitation LPN!)
      float groundSnowMask = computeGroundSnowMask(
        vElevM,
        macroN,
        midN,
        fineN,
        -nTrueLocal.z,
        trueSlopeFactor,
        curvature
      );

      // 1. Crisp micro-grain alpine snow & groomed piste velvet vs organic summer meadows/tundra/glacier
      vec3 snowBright = vec3(0.94, 0.97, 1.00);
      vec3 snowGlacier = vec3(0.84, 0.92, 0.99);
      vec3 snowAlbedo = mix(snowBright, snowGlacier, smoothstep(0.68, 1.0, tElev) * 0.42);
      snowAlbedo *= 0.96 + 0.05 * (midN - 0.5) + 0.045 * (grainN - 0.5);
      // Subtle groomed ski-run contrast & silky corduroy sheen up close when snowpack is present
      float groomedVelvet = smoothstep(0.22, 0.72, pisteMask) * groundSnowMask * (1.0 - rockMask);
      snowAlbedo = mix(snowAlbedo, vec3(0.97, 0.99, 1.00), groomedVelvet * (0.14 + 0.10 * w36));

      // Organic bare ground for summer / 0 cm dates (meadows -> dry subalpine -> mineral tundra -> high N-face glacier)
      vec3 meadowLush = vec3(0.20, 0.34, 0.16);
      vec3 meadowWarm = vec3(0.36, 0.40, 0.22);
      vec3 alpineTundra = vec3(0.42, 0.39, 0.33);
      vec3 highScreeBare = vec3(0.48, 0.49, 0.51);
      float moist = clamp(0.55 - curvature * 0.45 + (-nTrueLocal.z) * 0.22, 0.0, 1.0);
      vec3 meadowCol = mix(meadowWarm, meadowLush, clamp(moist * 0.7 + (1.0 - midN) * 0.3, 0.0, 1.0));
      float aboveTimber = smoothstep(timberlineM - 90.0, timberlineM + 260.0, vElevM);
      float highMineral = smoothstep(timberlineM + 380.0, timberlineM + 950.0, vElevM);
      vec3 bareGroundAlbedo = mix(meadowCol, alpineTundra, aboveTimber);
      bareGroundAlbedo = mix(bareGroundAlbedo, highScreeBare, highMineral * 0.75);
      // Residual summer glacier/neve ice strictly on high North-facing slopes (> 3150 m)
      float summerGlacier = smoothstep(3120.0, 3480.0, vElevM) * smoothstep(-0.1, 0.55, -nTrueLocal.z) * (1.0 - rockMask);
      bareGroundAlbedo = mix(bareGroundAlbedo, vec3(0.76, 0.85, 0.92), summerGlacier * 0.65);
      bareGroundAlbedo *= 0.91 + 0.16 * (fineN - 0.5);

      vec3 groundAlbedo = mix(bareGroundAlbedo, snowAlbedo, groundSnowMask);

      // 2. Stylized evergreen conifer forest belt (snow-dusted ONLY where real ground snowpack exists)
      vec3 pineDark = vec3(0.08, 0.18, 0.13);
      vec3 pineLight = vec3(0.16, 0.30, 0.20);
      vec3 pineBase = mix(pineDark, pineLight, clamp(fineN * 0.75 + macroN * 0.25, 0.0, 1.0));
      float snowOnPines = (0.34 + 0.20 * smoothstep(0.2, 0.8, macroN)) * groundSnowMask;
      vec3 forestAlbedo = mix(pineBase, snowAlbedo * 0.94, snowOnPines);

      // 3. Triplanar / Biplanar Organic Mineral Cliff Walls (Exolune spec-parois-minerales.md):
      // Vertical diaclase fractures on XY & ZY faces + warped oblique beds (ZERO wallpaper stripes!)
      vec3 rockAlbedo = vec3(0.34, 0.37, 0.42);
      if (rockMask + screeMask > 0.01) {
        vec3 triW = pow(abs(nTrueLocal), vec3(4.0));
        triW /= max(triW.x + triW.y + triW.z, 1e-4);

        // Dominant vertical diaclase cracks projected orthogonally onto cliff faces
        float wallFreq = mix(1.0 / 52.0, 1.0 / 26.0, w36);
        vec2 uvXY = vec2(posXZ.x * wallFreq, vElevM * wallFreq * 0.26);
        vec2 uvZY = vec2(posXZ.y * wallFreq, vElevM * wallFreq * 0.26);
        float crackXY = sn01(uvXY + vec2(macroN * 1.8, 0.0));
        float crackZY = sn01(uvZY + vec2(macroN * 1.8, 0.0));
        float diaclase = (crackXY * triW.z + crackZY * triW.x + midN * triW.y);
        // Fine fracture sharpness at close zoom
        float microCrack = (w8 > 0.02)
          ? mix(0.5, sn01(vec2((posXZ.x * triW.z + posXZ.y * triW.x) * 0.14, vElevM * 0.045)), w8)
          : 0.5;
        float fractureDark = smoothstep(0.28, 0.58, diaclase) * mix(0.84, 1.08, microCrack);

        // Warped oblique geological bedding (breaks horizontal periodicity completely)
        float bedCoord = (vElevM + posXZ.x * 0.11 - posXZ.y * 0.085) * 0.032 + macroN * 4.2 + midN * 1.6;
        float obliqueBed = sn01(vec2(bedCoord, macroN * 3.1));

        // Regional mineral palette: dark alpine gneiss/slate vs warm weathered dolomite/granite
        vec3 gneissDark = vec3(0.21, 0.24, 0.29);
        vec3 graniteMid = vec3(0.42, 0.45, 0.50);
        vec3 dolomiteWarm = vec3(0.48, 0.45, 0.41);
        vec3 mineralBase = mix(graniteMid, dolomiteWarm, smoothstep(0.32, 0.72, macroN));
        rockAlbedo = mix(gneissDark, mineralBase, clamp(obliqueBed * 0.55 + fractureDark * 0.45, 0.0, 1.0));
        rockAlbedo *= mix(0.76, 1.12, fractureDark);

        // Wind-caught snow ledges on steep walls (strictly scaled by real groundSnowMask)
        float ledgeSnow = smoothstep(0.58, 0.88, obliqueBed * 0.55 + fineN * 0.45) *
          (1.0 - smoothstep(42.0, 58.0, slopeDeg));
        rockAlbedo = mix(rockAlbedo, snowAlbedo * 0.90, ledgeSnow * 0.36 * groundSnowMask);
      }

      // Concave cliff-foot scree aprons blended naturally between bare/snow ground and rock
      vec3 screeCol = mix(rockAlbedo * 0.94, mix(groundAlbedo, rockAlbedo, 0.62), 0.55);
      vec3 albedo = mix(groundAlbedo, forestAlbedo, forestMask * 0.82);
      albedo = mix(albedo, screeCol, screeMask * 0.72);
      albedo = mix(albedo, rockAlbedo, rockMask);

      // Wet rain darkening & specular mask below LPN during active rainfall/storm (REQ-REND-06)
      float rainWetBand = (uSnowlineEnabled == 1 && uRainWetness > 0.01)
        ? (1.0 - smoothstep(uSnowlineM - 75.0, uSnowlineM + 35.0, vElevM)) * clamp(uRainWetness, 0.0, 1.0)
        : 0.0;
      if (rainWetBand > 0.005) {
        float drySurfWeight = 1.0 - groundSnowMask * 0.72;
        albedo *= 1.0 - rainWetBand * 0.24 * drySurfWeight;
      }

      float snowWeight = clamp(groundSnowMask * (1.0 - rockMask) * (1.0 - forestMask * 0.72), 0.0, 1.0);

      // Perturb world normal subtly for wind-carved snow drifts & rocky crags (rotated cleanly to world XZ)
      float bumpStrength = mix(0.18, 0.58, rockMask) * (1.0 - groomedVelvet * 0.55);
      vec3 bumpWorld = (vWorldBasisX * microGrad.x + vWorldBasisZ * microGrad.y) * bumpStrength;
      vec3 nLit = normalize(nWorld + bumpWorld);

      float rim = pow(max(1.0 - max(dot(nLit, viewDir), 0.0), 0.0001), 3.0) * smoothstep(0.15, 0.92, tElev);

      if (uMood == 1) {
        // BLUEBIRD SNOW: crisp alpine sun, azure sky-AO shadows, horizon cast relief shadows & crystal sparkle
        vec3 sunDir = normalize(vec3(0.52, 0.76, 0.39));
        vec3 fillDir = normalize(vec3(-0.48, 0.55, -0.52));
        float diff = max(dot(nLit, sunDir), 0.0);
        float fill = max(dot(nLit, fillDir), 0.0);
        float sunVis = (diff > 0.02) ? computeHorizonShadow(gCoord, hSmoothM, sunDir, 0.74) : 0.0;

        vec3 sunCol = vec3(1.18, 1.08, 0.92);
        vec3 skyShadow = vec3(0.44, 0.64, 0.92) * skyAO;
        vec3 lighting = skyShadow * (0.42 + 0.16 * fill) + sunCol * (0.90 * diff * sunVis);

        vec3 halfVec = normalize(sunDir + viewDir);
        float spec = pow(max(dot(nLit, halfVec), 0.0001), mix(42.0, 68.0, groomedVelvet));
        float sparkle = 0.72 + 0.62 * grainN + 0.35 * w1_5 * smoothstep(0.72, 0.98, b1_5);
        vec3 specCol = vec3(1.0, 0.99, 0.95) * spec * 0.32 * snowWeight * sparkle * sunVis;
        // Subtle icy subsurface forward scatter on backlit alpine ridges
        vec3 rimCol = vec3(0.72, 0.90, 1.0) * rim * (0.18 + 0.08 * sunVis) * snowWeight;

        col = albedo * lighting + specCol + rimCol;
        if (rainWetBand > 0.005) {
          float wetSpec = pow(max(dot(nLit, halfVec), 0.0001), 54.0);
          col += vec3(0.86, 0.93, 1.0) * wetSpec * rainWetBand * (0.24 + 0.18 * rockMask) * sunVis;
        }
        c100Alpha = 0.055;
        c500Alpha = 0.14;
        contourCol = vec3(0.32, 0.44, 0.58);
      } else if (uMood == 2) {
        // ALPENGLOW: dramatic raking sunset light with long peak-to-valley cast shadows & cobalt sky AO
        vec3 sunDir = normalize(vec3(-0.82, 0.24, 0.52));
        vec3 skyDir = normalize(vec3(0.35, 0.75, -0.45));
        float diff = max(dot(nLit, sunDir), 0.0);
        float skyFill = max(dot(nLit, skyDir), 0.0);
        float sunVis = (diff > 0.02) ? computeHorizonShadow(gCoord, hSmoothM, sunDir, 0.86) : 0.0;
        float ridgeGlow = 0.58 + 0.68 * smoothstep(0.22, 0.95, tElev);

        vec3 coralSun = mix(vec3(1.00, 0.46, 0.34), vec3(1.05, 0.80, 0.46), smoothstep(0.15, 0.85, diff));
        vec3 cobaltShadow = vec3(0.21, 0.27, 0.52) * skyAO;
        vec3 lighting = cobaltShadow * (0.58 + 0.22 * skyFill) + coralSun * (1.06 * diff * ridgeGlow * sunVis);

        vec3 halfVec = normalize(sunDir + viewDir);
        float spec = pow(max(dot(nLit, halfVec), 0.0001), 36.0);
        vec3 specCol = vec3(1.0, 0.72, 0.46) * spec * 0.26 * snowWeight * sunVis;
        vec3 rimCol = vec3(1.0, 0.58, 0.38) * rim * 0.32 * (0.30 + 0.70 * diff * sunVis);

        col = albedo * lighting + specCol + rimCol;
        c100Alpha = 0.05;
        c500Alpha = 0.13;
        contourCol = vec3(0.86, 0.66, 0.62);
      } else if (uMood == 3) {
        // STORM POWDER: moody overcast diffused light enhanced by Sky AO so valleys keep sculpted depth
        vec3 sunDir = normalize(vec3(0.22, 0.92, 0.28));
        vec3 sideDir = normalize(vec3(-0.65, 0.45, 0.55));
        float diff = max(dot(nLit, sunDir), 0.0);
        float side = max(dot(nLit, sideDir), 0.0);

        float localContrast = (0.64 + 0.28 * diff + 0.14 * side + 0.08 * (tElev - 0.5)) * mix(0.72, 1.04, skyAO);
        vec3 overcastTint = mix(vec3(0.70, 0.78, 0.86), vec3(0.88, 0.93, 0.98), smoothstep(0.1, 0.9, diff));
        vec3 rimCol = vec3(0.82, 0.89, 0.96) * rim * 0.15;

        col = albedo * overcastTint * localContrast + rimCol;
        if (rainWetBand > 0.005) {
          vec3 halfWet = normalize(sunDir + viewDir);
          float wetSpec = pow(max(dot(nLit, halfWet), 0.0001), 42.0);
          col += vec3(0.76, 0.86, 0.96) * wetSpec * rainWetBand * (0.28 + 0.20 * rockMask);
        }
        c100Alpha = 0.07;
        c500Alpha = 0.18;
        contourCol = vec3(0.30, 0.38, 0.48);
      } else {
        // NIGHT SKI: deep midnight alpine indigo with cool silver moonlit ridges & gentle lunar shadows
        vec3 moonDir = normalize(vec3(0.45, 0.65, -0.60));
        vec3 skyDir = normalize(vec3(-0.30, 0.80, 0.40));
        float diff = max(dot(nLit, moonDir), 0.0);
        float skyFill = max(dot(nLit, skyDir), 0.0);
        float moonVis = (diff > 0.02) ? computeHorizonShadow(gCoord, hSmoothM, moonDir, 0.45) : 0.0;

        vec3 indigoAmbient = vec3(0.038, 0.070, 0.175) * mix(0.70, 1.0, skyAO);
        vec3 moonSilver = vec3(0.24, 0.39, 0.66);
        vec3 lighting = indigoAmbient * (0.64 + 0.36 * skyFill) + moonSilver * (0.72 * diff * moonVis);

        vec3 halfVec = normalize(moonDir + viewDir);
        float spec = pow(max(dot(nLit, halfVec), 0.0001), 44.0);
        vec3 specCol = vec3(0.55, 0.78, 1.0) * spec * 0.28 * snowWeight * moonVis;
        vec3 rimCol = vec3(0.28, 0.58, 0.96) * rim * 0.32 * snowWeight;

        col = albedo * lighting + specCol + rimCol;
        c100Alpha = 0.14;
        c500Alpha = 0.34;
        contourCol = vec3(0.40, 0.76, 1.0);
      }

      // Exolune hue-preserving Naka-Rushton highlight compression on atmospheric moods (REQ-REND-03)
      col = filmCurve(col);
    }

    // Pass 2: Non-exclusive analytical terrain overlays composited over Pass 1 lighting & snowpack (REQ-VIS-02)
    if (uTerrainMode == 1 || uTerrainMode == 2) {
      float baseLum = clamp(dot(col, vec3(0.299, 0.587, 0.114)), 0.08, 1.35);
      float lightingMod = uMood == 4
        ? clamp(0.24 + baseLum * 1.15, 0.18, 0.92)
        : (uMood == 0
          ? (uLightTheme == 1 ? clamp(0.45 + baseLum * 0.72, 0.35, 1.12) : clamp(0.38 + baseLum * 1.28, 0.28, 1.18))
          : clamp(0.32 + baseLum * 0.92, 0.22, 1.22));

      if (uTerrainMode == 1) {
        // Aspect overlay: North (-Z in Three.js) = glacier cyan (#33adeb), South (+Z) = warm amber (#d67830)
        vec2 horiz = nTrueLocal.xz;
        float hLen = length(horiz);
        float northness = hLen > 0.04 ? (-horiz.y / hLen) : 0.0;
        float slopeWeight = smoothstep(0.04, 0.28, trueSlopeFactor);
        vec3 northCol = vec3(0.200, 0.678, 0.922);
        vec3 southCol = vec3(0.839, 0.471, 0.188);
        vec3 aspectTint = northness >= 0.0 ? northCol : southCol;
        float dirWeight = abs(northness) * slopeWeight;
        float overlayStrength = uMood == 0 ? 0.78 : 0.62;
        col = mix(col, aspectTint * lightingMod, dirWeight * overlayStrength);
      } else if (uTerrainMode == 2) {
        // Hypsometry elevation bands overlay modulated by active climate atmosphere luminance
        vec3 hypsoLit = hypsometricRamp(vElevM) * lightingMod;
        float overlayStrength = uMood == 0 ? 0.78 : 0.56;
        col = mix(col, hypsoLit, overlayStrength);
      }
    }

    // Pass 3: Anti-aliased topographic contours: fine 100 m + bold 500 m
    float c100 = contourLine(vElevM, 100.0, 1.05);
    float c500 = contourLine(vElevM, 500.0, 1.75);
    col = mix(col, contourCol, c100 * c100Alpha);
    col = mix(col, contourCol, c500 * c500Alpha);

    // Non-occluding Rain-Snow Line (LPN) terrain contour isoline (REQ-LIVE-06)
    if (uSnowlineEnabled == 1) {
      if (vElevM < uSnowlineM) {
        vec3 lpnBelowTint = uLightTheme == 1
          ? vec3(0.93, 0.91, 0.88)
          : vec3(0.90, 0.89, 0.87);
        col = mix(col, col * lpnBelowTint, 0.20);
      }
      float fwElev = max(fwidth(vElevM), 0.15);
      float distPx = abs(vElevM - uSnowlineM) / fwElev;
      float isoEdge = 1.0 - smoothstep(1.1, 2.8, distPx);
      float isoCore = 1.0 - smoothstep(0.45, 1.55, distPx);
      vec3 cyanIso = vec3(0.220, 0.741, 0.973); // #38bdf8
      vec3 cyanCore = vec3(0.72, 0.94, 1.00);   // luminous cyan-white core
      col = mix(col, cyanIso, isoEdge * 0.92);
      col = mix(col, cyanCore, isoCore * 0.58);
    }

    // Opt-in cross-mountain synchronized Hover Iso-Elevation Contour (~1.5 px laser hairline, REQ-3D-12)
    if (uHoverElevM >= 0.0) {
      float fwHover = max(fwidth(vElevM), 0.15);
      float distHoverPx = abs(vElevM - uHoverElevM) / fwHover;
      float hoverHairline = 1.0 - smoothstep(0.55, 1.65, distHoverPx);
      float hoverCore = 1.0 - smoothstep(0.15, 0.85, distHoverPx);
      bool brightSurf = (uMood == 1 || uMood == 3) || (uMood == 0 && uLightTheme == 1);
      vec3 goldHair = brightSurf
        ? vec3(0.851, 0.467, 0.024)
        : vec3(0.984, 0.749, 0.141);
      vec3 goldCore = brightSurf
        ? vec3(0.961, 0.620, 0.043)
        : vec3(1.000, 0.925, 0.680);
      col = mix(col, goldHair, hoverHairline * 0.78);
      col = mix(col, goldCore, hoverCore * 0.35);
    }

    // Interactive 200 m Hypsometry band highlight (Explore Solo hover)
    if (uBandMin > -10000.0 && vElevM >= uBandMin && vElevM <= uBandMax) {
      col = mix(col, vec3(0.22, 0.76, 1.0), 0.45);
    }

    // Cohesive altitude-aware sRGB atmospheric perspective (REQ-REND-04):
    // valleys below 1500 m carry slightly richer aerial depth while high alpine summits stay crystal clear,
    // capped strictly so multi-diorama /compare-3d views and overlays remain vivid at 700-1100+ unit distance.
    if (uFogDensity > 0.00001) {
      float dist = length(cameraPosition - vWorldPos);
      float valleyWeight = 1.0 - smoothstep(1100.0, 2900.0, vElevM);
      float altFogScale = mix(0.76, 1.24, valleyWeight);
      float fd = dist * uFogDensity * 0.52 * altFogScale;
      float fogFactor = 1.0 - exp(-(fd * fd));
      float maxFog = (uTerrainMode == 1 || uTerrainMode == 2) ? 0.24 : 0.38;
      col = mix(col, linearToSrgb(uFogColor), clamp(fogFactor, 0.0, maxFog));
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createAlpineTerrainMaterial(params: {
  minElevM: number;
  maxElevM: number;
  terrainMode: number;
  mood?: AtmosphereMood;
  lightTheme: boolean;
  exag?: number;
  snowlineEnabled: boolean;
  snowlineM: number;
  snowpackActive?: boolean;
  snowpackCover?: number;
  snowpackBaseM?: number;
  heightmapTex?: THREE.DataTexture;
  reliefMapTex?: THREE.DataTexture;
  gridX?: number;
  gridZ?: number;
  widthXM?: number;
  depthZM?: number;
  heightTexMinM?: number;
  heightTexMaxM?: number;
  quality?: TerrainQualityUniforms;
}): THREE.ShaderMaterial {
  const mood = params.mood ?? 'carto_alpine';
  const palette = getMoodScenePalette(mood, params.lightTheme);
  const hasHeightTex = Boolean(params.heightmapTex && params.reliefMapTex);
  const gridX = Math.max(2, params.gridX ?? 257);
  const gridZ = Math.max(2, params.gridZ ?? 257);
  const widthXM = Math.max(1, params.widthXM ?? 10000);
  const depthZM = Math.max(1, params.depthZM ?? 10000);
  const qualityInt = params.quality?.qualityInt ?? 1;
  const bsplineMode = params.quality?.bsplineMode ?? 1;
  const shadowSteps = params.quality?.shadowSteps ?? 6;

  return new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uTerrainMode: { value: params.terrainMode },
      uMood: { value: atmosphereMoodToInt(mood) },
      uLightTheme: { value: params.lightTheme ? 1 : 0 },
      uExag: { value: params.exag ?? 1.0 },
      uSnowlineEnabled: { value: params.snowlineEnabled ? 1 : 0 },
      uSnowlineM: { value: params.snowlineM },
      uSnowpackActive: { value: params.snowpackActive ? 1.0 : 0.0 },
      uSnowpackCover: { value: params.snowpackCover ?? 1.0 },
      uSnowpackBaseM: { value: params.snowpackBaseM ?? 0.0 },
      uRainWetness: { value: 0.0 },
      uHoverElevM: { value: -1.0 },
      uMinElevM: { value: params.minElevM },
      uMaxElevM: { value: params.maxElevM },
      uBandMin: { value: -99999.0 },
      uBandMax: { value: -99999.0 },
      uFogColor: { value: new THREE.Color(palette.fogHex) },
      uFogDensity: { value: palette.fogDensity },
      uHeightmapTex: { value: params.heightmapTex ?? getFallbackHeightTex() },
      uReliefMapTex: { value: params.reliefMapTex ?? getFallbackReliefTex() },
      uHasHeightTex: { value: hasHeightTex ? 1 : 0 },
      uGridSize: { value: new THREE.Vector2(gridX, gridZ) },
      uCellSizeM: { value: new THREE.Vector2(widthXM / (gridX - 1), depthZM / (gridZ - 1)) },
      uDomainSizeM: { value: new THREE.Vector2(widthXM, depthZM) },
      uHeightTexMinM: { value: params.heightTexMinM ?? params.minElevM },
      uHeightTexMaxM: { value: params.heightTexMaxM ?? params.maxElevM },
      uQualityLevel: { value: qualityInt },
      uBsplineMode: { value: bsplineMode },
      uShadowSteps: { value: shadowSteps },
    },
    side: THREE.FrontSide,
  });
}

export function syncTerrainMaterialMood(
  mat: THREE.ShaderMaterial,
  mood: AtmosphereMood,
  lightTheme: boolean,
): void {
  const palette = getMoodScenePalette(mood, lightTheme);
  mat.uniforms.uMood.value = atmosphereMoodToInt(mood);
  mat.uniforms.uLightTheme.value = lightTheme ? 1 : 0;
  (mat.uniforms.uFogColor.value as THREE.Color).setHex(palette.fogHex);
  mat.uniforms.uFogDensity.value = palette.fogDensity;
}

export function syncTerrainQuality(
  mat: THREE.ShaderMaterial,
  profile: TerrainQualityUniforms,
): void {
  if (mat.uniforms.uQualityLevel) mat.uniforms.uQualityLevel.value = profile.qualityInt;
  if (mat.uniforms.uBsplineMode) mat.uniforms.uBsplineMode.value = profile.bsplineMode;
  if (mat.uniforms.uShadowSteps) mat.uniforms.uShadowSteps.value = profile.shadowSteps;
}

// ============================================================================
// Architectural Plinth Skirt Shader: Engraved 500 m / 1,000 m Altitude Strata
// & Opt-In Refined Hover Elevation Hairline (`REQ-3D-11`, `REQ-3D-12`)
// ============================================================================

const SKIRT_VERTEX_SHADER = /* glsl */ `
  attribute float aElevM;

  varying float vElevM;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vElevM = aElevM;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKIRT_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uBaseColor;
  uniform int uLightTheme;
  uniform int uMood;
  uniform float uStrataBaseM;    // 0.0 in Absolute Altitude; skiable_min_y_m in Base Aligned
  uniform float uHoverElevM;     // >= 0.0 highlights opt-in ~1.5 px golden hover hairline
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying float vElevM;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), clamped));
  }

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 keyDir = normalize(vec3(0.55, 0.45, 0.70));
    vec3 fillDir = normalize(vec3(-0.60, 0.35, -0.55));
    float keyDiff = max(dot(n, keyDir), 0.0);
    float fillDiff = max(dot(n, fillDir), 0.0);
    float sideShade = 0.68 + 0.30 * keyDiff + 0.12 * fillDiff;

    vec3 col = linearToSrgb(uBaseColor) * sideShade;

    // Laser-cut architectural model alternating 1,000 m tonal bands + subtle 500 m micro-step (REQ-3D-11)
    float relElev = vElevM - uStrataBaseM;
    float band1000 = mod(floor(relElev / 1000.0), 2.0);
    float band500 = mod(floor(relElev / 500.0), 2.0);

    bool brightPlinth = (uLightTheme == 1 && (uMood == 0 || uMood == 1));
    if (brightPlinth) {
      col *= mix(0.94, 1.03, band1000);
      col *= mix(0.985, 1.015, band500);
    } else {
      col *= mix(0.87, 1.14, band1000);
      col *= mix(0.975, 1.025, band500);
    }

    // Anti-aliased fwidth() engraved 500 m minor & 1,000 m major strata lines
    float fwElev = max(fwidth(relElev), 0.25);
    float d500 = abs(fract(relElev / 500.0 - 0.5) - 0.5) * 500.0 / fwElev;
    float d1000 = abs(fract(relElev / 1000.0 - 0.5) - 0.5) * 1000.0 / fwElev;
    float line500 = 1.0 - smoothstep(0.35, 1.35, d500);
    float line1000 = 1.0 - smoothstep(0.55, 1.95, d1000);

    vec3 strataCol = brightPlinth
      ? vec3(0.24, 0.30, 0.38)
      : (uMood == 4 ? vec3(0.36, 0.64, 0.94) : vec3(0.62, 0.76, 0.88));
    float minorAlpha = brightPlinth ? 0.24 : 0.20;
    float majorAlpha = brightPlinth ? 0.52 : 0.48;

    col = mix(col, strataCol, line500 * minorAlpha);
    col = mix(col, strataCol, line1000 * majorAlpha);

    // Opt-in synchronized ~1.5 px golden hover hairline intersecting the plinth skirt (REQ-3D-12)
    if (uHoverElevM >= 0.0) {
      float fwH = max(fwidth(vElevM), 0.20);
      float distH = abs(vElevM - uHoverElevM) / fwH;
      float hoverLine = 1.0 - smoothstep(0.45, 1.55, distH);
      vec3 hoverCol = brightPlinth
        ? vec3(0.851, 0.467, 0.024)
        : vec3(0.984, 0.749, 0.141);
      col = mix(col, hoverCol, hoverLine * 0.78);
    }

    // Cohesive sRGB atmospheric fog matching terrain shader
    if (uFogDensity > 0.00001) {
      float dist = length(cameraPosition - vWorldPos);
      float fd = dist * uFogDensity * 0.52;
      float fogFactor = 1.0 - exp(-(fd * fd));
      col = mix(col, linearToSrgb(uFogColor), clamp(fogFactor, 0.0, 0.38));
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createSkirtMaterial(params: {
  baseColorHex: number;
  mood?: AtmosphereMood;
  lightTheme: boolean;
  strataBaseM?: number;
}): THREE.ShaderMaterial {
  const mood = params.mood ?? 'carto_alpine';
  const palette = getMoodScenePalette(mood, params.lightTheme);
  return new THREE.ShaderMaterial({
    vertexShader: SKIRT_VERTEX_SHADER,
    fragmentShader: SKIRT_FRAGMENT_SHADER,
    uniforms: {
      uBaseColor: { value: new THREE.Color(params.baseColorHex) },
      uLightTheme: { value: params.lightTheme ? 1 : 0 },
      uMood: { value: atmosphereMoodToInt(mood) },
      uStrataBaseM: { value: params.strataBaseM ?? 0.0 },
      uHoverElevM: { value: -1.0 },
      uFogColor: { value: new THREE.Color(palette.fogHex) },
      uFogDensity: { value: palette.fogDensity },
    },
    side: THREE.FrontSide,
  });
}

export function syncSkirtMaterialMood(
  mat: THREE.ShaderMaterial,
  baseColorHex: number,
  mood: AtmosphereMood,
  lightTheme: boolean,
): void {
  const palette = getMoodScenePalette(mood, lightTheme);
  (mat.uniforms.uBaseColor.value as THREE.Color).setHex(baseColorHex);
  mat.uniforms.uMood.value = atmosphereMoodToInt(mood);
  mat.uniforms.uLightTheme.value = lightTheme ? 1 : 0;
  (mat.uniforms.uFogColor.value as THREE.Color).setHex(palette.fogHex);
  mat.uniforms.uFogDensity.value = palette.fogDensity;
}
