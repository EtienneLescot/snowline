// Screen 3: `/explore/:slug` — Solo 3D Explorer, Run Picking & Bidirectional 2D↔3D Profile (`REQ-UX-06`).

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { load3DPack } from '../api';
import { countryFlag, fmtDifficultyRaw, t, type Lang } from '../i18n';
import { computeAboveSnowline } from '../scoring';
import {
  PRESET_DUELS,
  store,
  type PisteColorMode,
  type TerrainRenderMode,
} from '../state';
import { buildDiorama, WORLD_SCALE, type BuiltDiorama } from '../three/dioramaBuilder';
import type { Loaded3DPack, VectorRun3D } from '../types';
import {
  FEET_PER_METER,
  fmtAreaHa,
  fmtDays,
  fmtElevM,
  fmtElevRangeM,
  fmtElevSignedM,
  fmtLapseRate,
  fmtLengthKm,
  fmtNumber,
  fmtPct,
  fmtSlopeDeg,
  fmtSnowCm,
  fmtSnowThresholdCm,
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
  private loadErrorSlug: string | null = null;
  private hudMounted = false;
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
            <div class="c3d-overlay-empty" id="exp-error"></div>
            <div class="exp-pick-hint hidden" id="exp-pick-hint"></div>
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
    const lang = store.state.lang;

    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      host.innerHTML = `
        <div class="empty-state">
          <h3>${t(lang, 'webgl_unavailable_title')}</h3>
          <p>${t(lang, 'webgl_unavailable_desc')}</p>
          <button class="btn-primary" id="exp-webgl-bible">← ${t(lang, 'back_to_bible')}</button>
        </div>`;
      host.querySelector('#exp-webgl-bible')?.addEventListener('click', () => store.navigate('bible'));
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

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.78));
    const dir = new THREE.DirectionalLight(0xffffff, 0.92);
    dir.position.set(160, 300, 140);
    this.scene.add(dir);

    // 3D glowing beacon synchronized with 2D elevation profile hover
    this.cursorBeacon = new THREE.Mesh(
      new THREE.SphereGeometry(1.1, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
    );
    this.cursorBeacon.visible = false;
    this.scene.add(this.cursorBeacon);

    // Unit snowline plane dynamically scaled tightly to diorama bounds
    const pGeo = new THREE.PlaneGeometry(1, 1);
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
      this.loadErrorSlug = null;
      void this.loadSoloPack(s.exploreSlug);
    } else if (this.diorama && this.pack) {
      this.applyVisuals();
      this.updatePickHint();
      this.renderInspector();
      this.renderProfileDrawer();
    } else if (this.loadErrorSlug) {
      this.renderLoadError(this.loadErrorSlug);
      this.renderInspector();
    }
  }

  private updatePickHint(): void {
    const hint = this.root.querySelector<HTMLElement>('#exp-pick-hint');
    if (!hint) return;
    if (!this.pack || this.selectedRun) {
      hint.classList.add('hidden');
      hint.textContent = '';
      return;
    }
    hint.classList.remove('hidden');
    hint.textContent =
      store.state.lang === 'fr'
        ? 'Cliquez sur une piste 3D pour afficher son profil altimétrique synchronisé'
        : 'Click any 3D run to inspect its synced elevation profile';
  }

  private async loadSoloPack(slug: string): Promise<void> {
    if (this.diorama) {
      this.scene.remove(this.diorama.root);
      this.diorama.dispose();
      this.diorama = null;
    }
    this.clearSelectedRunVisual();
    this.pack = null;
    this.loadErrorSlug = null;
    this.renderProfileDrawer();
    this.updatePickHint();

    const errEl = this.root.querySelector<HTMLElement>('#exp-error');
    if (errEl) errEl.innerHTML = '';

    const s = store.state;
    const displayName = s.catalogBySlug.get(slug)?.name ?? slug;
    const loadEl = this.root.querySelector<HTMLElement>('#exp-loading')!;
    loadEl.innerHTML = `<div class="loading-pill"><span class="spinner"></span> ${
      s.lang === 'fr'
        ? `Chargement maquette 3D : ${displayName}…`
        : `Loading 3D diorama: ${displayName}…`
    }</div>`;
    this.renderInspector();

    try {
      const pack = await load3DPack(slug, store.state.health);
      if (store.state.exploreSlug !== slug) return;
      this.pack = pack;
      loadEl.innerHTML = '';

      const cur = store.state;
      const light = cur.theme === 'topo_light';
      const floorM = Math.max(0, pack.manifest.bounds_m.terrain_min_y_m - 120);
      this.diorama = buildDiorama(pack, light ? '#0284c7' : '#38bdf8', {
        exag: cur.exag,
        floorYWorld: floorM * WORLD_SCALE * cur.exag,
        colorBy: cur.colorBy,
        terrainMode: cur.terrainMode,
        lightTheme: light,
        snowlineEnabled: cur.snowlineEnabled,
        snowlineM: cur.snowlineM,
      });
      this.scene.add(this.diorama.root);
      this.applyVisuals();

      // Frame camera cleanly onto the mountain
      if (this.camera && this.controls) {
        const b = pack.manifest.bounds_m;
        const midY = ((b.terrain_min_y_m + b.terrain_max_y_m) * 0.5) * WORLD_SCALE * cur.exag;
        const r = Math.max(this.diorama.widthWorld, this.diorama.depthWorld) * 0.85;
        this.controls.target.set(0, midY, 0);
        this.camera.position.set(r * 0.35, midY + Math.max(r * 0.72, 24), Math.max(r * 1.15, 36));
        this.controls.update();
      }

      this.updatePickHint();
      this.renderHud();
      this.renderInspector();
    } catch {
      if (store.state.exploreSlug !== slug) return;
      loadEl.innerHTML = '';
      this.loadErrorSlug = slug;
      this.renderLoadError(slug);
      this.renderInspector();
    }
  }

  private renderLoadError(slug: string): void {
    const errEl = this.root.querySelector<HTMLElement>('#exp-error');
    if (!errEl) return;
    const s = store.state;
    const fr = s.lang === 'fr';
    const entry = s.catalogBySlug.get(slug);
    const name = entry?.name ?? slug;
    const flags = (entry?.countries ?? []).map(countryFlag).join(' ');
    const readyDomains = s.catalog.filter((e) => e.has_3d_pack);
    const readyCount = readyDomains.length;
    const totalCount = s.catalog.length;

    // Suggest up to 4 3D-ready resorts (preferring same country, then top global resorts)
    const sameCountry = entry?.primary_country_iso2
      ? readyDomains.filter(
          (e) => e.slug !== slug && e.countries.includes(entry.primary_country_iso2!),
        )
      : [];
    const globalFallbacks = readyDomains.filter(
      (e) => e.slug !== slug && !sameCountry.some((sc) => sc.slug === e.slug),
    );
    const suggestions = [...sameCountry, ...globalFallbacks].slice(0, 4);

    errEl.innerHTML = `
      <div class="empty-duels-box">
        <h2>🏔 ${
          !s.health.on_demand_3d
            ? fr
              ? `Maquette 3D non pré-exportée : ${flags} ${name}`
              : `3D Diorama Not Pre-Exported: ${flags} ${name}`
            : fr
              ? `Maquette 3D indisponible : ${flags} ${name}`
              : `3D Diorama Unavailable: ${flags} ${name}`
        }</h2>
        <p class="muted" style="margin:6px 0 14px">
          ${
            !s.health.on_demand_3d
              ? fr
                ? `Sur la démo web, <strong>${fmtNumber(readyCount, s.lang)} domaines phares</strong> disposent d’une maquette 3D prête à l’emploi. Les métriques complètes de <strong>${name}</strong> restent visibles dans la fiche à droite et dans la Bible (${fmtNumber(totalCount, s.lang)} domaines).`
                : `On the web demo, <strong>${fmtNumber(readyCount, s.lang)} flagship domains</strong> have pre-built 3D dioramas ready right now. Full scientific metrics for <strong>${name}</strong> are still shown on the right and in the Bible (${fmtNumber(totalCount, s.lang)} domains).`
              : fr
                ? `Impossible de générer le pack 3D pour « ${name} ». Vérifiez le serveur local ou réessayez.`
                : `Could not generate the 3D pack for "${name}". Check your local server or try again.`
          }
        </p>
        <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px">
          <button class="btn-primary btn-sm" id="exp-err-browse">🏔 ${t(s.lang, 'browse_3d_ready')} (${fmtNumber(readyCount, s.lang)})</button>
          <button class="btn-secondary btn-sm" id="exp-err-preset">🆚 ${fr ? 'Lancer un duel 3D prêt' : 'Launch a 3D Preset Duel'}</button>
          <button class="btn-ghost btn-sm" id="exp-back-bible">← ${t(s.lang, 'back_to_bible')}</button>
        </div>
        ${
          suggestions.length > 0
            ? `
          <div style="margin-top:16px">
            <div class="section-label" style="margin-bottom:8px">${
              fr ? 'Explorer un domaine 3D prêt en 1 clic :' : 'Jump into a 3D-ready domain in 1 click:'
            }</div>
            <div class="preset-duel-grid">
              ${suggestions
                .map(
                  (d) => `
                <button class="duel-card" data-jump-3d="${d.slug}">
                  <strong>${d.countries.map(countryFlag).join(' ')} ${d.name}</strong>
                  <span class="tabular">${fmtAreaHa(d.groomed_surface_3d_ha, s.units, s.lang)} · ${fmtElevM(d.elevation_max_m, s.units, s.lang)}</span>
                </button>
              `,
                )
                .join('')}
            </div>
          </div>`
            : ''
        }
        ${
          !s.health.on_demand_3d
            ? `<details style="margin-top:12px;font-size:11px;color:var(--text-muted)">
                <summary style="cursor:pointer">${fr ? 'Générer ce pack en local (CLI)' : 'Generate this pack locally (CLI)'}</summary>
                <div style="margin-top:6px"><code>snowline export-3d --domains ${slug}</code></div>
              </details>`
            : ''
        }
      </div>
    `;

    errEl.querySelector('#exp-err-browse')?.addEventListener('click', () => {
      store.update({ onlyWith3D: true, route: 'bible' }, { pushHistory: true });
    });
    errEl.querySelector('#exp-err-preset')?.addEventListener('click', () => {
      const preset = PRESET_DUELS[0];
      store.openCompare3D(preset.slugs, preset.snowlineM);
    });
    errEl.querySelector('#exp-back-bible')?.addEventListener('click', () => {
      store.navigate('bible');
    });
    errEl.querySelectorAll<HTMLButtonElement>('[data-jump-3d]').forEach((b) => {
      b.onclick = () => store.navigate('explore', b.dataset.jump3d!);
    });
  }

  private applyVisuals(): void {
    if (!this.diorama || !this.pack) return;
    const s = store.state;
    const light = s.theme === 'topo_light';
    const b = this.pack.manifest.bounds_m;
    const floorM = Math.max(0, b.terrain_min_y_m - 120);
    this.diorama.updateVerticalExaggeration(s.exag, floorM * WORLD_SCALE * s.exag);
    this.diorama.updateTerrainStyle(s.terrainMode, light, s.snowlineEnabled, s.snowlineM);
    this.diorama.updateRunColors(s.colorBy, s.snowlineEnabled, s.snowlineM);
    this.diorama.liftsLines.visible = s.showLifts;
    if (this.diorama.dagLine) this.diorama.dagLine.visible = s.showDagChain;

    const rimMat = this.diorama.rimLine.material as THREE.LineBasicMaterial;
    rimMat.color.setHex(light ? 0x0284c7 : 0x38bdf8);

    if (this.cursorBeacon) {
      (this.cursorBeacon.material as THREE.MeshBasicMaterial).color.setHex(
        light ? 0x0284c7 : 0x38bdf8,
      );
    }

    if (this.snowPlane) {
      this.snowPlane.visible = s.snowlineEnabled;
      this.snowPlane.scale.set(this.diorama.widthWorld + 24, 1, this.diorama.depthWorld + 24);
      this.snowPlane.position.set(0, s.snowlineM * WORLD_SCALE * s.exag, 0);
      const mat = this.snowPlane.material as THREE.MeshBasicMaterial;
      mat.color.setHex(light ? 0x0284c7 : 0x38bdf8);
      mat.opacity = light ? 0.2 : 0.16;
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
    this.updatePickHint();
    this.renderProfileDrawer();
    window.setTimeout(() => this.handleResize(), 20);
  }

  private highlightRun3D(run: VectorRun3D): void {
    this.clearSelectedRunVisual();
    const exag = store.state.exag;
    const light = store.state.theme === 'topo_light';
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
    const mat = new THREE.LineBasicMaterial({ color: light ? 0x0284c7 : 0x38bdf8 });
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
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';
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
    const rawMinE = Math.min(...samples.map((p) => p.elev));
    const rawMaxE = Math.max(...samples.map((p) => p.elev));
    const minE = rawMinE - 15;
    const maxE = rawMaxE + 15;
    const spanE = Math.max(maxE - minE, 10);

    const W = 760;
    const H = 104;
    const plotTop = 6;
    const plotBot = H - 16;
    const plotH = plotBot - plotTop;
    const poly = samples
      .map(
        (p) =>
          `${((p.d / maxD) * W).toFixed(1)},${(plotBot - ((p.elev - minE) / spanE) * plotH).toFixed(1)}`,
      )
      .join(' ');
    const areaPoly = `0,${plotBot} ${poly} ${W},${plotBot}`;

    const accentStroke = light ? '#0284c7' : '#38bdf8';
    const cursorLineCol = light ? '#15202e' : '#f8fafc';
    const gridOpacity = light ? '0.18' : '0.12';
    const axisColor = light ? '#334155' : '#94a3b8';

    drawer.innerHTML = `
      <div class="profile-head">
        <div>
          <strong>${run.name ?? run.ref_code ?? (fr ? 'Piste sans nom' : 'Unnamed run')}</strong>
          <span class="profile-meta tabular">
            ${fmtDifficultyRaw(run.difficulty_raw, s.lang)} ·
            ${fmtLengthKm(run.length_3d_m / 1000, s.units, s.lang)} (${
              fr
                ? `utile ${fmtPct(run.overlap_factor * 100, s.lang)}`
                : `${fmtPct(run.overlap_factor * 100, s.lang)} effective`
            }) ·
            ${fr ? 'Déniv.' : 'Drop'} ${fmtElevM(run.vertical_drop_m, s.units, s.lang)} ·
            ${fr ? 'Pente moy.' : 'Avg slope'} ${fmtSlopeDeg(run.slope_mean_deg, s.lang)} / max ${fmtElevM(50, s.units, s.lang)} ${fmtSlopeDeg(run.slope_max_50m_deg, s.lang, true)}
          </span>
        </div>
        <div class="profile-live-readout tabular" id="prof-readout">
          ${fr ? 'Survolez le profil pour déplacer le curseur 3D' : 'Hover profile to glide 3D cursor'}
        </div>
        <button class="btn-ghost btn-sm" id="prof-close" aria-label="${t(s.lang, 'close')}">×</button>
      </div>
      <div style="position:relative;width:100%;height:112px">
        <svg class="profile-svg" id="prof-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="display:block;width:100%;height:100%">
          <defs>
            <linearGradient id="profGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${accentStroke}" stop-opacity="${light ? '0.32' : '0.45'}"/>
              <stop offset="100%" stop-color="${accentStroke}" stop-opacity="0.03"/>
            </linearGradient>
          </defs>
          <line x1="0" y1="${(plotTop + plotH * 0.25).toFixed(1)}" x2="${W}" y2="${(plotTop + plotH * 0.25).toFixed(1)}" stroke="currentColor" stroke-opacity="${gridOpacity}" />
          <line x1="0" y1="${(plotTop + plotH * 0.5).toFixed(1)}" x2="${W}" y2="${(plotTop + plotH * 0.5).toFixed(1)}" stroke="currentColor" stroke-opacity="${gridOpacity}" />
          <line x1="0" y1="${(plotTop + plotH * 0.75).toFixed(1)}" x2="${W}" y2="${(plotTop + plotH * 0.75).toFixed(1)}" stroke="currentColor" stroke-opacity="${gridOpacity}" />
          <line x1="0" y1="${plotBot}" x2="${W}" y2="${plotBot}" stroke="currentColor" stroke-opacity="${gridOpacity}" />
          <polygon points="${areaPoly}" fill="url(#profGrad)" />
          <polyline points="${poly}" fill="none" stroke="${accentStroke}" stroke-width="2.4" />
          <line id="prof-vline" x1="0" y1="${plotTop}" x2="0" y2="${plotBot}" stroke="${cursorLineCol}" stroke-width="1.3" stroke-dasharray="3 3" opacity="0" />
          <circle id="prof-dot" cx="0" cy="0" r="4.5" fill="${accentStroke}" stroke="#ffffff" stroke-width="1.5" opacity="0" />
        </svg>
        <div class="tabular" style="position:absolute;top:4px;left:8px;font-size:10px;font-weight:600;color:${axisColor};pointer-events:none">▲ ${fmtElevM(rawMaxE, s.units, s.lang)}</div>
        <div class="tabular" style="position:absolute;bottom:18px;left:8px;font-size:10px;font-weight:600;color:${axisColor};pointer-events:none">▼ ${fmtElevM(rawMinE, s.units, s.lang)}</div>
        <div class="tabular" style="position:absolute;bottom:2px;left:8px;right:8px;display:flex;justify-content:space-between;font-size:10px;color:${axisColor};pointer-events:none">
          <span>0</span>
          <span>${fmtLengthKm(maxD / 2000, s.units, s.lang, 2)}</span>
          <span>${fmtLengthKm(maxD / 1000, s.units, s.lang, 2)}</span>
        </div>
      </div>
    `;

    drawer.querySelector('#prof-close')?.addEventListener('click', () => {
      this.selectedRun = null;
      this.clearSelectedRunVisual();
      this.updatePickHint();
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
      const svgY = plotBot - ((iy - minE) / spanE) * plotH;
      vline.setAttribute('x1', String(svgX));
      vline.setAttribute('x2', String(svgX));
      vline.setAttribute('opacity', '0.85');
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
      const cur = store.state;
      readout.textContent = `${fmtLengthKm(targetD / 1000, cur.units, cur.lang, 2)} · ${fmtElevM(iy, cur.units, cur.lang)} · ${cur.lang === 'fr' ? 'Pente' : 'Slope'} ${fmtSlopeDeg(localSlope, cur.lang, true)}`;
    });

    svg.addEventListener('mouseleave', () => {
      vline.setAttribute('opacity', '0');
      dot.setAttribute('opacity', '0');
      if (this.cursorBeacon) this.cursorBeacon.visible = false;
    });
  }

  private mountHud(): void {
    const hud = this.root.querySelector<HTMLElement>('#exp-hud')!;
    hud.innerHTML = `
      <div class="hud-group">
        <button class="btn-ghost btn-sm" id="exp-back"></button>
        <strong class="exp-title" id="exp-title"></strong>
        <button class="pill-toggle" id="exp-pin"></button>
      </div>
      <div class="hud-group">
        <label class="hud-slider" id="exp-exag-lbl">
          <span>Exag. <strong class="tabular" id="exp-exag-readout"></strong></span>
          <input type="range" min="1.0" max="2.5" step="0.1" id="exp-exag" />
        </label>
        <button class="pill-toggle" id="exp-snow"></button>
        <input type="range" class="snow-slider hidden" min="800" max="3500" step="50" id="exp-snow-val" />
        <select class="hud-select" id="exp-colorby">
          <option value="difficulty"></option>
          <option value="slope"></option>
          <option value="linear_audit"></option>
          <option value="snowmaking"></option>
        </select>
        <select class="hud-select" id="exp-terrain">
          <option value="alpine_topo"></option>
          <option value="aspect"></option>
          <option value="hypsometry"></option>
        </select>
        <button class="pill-toggle" id="exp-dag"></button>
      </div>
    `;

    hud.querySelector('#exp-back')?.addEventListener('click', () => store.navigate('bible'));
    hud.querySelector('#exp-pin')?.addEventListener('click', () => {
      store.toggleCompareSlug(store.state.exploreSlug);
    });

    const exagSlider = hud.querySelector<HTMLInputElement>('#exp-exag');
    exagSlider?.addEventListener('input', () => {
      store.update({ exag: Number(exagSlider.value) }, { syncUrl: false });
    });
    exagSlider?.addEventListener('change', () => {
      store.syncUrl(false);
    });

    hud.querySelector('#exp-snow')?.addEventListener('click', () => {
      store.update({ snowlineEnabled: !store.state.snowlineEnabled });
    });

    const snowSlider = hud.querySelector<HTMLInputElement>('#exp-snow-val');
    snowSlider?.addEventListener('input', () => {
      store.update({ snowlineM: Number(snowSlider.value) }, { syncUrl: false });
    });
    snowSlider?.addEventListener('change', () => {
      store.syncUrl(false);
    });

    hud.querySelector<HTMLSelectElement>('#exp-colorby')?.addEventListener('change', (e) => {
      store.update({ colorBy: (e.target as HTMLSelectElement).value as PisteColorMode });
    });
    hud.querySelector<HTMLSelectElement>('#exp-terrain')?.addEventListener('change', (e) => {
      store.update({ terrainMode: (e.target as HTMLSelectElement).value as TerrainRenderMode });
    });
    hud.querySelector('#exp-dag')?.addEventListener('click', () => {
      store.update({ showDagChain: !store.state.showDagChain }, { syncUrl: false });
    });

    this.hudMounted = true;
  }

  private renderHud(): void {
    if (!this.hudMounted) this.mountHud();
    const s = store.state;
    const fr = s.lang === 'fr';
    const hud = this.root.querySelector<HTMLElement>('#exp-hud')!;
    const entry = s.catalogBySlug.get(s.exploreSlug);
    const title = this.pack?.manifest.name ?? entry?.name ?? s.exploreSlug;
    const flags = (this.pack?.manifest.countries ?? entry?.countries ?? []).map(countryFlag).join(' ');
    const pinned = s.compareSlugs.includes(s.exploreSlug);

    hud.querySelector<HTMLButtonElement>('#exp-back')!.textContent = `← ${t(s.lang, 'nav_bible')}`;
    hud.querySelector<HTMLElement>('#exp-title')!.textContent = `${flags} ${title}`.trim();

    const pinBtn = hud.querySelector<HTMLButtonElement>('#exp-pin')!;
    pinBtn.classList.toggle('active', pinned);
    pinBtn.textContent = pinned
      ? fr
        ? '✓ Épinglé'
        : '✓ Pinned'
      : fr
        ? '+ Comparer'
        : '+ Compare';

    const exagLbl = hud.querySelector<HTMLElement>('#exp-exag-lbl')!;
    exagLbl.title = fr ? 'Exagération verticale' : 'Vertical exaggeration';
    hud.querySelector<HTMLElement>('#exp-exag-readout')!.textContent = `${s.exag.toFixed(1)}×`;
    const exagInput = hud.querySelector<HTMLInputElement>('#exp-exag')!;
    if (document.activeElement !== exagInput) exagInput.value = String(s.exag);

    const snowBtn = hud.querySelector<HTMLButtonElement>('#exp-snow')!;
    snowBtn.classList.toggle('active-ice', s.snowlineEnabled);
    snowBtn.textContent = `❄ ${
      s.snowlineEnabled ? fmtElevM(s.snowlineM, s.units, s.lang) : fr ? 'Neige' : 'Snowline'
    }`;

    const snowInput = hud.querySelector<HTMLInputElement>('#exp-snow-val')!;
    snowInput.classList.toggle('hidden', !s.snowlineEnabled);
    snowInput.setAttribute('aria-label', t(s.lang, 'snowline_label'));
    if (document.activeElement !== snowInput) snowInput.value = String(s.snowlineM);

    const colorSel = hud.querySelector<HTMLSelectElement>('#exp-colorby')!;
    colorSel.setAttribute('aria-label', fr ? 'Coloration des pistes' : 'Run coloring');
    colorSel.options[0].textContent = t(s.lang, 'color_difficulty');
    colorSel.options[1].textContent = t(s.lang, 'color_slope');
    colorSel.options[2].textContent = t(s.lang, 'color_linear_audit');
    colorSel.options[3].textContent = t(s.lang, 'color_snowmaking');
    colorSel.value = s.colorBy;

    const terrSel = hud.querySelector<HTMLSelectElement>('#exp-terrain')!;
    terrSel.setAttribute('aria-label', fr ? 'Rendu du terrain' : 'Terrain shading');
    terrSel.options[0].textContent = t(s.lang, 'terrain_alpine_topo');
    terrSel.options[1].textContent = t(s.lang, 'terrain_aspect');
    terrSel.options[2].textContent = t(s.lang, 'terrain_hypsometry');
    terrSel.value = s.terrainMode;

    const dagBtn = hud.querySelector<HTMLButtonElement>('#exp-dag')!;
    dagBtn.classList.toggle('active-rose', s.showDagChain);
    dagBtn.textContent = `⚡ ${t(s.lang, 'dag_toggle')}`;
  }

  private renderInspector(): void {
    const host = this.root.querySelector<HTMLElement>('#exp-inspector')!;
    const s = store.state;
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';

    if (!this.pack) {
      const entry = s.catalogBySlug.get(s.exploreSlug);
      if (this.loadErrorSlug && entry) {
        // Show rich catalog summary even when the 3D pack isn't pre-exported
        host.innerHTML = `
          <div class="panel-block">
            <h4>${fr ? 'Fiche Catalogue (2D)' : 'Catalog Sheet (2D)'}</h4>
            <div class="kpi-grid tabular">
              <div class="kpi-card"><span>${fr ? 'Surface damée 3D' : '3D Groomed Surface'}</span><strong>${fmtAreaHa(entry.groomed_surface_3d_ha, s.units, s.lang)}</strong><small>Snowline-Surf v1</small></div>
              <div class="kpi-card"><span>${fr ? 'Terrain actif' : 'Active Terrain'}</span><strong>${fmtAreaHa(entry.active_terrain_ha, s.units, s.lang)}</strong><small>${fr ? 'Pentes 4°–55°' : 'Slopes 4°–55°'}</small></div>
              <div class="kpi-card"><span>${fr ? (s.units === 'imperial' ? 'Miles utiles 3D' : 'Km utiles 3D') : s.units === 'imperial' ? 'Effective 3D mi' : 'Effective 3D Length'}</span><strong>${fmtLengthKm(entry.effective_linear_3d_km, s.units, s.lang)}</strong><small>${entry.downhill_run_count} ${fr ? 'pistes' : 'runs'}</small></div>
              <div class="kpi-card"><span>${fr ? 'Dénivelé continu' : 'Continuous Drop'}</span><strong>${fmtElevM(entry.continuous_vertical_drop_m, s.units, s.lang)}</strong><small>${fmtElevRangeM(entry.elevation_min_m, entry.elevation_max_m, s.units, s.lang)}</small></div>
              <div class="kpi-card"><span>${fr ? 'Altitude P50' : 'Median Elev. P50'}</span><strong>${fmtElevM(entry.elevation_p50_m, s.units, s.lang)}</strong><small>${fmtPct(entry.pct_above_2000m, s.lang)} &gt; ${fmtElevM(2000, s.units, s.lang)}</small></div>
              <div class="kpi-card"><span>${fr ? 'Pente P90' : 'Slope P90'}</span><strong>${fmtSlopeDeg(entry.slope_p90_deg, s.lang)}</strong><small>${fr ? 'Nord' : 'North'}: ${fmtPct(entry.north_aspect_pct, s.lang)}</small></div>
            </div>
            <div class="kv-list tabular" style="margin-top:12px">
              <div><span>${fr ? 'Remontées' : 'Lifts'}</span><strong>${entry.lift_count} (${fmtPct(entry.pct_fast_lifts, s.lang)})</strong></div>
              <div><span>${fr ? 'Puissance' : 'Lift power'} (${s.units === 'imperial' ? 'VTFH' : 'VTMH'})</span><strong>${fmtVtmh(entry.total_vtmh, s.lang, s.units)}</strong></div>
              <div><span>${fr ? 'Neige ERA5 P50' : 'ERA5 P50 snow'} (${fmtSnowThresholdCm(30, s.units, s.lang)})</span><strong>${entry.snow_days_30cm_adjusted !== null ? fmtDays(entry.snow_days_30cm_adjusted, s.lang) : '—'}</strong></div>
              <div><span>${fr ? 'Cumul neige / hiver' : 'Winter snowfall'}</span><strong>${fmtSnowCm(entry.snowfall_mean_cm_adjusted, s.units, s.lang)}</strong></div>
            </div>
            <button class="btn-primary btn-sm" id="exp-cat-versus" style="width:100%;margin-top:12px">
              📊 ${fr ? 'Comparer en Face-à-Face 2D' : 'Compare in 2D Head-to-Head'}
            </button>
          </div>
        `;
        host.querySelector('#exp-cat-versus')?.addEventListener('click', () => {
          if (!s.compareSlugs.includes(entry.slug) && s.compareSlugs.length < 4) {
            store.toggleCompareSlug(entry.slug);
          }
          store.navigate('versus');
        });
        return;
      }
      host.innerHTML = `<div class="panel-block muted">${
        fr ? 'Chargement de la fiche…' : 'Loading resort sheet…'
      }</div>`;
      return;
    }

    const man = this.pack.manifest;
    const m = man.metrics;
    const runs = this.pack.vectors.runs;

    host.innerHTML = `
      <div class="seg-tabs">
        <button class="seg-tab ${this.inspectorTab === 'summary' ? 'active' : ''}" data-itab="summary">${fr ? 'Synthèse' : 'Summary'}</button>
        <button class="seg-tab ${this.inspectorTab === 'runs' ? 'active' : ''}" data-itab="runs">${fr ? 'Pistes' : 'Runs'} (${runs.length})</button>
        <button class="seg-tab ${this.inspectorTab === 'hypso' ? 'active' : ''}" data-itab="hypso">${fr ? 'Hypso & Neige' : 'Hypso & Snow'}</button>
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
      const vtmhUnit = s.units === 'imperial' ? 'VTFH' : 'VTMH';
      body.innerHTML = `
        <div class="kpi-grid tabular">
          <div class="kpi-card"><span>${fr ? 'Surface damée 3D' : '3D Groomed Surface'}</span><strong>${fmtAreaHa(m.surface.groomed_surface_3d_ha, s.units, s.lang)}</strong><small>Snowline-Surf v1</small></div>
          <div class="kpi-card"><span>${fr ? 'Terrain actif' : 'Active Terrain'}</span><strong>${fmtAreaHa(m.surface.active_terrain_ha, s.units, s.lang)}</strong><small>${fr ? 'Pentes 4°–55°' : 'Slopes 4°–55°'}</small></div>
          <div class="kpi-card"><span>${fr ? (s.units === 'imperial' ? 'Miles utiles 3D' : 'Km utiles 3D') : s.units === 'imperial' ? 'Effective 3D mi' : 'Effective 3D Length'}</span><strong>${fmtLengthKm(m.linear.effective_linear_3d_m / 1000, s.units, s.lang)}</strong><small>${fr ? 'Dédoubl.' : 'Dedup.'} -${fmtPct(m.linear.duplicate_overlap_ratio * 100, s.lang, 0)}</small></div>
          <div class="kpi-card"><span>${fr ? 'Dénivelé continu' : 'Continuous Drop'}</span><strong>${fmtElevM(m.continuous_vertical_drop.drop_m, s.units, s.lang)}</strong><small>${fr ? 'Amplitude' : 'Vert. span'} ${fmtElevM(m.vertical_amplitude_m, s.units, s.lang)}</small></div>
          <div class="kpi-card"><span>${fr ? 'Altitude P50' : 'Median Elev. P50'}</span><strong>${fmtElevM(m.elevation_p50_m, s.units, s.lang)}</strong><small>${fmtPct(m.pct_above_2000m, s.lang)} &gt; ${fmtElevM(2000, s.units, s.lang)}</small></div>
          <div class="kpi-card"><span>${fr ? 'Pente P90 / Max' : 'Slope P90 / Max'}</span><strong>${fmtSlopeDeg(m.slopes.weighted_p90_slope_deg, s.lang)}</strong><small>Max ${fmtElevM(50, s.units, s.lang)}: ${fmtSlopeDeg(m.slopes.max_50m_slope_deg, s.lang)}</small></div>
        </div>
        ${
          slSurv
            ? `<div class="snow-live-card" style="margin-top:10px">
                <strong>❄ ${fr ? 'Au-dessus de' : 'Above'} ${fmtElevM(s.snowlineM, s.units, s.lang)}${fr ? ' :' : ':'}</strong>
                <span class="tabular">${fmtPct(slSurv.survivingSurfacePct, s.lang, 0)} surface (${fmtAreaHa(slSurv.survivingSurfaceHa, s.units, s.lang)})</span>
              </div>`
            : ''
        }
        <div class="panel-block" style="margin-top:12px">
          <h4>${fr ? `Remontées & Débit (${vtmhUnit})` : `Lifts & Capacity (${vtmhUnit})`}</h4>
          <div class="kv-list tabular">
            <div><span>${fr ? 'Total remontées' : 'Total lifts'}</span><strong>${m.lifts.total_count}</strong></div>
            <div><span>${fr ? 'Part rapides / débrayables' : 'High-speed / detachable'}</span><strong>${fmtPct(m.lifts.pct_fast_lifts, s.lang)}</strong></div>
            <div><span>${fr ? `Puissance ${vtmhUnit}` : `Lift power (${vtmhUnit})`}</span><strong>${fmtVtmh(m.lifts.total_vtmh, s.lang, s.units)}</strong></div>
            <div><span>${fr ? 'Surface / remontée' : 'Surface / lift'}</span><strong>${fmtAreaHa(m.lifts.groomed_ha_per_lift, s.units, s.lang)}</strong></div>
            <div><span>${fr ? 'Neige de culture' : 'Snowmaking coverage'}</span><strong>${fmtPct(m.linear.snowmaking_ratio_pct, s.lang)}</strong></div>
            <div><span>${fr ? 'Écart médian MNT' : 'Median DEM delta'}</span><strong>${fmtElevM(man.dem_reconciliation_median_delta_m, s.units, s.lang, 1)}</strong></div>
          </div>
        </div>
        <div class="panel-block">
          <h4>${fr ? 'Rose des Expositions (8 secteurs)' : 'Slope Aspect Rose (8 sectors)'}</h4>
          ${renderAspectRoseSvg(m.aspect, s.lang, light)}
        </div>
      `;
    } else if (this.inspectorTab === 'runs') {
      body.innerHTML = `
        <input class="inline-search" style="width:100%;margin-bottom:6px" id="exp-run-q" value="${this.runFilter}" placeholder="${
          fr ? 'Filtrer les pistes (nom, ref, difficulté)…' : 'Filter runs (name, ref, difficulty)…'
        }" />
        <div class="muted tabular" id="exp-run-count" style="font-size:11px;margin-bottom:6px"></div>
        <div class="run-list" id="exp-run-list"></div>
      `;
      const paintRunsList = () => {
        const listEl = body.querySelector<HTMLElement>('#exp-run-list');
        const countEl = body.querySelector<HTMLElement>('#exp-run-count');
        if (!listEl) return;
        const q = this.runFilter.toLowerCase();
        const allMatched = runs
          .filter((r) => !q || `${r.name ?? ''} ${r.ref_code ?? ''} ${r.difficulty_raw}`.toLowerCase().includes(q))
          .sort((a, b) => b.vertical_drop_m - a.vertical_drop_m);
        const shown = allMatched.slice(0, 120);

        if (countEl) {
          if (allMatched.length > shown.length) {
            countEl.textContent = fr
              ? `Top ${shown.length} / ${fmtNumber(allMatched.length, s.lang)} pistes (par dénivelé) — filtrez pour affiner`
              : `Showing ${shown.length} / ${fmtNumber(allMatched.length, s.lang)} runs (by drop) — filter to narrow`;
          } else {
            countEl.textContent = fr
              ? `${fmtNumber(shown.length, s.lang)} / ${fmtNumber(runs.length, s.lang)} pistes`
              : `${fmtNumber(shown.length, s.lang)} / ${fmtNumber(runs.length, s.lang)} runs`;
          }
        }

        if (shown.length === 0) {
          listEl.innerHTML = `<div class="muted" style="padding:12px 4px;font-size:12px">${
            fr ? 'Aucune piste ne correspond à ce filtre.' : 'No runs match this filter.'
          }</div>`;
          return;
        }

        listEl.innerHTML = shown
          .map(
            (r) => `
          <button class="run-item ${this.selectedRun?.id === r.id ? 'active' : ''}" data-run-id="${r.id}">
            <div>
              <strong>${r.name ?? r.ref_code ?? (fr ? 'Piste' : 'Run')}</strong>
              <span class="muted">${fmtDifficultyRaw(r.difficulty_raw, s.lang)}${
                r.is_catwalk_suspect ? (fr ? ' · Liaison' : ' · Catwalk') : ''
              }</span>
            </div>
            <div class="tabular run-item-nums">
              <span>${fmtElevM(r.vertical_drop_m, s.units, s.lang)}</span>
              <span>${fmtSlopeDeg(r.slope_p90_deg, s.lang)}</span>
            </div>
          </button>
        `,
          )
          .join('');

        listEl.querySelectorAll<HTMLButtonElement>('[data-run-id]').forEach((b) => {
          b.onclick = () => {
            const r = runs.find((x) => x.id === b.dataset.runId);
            if (r) {
              this.selectRun(r);
              paintRunsList();
            }
          };
        });
      };

      paintRunsList();
      body.querySelector<HTMLInputElement>('#exp-run-q')?.addEventListener('input', (e) => {
        this.runFilter = (e.target as HTMLInputElement).value;
        paintRunsList();
      });
    } else {
      const maxBinHa = Math.max(...m.hypsometry_bins.map((b) => b.groomed_surface_3d_ha), 0.1);
      const snow = m.snow;
      const bandStep = fmtElevM(200, s.units, s.lang);
      const snowThresh = fmtSnowThresholdCm(30, s.units, s.lang);
      const rowColsStyle =
        s.units === 'dual'
          ? 'grid-template-columns:minmax(94px,auto) 1fr minmax(72px,auto)'
          : s.units === 'imperial'
            ? 'grid-template-columns:minmax(94px,auto) 1fr minmax(58px,auto)'
            : '';

      const fmtBinLabel = (minM: number, maxM: number): string => {
        const mTxt = `${fmtNumber(minM, s.lang)}–${fmtNumber(maxM, s.lang)} m`;
        const ftTxt = `${fmtNumber(minM * FEET_PER_METER, s.lang)}–${fmtNumber(maxM * FEET_PER_METER, s.lang)} ft`;
        if (s.units === 'imperial') return ftTxt;
        if (s.units === 'dual') return `${mTxt}<br><small class="muted">${ftTxt}</small>`;
        return mTxt;
      };

      const localizeProbe = (lbl: string): string => {
        const low = lbl.trim().toLowerCase();
        if (low === 'base' || low === 'low') return fr ? 'Bas' : 'Base';
        if (low === 'mid' || low === 'middle') return fr ? 'Milieu' : 'Mid';
        if (low === 'summit' || low === 'top' || low === 'high') return fr ? 'Sommet' : 'Summit';
        if (low === 'primary' || low === 'p50') return 'P50';
        return lbl;
      };

      body.innerHTML = `
        <div class="panel-block">
          <h4>${
            fr
              ? `Hypsométrie par tranches de ${bandStep} <small class="muted">(survol = surbrillance 3D)</small>`
              : `Hypsometry by ${bandStep} bands <small class="muted">(hover = 3D highlight)</small>`
          }</h4>
          <div class="hypso-bars">
            ${[...m.hypsometry_bins]
              .reverse()
              .map(
                (b) => `
              <div class="hypso-row" style="${rowColsStyle}" data-bmin="${b.elev_min_m}" data-bmax="${b.elev_max_m}">
                <span class="tabular hypso-lbl">${fmtBinLabel(b.elev_min_m, b.elev_max_m)}</span>
                <div class="hypso-track"><span style="width:${(b.groomed_surface_3d_ha / maxBinHa) * 100}%"></span></div>
                <span class="tabular hypso-val" style="text-align:right">${fmtAreaHa(b.groomed_surface_3d_ha, s.units, s.lang)}</span>
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
        <div class="panel-block">
          <h4>${fr ? 'Climatologie Neige ERA5-Land (10 hivers)' : 'ERA5-Land Snow Climatology (10 winters)'}</h4>
          ${
            snow
              ? `
            <div class="dual-snow-grid tabular">
              <div class="snow-col">
                <span class="badge-cert cert-measured">${fr ? 'Brut ERA5' : 'Raw ERA5'}</span>
                <small class="muted">${
                  fr
                    ? `Maille ${fmtElevM(snow.primary_probe.era5_grid_elevation_m, s.units, s.lang)} (biais ${fmtElevSignedM(snow.primary_probe.elevation_bias_m, s.units, s.lang)})`
                    : `Grid ${fmtElevM(snow.primary_probe.era5_grid_elevation_m, s.units, s.lang)} (bias ${fmtElevSignedM(snow.primary_probe.elevation_bias_m, s.units, s.lang)})`
                }</small>
                <div>${fr ? 'Neige/an :' : 'Snowfall/yr:'} <strong>${fmtSnowCm(snow.primary_probe.season_snowfall_mean_cm, s.units, s.lang)}</strong></div>
                <div>${fr ? `Jours ${snowThresh} :` : `Days ${snowThresh}:`} <strong>${fmtDays(snow.primary_probe.days_snow_depth_gt_30cm, s.lang)}</strong></div>
                <div>${fr ? 'Temp. hiver :' : 'Winter temp:'} <strong>${fmtTempC(snow.primary_probe.winter_temp_mean_c, s.units, s.lang)}</strong></div>
              </div>
              <div class="snow-col">
                <span class="badge-cert cert-estimated">${fr ? 'Ajusté P50' : 'P50 Adjusted'}</span>
                <small class="muted">${
                  fr
                    ? `Cible ${fmtElevM(snow.primary_probe.target_elevation_m, s.units, s.lang)} (${fmtLapseRate(s.units, s.lang)})`
                    : `Target ${fmtElevM(snow.primary_probe.target_elevation_m, s.units, s.lang)} (${fmtLapseRate(s.units, s.lang)})`
                }</small>
                <div>${fr ? 'Neige/an :' : 'Snowfall/yr:'} <strong>${fmtSnowCm(snow.primary_probe.adjusted_snowfall_mean_cm, s.units, s.lang)}</strong></div>
                <div>${fr ? `Jours ${snowThresh} :` : `Days ${snowThresh}:`} <strong>${fmtDays(snow.primary_probe.adjusted_days_snow_depth_gt_30cm, s.lang)}</strong></div>
                <div>${fr ? 'Temp. hiver :' : 'Winter temp:'} <strong>${fmtTempC(snow.primary_probe.adjusted_winter_temp_mean_c, s.units, s.lang)}</strong></div>
              </div>
            </div>
            ${
              snow.probes.length > 1
                ? `<table class="probe-table tabular" style="margin-top:10px">
                    <thead><tr><th>${fr ? 'Sonde' : 'Probe'}</th><th>${fr ? 'Cible' : 'Target'}</th><th>${fr ? 'Neige' : 'Snow'}</th><th>${snowThresh}</th><th>Temp.</th></tr></thead>
                    <tbody>
                      ${snow.probes
                        .map(
                          (p) => `<tr><td>${localizeProbe(p.label)}</td><td>${fmtElevM(p.target_elevation_m, s.units, s.lang)}</td><td>${fmtSnowCm(p.adjusted_snowfall_mean_cm, s.units, s.lang)}</td><td>${fmtDays(p.adjusted_days_snow_depth_gt_30cm, s.lang)}</td><td>${fmtTempC(p.adjusted_winter_temp_mean_c, s.units, s.lang)}</td></tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table>`
                : ''
            }
          `
              : `<p class="muted">${
                  fr
                    ? `Climatologie ERA5 non encore collectée pour ce domaine.`
                    : `ERA5 snow climatology has not yet been collected for this domain.`
                }</p>`
          }
        </div>
      `;

      // Interactive hypsometry hover illuminating exact elevation band on the 3D mountain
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

export function renderAspectRoseSvg(
  aspect: {
    north: number;
    north_east: number;
    east: number;
    south_east: number;
    south: number;
    south_west: number;
    west: number;
    north_west: number;
  },
  lang: Lang = 'en',
  lightTheme = false,
): string {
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
  const labels =
    lang === 'fr'
      ? ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO']
      : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const maxV = Math.max(...vals, 0.15);
  const cx = 75;
  const cy = 75;
  const maxR = 52;

  const northCol = lightTheme ? '#0284c7' : '#38bdf8';
  const southCol = lightTheme ? '#d97706' : '#f59e0b';
  const sideCol = lightTheme ? '#64748b' : '#94a3b8';

  const wedges = vals
    .map((v, i) => {
      const r = Math.max(4, (v / maxV) * maxR);
      const a0 = ((i * 45 - 22.5 - 90) * Math.PI) / 180;
      const a1 = ((i * 45 + 22.5 - 90) * Math.PI) / 180;
      const x1 = cx + r * Math.cos(a0);
      const y1 = cy + r * Math.sin(a0);
      const x2 = cx + r * Math.cos(a1);
      const y2 = cy + r * Math.sin(a1);
      const col = i === 0 || i === 1 || i === 7 ? northCol : i === 3 || i === 4 || i === 5 ? southCol : sideCol;
      return `<path d="M${cx},${cy} L${x1.toFixed(1)},${y1.toFixed(1)} A${r.toFixed(1)},${r.toFixed(1)} 0 0,1 ${x2.toFixed(1)},${y2.toFixed(1)} Z" fill="${col}" fill-opacity="${lightTheme ? '0.68' : '0.72'}" stroke="${col}" stroke-width="1.1"/>`;
    })
    .join('');

  const lbls = labels
    .map((l, i) => {
      const a = ((i * 45 - 90) * Math.PI) / 180;
      const x = cx + (maxR + 13) * Math.cos(a);
      const y = cy + (maxR + 13) * Math.sin(a) + 3;
      return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="currentColor" opacity="${lightTheme ? '0.9' : '0.76'}">${l}</text>`;
    })
    .join('');

  return `<svg width="150" height="150" viewBox="0 0 150 150" class="aspect-rose">
    <circle cx="${cx}" cy="${cy}" r="${maxR}" fill="none" stroke="currentColor" stroke-opacity="${lightTheme ? '0.26' : '0.16'}"/>
    <circle cx="${cx}" cy="${cy}" r="${maxR * 0.5}" fill="none" stroke="currentColor" stroke-opacity="${lightTheme ? '0.18' : '0.11'}"/>
    <line x1="${cx}" y1="${cy - maxR}" x2="${cx}" y2="${cy + maxR}" stroke="currentColor" stroke-opacity="${lightTheme ? '0.14' : '0.09'}"/>
    <line x1="${cx - maxR}" y1="${cy}" x2="${cx + maxR}" y2="${cy}" stroke="currentColor" stroke-opacity="${lightTheme ? '0.14' : '0.09'}"/>
    ${wedges}${lbls}
  </svg>`;
}
