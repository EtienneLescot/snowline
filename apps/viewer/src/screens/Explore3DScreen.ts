// Screen 3: `/explore/:slug` — Solo 3D Explorer, Run Picking & Bidirectional 2D↔3D Profile (`REQ-UX-06`).

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { load3DPack } from '../api';
import { countryFlag, t } from '../i18n';
import { computeAboveSnowline } from '../scoring';
import {
  store,
  type PisteColorMode,
  type TerrainRenderMode,
} from '../state';
import { buildDiorama, WORLD_SCALE, type BuiltDiorama } from '../three/dioramaBuilder';
import type { Loaded3DPack, VectorRun3D } from '../types';
import {
  fmtAreaHa,
  fmtElevM,
  fmtLengthKm,
  fmtPct,
  fmtSlopeDeg,
  fmtSnowCm,
  fmtTempC,
  fmtVtmh,
} from '../units';

export class Explore3DScreen {
  private root: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private diorama: BuiltDiorama | null = null;
  private selectedRunLine: THREE.Line | null = null;
  private cursorBeacon: THREE.Mesh | null = null;
  private snowPlane: THREE.Mesh | null = null;
  private pack: Loaded3DPack | null = null;
  private selectedRun: VectorRun3D | null = null;
  private inspectorTab: 'summary' | 'runs' | 'hypso' = 'summary';
  private runFilter = '';
  private currentSlug = '';
  private rafId = 0;
  private pointerDownPos = { x: 0, y: 0 };
  private unsub: (() => void) | null = null;
  private onResizeBound = () => this.handleResize();

  constructor(root: HTMLElement) {
    this.root = root;
    this.mountLayout();
    this.initWebGL();
    this.syncFromStore(true);
    this.unsub = store.subscribe(() => {
      if (store.state.route === 'explore') {
        this.syncFromStore(false);
      }
    });
    window.addEventListener('resize', this.onResizeBound);
  }

  private mountLayout(): void {
    this.root.innerHTML = `
      <div class="explore-layout">
        <div class="explore-left">
          <div class="hud-top" id="exp-hud"></div>
          <div class="exp-canvas-host" id="exp-canvas-host">
            <div class="c3d-loading-banner" id="exp-loading"></div>
            <div class="exp-pick-hint" id="exp-pick-hint"></div>
          </div>
          <div class="profile-drawer hidden" id="exp-profile-drawer"></div>
        </div>
        <aside class="explore-inspector" id="exp-inspector"></aside>
      </div>
    `;
  }

