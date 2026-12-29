//! Tests for `Domain3DPack v1` Uint16 heightmap encoding/decoding, 3D vector draping (`REQ-3D-02`),
//! and exact WGS84 <-> ENU georeferencing contract (`REQ-GEO-00`).

use snowline_core::{
    Activity, DifficultyRaw, DifficultyTier, EnuPoint, EnuProjector, GeoPoint, GroomingType,
    LiftType, RunConvention, SkiLift, SkiRun,
};
use snowline_export::builder::compute_centered_projector;
use snowline_export::{
    Domain3DPackManifest, RUN_DRAPE_OFFSET_M, decode_heightmap_u16_le,
    drape_polyline_onto_heightmap, encode_heightmap_u16_le, sample_heightmap_bilinear,
};

#[test]
fn req_3d_02_heightmap_u16_roundtrip_sub_5cm_accuracy() {
    let grid_x = 17;
    let grid_z = 17;
    let mut elevs = Vec::with_capacity((grid_x * grid_z) as usize);
    for z in 0..grid_z {
        for x in 0..grid_x {
            // 1000 m to 4000 m ramp (3000 m vertical range)
            let val = 1000.0 + ((x + z) as f64 / 32.0) * 3000.0;
            elevs.push(val);
        }
    }

    let (bytes, min_e, max_e) = encode_heightmap_u16_le(&elevs, grid_x, grid_z).expect("encode");
    assert_eq!(bytes.len(), (grid_x * grid_z * 2) as usize);

    let decoded = decode_heightmap_u16_le(&bytes, grid_x, grid_z, min_e, max_e).expect("decode");
    let max_err = elevs
        .iter()
        .zip(decoded.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f64, f64::max);

    assert!(
        max_err < 0.05,
        "Uint16 precision over 3000 m range must be < 5 cm, got {max_err} m"
    );
}

#[test]
fn req_3d_02_draping_eliminates_z_fighting_with_exact_3m_offset() {
    // 5×5 inclined plane over 400 m × 400 m: elevation rises linearly along +X from 2000 m to 2400 m.
    let grid_x = 5;
    let grid_z = 5;
    let mut elevs = Vec::new();
    for _z in 0..grid_z {
        for x in 0..grid_x {
            elevs.push(2000.0 + (x as f64) * 100.0);
        }
    }

    // Source polyline has a +18 m DEM mismatch relative to Terrarium heightmap.
    let enu_pts = vec![
        [-100.0, 50.0, 2118.0],
        [0.0, 0.0, 2218.0],
        [100.0, -50.0, 2318.0],
    ];
    let (draped, deltas) = drape_polyline_onto_heightmap(
        &enu_pts,
        &elevs,
        grid_x,
        grid_z,
        400.0,
        400.0,
        RUN_DRAPE_OFFSET_M,
    );

    for (i, &[x_e, y_n, _]) in enu_pts.iter().enumerate() {
        let terrain_y = sample_heightmap_bilinear(&elevs, grid_x, grid_z, 400.0, 400.0, x_e, -y_n);
        let draped_y = draped[i * 3 + 1] as f64;
        assert!(
            (draped_y - (terrain_y + RUN_DRAPE_OFFSET_M)).abs() < 1e-4,
            "draped vertex must sit at exact terrain_y + 3.0 m"
        );
        assert!((deltas[i] - 18.0).abs() < 1e-4);
    }
}

