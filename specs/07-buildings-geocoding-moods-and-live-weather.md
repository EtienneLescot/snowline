# 07 — Bâtiments 3D, Géocodage Adresse/Hôtel, Ambiances Alpines & Météo Live / Historique (SDD v1.4)

**Statut** : Validé v1.4  
**Version des contrats** : `domain3dpack-v1` (extension additive rétrocompatible) · `catalog-v1` (extension additive rétrocompatible)  
**Dépendances** : [00-constitution.md](00-constitution.md), [01-data-model-and-standards.md](01-data-model-and-standards.md), [04-threejs-viewer-and-3d-pack.md](04-threejs-viewer-and-3d-pack.md), [06-functional-screens-and-ux.md](06-functional-screens-and-ux.md)

---

## 0. Portée & Conformité Constitutionnelle

Cette spécification définit l'extension **SDD v1.2 / v1.3.1** de Snowline autour de 5 piliers complémentaires destinés à ancrer les maquettes topographiques 1:1 dans la réalité spatiale et météorologique des stations :

1. **Contrat de géoréférencement exact WGS84 ↔ ENU** (`REQ-GEO-00`) partagé à l'identique entre Rust (`snowline-core` / `snowline-export`) et TypeScript (`apps/viewer`).
2. **Bâtiments 3D des villages de station** (`REQ-BLD-01..05`) chargés en priorité via `buildings.json` pré-calculé (statique/R2) avec repli Overpass par grappes villageoises compactes, et fusionnés en **1 seul *draw call*** par domaine.
3. **Recherche non commerciale d'adresses, hôtels et chalets + proximité *Ski-in / Ski-out*** (`REQ-GEO-01..04`) dans `/explore/:slug`.
4. **Textures neige/roche/forêt procédurales GLSL & 5 Ambiances Atmosphériques** (`REQ-MOOD-01..03`) sans aucune texture externe.
5. **Mode Météo Live, Date Historique & Moyenne Hivernale par maquette** (`REQ-LIVE-01..08`) avec sélecteur 4 modes (`off` | `live` | `date` | `winter_avg`), isoligne limite pluie-neige individuelle non occlusive, rendu distinct du manteau neigeux réel au sol (`snowDepthCm`), ambiance jour/crépuscule/nuit automatique indépendante par maquette, particules 3D neige/pluie différenciées par altitude et fiches météo compactes.

### Préservation des invariants (`00-constitution.md`)
- **Séparation Data / Viewer (`REQ-CONST-03`)** : les appels client-side en lecture seule définis ici (Overpass bâtiments, Photon/Nominatim géocodage, Open-Meteo prévision/archive) sont strictement des **couches contextuelles éphémères d'orientation et de visualisation**. Ils ne calculent aucune métrique canonique, ne modifient jamais `catalog.json` ni les classements (`Snowline-Surf`, `Snowline-Lin`, scoring), et respectent la mise en cache locale + limitation de débit (`REQ-CONST-07`).
- **Intégrité d'échelle 1:1 (`REQ-CONST-05`)** : tous les bâtiments 3D, repères géocodés et particules météo héritent strictement de `WORLD_SCALE = 0.01` (`1 unité Three.js = 100 m`) et de l'exagération verticale globale synchronisée `exag`.
- **Neutralité non commerciale (`REQ-CONST-02`)** : le géocodage d'hébergements est purement spatial (aucun lien d'affiliation, tarif, note commerciale ou classement sponsorisé).
- **Unités SI internes** : toutes les distances, altitudes, vitesses et températures manipulées en interne restent en unités SI (`m`, `°C`, `km/h`, `cm`, `mm`) ; le formatage impérial/dual s'applique uniquement en couche UI (`apps/viewer/src/units.ts`).

---

## 1. Contrat de Géoréférencement Exact WGS84 ↔ ENU (`REQ-GEO-00`)

### 1.1. Extension additive rétrocompatible des contrats JSON

Sans casser `schema_version = "domain3dpack-v1"` ni les packs pré-existants :

#### A. `Domain3DPackManifest` (`packs/<slug>/manifest.json` & `schemas/domain3dpack-v1.schema.json`)
Ajout de deux champs flottants double précision représentant **l'origine exacte du repère ENU centré `centered_proj`** calculé par `snowline-export/src/builder.rs` (point milieu de la bounding box pistes+remontées utilisé pour échantillonner `heightmap.bin` et draper `vectors.json` — et **non** le centroïde brut OpenSkiData qui peut s'en écarter de plusieurs centaines de mètres) :

```rust
// crates/snowline-export/src/lib.rs
pub struct Domain3DPackManifest {
    // ... champs existants inchangés ...
    /// Exact WGS84 latitude (decimal degrees) of the `centered_proj` ENU origin `(X=0, Z=0)`.
    #[serde(default)]
    pub origin_lat: f64,
    /// Exact WGS84 longitude (decimal degrees) of the `centered_proj` ENU origin `(X=0, Z=0)`.
    #[serde(default)]
    pub origin_lon: f64,
}
```

```ts
// apps/viewer/src/types.ts
export interface Domain3DPackManifest {
  // ... champs existants inchangés ...
  origin_lat?: number;
  origin_lon?: number;
}
```

- **Production Rust (`builder.rs`)** : renseigne systématiquement `origin_lat: centered_proj.origin_lat_deg()` et `origin_lon: centered_proj.origin_lon_deg()`.
- **Rétrocompatibilité** : `#[serde(default)]` en Rust et champs optionnels en TS permettent de lire un ancien `manifest.json` sans erreur. Un pack est considéré **géoréférencé ENU exact** si et seulement si `Number.isFinite(manifest.origin_lat) && Number.isFinite(manifest.origin_lon) && (Math.abs(manifest.origin_lat) > 1e-6 || Math.abs(manifest.origin_lon) > 1e-6)`.

#### B. `CatalogEntry` (`catalog.json` & `schemas/catalog-v1.schema.json`)
Ajout des coordonnées du centroïde canonique du domaine afin d'alimenter les requêtes météo ou contextuelles avant même le chargement d'un pack 3D :

```rust
// crates/snowline-core/src/model.rs
pub struct CatalogEntry {
    // ... champs existants inchangés ...
    #[serde(default)]
    pub centroid_lat: f64,
    #[serde(default)]
    pub centroid_lon: f64,
}
```

```ts
// apps/viewer/src/types.ts
export interface CatalogEntry {
  // ... champs existants inchangés ...
  centroid_lat?: number;
  centroid_lon?: number;
}
```

- **Rétrocompatibilité SQLite (`SnowlineDb::list_catalog_entries`)** : si une ligne SQLite issue d'une normalisation antérieure ne contient pas encore `centroid_lat`/`centroid_lon` dans `catalog_entry_json`, la lecture rétro-remplit automatiquement ces deux champs depuis `domains.domain_json` (`$.centroid.lat` / `$.centroid.lon`).

#### C. Chaîne de résolution des coordonnées côté Viewer
- **Bâtiments 3D & Géocodage (précision sub-métrique exigée)** : utilise **exclusivement** `(manifest.origin_lat, manifest.origin_lon)`. Si absent sur un pack hérité pré-v1.2, la fonction affiche un message non bloquant invitant à ré-exporter le pack plutôt que d'introduire un décalage spatial.
- **Météo Live / Historique (résolution maille 1–11 km)** : utilise `(manifest.origin_lat, manifest.origin_lon)` en priorité, avec repli transparent vers `(catalogEntry.centroid_lat, catalogEntry.centroid_lon)`.

### 1.2. Formules mathématiques partagées WGS84 ↔ ENU (Parité Rust ↔ TypeScript)

Le module TypeScript `apps/viewer/src/geo/enu.ts` doit implémenter **exactement** le même projecteur plan tangent ellipsoïdal WGS84 que `snowline_core::EnuProjector` (`crates/snowline-core/src/geo_enu.rs`) :

- Constantes IEEE-754 `f64` identiques :
  - $a = 6\,378\,137.0\;\text{m}$ (`WGS84_A`)
  - $e^2 = 0.006\,694\,379\,990\,141\,316$ (`WGS84_E2`)
  - $k_{\text{rad}} = \frac{\pi}{180.0}$
- Pour une origine $(\lambda_0, \varphi_0) = (\text{origin\_lon}, \text{origin\_lat})$ en degrés décimaux :
  $$\varphi_r = \varphi_0 \cdot k_{\text{rad}}, \qquad D = \sqrt{1 - e^2 \sin^2\varphi_r}$$
  $$R_N = \frac{a}{D}, \qquad R_M = \frac{a (1 - e^2)}{D^3}$$
  $$m_{\text{lat}} = R_M \cdot k_{\text{rad}}, \qquad m_{\text{lon}} = R_N \cos(\varphi_r) \cdot k_{\text{rad}}$$
- **Projection directe `wgs84ToEnu(lon, lat, elevM = 0)`** :
  $$x_{\text{east}} = (\lambda - \lambda_0) \cdot m_{\text{lon}}, \qquad y_{\text{north}} = (\varphi - \varphi_0) \cdot m_{\text{lat}}, \qquad z_{\text{up}} = \text{elev\_m}$$
- **Projection inverse `enuToWgs84(xEast, yNorth, zUp = 0)`** :
  $$\lambda = \begin{cases} \lambda_0 + \dfrac{x_{\text{east}}}{m_{\text{lon}}} & \text{si } |m_{\text{lon}}| > 10^{-9} \\ \lambda_0 & \text{sinon} \end{cases}, \qquad \varphi = \varphi_0 + \dfrac{y_{\text{north}}}{m_{\text{lat}}}$$

