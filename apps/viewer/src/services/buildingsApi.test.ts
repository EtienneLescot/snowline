// Vitest suite for `services/buildingsApi.ts` (`REQ-BLD-01..05`, SDD v1.3):
// Verifies height inference, pitched vs flat roof classification, RDP simplification,
// 2,500-building proximity prioritization cap, static/R2 `buildings.json` fast-path,
// compact village cluster bboxes (`<= 6`, `< 10 km²`), 3-mirror 429/504 backoff fallback,
// sequential concurrency (`MAX_CONCURRENT_OVERPASS = 1`), 2-tier cache & AbortSignal handling.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnuProjector, enuToGeo, type GeoBbox } from '../geo/enu';
import type { BuildingFootprint3D, Domain3DVectors, Loaded3DPack } from '../types';
import {
  MAX_BUILDINGS_PER_DOMAIN,
  MAX_CONCURRENT_OVERPASS,
  MAX_VILLAGE_CLUSTERS,
  OVERPASS_FALLBACK_URL,
  OVERPASS_MIRRORS,
  OVERPASS_PRIMARY_URL,
  OVERPASS_THIRD_URL,
  buildOverpassBuildingsQuery,
  classifyRoofStyle,
  clearBuildingsCache,
  computeActiveBuildingBboxGeo,
  computeVillageClusterBboxesGeo,
  fetchDomainBuildings,
  inferBuildingHeightM,
  parseBuildingLevels,
  parseMinHeightM,
  parseOverpassBuildings,
  parseRoofHeightM,
  parseRoofShape,
  parseWallMaterial,
  sanitizeRoofColorHex,
  simplifyPolygonRdp,
  type OverpassWayElement,
} from './buildingsApi';

const ORIGIN_LAT = 45.35;
const ORIGIN_LON = 6.58;

function makeSquareWay(
  id: number,
  cxM: number,
  czM: number,
  halfSizeM: number,
  tags: Record<string, string> = { building: 'yes' },
): OverpassWayElement {
  const corners: Array<[number, number]> = [
    [cxM - halfSizeM, czM - halfSizeM],
    [cxM + halfSizeM, czM - halfSizeM],
    [cxM + halfSizeM, czM + halfSizeM],
    [cxM - halfSizeM, czM + halfSizeM],
    [cxM - halfSizeM, czM - halfSizeM],
  ];
  return {
    type: 'way',
    id,
    tags,
    geometry: corners.map(([x, z]) => enuToGeo(ORIGIN_LAT, ORIGIN_LON, x, z)),
  };
}

function makeSampleFootprint(id = 'way/500'): BuildingFootprint3D {
  return {
    id,
    polygon: [
      [10, 10],
      [10, 22],
      [24, 22],
      [24, 10],
    ],
    centroidXM: 17,
    centroidZM: 16,
    heightM: 10.5,
    roofStyle: 'pitched',
    buildingType: 'hotel',
    areaSqM: 168,
    hash: 0.42,
  };
}

function makeEmptyVectors(runPoints: number[] = [0, 1803, 0, 200, 1753, 0]): Domain3DVectors {
  return {
    schema_version: 'domain3dpack-v1',
    runs:
      runPoints.length >= 6
        ? [
            {
              id: 'r1',
              name: 'Front de Neige',
              ref_code: null,
              difficulty_raw: 'easy',
              difficulty_normalized: 't2_easy',
              grooming: 'classic',
              snowmaking: true,
              is_catwalk_suspect: false,
              overlap_factor: 1,
              length_3d_m: 200,
              effective_length_3d_m: 200,
              vertical_drop_m: 50,
              slope_mean_deg: 10,
              slope_p90_deg: 12,
              slope_max_50m_deg: 14,
              aspect_deg: 0,
              points: runPoints,
            },
          ]
        : [],
    lifts: [],
    longest_vertical_chain: { drop_m: 0, start_elev_m: 0, end_elev_m: 0, run_ids: [], points: [] },
  };
}

