# Snowline

**Open geospatial standards, 1:1 scale Three.js 3D mountain comparator, and AI-native MCP server for 4,173 worldwide ski domains.**

[![Live Demo](https://img.shields.io/badge/Live%20Demo-snowline.etiennelescot.workers.dev-0ea5e9?style=for-the-badge)](https://snowline.etiennelescot.workers.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge)](LICENSE)
[![Rust](https://img.shields.io/badge/Rust-6%20Crates-f97316?style=for-the-badge)](Cargo.toml)
[![Three.js](https://img.shields.io/badge/Three.js-1%3A1%20Scale%20GLSL-38bdf8?style=for-the-badge)](apps/viewer)

[**Launch Live Atlas →**](https://snowline.etiennelescot.workers.dev/) · [**1:1 Snowline Cut Demo (Les 3 Vallées vs Whistler @ 2000 m) →**](https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr,whistler-blackcomb-ca&snowline=2000) · [**4-Domain Scale Shock Demo →**](https://snowline.etiennelescot.workers.dev/compare-3d?domains=les-trois-vallees-fr,zermatt-breuil-cervinia-ch,vail-us,la-loge-des-gardes-fr)

---

![Snowline 1:1 3D Comparison with 2,000 m Snowline Cut: Les Trois Vallées (67% survival) vs Whistler Blackcomb (7% survival)](docs/screenshots/compare-3d-snowline-whistler.jpg)

## Why Snowline?

Comparing ski resorts is notoriously broken:
- **Europe markets "kilometers of pistes"** — often inflated by parallel tracks, shared trunks counted multiple times, winding catwalks, and unverified figures.
- **North America markets "skiable acres"** — often including unpatrolled boundary terrain, cliffs, and flat runouts.
- **Trail maps have no common scale** — a 6.5 ha local hill and a 1,868 ha three-valley mega-domain look equally big on paper.

**Snowline** starts from raw open geospatial data (**4,173 alpine domains**, **104,310 runs**, **23,736 lifts**) and computes transparent, reproducible, unit-tested standards in **Rust** — then places up to 4 real mountain terrains side-by-side in **Three.js at strict 1:1 physical scale** (`1 grid square = 1 km`, shared absolute altitude).

![Snowline Solo 3D Explorer: Les Trois Vallées with alpine contours, 1,437 runs, 200 m hypsometry & dual ERA5-Land snow](docs/screenshots/explore-3d-trois-vallees.png)

---

## Key Features

### 1. Reproducible Scientific Standards (`snowline-core`)
| Standard | What it solves | How it is computed |
| :--- | :--- | :--- |
| **`Snowline-Surf v1`** | Unifies European km & North American acres | **Groomed 3D Surface (ha/ac)**: `5 m × 5 m` ENU union grid (zero double-counting) combining measured OSM `area=yes` polygons + difficulty-calibrated corridors, slope-corrected via $A_{3D} = A_{2D} / \cos\theta$. **Active Skiable Terrain**: `150 m` buffer on `10 m` DEM grid filtered to real skiable slopes `[4°, 55°]`. |
| **`Snowline-Lin v1`** | Eliminates marketing km inflation | Every run resampled into `25 m` R-tree micro-segments; parallel overlapping trunks (`< 15 m` 2D/3D, `≤ 25°` bearing) receive `1/m` weight; flat catwalks (`< 3.5°` over `≥ 150 m`) and freeride routes are isolated transparently. |
| **Continuous Vertical Drop (DAG)** | Real longest skiable descent without lifts | Acyclic directed graph of connected downhill runs (auto-reversing uphill OSM geometries), returning exact continuous drop + 3D polyline. |
| **Hypsometry & Snowline Cut** | Real altitude exposure, not peak marketing | `200 m` elevation bins (`P10` / `P50` / `P90`), interactive snowline survival plane in 3D & 2D charts. |
| **Objective 50 m Slopes & Aspect** | Compare French black vs Austrian red vs US double-black | `50 m` sliding-window steepness distribution + 8-sector aspect rose. |
| **Dual ERA5-Land Snow (10 winters)** | Transparent historical snow climatology | Raw **ECMWF ERA5-Land** grid values (explicitly showing grid elevation & topographic bias) paired with lapse-rate (`-0.65 °C / 100 m`) P50-adjusted estimates and 3 elevation probes (`base / mid / summit`). |
| **NA-Safe Multi-Criteria Scoring** | Custom rankings without penalizing missing data | Live weighted rankings (`PercentileRank` / `MinMax`) with 5 presets (`All-Rounder`, `Freeride/Steep`, `Family`, `Snow-Sure`, `Mega-Domain`), automatically excluding `NA` metrics from denominators and reporting completeness %. |

### 2. True 1:1 3D WebGL Engine (`apps/viewer`)
- **Custom GLSL Alpine Terrain Shader**: analytical directional hillshade, screen-space `fwidth()` contour lines every `100 m` and `500 m`, aspect shading, hypsometry band hover highlight, and real-time snowline cut plane.
- **5 Complete Screens**:
  1. **`/bible`** — Virtualized global table of 4,173 domains with live weighted sliders & filters.
  2. **`/compare-3d`** — Side-by-side 1:1 architectural dioramas (up to 4 domains) with vertical `500 m` elevation tower, Absolute Altitude vs Base-Aligned toggle, synchronized snowline cut, and `1`–`4` camera focus hotkeys.
  3. **`/explore/:slug`** — Deep solo mountain audit: click any 3D run for a synced 2D SVG elevation profile with a live 3D beacon cursor, hover 200 m hypsometry bars to light up elevation bands on the mountain.
  4. **`/versus`** — Multi-resort radar chart, side-by-side metric bars, overlaid hypsometry curves with snowline survival %, and full comparison matrix.
  5. **`/methodology`** — Open formulas, per-domain technical audit (commercial claims relegated to a secondary accordion), data source status, and MCP setup.
- **3-Tier Hierarchy Guard**: `SubResort ⊂ LinkedArea ⊂ RegionalPass`. Unlinked mega-passes (`> 35 km`, e.g. Dolomiti Superski) automatically open a sector picker instead of distorting the 1:1 scale table.

### 3. AI-First MCP Server (`snowline-mcp`)
Built on the official Rust MCP SDK (`rmcp`), exposing **8 Tools**, **4 Resources** (including `snowline://domain/{slug}`), and **3 Prompts** over `stdio` or `Streamable HTTP` directly against the canonical SQLite warehouse (`rank_domains` across 4,173 global domains runs in **~110 ms**).

---

## Quickstart (Local Full Mode — On-Demand 3D for All 4,173 Resorts)

The hosted demo at [snowline.etiennelescot.workers.dev](https://snowline.etiennelescot.workers.dev/) includes all **4,173 domains** in the Bible + **52 pre-exported flagship 3D dioramas** worldwide. Running locally with `snowline serve` unlocks **sub-2-second on-demand 3D terrain generation for any of the 4,173 resorts on Earth**.

### Prerequisites
- Rust toolchain (edition 2024 / stable)
- Node.js 22+

### 1. Build the Rust CLI & Web Viewer
```bash
cargo build --release --bin snowline
cd apps/viewer && npm ci && npm run build && cd ../..
```

### 2. Ingest Global Data & Normalize (~35 s)
```bash
# Download OpenSkiData GeoPackage & normalize 4,173 alpine domains into data/canonical/snowline.db
./target/release/snowline ingest --source openskidata
./target/release/snowline normalize --all

# Optional: enrich selected domains with Wikidata & 10-winter Open-Meteo ERA5-Land snow
./target/release/snowline ingest --source wikidata --limit 100
./target/release/snowline ingest --source open-meteo-era5 --domains les-trois-vallees-fr,zermatt-breuil-cervinia-ch,vail-us

# Export catalog.json & pre-export sample 3D packs
./target/release/snowline export-catalog
```

### 3. Launch the Hybrid Server (`< 2 s` On-Demand 3D)
```bash
./target/release/snowline serve --bind 127.0.0.1:4178 --auto-export-3d --viewer-dist apps/viewer/dist
```
Open `http://127.0.0.1:4178` — clicking **3D** on *any* of the 4,173 domains fetches AWS Terrarium DEM tiles on the fly, drapes runs at `+3 m`, caches the `Domain3DPack v1`, and renders it in WebGL.

### 4. Connect an AI Assistant via MCP (`stdio`)
```json
{
  "mcpServers": {
    "snowline": {
      "command": "/path/to/snowline/target/release/snowline",
      "args": ["mcp", "--transport", "stdio", "--data-dir", "/path/to/snowline/data"]
    }
  }
}
```

---

## Architecture

```text
snowline/
├── specs/                     # Spec-Driven Development (SDD v1.1) source of truth
│   ├── 00-constitution.md
│   ├── 01-data-model-and-standards.md
│   ├── 02-sources-and-pipeline.md
│   ├── 03-mcp-ai-interface.md
│   ├── 04-threejs-viewer-and-3d-pack.md
│   ├── 05-roadmap-and-acceptance.md
│   └── 06-functional-screens-and-ux.md
├── schemas/                   # Versioned JSON Schemas exported from snowline-core
├── crates/
│   ├── snowline-core/         # Canonical types, Snowline-Surf/Lin v1, DAG, scoring, 30 ground-truth tests
│   ├── snowline-ingest/       # OpenSkiData GeoPackage, AWS Terrarium DEM, Open-Meteo ERA5-Land, Wikidata
│   ├── snowline-normalize/    # Global parallel normalizer, hierarchy resolver, SQLite warehouse
│   ├── snowline-export/       # Domain3DPack v1 builder (uint16 heightmap + draped vectors)
│   ├── snowline-mcp/          # Official rmcp MCP server (8 tools, 4 resources, 3 prompts)
│   └── snowline-cli/          # Unified `snowline` CLI + Axum hybrid `serve`
└── apps/viewer/               # Vite + TypeScript + Three.js 1:1 viewer + Cloudflare Workers config
```

## Verification & Tests
```bash
# 34 Rust tests (30 synthetic ground-truth geometry/standard tests + codec + hierarchy + MCP E2E)
cargo clippy --workspace --all-targets -- -D warnings
cargo test --release --workspace

# Viewer strict TypeScript check + scoring parity unit tests
cd apps/viewer && npm run typecheck && npm run test
```

## Open Data Attributions
- **Ski runs, lifts & ski areas**: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL) via [OpenSkiData / OpenSkiMap / Skimap.org](https://openskidata.org/).
- **Digital Elevation Models (DEM)**: [AWS Open Data Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen / Joerd / Copernicus / SRTM).
- **Historical Snow Climatology**: [Open-Meteo](https://open-meteo.com/) / ECMWF ERA5-Land reanalysis (CC BY 4.0).
- **Metadata & Reference Identifiers**: [Wikidata](https://www.wikidata.org/) (CC0).

## License

Released under the [MIT License](LICENSE).
