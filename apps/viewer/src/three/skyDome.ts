// Studio Cyclorama / Clean Horizon Gradient Sky Dome (`REQ-MAQ-04`, SDD v2.1).
// Single inverted sphere (1 draw call) centered on `cameraPos` with silky, noise-free
// architectural-maquette horizon gradients per climate mood, exact `linearToSrgb` horizon
// fog parity (`getMoodScenePalette`), gentle Exolune `FilmCurve`, and clean `carto_alpine` hide.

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
  uniform float uCloudCover;   // [0..1] subtle atmospheric softening (zero noisy clouds!)
  uniform int uEnableClouds;   // kept for API parity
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

  float hash31(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  void main() {
    vec3 dir = normalize(vDir);
    float elev = dir.y;
    float up = clamp(elev, 0.0, 1.0);
    vec3 sunDir = normalize(uSunDir);
    float sunCos = max(dot(dir, sunDir), 0.0);

    vec3 fogSrgb = linearToSrgb(uFogColor);
    vec3 bgSrgb = linearToSrgb(uBgColor);
    float soften = clamp(uCloudCover, 0.0, 1.0) * 0.25 * float(uEnableClouds);

    vec3 skyCol = fogSrgb;

    if (uMood == 1) {
      // BLUEBIRD SNOW: silky Swiss architectural studio sky — soft alpine azure -> luminous horizon
      vec3 zenithCol = uLightTheme == 1
        ? vec3(0.42, 0.65, 0.88)
        : vec3(0.068, 0.160, 0.300);
      vec3 midCol = uLightTheme == 1
        ? vec3(0.68, 0.82, 0.95)
        : vec3(0.120, 0.252, 0.440);
      zenithCol = mix(zenithCol, fogSrgb, soften);
      midCol = mix(midCol, fogSrgb, soften * 0.7);

      float tMid = pow(1.0 - up, 1.55);
      float tHor = pow(1.0 - up, 3.8);
      skyCol = mix(zenithCol, midCol, smoothstep(0.0, 0.76, tMid));
      skyCol = mix(skyCol, fogSrgb, clamp(tHor, 0.0, 1.0));

      // Delicate warm directional studio glow near sun (no harsh specular disc)
      float softGlow = pow(sunCos, 5.0) * 0.11 + pow(sunCos, 24.0) * 0.08;
      vec3 warmIvory = vec3(1.00, 0.97, 0.90);
      skyCol += warmIvory * softGlow * (1.0 - soften * 1.4) * smoothstep(-0.04, 0.12, elev);
    } else if (uMood == 2) {
      // ALPENGLOW: deep twilight indigo -> muted lavender -> silky pastel coral-peach horizon
      vec3 zenithCol = vec3(0.082, 0.100, 0.235);
      vec3 midCol = vec3(0.225, 0.185, 0.330);
      vec2 horizDir = normalize(vec2(dir.x, dir.z) + vec2(1e-5));
      vec2 horizSun = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5));
      float sunAzim = 0.5 + 0.5 * dot(horizDir, horizSun);
      vec3 peachBand = mix(vec3(0.42, 0.28, 0.42), vec3(0.86, 0.52, 0.42), pow(sunAzim, 1.5));

      skyCol = mix(zenithCol, midCol, pow(1.0 - up, 1.35));
      float horizonGlow = exp(-abs(elev - 0.04) * 8.0) * (0.36 + 0.52 * pow(sunAzim, 1.6));
      skyCol = mix(skyCol, peachBand, clamp(horizonGlow, 0.0, 0.78));
      skyCol = mix(skyCol, fogSrgb, pow(1.0 - up, 6.5) * 0.74);

      float softSun = pow(sunCos, 7.0) * 0.16 + pow(sunCos, 32.0) * 0.14;
      skyCol += vec3(0.98, 0.66, 0.48) * softSun * smoothstep(-0.04, 0.09, elev);
    } else if (uMood == 3) {
      // STORM POWDER: calm, luminous, completely smooth silver-slate overcast cyclorama
      vec3 zenithCol = uLightTheme == 1
        ? vec3(0.44, 0.51, 0.59)
        : vec3(0.20, 0.26, 0.34);
      vec3 midCol = uLightTheme == 1
        ? vec3(0.54, 0.61, 0.69)
        : vec3(0.26, 0.33, 0.41);
      skyCol = mix(zenithCol, midCol, pow(1.0 - up, 1.35));
      skyCol = mix(skyCol, fogSrgb, pow(1.0 - up, 3.2));
      skyCol += vec3(0.86, 0.90, 0.94) * pow(sunCos, 4.0) * 0.04 * smoothstep(0.0, 0.25, elev);
    } else if (uMood == 4) {
      // NIGHT SKI: quiet midnight indigo cyclorama with subtle lunar sheen & rare faint stars
      vec3 zenithCol = vec3(0.015, 0.030, 0.080);
      vec3 midCol = vec3(0.030, 0.058, 0.138);
      skyCol = mix(zenithCol, midCol, pow(1.0 - up, 1.55));
      skyCol = mix(skyCol, fogSrgb, pow(1.0 - up, 4.2));

      float moonGlow = pow(sunCos, 16.0) * 0.10 + pow(sunCos, 64.0) * 0.08;
      skyCol += vec3(0.72, 0.84, 0.98) * moonGlow * smoothstep(0.0, 0.10, elev);

      // Rare, ultra-subtle museum-calm starfield (zero visual clutter)
      if (elev > 0.08) {
        vec3 starCell = floor(dir * 250.0);
        float rnd = hash31(starCell);
        if (rnd > 0.9972) {
          vec3 cellCenter = normalize(starCell + 0.5);
          float angularDist = length(dir - cellCenter) * 250.0;
          float starCore = smoothstep(0.36, 0.08, angularDist);
          float twinkle = 0.82 + 0.18 * sin(uTime * 1.4 + rnd * 90.0);
          float starVis = smoothstep(0.08, 0.34, elev) * (1.0 - clamp(uCloudCover, 0.0, 1.0) * 0.7);
          vec3 starCol = mix(vec3(0.78, 0.88, 0.98), vec3(0.96, 0.93, 0.86), fract(rnd * 61.3));
          skyCol += starCol * starCore * twinkle * starVis * (0.26 + 0.28 * fract(rnd * 23.7));
        }
      }
    }

    // Gentle highlight roll-off, then lock lower studio hemisphere seamlessly to fog -> background
    skyCol = filmCurve(skyCol);
    vec3 lowerCol = mix(fogSrgb, bgSrgb, smoothstep(0.0, -0.55, elev));
    float horizonBlend = smoothstep(-0.07, 0.07, elev);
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
