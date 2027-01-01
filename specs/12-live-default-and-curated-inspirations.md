# 12 — Mode Live par Défaut & Catalogue d'Inspirations Comparatives (SDD v1.6.2)

**Statut** : Validé v1.6.2  
**Dépendances** : [00-constitution.md](00-constitution.md), [06-functional-screens-and-ux.md](06-functional-screens-and-ux.md), [07-buildings-geocoding-moods-and-live-weather.md](07-buildings-geocoding-moods-and-live-weather.md), [09-visual-rendering-and-climate-rationalization.md](09-visual-rendering-and-climate-rationalization.md)

---

## 0. Intention Produit

Deux frictions UX simples à résoudre pour rendre Snowline immédiatement vivant et inspirant dès la première seconde :
1. **Mode `⚡ Live` par défaut & suppression de l'état `Off`** : ouvrir une vue 3D en mode `Off` (sans météo ni enneigement réel) prive l'utilisateur de ce qui rend Snowline vivant. Le mode `Off` n'apportant pas de valeur fonctionnelle distincte face à `Live` / `Date` / `Moy. Hiver`, on le supprime de l'interface et on fait de **`⚡ Live`** l'état par défaut.
2. **Inspirations comparatives riches et toujours accessibles** : les 4 duels initiaux n'étaient visibles que sur les écrans vides. On étoffe le catalogue à **18 comparatifs éditorialisés** couvrant 4 thématiques et **les 6 continents** (tous vérifiés `has_3d_pack: true` sur R2), accessibles à tout moment depuis `Table 3D`, `Bible` et `Face-à-Face` (avec filtre par thème et bouton **🎲 Surprise**).

---

## 1. Mode `⚡ Live` par Défaut & Sélecteur 3 Modes (`REQ-CLIM-01`)

### 1.1. État par défaut & URL (`state.ts`, `shareService.ts`, `socialMeta.ts`)
- **`store.state.climateMode`** démarre à **`'live'`** (avec `liveWeatherEnabled: true`) au lieu de `'off'`.
- **Sélecteur Climat 3 modes** dans `Compare3DScreen.ts` et `Explore3DScreen.ts` :
  - **`⚡ Live`** *(défaut)* | **`📅 Date`** | **`❄ Moy. Hiver`**
  - Le bouton **`Off`** est supprimé du HUD.
  - Le raccourci clavier `S` bascule entre **`⚡ Live`** et **`❄ Moy. Hiver`** (légende raccourci mise à jour : `S Live/Moy.`).
- **Sérialisation URL propre** :
  - Puisque `'live'` est désormais le défaut, `climate=live` est **omis** dans l'URL par défaut ; `climate=date&liveDate=YYYY-MM-DD` et `climate=winter_avg` sont émis lorsqu'actifs.
  - **Rétrocompatibilité des liens existants** : `?climate=live` et `?live=1` continuent d'activer `'live'` ; un ancien lien portant `?climate=off` ou `?live=0` bascule proprement vers `'live'` afin qu'un utilisateur ne tombe jamais dans un état caché sans bouton actif.
- **`openCompare3D(slugs, opts?)`** :
  - Remplace l'ancien second paramètre `snowlineM?: number` par un objet optionnel `{ climateMode?: 'live' | 'date' | 'winter_avg'; liveDate?: string | null }` (tout en restant simple et typé), afin que lancer un comparatif ouvre naturellement en **`⚡ Live`** (ou dans le mode demandé par l'inspiration, ex. `Moy. Hiver` ou une date précise si pertinent).

---

## 2. Catalogue de 18 Inspirations Comparatives (`REQ-INSP-01`)

Extension de `PRESET_DUELS` (dans un module dédié `apps/viewer/src/presets.ts`, ré-exporté par `state.ts` pour compatibilité) avec catégories typées :

