//! `snowline-mcp`: AI-First official Rust MCP server (`rmcp 3.17`, `specs/03-mcp-ai-interface.md`).
//!
//! Exposes:
//! - 8 Tools (`REQ-MCP-02`): `search_domains`, `get_domain_profile`, `compare_domains`,
//!   `rank_domains`, `audit_metric_discrepancy`, `inspect_hypsometry_and_snowline`,
//!   `list_sources_status`, `build_3d_comparison_link`
//! - 4 Resources (`REQ-MCP-04`): `snowline://methodology/standards`, `snowline://presets/scoring`,
//!   `snowline://sources/status`, and template `snowline://domain/{slug}`
//! - 3 Prompts (`REQ-MCP-05`): `head-to-head-brief`, `find-my-resort`, `audit-domain-standards`

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use rmcp::handler::server::router::prompt::PromptRouter;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    CallToolResult, ContentBlock, GetPromptResult, Implementation, ListResourceTemplatesResult,
    ListResourcesResult, PaginatedRequestParams, PromptMessage, ReadResourceRequestParams,
    ReadResourceResponse, ReadResourceResult, Resource, ResourceContents, ResourceTemplate, Role,
    ServerCapabilities, ServerConfig,
};
use rmcp::service::RequestContext;
use rmcp::{
    ErrorData as McpError, RoleServer, ServerHandler, prompt, prompt_handler, prompt_router, tool,
    tool_handler, tool_router,
};
use schemars::JsonSchema;
use serde::Deserialize;
use snowline_core::standards::scoring::{
    CriterionId, NormMethod, ScoringConfig, ScoringPreset, rank_catalog,
};
use snowline_core::standards::terrain::compute_above_snowline;
use snowline_core::{ACRES_PER_HECTARE, CatalogEntry, DomainKind, FEET_PER_METER, MILES_PER_KM};
use snowline_export::builder::build_domain_3d_pack;
use snowline_ingest::terrarium::TerrariumDemClient;
use snowline_normalize::db::SnowlineDb;

pub const MCP_CONTRACT_VERSION: &str = "mcp-v1";
pub const CANONICAL_TARGET_VERSION: &str = snowline_core::CANONICAL_SCHEMA_VERSION;

const METHODOLOGY_STANDARDS_MD: &str = r#"# Snowline Measurement Standards (`canonical-v1`)

1. **`Snowline-Surf v1` (Universal Surface Standard)**
   - **Groomed 3D Surface (`groomed_surface_3d_ha`)**: union of all groomed alpine runs on a 5 m × 5 m local ENU grid (zero double counting at intersections) with 3D slope surface correction `A_3D = A_2D / cos(theta)`. Uses OSM `area=yes` polygons (`Measured`) or `piste:width` (`Measured`), falling back to `width_model_v1` (`Estimated`: green/blue 30 m, red 25 m, black 20 m, catwalk 6 m).
   - **Active Skiable Terrain (`active_terrain_ha`)**: 150 m topographic buffer around runs on a 10 m ENU grid filtered to skiable slopes `[4°, 55°]` (`Estimated`), directly comparable across Europe, North America (skiable acres), and Japan.
   - **Domain Footprint (`domain_footprint_km2`)**: convex infrastructure envelope.

2. **`Snowline-Lin v1` (Effective Linear 3D Standard)**
   - Resamples runs into 25 m micro-segments indexed in an R-tree. Overlapping parallel segments from distinct runs (`dist_2d < 15 m`, `|dz| < 15 m`, angle `<= 25°`) receive weight `1/m`, strictly eliminating double-counting on shared trunks while preserving distinct branches.
   - Isolates flat catwalk connectors (`< 3.5°` over `>= 150 m`) and ungroomed freeride/ski-routes cleanly.

3. **Continuous Vertical Drop (DAG) & Hypsometry**
   - Elevation-ordered directed acyclic graph over run vertices (35 m transfer tolerance) finding the longest continuous vertical descent without a lift.
   - 200 m elevation hypsometry bins (`P10/P50/P90`, `% > 2000 m`), snowline survival simulation, and 8-sector cardinal aspect rose.

4. **Objective Slopes & Lift Fleet (VTMH)**
   - 50 m sliding-window slopes (`slope_mean_deg`, `slope_p90_deg`, `slope_max_50m_deg`) across 5 universal buckets (`<10°`, `10-18°`, `18-26°`, `26-35°`, `>35°`).
   - Vertical Transport Meters per Hour (`VTMH = sum(capacity_pph * vertical_rise_m)`).

5. **ERA5-Land 10-Winter Snow Climatology (Dual Raw + P50-Adjusted)**
   - Open-Meteo ECMWF ERA5-Land (`~11 km` resolution, natural snow only — no snowmaking). Always exposes raw values + grid elevation bias alongside adiabatic lapse-rate (`-0.65 °C/100 m`) P50-adjusted estimates (`Estimated`).
"#;

#[derive(Debug, thiserror::Error)]
pub enum SnowlineMcpError {
    #[error("MCP transport error: {0}")]
    Transport(String),
}

/// Runtime configuration for `SnowlineMcpServer`.
#[derive(Debug, Clone)]
pub struct McpServerConfig {
    pub db_path: PathBuf,
    pub viewer_exports_dir: PathBuf,
    pub dem_cache_dir: PathBuf,
    pub viewer_base_url: String,
    /// When `true`, forbids `build_3d_comparison_link` from generating missing packs on disk.
    pub strict_read_only: bool,
}

