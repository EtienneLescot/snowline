//! ERA5-Land 10-winter snow climatology aggregator with transparent raw + P50-adjusted
//! dual values (`REQ-STD-07`).

use std::collections::BTreeMap;

use chrono::{Datelike, NaiveDate};

use crate::model::SnowProbePoint;

pub const SNOW_METHOD_ID: &str = "era5_land_10y_dual_v1";
/// Standard atmospheric lapse rate: `-0.65 °C` per `100 m` of elevation gain.
pub const ADIABATIC_LAPSE_RATE_C_PER_M: f64 = -0.0065;

/// Single daily observation from Open-Meteo ERA5-Land archive.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Era5DailyObservation {
    pub date: NaiveDate,
    pub snowfall_sum_cm: f64,
    pub snow_depth_max_m: f64,
    pub temp_mean_c: f64,
    /// Optional total daily precipitation (mm) used for rain↔snow reclassification at target elevation.
    pub precipitation_sum_mm: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hemisphere {
    North,
    South,
}

impl Hemisphere {
    #[must_use]
    pub fn from_latitude(lat_deg: f64) -> Self {
        if lat_deg >= 0.0 {
            Self::North
        } else {
            Self::South
        }
    }
}

/// Maps a date into its winter season year if it falls inside the ski winter window,
/// or `None` if off-season.
/// - North: Nov 1 (year Y) .. Apr 30 (year Y+1) -> season key `Y`
/// - South: May 1 (year Y) .. Oct 31 (year Y)   -> season key `Y`
fn winter_season_key(date: NaiveDate, hemisphere: Hemisphere) -> Option<(i32, bool)> {
    let m = date.month();
    let y = date.year();
    match hemisphere {
        Hemisphere::North => match m {
            11 => Some((y, false)),
            12 => Some((y, true)),
            1..=3 => Some((y - 1, true)),
            4 => Some((y - 1, false)),
            _ => None,
        },
        Hemisphere::South => match m {
            5 => Some((y, false)),
            6..=9 => Some((y, true)),
            10 => Some((y, false)),
            _ => None,
        },
    }
}

#[derive(Default)]
struct SeasonAcc {
    raw_snowfall_cm: f64,
    raw_days_30cm: u32,
    raw_days_50cm: u32,
    core_temp_sum_c: f64,
    core_temp_days: u32,
    adj_snowfall_cm: f64,
    adj_days_30cm: u32,
    /// Simple degree-day snowpack proxy (meters) when adjusting for large elevation bias.
    adj_pack_m: f64,
}

