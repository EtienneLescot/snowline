//! Unified `snowline` CLI (`REQ-PIPE-08`, `REQ-PIPE-09`).

mod serve;

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use chrono::Utc;
use clap::{ArgAction, Parser, Subcommand};
use schemars::schema_for;
use snowline_core::standards::scoring::{ScoringConfig, ScoringPreset, rank_catalog};
use snowline_core::{CatalogEntry, DomainProfile};
use snowline_export::builder::{
    build_domain_3d_pack, export_viewer_catalog, select_era5_probe_targets,
};
use snowline_export::{Domain3DPackManifest, Domain3DVectors};
use snowline_ingest::era5::{Era5SnowClient, OPEN_METEO_ATTRIBUTION};
use snowline_ingest::openskidata::OpenSkiDataConnector;
use snowline_ingest::terrarium::{TERRARIUM_ATTRIBUTION, TerrariumDemClient};
use snowline_ingest::wikidata::{WIKIDATA_ATTRIBUTION, WikidataClient};
use snowline_ingest::{IngestState, SourceConnector};
use snowline_normalize::db::{SnowlineDb, SourceStatusRow};
use snowline_normalize::pipeline::{NormalizeOptions, normalize_openskidata_gpkg};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

#[derive(Debug, Parser)]
#[command(
    name = "snowline",
    version,
    about = "Snowline: global ski domain geospatial standards, 3D exporter, local server, and MCP"
)]
struct Cli {
    /// Root data directory (raw, cache, canonical, exports).
    #[arg(long, global = true, default_value = "data")]
    data_dir: PathBuf,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Export versioned JSON Schemas for SDD contracts into `schemas/`.
    ExportSchemas {
        #[arg(long, default_value = "schemas")]
        out: PathBuf,
    },
    /// Ingest raw data from a configured Tier 1 source connector (`openskidata`, `wikidata`, `open-meteo-era5`).
    Ingest {
        #[arg(long)]
        source: String,
        /// Optional comma-separated domain slugs/queries (for `open-meteo-era5` or `wikidata`).
        #[arg(long)]
        domains: Option<String>,
        /// Maximum number of top domains (by groomed surface) to enrich when `--domains` is omitted.
        #[arg(long, default_value_t = 30)]
        limit: usize,
    },
    /// Normalize raw OpenSkiData GeoPackage into the canonical SQLite warehouse (`data/canonical/snowline.db`).
    Normalize {
        /// Normalize all countries globally.
        #[arg(long)]
        all: bool,
        /// Optional comma-separated ISO-2 country filter (e.g., `FR,CH,AT,US,CA,JP`).
        #[arg(long)]
        country: Option<String>,
    },
    /// Export the global `catalog.json` + `presets.json` + `sources.json` for viewers.
    ExportCatalog {
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// Export `Domain3DPack v1` bundles for selected domain slugs/names or global batch filters.
    #[command(name = "export-3d")]
    Export3d {
        /// Comma-separated slugs or names (e.g., `les-trois-vallees-fr,zermatt-breuil-cervinia-ch`).
        #[arg(long)]
        domains: Option<String>,
        /// Export all single-block 3D eligible domains (`is_single_block_3d_eligible = true`).
        #[arg(long, default_value_t = false)]
        all: bool,
        /// Export single-block 3D eligible domains with at least `<N>` downhill runs (e.g., `50`).
        #[arg(long)]
        min_runs: Option<u32>,
        /// Maximum concurrent domain exports / AWS Terrarium DEM fetches.
        #[arg(long, default_value_t = 12)]
        concurrency: usize,
        /// Skip slugs whose `manifest.json` already exists with a valid non-zero `origin_lat` (override with `--force`).
        #[arg(
            long,
            default_value_t = true,
            num_args = 0..=1,
            default_missing_value = "true",
            action = ArgAction::Set
        )]
        skip_existing: bool,
        /// Force re-export even if a valid `manifest.json` already exists (overrides `--skip-existing`).
        #[arg(long, default_value_t = false)]
        force: bool,
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// Compare 2 to 6 domains side-by-side in the terminal.
    Compare {
        domains: Vec<String>,
        #[arg(long, default_value = "table")]
        format: String,
    },
    /// Rank alpine domains using an official preset.
    Rank {
        #[arg(long, default_value = "balanced_explorer")]
        preset: String,
        #[arg(long)]
        country: Option<String>,
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// Launch local hybrid HTTP server serving the viewer + on-demand 3D pack generation.
    Serve {
        #[arg(long, default_value = "127.0.0.1:4173")]
        bind: String,
        #[arg(long, default_value_t = true)]
        auto_export_3d: bool,
        #[arg(long, default_value = "apps/viewer/dist")]
        viewer_dist: PathBuf,
    },
    /// Launch the AI-First MCP server (`stdio` or `http`, Milestone M3).
    Mcp {
        #[arg(long, default_value = "stdio")]
        transport: String,
        #[arg(long, default_value = "127.0.0.1:8787")]
        bind: String,
        #[arg(long, default_value = "http://127.0.0.1:4173")]
        viewer_url: String,
        #[arg(long, default_value_t = false)]
        strict_read_only: bool,
    },
}

fn export_schemas(out_dir: &Path) -> Result<()> {
    fs::create_dir_all(out_dir)?;
    let files = [
        (
            "canonical-v1.schema.json",
            serde_json::to_string_pretty(&schema_for!(DomainProfile))?,
        ),
        (
            "catalog-v1.schema.json",
            serde_json::to_string_pretty(&schema_for!(Vec<CatalogEntry>))?,
        ),
        (
            "domain3dpack-v1.schema.json",
            serde_json::to_string_pretty(&schema_for!(Domain3DPackManifest))?,
        ),
        (
            "domain3dvectors-v1.schema.json",
            serde_json::to_string_pretty(&schema_for!(Domain3DVectors))?,
        ),
    ];
    for (name, content) in files {
        let path = out_dir.join(name);
        fs::write(&path, format!("{content}\n"))?;
        println!("wrote {}", path.display());
    }
    Ok(())
}

fn db_path(data_dir: &Path) -> PathBuf {
    data_dir.join("canonical").join("snowline.db")
}

fn parse_preset(s: &str) -> Result<ScoringPreset> {
    match s.to_lowercase().as_str() {
        "balanced_explorer" | "balanced" => Ok(ScoringPreset::BalancedExplorer),
        "vertical_and_steep" | "vertical" => Ok(ScoringPreset::VerticalAndSteep),
        "snow_sure" | "snow" => Ok(ScoringPreset::SnowSure),
        "mega_domain" | "mega" => Ok(ScoringPreset::MegaDomain),
        "family_cruiser" | "family" => Ok(ScoringPreset::FamilyCruiser),
        _ => anyhow::bail!("Unknown preset '{s}'"),
    }
}

/// Checks whether `packs/<slug>` already contains a complete v1.2+ `Domain3DPack`
/// (`manifest.json`, `heightmap.bin`, `vectors.json`) with a valid non-zero `origin_lat`.
fn has_valid_existing_pack(packs_root: &Path, slug: &str) -> bool {
    let pack_dir = packs_root.join(slug);
    let manifest_path = pack_dir.join("manifest.json");
    if !manifest_path.is_file()
        || !pack_dir.join("heightmap.bin").is_file()
        || !pack_dir.join("vectors.json").is_file()
    {
        return false;
    }
    let Ok(bytes) = fs::read(&manifest_path) else {
        return false;
    };
    let Ok(manifest) = serde_json::from_slice::<Domain3DPackManifest>(&bytes) else {
        return false;
    };
    manifest.origin_lat.is_finite()
        && manifest.origin_lon.is_finite()
        && manifest.origin_lat.abs() > 1e-6
}

fn count_existing_packs(packs_root: &Path) -> u64 {
    let Ok(rd) = fs::read_dir(packs_root) else {
        return 0;
    };
    rd.filter_map(|e| e.ok())
        .filter(|e| e.path().join("manifest.json").is_file())
        .count() as u64
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_writer(std::io::stderr)
        .init();

    let cli = Cli::parse();
    let raw_dir = cli.data_dir.join("raw");
    let cache_dir = cli.data_dir.join("cache");
    let db_file = db_path(&cli.data_dir);
    let viewer_dir = cli.data_dir.join("exports").join("viewer");

    match cli.command {
        Commands::ExportSchemas { out } => export_schemas(&out)?,

        Commands::Ingest {
            source,
            domains,
            limit,
        } => match source.as_str() {
            "openskidata" => {
                let conn = OpenSkiDataConnector::new(&raw_dir)?;
                let existing = OpenSkiDataConnector::find_latest_local_gpkg(&raw_dir);
                let state = IngestState {
                    last_snapshot_id: existing.map(|(s, _)| s),
                    last_fetched_at: None,
                };
                let plan = conn.check_updates(&state).await?;
                println!(
                    "OpenSkiData check: snapshot={} needs_download={} ({})",
                    plan.snapshot_id, plan.needs_download, plan.reason
                );
                let artifacts = conn.fetch(&plan, &raw_dir).await?;
                for a in artifacts {
                    println!(
                        "Artifact ready: {} (sha256={}...)",
                        a.local_path.display(),
                        &a.sha256[..12]
                    );
                }
            }
            "wikidata" => {
                let db = SnowlineDb::open(&db_file)?;
                let targets = db.list_domains_with_wikidata()?;
                let selected: Vec<(String, String)> = targets.into_iter().take(limit).collect();
                let qids: Vec<String> = selected.iter().map(|(_, q)| q.clone()).collect();
                let wd = WikidataClient::new(cache_dir.join("wikidata"))?;
                let map = wd.fetch_by_qids(&qids).await?;
                let mut enriched = 0u64;
                for (dom_id, qid) in selected {
                    if let Some(rec) = map.get(&qid) {
                        let claimed = WikidataClient::to_claimed_metrics(rec);
                        db.upsert_claimed_metrics(&dom_id, &claimed)?;
                        enriched += 1;
                    }
                }
                db.upsert_source_status(&SourceStatusRow {
                    source_id: "wikidata".to_string(),
                    snapshot_id: Utc::now().format("%Y-%m-%d").to_string(),
                    fetched_at: Utc::now(),
                    item_count: enriched,
                    license: "CC0 1.0".to_string(),
                    attribution: WIKIDATA_ATTRIBUTION.to_string(),
                    metadata: serde_json::json!({ "enriched_domains": enriched }),
                })?;
                println!("Wikidata enrichment complete: {enriched} domains updated");
            }
            "open-meteo-era5" | "era5" => {
                let db = SnowlineDb::open(&db_file)?;
                let era5 = Era5SnowClient::new(cache_dir.join("era5"))?;
                let domain_queries: Vec<String> = if let Some(list) = domains {
                    list.split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect()
                } else {
                    db.list_catalog_entries()?
                        .into_iter()
                        .take(limit)
                        .map(|e| e.slug)
                        .collect()
                };

                // Collect all probes first and batch-prefetch unique 0.1° ERA5 cells in minimal HTTP calls!
                let mut targets = Vec::new();
                let mut all_coords = Vec::new();
                for q in &domain_queries {
                    let Some(profile) = db.get_domain_profile(q)? else {
                        eprintln!("WARN: domain '{q}' not found, skipping ERA5");
                        continue;
                    };
                    let (runs, _) = db.get_domain_runs_and_lifts(&profile.domain.id)?;
                    let probes =
                        select_era5_probe_targets(&profile.domain, &profile.metrics, &runs);
                    for (_, pt, _) in &probes {
                        all_coords.push((pt.lat, pt.lon));
                    }
                    targets.push((profile, probes));
                }
                let newly_fetched = era5.prefetch_points(&all_coords).await?;
                println!(
                    "ERA5 prefetch complete: {newly_fetched} new 0.1° cells fetched for {} domains",
                    targets.len()
                );

                let mut enriched = 0u64;
                for (profile, probes) in &targets {
                    let snow = era5.fetch_domain_climatology(probes).await?;
                    db.upsert_snow_climatology(&profile.domain.id, &snow)?;
                    enriched += 1;
                    println!(
                        "ERA5 [{enriched}/{}] {} -> raw {:.0} cm ({:.0} d >=30cm, grid {:.0}m) | adj P50 {:.0} cm ({:.0} d, P50 {:.0}m, {} probes)",
                        targets.len(),
                        profile.domain.slug,
                        snow.primary_probe.season_snowfall_mean_cm,
                        snow.primary_probe.days_snow_depth_gt_30cm,
                        snow.primary_probe.era5_grid_elevation_m,
                        snow.primary_probe.adjusted_snowfall_mean_cm,
                        snow.primary_probe.adjusted_days_snow_depth_gt_30cm,
                        snow.primary_probe.target_elevation_m,
                        snow.probes.len(),
                    );
                }

                db.upsert_source_status(&SourceStatusRow {
                    source_id: "open-meteo-era5".to_string(),
                    snapshot_id: "2015-2025".to_string(),
                    fetched_at: Utc::now(),
                    item_count: enriched,
                    license: "CC BY 4.0".to_string(),
                    attribution: OPEN_METEO_ATTRIBUTION.to_string(),
                    metadata: serde_json::json!({ "enriched_domains": enriched }),
                })?;
            }
            other => anyhow::bail!(
                "Unknown source '{other}'. Supported: openskidata, wikidata, open-meteo-era5"
            ),
        },

        Commands::Normalize { all, country } => {
            let (snap, gpkg_path) = OpenSkiDataConnector::find_latest_local_gpkg(&raw_dir)
                .context("No local openskidata.gpkg found. Run `snowline ingest --source openskidata` first.")?;
            let countries = if all || country.is_none() {
                Vec::new()
            } else {
                country
                    .unwrap_or_default()
                    .split(',')
                    .map(|s| s.trim().to_uppercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            };
            let t0 = Instant::now();
            let mut db = SnowlineDb::open(&db_file)?;
            let report = normalize_openskidata_gpkg(
                &gpkg_path,
                &mut db,
                &NormalizeOptions {
                    countries,
                    snapshot_id: snap,
                },
            )?;
            println!(
                "Normalized in {:.2}s: {} domains ({} alpine comparable), {} runs, {} lifts | hierarchy: {} LinkedArea, {} RegionalPass, {} SubResort",
                t0.elapsed().as_secs_f64(),
                report.domains_processed,
                report.domains_comparable,
                report.runs_ingested,
                report.lifts_ingested,
                report.linked_areas,
                report.regional_passes,
                report.sub_resorts,
            );
        }

        Commands::ExportCatalog { out } => {
            let db = SnowlineDb::open_read_only(&db_file)?;
            let mut entries = db.list_catalog_entries()?;
            let out_dir = out
                .as_deref()
                .and_then(Path::parent)
                .map(Path::to_path_buf)
                .unwrap_or_else(|| viewer_dir.clone());
            let path = export_viewer_catalog(&mut entries, &out_dir)?;
            let sources = db.list_sources_status()?;
            fs::write(
                out_dir.join("sources.json"),
                serde_json::to_string_pretty(&sources)?,
            )?;
            let packs_count = entries.iter().filter(|e| e.has_3d_pack).count();
            println!(
                "Exported {} comparable alpine domains ({packs_count} with 3D packs) to {}",
                entries.len(),
                path.display()
            );
        }

        Commands::Export3d {
            domains,
            all,
            min_runs,
            concurrency,
            skip_existing,
            force,
            out,
        } => {
            if domains.is_none() && !all && min_runs.is_none() {
                anyhow::bail!(
                    "Specify at least one selector: `--domains <slug,...>`, `--all`, or `--min-runs <N>`"
                );
            }

            let db = SnowlineDb::open(&db_file)?;
            let dem = Arc::new(TerrariumDemClient::new(
                cache_dir.join("dem").join("terrarium"),
            )?);
            let packs_root = out.unwrap_or_else(|| viewer_dir.join("packs"));
            fs::create_dir_all(&packs_root)?;

            // Resolve unique ordered list of target slugs.
            let mut target_slugs: Vec<String> = Vec::new();
            let mut seen_slugs: HashSet<String> = HashSet::new();

            if let Some(ref domain_list) = domains {
                for q in domain_list
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let Some(profile) = db.get_domain_profile(q)? else {
                        eprintln!("WARN: domain '{q}' not found");
                        continue;
                    };
                    if seen_slugs.insert(profile.domain.slug.clone()) {
                        target_slugs.push(profile.domain.slug);
                    }
                }
            }

            if all || min_runs.is_some() {
                let threshold = min_runs.unwrap_or(0);
                for entry in db.list_catalog_entries()? {
                    if !entry.is_single_block_3d_eligible {
                        continue;
                    }
                    if entry.downhill_run_count < threshold {
                        continue;
                    }
                    if seen_slugs.insert(entry.slug.clone()) {
                        target_slugs.push(entry.slug);
                    }
                }
            }

            let effective_skip = skip_existing && !force;
            let mut skipped = 0usize;
            let mut to_export: Vec<String> = Vec::with_capacity(target_slugs.len());
            for slug in target_slugs {
                if effective_skip && has_valid_existing_pack(&packs_root, &slug) {
                    skipped += 1;
                } else {
                    to_export.push(slug);
                }
            }

            let total_to_export = to_export.len();
            let max_conc = concurrency.max(1);
            println!(
                "Export-3D plan: {} to export, {} skipped (existing valid packs), concurrency={}",
                total_to_export, skipped, max_conc
            );

            let batch_t0 = Instant::now();
            let sem = Arc::new(Semaphore::new(max_conc));
            let completed_counter = Arc::new(AtomicUsize::new(0));
            let mut join_set: JoinSet<Result<String, (String, String)>> = JoinSet::new();

            for slug in to_export {
                let permit = sem
                    .clone()
                    .acquire_owned()
                    .await
                    .context("export-3d semaphore closed unexpectedly")?;

                let Some(profile) = db.get_domain_profile(&slug)? else {
                    eprintln!("WARN: domain '{slug}' disappeared from DB, skipping");
                    drop(permit);
                    continue;
                };
                let (runs, lifts) = db.get_domain_runs_and_lifts(&profile.domain.id)?;

                let dem_ref = Arc::clone(&dem);
                let root_ref = packs_root.clone();
                let counter_ref = Arc::clone(&completed_counter);

                join_set.spawn(async move {
                    let _permit = permit;
                    let t0 = Instant::now();
                    let domain_slug = profile.domain.slug.clone();

                    // Retry transiently (e.g. concurrent shared Terrarium DEM tile write on Windows or brief S3 hiccup).
                    let mut last_err = String::new();
                    for attempt in 1..=4u32 {
                        match build_domain_3d_pack(
                            &profile.domain,
                            &profile.metrics,
                            &runs,
                            &lifts,
                            &dem_ref,
                            &root_ref,
                        )
                        .await
                        {
                            Ok((pack_dir, manifest)) => {
                                let done = counter_ref.fetch_add(1, Ordering::Relaxed) + 1;
                                println!(
                                    "3D Pack [{done}/{total_to_export}] {} ({:.1}x{:.1} km, {}) -> {} in {:.2}s (median DEM delta {:.1} m)",
                                    manifest.slug,
                                    manifest.bounds_m.width_x_m / 1000.0,
                                    manifest.bounds_m.depth_z_m / 1000.0,
                                    manifest.heightmap.dem_source,
                                    pack_dir.display(),
                                    t0.elapsed().as_secs_f64(),
                                    manifest.dem_reconciliation_median_delta_m,
                                );
                                return Ok(manifest.slug);
                            }
                            Err(err) => {
                                last_err = err.to_string();
                                if attempt < 4 {
                                    let backoff_ms = 200 * u64::from(attempt) * u64::from(attempt);
                                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                                }
                            }
                        }
                    }

                    let done = counter_ref.fetch_add(1, Ordering::Relaxed) + 1;
                    eprintln!(
                        "ERROR [{done}/{total_to_export}] failed to export '{domain_slug}': {last_err}"
                    );
                    Err((domain_slug, last_err))
                });
            }

            let mut exported = 0u64;
            let mut failed = 0u64;
            while let Some(res) = join_set.join_next().await {
                match res {
                    Ok(Ok(_slug)) => exported += 1,
                    Ok(Err(_)) => failed += 1,
                    Err(join_err) => {
                        failed += 1;
                        eprintln!("ERROR: export-3d worker task panicked: {join_err}");
                    }
                }
            }

            let total_packs_on_disk = count_existing_packs(&packs_root);
            println!(
                "Export-3D complete in {:.2}s: exported={}, skipped={}, failed={}, total_packs_on_disk={}",
                batch_t0.elapsed().as_secs_f64(),
                exported,
                skipped,
                failed,
                total_packs_on_disk,
            );

            db.upsert_source_status(&SourceStatusRow {
                source_id: "aws-terrarium-dem".to_string(),
                snapshot_id: Utc::now().format("%Y-%m-%d").to_string(),
                fetched_at: Utc::now(),
                item_count: total_packs_on_disk,
                license: "AWS Open Data (various open DEM licenses)".to_string(),
                attribution: TERRARIUM_ATTRIBUTION.to_string(),
                metadata: serde_json::json!({
                    "exported_packs": total_packs_on_disk,
                    "newly_exported": exported,
                    "skipped_existing": skipped,
                    "failed": failed
                }),
            })?;

            if failed > 0 {
                anyhow::bail!("export-3d completed with {failed} failed domain(s)");
            }
        }

        Commands::Compare { domains, format } => {
            let db = SnowlineDb::open_read_only(&db_file)?;
            let mut profiles = Vec::new();
            for q in &domains {
                if let Some(p) = db.get_domain_profile(q)? {
                    profiles.push(p);
                } else {
                    eprintln!("WARN: domain '{q}' not found");
                }
            }
            if format == "json" {
                println!("{}", serde_json::to_string_pretty(&profiles)?);
            } else {
                println!(
                    "{:<34} | {:>9} | {:>9} | {:>8} | {:>9} | {:>9} | {:>6} | {:>6}",
                    "Domain",
                    "Surf 3D",
                    "Active",
                    "Lin 3D",
                    "Cont Drop",
                    "Elev P50",
                    "P90°",
                    "Snow d"
                );
                println!("{}", "-".repeat(110));
                for p in &profiles {
                    let m = &p.metrics;
                    let snow_str = m
                        .snow
                        .as_ref()
                        .map(|s| {
                            format!("{:.0}d", s.primary_probe.adjusted_days_snow_depth_gt_30cm)
                        })
                        .unwrap_or_else(|| "—".to_string());
                    println!(
                        "{:<34} | {:>6.0} ha | {:>6.0} ha | {:>5.1} km | {:>7.0} m | {:>7.0} m | {:>5.1}° | {:>6}",
                        p.domain.name.chars().take(34).collect::<String>(),
                        m.surface.groomed_surface_3d_ha,
                        m.surface.active_terrain_ha,
                        m.linear.effective_linear_3d_m / 1000.0,
                        m.continuous_vertical_drop.drop_m,
                        m.elevation_p50_m,
                        m.slopes.weighted_p90_slope_deg,
                        snow_str,
                    );
                }
            }
        }

        Commands::Rank {
            preset,
            country,
            limit,
        } => {
            let db = SnowlineDb::open_read_only(&db_file)?;
            let mut entries = db.list_catalog_entries()?;
            if let Some(cc) = country {
                let wanted: Vec<String> = cc
                    .split(',')
                    .map(|s| s.trim().to_uppercase())
                    .filter(|s| !s.is_empty())
                    .collect();
                entries.retain(|e| e.countries.iter().any(|c| wanted.contains(c)));
            }
            let mut cfg = ScoringConfig::from_preset(parse_preset(&preset)?);
            cfg.min_completeness_pct = 50.0;
            let ranked = rank_catalog(&entries, &cfg);
            println!(
                "{:>3} | {:>6} | {:>5} | {:<36} | {:>9} | {:>8} | {:>8}",
                "#", "Score", "Comp%", "Domain", "Surf 3D", "Lin 3D", "Drop DAG"
            );
            println!("{}", "-".repeat(94));
            let by_id: std::collections::HashMap<_, _> =
                entries.iter().map(|e| (e.id.as_str(), e)).collect();
            for r in ranked.into_iter().take(limit) {
                if let Some(e) = by_id.get(r.domain_id.as_str()) {
                    println!(
                        "{:>3} | {:>6.2} | {:>4.0}% | {:<36} | {:>6.0} ha | {:>5.1} km | {:>6.0} m",
                        r.rank,
                        r.score,
                        r.data_completeness_pct,
                        r.name.chars().take(36).collect::<String>(),
                        e.groomed_surface_3d_ha,
                        e.effective_linear_3d_km,
                        e.continuous_vertical_drop_m,
                    );
                }
            }
        }

        Commands::Serve {
            bind,
            auto_export_3d,
            viewer_dist,
        } => {
            serve::run_server(
                &bind,
                db_file,
                viewer_dir,
                cache_dir.join("dem").join("terrarium"),
                viewer_dist,
                auto_export_3d,
            )
            .await?;
        }

        Commands::Mcp {
            transport,
            bind,
            viewer_url,
            strict_read_only,
        } => {
            let mcp_cfg = snowline_mcp::McpServerConfig {
                db_path: db_file,
                viewer_exports_dir: viewer_dir,
                dem_cache_dir: cache_dir.join("dem").join("terrarium"),
                viewer_base_url: viewer_url,
                strict_read_only,
            };
            match transport.as_str() {
                "stdio" => snowline_mcp::serve_stdio(mcp_cfg).await?,
                "http" => snowline_mcp::serve_streamable_http(mcp_cfg, &bind).await?,
                other => anyhow::bail!("Unknown MCP transport '{other}' (use 'stdio' or 'http')"),
            }
        }
    }

    Ok(())
}
