//! Full `Domain3DPack v1` builder connecting canonical domain runs/lifts with real Terrarium DEM.

use std::fs;
use std::path::{Path, PathBuf};

use snowline_core::{
    CatalogEntry, ComputedDomainMetrics, EnuProjector, GeoPoint, SkiDomain, SkiLift, SkiRun,
    standards::scoring::ScoringPreset,
};
use snowline_ingest::terrarium::{TERRARIUM_ATTRIBUTION, TerrariumDemClient};

use crate::{
    BoundsMeters, DOMAIN_3D_PACK_SCHEMA_VERSION, Domain3DPackManifest, Domain3DVectors,
    ExportError, HeightmapMeta, LIFT_MIDSPAN_OFFSET_M, LIFT_TERMINAL_OFFSET_M,
    LongestVerticalChain3D, RUN_DRAPE_OFFSET_M, VectorLift3D, VectorRun3D, decode_heightmap_u16_le,
    drape_polyline_onto_heightmap, encode_heightmap_u16_le, sample_heightmap_bilinear,
};

pub const DEFAULT_GRID_SIZE: u32 = 257;

/// Computes the re-centered ENU projector and padded terrain block dimensions
/// `(centered_proj, width_x_m, depth_z_m)` covering all runs and lifts (`REQ-3D-02`, `REQ-GEO-00`).
#[must_use]
pub fn compute_centered_projector(
    centroid: GeoPoint,
    runs: &[SkiRun],
    lifts: &[SkiLift],
) -> (EnuProjector, f64, f64) {
    let projector = EnuProjector::new(centroid.lon, centroid.lat);

    // Compute exact ENU extent covering all runs and lifts.
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    for r in runs {
        for &pt in &r.geometry_3d {
            let e = projector.to_enu(pt);
            min_x = min_x.min(e.x_m);
            max_x = max_x.max(e.x_m);
            min_y = min_y.min(e.y_m);
            max_y = max_y.max(e.y_m);
        }
    }
    for l in lifts {
        for &pt in &l.geometry_3d {
            let e = projector.to_enu(pt);
            min_x = min_x.min(e.x_m);
            max_x = max_x.max(e.x_m);
            min_y = min_y.min(e.y_m);
            max_y = max_y.max(e.y_m);
        }
    }
    if !min_x.is_finite() {
        min_x = -500.0;
        max_x = 500.0;
        min_y = -500.0;
        max_y = 500.0;
    }

    // Re-center ENU projector on exact bounding box midpoint.
    let mid_enu_x = 0.5 * (min_x + max_x);
    let mid_enu_y = 0.5 * (min_y + max_y);
    let mid_geo = projector.from_enu(snowline_core::EnuPoint::new(mid_enu_x, mid_enu_y, 0.0));
    let centered_proj = EnuProjector::new(mid_geo.lon, mid_geo.lat);

    let raw_w = (max_x - min_x).max(400.0);
    let raw_d = (max_y - min_y).max(400.0);
    let margin_x = (raw_w * 0.15).max(500.0);
    let margin_z = (raw_d * 0.15).max(500.0);
    let width_x_m = raw_w + 2.0 * margin_x;
    let depth_z_m = raw_d + 2.0 * margin_z;

    (centered_proj, width_x_m, depth_z_m)
}

