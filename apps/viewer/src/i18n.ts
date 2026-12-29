// Typed i18n catalog (`REQ-UX-02`: full EN / FR parity).

export type Lang = 'fr' | 'en';

const FR = {
  nav_bible: 'Bible',
  nav_compare3d: 'Table 3D',
  nav_explore: 'Explorer',
  nav_versus: 'Face-à-Face',
  nav_methodology: 'Méthodo',
  nav_main_aria: 'Navigation principale',
  search_placeholder: 'Rechercher un domaine…',
  size_std_aria: 'Standard de taille',
  std_surf_groomed: 'Surface damée (Snowline-Surf)',
  std_surf_active: 'Terrain actif (Snowline-Surf)',
  std_lin_effective: 'Km utiles 3D (Snowline-Lin)',
  std_lin_raw: 'Km bruts 3D (OSM)',
  unit_metric: 'Métrique',
  unit_imperial: 'Impérial',
  unit_dual: 'Dual',
  units_tooltip: 'Unités : Métrique / Impérial / Dual',
  theme_dark: 'Sombre Alpin',
  theme_light: 'Papier Topo',
  lang_switch_tooltip: 'Switch to English',
  kind_standalone: 'Autonome',
  kind_linked_area: 'Relié',
  kind_sub_resort: 'Secteur',
  kind_regional_pass: 'Forfait régional',
  badge_measured: 'Mesuré',
  badge_estimated: 'Estimé',
  badge_claimed: 'Déclaratif',
  dock_title: 'COMPARAISON',
  dock_add: '+ Ajouter',
  dock_clear: 'Vider',
  dock_versus: 'Face-à-Face',
  dock_compare3d: 'Comparer en 3D 1:1',
  dock_max_toast: 'Maximum 12 domaines simultanés — retirez-en un pour en ajouter un autre.',
  bible_filters_tab: 'Filtres',
  bible_weights_tab: 'Pondération',
  bible_presets: 'Profils rapides',
  bible_reset_filters: 'Réinitialiser les filtres',
  bible_export_csv: 'Exporter CSV',
  bible_empty: 'Aucun domaine ne correspond à ces critères.',
  preset_balanced_explorer: 'Équilibré',
  preset_vertical_and_steep: 'Dénivelé & Pente',
  preset_snow_sure: 'Garantie Neige',
  preset_mega_domain: 'Méga-Domaine',
  preset_family_cruiser: 'Famille',
  preset_custom: 'Personnalisé',
  align_absolute: 'Altitude Absolue',
  align_base: 'Base Alignée',
  orient_optimal: 'Face optimale',
  orient_north: 'Nord en haut',
  snowline_label: 'Limite Pluie-Neige',
  color_difficulty: 'Difficulté normalisée',
  color_slope: 'Pente réelle mesurée',
  color_linear_audit: 'Audit Linéaire (Snowline-Lin)',
  color_snowmaking: 'Neige de culture',
  terrain_alpine_topo: 'Carto Alpine (100/500m)',
  terrain_aspect: 'Exposition (Nord/Sud)',
  terrain_hypsometry: 'Hypsométrie',
  lifts_toggle: 'Remontées',
  dag_toggle: 'Plus long dénivelé',
  na_tooltip: 'Donnée absente des sources actuelles — exclue du calcul de score',
  mode_local: 'Serveur local · 3D à la volée (< 2 s)',
  mode_static: 'Mode statique · Packs pré-exportés',
  close: 'Fermer',
  remove: 'Retirer',
  browse_3d_ready: 'Parcourir les domaines 3D prêts',
  back_to_bible: 'Retour à la Bible',
  webgl_unavailable_title: 'WebGL2 indisponible',
  webgl_unavailable_desc:
    'Votre navigateur ne supporte pas WebGL2. Basculez vers le Face-à-Face analytique 2D.',
  open_versus_2d: 'Ouvrir Face-à-Face 2D',
  diff_novice: 'Vert (Débutant)',
  diff_easy: 'Bleu (Facile)',
  diff_intermediate: 'Rouge (Intermédiaire)',
  diff_advanced: 'Noir (Avancé)',
  diff_expert: 'Expert',
  diff_freeride: 'Freeride',
  diff_unknown: 'Non classé',
  // v1.2 Atmosphere Moods
  mood_label: 'Ambiance',
  mood_carto_alpine: 'Carto Alpine',
  mood_bluebird_snow: 'Grand Beau · Neige',
  mood_alpenglow: 'Crépuscule · Alpenglow',
  mood_storm_powder: 'Jour Blanc · Tempête',
  mood_night_ski: 'Nocturne',
  // v1.2 3D Buildings
  buildings_toggle: 'Bâtiments 3D',
  buildings_loading: 'Chargement…',
  buildings_count_tooltip: 'bâtiments 3D OSM',
  buildings_unavailable: 'Bâtiments 3D indisponibles (pack pré-v1.2 sans origine WGS84).',
  buildings_empty: 'Aucun bâtiment OSM trouvé dans l’emprise 3D.',
  buildings_error: 'Bâtiments OSM temporairement indisponibles (Overpass).',
  // v1.2 Live Weather & Historical Date
  live_view: 'Vue Live',
  live_now: 'En direct',
  live_preset_jan15: '15 janv.',
  live_preset_feb15: '15 févr.',
  live_preset_dec25: '25 déc.',
  live_date_aria: 'Date météo historique',
  live_loading: 'Chargement météo…',
  live_unavailable: 'Météo indisponible (hors ligne / limite)',
  live_retry: 'Réessayer',
  live_rainsnow: 'LPN',
  live_rainsnow_full: 'Limite pluie-neige',
  live_temp_p50: 'Temp. P50',
  live_wind: 'Vent',
  live_snow_depth: 'Neige au sol',
  live_fresh_snow: 'Neige fraîche',
  live_at_grid: 'maille',
  live_precip: 'Précip.',
  live_switched_absolute:
    'Passage en Altitude Absolue pour comparer les limites pluie-neige réelles.',
  live_attribution: 'Weather data by Open-Meteo.com (CC BY 4.0)',
  wx_clear: 'Grand beau',
  wx_partly_cloudy: 'Éclaircies',
  wx_cloudy: 'Nuageux',
  wx_fog: 'Brouillard',
  wx_rain: 'Pluie',
  wx_mountain_snow: 'Neige en altitude',
  wx_snow: 'Neige',
  wx_heavy_snow: 'Forte neige',
  wx_storm: 'Tempête',
  // v1.2 Address / Hotel Search & Spatial Orientation Card
  geo_search_placeholder: 'Chercher un hôtel, chalet ou adresse…',
  geo_search_aria: 'Rechercher un hôtel, chalet ou adresse dans la station',
  geo_searching: 'Recherche OSM…',
  geo_no_results: 'Aucun lieu trouvé dans la station.',
  geo_out_of_bounds: 'Hors emprise 3D',
  geo_out_of_bounds_toast: 'Ce lieu est en dehors de l’emprise 3D de cette maquette.',
  geo_pack_no_origin: 'Géocodage indisponible (pack pré-v1.2 sans origine WGS84).',
  geo_cat_hotel: 'Hôtel',
  geo_cat_chalet: 'Chalet',
  geo_cat_residence: 'Résidence',
  geo_cat_street: 'Adresse',
  geo_cat_poi: 'Lieu',
  geo_ski_in_out: 'Ski-in / Ski-out',
  geo_walkable: 'Accès à pied',
  geo_shuttle: 'Navette / Éloigné',
  geo_nearest_run: 'Piste la plus proche',
  geo_nearest_lift: 'Remontée la plus proche',
  geo_above_snowline: 'Au-dessus de la LPN',
  geo_below_snowline: 'En dessous de la LPN',
  geo_clear_pin: 'Retirer le repère',
  geo_disclaimer:
    'Distance horizontale mesurée sur géométrie OSM & MNT Terrarium — outil d’orientation spatiale non contractuel.',
  geo_attribution: '© OpenStreetMap contributors (ODbL) · Photon / Nominatim',
  bld_attribution: 'Bâtiments 3D : © OpenStreetMap contributors (ODbL) via Overpass API',
  // Lift types
  lift_cable_car: 'Téléphérique',
  lift_gondola: 'Télécabine',
  lift_chair_lift: 'Télésiège',
  lift_mixed_lift: 'Télémix',
  lift_drag_lift: 'Téléski',
  lift_t_bar: 'Téléski à archet',
  lift_platter: 'Téléski à perches',
  lift_magic_carpet: 'Tapis roulant',
  lift_funicular: 'Funiculaire',
  lift_train: 'Train de montagne',
  lift_other: 'Remontée',
} as const;

