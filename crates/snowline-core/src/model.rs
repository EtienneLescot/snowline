//! Canonical data model (`REQ-DATA-01..04`).
//! All internal values use strict SI units (`m`, `m²`, `ha`, `km`, `deg`, `s`, `°C`, `cm`).

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Stable canonical identifier for a ski domain (e.g., `"osd:<hash>"`).
pub type DomainId = String;
/// Stable canonical identifier for a ski run.
pub type RunId = String;
/// Stable canonical identifier for a ski lift.
pub type LiftId = String;

/// 3-tier domain hierarchy (`REQ-DATA-01`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DomainKind {
    /// Autonomous ski area with no parent or child domains.
    Standalone,
    /// Unit resort or sector belonging to a larger linked area or regional pass.
    SubResort,
    /// Multi-resort area linked on skis / lifts or compact interconnected massif (`<= 40 km`, >= 40% main connected component or `<= 25 km`).
    LinkedArea,
    /// Regional pass aggregating multiple sectors not linked on skis (e.g., Chamonix MBU, Dolomiti Superski).
    RegionalPass,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum OperatingStatus {
    Operating,
    Planned,
    Abandoned,
    Disused,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Activity {
    Downhill,
    Nordic,
    Backcountry,
    Sled,
    Snowpark,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RunConvention {
    Europe,
    NorthAmerica,
    Japan,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum DifficultyRaw {
    Novice,
    Easy,
    Intermediate,
    Advanced,
    Expert,
    Freeride,
    Extreme,
    Unknown,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum DifficultyTier {
    T1Beginner,
    T2Easy,
    T3Intermediate,
    T4Advanced,
    T5Expert,
    T6Extreme,
    Unknown,
}

impl DifficultyRaw {
    /// Maps raw regional difficulty tags into a unified 6-tier difficulty scale.
    #[must_use]
    pub fn normalize(self, convention: RunConvention) -> DifficultyTier {
        match (self, convention) {
            (Self::Novice, _) => DifficultyTier::T1Beginner,
            (Self::Easy, RunConvention::NorthAmerica) => DifficultyTier::T1Beginner,
            (Self::Easy, _) => DifficultyTier::T2Easy,
            (Self::Intermediate, _) => DifficultyTier::T3Intermediate,
            (Self::Advanced, _) => DifficultyTier::T4Advanced,
            (Self::Expert, _) => DifficultyTier::T5Expert,
            (Self::Freeride | Self::Extreme, _) => DifficultyTier::T6Extreme,
            (Self::Unknown, _) => DifficultyTier::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GroomingType {
    Classic,
    Backcountry,
    Moguls,
    SkierPacked,
    Unknown,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum LiftType {
    CableCar,
    Gondola,
    ChairLift,
    MixedLift,
    DragLift,
    TBar,
    Platter,
    MagicCarpet,
    Funicular,
    Train,
    Other,
}

/// Certainty level required for every metric (`REQ-DATA-04`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Certainty {
    Measured,
    Estimated,
    Claimed,
}

/// WGS84 3D point (`lon`, `lat` in decimal degrees; `elev_m` in meters above sea level).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct GeoPoint {
    pub lon: f64,
    pub lat: f64,
    pub elev_m: f64,
}

impl GeoPoint {
    #[must_use]
    pub const fn new(lon: f64, lat: f64, elev_m: f64) -> Self {
        Self { lon, lat, elev_m }
    }
}

/// WGS84 axis-aligned bounding box.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct GeoBBox {
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
}

/// Optimal camera viewing hint from OpenSkiData or PCA orientation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ViewportHint {
    pub bearing_deg: f64,
    pub center_lon: f64,
    pub center_lat: f64,
    pub rotated_width_m: f64,
    pub rotated_height_m: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ExternalIds {
    pub osm_ids: Vec<String>,
    pub skimap_ids: Vec<String>,
    pub wikidata_id: Option<String>,
    pub websites: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct SourceRef {
    pub source_id: String,
    pub external_id: String,
}

/// Provenance-bearing wrapper for any canonical metric (`REQ-DATA-04`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct MetricValue<T> {
    pub value: T,
    pub unit: String,
    pub certainty: Certainty,
    pub method_id: String,
    pub source_ids: Vec<String>,
    pub observed_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

impl<T> MetricValue<T> {
    #[must_use]
    pub fn new(
        value: T,
        unit: impl Into<String>,
        certainty: Certainty,
        method_id: impl Into<String>,
        source_ids: Vec<String>,
        observed_at: DateTime<Utc>,
    ) -> Self {
        Self {
            value,
            unit: unit.into(),
            certainty,
            method_id: method_id.into(),
            source_ids,
            observed_at,
            notes: None,
        }
    }

    #[must_use]
    pub fn with_notes(mut self, notes: impl Into<String>) -> Self {
        self.notes = Some(notes.into());
        self
    }
}

/// Maximum horizontal extent (in meters) for a single-block 3D diorama (`REQ-DATA-01`).
pub const MAX_SINGLE_BLOCK_3D_SPAN_M: f64 = 40_000.0;

/// Canonical Ski Domain entity (`REQ-DATA-01`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SkiDomain {
    pub id: DomainId,
    pub slug: String,
    pub name: String,
    pub aliases: Vec<String>,
    pub kind: DomainKind,
    pub parent_domain_ids: Vec<DomainId>,
    pub child_domain_ids: Vec<DomainId>,
    pub status: OperatingStatus,
    pub activities: Vec<Activity>,
    pub run_convention: RunConvention,
    /// Majority country by run length (ISO 3166-1 alpha-2).
    pub primary_country_iso2: Option<String>,
    /// All countries crossed by the domain (supports cross-border domains like CH+IT, FR+CH).
    pub countries: Vec<String>,
    pub regions: Vec<String>,
    pub country_names: Vec<String>,
    pub region_names: Vec<String>,
    pub locality: Option<String>,
    pub centroid: GeoPoint,
    pub bbox: GeoBBox,
    pub span_max_m: f64,
    pub is_single_block_3d_eligible: bool,
    pub viewport_hint: Option<ViewportHint>,
    pub external_ids: ExternalIds,
    pub updated_at: DateTime<Utc>,
}

/// Canonical Ski Run entity (`REQ-DATA-02`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SkiRun {
    pub id: RunId,
    pub domain_ids: Vec<DomainId>,
    pub name: Option<String>,
    pub ref_code: Option<String>,
    pub activity: Activity,
    pub difficulty_raw: DifficultyRaw,
    pub difficulty_convention: RunConvention,
    pub difficulty_normalized: DifficultyTier,
    pub grooming: GroomingType,
    pub is_patrolled: Option<bool>,
    pub is_lit: Option<bool>,
    pub is_gladed: Option<bool>,
    pub is_oneway: Option<bool>,
    pub snowmaking: Option<bool>,
    pub is_area_polygon: bool,
    pub explicit_width_m: Option<f64>,
    /// Oriented downhill (`z_start >= z_end`) during normalization.
    pub geometry_3d: Vec<GeoPoint>,
    /// Optional explicit polygon ring in WGS84 when OSM provides `area=yes`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub polygon_ring: Option<Vec<GeoPoint>>,
    pub was_reversed_during_norm: bool,
    pub polygon_area_m2: Option<f64>,
    pub elevation_profile: Vec<f32>,
    pub profile_step_m: f32,
    pub length_2d_m: f64,
    pub length_3d_m: f64,
    pub effective_length_3d_m: f64,
    pub groomed_surface_3d_m2: f64,
    pub elevation_max_m: f64,
    pub elevation_min_m: f64,
    pub vertical_drop_m: f64,
    pub vertical_gain_m: f64,
    pub slope_mean_deg: f64,
    pub slope_p90_deg: f64,
    pub slope_max_50m_deg: f64,
    pub aspect_deg: f64,
    pub is_catwalk_suspect: bool,
    pub overlap_factor: f64,
    pub sources: Vec<SourceRef>,
}

/// Canonical Ski Lift entity (`REQ-DATA-03`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SkiLift {
    pub id: LiftId,
    pub domain_ids: Vec<DomainId>,
    pub name: Option<String>,
    pub ref_code: Option<String>,
    pub lift_type: LiftType,
    pub detachable: Option<bool>,
    pub bubble: Option<bool>,
    pub heating: Option<bool>,
    pub occupancy: Option<u16>,
    pub capacity_pph: Option<u32>,
    pub duration_s: Option<u32>,
    pub speed_mps: Option<f32>,
    pub start_year: Option<u16>,
    pub geometry_3d: Vec<GeoPoint>,
    pub length_3d_m: f64,
    pub elevation_min_m: f64,
    pub elevation_max_m: f64,
    pub vertical_rise_m: f64,
    pub vtmh: Option<f64>,
    pub sources: Vec<SourceRef>,
}

/// Linear measurement standard breakdown (`Snowline-Lin v1`, `REQ-STD-01` & `REQ-STD-02`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct LinearBreakdown {
    pub method_id: String,
    pub raw_centerline_2d_m: f64,
    pub raw_centerline_3d_m: f64,
    /// Primary Snowline-Lin v1 figure: deduplicated groomed ski + catwalk connectors (3D).
    pub effective_linear_3d_m: f64,
    pub effective_linear_2d_m: f64,
    /// Deduplicated groomed downhill runs excluding flat catwalks (< 3.5° over >= 150 m).
    pub groomed_ski_3d_m: f64,
    /// Deduplicated flat catwalk / connector portion.
    pub catwalk_connector_3d_m: f64,
    /// Deduplicated freeride / ski-route / backcountry runs inside the domain.
    pub ski_route_freeride_3d_m: f64,
    /// Total deduplicated including ski routes / freeride.
    pub effective_linear_with_routes_3d_m: f64,
    /// Fraction of raw length eliminated as overlapping duplicates (`0.0..1.0`).
    pub duplicate_overlap_ratio: f64,
    /// Groomed run length covered by snowmaking (meters).
    pub snowmaking_length_m: f64,
    pub snowmaking_ratio_pct: f64,
}

/// Surface measurement standard breakdown (`Snowline-Surf v1`, `REQ-STD-03`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SurfaceBreakdown {
    pub method_id: String,
    /// Primary Snowline-Surf v1 metric: union of groomed runs on 5 m ENU grid with 3D `A/cos(theta)` correction.
    pub groomed_surface_3d_ha: f64,
    pub groomed_surface_2d_ha: f64,
    pub groomed_surface_3d_acres: f64,
    /// Share (`0..100`) of groomed surface coming from measured OSM polygons or explicit `piste:width`.
    pub measured_polygon_coverage_pct: f64,
    /// Universal active skiable terrain: 150 m buffer / concave envelope filtered to DEM slopes in `[4°, 55°]`.
    pub active_terrain_ha: f64,
    pub active_terrain_acres: f64,
    /// Overall infrastructure envelope in km².
    pub domain_footprint_km2: f64,
}

/// Elevation band bin (200 m step) for hypsometric curve (`REQ-STD-04`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct HypsometryBin {
    pub elev_min_m: i32,
    pub elev_max_m: i32,
    pub effective_linear_3d_m: f64,
    pub groomed_surface_3d_ha: f64,
}

