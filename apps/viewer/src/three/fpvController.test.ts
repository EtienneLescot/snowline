import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Loaded3DPack, PinMarker3D, VectorLift3D, VectorRun3D } from '../types';
import {
  computeFpvViewpoints,
  computeLocalTerrainSlopeDeg,
  FirstPersonController,
  headingToCardinal,
} from './fpvController';

function makePack(opts: {
  widthXM?: number;
  depthZM?: number;
  elevFn?: (xM: number, zM: number) => number;
  runs?: VectorRun3D[];
  lifts?: VectorLift3D[];
}): Loaded3DPack {
  const gridX = 65;
  const gridZ = 65;
  const widthXM = opts.widthXM ?? 4000;
  const depthZM = opts.depthZM ?? 4000;
  const elevFn = opts.elevFn ?? ((_x, z) => 2200 - z * 0.25); // North higher (+3200), South lower (+1200)
  const elevations = new Float32Array(gridX * gridZ);
  let minE = Infinity;
  let maxE = -Infinity;

  for (let iz = 0; iz < gridZ; iz++) {
    const zM = -0.5 * depthZM + (iz / (gridZ - 1)) * depthZM;
    for (let ix = 0; ix < gridX; ix++) {
      const xM = -0.5 * widthXM + (ix / (gridX - 1)) * widthXM;
      const e = elevFn(xM, zM);
      elevations[iz * gridX + ix] = e;
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
  }

  return {
    manifest: {
      schema_version: 'domain3dpack-v1',
      domain_id: 'fpv-test',
      slug: 'fpv-test-ch',
      name: 'FPV Test Massif',
      primary_country_iso2: 'CH',
      countries: ['CH'],
      bounds_m: {
        width_x_m: widthXM,
        depth_z_m: depthZM,
        terrain_min_y_m: minE,
        terrain_max_y_m: maxE,
        skiable_min_y_m: minE,
        skiable_max_y_m: maxE,
      },
      recommended_bearing_deg: 45,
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
      runs: opts.runs ?? [],
      lifts: opts.lifts ?? [],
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

function makeLift(
  id: string,
  name: string,
  liftType: VectorLift3D['lift_type'],
  bot: [number, number, number],
  top: [number, number, number],
): VectorLift3D {
  return {
    id,
    name,
    lift_type: liftType,
    detachable: true,
    capacity_pph: 2800,
    vertical_rise_m: Math.abs(top[1] - bot[1]),
    length_3d_m: Math.hypot(top[0] - bot[0], top[1] - bot[1], top[2] - bot[2]),
    points: [...bot, ...top],
  };
}

describe('fpvController (`REQ-FPV-01`, `REQ-FPV-02`)', () => {
  it('maps compass headings cleanly into FR and EN 8-point cardinals', () => {
    expect(headingToCardinal(0, 'en')).toBe('N');
    expect(headingToCardinal(359, 'fr')).toBe('N');
    expect(headingToCardinal(45, 'en')).toBe('NE');
    expect(headingToCardinal(90, 'en')).toBe('E');
    expect(headingToCardinal(180, 'fr')).toBe('S');
    expect(headingToCardinal(225, 'fr')).toBe('SO');
    expect(headingToCardinal(225, 'en')).toBe('SW');
    expect(headingToCardinal(270, 'fr')).toBe('O');
    expect(headingToCardinal(270, 'en')).toBe('W');
    expect(headingToCardinal(-90, 'en')).toBe('W');
    expect(headingToCardinal(315, 'fr')).toBe('NO');
    expect(headingToCardinal(315, 'en')).toBe('NW');
  });

  it('computes accurate local terrain slope in degrees on planar ramps', () => {
    // 45° slope rising East (+X): dz/dx = 1.0 -> 45.0 deg
    const pack45 = makePack({ elevFn: (xM) => 2000 + xM });
    expect(computeLocalTerrainSlopeDeg(pack45, 0, 0)).toBeCloseTo(45.0, 1);

    // Flat plateau -> 0 deg
    const flatPack = makePack({ elevFn: () => 2200 });
    expect(computeLocalTerrainSlopeDeg(flatPack, 0, 0)).toBe(0);
  });

  it('computes oriented summit, snowfront, major lift terminals, and 6 m balcony pin viewpoints', () => {
    const pack = makePack({
      lifts: [
        makeLift('l1', 'Matterhorn Express', 'gondola', [0, 1650, 1200], [0, 2600, -1200]),
        makeLift('l2', 'Glacier Cable Car', 'cable_car', [400, 1700, 1150], [600, 2700, -1100]),
        makeLift('l3', 'Village Express', 'chair_lift', [-500, 1680, 1100], [-600, 2300, -500]),
      ],
    });
    const summitLocal = { xM: 0, zM: -1400, elevM: 2550 };
    const pin: PinMarker3D = {
      name: 'Hotel Mont Cervin',
      xM: 120,
      zM: 1180,
      groundElevM: 1905,
      lat: 46.02,
      lon: 7.75,
    };

    const vps = computeFpvViewpoints(pack, summitLocal, pin, { xM: 120, zM: 800 });
    const summitVp = vps.find((v) => v.kind === 'summit')!;
    const snowfrontVp = vps.find((v) => v.kind === 'snowfront')!;
    const liftVps = vps.filter((v) => v.kind === 'lift');
    const pinVp = vps.find((v) => v.kind === 'pin')!;

    expect(summitVp).toBeDefined();
    // Summit sits North (z=-1400) facing South toward origin (0,0) -> yaw ≈ PI (180° South)
    expect(Math.abs(Math.abs(summitVp.yawRad) - Math.PI)).toBeLessThan(0.05);
    expect(summitVp.pitchRad).toBeLessThan(0);

    expect(snowfrontVp).toBeDefined();
    // Snowfront sits South (z≈+1150) facing uphill North toward summit -> yaw ≈ 0 (0° North)
    expect(Math.abs(snowfrontVp.yawRad)).toBeLessThan(0.35);
    expect(snowfrontVp.pitchRad).toBeGreaterThan(0);

    expect(liftVps.length).toBeGreaterThanOrEqual(2);
    expect(liftVps.length).toBeLessThanOrEqual(4);
    expect(liftVps[0].label).toContain('Glacier Cable Car');

    expect(pinVp).toBeDefined();
    expect(pinVp.eyeHeightM).toBe(6.0);
    // Pin at (120, 1180) looking toward nearest run at (120, 800) due North -> yaw ≈ 0
    expect(Math.abs(pinVp.yawRad)).toBeLessThan(0.05);
  });

  it('handles look clamping, 500 ms smooth teleport, WASD/ZQSD terrain-clamped glide, and world-rotated camera alignment', () => {
    const pack = makePack({
      widthXM: 2000,
      depthZM: 2000,
      elevFn: (_x, z) => 2000 - z * 0.2,
    });
    const fpv = new FirstPersonController(pack);
    const contentGroup = new THREE.Group();
    contentGroup.rotation.y = Math.PI / 2; // +90° turntable rotation
    contentGroup.updateMatrixWorld(true);

    fpv.enter({
      id: 'summit',
      kind: 'summit',
      label: 'Sommet',
      xM: 0,
      zM: 0,
      elevM: 2000,
      yawRad: 0, // due North (-Z local)
      pitchRad: 0,
      eyeHeightM: 4.0,
    });
    expect(fpv.isActive()).toBe(true);

    // Apply camera with rotated contentGroup: local North (0, 0, -1) rotates under Ry(+PI/2) to world (-1, 0, 0)
    const cam = new THREE.PerspectiveCamera(58, 1.6, 0.015, 4500);
    fpv.applyToCamera(cam, contentGroup);
    expect(cam.position.y).toBeCloseTo(20.04, 3); // (2000 + 4) * 0.01
    const worldDir = new THREE.Vector3();
    cam.getWorldDirection(worldDir);
    expect(worldDir.x).toBeCloseTo(-1, 3);
    expect(Math.abs(worldDir.z)).toBeLessThan(0.01);

    // Geographic heading stays true 0° North despite turntable rotation!
    const snap0 = fpv.getSnapshot(contentGroup);
    expect(snap0.headingDeg).toBe(0);
    expect(snap0.cardinalEn).toBe('N');
    expect(snap0.cardinalFr).toBe('N');

    // Pitch clamps strictly to [-1.28, 1.28] & eyeHeight clamps to [2, 60]
    fpv.addLookDelta(Math.PI / 2, 5.0);
    fpv.setEyeHeight(120);
    for (let i = 0; i < 40; i++) fpv.tick(0.05, i * 50);
    const snapLook = fpv.getSnapshot(contentGroup);
    expect(snapLook.pitchRad).toBeCloseTo(1.28, 2);
    expect(snapLook.headingDeg).toBe(90);
    expect(snapLook.cardinalEn).toBe('E');
    expect(snapLook.eyeHeightM).toBe(60.0);

    // 500 ms smooth ease-out teleport clamped inside safe bounds ([-960, +960])
    fpv.teleportTo(5000, -5000, { yawRad: Math.PI, pitchRad: -0.1, eyeHeightM: 6.0 });
    expect(fpv.tick(0.016, 1000)).toBe(true); // starts at t=0
    expect(fpv.tick(0.016, 1250)).toBe(true); // halfway (t=0.5, ease=0.875)
    const midSnap = fpv.getSnapshot(contentGroup);
    expect(midSnap.xM).toBeGreaterThan(700);
    expect(midSnap.xM).toBeLessThan(960);
    expect(fpv.tick(0.016, 1550)).toBe(true); // finished
    const endSnap = fpv.getSnapshot(contentGroup);
    expect(endSnap.xM).toBeCloseTo(960, 1);
    expect(endSnap.zM).toBeCloseTo(-960, 1);
    expect(endSnap.headingDeg).toBe(180);
    expect(endSnap.eyeHeightM).toBeCloseTo(6.0, 2);

    // WASD / ZQSD glide (facing South 180°, pressing KeyZ moves South +Z, Shift doubles speed)
    fpv.setMoveKey('KeyZ', true);
    fpv.setMoveKey('ShiftLeft', true);
    const beforeZ = fpv.getSnapshot(contentGroup).zM;
    expect(fpv.tick(0.1, 1650)).toBe(true);
    const afterZ = fpv.getSnapshot(contentGroup).zM;
    expect(afterZ - beforeZ).toBeCloseTo(8.4, 1); // 42 m/s * 2x * 0.1s = 8.4 m

    fpv.clearMoveKeys();
    fpv.exit();
    expect(fpv.isActive()).toBe(false);
    expect(fpv.tick(0.016, 1700)).toBe(false);
  });
});