function makePack(
  slug: string,
  originLat?: number,
  originLon?: number,
  vectors: Domain3DVectors = makeEmptyVectors(),
  widthXM = 6000,
  depthZM = 6000,
): Loaded3DPack {
  return {
    manifest: {
      schema_version: 'domain3dpack-v1',
      domain_id: `osd:${slug}`,
      slug,
      name: slug,
      primary_country_iso2: 'FR',
      countries: ['FR'],
      bounds_m: {
        width_x_m: widthXM,
        depth_z_m: depthZM,
        terrain_min_y_m: 1400,
        terrain_max_y_m: 2600,
        skiable_min_y_m: 1450,
        skiable_max_y_m: 2550,
      },
      recommended_bearing_deg: 0,
      heightmap: {
        file: 'heightmap.bin',
        grid_x: 3,
        grid_z: 3,
        encoding: 'uint16_le',
        min_elev_m: 1400,
        max_elev_m: 2600,
        dem_source: 'aws-terrarium:z12',
      },
      dem_reconciliation_median_delta_m: 1.0,
      origin_lat: originLat,
      origin_lon: originLon,
      metrics: {} as Loaded3DPack['manifest']['metrics'],
      attributions: [],
    },
    elevations: new Float32Array(9).fill(1800),
    vectors,
  };
}

function bboxAreaKm2(originLat: number, originLon: number, b: GeoBbox): number {
  const proj = new EnuProjector(originLon, originLat);
  const sw = proj.toEnu(b.south, b.west);
  const ne = proj.toEnu(b.north, b.east);
  const widthM = Math.abs(ne.xM - sw.xM);
  const depthM = Math.abs(sw.zM - ne.zM);
  return (widthM * depthM) / 1_000_000;
}

describe('REQ-BLD-02 height inference, roof classification & RDP simplification', () => {
  it('follows deterministic height hierarchy (explicit m/ft -> levels*3.2m -> alpine defaults)', () => {
    expect(inferBuildingHeightM({ height: '14.5 m' })).toBeCloseTo(14.5, 5);
    expect(inferBuildingHeightM({ height: '18' })).toBeCloseTo(18.0, 5);
    expect(inferBuildingHeightM({ height: '35 ft' })).toBeCloseTo(35 * 0.3048, 4);
    expect(inferBuildingHeightM({ height: '120 m' })).toBe(60.0); // clamped max
    expect(inferBuildingHeightM({ height: '1.2 m' })).toBe(3.0); // clamped min

    expect(inferBuildingHeightM({ 'building:levels': '3' })).toBeCloseTo(9.6, 5);
    expect(inferBuildingHeightM({ 'building:levels': '3', 'roof:levels': '1' })).toBeCloseTo(
      3.65 * 3.2,
      5,
    );

    expect(inferBuildingHeightM({ building: 'hotel' })).toBe(10.5);
    expect(inferBuildingHeightM({ building: 'yes', tourism: 'resort' })).toBe(10.5);
    expect(inferBuildingHeightM({ building: 'chalet' })).toBe(7.5);
    expect(inferBuildingHeightM({ building: 'yes' })).toBe(7.5);
    expect(inferBuildingHeightM({ building: 'shed' })).toBe(4.2);
    expect(inferBuildingHeightM({ building: 'garage' })).toBe(4.2);
  });

  it('classifies pitched vs flat roofs accurately', () => {
    const rect: [number, number][] = [
      [0, 10],
      [15, 10],
      [15, 0],
      [0, 0],
    ];
    expect(classifyRoofStyle({ 'roof:shape': 'flat' }, rect, 150, 8)).toBe('flat');
    expect(classifyRoofStyle({ 'roof:shape': 'gabled' }, rect, 1500, 25)).toBe('pitched');
    // Heuristic chalet (4 verts, 150 m², 8 m, convex) -> pitched
    expect(classifyRoofStyle({}, rect, 150, 8)).toBe('pitched');
    // Large commercial hall (> 900 m²) -> flat
    expect(classifyRoofStyle({}, rect, 1200, 10)).toBe('flat');
    // Tall tower (> 18 m) -> flat
    expect(classifyRoofStyle({}, rect, 400, 22)).toBe('flat');
  });

  it('simplifies dense polygons with RDP while enforcing 3..24 vertices', () => {
    // 40-point dense rectangle along edges -> collapses cleanly to 4 corners
    const denseRect: [number, number][] = [];
    for (let i = 0; i < 10; i++) denseRect.push([i * 2, 0]);
    for (let i = 0; i < 10; i++) denseRect.push([20, i * 1.5]);
    for (let i = 0; i < 10; i++) denseRect.push([20 - i * 2, 15]);
    for (let i = 0; i < 10; i++) denseRect.push([0, 15 - i * 1.5]);

    const simplified = simplifyPolygonRdp(denseRect, 1.2, 24);
    expect(simplified.length).toBe(4);

    // 60-vertex circle -> capped <= 24 vertices
    const circle: [number, number][] = [];
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      circle.push([Math.cos(a) * 50, Math.sin(a) * 50]);
    }
    const capped = simplifyPolygonRdp(circle, 0.2, 24);
    expect(capped.length).toBeGreaterThanOrEqual(3);
    expect(capped.length).toBeLessThanOrEqual(24);
  });
});