#[test]
fn req_geo_00_manifest_origin_serde_and_legacy_backcompat() {
    let manifest_json: serde_json::Value = serde_json::from_str(
        r#"{
        "schema_version": "domain3dpack-v1",
        "domain_id": "osd:68b126bc3175516c9263aed7635d14e37ff360dc",
        "slug": "les-trois-vallees-fr",
        "name": "Les Trois Vallées",
        "primary_country_iso2": "FR",
        "countries": ["FR"],
        "origin_lat": 45.351234567,
        "origin_lon": 6.581234567,
        "bounds_m": {
            "width_x_m": 16628.45,
            "depth_z_m": 35080.92,
            "terrain_min_y_m": 474.26,
            "terrain_max_y_m": 3496.82,
            "skiable_min_y_m": 1110.4,
            "skiable_max_y_m": 3223.2
        },
        "recommended_bearing_deg": 0.0,
        "heightmap": {
            "file": "heightmap.bin",
            "grid_x": 257,
            "grid_z": 257,
            "encoding": "uint16_le",
            "min_elev_m": 474.26,
            "max_elev_m": 3496.82,
            "dem_source": "aws-terrarium:z11"
        },
        "dem_reconciliation_median_delta_m": 5.39,
        "metrics": {
            "schema_version": "canonical-v1",
            "computed_at": "2026-12-29T17:07:10Z",
            "downhill_run_count": 10,
            "runs_reversed_during_norm": 1,
            "linear": {
                "method_id": "snowline_lin_v1",
                "raw_centerline_2d_m": 10000.0,
                "raw_centerline_3d_m": 10500.0,
                "effective_linear_3d_m": 9500.0,
                "effective_linear_2d_m": 9000.0,
                "groomed_ski_3d_m": 9200.0,
                "catwalk_connector_3d_m": 300.0,
                "ski_route_freeride_3d_m": 500.0,
                "effective_linear_with_routes_3d_m": 10000.0,
                "duplicate_overlap_ratio": 0.05,
                "snowmaking_length_m": 2000.0,
                "snowmaking_ratio_pct": 21.0
            },
            "surface": {
                "method_id": "snowline_surf_v1",
                "groomed_surface_3d_ha": 100.0,
                "groomed_surface_2d_ha": 95.0,
                "groomed_surface_3d_acres": 247.1,
                "measured_polygon_coverage_pct": 70.0,
                "active_terrain_ha": 400.0,
                "active_terrain_acres": 988.4,
                "domain_footprint_km2": 12.0
            },
            "elevation_min_m": 1500.0,
            "elevation_max_m": 2800.0,
            "vertical_amplitude_m": 1300.0,
            "continuous_vertical_drop": {
                "drop_m": 1100.0,
                "start_elev_m": 2700.0,
                "end_elev_m": 1600.0,
                "horizontal_length_m": 4500.0,
                "chain_run_ids": [],
                "chain_points_enu": []
            },
            "elevation_weighted_mean_m": 2150.0,
            "elevation_p10_m": 1700.0,
            "elevation_p50_m": 2186.5,
            "elevation_p90_m": 2650.0,
            "pct_above_2000m": 65.0,
            "pct_above_2500m": 25.0,
            "hypsometry_bins": [],
            "aspect": {
                "north": 0.25,
                "north_east": 0.15,
                "east": 0.10,
                "south_east": 0.05,
                "south": 0.05,
                "south_west": 0.10,
                "west": 0.10,
                "north_west": 0.20
            },
            "slopes": {
                "gentle_lt_10_pct": 30.0,
                "moderate_10_18_pct": 40.0,
                "sustained_18_26_pct": 20.0,
                "steep_26_35_pct": 8.0,
                "extreme_gt_35_pct": 2.0,
                "weighted_mean_slope_deg": 14.0,
                "weighted_p90_slope_deg": 23.0,
                "max_50m_slope_deg": 38.0
            },
            "lifts": {
                "total_count": 5,
                "by_type": {},
                "pct_fast_lifts": 60.0,
                "total_lift_length_m": 6000.0,
                "total_vtmh": null,
                "vtmh_coverage_pct": 0.0,
                "groomed_ha_per_lift": 20.0,
                "effective_km_per_lift": 1.9,
                "vtmh_per_groomed_ha": null
            },
            "snow": null,
            "claimed": null
        },
        "attributions": ["© OpenStreetMap contributors (ODbL)"]
    }"#,
    )
    .expect("valid manifest fixture json");

    // 1. v1.2 manifest round-trip preserves exact f64 origin_lat / origin_lon.
    let manifest: Domain3DPackManifest =
        serde_json::from_value(manifest_json.clone()).expect("deserialize v1.2 manifest");
    assert!((manifest.origin_lat - 45.351_234_567).abs() < 1e-12);
    assert!((manifest.origin_lon - 6.581_234_567).abs() < 1e-12);

    let reserialized = serde_json::to_value(&manifest).expect("serialize v1.2 manifest");
    assert_eq!(reserialized["origin_lat"].as_f64(), Some(45.351_234_567));
    assert_eq!(reserialized["origin_lon"].as_f64(), Some(6.581_234_567));

    // 2. Legacy pre-v1.2 manifest.json without origin_lat / origin_lon deserializes cleanly via #[serde(default)].
    let mut legacy_json = manifest_json;
    let obj = legacy_json.as_object_mut().expect("manifest JSON object");
    obj.remove("origin_lat");
    obj.remove("origin_lon");

    let legacy: Domain3DPackManifest =
        serde_json::from_value(legacy_json).expect("deserialize legacy manifest");
    assert!(legacy.origin_lat.abs() < 1e-12);
    assert!(legacy.origin_lon.abs() < 1e-12);
    assert_eq!(legacy.slug, "les-trois-vallees-fr");
}

