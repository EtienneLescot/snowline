// Tier 1 Local Landmarks Extractor & Tier 2 OSM Spatial Noise Filter (`REQ-LMK-01`, `REQ-LMK-02`, SDD v1.6.3).
// Extracts zero-latency (`0 ms`) geographic landmarks from `catalog.json` + `vectors.json`
// and cleanly merges/deduplicates asynchronously fetched OSM places & summits.

import {
  geoToEnu,
  hasValidGeoOrigin,
  sampleHeightmapBilinear,
} from './enu';
import type {
  CatalogEntry,
  Domain3DVectors,
  LiftType,
  Loaded3DPack,
} from '../types';

export type LandmarkKind = 'sector' | 'village' | 'peak';

export interface DomainLandmark3D {
  id: string;
  name: string;
  kind: LandmarkKind;
  /** Local ENU metric coordinates (m) inside `contentGroup` (`+X = East`, `+Z = South`). */
  xM: number;
  zM: number;
  /** Ground elevation sampled from `pack.elevations` (m). */
  elevM: number;
  /** Declared elevation (e.g. OSM `ele` or summit height) for `△ Name · 3 653 m` display. */
  displayElevM?: number;
  /** Priority score for sorting and 2D anti-overlap resolution (higher = more important). */
  priority: number;
  /** Transparent data provenance (`catalog` | `lifts` | `osm`). */
  source: 'catalog' | 'lifts' | 'osm';
}

const BOUNDS_MARGIN_M = 150;
const SECTOR_MIN_SPACING_M = 850;
const SPATIAL_SECTOR_MAX_DIST_TO_SKI_M = 1200;
const LIFT_PEAK_MAX_COUNT = 3;
const LIFT_PEAK_MIN_SPACING_M = 1200;
const LIFT_PEAK_SECTOR_CLEARANCE_M = 500;
const LOCALITY_FALLBACK_RADIUS_M = 900;
const LOCALITY_CLUSTER_RADIUS_M = 1100;

const OSM_VILLAGE_MAX_DIST_TO_SKI_M = 950;
const OSM_DEDUP_RADIUS_M = 900;
const OSM_PEAK_MIN_SPACING_M = 1200;
const OSM_MAX_PEAKS = 4;

const ELIGIBLE_PEAK_LIFT_WEIGHT: Partial<Record<LiftType, number>> = {
  cable_car: 12,
  gondola: 9,
  funicular: 8,
  mixed_lift: 7,
  chair_lift: 4,
};

const GENERIC_LIFT_NAMES = new Set([
  'village',
  'base',
  'station',
  'center',
  'centre',
  'nord',
  'sud',
  'est',
  'ouest',
  'north',
  'south',
  'east',
  'west',
  'beginner',
  'beginners',
  'debutant',
  'debutants',
  'magic carpet',
  'carpet',
  'tapis',
  'tapis roulant',
  'tapis baby',
  'baby',
  'kids',
  'kid',
  'jardin',
  'jardin d enfants',
  'kindergarten',
  'kinderland',
  'school',
  'ski school',
  'ecole',
  'esf',
  'snowpark',
  'park',
  'funpark',
  'liaison',
  'link',
  'retour',
  'return',
  'parking',
  'piste',
  'glacier',
  'glaciers',
  'gondola',
  'lift',
  'express',
  'chair',
  'chairlift',
  'telecabine',
  'telepherique',
  'telesiege',
  'teleski',
  'funiculaire',
  'funitel',
  'cable car',
  'cableway',
  'tram',
  'tramway',
  'train',
  'metro',
  'shuttle',
  'bus',
  'handle tow',
  'rope tow',
  'tow',
  'platter',
  't bar',
  'poma',
  'drag lift',
  'surface lift',
  'learning',
  'practice',
  'bunny',
  'nursery',
  'club',
  'club piou piou',
  'piou piou',
  'marmottons',
  'ourson',
  'oursons',
  'luge',
  'toboggan',
  'tubing',
  'main',
  'summit',
  'top',
  'peak',
  'bottom',
  'valley',
  'vallee',
  'montagne',
  'mountain',
  'front',
  'back',
  'mid',
  'middle',
  'upper',
  'lower',
  'sector',
  'secteur',
  'zone',
  'area',
  'test',
]);

const GENERIC_LIFT_PREFIX_RE =
  /^(?:tapis|magic carpet|jardin|baby|kinder|parking|navette|skibus|bus|liaison|retour|ecole|esf|beginner|debutant)\b/i;

