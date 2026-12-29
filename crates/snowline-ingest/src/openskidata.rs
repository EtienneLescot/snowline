//! OpenSkiData Tier 1 global connector (`REQ-PIPE-03`).
//! Uses official daily GeoPackage dumps published at `https://openskidata.org/`.

use std::fs;
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::{
    IngestError, IngestState, RawArtifact, SourceConnector, SourceTier, UpdatePlan,
    build_http_client, sha256_file, write_manifest,
};

pub const OPENSKIDATA_METADATA_URL: &str = "https://tiles.openskimap.org/metadata.json";
pub const OPENSKIDATA_GPKG_URL: &str = "https://tiles.openskimap.org/openskidata.gpkg";
pub const OPENSKIDATA_LICENSE: &str = "ODbL 1.0 (OSM) + Skimap.org + Who's On First + Mapterhorn";
pub const OPENSKIDATA_ATTRIBUTION: &str =
    "© OpenStreetMap contributors (ODbL), OpenSkiData / OpenSkiMap / Skimap.org, Mapterhorn";

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSkiDataMetadata {
    pub version: u32,
    pub format_version: String,
    pub source: OpenSkiDataSourceDates,
    pub counts: serde_json::Value,
    pub files: OpenSkiDataFiles,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSkiDataSourceDates {
    pub open_street_map: OpenSkiDataOsmTimestamp,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSkiDataOsmTimestamp {
    pub data_timestamp: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSkiDataFiles {
    pub geo_package: u64,
}

pub struct OpenSkiDataConnector {
    client: reqwest::Client,
    raw_root: PathBuf,
}

impl OpenSkiDataConnector {
    pub fn new(raw_root: impl Into<PathBuf>) -> Result<Self, IngestError> {
        Ok(Self {
            client: build_http_client()?,
            raw_root: raw_root.into(),
        })
    }

    pub async fn fetch_remote_metadata(&self) -> Result<OpenSkiDataMetadata, IngestError> {
        let resp = self
            .client
            .get(OPENSKIDATA_METADATA_URL)
            .send()
            .await?
            .error_for_status()?;
        Ok(resp.json::<OpenSkiDataMetadata>().await?)
    }

    /// Finds the latest locally ingested `openskidata.gpkg` snapshot on disk.
    pub fn find_latest_local_gpkg(raw_root: &Path) -> Option<(String, PathBuf)> {
        let base = raw_root.join("openskidata");
        let entries = fs::read_dir(&base).ok()?;
        let mut snaps: Vec<(String, PathBuf)> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.path().is_dir())
            .filter_map(|e| {
                let snap = e.file_name().to_string_lossy().to_string();
                let gpkg = e.path().join("openskidata.gpkg");
                if gpkg.is_file() {
                    Some((snap, gpkg))
                } else {
                    None
                }
            })
            .collect();
        snaps.sort_by(|a, b| a.0.cmp(&b.0));
        snaps.pop()
    }
}

#[async_trait]
impl SourceConnector for OpenSkiDataConnector {
    fn id(&self) -> &'static str {
        "openskidata"
    }

    fn tier(&self) -> SourceTier {
        SourceTier::Tier1Global
    }

    fn attribution(&self) -> &'static str {
        OPENSKIDATA_ATTRIBUTION
    }

    async fn check_updates(&self, state: &IngestState) -> Result<UpdatePlan, IngestError> {
        let meta = self.fetch_remote_metadata().await?;
        let snap = meta
            .source
            .open_street_map
            .data_timestamp
            .get(0..10)
            .unwrap_or("latest")
            .to_string();

        let local_gpkg = self
            .raw_root
            .join("openskidata")
            .join(&snap)
            .join("openskidata.gpkg");
        let already_complete = local_gpkg
            .metadata()
            .map(|m| m.len() == meta.files.geo_package)
            .unwrap_or(false);

        if already_complete || state.last_snapshot_id.as_deref() == Some(snap.as_str()) {
            Ok(UpdatePlan {
                snapshot_id: snap,
                needs_download: false,
                reason: "snapshot already present locally with exact byte length".to_string(),
            })
        } else {
            Ok(UpdatePlan {
                snapshot_id: snap,
                needs_download: true,
                reason: format!(
                    "new OpenSkiData {} snapshot ({} bytes)",
                    meta.format_version, meta.files.geo_package
                ),
            })
        }
    }

    async fn fetch(
        &self,
        plan: &UpdatePlan,
        raw_dir: &Path,
    ) -> Result<Vec<RawArtifact>, IngestError> {
        let snap_dir = raw_dir.join("openskidata").join(&plan.snapshot_id);
        fs::create_dir_all(&snap_dir)?;

        let meta = self.fetch_remote_metadata().await?;
        let meta_path = snap_dir.join("metadata.json");
        fs::write(&meta_path, serde_json::to_string_pretty(&meta)?)?;

        let gpkg_path = snap_dir.join("openskidata.gpkg");
        let exists_exact = gpkg_path
            .metadata()
            .map(|m| m.len() == meta.files.geo_package)
            .unwrap_or(false);

        if plan.needs_download && !exists_exact {
            tracing::info!(
                snapshot = %plan.snapshot_id,
                bytes = meta.files.geo_package,
                "downloading openskidata.gpkg"
            );
            let part_path = snap_dir.join("openskidata.gpkg.part");
            let resp = self
                .client
                .get(OPENSKIDATA_GPKG_URL)
                .send()
                .await?
                .error_for_status()?;
            let mut file = tokio::fs::File::create(&part_path).await?;
            let mut stream = resp.bytes_stream();
            while let Some(chunk) = stream.next().await {
                let bytes = chunk?;
                file.write_all(&bytes).await?;
            }
            file.flush().await?;
            drop(file);
            fs::rename(&part_path, &gpkg_path)?;
        } else {
            tracing::info!(
                snapshot = %plan.snapshot_id,
                "openskidata.gpkg already cached with verified size; skipping network download"
            );
        }

        let sha = sha256_file(&gpkg_path)?;
        let artifact = RawArtifact {
            source_id: self.id().to_string(),
            snapshot_id: plan.snapshot_id.clone(),
            local_path: gpkg_path,
            source_url: OPENSKIDATA_GPKG_URL.to_string(),
            sha256: sha,
            license: OPENSKIDATA_LICENSE.to_string(),
            fetched_at: Utc::now(),
            metadata: serde_json::to_value(&meta)?,
        };
        write_manifest(&snap_dir, std::slice::from_ref(&artifact))?;
        Ok(vec![artifact])
    }
}
