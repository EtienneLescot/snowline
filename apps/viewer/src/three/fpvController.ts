// Pure First-Person View (FPV / Live Mountain POV) Controller (`REQ-FPV-01`, `REQ-FPV-02`).
// Operates strictly in 1:1 local metric ENU coordinates (`xM = +East`, `zM = +South = -North`,
// `yM = elevM`, `WORLD_SCALE = 0.01`, `exag = 1.0`):
// - `yawRad = 0` faces true geographic North (`local -Z`), `+PI/2` East (`+X`), `PI` South (`+Z`),
//   `-PI/2` West (`-X`).
// - `applyToCamera(camera, contentGroup)` transforms both eye position and look-ahead target
//   through `contentGroup.matrixWorld`, preserving true geographic orientation & bearings even
//   when `contentGroup.rotation.y` is rotated to `recommended_bearing_deg`.

import * as THREE from 'three';
import { sampleHeightmapBilinear } from '../geo/enu';
import type { Loaded3DPack, PinMarker3D } from '../types';
import type { SummitPointLocal } from './dioramaBuilder';

export type FpvViewpointKind = 'summit' | 'snowfront' | 'lift' | 'pin' | 'custom';

export interface FpvViewpoint {
  id: string;
  kind: FpvViewpointKind;
  label: string;
  xM: number;
  zM: number;
  elevM: number;
  yawRad: number;
  pitchRad: number;
  eyeHeightM?: number;
}

export interface FpvStateSnapshot {
  active: boolean;
  xM: number;
  zM: number;
  groundElevM: number;
  eyeHeightM: number;
  yawRad: number;
  pitchRad: number;
  headingDeg: number;
  cardinalFr: string;
  cardinalEn: string;
  localSlopeDeg: number;
  activeViewpointId: string | null;
}

export interface FpvTeleportOptions {
  yawRad?: number;
  pitchRad?: number;
  eyeHeightM?: number;
  viewpointId?: string | null;
  instant?: boolean;
}

const WORLD_SCALE = 0.01;
const MIN_PITCH_RAD = -1.28;
const MAX_PITCH_RAD = 1.28;
const MIN_EYE_HEIGHT_M = 2.0;
const MAX_EYE_HEIGHT_M = 60.0;
const DEFAULT_EYE_HEIGHT_M = 4.0;
const BASE_MOVE_SPEED_MPS = 42.0;
const BOOST_MULTIPLIER = 2.0;
const TELEPORT_DURATION_MS = 500.0;
const LOOK_DAMPING_RATE = 18.0;

const CARDINALS_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const CARDINALS_FR = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'] as const;

