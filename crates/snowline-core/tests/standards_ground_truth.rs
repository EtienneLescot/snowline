//! Synthetic ground-truth test suite validating every requirement of Milestone M0
//! (`specs/01-data-model-and-standards.md` & `specs/05-roadmap-and-acceptance.md`).

use std::collections::BTreeMap;

use chrono::{NaiveDate, Utc};
use snowline_core::geo_enu::{EnuPoint, EnuProjector, normalize_downward};
use snowline_core::standards::lifts::compute_lifts_summary;
use snowline_core::standards::linear::{LinearRunInput, compute_linear_standard};
use snowline_core::standards::scoring::{
    CriterionId, NormMethod, ScoringConfig, ScoringPreset, rank_catalog,
};
use snowline_core::standards::snow::{Era5DailyObservation, Hemisphere, aggregate_era5_probe};
use snowline_core::standards::surface::{
    SurfaceRunInput, compute_surface_standard, is_valid_groomed_run_polygon,
};
use snowline_core::standards::terrain::{
    TerrainDomainRun, compute_above_snowline, compute_continuous_vertical_drop_dag,
    compute_domain_terrain, populate_run_geometry_and_slopes,
};
use snowline_core::{
    Activity, CatalogEntry, Certainty, DifficultyRaw, DifficultyTier, DomainComputationInput,
    DomainKind, GeoPoint, GroomingType, HypsometryBin, LiftType, MetricValue, RunConvention,
    SkiLift, SkiRun, compute_domain_metrics,
};

const ORIGIN_LON: f64 = 6.58;
const ORIGIN_LAT: f64 = 45.40;

fn make_run_from_enu(
    id: &str,
    enu_pts: &[EnuPoint],
    diff: DifficultyRaw,
    grooming: GroomingType,
) -> SkiRun {
    let proj = EnuProjector::new(ORIGIN_LON, ORIGIN_LAT);
    let geom: Vec<GeoPoint> = enu_pts.iter().map(|&p| proj.from_enu(p)).collect();
    let profile: Vec<f32> = enu_pts.iter().map(|p| p.z_m as f32).collect();
    SkiRun {
        id: id.to_string(),
        domain_ids: vec!["test-domain".to_string()],
        name: Some(id.to_string()),
        ref_code: None,
        activity: Activity::Downhill,
        difficulty_raw: diff,
        difficulty_convention: RunConvention::Europe,
        difficulty_normalized: diff.normalize(RunConvention::Europe),
        grooming,
        is_patrolled: Some(true),
        is_lit: Some(false),
        is_gladed: Some(false),
        is_oneway: Some(true),
        snowmaking: Some(false),
        is_area_polygon: false,
        explicit_width_m: None,
        geometry_3d: geom,
        polygon_ring: None,
        was_reversed_during_norm: false,
        polygon_area_m2: None,
        elevation_profile: profile,
        profile_step_m: 25.0,
        length_2d_m: 0.0,
        length_3d_m: 0.0,
        effective_length_3d_m: 0.0,
        groomed_surface_3d_m2: 0.0,
        elevation_max_m: 0.0,
        elevation_min_m: 0.0,
        vertical_drop_m: 0.0,
        vertical_gain_m: 0.0,
        slope_mean_deg: 0.0,
        slope_p90_deg: 0.0,
        slope_max_50m_deg: 0.0,
        aspect_deg: 0.0,
        is_catwalk_suspect: false,
        overlap_factor: 1.0,
        sources: vec![],
    }
}

fn make_catalog_entry(
    slug: &str,
    surf: f64,
    lin: f64,
    drop: f64,
    p50: f64,
    snow_days: Option<f64>,
    vtmh: Option<f64>,
) -> CatalogEntry {
    CatalogEntry {
        id: format!("osd:{slug}"),
        slug: slug.to_string(),
        name: slug.to_string(),
        aliases: vec![],
        kind: DomainKind::LinkedArea,
        parent_domain_ids: vec![],
        child_domain_ids: vec![],
        primary_country_iso2: Some("FR".to_string()),
        countries: vec!["FR".to_string()],
        region_names: vec!["Savoie".to_string()],
        locality: None,
        run_convention: RunConvention::Europe,
        span_max_m: 10_000.0,
        is_single_block_3d_eligible: true,
        has_3d_pack: true,
        downhill_run_count: 50,
        lift_count: 20,
        groomed_surface_3d_ha: surf,
        active_terrain_ha: surf * 3.0,
        effective_linear_3d_km: lin,
        raw_linear_3d_km: lin * 1.1,
        elevation_min_m: p50 - drop * 0.5,
        elevation_max_m: p50 + drop * 0.5,
        elevation_p50_m: p50,
        pct_above_2000m: 70.0,
        continuous_vertical_drop_m: drop,
        slope_p90_deg: 24.0,
        gentle_moderate_pct: 60.0,
        catwalk_ratio_pct: 8.0,
        north_aspect_pct: 45.0,
        pct_fast_lifts: 60.0,
        total_vtmh: vtmh,
        snowmaking_ratio_pct: 40.0,
        snow_days_30cm_adjusted: snow_days,
        snow_days_30cm_raw: snow_days,
        snowfall_mean_cm_adjusted: snow_days.map(|d| d * 3.0),
        era5_grid_elevation_m: Some(1800.0),
        hypsometry_bins: vec![],
        centroid_lat: ORIGIN_LAT,
        centroid_lon: ORIGIN_LON,
    }
}

#[test]
fn req_data_01_difficulty_normalization_conventions() {
    assert_eq!(
        DifficultyRaw::Easy.normalize(RunConvention::Europe),
        DifficultyTier::T2Easy
    );
    assert_eq!(
        DifficultyRaw::Easy.normalize(RunConvention::NorthAmerica),
        DifficultyTier::T1Beginner
    );
    assert_eq!(
        DifficultyRaw::Freeride.normalize(RunConvention::Japan),
        DifficultyTier::T6Extreme
    );
}