```ts
export type InspirationCategory = 'scale' | 'alps' | 'world' | 'extremes';

export interface CuratedComparison {
  id: string;
  category: InspirationCategory;
  badgeFr: string;
  badgeEn: string;
  titleFr: string;
  titleEn: string;
  subtitleFr: string;
  subtitleEn: string;
  slugs: string[];
  /** Optionnel : force un mode climat adapté (sinon conserve `live`). */
  climateMode?: 'live' | 'date' | 'winter_avg';
  liveDate?: string;
}
```

### Les 16 comparatifs vérifiés (`100 %` `has_3d_pack: true` sur R2)

#### Catégorie `scale` — 🏔 Géants & Chocs d'Échelle
1. **`french-megas`** — *Les 4 Méga-Domaines Français* : `les-trois-vallees-fr`, `paradiski-fr`, `les-portes-du-soleil-ch`, `evasion-mont-blanc-fr` (`1 868 ha` à `739 ha`)
2. **`scale-shock`** — *Choc d'Échelle 1:1 (×300 !)* : `les-trois-vallees-fr`, `la-clusaz-fr`, `gerardmer-fr`, `la-loge-des-gardes-fr` (`1 868 ha` vs `6 ha`)
3. **`alpine-4-nations`** — *Géants Alpins : 4 Pays* : `les-trois-vallees-fr`, `ski-arlberg-at`, `zermatt-breuil-cervinia-ch`, `alta-badia-it`
4. **`austrian-empire`** — *L'Empire Autrichien* : `ski-arlberg-at`, `skicircus-saalbach-hinterglemm-leogang-fieberbrunn-at`, `skiwelt-wilder-kaiser-brixental-at`, `kitzski-at`

#### Catégorie `alps` — 🇫🇷 France & Alpes
5. **`tarentaise-royals`** — *Tarentaise : Le Quatuor Royal* : `les-trois-vallees-fr`, `paradiski-fr`, `tignes-val-d-isere-fr`, `le-grand-domaine-fr`
6. **`haute-savoie-clash`** — *Haute-Savoie : Massifs & Villages* : `les-portes-du-soleil-ch`, `evasion-mont-blanc-fr`, `le-grand-massif-fr`, `la-clusaz-fr`
7. **`isere-vs-alpes-sud`** — *Isère vs Alpes du Sud* : `alpe-d-huez-grand-domaine-fr`, `serre-chevalier-fr`, `val-thorens-orelle-fr`, `les-sybelles-fr`
8. **`hors-alpes-fr`** — *Pyrénées, Massif Central & Vosges* : `grandvalira-ad`, `estacio-d-esqui-baqueira-beret-es`, `le-lioran-fr`, `super-besse-fr`, `gerardmer-fr`

#### Catégorie `world` — 🌍 Monde & Fuseaux Horaires
9. **`world-live-tour`** — *Tour du Monde Live (Jour & Nuit)* : `les-trois-vallees-fr`, `vail-us`, `niseko-united-jp`, `perisher-au` *(4 fuseaux horaires & 2 saisons simultanés !)*
10. **`eu-vs-na`** — *Europe vs Amérique du Nord* : `tignes-val-d-isere-fr`, `whistler-blackcomb-ca`, `big-sky-resort-us`, `vail-us`
11. **`north-america-icons`** — *Icônes d'Amérique du Nord* : `whistler-blackcomb-ca`, `big-sky-resort-us`, `vail-us`, `aspen-snowmass-us`, `revelstoke-mountain-resort-ca`
12. **`japan-vs-glaciers`** — *Poudreuse Japonaise vs Haute Altitude* : `niseko-united-jp`, `hakuba-happo-one-jp`, `zermatt-breuil-cervinia-ch`, `val-thorens-orelle-fr`
13. **`asia-silk-road`** — *Asie & Caucase : Japon, Chine, Turquie & Géorgie* : `niseko-united-jp`, `beidahu-ski-resort-cn`, `kayseri-erciyes-tr`, `gudauri-ge`

