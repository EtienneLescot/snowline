// Instant Client-Side Command Palette (`Ctrl+K` / `/`, `REQ-UX-03`).
// Supports two explicit modes:
// - `'add'`: clicking anywhere on a row (or pressing Enter) toggles/adds the domain
//   to the comparison dock and keeps the palette open for multi-resort selection,
//   with a distinct `↗ 3D` button for jumping to Solo Explore.
// - `'search'`: clicking a row navigates to `/explore/:slug`, with an unmistakable
//   `+ Comparer` / `✓` pill for pinning without navigating.

import { countryFlag, t } from '../i18n';
import { MAX_COMPARE_SLOTS, store, type CommandPaletteMode } from '../state';
import type { CatalogEntry } from '../types';
import { fmtAreaHa, fmtElevM, fmtLengthKm, slotColor, slotLabel, slotTextColor } from '../units';

interface PaletteSession {
  mounted: boolean;
  query: string;
  selectedIdx: number;
  only3DReady: boolean;
  matches: CatalogEntry[];
}

const session: PaletteSession = {
  mounted: false,
  query: '',
  selectedIdx: 0,
  only3DReady: false,
  matches: [],
};

function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function computeMatches(qRaw: string): CatalogEntry[] {
  const s = store.state;
  const isStatic = !s.health.on_demand_3d;
  const boost3D = isStatic && (s.commandPaletteMode === 'add' || s.route === 'compare-3d');
  const pool =
    isStatic && session.only3DReady ? s.catalog.filter((e) => e.has_3d_pack) : s.catalog;

  const q = qRaw.trim().toLowerCase();
  if (!q) {
    if (isStatic && session.only3DReady) {
      return [...pool]
        .sort((a, b) => b.groomed_surface_3d_ha - a.groomed_surface_3d_ha)
        .slice(0, 60);
    }
    if (boost3D) {
      return [...pool]
        .sort((a, b) => {
          const packDiff = Number(b.has_3d_pack) - Number(a.has_3d_pack);
          if (packDiff !== 0) return packDiff;
          return b.groomed_surface_3d_ha - a.groomed_surface_3d_ha;
        })
        .slice(0, 20);
    }
    return pool.slice(0, 16);
  }

  const scored: { e: CatalogEntry; rank: number }[] = [];
  for (const e of pool) {
    const nameL = e.name.toLowerCase();
    const bonus3D = boost3D && e.has_3d_pack ? 5000 : 0;
    if (nameL.startsWith(q)) {
      scored.push({ e, rank: 30000 + bonus3D + e.groomed_surface_3d_ha });
      continue;
    }
    if (nameL.includes(q) || e.slug.includes(q)) {
      scored.push({ e, rank: 20000 + bonus3D + e.groomed_surface_3d_ha });
      continue;
    }
    const meta =
      `${e.aliases.join(' ')} ${e.countries.join(' ')} ${e.region_names.join(' ')} ${e.locality ?? ''}`.toLowerCase();
    if (meta.includes(q)) {
      scored.push({ e, rank: 10000 + bonus3D + e.groomed_surface_3d_ha });
    }
  }
  scored.sort((a, b) => b.rank - a.rank);
  return scored.slice(0, 24).map((x) => x.e);
}

