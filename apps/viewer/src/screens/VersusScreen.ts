// Screen 4: `/versus` — Multi-Standard Analytical Head-to-Head (`REQ-UX-07`).

import { countryFlag, t } from '../i18n';
import {
  computeAboveSnowline,
  PRESET_WEIGHTS,
  PRIMARY_SLIDER_CRITERIA,
  rankCatalog,
  type CriterionId,
  type ScoringPreset,
} from '../scoring';
import { PRESET_DUELS, store } from '../state';
import type { CatalogEntry } from '../types';
import {
  fmtAreaHa,
  fmtElevM,
  fmtLengthKm,
  fmtPct,
  fmtSlopeDeg,
  fmtSnowCm,
  fmtVtmh,
  SLOT_COLORS,
  SLOT_LABELS,
} from '../units';

export class VersusScreen {
  private root: HTMLElement;
  private unsub: (() => void) | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.render();
    this.unsub = store.subscribe(() => {
      if (store.state.route === 'versus') this.render();
    });
  }

  private render(): void {
    const s = store.state;
    const entries: CatalogEntry[] = s.compareSlugs
      .map((slug) => s.catalogBySlug.get(slug))
      .filter((e): e is CatalogEntry => Boolean(e));

    if (entries.length < 2) {
      this.root.innerHTML = `
        <div class="page-scroll">
          <div class="empty-duels-box" style="margin:48px auto">
            <h2>📊 ${s.lang === 'fr' ? 'Face-à-Face Analytique Multi-Standards' : 'Multi-Standard Analytical Head-to-Head'}</h2>
            <p>${
              s.lang === 'fr'
                ? 'Sélectionnez entre 2 et 4 domaines skiables pour comparer Snowline-Surf, Snowline-Lin, hypsométrie, pentes, VTMH et climatologie neige ERA5.'
                : 'Select 2 to 4 ski domains to compare Snowline-Surf, Snowline-Lin, hypsometry, slopes, VTMH, and ERA5 snow climatology.'
            }</p>
            <div style="margin-bottom:18px">
              <button class="btn-primary" id="vs-add-cmd">🔍 ${s.lang === 'fr' ? 'Ajouter des domaines (Ctrl+K)' : 'Add Domains (Ctrl+K)'}</button>
            </div>
            <div class="preset-duel-grid">
              ${PRESET_DUELS.map(
                (d) => `
                <button class="duel-card" data-duel="${d.id}">
                  <strong>${s.lang === 'fr' ? d.titleFr : d.titleEn}</strong>
                  <span>${s.lang === 'fr' ? d.subtitleFr : d.subtitleEn}</span>
                </button>`,
              ).join('')}
            </div>
          </div>
        </div>
      `;
      this.root.querySelector('#vs-add-cmd')?.addEventListener('click', () => {
        store.update({ commandPaletteOpen: true }, { syncUrl: false });
      });
      this.root.querySelectorAll<HTMLButtonElement>('[data-duel]').forEach((b) => {
        b.onclick = () => {
          const d = PRESET_DUELS.find((x) => x.id === b.dataset.duel);
          if (d) {
            store.setCompareSlugs(d.slugs);
            if (d.snowlineM) store.update({ snowlineEnabled: true, snowlineM: d.snowlineM });
          }
        };
      });
      return;
    }

    // Score globally across catalog so radar percentiles are globally calibrated!
    const allRanked = rankCatalog(s.catalog, {
      weights: s.weights,
      normalization: s.normalization,
      minCompletenessPct: 0,
    });
    const rankedMap = new Map(allRanked.map((r) => [r.entry.slug, r]));
    const scores = entries.map((e) => rankedMap.get(e.slug));

    const maxSurf = Math.max(...entries.map((e) => e.groomed_surface_3d_ha), 1);
    const maxAct = Math.max(...entries.map((e) => e.active_terrain_ha), 1);
    const maxLin = Math.max(...entries.map((e) => e.effective_linear_3d_km), 1);
    const maxDrop = Math.max(...entries.map((e) => e.continuous_vertical_drop_m), 1);
    const snowlineM = s.snowlineM;

    this.root.innerHTML = `
      <div class="page-scroll versus-page">
        <div class="vs-header-bar">
          <div class="vs-cards">
            ${entries
              .map((e, i) => {
                const sc = scores[i];
                const col = SLOT_COLORS[i];
                return `
                <div class="vs-head-card" style="border-top: 3px solid ${col}">
                  <div class="vs-hc-top">
                    <span class="slot-dot" style="background:${col}">${SLOT_LABELS[i]}</span>
                    <button class="domain-link" data-explore="${e.slug}">${e.name}</button>
                    <span>${e.countries.map(countryFlag).join(' ')}</span>
                  </div>
                  <div class="vs-hc-score tabular">
                    <strong>${sc ? sc.score.toFixed(1) : '—'}</strong><span>/ 100</span>
                    <small class="muted">#${sc?.rank ?? '—'} mondial</small>
                  </div>
                </div>
              `;
              })
              .join('')}
          </div>
          <div class="vs-header-cta">
            ${
              entries.length < 4
                ? `<button class="btn-secondary" id="vs-add-more">+ Ajouter</button>`
                : ''
            }
            <button class="btn-primary" id="vs-open-3d">🏔 Ouvrir sur la Table 3D 1:1</button>
          </div>
        </div>

        <!-- Section 1: 8-Axis Radar + Live Weights -->
        <section class="vs-section vs-two-col">
          <div class="vs-card">
            <h3>1. Radar Multi-Critères (Percentiles mondiaux)</h3>
            ${this.renderRadarSvg(entries, scores)}
          </div>
          <div class="vs-card">
            <h3>Pondération en direct</h3>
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
                      <span><i class="dot" style="background:${c.color}"></i>${s.lang === 'fr' ? c.labelFr : c.labelEn}</span>
                      <strong class="tabular">${v}%</strong>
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
          <h3>2. Taille &amp; Espace — Standards Snowline-Surf v1 &amp; Snowline-Lin v1</h3>
          <div class="vs-bars-grid tabular">
            ${this.renderBarBlock(
              'Surface Damée 3D (Snowline-Surf v1)',
              entries,
              (e) => e.groomed_surface_3d_ha,
              maxSurf,
              (v) => fmtAreaHa(v, s.units, s.lang),
            )}
            ${this.renderBarBlock(
              'Terrain Skiable Actif (pentes MNT 4°–55°)',
              entries,
              (e) => e.active_terrain_ha,
              maxAct,
              (v) => fmtAreaHa(v, s.units, s.lang),
            )}
            ${this.renderBarBlock(
              'Longueur Utile 3D dédoublonnée (Snowline-Lin v1)',
              entries,
              (e) => e.effective_linear_3d_km,
              maxLin,
              (v) => fmtLengthKm(v, s.units, s.lang),
            )}
            ${this.renderBarBlock(
              'Plus Long Dénivelé Continu (DAG)',
              entries,
              (e) => e.continuous_vertical_drop_m,
              maxDrop,
              (v) => fmtElevM(v, s.units, s.lang),
            )}
          </div>
        </section>

        <!-- Section 3: Overlaid Hypsometry + Snowline Survival -->
        <section class="vs-section vs-card">
          <div class="vs-sec-head">
            <h3>3. Courbes Hypsométriques Superposées &amp; Limite Pluie-Neige</h3>
            <label class="hud-slider">
              <span>❄ Limite : <strong class="tabular">${fmtElevM(snowlineM, s.units, s.lang)}</strong></span>
              <input type="range" min="800" max="3500" step="50" value="${snowlineM}" id="vs-snowline" />
            </label>
          </div>
          <div class="vs-hypso-wrap">
            ${this.renderOverlaidHypsometrySvg(entries, snowlineM)}
            <div class="vs-snowline-stats tabular">
              <h4>Survie au-dessus de ${fmtElevM(snowlineM, s.units, s.lang)}</h4>
              ${entries
                .map((e, i) => {
                  const surv = computeAboveSnowline(e.hypsometry_bins, snowlineM);
                  return `
                    <div class="surv-row">
                      <div class="surv-head">
                        <span><i class="dot" style="background:${SLOT_COLORS[i]}"></i>${e.name}</span>
                        <strong>${surv.survivingSurfacePct.toFixed(0)} %</strong>
                      </div>
                      <div class="surv-bar"><span style="width:${surv.survivingSurfacePct}%;background:${SLOT_COLORS[i]}"></span></div>
                      <div class="surv-sub">${fmtAreaHa(surv.survivingSurfaceHa, s.units, s.lang)} · ${fmtLengthKm(surv.survivingLinearKm, s.units, s.lang)}</div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        </section>

        <!-- Section 4 & 5: Matrix Comparison Table -->
        <section class="vs-section vs-card">
          <h3>4. Matrice Scientifique Complète (Pentes, Remontées VTMH &amp; Climatologie Neige ERA5)</h3>
          <div class="matrix-scroll">
            <table class="vs-matrix tabular">
              <thead>
                <tr>
                  <th>Critère / Standard</th>
                  ${entries
                    .map(
                      (e, i) =>
                        `<th><span class="slot-dot" style="background:${SLOT_COLORS[i]}">${SLOT_LABELS[i]}</span> ${e.name}</th>`,
                    )
                    .join('')}
                </tr>
              </thead>
              <tbody>
                ${this.matrixRow('Surface damée 3D (Snowline-Surf)', entries, (e) => fmtAreaHa(e.groomed_surface_3d_ha, s.units, s.lang))}
                ${this.matrixRow('Terrain actif MNT (4°–55°)', entries, (e) => fmtAreaHa(e.active_terrain_ha, s.units, s.lang))}
                ${this.matrixRow('Km utiles 3D (Snowline-Lin)', entries, (e) => fmtLengthKm(e.effective_linear_3d_km, s.units, s.lang))}
                ${this.matrixRow('Km bruts 3D (OSM)', entries, (e) => fmtLengthKm(e.raw_linear_3d_km, s.units, s.lang))}
                ${this.matrixRow('Part liaisons / catwalks', entries, (e) => fmtPct(e.catwalk_ratio_pct, s.lang, 1))}
                ${this.matrixRow('Altitude min – max', entries, (e) => `${fmtElevM(e.elevation_min_m, s.units, s.lang)} – ${fmtElevM(e.elevation_max_m, s.units, s.lang)}`)}
                ${this.matrixRow('Altitude médiane P50', entries, (e) => fmtElevM(e.elevation_p50_m, s.units, s.lang))}
                ${this.matrixRow('Part pistes > 2 000 m', entries, (e) => fmtPct(e.pct_above_2000m, s.lang))}
                ${this.matrixRow('Plus long dénivelé continu (DAG)', entries, (e) => fmtElevM(e.continuous_vertical_drop_m, s.units, s.lang))}
                ${this.matrixRow('Exposition secteur Nord (NW–N–NE)', entries, (e) => fmtPct(e.north_aspect_pct, s.lang))}
                ${this.matrixRow('Pente objective P90', entries, (e) => fmtSlopeDeg(e.slope_p90_deg, s.lang, true))}
                ${this.matrixRow('Part pistes douces & modérées (<18°)', entries, (e) => fmtPct(e.gentle_moderate_pct, s.lang))}
                ${this.matrixRow('Remontées (% rapides)', entries, (e) => `${e.lift_count} (${fmtPct(e.pct_fast_lifts, s.lang)})`)}
                ${this.matrixRow('Puissance VTMH', entries, (e) => fmtVtmh(e.total_vtmh, s.lang))}
                ${this.matrixRow('Neige de culture', entries, (e) => fmtPct(e.snowmaking_ratio_pct, s.lang))}
                ${this.matrixRow('Neige ERA5 ajustée P50 (jours ≥30cm)', entries, (e) => (e.snow_days_30cm_adjusted !== null ? `${Math.round(e.snow_days_30cm_adjusted)} j (Est.)` : '—'))}
                ${this.matrixRow('Neige ERA5 brute (jours ≥30cm / maille)', entries, (e) => (e.snow_days_30cm_raw !== null ? `${Math.round(e.snow_days_30cm_raw)} j @ ${Math.round(e.era5_grid_elevation_m ?? 0)}m` : '—'))}
                ${this.matrixRow('Cumul neige ajusté P50 / hiver', entries, (e) => fmtSnowCm(e.snowfall_mean_cm_adjusted, s.units, s.lang))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    `;

    this.root.querySelectorAll<HTMLButtonElement>('[data-explore]').forEach((b) => {
      b.onclick = () => store.navigate('explore', b.dataset.explore!);
    });
    this.root.querySelector('#vs-add-more')?.addEventListener('click', () => {
      store.update({ commandPaletteOpen: true }, { syncUrl: false });
    });
    this.root.querySelector('#vs-open-3d')?.addEventListener('click', () => {
      store.openCompare3D(
        entries.map((e) => e.slug),
        s.snowlineEnabled ? s.snowlineM : undefined,
      );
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
        store.update(
          { preset: 'custom', weights: { ...store.state.weights, [cid]: Number(inp.value) } },
          { syncUrl: false },
        );
      };
    });
    this.root.querySelector<HTMLInputElement>('#vs-snowline')?.addEventListener('input', (e) => {
      store.update({
        snowlineEnabled: true,
        snowlineM: Number((e.target as HTMLInputElement).value),
      });
    });
  }

  private renderBarBlock(
    title: string,
    entries: CatalogEntry[],
    getter: (e: CatalogEntry) => number,
    maxVal: number,
    fmt: (v: number) => string,
  ): string {
    const base = Math.max(getter(entries[0]), 1e-6);
    return `
      <div class="bar-group">
        <h4>${title}</h4>
        ${entries
          .map((e, i) => {
            const v = getter(e);
            const pct = Math.max(2, (v / maxVal) * 100);
            const ratio = i === 0 ? 'réf.' : `×${(v / base).toFixed(2)}`;
            return `
              <div class="hbar-row">
                <span class="hbar-lbl"><i class="dot" style="background:${SLOT_COLORS[i]}"></i>${e.name}</span>
                <div class="hbar-track"><span style="width:${pct}%;background:${SLOT_COLORS[i]}"></span></div>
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
  ): string {
    const axes = PRIMARY_SLIDER_CRITERIA;
    const cx = 230;
    const cy = 152;
    const R = 96;

    const rings = [0.25, 0.5, 0.75, 1.0]
      .map((f) => {
        const pts = axes
          .map((_, i) => {
            const a = ((i * 360) / axes.length - 90) * (Math.PI / 180);
            return `${(cx + R * f * Math.cos(a)).toFixed(1)},${(cy + R * f * Math.sin(a)).toFixed(1)}`;
          })
          .join(' ');
        return `<polygon points="${pts}" fill="none" stroke="currentColor" stroke-opacity="0.14"/>`;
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
          <line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.15"/>
          <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" font-size="10" fill="currentColor" opacity="0.82">${
            store.state.lang === 'fr' ? ax.labelFr : ax.labelEn
          }</text>
        `;
      })
      .join('');

    const polygons = entries
      .map((_, ei) => {
        const sc = scores[ei];
        const col = SLOT_COLORS[ei];
        const pts = axes
          .map((ax, ai) => {
            const norm = sc?.normalizedCriteria[ax.id] ?? 0.05;
            const a = ((ai * 360) / axes.length - 90) * (Math.PI / 180);
            const r = Math.max(6, norm * R);
            return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
          })
          .join(' ');
        return `<polygon points="${pts}" fill="${col}" fill-opacity="0.18" stroke="${col}" stroke-width="2.2"/>`;
      })
      .join('');

    return `<svg viewBox="0 0 460 308" class="radar-svg">${rings}${spokes}${polygons}</svg>`;
  }

  private renderOverlaidHypsometrySvg(entries: CatalogEntry[], snowlineM: number): string {
    const W = 580;
    const H = 250;
    const padL = 52;
    const padR = 72;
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

    const gridLines = [1000, 1500, 2000, 2500, 3000, 3500]
      .map((elev) => {
        const y = toY(elev);
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.12"/>
          <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="currentColor" opacity="0.65">${elev}m</text>
        `;
      })
      .join('');

    const curves = entries
      .map((e, i) => {
        if (e.hypsometry_bins.length === 0) return '';
        const col = SLOT_COLORS[i];
        const pts = e.hypsometry_bins
          .map((b) => `${toX(b.groomed_surface_3d_ha).toFixed(1)},${toY((b.elev_min_m + b.elev_max_m) * 0.5).toFixed(1)}`)
          .join(' ');
        return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round"/>`;
      })
      .join('');

    const slY = toY(snowlineM);
    const snowLineSvg = `
      <line x1="${padL}" y1="${slY.toFixed(1)}" x2="${W - padR}" y2="${slY.toFixed(1)}" stroke="#38bdf8" stroke-width="1.8" stroke-dasharray="6 4"/>
      <text x="${W - padR + 6}" y="${(slY + 3.5).toFixed(1)}" text-anchor="start" font-size="10.5" font-weight="600" fill="#38bdf8">❄ ${snowlineM}m</text>
    `;

    return `<svg viewBox="0 0 ${W} ${H}" class="hypso-svg">${gridLines}${curves}${snowLineSvg}</svg>`;
  }

  dispose(): void {
    this.unsub?.();
  }
}
