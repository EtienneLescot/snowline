//! Open-Meteo Archive API (ECMWF ERA5-Land) 10-winter snow climatology connector (`REQ-PIPE-05`, `REQ-STD-07`).
//! Uses `0.1°` cell-aligned disk caching (matching ERA5-Land native resolution) and multi-coordinate batch requests.

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use snowline_core::standards::snow::{
    Era5DailyObservation, Hemisphere, SNOW_METHOD_ID, aggregate_era5_probe,
};
use snowline_core::{GeoPoint, SnowClimatology, SnowProbePoint};

use crate::{IngestError, build_http_client};

pub const OPEN_METEO_ARCHIVE_URL: &str = "https://archive-api.open-meteo.com/v1/archive";
pub const OPEN_METEO_ATTRIBUTION: &str = "Open-Meteo / ECMWF ERA5-Land (CC BY 4.0)";
pub const ERA5_START_YEAR: u16 = 2015;
pub const ERA5_END_YEAR: u16 = 2025;

#[derive(Debug, Clone, Deserialize, Serialize)]
struct OpenMeteoArchiveResponse {
    elevation: f64,
    daily: OpenMeteoDaily,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct OpenMeteoDaily {
    time: Vec<String>,
    snowfall_sum: Vec<Option<f64>>,
    snow_depth_max: Vec<Option<f64>>,
    temperature_2m_mean: Vec<Option<f64>>,
    precipitation_sum: Vec<Option<f64>>,
}

pub struct Era5SnowClient {
    client: reqwest::Client,
    cache_dir: PathBuf,
}

impl Era5SnowClient {
    pub fn new(cache_dir: impl Into<PathBuf>) -> Result<Self, IngestError> {
        let dir = cache_dir.into();
        fs::create_dir_all(&dir)?;
        Ok(Self {
            client: build_http_client()?,
            cache_dir: dir,
        })
    }

    /// Rounds coordinates to `0.1°` (~11 km, exact ERA5-Land grid resolution) for cache sharing.
    fn cell_key(lat: f64, lon: f64, hemi: Hemisphere) -> (String, f64, f64) {
        let rlat = (lat * 10.0).round() / 10.0;
        let rlon = (lon * 10.0).round() / 10.0;
        let h = match hemi {
            Hemisphere::North => "N",
            Hemisphere::South => "S",
        };
        (
            format!("{h}_{rlat:.1}_{rlon:.1}_{ERA5_START_YEAR}_{ERA5_END_YEAR}"),
            rlat,
            rlon,
        )
    }

    fn cache_path(&self, key: &str) -> PathBuf {
        self.cache_dir.join(format!("{key}.json"))
    }

    /// Prefetches a set of coordinates in multi-coordinate batches (up to 8 coords per HTTP call),
    /// skipping any cell already present in local disk cache.
    pub async fn prefetch_points(&self, coords: &[(f64, f64)]) -> Result<usize, IngestError> {
        type CellSpec = (String, f64, f64);
        let mut by_hemi: [(Hemisphere, Vec<CellSpec>); 2] = [
            (Hemisphere::North, Vec::new()),
            (Hemisphere::South, Vec::new()),
        ];
        let mut seen: HashSet<String> = HashSet::new();

        for &(lat, lon) in coords {
            let hemi = Hemisphere::from_latitude(lat);
            let (key, rlat, rlon) = Self::cell_key(lat, lon, hemi);
            if !seen.insert(key.clone()) || self.cache_path(&key).is_file() {
                continue;
            }
            let slot = match hemi {
                Hemisphere::North => &mut by_hemi[0].1,
                Hemisphere::South => &mut by_hemi[1].1,
            };
            slot.push((key, rlat, rlon));
        }

        let mut fetched = 0usize;
        for (hemi, cells) in by_hemi {
            if cells.is_empty() {
                continue;
            }
            let (start_date, end_date) = match hemi {
                Hemisphere::North => (
                    format!("{ERA5_START_YEAR}-11-01"),
                    format!("{ERA5_END_YEAR}-04-30"),
                ),
                Hemisphere::South => (
                    format!("{}-05-01", ERA5_START_YEAR + 1),
                    format!("{ERA5_END_YEAR}-10-31"),
                ),
            };

            for chunk in cells.chunks(3) {
                let lats = chunk
                    .iter()
                    .map(|(_, lat, _)| format!("{lat:.2}"))
                    .collect::<Vec<_>>()
                    .join(",");
                let lons = chunk
                    .iter()
                    .map(|(_, _, lon)| format!("{lon:.2}"))
                    .collect::<Vec<_>>()
                    .join(",");

                let mut backoff_s = 15u64;
                let mut success_body: Option<String> = None;
                for attempt in 0..5 {
                    let resp = self
                        .client
                        .get(OPEN_METEO_ARCHIVE_URL)
                        .query(&[
                            ("latitude", lats.as_str()),
                            ("longitude", lons.as_str()),
                            ("start_date", start_date.as_str()),
                            ("end_date", end_date.as_str()),
                            (
                                "daily",
                                "snowfall_sum,snow_depth_max,temperature_2m_mean,precipitation_sum",
                            ),
                            ("timezone", "UTC"),
                        ])
                        .send()
                        .await?;

                    if resp.status().as_u16() == 429 && attempt < 4 {
                        tracing::warn!(
                            attempt,
                            backoff_s,
                            batch_len = chunk.len(),
                            "Open-Meteo 429; backing off"
                        );
                        tokio::time::sleep(std::time::Duration::from_secs(backoff_s)).await;
                        backoff_s = (backoff_s * 2).min(65);
                        continue;
                    }
                    let resp = resp.error_for_status()?;
                    success_body = Some(resp.text().await?);
                    break;
                }

                let Some(text) = success_body else {
                    return Err(IngestError::Source {
                        source_id: "open-meteo-era5".to_string(),
                        message: "exceeded retry budget on Open-Meteo batch request".to_string(),
                    });
                };

                // Open-Meteo returns a single JSON object for 1 coordinate, or a JSON array for >1.
                let items: Vec<OpenMeteoArchiveResponse> = if chunk.len() == 1 {
                    vec![serde_json::from_str(&text)?]
                } else {
                    serde_json::from_str(&text)?
                };

                for ((key, _, _), item) in chunk.iter().zip(items) {
                    let path = self.cache_path(key);
                    let part = path.with_extension("json.part");
                    fs::write(&part, serde_json::to_string(&item)?)?;
                    fs::rename(&part, &path)?;
                    fetched += 1;
                }

                // Polite spacing between multi-coordinate batches
                tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
            }
        }

        Ok(fetched)
    }

