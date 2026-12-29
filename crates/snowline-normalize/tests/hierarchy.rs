//! Tests for 3-tier domain hierarchy (`SubResort ⊂ LinkedArea ⊂ RegionalPass`, `REQ-PIPE-07`)
//! and SQLite catalog backwards-compatible centroid backfill (`REQ-GEO-00`).

use snowline_core::{CatalogEntry, DomainKind, RunConvention};
use snowline_normalize::db::SnowlineDb;
use snowline_normalize::{classify_aggregate_domain, is_single_block_3d_eligible};

#[test]
fn req_pipe_07_hierarchy_linked_vs_regional_pass_and_35km_cap() {
    assert_eq!(
        classify_aggregate_domain(true, false, 0.92),
        DomainKind::LinkedArea
    );
    assert_eq!(
        classify_aggregate_domain(true, false, 0.42),
        DomainKind::RegionalPass
    );
    assert_eq!(
        classify_aggregate_domain(false, true, 1.0),
        DomainKind::SubResort
    );
    assert_eq!(
        classify_aggregate_domain(false, false, 1.0),
        DomainKind::Standalone
    );

    // LinkedArea <= 35 km (e.g. Les 3 Vallées ~25 km) is single-block eligible
    assert!(is_single_block_3d_eligible(
        DomainKind::LinkedArea,
        25_000.0
    ));
    // Oversized > 35 km or RegionalPass triggers RegionalPassSectorPicker
    assert!(!is_single_block_3d_eligible(
        DomainKind::LinkedArea,
        42_000.0
    ));
    assert!(!is_single_block_3d_eligible(
        DomainKind::RegionalPass,
        18_000.0
    ));
}

#[test]
fn req_geo_00_sqlite_list_catalog_entries_backfills_legacy_centroid() {
    let db_path =
        std::env::temp_dir().join(format!("snowline_req_geo_00_{}.db", std::process::id()));
    let _ = std::fs::remove_file(&db_path);

    let mut db = SnowlineDb::open(&db_path).expect("open temp sqlite db");

    let make_entry = |id: &str, slug: &str, surf: f64, lat: f64, lon: f64| CatalogEntry {
        id: id.to_string(),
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
        span_max_m: 15_000.0,
        is_single_block_3d_eligible: true,
        has_3d_pack: true,
        downhill_run_count: 100,
        lift_count: 40,
        groomed_surface_3d_ha: surf,
        active_terrain_ha: surf * 3.0,
        effective_linear_3d_km: 120.0,
        raw_linear_3d_km: 130.0,
        elevation_min_m: 1300.0,
        elevation_max_m: 3200.0,
        elevation_p50_m: 2200.0,
        pct_above_2000m: 65.0,
        continuous_vertical_drop_m: 1500.0,
        slope_p90_deg: 22.0,
        gentle_moderate_pct: 70.0,
        catwalk_ratio_pct: 5.0,
        north_aspect_pct: 55.0,
        pct_fast_lifts: 60.0,
        total_vtmh: None,
        snowmaking_ratio_pct: 30.0,
        snow_days_30cm_adjusted: None,
        snow_days_30cm_raw: None,
        snowfall_mean_cm_adjusted: None,
        era5_grid_elevation_m: None,
        hypsometry_bins: vec![],
        centroid_lat: lat,
        centroid_lon: lon,
    };

    // Row 1: legacy pre-v1.2 catalog_entry_json without centroid_lat / centroid_lon.
    let mut legacy_val =
        serde_json::to_value(make_entry("osd:legacy", "legacy-3v-fr", 1800.0, 0.0, 0.0))
            .expect("serialize legacy entry");
    let obj = legacy_val.as_object_mut().expect("object");
    obj.remove("centroid_lat");
    obj.remove("centroid_lon");
    let legacy_cat_json = serde_json::to_string(&legacy_val).expect("legacy json");
    let legacy_domain_json = serde_json::json!({
        "id": "osd:legacy",
        "centroid": { "lon": 6.581234, "lat": 45.351234, "elev_m": 2186.5 }
    })
    .to_string();

    // Row 2: v1.2 catalog_entry_json that already carries explicit centroid_lat / centroid_lon.
    let modern_cat_json = serde_json::to_string(&make_entry(
        "osd:modern",
        "modern-zermatt-ch",
        900.0,
        46.0207,
        7.7491,
    ))
    .expect("modern json");
    let modern_domain_json = serde_json::json!({
        "id": "osd:modern",
        "centroid": { "lon": 7.7491, "lat": 46.0207, "elev_m": 2650.0 }
    })
    .to_string();

    let insert_sql = "INSERT INTO domains (
            id, slug, name, kind, primary_country_iso2, countries_json,
            is_alpine_comparable, span_max_m, is_single_block_3d_eligible,
            groomed_surface_3d_ha, active_terrain_ha, effective_linear_3d_km,
            elevation_p50_m, continuous_vertical_drop_m,
            domain_json, metrics_json, catalog_entry_json
        ) VALUES (?1, ?2, ?2, 'linked_area', 'FR', '[\"FR\"]', 1, 15000.0, 1, ?3, 5000.0, 120.0, 2200.0, 1500.0, ?4, '{}', ?5)";

    db.conn_mut()
        .execute(
            insert_sql,
            rusqlite::params![
                "osd:legacy",
                "legacy-3v-fr",
                1800.0_f64,
                legacy_domain_json,
                legacy_cat_json
            ],
        )
        .expect("insert legacy row");
    db.conn_mut()
        .execute(
            insert_sql,
            rusqlite::params![
                "osd:modern",
                "modern-zermatt-ch",
                900.0_f64,
                modern_domain_json,
                modern_cat_json
            ],
        )
        .expect("insert modern row");

    let entries = db.list_catalog_entries().expect("list_catalog_entries");
    assert_eq!(entries.len(), 2);

    assert_eq!(entries[0].slug, "legacy-3v-fr");
    assert!((entries[0].centroid_lat - 45.351_234).abs() < 1e-9);
    assert!((entries[0].centroid_lon - 6.581_234).abs() < 1e-9);

    assert_eq!(entries[1].slug, "modern-zermatt-ch");
    assert!((entries[1].centroid_lat - 46.0207).abs() < 1e-9);
    assert!((entries[1].centroid_lon - 7.7491).abs() < 1e-9);

    drop(db);
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
    let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
}