describe('REQ-BLD-02..03 Overpass parsing, deduplication, filtering & 2,500 proximity cap', () => {
  it('filters tiny/underground/open/out-of-bounds ways, deduplicates IDs, and normalizes CCW winding', () => {
    const validChalet = makeSquareWay(101, 100, 50, 6, { building: 'chalet' }); // 144 m²
    const duplicateChalet = makeSquareWay(101, 100, 50, 6, { building: 'chalet' });
    const tinyShed = makeSquareWay(102, 120, 50, 1.5, { building: 'shed' }); // 9 m² < 18 m²
    const underground = makeSquareWay(103, 140, 50, 8, {
      building: 'yes',
      location: 'underground',
    });
    const outOfBounds = makeSquareWay(104, 4500, 50, 8, { building: 'hotel' });
    const openWay: OverpassWayElement = {
      id: 105,
      tags: { building: 'yes' },
      geometry: validChalet.geometry!.slice(0, 4), // not closed!
    };

    const res = parseOverpassBuildings(
      [validChalet, duplicateChalet, tinyShed, underground, outOfBounds, openWay],
      ORIGIN_LAT,
      ORIGIN_LON,
      6000,
      6000,
      makeEmptyVectors(),
    );
    expect(res.totalMatched).toBe(1);
    expect(res.truncated).toBe(false);
    expect(res.buildings).toHaveLength(1);
    expect(res.buildings[0].id).toBe('way/101');
    expect(res.buildings[0].heightM).toBe(7.5);
    expect(res.buildings[0].roofStyle).toBe('pitched');
    expect(res.buildings[0].centroidXM).toBeCloseTo(100, 0);
    expect(res.buildings[0].centroidZM).toBeCloseTo(50, 0);

    // Check CCW winding in XZ (`signedDoubleAreaXZ < 0` -> outward wall normals)
    const poly = res.buildings[0].polygon;
    let signed2A = 0;
    for (let i = 0; i < poly.length; i++) {
      const [x0, z0] = poly[i];
      const [x1, z1] = poly[(i + 1) % poly.length];
      signed2A += x0 * z1 - x1 * z0;
    }
    expect(signed2A).toBeLessThan(0);
  });

  it('caps at 2,500 buildings prioritized by proximity to runs/lifts', () => {
    const ways: OverpassWayElement[] = [];
    // 5 near buildings (distance ~20..60 m from run at x in [0..200], z=0) + 10 far buildings (z=2000 m)
    for (let i = 0; i < 5; i++) {
      ways.push(makeSquareWay(i + 1, 50 + i * 20, 30, 5, { building: 'chalet' }));
    }
    for (let i = 0; i < 10; i++) {
      ways.push(makeSquareWay(1000 + i, 50 + i * 20, 2000, 5, { building: 'house' }));
    }

    const res = parseOverpassBuildings(
      ways,
      ORIGIN_LAT,
      ORIGIN_LON,
      6000,
      6000,
      makeEmptyVectors(),
      5, // test cap=5
    );
    expect(res.totalMatched).toBe(15);
    expect(res.truncated).toBe(true);
    expect(res.buildings).toHaveLength(5);
    expect(res.buildings.map((b) => b.id).sort()).toEqual([
      'way/1',
      'way/2',
      'way/3',
      'way/4',
      'way/5',
    ]);
    expect(MAX_BUILDINGS_PER_DOMAIN).toBe(2500);
  });
});

