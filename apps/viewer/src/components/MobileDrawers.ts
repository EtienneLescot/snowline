// Mobile collapsible slide-over / bottom-sheet drawer controller (`<= 900px`).
// Wired from `main.ts` without modifying any screen files.

import { store, type ScreenRoute } from '../state';

type DrawerRoute = 'bible' | 'compare-3d' | 'explore';

const MOBILE_MEDIA_QUERY = '(max-width: 900px)';

function isDrawerRoute(route: ScreenRoute): route is DrawerRoute {
  return route === 'bible' || route === 'compare-3d' || route === 'explore';
}

function getPanelSelector(route: DrawerRoute): string {
  switch (route) {
    case 'bible':
      return '#bible-sidebar';
    case 'compare-3d':
      return '#c3d-panel';
    case 'explore':
      return '#exp-inspector';
  }
}

export class MobileDrawerController {
  private shellEl: HTMLElement;
  private overlayHost: HTMLElement;
  private screenHost: HTMLElement;
  private mq: MediaQueryList;
  private isMobile: boolean;
  private openDrawer: DrawerRoute | null = null;
  private lastRoute: ScreenRoute = store.state.route;
  private lastOverlaySig = '';
  private observer: MutationObserver;
  private unsubStore: () => void;
  private resizeTimers: number[] = [];

  private onMqChangeBound = (ev: MediaQueryListEvent) => this.handleBreakpointChange(ev.matches);
  private onKeyDownBound = (ev: KeyboardEvent) => this.handleKeyDown(ev);
  private onScreenClickBound = (ev: MouseEvent) => this.handleScreenClick(ev);
  private onOrientationBound = () => this.dispatchResizeSoon();

  constructor(shellEl: HTMLElement, overlayHost: HTMLElement, screenHost: HTMLElement) {
    this.shellEl = shellEl;
    this.overlayHost = overlayHost;
    this.screenHost = screenHost;
    this.mq = window.matchMedia(MOBILE_MEDIA_QUERY);
    this.isMobile = this.mq.matches;

    if (typeof this.mq.addEventListener === 'function') {
      this.mq.addEventListener('change', this.onMqChangeBound);
    } else if (typeof this.mq.addListener === 'function') {
      this.mq.addListener(this.onMqChangeBound);
    }

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('orientationchange', this.onOrientationBound);
    this.screenHost.addEventListener('click', this.onScreenClickBound);

    this.observer = new MutationObserver(() => {
      this.ensureSheetHeader();
      this.syncProfileOffset();
    });
    this.observer.observe(this.screenHost, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });

    this.unsubStore = store.subscribe(() => this.sync());
    this.sync();
  }

  public close(triggerResize = true): void {
    if (this.openDrawer === null) return;
    this.openDrawer = null;
    this.applyShellState();
    this.renderOverlay();
    if (triggerResize) this.dispatchResizeSoon();
  }

  public open(route: DrawerRoute): void {
    if (!this.isMobile) return;
    this.openDrawer = route;
    this.ensureSheetHeader();
    this.applyShellState();
    this.renderOverlay();
    this.dispatchResizeSoon();
  }

  public toggle(route: DrawerRoute): void {
    if (this.openDrawer === route) {
      this.close();
    } else {
      this.open(route);
    }
  }

  public onRouteMounted(route: ScreenRoute): void {
    if (this.openDrawer !== null) {
      this.openDrawer = null;
      this.applyShellState();
    }
    this.lastRoute = route;
    this.ensureSheetHeader();
    this.syncProfileOffset();
    this.renderOverlay();
    if (route === 'compare-3d' || route === 'explore') {
      this.dispatchResizeSoon();
    }
  }

  private handleBreakpointChange(matches: boolean): void {
    if (this.isMobile === matches) return;
    this.isMobile = matches;
    if (!matches && this.openDrawer !== null) {
      this.openDrawer = null;
    }
    this.applyShellState();
    this.ensureSheetHeader();
    this.renderOverlay();
    this.dispatchResizeSoon();
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape' && this.openDrawer !== null && !store.state.commandPaletteOpen) {
      ev.preventDefault();
      this.close();
    }
  }

  private handleScreenClick(ev: MouseEvent): void {
    if (!this.isMobile || this.openDrawer === null) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    // Close Compare 3D bottom sheet when focusing a mountain slot, jumping to solo 3D, or adding a diorama
    if (this.openDrawer === 'compare-3d') {
      if (target.closest('[data-focus-idx], [data-explore-slug], #c3d-add-more')) {
        this.close(false);
      }
      return;
    }

    // Close Explore 3D bottom sheet when selecting a run so the user sees the 3D highlight & 2D profile
    if (this.openDrawer === 'explore') {
      if (target.closest('.run-item')) {
        this.close(true);
      }
    }
  }

  private dispatchResizeSoon(): void {
    for (const id of this.resizeTimers) window.clearTimeout(id);
    this.resizeTimers = [];

    window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
    });
    this.resizeTimers.push(
      window.setTimeout(() => {
        window.dispatchEvent(new Event('resize'));
      }, 260),
    );
  }

  private sync(): void {
    const s = store.state;
    const routeChanged = s.route !== this.lastRoute;
    this.lastRoute = s.route;

    if (routeChanged) {
      this.openDrawer = null;
    }
    if (s.commandPaletteOpen || s.regionalPickerDomainSlug) {
      this.openDrawer = null;
    }
    if (this.openDrawer === 'compare-3d' && s.compareSlugs.length === 0) {
      this.openDrawer = null;
    }
    if (this.openDrawer !== null && this.openDrawer !== s.route) {
      this.openDrawer = null;
    }

    this.applyShellState();
    this.ensureSheetHeader();
    this.syncProfileOffset();
    this.renderOverlay();

    if (routeChanged && (s.route === 'compare-3d' || s.route === 'explore')) {
      this.dispatchResizeSoon();
    }
  }

  private applyShellState(): void {
    if (this.isMobile && this.openDrawer) {
      this.shellEl.dataset.mobileDrawer = this.openDrawer;
      this.shellEl.classList.add('is-mobile-drawer-open');
    } else {
      delete this.shellEl.dataset.mobileDrawer;
      this.shellEl.classList.remove('is-mobile-drawer-open');
    }
  }

  private syncProfileOffset(): void {
    const drawer = this.screenHost.querySelector<HTMLElement>('#exp-profile-drawer');
    const isProfileOpen = Boolean(
      store.state.route === 'explore' && drawer && !drawer.classList.contains('hidden'),
    );
    const hadClass = this.overlayHost.classList.contains('has-profile-open');
    if (isProfileOpen !== hadClass) {
      this.overlayHost.classList.toggle('has-profile-open', isProfileOpen);
      if (store.state.route === 'explore') {
        this.dispatchResizeSoon();
      }
    }
  }

  private getDrawerTitle(route: DrawerRoute): string {
    const fr = store.state.lang === 'fr';
    switch (route) {
      case 'bible':
        return fr ? '⚙ Filtres & Pondération' : '⚙ Filters & Weights';
      case 'compare-3d':
        return fr ? '📊 Table 1:1 — Statistiques' : '📊 1:1 Table — Stats';
      case 'explore':
        return fr ? '📋 Fiche & Analyses' : '📋 Resort Details';
    }
  }

  private ensureSheetHeader(): void {
    const route = store.state.route;
    if (!isDrawerRoute(route)) return;

    const panel = this.screenHost.querySelector<HTMLElement>(getPanelSelector(route));
    if (!panel) return;

    const titleText = this.getDrawerTitle(route);
    const closeLabel = store.state.lang === 'fr' ? 'Fermer le panneau' : 'Close panel';
    const doneText = store.state.lang === 'fr' ? 'Fermer' : 'Done';

    let head = panel.querySelector<HTMLElement>(':scope > .mdrawer-sheet-head');
    if (!head) {
      head = document.createElement('div');
      head.className = `mdrawer-sheet-head mdrawer-sheet-head-${route}`;
      head.innerHTML = `
        ${route !== 'bible' ? '<span class="mdrawer-grabber" aria-hidden="true"></span>' : ''}
        <div class="mdrawer-sheet-bar">
          <span class="mdrawer-sheet-title"></span>
          <button type="button" class="mdrawer-close-btn">✕</button>
        </div>
      `;

      const closeBtn = head.querySelector<HTMLButtonElement>('.mdrawer-close-btn')!;
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.close();
      });

      // Touch swipe-to-dismiss on the sheet header (down for bottom sheets, left for Bible slide-over)
      let startX = 0;
      let startY = 0;
      head.addEventListener(
        'touchstart',
        (ev) => {
          const touch = ev.touches[0];
          if (!touch) return;
          startX = touch.clientX;
          startY = touch.clientY;
        },
        { passive: true },
      );
      head.addEventListener(
        'touchend',
        (ev) => {
          const touch = ev.changedTouches[0];
          if (!touch) return;
          const dx = touch.clientX - startX;
          const dy = touch.clientY - startY;
          if (route === 'bible' && dx < -48 && Math.abs(dx) > Math.abs(dy)) {
            this.close();
          } else if (route !== 'bible' && dy > 44 && Math.abs(dy) > Math.abs(dx)) {
            this.close();
          }
        },
        { passive: true },
      );

      panel.prepend(head);
    }

    const titleEl = head.querySelector<HTMLElement>('.mdrawer-sheet-title');
    if (titleEl && titleEl.textContent !== titleText) {
      titleEl.textContent = titleText;
    }
    const closeBtn = head.querySelector<HTMLButtonElement>('.mdrawer-close-btn');
    if (closeBtn) {
      closeBtn.setAttribute('aria-label', closeLabel);
      closeBtn.title = doneText;
    }
  }

  private countActiveBibleTweaks(): number {
    const s = store.state;
    let n = s.countries.length;
    if (s.scope !== 'linked_and_standalone') n += 1;
    if (s.minSurfaceHa > 0) n += 1;
    if (s.minElevP50 > 0) n += 1;
    if (s.onlyWith3D) n += 1;
    if (s.onlyWithSnow) n += 1;
    if (s.preset !== 'balanced_explorer') n += 1;
    return n;
  }

  private renderOverlay(): void {
    const s = store.state;
    const route = s.route;
    const showFab =
      this.isMobile &&
      isDrawerRoute(route) &&
      this.openDrawer === null &&
      !(route === 'compare-3d' && s.compareSlugs.length === 0);

    let fabLabel = '';
    let fabBadge = '';
    if (route === 'bible') {
      fabLabel = s.lang === 'fr' ? '⚙ Filtres & Poids' : '⚙ Filters & Weights';
      const tweaks = this.countActiveBibleTweaks();
      if (tweaks > 0) fabBadge = String(tweaks);
    } else if (route === 'compare-3d') {
      fabLabel = s.lang === 'fr' ? '📊 Stats' : '📊 Stats';
      if (s.compareSlugs.length > 0) {
        fabBadge = s.snowlineEnabled ? `❄ ${s.compareSlugs.length}` : String(s.compareSlugs.length);
      }
    } else if (route === 'explore') {
      fabLabel = s.lang === 'fr' ? '📋 Détails' : '📋 Details';
    }

    const isOpen = this.isMobile && this.openDrawer !== null;
    const sig = `${this.isMobile}|${route}|${isOpen}|${showFab}|${fabLabel}|${fabBadge}`;
    if (sig === this.lastOverlaySig) return;
    this.lastOverlaySig = sig;

    if (!this.isMobile) {
      this.overlayHost.innerHTML = '';
      return;
    }

    this.overlayHost.innerHTML = `
      <div class="mdrawer-backdrop ${isOpen ? 'open' : ''}" id="mdrawer-backdrop" aria-hidden="${!isOpen}"></div>
      ${
        showFab && isDrawerRoute(route)
          ? `<button
              type="button"
              class="mfab-btn mfab-${route}"
              id="mdrawer-fab"
              aria-expanded="false"
              aria-controls="${getPanelSelector(route).slice(1)}"
            >
              <span class="mfab-label">${fabLabel}</span>
              ${fabBadge ? `<span class="mfab-badge tabular">${fabBadge}</span>` : ''}
            </button>`
          : ''
      }
    `;

    this.overlayHost.querySelector('#mdrawer-backdrop')?.addEventListener('click', () => {
      this.close();
    });

    this.overlayHost.querySelector('#mdrawer-fab')?.addEventListener('click', () => {
      if (isDrawerRoute(store.state.route)) {
        this.toggle(store.state.route);
      }
    });
  }

  public dispose(): void {
    for (const id of this.resizeTimers) window.clearTimeout(id);
    this.resizeTimers = [];
    if (typeof this.mq.removeEventListener === 'function') {
      this.mq.removeEventListener('change', this.onMqChangeBound);
    } else if (typeof this.mq.removeListener === 'function') {
      this.mq.removeListener(this.onMqChangeBound);
    }
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('orientationchange', this.onOrientationBound);
    this.screenHost.removeEventListener('click', this.onScreenClickBound);
    this.observer.disconnect();
    this.unsubStore();
  }
}
