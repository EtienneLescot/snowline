// Per-Diorama GPU Weather Particle System (`REQ-LIVE-04`).
// Bounded strictly to each diorama's exact `widthWorld × depthWorld` footprint inside `contentGroup`:
// - `THREE.Points` soft GLSL snowflakes strictly ABOVE that diorama's `rainSnowLineM` (respecting `exag`)
// - `THREE.LineSegments` angled falling rain streaks strictly BELOW `rainSnowLineM`
// - Subtle drifting valley mist veil when condition is `'fog'`
// - Zero per-frame heap allocations in `update(dt)` (100% GPU-driven kinematics!).

import * as THREE from 'three';
import type { LiveWeatherSnapshot, WeatherCondition } from '../types';

const WORLD_SCALE = 0.01;
const MAX_SNOW_PARTICLES = 1200;
const MAX_RAIN_SEGMENTS = 600;

export interface WeatherParticlesSystem {
  group: THREE.Group;
  setWeather: (snapshot: LiveWeatherSnapshot | null, exag: number) => void;
  updateExag: (exag: number) => void;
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
  uniform float uWindDriftWorld;
  uniform float uSpeedScale;
  uniform float uPixelRatio;

  varying float vAlpha;

  void main() {
    float spanM = max(uSnowTopM - uSnowBotM, 80.0);
    float fallSpeedM = mix(24.0, 54.0, aSeed.y) * uSpeedScale;
    float fracY = 1.0 - fract(position.y + (uTime * fallSpeedM) / spanM);
    float yM = uSnowBotM + fracY * spanM;

    float phase = aSeed.z * 6.2831853;
    float flutterX = sin(uTime * (1.1 + aSeed.y * 0.9) + phase) * 0.45;
    float flutterZ = cos(uTime * (0.9 + aSeed.x * 0.8) + phase * 1.3) * 0.35;

    float safeW = max(uWidthWorld, 1.0);
    float safeD = max(uDepthWorld, 1.0);
    float halfW = safeW * 0.5;
    float halfD = safeD * 0.5;
    float rawX = position.x + uTime * uWindDriftWorld * (0.7 + 0.6 * aSeed.y) + flutterX;
    float rawZ = position.z + uTime * uWindDriftWorld * 0.35 * (0.7 + 0.6 * aSeed.x) + flutterZ;

    float wrappedX = mod(rawX + halfW, safeW) - halfW;
    float wrappedZ = mod(rawZ + halfD, safeD) - halfD;

    // Softly fade in at upper ceiling and softly melt out at rainSnowLineM / terrain floor
    float edgeFade = smoothstep(0.0, 0.14, fracY) * smoothstep(1.0, 0.86, fracY);
    vAlpha = edgeFade * mix(0.58, 0.92, aSeed.x);

    vec3 localPos = vec3(wrappedX, yM * 0.01 * uExag, wrappedZ);
    vec4 mvPos = modelViewMatrix * vec4(localPos, 1.0);
    gl_Position = projectionMatrix * mvPos;

    float baseSize = mix(2.4, 5.2, aSeed.x);
    float distScale = 190.0 / max(-mvPos.z, 12.0);
    gl_PointSize = clamp(baseSize * distScale, 1.6, 8.8) * uPixelRatio;
  }
`;

const SNOW_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  varying float vAlpha;

  void main() {
    vec2 c = gl_PointCoord - vec2(0.5);
    float r2 = dot(c, c);
    if (r2 > 0.25) discard;
    float soft = 1.0 - smoothstep(0.04, 0.25, r2);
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
  uniform float uWindTiltWorld;
  uniform float uSpeedScale;

  varying float vAlpha;

  void main() {
    float spanM = max(uRainTopM - uRainBotM, 40.0);
    float fallSpeedM = mix(115.0, 195.0, aSeed.y) * uSpeedScale;
    float fracY = 1.0 - fract(position.y + (uTime * fallSpeedM) / spanM);
    float yM = uRainBotM + fracY * spanM;

    float streakLenM = mix(28.0, 56.0, aSeed.x);
    float isTail = aSeed.z;
    // Clamp streak top strictly below uRainTopM so rain never peeks above rainSnowLineM
    float vertYM = clamp(yM + isTail * streakLenM, uRainBotM, uRainTopM);

    float safeW = max(uWidthWorld, 1.0);
    float safeD = max(uDepthWorld, 1.0);
    float halfW = safeW * 0.5;
    float halfD = safeD * 0.5;
    float rawX = position.x + uTime * uWindTiltWorld * 1.4;
    float rawZ = position.z + uTime * uWindTiltWorld * 0.45;
    float wrappedX = mod(rawX + halfW, safeW) - halfW;
    float wrappedZ = mod(rawZ + halfD, safeD) - halfD;

    // Tilt upper end of rain streak opposite to wind direction
    float tiltFactor = isTail * (streakLenM * 0.01) * clamp(uWindTiltWorld * 0.25, 0.06, 0.55);
    float xFinal = wrappedX - tiltFactor;
    float zFinal = wrappedZ - tiltFactor * 0.3;

    float edgeFade = smoothstep(0.0, 0.14, fracY) * smoothstep(1.0, 0.85, fracY);
    vAlpha = edgeFade * mix(0.85, 0.25, isTail);

    vec3 localPos = vec3(xFinal, vertYM * 0.01 * uExag, zFinal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
  }
`;

const RAIN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  varying float vAlpha;