/// 8-sector cardinal aspect distribution (fraction summing to 1.0, `REQ-STD-04`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AspectDistribution {
    pub north: f64,
    pub north_east: f64,
    pub east: f64,
    pub south_east: f64,
    pub south: f64,
    pub south_west: f64,
    pub west: f64,
    pub north_west: f64,
}

impl AspectDistribution {
    /// Combined North-facing share (`NW + N + NE`, best snow preservation in Northern Hemisphere).
    #[must_use]
    pub fn north_sector_share(&self) -> f64 {
        self.north_west + self.north + self.north_east
    }
}

/// Objective slope angle distribution across universal buckets (`REQ-STD-05`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SlopeDistribution {
    /// `< 10°` (`< 17.6%`)
    pub gentle_lt_10_pct: f64,
    /// `10°..18°` (`17.6%..32.5%`)
    pub moderate_10_18_pct: f64,
    /// `18°..26°` (`32.5%..48.8%`)
    pub sustained_18_26_pct: f64,
    /// `26°..35°` (`48.8%..70.0%`)
    pub steep_26_35_pct: f64,
    /// `> 35°` (`> 70.0%`)
    pub extreme_gt_35_pct: f64,
    pub weighted_mean_slope_deg: f64,
    pub weighted_p90_slope_deg: f64,
    pub max_50m_slope_deg: f64,
}

