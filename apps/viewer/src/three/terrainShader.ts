// Custom GLSL Alpine Cartography Terrain Shader (`REQ-3D-05`, `REQ-3D-06`).
// Features: directional alpine hillshade, fwidth() anti-aliased 100 m & 500 m contour lines,
// 3 terrain modes (Alpine Topo / Aspect N-S / Hypsometry), live interactive Snowline cut,
// and interactive 200 m Hypsometry Band highlight for Explore Solo mode.

import * as THREE from 'three';

const VERTEX_SHADER = /* glsl */ `
  attribute float aElevM;
  varying float vElevM;
  varying vec3 vWorldNormal;
  varying vec3 vLocalNormal;

  void main() {
    vElevM = aElevM;
    vLocalNormal = normalize(normal);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform int uTerrainMode;      // 0 = alpine_topo, 1 = aspect, 2 = hypsometry
  uniform int uLightTheme;       // 0 = dark alpine, 1 = topo paper light
  uniform int uSnowlineEnabled;  // 0 or 1
  uniform float uSnowlineM;      // rain-snow line elevation in meters
  uniform float uMinElevM;
  uniform float uMaxElevM;
  uniform float uBandMin;        // > -1e5 when hovering a 200m hypsometry bar
  uniform float uBandMax;

  varying float vElevM;
  varying vec3 vWorldNormal;
  varying vec3 vLocalNormal;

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

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 sunDir = normalize(vec3(0.55, 0.72, 0.42));
    vec3 fillDir = normalize(vec3(-0.45, 0.55, -0.55));

    float diff = max(dot(n, sunDir), 0.0);
    float fill = max(dot(n, fillDir), 0.0);
    float shade = 0.42 + 0.52 * diff + 0.14 * fill;

    // Normalized elevation factor in [0, 1]
    float tElev = clamp((vElevM - uMinElevM) / max(uMaxElevM - uMinElevM, 1.0), 0.0, 1.0);
    float slopeFactor = clamp(1.0 - n.y, 0.0, 1.0);

    vec3 baseColor;
    if (uTerrainMode == 1) {
      // Aspect mode: North (-Z in Three.js) = glacier cyan, South (+Z) = warm amber
      vec2 horiz = vLocalNormal.xz;
      float hLen = length(horiz);
      float northness = hLen > 0.04 ? (-horiz.y / hLen) : 0.0; // -1 = South, +1 = North
      vec3 southCol = vec3(0.84, 0.47, 0.19);
      vec3 neutralCol = uLightTheme == 1 ? vec3(0.76, 0.78, 0.80) : vec3(0.32, 0.37, 0.44);
      vec3 northCol = vec3(0.20, 0.68, 0.92);
      baseColor = northness >= 0.0
        ? mix(neutralCol, northCol, northness * smoothstep(0.03, 0.25, slopeFactor))
        : mix(neutralCol, southCol, -northness * smoothstep(0.03, 0.25, slopeFactor));
    } else if (uTerrainMode == 2) {
      baseColor = hypsometricRamp(vElevM);
    } else {
      // Alpine Cartography (Swisstopo-inspired crisp relief)
      if (uLightTheme == 1) {
        vec3 valley = vec3(0.82, 0.85, 0.82);
        vec3 ridge = vec3(0.95, 0.96, 0.97);
        vec3 cliff = vec3(0.58, 0.60, 0.63);
        baseColor = mix(valley, ridge, smoothstep(0.0, 0.85, tElev));
        baseColor = mix(baseColor, cliff, smoothstep(0.28, 0.62, slopeFactor) * 0.55);
      } else {
        vec3 valley = vec3(0.15, 0.20, 0.26);
        vec3 midSlope = vec3(0.27, 0.34, 0.42);
        vec3 highSnow = vec3(0.56, 0.64, 0.73);
        vec3 rockCliff = vec3(0.20, 0.23, 0.28);
        baseColor = mix(valley, midSlope, smoothstep(0.0, 0.55, tElev));
        baseColor = mix(baseColor, highSnow, smoothstep(0.45, 0.98, tElev));
        baseColor = mix(baseColor, rockCliff, smoothstep(0.30, 0.65, slopeFactor) * 0.55);
      }
    }

    vec3 col = baseColor * shade;

    // Anti-aliased topographic contours: fine 100 m + bold 500 m
    float c100 = contourLine(vElevM, 100.0, 1.05);
    float c500 = contourLine(vElevM, 500.0, 1.75);
    vec3 contourCol = uLightTheme == 1 ? vec3(0.34, 0.40, 0.46) : vec3(0.68, 0.78, 0.88);
    col = mix(col, contourCol, c100 * (uLightTheme == 1 ? 0.22 : 0.14));
    col = mix(col, contourCol, c500 * (uLightTheme == 1 ? 0.45 : 0.34));

    // Interactive Snowline cut
    if (uSnowlineEnabled == 1) {
      if (vElevM < uSnowlineM) {
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        vec3 dryCol = uLightTheme == 1
          ? vec3(luma * 0.82 + 0.06, luma * 0.74 + 0.04, luma * 0.66)
          : vec3(luma * 0.52 + 0.05, luma * 0.45 + 0.03, luma * 0.40 + 0.02);
        col = mix(col, dryCol, 0.78);
      } else {
        col = mix(col, vec3(0.86, 0.95, 1.0), 0.12);
      }
      // Crisp glowing isotherm band right at uSnowlineM
      float distLine = abs(vElevM - uSnowlineM) / max(fwidth(vElevM), 1.0);
      float iso = 1.0 - smoothstep(0.0, 2.2, distLine);
      col = mix(col, vec3(0.22, 0.82, 1.0), iso * 0.95);
    }

    // Interactive 200 m Hypsometry band highlight (Explore Solo hover)
    if (uBandMin > -10000.0 && vElevM >= uBandMin && vElevM <= uBandMax) {
      col = mix(col, vec3(0.22, 0.76, 1.0), 0.45);
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createAlpineTerrainMaterial(params: {
  minElevM: number;
  maxElevM: number;
  terrainMode: number;
  lightTheme: boolean;
  snowlineEnabled: boolean;
  snowlineM: number;
}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uTerrainMode: { value: params.terrainMode },
      uLightTheme: { value: params.lightTheme ? 1 : 0 },
      uSnowlineEnabled: { value: params.snowlineEnabled ? 1 : 0 },
      uSnowlineM: { value: params.snowlineM },
      uMinElevM: { value: params.minElevM },
      uMaxElevM: { value: params.maxElevM },
      uBandMin: { value: -99999.0 },
      uBandMax: { value: -99999.0 },
    },
    side: THREE.FrontSide,
  });
}
