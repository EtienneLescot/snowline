// Instant Client-Side Command Palette (`Ctrl+K` / `/`, `REQ-UX-03`).

import { countryFlag, t } from '../i18n';
import { store } from '../state';
import type { CatalogEntry } from '../types';
import { fmtAreaHa, fmtElevM, fmtLengthKm } from '../units';

export function renderCommandPalette(container: HTMLElement): void {
  const s = store.state;
  if (!s.commandPaletteOpen) {
    container.innerHTML = '';
    return;
  }

  container.innerHTML = `
    <div class="modal-backdrop" id="cmd-backdrop">
      <div class="cmd-modal" role="dialog" aria-modal="true" aria-label="Recherche rapide">
        <div class="cmd-header">
          <span class="cmd-icon">🔍</span>
          <input id="cmd-input" type="text" autocomplete="off" placeholder="${
            s.lang === 'fr'
              ? 'Chercher parmi 4 173 domaines (nom, pays, massif)…'
              : 'Search across 4,173 ski domains (name, country, region)…'
          }" />
          <kbd>Esc</kbd>
        </div>
        <div class="cmd-results" id="cmd-results"></div>
        <div class="cmd-footer">
          <span><kbd>↑↓</kbd> ${s.lang === 'fr' ? 'Naviguer' : 'Navigate'}</span>
          <span><kbd>Entrée</kbd> ${s.lang === 'fr' ? 'Explorer Solo 3D' : 'Explore Solo 3D'}</span>
          <span><kbd>Shift+Entrée</kbd> ${s.lang === 'fr' ? 'Épingler comparaison' : 'Pin to Compare'}</span>
        </div>
      </div>
    </div>
  `;

  const input = container.querySelector<HTMLInputElement>('#cmd-input')!;
  const resultsEl = container.querySelector<HTMLDivElement>('#cmd-results')!;
  let selectedIdx = 0;
  let matches: CatalogEntry[] = [];

  const computeMatches = (qRaw: string): CatalogEntry[] => {
    const q = qRaw.trim().toLowerCase();
    if (!q) {
      return s.catalog.slice(0, 12);
    }
    const scored: { e: CatalogEntry; rank: number }[] = [];
    for (const e of s.catalog) {
      const nameL = e.name.toLowerCase();
      if (nameL.startsWith(q)) {
        scored.push({ e, rank: 3000 + e.groomed_surface_3d_ha });
        continue;
      }
      if (nameL.includes(q) || e.slug.includes(q)) {
        scored.push({ e, rank: 1500 + e.groomed_surface_3d_ha });
        continue;
      }
      const meta = `${e.aliases.join(' ')} ${e.countries.join(' ')} ${e.region_names.join(' ')} ${e.locality ?? ''}`.toLowerCase();
      if (meta.includes(q)) {
        scored.push({ e, rank: 400 + e.groomed_surface_3d_ha });
      }
    }
    scored.sort((a, b) => b.rank - a.rank);
    return scored.slice(0, 16).map((x) => x.e);
  };

  const paintResults = () => {
    matches = computeMatches(input.value);
    if (selectedIdx >= matches.length) selectedIdx = Math.max(0, matches.length - 1);
    if (matches.length === 0) {
      resultsEl.innerHTML = `<div class="cmd-empty">${t(s.lang, 'bible_empty')}</div>`;
      return;
    }
    resultsEl.innerHTML = matches
      .map((e, i) => {
        const pinned = s.compareSlugs.includes(e.slug);
        const flags = e.countries.map(countryFlag).join(' ');
        const kindKey = `kind_${e.kind}` as const;
        return `
          <div class="cmd-row ${i === selectedIdx ? 'selected' : ''}" data-idx="${i}">
            <div class="cmd-row-main">
              <span class="cmd-flags">${flags}</span>
              <span class="cmd-name">${e.name}</span>
              <span class="kind-chip kind-${e.kind}">${t(s.lang, kindKey)}</span>
              ${e.has_3d_pack || s.health.on_demand_3d ? '<span class="chip-3d">3D</span>' : ''}
            </div>
            <div class="cmd-row-meta tabular">
              <span>${fmtAreaHa(e.groomed_surface_3d_ha, s.units, s.lang)}</span>
              <span>${fmtLengthKm(e.effective_linear_3d_km, s.units, s.lang)}</span>
              <span>${fmtElevM(e.elevation_max_m, s.units, s.lang)}</span>
              <button class="cmd-pin-btn ${pinned ? 'pinned' : ''}" data-pin="${e.slug}">
                ${pinned ? '✓' : '+'}
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    resultsEl.querySelectorAll<HTMLDivElement>('.cmd-row').forEach((row) => {
      row.onclick = (ev) => {
        const target = ev.target as HTMLElement;
        const pinBtn = target.closest<HTMLButtonElement>('[data-pin]');
        if (pinBtn) {
          ev.stopPropagation();
          store.toggleCompareSlug(pinBtn.dataset.pin!);
          paintResults();
          return;
        }
        const idx = Number(row.dataset.idx);
        const item = matches[idx];
        if (item) {
          store.update({ commandPaletteOpen: false }, { syncUrl: false });
          store.navigate('explore', item.slug);
        }
      };
    });
  };

  input.addEventListener('input', () => {
    selectedIdx = 0;
    paintResults();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      store.update({ commandPaletteOpen: false }, { syncUrl: false });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIdx = Math.min(matches.length - 1, selectedIdx + 1);
      paintResults();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIdx = Math.max(0, selectedIdx - 1);
      paintResults();
    } else if (e.key === 'Enter' && matches[selectedIdx]) {
      e.preventDefault();
      const item = matches[selectedIdx];
      if (e.shiftKey) {
        store.toggleCompareSlug(item.slug);
        paintResults();
      } else {
        store.update({ commandPaletteOpen: false }, { syncUrl: false });
        store.navigate('explore', item.slug);
      }
    }
  });

  container.querySelector('#cmd-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'cmd-backdrop') {
      store.update({ commandPaletteOpen: false }, { syncUrl: false });
    }
  });

  paintResults();
  input.focus();
}
