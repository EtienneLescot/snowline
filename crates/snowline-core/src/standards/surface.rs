//! Universal surface measurement standard: `Snowline-Surf v1` (`REQ-STD-03`).
//!
//! Computes:
//! 1. `groomed_surface_3d_ha` / `_2d_ha` / `_acres` on a sparse 5 m × 5 m ENU union grid
//!    with 3D slope surface correction `A_3D = A_2D / cos(theta)` (clamped at 60°).
//! 2. `active_terrain_ha` / `_acres` on a sparse 10 m × 10 m ENU grid within a 150 m
//!    topographic buffer around runs, filtered to skiable DEM slopes `[4°, 55°]`.
//! 3. `domain_footprint_km2` from the convex/concave infrastructure envelope.

use std::collections::{HashMap, HashSet};

use geo::{Area, ConvexHull, Coord, MultiPoint};

use crate::ACRES_PER_HECTARE;
use crate::geo_enu::EnuPoint;
use crate::model::{DifficultyTier, GroomingType, SkiRun, SurfaceBreakdown};
use crate::standards::linear::is_ski_route_or_freeride;

pub const SURFACE_METHOD_ID: &str = "snowline_surf_v1";
const GROOMED_CELL_M: f64 = 5.0;
const ACTIVE_CELL_M: f64 = 10.0;
const ACTIVE_BUFFER_M: f64 = 150.0;
const MAX_COS_SLOPE_DEG: f64 = 60.0;
const ACTIVE_MIN_SLOPE_DEG: f64 = 4.0;
const ACTIVE_MAX_SLOPE_DEG: f64 = 55.0;
const MAX_GROOMED_POLYGON_AREA_HA: f64 = 60.0;
const MAX_GROOMED_CORRIDOR_WIDTH_M: f64 = 180.0;
const WIDE_CORRIDOR_AREA_THRESHOLD_HA: f64 = 20.0;
const MAX_UNATTRIBUTED_POLYGON_AREA_HA: f64 = 15.0;

pub struct SurfaceRunInput<'a> {
    pub run: &'a SkiRun,
    pub enu: &'a [EnuPoint],
    pub polygon_enu: Option<&'a [EnuPoint]>,
}

#[derive(Debug, Clone)]
pub struct SurfaceStandardOutput {
    pub breakdown: SurfaceBreakdown,
    pub per_run_groomed_surface_3d_m2: Vec<f64>,
}

#[derive(Debug, Clone, Copy)]
struct GroomedCell {
    slope_deg: f32,
    measured: bool,
}

#[inline]
fn pack_cell(ix: i32, iy: i32) -> u64 {
    ((ix as u32 as u64) << 32) | (iy as u32 as u64)
}

/// Computes the 2D shoelace area (m²) and closed perimeter (m) of an ENU polygon ring.
#[must_use]
pub fn polygon_area_and_perimeter_2d(ring: &[EnuPoint]) -> (f64, f64) {
    let n = ring.len();
    if n < 3 {
        return (0.0, 0.0);
    }
    let mut sum_cross = 0.0;
    let mut perimeter = 0.0;
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        sum_cross += a.x_m * b.y_m - b.x_m * a.y_m;
        perimeter += a.dist_2d(b);
    }
    (0.5 * sum_cross.abs(), perimeter)
}

/// OSM Polygon Sanity Guard for `Snowline-Surf v1` (`REQ-STD-03`).
/// Rejects ungroomed gladed/freeride polygons, resort-boundary blobs (`A > 60 ha`),
/// giant bowl blobs (`W_eff > 180 m && A > 20 ha`), and unattributed blobs
/// (`Unknown` difficulty & grooming with `A > 15 ha`) from `groomed_surface_3d_ha`.
#[must_use]
pub fn is_valid_groomed_run_polygon(run: &SkiRun, ring: &[EnuPoint]) -> bool {
    if ring.len() < 3 {
        return false;
    }
    if run.is_gladed == Some(true) || is_ski_route_or_freeride(run) {
        return false;
    }
    let (area_m2, perimeter_m) = polygon_area_and_perimeter_2d(ring);
    if !area_m2.is_finite() || area_m2 <= 0.0 || !perimeter_m.is_finite() || perimeter_m <= 1e-6 {
        return false;
    }
    let area_ha = area_m2 / 10_000.0;
    if area_ha > MAX_GROOMED_POLYGON_AREA_HA {
        return false;
    }
    let effective_width_m = (2.0 * area_m2) / perimeter_m;
    if effective_width_m > MAX_GROOMED_CORRIDOR_WIDTH_M && area_ha > WIDE_CORRIDOR_AREA_THRESHOLD_HA
    {
        return false;
    }
    if run.difficulty_normalized == DifficultyTier::Unknown
        && run.grooming == GroomingType::Unknown
        && area_ha > MAX_UNATTRIBUTED_POLYGON_AREA_HA
    {
        return false;
    }
    true
}

