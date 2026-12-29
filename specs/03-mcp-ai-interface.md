# 03 — Interface AI-First & Serveur MCP (`rmcp`)

**Statut** : Validé v1.1 (post-Clarify)  
**Version du contrat MCP** : `mcp-v1`  
**Dépendances** : [00-constitution.md](00-constitution.md), [01-data-model-and-standards.md](01-data-model-and-standards.md), [02-sources-and-pipeline.md](02-sources-and-pipeline.md)

---

## 1. Vision AI-First

Snowline expose son entrepôt canonique et son moteur de comparaison directement à tout client compatible **Model Context Protocol (MCP)** (Antigravity, Claude Desktop, Cursor, agents autonomes) via le SDK officiel Rust **`rmcp`** (`modelcontextprotocol/rust-sdk`).

**Principes du serveur MCP (`REQ-MCP-01`)** :
- **Source de vérité partagée** : `snowline-mcp` appelle directement `snowline-core` et lit `data/canonical/snowline.db` en lecture seule (mode SQLite WAL concurrent). Les formules de scoring, de dédoublonnage et de comparaison sont rigoureusement identiques à celles du CLI et du viewer Three.js.
- **Transports supportés** :
  - `stdio` (par défaut, zéro configuration réseau pour les IDE/assistants locaux) ;
  - `Streamable HTTP` (`--transport http --bind 127.0.0.1:8787`, pour outils web ou agents distants).
