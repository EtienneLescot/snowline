# 01 — Modèle de Données Canonique & Standards de Mesure

**Statut** : Validé v1.3.2  
**Version du schéma** : `canonical-v1`  
**Dépendances** : [00-constitution.md](00-constitution.md)

---

## 1. Objectif

Définir le **modèle de données canonique** de Snowline ainsi que les **formules mathématiques exactes** des standards scientifiques de mesure — en particulier les deux standards propriétaires ouverts de Snowline (**`Snowline-Surf v1`** surfacique et **`Snowline-Lin v1`** linéaire utile 3D) — qui permettent de comparer objectivement et mondialement les domaines skiables sans dépendre des déclarations commerciales.

Toutes les quantités internes sont exprimées en **unités SI** (`m`, `m²`, `deg`, `s`, `°C`, `cm` pour la neige explicitement suffixé).

---

## 2. Entités Canoniques (`REQ-DATA-*`)

### `REQ-DATA-01` — Hiérarchie Domaine Skiable à 3 niveaux (`SkiDomain`)

Snowline distingue explicitement **3 niveaux hiérarchiques** afin de ne jamais mélanger des périmètres incomparables :
1. **`Sector` / `SubResort`** (Secteur ou station unitaire skis aux pieds, ex. *Méribel*, *Les Grands Montets*, *La Clusaz*).
2. **`LinkedArea`** (Domaine relié **skis aux pieds / par remontées**, ex. *Les 3 Vallées*, *Tignes–Val d'Isère*, *Sella Ronda*).
3. **`RegionalPass`** (Agrégat / forfait régional regroupant plusieurs secteurs **non reliés skis aux pieds**, ex. *Chamonix Mont-Blanc Unlimited*, *Dolomiti Superski*).

Un domaine autonome sans parent ni enfant porte `kind: Standalone` (équivalent opérationnel d'un `LinkedArea` unitaire). Les domaines **transfrontaliers** (ex. *Zermatt / Cervinia*, *Portes du Soleil*, *Via Lattea*) conservent la liste complète de leurs pays dans `countries`.

```text
SkiDomain {
  id: DomainId,                       // Identifiant canonique stable (ex. "osd:<hash>")
  slug: String,                       // Slug URL unique (ex. "les-3-vallees-fr")
  name: String,                       // Nom principal normalisé
  aliases: Vec<String>,               // Noms locaux, traductions, anciens noms
  kind: DomainKind,                   // Standalone | SubResort | LinkedArea | RegionalPass
  parent_domain_ids: Vec<DomainId>,   // Un secteur peut appartenir à un LinkedArea ET à un RegionalPass
  child_domain_ids: Vec<DomainId>,    // Sous-secteurs / sous-stations si LinkedArea ou RegionalPass
  status: OperatingStatus,            // Operating | Planned | Abandoned | Disused | Unknown
  activities: Vec<Activity>,          // Downhill | Nordic | Backcountry | Sled | Snowpark
  run_convention: RunConvention,      // Europe | NorthAmerica | Japan | Unknown
  primary_country_iso2: Option<String>, // Pays majoritaire par longueur de pistes (ex. "FR")
  countries: Vec<String>,             // Tous les pays traversés (ex. ["FR", "CH"] pour Portes du Soleil)
  regions: Vec<String>,               // Codes ISO 3166-2 traversés (ex. ["FR-73", "FR-74"])
  country_names: Vec<String>,
  region_names: Vec<String>,
  locality: Option<String>,
  centroid: GeoPoint,                 // { lon, lat, elev_m } WGS84
  bbox: GeoBBox,                      // [min_lon, min_lat, max_lon, max_lat]
  span_max_m: f64,                    // Plus grande dimension métrique horizontale max(width_x, depth_z)
  is_single_block_3d_eligible: bool,  // true si span_max_m <= 40_000.0 (MAX_SINGLE_BLOCK_3D_SPAN_M, critère purement spatial)
  footprint_wkb: Option<Vec<u8>>,     // Polygone/MultiPolygone d'emprise
  viewport_hint: Option<ViewportHint>,// Orientation optimale (bearing, width_m, height_m)
  external_ids: ExternalIds,          // osm_ids[], skimap_ids[], wikidata_id, websites[]
  updated_at: DateTime<Utc>,
}
```

### `REQ-DATA-02` — Piste (`SkiRun`)

```text
SkiRun {
  id: RunId,
  domain_ids: Vec<DomainId>,          // Une piste peut appartenir à une station + son domaine relié
  name: Option<String>,
  ref_code: Option<String>,           // Numéro / code piste (ex. "34", "A")
  activity: Activity,                 // Downhill (principal pour standards alpins), Nordic, Sled...
  difficulty_raw: DifficultyRaw,      // Novice | Easy | Intermediate | Advanced | Expert | Freeride | Extreme | Unknown
  difficulty_convention: RunConvention,
  difficulty_normalized: DifficultyTier, // T1_Beginner | T2_Easy | T3_Intermediate | T4_Advanced | T5_Expert | T6_Extreme
  grooming: GroomingType,             // Classic | Backcountry | Moguls | SkierPacked | Unknown
  is_patrolled: Option<bool>,
  is_lit: Option<bool>,
  is_gladed: Option<bool>,
  is_oneway: Option<bool>,
  snowmaking: Option<bool>,
  is_area_polygon: bool,              // true si représentée en polygone surfacique dans OSM
  explicit_width_m: Option<f64>,      // Tag OSM `piste:width` si présent
  geometry_3d: LineString3D,          // Coordonnées [lon, lat, z_m] orientées dans le sens descendant (z_start >= z_end)
  was_reversed_during_norm: bool,     // true si la géométrie OSM source était numérisée de bas en haut
  polygon_area_m2: Option<f64>,       // Surface exacte si géométrie Polygon dans la source
  elevation_profile: Vec<f32>,        // Altitudes échantillonnées à pas régulier (<= 25 m) dans le sens descendant
  profile_step_m: f32,
  // Métriques calculées par piste
  length_2d_m: f64,
  length_3d_m: f64,
  effective_length_3d_m: f64,         // Longueur 3D pondérée segment par segment après dédoublonnage Snowline-Lin v1
  groomed_surface_3d_m2: f64,         // Contribution surfacique développée 3D (avant union inter-pistes)
  elevation_max_m: f64,
  elevation_min_m: f64,
  vertical_drop_m: f64,               // Descente nette cumulée (uniquement segments descendants)
  vertical_gain_m: f64,               // Remontée éventuelle (faux-plats / liaisons)
  slope_mean_deg: f64,                // Pente moyenne globale arctan(drop / len_2d)
  slope_p90_deg: f64,                 // 90e percentile des pentes par tronçon de 50 m
  slope_max_50m_deg: f64,             // Pente maximale soutenue sur une fenêtre glissante de 50 m
  aspect_deg: f64,                    // Orientation dominante du versant [0, 360) (0 = Nord)
  is_catwalk_suspect: bool,           // Heuristique : pente moyenne < 3.5° ou ratio plat élevé
  overlap_factor: f64,                // Ratio moyen effective_length_3d_m / length_3d_m dans [0.0, 1.0]
  sources: Vec<SourceRef>,
}
```

### `REQ-DATA-03` — Remontée Mécanique (`SkiLift`)

```text
SkiLift {
  id: LiftId,
  domain_ids: Vec<DomainId>,
  name: Option<String>,
  ref_code: Option<String>,
  lift_type: LiftType,                // CableCar | Gondola | ChairLift | MixedLift | DragLift | TBar | Platter | MagicCarpet | Funicular | Train | Other
  detachable: Option<bool>,
  bubble: Option<bool>,
  heating: Option<bool>,
  occupancy: Option<u16>,             // Personnes par véhicule (ex. 6 pour TSD6)
  capacity_pph: Option<u32>,          // Débit horaire personnes/heure
  duration_s: Option<u32>,
  speed_mps: Option<f32>,
  start_year: Option<u16>,
  geometry_3d: LineString3D,
  length_3d_m: f64,
  elevation_min_m: f64,
  elevation_max_m: f64,
  vertical_rise_m: f64,
  vtmh: Option<f64>,                  // Vertical Transport Meters/Hour = capacity_pph * vertical_rise_m
  sources: Vec<SourceRef>,
}
```

### `REQ-DATA-04` — Séparation stricte Mesuré / Estimé / Déclaré (`Provenance`)

Toute métrique agrégée au niveau domaine suit le modèle de traçabilité :

```text
MetricValue<T> {
  value: T,
  unit: String,                       // "m", "km", "ha", "acres", "deg", "cm", "ratio"
  certainty: Certainty,               // Measured | Estimated | Claimed
  method_id: String,                  // ex. "snowline_surf_v1", "snowline_lin_v1", "osm_raw_3d_v1", "era5_land_10y_v1"
  source_ids: Vec<String>,            // ex. ["openskidata:2026-12-29", "aws-terrarium:z12"]
  observed_at: DateTime<Utc>,
  notes: Option<String>,              // Limites éventuelles (ex. "ERA5 cell elev 1869m vs domain mean 2240m")
}
```

---

## 3. Spécification mathématique des Standards de Mesure (`REQ-STD-*`)

> **Convention de projection locale** : avant tout calcul de distance, surface, buffer ou pente sur un domaine, les coordonnées WGS84 `(lon, lat)` sont projetées dans un repère métrique local **ENU (East-North-Up)** ou **Azimuthal Equidistant** centré sur le centroïde du domaine `(lon_0, lat_0)` sur l'ellipsoïde WGS84 (précision < 0,05 % sur un rayon de 50 km, sans artefact de bord de fuseau UTM).

### `REQ-STD-01` — Standard Linéaire Brut (`raw_centerline_2d_m` et `raw_centerline_3d_m`)

Pour chaque piste alpine (`activity == Downhill`, `status == Operating`), décomposée en sommets projetés $P_i = (x_i, y_i, z_i)$ :

- **Longueur projetée 2D** :
  $$L_{2D} = \sum_{i=1}^{n-1} \sqrt{(x_{i+1} - x_i)^2 + (y_{i+1} - y_i)^2}$$
- **Longueur développée 3D (topographique)** :
  $$L_{3D} = \sum_{i=1}^{n-1} \sqrt{(x_{i+1} - x_i)^2 + (y_{i+1} - y_i)^2 + (z_{i+1} - z_i)^2}$$

La somme brute sur un domaine correspond au total sans dédoublonnage (comparable à la statistique native OpenSkiData).

### `REQ-STD-02` — Standard Linéaire Utile 3D : **`Snowline-Lin v1`** (`effective_linear_3d_m`)

> **Nom UI** : *Longueur utile 3D (`Snowline-Lin`)* — inspiré de la rigueur de mesure sur ligne centrale (méthodologie FIANET / Christoph Schrahe), formalisé et rendu 100 % reproductible sur géométries ouvertes.

**Pré-traitement d'orientation** : avant tout calcul, si l'altitude moyenne des 2 premiers sommets est inférieure à celle des 2 derniers (`z_start < z_end`), la `LineString` et son `elevationProfile` sont inversés (`was_reversed_during_norm = true`) afin de garantir une orientation descendante homogène.

**Algorithme déterministe `snowline_lin_v1`** :
1. **Décomposition par catégorie d'usage** : les pistes alpines (`activity == Downhill`) sont réparties en 3 sous-couches mutuellement exclusives et empilables :
   - `groomed_ski_m` : pistes damées/préparées hors chemins de liaison plats ;
   - `catwalk_connector_m` : tronçons de liaison plats identifiés (`pente locale < 3.5°` sur au moins `150 m` consécutifs) ;
   - `ski_route_freeride_m` : itinéraires non damés / `grooming == Backcountry` / `difficulty == Freeride`.
   - Par défaut, le chiffre principal **`effective_linear_3d_m`** correspond à `groomed_ski_m + catwalk_connector_m` (total damé dédoublonné), tandis que `effective_linear_pure_ski_3d_m` (`groomed_ski_m` seul) et `effective_linear_with_routes_3d_m` (avec itinéraires) sont toujours exposés en parallèle.
2. **Découpage en micro-segments** : ré-échantillonner chaque piste en micro-segments de longueur cible $s = 25\,\text{m}$ (vecteur directeur unitaire $\vec{u}_k$, milieu $M_k$).
3. **Indexation spatiale R-tree** (`rstar`) sur l'ensemble des micro-segments du domaine.
4. **Détection de chevauchement (Overlap) segment par segment** : deux micro-segments $A$ et $B$ issus de deux pistes distinctes sont considérés **physiquement confondus** si et seulement si :
   - distance planaire 2D entre leurs milieux/segments $< d_{\text{overlap}} = 15\,\text{m}$ ;
   - écart d'altitude $< \Delta z_{\text{overlap}} = 15\,\text{m}$ ;
   - directions quasi-parallèles : $|\vec{u}_A \cdot \vec{u}_B| \ge \cos(25^\circ) \approx 0.906$.
5. **Déduplication locale et déterministe** : si un micro-segment appartient à un groupe de $m$ micro-segments confondus, il reçoit le poids $w_k = 1 / m$. Ainsi, **deux pistes qui ne convergent que sur un front de neige final ne sont dédoublonnées que sur ce tronc commun**, leurs branches amont conservant $w_k = 1.0$. Le résultat est strictement invariant par permutation de l'ordre des pistes.
6. **Agrégation 3D (et 2D secondaire)** :
   $$L_{\text{Snowline-Lin},3D} = \sum_{k} w_k \cdot \| \Delta P_k \|_{3D}$$

> **Exigences de test** : deux pistes parallèles espacées de 5 m comptent `1.0×` ; espacées de 40 m comptent `2.0×` ; deux pistes en "Y" partageant les derniers 30 % comptent `1.7×` ; invariance stricte par permutation.

### `REQ-STD-03` — Standard Surfacique Universel : **`Snowline-Surf v1`** (`groomed_surface_3d_ha` & `active_terrain_ha`)

> **Nom UI** : *Surface Skiable (`Snowline-Surf`)* — standard propriétaire ouvert de Snowline conçu pour dépasser l'opposition entre kilomètres linéaires européens et *acres* déclaratifs nord-américains.

Snowline calcule et expose **trois couches surfaciques rigoureusement définies** sur une grille métrique locale ENU de pas **$5\,\text{m} \times 5\,\text{m}$** (éliminant mathématiquement tout double-comptage aux croisements et fronts de neige) :

1. **Surface Damée Normalisée 3D — `groomed_surface_3d_ha` (et `_acres`)** — *Étalon principal surfacique* :
   - Chaque piste damée ayant un polygone OSM (`area=yes`) valide rasterise son polygone exact (`Measured`).
   - **Garde-fou d'intégrité des polygones OSM (*OSM Polygon Sanity Guard*, `is_valid_groomed_run_polygon`)** : afin d'empêcher que des périmètres entiers de stations, des *bowls* géants non damés ou des zones forestières freeride mal étiquetés dans `runs_multipolygon` (ex. *Borovets*, *Dobrinishte*, *Nekoma*, *Sheregesh*) ne corrompent `groomed_surface_3d_ha`, tout polygone est **exclu** de la grille damée dès qu'une des conditions suivantes s'applique :
     - zone boisée ou hors-piste/freeride : `run.is_gladed == Some(true)` ou `is_ski_route_or_freeride(run)` ;
     - surface planaire 2D d'un polygone unique $A > 60{,}0\,\text{ha}$ ;
     - largeur effective de corridor $W_{\text{eff}} = \frac{2 \cdot A_{\text{m}^2}}{P_{\text{m}}} > 180{,}0\,\text{m}$ **et** $A > 20{,}0\,\text{ha}$ (rejette les enveloppes de domaine et *bowls* tout en préservant les fronts de neige débutants jusqu'à `20 ha` et les boulevards larges jusqu'à `180 m`) ;
     - polygone non attribué : `difficulty_normalized == Unknown && grooming == Unknown && A > 15.0 ha`.
   - En amont dans le pipeline d'ingestion `runs_multipolygon`, les polygones purement assimilables à un périmètre de station ($A > 60{,}0\,\text{ha}$ quels que soient les tags, ou `difficulty == Unknown && grooming == Unknown && A > 15.0 ha`) sont écartés avant la création d'une piste synthétique 2 points afin de ne gonfler ni `downhill_run_count`, ni la longueur utile, ni le dénivelé continu.
   - Chaque piste damée en `LineString` rasterise un corridor de largeur $W$ :
     - `explicit_width_m` si le tag OSM `piste:width` est renseigné (`Measured`) ;
     - sinon modèle de largeur calibré **`width_model_v1`** (`Estimated`) : verte/bleue damée `30 m`, rouge `25 m`, noire `20 m`, chemin/catwalk suspect `6 m` (itinéraires non damés exclus de cette couche).
   - **Correction topographique de surface 3D développée** : chaque cellule de la grille ENU ($25\,\text{m}^2$ au sol) couverte par au moins une piste damée contribue à la surface réelle développée sur la pente :
     $$A_{\text{cell},3D} = \frac{25\,\text{m}^2}{\cos(\theta_{\text{cell}})}$$
     où $\theta_{\text{cell}}$ est l'angle de pente local issu du MNT (borné à $60^\circ$ pour éviter toute divergence numérique). La projection horizontale 2D (`groomed_surface_2d_ha`) est également enregistrée.
   - Indicateur de transparence obligatoire : `measured_polygon_coverage_pct` (part de la surface issue de géométries polygonales/largeurs mesurées vs largeur modélisée `width_model_v1`).

2. **Terrain Skiable Actif — `active_terrain_ha` (et `_acres`)** — *Étalon universel comparable aux "Skiable Acres"* :
   - Calculé sans aucune déclaration commerciale :
     1. Buffer topographique contrôlé de rayon $R = 150\,\text{m}$ autour de toutes les pistes alpines (damées + ski-routes/freeride) et de l'enveloppe des secteurs reliés par remontées (concave hull $\alpha = 300\,\text{m}$) ;
     2. **Masque topographique MNT** : chaque cellule de $10\,\text{m} \times 10\,\text{m}$ n'est retenue que si sa pente réelle sur MNT est skiable ($\theta \in [4^\circ, 55^\circ]$) — excluant objectivement barres rocheuses verticales, lacs et fonds de vallée plats non skiables !
   - Statut : `Estimated` (`method_id: "snowline_surf_active_v1"`). Permet de comparer directement l'ampleur spatiale réelle d'un *bowl* du Colorado, d'un domaine hors-piste japonais et d'un grand domaine alpin français.

3. **Emprise brute du domaine — `domain_footprint_km2`** : surface de l'enveloppe géographique totale englobant les infrastructures du domaine (utile pour mesurer l'étalement spatial sur la Table 3D).

> Conversion exacte vers les unités impériales à la couche présentation : $1\,\text{ha} = 10\,000\,\text{m}^2 = 2.4710538\,\text{acres}$.

### `REQ-STD-04` — Standard Altitude, Dénivelé & Hypsométrie

Le couple simpliste `(altitude_min, altitude_max)` est souvent trompeur (un téléphérique montant à un glacier avec une seule piste, ou une piste de retour vallée rarement enneigée). Snowline calcule :

1. **Bornes réelles skiables** : `elevation_min_m` et `elevation_max_m` calculées sur les pistes alpines (et séparément sur les remontées).
2. **Amplitude verticale totale** : $\Delta Z_{\text{total}} = z_{\max} - z_{\min}$.
3. **Plus long dénivelé continu skiable (`max_continuous_vertical_drop_m`)** :
   - Construction d'un **graphe orienté acyclique (DAG)** de skiabilité : deux pistes $r_1 \to r_2$ sont connectées si la fin (ou un sommet) de $r_1$ se trouve à $< 35\,\text{m}$ en 2D d'un sommet de $r_2$ avec perte d'altitude (ou faux-plat $\le 5\,\text{m}$).
   - Calcul du plus grand dénivelé $z_{\text{start}} - z_{\text{end}}$ atteignable sans emprunter de remontée mécanique (et la piste/chaîne associée).
4. **Courbe Hypsométrique (`hypsometry_bins`)** : répartition de la surface damée (`groomed_surface_3d_ha`) et de la longueur utile (`effective_linear_3d_m`) par tranches d'altitude de **200 m** (`[800-1000)`, `[1000-1200)`, …, `[3600-3800)`).
5. **Altitudes caractéristiques pondérées par les pistes** :
   - `elevation_weighted_mean_m` : altitude moyenne pondérée par la longueur des pistes ;
   - `elevation_p10_m`, `elevation_p50_m` (médiane du domaine skiable), `elevation_p90_m` ;
   - `pct_pistes_above_2000m`, `pct_pistes_above_2500m` : indicateurs immédiats de résilience climatique.
6. **Rose des expositions (`aspect_distribution`)** : part des kilomètres de pistes orientés dans les 8 secteurs cardinaux (`N, NE, E, SE, S, SW, W, NW`), calculée à partir du gradient du MNT / orientation des segments — essentiel pour évaluer la qualité et la tenue de la neige (un versant Nord à 1800 m conserve souvent mieux la neige qu'un versant Sud à 2300 m).

### `REQ-STD-05` — Standard Pentes Réelles & Difficulté Objective

Les couleurs de pistes varient fortement selon les pays (une bleue autrichienne peut correspondre à une rouge française ; les US utilisent vert/bleu/noir/double-noir sans rouge).

- Pour chaque piste, à partir de `elevationProfile` (résolution $\le 25\,\text{m}$), Snowline calcule les pentes locales sur une fenêtre glissante de **50 m** ($\theta = \arctan(\Delta z / \Delta d_{2D})$ en degrés et en `%` : $p\% = 100 \cdot \tan\theta$).
- **Distribution objective des pentes du domaine** : % des km de pistes dans les tranches universelles :
  - Doux (`< 10°` / `< 17.6%`)
  - Modéré (`10°–18°` / `17.6%–32.5%`)
  - Soutenu (`18°–26°` / `32.5%–48.8%`)
  - Raide (`26°–35°` / `48.8%–70%`)
  - Extrême (`> 35°` / `> 70%`)
- **Indice de sévérité de cotation** : comparaison entre la couleur officielle locale et la pente P90 mesurée, permettant de repérer les stations qui "sur-cotent" ou "sous-cotent" leurs pistes.

### `REQ-STD-06` — Puissance des Remontées (`VTMH` & Modernité)

- Nombre de remontées par catégorie (`cable_car`, `gondola`, `chair_lift`, `drag_lift`, `magic_carpet`…).
- Part des remontées rapides/débrayables (`pct_fast_lifts`).
- **VTMH (Vertical Transport Meters per Hour)** : $\sum \text{capacity\_pph} \times \text{vertical\_rise\_m}$ (et couverture `%` des remontées disposant d'un débit renseigné ; si manquant, estimation optionnelle marquée `Estimated` selon le type et l'occupancy).
- **Ratio densité / confort** : `groomed_ha_per_lift`, `effective_km_per_lift` et `vtmh_per_groomed_ha`.

### `REQ-STD-07` — Climatologie Neige & Fiabilité Historique (`snow_climatology`)

À partir de la réanalyse **ECMWF ERA5-Land** (via Open-Meteo Archive API) sur une fenêtre glissante standard de **10 hivers complets** (1er nov. au 30 avr. hémisphère Nord ; 1er mai au 31 oct. hémisphère Sud) :

- **Stratégie de sondage altitudinal** :
  - Domaines à amplitude $\le 1\,000\,\text{m}$ : sondage au centroïde pondéré des pistes (`mid`).
  - Domaines à fort dénivelé ($> 1\,000\,\text{m}$) : **3 points de sondage** géographiques distincts situés respectivement sur le bas du domaine (`base`, autour de `P10`), le cœur du domaine (`mid`, autour de `P50`) et le secteur haut (`summit`, autour de `P90`), dédupliqués si deux points tombent dans la même cellule ERA5-Land ($0.05^\circ$).
- **Double affichage transparent obligatoire** :
  1. **Valeurs brutes ERA5-Land (`raw`)** :
     - `season_snowfall_mean_cm`, `season_snowfall_p20_cm`, `season_snowfall_p80_cm` ;
     - `days_snow_depth_gt_30cm`, `days_snow_depth_gt_50cm` ;
     - `winter_temp_mean_c` (déc.–mars / juin–sept.) ;
     - `era5_grid_elevation_m` et `elevation_bias_m = domain.elevation_p50_m - era5_grid_elevation_m`.
  2. **Valeurs ajustées à l'altitude médiane P50 (`adjusted_p50`, statut `Estimated`)** :
     - Température hivernale ajustée par gradient adiabatique standard :
       $$T_{\text{adj},P50} = T_{\text{raw}} - 0.0065 \cdot \Delta z_{\text{bias}}$$
     - Estimation ajustée des jours de neige / probabilité de précipitation solide (`adjusted_snow_days_30cm`, `adjusted_snowfall_mean_cm`) basée sur le reclassement pluie/neige journalier autour de l'isotherme $0^\circ\text{C}$ à partir des séries journalières `temperature_2m_mean` + précipitations, **clairement badgée `Estimé` et toujours affichée en regard des valeurs brutes ERA5**.
- **Couverture neige de culture** : `snowmaking_length_km` et `snowmaking_ratio_pct` (issu d'OpenSkiData/OSM).

### `REQ-STD-08` — Données Déclaratives Annexes (`ClaimedMetrics`, secondaire / Audit uniquement)

Les chiffres déclaratifs ou encyclopédiques éventuellement collectés (Wikidata, sources publiques tierces) sont stockés dans une table annexe `claimed_metrics` strictement isolée des classements principaux :
- Ils ne sont **jamais** utilisés comme critères de scoring ni affichés en valeur principale dans la Bible.
- Ils sont consultables uniquement sur demande dans l'écran **Méthodologie & Audit** (ou via l'outil MCP `audit_metric_discrepancy`) afin de documenter les écarts entre déclarations publiques et mesures géospatiales (`Snowline-Surf v1` / `Snowline-Lin v1` / dénivelé continu).

---

## 4. Moteur de Scoring Pondéré & Classement (`REQ-STD-09`)

Le moteur de classement dans `snowline-core` (partagé entre CLI, MCP et Viewer) prend en entrée :
- un ensemble de domaines filtrés (ex. `country == "FR"` ou mondial) ;
- un vecteur de critères pondérés `weights: Map<CriterionId, f64>` ($w_i \in [0, 100]$) ;
- une méthode de normalisation (`PercentileRank` par défaut, robuste aux valeurs extrêmes comme Les 3 Vallées ou Dolomiti Superski ; `MinMax` optionnel).

**Formule** :
$$S(d) = 100 \cdot \frac{\sum_{i \in \text{avail}(d)} w_i \cdot \text{norm}_i(d)}{\sum_{i \in \text{avail}(d)} w_i}$$

- **Gestion des données manquantes (`NA`)** : un critère manquant n'est jamais assimilé à `0` ; il est exclu du dénominateur et le score retourne un indicateur `data_completeness_pct` (et exclut optionnellement les domaines en dessous d'un seuil de complétude, ex. 70 %).
- **Profils (Presets) intégrés** :
  1. `balanced_explorer` (Équilibré : Surface damée `Snowline-Surf`, Longueur utile `Snowline-Lin`, dénivelé continu, altitude médiane P50, enneigement, variété de pentes)
  2. `vertical_and_steep` (Dénivelé continu, % pentes > 26°, altitude max, exposition Nord)
  3. `snow_sure` (Altitude P50, % pistes > 2000m, jours > 30 cm ERA5 ajusté, exposition Nord, neige de culture)
  4. `mega_domain` (Surface damée `Snowline-Surf`, Terrain skiable actif, Longueur utile `Snowline-Lin`, nombre de remontées, VTMH)
  5. `family_cruiser` (% pistes douces/modérées, altitude accessible, faible taux de liaisons/catwalks, confort remontées)