/// Transparent width heuristic `width_model_v1` (`REQ-STD-03`).
/// Returns `(width_m, is_measured)`.
#[must_use]
pub fn resolve_run_width_m(run: &SkiRun) -> (f64, bool) {
    if let Some(w) = run.explicit_width_m
        && w > 0.5
    {
        return (w, true);
    }
    if run.is_catwalk_suspect {
        return (6.0, false);
    }
    let width = match run.difficulty_normalized {
        DifficultyTier::T1Beginner | DifficultyTier::T2Easy => 30.0,
        DifficultyTier::T3Intermediate => 25.0,
        DifficultyTier::T4Advanced | DifficultyTier::T5Expert => 20.0,
        DifficultyTier::T6Extreme => 20.0,
        DifficultyTier::Unknown => 25.0,
    };
    (width, false)
}

#[inline]
fn dist_sq_point_to_seg(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let abx = bx - ax;
    let aby = by - ay;
    let len_sq = abx * abx + aby * aby;
    if len_sq < 1e-12 {
        let dx = px - ax;
        let dy = py - ay;
        return dx * dx + dy * dy;
    }
    let t = (((px - ax) * abx + (py - ay) * aby) / len_sq).clamp(0.0, 1.0);
    let qx = ax + t * abx;
    let qy = ay + t * aby;
    let dx = px - qx;
    let dy = py - qy;
    dx * dx + dy * dy
}

fn point_in_polygon(px: f64, py: f64, ring: &[EnuPoint]) -> bool {
    let mut inside = false;
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i].x_m;
        let yi = ring[i].y_m;
        let xj = ring[j].x_m;
        let yj = ring[j].y_m;
        let intersect =
            ((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-15) + xi);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn rasterize_capsule_5m(
    a: EnuPoint,
    b: EnuPoint,
    half_width_m: f64,
    slope_deg: f32,
    measured: bool,
    grid: &mut HashMap<u64, GroomedCell>,
) -> f64 {
    let min_ix = ((a.x_m.min(b.x_m) - half_width_m) / GROOMED_CELL_M).floor() as i32;
    let max_ix = ((a.x_m.max(b.x_m) + half_width_m) / GROOMED_CELL_M).ceil() as i32;
    let min_iy = ((a.y_m.min(b.y_m) - half_width_m) / GROOMED_CELL_M).floor() as i32;
    let max_iy = ((a.y_m.max(b.y_m) + half_width_m) / GROOMED_CELL_M).ceil() as i32;
    let r_sq = half_width_m * half_width_m;
    let cos_theta = (slope_deg as f64)
        .clamp(0.0, MAX_COS_SLOPE_DEG)
        .to_radians()
        .cos();
    let cell_3d_m2 = (GROOMED_CELL_M * GROOMED_CELL_M) / cos_theta;

    let mut local_area = 0.0;
    for ix in min_ix..=max_ix {
        let cx = (ix as f64 + 0.5) * GROOMED_CELL_M;
        for iy in min_iy..=max_iy {
            let cy = (iy as f64 + 0.5) * GROOMED_CELL_M;
            if dist_sq_point_to_seg(cx, cy, a.x_m, a.y_m, b.x_m, b.y_m) <= r_sq {
                local_area += cell_3d_m2;
                let key = pack_cell(ix, iy);
                grid.entry(key)
                    .and_modify(|cell| {
                        cell.measured |= measured;
                        cell.slope_deg = cell.slope_deg.max(slope_deg);
                    })
                    .or_insert(GroomedCell {
                        slope_deg,
                        measured,
                    });
            }
        }
    }
    local_area
}