#[derive(Clone)]
pub struct SnowlineMcpServer {
    cfg: Arc<McpServerConfig>,
    #[allow(dead_code)]
    tool_router: ToolRouter<Self>,
    #[allow(dead_code)]
    prompt_router: PromptRouter<Self>,
}

// ---------- Tool Parameter Schemas ----------

#[derive(Debug, Deserialize, JsonSchema)]
pub struct SearchDomainsParams {
    pub query: Option<String>,
    pub countries: Option<Vec<String>>,
    /// `"standalone_and_linked"` (default) | `"sub_resorts"` | `"regional_passes"` | `"all"`
    pub hierarchy_scope: Option<String>,
    pub min_groomed_surface_ha: Option<f64>,
    pub min_effective_linear_km: Option<f64>,
    pub min_elevation_max_m: Option<f64>,
    pub min_vertical_drop_m: Option<f64>,
    pub min_days_snow_30cm: Option<f64>,
    /// `"groomed_surface_ha"` (default) | `"active_terrain_ha"` | `"effective_linear_km"` | `"vertical_drop"` | `"elevation_p50"` | `"snowfall"` | `"vtmh"` | `"name"`
    pub sort_by: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct GetDomainProfileParams {
    /// Canonical ID, slug, or display name.
    pub domain: String,
    #[serde(default = "default_true")]
    pub include_runs_summary: bool,
    #[serde(default = "default_true")]
    pub include_lifts_summary: bool,
    #[serde(default = "default_true")]
    pub include_hypsometry: bool,
    #[serde(default = "default_true")]
    pub include_snow_climatology: bool,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct CompareDomainsParams {
    /// 2 to 6 domain slugs, IDs, or names.
    pub domains: Vec<String>,
    pub preset: Option<ScoringPreset>,
    pub weights: Option<BTreeMap<CriterionId, f64>>,
    /// `"metric"` (default) | `"imperial"` | `"both"`
    pub unit_system: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct RankDomainsParams {
    pub countries: Option<Vec<String>>,
    pub hierarchy_scope: Option<String>,
    pub min_groomed_surface_ha: Option<f64>,
    pub preset: Option<ScoringPreset>,
    pub weights: Option<BTreeMap<CriterionId, f64>>,
    pub normalization: Option<NormMethod>,
    pub min_completeness_pct: Option<f64>,
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct AuditDomainParams {
    pub domain: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct InspectSnowlineParams {
    /// 1 to 6 domain slugs, IDs, or names.
    pub domains: Vec<String>,
    /// Rain-snow line elevation in meters (e.g., 1800 or 2200).
    pub snowline_elevation_m: f64,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct Build3dLinkParams {
    /// 1 to 4 domain slugs, IDs, or names.
    pub domains: Vec<String>,
    /// `"absolute"` (default) | `"base"`
    pub alignment: Option<String>,
    /// Global vertical exaggeration `[1.0..2.5]` (default `1.0`).
    pub vertical_exaggeration: Option<f32>,
    pub snowline_elevation_m: Option<f64>,
    /// `"difficulty"` | `"slope"` | `"linear_audit"` | `"snowmaking"`
    pub color_by: Option<String>,
    /// `"alpine_topo"` | `"aspect"` | `"hypsometry"`
    pub terrain_mode: Option<String>,
    /// If true (default), generates missing 3D packs into `data/exports/viewer/packs/` unless `--strict-read-only`.
    #[serde(default = "default_true")]
    pub ensure_packs_exported: bool,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct HeadToHeadPromptParams {
    pub domain_a: String,
    pub domain_b: String,
    pub skier_profile: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct FindMyResortPromptParams {
    pub region: Option<String>,
    pub priorities: String,
    pub snowline_risk_m: Option<f64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct AuditPromptParams {
    pub domain: String,
}

fn default_true() -> bool {
    true
}

fn internal_err(msg: impl Into<String>) -> McpError {
    McpError::internal_error(msg.into(), None)
}

fn invalid_params(msg: impl Into<String>) -> McpError {
    McpError::invalid_params(msg.into(), None)
}

fn json_tool_ok(value: &serde_json::Value) -> Result<CallToolResult, McpError> {
    let content = ContentBlock::json(value)?;
    Ok(CallToolResult::success(vec![content]))
}

fn filter_hierarchy(entry: &CatalogEntry, scope: &str) -> bool {
    match scope {
        "all" => true,
        "sub_resorts" | "subresorts_only" => entry.kind == DomainKind::SubResort,
        "regional_passes" => entry.kind == DomainKind::RegionalPass,
        "linked_only" => entry.kind == DomainKind::LinkedArea,
        _ => matches!(entry.kind, DomainKind::Standalone | DomainKind::LinkedArea),
    }
}

fn methodology_context(sources: &[snowline_normalize::db::SourceStatusRow]) -> serde_json::Value {
    serde_json::json!({
        "schema_version": CANONICAL_TARGET_VERSION,
        "mcp_contract_version": MCP_CONTRACT_VERSION,
        "standards": {
            "surface": "snowline_surf_v1 (5m 3D groomed union A/cos(theta) + 10m active terrain [4°,55°])",
            "linear": "snowline_lin_v1 (25m micro-segment R-tree deduplicated 3D length)",
            "snow": "era5_land_10y_dual_v1 (ECMWF ERA5-Land ~11km raw + lapse-rate P50-adjusted Estimate; natural snow only)"
        },
        "units": { "surface": "ha", "length": "km", "elevation": "m", "slope": "deg", "snowfall": "cm" },
        "attributions": sources.iter().map(|s| s.attribution.clone()).collect::<Vec<_>>()
    })
}

impl SnowlineMcpServer {
    #[must_use]
    pub fn new(cfg: McpServerConfig) -> Self {
        Self {
            cfg: Arc::new(cfg),
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }

    fn open_db(&self) -> Result<SnowlineDb, McpError> {
        SnowlineDb::open_read_only(&self.cfg.db_path)
            .map_err(|e| internal_err(format!("failed to open snowline.db: {e}")))
    }
}

#[tool_router]
impl SnowlineMcpServer {
    #[tool(
        description = "Search the global Snowline alpine ski domain catalog with multi-criteria filters (Snowline-Surf, Snowline-Lin, elevation, vertical drop, snow days)."
    )]
    async fn search_domains(
        &self,
        Parameters(p): Parameters<SearchDomainsParams>,
    ) -> Result<CallToolResult, McpError> {
        let db = self.open_db()?;
        let sources = db.list_sources_status().unwrap_or_default();
        let mut entries = db
            .list_catalog_entries()
            .map_err(|e| internal_err(e.to_string()))?;

        let scope = p
            .hierarchy_scope
            .as_deref()
            .unwrap_or("standalone_and_linked");
        let query_lower = p.query.as_deref().map(|q| q.trim().to_lowercase());
        let wanted_countries: Vec<String> = p
            .countries
            .unwrap_or_default()
            .into_iter()
            .map(|c| c.trim().to_uppercase())
            .collect();

        entries.retain(|e| {
            if !filter_hierarchy(e, scope) {
                return false;
            }
            if !wanted_countries.is_empty()
                && !e.countries.iter().any(|c| wanted_countries.contains(c))
            {
                return false;
            }
            if let Some(ref q) = query_lower
                && !q.is_empty()
            {
                let hay = format!(
                    "{} {} {} {} {}",
                    e.name,
                    e.slug,
                    e.aliases.join(" "),
                    e.region_names.join(" "),
                    e.locality.as_deref().unwrap_or("")
                )
                .to_lowercase();
                if !hay.contains(q) {
                    return false;
                }
            }
            if let Some(v) = p.min_groomed_surface_ha
                && e.groomed_surface_3d_ha < v
            {
                return false;
            }
            if let Some(v) = p.min_effective_linear_km
                && e.effective_linear_3d_km < v
            {
                return false;
            }
            if let Some(v) = p.min_elevation_max_m
                && e.elevation_max_m < v
            {
                return false;
            }
            if let Some(v) = p.min_vertical_drop_m
                && e.continuous_vertical_drop_m < v
            {
                return false;
            }
            if let Some(v) = p.min_days_snow_30cm
                && e.snow_days_30cm_adjusted
                    .or(e.snow_days_30cm_raw)
                    .unwrap_or(-1.0)
                    < v
            {
                return false;
            }
            true
        });

        let sort_by = p.sort_by.as_deref().unwrap_or("groomed_surface_ha");
        entries.sort_by(|a, b| match sort_by {
            "active_terrain_ha" => b.active_terrain_ha.total_cmp(&a.active_terrain_ha),
            "effective_linear_km" => b
                .effective_linear_3d_km
                .total_cmp(&a.effective_linear_3d_km),
            "vertical_drop" => b
                .continuous_vertical_drop_m
                .total_cmp(&a.continuous_vertical_drop_m),
            "elevation_p50" => b.elevation_p50_m.total_cmp(&a.elevation_p50_m),
            "snowfall" => b
                .snowfall_mean_cm_adjusted
                .unwrap_or(-1.0)
                .total_cmp(&a.snowfall_mean_cm_adjusted.unwrap_or(-1.0)),
            "vtmh" => b
                .total_vtmh
                .unwrap_or(-1.0)
                .total_cmp(&a.total_vtmh.unwrap_or(-1.0)),
            "name" => a.name.cmp(&b.name),
            _ => b.groomed_surface_3d_ha.total_cmp(&a.groomed_surface_3d_ha),
        });

        let total_matched = entries.len();
        let limit = p.limit.unwrap_or(20).clamp(1, 100) as usize;
        let items: Vec<serde_json::Value> = entries
            .into_iter()
            .take(limit)
            .map(|e| {
                serde_json::json!({
                    "id": e.id,
                    "slug": e.slug,
                    "name": e.name,
                    "kind": e.kind,
                    "countries": e.countries,
                    "groomed_surface_3d_ha": (e.groomed_surface_3d_ha * 10.0).round() / 10.0,
                    "active_terrain_ha": (e.active_terrain_ha * 10.0).round() / 10.0,
                    "effective_linear_3d_km": (e.effective_linear_3d_km * 10.0).round() / 10.0,
                    "continuous_vertical_drop_m": e.continuous_vertical_drop_m.round(),
                    "elevation_min_m": e.elevation_min_m.round(),
                    "elevation_max_m": e.elevation_max_m.round(),
                    "elevation_p50_m": e.elevation_p50_m.round(),
                    "slope_p90_deg": (e.slope_p90_deg * 10.0).round() / 10.0,
                    "snow_days_30cm_adjusted": e.snow_days_30cm_adjusted.map(|v| v.round()),
                    "is_single_block_3d_eligible": e.is_single_block_3d_eligible
                })
            })
            .collect();

        json_tool_ok(&serde_json::json!({
            "total_matched": total_matched,
            "returned": items.len(),
            "domains": items,
            "methodology_context": methodology_context(&sources)
        }))
    }

    #[tool(
        description = "Get the full scientific profile of a ski domain (Snowline-Surf, Snowline-Lin, hypsometry, aspect rose, objective slopes, lift VTMH, dual ERA5 snow climatology, hierarchy)."
    )]
    async fn get_domain_profile(
        &self,
        Parameters(p): Parameters<GetDomainProfileParams>,
    ) -> Result<CallToolResult, McpError> {
        let db = self.open_db()?;
        let sources = db.list_sources_status().unwrap_or_default();
        let Some(mut profile) = db
            .get_domain_profile(&p.domain)
            .map_err(|e| internal_err(e.to_string()))?
        else {
            return Err(invalid_params(format!("domain '{}' not found", p.domain)));
        };

        if !p.include_hypsometry {
            profile.metrics.hypsometry_bins.clear();
        }
        if !p.include_snow_climatology {
            profile.metrics.snow = None;
        }
        let mut val = serde_json::to_value(&profile).map_err(|e| internal_err(e.to_string()))?;
        if !p.include_lifts_summary
            && let Some(obj) = val.pointer_mut("/metrics").and_then(|v| v.as_object_mut())
        {
            obj.remove("lifts");
        }
        if !p.include_runs_summary
            && let Some(obj) = val.pointer_mut("/metrics").and_then(|v| v.as_object_mut())
        {
            obj.remove("slopes");
        }
        if let Some(root) = val.as_object_mut() {
            root.insert(
                "methodology_context".to_string(),
                methodology_context(&sources),
            );
        }
        json_tool_ok(&val)
    }

    #[tool(
        description = "Side-by-side head-to-head comparison of 2 to 6 ski domains on common scientific standards, weighted scores, and spatial scale ratios."
    )]
    async fn compare_domains(
        &self,
        Parameters(p): Parameters<CompareDomainsParams>,
    ) -> Result<CallToolResult, McpError> {
        if p.domains.len() < 2 || p.domains.len() > 6 {
            return Err(invalid_params(
                "compare_domains requires between 2 and 6 domains",
            ));
        }
        let db = self.open_db()?;
        let sources = db.list_sources_status().unwrap_or_default();
        let all_catalog = db
            .list_catalog_entries()
            .map_err(|e| internal_err(e.to_string()))?;
        let by_id: BTreeMap<String, &CatalogEntry> =
            all_catalog.iter().map(|e| (e.id.clone(), e)).collect();

        let mut profiles = Vec::new();
        for q in &p.domains {
            let Some(prof) = db
                .get_domain_profile(q)
                .map_err(|e| internal_err(e.to_string()))?
            else {
                return Err(invalid_params(format!("domain '{q}' not found")));
            };
            profiles.push(prof);
        }

        let mut cfg =
            ScoringConfig::from_preset(p.preset.unwrap_or(ScoringPreset::BalancedExplorer));
        if let Some(w) = p.weights {
            cfg.weights = w;
        }
        cfg.min_completeness_pct = 0.0;
        let global_ranked = rank_catalog(&all_catalog, &cfg);
        let rank_by_id: BTreeMap<String, _> = global_ranked
            .into_iter()
            .map(|r| (r.domain_id.clone(), r))
            .collect();

        let unit_sys = p.unit_system.as_deref().unwrap_or("metric");
        let base_surf = profiles[0].metrics.surface.groomed_surface_3d_ha.max(1e-6);
        let base_foot = profiles[0].metrics.surface.domain_footprint_km2.max(1e-6);

        let mut conventions = Vec::new();
        let comparison: Vec<serde_json::Value> = profiles
            .iter()
            .map(|prof| {
                let m = &prof.metrics;
                conventions.push(prof.domain.run_convention);
                let score_info = rank_by_id.get(&prof.domain.id);
                let mut obj = serde_json::json!({
                    "slug": prof.domain.slug,
                    "name": prof.domain.name,
                    "kind": prof.domain.kind,
                    "countries": prof.domain.countries,
                    "run_convention": prof.domain.run_convention,
                    "global_score": score_info.map(|r| (r.score * 100.0).round() / 100.0),
                    "global_rank": score_info.map(|r| r.rank),
                    "data_completeness_pct": score_info.map(|r| r.data_completeness_pct.round()),
                    "groomed_surface_3d_ha": (m.surface.groomed_surface_3d_ha * 10.0).round() / 10.0,
                    "active_terrain_ha": (m.surface.active_terrain_ha * 10.0).round() / 10.0,
                    "effective_linear_3d_km": (m.linear.effective_linear_3d_m / 100.0).round() / 10.0,
                    "continuous_vertical_drop_m": m.continuous_vertical_drop.drop_m.round(),
                    "elevation_min_m": m.elevation_min_m.round(),
                    "elevation_max_m": m.elevation_max_m.round(),
                    "elevation_p50_m": m.elevation_p50_m.round(),
                    "pct_above_2000m": (m.pct_above_2000m * 10.0).round() / 10.0,
                    "north_aspect_pct": (m.aspect.north_sector_share() * 1000.0).round() / 10.0,
                    "slope_p90_deg": (m.slopes.weighted_p90_slope_deg * 10.0).round() / 10.0,
                    "total_vtmh": m.lifts.total_vtmh.map(|v| v.round()),
                    "snow_days_30cm_adjusted": m.snow.as_ref().map(|s| s.primary_probe.adjusted_days_snow_depth_gt_30cm.round()),
                    "snow_days_30cm_raw": m.snow.as_ref().map(|s| s.primary_probe.days_snow_depth_gt_30cm.round()),
                    "scale_ratio_vs_first": {
                        "groomed_surface_ratio": ((m.surface.groomed_surface_3d_ha / base_surf) * 100.0).round() / 100.0,
                        "footprint_ratio": ((m.surface.domain_footprint_km2 / base_foot) * 100.0).round() / 100.0
                    },
                    "has_catalog_entry": by_id.contains_key(&prof.domain.id),
                });
                if matches!(unit_sys, "imperial" | "both")
                    && let Some(map) = obj.as_object_mut()
                {
                    map.insert(
                        "imperial".to_string(),
                        serde_json::json!({
                            "groomed_surface_3d_acres": (m.surface.groomed_surface_3d_ha * ACRES_PER_HECTARE).round(),
                            "active_terrain_acres": (m.surface.active_terrain_ha * ACRES_PER_HECTARE).round(),
                            "effective_linear_3d_mi": ((m.linear.effective_linear_3d_m / 1000.0) * MILES_PER_KM * 10.0).round() / 10.0,
                            "continuous_vertical_drop_ft": (m.continuous_vertical_drop.drop_m * FEET_PER_METER).round(),
                            "elevation_p50_ft": (m.elevation_p50_m * FEET_PER_METER).round(),
                        }),
                    );
                }
                obj
            })
            .collect();

        let mut warnings = Vec::new();
        conventions.dedup();
        if conventions.len() > 1 {
            warnings.push(
                "Cross-convention comparison detected (e.g. Europe vs North America/Japan): rely on objective slope_p90_deg & Snowline-Surf v1 rather than local trail color names.",
            );
        }

        json_tool_ok(&serde_json::json!({
            "unit_system": unit_sys,
            "comparison": comparison,
            "warnings": warnings,
            "methodology_context": methodology_context(&sources)
        }))
    }

    #[tool(
        description = "Compute a dynamic weighted ranking over all or filtered alpine ski domains using official presets or custom criterion weights (NA-safe)."
    )]
    async fn rank_domains(
        &self,
        Parameters(p): Parameters<RankDomainsParams>,
    ) -> Result<CallToolResult, McpError> {
        let db = self.open_db()?;
        let sources = db.list_sources_status().unwrap_or_default();
        let mut entries = db
            .list_catalog_entries()
            .map_err(|e| internal_err(e.to_string()))?;

        let scope = p
            .hierarchy_scope
            .as_deref()
            .unwrap_or("standalone_and_linked");
        let wanted_countries: Vec<String> = p
            .countries
            .unwrap_or_default()
            .into_iter()
            .map(|c| c.trim().to_uppercase())
            .collect();

        entries.retain(|e| {
            filter_hierarchy(e, scope)
                && (wanted_countries.is_empty()
                    || e.countries.iter().any(|c| wanted_countries.contains(c)))
                && p.min_groomed_surface_ha
                    .is_none_or(|v| e.groomed_surface_3d_ha >= v)
        });

        let mut cfg =
            ScoringConfig::from_preset(p.preset.unwrap_or(ScoringPreset::BalancedExplorer));
        if let Some(w) = p.weights {
            cfg.weights = w;
        }
        if let Some(norm) = p.normalization {
            cfg.normalization = norm;
        }
        if let Some(min_c) = p.min_completeness_pct {
            cfg.min_completeness_pct = min_c;
        }

        let ranked = rank_catalog(&entries, &cfg);
        let total_ranked = ranked.len();
        let limit = p.limit.unwrap_or(25).clamp(1, 100) as usize;
        let top: Vec<_> = ranked.into_iter().take(limit).collect();

        json_tool_ok(&serde_json::json!({
            "total_ranked": total_ranked,
            "config": cfg,
            "rankings": top,
            "methodology_context": methodology_context(&sources)
        }))
    }

    #[tool(
        description = "Deep multi-standard methodology audit for a ski domain: Snowline-Surf breakdown, Snowline-Lin deduplication/catwalk/freeride breakdown, vertical drop DAG vs amplitude, and optional external declarative references."
    )]
    async fn audit_metric_discrepancy(
        &self,
        Parameters(p): Parameters<AuditDomainParams>,
    ) -> Result<CallToolResult, McpError> {
        let db = self.open_db()?;
        let sources = db.list_sources_status().unwrap_or_default();
        let Some(prof) = db
            .get_domain_profile(&p.domain)
            .map_err(|e| internal_err(e.to_string()))?
        else {
            return Err(invalid_params(format!("domain '{}' not found", p.domain)));
        };
        let m = &prof.metrics;

        json_tool_ok(&serde_json::json!({
            "domain": {
                "id": prof.domain.id,
                "slug": prof.domain.slug,
                "name": prof.domain.name,
                "kind": prof.domain.kind,
                "countries": prof.domain.countries,
                "runs_reversed_during_norm": m.runs_reversed_during_norm
            },
            "snowline_surf_v1": m.surface,
            "snowline_lin_v1": m.linear,
            "vertical_audit": {
                "elevation_min_m": m.elevation_min_m,
                "elevation_max_m": m.elevation_max_m,
                "vertical_amplitude_m": m.vertical_amplitude_m,
                "max_continuous_vertical_drop_m": m.continuous_vertical_drop.drop_m,
                "continuous_over_amplitude_ratio": if m.vertical_amplitude_m > 1.0 {
                    m.continuous_vertical_drop.drop_m / m.vertical_amplitude_m
                } else { 0.0 },
                "longest_chain_run_ids": m.continuous_vertical_drop.chain_run_ids
            },
            "snow_era5_bias_audit": m.snow.as_ref().map(|s| serde_json::json!({
                "era5_grid_elevation_m": s.primary_probe.era5_grid_elevation_m,
                "domain_p50_m": s.primary_probe.target_elevation_m,
                "elevation_bias_m": s.primary_probe.elevation_bias_m,
                "probes_count": s.probes.len()
            })),
            "claimed_reference_secondary": m.claimed,
            "methodology_context": methodology_context(&sources)
        }))
    }

