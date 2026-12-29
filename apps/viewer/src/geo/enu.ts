// Exact WGS84 <-> Local ENU tangent-plane projection & bilinear heightmap sampler (`REQ-GEO-00`).
// Mathematical 1:1 mirror of Rust `snowline_core::EnuProjector` (`crates/snowline-core/src/geo_enu.rs`)
// and `snowline_export::sample_heightmap_bilinear` (`crates/snowline-export/src/lib.rs`).
//
// Coordinate convention (identical to `vectors.json` and `dioramaBuilder.ts`):
// - `xM = +eastM`  (East is +X, West is -X)
// - `zM = -northM` (South is +Z, North is -Z; heightmap row 0 is North `-depthZM / 2`)
// - `yM = elevation_m` (Up is +Y, before `WORLD_SCALE` and `exag`)

import type { CatalogEntry, Domain3DPackManifest } from '../types';

/** WGS84 semi-major axis in meters (exact match to `snowline-core`). */
export const WGS84_A = 6_378_137.0;
/** WGS84 first eccentricity squared: `e² = 2f - f²` (exact match to `snowline-core`). */
export const WGS84_E2 = 0.006_694_379_990_141_316;

const DEG_TO_RAD = Math.PI / 180.0;

export interface EnuCoords {
  /** Three.js local X in meters (`+East`), identical to `eastM`. */
  xM: number;
  /** Three.js local Z in meters (`+South = -North`), identical to `-northM`. */
  zM: number;
  /** Classical ENU East offset from origin in meters. */
  eastM: number;
  /** Classical ENU North offset from origin in meters. */
  northM: number;
}

export interface GeoCoords {
  lat: number;
  lon: number;
}

export interface GeoBbox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/**
 * Local tangent-plane ellipsoidal WGS84 projector matching `snowline_core::EnuProjector`
 * to `< 1e-6 m` in IEEE-754 double precision (`< 0.5 m` co-registration over 35 km blocks).
 */
export class EnuProjector {
  readonly originLonDeg: number;
  readonly originLatDeg: number;
  readonly metersPerDegLon: number;
  readonly metersPerDegLat: number;

  constructor(originLonDeg: number, originLatDeg: number) {
    this.originLonDeg = originLonDeg;
    this.originLatDeg = originLatDeg;

    const latRad = originLatDeg * DEG_TO_RAD;
    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const denom = Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);

    // Prime vertical radius of curvature R_N
    const rN = WGS84_A / denom;
    // Meridian radius of curvature R_M
    const rM = (WGS84_A * (1.0 - WGS84_E2)) / (denom * denom * denom);

    this.metersPerDegLat = rM * DEG_TO_RAD;
    this.metersPerDegLon = rN * cosLat * DEG_TO_RAD;
  }

  static fromLatLon(originLatDeg: number, originLonDeg: number): EnuProjector {
    return new EnuProjector(originLonDeg, originLatDeg);
  }

  /** Projects WGS84 `(lat, lon)` to Three.js local `(xM, zM)` and classical `(eastM, northM)`. */
  toEnu(lat: number, lon: number): EnuCoords {
    const eastM = (lon - this.originLonDeg) * this.metersPerDegLon;
    const northM = (lat - this.originLatDeg) * this.metersPerDegLat;
    return {
      xM: eastM,
      zM: -northM,
      eastM,
      northM,
    };
  }

  /** Inverse-projects Three.js local `(xM = eastM, zM = -northM)` back to WGS84 `(lat, lon)`. */
  fromEnu(xM: number, zM: number): GeoCoords {
    const eastM = xM;
    const northM = -zM;
    const lon =
      Math.abs(this.metersPerDegLon) > 1e-9
        ? this.originLonDeg + eastM / this.metersPerDegLon
        : this.originLonDeg;
    const lat = this.originLatDeg + northM / this.metersPerDegLat;
    return { lat, lon };
  }

  /** Spec-alias matching `snowline_core::EnuProjector::to_enu` (`(lon, lat, elevM)` -> `{ xEast, yNorth, zUp }`). */
  wgs84ToEnu(lon: number, lat: number, elevM = 0): { xEast: number; yNorth: number; zUp: number } {
    const xEast = (lon - this.originLonDeg) * this.metersPerDegLon;
    const yNorth = (lat - this.originLatDeg) * this.metersPerDegLat;
    return { xEast, yNorth, zUp: elevM };
  }

  /** Spec-alias matching `snowline_core::EnuProjector::from_enu` (`(xEast, yNorth, zUp)` -> `{ lon, lat, elevM }`). */
  enuToWgs84(
    xEast: number,
    yNorth: number,
    zUp = 0,
  ): { lon: number; lat: number; elevM: number } {
    const lon =
      Math.abs(this.metersPerDegLon) > 1e-9
        ? this.originLonDeg + xEast / this.metersPerDegLon
        : this.originLonDeg;
    const lat = this.originLatDeg + yNorth / this.metersPerDegLat;
    return { lon, lat, elevM: zUp };
  }
}

/**
 * Projects a WGS84 `(lat, lon)` coordinate into local metric Three.js / ENU coordinates
 * centered on `(originLat, originLon)`.
 * Returns `{ xM, zM, eastM, northM }` where `xM = +East` and `zM = +South = -North`.
 */
export function geoToEnu(
  originLat: number,
  originLon: number,
  lat: number,
  lon: number,
): EnuCoords {
  return new EnuProjector(originLon, originLat).toEnu(lat, lon);
}

