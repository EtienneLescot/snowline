//! Terrain & hypsometry standards (`REQ-STD-04` & `REQ-STD-05`):
//! - 50 m sliding-window objective slope calculation & domain slope distribution
//! - Directed Acyclic Graph (DAG) longest continuous vertical drop without lifts
//! - 200 m elevation hypsometry bins, weighted quantiles (P10/P50/P90), snowline survival
//! - 8-sector cardinal aspect distribution

use std::collections::BTreeMap;

use rstar::{AABB, RTree, RTreeObject};

use crate::geo_enu::EnuPoint;
use crate::model::{
    AspectDistribution, ContinuousVerticalDrop, HypsometryBin, SkiRun, SlopeDistribution,
};
use crate::standards::linear::{WeightedMicroSegment, polyline_lengths};
use crate::standards::surface::resolve_run_width_m;

const SLOPE_WINDOW_M: f64 = 50.0;
const HYPSOMETRY_BIN_M: i32 = 200;
const DAG_TRANSFER_RADIUS_2D_M: f64 = 35.0;
const DAG_MAX_FLAT_UPHILL_M: f64 = 5.0;

pub struct TerrainDomainRun<'a> {
    pub run: &'a SkiRun,
    pub enu: &'a [EnuPoint],
    pub micro_segments: &'a [WeightedMicroSegment],
}

#[derive(Debug, Clone)]
pub struct DomainTerrainOutput {
    pub elevation_min_m: f64,
    pub elevation_max_m: f64,
    pub vertical_amplitude_m: f64,
    pub continuous_vertical_drop: ContinuousVerticalDrop,
    pub elevation_weighted_mean_m: f64,
    pub elevation_p10_m: f64,
    pub elevation_p50_m: f64,
    pub elevation_p90_m: f64,
    pub pct_above_2000m: f64,
    pub pct_above_2500m: f64,
    pub hypsometry_bins: Vec<HypsometryBin>,
    pub aspect: AspectDistribution,
    pub slopes: SlopeDistribution,
}

/// Snowline survival calculation from hypsometry bins (`REQ-MCP-02` / `REQ-UX-05`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SnowlineSurvival {
    pub snowline_elevation_m: f64,
    pub surviving_linear_3d_m: f64,
    pub surviving_linear_pct: f64,
    pub surviving_surface_3d_ha: f64,
    pub surviving_surface_pct: f64,
}

/// Interpolates the share of linear length and groomed surface strictly above `snowline_elevation_m`.
#[must_use]
pub fn compute_above_snowline(
    bins: &[HypsometryBin],
    snowline_elevation_m: f64,
) -> SnowlineSurvival {
    let mut total_lin = 0.0;
    let mut above_lin = 0.0;
    let mut total_surf = 0.0;
    let mut above_surf = 0.0;

    for bin in bins {
        total_lin += bin.effective_linear_3d_m;
        total_surf += bin.groomed_surface_3d_ha;

        let lo = bin.elev_min_m as f64;
        let hi = bin.elev_max_m as f64;
        let frac = if snowline_elevation_m <= lo {
            1.0
        } else if snowline_elevation_m >= hi {
            0.0
        } else {
            (hi - snowline_elevation_m) / (hi - lo)
        };
        above_lin += bin.effective_linear_3d_m * frac;
        above_surf += bin.groomed_surface_3d_ha * frac;
    }

    SnowlineSurvival {
        snowline_elevation_m,
        surviving_linear_3d_m: above_lin,
        surviving_linear_pct: if total_lin > 1e-9 {
            (100.0 * above_lin / total_lin).clamp(0.0, 100.0)
        } else {
            0.0
        },
        surviving_surface_3d_ha: above_surf,
        surviving_surface_pct: if total_surf > 1e-9 {
            (100.0 * above_surf / total_surf).clamp(0.0, 100.0)
        } else {
            0.0
        },
    }
}

/// Computes compass bearing in degrees `[0, 360)` where `0° = North`, `90° = East`, `180° = South`, `270° = West`.
#[must_use]
pub fn bearing_deg_from_enu_delta(dx_east: f64, dy_north: f64) -> f64 {
    if dx_east.abs() < 1e-12 && dy_north.abs() < 1e-12 {
        return 0.0;
    }
    let deg = dx_east.atan2(dy_north).to_degrees();
    (deg + 360.0) % 360.0
}

