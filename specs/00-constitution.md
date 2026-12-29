# 00 — Constitution SDD & Principes Architecturaux

**Statut** : Validé v1.1 (post-Clarify)  
**Portée** : Ensemble du projet `snowline`

---

## 1. Mission du projet

**Snowline** est une plateforme **data-first**, **viewer-agnostic** et **AI-first** dédiée à l'inventaire exhaustif, la normalisation scientifique et la comparaison objective des domaines skiables du monde entier.

Son ambition est double :
1. **Établir des standards ouverts, universels et reproductibles** pour comparer équitablement tous les domaines skiables (Europe, Amérique du Nord, Japon, hémisphère Sud) : notre standard surfacique universel **`Snowline-Surf v1`** (surface damée normalisée + terrain skiable actif contraint par pentes MNT), notre standard linéaire utile 3D **`Snowline-Lin v1`** (longueur 3D dédoublonnée hors doubles-comptages), le dénivelé continu skiable, l'hypsométrie, les pentes réelles, la puissance des remontées (VTMH) et la climatologie neige historique — sans jamais dépendre des déclarations commerciales/marketing.
2. **Rendre les échelles tangibles** grâce à un explorateur 3D Three.js où les domaines sont comparés côte à côte comme des maquettes topographiques à **échelle métrique commune 1:1**, ainsi qu'à un **serveur MCP natif** permettant aux assistants IA d'interroger, classer et comparer la base avec la même rigueur.

---

## 2. Principes fondateurs (Invariants)

### `REQ-CONST-01` — Data-First & Exhaustivité pilotée par les sources
- Le périmètre de stations est déterminé par la couverture des **connecteurs de sources** intégrés, jamais par une liste codée en dur dans le moteur.
- L'ajout d'une nouvelle source de données (API publique, jeu Open Data, MNT national, puis en dernier ressort scraper spécifique) s'effectue via un connecteur normalisé sans modifier le modèle canonique ni les clients.
- Les sous-ensembles (ex. "Top 15 étalons de démonstration") ne sont que des **vues / filtres d'export**, jamais une limite du pipeline.

### `REQ-CONST-02` — Standards scientifiques ouverts & Transparence méthodologique
- Snowline place au premier plan ses **standards recalculés ouverts** (`Snowline-Surf v1` surfacique et `Snowline-Lin v1` linéaire utile 3D), reproductibles sur n'importe quel domaine mondial à partir de la géométrie et du relief.
- Les chiffres commerciaux/déclarés externes n'ont **aucun rôle de référence** : ils peuvent être archivés en métadonnée annexe (vue Audit/Méthodologie uniquement) lorsqu'une source publique les mentionne, sans jamais polluer les classements ni les vues principales.
- Pour chaque métrique, Snowline expose systématiquement :
  - le standard de calcul (`method_id`, `algorithm_version`) ;
  - le **niveau de certitude** (`measured` | `estimated` | `claimed`) et les limites connues (ex. résolution 11 km d'ERA5-Land, absence d'enneigement artificiel dans la réanalyse météo).

### `REQ-CONST-03` — Architecture Viewer-Agnostic
- Le cœur métier (`snowline-core`, `snowline-normalize`, entrepôt canonique) ne connaît ni Three.js, ni DOM, ni WebGL.
- Le viewer Three.js, le serveur MCP, le CLI et tout futur client (QGIS, notebooks, app mobile, export PDF) consomment les mêmes contrats versionnés (`schemas/*.json` et `Domain3DPack v1`).

