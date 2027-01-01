// Catalog integrity & contract tests for the 18 curated comparisons (`REQ-INSP-01`, `T-INSP-01`).

import { describe, expect, it } from 'vitest';
import {
  INSPIRATION_CATEGORIES,
  PRESET_DUELS,
  pickSurpriseComparison,
  type InspirationCategory,
} from './presets';

interface CatalogRowMinimal {
  slug: string;
  has_3d_pack: boolean;
  is_single_block_3d_eligible: boolean;
}

describe('REQ-INSP-01 / T-INSP-01 curated comparison presets & catalog integrity', () => {
  it('defines all 18 unique curated comparisons across all 4 categories with valid FR/EN copy and 2..12 unique slugs', () => {
    expect(PRESET_DUELS).toHaveLength(18);
    expect(INSPIRATION_CATEGORIES).toHaveLength(4);

    const validCategories = new Set<InspirationCategory>(INSPIRATION_CATEGORIES.map((c) => c.id));
    const seenIds = new Set<string>();
    const countsByCategory = new Map<InspirationCategory, number>();

    for (const preset of PRESET_DUELS) {
      expect(preset.id.trim().length).toBeGreaterThan(0);
      expect(seenIds.has(preset.id)).toBe(false);
      seenIds.add(preset.id);

      expect(validCategories.has(preset.category)).toBe(true);
      countsByCategory.set(preset.category, (countsByCategory.get(preset.category) ?? 0) + 1);

      expect(preset.badgeFr.trim().length).toBeGreaterThan(0);
      expect(preset.badgeEn.trim().length).toBeGreaterThan(0);
      expect(preset.titleFr.trim().length).toBeGreaterThan(0);
      expect(preset.titleEn.trim().length).toBeGreaterThan(0);
      expect(preset.subtitleFr.trim().length).toBeGreaterThan(0);
      expect(preset.subtitleEn.trim().length).toBeGreaterThan(0);

      expect(preset.slugs.length).toBeGreaterThanOrEqual(2);
      expect(preset.slugs.length).toBeLessThanOrEqual(12);
      expect(new Set(preset.slugs).size).toBe(preset.slugs.length);
    }

    // Every category has multiple curated comparisons
    for (const cat of INSPIRATION_CATEGORIES) {
      expect(countsByCategory.get(cat.id) ?? 0).toBeGreaterThanOrEqual(4);
    }
  });

  it('verifies 100% of every slug across all 18 presets exists in data/exports/viewer/catalog.json with 3D pack & eligibility', async () => {
    // Load `node:fs` dynamically so browser tsconfig (without @types/node) stays strictly clean
    const fsModuleName: string = 'node:fs';
    const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const catalogUrl = new URL('../../../data/exports/viewer/catalog.json', import.meta.url);
    const raw = JSON.parse(fsMod.readFileSync(catalogUrl, 'utf8')) as CatalogRowMinimal[];

    expect(Array.isArray(raw)).toBe(true);
    expect(raw.length).toBeGreaterThan(1000);

    const bySlug = new Map<string, CatalogRowMinimal>(raw.map((row) => [row.slug, row]));
    const missingOrIneligible: string[] = [];

    for (const preset of PRESET_DUELS) {
      for (const slug of preset.slugs) {
        const entry = bySlug.get(slug);
        if (!entry || entry.has_3d_pack !== true || entry.is_single_block_3d_eligible !== true) {
          missingOrIneligible.push(`${preset.id}:${slug}`);
        }
      }
    }

    expect(missingOrIneligible).toEqual([]);
  });

  it('pickSurpriseComparison always selects a preset different from currentSlugs (order-insensitive)', () => {
    for (const current of PRESET_DUELS) {
      // Pass reversed slug order to verify set-equality exclusion
      const reversed = [...current.slugs].reverse();
      for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
        const picked = pickSurpriseComparison(reversed, () => r);
        expect(picked.id).not.toBe(current.id);
        expect([...picked.slugs].sort()).not.toEqual([...current.slugs].sort());
      }
    }

    // Empty current selection picks cleanly across the full 18-item catalog
    const first = pickSurpriseComparison([], () => 0);
    const last = pickSurpriseComparison([], () => 0.9999);
    expect(first.id).toBe(PRESET_DUELS[0].id);
    expect(last.id).toBe(PRESET_DUELS[PRESET_DUELS.length - 1].id);
  });
});
