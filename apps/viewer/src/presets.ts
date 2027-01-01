// Curated 6-Continent 1:1 Comparison Inspirations (`REQ-INSP-01`, SDD v1.6.2).
// 100% of slugs across all 18 comparisons are verified against `data/exports/viewer/catalog.json`
// (`has_3d_pack === true` and `is_single_block_3d_eligible === true`) in `presets.test.ts`.

export type InspirationCategory = 'scale' | 'alps' | 'world' | 'extremes';

export interface CuratedComparison {
  id: string;
  category: InspirationCategory;
  badgeFr: string;
  badgeEn: string;
  titleFr: string;
  titleEn: string;
  subtitleFr: string;
  subtitleEn: string;
  slugs: string[];
  /** Optional explicit climate override; when omitted, preserves Live default (`REQ-CLIM-01`). */
  climateMode?: 'live' | 'date' | 'winter_avg';
  liveDate?: string;
}

export const INSPIRATION_CATEGORIES: {
  id: InspirationCategory;
  icon: string;
  labelFr: string;
  labelEn: string;
}[] = [
  { id: 'scale', icon: '🏔', labelFr: 'Géants', labelEn: 'Giants' },
  { id: 'alps', icon: '🇫🇷', labelFr: 'France & Alpes', labelEn: 'France & Alps' },
  { id: 'world', icon: '🌍', labelFr: 'Monde', labelEn: 'World' },
  { id: 'extremes', icon: '⚡', labelFr: 'Extrêmes', labelEn: 'Extremes' },
];

