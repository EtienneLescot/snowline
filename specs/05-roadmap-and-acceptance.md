# 05 — Feuille de Route SDD & Critères d'Acceptation

**Statut** : Validé v1.1 (post-Clarify)  
**Dépendances** : [00-constitution.md](00-constitution.md), [01-data-model-and-standards.md](01-data-model-and-standards.md), [02-sources-and-pipeline.md](02-sources-and-pipeline.md), [03-mcp-ai-interface.md](03-mcp-ai-interface.md), [04-threejs-viewer-and-3d-pack.md](04-threejs-viewer-and-3d-pack.md), [06-functional-screens-and-ux.md](06-functional-screens-and-ux.md)

---

## 1. Stratégie incrémentale

Chaque jalon produit un **livrable exécutable, testable et démontrable**, en validant d'abord les contrats et la vérité terrain sur des **géométries synthétiques** puis sur un **jeu de stations étalons contrastées** (sans jamais limiter le moteur à ce jeu).

### Jeu de domaines étalons de vérification (Benchmarks réels)
Utilisé pour les tests de non-régression, l'étalonnage des standards et les premières maquettes 3D de démonstration :
1. **Les 3 Vallées** (FR) — Méga-domaine relié européen (`LinkedArea`, test hiérarchie sous-stations, dédoublonnage `Snowline-Lin` massif, emprise ~25 km).
2. **Tignes – Val d'Isère** (FR) — Haute altitude + fort dénivelé + glacier + domaine relié binaire.
3. **Chamonix (Vallée / Grands Montets)** (FR) — Test `RegionalPass` multi-secteurs non reliés skis aux pieds + pentes extrêmes + fort dénivelé continu.
4. **La Clusaz** (FR) — Station moyenne montagne alpine (contraste altitude absolue & limite pluie-neige).
5. **La Loge des Gardes** (FR) — Micro-station étalon (~100 m de dénivelé, ~6 pistes : test de lisibilité de l'échelle 1:1 et focus caméra `1`–`4` face aux géants).
6. **Zermatt** (CH/IT) — Très haute altitude (jusqu'à ~3 883 m), test domaine **transfrontalier** (`countries: ["CH", "IT"]`).
7. **St. Anton / Ski Arlberg** (AT) — Grand domaine autrichien à fortes convergences de pistes (test dédoublonnage `Snowline-Lin` et surface `Snowline-Surf`).
8. **Vail** (US) — Convention nord-américaine (*Back Bowls*, double-black), test du standard universel **`Snowline-Surf v1`** (surface damée vs terrain skiable actif) face aux domaines européens.
9. **Whistler Blackcomb** (CA) — Grand dénivelé nord-américain (`> 1 500 m`, test sondage ERA5 3 points bas/milieu/haut).
10. **Niseko United** (JP) — Convention japonaise, cumul neigeux exceptionnel à basse altitude (test contraste altitude vs enneigement ERA5).

---

## 2. Jalons de développement (`M0` → `M5`)

### Jalon `M0` — Socle Workspace Rust, Contrats & Moteur de Standards (`snowline-core`)
**Portée** :
- Initialisation du workspace Cargo (`crates/snowline-core`, `snowline-ingest`, `snowline-normalize`, `snowline-export`, `snowline-mcp`, `snowline-cli`).
- Définition de tous les types canoniques (`REQ-DATA-01..04`) avec dérivation `serde` + `schemars` et export automatique des JSON Schemas dans `schemas/`.
- Implémentation complète et purement déterministe des algorithmes de `specs/01-data-model-and-standards.md` :
  - projection locale ENU WGS84 + réorientation descendante automatique des pistes (`was_reversed_during_norm`) ;
  - longueurs 2D/3D (`REQ-STD-01`) ;
  - standard **`Snowline-Lin v1`** : dédoublonnage segment par segment R-tree + isolation liaisons/catwalks (`REQ-STD-02`) ;
  - standard **`Snowline-Surf v1`** : surface damée 3D développée ($A/\cos\theta$) sans double comptage + terrain skiable actif filtré MNT $< 55^\circ$ (`REQ-STD-03`) ;
  - graphe DAG du plus long dénivelé continu + hypsométrie 200 m + rose des expositions (`REQ-STD-04`) ;
  - pentes fenêtrées 50 m & distribution objective (`REQ-STD-05`) ;
  - VTMH (`REQ-STD-06`) & moteur de scoring pondéré (`REQ-STD-09`).

**Critères d'acceptation `M0`** :
- [ ] `cargo test --workspace` passe à 100 % avec au moins 25 tests unitaires sur cas synthétiques :
  - 2 pistes parallèles à 5 m → longueur `Snowline-Lin` = `1.0×` (tolérance `< 1%`) ;
  - 2 pistes parallèles à 40 m → longueur `Snowline-Lin` = `2.0×` ;
  - 2 pistes en "Y" partageant les 30 % finaux → longueur `Snowline-Lin` = `1.7×` ;
  - invariance par permutation de l'ordre des pistes + réorientation automatique d'une piste numérisée de bas en haut ;
  - 2 corridors croisés à 90° → surface unie `Snowline-Surf` strictement inférieure à la somme des surfaces individuelles, et surface 3D sur pente `45°` = $\sqrt{2} \times$ surface 2D ;
  - masque terrain actif MNT : une falaise synthétique `70°` dans le buffer est exclue ;
  - DAG en chaîne de 3 pistes descendantes → dénivelé continu exact = somme des dénivelés enchaînés ;
  - pente sur rampe synthétique 45° → `slope_mean_deg = 45.0° ± 0.1°` et `L_3D / L_2D = √2 ± 0.001` ;
  - scoring pondéré avec valeur manquante (`NA`) → exclue du dénominateur et `data_completeness_pct < 100%`.
- [ ] `cargo clippy --workspace --all-targets -- -D warnings` sans avertissement.
- [ ] `schemas/canonical-v1.schema.json` et `schemas/domain3dpack-v1.schema.json` générés automatiquement.

---

### Jalon `M1` — Pipeline d'Ingestion Exhaustif Tier 1 (`OpenSkiData` + `Wikidata`) & Entrepôt SQLite
**Portée** :
- Implémentation du trait `SourceConnector` (`REQ-PIPE-02`) avec couche `data/raw/` immuable, manifestes et empreintes `SHA-256`.
- Connecteur **`openskidata`** (`REQ-PIPE-03`) ingérant l'intégralité du dump global (`openskidata.gpkg` ou GeoJSON streaming) : 12 400+ domaines, 234 000+ pistes, 33 000+ remontées.
- Connecteur **`wikidata`** (`REQ-PIPE-06`) enrichissant les chiffres déclarés / sites officiels par jointure `wikidataID`.
- Normaliseur parallèle (`rayon`) calculant tous les standards topographiques & géométriques pour **tous** les domaines alpins mondiaux dans `data/canonical/snowline.db`, avec détection de hiérarchie parent/enfant (`REQ-PIPE-07`).
- Commandes CLI : `snowline ingest`, `snowline normalize`, `snowline compare`, `snowline rank`, `snowline export-catalog`.

**Critères d'acceptation `M1`** :
- [ ] Ingestion + normalisation de l'intégralité des domaines alpins mondiaux OpenSkiData en `< 120 secondes` sur la machine de dev (et `< 5 s` en mode filtre pays).
- [ ] Ré-exécution de `snowline ingest --source openskidata` sur snapshot inchangé = zéro retéléchargement (idempotence prouvée).
- [ ] Les 10 domaines étalons sont tous présents, résolus et leurs métriques (km brut vs Schrahe, altitude min/max/P50, dénivelé continu, nombre de pistes/remontées) sont cohérentes avec les ordres de grandeur connus.
- [ ] Export de `data/exports/viewer/catalog.json` validé contre le JSON Schema.

---

### Jalon `M2` — Relief DEM Réel (`AWS Terrarium`) + Export `Domain3DPack v1` + `snowline serve` + Climatologie Neige (`Open-Meteo ERA5`)
**Portée** :
- Connecteur **`aws-terrarium-dem`** (`REQ-PIPE-04`) avec cache local des tuiles PNG 256×256 et interpolation bilinéaire en projection ENU.
- Exportateur `snowline-export` générant des `Domain3DPack v1` (`manifest.json`, `heightmap.bin` `Uint16`, `vectors.json` avec **drapage 3D anti-flottement** sur le heightmap + `longest_vertical_chain` DAG).
- Commande **`snowline serve`** (`REQ-PIPE-09`) : serveur HTTP local servant l'UI statique et générant à la volée tout `Domain3DPack v1` manquant en `< 2 s`.
- Connecteur **`open-meteo-era5`** (`REQ-PIPE-05`) avec batching, sondage 3 points (bas/milieu/haut) pour les domaines $> 1\,000\,\text{m}$ de dénivelé, cache par cellule géographique, double sortie **brut ERA5 + ajusté P50** (`REQ-STD-07`).

**Critères d'acceptation `M2`** :
- [ ] `snowline export-3d` génère les packs complets pour les 10 domaines étalons, et `snowline serve` génère un domaine mondial inédit à la volée via `GET /api/packs/:slug/manifest.json` en `< 2 s`.
- [ ] Vérification de drapage 3D : 100 % des sommets de pistes dans `vectors.json` respectent $y_{\text{render}} = y_{\text{heightmap}} + 3.0\,\text{m}$ (écart `0.0 m`) et `dem_reconciliation_median_delta_m` est consigné dans `manifest.json`.
- [ ] Taille de chaque pack 3D `< 1 Mo` (gzippé `< 400 Ko`) pour une grille `257×257`.
- [ ] Climatologie ERA5-Land 10 ans peuplée et mise en cache pour les 10 étalons (avec 3 points de sondage vérifiés sur *Whistler Blackcomb* et *Zermatt*), exposant brut ERA5 + `era5_grid_elevation_m` + estimation ajustée P50.

---

### Jalon `M3` — Serveur MCP Natif AI-First (`snowline-mcp`)
**Portée** :
- Implémentation du serveur MCP officiel Rust (`rmcp`) dans `crates/snowline-mcp`, exposé via `snowline mcp --transport stdio|http`.
- Implémentation des 8 Tools (`REQ-MCP-02`), 4 Resources (`REQ-MCP-04`) et 3 Prompts (`REQ-MCP-05`).
- Tests d'intégration protocole MCP de bout en bout (client JSON-RPC sur `stdio`).

**Critères d'acceptation `M3`** :
- [ ] Suite de tests MCP validant `tools/list`, `resources/list`, `prompts/list` et l'appel de chacun des 8 outils sur une base SQLite de test.
- [ ] Chaque réponse JSON d'outil contient les unités, le `method_id`, la certitude (`measured`/`estimated`/`claimed`) et les attributions.
- [ ] Latence `rank_domains` `< 150 ms` sur l'ensemble des domaines alpins mondiaux.
- [ ] Documentation d'intégration prête à l'emploi pour connecter `snowline mcp` à un assistant (Antigravity, Claude Desktop, etc.).

---

### Jalon `M4` — Viewer Three.js v1 : Les 5 Écrans Complets & Table 3D 1:1 (`apps/viewer`)
**Portée** (conforme à `specs/04-threejs-viewer-and-3d-pack.md` et `specs/06-functional-screens-and-ux.md`) :
- Initialisation `apps/viewer/` (Vite + TypeScript strict + Three.js + i18n FR/EN + bascule Métrique/Impérial/Dual + thèmes Sombre Alpin / Papier Topo).
- Composants transverses (`REQ-UX-03`) : `TopNav`, Command Palette `Ctrl+K`, `ComparisonDock` persistant (4 slots couleurs A/B/C/D), `RegionalPassSectorPicker`, détection automatique mode Statique vs `snowline serve`.
- **Écran 1 (`/bible`)** : tableau virtualisé ~6 900 domaines, duo `Snowline-Surf` + `Snowline-Lin`, filtres multi-critères, atelier de pondération 8 curseurs + 5 presets, export CSV.
- **Écran 2 (`/compare-3d`)** : Table à maquettes 3D **1:1** (2–4 domaines côte à côte, règle km, tour d'altitude, bascule *Altitude Absolue* / *Base Alignée* animée, exagération verticale synchronisée `1.0×`–`2.5×`, plan interactif de **limite pluie-neige**, 4 modes pistes, 3 modes terrain, raccourcis focus `1`–`4`, 4 duels pré-configurés).
- **Écran 3 (`/explore/:slug`)** : picking 3D piste/remontée + profil altimétrique 2D synchronisé au marqueur 3D + animation du plus long dénivelé continu (DAG) + courbe hypsométrique interactive + double affichage ERA5.
- **Écran 4 (`/versus`)** : radar 8 axes, barres multi-standards `Snowline-Surf` & `Snowline-Lin`, hypsométrie superposée, pentes objectives, VTMH, ERA5 et bascule 1-clic vers `/compare-3d`.
- **Écran 5 (`/methodology`)** : documentation illustrée des standards, audit technique par domaine (données déclaratives en accordéon secondaire), santé des sources, licences et config MCP.

**Critères d'acceptation `M4`** :
- [ ] `npm run typecheck`, `npm run test` (vérifiant la parité exacte du moteur de scoring TS avec `snowline-core` Rust et la sérialisation URL `REQ-UX-01`) et `npm run build` passent à 100 %.
- [ ] Validation complète des 9 critères fonctionnels `REQ-UX-01..09` dans un navigateur réel (dont duel *Les 3 Vallées* vs *Zermatt* vs *Vail* vs *La Loge des Gardes* en 1:1, test `RegionalPassSectorPicker` sur Chamonix, picking piste + sync profil 2D↔3D, et chargement à la volée via `snowline serve`).
- [ ] Fluidité cible `60 FPS` sur le slider de limite pluie-neige et les changements de coloration.

---

### Jalon `M5` — Enrichissement Tier 2 & Tier 3 (Itératif post-v1)
**Portée** (ordre de priorité) :
1. Enrichissement **OSM Overpass** (`piste:width`, enneigeurs, métadonnées fines de remontées).
2. **MNT nationaux haute résolution** (IGN RGE ALTI 5 m France, SwissALTI3D, USGS 3DEP) en surcharge transparente de Terrarium dans `snowline-export`.
3. **Prévisions neige 16 jours** (Open-Meteo Forecast) superposées à la normale 10 ans.
4. **Plugins de collecte sites stations** (en tout dernier, isolés hors cœur Rust, écrivant dans `data/raw/resort-scrapers/`) pour tarifs forfaits, bulletins d'ouverture temps réel et chiffres marketing officiels actualisés.

---

## 3. Matrice de Traçabilité synthétique

| Groupe d'exigences | Spec source | Jalon principal | Vérification |
| :--- | :--- | :--- | :--- |
| `REQ-CONST-01..07` | `00-constitution.md` | Tous | Revue SDD + tests de non-régression |
| `REQ-DATA-01..04` | `01-data-model-and-standards.md` | `M0` | Schémas JSON générés + tests `serde` |
| `REQ-STD-01..09` | `01-data-model-and-standards.md` | `M0`, `M1`, `M2` | Tests géométriques synthétiques + parité Rust/TS |
| `REQ-PIPE-01..09` | `02-sources-and-pipeline.md` | `M1`, `M2`, `M5` | Tests d'ingestion idempotents, `snowline serve` & benchmarks 10 étalons |
| `REQ-MCP-01..06` | `03-mcp-ai-interface.md` | `M3` | Tests d'intégration JSON-RPC `stdio` |
| `REQ-3D-01..06` | `04-threejs-viewer-and-3d-pack.md` | `M2`, `M4` | Validation pack binaire + drapage + tests visuels navigateur |
| `REQ-UX-01..09` | `06-functional-screens-and-ux.md` | `M4` | Validation E2E des 5 écrans, paniers, unités, URL & cas limites |