/// Builds and atomically writes `packs/<slug>/{manifest.json, heightmap.bin, vectors.json}` (`REQ-3D-02`).
pub async fn build_domain_3d_pack(
    domain: &SkiDomain,
    metrics: &ComputedDomainMetrics,
    runs: &[SkiRun],
    lifts: &[SkiLift],
    dem: &TerrariumDemClient,
    packs_root: &Path,
) -> Result<(PathBuf, Domain3DPackManifest), ExportError> {
    let projector = EnuProjector::new(domain.centroid.lon, domain.centroid.lat);
    let (centered_proj, width_x_m, depth_z_m) =
        compute_centered_projector(domain.centroid, runs, lifts);

    let grid_x = DEFAULT_GRID_SIZE;
    let grid_z = DEFAULT_GRID_SIZE;

    let (raw_elevs, zoom) = dem
        .sample_enu_heightmap(&centered_proj, width_x_m, depth_z_m, grid_x, grid_z)
        .await
        .map_err(|e| ExportError::Dem(e.to_string()))?;

    let (hm_bytes, min_elev_m, max_elev_m) = encode_heightmap_u16_le(&raw_elevs, grid_x, grid_z)?;
    // Decode quantized heightmap so draping matches EXACTLY what Three.js renders (zero Z-fighting!).
    let quantized_elevs =
        decode_heightmap_u16_le(&hm_bytes, grid_x, grid_z, min_elev_m, max_elev_m)?;

    // Drape runs (+3 m constant offset) & compute median DEM reconciliation delta.
    let mut all_deltas: Vec<f64> = Vec::new();
    let mut vector_runs = Vec::with_capacity(runs.len());
    for r in runs {
        let enu_pts: Vec<[f64; 3]> = r
            .geometry_3d
            .iter()
            .map(|&p| {
                let e = centered_proj.to_enu(p);
                [e.x_m, e.y_m, e.z_m]
            })
            .collect();
        if enu_pts.len() < 2 {
            continue;
        }
        let (draped, deltas) = drape_polyline_onto_heightmap(
            &enu_pts,
            &quantized_elevs,
            grid_x,
            grid_z,
            width_x_m,
            depth_z_m,
            RUN_DRAPE_OFFSET_M,
        );
        all_deltas.extend(deltas);
        vector_runs.push(VectorRun3D {
            id: r.id.clone(),
            name: r.name.clone(),
            ref_code: r.ref_code.clone(),
            difficulty_raw: r.difficulty_raw,
            difficulty_normalized: r.difficulty_normalized,
            grooming: r.grooming,
            snowmaking: r.snowmaking,
            is_catwalk_suspect: r.is_catwalk_suspect,
            overlap_factor: r.overlap_factor,
            length_3d_m: r.length_3d_m,
            effective_length_3d_m: r.effective_length_3d_m,
            vertical_drop_m: r.vertical_drop_m,
            slope_mean_deg: r.slope_mean_deg,
            slope_p90_deg: r.slope_p90_deg,
            slope_max_50m_deg: r.slope_max_50m_deg,
            aspect_deg: r.aspect_deg,
            points: draped,
        });
    }

    // Drape lifts (+4 m terminals, +12 m midspan cable elevation).
    let mut vector_lifts = Vec::with_capacity(lifts.len());
    for l in lifts {
        if l.geometry_3d.len() < 2 {
            continue;
        }
        let n = l.geometry_3d.len();
        let mut flat = Vec::with_capacity(n * 3);
        for (i, &p) in l.geometry_3d.iter().enumerate() {
            let e = centered_proj.to_enu(p);
            let z_three = -e.y_m;
            let ty = sample_heightmap_bilinear(
                &quantized_elevs,
                grid_x,
                grid_z,
                width_x_m,
                depth_z_m,
                e.x_m,
                z_three,
            );
            let offset = if i == 0 || i + 1 == n {
                LIFT_TERMINAL_OFFSET_M
            } else {
                LIFT_MIDSPAN_OFFSET_M
            };
            flat.push(e.x_m as f32);
            flat.push((ty + offset) as f32);
            flat.push(z_three as f32);
        }
        vector_lifts.push(VectorLift3D {
            id: l.id.clone(),
            name: l.name.clone(),
            lift_type: l.lift_type,
            detachable: l.detachable,
            capacity_pph: l.capacity_pph,
            vertical_rise_m: l.vertical_rise_m,
            length_3d_m: l.length_3d_m,
            points: flat,
        });
    }

    // Drape longest continuous vertical drop DAG chain (+4.5 m).
    let chain = &metrics.continuous_vertical_drop;
    let chain_shifted: Vec<[f64; 3]> = chain
        .chain_points_enu
        .iter()
        .map(|&[x, y, z]| {
            let g = projector.from_enu(snowline_core::EnuPoint::new(x, y, z));
            let c = centered_proj.to_enu(g);
            [c.x_m, c.y_m, c.z_m]
        })
        .collect();
    let (chain_draped, _) = drape_polyline_onto_heightmap(
        &chain_shifted,
        &quantized_elevs,
        grid_x,
        grid_z,
        width_x_m,
        depth_z_m,
        RUN_DRAPE_OFFSET_M + 1.5,
    );
    let longest_vertical_chain = LongestVerticalChain3D {
        drop_m: chain.drop_m,
        start_elev_m: chain.start_elev_m,
        end_elev_m: chain.end_elev_m,
        run_ids: chain.chain_run_ids.clone(),
        points: chain_draped,
    };

    all_deltas.sort_by(|a, b| a.total_cmp(b));
    let median_delta = if all_deltas.is_empty() {
        0.0
    } else {
        all_deltas[all_deltas.len() / 2]
    };

    // Determine recommended viewing bearing facing downhill (opposite mean aspect of slopes).
    let recommended_bearing_deg = domain.viewport_hint.map(|v| v.bearing_deg).unwrap_or(0.0);

    let manifest = Domain3DPackManifest {
        schema_version: DOMAIN_3D_PACK_SCHEMA_VERSION.to_string(),
        domain_id: domain.id.clone(),
        slug: domain.slug.clone(),
        name: domain.name.clone(),
        primary_country_iso2: domain.primary_country_iso2.clone(),
        countries: domain.countries.clone(),
        origin_lat: centered_proj.origin_lat_deg(),
        origin_lon: centered_proj.origin_lon_deg(),
        bounds_m: BoundsMeters {
            width_x_m,
            depth_z_m,
            terrain_min_y_m: min_elev_m,
            terrain_max_y_m: max_elev_m,
            skiable_min_y_m: metrics.elevation_min_m.max(min_elev_m),
            skiable_max_y_m: metrics
                .elevation_max_m
                .min(max_elev_m)
                .max(metrics.elevation_min_m),
        },
        recommended_bearing_deg,
        heightmap: HeightmapMeta {
            file: "heightmap.bin".to_string(),
            grid_x,
            grid_z,
            encoding: "uint16_le".to_string(),
            min_elev_m,
            max_elev_m,
            dem_source: format!("aws-terrarium:z{zoom}"),
        },
        dem_reconciliation_median_delta_m: median_delta,
        metrics: metrics.clone(),
        attributions: vec![
            "© OpenStreetMap contributors (ODbL)".to_string(),
            "OpenSkiData / OpenSkiMap / Skimap.org".to_string(),
            TERRARIUM_ATTRIBUTION.to_string(),
            "Open-Meteo / ECMWF ERA5-Land (CC BY 4.0)".to_string(),
        ],
    };

    let vectors = Domain3DVectors {
        schema_version: DOMAIN_3D_PACK_SCHEMA_VERSION.to_string(),
        runs: vector_runs,
        lifts: vector_lifts,
        longest_vertical_chain,
    };

    let pack_dir = packs_root.join(&domain.slug);
    fs::create_dir_all(&pack_dir)?;

    write_atomic(&pack_dir.join("heightmap.bin"), &hm_bytes)?;
    write_atomic(
        &pack_dir.join("vectors.json"),
        serde_json::to_string(&vectors)?.as_bytes(),
    )?;
    write_atomic(
        &pack_dir.join("manifest.json"),
        serde_json::to_string_pretty(&manifest)?.as_bytes(),
    )?;

    Ok((pack_dir, manifest))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), ExportError> {
    let mut part = path.to_path_buf();
    let ext = path
        .extension()
        .map(|e| format!("{}.part", e.to_string_lossy()))
        .unwrap_or_else(|| "part".to_string());
    part.set_extension(ext);
    fs::write(&part, bytes)?;
    fs::rename(&part, path)?;
    Ok(())
}

