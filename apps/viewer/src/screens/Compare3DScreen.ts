// Screen 2: `/compare-3d` — 1:1 Metric Side-by-Side Three.js Diorama Table,
// 5 Alpine Moods, Lazy 3D Village Buildings, and Per-Mountain Live / Historical Weather
// (`REQ-3D-03`, `REQ-UX-05`, `REQ-BLD-04`, `REQ-MOOD-01..03`, `REQ-LIVE-01..05`).

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { load3DPack } from '../api';
import { hasValidGeoOrigin, resolveDomainGeoCoords } from '../geo/enu';
import {
  extractLocalLandmarks,
  filterAndMergeOsmLandmarks,
  type DomainLandmark3D,
} from '../geo/landmarks';
import { countryFlag, t, type Lang } from '../i18n';
import { computeAboveSnowline } from '../scoring';
import { fetchDomainBuildings, OVERPASS_ATTRIBUTION } from '../services/buildingsApi';
import { fetchOsmLandmarksForDomain } from '../services/landmarksApi';
import {
  buildShareSummary,
  type ShareableScreen,
  type ShareCameraState,
  type ShareSnapshotResult,
} from '../services/shareService';
import {
  fetchBatchDomainWeather,
  fetchBatchWinterAverageClimate,
  getLastWinterDatePresets,
  inferMoodFromWeather,
  OPEN_METEO_ATTRIBUTION,
  resolveSceneAtmosphereMood,
  type WeatherDomainTarget,
} from '../services/weatherApi';
import {
  INSPIRATION_CATEGORIES,
  MAX_COMPARE_SLOTS,
  PRESET_DUELS,
  pickSurpriseComparison,
  store,
  type InspirationCategory,
  type PisteColorMode,
} from '../state';
import {
  buildDiorama,
  getMoodScenePalette,
  WORLD_SCALE,
  type BuiltDiorama,
} from '../three/dioramaBuilder';
import {
  compose3DSnapshot,
  type SnapshotDomainBadge,
  type SnapshotLandmarkBadge,
} from '../three/snapshotComposer';
import type {
  AtmosphereMood,
  ClimateDisplayMode,
  LiveWeatherSnapshot,
  WinterAverageSnapshot,
} from '../types';
import {
  INCHES_PER_CM,
  MILES_PER_KM,
  fmtAreaHa,
  fmtDays,
  fmtElevM,
  fmtElevRangeM,
  fmtElevSignedM,
  fmtLengthKm,
  fmtNumber,
  fmtPct,
  fmtRatioVsBase,
  fmtSnowCm,
  fmtSnowThresholdCm,
  fmtTempC,
  slotColor,
  slotLabel,
  slotTextColor,
  type UnitSystem,
} from '../units';

interface LandmarkAnchor {
  landmark: DomainLandmark3D;
  obj: CSS2DObject;
  tagEl: HTMLDivElement;
  elevSpan: HTMLSpanElement | null;
  lastVisible: boolean | null;
}

interface DioramaSlot {
  slug: string;
  slotIndex: number;
  displayOrder: number;
  built: BuiltDiorama;
  labelObj: CSS2DObject;
  labelPill: HTMLDivElement;
  labelStem: HTMLDivElement;
  summitLabelObj: CSS2DObject;
  summitTagEl: HTMLDivElement;
  lastSummitVisible: boolean | null;
  lastLabelDx: number;
  lastLabelDy: number;
  targetY: number;
  currentY: number;
  centerX: number;
  centerZ: number;
  localLandmarks: DomainLandmark3D[];
  osmCandidates: DomainLandmark3D[] | null;
  landmarksCatalogReady: boolean;
  osmFetched: boolean;
  osmFetching: boolean;
  landmarkAnchors: LandmarkAnchor[];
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
  private hemiLight: THREE.HemisphereLight | null = null;
  private slots: DioramaSlot[] = [];
  private towerTicks: TowerTickItem[] = [];
  private gridGroup = new THREE.Group();
  private towerGroup = new THREE.Group();
  private rafId = 0;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private loadedSlugKey = '';
  private tableFloorM = 0;
  private hudMounted = false;
  private liveBarMounted = false;
  private lastDateBarVisible = false;
  private emptyCategoryFilter: 'all' | InspirationCategory = 'all';
  private tmpVec = new THREE.Vector3();
  private cameraAnim: {
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    t0: number;
    dur: number;
  } | null = null;

  // v1.2/v1.3 3D Buildings per-slot tracking
  private buildingsLoadedSlugs = new Set<string>();
  private buildingsLoadingSlugs = new Set<string>();
  private buildingsFailedSlugs = new Set<string>();
  private buildingsUnavailableSlugs = new Set<string>();
  private buildingsAbort: AbortController | null = null;
  private landmarksAbort: AbortController | null = null;
  private landmarksRequestSeq = 0;

  // v1.2/v1.3.1/v1.6 Live / Date Weather per-slot tracking (`REQ-VIS-03`)
  private liveWeatherMap = new Map<string, LiveWeatherSnapshot>();
  private weatherFailedSlugs = new Set<string>();
  private weatherLoadedKey = '';
  private weatherInFlightKey = '';
  private weatherDataModeDateKey = '';
  private weatherLoading = false;
  private weatherRequestSeq = 0;
  private weatherAbort: AbortController | null = null;

  // v1.3.1/v1.6 Winter Average per-slot tracking (`REQ-LIVE-08`, `REQ-VIS-03`)
  private winterAvgMap = new Map<string, WinterAverageSnapshot>();
  private winterAvgFailedSlugs = new Set<string>();
  private winterAvgLoadedKey = '';
  private winterAvgInFlightKey = '';
  private winterAvgLoading = false;
  private winterAvgRequestSeq = 0;
  private winterAvgAbort: AbortController | null = null;

  // v1.4 Discreet Hover Altimeter & Opt-in Synchronized Contour (`REQ-3D-12`)
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private hoverLocalPt = new THREE.Vector3();
  private isPointerDown = false;
  private hoverPending = false;
  private hoverClientX = 0;
  private hoverClientY = 0;
  private hoverActive = false;
  private ctrlShiftHeld = false;
  private lastHoverElevM: number | null = null;
  private lastHoverHitBaseM: number | null = null;

  private unsub: (() => void) | null = null;
  private onResizeBound = () => this.handleResize();
  private onKeyBound = (e: KeyboardEvent) => this.handleKey(e);
  private onKeyUpBound = (e: KeyboardEvent) => this.handleKeyUp(e);
  private onWindowPointerUpBound = () => {
    this.isPointerDown = false;
  };
  private onWindowBlurBound = () => {
    this.ctrlShiftHeld = false;
    this.isPointerDown = false;
    this.clearHoverAltimeter();
  };
  private missingPacks = new Map<string, string>();
  private loadingSlugs = new Set<string>();
  private shareProvider: ShareableScreen;

