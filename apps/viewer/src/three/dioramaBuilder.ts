// Sculpted 1:1 Metric 3D Diorama Builder (`REQ-3D-03`, `REQ-3D-05`, `REQ-3D-06`, SDD v1.2/v1.3).
// Strict global constant: 1 Three.js unit = 100 real meters (`WORLD_SCALE = 0.01`).
// Invariant: terrain, skirts, runs, lifts, DAG chain, 3D buildings, weather particles,
// geocoded pin beacon, and non-occluding perimeter snowline rim (`localSnowRim`) ALL live
// inside `contentGroup` so they rotate cleanly with `recommended_bearing_deg` and scale
// accurately with `exag` & `align`.

import * as THREE from 'three';
import { sampleHeightmapBilinear } from '../geo/enu';
import type { PisteColorMode, TerrainRenderMode } from '../state';
import type {
  AtmosphereMood,
  BuildingFootprint3D,
  LiveWeatherSnapshot,
  Loaded3DPack,
  PinMarker3D,
  VectorRun3D,
} from '../types';
import { createAlpineForestLayer, type AlpineForestLayer } from './alpineForest';
import { createBuildingsLayer, type BuildingsLayer } from './buildingsMesh';
import type { QualityProfile } from './perfGovernor';
import { createPinBeaconSystem, type PinConnectorTarget } from './pinBeacon';
import { bakeReliefMap } from './reliefPrecompute';
import {
  createAlpineTerrainMaterial,
  createSkirtMaterial,
  syncSkirtMaterialMood,
  syncTerrainMaterialMood,
  syncTerrainQuality,
} from './terrainShader';
import { createWeatherParticlesSystem } from './weatherParticles';

export const WORLD_SCALE = 0.01; // 1 unit = 100 m strictly on X, Y, Z!

export type { PinConnectorTarget } from './pinBeacon';
export type { MoodScenePalette } from './terrainShader';
export { getMoodScenePalette } from './terrainShader';

export interface SummitPointLocal {
  xM: number;
  zM: number;
  elevM: number;
}

export interface BuiltDiorama {
  slug: string;
  pack: Loaded3DPack;
  root: THREE.Group;
  contentGroup: THREE.Group;
  terrainMesh: THREE.Mesh;
  terrainMat: THREE.ShaderMaterial;
  /** 16-bit RG8 NearestFilter GPU heightmap DataTexture (`REQ-REND-01`). */
  heightmapTex: THREE.DataTexture;
  /** LinearFilter RGBA8 precomputed ReliefMap (R=skyAO, G=curvature, B=pisteMask, A=slope; `REQ-REND-02`). */
  reliefMapTex: THREE.DataTexture;
  /** CPU time spent baking `ReliefMap` + heightmap texture in ms (`REQ-PERF-03`). */
  reliefBakeMs: number;
  skirtMesh: THREE.Mesh;
  skirtMat: THREE.ShaderMaterial;
  rimLine: THREE.LineLoop;
  runsLines: THREE.LineSegments;
  liftsLines: THREE.LineSegments;
  dagLine: THREE.Line | null;
  /** Non-occluding dashed cyan perimeter elevation frame along outer diorama rim (`REQ-LIVE-06`). */
  localSnowRim: THREE.LineLoop;
  /** True highest skiable summit point in local metric ENU coordinates (`REQ-3D-11`). */
  summitPointLocal: SummitPointLocal;
  /** Anchor Object3D inside `contentGroup` right above the 3D summit micro-tip for `.summit-tag` CSS2D attachment (`REQ-3D-11`). */
  summitAnchorObj: THREE.Object3D;
  getSummitWorldPosition: (out: THREE.Vector3) => THREE.Vector3;
  /** Opt-in (~1.5 px laser hairline) synchronized golden-amber iso-elevation contour across terrain & plinth skirt (`null` clears; OFF by default, `REQ-3D-12`). */
  setHoverElevation: (elevM: number | null) => void;
  /** Sets plinth strata origin elevation in meters (`0` in Absolute Altitude, `skiable_min_y_m` in Base Aligned; `REQ-3D-11`). */
  setStrataBase: (baseM: number) => void;
  widthWorld: number;
  depthWorld: number;
  updateVerticalExaggeration: (exag: number, floorYWorld: number) => void;
  updateRunColors: (mode: PisteColorMode, snowlineEnabled: boolean, snowlineM: number) => void;
  updateTerrainStyle: (
    mode: TerrainRenderMode,
    lightTheme: boolean,
    snowlineEnabled: boolean,
    snowlineM: number,
    mood?: AtmosphereMood,
  ) => void;
  setHypsometryHighlight: (minM: number | null, maxM: number | null) => void;
  setMood: (mood: AtmosphereMood, lightTheme: boolean) => void;
  setSnowline: (enabled: boolean, snowlineM: number, showPerimeterRim?: boolean) => void;
  /**
   * Drives the 3D terrain Real Ground Snowpack shader layer (`REQ-LIVE-06`), strictly
   * independent of the cyan precipitation Rain-Snow Line (`setSnowline`).
   * Pass `null` to restore standard stylized winter rendering.
   */
  setSnowpack: (snowDepthCm: number | null, gridElevM?: number) => void;
  setBuildings: (footprints: BuildingFootprint3D[] | null) => void;
  getBuildingCount: () => number;
  setWeather: (snapshot: LiveWeatherSnapshot | null) => void;
  setWeatherVolumeOverride: (centerXZWorld: [number, number] | null, widthWorld?: number) => void;
  setForestCap: (maxTrees: number) => void;
  getForestCount: () => number;
  setQualityProfile: (profile: QualityProfile) => void;
  hasActiveEffects: () => boolean;
  setPin: (pin: PinMarker3D | null, nearestRunEnu?: PinConnectorTarget | null) => void;
  getPinWorldPosition: (out: THREE.Vector3) => THREE.Vector3 | null;
  tickEffects: (dt: number, elapsedSec: number) => void;
  dispose: () => void;
}

export function terrainModeToInt(mode: TerrainRenderMode): number {
  if (mode === 'aspect') return 1;
  if (mode === 'hypsometry') return 2;
  return 0;
}