    #[tool(
        description = "Simulate a rain-snow line elevation (e.g., 1800 m or 2200 m) across 1 to 6 ski domains, returning exact surviving groomed surface and effective linear km above the snowline."
    )]
    async fn inspect_hypsometry_and_snowline(
        &self,
        Parameters(p): Parameters<InspectSnowlineParams>,
    ) -> Result<CallToolResult, McpError> {
        if p.domains.is_empty() || p.domains.len() > 6 {
            return Err(invalid_params("Provide between 1 and 6 domains"));
        }
        let db = self.open_db()?;
        let sources = db.list_sources_status().unwrap_or_default();
        let mut results = Vec::new();
        for q in &p.domains {
            let Some(prof) = db
                .get_domain_profile(q)
                .map_err(|e| internal_err(e.to_string()))?
            else {
                return Err(invalid_params(format!("domain '{q}' not found")));
            };
            let surv =
                compute_above_snowline(&prof.metrics.hypsometry_bins, p.snowline_elevation_m);
            let residual_vertical_m =
                (prof.metrics.elevation_max_m - p.snowline_elevation_m).max(0.0);
            results.push(serde_json::json!({
                "slug": prof.domain.slug,
                "name": prof.domain.name,
                "snowline_elevation_m": p.snowline_elevation_m,
                "surviving_surface_3d_ha": (surv.surviving_surface_3d_ha * 10.0).round() / 10.0,
                "surviving_surface_pct": (surv.surviving_surface_pct * 10.0).round() / 10.0,
                "surviving_linear_3d_km": (surv.surviving_linear_3d_m / 100.0).round() / 10.0,
                "surviving_linear_pct": (surv.surviving_linear_pct * 10.0).round() / 10.0,
                "residual_vertical_drop_m": residual_vertical_m.round(),
                "north_aspect_pct": (prof.metrics.aspect.north_sector_share() * 1000.0).round() / 10.0
            }));
        }
        json_tool_ok(&serde_json::json!({
            "snowline_elevation_m": p.snowline_elevation_m,
            "results": results,
            "methodology_context": methodology_context(&sources)
        }))
    }

    #[tool(
        description = "Inspect data source snapshots, global coverage counts, licenses, and required attributions in the local Snowline warehouse."
    )]
    async fn list_sources_status(&self) -> Result<CallToolResult, McpError> {
        let db = self.open_db()?;
        let sources = db
            .list_sources_status()
            .map_err(|e| internal_err(e.to_string()))?;
        let (total, comparable) = db
            .count_domains()
            .map_err(|e| internal_err(e.to_string()))?;
        json_tool_ok(&serde_json::json!({
            "warehouse": {
                "domains_total": total,
                "domains_alpine_comparable": comparable,
                "schema_version": CANONICAL_TARGET_VERSION
            },
            "sources": sources,
            "methodology_context": methodology_context(&sources)
        }))
    }

    #[tool(
        description = "Generate a deep-link URL to the Three.js 1:1 comparative diorama table for 1 to 4 domains, checking/exporting Domain3DPack caches and warning if a RegionalPass > 35 km should be split into sectors."
    )]
    async fn build_3d_comparison_link(
        &self,
        Parameters(p): Parameters<Build3dLinkParams>,
    ) -> Result<CallToolResult, McpError> {
        if p.domains.is_empty() || p.domains.len() > 4 {
            return Err(invalid_params(
                "Provide between 1 and 4 domains for 3D table",
            ));
        }
        let db = self.open_db()?;
        let sources = db.list_sources_status().unwrap_or_default();
        let packs_root = self.cfg.viewer_exports_dir.join("packs");

        let mut slugs = Vec::new();
        let mut pack_statuses = Vec::new();
        let mut regional_warnings = Vec::new();

        for q in &p.domains {
            let Some(prof) = db
                .get_domain_profile(q)
                .map_err(|e| internal_err(e.to_string()))?
            else {
                return Err(invalid_params(format!("domain '{q}' not found")));
            };
            slugs.push(prof.domain.slug.clone());

            if !prof.domain.is_single_block_3d_eligible {
                regional_warnings.push(serde_json::json!({
                    "slug": prof.domain.slug,
                    "name": prof.domain.name,
                    "kind": prof.domain.kind,
                    "span_max_km": (prof.domain.span_max_m / 100.0).round() / 10.0,
                    "recommended_child_ids": prof.domain.child_domain_ids,
                    "message": "Domain exceeds 35 km single-block cap or is a RegionalPass; viewer will open RegionalPassSectorPicker."
                }));
                pack_statuses.push(serde_json::json!({
                    "slug": prof.domain.slug,
                    "status": "requires_sector_selection"
                }));
                continue;
            }

            let manifest_path = packs_root.join(&prof.domain.slug).join("manifest.json");
            let status = if manifest_path.is_file() {
                "cached"
            } else if p.ensure_packs_exported && !self.cfg.strict_read_only {
                let (runs, lifts) = db
                    .get_domain_runs_and_lifts(&prof.domain.id)
                    .map_err(|e| internal_err(e.to_string()))?;
                let dem = TerrariumDemClient::new(&self.cfg.dem_cache_dir)
                    .map_err(|e| internal_err(e.to_string()))?;
                build_domain_3d_pack(
                    &prof.domain,
                    &prof.metrics,
                    &runs,
                    &lifts,
                    &dem,
                    &packs_root,
                )
                .await
                .map_err(|e| internal_err(e.to_string()))?;
                "exported_on_demand"
            } else {
                "missing"
            };
            pack_statuses.push(serde_json::json!({
                "slug": prof.domain.slug,
                "status": status
            }));
        }

        let align = p.alignment.as_deref().unwrap_or("absolute");
        let exag = p.vertical_exaggeration.unwrap_or(1.0).clamp(1.0, 2.5);
        let mut qs = vec![
            format!("domains={}", slugs.join(",")),
            format!("align={align}"),
            format!("exag={exag:.1}"),
        ];
        if let Some(sl) = p.snowline_elevation_m {
            qs.push(format!("snowline={:.0}", sl));
        }
        if let Some(cb) = p.color_by {
            qs.push(format!("colorBy={cb}"));
        }
        if let Some(tm) = p.terrain_mode {
            qs.push(format!("terrain={tm}"));
        }
        let base = self.cfg.viewer_base_url.trim_end_matches('/');
        let url = format!("{base}/compare-3d?{}", qs.join("&"));

        json_tool_ok(&serde_json::json!({
            "url": url,
            "domains": slugs,
            "packs": pack_statuses,
            "regional_warnings": regional_warnings,
            "methodology_context": methodology_context(&sources)
        }))
    }
}

