// Vitest suite for `geo/enu.ts` (`REQ-GEO-00`):
// Verifies sub-millimeter parity with Rust `snowline_core::EnuProjector` across 5 global
// ski regions, roundtrip accuracy over 35 km blocks, Three.js X/Z axis signs, and
// exact `sampleHeightmapBilinear` parity with `snowline-export` & `dioramaBuilder.ts`.

import { describe, expect, it } from 'vitest';
import {
  EnuProjector,
  WGS84_A,
  WGS84_E2,
  enuDomainBboxGeo,
  enuToGeo,
  geoToEnu,
  hasValidGeoOrigin,
  isInsideDomainBounds,
  resolveDomainGeoCoords,
  sampleHeightmapBilinear,
} from './enu';

const REFERENCE_RESORTS = [
  { name: 'Les Trois Vallées (FR)', lat: 45.3492, lon: 6.5801 },
  { name: 'Zermatt – Cervinia (CH/IT)', lat: 45.9765, lon: 7.7488 },
  { name: 'Vail (US)', lat: 39.6061, lon: -106.355 },
  { name: 'Niseko United (JP)', lat: 42.8626, lon: 140.6991 },
  { name: 'The Remarkables / Queenstown (NZ)', lat: -45.0545, lon: 168.8134 },
];

describe('REQ-GEO-00 WGS84 <-> ENU exact Rust parity', () => {
  it('matches Rust snowline_core::EnuProjector formula to < 1e-6 m across 5 hemispheres/regions', () => {
    const degToRad = Math.PI / 180.0;
    for (const r of REFERENCE_RESORTS) {
      // Independent direct reference calculation matching `crates/snowline-core/src/geo_enu.rs`
      const latRad = r.lat * degToRad;
      const sinLat = Math.sin(latRad);
      const cosLat = Math.cos(latRad);
      const denom = Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);
      const rN = WGS84_A / denom;
      const rM = (WGS84_A * (1.0 - WGS84_E2)) / (denom * denom * denom);
      const expectedMLat = rM * degToRad;
      const expectedMLon = rN * cosLat * degToRad;

      const targetLat = r.lat + 0.15; // ~16.7 km North
      const targetLon = r.lon - 0.18; // ~14 km West

      const expectedEast = (targetLon - r.lon) * expectedMLon;
      const expectedNorth = (targetLat - r.lat) * expectedMLat;

      const actual = geoToEnu(r.lat, r.lon, targetLat, targetLon);
      expect(Math.abs(actual.eastM - expectedEast)).toBeLessThan(1e-6);
      expect(Math.abs(actual.northM - expectedNorth)).toBeLessThan(1e-6);
      // Verify Three.js local axis mapping: xM = +East, zM = -North (+South)
      expect(actual.xM).toBe(actual.eastM);
      expect(actual.zM).toBe(-actual.northM);
      expect(actual.xM).toBeLessThan(0); // West is -X
      expect(actual.zM).toBeLessThan(0); // North is -Z
    }
  });

  it('roundtrips geoToEnu <-> enuToGeo to < 1e-9 deg over a full 35 km mega-domain span', () => {
    for (const r of REFERENCE_RESORTS) {
      const offsets: Array<[number, number]> = [
        [0, 0],
        [17_500, -17_500], // NE corner of 35 km block
        [-17_500, 17_500], // SW corner of 35 km block
        [8_421.35, 12_903.72],
        [-3_120.5, -9_876.12],
      ];
      for (const [xM, zM] of offsets) {
        const geo = enuToGeo(r.lat, r.lon, xM, zM);
        const back = geoToEnu(r.lat, r.lon, geo.lat, geo.lon);
        expect(Math.abs(back.xM - xM)).toBeLessThan(1e-6);
        expect(Math.abs(back.zM - zM)).toBeLessThan(1e-6);

        const geoBack = enuToGeo(r.lat, r.lon, back.xM, back.zM);
        expect(Math.abs(geoBack.lat - geo.lat)).toBeLessThan(1e-9);
        expect(Math.abs(geoBack.lon - geo.lon)).toBeLessThan(1e-9);
      }
    }
  });

  it('EnuProjector wgs84ToEnu/enuToWgs84 matches top-level helpers cleanly', () => {
    const proj = new EnuProjector(6.5801, 45.3492);
    const e = proj.wgs84ToEnu(6.6001, 45.3692, 2300);
    const helper = geoToEnu(45.3492, 6.5801, 45.3692, 6.6001);
    expect(e.xEast).toBeCloseTo(helper.eastM, 9);
    expect(e.yNorth).toBeCloseTo(helper.northM, 9);
    expect(e.zUp).toBe(2300);

    const back = proj.enuToWgs84(e.xEast, e.yNorth, e.zUp);
    expect(back.lon).toBeCloseTo(6.6001, 10);
    expect(back.lat).toBeCloseTo(45.3692, 10);
    expect(back.elevM).toBe(2300);
  });

  it('enuDomainBboxGeo produces exact South < origin < North and West < origin < East extents', () => {
    const bbox = enuDomainBboxGeo(45.35, 6.58, 12_000, 8_000, 500);
    expect(bbox.south).toBeLessThan(45.35);
    expect(bbox.north).toBeGreaterThan(45.35);
    expect(bbox.west).toBeLessThan(6.58);
    expect(bbox.east).toBeGreaterThan(6.58);

    // Back-project SW and NE corners -> should equal ±(width/2 + margin), ±(depth/2 + margin)
    const sw = geoToEnu(45.35, 6.58, bbox.south, bbox.west);
    const ne = geoToEnu(45.35, 6.58, bbox.north, bbox.east);
    expect(sw.xM).toBeCloseTo(-6500, 5);
    expect(sw.zM).toBeCloseTo(4500, 5); // South = +Z
    expect(ne.xM).toBeCloseTo(6500, 5);
    expect(ne.zM).toBeCloseTo(-4500, 5); // North = -Z
  });
});

