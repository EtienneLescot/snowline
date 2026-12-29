// Vitest suite for `services/buildingsApi.ts` (`REQ-BLD-01..03`):
// Verifies height inference, pitched vs flat roof classification, RDP simplification,
// 2,500-building proximity prioritization cap, Overpass fallback, concurrency queue <= 2,
// 2-tier cache & AbortSignal handling.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enuToGeo } from '../geo/enu';
import type { Domain3DVectors, Loaded3DPack } from '../types';
import {
  MAX_BUILDINGS_PER_DOMAIN,
  OVERPASS_FALLBACK_URL,
  OVERPASS_PRIMARY_URL,
  classifyRoofStyle,
  clearBuildingsCache,
  fetchDomainBuildings,
  inferBuildingHeightM,
  parseOverpassBuildings,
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

function makePack(slug: string, originLat?: number, originLon?: number): Loaded3DPack {
  return {
    manifest: {
      schema_version: 'domain3dpack-v1',
      domain_id: `osd:${slug}`,
      slug,
      name: slug,
      primary_country_iso2: 'FR',
      countries: ['FR'],
      bounds_m: {
        width_x_m: 6000,
        depth_z_m: 6000,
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
    vectors: makeEmptyVectors(),
  };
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

describe('REQ-BLD-02..03 Overpass parsing, filtering & 2,500 proximity cap', () => {
  it('filters tiny/underground/open/out-of-bounds ways and normalizes CCW winding', () => {
    const validChalet = makeSquareWay(101, 100, 50, 6, { building: 'chalet' }); // 144 m²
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
      [validChalet, tinyShed, underground, outOfBounds, openWay],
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

describe('REQ-BLD-01 Overpass fetch, fallback, concurrency queue & caching', () => {
  beforeEach(() => {
    clearBuildingsCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearBuildingsCache();
  });

  it('falls back to overpass.kumi.systems on primary 429 and serves subsequent reads from cache', async () => {
    const way = makeSquareWay(77, 80, 40, 6, { building: 'hotel' });
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u === OVERPASS_PRIMARY_URL) {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (u === OVERPASS_FALLBACK_URL) {
        return new Response(JSON.stringify({ elements: [way] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL ${u}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const pack = makePack('test-resort', ORIGIN_LAT, ORIGIN_LON);
    const first = await fetchDomainBuildings(pack);
    expect(first.fromCache).toBe(false);
    expect(first.buildings).toHaveLength(1);
    expect(first.buildings[0].heightM).toBe(10.5);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second call hits memory cache (0 additional fetch calls)
    const second = await fetchDomainBuildings(pack);
    expect(second.fromCache).toBe(true);
    expect(second.buildings).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('enforces <= 2 concurrent Overpass requests and supports AbortSignal', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const resolvers: Array<() => void> = [];

    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          inFlight++;
          peakInFlight = Math.max(peakInFlight, inFlight);
          resolvers.push(() => {
            inFlight--;
            resolve(
              new Response(JSON.stringify({ elements: [] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }),
            );
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const p1 = fetchDomainBuildings(makePack('r-1', ORIGIN_LAT, ORIGIN_LON));
    const p2 = fetchDomainBuildings(makePack('r-2', ORIGIN_LAT + 0.2, ORIGIN_LON));
    const p3 = fetchDomainBuildings(makePack('r-3', ORIGIN_LAT + 0.4, ORIGIN_LON));

    // Allow queued acquires to start
    await vi.waitFor(() => expect(resolvers.length).toBe(2));
    expect(peakInFlight).toBe(2);

    // Finish first request -> third request should now enter the 2nd slot
    resolvers.shift()!();
    await p1;
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(peakInFlight).toBe(2);

    // Finish remaining two in-flight requests
    while (resolvers.length > 0) {
      resolvers.shift()!();
    }
    await Promise.all([p2, p3]);
    expect(peakInFlight).toBe(2);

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
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ elements: [way] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    // 1. QuotaExceededError does not break fetching
    throwOnSet = true;
    const packA = makePack('quota-resort', ORIGIN_LAT, ORIGIN_LON);
    const resA = await fetchDomainBuildings(packA);
    expect(resA.buildings).toHaveLength(1);
    expect(resA.fromCache).toBe(false);

    // 2. Normal localStorage write persists across memory-cache clear (7-day Tier 2)
    throwOnSet = false;
    clearBuildingsCache();
    const packB = makePack('persisted-resort', ORIGIN_LAT, ORIGIN_LON);
    const resB1 = await fetchDomainBuildings(packB);
    expect(resB1.fromCache).toBe(false);
    expect(store.size).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Clear only memory cache by saving store, clearing, then restoring localStorage
    const savedEntries = Array.from(store.entries());
    clearBuildingsCache();
    for (const [k, v] of savedEntries) store.set(k, v);

    const resB2 = await fetchDomainBuildings(packB);
    expect(resB2.fromCache).toBe(true);
    expect(resB2.buildings).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