/// Populates per-run lengths, vertical drop/gain, 50 m sliding-window slopes, and dominant aspect.
pub fn populate_run_geometry_and_slopes(run: &mut SkiRun, enu: &[EnuPoint]) {
    if enu.len() < 2 {
        return;
    }

    let (len_2d, len_3d) = polyline_lengths(enu);
    run.length_2d_m = len_2d;
    run.length_3d_m = len_3d;

    let mut min_z = f64::INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    let mut drop_m = 0.0;
    let mut gain_m = 0.0;

    for p in enu {
        min_z = min_z.min(p.z_m);
        max_z = max_z.max(p.z_m);
    }

    // Cumulative 2D distance along the polyline for 50 m sliding-window slopes.
    let mut cum_d2 = Vec::with_capacity(enu.len());
    cum_d2.push(0.0);
    let mut sum_dx = 0.0;
    let mut sum_dy = 0.0;

    for pair in enu.windows(2) {
        let d2 = pair[0].dist_2d(pair[1]);
        cum_d2.push(cum_d2.last().copied().unwrap_or(0.0) + d2);
        let dz = pair[0].z_m - pair[1].z_m;
        if dz > 0.0 {
            drop_m += dz;
            // Weight downhill aspect vector by downhill travel.
            sum_dx += pair[1].x_m - pair[0].x_m;
            sum_dy += pair[1].y_m - pair[0].y_m;
        } else {
            gain_m += -dz;
        }
    }

    run.elevation_min_m = min_z;
    run.elevation_max_m = max_z;
    run.vertical_drop_m = drop_m;
    run.vertical_gain_m = gain_m;
    run.slope_mean_deg = if len_2d > 1e-6 {
        (drop_m / len_2d).atan().to_degrees()
    } else {
        0.0
    };
    run.aspect_deg = bearing_deg_from_enu_delta(sum_dx, sum_dy);

    // Sample sliding 50 m windows every 10 m along the polyline.
    let total_2d = *cum_d2.last().unwrap_or(&0.0);
    let mut window_slopes = Vec::new();
    if total_2d >= SLOPE_WINDOW_M {
        let step = 10.0;
        let mut s = 0.0;
        while s + SLOPE_WINDOW_M <= total_2d + 1e-6 {
            let z0 = sample_elev_at_dist(enu, &cum_d2, s);
            let z1 = sample_elev_at_dist(enu, &cum_d2, (s + SLOPE_WINDOW_M).min(total_2d));
            let dist = ((s + SLOPE_WINDOW_M).min(total_2d) - s).max(1e-6);
            let slope = ((z0 - z1).max(0.0) / dist).atan().to_degrees();
            window_slopes.push(slope);
            s += step;
        }
    } else if total_2d > 1e-6 {
        window_slopes.push(run.slope_mean_deg);
    }

    if !window_slopes.is_empty() {
        window_slopes.sort_by(|a, b| a.total_cmp(b));
        run.slope_max_50m_deg = *window_slopes.last().unwrap_or(&0.0);
        let p90_idx = (((window_slopes.len() - 1) as f64) * 0.90).round() as usize;
        run.slope_p90_deg = window_slopes[p90_idx.min(window_slopes.len() - 1)];
    } else {
        run.slope_max_50m_deg = run.slope_mean_deg;
        run.slope_p90_deg = run.slope_mean_deg;
    }
}

fn sample_elev_at_dist(enu: &[EnuPoint], cum_d2: &[f64], target_d: f64) -> f64 {
    if target_d <= 0.0 {
        return enu[0].z_m;
    }
    let last_idx = cum_d2.len() - 1;
    if target_d >= cum_d2[last_idx] {
        return enu[last_idx].z_m;
    }
    let idx = cum_d2.partition_point(|&d| d < target_d).saturating_sub(1);
    let d0 = cum_d2[idx];
    let d1 = cum_d2[idx + 1];
    let span = (d1 - d0).max(1e-9);
    let t = ((target_d - d0) / span).clamp(0.0, 1.0);
    enu[idx].z_m + (enu[idx + 1].z_m - enu[idx].z_m) * t
}

#[derive(Debug, Clone, Copy)]
struct DagVertex {
    vertex_id: usize,
    run_idx: usize,
    local_idx: usize,
    pt: EnuPoint,
}

impl RTreeObject for DagVertex {
    type Envelope = AABB<[f64; 2]>;

    fn envelope(&self) -> Self::Envelope {
        AABB::from_point([self.pt.x_m, self.pt.y_m])
    }
}