export type I18nKey = keyof typeof FR;

const EN: Record<I18nKey, string> = {
  nav_bible: 'Bible',
  nav_compare3d: '3D Table',
  nav_explore: 'Explore',
  nav_versus: 'Head-to-Head',
  nav_methodology: 'Methodology',
  nav_main_aria: 'Main navigation',
  search_placeholder: 'Search a ski domain…',
  size_std_aria: 'Size standard',
  std_surf_groomed: 'Groomed Surface (Snowline-Surf)',
  std_surf_active: 'Active Terrain (Snowline-Surf)',
  std_lin_effective: 'Effective 3D Length (Snowline-Lin)',
  std_lin_raw: 'Raw 3D Length (OSM)',
  unit_metric: 'Metric',
  unit_imperial: 'Imperial',
  unit_dual: 'Dual',
  units_tooltip: 'Units: Metric / Imperial / Dual',
  theme_dark: 'Alpine Dark',
  theme_light: 'Topo Paper',
  lang_switch_tooltip: 'Passer en français',
  kind_standalone: 'Standalone',
  kind_linked_area: 'Linked Area',
  kind_sub_resort: 'Sector',
  kind_regional_pass: 'Regional Pass',
  badge_measured: 'Measured',
  badge_estimated: 'Estimated',
  badge_claimed: 'Claimed',
  dock_title: 'COMPARE',
  dock_add: '+ Add',
  dock_clear: 'Clear',
  dock_versus: 'Head-to-Head',
  dock_compare3d: 'Compare in 3D 1:1',
  dock_max_toast: 'Maximum 12 simultaneous domains — remove one before adding another.',
  bible_filters_tab: 'Filters',
  bible_weights_tab: 'Weighting',
  bible_presets: 'Quick Presets',
  bible_reset_filters: 'Reset filters',
  bible_export_csv: 'Export CSV',
  bible_empty: 'No ski domains match these filters.',
  preset_balanced_explorer: 'Balanced',
  preset_vertical_and_steep: 'Vertical & Steep',
  preset_snow_sure: 'Snow-Sure',
  preset_mega_domain: 'Mega Domain',
  preset_family_cruiser: 'Family Cruiser',
  preset_custom: 'Custom',
  align_absolute: 'Absolute Altitude',
  align_base: 'Aligned Base',
  orient_optimal: 'Optimal Aspect',
  orient_north: 'North Up',
  snowline_label: 'Rain-Snow Line',
  color_difficulty: 'Normalized Difficulty',
  color_slope: 'Measured Real Slope',
  color_linear_audit: 'Linear Audit (Snowline-Lin)',
  color_snowmaking: 'Snowmaking Coverage',
  terrain_alpine_topo: 'Alpine Topo (100/500m)',
  terrain_aspect: 'Slope Aspect (N/S)',
  terrain_hypsometry: 'Hypsometry',
  lifts_toggle: 'Lifts',
  dag_toggle: 'Longest Drop',
  na_tooltip: 'Data unavailable in current sources — excluded from weighted score',
  mode_local: 'Local Server · On-Demand 3D (< 2 s)',
  mode_static: 'Static Mode · Pre-exported packs',
  close: 'Close',
  remove: 'Remove',
  browse_3d_ready: 'Browse 3D-ready domains',
  back_to_bible: 'Back to Bible',
  webgl_unavailable_title: 'WebGL2 Unavailable',
  webgl_unavailable_desc:
    'Your browser does not support WebGL2. Switch to the 2D Analytical Head-to-Head view.',
  open_versus_2d: 'Open 2D Head-to-Head',
  diff_novice: 'Green (Beginner)',
  diff_easy: 'Blue (Easy)',
  diff_intermediate: 'Red (Intermediate)',
  diff_advanced: 'Black (Advanced)',
  diff_expert: 'Expert',
  diff_freeride: 'Freeride',
  diff_unknown: 'Unrated',
  // v1.2 Atmosphere Moods
  mood_label: 'Mood',
  mood_carto_alpine: 'Alpine Carto',
  mood_bluebird_snow: 'Bluebird Snow',
  mood_alpenglow: 'Alpenglow',
  mood_storm_powder: 'Storm Powder',
  mood_night_ski: 'Night Ski',
  // v1.2 3D Buildings
  buildings_toggle: '3D Buildings',
  buildings_loading: 'Loading…',
  buildings_count_tooltip: 'OSM 3D buildings',
  buildings_unavailable: '3D buildings unavailable (pre-v1.2 pack missing WGS84 origin).',
  buildings_empty: 'No OSM buildings found within 3D bounds.',
  buildings_error: 'OSM buildings temporarily unavailable (Overpass).',
  // v1.2 Live Weather & Historical Date
  live_view: 'Live View',
  live_now: 'Live Now',
  live_preset_jan15: 'Jan 15',
  live_preset_feb15: 'Feb 15',
  live_preset_dec25: 'Dec 25',
  live_date_aria: 'Historical weather date',
  live_loading: 'Loading weather…',
  live_unavailable: 'Weather unavailable (offline / rate-limited)',
  live_retry: 'Retry',
  live_rainsnow: 'Snowline',
  live_rainsnow_full: 'Rain-snow line',
  live_temp_p50: 'P50 temp',
  live_wind: 'Wind',
  live_snow_depth: 'Snowpack',
  live_fresh_snow: 'Fresh snow',
  live_at_grid: 'grid',
  live_precip: 'Precip.',
  live_switched_absolute:
    'Switched to Absolute Altitude to compare real rain-snow lines.',
  live_attribution: 'Weather data by Open-Meteo.com (CC BY 4.0)',
  wx_clear: 'Clear sky',
  wx_partly_cloudy: 'Partly cloudy',
  wx_cloudy: 'Cloudy',
  wx_fog: 'Fog',
  wx_rain: 'Rain',
  wx_mountain_snow: 'Mountain snow',
  wx_snow: 'Snowfall',
  wx_heavy_snow: 'Heavy snow',
  wx_storm: 'Storm',
  // v1.2 Address / Hotel Search & Spatial Orientation Card
  geo_search_placeholder: 'Search hotel, chalet or address…',
  geo_search_aria: 'Search hotel, chalet or address in resort',
  geo_searching: 'Searching OSM…',
  geo_no_results: 'No places found in this resort.',
  geo_out_of_bounds: 'Outside 3D bounds',
  geo_out_of_bounds_toast: 'This place lies outside the 3D terrain bounds of this diorama.',
  geo_pack_no_origin: 'Geocoding unavailable (pre-v1.2 pack missing WGS84 origin).',
  geo_cat_hotel: 'Hotel',
  geo_cat_chalet: 'Chalet',
  geo_cat_residence: 'Residence',
  geo_cat_street: 'Address',
  geo_cat_poi: 'Place',
  geo_ski_in_out: 'Ski-in / Ski-out',
  geo_walkable: 'Walkable',
  geo_shuttle: 'Shuttle / Distant',
  geo_nearest_run: 'Nearest run',
  geo_nearest_lift: 'Nearest lift',
  geo_above_snowline: 'Above rain-snow line',
  geo_below_snowline: 'Below rain-snow line',
  geo_clear_pin: 'Clear pin',
  geo_disclaimer:
    'Horizontal distance measured on OSM geometry & Terrarium DEM — non-contractual spatial orientation aid.',
  geo_attribution: '© OpenStreetMap contributors (ODbL) · Photon / Nominatim',
  bld_attribution: '3D Buildings: © OpenStreetMap contributors (ODbL) via Overpass API',
  // Lift types
  lift_cable_car: 'Cable Car',
  lift_gondola: 'Gondola',
  lift_chair_lift: 'Chairlift',
  lift_mixed_lift: 'Chondola / Mixed',
  lift_drag_lift: 'Surface Lift',
  lift_t_bar: 'T-Bar',
  lift_platter: 'Platter Lift',
  lift_magic_carpet: 'Magic Carpet',
  lift_funicular: 'Funicular',
  lift_train: 'Mountain Train',
  lift_other: 'Lift',
};

