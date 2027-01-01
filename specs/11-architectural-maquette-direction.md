# 11 — Direction Artistique « Maquette Architecturale Swisstopo / Imhof » (SDD v2.1)

**Statut** : Validé v2.1  
**Dépendances** : [00-constitution.md](00-constitution.md), [09-visual-rendering-and-climate-rationalization.md](09-visual-rendering-and-climate-rationalization.md), [10-alpine-rendering-v2-and-perf.md](10-alpine-rendering-v2-and-perf.md)

---

## 0. Pivot Esthétique & Intention

L'itération v1.7–v2.0 a prouvé l'excellence du socle géométrique et performance (`60 FPS` constants, normales B-Spline sans facettes, `ReliefMap` `< 5 ms`, Render-on-Demand, 1 draw call pour bâtiments et forêts), mais la tentative de « photoréalisme procédural » (spéculaire brillant, bruit multi-octaves grossier sur neige/roche/herbe, sapins coniques type 3D classique, nuages FBM bruités, vue au sol sur MNT 30 m) s'éloigne de l'ADN visuel de Snowline.

La **v2.1** recentre résolument le rendu sur une direction **Maquette Architecturale & Cartographie Relief Suisse (Eduard Imhof / Swisstopo / Apple Maps 3D)** :
- **100 % mat, velouté, zéro brillance plastique** : suppression totale des reflets spéculaires et fresnel brillants sur le terrain, les bâtiments et la végétation.
- **Zéro pixellisation au zoom, zéro bruit boueux** : on conserve intégralement les **normales analytiques B-Spline cubiques par pixel**, le **Sky AO 8 directions**, la **courbure** et les **ombres portées douces du relief**, mais on remplace les textures procédurales bruitées par des **aplats cartographiques subtils, lisses et harmonieux** inspirés des maquettes muséales et cartes relief suisses.
- **Forêts « flocage maquette » en volume doux** : remplacement des cônes de sapins pointus par des **coussins / touffes de canopée organiques mates et arrondies** (façon flocage mousse/lichen de maquette d'architecte ou arbres stylisés Apple Maps), à faible hauteur, détourés proprement le long des pistes de ski et légèrement poudrés de neige mate en hiver.
- **Bâtiments « maquette architecturale épurée »** : conservation des silhouettes riches (toits en pente, débords `0,75 m`, pignons fermés, gares de remontées, neige de toit couplée au vrai `snowDepthCm`), mais avec des façades mates très propres (plâtre/bois clair/ardoise, fenêtres très discrètes de jour, lueur chaude tamisée la nuit).
- **Fond studio / horizon épuré** : dégradé atmosphérique propre sans nuages procéduraux bruités.
- **Vue 1ère personne (FPV) mise en réserve** : les boutons/raccourcis FPV sont masqués de l'interface pour recentrer l'expérience sur la maquette 3D 1:1 (le contrôleur `fpvController.ts` reste proprement conservé dans le dépôt pour une éventuelle reprise ultérieure).

---

## 1. Relief Mat Swisstopo / Imhof (`REQ-MAQ-01`, `terrainShader.ts`)

### 1.1. Ce que l'on conserve intact (socle géométrique v1.7)
- Normales analytiques **B-Spline cubiques** par pixel (`uHeightmapTex` `RG8` 16 bits, `NearestFilter`) → courbes et crêtes parfaitement lisses même en zoom très rapproché (**zéro carré de pixel**).
- `uReliefMapTex` (`skyAO`, `curvature`, `pisteMask`, `smoothSlope`) et ombres portées douces par marche d'horizon (`computeHorizonShadow`).
- Courbe tonale douce préservant les teintes (`FilmCurve`) + parité exacte `linearToSrgb` sur le brouillard.
- Surcouches analytiques non exclusives `🧭 Exposition` et `📊 Hypsométrie` (`REQ-VIS-02`), courbes de niveau `100 m / 500 m`, isoligne cyan LPN, isohypse de survol opt-in.

### 1.2. Ce que l'on refond (matériaux & éclairage 100 % mat)
1. **Suppression totale du spéculaire plastique et du bruit haute fréquence** :
   - `spec = 0.0`, `rim = 0.0`, suppression du `uRainWetness` brillant, suppression de la perturbation de normale bruitée (`microGrad`) et des 5 octaves de bruit haute fréquence qui créaient un rendu granuleux/boueux.
   - Seule subsiste une très légère ondulation macroscopique douce (`1` seul bruit lisse à grande échelle) uniquement pour adoucir la transition organique de la limite de neige au sol et de la lisière forestière — aucune tache ni grain grossier !
2. **Modèle d'éclairage « Imhof Mat »** :
   - Éclairage diffus adouci (*half-Lambert / wrap diffuse*) + **contraste chromatique chaud/froid** cher à la cartographie relief suisse : versants exposés au soleil baignés d'un blanc-ivoire/crème chaud très subtil, versants à l'ombre et combes (`skyAO` + ombre portée douce, plafonnée pour ne jamais noircir) teintés d'un **bleu-gris glaciaire doux et lisible**.
   - **Ambiances Climat cohérentes & sobres** :
     - `off` (`carto_alpine`) : relief topographique pur (Sombre Alpin ou Papier Topo).
     - `winter_avg` / `bluebird_snow` : maquette ensoleillée lumineuse, neige porcelaine mate, ombres bleu-ardoise doux.
     - `alpenglow` : lumière rasante pêche/corail mate sur les crêtes, ombres bleu-lavande douces.
     - `storm_powder` : lumière diffuse argentée/gris-bleuté très douce, contraste relief préservé + particules de neige/pluie propres.
     - `night_ski` : maquette bleu nuit profond mat, pistes lumineuses et fenêtres de villages chaleureuses.
3. **Palette cartographique harmonieuse pilotée par le vrai `snowDepthCm`** :
   - **Manteau neigeux (`groundSnowMask`)** : blanc porcelaine mat (`#f2f5f8`) sans aucun grain parasite ; légère accentuation neigeuse dans les combes concaves (`curvature < 0.5`) et lissage doux sur les pistes damées (`pisteMask`).
   - **Parois rocheuses raides (`slopeDeg > 37°`)** : ardoise / calcaire alpin mat et lisse (`#8e97a3` en soleil, `#5e6978` en ombre) modulé uniquement par la vraie géométrie B-Spline + `skyAO` + courbure (fini les stries sombres type « zèbre »).
   - **Sol nu / Été (`snowDepthCm == 0`)** : dégradé cartographique sobre : vallées vert sauge doux (`#6f8a6e`) → alpages subalpins olive clair / sable chaud (`#a9a88e`) → pierre alpine gris clair en haute altitude (`#b8bdc4`). Sous la forêt (`belowTimber`), une assise vert sapin mat légèrement plus soutenue ancre visuellement les coussins forestiers 3D.

---

## 2. Forêts « Flocage Maquette » en Volume Doux (`REQ-MAQ-02`, `alpineForest.ts`)

Remplacement des cônes de sapins pointus (`3` cônes empilés) par une géométrie inspirée des **maquettes d'architecture (flocage mousse/lichen) et d'Apple Maps 3D** :
1. **Géométrie organique basse & arrondie (`~36` triangles / touffe, toujours `1` seul `InstancedMesh` / `1` draw call)** :
   - Une **touffe de canopée multi-lobes arrondie** (ex. cluster organique de 3 petits dômes/coussins facettés doux qui se chevauchent, base légèrement enfouie `-1,5 m` dans la pente, **aucun tronc bâton visible**, **aucune pointe conique « sapin de Noël »**).
   - Proportions basses et denses (largeur `16–28 m`, hauteur `6–12 m` à l'échelle 1:1) pour former des **nappes boisées continues en relief doux** plutôt que des objets isolés éparpillés !
2. **Placement en massifs cohérents** :
   - Regroupement naturel en bosquets/massifs denses (seuil de densité organique lisse + jitter) strictement sous la limite forestière, sur pentes `< 32°`, et **détourés proprement autour des pistes (`ReliefMap.B < 70`)** pour sculpter les trouées de pistes dans la maquette !
3. **Ombrage 100 % mat & couplé à la neige réelle** :
   - Teintes vert sapin / sauge désaturées et douces (nuancées par instance entre vert mousse, pin alpin et gris-vert) avec léger gradient AO bas→haut sur chaque coussin.
   - En hiver (`uSnowpackCover > 0`), le dessus des coussins (`normal.y > 0.35`) reçoit un **poudrage neigeux porcelaine mat** parfaitement raccord avec le terrain juste en dessous.
   - **Zéro spéculaire**, zéro oscillation nerveuse, fondu de distance doux vers la teinte forestière du sol.

---

## 3. Bâtiments « Maquette Architecturale Épurée » (`REQ-MAQ-03`, `buildingsMesh.ts`)

On **conserve intégralement** l'architecture géométrique de la v1.9 (`1` draw call, débords de toit `0,75 m`, pignons fermés, chalets en L/U, `minHeightM`, gares de remontées synthétiques, neige réelle sur les toits via `uSnowpackCover`), mais on **épure le shader de façade** :
- **Fini les façades chargées / damiers sombres en journée** : matériaux mats sobres et raffinés façon maquette architecturale bois/plâtre/pierre (ivoire chaud `#e6e2d8`, bois mélèze clair `#cbb497`, pierre claire `#c9cdd2`, toits ardoise douce `#5f6b78` / tuile sourde `#9c6d5c` quand déneigés, blanc neige mat quand enneigés).
- **Détails subtils** : légère ombre d'occlusion sous les avant-toits (`eaves AO`), très discrète indication de socle et d'étages, **fenêtres à peine suggérées en journée** (très faible contraste, zéro effet grille agressive), conservant la **lueur chaude tamisée et élégante en `alpenglow` et `night_ski`**.
- **Zéro reflet plastique**.

---

## 4. Fond Studio Épuré & Mise en Réserve de la Vue 1ère Personne (`REQ-MAQ-04`)

1. **Ciel / Fond Studio propre (`skyDome.ts`)** :
   - Suppression des nuages procéduraux FBM bruités.
   - Remplacement par un **dégradé studio / horizon propre et lisse** (type cyclorama / atmosphère douce sans bruit) accordé à chaque ambiance climat (`bluebird_snow` bleu alpin doux → horizon brumeux lumineux, `alpenglow` bleu-nuit → pêche/corail doux à l'horizon, `storm_powder` gris-bleu ardoise calme et uni, `night_ski` bleu nuit profond avec rares étoiles très discrètes).
2. **Mise en réserve propre de la Vue 1ère Personne (`Explore3DScreen.ts`, `bench-3d.mjs`)** :
   - Retrait du bouton `#exp-fpv-toggle` dans la barre HUD, du bouton `#exp-pin-balcony-fpv` dans la carte d'adresse épinglée et du raccourci clavier `V` (l'écran `Explorer` redevient 100 % centré sur la maquette 3D).
   - Conservation de `apps/viewer/src/three/fpvController.ts` (+ ses tests unitaires) dans le dépôt afin de pouvoir le réactiver facilement le jour où des données haute définition (MNT 1–5 m / photogrammétrie) seront branchées.
   - `scripts/bench-3d.mjs` mesure les 3 scènes maquette étalons (`S1_compare4_overview`, `S2_compare12_grid`, `S3_explore_closeup`).

---

## 5. Critères d'Acceptation & Vérification (`T-MAQ-01..04`)

| ID | Critère | Vérification |
| :--- | :--- | :--- |
| `T-MAQ-01` | **Zéro brillance plastique & zéro pixel au zoom** | Inspection visuelle rapprochée sur Zermatt (hiver) & Les Trois Vallées (été 15 juil.) : rendu 100 % mat, lisse, ombres douces, courbes fines, aucune tache/grain grossier. |
| `T-MAQ-02` | **Forêts flocage maquette + trouées de pistes** | Inspection visuelle rapprochée & vue globale : coussins boisés organiques doux sans cônes pointus, trouées nettes autour des pistes, poudrage neigeux mat en hiver et vert sauge doux en été. |
| `T-MAQ-03` | **Bâtiments maquette épurés & ciel studio** | Villages propres (toits en pente + débords + neige réelle été/hiver, façades mates sobres, fenêtres lumineuses la nuit) sur fond horizon lisse sans nuages bruités ; absence du bouton `1ère personne`. |
| `T-MAQ-04` | **Tests, Perf & Responsive** | `npm run typecheck` (`0` erreur), tous les tests Vitest verts, `bench-3d.mjs` `60 FPS` sur `S1`/`S2`/`S3`, `0` débordement mobile `390×844`, `0` erreur console. |