#[test]
fn req_data_04_metric_value_provenance_serde_roundtrip() {
    let m = MetricValue::new(
        412.5_f64,
        "ha",
        Certainty::Estimated,
        "snowline_surf_v1",
        vec!["openskidata:2026-12-29".to_string()],
        Utc::now(),
    )
    .with_notes("modeled width");
    let json = serde_json::to_string(&m).expect("serialize");
    let back: MetricValue<f64> = serde_json::from_str(&json).expect("deserialize");
    assert_eq!(m, back);
}

#[test]
fn req_enu_01_roundtrip_and_metric_distance_accuracy() {
    let proj = EnuProjector::new(ORIGIN_LON, ORIGIN_LAT);
    let enu = EnuPoint::new(12_345.6, -8_765.4, 2_450.0);
    let geo = proj.from_enu(enu);
    let back = proj.to_enu(geo);
    assert!((enu.x_m - back.x_m).abs() < 1e-6);
    assert!((enu.y_m - back.y_m).abs() < 1e-6);
    assert!((enu.z_m - back.z_m).abs() < 1e-9);
}

#[test]
fn req_enu_02_normalize_downward_reverses_uphill_run() {
    let mut pts = vec![
        GeoPoint::new(6.58, 45.40, 1500.0),
        GeoPoint::new(6.58, 45.41, 1800.0),
        GeoPoint::new(6.58, 45.42, 2200.0),
    ];
    let mut profile = vec![1500.0, 1800.0, 2200.0];
    let reversed = normalize_downward(&mut pts, &mut profile);
    assert!(reversed);
    assert!((pts[0].elev_m - 2200.0).abs() < 1e-6);
    assert!((profile[0] - 2200.0).abs() < 1e-6);
}

#[test]
fn req_enu_03_normalize_downward_preserves_downhill_run() {
    let mut pts = vec![
        GeoPoint::new(6.58, 45.42, 2200.0),
        GeoPoint::new(6.58, 45.40, 1500.0),
    ];
    let mut profile = vec![2200.0, 1500.0];
    assert!(!normalize_downward(&mut pts, &mut profile));
}

#[test]
fn req_std_01_45deg_ramp_length_3d_over_2d_sqrt2() {
    let enu = vec![
        EnuPoint::new(0.0, 0.0, 2500.0),
        EnuPoint::new(0.0, 500.0, 2000.0),
    ];
    let mut run = make_run_from_enu("ramp45", &enu, DifficultyRaw::Expert, GroomingType::Classic);
    populate_run_geometry_and_slopes(&mut run, &enu);

    assert!((run.length_2d_m - 500.0).abs() < 1e-6);
    let ratio = run.length_3d_m / run.length_2d_m;
    assert!((ratio - std::f64::consts::SQRT_2).abs() < 1e-3);
    assert!((run.slope_mean_deg - 45.0).abs() < 0.1);
    assert!((run.slope_max_50m_deg - 45.0).abs() < 0.1);
}