export const PRESET_DUELS: CuratedComparison[] = [
  // ── Category: scale — Giants & 1:1 Scale Shocks ────────────────────────────
  {
    id: 'french-megas',
    category: 'scale',
    badgeFr: 'Méga-domaines',
    badgeEn: 'Mega-domains',
    titleFr: 'Les 4 Méga-Domaines Français',
    titleEn: 'France’s 4 Mega-Domains',
    subtitleFr: 'Les 3 Vallées · Paradiski · Portes du Soleil · Évasion Mont-Blanc (1 868 à 739 ha)',
    subtitleEn: 'Les 3 Vallées · Paradiski · Portes du Soleil · Évasion Mont-Blanc (1,868 to 739 ha)',
    slugs: [
      'les-trois-vallees-fr',
      'paradiski-fr',
      'les-portes-du-soleil-ch',
      'evasion-mont-blanc-fr',
    ],
  },
  {
    id: 'scale-shock',
    category: 'scale',
    badgeFr: 'Choc ×300',
    badgeEn: '×300 Scale',
    titleFr: 'Choc d’Échelle 1:1 (×300 !)',
    titleEn: '1:1 Scale Shock (×300!)',
    subtitleFr: 'Les 3 Vallées (1 868 ha) vs La Clusaz vs Gérardmer vs La Loge des Gardes (6 ha)',
    subtitleEn: 'Les 3 Vallées (1,868 ha) vs La Clusaz vs Gérardmer vs La Loge des Gardes (6 ha)',
    slugs: [
      'les-trois-vallees-fr',
      'la-clusaz-fr',
      'gerardmer-fr',
      'la-loge-des-gardes-fr',
    ],
  },
  {
    id: 'alpine-4-nations',
    category: 'scale',
    badgeFr: '4 Nations',
    badgeEn: '4 Nations',
    titleFr: 'Géants Alpins : 4 Pays',
    titleEn: 'Alpine Giants: 4 Nations',
    subtitleFr: 'France (3 Vallées) · Autriche (Arlberg) · Suisse (Zermatt) · Italie (Alta Badia)',
    subtitleEn: 'France (3 Vallées) · Austria (Arlberg) · Switzerland (Zermatt) · Italy (Alta Badia)',
    slugs: [
      'les-trois-vallees-fr',
      'ski-arlberg-at',
      'zermatt-breuil-cervinia-ch',
      'alta-badia-it',
    ],
  },
  {
    id: 'austrian-empire',
    category: 'scale',
    badgeFr: 'Autriche',
    badgeEn: 'Austria',
    titleFr: 'L’Empire Autrichien',
    titleEn: 'The Austrian Empire',
    subtitleFr: 'Ski Arlberg · Skicircus Saalbach · SkiWelt Wilder Kaiser · KitzSki',
    subtitleEn: 'Ski Arlberg · Skicircus Saalbach · SkiWelt Wilder Kaiser · KitzSki',
    slugs: [
      'ski-arlberg-at',
      'skicircus-saalbach-hinterglemm-leogang-fieberbrunn-at',
      'skiwelt-wilder-kaiser-brixental-at',
      'kitzski-at',
    ],
  },

  // ── Category: alps — France & Alps ─────────────────────────────────────────
  {
    id: 'tarentaise-royals',
    category: 'alps',
    badgeFr: 'Savoie',
    badgeEn: 'Savoie',
    titleFr: 'Tarentaise : Le Quatuor Royal',
    titleEn: 'Tarentaise: The Royal Quartet',
    subtitleFr: 'Les 3 Vallées · Paradiski · Tignes – Val d’Isère · Le Grand Domaine',
    subtitleEn: 'Les 3 Vallées · Paradiski · Tignes – Val d’Isère · Le Grand Domaine',
    slugs: [
      'les-trois-vallees-fr',
      'paradiski-fr',
      'tignes-val-d-isere-fr',
      'le-grand-domaine-fr',
    ],
  },
  {
    id: 'haute-savoie-clash',
    category: 'alps',
    badgeFr: 'Haute-Savoie',
    badgeEn: 'Haute-Savoie',
    titleFr: 'Haute-Savoie : Massifs & Villages',
    titleEn: 'Haute-Savoie: Massifs & Villages',
    subtitleFr: 'Portes du Soleil · Évasion Mont-Blanc · Le Grand Massif · La Clusaz',
    subtitleEn: 'Portes du Soleil · Évasion Mont-Blanc · Le Grand Massif · La Clusaz',
    slugs: [
      'les-portes-du-soleil-ch',
      'evasion-mont-blanc-fr',
      'le-grand-massif-fr',
      'la-clusaz-fr',
    ],
  },
  {
    id: 'isere-vs-alpes-sud',
    category: 'alps',
    badgeFr: 'Soleil & Glaciers',
    badgeEn: 'Sun & Glaciers',
    titleFr: 'Isère vs Alpes du Sud',
    titleEn: 'Isère vs Southern Alps',
    subtitleFr: 'Alpe d’Huez · Serre Chevalier · Val Thorens – Orelle · Les Sybelles',
    subtitleEn: 'Alpe d’Huez · Serre Chevalier · Val Thorens – Orelle · Les Sybelles',
    slugs: [
      'alpe-d-huez-grand-domaine-fr',
      'serre-chevalier-fr',
      'val-thorens-orelle-fr',
      'les-sybelles-fr',
    ],
  },
  {
    id: 'hors-alpes-fr',
    category: 'alps',
    badgeFr: 'Hors Alpes',
    badgeEn: 'Beyond the Alps',
    titleFr: 'Pyrénées, Massif Central & Vosges',
    titleEn: 'Pyrenees, Massif Central & Vosges',
    subtitleFr: 'Grandvalira · Baqueira-Beret · Le Lioran · Super-Besse · Gérardmer',
    subtitleEn: 'Grandvalira · Baqueira-Beret · Le Lioran · Super-Besse · Gérardmer',
    slugs: [
      'grandvalira-ad',
      'estacio-d-esqui-baqueira-beret-es',
      'le-lioran-fr',
      'super-besse-fr',
      'gerardmer-fr',
    ],
  },

  // ── Category: world — Global & Live Timezones ──────────────────────────────
  {
    id: 'world-live-tour',
    category: 'world',
    badgeFr: 'Jour & Nuit Live',
    badgeEn: 'Live Day & Night',
    titleFr: 'Tour du Monde Live (Jour & Nuit)',
    titleEn: 'Live World Tour (Day & Night)',
    subtitleFr: '3 Vallées · Vail · Niseko · Perisher — 4 fuseaux horaires & 2 saisons simultanés',
    subtitleEn: '3 Vallées · Vail · Niseko · Perisher — 4 time zones & 2 seasons live',
    slugs: ['les-trois-vallees-fr', 'vail-us', 'niseko-united-jp', 'perisher-au'],
    climateMode: 'live',
  },
  {
    id: 'eu-vs-na',
    category: 'world',
    badgeFr: 'Transatlantique',
    badgeEn: 'Transatlantic',
    titleFr: 'Europe vs Amérique du Nord',
    titleEn: 'Europe vs North America',
    subtitleFr: 'Tignes – Val d’Isère · Whistler Blackcomb · Big Sky · Vail',
    subtitleEn: 'Tignes – Val d’Isère · Whistler Blackcomb · Big Sky · Vail',
    slugs: [
      'tignes-val-d-isere-fr',
      'whistler-blackcomb-ca',
      'big-sky-resort-us',
      'vail-us',
    ],
  },
  {
    id: 'north-america-icons',
    category: 'world',
    badgeFr: 'Rocheuses & Coast',
    badgeEn: 'Rockies & Coast',
    titleFr: 'Icônes d’Amérique du Nord',
    titleEn: 'North American Icons',
    subtitleFr: 'Whistler · Big Sky · Vail · Aspen Snowmass · Revelstoke',
    subtitleEn: 'Whistler · Big Sky · Vail · Aspen Snowmass · Revelstoke',
    slugs: [
      'whistler-blackcomb-ca',
      'big-sky-resort-us',
      'vail-us',
      'aspen-snowmass-us',
      'revelstoke-mountain-resort-ca',
    ],
  },
  {
    id: 'japan-vs-glaciers',
    category: 'world',
    badgeFr: 'Japow vs Glaciers',
    badgeEn: 'Japow vs Glaciers',
    titleFr: 'Poudreuse Japonaise vs Haute Altitude',
    titleEn: 'Japan Powder vs High-Altitude Glaciers',
    subtitleFr: 'Niseko & Hakuba (basse altitude) vs Zermatt & Val Thorens (glaciers alpins)',
    subtitleEn: 'Niseko & Hakuba (low-elevation powder) vs Zermatt & Val Thorens (alpine glaciers)',
    slugs: [
      'niseko-united-jp',
      'hakuba-happo-one-jp',
      'zermatt-breuil-cervinia-ch',
      'val-thorens-orelle-fr',
    ],
  },
  {
    id: 'asia-silk-road',
    category: 'world',
    badgeFr: 'Route de la Soie',
    badgeEn: 'Silk Road',
    titleFr: 'Asie & Caucase : Japon, Chine, Turquie & Géorgie',
    titleEn: 'Asia & Caucasus: Japan, China, Turkey & Georgia',
    subtitleFr: 'Niseko United · Beidahu (Jilin) · Erciyes (Cappadoce) · Gudauri (Caucase)',
    subtitleEn: 'Niseko United · Beidahu (Jilin) · Erciyes (Cappadocia) · Gudauri (Caucasus)',
    slugs: ['niseko-united-jp', 'beidahu-ski-resort-cn', 'kayseri-erciyes-tr', 'gudauri-ge'],
  },

  // ── Category: extremes — Vertical Drops, High Altitude & Unexpected ────────
  {
    id: 'vertical-kings',
    category: 'extremes',
    badgeFr: 'Dénivelé > 1 600 m',
    badgeEn: 'Vert > 1,600 m',
    titleFr: 'Rois du Dénivelé Continu',
    titleEn: 'Kings of Continuous Vertical',
    subtitleFr: 'Paradiski · La Grave · Zermatt · Revelstoke · Whistler (2 017 à 1 592 m)',
    subtitleEn: 'Paradiski · La Grave · Zermatt · Revelstoke · Whistler (2,017 to 1,592 m)',
    slugs: [
      'paradiski-fr',
      'la-grave-fr',
      'zermatt-breuil-cervinia-ch',
      'revelstoke-mountain-resort-ca',
      'whistler-blackcomb-ca',
    ],
  },
  {
    id: 'roof-of-skiing',
    category: 'extremes',
    badgeFr: '> 3 600 m',
    badgeEn: '> 3,600 m',
    titleFr: 'Toits du Ski Mondial (> 3 600 m)',
    titleEn: 'Roof of World Skiing (> 3,600 m)',
    subtitleFr: 'Gulmarg (Himalaya) · Zermatt · Aspen · Valle Nevado (Andes) · Dizin (Elbourz)',
    subtitleEn: 'Gulmarg (Himalayas) · Zermatt · Aspen · Valle Nevado (Andes) · Dizin (Alborz)',
    slugs: [
      'gulmarg-ski-resort-area-phase-2-in',
      'zermatt-breuil-cervinia-ch',
      'aspen-snowmass-us',
      'valle-nevado-cl',
      'dizin-ski-resort-ir',
    ],
  },
  {
    id: 'africa-atlas-drakensberg',
    category: 'extremes',
    badgeFr: 'Afrique',
    badgeEn: 'Africa',
    titleFr: 'Ski en Afrique : Atlas & Drakensberg',
    titleEn: 'Skiing in Africa: Atlas & Drakensberg',
    subtitleFr: 'Oukaïmeden & Michlifen (Maroc) · Afriski (Lesotho) · Tiffindell (Afrique du Sud)',
    subtitleEn: 'Oukaïmeden & Michlifen (Morocco) · Afriski (Lesotho) · Tiffindell (South Africa)',
    slugs: [
      'oukaimden-ski-resort-ma',
      'afriski-ls',
      'tiffindell-za',
      'michlifen-ski-resort-ma',
    ],
  },
  {
    id: 'southern-hemisphere',
    category: 'extremes',
    badgeFr: 'Hémisphère Sud',
    badgeEn: 'Southern Hem.',
    titleFr: 'Hémisphère Sud : Andes & Océanie',
    titleEn: 'Southern Hemisphere: Andes & Oceania',
    subtitleFr: 'Cerro Catedral · Valle Nevado · Cerro Castor (Ushuaïa) · Perisher · Cardrona',
    subtitleEn: 'Cerro Catedral · Valle Nevado · Cerro Castor (Ushuaia) · Perisher · Cardrona',
    slugs: [
      'cerro-catedral-ar',
      'valle-nevado-cl',
      'cerro-castor-ar',
      'perisher-au',
      'cardrona-alpine-resort-nz',
    ],
  },
  {
    id: 'nordic-vs-balkans',
    category: 'extremes',
    badgeFr: 'Nord vs Balkans',
    badgeEn: 'Nordic vs Balkans',
    titleFr: 'Scandinavie vs Balkans',
    titleEn: 'Scandinavia vs Balkans',
    subtitleFr: 'Åre (Suède) & Trysil (Norvège) face à Borovets & Bansko (Bulgarie)',
    subtitleEn: 'Åre (Sweden) & Trysil (Norway) vs Borovets & Bansko (Bulgaria)',
    slugs: ['are-se', 'trysil-no', 'borovets-bg', 'bansko-bg'],
  },
];

function canonicalSlugSetKey(slugs: ReadonlyArray<string>): string {
  return Array.from(new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean)))
    .sort()
    .join(',');
}

/**
 * Picks a random curated comparison whose slug set differs from `currentSlugs` (`REQ-INSP-02`).
 */
export function pickSurpriseComparison(
  currentSlugs: string[],
  rng: () => number = Math.random,
): CuratedComparison {
  const curKey = canonicalSlugSetKey(currentSlugs);
  const candidates = PRESET_DUELS.filter((d) => canonicalSlugSetKey(d.slugs) !== curKey);
  const pool = candidates.length > 0 ? candidates : PRESET_DUELS;
  const r = rng();
  const clamped = Number.isFinite(r) ? Math.max(0, Math.min(0.999999, r)) : 0;
  return pool[Math.floor(clamped * pool.length)];
}