### 1.3. Passage ENU → Repère Three.js & Échantillonnage `heightmap.bin`

1. **Axes Three.js locaux (en mètres, avant `WORLD_SCALE`)** :
   $$X_{\text{m}} = x_{\text{east}} \in \left[-\frac{W}{2}, +\frac{W}{2}\right], \qquad Z_{\text{m}} = -y_{\text{north}} \in \left[-\frac{D}{2}, +\frac{D}{2}\right]$$
   *(Convention identique à `snowline_export::drape_polyline_onto_heightmap` : Nord $= -Z$, Sud $= +Z$, Est $= +X$.)*
2. **Échantillonnage bilinéaire exact du relief `sampleHeightmapBilinear(elevations, gridX, gridZ, widthM, depthM, xM, zThreeM)`** :
   $$u = \text{clamp}\!\left(\frac{X_{\text{m}} + 0.5 W}{W},\, 0,\, 1\right)\cdot(\text{grid\_x} - 1), \qquad v = \text{clamp}\!\left(\frac{Z_{\text{m}} + 0.5 D}{D},\, 0,\, 1\right)\cdot(\text{grid\_z} - 1)$$
   Avec $x_0 = \min(\lfloor u \rfloor, \text{grid\_x} - 2)$, $z_0 = \min(\lfloor v \rfloor, \text{grid\_z} - 2)$, $t_x = u - x_0$, $t_z = v - z_0$, interpolation bilinéaire sur `elevations[z0 * gridX + x0]`…`elevations[(z0 + 1) * gridX + x0 + 1]`.
3. **Intégration scène Three.js (`diorama.contentGroup`)** :
   - Tous les objets géoréférencés d'une maquette (bâtiments 3D, repère d'adresse/hôtel, particules météo, plan pluie-neige local) **DOIVENT** être ajoutés comme enfants de `diorama.contentGroup` aux coordonnées `(X_m * WORLD_SCALE, Y_m * WORLD_SCALE * exag, Z_m * WORLD_SCALE)`.
   - Ils héritent ainsi automatiquement de l'orientation (`orient=optimal|north` via `contentGroup.rotation.y = -bearingRad`), de la position horizontale `centerX` sur la table comparative et de l'animation verticale *Altitude Absolue* / *Base Alignée*.