/**
 * Inverse-projects local Three.js metric coordinates `(xM = +East, zM = +South = -North)`
 * back into WGS84 `{ lat, lon }` decimal degrees.
 */
export function enuToGeo(
  originLat: number,
  originLon: number,
  xM: number,
  zM: number,
): GeoCoords {
  return new EnuProjector(originLon, originLat).fromEnu(xM, zM);
}

/**
 * Computes the WGS84 bounding box `{ south, west, north, east }` covering a domain block
 * of size `widthXM × depthZM` centered at `(originLat, originLon)`, optionally expanded by `marginM`.
 */
export function enuDomainBboxGeo(
  originLat: number,
  originLon: number,
  widthXM: number,
  depthZM: number,
  marginM = 0,
): GeoBbox {
  const proj = new EnuProjector(originLon, originLat);
  const halfW = widthXM * 0.5 + marginM;
  const halfD = depthZM * 0.5 + marginM;
  // South is +Z, North is -Z, West is -X, East is +X
  const sw = proj.fromEnu(-halfW, halfD);
  const ne = proj.fromEnu(halfW, -halfD);
  return {
    south: Math.max(-89.9999, Math.min(89.9999, sw.lat)),
    west: sw.lon,
    north: Math.max(-89.9999, Math.min(89.9999, ne.lat)),
    east: ne.lon,
  };
}

/**
 * Exact bilinear elevation sampler over a decoded row-major heightmap (`elevations[iz * gridX + ix]`),
 * matching `snowline_export::sample_heightmap_bilinear` and Three.js `PlaneGeometry.rotateX(-PI/2)`
 * in `dioramaBuilder.ts`:
 * - `xM` in `[-widthXM/2, +widthXM/2]` (`ix = 0` is West `-widthXM/2`, `ix = gridX - 1` is East `+widthXM/2`)
 * - `zM` in `[-depthZM/2, +depthZM/2]` (`iz = 0` is North `-depthZM/2`, `iz = gridZ - 1` is South `+depthZM/2`)
 */
export function sampleHeightmapBilinear(
  elevations: ArrayLike<number>,
  gridX: number,
  gridZ: number,
  widthXM: number,
  depthZM: number,
  xM: number,
  zM: number,
): number {
  if (gridX < 2 || gridZ < 2 || elevations.length < gridX * gridZ) {
    return elevations.length > 0 ? elevations[0] : 0;
  }
  if (widthXM <= 0 || depthZM <= 0) {
    return elevations[0];
  }

  const uNorm = Math.max(0, Math.min(1, (xM + 0.5 * widthXM) / widthXM));
  const vNorm = Math.max(0, Math.min(1, (zM + 0.5 * depthZM) / depthZM));
  const u = uNorm * (gridX - 1);
  const v = vNorm * (gridZ - 1);

  const x0 = Math.min(Math.floor(u), gridX - 2);
  const z0 = Math.min(Math.floor(v), gridZ - 2);
  const tx = u - x0;
  const tz = v - z0;

  const row0 = z0 * gridX;
  const row1 = (z0 + 1) * gridX;
  const e00 = elevations[row0 + x0];
  const e10 = elevations[row0 + x0 + 1];
  const e01 = elevations[row1 + x0];
  const e11 = elevations[row1 + x0 + 1];

  const e0 = e00 + (e10 - e00) * tx;
  const e1 = e01 + (e11 - e01) * tx;
  return e0 + (e1 - e0) * tz;
}

/**
 * Returns `true` iff a `Domain3DPackManifest` carries a valid v1.2 exact ENU origin (`REQ-GEO-00`).
 */
export function hasValidGeoOrigin(
  manifest: Pick<Domain3DPackManifest, 'origin_lat' | 'origin_lon'> | null | undefined,
): boolean {
  if (!manifest) return false;
  const lat = manifest.origin_lat;
  const lon = manifest.origin_lon;
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    (Math.abs(lat) > 1e-6 || Math.abs(lon) > 1e-6)
  );
}

/**
 * Resolves coarse WGS84 coordinates for weather queries (`REQ-GEO-00` §1.1.C):
 * prioritizes exact `manifest.origin_lat/origin_lon`, falling back to `entry.centroid_lat/centroid_lon`.
 */
export function resolveDomainGeoCoords(
  manifest?: Pick<Domain3DPackManifest, 'origin_lat' | 'origin_lon'> | null,
  entry?: Pick<CatalogEntry, 'centroid_lat' | 'centroid_lon'> | null,
): GeoCoords | null {
  if (hasValidGeoOrigin(manifest)) {
    return { lat: manifest!.origin_lat!, lon: manifest!.origin_lon! };
  }
  if (entry) {
    const lat = entry.centroid_lat;
    const lon = entry.centroid_lon;
    if (
      typeof lat === 'number' &&
      typeof lon === 'number' &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      (Math.abs(lat) > 1e-6 || Math.abs(lon) > 1e-6)
    ) {
      return { lat, lon };
    }
  }
  return null;
}

/** Returns `true` if local `(xM, zM)` lies within the terrain block bounds (with optional inward inset). */
export function isInsideDomainBounds(
  xM: number,
  zM: number,
  widthXM: number,
  depthZM: number,
  insetM = 0,
): boolean {
  const maxX = Math.max(0, widthXM * 0.5 - insetM);
  const maxZ = Math.max(0, depthZM * 0.5 - insetM);
  return Math.abs(xM) <= maxX && Math.abs(zM) <= maxZ;
}
