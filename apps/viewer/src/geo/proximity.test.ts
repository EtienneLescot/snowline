// Vitest suite for `geo/proximity.ts` (`REQ-GEO-03`):
// Verifies 2D segment projection, Ski-in / Ski-out threshold badges, ground-to-ground Δz
// stripping the +3 m run / +4 m lift terminal drape offsets, lift terminal-only matching,
// and active snowline above/below status.

import { describe, expect, it } from 'vitest';
import type { Domain3DVectors, VectorLift3D, VectorRun3D } from '../types';
import {
  LIFT_TERMINAL_OFFSET_M,
  RUN_DRAPE_OFFSET_M,
  computePinProximity,
} from './proximity';

function makeRun(
  id: string,
  name: string | null,
  difficulty: VectorRun3D['difficulty_normalized'],
  points: number[],
): VectorRun3D {
  return {
    id,
    name,
    ref_code: null,
    difficulty_raw: 'intermediate',
    difficulty_normalized: difficulty,
    grooming: 'classic',
    snowmaking: true,
    is_catwalk_suspect: false,
    overlap_factor: 1.0,
    length_3d_m: 1000,
    effective_length_3d_m: 1000,
    vertical_drop_m: 200,
    slope_mean_deg: 15,
    slope_p90_deg: 20,
    slope_max_50m_deg: 22,
    aspect_deg: 0,
    points,
  };
}

function makeLift(
  id: string,
  name: string,
  liftType: VectorLift3D['lift_type'],
  points: number[],
): VectorLift3D {
  return {
    id,
    name,
    lift_type: liftType,
    detachable: true,
    capacity_pph: 2800,
    vertical_rise_m: 500,
    length_3d_m: 1500,
    points,
  };
}

function makeVectors(runs: VectorRun3D[], lifts: VectorLift3D[]): Domain3DVectors {
  return {
    schema_version: 'domain3dpack-v1',
    runs,
    lifts,
    longest_vertical_chain: {
      drop_m: 0,
      start_elev_m: 0,
      end_elev_m: 0,
      run_ids: [],
      points: [],
    },
  };
}

