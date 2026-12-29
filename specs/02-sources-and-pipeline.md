# 02 — Catalogue de Sources & Pipeline d'Ingestion Rust

**Statut** : Validé v1.2.1  
**Dépendances** : [00-constitution.md](00-constitution.md), [01-data-model-and-standards.md](01-data-model-and-standards.md)

---

## 1. Philosophie : Exhaustivité incrémentale pilotée par les sources

Snowline ne construit pas une liste manuelle de stations. Son architecture suit un modèle **Lakehouse local à 4 couches** où chaque nouvelle source ajoutée enrichit automatiquement l'ensemble des domaines couverts :

```text
[ Sources Externes ]
  ├── Tier 1 (Mondial, Bulk/API libre, sans clé)
  │     ├── OpenSkiData (OSM + Skimap.org — 12 413 domaines, 234k pistes, 33k remontées)
  │     ├── AWS Open Data Mapzen Terrarium DEM (relief mondial zoom 0..15)
  │     ├── Open-Meteo Archive API (climatologie neige ERA5-Land 10–30 ans)
  │     └── Wikidata SPARQL (chiffres déclarés, métadonnées, sites officiels)
  ├── Tier 2 (Haute précision & enrichissement régional)
  │     ├── OpenStreetMap Overpass / PBF (piste:width, snow_cannons, aerialway tags fins)
  │     ├── MNT Nationaux haute résolution (IGN RGE ALTI, SwissALTI3D, USGS 3DEP)
  │     └── Skimap.org (historique plans, métadonnées)
  └── Tier 3 (Données commerciales & temps réel — EN DERNIER)
        ├── Open-Meteo Forecast 16j & flux neige ouverts
        └── Connecteurs/Scrapers par site de station (tarifs forfaits, ouvertures live)
            │
            ▼ (Connecteurs `snowline-ingest` + cache + rate-limit)
[ Couche 1 : data/raw/<source>/<snapshot>/ ]   (Immuable + manifest.json + SHA-256)
            │
            ▼ (`snowline-normalize` : résolution d'entités + calculs multi-standards)
[ Couche 2 : data/canonical/snowline.db ]      (SQLite spatial + vues analytiques, export Parquet)
            │
            ├──► `snowline-mcp` (Serveur MCP officiel `rmcp` : stdio / Streamable HTTP)
            ├──► `snowline-cli` (Requêtes, audits, exports CSV/JSON/Parquet)
            └──► `snowline-export` ──► [ Couche 3 : data/exports/viewer/ ]
                                              ├── catalog.json (index mondial léger)
                                              ├── metrics/*.json (profils détaillés)
                                              └── packs/<domain_id>/ (Domain3DPack v1)
                                                        │
                                                        ▼
                                       [ apps/viewer (Vite + TS + Three.js) ]
```

---

## 2. Organisation du Workspace Rust (`REQ-PIPE-01`)

| Crate | Responsabilité unique | Dépendances clés |
| :--- | :--- | :--- |
| `snowline-core` | Types canoniques (`SkiDomain`, `SkiRun`, `SkiLift`, `MetricValue`), formules des standards (`REQ-STD-*`), moteur de scoring pondéré, génération JSON Schema | `serde`, `schemars`, `geo`, `rstar`, `chrono`, `thiserror` |
| `snowline-ingest` | Trait `SourceConnector`, téléchargement HTTP résumable avec cache disque, vérification SHA-256, rate-limiting, parsers Tier 1→3 | `reqwest`, `tokio`, `rusqlite`, `serde_json`, `sha2`, `image` |
| `snowline-normalize` | Réconciliation multi-sources (Entity Resolution), hiérarchie Station ↔ Domaine relié, recalcul massif parallèle (`rayon`) des standards Schrahe / Surface / DAG Dénivelé / Hypsométrie / Pentes | `snowline-core`, `rayon`, `rusqlite`, `geo`, `rstar` |
| `snowline-export` | Extraction tuiles DEM Terrarium, construction heightmap quantifié ENU `Uint16`, quantification vecteurs 3D pistes/remontées, génération `catalog.json` et `Domain3DPack v1` | `snowline-core`, `image`, `flate2`, `bytemuck` |
| `snowline-mcp` | Serveur MCP officiel (`rmcp`), exposition des Tools / Resources / Prompts définis dans `specs/03-mcp-ai-interface.md` | `snowline-core`, `rmcp`, `tokio`, `rusqlite` |
| `snowline-cli` | Binaire unifié `snowline` pilotant ingestion, normalisation, export, serveur HTTP local à la volée (`serve`) et serveur MCP | `clap`, `axum`, tous les crates ci-dessus |

---

