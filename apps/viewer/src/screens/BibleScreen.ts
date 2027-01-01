// Screen 1: `/bible` — Global Ski Domain Bible & Live Weighted Ranking (`REQ-UX-04`).

import { countryFlag, t } from '../i18n';
import {
  INSPIRATION_CATEGORIES,
  PRESET_DUELS,
  pickSurpriseComparison,
} from '../presets';
import {
  PRESET_WEIGHTS,
  PRIMARY_SLIDER_CRITERIA,
  rankCatalog,
  type CriterionId,
  type RankedDomain,
  type ScoringPreset,
} from '../scoring';
import { MAX_COMPARE_SLOTS, store, type HierarchyScope } from '../state';
import {
  fmtAreaHa,
  fmtElevM,
  fmtLengthKm,
  fmtPct,
  fmtSlopeDeg,
  slotColor,
  slotLabel,
  slotTextColor,
} from '../units';

type SortCol =
  | 'score'
  | 'name'
  | 'surf_groomed'
  | 'surf_active'
  | 'lin_effective'
  | 'drop'
  | 'p50'
  | 'slope'
  | 'snow';

const ROW_HEIGHT = 56;
const QUICK_COUNTRIES = ['FR', 'CH', 'AT', 'IT', 'US', 'CA', 'JP', 'NO', 'DE', 'SE'];
const FEATURED_INSP_IDS = [
  'world-live-tour',
  'french-megas',
  'scale-shock',
  'africa-atlas-drakensberg',
] as const;