#[test]
fn req_geo_00_centered_projector_origin_matches_bbox_midpoint() {
    // Raw OpenSkiData centroid intentionally offset from run/lift bbox midpoint by ~800 m.
    let centroid = GeoPoint::new(6.5800, 45.3500, 2100.0);
    let initial_proj = EnuProjector::new(centroid.lon, centroid.lat);

    let run_pts_enu = [
        EnuPoint::new(-400.0, -200.0, 2600.0),
        EnuPoint::new(2000.0, 1400.0, 1800.0),
    ];
    let lift_pts_enu = [
        EnuPoint::new(-200.0, 200.0, 1850.0),
        EnuPoint::new(1600.0, 1000.0, 2550.0),
    ];

    let run = SkiRun {
        id: "r1".to_string(),
        domain_ids: vec!["d1".to_string()],
        name: Some("Test Run".to_string()),
        ref_code: None,
        activity: Activity::Downhill,
        difficulty_raw: DifficultyRaw::Intermediate,
        difficulty_convention: RunConvention::Europe,
        difficulty_normalized: DifficultyTier::T3Intermediate,
        grooming: GroomingType::Classic,
        is_patrolled: None,
        is_lit: None,
        is_gladed: None,
        is_oneway: None,
        snowmaking: None,
        is_area_polygon: false,
        explicit_width_m: None,
        geometry_3d: run_pts_enu
            .iter()
            .map(|&p| initial_proj.from_enu(p))
            .collect(),
        polygon_ring: None,
        was_reversed_during_norm: false,
        polygon_area_m2: None,
        elevation_profile: vec![2600.0, 1800.0],
        profile_step_m: 25.0,
        length_2d_m: 0.0,
        length_3d_m: 0.0,
        effective_length_3d_m: 0.0,
        groomed_surface_3d_m2: 0.0,
        elevation_max_m: 2600.0,
        elevation_min_m: 1800.0,
        vertical_drop_m: 800.0,
        vertical_gain_m: 0.0,
        slope_mean_deg: 0.0,
        slope_p90_deg: 0.0,
        slope_max_50m_deg: 0.0,
        aspect_deg: 0.0,
        is_catwalk_suspect: false,
        overlap_factor: 1.0,
        sources: vec![],
    };

    let lift = SkiLift {
        id: "l1".to_string(),
        domain_ids: vec!["d1".to_string()],
        name: Some("Test Lift".to_string()),
        ref_code: None,
        lift_type: LiftType::Gondola,
        detachable: Some(true),
        bubble: None,
        heating: None,
        occupancy: Some(8),
        capacity_pph: Some(2400),
        duration_s: None,
        speed_mps: None,
        start_year: None,
        geometry_3d: lift_pts_enu
            .iter()
            .map(|&p| initial_proj.from_enu(p))
            .collect(),
        length_3d_m: 0.0,
        elevation_min_m: 1850.0,
        elevation_max_m: 2550.0,
        vertical_rise_m: 700.0,
        vtmh: None,
        sources: vec![],
    };

    let (centered_proj, width_x_m, depth_z_m) =
        compute_centered_projector(centroid, &[run], &[lift]);

    // Expected midpoint in initial ENU is x = (-400 + 2000)/2 = +800 m, y = (-200 + 1400)/2 = +600 m.
    let expected_mid = initial_proj.from_enu(EnuPoint::new(800.0, 600.0, 0.0));
    assert!(
        (centered_proj.origin_lat_deg() - expected_mid.lat).abs() < 1e-9,
        "origin_lat must match exact centered_proj mid_geo.lat"
    );
    assert!(
        (centered_proj.origin_lon_deg() - expected_mid.lon).abs() < 1e-9,
        "origin_lon must match exact centered_proj mid_geo.lon"
    );
    assert!(
        (centered_proj.origin_lat_deg() - centroid.lat).abs() > 1e-4,
        "origin_lat must reflect bbox midpoint rather than raw centroid"
    );

    // Padded terrain dimensions: raw_w = 2400 m (+ 2 * max(360, 500) = 3400 m), raw_d = 1600 m (+ 1000 = 2600 m).
    assert!((width_x_m - 3400.0).abs() < 1e-3);
    assert!((depth_z_m - 2600.0).abs() < 1e-3);

    // Reprojecting the extreme run corners with centered_proj must land symmetrically around (0, 0) to sub-meter accuracy.
    let c0 = centered_proj.to_enu(initial_proj.from_enu(run_pts_enu[0]));
    let c1 = centered_proj.to_enu(initial_proj.from_enu(run_pts_enu[1]));
    assert!((c0.x_m + c1.x_m).abs() < 0.05);
    assert!((c0.y_m + c1.y_m).abs() < 0.05);
}

