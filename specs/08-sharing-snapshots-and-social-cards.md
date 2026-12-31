# 08 — Partage d'État Complet, Captures 3D PNG & Cartes Sociales OG Dynamiques (SDD v1.5)

**Statut** : Validé v1.5  
**Dépendances** : [00-constitution.md](00-constitution.md), [04-threejs-viewer-and-3d-pack.md](04-threejs-viewer-and-3d-pack.md), [06-functional-screens-and-ux.md](06-functional-screens-and-ux.md), [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md)

---

## 0. Portée & Invariants Constitutionnels

Cette spécification définit l'expérience de **partage enrichi** dans Snowline à travers 4 piliers coordonnés :

1. **Sérialisation URL complète & restauration fidèle** (`REQ-SHR-01`, `REQ-SHR-02`) : ajout des paramètres 3D manquants (`lifts`, `dag`, `contour`), de l'angle exact de la caméra 3D (`cam`) et du repère hôtel/adresse en exploration solo (`pin`), sans polluer l'historique navigateur lors de la navigation orbitale.
2. **Bouton & Popover `Partager` dans la `TopNav`** (`REQ-SHR-03`) : accessible depuis les 5 écrans, responsive (icône seule sur écrans compacts), réunissant copie de lien, toggle d'inclusion caméra 3D, capture PNG 3D, partage natif Web Share API et raccourcis X / LinkedIn / Reddit.
3. **Capture PNG 3D haute lisibilité avec labels & cartouche** (`REQ-SHR-04`) : composition côté client d'un snapshot autonome combinant le rendu WebGL frais, les étiquettes des domaines / météo / sommets projetées en 2D et un discret cartouche d'échelle et d'attribution Snowline (téléchargement `.png` + copie presse-papiers image quand supportée).
4. **Cartes sociales Open Graph / Twitter dynamiques au bord (Cloudflare Worker)** (`REQ-SHR-05`, `REQ-SHR-06`) : réécriture légère des balises `<title>`, `og:*` et `twitter:*` pour chaque lien partagé (`/compare-3d?domains=…`, `/explore/:slug`, `/versus?domains=…`) à partir des noms réels et chiffres clés du catalogue, tout en laissant `/assets/*` servi en direct sans surcoût Worker.

### Préservation des invariants (`00-constitution.md`)
- **Zéro persistance serveur / zéro compte utilisateur (`REQ-CONST-02`)** : tout lien partagé est 100 % auto-porteur (*stateless*) dans son URL — aucune base de raccourcissement ni suivi analytique tiers.
- **Zéro surcoût GPU en navigation normale** : la capture PNG déclenche un rendu synchrone unique au moment du clic, sans activer `preserveDrawingBuffer: true` en permanence.
- **Sécurité XSS stricte** : toute métadonnée dynamique injectée dans le HTML côté Worker ou dans le titre client est échappée HTML (`&`, `<`, `>`, `"`, `'`) et bornée en longueur.

---

## 1. Contrat de Sérialisation URL Étendue (`REQ-SHR-01`)

Extension rétrocompatible de `REQ-UX-01` (`apps/viewer/src/state.ts`). Tous les nouveaux paramètres sont **optionnels** et **omis lorsqu'ils valent leur défaut**, afin de préserver des URLs lisibles.