fn rasterize_polygon_5m(
    ring: &[EnuPoint],
    fallback_slope_deg: f32,
    grid: &mut HashMap<u64, GroomedCell>,
) -> f64 {
    if ring.len() < 3 {
        return 0.0;
    }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in ring {
        min_x = min_x.min(p.x_m);
        max_x = max_x.max(p.x_m);
        min_y = min_y.min(p.y_m);
        max_y = max_y.max(p.y_m);
    }
    let min_ix = (min_x / GROOMED_CELL_M).floor() as i32;
    let max_ix = (max_x / GROOMED_CELL_M).ceil() as i32;
    let min_iy = (min_y / GROOMED_CELL_M).floor() as i32;
    let max_iy = (max_y / GROOMED_CELL_M).ceil() as i32;
    let cos_theta = (fallback_slope_deg as f64)
        .clamp(0.0, MAX_COS_SLOPE_DEG)
        .to_radians()
        .cos();
    let cell_3d_m2 = (GROOMED_CELL_M * GROOMED_CELL_M) / cos_theta;

    let mut local_area = 0.0;
    for ix in min_ix..=max_ix {
        let cx = (ix as f64 + 0.5) * GROOMED_CELL_M;
        for iy in min_iy..=max_iy {
            let cy = (iy as f64 + 0.5) * GROOMED_CELL_M;
            if point_in_polygon(cx, cy, ring) {
                local_area += cell_3d_m2;
                let key = pack_cell(ix, iy);
                grid.entry(key)
                    .and_modify(|cell| {
                        cell.measured = true;
                        cell.slope_deg = cell.slope_deg.max(fallback_slope_deg);
                    })
                    .or_insert(GroomedCell {
                        slope_deg: fallback_slope_deg,
                        measured: true,
                    });
            }
        }
    }
    local_area
}