- **Typage & JSON Schema automatiques** : chaque paramètre et résultat d'outil est un struct Rust annoté `#[derive(Serialize, Deserialize, JsonSchema)]` (`schemars`), garantissant une validation stricte côté protocole.
- **Règle anti-hallucination & provenance obligatoire** : chaque réponse structurée embarque un bloc `methodology_context` précisant les unités, le standard de longueur/surface utilisé, la date du snapshot de données, le statut (`measured` / `estimated` / `claimed`) et les limites connues (ex. biais d'altitude ERA5-Land).

---

## 2. Catalogue des Tools MCP (`REQ-MCP-02`)

### 2.1. `search_domains`
Recherche multi-critères dans la base mondiale exhaustive.

- **Entrées** :
  - `query: Option<String>` (recherche floue sur nom, alias, localité, région)
  - `countries: Option<Vec<String>>` (codes ISO2, ex. `["FR", "CH"]`)
  - `activity: Option<Activity>` (défaut : `Downhill`)
  - `hierarchy_scope: Option<HierarchyScope>` (`all` | `linked_only` | `standalone_and_linked`, défaut `standalone_and_linked`)
  - `min_groomed_surface_ha: Option<f64>`, `min_effective_linear_km: Option<f64>`
  - `min_elevation_max_m: Option<f64>`, `min_vertical_drop_m: Option<f64>`
  - `min_days_snow_30cm: Option<f64>`
  - `sort_by: Option<SortField>` (`groomed_surface_ha` | `active_terrain_ha` | `effective_linear_km` | `vertical_drop` | `elevation_p50` | `snowfall` | `vtmh` | `name`)
  - `limit: Option<u32>` (défaut `20`, max `100`)
- **Sortie** : liste paginée de résumés canoniques (`id`, `slug`, `name`, `country`, `kind`, métriques clés + provenance) et `total_matched`.

### 2.2. `get_domain_profile`
Retourne la fiche scientifique complète d'un domaine skiable.

- **Entrées** :
  - `domain: String` (ID canonique, slug ou nom résolu de manière non ambiguë ; retourne les candidats proches si ambigu)
  - `include_runs_summary: bool` (défaut `true`)
  - `include_lifts_summary: bool` (défaut `true`)
  - `include_hypsometry: bool` (défaut `true`)
  - `include_snow_climatology: bool` (défaut `true`)
- **Sortie** : fiche complète incluant les standards `Snowline-Surf v1` et `Snowline-Lin v1`, distribution de pentes objectives vs couleurs locales, rose des expositions, hypsométrie par tranches de 200 m, puissance VTMH, climatologie neige ERA5-Land 10 ans (brut + ajusté P50), hiérarchie 3 niveaux (`SubResort` / `LinkedArea` / `RegionalPass`), données déclaratives annexes si présentes, et sources.

### 2.3. `compare_domains`
Face-à-face structuré entre 2 à 6 domaines skiables sur des bases strictement homogènes.

- **Entrées** :
  - `domains: Vec<String>` (2 à 6 identifiants/slugs)
  - `weights: Option<Map<CriterionId, f64>>` (pondération personnalisée optionnelle)
  - `preset: Option<ScoringPreset>` (ex. `balanced_explorer`, `vertical_and_steep`, `snow_sure`, `mega_domain`, `family_cruiser`)
  - `unit_system: Option<UnitSystem>` (`metric` par défaut | `imperial` | `both`)
- **Sortie** :
  - matrice comparative alignée critère par critère ;
  - gagnant et écarts relatifs par dimension (`surface damée Snowline-Surf`, `terrain actif`, `km utiles 3D Snowline-Lin`, `dénivelé continu`, `altitude médiane P50`, `% > 2000 m`, `exposition Nord`, `neige ERA5`, `pente P90`, `VTMH`) ;
  - score pondéré global et décomposition de la contribution de chaque critère ;
  - ratio d'échelle spatiale (ex. "Les 3 Vallées offrent 3,8× la surface damée et 4,2× l'emprise au sol de La Clusaz") ;
  - avertissements méthodologiques (ex. conventions de difficulté différentes si comparaison Europe vs Amérique du Nord).

### 2.4. `rank_domains`
Classement pondéré dynamique sur tout ou partie de la base.

- **Entrées** :
  - `filters`: filtres géographiques / taille / altitude / activité (mêmes filtres que `search_domains`)
  - `preset: Option<ScoringPreset>`
  - `weights: Option<Map<CriterionId, f64>>` (surcharge le preset)
  - `normalization: Option<NormMethod>` (`percentile` par défaut | `min_max`)
  - `min_completeness_pct: Option<f64>` (défaut `70.0`)
  - `limit: Option<u32>` (défaut `25`, max `100`)
- **Sortie** : classement ordonné avec score final `/100`, sous-scores normalisés par critère, taux de complétude des données et résumé de la pondération appliquée.

### 2.5. `audit_metric_discrepancy`
Outil spécialisé d'analyse multi-standards permettant d'expliquer les écarts entre les différentes méthodes de mesure géospatiale (et, à titre indicatif secondaire, avec les données déclaratives si elles existent).

- **Entrées** :
  - `domain: String`
- **Sortie** :
  - décomposition complète `Snowline-Surf v1` : `groomed_surface_3d_ha` (part mesurée polygone vs modélisée largeur), `groomed_surface_2d_ha`, `active_terrain_ha` (emprise filtrée pentes MNT $< 55^\circ$), `domain_footprint_km2` ;
  - décomposition complète `Snowline-Lin v1` : `raw_osm_3d_km` vs `raw_osm_2d_km` vs `effective_linear_3d_km` vs `pure_ski_3d_km` (hors catwalks) vs `with_routes_3d_km`, avec chiffrage exact des chevauchements supprimés et des liaisons plates ;
  - comparaison `vertical_amplitude_m` vs `max_continuous_vertical_drop_m` ;
  - section optionnelle `claimed_reference` (si Wikidata ou une source externe dispose de chiffres déclaratifs).

### 2.6. `inspect_hypsometry_and_snowline`
Simule l'impact d'une **limite pluie-neige / altitude d'enneigement** sur un ou plusieurs domaines.

- **Entrées** :
  - `domains: Vec<String>` (1 à 6 domaines)
  - `snowline_elevation_m: f64` (ex. `1800.0` ou `2200.0`)
- **Sortie** : pour chaque domaine, part exacte (`%`, `ha` de surface damée et `km` utiles 3D) des pistes situées au-dessus de `snowline_elevation_m`, dénivelé résiduel utilisable et exposition dominante des pistes survivantes.

### 2.7. `list_sources_status`
Transparence sur l'état de fraîcheur et la couverture du lac de données local.

- **Entrées** : aucune.
- **Sortie** : pour chaque connecteur (`openskidata`, `aws-terrarium-dem`, `open-meteo-era5`, `wikidata`…), date du dernier snapshot, nombre d'entités ingérées, taux de couverture mondial et par pays, licences et attributions.

### 2.8. `build_3d_comparison_link`
Pont direct entre l'assistant IA et le viewer Three.js (`REQ-MCP-03`).

- **Entrées** :
  - `domains: Vec<String>` (1 à 4 domaines)
  - `alignment: Option<VerticalAlignment>` (`absolute_sea_level` | `aligned_base`)
  - `vertical_exaggeration: Option<f32>` (`1.0` à `2.5`, défaut `1.0`)
  - `snowline_elevation_m: Option<f64>`
  - `color_by: Option<String>` (`difficulty` | `slope` | `linear_audit` | `snowmaking`)
  - `terrain_mode: Option<String>` (`alpine_topo` | `aspect` | `hypsometry`)
  - `ensure_packs_exported: bool` (défaut `true` : si un pack 3D est absent du cache local `data/exports/viewer/packs/`, le génère à la volée via `snowline-export` si la politique cache est activée, et retourne son statut)
- **Sortie** : URL deep-link prête à ouvrir dans le viewer Three.js (ex. `http://127.0.0.1:4173/compare-3d?domains=les-3-vallees-fr,zermatt-ch,vail-us&align=absolute&exag=1.0&snowline=2000`) + avertissement automatique si l'un des domaines est un `RegionalPass` > 35 km (avec liste de ses secteurs recommandés) + état de disponibilité de chaque `Domain3DPack`.

---

## 3. Catalogue des Resources MCP (`REQ-MCP-04`)

| URI Resource | MIME Type | Contenu |
| :--- | :--- | :--- |
| `snowline://methodology/standards` | `text/markdown` | Synthèse concise des formules et différences entre standards (`Snowline-Surf v1`, `Snowline-Lin v1`, VTMH, ERA5 brut/ajusté, hypsométrie) utilisable comme contexte par le LLM. |
| `snowline://presets/scoring` | `application/json` | Liste des profils de pondération officiels et des critères disponibles avec leurs bornes et unités. |
| `snowline://sources/status` | `application/json` | État instantané des snapshots de sources et attributions requises. |
| `snowline://domain/{slug}` | `application/json` | Profil canonique complet d'un domaine par son slug. |

---

## 4. Catalogue des Prompts MCP (`REQ-MCP-05`)

- `head-to-head-brief(domain_a, domain_b, skier_profile?)` : génère un guide structuré demandant à l'IA d'appeler `compare_domains`, `audit_metric_discrepancy` et `inspect_hypsometry_and_snowline` puis de rédiger une analyse impartiale chiffrée avec lien 3D.
- `find-my-resort(region, priorities, snowline_risk_m?)` : traduit les préférences en langage naturel d'un skieur en vecteurs de poids `rank_domains` et présente un top 5 argumenté.
- `audit-domain-standards(domain)` : analyse en profondeur la géométrie d'un domaine selon `Snowline-Surf v1` et `Snowline-Lin v1` (dédoublonnage, liaisons plates, couverture polygonale, biais d'altitude ERA5 et écarts éventuels avec des références externes).

---

## 5. Sécurité, Politique d'Écriture & Performance (`REQ-MCP-06`)

- **Politique de stockage claire** :
  - La base canonique `data/canonical/snowline.db` et la couche `data/raw/` sont **strictement en lecture seule** depuis le serveur MCP (aucune ingestion globale ni modification canonique par l'IA).
  - Seule exception contrôlée : `build_3d_comparison_link(ensure_packs_exported: true)` est autorisé à écrire des caches dérivés dans `data/exports/viewer/packs/` et `data/cache/dem/` (désactivable via flag `--strict-read-only`).
- Temps de réponse cible : `< 50 ms` pour `search_domains`, `get_domain_profile`, `compare_domains`, `audit_metric_discrepancy` ; `< 150 ms` pour `rank_domains` sur l'ensemble des ~6 900 domaines alpins mondiaux ; `< 2 s` par pack 3D généré à la volée.
- Conformité stricte aux tests d'intégration MCP (client JSON-RPC réel sur `stdio` validant `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`).
