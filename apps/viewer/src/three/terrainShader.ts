// Custom GLSL Alpine Cartography & Atmospheric Terrain Shader (`REQ-3D-05`, `REQ-MOOD-01..03`, `REQ-LIVE-06`).
// Pure 100% GPU procedural GLSL (zero external textures):
// - Metric-invariant 3-octave FBM micro-snow grain, alpine specular & ridge rim lighting
// - Exag-invariant true-slope granite/slate cliffs & scree (> 36°-40°)
// - Stylized evergreen forest belt below timberline
// - Decoupled Real Ground Snowpack (`uSnowpackActive`, `uSnowpackCover`, `uSnowpackBaseM`) driven by live `snowDepthCm`
//   (0 cm -> bare alpine meadows/rock; 15 cm -> light patchy snow; 60+ cm -> deep snowpack blanket)
// - Non-occluding, razor-sharp fwidth()-antialiased cyan (#38bdf8) Rain-Snow Line (LPN) terrain contour isoline
// - 5 atmosphere moods (`carto_alpine`, `bluebird_snow`, `alpenglow`, `storm_powder`, `night_ski`)
//   coexisting cleanly with analytical `aspect` and `hypsometry` modes
// - Anti-aliased fwidth() 100 m & 500 m contour lines, 200 m hypsometry highlight, and cohesive exponential fog.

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
  varying vec3 vWorldNormal;
  varying vec3 vLocalNormal;
  varying vec3 vLocalPosM;
  varying vec3 vWorldPos;

  void main() {
    vElevM = aElevM;
    vLocalNormal = normalize(normal);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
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
  uniform float uHoverElevM;     // >= 0.0 renders opt-in ~1.5 px laser hover contour (REQ-3D-12)
  uniform float uMinElevM;
  uniform float uMaxElevM;
  uniform float uBandMin;        // > -1e5 when hovering a 200 m hypsometry bar
  uniform float uBandMax;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying float vElevM;
  varying vec3 vWorldNormal;
  varying vec3 vLocalNormal;
  varying vec3 vLocalPosM;
  varying vec3 vWorldPos;

  // Three.js ColorManagement uploads THREE.Color uniforms in linear space while this custom
  // shader outputs sRGB directly: exact IEC 61966-2-1 inverse recovers true hex sRGB values.
  vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), clamped));
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm3(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 3; i++) {
      v += a * noise2D(p);
      p = rot * p * 2.07 + vec2(17.3, 9.2);
      a *= 0.5;
    }
    return v;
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

  // Real Ground Snowpack coverage mask in [0, 1], completely decoupled from precipitation LPN (REQ-LIVE-06).
  float computeGroundSnowMask(
    float elevM,
    float macroN,
    float midN,
    float fineN,
    float northness,
    float slopeFactor
  ) {
    if (uSnowpackActive < 0.5) {
      return 1.0;
    }
    float cover = clamp(uSnowpackCover, 0.0, 1.0);
    if (cover <= 0.001) {
      return 0.0;
    }
    float snowNoise = (macroN - 0.5) * 180.0 + (midN - 0.5) * 70.0;
    // North-facing slopes (-Z) hold snowpack slightly lower than sun-exposed South faces (+Z)
    float aspectBiasM = northness * 85.0 * smoothstep(0.05, 0.35, slopeFactor);
    float elevSnow = smoothstep(
      uSnowpackBaseM - 130.0 + snowNoise - aspectBiasM,
      uSnowpackBaseM + 150.0 + snowNoise - aspectBiasM,
      elevM
    );
    // Light snow (e.g. 15 cm -> cover ~0.25) renders as realistic patchy drifts;
    // deep snow (>= 50-60 cm -> cover >= 0.85) forms a continuous snowpack blanket.
    float patchNoise = clamp(macroN * 0.55 + midN * 0.35 + fineN * 0.10, 0.0, 1.0);
    float threshold = mix(0.82, 0.08, smoothstep(0.0, 0.85, cover));
    float patchMask = smoothstep(threshold - 0.14, threshold + 0.14, patchNoise);
    float depthFill = mix(patchMask * (0.35 + 0.65 * cover), 1.0, smoothstep(0.55, 0.92, cover));
    return clamp(elevSnow * depthFill, 0.0, 1.0);
  }

  void main() {
    vec3 nWorld = normalize(vWorldNormal);
    vec3 nLocal = normalize(vLocalNormal);
    // Recover exact exag-invariant true topographic normal:
    // Exaggerated normal ~ (-exag * dY/dX, 1, -exag * dY/dZ), so multiplying Y by uExag restores (-dY/dX, 1, -dY/dZ).
    vec3 nTrueLocal = normalize(vec3(nLocal.x, nLocal.y * max(uExag, 0.01), nLocal.z));
    float slopeDeg = degrees(acos(clamp(nTrueLocal.y, 0.0, 1.0)));
    float trueSlopeFactor = clamp(1.0 - nTrueLocal.y, 0.0, 1.0);

    float elevSpan = max(uMaxElevM - uMinElevM, 1.0);
    float tElev = clamp((vElevM - uMinElevM) / elevSpan, 0.0, 1.0);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    vec3 col;
    float c100Alpha = uLightTheme == 1 ? 0.22 : 0.14;
    float c500Alpha = uLightTheme == 1 ? 0.45 : 0.34;
    vec3 contourCol = uLightTheme == 1 ? vec3(0.34, 0.40, 0.46) : vec3(0.68, 0.78, 0.88);

    // Pass 1: Full base surface & lighting strictly driven by uMood (REQ-VIS-02)
    // Analytical overlays (uTerrainMode == 1 aspect, 2 hypsometry) composite cleanly in Pass 2
    // without wiping out climate lighting, day/twilight/night atmosphere, or real ground snowpack!
    if (uMood == 0) {
      // Default Carto Alpine (Crisp Swiss Topo Relief)
      vec3 sunDir = normalize(vec3(0.55, 0.72, 0.42));
      vec3 fillDir = normalize(vec3(-0.45, 0.55, -0.55));
      float diff = max(dot(nWorld, sunDir), 0.0);
      float fill = max(dot(nWorld, fillDir), 0.0);
      float shade = 0.42 + 0.52 * diff + 0.14 * fill;

      vec3 baseColor;
      if (uLightTheme == 1) {
        vec3 valley = vec3(0.82, 0.85, 0.82);
        vec3 ridge = vec3(0.95, 0.96, 0.97);
        vec3 cliff = vec3(0.58, 0.60, 0.63);
        baseColor = mix(valley, ridge, smoothstep(0.0, 0.85, tElev));
        baseColor = mix(baseColor, cliff, smoothstep(0.26, 0.58, trueSlopeFactor) * 0.55);
        if (uSnowpackActive > 0.5) {
          float macroN = fbm3(vLocalPosM.xz * 0.0022);
          float midN = fbm3(vLocalPosM.xz * 0.012);
          float gsm = computeGroundSnowMask(vElevM, macroN, midN, 0.5, -nTrueLocal.z, trueSlopeFactor);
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
        baseColor = mix(baseColor, rockCliff, smoothstep(0.28, 0.60, trueSlopeFactor) * 0.55);
        if (uSnowpackActive > 0.5) {
          float macroN = fbm3(vLocalPosM.xz * 0.0022);
          float midN = fbm3(vLocalPosM.xz * 0.012);
          float gsm = computeGroundSnowMask(vElevM, macroN, midN, 0.5, -nTrueLocal.z, trueSlopeFactor);
          vec3 bareCarto = mix(vec3(0.19, 0.27, 0.19), vec3(0.32, 0.31, 0.28), smoothstep(0.25, 0.85, tElev));
          vec3 snowCarto = vec3(0.74, 0.82, 0.90);
          baseColor = mix(mix(baseColor, bareCarto, 0.58), mix(baseColor, snowCarto, 0.48), gsm);
        }
      }

      col = baseColor * shade;
    } else {
      // Procedural Alpine Snow, Bare Meadows, Granite Cliffs & Evergreen Forest Belt for the 4 Atmospheric Moods
      vec2 posXZ = vLocalPosM.xz;
      float fwM = length(fwidth(posXZ));
      float midFade = 1.0 - smoothstep(45.0, 220.0, fwM);
      float fineFade = 1.0 - smoothstep(12.0, 75.0, fwM);

      float macroN = fbm3(posXZ * 0.0022);
      float midN = mix(0.5, fbm3(posXZ * 0.012), midFade);
      float fineN = mix(0.5, noise2D(posXZ * 0.055), fineFade);
      float grainN = mix(0.5, noise2D(posXZ * 0.16), fineFade);

      // Subtle metric-scale procedural normal perturbation (wind-blown snow sastrugi & craggy rock)
      float eps = 14.0;
      float nC = fbm3(posXZ * 0.018);
      float nX = fbm3((posXZ + vec2(eps, 0.0)) * 0.018);
      float nZ = fbm3((posXZ + vec2(0.0, eps)) * 0.018);
      vec2 microGrad = vec2(nX - nC, nZ - nC) * midFade;

      // Exag-invariant cliff & scree masks (> 36°-40° granite/slate walls)
      float rockMask = smoothstep(35.5, 43.5, slopeDeg + (midN - 0.5) * 4.8);
      float screeMask = smoothstep(30.0, 38.0, slopeDeg + (midN - 0.5) * 4.0) * (1.0 - rockMask);

      // Adaptive timberline: 2050 m alpine baseline, adapting smoothly for low (Japan) or high (Rockies) ranges
      float baseTimberline = 2050.0;
      if (uMaxElevM < 2050.0) {
        baseTimberline = uMinElevM + elevSpan * 0.58;
      } else if (uMinElevM > 2050.0) {
        baseTimberline = uMinElevM + elevSpan * 0.42;
      }
      float timberlineM = baseTimberline + (macroN - 0.5) * 230.0;
      float belowTimber = 1.0 - smoothstep(timberlineM - 150.0, timberlineM + 110.0, vElevM);
      float forestSlopeOk = 1.0 - smoothstep(27.0, 35.5, slopeDeg);
      float canopyPattern = smoothstep(0.28, 0.72, midN + (fineN - 0.5) * 0.42);
      float forestMask = belowTimber * forestSlopeOk * canopyPattern * (1.0 - rockMask);

      // Real Ground Snowpack coverage mask (strictly independent from precipitation LPN!)
      float groundSnowMask = computeGroundSnowMask(
        vElevM,
        macroN,
        midN,
        fineN,
        -nTrueLocal.z,
        trueSlopeFactor
      );

      // 1. Crisp micro-grain snow albedo vs bare alpine meadow / high tundra ground
      vec3 snowBright = vec3(0.93, 0.96, 0.99);
      vec3 snowGlacier = vec3(0.86, 0.93, 0.99);
      vec3 snowAlbedo = mix(snowBright, snowGlacier, smoothstep(0.68, 1.0, tElev) * 0.45);
      snowAlbedo *= 0.96 + 0.055 * (midN - 0.5) + 0.045 * (grainN - 0.5);

      vec3 meadowLush = vec3(0.22, 0.34, 0.18);
      vec3 meadowDry = vec3(0.36, 0.39, 0.24);
      vec3 alpineTundra = vec3(0.42, 0.40, 0.34);
      vec3 meadowCol = mix(meadowLush, meadowDry, clamp(midN * 0.7 + macroN * 0.3, 0.0, 1.0));
      float aboveTimber = smoothstep(timberlineM - 80.0, timberlineM + 260.0, vElevM);
      vec3 bareGroundAlbedo = mix(meadowCol, alpineTundra, aboveTimber);
      bareGroundAlbedo *= 0.92 + 0.14 * (fineN - 0.5);

      vec3 groundAlbedo = mix(bareGroundAlbedo, snowAlbedo, groundSnowMask);

      // 2. Stylized evergreen conifer forest belt (snow-dusted ONLY where real ground snowpack exists)
      vec3 pineDark = vec3(0.09, 0.19, 0.14);
      vec3 pineLight = vec3(0.16, 0.30, 0.22);
      vec3 pineBase = mix(pineDark, pineLight, clamp(fineN * 0.8 + macroN * 0.3, 0.0, 1.0));
      float snowOnPines = (0.36 + 0.18 * smoothstep(0.2, 0.8, macroN)) * groundSnowMask;
      vec3 forestAlbedo = mix(pineBase, snowAlbedo * 0.94, snowOnPines);

      // 3. Exposed alpine granite / slate cliff rock with geological strata
      float strata = 0.5 + 0.5 * sin(vElevM * 0.075 + macroN * 5.2 + midN * 2.0);
      vec3 slateDark = vec3(0.25, 0.28, 0.33);
      vec3 graniteLight = vec3(0.45, 0.48, 0.53);
      vec3 rockAlbedo = mix(slateDark, graniteLight, clamp(strata * 0.55 + fineN * 0.45, 0.0, 1.0));
      // Wind-caught snow ledges on steep faces (scaled by real ground snowpack)
      float ledgeSnow = smoothstep(0.64, 0.90, fineN) * (1.0 - smoothstep(42.0, 58.0, slopeDeg));
      rockAlbedo = mix(rockAlbedo, snowAlbedo * 0.88, ledgeSnow * 0.32 * groundSnowMask);

      // Compose base alpine surface albedo
      vec3 albedo = mix(groundAlbedo, forestAlbedo, forestMask * 0.82);
      albedo = mix(albedo, mix(groundAlbedo, rockAlbedo, 0.52), screeMask * 0.65);
      albedo = mix(albedo, rockAlbedo, rockMask);

      float snowWeight = clamp(groundSnowMask * (1.0 - rockMask) * (1.0 - forestMask * 0.72), 0.0, 1.0);

      // Perturb world normal slightly for tactile snow drifts & rock crags
      float bumpStrength = mix(0.22, 0.65, rockMask);
      vec3 nLit = normalize(nWorld + vec3(microGrad.x * bumpStrength, 0.0, microGrad.y * bumpStrength));

      float rim = pow(max(1.0 - max(dot(nLit, viewDir), 0.0), 0.0001), 3.0) * smoothstep(0.15, 0.92, tElev);

      if (uMood == 1) {
        // BLUEBIRD SNOW: crisp high alpine sun, azure sky shadows, sparkling snow specular
        vec3 sunDir = normalize(vec3(0.52, 0.76, 0.39));
        vec3 fillDir = normalize(vec3(-0.48, 0.55, -0.52));
        float diff = max(dot(nLit, sunDir), 0.0);
        float fill = max(dot(nLit, fillDir), 0.0);
        vec3 sunCol = vec3(1.04, 1.00, 0.95);
        vec3 skyShadow = vec3(0.46, 0.64, 0.88);
        vec3 lighting = skyShadow * (0.48 + 0.18 * fill) + sunCol * (0.72 * diff);

        vec3 halfVec = normalize(sunDir + viewDir);
        float spec = pow(max(dot(nLit, halfVec), 0.0001), 46.0);
        float sparkle = 0.72 + 0.55 * grainN;
        vec3 specCol = vec3(1.0, 0.99, 0.96) * spec * 0.28 * snowWeight * sparkle;
        vec3 rimCol = vec3(0.76, 0.91, 1.0) * rim * 0.16 * snowWeight;

        col = albedo * lighting + specCol + rimCol;
        c100Alpha = 0.055;
        c500Alpha = 0.14;
        contourCol = vec3(0.32, 0.44, 0.58);
      } else if (uMood == 2) {
        // ALPENGLOW: warm golden-coral raking sunset light on ridges, cool cobalt valley shadows
        vec3 sunDir = normalize(vec3(-0.82, 0.24, 0.52));
        vec3 skyDir = normalize(vec3(0.35, 0.75, -0.45));
        float diff = max(dot(nLit, sunDir), 0.0);
        float skyFill = max(dot(nLit, skyDir), 0.0);
        float ridgeGlow = 0.55 + 0.65 * smoothstep(0.22, 0.95, tElev);

        vec3 coralSun = mix(vec3(1.00, 0.46, 0.34), vec3(1.00, 0.78, 0.44), smoothstep(0.15, 0.85, diff));
        vec3 cobaltShadow = vec3(0.20, 0.26, 0.50);
        vec3 lighting = cobaltShadow * (0.56 + 0.22 * skyFill) + coralSun * (0.98 * diff * ridgeGlow);

        vec3 halfVec = normalize(sunDir + viewDir);
        float spec = pow(max(dot(nLit, halfVec), 0.0001), 36.0);
        vec3 specCol = vec3(1.0, 0.72, 0.46) * spec * 0.24 * snowWeight;
        vec3 rimCol = vec3(1.0, 0.58, 0.38) * rim * 0.30 * (0.35 + 0.65 * diff);

        col = albedo * lighting + specCol + rimCol;
        c100Alpha = 0.05;
        c500Alpha = 0.13;
        contourCol = vec3(0.86, 0.66, 0.62);
      } else if (uMood == 3) {
        // STORM POWDER: moody overcast diffused light, enhanced slope contrast for high readability
        vec3 sunDir = normalize(vec3(0.22, 0.92, 0.28));
        vec3 sideDir = normalize(vec3(-0.65, 0.45, 0.55));
        float diff = max(dot(nLit, sunDir), 0.0);
        float side = max(dot(nLit, sideDir), 0.0);

        // Diffuse overcast illumination with subtle ridge/valley contrast boost
        float localContrast = 0.66 + 0.26 * diff + 0.14 * side + 0.08 * (tElev - 0.5);
        vec3 overcastTint = mix(vec3(0.68, 0.76, 0.84), vec3(0.86, 0.91, 0.96), smoothstep(0.1, 0.9, diff));
        vec3 rimCol = vec3(0.82, 0.89, 0.96) * rim * 0.15;

        col = albedo * overcastTint * localContrast + rimCol;
        c100Alpha = 0.07;
        c500Alpha = 0.18;
        contourCol = vec3(0.30, 0.38, 0.48);
      } else {
        // NIGHT SKI: unmistakably deep midnight alpine indigo with cool silver moonlit ridges
        // (stays clearly nocturnal even right next to a daytime bluebird mountain under a neutral backdrop!)
        vec3 moonDir = normalize(vec3(0.45, 0.65, -0.60));
        vec3 skyDir = normalize(vec3(-0.30, 0.80, 0.40));
        float diff = max(dot(nLit, moonDir), 0.0);
        float skyFill = max(dot(nLit, skyDir), 0.0);

        vec3 indigoAmbient = vec3(0.035, 0.065, 0.165);
        vec3 moonSilver = vec3(0.22, 0.36, 0.62);
        vec3 lighting = indigoAmbient * (0.64 + 0.36 * skyFill) + moonSilver * (0.68 * diff);

        vec3 halfVec = normalize(moonDir + viewDir);
        float spec = pow(max(dot(nLit, halfVec), 0.0001), 44.0);
        vec3 specCol = vec3(0.55, 0.78, 1.0) * spec * 0.26 * snowWeight;
        vec3 rimCol = vec3(0.28, 0.58, 0.96) * rim * 0.32 * snowWeight;

        col = albedo * lighting + specCol + rimCol;
        c100Alpha = 0.14;
        c500Alpha = 0.34;
        contourCol = vec3(0.40, 0.76, 1.0);
      }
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
      // Very subtle surface-only tonal shift below LPN (preserves 100% visibility of pistes,
      // buildings, and valley topography — NO washed-out haze and strictly independent of ground snowpack!)
      if (vElevM < uSnowlineM) {
        vec3 lpnBelowTint = uLightTheme == 1
          ? vec3(0.93, 0.91, 0.88)
          : vec3(0.90, 0.89, 0.87);
        col = mix(col, col * lpnBelowTint, 0.20);
      }
      // Razor-sharp 2-3 px fwidth-antialiased glowing cyan (#38bdf8) contour isoline hugging uSnowlineM
      float fwElev = max(fwidth(vElevM), 0.15);
      float distPx = abs(vElevM - uSnowlineM) / fwElev;
      float isoEdge = 1.0 - smoothstep(1.1, 2.8, distPx);
      float isoCore = 1.0 - smoothstep(0.45, 1.55, distPx);
      vec3 cyanIso = vec3(0.220, 0.741, 0.973); // #38bdf8
      vec3 cyanCore = vec3(0.72, 0.94, 1.00);   // luminous cyan-white core
      col = mix(col, cyanIso, isoEdge * 0.92);
      col = mix(col, cyanCore, isoCore * 0.58);
    }

    // Opt-in cross-mountain synchronized Hover Iso-Elevation Contour (~1.5 px refined laser hairline, REQ-3D-12)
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

    // Cohesive sRGB atmospheric fog capped so multi-diorama /compare-3d overviews
    // and Aspect/Hypsometry overlays stay bright and legible at 700-1100+ unit distance
    if (uFogDensity > 0.00001) {
      float dist = length(cameraPosition - vWorldPos);
      float fd = dist * uFogDensity * 0.52;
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
}): THREE.ShaderMaterial {
  const mood = params.mood ?? 'carto_alpine';
  const palette = getMoodScenePalette(mood, params.lightTheme);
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
      uHoverElevM: { value: -1.0 },
      uMinElevM: { value: params.minElevM },
      uMaxElevM: { value: params.maxElevM },
      uBandMin: { value: -99999.0 },
      uBandMax: { value: -99999.0 },
      uFogColor: { value: new THREE.Color(palette.fogHex) },
      uFogDensity: { value: palette.fogDensity },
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
