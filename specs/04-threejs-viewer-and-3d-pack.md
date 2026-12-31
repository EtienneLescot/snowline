# 04 — Format `Domain3DPack v1` & Viewer Three.js 1:1

**Statut** : Validé v1.4  
**Version du contrat 3D** : `domain3dpack-v1` (extensions additives v1.2 `origin_lat`/`origin_lon`, v1.3 `buildings.json` optionnel + distribution R2, v1.4 strates altimétriques gravées sur socle, repère de sommet skiable & altimètre synchronisé au survol)  
**Dépendances** : [00-constitution.md](00-constitution.md), [01-data-model-and-standards.md](01-data-model-and-standards.md), [06-functional-screens-and-ux.md](06-functional-screens-and-ux.md), [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md)

---

## 1. Séparation stricte Data / Rendu & Mode Hybride (`REQ-3D-01`)

Le viewer `apps/viewer/` (Vite + TypeScript + Three.js) est un **client découplé** qui consomme uniquement les contrats `catalog.json`, `presets.json` et `Domain3DPack v1`. Il fonctionne de manière identique dans deux modes transparents :
1. **Mode Statique / Edge Cloudflare Workers + R2** (déploiement web public) : charge `catalog.json`, `presets.json`, `sources.json` depuis les Static Assets et les packs pré-exportés `packs/<slug>/` depuis le bucket Cloudflare R2 **`snowline-packs`** via le Worker (`REQ-R2-01`).
2. **Mode Local `snowline serve`** : détecté automatiquement via `GET /api/health` ; lorsqu'un utilisateur ouvre en 3D n'importe lequel des ~6 900 domaines mondiaux non encore mis en cache, le serveur Rust génère son `Domain3DPack v1` **à la volée en `< 2 s`** et le renvoie au viewer.

```text
data/exports/viewer/
├── catalog.json                     # Index mondial compact (tous les domaines alpins comparables + métriques clés)
├── presets.json                     # Profils de pondération synchronisés avec snowline-core
├── sources.json                     # État de fraîcheur et licences des connecteurs Tier 1
└── packs/
    └── <domain_slug>/
        ├── manifest.json            # Métadonnées ENU, bornes métriques, stats complètes, attributions
        ├── heightmap.bin            # Grille d'élévation Uint16 quantifiée (little-endian, optionnellement gzip)
        ├── vectors.json             # Pistes & remontées en coordonnées métriques locales (x_m, y_m, z_m)
        └── buildings.json           # [Optionnel v1.3] Empreintes 3D pré-calculées des villages (BuildingFootprint3D[])
```

> **Pourquoi ce format ?** Aucune dépendance à un serveur de tuiles externe ni à un backend obligatoire lors de la consultation : un pack complet d'un méga-domaine comme Les 3 Vallées pèse **< 600 Ko** compressé (grille `257×257` `Uint16` = 132 Ko brut, ~55 Ko gzip + pistes/remontées simplifiées), permettant un chargement quasi instantané de 4 domaines simultanés à 60 FPS.

---

## 2. Spécification du contrat `Domain3DPack v1` (`REQ-3D-02`)