function paintModeBar(container: HTMLElement): void {
  const s = store.state;
  const bar = container.querySelector<HTMLElement>('#cmd-mode-bar');
  if (!bar) return;

  const isFr = s.lang === 'fr';
  const mode = s.commandPaletteMode;
  const compareCount = s.compareSlugs.length;
  const isStatic = !s.health.on_demand_3d;
  const ready3dCount = isStatic ? s.catalog.filter((e) => e.has_3d_pack).length : 0;

  bar.innerHTML = `
    <div class="cmd-mode-pills" role="tablist" aria-label="${isFr ? 'Mode de recherche' : 'Palette mode'}">
      <button type="button" class="cmd-mode-pill cmd-mode-btn ${mode === 'add' ? 'active' : ''}" role="tab" aria-selected="${mode === 'add'}" data-cmd-mode="add">
        ${
          isFr
            ? `Mode : + Ajouter à la comparaison (${compareCount}/${MAX_COMPARE_SLOTS})`
            : `Mode: + Add to comparison (${compareCount}/${MAX_COMPARE_SLOTS})`
        }
      </button>
      <button type="button" class="cmd-mode-pill cmd-mode-btn ${mode === 'search' ? 'active' : ''}" role="tab" aria-selected="${mode === 'search'}" data-cmd-mode="search">
        ${isFr ? 'Mode : Explorer une station' : 'Mode: Explore a resort'}
      </button>
    </div>
    ${
      isStatic
        ? `<button type="button" class="cmd-mode-pill pill-toggle cmd-filter-3d ${session.only3DReady ? 'active' : ''}" id="cmd-only-3d" aria-pressed="${session.only3DReady}" title="${
            isFr
              ? 'Afficher uniquement les stations avec maquette 3D pré-exportée'
              : 'Show only resorts with a preloaded 3D diorama'
          }">
            ${session.only3DReady ? '✓ ' : ''}🏔 ${
              isFr ? `3D prêts (${ready3dCount})` : `3D ready only (${ready3dCount})`
            }
          </button>`
        : ''
    }
  `;

  bar.querySelectorAll<HTMLButtonElement>('[data-cmd-mode]').forEach((btn) => {
    btn.onclick = () => {
      const next = btn.dataset.cmdMode as CommandPaletteMode;
      if (next !== store.state.commandPaletteMode) {
        session.selectedIdx = 0;
        store.update({ commandPaletteMode: next }, { syncUrl: false });
      }
      container.querySelector<HTMLInputElement>('#cmd-input')?.focus();
    };
  });

  bar.querySelector<HTMLButtonElement>('#cmd-only-3d')?.addEventListener('click', () => {
    session.only3DReady = !session.only3DReady;
    session.selectedIdx = 0;
    paintDynamicSections(container);
    container.querySelector<HTMLInputElement>('#cmd-input')?.focus();
  });
}

