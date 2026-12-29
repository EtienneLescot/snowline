# Snowline

**Bible comparative, moteur de standardisation géospatiale et explorateur 3D à échelle réelle des domaines skiables mondiaux.**

Snowline est conçu autour de trois principes fondateurs :

1. **Data-First & Exhaustif par sources** — Le périmètre de stations n'est pas limité arbitrairement : il grandit organiquement à mesure que de nouveaux connecteurs de sources (OpenSkiData/OSM, MNT/DEM globaux, climatologie neige ERA5-Land, Wikidata, puis sources nationales et sites de stations) sont intégrés dans un normaliseur unique.
2. **Standards scientifiques ouverts** — Plutôt que de s'appuyer sur des chiffres commerciaux/marketing opaques, Snowline calcule et expose ses standards transparents et reproductibles : **`Snowline-Surf v1`** (surface damée normalisée 3D + terrain skiable actif filtré sur pentes MNT), **`Snowline-Lin v1`** (longueur utile 3D dédoublonnée hors doubles-comptages), dénivelé continu skiable, hypsométrie, pentes réelles, puissance de remontées (VTMH) et climatologie neige historique ERA5-Land.
3. **Viewer-Agnostic & AI-First (MCP)** — Le cœur Rust produit un entrepôt canonique et des artefacts standardisés consommables par n'importe quel client : un **serveur MCP natif (`rmcp`)** pour les assistants IA et une **application web Three.js** comparant des maquettes topographiques 3D à **échelle 1:1 commune**.

---

## Architecture cible (Workspace)

```text
snowline/
├── specs/                           # Source de vérité SDD (Spec-Driven Development)
│   ├── 00-constitution.md           # Principes non négociables & gouvernance SDD
│   ├── 01-data-model-and-standards.md # Schéma canonique & formules multi-standards
│   ├── 02-sources-and-pipeline.md   # Architecture Rust, couches raw→canonical & connecteurs
│   ├── 03-mcp-ai-interface.md       # Spécification du serveur MCP officiel (rmcp)
│   ├── 04-threejs-viewer-and-3d-pack.md # Format Domain3DPack & architecture Three.js 1:1
│   ├── 05-roadmap-and-acceptance.md # Jalons M0→M5 & critères d'acceptation vérifiables
│   └── 06-functional-screens-and-ux.md # Spécification fonctionnelle détaillée des 5 écrans & UX
├── schemas/                         # JSON Schemas générés depuis snowline-core (à partir de M1)
├── crates/                          # Workspace Rust (à partir de M0)
│   ├── snowline-core/               # Types canoniques, standards de mesure, moteur de scoring
│   ├── snowline-ingest/             # Connecteurs de sources (OpenSkiData, DEM, Open-Meteo, Wikidata…)
│   ├── snowline-normalize/          # Dédoublonnage Schrahe, graphe pistes, hypsométrie, résolution d'entités
│   ├── snowline-export/             # Générateur Domain3DPack (.json + heightmap/vecteurs binaires)
│   ├── snowline-mcp/                # Serveur MCP (rmcp : stdio + Streamable HTTP)
│   └── snowline-cli/                # Binaire unifié `snowline`
├── apps/
│   └── viewer/                      # Application Vite + TypeScript + Three.js (découplée)
├── data/                            # Données locales ignorées par Git (raw, cache, canonical, exports)
├── AGENTS.md                        # Règles SDD pour agents IA et contributeurs
└── README.md
```

## Workflow SDD (Spec-Driven Development)

Toute fonctionnalité suit strictement la boucle :

1. **Spec** — Définir ou amender l'exigence (`REQ-*`) dans `specs/` avant toute implémentation.
2. **Contract** — Matérialiser les types Rust (`serde` + `schemars`) et exporter les JSON Schemas dans `schemas/`.
3. **Tests** — Écrire les tests unitaires/d'intégration (incluant des géométries synthétiques à vérité terrain connue) validant les critères d'acceptation de la spec.
4. **Implement** — Implémenter le code minimal conforme au contrat.
5. **Verify** — Exécuter la suite de tests et vérifier la conformité aux invariants de `specs/00-constitution.md`.

## Index des spécifications

- [00 — Constitution & Principes SDD](specs/00-constitution.md)
- [01 — Modèle de Données Canonique & Standards de Mesure](specs/01-data-model-and-standards.md)
- [02 — Catalogue de Sources & Pipeline d'Ingestion Rust](specs/02-sources-and-pipeline.md)
- [03 — Interface AI-First & Serveur MCP (`rmcp`)](specs/03-mcp-ai-interface.md)
- [04 — Format `Domain3DPack` & Viewer Three.js 1:1](specs/04-threejs-viewer-and-3d-pack.md)
- [05 — Feuille de Route & Critères d'Acceptation](specs/05-roadmap-and-acceptance.md)
- [06 — Spécification Fonctionnelle Détaillée (Écrans, Parcours & UX)](specs/06-functional-screens-and-ux.md)
