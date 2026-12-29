//! Wikidata SPARQL Tier 1 enrichment connector (`REQ-PIPE-06`).
//! Populates optional secondary `ClaimedMetrics` (websites, declared elevations) cleanly cached on disk.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use snowline_core::{Certainty, ClaimedMetrics, MetricValue};

use crate::{IngestError, build_http_client};

pub const WIKIDATA_SPARQL_URL: &str = "https://query.wikidata.org/sparql";
pub const WIKIDATA_ATTRIBUTION: &str = "Wikidata (CC0)";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WikidataRecord {
    pub qid: String,
    pub official_website: Option<String>,
    pub elevations_m: Vec<f64>,
}

pub struct WikidataClient {
    client: reqwest::Client,
    cache_dir: PathBuf,
}

impl WikidataClient {
    pub fn new(cache_dir: impl Into<PathBuf>) -> Result<Self, IngestError> {
        let dir = cache_dir.into();
        fs::create_dir_all(&dir)?;
        Ok(Self {
            client: build_http_client()?,
            cache_dir: dir,
        })
    }

    fn cache_path(&self, qid: &str) -> PathBuf {
        self.cache_dir.join(format!("{qid}.json"))
    }

    /// Fetches Wikidata records for a batch of Q-IDs (e.g. `["Q991331", "Q1206060"]`),
    /// using local disk cache whenever present.
    pub async fn fetch_by_qids(
        &self,
        qids: &[String],
    ) -> Result<HashMap<String, WikidataRecord>, IngestError> {
        let mut results: HashMap<String, WikidataRecord> = HashMap::new();
        let mut missing: Vec<String> = Vec::new();

        for qid in qids {
            if !qid.starts_with('Q') || !qid[1..].chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            let p = self.cache_path(qid);
            if p.is_file()
                && let Ok(text) = fs::read_to_string(&p)
                && let Ok(rec) = serde_json::from_str::<WikidataRecord>(&text)
            {
                results.insert(qid.clone(), rec);
                continue;
            }
            missing.push(qid.clone());
        }

        for chunk in missing.chunks(40) {
            let values = chunk
                .iter()
                .map(|q| format!("wd:{q}"))
                .collect::<Vec<_>>()
                .join(" ");
            let sparql = format!(
                "SELECT ?item ?website ?elev WHERE {{ \
                 VALUES ?item {{ {values} }} \
                 OPTIONAL {{ ?item wdt:P856 ?website. }} \
                 OPTIONAL {{ ?item wdt:P2044 ?elev. }} \
                 }}"
            );

            let resp = self
                .client
                .get(WIKIDATA_SPARQL_URL)
                .query(&[("query", sparql.as_str()), ("format", "json")])
                .header("Accept", "application/sparql-results+json")
                .send()
                .await;

            let Ok(resp) = resp else {
                tracing::warn!("wikidata SPARQL request failed; continuing with partial cache");
                continue;
            };
            if !resp.status().is_success() {
                tracing::warn!(status = %resp.status(), "wikidata SPARQL non-200 status");
                continue;
            }

            let val: serde_json::Value = resp.json().await?;
            let mut batch_map: HashMap<String, WikidataRecord> = chunk
                .iter()
                .map(|q| {
                    (
                        q.clone(),
                        WikidataRecord {
                            qid: q.clone(),
                            official_website: None,
                            elevations_m: Vec::new(),
                        },
                    )
                })
                .collect();

            if let Some(bindings) = val.pointer("/results/bindings").and_then(|b| b.as_array()) {
                for row in bindings {
                    let Some(uri) = row.pointer("/item/value").and_then(|v| v.as_str()) else {
                        continue;
                    };
                    let Some(qid) = uri.rsplit('/').next() else {
                        continue;
                    };
                    let Some(rec) = batch_map.get_mut(qid) else {
                        continue;
                    };
                    if rec.official_website.is_none()
                        && let Some(w) = row.pointer("/website/value").and_then(|v| v.as_str())
                    {
                        rec.official_website = Some(w.to_string());
                    }
                    if let Some(e_str) = row.pointer("/elev/value").and_then(|v| v.as_str())
                        && let Ok(e) = e_str.parse::<f64>()
                        && e.is_finite()
                        && (0.0..=6000.0).contains(&e)
                    {
                        rec.elevations_m.push(e);
                    }
                }
            }

            for (qid, mut rec) in batch_map {
                rec.elevations_m.sort_by(|a, b| a.total_cmp(b));
                rec.elevations_m.dedup_by(|a, b| (*a - *b).abs() < 0.5);
                let _ = fs::write(
                    self.cache_path(&qid),
                    serde_json::to_string_pretty(&rec).unwrap_or_default(),
                );
                results.insert(qid, rec);
            }

            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }

        Ok(results)
    }

    /// Converts a cached `WikidataRecord` into optional secondary `ClaimedMetrics` (`REQ-STD-08`).
    #[must_use]
    pub fn to_claimed_metrics(rec: &WikidataRecord) -> ClaimedMetrics {
        let now = Utc::now();
        let src = vec![format!("wikidata:{}", rec.qid)];
        let claimed_elevation_max_m = rec.elevations_m.last().copied().map(|v| {
            MetricValue::new(
                v,
                "m",
                Certainty::Claimed,
                "wikidata_p2044",
                src.clone(),
                now,
            )
        });
        let claimed_elevation_min_m = if rec.elevations_m.len() >= 2 {
            rec.elevations_m.first().copied().map(|v| {
                MetricValue::new(
                    v,
                    "m",
                    Certainty::Claimed,
                    "wikidata_p2044",
                    src.clone(),
                    now,
                )
            })
        } else {
            None
        };
        ClaimedMetrics {
            claimed_piste_km: None,
            claimed_skiable_acres: None,
            claimed_elevation_max_m,
            claimed_elevation_min_m,
            claimed_vertical_drop_m: None,
        }
    }

    #[must_use]
    pub fn cache_dir(&self) -> &Path {
        &self.cache_dir
    }
}