// Leading technical lift prefixes across FR / EN / DE / IT / ES
const LIFT_PREFIX_PATTERNS: RegExp[] = [
  /^(?:t[eé]l[eé]cabine|t[eé]l[eé]ph[eé]rique|t[eé]l[eé]si[eè]ge|t[eé]l[eé]ski|t[eé]l[eé]mix|t[eé]l[eé]puls[eé]|t[eé]l[eé]benne|funiculaire|funitel|funifor|remont[eé]e)\b(?:\s+(?:d[eé]brayable|express|fixe))?\s*(?:(?:de\s+la|de\s+l['’]|des|du|de|d['’]|la|le|l['’])\s*)?/i,
  /^(?:funivia|cabinovia|seggiovia|telecabina|telesilla|telesqu[ií]|ovovia|sciovia)\b\s*(?:(?:delle|degli|della|dello|dell['’]|del|de\s+la|de\s+los|de\s+las|di|de|d['’]|la|il|el)\s*)?/i,
  /^(?:gondelbahn|seilbahn|pendelbahn|kabinenbahn|sesselbahn|sessellift|skilift|schlepplift|standseilbahn|bergbahn|umlaufbahn|gletscherbahn)\b\s*/i,
  /^(?:aerial\s+tramway|aerial\s+tram|cable\s+car|gondola|chairlift|chair\s+lift|express\s+lift|express\s+quad|high[- ]speed\s+quad|detachable\s+quad|tramway|tram|lift)\b\s*(?:(?:of|to|the)\s+)?/i,
  /^(?:tsd|tc|tsf|ts|tk|tph|dmc|3s)\s*\d*\s*(?:(?:de\s+la|de\s+l['’]|des|du|de|d['’]|la|le|l['’])\s*)?/i,
];

// Trailing technical lift suffixes across FR / EN / DE / IT / ES
const LIFT_SUFFIX_PATTERNS: RegExp[] = [
  /\s*(?:#\s*\d+|\b\d+[a-b]?)\s*$/i,
  /\s+\b(?:I|II|III|IV|V|VI)\b\s*$/,
  /\s+(?:express\s+lift|express\s+quad|high[- ]speed\s+quad|detachable\s+quad|quad\s+chair|triple\s+chair|double\s+chair|chairlift|chair\s+lift|cable\s+car|cableway|glacier\s+ride|glacier\s+paradise|aerial\s+tramway|aerial\s+tram|gondola|tramway|tram|express|lift|quad|six[- ]pack)\s*$/i,
  /\s+(?:t[eé]l[eé]cabine|t[eé]l[eé]ph[eé]rique|t[eé]l[eé]si[eè]ge|t[eé]l[eé]ski|funiculaire|funitel|funifor|d[eé]brayable|tsd\d*|tc\d*|tsf\d*|ts\d*|tk\d*|tph\d*|dmc|3s)\s*$/i,
  /\s+(?:gletscherbahn|gondelbahn|seilbahn|sesselbahn|sessellift|skilift|bergbahn|pendelbahn|kabinenbahn|umlaufbahn)\s*$/i,
];

/** Normalizes a landmark name for accent-insensitive, punctuation-insensitive matching. */
export function normalizeLandmarkName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`´\-–—\/_.,:;()!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsWholePhrase(haystackNorm: string, needleNorm: string): boolean {
  if (needleNorm.length < 3 || haystackNorm.length <= needleNorm.length) {
    return false;
  }
  return ` ${haystackNorm} `.includes(` ${needleNorm} `);
}

function namesCollide(normA: string, normB: string): boolean {
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  if (Math.min(normA.length, normB.length) < 4) return false;
  return containsWholePhrase(normA, normB) || containsWholePhrase(normB, normA);
}

function stripTechnicalAffixes(input: string): string {
  let s = input.trim();
  for (let pass = 0; pass < 4; pass++) {
    const before = s;
    for (const re of LIFT_PREFIX_PATTERNS) {
      s = s.replace(re, '').trim();
    }
    for (const re of LIFT_SUFFIX_PATTERNS) {
      s = s.replace(re, '').trim();
    }
    // Strip German compound suffix "-bahn" / "bahn" on multi-character stems (e.g. Vallugabahn -> Valluga)
    s = s.replace(/([\p{L}]{4,})(?:-?bahn)\b/iu, '$1').trim();
    // Trim stray leading/trailing separators
    s = s.replace(/^[\-–—:·\/'’\s]+|[\-–—:·\/'’\s]+$/g, '').trim();
    if (s === before) break;
  }
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Cleans a raw OSM/OpenSkiData lift name into a concise summit/ridge landmark label
 * (e.g. `"Télécabine de la Grande Motte"` -> `"Grande Motte"`,
 * `"Funivia del Plateau Rosa, Plateau Rosa cableway"` -> `"Plateau Rosa"`,
 * `"Tapis Baby 1"` -> `null`).
 */
export function cleanLiftPeakName(rawName: string): string | null {
  if (!rawName || typeof rawName !== 'string') return null;

  // Drop parenthetical annotations and take primary alias before comma / semicolon
  let candidate = rawName.replace(/\s*\([^)]*\)/g, ' ').trim();
  if (!candidate) return null;
  const aliasParts = candidate.split(/[,;]/);
  candidate = (aliasParts[0] ?? '').trim();
  if (!candidate) return null;

  // For station-to-station route names ("A - B" / "A -> B"), prefer the upper destination segment
  const routeSegments = candidate
    .split(/\s+(?:->|→|–|—|-)\s+/)
    .map((seg) => seg.trim())
    .filter(Boolean);
  if (routeSegments.length >= 2) {
    const destClean = stripTechnicalAffixes(routeSegments[routeSegments.length - 1]);
    const destNorm = normalizeLandmarkName(destClean);
    if (
      destClean.length >= 3 &&
      !GENERIC_LIFT_NAMES.has(destNorm) &&
      !GENERIC_LIFT_PREFIX_RE.test(destNorm)
    ) {
      candidate = destClean;
    } else {
      candidate = stripTechnicalAffixes(routeSegments[0]);
    }
  } else {
    candidate = stripTechnicalAffixes(candidate);
  }

  // Re-capitalize first letter if stripping French articles left a lowercase initial
  if (candidate.length > 0 && candidate[0] === candidate[0].toLowerCase()) {
    candidate = candidate[0].toUpperCase() + candidate.slice(1);
  }

  if (candidate.length < 3 || candidate.length > 36) return null;
  if (!/\p{L}/u.test(candidate)) return null;

  const norm = normalizeLandmarkName(candidate);
  if (!norm || norm.length < 3) return null;
  if (GENERIC_LIFT_NAMES.has(norm)) return null;
  if (GENERIC_LIFT_PREFIX_RE.test(norm)) return null;

  return candidate;
}

function collectSkiAnchorsXZ(vectors: Domain3DVectors, maxPoints = 15_000): Float32Array {
  let totalPts = 0;
  for (const r of vectors.runs) totalPts += Math.floor(r.points.length / 3);
  for (const l of vectors.lifts) totalPts += Math.floor(l.points.length / 3);
  if (totalPts === 0) return new Float32Array(0);

  const stride = totalPts > maxPoints ? Math.ceil(totalPts / maxPoints) : 1;
  const coords: number[] = [];

  for (const l of vectors.lifts) {
    const n = Math.floor(l.points.length / 3);
    for (let i = 0; i < n; i++) {
      if (i === 0 || i === n - 1 || i % stride === 0) {
        const x = l.points[i * 3];
        const z = l.points[i * 3 + 2];
        if (Number.isFinite(x) && Number.isFinite(z)) {
          coords.push(x, z);
        }
      }
    }
  }

  for (const r of vectors.runs) {
    const n = Math.floor(r.points.length / 3);
    for (let i = 0; i < n; i++) {
      if (i === 0 || i === n - 1 || i % stride === 0) {
        const x = r.points[i * 3];
        const z = r.points[i * 3 + 2];
        if (Number.isFinite(x) && Number.isFinite(z)) {
          coords.push(x, z);
        }
      }
    }
  }

  return new Float32Array(coords);
}

function minDistSqXZ(xM: number, zM: number, anchors: Float32Array): number {
  let best = Infinity;
  for (let i = 0; i + 1 < anchors.length; i += 2) {
    const dx = xM - anchors[i];
    const dz = zM - anchors[i + 1];
    const dSq = dx * dx + dz * dz;
    if (dSq < best) best = dSq;
  }
  return best;
}

function distSq2D(ax: number, az: number, bx: number, bz: number): number {
  const dx = ax - bx;
  const dz = az - bz;
  return dx * dx + dz * dz;
}

function samplePackElevM(pack: Loaded3DPack, xM: number, zM: number): number {
  const widthXM = pack.manifest.bounds_m.width_x_m;
  const depthZM = pack.manifest.bounds_m.depth_z_m;
  const halfW = widthXM * 0.5;
  const halfD = depthZM * 0.5;
  const clampedX = Math.max(-halfW, Math.min(halfW, xM));
  const clampedZ = Math.max(-halfD, Math.min(halfD, zM));
  return sampleHeightmapBilinear(
    pack.elevations,
    pack.manifest.heightmap.grid_x,
    pack.manifest.heightmap.grid_z,
    widthXM,
    depthZM,
    clampedX,
    clampedZ,
  );
}

function findPrimaryLowClusterXZ(pack: Loaded3DPack): { xM: number; zM: number } {
  const minY = pack.manifest.bounds_m.skiable_min_y_m;
  const maxY = pack.manifest.bounds_m.skiable_max_y_m;
  const lowCutoffY = minY + Math.max(120, (maxY - minY) * 0.45);
  const halfW = pack.manifest.bounds_m.width_x_m * 0.5;
  const halfD = pack.manifest.bounds_m.depth_z_m * 0.5;

  interface LowAnchor {
    x: number;
    z: number;
    y: number;
    w: number;
  }

  const allLowAnchors: LowAnchor[] = [];
  const filteredLowAnchors: LowAnchor[] = [];

  for (const lift of pack.vectors.lifts) {
    const pts = lift.points;
    if (pts.length < 6) continue;
    const last = pts.length - 3;
    const lowIdx = pts[1] <= pts[last + 1] ? 0 : last;
    const x = pts[lowIdx];
    const y = pts[lowIdx + 1];
    const z = pts[lowIdx + 2];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const anchor: LowAnchor = {
      x: Math.max(-halfW, Math.min(halfW, x)),
      z: Math.max(-halfD, Math.min(halfD, z)),
      y,
      w: 1.5,
    };
    allLowAnchors.push(anchor);
    if (y <= lowCutoffY) filteredLowAnchors.push(anchor);
  }

  if (filteredLowAnchors.length === 0) {
    for (const run of pack.vectors.runs) {
      const pts = run.points;
      if (pts.length < 6) continue;
      const last = pts.length - 3;
      const lowIdx = pts[1] <= pts[last + 1] ? 0 : last;
      const x = pts[lowIdx];
      const y = pts[lowIdx + 1];
      const z = pts[lowIdx + 2];
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const anchor: LowAnchor = {
        x: Math.max(-halfW, Math.min(halfW, x)),
        z: Math.max(-halfD, Math.min(halfD, z)),
        y,
        w: 1.0,
      };
      allLowAnchors.push(anchor);
      if (y <= lowCutoffY) filteredLowAnchors.push(anchor);
    }
  }

  const anchors = filteredLowAnchors.length > 0 ? filteredLowAnchors : allLowAnchors;
  if (anchors.length === 0) {
    return { xM: 0, zM: 0 };
  }

  // Pick the densest low-altitude cluster (avoids placing a village centroid in an empty ridge between two valleys)
  const radiusSq = LOCALITY_CLUSTER_RADIUS_M * LOCALITY_CLUSTER_RADIUS_M;
  let bestWeight = -1;
  let bestX = anchors[0].x;
  let bestZ = anchors[0].z;

  for (let i = 0; i < anchors.length; i++) {
    const seed = anchors[i];
    let sumW = 0;
    let sumWX = 0;
    let sumWZ = 0;
    for (let j = 0; j < anchors.length; j++) {
      const other = anchors[j];
      if (distSq2D(seed.x, seed.z, other.x, other.z) <= radiusSq) {
        sumW += other.w;
        sumWX += other.x * other.w;
        sumWZ += other.z * other.w;
      }
    }
    if (sumW > bestWeight) {
      bestWeight = sumW;
      bestX = sumWX / sumW;
      bestZ = sumWZ / sumW;
    }
  }

  return { xM: bestX, zM: bestZ };
}

interface SectorCandidate {
  entry: CatalogEntry;
  normName: string;
  isDirectHierarchy: boolean;
  xM: number;
  zM: number;
  elevM: number;
  priority: number;
}

function isCompositeAggregateName(rawName: string): boolean {
  return /\s+[-–—\/]\s+/.test(rawName) || rawName.includes('/');
}

/**
 * Tier 1 instant local landmarks extractor (`REQ-LMK-01`, `0 ms`, zero network calls):
 * 1. Sub-resorts & sectors (`kind: 'sector'`, `priority: 100..150`) from `child_domain_ids`
 *    plus spatially nested `sub_resort`/`standalone` catalog entries, deduplicating redundant
 *    composite aggregates and enforcing `>= 850 m` spacing.
 * 2. Up to `3` well-spaced (`>= 1 200 m`) major named lift summits (`kind: 'peak'`, `priority: 40..75`).
 * 3. Optional `entry.locality` fallback village (`kind: 'village'`, `priority: 65`) at the
 *    densest low lift base cluster when no sector sits within `900 m`.
 */
export function extractLocalLandmarks(
  pack: Loaded3DPack,
  entry: CatalogEntry | undefined,
  catalog: CatalogEntry[],
  catalogById: Map<string, CatalogEntry>,
): DomainLandmark3D[] {
  const widthXM = pack.manifest.bounds_m.width_x_m;
  const depthZM = pack.manifest.bounds_m.depth_z_m;
  const halfW = widthXM * 0.5;
  const halfD = depthZM * 0.5;
  const maxX = halfW + BOUNDS_MARGIN_M;
  const maxZ = halfD + BOUNDS_MARGIN_M;

  const domainId = entry?.id ?? pack.manifest.domain_id;
  const domainNormName = normalizeLandmarkName(entry?.name ?? pack.manifest.name);
  const skiAnchors = collectSkiAnchorsXZ(pack.vectors);

  const acceptedSectors: DomainLandmark3D[] = [];
  const acceptedSectorNorms: string[] = [];

  // ---------------------------------------------------------------------------
  // 1. Sectors (`kind: 'sector'`, `priority: 100..150`)
  // ---------------------------------------------------------------------------
  if (hasValidGeoOrigin(pack.manifest)) {
    const originLat = pack.manifest.origin_lat!;
    const originLon = pack.manifest.origin_lon!;

    const candidateMap = new Map<string, { cand: CatalogEntry; isDirectHierarchy: boolean }>();
    const addCandidate = (cand: CatalogEntry | undefined, isDirectHierarchy: boolean) => {
      if (!cand || cand.id === domainId || cand.kind === 'regional_pass') return;
      const existing = candidateMap.get(cand.id);
      if (existing) {
        if (isDirectHierarchy) existing.isDirectHierarchy = true;
      } else {
        candidateMap.set(cand.id, { cand, isDirectHierarchy });
      }
    };

    // Walk direct children (and 1 level of grandchildren so sub-resorts under linked sub-areas are discovered)
    if (entry?.child_domain_ids) {
      for (const childId of entry.child_domain_ids) {
        const child = catalogById.get(childId);
        addCandidate(child, true);
        if (child?.child_domain_ids) {
          for (const grandChildId of child.child_domain_ids) {
            addCandidate(catalogById.get(grandChildId), true);
          }
        }
      }
    }

    // Also include parent-linked children or spatially nested sub_resort / standalone entries
    for (const cand of catalog) {
      if (cand.id === domainId || cand.kind === 'regional_pass') continue;
      if (entry && Array.isArray(cand.parent_domain_ids) && cand.parent_domain_ids.includes(entry.id)) {
        addCandidate(cand, true);
      } else if (cand.kind === 'sub_resort' || cand.kind === 'standalone') {
        addCandidate(cand, false);
      }
    }

    const projected: SectorCandidate[] = [];
    const maxSkiDistSq = SPATIAL_SECTOR_MAX_DIST_TO_SKI_M * SPATIAL_SECTOR_MAX_DIST_TO_SKI_M;

    for (const { cand, isDirectHierarchy } of candidateMap.values()) {
      const lat = cand.centroid_lat;
      const lon = cand.centroid_lon;
      if (
        typeof lat !== 'number' ||
        typeof lon !== 'number' ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lon)
      ) {
        continue;
      }
      const trimmedName = cand.name?.trim();
      if (!trimmedName) continue;
      const normName = normalizeLandmarkName(trimmedName);
      if (!normName || normName === domainNormName) continue;

      const enu = geoToEnu(originLat, originLon, lat, lon);
      if (Math.abs(enu.xM) > maxX || Math.abs(enu.zM) > maxZ) continue;

      // Prevent unrelated neighboring standalone resorts sitting in an empty corner of the rectangular DEM block
      if (!isDirectHierarchy && skiAnchors.length > 0) {
        if (minDistSqXZ(enu.xM, enu.zM, skiAnchors) > maxSkiDistSq) {
          continue;
        }
      }

      const runBonus = Math.min(
        40,
        Math.round(Math.log1p(Math.max(1, cand.downhill_run_count)) * 6.4),
      );
      const hierarchyBonus = isDirectHierarchy ? 5 : 0;
      const concisenessBonus = trimmedName.length <= 18 ? 5 : trimmedName.length <= 28 ? 2 : 0;
      const priority = Math.max(100, Math.min(150, 100 + runBonus + hierarchyBonus + concisenessBonus));

      projected.push({
        entry: cand,
        normName,
        isDirectHierarchy,
        xM: enu.xM,
        zM: enu.zM,
        elevM: samplePackElevM(pack, enu.xM, enu.zM),
        priority,
      });
    }

    // Deduplicate redundant composite aggregates (e.g. drop "Val Thorens - Orelle" when "Val Thorens" / "Orelle" exist,
    // drop "Champéry – Les Crosets – Champoussin – Morgins" when "Champéry" / "Morgins" exist)
    const filteredSectors = projected.filter((candA) => {
      const hasMultiSeparator = isCompositeAggregateName(candA.entry.name);
      const isLinkedParent =
        candA.entry.kind === 'linked_area' && candA.entry.child_domain_ids.length > 0;
      if (!hasMultiSeparator && !isLinkedParent) return true;

      const childSet = new Set(candA.entry.child_domain_ids);
      for (const candB of projected) {
        if (candB.entry.id === candA.entry.id) continue;
        if (candB.normName.length >= candA.normName.length) continue;

        if (containsWholePhrase(candA.normName, candB.normName)) {
          return false;
        }
        if (
          isLinkedParent &&
          hasMultiSeparator &&
          childSet.has(candB.entry.id)
        ) {
          return false;
        }
      }
      return true;
    });

    filteredSectors.sort(
      (a, b) =>
        b.priority - a.priority ||
        b.entry.downhill_run_count - a.entry.downhill_run_count ||
        a.entry.name.length - b.entry.name.length ||
        a.entry.name.localeCompare(b.entry.name),
    );

    const minSpacingSq = SECTOR_MIN_SPACING_M * SECTOR_MIN_SPACING_M;
    for (const cand of filteredSectors) {
      if (acceptedSectorNorms.some((n) => n === cand.normName)) continue;
      if (
        acceptedSectors.some((s) => distSq2D(s.xM, s.zM, cand.xM, cand.zM) < minSpacingSq)
      ) {
        continue;
      }
      acceptedSectors.push({
        id: `sector:${cand.entry.slug}`,
        name: cand.entry.name.trim(),
        kind: 'sector',
        xM: cand.xM,
        zM: cand.zM,
        elevM: cand.elevM,
        priority: cand.priority,
        source: 'catalog',
      });
      acceptedSectorNorms.push(cand.normName);
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Major Lift Peaks (`kind: 'peak'`, `priority: 40..75`, up to 3, `>= 1 200 m`)
  // ---------------------------------------------------------------------------
  interface PeakCandidate {
    id: string;
    name: string;
    normName: string;
    xM: number;
    zM: number;
    elevM: number;
    priority: number;
  }

  const minY = pack.manifest.bounds_m.skiable_min_y_m;
  const maxY = pack.manifest.bounds_m.skiable_max_y_m;
  const spanY = Math.max(100, maxY - minY);
  const eligibleLiftCount = pack.vectors.lifts.filter(
    (l) => l.name && ELIGIBLE_PEAK_LIFT_WEIGHT[l.lift_type] !== undefined,
  ).length;

  const peakByNorm = new Map<string, PeakCandidate>();

  for (const lift of pack.vectors.lifts) {
    const typeWeight = ELIGIBLE_PEAK_LIFT_WEIGHT[lift.lift_type];
    if (typeWeight === undefined || !lift.name) continue;

    const cleaned = cleanLiftPeakName(lift.name);
    if (!cleaned) continue;
    const normName = normalizeLandmarkName(cleaned);
    if (!normName || normName === domainNormName) continue;

    const pts = lift.points;
    if (pts.length < 3) continue;

    let bestY = -Infinity;
    let topX = NaN;
    let topZ = NaN;
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const y = pts[i + 1];
      if (Number.isFinite(y) && y > bestY) {
        bestY = y;
        topX = pts[i];
        topZ = pts[i + 2];
      }
    }
    if (!Number.isFinite(topX) || !Number.isFinite(topZ)) continue;
    if (Math.abs(topX) > maxX || Math.abs(topZ) > maxZ) continue;

    const groundElev = samplePackElevM(pack, topX, topZ);
    const summitElev = Math.max(bestY, groundElev);
    const relAlt = Math.max(0, Math.min(1, (summitElev - minY) / spanY));
    if (eligibleLiftCount >= 5 && relAlt < 0.45) continue;

    const riseBonus = Math.min(8, Math.round(Math.max(0, lift.vertical_rise_m) / 110));
    const priority = Math.max(40, Math.min(75, Math.round(40 + relAlt * 18 + typeWeight + riseBonus)));

    const prev = peakByNorm.get(normName);
    if (!prev || priority > prev.priority || (priority === prev.priority && groundElev > prev.elevM)) {
      peakByNorm.set(normName, {
        id: `lift-peak:${lift.id}`,
        name: cleaned,
        normName,
        xM: topX,
        zM: topZ,
        elevM: groundElev,
        priority,
      });
    }
  }

  const sortedPeaks = Array.from(peakByNorm.values()).sort(
    (a, b) =>
      b.priority - a.priority ||
      b.elevM - a.elevM ||
      a.name.length - b.name.length ||
      a.name.localeCompare(b.name),
  );

  const acceptedPeaks: DomainLandmark3D[] = [];
  const peakSpacingSq = LIFT_PEAK_MIN_SPACING_M * LIFT_PEAK_MIN_SPACING_M;
  const peakSectorClearSq = LIFT_PEAK_SECTOR_CLEARANCE_M * LIFT_PEAK_SECTOR_CLEARANCE_M;

  for (const cand of sortedPeaks) {
    if (acceptedPeaks.length >= LIFT_PEAK_MAX_COUNT) break;
    if (acceptedSectorNorms.some((sn) => namesCollide(sn, cand.normName))) continue;
    if (
      acceptedSectors.some((s) => distSq2D(s.xM, s.zM, cand.xM, cand.zM) < peakSectorClearSq)
    ) {
      continue;
    }
    if (
      acceptedPeaks.some((p) => distSq2D(p.xM, p.zM, cand.xM, cand.zM) < peakSpacingSq)
    ) {
      continue;
    }

    acceptedPeaks.push({
      id: cand.id,
      name: cand.name,
      kind: 'peak',
      xM: cand.xM,
      zM: cand.zM,
      elevM: cand.elevM,
      displayElevM: Math.round(cand.elevM),
      priority: cand.priority,
      source: 'lifts',
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Fallback `entry.locality` Village (`kind: 'village'`, `priority: 65`)
  // ---------------------------------------------------------------------------
  const results: DomainLandmark3D[] = [...acceptedSectors, ...acceptedPeaks];

  const rawLocality = entry?.locality?.trim();
  if (rawLocality && rawLocality.length >= 2 && rawLocality.length <= 36) {
    const localityNorm = normalizeLandmarkName(rawLocality);
    const isValidLocality =
      localityNorm.length >= 2 &&
      localityNorm !== domainNormName &&
      !GENERIC_LIFT_NAMES.has(localityNorm) &&
      !acceptedSectorNorms.some((sn) => namesCollide(sn, localityNorm));

    if (isValidLocality) {
      const cluster = findPrimaryLowClusterXZ(pack);
      const fallbackRadiusSq = LOCALITY_FALLBACK_RADIUS_M * LOCALITY_FALLBACK_RADIUS_M;
      const coveredBySector = acceptedSectors.some(
        (s) => distSq2D(s.xM, s.zM, cluster.xM, cluster.zM) < fallbackRadiusSq,
      );
      if (!coveredBySector) {
        results.push({
          id: 'local:locality',
          name: rawLocality,
          kind: 'village',
          xM: cluster.xM,
          zM: cluster.zM,
          elevM: samplePackElevM(pack, cluster.xM, cluster.zM),
          priority: 65,
          source: 'catalog',
        });
      }
    }
  }

  results.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  return results;
}

/**
 * Tier 2 spatial noise filter & deduplicating merger (`REQ-LMK-02`):
 * - Strictly rejects OSM `village` candidates located `> 950 m` XZ from any run/lift vertex.
 * - Retains up to `4` prominent OSM `peak` candidates spaced `>= 1 200 m` apart.
 * - Deduplicates against existing Tier 1 `local` landmarks (`< 900 m` or normalized name match),
 *   allowing verified higher-priority OSM villages to replace a coarse `local:locality` fallback.
 * - Returns combined array sorted by descending `priority`.
 */
export function filterAndMergeOsmLandmarks(
  local: DomainLandmark3D[],
  osmCandidates: DomainLandmark3D[],
  pack: Loaded3DPack,
): DomainLandmark3D[] {
  if (osmCandidates.length === 0) {
    return [...local].sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  }

  const maxX = pack.manifest.bounds_m.width_x_m * 0.5 + BOUNDS_MARGIN_M;
  const maxZ = pack.manifest.bounds_m.depth_z_m * 0.5 + BOUNDS_MARGIN_M;
  const skiAnchors = collectSkiAnchorsXZ(pack.vectors);
  const villageMaxDistSq = OSM_VILLAGE_MAX_DIST_TO_SKI_M * OSM_VILLAGE_MAX_DIST_TO_SKI_M;
  const dedupRadiusSq = OSM_DEDUP_RADIUS_M * OSM_DEDUP_RADIUS_M;
  const peakSpacingSq = OSM_PEAK_MIN_SPACING_M * OSM_PEAK_MIN_SPACING_M;

  const localHard = local.filter((l) => l.id !== 'local:locality');
  const localFallback = local.find((l) => l.id === 'local:locality') ?? null;
  const localHardWithNorm = localHard.map((l) => ({
    landmark: l,
    norm: normalizeLandmarkName(l.name),
  }));
  const localPeaks = localHard.filter((l) => l.kind === 'peak');

  const rawVillages: Array<{ cand: DomainLandmark3D; norm: string; skiDistSq: number }> = [];
  const rawPeaks: Array<{ cand: DomainLandmark3D; norm: string; skiDistM: number; rank: number }> = [];

  const minY = pack.manifest.bounds_m.skiable_min_y_m;
  const maxY = pack.manifest.bounds_m.skiable_max_y_m;
  const spanY = Math.max(200, maxY - minY);

  for (const cand of osmCandidates) {
    const trimmed = cand.name?.trim();
    if (!trimmed) continue;
    const norm = normalizeLandmarkName(trimmed);
    if (!norm) continue;
    if (
      !Number.isFinite(cand.xM) ||
      !Number.isFinite(cand.zM) ||
      Math.abs(cand.xM) > maxX ||
      Math.abs(cand.zM) > maxZ
    ) {
      continue;
    }

    // Deduplicate against all non-fallback local landmarks (spatial `< 900 m` OR normalized name match)
    const collidesWithLocal = localHardWithNorm.some(
      ({ landmark, norm: locNorm }) =>
        namesCollide(norm, locNorm) ||
        distSq2D(landmark.xM, landmark.zM, cand.xM, cand.zM) < dedupRadiusSq,
    );
    if (collidesWithLocal) continue;

    const skiDistSq =
      skiAnchors.length > 0 ? minDistSqXZ(cand.xM, cand.zM, skiAnchors) : 0;

    if (cand.kind === 'peak') {
      // Respect minimum peak spacing against existing local lift peaks
      if (localPeaks.some((p) => distSq2D(p.xM, p.zM, cand.xM, cand.zM) < peakSpacingSq)) {
        continue;
      }
      const skiDistM = Math.sqrt(skiDistSq);
      const elev = cand.displayElevM ?? cand.elevM;
      const proxBonus =
        skiDistM <= 1200 ? 14 : skiDistM <= 2500 ? 8 : skiDistM <= 4500 ? 2 : -4;
      const elevBonus = Math.max(-5, Math.min(22, ((elev - minY) / spanY) * 14));
      rawPeaks.push({
        cand: { ...cand, name: trimmed },
        norm,
        skiDistM,
        rank: cand.priority + proxBonus + elevBonus,
      });
    } else {
      // Strict spatial noise filter: OSM village/place MUST be `<= 950 m` XZ from at least one run/lift vertex
      if (skiAnchors.length > 0 && skiDistSq > villageMaxDistSq) {
        continue;
      }
      rawVillages.push({
        cand: { ...cand, name: trimmed },
        norm,
        skiDistSq,
      });
    }
  }

  // Accept OSM villages with descending priority, `>= 900 m` spacing, and unique normalized names
  rawVillages.sort(
    (a, b) =>
      b.cand.priority - a.cand.priority ||
      a.skiDistSq - b.skiDistSq ||
      a.cand.name.localeCompare(b.cand.name),
  );

  const acceptedVillages: Array<{ landmark: DomainLandmark3D; norm: string }> = [];
  for (const item of rawVillages) {
    const collides = acceptedVillages.some(
      ({ landmark, norm }) =>
        namesCollide(norm, item.norm) ||
        distSq2D(landmark.xM, landmark.zM, item.cand.xM, item.cand.zM) < dedupRadiusSq,
    );
    if (collides) continue;
    acceptedVillages.push({ landmark: item.cand, norm: item.norm });
  }

  // Keep `local:locality` fallback unless superseded by a verified OSM village right at the same place/cluster
  let keepFallback = localFallback !== null;
  if (localFallback) {
    const fallbackNorm = normalizeLandmarkName(localFallback.name);
    const superseded = acceptedVillages.some(
      ({ landmark, norm }) =>
        namesCollide(norm, fallbackNorm) ||
        (landmark.priority >= localFallback.priority &&
          distSq2D(landmark.xM, landmark.zM, localFallback.xM, localFallback.zM) < dedupRadiusSq),
    );
    if (superseded) {
      keepFallback = false;
    }
  }

  // Accept up to `4` prominent OSM peaks spaced `>= 1 200 m` apart and not colliding with accepted villages
  rawPeaks.sort(
    (a, b) =>
      b.rank - a.rank ||
      (b.cand.displayElevM ?? b.cand.elevM) - (a.cand.displayElevM ?? a.cand.elevM) ||
      a.skiDistM - b.skiDistM ||
      a.cand.name.localeCompare(b.cand.name),
  );

  const acceptedPeaks: Array<{ landmark: DomainLandmark3D; norm: string }> = [];
  for (const item of rawPeaks) {
    if (acceptedPeaks.length >= OSM_MAX_PEAKS) break;
    const collidesWithVillage = acceptedVillages.some(
      ({ landmark, norm }) =>
        namesCollide(norm, item.norm) ||
        distSq2D(landmark.xM, landmark.zM, item.cand.xM, item.cand.zM) < dedupRadiusSq,
    );
    if (collidesWithVillage) continue;

    const collidesWithPeak = acceptedPeaks.some(
      ({ landmark, norm }) =>
        namesCollide(norm, item.norm) ||
        distSq2D(landmark.xM, landmark.zM, item.cand.xM, item.cand.zM) < peakSpacingSq,
    );
    if (collidesWithPeak) continue;

    acceptedPeaks.push({ landmark: item.cand, norm: item.norm });
  }

  const merged: DomainLandmark3D[] = [
    ...localHard,
    ...(keepFallback && localFallback ? [localFallback] : []),
    ...acceptedVillages.map((v) => v.landmark),
    ...acceptedPeaks.map((p) => p.landmark),
  ];

  merged.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  return merged;
}
