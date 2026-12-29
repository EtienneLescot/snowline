//! Deterministic multi-criteria weighted scoring & ranking engine (`REQ-STD-09`).
//! Shared identically by CLI, MCP server, and verified for parity with the TypeScript viewer.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::model::{CatalogEntry, DomainId};

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum CriterionId {
    GroomedSurface,
    ActiveTerrain,
    EffectiveLinear,
    ContinuousVerticalDrop,
    ElevationP50,
    SnowDays30cm,
    SlopeP90,
    LiftVtmh,
    NorthAspect,
    GentleModerateShare,
    LowCatwalkShare,
    FastLiftsShare,
    SnowmakingRatio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ScoringPreset {
    BalancedExplorer,
    VerticalAndSteep,
    SnowSure,
    MegaDomain,
    FamilyCruiser,
}

impl ScoringPreset {
    /// Returns the official canonical weights (`0..100`) for each preset (`REQ-STD-09`).
    #[must_use]
    pub fn weights(self) -> BTreeMap<CriterionId, f64> {
        use CriterionId::*;
        let pairs: &[(CriterionId, f64)] = match self {
            Self::BalancedExplorer => &[
                (GroomedSurface, 25.0),
                (ActiveTerrain, 15.0),
                (EffectiveLinear, 15.0),
                (ContinuousVerticalDrop, 15.0),
                (ElevationP50, 10.0),
                (SnowDays30cm, 10.0),
                (SlopeP90, 5.0),
                (LiftVtmh, 5.0),
            ],
            Self::VerticalAndSteep => &[
                (ContinuousVerticalDrop, 35.0),
                (SlopeP90, 35.0),
                (ElevationP50, 15.0),
                (NorthAspect, 15.0),
            ],
            Self::SnowSure => &[
                (ElevationP50, 30.0),
                (SnowDays30cm, 30.0),
                (NorthAspect, 20.0),
                (SnowmakingRatio, 20.0),
            ],
            Self::MegaDomain => &[
                (GroomedSurface, 30.0),
                (ActiveTerrain, 25.0),
                (EffectiveLinear, 25.0),
                (LiftVtmh, 20.0),
            ],
            Self::FamilyCruiser => &[
                (GentleModerateShare, 35.0),
                (LowCatwalkShare, 20.0),
                (FastLiftsShare, 20.0),
                (GroomedSurface, 15.0),
                (SnowDays30cm, 10.0),
            ],
        };
        pairs.iter().copied().collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum NormMethod {
    PercentileRank,
    MinMax,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ScoringConfig {
    pub weights: BTreeMap<CriterionId, f64>,
    pub normalization: NormMethod,
    /// Minimum share (`0..100`) of active weight whose criterion data must be present (default `70.0`).
    pub min_completeness_pct: f64,
}

impl ScoringConfig {
    #[must_use]
    pub fn from_preset(preset: ScoringPreset) -> Self {
        Self {
            weights: preset.weights(),
            normalization: NormMethod::PercentileRank,
            min_completeness_pct: 70.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RankedDomain {
    pub rank: u32,
    pub domain_id: DomainId,
    pub slug: String,
    pub name: String,
    /// Final weighted score in `[0.0, 100.0]`.
    pub score: f64,
    /// Share (`0.0..100.0`) of total requested weight backed by non-missing data.
    pub data_completeness_pct: f64,
    /// Per-criterion normalized score in `[0.0, 1.0]` (omitted when criterion value was `NA`).
    pub normalized_criteria: BTreeMap<CriterionId, f64>,
    /// Per-criterion points contribution summing to `score`.
    pub contributions: BTreeMap<CriterionId, f64>,
}

/// Extracts raw criterion value from a `CatalogEntry`, returning `None` for missing (`NA`) values.
#[must_use]
pub fn extract_criterion(entry: &CatalogEntry, criterion: CriterionId) -> Option<f64> {
    match criterion {
        CriterionId::GroomedSurface => finite_pos_or_zero(entry.groomed_surface_3d_ha),
        CriterionId::ActiveTerrain => finite_pos_or_zero(entry.active_terrain_ha),
        CriterionId::EffectiveLinear => finite_pos_or_zero(entry.effective_linear_3d_km),
        CriterionId::ContinuousVerticalDrop => finite_pos_or_zero(entry.continuous_vertical_drop_m),
        CriterionId::ElevationP50 => {
            if entry.elevation_p50_m.is_finite() && entry.elevation_p50_m > 0.0 {
                Some(entry.elevation_p50_m)
            } else {
                None
            }
        }
        CriterionId::SnowDays30cm => entry
            .snow_days_30cm_adjusted
            .or(entry.snow_days_30cm_raw)
            .filter(|v| v.is_finite()),
        CriterionId::SlopeP90 => finite_pos_or_zero(entry.slope_p90_deg),
        CriterionId::LiftVtmh => entry.total_vtmh.filter(|v| v.is_finite() && *v > 0.0),
        CriterionId::NorthAspect => finite_pos_or_zero(entry.north_aspect_pct),
        CriterionId::GentleModerateShare => finite_pos_or_zero(entry.gentle_moderate_pct),
        CriterionId::LowCatwalkShare => {
            if entry.catwalk_ratio_pct.is_finite() {
                Some((100.0 - entry.catwalk_ratio_pct).clamp(0.0, 100.0))
            } else {
                None
            }
        }
        CriterionId::FastLiftsShare => finite_pos_or_zero(entry.pct_fast_lifts),
        CriterionId::SnowmakingRatio => finite_pos_or_zero(entry.snowmaking_ratio_pct),
    }
}

fn finite_pos_or_zero(v: f64) -> Option<f64> {
    if v.is_finite() && v >= 0.0 {
        Some(v)
    } else {
        None
    }
}

/// Scores and ranks a slice of `CatalogEntry` deterministically (`REQ-STD-09`).
///
/// Missing (`NA`) values are strictly excluded from the weighted denominator rather than
/// coerced to zero, and `data_completeness_pct` is reported for full transparency.
#[must_use]
pub fn rank_catalog(entries: &[CatalogEntry], config: &ScoringConfig) -> Vec<RankedDomain> {
    let active_weights: Vec<(CriterionId, f64)> = config
        .weights
        .iter()
        .filter(|&(_, &w)| w.is_finite() && w > 0.0)
        .map(|(&c, &w)| (c, w))
        .collect();

    let total_requested_weight: f64 = active_weights.iter().map(|(_, w)| *w).sum();
    if entries.is_empty() || total_requested_weight <= 1e-12 {
        return Vec::new();
    }

    // Precompute normalization statistics per active criterion across all entries with non-NA values.
    let mut norm_maps: BTreeMap<CriterionId, Vec<Option<f64>>> = BTreeMap::new();
    for &(crit, _) in &active_weights {
        let raw_vals: Vec<Option<f64>> =
            entries.iter().map(|e| extract_criterion(e, crit)).collect();
        let normed = normalize_series(&raw_vals, config.normalization);
        norm_maps.insert(crit, normed);
    }

    let mut ranked: Vec<RankedDomain> = Vec::with_capacity(entries.len());

    for (idx, entry) in entries.iter().enumerate() {
        let mut avail_weight = 0.0;
        let mut weighted_sum = 0.0;
        let mut normalized_criteria = BTreeMap::new();

        for &(crit, w) in &active_weights {
            if let Some(norm_v) = norm_maps[&crit][idx] {
                avail_weight += w;
                weighted_sum += w * norm_v;
                normalized_criteria.insert(crit, norm_v);
            }
        }

        let data_completeness_pct = 100.0 * avail_weight / total_requested_weight;
        if avail_weight <= 1e-12 || data_completeness_pct + 1e-9 < config.min_completeness_pct {
            continue;
        }

        let score = 100.0 * weighted_sum / avail_weight;
        let mut contributions = BTreeMap::new();
        for &(crit, w) in &active_weights {
            if let Some(&norm_v) = normalized_criteria.get(&crit) {
                contributions.insert(crit, 100.0 * (w * norm_v) / avail_weight);
            }
        }

        ranked.push(RankedDomain {
            rank: 0,
            domain_id: entry.id.clone(),
            slug: entry.slug.clone(),
            name: entry.name.clone(),
            score,
            data_completeness_pct,
            normalized_criteria,
            contributions,
        });
    }

    // Deterministic descending score sort, tie-breaking by slug ascending.
    ranked.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.slug.cmp(&b.slug))
    });

    for (i, item) in ranked.iter_mut().enumerate() {
        item.rank = (i as u32) + 1;
    }

    ranked
}

fn normalize_series(values: &[Option<f64>], method: NormMethod) -> Vec<Option<f64>> {
    let valid: Vec<f64> = values.iter().filter_map(|&v| v).collect();
    if valid.is_empty() {
        return vec![None; values.len()];
    }

    match method {
        NormMethod::MinMax => {
            let min = valid.iter().copied().fold(f64::INFINITY, f64::min);
            let max = valid.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            let span = max - min;
            values
                .iter()
                .map(|&opt| {
                    opt.map(|v| {
                        if span.abs() < 1e-12 {
                            1.0
                        } else {
                            ((v - min) / span).clamp(0.0, 1.0)
                        }
                    })
                })
                .collect()
        }
        NormMethod::PercentileRank => {
            let mut sorted = valid;
            sorted.sort_by(|a, b| a.total_cmp(b));
            let n = sorted.len();
            if n == 1 {
                return values.iter().map(|opt| opt.map(|_| 1.0)).collect();
            }
            let denom = (n - 1) as f64;
            values
                .iter()
                .map(|&opt| {
                    opt.map(|v| {
                        // Mid-rank percentile for ties: `(count_less + 0.5 * count_equal_other) / (n - 1)`
                        let less = sorted.partition_point(|&x| x < v);
                        let leq = sorted.partition_point(|&x| x <= v);
                        let equal = leq.saturating_sub(less);
                        let mid_rank = (less as f64) + 0.5 * ((equal.saturating_sub(1)) as f64);
                        (mid_rank / denom).clamp(0.0, 1.0)
                    })
                })
                .collect()
        }
    }
}
