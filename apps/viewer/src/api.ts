// Hybrid Data API client (`REQ-UX-01`, `REQ-3D-01`):
// Automatically detects local `snowline serve` (`GET /api/health`) vs static deployment.

import type {
  CatalogEntry,
  Domain3DPackManifest,
  Domain3DVectors,
  DomainProfile,
  HealthInfo,
  Loaded3DPack,
  SourceStatusRow,
} from './types';

const packCache = new Map<string, Loaded3DPack>();
const profileCache = new Map<string, DomainProfile>();

function isJsonResponse(res: Response): boolean {
  const ct = res.headers.get('content-type') ?? '';
  return ct.includes('application/json') || ct.includes('+json');
}

export async function detectHealth(): Promise<HealthInfo> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 600);
    const res = await fetch('/api/health', { signal: ctrl.signal });
    window.clearTimeout(timer);
    if (res.ok && isJsonResponse(res)) {
      const data = await res.json();
      if (data.mode === 'local_server') {
        return {
          mode: 'local_server',
          on_demand_3d: Boolean(data.on_demand_3d),
          domains_comparable: data.domains_comparable,
        };
      }
    }
  } catch {
    /* fallback to static mode */
  }
  return { mode: 'static', on_demand_3d: false };
}

export async function loadCatalogAndSources(
  health: HealthInfo,
): Promise<{ entries: CatalogEntry[]; sources: SourceStatusRow[] }> {
  const catalogUrl = health.mode === 'local_server' ? '/api/catalog' : '/catalog.json';
  const sourcesUrl = health.mode === 'local_server' ? '/api/sources' : '/sources.json';

  const [catRes, srcRes] = await Promise.all([
    fetch(catalogUrl),
    fetch(sourcesUrl).catch(() => null),
  ]);
  if (!catRes.ok || !isJsonResponse(catRes)) {
    throw new Error(`Failed to load catalog (${catRes.status})`);
  }
  const entries: CatalogEntry[] = await catRes.json();
  let sources: SourceStatusRow[] = [];
  if (srcRes && srcRes.ok && isJsonResponse(srcRes)) {
    sources = await srcRes.json();
  }
  return { entries, sources };
}

export async function loadDomainProfile(
  slug: string,
  health?: HealthInfo,
  catalogEntry?: CatalogEntry,
): Promise<DomainProfile | null> {
  const cached = profileCache.get(slug);
  if (cached) return cached;
  if (!health || health.mode === 'local_server') {
    try {
      const res = await fetch(`/api/domains/${encodeURIComponent(slug)}`);
      if (res.ok && isJsonResponse(res)) {
        const prof: DomainProfile = await res.json();
        profileCache.set(slug, prof);
        return prof;
      }
    } catch {
      /* fallback to static manifest */
    }
  }
  // Static mode fallback: synthesize DomainProfile from pre-exported Domain3DPack manifest.json
  try {
    const res = await fetch(`/packs/${encodeURIComponent(slug)}/manifest.json`);
    if (!res.ok || !isJsonResponse(res)) return null;
    const man: Domain3DPackManifest = await res.json();
    const prof: DomainProfile = {
      schema_version: man.metrics.schema_version,
      domain: {
        id: man.domain_id,
        slug: man.slug,
        name: man.name,
        aliases: [],
        kind: catalogEntry?.kind ?? 'standalone',
        parent_domain_ids: [],
        child_domain_ids: [],
        primary_country_iso2: man.primary_country_iso2,
        countries: man.countries,
        region_names: catalogEntry?.region_names ?? [],
        locality: null,
        run_convention: 'europe',
        span_max_m:
          catalogEntry?.span_max_m ??
          Math.max(man.bounds_m.width_x_m, man.bounds_m.depth_z_m),
        is_single_block_3d_eligible: true,
        external_ids: {
          osm_ids: [],
          skimap_ids: [],
          wikidata_id: null,
          websites: [],
        },
      },
      metrics: man.metrics,
      attributions: man.attributions,
    };
    profileCache.set(slug, prof);
    return prof;
  } catch {
    return null;
  }
}

export function decodeHeightmapU16LE(
  buf: ArrayBuffer,
  minElev: number,
  maxElev: number,
): Float32Array {
  const view = new DataView(buf);
  const count = buf.byteLength >>> 1;
  const out = new Float32Array(count);
  const span = maxElev - minElev;
  for (let i = 0; i < count; i++) {
    const q = view.getUint16(i * 2, true);
    out[i] = minElev + (q / 65535) * span;
  }
  return out;
}

export async function load3DPack(slug: string, health: HealthInfo): Promise<Loaded3DPack> {
  const cached = packCache.get(slug);
  if (cached) return cached;

  const base =
    health.mode === 'local_server'
      ? `/api/packs/${encodeURIComponent(slug)}`
      : `/packs/${encodeURIComponent(slug)}`;

  // Fetch manifest first so in `snowline serve` mode the server builds the pack once cleanly.
  const manRes = await fetch(
    `${base}/manifest.json`,
    health.mode === 'local_server' ? { cache: 'no-cache' } : undefined,
  );
  if (!manRes.ok || !isJsonResponse(manRes)) {
    const err = new Error(manRes.status === 404 || !isJsonResponse(manRes) ? 'PACK_NOT_FOUND' : `HTTP_${manRes.status}`);
    throw err;
  }
  const manifest: Domain3DPackManifest = await manRes.json();

  const [hmRes, vecRes] = await Promise.all([
    fetch(`${base}/${manifest.heightmap.file}`),
    fetch(`${base}/vectors.json`),
  ]);
  const hmCt = hmRes.headers.get('content-type') ?? '';
  if (!hmRes.ok || hmCt.includes('text/html') || !vecRes.ok || !isJsonResponse(vecRes)) {
    throw new Error('PACK_INCOMPLETE');
  }
  const [hmBuf, vectors] = await Promise.all([
    hmRes.arrayBuffer(),
    vecRes.json() as Promise<Domain3DVectors>,
  ]);

  const elevations = decodeHeightmapU16LE(
    hmBuf,
    manifest.heightmap.min_elev_m,
    manifest.heightmap.max_elev_m,
  );
  const loaded: Loaded3DPack = { manifest, elevations, vectors };
  packCache.set(slug, loaded);
  return loaded;
}
