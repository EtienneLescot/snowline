// Global reactive store, URL query-param synchronization (`REQ-UX-01`),
// localStorage persistence for ComparisonDock, and 5-screen router.

import type { Lang } from './i18n';
import {
  INSPIRATION_CATEGORIES,
  PRESET_DUELS,
  pickSurpriseComparison,
  type CuratedComparison,
  type InspirationCategory,
} from './presets';
import {
  PRESET_WEIGHTS,
  type CriterionId,
  type NormMethod,
  type ScoringPreset,
} from './scoring';
import {
  parseCameraParam,
  parsePinParam,
  type ShareableScreen,
  type ShareCameraState,
  type SharePinState,
} from './services/shareService';
import type {
  AtmosphereMood,
  CatalogEntry,
  ClimateDisplayMode,
  HealthInfo,
  SourceStatusRow,
} from './types';
import type { UnitSystem } from './units';

export type { ClimateDisplayMode } from './types';
export {
  INSPIRATION_CATEGORIES,
  PRESET_DUELS,
  pickSurpriseComparison,
  type CuratedComparison,
  type InspirationCategory,
};

export interface OpenCompare3DOptions {
  climateMode?: 'live' | 'date' | 'winter_avg';
  liveDate?: string | null;
}

export type ScreenRoute = 'bible' | 'compare-3d' | 'explore' | 'versus' | 'methodology';
export type CommandPaletteMode = 'search' | 'add';
export type SizeStandard = 'surf_groomed' | 'surf_active' | 'lin_effective' | 'lin_raw';
export type ThemeMode = 'dark' | 'topo_light';
export type VerticalAlignment = 'absolute' | 'base';
export type OrientMode = 'optimal' | 'north';
export type PisteColorMode = 'difficulty' | 'slope' | 'linear_audit' | 'snowmaking';
export type TerrainRenderMode = 'alpine_topo' | 'aspect' | 'hypsometry';
export type HierarchyScope = 'linked_and_standalone' | 'subresorts' | 'regional_passes' | 'all';

export interface AppState {
  route: ScreenRoute;
  exploreSlug: string;
  compareSlugs: string[];
  sizeStandard: SizeStandard;
  units: UnitSystem;
  lang: Lang;
  theme: ThemeMode;
  // 3D Controls
  align: VerticalAlignment;
  exag: number;
  orient: OrientMode;
  snowlineEnabled: boolean;
  snowlineM: number;
  colorBy: PisteColorMode;
  terrainMode: TerrainRenderMode;
  mood: AtmosphereMood;
  showBuildings: boolean;
  climateMode: ClimateDisplayMode;
  liveWeatherEnabled: boolean;
  liveWeatherDate: string | null;
  showLifts: boolean;
  showLandmarks: boolean;
  showDagChain: boolean;
  showHoverContour: boolean;
  // Bible & Scoring Controls
  preset: ScoringPreset;
  weights: Partial<Record<CriterionId, number>>;
  normalization: NormMethod;
  minCompletenessPct: number;
  scope: HierarchyScope;
  countries: string[];
  searchFilter: string;
  minSurfaceHa: number;
  minElevP50: number;
  onlyWith3D: boolean;
  onlyWithSnow: boolean;
  // Runtime Data
  catalog: CatalogEntry[];
  catalogBySlug: Map<string, CatalogEntry>;
  catalogById: Map<string, CatalogEntry>;
  sources: SourceStatusRow[];
  health: HealthInfo;
  catalogLoaded: boolean;
  toastMessage: string | null;
  commandPaletteOpen: boolean;
  commandPaletteMode: CommandPaletteMode;
  inspirationsOpen: boolean;
  sharePopoverOpen: boolean;
  regionalPickerDomainSlug: string | null;
}

export const MAX_COMPARE_SLOTS = 12;

const STORAGE_COMPARE_KEY = 'snowline.comparison.v1';
const STORAGE_LANG_KEY = 'snowline.lang.v1';

type Listener = () => void;

class Store {
  state: AppState;
  private listeners = new Set<Listener>();
  private toastTimer: number | null = null;
  private pendingShareCamera: ShareCameraState | null = null;
  private pendingSharePin: SharePinState | null = null;
  private shareProvider: ShareableScreen | null = null;

