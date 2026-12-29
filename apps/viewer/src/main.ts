// Snowline Viewer entry point (`apps/viewer/src/main.ts`).

import './styles/main.css';
import { detectHealth, loadCatalogAndSources } from './api';
import { renderCommandPalette } from './components/CommandPalette';
import { renderComparisonDock } from './components/ComparisonDock';
import { renderRegionalPassPicker } from './components/RegionalPassPicker';
import { renderTopNav } from './components/TopNav';
import { BibleScreen } from './screens/BibleScreen';
import { Compare3DScreen } from './screens/Compare3DScreen';
import { Explore3DScreen } from './screens/Explore3DScreen';
import { MethodologyScreen } from './screens/MethodologyScreen';
import { VersusScreen } from './screens/VersusScreen';
import { store, type ScreenRoute } from './state';

interface DisposableScreen {
  dispose(): void;
}

const appRoot = document.querySelector<HTMLElement>('#app')!;
appRoot.innerHTML = `
  <div class="app-shell">
    <div id="slot-topnav"></div>
    <main class="app-main" id="slot-screen"></main>
    <div id="slot-dock"></div>
    <div id="slot-cmd"></div>
    <div id="slot-rp"></div>
    <div id="slot-toast"></div>
  </div>
`;

const topnavHost = appRoot.querySelector<HTMLElement>('#slot-topnav')!;
const screenHost = appRoot.querySelector<HTMLElement>('#slot-screen')!;
const dockHost = appRoot.querySelector<HTMLElement>('#slot-dock')!;
const cmdHost = appRoot.querySelector<HTMLElement>('#slot-cmd')!;
const rpHost = appRoot.querySelector<HTMLElement>('#slot-rp')!;
const toastHost = appRoot.querySelector<HTMLElement>('#slot-toast')!;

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
}

let lastDockHadItems = false;

function renderChrome(): void {
  renderTopNav(topnavHost);
  renderComparisonDock(dockHost);
  const dockHasItems = store.state.compareSlugs.length > 0;
  if (dockHasItems !== lastDockHadItems) {
    lastDockHadItems = dockHasItems;
    window.setTimeout(() => window.dispatchEvent(new Event('resize')), 16);
  }
  renderCommandPalette(cmdHost);
  renderRegionalPassPicker(rpHost);
  const msg = store.state.toastMessage;
  toastHost.innerHTML = msg ? `<div class="toast-banner">${msg}</div>` : '';
  mountRouteIfNeeded(store.state.route);
}

// Global Command Palette shortcut (Ctrl+K / Cmd+K / `/`)
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    store.update({ commandPaletteOpen: !store.state.commandPaletteOpen }, { syncUrl: false });
  } else if (
    e.key === '/' &&
    !(e.target instanceof HTMLInputElement) &&
    !(e.target instanceof HTMLTextAreaElement) &&
    !(e.target instanceof HTMLSelectElement)
  ) {
    e.preventDefault();
    store.update({ commandPaletteOpen: true }, { syncUrl: false });
  }
});

store.subscribe(renderChrome);
renderChrome();

async function bootstrap(): Promise<void> {
  try {
    const health = await detectHealth();
    const { entries, sources } = await loadCatalogAndSources(health);
    store.setCatalog(entries, sources, health);
  } catch (err) {
    store.showToast(`Erreur chargement catalogue : ${(err as Error).message}`);
  }
}

void bootstrap();