export function t(lang: Lang, key: I18nKey): string {
  return (lang === 'en' ? EN : FR)[key];
}

export function fmtLiftType(liftType: string | null | undefined, lang: Lang): string {
  switch (liftType) {
    case 'cable_car':
      return t(lang, 'lift_cable_car');
    case 'gondola':
      return t(lang, 'lift_gondola');
    case 'chair_lift':
      return t(lang, 'lift_chair_lift');
    case 'mixed_lift':
      return t(lang, 'lift_mixed_lift');
    case 'drag_lift':
      return t(lang, 'lift_drag_lift');
    case 't_bar':
      return t(lang, 'lift_t_bar');
    case 'platter':
      return t(lang, 'lift_platter');
    case 'magic_carpet':
      return t(lang, 'lift_magic_carpet');
    case 'funicular':
      return t(lang, 'lift_funicular');
    case 'train':
      return t(lang, 'lift_train');
    default:
      return t(lang, 'lift_other');
  }
}

export function fmtDifficultyRaw(raw: string | null | undefined, lang: Lang): string {
  const token = (raw ?? '').trim().toLowerCase();
  if (token === 'novice' || token === 'green') return t(lang, 'diff_novice');
  if (token === 'easy' || token === 'blue') return t(lang, 'diff_easy');
  if (token === 'intermediate' || token === 'red') return t(lang, 'diff_intermediate');
  if (token === 'advanced' || token === 'black') return t(lang, 'diff_advanced');
  if (token === 'expert' || token === 'double_black') return t(lang, 'diff_expert');
  if (token === 'freeride' || token === 'extreme') return t(lang, 'diff_freeride');
  if (!token || token === 'unknown') return t(lang, 'diff_unknown');
  return raw!;
}

export function countryFlag(iso2: string): string {
  const code = iso2.trim().toUpperCase();
  if (code.length !== 2) return code;
  const base = 0x1f1e6;
  return String.fromCodePoint(
    base + (code.charCodeAt(0) - 65),
    base + (code.charCodeAt(1) - 65),
  );
}