  constructor() {
    let storedSlugs: string[] = [];
    try {
      const raw = localStorage.getItem(STORAGE_COMPARE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) storedSlugs = parsed.slice(0, MAX_COMPARE_SLOTS);
      }
    } catch {
      /* ignore storage errors */
    }

    this.state = {
      route: 'bible',
      exploreSlug: 'les-trois-vallees-fr',
      compareSlugs: storedSlugs,
      sizeStandard: 'surf_groomed',
      units: 'metric',
      lang: this.readInitialLang(),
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
      weights: { ...PRESET_WEIGHTS.balanced_explorer },
      normalization: 'percentile_rank',
      minCompletenessPct: 50,
      scope: 'linked_and_standalone',
      countries: [],
      searchFilter: '',
      minSurfaceHa: 0,
      minElevP50: 0,
      onlyWith3D: false,
      onlyWithSnow: false,
      catalog: [],
      catalogBySlug: new Map(),
      catalogById: new Map(),
      sources: [],
      health: { mode: 'static', on_demand_3d: false },
      catalogLoaded: false,
      toastMessage: null,
      commandPaletteOpen: false,
      commandPaletteMode: 'search',
      inspirationsOpen: false,
      sharePopoverOpen: false,
      regionalPickerDomainSlug: null,
    };

    this.hydrateFromLocation();
    this.applyThemeDom();
    window.addEventListener('popstate', () => {
      this.hydrateFromLocation();
      this.emit();
    });
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private detectBrowserLang(): Lang {
    const navLang =
      typeof navigator !== 'undefined' && navigator.language
        ? navigator.language.toLowerCase()
        : '';
    return navLang.startsWith('fr') ? 'fr' : 'en';
  }

  private readInitialLang(): Lang {
    try {
      const saved = localStorage.getItem(STORAGE_LANG_KEY);
      if (saved === 'fr' || saved === 'en') return saved;
    } catch {
      /* ignore storage errors */
    }
    return this.detectBrowserLang();
  }

  private persistLang(lang: Lang): void {
    try {
      localStorage.setItem(STORAGE_LANG_KEY, lang);
    } catch {
      /* ignore storage errors */
    }
  }

  private defaultCommandPaletteMode(): CommandPaletteMode {
    return this.state.route === 'compare-3d' || this.state.route === 'versus' ? 'add' : 'search';
  }

  private applyThemeDom(): void {
    document.documentElement.dataset.theme = this.state.theme;
    document.documentElement.lang = this.state.lang;
  }

