# AGENTS.md — Règles SDD du projet Snowline

Ce dépôt est piloté en **Spec-Driven Development (SDD)**. Tout agent ou développeur intervenant sur Snowline doit respecter ces règles :

## 1. Spec First
- Ne jamais modifier un format de données, une formule de métrique, un outil MCP ou un contrat 3D sans mettre à jour la spécification correspondante dans `specs/` au préalable.
- Référencer explicitement les identifiants d'exigences (`REQ-*`) dans les tests et les messages de commit.

## 2. Invariants non négociables (voir `specs/00-constitution.md`)
- **Unités SI internes** : toute donnée stockée ou calculée dans le cœur Rust est en mètres (`m`), mètres carrés (`m²`), degrés (`deg`), secondes (`s`), Celsius (`°C`), millimètres/centimètres clairement suffixés (`_m`, `_km`, `_ha`, `_deg`, `_cm`, `_c`). Les conversions impériales (`ft`, `mi`, `acres`) n'existent qu'à la couche de présentation ou d'export explicite.
- **Aucune métrique orpheline** : chaque valeur numérique (calculée ou déclarée) porte son standard de calcul (`method_id`), son statut (`measured` | `estimated` | `claimed`), sa source (`source_id`) et sa date d'observation.
- **Échelle 1:1 absolue en 3D** : dans le viewer Three.js comparatif, il est strictement interdit de normaliser/redimensionner indépendamment deux domaines skiables. Tous les domaines partagent exactement la même échelle horizontale et verticale (l'exagération verticale éventuelle est globale et identique pour tous).
- **Séparation stricte Data / Viewer** : `apps/viewer/` ne calcule jamais de métriques SIG lourdes et n'appelle jamais directement OpenSkiData ou des sites de stations ; il consomme uniquement les artefacts contractuels `exports/` (ou l'API locale/statique).
- **AI-First** : toute nouvelle capacité analytique ajoutée à `snowline-core` doit être exposée de manière cohérente dans `snowline-cli` et `snowline-mcp`.

## 3. Discipline technique
- **Rust** : `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check`.
- **Viewer TypeScript** : `npm run typecheck`, `npm run test`, `npm run build`.
- **Données brutes immuables** : ne jamais modifier un fichier dans `data/raw/` après téléchargement ; toute correction ou enrichissement passe par le normaliseur déterministe.
- **Respect des licences & quotas** : respecter les attributions obligatoires (OSM ODbL, OpenSkiData, Skimap.org, Mapterhorn, AWS Open Data, Open-Meteo CC BY 4.0, Wikidata CC0) et mettre en cache localement tous les téléchargements réseau.
