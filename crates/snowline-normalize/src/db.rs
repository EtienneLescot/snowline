//! Canonical SQLite warehouse (`data/canonical/snowline.db`, WAL mode).
//! Shared read/write layer for `snowline-normalize`, `snowline-cli`, `snowline serve`, and `snowline-mcp`.

use std::fs;
use std::path::Path;

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use snowline_core::{
    CatalogEntry, ClaimedMetrics, ComputedDomainMetrics, DomainKind, DomainProfile, SkiDomain,
    SkiLift, SkiRun, SnowClimatology,
};

use crate::NormalizeError;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceStatusRow {
    pub source_id: String,
    pub snapshot_id: String,
    pub fetched_at: DateTime<Utc>,
    pub item_count: u64,
    pub license: String,
    pub attribution: String,
    pub metadata: serde_json::Value,
}

pub struct SnowlineDb {
    conn: Connection,
}

impl SnowlineDb {
    pub fn open(path: &Path) -> Result<Self, NormalizeError> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let db = Self { conn };
        db.init_schema()?;
        Ok(db)
    }

    pub fn open_read_only(path: &Path) -> Result<Self, NormalizeError> {
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        Ok(Self { conn })
    }

    fn init_schema(&self) -> Result<(), NormalizeError> {
        self.conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS sources_status (
                source_id TEXT PRIMARY KEY,
                snapshot_id TEXT NOT NULL,
                fetched_at TEXT NOT NULL,
                item_count INTEGER NOT NULL,
                license TEXT NOT NULL,
                attribution TEXT NOT NULL,
                metadata_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS domains (
                id TEXT PRIMARY KEY,
                slug TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                primary_country_iso2 TEXT,
                countries_json TEXT NOT NULL,
                is_alpine_comparable INTEGER NOT NULL,
                span_max_m REAL NOT NULL,
                is_single_block_3d_eligible INTEGER NOT NULL,
                groomed_surface_3d_ha REAL NOT NULL,
                active_terrain_ha REAL NOT NULL,
                effective_linear_3d_km REAL NOT NULL,
                elevation_p50_m REAL NOT NULL,
                continuous_vertical_drop_m REAL NOT NULL,
                domain_json TEXT NOT NULL,
                metrics_json TEXT NOT NULL,
                catalog_entry_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_domains_slug ON domains(slug);
            CREATE INDEX IF NOT EXISTS idx_domains_country ON domains(primary_country_iso2);
            CREATE INDEX IF NOT EXISTS idx_domains_surface ON domains(groomed_surface_3d_ha DESC);
            CREATE INDEX IF NOT EXISTS idx_domains_name ON domains(name);

            CREATE TABLE IF NOT EXISTS domain_runs (
                domain_id TEXT NOT NULL,
                run_id TEXT NOT NULL,
                run_json TEXT NOT NULL,
                PRIMARY KEY (domain_id, run_id)
            );
            CREATE INDEX IF NOT EXISTS idx_domain_runs_domain ON domain_runs(domain_id);

            CREATE TABLE IF NOT EXISTS domain_lifts (
                domain_id TEXT NOT NULL,
                lift_id TEXT NOT NULL,
                lift_json TEXT NOT NULL,
                PRIMARY KEY (domain_id, lift_id)
            );
            CREATE INDEX IF NOT EXISTS idx_domain_lifts_domain ON domain_lifts(domain_id);

            CREATE TABLE IF NOT EXISTS snow_climatology (
                domain_id TEXT PRIMARY KEY,
                snow_json TEXT NOT NULL,
                observed_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS claimed_metrics (
                domain_id TEXT PRIMARY KEY,
                claimed_json TEXT NOT NULL,
                observed_at TEXT NOT NULL
            );
            ",
        )?;
        Ok(())
    }

    pub fn conn_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }

    pub fn upsert_source_status(&self, row: &SourceStatusRow) -> Result<(), NormalizeError> {
        self.conn.execute(
            "INSERT INTO sources_status (source_id, snapshot_id, fetched_at, item_count, license, attribution, metadata_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(source_id) DO UPDATE SET
                snapshot_id = excluded.snapshot_id,
                fetched_at = excluded.fetched_at,
                item_count = excluded.item_count,
                license = excluded.license,
                attribution = excluded.attribution,
                metadata_json = excluded.metadata_json",
            params![
                row.source_id,
                row.snapshot_id,
                row.fetched_at.to_rfc3339(),
                row.item_count as i64,
                row.license,
                row.attribution,
                serde_json::to_string(&row.metadata)?,
            ],
        )?;
        Ok(())
    }

    pub fn list_sources_status(&self) -> Result<Vec<SourceStatusRow>, NormalizeError> {
        let mut stmt = self.conn.prepare(
            "SELECT source_id, snapshot_id, fetched_at, item_count, license, attribution, metadata_json
             FROM sources_status ORDER BY source_id ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                let ts_str: String = r.get(2)?;
                let meta_str: String = r.get(6)?;
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    ts_str,
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    meta_str,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let mut out = Vec::with_capacity(rows.len());
        for (source_id, snapshot_id, ts_str, count, license, attribution, meta_str) in rows {
            let fetched_at = DateTime::parse_from_rfc3339(&ts_str)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now());
            let metadata = serde_json::from_str(&meta_str).unwrap_or(serde_json::Value::Null);
            out.push(SourceStatusRow {
                source_id,
                snapshot_id,
                fetched_at,
                item_count: count.max(0) as u64,
                license,
                attribution,
                metadata,
            });
        }
        Ok(out)
    }

    /// Lists all alpine-comparable catalog entries merged with any enriched snow climatology.
    /// Backfills `centroid_lat`/`centroid_lon` from `domains.domain_json` for pre-v1.2 rows (`REQ-GEO-00`).
    pub fn list_catalog_entries(&self) -> Result<Vec<CatalogEntry>, NormalizeError> {
        let mut stmt = self.conn.prepare(
            "SELECT
                 d.catalog_entry_json,
                 s.snow_json,
                 json_extract(d.domain_json, '$.centroid.lat'),
                 json_extract(d.domain_json, '$.centroid.lon')
             FROM domains d
             LEFT JOIN snow_climatology s ON s.domain_id = d.id
             WHERE d.is_alpine_comparable = 1
             ORDER BY d.groomed_surface_3d_ha DESC, d.slug ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let mut out = Vec::with_capacity(rows.len());
        for (cat_json, snow_json, dom_lat, dom_lon) in rows {
            let mut entry: CatalogEntry = serde_json::from_str(&cat_json)?;
            if entry.centroid_lat.abs() <= 1e-12
                && entry.centroid_lon.abs() <= 1e-12
                && let (Some(lat), Some(lon)) = (dom_lat, dom_lon)
                && lat.is_finite()
                && lon.is_finite()
            {
                entry.centroid_lat = lat;
                entry.centroid_lon = lon;
            }
            if let Some(sj) = snow_json
                && let Ok(snow) = serde_json::from_str::<SnowClimatology>(&sj)
            {
                entry.snow_days_30cm_adjusted =
                    Some(snow.primary_probe.adjusted_days_snow_depth_gt_30cm);
                entry.snow_days_30cm_raw = Some(snow.primary_probe.days_snow_depth_gt_30cm);
                entry.snowfall_mean_cm_adjusted =
                    Some(snow.primary_probe.adjusted_snowfall_mean_cm);
                entry.era5_grid_elevation_m = Some(snow.primary_probe.era5_grid_elevation_m);
            }
            out.push(entry);
        }
        Ok(out)
    }

    /// Resolves a domain by exact ID, exact slug, case-insensitive name, or substring fallback.
    pub fn resolve_domain_id(&self, query: &str) -> Result<Option<String>, NormalizeError> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        // 1. Exact id or slug
        if let Some(id) = self
            .conn
            .query_row(
                "SELECT id FROM domains WHERE id = ?1 OR lower(slug) = lower(?1) LIMIT 1",
                params![trimmed],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(Some(id));
        }
        // 2. Exact name (prefer largest groomed surface)
        if let Some(id) = self
            .conn
            .query_row(
                "SELECT id FROM domains WHERE lower(name) = lower(?1) ORDER BY groomed_surface_3d_ha DESC LIMIT 1",
                params![trimmed],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(Some(id));
        }
        // 3. Substring match on slug or name (prefer largest groomed surface)
        let like = format!("%{}%", trimmed.to_lowercase());
        let id = self
            .conn
            .query_row(
                "SELECT id FROM domains WHERE lower(slug) LIKE ?1 OR lower(name) LIKE ?1 ORDER BY groomed_surface_3d_ha DESC LIMIT 1",
                params![like],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Ok(id)
    }

    pub fn get_domain_profile(
        &self,
        id_or_slug: &str,
    ) -> Result<Option<DomainProfile>, NormalizeError> {
        let Some(domain_id) = self.resolve_domain_id(id_or_slug)? else {
            return Ok(None);
        };
        let row: Option<(String, String, Option<String>, Option<String>)> = self
            .conn
            .query_row(
                "SELECT d.domain_json, d.metrics_json, s.snow_json, c.claimed_json
                 FROM domains d
                 LEFT JOIN snow_climatology s ON s.domain_id = d.id
                 LEFT JOIN claimed_metrics c ON c.domain_id = d.id
                 WHERE d.id = ?1",
                params![domain_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;

        let Some((domain_json, metrics_json, snow_json, claimed_json)) = row else {
            return Ok(None);
        };

        let domain: SkiDomain = serde_json::from_str(&domain_json)?;
        let mut metrics: ComputedDomainMetrics = serde_json::from_str(&metrics_json)?;
        if let Some(sj) = snow_json
            && let Ok(snow) = serde_json::from_str::<SnowClimatology>(&sj)
        {
            metrics.snow = Some(snow);
        }
        if let Some(cj) = claimed_json
            && let Ok(claimed) = serde_json::from_str::<ClaimedMetrics>(&cj)
        {
            metrics.claimed = Some(claimed);
        }

        let sources = self.list_sources_status().unwrap_or_default();
        let attributions: Vec<String> = if sources.is_empty() {
            vec![
                "© OpenStreetMap contributors (ODbL)".to_string(),
                "OpenSkiData / OpenSkiMap / Skimap.org".to_string(),
            ]
        } else {
            sources.into_iter().map(|s| s.attribution).collect()
        };

        Ok(Some(DomainProfile {
            schema_version: snowline_core::CANONICAL_SCHEMA_VERSION.to_string(),
            domain,
            metrics,
            attributions,
        }))
    }

    pub fn get_domain_runs_and_lifts(
        &self,
        domain_id: &str,
    ) -> Result<(Vec<SkiRun>, Vec<SkiLift>), NormalizeError> {
        let mut r_stmt = self
            .conn
            .prepare("SELECT run_json FROM domain_runs WHERE domain_id = ?1")?;
        let runs_raw = r_stmt
            .query_map(params![domain_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut runs = Vec::with_capacity(runs_raw.len());
        for s in runs_raw {
            runs.push(serde_json::from_str(&s)?);
        }

        let mut l_stmt = self
            .conn
            .prepare("SELECT lift_json FROM domain_lifts WHERE domain_id = ?1")?;
        let lifts_raw = l_stmt
            .query_map(params![domain_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut lifts = Vec::with_capacity(lifts_raw.len());
        for s in lifts_raw {
            lifts.push(serde_json::from_str(&s)?);
        }

        Ok((runs, lifts))
    }

    pub fn upsert_snow_climatology(
        &self,
        domain_id: &str,
        snow: &SnowClimatology,
    ) -> Result<(), NormalizeError> {
        self.conn.execute(
            "INSERT INTO snow_climatology (domain_id, snow_json, observed_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(domain_id) DO UPDATE SET
                snow_json = excluded.snow_json,
                observed_at = excluded.observed_at",
            params![
                domain_id,
                serde_json::to_string(snow)?,
                snow.observed_at.to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn upsert_claimed_metrics(
        &self,
        domain_id: &str,
        claimed: &ClaimedMetrics,
    ) -> Result<(), NormalizeError> {
        self.conn.execute(
            "INSERT INTO claimed_metrics (domain_id, claimed_json, observed_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(domain_id) DO UPDATE SET
                claimed_json = excluded.claimed_json,
                observed_at = excluded.observed_at",
            params![
                domain_id,
                serde_json::to_string(claimed)?,
                Utc::now().to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn count_domains(&self) -> Result<(u64, u64), NormalizeError> {
        let total: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM domains", [], |r| r.get(0))?;
        let comparable: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM domains WHERE is_alpine_comparable = 1",
            [],
            |r| r.get(0),
        )?;
        Ok((total.max(0) as u64, comparable.max(0) as u64))
    }

    pub fn list_domains_with_wikidata(&self) -> Result<Vec<(String, String)>, NormalizeError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, domain_json FROM domains WHERE is_alpine_comparable = 1 ORDER BY groomed_surface_3d_ha DESC",
        )?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut out = Vec::new();
        for (id, dj) in rows {
            if let Ok(dom) = serde_json::from_str::<SkiDomain>(&dj)
                && let Some(qid) = dom.external_ids.wikidata_id
            {
                out.push((id, qid));
            }
        }
        Ok(out)
    }

    pub fn kind_to_str(kind: DomainKind) -> &'static str {
        match kind {
            DomainKind::Standalone => "standalone",
            DomainKind::SubResort => "sub_resort",
            DomainKind::LinkedArea => "linked_area",
            DomainKind::RegionalPass => "regional_pass",
        }
    }
}
