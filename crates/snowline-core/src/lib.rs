//! `snowline-core`: canonical ski domain data model, open geospatial standards
//! (`Snowline-Surf v1`, `Snowline-Lin v1`, continuous vertical drop DAG, hypsometry,
//! objective slopes, lift VTMH, ERA5-Land climatology), and deterministic weighted scoring.

pub mod geo_enu;
pub mod model;
pub mod standards;

pub use geo_enu::{EnuPoint, EnuProjector, normalize_downward};
pub use model::*;
pub use standards::{DomainComputationInput, DomainComputationResult, compute_domain_metrics};

/// Semantic version tag of the canonical Snowline schema (`specs/01-data-model-and-standards.md`).
pub const CANONICAL_SCHEMA_VERSION: &str = "canonical-v1";

/// Conversion constant: 1 hectare = 2.471053814671653 acres.
pub const ACRES_PER_HECTARE: f64 = 2.471_053_814_671_653;

/// Conversion constant: 1 meter = 3.280839895013123 feet.
pub const FEET_PER_METER: f64 = 3.280_839_895_013_123;

/// Conversion constant: 1 kilometer = 0.621371192237334 miles.
pub const MILES_PER_KM: f64 = 0.621_371_192_237_334;

/// Core domain errors.
#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("invalid geometry: {0}")]
    InvalidGeometry(String),
    #[error("invalid parameter: {0}")]
    InvalidParameter(String),
    #[error("missing required data: {0}")]
    MissingData(String),
}