  hydrateFromLocation(): void {
    const path = window.location.pathname.replace(/\/+$/, '') || '/bible';
    const qs = new URLSearchParams(window.location.search);

    if (path.startsWith('/compare-3d') || qs.get('mode') === 'compare') {
      this.state.route = 'compare-3d';
    } else if (path.startsWith('/explore/')) {
      this.state.route = 'explore';
      this.state.exploreSlug = decodeURIComponent(path.slice('/explore/'.length));
    } else if (path === '/explore') {
      this.state.route = 'explore';
    } else if (path.startsWith('/versus')) {
      this.state.route = 'versus';
    } else if (path.startsWith('/methodology')) {
      this.state.route = 'methodology';
    } else {
      this.state.route = 'bible';
    }

    const domParam = qs.get('domains');
    if (domParam !== null && domParam.trim().length > 0) {
      this.state.compareSlugs = domParam
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, MAX_COMPARE_SLOTS);
      this.persistCompare();
    }
    const std = qs.get('std');
    if (std === 'surf_groomed' || std === 'surf_active' || std === 'lin_effective' || std === 'lin_raw') {
      this.state.sizeStandard = std;
    }
    const units = qs.get('units');
    if (units === 'metric' || units === 'imperial' || units === 'dual') this.state.units = units;
    const lang = qs.get('lang');
    if (lang === 'fr' || lang === 'en') this.state.lang = lang;
    const theme = qs.get('theme');
    if (theme === 'dark' || theme === 'topo_light') this.state.theme = theme;
    const align = qs.get('align');
    if (align === 'absolute' || align === 'base') {
      this.state.align = align;
    } else {
      this.state.align = 'absolute';
    }
    const exag = parseFloat(qs.get('exag') ?? '');
    if (Number.isFinite(exag)) this.state.exag = Math.max(1.0, Math.min(2.5, exag));
    const orient = qs.get('orient');
    if (orient === 'optimal' || orient === 'north') this.state.orient = orient;
    const slRaw = qs.get('snowline');
    if (slRaw !== null) {
      const low = slRaw.trim().toLowerCase();
      if (low === '0' || low === 'false' || low === 'off') {
        this.state.snowlineEnabled = false;
      } else {
        const sl = parseFloat(slRaw);
        if (Number.isFinite(sl) && sl > 0) {
          this.state.snowlineEnabled = true;
          this.state.snowlineM = Math.max(800, Math.min(3500, sl));
        }
      }
    }
    const cb = qs.get('colorBy');
    if (cb === 'difficulty' || cb === 'slope' || cb === 'linear_audit' || cb === 'snowmaking') {
      this.state.colorBy = cb;
    }
    const tm = qs.get('terrain');
    if (tm === 'alpine_topo' || tm === 'aspect' || tm === 'hypsometry') {
      this.state.terrainMode = tm;
    }
    const moodParam = qs.get('mood');
    if (
      moodParam === 'carto_alpine' ||
      moodParam === 'bluebird_snow' ||
      moodParam === 'alpenglow' ||
      moodParam === 'storm_powder' ||
      moodParam === 'night_ski'
    ) {
      this.state.mood = moodParam;
    }
    const bldRaw = qs.get('buildings');
    if (bldRaw !== null) {
      const low = bldRaw.trim().toLowerCase();
      if (low === '1' || low === 'true' || low === 'on') this.state.showBuildings = true;
      else if (low === '0' || low === 'false' || low === 'off') this.state.showBuildings = false;
    }
    // `REQ-CLIM-01`: `'live'` is the default; legacy `?climate=off` / `?live=0` map cleanly to `'live'`.
    this.state.climateMode = 'live';
    this.state.liveWeatherEnabled = true;
    this.state.liveWeatherDate = null;

    const climateRaw = qs.get('climate');
    if (climateRaw !== null) {
      const low = climateRaw.trim().toLowerCase();
      if (low === 'date' || low === 'winter_avg') {
        this.state.climateMode = low;
        this.state.liveWeatherEnabled = low === 'date';
        if (low !== 'date') this.state.liveWeatherDate = null;
      } else if (low === 'live' || low === 'off') {
        this.state.climateMode = 'live';
        this.state.liveWeatherEnabled = true;
        this.state.liveWeatherDate = null;
      }
    } else {
      const liveRaw = qs.get('live');
      if (liveRaw !== null) {
        const low = liveRaw.trim().toLowerCase();
        if (
          low === '1' ||
          low === 'true' ||
          low === 'on' ||
          low === '0' ||
          low === 'false' ||
          low === 'off'
        ) {
          this.state.climateMode = 'live';
          this.state.liveWeatherEnabled = true;
          this.state.liveWeatherDate = null;
        }
      }
    }
    const liveDateRaw = qs.get('liveDate');
    if (liveDateRaw && /^\d{4}-\d{2}-\d{2}$/.test(liveDateRaw.trim())) {
      this.state.liveWeatherDate = liveDateRaw.trim();
      this.state.climateMode = 'date';
      this.state.liveWeatherEnabled = true;
    }

    // Extended 3D share parameters (`REQ-SHR-01`, `REQ-SHR-02`)
    const liftsRaw = qs.get('lifts');
    if (liftsRaw !== null) {
      const low = liftsRaw.trim().toLowerCase();
      if (low === '0' || low === 'false' || low === 'off') this.state.showLifts = false;
      else if (low === '1' || low === 'true' || low === 'on') this.state.showLifts = true;
    } else {
      this.state.showLifts = true;
    }
    const landmarksRaw = qs.get('landmarks');
    if (landmarksRaw !== null) {
      const low = landmarksRaw.trim().toLowerCase();
      if (low === '0' || low === 'false' || low === 'off') this.state.showLandmarks = false;
      else if (low === '1' || low === 'true' || low === 'on') this.state.showLandmarks = true;
    } else {
      this.state.showLandmarks = true;
    }
    const dagRaw = qs.get('dag');
    if (dagRaw !== null) {
      const low = dagRaw.trim().toLowerCase();
      if (low === '1' || low === 'true' || low === 'on') this.state.showDagChain = true;
      else if (low === '0' || low === 'false' || low === 'off') this.state.showDagChain = false;
    } else {
      this.state.showDagChain = false;
    }
    const contourRaw = qs.get('contour');
    if (contourRaw !== null) {
      const low = contourRaw.trim().toLowerCase();
      if (low === '1' || low === 'true' || low === 'on') this.state.showHoverContour = true;
      else if (low === '0' || low === 'false' || low === 'off') this.state.showHoverContour = false;
    } else {
      this.state.showHoverContour = false;
    }

