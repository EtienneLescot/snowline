# 10 — Rendu Alpin v2 Haute Fidélité, Bâtiments Chalets, Vue 1ère Personne & Architecture Performance (SDD v1.7–v2.0)

**Statut** : Proposition d'architecture & feuille de route SDD (validable par phase)  
**Dépendances** : [00-constitution.md](00-constitution.md), [04-threejs-viewer-and-3d-pack.md](04-threejs-viewer-and-3d-pack.md), [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md), [09-visual-rendering-and-climate-rationalization.md](09-visual-rendering-and-climate-rationalization.md)  
**Référence d'ingénierie externe auditée** : [`exolunehq/exolune`](https://github.com/exolunehq/exolune) (moteur planétaire temps réel temps-vol / sol-orbite de l'auteur — études `docs/spec-normales-spline.md`, `docs/spec-texturage-universel.md`, `docs/spec-parois-minerales.md`, `docs/spec-roche-organique.md`, `docs/recherche-ombres-relief.md`, `docs/recherche-profondeur-atmospherique.md`, `docs/recherche-tons-exposition.md`, `docs/direction-artistique-vegetation.md`, `docs/optimisation.md`, `docs/optimisation-vegetation.md`, `MyPlanetEngine/ColdHabitat.hlsli`, `MyPlanetEngine/DisplayResponse.hlsli`, `MyPlanetEngine/Atmosphere.hlsli`).

---

## 0. Synthèse Exécutive & Invariants Constitutionnels

Snowline dispose aujourd'hui d'une couverture mondiale **100 % 3D (`4 158 / 4 158` domaines éligibles)** servie depuis Cloudflare R2 (`687 Mo` au total) et d'une rationalisation climat/ambiance propre (`specs/09`). Toutefois, dès que l'utilisateur zoome à moyenne ou courte distance (ou bascule en exploration immersive), le moteur Three.js actuel montre ses limites de première génération : facettes carrées sur le relief, falaises étirées, neige plate saturée, forêts peintes sans volume, bâtiments trop cubiques et aucune vue au sol.

Cette spécification définit la **refonte incrémentale en 4 phases indépendantes et benchmarkées** permettant d'atteindre un rendu alpin photoréaliste stylisé de niveau studio — **sans casser le contrat `Domain3DPack v1`**, **sans alourdir R2**, et **en garantissant une fluidité fluide sur toutes les machines** (du mobile / GPU intégré au GPU dédié) :

