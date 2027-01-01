// Screen 4: `/versus` — Multi-Standard Analytical Head-to-Head (`REQ-UX-07`).

import { countryFlag, t } from '../i18n';
import {
  INSPIRATION_CATEGORIES,
  PRESET_DUELS,
  pickSurpriseComparison,
  type InspirationCategory,
} from '../presets';
import {
  computeAboveSnowline,
  PRESET_WEIGHTS,
  PRIMARY_SLIDER_CRITERIA,
  rankCatalog,
  type CriterionId,
  type ScoringPreset,
} from '../scoring';
import { MAX_COMPARE_SLOTS, store } from '../state';
import type { CatalogEntry } from '../types';
import {
  FEET_PER_METER,
  fmtAreaHa,
  fmtDays,
  fmtElevM,
  fmtElevRangeM,
  fmtLengthKm,
  fmtNumber,
  fmtPct,
  fmtRatioVsBase,
  fmtSlopeDeg,
  fmtSnowCm,
  fmtSnowThresholdCm,
  fmtVtmh,
  slotColor,
  slotLabel,
  slotTextColor,
} from '../units';

export class VersusScreen {
  private root: HTMLElement;
  private unsub: (() => void) | null = null;
  private isDraggingSlider = false;
  private emptyCategory: 'all' | InspirationCategory = 'all';

  constructor(root: HTMLElement) {
    this.root = root;
    this.render();
    this.unsub = store.subscribe(() => {
      if (store.state.route !== 'versus') return;
      if (this.isDraggingSlider) {
        this.updateInteractiveSections();
      } else {
        this.render();
      }
    });
  }

  private computeScores(entries: CatalogEntry[]) {
    const s = store.state;
    // Match `/bible` default comparable scope (`linked_and_standalone`) whenever all compared resorts belong to it
    const allLinkedOrStandalone = entries.every(
      (e) => e.kind === 'linked_area' || e.kind === 'standalone',
    );
    const rankPool = allLinkedOrStandalone
      ? s.catalog.filter((e) => e.kind === 'linked_area' || e.kind === 'standalone')
      : s.catalog;

    const primaryRanked = rankCatalog(rankPool, {
      weights: s.weights,
      normalization: s.normalization,
      minCompletenessPct: s.minCompletenessPct,
    });
    const rankedMap = new Map(primaryRanked.map((r) => [r.entry.slug, r]));

    // Ensure compared resorts below minCompletenessPct still get radar percentiles & score
    if (entries.some((e) => !rankedMap.has(e.slug))) {
      const looseRanked = rankCatalog(rankPool, {
        weights: s.weights,
        normalization: s.normalization,
        minCompletenessPct: 0,
      });
      for (const r of looseRanked) {
        if (!rankedMap.has(r.entry.slug)) rankedMap.set(r.entry.slug, r);
      }
    }
    return entries.map((e) => rankedMap.get(e.slug));
  }

  private updateInteractiveSections(): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';
    const entries: CatalogEntry[] = s.compareSlugs
      .map((slug) => s.catalogBySlug.get(slug))
      .filter((e): e is CatalogEntry => Boolean(e));
    if (entries.length < 2) {
      this.isDraggingSlider = false;
      this.render();
      return;
    }

    // Update header scores + radar + weight readouts + preset chips in place
    const scores = this.computeScores(entries);
    const cardsEl = this.root.querySelector<HTMLElement>('#vs-cards-host');
    if (cardsEl) cardsEl.innerHTML = this.renderHeaderCards(entries, scores, light);
    cardsEl?.querySelectorAll<HTMLButtonElement>('[data-explore]').forEach((b) => {
      b.onclick = () => store.navigate('explore', b.dataset.explore!);
    });

    const radarEl = this.root.querySelector<HTMLElement>('#vs-radar-host');
    if (radarEl) radarEl.innerHTML = this.renderRadarSvg(entries, scores, light);

