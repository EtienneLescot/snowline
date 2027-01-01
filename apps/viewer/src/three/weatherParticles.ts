// Per-Diorama GPU Weather Particle System (`REQ-LIVE-04`, `REQ-REND-06`, `REQ-FPV-03`).
// Bounded strictly to each diorama's exact `widthWorld × depthWorld` footprint inside `contentGroup`
// (or a tight near-camera volume when `setVolumeOverride(...)` is enabled for Phase 4 FPV):
// - `THREE.Points` soft GLSL snowflakes strictly ABOVE `rainSnowLineM` with 3D sinusoidal wind-gust
//   turbulence and varied flake sizes
// - `THREE.LineSegments` angled wind-whipped falling rain streaks strictly BELOW `rainSnowLineM`
// - Drifting slope-hugging mist / low-cloud wisps veil during `fog`, `storm`, and `heavy_snow`
// - Strictly <= 3 draw calls total and zero per-frame heap allocations in `update(dt)`.

import * as THREE from 'three';
import type { LiveWeatherSnapshot, WeatherCondition } from '../types';

const WORLD_SCALE = 0.01;
const MAX_SNOW_PARTICLES = 1600;
const MAX_RAIN_SEGMENTS = 700;

export interface WeatherParticlesSystem {
  group: THREE.Group;
  setWeather: (snapshot: LiveWeatherSnapshot | null, exag: number) => void;
  updateExag: (exag: number) => void;
  /**
   * Optional near-camera volume override for Phase 4 FPV (`REQ-FPV-03`).
   * Pass `null` to restore full diorama footprint; pass `[cxWorld, czWorld]` + optional `widthWorld`
   * (default `2.4` = 240 m) to pack all snow/rain particles into a local volume around the observer.
   */
  setVolumeOverride: (centerXZWorld: [number, number] | null, widthWorld?: number) => void;
  update: (dt: number) => void;
  dispose: () => void;
}

