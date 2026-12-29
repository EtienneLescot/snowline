// Strict TypeScript contracts mirroring `schemas/canonical-v1.schema.json`,
// `catalog-v1.schema.json`, and `domain3dpack-v1.schema.json`.

export type DomainKind = 'standalone' | 'sub_resort' | 'linked_area' | 'regional_pass';
export type RunConvention = 'europe' | 'north_america' | 'japan' | 'unknown';
export type DifficultyTier =
  | 't1_beginner'
  | 't2_easy'
  | 't3_intermediate'
  | 't4_advanced'
  | 't5_expert'
  | 't6_extreme'
  | 'unknown';
export type GroomingType = 'classic' | 'backcountry' | 'moguls' | 'skier_packed' | 'unknown';
export type LiftType =
  | 'cable_car'
  | 'gondola'
  | 'chair_lift'
  | 'mixed_lift'
  | 'drag_lift'
  | 't_bar'
  | 'platter'
  | 'magic_carpet'
  | 'funicular'
  | 'train'
  | 'other';

export interface HypsometryBin {
  elev_min_m: number;
  elev_max_m: number;
  effective_linear_3d_m: number;
  groomed_surface_3d_ha: number;
}

export interface CatalogEntry {
  id: string;
  slug: string;
  name: string;
  aliases: string[];
  kind: DomainKind;
  parent_domain_ids: string[];
  child_domain_ids: string[];
  primary_country_iso2: string | null;
  countries: string[];
  region_names: string[];
  locality: string | null;
  run_convention: RunConvention;
  span_max_m: number;
  is_single_block_3d_eligible: boolean;
  has_3d_pack: boolean;
  downhill_run_count: number;
  lift_count: number;
  groomed_surface_3d_ha: number;
  active_terrain_ha: number;
  effective_linear_3d_km: number;
  raw_linear_3d_km: number;
  elevation_min_m: number;
  elevation_max_m: number;
  elevation_p50_m: number;
  pct_above_2000m: number;
  continuous_vertical_drop_m: number;
  slope_p90_deg: number;
  gentle_moderate_pct: number;
  catwalk_ratio_pct: number;
  north_aspect_pct: number;
  pct_fast_lifts: number;
  total_vtmh: number | null;
  snowmaking_ratio_pct: number;
  snow_days_30cm_adjusted: number | null;
  snow_days_30cm_raw: number | null;
  snowfall_mean_cm_adjusted: number | null;
  era5_grid_elevation_m: number | null;
  hypsometry_bins: HypsometryBin[];
}

export interface LinearBreakdown {
  method_id: string;
  raw_centerline_2d_m: number;
  raw_centerline_3d_m: number;
  effective_linear_3d_m: number;
  effective_linear_2d_m: number;
  groomed_ski_3d_m: number;
  catwalk_connector_3d_m: number;
  ski_route_freeride_3d_m: number;
  effective_linear_with_routes_3d_m: number;
  duplicate_overlap_ratio: number;
  snowmaking_length_m: number;
  snowmaking_ratio_pct: number;
}

export interface SurfaceBreakdown {
  method_id: string;
  groomed_surface_3d_ha: number;
  groomed_surface_2d_ha: number;
  groomed_surface_3d_acres: number;
  measured_polygon_coverage_pct: number;
  active_terrain_ha: number;
  active_terrain_acres: number;
  domain_footprint_km2: number;
}

export interface AspectDistribution {
  north: number;
  north_east: number;
  east: number;
  south_east: number;
  south: number;
  south_west: number;
  west: number;
  north_west: number;
}

export interface SlopeDistribution {
  gentle_lt_10_pct: number;
  moderate_10_18_pct: number;
  sustained_18_26_pct: number;
  steep_26_35_pct: number;
  extreme_gt_35_pct: number;
  weighted_mean_slope_deg: number;
  weighted_p90_slope_deg: number;
  max_50m_slope_deg: number;
}

export interface LiftSummary {
  total_count: number;
  by_type: Record<string, number>;
  pct_fast_lifts: number;
  total_lift_length_m: number;
  total_vtmh: number | null;
  vtmh_coverage_pct: number;
  groomed_ha_per_lift: number | null;
  effective_km_per_lift: number | null;
  vtmh_per_groomed_ha: number | null;
}

export interface SnowProbePoint {
  label: string;
  target_elevation_m: number;
  era5_grid_elevation_m: number;
  elevation_bias_m: number;
  season_snowfall_mean_cm: number;
  season_snowfall_p20_cm: number;
  season_snowfall_p80_cm: number;
  days_snow_depth_gt_30cm: number;
  days_snow_depth_gt_50cm: number;
  winter_temp_mean_c: number;
  adjusted_winter_temp_mean_c: number;
  adjusted_snowfall_mean_cm: number;
  adjusted_days_snow_depth_gt_30cm: number;
}

