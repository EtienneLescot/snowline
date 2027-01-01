// Analytic Rayleigh/Mie Alpine Sky Dome & Procedural Cloud Veil (`REQ-REND-04`).
// Single inverted sphere (1 draw call) centered on `cameraPos` so horizon stays infinite in
// both Orbit and Phase 4 FPV, with exact horizon-to-fog sRGB parity (`getMoodScenePalette`)
// and Exolune Naka-Rushton `FilmCurve` highlight preservation.

import * as THREE from 'three';
import type { AtmosphereMood } from '../types';
import { atmosphereMoodToInt, getMoodScenePalette } from './terrainShader';

export interface AlpineSkyDome {
  mesh: THREE.Mesh;
  update: (opts: {
    mood: AtmosphereMood;
    lightTheme: boolean;
    cloudCoverPct: number;
    enableClouds: boolean;
    elapsedSec: number;
    cameraPos: THREE.Vector3;
  }) => void;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
}

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vDir;

  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform int uMood;           // 0 = carto, 1 = bluebird, 2 = alpenglow, 3 = storm, 4 = night
  uniform int uLightTheme;     // 0 = dark alpine, 1 = topo light
  uniform vec3 uSunDir;        // normalized world sun/moon direction
  uniform vec3 uFogColor;      // THREE.Color (linear) from getMoodScenePalette.fogHex
  uniform vec3 uBgColor;       // THREE.Color (linear) from getMoodScenePalette.backgroundHex
  uniform float uCloudCover;   // [0..1]
  uniform int uEnableClouds;   // 0 or 1
  uniform float uTime;         // elapsed seconds

  varying vec3 vDir;

  // Exact IEC 61966-2-1 linear -> sRGB conversion matching terrainShader.ts (Three.js r174)
  vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), clamped));
  }

  // Exolune C1 hue-preserving Naka-Rushton highlight shoulder (DisplayResponse.hlsli)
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
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float hash31(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float cloudFbm(vec2 p) {
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    float v = 0.0;
    float amp = 0.52;
    for (int i = 0; i < 4; i++) {
      v += amp * valueNoise(p);
      p = rot * p * 2.04 + vec2(11.7, 5.3);
      amp *= 0.50;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vDir);
    float elev = dir.y;
    float up = clamp(elev, 0.0, 1.0);
    vec3 sunDir = normalize(uSunDir);
    float sunCos = max(dot(dir, sunDir), 0.0);

    vec3 fogSrgb = linearToSrgb(uFogColor);
    vec3 bgSrgb = linearToSrgb(uBgColor);

    vec3 skyCol = fogSrgb;
    float effCloudCover = clamp(uCloudCover, 0.0, 1.0);

    if (uMood == 1) {
      // BLUEBIRD SNOW: crisp high-altitude Rayleigh gradient + warm Mie solar halo
      vec3 zenithCol = uLightTheme == 1
        ? vec3(0.16, 0.44, 0.84)
        : vec3(0.045, 0.135, 0.305);
      vec3 midCol = uLightTheme == 1
        ? vec3(0.48, 0.73, 0.95)
        : vec3(0.115, 0.275, 0.515);
      float tMid = pow(1.0 - up, 1.65);
      float tHor = pow(1.0 - up, 4.2);
      skyCol = mix(zenithCol, midCol, smoothstep(0.0, 0.72, tMid));
      skyCol = mix(skyCol, fogSrgb, clamp(tHor, 0.0, 1.0));

      // Forward Mie scatter + solar disc (attenuated gently under thicker clouds)
      float sunClear = mix(1.0, 0.32, effCloudCover);
      float mieGlow = pow(sunCos, 6.0) * 0.15 + pow(sunCos, 48.0) * 0.34;
      float sunDisc = smoothstep(0.9982, 0.9996, sunCos) * 1.10;
      vec3 sunTint = vec3(1.00, 0.96, 0.86);
      skyCol += sunTint * (mieGlow + sunDisc) * sunClear * smoothstep(-0.04, 0.08, elev);
    } else if (uMood == 2) {
      // ALPENGLOW: deep twilight indigo zenith -> plum mid-sky -> glowing coral-amber sunset band
      vec3 zenithCol = vec3(0.065, 0.082, 0.235);
      vec3 midCol = vec3(0.24, 0.16, 0.34);
      vec2 horizDir = normalize(vec2(dir.x, dir.z) + vec2(1e-5));
      vec2 horizSun = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5));
      float sunAzim = 0.5 + 0.5 * dot(horizDir, horizSun);
      vec3 coralBand = mix(vec3(0.46, 0.24, 0.40), vec3(0.96, 0.46, 0.32), pow(sunAzim, 1.6));

      skyCol = mix(zenithCol, midCol, pow(1.0 - up, 1.4));
      float twilightGlow = exp(-abs(elev - 0.05) * 9.5) * (0.42 + 0.58 * pow(sunAzim, 1.8));
      skyCol = mix(skyCol, coralBand, clamp(twilightGlow, 0.0, 0.88));
      skyCol = mix(skyCol, fogSrgb, pow(1.0 - up, 7.5) * 0.72);

      // Sunset Mie corona & low alpine sun disc
      float mieGlow = pow(sunCos, 8.0) * 0.30 + pow(sunCos, 64.0) * 0.58;
      float sunDisc = smoothstep(0.9980, 0.9995, sunCos) * 1.15;
      skyCol += vec3(1.00, 0.60, 0.34) * (mieGlow + sunDisc) * smoothstep(-0.05, 0.06, elev);
    } else if (uMood == 3) {
      // STORM POWDER: moody overcast ceiling with soft diffused alpine glow
      effCloudCover = max(effCloudCover, 0.74);
      vec3 zenithCol = uLightTheme == 1
        ? vec3(0.32, 0.40, 0.50)
        : vec3(0.16, 0.22, 0.30);
      vec3 midCol = uLightTheme == 1
        ? vec3(0.44, 0.52, 0.62)
        : vec3(0.24, 0.30, 0.39);
      skyCol = mix(zenithCol, midCol, pow(1.0 - up, 1.4));
      skyCol = mix(skyCol, fogSrgb, pow(1.0 - up, 3.6));
      skyCol += vec3(0.84, 0.90, 0.96) * pow(sunCos, 4.0) * 0.075 * smoothstep(0.0, 0.2, elev);
    } else if (uMood == 4) {
      // NIGHT SKI: deep alpine midnight sky + crisp silver moon + subtle starfield
      vec3 zenithCol = vec3(0.012, 0.025, 0.072);
      vec3 midCol = vec3(0.028, 0.055, 0.135);
      skyCol = mix(zenithCol, midCol, pow(1.0 - up, 1.6));
      skyCol = mix(skyCol, fogSrgb, pow(1.0 - up, 4.5));

      // Silver lunar halo & disc
      float moonHalo = pow(sunCos, 20.0) * 0.16 + pow(sunCos, 120.0) * 0.30;
      float moonDisc = smoothstep(0.9987, 0.9997, sunCos) * 0.92;
      skyCol += vec3(0.76, 0.88, 1.00) * (moonHalo + moonDisc) * smoothstep(0.0, 0.08, elev);

      // Pinpoint starfield in upper sky (occluded by cloud cover)
      if (elev > 0.04) {
        vec3 starCell = floor(dir * 260.0);
        float rnd = hash31(starCell);
        if (rnd > 0.9945) {
          vec3 cellCenter = normalize(starCell + 0.5);
          float angularDist = length(dir - cellCenter) * 260.0;
          float starCore = smoothstep(0.42, 0.08, angularDist);
          float twinkle = 0.72 + 0.28 * sin(uTime * 2.1 + rnd * 120.0);
          float starVis = smoothstep(0.04, 0.28, elev) * (1.0 - effCloudCover * 0.85);
          vec3 starCol = mix(vec3(0.76, 0.88, 1.0), vec3(1.0, 0.93, 0.82), fract(rnd * 73.1));
          skyCol += starCol * starCore * twinkle * starVis * (0.45 + 0.55 * fract(rnd * 19.7));
        }
      }
    }

    // Optional procedural FBM alpine cloud veil (Balanced/High)
    if (uEnableClouds == 1 && effCloudCover > 0.03 && elev > 0.015) {
      vec2 cloudUv = dir.xz / (elev + 0.20);
      vec2 drift = vec2(uTime * 0.010, uTime * 0.005);
      float n1 = cloudFbm(cloudUv * 0.85 + drift);
      float n2 = cloudFbm(cloudUv * 1.90 - drift * 0.65 + vec2(3.4, -7.1));
      float density = n1 * 0.68 + n2 * 0.32;

      float thresh = mix(0.74, 0.30, effCloudCover);
      float cloudAlpha = smoothstep(thresh, thresh + 0.26, density);
      cloudAlpha *= smoothstep(0.015, 0.22, elev);

      // Cloud shading matched to each atmospheric mood
      vec3 cloudLit = vec3(0.96, 0.98, 1.00);
      vec3 cloudShadow = vec3(0.62, 0.72, 0.84);
      if (uMood == 1) {
        cloudLit = uLightTheme == 1 ? vec3(0.98, 0.99, 1.00) : vec3(0.68, 0.78, 0.90);
        cloudShadow = uLightTheme == 1 ? vec3(0.68, 0.79, 0.90) : vec3(0.24, 0.38, 0.56);
      } else if (uMood == 2) {
        cloudLit = vec3(1.00, 0.66, 0.48);
        cloudShadow = vec3(0.28, 0.22, 0.38);
      } else if (uMood == 3) {
        cloudLit = uLightTheme == 1 ? vec3(0.72, 0.78, 0.85) : vec3(0.45, 0.52, 0.61);
        cloudShadow = uLightTheme == 1 ? vec3(0.44, 0.51, 0.60) : vec3(0.24, 0.30, 0.38);
      } else if (uMood == 4) {
        cloudLit = vec3(0.18, 0.27, 0.44);
        cloudShadow = vec3(0.05, 0.09, 0.19);
      }

      float silverLining = pow(sunCos, 6.0) * 0.35 + (1.0 - density) * 0.25;
      vec3 cloudCol = mix(cloudShadow, cloudLit, clamp(0.45 + silverLining, 0.0, 1.0));
      float maxOpacity = uMood == 3 ? 0.82 : mix(0.42, 0.78, effCloudCover);
      skyCol = mix(skyCol, cloudCol, cloudAlpha * maxOpacity);
    }

    // Apply Exolune FilmCurve on sky radiance, then seamlessly lock lower hemisphere to exact
    // horizon fog -> background studio depth (zero fog seam in both Orbit & FPV!)
    skyCol = filmCurve(skyCol);
    vec3 lowerCol = mix(fogSrgb, bgSrgb, smoothstep(0.0, -0.55, elev));
    float horizonBlend = smoothstep(-0.07, 0.06, elev);
    vec3 finalCol = mix(lowerCol, skyCol, horizonBlend);

    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