#[prompt_router]
impl SnowlineMcpServer {
    #[prompt(
        name = "head-to-head-brief",
        description = "Generate an impartial multi-standard head-to-head analysis between two ski domains with a 1:1 3D comparison deep-link."
    )]
    async fn head_to_head_brief(
        &self,
        Parameters(p): Parameters<HeadToHeadPromptParams>,
    ) -> GetPromptResult {
        let profile_note = p
            .skier_profile
            .map(|s| format!(" Tailor recommendations for skier profile: {s}."))
            .unwrap_or_default();
        let text = format!(
            "Compare ski domains '{}' and '{}' using Snowline MCP tools:\n\
             1. Call `compare_domains` on both domains.\n\
             2. Call `audit_metric_discrepancy` on each to break down Snowline-Surf v1 and Snowline-Lin v1.\n\
             3. Call `inspect_hypsometry_and_snowline` at 1800 m and 2200 m.\n\
             4. Call `build_3d_comparison_link` to provide a 1:1 Three.js diorama link.\n\
             Cite all units, certainties (Measured vs Estimated), and ERA5 elevation bias transparently.{profile_note}",
            p.domain_a, p.domain_b
        );
        GetPromptResult::new(vec![PromptMessage::new_text(Role::User, text)])
            .with_description("Structured Snowline head-to-head brief")
    }

    #[prompt(
        name = "find-my-resort",
        description = "Translate natural-language skier preferences into weighted Snowline ranking criteria and recommend a top 5."
    )]
    async fn find_my_resort(
        &self,
        Parameters(p): Parameters<FindMyResortPromptParams>,
    ) -> GetPromptResult {
        let region_str = p
            .region
            .map(|r| format!(" in region/countries: {r}"))
            .unwrap_or_default();
        let snow_str = p
            .snowline_risk_m
            .map(|m| {
                format!(
                    " Test snowline resilience at {m:.0} m with `inspect_hypsometry_and_snowline`."
                )
            })
            .unwrap_or_default();
        let text = format!(
            "Find the best 5 ski domains{region_str} matching these priorities: \"{}\".\n\
             Translate priorities into explicit criterion weights and call `rank_domains`.\n\
             Present a ranked Top 5 explaining exact score contributions and include a `build_3d_comparison_link` for the top 3.{snow_str}",
            p.priorities
        );
        GetPromptResult::new(vec![PromptMessage::new_text(Role::User, text)])
            .with_description("Personalized Snowline resort finder")
    }

    #[prompt(
        name = "audit-domain-standards",
        description = "Deep scientific audit of a domain across Snowline-Surf v1, Snowline-Lin v1, continuous vertical drop, and ERA5 snow bias."
    )]
    async fn audit_domain_standards(
        &self,
        Parameters(p): Parameters<AuditPromptParams>,
    ) -> GetPromptResult {
        let text = format!(
            "Perform a full Snowline scientific audit of '{}':\n\
             1. Call `get_domain_profile` and `audit_metric_discrepancy`.\n\
             2. Explain the difference between Groomed 3D Surface, Active Skiable Terrain, Raw OSM length, and Snowline-Lin deduplicated length (overlap & catwalk share).\n\
             3. Highlight ERA5-Land elevation bias and continuous vertical drop vs total vertical amplitude.",
            p.domain
        );
        GetPromptResult::new(vec![PromptMessage::new_text(Role::User, text)])
            .with_description("Snowline methodology audit")
    }
}

