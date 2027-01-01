// Curated Comparisons & Inspirations Modal (`REQ-INSP-02`, SDD v1.6.2).
// Accessible at any time from Bible, Compare 3D, and Versus without clearing active selections.

import { t } from '../i18n';
import {
  INSPIRATION_CATEGORIES,
  PRESET_DUELS,
  pickSurpriseComparison,
  type CuratedComparison,
  type InspirationCategory,
} from '../presets';
import { store } from '../state';

type CategoryFilter = 'all' | InspirationCategory;

interface ModalSession {
  activeCategory: CategoryFilter;
  hostEl: HTMLElement | null;
  keyListenerAttached: boolean;
}

const session: ModalSession = {
  activeCategory: 'all',
  hostEl: null,
  keyListenerAttached: false,
};

function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function launchPreset3D(preset: CuratedComparison): void {
  const opts =
    preset.climateMode || preset.liveDate
      ? { climateMode: preset.climateMode, liveDate: preset.liveDate }
      : undefined;
  store.openCompare3D(preset.slugs, opts);
}

function onModalKeyDown(e: KeyboardEvent): void {
  if (!store.state.inspirationsOpen) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    store.closeInspirations();
  }
}

function attachKeyListener(): void {
  if (session.keyListenerAttached) return;
  document.addEventListener('keydown', onModalKeyDown);
  session.keyListenerAttached = true;
}

function detachKeyListener(): void {
  if (!session.keyListenerAttached) return;
  document.removeEventListener('keydown', onModalKeyDown);
  session.keyListenerAttached = false;
}

function renderCardHtml(preset: CuratedComparison, fr: boolean, lang: 'fr' | 'en'): string {
  const title = fr ? preset.titleFr : preset.titleEn;
  const sub = fr ? preset.subtitleFr : preset.subtitleEn;
  const badge = fr ? preset.badgeFr : preset.badgeEn;
  const vsAria = `${t(lang, 'insp_open_versus')}: ${title}`;

  return `
    <div class="insp-card" data-insp-card="${escHtml(preset.id)}">
      <button
        type="button"
        class="insp-card-launch"
        data-insp-launch="${escHtml(preset.id)}"
        title="${escHtml(`${t(lang, 'insp_open_3d')} — ${title}`)}"
      >
        <div class="insp-card-meta">
          <span class="insp-badge insp-badge-${preset.category}">${escHtml(badge)}</span>
          <span class="insp-count tabular">${preset.slugs.length} ${escHtml(t(lang, 'insp_resorts_count'))}</span>
        </div>
        <strong class="insp-card-title">${escHtml(title)}</strong>
        <span class="insp-card-sub">${escHtml(sub)}</span>
      </button>
      <button
        type="button"
        class="insp-vs-btn"
        data-insp-vs="${escHtml(preset.id)}"
        title="${escHtml(t(lang, 'insp_open_versus'))}"
        aria-label="${escHtml(vsAria)}"
      >📊</button>
    </div>
  `;
}

export function renderInspirationsModal(container: HTMLElement): void {
  session.hostEl = container;
  const s = store.state;

  if (!s.inspirationsOpen) {
    detachKeyListener();
    if (container.innerHTML !== '') {
      container.innerHTML = '';
    }
    return;
  }

  attachKeyListener();

  const lang = s.lang;
  const fr = lang === 'fr';
  const filtered =
    session.activeCategory === 'all'
      ? PRESET_DUELS
      : PRESET_DUELS.filter((d) => d.category === session.activeCategory);

  const countByCat = new Map<InspirationCategory, number>();
  for (const d of PRESET_DUELS) {
    countByCat.set(d.category, (countByCat.get(d.category) ?? 0) + 1);
  }

  container.innerHTML = `
    <div class="modal-backdrop insp-backdrop" id="insp-backdrop">
      <div
        class="insp-modal"
        role="dialog"
        aria-modal="true"
        aria-label="${escHtml(t(lang, 'insp_title'))}"
      >
        <div class="insp-modal-head">
          <div class="insp-head-copy">
            <h3>✨ ${escHtml(t(lang, 'insp_title'))}</h3>
            <p class="insp-modal-sub">${escHtml(t(lang, 'insp_subtitle'))}</p>
          </div>
          <div class="insp-head-actions">
            <button
              type="button"
              class="btn-secondary btn-sm insp-surprise-btn"
              id="insp-surprise-btn"
              title="${escHtml(t(lang, 'insp_surprise_tip'))}"
            >🎲 ${escHtml(t(lang, 'insp_surprise'))}</button>
            <button
              type="button"
              class="insp-close-btn"
              id="insp-close-btn"
              title="${escHtml(t(lang, 'close'))}"
              aria-label="${escHtml(t(lang, 'close'))}"
            >×</button>
          </div>
        </div>

        <div class="insp-cat-bar" role="tablist" aria-label="${escHtml(t(lang, 'insp_title'))}">
          <button
            type="button"
            class="insp-cat-tab ${session.activeCategory === 'all' ? 'active' : ''}"
            role="tab"
            aria-selected="${session.activeCategory === 'all'}"
            data-insp-cat="all"
          >${escHtml(t(lang, 'insp_all'))} <span class="insp-cat-n">${PRESET_DUELS.length}</span></button>
          ${INSPIRATION_CATEGORIES.map((cat) => {
            const isActive = session.activeCategory === cat.id;
            const n = countByCat.get(cat.id) ?? 0;
            return `
              <button
                type="button"
                class="insp-cat-tab ${isActive ? 'active' : ''}"
                role="tab"
                aria-selected="${isActive}"
                data-insp-cat="${cat.id}"
              >${cat.icon} ${escHtml(fr ? cat.labelFr : cat.labelEn)} <span class="insp-cat-n">${n}</span></button>
            `;
          }).join('')}
        </div>

        <div class="insp-cards-scroll">
          <div class="insp-cards-grid">
            ${filtered.map((d) => renderCardHtml(d, fr, lang)).join('')}
          </div>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#insp-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'insp-backdrop') {
      store.closeInspirations();
    }
  });

  container.querySelector<HTMLButtonElement>('#insp-close-btn')?.addEventListener('click', () => {
    store.closeInspirations();
  });

  container
    .querySelector<HTMLButtonElement>('#insp-surprise-btn')
    ?.addEventListener('click', () => {
      const pick = pickSurpriseComparison(store.state.compareSlugs);
      launchPreset3D(pick);
    });

  container.querySelectorAll<HTMLButtonElement>('[data-insp-cat]').forEach((btn) => {
    btn.onclick = () => {
      const next = btn.dataset.inspCat as CategoryFilter;
      if (next !== session.activeCategory) {
        session.activeCategory = next;
        renderInspirationsModal(container);
      }
    };
  });

  container.querySelectorAll<HTMLButtonElement>('[data-insp-launch]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.getAttribute('data-insp-launch');
      const found = PRESET_DUELS.find((d) => d.id === id);
      if (found) launchPreset3D(found);
    };
  });

  container.querySelectorAll<HTMLButtonElement>('[data-insp-vs]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const found = PRESET_DUELS.find((d) => d.id === btn.dataset.inspVs);
      if (found) {
        store.setCompareSlugs(found.slugs);
        store.closeInspirations();
        store.navigate('versus');
      }
    };
  });
}
