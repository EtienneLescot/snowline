#!/usr/bin/env node
// Offline pre-baker for optional `packs/<slug>/buildings.json` (`REQ-BLD-05`, `REQ-R2-01`).
// Uses tight 1.2 km x 1.2 km village clusters around lift bases & run endpoints (max 6 clusters/domain),
// sequential polite Overpass fetches with 3-mirror rotation & backoff retry, and emits compact
// top-level JSON arrays matching `BuildingFootprint3D[]` (`apps/viewer/src/types.ts`).

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const viewerExportsDir = resolve(repoRoot, 'data', 'exports', 'viewer');
const packsDir = resolve(viewerExportsDir, 'packs');
const catalogPath = resolve(viewerExportsDir, 'catalog.json');

// Exact WGS84 constants matching `crates/snowline-core/src/geo_enu.rs` & `apps/viewer/src/geo/enu.ts`
const WGS84_A = 6_378_137.0;
const WGS84_E2 = 0.006_694_379_990_141_316;
const DEG_TO_RAD = Math.PI / 180.0;

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const MAX_CLUSTERS = 6;
const CLUSTER_HALF_M = 600.0; // 1.2 km x 1.2 km tight village box
const CLUSTER_GRID_M = 1000.0;
const CLUSTER_MIN_SEP_M = 1100.0;
const MAX_BUILDINGS_PER_DOMAIN = 2500;
const MIN_FOOTPRINT_AREA_SQM = 18.0;
const DEFAULT_RDP_EPSILON_M = 1.2;
const MAX_POLYGON_VERTICES = 24;
const REQUEST_TIMEOUT_MS = 28_000;

// Guaranteed flagship 62 resorts to always include when pre-baking
const FLAGSHIP_SLUGS = [
  'les-trois-vallees-fr',
  'les-portes-du-soleil-ch',
  'evasion-mont-blanc-fr',
  'paradiski-fr',
  'val-thorens-orelle-fr',
  'tignes-val-d-isere-fr',
  'zermatt-breuil-cervinia-ch',
  'whistler-blackcomb-ca',
  'vail-us',
  'ski-arlberg-at',
  'alpe-d-huez-grand-domaine-fr',
  'brevent-flegere-chamonix-fr',
  'les-grands-montets-fr',
  'val-gardena-it',
  'niseko-united-jp',
  '4-vallees-verbier-la-tzoumaz-nendaz-veysonnaz-thyon-ch',
  'skicircus-saalbach-hinterglemm-leogang-fieberbrunn-at',
  'skiwelt-wilder-kaiser-brixental-at',
  'grandvalira-ad',
  'le-grand-massif-fr',
  'les-sybelles-fr',
  'serre-chevalier-fr',
  'les-deux-alpes-fr',
  'la-plagne-fr',
  'les-arcs-fr',
  'courchevel-fr',
  'meribel-fr',
  'avoriaz-ch',
  'megeve-fr',
  'la-clusaz-fr',
  'espace-diamant-fr',
  'espace-haute-maurienne-vanoise-fr',
  'la-loge-des-gardes-fr',
  'alta-badia-it',
  'cortina-d-ampezzo-it',
  'cortina-tofane-it',
  'livigno-it',
  'drei-zinnen-tre-cime-at',
  'arosa-lenzerheide-ch',
  'corviglia-ch',
  'laax-ch',
  'kitzski-at',
  'silvretta-arena-ischgl-samnaun-at',
  'solden-at',
  'serfaus-fiss-ladis-at',
  '4-berge-skischaukel-schladming-at',
  'snow-space-salzburg-at',
  'schladming-dachstein-at',
  'stubai-at',
  'estacio-d-esqui-baqueira-beret-es',
  'park-city-mountain-resort-us',
  'big-sky-resort-us',
  'aspen-snowmass-us',
  'breckenridge-ski-resort-us',
  'deer-valley-resort-us',
  'jackson-hole-mountain-resort-us',
  'mammoth-mountain-us',
  'palisades-tahoe-olympic-valley-us',
  'steamboat-ski-resort-us',
  'banff-sunshine-village-ca',
  'revelstoke-mountain-resort-ca',
  'hakuba-happo-one-jp',
];

