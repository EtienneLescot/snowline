// Exact TypeScript mirror of `snowline-core/src/standards/scoring.rs` (`REQ-STD-09`)
// and `compute_above_snowline` (`REQ-STD-04`), verified for numeric parity via Vitest.

import type { CatalogEntry, HypsometryBin } from './types';

export type CriterionId =
  | 'groomed_surface'
  | 'active_terrain'
  | 'effective_linear'
  | 'continuous_vertical_drop'
  | 'elevation_p50'
  | 'snow_days_30cm'
  | 'slope_p90'
  | 'lift_vtmh'
  | 'north_aspect'
  | 'gentle_moderate_share'
  | 'low_catwalk_share'
  | 'fast_lifts_share'
  | 'snowmaking_ratio';

export type ScoringPreset =
  | 'balanced_explorer'
  | 'vertical_and_steep'
  | 'snow_sure'
  | 'mega_domain'
  | 'family_cruiser'
  | 'custom';

export type NormMethod = 'percentile_rank' | 'min_max';

export interface ScoringConfig {
  weights: Partial<Record<CriterionId, number>>;
  normalization: NormMethod;
  minCompletenessPct: number;
}

export interface RankedDomain {
  rank: number;
  entry: CatalogEntry;
  score: number;
  dataCompletenessPct: number;
  normalizedCriteria: Partial<Record<CriterionId, number>>;
  contributions: Partial<Record<CriterionId, number>>;
}

export const PRIMARY_SLIDER_CRITERIA: {
  id: CriterionId;
  labelFr: string;
  labelEn: string;
  color: string;
}[] = [
  { id: 'groomed_surface', labelFr: 'Surface damée', labelEn: 'Groomed Surface', color: '#38bdf8' },
  { id: 'active_terrain', labelFr: 'Terrain actif', labelEn: 'Active Terrain', color: '#0ea5e9' },
  { id: 'effective_linear', labelFr: 'Km utiles 3D', labelEn: 'Effective 3D km', color: '#818cf8' },
  { id: 'continuous_vertical_drop', labelFr: 'Dénivelé continu', labelEn: 'Continuous Drop', color: '#f472b6' },
  { id: 'elevation_p50', labelFr: 'Altitude P50', labelEn: 'Median Elev P50', color: '#a78bfa' },
  { id: 'snow_days_30cm', labelFr: 'Neige (ERA5)', labelEn: 'Snow Days (ERA5)', color: '#67e8f9' },
  { id: 'slope_p90', labelFr: 'Raideur (P90)', labelEn: 'Steepness (P90)', color: '#fb923c' },
  { id: 'lift_vtmh', labelFr: 'Remontées (VTMH)', labelEn: 'Lift Power (VTMH)', color: '#34d399' },
];

export const PRESET_WEIGHTS: Record<Exclude<ScoringPreset, 'custom'>, Partial<Record<CriterionId, number>>> = {
  balanced_explorer: {
    groomed_surface: 25,
    active_terrain: 15,
    effective_linear: 15,
    continuous_vertical_drop: 15,
    elevation_p50: 10,
    snow_days_30cm: 10,
    slope_p90: 5,
    lift_vtmh: 5,
  },
  vertical_and_steep: {
    continuous_vertical_drop: 35,
    slope_p90: 35,
    elevation_p50: 15,
    north_aspect: 15,
  },
  snow_sure: {
    elevation_p50: 30,
    snow_days_30cm: 30,
    north_aspect: 20,
    snowmaking_ratio: 20,
  },
  mega_domain: {
    groomed_surface: 30,
    active_terrain: 25,
    effective_linear: 25,
    lift_vtmh: 20,
  },
  family_cruiser: {
    gentle_moderate_share: 35,
    low_catwalk_share: 20,
    fast_lifts_share: 20,
    groomed_surface: 15,
    snow_days_30cm: 10,
  },
};

