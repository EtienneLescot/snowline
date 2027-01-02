// Stateless URL Sharing, Camera/Pin Serialization & Clipboard/Social Helpers (`REQ-SHR-01..04`, SDD v1.5).
// Pure functions with zero runtime coupling to `store` or Three.js for clean unit testing (`T-SHR-01`, `T-SHR-02`).

import type { AppState } from '../state';
import { fmtAreaHa, fmtElevRangeM } from '../units';

export interface ShareCameraState {
  px: number;
  py: number;
  pz: number;
  tx: number;
  ty: number;
  tz: number;
}

export interface SharePinState {
  lat: number;
  lon: number;
  label: string;
}

export interface ShareSnapshotResult {
  blob: Blob;
  filename: string;
  width: number;
  height: number;
}

export interface ShareableScreen {
  getShareCameraState?(): ShareCameraState | null;
  getSharePinState?(): SharePinState | null;
  captureShareSnapshot?(): Promise<ShareSnapshotResult | null>;
}

const MAX_CAM_COORD = 2000;
const MAX_PIN_LABEL_LEN = 80;
const STRICT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundClean(v: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(v * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function sanitizePinLabel(label: string): string {
  return label
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_PIN_LABEL_LEN);
}

function humanizeSlug(slug: string): string {
  const parts = slug
    .trim()
    .toLowerCase()
    .split('-')
    .filter(Boolean);
  if (parts.length > 1 && /^[a-z]{2}$/.test(parts[parts.length - 1])) {
    parts.pop();
  }
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ') || slug;
}

function sanitizeFilenameSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return cleaned || 'view';
}

/**
 * Serializes a 3D OrbitControls camera pose into 6 compact 1-decimal floats (`px,py,pz,tx,ty,tz`)
 * bounded strictly inside `[-2000, 2000]` Three.js world units (`REQ-SHR-01`).
 */
export function serializeCameraParam(cam: ShareCameraState): string {
  const vals = [cam.px, cam.py, cam.pz, cam.tx, cam.ty, cam.tz].map((v) => {
    const safe = Number.isFinite(v) ? clamp(v, -MAX_CAM_COORD, MAX_CAM_COORD) : 0;
    return String(roundClean(safe, 1));
  });
  return vals.join(',');
}

/**
 * Parses and validates `?cam=px,py,pz,tx,ty,tz` (`6` finite floats inside `[-2000, 2000]`).
 * Returns `null` for malformed, missing, NaN, or out-of-bounds strings (`T-SHR-01`).
 */
export function parseCameraParam(raw: string | null): ShareCameraState | null {
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 6) return null;

  const nums: number[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!STRICT_NUMBER_RE.test(trimmed)) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < -MAX_CAM_COORD || n > MAX_CAM_COORD) return null;
    nums.push(n);
  }
  return {
    px: nums[0],
    py: nums[1],
    pz: nums[2],
    tx: nums[3],
    ty: nums[4],
    tz: nums[5],
  };
}

/**
 * Serializes a solo-explorer geocoded pin as `lat,lon,label` (`5` decimals ≈ 1.1 m, label <= 80 chars).
 */
export function serializePinParam(pin: SharePinState): string {
  const lat = Number.isFinite(pin.lat) ? roundClean(clamp(pin.lat, -90, 90), 5) : 0;
  const lon = Number.isFinite(pin.lon) ? roundClean(clamp(pin.lon, -180, 180), 5) : 0;
  const label = sanitizePinLabel(pin.label ?? '');
  return label ? `${lat},${lon},${label}` : `${lat},${lon}`;
}

/**
 * Parses and validates `?pin=lat,lon,label` (`lat ∈ [-90, 90]`, `lon ∈ [-180, 180]`, label truncated to 80 chars).
 * Preserves commas inside the label cleanly. Returns `null` on invalid coordinates (`T-SHR-01`).
 */
