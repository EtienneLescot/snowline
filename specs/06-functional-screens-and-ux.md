# 06 — Spécification Fonctionnelle Détaillée (Écrans, Parcours & UX)

**Statut** : Validé v1.2.1  
**Dépendances** : [00-constitution.md](00-constitution.md), [01-data-model-and-standards.md](01-data-model-and-standards.md), [02-sources-and-pipeline.md](02-sources-and-pipeline.md), [03-mcp-ai-interface.md](03-mcp-ai-interface.md), [04-threejs-viewer-and-3d-pack.md](04-threejs-viewer-and-3d-pack.md), [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md)

---

## 1. Architecture de Navigation, Routing & État Global (`REQ-UX-01`)

### 1.1. Carte des routes

| Route | Écran | Rôle principal |
| :--- | :--- | :--- |
| `/` | Redirection → `/bible` | Point d'entrée par défaut (conserve les query params éventuels si `mode=compare` hérité d'un lien). |
| `/bible` | **Écran 1 — Bible Mondiale & Classement Pondéré** | Exploration exhaustive (~6 900 domaines alpins), filtrage, pondération temps réel, sélection pour comparaison. |
| `/compare-3d` | **Écran 2 — Table Comparative 3D 1:1** | Comparaison spatiale à échelle réelle stricte de 2 à 12 maquettes topographiques (rangée unique 1–4, grille multi-rangées 1:1 au-delà). |
| `/explore/:slug` | **Écran 3 — Exploration Solo 3D & Inspecteur** | Immersion dans un massif unique, picking pistes/remontées, profil altimétrique 2D↔3D, hypsométrie & neige. |
| `/versus` | **Écran 4 — Face-à-Face Analytique** | Duel multi-standards 2D (radar, `Snowline-Surf`, `Snowline-Lin`, hypsométrie superposée, pentes, VTMH, ERA5). |
| `/methodology` | **Écran 5 — Standards, Méthodologie & Sources** | Explication transparente des formules, audit technique par domaine, état des connecteurs, attributions et config MCP. |

### 1.2. Sérialisation URL & Deep-Linking (Parité MCP ↔ Viewer)

Tout état de comparaison est reflété dans les paramètres URL afin d'assurer le partage direct et la compatibilité 1:1 avec l'outil MCP `build_3d_comparison_link` :

| Paramètre | Valeurs valides | Défaut | Écrans concernés |
| :--- | :--- | :--- | :--- |
| `domains` | Liste de slugs séparés par virgule (max 12, ex. `les-3-vallees-fr,zermatt-ch`) | `""` | Tous (synchronise le `ComparisonDock`) |
| `std` | `surf_groomed` \| `surf_active` \| `lin_effective` \| `lin_raw` | `surf_groomed` | Bible, Versus, Table 3D |
| `units` | `metric` \| `imperial` \| `dual` | `metric` | Tous |
| `lang` | `fr` \| `en` | `fr` | Tous |
| `theme` | `dark` \| `topo_light` | `dark` | Tous |
| `align` | `absolute` \| `base` | `absolute` | Table 3D |
| `exag` | Flottant dans `[1.0, 2.5]` | `1.0` | Table 3D, Explore 3D |
| `orient` | `optimal` \| `north` | `optimal` | Table 3D |
| `snowline` | Altitude en mètres (`800..3500`) ou absent (inactif) | absent | Table 3D, Explore 3D, Versus |
| `colorBy` | `difficulty` \| `slope` \| `linear_audit` \| `snowmaking` | `difficulty` | Table 3D, Explore 3D |
| `terrain` | `alpine_topo` \| `aspect` \| `hypsometry` | `alpine_topo` | Table 3D, Explore 3D |
| `mood` | `carto_alpine` \| `bluebird_snow` \| `alpenglow` \| `storm_powder` \| `night_ski` | `carto_alpine` | Table 3D, Explore 3D |
| `buildings` | `0` \| `1` (bâtiments 3D OSM à la demande) | `0` | Table 3D, Explore 3D |
| `live` | `0` \| `1` (mode Météo Live / Historique opt-in) | `0` | Table 3D, Explore 3D |
| `liveDate` | Date ISO `YYYY-MM-DD` (archive Open-Meteo ; implique `live=1`) | absent (`Live Now`) | Table 3D, Explore 3D |
| `preset` | `balanced_explorer` \| `vertical_and_steep` \| `snow_sure` \| `mega_domain` \| `family_cruiser` \| `custom` | `balanced_explorer` | Bible, Versus |
| `w` | Vecteur compact de poids (ex. `surf:30,drop:25,snow:25,steep:20`) | selon `preset` | Bible, Versus |
| `scope` | `linked_and_standalone` \| `subresorts` \| `regional_passes` \| `all` | `linked_and_standalone` | Bible |
| `countries` | Codes ISO2 séparés par virgule (ex. `FR,CH`) | `""` | Bible |

### 1.3. Détection automatique du mode de données (Statique vs `snowline serve`)

