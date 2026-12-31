// Persistent Bottom Comparison Dock (`REQ-UX-03`, up to 12 color-coded slots A..L).

import { t } from '../i18n';
import { MAX_COMPARE_SLOTS, store } from '../state';
import { slotColor, slotLabel, slotTextColor } from '../units';

let dockResizeObserver: ResizeObserver | null = null;

function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderComparisonDock(container: HTMLElement): void {
  const s = store.state;
  const slugs = s.compareSlugs;

  if (dockResizeObserver) {
    dockResizeObserver.disconnect();
    dockResizeObserver = null;
  }

  if (slugs.length === 0) {
    container.innerHTML = '';
    return;
  }

  const isFr = s.lang === 'fr';
  const light = s.theme === 'topo_light';
  const txtCol = slotTextColor(light);
  const dockAria = isFr ? 'Barre de comparaison' : 'Comparison dock';
  const addTitle = isFr ? 'Ajouter un domaine à la comparaison' : 'Add a domain to comparison';
  const clearTitle = isFr ? 'Vider la sélection' : 'Clear selection';
  const versusTitle =
    slugs.length < 2
      ? isFr
        ? 'Ajoutez au moins 2 domaines pour ouvrir le Face-à-Face'
        : 'Add at least 2 domains to open Head-to-Head'
      : isFr
        ? 'Comparer dans la vue analytique Face-à-Face'
        : 'Compare in analytical Head-to-Head view';
  const compare3dTitle = isFr
    ? 'Comparer les domaines côte à côte en 3D 1:1'
    : 'Compare domains side-by-side in 1:1 3D';

  container.innerHTML = `
    <div class="compare-dock" role="region" aria-label="${dockAria}">
      <div class="dock-left">
        <span class="dock-title tabular">${t(s.lang, 'dock_title')} (${slugs.length}/${MAX_COMPARE_SLOTS})</span>
        <div class="dock-slots">
          ${slugs
            .map((slug, i) => {
              const entry = s.catalogBySlug.get(slug);
              const name = entry?.name ?? slug;
              const safeName = escHtml(name);
              const col = slotColor(i, light);
              const exploreTitle = isFr ? `Explorer ${name} en 3D` : `Explore ${name} in 3D`;
              const moveLeftTitle = isFr ? 'Déplacer à gauche' : 'Move left';
              const moveRightTitle = isFr ? 'Déplacer à droite' : 'Move right';
              const removeTitle = isFr ? `Retirer ${name}` : `Remove ${name}`;
              return `
                <div class="dock-pill" style="--slot-color: ${col}">
                  <span class="slot-dot" style="background:${col};color:${txtCol}">${slotLabel(i)}</span>
                  <button type="button" class="dock-pill-name" data-explore="${slug}" title="${escHtml(exploreTitle)}">${safeName}</button>
                  ${
                    i > 0
                      ? `<button type="button" class="dock-move" data-move="${slug}" data-dir="-1" title="${moveLeftTitle}" aria-label="${moveLeftTitle}">‹</button>`
                      : ''
                  }
                  ${
                    i < slugs.length - 1
                      ? `<button type="button" class="dock-move" data-move="${slug}" data-dir="1" title="${moveRightTitle}" aria-label="${moveRightTitle}">›</button>`
                      : ''
                  }
                  <button type="button" class="dock-remove" data-remove="${slug}" title="${escHtml(removeTitle)}" aria-label="${escHtml(removeTitle)}">×</button>
                </div>
              `;
            })
            .join('')}
          ${
            slugs.length < MAX_COMPARE_SLOTS
              ? `<button type="button" class="dock-add-btn" id="dock-add" title="${addTitle}">${t(s.lang, 'dock_add')}</button>`
              : ''
          }
        </div>
      </div>
      <div class="dock-actions">
        <button type="button" class="btn-ghost btn-sm" id="dock-clear" title="${clearTitle}">${t(s.lang, 'dock_clear')}</button>
        <button type="button" class="btn-secondary btn-sm" id="dock-versus" title="${versusTitle}" ${slugs.length < 2 ? 'disabled' : ''}>
          📊 ${t(s.lang, 'dock_versus')}
        </button>
        <button type="button" class="btn-primary btn-sm" id="dock-3d" title="${compare3dTitle}">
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
    store.openCommandPalette('add');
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

  const slotsEl = container.querySelector<HTMLElement>('.dock-slots');
  if (slotsEl) {
    const syncOverflowMask = () => {
      const maxScroll = slotsEl.scrollWidth - slotsEl.clientWidth;
      slotsEl.classList.toggle('has-overflow-left', slotsEl.scrollLeft > 2);
      slotsEl.classList.toggle(
        'has-overflow-right',
        maxScroll > 2 && slotsEl.scrollLeft < maxScroll - 2,
      );
    };

    slotsEl.addEventListener(
      'wheel',
      (ev) => {
        if (
          Math.abs(ev.deltaY) > Math.abs(ev.deltaX) &&
          slotsEl.scrollWidth > slotsEl.clientWidth
        ) {
          ev.preventDefault();
          slotsEl.scrollLeft += ev.deltaY;
        }
      },
      { passive: false },
    );
    slotsEl.addEventListener('scroll', syncOverflowMask, { passive: true });
    requestAnimationFrame(syncOverflowMask);
    if (typeof ResizeObserver !== 'undefined') {
      dockResizeObserver = new ResizeObserver(syncOverflowMask);
      dockResizeObserver.observe(slotsEl);
    }
  }
}