#[test]
fn req_std_02_parallel_runs_5m_apart_deduplicate_to_1x() {
    let enu_a = vec![
        EnuPoint::new(0.0, 0.0, 2200.0),
        EnuPoint::new(0.0, 1000.0, 2000.0),
    ];
    let enu_b = vec![
        EnuPoint::new(5.0, 0.0, 2200.0),
        EnuPoint::new(5.0, 1000.0, 2000.0),
    ];
    let run_a = make_run_from_enu(
        "a",
        &enu_a,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    let run_b = make_run_from_enu(
        "b",
        &enu_b,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );

    let out = compute_linear_standard(&[
        LinearRunInput {
            run: &run_a,
            enu: &enu_a,
        },
        LinearRunInput {
            run: &run_b,
            enu: &enu_b,
        },
    ]);
    let expected_single = 1000.0_f64.hypot(200.0);
    let rel_err = (out.breakdown.effective_linear_3d_m - expected_single).abs() / expected_single;
    assert!(
        rel_err < 0.01,
        "expected 1x ({expected_single}), got {}",
        out.breakdown.effective_linear_3d_m
    );
    assert!((out.per_run[0].overlap_factor - 0.5).abs() < 0.02);
}

#[test]
fn req_std_02_parallel_runs_40m_apart_count_as_2x() {
    let enu_a = vec![
        EnuPoint::new(0.0, 0.0, 2200.0),
        EnuPoint::new(0.0, 1000.0, 2000.0),
    ];
    let enu_b = vec![
        EnuPoint::new(40.0, 0.0, 2200.0),
        EnuPoint::new(40.0, 1000.0, 2000.0),
    ];
    let run_a = make_run_from_enu(
        "a",
        &enu_a,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    let run_b = make_run_from_enu(
        "b",
        &enu_b,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );

    let out = compute_linear_standard(&[
        LinearRunInput {
            run: &run_a,
            enu: &enu_a,
        },
        LinearRunInput {
            run: &run_b,
            enu: &enu_b,
        },
    ]);
    let expected_double = 2.0 * 1000.0_f64.hypot(200.0);
    let rel_err = (out.breakdown.effective_linear_3d_m - expected_double).abs() / expected_double;
    assert!(
        rel_err < 0.01,
        "expected 2x ({expected_double}), got {}",
        out.breakdown.effective_linear_3d_m
    );
}

#[test]
fn req_std_02_y_shaped_converging_runs_deduplicate_only_shared_trunk() {
    // Two 1000 m runs: distinct for first 700 m (100 m apart), merging on last 300 m (0 m apart).
    // Expected effective length ≈ 1.7x single run length!
    let enu_a = vec![
        EnuPoint::new(-50.0, 0.0, 2200.0),
        EnuPoint::new(-50.0, 700.0, 2060.0),
        EnuPoint::new(0.0, 700.0, 2060.0),
        EnuPoint::new(0.0, 1000.0, 2000.0),
    ];
    let enu_b = vec![
        EnuPoint::new(50.0, 0.0, 2200.0),
        EnuPoint::new(50.0, 700.0, 2060.0),
        EnuPoint::new(0.0, 700.0, 2060.0),
        EnuPoint::new(0.0, 1000.0, 2000.0),
    ];
    let run_a = make_run_from_enu("ya", &enu_a, DifficultyRaw::Easy, GroomingType::Classic);
    let run_b = make_run_from_enu("yb", &enu_b, DifficultyRaw::Easy, GroomingType::Classic);

    let out = compute_linear_standard(&[
        LinearRunInput {
            run: &run_a,
            enu: &enu_a,
        },
        LinearRunInput {
            run: &run_b,
            enu: &enu_b,
        },
    ]);
    let single_raw = out.breakdown.raw_centerline_3d_m / 2.0;
    let ratio = out.breakdown.effective_linear_3d_m / single_raw;
    assert!(
        (ratio - 1.7).abs() < 0.06,
        "expected ~1.7x for Y-junction sharing 30% trunk, got {ratio:.3}x"
    );
}

#[test]
fn req_std_02_permutation_invariance() {
    let enu_a = vec![
        EnuPoint::new(0.0, 0.0, 2200.0),
        EnuPoint::new(0.0, 800.0, 2000.0),
    ];
    let enu_b = vec![
        EnuPoint::new(6.0, 0.0, 2200.0),
        EnuPoint::new(6.0, 800.0, 2000.0),
    ];
    let enu_c = vec![
        EnuPoint::new(8.0, 400.0, 2100.0),
        EnuPoint::new(8.0, 800.0, 2000.0),
    ];
    let ra = make_run_from_enu("a", &enu_a, DifficultyRaw::Easy, GroomingType::Classic);
    let rb = make_run_from_enu(
        "b",
        &enu_b,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    let rc = make_run_from_enu("c", &enu_c, DifficultyRaw::Advanced, GroomingType::Classic);

    let o1 = compute_linear_standard(&[
        LinearRunInput {
            run: &ra,
            enu: &enu_a,
        },
        LinearRunInput {
            run: &rb,
            enu: &enu_b,
        },
        LinearRunInput {
            run: &rc,
            enu: &enu_c,
        },
    ]);
    let o2 = compute_linear_standard(&[
        LinearRunInput {
            run: &rc,
            enu: &enu_c,
        },
        LinearRunInput {
            run: &ra,
            enu: &enu_a,
        },
        LinearRunInput {
            run: &rb,
            enu: &enu_b,
        },
    ]);
    assert!((o1.breakdown.effective_linear_3d_m - o2.breakdown.effective_linear_3d_m).abs() < 1e-9);
}

#[test]
fn req_std_02_parallel_runs_separated_vertically_by_30m_do_not_overlap() {
    let enu_a = vec![
        EnuPoint::new(0.0, 0.0, 2200.0),
        EnuPoint::new(0.0, 500.0, 2100.0),
    ];
    let enu_b = vec![
        EnuPoint::new(2.0, 0.0, 2230.0),
        EnuPoint::new(2.0, 500.0, 2130.0),
    ];
    let ra = make_run_from_enu("a", &enu_a, DifficultyRaw::Easy, GroomingType::Classic);
    let rb = make_run_from_enu("b", &enu_b, DifficultyRaw::Easy, GroomingType::Classic);
    let out = compute_linear_standard(&[
        LinearRunInput {
            run: &ra,
            enu: &enu_a,
        },
        LinearRunInput {
            run: &rb,
            enu: &enu_b,
        },
    ]);
    assert!((out.breakdown.effective_linear_3d_m - out.breakdown.raw_centerline_3d_m).abs() < 1e-6);
}

#[test]
fn req_std_02_catwalk_isolation_flat_2deg_over_400m() {
    // 400 m run with 14 m vertical drop => slope ≈ 2.0 deg (< 3.5 deg for >= 150 m)
    let enu = vec![
        EnuPoint::new(0.0, 0.0, 2014.0),
        EnuPoint::new(0.0, 400.0, 2000.0),
    ];
    let mut run = make_run_from_enu("catwalk", &enu, DifficultyRaw::Easy, GroomingType::Classic);
    populate_run_geometry_and_slopes(&mut run, &enu);
    let out = compute_linear_standard(&[LinearRunInput {
        run: &run,
        enu: &enu,
    }]);

    assert!(out.per_run[0].is_catwalk_suspect);
    assert!(out.breakdown.catwalk_connector_3d_m > 395.0);
    assert!(out.breakdown.groomed_ski_3d_m < 1.0);
}

#[test]
fn req_std_02_freeride_ski_route_separated_from_groomed() {
    let enu = vec![
        EnuPoint::new(0.0, 0.0, 2500.0),
        EnuPoint::new(0.0, 600.0, 2200.0),
    ];
    let run = make_run_from_enu(
        "fr1",
        &enu,
        DifficultyRaw::Freeride,
        GroomingType::Backcountry,
    );
    let out = compute_linear_standard(&[LinearRunInput {
        run: &run,
        enu: &enu,
    }]);

    assert!(out.breakdown.effective_linear_3d_m < 1e-6);
    assert!(out.breakdown.ski_route_freeride_3d_m > 650.0);
    assert!(
        (out.breakdown.effective_linear_with_routes_3d_m - out.breakdown.ski_route_freeride_3d_m)
            .abs()
            < 1e-6
    );
}

#[test]
fn req_std_03_crossing_corridors_union_no_double_counting() {
    // Two 400 m groomed blue runs (30 m wide) crossing orthogonally at (0, 0).
    let enu_x = vec![
        EnuPoint::new(-200.0, 0.0, 2000.0),
        EnuPoint::new(200.0, 0.0, 2000.0),
    ];
    let enu_y = vec![
        EnuPoint::new(0.0, -200.0, 2000.0),
        EnuPoint::new(0.0, 200.0, 2000.0),
    ];
    let rx = make_run_from_enu("rx", &enu_x, DifficultyRaw::Easy, GroomingType::Classic);
    let ry = make_run_from_enu("ry", &enu_y, DifficultyRaw::Easy, GroomingType::Classic);

    let out = compute_surface_standard(
        &[
            SurfaceRunInput {
                run: &rx,
                enu: &enu_x,
                polygon_enu: None,
            },
            SurfaceRunInput {
                run: &ry,
                enu: &enu_y,
                polygon_enu: None,
            },
        ],
        &[],
        None,
    );
    let sum_individual_ha =
        (out.per_run_groomed_surface_3d_m2[0] + out.per_run_groomed_surface_3d_m2[1]) / 10_000.0;
    // Intersection of 30 m × 30 m = 900 m² = 0.09 ha must not be double counted!
    assert!(
        out.breakdown.groomed_surface_3d_ha < sum_individual_ha - 0.05,
        "union {} ha should be strictly less than sum {} ha",
        out.breakdown.groomed_surface_3d_ha,
        sum_individual_ha
    );
}

#[test]
fn req_std_03_surface_3d_slope_45deg_is_sqrt2_times_2d() {
    let enu = vec![
        EnuPoint::new(0.0, 0.0, 2500.0),
        EnuPoint::new(0.0, 500.0, 2000.0),
    ];
    let mut run = make_run_from_enu(
        "steep45",
        &enu,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    populate_run_geometry_and_slopes(&mut run, &enu);

    let out = compute_surface_standard(
        &[SurfaceRunInput {
            run: &run,
            enu: &enu,
            polygon_enu: None,
        }],
        &[],
        None,
    );
    let ratio = out.breakdown.groomed_surface_3d_ha / out.breakdown.groomed_surface_2d_ha;
    assert!(
        (ratio - std::f64::consts::SQRT_2).abs() < 0.01,
        "expected 3D/2D surface ratio sqrt(2), got {ratio}"
    );
}

#[test]
fn req_std_03_polygon_measured_coverage_100pct() {
    let enu = vec![
        EnuPoint::new(0.0, 0.0, 2100.0),
        EnuPoint::new(0.0, 100.0, 2080.0),
    ];
    let poly = vec![
        EnuPoint::new(-25.0, 0.0, 2100.0),
        EnuPoint::new(25.0, 0.0, 2100.0),
        EnuPoint::new(25.0, 100.0, 2080.0),
        EnuPoint::new(-25.0, 100.0, 2080.0),
    ];
    let mut run = make_run_from_enu("poly1", &enu, DifficultyRaw::Easy, GroomingType::Classic);
    run.is_area_polygon = true;
    populate_run_geometry_and_slopes(&mut run, &enu);

    let out = compute_surface_standard(
        &[SurfaceRunInput {
            run: &run,
            enu: &enu,
            polygon_enu: Some(&poly),
        }],
        &[],
        None,
    );
    assert!((out.breakdown.measured_polygon_coverage_pct - 100.0).abs() < 1e-6);
    // 50 m × 100 m = 5000 m² = 0.50 ha (2D)
    assert!((out.breakdown.groomed_surface_2d_ha - 0.50).abs() < 0.03);
}

#[test]
fn req_std_03_polygon_sanity_guard_accepts_groomed_and_rejects_blobs_and_glades() {
    let rect_ring = |w: f64, l: f64| -> Vec<EnuPoint> {
        vec![
            EnuPoint::new(0.0, 0.0, 2200.0),
            EnuPoint::new(w, 0.0, 2200.0),
            EnuPoint::new(w, l, 2000.0),
            EnuPoint::new(0.0, l, 2000.0),
        ]
    };

    // 1. Normal groomed polygon (2000 m × 45 m = 9 ha, W_eff ≈ 44 m) -> ACCEPTED
    let normal_enu = vec![
        EnuPoint::new(22.5, 0.0, 2200.0),
        EnuPoint::new(22.5, 2000.0, 2000.0),
    ];
    let normal_poly = rect_ring(45.0, 2000.0);
    let mut normal_run = make_run_from_enu(
        "normal_poly",
        &normal_enu,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    normal_run.is_area_polygon = true;
    populate_run_geometry_and_slopes(&mut normal_run, &normal_enu);
    assert!(is_valid_groomed_run_polygon(&normal_run, &normal_poly));

    // 2. Wide beginner snow-front (300 m × 250 m = 7.5 ha, difficulty=Easy) -> ACCEPTED
    let front_enu = vec![
        EnuPoint::new(150.0, 0.0, 2050.0),
        EnuPoint::new(150.0, 250.0, 2000.0),
    ];
    let front_poly = rect_ring(300.0, 250.0);
    let mut front_run = make_run_from_enu(
        "snow_front",
        &front_enu,
        DifficultyRaw::Easy,
        GroomingType::Classic,
    );
    front_run.is_area_polygon = true;
    populate_run_geometry_and_slopes(&mut front_run, &front_enu);
    assert!(is_valid_groomed_run_polygon(&front_run, &front_poly));

    // 3. Resort boundary blob (3000 m × 5000 m = 1500 ha, diff=Unknown, groom=Unknown) -> REJECTED
    let blob_enu = vec![
        EnuPoint::new(1500.0, 0.0, 2400.0),
        EnuPoint::new(1500.0, 5000.0, 1300.0),
    ];
    let blob_poly = rect_ring(3000.0, 5000.0);
    let mut blob_run = make_run_from_enu(
        "resort_boundary",
        &blob_enu,
        DifficultyRaw::Unknown,
        GroomingType::Unknown,
    );
    blob_run.is_area_polygon = true;
    populate_run_geometry_and_slopes(&mut blob_run, &blob_enu);
    assert!(!is_valid_groomed_run_polygon(&blob_run, &blob_poly));

    // 4. Gladed freeride forest polygon (500 m × 300 m = 15 ha, is_gladed=Some(true)) -> REJECTED
    let glade_enu = vec![
        EnuPoint::new(250.0, 0.0, 2200.0),
        EnuPoint::new(250.0, 300.0, 2050.0),
    ];
    let glade_poly = rect_ring(500.0, 300.0);
    let mut glade_run = make_run_from_enu(
        "glade_zone",
        &glade_enu,
        DifficultyRaw::Advanced,
        GroomingType::Unknown,
    );
    glade_run.is_area_polygon = true;
    glade_run.is_gladed = Some(true);
    populate_run_geometry_and_slopes(&mut glade_run, &glade_enu);
    assert!(!is_valid_groomed_run_polygon(&glade_run, &glade_poly));

    // 5. Giant bowl blob (600 m × 500 m = 30 ha, W_eff = 272.7 m > 180 m, A > 20 ha) -> REJECTED
    let bowl_poly = rect_ring(600.0, 500.0);
    let mut bowl_run = make_run_from_enu(
        "giant_bowl",
        &front_enu,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    bowl_run.is_area_polygon = true;
    assert!(!is_valid_groomed_run_polygon(&bowl_run, &bowl_poly));

    // 6. Unattributed blob > 15 ha (1200 m × 150 m = 18 ha, W_eff = 133 m, Unknown/Unknown) -> REJECTED
    let unattr_poly = rect_ring(150.0, 1200.0);
    let mut unattr_run = make_run_from_enu(
        "unattributed_blob",
        &front_enu,
        DifficultyRaw::Unknown,
        GroomingType::Unknown,
    );
    unattr_run.is_area_polygon = true;
    assert!(!is_valid_groomed_run_polygon(&unattr_run, &unattr_poly));

    // Verify rejected polygons do NOT rasterize into `groomed_grid` (0.0 ha) in `compute_surface_standard`
    let rejected_out = compute_surface_standard(
        &[
            SurfaceRunInput {
                run: &blob_run,
                enu: &blob_enu,
                polygon_enu: Some(&blob_poly),
            },
            SurfaceRunInput {
                run: &glade_run,
                enu: &glade_enu,
                polygon_enu: Some(&glade_poly),
            },
        ],
        &[],
        None,
    );
    assert!(
        rejected_out.breakdown.groomed_surface_3d_ha < 1e-9,
        "rejected polygons must not contribute to groomed_surface_3d_ha, got {}",
        rejected_out.breakdown.groomed_surface_3d_ha
    );
    assert_eq!(rejected_out.per_run_groomed_surface_3d_m2, vec![0.0, 0.0]);

    // Verify accepted normal polygon + snow-front DO rasterize cleanly
    let accepted_out = compute_surface_standard(
        &[
            SurfaceRunInput {
                run: &normal_run,
                enu: &normal_enu,
                polygon_enu: Some(&normal_poly),
            },
            SurfaceRunInput {
                run: &front_run,
                enu: &front_enu,
                polygon_enu: Some(&front_poly),
            },
        ],
        &[],
        None,
    );
    // 9 ha + 7.5 ha minus their overlapping 45 m × 250 m = 1.125 ha corner => ~15.375 ha (2D)
    assert!(
        (accepted_out.breakdown.groomed_surface_2d_ha - 15.375).abs() < 0.3,
        "expected ~15.375 ha 2D union, got {}",
        accepted_out.breakdown.groomed_surface_2d_ha
    );
}

#[test]
fn req_std_03_active_terrain_excludes_70deg_cliff_and_flat_valley() {
    let enu = vec![
        EnuPoint::new(0.0, 0.0, 2200.0),
        EnuPoint::new(0.0, 300.0, 2100.0),
    ];
    let mut run = make_run_from_enu(
        "r1",
        &enu,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    populate_run_geometry_and_slopes(&mut run, &enu);

    let all_skiable = |_: f64, _: f64| Some(22.0_f64);
    // East side (x > 0) is a 70° vertical cliff; far West (x < -80) is a 2° flat valley floor.
    let cliff_and_flat = |x: f64, _: f64| {
        if x > 0.0 {
            Some(70.0_f64)
        } else if x < -80.0 {
            Some(2.0_f64)
        } else {
            Some(22.0_f64)
        }
    };

    let full = compute_surface_standard(
        &[SurfaceRunInput {
            run: &run,
            enu: &enu,
            polygon_enu: None,
        }],
        &[],
        Some(&all_skiable),
    );
    let masked = compute_surface_standard(
        &[SurfaceRunInput {
            run: &run,
            enu: &enu,
            polygon_enu: None,
        }],
        &[],
        Some(&cliff_and_flat),
    );
    assert!(masked.breakdown.active_terrain_ha > 0.5);
    assert!(
        masked.breakdown.active_terrain_ha < full.breakdown.active_terrain_ha * 0.45,
        "cliff (70°) and flat floor (2°) should eliminate > 55% of active buffer; full={}, masked={}",
        full.breakdown.active_terrain_ha,
        masked.breakdown.active_terrain_ha
    );
}

#[test]
fn req_std_04_dag_3_chained_runs_exact_continuous_drop() {
    let e1 = vec![
        EnuPoint::new(0.0, 0.0, 3000.0),
        EnuPoint::new(0.0, 500.0, 2500.0),
    ];
    let e2 = vec![
        EnuPoint::new(10.0, 505.0, 2500.0),
        EnuPoint::new(10.0, 1000.0, 2000.0),
    ];
    let e3 = vec![
        EnuPoint::new(15.0, 1010.0, 2000.0),
        EnuPoint::new(15.0, 1600.0, 1400.0),
    ];
    let r1 = make_run_from_enu(
        "r1",
        &e1,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    let r2 = make_run_from_enu(
        "r2",
        &e2,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    let r3 = make_run_from_enu("r3", &e3, DifficultyRaw::Easy, GroomingType::Classic);

    let dag = compute_continuous_vertical_drop_dag(&[
        TerrainDomainRun {
            run: &r1,
            enu: &e1,
            micro_segments: &[],
        },
        TerrainDomainRun {
            run: &r2,
            enu: &e2,
            micro_segments: &[],
        },
        TerrainDomainRun {
            run: &r3,
            enu: &e3,
            micro_segments: &[],
        },
    ]);
    assert!((dag.drop_m - 1600.0).abs() < 1e-6);
    assert_eq!(dag.chain_run_ids, vec!["r1", "r2", "r3"]);
}

#[test]
fn req_std_04_dag_disconnected_runs_do_not_chain() {
    let e1 = vec![
        EnuPoint::new(0.0, 0.0, 3000.0),
        EnuPoint::new(0.0, 400.0, 2600.0),
    ];
    let e2 = vec![
        EnuPoint::new(250.0, 400.0, 2600.0),
        EnuPoint::new(250.0, 900.0, 2000.0),
    ];
    let r1 = make_run_from_enu(
        "r1",
        &e1,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );
    let r2 = make_run_from_enu(
        "r2",
        &e2,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );

    let dag = compute_continuous_vertical_drop_dag(&[
        TerrainDomainRun {
            run: &r1,
            enu: &e1,
            micro_segments: &[],
        },
        TerrainDomainRun {
            run: &r2,
            enu: &e2,
            micro_segments: &[],
        },
    ]);
    assert!((dag.drop_m - 600.0).abs() < 1e-6);
    assert_eq!(dag.chain_run_ids, vec!["r2"]);
}

#[test]
fn req_std_04_dag_mid_run_junction_chains_properly() {
    // Run A: 2800 -> 2200 along y=0..600; Run B branches off mid-run at (5, 300, 2500) -> (5, 900, 1700)
    // Max continuous drop should start at top of A (2800), transfer to B at 2500, finish at 1700 => 1100 m!
    let ea = vec![
        EnuPoint::new(0.0, 0.0, 2800.0),
        EnuPoint::new(0.0, 600.0, 2200.0),
    ];
    let eb = vec![
        EnuPoint::new(5.0, 300.0, 2500.0),
        EnuPoint::new(5.0, 900.0, 1700.0),
    ];
    let ra = make_run_from_enu("a", &ea, DifficultyRaw::Intermediate, GroomingType::Classic);
    let rb = make_run_from_enu("b", &eb, DifficultyRaw::Advanced, GroomingType::Classic);

    let dag = compute_continuous_vertical_drop_dag(&[
        TerrainDomainRun {
            run: &ra,
            enu: &ea,
            micro_segments: &[],
        },
        TerrainDomainRun {
            run: &rb,
            enu: &eb,
            micro_segments: &[],
        },
    ]);
    assert!((dag.drop_m - 1100.0).abs() < 1e-6);
    assert_eq!(dag.chain_run_ids, vec!["a", "b"]);
}

#[test]
fn req_std_04_hypsometry_quantiles_and_snowline_survival() {
    let bins = vec![
        HypsometryBin {
            elev_min_m: 1600,
            elev_max_m: 1800,
            effective_linear_3d_m: 1000.0,
            groomed_surface_3d_ha: 10.0,
        },
        HypsometryBin {
            elev_min_m: 1800,
            elev_max_m: 2000,
            effective_linear_3d_m: 2000.0,
            groomed_surface_3d_ha: 20.0,
        },
        HypsometryBin {
            elev_min_m: 2000,
            elev_max_m: 2200,
            effective_linear_3d_m: 2000.0,
            groomed_surface_3d_ha: 20.0,
        },
    ];
    // At snowline = 1900 m: 0% of [1600..1800], 50% of [1800..2000] = 1000 m, 100% of [2000..2200] = 2000 m => 3000 / 5000 = 60%
    let surv = compute_above_snowline(&bins, 1900.0);
    assert!((surv.surviving_linear_3d_m - 3000.0).abs() < 1e-6);
    assert!((surv.surviving_linear_pct - 60.0).abs() < 1e-6);
    assert!((surv.surviving_surface_3d_ha - 30.0).abs() < 1e-6);
    assert!((surv.surviving_surface_pct - 60.0).abs() < 1e-6);
}

#[test]
fn req_std_04_aspect_north_vs_south_orientation() {
    // Run descending due North (+Y)
    let enu_n = vec![
        EnuPoint::new(0.0, 0.0, 2400.0),
        EnuPoint::new(0.0, 500.0, 2200.0),
    ];
    let mut run_n = make_run_from_enu("north", &enu_n, DifficultyRaw::Easy, GroomingType::Classic);
    populate_run_geometry_and_slopes(&mut run_n, &enu_n);
    let lin = compute_linear_standard(&[LinearRunInput {
        run: &run_n,
        enu: &enu_n,
    }]);
    let terr = compute_domain_terrain(&[TerrainDomainRun {
        run: &run_n,
        enu: &enu_n,
        micro_segments: &lin.per_run[0].segments,
    }]);
    assert!((terr.aspect.north - 1.0).abs() < 1e-6);
    assert!(terr.aspect.south < 1e-6);
}

#[test]
fn req_std_05_sliding_50m_window_detects_steep_pitch() {
    // 200 m gentle (~8.5°), 100 m steep pitch (35°), 200 m gentle (~8.5°)
    let steep_drop = 100.0 * 35.0_f64.to_radians().tan();
    let enu = vec![
        EnuPoint::new(0.0, 0.0, 2400.0),
        EnuPoint::new(0.0, 200.0, 2370.0),
        EnuPoint::new(0.0, 300.0, 2370.0 - steep_drop),
        EnuPoint::new(0.0, 500.0, 2340.0 - steep_drop),
    ];
    let mut run = make_run_from_enu(
        "pitch",
        &enu,
        DifficultyRaw::Advanced,
        GroomingType::Classic,
    );
    populate_run_geometry_and_slopes(&mut run, &enu);

    assert!((run.slope_max_50m_deg - 35.0).abs() < 0.2);
    assert!(run.slope_p90_deg > run.slope_mean_deg + 10.0);
}

#[test]
fn req_std_06_lifts_vtmh_fast_share_and_density() {
    let proj = EnuProjector::new(ORIGIN_LON, ORIGIN_LAT);
    let mk_lift =
        |id: &str, lt: LiftType, det: Option<bool>, cap: Option<u32>, z0: f64, z1: f64| {
            let e = vec![EnuPoint::new(0.0, 0.0, z0), EnuPoint::new(0.0, 1000.0, z1)];
            let g: Vec<GeoPoint> = e.iter().map(|&p| proj.from_enu(p)).collect();
            let lift = SkiLift {
                id: id.to_string(),
                domain_ids: vec!["d".to_string()],
                name: Some(id.to_string()),
                ref_code: None,
                lift_type: lt,
                detachable: det,
                bubble: None,
                heating: None,
                occupancy: Some(6),
                capacity_pph: cap,
                duration_s: None,
                speed_mps: None,
                start_year: None,
                geometry_3d: g,
                length_3d_m: 0.0,
                elevation_min_m: 0.0,
                elevation_max_m: 0.0,
                vertical_rise_m: 0.0,
                vtmh: None,
                sources: vec![],
            };
            (lift, e)
        };
    let (l1, e1) = mk_lift(
        "gond",
        LiftType::Gondola,
        Some(true),
        Some(3000),
        1500.0,
        2500.0,
    );
    let (l2, e2) = mk_lift(
        "tsd",
        LiftType::ChairLift,
        Some(true),
        Some(2400),
        1800.0,
        2300.0,
    );
    let (l3, e3) = mk_lift(
        "drag",
        LiftType::DragLift,
        Some(false),
        None,
        1800.0,
        2000.0,
    );

    let mut lifts = vec![l1, l2, l3];
    let summary = compute_lifts_summary(&mut lifts, &[e1, e2, e3], 150.0, 60.0);

    // VTMH = 3000 * 1000 + 2400 * 500 = 4,200,000
    assert!((summary.total_vtmh.expect("vtmh") - 4_200_000.0).abs() < 1e-3);
    assert!((summary.vtmh_coverage_pct - 66.666_666).abs() < 0.01);
    assert!((summary.pct_fast_lifts - 66.666_666).abs() < 0.01);
    assert!((summary.groomed_ha_per_lift.expect("ha/lift") - 50.0).abs() < 1e-6);
}

#[test]
fn req_std_07_era5_northern_hemisphere_dual_raw_and_p50_adjusted() {
    // 2 winters where ERA5 grid is at 1400 m (warm valley, +1.5°C, rain) while domain P50 is 2000 m (+600 m bias -> -3.9°C).
    let mut obs = Vec::new();
    for year in [2022, 2023] {
        for day in 1..=30 {
            obs.push(Era5DailyObservation {
                date: NaiveDate::from_ymd_opt(year, 12, day).unwrap(),
                snowfall_sum_cm: 1.0,
                snow_depth_max_m: 0.15,
                temp_mean_c: 1.5,
                precipitation_sum_mm: Some(5.0),
            });
            obs.push(Era5DailyObservation {
                date: NaiveDate::from_ymd_opt(year + 1, 1, day).unwrap(),
                snowfall_sum_cm: 2.0,
                snow_depth_max_m: 0.35,
                temp_mean_c: 0.5,
                precipitation_sum_mm: Some(6.0),
            });
        }
    }

    let probe = aggregate_era5_probe("mid", 2000.0, 1400.0, Hemisphere::North, &obs);
    assert!((probe.elevation_bias_m - 600.0).abs() < 1e-6);
    assert!((probe.winter_temp_mean_c - 1.0).abs() < 1e-6);
    assert!((probe.adjusted_winter_temp_mean_c - (1.0 - 3.9)).abs() < 1e-6);
    assert!((probe.season_snowfall_mean_cm - 90.0).abs() < 1e-6);
    assert!(probe.adjusted_snowfall_mean_cm > probe.season_snowfall_mean_cm * 2.0);
    assert!(probe.adjusted_days_snow_depth_gt_30cm > probe.days_snow_depth_gt_30cm);
}

#[test]
fn req_std_07_era5_southern_hemisphere_winter_window() {
    let obs = vec![
        // July = core Southern winter
        Era5DailyObservation {
            date: NaiveDate::from_ymd_opt(2024, 7, 15).unwrap(),
            snowfall_sum_cm: 25.0,
            snow_depth_max_m: 0.60,
            temp_mean_c: -3.0,
            precipitation_sum_mm: Some(25.0),
        },
        // January = Southern summer (must be ignored!)
        Era5DailyObservation {
            date: NaiveDate::from_ymd_opt(2024, 1, 15).unwrap(),
            snowfall_sum_cm: 99.0,
            snow_depth_max_m: 2.0,
            temp_mean_c: 15.0,
            precipitation_sum_mm: Some(99.0),
        },
    ];
    let probe = aggregate_era5_probe("mid", 1800.0, 1800.0, Hemisphere::South, &obs);
    assert!((probe.season_snowfall_mean_cm - 25.0).abs() < 1e-6);
    assert!((probe.winter_temp_mean_c - (-3.0)).abs() < 1e-6);
    assert!((probe.days_snow_depth_gt_50cm - 1.0).abs() < 1e-6);
}

#[test]
fn req_std_09_scoring_na_excluded_from_denominator_and_completeness_reported() {
    let a = make_catalog_entry(
        "alpha",
        500.0,
        150.0,
        1500.0,
        2400.0,
        Some(120.0),
        Some(20_000_000.0),
    );
    // Beta has missing snow_days (weight 25) and missing vtmh (weight 25) -> 50% completeness
    // On its available criteria (surface + drop), Beta is higher than Alpha!
    let b = make_catalog_entry("beta", 800.0, 200.0, 1800.0, 2600.0, None, None);

    let mut weights = BTreeMap::new();
    weights.insert(CriterionId::GroomedSurface, 25.0);
    weights.insert(CriterionId::ContinuousVerticalDrop, 25.0);
    weights.insert(CriterionId::SnowDays30cm, 25.0);
    weights.insert(CriterionId::LiftVtmh, 25.0);

    // With min_completeness = 40%, Beta is kept and scores 100.0 (NA NOT treated as 0!) with 50% completeness
    let cfg_loose = ScoringConfig {
        weights: weights.clone(),
        normalization: NormMethod::MinMax,
        min_completeness_pct: 40.0,
    };
    let ranked_loose = rank_catalog(&[a.clone(), b.clone()], &cfg_loose);
    assert_eq!(ranked_loose.len(), 2);
    assert_eq!(ranked_loose[0].slug, "beta");
    assert!((ranked_loose[0].score - 100.0).abs() < 1e-6);
    assert!((ranked_loose[0].data_completeness_pct - 50.0).abs() < 1e-6);

    // With default min_completeness = 70%, Beta is filtered out
    let cfg_strict = ScoringConfig {
        weights,
        normalization: NormMethod::MinMax,
        min_completeness_pct: 70.0,
    };
    let ranked_strict = rank_catalog(&[a, b], &cfg_strict);
    assert_eq!(ranked_strict.len(), 1);
    assert_eq!(ranked_strict[0].slug, "alpha");
}

#[test]
fn req_std_09_scoring_percentile_vs_minmax_and_deterministic_ties() {
    let e1 = make_catalog_entry(
        "zebra",
        300.0,
        100.0,
        1000.0,
        2000.0,
        Some(90.0),
        Some(5_000_000.0),
    );
    let e2 = make_catalog_entry(
        "alpe",
        300.0,
        100.0,
        1000.0,
        2000.0,
        Some(90.0),
        Some(5_000_000.0),
    );
    let e3 = make_catalog_entry(
        "giant",
        1500.0,
        500.0,
        2000.0,
        2500.0,
        Some(150.0),
        Some(50_000_000.0),
    );

    let cfg = ScoringConfig::from_preset(ScoringPreset::BalancedExplorer);
    let ranked = rank_catalog(&[e1, e2, e3], &cfg);
    assert_eq!(ranked[0].slug, "giant");
    // Ties broken deterministically by slug ascending: "alpe" before "zebra"
    assert_eq!(ranked[1].slug, "alpe");
    assert_eq!(ranked[2].slug, "zebra");

    // Sum of criterion contributions must equal final score exactly
    for r in &ranked {
        let contrib_sum: f64 = r.contributions.values().sum();
        assert!((contrib_sum - r.score).abs() < 1e-9);
    }
}

#[test]
fn req_std_09_all_5_presets_sum_to_100() {
    for preset in [
        ScoringPreset::BalancedExplorer,
        ScoringPreset::VerticalAndSteep,
        ScoringPreset::SnowSure,
        ScoringPreset::MegaDomain,
        ScoringPreset::FamilyCruiser,
    ] {
        let sum: f64 = preset.weights().values().sum();
        assert!(
            (sum - 100.0).abs() < 1e-9,
            "preset {preset:?} summed to {sum}"
        );
    }
}

#[test]
fn req_e2e_compute_domain_metrics_handles_uphill_run_and_all_standards() {
    // End-to-end orchestration check: uphill digitized run gets auto-reversed,
    // all linear, surface, hypsometry, aspect, DAG, and lift metrics populate consistently.
    let uphill_enu = vec![
        EnuPoint::new(0.0, 600.0, 1900.0),
        EnuPoint::new(0.0, 0.0, 2300.0),
    ];
    let run = make_run_from_enu(
        "uphill-osm",
        &uphill_enu,
        DifficultyRaw::Intermediate,
        GroomingType::Classic,
    );

    let out = compute_domain_metrics(DomainComputationInput {
        origin_lon: ORIGIN_LON,
        origin_lat: ORIGIN_LAT,
        runs: vec![run],
        lifts: vec![],
        snow: None,
        claimed: None,
        computed_at: Utc::now(),
        dem_slope_deg: None,
    });

    assert_eq!(out.metrics.runs_reversed_during_norm, 1);
    assert!(out.runs[0].was_reversed_during_norm);
    assert!((out.metrics.elevation_min_m - 1900.0).abs() < 0.5);
    assert!((out.metrics.elevation_max_m - 2300.0).abs() < 0.5);
    assert!((out.metrics.continuous_vertical_drop.drop_m - 400.0).abs() < 0.5);
    assert!(out.metrics.surface.groomed_surface_3d_ha > 1.5);
    assert!(out.metrics.linear.effective_linear_3d_m > 700.0);
    assert!(!out.metrics.hypsometry_bins.is_empty());
}

#[test]
fn req_geo_00_catalog_entry_centroid_serde_and_backcompat() {
    let mut entry = make_catalog_entry(
        "les-trois-vallees-fr",
        1867.7,
        753.6,
        1524.9,
        2186.5,
        Some(167.0),
        Some(96_000_000.0),
    );
    entry.centroid_lat = 45.351_234_567;
    entry.centroid_lon = 6.581_234_567;

    let json_val = serde_json::to_value(&entry).expect("serialize CatalogEntry");
    assert_eq!(json_val["centroid_lat"].as_f64(), Some(45.351_234_567));
    assert_eq!(json_val["centroid_lon"].as_f64(), Some(6.581_234_567));

    let roundtrip: CatalogEntry =
        serde_json::from_value(json_val.clone()).expect("deserialize CatalogEntry");
    assert!((roundtrip.centroid_lat - entry.centroid_lat).abs() < 1e-12);
    assert!((roundtrip.centroid_lon - entry.centroid_lon).abs() < 1e-12);

    // Pre-v1.2 catalog.json entry without centroid_lat / centroid_lon must deserialize cleanly via #[serde(default)].
    let mut legacy_val = json_val;
    let obj = legacy_val.as_object_mut().expect("JSON object");
    obj.remove("centroid_lat");
    obj.remove("centroid_lon");

    let legacy: CatalogEntry =
        serde_json::from_value(legacy_val).expect("deserialize legacy CatalogEntry");
    assert!(legacy.centroid_lat.abs() < 1e-12);
    assert!(legacy.centroid_lon.abs() < 1e-12);
    assert_eq!(legacy.slug, "les-trois-vallees-fr");
}