describe('REQ-GEO-03 computePinProximity', () => {
  it('computes exact 2D segment distance, ground-to-ground Δz minus +3m drape offset, and Ski-in/Ski-out badge', () => {
    // Run along X axis from (0, z=0, ground=1800) to (400, z=0, ground=1700), stored with +3m drape offset
    const run = makeRun('run-1', 'Combe de Saulire', 't3_intermediate', [
      0,
      1800 + RUN_DRAPE_OFFSET_M,
      0,
      400,
      1700 + RUN_DRAPE_OFFSET_M,
      0,
    ]);
    const vectors = makeVectors([run], []);

    // Pin at (200, z=60) -> orthogonal projection onto midpoint (200, 0), ground at midpoint = 1750 m
    const report = computePinProximity(200, 60, 1738, vectors, 1650);
    expect(report.nearestRun).not.toBeNull();
    expect(report.nearestRun!.runId).toBe('run-1');
    expect(report.nearestRun!.name).toBe('Combe de Saulire');
    expect(report.nearestRun!.difficulty).toBe('t3_intermediate');
    expect(report.nearestRun!.distance2dM).toBeCloseTo(60, 5);
    expect(report.nearestRun!.pointXM).toBeCloseTo(200, 5);
    expect(report.nearestRun!.pointZM).toBeCloseTo(0, 5);
    expect(report.nearestRun!.pointGroundElevM).toBeCloseTo(1750, 5);
    // Ground-to-ground Δz = 1750 - 1738 = +12 m (NOT +15 m!)
    expect(report.nearestRun!.deltaZM).toBeCloseTo(12, 5);
    expect(report.nearestRun!.isSkiInSkiOut).toBe(true);
    expect(report.nearestRun!.accessTier).toBe('ski_in_out');
    expect(report.snowlineRelation).toEqual({
      status: 'above',
      snowlineM: 1650,
      deltaM: 88,
    });
  });

  it('classifies Ski-in/Ski-out (<=100m), Walkable (100..350m), and Shuttle (>350m) tiers accurately', () => {
    const run = makeRun('r', 'Piste Bleue', 't2_easy', [0, 1503, 0, 100, 1503, 0]);
    const vectors = makeVectors([run], []);

    const at100 = computePinProximity(50, 100, 1500, vectors, null);
    expect(at100.nearestRun!.isSkiInSkiOut).toBe(true);
    expect(at100.nearestRun!.accessTier).toBe('ski_in_out');
    expect(at100.snowlineRelation).toBeNull();

    const at220 = computePinProximity(50, 220, 1500, vectors, 1800);
    expect(at220.nearestRun!.isSkiInSkiOut).toBe(false);
    expect(at220.nearestRun!.accessTier).toBe('walkable');
    expect(at220.snowlineRelation).toEqual({
      status: 'below',
      snowlineM: 1800,
      deltaM: -300,
    });

    const at500 = computePinProximity(50, 500, 1500, vectors, 1500);
    expect(at500.nearestRun!.isSkiInSkiOut).toBe(false);
    expect(at500.nearestRun!.accessTier).toBe('shuttle');
    expect(at500.snowlineRelation).toEqual({
      status: 'above',
      snowlineM: 1500,
      deltaM: 0,
    });
  });

  it('measures distance strictly to lift TERMINALS (ignoring closer midspan cable vertices) and strips +4m offset', () => {
    // Lift from base (0, 1400+4, 0) through midspan tower (500, 1650+12, 0) to top (1000, 1900+4, 0)
    const lift = makeLift('lift-1', 'Télécabine de Verdons', 'gondola', [
      0,
      1400 + LIFT_TERMINAL_OFFSET_M,
      0,
      500,
      1662, // midspan cable passes right overhead of the pin!
      0,
      1000,
      1900 + LIFT_TERMINAL_OFFSET_M,
      0,
    ]);
    const vectors = makeVectors([], [lift]);

    // Pin stands directly under midspan tower at (480, 10) — closer to base (0,0) than top (1000,0)
    const report = computePinProximity(480, 10, 1640, vectors, null);
    expect(report.nearestLift).not.toBeNull();
    expect(report.nearestLift!.liftId).toBe('lift-1');
    expect(report.nearestLift!.name).toBe('Télécabine de Verdons');
    expect(report.nearestLift!.liftType).toBe('gondola');
    expect(report.nearestLift!.terminal).toBe('base');
    // Distance must be to (0, 0) ≈ 480.10 m, NOT to midspan (500, 0) ≈ 22.36 m!
    expect(report.nearestLift!.distance2dM).toBeCloseTo(Math.hypot(480, 10), 4);
    expect(report.nearestLift!.pointGroundElevM).toBeCloseTo(1400, 5);
    expect(report.nearestLift!.deltaZM).toBeCloseTo(1400 - 1640, 5);

    // Pin near top terminal at (970, -40) -> picks 'top' terminal even if lift polyline were reversed
    const reversedLift = makeLift('lift-2', 'Télésiège Sommet', 'chair_lift', [
      1000,
      1900 + LIFT_TERMINAL_OFFSET_M,
      0,
      0,
      1400 + LIFT_TERMINAL_OFFSET_M,
      0,
    ]);
    const topReport = computePinProximity(970, -40, 1890, makeVectors([], [reversedLift]), null);
    expect(topReport.nearestLift!.terminal).toBe('top');
    expect(topReport.nearestLift!.distance2dM).toBeCloseTo(50, 5);
    expect(topReport.nearestLift!.deltaZM).toBeCloseTo(10, 5);
  });

  it('handles empty runs & lifts cleanly', () => {
    const report = computePinProximity(10, 20, 2100, makeVectors([], []), 2000);
    expect(report.nearestRun).toBeNull();
    expect(report.nearestLift).toBeNull();
    expect(report.snowlineRelation).toEqual({ status: 'above', snowlineM: 2000, deltaM: 100 });
  });
});