export function parsePinParam(raw: string | null): SharePinState | null {
  if (!raw) return null;
  const firstComma = raw.indexOf(',');
  if (firstComma < 0) return null;

  const secondComma = raw.indexOf(',', firstComma + 1);
  const latStr = raw.slice(0, firstComma).trim();
  const lonStr = (secondComma >= 0 ? raw.slice(firstComma + 1, secondComma) : raw.slice(firstComma + 1)).trim();
  const labelRaw = secondComma >= 0 ? raw.slice(secondComma + 1) : '';

  if (!STRICT_NUMBER_RE.test(latStr) || !STRICT_NUMBER_RE.test(lonStr)) return null;
  const lat = Number(latStr);
  const lon = Number(lonStr);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  return {
    lat,
    lon,
    label: sanitizePinLabel(labelRaw),
  };
}

/**
 * Builds a complete, minimal, self-contained shareable URL for the current `AppState` (`REQ-SHR-01`, `T-SHR-02`).
 * Omits every parameter that equals its canonical default.
 */
export function buildShareUrl(
  state: AppState,
  origin: string,
  opts: {
    includeCamera: boolean;
    camera?: ShareCameraState | null;
    pin?: SharePinState | null;
  },
): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const path =
    state.route === 'explore'
      ? `/explore/${encodeURIComponent(state.exploreSlug)}`
      : `/${state.route}`;

  const qs = new URLSearchParams();

  if (state.route !== 'explore' && state.compareSlugs.length > 0) {
    qs.set('domains', state.compareSlugs.join(','));
  }
  if (state.sizeStandard !== 'surf_groomed') qs.set('std', state.sizeStandard);
  if (state.units !== 'metric') qs.set('units', state.units);
  if (state.lang === 'fr') qs.set('lang', 'fr');
  if (state.theme !== 'dark') qs.set('theme', state.theme);

  if (state.route === 'compare-3d' || state.route === 'explore') {
    if (state.align !== 'absolute') qs.set('align', state.align);
    if (Math.abs(state.exag - 1.0) > 0.01) qs.set('exag', state.exag.toFixed(1));
    if (state.orient !== 'optimal') qs.set('orient', state.orient);
    if (state.colorBy !== 'difficulty') qs.set('colorBy', state.colorBy);
    if (state.terrainMode !== 'alpine_topo') qs.set('terrain', state.terrainMode);
    if (state.showBuildings) qs.set('buildings', '1');
    if (state.climateMode === 'date' || state.climateMode === 'winter_avg') {
      qs.set('climate', state.climateMode);
    }
    if (state.climateMode === 'date' && state.liveWeatherDate) {
      qs.set('liveDate', state.liveWeatherDate);
    }
    if (!state.showLifts) qs.set('lifts', '0');
    if (!state.showLandmarks) qs.set('landmarks', '0');
    if (state.showDagChain) qs.set('dag', '1');
    if (state.showHoverContour) qs.set('contour', '1');

    if (opts.includeCamera && opts.camera) {
      qs.set('cam', serializeCameraParam(opts.camera));
    }
    if (state.route === 'explore' && opts.pin) {
      qs.set('pin', serializePinParam(opts.pin));
    }
  }

  if (state.route === 'bible' || state.route === 'versus') {
    if (state.preset !== 'balanced_explorer') qs.set('preset', state.preset);
    if (state.scope !== 'linked_and_standalone') qs.set('scope', state.scope);
    if (state.countries.length > 0) qs.set('countries', state.countries.join(','));
    if (state.route === 'versus' && state.snowlineEnabled) {
      qs.set('snowline', String(Math.round(state.snowlineM)));
    }
  }

  const queryStr = qs.toString();
  return queryStr ? `${cleanOrigin}${path}?${queryStr}` : `${cleanOrigin}${path}`;
}

/**
 * Generates contextual human-readable share titles, description text, and a clean PNG filename slug
 * for the active screen (`REQ-SHR-03`, `REQ-SHR-04`, `REQ-SHR-06`).
 */