export function createAlpineSkyDome(): AlpineSkyDome {
  const geometry = new THREE.SphereGeometry(2200, 32, 20);
  const initialPalette = getMoodScenePalette('bluebird_snow', false);

  const material = new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    transparent: false,
    uniforms: {
      uMood: { value: atmosphereMoodToInt('bluebird_snow') },
      uLightTheme: { value: 0 },
      uSunDir: { value: new THREE.Vector3(...initialPalette.sunPos).normalize() },
      uFogColor: { value: new THREE.Color(initialPalette.fogHex) },
      uBgColor: { value: new THREE.Color(initialPalette.backgroundHex) },
      uCloudCover: { value: 0.14 },
      uEnableClouds: { value: 1 },
      uTime: { value: 0 },
    },
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'alpine-sky-dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  mesh.visible = false;

  let userVisible = true;
  let lastMood: AtmosphereMood = 'carto_alpine';

  const syncVisibility = () => {
    mesh.visible = userVisible && lastMood !== 'carto_alpine';
  };

  return {
    mesh,
    update(opts) {
      lastMood = opts.mood;
      mesh.position.copy(opts.cameraPos);

      if (opts.mood === 'carto_alpine') {
        syncVisibility();
        return;
      }

      const palette = getMoodScenePalette(opts.mood, opts.lightTheme);
      const u = material.uniforms;
      u.uMood.value = atmosphereMoodToInt(opts.mood);
      u.uLightTheme.value = opts.lightTheme ? 1 : 0;
      (u.uSunDir.value as THREE.Vector3)
        .set(palette.sunPos[0], palette.sunPos[1], palette.sunPos[2])
        .normalize();
      (u.uFogColor.value as THREE.Color).setHex(palette.fogHex);
      (u.uBgColor.value as THREE.Color).setHex(palette.backgroundHex);
      u.uCloudCover.value = Math.max(0, Math.min(100, opts.cloudCoverPct)) / 100.0;
      u.uEnableClouds.value = opts.enableClouds ? 1 : 0;
      u.uTime.value = opts.elapsedSec;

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
}
