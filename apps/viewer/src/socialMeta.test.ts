// Unit tests for dynamic Open Graph / Twitter Card metadata & HTML injection (`T-SHR-03`, `REQ-SHR-05`).

import { describe, expect, it, vi } from 'vitest';
import {
  buildSocialMeta,
  escapeHtml,
  humanizeSlug,
  injectSocialMetaHtml,
  type CompactDomainMeta,
} from './socialMeta';
import worker from './worker';

const CATALOG: Record<string, CompactDomainMeta> = {
  'les-trois-vallees-fr': {
    name: 'Les Trois Vallées',
    country: 'FR',
    surfHa: 1867.7,
    linKm: 753.6,
    elevMinM: 1110,
    elevMaxM: 3223,
  },
  'vail-us': {
    name: 'Vail',
    country: 'US',
    surfHa: 510.1,
    linKm: 214.6,
    elevMinM: 2476,
    elevMaxM: 3523,
  },
  'zermatt-breuil-cervinia-ch': {
    name: 'Zermatt - Breuil-Cervinia',
    country: 'CH',
    surfHa: 581.3,
    linKm: 237.2,
    elevMinM: 1562,
    elevMaxM: 3865,
  },
  'whistler-blackcomb-ca': {
    name: 'Whistler Blackcomb',
    country: 'CA',
    surfHa: 686.6,
    linKm: 281.8,
    elevMinM: 653,
    elevMaxM: 2284,
  },
  'niseko-united-jp': {
    name: 'Niseko United',
    country: 'JP',
    surfHa: 245.2,
    linKm: 88.4,
    elevMinM: 260,
    elevMaxM: 1188,
  },
};

const resolveDomain = (slug: string): CompactDomainMeta | undefined => CATALOG[slug];

const SAMPLE_HTML = `<!doctype html>
<html lang="fr" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <title>Snowline — 1:1 3D Ski Resort Atlas &amp; Scientific Comparator</title>
    <meta
      name="description"
      content="Original description"
    />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="https://snowline.etiennelescot.workers.dev/" />
    <meta property="og:title" content="Original OG Title" />
    <meta
      property="og:description"
      content="Original OG Description"
    />
    <meta property="og:image" content="https://snowline.etiennelescot.workers.dev/og-image.jpg" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="Original Twitter Title" />
    <meta
      name="twitter:description"
      content="Original Twitter Description"
    />
    <meta name="twitter:image" content="https://snowline.etiennelescot.workers.dev/og-image.jpg" />
  </head>
  <body><div id="app"></div></body>
</html>`;