export function buildShareSummary(
  state: AppState,
  pin?: SharePinState | null,
): { title: string; shortTitle: string; text: string; filenameSlug: string } {
  const fr = state.lang === 'fr';
  const resolveName = (slug: string): string =>
    state.catalogBySlug.get(slug)?.name ?? humanizeSlug(slug);

  const climateNote =
    state.climateMode === 'live'
      ? fr
        ? 'Météo & neige en direct'
        : 'Live weather & snowpack'
      : state.climateMode === 'date' && state.liveWeatherDate
        ? fr
          ? `Archive météo ${state.liveWeatherDate}`
          : `Weather archive ${state.liveWeatherDate}`
        : state.climateMode === 'winter_avg'
          ? fr
            ? 'Climatologie moyenne hivernale'
            : 'Winter average climatology'
          : '';

  if (state.route === 'compare-3d') {
    const slugs = state.compareSlugs;
    if (slugs.length === 0) {
      const shortTitle = fr ? 'Table Comparative 3D 1:1' : '1:1 3D Scale Comparator';
      return {
        title: `${shortTitle} — Snowline`,
        shortTitle,
        text: fr
          ? 'Comparez les domaines skiables mondiaux en 3D à échelle 1:1 réelle sur Snowline.'
          : 'Compare world ski areas side by side in true 1:1 3D scale on Snowline.',
        filenameSlug: 'compare-3d',
      };
    }

    const names = slugs.map(resolveName);
    let shortTitle: string;
    let title: string;
    let filenameSlug: string;

    if (names.length === 1) {
      shortTitle = names[0];
      title = fr
        ? `${names[0]} (3D) — Snowline Échelle 1:1`
        : `${names[0]} (3D) — Snowline 1:1 Scale`;
      filenameSlug = sanitizeFilenameSlug(slugs[0]);
    } else if (names.length <= 3) {
      shortTitle = names.join(' vs ');
      title = `${shortTitle} — Snowline 1:1 3D`;
      filenameSlug = sanitizeFilenameSlug(slugs.join('-vs-'));
    } else {
      const extra = names.length - 2;
      shortTitle = fr
        ? `${names[0]} vs ${names[1]} (+${extra} autres)`
        : `${names[0]} vs ${names[1]} (+${extra} others)`;
      title = `${shortTitle} — Snowline 1:1 3D`;
      filenameSlug = sanitizeFilenameSlug(`${slugs[0]}-vs-${slugs[1]}-plus-${extra}`);
    }

    const metricsBits: string[] = [];
    for (const slug of slugs.slice(0, 2)) {
      const entry = state.catalogBySlug.get(slug);
      if (entry) {
        metricsBits.push(
          `${entry.name} (${fmtAreaHa(entry.groomed_surface_3d_ha, state.units, state.lang)})`,
        );
      }
    }
    const baseText =
      metricsBits.length > 0
        ? `${metricsBits.join(' vs ')} — ${fr ? 'comparaison 3D à échelle 1:1' : 'true 1:1 3D scale comparison'}`
        : fr
          ? `${shortTitle} — comparaison 3D à échelle 1:1 sur Snowline`
          : `${shortTitle} — true 1:1 3D scale comparison on Snowline`;
    const text = climateNote ? `${baseText} · ${climateNote}` : baseText;
    return { title, shortTitle, text, filenameSlug };
  }

  if (state.route === 'explore') {
    const slug = state.exploreSlug;
    const name = resolveName(slug);
    const entry = state.catalogBySlug.get(slug);
    const cleanPinLabel = pin?.label ? sanitizePinLabel(pin.label) : '';

    const shortTitle = cleanPinLabel ? `${cleanPinLabel} · ${name}` : name;
    const title = cleanPinLabel
      ? `📍 ${cleanPinLabel} · ${name} (3D) — Snowline`
      : `${name} (3D) — Snowline`;

    const details: string[] = [];
    if (entry) {
      details.push(fmtAreaHa(entry.groomed_surface_3d_ha, state.units, state.lang));
      details.push(
        fmtElevRangeM(entry.elevation_min_m, entry.elevation_max_m, state.units, state.lang),
      );
    }
    if (climateNote) details.push(climateNote);
    const text =
      details.length > 0
        ? `${shortTitle} — ${details.join(' · ')} (Snowline 3D)`
        : fr
          ? `Explorez ${name} en 3D à échelle 1:1 sur Snowline.`
          : `Explore ${name} in true 1:1 3D scale on Snowline.`;

    return {
      title,
      shortTitle,
      text,
      filenameSlug: sanitizeFilenameSlug(slug),
    };
  }

  if (state.route === 'versus') {
    const slugs = state.compareSlugs;
    if (slugs.length === 0) {
      const shortTitle = fr ? 'Face-à-Face Analytique' : 'Analytical Head-to-Head';
      return {
        title: `${shortTitle} — Snowline`,
        shortTitle,
        text: fr
          ? 'Comparez les métriques objectives de surface, dénivelé et climatologie neige sur Snowline.'
          : 'Compare objective ski area metrics, elevation profiles, and snow climatology on Snowline.',
        filenameSlug: 'versus',
      };
    }
    const names = slugs.map(resolveName);
    const shortTitle =
      names.length <= 3
        ? names.join(' vs ')
        : fr
          ? `${names[0]} vs ${names[1]} (+${names.length - 2})`
          : `${names[0]} vs ${names[1]} (+${names.length - 2})`;
    const title = fr
      ? `${shortTitle} — Face-à-Face Snowline`
      : `${shortTitle} — Snowline Head-to-Head`;
    const text = fr
      ? `Duel analytique Snowline : ${shortTitle}.`
      : `Snowline analytical head-to-head: ${shortTitle}.`;
    return {
      title,
      shortTitle,
      text,
      filenameSlug: sanitizeFilenameSlug(`versus-${slugs.slice(0, 2).join('-vs-')}`),
    };
  }

  if (state.route === 'methodology') {
    const shortTitle = fr ? 'Méthodologie & Standards' : 'Methodology & Standards';
    return {
      title: `${shortTitle} — Snowline`,
      shortTitle,
      text: fr
        ? 'Standards ouverts Snowline-Surf v1 et Snowline-Lin v1 pour mesurer objectivement les domaines skiables.'
        : 'Open Snowline-Surf v1 and Snowline-Lin v1 standards for objective ski area measurement.',
      filenameSlug: 'methodology',
    };
  }

  // Default: `/bible`
  const shortTitle = fr ? 'Bible Mondiale des Domaines Skiables' : 'World Ski Area Bible';
  return {
    title: fr
      ? 'Snowline — Comparateur 3D 1:1 & Bible Mondiale des Domaines Skiables'
      : 'Snowline — 1:1 3D Scale Comparator & World Ski Area Bible',
    shortTitle,
    text: fr
      ? 'Classement mondial objectif et comparaison 3D 1:1 de plus de 4 100 domaines skiables.'
      : 'Objective world ranking and true 1:1 3D scale comparison across 4,100+ ski areas.',
    filenameSlug: 'bible',
  };
}

