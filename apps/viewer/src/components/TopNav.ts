// Persistent 52 px Global TopNav (`REQ-UX-03`).

import { t } from '../i18n';
import { store, type ScreenRoute, type SizeStandard } from '../state';
import type { UnitSystem } from '../units';

export function renderTopNav(container: HTMLElement): void {
  const s = store.state;
  const lang = s.lang;
  const compareCount = s.compareSlugs.length;

  const navItems: { route: ScreenRoute; label: string; badge?: number }[] = [
    { route: 'bible', label: t(lang, 'nav_bible') },
    { route: 'compare-3d', label: t(lang, 'nav_compare3d'), badge: compareCount || undefined },
    { route: 'explore', label: t(lang, 'nav_explore') },
    { route: 'versus', label: t(lang, 'nav_versus'), badge: compareCount >= 2 ? compareCount : undefined },
    { route: 'methodology', label: t(lang, 'nav_methodology') },
  ];

  const linEffLabel =
    s.units === 'imperial'
      ? lang === 'fr'
        ? 'Miles utiles 3D (Snowline-Lin)'
        : 'Effective 3D mi (Snowline-Lin)'
      : t(lang, 'std_lin_effective');

  const linRawLabel =
    s.units === 'imperial'
      ? lang === 'fr'
        ? 'Miles bruts 3D (OSM)'
        : 'Raw 3D mi (OSM)'
      : t(lang, 'std_lin_raw');

  container.innerHTML = `
    <header class="topnav">
      <div class="topnav-left">
        <button class="brand-btn" data-nav="bible" title="Snowline">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M2 19L9.5 6L14.5 14L17.5 9.5L22 19H2Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
            <path d="M6.8 11L9.5 12.5L12 10.5" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>
          </svg>
          <span class="brand-word">SNOWLINE</span>
        </button>
        <nav class="topnav-tabs" aria-label="${t(lang, 'nav_main_aria')}">
          ${navItems
            .map(
              (item) => `
            <button class="nav-tab ${s.route === item.route ? 'active' : ''}" data-nav="${item.route}">
              <span>${item.label}</span>
              ${item.badge ? `<span class="nav-badge">${item.badge}</span>` : ''}
            </button>`,
            )
            .join('')}
        </nav>
      </div>
      <div class="topnav-right">
        <button class="search-trigger" id="btn-open-cmd" title="Ctrl+K">
          <span>🔍 ${t(lang, 'search_placeholder')}</span>
          <kbd>Ctrl K</kbd>
        </button>
        <select class="topnav-select" id="sel-size-std" aria-label="${t(lang, 'size_std_aria')}">
          <option value="surf_groomed" ${s.sizeStandard === 'surf_groomed' ? 'selected' : ''}>${t(lang, 'std_surf_groomed')}</option>
          <option value="surf_active" ${s.sizeStandard === 'surf_active' ? 'selected' : ''}>${t(lang, 'std_surf_active')}</option>
          <option value="lin_effective" ${s.sizeStandard === 'lin_effective' ? 'selected' : ''}>${linEffLabel}</option>
          <option value="lin_raw" ${s.sizeStandard === 'lin_raw' ? 'selected' : ''}>${linRawLabel}</option>
        </select>
        <button
          type="button"
          class="pill-btn share-nav-btn ${s.sharePopoverOpen ? 'active' : ''}"
          id="btn-share"
          title="${t(lang, 'share_btn_tooltip')}"
          aria-label="${t(lang, 'share_btn')}"
          aria-expanded="${s.sharePopoverOpen}"
          aria-haspopup="dialog"
          aria-controls="share-popover"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="18" cy="5" r="3"></circle>
            <circle cx="6" cy="12" r="3"></circle>
            <circle cx="18" cy="19" r="3"></circle>
            <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
            <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
          </svg>
          <span class="share-btn-label">${t(lang, 'share_btn')}</span>
        </button>
        <button class="pill-btn" id="btn-units" title="${t(lang, 'units_tooltip')}" aria-label="${t(lang, 'units_tooltip')}">
          ${s.units === 'metric' ? 'm / ha' : s.units === 'imperial' ? 'ft / ac' : t(lang, 'unit_dual')}
        </button>
        <button class="pill-btn" id="btn-theme" title="${t(lang, s.theme === 'dark' ? 'theme_dark' : 'theme_light')}" aria-label="${t(lang, s.theme === 'dark' ? 'theme_dark' : 'theme_light')}">
          ${s.theme === 'dark' ? '☾' : '☀'}
        </button>
        <button class="pill-btn" id="btn-lang" title="${t(lang, 'lang_switch_tooltip')}" aria-label="${t(lang, 'lang_switch_tooltip')}">${lang.toUpperCase()}</button>
      </div>
    </header>
  `;

  container.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
    btn.onclick = () => {
      const r = btn.dataset.nav as ScreenRoute;
      if (r === 'explore') {
        const target = s.exploreSlug || s.compareSlugs[0] || 'les-trois-vallees-fr';
        store.navigate('explore', target);
      } else {
        store.navigate(r);
      }
    };
  });

  container.querySelector<HTMLButtonElement>('#btn-open-cmd')?.addEventListener('click', () => {
    if (store.state.sharePopoverOpen) store.closeSharePopover();
    store.update({ commandPaletteOpen: true }, { syncUrl: false });
  });

  container.querySelector<HTMLButtonElement>('#btn-share')?.addEventListener('click', (e) => {
    e.stopPropagation();
    store.toggleSharePopover();
  });

  container.querySelector<HTMLSelectElement>('#sel-size-std')?.addEventListener('change', (e) => {
    store.update({ sizeStandard: (e.target as HTMLSelectElement).value as SizeStandard });
  });

  container.querySelector<HTMLButtonElement>('#btn-units')?.addEventListener('click', () => {
    const order: UnitSystem[] = ['metric', 'imperial', 'dual'];
    const next = order[(order.indexOf(s.units) + 1) % order.length];
    store.update({ units: next });
  });

  container.querySelector<HTMLButtonElement>('#btn-theme')?.addEventListener('click', () => {
    store.update({ theme: s.theme === 'dark' ? 'topo_light' : 'dark' });
  });

  container.querySelector<HTMLButtonElement>('#btn-lang')?.addEventListener('click', () => {
    store.update({ lang: s.lang === 'fr' ? 'en' : 'fr' });
  });
}