describe('REQ-GEO-00 sampleHeightmapBilinear Three.js orientation & interpolation', () => {
  // 3x3 heightmap with distinct corners:
  // Row 0 (North, z = -D/2): NW=1000, N=1200, NE=1400
  // Row 1 (Center, z = 0):    W=1500, C=1700,  E=1900
  // Row 2 (South, z = +D/2): SW=2000, S=2200, SE=2400
  const grid = new Float32Array([1000, 1200, 1400, 1500, 1700, 1900, 2000, 2200, 2400]);

  it('matches PlaneGeometry.rotateX(-PI/2) corners exactly (row 0 = North -Z, col 0 = West -X)', () => {
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, -1000, -500)).toBeCloseTo(1000, 6); // NW
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, 1000, -500)).toBeCloseTo(1400, 6); // NE
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, -1000, 500)).toBeCloseTo(2000, 6); // SW
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, 1000, 500)).toBeCloseTo(2400, 6); // SE
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, 0, 0)).toBeCloseTo(1700, 6); // Center
  });

  it('interpolates interior points bilinearly and clamps out-of-bounds queries cleanly', () => {
    // Midpoint between NW(1000), N(1200), W(1500), C(1700) at x = -500, z = -250
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, -500, -250)).toBeCloseTo(1350, 6);
    // Quarter-way from Center(1700) toward SE(2400): x = +250 (u=1.25), z = +125 (v=1.25)
    // Linear plane: E(x, z) = 1700 + 0.2 * x + 1.0 * z = 1700 + 50 + 125 = 1875
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, 250, 125)).toBeCloseTo(1875, 6);
    // Out-of-bounds clamps to corners
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, -9999, -9999)).toBeCloseTo(1000, 6);
    expect(sampleHeightmapBilinear(grid, 3, 3, 2000, 1000, 9999, 9999)).toBeCloseTo(2400, 6);
  });
});

describe('REQ-GEO-00 geo origin validation & fallback chain', () => {
  it('validates manifest origins and falls back to catalog centroid for weather', () => {
    expect(hasValidGeoOrigin({ origin_lat: 45.35, origin_lon: 6.58 })).toBe(true);
    expect(hasValidGeoOrigin({ origin_lat: 0, origin_lon: 0 })).toBe(false);
    expect(hasValidGeoOrigin({})).toBe(false);

    expect(
      resolveDomainGeoCoords(
        { origin_lat: 45.35, origin_lon: 6.58 },
        { centroid_lat: 45.3, centroid_lon: 6.5 },
      ),
    ).toEqual({ lat: 45.35, lon: 6.58 });

    expect(
      resolveDomainGeoCoords(
        { origin_lat: 0, origin_lon: 0 },
        { centroid_lat: 45.3, centroid_lon: 6.5 },
      ),
    ).toEqual({ lat: 45.3, lon: 6.5 });

    expect(resolveDomainGeoCoords({}, {})).toBeNull();
    expect(isInsideDomainBounds(490, -240, 1000, 500)).toBe(true);
    expect(isInsideDomainBounds(501, 0, 1000, 500)).toBe(false);
  });
});