function finiteNonNeg(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

export function extractCriterion(entry: CatalogEntry, criterion: CriterionId): number | null {
  switch (criterion) {
    case 'groomed_surface':
      return finiteNonNeg(entry.groomed_surface_3d_ha);
    case 'active_terrain':
      return finiteNonNeg(entry.active_terrain_ha);
    case 'effective_linear':
      return finiteNonNeg(entry.effective_linear_3d_km);
    case 'continuous_vertical_drop':
      return finiteNonNeg(entry.continuous_vertical_drop_m);
    case 'elevation_p50':
      return Number.isFinite(entry.elevation_p50_m) && entry.elevation_p50_m > 0
        ? entry.elevation_p50_m
        : null;
    case 'snow_days_30cm': {
      const v = entry.snow_days_30cm_adjusted ?? entry.snow_days_30cm_raw;
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    case 'slope_p90':
      return finiteNonNeg(entry.slope_p90_deg);
    case 'lift_vtmh':
      return typeof entry.total_vtmh === 'number' &&
        Number.isFinite(entry.total_vtmh) &&
        entry.total_vtmh > 0
        ? entry.total_vtmh
        : null;
    case 'north_aspect':
      return finiteNonNeg(entry.north_aspect_pct);
    case 'gentle_moderate_share':
      return finiteNonNeg(entry.gentle_moderate_pct);
    case 'low_catwalk_share':
      return Number.isFinite(entry.catwalk_ratio_pct)
        ? Math.max(0, Math.min(100, 100 - entry.catwalk_ratio_pct))
        : null;
    case 'fast_lifts_share':
      return finiteNonNeg(entry.pct_fast_lifts);
    case 'snowmaking_ratio':
      return finiteNonNeg(entry.snowmaking_ratio_pct);
  }
}

function partitionPoint(sorted: Float64Array, pred: (x: number) => boolean): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pred(sorted[mid])) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function normalizeSeries(values: (number | null)[], method: NormMethod): (number | null)[] {
  const valid: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v !== null) valid.push(v);
  }
  if (valid.length === 0) return values.map(() => null);

  if (method === 'min_max') {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < valid.length; i++) {
      if (valid[i] < min) min = valid[i];
      if (valid[i] > max) max = valid[i];
    }
    const span = max - min;
    return values.map((v) =>
      v === null ? null : Math.abs(span) < 1e-12 ? 1.0 : Math.max(0, Math.min(1, (v - min) / span)),
    );
  }

  const sorted = Float64Array.from(valid).sort();
  const n = sorted.length;
  if (n === 1) return values.map((v) => (v === null ? null : 1.0));
  const denom = n - 1;

  return values.map((v) => {
    if (v === null) return null;
    const less = partitionPoint(sorted, (x) => x < v);
    const leq = partitionPoint(sorted, (x) => x <= v);
    const equal = Math.max(0, leq - less);
    const midRank = less + 0.5 * Math.max(0, equal - 1);
    return Math.max(0, Math.min(1, midRank / denom));
  });
}

export function rankCatalog(entries: CatalogEntry[], config: ScoringConfig): RankedDomain[] {
  const active: [CriterionId, number][] = [];
  let totalReqWeight = 0;
  for (const [k, w] of Object.entries(config.weights) as [CriterionId, number | undefined][]) {
    if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
      active.push([k, w]);
      totalReqWeight += w;
    }
  }
  if (entries.length === 0 || totalReqWeight <= 1e-12) return [];

  const normMaps = new Map<CriterionId, (number | null)[]>();
  for (const [crit] of active) {
    const raw = entries.map((e) => extractCriterion(e, crit));
    normMaps.set(crit, normalizeSeries(raw, config.normalization));
  }

  const out: RankedDomain[] = [];
  for (let i = 0; i < entries.length; i++) {
    let availW = 0;
    let wSum = 0;
    const normalizedCriteria: Partial<Record<CriterionId, number>> = {};

    for (const [crit, w] of active) {
      const nv = normMaps.get(crit)![i];
      if (nv !== null) {
        availW += w;
        wSum += w * nv;
        normalizedCriteria[crit] = nv;
      }
    }

    const completeness = (100 * availW) / totalReqWeight;
    if (availW <= 1e-12 || completeness + 1e-9 < config.minCompletenessPct) continue;

    const score = (100 * wSum) / availW;
    const contributions: Partial<Record<CriterionId, number>> = {};
    for (const [crit, w] of active) {
      const nv = normalizedCriteria[crit];
      if (nv !== undefined) {
        contributions[crit] = (100 * w * nv) / availW;
      }
    }

    out.push({
      rank: 0,
      entry: entries[i],
      score,
      dataCompletenessPct: completeness,
      normalizedCriteria,
      contributions,
    });
  }

  out.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.entry.slug < b.entry.slug ? -1 : a.entry.slug > b.entry.slug ? 1 : 0;
  });

  for (let i = 0; i < out.length; i++) {
    out[i].rank = i + 1;
  }
  return out;
}

export interface SnowlineSurvival {
  survivingLinearKm: number;
  survivingLinearPct: number;
  survivingSurfaceHa: number;
  survivingSurfacePct: number;
}

export function computeAboveSnowline(
  bins: HypsometryBin[],
  snowlineElevM: number,
): SnowlineSurvival {
  let totalLin = 0;
  let aboveLin = 0;
  let totalSurf = 0;
  let aboveSurf = 0;
  for (const bin of bins) {
    totalLin += bin.effective_linear_3d_m;
    totalSurf += bin.groomed_surface_3d_ha;
    const lo = bin.elev_min_m;
    const hi = bin.elev_max_m;
    const frac =
      snowlineElevM <= lo ? 1 : snowlineElevM >= hi ? 0 : (hi - snowlineElevM) / (hi - lo);
    aboveLin += bin.effective_linear_3d_m * frac;
    aboveSurf += bin.groomed_surface_3d_ha * frac;
  }
  return {
    survivingLinearKm: aboveLin / 1000,
    survivingLinearPct: totalLin > 1e-9 ? Math.max(0, Math.min(100, (100 * aboveLin) / totalLin)) : 0,
    survivingSurfaceHa: aboveSurf,
    survivingSurfacePct:
      totalSurf > 1e-9 ? Math.max(0, Math.min(100, (100 * aboveSurf) / totalSurf)) : 0,
  };
}