### `REQ-CONST-04` — AI-First natif (MCP)
- L'accès par agent IA via **Model Context Protocol (MCP)** est un citoyen de première classe au même titre que l'interface visuelle Three.js.
- Le serveur MCP est compilé dans le même workspace Rust (`rmcp`) et partage directement `snowline-core` (zéro divergence de formule entre l'IA et le viewer).
- Toute réponse MCP est structurée, déterministe, sourcée et cite explicitement le standard utilisé pour éviter toute confusion d'unités ou d'interprétation.

### `REQ-CONST-05` — Intégrité d'échelle 1:1 en 3D
- En mode comparaison 3D, tous les domaines affichés simultanément partagent rigoureusement la même unité métrique horizontale ($X, Z$) et verticale ($Y$).
- Toute exagération verticale (ex. `1.5×`) est un paramètre global synchronisé sur tous les domaines et affiché en permanence dans l'interface.
- L'utilisateur peut basculer instantanément entre deux référentiels verticaux :
  - **Altitude absolue** ($Y = z_{\text{mer}}$) : montre immédiatement quels domaines évoluent en haute altitude (glaciers/3000m+) vs moyenne montagne.
  - **Base alignée** ($Y = z - z_{\min}$) : isole visuellement l'amplitude du dénivelé pur.

### `REQ-CONST-06` — Reproductibilité, Immutabilité & Provenance
- Couche `data/raw/` immuable : chaque ingestion enregistre l'artefact brut, son empreinte `SHA-256`, son URL/requête, sa date UTC et sa licence.
- À entrée `raw/` identique et version d'algorithme identique, le pipeline `normalize` produit exactement le même entrepôt canonique et les mêmes métriques (déterminisme complet).

### `REQ-CONST-07` — Respect des licences, quotas & éthique Open Data
- Chaque export (viewer web, réponse MCP, CSV/JSON) porte les mentions d'attribution requises :
  - OpenStreetMap contributors (`ODbL 1.0`)
  - OpenSkiData / OpenSkiMap / Skimap.org
  - Mapterhorn & AWS Open Data Terrain Tiles (Mapzen / Joerd / Copernicus / SRTM / USGS / IGN…)
  - Open-Meteo / ECMWF ERA5-Land (`CC BY 4.0`)
  - Wikidata (`CC0`)
- Toutes les requêtes externes passent par un cache disque persistant avec limitation de débit (rate limiting) respectueuse des serveurs publics.

---

## 3. Choix technologiques verrouillés

| Couche | Technologie | Justification |
| :--- | :--- | :--- |
| **Cœur Data, SIG, Normaliseur, Export 3D, CLI** | **Rust** (Cargo workspace, édition 2024) | Traitement parallèle massif (234k+ pistes, 12k+ domaines, milliers de tuiles DEM PNG), typage strict SDD, `serde` + `schemars` pour contrats JSON Schema, compilable en WASM au besoin, binaire unique sans runtime externe. |
| **Entrepôt canonique local** | **SQLite** (avec géométries WKB/GeoJSON + tables indexées, extensible vers Parquet/DuckDB) | Zéro infrastructure serveur, embarqué nativement dans le binaire Rust (`rusqlite`), lecture ultra-rapide pour le serveur MCP et l'exportateur 3D, compatible nativement avec le GeoPackage OpenSkiData. |
| **Serveur MCP** | **`rmcp`** (SDK officiel Rust Tier-1) | Intégration native avec `snowline-core`, transports `stdio` et `Streamable HTTP`, génération automatique des schémas d'outils. |
| **Viewer 3D & Bible Web** | **Vite + TypeScript + Three.js** | Modulaire, typage strict aligné sur `schemas/`, déploiement statique sans backend obligatoire, performances WebGL optimales pour maquettes multi-domaines. |

---

## 4. Gouvernance SDD (Spec-Driven Development)

1. **Identifiants d'exigences** : chaque exigence normative porte un ID unique (`REQ-CONST-*`, `REQ-DATA-*`, `REQ-STD-*`, `REQ-PIPE-*`, `REQ-MCP-*`, `REQ-3D-*`, `REQ-UX-*`).
2. **Traceabilité ascendante** : chaque test unitaire ou d'intégration cite l'ID `REQ-*` qu'il vérifie.
3. **Évolution contrôlée** : une modification de contrat (schéma canonique, algorithme de mesure, format `Domain3DPack`, signature d'outil MCP) incrémente la version sémantique du schéma concerné (`schema_version`) et met à jour la spec avant le code.
4. **Validation par jalon** : un jalon (`M0` à `M5`, cf. `specs/05-roadmap-and-acceptance.md`) n'est déclaré terminé que lorsque tous ses critères d'acceptation automatisés passent au vert.