/**
 * Builds pre-encoded social share intent URLs for X (Twitter), LinkedIn, and Reddit (`REQ-SHR-03`).
 */
export function buildSocialIntentUrls(
  url: string,
  title: string,
): { x: string; linkedin: string; reddit: string } {
  const u = encodeURIComponent(url);
  const t = encodeURIComponent(title);
  return {
    x: `https://twitter.com/intent/tweet?text=${t}&url=${u}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${u}`,
    reddit: `https://www.reddit.com/submit?url=${u}&title=${t}`,
  };
}

/**
 * Copies plain text to clipboard using `navigator.clipboard.writeText` with a legacy
 * `<textarea>` + `execCommand('copy')` fallback (`REQ-SHR-03`).
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy textarea copy */
  }
  if (typeof document === 'undefined') return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** Returns `true` when the browser supports writing PNG blobs via `ClipboardItem`. */
export function canCopyImageToClipboard(): boolean {
  return (
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function'
  );
}

/** Copies a PNG image blob to the system clipboard when supported (`REQ-SHR-04`). */
export async function copyImageBlobToClipboard(blob: Blob): Promise<boolean> {
  if (!canCopyImageToClipboard()) return false;
  try {
    const mime = blob.type || 'image/png';
    const item = new ClipboardItem({ [mime]: blob });
    await navigator.clipboard.write([item]);
    return true;
  } catch {
    return false;
  }
}

/** Triggers a browser file download for the provided `Blob` (`REQ-SHR-04`). */
export function downloadBlob(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
