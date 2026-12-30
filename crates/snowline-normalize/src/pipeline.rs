//! Parallel global normalizer reading `openskidata.gpkg` into `data/canonical/snowline.db`
//! (`REQ-PIPE-03`, `REQ-PIPE-07`, `REQ-STD-01..06`).

use std::collections::{HashMap, HashSet};
use std::path::Path;

use chrono::Utc;
use rayon::prelude::*;
use rstar::{AABB, RTree, RTreeObject};
use rusqlite::{Connection, OpenFlags, params};
use snowline_core::{
    Activity, CatalogEntry, ComputedDomainMetrics, DifficultyRaw, DifficultyTier,
    DomainComputationInput, DomainKind, EnuPoint, EnuProjector, ExternalIds, GeoBBox, GeoPoint,
    GroomingType, LiftType, OperatingStatus, RunConvention, SkiDomain, SkiLift, SkiRun, SourceRef,
    ViewportHint, compute_domain_metrics,
};

use crate::db::{SnowlineDb, SourceStatusRow};
use crate::wkb::{DecodedGeometry, decode_gpkg_geometry};
use crate::{
    NormalizeError, classify_aggregate_domain, is_single_block_3d_eligible, slugify_domain_name,
};

#[derive(Debug, Clone, Default)]
pub struct NormalizeOptions {
    /// Optional ISO-2 country filter (e.g., `["FR", "CH"]`). Empty = exhaustive global run.
    pub countries: Vec<String>,
    /// Snapshot label stored in `sources_status`.
    pub snapshot_id: String,
}

#[derive(Debug, Clone)]
pub struct NormalizeReport {
    pub domains_processed: usize,
    pub domains_comparable: usize,
    pub runs_ingested: usize,
    pub lifts_ingested: usize,
    pub linked_areas: usize,
    pub regional_passes: usize,
    pub sub_resorts: usize,
}

#[derive(Debug, Clone)]
struct RawSkiArea {
    name: String,
    aliases: Vec<String>,
    status: OperatingStatus,
    activities: Vec<Activity>,
    run_convention: RunConvention,
    countries: Vec<String>,
    regions: Vec<String>,
    country_names: Vec<String>,
    region_names: Vec<String>,
    locality: Option<String>,
    external_ids: ExternalIds,
}

fn split_multi(s: Option<String>) -> Vec<String> {
    let Some(raw) = s else { return Vec::new() };
    raw.split([';', ','])
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .collect()
}

fn parse_status(s: Option<&str>) -> OperatingStatus {
    match s.unwrap_or("").to_lowercase().as_str() {
        "operating" => OperatingStatus::Operating,
        "planned" => OperatingStatus::Planned,
        "abandoned" => OperatingStatus::Abandoned,
        "disused" => OperatingStatus::Disused,
        _ => OperatingStatus::Unknown,
    }
}

fn parse_activities(raw: Option<String>) -> Vec<Activity> {
    split_multi(raw)
        .into_iter()
        .map(|a| match a.to_lowercase().as_str() {
            "downhill" => Activity::Downhill,
            "nordic" => Activity::Nordic,
            "backcountry" => Activity::Backcountry,
            "sled" => Activity::Sled,
            "snowpark" => Activity::Snowpark,
            _ => Activity::Other,
        })
        .collect()
}

fn parse_convention(s: Option<&str>) -> RunConvention {
    match s.unwrap_or("").to_lowercase().as_str() {
        "europe" => RunConvention::Europe,
        "north_america" => RunConvention::NorthAmerica,
        "japan" => RunConvention::Japan,
        _ => RunConvention::Unknown,
    }
}

fn parse_difficulty(s: Option<&str>) -> DifficultyRaw {
    match s.unwrap_or("").to_lowercase().as_str() {
        "novice" => DifficultyRaw::Novice,
        "easy" => DifficultyRaw::Easy,
        "intermediate" => DifficultyRaw::Intermediate,
        "advanced" => DifficultyRaw::Advanced,
        "expert" => DifficultyRaw::Expert,
        "freeride" => DifficultyRaw::Freeride,
        "extreme" => DifficultyRaw::Extreme,
        _ => DifficultyRaw::Unknown,
    }
}

fn parse_grooming(s: Option<&str>) -> GroomingType {
    match s.unwrap_or("").to_lowercase().as_str() {
        "classic" | "classic+skating" | "skating" => GroomingType::Classic,
        "backcountry" => GroomingType::Backcountry,
        "moguls" => GroomingType::Moguls,
        "skier_packed" => GroomingType::SkierPacked,
        _ => GroomingType::Unknown,
    }
}

