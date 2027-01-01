// Custom GLSL Matte Swiss Relief / Architectural Maquette Terrain Shader
// (`REQ-3D-05`, `REQ-MOOD-01..03`, `REQ-LIVE-06`, `REQ-VIS-02`, `REQ-REND-01..02`, `REQ-MAQ-01`).
// Eduard Imhof / Swisstopo / Apple Maps 3D matte aesthetic on top of our 60 FPS GPU geometry core:
// - Per-pixel Cubic B-Spline analytical normals (`uHeightmapTex`, NearestFilter 16-bit RG8)
//   eliminating close-up triangle faceting & Mach bands across all 4,158 live R2 packs
// - Precomputed `uReliefMapTex` (R = Sky AO, G = Curvature, B = Piste Mask, A = Smooth Slope)
// - Soft non-crushing Horizon Cast Relief Shadows raymarched in `uHeightmapTex`
// - 100% Matte Imhof wrap-diffuse lighting: warm ivory sunlight vs airy glacial blue-grey shadows,
//   ZERO specular glare, ZERO Fresnel rim sheen, ZERO noisy micro-bump / blotchy speckle!
// - Harmonious Swisstopo matte palettes driven by real `snowDepthCm` (`groundSnowMask`)
// - Exolune C1 hue-preserving Naka-Rushton `FilmCurve` + exact `linearToSrgb` altitude-aware fog
// - Non-exclusive analytical `aspect` / `hypsometry` Pass 2 overlays, crisp 100m/500m contours,
//   cyan LPN isoline, opt-in golden hover hairline, and 200m hypsometry band highlight.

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
        backgroundHex: lightTheme ? 0xd2e6f7 : 0x1d3b5c,
        fogHex: lightTheme ? 0xe0effc : 0x294d74,
        fogDensity: 0.00030,
        sunColorHex: 0xfffaf0,
        sunIntensity: 1.25,
        sunPos: [220, 360, 170],
        ambientHex: 0xdbeafe,
        ambientIntensity: 0.76,
        hemiSkyHex: 0x9bc7f6,
        hemiGroundHex: 0x3b4a5e,
      };
    case 'alpenglow':
      return {
        backgroundHex: lightTheme ? 0x302948 : 0x1a1c38,
        fogHex: lightTheme ? 0x433554 : 0x272346,
        fogDensity: 0.00095,
        sunColorHex: 0xffa67a,
        sunIntensity: 1.2,
        sunPos: [-320, 96, 200],
        ambientHex: 0x7274b0,
        ambientIntensity: 0.62,
        hemiSkyHex: 0xf8a77b,
        hemiGroundHex: 0x272e5c,
      };
    case 'storm_powder':
      return {
        backgroundHex: lightTheme ? 0x7b8a9c : 0x435163,
        fogHex: lightTheme ? 0x8a98aa : 0x526174,
        fogDensity: 0.00105,
        sunColorHex: 0xe2ecfa,
        sunIntensity: 0.78,
        sunPos: [80, 340, 100],
        ambientHex: 0xd5dee8,
        ambientIntensity: 0.94,
        hemiSkyHex: 0xe6edf5,
        hemiGroundHex: 0x404f61,
      };
    case 'night_ski':
      return {
        backgroundHex: 0x050a18,
        fogHex: 0x091329,
        fogDensity: 0.00092,
        sunColorHex: 0x93c5fd,
        sunIntensity: 0.80,
        sunPos: [180, 260, -240],
        ambientHex: 0x3f5e9c,
        ambientIntensity: 0.48,
        hemiSkyHex: 0x60a5fa,
        hemiGroundHex: 0x0b1226,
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
  uniform float uRainWetness;    // 0.0..1.0 strictly matte subtle tonal darkening below LPN (REQ-MAQ-01)
  uniform float uHoverElevM;     // >= 0.0 renders opt-in ~1.5 px laser hover contour (REQ-3D-12)
  uniform float uMinElevM;
  uniform float uMaxElevM;
  uniform float uBandMin;        // > -1e5 when hovering a 200 m hypsometry bar
  uniform float uBandMax;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  // GPU Heightmap & ReliefMap uniforms (REQ-REND-01..02, REQ-PERF-01)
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

  // Exact IEC 61966-2-1 inverse recovering true sRGB hex values from Three.js linear THREE.Color uniforms
  vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), clamped));
  }

  // Gentle C1 hue-preserving Naka-Rushton highlight shoulder (DisplayResponse.hlsli):
  // keeps matte porcelain snow bright and finely sculpted without ever clipping flat white.
  vec3 filmCurve(vec3 c) {
    vec3 pos = max(c, vec3(0.0));
    float peak = max(pos.r, max(pos.g, pos.b));
    if (peak <= 0.76) {
      return pos;
    }
    float x = peak - 0.76;
    float mapped = 0.76 + (0.24 * x) / (0.26 + x);
    return pos * (mapped / peak);
  }

  // Single smooth 2D Simplex function used ONLY for gentle macro organic contour feathering
  // on the ground snowline edge and timberline edge (ZERO high-frequency grain or blotches!).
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

  float sn01(vec2 p) {
    return 0.5 + 0.5 * snoise(p);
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

  // Per-pixel Cubic B-Spline analytical height & metric gradient (REQ-REND-01):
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

  // Soft Horizon Cast Relief Shadows raymarched exponentially in uHeightmapTex (REQ-REND-02):
  // keeps shadows airy, sculptural, and readable (never crushing valleys to black).
  float computeHorizonShadow(vec2 gCoord, float startElevM, vec3 sunDirWorld, float strength) {
    if (uHasHeightTex == 0 || uShadowSteps <= 0 || strength <= 0.001) {
      return 1.0;
    }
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
    float sunSlopeMPerM = sunLocal.y / (horizLen * max(uExag, 0.5));
    float cellAvgM = 0.5 * (uCellSizeM.x + uCellSizeM.y);
    float maxDistM = min(max(uDomainSizeM.x, uDomainSizeM.y) * 0.34, 6200.0);
    float originElevM = startElevM + max(cellAvgM * 0.10, 3.0);
    float invSteps = 1.0 / float(uShadowSteps);
    float occ = 0.0;

    for (int s = 1; s <= 10; s++) {
      if (s > uShadowSteps) break;
      float frac = float(s) * invSteps;
      float distM = cellAvgM * 1.2 + pow(frac, 1.85) * maxDistM;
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
      // Generous soft penumbra for clean Swisstopo airbrushed relief shadows
      float penumbraM = max(28.0, distM * 0.11);
      float hit = smoothstep(-penumbraM * 0.40, penumbraM, hSampleM - rayElevM);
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
    vec3 cLow = vec3(0.24, 0.39, 0.32);     // Valley sage (< 1200m)
    vec3 cMid = vec3(0.42, 0.52, 0.42);     // Subalpine (1700m)
    vec3 cRock = vec3(0.58, 0.61, 0.66);    // Alpine limestone (2400m)
    vec3 cSnow = vec3(0.89, 0.93, 0.97);    // High alpine snow (3000m)
    vec3 cGlac = vec3(0.77, 0.90, 0.98);    // Glacier (> 3500m)
    if (e < 1700.0) return mix(cLow, cMid, clamp((e - 1000.0) / 700.0, 0.0, 1.0));
    if (e < 2400.0) return mix(cMid, cRock, (e - 1700.0) / 700.0);
    if (e < 3100.0) return mix(cRock, cSnow, (e - 2400.0) / 700.0);
    return mix(cSnow, cGlac, clamp((e - 3100.0) / 700.0, 0.0, 1.0));
  }

  // Smooth, clean Real Ground Snowpack coverage mask in [0, 1], decoupled from precipitation LPN
  // (REQ-LIVE-06, REQ-MAQ-01): gentle macro undulation on transition edge + concave gully fill,
  // zero noisy speckles!
  float computeGroundSnowMask(
    float elevM,
    float macroUndul,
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
    float snowEdgeM = (macroUndul - 0.5) * 145.0;
    float aspectBiasM = northness * 75.0 * smoothstep(0.05, 0.35, slopeFactor);
    float curvBiasM = -curvature * 95.0;
    float elevSnow = smoothstep(
      uSnowpackBaseM - 140.0 + snowEdgeM - aspectBiasM - curvBiasM,
      uSnowpackBaseM + 150.0 + snowEdgeM - aspectBiasM - curvBiasM,
      elevM
    );
    // Smooth architectural thinning for shallow snowpacks (e.g. 15 cm) -> full blanket at >= 50 cm
    float thinBlend = mix(
      smoothstep(0.18, 0.84, macroUndul - curvature * 0.22) * (0.42 + 0.58 * cover),
      1.0,
      smoothstep(0.45, 0.88, cover)
    );
    return clamp(elevSnow * thinBlend, 0.0, 1.0);
  }

  void main() {
    // Continuous grid coordinates aligned with PlaneGeometry rotated -PI/2 around X (row 0 = North)
    vec2 gCoord = vec2(
      vUv.x * max(uGridSize.x - 1.0, 1.0),
      (1.0 - vUv.y) * max(uGridSize.y - 1.0, 1.0)
    );

    // Per-pixel smooth topographic normals from uHeightmapTex (REQ-REND-01)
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
        // Eco smooth 12-tap Hermite-interpolated 4-corner central-diff gradient (REQ-MAQ-01):
        // continuous across every 1x1 texel cell boundary -> zero square facets on Mobile Eco!
        vec2 i0 = floor(gCoord);
        vec2 f = gCoord - i0;
        vec2 s = f * f * (3.0 - 2.0 * f);

        float h0m = sampleHeightTexelM(i0.x,       i0.y - 1.0);
        float h1m = sampleHeightTexelM(i0.x + 1.0, i0.y - 1.0);

        float hm0 = sampleHeightTexelM(i0.x - 1.0, i0.y);
        float h00 = sampleHeightTexelM(i0.x,       i0.y);
        float h10 = sampleHeightTexelM(i0.x + 1.0, i0.y);
        float h20 = sampleHeightTexelM(i0.x + 2.0, i0.y);

        float hm1 = sampleHeightTexelM(i0.x - 1.0, i0.y + 1.0);
        float h01 = sampleHeightTexelM(i0.x,       i0.y + 1.0);
        float h11 = sampleHeightTexelM(i0.x + 1.0, i0.y + 1.0);
        float h21 = sampleHeightTexelM(i0.x + 2.0, i0.y + 1.0);

        float h02 = sampleHeightTexelM(i0.x,       i0.y + 2.0);
        float h12 = sampleHeightTexelM(i0.x + 1.0, i0.y + 2.0);

        float gx00 = h10 - hm0;
        float gx10 = h20 - h00;
        float gx01 = h11 - hm1;
        float gx11 = h21 - h01;

        float gz00 = h01 - h0m;
        float gz10 = h11 - h1m;
        float gz01 = h02 - h00;
        float gz11 = h12 - h10;

        float dhdx = mix(mix(gx00, gx10, s.x), mix(gx01, gx11, s.x), s.y) / max(2.0 * uCellSizeM.x, 0.1);
        float dhdz = mix(mix(gz00, gz10, s.x), mix(gz01, gz11, s.x), s.y) / max(2.0 * uCellSizeM.y, 0.1);
        hSmoothM = mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);

        nTrueLocal = normalize(vec3(-dhdx, 1.0, -dhdz));
        vec3 nExagLocal = normalize(vec3(-dhdx * uExag, 1.0, -dhdz * uExag));
        nWorld = normalize(
          vWorldBasisX * nExagLocal.x +
          vec3(0.0, nExagLocal.y, 0.0) +
          vWorldBasisZ * nExagLocal.z
        );
      }
    }

    // Sample precomputed ReliefMap (R=skyAO, G=curvature, B=pisteMask, A=smoothSlope)
    float skyAO = 1.0;
    float curvature = 0.0;
    float pisteMask = 0.0;
    if (uHasHeightTex == 1) {
      vec4 relief = texture2D(uReliefMapTex, (gCoord + 0.5) / uGridSize);
      skyAO = mix(0.56, 1.0, relief.r);
      curvature = clamp((relief.g - 0.5) * 2.0, -1.0, 1.0);
      pisteMask = relief.b;
    }

    float slopeDeg = degrees(acos(clamp(nTrueLocal.y, 0.0, 1.0)));
    float trueSlopeFactor = clamp(1.0 - nTrueLocal.y, 0.0, 1.0);
    float elevSpan = max(uMaxElevM - uMinElevM, 1.0);
    float tElev = clamp((vElevM - uMinElevM) / elevSpan, 0.0, 1.0);

    // Single broad macro undulation ONLY for soft snowline & timberline boundaries (zero grain!)
    float macroUndul = sn01(vLocalPosM.xz * (1.0 / 950.0));

    vec3 col;
    float c100Alpha = uLightTheme == 1 ? 0.22 : 0.14;
    float c500Alpha = uLightTheme == 1 ? 0.45 : 0.34;
    vec3 contourCol = uLightTheme == 1 ? vec3(0.34, 0.40, 0.46) : vec3(0.68, 0.78, 0.88);

    // Pass 1: 100% Matte Velvet Swisstopo / Eduard Imhof Surface & Lighting (REQ-MAQ-01)
    if (uMood == 0) {
      // Carto Alpine: Pure Swiss Topo Relief (Dark Alpine or Topo Paper Light)
      vec3 sunDir = normalize(vec3(0.55, 0.72, 0.42));
      vec3 fillDir = normalize(vec3(-0.45, 0.55, -0.55));
      float wrapDiff = clamp((dot(nWorld, sunDir) + 0.22) / 1.22, 0.0, 1.0);
      float fill = max(dot(nWorld, fillDir), 0.0);
      float sunVis = (wrapDiff > 0.08) ? computeHorizonShadow(gCoord, hSmoothM, sunDir, 0.26) : 1.0;
      float shade = (0.42 + 0.14 * fill) * mix(0.78, 1.0, skyAO) + 0.52 * wrapDiff * sunVis;

      vec3 baseColor;
      if (uLightTheme == 1) {
        vec3 valley = vec3(0.83, 0.86, 0.83);
        vec3 ridge = vec3(0.95, 0.96, 0.97);
        vec3 cliff = vec3(0.60, 0.62, 0.66);
        baseColor = mix(valley, ridge, smoothstep(0.0, 0.85, tElev));
        baseColor = mix(baseColor, cliff, smoothstep(0.28, 0.60, trueSlopeFactor) * 0.55);
        baseColor *= 1.0 + curvature * 0.04;
        if (uSnowpackActive > 0.5) {
          float gsm = computeGroundSnowMask(vElevM, macroUndul, -nTrueLocal.z, trueSlopeFactor, curvature);
          vec3 bareCarto = mix(vec3(0.67, 0.74, 0.64), vec3(0.71, 0.72, 0.73), smoothstep(0.25, 0.85, tElev));
          vec3 snowCarto = vec3(0.96, 0.97, 0.99);
          baseColor = mix(mix(baseColor, bareCarto, 0.48), mix(baseColor, snowCarto, 0.52), gsm);
        }
      } else {
        vec3 valley = vec3(0.16, 0.21, 0.27);
        vec3 midSlope = vec3(0.28, 0.35, 0.43);
        vec3 highSnow = vec3(0.58, 0.66, 0.75);
        vec3 rockCliff = vec3(0.22, 0.25, 0.30);
        baseColor = mix(valley, midSlope, smoothstep(0.0, 0.55, tElev));
        baseColor = mix(baseColor, highSnow, smoothstep(0.45, 0.98, tElev));
        baseColor = mix(baseColor, rockCliff, smoothstep(0.28, 0.60, trueSlopeFactor) * 0.55);
        baseColor *= 1.0 + curvature * 0.055;
        if (uSnowpackActive > 0.5) {
          float gsm = computeGroundSnowMask(vElevM, macroUndul, -nTrueLocal.z, trueSlopeFactor, curvature);
          vec3 bareCarto = mix(vec3(0.22, 0.30, 0.23), vec3(0.35, 0.36, 0.37), smoothstep(0.25, 0.85, tElev));
          vec3 snowCarto = vec3(0.75, 0.82, 0.90);
          baseColor = mix(mix(baseColor, bareCarto, 0.52), mix(baseColor, snowCarto, 0.48), gsm);
        }
      }

      col = baseColor * shade;
    } else {
      // Smooth Architectural Maquette Biome Masks (strictly geometry, curvature & macro undulation — ZERO speckles!)
      float ridgeRockBoost = clamp(curvature, 0.0, 1.0) * 4.0;
      float rockMask = smoothstep(36.5, 44.5, slopeDeg + ridgeRockBoost);
      float screeBias = clamp(-curvature, 0.0, 1.0) * 3.5;
      float screeMask = smoothstep(32.0, 38.5, slopeDeg + screeBias) * (1.0 - rockMask);

      // Adaptive timberline cleanly carved around ski pistes (pisteMask) to anchor flocked forest cushions
      float baseTimberline = 2050.0;
      if (uMaxElevM < 2050.0) {
        baseTimberline = uMinElevM + elevSpan * 0.58;
      } else if (uMinElevM > 2050.0) {
        baseTimberline = uMinElevM + elevSpan * 0.42;
      }
      float timberlineM = baseTimberline + (macroUndul - 0.5) * 190.0 - clamp(curvature, 0.0, 1.0) * 60.0;
      float belowTimber = 1.0 - smoothstep(timberlineM - 150.0, timberlineM + 110.0, vElevM);
      float forestSlopeOk = 1.0 - smoothstep(28.0, 35.0, slopeDeg);
      float pisteClearing = 1.0 - smoothstep(0.16, 0.52, pisteMask);
      float woodlandBaseMask = belowTimber * forestSlopeOk * (1.0 - rockMask) * pisteClearing;

      // Real Ground Snowpack coverage mask (strictly independent of precipitation LPN!)
      float groundSnowMask = computeGroundSnowMask(
        vElevM,
        macroUndul,
        -nTrueLocal.z,
        trueSlopeFactor,
        curvature
      );

      // 1. Velvety Matte Porcelain Snow (#f1f5f9) with clean groomed ski-run finish
      vec3 snowPorcelain = vec3(0.945, 0.961, 0.976);
      vec3 snowGlacial = vec3(0.902, 0.941, 0.976);
      vec3 snowAlbedo = mix(snowPorcelain, snowGlacial, smoothstep(0.66, 1.0, tElev) * 0.36);
      float groomedSmooth = smoothstep(0.20, 0.68, pisteMask) * groundSnowMask * (1.0 - rockMask);
      snowAlbedo = mix(snowAlbedo, vec3(0.975, 0.986, 0.996), groomedSmooth * 0.30);

      // 2. Harmonious Muted Swisstopo Summer Ground (sage valley -> pale olive/sand -> light limestone)
      vec3 valleySage = vec3(0.435, 0.541, 0.431);     // #6f8a6e
      vec3 subalpineOlive = vec3(0.663, 0.655, 0.557); // #a9a78e
      vec3 highLimestone = vec3(0.722, 0.745, 0.776);  // #b8bec6
      float midMeadowT = smoothstep(timberlineM - 420.0, timberlineM + 140.0, vElevM);
      float highMineralT = smoothstep(timberlineM + 120.0, timberlineM + 720.0, vElevM);
      vec3 bareGroundAlbedo = mix(valleySage, subalpineOlive, midMeadowT);
      bareGroundAlbedo = mix(bareGroundAlbedo, highLimestone, highMineralT);
      // Subtle matte summer glacier/neve accent strictly on high North faces (> 3150 m)
      float summerGlacier = smoothstep(3140.0, 3520.0, vElevM) * smoothstep(-0.05, 0.55, -nTrueLocal.z) * (1.0 - rockMask);
      bareGroundAlbedo = mix(bareGroundAlbedo, vec3(0.84, 0.90, 0.95), summerGlacier * 0.55);

      // Subtle slightly deeper matte pine-sage woodland base anchoring flocked 3D canopy cushions
      vec3 woodlandSage = vec3(0.325, 0.435, 0.345); // #536f58
      vec3 woodlandSnow = mix(vec3(0.44, 0.53, 0.50), snowPorcelain, 0.56);
      vec3 groundNoForest = mix(bareGroundAlbedo, snowAlbedo, groundSnowMask);
      vec3 woodlandGround = mix(woodlandSage, woodlandSnow, groundSnowMask);

      // 3. Smooth Matte Swiss Topo Slate-Grey / Pale Limestone Cliffs (ZERO blotchy stripes!)
      // Shaped purely by B-Spline geometry, topographic curvature & Sky AO.
      vec3 rockShadowTone = vec3(0.47, 0.52, 0.58); // soft slate-grey
      vec3 rockSunTone = vec3(0.61, 0.65, 0.70);    // pale limestone #9ca6b3
      vec3 rockAlbedo = mix(rockShadowTone, rockSunTone, smoothstep(-0.45, 0.45, curvature));
      // Subtle matte snow dusting resting only on gentler rock ledges when snowpack is deep
      float rockSnowHold = (1.0 - smoothstep(40.0, 54.0, slopeDeg)) * groundSnowMask;
      rockAlbedo = mix(rockAlbedo, snowPorcelain, rockSnowHold * 0.28);

      // Compose clean matte maquette albedo
      vec3 screeAlbedo = mix(groundNoForest, rockAlbedo, 0.55);
      vec3 albedo = mix(groundNoForest, woodlandGround, woodlandBaseMask * 0.65);
      albedo = mix(albedo, screeAlbedo, screeMask * 0.68);
      albedo = mix(albedo, rockAlbedo, rockMask);

      // Strictly matte subtle tonal dampening below LPN during rainfall (ZERO specular!)
      float rainWetBand = (uSnowlineEnabled == 1 && uRainWetness > 0.01)
        ? (1.0 - smoothstep(uSnowlineM - 75.0, uSnowlineM + 35.0, vElevM)) * clamp(uRainWetness, 0.0, 1.0)
        : 0.0;
      if (rainWetBand > 0.005) {
        albedo *= 1.0 - rainWetBand * 0.11 * (1.0 - groundSnowMask * 0.65);
      }

      // Subtle architectural curvature crispness (ridges lift +3.5%, couloirs tuck -3.5%)
      albedo *= 1.0 + curvature * 0.035;

      // Imhof 100% Matte Wrap-Diffuse Illumination (NO specular, NO Fresnel rim!)
      if (uMood == 1) {
        // BLUEBIRD SNOW / WINTER AVG: Eduard Imhof warm ivory sun vs airy glacial blue-grey shadow
        vec3 sunDir = normalize(vec3(0.54, 0.74, 0.40));
        vec3 fillDir = normalize(vec3(-0.48, 0.58, -0.50));
        float ndl = dot(nWorld, sunDir);
        float wrapDiff = clamp((ndl + 0.28) / 1.28, 0.0, 1.0);
        float fill = max(dot(nWorld, fillDir), 0.0);
        float sunVis = (ndl > -0.05) ? computeHorizonShadow(gCoord, hSmoothM, sunDir, 0.52) : 0.0;

        vec3 warmIvorySun = vec3(1.06, 1.03, 0.96);
        vec3 glacialShadow = vec3(0.56, 0.69, 0.85) * mix(0.68, 1.0, skyAO);
        vec3 lighting = glacialShadow * (0.45 + 0.14 * fill) + warmIvorySun * (0.80 * wrapDiff * sunVis);

        col = albedo * lighting;
        c100Alpha = 0.075;
        c500Alpha = 0.19;
        contourCol = vec3(0.38, 0.49, 0.62);
      } else if (uMood == 2) {
        // ALPENGLOW: soft matte peach-coral raking light vs gentle lavender-cobalt shadows
        vec3 sunDir = normalize(vec3(-0.82, 0.26, 0.51));
        vec3 skyDir = normalize(vec3(0.35, 0.75, -0.45));
        float ndl = dot(nWorld, sunDir);
        float wrapDiff = clamp((ndl + 0.24) / 1.24, 0.0, 1.0);
        float skyFill = max(dot(nWorld, skyDir), 0.0);
        float sunVis = (ndl > -0.05) ? computeHorizonShadow(gCoord, hSmoothM, sunDir, 0.62) : 0.0;
        float ridgeLift = 0.68 + 0.48 * smoothstep(0.20, 0.95, tElev);

        vec3 roseGoldSun = mix(vec3(1.00, 0.62, 0.52), vec3(1.04, 0.82, 0.64), smoothstep(0.15, 0.85, wrapDiff));
        vec3 lavenderShadow = vec3(0.36, 0.40, 0.62) * mix(0.70, 1.0, skyAO);
        vec3 lighting = lavenderShadow * (0.56 + 0.18 * skyFill) + roseGoldSun * (0.90 * wrapDiff * ridgeLift * sunVis);

        col = albedo * lighting;
        c100Alpha = 0.065;
        c500Alpha = 0.16;
        contourCol = vec3(0.84, 0.68, 0.66);
      } else if (uMood == 3) {
        // STORM POWDER: calm luminous matte silver-slate overcast with crisp Sky AO modeling
        vec3 sunDir = normalize(vec3(0.25, 0.90, 0.30));
        vec3 sideDir = normalize(vec3(-0.62, 0.48, 0.55));
        float wrapDiff = clamp((dot(nWorld, sunDir) + 0.35) / 1.35, 0.0, 1.0);
        float side = max(dot(nWorld, sideDir), 0.0);

        float shade = (0.68 + 0.24 * wrapDiff + 0.12 * side + 0.06 * (tElev - 0.5)) * mix(0.76, 1.04, skyAO);
        vec3 overcastTint = mix(vec3(0.76, 0.82, 0.89), vec3(0.92, 0.95, 0.99), wrapDiff);

        col = albedo * overcastTint * shade;
        c100Alpha = 0.085;
        c500Alpha = 0.20;
        contourCol = vec3(0.36, 0.45, 0.56);
      } else {
        // NIGHT SKI: sleek deep matte alpine indigo maquette (glowing runs & village lights take center stage)
        vec3 moonDir = normalize(vec3(0.45, 0.65, -0.60));
        vec3 skyDir = normalize(vec3(-0.30, 0.80, 0.40));
        float ndl = dot(nWorld, moonDir);
        float wrapDiff = clamp((ndl + 0.26) / 1.26, 0.0, 1.0);
        float skyFill = max(dot(nWorld, skyDir), 0.0);
        float moonVis = (ndl > -0.05) ? computeHorizonShadow(gCoord, hSmoothM, moonDir, 0.36) : 0.0;

        vec3 indigoAmbient = vec3(0.055, 0.095, 0.215) * mix(0.74, 1.0, skyAO);
        vec3 moonSilver = vec3(0.28, 0.43, 0.68);
        vec3 lighting = indigoAmbient * (0.68 + 0.32 * skyFill) + moonSilver * (0.66 * wrapDiff * moonVis);

        col = albedo * lighting;
        c100Alpha = 0.14;
        c500Alpha = 0.32;
        contourCol = vec3(0.40, 0.74, 0.98);
      }

      col = filmCurve(col);
    }

    // Pass 2: Non-exclusive analytical terrain overlays composited over Pass 1 matte relief (REQ-VIS-02)
    if (uTerrainMode == 1 || uTerrainMode == 2) {
      float baseLum = clamp(dot(col, vec3(0.299, 0.587, 0.114)), 0.08, 1.35);
      float lightingMod = uMood == 4
        ? clamp(0.24 + baseLum * 1.15, 0.18, 0.92)
        : (uMood == 0
          ? (uLightTheme == 1 ? clamp(0.45 + baseLum * 0.72, 0.35, 1.12) : clamp(0.38 + baseLum * 1.28, 0.28, 1.18))
          : clamp(0.34 + baseLum * 0.90, 0.24, 1.20));

      if (uTerrainMode == 1) {
        vec2 horiz = nTrueLocal.xz;
        float hLen = length(horiz);
        float northness = hLen > 0.04 ? (-horiz.y / hLen) : 0.0;
        float slopeWeight = smoothstep(0.04, 0.28, trueSlopeFactor);
        vec3 northCol = vec3(0.200, 0.678, 0.922);
        vec3 southCol = vec3(0.839, 0.471, 0.188);
        vec3 aspectTint = northness >= 0.0 ? northCol : southCol;
        float dirWeight = abs(northness) * slopeWeight;
        float overlayStrength = uMood == 0 ? 0.78 : 0.60;
        col = mix(col, aspectTint * lightingMod, dirWeight * overlayStrength);
      } else if (uTerrainMode == 2) {
        vec3 hypsoLit = hypsometricRamp(vElevM) * lightingMod;
        float overlayStrength = uMood == 0 ? 0.78 : 0.56;
        col = mix(col, hypsoLit, overlayStrength);
      }
    }

    // Pass 3: Anti-aliased Swiss topographic contours: fine 100 m + bold 500 m
    float c100 = contourLine(vElevM, 100.0, 1.05);
    float c500 = contourLine(vElevM, 500.0, 1.75);
    col = mix(col, contourCol, c100 * c100Alpha);
    col = mix(col, contourCol, c500 * c500Alpha);

    // Non-occluding Rain-Snow Line (LPN) terrain contour isoline (REQ-LIVE-06)
    if (uSnowlineEnabled == 1) {
      if (vElevM < uSnowlineM) {
        vec3 lpnBelowTint = uLightTheme == 1
          ? vec3(0.94, 0.92, 0.90)
          : vec3(0.91, 0.90, 0.88);
        col = mix(col, col * lpnBelowTint, 0.18);
      }
      float fwElev = max(fwidth(vElevM), 0.15);
      float distPx = abs(vElevM - uSnowlineM) / fwElev;
      float isoEdge = 1.0 - smoothstep(1.1, 2.8, distPx);
      float isoCore = 1.0 - smoothstep(0.45, 1.55, distPx);
      vec3 cyanIso = vec3(0.220, 0.741, 0.973); // #38bdf8
      vec3 cyanCore = vec3(0.72, 0.94, 1.00);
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

    // Cohesive altitude-aware sRGB atmospheric perspective (zero linear blackout!)
    if (uFogDensity > 0.00001) {
      float dist = length(cameraPosition - vWorldPos);
      float valleyWeight = 1.0 - smoothstep(1100.0, 2900.0, vElevM);
      float altFogScale = mix(0.76, 1.24, valleyWeight);
      float fd = dist * uFogDensity * 0.52 * altFogScale;
      float fogFactor = 1.0 - exp(-(fd * fd));
      float maxFog = (uTerrainMode == 1 || uTerrainMode == 2) ? 0.24 : 0.36;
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
      col = mix(col, linearToSrgb(uFogColor), clamp(fogFactor, 0.0, 0.36));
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