/// Aggregates a multi-year daily ERA5-Land time series into a transparent `SnowProbePoint`
/// containing both raw ERA5 values and adiabatic lapse-rate adjusted estimates at `target_elevation_m`.
#[must_use]
pub fn aggregate_era5_probe(
    label: impl Into<String>,
    target_elevation_m: f64,
    era5_grid_elevation_m: f64,
    hemisphere: Hemisphere,
    observations: &[Era5DailyObservation],
) -> SnowProbePoint {
    let elevation_bias_m = target_elevation_m - era5_grid_elevation_m;
    let delta_temp_c = ADIABATIC_LAPSE_RATE_C_PER_M * elevation_bias_m;

    let mut seasons: BTreeMap<i32, SeasonAcc> = BTreeMap::new();

    for obs in observations {
        let Some((season_y, is_core_winter)) = winter_season_key(obs.date, hemisphere) else {
            continue;
        };
        let acc = seasons.entry(season_y).or_default();

        let raw_snow = obs.snowfall_sum_cm.max(0.0);
        acc.raw_snowfall_cm += raw_snow;
        if obs.snow_depth_max_m >= 0.30 {
            acc.raw_days_30cm += 1;
        }
        if obs.snow_depth_max_m >= 0.50 {
            acc.raw_days_50cm += 1;
        }
        if is_core_winter {
            acc.core_temp_sum_c += obs.temp_mean_c;
            acc.core_temp_days += 1;
        }

        // Lapse-rate adjusted temperature & daily rain/snow reclassification around 0°C.
        let adj_temp = obs.temp_mean_c + delta_temp_c;
        let adj_daily_snow_cm = if elevation_bias_m.abs() < 25.0 {
            raw_snow
        } else if let Some(precip_mm) = obs.precipitation_sum_mm {
            // Smooth rain-to-snow transition between +2°C (0% snow) and -1°C (100% snow).
            let snow_frac = ((2.0 - adj_temp) / 3.0).clamp(0.0, 1.0);
            // 1 mm SWE ≈ 1.0 cm fresh snow at alpine density (~100 kg/m³)
            let reclassified = precip_mm.max(0.0) * snow_frac;
            if elevation_bias_m > 0.0 {
                raw_snow.max(reclassified)
            } else {
                raw_snow.min(reclassified)
            }
        } else if adj_temp <= 0.5 {
            raw_snow
        } else {
            raw_snow * ((2.5 - adj_temp) / 2.0).clamp(0.0, 1.0)
        };

        acc.adj_snowfall_cm += adj_daily_snow_cm;

        // Simple degree-day snowpack delta relative to raw snowpack:
        // If elevation bias is small, trust ERA5 snow_depth_max directly; otherwise evolve proxy.
        if elevation_bias_m.abs() < 25.0 {
            if obs.snow_depth_max_m >= 0.30 {
                acc.adj_days_30cm += 1;
            }
        } else {
            // Accumulate compacted snow (~0.65x fresh depth) and apply degree-day melt (0.015 m / °C-day > 0°C).
            let melt_m = if adj_temp > 0.0 {
                0.015 * adj_temp
            } else {
                0.0
            };
            acc.adj_pack_m =
                (acc.adj_pack_m + (adj_daily_snow_cm / 100.0) * 0.65 - melt_m).max(0.0);
            let effective_pack_m = if elevation_bias_m > 0.0 {
                obs.snow_depth_max_m.max(acc.adj_pack_m)
            } else {
                obs.snow_depth_max_m.min(acc.adj_pack_m)
            };
            if effective_pack_m >= 0.30 {
                acc.adj_days_30cm += 1;
            }
        }
    }

    let n = seasons.len() as f64;
    if seasons.is_empty() {
        return SnowProbePoint {
            label: label.into(),
            target_elevation_m,
            era5_grid_elevation_m,
            elevation_bias_m,
            season_snowfall_mean_cm: 0.0,
            season_snowfall_p20_cm: 0.0,
            season_snowfall_p80_cm: 0.0,
            days_snow_depth_gt_30cm: 0.0,
            days_snow_depth_gt_50cm: 0.0,
            winter_temp_mean_c: 0.0,
            adjusted_winter_temp_mean_c: delta_temp_c,
            adjusted_snowfall_mean_cm: 0.0,
            adjusted_days_snow_depth_gt_30cm: 0.0,
        };
    }

    let mut raw_snowfalls: Vec<f64> = seasons.values().map(|s| s.raw_snowfall_cm).collect();
    raw_snowfalls.sort_by(|a, b| a.total_cmp(b));

    let season_snowfall_mean_cm = raw_snowfalls.iter().sum::<f64>() / n;
    let season_snowfall_p20_cm = quantile_sorted(&raw_snowfalls, 0.20);
    let season_snowfall_p80_cm = quantile_sorted(&raw_snowfalls, 0.80);

    let days_snow_depth_gt_30cm = seasons
        .values()
        .map(|s| s.raw_days_30cm as f64)
        .sum::<f64>()
        / n;
    let days_snow_depth_gt_50cm = seasons
        .values()
        .map(|s| s.raw_days_50cm as f64)
        .sum::<f64>()
        / n;

    let total_core_days: u32 = seasons.values().map(|s| s.core_temp_days).sum();
    let winter_temp_mean_c = if total_core_days > 0 {
        seasons.values().map(|s| s.core_temp_sum_c).sum::<f64>() / (total_core_days as f64)
    } else {
        0.0
    };
    let adjusted_winter_temp_mean_c = winter_temp_mean_c + delta_temp_c;
    let adjusted_snowfall_mean_cm = seasons.values().map(|s| s.adj_snowfall_cm).sum::<f64>() / n;
    let adjusted_days_snow_depth_gt_30cm = seasons
        .values()
        .map(|s| s.adj_days_30cm as f64)
        .sum::<f64>()
        / n;

    SnowProbePoint {
        label: label.into(),
        target_elevation_m,
        era5_grid_elevation_m,
        elevation_bias_m,
        season_snowfall_mean_cm,
        season_snowfall_p20_cm,
        season_snowfall_p80_cm,
        days_snow_depth_gt_30cm,
        days_snow_depth_gt_50cm,
        winter_temp_mean_c,
        adjusted_winter_temp_mean_c,
        adjusted_snowfall_mean_cm,
        adjusted_days_snow_depth_gt_30cm,
    }
}

fn quantile_sorted(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let pos = q.clamp(0.0, 1.0) * ((sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    let frac = pos - (lo as f64);
    sorted[lo] + (sorted[hi] - sorted[lo]) * frac
}