class EnuProjector {
  constructor(originLonDeg, originLatDeg) {
    this.originLonDeg = originLonDeg;
    this.originLatDeg = originLatDeg;
    const latRad = originLatDeg * DEG_TO_RAD;
    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const denom = Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);
    const rN = WGS84_A / denom;
    const rM = (WGS84_A * (1.0 - WGS84_E2)) / (denom * denom * denom);
    this.metersPerDegLat = rM * DEG_TO_RAD;
    this.metersPerDegLon = rN * cosLat * DEG_TO_RAD;
  }

  toEnu(lat, lon) {
    const eastM = (lon - this.originLonDeg) * this.metersPerDegLon;
    const northM = (lat - this.originLatDeg) * this.metersPerDegLat;
    return { xM: eastM, zM: -northM };
  }

  fromEnu(xM, zM) {
    const eastM = xM;
    const northM = -zM;
    const lon =
      Math.abs(this.metersPerDegLon) > 1e-9
        ? this.originLonDeg + eastM / this.metersPerDegLon
        : this.originLonDeg;
    const lat = this.originLatDeg + northM / this.metersPerDegLat;
    return { lat, lon };
  }
}

function hashBuildingId(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0x100000000;
}

function pointToSegmentDistSq(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-12) return (px - ax) ** 2 + (pz - az) ** 2;
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = ax + t * dx;
  const qz = az + t * dz;
  return (px - qx) ** 2 + (pz - qz) ** 2;
}

function rdpOpenChain(points, epsSq) {
  if (points.length <= 2) return points;
  const first = points[0];
  const last = points[points.length - 1];
  let maxDistSq = -1;
  let splitIdx = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const dSq = pointToSegmentDistSq(
      points[i][0],
      points[i][1],
      first[0],
      first[1],
      last[0],
      last[1],
    );
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      splitIdx = i;
    }
  }
  if (maxDistSq > epsSq) {
    const left = rdpOpenChain(points.slice(0, splitIdx + 1), epsSq);
    const right = rdpOpenChain(points.slice(splitIdx), epsSq);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function simplifyPolygonRdp(ring, epsilonM = DEFAULT_RDP_EPSILON_M, maxVertices = MAX_POLYGON_VERTICES) {
  if (ring.length <= 3) return ring.slice();

  const simplifyOnce = (pts, eps) => {
    let idxA = 0;
    let idxB = 0;
    let maxDistSq = -1;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dSq = (pts[i][0] - pts[j][0]) ** 2 + (pts[i][1] - pts[j][1]) ** 2;
        if (dSq > maxDistSq) {
          maxDistSq = dSq;
          idxA = i;
          idxB = j;
        }
      }
    }
    if (idxA === idxB) return pts.slice(0, 3);
    const chain1 = [];
    for (let k = idxA; ; k = (k + 1) % n) {
      chain1.push(pts[k]);
      if (k === idxB) break;
    }
    const chain2 = [];
    for (let k = idxB; ; k = (k + 1) % n) {
      chain2.push(pts[k]);
      if (k === idxA) break;
    }
    const epsSq = eps * eps;
    const s1 = rdpOpenChain(chain1, epsSq);
    const s2 = rdpOpenChain(chain2, epsSq);
    return s1.slice(0, -1).concat(s2.slice(0, -1));
  };

  let eps = epsilonM;
  let simplified = simplifyOnce(ring, eps);
  let attempts = 0;
  while (simplified.length > maxVertices && attempts < 6) {
    eps *= 1.6;
    const next = simplifyOnce(ring, eps);
    if (next.length < 3) break;
    simplified = next;
    attempts++;
  }

  if (simplified.length > maxVertices) {
    const step = simplified.length / maxVertices;
    const decimated = [];
    for (let i = 0; i < maxVertices; i++) {
      decimated.push(simplified[Math.floor(i * step)]);
    }
    simplified = decimated;
  }
  return simplified.length >= 3 ? simplified : ring.slice(0, Math.min(ring.length, maxVertices));
}

function signedDoubleAreaXZ(ring) {
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % n];
    sum += x0 * z1 - x1 * z0;
  }
  return sum;
}

function isConvexRing(ring) {
  const n = ring.length;
  if (n < 3) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % n];
    const [x2, z2] = ring[(i + 2) % n];
    const cross = (x1 - x0) * (z2 - z1) - (z1 - z0) * (x2 - x1);
    if (Math.abs(cross) < 1e-6) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