Au démarrage de l'application :
1. Le client effectue un `GET /api/health` (timeout `500 ms`).
2. **Si `200 OK` avec `{ "mode": "local_server", "on_demand_3d": true }`** :
   - Les packs 3D sont chargés via `/api/packs/:slug/*` (génération à la volée `< 2 s` pour n'importe lequel des ~6 900 domaines).
   - Un indicateur discret `Local · 3D à la volée` apparaît dans l'écran 5 et le tooltip du header.
3. **Sinon (404 / erreur réseau)** :
   - Bascule transparente en **Mode Statique** (`./catalog.json`, `./packs/:slug/*`).
   - Les domaines possédant un pack pré-exporté portent le drapeau `has_3d_pack: true` dans `catalog.json`. Les autres restent 100 % exploitables dans la Bible, le Classement et le Face-à-Face 2D, avec un guide clair si l'utilisateur demande leur vue 3D.

---

## 2. Langue (`i18n`), Unités & Conventions Visuelles (`REQ-UX-02`)

### 2.1. Internationalisation
- Langue par défaut : **Français (`fr`)**.
- Tous les libellés d'interface passent par un catalogue typé `i18n/fr.ts` et `i18n/en.ts` dès la v1 (zéro chaîne en dur dans les composants).

### 2.2. Bascule d'unités (instantanée, sans rechargement)
| Grandeur | `metric` (défaut) | `imperial` | `dual` |
| :--- | :--- | :--- | :--- |
| Surface | `ha` (ou `km²` pour emprise) | `acres` (`sq mi` pour emprise) | `412 ha · 1 018 ac` |
| Longueur piste | `km` | `mi` | `142 km · 88 mi` |
| Altitude / Dénivelé | `m` | `ft` | `2 450 m · 8 038 ft` |
| Neige | `cm` | `in` | `420 cm · 165 in` |
| Température | `°C` | `°F` | `-4,2 °C` |
| Pente | `deg` (`%` en tooltip) | `deg` (`%` en tooltip) | `24° (45 %)` |

### 2.3. Conventions de rigueur visuelle
- **Chiffres tabulaires** : `font-variant-numeric: tabular-nums` obligatoire sur tous les tableaux, scores, altitudes et HUD 3D.
- **Valeurs manquantes (`NA`)** : toujours affichées comme `—` en opacité réduite avec tooltip explicatif (`"Donnée absente des sources actuelles — exclue du calcul de score"`). Jamais converties en `0`.
- **Couleurs de slots de comparaison (constantes sur les 5 écrans, 12 slots `A`–`L`)** :
  - Slot A : **Cyan alpin** `#38bdf8` · Slot B : **Corail vif** `#fb7185` · Slot C : **Ambre solaire** `#fbbf24` · Slot D : **Émeraude glacier** `#34d399`
  - Slots E–L : **Lavande** `#a78bfa`, **Mandarine** `#fb923c`, **Turquoise** `#2dd4bf`, **Rose alpin** `#f472b6`, **Citron vert** `#a3e635`, **Bleu azur** `#60a5fa`, **Fuchsia** `#e879f9`, **Or** `#facc15` (variantes saturées haute lisibilité en thème *Papier Topo*).
- **Badges de certitude** :
  - `Mesuré` (pastille discrète `#10b981`) : géométrie mesurée / polygone OSM / MNT.
  - `Estimé` (pastille discrète `#f59e0b`) : largeur modélisée `width_model_v1`, terrain actif MNT, climatologie ajustée P50.
  - `Déclaratif` (pastille neutre `#94a3b8`) : uniquement dans l'onglet Audit de l'Écran 5.

---

## 3. Composants Transverses Persistants (`REQ-UX-03`)

### 3.1. Barre de Navigation Globale (`TopNav`, hauteur `52 px`)

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ [▲ SNOWLINE]  Bible   Table 3D   Explorer   Face-à-Face   Méthodo  │ [🔍 Rechercher ⌘K]  │
│                                    │ [Std: Surface ▾] [M/Imp/Dual] [☀/☾] [FR/EN]         │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Onglets de navigation** : l'onglet actif est souligné ; `Table 3D` et `Face-à-Face` affichent un compteur pastille si le panier contient 1 à 12 domaines. `Explorer` ouvre le dernier domaine exploré (ou le Slot A du panier, sinon le premier domaine étalon).
- **Bouton / Barre `Rechercher (Ctrl+K / /)`** : ouvre la **Command Palette**.
- **Sélecteur `Standard actif`** : bascule la métrique vedette de taille mise en avant dans la Bible et les comparaisons :
  1. `Surface damée (Snowline-Surf)` *(défaut)*
  2. `Terrain skiable actif (Snowline-Surf)`
  3. `Longueur utile 3D (Snowline-Lin)`
  4. `Longueur brute 3D (OSM)`
- **Bascule Unités** : cycle ou menu rapide `Métrique` / `Impérial` / `Dual`.
- **Thème** : `Sombre Alpin` (`#0d1219`, défaut) / `Papier Topo` (`#f4f3ee`, style Swisstopo).

### 3.2. Command Palette (`Ctrl+K` ou `/`)
- Recherche client-side instantanée (`< 30 ms` sur ~6 900 domaines) sur `name`, `aliases`, `locality`, `region_names`, `country_names`.
- Chaque résultat affiche : Nom, drapeau(x) pays (multi-drapeaux si transfrontalier), badge hiérarchique (`Relié`, `Secteur`, `Forfait régional`), Surface damée + Km utiles + Altitude max, et pastille `3D` si disponible.
- **Raccourcis clavier dans la palette** :
  - `↑` / `↓` : parcourir les résultats ;
  - `Entrée` : ouvrir en **Exploration Solo 3D** (`/explore/:slug`) ;
  - `Shift+Entrée` : **épingler / retirer** du `ComparisonDock` sans fermer la palette ;
  - `Échap` : fermer.

### 3.3. Panier de Comparaison Persistant (`ComparisonDock`, bas d'écran)
Visible sur tous les écrans dès qu'au moins 1 domaine est épinglé (repliable en pilule compacte sur `/compare-3d` pour maximiser la vue 3D).

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ COMPARAISON (3/12) [●A Les 3 Vallées ×] [●B Zermatt ×] [●C Vail ×] [+ Ajouter]           │
│                                      [Vider]  [📊 Face-à-Face]  [🏔️ Comparer en 3D 1:1] │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Capacité maximale** : **12 domaines** (défilement horizontal fluide dans le ruban des pilules au-delà de quelques stations). Si l'utilisateur tente d'en ajouter un 13e, toast non bloquant : `"Maximum 12 domaines simultanés — retirez-en un pour en ajouter un autre."`
- **Réordonnancement** : glisser-déposer (ou flèches `←`/`→` sur la pilule) pour changer l'ordre gauche → droite des maquettes sur la Table 3D et des colonnes du Face-à-Face.
- **Persistance** : sauvegardé dans `localStorage` (`snowline.comparison.v1`) et surchargé si un paramètre `?domains=...` est présent dans l'URL.

### 3.4. Modale de Sélection de Secteurs (`RegionalPassSectorPicker`)
Déclenchée automatiquement si l'utilisateur tente d'ouvrir sur `/compare-3d` ou `/explore/:slug` un domaine dont `is_single_block_3d_eligible == false` (`span_max_m > 40 000 m`, ex. *Dolomiti Superski* ou *Ski Amadé*) :
- Explique en une phrase : *"Ce forfait régional regroupe plusieurs secteurs non reliés skis aux pieds sur plus de 40 km. Sélectionnez jusqu'à 12 secteurs à afficher en maquettes 3D 1:1 côte à côte :"*
- Liste triée par disponibilité 3D (en mode statique) puis surface damée des sous-secteurs (`child_domain_ids`) avec case à cocher, surface, km utiles, altitude et étendue métrique, accompagnée des raccourcis **"Tout sélectionner (max 12)"** et **"Tout désélectionner"**.
- Bouton principal : **"Ouvrir les secteurs sélectionnés en 3D"**, bouton secondaire : **"Voir la fiche agrégée dans Face-à-Face / Bible"**.

---

## 4. Spécification Écran par Écran

---

### Écran 1 — `/bible` : Bible Mondiale & Classement Pondéré (`REQ-UX-04`)

#### 4.1. Objectif
Permettre d'explorer l'intégralité du corpus mondial, de filtrer finement, de pondérer ses propres critères en direct pour produire un classement personnalisé et de constituer sa sélection comparative.

#### 4.2. Layout (Desktop ≥ 1280 px)

```text
┌───────────────────────────┬──────────────────────────────────────────────────────────────┐
│ FILTRES & PONDÉRATION     │ BARRE D'ÉTAT : "4 812 domaines affichés · Scope: Reliés"     │
│ (Tiroir 310 px rétract.)  │ [Rechercher dans le tableau...]  [Tri: Score ▾] [Export CSV] │
│                           ├──────────────────────────────────────────────────────────────┤
│ [Onglet: Pondération]     │ # │ Score │ Domaine          │ Surf. Damée │ Terrain │ Km 3D │
│ Presets :                 │───┼───────┼──────────────────┼─────────────┼─────────┼───────┤
│ (Équilibré) (Pente)       │ 1 │ 94.2  │ Les 3 Vallées FR │ 1 240 ha    │ 4 850 ha│ 432 km│
│ (Neige) (Méga) (Famille)  │   │ ████  │ Relié · 6 sous-s.│             │         │       │
│                           │ 2 │ 91.8  │ Zermatt CH/IT    │   860 ha    │ 3 920 ha│ 288 km│
│ Curseurs de poids (0-100) │   │ ████  │ Relié · Transfr. │             │         │       │
│ • Surface damée    [25%]  │ 3 │ 89.4  │ Vail US          │   780 ha    │ 2 140 ha│ 215 km│
│ • Terrain actif    [15%]  │   │ ████  │ Autonome         │             │         │       │
│ • Km utiles 3D     [15%]  │ ... (Liste virtualisée 60 FPS — ~6 900 lignes sans lag)      │
│ • Dénivelé continu [15%]  │                                                              │
│ • Altitude P50     [10%]  │ Actions par ligne (au survol ou colonne fixe droite) :       │
│ • Neige ERA5       [10%]  │ [ + Comparer ]  [ 🏔️ 3D ]  [ ↗ Explorer ]                     │
│ • Raideur (P90)    [ 5%]  │                                                              │
│ • Remontées (VTMH) [ 5%]  │                                                              │
│                           │                                                              │
│ Normalisation: [Pct|MinM] │                                                              │
│ Complétude min: [70% ──●] │                                                              │
│                           │                                                              │
│ [Onglet: Filtres]         │                                                              │
│ • Périmètre hiérarchique  │                                                              │
│ • Pays (multi-select)     │                                                              │
│ • Plage Surface / Km      │                                                              │
│ • Plage Altitude P50/Max  │                                                              │
│ • Dénivelé continu min    │                                                              │
│ • Neige ERA5 min          │                                                              │
│ • Pack 3D dispo (statique)│                                                              │
└───────────────────────────┴──────────────────────────────────────────────────────────────┘
```

#### 4.3. Spécification des colonnes du tableau
1. **Rang (`#`)** : rang calculé dynamiquement dans le jeu filtré (`1..N`).
2. **Score (`/100`)** : calculé en temps réel selon `REQ-STD-09` ; micro-barre empilée horizontale montrant visuellement la contribution des 3 critères dominants + pastille si `data_completeness_pct < 100%` (tooltip détaillant les critères présents/manquants).
3. **Domaine** : Nom principal, drapeau(x) ISO2 (plusieurs drapeaux si transfrontalier), région, badge niveau (`Relié`, `Autonome`, `Secteur de X`, `Forfait régional`). Clic sur le nom → ouvre `/explore/:slug`.
4. **Surface Damée (`Snowline-Surf`)** *(colonne mise en valeur si `std=surf_groomed`)* : valeur `ha` / `acres`, tooltip indiquant le `%` de surface issue de polygones mesurés vs largeur modélisée.
5. **Terrain Actif (`Snowline-Surf`)** : valeur `ha` / `acres` filtrée pentes MNT $< 55^\circ$.
6. **Km Utiles 3D (`Snowline-Lin`)** : valeur `km` / `mi` dédoublonnée, tooltip affichant la décomposition *(Damé skiable + Liaisons plates + Itinéraires freeride)*.
7. **Dénivelé** : valeur principale = **Dénivelé continu max (DAG)** ; sous-ligne grise = amplitude totale (`min → max`).
8. **Altitude `P50`** : altitude médiane pondérée par les pistes + sous-ligne `% > 2000 m`.
9. **Pente `P90`** : angle en degrés + mini-barre 5 couleurs de distribution objective des pentes.
10. **Neige (ERA5 10 ans)** : jours $\ge 30\,\text{cm}$ (ajusté P50, badge discret `Est.`) + cumul moyen ; tooltip affichant les valeurs brutes ERA5 et l'altitude de la maille.
11. **Actions** : bouton toggle `+ Comparer` (ajoute/retire du `ComparisonDock`, prend la couleur du slot attribué), bouton `3D` (ouvre `/explore/:slug` ou déclenche `RegionalPassSectorPicker` si forfait régional).

#### 4.4. Interactions & Règles fonctionnelles
- **Réactivité pondération** : glisser un curseur de poids recalcule les scores et retrie la liste en `< 25 ms` (worker Web ou calcul optimisé sur tableaux typés `Float64Array`). Si l'utilisateur touche un curseur, le preset passe automatiquement à `Personnalisé` (`custom`).
- **Tri manuel** : cliquer sur un en-tête de colonne trie par cette colonne (asc/desc) tout en conservant le score visible.
- **Export CSV** : télécharge un CSV UTF-8 BOM contenant les domaines filtrés courants, leurs métriques dans les unités actives, leurs scores et les métadonnées de méthode/sources en en-tête.
- **États** :
  - *Chargement* : skeleton 12 lignes + barre de progression du chargement de `catalog.json`.
  - *Vide (après filtres)* : message explicite *"Aucun domaine ne correspond à ces critères (0 sur N domaines)"* + bouton **"Réinitialiser les filtres"** + indication du filtre le plus restrictif.

---

### Écran 2 — `/compare-3d` : Table Comparative 3D 1:1 (`REQ-UX-05`)

#### 4.5. Objectif
Permettre de comparer visuellement et physiquement **2 à 12 domaines skiables sur un plateau métrique unique à l'échelle 1:1**, sans aucune déformation d'échelle entre stations.

#### 4.6. Layout

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ HUD 3D : [Alt. Absolue | Base Alignée] [Exag: 1.0× ──●] [Orient: Optimale | Nord]       │
│          [❄ Limite Neige: OFF / 2000 m ──●] [Pistes: Diff. ▾] [Terrain: Topo ▾] [Cam ▾] │
├────────────────────────────────────────────────────────────────┬─────────────────────────┤
│                                                                │ PANNEAU COMPARE (310px) │
│   [Bandeau échelle 1:1 : 1 carreau = 1 km · Rapport ×4,2]      │ (Rétractable)           │
│                                                                │                         │
│     [●A Les 3 Vallées]       [●B Zermatt]       [●C Vail]      │ • Résilience Neige Live │
│       (Focus: 1)              (Focus: 2)        (Focus: 3)     │   (si Limite Neige ON)  │
│        /\  /\                   /\                              │   A: 78% surf. > 2000m  │
│       /  \/  \                 /  \              /\/\          │   B: 96% surf. > 2000m  │
│     ┌──────────┐             ┌──────┐          ┌──────┐        │   C: 100% surf.> 2000m  │
│     │  Socle A │             │SocleB│          │SocleC│        │                         │
│   ══╧══════════╧═════════════╧══════╧══════════╧══════╧═══     │ • Ratios d'échelle 1:1  │
│   Grille métrique 1 km ··· Tour d'altitude 1000..4000 m        │   Emprise, Surf, Drop   │
│                                                                │                         │
│   [Légende active bas-gauche]              [Boussole 3D 🧭]    │ • Récapitulatif rapide  │
│                                                                │   par maquette + lien   │
│                                                                │   "Explorer en solo ↗"  │
├────────────────────────────────────────────────────────────────┴─────────────────────────┤
│ [ComparisonDock persistant]                                                              │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

#### 4.7. Règles géométriques & de rendu 3D (zéro ambiguïté)
- **Échelle invariante** : `1 unité Three.js = 100 mètres réels` sur $X$, $Y$ et $Z$ pour **toutes** les maquettes.
- **Placement sur le plateau 1:1** :
  - Pour $k \in [1..4]$ maquettes : alignement en **rangée horizontale unique** sur l'axe $X$ dans l'ordre du `ComparisonDock`, centrée autour de $X = 0$, espacée par $\text{gap}_X = \max(2400\,\text{m},\; 0.24 \times \overline{\text{width}})$.
  - Pour $k \in [5..12]$ maquettes : bascule automatique en **grille architecturale multi-rangées 1:1** (`3` colonnes pour `5..6`, `4` colonnes pour `7..12`), chaque rangée étant centrée en $X$ et espacée en $Z$ par $\text{maxRowDepth} + \text{gap}_Z$ ($\text{gap}_Z = \max(2600\,\text{m},\; 0.28 \times \overline{\text{depth}})$), la grille métrique `1 km` et la caméra d'ensemble cadrant l'intégralité des axes $X$ et $Z$.
- **Socles architecturaux** : chaque maquette possède des parois latérales fermées descendant jusqu'à une base commune propre :
  - En mode **Altitude Absolue** : la base de la table est fixée à `table_floor_m = floor((min_terrain_y - 200) / 500) * 500` (arrondi au multiple de 500 m inférieur, plancher 0 m). Une station haute comme Zermatt repose donc sur un socle visiblement plus haut qu'une station de moyenne montagne comme La Clusaz, et un **plan d'altitude 2000 m** coupe immédiatement les deux massifs à leur vraie altitude relative.
  - En mode **Base Alignée** : chaque maquette est translatée verticalement de sorte que son `skiable_min_y_m` soit aligné sur `Y = 0` (transition animée fluide `450 ms` ease-out).
- **Repères métriques dans la scène** :
  - Grille horizontale au sol graduée tous les `1 km` (lignes majeures tous les `5 km` avec cotes chiffrées) ;
  - **Tour d'altitude verticale** placée à gauche de la première maquette, graduée tous les `500 m` (en mode absolu : `1000 m, 1500 m, … 4000 m` ; en mode base alignée : `+500 m, +1000 m, +1500 m, +2000 m`).
- **Étiquettes flottantes (`CSS2DRenderer`)** : ancrées au-dessus du sommet de chaque maquette, lisibles à n'importe quelle distance de zoom :
  - Pastille couleur Slot + Nom + Surface damée + Altitude min–max + bouton `Focus (1..4)` + lien `Explorer`.
  - Si deux domaines présentent un **ratio d'échelle $> 5\times$** (ex. *Les 3 Vallées* vs *La Loge des Gardes*), l'étiquette de la petite maquette reste toujours cliquable et un indicateur en haut du canvas affiche : `Échelle 1:1 active · Rapport emprise ×20,8 · Touches 1–4 pour zoomer sur une maquette`.
- **Plan interactif de Limite Pluie-Neige (`snowline`)** :
  - Activé par toggle ou touche `S`, réglable de `800 m` à `3 500 m` (pas `50 m`).
  - En mode *Base Alignée*, activer la limite pluie-neige bascule automatiquement en mode *Altitude Absolue* (avec toast explicatif : *"Passage en Altitude Absolue pour appliquer une limite pluie-neige commune"*), car une isotherme n'a de sens physique qu'en altitude réelle !
  - Le shader terrain et pistes désature/teinte en gris-brun tout ce qui est sous `snowline_m` et conserve l'éclat alpin au-dessus ; le panneau droit met à jour en temps réel (`< 16 ms`) le `% de surface damée` et les `km utiles` situés au-dessus de la ligne pour chaque maquette (interpolés sur la courbe hypsométrique).
- **4 Modes de coloration des pistes** :
  1. `Difficulté normalisée` (Vert `#22c55e`, Bleu `#3b82f6`, Rouge `#ef4444`, Noir `#1e293b` liseré blanc, Freeride/Jaune `#eab308`).
  2. `Pente réelle mesurée` (échelle perceptuelle uniforme daltonisme-safe : `<10°` bleu clair → `10–18°` vert → `18–26°` jaune → `26–35°` orange → `>35°` magenta).
  3. `Audit Linéaire (Snowline-Lin)` : pistes comptées `100%` en cyan, tronçons partagés/dédoublonnés (`overlap_factor < 1`) en violet, liaisons/catwalks plats en pointillés ambre.
  4. `Neige de culture` : pistes équipées d'enneigeurs en bleu glacier lumineux, pistes en neige naturelle en gris clair discret.
- **3 Modes de rendu terrain** :
  1. `Cartographie Alpine` : hillshade réaliste + courbes de niveau anti-aliasées en shader fragment (fines tous les `100 m`, accentuées tous les `500 m`).
  2. `Exposition (Versants)` : dégradé directionnel selon la normale terrain (Nord = bleu glacier `#38bdf8`, Est/Ouest = gris neutre, Sud = terre/ambre `#f59e0b`).
  3. `Hypsométrie` : dégradé altitudinal doux (forêt vallée → alpage → roche → glacier).
- **Toggles supplémentaires** : `Afficher remontées` (ON par défaut), `Surligner plus long dénivelé continu (DAG)` (OFF par défaut).
- **Extensions v1.2 sur la Table 3D** *(détail normatif dans [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md))* :
  - Sélecteur des **5 Ambiances Atmosphériques** (`Carto Alpine`, `Grand Beau · Neige`, `Crépuscule · Alpenglow`, `Jour Blanc · Tempête`, `Nocturne`) coexistant avec `Exposition` et `Hypsométrie` (`REQ-MOOD-01..03`) ;
  - Pilule **`Bâtiments 3D` / `3D Buildings`** (OFF par défaut sur `/compare-3d` pour garder la comparaison d'échelle épurée, activable à la demande sur toutes les maquettes en 1 *draw call* par domaine, `REQ-BLD-01..04`) ;
  - Bouton opt-in **`Vue Live` / `Live View`** + sélecteur de **Date Historique** appliquant à chaque maquette sa propre limite pluie-neige, ses particules 3D neige/pluie différenciées par altitude et sa fiche météo compacte (`REQ-LIVE-01..05`).

#### 4.8. Raccourcis clavier (Table 3D)
| Touche | Action |
| :--- | :--- |
| `1`–`9` | Transition caméra fluide (`550 ms`) centrée sur la maquette 1 à 9 (slots `A`–`I`) |
| `0` ou `F` | Réinitialiser la caméra sur la vue d'ensemble de toute la table |
| `A` | Basculer *Altitude Absolue* ↔ *Base Alignée* |
| `S` | Activer / désactiver le plan *Limite Pluie-Neige* |
| `T` | Vue zénithale (plan topographique pur de dessus) |
| `P` | Vue profil latéral (face frontale pure pour comparer les altitudes) |
| `L` | Afficher / masquer les remontées mécaniques |

#### 4.9. États limites (Table 3D)
- **État vide (0 domaine dans le panier)** : écran d'accueil centré sur une table topographique vide proposant **4 comparaisons pré-construites en 1 clic** :
  1. *Géants Alpins* : Les 3 Vallées vs Zermatt
  2. *Europe vs Amérique du Nord* : Tignes–Val d'Isère vs Vail
  3. *Choc d'Échelle 1:1* : Les 3 Vallées vs La Clusaz vs La Loge des Gardes
  4. *Poudreuse vs Altitude* : Niseko United vs Zermatt
- **1 seul domaine dans le panier** : affiche la maquette seule avec un emplacement fantôme `+ Ajouter un domaine à comparer (Ctrl+K)` à sa droite.
- **Chargement à la volée (`snowline serve`)** : chaque emplacement en cours de génération affiche un socle wireframe pulsant + libellé *"Extraction relief Terrarium & assemblage 3D…"* sans bloquer les maquettes déjà prêtes.
- **Pack 3D indisponible (mode statique)** : emplacement remplacé par une carte propre indiquant *"Maquette 3D non pré-exportée en mode statique"*, un bloc copiable `snowline export-3d --domains <slug>` et deux boutons : *"Comparer en Face-à-Face 2D"* / *"Retirer de la table"*.
- **WebGL2 indisponible** : panneau d'alerte explicite proposant de basculer immédiatement vers `/versus` (Face-à-Face 2D).

---

### Écran 3 — `/explore/:slug` : Exploration Solo 3D & Inspecteur de Piste (`REQ-UX-06`)

#### 4.10. Objectif
Offrir une exploration détaillée d'un seul massif en 3D, jusqu'au niveau individuel de chaque piste et remontée mécanique, avec profil altimétrique synchronisé 2D↔3D et fiche scientifique complète.

#### 4.11. Layout

```text
┌──────────────────────────────────────────────────────────┬───────────────────────────────┐
│ BARRE SOLO : [← Retour]  Zermatt (CH/IT)  [+ Comparer]   │ INSPECTEUR LATÉRAL (360 px)   │
│ [Exag 1.0×] [Neige] [Pistes ▾] [Terrain ▾] [⚡ Max Drop] │ [Synthèse] [Pistes/RM] [Neige]│
├──────────────────────────────────────────────────────────┤                               │
│                                                          │ • Carte Identité & Standards  │
│                    CANVAS THREE.JS                       │   Surf. damée : 860 ha        │
│            (Picking pistes & remontées actif)            │   Terrain actif : 3 920 ha    │
│                                                          │   Km utiles 3D : 288 km       │
│        [Marqueur sphérique 3D synchronisé au graphe]     │   Dénivelé continu : 2 263 m  │
│                                                          │   Altitude P50 : 2 740 m      │
│                                                          │                               │
│                                                          │ • Courbe Hypsométrique (200m) │
│                                                          │   (Survol = bande sur 3D !)   │
│                                                          │                               │
│                                                          │ • Rose des Expositions (8dir) │
├──────────────────────────────────────────────────────────┤                               │
│ TIROIR PROFIL ALTIMÉTRIQUE 2D (180 px, si sélection)     │ • Climatologie ERA5 (10 ans)  │
│ Piste : Matterhorn Glacier Run (Rouge · P90: 21°)  [×]   │   Brut ERA5 vs Ajusté P50     │
│ 3800m ╲___                                               │   Sondage Bas / Milieu / Haut │
│ 2600m     ╲_____       [Curseur sync 3D ──●── 2940 m]    │                               │
│ 1620m           ╲____  Pente locale: 19,4° (35 %)        │                               │
└──────────────────────────────────────────────────────────┴───────────────────────────────┘
```

#### 4.12. Interactions spécifiques
- **Picking 3D (Raycasting pistes & remontées)** :
  - Survol d'une piste/remontée → curseur `pointer`, léger éclaircissement de la ligne et tooltip compact (Nom + difficulté/type + longueur).
  - Clic → sélection active : la piste est surlignée avec halo lumineux, les autres pistes passent à 45 % d'opacité pour la lisibilité, et le **tiroir Profil Altimétrique 2D** s'ouvre en bas du canvas.
- **Synchronisation bidirectionnelle Profil 2D ↔ 3D** :
  - Déplacer la souris le long du graphe d'altitude 2D déplace un **repère lumineux 3D** exactement à l'abscisse curviligne correspondante sur la piste dans la scène Three.js, avec lecture instantanée de la distance parcourue, de l'altitude et de la pente locale sur fenêtre de 50 m.
  - Le graphe 2D est coloré par tranche de pente locale afin de repérer immédiatement les murs raides et les faux-plats/catwalks.
- **Action `⚡ Plus long dénivelé continu (DAG)`** :
  - Surligne et anime en 3D la séquence exacte de pistes composant le plus long dénivelé continu skiable sans remontée mécanique, et ouvre son profil altimétrique combiné dans le tiroir inférieur.
- **Onglet `Pistes & Remontées`** :
  - Liste filtrable (par difficulté, pente `> 26°`, liaisons/catwalks, enneigeurs, type de remontée) et triable (longueur, dénivelé, pente max 50 m, VTMH).
  - Cliquer sur un élément de la liste le sélectionne, centre la caméra 3D dessus et ouvre son profil.
- **Onglet `Hypsométrie & Neige`** :
  - **Survol d'une barre de l'histogramme hypsométrique (tranche de 200 m)** : illumine dynamiquement la bande d'altitude correspondante directement sur le terrain 3D !
  - **Double affichage ERA5-Land (`REQ-STD-07`)** : deux colonnes visuelles claires — *Mesure brute ERA5-Land* (avec altitude de la maille `era5_grid_elevation_m` et écart `elevation_bias_m`) et *Estimation ajustée à P50* (badge `Estimé`). Si `vertical_drop_m > 1000 m`, affiche le mini-tableau des 3 points de sondage (`Bas P10` / `Médian P50` / `Sommet P90`).
  - Encart neige de culture (`%` de km équipés).
- **Naviguer dans la hiérarchie** : si le domaine est un `LinkedArea` (ex. *Les 3 Vallées*), affiche des liens rapides vers ses `SubResort` (*Val Thorens*, *Méribel*, *Courchevel*…) ; s'il est un `SubResort`, affiche le lien vers son domaine relié parent.
- **Extensions v1.2 en Exploration Solo** *(détail normatif dans [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md))* :
  - **Recherche Adresse / Hôtel / Chalet** (Photon + repli Nominatim, sans clé API, non commercial) posant une balise 3D animée sur `heightmap.bin`, centrant la caméra, auto-activant `Bâtiments 3D` et ouvrant la **Carte d'Orientation Spatiale** (altitude exacte, piste la plus proche + badge `Ski-in / Ski-out` si `< 100 m`, gare de remontée la plus proche, position par rapport à la limite pluie-neige, `REQ-GEO-01..04`) ;
  - **5 Ambiances Atmosphériques**, **`Bâtiments 3D`** et **`Vue Live` / Date Historique** identiques à `/compare-3d` (`REQ-BLD-04`, `REQ-MOOD-02`, `REQ-LIVE-01..04`).

---

### Écran 4 — `/versus` : Face-à-Face Analytique Multi-Standards (`REQ-UX-07`)

#### 4.13. Objectif
Fournir une comparaison quantitative exhaustive et impartiale de **2 à 12 domaines** côte à côte sur toutes les dimensions scientifiques, avec lien direct vers la Table 3D.

#### 4.14. Structure verticale (5 sections lisibles & imprimables)
1. **En-tête Duel** : cartes des 2 à 12 domaines (couleurs A–L, pays, niveau hiérarchique, score global `/100`), bouton `+ Ajouter un domaine` (si `< 12`), et CTA principal **"Ouvrir ce duel sur la Table 3D 1:1"**.
2. **Section 1 — Radar Multi-Critères & Pondération Live** :
   - Graphique radar à 8 axes normalisés (`Surface damée`, `Terrain actif`, `Km utiles`, `Dénivelé continu`, `Altitude P50`, `Raideur P90`, `Neige ERA5`, `Puissance VTMH`), courbes superposées aux couleurs A/B/C/D ;
   - À droite : sélecteur de preset + 8 curseurs de pondération live recalculant le vainqueur global et la table de contribution par critère.
3. **Section 2 — Comparatif Multi-Standards de Taille (`Snowline-Surf` & `Snowline-Lin`)** :
   - Barres groupées pour : *Surface damée 3D*, *Terrain skiable actif*, *Emprise km²* ;
   - Barres empilées pour *Longueur utile 3D (`Snowline-Lin`)* décomposée en `Damé skiable` + `Liaisons/Catwalks` + `Itinéraires Freeride` ;
   - Tableau des ratios par rapport au Slot A (ex. `×0,69`, `×1,45`) et taux de dédoublonnage / couverture polygonale.
4. **Section 3 — Hypsométrie Superposée, Dénivelé & Expositions** :
   - **Courbes hypsométriques superposées** sur un axe vertical d'altitude commun (`500 m` → `4000 m`), couplées à un curseur interactif de **Limite Pluie-Neige** affichant instantanément la surface et les km survivants pour chaque station ;
   - Diagramme comparatif *Amplitude totale* vs *Plus long dénivelé continu (DAG)* ;
   - Roses des expositions (8 secteurs cardinaux) miniatures côte à côte.
5. **Section 4 — Pentes Objectives & Parc de Remontées** :
   - Barres empilées 100 % de répartition objective des pentes (`<10°`, `10–18°`, `18–26°`, `26–35°`, `>35°`) juxtaposées à la répartition des couleurs locales ;
   - Comparatif remontées : nombre total, part de débrayables/rapides (`%`), puissance **VTMH**, ratio `ha damés / remontée`.
6. **Section 5 — Climatologie Neige (ERA5-Land 10 ans)** :
   - Box-plots / barres d'intervalle `P20 – Moyenne – P80` des chutes hivernales (brutes & ajustées P50), jours $\ge 30\,\text{cm}$, température hivernale moyenne, altitude des mailles ERA5 et `%` neige de culture.

#### 4.15. État vide / incomplet
Si le panier contient `0` ou `1` domaine, affiche un panneau d'invitation clair avec recherche rapide pour ajouter un adversaire + les **4 duels pré-configurés** en 1 clic.

---

### Écran 5 — `/methodology` : Standards, Méthodologie & État des Sources (`REQ-UX-08`)

#### 4.16. Objectif
Garantir une transparence totale sur les algorithmes Snowline, permettre l'inspection technique/audit de n'importe quel domaine (incluant, à titre purement informatif et secondaire, les chiffres déclaratifs externes) et exposer la santé du pipeline + la configuration MCP.

#### 4.17. Structure en 3 onglets
1. **Onglet 1 — Standards Snowline (`Snowline-Surf v1` & `Snowline-Lin v1`)** :
   - Fiches illustrées (schémas SVG statiques propres) expliquant :
     - Comment `Snowline-Surf v1` calcule l'union 3D ($A/\cos\theta$) sans double comptage et le terrain actif filtré par pente MNT ($< 55^\circ$) ;
     - Comment `Snowline-Lin v1` dédoublonne micro-segment par micro-segment (ex. deux pistes en "Y") et isole les liaisons plates (`< 3.5°`) ;
     - Comment le DAG de dénivelé continu fonctionne et pourquoi l'altitude médiane `P50` et l'exposition Nord importent plus que le seul "sommet max" ;
     - Comment lire la réanalyse ERA5-Land (résolution 11 km, biais d'altitude, absence de neige de culture).
2. **Onglet 2 — Audit Technique d'un Domaine** :
   - Champ de sélection d'un domaine → tableau technique exhaustif :
     - Toutes les variantes calculées (`Snowline-Surf` damé 3D/2D, terrain actif, `Snowline-Lin` pur/damé/avec itinéraires, OSM brut 3D/2D) ;
     - Indicateurs qualité de données : `%` couverture polygones OSM, nombre de pistes réorientées (`was_reversed_during_norm`), écart médian MNT (`dem_reconciliation_median_delta_m`), altitude maille ERA5 (`era5_grid_elevation_m`), sources exactes et horodatages ;
     - Accordéon secondaire replié par défaut : **"Données déclaratives externes (Wikidata / tiers — informatif uniquement)"** affichant d'éventuelles valeurs déclarées et leur écart aux mesures Snowline, sans aucun impact sur les classements.
3. **Onglet 3 — Sources, Licences & Connexion IA (MCP)** :
   - Tableau de couverture & fraîcheur des sources (alimenté par `sources_status` dans `catalog.json` ou `/api/sources`) : OpenSkiData, AWS Terrarium DEM, Open-Meteo ERA5-Land, Wikidata — date snapshot, nb d'entités, couverture `%`, licence et texte d'attribution, incluant les services contextuels v1.2 (OpenStreetMap Overpass / Photon / Nominatim `ODbL 1.0` et Open-Meteo Forecast & Archive `CC BY 4.0`) ;
   - Indicateur de mode d'exécution (`Mode Statique` vs `Serveur Local snowline serve`) ;
   - **Carte "Connecter à votre assistant IA (MCP)"** : snippet JSON de configuration `snowline mcp --transport stdio` prêt à copier + liste des 8 outils MCP disponibles.

---

## 5. Responsive, Accessibilité & Résilience (`REQ-UX-09`)

- **Breakpoints** :
  - **Desktop (`≥ 1280 px`)** : layout complet multi-panneaux (expérience principale).
  - **Tablette / Laptop compact (`768–1279 px`)** : les panneaux latéraux (Filtres/Pondération Bible, Inspecteur Explore 3D, Panneau Compare 3D) deviennent des tiroirs coulissants (`drawer`) repliés par défaut pour préserver le viewport.
  - **Mobile (`< 768 px`)** : Bible (vue cartes empilées), Face-à-Face et Méthodologie pleinement utilisables ; sur `/compare-3d` et `/explore/:slug`, bandeau discret recommandant un écran plus large pour la comparaison multi-maquettes tout en autorisant l'interaction tactile (pinch-zoom / drag).
- **Accessibilité** : contrastes texte/fond `>= 4.5:1` (WCAG AA) dans les deux thèmes (`Sombre Alpin` et `Papier Topo`), navigation clavier complète dans la `TopNav`, la `Command Palette` et la `Bible`, palette de pentes daltonisme-safe (Viridis/Turbo perceptuelle).
- **Résilience** : toute erreur de chargement d'un fichier JSON/binaire ou erreur WebGL est isolée par composant (`ErrorBoundary` + bouton `Réessayer`), jamais d'écran blanc.

---

## 6. Critères d'Acceptation Fonctionnels (`REQ-UX-*`)

- [ ] **`REQ-UX-01`** : Recharger une URL `/compare-3d?domains=les-3-vallees-fr,zermatt-ch&align=base&exag=1.4&snowline=2200` restaure intégralement l'état exact de la scène 3D et du `ComparisonDock`.
- [ ] **`REQ-UX-02`** : Basculer `Métrique → Impérial → Dual` met à jour instantanément 100 % des valeurs affichées sur les 5 écrans sans rechargement réseau ; aucune valeur `NA` n'apparaît comme `0`.
- [ ] **`REQ-UX-03`** : Les couleurs de slots `A`–`L` (jusqu'à 12) restent strictement cohérentes entre le `ComparisonDock`, la `Table 3D`, le `Face-à-Face` et la `Bible` ; tenter d'ouvrir un domaine `> 40 km` (`is_single_block_3d_eligible == false`) en 3D déclenche systématiquement `RegionalPassSectorPicker`.
- [ ] **`REQ-UX-04`** : La Bible rend et trie ~6 900 domaines en `< 25 ms` lors de l'ajustement des curseurs de pondération, avec parité numérique exacte (`±0.01`) avec `snowline-core` Rust.
- [ ] **`REQ-UX-05`** : Sur la Table 3D, les maquettes (1 à 12, rangée unique 1–4 ou grille multi-rangées 5–12) respectent rigoureusement l'échelle 1:1, la bascule *Altitude Absolue* / *Base Alignée* s'anime proprement, les touches `1`–`9` et `0` fonctionnent, et le slider *Limite Pluie-Neige* met à jour le shader et les pourcentages survivants en temps réel (`60 FPS` cible).
- [ ] **`REQ-UX-06`** : Dans Exploration Solo, cliquer sur une piste ouvre le profil altimétrique 2D, et survoler le graphe 2D déplace en direct le marqueur 3D le long de la piste ; survoler une barre hypsométrique illumine la tranche d'altitude correspondante sur le relief 3D.
- [ ] **`REQ-UX-07`** : Dans Face-à-Face, les courbes hypsométriques partagent un axe d'altitude commun et le bouton "Ouvrir sur la Table 3D" conserve l'ordre des domaines et la limite pluie-neige active.
- [ ] **`REQ-UX-08`** : L'écran Méthodologie affiche clairement `Snowline-Surf v1` et `Snowline-Lin v1`, les attributions légales et isole toute donnée déclarative externe dans l'accordéon secondaire d'audit.
- [ ] **`REQ-UX-09`** : En mode `snowline serve`, cliquer "Voir en 3D" sur un domaine non pré-exporté génère et affiche sa maquette en `< 2 s` ; en mode statique, un domaine sans pack affiche le fallback propre avec commande CLI sans erreur bloquante.
