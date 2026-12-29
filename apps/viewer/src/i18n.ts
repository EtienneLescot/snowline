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
  dock_max_toast: 'Maximum 4 domaines simultanés — retirez-en un pour en ajouter un autre.',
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
  dock_max_toast: 'Maximum 4 simultaneous domains — remove one before adding another.',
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
};

export function t(lang: Lang, key: I18nKey): string {
  return (lang === 'en' ? EN : FR)[key];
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
