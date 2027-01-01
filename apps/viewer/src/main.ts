// Snowline Viewer entry point (`apps/viewer/src/main.ts`).

import './styles/main.css';
import './styles/responsive.css';
import { detectHealth, loadCatalogAndSources } from './api';
import { renderCommandPalette } from './components/CommandPalette';
import { renderComparisonDock } from './components/ComparisonDock';
import { renderInspirationsModal } from './components/InspirationsModal';
import { MobileDrawerController } from './components/MobileDrawers';
import { renderRegionalPassPicker } from './components/RegionalPassPicker';
import { renderSharePopover } from './components/SharePopover';
import { renderTopNav } from './components/TopNav';
import { BibleScreen } from './screens/BibleScreen';
import { Compare3DScreen } from './screens/Compare3DScreen';
import { Explore3DScreen } from './screens/Explore3DScreen';
import { MethodologyScreen } from './screens/MethodologyScreen';
import { VersusScreen } from './screens/VersusScreen';
import { buildShareSummary } from './services/shareService';
import { store, type ScreenRoute } from './state';

interface DisposableScreen {
  dispose(): void;
}

const appRoot = document.querySelector<HTMLElement>('#app')!;
appRoot.innerHTML = `
  <div class="app-shell" id="app-shell">
    <div id="slot-topnav"></div>
    <div class="app-stage">
      <main class="app-main" id="slot-screen"></main>
      <div id="slot-mobile-drawers"></div>
    </div>
    <div id="slot-dock"></div>
    <div id="slot-share"></div>
    <div id="slot-inspirations"></div>
    <div id="slot-cmd"></div>
    <div id="slot-rp"></div>
    <div id="slot-toast"></div>
  </div>
`;

const appShell = appRoot.querySelector<HTMLElement>('#app-shell')!;
const topnavHost = appRoot.querySelector<HTMLElement>('#slot-topnav')!;
const screenHost = appRoot.querySelector<HTMLElement>('#slot-screen')!;
const mobileDrawersHost = appRoot.querySelector<HTMLElement>('#slot-mobile-drawers')!;
const dockHost = appRoot.querySelector<HTMLElement>('#slot-dock')!;
const shareHost = appRoot.querySelector<HTMLElement>('#slot-share')!;
const inspirationsHost = appRoot.querySelector<HTMLElement>('#slot-inspirations')!;
const cmdHost = appRoot.querySelector<HTMLElement>('#slot-cmd')!;
const rpHost = appRoot.querySelector<HTMLElement>('#slot-rp')!;
const toastHost = appRoot.querySelector<HTMLElement>('#slot-toast')!;

const mobileDrawers = new MobileDrawerController(appShell, mobileDrawersHost, screenHost);

let mountedRoute: ScreenRoute | null = null;
let activeScreen: DisposableScreen | null = null;

function mountRouteIfNeeded(route: ScreenRoute): void {
  if (mountedRoute === route && activeScreen) return;
  activeScreen?.dispose();
  screenHost.innerHTML = '';
  mountedRoute = route;

  switch (route) {
    case 'bible':
      activeScreen = new BibleScreen(screenHost);
      break;
    case 'compare-3d':
      activeScreen = new Compare3DScreen(screenHost);
      break;
    case 'explore':
      activeScreen = new Explore3DScreen(screenHost);
      break;
    case 'versus':
      activeScreen = new VersusScreen(screenHost);
      break;
    case 'methodology':
      activeScreen = new MethodologyScreen(screenHost);
      break;
  }
  mobileDrawers.onRouteMounted(route);
}

let lastDockCount = -1;

function syncThemeColorMeta(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    meta.content = store.state.theme === 'topo_light' ? '#f3f2ec' : '#0b1017';
  }
}

function syncDocumentTitle(): void {
  const pin = store.getShareProvider()?.getSharePinState?.() ?? null;
  const summary = buildShareSummary(store.state, pin);
  if (summary.title && document.title !== summary.title) {
    document.title = summary.title;
  }
}

function renderChrome(): void {
  syncThemeColorMeta();
  renderTopNav(topnavHost);
  renderComparisonDock(dockHost);
  const dockCount = store.state.compareSlugs.length;
  if (dockCount !== lastDockCount) {
    lastDockCount = dockCount;
    window.setTimeout(() => window.dispatchEvent(new Event('resize')), 16);
  }
  renderCommandPalette(cmdHost);
  renderInspirationsModal(inspirationsHost);
  renderRegionalPassPicker(rpHost);
  const msg = store.state.toastMessage;
  toastHost.innerHTML = msg ? `<div class="toast-banner">${msg}</div>` : '';
  mountRouteIfNeeded(store.state.route);
  renderSharePopover(shareHost);
  syncDocumentTitle();
}

// Global Command Palette & Inspirations shortcuts (Ctrl+K / Cmd+K / `/` / `Escape`)
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && store.state.inspirationsOpen) {
    e.preventDefault();
    store.closeInspirations();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (store.state.commandPaletteOpen) {
      store.closeCommandPalette();
    } else {
      if (store.state.sharePopoverOpen) store.closeSharePopover();
      if (store.state.inspirationsOpen) store.closeInspirations();
      store.openCommandPalette();
    }
  } else if (
    e.key === '/' &&
    !(e.target instanceof HTMLInputElement) &&
    !(e.target instanceof HTMLTextAreaElement) &&
    !(e.target instanceof HTMLSelectElement)
  ) {
    e.preventDefault();
    if (store.state.sharePopoverOpen) store.closeSharePopover();
    if (store.state.inspirationsOpen) store.closeInspirations();
    store.openCommandPalette();
  }
});

store.subscribe(renderChrome);
renderChrome();

let bootstrapPromise: Promise<void> | null = null;

function bootstrap(): Promise<void> {
  if (store.state.catalogLoaded) return Promise.resolve();
  if (bootstrapPromise) return bootstrapPromise;

  const w = window as Window & { __snowlineBootstrapPromise?: Promise<void> };
  if (w.__snowlineBootstrapPromise) {
    bootstrapPromise = w.__snowlineBootstrapPromise;
    return bootstrapPromise;
  }

  bootstrapPromise = (async () => {
    try {
      const health = await detectHealth();
      const { entries, sources } = await loadCatalogAndSources(health);
      store.setCatalog(entries, sources, health);
    } catch (err) {
      const prefix =
        store.state.lang === 'fr'
          ? 'Erreur chargement catalogue : '
          : 'Catalog load error: ';
      store.showToast(`${prefix}${(err as Error).message}`);
    }
  })();

  w.__snowlineBootstrapPromise = bootstrapPromise;
  return bootstrapPromise;
}

void bootstrap();