/// Lift fleet metrics including VTMH (`REQ-STD-06`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct LiftSummary {
    pub total_count: u32,
    pub by_type: BTreeMap<LiftType, u32>,
    pub pct_fast_lifts: f64,
    pub total_lift_length_m: f64,
    pub total_vtmh: Option<f64>,
    pub vtmh_coverage_pct: f64,
    pub groomed_ha_per_lift: Option<f64>,
    pub effective_km_per_lift: Option<f64>,
    pub vtmh_per_groomed_ha: Option<f64>,
}

/// Single ERA5-Land probe location (base/mid/summit, `REQ-STD-07`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SnowProbePoint {
    pub label: String,
    pub target_elevation_m: f64,
    pub era5_grid_elevation_m: f64,
    pub elevation_bias_m: f64,
    pub season_snowfall_mean_cm: f64,
    pub season_snowfall_p20_cm: f64,
    pub season_snowfall_p80_cm: f64,
    pub days_snow_depth_gt_30cm: f64,
    pub days_snow_depth_gt_50cm: f64,
    pub winter_temp_mean_c: f64,
    pub adjusted_winter_temp_mean_c: f64,
    pub adjusted_snowfall_mean_cm: f64,
    pub adjusted_days_snow_depth_gt_30cm: f64,
}