#### Catégorie `extremes` — ⚡ Extrêmes, Dénivelés & Insolites
14. **`vertical-kings`** — *Rois du Dénivelé Continu* : `paradiski-fr`, `la-grave-fr`, `zermatt-breuil-cervinia-ch`, `revelstoke-mountain-resort-ca`, `whistler-blackcomb-ca` (`2 017 m` à `1 592 m`)
15. **`roof-of-skiing`** — *Toits du Ski Mondial (> 3 600 m)* : `gulmarg-ski-resort-area-phase-2-in`, `zermatt-breuil-cervinia-ch`, `aspen-snowmass-us`, `valle-nevado-cl`, `dizin-ski-resort-ir`
16. **`africa-atlas-drakensberg`** — *Ski en Afrique : Atlas & Drakensberg* : `oukaimden-ski-resort-ma`, `afriski-ls`, `tiffindell-za`, `michlifen-ski-resort-ma` *(Maroc, Lesotho & Afrique du Sud — 2 600 à 3 266 m !)*
17. **`southern-hemisphere`** — *Hémisphère Sud : Andes & Océanie* : `cerro-catedral-ar`, `valle-nevado-cl`, `cerro-castor-ar`, `perisher-au`, `cardrona-alpine-resort-nz`
18. **`nordic-vs-balkans`** — *Scandinavie vs Balkans* : `are-se`, `trysil-no`, `borovets-bg`, `bansko-bg`

---

## 3. Accès Permanent aux Inspirations (`REQ-INSP-02`)

1. **Composant dédié `InspirationsModal.ts`** (monté dans `#slot-inspirations` de `main.ts`, fermé par `Échap` ou clic extérieur, responsive Dark Alpine + Topo Light + mobile `390×844`) :
   - Barre d'onglets par catégorie : `Tout (18)` | `🏔 Géants` | `🇫🇷 France & Alpes` | `🌍 Monde` | `⚡ Extrêmes`.
   - Bouton **`🎲 Surprise`** : lance immédiatement une inspiration aléatoire différente de la sélection en cours.
   - Chaque carte affiche : badge thématique, compteur de domaines (`4 maquettes`), titre + sous-titre, clic principal → ouvre directement en **Table 3D 1:1 (Live)**, et bouton secondaire `📊` → ouvre en **Face-à-Face**.
2. **Points d'entrée sans devoir vider la table** :
   - **`Table 3D` (`/compare-3d`)** : bouton **`✨ Inspirations`** visible dans le panneau de droite (au-dessus/à côté de `+ Ajouter une maquette`) et bouton **`🎲`** rapide, + grille filtrable par catégorie sur l'état vide.
   - **`Bible` (`/bible`)** : bandeau compact d'accès rapide en haut du tableau (4–5 pilules cliquables + **`✨ Toutes les inspirations (18)`** + **`🎲 Surprise`**) pour plonger en 3D en 1 clic dès l'ouverture.
   - **`Face-à-Face` (`/versus`)** : bouton **`✨ Inspirations`** dans l'en-tête + grille filtrable sur l'état vide.

---

## 4. Tests & Vérification (`T-INSP-01..03`)

| ID | Couverture | Vérification |
| :--- | :--- | :--- |
| `T-INSP-01` | Intégrité du catalogue `PRESET_DUELS` (`presets.test.ts`) | Vérifie que **100 % des 18 comparatifs** ont des IDs uniques, 2–12 slugs valides sans doublon, et que **100 % des slugs** existent dans `data/exports/viewer/catalog.json` avec `has_3d_pack === true`. |
| `T-INSP-02` | `Live` par défaut & URL (`shareService.test.ts`, `state.ts`) | Par défaut `climateMode === 'live'`, `climate=live` omis de l'URL par défaut, `climate=winter_avg` & `climate=date` émis, `?climate=off` rétro-converti proprement en `'live'`. |
| `T-INSP-03` | QA live navigateur (`1280×800` & mobile `390×844`) | Absence du bouton `Off`, ouverture directe en `⚡ Live`, ouverture du sélecteur `✨ Inspirations` sur `/bible`, `/compare-3d` (table pleine) et `/versus`, filtre catégories + `🎲 Surprise` + lancement `Tour du Monde Live`, `0` erreur console/HTTP, `0` débordement mobile. |