    this.pendingShareCamera = parseCameraParam(qs.get('cam'));
    this.pendingSharePin = parsePinParam(qs.get('pin'));
    this.state.sharePopoverOpen = false;
    this.state.inspirationsOpen = false;
    const preset = qs.get('preset');
    if (
      preset === 'balanced_explorer' ||
      preset === 'vertical_and_steep' ||
      preset === 'snow_sure' ||
      preset === 'mega_domain' ||
      preset === 'family_cruiser'
    ) {
      this.state.preset = preset;
      this.state.weights = { ...PRESET_WEIGHTS[preset] };
    }
    const scope = qs.get('scope');
    if (
      scope === 'linked_and_standalone' ||
      scope === 'subresorts' ||
      scope === 'regional_passes' ||
      scope === 'all'
    ) {
      this.state.scope = scope;
    }
    const countries = qs.get('countries');
    if (countries) {
      this.state.countries = countries
        .split(',')
        .map((c) => c.trim().toUpperCase())
        .filter(Boolean);
    }
    this.applyThemeDom();
  }

  syncUrl(push = false): void {
    const s = this.state;
    const path =
      s.route === 'explore' ? `/explore/${encodeURIComponent(s.exploreSlug)}` : `/${s.route}`;
    const qs = new URLSearchParams();
    if (s.compareSlugs.length > 0) qs.set('domains', s.compareSlugs.join(','));
    if (s.sizeStandard !== 'surf_groomed') qs.set('std', s.sizeStandard);
    if (s.units !== 'metric') qs.set('units', s.units);
    if (s.lang !== this.detectBrowserLang() || s.lang !== this.readInitialLang()) {
      qs.set('lang', s.lang);
    }
    if (s.theme !== 'dark') qs.set('theme', s.theme);
    if (s.route === 'compare-3d' || s.route === 'explore') {
      if (s.align !== 'absolute') qs.set('align', s.align);
      if (Math.abs(s.exag - 1.0) > 0.01) qs.set('exag', s.exag.toFixed(1));
      if (s.orient !== 'optimal') qs.set('orient', s.orient);
      if (s.colorBy !== 'difficulty') qs.set('colorBy', s.colorBy);
      if (s.terrainMode !== 'alpine_topo') qs.set('terrain', s.terrainMode);
      if (s.showBuildings) qs.set('buildings', '1');
      if (s.climateMode === 'date' || s.climateMode === 'winter_avg') {
        qs.set('climate', s.climateMode);
      }
      if (s.climateMode === 'date' && s.liveWeatherDate) qs.set('liveDate', s.liveWeatherDate);
      if (!s.showLifts) qs.set('lifts', '0');
      if (!s.showLandmarks) qs.set('landmarks', '0');
      if (s.showDagChain) qs.set('dag', '1');
      if (s.showHoverContour) qs.set('contour', '1');
    }
    if (s.route === 'bible' || s.route === 'versus') {
      if (s.preset !== 'balanced_explorer') qs.set('preset', s.preset);
      if (s.scope !== 'linked_and_standalone') qs.set('scope', s.scope);
      if (s.countries.length > 0) qs.set('countries', s.countries.join(','));
      if (s.route === 'versus' && s.snowlineEnabled) {
        qs.set('snowline', String(Math.round(s.snowlineM)));
      }
    }
    const queryStr = qs.toString();
    const target = queryStr ? `${path}?${queryStr}` : path;
    const current = `${window.location.pathname}${window.location.search}`;
    if (!push && target === current) return;
    if (push) {
      window.history.pushState(null, '', target);
    } else {
      window.history.replaceState(null, '', target);
    }
  }

  private persistCompare(): void {
    try {
      localStorage.setItem(STORAGE_COMPARE_KEY, JSON.stringify(this.state.compareSlugs));
    } catch {
      /* ignore */
    }
  }

  update(patch: Partial<AppState>, opts?: { syncUrl?: boolean; pushHistory?: boolean }): void {
    const wasPaletteOpen = this.state.commandPaletteOpen;
    Object.assign(this.state, patch);
    if (patch.climateMode !== undefined) {
      const normalizedMode: ClimateDisplayMode =
        patch.climateMode === 'off' ? 'live' : patch.climateMode;
      this.state.climateMode = normalizedMode;
      this.state.liveWeatherEnabled =
        normalizedMode === 'live' || normalizedMode === 'date';
      if (normalizedMode !== 'date' && patch.liveWeatherDate === undefined) {
        this.state.liveWeatherDate = null;
      }
    } else if (patch.liveWeatherEnabled !== undefined) {
      this.state.climateMode = patch.liveWeatherEnabled
        ? this.state.liveWeatherDate
          ? 'date'
          : 'live'
        : this.state.climateMode === 'winter_avg'
          ? 'winter_avg'
          : 'live';
    }
    if (
      patch.commandPaletteOpen === true &&
      !wasPaletteOpen &&
      patch.commandPaletteMode === undefined
    ) {
      this.state.commandPaletteMode = this.defaultCommandPaletteMode();
    }
    if (patch.lang === 'fr' || patch.lang === 'en') {
      this.persistLang(patch.lang);
    }
    this.applyThemeDom();
    if (opts?.syncUrl !== false) {
      this.syncUrl(opts?.pushHistory ?? false);
    }
    this.emit();
  }

  openCommandPalette(mode?: CommandPaletteMode): void {
    this.state.commandPaletteMode = mode ?? this.defaultCommandPaletteMode();
    this.state.commandPaletteOpen = true;
    this.state.inspirationsOpen = false;
    this.state.sharePopoverOpen = false;
    this.emit();
  }

  closeCommandPalette(): void {
    if (!this.state.commandPaletteOpen) return;
    this.state.commandPaletteOpen = false;
    this.emit();
  }

  openInspirations(): void {
    this.state.inspirationsOpen = true;
    this.state.commandPaletteOpen = false;
    this.state.sharePopoverOpen = false;
    this.emit();
  }

  closeInspirations(): void {
    if (!this.state.inspirationsOpen) return;
    this.state.inspirationsOpen = false;
    this.emit();
  }

  toggleInspirations(): void {
    if (this.state.inspirationsOpen) {
      this.closeInspirations();
    } else {
      this.openInspirations();
    }
  }

  peekPendingShareCamera(): ShareCameraState | null {
    return this.pendingShareCamera;
  }

  consumePendingShareCamera(): ShareCameraState | null {
    const cam = this.pendingShareCamera;
    this.pendingShareCamera = null;
    return cam;
  }

  peekPendingSharePin(): SharePinState | null {
    return this.pendingSharePin;
  }

  consumePendingSharePin(): SharePinState | null {
    const pin = this.pendingSharePin;
    this.pendingSharePin = null;
    return pin;
  }

  registerShareProvider(provider: ShareableScreen | null): void {
    this.shareProvider = provider;
  }

  getShareProvider(): ShareableScreen | null {
    return this.shareProvider;
  }

  toggleSharePopover(): void {
    const next = !this.state.sharePopoverOpen;
    this.state.sharePopoverOpen = next;
    if (next) {
      this.state.commandPaletteOpen = false;
      this.state.inspirationsOpen = false;
    }
    this.emit();
  }

  closeSharePopover(): void {
    if (!this.state.sharePopoverOpen) return;
    this.state.sharePopoverOpen = false;
    this.emit();
  }

  navigate(route: ScreenRoute, exploreSlug?: string): void {
    if (exploreSlug) {
      const entry = this.state.catalogBySlug.get(exploreSlug);
      if (entry && !entry.is_single_block_3d_eligible) {
        this.state.regionalPickerDomainSlug = exploreSlug;
        this.emit();
        return;
      }
      this.state.exploreSlug = exploreSlug;
    }
    this.state.route = route;
    this.state.sharePopoverOpen = false;
    this.state.inspirationsOpen = false;
    this.pendingShareCamera = null;
    this.pendingSharePin = null;
    this.syncUrl(true);
    this.emit();
  }

  setCatalog(entries: CatalogEntry[], sources: SourceStatusRow[], health: HealthInfo): void {
    const bySlug = new Map<string, CatalogEntry>();
    const byId = new Map<string, CatalogEntry>();
    for (const e of entries) {
      bySlug.set(e.slug, e);
      byId.set(e.id, e);
    }
    this.state.catalog = entries;
    this.state.catalogBySlug = bySlug;
    this.state.catalogById = byId;
    this.state.sources = sources;
    this.state.health = health;
    this.state.catalogLoaded = true;
    this.emit();
  }

  toggleCompareSlug(slug: string): void {
    const idx = this.state.compareSlugs.indexOf(slug);
    if (idx >= 0) {
      this.state.compareSlugs = this.state.compareSlugs.filter((s) => s !== slug);
      this.persistCompare();
      this.syncUrl(false);
      this.emit();
      return;
    }
    if (this.state.compareSlugs.length >= MAX_COMPARE_SLOTS) {
      this.showToast(
        this.state.lang === 'fr'
          ? `Maximum ${MAX_COMPARE_SLOTS} domaines simultanés — retirez-en un pour en ajouter un autre.`
          : `Maximum ${MAX_COMPARE_SLOTS} simultaneous domains — remove one before adding another.`,
      );
      return;
    }
    this.state.compareSlugs = [...this.state.compareSlugs, slug];
    this.persistCompare();
    this.syncUrl(false);
    this.emit();
  }

  setCompareSlugs(slugs: string[]): void {
    this.state.compareSlugs = Array.from(new Set(slugs)).slice(0, MAX_COMPARE_SLOTS);
    this.persistCompare();
    this.syncUrl(false);
    this.emit();
  }

  moveCompareSlug(slug: string, dir: -1 | 1): void {
    const arr = [...this.state.compareSlugs];
    const i = arr.indexOf(slug);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    this.state.compareSlugs = arr;
    this.persistCompare();
    this.syncUrl(false);
    this.emit();
  }

  openCompare3D(slugs?: string[], opts?: OpenCompare3DOptions | number): void {
    const list = slugs
      ? Array.from(new Set(slugs)).slice(0, MAX_COMPARE_SLOTS)
      : this.state.compareSlugs;
    // Check for RegionalPass / > 40 km domains (`REQ-UX-03`, SDD v1.2.1)
    const oversized = list.find((s) => {
      const e = this.state.catalogBySlug.get(s);
      return e && !e.is_single_block_3d_eligible;
    });
    if (oversized) {
      this.state.regionalPickerDomainSlug = oversized;
      this.state.inspirationsOpen = false;
      this.emit();
      return;
    }
    if (slugs) {
      this.state.compareSlugs = list;
      this.persistCompare();
    }
    if (typeof opts === 'number') {
      this.state.climateMode = 'winter_avg';
      this.state.liveWeatherEnabled = false;
      this.state.liveWeatherDate = null;
      this.state.snowlineM = opts;
      this.state.align = 'absolute';
    } else if (opts && typeof opts === 'object') {
      if (opts.climateMode === 'winter_avg') {
        this.state.climateMode = 'winter_avg';
        this.state.liveWeatherEnabled = false;
        this.state.liveWeatherDate = null;
        this.state.align = 'absolute';
      } else if (opts.climateMode === 'date') {
        this.state.climateMode = 'date';
        this.state.liveWeatherEnabled = true;
        this.state.liveWeatherDate = opts.liveDate ?? this.state.liveWeatherDate;
        this.state.align = 'absolute';
      } else if (opts.climateMode === 'live') {
        this.state.climateMode = 'live';
        this.state.liveWeatherEnabled = true;
        this.state.liveWeatherDate = null;
      }
    } else if (this.state.climateMode === 'off') {
      this.state.climateMode = 'live';
      this.state.liveWeatherEnabled = true;
      this.state.liveWeatherDate = null;
    }
    this.state.route = 'compare-3d';
    this.state.sharePopoverOpen = false;
    this.state.inspirationsOpen = false;
    this.pendingShareCamera = null;
    this.pendingSharePin = null;
    this.syncUrl(true);
    this.emit();
  }

  showToast(msg: string): void {
    this.state.toastMessage = msg;
    this.emit();
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.state.toastMessage = null;
      this.emit();
    }, 3600);
  }
}

export const store = new Store();