/// Writes `catalog.json` (marking `has_3d_pack` for any existing pre-exported packs) + `presets.json`.
pub fn export_viewer_catalog(
    entries: &mut [CatalogEntry],
    viewer_out_dir: &Path,
) -> Result<PathBuf, ExportError> {
    fs::create_dir_all(viewer_out_dir)?;
    let packs_dir = viewer_out_dir.join("packs");
    for entry in entries.iter_mut() {
        let m = packs_dir.join(&entry.slug).join("manifest.json");
        entry.has_3d_pack = m.is_file();
    }

    let catalog_path = viewer_out_dir.join("catalog.json");
    write_atomic(&catalog_path, serde_json::to_string(entries)?.as_bytes())?;

    let presets = serde_json::json!({
        "balanced_explorer": ScoringPreset::BalancedExplorer.weights(),
        "vertical_and_steep": ScoringPreset::VerticalAndSteep.weights(),
        "snow_sure": ScoringPreset::SnowSure.weights(),
        "mega_domain": ScoringPreset::MegaDomain.weights(),
        "family_cruiser": ScoringPreset::FamilyCruiser.weights(),
    });
    write_atomic(
        &viewer_out_dir.join("presets.json"),
        serde_json::to_string_pretty(&presets)?.as_bytes(),
    )?;

    Ok(catalog_path)
}

/// Picks 1 (`mid`) or 3 (`base`, `mid`, `summit`) elevation probes for ERA5-Land climatology (`REQ-STD-07`).
/// For compact domains (`span_max_m <= 15 km`), all 3 target elevations share the centroid ERA5 cell (`0.1° ≈ 11 km`)
/// to avoid redundant API quota usage while still producing base/mid/summit lapse-rate curves.
#[must_use]
pub fn select_era5_probe_targets(
    domain: &SkiDomain,
    metrics: &ComputedDomainMetrics,
    runs: &[SkiRun],
) -> Vec<(String, GeoPoint, f64)> {
    let mid = ("mid".to_string(), domain.centroid, metrics.elevation_p50_m);
    if metrics.vertical_amplitude_m <= 1000.0 || runs.is_empty() {
        return vec![mid];
    }
    if domain.span_max_m <= 15_000.0 {
        return vec![
            ("base".to_string(), domain.centroid, metrics.elevation_p10_m),
            ("mid".to_string(), domain.centroid, metrics.elevation_p50_m),
            (
                "summit".to_string(),
                domain.centroid,
                metrics.elevation_p90_m,
            ),
        ];
    }

    let mut all_pts: Vec<GeoPoint> = runs
        .iter()
        .flat_map(|r| r.geometry_3d.iter().copied())
        .collect();
    if all_pts.is_empty() {
        return vec![mid];
    }
    all_pts.sort_by(|a, b| a.elev_m.total_cmp(&b.elev_m));
    let n = all_pts.len();
    let base_pt = all_pts[(n as f64 * 0.10) as usize];
    let mid_pt = all_pts[n / 2];
    let summit_pt = all_pts[((n - 1) as f64 * 0.90) as usize];

    vec![
        ("base".to_string(), base_pt, metrics.elevation_p10_m),
        ("mid".to_string(), mid_pt, metrics.elevation_p50_m),
        ("summit".to_string(), summit_pt, metrics.elevation_p90_m),
    ]
}