  void main() {
    gl_FragColor = vec4(0.49, 0.83, 0.99, vAlpha * uOpacity);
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
    vec2 p = vUv * 4.2 + vec2(uTime * 0.035, uTime * 0.018);
    float wisp = noise2D(p) * 0.65 + noise2D(p * 2.1 - vec2(uTime * 0.02, 0.0)) * 0.35;
    vec2 d = (vUv - 0.5) * 2.0;
    float edgeMask = 1.0 - smoothstep(0.45, 1.0, length(d));
    float alpha = edgeMask * smoothstep(0.25, 0.85, wisp) * uOpacity;
    gl_FragColor = vec4(0.84, 0.89, 0.95, alpha);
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
      uWindDriftWorld: { value: 0.4 },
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
      uWindTiltWorld: { value: 0.6 },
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

  // 3. Subtle Low Valley Mist Veil for `fog` condition
  const mistGeo = new THREE.PlaneGeometry(widthWorld * 0.96, depthWorld * 0.96);
  mistGeo.rotateX(-Math.PI / 2);
  const mistMat = new THREE.ShaderMaterial({
    vertexShader: MIST_VERTEX_SHADER,
    fragmentShader: MIST_FRAGMENT_SHADER,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.32 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mistMesh = new THREE.Mesh(mistGeo, mistMat);
  const mistElevM = terrainMinYM + Math.max(80, (terrainMaxYM - terrainMinYM) * 0.28);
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
      const snowCount = Math.round(300 + intensity * (MAX_SNOW_PARTICLES - 300));
      snowGeo.setDrawRange(0, Math.min(MAX_SNOW_PARTICLES, snowCount));
      snowMat.uniforms.uSnowBotM.value = snowBotM;
      snowMat.uniforms.uSnowTopM.value = snowTopM;
      snowMat.uniforms.uWindDriftWorld.value = 0.22 + Math.min(windKmh, 80) * 0.045;
      snowMat.uniforms.uSpeedScale.value =
        cond === 'storm' ? 1.45 : cond === 'heavy_snow' ? 1.2 : 0.85 + intensity * 0.35;
      snowMat.uniforms.uOpacity.value = 0.72 + intensity * 0.22;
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
      const rainCount = Math.round(150 + intensity * (MAX_RAIN_SEGMENTS - 150));
      rainGeo.setDrawRange(0, Math.min(MAX_RAIN_SEGMENTS, rainCount) * 2);
      rainMat.uniforms.uRainBotM.value = rainBotM;
      rainMat.uniforms.uRainTopM.value = rainTopM;
      rainMat.uniforms.uWindTiltWorld.value = 0.35 + Math.min(windKmh, 80) * 0.06;
      rainMat.uniforms.uSpeedScale.value = cond === 'storm' ? 1.35 : 0.9 + intensity * 0.35;
      rainMat.uniforms.uOpacity.value = 0.34 + intensity * 0.16;
      rainLines.visible = true;
    } else {
      rainGeo.setDrawRange(0, 0);
      rainLines.visible = false;
    }

    // Low mist veil for foggy weather
    mistMesh.visible = isFog;
    if (isFog) {
      mistMat.uniforms.uOpacity.value = 0.34;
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
    update,
    dispose,
  };
}
