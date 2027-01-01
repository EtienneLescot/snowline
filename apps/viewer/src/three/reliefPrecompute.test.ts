import { describe, expect, it } from 'vitest';
import type { Loaded3DPack, VectorRun3D } from '../types';
import { bakeReliefMap, encodeHeightmapRGBA8 } from './reliefPrecompute';

function makeSyntheticPack(opts: {
  gridX: number;
  gridZ: number;
  widthXM: number;
  depthZM: number;
  elevFn: (xM: number, zM: number, ix: number, iz: number) => number;
  runs?: VectorRun3D[];
}): Loaded3DPack {
  const { gridX, gridZ, widthXM, depthZM, elevFn, runs = [] } = opts;
  const elevations = new Float32Array(gridX * gridZ);
  let minE = Infinity;
  let maxE = -Infinity;

  for (let iz = 0; iz < gridZ; iz++) {
    const zM = -0.5 * depthZM + (iz / Math.max(1, gridZ - 1)) * depthZM;
    for (let ix = 0; ix < gridX; ix++) {
      const xM = -0.5 * widthXM + (ix / Math.max(1, gridX - 1)) * widthXM;
      const e = elevFn(xM, zM, ix, iz);
      elevations[iz * gridX + ix] = e;
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
  }

  return {
    manifest: {
      schema_version: 'domain3dpack-v1',
      domain_id: 'test-domain',
      slug: 'test-domain',
      name: 'Test Alpine Domain',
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

function makeRun(points: number[]): VectorRun3D {
  return {
    id: 'run-1',
    name: 'Test Run',
    ref_code: null,
    difficulty_raw: 'red',
    difficulty_normalized: 't3_intermediate',
    grooming: 'classic',
    snowmaking: true,
    is_catwalk_suspect: false,
    overlap_factor: 1,
    length_3d_m: 1000,
    effective_length_3d_m: 1000,
    vertical_drop_m: 200,
    slope_mean_deg: 15,
    slope_p90_deg: 22,
    slope_max_50m_deg: 25,
    aspect_deg: 0,
    points,
  };
}

describe('reliefPrecompute (`REQ-REND-01`, `REQ-REND-02`)', () => {
  it('encodes and unpacks 16-bit RGBA8 heightmap with < 0.05 m error across 3,000 m alpine span', () => {
    const gridX = 17;
    const gridZ = 17;
    const elevations = new Float32Array(gridX * gridZ);
    for (let iz = 0; iz < gridZ; iz++) {
      for (let ix = 0; ix < gridX; ix++) {
        // North (iz=0) lower, South (iz=gridZ-1) higher
        elevations[iz * gridX + ix] = 800 + (iz / (gridZ - 1)) * 2400 + (ix / (gridX - 1)) * 600;
      }
    }

    const { data, minElevM, maxElevM } = encodeHeightmapRGBA8(elevations, gridX, gridZ);
    expect(data.length).toBe(gridX * gridZ * 4);
    expect(minElevM).toBeCloseTo(800, 5);
    expect(maxElevM).toBeCloseTo(3800, 5);

    let maxErrM = 0;
    for (let i = 0; i < elevations.length; i++) {
      const o = i * 4;
      const r = data[o];
      const g = data[o + 1];
      expect(data[o + 2]).toBe(0);
      expect(data[o + 3]).toBe(255);
      const u16 = (r << 8) | g;
      const unpacked = minElevM + (u16 / 65535) * (maxElevM - minElevM);
      const err = Math.abs(unpacked - elevations[i]);
      if (err > maxErrM) maxErrM = err;
    }

    // 3000 m / 65535 / 2 ≈ 0.023 m
    expect(maxErrM).toBeLessThan(0.05);

    // Row 0 in texture MUST correspond directly to North (iz = 0, lowest elevation here)
    const northRowU16 = (data[0] << 8) | data[1];
    const southRowOffset = ((gridZ - 1) * gridX + (gridX - 1)) * 4;
    const southRowU16 = (data[southRowOffset] << 8) | data[southRowOffset + 1];
    expect(northRowU16).toBe(0);
    expect(southRowU16).toBe(65535);
  });

  it('produces flat-terrain invariants: Sky AO = 255, Curvature = 128, Piste = 0, Slope = 0', () => {
    const pack = makeSyntheticPack({
      gridX: 33,
      gridZ: 33,
      widthXM: 3200,
      depthZM: 3200,
      elevFn: () => 2000,
    });

    const res = bakeReliefMap(pack);
    const midIdx = (16 * 33 + 16) * 4;
    expect(res.reliefTexData[midIdx]).toBe(255); // Sky AO open hemisphere
    expect(res.reliefTexData[midIdx + 1]).toBe(128); // Neutral flat curvature
    expect(res.reliefTexData[midIdx + 2]).toBe(0); // No runs
    expect(res.reliefTexData[midIdx + 3]).toBe(0); // 0° slope
  });

  it('computes accurate 45° slope channel (`clamp(45 / 70, 0, 1) * 255 ≈ 164`)', () => {
    const pack = makeSyntheticPack({
      gridX: 33,
      gridZ: 33,
      widthXM: 3200,
      depthZM: 3200,
      // Exact 45° East-facing ramp: dz/dx = 1.0
      elevFn: (xM) => 2000 + xM,
    });

    const res = bakeReliefMap(pack);
    const midIdx = (16 * 33 + 16) * 4;
    expect(res.reliefTexData[midIdx + 1]).toBe(128); // Planar ramp has zero curvature
    expect(Math.abs(res.reliefTexData[midIdx + 3] - 164)).toBeLessThanOrEqual(1);
  });

  it('distinguishes concave alpine bowl (low Sky AO, curvature < 128) vs convex peak (high Sky AO, curvature > 128)', () => {
    const bowlPack = makeSyntheticPack({
      gridX: 65,
      gridZ: 65,
      widthXM: 3200,
      depthZM: 3200,
      // Deep cirque bowl rising steeply in all directions from center
      elevFn: (xM, zM) => 1500 + 0.9 * Math.hypot(xM, zM),
    });

    const peakPack = makeSyntheticPack({
      gridX: 65,
      gridZ: 65,
      widthXM: 3200,
      depthZM: 3200,
      // Sharp alpine summit peak dropping in all directions from center
      elevFn: (xM, zM) => 3500 - 0.9 * Math.hypot(xM, zM),
    });

    const bowlRes = bakeReliefMap(bowlPack);
    const peakRes = bakeReliefMap(peakPack);

    const centerOffset = (32 * 65 + 32) * 4;
    const bowlAO = bowlRes.reliefTexData[centerOffset];
    const peakAO = peakRes.reliefTexData[centerOffset];
    const bowlCurv = bowlRes.reliefTexData[centerOffset + 1];
    const peakCurv = peakRes.reliefTexData[centerOffset + 1];

    expect(peakAO).toBe(255);
    expect(bowlAO).toBeLessThan(150);
    expect(bowlAO).toBeLessThan(peakAO);

    expect(bowlCurv).toBeLessThan(100);
    expect(peakCurv).toBeGreaterThan(155);
  });

  it('rasterizes piste segments into channel B with smooth 2-texel dilation', () => {
    // Straight West-to-East run along z = 0 (iz = 32 on 65x65 grid)
    const run = makeRun([-800, 2000, 0, 800, 1800, 0]);
    const pack = makeSyntheticPack({
      gridX: 65,
      gridZ: 65,
      widthXM: 3200,
      depthZM: 3200,
      elevFn: () => 2000,
      runs: [run],
    });

    const res = bakeReliefMap(pack);
    const sampleB = (ix: number, iz: number) => res.reliefTexData[(iz * 65 + ix) * 4 + 2];

    // On-piste centerline (x=0, z=0 -> ix=32, iz=32)
    expect(sampleB(32, 32)).toBe(255);
    // 1 texel perpendicular to run
    expect(sampleB(32, 31)).toBeGreaterThan(120);
    expect(sampleB(32, 31)).toBeLessThan(255);
    // 2 texels perpendicular to run
    expect(sampleB(32, 30)).toBeGreaterThan(40);
    expect(sampleB(32, 30)).toBeLessThan(sampleB(32, 31));
    // Far from piste
    expect(sampleB(32, 20)).toBe(0);
  });

  it('bakes a full 257x257 alpine heightmap quickly with valid output buffers', () => {
    const runs: VectorRun3D[] = [];
    for (let i = 0; i < 40; i++) {
      const z = -6000 + i * 300;
      runs.push(makeRun([-5000, 2800, z, 0, 2100, z + 150, 5000, 1400, z - 100]));
    }
    const pack = makeSyntheticPack({
      gridX: 257,
      gridZ: 257,
      widthXM: 16000,
      depthZM: 16000,
      elevFn: (xM, zM) =>
        2200 + 600 * Math.sin(xM * 0.0005) * Math.cos(zM * 0.0005) + 180 * Math.sin((xM + zM) * 0.002),
      runs,
    });

    // Warm JIT once, then measure representative steady-state runtime
    bakeReliefMap(pack);
    const res = bakeReliefMap(pack);

    expect(res.gridX).toBe(257);
    expect(res.gridZ).toBe(257);
    expect(res.heightTexData.length).toBe(257 * 257 * 4);
    expect(res.reliefTexData.length).toBe(257 * 257 * 4);
    expect(res.bakeMs).toBeGreaterThanOrEqual(0);
    // Generous CI threshold to avoid flakiness while enforcing fast CPU budget
    expect(res.bakeMs).toBeLessThan(50);

    // Verify 257x257 stride-2 AO bilinear upsampling preserves peak vs valley contrast
    const bowl257 = makeSyntheticPack({
      gridX: 257,
      gridZ: 257,
      widthXM: 16000,
      depthZM: 16000,
      elevFn: (xM, zM) => 1500 + 0.8 * Math.hypot(xM, zM),
    });
    const bowl257Res = bakeReliefMap(bowl257);
    const centerEven = (128 * 257 + 128) * 4;
    const centerOdd = (129 * 257 + 129) * 4;
    const rimCorner = 0;
    expect(bowl257Res.reliefTexData[centerEven]).toBeLessThan(150);
    expect(bowl257Res.reliefTexData[centerOdd]).toBeLessThan(165);
    expect(bowl257Res.reliefTexData[rimCorner]).toBeGreaterThan(220);
  });
});