describe('REQ-BLD-05 village cluster bbox compactness & Overpass union query', () => {
  it('clusters a 28 km × 28 km mega-domain into <= 6 tight 1.2 km × 1.2 km village boxes (< 10 km² total)', () => {
    // Construct 9 separated resort village centers across a 28 km × 28 km mega-domain (~784 km²)
    const villageCenters: Array<{ x: number; z: number; count: number }> = [
      { x: -11000, z: -10000, count: 14 }, // Dense village 1 (e.g. Val Thorens)
      { x: -4000, z: -6000, count: 12 },   // Dense village 2 (e.g. Les Menuires)
      { x: 1000, z: 0, count: 16 },        // Dense village 3 (e.g. Méribel)
      { x: 8500, z: -3000, count: 15 },    // Dense village 4 (e.g. Courchevel 1850)
      { x: 9500, z: 5000, count: 10 },     // Dense village 5 (e.g. Courchevel Le Praz)
      { x: -9000, z: 9000, count: 9 },     // Dense village 6 (e.g. Saint-Martin)
      { x: -12000, z: 11000, count: 1 },   // Sparse remote outpost 7 (dropped)
      { x: 12000, z: -11000, count: 1 },   // Sparse remote outpost 8 (dropped)
      { x: 11000, z: 11000, count: 2 },    // Sparse remote outpost 9 (dropped)
    ];

    const runs: Domain3DVectors['runs'] = [];
    const lifts: Domain3DVectors['lifts'] = [];
    let idx = 0;
    for (const v of villageCenters) {
      for (let k = 0; k < v.count; k++) {
        idx++;
        const jitterX = ((k % 4) - 1.5) * 80;
        const jitterZ = (Math.floor(k / 4) - 1) * 80;
        runs.push({
          id: `r-${idx}`,
          name: `Run ${idx}`,
          ref_code: null,
          difficulty_raw: 'easy',
          difficulty_normalized: 't2_easy',
          grooming: 'classic',
          snowmaking: false,
          is_catwalk_suspect: false,
          overlap_factor: 1,
          length_3d_m: 1500,
          effective_length_3d_m: 1500,
          vertical_drop_m: 400,
          slope_mean_deg: 15,
          slope_p90_deg: 20,
          slope_max_50m_deg: 24,
          aspect_deg: 0,
          // Top high up, bottom right in the village center
          points: [v.x + jitterX + 400, 2500, v.z + jitterZ - 400, v.x + jitterX, 1800, v.z + jitterZ],
        });
        if (k % 2 === 0) {
          lifts.push({
            id: `l-${idx}`,
            name: `Lift ${idx}`,
            lift_type: 'gondola',
            detachable: true,
            capacity_pph: 2400,
            vertical_rise_m: 450,
            length_3d_m: 1200,
            points: [v.x + jitterX, 1800, v.z + jitterZ, v.x + jitterX + 300, 2250, v.z + jitterZ - 300],
          });
        }
      }
    }

    const vectors: Domain3DVectors = {
      schema_version: 'domain3dpack-v1',
      runs,
      lifts,
      longest_vertical_chain: { drop_m: 400, start_elev_m: 2500, end_elev_m: 1800, run_ids: [], points: [] },
    };

    const legacyBbox = computeActiveBuildingBboxGeo(ORIGIN_LAT, ORIGIN_LON, 28_000, 28_000, vectors);
    const legacyAreaKm2 = bboxAreaKm2(ORIGIN_LAT, ORIGIN_LON, legacyBbox);
    expect(legacyAreaKm2).toBeGreaterThan(500); // Giant legacy mega-domain bbox!

    const clusters = computeVillageClusterBboxesGeo(ORIGIN_LAT, ORIGIN_LON, 28_000, 28_000, vectors);
    expect(clusters.length).toBeLessThanOrEqual(MAX_VILLAGE_CLUSTERS);
    expect(clusters.length).toBe(6);

    let totalClusterAreaKm2 = 0;
    for (const box of clusters) {
      const a = bboxAreaKm2(ORIGIN_LAT, ORIGIN_LON, box);
      expect(a).toBeGreaterThan(1.3);
      expect(a).toBeLessThanOrEqual(1.5); // Tight 1.2 km × 1.2 km = 1.44 km²
      totalClusterAreaKm2 += a;
    }
    expect(totalClusterAreaKm2).toBeLessThan(10.0); // Strictly < 10 km² total!

    // Verify compact union Overpass query format with [timeout:20]
    const query = buildOverpassBuildingsQuery(clusters);
    expect(query).toContain('[timeout:20]');
    expect(query).toContain(';(');
    expect(query).toContain(');out tags geom;');
    const wayMatches = query.match(/way\["building"\]\(/g) ?? [];
    expect(wayMatches).toHaveLength(6);
  });
});

describe('REQ-BLD-05 static buildings.json fast-path, 3-mirror 429/504 backoff, sequential queue & caching', () => {
  beforeEach(() => {
    clearBuildingsCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearBuildingsCache();
  });

  it('hits static /packs/{slug}/buildings.json fast-path BEFORE Overpass and guards content-type', async () => {
    const prebaked = [makeSampleFootprint('way/901'), makeSampleFootprint('way/902')];
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u === '/packs/val-thorens/buildings.json') {
        return new Response(JSON.stringify(prebaked), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }
      if (u === '/api/packs/zermatt/buildings.json') {
        return new Response(JSON.stringify([prebaked[0]]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Default static mode -> `/packs/{slug}/buildings.json`
    const packStatic = makePack('val-thorens', ORIGIN_LAT, ORIGIN_LON);
    const res1 = await fetchDomainBuildings(packStatic);
    expect(res1.fromCache).toBe(false);
    expect(res1.source).toBe('pack');
    expect(res1.buildings).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second read hits memory cache (0 additional network calls)
    const res2 = await fetchDomainBuildings(packStatic);
    expect(res2.fromCache).toBe(true);
    expect(res2.source).toBe('pack');
    expect(res2.buildings).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. Local server mode -> `/api/packs/{slug}/buildings.json`
    const packLocal = makePack('zermatt', ORIGIN_LAT, ORIGIN_LON);
    const resLocal = await fetchDomainBuildings(packLocal, undefined, {
      healthMode: 'local_server',
    });
    expect(resLocal.fromCache).toBe(false);
    expect(resLocal.source).toBe('pack');
    expect(resLocal.buildings).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects HTML SPA fallback on buildings.json and falls back across all 3 Overpass mirrors on 429/504', async () => {
    expect(OVERPASS_MIRRORS).toEqual([
      OVERPASS_PRIMARY_URL,
      OVERPASS_FALLBACK_URL,
      OVERPASS_THIRD_URL,
    ]);

    const way = makeSquareWay(77, 80, 40, 6, { building: 'hotel' });
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      calledUrls.push(u);
      if (u === '/packs/test-resort/buildings.json') {
        // SPA HTML fallback (wrong content-type) must NOT be treated as JSON!
        return new Response('<!doctype html><html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (u === OVERPASS_PRIMARY_URL) {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (u === OVERPASS_FALLBACK_URL) {
        return new Response('Gateway Timeout', { status: 504 });
      }
      if (u === OVERPASS_THIRD_URL) {
        return new Response(JSON.stringify({ elements: [way] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const pack = makePack('test-resort', ORIGIN_LAT, ORIGIN_LON);
    const first = await fetchDomainBuildings(pack, undefined, {
      retryBaseDelayMs: 1,
      overpassSpacingMs: 0,
    });
    expect(first.fromCache).toBe(false);
    expect(first.source).toBe('overpass');
    expect(first.buildings).toHaveLength(1);
    expect(first.buildings[0].heightM).toBe(10.5);
    expect(calledUrls).toEqual([
      '/packs/test-resort/buildings.json',
      OVERPASS_PRIMARY_URL,
      OVERPASS_FALLBACK_URL,
      OVERPASS_THIRD_URL,
    ]);

    // Second call hits memory cache (0 additional fetch calls)
    const second = await fetchDomainBuildings(pack);
    expect(second.fromCache).toBe(true);
    expect(second.source).toBe('overpass');
    expect(second.buildings).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('retries 429/504 mirrors with backoff on pass 2 when all 3 fail transiently on pass 1', async () => {
    const way = makeSquareWay(81, 40, 20, 6, { building: 'chalet' });
    let primaryCalls = 0;

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/buildings.json')) {
        return new Response('Not Found', { status: 404 });
      }
      if (u === OVERPASS_PRIMARY_URL) {
        primaryCalls++;
        if (primaryCalls === 1) return new Response('Rate limited', { status: 429 });
        return new Response(JSON.stringify({ elements: [way] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (u === OVERPASS_FALLBACK_URL) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (u === OVERPASS_THIRD_URL) {
        return new Response('Gateway Timeout', { status: 504 });
      }
      throw new Error(`Unexpected URL ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchDomainBuildings(makePack('retry-resort', ORIGIN_LAT, ORIGIN_LON), undefined, {
      retryBaseDelayMs: 1,
      overpassSpacingMs: 0,
    });
    expect(res.source).toBe('overpass');
    expect(res.buildings).toHaveLength(1);
    expect(primaryCalls).toBe(2);
  });

  it('enforces sequential Overpass concurrency (MAX_CONCURRENT_OVERPASS = 1) and supports AbortSignal', async () => {
    expect(MAX_CONCURRENT_OVERPASS).toBe(1);

    let inFlightOverpass = 0;
    let peakInFlightOverpass = 0;
    const resolvers: Array<() => void> = [];

    const fetchMock = vi.fn((url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/buildings.json')) {
        return Promise.resolve(new Response('Not Found', { status: 404 }));
      }
      return new Promise<Response>((resolve) => {
        inFlightOverpass++;
        peakInFlightOverpass = Math.max(peakInFlightOverpass, inFlightOverpass);
        resolvers.push(() => {
          inFlightOverpass--;
          resolve(
            new Response(JSON.stringify({ elements: [] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const opts = { overpassSpacingMs: 0, retryBaseDelayMs: 1 };
    const p1 = fetchDomainBuildings(makePack('r-1', ORIGIN_LAT, ORIGIN_LON), undefined, opts);
    const p2 = fetchDomainBuildings(makePack('r-2', ORIGIN_LAT + 0.2, ORIGIN_LON), undefined, opts);
    const p3 = fetchDomainBuildings(makePack('r-3', ORIGIN_LAT + 0.4, ORIGIN_LON), undefined, opts);

    // Strictly 1 Overpass request active at a time!
    await vi.waitFor(() => expect(resolvers.length).toBe(1));
    expect(peakInFlightOverpass).toBe(1);

    // Finish 1st -> 2nd enters sequentially
    resolvers.shift()!();
    await p1;
    await vi.waitFor(() => expect(resolvers.length).toBe(1));
    expect(peakInFlightOverpass).toBe(1);

    // Finish 2nd -> 3rd enters sequentially
    resolvers.shift()!();
    await p2;
    await vi.waitFor(() => expect(resolvers.length).toBe(1));
    expect(peakInFlightOverpass).toBe(1);

    // Finish 3rd
    resolvers.shift()!();
    await p3;
    expect(peakInFlightOverpass).toBe(1);

    // Pre-aborted signal rejects cleanly with AbortError
    const ac = new AbortController();
    ac.abort();
    await expect(
      fetchDomainBuildings(makePack('r-abort', ORIGIN_LAT, ORIGIN_LON), ac.signal),
    ).rejects.toThrow();

    // Missing geo origin throws PACK_MISSING_GEO_ORIGIN
    await expect(fetchDomainBuildings(makePack('legacy-pack'))).rejects.toThrow(
      'PACK_MISSING_GEO_ORIGIN',
    );
  });

  it('degrades safely if localStorage throws QuotaExceededError and reads 7-day localStorage cache', async () => {
    const store = new Map<string, string>();
    let throwOnSet = false;
    const mockStorage = {
      get length() {
        return store.size;
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (throwOnSet) throw new DOMException('Quota exceeded', 'QuotaExceededError');
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    };
    vi.stubGlobal('localStorage', mockStorage);

    const way = makeSquareWay(88, 60, 20, 6, { building: 'chalet' });
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/buildings.json')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(JSON.stringify({ elements: [way] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const opts = { overpassSpacingMs: 0, retryBaseDelayMs: 1 };

    // 1. QuotaExceededError does not break fetching
    throwOnSet = true;
    const packA = makePack('quota-resort', ORIGIN_LAT, ORIGIN_LON);
    const resA = await fetchDomainBuildings(packA, undefined, opts);
    expect(resA.buildings).toHaveLength(1);
    expect(resA.fromCache).toBe(false);
    expect(resA.source).toBe('overpass');

    // 2. Normal localStorage write persists across memory-cache clear (7-day Tier 2)
    throwOnSet = false;
    clearBuildingsCache();
    const packB = makePack('persisted-resort', ORIGIN_LAT, ORIGIN_LON);
    const resB1 = await fetchDomainBuildings(packB, undefined, opts);
    expect(resB1.fromCache).toBe(false);
    expect(store.size).toBe(1);
    const callsAfterFirst = fetchMock.mock.calls.length;

    // Clear only memory cache by saving store, clearing, then restoring localStorage
    const savedEntries = Array.from(store.entries());
    clearBuildingsCache();
    for (const [k, v] of savedEntries) store.set(k, v);

    const resB2 = await fetchDomainBuildings(packB, undefined, opts);
    expect(resB2.fromCache).toBe(true);
    expect(resB2.buildings).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst);
  });
});

describe('REQ-BLD-06 buildings.json v2 schema, tag parsing, v1 backward compat & compact gzip size', () => {
  beforeEach(() => {
    clearBuildingsCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearBuildingsCache();
  });

  it('includes way["building:part"] in Overpass query and parses all v2 architectural tags cleanly', () => {
    const query = buildOverpassBuildingsQuery([
      { south: 45.28, west: 6.57, north: 45.30, east: 6.59 },
    ]);
    expect(query).toContain('way["building"](');
    expect(query).toContain('way["building:part"](');

    expect(parseBuildingLevels({ 'building:levels': '4' })).toBe(4);
    expect(parseBuildingLevels({})).toBeUndefined();
    expect(parseRoofShape({ 'roof:shape': 'half-hipped' })).toBe('hipped');
    expect(parseRoofShape({ 'roof:shape': 'gabled' })).toBe('gabled');
    expect(parseRoofShape({ 'roof:shape': 'skillion' })).toBe('skillion');
    expect(parseRoofShape({ 'roof:shape': 'cone' })).toBe('pyramidal');
    expect(parseRoofShape({ 'roof:shape': 'flat' })).toBe('flat');
    expect(parseRoofShape({})).toBeUndefined();

    expect(parseRoofHeightM({ 'roof:height': '3.4 m' }, 12)).toBe(3.4);
    expect(parseMinHeightM({ min_height: '6.2 m' }, 15)).toBe(6.2);
    expect(parseMinHeightM({ 'building:min_level': '2' }, 16)).toBe(6.4);
    expect(parseMinHeightM({ min_height: '14.5 m' }, 15)).toBeUndefined();

    expect(parseWallMaterial({ 'building:material': 'wood' })).toBe('timber');
    expect(parseWallMaterial({ 'building:material': 'stone' })).toBe('stone');
    expect(parseWallMaterial({ 'building:colour': 'cream' })).toBe('plaster');
    expect(parseWallMaterial({ 'building:material': 'glass' })).toBe('modern');
    expect(parseWallMaterial({ aerialway: 'station' })).toBe('station');
    expect(parseWallMaterial({})).toBeUndefined();

    expect(sanitizeRoofColorHex('#abc')).toBe('#aabbcc');
    expect(sanitizeRoofColorHex('#475569')).toBe('#475569');
    expect(sanitizeRoofColorHex('slate')).toBe('#475569');
    expect(sanitizeRoofColorHex('terracotta')).toBe('#9c4a35');
    expect(sanitizeRoofColorHex('not-a-color')).toBeUndefined();

    const richChalet = makeSquareWay(201, 100.24, 50.67, 6, {
      building: 'chalet',
      'building:levels': '3',
      'roof:shape': 'gabled',
      'roof:height': '2.8 m',
      'building:material': 'timber',
      'roof:colour': 'slate',
    });
    const steppedPart = makeSquareWay(202, 130.14, 50.22, 5, {
      'building:part': 'apartments',
      height: '18 m',
      min_height: '6.4 m',
      'roof:shape': 'flat',
      'building:material': 'plaster',
    });
    const plainWay = makeSquareWay(203, 160, 50, 5, { building: 'yes' });

    const parsed = parseOverpassBuildings(
      [richChalet, steppedPart, plainWay],
      ORIGIN_LAT,
      ORIGIN_LON,
      6000,
      6000,
      makeEmptyVectors(),
    );
    expect(parsed.buildings).toHaveLength(3);

    const b1 = parsed.buildings.find((b) => b.id === 'way/201')!;
    expect(b1.levels).toBe(3);
    expect(b1.roofShape).toBe('gabled');
    expect(b1.roofHeightM).toBe(2.8);
    expect(b1.wallMat).toBe('timber');
    expect(b1.roofColor).toBe('#475569');
    // 0.1 m coordinate quantization check
    for (const [x, z] of b1.polygon) {
      expect(Math.abs(x * 10 - Math.round(x * 10))).toBeLessThan(1e-9);
      expect(Math.abs(z * 10 - Math.round(z * 10))).toBeLessThan(1e-9);
    }

    const b2 = parsed.buildings.find((b) => b.id === 'way/202')!;
    expect(b2.buildingType).toBe('apartments');
    expect(b2.minHeightM).toBe(6.4);
    expect(b2.roofShape).toBe('flat');
    expect(b2.wallMat).toBe('plaster');

    // Default/absent v2 fields are omitted cleanly for compact serialization
    const b3 = parsed.buildings.find((b) => b.id === 'way/203')!;
    expect('levels' in b3).toBe(false);
    expect('roofShape' in b3).toBe(false);
    expect('roofHeightM' in b3).toBe(false);
    expect('minHeightM' in b3).toBe(false);
    expect('wallMat' in b3).toBe(false);
    expect('roofColor' in b3).toBe(false);
  });

  it('remains 100% backward compatible with pre-baked v1 packs and preserves valid v2 fields', async () => {
    const mixedPack = [
      makeSampleFootprint('way/v1-only'),
      {
        ...makeSampleFootprint('way/v2-rich'),
        levels: 4,
        roofShape: 'hipped' as const,
        roofHeightM: 3.2,
        minHeightM: 3.0,
        wallMat: 'timber' as const,
        roofColor: '#475569',
      },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify(mixedPack), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    const res = await fetchDomainBuildings(makePack('v1-v2-compat', ORIGIN_LAT, ORIGIN_LON));
    expect(res.source).toBe('pack');
    expect(res.buildings).toHaveLength(2);
    expect(res.buildings[0].id).toBe('way/v1-only');
    expect(res.buildings[0].levels).toBeUndefined();
    expect(res.buildings[1].levels).toBe(4);
    expect(res.buildings[1].roofShape).toBe('hipped');
    expect(res.buildings[1].roofHeightM).toBe(3.2);
    expect(res.buildings[1].minHeightM).toBe(3.0);
    expect(res.buildings[1].wallMat).toBe('timber');
    expect(res.buildings[1].roofColor).toBe('#475569');
  });

  it('keeps full 2,500-building v2 village payload compact (< 150 KB gzip)', async () => {
    const ways: OverpassWayElement[] = [];
    for (let i = 0; i < 2500; i++) {
      const gx = (i % 50) * 20 - 500;
      const gz = Math.floor(i / 50) * 20 - 500;
      const tags: Record<string, string> =
        i % 3 === 0
          ? {
              building: 'chalet',
              'building:levels': '3',
              'roof:shape': 'gabled',
              'building:material': 'wood',
              'roof:colour': 'slate',
            }
          : { building: 'yes' };
      ways.push(makeSquareWay(10_000 + i, gx, gz, 5.5, tags));
    }

    const res = parseOverpassBuildings(
      ways,
      ORIGIN_LAT,
      ORIGIN_LON,
      6000,
      6000,
      makeEmptyVectors(),
    );
    expect(res.buildings).toHaveLength(2500);
    const jsonBytes = new TextEncoder().encode(JSON.stringify(res.buildings));
    expect(jsonBytes.byteLength).toBeLessThan(700 * 1024);

    if (typeof CompressionStream !== 'undefined') {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      const writePromise = writer.write(jsonBytes).then(() => writer.close());
      const reader = cs.readable.getReader();
      let gzipBytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        gzipBytes += value.byteLength;
      }
      await writePromise;
      expect(gzipBytes).toBeLessThan(150 * 1024);
    }
  });
});
