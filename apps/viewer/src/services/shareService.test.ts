// Vitest suite for `services/shareService.ts` (`REQ-SHR-01..04`, `T-SHR-01`, `T-SHR-02`).

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../state';
import type { CatalogEntry } from '../types';
import {
  buildShareSummary,
  buildShareUrl,
  buildSocialIntentUrls,
  parseCameraParam,
  parsePinParam,
  serializeCameraParam,
  serializePinParam,
} from './shareService';

function makeCatalogEntry(slug: string, name: string, ha: number): CatalogEntry {
  return {
    id: `osd:${slug}`,
    slug,
    name,
    aliases: [],
    kind: 'linked_area',
    parent_domain_ids: [],
    child_domain_ids: [],
    primary_country_iso2: 'FR',
    countries: ['FR'],
    region_names: [],
    locality: null,
    run_convention: 'europe',
    span_max_m: 18000,
    is_single_block_3d_eligible: true,
    has_3d_pack: true,
    downhill_run_count: 300,
    lift_count: 100,
    groomed_surface_3d_ha: ha,
    active_terrain_ha: ha * 1.4,
    effective_linear_3d_km: ha * 0.4,
    raw_linear_3d_km: ha * 0.45,
    elevation_min_m: 1300,
    elevation_max_m: 3230,
    elevation_p50_m: 2200,
    pct_above_2000m: 70,
    continuous_vertical_drop_m: 1800,
    slope_p90_deg: 24,
    gentle_moderate_pct: 65,
    catwalk_ratio_pct: 4,
    north_aspect_pct: 40,
    pct_fast_lifts: 65,
    total_vtmh: 100000,
    snowmaking_ratio_pct: 45,
    snow_days_30cm_adjusted: 120,
    snow_days_30cm_raw: 110,
    snowfall_mean_cm_adjusted: 420,
    era5_grid_elevation_m: 1800,
    hypsometry_bins: [],
  };
}

function makeState(overrides: Partial<AppState> = {}): AppState {
  const entries = [
    makeCatalogEntry('les-trois-vallees-fr', 'Les Trois Vallées', 1867.7),
    makeCatalogEntry('vail-us', 'Vail', 510.1),
    makeCatalogEntry('zermatt-breuil-cervinia-ch', 'Zermatt - Breuil-Cervinia', 581.3),
    makeCatalogEntry('whistler-blackcomb-ca', 'Whistler Blackcomb', 686.6),
  ];
  const bySlug = new Map(entries.map((e) => [e.slug, e]));
  const byId = new Map(entries.map((e) => [e.id, e]));

  return {
    route: 'compare-3d',
    exploreSlug: 'les-trois-vallees-fr',
    compareSlugs: ['les-trois-vallees-fr', 'vail-us'],
    sizeStandard: 'surf_groomed',
    units: 'metric',
    lang: 'en',
    theme: 'dark',
    align: 'absolute',
    exag: 1.0,
    orient: 'optimal',
    snowlineEnabled: false,
    snowlineM: 2000,
    colorBy: 'difficulty',
    terrainMode: 'alpine_topo',
    mood: 'carto_alpine',
    showBuildings: false,
    climateMode: 'live',
    liveWeatherEnabled: true,
    liveWeatherDate: null,
    showLifts: true,
    showLandmarks: true,
    showDagChain: false,
    showHoverContour: false,
    preset: 'balanced_explorer',
    weights: {},
    normalization: 'percentile_rank',
    minCompletenessPct: 50,
    scope: 'linked_and_standalone',
    countries: [],
    searchFilter: '',
    minSurfaceHa: 0,
    minElevP50: 0,
    onlyWith3D: false,
    onlyWithSnow: false,
    catalog: entries,
    catalogBySlug: bySlug,
    catalogById: byId,
    sources: [],
    health: { mode: 'static', on_demand_3d: false },
    catalogLoaded: true,
    toastMessage: null,
    commandPaletteOpen: false,
    commandPaletteMode: 'search',
    inspirationsOpen: false,
    sharePopoverOpen: false,
    regionalPickerDomainSlug: null,
    ...overrides,
  };
}

