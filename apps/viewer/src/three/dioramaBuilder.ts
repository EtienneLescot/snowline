// Sculpted 1:1 Metric 3D Diorama Builder (`REQ-3D-03`, `REQ-3D-05`, `REQ-3D-06`).
// Strict global constant: 1 Three.js unit = 100 real meters (`WORLD_SCALE = 0.01`).

import * as THREE from 'three';
import type { PisteColorMode, TerrainRenderMode } from '../state';
import type { Loaded3DPack, VectorRun3D } from '../types';
import { createAlpineTerrainMaterial } from './terrainShader';

export const WORLD_SCALE = 0.01; // 1 unit = 100 m strictly on X, Y, Z!

export interface BuiltDiorama {
  slug: string;
  pack: Loaded3DPack;
  root: THREE.Group;
  contentGroup: THREE.Group;
  terrainMesh: THREE.Mesh;
  terrainMat: THREE.ShaderMaterial;
  skirtMesh: THREE.Mesh;
  rimLine: THREE.LineLoop;
  runsLines: THREE.LineSegments;
  liftsLines: THREE.LineSegments;
  dagLine: THREE.Line | null;
  widthWorld: number;
  depthWorld: number;
  updateVerticalExaggeration: (exag: number, floorYWorld: number) => void;
  updateRunColors: (mode: PisteColorMode, snowlineEnabled: boolean, snowlineM: number) => void;
  updateTerrainStyle: (
    mode: TerrainRenderMode,
    lightTheme: boolean,
    snowlineEnabled: boolean,
    snowlineM: number,
  ) => void;
  setHypsometryHighlight: (minM: number | null, maxM: number | null) => void;
  dispose: () => void;
}

export function terrainModeToInt(mode: TerrainRenderMode): number {
  if (mode === 'aspect') return 1;
  if (mode === 'hypsometry') return 2;
  return 0;
}

