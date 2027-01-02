// Unit & real-catalog integration tests for Tier 1 Local Landmarks & Tier 2 OSM Landmarks
// (`REQ-LMK-01`, `REQ-LMK-02`, `T-LMK-01`, SDD v1.6.3).

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanLiftPeakName,
  extractLocalLandmarks,
  filterAndMergeOsmLandmarks,
  type DomainLandmark3D,
} from './landmarks';
import {
  buildOverpassLandmarksQuery,
  clearLandmarksCache,
  fetchOsmLandmarksForDomain,
  LANDMARKS_CACHE_PREFIX,
} from '../services/landmarksApi';
import type {
  CatalogEntry,
  Domain3DPackManifest,
  Domain3DVectors,
  Loaded3DPack,
} from '../types';

async function readJsonFromRepo<T>(relativeFromGeoDir: string): Promise<T> {
  // Dynamic import keeps browser tsconfig (without @types/node) strictly clean
  const fsModuleName: string = 'node:fs';
  const fsMod = (await import(/* @vite-ignore */ fsModuleName)) as {
    readFileSync: (path: URL, encoding: string) => string;
  };
  const fileUrl = new URL(relativeFromGeoDir, import.meta.url);
  return JSON.parse(fsMod.readFileSync(fileUrl, 'utf8')) as T;
}

async function loadRealPackFixture(slug: string): Promise<Loaded3DPack> {
  const manifest = await readJsonFromRepo<Domain3DPackManifest>(
    `../../../../data/exports/viewer/packs/${slug}/manifest.json`,
  );
  const vectors = await readJsonFromRepo<Domain3DVectors>(
    `../../../../data/exports/viewer/packs/${slug}/vectors.json`,
  );
  const gridX = manifest.heightmap.grid_x;
  const gridZ = manifest.heightmap.grid_z;
  const midElev = (manifest.bounds_m.skiable_min_y_m + manifest.bounds_m.skiable_max_y_m) * 0.5;
  const elevations = new Float32Array(gridX * gridZ);
  elevations.fill(midElev);
  return { manifest, elevations, vectors };
}

function makeSyntheticPack(opts: {
  slug: string;
  name: string;
  originLat?: number;
  originLon?: number;
  widthXM?: number;
  depthZM?: number;
  minY?: number;
  maxY?: number;
  runs?: Domain3DVectors['runs'];
  lifts?: Domain3DVectors['lifts'];
}): Loaded3DPack {
  const gridX = 4;
  const gridZ = 4;
  const minY = opts.minY ?? 1500;
  const maxY = opts.maxY ?? 3400;
  const elevations = new Float32Array(gridX * gridZ);
  elevations.fill((minY + maxY) * 0.5);

  const manifest: Domain3DPackManifest = {
    schema_version: 'domain3dpack-v1',
    domain_id: `id:${opts.slug}`,
    slug: opts.slug,
    name: opts.name,
    primary_country_iso2: 'FR',
    countries: ['FR'],
    bounds_m: {
      width_x_m: opts.widthXM ?? 20_000,
      depth_z_m: opts.depthZM ?? 20_000,
      terrain_min_y_m: minY - 200,
      terrain_max_y_m: maxY + 300,
      skiable_min_y_m: minY,
      skiable_max_y_m: maxY,
    },
    recommended_bearing_deg: 0,
    heightmap: {
      file: 'heightmap.bin',
      grid_x: gridX,
      grid_z: gridZ,
      encoding: 'u16_le',
      min_elev_m: minY - 200,
      max_elev_m: maxY + 300,
      dem_source: 'terrarium',
    },
    dem_reconciliation_median_delta_m: 0,
    origin_lat: opts.originLat,
    origin_lon: opts.originLon,
    metrics: {} as Domain3DPackManifest['metrics'],
    attributions: [],
  };

  return {
    manifest,
    elevations,
    vectors: {
      schema_version: 'domain3dpack-v1',
      runs: opts.runs ?? [],
      lifts: opts.lifts ?? [],
      longest_vertical_chain: {
        drop_m: maxY - minY,
        start_elev_m: maxY,
        end_elev_m: minY,
        run_ids: [],
        points: [],
      },
    },
  };
}