1. **Phase 1 (`v1.7`) — Socle Performance + Anti-Pixellisation B-Spline + Ombres/AO du Relief + Matériaux Organiques + Tone Curve Filmique** : élimine les carrés/facettes sur **tous les 4 158 packs existants** sans modifier `heightmap.bin`.
2. **Phase 2 (`v1.8`) — Dôme Céleste Physique, Perspective Aérienne, Météo 3D Enrichie & Forêts de Conifères Instanciées (1 draw call)**.
3. **Phase 3 (`v1.9`) — Bâtiments 3D Haute Fidélité (Chalets, Débords de Toit, Gares de Remontées & Façades Procédurales)** dans `< 150 Ko / station` sur R2 et **1 draw call**.
4. **Phase 4 (`v2.0`) — Mode Vue 1ère Personne (« Vue 1ère personne » / Mountain POV en Météo Live)** sur `/explore/:slug` (sommet, front de neige, gares, **balcon d'hôtel épinglé**, téléportation au clic).

### Préservation des invariants (`00-constitution.md`)
- **Échelle 1:1 stricte (`REQ-CONST-05`)** : `WORLD_SCALE = 0.01` (`1 unité Three.js = 100 m`), aucune déformation de silhouette ; en Vue 1ère Personne, `exag` est verrouillé à `1.0×` (pentes et horizons 100 % vrais).
- **Cohérence physique Climat / Manteau Neigeux (`REQ-LIVE-06`, `REQ-VIS-01..02`)** : chaque amélioration (neige micro-sculptée, prairies d'été, arbres enneigés, neige sur les toits des chalets, reflets humides sous la LPN) est strictement pilotée par le vrai `snowDepthCm` et la vraie LPN (`uSnowpackCover`, `uSnowpackBaseM`, `uSnowlineM`), et reste 100 % cumulable avec les surcouches `Exposition` et `Hypsométrie`.
- **Zéro dépendance propriétaire ni explosion de stockage** : zéro texture commerciale lourde (procédural GLSL + micro-bruits générés au démarrage), `heightmap.bin` inchangé, `buildings.json` plafonné `< 150 Ko` compressé / station.

---

## 1. Audit Technique de l'Existant Snowline & Diagnostics

L'audit complet de `apps/viewer/src/three/{dioramaBuilder.ts, terrainShader.ts, weatherParticles.ts, buildingsMesh.ts}` et `apps/viewer/src/screens/{Compare3DScreen.ts, Explore3DScreen.ts}` identifie **5 causes racines** précises :

### 1.1. Pourquoi le terrain apparaît « carré / pixellisé » en zoom proche
1. **Maillage `257×257` + normales de sommets interpolées (Gouraud)** :
   - `dioramaBuilder.ts` construit un `PlaneGeometry(widthWorld, depthWorld, 256, 256)` (`131 072` triangles/maquette) et appelle `terrainGeo.computeVertexNormals()`.
   - Sur un grand domaine comme *Les Trois Vallées* (`16,6 × 35,1 km`) ou *Les Portes du Soleil* (`30,5 × 26,4 km`), **1 maille du maillage mesure `65 m × 137 m`** (et encore `~15–30 m` sur une station moyenne).
   - L'interpolation linéaire de `vWorldNormal` et `vLocalNormal` entre sommets crée des **bandes de Mach** visibles, des **diagonales de triangles en dents de scie** sur les crêtes et un aspect facetté carré dès qu'on s'approche sous `1,5 km`.
2. **Bruit procédural trop pauvre et non filtré par échelle** :
   - `terrainShader.ts` n'évalue qu'un bruit de valeur 2D à 3 octaves (`fbm3`) en coordonnées `XZ` (`0.0022`, `0.012`, `0.055`, `0.16 m⁻¹`) avec une perturbation de normale heuristique à pas fixe (`eps = 14 m`).
   - Sur les parois raides (`> 36°`), projeter un bruit purement `XZ` **étire verticalement** les motifs en stries artificielles, et `sin(vElevM * 0.075)` donne des rayures horizontales de type « papier peint » (exactement le défaut diagnostiqué dans `Exolune/docs/spec-parois-minerales.md` !).
3. **Absence de courbe tonale (Tone Mapping) et d'occlusion du relief** :
   - `terrainShader.ts` écrit directement un RGB linéaire non compressé dans `gl_FragColor`. Sur neige ensoleillée (`bluebird_snow`), `albedo * lighting + spec` dépasse `1.0` et **crame les hautes lumières en blanc uniforme plat**, effaçant tout modelé de crête et de micro-relief.
   - Aucune ombre portée de relief (versants masqués par une crête voisine) ni occlusion ambiante des combes/couloirs : les vallées paraissent plates.
4. **Bâtiments & Forêts limités à longue et courte portée** :
   - Les forêts ne sont qu'une teinte verte plate sur la maille terrain (aucune silhouette 3D ni détourage propre le long des pistes de ski).
   - `buildingsMesh.ts` est déjà bien architecturé en **1 seul draw call**, mais : (a) perd des tags OSM utiles dans `bake-buildings.mjs` (`roof:height`, `roof:shape` détaillé, `building:levels`, `building:material`/`colour`, `building:part`, `min_height`), (b) ne crée pas de débords de toit ni de gares de remontées distinctives, (c) ne couple pas la neige des toits au vrai `uSnowpackCover` (les toits restent enneigés à `68 %` même sur une date estivale à `0 cm` de neige au sol !).
5. **Boucle de rendu et budgets GPU non adaptatifs** :
   - `Compare3DScreen.ts` et `Explore3DScreen.ts` exécutent `requestAnimationFrame` en continu à 60 Hz même lorsque la scène est totalement immobile (aucune animation caméra, aucune particule météo, aucun pin pulsant), consommant inutilement GPU/batterie sur PC portables et mobiles.
   - `setPixelRatio(Math.min(window.devicePixelRatio, 2))` est codé en dur sans profil qualité ni télémétrie de temps de trame (`ms` / P95).

---

## 2. Enseignements Directs de `exolunehq/exolune` Transposés à WebGL2 / Three.js

L'analyse du dépôt public [`exolunehq/exolune`](https://github.com/exolunehq/exolune) fournit **7 principes éprouvés par benchmarks**, directement adaptables au budget WebGL2 de Snowline :

| Principe validé dans Exolune | Référence Exolune | Transposition concrète dans Snowline (WebGL2 / Three.js) |
| :--- | :--- | :--- |
| **1. Normales & hauteurs reconstruites par B-Spline cubique au pixel** | `docs/spec-normales-spline.md` | Stocker `pack.elevations` (`257×257`) dans une `DataTexture` GPU (`RG8` 16-bit ou `R32F` selon extension) et reconstruire au fragment shader la normale analytique $C^2$ par B-Spline cubique (astuce **4 échantillons bilinéaires matériels** = coût quasi nul) : suppression totale des carrés/facettes sur les 4 158 packs existants ! |
| **2. Ombres portées du relief par angle d'horizon (zéro shadow map)** | `docs/recherche-ombres-relief.md` | Exolune écarte les *cascaded shadow maps* (scintillement, double géométrie) au profit de la marche d'horizon sur le champ d'altitudes. Comme chaque `heightmap.bin` est **statique**, pré-calculer une `ReliefMap` `257×257 RGBA8` en `< 5 ms` au chargement (AO hémisphérique 8 directions + courbure crête/combe + masque proximité pistes) + **raymarch 6–10 pas** vers `uSunDir` dans `uHeightmapTex` : vraies ombres portées alpines en `bluebird_snow` et `alpenglow`, **0 draw call supplémentaire** ! |
| **3. Texturage universel multi-échelles filtré par empreinte pixel (`OctaveFade`)** | `docs/spec-texturage-universel.md` | Décomposer le détail en bandes métriques physiques (`0,5 m` → `4 m` → `32 m` → `256 m` → `1024 m`) filtrées par `fwM = length(fwidth(vLocalPosM.xz))`. Les octaves sous-pixel ne sont jamais évaluées à distance (zéro scintillement, gain ALU direct en vue globale). |
| **4. Parois minérales organiques : diaclases perpendiculaires aux strates + éboulis** | `docs/spec-parois-minerales.md`, `docs/spec-roche-organique.md` | Remplacer les stries sinusoïdales horizontales (« tissu ») par une projection **triplanaire / biplanaire** sur pentes `> 34°` combinant fissures/couloirs verticaux dominants perpendiculaires aux bancs rocheux, variations de masses minérales régionales et cônes d'éboulis dans les concavités (`curvature < 0`). |
| **5. Micro-habitats froids, vent et courbure** | `MyPlanetEngine/ColdHabitat.hlsli`, `Meadow.hlsli`, `docs/recherche-prairies.md` | Moduler l'accumulation de neige et la flore par la **courbure du relief** (neige piégée dans les combes/couloirs, roche décapée par le vent sur les arêtes convexes) et l'exposition Nord/Sud, tout en restant asservi au vrai `snowDepthCm` Open-Meteo / ERA5. |
| **6. Courbe filmique préservant la teinte (`FilmCurve`) & profondeur atmosphérique** | `MyPlanetEngine/DisplayResponse.hlsli`, `docs/recherche-tons-exposition.md`, `docs/recherche-profondeur-atmospherique.md` | Appliquer en fin de fragment shader (terrain, bâtiments, ciel, arbres) une courbe de Naka-Rushton sur la composante pic (`peak`) qui préserve strictement les teintes (neige jamais cramée en blanc plat, ombres bleu azur fidèles, alpenglow sans virage jaune) + brume aérienne dépendante de l'altitude et de la distance. |
| **7. Discipline de budget trame P95 & benchmarks avant/après** | `docs/optimisation.md`, `docs/optimisation-vegetation.md`, `docs/principes.md` | Distinguer FPS moyen et **budget trame garanti P95 (`<= 16,67 ms`)**, mesurer avant/après sur caméras gelées reproductibles (vues globale, zoom village, multi-domaine 4× et 12×, FPV), et coupler chaque effet coûteux à un palier qualité (`Eco` / `Équilibré` / `Haute`). |

---

## 3. Architecture Performance & Paliers Qualité (`REQ-PERF-01..03`)

### `REQ-PERF-01` — Paliers Qualité Adaptatifs (`QualityTier`) & Détection Matérielle
Nouveau réglage global léger (`qualityTier: 'auto' | 'eco' | 'balanced' | 'high'`, défaut `'auto'`, persistant en `localStorage`, sélecteur discret dans les options/HUD) :

| Capacité / Effet | `Eco` *(Mobile / GPU faible / >6 maquettes)* | `Équilibré` *(Défaut desktop iGPU / 1–6 maquettes)* | `Haute` *(GPU dédié / Solo Explore / FPV)* |
| :--- | :---: | :---: | :---: |
| **Résolution (`DPR` max)** | `min(dpr, 1.0)` (mobile `1.25`) | `min(dpr, 1.5)` | `min(dpr, 2.0)` |
| **Antialiasing MSAA** | Désactivé si mobile/Eco | Activé (`antialias: true`) | Activé (`antialias: true`) |
| **Normales B-Spline GPU (`uHeightmapTex`)** | Bilinéaire amélioré (2×2 central diff) | **B-Spline cubique 4-taps** | **B-Spline cubique 4-taps + micro-détail** |
| **ReliefMap (AO + Courbure + Pistes)** | Activé (1 lookup texture — quasi gratuit !) | Activé | Activé |
| **Ombres portées relief (raymarch horizon)** | Désactivé (AO seul) | **6 pas** (1–4 maquettes) | **10 pas** (doux + pénombre) |
| **Projection roche triplanaire + OctaveFade** | Biplanaire simplifié (3 bandes) | **Triplanaire 4 bandes** | **Triplanaire 5 bandes** |
| **Forêts conifères 3D (`InstancedMesh`)** | `0` (texture canopée procédurale seule) | Solo Explore : `3 500` arbres max ; Compare ≤ 2 : `1 500` | Solo Explore / FPV : `8 000` arbres ; Compare ≤ 4 : `2 500` |
| **Dôme céleste & nuages** | Dégradé ciel léger (0 couche nuage) | Dôme Rayleigh/Mie + 1 voile nuageux | Dôme Rayleigh/Mie + nuages stratifiés + brume vallée |
| **Particules météo max / maquette** | `400` neige / `200` pluie | `1 000` neige / `450` pluie | `1 600` neige / `700` pluie (+ volume proche FPV) |
| **Draw calls cibles / maquette** | `<= 6` | `<= 9` | `<= 11` |

- **Heuristique `'auto'` transparente** :
  1. Détection initiale rapide via `renderer.getContext().getParameter(UNMASKED_RENDERER_WEBGL)` (si disponible), `navigator.hardwareConcurrency`, viewport mobile (`<= 768 px`) et nombre de maquettes chargées (basculer automatiquement en comportement `Eco` pour les effets par-maquette au-delà de `6` domaines simultanés sur `/compare-3d`).
  2. **Rétrogradation douce anti-saccade (Dynamic Governor)** : si la moyenne glissante sur `45` frames actives dépasse `24 ms` (`< 42 FPS`) en mode `'auto'`, descend d'un cran (`high → balanced → eco` ou réduit `DPR` de `0.25`) avec hystérésis `10 s` — jamais de ping-pong !

### `REQ-PERF-02` — Rendu à la Demande (*Render-on-Demand* au Repos)
- Dans `Compare3DScreen.ts` et `Explore3DScreen.ts`, ne déclencher `renderer.render(...)` et `labelRenderer.render(...)` que si **au moins une condition active** est vraie :
  - mouvement `OrbitControls` / inertie damping active (`controls.update()` retourne `true` ou delta caméra > `1e-5`) ;
  - animation caméra (`cameraAnim !== null`) ou transition `align` en cours ;
  - particules météo actives (`hasActiveWeatherParticles`), nuages animés, pin pulsant, ou Vue 1ère Personne active ;
  - invalidation explicite (`markDirty()`) suite à un événement UI / hover / resize / chargement pack.
- **Gain mesurable** : consommation GPU proche de **0 % au repos** (lecture de fiches, examen d'une comparaison statique), divisant par > 5 la chauffe ventilateur et la batterie mobile.

### `REQ-PERF-03` — Protocole de Benchmark Reproductible (`scripts/bench-3d.mjs`)
Inspiré directement de `Exolune/docs/optimisation.md` (`tools/banc_perf.py`) :
- Exposer une télémétrie légère accessible en mode debug (`?perf=1` ou `window.__snowlinePerf`) mesurant sur `120` frames après `30` frames de chauffe :
  - `avgFrameMs`, `p95FrameMs`, `maxFrameMs`, `overBudgetPct` (`> 16.67 ms`) ;
  - `drawCalls`, `triangles`, `textures`, `geometries` (`renderer.info.render` & `memory`) ;
  - `packLoadMs`, `reliefMapBakeMs`, `forestBuildMs`, `buildingsBuildMs`.
- **4 scènes étalons gelées** à rejouer avant et après chaque phase via `node apps/viewer/scripts/bench-3d.mjs` :
  1. `S1_compare4_overview` : 4 géants (`les-trois-vallees-fr`, `zermatt-breuil-cervinia-ch`, `vail-us`, `whistler-blackcomb-ca`, `climate=winter_avg`, `buildings=1`) — **cible P95 `<= 16.67 ms` en `Balanced`**.
  2. `S2_compare12_grid` : 12 secteurs Dolomiti/Alpes (`climate=winter_avg`) — **cible P95 `<= 22 ms` (auto-throttling propre)**.
  3. `S3_explore_closeup` : `/explore/les-trois-vallees-fr` zoom serré village/pistes (`climate=live`, `buildings=1`, forêts ON) — **cible P95 `<= 16.67 ms`**.
  4. `S4_fpv_weather` : `/explore/zermatt-breuil-cervinia-ch` en Vue 1ère Personne sous chute de neige active — **cible P95 `<= 16.67 ms` en `Balanced`**, `<= 33 ms` sur mobile `Eco`.

---

## 4. Spécification Détaillée des 4 Phases Itératives

---

### Phase 1 (`v1.7`) — Terrain Anti-Pixellisation, Ombres du Relief, Matériaux Organiques & Tone Curve

**Objectif** : transformation visuelle spectaculaire et immédiate sur **tous les 4 158 domaines R2 existants**, sans changer une seule ligne de `heightmap.bin` ni du backend Rust.

#### `REQ-REND-01` — Texture Heightmap GPU & Normales B-Spline Cubiques par Pixel
- **Upload GPU sans surcoût** : dans `dioramaBuilder.ts`, créer une `THREE.DataTexture` `257×257` (`uHeightmapTex`, `LinearFilter`, `ClampToEdgeWrapping`) encodant l'altitude normalisée `[0..1]` sur **16 bits exacts** (`RGBA8` ou `RG8` : `R = floor(u16 / 256) / 255`, `G = (u16 % 256) / 255`, ou `HalfFloatType`/`FloatType` si `OES_texture_float_linear` disponible — `RG8` 16-bit fonctionne sur **100 % des GPU WebGL2/mobile** avec précision `4,6 cm` et seulement **`132 Ko` VRAM** !).
- **Reconstruction analytique B-Spline cubique au fragment shader** (transposition directe de `Exolune/docs/spec-normales-spline.md`) :
  - À partir de `vUv` (exactement aligné sur la grille `257×257`), évaluer les poids de la B-Spline cubique positive $B_0..B_3(f)$ et leurs dérivées $B'_0..B'_3(f)$ via **4 lectures texture groupées** (ou boucle 4×4 en `High`, 4-taps filtrés en `Balanced`).
  - Reconstituer la dérivée horizontale exacte $(\partial h / \partial x_{\text{m}}, \partial h / \partial z_{\text{m}})$ en mètres réels **indépendants de `uExag`**, puis :
    - $\vec{n}_{\text{true}} = \text{normalize}(-\partial h/\partial x, 1, -\partial h/\partial z)$ (pour pentes, falaises, exposition, neige — 100 % invariant à `exag` et **zéro facette de triangle** !) ;
    - $\vec{n}_{\text{lit}} = \text{normalize}(-\text{exag}\cdot \partial h/\partial x, 1, -\text{exag}\cdot \partial h/\partial z)$ (pour l'éclairage cohérent avec la géométrie visible).
  - **Résultat** : en zoom proche (`100 m–800 m`), les carrés, diagonales et bandes de Mach disparaissent complètement.

#### `REQ-REND-02` — `ReliefMap` Pré-Calculée (`< 5 ms`) & Ombres Portées du Relief par Horizon
- Nouveau module pur `apps/viewer/src/three/reliefPrecompute.ts` exécuté une seule fois à la construction du diorama (`< 4 ms` CPU pour `257×257`, `264 Ko` VRAM en `RGBA8`) :
  - **`R` — Occlusion Ambiante Hémisphérique (`skyAO`)** : balayage d'horizon sur `8` azimuts × `8` pas géométriques (`1, 2, 4, 8, 16, 28, 44, 64` texels) → obscurcit naturellement les combes, cirques et gorges profondes.
  - **`G` — Courbure Topographique (`curvature ∈ [0, 1]`, `0.5 = plat`)** : laplacien multi-échelle (`1` et `3` texels) distinguant **arêtes convexes ventées** (`> 0.5`, roche exposée) et **couloirs/combes concaves** (`< 0.5`, accumulation de neige et d'éboulis).
  - **`B` — Distance Normalisée aux Pistes Damées (`pisteMask`)** : rasterisation rapide des segments de `vectors.runs` sur la grille `257×257` + dilatation 1–2 texels. Sert à : (1) empêcher les forêts 3D d'empiéter sur les pistes de ski, (2) appliquer un subtil fini « neige damée / velours » et un léger contraste sur le tracé des pistes en zoom proche !
  - **`A` — Pente Locale Lisse (`smoothSlope`)** : accélère le placement CPU de la forêt 3D sans recalculer le gradient.
- **Ombres portées directionnelles par marche d'horizon GPU (`uHeightmapTex`)** :
  - Inspiré de `Exolune/docs/recherche-ombres-relief.md` : dans le fragment shader (paliers `Balanced` = 6 pas, `High` = 10 pas, désactivé en `Eco`), marcher en pas exponentiels le long de `uSunDir.xz` dans `uHeightmapTex` en comparant la hauteur échantillonnée au rayon solaire + pénombre douce proportionnelle à la distance (`SpreadStep`).
  - Donne des **ombres portées de sommets traversant les vallées** (spectaculaire en `bluebird_snow` et `alpenglow`, **0 shadow map**, **0 draw call**).

#### `REQ-REND-03` — Biomes Alpins Multi-Échelles (`OctaveFade`), Roche Triplanaire Organique & Courbe Filmique
- **Hiérarchie `OctaveFade`** (transposition `Exolune/docs/spec-texturage-universel.md`) :
  - 5 bandes métriques de bruit Simplex/Gradient (plus organique et sans alignement axial que le value-noise actuel !) : `1,5 m`, `8 m`, `36 m`, `180 m`, `900 m`. Chaque bande est pondérée par `1.0 - smoothstep(bandM * 0.45, bandM * 1.8, fwM)` et court-circuitée (`if (w > 0.01)`) lorsque invisible à distance.
- **Parois rocheuses triplanaires & éboulis** (`Exolune/docs/spec-parois-minerales.md`, `spec-roche-organique.md`) :
  - Sur `slopeDeg > 34°`, projeter les fissures/diaclases **verticalement** (plans `XY` et `ZY` pondérés par `abs(nTrue.xz)`) plutôt qu'en `XZ`, croisées par des strates inclinées perturbées par bruit 3D (fini l'effet « tissu rayé » !).
  - Les cônes d'éboulis (`scree`) s'accumulent naturellement en pied de falaise (`slopeDeg ∈ [28°, 39°]` et `curvature < 0.48`).
- **Neige réaliste & Prairies/Toundra d'été (`ColdHabitat.hlsli`)** :
  - **Neige (`groundSnowMask`)** : accumulation renforcée dans les concavités (`curvature < 0.5`) et faces Nord ; décapage par le vent sur les arêtes convexes raides ; micro-sastrugis orientés + subtil *subsurface scattering* bleu glacé sur les crêtes rétro-éclairées + micro-scintillement spéculaire cristallin en zoom proche.
  - **Sol nu (`snowDepthCm == 0`)** : gradation organique prairies vert alpin humide (vallées) → pelouses sèches/bruyères subalpines → toundra/lichen minéral → névés/glaciers résiduels sur faces Nord haute altitude (`> 3 100 m`).
- **Courbe tonale filmique (`DisplayResponse.hlsli::FilmCurve`)** :
  - Appliquée en sortie de `terrainShader.ts` (et partagée par `buildingsMesh.ts`, ciel et forêts) en modes atmosphériques (`uMood > 0`), calibrée sur le gris 18 % : conserve la netteté des crêtes blanches en plein soleil sans saturation plate et garantit la lisibilité des pistes noires/rouges/bleues.
- **Compatibilité `REQ-VIS-02`** : les surcouches `Exposition` et `Hypsométrie` continuent de se composer proprement par-dessus la passe 1 enrichie.

---

### Phase 2 (`v1.8`) — Dôme Céleste Physique, Météo 3D Enrichie & Forêts de Conifères Instanciées

#### `REQ-REND-04` — Dôme Céleste Rayleigh/Mie & Perspective Aérienne Stratifiée
- Nouveau module `apps/viewer/src/three/skyDome.ts` (**1 seul draw call**, sphère inversée sans écriture depth, désactivée en `carto_alpine`) :
  - Approximation analytique légère du modèle Hillaire 2020 utilisé dans `Exolune/MyPlanetEngine/Atmosphere.hlsli` : gradient zénith→horizon Rayleigh, halo solaire/lunaire Mie directionnel cohérent avec `uSunDir`, bande crépusculaire rose/corail en `alpenglow`, voûte étoilée discrète en `night_ski`, plafond nuageux couvert en `storm_powder`.
  - **Voile de nuages alpins procéduraux** (paliers `Balanced` / `High`) : 1 couche FBM douce animée lentement à l'altitude nuageuse pilotée par `wx.cloudCoverPct` (`0 %` ciel pur → `100 %` mer de nuages / plafond bas).
  - **Perspective aérienne dépendante de l'altitude** (`Exolune/docs/recherche-profondeur-atmospherique.md`) : brume légèrement plus dense en fond de vallée (`y < 1 500 m`) et air plus cristallin sur les sommets, offrant une lecture immédiate de la profondeur entre plans successifs.

#### `REQ-REND-05` — Forêts de Conifères 3D Instanciées (`1 Draw Call / Maquette`)
- Nouveau module `apps/viewer/src/three/alpineForest.ts` inspiré de `Exolune/docs/direction-artistique-vegetation.md` et `docs/optimisation-vegetation.md` :
  - **Géométrie unique ultra-légère** : 1 conifère alpin stylisé (tronc enfoui `-1,5 m` dans le sol pour **zéro arbre flottant sur pente**, 3 couronnes coniques asymétriques légèrement crénelées — **`~36` triangles / arbre**, `1` seul `THREE.InstancedMesh` par maquette).
  - **Placement déterministe rapide (`< 8 ms` CPU)** : échantillonnage Poisson / grille jitterée sur la maquette, filtré strictement par :
    1. Altitude `< timberlineM` (adaptative par massif comme dans `terrainShader.ts`) ;
    2. Pente lisse `< 32°` (`ReliefMap.A`) ;
    3. **Hors pistes de ski (`ReliefMap.B < 0.35`)** — détourage chirurgical des trouées de pistes en forêt (signature visuelle emblématique des stations alpines & nord-américaines !) ;
    4. **Hors empreintes de bâtiments** (si `buildings.json` chargé) ;
    5. Variation déterministe d'échelle (`8 m–22 m` en vrai 1:1), rotation et teinte (épicéas sombres + mélèzes plus clairs en lisière).
  - **Shader instancié synchronisé** :
    - Ancrage exact `yAnchor * uExag + localY * mix(1.0, uExag, 0.25)` (pas de sapins étirés en aiguilles à `exag = 2.0×`) ;
    - **Enneigement dynamique des branches** couplé à `uSnowpackCover` & `uSnowpackBaseM` (sapins verts en été, lourds de neige fraîche en hiver !) ;
    - **Balancement léger au vent** modulé par `wx.windSpeedKmh` ;
    - **Fondu de distance propre** vers la canopée procédurale du terrain afin d'éviter tout *popping*.
  - **Budget strict** : actif en `Explore3D` / FPV (`3 500` en `Balanced`, `8 000` en `High`), limité à `<= 2 500` arbres sur `/compare-3d` si `<= 4` domaines, **`0` arbre** en `Eco` ou `> 4` domaines.

#### `REQ-REND-06` — Météo 3D Vivante & Cohérente au Sol
- Enrichissement de `weatherParticles.ts` (toujours `<= 3` draw calls, zéro allocation par frame) :
  - **Rafales de neige turbulentes** : champ de tourbillons sinusoïdaux 3D dans le vertex shader + variations de vitesse/taille pour un vrai sentiment de volume et de vent (`wx.windSpeedKmh`).
  - **Nappes de nuages/brouillard accrochés aux pentes** (`fog` / `storm`) : 2–3 plans doux à altitudes étagées dérivant autour de la LPN / mi-pente.
  - **Sol humide sous la LPN lors de pluie** : dans `terrainShader.ts`, lorsque `rain` est actif et `vElevM < uSnowlineM`, augmente légèrement le spéculaire diffus et assombrit subtilement la roche/prairie mouillée.

---

### Phase 3 (`v1.9`) — Bâtiments 3D Haute Fidélité (Chalets Alpins, Gares & Enrichissement Léger)

**Objectif** : faire passer les villages de station de simples prismes à une silhouette architecturale alpine convaincante (façon Google Maps 3D / maquette Swisstopo), tout en maintenant **1 draw call / station** et **`< 150 Ko` compressé / station sur R2**.

#### `REQ-BLD-06` — Contrat `buildings.json` v2 Rétrocompatible & Compact
Extension strictement **additive** de `BuildingFootprint3D` (`apps/viewer/src/types.ts` — tous les nouveaux champs optionnels pour 100 % de rétrocompatibilité avec les 62 fichiers existants) :

```ts
export interface BuildingFootprint3D {
  // Champs v1.2/v1.3 existants inchangés (id, polygon, centroidXM, centroidZM, heightM, roofStyle, buildingType, areaSqM, hash)
  /** Nombre d'étages estimé ou OSM `building:levels` (pilote la grille de fenêtres/balcons). */
  levels?: number;
  /** Forme fine de toiture OSM (`gabled` | `hipped` | `pyramidal` | `skillion` | `flat`). */
  roofShape?: 'gabled' | 'hipped' | 'pyramidal' | 'skillion' | 'flat';
  /** Hauteur de toiture dédiée en mètres (OSM `roof:height`, sinon inférée). */
  roofHeightM?: number;
  /** Altitude de base relative au sol pour les `building:part` en porte-à-faux / terrasses (`min_height`). */
  minHeightM?: number;
  /** Classe de matériau de façade (`timber` | `plaster` | `stone` | `modern` | `station`). */
  wallMat?: 'timber' | 'plaster' | 'stone' | 'modern' | 'station';
  /** Couleur de toiture quantifiée optionnelle (`#rrggbb` issu de OSM `roof:colour`). */
  roofColor?: string;
}
```

- **Contrôle strict de taille R2** :
  - Coordonnées arrondies à `0,1 m` (`1` décimale au lieu de `2` → `-15 %` de taille JSON sans perte visible), omission des champs valant leur défaut, plafond `2 500` bâtiments.
  - Budget vérifié : **~60–140 Ko gzip** (`~180–340 Ko` brut) par grande station → même étendu aux **top 300 stations mondiales**, le coût total R2 reste `< 80 Mo` (total bucket `< 770 Mo / 10 Go` gratuit !).

#### `REQ-BLD-07` — Géométrie Chalet Enrichie & Gares de Remontées (Toujours 1 Draw Call)
Améliorations dans `apps/viewer/src/three/buildingsMesh.ts` :
1. **Débords de toit alpins (`0,6–0,9 m`) & pignons propres** :
   - Pour les toitures `gabled` (2 pans à pignon) et `hipped` (4 pans), étendre le contour d'égout vers l'extérieur selon la normale d'arête (`eaveOverhangM = 0.75 m`) et fermer les triangles de pignons avec la couleur/texture façade (effet chalet immédiatement reconnaissable de loin comme en FPV !).
2. **Décomposition des empreintes en L / U** :
   - Au lieu de forcer en toit plat tout bâtiment de `> 8` sommets ou légèrement concave, détecter les chalets/hôtels en L simples (<= 10 sommets) et générer un toit en croupe suivant l'axe principal de l'OBB + couronne d'égout.
3. **Support `building:part` + `min_height`** :
   - Permet de modéliser les grandes résidences alpines en gradins (*Avoriaz*, *Val Thorens*, *Les Arcs*, *Flaine*) avec étages superposés.
4. **Gares de remontées mécaniques synthétiques dédiées** :
   - Aux extrémités des télécabines, téléphériques et télésièges débrayables (`vectors.lifts`) où aucun bâtiment OSM n'est présent dans un rayon de `18 m`, injecter directement dans le même buffer fusionné une **silhouette de gare mécanique** (socle béton/pierre + volume vitré/métal + toit incliné/plat technique, `wallMat = 'station'`), renforçant instantanément la lecture du front de neige !

#### `REQ-BLD-08` — Shader Architectural Alpin Procédural & Neige de Toit Couplée au Réel
Dans `BUILDING_FRAGMENT_SHADER` (`buildingsMesh.ts`) :
- **Stratification verticale réaliste de façade** (zéro texture externe, filtrée `fwidth`) :
  - **Socle pierre** (`0..2,8 m`) : teinte granit/pierre sèche légèrement plus sombre et rugueuse ;
  - **Étages supérieurs** : selon `wallMat` (`timber` → bardage mélèze chaud à lames horizontales ; `plaster` → crépi clair savoyard ; `modern` → verre/béton) ;
  - **Bandeaux de balcons / dalles d'étages** : fines ombres horizontales tous les `3,0–3,2 m` ;
  - **Fenêtres réalistes de jour comme de nuit** : carreaux gris-bleu sombres à léger reflet ciel en journée (fini les murs aveugles en `bluebird_snow` !), s'illuminant en ambre chaud aléatoire en `alpenglow` (`0.55`) et `night_ski` (`0.95`) ;
  - **Occlusion sous avant-toit** : assombrissement progressif sur le mètre sous l'égout du toit, donnant du relief même en lumière diffuse `storm_powder`.
- **Correction couplage neige sur les toits** :
  - Connecter `buildingsLayer` à `setSnowpack(snowDepthCm, gridElevM)` (`uSnowpackActive`, `uSnowpackCover`, `uSnowpackBaseM`) : à `0 cm` en été, les toits montrent leurs vraies ardoises/bardeaux/tuiles ; à `>= 50 cm` en hiver, ils se couvrent d'un épais coussin neigeux cohérent avec le terrain autour !

#### `REQ-BLD-09` — Stratégie Sources Open-Data Bâtiments (Hors Ligne Uniquement)
Pour enrichir les stations où OSM manque de hauteurs ou de polygones, **uniquement dans le pipeline hors ligne `bake-buildings.mjs`** (zéro impact runtime/client) :
1. **Tier 1 (Actuel enrichi)** : OSM Overpass par clusters `1,2 km` (`way["building"]` + `way["building:part"]`) — couvre remarquablement la France, la Suisse, l'Autriche et l'Italie (`62/62` déjà baked, extensible aux top `250` stations).
2. **Tier 2 (Optionnel par région)** :
   - **Overture Maps Buildings** (licence ODbL/CDLA, Parquet cloud-native) : comble les trous de hauteurs et empreintes en Amérique du Nord et Japon (*Vail*, *Whistler*, *Niseko*, *Revelstoke*).
   - **IGN BD TOPO** (France, Licence Ouverte Etalab 2.0) et **swisstopo swissBUILDINGS3D** (Suisse, OGD) : fournissent des hauteurs d'égout et de faîtage mesurées par LiDAR au décimètre.
   - Tous convergent hors ligne vers le **même format `packs/<slug>/buildings.json`** (`< 150 Ko` gzip) sur R2.

---

### Phase 4 (`v2.0`) — Mode Vue 1ère Personne (« Vue 1ère personne » / Live Mountain POV)

**Objectif** : permettre à l'utilisateur de **se poser physiquement sur la montagne à échelle 1:1 réelle** dans `/explore/:slug` — au sommet, au front de neige, au départ d'une télécabine, **sur le balcon de son hôtel épinglé**, ou en cliquant n'importe où sur le massif — et d'observer le panorama à 360° **sous la météo live ou historique réelle** !

#### `REQ-FPV-01` — Entrée, Points de Vue Multiples & Téléportation
- **Contrôle HUD dans `/explore/:slug`** : bouton pilule **`👁 1ère personne`** / **`👁 First-Person`** (raccourci clavier `V`), grisé uniquement si aucun pack n'est chargé.
- **5 points de vue prêts en 1 clic** (barre compacte en mode FPV) :
  1. **`▲ Sommet`** (`summitPointLocal`) : regard orienté automatiquement vers le cœur du domaine (downhill).
  2. **`🏘 Front de neige`** : cluster le plus dense de gares basses / bas de pistes, regard orienté vers le sommet (uphill — vue classique arrivée en station !).
  3. **`🚡 Gare remontée`** : sélecteur/cycle sur les gares majeures (télécabines/télésièges).
  4. **`📍 Lieu épinglé`** *(affiché et proposé par défaut dès qu'un hôtel/chalet est géocodé !)* : se place exactement à l'adresse épinglée (`+6 m` vue balcon ou `+2 m` rue) tourné vers la piste la plus proche — **cas d'usage phare** : vérifier la vue, l'enneigement et la proximité piste depuis son hébergement !
  5. **`🎯 Cliquer sur le relief`** : clic court (sans drag) sur la montagne ou mode « Téléporter » déplace en douceur (`500 ms` ease-out) l'observateur vers le point cliqué.
- **Sortie instantanée** : bouton **`✕ Quitter 1ère personne`** ou touche `Échap` ramène fluidement la caméra (`600 ms`) à sa pose Orbit précédente et restaure `exag` choisi par l'utilisateur.

#### `REQ-FPV-02` — Caméra 1:1, Contrôles & Ancrage Sol Exact
- **Invariants optiques 1:1** :
  - Force temporairement `exag = 1.0` à l'entrée en FPV (les montagnes, bâtiments et pentes gardent leurs proportions réelles !), restaure `exag` précédent à la sortie.
  - Perspective naturelle : `fov = 58°`, `near = 0.015` (`1,5 m` réel), `far = 4500` (`450 km` — aucune coupure d'horizon sur un massif de 40 km).
  - Hauteur d'œil par défaut `eyeHeightM = 4.0 m` (compromis lisible au-dessus des micro-variations de grille et des pistes drapées à `+3 m`), avec molette/slider discret **`Altitude œil : 2 m (sol) .. 60 m (drone bas)`** !
- **Navigation naturelle Desktop & Mobile** :
  - **Regard 360°** : cliquer-glisser (desktop) ou glisser 1 doigt (mobile) contrôle `yaw` (`0..360°`) et `pitch` (`-75°..+75°`) avec amortissement fluide (pas de *Pointer Lock* intrusif obligatoire).
  - **Déplacement libre au sol** : touches `Z/Q/S/D` ou `W/A/S/D` + flèches directionnelles (vitesse adaptative `~40 m/s` glisse douce, `Shift` = `2×`), avec maintien strict au sol via `sampleHeightmapBilinear(xM, zM) + eyeHeightM` et clamp souple à `width_x_m/2 - 40 m` / `depth_z_m/2 - 40 m`.

#### `REQ-FPV-03` — Immersion Météo Proche, Ciel & HUD Minimaliste
- **Volume météo de proximité FPV** (`weatherParticles.ts`) :
  - En vue Orbit, `1 200` flocons répartis sur `20 km × 20 km` sont espacés de `~500 m` — quasiment invisibles au sol en FPV !
  - En mode FPV, recentrer dynamiquement (via `uVolumeCenterXZ` + `uVolumeWidthWorld = 2.4` = `240 m × 240 m` autour de la caméra) les particules neige/pluie dans un volume local entourant l'observateur, tout en respectant strictement `y >= uSnowlineM` (neige) / `y < uSnowlineM` (pluie) ! Résultat : vrais flocons ou pluie battante passant devant le champ de vision, **0 draw call supplémentaire**.
- **Auto-activation douce des Bâtiments 3D & Forêts** : si disponibles, affiche chalets et conifères autour du point de vue pour donner un repère d'échelle humaine immédiat.
- **HUD FPV épuré (`pointer-events: none` sauf boutons)** :
  - Haut centre : **ruban boussole minimaliste** (`N · NE · E · SE · S · SO · O · NO` + cap numérique en degrés) + altitude exacte (`2 340 m`) + pente locale (`18°`).
  - Haut droite : pilule météo active (`-4 °C · Neige · LPN 1 650 m · Sol 128 cm`) + bouton `✕ Quitter`.
  - Bas centre : pilules rapides de changement de point de vue (`▲ Sommet`, `🏘 Front`, `📍 Hôtel`, `🎯 Téléporter`).
- **Compatibilité partage (`specs/08`)** : `getShareCameraState()` et `captureShareSnapshot()` fonctionnent nativement en FPV — un utilisateur peut partager le lien exact ou le PNG de la vue depuis le sommet ou son hôtel !

---

## 5. Feuille de Route Itérative, Livrables & Critères de Validation

Chaque phase doit passer **100 % des tests Vitest (`npm run test`), `npm run typecheck`, QA visuelle Desktop `1280×800` + Mobile `390×844`**, et le **benchmark avant/après (`scripts/bench-3d.mjs`)** avant passage à la phase suivante :

| Phase | Version | Modules principaux | Gain visuel clé | Budget Perf (P95 `Balanced`) |
| :--- | :---: | :--- | :--- | :---: |
| **Phase 1** | `v1.7` | `qualityManager.ts`, `reliefPrecompute.ts`, `terrainShader.ts`, `dioramaBuilder.ts`, `scripts/bench-3d.mjs` | Zéro terrain carré/pixellisé (B-Spline GPU sur 4 158 packs), ombres portées du relief, AO combes, roche triplanaire, prairies/neige organiques, courbe filmique + render-on-demand au repos | `S1 <= 16.67 ms` (`+0` draw call) ; repos GPU `~0 %` |
| **Phase 2** | `v1.8` | `skyDome.ts`, `alpineForest.ts`, `weatherParticles.ts`, `Compare3DScreen.ts`, `Explore3DScreen.ts` | Ciel physique Rayleigh/Mie + nuages live, forêts de conifères 3D détourées le long des pistes (`1 draw call`), rafales neige & sol mouillé sous LPN | `S3 <= 16.67 ms` (`+2` draw calls max en Solo) |
| **Phase 3** | `v1.9` | `buildingsMesh.ts`, `buildingsApi.ts`, `scripts/bake-buildings.mjs`, `types.ts` | Chalets à débords de toit & pignons, façades pierre/bois/fenêtres jour & nuit, gares de remontées, neige toits couplée au vrai `snowDepthCm` (`< 150 Ko` R2) | `S1/S3 <= 16.67 ms` (`1` draw call bâtiments inchangé) |
| **Phase 4** | `v2.0` | `fpvController.ts`, `Explore3DScreen.ts`, `weatherParticles.ts`, `i18n.ts`, `main.css` | Mode Vue 1ère Personne 1:1 (Sommet, Front, Gares, Balcon Hôtel épinglé, Téléportation) avec ciel live, météo proche & boussole HUD | `S4 <= 16.67 ms` desktop / `<= 33 ms` mobile `Eco` |

### Matrice de Vérification (`T-REND-01..06`)
- **`T-REND-01`** : Tests unitaires `reliefPrecompute.test.ts` (AO dans `[0,1]`, courbure convexe vs concave, piste mask) et `qualityManager.test.ts` (paliers `eco`/`balanced`/`high`, hystérésis dynamique sans oscillation).
- **`T-REND-02`** : Parité de non-régression `threeEngine.test.ts` : surcouches `Exposition`/`Hypsométrie`, isoligne cyan LPN, contour doré de survol, `setSnowpack(0 cm)` (été nu + toits secs + sapins verts) vs `setSnowpack(120 cm)` (hiver enneigé).
- **`T-REND-03`** : Vérification visuelle zoom serré (`< 500 m`) sur un méga-domaine (*Les Trois Vallées*) : disparition vérifiée des facettes carrées et bandes de Mach, parois rocheuses sans étirement vertical.
- **`T-REND-04`** : Vérification `alpineForest` : `1` seul draw call, `0` arbre flottant sur pente raide (`exag = 1.0×` et `2.0×`), trouées de pistes respectées.
- **`T-REND-05`** : Vérification `buildings` v2 : rétrocompatibilité sur anciens `buildings.json` v1, taille `< 150 Ko` gzip, `1` seul draw call, toits secs à `0 cm` et enneigés à `80 cm`.
- **`T-REND-06`** : Vérification FPV (`/explore/zermatt-breuil-cervinia-ch` et hôtel épinglé) : `exag` verrouillé à `1.0×`, ancrage sol exact sans traverser le terrain, flocons visibles devant la caméra en météo neige, `Échap` restaure l'état Orbit précédent, zéro débordement mobile `390×844`.