## 3. Contrat de Connecteur Extensible (`REQ-PIPE-02`)

Toute source de données implémente le trait Rust `SourceConnector` :

```rust
pub struct RawArtifact {
    pub source_id: String,          // ex. "openskidata", "aws-terrarium", "open-meteo-era5"
    pub snapshot_id: String,        // ex. "2026-12-29" ou "z12-2125-1461"
    pub local_path: PathBuf,
    pub source_url: String,
    pub sha256: String,
    pub license: String,
    pub fetched_at: DateTime<Utc>,
    pub metadata: serde_json::Value,
}

#[async_trait]
pub trait SourceConnector: Send + Sync {
    fn id(&self) -> &'static str;
    fn tier(&self) -> SourceTier;          // Tier1Global | Tier2Precision | Tier3Commercial
    fn attribution(&self) -> &'static str;
    async fn check_updates(&self, state: &IngestState) -> Result<UpdatePlan>;
    async fn fetch(&self, plan: &UpdatePlan, raw_dir: &Path) -> Result<Vec<RawArtifact>>;
}
```

**Exigences opérationnelles** :
- **Idempotence** : relancer `snowline ingest --source openskidata` lorsque le `metadata.json` distant n'a pas changé ne retélécharge aucun fichier.
- **Écriture atomique** : téléchargement vers `*.part`, contrôle d'intégrité (`SHA-256` ou validation de format), puis renommage atomique + écriture dans `manifest.json`.
- **Filtrage optionnel de développement** : le connecteur doit toujours supporter le mode **exhaustif mondial** par défaut, mais accepter des filtres CLI (`--country FR,CH`, `--bbox ...`, `--domain-ids ...`) pour accélérer l'itération locale ou les téléchargements DEM/météo à la demande.

---

## 4. Spécification détaillée des Sources Tier 1 (Vérifiées Live)

### 4.1. Source `openskidata` (`REQ-PIPE-03`)

**Endpoints vérifiés le 29/12/2026** (mise à jour quotidienne, format `16.1.0`) :
- Métadonnées & versionnement : `https://tiles.openskimap.org/metadata.json`
- Base spatiale complète SQLite/GeoPackage (recommandé, ~419 Mo, indexée spatialement) :
  `https://tiles.openskimap.org/openskidata.gpkg`
