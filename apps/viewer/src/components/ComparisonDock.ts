// Persistent Bottom Comparison Dock (`REQ-UX-03`, up to 4 color-coded slots A/B/C/D).

import { t } from '../i18n';
import { store } from '../state';
import { SLOT_COLORS, SLOT_LABELS } from '../units';

export function renderComparisonDock(container: HTMLElement): void {
  const s = store.state;
  const slugs = s.compareSlugs;

  if (slugs.length === 0) {
    container.innerHTML = '';
    return;
  }

  container.innerHTML = `
    <div class="compare-dock">
      <div class="dock-left">
        <span class="dock-title">${t(s.lang, 'dock_title')} (${slugs.length}/4)</span>
        <div class="dock-slots">
          ${slugs
            .map((slug, i) => {
              const entry = s.catalogBySlug.get(slug);
              const name = entry?.name ?? slug;
              const col = SLOT_COLORS[i];
              return `
                <div class="dock-pill" style="--slot-color: ${col}">
                  <span class="slot-dot" style="background: ${col}">${SLOT_LABELS[i]}</span>
                  <button class="dock-pill-name" data-explore="${slug}">${name}</button>
                  ${i > 0 ? `<button class="dock-move" data-move="${slug}" data-dir="-1" title="←">‹</button>` : ''}
                  ${i < slugs.length - 1 ? `<button class="dock-move" data-move="${slug}" data-dir="1" title="→">›</button>` : ''}
                  <button class="dock-remove" data-remove="${slug}" title="Retirer">×</button>
                </div>
              `;
            })
            .join('')}
          ${
            slugs.length < 4
              ? `<button class="dock-add-btn" id="dock-add">${t(s.lang, 'dock_add')}</button>`
              : ''
          }
        </div>
      </div>
      <div class="dock-actions">
        <button class="btn-ghost btn-sm" id="dock-clear">${t(s.lang, 'dock_clear')}</button>
        <button class="btn-secondary btn-sm" id="dock-versus" ${slugs.length < 2 ? 'disabled' : ''}>
          📊 ${t(s.lang, 'dock_versus')}
        </button>
        <button class="btn-primary btn-sm" id="dock-3d">
          🏔 ${t(s.lang, 'dock_compare3d')}
        </button>
      </div>
    </div>
  `;

  container.querySelectorAll<HTMLButtonElement>('[data-explore]').forEach((b) => {
    b.onclick = () => store.navigate('explore', b.dataset.explore!);
  });
  container.querySelectorAll<HTMLButtonElement>('[data-move]').forEach((b) => {
    b.onclick = () =>
      store.moveCompareSlug(b.dataset.move!, Number(b.dataset.dir) as -1 | 1);
  });
  container.querySelectorAll<HTMLButtonElement>('[data-remove]').forEach((b) => {
    b.onclick = () => store.toggleCompareSlug(b.dataset.remove!);
  });
  container.querySelector('#dock-add')?.addEventListener('click', () => {
    store.update({ commandPaletteOpen: true }, { syncUrl: false });
  });
  container.querySelector('#dock-clear')?.addEventListener('click', () => {
    store.setCompareSlugs([]);
  });
  container.querySelector('#dock-versus')?.addEventListener('click', () => {
    store.navigate('versus');
  });
  container.querySelector('#dock-3d')?.addEventListener('click', () => {
    store.openCompare3D();
  });
}
