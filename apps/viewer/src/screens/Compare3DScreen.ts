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
  fmtLengthKm,
  SLOT_COLORS,
  SLOT_LABELS,
} from '../units';

interface DioramaSlot {
  slug: string;
  slotIndex: number;
  built: BuiltDiorama;
  labelObj: CSS2DObject;
  targetY: number;
  currentY: number;
  centerX: number;
}

export class Compare3DScreen {
  private root: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private labelRenderer: CSS2DRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private slots: DioramaSlot[] = [];
  private gridGroup = new THREE.Group();
  private towerGroup = new THREE.Group();
  private snowPlane: THREE.Mesh | null = null;
  private rafId = 0;
  private loadedSlugKey = '';
  private tableFloorM = 0;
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

    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch {
      host.innerHTML = `
        <div class="empty-state">
          <h3>WebGL2 indisponible</h3>
          <p>Votre navigateur ne supporte pas WebGL2. Basculez vers le Face-à-Face analytique 2D.</p>
          <button class="btn-primary" id="fallback-versus">Ouvrir Face-à-Face 2D</button>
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

    // Subtle studio lighting for side skirts
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const dir = new THREE.DirectionalLight(0xffffff, 0.9);
    dir.position.set(200, 350, 180);
    this.scene.add(dir);

    this.scene.add(this.gridGroup);
    this.scene.add(this.towerGroup);

    // Translucent ice-blue Snowline cutting plane
    const planeGeo = new THREE.PlaneGeometry(1400, 600);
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
      // Smooth 450 ms animation for vertical alignment shift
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
      }
    };
    tick();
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

    this.renderHud();
    this.renderLegend();
    this.renderRightPanel();

    const slugKey = s.compareSlugs.join(',');
    if (forceReload || slugKey !== this.loadedSlugKey) {
      this.loadedSlugKey = slugKey;
      void this.loadDioramas(s.compareSlugs);
    } else {
      this.applyVisualUpdates();
    }
  }

  private async loadDioramas(slugs: string[]): Promise<void> {
    this.clearDioramas();
    this.missingPacks.clear();
    this.loadingSlugs.clear();

    const emptyHost = this.root.querySelector<HTMLElement>('#c3d-empty')!;
    if (slugs.length === 0) {
      this.renderEmptyPresets(emptyHost);
      this.renderRightPanel();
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
      this.renderRightPanel();
      return;
    }

    const minTerr = Math.min(...ok.map((x) => x.pack!.manifest.bounds_m.terrain_min_y_m));
    this.tableFloorM = Math.max(0, Math.floor((minTerr - 200) / 500) * 500);
    const floorWorld = this.tableFloorM * WORLD_SCALE * s.exag;

    const widths = ok.map((x) => x.pack!.manifest.bounds_m.width_x_m * WORLD_SCALE);
    const avgW = widths.reduce((a, b) => a + b, 0) / widths.length;
    const gap = Math.max(24, avgW * 0.24); // >= 2.4 km gap so 2D labels never collide
    const totalW = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, ok.length - 1);

    let xCursor = -totalW / 2;
    for (let i = 0; i < ok.length; i++) {
      const { slug, idx, pack } = ok[i];
      const w = widths[i];
      const centerX = xCursor + w / 2;
      xCursor += w + gap;

      const built = buildDiorama(pack!, SLOT_COLORS[idx], {
        exag: s.exag,
        floorYWorld: floorWorld,
        colorBy: s.colorBy,
        terrainMode: s.terrainMode,
        lightTheme: s.theme === 'topo_light',
        snowlineEnabled: s.snowlineEnabled,
        snowlineM: s.snowlineM,
      });

      built.root.position.set(centerX, 0, 0);
      this.scene.add(built.root);

      // Floating CSS2D architectural label always readable even at x45 scale shock!
      const div = document.createElement('div');
      div.className = 'diorama-label';
      div.style.setProperty('--slot-color', SLOT_COLORS[idx]);
      div.innerHTML = `
        <span class="slot-dot" style="background:${SLOT_COLORS[idx]}">${SLOT_LABELS[idx]}</span>
        <span class="dl-name">${pack!.manifest.name}</span>
        <span class="dl-stat tabular">${fmtAreaHa(pack!.manifest.metrics.surface.groomed_surface_3d_ha, s.units, s.lang)}</span>
        <button class="dl-btn" data-focus="${i}" title="Touche ${i + 1}">◎</button>
        <button class="dl-btn" data-go-explore="${slug}" title="Explorer solo">↗</button>
      `;
      div.querySelector<HTMLButtonElement>('[data-focus]')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.focusSlot(i);
      });
      div.querySelector<HTMLButtonElement>('[data-go-explore]')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        store.navigate('explore', slug);
      });

      const labelObj = new CSS2DObject(div);
      const topY = pack!.manifest.bounds_m.terrain_max_y_m * WORLD_SCALE * s.exag + 8 + (i % 2) * 10;
      labelObj.position.set(0, topY, 0);
      built.root.add(labelObj);

      this.slots.push({
        slug,
        slotIndex: idx,
        built,
        labelObj,
        targetY: 0,
        currentY: 0,
        centerX,
      });
    }

    this.applyVisualUpdates();
    this.rebuildGridAndTower(totalW);
    this.focusOverview(true);
    this.renderRightPanel();
    this.renderScaleBanner();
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

      // Orientation: Optimal vs North Up
      const bearingRad =
        s.orient === 'optimal' ? ((m.recommended_bearing_deg || 0) * Math.PI) / 180 : 0;
      sl.built.contentGroup.rotation.y = -bearingRad;

      // Vertical Alignment target Y (absolute = 0; base aligned = shift skiable_min to tableFloorM)
      sl.targetY =
        s.align === 'absolute'
          ? 0
          : (this.tableFloorM - m.bounds_m.skiable_min_y_m) * WORLD_SCALE * s.exag;

      sl.labelObj.position.y =
        m.bounds_m.terrain_max_y_m * WORLD_SCALE * s.exag + 8 + (sl.slotIndex % 2) * 10;
    }

    if (this.snowPlane) {
      this.snowPlane.visible = s.snowlineEnabled && this.slots.length > 0;
      this.snowPlane.position.y = s.snowlineM * WORLD_SCALE * s.exag;
    }

    if (this.slots.length > 0) {
      const totalSpan =
        this.slots[this.slots.length - 1].centerX -
        this.slots[0].centerX +
        this.slots[0].built.widthWorld / 2 +
        this.slots[this.slots.length - 1].built.widthWorld / 2;
      this.rebuildGridAndTower(totalSpan);
    }
  }

  private clearGridAndTower(): void {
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

    // 1 km metric ground grid (10 units = 1 km)
    const size = Math.ceil((Math.max(totalSpanWorld, 200) + 120) / 50) * 50;
    const divisions = Math.round(size / 10); // 10 units = 1 km!
    const grid = new THREE.GridHelper(
      size,
      divisions,
      light ? 0x94a3b8 : 0x334155,
      light ? 0xdbe0e8 : 0x1e293b,
    );
    grid.position.y = floorWorld - 0.08;
    this.gridGroup.add(grid);

    // Vertical 500 m Elevation Tower on left side
    const leftX =
      this.slots[0].centerX - this.slots[0].built.widthWorld / 2 - 28;
    const maxElev = Math.max(
      ...this.slots.map((sl) => sl.built.pack.manifest.bounds_m.terrain_max_y_m),
      3500,
    );
    const maxTick = Math.ceil(maxElev / 500) * 500;
    const polePts = [
      new THREE.Vector3(leftX, floorWorld, 0),
      new THREE.Vector3(leftX, maxTick * WORLD_SCALE * s.exag, 0),
    ];
    const pole = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(polePts),
      new THREE.LineBasicMaterial({ color: light ? 0x475569 : 0x64748b }),
    );
    this.towerGroup.add(pole);

    for (let elev = this.tableFloorM; elev <= maxTick; elev += 500) {
      const y = elev * WORLD_SCALE * s.exag;
      const tick = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(leftX - 3, y, 0),
          new THREE.Vector3(leftX + 3, y, 0),
        ]),
        new THREE.LineBasicMaterial({ color: 0x38bdf8 }),
      );
      this.towerGroup.add(tick);

      const tag = document.createElement('div');
      tag.className = 'tower-tick tabular';
      const rel = elev - this.tableFloorM;
      tag.textContent =
        s.align === 'absolute'
          ? fmtElevM(elev, s.units, s.lang)
          : `+${fmtElevM(rel, s.units, s.lang)}`;
      const obj = new CSS2DObject(tag);
      obj.position.set(leftX - 8, y, 0);
      this.towerGroup.add(obj);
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
    // Include left elevation tower (-42 units) and right label padding (+24 units) in framing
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

  private renderHud(): void {
    const s = store.state;
    const hud = this.root.querySelector<HTMLElement>('#c3d-hud')!;
    hud.innerHTML = `
      <div class="hud-group">
        <div class="seg-mini">
          <button class="${s.align === 'absolute' ? 'active' : ''}" data-align="absolute" title="Touche A">${t(s.lang, 'align_absolute')}</button>
          <button class="${s.align === 'base' ? 'active' : ''}" data-align="base" title="Touche A">${t(s.lang, 'align_base')}</button>
        </div>
        <label class="hud-slider">
          <span>Exag. <strong class="tabular">${s.exag.toFixed(1)}×</strong></span>
          <input type="range" min="1.0" max="2.5" step="0.1" value="${s.exag}" id="hud-exag" />
        </label>
        <div class="seg-mini">
          <button class="${s.orient === 'optimal' ? 'active' : ''}" data-orient="optimal">${t(s.lang, 'orient_optimal')}</button>
          <button class="${s.orient === 'north' ? 'active' : ''}" data-orient="north">${t(s.lang, 'orient_north')}</button>
        </div>
      </div>
      <div class="hud-group">
        <button class="pill-toggle ${s.snowlineEnabled ? 'active-ice' : ''}" id="hud-snow-toggle" title="Touche S">
          ❄ ${t(s.lang, 'snowline_label')}: <strong class="tabular">${s.snowlineEnabled ? fmtElevM(s.snowlineM, s.units, s.lang) : 'OFF'}</strong>
        </button>
        ${
          s.snowlineEnabled
            ? `<input type="range" class="snow-slider" min="800" max="3500" step="50" value="${s.snowlineM}" id="hud-snow-val" />`
            : ''
        }
        <select class="hud-select" id="hud-colorby">
          <option value="difficulty" ${s.colorBy === 'difficulty' ? 'selected' : ''}>${t(s.lang, 'color_difficulty')}</option>
          <option value="slope" ${s.colorBy === 'slope' ? 'selected' : ''}>${t(s.lang, 'color_slope')}</option>
          <option value="linear_audit" ${s.colorBy === 'linear_audit' ? 'selected' : ''}>${t(s.lang, 'color_linear_audit')}</option>
          <option value="snowmaking" ${s.colorBy === 'snowmaking' ? 'selected' : ''}>${t(s.lang, 'color_snowmaking')}</option>
        </select>
        <select class="hud-select" id="hud-terrain">
          <option value="alpine_topo" ${s.terrainMode === 'alpine_topo' ? 'selected' : ''}>${t(s.lang, 'terrain_alpine_topo')}</option>
          <option value="aspect" ${s.terrainMode === 'aspect' ? 'selected' : ''}>${t(s.lang, 'terrain_aspect')}</option>
          <option value="hypsometry" ${s.terrainMode === 'hypsometry' ? 'selected' : ''}>${t(s.lang, 'terrain_hypsometry')}</option>
        </select>
        <button class="pill-toggle ${s.showLifts ? 'active' : ''}" id="hud-lifts" title="Touche L">${t(s.lang, 'lifts_toggle')}</button>
        <button class="pill-toggle ${s.showDagChain ? 'active-rose' : ''}" id="hud-dag">⚡ ${t(s.lang, 'dag_toggle')}</button>
        <button class="pill-btn" id="hud-cam-all" title="Touche 0 / F">⊞</button>
        <button class="pill-btn" id="hud-cam-top" title="Touche T">⬇</button>
        <button class="pill-btn" id="hud-cam-prof" title="Touche P">↔</button>
      </div>
    `;

    hud.querySelectorAll<HTMLButtonElement>('[data-align]').forEach((b) => {
      b.onclick = () => store.update({ align: b.dataset.align as 'absolute' | 'base' });
    });
    hud.querySelector<HTMLInputElement>('#hud-exag')?.addEventListener('input', (e) => {
      store.update({ exag: Number((e.target as HTMLInputElement).value) });
    });
    hud.querySelectorAll<HTMLButtonElement>('[data-orient]').forEach((b) => {
      b.onclick = () => store.update({ orient: b.dataset.orient as 'optimal' | 'north' });
    });
    hud.querySelector('#hud-snow-toggle')?.addEventListener('click', () => {
      this.toggleSnowline(!store.state.snowlineEnabled);
    });
    hud.querySelector<HTMLInputElement>('#hud-snow-val')?.addEventListener('input', (e) => {
      store.update({ snowlineM: Number((e.target as HTMLInputElement).value) });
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
  }

  private renderScaleBanner(): void {
    const s = store.state;
    const el = this.root.querySelector<HTMLElement>('#c3d-scale-banner')!;
    if (this.slots.length === 0) {
      el.innerHTML = '';
      return;
    }
    const spans = this.slots.map((sl) => sl.built.pack.manifest.bounds_m.width_x_m);
    const maxS = Math.max(...spans);
    const minS = Math.max(1, Math.min(...spans));
    const ratio = maxS / minS;
    el.innerHTML = `
      <span>📐 <strong>Échelle 1:1</strong> · 1 carreau = 1 km · Exag. ${s.exag.toFixed(1)}×</span>
      ${
        ratio >= 3
          ? `<span class="scale-alert">Rapport largeur ×${ratio.toFixed(1)} · Touches 1–${this.slots.length} pour zoomer</span>`
          : `<span class="muted">Touches 1–${this.slots.length} Focus · 0 Vue globale · A Alt/Base · S Neige</span>`
      }
    `;
  }

  private renderLegend(): void {
    const s = store.state;
    const el = this.root.querySelector<HTMLElement>('#c3d-legend')!;
    if (this.slots.length === 0) {
      el.innerHTML = '';
      return;
    }
    if (s.colorBy === 'slope') {
      el.innerHTML = `
        <span class="leg-item"><i style="background:#38bdf8"></i>&lt;10°</span>
        <span class="leg-item"><i style="background:#34d399"></i>10–18°</span>
        <span class="leg-item"><i style="background:#facc15"></i>18–26°</span>
        <span class="leg-item"><i style="background:#fb923c"></i>26–35°</span>
        <span class="leg-item"><i style="background:#ec4899"></i>&gt;35°</span>
      `;
    } else if (s.colorBy === 'linear_audit') {
      el.innerHTML = `
        <span class="leg-item"><i style="background:#38bdf8"></i>100% utile</span>
        <span class="leg-item"><i style="background:#a855f7"></i>Tronçon partagé (dédoublonné)</span>
        <span class="leg-item"><i style="background:#f59e0b"></i>Liaison / Catwalk (&lt;3.5°)</span>
      `;
    } else if (s.colorBy === 'snowmaking') {
      el.innerHTML = `
        <span class="leg-item"><i style="background:#38d9ff"></i>Neige de culture</span>
        <span class="leg-item"><i style="background:#6b7280"></i>Neige naturelle</span>
      `;
    } else {
      el.innerHTML = `
        <span class="leg-item"><i style="background:#22c55e"></i>Vert</span>
        <span class="leg-item"><i style="background:#3b82f6"></i>Bleu</span>
        <span class="leg-item"><i style="background:#ef4444"></i>Rouge</span>
        <span class="leg-item"><i style="background:#e2e8f0"></i>Noir</span>
        <span class="leg-item"><i style="background:#eab308"></i>Freeride</span>
      `;
    }
  }

  private renderRightPanel(): void {
    const s = store.state;
    const panel = this.root.querySelector<HTMLElement>('#c3d-panel')!;
    if (s.compareSlugs.length === 0) {
      panel.innerHTML = `
        <div class="panel-block">
          <h4>${s.lang === 'fr' ? 'Table 1:1 prête' : '1:1 Table Ready'}</h4>
          <p class="muted">${
            s.lang === 'fr'
              ? 'Choisissez un duel pré-configuré ou épinglez jusqu’à 4 domaines depuis la Bible (Ctrl+K).'
              : 'Pick a preset duel or pin up to 4 domains from the Bible (Ctrl+K).'
          }</p>
        </div>
      `;
      return;
    }

    const baseSurf =
      this.slots[0]?.built.pack.manifest.metrics.surface.groomed_surface_3d_ha || 1;

    const snowBlock = s.snowlineEnabled
      ? `
      <div class="panel-block snow-live-card">
        <h4>❄ ${s.lang === 'fr' ? 'Survie au-dessus de' : 'Surviving above'} ${fmtElevM(s.snowlineM, s.units, s.lang)}</h4>
        ${this.slots
          .map((sl) => {
            const surv = computeAboveSnowline(
              sl.built.pack.manifest.metrics.hypsometry_bins,
              s.snowlineM,
            );
            const col = SLOT_COLORS[sl.slotIndex];
            return `
              <div class="surv-row">
                <div class="surv-head">
                  <span><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                  <strong class="tabular">${surv.survivingSurfacePct.toFixed(0)} %</strong>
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
      <div class="panel-block warn-card">
        <h4>${s.lang === 'fr' ? 'Packs 3D non pré-exportés' : 'Missing 3D Packs'}</h4>
        ${Array.from(this.missingPacks.keys())
          .map(
            (slug) => `
          <div class="missing-row">
            <strong>${slug}</strong>
            <code>snowline export-3d --domains ${slug}</code>
            <button class="btn-ghost btn-xs" data-rem="${slug}">Retirer</button>
          </div>
        `,
          )
          .join('')}
      </div>`
        : '';

    panel.innerHTML = `
      ${snowBlock}
      ${missingHtml}
      <div class="panel-block">
        <h4>${s.lang === 'fr' ? 'Maquettes sur la table (1:1)' : 'Dioramas on Table (1:1)'}</h4>
        <div class="slot-cards">
          ${this.slots
            .map((sl, i) => {
              const m = sl.built.pack.manifest;
              const col = SLOT_COLORS[sl.slotIndex];
              const ratio = m.metrics.surface.groomed_surface_3d_ha / baseSurf;
              return `
                <div class="mini-diorama-card" style="border-left: 3px solid ${col}">
                  <div class="mdc-head">
                    <button class="mdc-title" data-focus-idx="${i}">
                      <span class="slot-dot" style="background:${col}">${SLOT_LABELS[sl.slotIndex]}</span>
                      ${m.name}
                    </button>
                    <button class="btn-ghost btn-xs" data-explore-slug="${sl.slug}">Solo ↗</button>
                  </div>
                  <div class="mdc-grid tabular">
                    <div><span>Surf. damée</span><strong>${fmtAreaHa(m.metrics.surface.groomed_surface_3d_ha, s.units, s.lang)}</strong></div>
                    <div><span>Terrain actif</span><strong>${fmtAreaHa(m.metrics.surface.active_terrain_ha, s.units, s.lang)}</strong></div>
                    <div><span>Km utiles</span><strong>${fmtLengthKm(m.metrics.linear.effective_linear_3d_m / 1000, s.units, s.lang)}</strong></div>
                    <div><span>Déniv. DAG</span><strong>${fmtElevM(m.metrics.continuous_vertical_drop.drop_m, s.units, s.lang)}</strong></div>
                    <div><span>Altitude</span><strong>${fmtElevM(m.bounds_m.skiable_min_y_m, s.units, s.lang)}–${fmtElevM(m.bounds_m.skiable_max_y_m, s.units, s.lang)}</strong></div>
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
                s.lang === 'fr' ? 'Ajouter une maquette (Ctrl+K)' : 'Add a diorama (Ctrl+K)'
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
    panel.querySelector('#c3d-add-more')?.addEventListener('click', () => {
      store.update({ commandPaletteOpen: true }, { syncUrl: false });
    });
  }

  private renderEmptyPresets(host: HTMLElement): void {
    const s = store.state;
    host.innerHTML = `
      <div class="empty-duels-box">
        <h2>🏔 ${s.lang === 'fr' ? 'Table Comparative 3D à l’Échelle 1:1' : '1:1 Metric 3D Diorama Table'}</h2>
        <p>${
          s.lang === 'fr'
            ? 'Comparez jusqu’à 4 domaines skiables côte à côte sur le même plateau métrique, sans déformation d’échelle.'
            : 'Compare up to 4 ski domains side-by-side on a shared true-scale metric table.'
        }</p>
        <div class="preset-duel-grid">
          ${PRESET_DUELS.map(
            (d) => `
            <button class="duel-card" data-duel="${d.id}">
              <strong>${s.lang === 'fr' ? d.titleFr : d.titleEn}</strong>
              <span>${s.lang === 'fr' ? d.subtitleFr : d.subtitleEn}</span>
            </button>
          `,
          ).join('')}
        </div>
      </div>
    `;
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
    el.innerHTML = `<div class="loading-pill"><span class="spinner"></span> Extraction relief Terrarium & assemblage 3D : ${Array.from(this.loadingSlugs).join(', ')}…</div>`;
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