fn parse_lift_type(s: Option<&str>) -> LiftType {
    match s.unwrap_or("").to_lowercase().as_str() {
        "cable_car" => LiftType::CableCar,
        "gondola" => LiftType::Gondola,
        "chair_lift" => LiftType::ChairLift,
        "mixed_lift" => LiftType::MixedLift,
        "drag_lift" => LiftType::DragLift,
        "t-bar" => LiftType::TBar,
        "platter" => LiftType::Platter,
        "magic_carpet" => LiftType::MagicCarpet,
        "funicular" => LiftType::Funicular,
        "railway" | "train" => LiftType::Train,
        _ => LiftType::Other,
    }
}

fn parse_sources_json(raw: Option<String>) -> Vec<SourceRef> {
    let Some(text) = raw else { return Vec::new() };
    let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(&text) else {
        return Vec::new();
    };
    arr.into_iter()
        .filter_map(|v| {
            let src = v.get("type")?.as_str()?.to_string();
            let id = v.get("id")?.as_str()?.to_string();
            Some(SourceRef {
                source_id: src,
                external_id: id,
            })
        })
        .collect()
}

fn parse_string_array_json(raw: Option<String>) -> Vec<String> {
    let Some(text) = raw else { return Vec::new() };
    serde_json::from_str::<Vec<String>>(&text).unwrap_or_default()
}

fn approx_polygon_area_ha(outer: &[GeoPoint]) -> f64 {
    if outer.len() < 3 {
        return 0.0;
    }
    let origin = outer[0];
    let proj = EnuProjector::new(origin.lon, origin.lat);
    let enu: Vec<EnuPoint> = outer.iter().map(|&p| proj.to_enu(p)).collect();
    let (area_m2, _) = snowline_core::standards::surface::polygon_area_and_perimeter_2d(&enu);
    area_m2 / 10_000.0
}

/// Extracts preferred display name + aliases when OpenSkiData concatenates bilingual names with `, `.
fn split_display_name(raw_name: &str) -> (String, Vec<String>) {
    let parts: Vec<String> = raw_name
        .split(", ")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() <= 1 {
        return (raw_name.trim().to_string(), Vec::new());
    }
    // Prefer a Latin-script variant for primary readability if the first entry is non-Latin (e.g. Japanese).
    let primary_idx = parts
        .iter()
        .position(|p| p.chars().any(|c| c.is_ascii_alphabetic()))
        .unwrap_or(0);
    let primary = parts[primary_idx].clone();
    let aliases = parts
        .into_iter()
        .enumerate()
        .filter(|&(i, _)| i != primary_idx)
        .map(|(_, s)| s)
        .collect();
    (primary, aliases)
}

#[derive(Debug, Clone, Copy)]
struct ConnNode {
    idx: usize,
    pt: EnuPoint,
}

impl RTreeObject for ConnNode {
    type Envelope = AABB<[f64; 2]>;
    fn envelope(&self) -> Self::Envelope {
        AABB::from_point([self.pt.x_m, self.pt.y_m])
    }
}

struct UnionFind {
    parent: Vec<usize>,
}

impl UnionFind {
    fn new(n: usize) -> Self {
        Self {
            parent: (0..n).collect(),
        }
    }
    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }
    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb {
            self.parent[rb] = ra;
        }
    }
}

/// Computes the share (`0.0..1.0`) of total run length contained in the largest
/// ski/lift connected component (250 m walking tolerance, `REQ-PIPE-07`).
fn main_connected_component_share(
    origin_lon: f64,
    origin_lat: f64,
    runs: &[SkiRun],
    lifts: &[SkiLift],
) -> f64 {
    if runs.is_empty() {
        return 1.0;
    }
    let proj = EnuProjector::new(origin_lon, origin_lat);
    let n_runs = runs.len();
    let total_features = n_runs + lifts.len();
    let mut uf = UnionFind::new(total_features);

    let mut nodes: Vec<ConnNode> = Vec::new();
    let mut run_lengths = vec![0.0f64; n_runs];

    for (i, r) in runs.iter().enumerate() {
        let enu: Vec<EnuPoint> = r.geometry_3d.iter().map(|&p| proj.to_enu(p)).collect();
        let mut len = 0.0;
        for w in enu.windows(2) {
            len += w[0].dist_2d(w[1]);
        }
        run_lengths[i] = len.max(1.0);
        // Sample start, mid, end vertices for fast connectivity check
        if let Some(&first) = enu.first() {
            nodes.push(ConnNode { idx: i, pt: first });
        }
        if enu.len() >= 3 {
            nodes.push(ConnNode {
                idx: i,
                pt: enu[enu.len() / 2],
            });
        }
        if let Some(&last) = enu.last() {
            nodes.push(ConnNode { idx: i, pt: last });
        }
    }
    for (j, l) in lifts.iter().enumerate() {
        let feat_idx = n_runs + j;
        if let Some(&first) = l.geometry_3d.first() {
            nodes.push(ConnNode {
                idx: feat_idx,
                pt: proj.to_enu(first),
            });
        }
        if let Some(&last) = l.geometry_3d.last() {
            nodes.push(ConnNode {
                idx: feat_idx,
                pt: proj.to_enu(last),
            });
        }
    }

    let rtree = RTree::bulk_load(nodes.clone());
    const LINK_RADIUS_M: f64 = 250.0;

    for node in &nodes {
        let query = AABB::from_corners(
            [node.pt.x_m - LINK_RADIUS_M, node.pt.y_m - LINK_RADIUS_M],
            [node.pt.x_m + LINK_RADIUS_M, node.pt.y_m + LINK_RADIUS_M],
        );
        for cand in rtree.locate_in_envelope_intersecting(&query) {
            if cand.idx != node.idx && node.pt.dist_2d(cand.pt) <= LINK_RADIUS_M {
                uf.union(node.idx, cand.idx);
            }
        }
    }

    let mut comp_len: HashMap<usize, f64> = HashMap::new();
    let mut total_len = 0.0;
    for (i, &len) in run_lengths.iter().enumerate() {
        let root = uf.find(i);
        *comp_len.entry(root).or_insert(0.0) += len;
        total_len += len;
    }

    if total_len <= 1e-6 {
        return 1.0;
    }
    let max_comp = comp_len.values().copied().fold(0.0_f64, f64::max);
    (max_comp / total_len).clamp(0.0, 1.0)
}