4. **Garantie de co-enregistrement `< 0.5 m` sur 35 km** :
   - Parité numérique Rust ↔ TypeScript `< 10^{-6}\;\text{m}` en `f64` ;
   - Écart maximal de co-enregistrement entre un bâtiment/repère OSM projeté en TS et les pistes/remontées `vectors.json` projetées par `snowline-export` sur toute l'emprise maximale d'un bloc (`35 km`) : **`< 0.5 m`** (en pratique `< 0.02 m`, dominé uniquement par l'encodage `f32` de `vectors.json`).

---

## 2. Bâtiments 3D des Villages de Station (`REQ-BLD-01..05`)

### `REQ-BLD-01` — Récupération à la demande via Overpass API, Emprise & Cache

Afin de conserver les packs statiques Cloudflare légers (`< 600 Ko`) tout en couvrant l'intégralité des 54+ domaines pré-exportés et des ~6 900 domaines mondiaux via `snowline serve`, les empreintes de bâtiments OSM `way["building"]` sont chargées **à la demande** :

1. **Emprise active de requête (bbox skiable + village)** :
   - Calculer l'enveloppe ENU minimale `[minX, maxX] × [minZ, maxZ]` couvrant tous les sommets de `vectors.runs` et `vectors.lifts`, puis l'étendre d'une marge village de **`+500 m`** sur les 4 côtés, bornée par l'intérieur du `heightmap.bin` (`±(width_x_m/2 - 15)`, `±(depth_z_m/2 - 15)`).
   - Si la surface de cette emprise dépasse `180 km²` (méga-domaines), réduire la marge à **`+350 m`** afin de garantir une réponse Overpass rapide (`< 5 s`).
   - Convertir les coins Sud-Ouest et Nord-Est en WGS84 `(south, west, north, east)` via `enuToWgs84`.
2. **Requête Overpass QL** :
   ```overpassql
   [out:json][timeout:18][maxsize:12582912];
   way["building"]({south},{west},{north},{east});
   out tags geom;
   ```
3. **Points d'accès, repli & protection anti-quota** :
   - Endpoint primaire : `https://overpass-api.de/api/interpreter` (`POST`, `Content-Type: application/x-www-form-urlencoded`, corps `data=<urlEncodedQuery>`, CORS activé).
   - Endpoint de repli automatique (sur HTTP `429`, `504`, `5xx`, erreur réseau ou timeout **`15 s`**) : `https://overpass.kumi.systems/api/interpreter`.
   - Déduplication des requêtes en vol par `slug` (`Map<string, Promise>`) ; concurrence globale limitée à **`2` requêtes Overpass simultanées** (avec décalage `350 ms` sur `/compare-3d` lorsque 3–4 maquettes chargent ensemble) ; annulation propre par `AbortController` au changement d'écran.
4. **Cache à 2 niveaux** :
   - **Niveau 1 (mémoire)** : `Map<string, ParsedBuilding[]>` pour la durée de la session.
   - **Niveau 2 (persistant)** : **IndexedDB** (`snowline_cache_v1`, store `buildings`, clé `bld:v1:${slug}:${bboxKey}`, TTL **`7 jours`**), avec repli automatique sur `localStorage` (plafonné à `512 Ko` / entrée + éviction LRU) si IndexedDB est indisponible.
5. **Attribution** : `© OpenStreetMap contributors (ODbL)`.

### `REQ-BLD-02` — Simplification, Inférence de Hauteur, Toitures & Drapage Anti-Flottement

1. **Filtrage & simplification des empreintes** :
   - Ignorer les géométries non fermées (`< 4` nœuds), souterraines (`location=underground` ou `building:levels=0` avec `layer < 0`), ou de surface 2D `< 18 m²` (cabanons/abris mineurs).
   - Projeter chaque sommet en ENU `(X_m, Z_m)` via `EnuProjector` et rejeter tout bâtiment dont le centroïde sort du bloc terrain (`|X_m| > width_x_m/2 - 10` ou `|Z_m| > depth_z_m/2 - 10`).
   - Simplifier le contour fermé par **Ramer–Douglas–Peucker** (`epsilon = 1.2 m`, minimum `3` sommets distincts, maximum `24` sommets) et normaliser l'enroulement (CCW) pour garantir des normales sortantes cohérentes.
2. **Hiérarchie déterministe d'inférence de hauteur (`height_m`)** :
   1. Tag explicite `height` : parsing numérique en mètres (gère `"12"`, `"12 m"`, `"12m"`, `"35 ft"` → `× 0.3048`), borné dans `[3.0, 60.0] m`.
   2. Tag `building:levels` (+ `roof:levels * 0.65` si présent) : `effective_levels × 3.2 m`, borné dans `[3.5, 55.0] m`.
   3. Défaut architectural alpin selon `building` / `tourism` :
      - `hotel`, `apartments`, `commercial`, `resort`, `public`, `train_station` → **`10.5 m`** ;
      - `chalet`, `house`, `detached`, `residential`, `cabin`, `hut`, `alpine_hut`, `yes` (défaut) → **`7.5 m`** ;
      - `garage`, `shed`, `barn`, `service`, `roof` → **`4.2 m`**.
3. **Typologie de toiture (`pitched` / `gable` vs `flat`)** :
   - Si `roof:shape=flat` → **`flat`**.
   - Si `roof:shape` ∈ `{gabled, hipped, pyramidal, pitched, half-hipped, skillion, gambrel, mansard}` → **`pitched`**.
   - Sinon (heuristique chalet alpin) : empreinte convexe simple (`<= 6` sommets, surface `<= 900 m²`, `height_m <= 18 m`) → **`pitched`** (toit à deux pans / faîtage aligné sur l'axe long de la boîte orientée minimale ; hauteur de faîtage $h_{\text{ridge}} = \text{clamp}(0.28 \times \text{largeur\_courte}, 1.4, 4.5)\;\text{m}$, hauteur mur $h_{\text{wall}} = \max(2.8, \text{height\_m} - h_{\text{ridge}})$). Les bâtiments complexes, vastes (`> 900 m²`) ou hauts (`> 18 m`) reçoivent une toiture **`flat`** triangulée proprement (`THREE.ShapeUtils.triangulateShape`).
4. **Drapage terrain en pente & socle de fondation `-2 m`** :
   - Échantillonner `heightmap.bin` bilinéairement sur chaque sommet de l'empreinte et son centroïde :
     $$y_{\min} = \min_i y_{\text{hm}}(x_i, z_i), \qquad y_c = y_{\text{hm}}(x_c, z_c), \qquad y_{\max} = \max_i y_{\text{hm}}(x_i, z_i)$$
   - **Base des murs (jupe de fondation)** : $y_{\text{base}} = y_{\min} - 2.0\;\text{m}$ — garantit qu'aucun bâtiment ne flotte jamais au-dessus d'un versant incliné.
   - **Niveau d'égout de toit (eaves)** : $y_{\text{eaves}} = \max(y_c,\; y_{\max} - 1.0) + h_{\text{wall}}$ — évite l'enfouissement du mur amont sur forte pente.
   - **Synchronisation `exag`** : chaque sommet conserve son altitude absolue réelle $y_{\text{m}}$ (dans un tampon `Float32Array`) afin de recalculer instantanément $Y_{\text{world}} = y_{\text{m}} \cdot \text{WORLD\_SCALE} \cdot \text{exag}$ lors d'un changement d'exagération verticale, maintenant l'ancrage exact au terrain pour tout `exag ∈ [1.0, 2.5]`.

### `REQ-BLD-03` — Budget de Rendu Strict (`1` *Draw Call*) & Palette Architecturale

1. **Plafond strict & priorisation spatiale** :
   - Maximum **`2 500` bâtiments** par domaine (`MAX_BUILDINGS_PER_DOMAIN = 2500`).
   - Au-delà de `2 500` empreintes OSM, trier par **distance horizontale 2D croissante au sommet de piste ou de gare de remontée le plus proche** et conserver les `2 500` bâtiments les plus proches du front de neige / cœur de station.
2. **Géométrie fusionnée en 1 seul *draw call*** :
   - Tous les murs et toits du domaine sont assemblés dans **1 unique `THREE.BufferGeometry`** / **`1` seul `THREE.Mesh`** (respectant largement la limite `< 30` *draw calls* par maquette de `REQ-3D-06`).
   - Attributs par sommet : `position` (`vec3`), `normal` (`vec3`), `color` (`vec3`), et `aBuildingData` (`vec3`: `x = isRoof (0|1)`, `y = wallHeightM`, `z = buildingHash ∈ [0,1]`).
3. **Palette architecturale alpine neutre & fenêtres lumineuses** :
   - Palette strictement non commerciale : façades en nuances pierre/crépi/mélèze alpin (`#d6cec2`, `#c5beb4`, `#b8a995`, sélection déterministe par hash d'ID OSM) ; toitures ardoise/bardeau (`#3b4252` / `#4a443f`), légèrement saupoudrées de blanc (`#dbe7f3`) au-dessus de la limite pluie-neige ou en ambiances neigeuses (`bluebird_snow`, `storm_powder`).
   - **Éclairage nocturne / crépusculaire sans *draw call* supplémentaire** : en ambiances **`alpenglow`** (`uEmissiveStrength = 0.55`) et **`night_ski`** (`uEmissiveStrength = 0.95`), le shader bâtiment génère des rangées discrètes de fenêtres chaudes ambrées (`#f59e0b` → `#fde68a`) sur les faces verticales (`isRoof == 0`) à partir de la position locale et du hash du bâtiment (`0.0` en ambiances diurnes).
4. **Cycle de vie mémoire** : `geometry.dispose()` et `material.dispose()` systématiques à la suppression/changement de domaine.

### `REQ-BLD-04` — Contrôle HUD, États par Défaut & Activation Automatique

| Propriété | Valeur normative |
| :--- | :--- |
| Libellé pilule HUD | FR : `Bâtiments 3D` · EN : `3D Buildings` |
| Paramètre URL | `buildings=1` (omis si `0` / défaut) |
| Défaut sur `/compare-3d` | **OFF (`false`)** — préserve la lisibilité pure de la comparaison d'échelle 1:1 ; activable à la demande pour toutes les maquettes affichées |
| Défaut sur `/explore/:slug` | **OFF (`false`)** au chargement initial — activable manuellement via le HUD **ET activé automatiquement** dès qu'un repère adresse/hôtel est posé (`REQ-GEO-02`) |
| Retour visuel chargement | Spinner discret dans la pilule pendant la requête Overpass, puis compteur compact (ex. `1 240`) une fois rendu |
| Dégradation gracieuse | Si Overpass échoue ou renvoie `0` bâtiment : toast informatif non bloquant ; scène 3D inchangée |

### `REQ-BLD-05` — Fast-Path Statique/R2 `buildings.json` & Repli Overpass par Grappes Villageoises (v1.3)

Pour éliminer les erreurs HTTP `429` / `504` d'Overpass sur les méga-domaines (où une emprise englobante naïve peut dépasser `800 km²`) tout en assurant un chargement quasi instantané (`< 50 ms`) sur les packs pré-exportés / R2 :

1. **Priorité absolue au fichier pré-calculé `buildings.json` (avant tout appel Overpass)** :
   - `fetchDomainBuildings(pack, signal?, opts?)` accepte `opts?.healthMode?: 'local_server' | 'static'` (défaut `'static'`).
   - Avant toute requête Overpass, tenter `GET /packs/{slug}/buildings.json` (mode `'static'`) ou `GET /api/packs/{slug}/buildings.json` (mode `'local_server'`).
   - Vérifier impérativement l'en-tête `content-type: application/json` (ou `+json`) afin de rejeter proprement tout repli HTML SPA.
   - Contrat JSON : tableau racine `BuildingFootprint3D[]` (conforme à `apps/viewer/src/types.ts`).
   - Si réponse `200 OK` contenant un tableau valide : mettre en cache mémoire (et `localStorage` si `<= 512 Ko`) et retourner immédiatement `{ fromCache: false, source: 'pack' }`.
2. **Repli Overpass par grappes villageoises compactes (`404` / absence de `buildings.json`)** :
   - Remplacer la boîte englobante unique du domaine par **`computeVillageClusterBboxesGeo(...)`** :
     - Extraire les gares de départ et d'arrivée de chaque remontée mécanique (`vectors.lifts`) ainsi que l'extrémité basse (pied de piste) de chaque piste (`vectors.runs`).
     - Regrouper spatialement ces points d'ancrage par maillage/rayon de **`~1,1 km`** et conserver au maximum les **`<= 6` grappes villageoises les plus denses**.
     - Étendre chaque centre de grappe en une boîte serrée de **`1,2 km × 1,2 km`** (`±600 m`, bornée à l'intérieur du bloc terrain), garantissant une emprise cumulée **`<= 8,64 km²`** (`< 10 km²`, contre jusqu'à `800 km²` auparavant).
   - Construire une requête union Overpass compacte :
     ```overpassql
     [out:json][timeout:20][maxsize:12582912];
     (way["building"]({s1},{w1},{n1},{e1});...way["building"]({sk},{wk},{nk},{ek}););
     out tags geom;
     ```
3. **Concurrence séquentielle, 3 miroirs & reprise avec *backoff* sur `429` / `504`** :
   - Concurrence globale strictement séquentielle : **`MAX_CONCURRENT_OVERPASS = 1`** avec espacement poli **`400 ms`** entre requêtes Overpass consécutives.
   - Chaîne de **3 miroirs** :
     1. `https://overpass-api.de/api/interpreter`
     2. `https://overpass.kumi.systems/api/interpreter`
     3. `https://maps.mail.ru/osm/tools/overpass/api/interpreter`
   - Sur HTTP `429` ou `504`, appliquer un délai de *backoff* progressif avant bascule vers le miroir suivant et reprise automatique bornée (respectant `AbortSignal`).

---

## 3. Recherche d'Adresse, Hôtel & Hébergement + Proximité *Ski-in / Ski-out* (`REQ-GEO-01..04`)

### `REQ-GEO-01` — Géocodage OSM Ciblé sans Clé API (Photon + repli Nominatim)

Fonctionnalité d'orientation spatiale non commerciale intégrée dans **`/explore/:slug`** (champ compact dans l'en-tête de l'inspecteur ou la barre solo : FR *"Rechercher un hôtel, chalet, rue…"* · EN *"Search hotel, chalet, street…"*), avec option de recherche rapide sur une maquette focalisée :

1. **Emprise de ciblage** : boîte WGS84 du terrain `manifest.bounds_m` étendue de `+1 500 m` pour inclure les hameaux limitrophes.
2. **Fournisseur primaire — Photon (Komoot, données OSM)** :
   ```text
   GET https://photon.komoot.io/api/?q={query}&lat={origin_lat}&lon={origin_lon}&bbox={west},{south},{east},{north}&limit=6&lang={fr|en}
   ```
   - Zéro clé API, CORS natif, déclenché après `>= 3` caractères avec *debounce* **`300 ms`**.
   - Si aucun résultat dans la `bbox` stricte, relance unique par biais de proximité (`lat`/`lon` sans `bbox`) en marquant les résultats hors bloc terrain (`"Hors emprise 3D · à X,X km"`).
3. **Fournisseur de repli — Nominatim (OSM)** :
   - Déclenché uniquement si Photon échoue (réseau, timeout `4 s`, HTTP `>= 429`/`5xx`) ou renvoie 0 résultat sur validation explicite (`Entrée`) :
   ```text
   GET https://nominatim.openstreetmap.org/search?format=jsonv2&q={query}&viewbox={west},{north},{east},{south}&bounded=1&limit=5&addressdetails=1
   ```
   - Limitation stricte `<= 1 req/s`, jamais appelé sur frappe brute ; cache mémoire par `${slug}:${lang}:${normalizedQuery}`.
4. **Attribution** : `© OpenStreetMap contributors (ODbL) · Photon / Nominatim`.

### `REQ-GEO-02` — Projection du Repère 3D, Vol Caméra & Auto-Activation Bâtiments

Lors de la sélection d'un résultat géocodé `(lon, lat, displayName, category)` :
1. **Projection exacte** : convertir `(lon, lat)` → `(X_m, Z_m)` via `EnuProjector(manifest.origin_lon, manifest.origin_lat)` (`REQ-GEO-00`).
2. **Validation d'emprise** : si `|X_m| > width_x_m / 2` ou `|Z_m| > depth_z_m / 2`, afficher un toast indiquant la distance et la direction depuis la station sans forcer de projection erronée en bord de maquette.
3. **Altitude terrain exacte** : échantillonner $y_{\text{pin}} = \text{sampleHeightmapBilinear}(X_{\text{m}}, Z_{\text{m}})$ sur `heightmap.bin`.
4. **Balise 3D animée** (enfant de `diorama.contentGroup`) :
   - Tige verticale fine (`45 m` réels) + tête lumineuse corail/ambre (`#f43f5e`, distincte du curseur cyan de profil de piste) + anneau au sol pulsant discrètement (rayon `35 m`, opacité sinusoïdale `0.35..0.85`) + étiquette `CSS2D` (nom + altitude).
   - Recalibrée automatiquement lors d'un changement d'`exag` et nettoyée proprement (`dispose()`) lors du clic sur `×` ou touche `Échap`.
5. **Transition caméra fluide (`650 ms` ease-out)** : dirige `controls.target` vers la balise et place la caméra à distance d'inspection village (~`1 200 m` / `12` unités monde, angle d'élévation `~38°`).
6. **Auto-activation `Bâtiments 3D`** : si `showBuildings` est `false`, bascule automatiquement à `true` et déclenche le chargement des bâtiments du domaine afin de situer immédiatement l'adresse dans son village 3D.

### `REQ-GEO-03` — Calculateur Objectif de Proximité & Qualification *Ski-in / Ski-out*

Module TypeScript pur `apps/viewer/src/geo/proximity.ts` (sans dépendance DOM/Three.js, testable unitairement) travaillant en mètres ENU sur `vectors.runs` et `vectors.lifts` :

1. **Distance 2D exacte point → polyligne** :
   - Pour chaque segment $P_i P_{i+1}$ d'une piste, calculer la projection clampée $t \in [0, 1]$ dans le plan horizontal $(X, Z)$, le point projeté $Q = P_i + t(P_{i+1} - P_i)$ et $d_{2\text{D}} = \|(P - Q)_{xz}\|$.
   - **Dénivelé sol-à-sol $\Delta z$** : $\Delta z = y_{\text{sol}}(Q_x, Q_z) - y_{\text{pin}}$ (en retirant l'offset de drapage `+3 m` des pistes ou en échantillonnant `heightmap.bin` à $(Q_x, Q_z)$).
2. **Remontée mécanique la plus proche (gares d'embarquement)** :
   - Calculer prioritairement la distance 2D aux **gares d'extrémité** (premier et dernier sommet de chaque remontée dans `vectors.lifts`, retirant l'offset `+4 m` des gares), car un skieur accède à une remontée par ses gares et non sous son câble en ligne courante. Retourner l'identifiant de gare (`base` / `top`), le nom, le `lift_type`, $d_{2\text{D}}$ et $\Delta z$.
3. **Qualification objective *Ski-in / Ski-out*** :
   | Distance 2D à la piste la plus proche | Badge FR | Badge EN | Couleur |
   | :--- | :--- | :--- | :--- |
   | $d_{\text{run}} < 100\;\text{m}$ | `Ski-in / Ski-out` | `Ski-in / Ski-out` | `#10b981` (émeraude) |
   | $100\;\text{m} \le d_{\text{run}} \le 350\;\text{m}$ | `Accès à pied` | `Walkable` | `#38bdf8` (cyan) |
   | $d_{\text{run}} > 350\;\text{m}$ | `Navette / Éloigné` | `Shuttle / Distant` | `#94a3b8` (neutre) |
4. **Position relative à la limite pluie-neige active** :
   - Si la limite pluie-neige manuelle OU le mode Météo Live est actif (altitude $z_{\text{snow}}$) :
     - $\Delta z_{\text{snow}} = y_{\text{pin}} - z_{\text{snow}}$
     - `above` (`Au-dessus` / `Above`) si $\Delta z_{\text{snow}} \ge 0$, `below` (`En dessous` / `Below`) sinon.

### `REQ-GEO-04` — Carte d'Orientation Spatiale (*Spatial Orientation Card*)

Carte compacte (affichée dans `/explore/:slug` dès qu'un repère est actif, responsive mobile et refermable via `×`) présentant :
1. **En-tête** : nom du lieu, catégorie OSM (`Hôtel`, `Chalet`, `Résidence`, `Adresse`), altitude exacte formatée (`m` / `ft` / `dual` en `tabular-nums`).
2. **Piste la plus proche** : nom (ou référence), pastille couleur de difficulté normalisée, distance 2D (`m` / `ft`), $\Delta z$ signé (`+14 m` / `-8 m`), badge **`Ski-in / Ski-out`** si `< 100 m` ; cliquer sur la ligne sélectionne et surligne la piste en 3D !
3. **Remontée la plus proche** : nom, type normalisé (`Télécabine`, `Télésiège`…), distance 2D à la gare la plus proche et $\Delta z$ signé.
4. **Rapport à la limite pluie-neige** (si active) : pastille `Au-dessus (+380 m)` / `En dessous (-140 m)` avec rappel de l'altitude de coupe active.
5. **Mention transparente** : tooltip précisant *"Distance horizontale mesurée sur géométrie OSM & MNT Terrarium — outil d'orientation spatiale non contractuel."*

---

## 4. Textures Neige Procédurales & 5 Ambiances Atmosphériques (`REQ-MOOD-01..03`)

### `REQ-MOOD-01` — Relief Procédural GLSL Pur (`terrainShader.ts`)

Extension du shader `apps/viewer/src/three/terrainShader.ts` en **100 % GLSL procédural** (zéro image/texture externe, `0 Ko` téléchargé) :

1. **Position métrique invariante** : le vertex shader transmet `varying vec3 vLocalPosM;` (coordonnées métriques réelles `(X_m, Y_m, Z_m)` non déformées par `exag`) afin que l'échelle du grain neigeux et de la roche soit strictement identique entre un méga-domaine de `25 km` et une micro-station de `2 km`.
2. **Micro-grain neigeux FBM & éclat spéculaire alpin** :
   - Bruit FBM 3 octaves léger sur `vLocalPosM.xz` (fréquences `0.012`, `0.045`, `0.16 m⁻¹`), atténué automatiquement par `fwidth(vLocalPosM.xz)` pour supprimer tout scintillement/moiré à longue distance.
   - Éclairage directionnel + spéculaire Blinn-Phong glacé (`shininess = 42.0`) + léger *rim light* rasant sur les crêtes enneigées.
3. **Mélange Roche / Éboulis sur pentes raides (`> 36°–40°`) invariant à `exag`** :
   - **Invariant critique** : l'angle de pente topographique $\theta$ est calculé à partir de la normale **réelle non exagérée** reconstituée via l'uniforme `uExag` (`n_true = normalize(vec3(n.x * uExag, n.y, n.z * uExag))`), afin qu'augmenter `exag` à `2.0×` ne transforme jamais une piste bleue en paroi rocheuse.
   - Transition progressive `smoothstep(36°, 44°, slopeDeg + fbmNoise * 3.5)` vers des teintes granit/schiste alpin (`#4b535e` → `#6e737b`).
4. **Ceinture forestière / pins stylisés sous la limite des arbres** :
   - Sous la limite forestière (`timberlineM = 2050 m` par défaut, modulée localement par le bruit FBM `±120 m`) et hors falaises (`slopeDeg < 34°`), mélange procédural d'un couvert de conifères stylisé (`#1d352a` → `#294739`), partiellement saupoudré de neige (`mix(forest, snow, 0.35..0.55)`) au-dessus de la limite pluie-neige active.
5. **Courbes de niveau & isohypse au survol opt-in (`REQ-3D-11..12`)** : courbes `100 m` / `500 m` anti-aliasées (`fwidth`) pleinement marquées en `carto_alpine`, et conservées très discrètement (`0.06` / `0.15`) dans les ambiances atmosphériques pour garder le repère altimétrique sans nuire au réalisme stylisé. Par défaut au survol desktop, seule une micro-pilule altimètre mono-ligne ultra-discrète s'affiche près du curseur (0 surcouche sur la montagne). L'isohypse synchronisée (`uHoverElevM`, filet laser raffiné `~1,5 px`, opacité `~0,78`, `#fbbf24` / `#d97706`) est **désactivée par défaut** et s'active uniquement via le commutateur HUD (`〰 Isohypse` / `〰 Contour`, touche `I`) ou en maintenant **`Ctrl+Shift`** (`Ctrl+Maj`), en complément des strates gravées `500 m / 1 000 m` du socle (`REQ-3D-11`) et de l'isoligne cyan LPN (`#38bdf8`).

### `REQ-MOOD-02` — Catalogue des 5 Ambiances Atmosphériques & Coexistence Analytique

Nouvel état global `atmosphereMood: AtmosphereMood` (paramètre URL `mood`, défaut `'carto_alpine'`) coexistant proprement avec les modes analytiques existants (`terrainMode`: `aspect` et `hypsometry`) :

| ID `mood` | Libellé FR | Libellé EN | Direction artistique, éclairage, ciel & bâtiments |
| :--- | :--- | :--- | :--- |
| `carto_alpine` *(défaut)* | `Carto Alpine` | `Alpine Carto` | Relief Swisstopo analytique (respecte thème Sombre `#0b1017` / Papier Topo `#f1f0ea`), courbes `100/500 m` nettes, zéro brouillard, bâtiments sans émissif. |
| `bluebird_snow` | `Grand Beau · Neige` | `Bluebird Snow` | Neige blanche éclatante à micro-grain FBM + crêtes granit (`>36°–40°`) + vallées sapins, ciel azur alpin (`#1e3a5f` / `#3b82f6`), soleil haut vif (`#fff8eb`, `1.35`), ombres bleues fraîches (`#93c5fd`), zéro brouillard. |
| `alpenglow` | `Crépuscule · Alpenglow` | `Alpenglow` | Lumière rasante dorée-corail (`dir = (-0.82, 0.24, 0.52)`, `#ff7e5f` → `#fbbf24`), ombres de vallée bleu cobalt (`#2e3a6e`), ciel crépusculaire indigo-rose (`#1a1b3a`), légère brume de vallée (`FogExp2`), **bâtiments village illuminés (`emissive = 0.55`)**. |
| `storm_powder` | `Jour Blanc · Tempête` | `Storm Powder` | Ciel ardoise couvert (`#475569`), brume alpine `THREE.FogExp2` calibrée à l'échelle de la table, éclairage diffus à contraste local renforcé sur la neige pour maintenir la lisibilité des reliefs et pistes. |
| `night_ski` | `Nocturne` | `Night Ski` | Ciel nocturne indigo profond (`#050a18`), clair de lune argent-bleu (`dir = (0.45, 0.65, -0.60)`, `#93c5fd`), crêtes lunaires, **pistes doucement illuminées** (luminosité pistes `+20%`), **villages chaleureusement illuminés (`emissive = 0.95`)**. |

- **Règle d'articulation avec `Aspect` et `Hypsométrie`** :
  - Sélectionner un mode analytique (`terrainMode = 'aspect'` ou `'hypsometry'`) conserve exactement le codage scientifique de `specs/04` et `specs/06`.
  - Sélectionner une ambiance atmosphérique (`bluebird_snow`, `alpenglow`, `storm_powder`, `night_ski`) bascule automatiquement `terrainMode` sur `'alpine_topo'` si un mode analytique était actif, de sorte que le rendu choisi soit immédiatement visible sans état contradictoire.

### `REQ-MOOD-03` — Lisibilité des Pistes & Budget GPU

- **Contraste adaptatif des pistes noires** : sur fond lumineux (`bluebird_snow` ou `carto_alpine` en thème `topo_light`), les pistes `t4_advanced` / `t5_expert` utilisent un noir ardoise profond (`#0f172a`) au lieu du gris-blanc utilisé sur thème sombre, garantissant un contraste net sur neige blanche.
- **Performance** : cible `60 FPS` sur GPU intégré desktop et rendu fluide sur mobile `390×844` (`pixelRatio` plafonné à `min(devicePixelRatio, 2)`, zéro boucle lourde ou texture en fragment shader).

---

## 5. Mode Météo Live, Date Historique & Moyenne Hivernale (`REQ-LIVE-01..08`)

### `REQ-LIVE-01` — Opt-In Explicite `Vue Live` / `Live View` & Sélecteur de Date

1. **Désactivé par défaut (`liveWeatherEnabled = false`)** : un visiteur ouvrant Snowline en plein été conserve par défaut une vue analytique/hivernale propre jusqu'à ce qu'il active explicitement **`Vue Live` / `Live View`** ou choisisse une date hivernale historique.
2. **Contrôle HUD (sur `/compare-3d` ET `/explore/:slug`)** :
   - Pilule dédiée **`Vue Live` / `Live View`** (avec pastille verte pulsante lorsqu'en temps réel, ou icône calendrier lorsqu'une date historique est sélectionnée).
   - À l'activation, affiche une barre/popover compacte contenant :
     - 4 raccourcis 1-clic : **`En direct` / `Live Now`** (défaut à l'activation), **`15 janv.` / `Jan 15`**, **`15 févr.` / `Feb 15`**, **`25 déc.` / `Dec 25`** (résolus automatiquement vers l'occurrence passée la plus récente) ;
     - Un sélecteur de date `<input type="date">` pour toute date passée `YYYY-MM-DD` (plage `2015-01-01` → veille ; sélectionner la date du jour bascule en `En direct`).
3. **Cohérence physique sur `/compare-3d`** : activer `Vue Live` en mode *Base Alignée* bascule automatiquement en *Altitude Absolue* (avec toast explicatif identique à `REQ-UX-05`) afin que les limites pluie-neige respectives de chaque massif soient comparées à leur altitude réelle.
4. **URL Deep-Linking** :
   - `live=1` : active la vue temps réel.
   - `liveDate=YYYY-MM-DD` : active la vue historique à la date donnée (implique `live=1`).
5. **Désactivation propre** : couper `Vue Live` supprime les particules 3D, restaure le réglage manuel précédent (`snowlineEnabled` / `snowlineM`) ainsi que l'`atmosphereMood` sélectionné par l'utilisateur.

### `REQ-LIVE-02` — Contrat API Open-Meteo (Temps Réel & Archive Historique)

Requêtes effectuées par domaine sur `(origin_lat, origin_lon)` (ou repli `(centroid_lat, centroid_lon)`), exécutées en parallèle pour jusqu'à **4 domaines simultanés** sur `/compare-3d` :

1. **Mode Temps Réel — Open-Meteo Forecast API** (zéro clé API, CORS activé) :
   ```text
   GET https://api.open-meteo.com/v1/forecast
     ?latitude={lat}&longitude={lon}
     &models=best_match,ecmwf_ifs025,icon_seamless
     &current=temperature_2m,precipitation,rain,snowfall,weather_code,cloud_cover,wind_speed_10m,is_day
     &hourly=freezing_level_height,snow_depth,snowfall
     &daily=snowfall_sum,rain_sum,sunrise,sunset
     &past_days=3&forecast_days=1&timezone=auto
   ```
   - Extrait les variables instantanées de `current`, l'altitude de la maille modèle (`elevation`), les horaires locaux de lever et coucher du soleil (`daily.sunrise_best_match`, `daily.sunset_best_match`, pour détecter le crépuscule local `isTwilight` à `±45 min`), la valeur horaire correspondant à l'heure locale courante (avec **médiane robuste sur 3 modèles** `median(best_match, ecmwf_ifs025, icon_seamless)` pour `snow_depth`, `m` → `cm`, cf. `REQ-LIVE-06`) ainsi que les cumuls de neige fraîche **`freshSnow24hCm`** et **`freshSnow72hCm`** obtenus en sommant `hourly.snowfall_best_match` sur les fenêtres glissantes de 24 h et 72 h précédant l'heure courante.

2. **Mode Date Historique — Open-Meteo Archive API** (`YYYY-MM-DD < aujourd'hui`) :
   ```text
   GET https://archive-api.open-meteo.com/v1/archive
     ?latitude={lat}&longitude={lon}
     &start_date={YYYY-MM-DD - 3j}&end_date={YYYY-MM-DD}
     &hourly=temperature_2m,precipitation,rain,snowfall,weather_code,cloud_cover,wind_speed_10m,snow_depth,is_day
     &daily=temperature_2m_mean,precipitation_sum,rain_sum,snowfall_sum,weather_code,wind_speed_10m_max
     &timezone=auto
   ```
   - Échantillonne l'heure représentative de mi-journée ski (`12:00` locale du jour cible, repli sur `daily[targetDate]`) pour la température, la nébulosité, le vent et le `weather_code` ; sélectionne la hauteur de neige au sol non nulle du jour (`snowDepthCm`), somme `hourly.snowfall` sur les 24 h et 72 h précédentes (`freshSnow24hCm` / `freshSnow72hCm`), et combine le taux horaire midi et les cumuls journaliers (`snowfall_sum`, `rain_sum`) afin que les journées de chute de neige ou pluie historiques déclenchent fidèlement les précipitations 3D.

### `REQ-LIVE-03` — Calcul de la Limite Pluie-Neige, Température Station & Codes WMO

Module TypeScript pur `apps/viewer/src/weather/liveWeather.ts` (testable unitairement) :

1. **Calcul déterministe de la limite pluie-neige (`rainSnowLineM`)** :
   - **Cas 1 (prioritaire — `freezing_level_height` fourni et fini)** :
     $$\text{rainSnowLineM} = \text{clamp}\!\big(\text{freezing\_level\_height\_m} - 250.0,\; 0.0,\; 5500.0\big)$$
     *(Décalage météorologique alpin standard de `-250 m` entre l'isotherme 0 °C et la limite pluie-neige effective.)*
   - **Cas 2 (repli Archive / absence de `freezing_level_height`)** :
     Dérivation adiabatique cohérente avec la constante Snowline `ADIABATIC_LAPSE_RATE = 0.0065 °C/m` (`specs/01`, `REQ-STD-07`) :
     $$z_{0^\circ\text{C}} = z_{\text{grid\_open\_meteo}} + \frac{T_{2\text{m}}}{0.0065}, \qquad \text{rainSnowLineM} = \text{clamp}\!\big(z_{0^\circ\text{C}} - 250.0,\; 0.0,\; 5500.0\big)$$
2. **Température affichée à l'altitude de la station (`P50`)** :
   $$T_{\text{station,P50}} = T_{2\text{m}} - 0.0065 \cdot (z_{\text{P50}} - z_{\text{grid\_open\_meteo}})$$
   *(Le tooltip expose la valeur brute `T_2m` et l'altitude de maille `z_grid_open_meteo` pour transparence méthodologique complète.)*
3. **Classification WMO (`weather_code`) & intensité de précipitations** :

| Codes WMO | Catégorie | Libellé FR | Libellé EN | Icône | Effet particules 3D |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `0, 1` | `clear` | `Grand beau` | `Clear sky` | `☀️` / `🌙` | Aucune |
| `2, 3` | `cloudy` | `Nuageux` | `Cloudy` | `⛅` / `☁️` | Aucune |
| `45, 48` | `fog` | `Brouillard` | `Fog` | `🌫️` | Brume légère |
| `51–67, 80–82` | `rain` | `Pluie` *(ou `Neige en altitude` si sommet > LPN)* | `Rain` *(or `Mountain snow`)* | `🌧️` / `🌨️` | **Neige au-dessus de `rainSnowLineM` + Pluie en dessous** |
| `71–77, 85, 86` | `snow` | `Neige` | `Snowfall` | `❄️` | **Flocons au-dessus de `rainSnowLineM`** (+ pluie si pied < LPN) |
| `95, 96, 99` | `storm` | `Tempête / Orage` | `Storm` | `⛈️` | Précipitation intense scindée à `rainSnowLineM` |

- Intensité normalisée `precipIntensity ∈ [0, 1]` :
  $$\text{precipIntensity} = \text{clamp}\!\left(\max\!\left(\frac{\text{snowfall\_cm\_h}}{3.0},\; \frac{\text{rain\_mm\_h}}{6.0},\; \frac{\text{precip\_mm\_h}}{6.0},\; I_{\text{wmo}}\right),\; 0.0,\; 1.0\right)$$
  où $I_{\text{wmo}}$ vaut `0.35` (précipitation légère), `0.65` (modérée), `1.0` (forte) ou `0.0` (sec) afin d'assurer un rendu cohérent même sur les archives journalières.

### `REQ-LIVE-04` — Rendu Individuel par Maquette (LPN Propre + Particules 3D + Fiche Météo)

1. **Limite Pluie-Neige indépendante par maquette** :
   - Lorsque `liveWeatherEnabled` est actif, **chaque maquette** sur `/compare-3d` (comme sur `/explore/:slug`) applique sa **propre** `rainSnowLineM` :
     - Shader terrain (`terrainMat.uniforms.uSnowlineEnabled = 1`, `uSnowlineM = wx.rainSnowLineM`) ;
     - Couleurs pistes (`updateRunColors(colorBy, true, wx.rainSnowLineM)`) ;
     - Cadre périmétrique en fil de fer cyan pointillé (`localSnowRim: THREE.LineLoop`) strictement limité au bord extérieur du socle de chaque maquette (zéro voile plein masquant la montagne, cf. `REQ-LIVE-06`), permettant de comparer visuellement des stations soumises à des masses d'air radicalement différentes (ex. *Zermatt* vs *La Clusaz* vs *Niseko United*) ;
     - Recalcul automatique en direct du **`%` de surface damée survivante** au-dessus de la LPN propre à chaque station.
2. **Système de Particules Météo 3D par Maquette (`apps/viewer/src/three/weatherParticles.ts`)** :
   - Enfant de `diorama.contentGroup` (suit automatiquement l'orientation, l'échelle 1:1 et `exag`).
   - **Flocons de neige 3D (`THREE.Points`, 1 *draw call* max par maquette active)** :
     - Nombre de particules proportionnel à `precipIntensity` : `300` (faible) à **`1 200` max** par maquette (`<= 4 800` au total pour 4 maquettes).
     - Sprite rond doux généré en GLSL `gl_PointCoord` (zéro texture externe), dérive sinusoïdale modulée par `wind_speed_10m`.
     - Strictement confinés **au-dessus de `rainSnowLineM`** (tout flocon atteignant `rainSnowLineM` ou le sol disparaît et réapparaît au-dessus des crêtes).
   - **Filets de pluie 3D inclinés (`THREE.LineSegments`, 1 *draw call* max si `terrain_min_y_m < rainSnowLineM` et précipitation active)** :
     - `150` à **`600` segments max** par maquette, bleu-argent translucides (`#7dd3fc`, opacité `0.42`), inclinés selon `wind_speed_10m`.
     - Strictement confinés **entre `terrain_min_y_m` et `rainSnowLineM`** — il neige au sommet et il pleut en vallée sur la même montagne !
   - **Synchronisation douce d'ambiance** : à l'activation de `Vue Live`, si l'utilisateur n'a pas verrouillé manuellement une ambiance depuis l'activation, proposer/appliquer un éclairage cohérent avec la météo dominante (clair de jour → ensoleillé, `!is_day` → `night_ski`, couvert/précipitation/brouillard → brume `storm_powder`) ; tout choix manuel d'ambiance par l'utilisateur reste prioritaire.
3. **Pilule / Carte Météo Live par Station** :
   - Compacte, lisible en `tabular-nums`, respectant `units` (`metric`/`imperial`/`dual`) et `lang` (`fr`/`en`) :
     - Icône + condition (`Neige`, `Pluie`, `Grand beau`, `Nuageux`, `Brouillard`) ;
     - Température ajustée P50 (`°C` / `°F`) ;
     - Limite pluie-neige réelle (`m` / `ft`) + `%` de surface enneigée ;
     - Hauteur de neige au sol réelle (`snowDepthCm`, `cm` / `in` à l'altitude maille `gridElevM`) + cumul neige fraîche **`24 h` / `72 h`** (`freshSnow24hCm` / `freshSnow72hCm`, ex. `+12 cm / 24h · +28 cm / 72h`) ;
     - Vent (`km/h` / `mph`) + taux de précipitation si > 0 ;
     - Horodatage (`En direct · HH:MM` ou date historique formatée).
   - Affichée dans chaque carte station du panneau droit de `/compare-3d` (plus pastille synthétique dans l'étiquette flottante 3D) et dans l'en-tête d'inspecteur de `/explore/:slug`.

### `REQ-LIVE-05` — Mise en Cache, Attributions & Dégradation Gracieuse

1. **Politique de cache** :
   - **Temps réel (`Live Now`)** : cache mémoire + persistant (`wx:live:v1:${lat.toFixed(2)},${lon.toFixed(2)}`), **TTL strict `15 minutes`** (`900 000 ms`).
   - **Date historique (`YYYY-MM-DD < aujourd'hui`)** : **cache immuable** (`wx:hist:v1:${lat.toFixed(2)},${lon.toFixed(2)}:${date}`) en mémoire + IndexedDB / `localStorage` (éviction LRU au-delà de `120` entrées).
   - Déduplication des appels simultanés sur la même clé.
2. **Attribution obligatoire** : `Weather data by Open-Meteo.com (CC BY 4.0)` visible dans l'encart météo live et l'onglet Sources de `/methodology`.
3. **Dégradation gracieuse (hors ligne / HTTP 429 / timeout `8 s`)** :
   - Aucune exception non interceptée ; affichage d'un badge discret `"Météo indisponible (hors ligne / limite)"` / `"Weather unavailable (offline / rate-limited)"` avec bouton `[Réessayer]` / `[Retry]`, tout en laissant la scène 3D et le curseur manuel de limite pluie-neige pleinement opérationnels.

### `REQ-LIVE-06` — Visualisation Non Occlusive de la Limite Pluie-Neige & Distinction Stricte du Manteau Neigeux Réel au Sol (v1.3)

La **Limite Pluie-Neige (LPN)** caractérise uniquement la phase des *précipitations* (pluie vs neige qui tombe) et ne mesure en aucun cas l'enneigement réel présent au sol (`snowDepthCm`). La visualisation 3D et l'interface doivent rendre cette séparation immédiatement lisible sans jamais obstruer le relief :

1. **Suppression totale des plans translucides occlusifs (`localSnowPlane` / `snowPlane`)** :
   - Les nappes planes translucides (`PlaneGeometry` + `MeshBasicMaterial`) qui recouvraient l'intérieur du massif et masquaient vallées, villages et pistes sous la LPN sont **supprimées**.
2. **Isoligne topographique cyan lumineuse directement drapée sur le maillage 3D (`terrainShader.ts`)** :
   - La LPN (`uSnowlineM`) est tracée directement dans le fragment shader comme une **isoligne cyan nette et lumineuse (`#38bdf8`, épaisseur `2–3 px`, anti-aliasée par `fwidth(vElevM)`)** épousant exactement le relief.
   - Sous `uSnowlineM`, seule une nuance de surface très subtile est autorisée — aucune brume laiteuse ni désaturation lourde — garantissant une visibilité de `100 %` sur les pistes, bâtiments 3D et vallées.
3. **Cadre périmétrique altimétrique non occlusif (`localSnowRim: THREE.LineLoop`)** :
   - Chaque maquette affiche un fin **cadre rectangulaire pointillé cyan (`THREE.LineLoop` + `THREE.LineDashedMaterial`)** positionné **uniquement sur le pourtour extérieur du socle** à `y = snowlineM * WORLD_SCALE * exag` (zéro remplissage sur le massif), fournissant un repère horizontal d'altitude comparable entre maquettes voisines.
4. **Rendu distinct du Manteau Neigeux Réel au Sol (`snowDepthCm`) sur le terrain 3D & Consensus Multi-Modèles SSOT (v1.6.1)** :
   - **Consensus robuste sur 3 modèles (`computeRobustSnowDepthM`, zéro heuristique température/géographique)** : en mode `Live`, une unique requête Open-Meteo Forecast demande `&models=best_match,ecmwf_ifs025,icon_seamless` et calcule la **médiane statistique exacte** des valeurs horaires finies non négatives `[snow_depth_best_match, snow_depth_ecmwf_ifs025, snow_depth_icon_seamless]` (en cas de nombre pair, moyenne des deux valeurs centrales ; repli sur `hourly.snow_depth` si les clés suffixées sont absentes). Ce consensus universel élimine à la source les faux zéros d'un modèle régional isolé (ex. NOAA HRRR `gfs_hrrr` retournant `0.0 m` sur les Rocheuses américaines alors qu'ECMWF et ICON s'accordent sur `~27–28 cm`) ainsi que les biais grossiers d'un modèle global isolé (ex. ECMWF 25 km surestimant Zermatt ou Whistler), tout en préservant les hautes résolutions européennes (ICON-D2) et les vrais sols nus estivaux (`[0, 0, 0] → 0 cm`). L'archive historique (`Date`) repose sur ERA5-Land déjà exempt de ce défaut.
   - **Calibration physique optique & gradient altitudinal du manteau neigeux (`computeSnowpackVisualParams`, v1.6.4)** : le shader terrain expose trois uniformes dédiés, totalement découplés de `uSnowlineM` :
     - `uSnowpackActive` (`0.0` par défaut = rendu hivernal stylisé standard ; `1.0` = piloté par la hauteur réelle `snowDepthCm` fournie par `Vue Live` / `Date` / `Moy. Hiver`) ;
     - `uSnowpackCover` (`0.0` = sol nu .. `1.0` = manteau blanc continu), calibré selon une courbe optique sous-linéaire physiquement réaliste :
       $$\text{cover} = \min\!\left(1.0,\; \left(\frac{\max(0,\;\text{snowDepthCm})}{25.0}\right)^{0.72}\right)$$
       (`0 cm → 0.0` sol nu estival ; `5 cm → 0.31` léger saupoudrage ; `12 cm → 0.59` neige en plaques ; `>= 25 cm → 1.0` manteau hivernal blanc continu) ;
     - `uSnowpackBaseM` (altitude de base estimée du manteau neigeux réel dérivée de `gridElevM` — ou repli `elevation_p50_m` — et `snowDepthCm` selon un gradient orographique hivernal réaliste de `~4 cm / 100 m`, soit **`25 m` par centimètre** de neige) :
       $$\text{baseM} = \begin{cases} z_{\max,\text{terrain}} + 500 & \text{si }\text{snowDepthCm} \le 0 \\ \max\!\big(0,\; z_{\text{ref}} - \min(\text{snowDepthCm},\; 200) \times 25.0\big) & \text{si }\text{snowDepthCm} > 0 \end{cases}$$
   - API `BuiltDiorama.setSnowpack(snowDepthCm: number | null, gridElevM?: number): void` (déléguant à `computeSnowpackVisualParams`) :
     - `null` restaure le rendu hivernal stylisé par défaut (`uSnowpackActive = 0.0`).
     - `0 cm` (ex. *Perisher* été austral) affiche `100 %` de versants alpins nus (`cover = 0.0`, `baseM = maxY + 500`) même dans les ambiances neigeuses (`bluebird_snow`, `alpenglow`, `storm_powder`, `night_ski`).
     - `5–12 cm` affiche un saupoudrage / manteau clairsemé (`cover ≈ 0.31–0.59`) au-dessus de `uSnowpackBaseM`.
     - `24–25+ cm` (ex. *Vail* `24 cm` @ `3 324 m` → `cover = 0.97`, `baseM = 2 724 m`) affiche un manteau hivernal blanc franc sur le haut et le milieu du massif avec transition naturelle en bas de vallée ; `>= 90–195 cm` (ex. *Les Trois Vallées*) couvre l'intégralité du relief (`baseM = 0`, `cover = 1.0`), indépendamment de l'isoligne cyan de LPN.

### `REQ-LIVE-07` — Ambiance Atmosphérique Automatique Individuelle par Maquette en `Vue Live` (v1.3.1)

Sur la table comparative `/compare-3d`, plusieurs stations affichées côte à côte appartiennent fréquemment à des fuseaux horaires et systèmes météorologiques opposés (ex. grand beau en milieu de journée en France, crépuscule au Japon, nuit enneigée au Canada). Une ambiance manuelle globale est donc physiquement incohérente en `Vue Live` :

1. **Verrouillage des ambiances météo/horaires manuelles dans le HUD en `Vue Live`** :
   - Lorsque `liveWeatherEnabled === true`, les 4 ambiances météo/horaires manuelles (`bluebird_snow`, `alpenglow`, `storm_powder`, `night_ski`) sont **désactivées (`disabled`)** dans le sélecteur HUD ; l'option active par défaut devient **`Ambiance Live (auto)` / `Live Atmosphere (auto)`**.
   - Les modes cartographiques/analytiques (`carto_alpine`, `aspect`, `hypsometry`) restent librement sélectionnables pendant `Vue Live`.
   - Couper `Vue Live` réactive immédiatement les 4 ambiances manuelles et restaure l'ambiance précédente.
2. **Détection locale Jour / Crépuscule (`±45 min`) / Nuit par station (`weatherApi.ts`)** :
   - La requête Open-Meteo temps réel (`timezone=auto`) inclut `daily=snowfall_sum,rain_sum,sunrise,sunset`.
   - `LiveWeatherSnapshot.isTwilight?: boolean` vaut `true` en mode `live` lorsque l'horodatage local `observedAtIso` se situe à **`±45 min`** du lever (`sunrise`) ou du coucher (`sunset`) solaire local de la station, et `false` pour les clichés historiques de mi-journée (`12:00`).
3. **Dérivation déterministe indépendante `inferMoodFromWeather(snapshot)` par maquette** :
   1. Si `snapshot.mode === 'live' && snapshot.isTwilight` → **`'alpenglow'`** (lumière rasante dorée-corail + chalets illuminés `0.55`).
   2. Sinon si `!snapshot.isDay` → **`'night_ski'`** (relief nocturne indigo profond éclairé au clair de lune + villages lumineux `0.95` ; les particules 3D de neige/pluie restent indépendantes).
   3. Sinon si `snapshot.condition` ∈ `{'snow', 'heavy_snow', 'storm', 'fog', 'rain'}` ou `snapshot.cloudCoverPct >= 80` → **`'storm_powder'`** (ciel couvert diffus et contraste renforcé).
   4. Sinon → **`'bluebird_snow'`** (grand beau ensoleillé).
4. **Rendu simultané côte à côte sur `/compare-3d`** :
   - Chaque maquette applique indépendamment son propre `diorama.setMood(inferMoodFromWeather(wx), lightTheme)` afin qu'une station de jour (`bluebird_snow`), une station au crépuscule (`alpenglow`) et une station de nuit (`night_ski`) s'affichent simultanément avec des contrastes terrain, socles, pistes et villages lumineux distincts sous un fond studio neutre lorsque les maquettes mélangent jour et nuit.

### `REQ-LIVE-08` — Sélecteur Climat 4 Modes (`Off` | `Live` | `Date` | `Moy. Hiver`) & Climatologie Hivernale Individuelle par Station (v1.3.1)

Une limite pluie-neige fixe identique sur toute la table 3D (ex. `2 000 m` commun entre Alpes, Japon et Canada) n'a pas de sens physique hors mode climatique réel. En 3D (`/compare-3d` et `/explore/:slug`), le contrôle climatique unifié expose **`ClimateDisplayMode = 'off' | 'live' | 'date' | 'winter_avg'`** :

1. **`off` (défaut)** : aucune coupe LPN ni surcouche manteau neigeux réel ; toutes les 5 ambiances manuelles sont déverrouillées.
2. **`live` (`⚡ Live`)** : météo temps réel Open-Meteo par station — LPN individuelle, hauteur de neige réelle au sol, particules 3D neige/pluie, ambiance Jour / Crépuscule / Nuit automatique individuelle (`REQ-LIVE-07`) ; les 4 ambiances météo/horaires manuelles sont verrouillées (`disabled`).
3. **`date` (`📅 Date`)** : date historique passée + raccourcis du dernier hiver (`getLastWinterDatePresets()` → **`15 déc.`**, **`15 janv.`**, **`15 févr.`**, **`15 mars`**) + sélecteur `<input type="date">` — LPN individuelle, neige réelle au sol, météo diurne automatique individuelle ; les 4 ambiances météo/horaires manuelles sont verrouillées (`disabled`).
4. **`winter_avg` (`❄ Moy. Hiver` / `❄ Winter Avg`)** : climatologie hivernale moyenne individuelle par station (`WinterAverageSnapshot`) — **sans** particules d'averse et avec **toutes les 5 ambiances manuelles déverrouillées** :
   - **Contrat `WinterAverageSnapshot`** (`apps/viewer/src/types.ts`) :
     `{ slug, lat, lon, gridElevM, p50ElevM, seasonsCount, meanWinterTempGridC, meanWinterTempP50C, meanRainSnowLineM, meanSnowDepthCm, meanSeasonSnowfallCm, daysSnowDepthGt30cm, source: 'pack_era5' | 'open_meteo_archive', fromCache }`.
   - **Fast-path `pack_era5` (`0 ms`, zéro réseau)** : si `manifest.metrics.snow` (`SnowClimatology`) est présent dans le pack 3D, calcule instantanément `meanRainSnowLineM = clamp(gridElevM + winter_temp_mean_c / 0.0065 - 250, 0, 5500)`, `meanWinterTempP50C`, `meanSeasonSnowfallCm`, `daysSnowDepthGt30cm` et une estimation prudente de `meanSnowDepthCm`.
   - **Repli universel `open_meteo_archive` (tous les 4 173 domaines mondiaux)** : 1 requête Open-Meteo Archive (`daily=temperature_2m_mean,snowfall_sum` + `hourly=snow_depth`, `timezone=auto`) couvrant les **3 derniers hivers complets** selon l'hémisphère (**hémisphère Nord `lat >= 0` : 1er déc. – 31 mars** ; **hémisphère Sud `lat < 0` : 1er juin – 30 sept.**), avec cache immuable mémoire + `localStorage` (`snowline:wavg:v1:`).
   - Applique sur chaque maquette sa propre isoligne cyan LPN moyenne hivernale (`meanRainSnowLineM`), son propre manteau neigeux moyen au sol (`setSnowpack(avg.meanSnowDepthCm, avg.gridElevM)`), et ses cartes distinctes *LPN Moyenne Hivernale* vs *Enneigement Moyen Hivernal*.

---

## 6. Critères d'Acceptation & Matrice de Vérification (`SDD v1.2`)

### 6.1. Tests Automatisés Rust (`cargo test --workspace`)

| Exigence | Suite / Test attendu | Critère de succès |
| :--- | :--- | :--- |
| `REQ-GEO-00` | `snowline-export`: test `manifest.origin_lat` / `origin_lon` | Valeurs égales à `centered_proj.origin_lat_deg()` / `origin_lon_deg()` (`< 1e-9 deg`) ; désérialisation rétrocompatible d'un `manifest.json` pré-v1.2 sans `origin_lat`/`origin_lon`. |
| `REQ-GEO-00` | `snowline-core` & `snowline-normalize`: test `CatalogEntry` | `centroid_lat` / `centroid_lon` peuplés sur nouvelle normalisation ET rétro-remplis depuis `domain_json` pour une base SQLite héritée. |
| `REQ-GEO-00` | `cargo clippy --workspace --all-targets -- -D warnings` & `cargo fmt --check` | Zéro erreur, zéro avertissement ; schémas JSON régénérés cohérents. |

### 6.2. Tests Automatisés TypeScript (`npm run typecheck && npm run test && npm run build`)

| Exigence | Module & Cas de test (Vitest) | Critère de succès |
| :--- | :--- | :--- |
| `REQ-GEO-00` | `geo/enu.test.ts` — Vecteurs étalons multi-hémisphères (Les 3 Vallées, Zermatt, Vail, Niseko, Queenstown NZ) | Parité exacte `wgs84ToEnu` / `enuToWgs84` avec `snowline_core::EnuProjector` (`< 1e-6 m`), aller-retour `< 1e-9 deg`, co-enregistrement `< 0.5 m` sur bloc `35 km`, parité `sampleHeightmapBilinear`. |
| `REQ-BLD-02..03` | `three/buildings.test.ts` — Parsing Overpass, hauteurs, toits, budget | Hauteurs (`height` m/ft, `building:levels`, défauts `10.5 m` hôtel / `7.5 m` chalet), simplification RDP, classification `pitched`/`flat`, fondation `-2 m`, plafond `2 500` bâtiments priorisés par proximité pistes/remontées, sortie en **1 seule `BufferGeometry`** (`1 draw call`). |
| `REQ-GEO-03` | `geo/proximity.test.ts` — Calculateur *Ski-in / Ski-out* | Distance 2D segment exacte, badges (`< 100 m` → `Ski-in / Ski-out`, `100..350 m` → `Walkable`, `> 350 m` → `Shuttle`), $\Delta z$ sol-à-sol hors offset `+3 m`, distance aux gares de remontée (et non milieu de câble), statut `above`/`below` limite pluie-neige. |
| `REQ-LIVE-02..03, 05` | `weather/liveWeather.test.ts` — Météo, LPN, WMO & Cache | `freezing_level_height - 250 m`, repli adiabatique `z_grid + T / 0.0065 - 250 m`, température ajustée `P50`, mapping complet WMO `0..99`, séparation altitude neige/pluie, TTL `15 min` live vs cache immuable historique. |
| `REQ-BLD-05` | `services/buildingsApi.test.ts` — Fast-path `buildings.json`, grappes villageoises & 3 miroirs | Hit `/packs/{slug}/buildings.json` (`source: 'pack'`, `fromCache: false`, garde `content-type`), repli Overpass `<= 6` boîtes `1,2 km × 1,2 km` (`< 10 km²`), concurrence `1`, bascule 3 miroirs & backoff `429`/`504`. |
| `REQ-LIVE-06` | `three/threeEngine.test.ts` — Isoligne LPN non occlusive, `computeSnowpackVisualParams` & `setSnowpack` | Présence de `localSnowRim` (`THREE.LineLoop` pointillé, aucun plan translucide occlusif), isoligne cyan `fwidth()` dans `terrainShader.ts`, calibration physique `computeSnowpackVisualParams` (`cover = min(1, (depth/25)^0.72)`, gradient `25 m/cm`) et transitions uniformes `uSnowpackActive` / `uSnowpackCover` / `uSnowpackBaseM` sur les 5 régimes (`null`, `0 cm` Perisher été, `5 cm` saupoudrage, `24 cm` Vail hiver, `195 cm` Les Trois Vallées). |
| `REQ-LIVE-07` | `services/weatherApi.test.ts` & `three/threeEngine.test.ts` — Ambiance Live auto par maquette | Requête `daily=snowfall_sum,rain_sum,sunrise,sunset` + `timezone=auto`, détection `isTwilight` à `±45 min` sur fuseaux horaires distincts, `inferMoodFromWeather` (`bluebird_snow` / `alpenglow` / `storm_powder` / `night_ski`), et maquettes côte à côte jour/crépuscule/nuit indépendantes (`uMood`, `uEmissiveStrength`, contraste pistes). |
| `REQ-LIVE-08` | `services/weatherApi.test.ts` — Moyenne hivernale (`pack_era5` & Open-Meteo NH/SH) & presets | `fetchWinterAverageClimate` (`pack_era5` 0 ms + Open-Meteo Archive 3 hivers NH Déc–Mars & SH Juin–Sept + cache immuable), `fetchBatchWinterAverageClimate`, et `getLastWinterDatePresets()` (`dec15`, `jan15`, `feb15`, `mar15`). |
| `REQ-3D-11..12` | `three/threeEngine.test.ts` — Socle stratifié, sommet skiable & isohypse laser opt-in `uHoverElevM` | Attribut `aElevM` sur `skirtMesh`, shader `createSkirtMaterial` (`uStrataBaseM`, `uHoverElevM`, strates `500/1000 m`), calcul exact `summitPointLocal` + `summitAnchorObj` rotatif/exag, et `setHoverElevation(elevM \| null)` synchronisé terrain + socle (`~1,5 px`, OFF par défaut). |
| `REQ-UX-01` / v1.2 | `state.test.ts` — Sérialisation URL | Aller-retour exact de `mood`, `buildings`, `live`, `liveDate` sans régression des paramètres v1.1. |

### 6.3. Vérification Visuelle Navigateur (Desktop `1280×800` & Mobile `390×844`)

- [ ] **Bâtiments 3D (`REQ-BLD-01..04`)** : OFF par défaut sur `/compare-3d` ; activables en 1 clic sur `/explore/:slug` et `/compare-3d` ; ancrés proprement sur les pentes (zéro bâtiment flottant grâce à la jupe `-2 m`, même à `exag = 1.8×`) ; fenêtres ambrées chaudes visibles en `alpenglow` et `night_ski` ; `1` seul *draw call* additionnel par domaine.
- [ ] **Géocodage & Carte Spatiale (`REQ-GEO-01..04`)** : recherche d'un hôtel ou rue réel dans `/explore/les-trois-vallees-fr` ou `/explore/zermatt-breuil-cervinia-ch` → balise 3D posée avec précision sur le village, caméra centrée en douceur, `Bâtiments 3D` activés automatiquement, carte affichant altitude exacte, piste la plus proche + badge `Ski-in / Ski-out`, gare de remontée la plus proche et position par rapport à la limite pluie-neige.
- [ ] **Ambiances & Textures Procédurales (`REQ-MOOD-01..03`)** : les 5 ambiances (`carto_alpine`, `bluebird_snow`, `alpenglow`, `storm_powder`, `night_ski`) ainsi que `aspect` et `hypsometry` basculent instantanément sans erreur WebGL ; micro-grain neigeux, crêtes rocheuses `> 36°–40°` et forêts de vallée lisibles ; pistes noires parfaitement contrastées sur `bluebird_snow`.
- [ ] **Météo Live & Date Historique (`REQ-LIVE-01..05`)** : OFF par défaut ; activation de `Vue Live` sur `/compare-3d` (2–4 stations simultanées) + bascule vers une date hivernale (ex. `15 janv.`) → chaque maquette affiche sa propre coupe pluie-neige, son `%` survivant actualisé, sa fiche météo compacte et ses particules 3D (flocons au-dessus de la LPN, pluie en dessous).
- [ ] **Qualité & Responsive** : `0` erreur console, `0` promesse rejetée non gérée, HUD & cartes lisibles sans chevauchement sur desktop **`1280×800`** et mobile **`390×844`**, fluidité maintenue à `60 FPS` cible.