/// 10-winter ERA5-Land snow climatology with transparent raw + P50-adjusted dual values (`REQ-STD-07`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SnowClimatology {
    pub method_id: String,
    pub seasons_count: u16,
    pub start_year: u16,
    pub end_year: u16,
    pub primary_probe: SnowProbePoint,
    /// Multi-elevation probes (`base`, `mid`, `summit`) for domains with `vertical_drop_m > 1000 m`.
    pub probes: Vec<SnowProbePoint>,
    pub source_id: String,
    pub observed_at: DateTime<Utc>,
}

/// Optional secondary external/declarative metrics (Audit tab only, `REQ-STD-08`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ClaimedMetrics {
    pub claimed_piste_km: Option<MetricValue<f64>>,
    pub claimed_skiable_acres: Option<MetricValue<f64>>,
    pub claimed_elevation_max_m: Option<MetricValue<f64>>,
    pub claimed_elevation_min_m: Option<MetricValue<f64>>,
    pub claimed_vertical_drop_m: Option<MetricValue<f64>>,
}

/// Continuous vertical drop DAG result (`REQ-STD-04`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ContinuousVerticalDrop {
    pub drop_m: f64,
    pub start_elev_m: f64,
    pub end_elev_m: f64,
    pub horizontal_length_m: f64,
    pub chain_run_ids: Vec<RunId>,
    /// Ordered 3D ENU coordinates `(x_m, y_m, z_m)` along the winning continuous descent.
    pub chain_points_enu: Vec<[f64; 3]>,
}

/// Complete computed scientific metrics for a ski domain.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ComputedDomainMetrics {
    pub schema_version: String,
    pub computed_at: DateTime<Utc>,
    pub downhill_run_count: u32,
    pub runs_reversed_during_norm: u32,
    pub linear: LinearBreakdown,
    pub surface: SurfaceBreakdown,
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
    pub lifts: LiftSummary,
    pub snow: Option<SnowClimatology>,
    pub claimed: Option<ClaimedMetrics>,
}

/// Full canonical profile for a domain (also top-level root for `canonical-v1.schema.json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct DomainProfile {
    pub schema_version: String,
    pub domain: SkiDomain,
    pub metrics: ComputedDomainMetrics,
    pub attributions: Vec<String>,
}

/// Compact catalog row exported to `catalog.json` for instant client-side Bible & scoring.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CatalogEntry {
    pub id: DomainId,
    pub slug: String,
    pub name: String,
    pub aliases: Vec<String>,
    pub kind: DomainKind,
    pub parent_domain_ids: Vec<DomainId>,
    pub child_domain_ids: Vec<DomainId>,
    pub primary_country_iso2: Option<String>,
    pub countries: Vec<String>,
    pub region_names: Vec<String>,
    pub locality: Option<String>,
    pub run_convention: RunConvention,
    pub span_max_m: f64,
    pub is_single_block_3d_eligible: bool,
    pub has_3d_pack: bool,
    pub downhill_run_count: u32,
    pub lift_count: u32,
    pub groomed_surface_3d_ha: f64,
    pub active_terrain_ha: f64,
    pub effective_linear_3d_km: f64,
    pub raw_linear_3d_km: f64,
    pub elevation_min_m: f64,
    pub elevation_max_m: f64,
    pub elevation_p50_m: f64,
    pub pct_above_2000m: f64,
    pub continuous_vertical_drop_m: f64,
    pub slope_p90_deg: f64,
    pub gentle_moderate_pct: f64,
    pub catwalk_ratio_pct: f64,
    pub north_aspect_pct: f64,
    pub pct_fast_lifts: f64,
    pub total_vtmh: Option<f64>,
    pub snowmaking_ratio_pct: f64,
    pub snow_days_30cm_adjusted: Option<f64>,
    pub snow_days_30cm_raw: Option<f64>,
    pub snowfall_mean_cm_adjusted: Option<f64>,
    pub era5_grid_elevation_m: Option<f64>,
    pub hypsometry_bins: Vec<HypsometryBin>,
    /// Canonical domain centroid WGS84 latitude in decimal degrees (`REQ-GEO-00`).
    #[serde(default)]
    pub centroid_lat: f64,
    /// Canonical domain centroid WGS84 longitude in decimal degrees (`REQ-GEO-00`).
    #[serde(default)]
    pub centroid_lon: f64,
}