describe('T-SHR-01 camera & pin serialization and validation', () => {
  it('round-trips camera coordinates rounded to 1 decimal and rejects invalid/out-of-bounds strings', () => {
    const raw = serializeCameraParam({
      px: 123.456,
      py: -0.02,
      pz: 289.99,
      tx: -12.34,
      ty: 25.0,
      tz: 0.04,
    });
    expect(raw).toBe('123.5,0,290,-12.3,25,0');
    expect(parseCameraParam(raw)).toEqual({
      px: 123.5,
      py: 0,
      pz: 290,
      tx: -12.3,
      ty: 25,
      tz: 0,
    });

    // Clamps extreme values when serializing
    expect(
      serializeCameraParam({
        px: 9999,
        py: -5000,
        pz: NaN,
        tx: 0,
        ty: 10,
        tz: 20,
      }),
    ).toBe('2000,-2000,0,0,10,20');

    // Rejects malformed, NaN, Infinity, wrong length, and out-of-bounds inputs
    expect(parseCameraParam(null)).toBeNull();
    expect(parseCameraParam('')).toBeNull();
    expect(parseCameraParam('1,2,3,4,5')).toBeNull();
    expect(parseCameraParam('1,2,3,4,5,6,7')).toBeNull();
    expect(parseCameraParam('1,2,NaN,4,5,6')).toBeNull();
    expect(parseCameraParam('1,2,Infinity,4,5,6')).toBeNull();
    expect(parseCameraParam('1,2,3px,4,5,6')).toBeNull();
    expect(parseCameraParam('2000.1,0,0,0,0,0')).toBeNull();
    expect(parseCameraParam('0,-2000.5,0,0,0,0')).toBeNull();
  });

  it('round-trips pin lat/lon/label at 5 decimals, preserves commas, truncates label to 80 chars, and validates bounds', () => {
    const serialized = serializePinParam({
      lat: 45.2981267,
      lon: 6.5801234,
      label: 'Hôtel Le Fitz Roy, Val Thorens',
    });
    expect(serialized).toBe('45.29813,6.58012,Hôtel Le Fitz Roy, Val Thorens');

    const parsed = parsePinParam(serialized);
    expect(parsed).toEqual({
      lat: 45.29813,
      lon: 6.58012,
      label: 'Hôtel Le Fitz Roy, Val Thorens',
    });

    // Truncates long labels strictly to 80 characters and collapses newlines
    const longLabel = 'A'.repeat(120);
    const trunc = serializePinParam({ lat: 45.3, lon: 6.5, label: `Line1\n${longLabel}` });
    const parsedTrunc = parsePinParam(trunc)!;
    expect(parsedTrunc.label.length).toBe(80);
    expect(parsedTrunc.label.startsWith('Line1 ')).toBe(true);

    // Rejects invalid / out-of-range coordinates
    expect(parsePinParam(null)).toBeNull();
    expect(parsePinParam('45.3')).toBeNull();
    expect(parsePinParam('91,6.5,North Pole')).toBeNull();
    expect(parsePinParam('-90.1,6.5,South Pole')).toBeNull();
    expect(parsePinParam('45.3,181,East')).toBeNull();
    expect(parsePinParam('45.3,-180.5,West')).toBeNull();
    expect(parsePinParam('NaN,6.5,Bad')).toBeNull();
    expect(parsePinParam('45.3,6.5abc,Bad')).toBeNull();
  });
});

