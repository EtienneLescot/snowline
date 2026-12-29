//! `snowline-export`: viewer-agnostic `Domain3DPack v1` contract (`REQ-3D-01`, `REQ-3D-02`),
//! `Uint16` little-endian heightmap encoder/decoder, bilinear sampler, and 3D vector draping.

pub mod builder;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use snowline_core::{
    ComputedDomainMetrics, DifficultyRaw, DifficultyTier, DomainId, GroomingType, LiftId, LiftType,
    RunId,
};

/// Semantic schema version tag of `Domain3DPack v1`.
pub const DOMAIN_3D_PACK_SCHEMA_VERSION: &str = "domain3dpack-v1";
/// Default constant render offset (meters) for ski runs draped onto the heightmap.
pub const RUN_DRAPE_OFFSET_M: f64 = 3.0;
/// Cable height offset at lift terminals (meters).
pub const LIFT_TERMINAL_OFFSET_M: f64 = 4.0;
/// Cable height offset along intermediate lift spans (meters).
pub const LIFT_MIDSPAN_OFFSET_M: f64 = 12.0;

#[derive(Debug, thiserror::Error)]
pub enum ExportError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("DEM sampling error: {0}")]
    Dem(String),
    #[error("invalid heightmap dimensions: expected {expected} samples, got {actual}")]
    InvalidDimensions { expected: usize, actual: usize },
    #[error("invalid heightmap byte length: expected {expected} bytes, got {actual}")]
    InvalidByteLength { expected: usize, actual: usize },
}

/// Exact metric ENU bounds of a 3D terrain block (`REQ-3D-02`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct BoundsMeters {
    pub width_x_m: f64,
    pub depth_z_m: f64,
    pub terrain_min_y_m: f64,
    pub terrain_max_y_m: f64,
    pub skiable_min_y_m: f64,
    pub skiable_max_y_m: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct HeightmapMeta {
    pub file: String,
    pub grid_x: u32,
    pub grid_z: u32,
    pub encoding: String,
    pub min_elev_m: f64,
    pub max_elev_m: f64,
    pub dem_source: String,
}

/// Top-level `manifest.json` inside `packs/<domain_slug>/` (`REQ-3D-02`, `REQ-GEO-00`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Domain3DPackManifest {
    pub schema_version: String,
    pub domain_id: DomainId,
    pub slug: String,
    pub name: String,
    pub primary_country_iso2: Option<String>,
    pub countries: Vec<String>,
    /// Exact WGS84 latitude (decimal degrees) of the `centered_proj` ENU origin `(X=0, Z=0)`.
    #[serde(default)]
    pub origin_lat: f64,
    /// Exact WGS84 longitude (decimal degrees) of the `centered_proj` ENU origin `(X=0, Z=0)`.
    #[serde(default)]
    pub origin_lon: f64,
    pub bounds_m: BoundsMeters,
    pub recommended_bearing_deg: f64,
    pub heightmap: HeightmapMeta,
    /// Median absolute vertical difference (meters) between source run elevations and Terrarium heightmap.
    pub dem_reconciliation_median_delta_m: f64,
    pub metrics: ComputedDomainMetrics,
    pub attributions: Vec<String>,
}

/// Run polyline in Three.js-compatible metric ENU coordinates (`X = East`, `Y = Elevation`, `Z = South`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct VectorRun3D {
    pub id: RunId,
    pub name: Option<String>,
    pub ref_code: Option<String>,
    pub difficulty_raw: DifficultyRaw,
    pub difficulty_normalized: DifficultyTier,
    pub grooming: GroomingType,
    pub snowmaking: Option<bool>,
    pub is_catwalk_suspect: bool,
    pub overlap_factor: f64,
    pub length_3d_m: f64,
    pub effective_length_3d_m: f64,
    pub vertical_drop_m: f64,
    pub slope_mean_deg: f64,
    pub slope_p90_deg: f64,
    pub slope_max_50m_deg: f64,
    pub aspect_deg: f64,
    /// Flat `[x0, y0, z0, x1, y1, z1, ...]` draped onto the heightmap (`+3 m`).
    pub points: Vec<f32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct VectorLift3D {
    pub id: LiftId,
    pub name: Option<String>,
    pub lift_type: LiftType,
    pub detachable: Option<bool>,
    pub capacity_pph: Option<u32>,
    pub vertical_rise_m: f64,
    pub length_3d_m: f64,
    /// Flat `[x0, y0, z0, ...]` draped with terminal (`+4 m`) and midspan (`+12 m`) cable offsets.
    pub points: Vec<f32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct LongestVerticalChain3D {
    pub drop_m: f64,
    pub start_elev_m: f64,
    pub end_elev_m: f64,
    pub run_ids: Vec<RunId>,
    /// Flat `[x0, y0, z0, ...]` draped onto the heightmap (`+4 m`) for animated 3D highlight.
    pub points: Vec<f32>,
}

/// Top-level `vectors.json` inside `packs/<domain_slug>/`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Domain3DVectors {
    pub schema_version: String,
    pub runs: Vec<VectorRun3D>,
    pub lifts: Vec<VectorLift3D>,
    pub longest_vertical_chain: LongestVerticalChain3D,
}

