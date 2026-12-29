// Non-commercial OSM Address, Hotel & Chalet Geocoder (`REQ-GEO-01`).
// Primary: Photon (Komoot, CORS-native, zero API key) scoped to the 3D domain bbox (+1.5 km).
// Fallback: Nominatim (OSM, `<= 1 req/s` throttled) on Photon failure or empty strict query.

import { enuDomainBboxGeo, geoToEnu, isInsideDomainBounds, type GeoBbox } from '../geo/enu';
import type { GeocodedPlace, GeocodedPlaceCategory } from '../types';

export const PHOTON_API_URL = 'https://photon.komoot.io/api/';
export const NOMINATIM_API_URL = 'https://nominatim.openstreetmap.org/search';
export const GEOCODER_ATTRIBUTION = '© OpenStreetMap contributors (ODbL) · Photon / Nominatim';

const PHOTON_TIMEOUT_MS = 4_000;
const NOMINATIM_TIMEOUT_MS = 5_000;
const NOMINATIM_MIN_INTERVAL_MS = 1_100;
const SEARCH_MARGIN_M = 1_500;
const MAX_FALLBACK_RADIUS_M = 50_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;

export interface SearchPlacesOptions {
  lang?: 'fr' | 'en';
  limit?: number;
  allowNominatimFallback?: boolean;
  signal?: AbortSignal;
}

interface CacheEntry {
  expiresAt: number;
  places: GeocodedPlace[];
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    osm_id?: number;
    osm_type?: string;
    osm_key?: string;
    osm_value?: string;
    type?: string;
    name?: string;
    housenumber?: string;
    street?: string;
    locality?: string;
    district?: string;
    city?: string;
    postcode?: string;
    state?: string;
    country?: string;
  };
}

interface NominatimItem {
  place_id?: number;
  osm_id?: number;
  osm_type?: string;
  class?: string;
  type?: string;
  addresstype?: string;
  name?: string;
  display_name?: string;
  lat: string;
  lon: string;
  address?: {
    road?: string;
    house_number?: string;
    hamlet?: string;
    village?: string;
    town?: string;
    city?: string;
    postcode?: string;
    country?: string;
  };
}

const searchCache = new Map<string, CacheEntry>();
let lastNominatimCallMs = 0;

function makeAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function classifyPlaceCategory(
  osmKey: string | undefined,
  osmValue: string | undefined,
  name: string,
): GeocodedPlaceCategory {
  const key = (osmKey ?? '').toLowerCase();
  const val = (osmValue ?? '').toLowerCase();
  const lowerName = name.toLowerCase();

  if (
    val === 'hotel' ||
    val === 'motel' ||
    val === 'hostel' ||
    val === 'guest_house' ||
    val === 'alpine_hut' ||
    val === 'resort'
  ) {
    return 'hotel';
  }
  if (val === 'chalet' || val === 'cabin' || val === 'wilderness_hut') {
    return 'chalet';
  }
  if (
    val === 'apartments' ||
    val === 'apartment' ||
    val === 'residential' ||
    val === 'house' ||
    val === 'detached' ||
    val === 'terrace'
  ) {
    if (lowerName.includes('hôtel') || lowerName.includes('hotel')) return 'hotel';
    if (lowerName.includes('chalet')) return 'chalet';
    return 'residence';
  }
  if (
    key === 'highway' ||
    val === 'street' ||
    val === 'road' ||
    val === 'pedestrian' ||
    val === 'footway' ||
    val === 'path' ||
    val === 'hamlet' ||
    val === 'village' ||
    val === 'suburb' ||
    val === 'locality' ||
    val === 'neighbourhood'
  ) {
    return 'street';
  }

  // Name heuristics for generic OSM `building=yes` or untyped places
  if (lowerName.includes('hôtel') || lowerName.includes('hotel')) return 'hotel';
  if (lowerName.includes('chalet')) return 'chalet';
  if (lowerName.includes('résidence') || lowerName.includes('residence')) return 'residence';
  if (key === 'building' || val === 'building') return 'residence';

  return 'poi';
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw makeAbortError();
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`Geocoder HTTP ${res.status}`);
    return (await res.json()) as T;
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

