import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Loaded3DPack, VectorRun3D } from '../types';
import { createAlpineForestLayer } from './alpineForest';
import { bakeReliefMap } from './reliefPrecompute';
import { createAlpineSkyDome } from './skyDome';

function makeAlpinePack(opts: {
  slug?: string;
  gridX: number;
  gridZ: number;
  widthXM: number;
  depthZM: number;
  elevFn: (xM: number, zM: number) => number;
  runs?: VectorRun3D[];
}): Loaded3DPack {
  const { slug = 'test-alps-fr', gridX, gridZ, widthXM, depthZM, elevFn, runs = [] } = opts;
  const elevations = new Float32Array(gridX * gridZ);
  let minE = Infinity;
  let maxE = -Infinity;

  for (let iz = 0; iz < gridZ; iz++) {
    const zM = -0.5 * depthZM + (iz / Math.max(1, gridZ - 1)) * depthZM;
    for (let ix = 0; ix < gridX; ix++) {
      const xM = -0.5 * widthXM + (ix / Math.max(1, gridX - 1)) * widthXM;
      const e = elevFn(xM, zM);
      elevations[iz * gridX + ix] = e;
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
  }

  return {
    manifest: {
      schema_version: 'domain3dpack-v1',
      domain_id: slug,
      slug,
      name: 'Test Alpine Massif',
      primary_country_iso2: 'FR',
      countries: ['FR'],
      bounds_m: {
        width_x_m: widthXM,
        depth_z_m: depthZM,
        terrain_min_y_m: minE,
        terrain_max_y_m: maxE,
        skiable_min_y_m: minE,
        skiable_max_y_m: maxE,
      },
      recommended_bearing_deg: 0,
      heightmap: {
        file: 'heightmap.bin',
        grid_x: gridX,
        grid_z: gridZ,
        encoding: 'f32le',
        min_elev_m: minE,
        max_elev_m: maxE,
        dem_source: 'synthetic',
      },
      dem_reconciliation_median_delta_m: 0,
      metrics: {} as Loaded3DPack['manifest']['metrics'],
      attributions: [],
    },
    elevations,
    vectors: {
      schema_version: 'domain3dpack-v1',
      runs,
      lifts: [],
      longest_vertical_chain: {
        drop_m: 0,
        start_elev_m: 0,
        end_elev_m: 0,
        run_ids: [],
        points: [],
      },
    },
  };
}

function makeRun(id: string, points: number[]): VectorRun3D {
  return {
    id,
    name: id,
    ref_code: null,
    difficulty_raw: 'red',
    difficulty_normalized: 't3_intermediate',
    grooming: 'classic',
    snowmaking: true,
    is_catwalk_suspect: false,
    overlap_factor: 1,
    length_3d_m: 2000,
    effective_length_3d_m: 2000,
    vertical_drop_m: 400,
    slope_mean_deg: 16,
    slope_p90_deg: 22,
    slope_max_50m_deg: 25,
    aspect_deg: 0,
    points,
  };
}

describe('Studio Cyclorama AlpineSkyDome (`REQ-MAQ-04`)', () => {
  it('renders a clean noise-free studio horizon gradient, hides in carto_alpine, and disposes cleanly', () => {
    const sky = createAlpineSkyDome();
    const mat = sky.mesh.material as THREE.ShaderMaterial;

    expect(sky.mesh.frustumCulled).toBe(false);
    expect(sky.mesh.renderOrder).toBe(-10);
    expect(mat.side).toBe(THREE.BackSide);
    expect(mat.depthWrite).toBe(false);
    expect(mat.fragmentShader).toContain('linearToSrgb');
    expect(mat.fragmentShader).toContain('filmCurve');
    // Zero procedural FBM cloud noise in v2.1 architectural maquette sky!
    expect(mat.fragmentShader).not.toContain('cloudFbm');
    expect(mat.fragmentShader).not.toContain('valueNoise');

    const camPos = new THREE.Vector3(42, 125, -88);
    sky.update({
      mood: 'bluebird_snow',
      lightTheme: false,
      cloudCoverPct: 35,
      enableClouds: true,
      elapsedSec: 12.5,
      cameraPos: camPos,
    });
    expect(sky.mesh.visible).toBe(true);
    expect(sky.mesh.position.x).toBe(42);
    expect(sky.mesh.position.y).toBe(125);
    expect(sky.mesh.position.z).toBe(-88);
    expect(mat.uniforms.uMood.value).toBe(1);

    sky.update({
      mood: 'night_ski',
      lightTheme: false,
      cloudCoverPct: 10,
      enableClouds: false,
      elapsedSec: 20,
      cameraPos: camPos,
    });
    expect(sky.mesh.visible).toBe(true);
    expect(mat.uniforms.uMood.value).toBe(4);

    // Hidden cleanly in carto_alpine
    sky.update({
      mood: 'carto_alpine',
      lightTheme: true,
      cloudCoverPct: 0,
      enableClouds: false,
      elapsedSec: 21,
      cameraPos: camPos,
    });
    expect(sky.mesh.visible).toBe(false);

    sky.setVisible(false);
    sky.update({
      mood: 'alpenglow',
      lightTheme: false,
      cloudCoverPct: 25,
      enableClouds: true,
      elapsedSec: 22,
      cameraPos: camPos,
    });
    expect(sky.mesh.visible).toBe(false);

    sky.setVisible(true);
    expect(sky.mesh.visible).toBe(true);
    expect(() => sky.dispose()).not.toThrow();
  });
});

describe('Flocked Maquette AlpineForestLayer (`REQ-MAQ-02`)', () => {
  it('places low-profile matte flocked cushions strictly outside ski pistes (B < 70) and steep cliffs (> 32 deg)', () => {
    const runs = [
      makeRun('main-piste', [-2500, 1450, 0, 1000, 1450, 0]),
      makeRun('parallel-piste', [-2500, 1450, 80, 1000, 1450, 80]),
    ];

    const pack = makeAlpinePack({
      slug: 'maquette-corridor-fr',
      gridX: 129,
      gridZ: 129,
      widthXM: 6000,
      depthZM: 6000,
      elevFn: (xM, zM) => {
        if (xM > 1200) {
          return 1500 + (xM - 1200) * 1.3; // ~52.4 deg steep cliff wall
        }
        return 1400 + zM * 0.08 + 80 * Math.sin(xM * 0.001);
      },
      runs,
    });

    const relief = bakeReliefMap(pack);
    const forest = createAlpineForestLayer(pack, relief, 2500);

    expect(forest.maxInstances).toBeGreaterThan(200);
    expect(forest.activeInstances).toBe(forest.maxInstances);
    expect(forest.mesh.count).toBe(forest.maxInstances);
    expect(forest.mesh.visible).toBe(true);

    // Inspect EVERY placed flocked cushion for piste carving, slope exclusion & wide-low proportions
    const anchorAttr = forest.mesh.geometry.getAttribute(
      'aInstanceAnchor',
    ) as THREE.InstancedBufferAttribute;
    const metaAttr = forest.mesh.geometry.getAttribute(
      'aInstanceMeta',
    ) as THREE.InstancedBufferAttribute;
    const widthXM = pack.manifest.bounds_m.width_x_m;
    const depthZM = pack.manifest.bounds_m.depth_z_m;
    const gridX = relief.gridX;
    const gridZ = relief.gridZ;

    for (let i = 0; i < forest.maxInstances; i++) {
      const xM = anchorAttr.getX(i) * 100.0;
      const zM = anchorAttr.getZ(i) * 100.0;
      const radiusM = anchorAttr.getW(i);
      const heightM = metaAttr.getW(i);

      // Wide low-profile architectural cushion proportions (diameter > height)
      expect(radiusM * 2).toBeGreaterThan(heightM);
      expect(heightM).toBeGreaterThan(3.5);
      expect(heightM).toBeLessThanOrEqual(11.0);

      const u = (xM + widthXM * 0.5) / widthXM;
      const v = (zM + depthZM * 0.5) / depthZM;
      const ix = Math.max(0, Math.min(gridX - 1, Math.round(u * (gridX - 1))));
      const iz = Math.max(0, Math.min(gridZ - 1, Math.round(v * (gridZ - 1))));
      const o = (iz * gridX + ix) * 4;

      const pisteByte = relief.reliefTexData[o + 2];
      const slopeDeg = (relief.reliefTexData[o + 3] / 255.0) * 70.0;

      expect(pisteByte).toBeLessThan(75);
      expect(slopeDeg).toBeLessThanOrEqual(35.0);
    }

    // 100% Matte shading check (zero specular highlight code)
    const mat = forest.mesh.material as THREE.ShaderMaterial;
    expect(mat.fragmentShader).not.toMatch(/spec/i);
    expect(mat.fragmentShader).toContain('filmCurve');
    expect(mat.fragmentShader).toContain('linearToSrgb');

    // Dynamic uniform updates & setMaxCount(0) throttling without reallocation
    forest.updateExag(1.8);
    forest.updateMood('alpenglow', false);
    forest.updateSnowpack(true, 0.0, 1800);
    forest.updateWind(42, 3.5);
    expect(mat.uniforms.uExag.value).toBeCloseTo(1.8, 4);
    expect(mat.uniforms.uMood.value).toBe(2);
    expect(mat.uniforms.uSnowpackActive.value).toBe(1.0);
    expect(mat.uniforms.uSnowpackCover.value).toBe(0.0);

    forest.setMaxCount(0);
    expect(forest.mesh.count).toBe(0);
    expect(forest.activeInstances).toBe(0);
    expect(forest.mesh.visible).toBe(false);

    forest.setMaxCount(500);
    expect(forest.mesh.count).toBe(Math.min(500, forest.maxInstances));
    expect(forest.mesh.visible).toBe(true);

    expect(() => forest.dispose()).not.toThrow();
  });

  it('builds up to 8,000 flocked cushions (45 tris/tuft, buried skirt) on 257x257 in < 30 ms', () => {
    const runs: VectorRun3D[] = [];
    for (let i = 0; i < 30; i++) {
      const z = -5000 + i * 350;
      runs.push(makeRun(`r-${i}`, [-4500, 2200, z, 4500, 1300, z + 200]));
    }
    const pack = makeAlpinePack({
      slug: 'mega-cushion-perf-fr',
      gridX: 257,
      gridZ: 257,
      widthXM: 16000,
      depthZM: 16000,
      elevFn: (xM, zM) =>
        1550 + 550 * Math.sin(xM * 0.00035) * Math.cos(zM * 0.00035) + 120 * Math.cos(zM * 0.0009),
      runs,
    });
    const relief = bakeReliefMap(pack);

    // Warm JIT once, then measure representative build
    const warm = createAlpineForestLayer(pack, relief, 8000);
    warm.dispose();

    const t0 = performance.now();
    const forest = createAlpineForestLayer(pack, relief, 8000);
    const buildMs = performance.now() - t0;

    const posAttr = forest.mesh.geometry.getAttribute('position');
    const trisPerTuft = posAttr.count / 3;
    expect(trisPerTuft).toBeGreaterThanOrEqual(36);
    expect(trisPerTuft).toBeLessThanOrEqual(48);

    // Verify base skirt extends deep underground (y < -0.5) so zero cushions float on slopes
    let minLocalY = Infinity;
    for (let i = 0; i < posAttr.count; i++) {
      const y = posAttr.getY(i);
      if (y < minLocalY) minLocalY = y;
    }
    expect(minLocalY).toBeLessThan(-0.5);

    expect(forest.maxInstances).toBeGreaterThan(2000);
    expect(forest.maxInstances).toBeLessThanOrEqual(8000);
    expect(buildMs).toBeLessThan(30);

    forest.dispose();
  });
});