describe('T-SHR-02 buildShareUrl, buildShareSummary & buildSocialIntentUrls', () => {
  const ORIGIN = 'https://snowline.etiennelescot.workers.dev';

  it('produces minimal URL by default and conditionally includes lifts=0, dag=1, contour=1, cam, and pin', () => {
    // 1. Minimal default Compare 3D URL (`climateMode: 'live'`) omits all default parameters (`T-INSP-02`)
    const minimal = buildShareUrl(makeState(), ORIGIN, { includeCamera: false });
    expect(minimal).toBe(`${ORIGIN}/compare-3d?domains=les-trois-vallees-fr%2Cvail-us`);
    expect(minimal).not.toContain('climate=');
    expect(minimal).not.toContain('lifts=');
    expect(minimal).not.toContain('landmarks=');
    expect(minimal).not.toContain('dag=');
    expect(minimal).not.toContain('contour=');
    expect(minimal).not.toContain('cam=');

    // 2. Non-default 3D toggles + camera included when includeCamera = true
    const cam = { px: 10.2, py: 88.6, pz: 195.4, tx: 0, ty: 22.1, tz: -4.5 };
    const fullCompare = buildShareUrl(
      makeState({
        lang: 'fr',
        theme: 'topo_light',
        units: 'imperial',
        align: 'base',
        exag: 1.5,
        orient: 'north',
        mood: 'bluebird_snow',
        showBuildings: true,
        climateMode: 'date',
        liveWeatherDate: '2026-02-15',
        showLifts: false,
        showLandmarks: false,
        showDagChain: true,
        showHoverContour: true,
      }),
      ORIGIN,
      { includeCamera: true, camera: cam },
    );
    const u = new URL(fullCompare);
    expect(u.pathname).toBe('/compare-3d');
    expect(u.searchParams.get('domains')).toBe('les-trois-vallees-fr,vail-us');
    expect(u.searchParams.get('lang')).toBe('fr');
    expect(u.searchParams.get('theme')).toBe('topo_light');
    expect(u.searchParams.get('units')).toBe('imperial');
    expect(u.searchParams.get('align')).toBe('base');
    expect(u.searchParams.get('exag')).toBe('1.5');
    expect(u.searchParams.get('orient')).toBe('north');
    expect(u.searchParams.has('mood')).toBe(false); // `REQ-VIS-01`: climate drives atmosphere, no `mood=` emitted
    expect(u.searchParams.get('buildings')).toBe('1');
    expect(u.searchParams.get('climate')).toBe('date');
    expect(u.searchParams.get('liveDate')).toBe('2026-02-15');
    expect(u.searchParams.get('lifts')).toBe('0');
    expect(u.searchParams.get('landmarks')).toBe('0');
    expect(u.searchParams.get('dag')).toBe('1');
    expect(u.searchParams.get('contour')).toBe('1');
    expect(u.searchParams.get('cam')).toBe('10.2,88.6,195.4,0,22.1,-4.5');

    // 3. Excluding camera removes `cam=` while keeping other params
    const withoutCam = buildShareUrl(
      makeState({ showLifts: false, showDagChain: true, showHoverContour: true }),
      ORIGIN,
      { includeCamera: false, camera: cam },
    );
    const uNoCam = new URL(withoutCam);
    expect(uNoCam.searchParams.has('cam')).toBe(false);
    expect(uNoCam.searchParams.get('lifts')).toBe('0');
    expect(uNoCam.searchParams.get('dag')).toBe('1');
    expect(uNoCam.searchParams.get('contour')).toBe('1');

    // 4. Explore Solo includes `pin=`, omits default `climate=live`, allows non-exclusive overlay + climate, omits `mood=` and unrelated `domains=` (`T-VIS-02`, `T-INSP-02`)
    const exploreUrl = buildShareUrl(
      makeState({
        route: 'explore',
        exploreSlug: 'zermatt-breuil-cervinia-ch',
        mood: 'alpenglow',
        terrainMode: 'aspect',
        climateMode: 'live',
      }),
      ORIGIN,
      {
        includeCamera: true,
        camera: cam,
        pin: { lat: 46.02071, lon: 7.74912, label: 'Hotel Cervo' },
      },
    );
    const uExp = new URL(exploreUrl);
    expect(uExp.pathname).toBe('/explore/zermatt-breuil-cervinia-ch');
    expect(uExp.searchParams.has('domains')).toBe(false);
    expect(uExp.searchParams.has('mood')).toBe(false);
    expect(uExp.searchParams.get('terrain')).toBe('aspect');
    expect(uExp.searchParams.has('climate')).toBe(false); // `REQ-CLIM-01`: `'live'` is default and omitted
    expect(uExp.searchParams.get('cam')).toBe('10.2,88.6,195.4,0,22.1,-4.5');
    expect(parsePinParam(uExp.searchParams.get('pin'))).toEqual({
      lat: 46.02071,
      lon: 7.74912,
      label: 'Hotel Cervo',
    });

    // 5. Non-exclusive hypsometry overlay combined with winter_avg (`T-VIS-02`)
    const hypsoWavg = buildShareUrl(
      makeState({
        terrainMode: 'hypsometry',
        climateMode: 'winter_avg',
        mood: 'night_ski',
      }),
      ORIGIN,
      { includeCamera: false },
    );
    const uHypso = new URL(hypsoWavg);
    expect(uHypso.searchParams.get('terrain')).toBe('hypsometry');
    expect(uHypso.searchParams.get('climate')).toBe('winter_avg');
    expect(uHypso.searchParams.has('mood')).toBe(false);

    // 6. Legacy `climateMode: 'off'` never emits `climate=off` in share URLs (`T-INSP-02`)
    const legacyOff = buildShareUrl(
      makeState({ climateMode: 'off', liveWeatherEnabled: false }),
      ORIGIN,
      { includeCamera: false },
    );
    expect(new URL(legacyOff).searchParams.has('climate')).toBe(false);
  });

  it('builds contextual summaries across routes and encodes social intent URLs', () => {
    const compare2 = buildShareSummary(makeState());
    expect(compare2.title).toBe('Les Trois Vallées vs Vail — Snowline 1:1 3D');
    expect(compare2.shortTitle).toBe('Les Trois Vallées vs Vail');
    expect(compare2.filenameSlug).toBe('les-trois-vallees-fr-vs-vail-us');

    const compare4 = buildShareSummary(
      makeState({
        compareSlugs: [
          'les-trois-vallees-fr',
          'vail-us',
          'zermatt-breuil-cervinia-ch',
          'whistler-blackcomb-ca',
        ],
      }),
    );
    expect(compare4.shortTitle).toBe('Les Trois Vallées vs Vail (+2 others)');

    const explorePin = buildShareSummary(
      makeState({ route: 'explore', exploreSlug: 'zermatt-breuil-cervinia-ch' }),
      { lat: 46.02, lon: 7.75, label: 'Hotel Cervo' },
    );
    expect(explorePin.title).toBe('📍 Hotel Cervo · Zermatt - Breuil-Cervinia (3D) — Snowline');
    expect(explorePin.filenameSlug).toBe('zermatt-breuil-cervinia-ch');

    const versusFr = buildShareSummary(makeState({ route: 'versus', lang: 'fr' }));
    expect(versusFr.title).toBe('Les Trois Vallées vs Vail — Face-à-Face Snowline');

    const intents = buildSocialIntentUrls(`${ORIGIN}/compare-3d?domains=a,b`, compare2.title);
    expect(intents.x).toContain('https://twitter.com/intent/tweet?');
    expect(intents.x).toContain(encodeURIComponent(compare2.title));
    expect(intents.linkedin).toContain('https://www.linkedin.com/sharing/share-offsite/?url=');
    expect(intents.reddit).toContain('https://www.reddit.com/submit?url=');
  });
});