function mapPhotonFeatures(
  features: PhotonFeature[],
  originLat: number,
  originLon: number,
  widthXM: number,
  depthZM: number,
): GeocodedPlace[] {
  const out: GeocodedPlace[] = [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const coords = f.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const lon = coords[0];
    const lat = coords[1];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const p = f.properties ?? {};
    const streetLine = [p.housenumber, p.street].filter(Boolean).join(' ').trim();
    const name = (p.name || streetLine || p.locality || p.city || '').trim();
    if (!name) continue;

    const subtitleParts = [
      p.name && streetLine && streetLine !== p.name ? streetLine : null,
      p.locality && p.locality !== name ? p.locality : null,
      p.district && p.district !== name && p.district !== p.locality ? p.district : null,
      p.city && p.city !== name && p.city !== p.locality ? p.city : null,
      p.postcode,
      p.country,
    ].filter((v): v is string => Boolean(v));

    const enu = geoToEnu(originLat, originLon, lat, lon);
    const distanceFromOriginM = Math.hypot(enu.xM, enu.zM);
    const inBounds = isInsideDomainBounds(enu.xM, enu.zM, widthXM, depthZM);

    out.push({
      id: `photon:${p.osm_type ?? 'x'}:${p.osm_id ?? i}:${lat.toFixed(5)},${lon.toFixed(5)}`,
      name,
      subtitle: subtitleParts.join(', '),
      category: classifyPlaceCategory(p.osm_key, p.osm_value ?? p.type, name),
      lat,
      lon,
      inBounds,
      distanceFromOriginM: Math.round(distanceFromOriginM),
      source: 'photon',
    });
  }
  return out;
}

function mapNominatimItems(
  items: NominatimItem[],
  originLat: number,
  originLon: number,
  widthXM: number,
  depthZM: number,
): GeocodedPlace[] {
  const out: GeocodedPlace[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const lat = parseFloat(item.lat);
    const lon = parseFloat(item.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const addr = item.address ?? {};
    const streetLine = [addr.house_number, addr.road].filter(Boolean).join(' ').trim();
    const displayFirst = item.display_name?.split(',')[0]?.trim() ?? '';
    const name = (item.name || streetLine || displayFirst).trim();
    if (!name) continue;

    const locality = addr.hamlet || addr.village || addr.town || addr.city;
    const subtitleParts = [
      item.name && streetLine && streetLine !== item.name ? streetLine : null,
      locality && locality !== name ? locality : null,
      addr.postcode,
      addr.country,
    ].filter((v): v is string => Boolean(v));

    const enu = geoToEnu(originLat, originLon, lat, lon);
    const distanceFromOriginM = Math.hypot(enu.xM, enu.zM);
    const inBounds = isInsideDomainBounds(enu.xM, enu.zM, widthXM, depthZM);

    out.push({
      id: `nominatim:${item.place_id ?? item.osm_id ?? i}`,
      name,
      subtitle: subtitleParts.length > 0 ? subtitleParts.join(', ') : (item.display_name ?? ''),
      category: classifyPlaceCategory(item.class, item.type ?? item.addresstype, name),
      lat,
      lon,
      inBounds,
      distanceFromOriginM: Math.round(distanceFromOriginM),
      source: 'nominatim',
    });
  }
  return out;
}

function deduplicateAndSortPlaces(places: GeocodedPlace[], limit: number): GeocodedPlace[] {
  const deduped: GeocodedPlace[] = [];
  for (const place of places) {
    const normName = place.name.toLowerCase();
    const duplicate = deduped.some(
      (existing) =>
        existing.name.toLowerCase() === normName &&
        Math.abs(existing.lat - place.lat) < 0.0004 &&
        Math.abs(existing.lon - place.lon) < 0.0004,
    );
    if (!duplicate) deduped.push(place);
  }
  deduped.sort((a, b) => {
    if (a.inBounds !== b.inBounds) return a.inBounds ? -1 : 1;
    return a.distanceFromOriginM - b.distanceFromOriginM;
  });
  return deduped.slice(0, limit);
}

async function queryPhoton(
  query: string,
  originLat: number,
  originLon: number,
  bbox: GeoBbox | null,
  lang: 'fr' | 'en',
  limit: number,
  signal?: AbortSignal,
): Promise<PhotonFeature[]> {
  const params = new URLSearchParams({
    q: query,
    lat: originLat.toFixed(5),
    lon: originLon.toFixed(5),
    limit: String(limit),
    lang,
  });
  if (bbox) {
    params.set(
      'bbox',
      `${bbox.west.toFixed(5)},${bbox.south.toFixed(5)},${bbox.east.toFixed(5)},${bbox.north.toFixed(5)}`,
    );
  }
  const url = `${PHOTON_API_URL}?${params.toString()}`;
  const data = await fetchJsonWithTimeout<{ features?: PhotonFeature[] }>(
    url,
    PHOTON_TIMEOUT_MS,
    signal,
  );
  return Array.isArray(data.features) ? data.features : [];
}

async function queryNominatim(
  query: string,
  bbox: GeoBbox,
  limit: number,
  signal?: AbortSignal,
): Promise<NominatimItem[]> {
  // Enforce <= 1 req/s Nominatim usage policy (`REQ-GEO-01`)
  const now = Date.now();
  const waitMs = NOMINATIM_MIN_INTERVAL_MS - (now - lastNominatimCallMs);
  if (waitMs > 0) {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(makeAbortError());
        return;
      }
      const onAbort = () => {
        clearTimeout(t);
        reject(makeAbortError());
      };
      const t = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, waitMs);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  lastNominatimCallMs = Date.now();

  const params = new URLSearchParams({
    format: 'jsonv2',
    q: query,
    viewbox: `${bbox.west.toFixed(5)},${bbox.north.toFixed(5)},${bbox.east.toFixed(5)},${bbox.south.toFixed(5)}`,
    bounded: '1',
    limit: String(Math.min(limit, 5)),
    addressdetails: '1',
  });
  const url = `${NOMINATIM_API_URL}?${params.toString()}`;
  const data = await fetchJsonWithTimeout<NominatimItem[]>(url, NOMINATIM_TIMEOUT_MS, signal);
  return Array.isArray(data) ? data : [];
}

