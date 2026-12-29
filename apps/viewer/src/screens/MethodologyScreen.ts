// Screen 5: `/methodology` — Open Scientific Standards, Technical Domain Audit, Sources & MCP (`REQ-UX-08`).

import { loadDomainProfile } from '../api';
import { store } from '../state';
import type { DomainProfile } from '../types';
import {
  fmtAreaHa,
  fmtAreaKm2,
  fmtElevM,
  fmtLapseRate,
  fmtLengthKm,
  fmtNumber,
  fmtPct,
} from '../units';

export class MethodologyScreen {
  private root: HTMLElement;
  private activeTab: 'standards' | 'audit' | 'sources' = 'standards';
  private auditSlug = 'les-trois-vallees-fr';
  private auditProfile: DomainProfile | null = null;
  private unsub: (() => void) | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.render();
    this.unsub = store.subscribe(() => {
      if (store.state.route === 'methodology') this.render();
    });
  }

  private async loadAudit(slug: string): Promise<void> {
    this.auditSlug = slug;
    this.auditProfile = await loadDomainProfile(
      slug,
      store.state.health,
      store.state.catalogBySlug.get(slug),
    );
    this.render();
  }

  private render(): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    this.root.innerHTML = `
      <div class="page-scroll methodo-page">
        <div class="methodo-head">
          <div>
            <h2>${
              fr
                ? 'Standards Scientifiques Ouverts, Audit & État des Sources'
                : 'Open Scientific Standards, Domain Audit & Data Sources'
            }</h2>
            <p class="muted">${
              fr
                ? 'Transparence intégrale : aucune boîte noire commerciale, 100 % reproductible depuis la géométrie et le relief.'
                : 'Full transparency: zero commercial black boxes, 100% reproducible from trail geometry and elevation terrain.'
            }</p>
          </div>
          <div class="seg-tabs" style="min-width:min(460px, 100%)">
            <button class="seg-tab ${this.activeTab === 'standards' ? 'active' : ''}" data-mtab="standards">${fr ? '1. Standards' : '1. Standards'}</button>
            <button class="seg-tab ${this.activeTab === 'audit' ? 'active' : ''}" data-mtab="audit">${fr ? '2. Audit Domaine' : '2. Domain Audit'}</button>
            <button class="seg-tab ${this.activeTab === 'sources' ? 'active' : ''}" data-mtab="sources">${fr ? '3. Sources & MCP' : '3. Sources & MCP'}</button>
          </div>
        </div>
        <div id="methodo-body"></div>
      </div>
    `;

    this.root.querySelectorAll<HTMLButtonElement>('[data-mtab]').forEach((b) => {
      b.onclick = () => {
        this.activeTab = b.dataset.mtab as 'standards' | 'audit' | 'sources';
        if (this.activeTab === 'audit' && !this.auditProfile) {
          void this.loadAudit(this.auditSlug);
        } else {
          this.render();
        }
      };
    });

    const body = this.root.querySelector<HTMLElement>('#methodo-body')!;
    if (this.activeTab === 'standards') {
      const lapse = fmtLapseRate(s.units, s.lang);
      body.innerHTML = fr
        ? `
        <div class="std-cards">
          <article class="vs-card">
            <span class="badge-cert cert-measured">Snowline-Surf v1</span>
            <h3>Standard Surfacique Universel (ha / acres)</h3>
            <p>Dépasse l'opposition entre kilomètres européens et <em>skiable acres</em> nord-américains grâce à deux couches strictement définies sur grilles locales ENU :</p>
            <ul>
              <li><strong>Surface Damée Normalisée 3D</strong> : union sur grille <code>5 m × 5 m</code> (zéro double-comptage aux croisements et fronts de neige) des polygones OSM <code>area=yes</code> (<em>Mesuré</em>) et des corridors modélisés (<code>30 m</code> vert/bleu, <code>25 m</code> rouge, <code>20 m</code> noir, <code>6 m</code> liaison), corrigée en surface développée 3D : <code>A_3D = A_2D / cos(θ)</code>.</li>
              <li><strong>Terrain Skiable Actif</strong> : buffer topographique <code>150 m</code> autour des pistes sur grille <code>10 m</code>, filtré aux pentes skiables réelles du MNT <code>[4°, 55°]</code> (excluant objectivement falaises &gt; 55° et fonds de vallée plats).</li>
            </ul>
          </article>

          <article class="vs-card">
            <span class="badge-cert cert-measured">Snowline-Lin v1</span>
            <h3>Standard Linéaire Utile 3D (km / mi)</h3>
            <p>Élimine les biais de double-comptage sur tronçons partagés (inspiré de la rigueur centerline FIANET / Christoph Schrahe) :</p>
            <ul>
              <li>Ré-échantillonnage de chaque piste en micro-segments de <code>25 m</code> indexés dans un <strong>R-tree</strong>.</li>
              <li>Deux segments de pistes distinctes à <code>&lt; 15 m</code> (2D &amp; Δz) et quasi-parallèles (<code>≤ 25°</code>) reçoivent le poids <code>1/m</code> : sur deux pistes en « Y », seul le tronc commun est dédoublonné.</li>
              <li>Isolation transparente des <strong>liaisons/catwalks plats</strong> (<code>&lt; 3,5°</code> sur ≥ 150 m) et des <strong>itinéraires freeride</strong>.</li>
            </ul>
          </article>

          <article class="vs-card">
            <span class="badge-cert cert-measured">Topographie &amp; DAG</span>
            <h3>Dénivelé Continu, Hypsométrie &amp; Pentes</h3>
            <ul>
              <li><strong>Plus long dénivelé continu (DAG)</strong> : graphe orienté acyclique des pistes connectées (tolérance 35 m) identifiant la plus grande descente continue sans remontée mécanique.</li>
              <li><strong>Hypsométrie 200 m</strong> : distribution des hectares et km par tranche d'altitude, altitude médiane <code>P50</code> et simulation instantanée de <strong>limite pluie-neige</strong>.</li>
              <li><strong>Pentes objectives 50 m</strong> : fenêtre glissante sur le profil réel permettant de comparer une noire française, une rouge autrichienne et une double-black américaine.</li>
            </ul>
          </article>

          <article class="vs-card">
            <span class="badge-cert cert-estimated">ERA5-Land 10 ans</span>
            <h3>Climatologie Neige Dual (Brut + Ajusté P50)</h3>
            <ul>
              <li>Réanalyse mondiale <strong>ECMWF ERA5-Land</strong> (~11 km, neige naturelle uniquement, hors enneigement artificiel) sur 10 hivers complets (hémisphères Nord &amp; Sud).</li>
              <li>Affichage systématique de l'<strong>altitude de la maille ERA5</strong> et du biais topographique, accompagné d'une estimation ajustée à l'altitude <code>P50</code> (gradient <code>${lapse}</code>) et de 3 sondages <code>bas / milieu / sommet</code> si dénivelé &gt; ${fmtElevM(1000, s.units, s.lang)}.</li>
            </ul>
          </article>

          <article class="vs-card">
            <span class="badge-cert cert-measured">v1.2 · Couches 3D &amp; Live</span>
            <h3>Bâtiments 3D, Géocodage &amp; Météo Live / Historique</h3>
            <ul>
              <li><strong>Géoréférencement WGS84 ↔ ENU</strong> : chaque pack 3D stocke l'origine exacte <code>(origin_lat, origin_lon)</code> du repère local ENU garantissant un co-enregistrement <code>&lt; 0,5 m</code> sur 35 km entre relief, pistes, bâtiments et repères.</li>
              <li><strong>Bâtiments 3D OSM</strong> : empreintes <code>way["building"]</code> chargées à la demande via <strong>Overpass API</strong>, fusionnées en 1 seul <em>draw call</em> (plafond 2 500 bâtiments, jupe de fondation <code>-2 m</code>).</li>
              <li><strong>Orientation Spatiale non commerciale</strong> : recherche d'hôtels, chalets et adresses via <strong>Photon (Komoot)</strong> + repli <strong>Nominatim</strong>, calcul exact 2D piste/remontée et qualification objective <em>Ski-in / Ski-out</em> (<code>≤ 100 m</code>).</li>
              <li><strong>Vue Live &amp; Archive Météo</strong> : flux temps réel et historique journalier <strong>Open-Meteo</strong> (<code>isotherme 0 °C − 250 m</code> ou gradient adiabatique <code>${lapse}</code>), limite pluie-neige et particules 3D neige/pluie indépendantes par maquette. Ces couches contextuelles ne modifient jamais les classements canoniques.</li>
            </ul>
          </article>
        </div>
      `
        : `
        <div class="std-cards">
          <article class="vs-card">
            <span class="badge-cert cert-measured">Snowline-Surf v1</span>
            <h3>Universal Surface Area Standard (ha / acres)</h3>
            <p>Bridges the gap between European trail kilometers and North American <em>skiable acres</em> using two strictly defined layers on local ENU metric grids:</p>
            <ul>
              <li><strong>3D Normalized Groomed Surface</strong>: rasterized union on a <code>5 m × 5 m</code> grid (zero double-counting at trail junctions and base areas) combining OSM <code>area=yes</code> polygons (<em>Measured</em>) and modeled trail corridors (<code>30 m</code> green/blue, <code>25 m</code> red, <code>20 m</code> black, <code>6 m</code> catwalk), adjusted to true 3D sloped surface area: <code>A_3D = A_2D / cos(θ)</code>.</li>
              <li><strong>Active Skiable Terrain</strong>: <code>150 m</code> topographic buffer around trails on a <code>10 m</code> grid, filtered strictly to skiable DEM slopes in <code>[4°, 55°]</code> (objectively excluding vertical cliffs &gt; 55° and flat valley floors).</li>
            </ul>
          </article>

          <article class="vs-card">
            <span class="badge-cert cert-measured">Snowline-Lin v1</span>
            <h3>Effective 3D Linear Standard (km / mi)</h3>
            <p>Eliminates double-counting bias on shared trail trunks (inspired by FIANET / Christoph Schrahe centerline audit rigor):</p>
            <ul>
              <li>Every trail is resampled into <code>25 m</code> micro-segments indexed in a spatial <strong>R-tree</strong>.</li>
              <li>Segments from distinct runs within <code>&lt; 15 m</code> (horizontal &amp; Δz) and near-parallel (<code>≤ 25°</code>) receive weight <code>1/m</code>: on a Y-shaped split, only the shared trunk is deduplicated.</li>
              <li>Transparent separation of <strong>flat catwalks/connectors</strong> (<code>&lt; 3.5°</code> over ≥ 150 m) and <strong>ungroomed freeride ski routes</strong>.</li>
            </ul>
          </article>

          <article class="vs-card">
            <span class="badge-cert cert-measured">Topography &amp; DAG</span>
            <h3>Continuous Vertical Drop, Hypsometry &amp; Slopes</h3>
            <ul>
              <li><strong>Longest Continuous Vertical Drop (DAG)</strong>: directed acyclic graph across connected runs (35 m connector tolerance) finding the longest uninterrupted top-to-bottom descent without riding a lift.</li>
              <li><strong>200 m Hypsometry Bands</strong>: distribution of groomed surface and trail length by elevation band, weighted median elevation <code>P50</code>, and live <strong>rain-snow line</strong> survival simulation.</li>
              <li><strong>Objective 50 m Slopes</strong>: rolling elevation-profile window allowing apples-to-apples comparison between a French black, an Austrian red, and a North American double-black diamond.</li>
            </ul>
          </article>

          <article class="vs-card">
            <span class="badge-cert cert-estimated">ERA5-Land 10-Year</span>
            <h3>Dual Snow Climatology (Raw + P50 Adjusted)</h3>
            <ul>
              <li>Global <strong>ECMWF ERA5-Land</strong> reanalysis (~11 km resolution, natural snow only — excluding snowmaking) across 10 complete winter seasons (Northern &amp; Southern Hemispheres).</li>
              <li>Always reports the raw <strong>ERA5 grid elevation</strong> and elevation bias alongside a lapse-rate adjusted estimate at median elevation <code>P50</code> (<code>${lapse}</code>), plus 3 elevation probes (<code>base / mid / summit</code>) whenever vertical span exceeds ${fmtElevM(1000, s.units, s.lang)}.</li>
            </ul>
          </article>

          <article class="vs-card">
            <span class="badge-cert cert-measured">v1.2 · 3D &amp; Live Layers</span>
            <h3>3D Buildings, Spatial Geocoding &amp; Live / Historical Weather</h3>
            <ul>
              <li><strong>Exact WGS84 ↔ ENU Georeferencing</strong>: each 3D pack records its exact <code>(origin_lat, origin_lon)</code> ENU frame midpoint, ensuring <code>&lt; 0.5 m</code> co-registration over 35 km between terrain, runs, village buildings, and address pins.</li>
              <li><strong>OSM 3D Village Buildings</strong>: <code>way["building"]</code> footprints fetched on demand via <strong>Overpass API</strong> and merged into a single draw call (capped at 2,500 buildings, <code>-2 m</code> slope-safe foundation skirt).</li>
              <li><strong>Non-Commercial Spatial Orientation</strong>: hotel, chalet, and street lookup via <strong>Photon (Komoot)</strong> with <strong>Nominatim</strong> fallback, computing exact 2D run/lift proximity and an objective <em>Ski-in / Ski-out</em> badge (<code>≤ 100 m</code>).</li>
              <li><strong>Live &amp; Historical Weather View</strong>: real-time and archive weather from <strong>Open-Meteo</strong> (<code>freezing level − 250 m</code> or adiabatic lapse rate <code>${lapse}</code>), driving per-mountain rain-snow cuts and 3D snow/rain particles. Ephemeral contextual layers never alter canonical rankings.</li>
            </ul>
          </article>
        </div>
      `;
    } else if (this.activeTab === 'audit') {
      const topList =
        s.health.mode === 'local_server'
          ? s.catalog.slice(0, 40)
          : s.catalog.filter((e) => e.has_3d_pack).slice(0, 60);
      if (topList.length > 0 && !topList.some((e) => e.slug === this.auditSlug)) {
        this.auditSlug = topList[0].slug;
      }
      const p = this.auditProfile;
      body.innerHTML = `
        <div class="vs-card">
          <div class="audit-picker">
            <label for="audit-sel">${fr ? 'Inspecter un domaine :' : 'Inspect a domain:'}</label>
            <select class="topnav-select" id="audit-sel">
              ${topList
                .map(
                  (e) =>
                    `<option value="${e.slug}" ${e.slug === this.auditSlug ? 'selected' : ''}>${e.name} (${e.countries.join('/')})</option>`,
                )
                .join('')}
            </select>
            <button class="btn-secondary btn-sm" id="audit-go-3d">${fr ? 'Ouvrir en 3D ↗' : 'Open in 3D ↗'}</button>
          </div>
          ${
            p
              ? `
            <div class="audit-grid tabular">
              <div><h4>Snowline-Surf v1</h4>
                <div class="kv-list">
                  <div><span>${fr ? 'Surface damée 3D' : '3D Groomed Surface'}</span><strong>${fmtAreaHa(p.metrics.surface.groomed_surface_3d_ha, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Surface damée 2D' : '2D Groomed Surface'}</span><strong>${fmtAreaHa(p.metrics.surface.groomed_surface_2d_ha, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Couverture polygones mesurés' : 'Measured polygon coverage'}</span><strong>${fmtPct(p.metrics.surface.measured_polygon_coverage_pct, s.lang, 1)}</strong></div>
                  <div><span>${fr ? 'Terrain skiable actif' : 'Active skiable terrain'}</span><strong>${fmtAreaHa(p.metrics.surface.active_terrain_ha, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Emprise enveloppe' : 'Domain footprint'}</span><strong>${fmtAreaKm2(p.metrics.surface.domain_footprint_km2, s.units, s.lang)}</strong></div>
                </div>
              </div>
              <div><h4>Snowline-Lin v1</h4>
                <div class="kv-list">
                  <div><span>${fr ? 'OSM brut 3D' : 'Raw OSM 3D'}</span><strong>${fmtLengthKm(p.metrics.linear.raw_centerline_3d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'OSM brut 2D' : 'Raw OSM 2D'}</span><strong>${fmtLengthKm(p.metrics.linear.raw_centerline_2d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Utile 3D dédoublonné' : 'Deduplicated effective 3D'}</span><strong>${fmtLengthKm(p.metrics.linear.effective_linear_3d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Dont ski pur / Liaisons' : 'Groomed ski / Catwalks'}</span><strong>${fmtLengthKm(p.metrics.linear.groomed_ski_3d_m / 1000, s.units, s.lang)} / ${fmtLengthKm(p.metrics.linear.catwalk_connector_3d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Itinéraires freeride' : 'Freeride ski routes'}</span><strong>${fmtLengthKm(p.metrics.linear.ski_route_freeride_3d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Taux de doublons éliminés' : 'Overlap deduplication rate'}</span><strong>${fmtPct(p.metrics.linear.duplicate_overlap_ratio * 100, s.lang, 1)}</strong></div>
                </div>
              </div>
              <div><h4>${fr ? 'Qualité Géométrique' : 'Geometric Quality'}</h4>
                <div class="kv-list">
                  <div><span>${fr ? 'Pistes alpines' : 'Downhill runs'}</span><strong>${fmtNumber(p.metrics.downhill_run_count, s.lang)}</strong></div>
                  <div><span>${fr ? 'Réorientées (bas→haut OSM)' : 'Re-oriented (uphill OSM ways)'}</span><strong>${fmtNumber(p.metrics.runs_reversed_during_norm, s.lang)}</strong></div>
                  <div><span>${fr ? 'Amplitude verticale' : 'Vertical amplitude'}</span><strong>${fmtElevM(p.metrics.vertical_amplitude_m, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Dénivelé continu DAG' : 'Continuous drop (DAG)'}</span><strong>${fmtElevM(p.metrics.continuous_vertical_drop.drop_m, s.units, s.lang)}</strong></div>
                  <div><span>${fr ? 'Étendue horizontale' : 'Horizontal span'}</span><strong>${fmtLengthKm(p.domain.span_max_m / 1000, s.units, s.lang, 1)}</strong></div>
                </div>
              </div>
            </div>
            <details class="claimed-accordion">
              <summary>${
                fr
                  ? 'Données déclaratives externes (Wikidata / tiers — informatif uniquement, exclu des classements)'
                  : 'External claimed data (Wikidata / third-party — informational only, excluded from rankings)'
              }</summary>
              <div class="claimed-body tabular">
                ${
                  p.metrics.claimed &&
                  (p.metrics.claimed.claimed_elevation_max_m || p.metrics.claimed.claimed_piste_km)
                    ? `
                  <div>${fr ? 'Altitude max déclarée (Wikidata P2044) :' : 'Claimed max elevation (Wikidata P2044):'} <strong>${fmtElevM(p.metrics.claimed.claimed_elevation_max_m?.value, s.units, s.lang)}</strong> (${fr ? 'calculé :' : 'computed:'} ${fmtElevM(p.metrics.elevation_max_m, s.units, s.lang)})</div>
                  <div>${fr ? 'Altitude min déclarée :' : 'Claimed min elevation:'} <strong>${fmtElevM(p.metrics.claimed.claimed_elevation_min_m?.value, s.units, s.lang)}</strong></div>
                `
                    : `<p class="muted">${
                        fr
                          ? 'Aucune référence déclarative externe enregistrée pour ce domaine.'
                          : 'No external claimed reference recorded for this domain.'
                      }</p>`
                }
              </div>
            </details>
          `
              : `<p class="muted" style="margin-top:14px">${
                  fr
                    ? 'Sélectionnez un domaine ci-dessus pour inspecter son audit technique complet.'
                    : 'Select a domain above to inspect its full technical audit.'
                }</p>`
          }
        </div>
      `;

      body.querySelector<HTMLSelectElement>('#audit-sel')?.addEventListener('change', (e) => {
        void this.loadAudit((e.target as HTMLSelectElement).value);
      });
      body.querySelector('#audit-go-3d')?.addEventListener('click', () => {
        store.navigate('explore', this.auditSlug);
      });
    } else {
      const mcpSnippet = JSON.stringify(
        {
          mcpServers: {
            snowline: {
              command: 'snowline',
              args: ['mcp', '--transport', 'stdio', '--data-dir', '/path/to/snowline/data'],
            },
          },
        },
        null,
        2,
      );

      body.innerHTML = `
        <div class="vs-two-col">
          <div class="vs-card">
            <h3>${fr ? 'État des Connecteurs & Attributions' : 'Data Connectors & Attributions'}</h3>
            <p class="muted">${fr ? 'Mode actif :' : 'Active mode:'} <strong>${
              s.health.mode === 'local_server'
                ? fr
                  ? 'Serveur Local (snowline serve · 3D à la volée)'
                  : 'Local Server (snowline serve · on-demand 3D)'
                : fr
                  ? 'Atlas Web Statique'
                  : 'Standalone Web Atlas'
            }</strong> · ${fmtNumber(s.catalog.length, s.lang)} ${
              fr ? 'domaines alpins comparables.' : 'comparable alpine ski domains.'
            }</p>
            <table class="mini-table tabular" style="margin-top:10px">
              <thead><tr><th>Source</th><th>Snapshot</th><th>${fr ? 'Entités' : 'Items'}</th><th>${fr ? 'Licence' : 'License'}</th></tr></thead>
              <tbody>
                ${s.sources
                  .map(
                    (row) => `
                  <tr>
                    <td><strong>${row.source_id}</strong></td>
                    <td>${row.snapshot_id}</td>
                    <td>${fmtNumber(row.item_count, s.lang)}</td>
                    <td>${row.license}</td>
                  </tr>
                `,
                  )
                  .join('')}
                <tr>
                  <td><strong>Overpass API / OSM Buildings</strong></td>
                  <td>${fr ? 'À la demande (cache 7 j)' : 'On-demand (7d cache)'}</td>
                  <td>—</td>
                  <td>ODbL 1.0</td>
                </tr>
                <tr>
                  <td><strong>Photon / Komoot &amp; Nominatim</strong></td>
                  <td>${fr ? 'Géocodage OSM live' : 'Live OSM Geocoding'}</td>
                  <td>—</td>
                  <td>ODbL 1.0</td>
                </tr>
                <tr>
                  <td><strong>Open-Meteo Forecast &amp; Archive</strong></td>
                  <td>${fr ? 'Live (15 min) &amp; Archive' : 'Live (15m) &amp; Archive'}</td>
                  <td>—</td>
                  <td>CC BY 4.0</td>
                </tr>
              </tbody>
            </table>
            <div class="attributions-box">
              <strong>${fr ? 'Attributions obligatoires :' : 'Required attributions:'}</strong>
              <ul>
                ${s.sources.map((r) => `<li>${r.attribution}</li>`).join('')}
                <li><strong>Overpass API / OSM Buildings</strong> — © OpenStreetMap contributors (ODbL)</li>
                <li><strong>Photon / Komoot &amp; Nominatim (OSM Geocoding)</strong> — © OpenStreetMap contributors (ODbL) · Photon by Komoot</li>
                <li><strong>Open-Meteo Forecast &amp; Archive</strong> — Weather data by Open-Meteo.com (CC BY 4.0)</li>
              </ul>
            </div>
          </div>

          <div class="vs-card">
            <h3>🤖 ${
              fr
                ? 'Connecter à un Assistant IA (Serveur MCP Rust)'
                : 'Connect to an AI Assistant (Rust MCP Server)'
            }</h3>
            <p class="muted">${
              fr
                ? 'Snowline embarque un serveur MCP natif (<code>rmcp 3.17</code>) exposant <strong>8 Tools</strong>, <strong>4 Resources</strong> et <strong>3 Prompts</strong> directement sur la même base SQLite.'
                : 'Snowline ships with a native Rust MCP server (<code>rmcp 3.17</code>) exposing <strong>8 Tools</strong>, <strong>4 Resources</strong>, and <strong>3 Prompts</strong> directly over the same SQLite database.'
            }</p>
            <pre class="code-block" id="mcp-json">${mcpSnippet}</pre>
            <button class="btn-secondary btn-sm" id="btn-copy-mcp">📋 ${
              fr ? 'Copier la config MCP' : 'Copy MCP Config'
            }</button>
          </div>
        </div>
      `;

      body.querySelector('#btn-copy-mcp')?.addEventListener('click', () => {
        void navigator.clipboard?.writeText(mcpSnippet);
        store.showToast(
          fr
            ? 'Configuration MCP copiée dans le presse-papiers !'
            : 'MCP configuration copied to clipboard!',
        );
      });
    }
  }

  dispose(): void {
    this.unsub?.();
  }
}