### 2.1. Repère métrique local ENU
Chaque domaine est exporté dans son propre repère **East-North-Up (ENU) en mètres**, centré sur le centre de sa bounding box (avec marge topographique configurable de `+15 %` ou min `500 m` autour des pistes pour montrer le relief encaissant) :
- `X` : Est (mètres, centré en `0`, s'étendant de `-width_m / 2` à `+width_m / 2`).
- `Z` : Sud (`-North` selon la convention main droite de Three.js, centré en `0`, de `-depth_m / 2` à `+depth_m / 2`).
- `Y` : Altitude absolue au-dessus du niveau de la mer en **mètres** (`elev_m`).

### 2.2. `manifest.json`
```json
{
  "schema_version": "domain3dpack-v1",
  "domain_id": "osd:...",
  "slug": "les-3-vallees-fr",
  "name": "Les 3 Vallées",
  "primary_country_iso2": "FR",
  "countries": ["FR"],
  "origin_lat": 45.324812,
  "origin_lon": 6.578421,
  "bounds_m": {
    "width_x_m": 24800.0,
    "depth_z_m": 21400.0,
    "terrain_min_y_m": 1050.0,
    "terrain_max_y_m": 3560.0,
    "skiable_min_y_m": 1300.0,
    "skiable_max_y_m": 3230.0
  },
  "recommended_bearing_deg": 185.0,
  "heightmap": {
    "file": "heightmap.bin",
    "grid_x": 257,
    "grid_z": 257,
    "encoding": "uint16_le",
    "min_elev_m": 1050.0,
    "max_elev_m": 3560.0,
    "dem_source": "aws-terrarium:z12"
  },
  "metrics": { "...": "ComputedMetrics + ClaimedMetrics + SnowClimatology" },
  "attributions": ["© OpenStreetMap contributors (ODbL)", "OpenSkiData / Skimap.org", "AWS Open Data Terrarium DEM", "Open-Meteo ERA5-Land"]
}
```

> **Extension géoréférencement v1.2 (`REQ-GEO-00`)** : `origin_lat` et `origin_lon` (additifs et rétrocompatibles via `#[serde(default)]`) consignent l'origine WGS84 exacte du repère ENU centré `centered_proj` (et `centroid_lat`/`centroid_lon` sont ajoutés en parallèle à `CatalogEntry`). Le contrat mathématique partagé WGS84 ↔ ENU (précision `< 0.5 m` sur 40 km, seuil mono-bloc `MAX_SINGLE_BLOCK_3D_SPAN_M = 40_000 m`) est normé dans [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md).

### 2.3. Décodage du `heightmap.bin`
Pour chaque échantillon `u16` ($v \in [0, 65535]$), l'altitude réelle en mètres est :
$$y_{\text{m}} = y_{\min} + \frac{v}{65535} \cdot (y_{\max} - y_{\min})$$
La précision verticale sur un massif de 3 000 m d'amplitude est de **4,6 cm** (`3000 / 65535`), très largement supérieure à la précision du DEM.

### 2.4. `vectors.json` & Règle de drapage 3D
- **Règle anti-flottement / anti-enfouissement** : lors de l'export `Domain3DPack v1`, chaque sommet $(x, z)$ des pistes et remontées est **drapé sur l'élévation bilinéaire exacte du `heightmap.bin`** :
  - Pistes : $y_{\text{render}} = y_{\text{heightmap}}(x, z) + 3.0\,\text{m}$ (offset anti Z-fighting constant) ;
  - Remontées : $y_{\text{render}} = y_{\text{heightmap}}(x, z) + h_{\text{cable}}$ (`+4 m` aux gares d'extrémité, `+12 m` en ligne courante pour figurer le câble aérien).
  - L'écart médian entre l'altitude source OpenSkiData (Mapterhorn) et Terrarium est enregistré dans `manifest.json` (`dem_reconciliation_median_delta_m`) ; si cet écart dépasse `25 m`, un indicateur discret est affiché dans l'inspecteur technique.
- **Pistes (`runs[]`)** : `id`, `name`, `ref_code`, `difficulty_raw`, `difficulty_normalized`, `grooming`, `snowmaking`, `is_catwalk_suspect`, `overlap_factor`, `length_3d_m`, `effective_length_3d_m`, `vertical_drop_m`, `slope_mean_deg`, `slope_p90_deg`, `slope_max_50m_deg`, `aspect_deg`, et `points: [x0, y0, z0, x1, y1, z1, ...]` (tableau plat de flottants en mètres ENU).
- **Remontées (`lifts[]`)** : `id`, `name`, `lift_type`, `detachable`, `capacity_pph`, `vertical_rise_m`, `length_3d_m`, `points: [x0, y0, z0, ...]`.
- **Chemin DAG du plus long dénivelé continu (`longest_vertical_chain`)** : tableau ordonné d'IDs de pistes + séquence de points ENU permettant une surbrillance animée instantanée en 3D !

### 2.5. `buildings.json` (Asset optionnel pré-calculé, v1.3)
Pour supprimer la latence et les erreurs de quota Overpass API sur les stations phares et les déploiements publics, un `Domain3DPack v1` peut embarquer un 4ᵉ fichier optionnel `packs/<slug>/buildings.json` (`Content-Type: application/json`) :
- **Format** : tableau JSON de `BuildingFootprint3D[]` (jusqu'à `2 500` empreintes simplifiées et orientées CCW en coordonnées métriques ENU locales `(xM, zM)`, hauteur inférée `heightM`, style de toit `roofStyle: "pitched" | "flat"`, `buildingType`, `areaSqM`, `hash`), strictement conforme à `REQ-BLD-02..03` et `REQ-BLD-05` ([07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md)).
- **Statut optionnel & absence propre** : l'absence de `buildings.json` ne rend jamais un pack invalide ; le Worker Cloudflare et `snowline serve` (`GET /packs/<slug>/buildings.json` et `GET /api/packs/<slug>/buildings.json`) renvoient proprement **`404 Not Found`** en JSON (sans jamais déclencher de reconstruction DEM côté serveur ni de fallback HTML SPA), permettant au viewer de basculer de façon transparente sur la requête Overpass par clusters villages.
- **Pré-génération hors ligne** : script dédié `apps/viewer/scripts/bake-buildings.mjs` interrogeant Overpass par clusters serrés (`<= 6` zones de `1,2 km × 1,2 km` autour des gares de remontées et bas de pistes) avec repli multi-miroirs.

---

## 3. Garantie d'Échelle Commune 1:1 (`REQ-3D-03`)

C'est la signature visuelle de Snowline : **fini les plans des pistes déformés qui font paraître une petite station aussi vaste qu'un géant alpin.**

- Constante globale unique dans toute la scène Three.js :
  $$\text{WORLD\_SCALE} = \frac{1}{100} \quad (1\text{ unité Three.js} = 100\text{ mètres réels})$$
- Un massif de `20 km × 18 km` mesure exactement `200 × 180` unités ; un massif de `3 km × 2.5 km` posé à côté mesure exactement `30 × 25` unités.
- **Exagération verticale synchronisée (`exag`)** : curseur global `[1.0× .. 2.5×]` (défaut **`1.0×` — relief 100 % réel sans déformation**). Appliqué identiquement à tous les terrains, pistes, remontées et graduations verticales.
- **Bascule de référentiel vertical (2 modes)** :
  1. **Altitude Absolue (Niveau de la mer)** : chaque maquette repose sur un socle architectural dont la hauteur traduit son altitude réelle ; le plan de référence de la table correspond à une altitude commune (ex. `0 m` ou plancher dynamique `min(terrain_min_y) - 200 m`). On voit d'un seul coup d'œil que *Zermatt* (1620–3883 m) flotte nettement au-dessus de *La Clusaz* (1100–2477 m).
  2. **Base Alignée (Dénivelé Pur)** : le bas du domaine skiable (`skiable_min_y_m`) de chaque maquette est ramené sur le même plan $Y = 0$ pour comparer visuellement l'amplitude verticale pure.
- **Repères métriques permanents dans la scène 3D** :
  - Grille horizontale au sol graduée tous les **1 km** (sous-grille 500 m) avec barre d'échelle dynamique ;
  - Tour / règle d'altitude verticale graduée tous les **500 m** (1000 m, 1500 m, 2000 m, 2500 m, 3000 m, 3500 m, 4000 m) visible en regard des maquettes.

---

## 4. Architecture des 5 Écrans (`REQ-3D-04`)

L'application s'articule autour de **5 écrans complets** reliés par un panier de comparaison persistant (`ComparisonDock`, 1 à 12 domaines) et une barre globale (recherche `Ctrl+K`, standard de taille actif, unités Métrique/Impérial/Dual, langue FR/EN, thème sombre/clair).

> **Référence normative détaillée** : le layout exact, les wireframes, chaque contrôle, les états limites (écarts d'échelle extrêmes, domaines / forfaits régionaux > 40 km, mode statique sans pack, données `NA`), les raccourcis clavier et les critères d'acceptation UX sont entièrement spécifiés dans **[06-functional-screens-and-ux.md](06-functional-screens-and-ux.md)**.

Résumé des 5 écrans :
1. **`/bible` — Bible Mondiale & Classement Pondéré** : tableau exhaustif filtrable/triable sur `catalog.json`, duo vedette `Snowline-Surf v1` + `Snowline-Lin v1`, tiroir de pondération temps réel à 8 curseurs + presets.
2. **`/compare-3d` — Table Comparative 3D 1:1** : 2 à 12 maquettes topographiques côte à côte (ou grille multi-rangées 1:1 au-delà de 4) à échelle réelle, règle km, tour d'altitude, bascule *Altitude Absolue* / *Base Alignée*, exagération verticale synchronisée (`1.0×`–`2.5×`), plan interactif de **limite pluie-neige**, 4 modes de coloration pistes + 3 modes terrain, raccourcis focus caméra `1`–`9`.
3. **`/explore/:slug` — Exploration Solo 3D & Inspecteur** : navigation complète d'un massif, sélection/picking piste & remontée, profil altimétrique 2D synchronisé au curseur 3D, mise en évidence du **plus long dénivelé continu (DAG)**, courbe hypsométrique et rose des expositions.
4. **`/versus` — Face-à-Face Analytique** : duel structuré 2–4 domaines, radar multi-critères, comparaison multi-standards (`Snowline-Surf` damé/actif, `Snowline-Lin` décomposé, hypsométrie superposée, climatologie neige ERA5 brut + ajusté P50), passage en 1 clic vers `/compare-3d`.
5. **`/methodology` — Standards, Méthodologie & État des Sources** : documentation interactive de `Snowline-Surf v1` et `Snowline-Lin v1`, audit détaillé d'un domaine (incluant données déclaratives annexes si disponibles), fraîcheur des sources, couverture mondiale et licences/attributions.

---

## 5. Direction Artistique & Ergonomie (`REQ-3D-05`)

- **Identité visuelle** : *"Atelier de Cartographie Alpine Contemporaine"* — inspiré des reliefs suisses Swisstopo et des maquettes topographiques de musée.
  - Fond studio sobre (sombre ardoise profond `#0d1219` par défaut + option mode papier cartographique clair `#f4f3ee`), faisant ressortir les courbes de niveau, la neige et le codage couleur des pistes.
  - Socle biseauté propre sous chaque bloc terrain (jupes latérales fermées jusqu'à la base de la maquette, donnant un vrai rendu "bloc sculpté" plutôt qu'une nappe flottante).
  - Typographie géométrique ultra-lisible pour les chiffres (`tabular-nums` systématique sur toutes les cotes, altitudes, pourcentages et ratios).
- **Deep-linking URL** : tout état de comparaison (`mode`, `domains`, `align`, `exag`, `snowline`, `colorBy`, `weights`, ainsi que les paramètres v1.2 `mood`, `buildings`, `live`, `liveDate`) est sérialisé dans les query params afin que le serveur MCP ou un utilisateur puisse partager une vue exacte.
- **Extensions immersives v1.2** : les textures procédurales GLSL (neige FBM, roche `> 36°–40°`, ceinture forestière) et 5 ambiances atmosphériques (`REQ-MOOD-01..03`), les bâtiments 3D villages en 1 *draw call* (`REQ-BLD-01..04`), la balise géocodée adresse/hôtel (`REQ-GEO-01..04`) et les particules météo 3D neige/pluie par maquette (`REQ-LIVE-01..05`) sont spécifiés dans [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md).

---

## 6. Exigences de Performance & Qualité WebGL (`REQ-3D-06`)

- **Fluidité** : `>= 60 FPS` avec 4 domaines complets (dont au moins un méga-domaine > 300 pistes) sur GPU intégré moderne.
- **Optimisations obligatoires** :
  - Regroupement des géométries de pistes par couleur/matériau (`BufferGeometry` fusionnée ou `LineSegments` / rubans instanciés) pour limiter les *draw calls* à `< 30` par domaine ;
  - Courbes de niveau et ligne de neige calculées **en shader fragment** (anti-aliasing `fwidth`), zéro surcoût géométrique ;
  - Libération propre (`dispose()`) de toutes les géométries, textures et matériaux lors du changement de domaines comparés (zéro fuite mémoire WebGL).
- **Mode dégradé sans pack 3D** : si un domaine du catalogue mondial n'a pas encore son `Domain3DPack` généré localement, il reste pleinement consultable et comparable dans la **Bible / Classement / Face-à-Face 2D**, avec une indication claire de la commande `snowline export-3d --domains <slug>` pour générer sa maquette 3D.

---

## 7. Distribution Edge Cloudflare Workers & Stockage R2 (`REQ-R2-01`)

Afin de pré-déployer des centaines puis des milliers de `Domain3DPack v1` mondiaux (`--min-runs 50` → 564+ grands domaines skiables, jusqu'à `--all`) sans dépasser les limites ni alourdir le déploiement des Static Assets Cloudflare, les packs 3D sont découplés du bundle applicatif et stockés dans **Cloudflare R2** :

1. **Bucket R2 dédié** :
   - Nom du bucket : **`snowline-packs`** (région `WEUR`), lié au Worker sous le binding **`PACKS`**.
   - Convention de clés d'objet : `packs/<slug>/<file>` où `<file>` ∈ `{manifest.json, heightmap.bin, vectors.json, buildings.json}`.
2. **Passerelle Worker (`apps/viewer/src/worker.ts`)** :
   - Configuration Wrangler (`apps/viewer/wrangler.jsonc`) : `main: "src/worker.ts"`, binding `r2_buckets: [{ binding: "PACKS", bucket_name: "snowline-packs" }]`, et `assets: { directory: "./dist-deploy", binding: "ASSETS", not_found_handling: "single-page-application", run_worker_first: ["/packs/*"] }`.
   - Intercepte `GET` et `HEAD` sur `/packs/{slug}/{file}` :
     - Valide strictement `slug` (aucun caractère de traversée) et la liste blanche des 4 fichiers autorisés (`manifest.json`, `heightmap.bin`, `vectors.json`, `buildings.json`).
     - Lit l'objet depuis `env.PACKS.get("packs/" + slug + "/" + file)` (ou `head(...)` sur `HEAD`), exploite le cache edge Cloudflare (`caches.default`) et renvoie :
       - `Content-Type` exact : `application/json; charset=utf-8` (fichiers `.json`) ou `application/octet-stream` (`heightmap.bin`) ;
       - `Cache-Control: public, max-age=86400` ;
       - `ETag` (avec support `If-None-Match` → `304 Not Modified`) ;
       - `Access-Control-Allow-Origin: *`.
     - Si l'objet est absent dans R2, retourne **impérativement un `404 Not Found` JSON** (`{"error":"pack_not_found"}`) — **jamais** le fallback SPA `index.html` — garantissant une détection fiable des packs ou `buildings.json` absents côté client.
   - Toute route hors `/packs/*` délègue directement à `env.ASSETS.fetch(request)`.
3. **Déploiement statique ultra-léger & synchronisation R2** :
   - `apps/viewer/scripts/stage-deploy.mjs` copie uniquement `apps/viewer/dist/` + `catalog.json`, `presets.json`, `sources.json` dans `dist-deploy/` (sans `packs/`), maintenant `wrangler deploy` à ~10 fichiers (~3 s).
   - `apps/viewer/scripts/upload-r2.mjs` synchronise de façon incrémentale et parallèle `data/exports/viewer/packs/<slug>/*` vers le bucket R2 `snowline-packs` (avec suivi d'état local par empreinte taille/mtime pour ignorer les objets déjà synchronisés).
4. **Export massif parallèle CLI (`snowline export-3d`)** :
   - Supporte `--all` (tous les domaines `is_single_block_3d_eligible`), `--min-runs <N>` (ex. `50`), `--concurrency <N>` (défaut `12`, sémaphore Tokio parallèle sur les tuiles DEM AWS Terrarium) et `--skip-existing` (défaut `true`, ignore les packs déjà dotés d'un `manifest.json` valide avec `origin_lat` non nul ; outrepassable via `--force`).

---

## 8. Lecture Altimétrique Directe sur Maquette : Strates Gravées, Sommet Skiable & Altimètre Synchronisé (`REQ-3D-11`, `REQ-3D-12`, v1.4)

Pour rendre la lecture d'altitude immédiatement intuitive sur la table 3D sans ajouter d'interface intrusive ni d'encombrement visuel au repos :

### `REQ-3D-11` — Strates Altimétriques Gravées `500 m / 1 000 m` sur le Socle & Ancre du Sommet Skiable

1. **Socle architectural à strates altimétriques GLSL (`createSkirtMaterial`)** :
   - Les faces latérales du socle (`skirtMesh`) portent un attribut par sommet **`aElevM`** (altitude métrique réelle en mètres, strictement invariante à `exag`).
   - Le fragment shader trace des **strates architecturales gravées anti-aliasées (`fwidth(vElevM)`)** tous les **`500 m`** (trait fin) et **`1 000 m`** (trait majeur renforcé), accompagnées d'une alternance tonale subtile entre bandes de `1 000 m` évoquant une maquette topographique découpée au laser.
   - L'uniforme **`uStrataBaseM`** décale proprement l'origine des strates selon le référentiel vertical actif (`0 m` en *Altitude Absolue* ; `skiable_min_y_m` en *Base Alignée*, via `BuiltDiorama.setStrataBase(baseM)`).
   - Le shader du socle s'adapte dynamiquement aux thèmes *Dark Alpine* / *Topo Light*, aux 5 ambiances atmosphériques et au brouillard exponentiel de scène (`uFogColor`, `uFogDensity`), et surligne par un fin filet doré (~`1,5 px`, opacité `~0,78`) la strate intersectée lorsque l'isohypse opt-in (`uHoverElevM`) est activée.
2. **Sommet skiable réel (`summitPointLocal`) & micro-repère 3D discret** :
   - `buildDiorama` calcule la position exacte **`summitPointLocal: { xM, zM, elevM }`** du point le plus haut parmi tous les sommets de `vectors.runs` et `vectors.lifts` échantillonnés bilinéairement sur `pack.elevations` (avec repli sur le maximum du `heightmap.bin` si les vecteurs sont vides).
   - Un micro-repère 3D sobre (fine tige verticale + micro-losange en tête, dimensionné proportionnellement à l'emprise) et son nœud d'ancrage **`summitAnchorObj`** sont montés dans `diorama.contentGroup`, suivant automatiquement `exag`, l'orientation *Optimal / Nord* et la bascule verticale.
   - Une micro-étiquette `CSS2DObject` discrète (`.summit-tag`, ex. `▲ 3 872 m` / `▲ 12,704 ft`, `pointer-events: none`) s'attache à `summitAnchorObj` et s'efface proprement en cas de collision avec la pilule principale d'une maquette.

### `REQ-3D-12` — Altimètre Curseur Ultra-Discret & Isohypse Dorée Opt-In (`uHoverElevM`, OFF par défaut)

1. **Micro-pilule altimètre suiveuse mono-ligne toujours active au survol desktop** :
   - Sur pointeur fin desktop (`pointerType !== 'touch'`, hors rotation caméra active), un raycast terrain plafonné à `1× / rAF` extrait l'altitude exacte survolée `elevM`.
   - Une micro-pilule givrée mono-ligne ultra-discrète `.hover-altimeter` (`11 px`, translucide, `pointer-events: none`, décalée du curseur) affiche uniquement l'altitude (`2 002 m` / `6,568 ft` ; en *Base Alignée* : `+1 120 m` avec `2 540 m` discret, plus un micro-indicateur `❄`/`🌧` si un mode climatique est actif) ; elle disparaît intégralement sur `pointerleave` ou `pointerdown` (**0 pixel d'UI au repos**).
2. **Isoligne iso-altitude laser opt-in (`uHoverElevM`, OFF par défaut)** :
   - Afin de garder les maquettes totalement épurées par défaut, l'isohypse synchronisée au survol est **désactivée par défaut** (`showHoverContour = false`, `uHoverElevM = -1.0`).
   - Elle s'active explicitement soit via le bouton HUD **`〰 Isohypse`** / **`〰 Contour`** (raccourci clavier `I`), soit de manière momentanée en maintenant **`Ctrl+Maj`** (`Ctrl+Shift`) pendant le survol.
   - Lorsqu'elle est active (`uHoverElevM >= 0.0`), `terrainShader.ts` et `createSkirtMaterial` tracent un **filet laser fin et raffiné (`~1,5 px` anti-aliasé par `fwidth(vElevM)`, opacité `~0,78–0,80`)** doré/ambré (`#fbbf24` sur fond sombre/nocturne/alpenglow ; `#d97706` sur neige vive & `topo_light`) synchronisé sur toutes les maquettes de `/compare-3d` (altitude absolue identique en *Altitude Absolue* ; hauteur relative identique en *Base Alignée*) et leurs socles, coexistant proprement avec l'isoligne cyan LPN (`#38bdf8`).
   - API `BuiltDiorama.setHoverElevation(elevM: number | null): void` (`null` réinitialise `uHoverElevM = -1.0` sur le terrain et le socle).
