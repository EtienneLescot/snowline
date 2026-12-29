//! Linear measurement standards: Raw 2D/3D (`REQ-STD-01`) and
//! `Snowline-Lin v1` segment-level R-tree overlap deduplication (`REQ-STD-02`).

use std::collections::HashSet;

use rstar::{AABB, RTree, RTreeObject};

use crate::geo_enu::EnuPoint;
use crate::model::{DifficultyRaw, GroomingType, LinearBreakdown, SkiRun};

pub const LINEAR_METHOD_ID: &str = "snowline_lin_v1";
const MICRO_SEGMENT_TARGET_M: f64 = 25.0;
const OVERLAP_DIST_2D_M: f64 = 15.0;
const OVERLAP_DELTA_Z_M: f64 = 15.0;
/// `cos(25°)` minimum dot product between unit tangent vectors.
const OVERLAP_MIN_COS_ANGLE: f64 = 0.906_307_787_036_649_9;
const CATWALK_MAX_SLOPE_DEG: f64 = 3.5;
const CATWALK_MIN_CONSECUTIVE_M: f64 = 150.0;

pub struct LinearRunInput<'a> {
    pub run: &'a SkiRun,
    pub enu: &'a [EnuPoint],
}

#[derive(Debug, Clone)]
pub struct WeightedMicroSegment {
    pub start: EnuPoint,
    pub end: EnuPoint,
    pub mid: EnuPoint,
    pub len_2d_m: f64,
    pub len_3d_m: f64,
    pub weight: f64,
    pub slope_deg: f64,
    pub is_catwalk: bool,
    pub is_ski_route: bool,
}

#[derive(Debug, Clone)]
pub struct PerRunLinearStats {
    pub effective_length_3d_m: f64,
    pub overlap_factor: f64,
    pub is_catwalk_suspect: bool,
    pub segments: Vec<WeightedMicroSegment>,
}

#[derive(Debug, Clone)]
pub struct LinearStandardOutput {
    pub breakdown: LinearBreakdown,
    pub per_run: Vec<PerRunLinearStats>,
}

#[derive(Debug, Clone, Copy)]
struct IndexedMicroSegment {
    run_idx: usize,
    start: EnuPoint,
    end: EnuPoint,
    mid: EnuPoint,
    dir_x: f64,
    dir_y: f64,
    len_2d_m: f64,
    len_3d_m: f64,
    slope_deg: f64,
    is_catwalk: bool,
    is_ski_route: bool,
}

impl RTreeObject for IndexedMicroSegment {
    type Envelope = AABB<[f64; 2]>;

    fn envelope(&self) -> Self::Envelope {
        let min_x = self.start.x_m.min(self.end.x_m);
        let max_x = self.start.x_m.max(self.end.x_m);
        let min_y = self.start.y_m.min(self.end.y_m);
        let max_y = self.start.y_m.max(self.end.y_m);
        AABB::from_corners([min_x, min_y], [max_x, max_y])
    }
}

/// Computes raw 2D and 3D polyline lengths in ENU coordinates (`REQ-STD-01`).
#[must_use]
pub fn polyline_lengths(enu: &[EnuPoint]) -> (f64, f64) {
    let mut len_2d = 0.0;
    let mut len_3d = 0.0;
    for pair in enu.windows(2) {
        len_2d += pair[0].dist_2d(pair[1]);
        len_3d += pair[0].dist_3d(pair[1]);
    }
    (len_2d, len_3d)
}

#[must_use]
pub fn is_ski_route_or_freeride(run: &SkiRun) -> bool {
    matches!(run.grooming, GroomingType::Backcountry)
        || matches!(
            run.difficulty_raw,
            DifficultyRaw::Freeride | DifficultyRaw::Extreme
        )
}