- Exports GeoJSON streaming (alternatifs/complémentaires) :
  - `https://tiles.openskimap.org/geojson/ski_areas.geojson` (~21 Mo — 12 413 domaines)
  - `https://tiles.openskimap.org/geojson/runs.geojson` (~875 Mo — 234 280 pistes avec coordonnées 3D `[lon, lat, z]` et `elevationProfile` à pas ~25 m)
  - `https://tiles.openskimap.org/geojson/lifts.geojson` (~129 Mo — 33 527 remontées avec gares haut/bas, `capacity`, `occupancy`, `detachable`, `bubble`, `heating`, `startDate`, `refFRCAIRN`)
  - `https://tiles.openskimap.org/geojson/spots.geojson` (~118 Mo — 37 555 points d'intérêt)
- **Stratégie d'ingestion** :
  - Privilégier `openskidata.gpkg` (ou `ski_areas.geojson` + streaming NDJSON/chunked des `runs`/`lifts`) afin de limiter l'empreinte mémoire (< 512 Mo RAM en lecture streaming) et permettre des requêtes spatiales immédiates.
  - Ne jamais requêter les tuiles vectorielles de production `tiles.openskimap.org` en mode scraping ; utiliser uniquement les dumps officiels listés sur `https://openskidata.org/`.
- **Licence & Attribution** : OSM (`ODbL`), Skimap.org, Who's On First, Mapterhorn.

### 4.2. Source `aws-terrarium-dem` (`REQ-PIPE-04`)

**Endpoint vérifié** (AWS Open Data, gratuit, sans authentification, couverture mondiale) :
- URL primaire : `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`
- Miroir UE : `https://s3.amazonaws.com/elevation-tiles-prod-eu/terrarium/{z}/{x}/{y}.png`
- **Format** : tuiles PNG 256×256 RGB en projection Web Mercator (`EPSG:3857`), zooms `0..15`.
- **Décodage exact** :
  $$z_{\text{m}} = (R \times 256 + G + \frac{B}{256}) - 32768$$
- **Sélection adaptative du zoom** pour l'export 3D :
  - Domaine compact ($< 6\,\text{km}$) : `z = 13` (~15 m/pixel aux latitudes alpines)
  - Domaine standard ($6\text{–}20\,\text{km}$) : `z = 12` (~27 m/pixel)
  - Méga-domaine ($> 20\,\text{km}$, ex. 3 Vallées, Dolomites) : `z = 11` ou `12` avec ré-échantillonnage bilinéaire sur la grille ENU cible (`257×257` ou `513×513` sommets).
- **Cache disque** : `data/cache/dem/terrarium/{z}/{x}/{y}.png` partagé entre tous les domaines voisins (une tuile n'est téléchargée qu'une seule fois).

### 4.3. Source `open-meteo-era5` (`REQ-PIPE-05`)

**Endpoint vérifié** (gratuit pour usage non commercial, couverture mondiale depuis 1940) :
- `https://archive-api.open-meteo.com/v1/archive`
- Paramètres :
  - `latitude`, `longitude` : centroïde du domaine (et optionnellement point haut / point bas si l'amplitude dépasse 1000 m et couvre plusieurs mailles)
  - `start_date`, `end_date` : 10 derniers hivers complets
  - `daily=snowfall_sum,snow_depth_max,temperature_2m_mean,temperature_2m_min,temperature_2m_max`
  - `timezone=UTC`
- **Stratégie de sondage multi-points** : 1 point (`mid` / centroïde pondéré) pour les domaines d'amplitude $\le 1\,000\,\text{m}$ ; **3 points** (`base` P10, `mid` P50, `summit` P90) pour les domaines $> 1\,000\,\text{m}$ de dénivelé, dédupliqués sur la grille $0.05^\circ$ afin d'économiser les appels API.
- **Rate-limiting & Batching** : l'API Open-Meteo accepte des requêtes multi-coordonnées (listes séparées par virgules) et impose des quotas par minute/jour. Le connecteur doit regrouper par lots de 20–50 coordonnées, respecter un délai adaptatif + backoff exponentiel sur `429`, et mettre en cache par clé de maille arrondie (`0.05°`) pour ne pas requêter deux fois la même cellule ERA5-Land pour des stations adjacentes.

### 4.4. Source `wikidata` (`REQ-PIPE-06`)

**Endpoint** : `https://query.wikidata.org/sparql` (User-Agent explicite conforme à la politique Wikimedia).
- Jointure prioritaire par `wikidataID` fourni directement par OpenSkiData (`ski_areas.geojson`), puis recherche complémentaire par classe `P31/P279* = Q130003` (*ski resort*) + proximité géographique ($< 5\,\text{km}$) + similarité de nom.
- Extraction des propriétés officielles/encyclopédiques pour alimenter `ClaimedMetrics` : site web (`P856`), altitudes déclarées (`P2044` + qualificateurs), pays/région, date d'ouverture (`P571`), image libre Wikimedia (`P18`), liens Wikipedia (FR/EN).

---

## 5. Sources Tier 2 & Tier 3 (Extensibilité planifiée)

| Tier | Source | Apport spécifique | Phase |
| :--- | :--- | :--- | :--- |
| **Tier 2** | **OSM Overpass / extraits PBF** | Tags non synthétisés dans OpenSkiData (`piste:width`, `man_made=snow_cannon`, dates de rénovation remontées) | Post-MVP |
| **Tier 2** | **MNT Nationaux (IGN RGE ALTI 1m/5m, SwissALTI3D, USGS 3DEP)** | Maillages 3D ultra-haute définition pour les massifs européens et nord-américains | Post-MVP |
| **Tier 2** | **Registre Schrahe / Données certifiées publiques** | Référentiel de comparaison des longueurs certifiées FIANET/OITAF | Post-MVP |
| **Tier 3** | **Open-Meteo Forecast 16j** | Conditions neige prévisionnelles superposables à la climatologie 10 ans | V2 |
| **Tier 3** | **Collecteurs sites stations (plugins externes)** | Tarifs forfaits jour/semaine, bulletins d'ouverture temps réel, km marketing officiels actualisés. Écrivent dans `data/raw/resort-scrapers/<slug>.json` selon un contrat JSON unique pour rester isolés du cœur Rust. | En dernier |

---

## 6. Résolution d'Entités & Hiérarchie des Domaines (`REQ-PIPE-07`)

Un problème classique des comparatifs ski est le mélange entre **stations individuelles** et **grands domaines reliés** (ex. comparer *Val Thorens* seul à *Paradiski* complet, ou double-compter une piste).

**Règles du normaliseur (`snowline-normalize`)** :
1. **Identifiant canonique** : issu du `id` OpenSkiData pour les domaines présents dans OpenSkiData ; si fusion multi-sources, table de correspondance `domain_external_ids(domain_id, source, external_id)`.
2. **Détection automatique de la hiérarchie à 3 niveaux (`SubResort ⊂ LinkedArea ⊂ RegionalPass`)** :
   - Deux domaines $A$ et $B$ sont liés `B ⊂ A` si plus de `85 %` des pistes de $B$ sont également rattachées à $A$ et que `count(runs(A)) > 1.3 * count(runs(B))`.
   - **Distinction `LinkedArea` vs `RegionalPass`** : on calcule les composantes connexes du graphe combiné `(pistes + remontées)` de $A$ (seuil de connexion piétonne `250 m`) ainsi que son emprise maximale `span_max_m`. Lorsque $A$ possède des sous-secteurs (`has_children`), il est classé **`LinkedArea`** si `span_max_m <= 40 000 m && (main_connected_component_share >= 0.40 || span_max_m <= 25 000 m)` (permettant aux grands massifs compacts reliés par pistes/remontées ou navettes village comme *Les Portes du Soleil* `23,5 km`, *Évasion Mont-Blanc* `16,2 km` ou *4-Berge-Skischaukel Schladming* `15,3 km` de rester classés `LinkedArea` malgré les coupures OSM locales) ; il est classé **`RegionalPass`** pour les vastes forfaits multi-vallées `> 40 km` (ex. *Dolomiti Superski* `83,9 km`, *Ski Amadé* `73,1 km`) ou les forfaits disjoints `25–40 km` ayant `< 40 %` de part dans la composante connexe principale.
   - **Éligibilité 3D mono-bloc (`is_single_block_3d_eligible`)** : critère **purement spatial** `span_max_m <= 40 000 m` (`MAX_SINGLE_BLOCK_3D_SPAN_M = 40_000.0`) afin qu'aucun massif compact ne soit artificiellement bloqué en vue 3D mono-bloc ; seuls les domaines dépassant `40 km` portent `is_single_block_3d_eligible = false` et déclenchent automatiquement `RegionalPassSectorPicker` pour sélectionner leurs secteurs constitutifs en multi-maquettes.
   - Chaque domaine conserve ses propres métriques calculées sur **ses** pistes, et les classements proposent un filtre explicite `scope: linked_and_standalone (défaut) | subresorts_only | regional_passes | all` pour éviter tout double-comptage dans les classements.
3. **Filtrage Qualité / Activité** :
   - Un domaine est classé **alpin comparable** (`is_alpine_comparable = true`) s'il est `operating`, contient l'activité `downhill`, possède au moins 1 piste alpine et 1 remontée (ou `effective_linear_3d_m >= 500 m`). Les 5 870 domaines purement nordiques restent stockés dans la base mais isolés des classements alpins.

---

## 7. Interface CLI unifiée (`snowline-cli`, `REQ-PIPE-08`)

```bash
# Ingestion incrémentale par source
snowline ingest --source openskidata
snowline ingest --source wikidata --country FR,CH,IT,AT,US,CA,JP
snowline ingest --source open-meteo-era5 --min-runs 5
snowline ingest --source dem --domains les-3-vallees,zermatt,vail

# Normalisation & calcul de tous les standards
snowline normalize --all
snowline normalize --country FR

# Export viewer-agnostique (catalogue + packs 3D)
snowline export-catalog --out data/exports/viewer/catalog.json
snowline export-3d --domains les-3-vallees,zermatt,vail,la-clusaz --out data/exports/viewer/packs

# Inspection & comparaison rapide en terminal
snowline compare les-3-vallees zermatt vail --format table
snowline rank --preset snow_sure --country FR --limit 20

# Serveur local hybride (sert le viewer + génère tout Domain3DPack manquant à la volée < 2 s)
snowline serve --bind 127.0.0.1:4173 --auto-export-3d

# Serveur MCP AI-First
snowline mcp --transport stdio
snowline mcp --transport http --bind 127.0.0.1:8787
```

### Mode Hybride : Statique vs `snowline serve` (`REQ-PIPE-09`)
- **Mode Statique** : `snowline export-catalog` + `snowline export-3d` génèrent des fichiers plats hébergeables sans serveur (GitHub Pages / Cloudflare Pages / local).
- **Mode Local à la volée (`snowline serve`)** : expose l'UI statique ainsi que :
  - `GET /api/health` (signale au viewer que la génération 3D à la volée est active) ;
  - `GET /api/catalog` ;
  - `GET /api/packs/:slug/manifest.json`, `/heightmap.bin`, `/vectors.json` : si le pack existe déjà dans `data/exports/viewer/packs/:slug/`, il est servi immédiatement ; sinon, le serveur télécharge les tuiles Terrarium manquantes en cache, construit le `Domain3DPack v1` en `< 2 s` (verrou par slug pour éviter les calculs concurrents), le persiste sur disque puis le sert.