| Paramètre | Format & bornes | Défaut (omis) | Écrans |
| :--- | :--- | :--- | :--- |
| `lifts` | `0` (masque les remontées 3D) | `1` (affichées) | `compare-3d`, `explore` |
| `dag` | `1` (affiche la chaîne DAG plus long dénivelé) | `0` | `compare-3d`, `explore` |
| `contour` | `1` (active l'isohypse au survol par défaut) | `0` | `compare-3d`, `explore` |
| `cam` | 6 flottants arrondis à 1 décimale : `px,py,pz,tx,ty,tz` (unités Three.js `WORLD_SCALE = 0.01`, soit précision `10 m`), bornés dans `[-2000, 2000]` | absent (vue globale auto) | `compare-3d`, `explore` |
| `pin` | `lat,lon,label` où `lat ∈ [-90, 90]`, `lon ∈ [-180, 180]` (arrondis à 5 décimales ≈ `1,1 m`), `label` tronqué à 80 caractères (UTF-8 encodé par `URLSearchParams`) | absent | `explore` |

### Règles de cycle de vie de `cam` et `pin` (`REQ-SHR-02`)
1. **Pas de spam `history.replaceState`** : la rotation/zoom de `OrbitControls` ne réécrit **jamais** `cam=` dans la barre d'adresse à chaque frame. Le paramètre `cam` est capturé **à la demande** lorsque l'utilisateur ouvre le menu *Partager* (via un fournisseur enregistré par l'écran actif).
2. **Restauration déterministe de `cam`** :
   - Lors de `hydrateFromLocation()`, si `?cam=...` est présent et valide (6 nombres finis dans les bornes), le store mémorise `pendingShareCamera: ShareCameraState | null`.
   - Dans `Compare3DScreen` et `Explore3DScreen`, une fois le(s) pack(s) 3D chargés et placés sur la table (y compris après application de `align`, `exag`, `orient`), si `pendingShareCamera` est défini, l'écran applique directement `camera.position.set(px, py, pz)` et `controls.target.set(tx, ty, tz)` + `controls.update()` **au lieu** du `fitCamera()` automatique, puis consomme (`consumePendingShareCamera()`) l'état afin que toute modification ultérieure de la sélection retrouve le cadrage automatique normal.
   - Le premier mouvement manuel utilisateur (`controls` event `'start'`) annule immédiatement toute animation en cours et laisse la main à l'utilisateur.
3. **Restauration déterministe de `pin` (`/explore/:slug`)** :
   - Lors de `hydrateFromLocation()`, si `?pin=lat,lon,label` est valide, le store mémorise `pendingSharePin: SharePinState | null`.
   - Une fois `Explore3DScreen` prêt (pack chargé + `hasValidGeoOrigin(manifest)`), l'écran convertit `(lat, lon)` en ENU via `geoToEnu`, vérifie `isInsideDomainBounds`, échantillonne l'altitude sol via `sampleHeightmapBilinear`, pose la balise 3D `PinMarker3D`, recalcule automatiquement la fiche de proximité *Ski-in / Ski-out* (`computePinProximity`), et active les bâtiments 3D si nécessaire.
   - Si `pendingShareCamera` est **également** présent avec `pendingSharePin`, la caméra partagée `cam` a priorité sur le *fly-to* automatique du pin.
   - Lorsque l'utilisateur pose ou efface un pin dans `/explore/:slug`, l'état du pin courant reste exposable au générateur de lien de partage (et est synchronisé dans `pin=` lors de la génération du lien).

### Contrats TypeScript (`apps/viewer/src/services/shareService.ts` & `state.ts`)

```ts
export interface ShareCameraState {
  px: number;
  py: number;
  pz: number;
  tx: number;
  ty: number;
  tz: number;
}

export interface SharePinState {
  lat: number;
  lon: number;
  label: string;
}

export interface ShareSnapshotResult {
  blob: Blob;
  filename: string;
  width: number;
  height: number;
}

export interface ShareableScreen {
  getShareCameraState?(): ShareCameraState | null;
  getSharePinState?(): SharePinState | null;
  captureShareSnapshot?(): Promise<ShareSnapshotResult | null>;
}
```

- **Fonctions pures testables (`shareService.ts`)** :
  - `serializeCameraParam(cam: ShareCameraState): string`
  - `parseCameraParam(raw: string | null): ShareCameraState | null`
  - `serializePinParam(pin: SharePinState): string`
  - `parsePinParam(raw: string | null): SharePinState | null`
  - `buildShareUrl(state: AppState, origin: string, opts: { includeCamera: boolean; camera?: ShareCameraState | null; pin?: SharePinState | null }): string`
  - `buildShareSummary(state: AppState): { title: string; text: string; filenameSlug: string }` (produit le titre humain de la vue : ex. `"Les Trois Vallées vs Vail — Snowline 1:1 3D"` ou `"Zermatt – Breuil-Cervinia (3D) — Snowline"`).
  - `buildSocialIntentUrls(url: string, title: string): { x: string; linkedin: string; reddit: string }`

---

## 2. Bouton & Popover `Partager` dans la `TopNav` (`REQ-SHR-03`)

### 2.1. Emplacement & Ergonomie
- Ajout d'un bouton compact **`Partager` / `Share`** (icône vectorielle partage 15×15 + libellé) dans `.topnav-right`, juste à gauche du groupe `[m/ha] [☾] [FR]`.
- **Responsive** :
  - Au-dessus de `1180 px` : icône + texte `Partager` / `Share`.
  - À `<= 1180 px` (incluant mobile `390×844`) : bouton icône seule avec `aria-label` et `title` explicites, garantissant zéro retour à la ligne supplémentaire dans la `TopNav`.
- **États d'ouverture** :
  - Clic sur le bouton : ouvre / ferme le popover ancré sous le bouton (`position: fixed` ou `absolute` aligné à droite, `z-index` au-dessus des panneaux 3D et sous la Command Palette, borné à `min(340px, calc(100vw - 16px))` pour ne jamais déborder sur mobile).
  - Fermeture par clic extérieur, touche `Escape`, ou changement de route.

### 2.2. Contenu du Popover
1. **En-tête contextuel** : titre court de la vue partagée (ex. `Les Trois Vallées vs Zermatt` ou `Explorer : Val Thorens`).
2. **Section Lien exact** :
   - Champ lecture seule tronqué (`input[readonly]`, sélectionnable d'un clic) montrant l'URL complète en direct.
   - Bouton principal **`Copier`** (`✓ Copié` pendant 2 s + toast global). Fallback automatique `document.execCommand('copy')` si `navigator.clipboard` indisponible.
   - Sur `/compare-3d` et `/explore/:slug` uniquement : case à cocher compacte **`Inclure l'angle caméra 3D`** (cochée par défaut). La basculer met à jour immédiatement l'aperçu d'URL dans le champ (ajoute/retire `cam=...`).
   - Sur `/explore/:slug` lorsqu'un pin hôtel/adresse est actif : indicateur discret confirmant l'inclusion du repère (`📍 Repère inclus : <nom>`).
3. **Section Capture 3D** *(affichée uniquement sur `/compare-3d` et `/explore/:slug`)* :
   - Bouton **`📷 Télécharger PNG`** : déclenche `captureShareSnapshot()` et lance le téléchargement `snowline-<slug>.png`.
   - Bouton **`📋 Copier l'image`** *(affiché uniquement si `typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write`)* : copie le PNG dans le presse-papiers avec feedback `✓ Image copiée`.
   - Désactivé proprement avec indication pendant la capture (~100 ms) ou si aucun pack 3D n'est chargé.
4. **Section Partage rapide** :
   - Bouton **`Partager…`** utilisant `navigator.share({ title, text, url })` affiché **uniquement** lorsque `typeof navigator.share === 'function'` (mobile iOS/Android, Safari, Edge). Ignore silencieusement `AbortError` si l'utilisateur annule la feuille système.
   - 3 liens compacts ouvrant dans un nouvel onglet (`target="_blank" rel="noopener noreferrer"`) : **X**, **LinkedIn**, **Reddit** avec URL et titre pré-encodés.

---

## 3. Capture PNG 3D Autonome avec Labels & Cartouche (`REQ-SHR-04`)

Dans `Compare3DScreen` et `Explore3DScreen`, la méthode `captureShareSnapshot()` produit un PNG propre et immédiatement partageable (même sans la surcouche DOM `CSS2DRenderer`) via un helper partagé `apps/viewer/src/three/snapshotComposer.ts` :

1. **Rendu synchrone frais** : appelle `this.renderer.render(this.scene, this.camera)` juste avant la capture, garantissant un buffer WebGL non vide sans `preserveDrawingBuffer: true`.
2. **Dimensions cibles** : utilise la résolution physique du canvas WebGL (plafonnée à `2560 px` de largeur en conservant le ratio exact).
3. **Calque 1 — Scène 3D WebGL** : `ctx.drawImage(renderer.domElement, 0, 0, outW, outH)` sur fond du thème/ambiance active.
4. **Calque 2 — Étiquettes 2D projetées** :
   - Projette chaque domaine visible (`slotIndex`, nom, surface/métrique active, badge météo `°C` / icône si mode `live`/`date`, et sommet `▲ <alt>` s'il est dans le champ) depuis ses coordonnées 3D vers les coordonnées canvas 2D (avec détection basique de chevauchement verticale pour rester lisible).
   - En mode `explore`, affiche aussi l'étiquette du pin hôtel/adresse actif si présent.
   - Respecte les couleurs de slots (`slotColor`) et le thème (`dark` vs `topo_light`).
5. **Calque 3 — Cartouche Snowline discret (bas de l'image)** :
   - Bande semi-transparente sobre en bas gauche : picto montagne Snowline + **`SNOWLINE · 1:1 3D`** + titre de la comparaison / station + sous-ligne contexte (`Échelle 1:1 · Exag. 1.0×` + mode climat `Live` / date / `Moy. Hiver` si actif).
   - Bas droite : `snowline.etiennelescot.workers.dev` (+ `Open-Meteo` si météo active).
6. **Export** : `canvas.toBlob(..., 'image/png')` + nom de fichier sanitizé (`snowline-les-trois-vallees-vs-vail.png`, max 72 caractères).

---

## 4. Cartes Sociales Dynamiques OG / Twitter & Titre Client (`REQ-SHR-05`, `REQ-SHR-06`)

### 4.1. Routage sélectif Cloudflare Worker (`apps/viewer/wrangler.jsonc`)
Extension de `assets.run_worker_first` afin de ne passer au Worker que les routes de packs R2 et les routes HTML de l'application (en laissant `/assets/*`, `/catalog.json`, `/sources.json`, `/og-image.jpg` servis directement par le CDN Static Assets sans invocation Worker) :

```jsonc
"run_worker_first": [
  "/packs/*",
  "/",
  "/bible",
  "/compare-3d",
  "/explore",
  "/explore/*",
  "/versus",
  "/methodology"
]
```

### 4.2. Génération & Injection des métadonnées sociales (`apps/viewer/src/socialMeta.ts` + `worker.ts`)
Module pur partagé/testable `buildSocialMeta(url, resolveDomain)` + `injectSocialMetaHtml(html, meta)` :

1. **Index catalogue léger en mémoire d'isolat Worker** :
   - Au premier hit d'une route contenant des slugs (`/compare-3d?domains=...`, `/versus?domains=...`, `/explore/:slug`), le Worker charge une seule fois `/catalog.json` via `env.ASSETS.fetch(new Request(new URL('/catalog.json', url.origin)))` et construit une `Map<string, CompactDomainMeta>` (`name`, `country`, `surfHa`, `linKm`, `elevMinM`, `elevMaxM`) mise en cache dans la durée de vie de l'isolat.
   - En cas d'échec ou de slug inconnu, repli gracieux vers un titre humanisé depuis le slug (`les-trois-vallees-fr` → `Les Trois Vallees`).
2. **Règles de composition des titres & descriptions** (en anglais par défaut pour les aperçus sociaux internationaux, ou en français si `?lang=fr` est explicite dans l'URL) :
   - **`/compare-3d?domains=a,b,...`** :
     - 1 domaine : `<Nom A> (3D) — Snowline 1:1 Scale`
     - 2–3 domaines : `<Nom A> vs <Nom B> [vs <Nom C>] — Snowline 1:1 3D`
     - 4+ domaines : `<Nom A> vs <Nom B> (+N others) — Snowline 1:1 3D`
     - Description : métriques concises (`1,868 ha · 1,110–3,223 m`) + contexte climat si `climate=live` / `date` (`Live weather & snowpack`).
   - **`/explore/:slug`** :
     - Titre : `<Nom> (3D) — Snowline` (ou `📍 <Pin> · <Nom> (3D) — Snowline` si `?pin=` présent).
     - Description : surface damée, km utiles 3D, fourchette d'altitude et pays.
   - **`/versus?domains=a,b,...`** :
     - Titre : `<Nom A> vs <Nom B> — Snowline Head-to-Head` (FR : `Face-à-Face`).
   - **`/bible`**, **`/methodology`**, **`/`** : titres et descriptions canoniques actuels de Snowline.
3. **Balises remplacées dans `index.html`** :
   - `<title>…</title>`
   - `<meta name="description" content="…" />`
   - `<meta property="og:url" content="…" />`
   - `<meta property="og:title" content="…" />`
   - `<meta property="og:description" content="…" />`
   - `<meta name="twitter:title" content="…" />`
   - `<meta name="twitter:description" content="…" />`
   - `og:image` et `twitter:image` restent sur `https://snowline.etiennelescot.workers.dev/og-image.jpg`.
   - En-tête de réponse HTML : `Cache-Control: public, max-age=60, s-maxage=300` (sans casser le contenu statique).
4. **Parité côté client (`REQ-SHR-06`)** :
   - `apps/viewer/src/main.ts` met à jour `document.title` à chaque changement de route, de sélection ou de langue via `buildShareSummary(store.state).title`.

---

## 5. Plan de Tests & Critères d'Acceptation

| ID | Couverture | Vérification |
| :--- | :--- | :--- |
| `T-SHR-01` | Sérialisation / parsing `cam` & `pin` (`shareService.test.ts`) | Round-trip valide, arrondi décimal, rejet NaN / hors bornes / chaîne malformée, troncature label 80 car., omis si défaut. |
| `T-SHR-02` | `buildShareUrl` & `lifts`/`dag`/`contour` (`shareService.test.ts`) | URL minimale par défaut ; présence conditionnelle de `lifts=0`, `dag=1`, `contour=1`, `cam=...`, `pin=...` ; exclusion de `cam` si `includeCamera: false`. |
| `T-SHR-03` | `buildSocialMeta` & `injectSocialMetaHtml` (`socialMeta.test.ts`) | Titres/descriptions pour 1, 2, 3, 5 domaines, `/explore/:slug` avec/sans `pin`, `/versus`, `lang=fr` vs défaut EN, échappement XSS (`<script>"&`). |
| `T-SHR-04` | Build & Dry-Run Wrangler | `npm run typecheck`, `npm run test`, `npm run stage:deploy`, `npx wrangler deploy --dry-run` sans erreur. |
| `T-SHR-05` | Vérification live end-to-end (après déploiement) | `curl` / `Invoke-WebRequest` sur `https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr,vail-us` vérifie `og:title` dynamique ; vérification visuelle du bouton Share, popover, restauration `cam`/`pin`, capture PNG et responsive mobile `390×844`. |