function paintResults(container: HTMLElement): void {
  const s = store.state;
  const resultsEl = container.querySelector<HTMLDivElement>('#cmd-results');
  if (!resultsEl) return;

  const prevScrollTop = resultsEl.scrollTop;
  const isFr = s.lang === 'fr';
  const mode = s.commandPaletteMode;
  const isStatic = !s.health.on_demand_3d;

  session.matches = computeMatches(session.query);
  if (session.selectedIdx >= session.matches.length) {
    session.selectedIdx = Math.max(0, session.matches.length - 1);
  }

  if (session.matches.length === 0) {
    if (isStatic && session.only3DReady) {
      const totalLabel = (s.catalog.length || 4173).toLocaleString(isFr ? 'fr-FR' : 'en-US');
      resultsEl.innerHTML = `
        <div class="cmd-empty">
          <div>${isFr ? 'Aucun domaine 3D prêt ne correspond.' : 'No 3D-ready domains match this search.'}</div>
          <button type="button" class="btn-secondary btn-sm" id="cmd-show-all-catalog" style="margin-top:8px">
            ${isFr ? `Chercher parmi les ${totalLabel} domaines` : `Search all ${totalLabel} domains`}
          </button>
        </div>
      `;
      resultsEl.querySelector('#cmd-show-all-catalog')?.addEventListener('click', () => {
        session.only3DReady = false;
        session.selectedIdx = 0;
        paintDynamicSections(container);
        container.querySelector<HTMLInputElement>('#cmd-input')?.focus();
      });
      return;
    }
    resultsEl.innerHTML = `<div class="cmd-empty">${t(s.lang, 'bible_empty')}</div>`;
    return;
  }

  const isFull = s.compareSlugs.length >= MAX_COMPARE_SLOTS;
  const light = s.theme === 'topo_light';
  const txtCol = slotTextColor(light);

  resultsEl.innerHTML = session.matches
    .map((e, i) => {
      const slotIdx = s.compareSlugs.indexOf(e.slug);
      const pinned = slotIdx >= 0;
      const atCapacity = !pinned && isFull;
      const col = pinned ? slotColor(slotIdx, light) : '';
      const slotLbl = pinned ? slotLabel(slotIdx) : '';
      const flags = e.countries.map(countryFlag).join(' ');
      const kindKey = `kind_${e.kind}` as const;
      const has3D = e.has_3d_pack || s.health.on_demand_3d;

      const pinText = atCapacity
        ? `${MAX_COMPARE_SLOTS}/${MAX_COMPARE_SLOTS}`
        : mode === 'add'
          ? pinned
            ? isFr
              ? `✓ Ajouté · ${slotLbl}`
              : `✓ Added · ${slotLbl}`
            : isFr
              ? '+ Ajouter'
              : '+ Add'
          : pinned
            ? `✓ ${slotLbl}`
            : isFr
              ? '+ Comparer'
              : '+ Compare';

      const pinTitle = pinned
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

      const exploreTitle = has3D
        ? isFr
          ? `Explorer ${e.name} en Solo 3D`
          : `Explore ${e.name} in Solo 3D`
        : isFr
          ? `Ouvrir la fiche ${e.name} (3D non pré-exportée en mode web)`
          : `Open ${e.name} profile (3D not preloaded in static web mode)`;

      const pinInlineStyle = pinned
        ? `background:${col};border-color:${col};color:${txtCol}`
        : atCapacity
          ? 'opacity:0.5;cursor:not-allowed'
          : '';

      return `
        <div class="cmd-row ${i === session.selectedIdx ? 'selected' : ''} ${pinned ? 'is-pinned' : ''} ${atCapacity ? 'is-capacity-full' : ''}" data-idx="${i}" data-slug="${e.slug}">
          <div class="cmd-row-main" style="min-width:0;flex:1;overflow:hidden">
            <span class="cmd-flags" style="flex-shrink:0">${flags}</span>
            <span class="cmd-name" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(e.name)}">${escHtml(e.name)}</span>
            <span class="kind-chip kind-${e.kind}" style="flex-shrink:0">${t(s.lang, kindKey)}</span>
            ${has3D ? '<span class="chip-3d" style="flex-shrink:0">3D</span>' : ''}
          </div>
          <div class="cmd-row-meta tabular" style="flex-shrink:0;white-space:nowrap">
            <span class="cmd-metric">${fmtAreaHa(e.groomed_surface_3d_ha, s.units, s.lang)}</span>
            <span class="cmd-metric">${fmtLengthKm(e.effective_linear_3d_km, s.units, s.lang)}</span>
            <span class="cmd-metric">${fmtElevM(e.elevation_max_m, s.units, s.lang)}</span>
            <div class="cmd-row-actions" style="display:inline-flex;align-items:center;gap:6px">
              <button
                type="button"
                class="cmd-pin-btn cmd-pin-pill ${pinned ? 'pinned' : ''} ${atCapacity ? 'is-full' : ''}"
                style="${pinInlineStyle}"
                data-pin="${e.slug}"
                aria-pressed="${pinned}"
                aria-disabled="${atCapacity}"
                title="${escHtml(pinTitle)}"
              >${pinText}</button>
              ${
                mode === 'add'
                  ? `<button
                      type="button"
                      class="cmd-explore-btn ${isStatic && !e.has_3d_pack ? 'is-no-3d' : ''}"
                      data-explore="${e.slug}"
                      title="${escHtml(exploreTitle)}"
                    >↗ 3D</button>`
                  : ''
              }
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  resultsEl.scrollTop = prevScrollTop;

  resultsEl.querySelectorAll<HTMLDivElement>('.cmd-row').forEach((row) => {
    row.onclick = (ev) => {
      const target = ev.target as HTMLElement;
      const curState = store.state;

      const exploreBtn = target.closest<HTMLButtonElement>('[data-explore]');
      if (exploreBtn) {
        ev.stopPropagation();
        const slug = exploreBtn.dataset.explore!;
        store.closeCommandPalette();
        store.navigate('explore', slug);
        return;
      }

      const pinBtn = target.closest<HTMLButtonElement>('[data-pin]');
      if (pinBtn) {
        ev.stopPropagation();
        store.toggleCompareSlug(pinBtn.dataset.pin!);
        return;
      }

      const idx = Number(row.dataset.idx);
      const item = session.matches[idx];
      if (!item) return;

      if (curState.commandPaletteMode === 'add') {
        // Clicking anywhere on a row in 'add' mode toggles/adds directly and stays open!
        session.selectedIdx = idx;
        store.toggleCompareSlug(item.slug);
      } else {
        store.closeCommandPalette();
        store.navigate('explore', item.slug);
      }
    };
  });
}

function paintFooterAndHeaderText(container: HTMLElement): void {
  const s = store.state;
  const isFr = s.lang === 'fr';
  const mode = s.commandPaletteMode;
  const compareCount = s.compareSlugs.length;

  const modal = container.querySelector<HTMLElement>('.cmd-modal');
  if (modal) {
    modal.setAttribute(
      'aria-label',
      mode === 'add'
        ? isFr
          ? 'Ajouter une station à la comparaison'
          : 'Add a resort to comparison'
        : isFr
          ? 'Recherche rapide de station'
          : 'Quick resort search',
    );
  }

  const input = container.querySelector<HTMLInputElement>('#cmd-input');
  if (input) {
    const countLabel = (s.catalog.length || 4173).toLocaleString(isFr ? 'fr-FR' : 'en-US');
    input.placeholder =
      mode === 'add'
        ? isFr
          ? `Ajouter à la comparaison parmi ${countLabel} domaines (nom, pays, massif)…`
          : `Add to comparison across ${countLabel} ski domains (name, country, region)…`
        : isFr
          ? `Chercher parmi ${countLabel} domaines (nom, pays, massif)…`
          : `Search across ${countLabel} ski domains (name, country, region)…`;
  }

  const clearBtn = container.querySelector<HTMLButtonElement>('#cmd-clear-input');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', session.query.length === 0);
    clearBtn.title = isFr ? 'Effacer la recherche' : 'Clear search';
    clearBtn.setAttribute('aria-label', clearBtn.title);
  }

  const footer = container.querySelector<HTMLElement>('#cmd-footer');
  if (footer) {
    const enterHint =
      mode === 'add'
        ? isFr
          ? 'Ajouter / retirer'
          : 'Add / remove'
        : isFr
          ? 'Explorer Solo 3D'
          : 'Explore Solo 3D';
    const shiftEnterHint =
      mode === 'add'
        ? isFr
          ? 'Explorer Solo 3D'
          : 'Explore Solo 3D'
        : isFr
          ? 'Épingler comparaison'
          : 'Pin to Compare';
    const enterKey = isFr ? 'Entrée' : 'Enter';

    footer.innerHTML = `
      <div class="cmd-footer-hints" style="display:flex;align-items:center;flex-wrap:wrap;gap:12px">
        <span><kbd>↑↓</kbd> ${isFr ? 'Naviguer' : 'Navigate'}</span>
        <span><kbd>${enterKey}</kbd> ${enterHint}</span>
        <span><kbd>Shift+${enterKey}</kbd> ${shiftEnterHint}</span>
      </div>
      <div class="cmd-footer-actions">
        <button type="button" class="btn-primary btn-sm cmd-done-btn" id="cmd-done-btn">
          ${
            mode === 'add'
              ? isFr
                ? `Terminer (${compareCount}/${MAX_COMPARE_SLOTS})`
                : `Done (${compareCount}/${MAX_COMPARE_SLOTS})`
              : isFr
                ? 'Fermer'
                : 'Close'
          }
        </button>
      </div>
    `;

    footer.querySelector<HTMLButtonElement>('#cmd-done-btn')?.addEventListener('click', () => {
      store.closeCommandPalette();
    });
  }
}

function paintDynamicSections(container: HTMLElement): void {
  paintModeBar(container);
  paintFooterAndHeaderText(container);
  paintResults(container);
}

export function renderCommandPalette(container: HTMLElement): void {
  const s = store.state;
  if (!s.commandPaletteOpen) {
    if (session.mounted || container.innerHTML !== '') {
      container.innerHTML = '';
    }
    session.mounted = false;
    session.query = '';
    session.selectedIdx = 0;
    session.only3DReady = false;
    session.matches = [];
    return;
  }

  const alreadyMounted = session.mounted && Boolean(container.querySelector('#cmd-input'));

  if (!alreadyMounted) {
    session.mounted = true;
    session.query = '';
    session.selectedIdx = 0;
    session.only3DReady = false;
    session.matches = [];

    container.innerHTML = `
      <div class="modal-backdrop" id="cmd-backdrop">
        <div class="cmd-modal" role="dialog" aria-modal="true">
          <div class="cmd-mode-bar" id="cmd-mode-bar"></div>
          <div class="cmd-header">
            <span class="cmd-icon" aria-hidden="true">🔍</span>
            <input id="cmd-input" type="text" autocomplete="off" />
            <button type="button" class="btn-ghost btn-xs cmd-clear-btn hidden" id="cmd-clear-input">×</button>
            <kbd>Esc</kbd>
          </div>
          <div class="cmd-results" id="cmd-results"></div>
          <div class="cmd-footer" id="cmd-footer"></div>
        </div>
      </div>
    `;

    const input = container.querySelector<HTMLInputElement>('#cmd-input')!;
    const clearBtn = container.querySelector<HTMLButtonElement>('#cmd-clear-input')!;

    input.addEventListener('input', () => {
      session.query = input.value;
      session.selectedIdx = 0;
      clearBtn.classList.toggle('hidden', session.query.length === 0);
      paintResults(container);
    });

    clearBtn.addEventListener('click', () => {
      session.query = '';
      session.selectedIdx = 0;
      input.value = '';
      clearBtn.classList.add('hidden');
      paintResults(container);
      input.focus();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        store.closeCommandPalette();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        session.selectedIdx = Math.min(session.matches.length - 1, session.selectedIdx + 1);
        paintResults(container);
        container
          .querySelector<HTMLElement>('.cmd-row.selected')
          ?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        session.selectedIdx = Math.max(0, session.selectedIdx - 1);
        paintResults(container);
        container
          .querySelector<HTMLElement>('.cmd-row.selected')
          ?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && session.matches[session.selectedIdx]) {
        e.preventDefault();
        const item = session.matches[session.selectedIdx];
        const mode = store.state.commandPaletteMode;
        if (mode === 'add') {
          if (e.shiftKey) {
            store.closeCommandPalette();
            store.navigate('explore', item.slug);
          } else {
            store.toggleCompareSlug(item.slug);
          }
        } else {
          if (e.shiftKey) {
            store.toggleCompareSlug(item.slug);
          } else {
            store.closeCommandPalette();
            store.navigate('explore', item.slug);
          }
        }
      }
    });

    container.querySelector('#cmd-backdrop')?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).id === 'cmd-backdrop') {
        store.closeCommandPalette();
      }
    });

    paintDynamicSections(container);
    input.focus();
  } else {
    // Already mounted: update dynamic mode bar, results, and footer in place without losing input text/focus!
    paintDynamicSections(container);
  }
}
