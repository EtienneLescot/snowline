// Cloudflare Worker gateway for Snowline (`REQ-R2-01`, `REQ-SHR-05`).
// - Serves `GET/HEAD /packs/{slug}/{file}` from Cloudflare R2 (`env.PACKS`) with edge caching
//   and strict JSON 404 responses (never HTML SPA fallback!).
// - Rewrites Open Graph / Twitter Card / `<title>` meta tags dynamically on HTML navigation routes
//   (`/`, `/bible`, `/compare-3d`, `/explore`, `/explore/*`, `/versus`, `/methodology`) using an
//   isolate-cached compact domain index from `/catalog.json`.
// - Delegates all other routes cleanly to Static Assets (`env.ASSETS`).

import { buildSocialMeta, injectSocialMetaHtml, type CompactDomainMeta } from './socialMeta';

interface R2ObjectLike {
  readonly key: string;
  readonly size: number;
  readonly etag: string;
  readonly httpEtag: string;
}

interface R2ObjectBodyLike extends R2ObjectLike {
  readonly body: ReadableStream<Uint8Array>;
}

interface R2BucketLike {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
}

interface AssetsFetcherLike {
  fetch(input: Request | string): Promise<Response>;
}

interface WorkerEnv {
  PACKS: R2BucketLike;
  ASSETS: AssetsFetcherLike;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface RawCatalogRow {
  slug?: unknown;
  name?: unknown;
  primary_country_iso2?: unknown;
  groomed_surface_3d_ha?: unknown;
  effective_linear_3d_km?: unknown;
  elevation_min_m?: unknown;
  elevation_max_m?: unknown;
}

const ALLOWED_PACK_FILES: Record<string, string> = {
  'manifest.json': 'application/json; charset=utf-8',
  'vectors.json': 'application/json; charset=utf-8',
  'buildings.json': 'application/json; charset=utf-8',
  'heightmap.bin': 'application/octet-stream',
};

const PACK_ROUTE_RE = /^\/packs\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)$/;
const PACK_CACHE_CONTROL = 'public, max-age=86400';
const MANIFEST_CACHE_CONTROL = 'public, max-age=300, s-maxage=86400';
const HTML_META_CACHE_CONTROL = 'public, max-age=60, s-maxage=300';
// Bump when pack metrics/manifests are re-published to R2 so Worker PoP edge caches refresh immediately.
const EDGE_CACHE_VERSION = 'v2';

// Isolate-level compact domain index cache for dynamic OG/Twitter meta tags (`REQ-SHR-05`).
let cachedCatalogPromise: Promise<Map<string, CompactDomainMeta>> | null = null;

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
  headOnly = false,
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': status === 404 ? 'public, max-age=300' : 'no-store',
    ...extraHeaders,
  });
  return new Response(headOnly ? null : JSON.stringify(body), { status, headers });
}

function getDefaultEdgeCache(): Cache | null {
  try {
    const maybeCaches = globalThis.caches as (CacheStorage & { default?: Cache }) | undefined;
    return maybeCaches?.default ?? null;
  } catch {
    return null;
  }
}

function etagMatches(ifNoneMatch: string | null, httpEtag: string): boolean {
  if (!ifNoneMatch) return false;
  if (ifNoneMatch.trim() === '*') return true;
  return ifNoneMatch
    .split(',')
    .map((part) => part.trim())
    .some((tag) => tag === httpEtag || tag === `W/${httpEtag}`);
}

async function handlePackRequest(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContextLike,
): Promise<Response> {
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'If-None-Match, Accept',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (method !== 'GET' && method !== 'HEAD') {
    return jsonResponse(
      405,
      { error: 'method_not_allowed' },
      { Allow: 'GET, HEAD, OPTIONS' },
    );
  }

  const headOnly = method === 'HEAD';
  const match = PACK_ROUTE_RE.exec(url.pathname);
  if (!match) {
    return jsonResponse(404, { error: 'pack_not_found' }, undefined, headOnly);
  }

  const [, slug, file] = match;
  if (slug.includes('..') || !Object.prototype.hasOwnProperty.call(ALLOWED_PACK_FILES, file)) {
    return jsonResponse(404, { error: 'pack_not_found' }, undefined, headOnly);
  }

  const contentType = ALLOWED_PACK_FILES[file];
  const cacheControl = file === 'manifest.json' ? MANIFEST_CACHE_CONTROL : PACK_CACHE_CONTROL;
  const r2Key = `packs/${slug}/${file}`;
  const ifNoneMatch = request.headers.get('If-None-Match');

  if (headOnly) {
    const obj = await env.PACKS.head(r2Key);
    if (!obj) {
      return jsonResponse(404, { error: 'pack_not_found', key: r2Key }, undefined, true);
    }
    const headers = new Headers({
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      ETag: obj.httpEtag,
      'Access-Control-Allow-Origin': '*',
      'Content-Length': String(obj.size),
    });
    if (etagMatches(ifNoneMatch, obj.httpEtag)) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(null, { status: 200, headers });
  }

  // Edge cache check for GET requests (versioned key allows instant global PoP invalidation)
  const edgeCache = getDefaultEdgeCache();
  const cacheKey = new Request(`${url.origin}${url.pathname}?_cv=${EDGE_CACHE_VERSION}`, {
    method: 'GET',
  });
  if (edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      const cachedEtag = cached.headers.get('ETag');
      if (cachedEtag && etagMatches(ifNoneMatch, cachedEtag)) {
        return new Response(null, { status: 304, headers: cached.headers });
      }
      return cached;
    }
  }

  const obj = await env.PACKS.get(r2Key);
  if (!obj) {
    return jsonResponse(404, { error: 'pack_not_found', key: r2Key });
  }

  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    ETag: obj.httpEtag,
    'Access-Control-Allow-Origin': '*',
  });

  if (etagMatches(ifNoneMatch, obj.httpEtag)) {
    void obj.body.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }

  const response = new Response(obj.body, { status: 200, headers });
  if (edgeCache) {
    ctx.waitUntil(edgeCache.put(cacheKey, response.clone()));
  }
  return response;
}

