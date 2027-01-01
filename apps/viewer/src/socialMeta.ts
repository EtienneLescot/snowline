// Pure dynamic Open Graph / Twitter Card metadata generator & HTML injector (`REQ-SHR-05`).
// Runs inside the Cloudflare Worker (`src/worker.ts`) for HTML navigation routes with zero
// external dependencies and strict HTML entity escaping (`&`, `<`, `>`, `"`, `'`).

export interface CompactDomainMeta {
  name: string;
  country?: string | null;
  surfHa?: number;
  linKm?: number;
  elevMinM?: number;
  elevMaxM?: number;
}

export interface SocialMetaPayload {
  title: string;
  description: string;
  ogTitle: string;
  ogDescription: string;
  ogUrl: string;
  twitterTitle: string;
  twitterDescription: string;
  lang: 'en' | 'fr';
}

export type DomainMetaResolver = (slug: string) => CompactDomainMeta | undefined;

const MAX_COMPARE_DOMAINS = 12;
const MAX_PIN_LABEL_LEN = 80;
const MAX_TITLE_LEN = 160;
const MAX_DESC_LEN = 300;
const MAX_URL_LEN = 1024;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HEX_SUFFIX_RE = /^[0-9a-f]{6}$/;
const ISO2_SUFFIX_RE = /^[a-z]{2}$/;

/** Escapes all 5 HTML-significant characters strictly (`&`, `<`, `>`, `"`, `'`). */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeText(raw: string, maxLen: number): string {
  // Strip ASCII control characters and collapse runs of whitespace
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function formatInt(value: number, lang: 'en' | 'fr'): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  const sep = lang === 'fr' ? ' ' : ',';
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  return `${sign}${grouped}`;
}

/**
 * Fallback humanizer for unknown slugs (`les-trois-vallees-fr` -> `Les Trois Vallees`).
 * Strips trailing ISO-2 country suffix (and optional 6-char hex disambiguator).
 */
export function humanizeSlug(slug: string): string {
  let decoded = slug;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    // keep raw slug if malformed percent-encoding
  }
  const parts = decoded
    .trim()
    .toLowerCase()
    .split(/[-_\s]+/)
    .filter(Boolean);

  if (parts.length === 0) return 'Ski Domain';

  // Strip trailing disambiguator hash if preceded by a 2-letter country code (e.g. crystal-mountain-us-ab5c2c)
  if (
    parts.length >= 3 &&
    HEX_SUFFIX_RE.test(parts[parts.length - 1]) &&
    ISO2_SUFFIX_RE.test(parts[parts.length - 2])
  ) {
    parts.pop();
  }
  // Strip trailing 2-letter country suffix when there is at least one name token before it
  if (parts.length >= 2 && ISO2_SUFFIX_RE.test(parts[parts.length - 1])) {
    parts.pop();
  }

  const titled = parts
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
  return sanitizeText(titled, 80);
}

/** Parses `?pin=lat,lon,label` validating coordinates and returning a bounded clean label. */
function parsePinLabel(raw: string | null): string | null {
  if (!raw) return null;
  const c1 = raw.indexOf(',');
  if (c1 < 0) return null;
  const c2 = raw.indexOf(',', c1 + 1);
  if (c2 < 0) return null;

  const lat = Number(raw.slice(0, c1).trim());
  const lon = Number(raw.slice(c1 + 1, c2).trim());
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  const label = sanitizeText(raw.slice(c2 + 1), MAX_PIN_LABEL_LEN);
  return label.length > 0 ? label : null;
}

function parseDomainSlugs(raw: string | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of raw.split(',')) {
    const slug = token.trim().toLowerCase();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= MAX_COMPARE_DOMAINS) break;
  }
  return out;
}

function resolveNameAndMeta(
  slug: string,
  resolveDomain: DomainMetaResolver,
): { slug: string; name: string; meta?: CompactDomainMeta } {
  const meta = resolveDomain(slug);
  const name = meta?.name ? sanitizeText(meta.name, 80) : humanizeSlug(slug);
  return { slug, name, meta };
}