#[tool_handler]
#[prompt_handler]
impl ServerHandler for SnowlineMcpServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_prompts()
                .enable_resources()
                .build(),
        )
        .with_server_info(Implementation::new("snowline-mcp", env!("CARGO_PKG_VERSION")))
        .with_instructions(
            "Snowline AI-First ski domain atlas. Always report units, Snowline-Surf/Lin standard IDs, and Measured vs Estimated certainty.",
        )
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, McpError> {
        Ok(ListResourcesResult::with_all_items(vec![
            Resource::new(
                "snowline://methodology/standards",
                "Snowline Measurement Standards",
            )
            .with_description("Formulas for Snowline-Surf v1, Snowline-Lin v1, DAG vertical drop, VTMH, and ERA5-Land dual climatology")
            .with_mime_type("text/markdown"),
            Resource::new("snowline://presets/scoring", "Official Scoring Presets")
                .with_description("Canonical criterion weights for the 5 official Snowline presets")
                .with_mime_type("application/json"),
            Resource::new("snowline://sources/status", "Data Sources Status")
                .with_description("Snapshot freshness, coverage counts, licenses, and attributions")
                .with_mime_type("application/json"),
        ]))
    }

    async fn list_resource_templates(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourceTemplatesResult, McpError> {
        Ok(ListResourceTemplatesResult::with_all_items(vec![
            ResourceTemplate::new("snowline://domain/{slug}", "Canonical Ski Domain Profile")
                .with_description("Full canonical JSON profile of a ski domain by slug")
                .with_mime_type("application/json"),
        ]))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, McpError> {
        let uri = request.uri.as_str();
        let contents = match uri {
            "snowline://methodology/standards" => {
                ResourceContents::text(METHODOLOGY_STANDARDS_MD, uri)
                    .with_mime_type("text/markdown")
            }
            "snowline://presets/scoring" => {
                let json = serde_json::json!({
                    "balanced_explorer": ScoringPreset::BalancedExplorer.weights(),
                    "vertical_and_steep": ScoringPreset::VerticalAndSteep.weights(),
                    "snow_sure": ScoringPreset::SnowSure.weights(),
                    "mega_domain": ScoringPreset::MegaDomain.weights(),
                    "family_cruiser": ScoringPreset::FamilyCruiser.weights(),
                });
                ResourceContents::text(serde_json::to_string_pretty(&json).unwrap_or_default(), uri)
                    .with_mime_type("application/json")
            }
            "snowline://sources/status" => {
                let db = self.open_db()?;
                let rows = db
                    .list_sources_status()
                    .map_err(|e| internal_err(e.to_string()))?;
                ResourceContents::text(serde_json::to_string_pretty(&rows).unwrap_or_default(), uri)
                    .with_mime_type("application/json")
            }
            _ if uri.starts_with("snowline://domain/") => {
                let slug = uri.trim_start_matches("snowline://domain/");
                let db = self.open_db()?;
                let Some(prof) = db
                    .get_domain_profile(slug)
                    .map_err(|e| internal_err(e.to_string()))?
                else {
                    return Err(McpError::resource_not_found(request.uri, None));
                };
                ResourceContents::text(serde_json::to_string_pretty(&prof).unwrap_or_default(), uri)
                    .with_mime_type("application/json")
            }
            _ => return Err(McpError::resource_not_found(request.uri, None)),
        };

        Ok(ReadResourceResult::new(vec![contents]).into())
    }
}

/// Runs the Snowline MCP server over `stdio` (`REQ-MCP-01`).
pub async fn serve_stdio(cfg: McpServerConfig) -> Result<(), SnowlineMcpError> {
    let server = SnowlineMcpServer::new(cfg);
    let service = rmcp::serve_server(server, rmcp::transport::stdio())
        .await
        .map_err(|e| SnowlineMcpError::Transport(e.to_string()))?;
    service
        .waiting()
        .await
        .map_err(|e| SnowlineMcpError::Transport(e.to_string()))?;
    Ok(())
}

/// Runs the Snowline MCP server over Streamable HTTP (`REQ-MCP-01`).
pub async fn serve_streamable_http(
    cfg: McpServerConfig,
    bind: &str,
) -> Result<(), SnowlineMcpError> {
    use rmcp::transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    };

    let cfg_arc = Arc::new(cfg);
    let service = StreamableHttpService::new(
        move || Ok(SnowlineMcpServer::new((*cfg_arc).clone())),
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default(),
    );

    let router = axum::Router::new().nest_service("/mcp", service);
    let listener = tokio::net::TcpListener::bind(bind)
        .await
        .map_err(|e| SnowlineMcpError::Transport(e.to_string()))?;
    eprintln!("Snowline MCP Streamable HTTP listening on http://{bind}/mcp");
    axum::serve(listener, router)
        .await
        .map_err(|e| SnowlineMcpError::Transport(e.to_string()))?;
    Ok(())
}