function isHtmlNavigationRoute(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return (
    normalized === '/' ||
    normalized === '/bible' ||
    normalized === '/compare-3d' ||
    normalized === '/explore' ||
    normalized.startsWith('/explore/') ||
    normalized === '/versus' ||
    normalized === '/methodology'
  );
}

function routeNeedsCatalogLookup(url: URL): boolean {
  const normalized = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  if (normalized.startsWith('/explore/')) return true;
  if (
    (normalized === '/compare-3d' || normalized === '/versus') &&
    Boolean(url.searchParams.get('domains')?.trim())
  ) {
    return true;
  }
  return false;
}

async function getCompactCatalogMap(
  origin: string,
  assets: AssetsFetcherLike,
): Promise<Map<string, CompactDomainMeta>> {
  if (!cachedCatalogPromise) {
    cachedCatalogPromise = (async () => {
      const map = new Map<string, CompactDomainMeta>();
      try {
        const res = await assets.fetch(new Request(new URL('/catalog.json', origin)));
        if (!res.ok) {
          cachedCatalogPromise = null;
          return map;
        }
        const rows = (await res.json()) as unknown;
        if (!Array.isArray(rows)) {
          cachedCatalogPromise = null;
          return map;
        }
        for (const item of rows as RawCatalogRow[]) {
          if (typeof item?.slug !== 'string' || typeof item?.name !== 'string') continue;
          map.set(item.slug.toLowerCase(), {
            name: item.name,
            country:
              typeof item.primary_country_iso2 === 'string' ? item.primary_country_iso2 : null,
            surfHa:
              typeof item.groomed_surface_3d_ha === 'number'
                ? item.groomed_surface_3d_ha
                : undefined,
            linKm:
              typeof item.effective_linear_3d_km === 'number'
                ? item.effective_linear_3d_km
                : undefined,
            elevMinM: typeof item.elevation_min_m === 'number' ? item.elevation_min_m : undefined,
            elevMaxM: typeof item.elevation_max_m === 'number' ? item.elevation_max_m : undefined,
          });
        }
        return map;
      } catch {
        cachedCatalogPromise = null;
        return map;
      }
    })();
  }
  return cachedCatalogPromise;
}

async function handleHtmlNavigationRequest(
  request: Request,
  url: URL,
  env: WorkerEnv,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return env.ASSETS.fetch(request);
  }

  const indexReq = new Request(new URL('/index.html', url.origin), { method: 'GET' });
  const [indexRes, catalogMap] = await Promise.all([
    env.ASSETS.fetch(indexReq),
    routeNeedsCatalogLookup(url)
      ? getCompactCatalogMap(url.origin, env.ASSETS)
      : Promise.resolve(new Map<string, CompactDomainMeta>()),
  ]);

  if (!indexRes.ok) {
    return env.ASSETS.fetch(request);
  }

  const rawHtml = await indexRes.text();
  const meta = buildSocialMeta(url, (slug) => catalogMap.get(slug));
  const rewrittenHtml = injectSocialMetaHtml(rawHtml, meta);

  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': HTML_META_CACHE_CONTROL,
  });

  return new Response(method === 'HEAD' ? null : rewrittenHtml, {
    status: 200,
    headers,
  });
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: ExecutionContextLike,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/packs/')) {
      return handlePackRequest(request, url, env, ctx);
    }
    if (isHtmlNavigationRoute(url.pathname)) {
      return handleHtmlNavigationRequest(request, url, env);
    }
    return env.ASSETS.fetch(request);
  },
};