function isBrightTerrainSurface(
  mood: AtmosphereMood,
  lightTheme: boolean,
  _terrainMode: TerrainRenderMode,
): boolean {
  // Overlays (`aspect`, `hypsometry`) composite over the active climate mood (`REQ-VIS-02`),
  // so piste contrast follows the underlying atmosphere mood directly.
  if (mood === 'bluebird_snow' || mood === 'storm_powder') return true;
  if (mood === 'night_ski' || mood === 'alpenglow') return false;
  return lightTheme;
}

function difficultyColor(
  run: VectorRun3D,
  brightSurface: boolean,
): [number, number, number] {
  switch (run.difficulty_normalized) {
    case 't1_beginner':
      return brightSurface ? [0.08, 0.56, 0.25] : [0.13, 0.77, 0.37]; // Crisp alpine green
    case 't2_easy':
      return brightSurface ? [0.11, 0.34, 0.86] : [0.23, 0.51, 0.96]; // Crisp cobalt/azure blue
    case 't3_intermediate':
      return brightSurface ? [0.84, 0.14, 0.16] : [0.94, 0.27, 0.27]; // Crisp vermilion red
    case 't4_advanced':
    case 't5_expert':
      // Deep obsidian slate on bright snow/paper; crisp silver-white on dark alpine/night
      return brightSurface ? [0.06, 0.09, 0.16] : [0.90, 0.93, 0.98];
    case 't6_extreme':
      return brightSurface ? [0.76, 0.48, 0.02] : [0.92, 0.70, 0.03]; // Freeride gold
    default:
      return brightSurface ? [0.32, 0.38, 0.46] : [0.58, 0.64, 0.72];
  }
}

function slopeHeatmapColor(slopeDeg: number): [number, number, number] {
  // Colorblind-safe perceptual progression: <10° cyan -> 10-18° green -> 18-26° gold -> 26-35° orange -> >35° magenta
  if (slopeDeg < 10) return [0.22, 0.74, 0.97];
  if (slopeDeg < 18) return [0.20, 0.83, 0.60];
  if (slopeDeg < 26) return [0.98, 0.80, 0.08];
  if (slopeDeg < 35) return [0.98, 0.45, 0.09];
  return [0.93, 0.28, 0.60];
}

function runColorForMode(
  run: VectorRun3D,
  mode: PisteColorMode,
  brightSurface: boolean,
): [number, number, number] {
  if (mode === 'slope') return slopeHeatmapColor(run.slope_p90_deg);
  if (mode === 'linear_audit') {
    if (run.is_catwalk_suspect) return [0.96, 0.62, 0.04]; // Amber catwalks
    if (run.overlap_factor < 0.85) return [0.66, 0.33, 0.97]; // Violet deduplicated overlaps
    return brightSurface ? [0.02, 0.56, 0.82] : [0.22, 0.78, 0.97]; // Clean 100% effective cyan
  }
  if (mode === 'snowmaking') {
    return run.snowmaking
      ? brightSurface
        ? [0.02, 0.58, 0.84]
        : [0.22, 0.84, 1.0]
      : [0.42, 0.47, 0.54];
  }
  return difficultyColor(run, brightSurface);
}

function skirtHexForMood(mood: AtmosphereMood, lightTheme: boolean): number {
  switch (mood) {
    case 'bluebird_snow':
      return lightTheme ? 0xc5d0dc : 0x243447;
    case 'alpenglow':
      return 0x1e1e38;
    case 'storm_powder':
      return 0x2f3b4a;
    case 'night_ski':
      return 0x0a1224;
    case 'carto_alpine':
    default:
      return lightTheme ? 0xd0d5dd : 0x161f2c;
  }
}

function liftHexForMood(mood: AtmosphereMood, lightTheme: boolean): number {
  switch (mood) {
    case 'bluebird_snow':
    case 'storm_powder':
      return 0x334155;
    case 'alpenglow':
      return 0xa5b4fc;
    case 'night_ski':
      return 0x7dd3fc;
    case 'carto_alpine':
    default:
      return lightTheme ? 0x334155 : 0x94a3b8;
  }
}

