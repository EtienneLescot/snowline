// Screen 2: `/compare-3d` — 1:1 Metric Side-by-Side Three.js Diorama Table (`REQ-3D-03`, `REQ-UX-05`).

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { load3DPack } from '../api';
import { t } from '../i18n';
import { computeAboveSnowline } from '../scoring';
import {
  PRESET_DUELS,
  store,
  type PisteColorMode,
  type TerrainRenderMode,
} from '../state';
import { buildDiorama, WORLD_SCALE, type BuiltDiorama } from '../three/dioramaBuilder';
import {
  fmtAreaHa,
  fmtElevM,
  fmtElevRangeM,
  fmtLengthKm,
  fmtNumber,
  fmtPct,
  SLOT_LABELS,
  slotColor,
  slotTextColor,
} from '../units';

interface DioramaSlot {
  slug: string;
  slotIndex: number;
  displayOrder: number;
  built: BuiltDiorama;
  labelObj: CSS2DObject;
  labelPill: HTMLDivElement;
  labelStem: HTMLDivElement;
  lastLabelDy: number;
  targetY: number;
  currentY: number;
  centerX: number;
}

interface TowerTickItem {
  obj: CSS2DObject;
  inner: HTMLDivElement;
  elevM: number;
  lastVisible: boolean | null;
  lastShiftX: number;
}

export class Compare3DScreen {
  private root: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private labelRenderer: CSS2DRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private ambientLight: THREE.AmbientLight | null = null;
  private dirLight: THREE.DirectionalLight | null = null;
  private slots: DioramaSlot[] = [];
  private towerTicks: TowerTickItem[] = [];
  private gridGroup = new THREE.Group();
  private towerGroup = new THREE.Group();
  private snowPlane: THREE.Mesh | null = null;
  private rafId = 0;
  private loadedSlugKey = '';
  private tableFloorM = 0;
  private hudMounted = false;
  private tmpVec = new THREE.Vector3();
  private cameraAnim: {
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    t0: number;
    dur: number;
  } | null = null;
  private unsub: (() => void) | null = null;
  private onResizeBound = () => this.handleResize();
  private onKeyBound = (e: KeyboardEvent) => this.handleKey(e);
  private missingPacks = new Map<string, string>();
  private loadingSlugs = new Set<string>();

  constructor(root: HTMLElement) {
    this.root = root;
    this.mountLayout();
    this.initWebGL();
    this.syncFromStore(true);
    this.unsub = store.subscribe(() => {
      if (store.state.route === 'compare-3d') {
        this.syncFromStore(false);
      }
    });
    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('keydown', this.onKeyBound);
  }

  private mountLayout(): void {
    this.root.innerHTML = `
      <div class="compare3d-layout">
        <div class="hud-top" id="c3d-hud"></div>
        <div class="c3d-stage-wrap">
          <div class="c3d-canvas-host" id="c3d-canvas-host">
            <div class="scale-banner" id="c3d-scale-banner"></div>
            <div class="c3d-legend" id="c3d-legend"></div>
            <div class="c3d-overlay-empty" id="c3d-empty"></div>
            <div class="c3d-loading-banner" id="c3d-loading"></div>
          </div>
          <aside class="c3d-right-panel" id="c3d-panel"></aside>
        </div>
      </div>
    `;
  }

  private initWebGL(): void {
    const host = this.root.querySelector<HTMLElement>('#c3d-canvas-host')!;
    const w = host.clientWidth || 960;
    const h = host.clientHeight || 600;
    const lang = store.state.lang;

    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch {
      host.innerHTML = `
        <div class="empty-state">
          <h3>${t(lang, 'webgl_unavailable_title')}</h3>
          <p>${t(lang, 'webgl_unavailable_desc')}</p>
          <button class="btn-primary" id="fallback-versus">${t(lang, 'open_versus_2d')}</button>
        </div>`;
      host.querySelector('#fallback-versus')?.addEventListener('click', () => store.navigate('versus'));
      return;
    }

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    host.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(w, h);
    this.labelRenderer.domElement.className = 'css2d-layer';
    host.appendChild(this.labelRenderer.domElement);

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.5, 4000);
    this.camera.position.set(0, 180, 290);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 1800;

    // Studio lighting for architectural side skirts
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
    this.scene.add(this.ambientLight);
    this.dirLight = new THREE.DirectionalLight(0xffffff, 0.92);
    this.dirLight.position.set(200, 350, 180);
    this.scene.add(this.dirLight);

    this.scene.add(this.gridGroup);
    this.scene.add(this.towerGroup);

