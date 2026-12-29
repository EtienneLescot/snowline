// Objective Spatial Proximity & Ski-in / Ski-out Calculator (`REQ-GEO-03`).
// Pure TypeScript module (zero DOM/Three.js dependencies) operating in metric ENU XZ coordinates.

import type {
  Domain3DVectors,
  NearestLiftReport,
  NearestRunReport,
  PinProximityReport,
  PinSnowlineRelation,
  SkiAccessTier,
} from '../types';
import { sampleHeightmapBilinear } from './enu';

/** Constant drape offset applied to run polylines in `snowline-export` (`+3 m`). */
export const RUN_DRAPE_OFFSET_M = 3.0;
/** Constant terminal offset applied to lift endpoints in `snowline-export` (`+4 m`). */
export const LIFT_TERMINAL_OFFSET_M = 4.0;
/** Objective threshold for `Ski-in / Ski-out` qualification (`<= 100 m` 2D distance to nearest run). */
export const SKI_IN_SKI_OUT_MAX_M = 100.0;
/** Objective threshold for `Walkable` qualification (`<= 350 m` 2D distance to nearest run). */
export const WALKABLE_MAX_M = 350.0;

export interface HeightmapContext {
  elevations: ArrayLike<number>;
  gridX: number;
  gridZ: number;
  widthXM: number;
  depthZM: number;
}

export function classifySkiAccessTier(distance2dM: number): SkiAccessTier {
  if (distance2dM <= SKI_IN_SKI_OUT_MAX_M) return 'ski_in_out';
  if (distance2dM <= WALKABLE_MAX_M) return 'walkable';
  return 'shuttle';
}

/**
 * Computes exact 2D point-to-polyline proximity to runs and lift terminals, ground-to-ground
 * elevation delta (stripping the `+3 m` run / `+4 m` lift terminal drape offsets), objective
 * `Ski-in / Ski-out` qualification, and position relative to the active rain-snow line.
 */
export function computePinProximity(
  pinEnuX: number,
  pinEnuZ: number,
  groundElevM: number,
  vectors: Domain3DVectors,
  activeSnowlineM: number | null,
  heightmap?: HeightmapContext,
): PinProximityReport {
  let nearestRun: NearestRunReport | null = null;
  let bestRunDistSq = Infinity;

  for (const run of vectors.runs) {
    const pts = run.points;
    const nPts = Math.floor(pts.length / 3);
    if (nPts < 2) continue;

    for (let i = 0; i < nPts - 1; i++) {
      const i0 = i * 3;
      const i1 = (i + 1) * 3;
      const ax = pts[i0];
      const ay = pts[i0 + 1];
      const az = pts[i0 + 2];
      const bx = pts[i1];
      const by = pts[i1 + 1];
      const bz = pts[i1 + 2];

      const dx = bx - ax;
      const dz = bz - az;
      const lenSq = dx * dx + dz * dz;
      let t = 0;
      if (lenSq > 1e-12) {
        t = ((pinEnuX - ax) * dx + (pinEnuZ - az) * dz) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
      }

      const qx = ax + t * dx;
      const qz = az + t * dz;
      const px = pinEnuX - qx;
      const pz = pinEnuZ - qz;
      const distSq = px * px + pz * pz;

      if (distSq < bestRunDistSq) {
        bestRunDistSq = distSq;
        const dist2d = Math.sqrt(distSq);
        const drapedY = ay + t * (by - ay);
        const pointGroundElevM = heightmap
          ? sampleHeightmapBilinear(
              heightmap.elevations,
              heightmap.gridX,
              heightmap.gridZ,
              heightmap.widthXM,
              heightmap.depthZM,
              qx,
              qz,
            )
          : drapedY - RUN_DRAPE_OFFSET_M;

        nearestRun = {
          runId: run.id,
          name: run.name,
          refCode: run.ref_code,
          difficulty: run.difficulty_normalized,
          distance2dM: dist2d,
          deltaZM: pointGroundElevM - groundElevM,
          pointXM: qx,
          pointZM: qz,
          pointGroundElevM,
          isSkiInSkiOut: dist2d <= SKI_IN_SKI_OUT_MAX_M,
          accessTier: classifySkiAccessTier(dist2d),
        };
      }
    }
  }

  // Nearest lift terminal (first & last vertices only — skiers board at terminals, not midspan cables)
  let nearestLift: NearestLiftReport | null = null;
  let bestLiftDistSq = Infinity;

  for (const lift of vectors.lifts) {
    const pts = lift.points;
    const nPts = Math.floor(pts.length / 3);
    if (nPts < 2) continue;

    const firstIdx = 0;
    const lastIdx = (nPts - 1) * 3;
    const firstY = pts[firstIdx + 1];
    const lastY = pts[lastIdx + 1];
    const firstIsBase = firstY <= lastY;

    const terminals: Array<{
      idx: number;
      terminal: 'base' | 'top';
    }> = [
      { idx: firstIdx, terminal: firstIsBase ? 'base' : 'top' },
      { idx: lastIdx, terminal: firstIsBase ? 'top' : 'base' },
    ];

    for (const term of terminals) {
      const tx = pts[term.idx];
      const ty = pts[term.idx + 1];
      const tz = pts[term.idx + 2];
      const dx = pinEnuX - tx;
      const dz = pinEnuZ - tz;
      const distSq = dx * dx + dz * dz;

      if (distSq < bestLiftDistSq) {
        bestLiftDistSq = distSq;
        const dist2d = Math.sqrt(distSq);
        const pointGroundElevM = heightmap
          ? sampleHeightmapBilinear(
              heightmap.elevations,
              heightmap.gridX,
              heightmap.gridZ,
              heightmap.widthXM,
              heightmap.depthZM,
              tx,
              tz,
            )
          : ty - LIFT_TERMINAL_OFFSET_M;

        nearestLift = {
          liftId: lift.id,
          name: lift.name,
          liftType: lift.lift_type,
          terminal: term.terminal,
          distance2dM: dist2d,
          deltaZM: pointGroundElevM - groundElevM,
          pointXM: tx,
          pointZM: tz,
          pointGroundElevM,
        };
      }
    }
  }

  let snowlineRelation: PinSnowlineRelation | null = null;
  if (activeSnowlineM !== null && Number.isFinite(activeSnowlineM)) {
    const deltaM = groundElevM - activeSnowlineM;
    snowlineRelation = {
      status: deltaM >= 0 ? 'above' : 'below',
      snowlineM: activeSnowlineM,
      deltaM,
    };
  }

  return {
    pinXM: pinEnuX,
    pinZM: pinEnuZ,
    groundElevM,
    nearestRun,
    nearestLift,
    snowlineRelation,
  };
}