function buildSkirtGeometry(
  elevs: Float32Array,
  gridX: number,
  gridZ: number,
  widthWorld: number,
  depthWorld: number,
  exag: number,
  floorYWorld: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const elevsM: number[] = [];

  const invScale = 1.0 / (WORLD_SCALE * Math.max(exag, 1e-4));
  const toX = (ix: number) => -0.5 * widthWorld + (ix / (gridX - 1)) * widthWorld;
  const toZ = (iz: number) => -0.5 * depthWorld + (iz / (gridZ - 1)) * depthWorld;
  const toElevM = (ix: number, iz: number) => elevs[iz * gridX + ix];
  const toY = (ix: number, iz: number) => elevs[iz * gridX + ix] * WORLD_SCALE * exag;

  const pushQuad = (
    x0: number,
    y0: number,
    z0: number,
    e0M: number,
    x1: number,
    y1: number,
    z1: number,
    e1M: number,
    nx: number,
    nz: number,
  ) => {
    const f = Math.min(floorYWorld, Math.min(y0, y1) - 0.15);
    const fElevM = f * invScale;
    // Two triangles forming vertical wall segment with exact real metric elevation (`aElevM`)
    positions.push(x0, y0, z0, x0, f, z0, x1, y1, z1);
    positions.push(x1, y1, z1, x0, f, z0, x1, f, z1);
    elevsM.push(e0M, fElevM, e1M, e1M, fElevM, fElevM);
    for (let k = 0; k < 6; k++) normals.push(nx, 0, nz);
  };

  // North edge (iz = 0, normal -Z)
  for (let ix = 0; ix < gridX - 1; ix++) {
    pushQuad(
      toX(ix + 1),
      toY(ix + 1, 0),
      toZ(0),
      toElevM(ix + 1, 0),
      toX(ix),
      toY(ix, 0),
      toZ(0),
      toElevM(ix, 0),
      0,
      -1,
    );
  }
  // South edge (iz = gridZ - 1, normal +Z)
  for (let ix = 0; ix < gridX - 1; ix++) {
    pushQuad(
      toX(ix),
      toY(ix, gridZ - 1),
      toZ(gridZ - 1),
      toElevM(ix, gridZ - 1),
      toX(ix + 1),
      toY(ix + 1, gridZ - 1),
      toZ(gridZ - 1),
      toElevM(ix + 1, gridZ - 1),
      0,
      1,
    );
  }
  // West edge (ix = 0, normal -X)
  for (let iz = 0; iz < gridZ - 1; iz++) {
    pushQuad(
      toX(0),
      toY(0, iz),
      toZ(iz),
      toElevM(0, iz),
      toX(0),
      toY(0, iz + 1),
      toZ(iz + 1),
      toElevM(0, iz + 1),
      -1,
      0,
    );
  }
  // East edge (ix = gridX - 1, normal +X)
  for (let iz = 0; iz < gridZ - 1; iz++) {
    pushQuad(
      toX(gridX - 1),
      toY(gridX - 1, iz + 1),
      toZ(iz + 1),
      toElevM(gridX - 1, iz + 1),
      toX(gridX - 1),
      toY(gridX - 1, iz),
      toZ(iz),
      toElevM(gridX - 1, iz),
      1,
      0,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aElevM', new THREE.Float32BufferAttribute(elevsM, 1));
  return geo;
}

/**
 * Computes the true highest skiable summit point in local metric ENU coordinates (`REQ-3D-11`):
 * scans all vertices of `pack.vectors.runs` and `pack.vectors.lifts` sampled bilinearly onto
 * `pack.elevations`, falling back to the maximum heightmap grid vertex if vectors are empty.
 */
export function computeSkiableSummitPoint(pack: Loaded3DPack): SummitPointLocal {
  const { manifest, elevations, vectors } = pack;
  const gridX = manifest.heightmap.grid_x;
  const gridZ = manifest.heightmap.grid_z;
  const widthXM = manifest.bounds_m.width_x_m;
  const depthZM = manifest.bounds_m.depth_z_m;
  const halfW = widthXM * 0.5;
  const halfD = depthZM * 0.5;

  let bestXM = 0;
  let bestZM = 0;
  let bestElevM = -Infinity;

  const inspectPoints = (pts: number[]) => {
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const x = pts[i];
      const z = pts[i + 2];
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      if (Math.abs(x) > halfW + 1 || Math.abs(z) > halfD + 1) continue;
      const e = sampleHeightmapBilinear(elevations, gridX, gridZ, widthXM, depthZM, x, z);
      if (e > bestElevM) {
        bestElevM = e;
        bestXM = Math.max(-halfW, Math.min(halfW, x));
        bestZM = Math.max(-halfD, Math.min(halfD, z));
      }
    }
  };

  for (const run of vectors.runs) inspectPoints(run.points);
  for (const lift of vectors.lifts) inspectPoints(lift.points);

  if (Number.isFinite(bestElevM)) {
    return { xM: bestXM, zM: bestZM, elevM: bestElevM };
  }

  // Fallback: highest vertex on heightmap grid
  let maxIdx = 0;
  let maxVal = -Infinity;
  const total = Math.min(elevations.length, gridX * gridZ);
  for (let i = 0; i < total; i++) {
    if (elevations[i] > maxVal) {
      maxVal = elevations[i];
      maxIdx = i;
    }
  }
  const ix = gridX > 0 ? maxIdx % gridX : 0;
  const iz = gridX > 0 ? Math.floor(maxIdx / gridX) : 0;
  return {
    xM: gridX > 1 ? -halfW + (ix / (gridX - 1)) * widthXM : 0,
    zM: gridZ > 1 ? -halfD + (iz / (gridZ - 1)) * depthZM : 0,
    elevM: Number.isFinite(maxVal) ? maxVal : manifest.bounds_m.terrain_max_y_m,
  };
}

export function buildDiorama(
  pack: Loaded3DPack,
  slotColorHex: string,
  opts: {
    exag: number;
    floorYWorld: number;
    colorBy: PisteColorMode;
    terrainMode: TerrainRenderMode;
    mood?: AtmosphereMood;
    lightTheme: boolean;
    snowlineEnabled: boolean;
    snowlineM: number;
    qualityProfile?: QualityProfile;
    /** Maximum instanced 3D conifer budget (`0` skips forest build entirely; `REQ-REND-05`). */
    forestBudget?: number;
  },
): BuiltDiorama {
  const { manifest, elevations, vectors } = pack;
  const gridX = manifest.heightmap.grid_x;
  const gridZ = manifest.heightmap.grid_z;
  const widthWorld = manifest.bounds_m.width_x_m * WORLD_SCALE;
  const depthWorld = manifest.bounds_m.depth_z_m * WORLD_SCALE;

  let currentExag = opts.exag;
  let currentColorBy: PisteColorMode = opts.colorBy;
  let currentTerrainMode: TerrainRenderMode = opts.terrainMode;
  let currentMood: AtmosphereMood = opts.mood ?? 'carto_alpine';
  let currentLightTheme = opts.lightTheme;
  let currentSnowlineEnabled = opts.snowlineEnabled;
  let currentSnowlineM = opts.snowlineM;
  let currentSnowpackActive = false;
  let currentSnowpackCover = 1.0;
  let currentSnowpackBaseM = 0.0;
  let showLocalSnowRim = true;

  const root = new THREE.Group();
  root.name = `diorama:${manifest.slug}`;
  const contentGroup = new THREE.Group();
  root.add(contentGroup);

  // 1. Terrain PlaneGeometry displaced along Y by true metric elevation * WORLD_SCALE * exag
  const terrainGeo = new THREE.PlaneGeometry(widthWorld, depthWorld, gridX - 1, gridZ - 1);
  terrainGeo.rotateX(-Math.PI / 2);
  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  const elevAttr = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i++) {
    const e = elevations[i] ?? manifest.heightmap.min_elev_m;
    elevAttr[i] = e;
    posAttr.setY(i, e * WORLD_SCALE * currentExag);
  }
  terrainGeo.setAttribute('aElevM', new THREE.BufferAttribute(elevAttr, 1));
  terrainGeo.computeVertexNormals();

  // Bake per-diorama 16-bit RG8 heightmap + RGBA8 ReliefMap (< 5 ms CPU, `REQ-REND-01..02`)
  const relief = bakeReliefMap(pack);

  // CRITICAL WebGL invariant: NearestFilter + flipY=false prevents hardware linear wrap spikes on 16-bit RG8!
  const heightmapTex = new THREE.DataTexture(
    relief.heightTexData,
    relief.gridX,
    relief.gridZ,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  heightmapTex.minFilter = THREE.NearestFilter;
  heightmapTex.magFilter = THREE.NearestFilter;
  heightmapTex.wrapS = THREE.ClampToEdgeWrapping;
  heightmapTex.wrapT = THREE.ClampToEdgeWrapping;
  heightmapTex.flipY = false;
  heightmapTex.generateMipmaps = false;
  heightmapTex.needsUpdate = true;

  const reliefMapTex = new THREE.DataTexture(
    relief.reliefTexData,
    relief.gridX,
    relief.gridZ,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  reliefMapTex.minFilter = THREE.LinearFilter;
  reliefMapTex.magFilter = THREE.LinearFilter;
  reliefMapTex.wrapS = THREE.ClampToEdgeWrapping;
  reliefMapTex.wrapT = THREE.ClampToEdgeWrapping;
  reliefMapTex.flipY = false;
  reliefMapTex.generateMipmaps = false;
  reliefMapTex.needsUpdate = true;

  let currentQualityProfile: QualityProfile | null = opts.qualityProfile ?? null;
  let lastWeatherSnapshot: LiveWeatherSnapshot | null = null;

  const terrainMat = createAlpineTerrainMaterial({
    minElevM: manifest.bounds_m.terrain_min_y_m,
    maxElevM: manifest.bounds_m.terrain_max_y_m,
    terrainMode: terrainModeToInt(currentTerrainMode),
    mood: currentMood,
    lightTheme: currentLightTheme,
    exag: currentExag,
    snowlineEnabled: currentSnowlineEnabled,
    snowlineM: currentSnowlineM,
    heightmapTex,
    reliefMapTex,
    gridX: relief.gridX,
    gridZ: relief.gridZ,
    widthXM: manifest.bounds_m.width_x_m,
    depthZM: manifest.bounds_m.depth_z_m,
    heightTexMinM: relief.minElevM,
    heightTexMaxM: relief.maxElevM,
    quality: currentQualityProfile ?? undefined,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  contentGroup.add(terrainMesh);

  // 2. Sculpted architectural side skirts with engraved 500 m / 1,000 m altitude strata (`REQ-3D-11`)
  const skirtGeo = buildSkirtGeometry(
    elevations,
    gridX,
    gridZ,
    widthWorld,
    depthWorld,
    currentExag,
    opts.floorYWorld,
  );
  const skirtMat = createSkirtMaterial({
    baseColorHex: skirtHexForMood(currentMood, currentLightTheme),
    mood: currentMood,
    lightTheme: currentLightTheme,
    strataBaseM: 0.0,
  });
  const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
  contentGroup.add(skirtMesh);

  // 3. Slot-colored architectural perimeter rim at pedestal base
  const rimPts = [
    new THREE.Vector3(-widthWorld / 2, opts.floorYWorld, -depthWorld / 2),
    new THREE.Vector3(widthWorld / 2, opts.floorYWorld, -depthWorld / 2),
    new THREE.Vector3(widthWorld / 2, opts.floorYWorld, depthWorld / 2),
    new THREE.Vector3(-widthWorld / 2, opts.floorYWorld, depthWorld / 2),
  ];
  const rimGeo = new THREE.BufferGeometry().setFromPoints(rimPts);
  const rimMat = new THREE.LineBasicMaterial({ color: new THREE.Color(slotColorHex) });
  const rimLine = new THREE.LineLoop(rimGeo, rimMat);
  contentGroup.add(rimLine);

  // 4. Merged 3D Runs LineSegments (1 draw call for 60 FPS even on 3 Vallées!)
  let totalRunSegVerts = 0;
  for (const r of vectors.runs) {
    const nPts = r.points.length / 3;
    if (nPts >= 2) totalRunSegVerts += (nPts - 1) * 2;
  }
  const runPositions = new Float32Array(totalRunSegVerts * 3);
  const runElevsM = new Float32Array(totalRunSegVerts);
  const runColors = new Float32Array(totalRunSegVerts * 3);
  const runSegmentRunIdx = new Uint32Array(totalRunSegVerts);

  let cursor = 0;
  for (let ri = 0; ri < vectors.runs.length; ri++) {
    const r = vectors.runs[ri];
    const pts = r.points;
    const nPts = pts.length / 3;
    for (let i = 0; i < nPts - 1; i++) {
      for (const k of [i, i + 1]) {
        const x = pts[k * 3] * WORLD_SCALE;
        const yM = pts[k * 3 + 1];
        const z = pts[k * 3 + 2] * WORLD_SCALE;
        runPositions[cursor * 3] = x;
        runPositions[cursor * 3 + 1] = yM * WORLD_SCALE * currentExag;
        runPositions[cursor * 3 + 2] = z;
        runElevsM[cursor] = yM;
        runSegmentRunIdx[cursor] = ri;
        cursor++;
      }
    }
  }

  const runsGeo = new THREE.BufferGeometry();
  runsGeo.setAttribute('position', new THREE.BufferAttribute(runPositions, 3));
  runsGeo.setAttribute('color', new THREE.BufferAttribute(runColors, 3));
  const runsMat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.95,
  });
  const runsLines = new THREE.LineSegments(runsGeo, runsMat);
  contentGroup.add(runsLines);

  // 5. Merged 3D Lifts LineSegments
  let totalLiftVerts = 0;
  for (const l of vectors.lifts) {
    const nPts = l.points.length / 3;
    if (nPts >= 2) totalLiftVerts += (nPts - 1) * 2;
  }
  const liftPositions = new Float32Array(totalLiftVerts * 3);
  const liftElevsM = new Float32Array(totalLiftVerts);
  let lCursor = 0;
  for (const l of vectors.lifts) {
    const pts = l.points;
    const nPts = pts.length / 3;
    for (let i = 0; i < nPts - 1; i++) {
      for (const k of [i, i + 1]) {
        liftPositions[lCursor * 3] = pts[k * 3] * WORLD_SCALE;
        liftPositions[lCursor * 3 + 1] = pts[k * 3 + 1] * WORLD_SCALE * currentExag;
        liftPositions[lCursor * 3 + 2] = pts[k * 3 + 2] * WORLD_SCALE;
        liftElevsM[lCursor] = pts[k * 3 + 1];
        lCursor++;
      }
    }
  }
  const liftsGeo = new THREE.BufferGeometry();
  liftsGeo.setAttribute('position', new THREE.BufferAttribute(liftPositions, 3));
  const liftsMat = new THREE.LineBasicMaterial({
    color: liftHexForMood(currentMood, currentLightTheme),
    transparent: true,
    opacity: 0.65,
  });
  const liftsLines = new THREE.LineSegments(liftsGeo, liftsMat);
  contentGroup.add(liftsLines);

  // 6. Optional Longest Continuous Vertical Drop (DAG) glowing line
  let dagLine: THREE.Line | null = null;
  let dagElevsM: Float32Array | null = null;
  const dagPts = vectors.longest_vertical_chain.points;
  if (dagPts.length >= 6) {
    const n = dagPts.length / 3;
    const pos = new Float32Array(n * 3);
    dagElevsM = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = dagPts[i * 3] * WORLD_SCALE;
      pos[i * 3 + 1] = (dagPts[i * 3 + 1] + 4.0) * WORLD_SCALE * currentExag;
      pos[i * 3 + 2] = dagPts[i * 3 + 2] * WORLD_SCALE;
      dagElevsM[i] = dagPts[i * 3 + 1] + 4.0;
    }
    const dGeo = new THREE.BufferGeometry();
    dGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const dMat = new THREE.LineBasicMaterial({ color: 0xf43f5e, linewidth: 2 });
    dagLine = new THREE.Line(dGeo, dMat);
    dagLine.visible = false;
    contentGroup.add(dagLine);
  }

  // 7. Non-occluding Per-Diorama Rain-Snow Line Perimeter Elevation Frame (`REQ-LIVE-06`)
  // Dashed cyan wireframe ONLY along the outer rectangular rim of the plinth (ZERO interior fill!).
  // Closing point repeated so `computeLineDistances()` produces uniform dash spacing on all 4 edges.
  const snowRimPad = 0.25;
  const snowRimHalfW = widthWorld * 0.5 + snowRimPad;
  const snowRimHalfD = depthWorld * 0.5 + snowRimPad;
  const snowRimPts = [
    new THREE.Vector3(-snowRimHalfW, 0, -snowRimHalfD),
    new THREE.Vector3(snowRimHalfW, 0, -snowRimHalfD),
    new THREE.Vector3(snowRimHalfW, 0, snowRimHalfD),
    new THREE.Vector3(-snowRimHalfW, 0, snowRimHalfD),
    new THREE.Vector3(-snowRimHalfW, 0, -snowRimHalfD),
  ];
  const localSnowRimGeo = new THREE.BufferGeometry().setFromPoints(snowRimPts);
  const localSnowRimMat = new THREE.LineDashedMaterial({
    color: currentLightTheme ? 0x0284c7 : 0x38bdf8,
    dashSize: 2.2,
    gapSize: 1.4,
    transparent: true,
    opacity: 0.9,
  });
  const localSnowRim = new THREE.LineLoop(localSnowRimGeo, localSnowRimMat);
  localSnowRim.name = 'localSnowRim';
  localSnowRim.computeLineDistances();
  localSnowRim.position.y = currentSnowlineM * WORLD_SCALE * currentExag;
  localSnowRim.visible = currentSnowlineEnabled && showLocalSnowRim;
  contentGroup.add(localSnowRim);

  // 8. SDD v1.2 / v1.8 Modules mounted inside `contentGroup` (strictly rotating & scaling with terrain!)
  let buildingsLayer: BuildingsLayer | null = null;
  let forestLayer: AlpineForestLayer | null = null;
  const initialForestBudget = Math.max(0, Math.floor(opts.forestBudget ?? 0));
  let currentForestCap = initialForestBudget;
  let currentWindKmh = 0;

  if (initialForestBudget > 0) {
    forestLayer = createAlpineForestLayer(pack, relief, initialForestBudget);
    forestLayer.updateExag(currentExag);
    forestLayer.updateMood(currentMood, currentLightTheme);
    forestLayer.setMaxCount(currentForestCap);
    forestLayer.setVisible(currentMood !== 'carto_alpine' && currentForestCap > 0);
    contentGroup.add(forestLayer.mesh);
  }

  const weatherParticles = createWeatherParticlesSystem({
    widthWorld,
    depthWorld,
    terrainMinYM: manifest.bounds_m.terrain_min_y_m,
    terrainMaxYM: manifest.bounds_m.terrain_max_y_m,
    exag: currentExag,
  });
  contentGroup.add(weatherParticles.group);

  const pinBeacon = createPinBeaconSystem(currentExag);
  contentGroup.add(pinBeacon.group);

  // 9. True Skiable Summit Micro-Tip & CSS2D Anchor mounted inside `contentGroup` (`REQ-3D-11`)
  const summitPointLocal = computeSkiableSummitPoint(pack);
  const tipStemH = Math.max(0.85, Math.min(2.6, Math.max(widthWorld, depthWorld) * 0.016));
  const tipRadius = Math.max(0.2, tipStemH * 0.16);

  const summitTipGroup = new THREE.Group();
  summitTipGroup.name = 'summitTipGroup';
  summitTipGroup.position.set(
    summitPointLocal.xM * WORLD_SCALE,
    summitPointLocal.elevM * WORLD_SCALE * currentExag,
    summitPointLocal.zM * WORLD_SCALE,
  );

  const summitStemGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, tipStemH, 0),
  ]);
  const summitStemMat = new THREE.LineBasicMaterial({
    color: isBrightTerrainSurface(currentMood, currentLightTheme, currentTerrainMode)
      ? 0x0f172a
      : 0xe2e8f0,
    transparent: true,
    opacity: 0.72,
  });
  const summitStemLine = new THREE.Line(summitStemGeo, summitStemMat);
  summitTipGroup.add(summitStemLine);

  const summitTipGeo = new THREE.OctahedronGeometry(tipRadius, 0);
  const summitTipMat = new THREE.MeshBasicMaterial({
    color: isBrightTerrainSurface(currentMood, currentLightTheme, currentTerrainMode)
      ? 0x0f172a
      : 0xf8fafc,
  });
  const summitTipMesh = new THREE.Mesh(summitTipGeo, summitTipMat);
  summitTipMesh.position.y = tipStemH;
  summitTipGroup.add(summitTipMesh);

  const summitAnchorObj = new THREE.Object3D();
  summitAnchorObj.name = 'summitAnchor';
  summitAnchorObj.position.set(0, tipStemH + tipRadius * 1.6, 0);
  summitTipGroup.add(summitAnchorObj);
  contentGroup.add(summitTipGroup);

  // Helper: refresh merged run vertex colors with mood-adaptive obsidian/night-glow contrast
  const refreshRunColors = () => {
    const colAttr = runsGeo.attributes.color as THREE.BufferAttribute;
    const brightSurface = isBrightTerrainSurface(
      currentMood,
      currentLightTheme,
      currentTerrainMode,
    );
    const nightGlow = currentMood === 'night_ski';

    for (let v = 0; v < totalRunSegVerts; v++) {
      const run = vectors.runs[runSegmentRunIdx[v]];
      let [r, g, b] = runColorForMode(run, currentColorBy, brightSurface);

      if (nightGlow) {
        // Gentle illuminated night-ski glow across moonlit indigo terrain (`REQ-MOOD-02`)
        r = Math.min(1.0, r * 1.18 + 0.12);
        g = Math.min(1.0, g * 1.18 + 0.12);
        b = Math.min(1.0, b * 1.18 + 0.14);
      }

      if (currentSnowlineEnabled && runElevsM[v] < currentSnowlineM) {
        // Gentle dimming keeps lower pistes 100% legible while indicating below-LPN zone (`REQ-LIVE-06`)
        const dim = brightSurface ? 0.62 : 0.58;
        r *= dim;
        g *= dim;
        b *= dim;
      }
      colAttr.setXYZ(v, r, g, b);
    }
    colAttr.needsUpdate = true;
  };
  refreshRunColors();

  const syncLocalSnowRimVisual = () => {
    localSnowRim.visible = currentSnowlineEnabled && showLocalSnowRim;
    localSnowRim.position.y = currentSnowlineM * WORLD_SCALE * currentExag;
    const bright = isBrightTerrainSurface(currentMood, currentLightTheme, currentTerrainMode);
    localSnowRimMat.color.setHex(bright ? 0x0284c7 : 0x38bdf8);
    localSnowRimMat.opacity = bright ? 0.92 : 0.88;
    summitStemMat.color.setHex(bright ? 0x0f172a : 0xe2e8f0);
    summitTipMat.color.setHex(bright ? 0x0f172a : 0xf8fafc);
  };

  const updateRunColors = (
    mode: PisteColorMode,
    snowlineEnabled: boolean,
    snowlineM: number,
  ) => {
    currentColorBy = mode;
    currentSnowlineEnabled = snowlineEnabled;
    currentSnowlineM = snowlineM;
    refreshRunColors();
  };

  const updateVerticalExaggeration = (exag: number, floorYWorld: number) => {
    currentExag = exag;

    const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < tPos.count; i++) {
      tPos.setY(i, elevAttr[i] * WORLD_SCALE * exag);
    }
    tPos.needsUpdate = true;
    terrainGeo.computeVertexNormals();
    terrainMat.uniforms.uExag.value = exag;

    const rPos = runsGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < totalRunSegVerts; i++) {
      rPos.setY(i, runElevsM[i] * WORLD_SCALE * exag);
    }
    rPos.needsUpdate = true;

    const lPos = liftsGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < totalLiftVerts; i++) {
      lPos.setY(i, liftElevsM[i] * WORLD_SCALE * exag);
    }
    lPos.needsUpdate = true;

    if (dagLine && dagElevsM) {
      const dPos = dagLine.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < dagElevsM.length; i++) {
        dPos.setY(i, dagElevsM[i] * WORLD_SCALE * exag);
      }
      dPos.needsUpdate = true;
    }

    // Rebuild side skirts + rim to cleanly sit on `floorYWorld`
    skirtMesh.geometry.dispose();
    skirtMesh.geometry = buildSkirtGeometry(
      elevations,
      gridX,
      gridZ,
      widthWorld,
      depthWorld,
      exag,
      floorYWorld,
    );
    const rimPos = rimLine.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < rimPos.count; i++) rimPos.setY(i, floorYWorld);
    rimPos.needsUpdate = true;

    // Synchronize all v1.2/v1.3/v1.4/v1.8 layers cleanly with `exag`
    localSnowRim.position.y = currentSnowlineM * WORLD_SCALE * exag;
    summitTipGroup.position.y = summitPointLocal.elevM * WORLD_SCALE * exag;
    buildingsLayer?.updateExag(exag);
    forestLayer?.updateExag(exag);
    weatherParticles.updateExag(exag);
    pinBeacon.updateExag(exag);
  };

  const syncForestVisibility = () => {
    if (!forestLayer) return;
    forestLayer.setVisible(currentMood !== 'carto_alpine' && currentForestCap > 0);
  };

  const setMood = (mood: AtmosphereMood, lightTheme: boolean) => {
    currentMood = mood;
    currentLightTheme = lightTheme;
    syncTerrainMaterialMood(terrainMat, mood, lightTheme);
    syncSkirtMaterialMood(skirtMat, skirtHexForMood(mood, lightTheme), mood, lightTheme);
    liftsMat.color.setHex(liftHexForMood(mood, lightTheme));
    liftsMat.opacity = mood === 'night_ski' ? 0.52 : mood === 'bluebird_snow' ? 0.72 : 0.65;
    buildingsLayer?.updateMood(mood, lightTheme);
    forestLayer?.updateMood(mood, lightTheme);
    syncForestVisibility();
    syncLocalSnowRimVisual();
    refreshRunColors();
  };

  const setSnowline = (enabled: boolean, snowlineM: number, showPerimeterRim = true) => {
    currentSnowlineEnabled = enabled;
    currentSnowlineM = snowlineM;
    showLocalSnowRim = showPerimeterRim;
    terrainMat.uniforms.uSnowlineEnabled.value = enabled ? 1 : 0;
    terrainMat.uniforms.uSnowlineM.value = snowlineM;
    buildingsLayer?.updateSnowline(enabled, snowlineM);
    syncLocalSnowRimVisual();
    refreshRunColors();
  };

  const setSnowpack = (snowDepthCm: number | null, gridElevM?: number) => {
    if (snowDepthCm === null || !Number.isFinite(snowDepthCm)) {
      currentSnowpackActive = false;
      currentSnowpackCover = 1.0;
      currentSnowpackBaseM = 0.0;
      terrainMat.uniforms.uSnowpackActive.value = 0.0;
      terrainMat.uniforms.uSnowpackCover.value = 1.0;
      terrainMat.uniforms.uSnowpackBaseM.value = 0.0;
      forestLayer?.updateSnowpack(false, 1.0, 0.0);
      buildingsLayer?.updateSnowpack(false, 1.0, 0.0);
      return;
    }

    const depthCm = Math.max(0, snowDepthCm);
    const cover = Math.max(0, Math.min(1, depthCm / 60));

    const fallbackElevM =
      typeof manifest.metrics?.elevation_p50_m === 'number' &&
      Number.isFinite(manifest.metrics.elevation_p50_m) &&
      manifest.metrics.elevation_p50_m > 0
        ? manifest.metrics.elevation_p50_m
        : (manifest.bounds_m.skiable_min_y_m + manifest.bounds_m.skiable_max_y_m) * 0.5;
    const refElevM =
      typeof gridElevM === 'number' && Number.isFinite(gridElevM) ? gridElevM : fallbackElevM;

    // Alpine snowpack depth gradient (~12.5 cm per 100 m -> ~8 m per cm below model grid elevation).
    // At 0 cm, place base well above summit and set cover = 0.0 so entire terrain shows bare ground.
    const baseM =
      depthCm <= 0
        ? manifest.bounds_m.terrain_max_y_m + 500
        : Math.max(0, refElevM - Math.min(depthCm, 200) * 8.0);

    currentSnowpackActive = true;
    currentSnowpackCover = cover;
    currentSnowpackBaseM = baseM;
    terrainMat.uniforms.uSnowpackActive.value = 1.0;
    terrainMat.uniforms.uSnowpackCover.value = cover;
    terrainMat.uniforms.uSnowpackBaseM.value = baseM;
    forestLayer?.updateSnowpack(true, cover, baseM);
    buildingsLayer?.updateSnowpack(true, cover, baseM);
  };

  const updateTerrainStyle = (
    mode: TerrainRenderMode,
    lightTheme: boolean,
    snowlineEnabled: boolean,
    snowlineM: number,
    mood?: AtmosphereMood,
  ) => {
    currentTerrainMode = mode;
    currentLightTheme = lightTheme;
    currentSnowlineEnabled = snowlineEnabled;
    currentSnowlineM = snowlineM;
    if (mood !== undefined) {
      currentMood = mood;
    }

    terrainMat.uniforms.uTerrainMode.value = terrainModeToInt(mode);
    syncTerrainMaterialMood(terrainMat, currentMood, lightTheme);
    terrainMat.uniforms.uSnowlineEnabled.value = snowlineEnabled ? 1 : 0;
    terrainMat.uniforms.uSnowlineM.value = snowlineM;

    syncSkirtMaterialMood(
      skirtMat,
      skirtHexForMood(currentMood, lightTheme),
      currentMood,
      lightTheme,
    );
    liftsMat.color.setHex(liftHexForMood(currentMood, lightTheme));
    liftsMat.opacity =
      currentMood === 'night_ski' ? 0.52 : currentMood === 'bluebird_snow' ? 0.72 : 0.65;
    buildingsLayer?.updateMood(currentMood, lightTheme);
    buildingsLayer?.updateSnowline(snowlineEnabled, snowlineM);
    forestLayer?.updateMood(currentMood, lightTheme);
    syncForestVisibility();
    syncLocalSnowRimVisual();
    refreshRunColors();
  };

  const setHypsometryHighlight = (minM: number | null, maxM: number | null) => {
    terrainMat.uniforms.uBandMin.value = minM ?? -99999.0;
    terrainMat.uniforms.uBandMax.value = maxM ?? -99999.0;
  };

  const setHoverElevation = (elevM: number | null) => {
    const val = elevM !== null && Number.isFinite(elevM) ? elevM : -1.0;
    terrainMat.uniforms.uHoverElevM.value = val;
    skirtMat.uniforms.uHoverElevM.value = val;
  };

  const setStrataBase = (baseM: number) => {
    skirtMat.uniforms.uStrataBaseM.value = Number.isFinite(baseM) ? baseM : 0.0;
  };

  const getSummitWorldPosition = (out: THREE.Vector3): THREE.Vector3 => {
    root.updateWorldMatrix(true, false);
    summitAnchorObj.getWorldPosition(out);
    return out;
  };

  const setBuildings = (footprints: BuildingFootprint3D[] | null) => {
    if (buildingsLayer) {
      contentGroup.remove(buildingsLayer.mesh);
      buildingsLayer.dispose();
      buildingsLayer = null;
    }
    if (!footprints || (footprints.length === 0 && vectors.lifts.length === 0)) return;

    buildingsLayer = createBuildingsLayer(footprints, pack, {
      exag: currentExag,
      mood: currentMood,
      lightTheme: currentLightTheme,
      snowlineEnabled: currentSnowlineEnabled,
      snowlineM: currentSnowlineM,
      lifts: vectors.lifts,
      snowpack: {
        active: currentSnowpackActive,
        cover: currentSnowpackCover,
        baseM: currentSnowpackBaseM,
      },
    });
    contentGroup.add(buildingsLayer.mesh);
  };

  const getBuildingCount = (): number => buildingsLayer?.buildingCount ?? 0;

  const applyWeatherParticleBudget = () => {
    if (!currentQualityProfile) return;
    for (const child of weatherParticles.group.children) {
      if (child instanceof THREE.Points) {
        const currentCount = child.geometry.drawRange.count;
        if (currentCount > currentQualityProfile.maxSnowParticles) {
          child.geometry.setDrawRange(0, currentQualityProfile.maxSnowParticles);
        }
      } else if (child instanceof THREE.LineSegments) {
        const maxVerts = currentQualityProfile.maxRainParticles * 2;
        if (child.geometry.drawRange.count > maxVerts) {
          child.geometry.setDrawRange(0, maxVerts);
        }
      }
    }
  };

  const setWeather = (snapshot: LiveWeatherSnapshot | null) => {
    lastWeatherSnapshot = snapshot;
    weatherParticles.setWeather(snapshot, currentExag);
    applyWeatherParticleBudget();

    // Wet surface specular below LPN during active rainfall / storm (`REQ-REND-06`)
    let wetness = 0.0;
    if (snapshot) {
      const cond = snapshot.condition;
      const rainRate = Math.max(0, snapshot.rainMmH || 0);
      if (cond === 'storm') {
        wetness = Math.max(0.75, Math.min(1.0, rainRate / 3.5));
      } else if (cond === 'rain' || rainRate > 0.1) {
        wetness = Math.max(0.55, Math.min(1.0, rainRate / 3.5));
      }
    }
    terrainMat.uniforms.uRainWetness.value = wetness;
    currentWindKmh = snapshot ? Math.max(0, snapshot.windSpeedKmh || 0) : 0;
    forestLayer?.updateWind(currentWindKmh, 0);
  };

  const setWeatherVolumeOverride = (
    centerXZWorld: [number, number] | null,
    overrideWidthWorld?: number,
  ) => {
    weatherParticles.setVolumeOverride(centerXZWorld, overrideWidthWorld);
  };

  const setForestCap = (maxTrees: number) => {
    currentForestCap = Math.max(0, Math.floor(maxTrees));
    if (forestLayer) {
      forestLayer.setMaxCount(currentForestCap);
      syncForestVisibility();
    }
  };

  const getForestCount = (): number =>
    forestLayer && forestLayer.mesh.visible ? forestLayer.activeInstances : 0;

  const setQualityProfile = (profile: QualityProfile) => {
    currentQualityProfile = profile;
    syncTerrainQuality(terrainMat, profile);
    if (lastWeatherSnapshot) {
      weatherParticles.setWeather(lastWeatherSnapshot, currentExag);
      applyWeatherParticleBudget();
    }
  };

  const hasActiveEffects = (): boolean =>
    weatherParticles.group.visible ||
    pinBeacon.group.visible ||
    (Boolean(forestLayer && forestLayer.mesh.visible && forestLayer.activeInstances > 0) &&
      currentWindKmh >= 22);

  const setPin = (pin: PinMarker3D | null, nearestRunEnu?: PinConnectorTarget | null) => {
    pinBeacon.setPin(pin, nearestRunEnu);
  };

  const getPinWorldPosition = (out: THREE.Vector3): THREE.Vector3 | null =>
    pinBeacon.getPinWorldPosition(out);

  const tickEffects = (dt: number, elapsedSec: number) => {
    weatherParticles.update(dt);
    pinBeacon.update(elapsedSec);
    if (forestLayer && forestLayer.mesh.visible && currentWindKmh > 0) {
      forestLayer.updateWind(currentWindKmh, elapsedSec);
    }
  };

  const dispose = () => {
    terrainGeo.dispose();
    terrainMat.dispose();
    heightmapTex.dispose();
    reliefMapTex.dispose();
    skirtMesh.geometry.dispose();
    skirtMat.dispose();
    rimGeo.dispose();
    rimMat.dispose();
    runsGeo.dispose();
    runsMat.dispose();
    liftsGeo.dispose();
    liftsMat.dispose();
    localSnowRimGeo.dispose();
    localSnowRimMat.dispose();
    summitStemGeo.dispose();
    summitStemMat.dispose();
    summitTipGeo.dispose();
    summitTipMat.dispose();
    if (dagLine) {
      dagLine.geometry.dispose();
      (dagLine.material as THREE.Material).dispose();
    }
    if (buildingsLayer) {
      contentGroup.remove(buildingsLayer.mesh);
      buildingsLayer.dispose();
      buildingsLayer = null;
    }
    if (forestLayer) {
      contentGroup.remove(forestLayer.mesh);
      forestLayer.dispose();
      forestLayer = null;
    }
    weatherParticles.dispose();
    pinBeacon.dispose();
  };

  return {
    slug: manifest.slug,
    pack,
    root,
    contentGroup,
    terrainMesh,
    terrainMat,
    heightmapTex,
    reliefMapTex,
    reliefBakeMs: relief.bakeMs,
    skirtMesh,
    skirtMat,
    rimLine,
    runsLines,
    liftsLines,
    dagLine,
    localSnowRim,
    summitPointLocal,
    summitAnchorObj,
    getSummitWorldPosition,
    setHoverElevation,
    setStrataBase,
    widthWorld,
    depthWorld,
    updateVerticalExaggeration,
    updateRunColors,
    updateTerrainStyle,
    setHypsometryHighlight,
    setMood,
    setSnowline,
    setSnowpack,
    setBuildings,
    getBuildingCount,
    setWeather,
    setWeatherVolumeOverride,
    setForestCap,
    getForestCount,
    setQualityProfile,
    hasActiveEffects,
    setPin,
    getPinWorldPosition,
    tickEffects,
    dispose,
  };
}