    // Translucent ice-blue Snowline cutting plane (unit 1x1 scaled tightly to table bounds)
    const planeGeo = new THREE.PlaneGeometry(1, 1);
    planeGeo.rotateX(-Math.PI / 2);
    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.snowPlane = new THREE.Mesh(planeGeo, planeMat);
    this.snowPlane.visible = false;
    this.scene.add(this.snowPlane);

    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      // Smooth animation for vertical alignment shift
      for (const sl of this.slots) {
        const diff = sl.targetY - sl.currentY;
        if (Math.abs(diff) > 0.01) {
          sl.currentY += diff * 0.16;
          sl.built.root.position.y = sl.currentY;
        }
      }
      // Smooth camera focus transition
      if (this.cameraAnim && this.camera && this.controls) {
        const p = Math.min(1, (performance.now() - this.cameraAnim.t0) / this.cameraAnim.dur);
        const ease = 1 - Math.pow(1 - p, 3);
        this.camera.position.lerpVectors(this.cameraAnim.startPos, this.cameraAnim.endPos, ease);
        this.controls.target.lerpVectors(
          this.cameraAnim.startTarget,
          this.cameraAnim.endTarget,
          ease,
        );
        if (p >= 1) this.cameraAnim = null;
      }
      this.controls?.update();
      if (this.renderer && this.camera) {
        this.renderer.render(this.scene, this.camera);
        this.labelRenderer?.render(this.scene, this.camera);
        this.resolveLabelCollisions();
      }
    };
    tick();
  }

  private resolveLabelCollisions(): void {
    if (!this.camera || !this.renderer) return;

    const cw = this.renderer.domElement.clientWidth || 960;
    const ch = this.renderer.domElement.clientHeight || 600;

    if (this.slots.length === 1) {
      const sl = this.slots[0];
      if (Number.isNaN(sl.lastLabelDy) || Math.abs(sl.lastLabelDy) > 0.5) {
        sl.lastLabelDy = 0;
        sl.labelPill.style.transform = 'translateY(0px)';
        sl.labelStem.style.opacity = '0';
      }
    } else if (this.slots.length > 1) {
      type Projected = {
        sl: DioramaSlot;
        sx: number;
        sy: number;
        pw: number;
        ph: number;
      };

      const items: Projected[] = [];
      for (const sl of this.slots) {
        sl.labelObj.getWorldPosition(this.tmpVec);
        this.tmpVec.project(this.camera);
        if (this.tmpVec.z > 1) continue;
        const sx = (this.tmpVec.x * 0.5 + 0.5) * cw;
        const sy = (-this.tmpVec.y * 0.5 + 0.5) * ch;
        const pw = sl.labelPill.offsetWidth || 168;
        const ph = sl.labelPill.offsetHeight || 26;
        items.push({ sl, sx, sy, pw, ph });
      }

      // Resolve left-to-right so adjacent resorts (e.g. small resort next to Vail) stagger cleanly
      items.sort((a, b) => a.sx - b.sx || a.sl.slotIndex - b.sl.slotIndex);

      const placed: { left: number; right: number; top: number; bottom: number }[] = [];
      const padX = 6;
      const padY = 5;
      const topSafeY = 46; // keep below scale banner

      for (const item of items) {
        let dy = 0;
        for (let iter = 0; iter < 8; iter++) {
          const left = item.sx - item.pw * 0.5;
          const right = item.sx + item.pw * 0.5;
          const top = item.sy + dy - item.ph * 0.5;
          const bottom = item.sy + dy + item.ph * 0.5;

          const hit = placed.find(
            (p) =>
              left < p.right + padX &&
              right > p.left - padX &&
              top < p.bottom + padY &&
              bottom > p.top - padY,
          );
          if (!hit) break;

          const dyUp = hit.top - padY - item.ph * 0.5 - item.sy;
          if (item.sy + dyUp - item.ph * 0.5 >= topSafeY) {
            dy = dyUp;
          } else {
            dy = hit.bottom + padY + item.ph * 0.5 - item.sy;
          }
        }

        placed.push({
          left: item.sx - item.pw * 0.5,
          right: item.sx + item.pw * 0.5,
          top: item.sy + dy - item.ph * 0.5,
          bottom: item.sy + dy + item.ph * 0.5,
        });

        const sl = item.sl;
        if (Number.isNaN(sl.lastLabelDy) || Math.abs(dy - sl.lastLabelDy) > 0.5) {
          sl.lastLabelDy = dy;
          sl.labelPill.style.transform = `translateY(${dy.toFixed(1)}px)`;

          const halfH = item.ph * 0.5;
          if (dy < -(halfH + 2)) {
            // Pill lifted above anchor: draw stem from pill bottom down to anchor center
            const stemTop = dy + item.ph;
            const stemH = Math.max(0, halfH - stemTop);
            sl.labelStem.style.top = `${stemTop.toFixed(1)}px`;
            sl.labelStem.style.height = `${stemH.toFixed(1)}px`;
            sl.labelStem.style.opacity = '0.78';
          } else if (dy > halfH + 2) {
            // Pill pushed below anchor: draw stem from anchor center down to pill top
            const stemH = Math.max(0, dy - halfH);
            sl.labelStem.style.top = `${halfH.toFixed(1)}px`;
            sl.labelStem.style.height = `${stemH.toFixed(1)}px`;
            sl.labelStem.style.opacity = '0.78';
          } else {
            sl.labelStem.style.opacity = '0';
          }
        }
      }
    }

    this.resolveTowerTickLayout(cw, ch);
  }

  private resolveTowerTickLayout(cw: number, ch: number): void {
    if (!this.camera || this.towerTicks.length === 0) return;

    type TickProj = {
      item: TowerTickItem;
      sx: number;
      sy: number;
      tw: number;
      th: number;
      shiftX: number;
      ok: boolean;
    };

    const topSafeY = 46;
    const bottomSafeY = ch - 36;
    const isNarrow = cw < 520;
    const projected: TickProj[] = [];

    for (const item of this.towerTicks) {
      item.obj.getWorldPosition(this.tmpVec);
      this.tmpVec.project(this.camera);
      const sx = (this.tmpVec.x * 0.5 + 0.5) * cw;
      const sy = (-this.tmpVec.y * 0.5 + 0.5) * ch;
      const tw = item.inner.offsetWidth || 54;
      const th = item.inner.offsetHeight || 16;

      let ok = this.tmpVec.z <= 1 && sy >= topSafeY && sy <= bottomSafeY;
      let shiftX = 0;

      if (ok) {
        const leftEdge = sx - tw * 0.5;
        const rightEdge = sx + tw * 0.5;
        if (rightEdge > cw - 4) {
          ok = false;
        } else if (leftEdge < 4) {
          const needed = 6 - leftEdge;
          // On narrow mobile viewports or when the tower pole itself scrolls off-screen,
          // pull modestly inward up to 34px; otherwise hide cleanly instead of clipping at x < 4.
          if (sx < (isNarrow ? -6 : -18) || needed > 36) {
            ok = false;
          } else {
            shiftX = needed;
          }
        }
      }

      projected.push({ item, sx, sy, tw, th, shiftX, ok });
    }

    // Thin overlapping ticks in screen space: keep topmost & bottommost first, then intermediate >= 20px apart
    const visibleCandidates = projected.filter((p) => p.ok).sort((a, b) => a.sy - b.sy);
    const kept = new Set<TowerTickItem>();
    const keptYs: number[] = [];
    const minGapPx = 20;

    const tryKeep = (cand: TickProj | undefined) => {
      if (!cand || kept.has(cand.item)) return;
      const gap = Math.max(minGapPx, cand.th + 4);
      if (keptYs.every((ky) => Math.abs(cand.sy - ky) >= gap)) {
        kept.add(cand.item);
        keptYs.push(cand.sy);
      }
    };

    if (visibleCandidates.length > 0) {
      tryKeep(visibleCandidates[0]); // highest elevation
      tryKeep(visibleCandidates[visibleCandidates.length - 1]); // lowest elevation
      for (const cand of visibleCandidates) tryKeep(cand);
    }

    for (const p of projected) {
      const show = kept.has(p.item);
      if (p.item.lastVisible !== show) {
        p.item.lastVisible = show;
        p.item.inner.style.visibility = show ? 'visible' : 'hidden';
      }
      if (show && (Number.isNaN(p.item.lastShiftX) || Math.abs(p.shiftX - p.item.lastShiftX) > 0.5)) {
        p.item.lastShiftX = p.shiftX;
        p.item.inner.style.transform = `translateX(${p.shiftX.toFixed(1)}px)`;
      }
    }
  }

  private handleResize(): void {
    const host = this.root.querySelector<HTMLElement>('#c3d-canvas-host');
    if (!host || !this.renderer || !this.camera) return;
    const w = host.clientWidth || 960;
    const h = host.clientHeight || 600;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labelRenderer?.setSize(w, h);
    for (const sl of this.slots) sl.lastLabelDy = Number.NaN;
    for (const tk of this.towerTicks) {
      tk.lastVisible = null;
      tk.lastShiftX = Number.NaN;
    }
  }

  private handleKey(e: KeyboardEvent): void {
    if (store.state.route !== 'compare-3d' || store.state.commandPaletteOpen) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const k = e.key.toLowerCase();
    if (k === '1' || k === '2' || k === '3' || k === '4') {
      this.focusSlot(Number(k) - 1);
    } else if (k === '0' || k === 'f') {
      this.focusOverview();
    } else if (k === 'a') {
      store.update({ align: store.state.align === 'absolute' ? 'base' : 'absolute' });
    } else if (k === 's') {
      this.toggleSnowline(!store.state.snowlineEnabled);
    } else if (k === 't') {
      this.setCameraPreset('top');
    } else if (k === 'p') {
      this.setCameraPreset('profile');
    } else if (k === 'l') {
      store.update({ showLifts: !store.state.showLifts }, { syncUrl: false });
    }
  }

  private toggleSnowline(enabled: boolean): void {
    if (enabled && store.state.align === 'base') {
      store.showToast(
        store.state.lang === 'fr'
          ? 'Passage en Altitude Absolue pour appliquer une limite pluie-neige commune.'
          : 'Switched to Absolute Altitude to apply a shared rain-snow line.',
      );
      store.update({ snowlineEnabled: true, align: 'absolute' });
    } else {
      store.update({ snowlineEnabled: enabled });
    }
  }

  private syncFromStore(forceReload: boolean): void {
    const s = store.state;
    const light = s.theme === 'topo_light';
    this.scene.background = new THREE.Color(light ? 0xf1f0ea : 0x0b1017);
    if (this.ambientLight) this.ambientLight.intensity = light ? 0.68 : 0.75;
    if (this.dirLight) this.dirLight.intensity = light ? 0.98 : 0.9;

    this.renderHud();
    this.renderLegend();
    this.renderRightPanel();
    this.renderScaleBanner();

    const slugKey = s.compareSlugs.join(',');
    if (forceReload || slugKey !== this.loadedSlugKey) {
      this.loadedSlugKey = slugKey;
      void this.loadDioramas(s.compareSlugs);
    } else {
      this.applyVisualUpdates();
      // Keep empty / all-missing overlays live on language or unit toggles
      if (this.slots.length === 0 && this.loadingSlugs.size === 0) {
        const emptyHost = this.root.querySelector<HTMLElement>('#c3d-empty');
        if (emptyHost) {
          if (s.compareSlugs.length === 0) {
            this.renderEmptyPresets(emptyHost);
          } else if (this.missingPacks.size > 0) {
            this.renderAllMissingState(emptyHost, s.compareSlugs);
          }
        }
      }
    }
  }

  private renderSlotLabelHtml(sl: DioramaSlot): void {
    const s = store.state;
    const light = s.theme === 'topo_light';
    const col = slotColor(sl.slotIndex, light);
    const txtCol = slotTextColor(light);
    const compact = this.slots.length >= 3;
    const areaLabel = fmtAreaHa(
      sl.built.pack.manifest.metrics.surface.groomed_surface_3d_ha,
      s.units,
      s.lang,
    );
    const focusTitle =
      s.lang === 'fr'
        ? `Touche ${sl.displayOrder + 1} · Zoomer`
        : `Key ${sl.displayOrder + 1} · Focus`;
    const exploreTitle = s.lang === 'fr' ? 'Explorer en solo 3D' : 'Explore Solo 3D';

    sl.labelPill.style.setProperty('--slot-color', col);
    sl.labelPill.style.padding = compact ? '2px 6px' : '';
    sl.labelPill.style.gap = compact ? '4px' : '';
    sl.labelPill.style.fontSize = compact ? '10.5px' : '';
    sl.labelStem.style.background = col;

    sl.labelPill.innerHTML = `
      <span class="slot-dot" style="background:${col};color:${txtCol}">${SLOT_LABELS[sl.slotIndex]}</span>
      <span class="dl-name" style="${compact ? 'max-width:92px' : ''}" title="${sl.built.pack.manifest.name}">${sl.built.pack.manifest.name}</span>
      <span class="dl-stat tabular">${areaLabel}</span>
      <button class="dl-btn" data-focus="${sl.displayOrder}" title="${focusTitle}" aria-label="${focusTitle}">◎</button>
      <button class="dl-btn" data-go-explore="${sl.slug}" title="${exploreTitle}" aria-label="${exploreTitle}">↗</button>
    `;

    sl.labelPill.querySelector<HTMLButtonElement>('[data-focus]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.focusSlot(sl.displayOrder);
    });
    sl.labelPill
      .querySelector<HTMLButtonElement>('[data-go-explore]')
      ?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        store.navigate('explore', sl.slug);
      });
  }

  private async loadDioramas(slugs: string[]): Promise<void> {
    this.clearDioramas();
    this.missingPacks.clear();
    this.loadingSlugs.clear();

    const emptyHost = this.root.querySelector<HTMLElement>('#c3d-empty')!;
    if (slugs.length === 0) {
      this.renderEmptyPresets(emptyHost);
      this.renderRightPanel();
      this.renderScaleBanner();
      this.renderLegend();
      return;
    }
    emptyHost.innerHTML = '';

    for (const slug of slugs) this.loadingSlugs.add(slug);
    this.updateLoadingBanner();

    const s = store.state;
    const loadedPacks = await Promise.all(
      slugs.map(async (slug, idx) => {
        try {
          const pack = await load3DPack(slug, s.health);
          this.loadingSlugs.delete(slug);
          this.updateLoadingBanner();
          return { slug, idx, pack, error: null as string | null };
        } catch (err) {
          this.loadingSlugs.delete(slug);
          this.missingPacks.set(slug, (err as Error).message);
          this.updateLoadingBanner();
          return { slug, idx, pack: null, error: (err as Error).message };
        }
      }),
    );

    if (store.state.compareSlugs.join(',') !== slugs.join(',')) return; // stale async

    const ok = loadedPacks.filter((x) => x.pack !== null);
    if (ok.length === 0) {
      this.renderAllMissingState(emptyHost, slugs);
      this.renderRightPanel();
      this.renderScaleBanner();
      this.renderLegend();
      return;
    }

    const latest = store.state;
    const light = latest.theme === 'topo_light';
    const minTerr = Math.min(...ok.map((x) => x.pack!.manifest.bounds_m.terrain_min_y_m));
    this.tableFloorM = Math.max(0, Math.floor((minTerr - 200) / 500) * 500);
    const floorWorld = this.tableFloorM * WORLD_SCALE * latest.exag;

    const widths = ok.map((x) => x.pack!.manifest.bounds_m.width_x_m * WORLD_SCALE);
    const avgW = widths.reduce((a, b) => a + b, 0) / widths.length;
    const gap = Math.max(24, avgW * 0.24); // >= 2.4 km gap between adjacent pedestals
    const totalW = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, ok.length - 1);

    let xCursor = -totalW / 2;
    for (let i = 0; i < ok.length; i++) {
      const { slug, idx, pack } = ok[i];
      const w = widths[i];
      const centerX = xCursor + w / 2;
      xCursor += w + gap;

      const built = buildDiorama(pack!, slotColor(idx, light), {
        exag: latest.exag,
        floorYWorld: floorWorld,
        colorBy: latest.colorBy,
        terrainMode: latest.terrainMode,
        lightTheme: light,
        snowlineEnabled: latest.snowlineEnabled,
        snowlineM: latest.snowlineM,
      });

      built.root.position.set(centerX, 0, 0);
      this.scene.add(built.root);

      // Anchor wrapper + inner pill + vertical leader stem for real screen-space collision avoidance
      const anchor = document.createElement('div');
      anchor.style.position = 'relative';
      anchor.style.pointerEvents = 'none';
      anchor.style.overflow = 'visible';

      const stem = document.createElement('div');
      stem.style.position = 'absolute';
      stem.style.left = '50%';
      stem.style.width = '1.5px';
      stem.style.marginLeft = '-0.75px';
      stem.style.borderRadius = '1px';
      stem.style.pointerEvents = 'none';
      stem.style.opacity = '0';
      anchor.appendChild(stem);

      const pill = document.createElement('div');
      pill.className = 'diorama-label';
      pill.style.position = 'relative';
      anchor.appendChild(pill);

      const labelObj = new CSS2DObject(anchor);
      const topY = pack!.manifest.bounds_m.terrain_max_y_m * WORLD_SCALE * latest.exag + 6;
      labelObj.position.set(0, topY, 0);
      built.root.add(labelObj);

      const slot: DioramaSlot = {
        slug,
        slotIndex: idx,
        displayOrder: i,
        built,
        labelObj,
        labelPill: pill,
        labelStem: stem,
        lastLabelDy: Number.NaN,
        targetY: 0,
        currentY: 0,
        centerX,
      };
      this.slots.push(slot);
    }

    // Populate labels once total slot count is known (enables compact styling for 3-4 slots)
    for (const sl of this.slots) {
      this.renderSlotLabelHtml(sl);
    }

    this.applyVisualUpdates();
    this.focusOverview(true);
    this.renderRightPanel();
    this.renderLegend();
  }

  private applyVisualUpdates(): void {
    const s = store.state;
    const light = s.theme === 'topo_light';

    for (const sl of this.slots) {
      const m = sl.built.pack.manifest;
      const floorM =
        s.align === 'absolute' ? this.tableFloorM : Math.max(0, m.bounds_m.terrain_min_y_m - 120);
      const floorWorld = floorM * WORLD_SCALE * s.exag;
      sl.built.updateVerticalExaggeration(s.exag, floorWorld);
      sl.built.updateTerrainStyle(s.terrainMode, light, s.snowlineEnabled, s.snowlineM);
      sl.built.updateRunColors(s.colorBy, s.snowlineEnabled, s.snowlineM);
      sl.built.liftsLines.visible = s.showLifts;
      if (sl.built.dagLine) sl.built.dagLine.visible = s.showDagChain;

      // Keep perimeter rim & floating label in sync with light/dark theme, units, and language
      const rimMat = sl.built.rimLine.material as THREE.LineBasicMaterial;
      rimMat.color.set(slotColor(sl.slotIndex, light));
      this.renderSlotLabelHtml(sl);
      sl.lastLabelDy = Number.NaN; // force collision check after width/unit change

      // Orientation: Optimal vs North Up
      const bearingRad =
        s.orient === 'optimal' ? ((m.recommended_bearing_deg || 0) * Math.PI) / 180 : 0;
      sl.built.contentGroup.rotation.y = -bearingRad;

      // Vertical Alignment target Y (absolute = 0; base aligned = shift skiable_min to tableFloorM)
      sl.targetY =
        s.align === 'absolute'
          ? 0
          : (this.tableFloorM - m.bounds_m.skiable_min_y_m) * WORLD_SCALE * s.exag;

      sl.labelObj.position.y = m.bounds_m.terrain_max_y_m * WORLD_SCALE * s.exag + 6;
    }

    if (this.slots.length > 0) {
      const first = this.slots[0];
      const last = this.slots[this.slots.length - 1];
      const leftEdge = first.centerX - first.built.widthWorld / 2;
      const rightEdge = last.centerX + last.built.widthWorld / 2;
      const totalSpan = rightEdge - leftEdge;
      const centerX = (leftEdge + rightEdge) * 0.5;
      const maxDepth = Math.max(...this.slots.map((sl) => sl.built.depthWorld));

      if (this.snowPlane) {
        this.snowPlane.visible = s.snowlineEnabled;
        this.snowPlane.scale.set(totalSpan + 40, 1, maxDepth + 40);
        this.snowPlane.position.set(centerX, s.snowlineM * WORLD_SCALE * s.exag, 0);
        const mat = this.snowPlane.material as THREE.MeshBasicMaterial;
        mat.color.setHex(light ? 0x0284c7 : 0x38bdf8);
        mat.opacity = light ? 0.2 : 0.16;
      }

      this.rebuildGridAndTower(totalSpan);
    } else if (this.snowPlane) {
      this.snowPlane.visible = false;
    }

    this.renderScaleBanner();
  }

  private clearGridAndTower(): void {
    this.towerTicks = [];
    while (this.gridGroup.children.length) {
      const c = this.gridGroup.children[0];
      this.gridGroup.remove(c);
      if (c instanceof THREE.Line || c instanceof THREE.GridHelper) {
        c.geometry.dispose();
        if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
        else c.material.dispose();
      }
    }
    while (this.towerGroup.children.length) {
      const c = this.towerGroup.children[0];
      this.towerGroup.remove(c);
      if (c instanceof CSS2DObject) {
        c.element.remove();
      } else if (c instanceof THREE.Line) {
        c.geometry.dispose();
        if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
        else c.material.dispose();
      }
    }
  }

  private rebuildGridAndTower(totalSpanWorld: number): void {
    this.clearGridAndTower();
    if (this.slots.length === 0) return;

    const s = store.state;
    const light = s.theme === 'topo_light';
    const floorWorld = this.tableFloorM * WORLD_SCALE * s.exag;

    // 1 km metric ground grid (10 units = 1 km) with crisp Topo Light contrast
    const size = Math.ceil((Math.max(totalSpanWorld, 200) + 120) / 50) * 50;
    const divisions = Math.round(size / 10); // 10 units = 1 km
    const grid = new THREE.GridHelper(
      size,
      divisions,
      light ? 0x64748b : 0x334155,
      light ? 0xbec7d4 : 0x1e293b,
    );
    grid.position.y = floorWorld - 0.08;
    this.gridGroup.add(grid);

    // Vertical Elevation Tower on left side: 1000 m steps when exag < 1.5 (prevents crowding), 500 m when >= 1.5
    const leftX = this.slots[0].centerX - this.slots[0].built.widthWorld / 2 - 28;
    const maxElev = Math.max(
      ...this.slots.map((sl) => sl.built.pack.manifest.bounds_m.terrain_max_y_m),
      3500,
    );
    const tickStepM = s.exag < 1.5 ? 1000 : 500;
    const startTick =
      s.align === 'absolute'
        ? Math.ceil(this.tableFloorM / tickStepM) * tickStepM
        : this.tableFloorM;
    const maxTick = Math.ceil(maxElev / tickStepM) * tickStepM;
    const polePts = [
      new THREE.Vector3(leftX, floorWorld, 0),
      new THREE.Vector3(leftX, maxTick * WORLD_SCALE * s.exag, 0),
    ];
    const pole = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(polePts),
      new THREE.LineBasicMaterial({ color: light ? 0x334155 : 0x64748b }),
    );
    this.towerGroup.add(pole);

    for (let elev = startTick; elev <= maxTick; elev += tickStepM) {
      const y = elev * WORLD_SCALE * s.exag;
      const tick = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(leftX - 3, y, 0),
          new THREE.Vector3(leftX + 3, y, 0),
        ]),
        new THREE.LineBasicMaterial({ color: light ? 0x0284c7 : 0x38bdf8 }),
      );
      this.towerGroup.add(tick);

      const anchor = document.createElement('div');
      anchor.style.pointerEvents = 'none';
      const tag = document.createElement('div');
      tag.className = 'tower-tick tabular';
      tag.style.whiteSpace = 'nowrap';
      if (light) {
        tag.style.color = '#1e293b';
        tag.style.border = '1px solid rgba(30, 41, 59, 0.2)';
        tag.style.fontWeight = '600';
      }
      const rel = elev - this.tableFloorM;
      tag.textContent =
        s.align === 'absolute'
          ? fmtElevM(elev, s.units, s.lang)
          : `+${fmtElevM(rel, s.units, s.lang)}`;
      anchor.appendChild(tag);
      const obj = new CSS2DObject(anchor);
      obj.position.set(leftX - 6, y, 0);
      this.towerGroup.add(obj);
      this.towerTicks.push({
        obj,
        inner: tag,
        elevM: elev,
        lastVisible: null,
        lastShiftX: Number.NaN,
      });
    }
  }

  private focusSlot(idx: number): void {
    const sl = this.slots[idx];
    if (!sl || !this.camera || !this.controls) return;
    const m = sl.built.pack.manifest;
    const radius = Math.max(sl.built.widthWorld, sl.built.depthWorld) * 0.85;
    const midY =
      ((m.bounds_m.terrain_min_y_m + m.bounds_m.terrain_max_y_m) * 0.5) *
        WORLD_SCALE *
        store.state.exag +
      sl.targetY;
    const endTarget = new THREE.Vector3(sl.centerX, midY, 0);
    const endPos = new THREE.Vector3(
      sl.centerX,
      midY + Math.max(radius * 0.75, 18),
      Math.max(radius * 1.45, 28),
    );
    this.animateCamera(endPos, endTarget);
  }

  private focusOverview(instant = false): void {
    if (!this.camera || !this.controls || this.slots.length === 0) return;
    const first = this.slots[0];
    const last = this.slots[this.slots.length - 1];
    const leftEdge = first.centerX - first.built.widthWorld / 2 - 42;
    const rightEdge = last.centerX + last.built.widthWorld / 2 + 24;
    const spanX = rightEdge - leftEdge;
    const midX = (leftEdge + rightEdge) * 0.5;
    const maxD = Math.max(...this.slots.map((sl) => sl.built.depthWorld));
    const avgMidY =
      (this.slots.reduce(
        (acc, sl) =>
          acc +
          ((sl.built.pack.manifest.bounds_m.terrain_min_y_m +
            sl.built.pack.manifest.bounds_m.terrain_max_y_m) *
            0.5) *
            WORLD_SCALE *
            store.state.exag +
          sl.targetY,
        0,
      ) /
        this.slots.length) ||
      20;

    const vFovRad = (this.camera.fov * Math.PI) / 180;
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * Math.max(this.camera.aspect, 0.8));
    const fitXDist = (spanX * 0.59) / Math.tan(hFovRad / 2);
    const dist = Math.max(fitXDist, maxD * 1.65, 80);
    const endTarget = new THREE.Vector3(midX, avgMidY, 0);
    const endPos = new THREE.Vector3(midX, avgMidY + dist * 0.42, dist * 1.02);
    if (instant) {
      this.camera.position.copy(endPos);
      this.controls.target.copy(endTarget);
      this.controls.update();
    } else {
      this.animateCamera(endPos, endTarget);
    }
  }

  private setCameraPreset(preset: 'top' | 'profile'): void {
    if (!this.camera || !this.controls || this.slots.length === 0) return;
    const tgt = this.controls.target.clone();
    const d = Math.max(this.camera.position.distanceTo(tgt), 80);
    if (preset === 'top') {
      this.animateCamera(new THREE.Vector3(tgt.x, tgt.y + d * 1.15, tgt.z + 0.1), tgt);
    } else {
      this.animateCamera(new THREE.Vector3(tgt.x, tgt.y + 4, tgt.z + d * 1.1), tgt);
    }
  }

  private animateCamera(endPos: THREE.Vector3, endTarget: THREE.Vector3): void {
    if (!this.camera || !this.controls) return;
    this.cameraAnim = {
      startPos: this.camera.position.clone(),
      endPos,
      startTarget: this.controls.target.clone(),
      endTarget,
      t0: performance.now(),
      dur: 550,
    };
  }

  private mountHud(): void {
    const hud = this.root.querySelector<HTMLElement>('#c3d-hud')!;
    hud.innerHTML = `
      <div class="hud-group">
        <div class="seg-mini">
          <button data-align="absolute" id="hud-align-abs"></button>
          <button data-align="base" id="hud-align-base"></button>
        </div>
        <label class="hud-slider" id="hud-exag-lbl">
          <span>Exag. <strong class="tabular" id="hud-exag-readout"></strong></span>
          <input type="range" min="1.0" max="2.5" step="0.1" id="hud-exag" />
        </label>
        <div class="seg-mini">
          <button data-orient="optimal" id="hud-orient-opt"></button>
          <button data-orient="north" id="hud-orient-north"></button>
        </div>
      </div>
      <div class="hud-group">
        <button class="pill-toggle" id="hud-snow-toggle">
          ❄ <span id="hud-snow-name"></span>: <strong class="tabular" id="hud-snow-readout"></strong>
        </button>
        <input type="range" class="snow-slider hidden" min="800" max="3500" step="50" id="hud-snow-val" />
        <select class="hud-select" id="hud-colorby">
          <option value="difficulty"></option>
          <option value="slope"></option>
          <option value="linear_audit"></option>
          <option value="snowmaking"></option>
        </select>
        <select class="hud-select" id="hud-terrain">
          <option value="alpine_topo"></option>
          <option value="aspect"></option>
          <option value="hypsometry"></option>
        </select>
        <button class="pill-toggle" id="hud-lifts"></button>
        <button class="pill-toggle" id="hud-dag"></button>
        <button class="pill-btn" id="hud-cam-all">⊞</button>
        <button class="pill-btn" id="hud-cam-top">⬇</button>
        <button class="pill-btn" id="hud-cam-prof">↔</button>
      </div>
    `;

    hud.querySelectorAll<HTMLButtonElement>('[data-align]').forEach((b) => {
      b.onclick = () => store.update({ align: b.dataset.align as 'absolute' | 'base' });
    });

    const exagSlider = hud.querySelector<HTMLInputElement>('#hud-exag');
    exagSlider?.addEventListener('input', () => {
      store.update({ exag: Number(exagSlider.value) }, { syncUrl: false });
    });
    exagSlider?.addEventListener('change', () => {
      store.syncUrl(false);
    });

    hud.querySelectorAll<HTMLButtonElement>('[data-orient]').forEach((b) => {
      b.onclick = () => store.update({ orient: b.dataset.orient as 'optimal' | 'north' });
    });

    hud.querySelector('#hud-snow-toggle')?.addEventListener('click', () => {
      this.toggleSnowline(!store.state.snowlineEnabled);
    });

    const snowSlider = hud.querySelector<HTMLInputElement>('#hud-snow-val');
    snowSlider?.addEventListener('input', () => {
      store.update({ snowlineM: Number(snowSlider.value) }, { syncUrl: false });
    });
    snowSlider?.addEventListener('change', () => {
      store.syncUrl(false);
    });

    hud.querySelector<HTMLSelectElement>('#hud-colorby')?.addEventListener('change', (e) => {
      store.update({ colorBy: (e.target as HTMLSelectElement).value as PisteColorMode });
    });
    hud.querySelector<HTMLSelectElement>('#hud-terrain')?.addEventListener('change', (e) => {
      store.update({ terrainMode: (e.target as HTMLSelectElement).value as TerrainRenderMode });
    });
    hud.querySelector('#hud-lifts')?.addEventListener('click', () => {
      store.update({ showLifts: !store.state.showLifts }, { syncUrl: false });
    });
    hud.querySelector('#hud-dag')?.addEventListener('click', () => {
      store.update({ showDagChain: !store.state.showDagChain }, { syncUrl: false });
    });
    hud.querySelector('#hud-cam-all')?.addEventListener('click', () => this.focusOverview());
    hud.querySelector('#hud-cam-top')?.addEventListener('click', () => this.setCameraPreset('top'));
    hud.querySelector('#hud-cam-prof')?.addEventListener('click', () => this.setCameraPreset('profile'));

    this.hudMounted = true;
  }

  private renderHud(): void {
    if (!this.hudMounted) this.mountHud();
    const s = store.state;
    const fr = s.lang === 'fr';
    const hud = this.root.querySelector<HTMLElement>('#c3d-hud')!;

    const alignAbs = hud.querySelector<HTMLButtonElement>('#hud-align-abs')!;
    const alignBase = hud.querySelector<HTMLButtonElement>('#hud-align-base')!;
    alignAbs.textContent = t(s.lang, 'align_absolute');
    alignBase.textContent = t(s.lang, 'align_base');
    alignAbs.title = alignBase.title = fr ? 'Touche A' : 'Key A';
    alignAbs.classList.toggle('active', s.align === 'absolute');
    alignBase.classList.toggle('active', s.align === 'base');

    const exagLbl = hud.querySelector<HTMLElement>('#hud-exag-lbl')!;
    exagLbl.title = fr ? 'Exagération verticale' : 'Vertical exaggeration';
    const exagReadout = hud.querySelector<HTMLElement>('#hud-exag-readout')!;
    exagReadout.textContent = `${s.exag.toFixed(1)}×`;
    const exagInput = hud.querySelector<HTMLInputElement>('#hud-exag')!;
    if (document.activeElement !== exagInput) exagInput.value = String(s.exag);

    const orientOpt = hud.querySelector<HTMLButtonElement>('#hud-orient-opt')!;
    const orientNorth = hud.querySelector<HTMLButtonElement>('#hud-orient-north')!;
    orientOpt.textContent = t(s.lang, 'orient_optimal');
    orientNorth.textContent = t(s.lang, 'orient_north');
    orientOpt.classList.toggle('active', s.orient === 'optimal');
    orientNorth.classList.toggle('active', s.orient === 'north');

    const snowToggle = hud.querySelector<HTMLButtonElement>('#hud-snow-toggle')!;
    snowToggle.classList.toggle('active-ice', s.snowlineEnabled);
    snowToggle.title = fr ? 'Touche S' : 'Key S';
    hud.querySelector<HTMLElement>('#hud-snow-name')!.textContent = t(s.lang, 'snowline_label');
    hud.querySelector<HTMLElement>('#hud-snow-readout')!.textContent = s.snowlineEnabled
      ? fmtElevM(s.snowlineM, s.units, s.lang)
      : 'OFF';

    const snowInput = hud.querySelector<HTMLInputElement>('#hud-snow-val')!;
    snowInput.classList.toggle('hidden', !s.snowlineEnabled);
    snowInput.setAttribute('aria-label', t(s.lang, 'snowline_label'));
    if (document.activeElement !== snowInput) snowInput.value = String(s.snowlineM);

    const colorSel = hud.querySelector<HTMLSelectElement>('#hud-colorby')!;
    colorSel.setAttribute('aria-label', fr ? 'Coloration des pistes' : 'Run coloring');
    colorSel.options[0].textContent = t(s.lang, 'color_difficulty');
    colorSel.options[1].textContent = t(s.lang, 'color_slope');
    colorSel.options[2].textContent = t(s.lang, 'color_linear_audit');
    colorSel.options[3].textContent = t(s.lang, 'color_snowmaking');
    colorSel.value = s.colorBy;

    const terrSel = hud.querySelector<HTMLSelectElement>('#hud-terrain')!;
    terrSel.setAttribute('aria-label', fr ? 'Rendu du terrain' : 'Terrain shading');
    terrSel.options[0].textContent = t(s.lang, 'terrain_alpine_topo');
    terrSel.options[1].textContent = t(s.lang, 'terrain_aspect');
    terrSel.options[2].textContent = t(s.lang, 'terrain_hypsometry');
    terrSel.value = s.terrainMode;

    const liftsBtn = hud.querySelector<HTMLButtonElement>('#hud-lifts')!;
    liftsBtn.textContent = t(s.lang, 'lifts_toggle');
    liftsBtn.title = fr ? 'Touche L' : 'Key L';
    liftsBtn.classList.toggle('active', s.showLifts);

    const dagBtn = hud.querySelector<HTMLButtonElement>('#hud-dag')!;
    dagBtn.textContent = `⚡ ${t(s.lang, 'dag_toggle')}`;
    dagBtn.classList.toggle('active-rose', s.showDagChain);

    const camAll = hud.querySelector<HTMLButtonElement>('#hud-cam-all')!;
    camAll.title = fr ? 'Touche 0 / F · Vue globale' : 'Key 0 / F · Overview';
    camAll.setAttribute('aria-label', fr ? 'Vue globale' : 'Overview');
    const camTop = hud.querySelector<HTMLButtonElement>('#hud-cam-top')!;
    camTop.title = fr ? 'Touche T · Vue du dessus' : 'Key T · Top-down view';
    camTop.setAttribute('aria-label', fr ? 'Vue du dessus' : 'Top-down view');
    const camProf = hud.querySelector<HTMLButtonElement>('#hud-cam-prof')!;
    camProf.title = fr ? 'Touche P · Vue de profil' : 'Key P · Profile view';
    camProf.setAttribute('aria-label', fr ? 'Vue de profil' : 'Profile view');
  }

  private renderScaleBanner(): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const el = this.root.querySelector<HTMLElement>('#c3d-scale-banner')!;
    if (this.slots.length === 0) {
      el.innerHTML = '';
      return;
    }
    const spans = this.slots.map((sl) => sl.built.pack.manifest.bounds_m.width_x_m);
    const maxS = Math.max(...spans);
    const minS = Math.max(1, Math.min(...spans));
    const ratio = maxS / minS;

    const gridSquareText =
      s.units === 'imperial'
        ? fr
          ? '1 carreau = 0,62 mi (1 km)'
          : '1 square = 0.62 mi (1 km)'
        : s.units === 'dual'
          ? fr
            ? '1 carreau = 1 km (0,62 mi)'
            : '1 square = 1 km (0.62 mi)'
          : fr
            ? '1 carreau = 1 km'
            : '1 square = 1 km';

    const scalePrefix = fr ? 'Échelle 1:1' : '1:1 Scale';
    const hintHtml =
      ratio >= 3
        ? `<span class="scale-alert">${
            fr
              ? `Rapport largeur ×${ratio.toFixed(1)} · Touches 1–${this.slots.length} pour zoomer`
              : `Width ratio ×${ratio.toFixed(1)} · Keys 1–${this.slots.length} to focus`
          }</span>`
        : `<span class="muted">${
            fr
              ? `Touches 1–${this.slots.length} Focus · 0 Vue globale · A Alt/Base · S Neige`
              : `Keys 1–${this.slots.length} Focus · 0 Overview · A Elev/Base · S Snowline`
          }</span>`;

    el.innerHTML = `
      <span>📐 <strong>${scalePrefix}</strong> · ${gridSquareText} · Exag. ${s.exag.toFixed(1)}×</span>
      ${hintHtml}
    `;
  }

  private renderLegend(): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';
    const el = this.root.querySelector<HTMLElement>('#c3d-legend')!;
    if (this.slots.length === 0) {
      el.innerHTML = '';
      return;
    }

    let runLegend = '';
    if (s.colorBy === 'slope') {
      runLegend = `
        <span class="leg-item"><i style="background:#38bdf8"></i>&lt;10°</span>
        <span class="leg-item"><i style="background:#34d399"></i>10–18°</span>
        <span class="leg-item"><i style="background:#facc15"></i>18–26°</span>
        <span class="leg-item"><i style="background:#fb923c"></i>26–35°</span>
        <span class="leg-item"><i style="background:#ec4899"></i>&gt;35°</span>
      `;
    } else if (s.colorBy === 'linear_audit') {
      runLegend = `
        <span class="leg-item"><i style="background:#38bdf8"></i>${fr ? '100 % utile' : '100% effective'}</span>
        <span class="leg-item"><i style="background:#a855f7"></i>${fr ? 'Tronçon partagé (dédoublonné)' : 'Shared overlap (deduplicated)'}</span>
        <span class="leg-item"><i style="background:#f59e0b"></i>${fr ? 'Liaison / Catwalk (<3,5°)' : 'Catwalk / Connector (<3.5°)'}</span>
      `;
    } else if (s.colorBy === 'snowmaking') {
      runLegend = `
        <span class="leg-item"><i style="background:#38d9ff"></i>${fr ? 'Neige de culture' : 'Snowmaking'}</span>
        <span class="leg-item"><i style="background:#6b7280"></i>${fr ? 'Neige naturelle' : 'Natural snow'}</span>
      `;
    } else {
      const blackSwatchStyle = light
        ? 'background:#cbd5e1;box-shadow:0 0 0 1px rgba(15,23,42,0.55)'
        : 'background:#e2e8f0';
      runLegend = `
        <span class="leg-item"><i style="background:#22c55e"></i>${fr ? 'Vert' : 'Green'}</span>
        <span class="leg-item"><i style="background:#3b82f6"></i>${fr ? 'Bleu' : 'Blue'}</span>
        <span class="leg-item"><i style="background:#ef4444"></i>${fr ? 'Rouge' : 'Red'}</span>
        <span class="leg-item"><i style="${blackSwatchStyle}"></i>${fr ? 'Noir' : 'Black'}</span>
        <span class="leg-item"><i style="background:#eab308"></i>Freeride</span>
      `;
    }

    const aspectLegend =
      s.terrainMode === 'aspect'
        ? `
          <span class="muted" style="opacity:0.45">|</span>
          <span class="leg-item"><i style="background:${light ? '#0284c7' : '#33adeb'};height:7px"></i>${fr ? 'Nord' : 'N'}</span>
          <span class="leg-item"><i style="background:${light ? '#94a3b8' : '#525f70'};height:7px"></i>${fr ? 'E / O' : 'E / W'}</span>
          <span class="leg-item"><i style="background:${light ? '#d97706' : '#d67830'};height:7px"></i>${fr ? 'Sud' : 'S'}</span>
        `
        : '';

    el.innerHTML = `${runLegend}${aspectLegend}`;
  }

  private renderRightPanel(): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';
    const panel = this.root.querySelector<HTMLElement>('#c3d-panel')!;
    if (s.compareSlugs.length === 0) {
      panel.innerHTML = `
        <div class="panel-block">
          <h4>${fr ? 'Table 1:1 prête' : '1:1 Table Ready'}</h4>
          <p class="muted">${
            fr
              ? 'Choisissez un duel pré-configuré ou épinglez jusqu’à 4 domaines depuis la Bible (Ctrl+K).'
              : 'Pick a preset duel or pin up to 4 domains from the Bible (Ctrl+K).'
          }</p>
        </div>
      `;
      return;
    }

    const baseSurf =
      this.slots[0]?.built.pack.manifest.metrics.surface.groomed_surface_3d_ha || 1;
    const readyCount = s.catalog.filter((e) => e.has_3d_pack).length;

    const snowBlock =
      s.snowlineEnabled && this.slots.length > 0
        ? `
      <div class="panel-block snow-live-card">
        <h4>❄ ${fr ? 'Survie au-dessus de' : 'Surviving above'} ${fmtElevM(s.snowlineM, s.units, s.lang)}</h4>
        ${this.slots
          .map((sl) => {
            const surv = computeAboveSnowline(
              sl.built.pack.manifest.metrics.hypsometry_bins,
              s.snowlineM,
            );
            const col = slotColor(sl.slotIndex, light);
            return `
              <div class="surv-row">
                <div class="surv-head">
                  <span><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                  <strong class="tabular">${fmtPct(surv.survivingSurfacePct, s.lang, 0)}</strong>
                </div>
                <div class="surv-bar"><span style="width:${surv.survivingSurfacePct}%;background:${col}"></span></div>
                <div class="surv-sub tabular">${fmtAreaHa(surv.survivingSurfaceHa, s.units, s.lang)} · ${fmtLengthKm(surv.survivingLinearKm, s.units, s.lang)}</div>
              </div>
            `;
          })
          .join('')}
      </div>
    `
        : '';

    const missingHtml =
      this.missingPacks.size > 0
        ? `
      <div class="panel-block warn-card" style="background:var(--bg-elevated);border:1px solid var(--amber);border-radius:9px;padding:10px">
        <h4 style="color:var(--amber)">${
          fr ? 'Packs 3D non pré-exportés' : '3D Packs Not Pre-Exported'
        }</h4>
        <p class="muted" style="font-size:11.5px;margin:0 0 8px">
          ${
            !s.health.on_demand_3d
              ? fr
                ? `Sur la version web, ${fmtNumber(readyCount, s.lang)} domaines phares ont une maquette 3D prête.`
                : `On the web atlas, ${fmtNumber(readyCount, s.lang)} flagship domains have pre-built 3D dioramas.`
              : fr
                ? 'Échec du chargement de ces packs 3D.'
                : 'Failed to load these 3D packs.'
          }
        </p>
        ${Array.from(this.missingPacks.keys())
          .map((slug) => {
            const entryName = s.catalogBySlug.get(slug)?.name ?? slug;
            return `
            <div class="missing-row" style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px">
              <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${entryName}</strong>
              <button class="btn-secondary btn-xs" data-rem="${slug}">${t(s.lang, 'remove')}</button>
            </div>
          `;
          })
          .join('')}
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">
          <button class="btn-primary btn-xs" id="c3d-missing-browse">🏔 ${t(s.lang, 'browse_3d_ready')} (${fmtNumber(readyCount, s.lang)})</button>
          ${
            s.compareSlugs.length >= 2
              ? `<button class="btn-secondary btn-xs" id="c3d-missing-versus">📊 ${t(s.lang, 'dock_versus')}</button>`
              : ''
          }
        </div>
        <details style="margin-top:8px;font-size:11px;color:var(--text-muted)">
          <summary style="cursor:pointer">${fr ? 'Export local CLI' : 'Local CLI export'}</summary>
          <code style="display:block;margin-top:4px;word-break:break-all">snowline export-3d --domains ${Array.from(this.missingPacks.keys()).join(',')}</code>
        </details>
      </div>`
        : '';

    panel.innerHTML = `
      ${snowBlock}
      ${missingHtml}
      <div class="panel-block">
        <h4>${fr ? 'Maquettes sur la table (1:1)' : 'Dioramas on Table (1:1)'}</h4>
        <div class="slot-cards">
          ${this.slots
            .map((sl, i) => {
              const m = sl.built.pack.manifest;
              const col = slotColor(sl.slotIndex, light);
              const txtCol = slotTextColor(light);
              const ratio = m.metrics.surface.groomed_surface_3d_ha / baseSurf;
              return `
                <div class="mini-diorama-card" style="border-left: 3px solid ${col}">
                  <div class="mdc-head">
                    <button class="mdc-title" data-focus-idx="${i}">
                      <span class="slot-dot" style="background:${col};color:${txtCol}">${SLOT_LABELS[sl.slotIndex]}</span>
                      ${m.name}
                    </button>
                    <button class="btn-ghost btn-xs" data-explore-slug="${sl.slug}" title="${fr ? 'Explorer en solo 3D' : 'Explore Solo 3D'}">Solo ↗</button>
                  </div>
                  <div class="mdc-grid tabular">
                    <div><span>${fr ? 'Surf. damée' : 'Groomed surf.'}</span><strong>${fmtAreaHa(m.metrics.surface.groomed_surface_3d_ha, s.units, s.lang)}</strong></div>
                    <div><span>${fr ? 'Terrain actif' : 'Active terrain'}</span><strong>${fmtAreaHa(m.metrics.surface.active_terrain_ha, s.units, s.lang)}</strong></div>
                    <div><span>${fr ? (s.units === 'imperial' ? 'Miles utiles' : 'Km utiles') : s.units === 'imperial' ? 'Eff. 3D mi' : 'Eff. 3D length'}</span><strong>${fmtLengthKm(m.metrics.linear.effective_linear_3d_m / 1000, s.units, s.lang)}</strong></div>
                    <div><span>${fr ? 'Déniv. DAG' : 'Cont. drop'}</span><strong>${fmtElevM(m.metrics.continuous_vertical_drop.drop_m, s.units, s.lang)}</strong></div>
                    <div><span>${fr ? 'Altitude' : 'Elevation'}</span><strong>${fmtElevRangeM(m.bounds_m.skiable_min_y_m, m.bounds_m.skiable_max_y_m, s.units, s.lang)}</strong></div>
                    <div><span>Ratio vs A</span><strong>×${ratio.toFixed(2)}</strong></div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
        ${
          this.slots.length < 4
            ? `<button class="btn-secondary btn-sm" id="c3d-add-more" style="width:100%;margin-top:10px">+ ${
                fr ? 'Ajouter une maquette (Ctrl+K)' : 'Add a diorama (Ctrl+K)'
              }</button>`
            : ''
        }
      </div>
    `;

    panel.querySelectorAll<HTMLButtonElement>('[data-focus-idx]').forEach((b) => {
      b.onclick = () => this.focusSlot(Number(b.dataset.focusIdx));
    });
    panel.querySelectorAll<HTMLButtonElement>('[data-explore-slug]').forEach((b) => {
      b.onclick = () => store.navigate('explore', b.dataset.exploreSlug!);
    });
    panel.querySelectorAll<HTMLButtonElement>('[data-rem]').forEach((b) => {
      b.onclick = () => store.toggleCompareSlug(b.dataset.rem!);
    });
    panel.querySelector('#c3d-missing-browse')?.addEventListener('click', () => {
      store.update({ onlyWith3D: true, route: 'bible' }, { pushHistory: true });
    });
    panel.querySelector('#c3d-missing-versus')?.addEventListener('click', () => {
      store.navigate('versus');
    });
    panel.querySelector('#c3d-add-more')?.addEventListener('click', () => {
      store.openCommandPalette('add');
    });
  }

  private renderEmptyPresets(host: HTMLElement): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const readyCount = s.catalog.filter((e) => e.has_3d_pack).length;
    host.innerHTML = `
      <div class="empty-duels-box">
        <h2>🏔 ${fr ? 'Table Comparative 3D à l’Échelle 1:1' : '1:1 Metric 3D Diorama Table'}</h2>
        <p>${
          fr
            ? 'Comparez jusqu’à 4 domaines skiables côte à côte sur le même plateau métrique, sans déformation d’échelle.'
            : 'Compare up to 4 ski domains side-by-side on a shared true-scale metric table.'
        }</p>
        <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:12px">
          <button class="btn-primary btn-sm" id="c3d-empty-add">🔍 ${fr ? 'Ajouter des domaines (Ctrl+K)' : 'Add domains (Ctrl+K)'}</button>
          ${
            !s.health.on_demand_3d && readyCount > 0
              ? `<button class="btn-secondary btn-sm" id="c3d-empty-browse">🏔 ${t(s.lang, 'browse_3d_ready')} (${fmtNumber(readyCount, s.lang)})</button>`
              : ''
          }
        </div>
        <div class="preset-duel-grid">
          ${PRESET_DUELS.map(
            (d) => `
            <button class="duel-card" data-duel="${d.id}">
              <strong>${fr ? d.titleFr : d.titleEn}</strong>
              <span>${fr ? d.subtitleFr : d.subtitleEn}</span>
            </button>
          `,
          ).join('')}
        </div>
      </div>
    `;
    host.querySelector('#c3d-empty-add')?.addEventListener('click', () => {
      store.openCommandPalette('add');
    });
    host.querySelector('#c3d-empty-browse')?.addEventListener('click', () => {
      store.update({ onlyWith3D: true, route: 'bible' }, { pushHistory: true });
    });
    host.querySelectorAll<HTMLButtonElement>('[data-duel]').forEach((b) => {
      b.onclick = () => {
        const duel = PRESET_DUELS.find((d) => d.id === b.dataset.duel);
        if (duel) store.openCompare3D(duel.slugs, duel.snowlineM);
      };
    });
  }

  private renderAllMissingState(host: HTMLElement, slugs: string[]): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const readyCount = s.catalog.filter((e) => e.has_3d_pack).length;
    const totalCount = s.catalog.length;
    const names = slugs.map((slug) => s.catalogBySlug.get(slug)?.name ?? slug).join(', ');

    host.innerHTML = `
      <div class="empty-duels-box">
        <h2>🏔 ${
          !s.health.on_demand_3d
            ? fr
              ? 'Maquette 3D non pré-exportée sur la démo web'
              : '3D Dioramas Not Pre-Exported on Web Demo'
            : fr
              ? 'Impossible de charger ces maquettes 3D'
              : 'Could Not Load These 3D Dioramas'
        }</h2>
        <p class="muted" style="margin:6px 0 14px">
          ${
            !s.health.on_demand_3d
              ? fr
                ? `<strong>${names}</strong> ne fait pas encore partie des ${fmtNumber(readyCount, s.lang)} packs 3D pré-générés sur le web. Les ${fmtNumber(totalCount, s.lang)} domaines restent 100 % comparables en Face-à-Face 2D, ou lancez un duel 3D prêt ci-dessous :`
                : `<strong>${names}</strong> is not among the ${fmtNumber(readyCount, s.lang)} pre-exported 3D packs on the web demo yet. All ${fmtNumber(totalCount, s.lang)} domains remain fully comparable in 2D Head-to-Head, or jump into a 3D-ready preset below:`
              : fr
                ? `Impossible de charger le relief 3D pour <strong>${names}</strong>. Vérifiez la connexion au serveur local ou essayez un duel pré-configuré.`
                : `Failed to load 3D terrain data for <strong>${names}</strong>. Check your local server or try a preset duel below.`
          }
        </p>
        <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px">
          <button class="btn-primary btn-sm" id="c3d-miss-browse">🏔 ${t(s.lang, 'browse_3d_ready')} (${fmtNumber(readyCount, s.lang)})</button>
          ${
            slugs.length >= 2
              ? `<button class="btn-secondary btn-sm" id="c3d-miss-versus">📊 ${t(s.lang, 'open_versus_2d')}</button>`
              : ''
          }
          <button class="btn-secondary btn-sm" id="c3d-miss-add">🔍 ${fr ? 'Choisir d’autres domaines' : 'Pick other domains'}</button>
        </div>
        <div class="preset-duel-grid">
          ${PRESET_DUELS.map(
            (d) => `
            <button class="duel-card" data-duel="${d.id}">
              <strong>${fr ? d.titleFr : d.titleEn}</strong>
              <span>${fr ? d.subtitleFr : d.subtitleEn}</span>
            </button>
          `,
          ).join('')}
        </div>
      </div>
    `;

    host.querySelector('#c3d-miss-browse')?.addEventListener('click', () => {
      store.update({ onlyWith3D: true, route: 'bible' }, { pushHistory: true });
    });
    host.querySelector('#c3d-miss-versus')?.addEventListener('click', () => {
      store.navigate('versus');
    });
    host.querySelector('#c3d-miss-add')?.addEventListener('click', () => {
      store.openCommandPalette('add');
    });
    host.querySelectorAll<HTMLButtonElement>('[data-duel]').forEach((b) => {
      b.onclick = () => {
        const duel = PRESET_DUELS.find((d) => d.id === b.dataset.duel);
        if (duel) store.openCompare3D(duel.slugs, duel.snowlineM);
      };
    });
  }

  private updateLoadingBanner(): void {
    const el = this.root.querySelector<HTMLElement>('#c3d-loading');
    if (!el) return;
    if (this.loadingSlugs.size === 0) {
      el.innerHTML = '';
      return;
    }
    const s = store.state;
    const names = Array.from(this.loadingSlugs)
      .map((slug) => s.catalogBySlug.get(slug)?.name ?? slug)
      .join(', ');
    el.innerHTML = `<div class="loading-pill"><span class="spinner"></span> ${
      s.lang === 'fr'
        ? `Chargement du relief & assemblage 3D : ${names}…`
        : `Loading 3D terrain & assembling dioramas: ${names}…`
    }</div>`;
  }

  private clearDioramas(): void {
    this.clearGridAndTower();
    for (const sl of this.slots) {
      sl.built.root.remove(sl.labelObj);
      sl.labelObj.element.remove();
      this.scene.remove(sl.built.root);
      sl.built.dispose();
    }
    this.slots = [];
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.unsub?.();
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('keydown', this.onKeyBound);
    this.clearDioramas();
    this.controls?.dispose();
    this.renderer?.dispose();
  }
}