/**
 * Searches non-commercial OSM hotels, chalets, residences, streets & POIs scoped to a ski domain.
 * Accepts either an `AbortSignal` or a `SearchPlacesOptions` object as its final argument.
 */
export async function searchResortPlaces(
  query: string,
  originLat: number,
  originLon: number,
  widthXM: number,
  depthZM: number,
  signalOrOpts?: AbortSignal | SearchPlacesOptions,
): Promise<GeocodedPlace[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const isSignal =
    signalOrOpts !== null &&
    signalOrOpts !== undefined &&
    typeof signalOrOpts === 'object' &&
    'aborted' in signalOrOpts &&
    typeof signalOrOpts.aborted === 'boolean';
  const opts: SearchPlacesOptions = isSignal
    ? { signal: signalOrOpts as AbortSignal }
    : ((signalOrOpts as SearchPlacesOptions | undefined) ?? {});

  const lang = opts.lang ?? 'fr';
  const limit = opts.limit ?? 6;
  const allowNominatim = opts.allowNominatimFallback ?? true;
  const signal = opts.signal;

  if (signal?.aborted) throw makeAbortError();

  const cacheKey = `${originLat.toFixed(4)},${originLon.toFixed(4)}:${lang}:${trimmed.toLowerCase()}`;
  const hit = searchCache.get(cacheKey);
  if (hit && Date.now() <= hit.expiresAt) {
    return hit.places;
  }

  const bbox = enuDomainBboxGeo(originLat, originLon, widthXM, depthZM, SEARCH_MARGIN_M);
  let places: GeocodedPlace[] = [];
  let photonFailed = false;

  try {
    const strictFeatures = await queryPhoton(
      trimmed,
      originLat,
      originLon,
      bbox,
      lang,
      limit,
      signal,
    );
    places = mapPhotonFeatures(strictFeatures, originLat, originLon, widthXM, depthZM);

    // If strict bbox yielded nothing, run a single proximity-biased lookup (`REQ-GEO-01`)
    if (places.length === 0) {
      const biasedFeatures = await queryPhoton(
        trimmed,
        originLat,
        originLon,
        null,
        lang,
        limit,
        signal,
      );
      places = mapPhotonFeatures(biasedFeatures, originLat, originLon, widthXM, depthZM).filter(
        (p) => p.inBounds || p.distanceFromOriginM <= MAX_FALLBACK_RADIUS_M,
      );
    }
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    photonFailed = true;
  }

  if ((photonFailed || places.length === 0) && allowNominatim) {
    try {
      const nomItems = await queryNominatim(trimmed, bbox, limit, signal);
      const nomPlaces = mapNominatimItems(nomItems, originLat, originLon, widthXM, depthZM);
      if (nomPlaces.length > 0) {
        places = nomPlaces;
      }
    } catch (err) {
      if (signal?.aborted) throw makeAbortError();
      if (photonFailed && places.length === 0) {
        throw err;
      }
    }
  }

  const finalPlaces = deduplicateAndSortPlaces(places, limit);

  if (searchCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== undefined) searchCache.delete(oldestKey);
  }
  searchCache.set(cacheKey, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    places: finalPlaces,
  });

  return finalPlaces;
}

/** Clears the in-memory geocoder query cache. */
export function clearGeocoderCache(): void {
  searchCache.clear();
  lastNominatimCallMs = 0;
}