export interface SnowClimatology {
  method_id: string;
  seasons_count: number;
  start_year: number;
  end_year: number;
  primary_probe: SnowProbePoint;
  probes: SnowProbePoint[];
  source_id: string;
  observed_at: string;
}

export interface MetricValue<T> {
  value: T;
  unit: string;
  certainty: 'measured' | 'estimated' | 'claimed';
  method_id: string;
  source_ids: string[];
  observed_at: string;
  notes?: string;
}

export interface ClaimedMetrics {
  claimed_piste_km: MetricValue<number> | null;
  claimed_skiable_acres: MetricValue<number> | null;
  claimed_elevation_max_m: MetricValue<number> | null;
  claimed_elevation_min_m: MetricValue<number> | null;
  claimed_vertical_drop_m: MetricValue<number> | null;
}

export interface ComputedDomainMetrics {
  schema_version: string;
  computed_at: string;
  downhill_run_count: number;
  runs_reversed_during_norm: number;
  linear: LinearBreakdown;
  surface: SurfaceBreakdown;
  elevation_min_m: number;
  elevation_max_m: number;
  vertical_amplitude_m: number;
  continuous_vertical_drop: {
    drop_m: number;
    start_elev_m: number;
    end_elev_m: number;
    horizontal_length_m: number;
    chain_run_ids: string[];
  };
  elevation_weighted_mean_m: number;
  elevation_p10_m: number;
  elevation_p50_m: number;
  elevation_p90_m: number;
  pct_above_2000m: number;
  pct_above_2500m: number;
  hypsometry_bins: HypsometryBin[];
  aspect: AspectDistribution;
  slopes: SlopeDistribution;
  lifts: LiftSummary;
  snow: SnowClimatology | null;
  claimed: ClaimedMetrics | null;
}

export interface DomainProfile {
  schema_version: string;
  domain: {
    id: string;
    slug: string;
    name: string;
    aliases: string[];
    kind: DomainKind;
    parent_domain_ids: string[];
    child_domain_ids: string[];
    primary_country_iso2: string | null;
    countries: string[];
    region_names: string[];
    locality: string | null;
    run_convention: RunConvention;
    span_max_m: number;
    is_single_block_3d_eligible: boolean;
    external_ids: {
      osm_ids: string[];
      skimap_ids: string[];
      wikidata_id: string | null;
      websites: string[];
    };
  };
  metrics: ComputedDomainMetrics;
  attributions: string[];
}

export interface BoundsMeters {
  width_x_m: number;
  depth_z_m: number;
  terrain_min_y_m: number;
  terrain_max_y_m: number;
  skiable_min_y_m: number;
  skiable_max_y_m: number;
}

export interface Domain3DPackManifest {
  schema_version: string;
  domain_id: string;
  slug: string;
  name: string;
  primary_country_iso2: string | null;
  countries: string[];
  bounds_m: BoundsMeters;
  recommended_bearing_deg: number;
  heightmap: {
    file: string;
    grid_x: number;
    grid_z: number;
    encoding: string;
    min_elev_m: number;
    max_elev_m: number;
    dem_source: string;
  };
  dem_reconciliation_median_delta_m: number;
  metrics: ComputedDomainMetrics;
  attributions: string[];
}

export interface VectorRun3D {
  id: string;
  name: string | null;
  ref_code: string | null;
  difficulty_raw: string;
  difficulty_normalized: DifficultyTier;
  grooming: GroomingType;
  snowmaking: boolean | null;
  is_catwalk_suspect: boolean;
  overlap_factor: number;
  length_3d_m: number;
  effective_length_3d_m: number;
  vertical_drop_m: number;
  slope_mean_deg: number;
  slope_p90_deg: number;
  slope_max_50m_deg: number;
  aspect_deg: number;
  points: number[];
}

export interface VectorLift3D {
  id: string;
  name: string | null;
  lift_type: LiftType;
  detachable: boolean | null;
  capacity_pph: number | null;
  vertical_rise_m: number;
  length_3d_m: number;
  points: number[];
}

export interface Domain3DVectors {
  schema_version: string;
  runs: VectorRun3D[];
  lifts: VectorLift3D[];
  longest_vertical_chain: {
    drop_m: number;
    start_elev_m: number;
    end_elev_m: number;
    run_ids: string[];
    points: number[];
  };
}

export interface Loaded3DPack {
  manifest: Domain3DPackManifest;
  elevations: Float32Array;
  vectors: Domain3DVectors;
}

export interface SourceStatusRow {
  source_id: string;
  snapshot_id: string;
  fetched_at: string;
  item_count: number;
  license: string;
  attribution: string;
  metadata: Record<string, unknown>;
}

export interface HealthInfo {
  mode: 'local_server' | 'static';
  on_demand_3d: boolean;
  domains_comparable?: number;
}