/// Computes the longest continuous skiable vertical drop without taking a lift (`REQ-STD-04`).
/// Uses a strictly elevation-ordered DAG over sampled run vertices (cycle-free by construction).
#[must_use]
pub fn compute_continuous_vertical_drop_dag(
    runs: &[TerrainDomainRun<'_>],
) -> ContinuousVerticalDrop {
    let mut vertices: Vec<DagVertex> = Vec::new();
    let mut run_vertex_ranges: Vec<(usize, usize)> = Vec::with_capacity(runs.len());

    // Sample vertices along each run roughly every <= 50 m while keeping start & end exact.
    for (run_idx, item) in runs.iter().enumerate() {
        let start_id = vertices.len();
        if item.enu.len() < 2 {
            run_vertex_ranges.push((start_id, start_id));
            continue;
        }
        let mut local_idx = 0usize;
        vertices.push(DagVertex {
            vertex_id: vertices.len(),
            run_idx,
            local_idx,
            pt: item.enu[0],
        });
        local_idx += 1;

        for pair in item.enu.windows(2) {
            let a = pair[0];
            let b = pair[1];
            let d = a.dist_2d(b);
            let subs = (d / 50.0).ceil().max(1.0) as usize;
            for k in 1..=subs {
                let t = (k as f64) / (subs as f64);
                let pt = EnuPoint::new(
                    a.x_m + (b.x_m - a.x_m) * t,
                    a.y_m + (b.y_m - a.y_m) * t,
                    a.z_m + (b.z_m - a.z_m) * t,
                );
                vertices.push(DagVertex {
                    vertex_id: vertices.len(),
                    run_idx,
                    local_idx,
                    pt,
                });
                local_idx += 1;
            }
        }
        run_vertex_ranges.push((start_id, vertices.len()));
    }

    let n = vertices.len();
    if n < 2 {
        return ContinuousVerticalDrop::default();
    }

    // Build adjacency list ensuring acyclicity:
    // Order key: higher elevation first; tie-break by (run_idx, local_idx).
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| {
        vertices[b]
            .pt
            .z_m
            .total_cmp(&vertices[a].pt.z_m)
            .then_with(|| vertices[a].run_idx.cmp(&vertices[b].run_idx))
            .then_with(|| vertices[a].local_idx.cmp(&vertices[b].local_idx))
    });
    let mut rank = vec![0usize; n];
    for (pos, &vid) in order.iter().enumerate() {
        rank[vid] = pos;
    }

    let rtree = RTree::bulk_load(vertices.clone());
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];

    // 1. Intra-run forward edges (allowing gentle flat connectors <= DAG_MAX_FLAT_UPHILL_M).
    for &(start, end) in &run_vertex_ranges {
        if end <= start + 1 {
            continue;
        }
        for u in start..(end - 1) {
            let v = u + 1;
            let uphill = vertices[v].pt.z_m - vertices[u].pt.z_m;
            if uphill <= DAG_MAX_FLAT_UPHILL_M && rank[u] < rank[v] {
                adj[u].push(v);
            }
        }
    }

    // 2. Inter-run transfer edges within 35 m 2D when strictly respecting topological order.
    for u in 0..n {
        let pu = vertices[u].pt;
        let query = AABB::from_corners(
            [
                pu.x_m - DAG_TRANSFER_RADIUS_2D_M,
                pu.y_m - DAG_TRANSFER_RADIUS_2D_M,
            ],
            [
                pu.x_m + DAG_TRANSFER_RADIUS_2D_M,
                pu.y_m + DAG_TRANSFER_RADIUS_2D_M,
            ],
        );
        for cand in rtree.locate_in_envelope_intersecting(&query) {
            if cand.run_idx == vertices[u].run_idx {
                continue;
            }
            if rank[u] >= rank[cand.vertex_id] {
                continue;
            }
            if pu.dist_2d(cand.pt) <= DAG_TRANSFER_RADIUS_2D_M
                && (cand.pt.z_m - pu.z_m) <= DAG_MAX_FLAT_UPHILL_M
            {
                adj[u].push(cand.vertex_id);
            }
        }
    }

    // Longest-start-elevation DP along topological order.
    let mut best_start_z: Vec<f64> = vertices.iter().map(|v| v.pt.z_m).collect();
    let mut pred: Vec<Option<usize>> = vec![None; n];

    for &u in &order {
        let cur_start = best_start_z[u];
        for &v in &adj[u] {
            if cur_start > best_start_z[v] + 1e-6 {
                best_start_z[v] = cur_start;
                pred[v] = Some(u);
            }
        }
    }

    // Select vertex `v` maximizing `best_start_z[v] - vertices[v].pt.z_m`.
    let mut best_end = 0usize;
    let mut best_drop = -1.0f64;
    for v in 0..n {
        let drop = best_start_z[v] - vertices[v].pt.z_m;
        if drop > best_drop {
            best_drop = drop;
            best_end = v;
        }
    }

    if best_drop <= 0.0 {
        return ContinuousVerticalDrop::default();
    }

    // Reconstruct path from `best_end` back to root.
    let mut path_vids = Vec::new();
    let mut cur = Some(best_end);
    while let Some(id) = cur {
        path_vids.push(id);
        cur = pred[id];
    }
    path_vids.reverse();

    let mut chain_run_ids = Vec::new();
    let mut chain_points_enu = Vec::with_capacity(path_vids.len());
    let mut horiz_len = 0.0;

    for (i, &vid) in path_vids.iter().enumerate() {
        let v = vertices[vid];
        let run_id = &runs[v.run_idx].run.id;
        if chain_run_ids.last() != Some(run_id) {
            chain_run_ids.push(run_id.clone());
        }
        if i > 0 {
            horiz_len += vertices[path_vids[i - 1]].pt.dist_2d(v.pt);
        }
        chain_points_enu.push([v.pt.x_m, v.pt.y_m, v.pt.z_m]);
    }

    let start_elev_m = vertices[path_vids[0]].pt.z_m;
    let end_elev_m = vertices[*path_vids.last().unwrap_or(&0)].pt.z_m;

    ContinuousVerticalDrop {
        drop_m: (start_elev_m - end_elev_m).max(0.0),
        start_elev_m,
        end_elev_m,
        horizontal_length_m: horiz_len,
        chain_run_ids,
        chain_points_enu,
    }
}

