# 09 — Rationalisation Ambiance / Climat, Surcouches Terrain Non-Exclusives & Fix Live (SDD v1.6)

**Statut** : Validé v1.6  
**Dépendances** : [00-constitution.md](00-constitution.md), [04-threejs-viewer-and-3d-pack.md](04-threejs-viewer-and-3d-pack.md), [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md), [08-sharing-snapshots-and-social-cards.md](08-sharing-snapshots-and-social-cards.md)

---

## 0. Contexte & Problèmes Corrigés

L'expérience 3D accumulait deux sources de confusion et un bug réel en mode **Live** :
1. **Menu déroulant hybride surchargé (`#hud-mood-terrain`)** : mélangeait 5 ambiances atmosphériques manuelles (dont 4 grisées dès qu'on activait `Live` ou `Date`) et 2 analyses terrain (`Exposition`, `Hypsométrie`), tout en laissant choisir manuellement des ambiances en mode `Moy. Hiver` ou `Off` sans réel intérêt métier.
2. **Exclusivité artificielle entre ambiance et analyse terrain** : activer `Exposition` ou `Hypsométrie` écrasait totalement l'ambiance atmosphérique, la lumière jour/crépuscule/nuit, la neige au sol et le ciel de la scène en retombant en `carto_alpine`.
3. **Bug de blocage en `Carto Alpine` en mode Live** :
   - Lorsqu'un utilisateur ajoutait/retirait une station ou changeait de date pendant qu'un appel météo Open-Meteo était encore en cours, `syncClimateDataState()` sortait prématurément sur `if (this.weatherLoading) return;`, et le `return` de garde périmée ne réinitialisait jamais `this.weatherLoading = false` — bloquant les maquettes sur `carto_alpine` !
   - De plus, `liveRenderMode` pouvait conserver `carto_alpine` dans `Live`, et `getSceneMood()` retombait sur `carto_alpine` dès que 2 maquettes avaient des météos différentes (ex. soleil + nuageux).

---

## 1. Ambiance 100 % Pilotée par le Mode Climat (`REQ-VIS-01`)

### 1.1. Suppression du sélecteur manuel d'ambiance
- Le `<select id="hud-mood-terrain">` et les états internes `liveRenderMode` / `savedBeforeAutoMood` sont supprimés de `Compare3DScreen.ts` et `Explore3DScreen.ts`.
- Le paramètre URL `mood=` n'est plus émis par `state.ts` / `shareService.ts` (les anciens liens contenant `?mood=...` restent tolérés sans erreur).

### 1.2. Table de correspondance déterministe Climat → Ambiance

| Mode Climat (`climateMode`) | Ambiance par maquette (`uMood`) | Palette de scène globale (`Compare3DScreen`) | Données climatiques par secteur |
| :--- | :--- | :--- | :--- |
| **`off`** *(Carto Alpine)* | `carto_alpine` (relief topographique Swisstopo pur) | `carto_alpine` (Sombre Alpin ou Papier Topo selon thème) | Aucune (LPN & manteau neigeux désactivés) |
| **`live`** *(⚡ Live)* | `inferMoodFromWeather(wx)` (`bluebird_snow`, `alpenglow`, `storm_powder`, `night_ski`) propre à chaque station | Ambiance unique si homogène ; ambiance diurne majoritaire si plusieurs météos diurnes coexistent ; fond studio sobre (`carto_alpine`) **uniquement** si jour et nuit coexistent sur la même table (chaque maquette conservant son `uMood` shader réel !) | Météo temps réel, particules 3D neige/pluie, LPN live cyan, manteau neigeux réel (`snowDepthCm`) |
| **`date`** *(📅 Date)* | `inferMoodFromWeather(wx)` propre à chaque station pour la date choisie | Même règle que `live` | Météo historique du jour, particules 3D, LPN du jour cyan, manteau neigeux réel du jour |
| **`winter_avg`** *(❄ Moy. Hiver)* | **`bluebird_snow` (Grand Beau Neige)** fixe et cohérente | **`bluebird_snow`** (soleil alpin franc, respectant le thème clair/sombre) | LPN moyenne hivernale (`meanRainSnowLineM`) + enneigement moyen hivernal (`meanSnowDepthCm`) propres à chaque secteur |

- **Fonction pure testable (`resolveSceneAtmosphereMood`)** : extraite et couverte par tests unitaires (`threeEngine.test.ts` ou `weatherApi.test.ts`) pour garantir le choix exact de la palette globale dans tous les cas (`off`, `winter_avg`, `live`/`date` homogène, diurne mixte, jour+nuit mixte, chargement initial).

---

## 2. Surcouches Analytiques Non-Exclusives `Exposition` & `Hypsométrie` (`REQ-VIS-02`)

### 2.1. Contrôles HUD dédiés (`Compare3DScreen` & `Explore3DScreen`)
Remplacement du menu déroulant par deux boutons toggles compacts placés dans le groupe d'outils 3D (à côté de `Bâtiments 3D`, `Remontées`, `Plus long dénivelé`, `Isohypse`) :
- **`🧭 Exposition`** : active / désactive la surcouche d'orientation Nord (cyan) / Sud (ambre) (`terrainMode: 'aspect'` ↔ `'alpine_topo'`).
- **`📊 Hypsométrie`** : active / désactive la surcouche par tranches d'altitude (`terrainMode: 'hypsometry'` ↔ `'alpine_topo'`).
- Les deux boutons sont **mutuellement exclusifs entre eux** (au plus une surcouche analytique active à la fois), mais **entièrement cumulables** avec les 4 modes Climat (`Off`, `Live`, `Date`, `Moy. Hiver`).
- Compatibilité URL inchangée : `?terrain=aspect` et `?terrain=hypsometry` se combinent librement avec `?climate=live`, `?climate=date&liveDate=...` et `?climate=winter_avg`.

### 2.2. Rendu GLSL en Surcouche Composée (`apps/viewer/src/three/terrainShader.ts`)
Le fragment shader ne court-circuite plus le calcul d'ambiance lorsque `uTerrainMode` vaut `1` (`aspect`) ou `2` (`hypsometry`) :
1. **Passe 1 — Base physique / cartographique complète** :
   - Calcule `col` normalement selon `uMood` (`0 = carto_alpine`, `1 = bluebird_snow`, `2 = alpenglow`, `3 = storm_powder`, `4 = night_ski`), incluant micro-relief, falaises, forêt, manteau neigeux réel `groundSnowMask` et éclairage directionnel / nocturne / crépusculaire.
2. **Passe 2 — Fusion de la surcouche analytique active (`uTerrainMode == 1` ou `2`)** :
   - Extrait la luminance d'éclairage locale `baseLum = clamp(dot(col, vec3(0.299, 0.587, 0.114)), 0.08, 1.35)` afin de **préserver l'ambiance lumineuse** (clair en Grand Beau, chaud rasant au Crépuscule, diffus en Tempête, sombre argenté en Nocturne, net en Carto Alpine).
   - **`uTerrainMode == 1` (Exposition Nord / Sud)** :
     - Teinte Nord (`-Z`) en cyan glacé (`#33adeb`), Sud (`+Z`) en ambre chaud (`#d67830`), pondérée par la pente réelle (`slopeWeight = smoothstep(0.04, 0.28, trueSlopeFactor)`), laissant les plats/fonds de vallée neutres.
     - Force de mélange : `mix(col, aspectTint * lightingMod, slopeWeight * overlayStrength)` avec `overlayStrength = 0.78` en Carto Alpine (`uMood == 0`) et `0.62` sur ambiances atmosphériques (`uMood > 0`) — la neige, les ombres, la nuit et la texture du massif restent parfaitement visibles sous la teinte Nord/Sud.
   - **`uTerrainMode == 2` (Hypsométrie)** :
     - Calcule `hypsometricRamp(vElevM)` modulé par la luminance de l'ambiance active (`lightingMod`), puis applique `mix(col, hypsoLit, overlayStrength)` avec `overlayStrength = 0.78` en Carto Alpine et `0.56` sur ambiances atmosphériques.
3. **Passe 3 — Couches vectorielles & lignes intactes par-dessus** :
   - Courbes de niveau `100 m` / `500 m`, isoligne cyan LPN (`uSnowlineEnabled`), isohypse de survol dorée (`uHoverElevM`), surbrillance de bande `200 m` (Explorer), particules 3D neige/pluie, bâtiments 3D et pistes restent 100 % actifs et lisibles.
4. **Légende HUD dynamique** :
   - Affiche un repère compact dans la légende en bas à gauche lorsqu'une surcouche est active (`🧭 Nord (cyan) / Sud (ambre)` ou `📊 Tranches d'altitude`), sans masquer la légende LPN / manteau neigeux.

---

## 3. Fiabilisation du Chargement Météo Live / Date / Moy. Hiver (`REQ-VIS-03`)

Correction structurelle dans `Compare3DScreen.ts` et `Explore3DScreen.ts` :
1. **Compteurs de génération (`weatherRequestSeq`, `winterAvgRequestSeq`)** :
   - Toute nouvelle clé cible (`key !== loadedKey`) **annule** immédiatement le fetch précédent (`abort()`) et lance le nouveau fetch, au lieu de sortir prématurément quand `weatherLoading === true`.
   - Un bloc `finally` remet `weatherLoading = false` (resp. `winterAvgLoading = false`) **uniquement** si la requête correspond encore à la génération courante — éliminant définitivement tout blocage de l'état de chargement.
2. **Synchronisation garantie sur changement de sélection** :
   - Lors de `loadDioramas()` (ajout/retrait de stations en mode `Live`, `Date` ou `Moy. Hiver`), `weatherLoadedKey` / `winterAvgLoadedKey` sont invalidés proprement si les slugs ne correspondent plus, tout en conservant les snapshots déjà en mémoire pour les stations inchangées (évitant tout flash `carto_alpine` sur les maquettes déjà chargées !).
   - Pendant l'attente d'une réponse Open-Meteo pour une nouvelle station en mode `Live` / `Date`, son ambiance initiale évite de rétrograder la scène entière en `carto_alpine` si d'autres stations ont déjà leur météo, et dès réception `applyScenePalette()` + `applyVisualUpdates()` mettent à jour scène + shader + particules + badges.

---

## 4. Plan de Tests & Vérification

| ID | Couverture | Vérification |
| :--- | :--- | :--- |
| `T-VIS-01` | `resolveSceneAtmosphereMood` & couplage Climat → Ambiance | Tests unitaires : `off → carto_alpine`, `winter_avg → bluebird_snow`, `live`/`date` homogène, diurne mixte, jour+nuit mixte. |
| `T-VIS-02` | `shareService.ts` & `state.ts` | Plus d'émission de `mood=` ; `?terrain=aspect` / `?terrain=hypsometry` combinés avec `?climate=live` / `?climate=winter_avg` ; tolérance rétrocompatible sur ancien `?mood=alpenglow`. |
| `T-VIS-03` | `npm run typecheck`, `npm run test`, `npm run build` | `0` erreur TS, tous tests Vitest verts, build propre. |
| `T-VIS-04` | QA navigateur live (`1280×800`, `1024×768`, `390×844`) | Vérifier : absence du menu d'ambiance, switches `🧭 Exposition` et `📊 Hypsométrie` cumulables avec `⚡ Live`, `📅 Date` et `❄ Moy. Hiver` (Grand Beau Neige), ajout d'une station en `Live` sans jamais retomber en `Carto Alpine`, lisibilité Dark + Topo Light + mobile. |