/// Resamples a 3D ENU polyline into roughly `MICRO_SEGMENT_TARGET_M` segments
/// and tags contiguous flat sections (`slope < 3.5°` for `>= 150 m`) as catwalk connectors.
fn build_micro_segments(
    run_idx: usize,
    run: &SkiRun,
    enu: &[EnuPoint],
) -> Vec<IndexedMicroSegment> {
    let ski_route = is_ski_route_or_freeride(run);
    let mut segments = Vec::new();

    for pair in enu.windows(2) {
        let a = pair[0];
        let b = pair[1];
        let seg_2d = a.dist_2d(b);
        let seg_3d = a.dist_3d(b);
        if seg_3d < 1e-6 {
            continue;
        }
        let n_sub = (seg_3d / MICRO_SEGMENT_TARGET_M).ceil().max(1.0) as usize;
        let inv_n = 1.0 / (n_sub as f64);
        let (dir_x, dir_y) = if seg_2d > 1e-9 {
            ((b.x_m - a.x_m) / seg_2d, (b.y_m - a.y_m) / seg_2d)
        } else {
            (0.0, 0.0)
        };
        let dz = (a.z_m - b.z_m).abs();
        let slope_deg = if seg_2d > 1e-9 {
            (dz / seg_2d).atan().to_degrees()
        } else {
            0.0
        };

        for k in 0..n_sub {
            let t0 = (k as f64) * inv_n;
            let t1 = ((k + 1) as f64) * inv_n;
            let s = EnuPoint::new(
                a.x_m + (b.x_m - a.x_m) * t0,
                a.y_m + (b.y_m - a.y_m) * t0,
                a.z_m + (b.z_m - a.z_m) * t0,
            );
            let e = EnuPoint::new(
                a.x_m + (b.x_m - a.x_m) * t1,
                a.y_m + (b.y_m - a.y_m) * t1,
                a.z_m + (b.z_m - a.z_m) * t1,
            );
            let mid = EnuPoint::new(
                0.5 * (s.x_m + e.x_m),
                0.5 * (s.y_m + e.y_m),
                0.5 * (s.z_m + e.z_m),
            );
            segments.push(IndexedMicroSegment {
                run_idx,
                start: s,
                end: e,
                mid,
                dir_x,
                dir_y,
                len_2d_m: seg_2d * inv_n,
                len_3d_m: seg_3d * inv_n,
                slope_deg,
                is_catwalk: false,
                is_ski_route: ski_route,
            });
        }
    }

    // Mark consecutive flat spans (< 3.5 deg for >= 150 m) as catwalk connectors (groomed runs only).
    if !ski_route {
        let mut i = 0;
        while i < segments.len() {
            if segments[i].slope_deg < CATWALK_MAX_SLOPE_DEG {
                let start_i = i;
                let mut span_m = 0.0;
                while i < segments.len() && segments[i].slope_deg < CATWALK_MAX_SLOPE_DEG {
                    span_m += segments[i].len_3d_m;
                    i += 1;
                }
                if span_m >= CATWALK_MIN_CONSECUTIVE_M {
                    for seg in &mut segments[start_i..i] {
                        seg.is_catwalk = true;
                    }
                }
            } else {
                i += 1;
            }
        }
    }

    segments
}

/// Shortest 2D Euclidean distance from point `p` to segment `(a, b)`.
#[inline]
fn point_to_segment_dist_2d(p: EnuPoint, a: EnuPoint, b: EnuPoint) -> f64 {
    let abx = b.x_m - a.x_m;
    let aby = b.y_m - a.y_m;
    let len_sq = abx * abx + aby * aby;
    if len_sq < 1e-12 {
        return p.dist_2d(a);
    }
    let t = (((p.x_m - a.x_m) * abx + (p.y_m - a.y_m) * aby) / len_sq).clamp(0.0, 1.0);
    let proj_x = a.x_m + t * abx;
    let proj_y = a.y_m + t * aby;
    (p.x_m - proj_x).hypot(p.y_m - proj_y)
}

