// Cloudflare Worker gateway for Snowline (`REQ-R2-01`).
// - Serves `GET/HEAD /packs/{slug}/{file}` from Cloudflare R2 (`env.PACKS`) with edge caching
//   and strict JSON 404 responses (never HTML SPA fallback!).
// - Delegates all other routes cleanly to Static Assets (`env.ASSETS`).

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

const ALLOWED_PACK_FILES: Record<string, string> = {
  'manifest.json': 'application/json; charset=utf-8',
  'vectors.json': 'application/json; charset=utf-8',
  'buildings.json': 'application/json; charset=utf-8',
  'heightmap.bin': 'application/octet-stream',
};

const PACK_ROUTE_RE = /^\/packs\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)$/;
const PACK_CACHE_CONTROL = 'public, max-age=86400';
const MANIFEST_CACHE_CONTROL = 'public, max-age=300, s-maxage=86400';
// Bump when pack metrics/manifests are re-published to R2 so Worker PoP edge caches refresh immediately.
const EDGE_CACHE_VERSION = 'v2';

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
    return env.ASSETS.fetch(request);
  },
};