function makeSimpleRun(id: string, x0: number, z0: number, x1: number, z1: number, y0 = 2600, y1 = 1800) {
  return {
    id,
    name: id,
    ref_code: null,
    difficulty_raw: 'intermediate',
    difficulty_normalized: 't3_intermediate' as const,
    grooming: 'classic' as const,
    snowmaking: null,
    is_catwalk_suspect: false,
    overlap_factor: 1,
    length_3d_m: 1500,
    effective_length_3d_m: 1500,
    vertical_drop_m: Math.abs(y0 - y1),
    slope_mean_deg: 18,
    slope_p90_deg: 24,
    slope_max_50m_deg: 28,
    aspect_deg: 0,
    points: [x0, y0, z0, (x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5, x1, y1, z1],
  };
}

function makeSimpleLift(
  id: string,
  name: string,
  liftType: Domain3DVectors['lifts'][number]['lift_type'],
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
) {
  return {
    id,
    name,
    lift_type: liftType,
    detachable: true,
    capacity_pph: 2400,
    vertical_rise_m: Math.abs(y1 - y0),
    length_3d_m: Math.hypot(x1 - x0, y1 - y0, z1 - z0),
    points: [x0, y0, z0, x1, y1, z1],
  };
}

afterEach(() => {
  clearLandmarksCache();
  vi.restoreAllMocks();
});

describe('REQ-LMK-01 / T-LMK-01 cleanLiftPeakName', () => {
  it('strips multi-language technical lift affixes, numerals, and comma aliases cleanly', () => {
    expect(cleanLiftPeakName('Télécabine de la Grande Motte')).toBe('Grande Motte');
    expect(cleanLiftPeakName('Téléphérique de la Cime Caron')).toBe('Cime Caron');
    expect(cleanLiftPeakName('Télésiège débrayable du Mont Vallon #4')).toBe('Mont Vallon');
    expect(cleanLiftPeakName("Télécabine d'Orelle-Caron")).toBe('Orelle-Caron');
    expect(cleanLiftPeakName('Funitel Péclet')).toBe('Péclet');
    expect(cleanLiftPeakName('Aiguille Rouge')).toBe('Aiguille Rouge');
    expect(cleanLiftPeakName('Roche de Mio 2')).toBe('Roche de Mio');
    expect(cleanLiftPeakName('Transarc II')).toBe('Transarc');
    expect(cleanLiftPeakName('Vallugabahn II')).toBe('Valluga');
    expect(cleanLiftPeakName('Funivia del Plateau Rosa, Plateau Rosa cableway')).toBe('Plateau Rosa');
    expect(cleanLiftPeakName('Trockener Steg - Klein Matterhorn Glacier Ride')).toBe('Klein Matterhorn');
    expect(cleanLiftPeakName('Gant - Hohtälli')).toBe('Hohtälli');
    expect(cleanLiftPeakName('Skyline Express Lift')).toBe('Skyline');
    expect(cleanLiftPeakName('Chairlift Mont Joly (TSD6)')).toBe('Mont Joly');
  });

  it('rejects generic, numeric, and beginner surface lift junk names', () => {
    expect(cleanLiftPeakName('Tapis Baby 1')).toBeNull();
    expect(cleanLiftPeakName('Magic Carpet')).toBeNull();
    expect(cleanLiftPeakName('Gondola 1')).toBeNull();
    expect(cleanLiftPeakName('TSD6 Express')).toBeNull();
    expect(cleanLiftPeakName('Liaison Nord')).toBeNull();
    expect(cleanLiftPeakName('Village')).toBeNull();
    expect(cleanLiftPeakName('123')).toBeNull();
    expect(cleanLiftPeakName('  ')).toBeNull();
  });
});

describe('REQ-LMK-01 / T-LMK-01 extractLocalLandmarks on real catalog.json & 3D packs', () => {
  it('extracts the exact 5 clean sectors of Les Trois Vallées with ZERO Val Thorens - Orelle duplicate', async () => {
    const catalog = await readJsonFromRepo<CatalogEntry[]>('../../../../data/exports/viewer/catalog.json');
    const catalogById = new Map(catalog.map((c) => [c.id, c]));
    const entry = catalog.find((c) => c.slug === 'les-trois-vallees-fr');
    expect(entry).toBeDefined();

    const pack = await loadRealPackFixture('les-trois-vallees-fr');
    const landmarks = extractLocalLandmarks(pack, entry, catalog, catalogById);

    const sectors = landmarks.filter((l) => l.kind === 'sector');
    const sectorNames = sectors.map((s) => s.name);

    expect(sectorNames).toHaveLength(5);
    expect(sectorNames).toEqual(
      expect.arrayContaining(['Courchevel', 'Méribel', 'Val Thorens', 'Les Ménuires', 'Orelle']),
    );
    expect(sectorNames).not.toContain('Val Thorens - Orelle');

    for (const s of sectors) {
      expect(s.priority).toBeGreaterThanOrEqual(100);
      expect(s.priority).toBeLessThanOrEqual(150);
      expect(s.source).toBe('catalog');
      expect(s.elevM).toBeGreaterThan(1000);
    }

    // Lift peaks capped at 3 and well spaced >= 1200 m
    const peaks = landmarks.filter((l) => l.kind === 'peak');
    expect(peaks.length).toBeGreaterThan(0);
    expect(peaks.length).toBeLessThanOrEqual(3);
    for (let i = 0; i < peaks.length; i++) {
      expect(peaks[i].priority).toBeGreaterThanOrEqual(40);
      expect(peaks[i].priority).toBeLessThanOrEqual(75);
      for (let j = i + 1; j < peaks.length; j++) {
        expect(Math.hypot(peaks[i].xM - peaks[j].xM, peaks[i].zM - peaks[j].zM)).toBeGreaterThanOrEqual(
          1200,
        );
      }
    }
  });

  it('extracts clean sectors for Les Portes du Soleil with ZERO composite aggregate duplicate or off-domain leak', async () => {
    const catalog = await readJsonFromRepo<CatalogEntry[]>('../../../../data/exports/viewer/catalog.json');
    const catalogById = new Map(catalog.map((c) => [c.id, c]));
    const entry = catalog.find((c) => c.slug === 'les-portes-du-soleil-ch');
    expect(entry).toBeDefined();

    const pack = await loadRealPackFixture('les-portes-du-soleil-ch');
    const landmarks = extractLocalLandmarks(pack, entry, catalog, catalogById);

    const sectors = landmarks.filter((l) => l.kind === 'sector');
    const sectorNames = sectors.map((s) => s.name);

    expect(sectorNames).toEqual(
      expect.arrayContaining([
        'Avoriaz',
        'Les Gets',
        'Châtel',
        'Morzine',
        'Champéry',
        'Morgins',
        'Montriond',
        'Torgon',
        'Abondance',
      ]),
    );
    expect(sectorNames).not.toContain('Champéry – Les Crosets – Champoussin – Morgins');
    expect(sectorNames).not.toContain('Praz de Lys Sommand');

    // Enforce >= 850 m minimum spacing between every sector pair
    for (let i = 0; i < sectors.length; i++) {
      for (let j = i + 1; j < sectors.length; j++) {
        expect(Math.hypot(sectors[i].xM - sectors[j].xM, sectors[i].zM - sectors[j].zM)).toBeGreaterThanOrEqual(
          850,
        );
      }
    }
  });

  it('extracts Grande Motte lift peak on Tignes - Val d\'Isère and Aiguille Rouge on Paradiski', async () => {
    const catalog = await readJsonFromRepo<CatalogEntry[]>('../../../../data/exports/viewer/catalog.json');
    const catalogById = new Map(catalog.map((c) => [c.id, c]));

    const tignesEntry = catalog.find((c) => c.slug === 'tignes-val-d-isere-fr');
    const tignesPack = await loadRealPackFixture('tignes-val-d-isere-fr');
    const tignesLandmarks = extractLocalLandmarks(tignesPack, tignesEntry, catalog, catalogById);
    expect(tignesLandmarks.some((l) => l.kind === 'peak' && l.name === 'Grande Motte')).toBe(true);

    const paradiskiEntry = catalog.find((c) => c.slug === 'paradiski-fr');
    const paradiskiPack = await loadRealPackFixture('paradiski-fr');
    const paradiskiLandmarks = extractLocalLandmarks(paradiskiPack, paradiskiEntry, catalog, catalogById);
    const paradiskiSectors = paradiskiLandmarks.filter((l) => l.kind === 'sector').map((l) => l.name);
    expect(paradiskiSectors).toEqual(expect.arrayContaining(['La Plagne', 'Les Arcs']));
    expect(paradiskiSectors).not.toContain('Sainte-Foy Tarentaise');
    expect(paradiskiLandmarks.some((l) => l.kind === 'peak' && l.name === 'Aiguille Rouge')).toBe(true);
  });

  it('adds entry.locality fallback village (priority 65) ONLY when uncovered by sectors and distinct from entry.name', () => {
    const pack = makeSyntheticPack({
      slug: 'grand-domaine-fr',
      name: 'Le Grand Domaine',
      originLat: 45.46,
      originLon: 6.44,
      lifts: [
        makeSimpleLift('l1', 'Télécabine de Pierrafort', 'gondola', 200, 1400, -100, 1400, 2100, 400),
        makeSimpleLift('l2', 'Altispace', 'chair_lift', 260, 1410, -120, 1100, 1950, -700),
      ],
    });
    const entry = {
      id: 'id:grand-domaine-fr',
      slug: 'grand-domaine-fr',
      name: 'Le Grand Domaine',
      kind: 'standalone',
      parent_domain_ids: [],
      child_domain_ids: [],
      locality: 'Valmorel',
      downhill_run_count: 60,
    } as unknown as CatalogEntry;

    const landmarks = extractLocalLandmarks(pack, entry, [entry], new Map([[entry.id, entry]]));
    const fallback = landmarks.find((l) => l.id === 'local:locality');
    expect(fallback).toBeDefined();
    expect(fallback?.name).toBe('Valmorel');
    expect(fallback?.kind).toBe('village');
    expect(fallback?.priority).toBe(65);
    expect(Math.hypot(fallback!.xM - 230, fallback!.zM - -110)).toBeLessThan(100);

    // Same name as entry.name -> suppressed
    const sameNameEntry = { ...entry, locality: 'Le Grand Domaine' } as unknown as CatalogEntry;
    const landmarksSame = extractLocalLandmarks(
      pack,
      sameNameEntry,
      [sameNameEntry],
      new Map([[sameNameEntry.id, sameNameEntry]]),
    );
    expect(landmarksSame.find((l) => l.id === 'local:locality')).toBeUndefined();
  });
});

describe('REQ-LMK-02 / T-LMK-01 filterAndMergeOsmLandmarks', () => {
  it('strictly rejects off-domain valley towns (> 950 m from pistes) while keeping Tignes, Val-d\'Isère, Zermatt, Cervinia & Matterhorn without duplicates', () => {
    const pack = makeSyntheticPack({
      slug: 'alpine-test',
      name: 'Alpine Test',
      originLat: 45.46,
      originLon: 6.96,
      widthXM: 24_000,
      depthZM: 24_000,
      minY: 1550,
      maxY: 3850,
      runs: [
        makeSimpleRun('r-tignes', -3000, -1000, -2800, -800, 2900, 2100),
        makeSimpleRun('r-valdisere', 2500, 1200, 2700, 1400, 2800, 1850),
        makeSimpleRun('r-zermatt', -1200, -3500, -1000, -3200, 3100, 1620),
        makeSimpleRun('r-cervinia', 1800, 4200, 2000, 4400, 3200, 2050),
      ],
      lifts: [
        makeSimpleLift('l-courchevel', 'Verdons', 'gondola', 5000, 1850, -5000, 5200, 2500, -4800),
      ],
    });

    const local: DomainLandmark3D[] = [
      {
        id: 'sector:courchevel-fr',
        name: 'Courchevel',
        kind: 'sector',
        xM: 5000,
        zM: -5000,
        elevM: 1850,
        priority: 145,
        source: 'catalog',
      },
      {
        id: 'local:locality',
        name: 'Bonneval-sur-Arc',
        kind: 'village',
        xM: -2820,
        zM: -810,
        elevM: 2100,
        priority: 65,
        source: 'catalog',
      },
      {
        id: 'lift-peak:l-gm',
        name: 'Grande Motte',
        kind: 'peak',
        xM: -4500,
        zM: 1500,
        elevM: 3420,
        displayElevM: 3420,
        priority: 72,
        source: 'lifts',
      },
    ];

    const osmCandidates: DomainLandmark3D[] = [
      // Off-domain valley towns (> 950 m from every run/lift vertex) -> MUST be rejected!
      {
        id: 'osm:place:moutiers',
        name: 'Moûtiers',
        kind: 'village',
        xM: -8500,
        zM: -7000,
        elevM: 480,
        priority: 95,
        source: 'osm',
      },
      {
        id: 'osm:place:modane',
        name: 'Modane',
        kind: 'village',
        xM: 8800,
        zM: 8500,
        elevM: 1050,
        priority: 95,
        source: 'osm',
      },
      {
        id: 'osm:place:bozel',
        name: 'Bozel',
        kind: 'village',
        xM: 0,
        zM: 0, // > 2000 m away from all pistes
        elevM: 860,
        priority: 90,
        source: 'osm',
      },
      // On-domain resort villages (<= 950 m from pistes) -> MUST be kept!
      {
        id: 'osm:place:tignes',
        name: 'Tignes',
        kind: 'village',
        xM: -2850,
        zM: -820,
        elevM: 2100,
        priority: 92,
        source: 'osm',
      },
      {
        id: 'osm:place:valdisere',
        name: "Val-d'Isère",
        kind: 'village',
        xM: 2650,
        zM: 1350,
        elevM: 1850,
        priority: 92,
        source: 'osm',
      },
      {
        id: 'osm:place:zermatt',
        name: 'Zermatt',
        kind: 'village',
        xM: -1050,
        zM: -3250,
        elevM: 1620,
        priority: 95,
        source: 'osm',
      },
      {
        id: 'osm:place:cervinia',
        name: 'Breuil-Cervinia',
        kind: 'village',
        xM: 1950,
        zM: 4350,
        elevM: 2050,
        priority: 90,
        source: 'osm',
      },
      // Duplicate of existing local sector -> MUST be dropped!
      {
        id: 'osm:place:courchevel-dup',
        name: 'Courchevel 1850',
        kind: 'village',
        xM: 5150,
        zM: -4950,
        elevM: 1850,
        priority: 90,
        source: 'osm',
      },
      // Iconic summit + extra peaks to verify 4-peak cap & 1200 m spacing
      {
        id: 'osm:peak:matterhorn',
        name: 'Matterhorn',
        kind: 'peak',
        xM: -3600,
        zM: -5200,
        elevM: 4478,
        displayElevM: 4478,
        priority: 74,
        source: 'osm',
      },
      {
        id: 'osm:peak:matterhorn-shoulder',
        name: 'Pic Tyndall',
        kind: 'peak',
        xM: -3900,
        zM: -5500, // < 1200 m from Matterhorn -> dropped!
        elevM: 4241,
        displayElevM: 4241,
        priority: 62,
        source: 'osm',
      },
      {
        id: 'osm:peak:gm-dup',
        name: 'Grande Motte',
        kind: 'peak',
        xM: -4550,
        zM: 1520, // duplicates local lift peak -> dropped!
        elevM: 3653,
        displayElevM: 3653,
        priority: 70,
        source: 'osm',
      },
      {
        id: 'osm:peak:p2',
        name: 'Aiguille Percée',
        kind: 'peak',
        xM: -2000,
        zM: 2000,
        elevM: 2778,
        displayElevM: 2778,
        priority: 65,
        source: 'osm',
      },
      {
        id: 'osm:peak:p3',
        name: 'Pointe de la Sana',
        kind: 'peak',
        xM: 4500,
        zM: 2200,
        elevM: 3436,
        displayElevM: 3436,
        priority: 68,
        source: 'osm',
      },
      {
        id: 'osm:peak:p4',
        name: 'Breithorn',
        kind: 'peak',
        xM: 1200,
        zM: -4200,
        elevM: 4164,
        displayElevM: 4164,
        priority: 72,
        source: 'osm',
      },
      {
        id: 'osm:peak:p5-excess',
        name: 'Dent Blanche',
        kind: 'peak',
        xM: -7500,
        zM: 6500,
        elevM: 4357,
        displayElevM: 4357,
        priority: 52,
        source: 'osm',
      },
    ];

    const merged = filterAndMergeOsmLandmarks(local, osmCandidates, pack);
    const names = merged.map((m) => m.name);

    // Off-domain valley towns strictly rejected
    expect(names).not.toContain('Moûtiers');
    expect(names).not.toContain('Modane');
    expect(names).not.toContain('Bozel');

    // On-domain villages & iconic Matterhorn merged cleanly
    expect(names).toEqual(
      expect.arrayContaining(['Courchevel', 'Tignes', "Val-d'Isère", 'Zermatt', 'Breuil-Cervinia', 'Matterhorn']),
    );

    // Local sector Courchevel kept once; OSM Courchevel 1850 dropped
    expect(names.filter((n) => n.toLowerCase().includes('courchevel'))).toEqual(['Courchevel']);

    // Verified OSM Tignes superseded coarse fallback Bonneval-sur-Arc right at the same base cluster
    expect(names).not.toContain('Bonneval-sur-Arc');

    // Local lift peak Grande Motte kept once; close Pic Tyndall dropped; OSM peaks capped at <= 4
    expect(names.filter((n) => n === 'Grande Motte')).toHaveLength(1);
    expect(names).not.toContain('Pic Tyndall');
    const osmPeaks = merged.filter((m) => m.kind === 'peak' && m.source === 'osm');
    expect(osmPeaks.length).toBeLessThanOrEqual(4);
    for (let i = 0; i < osmPeaks.length; i++) {
      for (let j = i + 1; j < osmPeaks.length; j++) {
        expect(Math.hypot(osmPeaks[i].xM - osmPeaks[j].xM, osmPeaks[i].zM - osmPeaks[j].zM)).toBeGreaterThanOrEqual(
          1200,
        );
      }
    }

    // Sorted strictly by descending priority
    for (let i = 1; i < merged.length; i++) {
      expect(merged[i - 1].priority).toBeGreaterThanOrEqual(merged[i].priority);
    }
  });
});

describe('REQ-LMK-02 fetchOsmLandmarksForDomain (Overpass query, caching & graceful fallback)', () => {
  it('builds a lightweight place+peak query excluding locality and caches parsed landmarks for 30 days', async () => {
    const query = buildOverpassLandmarksQuery({
      south: 45.9,
      west: 7.6,
      north: 46.05,
      east: 7.8,
    });
    expect(query).toContain('node["place"~"^(town|village|suburb|hamlet)$"]["name"]');
    expect(query).toContain('node["natural"="peak"]["name"]');
    expect(query).not.toContain('locality');

    const pack = makeSyntheticPack({
      slug: 'zermatt-test',
      name: 'Zermatt Test',
      originLat: 45.98,
      originLon: 7.72,
      widthXM: 20_000,
      depthZM: 22_000,
      minY: 1600,
      maxY: 3880,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        elements: [
          {
            type: 'node',
            id: 101,
            lat: 46.0207,
            lon: 7.7491,
            tags: { place: 'village', name: 'Zermatt', wikidata: 'Q26699' },
          },
          {
            type: 'node',
            id: 202,
            lat: 45.9763,
            lon: 7.6586,
            tags: { natural: 'peak', name: 'Matterhorn', ele: '4478', wikidata: 'Q1374' },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await fetchOsmLandmarksForDomain(pack, undefined, {
      spacingMs: 0,
      retryBaseDelayMs: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toHaveLength(2);

    const zermatt = first.find((l) => l.name === 'Zermatt');
    const matterhorn = first.find((l) => l.name === 'Matterhorn');
    expect(zermatt?.kind).toBe('village');
    expect(zermatt?.source).toBe('osm');
    expect(matterhorn?.kind).toBe('peak');
    expect(matterhorn?.displayElevM).toBe(4478);

    // Second call hits memory/localStorage cache without triggering another network call
    const second = await fetchOsmLandmarksForDomain(pack, undefined, {
      spacingMs: 0,
      retryBaseDelayMs: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toHaveLength(2);

    if (typeof localStorage !== 'undefined') {
      expect(localStorage.getItem(`${LANDMARKS_CACHE_PREFIX}zermatt-test`)).not.toBeNull();
    }
  });

  it('fails over across mirrors on HTTP 429 and degrades cleanly to [] when all mirrors fail', async () => {
    const pack = makeSyntheticPack({
      slug: 'failover-test',
      name: 'Failover Test',
      originLat: 45.46,
      originLon: 6.96,
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          elements: [
            {
              type: 'node',
              id: 303,
              lat: 45.468,
              lon: 6.906,
              tags: { place: 'village', name: 'Tignes' },
            },
          ],
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchOsmLandmarksForDomain(pack, undefined, {
      spacingMs: 0,
      retryBaseDelayMs: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.map((l) => l.name)).toEqual(['Tignes']);

    // All mirrors erroring -> never throws, returns [] cleanly
    clearLandmarksCache();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network down')));
    const degraded = await fetchOsmLandmarksForDomain(pack, undefined, {
      spacingMs: 0,
      retryBaseDelayMs: 0,
    });
    expect(degraded).toEqual([]);
  });
});