/// Encodes a row-major elevation grid (`grid_z` rows × `grid_x` cols, meters) into
/// `Uint16` little-endian bytes per `REQ-3D-02`.
pub fn encode_heightmap_u16_le(
    elevations_m: &[f64],
    grid_x: u32,
    grid_z: u32,
) -> Result<(Vec<u8>, f64, f64), ExportError> {
    let expected = (grid_x as usize) * (grid_z as usize);
    if elevations_m.len() != expected || expected == 0 {
        return Err(ExportError::InvalidDimensions {
            expected,
            actual: elevations_m.len(),
        });
    }

    let mut min_elev = f64::INFINITY;
    let mut max_elev = f64::NEG_INFINITY;
    for &z in elevations_m {
        min_elev = min_elev.min(z);
        max_elev = max_elev.max(z);
    }
    let span = (max_elev - min_elev).max(1e-6);

    let mut bytes = Vec::with_capacity(expected * 2);
    for &z in elevations_m {
        let norm = ((z - min_elev) / span).clamp(0.0, 1.0);
        let q = (norm * 65_535.0).round() as u16;
        bytes.extend_from_slice(&q.to_le_bytes());
    }
    Ok((bytes, min_elev, max_elev))
}

/// Decodes a `Uint16` little-endian heightmap buffer back into elevations in meters.
pub fn decode_heightmap_u16_le(
    bytes: &[u8],
    grid_x: u32,
    grid_z: u32,
    min_elev_m: f64,
    max_elev_m: f64,
) -> Result<Vec<f64>, ExportError> {
    let expected_samples = (grid_x as usize) * (grid_z as usize);
    let expected_bytes = expected_samples * 2;
    if bytes.len() != expected_bytes {
        return Err(ExportError::InvalidByteLength {
            expected: expected_bytes,
            actual: bytes.len(),
        });
    }
    let span = max_elev_m - min_elev_m;
    let mut out = Vec::with_capacity(expected_samples);
    let (chunks, _) = bytes.as_chunks::<2>();
    for &chunk in chunks {
        let q = u16::from_le_bytes(chunk) as f64;
        out.push(min_elev_m + (q / 65_535.0) * span);
    }
    Ok(out)
}

/// Bilinear elevation sampler over a decoded ENU heightmap centered at `(0, 0)`.
/// Convention: `x_m` in `[-width_x_m/2, +width_x_m/2]` (East),
/// `z_three_m` in `[-depth_z_m/2, +depth_z_m/2]` (South, where row `0` = North `-depth_z_m/2`).
#[must_use]
pub fn sample_heightmap_bilinear(
    elevations_m: &[f64],
    grid_x: u32,
    grid_z: u32,
    width_x_m: f64,
    depth_z_m: f64,
    x_m: f64,
    z_three_m: f64,
) -> f64 {
    let gx = grid_x as usize;
    let gz = grid_z as usize;
    if gx < 2 || gz < 2 || elevations_m.len() < gx * gz {
        return elevations_m.first().copied().unwrap_or(0.0);
    }

    let u = ((x_m + 0.5 * width_x_m) / width_x_m).clamp(0.0, 1.0) * ((gx - 1) as f64);
    let v = ((z_three_m + 0.5 * depth_z_m) / depth_z_m).clamp(0.0, 1.0) * ((gz - 1) as f64);

    let x0 = (u.floor() as usize).min(gx - 2);
    let z0 = (v.floor() as usize).min(gz - 2);
    let tx = u - (x0 as f64);
    let tz = v - (z0 as f64);

    let e00 = elevations_m[z0 * gx + x0];
    let e10 = elevations_m[z0 * gx + x0 + 1];
    let e01 = elevations_m[(z0 + 1) * gx + x0];
    let e11 = elevations_m[(z0 + 1) * gx + x0 + 1];

    let e0 = e00 + (e10 - e00) * tx;
    let e1 = e01 + (e11 - e01) * tx;
    e0 + (e1 - e0) * tz
}

/// Drapes ENU `(x_east, y_north, z_source)` vertices onto the heightmap surface
/// using Three.js `(X=East, Y=Up, Z=-North)` coordinates and returns `(draped_flat_f32, abs_deltas)`.
#[must_use]
pub fn drape_polyline_onto_heightmap(
    enu_points: &[[f64; 3]],
    elevations_m: &[f64],
    grid_x: u32,
    grid_z: u32,
    width_x_m: f64,
    depth_z_m: f64,
    offset_m: f64,
) -> (Vec<f32>, Vec<f64>) {
    let mut flat = Vec::with_capacity(enu_points.len() * 3);
    let mut deltas = Vec::with_capacity(enu_points.len());

    for &[x_east, y_north, z_src] in enu_points {
        let z_three = -y_north;
        let terrain_y = sample_heightmap_bilinear(
            elevations_m,
            grid_x,
            grid_z,
            width_x_m,
            depth_z_m,
            x_east,
            z_three,
        );
        deltas.push((z_src - terrain_y).abs());
        flat.push(x_east as f32);
        flat.push((terrain_y + offset_m) as f32);
        flat.push(z_three as f32);
    }

    (flat, deltas)
}