/// Computes `REQ-STD-01` & `REQ-STD-02` deterministically and permutation-invariantly.
#[must_use]
pub fn compute_linear_standard(inputs: &[LinearRunInput<'_>]) -> LinearStandardOutput {
    let mut raw_2d_total = 0.0;
    let mut raw_3d_total = 0.0;

    let mut per_run_raw_segs: Vec<Vec<IndexedMicroSegment>> = Vec::with_capacity(inputs.len());
    let mut all_indexed: Vec<IndexedMicroSegment> = Vec::new();

    for (run_idx, item) in inputs.iter().enumerate() {
        let (r2d, r3d) = polyline_lengths(item.enu);
        raw_2d_total += r2d;
        raw_3d_total += r3d;
        let segs = build_micro_segments(run_idx, item.run, item.enu);
        all_indexed.extend_from_slice(&segs);
        per_run_raw_segs.push(segs);
    }

    let rtree = RTree::bulk_load(all_indexed);

    let mut groomed_ski_3d_m = 0.0;
    let mut catwalk_connector_3d_m = 0.0;
    let mut ski_route_freeride_3d_m = 0.0;
    let mut effective_2d_groomed_m = 0.0;
    let mut snowmaking_length_m = 0.0;

    let mut per_run = Vec::with_capacity(inputs.len());
    let mut distinct_other_runs: HashSet<usize> = HashSet::new();

    for (run_idx, segs) in per_run_raw_segs.iter().enumerate() {
        let run = inputs[run_idx].run;
        let mut run_raw_3d = 0.0;
        let mut run_eff_3d = 0.0;
        let mut run_catwalk_3d = 0.0;
        let mut weighted_segs = Vec::with_capacity(segs.len());

        for seg in segs {
            distinct_other_runs.clear();
            let query_env = AABB::from_corners(
                [
                    seg.mid.x_m - OVERLAP_DIST_2D_M,
                    seg.mid.y_m - OVERLAP_DIST_2D_M,
                ],
                [
                    seg.mid.x_m + OVERLAP_DIST_2D_M,
                    seg.mid.y_m + OVERLAP_DIST_2D_M,
                ],
            );

            for cand in rtree.locate_in_envelope_intersecting(&query_env) {
                if cand.run_idx == run_idx {
                    continue;
                }
                if (seg.mid.z_m - cand.mid.z_m).abs() >= OVERLAP_DELTA_Z_M {
                    continue;
                }
                let dot = (seg.dir_x * cand.dir_x + seg.dir_y * cand.dir_y).abs();
                if dot < OVERLAP_MIN_COS_ANGLE {
                    continue;
                }
                let dist = point_to_segment_dist_2d(seg.mid, cand.start, cand.end)
                    .min(point_to_segment_dist_2d(cand.mid, seg.start, seg.end));
                if dist < OVERLAP_DIST_2D_M {
                    distinct_other_runs.insert(cand.run_idx);
                }
            }

            let m = 1 + distinct_other_runs.len();
            let weight = 1.0 / (m as f64);

            run_raw_3d += seg.len_3d_m;
            run_eff_3d += weight * seg.len_3d_m;
            if seg.is_catwalk {
                run_catwalk_3d += seg.len_3d_m;
            }

            if seg.is_ski_route {
                ski_route_freeride_3d_m += weight * seg.len_3d_m;
            } else {
                effective_2d_groomed_m += weight * seg.len_2d_m;
                if seg.is_catwalk {
                    catwalk_connector_3d_m += weight * seg.len_3d_m;
                } else {
                    groomed_ski_3d_m += weight * seg.len_3d_m;
                }
                if run.snowmaking == Some(true) {
                    snowmaking_length_m += weight * seg.len_3d_m;
                }
            }

            weighted_segs.push(WeightedMicroSegment {
                start: seg.start,
                end: seg.end,
                mid: seg.mid,
                len_2d_m: seg.len_2d_m,
                len_3d_m: seg.len_3d_m,
                weight,
                slope_deg: seg.slope_deg,
                is_catwalk: seg.is_catwalk,
                is_ski_route: seg.is_ski_route,
            });
        }

        let overlap_factor = if run_raw_3d > 1e-9 {
            (run_eff_3d / run_raw_3d).clamp(0.0, 1.0)
        } else {
            1.0
        };
        let is_catwalk_suspect = run_raw_3d > 1e-9
            && (run_catwalk_3d / run_raw_3d >= 0.5 || run.slope_mean_deg < CATWALK_MAX_SLOPE_DEG);

        per_run.push(PerRunLinearStats {
            effective_length_3d_m: run_eff_3d,
            overlap_factor,
            is_catwalk_suspect,
            segments: weighted_segs,
        });
    }

    let effective_linear_3d_m = groomed_ski_3d_m + catwalk_connector_3d_m;
    let effective_linear_with_routes_3d_m = effective_linear_3d_m + ski_route_freeride_3d_m;
    let duplicate_overlap_ratio = if raw_3d_total > 1e-9 {
        (1.0 - (effective_linear_with_routes_3d_m / raw_3d_total)).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let snowmaking_ratio_pct = if effective_linear_3d_m > 1e-9 {
        (100.0 * snowmaking_length_m / effective_linear_3d_m).clamp(0.0, 100.0)
    } else {
        0.0
    };

    LinearStandardOutput {
        breakdown: LinearBreakdown {
            method_id: LINEAR_METHOD_ID.to_string(),
            raw_centerline_2d_m: raw_2d_total,
            raw_centerline_3d_m: raw_3d_total,
            effective_linear_3d_m,
            effective_linear_2d_m: effective_2d_groomed_m,
            groomed_ski_3d_m,
            catwalk_connector_3d_m,
            ski_route_freeride_3d_m,
            effective_linear_with_routes_3d_m,
            duplicate_overlap_ratio,
            snowmaking_length_m,
            snowmaking_ratio_pct,
        },
        per_run,
    }
}