function formatClimateContext(
  url: URL,
  lang: 'en' | 'fr',
  is3DRoute: boolean,
): string | null {
  const climate = (url.searchParams.get('climate') ?? '').trim().toLowerCase();
  const liveFlag = url.searchParams.get('live') === '1';
  const rawDate = (url.searchParams.get('liveDate') ?? '').trim();
  const validDate = ISO_DATE_RE.test(rawDate) ? rawDate : null;

  if (climate === 'date' || (liveFlag && validDate)) {
    if (validDate) {
      return lang === 'fr'
        ? `Météo & enneigement (${validDate})`
        : `Weather & snowpack (${validDate})`;
    }
    return lang === 'fr' ? 'Météo historique & enneigement' : 'Historical weather & snowpack';
  }
  if (climate === 'winter_avg') {
    return lang === 'fr' ? 'Moyenne hivernale ERA5' : 'ERA5 winter average';
  }
  // In v1.6.2 (`REQ-CLIM-01`), Live weather & snowpack is the default on 3D routes even when `?climate=` is omitted
  if (climate === 'live' || liveFlag || (is3DRoute && (climate === '' || climate === 'off'))) {
    return lang === 'fr' ? 'Météo & enneigement en direct' : 'Live weather & snowpack';
  }
  return null;
}