describe('socialMeta (`REQ-SHR-05`, `T-SHR-03`)', () => {
  it('humanizes unknown slugs cleanly and strips country/hash suffixes', () => {
    expect(humanizeSlug('les-trois-vallees-fr')).toBe('Les Trois Vallees');
    expect(humanizeSlug('crystal-mountain-us-ab5c2c')).toBe('Crystal Mountain');
    expect(humanizeSlug('val-gardena-it')).toBe('Val Gardena');
    expect(humanizeSlug('zermatt')).toBe('Zermatt');
  });

  it('builds 1, 2, 3, and 5-domain compare-3d cards in default English with metrics & climate', () => {
    const m1 = buildSocialMeta(
      new URL('https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr'),
      resolveDomain,
    );
    expect(m1.lang).toBe('en');
    expect(m1.ogTitle).toBe('Les Trois Vallées (3D) — Snowline 1:1 Scale');
    expect(m1.ogDescription).toContain('1,868 ha');
    expect(m1.ogDescription).toContain('754 km');
    expect(m1.ogDescription).toContain('1,110–3,223 m');
    // Live weather & snowpack is now default on 3D routes when `climate` param is omitted (`REQ-CLIM-01`)
    expect(m1.ogDescription).toContain('Live weather & snowpack');

    // Empty /compare-3d without `climate` param and legacy `?climate=off` also render clean live OG cards
    const emptyCompare = buildSocialMeta(
      new URL('https://snowline.etiennelescot.workers.dev/compare-3d'),
      resolveDomain,
    );
    expect(emptyCompare.ogTitle).toContain('1:1 3D Ski Resort Comparator');
    expect(emptyCompare.ogDescription).toContain('Live weather & snowpack');

    const legacyOff = buildSocialMeta(
      new URL('https://snowline.etiennelescot.workers.dev/compare-3d?domains=vail-us&climate=off&lang=fr'),
      resolveDomain,
    );
    expect(legacyOff.ogDescription).toContain('Météo & enneigement en direct');

    const m2 = buildSocialMeta(
      new URL(
        'https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr,vail-us&climate=live',
      ),
      resolveDomain,
    );
    expect(m2.ogTitle).toBe('Les Trois Vallées vs Vail — Snowline 1:1 3D');
    expect(m2.ogDescription).toContain('1,868 ha');
    expect(m2.ogDescription).toContain('510 ha');
    expect(m2.ogDescription).toContain('Live weather & snowpack');

    const m3 = buildSocialMeta(
      new URL(
        'https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr,vail-us,zermatt-breuil-cervinia-ch&climate=date&liveDate=2026-02-15',
      ),
      resolveDomain,
    );
    expect(m3.ogTitle).toBe('Les Trois Vallées vs Vail vs Zermatt - Breuil-Cervinia — Snowline 1:1 3D');
    expect(m3.ogDescription).toContain('Weather & snowpack (2026-02-15)');

    const m5 = buildSocialMeta(
      new URL(
        'https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr,vail-us,zermatt-breuil-cervinia-ch,whistler-blackcomb-ca,niseko-united-jp',
      ),
      resolveDomain,
    );
    expect(m5.ogTitle).toBe('Les Trois Vallées vs Vail (+3 others) — Snowline 1:1 3D');
    expect(m5.ogDescription).toContain('3 more ski domains');
  });

  it('switches cleanly to French when lang=fr is explicit', () => {
    const fr = buildSocialMeta(
      new URL(
        'https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr,vail-us&lang=fr&climate=live',
      ),
      resolveDomain,
    );
    expect(fr.lang).toBe('fr');
    expect(fr.ogTitle).toBe('Les Trois Vallées vs Vail — Snowline 3D 1:1');
    expect(fr.ogDescription).toContain('1 868 ha');
    expect(fr.ogDescription).toContain('Météo & enneigement en direct');

    const frVersus = buildSocialMeta(
      new URL(
        'https://snowline.etiennelescot.workers.dev/versus?domains=les-trois-vallees-fr,vail-us&lang=fr',
      ),
      resolveDomain,
    );
    expect(frVersus.ogTitle).toBe('Les Trois Vallées vs Vail — Snowline Face-à-Face');
  });

  it('builds /explore/:slug cards with and without ?pin=lat,lon,label and gracefully humanizes unknown slugs', () => {
    const plain = buildSocialMeta(
      new URL('https://snowline.etiennelescot.workers.dev/explore/zermatt-breuil-cervinia-ch'),
      resolveDomain,
    );
    expect(plain.ogTitle).toBe('Zermatt - Breuil-Cervinia (3D) — Snowline');
    expect(plain.ogDescription).toContain('581 ha');
    expect(plain.ogDescription).toContain('237 km');
    expect(plain.ogDescription).toContain('1,562–3,865 m');

    const pinned = buildSocialMeta(
      new URL(
        'https://snowline.etiennelescot.workers.dev/explore/les-trois-vallees-fr?pin=45.29812,6.58011,Hotel%20Pashmina',
      ),
      resolveDomain,
    );
    expect(pinned.ogTitle).toBe('📍 Hotel Pashmina · Les Trois Vallées (3D) — Snowline');
    expect(pinned.ogDescription).toContain('3D pin: Hotel Pashmina');

    // Invalid pin coordinates are ignored safely
    const badPin = buildSocialMeta(
      new URL(
        'https://snowline.etiennelescot.workers.dev/explore/vail-us?pin=999,0,Injected',
      ),
      resolveDomain,
    );
    expect(badPin.ogTitle).toBe('Vail (3D) — Snowline');

    // Unknown slug falls back to humanized title
    const unknown = buildSocialMeta(
      new URL('https://snowline.etiennelescot.workers.dev/explore/serre-chevalier-fr'),
      resolveDomain,
    );
    expect(unknown.ogTitle).toBe('Serre Chevalier (3D) — Snowline');
  });

  it('supports /versus, /bible, /methodology, and / routes', () => {
    const versus = buildSocialMeta(
      new URL(
        'https://snowline.etiennelescot.workers.dev/versus?domains=les-trois-vallees-fr,whistler-blackcomb-ca',
      ),
      resolveDomain,
    );
    expect(versus.ogTitle).toBe('Les Trois Vallées vs Whistler Blackcomb — Snowline Head-to-Head');

    const bible = buildSocialMeta(
      new URL('https://snowline.etiennelescot.workers.dev/bible'),
      resolveDomain,
    );
    expect(bible.ogTitle).toContain('Atlas');

    const methodology = buildSocialMeta(
      new URL('https://snowline.etiennelescot.workers.dev/methodology'),
      resolveDomain,
    );
    expect(methodology.ogTitle).toContain('Methodology');

    const root = buildSocialMeta(
      new URL('https://snowline.etiennelescot.workers.dev/'),
      resolveDomain,
    );
    expect(root.title).toContain('Snowline');
  });

  it('escapes HTML entities strictly against XSS payloads and preserves og:image/twitter:image', () => {
    expect(escapeHtml(`<script>"a"&'b'</script>`)).toBe(
      '&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39;&lt;/script&gt;',
    );

    const xssUrl = new URL(
      `https://snowline.etiennelescot.workers.dev/explore/les-trois-vallees-fr?pin=45.3,6.5,${encodeURIComponent('<script>alert("xss" & \'$&\')</script>')}`,
    );
    const meta = buildSocialMeta(xssUrl, resolveDomain);
    const injected = injectSocialMetaHtml(SAMPLE_HTML, meta);

    // Zero raw script tags or unescaped injection
    expect(injected).not.toContain('<script>alert');
    expect(injected).toContain('&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;$&amp;&#39;)&lt;/script&gt;');

    // All 7 target tags rewritten cleanly
    expect(injected).toContain('<title>📍 &lt;script&gt;');
    expect(injected).toContain('<meta property="og:title" content="📍 &lt;script&gt;');
    expect(injected).toContain('<meta name="twitter:title" content="📍 &lt;script&gt;');
    expect(injected).toContain('<meta property="og:url" content="https://snowline.etiennelescot.workers.dev/explore/les-trois-vallees-fr?pin=');
    expect(injected).not.toContain('Original OG Title');
    expect(injected).not.toContain('Original OG Description');
    expect(injected).not.toContain('Original Twitter Title');
    expect(injected).not.toContain('Original Twitter Description');

    // og:image and twitter:image stay untouched
    expect(injected).toContain(
      '<meta property="og:image" content="https://snowline.etiennelescot.workers.dev/og-image.jpg" />',
    );
    expect(injected).toContain(
      '<meta name="twitter:image" content="https://snowline.etiennelescot.workers.dev/og-image.jpg" />',
    );
  });

  it('rewrites HTML meta in Worker, caches /catalog.json, handles HEAD, and keeps /packs/* on R2', async () => {
    const catalogRows = [
      {
        slug: 'les-trois-vallees-fr',
        name: 'Les Trois Vallées',
        primary_country_iso2: 'FR',
        groomed_surface_3d_ha: 1867.7,
        effective_linear_3d_km: 753.6,
        elevation_min_m: 1110,
        elevation_max_m: 3223,
      },
      {
        slug: 'vail-us',
        name: 'Vail',
        primary_country_iso2: 'US',
        groomed_surface_3d_ha: 510.1,
        effective_linear_3d_km: 214.6,
        elevation_min_m: 2476,
        elevation_max_m: 3523,
      },
    ];

    let catalogFetches = 0;
    const assetsFetch = vi.fn(async (input: Request | string) => {
      const reqUrl = new URL(typeof input === 'string' ? input : input.url);
      if (reqUrl.pathname === '/catalog.json') {
        catalogFetches++;
        return new Response(JSON.stringify(catalogRows), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (reqUrl.pathname === '/index.html') {
        return new Response(SAMPLE_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('asset-ok', { status: 200 });
    });

    const r2Get = vi.fn(async () => null);
    const r2Head = vi.fn(async () => null);
    const env = {
      PACKS: { get: r2Get, head: r2Head },
      ASSETS: { fetch: assetsFetch },
    };
    const ctx = { waitUntil: vi.fn() };

    const res1 = await worker.fetch(
      new Request(
        'https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr,vail-us',
      ),
      env,
      ctx,
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(res1.headers.get('Cache-Control')).toBe('public, max-age=60, s-maxage=300');
    const html1 = await res1.text();
    expect(html1).toContain(
      '<meta property="og:title" content="Les Trois Vallées vs Vail — Snowline 1:1 3D" />',
    );
    expect(html1).toContain('1,868 ha');

    // Second navigation reuses cached catalog index without re-fetching /catalog.json
    const resHead = await worker.fetch(
      new Request('https://snowline.etiennelescot.workers.dev/explore/vail-us', {
        method: 'HEAD',
      }),
      env,
      ctx,
    );
    expect(resHead.status).toBe(200);
    expect(resHead.headers.get('Cache-Control')).toBe('public, max-age=60, s-maxage=300');
    expect(await resHead.text()).toBe('');
    expect(catalogFetches).toBe(1);

    // /packs/* still goes strictly to R2 with JSON 404 (never SPA HTML!)
    const packRes = await worker.fetch(
      new Request('https://snowline.etiennelescot.workers.dev/packs/vail-us/buildings.json'),
      env,
      ctx,
    );
    expect(packRes.status).toBe(404);
    expect(packRes.headers.get('Content-Type')).toContain('application/json');
    expect(r2Get).toHaveBeenCalledWith('packs/vail-us/buildings.json');

    // Non-navigation assets delegate directly to ASSETS.fetch
    const assetRes = await worker.fetch(
      new Request('https://snowline.etiennelescot.workers.dev/assets/index.js'),
      env,
      ctx,
    );
    expect(await assetRes.text()).toBe('asset-ok');
  });
});