/// Executes full or filtered normalization of `openskidata.gpkg` into `SnowlineDb`.
pub fn normalize_openskidata_gpkg(
    gpkg_path: &Path,
    db: &mut SnowlineDb,
    opts: &NormalizeOptions,
) -> Result<NormalizeReport, NormalizeError> {
    let gpkg = Connection::open_with_flags(gpkg_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let country_filter: HashSet<String> = opts
        .countries
        .iter()
        .map(|c| c.trim().to_uppercase())
        .filter(|c| !c.is_empty())
        .collect();

    // 1. Load ski areas (operating downhill)
    let mut area_stmt = gpkg.prepare(
        "SELECT feature_id, name, status, sources, websites, wikidata_id,
                country_codes, region_codes, countries, regions, localities,
                activities, min_elevation, max_elevation, run_convention, geometry
         FROM ski_areas_point
         WHERE status = 'operating' AND activities LIKE '%downhill%'",
    )?;
    let mut raw_areas: HashMap<String, RawSkiArea> = HashMap::new();
    let area_rows = area_stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, Option<String>>(6)?,
            r.get::<_, Option<String>>(7)?,
            r.get::<_, Option<String>>(8)?,
            r.get::<_, Option<String>>(9)?,
            r.get::<_, Option<String>>(10)?,
            r.get::<_, Option<String>>(11)?,
            r.get::<_, Option<f64>>(12)?,
            r.get::<_, Option<f64>>(13)?,
            r.get::<_, Option<String>>(14)?,
            r.get::<_, Vec<u8>>(15)?,
        ))
    })?;

    for row_res in area_rows {
        let (
            feature_id,
            name_opt,
            status_opt,
            sources_opt,
            websites_opt,
            wikidata_id,
            country_codes_opt,
            region_codes_opt,
            country_names_opt,
            region_names_opt,
            localities_opt,
            activities_opt,
            min_e,
            max_e,
            conv_opt,
            geom_blob,
        ) = row_res?;

        let countries: Vec<String> = split_multi(country_codes_opt)
            .into_iter()
            .map(|c| c.to_uppercase())
            .collect();
        if !country_filter.is_empty() && !countries.iter().any(|c| country_filter.contains(c)) {
            continue;
        }

        let Some(raw_name) = name_opt.filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        let (name, aliases) = split_display_name(&raw_name);
        if decode_gpkg_geometry(&geom_blob).is_none() {
            continue;
        }
        let _ = (min_e, max_e);

        let srcs = parse_sources_json(sources_opt);
        let mut osm_ids = Vec::new();
        let mut skimap_ids = Vec::new();
        for s in srcs {
            if s.source_id == "openstreetmap" {
                osm_ids.push(s.external_id);
            } else if s.source_id == "skimap.org" {
                skimap_ids.push(s.external_id);
            }
        }

        raw_areas.insert(
            feature_id,
            RawSkiArea {
                name,
                aliases,
                status: parse_status(status_opt.as_deref()),
                activities: parse_activities(activities_opt),
                run_convention: parse_convention(conv_opt.as_deref()),
                countries,
                regions: split_multi(region_codes_opt),
                country_names: split_multi(country_names_opt),
                region_names: split_multi(region_names_opt),
                locality: split_multi(localities_opt).into_iter().next(),
                external_ids: ExternalIds {
                    osm_ids,
                    skimap_ids,
                    wikidata_id,
                    websites: parse_string_array_json(websites_opt),
                },
            },
        );
    }

    tracing::info!(
        areas = raw_areas.len(),
        "loaded operating downhill ski areas from GPKG"
    );

    // 2. Load downhill runs (linestring + multipolygon) grouped by ski_area_id
    let mut runs_by_area: HashMap<String, Vec<SkiRun>> = HashMap::new();
    let mut run_ids_by_area: HashMap<String, HashSet<String>> = HashMap::new();
    let mut total_runs_loaded = 0usize;

    let mut load_runs = |table: &str, is_poly: bool| -> Result<(), NormalizeError> {
        let sql = format!(
            "SELECT feature_id, name, ref, uses, difficulty, difficulty_convention,
                    grooming, patrolled, lit, gladed, oneway, snowmaking,
                    elevation_profile_heights, elevation_profile_resolution,
                    sources, ski_area_ids, geometry
             FROM {table}
             WHERE status = 'operating' AND uses LIKE '%downhill%' AND ski_area_ids IS NOT NULL"
        );
        let mut stmt = gpkg.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<bool>>(7)?,
                r.get::<_, Option<bool>>(8)?,
                r.get::<_, Option<bool>>(9)?,
                r.get::<_, Option<bool>>(10)?,
                r.get::<_, Option<bool>>(11)?,
                r.get::<_, Option<String>>(12)?,
                r.get::<_, Option<f64>>(13)?,
                r.get::<_, Option<String>>(14)?,
                r.get::<_, Option<String>>(15)?,
                r.get::<_, Vec<u8>>(16)?,
            ))
        })?;

        for row_res in rows {
            let (
                fid,
                name,
                ref_code,
                diff_opt,
                conv_opt,
                groom_opt,
                patrolled,
                lit,
                gladed,
                oneway,
                snowmaking,
                prof_str,
                prof_res,
                sources_opt,
                area_ids_opt,
                geom_blob,
            ) = row_res?;

            let matched_areas: Vec<String> = split_multi(area_ids_opt)
                .into_iter()
                .filter(|id| raw_areas.contains_key(id))
                .collect();
            if matched_areas.is_empty() {
                continue;
            }

            let decoded = match decode_gpkg_geometry(&geom_blob) {
                Some(d) => d,
                None => continue,
            };

            let (geom_3d, polygon_ring) = match (is_poly, decoded) {
                (false, DecodedGeometry::LineString(pts)) if pts.len() >= 2 => (pts, None),
                (false, DecodedGeometry::MultiLineString(mut lines)) => {
                    lines.sort_by_key(|l| std::cmp::Reverse(l.len()));
                    match lines.into_iter().next() {
                        Some(pts) if pts.len() >= 2 => (pts, None),
                        _ => continue,
                    }
                }
                (true, DecodedGeometry::Polygon(rings)) => {
                    let Some(outer) = rings.into_iter().next() else {
                        continue;
                    };
                    if outer.len() < 3 {
                        continue;
                    }
                    // Synthetic centerline from highest to lowest polygon vertex
                    let top = outer
                        .iter()
                        .copied()
                        .max_by(|a, b| a.elev_m.total_cmp(&b.elev_m))
                        .unwrap();
                    let bot = outer
                        .iter()
                        .copied()
                        .min_by(|a, b| a.elev_m.total_cmp(&b.elev_m))
                        .unwrap();
                    (vec![top, bot], Some(outer))
                }
                (true, DecodedGeometry::MultiPolygon(polys)) => {
                    let Some(outer) = polys
                        .into_iter()
                        .filter_map(|rings| rings.into_iter().next())
                        .max_by_key(|ring| ring.len())
                    else {
                        continue;
                    };
                    if outer.len() < 3 {
                        continue;
                    }
                    let top = outer
                        .iter()
                        .copied()
                        .max_by(|a, b| a.elev_m.total_cmp(&b.elev_m))
                        .unwrap();
                    let bot = outer
                        .iter()
                        .copied()
                        .min_by(|a, b| a.elev_m.total_cmp(&b.elev_m))
                        .unwrap();
                    (vec![top, bot], Some(outer))
                }
                _ => continue,
            };

            let diff_raw = parse_difficulty(diff_opt.as_deref());
            let conv = parse_convention(conv_opt.as_deref());
            let diff_norm = diff_raw.normalize(conv);
            let grooming = parse_grooming(groom_opt.as_deref());

            // Reject pure mis-tagged resort-boundary multipolygons before creating a synthetic
            // 2-point fake downhill run (`REQ-STD-03`).
            if let Some(ref outer) = polygon_ring {
                let approx_area_ha = approx_polygon_area_ha(outer);
                if approx_area_ha > 60.0
                    || (diff_norm == DifficultyTier::Unknown
                        && grooming == GroomingType::Unknown
                        && approx_area_ha > 15.0)
                {
                    continue;
                }
            }

            let elevation_profile: Vec<f32> = prof_str
                .as_deref()
                .map(|s| {
                    s.split(',')
                        .filter_map(|tok| tok.trim().parse::<f32>().ok())
                        .collect()
                })
                .unwrap_or_default();

            let domain_ids: Vec<String> =
                matched_areas.iter().map(|id| format!("osd:{id}")).collect();
            let run = SkiRun {
                id: fid.clone(),
                domain_ids,
                name,
                ref_code,
                activity: Activity::Downhill,
                difficulty_raw: diff_raw,
                difficulty_convention: conv,
                difficulty_normalized: diff_norm,
                grooming,
                is_patrolled: patrolled,
                is_lit: lit,
                is_gladed: gladed,
                is_oneway: oneway,
                snowmaking,
                is_area_polygon: is_poly,
                explicit_width_m: None,
                geometry_3d: geom_3d,
                polygon_ring,
                was_reversed_during_norm: false,
                polygon_area_m2: None,
                elevation_profile,
                profile_step_m: prof_res.unwrap_or(25.0) as f32,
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
                sources: parse_sources_json(sources_opt),
            };

            total_runs_loaded += 1;
            for area_id in matched_areas {
                run_ids_by_area
                    .entry(area_id.clone())
                    .or_default()
                    .insert(fid.clone());
                runs_by_area.entry(area_id).or_default().push(run.clone());
            }
        }
        Ok(())
    };

    load_runs("runs_linestring", false)?;
    load_runs("runs_multipolygon", true)?;

    // 3. Load lifts grouped by ski_area_id
    let mut lifts_by_area: HashMap<String, Vec<SkiLift>> = HashMap::new();
    let mut total_lifts_loaded = 0usize;
    {
        let mut stmt = gpkg.prepare(
            "SELECT feature_id, name, ref, lift_type, detachable, bubble, heating,
                    occupancy, capacity, duration, sources, ski_area_ids, geometry
             FROM lifts_linestring
             WHERE status = 'operating' AND ski_area_ids IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<bool>>(4)?,
                r.get::<_, Option<bool>>(5)?,
                r.get::<_, Option<bool>>(6)?,
                r.get::<_, Option<f64>>(7)?,
                r.get::<_, Option<f64>>(8)?,
                r.get::<_, Option<f64>>(9)?,
                r.get::<_, Option<String>>(10)?,
                r.get::<_, Option<String>>(11)?,
                r.get::<_, Vec<u8>>(12)?,
            ))
        })?;

        for row_res in rows {
            let (
                fid,
                name,
                ref_code,
                lt_opt,
                detachable,
                bubble,
                heating,
                occupancy,
                capacity,
                duration,
                sources_opt,
                area_ids_opt,
                geom_blob,
            ) = row_res?;

            let matched_areas: Vec<String> = split_multi(area_ids_opt)
                .into_iter()
                .filter(|id| raw_areas.contains_key(id))
                .collect();
            if matched_areas.is_empty() {
                continue;
            }
            let geom_3d = match decode_gpkg_geometry(&geom_blob) {
                Some(DecodedGeometry::LineString(pts)) if pts.len() >= 2 => pts,
                _ => continue,
            };

            let domain_ids: Vec<String> =
                matched_areas.iter().map(|id| format!("osd:{id}")).collect();
            let lift = SkiLift {
                id: fid,
                domain_ids,
                name,
                ref_code,
                lift_type: parse_lift_type(lt_opt.as_deref()),
                detachable,
                bubble,
                heating,
                occupancy: occupancy.map(|v| v.round().clamp(0.0, 1000.0) as u16),
                capacity_pph: capacity.map(|v| v.round().clamp(0.0, 50_000.0) as u32),
                duration_s: duration.map(|v| v.round().clamp(0.0, 100_000.0) as u32),
                speed_mps: None,
                start_year: None,
                geometry_3d: geom_3d,
                length_3d_m: 0.0,
                elevation_min_m: 0.0,
                elevation_max_m: 0.0,
                vertical_rise_m: 0.0,
                vtmh: None,
                sources: parse_sources_json(sources_opt),
            };
            total_lifts_loaded += 1;
            for area_id in matched_areas {
                lifts_by_area.entry(area_id).or_default().push(lift.clone());
            }
        }
    }

    tracing::info!(
        runs = total_runs_loaded,
        lifts = total_lifts_loaded,
        "loaded runs and lifts from GPKG; building 3-tier hierarchy"
    );

    // 4. Detect 3-tier hierarchy: B ⊂ A if >= 85% of B's runs are in A and count(A) > 1.3 * count(B)
    let mut area_by_run: HashMap<String, Vec<String>> = HashMap::new();
    for (area_id, rids) in &run_ids_by_area {
        for rid in rids {
            area_by_run
                .entry(rid.clone())
                .or_default()
                .push(area_id.clone());
        }
    }

    let mut parents_map: HashMap<String, Vec<String>> = HashMap::new();
    let mut children_map: HashMap<String, Vec<String>> = HashMap::new();

    for (child_id, child_runs) in &run_ids_by_area {
        if child_runs.is_empty() {
            continue;
        }
        let mut overlap_counts: HashMap<&str, usize> = HashMap::new();
        for rid in child_runs {
            if let Some(owners) = area_by_run.get(rid) {
                for cand in owners {
                    if cand != child_id {
                        *overlap_counts.entry(cand.as_str()).or_insert(0) += 1;
                    }
                }
            }
        }
        let child_n = child_runs.len() as f64;
        for (cand_id, shared) in overlap_counts {
            let parent_n = run_ids_by_area.get(cand_id).map_or(0, HashSet::len) as f64;
            if (shared as f64) / child_n >= 0.85 && parent_n > 1.3 * child_n {
                parents_map
                    .entry(child_id.clone())
                    .or_default()
                    .push(cand_id.to_string());
                children_map
                    .entry(cand_id.to_string())
                    .or_default()
                    .push(child_id.clone());
            }
        }
    }

    // 5. Generate deterministic unique slugs (sorted by run count desc so major domains claim clean slugs)
    let mut area_order: Vec<String> = raw_areas.keys().cloned().collect();
    area_order.sort_by(|a, b| {
        let ra = runs_by_area.get(a).map_or(0, Vec::len);
        let rb = runs_by_area.get(b).map_or(0, Vec::len);
        rb.cmp(&ra).then_with(|| a.cmp(b))
    });

    let mut used_slugs: HashSet<String> = HashSet::new();
    let mut slug_map: HashMap<String, String> = HashMap::with_capacity(area_order.len());
    for fid in &area_order {
        let area = &raw_areas[fid];
        let base = slugify_domain_name(&area.name, area.countries.first().map(|s| s.as_str()));
        let slug = if used_slugs.insert(base.clone()) {
            base
        } else {
            let short = &fid[..fid.len().min(6)];
            let unique = format!("{base}-{short}");
            used_slugs.insert(unique.clone());
            unique
        };
        slug_map.insert(fid.clone(), slug);
    }

    // 6. Parallel normalization across all domains via rayon!
    let now = Utc::now();
    struct NormalizedBundle {
        domain: SkiDomain,
        metrics: ComputedDomainMetrics,
        catalog_entry: CatalogEntry,
        is_comparable: bool,
        runs: Vec<SkiRun>,
        lifts: Vec<SkiLift>,
    }

    let bundles: Vec<NormalizedBundle> = area_order
        .par_iter()
        .filter_map(|fid| {
            let raw = raw_areas.get(fid)?;
            let runs_raw = runs_by_area.get(fid).cloned().unwrap_or_default();
            let lifts_raw = lifts_by_area.get(fid).cloned().unwrap_or_default();
            if runs_raw.is_empty() {
                return None;
            }

            // Compute bbox & horizontal metric span
            let mut min_lon = f64::INFINITY;
            let mut max_lon = f64::NEG_INFINITY;
            let mut min_lat = f64::INFINITY;
            let mut max_lat = f64::NEG_INFINITY;
            for r in &runs_raw {
                for p in &r.geometry_3d {
                    min_lon = min_lon.min(p.lon);
                    max_lon = max_lon.max(p.lon);
                    min_lat = min_lat.min(p.lat);
                    max_lat = max_lat.max(p.lat);
                }
            }
            for l in &lifts_raw {
                for p in &l.geometry_3d {
                    min_lon = min_lon.min(p.lon);
                    max_lon = max_lon.max(p.lon);
                    min_lat = min_lat.min(p.lat);
                    max_lat = max_lat.max(p.lat);
                }
            }
            let center_lon = 0.5 * (min_lon + max_lon);
            let center_lat = 0.5 * (min_lat + max_lat);
            let proj = EnuProjector::new(center_lon, center_lat);
            let p_min = proj.to_enu(GeoPoint::new(min_lon, min_lat, 0.0));
            let p_max = proj.to_enu(GeoPoint::new(max_lon, max_lat, 0.0));
            let width_x_m = (p_max.x_m - p_min.x_m).abs();
            let depth_y_m = (p_max.y_m - p_min.y_m).abs();
            let span_max_m = width_x_m.max(depth_y_m);

            let computed = compute_domain_metrics(DomainComputationInput {
                origin_lon: center_lon,
                origin_lat: center_lat,
                runs: runs_raw,
                lifts: lifts_raw,
                snow: None,
                claimed: None,
                computed_at: now,
                dem_slope_deg: None,
            });

            let has_children = children_map.get(fid).is_some_and(|v| !v.is_empty());
            let has_parent = parents_map.get(fid).is_some_and(|v| !v.is_empty());
            let main_comp_share = if has_children || span_max_m > 15_000.0 {
                main_connected_component_share(
                    center_lon,
                    center_lat,
                    &computed.runs,
                    &computed.lifts,
                )
            } else {
                1.0
            };
            let kind =
                classify_aggregate_domain(has_children, has_parent, main_comp_share, span_max_m);
            let single_block = is_single_block_3d_eligible(kind, span_max_m);

            let domain_id = format!("osd:{fid}");
            let slug = slug_map[fid].clone();
            let parent_domain_ids: Vec<String> = parents_map
                .get(fid)
                .map(|v| v.iter().map(|id| format!("osd:{id}")).collect())
                .unwrap_or_default();
            let child_domain_ids: Vec<String> = children_map
                .get(fid)
                .map(|v| v.iter().map(|id| format!("osd:{id}")).collect())
                .unwrap_or_default();

            let is_comparable = computed.metrics.downhill_run_count >= 1
                && (computed.metrics.lifts.total_count >= 1
                    || computed.metrics.linear.effective_linear_3d_m >= 500.0);

            let primary_country_iso2 = raw.countries.first().cloned();
            let domain = SkiDomain {
                id: domain_id.clone(),
                slug: slug.clone(),
                name: raw.name.clone(),
                aliases: raw.aliases.clone(),
                kind,
                parent_domain_ids: parent_domain_ids.clone(),
                child_domain_ids: child_domain_ids.clone(),
                status: raw.status,
                activities: raw.activities.clone(),
                run_convention: raw.run_convention,
                primary_country_iso2: primary_country_iso2.clone(),
                countries: raw.countries.clone(),
                regions: raw.regions.clone(),
                country_names: raw.country_names.clone(),
                region_names: raw.region_names.clone(),
                locality: raw.locality.clone(),
                centroid: GeoPoint::new(center_lon, center_lat, computed.metrics.elevation_p50_m),
                bbox: GeoBBox {
                    min_lon,
                    min_lat,
                    max_lon,
                    max_lat,
                },
                span_max_m,
                is_single_block_3d_eligible: single_block,
                viewport_hint: Some(ViewportHint {
                    bearing_deg: 0.0,
                    center_lon,
                    center_lat,
                    rotated_width_m: width_x_m,
                    rotated_height_m: depth_y_m,
                }),
                external_ids: raw.external_ids.clone(),
                updated_at: now,
            };

            let m = &computed.metrics;
            let catwalk_ratio_pct = if m.linear.effective_linear_3d_m > 1e-6 {
                100.0 * m.linear.catwalk_connector_3d_m / m.linear.effective_linear_3d_m
            } else {
                0.0
            };
            let catalog_entry = CatalogEntry {
                id: domain_id,
                slug,
                name: raw.name.clone(),
                aliases: raw.aliases.clone(),
                kind,
                parent_domain_ids,
                child_domain_ids,
                primary_country_iso2,
                countries: raw.countries.clone(),
                region_names: raw.region_names.clone(),
                locality: raw.locality.clone(),
                run_convention: raw.run_convention,
                span_max_m,
                is_single_block_3d_eligible: single_block,
                has_3d_pack: false,
                downhill_run_count: m.downhill_run_count,
                lift_count: m.lifts.total_count,
                groomed_surface_3d_ha: m.surface.groomed_surface_3d_ha,
                active_terrain_ha: m.surface.active_terrain_ha,
                effective_linear_3d_km: m.linear.effective_linear_3d_m / 1000.0,
                raw_linear_3d_km: m.linear.raw_centerline_3d_m / 1000.0,
                elevation_min_m: m.elevation_min_m,
                elevation_max_m: m.elevation_max_m,
                elevation_p50_m: m.elevation_p50_m,
                pct_above_2000m: m.pct_above_2000m,
                continuous_vertical_drop_m: m.continuous_vertical_drop.drop_m,
                slope_p90_deg: m.slopes.weighted_p90_slope_deg,
                gentle_moderate_pct: m.slopes.gentle_lt_10_pct + m.slopes.moderate_10_18_pct,
                catwalk_ratio_pct,
                north_aspect_pct: 100.0 * m.aspect.north_sector_share(),
                pct_fast_lifts: m.lifts.pct_fast_lifts,
                total_vtmh: m.lifts.total_vtmh,
                snowmaking_ratio_pct: m.linear.snowmaking_ratio_pct,
                snow_days_30cm_adjusted: None,
                snow_days_30cm_raw: None,
                snowfall_mean_cm_adjusted: None,
                era5_grid_elevation_m: None,
                hypsometry_bins: m.hypsometry_bins.clone(),
                centroid_lat: center_lat,
                centroid_lon: center_lon,
            };

            Some(NormalizedBundle {
                domain,
                metrics: computed.metrics,
                catalog_entry,
                is_comparable,
                runs: computed.runs,
                lifts: computed.lifts,
            })
        })
        .collect();

    // 7. Persist atomically into canonical SQLite warehouse
    let mut report = NormalizeReport {
        domains_processed: bundles.len(),
        domains_comparable: 0,
        runs_ingested: total_runs_loaded,
        lifts_ingested: total_lifts_loaded,
        linked_areas: 0,
        regional_passes: 0,
        sub_resorts: 0,
    };

    let tx = db.conn_mut().transaction()?;
    {
        if country_filter.is_empty() {
            tx.execute("DELETE FROM domain_runs", [])?;
            tx.execute("DELETE FROM domain_lifts", [])?;
            tx.execute("DELETE FROM domains", [])?;
        }

        let mut dom_stmt = tx.prepare(
            "INSERT INTO domains (
                id, slug, name, kind, primary_country_iso2, countries_json,
                is_alpine_comparable, span_max_m, is_single_block_3d_eligible,
                groomed_surface_3d_ha, active_terrain_ha, effective_linear_3d_km,
                elevation_p50_m, continuous_vertical_drop_m,
                domain_json, metrics_json, catalog_entry_json
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
             ON CONFLICT(id) DO UPDATE SET
                slug = excluded.slug,
                name = excluded.name,
                kind = excluded.kind,
                primary_country_iso2 = excluded.primary_country_iso2,
                countries_json = excluded.countries_json,
                is_alpine_comparable = excluded.is_alpine_comparable,
                span_max_m = excluded.span_max_m,
                is_single_block_3d_eligible = excluded.is_single_block_3d_eligible,
                groomed_surface_3d_ha = excluded.groomed_surface_3d_ha,
                active_terrain_ha = excluded.active_terrain_ha,
                effective_linear_3d_km = excluded.effective_linear_3d_km,
                elevation_p50_m = excluded.elevation_p50_m,
                continuous_vertical_drop_m = excluded.continuous_vertical_drop_m,
                domain_json = excluded.domain_json,
                metrics_json = excluded.metrics_json,
                catalog_entry_json = excluded.catalog_entry_json",
        )?;
        let mut run_stmt = tx.prepare(
            "INSERT OR REPLACE INTO domain_runs (domain_id, run_id, run_json) VALUES (?1, ?2, ?3)",
        )?;
        let mut lift_stmt = tx.prepare(
            "INSERT OR REPLACE INTO domain_lifts (domain_id, lift_id, lift_json) VALUES (?1, ?2, ?3)",
        )?;

        for b in &bundles {
            if b.is_comparable {
                report.domains_comparable += 1;
            }
            match b.domain.kind {
                DomainKind::LinkedArea => report.linked_areas += 1,
                DomainKind::RegionalPass => report.regional_passes += 1,
                DomainKind::SubResort => report.sub_resorts += 1,
                DomainKind::Standalone => {}
            }

            dom_stmt.execute(params![
                b.domain.id,
                b.domain.slug,
                b.domain.name,
                SnowlineDb::kind_to_str(b.domain.kind),
                b.domain.primary_country_iso2,
                serde_json::to_string(&b.domain.countries)?,
                i32::from(b.is_comparable),
                b.domain.span_max_m,
                i32::from(b.domain.is_single_block_3d_eligible),
                b.metrics.surface.groomed_surface_3d_ha,
                b.metrics.surface.active_terrain_ha,
                b.metrics.linear.effective_linear_3d_m / 1000.0,
                b.metrics.elevation_p50_m,
                b.metrics.continuous_vertical_drop.drop_m,
                serde_json::to_string(&b.domain)?,
                serde_json::to_string(&b.metrics)?,
                serde_json::to_string(&b.catalog_entry)?,
            ])?;

            for r in &b.runs {
                run_stmt.execute(params![b.domain.id, r.id, serde_json::to_string(r)?])?;
            }
            for l in &b.lifts {
                lift_stmt.execute(params![b.domain.id, l.id, serde_json::to_string(l)?])?;
            }
        }
    }
    tx.commit()?;

    db.upsert_source_status(&SourceStatusRow {
        source_id: "openskidata".to_string(),
        snapshot_id: if opts.snapshot_id.is_empty() {
            now.format("%Y-%m-%d").to_string()
        } else {
            opts.snapshot_id.clone()
        },
        fetched_at: now,
        item_count: report.domains_comparable as u64,
        license: "ODbL 1.0 (OSM) + Skimap.org + Mapterhorn".to_string(),
        attribution:
            "© OpenStreetMap contributors (ODbL), OpenSkiData / OpenSkiMap / Skimap.org, Mapterhorn"
                .to_string(),
        metadata: serde_json::json!({
            "domains_processed": report.domains_processed,
            "domains_comparable": report.domains_comparable,
            "runs_ingested": report.runs_ingested,
            "lifts_ingested": report.lifts_ingested,
        }),
    })?;

    Ok(report)
}