    async fn fetch_raw_series(
        &self,
        lat: f64,
        lon: f64,
        hemi: Hemisphere,
    ) -> Result<OpenMeteoArchiveResponse, IngestError> {
        let (key, _, _) = Self::cell_key(lat, lon, hemi);
        let path = self.cache_path(&key);
        if !path.is_file() {
            self.prefetch_points(&[(lat, lon)]).await?;
        }
        let text = fs::read_to_string(&path)?;
        Ok(serde_json::from_str(&text)?)
    }

    /// Fetches 10-winter dual ERA5-Land climatology for one or three elevation probes (`base/mid/summit`)
    /// per `REQ-STD-07`.
    pub async fn fetch_domain_climatology(
        &self,
        probe_targets: &[(String, GeoPoint, f64)],
    ) -> Result<SnowClimatology, IngestError> {
        let coords: Vec<(f64, f64)> = probe_targets
            .iter()
            .map(|(_, pt, _)| (pt.lat, pt.lon))
            .collect();
        self.prefetch_points(&coords).await?;

        let mut probes: Vec<SnowProbePoint> = Vec::with_capacity(probe_targets.len());
        for (label, pt, target_elev_m) in probe_targets {
            let hemi = Hemisphere::from_latitude(pt.lat);
            let raw = self.fetch_raw_series(pt.lat, pt.lon, hemi).await?;
            let mut obs = Vec::with_capacity(raw.daily.time.len());
            for i in 0..raw.daily.time.len() {
                let Ok(date) = NaiveDate::parse_from_str(&raw.daily.time[i], "%Y-%m-%d") else {
                    continue;
                };
                let sf = raw
                    .daily
                    .snowfall_sum
                    .get(i)
                    .and_then(|v| *v)
                    .unwrap_or(0.0);
                let sd = raw
                    .daily
                    .snow_depth_max
                    .get(i)
                    .and_then(|v| *v)
                    .unwrap_or(0.0);
                let tm = raw
                    .daily
                    .temperature_2m_mean
                    .get(i)
                    .and_then(|v| *v)
                    .unwrap_or(0.0);
                let pr = raw.daily.precipitation_sum.get(i).and_then(|v| *v);
                obs.push(Era5DailyObservation {
                    date,
                    snowfall_sum_cm: sf,
                    snow_depth_max_m: sd,
                    temp_mean_c: tm,
                    precipitation_sum_mm: pr,
                });
            }
            probes.push(aggregate_era5_probe(
                label.clone(),
                *target_elev_m,
                raw.elevation,
                hemi,
                &obs,
            ));
        }

        let primary_probe = probes
            .iter()
            .find(|p| p.label == "mid")
            .or_else(|| probes.first())
            .cloned()
            .ok_or_else(|| IngestError::Source {
                source_id: "open-meteo-era5".to_string(),
                message: "no probe targets supplied".to_string(),
            })?;

        Ok(SnowClimatology {
            method_id: SNOW_METHOD_ID.to_string(),
            seasons_count: ERA5_END_YEAR - ERA5_START_YEAR,
            start_year: ERA5_START_YEAR,
            end_year: ERA5_END_YEAR,
            primary_probe,
            probes,
            source_id: "open-meteo-era5".to_string(),
            observed_at: Utc::now(),
        })
    }
}