const TALL_TYPES = new Set([
  'hotel',
  'apartments',
  'commercial',
  'resort',
  'public',
  'train_station',
  'civic',
  'retail',
  'office',
  'hospital',
  'school',
  'university',
]);

const LOW_TYPES = new Set([
  'garage',
  'garages',
  'shed',
  'barn',
  'service',
  'roof',
  'carport',
  'kiosk',
  'toilets',
]);

const PITCHED_ROOF_SHAPES = new Set([
  'gabled',
  'hipped',
  'pyramidal',
  'pitched',
  'half-hipped',
  'skillion',
  'gambrel',
  'mansard',
  'saltbox',
]);

function inferBuildingHeightM(tags) {
  const rawHeight = tags.height ?? tags['building:height'];
  if (rawHeight) {
    const cleaned = String(rawHeight).trim().toLowerCase().replace(',', '.');
    const match = cleaned.match(
      /^([+-]?\d+(?:\.\d+)?)\s*(m|meter|meters|metre|metres|ft|feet|foot|')?/,
    );
    if (match) {
      let val = parseFloat(match[1]);
      const unit = match[2] ?? 'm';
      if (Number.isFinite(val) && val > 0) {
        if (unit === 'ft' || unit === 'feet' || unit === 'foot' || unit === "'") {
          val *= 0.3048;
        }
        return Math.max(3.0, Math.min(60.0, val));
      }
    }
  }

  const rawLevels = tags['building:levels'];
  if (rawLevels) {
    const levels = parseFloat(String(rawLevels).trim().replace(',', '.'));
    if (Number.isFinite(levels) && levels > 0) {
      const rawRoofLevels = tags['roof:levels'];
      const roofLevels = rawRoofLevels
        ? parseFloat(String(rawRoofLevels).trim().replace(',', '.'))
        : 0;
      const effectiveLevels =
        levels + (Number.isFinite(roofLevels) && roofLevels > 0 ? roofLevels * 0.65 : 0);
      return Math.max(3.5, Math.min(55.0, effectiveLevels * 3.2));
    }
  }

  const bType = String(tags.building ?? 'yes').trim().toLowerCase();
  const tourism = String(tags.tourism ?? '').trim().toLowerCase();
  const amenity = String(tags.amenity ?? '').trim().toLowerCase();

  if (
    TALL_TYPES.has(bType) ||
    tourism === 'hotel' ||
    tourism === 'apartment' ||
    tourism === 'resort'
  ) {
    return 10.5;
  }
  if (LOW_TYPES.has(bType) || amenity === 'toilets' || amenity === 'shelter') {
    return 4.2;
  }
  return 7.5;
}

const NAMED_ROOF_HEX = {
  slate: '#475569',
  grey: '#64748b',
  gray: '#64748b',
  darkgrey: '#334155',
  darkgray: '#334155',
  charcoal: '#334155',
  black: '#262d38',
  anthracite: '#2f3844',
  brown: '#5c4033',
  darkbrown: '#463026',
  saddlebrown: '#6b4226',
  red: '#8b3a2b',
  darkred: '#6f2c22',
  terracotta: '#9c4a35',
  maroon: '#6d2b2b',
  orange: '#a85532',
  copper: '#4a6b5d',
  green: '#3f5f4e',
  darkgreen: '#2d4739',
  silver: '#94a3b8',
  lightgrey: '#94a3b8',
  lightgray: '#94a3b8',
  white: '#e2e8f0',
  blue: '#3b5978',
};

function parseOsmMetricMeters(raw) {
  if (!raw) return undefined;
  const cleaned = String(raw).trim().toLowerCase().replace(',', '.');
  const match = cleaned.match(
    /^([+-]?\d+(?:\.\d+)?)\s*(m|meter|meters|metre|metres|ft|feet|foot|')?/,
  );
  if (!match) return undefined;
  let val = parseFloat(match[1]);
  if (!Number.isFinite(val)) return undefined;
  const unit = match[2] ?? 'm';
  if (unit === 'ft' || unit === 'feet' || unit === 'foot' || unit === "'") {
    val *= 0.3048;
  }
  return val;
}

function parseBuildingLevels(tags) {
  const raw = tags['building:levels'];
  if (!raw) return undefined;
  const val = parseFloat(String(raw).trim().replace(',', '.'));
  if (!Number.isFinite(val) || val <= 0) return undefined;
  return Math.max(1, Math.min(20, Math.round(val)));
}

function parseRoofShape(tags) {
  const raw = String(tags['roof:shape'] ?? '').trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === 'flat') return 'flat';
  if (raw === 'gabled' || raw === 'gambrel' || raw === 'saltbox' || raw === 'pitched') {
    return 'gabled';
  }
  if (raw === 'hipped' || raw === 'half-hipped' || raw === 'mansard') {
    return 'hipped';
  }
  if (raw === 'pyramidal' || raw === 'cone' || raw === 'dome' || raw === 'onion') {
    return 'pyramidal';
  }
  if (raw === 'skillion' || raw === 'lean_to') {
    return 'skillion';
  }
  return undefined;
}

function parseRoofHeightM(tags, heightM) {
  const val = parseOsmMetricMeters(tags['roof:height']);
  if (val === undefined || val < 0.5) return undefined;
  const maxRoof = Math.max(0.5, Math.min(20.0, heightM * 0.75));
  return Math.round(Math.max(0.5, Math.min(maxRoof, val)) * 10) / 10;
}

function parseMinHeightM(tags, heightM) {
  let val = parseOsmMetricMeters(tags.min_height);
  if (val === undefined && tags['building:min_level']) {
    const minLvl = parseFloat(String(tags['building:min_level']).trim().replace(',', '.'));
    if (Number.isFinite(minLvl) && minLvl > 0) val = minLvl * 3.2;
  }
  if (val === undefined || val <= 0.1 || val >= heightM - 1.0) return undefined;
  return Math.round(val * 10) / 10;
}

function parseWallMaterial(tags) {
  const aerialway = String(tags.aerialway ?? '').trim().toLowerCase();
  const bType = String(tags.building ?? tags['building:part'] ?? '').trim().toLowerCase();
  if (aerialway === 'station' || bType === 'station' || bType === 'train_station') {
    return 'station';
  }
  const mat = String(
    tags['building:material'] ?? tags['building:facade:material'] ?? tags.material ?? '',
  )
    .trim()
    .toLowerCase();
  if (mat) {
    if (/wood|timber|log|plank|larch|pine|cedar/.test(mat)) return 'timber';
    if (/stone|granite|limestone|masonry|slate|brick|sandstone|rubble/.test(mat)) return 'stone';
    if (/plaster|stucco|render|lime|adobe|clay/.test(mat)) return 'plaster';
    if (/glass|metal|steel|concrete|mirror|alumin|panel|cladding/.test(mat)) return 'modern';
  }
  const col = String(tags['building:colour'] ?? tags.colour ?? '').trim().toLowerCase();
  if (col) {
    if (/brown|sienna|peru|tan|ochre|wood|chestnut|mahogany/.test(col)) return 'timber';
    if (/white|cream|ivory|beige|linen|yellow|peach|sand|bisque/.test(col)) return 'plaster';
    if (/grey|gray|silver|slate|anthracite|charcoal/.test(col)) return 'stone';
  }
  return undefined;
}

function sanitizeRoofColorHex(raw) {
  if (!raw) return undefined;
  const cleaned = String(raw).trim().toLowerCase();
  if (!cleaned) return undefined;
  const fullHex = /^#?([0-9a-f]{6})$/.exec(cleaned);
  if (fullHex) return `#${fullHex[1]}`;
  const shortHex = /^#?([0-9a-f]{3})$/.exec(cleaned);
  if (shortHex) {
    const [r, g, b] = shortHex[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return NAMED_ROOF_HEX[cleaned.replace(/[\s_-]+/g, '')];
}

function classifyRoofStyle(tags, polygon, areaSqM, heightM) {
  const shape = String(tags['roof:shape'] ?? '').trim().toLowerCase();
  if (shape === 'flat') return 'flat';
  if (PITCHED_ROOF_SHAPES.has(shape)) return 'pitched';
  if (polygon.length <= 6 && areaSqM <= 900 && heightM <= 18 && isConvexRing(polygon)) {
    return 'pitched';
  }
  return 'flat';
}

function collectAnchorPointsXZ(vectors) {
  let totalPts = 0;
  for (const r of vectors.runs) totalPts += Math.floor(r.points.length / 3);
  for (const l of vectors.lifts) totalPts += Math.floor(l.points.length / 3);
  if (totalPts === 0) return new Float32Array(0);

  const stride = totalPts > 4000 ? Math.ceil(totalPts / 4000) : 1;
  const coords = [];
  for (const l of vectors.lifts) {
    const n = Math.floor(l.points.length / 3);
    for (let i = 0; i < n; i++) {
      if (i === 0 || i === n - 1 || i % stride === 0) {
        coords.push(l.points[i * 3], l.points[i * 3 + 2]);
      }
    }
  }
  for (const r of vectors.runs) {
    const n = Math.floor(r.points.length / 3);
    for (let i = 0; i < n; i += stride) {
      coords.push(r.points[i * 3], r.points[i * 3 + 2]);
    }
  }
  return new Float32Array(coords);
}

function minDistSqToAnchors(x, z, anchors) {
  let best = Infinity;
  for (let i = 0; i + 1 < anchors.length; i += 2) {
    const dx = x - anchors[i];
    const dz = z - anchors[i + 1];
    const dSq = dx * dx + dz * dz;
    if (dSq < best) best = dSq;
  }
  return best;
}

/**
 * Extracts up to `MAX_CLUSTERS` (6) tight `1.2 km x 1.2 km` WGS84 bounding boxes
 * centered on the densest village lift-base & run-end clusters (`REQ-BLD-05`).
 */
function computeVillageClusterBboxesGeo(manifest, vectors) {
  const halfW = Math.max(100, manifest.bounds_m.width_x_m * 0.5 - 15);
  const halfD = Math.max(100, manifest.bounds_m.depth_z_m * 0.5 - 15);
  const skiMinY = manifest.bounds_m.skiable_min_y_m ?? manifest.bounds_m.terrain_min_y_m;
  const skiMaxY = manifest.bounds_m.skiable_max_y_m ?? manifest.bounds_m.terrain_max_y_m;
  const midVillageElevCap = skiMinY + (skiMaxY - skiMinY) * 0.6;

  // Weighted village seed points in ENU (xM, zM)
  const seeds = [];
  for (const lift of vectors.lifts ?? []) {
    const pts = lift.points;
    if (!pts || pts.length < 6) continue;
    const x0 = pts[0];
    const y0 = pts[1];
    const z0 = pts[2];
    const last = pts.length - 3;
    const x1 = pts[last];
    const y1 = pts[last + 1];
    const z1 = pts[last + 2];

    const lower = y0 <= y1 ? { x: x0, y: y0, z: z0 } : { x: x1, y: y1, z: z1 };
    const upper = y0 <= y1 ? { x: x1, y: y1, z: z1 } : { x: x0, y: y0, z: z0 };
    seeds.push({ x: lower.x, z: lower.z, w: 3.0 });

    const isAccessLift =
      lift.lift_type === 'gondola' ||
      lift.lift_type === 'cable_car' ||
      lift.lift_type === 'funicular' ||
      lift.lift_type === 'train';
    if (isAccessLift || upper.y <= midVillageElevCap) {
      seeds.push({ x: upper.x, z: upper.z, w: isAccessLift ? 2.2 : 1.0 });
    }
  }

  for (const run of vectors.runs ?? []) {
    const pts = run.points;
    if (!pts || pts.length < 6) continue;
    const last = pts.length - 3;
    seeds.push({ x: pts[last], z: pts[last + 2], w: 1.0 });
  }

  const proj = new EnuProjector(manifest.origin_lon, manifest.origin_lat);
  const toGeoBox = (cx, cz) => {
    const x0 = Math.max(-halfW, cx - CLUSTER_HALF_M);
    const x1 = Math.min(halfW, cx + CLUSTER_HALF_M);
    const z0 = Math.max(-halfD, cz - CLUSTER_HALF_M);
    const z1 = Math.min(halfD, cz + CLUSTER_HALF_M);
    // South = +Z (z1), North = -Z (z0)
    const sw = proj.fromEnu(x0, z1);
    const ne = proj.fromEnu(x1, z0);
    return {
      south: sw.lat,
      west: sw.lon,
      north: ne.lat,
      east: ne.lon,
    };
  };

  if (seeds.length === 0) {
    return [toGeoBox(0, 0)];
  }

  // Bucket seeds into 1 km grid cells
  const cells = new Map();
  for (const s of seeds) {
    const gx = Math.floor(s.x / CLUSTER_GRID_M);
    const gz = Math.floor(s.z / CLUSTER_GRID_M);
    const key = `${gx},${gz}`;
    let c = cells.get(key);
    if (!c) {
      c = { wx: 0, wz: 0, w: 0 };
      cells.set(key, c);
    }
    c.wx += s.x * s.w;
    c.wz += s.z * s.w;
    c.w += s.w;
  }

  const ranked = [...cells.values()]
    .map((c) => ({ x: c.wx / c.w, z: c.wz / c.w, w: c.w }))
    .sort((a, b) => b.w - a.w);

  // Greedy clustering with 1.1 km minimum center separation (up to 6 clusters)
  const sepSq = CLUSTER_MIN_SEP_M * CLUSTER_MIN_SEP_M;
  const clusters = [];
  for (const cand of ranked) {
    let merged = false;
    for (const cl of clusters) {
      const dx = cand.x - cl.x;
      const dz = cand.z - cl.z;
      if (dx * dx + dz * dz < sepSq) {
        const totalW = cl.w + cand.w;
        cl.x = (cl.x * cl.w + cand.x * cand.w) / totalW;
        cl.z = (cl.z * cl.w + cand.z * cand.w) / totalW;
        cl.w = totalW;
        merged = true;
        break;
      }
    }
    if (!merged && clusters.length < MAX_CLUSTERS) {
      clusters.push({ ...cand });
    }
  }

  return clusters.map((c) => toGeoBox(c.x, c.z));
}

function parseOverpassBuildings(elements, manifest, vectors) {
  const proj = new EnuProjector(manifest.origin_lon, manifest.origin_lat);
  const maxX = Math.max(0, manifest.bounds_m.width_x_m * 0.5 - 10);
  const maxZ = Math.max(0, manifest.bounds_m.depth_z_m * 0.5 - 10);

  const seenIds = new Set();
  const parsed = [];

  for (const el of elements) {
    if (!el || el.id == null) continue;
    const id = `way/${el.id}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const geom = el.geometry;
    if (!geom || geom.length < 4) continue;
    const tags = el.tags ?? {};
    if (tags.building === 'no' || tags['building:part'] === 'no') continue;
    if (tags.location === 'underground') continue;
    if (tags['building:levels'] === '0' && parseFloat(tags.layer ?? '0') < 0) continue;

    const first = proj.toEnu(geom[0].lat, geom[0].lon);
    const last = proj.toEnu(geom[geom.length - 1].lat, geom[geom.length - 1].lon);
    const closeDistSq = (first.xM - last.xM) ** 2 + (first.zM - last.zM) ** 2;
    if (closeDistSq > 4.0) continue;

    const rawRing = [];
    for (let i = 0; i < geom.length - 1; i++) {
      const p = proj.toEnu(geom[i].lat, geom[i].lon);
      if (rawRing.length > 0) {
        const prev = rawRing[rawRing.length - 1];
        if ((p.xM - prev[0]) ** 2 + (p.zM - prev[1]) ** 2 < 0.04) continue;
      }
      rawRing.push([p.xM, p.zM]);
    }
    if (rawRing.length < 3) continue;

    const twiceArea = signedDoubleAreaXZ(rawRing);
    const areaSqM = Math.abs(twiceArea) * 0.5;
    if (areaSqM < MIN_FOOTPRINT_AREA_SQM) continue;

    let cx = 0;
    let cz = 0;
    for (const [x, z] of rawRing) {
      cx += x;
      cz += z;
    }
    cx /= rawRing.length;
    cz /= rawRing.length;
    if (Math.abs(cx) > maxX || Math.abs(cz) > maxZ) continue;

    if (twiceArea > 0) rawRing.reverse();

    const simplified = simplifyPolygonRdp(rawRing, DEFAULT_RDP_EPSILON_M, MAX_POLYGON_VERTICES);
    if (simplified.length < 3) continue;
    if (signedDoubleAreaXZ(simplified) > 0) simplified.reverse();

    const heightM = Math.round(inferBuildingHeightM(tags) * 10) / 10;
    const roofStyle = classifyRoofStyle(tags, simplified, areaSqM, heightM);
    const buildingType = String(
      tags.tourism || tags.building || tags['building:part'] || 'yes',
    )
      .trim()
      .toLowerCase();

    // Compact 0.1 m coordinate quantization (`REQ-BLD-06`, keeps R2 gzip < 150 KB/resort)
    const roundedPoly = simplified.map(([x, z]) => [
      Math.round(x * 10) / 10,
      Math.round(z * 10) / 10,
    ]);

    const footprint = {
      id,
      polygon: roundedPoly,
      centroidXM: Math.round(cx * 10) / 10,
      centroidZM: Math.round(cz * 10) / 10,
      heightM,
      roofStyle,
      buildingType,
      areaSqM: Math.round(areaSqM * 10) / 10,
      hash: Math.round(hashBuildingId(id) * 10000) / 10000,
    };

    const levels = parseBuildingLevels(tags);
    if (levels !== undefined) footprint.levels = levels;
    const roofShape = parseRoofShape(tags);
    if (roofShape !== undefined) footprint.roofShape = roofShape;
    const roofHeightM = parseRoofHeightM(tags, heightM);
    if (roofHeightM !== undefined) footprint.roofHeightM = roofHeightM;
    const minHeightM = parseMinHeightM(tags, heightM);
    if (minHeightM !== undefined) footprint.minHeightM = minHeightM;
    const wallMat = parseWallMaterial(tags);
    if (wallMat !== undefined) footprint.wallMat = wallMat;
    const roofColor = sanitizeRoofColorHex(tags['roof:colour']);
    if (roofColor !== undefined) footprint.roofColor = roofColor;

    parsed.push(footprint);
  }

  if (parsed.length <= MAX_BUILDINGS_PER_DOMAIN) {
    return parsed;
  }

  const anchors = collectAnchorPointsXZ(vectors);
  const scored = parsed.map((b) => ({
    b,
    distSq:
      anchors.length > 0
        ? minDistSqToAnchors(b.centroidXM, b.centroidZM, anchors)
        : b.centroidXM ** 2 + b.centroidZM ** 2,
  }));
  scored.sort((a, b) => a.distSq - b.distSq || a.b.id.localeCompare(b.b.id));
  return scored.slice(0, MAX_BUILDINGS_PER_DOMAIN).map((s) => s.b);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let mirrorCursor = 0;

async function fetchOverpassSingle(url, query) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'Snowline3D/1.3 (+https://snowline.etiennelescot.workers.dev)',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const text = await res.text();
    const json = JSON.parse(text);
    return Array.isArray(json.elements) ? json.elements : [];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOverpassBboxes(bboxes) {
  const unionLines = bboxes
    .map((b) => {
      const box = `${b.south.toFixed(5)},${b.west.toFixed(5)},${b.north.toFixed(5)},${b.east.toFixed(5)}`;
      return `way["building"](${box});way["building:part"](${box});`;
    })
    .join('');
  const query = `[out:json][timeout:22][maxsize:12582912];(${unionLines});out tags geom;`;

  let lastErr = null;
  for (let round = 0; round < 2; round++) {
    for (let m = 0; m < OVERPASS_MIRRORS.length; m++) {
      const idx = (mirrorCursor + m) % OVERPASS_MIRRORS.length;
      const url = OVERPASS_MIRRORS[idx];
      try {
        const elements = await fetchOverpassSingle(url, query);
        // Advance mirror cursor slightly to spread load politely
        mirrorCursor = (idx + 1) % OVERPASS_MIRRORS.length;
        return elements;
      } catch (err) {
        lastErr = err;
        const backoffMs = err?.status === 429 ? 2500 * (round + 1) : 900 * (round + 1);
        await sleep(backoffMs);
      }
    }
  }

  // Fallback: split into smaller 2-bbox chunks if full union timed out
  if (bboxes.length > 2) {
    const merged = [];
    for (let i = 0; i < bboxes.length; i += 2) {
      const sub = bboxes.slice(i, i + 2);
      const part = await fetchOverpassBboxes(sub);
      merged.push(...part);
      await sleep(700);
    }
    return merged;
  }

  throw lastErr ?? new Error('All Overpass mirrors failed');
}

function parseCliArgs(argv) {
  const opts = {
    top: 62,
    slugs: null,
    force: false,
    retryEmpty: false,
    delayMs: 900,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--top' && argv[i + 1]) opts.top = Math.max(1, parseInt(argv[++i], 10));
    else if (a === '--slugs' && argv[i + 1]) {
      opts.slugs = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--force') opts.force = true;
    else if (a === '--retry-empty') opts.retryEmpty = true;
    else if (a === '--delay' && argv[i + 1]) opts.delayMs = Math.max(200, parseInt(argv[++i], 10));
  }
  return opts;
}

function hasValidBakedBuildings(path, retryEmpty) {
  if (!existsSync(path)) return false;
  try {
    const arr = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(arr)) return false;
    if (retryEmpty && arr.length === 0) return false;
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const targetSlugs = [];
  const seen = new Set();

  const addIfPackReady = (slug) => {
    if (seen.has(slug)) return;
    const dir = join(packsDir, slug);
    if (existsSync(join(dir, 'manifest.json')) && existsSync(join(dir, 'vectors.json'))) {
      seen.add(slug);
      targetSlugs.push(slug);
    }
  };

  if (opts.slugs) {
    for (const s of opts.slugs) addIfPackReady(s);
  } else {
    // Always prioritize the 62 flagship resorts first
    for (const s of FLAGSHIP_SLUGS) addIfPackReady(s);
    // Fill up to `opts.top` from `catalog.json` (sorted by groomed_surface_3d_ha DESC)
    if (existsSync(catalogPath)) {
      const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
      for (const entry of catalog) {
        if (targetSlugs.length >= opts.top) break;
        if (entry?.slug) addIfPackReady(entry.slug);
      }
    }
  }

  console.log(
    `Bake-buildings plan: ${targetSlugs.length} target resort(s), delay=${opts.delayMs}ms, force=${opts.force}`,
  );

  let baked = 0;
  let skipped = 0;
  let failed = 0;
  let totalBuildings = 0;

  for (let i = 0; i < targetSlugs.length; i++) {
    const slug = targetSlugs[i];
    const packDir = join(packsDir, slug);
    const outPath = join(packDir, 'buildings.json');

    if (!opts.force && hasValidBakedBuildings(outPath, opts.retryEmpty)) {
      const existing = JSON.parse(readFileSync(outPath, 'utf8'));
      skipped++;
      totalBuildings += existing.length;
      continue;
    }

    const manifest = JSON.parse(readFileSync(join(packDir, 'manifest.json'), 'utf8'));
    if (
      typeof manifest.origin_lat !== 'number' ||
      typeof manifest.origin_lon !== 'number' ||
      (Math.abs(manifest.origin_lat) < 1e-6 && Math.abs(manifest.origin_lon) < 1e-6)
    ) {
      console.warn(`[${i + 1}/${targetSlugs.length}] SKIP ${slug}: missing origin_lat/origin_lon`);
      skipped++;
      continue;
    }

    const vectors = JSON.parse(readFileSync(join(packDir, 'vectors.json'), 'utf8'));
    const bboxes = computeVillageClusterBboxesGeo(manifest, vectors);
    const t0 = Date.now();

    try {
      const elements = await fetchOverpassBboxes(bboxes);
      const buildings = parseOverpassBuildings(elements, manifest, vectors);
      const tmpPath = `${outPath}.part`;
      const serialized = JSON.stringify(buildings);
      writeFileSync(tmpPath, serialized, 'utf8');
      renameSync(tmpPath, outPath);

      baked++;
      totalBuildings += buildings.length;
      const kb = (Buffer.byteLength(serialized, 'utf8') / 1024).toFixed(1);
      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(
        `[${i + 1}/${targetSlugs.length}] OK ${slug}: ${buildings.length} buildings (${bboxes.length} clusters, ${kb} KB) in ${sec}s`,
      );
    } catch (err) {
      failed++;
      console.error(
        `[${i + 1}/${targetSlugs.length}] FAIL ${slug}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (i + 1 < targetSlugs.length) {
      await sleep(opts.delayMs);
    }
  }

  console.log(
    `Bake-buildings done: baked=${baked}, skipped=${skipped}, failed=${failed}, total_buildings=${totalBuildings}`,
  );
  if (failed > 0 && baked === 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Fatal bake-buildings error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
