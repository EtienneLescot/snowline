//! `snowline-ingest`: extensible `SourceConnector` trait and Tier 1 connectors
//! (`openskidata`, `aws-terrarium-dem`, `open-meteo-era5`, `wikidata`).

pub mod era5;
pub mod openskidata;
pub mod terrarium;
pub mod wikidata;

use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, thiserror::Error)]
pub enum IngestError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("HTTP error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("image decode error: {0}")]
    Image(#[from] image::ImageError),
    #[error("source error ({source_id}): {message}")]
    Source { source_id: String, message: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceTier {
    Tier1Global,
    Tier2Precision,
    Tier3Commercial,
}

/// Immutable raw artifact persisted under `data/raw/<source_id>/<snapshot_id>/`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RawArtifact {
    pub source_id: String,
    pub snapshot_id: String,
    pub local_path: PathBuf,
    pub source_url: String,
    pub sha256: String,
    pub license: String,
    pub fetched_at: DateTime<Utc>,
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IngestState {
    pub last_snapshot_id: Option<String>,
    pub last_fetched_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdatePlan {
    pub snapshot_id: String,
    pub needs_download: bool,
    pub reason: String,
}

/// Pluggable contract implemented by every Snowline data source (`REQ-PIPE-02`).
#[async_trait]
pub trait SourceConnector: Send + Sync {
    fn id(&self) -> &'static str;
    fn tier(&self) -> SourceTier;
    fn attribution(&self) -> &'static str;
    async fn check_updates(&self, state: &IngestState) -> Result<UpdatePlan, IngestError>;
    async fn fetch(
        &self,
        plan: &UpdatePlan,
        raw_dir: &Path,
    ) -> Result<Vec<RawArtifact>, IngestError>;
}

/// Builds a shared HTTP client with polite Snowline User-Agent and timeout.
pub fn build_http_client() -> Result<reqwest::Client, IngestError> {
    Ok(reqwest::Client::builder()
        .user_agent("Snowline/0.1 (https://github.com/snowline/snowline; open-data ski atlas)")
        .timeout(std::time::Duration::from_secs(120))
        .build()?)
}

/// Computes lowercase hex SHA-256 digest of a file in streaming chunks.
pub fn sha256_file(path: &Path) -> Result<String, IngestError> {
    let file = File::open(path)?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

/// Atomically writes a JSON manifest alongside a raw artifact.
pub fn write_manifest(dir: &Path, artifacts: &[RawArtifact]) -> Result<PathBuf, IngestError> {
    fs::create_dir_all(dir)?;
    let manifest_path = dir.join("manifest.json");
    let part_path = dir.join("manifest.json.part");
    let body = serde_json::to_string_pretty(artifacts)?;
    fs::write(&part_path, format!("{body}\n"))?;
    fs::rename(&part_path, &manifest_path)?;
    Ok(manifest_path)
}