const MAJOR_LIFT_PRIORITY: Record<string, number> = {
  cable_car: 4,
  gondola: 4,
  mixed_lift: 3,
  chair_lift: 2,
  funicular: 2,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeHeadingDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function shortestAngleDelta(fromRad: number, toRad: number): number {
  let d = (toRad - fromRad) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function safeBoundsHalfExtents(pack: Loaded3DPack): { halfX: number; halfZ: number } {
  const widthXM = Math.max(10, pack.manifest.bounds_m.width_x_m);
  const depthZM = Math.max(10, pack.manifest.bounds_m.depth_z_m);
  const insetX = Math.min(40.0, widthXM * 0.2);
  const insetZ = Math.min(40.0, depthZM * 0.2);
  return {
    halfX: Math.max(1.0, widthXM * 0.5 - insetX),
    halfZ: Math.max(1.0, depthZM * 0.5 - insetZ),
  };
}

function samplePackGroundM(pack: Loaded3DPack, xM: number, zM: number): number {
  const { manifest, elevations } = pack;
  return sampleHeightmapBilinear(
    elevations,
    manifest.heightmap.grid_x,
    manifest.heightmap.grid_z,
    manifest.bounds_m.width_x_m,
    manifest.bounds_m.depth_z_m,
    xM,
    zM,
  );
}

/**
 * Converts a geographic compass heading in degrees (`0° = N`, `90° = E`, `180° = S`, `270° = O/W`)
 * into its 8-point cardinal label in French or English.
 */
export function headingToCardinal(headingDeg: number, lang: 'fr' | 'en'): string {
  const norm = normalizeHeadingDeg(Number.isFinite(headingDeg) ? headingDeg : 0);
  const idx = Math.round(norm / 45.0) % 8;
  return lang === 'fr' ? CARDINALS_FR[idx] : CARDINALS_EN[idx];
}

/**
 * Computes true local terrain slope in degrees at metric ENU `(xM, zM)` via centered bilinear
 * finite differences over `pack.elevations` (`1:1` unexaggerated meters).
 */
export function computeLocalTerrainSlopeDeg(
  pack: Loaded3DPack,
  xM: number,
  zM: number,
): number {
  const widthXM = pack.manifest.bounds_m.width_x_m;
  const depthZM = pack.manifest.bounds_m.depth_z_m;
  const gridX = pack.manifest.heightmap.grid_x;
  const gridZ = pack.manifest.heightmap.grid_z;
  if (widthXM <= 0 || depthZM <= 0 || gridX < 2 || gridZ < 2) return 0;

  const dxCell = widthXM / (gridX - 1);
  const dzCell = depthZM / (gridZ - 1);
  const epsX = clamp(dxCell * 0.5, 4.0, 25.0);
  const epsZ = clamp(dzCell * 0.5, 4.0, 25.0);

  const halfW = widthXM * 0.5;
  const halfD = depthZM * 0.5;

  const x0 = clamp(xM - epsX, -halfW, halfW);
  const x1 = clamp(xM + epsX, -halfW, halfW);
  const z0 = clamp(zM - epsZ, -halfD, halfD);
  const z1 = clamp(zM + epsZ, -halfD, halfD);

  const spanX = Math.max(1e-3, x1 - x0);
  const spanZ = Math.max(1e-3, z1 - z0);

  const eW = samplePackGroundM(pack, x0, zM);
  const eE = samplePackGroundM(pack, x1, zM);
  const eN = samplePackGroundM(pack, xM, z0);
  const eS = samplePackGroundM(pack, xM, z1);

  const dhdx = (eE - eW) / spanX;
  const dhdz = (eS - eN) / spanZ;
  const deg = Math.atan(Math.hypot(dhdx, dhdz)) * (180.0 / Math.PI);
  return Math.round(clamp(deg, 0, 89.9) * 10) / 10;
}

function aimToward(
  fromX: number,
  fromZ: number,
  fromEyeElevM: number,
  toX: number,
  toZ: number,
  toElevM: number,
  minPitch: number,
  maxPitch: number,
  fallbackPitch: number,
): { yawRad: number; pitchRad: number } {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const dist = Math.hypot(dx, dz);
  if (dist < 1.0) {
    return { yawRad: 0, pitchRad: fallbackPitch };
  }
  const yawRad = Math.atan2(dx, -dz);
  const rawPitch = Math.atan2(toElevM - fromEyeElevM, dist);
  return {
    yawRad,
    pitchRad: clamp(rawPitch, minPitch, maxPitch),
  };
}

/**
 * Computes ready-to-use oriented local-ENU First-Person viewpoints for a loaded ski domain
 * (`REQ-FPV-01`):
 * - `summit`: highest skiable summit facing downhill toward the resort core `(0, 0)`
 * - `snowfront`: densest low-elevation lift/run base cluster facing uphill toward `summit`
 * - up to 4 major `lift` terminals (`cable_car`/`gondola`/`chair_lift`/`mixed_lift`)
 * - `pin`: when an address/hotel pin is active, balcony view (`eyeHeightM = 6.0`) facing the
 *   nearest ski run (or summit)
 */
export function computeFpvViewpoints(
  pack: Loaded3DPack,
  summitLocal: SummitPointLocal,
  activePin?: PinMarker3D | null,
  pinNearestRunEnu?: { xM: number; zM: number } | null,
): FpvViewpoint[] {
  const { halfX, halfZ } = safeBoundsHalfExtents(pack);
  const clampXY = (x: number, z: number): [number, number] => [
    clamp(x, -halfX, halfX),
    clamp(z, -halfZ, halfZ),
  ];

  const viewpoints: FpvViewpoint[] = [];

  // 1. Summit viewpoint (facing downhill toward resort core `(0, 0)`)
  const [sumX, sumZ] = clampXY(summitLocal.xM, summitLocal.zM);
  const sumGroundM = samplePackGroundM(pack, sumX, sumZ);
  let sumTargetX = 0;
  let sumTargetZ = 0;
  if (Math.hypot(sumX, sumZ) < 80) {
    // If summit happens to sit near origin, face downhill toward the lowest snowfront / South
    sumTargetX = 0;
    sumTargetZ = Math.min(halfZ, 600);
  }
  const sumTargetElevM = samplePackGroundM(pack, sumTargetX, sumTargetZ);
  const sumAim = aimToward(
    sumX,
    sumZ,
    sumGroundM + DEFAULT_EYE_HEIGHT_M,
    sumTargetX,
    sumTargetZ,
    sumTargetElevM,
    -0.34,
    -0.05,
    -0.14,
  );
  viewpoints.push({
    id: 'summit',
    kind: 'summit',
    label: 'Sommet',
    xM: sumX,
    zM: sumZ,
    elevM: sumGroundM,
    yawRad: sumAim.yawRad,
    pitchRad: sumAim.pitchRad,
    eyeHeightM: DEFAULT_EYE_HEIGHT_M,
  });

  // 2. Snowfront viewpoint (densest low-elevation lift/run base cluster, facing uphill to summit)
  const skiMinM = pack.manifest.bounds_m.skiable_min_y_m;
  const skiMaxM = pack.manifest.bounds_m.skiable_max_y_m;
  const lowBandMaxM = skiMinM + Math.max(120, (skiMaxM - skiMinM) * 0.45);

  interface BaseSeed {
    x: number;
    z: number;
    elev: number;
    w: number;
  }
  const baseSeeds: BaseSeed[] = [];

  for (const lift of pack.vectors.lifts) {
    const pts = lift.points;
    if (!pts || pts.length < 6) continue;
    const last = pts.length - 3;
    const y0 = pts[1];
    const y1 = pts[last + 1];
    const lx = y0 <= y1 ? pts[0] : pts[last];
    const lz = y0 <= y1 ? pts[2] : pts[last + 2];
    const ly = Math.min(y0, y1);
    if (!Number.isFinite(lx) || !Number.isFinite(lz)) continue;
    const w = (ly <= lowBandMaxM ? 2.5 : 0.8) * (MAJOR_LIFT_PRIORITY[lift.lift_type] ? 1.4 : 1.0);
    baseSeeds.push({ x: lx, z: lz, elev: ly, w });
  }

  for (const run of pack.vectors.runs) {
    const pts = run.points;
    if (!pts || pts.length < 6) continue;
    const last = pts.length - 3;
    const y0 = pts[1];
    const y1 = pts[last + 1];
    const rx = y0 <= y1 ? pts[0] : pts[last];
    const rz = y0 <= y1 ? pts[2] : pts[last + 2];
    const ry = Math.min(y0, y1);
    if (!Number.isFinite(rx) || !Number.isFinite(rz)) continue;
    const w = ry <= lowBandMaxM ? 1.2 : 0.35;
    baseSeeds.push({ x: rx, z: rz, elev: ry, w });
  }

  let sfX = 0;
  let sfZ = 0;
  if (baseSeeds.length > 0) {
    const cellSizeM = 450.0;
    const cells = new Map<string, { wx: number; wz: number; w: number }>();
    for (const s of baseSeeds) {
      const key = `${Math.floor(s.x / cellSizeM)},${Math.floor(s.z / cellSizeM)}`;
      const cur = cells.get(key);
      if (cur) {
        cur.wx += s.x * s.w;
        cur.wz += s.z * s.w;
        cur.w += s.w;
      } else {
        cells.set(key, { wx: s.x * s.w, wz: s.z * s.w, w: s.w });
      }
    }
    let bestCell: { wx: number; wz: number; w: number } | null = null;
    for (const c of cells.values()) {
      if (!bestCell || c.w > bestCell.w) bestCell = c;
    }
    if (bestCell && bestCell.w > 0) {
      sfX = bestCell.wx / bestCell.w;
      sfZ = bestCell.wz / bestCell.w;
    }
  }
  const [clampedSfX, clampedSfZ] = clampXY(sfX, sfZ);
  const sfGroundM = samplePackGroundM(pack, clampedSfX, clampedSfZ);
  const sfAim = aimToward(
    clampedSfX,
    clampedSfZ,
    sfGroundM + DEFAULT_EYE_HEIGHT_M,
    sumX,
    sumZ,
    sumGroundM,
    0.03,
    0.32,
    0.12,
  );
  viewpoints.push({
    id: 'snowfront',
    kind: 'snowfront',
    label: 'Front de neige',
    xM: clampedSfX,
    zM: clampedSfZ,
    elevM: sfGroundM,
    yawRad: sfAim.yawRad,
    pitchRad: sfAim.pitchRad,
    eyeHeightM: DEFAULT_EYE_HEIGHT_M,
  });

  // 3. Up to 4 major lift terminals (deduplicated spatially for distinct panoramas)
  const liftCandidates = pack.vectors.lifts
    .filter((l) => l.points && l.points.length >= 6)
    .map((l) => {
      const pts = l.points;
      const last = pts.length - 3;
      const y0 = pts[1];
      const y1 = pts[last + 1];
      const topFirst = y0 >= y1;
      const topX = topFirst ? pts[0] : pts[last];
      const topZ = topFirst ? pts[2] : pts[last + 2];
      const botX = topFirst ? pts[last] : pts[0];
      const botZ = topFirst ? pts[last + 2] : pts[2];
      const prio = MAJOR_LIFT_PRIORITY[l.lift_type] ?? 0;
      const score = prio * 1000 + (l.vertical_rise_m || 0) + (l.name ? 120 : 0);
      return { lift: l, prio, score, topX, topZ, botX, botZ };
    })
    .sort((a, b) => b.score - a.score || b.lift.length_3d_m - a.lift.length_3d_m);

  const preferredLifts = liftCandidates.some((c) => c.prio > 0)
    ? liftCandidates.filter((c) => c.prio > 0)
    : liftCandidates;

  const pickedLiftCoords: Array<[number, number]> = [];
  for (const cand of preferredLifts) {
    if (pickedLiftCoords.length >= 4) break;
    // Alternate upper & lower terminals across major lifts for rich summit + village variety
    const useTop = pickedLiftCoords.length % 2 === 0;
    const rawX = useTop ? cand.topX : cand.botX;
    const rawZ = useTop ? cand.topZ : cand.botZ;
    const targetX = useTop ? cand.botX : cand.topX;
    const targetZ = useTop ? cand.botZ : cand.topZ;
    if (!Number.isFinite(rawX) || !Number.isFinite(rawZ)) continue;

    const [lx, lz] = clampXY(rawX, rawZ);
    const tooClose = pickedLiftCoords.some(
      ([px, pz]) => (px - lx) * (px - lx) + (pz - lz) * (pz - lz) < 180 * 180,
    );
    if (tooClose) continue;

    const groundM = samplePackGroundM(pack, lx, lz);
    const targetElevM = samplePackGroundM(pack, targetX, targetZ);
    const aim = aimToward(
      lx,
      lz,
      groundM + 5.0,
      targetX,
      targetZ,
      targetElevM,
      -0.28,
      0.26,
      useTop ? -0.10 : 0.10,
    );
    const idx = pickedLiftCoords.length;
    pickedLiftCoords.push([lx, lz]);
    viewpoints.push({
      id: `lift-${idx}`,
      kind: 'lift',
      label: cand.lift.name?.trim() || `Gare #${idx + 1}`,
      xM: lx,
      zM: lz,
      elevM: groundM,
      yawRad: aim.yawRad,
      pitchRad: aim.pitchRad,
      eyeHeightM: 5.0,
    });
  }

  // 4. Pinned hotel / chalet balcony viewpoint (`eyeHeightM = 6.0` facing nearest run or summit)
  if (activePin && Number.isFinite(activePin.xM) && Number.isFinite(activePin.zM)) {
    const [px, pz] = clampXY(activePin.xM, activePin.zM);
    const pinGroundM = samplePackGroundM(pack, px, pz);
    const hasRunTarget =
      pinNearestRunEnu &&
      Number.isFinite(pinNearestRunEnu.xM) &&
      Number.isFinite(pinNearestRunEnu.zM) &&
      Math.hypot(pinNearestRunEnu.xM - px, pinNearestRunEnu.zM - pz) > 12.0;
    const tx = hasRunTarget ? pinNearestRunEnu!.xM : sumX;
    const tz = hasRunTarget ? pinNearestRunEnu!.zM : sumZ;
    const tElevM = samplePackGroundM(pack, tx, tz);
    const pinAim = aimToward(px, pz, pinGroundM + 6.0, tx, tz, tElevM, -0.20, 0.30, 0.06);

    viewpoints.push({
      id: 'pin',
      kind: 'pin',
      label: activePin.name || 'Lieu épinglé',
      xM: px,
      zM: pz,
      elevM: pinGroundM,
      yawRad: pinAim.yawRad,
      pitchRad: pinAim.pitchRad,
      eyeHeightM: 6.0,
    });
  }

  return viewpoints;
}

interface ActiveTeleport {
  startMs: number;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  fromEyeH: number;
  toEyeH: number;
  fromYaw: number;
  deltaYaw: number;
  hasYaw: boolean;
  fromPitch: number;
  toPitch: number;
  hasPitch: boolean;
}

/**
 * Stateful 1:1 ground-anchored First-Person controller with damped 360° look, 500 ms ease-out
 * terrain teleportation, WASD/ZQSD/Arrow glide, and true geographic compass readout.
 */
export class FirstPersonController {
  private readonly pack: Loaded3DPack;
  private readonly halfX: number;
  private readonly halfZ: number;

  private active = false;
  private xM = 0;
  private zM = 0;
  private groundElevM = 0;
  private eyeHeightM = DEFAULT_EYE_HEIGHT_M;
  private yawRad = 0;
  private pitchRad = 0;
  private targetYawRad = 0;
  private targetPitchRad = 0;
  private activeViewpointId: string | null = null;
  private dirty = false;

  private teleport: ActiveTeleport | null = null;
  private readonly pressedKeys = new Set<string>();

  // Pre-allocated scratch vectors for zero-GC per-frame camera updates
  private readonly scratchEye = new THREE.Vector3();
  private readonly scratchTarget = new THREE.Vector3();

  constructor(pack: Loaded3DPack) {
    this.pack = pack;
    const extents = safeBoundsHalfExtents(pack);
    this.halfX = extents.halfX;
    this.halfZ = extents.halfZ;
    this.groundElevM = samplePackGroundM(pack, 0, 0);
  }

  enter(vp: FpvViewpoint): void {
    this.active = true;
    this.xM = clamp(vp.xM, -this.halfX, this.halfX);
    this.zM = clamp(vp.zM, -this.halfZ, this.halfZ);
    this.groundElevM = samplePackGroundM(this.pack, this.xM, this.zM);
    this.eyeHeightM = clamp(vp.eyeHeightM ?? DEFAULT_EYE_HEIGHT_M, MIN_EYE_HEIGHT_M, MAX_EYE_HEIGHT_M);
    this.yawRad = Number.isFinite(vp.yawRad) ? vp.yawRad : 0;
    this.targetYawRad = this.yawRad;
    this.pitchRad = clamp(Number.isFinite(vp.pitchRad) ? vp.pitchRad : 0, MIN_PITCH_RAD, MAX_PITCH_RAD);
    this.targetPitchRad = this.pitchRad;
    this.activeViewpointId = vp.id;
    this.teleport = null;
    this.pressedKeys.clear();
    this.dirty = true;
  }

  exit(): void {
    this.active = false;
    this.teleport = null;
    this.pressedKeys.clear();
    this.dirty = false;
  }

  isActive(): boolean {
    return this.active;
  }

  teleportTo(xM: number, zM: number, opts?: FpvTeleportOptions): void {
    const destX = clamp(Number.isFinite(xM) ? xM : this.xM, -this.halfX, this.halfX);
    const destZ = clamp(Number.isFinite(zM) ? zM : this.zM, -this.halfZ, this.halfZ);
    const hasYaw = typeof opts?.yawRad === 'number' && Number.isFinite(opts.yawRad);
    const hasPitch = typeof opts?.pitchRad === 'number' && Number.isFinite(opts.pitchRad);
    const destEyeH =
      typeof opts?.eyeHeightM === 'number' && Number.isFinite(opts.eyeHeightM)
        ? clamp(opts.eyeHeightM, MIN_EYE_HEIGHT_M, MAX_EYE_HEIGHT_M)
        : this.eyeHeightM;
    const destPitch = hasPitch
      ? clamp(opts!.pitchRad!, MIN_PITCH_RAD, MAX_PITCH_RAD)
      : this.targetPitchRad;

    this.activeViewpointId = opts?.viewpointId !== undefined ? opts.viewpointId : null;

    if (opts?.instant) {
      this.teleport = null;
      this.xM = destX;
      this.zM = destZ;
      this.groundElevM = samplePackGroundM(this.pack, destX, destZ);
      this.eyeHeightM = destEyeH;
      if (hasYaw) {
        this.yawRad = opts!.yawRad!;
        this.targetYawRad = opts!.yawRad!;
      }
      if (hasPitch) {
        this.pitchRad = destPitch;
        this.targetPitchRad = destPitch;
      }
      this.dirty = true;
      return;
    }

    this.teleport = {
      startMs: -1,
      fromX: this.xM,
      fromZ: this.zM,
      toX: destX,
      toZ: destZ,
      fromEyeH: this.eyeHeightM,
      toEyeH: destEyeH,
      fromYaw: this.yawRad,
      deltaYaw: hasYaw ? shortestAngleDelta(this.yawRad, opts!.yawRad!) : 0,
      hasYaw,
      fromPitch: this.pitchRad,
      toPitch: destPitch,
      hasPitch,
    };
    this.dirty = true;
  }

  addLookDelta(deltaYawRad: number, deltaPitchRad: number): void {
    if (!Number.isFinite(deltaYawRad) || !Number.isFinite(deltaPitchRad)) return;
    if (this.teleport) {
      this.teleport.hasYaw = false;
      this.teleport.hasPitch = false;
    }
    this.targetYawRad += deltaYawRad;
    this.targetPitchRad = clamp(this.targetPitchRad + deltaPitchRad, MIN_PITCH_RAD, MAX_PITCH_RAD);
    this.dirty = true;
  }

  setEyeHeight(eyeHeightM: number): void {
    if (!Number.isFinite(eyeHeightM)) return;
    const clamped = clamp(eyeHeightM, MIN_EYE_HEIGHT_M, MAX_EYE_HEIGHT_M);
    if (Math.abs(clamped - this.eyeHeightM) > 1e-4) {
      this.eyeHeightM = clamped;
      if (this.teleport) {
        this.teleport.fromEyeH = clamped;
        this.teleport.toEyeH = clamped;
      }
      this.dirty = true;
    }
  }

  setMoveKey(code: string, down: boolean): void {
    if (down) {
      this.pressedKeys.add(code);
    } else {
      this.pressedKeys.delete(code);
    }
  }

  clearMoveKeys(): void {
    this.pressedKeys.clear();
  }

  tick(dtSec: number, nowMs: number): boolean {
    if (!this.active) return false;

    const dt = clamp(Number.isFinite(dtSec) ? dtSec : 0, 0, 0.1);
    let moved = this.dirty;
    this.dirty = false;

    // 1. 500 ms cubic ease-out teleport interpolation
    if (this.teleport) {
      const tp = this.teleport;
      if (tp.startMs < 0) {
        tp.startMs = nowMs;
      }
      const rawT = TELEPORT_DURATION_MS > 0 ? (nowMs - tp.startMs) / TELEPORT_DURATION_MS : 1.0;
      const t = clamp(rawT, 0, 1);
      const inv = 1.0 - t;
      const ease = 1.0 - inv * inv * inv;

      this.xM = clamp(tp.fromX + (tp.toX - tp.fromX) * ease, -this.halfX, this.halfX);
      this.zM = clamp(tp.fromZ + (tp.toZ - tp.fromZ) * ease, -this.halfZ, this.halfZ);
      this.eyeHeightM = clamp(
        tp.fromEyeH + (tp.toEyeH - tp.fromEyeH) * ease,
        MIN_EYE_HEIGHT_M,
        MAX_EYE_HEIGHT_M,
      );
      if (tp.hasYaw) {
        this.yawRad = tp.fromYaw + tp.deltaYaw * ease;
        this.targetYawRad = this.yawRad;
      }
      if (tp.hasPitch) {
        this.pitchRad = clamp(
          tp.fromPitch + (tp.toPitch - tp.fromPitch) * ease,
          MIN_PITCH_RAD,
          MAX_PITCH_RAD,
        );
        this.targetPitchRad = this.pitchRad;
      }

      this.groundElevM = samplePackGroundM(this.pack, this.xM, this.zM);
      if (t >= 1.0) {
        this.teleport = null;
      }
      moved = true;
    }

    // 2. Smooth damped look rotation
    const dYaw = this.targetYawRad - this.yawRad;
    const dPitch = this.targetPitchRad - this.pitchRad;
    if (Math.abs(dYaw) > 1e-5 || Math.abs(dPitch) > 1e-5) {
      if (dt <= 0 || (Math.abs(dYaw) < 4e-4 && Math.abs(dPitch) < 4e-4)) {
        this.yawRad = this.targetYawRad;
        this.pitchRad = this.targetPitchRad;
      } else {
        const alpha = 1.0 - Math.exp(-LOOK_DAMPING_RATE * dt);
        this.yawRad += dYaw * alpha;
        this.pitchRad = clamp(this.pitchRad + dPitch * alpha, MIN_PITCH_RAD, MAX_PITCH_RAD);
      }
      moved = true;
    }

    // 3. WASD / ZQSD / Arrow keys terrain-clamped glide (~42 m/s, 2x with Shift)
    const fwdInput =
      (this.pressedKeys.has('KeyW') ||
      this.pressedKeys.has('KeyZ') ||
      this.pressedKeys.has('ArrowUp')
        ? 1
        : 0) -
      (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown') ? 1 : 0);

    const rightInput =
      (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight') ? 1 : 0) -
      (this.pressedKeys.has('KeyA') ||
      this.pressedKeys.has('KeyQ') ||
      this.pressedKeys.has('ArrowLeft')
        ? 1
        : 0);

    if ((fwdInput !== 0 || rightInput !== 0) && dt > 0) {
      this.teleport = null;
      const mag = Math.hypot(fwdInput, rightInput);
      const nf = fwdInput / mag;
      const nr = rightInput / mag;
      const boost =
        this.pressedKeys.has('ShiftLeft') || this.pressedKeys.has('ShiftRight')
          ? BOOST_MULTIPLIER
          : 1.0;
      const stepM = BASE_MOVE_SPEED_MPS * boost * dt;

      const fwdX = Math.sin(this.yawRad);
      const fwdZ = -Math.cos(this.yawRad);
      const rightX = Math.cos(this.yawRad);
      const rightZ = Math.sin(this.yawRad);

      this.xM = clamp(this.xM + (fwdX * nf + rightX * nr) * stepM, -this.halfX, this.halfX);
      this.zM = clamp(this.zM + (fwdZ * nf + rightZ * nr) * stepM, -this.halfZ, this.halfZ);
      this.groundElevM = samplePackGroundM(this.pack, this.xM, this.zM);
      this.activeViewpointId = null;
      moved = true;
    }

    return moved;
  }

  /**
   * Transforms local metric ENU observer pose and look-ahead vector through
   * `contentGroup.matrixWorld` so true geographic orientation & bearings match regardless of
   * `contentGroup.rotation.y` (`recommended_bearing_deg` vs North-up).
   */
  applyToCamera(camera: THREE.PerspectiveCamera, contentGroup: THREE.Object3D): void {
    contentGroup.updateMatrixWorld(true);

    const eyeElevM = this.groundElevM + this.eyeHeightM;
    const cosP = Math.cos(this.pitchRad);
    const lookDistM = 1000.0;

    this.scratchEye
      .set(this.xM * WORLD_SCALE, eyeElevM * WORLD_SCALE, this.zM * WORLD_SCALE)
      .applyMatrix4(contentGroup.matrixWorld);

    this.scratchTarget
      .set(
        (this.xM + Math.sin(this.yawRad) * cosP * lookDistM) * WORLD_SCALE,
        (eyeElevM + Math.sin(this.pitchRad) * lookDistM) * WORLD_SCALE,
        (this.zM - Math.cos(this.yawRad) * cosP * lookDistM) * WORLD_SCALE,
      )
      .applyMatrix4(contentGroup.matrixWorld);

    camera.position.copy(this.scratchEye);
    camera.up.set(0, 1, 0);
    camera.lookAt(this.scratchTarget);
  }

  /**
   * Returns current FPV telemetry snapshot with true geographic compass bearing (`headingDeg`),
   * accounting cleanly for `contentGroup.rotation.y` (local ENU `-Z` is always true geographic
   * North on the terrain block, so rotating `contentGroup` on the turntable preserves exact
   * geographic bearings relative to the mountain's landmarks).
   */
  getSnapshot(contentGroup: THREE.Object3D): FpvStateSnapshot {
    // Project local forward through world rotation and back by `-contentGroup.rotation.y`
    // to verify exact geographic ENU heading (`0° = N`, `90° = E`, `180° = S`, `270° = O/W`).
    const rotY = Number.isFinite(contentGroup.rotation?.y) ? contentGroup.rotation.y : 0;
    const localFwdX = Math.sin(this.yawRad);
    const localFwdZ = -Math.cos(this.yawRad);
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    // World XZ forward after Y rotation: (x*cosR + z*sinR, -x*sinR + z*cosR)
    const worldX = localFwdX * cosR + localFwdZ * sinR;
    const worldZ = -localFwdX * sinR + localFwdZ * cosR;
    // Inverse-rotate by `-rotY` back into true geographic ENU
    const geoX = worldX * cosR - worldZ * sinR;
    const geoZ = worldX * sinR + worldZ * cosR;

    const headingDeg = Math.round(normalizeHeadingDeg((Math.atan2(geoX, -geoZ) * 180.0) / Math.PI));
    const normHeading = headingDeg === 360 ? 0 : headingDeg;

    return {
      active: this.active,
      xM: this.xM,
      zM: this.zM,
      groundElevM: this.groundElevM,
      eyeHeightM: this.eyeHeightM,
      yawRad: this.yawRad,
      pitchRad: this.pitchRad,
      headingDeg: normHeading,
      cardinalFr: headingToCardinal(normHeading, 'fr'),
      cardinalEn: headingToCardinal(normHeading, 'en'),
      localSlopeDeg: computeLocalTerrainSlopeDeg(this.pack, this.xM, this.zM),
      activeViewpointId: this.activeViewpointId,
    };
  }
}