  private initWebGL(): void {
    const host = this.root.querySelector<HTMLElement>('#exp-canvas-host')!;
    const w = host.clientWidth || 820;
    const h = host.clientHeight || 560;

    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      host.innerHTML = `<div class="empty-state">WebGL2 indisponible</div>`;
      return;
    }

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    host.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.5, 3000);
    this.camera.position.set(0, 120, 180);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.49;

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const dir = new THREE.DirectionalLight(0xffffff, 0.9);
    dir.position.set(160, 300, 140);
    this.scene.add(dir);

    // 3D glowing beacon synchronized with 2D elevation profile hover!
    this.cursorBeacon = new THREE.Mesh(
      new THREE.SphereGeometry(1.1, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
    );
    this.cursorBeacon.visible = false;
    this.scene.add(this.cursorBeacon);

    const pGeo = new THREE.PlaneGeometry(800, 800);
    pGeo.rotateX(-Math.PI / 2);
    this.snowPlane = new THREE.Mesh(
      pGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.snowPlane.visible = false;
    this.scene.add(this.snowPlane);

    // Screen-space accurate run picking on click (ignoring drags)
    this.renderer.domElement.addEventListener('pointerdown', (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    });
    this.renderer.domElement.addEventListener('pointerup', (e) => {
      const dist = Math.hypot(
        e.clientX - this.pointerDownPos.x,
        e.clientY - this.pointerDownPos.y,
      );
      if (dist < 6) this.pickRunAtClientXY(e.clientX, e.clientY);
    });

    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      this.controls?.update();
      if (this.renderer && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }
    };
    tick();
  }

  private handleResize(): void {
    const host = this.root.querySelector<HTMLElement>('#exp-canvas-host');
    if (!host || !this.renderer || !this.camera) return;
    const w = host.clientWidth || 800;
    const h = host.clientHeight || 500;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private syncFromStore(force: boolean): void {
    const s = store.state;
    this.scene.background = new THREE.Color(s.theme === 'topo_light' ? 0xf1f0ea : 0x0b1017);
    this.renderHud();
    if (force || s.exploreSlug !== this.currentSlug) {
      this.currentSlug = s.exploreSlug;
      this.selectedRun = null;
      void this.loadSoloPack(s.exploreSlug);
    } else if (this.diorama && this.pack) {
      this.applyVisuals();
      this.renderInspector();
      this.renderProfileDrawer();
    }
  }

  private async loadSoloPack(slug: string): Promise<void> {
    if (this.diorama) {
      this.scene.remove(this.diorama.root);
      this.diorama.dispose();
      this.diorama = null;
    }
    this.clearSelectedRunVisual();
    this.pack = null;
    this.renderProfileDrawer();

    const loadEl = this.root.querySelector<HTMLElement>('#exp-loading')!;
    loadEl.innerHTML = `<div class="loading-pill"><span class="spinner"></span> Chargement maquette 3D : ${slug}…</div>`;

    try {
      const pack = await load3DPack(slug, store.state.health);
      if (store.state.exploreSlug !== slug) return;
      this.pack = pack;
      loadEl.innerHTML = '';

      const s = store.state;
      const floorM = Math.max(0, pack.manifest.bounds_m.terrain_min_y_m - 120);
      this.diorama = buildDiorama(pack, '#38bdf8', {
        exag: s.exag,
        floorYWorld: floorM * WORLD_SCALE * s.exag,
        colorBy: s.colorBy,
        terrainMode: s.terrainMode,
        lightTheme: s.theme === 'topo_light',
        snowlineEnabled: s.snowlineEnabled,
        snowlineM: s.snowlineM,
      });
      this.scene.add(this.diorama.root);
      this.applyVisuals();

      // Frame camera cleanly onto the mountain
      if (this.camera && this.controls) {
        const b = pack.manifest.bounds_m;
        const midY = ((b.terrain_min_y_m + b.terrain_max_y_m) * 0.5) * WORLD_SCALE * s.exag;
        const r = Math.max(this.diorama.widthWorld, this.diorama.depthWorld) * 0.85;
        this.controls.target.set(0, midY, 0);
        this.camera.position.set(r * 0.35, midY + Math.max(r * 0.72, 24), Math.max(r * 1.15, 36));
        this.controls.update();
      }

      const hint = this.root.querySelector<HTMLElement>('#exp-pick-hint');
      if (hint) {
        hint.textContent =
          s.lang === 'fr'
            ? 'Cliquez sur une piste 3D pour afficher son profil altimétrique synchronisé'
            : 'Click any 3D run to inspect its synced elevation profile';
      }
      this.renderHud();
      this.renderInspector();
    } catch {
      loadEl.innerHTML = `
        <div class="empty-state">
          <h3>Maquette 3D indisponible pour « ${slug} »</h3>
          <p>En mode statique, générez ce pack via <code>snowline export-3d --domains ${slug}</code> ou lancez <code>snowline serve</code>.</p>
          <button class="btn-secondary" id="exp-back-bible">← Retour à la Bible</button>
        </div>`;
      loadEl.querySelector('#exp-back-bible')?.addEventListener('click', () => store.navigate('bible'));
    }
  }

  private applyVisuals(): void {
    if (!this.diorama || !this.pack) return;
    const s = store.state;
    const b = this.pack.manifest.bounds_m;
    const floorM = Math.max(0, b.terrain_min_y_m - 120);
    this.diorama.updateVerticalExaggeration(s.exag, floorM * WORLD_SCALE * s.exag);
    this.diorama.updateTerrainStyle(s.terrainMode, s.theme === 'topo_light', s.snowlineEnabled, s.snowlineM);
    this.diorama.updateRunColors(s.colorBy, s.snowlineEnabled, s.snowlineM);
    this.diorama.liftsLines.visible = s.showLifts;
    if (this.diorama.dagLine) this.diorama.dagLine.visible = s.showDagChain;

    if (this.snowPlane) {
      this.snowPlane.visible = s.snowlineEnabled;
      this.snowPlane.position.y = s.snowlineM * WORLD_SCALE * s.exag;
    }
    if (this.selectedRun) this.highlightRun3D(this.selectedRun);
  }

  private pickRunAtClientXY(clientX: number, clientY: number): void {
    if (!this.pack || !this.camera || !this.renderer) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const exag = store.state.exag;

    let bestRun: VectorRun3D | null = null;
    let bestDistPx = 14; // 14 px screen-space snap tolerance
    const v = new THREE.Vector3();

    for (const run of this.pack.vectors.runs) {
      const pts = run.points;
      const n = pts.length / 3;
      let prevX = 0;
      let prevY = 0;
      let hasPrev = false;
      for (let i = 0; i < n; i++) {
        v.set(pts[i * 3] * WORLD_SCALE, pts[i * 3 + 1] * WORLD_SCALE * exag, pts[i * 3 + 2] * WORLD_SCALE);
        v.project(this.camera);
        if (v.z > 1) {
          hasPrev = false;
          continue;
        }
        const sx = (v.x * 0.5 + 0.5) * rect.width;
        const sy = (-v.y * 0.5 + 0.5) * rect.height;
        if (hasPrev) {
          const d = distPointToSeg2D(px, py, prevX, prevY, sx, sy);
          if (d < bestDistPx) {
            bestDistPx = d;
            bestRun = run;
          }
        }
        prevX = sx;
        prevY = sy;
        hasPrev = true;
      }
    }

    if (bestRun) {
      this.selectRun(bestRun);
    }
  }

  private selectRun(run: VectorRun3D): void {
    this.selectedRun = run;
    this.highlightRun3D(run);
    this.renderProfileDrawer();
    window.setTimeout(() => this.handleResize(), 20);
  }

  private highlightRun3D(run: VectorRun3D): void {
    this.clearSelectedRunVisual();
    const exag = store.state.exag;
    const pts = run.points;
    const n = pts.length / 3;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = pts[i * 3] * WORLD_SCALE;
      pos[i * 3 + 1] = (pts[i * 3 + 1] + 5.0) * WORLD_SCALE * exag;
      pos[i * 3 + 2] = pts[i * 3 + 2] * WORLD_SCALE;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
    this.selectedRunLine = new THREE.Line(geo, mat);
    this.scene.add(this.selectedRunLine);
    if (this.diorama) {
      (this.diorama.runsLines.material as THREE.LineBasicMaterial).opacity = 0.42;
    }
  }

  private clearSelectedRunVisual(): void {
    if (this.selectedRunLine) {
      this.scene.remove(this.selectedRunLine);
      this.selectedRunLine.geometry.dispose();
      (this.selectedRunLine.material as THREE.Material).dispose();
      this.selectedRunLine = null;
    }
    if (this.cursorBeacon) this.cursorBeacon.visible = false;
    if (this.diorama) {
      (this.diorama.runsLines.material as THREE.LineBasicMaterial).opacity = 0.95;
    }
  }

  private renderProfileDrawer(): void {
    const drawer = this.root.querySelector<HTMLElement>('#exp-profile-drawer')!;
    const s = store.state;
    const run = this.selectedRun;
    if (!run) {
      drawer.classList.add('hidden');
      drawer.innerHTML = '';
      return;
    }
    drawer.classList.remove('hidden');

    // Compute cumulative 2D distance & elevations along the selected run
    const pts = run.points;
    const n = pts.length / 3;
    const samples: { d: number; elev: number; x: number; y: number; z: number }[] = [];
    let cumD = 0;
    for (let i = 0; i < n; i++) {
      const x = pts[i * 3];
      const y = pts[i * 3 + 1];
      const z = pts[i * 3 + 2];
      if (i > 0) {
        cumD += Math.hypot(x - pts[(i - 1) * 3], z - pts[(i - 1) * 3 + 2]);
      }
      samples.push({ d: cumD, elev: y, x, y, z });
    }
    const maxD = Math.max(cumD, 1);
    const minE = Math.min(...samples.map((p) => p.elev)) - 15;
    const maxE = Math.max(...samples.map((p) => p.elev)) + 15;
    const spanE = Math.max(maxE - minE, 10);

    const W = 760;
    const H = 104;
    const poly = samples
      .map((p) => `${((p.d / maxD) * W).toFixed(1)},${(H - ((p.elev - minE) / spanE) * H).toFixed(1)}`)
      .join(' ');
    const areaPoly = `0,${H} ${poly} ${W},${H}`;

    drawer.innerHTML = `
      <div class="profile-head">
        <div>
          <strong>${run.name ?? run.ref_code ?? 'Piste sans nom'}</strong>
          <span class="profile-meta tabular">
            ${run.difficulty_raw} ·
            ${fmtLengthKm(run.length_3d_m / 1000, s.units, s.lang)} (utile ${Math.round(run.overlap_factor * 100)}%) ·
            Déniv. ${fmtElevM(run.vertical_drop_m, s.units, s.lang)} ·
            Pente moy. ${fmtSlopeDeg(run.slope_mean_deg, s.lang)} / max 50m ${fmtSlopeDeg(run.slope_max_50m_deg, s.lang, true)}
          </span>
        </div>
        <div class="profile-live-readout tabular" id="prof-readout">
          ${s.lang === 'fr' ? 'Survolez le profil pour déplacer le curseur 3D' : 'Hover profile to glide 3D cursor'}
        </div>
        <button class="btn-ghost btn-sm" id="prof-close">×</button>
      </div>
      <svg class="profile-svg" id="prof-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="profGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.45"/>
            <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.03"/>
          </linearGradient>
        </defs>
        <polygon points="${areaPoly}" fill="url(#profGrad)" />
        <polyline points="${poly}" fill="none" stroke="#38bdf8" stroke-width="2.2" />
        <line id="prof-vline" x1="0" y1="0" x2="0" y2="${H}" stroke="#f8fafc" stroke-dasharray="3 3" opacity="0" />
        <circle id="prof-dot" cx="0" cy="0" r="4.5" fill="#38bdf8" stroke="#fff" stroke-width="1.5" opacity="0" />
      </svg>
    `;

    drawer.querySelector('#prof-close')?.addEventListener('click', () => {
      this.selectedRun = null;
      this.clearSelectedRunVisual();
      this.renderProfileDrawer();
      window.setTimeout(() => this.handleResize(), 20);
    });

    const svg = drawer.querySelector<SVGSVGElement>('#prof-svg')!;
    const vline = drawer.querySelector<SVGLineElement>('#prof-vline')!;
    const dot = drawer.querySelector<SVGCircleElement>('#prof-dot')!;
    const readout = drawer.querySelector<HTMLElement>('#prof-readout')!;

    svg.addEventListener('mousemove', (ev) => {
      const rect = svg.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const targetD = frac * maxD;
      let idx = 0;
      while (idx < samples.length - 1 && samples[idx + 1].d < targetD) idx++;
      const a = samples[idx];
      const b = samples[Math.min(idx + 1, samples.length - 1)];
      const segLen = Math.max(b.d - a.d, 1e-6);
      const tLerp = Math.max(0, Math.min(1, (targetD - a.d) / segLen));
      const ix = a.x + (b.x - a.x) * tLerp;
      const iy = a.y + (b.y - a.y) * tLerp;
      const iz = a.z + (b.z - a.z) * tLerp;

      const svgX = frac * W;
      const svgY = H - ((iy - minE) / spanE) * H;
      vline.setAttribute('x1', String(svgX));
      vline.setAttribute('x2', String(svgX));
      vline.setAttribute('opacity', '0.7');
      dot.setAttribute('cx', String(svgX));
      dot.setAttribute('cy', String(svgY));
      dot.setAttribute('opacity', '1');

      if (this.cursorBeacon) {
        this.cursorBeacon.visible = true;
        this.cursorBeacon.position.set(
          ix * WORLD_SCALE,
          (iy + 6.0) * WORLD_SCALE * store.state.exag,
          iz * WORLD_SCALE,
        );
      }
      const localSlope = Math.atan2(Math.abs(a.elev - b.elev), segLen) * (180 / Math.PI);
      readout.textContent = `${(targetD / 1000).toFixed(2)} km · ${fmtElevM(iy, s.units, s.lang)} · Pente ${fmtSlopeDeg(localSlope, s.lang, true)}`;
    });

    svg.addEventListener('mouseleave', () => {
      vline.setAttribute('opacity', '0');
      dot.setAttribute('opacity', '0');
      if (this.cursorBeacon) this.cursorBeacon.visible = false;
    });
  }

  private renderHud(): void {
    const s = store.state;
    const hud = this.root.querySelector<HTMLElement>('#exp-hud')!;
    const entry = s.catalogBySlug.get(s.exploreSlug);
    const title = this.pack?.manifest.name ?? entry?.name ?? s.exploreSlug;
    const flags = (this.pack?.manifest.countries ?? entry?.countries ?? []).map(countryFlag).join(' ');
    const pinned = s.compareSlugs.includes(s.exploreSlug);

    hud.innerHTML = `
      <div class="hud-group">
        <button class="btn-ghost btn-sm" id="exp-back">← Bible</button>
        <strong class="exp-title">${flags} ${title}</strong>
        <button class="pill-toggle ${pinned ? 'active' : ''}" id="exp-pin">
          ${pinned ? '✓ Épinglé' : '+ Comparer'}
        </button>
      </div>
      <div class="hud-group">
        <label class="hud-slider">
          <span>Exag. <strong class="tabular">${s.exag.toFixed(1)}×</strong></span>
          <input type="range" min="1.0" max="2.5" step="0.1" value="${s.exag}" id="exp-exag" />
        </label>
        <button class="pill-toggle ${s.snowlineEnabled ? 'active-ice' : ''}" id="exp-snow">
          ❄ ${s.snowlineEnabled ? fmtElevM(s.snowlineM, s.units, s.lang) : 'Neige'}
        </button>
        ${
          s.snowlineEnabled
            ? `<input type="range" class="snow-slider" min="800" max="3500" step="50" value="${s.snowlineM}" id="exp-snow-val" />`
            : ''
        }
        <select class="hud-select" id="exp-colorby">
          <option value="difficulty" ${s.colorBy === 'difficulty' ? 'selected' : ''}>${t(s.lang, 'color_difficulty')}</option>
          <option value="slope" ${s.colorBy === 'slope' ? 'selected' : ''}>${t(s.lang, 'color_slope')}</option>
          <option value="linear_audit" ${s.colorBy === 'linear_audit' ? 'selected' : ''}>${t(s.lang, 'color_linear_audit')}</option>
          <option value="snowmaking" ${s.colorBy === 'snowmaking' ? 'selected' : ''}>${t(s.lang, 'color_snowmaking')}</option>
        </select>
        <select class="hud-select" id="exp-terrain">
          <option value="alpine_topo" ${s.terrainMode === 'alpine_topo' ? 'selected' : ''}>${t(s.lang, 'terrain_alpine_topo')}</option>
          <option value="aspect" ${s.terrainMode === 'aspect' ? 'selected' : ''}>${t(s.lang, 'terrain_aspect')}</option>
          <option value="hypsometry" ${s.terrainMode === 'hypsometry' ? 'selected' : ''}>${t(s.lang, 'terrain_hypsometry')}</option>
        </select>
        <button class="pill-toggle ${s.showDagChain ? 'active-rose' : ''}" id="exp-dag">⚡ Max Drop</button>
      </div>
    `;

    hud.querySelector('#exp-back')?.addEventListener('click', () => store.navigate('bible'));
    hud.querySelector('#exp-pin')?.addEventListener('click', () => store.toggleCompareSlug(s.exploreSlug));
    hud.querySelector<HTMLInputElement>('#exp-exag')?.addEventListener('input', (e) => {
      store.update({ exag: Number((e.target as HTMLInputElement).value) });
    });
    hud.querySelector('#exp-snow')?.addEventListener('click', () => {
      store.update({ snowlineEnabled: !s.snowlineEnabled });
    });
    hud.querySelector<HTMLInputElement>('#exp-snow-val')?.addEventListener('input', (e) => {
      store.update({ snowlineM: Number((e.target as HTMLInputElement).value) });
    });
    hud.querySelector<HTMLSelectElement>('#exp-colorby')?.addEventListener('change', (e) => {
      store.update({ colorBy: (e.target as HTMLSelectElement).value as PisteColorMode });
    });
    hud.querySelector<HTMLSelectElement>('#exp-terrain')?.addEventListener('change', (e) => {
      store.update({ terrainMode: (e.target as HTMLSelectElement).value as TerrainRenderMode });
    });
    hud.querySelector('#exp-dag')?.addEventListener('click', () => {
      store.update({ showDagChain: !s.showDagChain }, { syncUrl: false });
    });
  }

  private renderInspector(): void {
    const host = this.root.querySelector<HTMLElement>('#exp-inspector')!;
    const s = store.state;
    if (!this.pack) {
      host.innerHTML = `<div class="panel-block muted">Chargement de la fiche…</div>`;
      return;
    }

    const man = this.pack.manifest;
    const m = man.metrics;
    const runs = this.pack.vectors.runs;

    host.innerHTML = `
      <div class="seg-tabs">
        <button class="seg-tab ${this.inspectorTab === 'summary' ? 'active' : ''}" data-itab="summary">Synthèse</button>
        <button class="seg-tab ${this.inspectorTab === 'runs' ? 'active' : ''}" data-itab="runs">Pistes (${runs.length})</button>
        <button class="seg-tab ${this.inspectorTab === 'hypso' ? 'active' : ''}" data-itab="hypso">Hypso &amp; Neige</button>
      </div>
      <div class="inspector-body" id="exp-ibody"></div>
    `;

    host.querySelectorAll<HTMLButtonElement>('[data-itab]').forEach((b) => {
      b.onclick = () => {
        this.inspectorTab = b.dataset.itab as 'summary' | 'runs' | 'hypso';
        this.renderInspector();
      };
    });

    const body = host.querySelector<HTMLElement>('#exp-ibody')!;

    if (this.inspectorTab === 'summary') {
      const slSurv = s.snowlineEnabled
        ? computeAboveSnowline(m.hypsometry_bins, s.snowlineM)
        : null;
      body.innerHTML = `
        <div class="kpi-grid tabular">
          <div class="kpi-card"><span>Surface damée 3D</span><strong>${fmtAreaHa(m.surface.groomed_surface_3d_ha, s.units, s.lang)}</strong><small>Snowline-Surf v1</small></div>
          <div class="kpi-card"><span>Terrain actif</span><strong>${fmtAreaHa(m.surface.active_terrain_ha, s.units, s.lang)}</strong><small>Pentes 4°–55°</small></div>
          <div class="kpi-card"><span>Km utiles 3D</span><strong>${fmtLengthKm(m.linear.effective_linear_3d_m / 1000, s.units, s.lang)}</strong><small>Dédoubl. -${(m.linear.duplicate_overlap_ratio * 100).toFixed(0)}%</small></div>
          <div class="kpi-card"><span>Dénivelé continu</span><strong>${fmtElevM(m.continuous_vertical_drop.drop_m, s.units, s.lang)}</strong><small>Amplitude ${fmtElevM(m.vertical_amplitude_m, s.units, s.lang)}</small></div>
          <div class="kpi-card"><span>Altitude P50</span><strong>${fmtElevM(m.elevation_p50_m, s.units, s.lang)}</strong><small>${fmtPct(m.pct_above_2000m, s.lang)} &gt; 2000 m</small></div>
          <div class="kpi-card"><span>Pente P90 / Max</span><strong>${fmtSlopeDeg(m.slopes.weighted_p90_slope_deg, s.lang)}</strong><small>Max 50m: ${fmtSlopeDeg(m.slopes.max_50m_slope_deg, s.lang)}</small></div>
        </div>
        ${
          slSurv
            ? `<div class="snow-live-card" style="margin-top:10px">
                <strong>❄ Au-dessus de ${fmtElevM(s.snowlineM, s.units, s.lang)} :</strong>
                <span class="tabular">${slSurv.survivingSurfacePct.toFixed(0)}% surface (${fmtAreaHa(slSurv.survivingSurfaceHa, s.units, s.lang)})</span>
              </div>`
            : ''
        }
        <div class="panel-block" style="margin-top:12px">
          <h4>Remontées &amp; Débit (VTMH)</h4>
          <div class="kv-list tabular">
            <div><span>Total remontées</span><strong>${m.lifts.total_count}</strong></div>
            <div><span>Part rapides / débrayables</span><strong>${fmtPct(m.lifts.pct_fast_lifts, s.lang)}</strong></div>
            <div><span>Puissance VTMH</span><strong>${fmtVtmh(m.lifts.total_vtmh, s.lang)}</strong></div>
            <div><span>Surface / remontée</span><strong>${fmtAreaHa(m.lifts.groomed_ha_per_lift, s.units, s.lang)}</strong></div>
            <div><span>Neige de culture</span><strong>${fmtPct(m.linear.snowmaking_ratio_pct, s.lang)}</strong></div>
            <div><span>Écart médian DEM</span><strong>${man.dem_reconciliation_median_delta_m.toFixed(1)} m</strong></div>
          </div>
        </div>
        <div class="panel-block">
          <h4>Rose des Expositions (8 secteurs)</h4>
          ${renderAspectRoseSvg(m.aspect)}
        </div>
      `;
    } else if (this.inspectorTab === 'runs') {
      const q = this.runFilter.toLowerCase();
      const filtered = runs
        .filter((r) => !q || `${r.name ?? ''} ${r.ref_code ?? ''} ${r.difficulty_raw}`.toLowerCase().includes(q))
        .sort((a, b) => b.vertical_drop_m - a.vertical_drop_m)
        .slice(0, 120);

      body.innerHTML = `
        <input class="inline-search" style="width:100%;margin-bottom:8px" id="exp-run-q" value="${this.runFilter}" placeholder="Filtrer les pistes (nom, ref, difficulté)…" />
        <div class="run-list">
          ${filtered
            .map(
              (r) => `
            <button class="run-item ${this.selectedRun?.id === r.id ? 'active' : ''}" data-run-id="${r.id}">
              <div>
                <strong>${r.name ?? r.ref_code ?? 'Piste'}</strong>
                <span class="muted">${r.difficulty_raw}${r.is_catwalk_suspect ? ' · Liaison' : ''}</span>
              </div>
              <div class="tabular run-item-nums">
                <span>${fmtElevM(r.vertical_drop_m, s.units, s.lang)}</span>
                <span>${fmtSlopeDeg(r.slope_p90_deg, s.lang)}</span>
              </div>
            </button>
          `,
            )
            .join('')}
        </div>
      `;
      body.querySelector<HTMLInputElement>('#exp-run-q')?.addEventListener('input', (e) => {
        this.runFilter = (e.target as HTMLInputElement).value;
        this.renderInspector();
      });
      body.querySelectorAll<HTMLButtonElement>('[data-run-id]').forEach((b) => {
        b.onclick = () => {
          const r = runs.find((x) => x.id === b.dataset.runId);
          if (r) this.selectRun(r);
        };
      });
    } else {
      const maxBinHa = Math.max(...m.hypsometry_bins.map((b) => b.groomed_surface_3d_ha), 0.1);
      const snow = m.snow;
      body.innerHTML = `
        <div class="panel-block">
          <h4>Hypsométrie par tranches de 200 m <small class="muted">(survol = surbrillance 3D)</small></h4>
          <div class="hypso-bars">
            ${[...m.hypsometry_bins]
              .reverse()
              .map(
                (b) => `
              <div class="hypso-row" data-bmin="${b.elev_min_m}" data-bmax="${b.elev_max_m}">
                <span class="tabular hypso-lbl">${b.elev_min_m}–${b.elev_max_m} m</span>
                <div class="hypso-track"><span style="width:${(b.groomed_surface_3d_ha / maxBinHa) * 100}%"></span></div>
                <span class="tabular hypso-val">${fmtAreaHa(b.groomed_surface_3d_ha, s.units, s.lang)}</span>
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
        <div class="panel-block">
          <h4>Climatologie Neige ERA5-Land (10 hivers)</h4>
          ${
            snow
              ? `
            <div class="dual-snow-grid tabular">
              <div class="snow-col">
                <span class="badge-cert cert-measured">Brut ERA5</span>
                <small class="muted">Maille ${Math.round(snow.primary_probe.era5_grid_elevation_m)} m (biais ${snow.primary_probe.elevation_bias_m >= 0 ? '+' : ''}${Math.round(snow.primary_probe.elevation_bias_m)} m)</small>
                <div>Neige/an : <strong>${fmtSnowCm(snow.primary_probe.season_snowfall_mean_cm, s.units, s.lang)}</strong></div>
                <div>Jours ≥30cm : <strong>${Math.round(snow.primary_probe.days_snow_depth_gt_30cm)} j</strong></div>
                <div>Temp. hiver : <strong>${fmtTempC(snow.primary_probe.winter_temp_mean_c, s.units, s.lang)}</strong></div>
              </div>
              <div class="snow-col">
                <span class="badge-cert cert-estimated">Ajusté P50</span>
                <small class="muted">Cible ${Math.round(snow.primary_probe.target_elevation_m)} m (-0,65°C/100m)</small>
                <div>Neige/an : <strong>${fmtSnowCm(snow.primary_probe.adjusted_snowfall_mean_cm, s.units, s.lang)}</strong></div>
                <div>Jours ≥30cm : <strong>${Math.round(snow.primary_probe.adjusted_days_snow_depth_gt_30cm)} j</strong></div>
                <div>Temp. hiver : <strong>${fmtTempC(snow.primary_probe.adjusted_winter_temp_mean_c, s.units, s.lang)}</strong></div>
              </div>
            </div>
            ${
              snow.probes.length > 1
                ? `<table class="probe-table tabular" style="margin-top:10px">
                    <thead><tr><th>Sonde</th><th>Cible</th><th>Neige</th><th>≥30cm</th><th>Temp.</th></tr></thead>
                    <tbody>
                      ${snow.probes
                        .map(
                          (p) => `<tr><td>${p.label}</td><td>${Math.round(p.target_elevation_m)}m</td><td>${fmtSnowCm(p.adjusted_snowfall_mean_cm, s.units, s.lang)}</td><td>${Math.round(p.adjusted_days_snow_depth_gt_30cm)}j</td><td>${fmtTempC(p.adjusted_winter_temp_mean_c, s.units, s.lang)}</td></tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table>`
                : ''
            }
          `
              : `<p class="muted">Climatologie ERA5 non encore collectée pour ce domaine. Exécutez <code>snowline ingest --source open-meteo-era5 --domains ${man.slug}</code>.</p>`
          }
        </div>
      `;

      // Interactive hypsometry hover illuminating exact elevation band on the 3D mountain!
      body.querySelectorAll<HTMLElement>('.hypso-row').forEach((row) => {
        row.addEventListener('mouseenter', () => {
          this.diorama?.setHypsometryHighlight(
            Number(row.dataset.bmin),
            Number(row.dataset.bmax),
          );
        });
        row.addEventListener('mouseleave', () => {
          this.diorama?.setHypsometryHighlight(null, null);
        });
      });
    }
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.unsub?.();
    window.removeEventListener('resize', this.onResizeBound);
    this.clearSelectedRunVisual();
    if (this.diorama) {
      this.scene.remove(this.diorama.root);
      this.diorama.dispose();
    }
    this.controls?.dispose();
    this.renderer?.dispose();
  }
}

function distPointToSeg2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

export function renderAspectRoseSvg(aspect: {
  north: number;
  north_east: number;
  east: number;
  south_east: number;
  south: number;
  south_west: number;
  west: number;
  north_west: number;
}): string {
  const vals = [
    aspect.north,
    aspect.north_east,
    aspect.east,
    aspect.south_east,
    aspect.south,
    aspect.south_west,
    aspect.west,
    aspect.north_west,
  ];
  const labels = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const maxV = Math.max(...vals, 0.15);
  const cx = 75;
  const cy = 75;
  const maxR = 52;

  const wedges = vals
    .map((v, i) => {
      const r = Math.max(4, (v / maxV) * maxR);
      const a0 = ((i * 45 - 22.5 - 90) * Math.PI) / 180;
      const a1 = ((i * 45 + 22.5 - 90) * Math.PI) / 180;
      const x1 = cx + r * Math.cos(a0);
      const y1 = cy + r * Math.sin(a0);
      const x2 = cx + r * Math.cos(a1);
      const y2 = cy + r * Math.sin(a1);
      const col = i === 0 || i === 1 || i === 7 ? '#38bdf8' : i === 3 || i === 4 || i === 5 ? '#f59e0b' : '#94a3b8';
      return `<path d="M${cx},${cy} L${x1.toFixed(1)},${y1.toFixed(1)} A${r.toFixed(1)},${r.toFixed(1)} 0 0,1 ${x2.toFixed(1)},${y2.toFixed(1)} Z" fill="${col}" fill-opacity="0.72" stroke="${col}" stroke-width="1"/>`;
    })
    .join('');

  const lbls = labels
    .map((l, i) => {
      const a = ((i * 45 - 90) * Math.PI) / 180;
      const x = cx + (maxR + 13) * Math.cos(a);
      const y = cy + (maxR + 13) * Math.sin(a) + 3;
      return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-size="9" fill="currentColor" opacity="0.7">${l}</text>`;
    })
    .join('');

  return `<svg width="150" height="150" viewBox="0 0 150 150" class="aspect-rose">
    <circle cx="${cx}" cy="${cy}" r="${maxR}" fill="none" stroke="currentColor" stroke-opacity="0.15"/>
    <circle cx="${cx}" cy="${cy}" r="${maxR * 0.5}" fill="none" stroke="currentColor" stroke-opacity="0.1"/>
    ${wedges}${lbls}
  </svg>`;
}
