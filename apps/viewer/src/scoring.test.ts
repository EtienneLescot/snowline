// Vitest suite verifying exact numeric parity between `scoring.ts` and `snowline-core` Rust,
// NA handling, snowline survival interpolation, and unit conversions (`REQ-STD-09`, `REQ-UX-02`).

import { describe, expect, it } from 'vitest';
import { computeAboveSnowline, PRESET_WEIGHTS, rankCatalog } from './scoring';
import type { CatalogEntry } from './types';
import { fmtAreaHa, fmtElevM, fmtLengthKm } from './units';

function makeEntry(
  slug: string,
  surf: number,
  lin: number,
  drop: number,
  p50: number,
  snowDays: number | null,
  vtmh: number | null,
): CatalogEntry {
  return {
    id: `osd:${slug}`,
    slug,
    name: slug,
    aliases: [],
    kind: 'linked_area',
    parent_domain_ids: [],
    child_domain_ids: [],
    primary_country_iso2: 'FR',
    countries: ['FR'],
    region_names: ['Savoie'],
    locality: null,
    run_convention: 'europe',
    span_max_m: 10000,
    is_single_block_3d_eligible: true,
    has_3d_pack: true,
    downhill_run_count: 50,
    lift_count: 20,
    groomed_surface_3d_ha: surf,
    active_terrain_ha: surf * 3,
    effective_linear_3d_km: lin,
    raw_linear_3d_km: lin * 1.1,
    elevation_min_m: p50 - drop * 0.5,
    elevation_max_m: p50 + drop * 0.5,
    elevation_p50_m: p50,
    pct_above_2000m: 70,
    continuous_vertical_drop_m: drop,
    slope_p90_deg: 24,
    gentle_moderate_pct: 60,
    catwalk_ratio_pct: 8,
    north_aspect_pct: 45,
    pct_fast_lifts: 60,
    total_vtmh: vtmh,
    snowmaking_ratio_pct: 40,
    snow_days_30cm_adjusted: snowDays,
    snow_days_30cm_raw: snowDays,
    snowfall_mean_cm_adjusted: snowDays !== null ? snowDays * 3 : null,
    era5_grid_elevation_m: 1800,
    hypsometry_bins: [],
  };
}

describe('REQ-STD-09 scoring parity with snowline-core Rust', () => {
  it('excludes NA from denominator and reports exact completeness %', () => {
    const alpha = makeEntry('alpha', 500, 150, 1500, 2400, 120, 20_000_000);
    const beta = makeEntry('beta', 800, 200, 1800, 2600, null, null);
    const weights = {
      groomed_surface: 25,
      continuous_vertical_drop: 25,
      snow_days_30cm: 25,
      lift_vtmh: 25,
    };

    const loose = rankCatalog([alpha, beta], {
      weights,
      normalization: 'min_max',
      minCompletenessPct: 40,
    });
    expect(loose).toHaveLength(2);
    expect(loose[0].entry.slug).toBe('beta');
    expect(loose[0].score).toBeCloseTo(100.0, 6);
    expect(loose[0].dataCompletenessPct).toBeCloseTo(50.0, 6);

    const strict = rankCatalog([alpha, beta], {
      weights,
      normalization: 'min_max',
      minCompletenessPct: 70,
    });
    expect(strict).toHaveLength(1);
    expect(strict[0].entry.slug).toBe('alpha');
  });

  it('breaks ties deterministically by slug ascending and sums contributions to score', () => {
    const zebra = makeEntry('zebra', 300, 100, 1000, 2000, 90, 5_000_000);
    const alpe = makeEntry('alpe', 300, 100, 1000, 2000, 90, 5_000_000);
    const giant = makeEntry('giant', 1500, 500, 2000, 2500, 150, 50_000_000);

    const ranked = rankCatalog([zebra, alpe, giant], {
      weights: PRESET_WEIGHTS.balanced_explorer,
      normalization: 'percentile_rank',
      minCompletenessPct: 70,
    });
    expect(ranked.map((r) => r.entry.slug)).toEqual(['giant', 'alpe', 'zebra']);
    for (const r of ranked) {
      const sum = Object.values(r.contributions).reduce((a, b) => a + (b ?? 0), 0);
      expect(sum).toBeCloseTo(r.score, 6);
    }
  });
});

describe('REQ-STD-04 snowline survival interpolation', () => {
  it('interpolates surviving surface and linear km cleanly across 200m bins', () => {
    const surv = computeAboveSnowline(
      [
        { elev_min_m: 1600, elev_max_m: 1800, effective_linear_3d_m: 1000, groomed_surface_3d_ha: 10 },
        { elev_min_m: 1800, elev_max_m: 2000, effective_linear_3d_m: 2000, groomed_surface_3d_ha: 20 },
        { elev_min_m: 2000, elev_max_m: 2200, effective_linear_3d_m: 2000, groomed_surface_3d_ha: 20 },
      ],
      1900,
    );
    expect(surv.survivingSurfacePct).toBeCloseTo(60.0, 5);
    expect(surv.survivingLinearKm).toBeCloseTo(3.0, 5);
  });
});

describe('REQ-UX-02 units and NA formatting', () => {
  it('formats NA as em-dash and supports metric / imperial / dual', () => {
    expect(fmtAreaHa(null, 'metric', 'fr')).toBe('—');
    expect(fmtElevM(undefined, 'imperial', 'en')).toBe('—');
    expect(fmtAreaHa(100, 'imperial', 'en')).toBe('247 ac');
    expect(fmtLengthKm(100, 'dual', 'en')).toContain('100 km');
    expect(fmtLengthKm(100, 'dual', 'en')).toContain('62 mi');
  });
});