function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class BibleScreen {
  private root: HTMLElement;
  private sidebarTab: 'weights' | 'filters' = 'weights';
  private sortCol: SortCol = 'score';
  private sortAsc = false;
  private scrollEl: HTMLElement | null = null;
  private rowsHost: HTMLElement | null = null;
  private currentRows: RankedDomain[] = [];
  private unsub: (() => void) | null = null;
  private lastRenderSig = '';
  private lastStripLang = '';

  constructor(root: HTMLElement) {
    this.root = root;
    this.mountShell();
    this.recomputeAndPaint(true);
    this.unsub = store.subscribe(() => {
      if (store.state.route === 'bible') {
        this.recomputeAndPaint(false);
      }
    });
  }

  private mountShell(): void {
    this.root.innerHTML = `
      <div class="bible-layout">
        <aside class="bible-sidebar" id="bible-sidebar"></aside>
        <section class="bible-main">
          <div class="bible-toolbar" id="bible-toolbar"></div>
          <div class="bible-insp-strip" id="bible-insp-strip"></div>
          <div class="bible-table-head" id="bible-table-head"></div>
          <div class="bible-table-scroll" id="bible-scroll">
            <div class="bible-virtual-spacer" id="bible-spacer">
              <div class="bible-virtual-rows" id="bible-rows"></div>
            </div>
          </div>
        </section>
      </div>
    `;
    this.scrollEl = this.root.querySelector('#bible-scroll');
    this.rowsHost = this.root.querySelector('#bible-rows');
    this.scrollEl?.addEventListener('scroll', () => this.paintVisibleRows());
  }

  private getFilteredEntries() {
    const s = store.state;
    const q = s.searchFilter.trim().toLowerCase();
    return s.catalog.filter((e) => {
      if (s.scope === 'linked_and_standalone') {
        if (e.kind !== 'standalone' && e.kind !== 'linked_area') return false;
      } else if (s.scope === 'subresorts') {
        if (e.kind !== 'sub_resort') return false;
      } else if (s.scope === 'regional_passes') {
        if (e.kind !== 'regional_pass') return false;
      }
      if (s.countries.length > 0 && !e.countries.some((c) => s.countries.includes(c))) {
        return false;
      }
      if (s.minSurfaceHa > 0 && e.groomed_surface_3d_ha < s.minSurfaceHa) return false;
      if (s.minElevP50 > 0 && e.elevation_p50_m < s.minElevP50) return false;
      if (s.onlyWith3D && !e.has_3d_pack && !s.health.on_demand_3d) return false;
      if (s.onlyWithSnow && e.snow_days_30cm_adjusted === null && e.snow_days_30cm_raw === null) {
        return false;
      }
      if (q) {
        const hay =
          `${e.name} ${e.slug} ${e.aliases.join(' ')} ${e.countries.join(' ')} ${e.region_names.join(' ')} ${e.locality ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  private recomputeAndPaint(forceSidebar: boolean): void {
    const s = store.state;
    const filtered = this.getFilteredEntries();
    let ranked = rankCatalog(filtered, {
      weights: s.weights,
      normalization: s.normalization,
      minCompletenessPct: s.minCompletenessPct,
    });

    if (this.sortCol !== 'score') {
      const dir = this.sortAsc ? 1 : -1;
      ranked = [...ranked].sort((a, b) => {
        const ea = a.entry;
        const eb = b.entry;
        let diff = 0;
        switch (this.sortCol) {
          case 'name':
            diff = ea.name.localeCompare(eb.name);
            break;
          case 'surf_groomed':
            diff = ea.groomed_surface_3d_ha - eb.groomed_surface_3d_ha;
            break;
          case 'surf_active':
            diff = ea.active_terrain_ha - eb.active_terrain_ha;
            break;
          case 'lin_effective':
            diff = ea.effective_linear_3d_km - eb.effective_linear_3d_km;
            break;
          case 'drop':
            diff = ea.continuous_vertical_drop_m - eb.continuous_vertical_drop_m;
            break;
          case 'p50':
            diff = ea.elevation_p50_m - eb.elevation_p50_m;
            break;
          case 'slope':
            diff = ea.slope_p90_deg - eb.slope_p90_deg;
            break;
          case 'snow':
            diff =
              (ea.snow_days_30cm_adjusted ?? -1) - (eb.snow_days_30cm_adjusted ?? -1);
            break;
        }
        return diff * dir;
      });
    } else if (this.sortAsc) {
      ranked.reverse();
    }

    this.currentRows = ranked;

    const sig = JSON.stringify([
      this.sidebarTab,
      s.lang,
      s.units,
      s.sizeStandard,
      s.preset,
      s.normalization,
      s.scope,
      s.countries,
      s.onlyWith3D,
      s.onlyWithSnow,
    ]);
    if (forceSidebar || sig !== this.lastRenderSig) {
      this.lastRenderSig = sig;
      this.renderSidebar();
    } else {
      this.syncSidebarSliderReadouts();
    }

    this.renderToolbar(ranked.length, s.catalog.length);
    if (forceSidebar || this.lastStripLang !== s.lang) {
      this.lastStripLang = s.lang;
      this.renderInspirationsStrip();
    }
    this.renderTableHead();

    const spacer = this.root.querySelector<HTMLElement>('#bible-spacer');
    if (spacer) {
      spacer.style.height = `${Math.max(ranked.length * ROW_HEIGHT, 120)}px`;
    }
    this.paintVisibleRows();
  }

  private renderSidebar(): void {
    const s = store.state;
    const host = this.root.querySelector<HTMLElement>('#bible-sidebar')!;
    const presets: { id: Exclude<ScoringPreset, 'custom'>; label: string }[] = [
      { id: 'balanced_explorer', label: t(s.lang, 'preset_balanced_explorer') },
      { id: 'vertical_and_steep', label: t(s.lang, 'preset_vertical_and_steep') },
      { id: 'snow_sure', label: t(s.lang, 'preset_snow_sure') },
      { id: 'mega_domain', label: t(s.lang, 'preset_mega_domain') },
      { id: 'family_cruiser', label: t(s.lang, 'preset_family_cruiser') },
    ];

    host.innerHTML = `
      <div class="seg-tabs">
        <button class="seg-tab ${this.sidebarTab === 'weights' ? 'active' : ''}" data-stab="weights">
          ⚖ ${t(s.lang, 'bible_weights_tab')}
        </button>
        <button class="seg-tab ${this.sidebarTab === 'filters' ? 'active' : ''}" data-stab="filters">
          ⛃ ${t(s.lang, 'bible_filters_tab')}
        </button>
      </div>
      ${
        this.sidebarTab === 'weights'
          ? `
        <div class="sidebar-section">
          <div class="section-label">${t(s.lang, 'bible_presets')}</div>
          <div class="preset-chips">
            ${presets
              .map(
                (p) =>
                  `<button class="chip-btn ${s.preset === p.id ? 'active' : ''}" data-preset="${p.id}">${p.label}</button>`,
              )
              .join('')}
          </div>
        </div>
        <div class="sidebar-section">
          <div class="section-label">${
            s.lang === 'fr' ? 'Pondération des critères (0–100)' : 'Criterion Weights (0–100)'
          }</div>
          <div class="sliders-stack">
            ${PRIMARY_SLIDER_CRITERIA.map((c) => {
              const val = Math.round(s.weights[c.id] ?? 0);
              let lbl = s.lang === 'fr' ? c.labelFr : c.labelEn;
              if (s.units === 'imperial') {
                if (c.id === 'effective_linear') {
                  lbl = s.lang === 'fr' ? 'Miles utiles 3D' : 'Effective 3D mi';
                } else if (c.id === 'lift_vtmh') {
                  lbl = s.lang === 'fr' ? 'Remontées (VTFH)' : 'Lift Power (VTFH)';
                }
              }
              return `
                <div class="slider-row">
                  <div class="slider-head">
                    <span><i class="dot" style="background:${c.color}"></i>${lbl}</span>
                    <strong class="tabular" data-wval="${c.id}">${val}%</strong>
                  </div>
                  <input type="range" min="0" max="100" step="5" value="${val}" data-weight="${c.id}" />
                </div>
              `;
            }).join('')}
          </div>
        </div>
        <div class="sidebar-section">
          <div class="section-label">${s.lang === 'fr' ? 'Normalisation & NA' : 'Normalization & NA'}</div>
          <div class="seg-mini">
            <button class="${s.normalization === 'percentile_rank' ? 'active' : ''}" data-norm="percentile_rank">Percentile</button>
            <button class="${s.normalization === 'min_max' ? 'active' : ''}" data-norm="min_max">Min-Max</button>
          </div>
          <div class="slider-row" style="margin-top:10px">
            <div class="slider-head">
              <span>${s.lang === 'fr' ? 'Complétude min.' : 'Min. completeness'}</span>
              <strong class="tabular" data-completeness-val>${s.minCompletenessPct}%</strong>
            </div>
            <input type="range" min="0" max="100" step="10" value="${s.minCompletenessPct}" id="sl-completeness" />
          </div>
        </div>
      `
          : `
        <div class="sidebar-section">
          <div class="section-label">${s.lang === 'fr' ? 'Périmètre hiérarchique' : 'Hierarchy Scope'}</div>
          <select class="full-select" id="sel-scope">
            <option value="linked_and_standalone" ${s.scope === 'linked_and_standalone' ? 'selected' : ''}>${
              s.lang === 'fr' ? 'Domaines reliés & autonomes' : 'Linked & Standalone'
            }</option>
            <option value="subresorts" ${s.scope === 'subresorts' ? 'selected' : ''}>${
              s.lang === 'fr' ? 'Sous-stations / Secteurs' : 'Sub-resorts / Sectors'
            }</option>
            <option value="regional_passes" ${s.scope === 'regional_passes' ? 'selected' : ''}>${
              s.lang === 'fr'
                ? `Forfaits régionaux (> ${fmtLengthKm(40, s.units, s.lang, 0)})`
                : `Regional Passes (> ${fmtLengthKm(40, s.units, s.lang, 0)})`
            }</option>
            <option value="all" ${s.scope === 'all' ? 'selected' : ''}>${
              s.lang === 'fr' ? 'Tous les niveaux' : 'All Levels'
            }</option>
          </select>
        </div>
        <div class="sidebar-section">
          <div class="section-label">${s.lang === 'fr' ? 'Pays (incl. transfrontaliers)' : 'Countries (incl. cross-border)'}</div>
          <div class="country-chips">
            ${QUICK_COUNTRIES.map(
              (cc) =>
                `<button class="chip-btn ${s.countries.includes(cc) ? 'active' : ''}" data-cc="${cc}">${countryFlag(cc)} ${cc}</button>`,
            ).join('')}
          </div>
        </div>
        <div class="sidebar-section">
          <div class="slider-row">
            <div class="slider-head">
              <span>${s.lang === 'fr' ? 'Surface damée min.' : 'Min. groomed surface'}</span>
              <strong class="tabular" data-min-surf-val>${fmtAreaHa(s.minSurfaceHa, s.units, s.lang)}</strong>
            </div>
            <input type="range" min="0" max="600" step="20" value="${s.minSurfaceHa}" id="sl-min-surf" />
          </div>
          <div class="slider-row" style="margin-top:10px">
            <div class="slider-head">
              <span>${s.lang === 'fr' ? 'Altitude médiane P50 min.' : 'Min. median elev. P50'}</span>
              <strong class="tabular" data-min-p50-val>${fmtElevM(s.minElevP50, s.units, s.lang)}</strong>
            </div>
            <input type="range" min="0" max="2800" step="100" value="${s.minElevP50}" id="sl-min-p50" />
          </div>
        </div>
        <div class="sidebar-section">
          <label class="check-row">
            <input type="checkbox" id="cb-only-snow" ${s.onlyWithSnow ? 'checked' : ''} />
            <span>${s.lang === 'fr' ? 'Avec climatologie neige ERA5' : 'With ERA5 snow climatology'}</span>
          </label>
          <label class="check-row">
            <input type="checkbox" id="cb-only-3d" ${s.onlyWith3D ? 'checked' : ''} />
            <span>${s.lang === 'fr' ? 'Maquette 3D disponible' : '3D Diorama available'}</span>
          </label>
          <button class="btn-ghost btn-sm" id="btn-reset-filters" style="width:100%;margin-top:10px">
            ↺ ${t(s.lang, 'bible_reset_filters')}
          </button>
        </div>
      `
      }
    `;

    host.querySelectorAll<HTMLButtonElement>('[data-stab]').forEach((b) => {
      b.onclick = () => {
        this.sidebarTab = b.dataset.stab as 'weights' | 'filters';
        this.recomputeAndPaint(true);
      };
    });

    host.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => {
      b.onclick = () => {
        const p = b.dataset.preset as Exclude<ScoringPreset, 'custom'>;
        store.update({ preset: p, weights: { ...PRESET_WEIGHTS[p] } });
      };
    });

    host.querySelectorAll<HTMLInputElement>('[data-weight]').forEach((inp) => {
      inp.oninput = () => {
        const cid = inp.dataset.weight as CriterionId;
        const val = Number(inp.value);
        const lbl = host.querySelector<HTMLElement>(`[data-wval="${cid}"]`);
        if (lbl) lbl.textContent = `${val}%`;
        store.update(
          {
            preset: 'custom',
            weights: { ...store.state.weights, [cid]: val },
          },
          { syncUrl: false },
        );
      };
    });

    host.querySelectorAll<HTMLButtonElement>('[data-norm]').forEach((b) => {
      b.onclick = () =>
        store.update({ normalization: b.dataset.norm as 'percentile_rank' | 'min_max' });
    });

    host.querySelector<HTMLInputElement>('#sl-completeness')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      const lbl = host.querySelector<HTMLElement>('[data-completeness-val]');
      if (lbl) lbl.textContent = `${val}%`;
      store.update({ minCompletenessPct: val }, { syncUrl: false });
    });

    host.querySelector<HTMLSelectElement>('#sel-scope')?.addEventListener('change', (e) => {
      store.update({ scope: (e.target as HTMLSelectElement).value as HierarchyScope });
    });

    host.querySelectorAll<HTMLButtonElement>('[data-cc]').forEach((b) => {
      b.onclick = () => {
        const cc = b.dataset.cc!;
        const next = store.state.countries.includes(cc)
          ? store.state.countries.filter((c) => c !== cc)
          : [...store.state.countries, cc];
        store.update({ countries: next });
      };
    });

    host.querySelector<HTMLInputElement>('#sl-min-surf')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      const lbl = host.querySelector<HTMLElement>('[data-min-surf-val]');
      if (lbl) lbl.textContent = fmtAreaHa(val, store.state.units, store.state.lang);
      store.update({ minSurfaceHa: val }, { syncUrl: false });
    });
    host.querySelector<HTMLInputElement>('#sl-min-p50')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      const lbl = host.querySelector<HTMLElement>('[data-min-p50-val]');
      if (lbl) lbl.textContent = fmtElevM(val, store.state.units, store.state.lang);
      store.update({ minElevP50: val }, { syncUrl: false });
    });
    host.querySelector<HTMLInputElement>('#cb-only-snow')?.addEventListener('change', (e) => {
      store.update({ onlyWithSnow: (e.target as HTMLInputElement).checked });
    });
    host.querySelector<HTMLInputElement>('#cb-only-3d')?.addEventListener('change', (e) => {
      store.update({ onlyWith3D: (e.target as HTMLInputElement).checked });
    });
    host.querySelector('#btn-reset-filters')?.addEventListener('click', () => {
      store.update({
        scope: 'linked_and_standalone',
        countries: [],
        searchFilter: '',
        minSurfaceHa: 0,
        minElevP50: 0,
        onlyWith3D: false,
        onlyWithSnow: false,
      });
    });
  }

  private syncSidebarSliderReadouts(): void {
    const s = store.state;
    const host = this.root.querySelector<HTMLElement>('#bible-sidebar');
    if (!host) return;
    const compInp = host.querySelector<HTMLInputElement>('#sl-completeness');
    if (compInp && document.activeElement !== compInp) compInp.value = String(s.minCompletenessPct);
    const compLbl = host.querySelector<HTMLElement>('[data-completeness-val]');
    if (compLbl) compLbl.textContent = `${s.minCompletenessPct}%`;

    const surfInp = host.querySelector<HTMLInputElement>('#sl-min-surf');
    if (surfInp && document.activeElement !== surfInp) surfInp.value = String(s.minSurfaceHa);
    const surfLbl = host.querySelector<HTMLElement>('[data-min-surf-val]');
    if (surfLbl) surfLbl.textContent = fmtAreaHa(s.minSurfaceHa, s.units, s.lang);

    const p50Inp = host.querySelector<HTMLInputElement>('#sl-min-p50');
    if (p50Inp && document.activeElement !== p50Inp) p50Inp.value = String(s.minElevP50);
    const p50Lbl = host.querySelector<HTMLElement>('[data-min-p50-val]');
    if (p50Lbl) p50Lbl.textContent = fmtElevM(s.minElevP50, s.units, s.lang);
  }

  private renderToolbar(shown: number, total: number): void {
    const s = store.state;
    const isFr = s.lang === 'fr';
    const isStatic = s.health.mode === 'static' || !s.health.on_demand_3d;
    const ready3d = s.catalog.filter((e) => e.has_3d_pack).length;
    const bar = this.root.querySelector<HTMLElement>('#bible-toolbar')!;
    const existingInput = bar.querySelector<HTMLInputElement>('#bible-q');
    const hadFocus = existingInput && document.activeElement === existingInput;

    if (!existingInput) {
      bar.innerHTML = `
        <div class="toolbar-left">
          <strong class="tabular" id="bible-count"></strong>
          <span class="badge-mode" id="bible-mode-badge"></span>
          <button type="button" class="pill-toggle bible-3d-pill hidden" id="btn-bible-3d-only"></button>
        </div>
        <div class="toolbar-right">
          <input id="bible-q" class="inline-search" type="text" value="${escHtml(s.searchFilter)}" />
          <button type="button" class="btn-secondary btn-sm" id="btn-export-csv"></button>
        </div>
      `;
      bar.querySelector<HTMLInputElement>('#bible-q')?.addEventListener('input', (e) => {
        store.update(
          { searchFilter: (e.target as HTMLInputElement).value },
          { syncUrl: false },
        );
      });
      bar.querySelector('#btn-export-csv')?.addEventListener('click', () => this.exportCsv());
      bar.querySelector('#btn-bible-3d-only')?.addEventListener('click', () => {
        store.update({ onlyWith3D: !store.state.onlyWith3D });
      });
    }

    const inputEl = bar.querySelector<HTMLInputElement>('#bible-q');
    if (inputEl) {
      inputEl.placeholder = isFr
        ? 'Filtrer par nom, massif, pays…'
        : 'Filter by name, region, country…';
      if (inputEl.value !== s.searchFilter && document.activeElement !== inputEl) {
        inputEl.value = s.searchFilter;
      }
    }

    const exportBtn = bar.querySelector<HTMLButtonElement>('#btn-export-csv');
    if (exportBtn) {
      exportBtn.textContent = `⬇ ${t(s.lang, 'bible_export_csv')}`;
    }

    const countEl = bar.querySelector<HTMLElement>('#bible-count');
    if (countEl) {
      countEl.textContent = isFr
        ? `${shown.toLocaleString('fr-FR')} domaines classés (sur ${total.toLocaleString('fr-FR')})`
        : `${shown.toLocaleString('en-US')} ranked domains (of ${total.toLocaleString('en-US')})`;
    }

    const modeEl = bar.querySelector<HTMLElement>('#bible-mode-badge');
    if (modeEl) {
      if (!isStatic) {
        modeEl.textContent = t(s.lang, 'mode_local');
      } else {
        modeEl.textContent = isFr
          ? `Atlas Web · ${ready3d} maquettes 3D prêtes`
          : `Web Atlas · ${ready3d} 3D dioramas ready`;
      }
    }

    const pill3d = bar.querySelector<HTMLButtonElement>('#btn-bible-3d-only');
    if (pill3d) {
      pill3d.classList.toggle('hidden', !isStatic);
      pill3d.classList.toggle('active', s.onlyWith3D);
      pill3d.setAttribute('aria-pressed', String(s.onlyWith3D));
      pill3d.textContent = `${s.onlyWith3D ? '✓ ' : ''}🏔 ${
        isFr ? `3D prêts (${ready3d})` : `3D ready (${ready3d})`
      }`;
      pill3d.title = isFr
        ? 'Filtrer uniquement les domaines avec maquette 3D pré-exportée'
        : 'Show only domains with a preloaded 3D diorama';
    }

    if (hadFocus) bar.querySelector<HTMLInputElement>('#bible-q')?.focus();
  }

  private renderInspirationsStrip(): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const host = this.root.querySelector<HTMLElement>('#bible-insp-strip');
    if (!host) return;

    const iconByCat = new Map(INSPIRATION_CATEGORIES.map((c) => [c.id, c.icon]));
    const featured = FEATURED_INSP_IDS.map((id) =>
      PRESET_DUELS.find((d) => d.id === id),
    ).filter((d): d is NonNullable<typeof d> => Boolean(d));

    host.innerHTML = `
      <span class="insp-strip-label">✨ ${escHtml(t(s.lang, 'insp_quick_label'))}</span>
      <div class="insp-strip-scroll" id="bible-insp-scroll">
        ${featured
          .map((d) => {
            const title = fr ? d.titleFr : d.titleEn;
            const sub = fr ? d.subtitleFr : d.subtitleEn;
            const ico = iconByCat.get(d.category) ?? '🏔';
            return `
              <button
                type="button"
                class="insp-quick-pill"
                data-quick-insp="${escHtml(d.id)}"
                title="${escHtml(sub)}"
              >${ico} ${escHtml(title)}</button>
            `;
          })
          .join('')}
      </div>
      <div class="insp-strip-actions">
        <button type="button" class="insp-strip-all" id="bible-open-insp">
          ✨ ${escHtml(t(s.lang, 'insp_btn'))} <span class="insp-strip-count">${PRESET_DUELS.length}</span>
        </button>
        <button
          type="button"
          class="insp-strip-surprise"
          id="bible-surprise-insp"
          title="${escHtml(t(s.lang, 'insp_surprise_tip'))}"
        >🎲 ${escHtml(t(s.lang, 'insp_surprise'))}</button>
      </div>
    `;

    const scrollRow = host.querySelector<HTMLElement>('#bible-insp-scroll');
    scrollRow?.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && scrollRow.scrollWidth > scrollRow.clientWidth) {
          e.preventDefault();
          scrollRow.scrollLeft += e.deltaY;
        }
      },
      { passive: false },
    );

    host.querySelectorAll<HTMLButtonElement>('[data-quick-insp]').forEach((btn) => {
      btn.onclick = () => {
        const d = PRESET_DUELS.find((x) => x.id === btn.dataset.quickInsp);
        if (!d) return;
        const opts =
          d.climateMode || d.liveDate
            ? { climateMode: d.climateMode, liveDate: d.liveDate }
            : undefined;
        store.openCompare3D(d.slugs, opts);
      };
    });

    host.querySelector<HTMLButtonElement>('#bible-open-insp')?.addEventListener('click', () => {
      store.openInspirations();
    });

    host
      .querySelector<HTMLButtonElement>('#bible-surprise-insp')
      ?.addEventListener('click', () => {
        const pick = pickSurpriseComparison(store.state.compareSlugs);
        const opts =
          pick.climateMode || pick.liveDate
            ? { climateMode: pick.climateMode, liveDate: pick.liveDate }
            : undefined;
        store.openCompare3D(pick.slugs, opts);
      });
  }

  private renderTableHead(): void {
    const s = store.state;
    const head = this.root.querySelector<HTMLElement>('#bible-table-head')!;
    const arrow = (col: SortCol) =>
      this.sortCol === col ? (this.sortAsc ? ' ▲' : ' ▼') : '';
    const hi = (std: string) => (s.sizeStandard === std ? 'col-highlight' : '');

    head.innerHTML = `
      <div class="bt-row bt-head-row">
        <div class="bt-c-rank">#</div>
        <button type="button" class="bt-c-score bt-sort" data-sort="score">Score${arrow('score')}</button>
        <button type="button" class="bt-c-name bt-sort" data-sort="name">${s.lang === 'fr' ? 'Domaine' : 'Domain'}${arrow('name')}</button>
        <button type="button" class="bt-c-num bt-sort ${hi('surf_groomed')}" data-sort="surf_groomed">${
          s.lang === 'fr' ? 'Surf. Damée' : 'Groomed'
        }${arrow('surf_groomed')}</button>
        <button type="button" class="bt-c-num bt-sort ${hi('surf_active')}" data-sort="surf_active">${
          s.lang === 'fr' ? 'Terrain Actif' : 'Active'
        }${arrow('surf_active')}</button>
        <button type="button" class="bt-c-num bt-sort ${hi('lin_effective')}" data-sort="lin_effective">${
          s.lang === 'fr'
            ? s.units === 'imperial'
              ? 'Mi Utiles 3D'
              : 'Km Utiles 3D'
            : s.units === 'imperial'
              ? 'Eff. 3D mi'
              : 'Eff. 3D km'
        }${arrow('lin_effective')}</button>
        <button type="button" class="bt-c-num bt-sort" data-sort="drop">${
          s.lang === 'fr' ? 'Déniv. DAG' : 'Cont. Drop'
        }${arrow('drop')}</button>
        <button type="button" class="bt-c-num bt-sort" data-sort="p50">${
          s.lang === 'fr' ? 'Alt. P50' : 'Elev. P50'
        }${arrow('p50')}</button>
        <button type="button" class="bt-c-num bt-sort" data-sort="slope">${
          s.lang === 'fr' ? 'Pente P90' : 'Slope P90'
        }${arrow('slope')}</button>
        <button type="button" class="bt-c-num bt-sort" data-sort="snow">${
          s.lang === 'fr' ? 'Neige ERA5' : 'ERA5 Snow'
        }${arrow('snow')}</button>
        <div class="bt-c-act">${s.lang === 'fr' ? 'Actions' : 'Actions'}</div>
      </div>
    `;

    head.querySelectorAll<HTMLButtonElement>('[data-sort]').forEach((b) => {
      b.onclick = () => {
        const col = b.dataset.sort as SortCol;
        if (this.sortCol === col) this.sortAsc = !this.sortAsc;
        else {
          this.sortCol = col;
          this.sortAsc = col === 'name';
        }
        this.recomputeAndPaint(false);
      };
    });
  }

  private paintVisibleRows(): void {
    if (!this.scrollEl || !this.rowsHost) return;
    const s = store.state;
    const rows = this.currentRows;

    if (!s.catalogLoaded) {
      this.rowsHost.style.transform = 'translateY(0)';
      this.rowsHost.innerHTML = `<div class="empty-state">${
        s.lang === 'fr' ? 'Chargement du catalogue mondial Snowline…' : 'Loading global Snowline catalog…'
      }</div>`;
      return;
    }
    if (rows.length === 0) {
      this.rowsHost.style.transform = 'translateY(0)';
      this.rowsHost.innerHTML = `
        <div class="empty-state">
          <p>${t(s.lang, 'bible_empty')}</p>
          <button class="btn-secondary" id="empty-reset">↺ ${t(s.lang, 'bible_reset_filters')}</button>
        </div>`;
      this.rowsHost.querySelector('#empty-reset')?.addEventListener('click', () => {
        store.update({
          scope: 'linked_and_standalone',
          countries: [],
          searchFilter: '',
          minSurfaceHa: 0,
          minElevP50: 0,
          onlyWith3D: false,
          onlyWithSnow: false,
        });
      });
      return;
    }

    const scrollTop = this.scrollEl.scrollTop;
    const viewH = this.scrollEl.clientHeight || 640;
    const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 6);
    const endIdx = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_HEIGHT) + 6);

    this.rowsHost.style.transform = `translateY(${startIdx * ROW_HEIGHT}px)`;
    const hi = (std: string) => (s.sizeStandard === std ? 'col-highlight' : '');

    const isFr = s.lang === 'fr';
    const light = s.theme === 'topo_light';
    const txtCol = slotTextColor(light);
    const isStatic = s.health.mode === 'static' || !s.health.on_demand_3d;
    const isFull = s.compareSlugs.length >= MAX_COMPARE_SLOTS;

    const html: string[] = [];
    for (let i = startIdx; i < endIdx; i++) {
      const r = rows[i];
      const e = r.entry;
      const slotIdx = s.compareSlugs.indexOf(e.slug);
      const isPinned = slotIdx >= 0;
      const atCapacity = !isPinned && isFull;
      const col = isPinned ? slotColor(slotIdx, light) : '';
      const flags = e.countries.map(countryFlag).join(' ');
      const kindKey = `kind_${e.kind}` as const;
      const has3D = e.has_3d_pack || !isStatic;

      // Top 3 contribution segments
      const contribSegs = Object.entries(r.contributions)
        .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
        .slice(0, 3)
        .map(([cid, pts]) => {
          const meta = PRIMARY_SLIDER_CRITERIA.find((c) => c.id === cid);
          return `<span style="width:${Math.max(4, pts ?? 0)}%;background:${meta?.color ?? '#38bdf8'}"></span>`;
        })
        .join('');

      const dayUnit = isFr ? 'j' : 'd';
      const era5Tooltip = isFr
        ? `Brut ERA5 : ${Math.round(e.snow_days_30cm_raw ?? 0)} j · Grille ${fmtElevM(e.era5_grid_elevation_m, s.units, s.lang)}`
        : `Raw ERA5: ${Math.round(e.snow_days_30cm_raw ?? 0)} d · Grid ${fmtElevM(e.era5_grid_elevation_m, s.units, s.lang)}`;
      const snowDisplay =
        e.snow_days_30cm_adjusted !== null
          ? `<span title="${escHtml(era5Tooltip)}">${Math.round(e.snow_days_30cm_adjusted)} ${dayUnit} <em class="est-tag">Est.</em></span>`
          : `<span class="na-val" title="${escHtml(t(s.lang, 'na_tooltip'))}">—</span>`;

      const completenessTitle = isFr
        ? `Complétude données : ${Math.round(r.dataCompletenessPct)}%`
        : `Data completeness: ${Math.round(r.dataCompletenessPct)}%`;
      const runsUnit = isFr ? 'pistes' : 'runs';
      const above2000Label = s.units === 'imperial' ? '&gt;6,562 ft' : '&gt;2000m';
      const pinTitle = isPinned
        ? isFr
          ? `Retirer ${e.name} de la comparaison`
          : `Remove ${e.name} from comparison`
        : atCapacity
          ? isFr
            ? `Limite atteinte (${MAX_COMPARE_SLOTS}/${MAX_COMPARE_SLOTS}) — retirez un domaine pour en ajouter un autre`
            : `Comparison full (${MAX_COMPARE_SLOTS}/${MAX_COMPARE_SLOTS}) — remove a domain before adding another`
          : isFr
            ? `Ajouter ${e.name} à la comparaison`
            : `Add ${e.name} to comparison`;
      const pinStyle = isPinned
        ? `background:${col};border-color:${col};color:${txtCol}`
        : atCapacity
          ? 'opacity:0.45;cursor:not-allowed'
          : '';
      const title3D = has3D
        ? isFr
          ? `Ouvrir ${e.name} en Solo 3D`
          : `Open ${e.name} in Solo 3D`
        : isFr
          ? `Fiche ${e.name} (maquette 3D non pré-exportée en mode web statique)`
          : `${e.name} profile (3D diorama not preloaded in static web mode)`;

      html.push(`
        <div class="bt-row ${isPinned ? 'row-pinned' : ''}" data-slug="${e.slug}" style="height:${ROW_HEIGHT}px;cursor:pointer">
          <div class="bt-c-rank tabular">${r.rank}</div>
          <div class="bt-c-score tabular">
            <div class="score-num">${r.score.toFixed(1)}</div>
            <div class="score-bar" title="${escHtml(completenessTitle)}">${contribSegs}</div>
          </div>
          <div class="bt-c-name" style="min-width:0">
            <span class="domain-name" style="display:block;font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${escHtml(e.name)}">${escHtml(e.name)}</span>
            <div class="domain-sub">
              <span>${flags}</span>
              <span class="kind-chip kind-${e.kind}">${t(s.lang, kindKey)}</span>
              ${isStatic && e.has_3d_pack ? '<span class="chip-3d">3D</span>' : ''}
              ${e.region_names[0] ? `<span class="muted">${escHtml(e.region_names[0])}</span>` : ''}
            </div>
          </div>
          <div class="bt-c-num tabular ${hi('surf_groomed')}">
            <strong>${fmtAreaHa(e.groomed_surface_3d_ha, s.units, s.lang)}</strong>
          </div>
          <div class="bt-c-num tabular ${hi('surf_active')}">
            ${fmtAreaHa(e.active_terrain_ha, s.units, s.lang)}
          </div>
          <div class="bt-c-num tabular ${hi('lin_effective')}">
            ${fmtLengthKm(e.effective_linear_3d_km, s.units, s.lang)}
            <span class="sub-num">${e.downhill_run_count} ${runsUnit}</span>
          </div>
          <div class="bt-c-num tabular">
            <strong>${fmtElevM(e.continuous_vertical_drop_m, s.units, s.lang)}</strong>
            <span class="sub-num">${fmtElevM(e.elevation_min_m, s.units, s.lang)}–${fmtElevM(e.elevation_max_m, s.units, s.lang)}</span>
          </div>
          <div class="bt-c-num tabular">
            ${fmtElevM(e.elevation_p50_m, s.units, s.lang)}
            <span class="sub-num">${fmtPct(e.pct_above_2000m, s.lang)} ${above2000Label}</span>
          </div>
          <div class="bt-c-num tabular">${fmtSlopeDeg(e.slope_p90_deg, s.lang)}</div>
          <div class="bt-c-num tabular">${snowDisplay}</div>
          <div class="bt-c-act">
            <button type="button" class="act-btn act-pin ${isPinned ? 'pinned' : ''} ${atCapacity ? 'is-full' : ''}" style="${pinStyle}" data-pin="${e.slug}" aria-pressed="${isPinned}" aria-disabled="${atCapacity}" title="${escHtml(pinTitle)}">
              ${isPinned ? `✓ ${slotLabel(slotIdx)}` : atCapacity ? `${MAX_COMPARE_SLOTS}/${MAX_COMPARE_SLOTS}` : '+'}
            </button>
            <button type="button" class="act-btn act-3d ${has3D ? 'act-3d-ready' : 'act-3d-unavailable act-3d-dim no-3d'}" data-3d="${e.slug}" title="${escHtml(title3D)}">3D</button>
          </div>
        </div>
      `);
    }

    this.rowsHost.innerHTML = html.join('');

    this.rowsHost.querySelectorAll<HTMLDivElement>('.bt-row[data-slug]').forEach((row) => {
      row.onclick = (ev) => {
        const target = ev.target as HTMLElement;
        const btn3d = target.closest<HTMLButtonElement>('[data-3d]');
        if (btn3d) {
          ev.stopPropagation();
          store.navigate('explore', btn3d.dataset['3d']!);
          return;
        }
        const btnPin = target.closest<HTMLButtonElement>('[data-pin]');
        if (btnPin) {
          ev.stopPropagation();
          store.toggleCompareSlug(btnPin.dataset.pin!);
          return;
        }
        if (window.getSelection()?.toString()) return;
        // Clicking anywhere on the row safely toggles comparison — never accidentally yanks to /explore
        store.toggleCompareSlug(row.dataset.slug!);
      };
    });
  }

  private exportCsv(): void {
    const header = [
      'rank',
      'score',
      'completeness_pct',
      'slug',
      'name',
      'kind',
      'countries',
      'groomed_surface_3d_ha',
      'active_terrain_ha',
      'effective_linear_3d_km',
      'continuous_vertical_drop_m',
      'elevation_p50_m',
      'slope_p90_deg',
      'snow_days_30cm_adjusted',
    ];
    const lines = [
      '# Snowline Export — Standards: Snowline-Surf v1 & Snowline-Lin v1 | Attribution: OSM (ODbL), OpenSkiData, Open-Meteo ERA5-Land',
      header.join(','),
      ...this.currentRows.map((r) => {
        const e = r.entry;
        const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
        return [
          r.rank,
          r.score.toFixed(2),
          r.dataCompletenessPct.toFixed(0),
          esc(e.slug),
          esc(e.name),
          e.kind,
          esc(e.countries.join(';')),
          e.groomed_surface_3d_ha.toFixed(1),
          e.active_terrain_ha.toFixed(1),
          e.effective_linear_3d_km.toFixed(1),
          e.continuous_vertical_drop_m.toFixed(0),
          e.elevation_p50_m.toFixed(0),
          e.slope_p90_deg.toFixed(1),
          e.snow_days_30cm_adjusted !== null ? e.snow_days_30cm_adjusted.toFixed(0) : '',
        ].join(',');
      }),
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `snowline-bible-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  dispose(): void {
    this.unsub?.();
  }
}