#[test]
fn req_geo_00_wgs84_enu_roundtrip_sub_meter_across_40km_and_hemispheres() {
    // Reference origins across Europe, North America, Japan, and Southern Hemisphere (NZ).
    let origins = [
        ("les-trois-vallees-fr", 6.5812, 45.3512),
        ("zermatt-breuil-cervinia-ch", 7.7491, 46.0207),
        ("vail-us", -106.3742, 39.6403),
        ("niseko-united-jp", 140.6874, 42.8048),
        ("coronet-peak-nz", 168.7357, -44.9267),
    ];

    // Full 40 km single-block span: corners, midpoints, and origin.
    let offsets_m = [
        (0.0, 0.0, 2100.0),
        (20_000.0, 20_000.0, 3200.0),
        (-20_000.0, 20_000.0, 1450.0),
        (20_000.0, -20_000.0, 1820.0),
        (-20_000.0, -20_000.0, 2950.0),
        (6_420.5, -11_235.25, 2412.75),
    ];

    for (slug, origin_lon, origin_lat) in origins {
        let proj = EnuProjector::new(origin_lon, origin_lat);
        for (x_m, y_m, z_m) in offsets_m {
            let enu = EnuPoint::new(x_m, y_m, z_m);
            let geo = proj.from_enu(enu);
            let back_enu = proj.to_enu(geo);

            // Exact f64 roundtrip must be sub-micrometer (< 1e-6 m).
            let err_2d = enu.dist_2d(back_enu);
            assert!(
                err_2d < 1e-6,
                "{slug}: ENU->WGS84->ENU 2D error {err_2d} m exceeded 1e-6 m"
            );
            assert!(
                (back_enu.z_m - z_m).abs() < 1e-9,
                "{slug}: elevation roundtrip mismatch"
            );

            // WGS84 -> ENU -> WGS84 roundtrip must be < 1e-9 deg.
            let back_geo = proj.from_enu(back_enu);
            assert!((back_geo.lat - geo.lat).abs() < 1e-9);
            assert!((back_geo.lon - geo.lon).abs() < 1e-9);

            // Co-registration with f32-encoded vectors.json over 40 km must be strictly < 0.5 m.
            let vec_f32_x = back_enu.x_m as f32 as f64;
            let vec_f32_z_three = (-back_enu.y_m) as f32 as f64;
            let coreg_err = (vec_f32_x - x_m).hypot((-vec_f32_z_three) - y_m);
            assert!(
                coreg_err < 0.5,
                "{slug}: f32 co-registration error {coreg_err} m exceeded 0.5 m over 40 km"
            );
        }
    }
}
