// Screen 5: `/methodology` — Open Scientific Standards, Technical Domain Audit, Sources & MCP (`REQ-UX-08`).

import { loadDomainProfile } from '../api';
import { store } from '../state';
import type { DomainProfile } from '../types';
import { fmtAreaHa, fmtElevM, fmtLengthKm, fmtPct } from '../units';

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
    this.root.innerHTML = `
      <div class="page-scroll methodo-page">
        <div class="methodo-head">
          <div>
            <h2>Standards Scientifiques Ouverts, Audit &amp; État des Sources</h2>
            <p class="muted">Transparence intégrale : aucune boîte noire commerciale, 100 % reproductible depuis la géométrie et le relief.</p>
          </div>
          <div class="seg-tabs" style="min-width:460px">
            <button class="seg-tab ${this.activeTab === 'standards' ? 'active' : ''}" data-mtab="standards">1. Standards</button>
            <button class="seg-tab ${this.activeTab === 'audit' ? 'active' : ''}" data-mtab="audit">2. Audit Domaine</button>
            <button class="seg-tab ${this.activeTab === 'sources' ? 'active' : ''}" data-mtab="sources">3. Sources &amp; MCP</button>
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
      body.innerHTML = `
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
              <li>Affichage systématique de l'<strong>altitude de la maille ERA5</strong> et du biais topographique, accompagné d'une estimation ajustée à l'altitude <code>P50</code> (gradient <code>-0,65 °C / 100 m</code>) et de 3 sondages <code>bas / milieu / sommet</code> si dénivelé &gt; 1 000 m.</li>
            </ul>
          </article>
        </div>
      `;
    } else if (this.activeTab === 'audit') {
      const top20 =
        s.health.mode === 'local_server'
          ? s.catalog.slice(0, 40)
          : s.catalog.filter((e) => e.has_3d_pack).slice(0, 60);
      const p = this.auditProfile;
      body.innerHTML = `
        <div class="vs-card">
          <div class="audit-picker">
            <label>Inspecter un domaine :</label>
            <select class="topnav-select" id="audit-sel">
              ${top20
                .map(
                  (e) =>
                    `<option value="${e.slug}" ${e.slug === this.auditSlug ? 'selected' : ''}>${e.name} (${e.countries.join('/')})</option>`,
                )
                .join('')}
            </select>
            <button class="btn-secondary btn-sm" id="audit-go-3d">Ouvrir en 3D ↗</button>
          </div>
          ${
            p
              ? `
            <div class="audit-grid tabular">
              <div><h4>Snowline-Surf v1</h4>
                <div class="kv-list">
                  <div><span>Surface damée 3D</span><strong>${fmtAreaHa(p.metrics.surface.groomed_surface_3d_ha, s.units, s.lang)}</strong></div>
                  <div><span>Surface damée 2D</span><strong>${fmtAreaHa(p.metrics.surface.groomed_surface_2d_ha, s.units, s.lang)}</strong></div>
                  <div><span>Couverture polygones mesurés</span><strong>${fmtPct(p.metrics.surface.measured_polygon_coverage_pct, s.lang, 1)}</strong></div>
                  <div><span>Terrain skiable actif</span><strong>${fmtAreaHa(p.metrics.surface.active_terrain_ha, s.units, s.lang)}</strong></div>
                  <div><span>Emprise enveloppe</span><strong>${p.metrics.surface.domain_footprint_km2.toFixed(1)} km²</strong></div>
                </div>
              </div>
              <div><h4>Snowline-Lin v1</h4>
                <div class="kv-list">
                  <div><span>OSM brut 3D</span><strong>${fmtLengthKm(p.metrics.linear.raw_centerline_3d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>OSM brut 2D</span><strong>${fmtLengthKm(p.metrics.linear.raw_centerline_2d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>Utile 3D dédoublonné</span><strong>${fmtLengthKm(p.metrics.linear.effective_linear_3d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>Dont ski pur / Liaisons</span><strong>${fmtLengthKm(p.metrics.linear.groomed_ski_3d_m / 1000, s.units, s.lang)} / ${fmtLengthKm(p.metrics.linear.catwalk_connector_3d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>Itinéraires freeride</span><strong>${fmtLengthKm(p.metrics.linear.ski_route_freeride_3d_m / 1000, s.units, s.lang)}</strong></div>
                  <div><span>Taux de doublons éliminés</span><strong>${fmtPct(p.metrics.linear.duplicate_overlap_ratio * 100, s.lang, 1)}</strong></div>
                </div>
              </div>
              <div><h4>Qualité Géométrique</h4>
                <div class="kv-list">
                  <div><span>Pistes alpines</span><strong>${p.metrics.downhill_run_count}</strong></div>
                  <div><span>Réorientées (bas→haut OSM)</span><strong>${p.metrics.runs_reversed_during_norm}</strong></div>
                  <div><span>Amplitude verticale</span><strong>${fmtElevM(p.metrics.vertical_amplitude_m, s.units, s.lang)}</strong></div>
                  <div><span>Dénivelé continu DAG</span><strong>${fmtElevM(p.metrics.continuous_vertical_drop.drop_m, s.units, s.lang)}</strong></div>
                  <div><span>Étendue horizontale</span><strong>${(p.domain.span_max_m / 1000).toFixed(1)} km</strong></div>
                </div>
              </div>
            </div>
            <details class="claimed-accordion">
              <summary>Données déclaratives externes (Wikidata / tiers — informatif uniquement, exclu des classements)</summary>
              <div class="claimed-body tabular">
                ${
                  p.metrics.claimed &&
                  (p.metrics.claimed.claimed_elevation_max_m || p.metrics.claimed.claimed_piste_km)
                    ? `
                  <div>Altitude max déclarée (Wikidata P2044) : <strong>${fmtElevM(p.metrics.claimed.claimed_elevation_max_m?.value, s.units, s.lang)}</strong> (calculé : ${fmtElevM(p.metrics.elevation_max_m, s.units, s.lang)})</div>
                  <div>Altitude min déclarée : <strong>${fmtElevM(p.metrics.claimed.claimed_elevation_min_m?.value, s.units, s.lang)}</strong></div>
                `
                    : `<p class="muted">Aucune référence déclarative externe enregistrée pour ce domaine.</p>`
                }
              </div>
            </details>
          `
              : `<p class="muted" style="margin-top:14px">Sélectionnez un domaine (requiert le mode <code>snowline serve</code> pour charger la fiche complète).</p>`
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
            <h3>État des Connecteurs &amp; Attributions</h3>
            <p class="muted">Mode actif : <strong>${s.health.mode === 'local_server' ? 'Serveur Local (snowline serve · 3D à la volée)' : 'Statique autonome'}</strong> · ${s.catalog.length.toLocaleString('fr-FR')} domaines alpins comparables.</p>
            <table class="mini-table tabular" style="margin-top:10px">
              <thead><tr><th>Source</th><th>Snapshot</th><th>Entités</th><th>Licence</th></tr></thead>
              <tbody>
                ${s.sources
                  .map(
                    (row) => `
                  <tr>
                    <td><strong>${row.source_id}</strong></td>
                    <td>${row.snapshot_id}</td>
                    <td>${row.item_count.toLocaleString('fr-FR')}</td>
                    <td>${row.license}</td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
            <div class="attributions-box">
              <strong>Attributions obligatoires :</strong>
              <ul>
                ${s.sources.map((r) => `<li>${r.attribution}</li>`).join('')}
              </ul>
            </div>
          </div>

          <div class="vs-card">
            <h3>🤖 Connecter à un Assistant IA (Serveur MCP Rust)</h3>
            <p class="muted">Snowline embarque un serveur MCP natif (<code>rmcp 3.17</code>) exposant <strong>8 Tools</strong>, <strong>4 Resources</strong> et <strong>3 Prompts</strong> directement sur la même base SQLite.</p>
            <pre class="code-block" id="mcp-json">${mcpSnippet}</pre>
            <button class="btn-secondary btn-sm" id="btn-copy-mcp">📋 Copier la config MCP</button>
          </div>
        </div>
      `;

      body.querySelector('#btn-copy-mcp')?.addEventListener('click', () => {
        void navigator.clipboard?.writeText(mcpSnippet);
        store.showToast('Configuration MCP copiée dans le presse-papiers !');
      });
    }
  }

  dispose(): void {
    this.unsub?.();
  }
}