/// Computes `Snowline-Surf v1` (`REQ-STD-03`).
#[must_use]
pub fn compute_surface_standard(
    inputs: &[SurfaceRunInput<'_>],
    lift_enu: &[Vec<EnuPoint>],
    dem_slope_deg: Option<&(dyn Fn(f64, f64) -> Option<f64> + Sync)>,
) -> SurfaceStandardOutput {
    let mut groomed_grid: HashMap<u64, GroomedCell> = HashMap::new();
    let mut active_cells: HashSet<u64> = HashSet::new();
    let mut per_run_groomed_surface_3d_m2 = Vec::with_capacity(inputs.len());
    let mut footprint_coords: Vec<Coord<f64>> = Vec::new();

    for item in inputs {
        let ski_route = is_ski_route_or_freeride(item.run);
        for p in item.enu {
            footprint_coords.push(Coord { x: p.x_m, y: p.y_m });
        }

        // 1. Groomed surface 3D (5 m union grid)
        let mut run_area_3d = 0.0;
        if !ski_route {
            if let Some(ring) = item.polygon_enu
                && ring.len() >= 3
            {
                if is_valid_groomed_run_polygon(item.run, ring) {
                    run_area_3d = rasterize_polygon_5m(
                        ring,
                        item.run.slope_mean_deg.clamp(0.0, MAX_COS_SLOPE_DEG) as f32,
                        &mut groomed_grid,
                    );
                }
            } else if !item.run.is_area_polygon {
                let (width_m, is_measured) = resolve_run_width_m(item.run);
                let half_w = 0.5 * width_m;
                for pair in item.enu.windows(2) {
                    let a = pair[0];
                    let b = pair[1];
                    let d2 = a.dist_2d(b);
                    let dz = (a.z_m - b.z_m).abs();
                    let seg_slope = if d2 > 1e-6 {
                        (dz / d2).atan().to_degrees()
                    } else {
                        item.run.slope_mean_deg
                    };
                    let eff_slope = dem_slope_deg
                        .and_then(|f| f(0.5 * (a.x_m + b.x_m), 0.5 * (a.y_m + b.y_m)))
                        .unwrap_or(seg_slope)
                        .clamp(0.0, MAX_COS_SLOPE_DEG) as f32;
                    run_area_3d += rasterize_capsule_5m(
                        a,
                        b,
                        half_w,
                        eff_slope,
                        is_measured,
                        &mut groomed_grid,
                    );
                }
            }
        }
        per_run_groomed_surface_3d_m2.push(run_area_3d);

        // 2. Active skiable terrain (10 m grid, 150 m buffer, DEM slope mask [4°, 55°])
        // Simplify vertices to >= 40 m spacing before rasterizing the 150 m buffer for ~10x speedup (<0.5% delta).
        let r_sq = ACTIVE_BUFFER_M * ACTIVE_BUFFER_M;
        let mut simplified: Vec<EnuPoint> = Vec::with_capacity(item.enu.len());
        if let Some(&first) = item.enu.first() {
            simplified.push(first);
            let mut last = first;
            for &pt in item.enu.iter().skip(1) {
                if pt.dist_2d(last) >= 40.0 {
                    simplified.push(pt);
                    last = pt;
                }
            }
            if let Some(&end) = item.enu.last()
                && simplified.last() != Some(&end)
            {
                simplified.push(end);
            }
        }
        for pair in simplified.windows(2) {
            let a = pair[0];
            let b = pair[1];
            let d2 = a.dist_2d(b);
            let fallback_slope = if d2 > 1e-6 {
                ((a.z_m - b.z_m).abs() / d2).atan().to_degrees()
            } else {
                item.run.slope_mean_deg
            };
            let min_ix = ((a.x_m.min(b.x_m) - ACTIVE_BUFFER_M) / ACTIVE_CELL_M).floor() as i32;
            let max_ix = ((a.x_m.max(b.x_m) + ACTIVE_BUFFER_M) / ACTIVE_CELL_M).ceil() as i32;
            let min_iy = ((a.y_m.min(b.y_m) - ACTIVE_BUFFER_M) / ACTIVE_CELL_M).floor() as i32;
            let max_iy = ((a.y_m.max(b.y_m) + ACTIVE_BUFFER_M) / ACTIVE_CELL_M).ceil() as i32;

            for ix in min_ix..=max_ix {
                let cx = (ix as f64 + 0.5) * ACTIVE_CELL_M;
                for iy in min_iy..=max_iy {
                    let key = pack_cell(ix, iy);
                    if active_cells.contains(&key) {
                        continue;
                    }
                    let cy = (iy as f64 + 0.5) * ACTIVE_CELL_M;
                    if dist_sq_point_to_seg(cx, cy, a.x_m, a.y_m, b.x_m, b.y_m) <= r_sq {
                        let slope = dem_slope_deg
                            .and_then(|f| f(cx, cy))
                            .unwrap_or(fallback_slope);
                        if (ACTIVE_MIN_SLOPE_DEG..=ACTIVE_MAX_SLOPE_DEG).contains(&slope) {
                            active_cells.insert(key);
                        }
                    }
                }
            }
        }
    }

    for lift in lift_enu {
        for p in lift {
            footprint_coords.push(Coord { x: p.x_m, y: p.y_m });
        }
    }

    // Aggregate groomed 2D & 3D union areas
    let cell_2d_m2 = GROOMED_CELL_M * GROOMED_CELL_M;
    let mut groomed_2d_m2 = 0.0;
    let mut groomed_3d_m2 = 0.0;
    let mut measured_3d_m2 = 0.0;

    for cell in groomed_grid.values() {
        let cos_t = (cell.slope_deg as f64)
            .clamp(0.0, MAX_COS_SLOPE_DEG)
            .to_radians()
            .cos();
        let a3d = cell_2d_m2 / cos_t;
        groomed_2d_m2 += cell_2d_m2;
        groomed_3d_m2 += a3d;
        if cell.measured {
            measured_3d_m2 += a3d;
        }
    }

    let groomed_surface_2d_ha = groomed_2d_m2 / 10_000.0;
    let groomed_surface_3d_ha = groomed_3d_m2 / 10_000.0;
    let groomed_surface_3d_acres = groomed_surface_3d_ha * ACRES_PER_HECTARE;
    let measured_polygon_coverage_pct = if groomed_3d_m2 > 1e-9 {
        (100.0 * measured_3d_m2 / groomed_3d_m2).clamp(0.0, 100.0)
    } else {
        0.0
    };

    let active_terrain_ha =
        ((active_cells.len() as f64) * ACTIVE_CELL_M * ACTIVE_CELL_M) / 10_000.0;
    let active_terrain_acres = active_terrain_ha * ACRES_PER_HECTARE;

    let domain_footprint_km2 = if footprint_coords.len() >= 3 {
        let mp: MultiPoint<f64> = footprint_coords.into();
        let hull = mp.convex_hull();
        hull.unsigned_area() / 1_000_000.0
    } else {
        0.0
    };

    SurfaceStandardOutput {
        breakdown: SurfaceBreakdown {
            method_id: SURFACE_METHOD_ID.to_string(),
            groomed_surface_3d_ha,
            groomed_surface_2d_ha,
            groomed_surface_3d_acres,
            measured_polygon_coverage_pct,
            active_terrain_ha,
            active_terrain_acres,
            domain_footprint_km2,
        },
        per_run_groomed_surface_3d_m2,
    }
}
