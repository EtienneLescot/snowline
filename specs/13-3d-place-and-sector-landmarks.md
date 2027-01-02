# 13 — Repères de Lieux, Villages & Sommets sur les Maquettes 3D (SDD v1.6.3)

**Statut** : Validé v1.6.3  
**Dépendances** : [00-constitution.md](00-constitution.md), [04-threejs-viewer-and-3d-pack.md](04-threejs-viewer-and-3d-pack.md), [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md), [08-sharing-snapshots-and-social-cards.md](08-sharing-snapshots-and-social-cards.md)

---

## 0. Problème Résolu & Principes

Sur un grand domaine skiable en 3D (*Les Trois Vallées*, *Les Portes du Soleil*, *Tignes - Val d'Isère*, *Zermatt - Cervinia*, *Vail*…), les pistes et remontées sont visibles, mais l'utilisateur manque de repères géographiques concrets pour se situer à l'intérieur du massif (*où est Courchevel ? Méribel ? Avoriaz ? Val-d'Isère ? le Matterhorn ?*).

La **v1.6.3** ajoute des **repères de lieux, villages, secteurs et sommets** directement ancrés sur le relief 3D, avec 4 règles strictes :
1. **Affichage immédiat (`0 ms`) sans blocage réseau** sur tous les 4 158 domaines grâce à l'extraction locale depuis `catalog.json` + `vectors.json`.
2. **Enrichissement asynchrone propre** via OSM Overpass (`place=town|village|suburb|hamlet` & `natural=peak`, filtrés strictement à proximité des pistes, mis en cache 30 jours) pour les grands domaines sans sous-stations dans OpenSkiData (*Tignes - Val d'Isère*, *Zermatt - Cervinia*, *Vail*, *Serre-Chevalier*…).
3. **Activés par défaut, ultra-discrets & zéro chevauchement** : typographie légère hiérarchisée + moteur de collision 2D temps réel (contre les pilules de domaine, tags sommets et entre repères) + bouton toggle **`📍 Repères`** dans le HUD 3D.
4. **Navigation directe** : en mode `Explorer`, un clic sur un repère de secteur ou village effectue un zoom fluide (`550 ms`) vers ce secteur.

---

## 1. Architecture d'Extraction des Repères à 2 Niveaux (`REQ-LMK-01`, `REQ-LMK-02`)

### 1.1. Contrat de données (`apps/viewer/src/geo/landmarks.ts`)

```ts
export type LandmarkKind = 'sector' | 'village' | 'peak';

export interface DomainLandmark3D {
  id: string;
  name: string;
  kind: LandmarkKind;
  /** Coordonnées locales ENU métriques (m) dans `contentGroup`. */
  xM: number;
  zM: number;
  /** Altitude sol échantillonnée sur `pack.elevations` (m). */
  elevM: number;
  /** Altitude déclarée (ex. `ele` OSM d'un sommet) pour affichage `△ Nom · 3 653 m`. */
  displayElevM?: number;
  /** Score de priorité pour le tri et la résolution anti-chevauchement (plus grand = prioritaire). */
  priority: number;
  /** Source transparente (`catalog` | `lifts` | `osm`). */
  source: 'catalog' | 'lifts' | 'osm';
}
```

### 1.2. Niveau 1 — Extraction Locale Instantanée (`extractLocalLandmarks`, `0 ms`, `REQ-LMK-01`)
Exécutée immédiatement au chargement de chaque pack 3D, sans appel réseau :
1. **Sous-stations & secteurs (`kind: 'sector'`, priorité haute `100..150`)** :
   - Collecte les `child_domain_ids` du domaine dans `catalogById` **plus** toute autre entrée `sub_resort`/`standalone` du catalogue dont le `(centroid_lat, centroid_lon)` projeté en ENU via `geoToEnu` tombe à l'intérieur des bornes de la maquette (avec marge `150 m`).
   - **Déduplication intelligente des noms composites** : si un sous-domaine agrégé (ex. `Val Thorens - Orelle` ou `Champéry – Les Crosets – Champoussin – Morgins`) contient au moins un sous-secteur plus spécifique déjà présent dans la liste (`Val Thorens`, `Orelle`, `Champéry`, `Morgins`), l'agrégat redondant est éliminé au profit des noms simples !
   - Espacement spatial minimum `850 m` entre deux secteurs (le plus grand / court l'emporte).
   - Exemples immédiats : *Les Trois Vallées* → `Courchevel`, `Méribel`, `Les Ménuires`, `Val Thorens`, `Orelle` ; *Les Portes du Soleil* → `Avoriaz`, `Les Gets`, `Châtel`, `Morzine`, `Champéry`, `Morgins`, `Montriond`, `Torgon`, `Abondance` ; *Paradiski* → `La Plagne`, `Les Arcs` ; *Ski Arlberg* → `Lech / Zürs`, `St. Anton`, `Warth-Schröcken`.
2. **Points hauts / sommets nommés de remontées (`kind: 'peak'`, priorité moyenne `40..75`)** :
   - Analyse `pack.vectors.lifts` (priorité `cable_car`, `gondola`, `chair_lift`), identifie le point culminant de chaque remontée nommée, nettoie les affixes techniques (*Télécabine de/d'*, *Téléphérique*, *Télésiège*, *Express*, *Chairlift*, *Gondola*, *Lift*, numéros terminaux `#4` / `II`, alias redondants après virgule), et retient les **3 sommets les mieux espacés (`>= 1 200 m`)** distincts d'un secteur existant.
   - Exemples immédiats : `Grande Motte`, `Cime Caron`, `Aiguille Rouge`, `Col de Balme`, `Mont Joly`, `Yret`, `Plateau Breithorn`.
3. **Village / localité d'ancrage (`kind: 'village'`, priorité `65`)** :
   - Si aucun `sector` ne couvre le foyer bas principal des pistes/remontées et que `entry.locality` est renseigné et différent du nom du domaine, ancre un repère discret `entry.locality` au barycentre des gares basses.

### 1.3. Niveau 2 — Enrichissement Asynchrone OSM Villages & Sommets (`landmarksApi.ts`, `REQ-LMK-02`)
Complète discrètement les domaines sans sous-stations dans OpenSkiData (et ajoute les grands sommets mythiques comme *Matterhorn*, *Aiguille de Péclet*, *Vail Mountain*, *Lionshead*, *Val-d'Isère*, *Tignes*, *Breuil-Cervinia*, *Zermatt*) :
- **Requête Overpass légère** (`~5–25 Ko`, timeout `8 s`, 3 miroirs en repli, file **séquentielle `1` requête à la fois** avec backoff anti-429 — zéro impact sur le chargement 3D initial) :
  - `node["place"~"^(town|village|suburb|hamlet)$"]["name"]` (exclut `locality` pour éviter le bruit)
  - `node["natural"="peak"]["name"]`
- **Cache persistant `localStorage` 30 jours** (`snowline.landmarks.v1:<slug>`, LRU borné à `120` domaines) + cache mémoire.
- **Filtrage spatial anti-bruit strict (`filterAndMergeOsmLandmarks`)** :
  - Les `place` OSM ne sont retenus **que s'ils se trouvent à `<= 950 m` en XZ d'au moins un point de piste ou de remontée de `vectors.json`** (élimine automatiquement les communes hors domaine en fond de vallée comme *Moûtiers*, *Modane*, *Bozel*).
  - Les `peak` OSM sont triés par proximité aux pistes + altitude proéminente (`<= 4` sommets max, espacés `>= 1 200 m`).
  - **Fusion sans doublon** avec le Niveau 1 : tout repère OSM situé à `< 900 m` d'un repère Niveau 1 existant (ou de nom équivalent normalisé) est ignoré afin de ne jamais dupliquer *Courchevel* ou *Avoriaz*.
- **Déclenchement sobre** :
  - Automatique en arrière-plan sur `/explore/:slug` (1 seule requête) et sur `/compare-3d` lorsque `<= 4` maquettes sont affichées (et uniquement pour les maquettes qui n'ont pas déjà `>= 3` secteurs locaux ou pour enrichir les sommets).

---

## 2. Rendu 3D Discret, Anti-Chevauchement & Contrôles UX (`REQ-LMK-03`, `REQ-LMK-04`)

### 2.1. État & Contrôle HUD (`state.ts`, `shareService.ts`, `Compare3DScreen`, `Explore3DScreen`)
- `AppState.showLandmarks: boolean` — **défaut `true`** (activés par défaut).
- URL (`REQ-SHR-01` étendu) : omis par défaut ; émet `landmarks=0` uniquement lorsque masqué.
- Bouton toggle compact dans le HUD 3D des deux écrans : **`📍 Repères`** / **`📍 Landmarks`** (`.pill-toggle.pill-landmarks`, actif par défaut).

### 2.2. Présentation Visuelle Ultra-Discrète (`CSS2DObject` dans `contentGroup`)
- **Zéro surcharge visuelle** :
  - **Secteur / Village (`.landmark-tag.is-place`)** : minuscule puce circulaire (`4 px`) + libellé `10.5 px` semi-transparent (`font-weight: 500`), fond verre très léger (`rgba(11,16,23,0.58)` en Sombre Alpin, `rgba(255,255,255,0.78)` en Papier Topo), positionné `~45 m` au-dessus du relief local (suit exactement `exag` et `recommended_bearing_deg` !).
  - **Sommet (`.landmark-tag.is-peak`)** : encore plus discret (`10 px`, icône `△`, ex. `△ Grande Motte · 3 653 m` ou `△ Matterhorn · 4 478 m`), priorité inférieure aux secteurs/villages.
- **Anti-chevauchement 2D temps réel (priorité stricte)** :
  1. Les **pilules principales de domaine** (`A Les Trois Vallées`) et les **tags de sommet culminant** (`▲ 3 201 m`) occupent toujours la priorité 1.
  2. Les repères sont projetés et testés par ordre décroissant de `priority` avec boîtes AABB (`+6 px` de marge) contre les pilules de domaine, les tags sommets et les repères déjà retenus : tout repère en collision ou hors viewport passe proprement à `opacity: 0` (`pointer-events: none`).
  3. **Budget adaptatif** :
     - `/explore/:slug` : jusqu'à **`10`** repères visibles (davantage en zoom rapproché).
     - `/compare-3d` : jusqu'à **`6`** / maquette pour `1–2` domaines, **`4`** / maquette pour `3–4` domaines, **`2`** / maquette au-delà de `4` domaines.
- **Interaction en mode `Explorer`** :
  - Clic sur un `.landmark-tag` dans `/explore/:slug` déclenche un **zoom fluide (`550 ms`)** vers ce village/secteur !
- **Contexte géographique léger** :
  - Sur les cartes de maquettes dans le panneau droit de `/compare-3d` (et le sous-titre de `/explore/:slug`), afficher de façon compacte le **drapeau + région** (ex. `FR · Savoie`, `CH/IT · Valais · Valle d'Aosta`, `US · Colorado`) pour situer immédiatement chaque domaine.
- **Parité Capture PNG (`snapshotComposer.ts`)** :
  - Les repères visibles (non masqués par collision) lorsque `showLandmarks === true` sont également dessinés sobrement sur les captures PNG exportées.

---

## 3. Plan de Tests & Vérification (`T-LMK-01..03`)

| ID | Couverture | Vérification |
| :--- | :--- | :--- |
| `T-LMK-01` | Extraction locale & déduplication (`landmarks.test.ts`) | Vérifie sur *Les Trois Vallées* (5 secteurs propres sans doublon `Val Thorens - Orelle`), *Les Portes du Soleil* (secteurs propres sans doublon composite), nettoyage des noms de remontées (`Grande Motte`, `Cime Caron`), et filtrage spatial anti-bruit OSM (`<= 950 m` des pistes rejette Moûtiers/Modane tout en gardant Tignes/Val-d'Isère/Zermatt/Cervinia). |
| `T-LMK-02` | State & URL (`shareService.test.ts`) | `showLandmarks === true` par défaut (omis de l'URL), `landmarks=0` émis quand masqué, round-trip hydration propre. |
| `T-LMK-03` | QA live navigateur (`1280×800`, Dark + Topo Light + mobile `390×844`) | Vérifier *Les Trois Vallées vs Les Portes du Soleil* (noms de secteurs visibles & lisibles sans aucun chevauchement !), *Tignes - Val d'Isère* & *Zermatt - Cervinia* en `Explorer` (villages + sommets OSM filtrés + clic zoom secteur + toggle `📍 Repères` OFF/ON), `0` erreur console/HTTP, `0` débordement mobile. |
