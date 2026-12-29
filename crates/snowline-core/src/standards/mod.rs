//! Snowline scientific measurement standards (`REQ-STD-01..09`).

pub mod lifts;
pub mod linear;
pub mod scoring;
pub mod snow;
pub mod surface;
pub mod terrain;

use chrono::{DateTime, Utc};

use crate::CANONICAL_SCHEMA_VERSION;
use crate::geo_enu::{EnuPoint, EnuProjector, normalize_downward};
use crate::model::{
    Activity, ClaimedMetrics, ComputedDomainMetrics, SkiLift, SkiRun, SnowClimatology,
};

/// Input bundle for computing all canonical domain metrics deterministically.
pub struct DomainComputationInput<'a> {
    pub origin_lon: f64,
    pub origin_lat: f64,
    pub runs: Vec<SkiRun>,
    pub lifts: Vec<SkiLift>,
    pub snow: Option<SnowClimatology>,
    pub claimed: Option<ClaimedMetrics>,
    pub computed_at: DateTime<Utc>,
    /// Optional DEM slope angle evaluator `(x_m, y_m) -> Option<slope_deg>` for `Snowline-Surf Active`.
    pub dem_slope_deg: Option<&'a (dyn Fn(f64, f64) -> Option<f64> + Sync)>,
}

/// Output containing updated runs/lifts (normalized downhill & populated metrics) + domain aggregate.
pub struct DomainComputationResult {
    pub runs: Vec<SkiRun>,
    pub lifts: Vec<SkiLift>,
    pub metrics: ComputedDomainMetrics,
}

/// Computes every scientific standard (`REQ-STD-01..06`) for a domain in a single deterministic pass.
#[must_use]
pub fn compute_domain_metrics(input: DomainComputationInput<'_>) -> DomainComputationResult {
    let projector = EnuProjector::new(input.origin_lon, input.origin_lat);
    let mut runs = input.runs;
    let mut lifts = input.lifts;
    let mut runs_reversed = 0u32;

    // 1. Re-orient downhill runs & project to ENU
    let mut downhill_indices = Vec::new();
    let mut downhill_enu: Vec<Vec<EnuPoint>> = Vec::new();

    for (idx, run) in runs.iter_mut().enumerate() {
        if run.activity != Activity::Downhill {
            continue;
        }
        if normalize_downward(&mut run.geometry_3d, &mut run.elevation_profile) {
            run.was_reversed_during_norm = true;
            runs_reversed += 1;
        }
        run.difficulty_normalized = run.difficulty_raw.normalize(run.difficulty_convention);
        let enu: Vec<EnuPoint> = run
            .geometry_3d
            .iter()
            .map(|&p| projector.to_enu(p))
            .collect();
        if enu.len() >= 2 {
            downhill_indices.push(idx);
            downhill_enu.push(enu);
        }
    }

    // 2. Per-run slope & basic geometry metrics (REQ-STD-01, REQ-STD-05)
    for (&run_idx, enu) in downhill_indices.iter().zip(downhill_enu.iter()) {
        terrain::populate_run_geometry_and_slopes(&mut runs[run_idx], enu);
    }

    // 3. Linear standard: Raw 2D/3D + Snowline-Lin v1 R-tree deduplication (REQ-STD-01, REQ-STD-02)
    let linear_inputs: Vec<linear::LinearRunInput<'_>> = downhill_indices
        .iter()
        .zip(downhill_enu.iter())
        .map(|(&idx, enu)| linear::LinearRunInput {
            run: &runs[idx],
            enu,
        })
        .collect();
    let linear_out = linear::compute_linear_standard(&linear_inputs);
    for (local_i, &run_idx) in downhill_indices.iter().enumerate() {
        let stats = &linear_out.per_run[local_i];
        runs[run_idx].effective_length_3d_m = stats.effective_length_3d_m;
        runs[run_idx].overlap_factor = stats.overlap_factor;
        runs[run_idx].is_catwalk_suspect = stats.is_catwalk_suspect;
    }

    // 4. Surface standard: Snowline-Surf v1 (5 m groomed 3D union + 10 m active terrain, REQ-STD-03)
    let lift_enu: Vec<Vec<EnuPoint>> = lifts
        .iter()
        .map(|l| l.geometry_3d.iter().map(|&p| projector.to_enu(p)).collect())
        .collect();
    let polygon_enu: Vec<Option<Vec<EnuPoint>>> = downhill_indices
        .iter()
        .map(|&idx| {
            runs[idx]
                .polygon_ring
                .as_ref()
                .map(|ring| ring.iter().map(|&p| projector.to_enu(p)).collect())
        })
        .collect();
    let surface_inputs: Vec<surface::SurfaceRunInput<'_>> = downhill_indices
        .iter()
        .zip(downhill_enu.iter())
        .zip(polygon_enu.iter())
        .map(|((&idx, enu), poly)| surface::SurfaceRunInput {
            run: &runs[idx],
            enu,
            polygon_enu: poly.as_deref(),
        })
        .collect();
    let surface_out =
        surface::compute_surface_standard(&surface_inputs, &lift_enu, input.dem_slope_deg);
    for (local_i, &run_idx) in downhill_indices.iter().enumerate() {
        runs[run_idx].groomed_surface_3d_m2 = surface_out.per_run_groomed_surface_3d_m2[local_i];
    }

    // 5. Terrain analytics: DAG continuous vertical drop, hypsometry, aspect, slope distribution
    let terrain_runs: Vec<terrain::TerrainDomainRun<'_>> = downhill_indices
        .iter()
        .zip(downhill_enu.iter())
        .enumerate()
        .map(|(local_i, (&idx, enu))| terrain::TerrainDomainRun {
            run: &runs[idx],
            enu,
            micro_segments: &linear_out.per_run[local_i].segments,
        })
        .collect();
    let terrain_out = terrain::compute_domain_terrain(&terrain_runs);

    // 6. Lifts & VTMH (REQ-STD-06)
    let lifts_summary = lifts::compute_lifts_summary(
        &mut lifts,
        &lift_enu,
        surface_out.breakdown.groomed_surface_3d_ha,
        linear_out.breakdown.effective_linear_3d_m / 1000.0,
    );

    let metrics = ComputedDomainMetrics {
        schema_version: CANONICAL_SCHEMA_VERSION.to_string(),
        computed_at: input.computed_at,
        downhill_run_count: downhill_indices.len() as u32,
        runs_reversed_during_norm: runs_reversed,
        linear: linear_out.breakdown,
        surface: surface_out.breakdown,
        elevation_min_m: terrain_out.elevation_min_m,
        elevation_max_m: terrain_out.elevation_max_m,
        vertical_amplitude_m: terrain_out.vertical_amplitude_m,
        continuous_vertical_drop: terrain_out.continuous_vertical_drop,
        elevation_weighted_mean_m: terrain_out.elevation_weighted_mean_m,
        elevation_p10_m: terrain_out.elevation_p10_m,
        elevation_p50_m: terrain_out.elevation_p50_m,
        elevation_p90_m: terrain_out.elevation_p90_m,
        pct_above_2000m: terrain_out.pct_above_2000m,
        pct_above_2500m: terrain_out.pct_above_2500m,
        hypsometry_bins: terrain_out.hypsometry_bins,
        aspect: terrain_out.aspect,
        slopes: terrain_out.slopes,
        lifts: lifts_summary,
        snow: input.snow,
        claimed: input.claimed,
    };

    DomainComputationResult {
        runs,
        lifts,
        metrics,
    }
}