  constructor(root: HTMLElement) {
    this.root = root;
    this.shareProvider = {
      getShareCameraState: () => this.getShareCameraState(),
      captureShareSnapshot: () => this.captureShareSnapshot(),
    };
    store.registerShareProvider(this.shareProvider);
    this.mountLayout();
    this.initWebGL();
    this.syncFromStore(true);
    this.unsub = store.subscribe(() => {
      if (store.state.route === 'compare-3d') {
        this.syncFromStore(false);
      } else if (this.hoverActive) {
        this.clearHoverAltimeter();
      }
    });
    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('keydown', this.onKeyBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('pointerup', this.onWindowPointerUpBound);
    window.addEventListener('blur', this.onWindowBlurBound);
  }

  private mountLayout(): void {
    this.root.innerHTML = `
      <div class="compare3d-layout">
        <div class="hud-top" id="c3d-hud"></div>
        <div class="live-date-bar hidden" id="c3d-live-bar"></div>
        <div class="c3d-stage-wrap">
          <div class="c3d-canvas-host" id="c3d-canvas-host">
            <div class="scale-banner" id="c3d-scale-banner"></div>
            <div class="c3d-legend" id="c3d-legend"></div>
            <div class="hover-altimeter hidden" id="c3d-hover-alt" aria-hidden="true"></div>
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

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.5, 6500);
    this.camera.position.set(0, 180, 290);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 3600;
    this.controls.addEventListener('start', () => {
      this.cameraAnim = null;
    });

    // Studio & atmospheric lighting
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
    this.scene.add(this.ambientLight);
    this.dirLight = new THREE.DirectionalLight(0xffffff, 0.92);
    this.dirLight.position.set(200, 350, 180);
    this.scene.add(this.dirLight);
    this.hemiLight = new THREE.HemisphereLight(0xcbd5e1, 0x1e293b, 0.35);
    this.scene.add(this.hemiLight);

    this.scene.add(this.gridGroup);
    this.scene.add(this.towerGroup);

    // Zero-noise synchronized hover altimeter listeners (`REQ-3D-12`, desktop fine pointers only)
    const canvasEl = this.renderer.domElement;
    canvasEl.addEventListener('pointerdown', () => {
      this.isPointerDown = true;
      this.clearHoverAltimeter();
    });
    canvasEl.addEventListener('pointerleave', () => {
      this.isPointerDown = false;
      this.clearHoverAltimeter();
    });
    canvasEl.addEventListener('pointercancel', () => {
      this.isPointerDown = false;
      this.clearHoverAltimeter();
    });
    canvasEl.addEventListener('pointermove', (e) => {
      this.ctrlShiftHeld = e.ctrlKey && e.shiftKey;
      if (e.pointerType === 'touch' || this.isPointerDown || e.buttons !== 0) {
        if (this.hoverActive) this.clearHoverAltimeter();
        return;
      }
      this.hoverClientX = e.clientX;
      this.hoverClientY = e.clientY;
      this.hoverPending = true;
    });

    this.lastFrameMs = performance.now();
    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameMs) * 0.001));
      this.lastFrameMs = now;
      this.elapsedSec += dt;

      // Smooth vertical alignment shift + per-diorama weather/beacon animation
      for (const sl of this.slots) {
        const diff = sl.targetY - sl.currentY;
        if (Math.abs(diff) > 0.01) {
          sl.currentY += diff * 0.16;
          sl.built.root.position.y = sl.currentY;
        }
        sl.built.tickEffects(dt, this.elapsedSec);
      }

      // Smooth camera focus transition
      if (this.cameraAnim && this.camera && this.controls) {
        const p = Math.min(1, (now - this.cameraAnim.t0) / this.cameraAnim.dur);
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
      if (this.hoverPending) {
        this.hoverPending = false;
        this.processHoverRaycast();
      }
      if (this.renderer && this.camera) {
        this.renderer.render(this.scene, this.camera);
        this.labelRenderer?.render(this.scene, this.camera);
        this.resolveLabelCollisions();
      }
    };
    tick();
  }

  private isHoverContourActive(): boolean {
    return store.state.showHoverContour || this.ctrlShiftHeld;
  }

  private syncHoverContourFromState(): void {
    const showContour =
      this.hoverActive && this.lastHoverElevM !== null && this.isHoverContourActive();
    const el = this.root.querySelector<HTMLElement>('#c3d-hover-alt');
    if (el) el.classList.toggle('has-contour', showContour);

    if (!showContour || this.lastHoverElevM === null) {
      for (const sl of this.slots) {
        sl.built.setHoverElevation(null);
      }
      return;
    }

    if (store.state.align === 'absolute') {
      for (const sl of this.slots) {
        sl.built.setHoverElevation(this.lastHoverElevM);
      }
    } else {
      const relM = this.lastHoverElevM - (this.lastHoverHitBaseM ?? 0);
      for (const sl of this.slots) {
        sl.built.setHoverElevation(sl.built.pack.manifest.bounds_m.skiable_min_y_m + relM);
      }
    }
  }

  private clearHoverAltimeter(): void {
    this.hoverPending = false;
    this.lastHoverElevM = null;
    this.lastHoverHitBaseM = null;
    for (const sl of this.slots) {
      sl.built.setHoverElevation(null);
    }
    if (!this.hoverActive) return;
    this.hoverActive = false;
    const el = this.root.querySelector<HTMLElement>('#c3d-hover-alt');
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('has-contour');
    }
  }

  private getSlotActiveSnowlineM(sl: DioramaSlot): number | null {
    const mode = store.state.climateMode;
    if (mode === 'live' || mode === 'date') {
      return this.liveWeatherMap.get(sl.slug)?.rainSnowLineM ?? null;
    }
    if (mode === 'winter_avg') {
      return this.winterAvgMap.get(sl.slug)?.meanRainSnowLineM ?? null;
    }
    return null;
  }

  private processHoverRaycast(): void {
    if (
      !this.camera ||
      !this.renderer ||
      this.slots.length === 0 ||
      this.isPointerDown ||
      this.cameraAnim !== null ||
      store.state.route !== 'compare-3d'
    ) {
      this.clearHoverAltimeter();
      return;
    }

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      this.clearHoverAltimeter();
      return;
    }

    const px = this.hoverClientX - rect.left;
    const py = this.hoverClientY - rect.top;
    if (px < 0 || py < 0 || px > rect.width || py > rect.height) {
      this.clearHoverAltimeter();
      return;
    }

    this.pointerNdc.set((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const meshes = this.slots.map((sl) => sl.built.terrainMesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) {
      this.clearHoverAltimeter();
      return;
    }

    const hit = hits[0];
    const hitSlot = this.slots.find((sl) => sl.built.terrainMesh === hit.object);
    if (!hitSlot) {
      this.clearHoverAltimeter();
      return;
    }

    const s = store.state;
    const b = hitSlot.built.pack.manifest.bounds_m;
    this.hoverLocalPt.copy(hit.point);
    hitSlot.built.contentGroup.worldToLocal(this.hoverLocalPt);
    const rawElevM = this.hoverLocalPt.y / (WORLD_SCALE * s.exag);
    const elevM = Math.max(b.terrain_min_y_m, Math.min(b.terrain_max_y_m, rawElevM));

    this.lastHoverElevM = elevM;
    this.lastHoverHitBaseM = b.skiable_min_y_m;
    this.hoverActive = true;
    this.syncHoverContourFromState();

    const altEl = this.root.querySelector<HTMLElement>('#c3d-hover-alt');
    if (!altEl) return;

    const relM = elevM - b.skiable_min_y_m;
    const lpnM = this.getSlotActiveSnowlineM(hitSlot);
    const lpnCueHtml =
      lpnM !== null
        ? elevM >= lpnM
          ? `<span class="ha-cue is-above" aria-hidden="true">❄</span>`
          : `<span class="ha-cue is-below" aria-hidden="true">🌧</span>`
        : '';

    altEl.innerHTML =
      s.align === 'base'
        ? `${lpnCueHtml}<span class="tabular">${fmtElevSignedM(relM, s.units, s.lang)}</span><span class="ha-abs tabular">${fmtElevM(elevM, s.units, s.lang)}</span>`
        : `${lpnCueHtml}<span class="tabular">${fmtElevM(elevM, s.units, s.lang)}</span>`;
    altEl.classList.remove('hidden');

    const pw = altEl.offsetWidth || 72;
    const ph = altEl.offsetHeight || 22;
    const x =
      px + 14 + pw > rect.width - 8
        ? Math.max(8, px - pw - 12)
        : Math.max(8, px + 14);
    const y =
      py - 24 < 8
        ? Math.min(rect.height - ph - 8, py + 16)
        : Math.min(rect.height - ph - 8, py - 24);
    altEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  }

  private getSlotMood(sl: DioramaSlot): AtmosphereMood {
    const mode = store.state.climateMode;
    if (mode === 'off') return 'carto_alpine';
    if (mode === 'winter_avg') return 'bluebird_snow';
    const wx = this.liveWeatherMap.get(sl.slug);
    if (wx) return inferMoodFromWeather(wx);
    // While fetching a newly added resort in live/date, match sibling loaded scene mood to avoid carto flash
    return this.getSceneMood();
  }

  private getSceneMood(): AtmosphereMood {
    const mode = store.state.climateMode;
    if (mode === 'off') return 'carto_alpine';
    if (mode === 'winter_avg') return 'bluebird_snow';
    const loadedMoods: AtmosphereMood[] = [];
    for (const sl of this.slots) {
      const wx = this.liveWeatherMap.get(sl.slug);
      if (wx) loadedMoods.push(inferMoodFromWeather(wx));
    }
    return resolveSceneAtmosphereMood(mode, loadedMoods);
  }

  private applyScenePalette(): void {
    const s = store.state;
    const light = s.theme === 'topo_light';
    const effectiveMood = this.getSceneMood();
    const palette = getMoodScenePalette(effectiveMood, light);

    this.scene.background = new THREE.Color(palette.backgroundHex);
    this.scene.fog =
      palette.fogDensity > 0 ? new THREE.FogExp2(palette.fogHex, palette.fogDensity * 0.45) : null;

    if (this.ambientLight) {
      this.ambientLight.color.setHex(palette.ambientHex);
      this.ambientLight.intensity = palette.ambientIntensity;
    }
    if (this.dirLight) {
      this.dirLight.color.setHex(palette.sunColorHex);
      this.dirLight.intensity = palette.sunIntensity;
      this.dirLight.position.set(palette.sunPos[0], palette.sunPos[1], palette.sunPos[2]);
    }
    if (this.hemiLight) {
      this.hemiLight.color.setHex(palette.hemiSkyHex);
      this.hemiLight.groundColor.setHex(palette.hemiGroundHex);
    }
  }

  private resolveLabelCollisions(): void {
    if (!this.camera || !this.renderer) return;

    const cw = this.renderer.domElement.clientWidth || 960;
    const ch = this.renderer.domElement.clientHeight || 600;

    if (this.slots.length >= 1) {
      type Projected = {
        sl: DioramaSlot;
        sx: number;
        sy: number;
        pw: number;
        ph: number;
        dx: number;
        cx: number;
        initialDy: number;
      };

      const marginX = 6;
      const topSafeY = 46;
      const maxLiftPx = Math.min(130, ch * 0.24);
      const items: Projected[] = [];
      for (const sl of this.slots) {
        sl.labelObj.getWorldPosition(this.tmpVec);
        this.tmpVec.project(this.camera);
        if (this.tmpVec.z > 1) continue;
        const sx = (this.tmpVec.x * 0.5 + 0.5) * cw;
        const sy = (-this.tmpVec.y * 0.5 + 0.5) * ch;
        const pw = sl.labelPill.offsetWidth || 168;
        const ph = sl.labelPill.offsetHeight || 26;
        const minCx = marginX + pw * 0.5;
        const maxCx = cw - marginX - pw * 0.5;
        const cx = minCx <= maxCx ? Math.max(minCx, Math.min(maxCx, sx)) : cw * 0.5;
        const dx = cx - sx;

        // Project the 4 upper corners of the rotated terrain box so the header pill lifts cleanly
        // into open sky above the back ridge instead of covering upper-slope sector landmarks (`REQ-LMK-03`).
        const hw = sl.built.widthWorld * 0.5;
        const hd = sl.built.depthWorld * 0.5;
        const topLocalY =
          sl.built.pack.manifest.bounds_m.terrain_max_y_m * WORLD_SCALE * store.state.exag;
        let mountainTopY = sy;
        for (const ox of [-hw, hw]) {
          for (const oz of [-hd, hd]) {
            this.tmpVec
              .set(ox, topLocalY, oz)
              .applyMatrix4(sl.built.contentGroup.matrixWorld)
              .project(this.camera);
            if (this.tmpVec.z >= -1 && this.tmpVec.z <= 1) {
              const cyCorner = (-this.tmpVec.y * 0.5 + 0.5) * ch;
              if (cyCorner < mountainTopY) mountainTopY = cyCorner;
            }
          }
        }
        const desiredY = Math.max(
          topSafeY + ph * 0.5,
          Math.min(sy, mountainTopY - ph * 0.5 - 10),
        );
        const initialDy = Math.max(-maxLiftPx, Math.min(0, desiredY - sy));

        items.push({ sl, sx, sy, pw, ph, dx, cx, initialDy });
      }

      items.sort((a, b) => a.cx - b.cx || a.sl.slotIndex - b.sl.slotIndex);

      const placed: { left: number; right: number; top: number; bottom: number }[] = [];
      const padX = 6;
      const padY = 5;

      for (const item of items) {
        let dy = item.initialDy;
        const left = item.cx - item.pw * 0.5;
        const right = item.cx + item.pw * 0.5;

        for (let iter = 0; iter < 14; iter++) {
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
          left,
          right,
          top: item.sy + dy - item.ph * 0.5,
          bottom: item.sy + dy + item.ph * 0.5,
        });

        const sl = item.sl;
        const dxChanged = Number.isNaN(sl.lastLabelDx) || Math.abs(item.dx - sl.lastLabelDx) > 0.5;
        const dyChanged = Number.isNaN(sl.lastLabelDy) || Math.abs(dy - sl.lastLabelDy) > 0.5;
        if (dxChanged || dyChanged) {
          sl.lastLabelDx = item.dx;
          sl.lastLabelDy = dy;
          sl.labelPill.style.transform = `translate(${item.dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;

          const stemOffsetX = Math.max(
            item.dx - item.pw * 0.38,
            Math.min(item.dx + item.pw * 0.38, 0),
          );
          sl.labelStem.style.left = `calc(50% + ${stemOffsetX.toFixed(1)}px)`;

          const halfH = item.ph * 0.5;
          if (dy < -(halfH + 2)) {
            const stemTop = dy + item.ph;
            const stemH = Math.max(0, halfH - stemTop);
            sl.labelStem.style.top = `${stemTop.toFixed(1)}px`;
            sl.labelStem.style.height = `${stemH.toFixed(1)}px`;
            sl.labelStem.style.opacity = '0.45';
          } else if (dy > halfH + 2) {
            const stemH = Math.max(0, dy - halfH);
            sl.labelStem.style.top = `${halfH.toFixed(1)}px`;
            sl.labelStem.style.height = `${stemH.toFixed(1)}px`;
            sl.labelStem.style.opacity = '0.45';
          } else {
            sl.labelStem.style.opacity = '0';
          }
        }
      }

      // Discreet summit micro-tags (`REQ-3D-11`): fade out if directly colliding with main label pills or other summit tags
      const summitPadX = 4;
      const summitPadY = 3;
      const summitBottomSafeY = ch - 34;
      const summitPlaced = [...placed];
      for (const sl of this.slots) {
        sl.summitLabelObj.getWorldPosition(this.tmpVec);
        this.tmpVec.project(this.camera);
        let show = this.tmpVec.z <= 1;
        if (show) {
          const sx = (this.tmpVec.x * 0.5 + 0.5) * cw;
          const sy = (-this.tmpVec.y * 0.5 + 0.5) * ch - 10; // matches CSS translateY(-10px)
          const sw = sl.summitTagEl.offsetWidth || 68;
          const sh = sl.summitTagEl.offsetHeight || 16;
          const sLeft = sx - sw * 0.5;
          const sRight = sx + sw * 0.5;
          const sTop = sy - sh * 0.5;
          const sBottom = sy + sh * 0.5;
          if (sLeft < 4 || sRight > cw - 4 || sTop < 44 || sBottom > summitBottomSafeY) {
            show = false;
          } else {
            const collides = summitPlaced.some(
              (p) =>
                sLeft < p.right + summitPadX &&
                sRight > p.left - summitPadX &&
                sTop < p.bottom + summitPadY &&
                sBottom > p.top - summitPadY,
            );
            if (collides) {
              show = false;
            } else {
              summitPlaced.push({ left: sLeft, right: sRight, top: sTop, bottom: sBottom });
            }
          }
        }
        if (sl.lastSummitVisible !== show) {
          sl.lastSummitVisible = show;
          sl.summitTagEl.style.opacity = show ? '1' : '0';
        }
      }

      // Discreet 3D place, sector & peak landmarks (`REQ-LMK-03`): strict 2D anti-overlap below Priority-1 pills & summit tags
      const showLandmarks = store.state.showLandmarks;
      if (!showLandmarks) {
        for (const sl of this.slots) {
          for (const anc of sl.landmarkAnchors) {
            if (anc.lastVisible !== false) {
              anc.lastVisible = false;
              anc.tagEl.style.opacity = '0';
            }
          }
        }
      } else {
        const perSlotBudget = this.slots.length <= 2 ? 6 : this.slots.length <= 4 ? 4 : 2;
        const lmPadX = 4;
        const lmPadY = 3;
        const lmTopSafeY = 46;
        const lmBottomSafeY = ch - 36;
        const lmOccupied = [...summitPlaced];
        const perSlotShown = new Map<DioramaSlot, number>();
        const allLm: { sl: DioramaSlot; anc: LandmarkAnchor }[] = [];
        for (const sl of this.slots) {
          for (const anc of sl.landmarkAnchors) {
            allLm.push({ sl, anc });
          }
        }
        allLm.sort((a, b) => b.anc.landmark.priority - a.anc.landmark.priority);

        for (const { sl, anc } of allLm) {
          const shownForSlot = perSlotShown.get(sl) ?? 0;
          let show = false;
          if (shownForSlot < perSlotBudget) {
            anc.obj.getWorldPosition(this.tmpVec);
            this.tmpVec.project(this.camera);
            if (this.tmpVec.z >= -1 && this.tmpVec.z <= 1) {
              const sx = (this.tmpVec.x * 0.5 + 0.5) * cw;
              const sy = (-this.tmpVec.y * 0.5 + 0.5) * ch;
              const lw = anc.tagEl.offsetWidth || 72;
              const lh = anc.tagEl.offsetHeight || 18;
              const lLeft = sx - lw * 0.5;
              const lRight = sx + lw * 0.5;
              const lTop = sy - lh * 0.5;
              const lBottom = sy + lh * 0.5;
              if (lLeft >= 6 && lRight <= cw - 6 && lTop >= lmTopSafeY && lBottom <= lmBottomSafeY) {
                const collides = lmOccupied.some(
                  (p) =>
                    lLeft < p.right + lmPadX &&
                    lRight > p.left - lmPadX &&
                    lTop < p.bottom + lmPadY &&
                    lBottom > p.top - lmPadY,
                );
                if (!collides) {
                  show = true;
                  lmOccupied.push({ left: lLeft, right: lRight, top: lTop, bottom: lBottom });
                  perSlotShown.set(sl, shownForSlot + 1);
                }
              }
            }
          }
          if (anc.lastVisible !== show) {
            anc.lastVisible = show;
            anc.tagEl.style.opacity = show ? '1' : '0';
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
          if (sx < (isNarrow ? -6 : -18) || needed > 36) {
            ok = false;
          } else {
            shiftX = needed;
          }
        }
      }

      projected.push({ item, sx, sy, tw, th, shiftX, ok });
    }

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
      tryKeep(visibleCandidates[0]);
      tryKeep(visibleCandidates[visibleCandidates.length - 1]);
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
    for (const sl of this.slots) {
      sl.lastLabelDx = Number.NaN;
      sl.lastLabelDy = Number.NaN;
      sl.lastSummitVisible = null;
      for (const anc of sl.landmarkAnchors) anc.lastVisible = null;
    }
    for (const tk of this.towerTicks) {
      tk.lastVisible = null;
      tk.lastShiftX = Number.NaN;
    }
  }

  private handleKey(e: KeyboardEvent): void {
    if (store.state.route !== 'compare-3d') return;
    const nextMod = e.ctrlKey && e.shiftKey;
    if (nextMod !== this.ctrlShiftHeld) {
      this.ctrlShiftHeld = nextMod;
      this.syncHoverContourFromState();
    }
    if (store.state.commandPaletteOpen || store.state.inspirationsOpen) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k >= '1' && k <= '9') {
      this.focusSlot(Number(k) - 1);
    } else if (k === '0' || k === 'f') {
      this.focusOverview();
    } else if (k === 'a') {
      store.update({ align: store.state.align === 'absolute' ? 'base' : 'absolute' });
    } else if (k === 's') {
      this.setClimateMode(store.state.climateMode === 'winter_avg' ? 'live' : 'winter_avg');
    } else if (k === 't') {
      this.setCameraPreset('top');
    } else if (k === 'p') {
      this.setCameraPreset('profile');
    } else if (k === 'l') {
      store.update({ showLifts: !store.state.showLifts });
    } else if (k === 'i') {
      store.update({ showHoverContour: !store.state.showHoverContour });
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    const nextMod = e.ctrlKey && e.shiftKey;
    if (nextMod !== this.ctrlShiftHeld) {
      this.ctrlShiftHeld = nextMod;
      this.syncHoverContourFromState();
    }
  }

  private setClimateMode(mode: ClimateDisplayMode, dateIso?: string | null): void {
    const s = store.state;
    const nextLiveOrDate = mode === 'live' || mode === 'date';

    if (nextLiveOrDate) {
      this.winterAvgRequestSeq++;
      this.winterAvgAbort?.abort();
      this.winterAvgAbort = null;
      this.winterAvgLoading = false;
      this.winterAvgInFlightKey = '';

      const resolvedDate =
        mode === 'date' ? (dateIso ?? s.liveWeatherDate ?? getLastWinterDatePresets().feb15) : null;

      const patch: Partial<typeof store.state> = {
        climateMode: mode,
        liveWeatherDate: resolvedDate,
      };
      if (s.align === 'base') {
        store.showToast(t(s.lang, 'climate_switched_absolute'));
        patch.align = 'absolute';
      }
      store.update(patch);
      return;
    }

    // Leaving live/date -> abort live fetches & clear falling particles
    this.weatherRequestSeq++;
    this.weatherAbort?.abort();
    this.weatherAbort = null;
    this.liveWeatherMap.clear();
    this.weatherFailedSlugs.clear();
    this.weatherLoadedKey = '';
    this.weatherInFlightKey = '';
    this.weatherDataModeDateKey = '';
    this.weatherLoading = false;
    for (const sl of this.slots) {
      sl.built.setWeather(null);
      if (mode === 'off') sl.built.setSnowpack(null);
    }

    if (mode === 'off') {
      this.winterAvgRequestSeq++;
      this.winterAvgAbort?.abort();
      this.winterAvgAbort = null;
      this.winterAvgMap.clear();
      this.winterAvgFailedSlugs.clear();
      this.winterAvgLoadedKey = '';
      this.winterAvgInFlightKey = '';
      this.winterAvgLoading = false;
    }

    const patch: Partial<typeof store.state> = {
      climateMode: mode,
      liveWeatherDate: null,
    };
    if (mode === 'winter_avg' && s.align === 'base') {
      store.showToast(t(s.lang, 'climate_switched_absolute'));
      patch.align = 'absolute';
    }
    store.update(patch);
  }

  private syncFromStore(forceReload: boolean): void {
    const s = store.state;
    const dateBarVisible = s.climateMode === 'date';
    const dateBarVisChanged = dateBarVisible !== this.lastDateBarVisible;
    this.lastDateBarVisible = dateBarVisible;

    this.applyScenePalette();
    this.renderHud();
    this.renderLiveDateBar();
    this.renderLegend();
    this.renderRightPanel();
    this.renderScaleBanner();

    if (dateBarVisChanged) {
      window.setTimeout(() => this.handleResize(), 20);
    }

    const slugKey = s.compareSlugs.join(',');
    if (forceReload || slugKey !== this.loadedSlugKey) {
      this.loadedSlugKey = slugKey;
      void this.loadDioramas(s.compareSlugs);
    } else {
      this.syncBuildingsState();
      this.syncLandmarksState();
      this.syncClimateDataState();
      this.applyVisualUpdates();
      this.syncHoverContourFromState();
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

  // ---------- v1.2/v1.3 Lazy 3D Buildings Across All Visible Dioramas ----------
  private syncBuildingsState(): void {
    const s = store.state;
    if (!s.showBuildings) {
      if (this.buildingsAbort) {
        this.buildingsAbort.abort();
        this.buildingsAbort = null;
      }
      if (
        this.buildingsLoadedSlugs.size > 0 ||
        this.buildingsLoadingSlugs.size > 0 ||
        this.buildingsFailedSlugs.size > 0 ||
        this.buildingsUnavailableSlugs.size > 0
      ) {
        for (const sl of this.slots) sl.built.setBuildings(null);
        this.buildingsLoadedSlugs.clear();
        this.buildingsLoadingSlugs.clear();
        this.buildingsFailedSlugs.clear();
        this.buildingsUnavailableSlugs.clear();
        this.renderHud();
        this.renderRightPanel();
      }
      return;
    }

    if (this.slots.length === 0) return;
    const pendingSlots = this.slots.filter(
      (sl) =>
        !this.buildingsLoadedSlugs.has(sl.slug) &&
        !this.buildingsLoadingSlugs.has(sl.slug) &&
        !this.buildingsFailedSlugs.has(sl.slug) &&
        !this.buildingsUnavailableSlugs.has(sl.slug),
    );
    if (pendingSlots.length === 0) return;

    void this.loadBuildingsForSlots(pendingSlots);
  }

  private retryFailedBuildings(targetSlug?: string): void {
    if (!store.state.showBuildings) {
      store.update({ showBuildings: true });
      return;
    }
    const candidates = targetSlug
      ? this.slots.filter(
          (sl) =>
            sl.slug === targetSlug &&
            this.buildingsFailedSlugs.has(sl.slug) &&
            !this.buildingsLoadingSlugs.has(sl.slug),
        )
      : this.slots.filter(
          (sl) =>
            this.buildingsFailedSlugs.has(sl.slug) &&
            !this.buildingsLoadingSlugs.has(sl.slug),
        );
    if (candidates.length === 0) return;
    for (const sl of candidates) {
      this.buildingsFailedSlugs.delete(sl.slug);
    }
    void this.loadBuildingsForSlots(candidates);
  }

  private async loadBuildingsForSlots(pendingSlots: DioramaSlot[]): Promise<void> {
    if (!this.buildingsAbort || this.buildingsAbort.signal.aborted) {
      this.buildingsAbort = new AbortController();
    }
    const signal = this.buildingsAbort.signal;

    for (const sl of pendingSlots) {
      this.buildingsLoadingSlugs.add(sl.slug);
    }
    this.renderHud();
    this.renderRightPanel();

    let missingOriginNotified = false;
    let failedNotified = false;

    await Promise.all(
      pendingSlots.map(async (sl) => {
        if (!hasValidGeoOrigin(sl.built.pack.manifest)) {
          this.buildingsLoadingSlugs.delete(sl.slug);
          this.buildingsUnavailableSlugs.add(sl.slug);
          if (!missingOriginNotified) {
            missingOriginNotified = true;
            store.showToast(t(store.state.lang, 'buildings_unavailable'));
          }
          this.renderHud();
          this.renderRightPanel();
          return;
        }

        try {
          const res = await fetchDomainBuildings(sl.built.pack, signal, {
            healthMode: store.state.health.mode,
          });
          if (signal.aborted || !store.state.showBuildings) return;
          const liveSlot = this.slots.find((x) => x.slug === sl.slug);
          if (liveSlot) {
            liveSlot.built.setBuildings(res.buildings);
          }
          this.buildingsLoadingSlugs.delete(sl.slug);
          this.buildingsFailedSlugs.delete(sl.slug);
          this.buildingsLoadedSlugs.add(sl.slug);
          this.renderHud();
          this.renderRightPanel();
        } catch (err) {
          if (signal.aborted) return;
          this.buildingsLoadingSlugs.delete(sl.slug);
          if (err instanceof Error && err.message === 'PACK_MISSING_GEO_ORIGIN') {
            this.buildingsUnavailableSlugs.add(sl.slug);
            if (!missingOriginNotified) {
              missingOriginNotified = true;
              store.showToast(t(store.state.lang, 'buildings_unavailable'));
            }
          } else {
            this.buildingsFailedSlugs.add(sl.slug);
            if (!failedNotified) {
              failedNotified = true;
              store.showToast(t(store.state.lang, 'buildings_error'));
            }
          }
          this.renderHud();
          this.renderRightPanel();
        }
      }),
    );
  }

  private totalBuildingCount(): number {
    let total = 0;
    for (const sl of this.slots) total += sl.built.getBuildingCount();
    return total;
  }

  // ---------- v1.2/v1.3.1/v1.6 Batch Climate Data (`live` / `date` / `winter_avg`, `REQ-VIS-03`) ----------
  private syncClimateDataState(): void {
    const s = store.state;
    const mode = s.climateMode;

    if (mode !== 'live' && mode !== 'date') {
      if (this.weatherAbort) {
        this.weatherRequestSeq++;
        this.weatherAbort.abort();
        this.weatherAbort = null;
      }
      if (this.liveWeatherMap.size > 0 || this.weatherFailedSlugs.size > 0 || this.weatherLoading) {
        this.liveWeatherMap.clear();
        this.weatherFailedSlugs.clear();
        this.weatherLoadedKey = '';
        this.weatherInFlightKey = '';
        this.weatherDataModeDateKey = '';
        this.weatherLoading = false;
        for (const sl of this.slots) sl.built.setWeather(null);
      }
    }

    if (mode !== 'winter_avg') {
      if (this.winterAvgAbort) {
        this.winterAvgRequestSeq++;
        this.winterAvgAbort.abort();
        this.winterAvgAbort = null;
      }
      if (this.winterAvgMap.size > 0 || this.winterAvgFailedSlugs.size > 0 || this.winterAvgLoading) {
        this.winterAvgMap.clear();
        this.winterAvgFailedSlugs.clear();
        this.winterAvgLoadedKey = '';
        this.winterAvgInFlightKey = '';
        this.winterAvgLoading = false;
      }
    }

    if (mode === 'off') {
      for (const sl of this.slots) {
        sl.built.setWeather(null);
        sl.built.setSnowpack(null);
      }
      return;
    }

    if (this.slots.length === 0) return;

    if (mode === 'live' || mode === 'date') {
      const effectiveDate = mode === 'date' ? (s.liveWeatherDate ?? getLastWinterDatePresets().feb15) : null;
      const key = `${mode}|${this.slots.map((sl) => sl.slug).join(',')}|${effectiveDate ?? 'live'}`;
      if (key === this.weatherLoadedKey || (this.weatherLoading && key === this.weatherInFlightKey)) {
        return;
      }
      void this.loadLiveWeatherBatch(false);
    } else if (mode === 'winter_avg') {
      const key = `wavg|${this.slots.map((sl) => sl.slug).join(',')}`;
      if (key === this.winterAvgLoadedKey || (this.winterAvgLoading && key === this.winterAvgInFlightKey)) {
        return;
      }
      void this.loadWinterAverageBatch(false);
    }
  }

  private async loadLiveWeatherBatch(forceRetry: boolean): Promise<void> {
    if (this.slots.length === 0) return;
    const s = store.state;
    const mode = s.climateMode;
    if (mode !== 'live' && mode !== 'date') return;
    const dateIso = mode === 'date' ? (s.liveWeatherDate ?? getLastWinterDatePresets().feb15) : null;
    const slotSlugs = this.slots.map((sl) => sl.slug);
    const slotSlugSet = new Set(slotSlugs);
    const modeDateKey = `${mode}|${dateIso ?? 'live'}`;
    const key = `${mode}|${slotSlugs.join(',')}|${dateIso ?? 'live'}`;

    const seq = ++this.weatherRequestSeq;
    this.weatherAbort?.abort();
    const ctrl = new AbortController();
    this.weatherAbort = ctrl;
    this.weatherLoading = true;
    this.weatherInFlightKey = key;
    if (forceRetry || modeDateKey !== this.weatherDataModeDateKey) {
      this.liveWeatherMap.clear();
      this.weatherDataModeDateKey = modeDateKey;
      this.weatherLoadedKey = '';
    } else {
      // Preserve snapshots for unchanged resorts so they never flash carto_alpine while a new resort loads!
      for (const existingSlug of Array.from(this.liveWeatherMap.keys())) {
        if (!slotSlugSet.has(existingSlug)) this.liveWeatherMap.delete(existingSlug);
      }
    }
    this.weatherFailedSlugs.clear();
    this.renderLiveDateBar();
    this.renderRightPanel();

    const targets: WeatherDomainTarget[] = [];
    for (const sl of this.slots) {
      const coords = resolveDomainGeoCoords(sl.built.pack.manifest, s.catalogBySlug.get(sl.slug));
      if (coords) {
        targets.push({
          slug: sl.slug,
          lat: coords.lat,
          lon: coords.lon,
          p50ElevM: sl.built.pack.manifest.metrics.elevation_p50_m,
        });
      } else {
        this.weatherFailedSlugs.add(sl.slug);
      }
    }

    try {
      const fetched = await fetchBatchDomainWeather(targets, dateIso, ctrl.signal);
      if (
        seq !== this.weatherRequestSeq ||
        ctrl.signal.aborted ||
        store.state.climateMode !== mode ||
        (mode === 'date' &&
          (store.state.liveWeatherDate ?? getLastWinterDatePresets().feb15) !== dateIso) ||
        this.slots.map((x) => x.slug).join(',') !== slotSlugs.join(',')
      ) {
        return;
      }

      this.liveWeatherMap = fetched;
      this.weatherDataModeDateKey = modeDateKey;
      this.weatherFailedSlugs.clear();
      for (const sl of this.slots) {
        if (!fetched.has(sl.slug)) {
          this.weatherFailedSlugs.add(sl.slug);
        }
      }
      this.weatherLoadedKey = key;
      this.weatherLoading = false;
      this.weatherInFlightKey = '';

      this.applyScenePalette();
      this.applyVisualUpdates();
      this.renderHud();
      this.renderLiveDateBar();
      this.renderLegend();
      this.renderRightPanel();
    } catch {
      if (seq !== this.weatherRequestSeq || ctrl.signal.aborted) return;
      this.weatherLoading = false;
      this.weatherInFlightKey = '';
      this.weatherLoadedKey = key;
      this.liveWeatherMap.clear();
      for (const sl of this.slots) this.weatherFailedSlugs.add(sl.slug);
      this.applyScenePalette();
      this.applyVisualUpdates();
      this.renderLiveDateBar();
      this.renderRightPanel();
    } finally {
      if (seq === this.weatherRequestSeq) {
        this.weatherLoading = false;
        this.weatherInFlightKey = '';
      }
    }
  }

  private async loadWinterAverageBatch(forceRetry: boolean): Promise<void> {
    if (this.slots.length === 0) return;
    const s = store.state;
    if (s.climateMode !== 'winter_avg') return;
    const slotSlugs = this.slots.map((sl) => sl.slug);
    const slotSlugSet = new Set(slotSlugs);
    const key = `wavg|${slotSlugs.join(',')}`;

    const seq = ++this.winterAvgRequestSeq;
    this.winterAvgAbort?.abort();
    const ctrl = new AbortController();
    this.winterAvgAbort = ctrl;
    this.winterAvgLoading = true;
    this.winterAvgInFlightKey = key;
    if (forceRetry) {
      this.winterAvgMap.clear();
      this.winterAvgLoadedKey = '';
    } else {
      for (const existingSlug of Array.from(this.winterAvgMap.keys())) {
        if (!slotSlugSet.has(existingSlug)) this.winterAvgMap.delete(existingSlug);
      }
    }
    this.winterAvgFailedSlugs.clear();
    this.renderRightPanel();

    const targets = [];
    for (const sl of this.slots) {
      const coords = resolveDomainGeoCoords(sl.built.pack.manifest, s.catalogBySlug.get(sl.slug));
      if (coords) {
        targets.push({
          slug: sl.slug,
          lat: coords.lat,
          lon: coords.lon,
          p50ElevM: sl.built.pack.manifest.metrics.elevation_p50_m,
          packSnow: sl.built.pack.manifest.metrics.snow,
        });
      } else {
        this.winterAvgFailedSlugs.add(sl.slug);
      }
    }

    try {
      const fetched = await fetchBatchWinterAverageClimate(targets, ctrl.signal);
      if (
        seq !== this.winterAvgRequestSeq ||
        ctrl.signal.aborted ||
        store.state.climateMode !== 'winter_avg' ||
        this.slots.map((x) => x.slug).join(',') !== slotSlugs.join(',')
      ) {
        return;
      }

      this.winterAvgMap = fetched;
      this.winterAvgFailedSlugs.clear();
      for (const sl of this.slots) {
        if (!fetched.has(sl.slug)) {
          this.winterAvgFailedSlugs.add(sl.slug);
        }
      }
      this.winterAvgLoadedKey = key;
      this.winterAvgLoading = false;
      this.winterAvgInFlightKey = '';

      this.applyScenePalette();
      this.applyVisualUpdates();
      this.renderHud();
      this.renderLegend();
      this.renderRightPanel();
    } catch {
      if (seq !== this.winterAvgRequestSeq || ctrl.signal.aborted) return;
      this.winterAvgLoading = false;
      this.winterAvgInFlightKey = '';
      this.winterAvgLoadedKey = key;
      this.winterAvgMap.clear();
      for (const sl of this.slots) this.winterAvgFailedSlugs.add(sl.slug);
      this.applyScenePalette();
      this.applyVisualUpdates();
      this.renderRightPanel();
    } finally {
      if (seq === this.winterAvgRequestSeq) {
        this.winterAvgLoading = false;
        this.winterAvgInFlightKey = '';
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
      sl.displayOrder < 9
        ? s.lang === 'fr'
          ? `Touche ${sl.displayOrder + 1} · Zoomer`
          : `Key ${sl.displayOrder + 1} · Focus`
        : s.lang === 'fr'
          ? 'Zoomer sur cette maquette'
          : 'Focus this diorama';
    const exploreTitle = s.lang === 'fr' ? 'Explorer en solo 3D' : 'Explore Solo 3D';

    const wx =
      s.climateMode === 'live' || s.climateMode === 'date'
        ? this.liveWeatherMap.get(sl.slug)
        : undefined;
    const avg =
      s.climateMode === 'winter_avg' ? this.winterAvgMap.get(sl.slug) : undefined;
    const wxBadgeHtml = wx
      ? `<span class="dl-wx tabular">${describeWeatherIcon(wx, sl.built.pack.manifest.bounds_m.skiable_max_y_m)} ${fmtTempC(wx.tempP50C, s.units, s.lang)}</span>`
      : avg
        ? `<span class="dl-wx tabular">❄ ${fmtTempC(avg.meanWinterTempP50C, s.units, s.lang)}</span>`
        : '';

    sl.labelPill.classList.toggle('has-wx', Boolean(wx || avg));
    sl.labelPill.style.setProperty('--slot-color', col);
    sl.labelPill.style.padding = compact ? '2px 6px' : '';
    sl.labelPill.style.gap = compact ? '4px' : '';
    sl.labelPill.style.fontSize = compact ? '10.5px' : '';
    sl.labelStem.style.background = col;

    sl.labelPill.innerHTML = `
      <span class="slot-dot" style="background:${col};color:${txtCol}">${slotLabel(sl.slotIndex)}</span>
      <span class="dl-name" style="${compact ? 'max-width:92px' : ''}" title="${sl.built.pack.manifest.name}">${sl.built.pack.manifest.name}</span>
      <span class="dl-stat tabular">${areaLabel}</span>
      ${wxBadgeHtml}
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

  private renderSummitTagHtml(sl: DioramaSlot): void {
    const s = store.state;
    const summitM = sl.built.summitPointLocal.elevM;
    const text =
      s.align === 'base'
        ? `+${fmtElevM(Math.max(0, summitM - sl.built.pack.manifest.bounds_m.skiable_min_y_m), s.units, s.lang)}`
        : fmtElevM(summitM, s.units, s.lang);
    sl.summitTagEl.innerHTML = `<span class="st-tri">▲</span><span>${text}</span>`;
  }

  private async loadDioramas(slugs: string[]): Promise<void> {
    this.clearDioramas(new Set(slugs));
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
    const depths = ok.map((x) => x.pack!.manifest.bounds_m.depth_z_m * WORLD_SCALE);
    const avgW = widths.reduce((a, b) => a + b, 0) / widths.length;
    const avgD = depths.reduce((a, b) => a + b, 0) / depths.length;
    const gapX = Math.max(24, avgW * 0.24);
    const gapZ = Math.max(26, avgD * 0.28);

    // 1..4 dioramas: single horizontal row; 5..12 dioramas: multi-row 1:1 architectural grid (`3×2`, `4×2`, `4×3`)
    const cols = ok.length <= 4 ? ok.length : ok.length <= 6 ? 3 : 4;
    const rowCount = Math.ceil(ok.length / cols);
    const rowDepths: number[] = [];
    const rowWidths: number[] = [];
    for (let r = 0; r < rowCount; r++) {
      const start = r * cols;
      const end = Math.min(ok.length, start + cols);
      let maxD = 0;
      let sumW = 0;
      for (let i = start; i < end; i++) {
        if (depths[i] > maxD) maxD = depths[i];
        sumW += widths[i];
      }
      rowDepths.push(maxD);
      rowWidths.push(sumW + gapX * Math.max(0, end - start - 1));
    }

    const totalDepth = rowDepths.reduce((a, b) => a + b, 0) + gapZ * Math.max(0, rowCount - 1);
    const rowCenterZs: number[] = [];
    let zCursor = -totalDepth / 2;
    for (let r = 0; r < rowCount; r++) {
      rowCenterZs.push(zCursor + rowDepths[r] / 2);
      zCursor += rowDepths[r] + gapZ;
    }

    for (let r = 0; r < rowCount; r++) {
      const start = r * cols;
      const end = Math.min(ok.length, start + cols);
      const centerZ = rowCount === 1 ? 0 : rowCenterZs[r];
      let xCursor = -rowWidths[r] / 2;

      for (let i = start; i < end; i++) {
        const { slug, idx, pack } = ok[i];
        const w = widths[i];
        const centerX = xCursor + w / 2;
        xCursor += w + gapX;

        const built = buildDiorama(pack!, slotColor(idx, light), {
          exag: latest.exag,
          floorYWorld: floorWorld,
          colorBy: latest.colorBy,
          terrainMode: latest.terrainMode,
          mood: this.getSceneMood(),
          lightTheme: light,
          snowlineEnabled: false,
          snowlineM: latest.snowlineM,
        });

        built.root.position.set(centerX, 0, centerZ);
        this.scene.add(built.root);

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

        const summitAnchorWrap = document.createElement('div');
        summitAnchorWrap.style.pointerEvents = 'none';
        const summitTagEl = document.createElement('div');
        summitTagEl.className = 'summit-tag tabular';
        summitAnchorWrap.appendChild(summitTagEl);
        const summitLabelObj = new CSS2DObject(summitAnchorWrap);
        built.summitAnchorObj.add(summitLabelObj);

        const slot: DioramaSlot = {
          slug,
          slotIndex: idx,
          displayOrder: i,
          built,
          labelObj,
          labelPill: pill,
          labelStem: stem,
          summitLabelObj,
          summitTagEl,
          lastSummitVisible: null,
          lastLabelDx: Number.NaN,
          lastLabelDy: Number.NaN,
          targetY: 0,
          currentY: 0,
          centerX,
          centerZ,
          localLandmarks: [],
          osmCandidates: null,
          landmarksCatalogReady: false,
          osmFetched: false,
          osmFetching: false,
          landmarkAnchors: [],
        };
        this.slots.push(slot);
      }
    }

    for (const sl of this.slots) {
      this.renderSlotLabelHtml(sl);
      this.renderSummitTagHtml(sl);
      this.refreshSlotLocalLandmarks(sl);
    }

    this.applyScenePalette();
    this.applyVisualUpdates();

    // Restore shared 3D camera pose (`REQ-SHR-02`) if present, otherwise auto-fit overview
    const sharedCam = store.consumePendingShareCamera();
    if (sharedCam && this.camera && this.controls) {
      // Snap vertical alignment immediately so shared camera matches target table positions
      for (const sl of this.slots) {
        sl.currentY = sl.targetY;
        sl.built.root.position.y = sl.currentY;
      }
      this.camera.position.set(sharedCam.px, sharedCam.py, sharedCam.pz);
      this.controls.target.set(sharedCam.tx, sharedCam.ty, sharedCam.tz);
      this.controls.update();
    } else {
      this.focusOverview(true);
    }

    this.syncBuildingsState();
    this.syncLandmarksState();
    this.syncClimateDataState();
    this.renderRightPanel();
    this.renderLegend();
  }

  // ---------- v1.6.3 2-Tier 3D Place, Sector & Peak Landmarks (`REQ-LMK-01..04`) ----------
  private clearSlotLandmarkAnchors(sl: DioramaSlot): void {
    for (const anc of sl.landmarkAnchors) {
      sl.built.contentGroup.remove(anc.obj);
      anc.obj.element.remove();
    }
    sl.landmarkAnchors = [];
  }

  private mountSlotLandmarks(sl: DioramaSlot, landmarks: DomainLandmark3D[]): void {
    this.clearSlotLandmarkAnchors(sl);
    const s = store.state;
    const sorted = [...landmarks].sort((a, b) => b.priority - a.priority);
    for (const lm of sorted) {
      const wrap = document.createElement('div');
      wrap.style.pointerEvents = 'none';

      const tagEl = document.createElement('div');
      tagEl.className = `landmark-tag ${lm.kind === 'peak' ? 'is-peak' : 'is-place'}`;
      tagEl.style.opacity = '0';
      tagEl.style.pointerEvents = 'none';

      let elevSpan: HTMLSpanElement | null = null;
      if (lm.kind === 'peak') {
        const nameSpan = document.createElement('span');
        nameSpan.className = 'landmark-name';
        nameSpan.textContent = `△ ${lm.name}`;
        tagEl.appendChild(nameSpan);
        if (lm.displayElevM !== undefined && Number.isFinite(lm.displayElevM)) {
          elevSpan = document.createElement('span');
          elevSpan.className = 'landmark-elev tabular';
          elevSpan.textContent = `· ${fmtElevM(lm.displayElevM, s.units, s.lang)}`;
          tagEl.appendChild(elevSpan);
        }
      } else {
        const dot = document.createElement('span');
        dot.className = 'landmark-dot';
        tagEl.appendChild(dot);
        const nameSpan = document.createElement('span');
        nameSpan.className = 'landmark-name';
        nameSpan.textContent = lm.name;
        tagEl.appendChild(nameSpan);
      }

      wrap.appendChild(tagEl);
      const obj = new CSS2DObject(wrap);
      obj.position.set(
        lm.xM * WORLD_SCALE,
        (lm.elevM + 45) * WORLD_SCALE * s.exag,
        lm.zM * WORLD_SCALE,
      );
      sl.built.contentGroup.add(obj);
      sl.landmarkAnchors.push({
        landmark: lm,
        obj,
        tagEl,
        elevSpan,
        lastVisible: null,
      });
    }
  }

  private refreshSlotLocalLandmarks(sl: DioramaSlot): void {
    const s = store.state;
    const entry = s.catalogBySlug.get(sl.slug);
    sl.localLandmarks = extractLocalLandmarks(
      sl.built.pack,
      entry,
      s.catalog,
      s.catalogById,
    );
    sl.landmarksCatalogReady = s.catalogLoaded;
    const merged = sl.osmCandidates
      ? filterAndMergeOsmLandmarks(sl.localLandmarks, sl.osmCandidates, sl.built.pack)
      : sl.localLandmarks;
    this.mountSlotLandmarks(sl, merged);
  }

  private syncLandmarksState(): void {
    const s = store.state;
    if (this.slots.length === 0) return;

    // Re-extract Tier 1 local sectors as soon as `catalog.json` finishes loading on direct URL entry.
    // Wait for `catalogLoaded` before firing Tier 2 Overpass so mega-domains with >= 3 catalog sectors
    // (e.g. Les Trois Vallées, Les Portes du Soleil) never trigger redundant cold-load Overpass queries.
    if (!s.catalogLoaded) return;
    for (const sl of this.slots) {
      if (!sl.landmarksCatalogReady) {
        this.refreshSlotLocalLandmarks(sl);
      }
    }

    if (!s.showLandmarks || this.slots.length > 4) return;

    // Trigger quiet Tier 2 OSM enrichment only when <= 4 dioramas and slot lacks >= 3 local sectors or needs peaks
    const toEnrich = this.slots.filter((sl) => {
      if (sl.osmFetched || sl.osmFetching) return false;
      const sectorCount = sl.localLandmarks.filter((l) => l.kind === 'sector').length;
      const peakCount = sl.localLandmarks.filter((l) => l.kind === 'peak').length;
      return sectorCount < 3 || peakCount < 2;
    });
    if (toEnrich.length === 0) return;

    if (!this.landmarksAbort || this.landmarksAbort.signal.aborted) {
      this.landmarksAbort = new AbortController();
    }
    const ctrl = this.landmarksAbort;
    const seq = this.landmarksRequestSeq;

    for (const sl of toEnrich) {
      sl.osmFetching = true;
      void fetchOsmLandmarksForDomain(sl.built.pack, ctrl.signal)
        .then((osmCandidates) => {
          if (ctrl.signal.aborted || seq !== this.landmarksRequestSeq) return;
          if (!this.slots.includes(sl)) return;
          sl.osmFetching = false;
          sl.osmFetched = true;
          sl.osmCandidates = osmCandidates;
          if (osmCandidates.length > 0) {
            const merged = filterAndMergeOsmLandmarks(
              sl.localLandmarks,
              osmCandidates,
              sl.built.pack,
            );
            this.mountSlotLandmarks(sl, merged);
          }
        })
        .catch(() => {
          if (!this.slots.includes(sl)) return;
          sl.osmFetching = false;
          sl.osmFetched = true;
        });
    }
  }

  private getShareCameraState(): ShareCameraState | null {
    if (!this.camera || !this.controls || this.slots.length === 0) return null;
    return {
      px: this.camera.position.x,
      py: this.camera.position.y,
      pz: this.camera.position.z,
      tx: this.controls.target.x,
      ty: this.controls.target.y,
      tz: this.controls.target.z,
    };
  }

  private async captureShareSnapshot(): Promise<ShareSnapshotResult | null> {
    if (!this.renderer || !this.camera || this.slots.length === 0) return null;
    const s = store.state;
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';
    const palette = getMoodScenePalette(this.getSceneMood(), light);
    const summary = buildShareSummary(s);

    this.scene.updateMatrixWorld(true);
    const domains: SnapshotDomainBadge[] = this.slots.map((sl) => {
      const m = sl.built.pack.manifest;
      const wx =
        s.climateMode === 'live' || s.climateMode === 'date'
          ? this.liveWeatherMap.get(sl.slug)
          : undefined;
      const avg = s.climateMode === 'winter_avg' ? this.winterAvgMap.get(sl.slug) : undefined;
      const weatherText = wx
        ? `${describeWeatherIcon(wx, m.bounds_m.skiable_max_y_m)} ${fmtTempC(wx.tempP50C, s.units, s.lang)}`
        : avg
          ? `❄ ${fmtTempC(avg.meanWinterTempP50C, s.units, s.lang)}`
          : undefined;

      const summitM = sl.built.summitPointLocal.elevM;
      const summitText =
        s.align === 'base'
          ? `▲ +${fmtElevM(Math.max(0, summitM - m.bounds_m.skiable_min_y_m), s.units, s.lang)}`
          : `▲ ${fmtElevM(summitM, s.units, s.lang)}`;

      return {
        worldPos: sl.labelObj.getWorldPosition(new THREE.Vector3()),
        slotColorHex: slotColor(sl.slotIndex, light),
        slotTextHex: slotTextColor(light),
        slotBadge: slotLabel(sl.slotIndex),
        name: m.name,
        statText: fmtAreaHa(m.metrics.surface.groomed_surface_3d_ha, s.units, s.lang),
        weatherText,
        summitWorldPos: sl.built.getSummitWorldPosition(new THREE.Vector3()),
        summitText,
      };
    });

    const climateBit =
      s.climateMode === 'live'
        ? fr
          ? ' · Météo Live'
          : ' · Live Weather'
        : s.climateMode === 'date' && s.liveWeatherDate
          ? ` · ${s.liveWeatherDate}`
          : s.climateMode === 'winter_avg'
            ? fr
              ? ' · Moy. Hivernale'
              : ' · Winter Avg'
            : '';
    const alignBit =
      s.align === 'base' ? (fr ? ' · Base alignée' : ' · Aligned Base') : '';
    const subtitle = `${fr ? 'Échelle 1:1' : '1:1 Scale'} · Exag. ${s.exag.toFixed(1)}×${alignBit}${climateBit}`;
    const hasClimate = this.liveWeatherMap.size > 0 || this.winterAvgMap.size > 0;
    const footerRight = hasClimate
      ? 'snowline.etiennelescot.workers.dev · Open-Meteo'
      : 'snowline.etiennelescot.workers.dev';

    const landmarks: SnapshotLandmarkBadge[] = [];
    if (s.showLandmarks) {
      const visibleAnchors: LandmarkAnchor[] = [];
      for (const sl of this.slots) {
        for (const anc of sl.landmarkAnchors) {
          if (anc.lastVisible === true) visibleAnchors.push(anc);
        }
      }
      visibleAnchors.sort((a, b) => b.landmark.priority - a.landmark.priority);
      for (const anc of visibleAnchors) {
        const lm = anc.landmark;
        landmarks.push({
          worldPos: anc.obj.getWorldPosition(new THREE.Vector3()),
          name: lm.name,
          kind: lm.kind,
          elevText:
            lm.kind === 'peak' && lm.displayElevM !== undefined
              ? fmtElevM(lm.displayElevM, s.units, s.lang)
              : undefined,
        });
      }
    }

    return compose3DSnapshot({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      lightTheme: light,
      backgroundHex: palette.backgroundHex,
      title: summary.shortTitle,
      subtitle,
      footerRight,
      filename: `snowline-${summary.filenameSlug}.png`,
      domains,
      landmarks,
    });
  }

  private applyVisualUpdates(): void {
    const s = store.state;
    const light = s.theme === 'topo_light';
    const mode = s.climateMode;
    const isLiveOrDate = mode === 'live' || mode === 'date';
    const isWinterAvg = mode === 'winter_avg';

    for (const sl of this.slots) {
      const m = sl.built.pack.manifest;
      const floorM =
        s.align === 'absolute' ? this.tableFloorM : Math.max(0, m.bounds_m.terrain_min_y_m - 120);
      const floorWorld = floorM * WORLD_SCALE * s.exag;

      const wx = isLiveOrDate ? this.liveWeatherMap.get(sl.slug) ?? null : null;
      const avg = isWinterAvg ? this.winterAvgMap.get(sl.slug) ?? null : null;

      let slotSnowEnabled = false;
      let slotSnowM = 2000;
      let slotSnowDepthCm: number | null = null;
      let slotGridElevM: number | undefined = undefined;

      if (isLiveOrDate && wx) {
        slotSnowEnabled = true;
        slotSnowM = wx.rainSnowLineM;
        slotSnowDepthCm = wx.snowDepthCm;
        slotGridElevM = wx.gridElevM;
      } else if (isWinterAvg && avg) {
        slotSnowEnabled = true;
        slotSnowM = avg.meanRainSnowLineM;
        slotSnowDepthCm = avg.meanSnowDepthCm;
        slotGridElevM = avg.gridElevM;
      }

      const slotMood = this.getSlotMood(sl);

      sl.built.updateVerticalExaggeration(s.exag, floorWorld);
      sl.built.setStrataBase(s.align === 'base' ? m.bounds_m.skiable_min_y_m : 0);
      sl.built.updateTerrainStyle(
        s.terrainMode,
        light,
        slotSnowEnabled,
        slotSnowM,
        slotMood,
      );
      // Non-occluding cyan GLSL terrain isoline + outer perimeter wire rim (no flat glass sheet!)
      sl.built.setSnowline(slotSnowEnabled, slotSnowM, slotSnowEnabled);
      sl.built.setSnowpack(slotSnowDepthCm, slotGridElevM);
      sl.built.updateRunColors(s.colorBy, slotSnowEnabled, slotSnowM);
      sl.built.setWeather(wx);
      sl.built.liftsLines.visible = s.showLifts;
      if (sl.built.dagLine) sl.built.dagLine.visible = s.showDagChain;

      const rimMat = sl.built.rimLine.material as THREE.LineBasicMaterial;
      rimMat.color.set(slotColor(sl.slotIndex, light));
      this.renderSlotLabelHtml(sl);
      this.renderSummitTagHtml(sl);
      sl.lastLabelDx = Number.NaN;
      sl.lastLabelDy = Number.NaN;
      sl.lastSummitVisible = null;
      for (const anc of sl.landmarkAnchors) {
        anc.obj.position.y = (anc.landmark.elevM + 45) * WORLD_SCALE * s.exag;
        if (anc.elevSpan && anc.landmark.displayElevM !== undefined) {
          anc.elevSpan.textContent = `· ${fmtElevM(anc.landmark.displayElevM, s.units, s.lang)}`;
        }
        anc.lastVisible = null;
      }

      const bearingRad =
        s.orient === 'optimal' ? ((m.recommended_bearing_deg || 0) * Math.PI) / 180 : 0;
      sl.built.contentGroup.rotation.y = -bearingRad;

      sl.targetY =
        s.align === 'absolute'
          ? 0
          : (this.tableFloorM - m.bounds_m.skiable_min_y_m) * WORLD_SCALE * s.exag;

      sl.labelObj.position.y = m.bounds_m.terrain_max_y_m * WORLD_SCALE * s.exag + 6;
    }

    if (this.slots.length > 0) {
      const bounds = this.getTableBoundsWorld();
      this.rebuildGridAndTower(bounds);
    }

    this.renderScaleBanner();
  }

  private getTableBoundsWorld(): {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    spanX: number;
    spanZ: number;
    centerX: number;
    centerZ: number;
  } {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const sl of this.slots) {
      const hw = sl.built.widthWorld * 0.5;
      const hd = sl.built.depthWorld * 0.5;
      if (sl.centerX - hw < minX) minX = sl.centerX - hw;
      if (sl.centerX + hw > maxX) maxX = sl.centerX + hw;
      if (sl.centerZ - hd < minZ) minZ = sl.centerZ - hd;
      if (sl.centerZ + hd > maxZ) maxZ = sl.centerZ + hd;
    }
    if (!Number.isFinite(minX)) {
      return { minX: 0, maxX: 0, minZ: 0, maxZ: 0, spanX: 0, spanZ: 0, centerX: 0, centerZ: 0 };
    }
    return {
      minX,
      maxX,
      minZ,
      maxZ,
      spanX: maxX - minX,
      spanZ: maxZ - minZ,
      centerX: (minX + maxX) * 0.5,
      centerZ: (minZ + maxZ) * 0.5,
    };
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

  private rebuildGridAndTower(bounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    spanX: number;
    spanZ: number;
    centerX: number;
    centerZ: number;
  }): void {
    this.clearGridAndTower();
    if (this.slots.length === 0) return;

    const s = store.state;
    const light = s.theme === 'topo_light';
    const floorWorld = this.tableFloorM * WORLD_SCALE * s.exag;

    const maxSpan = Math.max(bounds.spanX, bounds.spanZ, 200);
    const size = Math.ceil((maxSpan + 120) / 50) * 50;
    const divisions = Math.round(size / 10);
    const grid = new THREE.GridHelper(
      size,
      divisions,
      light ? 0x64748b : 0x334155,
      light ? 0xbec7d4 : 0x1e293b,
    );
    grid.position.set(bounds.centerX, floorWorld - 0.08, bounds.centerZ);
    this.gridGroup.add(grid);

    const leftX = bounds.minX - 28;
    const towerZ = bounds.centerZ;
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
      new THREE.Vector3(leftX, floorWorld, towerZ),
      new THREE.Vector3(leftX, maxTick * WORLD_SCALE * s.exag, towerZ),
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
          new THREE.Vector3(leftX - 3, y, towerZ),
          new THREE.Vector3(leftX + 3, y, towerZ),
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
      obj.position.set(leftX - 6, y, towerZ);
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
    const endTarget = new THREE.Vector3(sl.centerX, midY, sl.centerZ);
    const endPos = new THREE.Vector3(
      sl.centerX,
      midY + Math.max(radius * 0.75, 18),
      sl.centerZ + Math.max(radius * 1.45, 28),
    );
    this.animateCamera(endPos, endTarget);
  }

  private focusOverview(instant = false): void {
    if (!this.camera || !this.controls || this.slots.length === 0) return;
    const bounds = this.getTableBoundsWorld();
    const leftEdge = bounds.minX - 42;
    const rightEdge = bounds.maxX + 24;
    const spanX = rightEdge - leftEdge;
    const midX = (leftEdge + rightEdge) * 0.5;
    const midZ = bounds.centerZ;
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
    const isMultiRow = this.slots.length > 4;
    const fitXDist = (spanX * 0.59) / Math.tan(hFovRad / 2);
    const fitZDist = isMultiRow
      ? (bounds.spanZ * 0.68) / Math.tan(vFovRad / 2) + bounds.spanZ * 0.52
      : bounds.spanZ * 1.65;
    const dist = Math.max(fitXDist, fitZDist, 80);
    const elevFactor = isMultiRow ? 0.56 : 0.42;
    const endTarget = new THREE.Vector3(midX, avgMidY, midZ);
    const endPos = new THREE.Vector3(midX, avgMidY + dist * elevFactor, midZ + dist * 1.02);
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
        <div class="climate-seg" id="c3d-climate-seg" role="group">
          <button type="button" data-climate="live" id="c3d-cm-live"><span class="live-pulse-dot"></span><span id="c3d-cm-live-lbl"></span></button>
          <button type="button" data-climate="date" id="c3d-cm-date"></button>
          <button type="button" data-climate="winter_avg" id="c3d-cm-wavg"></button>
        </div>
        <select class="hud-select" id="hud-colorby">
          <option value="difficulty"></option>
          <option value="slope"></option>
          <option value="linear_audit"></option>
          <option value="snowmaking"></option>
        </select>
        <button type="button" class="pill-toggle pill-overlay" id="hud-overlay-aspect"></button>
        <button type="button" class="pill-toggle pill-overlay" id="hud-overlay-hypso"></button>
        <button class="pill-toggle pill-buildings" id="hud-buildings"></button>
        <button type="button" class="pill-toggle pill-landmarks" id="hud-landmarks"></button>
        <button class="pill-toggle" id="hud-lifts"></button>
        <button class="pill-toggle" id="hud-dag"></button>
        <button class="pill-toggle pill-contour" id="hud-contour"></button>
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

    hud.querySelectorAll<HTMLButtonElement>('[data-climate]').forEach((b) => {
      b.addEventListener('click', () => {
        const mode = b.dataset.climate as ClimateDisplayMode;
        this.setClimateMode(mode);
      });
    });

    hud.querySelector<HTMLSelectElement>('#hud-colorby')?.addEventListener('change', (e) => {
      store.update({ colorBy: (e.target as HTMLSelectElement).value as PisteColorMode });
    });

    hud.querySelector('#hud-overlay-aspect')?.addEventListener('click', () => {
      store.update({
        terrainMode: store.state.terrainMode === 'aspect' ? 'alpine_topo' : 'aspect',
      });
    });
    hud.querySelector('#hud-overlay-hypso')?.addEventListener('click', () => {
      store.update({
        terrainMode: store.state.terrainMode === 'hypsometry' ? 'alpine_topo' : 'hypsometry',
      });
    });

    hud.querySelector('#hud-buildings')?.addEventListener('click', (ev) => {
      const clickedRetry = Boolean((ev.target as HTMLElement | null)?.closest('.pill-retry'));
      if (store.state.showBuildings && this.buildingsFailedSlugs.size > 0) {
        if (clickedRetry || this.buildingsLoadingSlugs.size === 0) {
          this.retryFailedBuildings();
          return;
        }
      }
      store.update({ showBuildings: !store.state.showBuildings });
    });

    hud.querySelector('#hud-landmarks')?.addEventListener('click', () => {
      store.update({ showLandmarks: !store.state.showLandmarks });
    });
    hud.querySelector('#hud-lifts')?.addEventListener('click', () => {
      store.update({ showLifts: !store.state.showLifts });
    });
    hud.querySelector('#hud-dag')?.addEventListener('click', () => {
      store.update({ showDagChain: !store.state.showDagChain });
    });
    hud.querySelector('#hud-contour')?.addEventListener('click', () => {
      store.update({ showHoverContour: !store.state.showHoverContour });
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
    hud.querySelector<HTMLElement>('#hud-exag-readout')!.textContent = `${s.exag.toFixed(1)}×`;
    const exagInput = hud.querySelector<HTMLInputElement>('#hud-exag')!;
    if (document.activeElement !== exagInput) exagInput.value = String(s.exag);

    const orientOpt = hud.querySelector<HTMLButtonElement>('#hud-orient-opt')!;
    const orientNorth = hud.querySelector<HTMLButtonElement>('#hud-orient-north')!;
    orientOpt.textContent = t(s.lang, 'orient_optimal');
    orientNorth.textContent = t(s.lang, 'orient_north');
    orientOpt.classList.toggle('active', s.orient === 'optimal');
    orientNorth.classList.toggle('active', s.orient === 'north');

    const climateSeg = hud.querySelector<HTMLElement>('#c3d-climate-seg')!;
    climateSeg.setAttribute('aria-label', t(s.lang, 'climate_group_aria'));
    const cmLive = hud.querySelector<HTMLButtonElement>('#c3d-cm-live')!;
    const cmDate = hud.querySelector<HTMLButtonElement>('#c3d-cm-date')!;
    const cmWavg = hud.querySelector<HTMLButtonElement>('#c3d-cm-wavg')!;

    hud.querySelector<HTMLElement>('#c3d-cm-live-lbl')!.textContent = `⚡ ${t(s.lang, 'climate_live')}`;
    cmLive.classList.toggle('active', s.climateMode === 'live');
    cmLive.classList.toggle('is-live', s.climateMode === 'live');
    cmLive.title = `${t(s.lang, 'live_attribution')} · ${fr ? 'Touche S' : 'Key S'}`;

    cmDate.textContent = `📅 ${t(s.lang, 'climate_date')}`;
    cmDate.classList.toggle('active', s.climateMode === 'date');
    cmDate.classList.toggle('is-date', s.climateMode === 'date');
    cmDate.title = t(s.lang, 'live_date_aria');

    cmWavg.textContent = `❄ ${t(s.lang, 'climate_winter_avg')}`;
    cmWavg.classList.toggle('active', s.climateMode === 'winter_avg');
    cmWavg.classList.toggle('is-wavg', s.climateMode === 'winter_avg');
    cmWavg.title = `${t(s.lang, 'wavg_lpn_title')} · ${fr ? 'Touche S' : 'Key S'}`;

    const colorSel = hud.querySelector<HTMLSelectElement>('#hud-colorby')!;
    colorSel.setAttribute('aria-label', fr ? 'Coloration des pistes' : 'Run coloring');
    colorSel.options[0].textContent = t(s.lang, 'color_difficulty');
    colorSel.options[1].textContent = t(s.lang, 'color_slope');
    colorSel.options[2].textContent = t(s.lang, 'color_linear_audit');
    colorSel.options[3].textContent = t(s.lang, 'color_snowmaking');
    colorSel.value = s.colorBy;

    const aspectBtn = hud.querySelector<HTMLButtonElement>('#hud-overlay-aspect')!;
    const aspectOn = s.terrainMode === 'aspect';
    aspectBtn.classList.toggle('active', aspectOn);
    aspectBtn.setAttribute('aria-pressed', String(aspectOn));
    aspectBtn.innerHTML = `🧭 <span>${t(s.lang, 'overlay_aspect_btn')}</span>`;
    aspectBtn.title = t(s.lang, 'overlay_aspect_tip');

    const hypsoBtn = hud.querySelector<HTMLButtonElement>('#hud-overlay-hypso')!;
    const hypsoOn = s.terrainMode === 'hypsometry';
    hypsoBtn.classList.toggle('active', hypsoOn);
    hypsoBtn.setAttribute('aria-pressed', String(hypsoOn));
    hypsoBtn.innerHTML = `📊 <span>${t(s.lang, 'overlay_hypso_btn')}</span>`;
    hypsoBtn.title = t(s.lang, 'overlay_hypso_tip');

    const bldBtn = hud.querySelector<HTMLButtonElement>('#hud-buildings')!;
    const bldLoading = this.buildingsLoadingSlugs.size > 0;
    const bldTotal = this.totalBuildingCount();
    const bldFailedCount = this.buildingsFailedSlugs.size;
    bldBtn.classList.toggle('active', s.showBuildings);
    bldBtn.classList.toggle('is-retry', s.showBuildings && !bldLoading && bldFailedCount > 0);
    const bldBadge =
      s.showBuildings && !bldLoading && bldTotal > 0
        ? `<span class="pill-count tabular">${fmtNumber(bldTotal, s.lang)}</span>`
        : '';
    const bldRetryBadge =
      s.showBuildings && !bldLoading && bldFailedCount > 0
        ? `<span class="pill-retry" title="${t(s.lang, 'buildings_retry')}">↻</span>`
        : '';
    bldBtn.innerHTML = `${bldLoading ? '<span class="spinner-xs"></span>' : '🏢'} <span>${t(s.lang, 'buildings_toggle')}</span>${bldBadge}${bldRetryBadge}`;
    if (s.showBuildings && bldFailedCount > 0) {
      bldBtn.title = `${bldFailedCount} ${t(s.lang, 'buildings_partial_failed')} · ${OVERPASS_ATTRIBUTION}`;
    } else if (s.showBuildings && bldTotal > 0) {
      const perResort = this.slots
        .filter((sl) => this.buildingsLoadedSlugs.has(sl.slug))
        .map((sl) => `${sl.built.pack.manifest.name}: ${fmtNumber(sl.built.getBuildingCount(), s.lang)}`)
        .join(' · ');
      bldBtn.title = `${perResort || `${fmtNumber(bldTotal, s.lang)} ${t(s.lang, 'buildings_count_tooltip')}`} · ${OVERPASS_ATTRIBUTION}`;
    } else {
      bldBtn.title = t(s.lang, 'bld_attribution');
    }

    const landmarksBtn = hud.querySelector<HTMLButtonElement>('#hud-landmarks')!;
    landmarksBtn.textContent = `📍 ${t(s.lang, 'landmarks_toggle')}`;
    landmarksBtn.title = t(s.lang, 'landmarks_tooltip');
    landmarksBtn.setAttribute('aria-pressed', String(s.showLandmarks));
    landmarksBtn.classList.toggle('active', s.showLandmarks);

    const liftsBtn = hud.querySelector<HTMLButtonElement>('#hud-lifts')!;
    liftsBtn.textContent = t(s.lang, 'lifts_toggle');
    liftsBtn.title = fr ? 'Touche L' : 'Key L';
    liftsBtn.classList.toggle('active', s.showLifts);

    const dagBtn = hud.querySelector<HTMLButtonElement>('#hud-dag')!;
    dagBtn.textContent = `⚡ ${t(s.lang, 'dag_toggle')}`;
    dagBtn.classList.toggle('active-rose', s.showDagChain);

    const contourBtn = hud.querySelector<HTMLButtonElement>('#hud-contour')!;
    contourBtn.textContent = `〰 ${t(s.lang, 'contour_toggle')}`;
    contourBtn.title = t(s.lang, 'contour_tooltip');
    contourBtn.setAttribute('aria-pressed', String(s.showHoverContour));
    contourBtn.classList.toggle('active-amber', s.showHoverContour);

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

  private mountLiveDateBar(): void {
    const bar = this.root.querySelector<HTMLElement>('#c3d-live-bar')!;
    bar.innerHTML = `
      <div class="live-date-presets">
        <button class="live-preset-btn" data-live-preset="dec15" id="c3d-lp-dec15"></button>
        <button class="live-preset-btn" data-live-preset="jan15" id="c3d-lp-jan15"></button>
        <button class="live-preset-btn" data-live-preset="feb15" id="c3d-lp-feb15"></button>
        <button class="live-preset-btn" data-live-preset="mar15" id="c3d-lp-mar15"></button>
        <input type="date" class="live-date-input" id="c3d-live-date-input" min="2015-01-01" />
      </div>
      <div class="live-date-meta">
        <span id="c3d-live-status"></span>
        <span class="live-attr-text">${OPEN_METEO_ATTRIBUTION}</span>
        <button class="btn-ghost btn-xs" id="c3d-live-close">×</button>
      </div>
    `;

    bar.querySelectorAll<HTMLButtonElement>('[data-live-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presets = getLastWinterDatePresets();
        const p = btn.dataset.livePreset as keyof typeof presets;
        if (presets[p]) {
          this.setClimateMode('date', presets[p]);
        }
      });
    });

    const dateInput = bar.querySelector<HTMLInputElement>('#c3d-live-date-input')!;
    dateInput.addEventListener('change', () => {
      const val = dateInput.value.trim();
      const today = formatLocalTodayIso();
      if (!val || val >= today) {
        this.setClimateMode('live');
      } else {
        this.setClimateMode('date', val);
      }
    });

    bar.querySelector('#c3d-live-close')?.addEventListener('click', () => {
      this.setClimateMode('live');
    });

    this.liveBarMounted = true;
  }

  private renderLiveDateBar(): void {
    if (!this.liveBarMounted) this.mountLiveDateBar();
    const s = store.state;
    const bar = this.root.querySelector<HTMLElement>('#c3d-live-bar')!;
    const showBar = s.climateMode === 'date';
    bar.classList.toggle('hidden', !showBar);
    if (!showBar) return;

    const presets = getLastWinterDatePresets();
    const activeDate = s.liveWeatherDate ?? presets.feb15;

    const decBtn = bar.querySelector<HTMLButtonElement>('#c3d-lp-dec15')!;
    decBtn.textContent = `❄ ${t(s.lang, 'live_preset_dec15')}`;
    decBtn.classList.toggle('active', activeDate === presets.dec15);
    decBtn.classList.toggle('is-hist', activeDate === presets.dec15);

    const janBtn = bar.querySelector<HTMLButtonElement>('#c3d-lp-jan15')!;
    janBtn.textContent = `❄ ${t(s.lang, 'live_preset_jan15')}`;
    janBtn.classList.toggle('active', activeDate === presets.jan15);
    janBtn.classList.toggle('is-hist', activeDate === presets.jan15);

    const febBtn = bar.querySelector<HTMLButtonElement>('#c3d-lp-feb15')!;
    febBtn.textContent = `❄ ${t(s.lang, 'live_preset_feb15')}`;
    febBtn.classList.toggle('active', activeDate === presets.feb15);
    febBtn.classList.toggle('is-hist', activeDate === presets.feb15);

    const marBtn = bar.querySelector<HTMLButtonElement>('#c3d-lp-mar15')!;
    marBtn.textContent = `❄ ${t(s.lang, 'live_preset_mar15')}`;
    marBtn.classList.toggle('active', activeDate === presets.mar15);
    marBtn.classList.toggle('is-hist', activeDate === presets.mar15);

    const dateInput = bar.querySelector<HTMLInputElement>('#c3d-live-date-input')!;
    dateInput.max = formatLocalTodayIso();
    dateInput.setAttribute('aria-label', t(s.lang, 'live_date_aria'));
    if (document.activeElement !== dateInput) {
      dateInput.value = activeDate;
    }

    const statusEl = bar.querySelector<HTMLElement>('#c3d-live-status')!;
    statusEl.innerHTML = this.weatherLoading
      ? `<span class="spinner-xs"></span> ${t(s.lang, 'live_loading')}`
      : '';

    const closeBtn = bar.querySelector<HTMLButtonElement>('#c3d-live-close')!;
    closeBtn.setAttribute('aria-label', t(s.lang, 'close'));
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
    const maxKey = Math.min(9, this.slots.length);
    const hintHtml =
      ratio >= 3
        ? `<span class="scale-alert">${
            fr
              ? `Rapport largeur ×${ratio.toFixed(1)} · Touches 1–${maxKey} pour zoomer`
              : `Width ratio ×${ratio.toFixed(1)} · Keys 1–${maxKey} to focus`
          }</span>`
        : `<span class="muted">${
            fr
              ? `Touches 1–${maxKey} Focus · 0 Vue globale · A Alt/Base · S Live/Moy.`
              : `Keys 1–${maxKey} Focus · 0 Overview · A Elev/Base · S Live/Avg`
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
    const effectiveMood = this.getSceneMood();
    const brightSurface =
      effectiveMood === 'bluebird_snow' ||
      effectiveMood === 'storm_powder' ||
      (effectiveMood === 'carto_alpine' && light);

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
      const blackSwatchStyle = brightSurface
        ? light
          ? 'background:#0f172a;box-shadow:0 0 0 1px rgba(15,23,42,0.55)'
          : 'background:#0f172a;box-shadow:0 0 0 1px rgba(226,232,240,0.45)'
        : 'background:#e2e8f0';
      runLegend = `
        <span class="leg-item"><i style="background:#22c55e"></i>${fr ? 'Vert' : 'Green'}</span>
        <span class="leg-item"><i style="background:#3b82f6"></i>${fr ? 'Bleu' : 'Blue'}</span>
        <span class="leg-item"><i style="background:#ef4444"></i>${fr ? 'Rouge' : 'Red'}</span>
        <span class="leg-item"><i style="${blackSwatchStyle}"></i>${fr ? 'Noir' : 'Black'}</span>
        <span class="leg-item"><i style="background:#eab308"></i>Freeride</span>
      `;
    }

    const overlayLegend =
      s.terrainMode === 'aspect'
        ? `
          <span class="muted" style="opacity:0.45">|</span>
          <span class="leg-item"><i style="background:${light ? '#0284c7' : '#33adeb'};height:7px"></i><i style="background:${light ? '#d97706' : '#d67830'};height:7px"></i>${t(s.lang, 'legend_aspect')}</span>
        `
        : s.terrainMode === 'hypsometry'
          ? `
            <span class="muted" style="opacity:0.45">|</span>
            <span class="leg-item">📊 ${t(s.lang, 'legend_hypso')}</span>
          `
          : '';

    const visualKeyLegend =
      s.climateMode === 'live' || s.climateMode === 'date'
        ? `
          <span class="muted" style="opacity:0.45">|</span>
          <span class="leg-item"><i class="leg-cyan-isoline"></i>${t(s.lang, 'vkey_lpn_short')}</span>
          <span class="leg-item"><i class="leg-snowpack-swatch"></i>${t(s.lang, 'vkey_snowpack_short')}</span>
        `
        : s.climateMode === 'winter_avg'
          ? `
            <span class="muted" style="opacity:0.45">|</span>
            <span class="leg-item"><i class="leg-cyan-isoline"></i>${t(s.lang, 'vkey_wavg_lpn_short')}</span>
            <span class="leg-item"><i class="leg-snowpack-swatch"></i>${t(s.lang, 'vkey_wavg_snowpack_short')}</span>
          `
          : '';

    el.innerHTML = `${runLegend}${overlayLegend}${visualKeyLegend}`;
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
              ? `Choisissez une inspiration ou épinglez jusqu’à ${MAX_COMPARE_SLOTS} domaines depuis la Bible (Ctrl+K).`
              : `Pick a curated inspiration or pin up to ${MAX_COMPARE_SLOTS} domains from the Bible (Ctrl+K).`
          }</p>
          <div class="c3d-insp-row" style="margin-top:10px">
            <button type="button" class="btn-secondary btn-sm btn-insp-main" id="c3d-open-insp">✨ ${t(s.lang, 'insp_btn')} (${PRESET_DUELS.length})</button>
            <button type="button" class="btn-secondary btn-sm" id="c3d-surprise-insp" title="${t(s.lang, 'insp_surprise_tip')}" aria-label="${t(s.lang, 'insp_surprise')}">🎲</button>
          </div>
        </div>
      `;
      panel.querySelector('#c3d-open-insp')?.addEventListener('click', () => {
        store.openInspirations();
      });
      panel.querySelector('#c3d-surprise-insp')?.addEventListener('click', () => {
        const pick = pickSurpriseComparison(store.state.compareSlugs);
        store.openCompare3D(pick.slugs, {
          climateMode: pick.climateMode ?? 'live',
          liveDate: pick.liveDate,
        });
      });
      return;
    }

    const baseSurf =
      this.slots[0]?.built.pack.manifest.metrics.surface.groomed_surface_3d_ha ?? 0;
    const baseSlotLbl = this.slots[0] ? slotLabel(this.slots[0].slotIndex) : 'A';
    const readyCount = s.catalog.filter((e) => e.has_3d_pack).length;

    let snowBlock = '';
    let snowpackBlock = '';
    if ((s.climateMode === 'live' || s.climateMode === 'date') && this.slots.length > 0) {
      const hasAnyWx = this.liveWeatherMap.size > 0;
      const dateLbl =
        s.climateMode === 'date'
          ? formatShortDateIso(
              s.liveWeatherDate ?? getLastWinterDatePresets().feb15,
              s.lang,
            )
          : t(s.lang, 'live_now');
      snowBlock = `
        <div class="panel-block snow-live-card lpn-panel-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px">
            <h4 style="margin:0">🌧/❄ ${t(s.lang, 'lpn_block_title')} · ${dateLbl}</h4>
            ${
              this.weatherFailedSlugs.size > 0 && !this.weatherLoading
                ? `<button class="btn-secondary btn-xs" id="c3d-wx-retry">${t(s.lang, 'live_retry')}</button>`
                : ''
            }
          </div>
          <p class="panel-micro-hint">${t(s.lang, 'lpn_micro_caption_compare')}</p>
          ${
            this.weatherLoading && !hasAnyWx
              ? `<div class="muted" style="font-size:11.5px"><span class="spinner-xs"></span> ${t(s.lang, 'live_loading')}</div>`
              : this.slots
                  .map((sl) => {
                    const wx = this.liveWeatherMap.get(sl.slug);
                    const col = slotColor(sl.slotIndex, light);
                    if (!wx) {
                      return `
                        <div class="surv-row">
                          <div class="surv-head">
                            <span><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                            <span class="muted">—</span>
                          </div>
                        </div>
                      `;
                    }
                    const surv = computeAboveSnowline(
                      sl.built.pack.manifest.metrics.hypsometry_bins,
                      wx.rainSnowLineM,
                    );
                    return `
                      <div class="surv-row">
                        <div class="surv-head">
                          <span><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                          <strong class="tabular">${fmtPct(surv.survivingSurfacePct, s.lang, 0)}</strong>
                        </div>
                        <div class="surv-bar"><span style="width:${surv.survivingSurfacePct}%;background:${col}"></span></div>
                        <div class="surv-sub tabular">${t(s.lang, 'live_rainsnow')} ${fmtElevM(wx.rainSnowLineM, s.units, s.lang)} · ${fmtAreaHa(surv.survivingSurfaceHa, s.units, s.lang)} · ${fmtLengthKm(surv.survivingLinearKm, s.units, s.lang)}</div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      `;

      snowpackBlock = `
        <div class="panel-block snowpack-panel-card">
          <h4>🏔 ${t(s.lang, 'snowpack_block_title')} · ${dateLbl}</h4>
          <p class="panel-micro-hint">${t(s.lang, 'snowpack_scale_label')}: 0–${fmtSnowCm(200, s.units, s.lang)}</p>
          ${
            this.weatherLoading && !hasAnyWx
              ? `<div class="muted" style="font-size:11.5px"><span class="spinner-xs"></span> ${t(s.lang, 'live_loading')}</div>`
              : this.slots
                  .map((sl) => {
                    const wx = this.liveWeatherMap.get(sl.slug);
                    const col = slotColor(sl.slotIndex, light);
                    if (!wx) {
                      return `
                        <div class="sp-row">
                          <div class="sp-head">
                            <span class="sp-name"><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                            <span class="muted">—</span>
                          </div>
                        </div>
                      `;
                    }
                    const sp = classifySnowpack(wx.snowDepthCm);
                    const fresh24 = formatFreshSnow(wx.freshSnow24hCm, s.units, s.lang);
                    const fresh72 = formatFreshSnow(wx.freshSnow72hCm, s.units, s.lang);
                    const depthHtml =
                      sp.tier === 'bare'
                        ? `<span class="snowpack-bare-badge">${t(s.lang, 'snowpack_bare_ground')} (${fmtSnowCm(0, s.units, s.lang)})</span>`
                        : sp.tier === 'unknown'
                          ? `<strong class="muted">—</strong>`
                          : `<strong class="tabular">${fmtSnowCm(wx.snowDepthCm, s.units, s.lang)}</strong>${
                              sp.labelKey
                                ? `<span class="snowpack-level-pill is-${sp.tier}">${t(s.lang, sp.labelKey)}</span>`
                                : ''
                            }`;
                    return `
                      <div class="sp-row">
                        <div class="sp-head">
                          <span class="sp-name"><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                          <span class="sp-val-wrap">${depthHtml}</span>
                        </div>
                        <div class="snowpack-bar-track"><span class="snowpack-bar-fill is-${sp.tier}" style="width:${sp.pct.toFixed(1)}%"></span></div>
                        <div class="sp-sub tabular">
                          <span>${t(s.lang, 'live_at_grid')} ${fmtElevM(wx.gridElevM, s.units, s.lang)}</span>
                          <span class="mdc-wx-fresh">${fresh24}/24h · ${fresh72}/72h</span>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
          <div style="font-size:10px;color:var(--text-muted);margin-top:4px">${t(s.lang, 'live_attribution')}</div>
        </div>
      `;
    } else if (s.climateMode === 'winter_avg' && this.slots.length > 0) {
      const hasAnyAvg = this.winterAvgMap.size > 0;
      const snowThresh = fmtSnowThresholdCm(30, s.units, s.lang);
      snowBlock = `
        <div class="panel-block snow-live-card lpn-panel-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px">
            <h4 style="margin:0">❄ ${t(s.lang, 'wavg_lpn_title')}</h4>
            ${
              this.winterAvgFailedSlugs.size > 0 && !this.winterAvgLoading
                ? `<button class="btn-secondary btn-xs" id="c3d-wavg-retry">${t(s.lang, 'live_retry')}</button>`
                : ''
            }
          </div>
          <p class="panel-micro-hint">${t(s.lang, 'wavg_lpn_hint')}</p>
          ${
            this.winterAvgLoading && !hasAnyAvg
              ? `<div class="muted" style="font-size:11.5px"><span class="spinner-xs"></span> ${t(s.lang, 'wavg_loading')}</div>`
              : this.slots
                  .map((sl) => {
                    const avg = this.winterAvgMap.get(sl.slug);
                    const col = slotColor(sl.slotIndex, light);
                    if (!avg) {
                      return `
                        <div class="surv-row">
                          <div class="surv-head">
                            <span><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                            <span class="muted">—</span>
                          </div>
                        </div>
                      `;
                    }
                    const surv = computeAboveSnowline(
                      sl.built.pack.manifest.metrics.hypsometry_bins,
                      avg.meanRainSnowLineM,
                    );
                    return `
                      <div class="surv-row">
                        <div class="surv-head">
                          <span><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                          <strong class="tabular">${fmtPct(surv.survivingSurfacePct, s.lang, 0)}</strong>
                        </div>
                        <div class="surv-bar"><span style="width:${surv.survivingSurfacePct}%;background:${col}"></span></div>
                        <div class="surv-sub tabular">${t(s.lang, 'live_rainsnow')} ${fmtElevM(avg.meanRainSnowLineM, s.units, s.lang)} · ${fmtAreaHa(surv.survivingSurfaceHa, s.units, s.lang)} · ${fmtLengthKm(surv.survivingLinearKm, s.units, s.lang)}</div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      `;

      snowpackBlock = `
        <div class="panel-block snowpack-panel-card">
          <h4>🏔 ${t(s.lang, 'wavg_snowpack_title')}</h4>
          <p class="panel-micro-hint">${t(s.lang, 'snowpack_scale_label')}: 0–${fmtSnowCm(200, s.units, s.lang)}</p>
          ${
            this.winterAvgLoading && !hasAnyAvg
              ? `<div class="muted" style="font-size:11.5px"><span class="spinner-xs"></span> ${t(s.lang, 'wavg_loading')}</div>`
              : this.slots
                  .map((sl) => {
                    const avg = this.winterAvgMap.get(sl.slug);
                    const col = slotColor(sl.slotIndex, light);
                    if (!avg) {
                      return `
                        <div class="sp-row">
                          <div class="sp-head">
                            <span class="sp-name"><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                            <span class="muted">—</span>
                          </div>
                        </div>
                      `;
                    }
                    const sp = classifySnowpack(avg.meanSnowDepthCm);
                    const depthHtml =
                      sp.tier === 'bare'
                        ? `<span class="snowpack-bare-badge">${t(s.lang, 'snowpack_bare_ground')} (${fmtSnowCm(0, s.units, s.lang)})</span>`
                        : `<strong class="tabular">${fmtSnowCm(avg.meanSnowDepthCm, s.units, s.lang)}</strong>${
                            sp.labelKey
                              ? `<span class="snowpack-level-pill is-${sp.tier}">${t(s.lang, sp.labelKey)}</span>`
                              : ''
                          }`;
                    return `
                      <div class="sp-row">
                        <div class="sp-head">
                          <span class="sp-name"><i class="dot" style="background:${col}"></i>${sl.built.pack.manifest.name}</span>
                          <span class="sp-val-wrap">${depthHtml}</span>
                        </div>
                        <div class="snowpack-bar-track"><span class="snowpack-bar-fill is-${sp.tier}" style="width:${sp.pct.toFixed(1)}%"></span></div>
                        <div class="sp-sub tabular">
                          <span>${t(s.lang, 'live_at_grid')} ${fmtElevM(avg.gridElevM, s.units, s.lang)} · ${avg.seasonsCount} ${t(s.lang, 'wavg_seasons')}</span>
                          <span class="mdc-wx-fresh">❄ ${fmtSnowCm(avg.meanSeasonSnowfallCm, s.units, s.lang)} · ${fmtDays(avg.daysSnowDepthGt30cm, s.lang)} (${snowThresh})</span>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
          <div style="font-size:10px;color:var(--text-muted);margin-top:4px">ERA5-Land / ${t(s.lang, 'live_attribution')}</div>
        </div>
      `;
    }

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
      ${snowpackBlock}
      ${missingHtml}
      <div class="panel-block">
        <h4>${fr ? 'Maquettes sur la table (1:1)' : 'Dioramas on Table (1:1)'}</h4>
        <div class="slot-cards">
          ${this.slots
            .map((sl, i) => {
              const m = sl.built.pack.manifest;
              const col = slotColor(sl.slotIndex, light);
              const txtCol = slotTextColor(light);
              const ratio =
                baseSurf > 0 ? m.metrics.surface.groomed_surface_3d_ha / baseSurf : Number.NaN;
              const wxChipHtml =
                s.climateMode === 'live' || s.climateMode === 'date'
                  ? this.renderResortWeatherChipHtml(sl)
                  : s.climateMode === 'winter_avg'
                    ? this.renderResortWinterAvgChipHtml(sl)
                    : '';
              const bldChipHtml = this.renderResortBuildingsChipHtml(sl);
              const entry = s.catalogBySlug.get(sl.slug);
              const regionMeta = formatRegionMeta(entry?.countries ?? m.countries, entry?.region_names);
              const regionMetaHtml = regionMeta
                ? `<div class="diorama-region-meta" title="${escapeHtml(regionMeta)}">${escapeHtml(regionMeta)}</div>`
                : '';
              return `
                <div class="mini-diorama-card" style="border-left: 3px solid ${col}">
                  <div class="mdc-head">
                    <button class="mdc-title" data-focus-idx="${i}">
                      <span class="slot-dot" style="background:${col};color:${txtCol}">${slotLabel(sl.slotIndex)}</span>
                      ${m.name}
                    </button>
                    <div class="mdc-head-actions">
                      ${bldChipHtml}
                      <button class="btn-ghost btn-xs" data-explore-slug="${sl.slug}" title="${fr ? 'Explorer en solo 3D' : 'Explore Solo 3D'}">Solo ↗</button>
                    </div>
                  </div>
                  ${regionMetaHtml}
                  ${wxChipHtml}
                  <div class="mdc-grid tabular">
                    <div><span>${fr ? 'Surf. damée' : 'Groomed surf.'}</span><strong>${fmtAreaHa(m.metrics.surface.groomed_surface_3d_ha, s.units, s.lang)}</strong></div>
                    <div><span>${fr ? 'Terrain actif' : 'Active terrain'}</span><strong>${fmtAreaHa(m.metrics.surface.active_terrain_ha, s.units, s.lang)}</strong></div>
                    <div><span>${fr ? (s.units === 'imperial' ? 'Miles utiles' : 'Km utiles') : s.units === 'imperial' ? 'Eff. 3D mi' : 'Eff. 3D length'}</span><strong>${fmtLengthKm(m.metrics.linear.effective_linear_3d_m / 1000, s.units, s.lang)}</strong></div>
                    <div><span>${fr ? 'Déniv. DAG' : 'Cont. drop'}</span><strong>${fmtElevM(m.metrics.continuous_vertical_drop.drop_m, s.units, s.lang)}</strong></div>
                    <div><span>${fr ? 'Altitude' : 'Elevation'}</span><strong>${fmtElevRangeM(m.bounds_m.skiable_min_y_m, m.bounds_m.skiable_max_y_m, s.units, s.lang)}</strong></div>
                    <div><span>Ratio vs ${baseSlotLbl}</span><strong>${fmtRatioVsBase(ratio, s.lang)}</strong></div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
        ${
          this.slots.length < MAX_COMPARE_SLOTS
            ? `<button class="btn-secondary btn-sm" id="c3d-add-more" style="width:100%;margin-top:10px">+ ${
                fr ? 'Ajouter une maquette (Ctrl+K)' : 'Add a diorama (Ctrl+K)'
              }</button>`
            : ''
        }
        <div class="c3d-insp-row" style="margin-top:8px">
          <button type="button" class="btn-secondary btn-sm btn-insp-main" id="c3d-open-insp">✨ ${t(s.lang, 'insp_btn')} (${PRESET_DUELS.length})</button>
          <button type="button" class="btn-secondary btn-sm" id="c3d-surprise-insp" title="${t(s.lang, 'insp_surprise_tip')}" aria-label="${t(s.lang, 'insp_surprise')}">🎲</button>
        </div>
      </div>
    `;

    panel.querySelector('#c3d-open-insp')?.addEventListener('click', () => {
      store.openInspirations();
    });
    panel.querySelector('#c3d-surprise-insp')?.addEventListener('click', () => {
      const pick = pickSurpriseComparison(store.state.compareSlugs);
      store.openCompare3D(pick.slugs, {
        climateMode: pick.climateMode ?? 'live',
        liveDate: pick.liveDate,
      });
    });

    panel.querySelector('#c3d-wx-retry')?.addEventListener('click', () => {
      void this.loadLiveWeatherBatch(true);
    });
    panel.querySelector('#c3d-wavg-retry')?.addEventListener('click', () => {
      void this.loadWinterAverageBatch(true);
    });
    panel.querySelectorAll<HTMLButtonElement>('[data-bld-retry-slug]').forEach((b) => {
      b.onclick = () => this.retryFailedBuildings(b.dataset.bldRetrySlug!);
    });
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

  private renderResortBuildingsChipHtml(sl: DioramaSlot): string {
    const s = store.state;
    if (!s.showBuildings) return '';
    if (this.buildingsLoadingSlugs.has(sl.slug)) {
      return `<span class="mdc-bld-chip" title="${t(s.lang, 'buildings_loading')}"><span class="spinner-xs"></span></span>`;
    }
    if (this.buildingsFailedSlugs.has(sl.slug)) {
      return `<button type="button" class="mdc-bld-chip is-retry" data-bld-retry-slug="${sl.slug}" title="${t(s.lang, 'buildings_retry')}">🏢 ↻</button>`;
    }
    if (this.buildingsUnavailableSlugs.has(sl.slug)) {
      return `<span class="mdc-bld-chip" title="${t(s.lang, 'buildings_unavailable')}">🏢 —</span>`;
    }
    if (this.buildingsLoadedSlugs.has(sl.slug)) {
      const count = sl.built.getBuildingCount();
      return `<span class="mdc-bld-chip is-loaded tabular" title="${fmtNumber(count, s.lang)} ${t(s.lang, 'buildings_count_tooltip')}">🏢 ${fmtNumber(count, s.lang)}</span>`;
    }
    return '';
  }

  private renderResortWinterAvgChipHtml(sl: DioramaSlot): string {
    const s = store.state;
    if (this.winterAvgLoading && !this.winterAvgMap.has(sl.slug)) {
      return `<div class="mdc-wx-chip is-wavg"><span class="muted"><span class="spinner-xs"></span> ${t(s.lang, 'wavg_loading')}</span></div>`;
    }
    const avg = this.winterAvgMap.get(sl.slug);
    if (!avg) {
      return `<div class="mdc-wx-chip is-error"><span>⚠ ${t(s.lang, 'wavg_unavailable')}</span></div>`;
    }

    const sp = classifySnowpack(avg.meanSnowDepthCm);
    const depthLabel =
      sp.tier === 'bare'
        ? `${t(s.lang, 'snowpack_bare_ground')} (${fmtSnowCm(0, s.units, s.lang)})`
        : fmtSnowCm(avg.meanSnowDepthCm, s.units, s.lang);
    const snowThresh = fmtSnowThresholdCm(30, s.units, s.lang);
    const sourceLbl =
      avg.source === 'pack_era5' ? t(s.lang, 'wavg_source_era5') : t(s.lang, 'wavg_source_archive');

    return `
      <div class="mdc-wx-chip is-wavg tabular" title="${sourceLbl} · ${t(s.lang, 'live_at_grid')} ${fmtElevM(avg.gridElevM, s.units, s.lang)}">
        <span class="mdc-wx-main">❄ ${t(s.lang, 'climate_winter_avg')} · ${fmtTempC(avg.meanWinterTempP50C, s.units, s.lang)}</span>
        <span class="mdc-wx-lpn" title="${t(s.lang, 'wavg_lpn_hint')}">❄ ${t(s.lang, 'live_rainsnow')} ${fmtElevM(avg.meanRainSnowLineM, s.units, s.lang)}</span>
        <div class="mdc-wx-snow">
          <span>🏔 <strong>${depthLabel}</strong></span>
          <span class="mdc-wx-fresh" title="${t(s.lang, 'wavg_season_snowfall')}">❄ ${fmtSnowCm(avg.meanSeasonSnowfallCm, s.units, s.lang)}</span>
          <span title="${snowThresh}">${fmtDays(avg.daysSnowDepthGt30cm, s.lang)} (${snowThresh})</span>
        </div>
      </div>
    `;
  }

  private renderResortWeatherChipHtml(sl: DioramaSlot): string {
    const s = store.state;
    if (this.weatherLoading && !this.liveWeatherMap.has(sl.slug)) {
      return `<div class="mdc-wx-chip"><span class="muted"><span class="spinner-xs"></span> ${t(s.lang, 'live_loading')}</span></div>`;
    }
    const wx = this.liveWeatherMap.get(sl.slug);
    if (!wx) {
      return `<div class="mdc-wx-chip is-error"><span>⚠ ${t(s.lang, 'live_unavailable')}</span></div>`;
    }

    const summitM = sl.built.pack.manifest.bounds_m.skiable_max_y_m;
    const icon = describeWeatherIcon(wx, summitM);
    const label = describeWeatherLabel(wx, summitM, s.lang);
    const toneClass =
      wx.condition === 'snow' || wx.condition === 'heavy_snow' || wx.condition === 'storm'
        ? 'is-snow'
        : wx.condition === 'rain'
          ? 'is-rain'
          : wx.condition === 'clear'
            ? 'is-clear'
            : '';

    const fresh24 = formatFreshSnow(wx.freshSnow24hCm, s.units, s.lang);
    const fresh72 = formatFreshSnow(wx.freshSnow72hCm, s.units, s.lang);
    const snowpackTitle = `${t(s.lang, 'snowpack_block_title')} @ ${t(s.lang, 'live_at_grid')} ${fmtElevM(wx.gridElevM, s.units, s.lang)}`;
    const sp = classifySnowpack(wx.snowDepthCm);
    const solar = describeSolarPhase(wx, s.lang);
    const depthLabel =
      sp.tier === 'bare'
        ? `${t(s.lang, 'snowpack_bare_ground')} (${fmtSnowCm(0, s.units, s.lang)})`
        : fmtSnowCm(wx.snowDepthCm, s.units, s.lang);

    return `
      <div class="mdc-wx-chip ${toneClass} tabular" title="${t(s.lang, 'live_wind')}: ${fmtWindKmh(wx.windSpeedKmh, s.units, s.lang)} · ${snowpackTitle}">
        <span class="mdc-wx-main">${icon} ${label} · ${fmtTempC(wx.tempP50C, s.units, s.lang)}</span>
        <span class="mdc-wx-meta-right">
          <span class="solar-phase-badge is-${solar.phase}">${solar.icon} ${solar.label}</span>
          <span class="mdc-wx-lpn" title="${t(s.lang, 'lpn_micro_caption_compare')}">🌧/❄ ${t(s.lang, 'live_rainsnow')} ${fmtElevM(wx.rainSnowLineM, s.units, s.lang)}</span>
        </span>
        <div class="mdc-wx-snow">
          <span title="${snowpackTitle}">🏔 <strong>${depthLabel}</strong></span>
          <span class="mdc-wx-fresh" title="${t(s.lang, 'live_fresh_snow')} 24h / 72h">${fresh24}/24h · ${fresh72}/72h</span>
          <span>💨 ${fmtWindKmh(wx.windSpeedKmh, s.units, s.lang)}</span>
        </div>
      </div>
    `;
  }

  private renderInspirationFilterHtml(prefix: string): {
    tabsHtml: string;
    cardsHtml: string;
  } {
    const s = store.state;
    const fr = s.lang === 'fr';
    const filtered =
      this.emptyCategoryFilter === 'all'
        ? PRESET_DUELS
        : PRESET_DUELS.filter((d) => d.category === this.emptyCategoryFilter);
    const countByCat = new Map<InspirationCategory, number>();
    for (const d of PRESET_DUELS) {
      countByCat.set(d.category, (countByCat.get(d.category) ?? 0) + 1);
    }

    const tabsHtml = `
      <div class="insp-cat-bar insp-cat-bar-center" role="tablist">
        <button
          type="button"
          class="insp-cat-tab ${this.emptyCategoryFilter === 'all' ? 'active' : ''}"
          role="tab"
          aria-selected="${this.emptyCategoryFilter === 'all'}"
          data-${prefix}-cat="all"
        >${t(s.lang, 'insp_all')} <span class="insp-cat-n">${PRESET_DUELS.length}</span></button>
        ${INSPIRATION_CATEGORIES.map((cat) => {
          const active = this.emptyCategoryFilter === cat.id;
          const n = countByCat.get(cat.id) ?? 0;
          return `
            <button
              type="button"
              class="insp-cat-tab ${active ? 'active' : ''}"
              role="tab"
              aria-selected="${active}"
              data-${prefix}-cat="${cat.id}"
            >${cat.icon} ${fr ? cat.labelFr : cat.labelEn} <span class="insp-cat-n">${n}</span></button>
          `;
        }).join('')}
      </div>
    `;

    const cardsHtml = `
      <div class="preset-duel-grid" style="max-height:min(44vh,360px);overflow-y:auto;padding-right:4px">
        ${filtered
          .map(
            (d) => `
          <button type="button" class="duel-card" data-duel="${d.id}">
            <div class="insp-card-meta">
              <span class="insp-badge insp-badge-${d.category}">${fr ? d.badgeFr : d.badgeEn}</span>
              <span class="insp-count tabular">${d.slugs.length} ${t(s.lang, 'insp_resorts_count')}</span>
            </div>
            <strong>${fr ? d.titleFr : d.titleEn}</strong>
            <span>${fr ? d.subtitleFr : d.subtitleEn}</span>
          </button>
        `,
          )
          .join('')}
      </div>
    `;

    return { tabsHtml, cardsHtml };
  }

  private renderEmptyPresets(host: HTMLElement): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const readyCount = s.catalog.filter((e) => e.has_3d_pack).length;
    const { tabsHtml, cardsHtml } = this.renderInspirationFilterHtml('c3d-empty');
    host.innerHTML = `
      <div class="empty-duels-box empty-duels-wide" style="max-height:calc(100% - 20px);overflow-y:auto;width:min(820px,calc(100% - 20px))">
        <h2>🏔 ${fr ? 'Table Comparative 3D à l’Échelle 1:1' : '1:1 Metric 3D Diorama Table'}</h2>
        <p>${
          fr
            ? `Comparez jusqu’à ${MAX_COMPARE_SLOTS} domaines skiables sur le même plateau métrique 1:1, sans déformation d’échelle (grille multi-rangées au-delà de 4).`
            : `Compare up to ${MAX_COMPARE_SLOTS} ski domains on a shared true-scale 1:1 metric table (automatic multi-row grid above 4).`
        }</p>
        <div class="empty-duels-cta" style="margin-top:12px">
          <button type="button" class="btn-primary btn-sm" id="c3d-empty-add">🔍 ${fr ? 'Ajouter des domaines (Ctrl+K)' : 'Add domains (Ctrl+K)'}</button>
          <button type="button" class="btn-secondary btn-sm" id="c3d-empty-surprise" title="${t(s.lang, 'insp_surprise_tip')}">🎲 ${t(s.lang, 'insp_surprise')}</button>
          ${
            !s.health.on_demand_3d && readyCount > 0
              ? `<button type="button" class="btn-secondary btn-sm" id="c3d-empty-browse">🏔 ${t(s.lang, 'browse_3d_ready')} (${fmtNumber(readyCount, s.lang)})</button>`
              : ''
          }
        </div>
        ${tabsHtml}
        ${cardsHtml}
      </div>
    `;
    host.querySelector('#c3d-empty-add')?.addEventListener('click', () => {
      store.openCommandPalette('add');
    });
    host.querySelector('#c3d-empty-surprise')?.addEventListener('click', () => {
      const pick = pickSurpriseComparison(store.state.compareSlugs);
      store.openCompare3D(pick.slugs, {
        climateMode: pick.climateMode ?? 'live',
        liveDate: pick.liveDate,
      });
    });
    host.querySelector('#c3d-empty-browse')?.addEventListener('click', () => {
      store.update({ onlyWith3D: true, route: 'bible' }, { pushHistory: true });
    });
    host.querySelectorAll<HTMLButtonElement>('[data-c3d-empty-cat]').forEach((b) => {
      b.onclick = () => {
        const next = b.dataset.c3dEmptyCat as 'all' | InspirationCategory;
        if (next !== this.emptyCategoryFilter) {
          this.emptyCategoryFilter = next;
          this.renderEmptyPresets(host);
        }
      };
    });
    host.querySelectorAll<HTMLButtonElement>('[data-duel]').forEach((b) => {
      b.onclick = () => {
        const duel = PRESET_DUELS.find((d) => d.id === b.dataset.duel);
        if (duel) {
          store.openCompare3D(duel.slugs, {
            climateMode: duel.climateMode ?? 'live',
            liveDate: duel.liveDate,
          });
        }
      };
    });
  }

  private renderAllMissingState(host: HTMLElement, slugs: string[]): void {
    const s = store.state;
    const fr = s.lang === 'fr';
    const readyCount = s.catalog.filter((e) => e.has_3d_pack).length;
    const totalCount = s.catalog.length;
    const names = slugs.map((slug) => s.catalogBySlug.get(slug)?.name ?? slug).join(', ');
    const { tabsHtml, cardsHtml } = this.renderInspirationFilterHtml('c3d-miss');

    host.innerHTML = `
      <div class="empty-duels-box empty-duels-wide" style="max-height:calc(100% - 20px);overflow-y:auto;width:min(820px,calc(100% - 20px))">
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
                ? `<strong>${names}</strong> ne fait pas encore partie des ${fmtNumber(readyCount, s.lang)} packs 3D pré-générés sur le web. Les ${fmtNumber(totalCount, s.lang)} domaines restent 100 % comparables en Face-à-Face 2D, ou lancez une inspiration 3D prête ci-dessous :`
                : `<strong>${names}</strong> is not among the ${fmtNumber(readyCount, s.lang)} pre-exported 3D packs on the web demo yet. All ${fmtNumber(totalCount, s.lang)} domains remain fully comparable in 2D Head-to-Head, or jump into a 3D-ready inspiration below:`
              : fr
                ? `Impossible de charger le relief 3D pour <strong>${names}</strong>. Vérifiez la connexion au serveur local ou essayez une inspiration pré-configurée.`
                : `Failed to load 3D terrain data for <strong>${names}</strong>. Check your local server or try a curated inspiration below.`
          }
        </p>
        <div class="empty-duels-cta">
          <button type="button" class="btn-primary btn-sm" id="c3d-miss-browse">🏔 ${t(s.lang, 'browse_3d_ready')} (${fmtNumber(readyCount, s.lang)})</button>
          ${
            slugs.length >= 2
              ? `<button type="button" class="btn-secondary btn-sm" id="c3d-miss-versus">📊 ${t(s.lang, 'open_versus_2d')}</button>`
              : ''
          }
          <button type="button" class="btn-secondary btn-sm" id="c3d-miss-add">🔍 ${fr ? 'Choisir d’autres domaines' : 'Pick other domains'}</button>
          <button type="button" class="btn-secondary btn-sm" id="c3d-miss-surprise" title="${t(s.lang, 'insp_surprise_tip')}">🎲 ${t(s.lang, 'insp_surprise')}</button>
        </div>
        ${tabsHtml}
        ${cardsHtml}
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
    host.querySelector('#c3d-miss-surprise')?.addEventListener('click', () => {
      const pick = pickSurpriseComparison(store.state.compareSlugs);
      store.openCompare3D(pick.slugs, {
        climateMode: pick.climateMode ?? 'live',
        liveDate: pick.liveDate,
      });
    });
    host.querySelectorAll<HTMLButtonElement>('[data-c3d-miss-cat]').forEach((b) => {
      b.onclick = () => {
        const next = b.dataset.c3dMissCat as 'all' | InspirationCategory;
        if (next !== this.emptyCategoryFilter) {
          this.emptyCategoryFilter = next;
          this.renderAllMissingState(host, slugs);
        }
      };
    });
    host.querySelectorAll<HTMLButtonElement>('[data-duel]').forEach((b) => {
      b.onclick = () => {
        const duel = PRESET_DUELS.find((d) => d.id === b.dataset.duel);
        if (duel) {
          store.openCompare3D(duel.slugs, {
            climateMode: duel.climateMode ?? 'live',
            liveDate: duel.liveDate,
          });
        }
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

  private clearDioramas(preserveSlugs?: Set<string>): void {
    this.clearHoverAltimeter();
    this.buildingsAbort?.abort();
    this.buildingsAbort = null;
    this.buildingsLoadedSlugs.clear();
    this.buildingsLoadingSlugs.clear();
    this.buildingsFailedSlugs.clear();
    this.buildingsUnavailableSlugs.clear();

    this.landmarksRequestSeq++;
    this.landmarksAbort?.abort();
    this.landmarksAbort = null;

    this.weatherRequestSeq++;
    this.weatherAbort?.abort();
    this.weatherAbort = null;
    this.weatherFailedSlugs.clear();
    this.weatherLoadedKey = '';
    this.weatherInFlightKey = '';
    this.weatherLoading = false;
    if (preserveSlugs && preserveSlugs.size > 0) {
      for (const existingSlug of Array.from(this.liveWeatherMap.keys())) {
        if (!preserveSlugs.has(existingSlug)) this.liveWeatherMap.delete(existingSlug);
      }
    } else {
      this.liveWeatherMap.clear();
      this.weatherDataModeDateKey = '';
    }

    this.winterAvgRequestSeq++;
    this.winterAvgAbort?.abort();
    this.winterAvgAbort = null;
    this.winterAvgFailedSlugs.clear();
    this.winterAvgLoadedKey = '';
    this.winterAvgInFlightKey = '';
    this.winterAvgLoading = false;
    if (preserveSlugs && preserveSlugs.size > 0) {
      for (const existingSlug of Array.from(this.winterAvgMap.keys())) {
        if (!preserveSlugs.has(existingSlug)) this.winterAvgMap.delete(existingSlug);
      }
    } else {
      this.winterAvgMap.clear();
    }

    this.clearGridAndTower();
    for (const sl of this.slots) {
      this.clearSlotLandmarkAnchors(sl);
      sl.built.root.remove(sl.labelObj);
      sl.labelObj.element.remove();
      sl.built.summitAnchorObj.remove(sl.summitLabelObj);
      sl.summitLabelObj.element.remove();
      this.scene.remove(sl.built.root);
      sl.built.dispose();
    }
    this.slots = [];
  }

  dispose(): void {
    if (store.getShareProvider() === this.shareProvider) {
      store.registerShareProvider(null);
    }
    cancelAnimationFrame(this.rafId);
    this.unsub?.();
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('keydown', this.onKeyBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('pointerup', this.onWindowPointerUpBound);
    window.removeEventListener('blur', this.onWindowBlurBound);
    this.clearDioramas();
    this.controls?.dispose();
    this.renderer?.dispose();
  }
}

type SnowpackTier = 'bare' | 'thin' | 'good' | 'deep' | 'unknown';

function classifySnowpack(snowDepthCm: number | null): {
  tier: SnowpackTier;
  pct: number;
  labelKey:
    | 'snowpack_level_bare'
    | 'snowpack_level_thin'
    | 'snowpack_level_good'
    | 'snowpack_level_deep'
    | null;
} {
  if (snowDepthCm === null || !Number.isFinite(snowDepthCm)) {
    return { tier: 'unknown', pct: 0, labelKey: null };
  }
  if (snowDepthCm <= 0.5) {
    return { tier: 'bare', pct: 0, labelKey: 'snowpack_level_bare' };
  }
  const pct = Math.max(4, Math.min(100, (snowDepthCm / 200) * 100));
  if (snowDepthCm < 30) {
    return { tier: 'thin', pct, labelKey: 'snowpack_level_thin' };
  }
  if (snowDepthCm < 90) {
    return { tier: 'good', pct, labelKey: 'snowpack_level_good' };
  }
  return { tier: 'deep', pct, labelKey: 'snowpack_level_deep' };
}

function formatRegionMeta(
  countries: string[] | undefined,
  regionNames: string[] | undefined,
): string {
  const flags = (countries ?? []).map(countryFlag).filter(Boolean).join('');
  const regions = Array.from(
    new Set((regionNames ?? []).map((r) => r.trim()).filter(Boolean)),
  ).slice(0, 2);
  if (flags && regions.length > 0) return `${flags} ${regions.join(' · ')}`;
  if (regions.length > 0) return regions.join(' · ');
  return flags;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function formatShortDateIso(dateIso: string, lang: Lang): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

function fmtWindKmh(kmh: number, units: UnitSystem, lang: Lang): string {
  const mph = kmh * MILES_PER_KM;
  if (units === 'imperial') return `${fmtNumber(mph, lang, 0)} mph`;
  if (units === 'dual') return `${fmtNumber(kmh, lang, 0)} km/h · ${fmtNumber(mph, lang, 0)} mph`;
  return `${fmtNumber(kmh, lang, 0)} km/h`;
}

function formatFreshSnow(cm: number | null, units: UnitSystem, lang: Lang): string {
  if (cm === null || !Number.isFinite(cm)) return '—';
  const inch = cm * INCHES_PER_CM;
  const cmDec = cm > 0 && cm < 10 ? 1 : 0;
  const inDec = inch > 0 && inch < 10 ? 1 : 0;
  const prefix = cm > 0 ? '+' : '';
  if (units === 'imperial') return `${prefix}${fmtNumber(inch, lang, inDec)} in`;
  if (units === 'dual') {
    return `${prefix}${fmtNumber(cm, lang, cmDec)} cm · ${prefix}${fmtNumber(inch, lang, inDec)} in`;
  }
  return `${prefix}${fmtNumber(cm, lang, cmDec)} cm`;
}

function describeSolarPhase(
  wx: LiveWeatherSnapshot,
  lang: Lang,
): { phase: 'day' | 'twilight' | 'night'; icon: string; label: string } {
  if (wx.mode === 'live' && wx.isTwilight) {
    return { phase: 'twilight', icon: '🌅', label: t(lang, 'solar_twilight') };
  }
  if (!wx.isDay) {
    return { phase: 'night', icon: '🌙', label: t(lang, 'solar_night') };
  }
  return { phase: 'day', icon: '☀', label: t(lang, 'solar_day') };
}

function describeWeatherIcon(wx: LiveWeatherSnapshot, summitElevM: number): string {
  switch (wx.condition) {
    case 'clear':
      return wx.mode === 'live' && wx.isTwilight ? '🌅' : wx.isDay ? '☀️' : '🌙';
    case 'partly_cloudy':
      return wx.isDay ? '⛅' : '☁️';
    case 'cloudy':
      return '☁️';
    case 'fog':
      return '🌫️';
    case 'rain':
      return summitElevM > wx.rainSnowLineM ? '🌨️' : '🌧️';
    case 'snow':
      return '❄️';
    case 'heavy_snow':
      return '🌨️';
    case 'storm':
      return '⛈️';
  }
}

function describeWeatherLabel(wx: LiveWeatherSnapshot, summitElevM: number, lang: Lang): string {
  switch (wx.condition) {
    case 'clear':
      return t(lang, 'wx_clear');
    case 'partly_cloudy':
      return t(lang, 'wx_partly_cloudy');
    case 'cloudy':
      return t(lang, 'wx_cloudy');
    case 'fog':
      return t(lang, 'wx_fog');
    case 'rain':
      return summitElevM > wx.rainSnowLineM ? t(lang, 'wx_mountain_snow') : t(lang, 'wx_rain');
    case 'snow':
      return t(lang, 'wx_snow');
    case 'heavy_snow':
      return t(lang, 'wx_heavy_snow');
    case 'storm':
      return t(lang, 'wx_storm');
  }
}