function formatMetricBadge(
  meta: CompactDomainMeta | undefined,
  lang: 'en' | 'fr',
  includeLinear: boolean,
): string | null {
  if (!meta) return null;
  const parts: string[] = [];
  if (typeof meta.surfHa === 'number' && Number.isFinite(meta.surfHa) && meta.surfHa > 0) {
    const haStr =
      meta.surfHa >= 10
        ? formatInt(meta.surfHa, lang)
        : meta.surfHa.toFixed(1).replace('.', lang === 'fr' ? ',' : '.');
    parts.push(`${haStr} ha`);
  }
  if (
    includeLinear &&
    typeof meta.linKm === 'number' &&
    Number.isFinite(meta.linKm) &&
    meta.linKm > 0
  ) {
    const kmStr =
      meta.linKm >= 10
        ? formatInt(meta.linKm, lang)
        : meta.linKm.toFixed(1).replace('.', lang === 'fr' ? ',' : '.');
    parts.push(`${kmStr} km`);
  }
  if (
    typeof meta.elevMinM === 'number' &&
    typeof meta.elevMaxM === 'number' &&
    Number.isFinite(meta.elevMinM) &&
    Number.isFinite(meta.elevMaxM) &&
    meta.elevMaxM > 0
  ) {
    parts.push(`${formatInt(meta.elevMinM, lang)}–${formatInt(meta.elevMaxM, lang)} m`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function normalizePathname(pathname: string): string {
  if (pathname.length <= 1) return '/';
  return pathname.replace(/\/+$/, '');
}

function buildPayload(
  url: URL,
  lang: 'en' | 'fr',
  title: string,
  description: string,
  ogTitle?: string,
): SocialMetaPayload {
  const safeTitle = sanitizeText(title, MAX_TITLE_LEN);
  const safeOgTitle = sanitizeText(ogTitle ?? title, MAX_TITLE_LEN);
  const safeDesc = sanitizeText(description, MAX_DESC_LEN);
  const safeUrl = url.href.slice(0, MAX_URL_LEN);

  return {
    title: safeTitle,
    description: safeDesc,
    ogTitle: safeOgTitle,
    ogDescription: safeDesc,
    ogUrl: safeUrl,
    twitterTitle: safeOgTitle,
    twitterDescription: safeDesc,
    lang,
  };
}

/**
 * Builds route-aware Open Graph / Twitter Card metadata for any Snowline URL (`REQ-SHR-05`).
 * Defaults to English for international social previews; switches to French when `?lang=fr` is explicit.
 */
export function buildSocialMeta(
  url: URL,
  resolveDomain: DomainMetaResolver,
): SocialMetaPayload {
  const lang: 'en' | 'fr' =
    url.searchParams.get('lang')?.trim().toLowerCase() === 'fr' ? 'fr' : 'en';
  const path = normalizePathname(url.pathname);
  const is3DRoute = path === '/compare-3d' || path.startsWith('/explore/');
  const climateCtx = formatClimateContext(url, lang, is3DRoute);

  // 1. `/compare-3d`
  if (path === '/compare-3d') {
    const slugs = parseDomainSlugs(url.searchParams.get('domains'));
    if (slugs.length === 0) {
      const title =
        lang === 'fr'
          ? 'Comparateur 3D 1:1 de Domaines Skiables — Snowline'
          : '1:1 3D Ski Resort Comparator — Snowline';
      const baseDesc =
        lang === 'fr'
          ? 'Comparez jusqu’à 12 domaines skiables côte à côte à l’échelle réelle 1:1 en Three.js avec surface damée 3D, pistes dédoublonnées et enneigement.'
          : 'Compare up to 12 worldwide ski domains side by side at true 1:1 physical scale in Three.js with 3D groomed surface, deduplicated runs, and snowpack.';
      const desc = climateCtx ? `${baseDesc} · ${climateCtx}.` : baseDesc;
      return buildPayload(url, lang, title, desc);
    }

    const resolved = slugs.map((s) => resolveNameAndMeta(s, resolveDomain));
    let title: string;
    if (resolved.length === 1) {
      title =
        lang === 'fr'
          ? `${resolved[0].name} (3D) — Snowline Échelle 1:1`
          : `${resolved[0].name} (3D) — Snowline 1:1 Scale`;
    } else if (resolved.length <= 3) {
      const joined = resolved.map((r) => r.name).join(' vs ');
      title = lang === 'fr' ? `${joined} — Snowline 3D 1:1` : `${joined} — Snowline 1:1 3D`;
    } else {
      const rest = resolved.length - 2;
      title =
        lang === 'fr'
          ? `${resolved[0].name} vs ${resolved[1].name} (+${rest} ${rest === 1 ? 'autre' : 'autres'}) — Snowline 3D 1:1`
          : `${resolved[0].name} vs ${resolved[1].name} (+${rest} ${rest === 1 ? 'other' : 'others'}) — Snowline 1:1 3D`;
    }

    const descParts: string[] = [];
    if (resolved.length <= 3) {
      const summaries = resolved.map((r) => {
        const badge = formatMetricBadge(r.meta, lang, resolved.length === 1);
        return badge ? `${r.name} (${badge})` : r.name;
      });
      descParts.push(summaries.join(' vs '));
    } else {
      const topTwo = resolved.slice(0, 2).map((r) => {
        const badge = formatMetricBadge(r.meta, lang, false);
        return badge ? `${r.name} (${badge})` : r.name;
      });
      const rest = resolved.length - 2;
      descParts.push(
        lang === 'fr'
          ? `${topTwo.join(', ')} et ${rest} autre${rest > 1 ? 's' : ''} domaine${rest > 1 ? 's' : ''}`
          : `${topTwo.join(', ')} and ${rest} more ski domain${rest > 1 ? 's' : ''}`,
      );
    }

    descParts.push(
      lang === 'fr'
        ? 'Comparaison 3D à échelle réelle 1:1'
        : 'True 1:1 physical scale 3D comparison',
    );
    if (climateCtx) descParts.push(climateCtx);

    return buildPayload(url, lang, title, descParts.join(' · '));
  }

  // 2. `/explore/:slug`
  if (path.startsWith('/explore/')) {
    const rawSegment = path.slice('/explore/'.length).split('/')[0] ?? '';
    let slug = rawSegment;
    try {
      slug = decodeURIComponent(rawSegment);
    } catch {
      // keep raw segment
    }
    const normalizedSlug = slug.trim().toLowerCase();
    const { name, meta } = resolveNameAndMeta(normalizedSlug, resolveDomain);
    const pinLabel = parsePinLabel(url.searchParams.get('pin'));

    const title = pinLabel
      ? `📍 ${pinLabel} · ${name} (3D) — Snowline`
      : `${name} (3D) — Snowline`;

    const descParts: string[] = [];
    const metricBadge = formatMetricBadge(meta, lang, true);
    if (metricBadge) {
      descParts.push(meta?.country ? `${name} (${meta.country}) · ${metricBadge}` : `${name} · ${metricBadge}`);
    } else {
      descParts.push(name);
    }
    if (pinLabel) {
      descParts.push(
        lang === 'fr'
          ? `Repère 3D : ${pinLabel} (proximité pistes & remontées)`
          : `3D pin: ${pinLabel} (ski-in/ski-out proximity)`,
      );
    }
    if (climateCtx) {
      descParts.push(climateCtx);
    } else if (!pinLabel) {
      descParts.push(
        lang === 'fr'
          ? 'Modèle topographique 3D 1:1, pistes, remontées & bâtiments villages'
          : 'Interactive 1:1 3D mountain model, runs, lifts & village buildings',
      );
    }
    return buildPayload(url, lang, title, descParts.join(' · '));
  }

  // 3. `/explore` (without slug)
  if (path === '/explore') {
    const title =
      lang === 'fr' ? 'Explorer un Massif en 3D — Snowline' : 'Explore Ski Domains in 3D — Snowline';
    const desc =
      lang === 'fr'
        ? 'Explorez les domaines skiables en maquette topographique 3D 1:1 avec pistes, remontées, bâtiments et météo live.'
        : 'Explore worldwide ski domains as true 1:1 Three.js topographic dioramas with pistes, lifts, village buildings, and live weather.';
    return buildPayload(url, lang, title, desc);
  }

  // 4. `/versus`
  if (path === '/versus') {
    const slugs = parseDomainSlugs(url.searchParams.get('domains'));
    if (slugs.length === 0) {
      const title =
        lang === 'fr'
          ? 'Face-à-Face Domaines Skiables — Snowline'
          : 'Head-to-Head Ski Resort Comparison — Snowline';
      const desc =
        lang === 'fr'
          ? 'Comparez les domaines skiables face à face sur Snowline-Surf v1, Snowline-Lin v1, hypsométrie et climatologie ERA5.'
          : 'Head-to-head analytical ski domain comparison using Snowline-Surf v1, Snowline-Lin v1, hypsometry, and 10-year ERA5 snow climatology.';
      return buildPayload(url, lang, title, desc);
    }

    const resolved = slugs.map((s) => resolveNameAndMeta(s, resolveDomain));
    const suffix = lang === 'fr' ? 'Snowline Face-à-Face' : 'Snowline Head-to-Head';
    let title: string;
    if (resolved.length === 1) {
      title = `${resolved[0].name} — ${suffix}`;
    } else if (resolved.length <= 3) {
      title = `${resolved.map((r) => r.name).join(' vs ')} — ${suffix}`;
    } else {
      const rest = resolved.length - 2;
      title =
        lang === 'fr'
          ? `${resolved[0].name} vs ${resolved[1].name} (+${rest} ${rest === 1 ? 'autre' : 'autres'}) — ${suffix}`
          : `${resolved[0].name} vs ${resolved[1].name} (+${rest} ${rest === 1 ? 'other' : 'others'}) — ${suffix}`;
    }

    const summaries = resolved.slice(0, 3).map((r) => {
      const badge = formatMetricBadge(r.meta, lang, false);
      return badge ? `${r.name} (${badge})` : r.name;
    });
    const tail =
      lang === 'fr'
        ? 'Analyse Snowline-Surf v1, Snowline-Lin v1, hypsométrie & neige ERA5'
        : 'Snowline-Surf v1, Snowline-Lin v1, hypsometry & ERA5 snow analytics';
    return buildPayload(url, lang, title, `${summaries.join(' vs ')} · ${tail}`);
  }

  // 5. `/bible`
  if (path === '/bible') {
    const title =
      lang === 'fr'
        ? 'Bible Mondiale des Domaines Skiables — Snowline'
        : 'World Ski Resort Atlas & Ranking — Snowline';
    const desc =
      lang === 'fr'
        ? 'Classement scientifique mondial des domaines skiables : surface damée 3D (Snowline-Surf v1), longueur utile dédoublonnée (Snowline-Lin v1) et neige ERA5.'
        : 'Scientific global ski domain directory ranked by 3D groomed surface (Snowline-Surf v1), deduplicated piste length (Snowline-Lin v1), and ERA5 snow climatology.';
    return buildPayload(url, lang, title, desc);
  }

  // 6. `/methodology`
  if (path === '/methodology') {
    const title =
      lang === 'fr'
        ? 'Standards Géospatiaux & Méthodologie — Snowline'
        : 'Open Geospatial Ski Standards & Methodology — Snowline';
    const desc =
      lang === 'fr'
        ? 'Formules ouvertes et reproductibles de Snowline-Surf v1, Snowline-Lin v1, dénivelé continu DAG, pentes 50 m et climatologie ERA5-Land.'
        : 'Open, reproducible geospatial methodology behind Snowline-Surf v1, Snowline-Lin v1, continuous vertical drop DAG, objective slopes, and ERA5-Land snow.';
    return buildPayload(url, lang, title, desc);
  }

  // 7. `/` & fallback canonical Atlas metadata
  if (lang === 'fr') {
    return buildPayload(
      url,
      'fr',
      'Snowline — Atlas 3D 1:1 & Comparateur Scientifique de Domaines Skiables',
      'Comparez plus de 4 160 domaines skiables mondiaux selon des standards géospatiaux ouverts (Snowline-Surf v1, Snowline-Lin v1, ERA5-Land) et des maquettes 3D 1:1.',
      'Snowline — Atlas 3D 1:1 des Domaines Skiables',
    );
  }
  return buildPayload(
    url,
    'en',
    'Snowline — 1:1 3D Ski Resort Atlas & Scientific Comparator',
    'Compare 4,160+ worldwide ski domains using open geospatial standards (Snowline-Surf v1, Snowline-Lin v1, ERA5-Land snow) and side-by-side 1:1 scale Three.js 3D mountain dioramas.',
    'Snowline — 1:1 Scale 3D Ski Resort Atlas',
  );
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceOrInsertMetaTag(
  html: string,
  attrName: 'name' | 'property',
  attrValue: string,
  content: string,
): string {
  const escapedVal = escapeHtml(content);
  const tag = `<meta ${attrName}="${attrValue}" content="${escapedVal}" />`;
  const re = new RegExp(
    `<meta\\b[^>]*\\b${attrName}\\s*=\\s*["']${escapeRegExp(attrValue)}["'][^>]*\\/?>`,
    'i',
  );
  if (re.test(html)) {
    // Use callback function so `$&` / `$'` in content are never interpreted as regex replacement patterns
    return html.replace(re, () => tag);
  }
  return html.replace(/<\/head>/i, () => `    ${tag}\n  </head>`);
}

/**
 * Rewrites `<title>`, `description`, `og:url`, `og:title`, `og:description`,
 * `twitter:title`, and `twitter:description` inside `index.html` with strict HTML escaping,
 * leaving `og:image`, `twitter:image`, and all app assets untouched (`REQ-SHR-05`).
 */
export function injectSocialMetaHtml(html: string, meta: SocialMetaPayload): string {
  let out = html;
  const escapedTitle = escapeHtml(meta.title);
  const titleRe = /<title>[\s\S]*?<\/title>/i;
  if (titleRe.test(out)) {
    out = out.replace(titleRe, () => `<title>${escapedTitle}</title>`);
  } else {
    out = out.replace(/<\/head>/i, () => `    <title>${escapedTitle}</title>\n  </head>`);
  }

  out = replaceOrInsertMetaTag(out, 'name', 'description', meta.description);
  out = replaceOrInsertMetaTag(out, 'property', 'og:url', meta.ogUrl);
  out = replaceOrInsertMetaTag(out, 'property', 'og:title', meta.ogTitle);
  out = replaceOrInsertMetaTag(out, 'property', 'og:description', meta.ogDescription);
  out = replaceOrInsertMetaTag(out, 'name', 'twitter:title', meta.twitterTitle);
  out = replaceOrInsertMetaTag(out, 'name', 'twitter:description', meta.twitterDescription);
  return out;
}