describe('T-INSP-02 store Live default, URL hydration & inspirations modal state', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  function stubBrowserAt(pathname: string, search = '') {
    let curPath = pathname;
    let curSearch = search;
    const historyUrls: string[] = [];
    const docEl = { dataset: {} as Record<string, string>, lang: 'en' };
    const storage = new Map<string, string>();

    const updateFromUrl = (url: string) => {
      const parsed = new URL(url, 'https://snowline.test');
      curPath = parsed.pathname;
      curSearch = parsed.search;
      historyUrls.push(`${parsed.pathname}${parsed.search}`);
    };

    vi.stubGlobal('document', { documentElement: docEl });
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    });
    vi.stubGlobal('window', {
      location: {
        get pathname() {
          return curPath;
        },
        get search() {
          return curSearch;
        },
      },
      history: {
        pushState: (_s: unknown, _t: string, url: string) => updateFromUrl(url),
        replaceState: (_s: unknown, _t: string, url: string) => updateFromUrl(url),
      },
      addEventListener: () => {},
      setTimeout,
      clearTimeout,
    });

    return {
      setLocation(nextPath: string, nextSearch = '') {
        curPath = nextPath;
        curSearch = nextSearch;
      },
      get lastUrl() {
        return historyUrls[historyUrls.length - 1] ?? `${curPath}${curSearch}`;
      },
    };
  }

  it('defaults to Live, maps legacy ?climate=off & ?live=0 to Live, preserves ?align=base, and omits default climate= in URLs', async () => {
    const env = stubBrowserAt('/compare-3d', '?domains=les-trois-vallees-fr,vail-us');
    const { store } = await import('../state');

    // 1. Default state is Live (`REQ-CLIM-01`)
    expect(store.state.climateMode).toBe('live');
    expect(store.state.liveWeatherEnabled).toBe(true);
    expect(store.state.align).toBe('absolute');
    expect(store.state.inspirationsOpen).toBe(false);

    // 2. Legacy `?climate=off` & explicit `?align=base` -> Live mode while preserving explicit base alignment
    env.setLocation('/compare-3d', '?domains=les-trois-vallees-fr,vail-us&climate=off&align=base');
    store.hydrateFromLocation();
    expect(store.state.climateMode).toBe('live');
    expect(store.state.liveWeatherEnabled).toBe(true);
    expect(store.state.align).toBe('base');

    // 3. Legacy `?live=0` -> Live mode, absent `?align=` restores `'absolute'`
    env.setLocation('/compare-3d', '?domains=les-trois-vallees-fr,vail-us&live=0');
    store.hydrateFromLocation();
    expect(store.state.climateMode).toBe('live');
    expect(store.state.align).toBe('absolute');

    // 4. `syncUrl()` omits `climate=` for `'live'`, emits for `'winter_avg'` and `'date'`
    store.syncUrl(true);
    expect(env.lastUrl).not.toContain('climate=');

    store.update({ climateMode: 'winter_avg' });
    expect(env.lastUrl).toContain('climate=winter_avg');

    store.update({ climateMode: 'date', liveWeatherDate: '2026-02-15' });
    expect(env.lastUrl).toContain('climate=date');
    expect(env.lastUrl).toContain('liveDate=2026-02-15');

    store.update({ climateMode: 'live' });
    expect(env.lastUrl).not.toContain('climate=');
    expect(env.lastUrl).not.toContain('liveDate=');

    // 5. Inspirations modal toggle + auto-close on `openCompare3D` / `navigate` / `openCommandPalette`
    store.openInspirations();
    expect(store.state.inspirationsOpen).toBe(true);
    store.openCompare3D(['les-trois-vallees-fr', 'zermatt-breuil-cervinia-ch'], {
      climateMode: 'winter_avg',
    });
    expect(store.state.inspirationsOpen).toBe(false);
    expect(store.state.route).toBe('compare-3d');
    expect(store.state.climateMode).toBe('winter_avg');

    store.toggleInspirations();
    expect(store.state.inspirationsOpen).toBe(true);
    store.openCommandPalette('search');
    expect(store.state.inspirationsOpen).toBe(false);
    expect(store.state.commandPaletteOpen).toBe(true);

    store.openInspirations();
    expect(store.state.commandPaletteOpen).toBe(false);
    expect(store.state.inspirationsOpen).toBe(true);
    store.navigate('bible');
    expect(store.state.inspirationsOpen).toBe(false);
  });

  it('T-LMK-02: defaults showLandmarks=true (omitted in URL), emits landmarks=0 when hidden, and round-trips hydration', async () => {
    const env = stubBrowserAt('/compare-3d', '?domains=les-trois-vallees-fr,vail-us');
    const { store } = await import('../state');

    // 1. Default is enabled and omitted from URL
    expect(store.state.showLandmarks).toBe(true);
    store.syncUrl(true);
    expect(env.lastUrl).not.toContain('landmarks=');

    // 2. Toggling OFF emits landmarks=0
    store.update({ showLandmarks: false });
    expect(store.state.showLandmarks).toBe(false);
    expect(env.lastUrl).toContain('landmarks=0');

    // 3. Toggling back ON removes landmarks=
    store.update({ showLandmarks: true });
    expect(env.lastUrl).not.toContain('landmarks=');

    // 4. Hydrating ?landmarks=0 / false / off -> false; ?landmarks=1 or absent -> true
    for (const raw of ['0', 'false', 'off']) {
      env.setLocation('/explore/les-trois-vallees-fr', `?landmarks=${raw}`);
      store.hydrateFromLocation();
      expect(store.state.showLandmarks).toBe(false);
    }
    env.setLocation('/explore/les-trois-vallees-fr', '?landmarks=1');
    store.hydrateFromLocation();
    expect(store.state.showLandmarks).toBe(true);

    env.setLocation('/explore/les-trois-vallees-fr', '?landmarks=0');
    store.hydrateFromLocation();
    expect(store.state.showLandmarks).toBe(false);
    env.setLocation('/explore/les-trois-vallees-fr', '');
    store.hydrateFromLocation();
    expect(store.state.showLandmarks).toBe(true);
  });
});