/** Deterministic fast PRNG so particle fields are crisp and reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SNOW_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aSeed; // x = size [0..1], y = fallSpeed [0..1], z = phase [0..1]

  uniform float uTime;
  uniform float uExag;
  uniform float uSnowBotM;
  uniform float uSnowTopM;
  uniform float uWidthWorld;
  uniform float uDepthWorld;
  uniform vec2 uVolumeCenterXZ;
  uniform vec2 uVolumeSizeXZ;
  uniform float uWindDriftWorld;
  uniform float uGustStrength;
  uniform float uSpeedScale;
  uniform float uPixelRatio;

  varying float vAlpha;

  void main() {
    float spanM = max(uSnowTopM - uSnowBotM, 80.0);
    float fallSpeedM = mix(20.0, 56.0, aSeed.y) * uSpeedScale;
    // Gentle vertical updraft modulation during gusty alpine squalls
    float gustWave = sin(uTime * 0.62 + aSeed.z * 6.2831853 + position.x * 0.14);
    float gustCross = cos(uTime * 0.84 + aSeed.z * 9.424778 + position.z * 0.16);
    float fracY = 1.0 - fract(position.y + (uTime * fallSpeedM) / spanM);
    float yM = uSnowBotM + fracY * spanM + gustWave * uGustStrength * 3.5;

    float phase = aSeed.z * 6.2831853;
    float volScale = clamp(min(uVolumeSizeXZ.x, uVolumeSizeXZ.y) / max(min(uWidthWorld, uDepthWorld), 1.0), 0.08, 1.0);
    // 3D sinusoidal wind-gust swirl + delicate micro-flutter eddies
    float swirlAmp = (0.38 + uGustStrength * 0.95) * (0.35 + 0.65 * volScale);
    float flutterX = (sin(uTime * (1.15 + aSeed.y * 0.95) + phase) * 0.42 + gustWave * 0.68) * swirlAmp;
    float flutterZ = (cos(uTime * (0.92 + aSeed.x * 0.85) + phase * 1.3) * 0.34 + gustCross * 0.56) * swirlAmp;

    float safeW = max(uVolumeSizeXZ.x, 0.5);
    float safeD = max(uVolumeSizeXZ.y, 0.5);
    float halfW = safeW * 0.5;
    float halfD = safeD * 0.5;
    vec2 baseXZ = vec2(
      position.x * (safeW / max(uWidthWorld, 1.0)),
      position.z * (safeD / max(uDepthWorld, 1.0))
    );
    float windBoost = 0.72 + 0.58 * aSeed.y + 0.28 * gustWave * uGustStrength;
    float rawX = baseXZ.x + uTime * uWindDriftWorld * windBoost + flutterX;
    float rawZ = baseXZ.y + uTime * uWindDriftWorld * 0.36 * windBoost + flutterZ;

    float wrappedX = mod(rawX + halfW, safeW) - halfW + uVolumeCenterXZ.x;
    float wrappedZ = mod(rawZ + halfD, safeD) - halfD + uVolumeCenterXZ.y;

    // Softly fade in at upper ceiling and softly melt out at rainSnowLineM / terrain floor
    float edgeFade = smoothstep(0.0, 0.14, fracY) * (1.0 - smoothstep(0.86, 1.0, fracY));
    vAlpha = edgeFade * mix(0.54, 0.94, aSeed.x);

    vec3 localPos = vec3(wrappedX, yM * 0.01 * uExag, wrappedZ);
    vec4 mvPos = modelViewMatrix * vec4(localPos, 1.0);
    gl_Position = projectionMatrix * mvPos;

    // Rich flake size distribution: fine alpine powder dust mixed with larger soft flakes
    float sizeMix = aSeed.x * (0.45 + 0.55 * aSeed.x);
    float baseSize = mix(2.0, 6.2, sizeMix);
    float distScale = 190.0 / max(-mvPos.z, 6.0);
    gl_PointSize = clamp(baseSize * distScale, 1.5, 9.6) * uPixelRatio;
  }
`;

const SNOW_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  varying float vAlpha;

  void main() {
    vec2 c = gl_PointCoord - vec2(0.5);
    float r2 = dot(c, c);
    if (r2 > 0.25) discard;
    float soft = 1.0 - smoothstep(0.03, 0.25, r2);
    gl_FragColor = vec4(0.95, 0.98, 1.0, soft * vAlpha * uOpacity);
  }
`;

const RAIN_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aSeed;     // x = streakLen [0..1], y = fallSpeed [0..1], z = endFlag (0 = head, 1 = tail)

  uniform float uTime;
  uniform float uExag;
  uniform float uRainBotM;
  uniform float uRainTopM;
  uniform float uWidthWorld;
  uniform float uDepthWorld;
  uniform vec2 uVolumeCenterXZ;
  uniform vec2 uVolumeSizeXZ;
  uniform float uWindTiltWorld;
  uniform float uGustStrength;
  uniform float uSpeedScale;

  varying float vAlpha;

  void main() {
    float spanM = max(uRainTopM - uRainBotM, 40.0);
    float fallSpeedM = mix(115.0, 200.0, aSeed.y) * uSpeedScale;
    float fracY = 1.0 - fract(position.y + (uTime * fallSpeedM) / spanM);
    float yM = uRainBotM + fracY * spanM;

    float streakLenM = mix(26.0, 58.0, aSeed.x);
    float isTail = aSeed.z;
    // Clamp streak top strictly below uRainTopM so rain never peeks above rainSnowLineM
    float vertYM = clamp(yM + isTail * streakLenM, uRainBotM, uRainTopM);

    float safeW = max(uVolumeSizeXZ.x, 0.5);
    float safeD = max(uVolumeSizeXZ.y, 0.5);
    float halfW = safeW * 0.5;
    float halfD = safeD * 0.5;
    vec2 baseXZ = vec2(
      position.x * (safeW / max(uWidthWorld, 1.0)),
      position.z * (safeD / max(uDepthWorld, 1.0))
    );
    float gustMod = 1.0 + 0.34 * sin(uTime * 1.35 + aSeed.x * 6.2831853) * uGustStrength;
    float rawX = baseXZ.x + uTime * uWindTiltWorld * 1.4 * gustMod;
    float rawZ = baseXZ.y + uTime * uWindTiltWorld * 0.45 * gustMod;
    float wrappedX = mod(rawX + halfW, safeW) - halfW + uVolumeCenterXZ.x;
    float wrappedZ = mod(rawZ + halfD, safeD) - halfD + uVolumeCenterXZ.y;

    // Tilt upper end of rain streak opposite to wind gust direction
    float tiltFactor = isTail * (streakLenM * 0.01) * clamp(uWindTiltWorld * 0.26 * gustMod, 0.06, 0.65);
    float xFinal = wrappedX - tiltFactor;
    float zFinal = wrappedZ - tiltFactor * 0.32;

    float edgeFade = smoothstep(0.0, 0.14, fracY) * (1.0 - smoothstep(0.85, 1.0, fracY));
    vAlpha = edgeFade * mix(0.86, 0.24, isTail);

    vec3 localPos = vec3(xFinal, vertYM * 0.01 * uExag, zFinal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
  }
`;

const RAIN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  varying float vAlpha;

  void main() {
    gl_FragColor = vec4(0.52, 0.84, 0.99, vAlpha * uOpacity);
  }
`;

const MIST_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const MIST_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform float uWindDrift;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    float drift = 0.028 + uWindDrift * 0.018;
    vec2 p1 = vUv * 3.8 + vec2(uTime * drift, uTime * drift * 0.45);
    vec2 p2 = vUv * 7.6 - vec2(uTime * drift * 0.65, -uTime * drift * 0.35);
    float wisp = noise2D(p1) * 0.58 + noise2D(p2) * 0.28 + noise2D(p2 * 1.9 + vec2(4.2, 1.7)) * 0.14;
    vec2 d = (vUv - 0.5) * 2.0;
    float edgeMask = 1.0 - smoothstep(0.40, 0.98, length(d));
    float alpha = edgeMask * smoothstep(0.28, 0.84, wisp) * uOpacity;
    gl_FragColor = vec4(0.84, 0.89, 0.96, alpha);
  }
`;

function isPrecipCondition(cond: WeatherCondition): boolean {
  return cond === 'rain' || cond === 'snow' || cond === 'heavy_snow' || cond === 'storm';
}

export function createWeatherParticlesSystem(opts: {
  widthWorld: number;
  depthWorld: number;
  terrainMinYM: number;
  terrainMaxYM: number;
  exag: number;
}): WeatherParticlesSystem {
  const { widthWorld, depthWorld, terrainMinYM, terrainMaxYM } = opts;
  const rng = mulberry32(
    Math.round(widthWorld * 997 + depthWorld * 313 + terrainMaxYM * 17) || 42,
  );

  const group = new THREE.Group();
  group.name = 'weather-particles';
  group.visible = false;

  // 1. Pre-allocated GPU Snowflakes (THREE.Points — 1 draw call max)
  const snowPos = new Float32Array(MAX_SNOW_PARTICLES * 3);
  const snowSeed = new Float32Array(MAX_SNOW_PARTICLES * 3);
  for (let i = 0; i < MAX_SNOW_PARTICLES; i++) {
    snowPos[i * 3] = (rng() - 0.5) * widthWorld;
    snowPos[i * 3 + 1] = rng(); // normalized height phase [0..1)
    snowPos[i * 3 + 2] = (rng() - 0.5) * depthWorld;
    snowSeed[i * 3] = rng();
    snowSeed[i * 3 + 1] = rng();
    snowSeed[i * 3 + 2] = rng();
  }
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  snowGeo.setAttribute('aSeed', new THREE.BufferAttribute(snowSeed, 3));
  snowGeo.setDrawRange(0, 0);

  const pixelRatio =
    typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

  const snowMat = new THREE.ShaderMaterial({
    vertexShader: SNOW_VERTEX_SHADER,
    fragmentShader: SNOW_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uExag: { value: opts.exag },
      uSnowBotM: { value: terrainMinYM },
      uSnowTopM: { value: terrainMaxYM + 420 },
      uWidthWorld: { value: widthWorld },
      uDepthWorld: { value: depthWorld },
      uVolumeCenterXZ: { value: new THREE.Vector2(0, 0) },
      uVolumeSizeXZ: { value: new THREE.Vector2(widthWorld, depthWorld) },
      uWindDriftWorld: { value: 0.4 },
      uGustStrength: { value: 0.35 },
      uSpeedScale: { value: 1.0 },
      uPixelRatio: { value: pixelRatio },
      uOpacity: { value: 0.88 },
    },
    transparent: true,
    depthWrite: false,
  });
  const snowPoints = new THREE.Points(snowGeo, snowMat);
  snowPoints.frustumCulled = false;
  snowPoints.visible = false;
  group.add(snowPoints);

  // 2. Pre-allocated GPU Rain Streaks (THREE.LineSegments — 1 draw call max)
  const rainPos = new Float32Array(MAX_RAIN_SEGMENTS * 2 * 3);
  const rainSeed = new Float32Array(MAX_RAIN_SEGMENTS * 2 * 3);
  for (let i = 0; i < MAX_RAIN_SEGMENTS; i++) {
    const x = (rng() - 0.5) * widthWorld;
    const yPhase = rng();
    const z = (rng() - 0.5) * depthWorld;
    const sLen = rng();
    const sSpd = rng();
    for (let end = 0; end < 2; end++) {
      const idx = (i * 2 + end) * 3;
      rainPos[idx] = x;
      rainPos[idx + 1] = yPhase;
      rainPos[idx + 2] = z;
      rainSeed[idx] = sLen;
      rainSeed[idx + 1] = sSpd;
      rainSeed[idx + 2] = end; // 0 = bottom head, 1 = upper tail
    }
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  rainGeo.setAttribute('aSeed', new THREE.BufferAttribute(rainSeed, 3));
  rainGeo.setDrawRange(0, 0);

  const rainMat = new THREE.ShaderMaterial({
    vertexShader: RAIN_VERTEX_SHADER,
    fragmentShader: RAIN_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uExag: { value: opts.exag },
      uRainBotM: { value: terrainMinYM },
      uRainTopM: { value: terrainMinYM + 200 },
      uWidthWorld: { value: widthWorld },
      uDepthWorld: { value: depthWorld },
      uVolumeCenterXZ: { value: new THREE.Vector2(0, 0) },
      uVolumeSizeXZ: { value: new THREE.Vector2(widthWorld, depthWorld) },
      uWindTiltWorld: { value: 0.6 },
      uGustStrength: { value: 0.35 },
      uSpeedScale: { value: 1.0 },
      uOpacity: { value: 0.44 },
    },
    transparent: true,
    depthWrite: false,
  });
  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  group.add(rainLines);

  // 3. Drifting Slope-Hugging Mist / Low-Cloud Wisps Layer (`fog` / `storm` / `heavy_snow`, 1 draw call)
  const mistGeo = new THREE.PlaneGeometry(widthWorld * 0.96, depthWorld * 0.96);
  mistGeo.rotateX(-Math.PI / 2);
  const mistMat = new THREE.ShaderMaterial({
    vertexShader: MIST_VERTEX_SHADER,
    fragmentShader: MIST_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.32 },
      uWindDrift: { value: 0.4 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mistMesh = new THREE.Mesh(mistGeo, mistMat);
  let mistElevM = terrainMinYM + Math.max(80, (terrainMaxYM - terrainMinYM) * 0.28);
  mistMesh.position.y = mistElevM * WORLD_SCALE * opts.exag;
  mistMesh.visible = false;
  group.add(mistMesh);

  let simTime = 0;
  let active = false;

  const updateExag = (exag: number) => {
    snowMat.uniforms.uExag.value = exag;
    rainMat.uniforms.uExag.value = exag;
    mistMesh.position.y = mistElevM * WORLD_SCALE * exag;
  };

  const setVolumeOverride = (
    centerXZWorld: [number, number] | null,
    overrideWidthWorld = 2.4,
  ) => {
    if (!centerXZWorld) {
      (snowMat.uniforms.uVolumeCenterXZ.value as THREE.Vector2).set(0, 0);
      (snowMat.uniforms.uVolumeSizeXZ.value as THREE.Vector2).set(widthWorld, depthWorld);
      (rainMat.uniforms.uVolumeCenterXZ.value as THREE.Vector2).set(0, 0);
      (rainMat.uniforms.uVolumeSizeXZ.value as THREE.Vector2).set(widthWorld, depthWorld);
      return;
    }
    const w = Math.max(0.5, overrideWidthWorld);
    (snowMat.uniforms.uVolumeCenterXZ.value as THREE.Vector2).set(
      centerXZWorld[0],
      centerXZWorld[1],
    );
    (snowMat.uniforms.uVolumeSizeXZ.value as THREE.Vector2).set(w, w);
    (rainMat.uniforms.uVolumeCenterXZ.value as THREE.Vector2).set(
      centerXZWorld[0],
      centerXZWorld[1],
    );
    (rainMat.uniforms.uVolumeSizeXZ.value as THREE.Vector2).set(w, w);
  };

  const setWeather = (snapshot: LiveWeatherSnapshot | null, exag: number) => {
    updateExag(exag);

    if (!snapshot) {
      active = false;
      group.visible = false;
      snowPoints.visible = false;
      rainLines.visible = false;
      mistMesh.visible = false;
      snowGeo.setDrawRange(0, 0);
      rainGeo.setDrawRange(0, 0);
      return;
    }

    const cond = snapshot.condition;
    const isFog = cond === 'fog';

    // Hide all particles for clear / partly_cloudy / dry cloudy
    const hasMeasurablePrecip =
      snapshot.snowfallCmH > 0.02 ||
      snapshot.rainMmH > 0.05 ||
      snapshot.precipIntensity > 0.05;
    const showPrecip =
      isPrecipCondition(cond) || (cond === 'cloudy' && hasMeasurablePrecip);

    if (!showPrecip && !isFog) {
      active = false;
      group.visible = false;
      snowPoints.visible = false;
      rainLines.visible = false;
      mistMesh.visible = false;
      snowGeo.setDrawRange(0, 0);
      rainGeo.setDrawRange(0, 0);
      return;
    }

    const lpn = snapshot.rainSnowLineM;
    const windKmh = Math.max(0, snapshot.windSpeedKmh || 0);
    const gustStrength = Math.max(0.15, Math.min(1.6, windKmh / 42));
    // Natural intensity in [0.22, 1.0] driven by snowfallCmH, rainMmH, precipIntensity & condition
    const snowRateNorm = Math.min(1, (snapshot.snowfallCmH || 0) / 3.0);
    const rainRateNorm = Math.min(1, (snapshot.rainMmH || 0) / 6.0);
    let intensity = Math.max(snapshot.precipIntensity || 0, snowRateNorm, rainRateNorm);
    if (cond === 'heavy_snow' || cond === 'storm') intensity = Math.max(intensity, 0.82);
    else if (cond === 'snow' || cond === 'rain') intensity = Math.max(intensity, 0.35);
    intensity = Math.max(0, Math.min(1, intensity));

    // Snow volume: strictly ABOVE rainSnowLineM up to summit + ceiling
    const snowBotM = Math.max(lpn, terrainMinYM);
    const snowTopM = Math.max(terrainMaxYM + 460, snowBotM + 260);
    const mountainHasSnowZone = lpn < terrainMaxYM + 160;
    const wantsSnow =
      showPrecip &&
      mountainHasSnowZone &&
      (cond === 'snow' ||
        cond === 'heavy_snow' ||
        cond === 'storm' ||
        cond === 'rain' ||
        snapshot.snowfallCmH > 0.02);

    if (wantsSnow && intensity > 0.04) {
      const snowCount = Math.round(320 + intensity * (MAX_SNOW_PARTICLES - 320));
      snowGeo.setDrawRange(0, Math.min(MAX_SNOW_PARTICLES, snowCount));
      snowMat.uniforms.uSnowBotM.value = snowBotM;
      snowMat.uniforms.uSnowTopM.value = snowTopM;
      snowMat.uniforms.uWindDriftWorld.value = 0.22 + Math.min(windKmh, 85) * 0.048;
      snowMat.uniforms.uGustStrength.value = gustStrength;
      snowMat.uniforms.uSpeedScale.value =
        cond === 'storm' ? 1.48 : cond === 'heavy_snow' ? 1.22 : 0.85 + intensity * 0.35;
      snowMat.uniforms.uOpacity.value = 0.74 + intensity * 0.22;
      snowPoints.visible = true;
    } else {
      snowGeo.setDrawRange(0, 0);
      snowPoints.visible = false;
    }

    // Rain volume: strictly BELOW rainSnowLineM down to terrainMinYM
    const rainBotM = terrainMinYM;
    const rainTopM = Math.min(lpn, terrainMaxYM + 280);
    const mountainHasRainZone = rainTopM > rainBotM + 35;
    const wantsRain =
      showPrecip &&
      mountainHasRainZone &&
      (cond === 'rain' ||
        cond === 'storm' ||
        snapshot.rainMmH > 0.05 ||
        ((cond === 'snow' || cond === 'heavy_snow') && terrainMinYM < lpn - 50));

    if (wantsRain && intensity > 0.04) {
      const rainCount = Math.round(160 + intensity * (MAX_RAIN_SEGMENTS - 160));
      rainGeo.setDrawRange(0, Math.min(MAX_RAIN_SEGMENTS, rainCount) * 2);
      rainMat.uniforms.uRainBotM.value = rainBotM;
      rainMat.uniforms.uRainTopM.value = rainTopM;
      rainMat.uniforms.uWindTiltWorld.value = 0.35 + Math.min(windKmh, 85) * 0.062;
      rainMat.uniforms.uGustStrength.value = gustStrength;
      rainMat.uniforms.uSpeedScale.value = cond === 'storm' ? 1.38 : 0.9 + intensity * 0.35;
      rainMat.uniforms.uOpacity.value = 0.36 + intensity * 0.16;
      rainLines.visible = true;
    } else {
      rainGeo.setDrawRange(0, 0);
      rainLines.visible = false;
    }

    // Drifting slope-hugging cloud/mist veil for fog, storm, and heavy snow (`REQ-REND-06`)
    const wantsMist = isFog || cond === 'storm' || cond === 'heavy_snow';
    mistMesh.visible = wantsMist;
    if (wantsMist) {
      const defaultMistElev = terrainMinYM + Math.max(80, (terrainMaxYM - terrainMinYM) * 0.30);
      mistElevM = isFog
        ? defaultMistElev
        : Math.max(
            terrainMinYM + 90,
            Math.min(terrainMaxYM - 120, Number.isFinite(lpn) ? lpn + 60 : defaultMistElev),
          );
      mistMesh.position.y = mistElevM * WORLD_SCALE * exag;
      mistMat.uniforms.uOpacity.value = isFog ? 0.34 : cond === 'storm' ? 0.20 : 0.14;
      mistMat.uniforms.uWindDrift.value = gustStrength;
    }

    active = snowPoints.visible || rainLines.visible || mistMesh.visible;
    group.visible = active;
  };

  const update = (dt: number) => {
    if (!active) return;
    // Clamp dt so tab-switch pauses never cause jumps
    const clampedDt = Math.min(Math.max(dt, 0), 0.1);
    simTime += clampedDt;
    if (snowPoints.visible) snowMat.uniforms.uTime.value = simTime;
    if (rainLines.visible) rainMat.uniforms.uTime.value = simTime;
    if (mistMesh.visible) mistMat.uniforms.uTime.value = simTime;
  };

  const dispose = () => {
    snowGeo.dispose();
    snowMat.dispose();
    rainGeo.dispose();
    rainMat.dispose();
    mistGeo.dispose();
    mistMat.dispose();
  };

  return {
    group,
    setWeather,
    updateExag,
    setVolumeOverride,
    update,
    dispose,
  };
}