    this.root.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => {
      b.classList.toggle('active', b.dataset.preset === s.preset);
    });
    for (const c of PRIMARY_SLIDER_CRITERIA) {
      const lbl = this.root.querySelector<HTMLElement>(`[data-wval="${c.id}"]`);
      if (lbl) lbl.textContent = fmtPct(Math.round(s.weights[c.id] ?? 0), s.lang, 0);
    }

    // Update snowline readout, overlaid hypsometry SVG, and survival stats in place
    const slReadout = this.root.querySelector<HTMLElement>('#vs-snowline-readout');
    if (slReadout) slReadout.textContent = fmtElevM(s.snowlineM, s.units, s.lang);
    const hypsoHost = this.root.querySelector<HTMLElement>('#vs-hypso-svg-host');
    if (hypsoHost) hypsoHost.innerHTML = this.renderOverlaidHypsometrySvg(entries, s.snowlineM, light);
    const statsHost = this.root.querySelector<HTMLElement>('#vs-snowline-stats-host');
    if (statsHost) {
      statsHost.innerHTML = `
        <h4>${fr ? 'Survie au-dessus de' : 'Surviving above'} ${fmtElevM(s.snowlineM, s.units, s.lang)}</h4>
        ${this.renderSnowlineStatsRows(entries, s.snowlineM, light)}
      `;
    }
  }

  private criterionLabel(c: { id: CriterionId; labelFr: string; labelEn: string }): string {
    const s = store.state;
    const fr = s.lang === 'fr';
    if (c.id === 'effective_linear' && s.units === 'imperial') {
      return fr ? 'Miles utiles 3D' : 'Effective 3D mi';
    }
    if (c.id === 'lift_vtmh' && s.units === 'imperial') {
      return fr ? 'Remontées (VTFH)' : 'Lift Power (VTFH)';
    }
    return fr ? c.labelFr : c.labelEn;
  }

  private renderHeaderCards(
    entries: CatalogEntry[],
    scores: (ReturnType<typeof rankCatalog>[number] | undefined)[],
    light: boolean,
  ): string {
    const fr = store.state.lang === 'fr';
    const txtCol = slotTextColor(light);
    return entries
      .map((e, i) => {
        const sc = scores[i];
        const col = slotColor(i, light);
        return `
        <div class="vs-head-card" style="border-top: 3px solid ${col}">
          <div class="vs-hc-top">
            <span class="slot-dot" style="background:${col};color:${txtCol}">${slotLabel(i)}</span>
            <button class="domain-link" data-explore="${e.slug}">${e.name}</button>
            <span>${e.countries.map(countryFlag).join(' ')}</span>
          </div>
          <div class="vs-hc-score tabular">
            <strong>${sc ? sc.score.toFixed(1) : '—'}</strong><span>/ 100</span>
            <small class="muted">#${sc?.rank ?? '—'} ${fr ? 'mondial' : 'global'}</small>
          </div>
        </div>
      `;
      })
      .join('');
  }

  private renderSnowlineStatsRows(
    entries: CatalogEntry[],
    snowlineM: number,
    light: boolean,
  ): string {
    const s = store.state;
    return entries
      .map((e, i) => {
        const surv = computeAboveSnowline(e.hypsometry_bins, snowlineM);
        const col = slotColor(i, light);
        return `
          <div class="surv-row">
            <div class="surv-head">
              <span><i class="dot" style="background:${col}"></i>${e.name}</span>
              <strong>${fmtPct(surv.survivingSurfacePct, s.lang, 0)}</strong>
            </div>
            <div class="surv-bar"><span style="width:${surv.survivingSurfacePct}%;background:${col}"></span></div>
            <div class="surv-sub">${fmtAreaHa(surv.survivingSurfaceHa, s.units, s.lang)} · ${fmtLengthKm(surv.survivingLinearKm, s.units, s.lang)}</div>
          </div>
        `;
      })
      .join('');
  }

  private render(): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';
    const entries: CatalogEntry[] = s.compareSlugs
      .map((slug) => s.catalogBySlug.get(slug))
      .filter((e): e is CatalogEntry => Boolean(e));

    if (entries.length < 2) {
      const filteredDuels =
        this.emptyCategory === 'all'
          ? PRESET_DUELS
          : PRESET_DUELS.filter((d) => d.category === this.emptyCategory);
      const countByCat = new Map<InspirationCategory, number>();
      for (const d of PRESET_DUELS) {
        countByCat.set(d.category, (countByCat.get(d.category) ?? 0) + 1);
      }

      this.root.innerHTML = `
        <div class="page-scroll">
          <div class="empty-duels-box empty-duels-wide" style="margin:28px auto">
            <h2>📊 ${fr ? 'Face-à-Face Analytique Multi-Standards' : 'Multi-Standard Analytical Head-to-Head'}</h2>
            <p>${
              fr
                ? `Sélectionnez entre 2 et ${MAX_COMPARE_SLOTS} domaines skiables pour comparer Snowline-Surf, Snowline-Lin, hypsométrie, pentes, VTMH et climatologie neige ERA5.`
                : `Select 2 to ${MAX_COMPARE_SLOTS} ski domains to compare Snowline-Surf, Snowline-Lin, hypsometry, slopes, lift power, and ERA5 snow climatology.`
            }</p>
            <div class="empty-duels-cta">
              <button type="button" class="btn-primary" id="vs-add-cmd">🔍 ${fr ? 'Ajouter des domaines (Ctrl+K)' : 'Add Domains (Ctrl+K)'}</button>
              <button type="button" class="btn-secondary" id="vs-empty-surprise" title="${t(s.lang, 'insp_surprise_tip')}">🎲 ${t(s.lang, 'insp_surprise')}</button>
            </div>
            <div class="insp-cat-bar insp-cat-bar-center" role="tablist">
              <button
                type="button"
                class="insp-cat-tab ${this.emptyCategory === 'all' ? 'active' : ''}"
                role="tab"
                aria-selected="${this.emptyCategory === 'all'}"
                data-vs-cat="all"
              >${t(s.lang, 'insp_all')} <span class="insp-cat-n">${PRESET_DUELS.length}</span></button>
              ${INSPIRATION_CATEGORIES.map((cat) => {
                const active = this.emptyCategory === cat.id;
                const n = countByCat.get(cat.id) ?? 0;
                return `
                  <button
                    type="button"
                    class="insp-cat-tab ${active ? 'active' : ''}"
                    role="tab"
                    aria-selected="${active}"
                    data-vs-cat="${cat.id}"
                  >${cat.icon} ${fr ? cat.labelFr : cat.labelEn} <span class="insp-cat-n">${n}</span></button>
                `;
              }).join('')}
            </div>
            <div class="preset-duel-grid">
              ${filteredDuels
                .map(
                  (d) => `
                <button type="button" class="duel-card" data-duel="${d.id}">
                  <div class="insp-card-meta">
                    <span class="insp-badge insp-badge-${d.category}">${fr ? d.badgeFr : d.badgeEn}</span>
                    <span class="insp-count tabular">${d.slugs.length} ${t(s.lang, 'insp_resorts_count')}</span>
                  </div>
                  <strong>${fr ? d.titleFr : d.titleEn}</strong>
                  <span>${fr ? d.subtitleFr : d.subtitleEn}</span>
                </button>`,
                )
                .join('')}
            </div>
          </div>
        </div>
      `;
      this.root.querySelector('#vs-add-cmd')?.addEventListener('click', () => {
        store.openCommandPalette('add');
      });
      this.root.querySelector('#vs-empty-surprise')?.addEventListener('click', () => {
        const pick = pickSurpriseComparison(store.state.compareSlugs);
        store.setCompareSlugs(pick.slugs);
      });
      this.root.querySelectorAll<HTMLButtonElement>('[data-vs-cat]').forEach((b) => {
        b.onclick = () => {
          const next = b.dataset.vsCat as 'all' | InspirationCategory;
          if (next !== this.emptyCategory) {
            this.emptyCategory = next;
            this.render();
          }
        };
      });
      this.root.querySelectorAll<HTMLButtonElement>('[data-duel]').forEach((b) => {
        b.onclick = () => {
          const d = PRESET_DUELS.find((x) => x.id === b.dataset.duel);
          if (d) {
            store.setCompareSlugs(d.slugs);
          }
        };
      });
      return;
    }

    const scores = this.computeScores(entries);
    const maxSurf = Math.max(...entries.map((e) => e.groomed_surface_3d_ha), 1);
    const maxAct = Math.max(...entries.map((e) => e.active_terrain_ha), 1);
    const maxLin = Math.max(...entries.map((e) => e.effective_linear_3d_km), 1);
    const maxDrop = Math.max(...entries.map((e) => e.continuous_vertical_drop_m), 1);
    const snowlineM = s.snowlineM;
    const elev2000Label = fmtElevM(2000, s.units, s.lang);
    const snowThreshLabel = fmtSnowThresholdCm(30, s.units, s.lang);
    const vtmhUnit = s.units === 'imperial' ? 'VTFH' : 'VTMH';
    const txtCol = slotTextColor(light);

    this.root.innerHTML = `
      <div class="page-scroll versus-page">
        <div class="vs-header-bar">
          <div class="vs-cards" id="vs-cards-host">
            ${this.renderHeaderCards(entries, scores, light)}
          </div>
          <div class="vs-header-cta">
            <button type="button" class="btn-secondary" id="vs-open-insp">✨ ${t(s.lang, 'insp_btn')}</button>
            <button
              type="button"
              class="btn-secondary"
              id="vs-surprise-insp"
              title="${t(s.lang, 'insp_surprise_tip')}"
              aria-label="${t(s.lang, 'insp_surprise')}"
            >🎲 ${t(s.lang, 'insp_surprise')}</button>
            ${
              entries.length < MAX_COMPARE_SLOTS
                ? `<button type="button" class="btn-secondary" id="vs-add-more">${t(s.lang, 'dock_add')}</button>`
                : ''
            }
            <button type="button" class="btn-primary" id="vs-open-3d">🏔 ${
              fr ? 'Ouvrir sur la Table 3D 1:1' : 'Open on 1:1 3D Table'
            }</button>
          </div>
        </div>

        <!-- Section 1: 8-Axis Radar + Live Weights -->
        <section class="vs-section vs-two-col">
          <div class="vs-card">
            <h3>${fr ? '1. Radar Multi-Critères (Percentiles mondiaux)' : '1. Multi-Criteria Radar (Global Percentiles)'}</h3>
            <div id="vs-radar-host">${this.renderRadarSvg(entries, scores, light)}</div>
          </div>
          <div class="vs-card">
            <h3>${fr ? 'Pondération en direct' : 'Live Weighting'}</h3>
            <div class="preset-chips" style="margin-bottom:12px">
              ${(
                [
                  'balanced_explorer',
                  'vertical_and_steep',
                  'snow_sure',
                  'mega_domain',
                  'family_cruiser',
                ] as Exclude<ScoringPreset, 'custom'>[]
              )
                .map(
                  (p) =>
                    `<button class="chip-btn ${s.preset === p ? 'active' : ''}" data-preset="${p}">${t(s.lang, `preset_${p}`)}</button>`,
                )
                .join('')}
            </div>
            <div class="sliders-grid-2">
              ${PRIMARY_SLIDER_CRITERIA.map((c) => {
                const v = Math.round(s.weights[c.id] ?? 0);
                return `
                  <div class="slider-row">
                    <div class="slider-head">
                      <span><i class="dot" style="background:${c.color}"></i>${this.criterionLabel(c)}</span>
                      <strong class="tabular" data-wval="${c.id}">${fmtPct(v, s.lang, 0)}</strong>
                    </div>
                    <input type="range" min="0" max="100" step="5" value="${v}" data-w="${c.id}" />
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        </section>

        <!-- Section 2: Snowline-Surf & Snowline-Lin Multi-Standards -->
        <section class="vs-section vs-card">
          <h3>${
            fr
              ? '2. Taille & Espace — Standards Snowline-Surf v1 & Snowline-Lin v1'
              : '2. Size & Space — Snowline-Surf v1 & Snowline-Lin v1 Standards'
          }</h3>
          <div class="vs-bars-grid tabular">
            ${this.renderBarBlock(
              fr ? 'Surface Damée 3D (Snowline-Surf v1)' : '3D Groomed Surface (Snowline-Surf v1)',
              entries,
              (e) => e.groomed_surface_3d_ha,
              maxSurf,
              (v) => fmtAreaHa(v, s.units, s.lang),
              light,
            )}
            ${this.renderBarBlock(
              fr ? 'Terrain Skiable Actif (pentes MNT 4°–55°)' : 'Active Skiable Terrain (DEM slopes 4°–55°)',
              entries,
              (e) => e.active_terrain_ha,
              maxAct,
              (v) => fmtAreaHa(v, s.units, s.lang),
              light,
            )}
            ${this.renderBarBlock(
              fr ? 'Longueur Utile 3D dédoublonnée (Snowline-Lin v1)' : 'Deduplicated Effective 3D Length (Snowline-Lin v1)',
              entries,
              (e) => e.effective_linear_3d_km,
              maxLin,
              (v) => fmtLengthKm(v, s.units, s.lang),
              light,
            )}
            ${this.renderBarBlock(
              fr ? 'Plus Long Dénivelé Continu (DAG)' : 'Longest Continuous Vertical Drop (DAG)',
              entries,
              (e) => e.continuous_vertical_drop_m,
              maxDrop,
              (v) => fmtElevM(v, s.units, s.lang),
              light,
            )}
          </div>
        </section>

        <!-- Section 3: Overlaid Hypsometry + Snowline Survival -->
        <section class="vs-section vs-card">
          <div class="vs-sec-head">
            <h3>${
              fr
                ? '3. Courbes Hypsométriques Superposées & Limite Pluie-Neige'
                : '3. Overlaid Hypsometry Curves & Rain-Snow Line'
            }</h3>
            <label class="hud-slider">
              <span>❄ ${fr ? 'Limite :' : 'Snowline:'} <strong class="tabular" id="vs-snowline-readout">${fmtElevM(snowlineM, s.units, s.lang)}</strong></span>
              <input type="range" min="800" max="3500" step="50" value="${snowlineM}" id="vs-snowline" />
            </label>
          </div>
          <div class="vs-hypso-wrap">
            <div id="vs-hypso-svg-host">${this.renderOverlaidHypsometrySvg(entries, snowlineM, light)}</div>
            <div class="vs-snowline-stats tabular" id="vs-snowline-stats-host">
              <h4>${fr ? 'Survie au-dessus de' : 'Surviving above'} ${fmtElevM(snowlineM, s.units, s.lang)}</h4>
              ${this.renderSnowlineStatsRows(entries, snowlineM, light)}
            </div>
          </div>
        </section>

        <!-- Section 4: Matrix Comparison Table -->
        <section class="vs-section vs-card">
          <h3>${
            fr
              ? `4. Matrice Scientifique Complète (Pentes, Remontées ${vtmhUnit} & Climatologie Neige ERA5)`
              : `4. Full Scientific Matrix (Slopes, Lift Capacity & ERA5 Snow Climatology)`
          }</h3>
          <div class="matrix-scroll">
            <table class="vs-matrix tabular">
              <thead>
                <tr>
                  <th>${fr ? 'Critère / Standard' : 'Criterion / Standard'}</th>
                  ${entries
                    .map((e, i) => {
                      const col = slotColor(i, light);
                      return `<th><span class="slot-dot" style="background:${col};color:${txtCol}">${slotLabel(i)}</span> ${e.name}</th>`;
                    })
                    .join('')}
                </tr>
              </thead>
              <tbody>
                ${this.matrixRow(fr ? 'Surface damée 3D (Snowline-Surf)' : '3D Groomed Surface (Snowline-Surf)', entries, (e) => fmtAreaHa(e.groomed_surface_3d_ha, s.units, s.lang))}
                ${this.matrixRow(fr ? 'Terrain actif MNT (4°–55°)' : 'Active DEM Terrain (4°–55°)', entries, (e) => fmtAreaHa(e.active_terrain_ha, s.units, s.lang))}
                ${this.matrixRow(fr ? (s.units === 'imperial' ? 'Miles utiles 3D (Snowline-Lin)' : 'Km utiles 3D (Snowline-Lin)') : s.units === 'imperial' ? 'Effective 3D mi (Snowline-Lin)' : 'Effective 3D Length (Snowline-Lin)', entries, (e) => fmtLengthKm(e.effective_linear_3d_km, s.units, s.lang))}
                ${this.matrixRow(fr ? (s.units === 'imperial' ? 'Miles bruts 3D (OSM)' : 'Km bruts 3D (OSM)') : s.units === 'imperial' ? 'Raw 3D mi (OSM)' : 'Raw 3D Length (OSM)', entries, (e) => fmtLengthKm(e.raw_linear_3d_km, s.units, s.lang))}
                ${this.matrixRow(fr ? 'Part liaisons / catwalks' : 'Catwalk / connector share', entries, (e) => fmtPct(e.catwalk_ratio_pct, s.lang, 1))}
                ${this.matrixRow(fr ? 'Altitude min – max' : 'Elevation min – max', entries, (e) => fmtElevRangeM(e.elevation_min_m, e.elevation_max_m, s.units, s.lang))}
                ${this.matrixRow(fr ? 'Altitude médiane P50' : 'Median elevation (P50)', entries, (e) => fmtElevM(e.elevation_p50_m, s.units, s.lang))}
                ${this.matrixRow(fr ? `Part pistes > ${elev2000Label}` : `Runs above ${elev2000Label}`, entries, (e) => fmtPct(e.pct_above_2000m, s.lang))}
                ${this.matrixRow(fr ? 'Plus long dénivelé continu (DAG)' : 'Longest continuous drop (DAG)', entries, (e) => fmtElevM(e.continuous_vertical_drop_m, s.units, s.lang))}
                ${this.matrixRow(fr ? 'Exposition secteur Nord (NO–N–NE)' : 'North-facing aspect (NW–N–NE)', entries, (e) => fmtPct(e.north_aspect_pct, s.lang))}
                ${this.matrixRow(fr ? 'Pente objective P90' : 'Objective slope (P90)', entries, (e) => fmtSlopeDeg(e.slope_p90_deg, s.lang, true))}
                ${this.matrixRow(fr ? 'Part pistes douces & modérées (<18°)' : 'Gentle & moderate runs (<18°)', entries, (e) => fmtPct(e.gentle_moderate_pct, s.lang))}
                ${this.matrixRow(fr ? 'Remontées (% rapides)' : 'Lifts (% high-speed)', entries, (e) => `${e.lift_count} (${fmtPct(e.pct_fast_lifts, s.lang)})`)}
                ${this.matrixRow(fr ? `Puissance ${vtmhUnit}` : `Lift power (${vtmhUnit})`, entries, (e) => fmtVtmh(e.total_vtmh, s.lang, s.units))}
                ${this.matrixRow(fr ? 'Neige de culture' : 'Snowmaking coverage', entries, (e) => fmtPct(e.snowmaking_ratio_pct, s.lang))}
                ${this.matrixRow(
                  fr
                    ? `Neige ERA5 ajustée P50 (jours ${snowThreshLabel})`
                    : `P50-adjusted ERA5 snow (days ${snowThreshLabel})`,
                  entries,
                  (e) =>
                    e.snow_days_30cm_adjusted !== null
                      ? `${fmtDays(e.snow_days_30cm_adjusted, s.lang)} (Est.)`
                      : '—',
                )}
                ${this.matrixRow(
                  fr
                    ? `Neige ERA5 brute (jours ${snowThreshLabel} / maille)`
                    : `Raw ERA5 snow (days ${snowThreshLabel} / grid)`,
                  entries,
                  (e) =>
                    e.snow_days_30cm_raw !== null
                      ? `${fmtDays(e.snow_days_30cm_raw, s.lang)} @ ${fmtElevM(e.era5_grid_elevation_m, s.units, s.lang)}`
                      : '—',
                )}
                ${this.matrixRow(fr ? 'Cumul neige ajusté P50 / hiver' : 'P50-adjusted winter snowfall', entries, (e) => fmtSnowCm(e.snowfall_mean_cm_adjusted, s.units, s.lang))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    `;

    this.root.querySelectorAll<HTMLButtonElement>('[data-explore]').forEach((b) => {
      b.onclick = () => store.navigate('explore', b.dataset.explore!);
    });
    this.root.querySelector('#vs-open-insp')?.addEventListener('click', () => {
      store.openInspirations();
    });
    this.root.querySelector('#vs-surprise-insp')?.addEventListener('click', () => {
      const pick = pickSurpriseComparison(store.state.compareSlugs);
      store.setCompareSlugs(pick.slugs);
    });
    this.root.querySelector('#vs-add-more')?.addEventListener('click', () => {
      store.openCommandPalette('add');
    });
    this.root.querySelector('#vs-open-3d')?.addEventListener('click', () => {
      store.openCompare3D(entries.map((e) => e.slug));
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => {
      b.onclick = () => {
        const p = b.dataset.preset as Exclude<ScoringPreset, 'custom'>;
        store.update({ preset: p, weights: { ...PRESET_WEIGHTS[p] } });
      };
    });
    this.root.querySelectorAll<HTMLInputElement>('[data-w]').forEach((inp) => {
      inp.oninput = () => {
        const cid = inp.dataset.w as CriterionId;
        this.isDraggingSlider = true;
        store.update(
          { preset: 'custom', weights: { ...store.state.weights, [cid]: Number(inp.value) } },
          { syncUrl: false },
        );
      };
      inp.onchange = () => {
        this.isDraggingSlider = false;
      };
    });
    const slInput = this.root.querySelector<HTMLInputElement>('#vs-snowline');
    slInput?.addEventListener('input', () => {
      this.isDraggingSlider = true;
      store.update(
        { snowlineEnabled: true, snowlineM: Number(slInput.value) },
        { syncUrl: false },
      );
    });
    slInput?.addEventListener('change', () => {
      this.isDraggingSlider = false;
      store.syncUrl(false);
    });
  }

  private renderBarBlock(
    title: string,
    entries: CatalogEntry[],
    getter: (e: CatalogEntry) => number,
    maxVal: number,
    fmt: (v: number) => string,
    lightTheme: boolean,
  ): string {
    const base = getter(entries[0]);
    const lang = store.state.lang;
    const refLabel = lang === 'fr' ? 'réf.' : 'ref.';
    return `
      <div class="bar-group">
        <h4>${title}</h4>
        ${entries
          .map((e, i) => {
            const v = getter(e);
            const pct = Math.max(2, (v / maxVal) * 100);
            const ratio =
              i === 0 ? refLabel : fmtRatioVsBase(base > 0 ? v / base : Number.NaN, lang);
            const col = slotColor(i, lightTheme);
            return `
              <div class="hbar-row">
                <span class="hbar-lbl"><i class="dot" style="background:${col}"></i>${e.name}</span>
                <div class="hbar-track"><span style="width:${pct}%;background:${col}"></span></div>
                <strong class="hbar-val">${fmt(v)} <small class="muted">${ratio}</small></strong>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  private matrixRow(
    label: string,
    entries: CatalogEntry[],
    fn: (e: CatalogEntry) => string,
  ): string {
    return `<tr><td>${label}</td>${entries.map((e) => `<td>${fn(e)}</td>`).join('')}</tr>`;
  }

  private renderRadarSvg(
    entries: CatalogEntry[],
    scores: (ReturnType<typeof rankCatalog>[number] | undefined)[],
    lightTheme: boolean,
  ): string {
    const axes = PRIMARY_SLIDER_CRITERIA;
    const cx = 230;
    const cy = 152;
    const R = 96;
    const ringOp = lightTheme ? '0.24' : '0.14';
    const spokeOp = lightTheme ? '0.24' : '0.15';
    const labelOp = lightTheme ? '0.92' : '0.84';

    const rings = [0.25, 0.5, 0.75, 1.0]
      .map((f) => {
        const pts = axes
          .map((_, i) => {
            const a = ((i * 360) / axes.length - 90) * (Math.PI / 180);
            return `${(cx + R * f * Math.cos(a)).toFixed(1)},${(cy + R * f * Math.sin(a)).toFixed(1)}`;
          })
          .join(' ');
        return `<polygon points="${pts}" fill="none" stroke="currentColor" stroke-opacity="${ringOp}"/>`;
      })
      .join('');

    const spokes = axes
      .map((ax, i) => {
        const a = ((i * 360) / axes.length - 90) * (Math.PI / 180);
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const x = cx + R * cosA;
        const y = cy + R * sinA;
        const lx = cx + (R + 18) * cosA;
        const ly = cy + (R + 16) * sinA + 3;
        const anchor = cosA > 0.25 ? 'start' : cosA < -0.25 ? 'end' : 'middle';
        return `
          <line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="${spokeOp}"/>
          <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" font-size="10" font-weight="500" fill="currentColor" opacity="${labelOp}">${this.criterionLabel(ax)}</text>
        `;
      })
      .join('');

    const polyFillOp =
      entries.length > 6 ? (lightTheme ? '0.07' : '0.09') : entries.length > 4 ? (lightTheme ? '0.10' : '0.13') : lightTheme ? '0.14' : '0.18';
    const polyStrokeW = entries.length > 6 ? '1.9' : '2.4';
    const polygons = entries
      .map((_, ei) => {
        const sc = scores[ei];
        const col = slotColor(ei, lightTheme);
        const pts = axes
          .map((ax, ai) => {
            const norm = sc?.normalizedCriteria[ax.id] ?? 0.05;
            const a = ((ai * 360) / axes.length - 90) * (Math.PI / 180);
            const r = Math.max(6, norm * R);
            return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
          })
          .join(' ');
        return `<polygon points="${pts}" fill="${col}" fill-opacity="${polyFillOp}" stroke="${col}" stroke-width="${polyStrokeW}"/>`;
      })
      .join('');

    return `<svg viewBox="0 0 460 308" class="radar-svg">${rings}${spokes}${polygons}</svg>`;
  }

  private renderOverlaidHypsometrySvg(
    entries: CatalogEntry[],
    snowlineM: number,
    lightTheme: boolean,
  ): string {
    const s = store.state;
    const W = 580;
    const H = 250;
    const padL = s.units === 'dual' ? 92 : s.units === 'imperial' ? 62 : 54;
    const padR = s.units === 'dual' ? 88 : s.units === 'imperial' ? 82 : 72;
    const padT = 16;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const minY = 400;
    const maxY = 4000;
    const maxHa = Math.max(
      ...entries.flatMap((e) => e.hypsometry_bins.map((b) => b.groomed_surface_3d_ha)),
      10,
    );

    const toY = (elev: number) =>
      padT + plotH * (1 - Math.max(0, Math.min(1, (elev - minY) / (maxY - minY))));
    const toX = (ha: number) => padL + (ha / maxHa) * plotW;

    const gridOp = lightTheme ? '0.22' : '0.13';
    const textOp = lightTheme ? '0.86' : '0.72';

    const ticks: { elevM: number; label: string }[] =
      s.units === 'imperial'
        ? [4000, 6000, 8000, 10000, 12000].map((ft) => ({
            elevM: ft / FEET_PER_METER,
            label: `${fmtNumber(ft, s.lang)} ft`,
          }))
        : [1000, 1500, 2000, 2500, 3000, 3500].map((elevM) => ({
            elevM,
            label:
              s.units === 'dual'
                ? `${fmtNumber(elevM, s.lang)}m / ${fmtNumber(elevM * FEET_PER_METER, s.lang)}ft`
                : `${fmtNumber(elevM, s.lang)} m`,
          }));

    const gridLines = ticks
      .map(({ elevM, label }) => {
        const y = toY(elevM);
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="${gridOp}"/>
          <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="${s.units === 'dual' ? '8.5' : '9.5'}" font-weight="500" fill="currentColor" opacity="${textOp}">${label}</text>
        `;
      })
      .join('');

    const curves = entries
      .map((e, i) => {
        if (e.hypsometry_bins.length === 0) return '';
        const col = slotColor(i, lightTheme);
        const pts = e.hypsometry_bins
          .map(
            (b) =>
              `${toX(b.groomed_surface_3d_ha).toFixed(1)},${toY((b.elev_min_m + b.elev_max_m) * 0.5).toFixed(1)}`,
          )
          .join(' ');
        return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2.6" stroke-linejoin="round"/>`;
      })
      .join('');

    const slY = toY(snowlineM);
    const snowCol = lightTheme ? '#0284c7' : '#38bdf8';
    const snowLabelSvg =
      s.units === 'dual'
        ? `<text x="${W - padR + 6}" y="${(slY - 1).toFixed(1)}" text-anchor="start" font-size="9.5" font-weight="700" fill="${snowCol}">
            <tspan x="${W - padR + 6}" dy="0">❄ ${fmtNumber(snowlineM, s.lang)} m</tspan>
            <tspan x="${W - padR + 14}" dy="11">${fmtNumber(snowlineM * FEET_PER_METER, s.lang)} ft</tspan>
          </text>`
        : `<text x="${W - padR + 6}" y="${(slY + 3.5).toFixed(1)}" text-anchor="start" font-size="10.5" font-weight="700" fill="${snowCol}">❄ ${fmtElevM(snowlineM, s.units, s.lang)}</text>`;

    const snowLineSvg = `
      <line x1="${padL}" y1="${slY.toFixed(1)}" x2="${W - padR}" y2="${slY.toFixed(1)}" stroke="${snowCol}" stroke-width="1.9" stroke-dasharray="6 4"/>
      ${snowLabelSvg}
    `;

    const xAxisHint = `
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="currentColor" stroke-opacity="${gridOp}"/>
      <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="9" fill="currentColor" opacity="${textOp}">
        ${s.lang === 'fr' ? 'Max / tranche' : 'Peak / band'}: ${fmtAreaHa(maxHa, s.units, s.lang)}
      </text>
    `;

    return `<svg viewBox="0 0 ${W} ${H}" class="hypso-svg">${gridLines}${xAxisHint}${curves}${snowLineSvg}</svg>`;
  }

  dispose(): void {
    this.unsub?.();
  }
}