function difficultyColor(run: VectorRun3D): [number, number, number] {
  switch (run.difficulty_normalized) {
    case 't1_beginner':
      return [0.13, 0.77, 0.37]; // Green #22c55e
    case 't2_easy':
      return [0.23, 0.51, 0.96]; // Blue #3b82f6
    case 't3_intermediate':
      return [0.94, 0.27, 0.27]; // Red #ef4444
    case 't4_advanced':
    case 't5_expert':
      return [0.88, 0.91, 0.96]; // High-contrast crisp silver-white on dark for black runs
    case 't6_extreme':
      return [0.92, 0.70, 0.03]; // Freeride gold #eab308
    default:
      return [0.58, 0.64, 0.72];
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

function runColorForMode(run: VectorRun3D, mode: PisteColorMode): [number, number, number] {
  if (mode === 'slope') return slopeHeatmapColor(run.slope_p90_deg);
  if (mode === 'linear_audit') {
    if (run.is_catwalk_suspect) return [0.96, 0.62, 0.04]; // Amber catwalks
    if (run.overlap_factor < 0.85) return [0.66, 0.33, 0.97]; // Violet deduplicated overlaps
    return [0.22, 0.78, 0.97]; // Clean 100% effective cyan
  }
  if (mode === 'snowmaking') {
    return run.snowmaking ? [0.22, 0.84, 1.0] : [0.42, 0.47, 0.54];
  }
  return difficultyColor(run);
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

  const toX = (ix: number) => -0.5 * widthWorld + (ix / (gridX - 1)) * widthWorld;
  const toZ = (iz: number) => -0.5 * depthWorld + (iz / (gridZ - 1)) * depthWorld;
  const toY = (ix: number, iz: number) => elevs[iz * gridX + ix] * WORLD_SCALE * exag;

  const pushQuad = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    nx: number,
    nz: number,
  ) => {
    const f = Math.min(floorYWorld, Math.min(y0, y1) - 0.15);
    // Two triangles forming vertical wall segment
    positions.push(x0, y0, z0, x0, f, z0, x1, y1, z1);
    positions.push(x1, y1, z1, x0, f, z0, x1, f, z1);
    for (let k = 0; k < 6; k++) normals.push(nx, 0, nz);
  };

  // North edge (iz = 0, normal -Z)
  for (let ix = 0; ix < gridX - 1; ix++) {
    pushQuad(toX(ix + 1), toY(ix + 1, 0), toZ(0), toX(ix), toY(ix, 0), toZ(0), 0, -1);
  }
  // South edge (iz = gridZ - 1, normal +Z)
  for (let ix = 0; ix < gridX - 1; ix++) {
    pushQuad(
      toX(ix),
      toY(ix, gridZ - 1),
      toZ(gridZ - 1),
      toX(ix + 1),
      toY(ix + 1, gridZ - 1),
      toZ(gridZ - 1),
      0,
      1,
    );
  }
  // West edge (ix = 0, normal -X)
  for (let iz = 0; iz < gridZ - 1; iz++) {
    pushQuad(toX(0), toY(0, iz), toZ(iz), toX(0), toY(0, iz + 1), toZ(iz + 1), -1, 0);
  }
  // East edge (ix = gridX - 1, normal +X)
  for (let iz = 0; iz < gridZ - 1; iz++) {
    pushQuad(
      toX(gridX - 1),
      toY(gridX - 1, iz + 1),
      toZ(iz + 1),
      toX(gridX - 1),
      toY(gridX - 1, iz),
      toZ(iz),
      1,
      0,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

export function buildDiorama(
  pack: Loaded3DPack,
  slotColorHex: string,
  opts: {
    exag: number;
    floorYWorld: number;
    colorBy: PisteColorMode;
    terrainMode: TerrainRenderMode;
    lightTheme: boolean;
    snowlineEnabled: boolean;
    snowlineM: number;
  },
): BuiltDiorama {
  const { manifest, elevations, vectors } = pack;
  const gridX = manifest.heightmap.grid_x;
  const gridZ = manifest.heightmap.grid_z;
  const widthWorld = manifest.bounds_m.width_x_m * WORLD_SCALE;
  const depthWorld = manifest.bounds_m.depth_z_m * WORLD_SCALE;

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
    posAttr.setY(i, e * WORLD_SCALE * opts.exag);
  }
  terrainGeo.setAttribute('aElevM', new THREE.BufferAttribute(elevAttr, 1));
  terrainGeo.computeVertexNormals();

  const terrainMat = createAlpineTerrainMaterial({
    minElevM: manifest.bounds_m.terrain_min_y_m,
    maxElevM: manifest.bounds_m.terrain_max_y_m,
    terrainMode: terrainModeToInt(opts.terrainMode),
    lightTheme: opts.lightTheme,
    snowlineEnabled: opts.snowlineEnabled,
    snowlineM: opts.snowlineM,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  contentGroup.add(terrainMesh);

  // 2. Sculpted architectural side skirts
  const skirtGeo = buildSkirtGeometry(
    elevations,
    gridX,
    gridZ,
    widthWorld,
    depthWorld,
    opts.exag,
    opts.floorYWorld,
  );
  const skirtMat = new THREE.MeshStandardMaterial({
    color: opts.lightTheme ? 0xd0d5dd : 0x161f2c,
    roughness: 0.9,
    metalness: 0.05,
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
        runPositions[cursor * 3 + 1] = yM * WORLD_SCALE * opts.exag;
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
  const runsMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95 });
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
        liftPositions[lCursor * 3 + 1] = pts[k * 3 + 1] * WORLD_SCALE * opts.exag;
        liftPositions[lCursor * 3 + 2] = pts[k * 3 + 2] * WORLD_SCALE;
        liftElevsM[lCursor] = pts[k * 3 + 1];
        lCursor++;
      }
    }
  }
  const liftsGeo = new THREE.BufferGeometry();
  liftsGeo.setAttribute('position', new THREE.BufferAttribute(liftPositions, 3));
  const liftsMat = new THREE.LineBasicMaterial({
    color: opts.lightTheme ? 0x334155 : 0x94a3b8,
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
      pos[i * 3 + 1] = (dagPts[i * 3 + 1] + 4.0) * WORLD_SCALE * opts.exag;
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

  const updateRunColors = (mode: PisteColorMode, snowlineEnabled: boolean, snowlineM: number) => {
    const colAttr = runsGeo.attributes.color as THREE.BufferAttribute;
    for (let v = 0; v < totalRunSegVerts; v++) {
      const run = vectors.runs[runSegmentRunIdx[v]];
      let [r, g, b] = runColorForMode(run, mode);
      if (snowlineEnabled && runElevsM[v] < snowlineM) {
        r *= 0.35;
        g *= 0.35;
        b *= 0.35;
      }
      colAttr.setXYZ(v, r, g, b);
    }
    colAttr.needsUpdate = true;
  };
  updateRunColors(opts.colorBy, opts.snowlineEnabled, opts.snowlineM);

  const updateVerticalExaggeration = (exag: number, floorYWorld: number) => {
    const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < tPos.count; i++) {
      tPos.setY(i, elevAttr[i] * WORLD_SCALE * exag);
    }
    tPos.needsUpdate = true;
    terrainGeo.computeVertexNormals();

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
  };

  const updateTerrainStyle = (
    mode: TerrainRenderMode,
    lightTheme: boolean,
    snowlineEnabled: boolean,
    snowlineM: number,
  ) => {
    terrainMat.uniforms.uTerrainMode.value = terrainModeToInt(mode);
    terrainMat.uniforms.uLightTheme.value = lightTheme ? 1 : 0;
    terrainMat.uniforms.uSnowlineEnabled.value = snowlineEnabled ? 1 : 0;
    terrainMat.uniforms.uSnowlineM.value = snowlineM;
    skirtMat.color.setHex(lightTheme ? 0xd0d5dd : 0x161f2c);
    liftsMat.color.setHex(lightTheme ? 0x334155 : 0x94a3b8);
  };

  const setHypsometryHighlight = (minM: number | null, maxM: number | null) => {
    terrainMat.uniforms.uBandMin.value = minM ?? -99999.0;
    terrainMat.uniforms.uBandMax.value = maxM ?? -99999.0;
  };

  const dispose = () => {
    terrainGeo.dispose();
    terrainMat.dispose();
    skirtMesh.geometry.dispose();
    skirtMat.dispose();
    rimGeo.dispose();
    rimMat.dispose();
    runsGeo.dispose();
    runsMat.dispose();
    liftsGeo.dispose();
    liftsMat.dispose();
    if (dagLine) {
      dagLine.geometry.dispose();
      (dagLine.material as THREE.Material).dispose();
    }
  };

  return {
    slug: manifest.slug,
    pack,
    root,
    contentGroup,
    terrainMesh,
    terrainMat,
    skirtMesh,
    rimLine,
    runsLines,
    liftsLines,
    dagLine,
    widthWorld,
    depthWorld,
    updateVerticalExaggeration,
    updateRunColors,
    updateTerrainStyle,
    setHypsometryHighlight,
    dispose,
  };
}