/// Computes domain-level elevation bounds, hypsometry, aspect rose, objective slope buckets, and DAG drop.
#[must_use]
pub fn compute_domain_terrain(runs: &[TerrainDomainRun<'_>]) -> DomainTerrainOutput {
    let mut elev_min = f64::INFINITY;
    let mut elev_max = f64::NEG_INFINITY;

    // Accumulators weighted by effective linear length `w * len_3d`.
    let mut elev_samples: Vec<(f64, f64)> = Vec::new(); // (mid_z, weight_len)
    let mut slope_samples: Vec<(f64, f64)> = Vec::new(); // (slope_deg, weight_len)
    let mut bins_map: BTreeMap<i32, (f64, f64)> = BTreeMap::new(); // elev_min -> (lin_m, surf_ha)
    let mut aspect_bins = [0.0f64; 8];
    let mut aspect_total = 0.0f64;

    let mut total_w_len = 0.0;
    let mut above_2000_len = 0.0;
    let mut above_2500_len = 0.0;
    let mut gentle_len = 0.0;
    let mut moderate_len = 0.0;
    let mut sustained_len = 0.0;
    let mut steep_len = 0.0;
    let mut extreme_len = 0.0;
    let mut max_50m_slope = 0.0f64;

    for item in runs {
        for p in item.enu {
            elev_min = elev_min.min(p.z_m);
            elev_max = elev_max.max(p.z_m);
        }
        max_50m_slope = max_50m_slope.max(item.run.slope_max_50m_deg);
        let (width_m, _) = resolve_run_width_m(item.run);

        for seg in item.micro_segments {
            let eff_len = seg.weight * seg.len_3d_m;
            if eff_len <= 1e-9 {
                continue;
            }
            total_w_len += eff_len;
            elev_samples.push((seg.mid.z_m, eff_len));
            slope_samples.push((seg.slope_deg, eff_len));

            if seg.mid.z_m >= 2000.0 {
                above_2000_len += eff_len;
            }
            if seg.mid.z_m >= 2500.0 {
                above_2500_len += eff_len;
            }

            // 200 m hypsometry bin
            let bin_lo =
                ((seg.mid.z_m / (HYPSOMETRY_BIN_M as f64)).floor() as i32) * HYPSOMETRY_BIN_M;
            let seg_surf_ha = if seg.is_ski_route {
                0.0
            } else {
                (eff_len * width_m) / 10_000.0
            };
            let entry = bins_map.entry(bin_lo).or_insert((0.0, 0.0));
            entry.0 += eff_len;
            entry.1 += seg_surf_ha;

            // Objective slope buckets
            if seg.slope_deg < 10.0 {
                gentle_len += eff_len;
            } else if seg.slope_deg < 18.0 {
                moderate_len += eff_len;
            } else if seg.slope_deg < 26.0 {
                sustained_len += eff_len;
            } else if seg.slope_deg < 35.0 {
                steep_len += eff_len;
            } else {
                extreme_len += eff_len;
            }

            // Aspect sector (0 = N, 1 = NE, ..., 7 = NW)
            let dx = seg.end.x_m - seg.start.x_m;
            let dy = seg.end.y_m - seg.start.y_m;
            if dx.hypot(dy) > 1e-6 {
                let bearing = bearing_deg_from_enu_delta(dx, dy);
                let sector = (((bearing + 22.5) % 360.0) / 45.0).floor() as usize;
                aspect_bins[sector.min(7)] += eff_len;
                aspect_total += eff_len;
            }
        }
    }

    if !elev_min.is_finite() {
        elev_min = 0.0;
        elev_max = 0.0;
    }

    let elev_weighted_mean = if total_w_len > 1e-9 {
        elev_samples.iter().map(|(z, w)| z * w).sum::<f64>() / total_w_len
    } else {
        0.0
    };
    let elev_p10 = weighted_quantile(&mut elev_samples, 0.10);
    let elev_p50 = weighted_quantile(&mut elev_samples, 0.50);
    let elev_p90 = weighted_quantile(&mut elev_samples, 0.90);

    let weighted_mean_slope_deg = if total_w_len > 1e-9 {
        slope_samples.iter().map(|(s, w)| s * w).sum::<f64>() / total_w_len
    } else {
        0.0
    };
    let weighted_p90_slope_deg = weighted_quantile(&mut slope_samples, 0.90);

    let pct = |v: f64| -> f64 {
        if total_w_len > 1e-9 {
            100.0 * v / total_w_len
        } else {
            0.0
        }
    };

    let hypsometry_bins = bins_map
        .into_iter()
        .map(|(lo, (lin_m, surf_ha))| HypsometryBin {
            elev_min_m: lo,
            elev_max_m: lo + HYPSOMETRY_BIN_M,
            effective_linear_3d_m: lin_m,
            groomed_surface_3d_ha: surf_ha,
        })
        .collect();

    let norm_aspect = |idx: usize| -> f64 {
        if aspect_total > 1e-9 {
            aspect_bins[idx] / aspect_total
        } else {
            0.0
        }
    };
    let aspect = AspectDistribution {
        north: norm_aspect(0),
        north_east: norm_aspect(1),
        east: norm_aspect(2),
        south_east: norm_aspect(3),
        south: norm_aspect(4),
        south_west: norm_aspect(5),
        west: norm_aspect(6),
        north_west: norm_aspect(7),
    };

    let slopes = SlopeDistribution {
        gentle_lt_10_pct: pct(gentle_len),
        moderate_10_18_pct: pct(moderate_len),
        sustained_18_26_pct: pct(sustained_len),
        steep_26_35_pct: pct(steep_len),
        extreme_gt_35_pct: pct(extreme_len),
        weighted_mean_slope_deg,
        weighted_p90_slope_deg,
        max_50m_slope_deg: max_50m_slope,
    };

    let continuous_vertical_drop = compute_continuous_vertical_drop_dag(runs);

    DomainTerrainOutput {
        elevation_min_m: elev_min,
        elevation_max_m: elev_max,
        vertical_amplitude_m: (elev_max - elev_min).max(0.0),
        continuous_vertical_drop,
        elevation_weighted_mean_m: elev_weighted_mean,
        elevation_p10_m: elev_p10,
        elevation_p50_m: elev_p50,
        elevation_p90_m: elev_p90,
        pct_above_2000m: pct(above_2000_len),
        pct_above_2500m: pct(above_2500_len),
        hypsometry_bins,
        aspect,
        slopes,
    }
}

fn weighted_quantile(samples: &mut [(f64, f64)], q: f64) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    samples.sort_by(|a, b| a.0.total_cmp(&b.0));
    let total_w: f64 = samples.iter().map(|(_, w)| *w).sum();
    if total_w <= 1e-12 {
        return samples[0].0;
    }
    let target = total_w * q.clamp(0.0, 1.0);
    let mut acc = 0.0;
    for &(val, w) in samples.iter() {
        acc += w;
        if acc >= target {
            return val;
        }
    }
    samples.last().map_or(0.0, |s| s.0)
}
