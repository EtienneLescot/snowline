// Screen 3: `/explore/:slug` — Solo 3D Explorer, Run Picking, Bidirectional 2D↔3D Profile,
// 3D Village Buildings, Address/Hotel Geocoding & Ski-in/Ski-out Orientation, 5 Alpine Moods,
// and Live / Historical Weather (`REQ-UX-06`, `REQ-BLD-04`, `REQ-GEO-01..04`, `REQ-MOOD-01..03`, `REQ-LIVE-01..05`).

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { load3DPack } from '../api';
import {
  geoToEnu,
  hasValidGeoOrigin,
  isInsideDomainBounds,
  resolveDomainGeoCoords,
  sampleHeightmapBilinear,
} from '../geo/enu';
import { computePinProximity } from '../geo/proximity';
import { countryFlag, fmtDifficultyRaw, fmtLiftType, t, type Lang } from '../i18n';
import { computeAboveSnowline } from '../scoring';
import { fetchDomainBuildings, OVERPASS_ATTRIBUTION } from '../services/buildingsApi';
import { GEOCODER_ATTRIBUTION, searchResortPlaces } from '../services/geocoderApi';
import {
  buildShareSummary,
  type ShareableScreen,
  type ShareCameraState,
  type SharePinState,
  type ShareSnapshotResult,
} from '../services/shareService';
import {
  fetchDomainWeather,
  fetchWinterAverageClimate,
  getLastWinterDatePresets,
  inferMoodFromWeather,
  OPEN_METEO_ATTRIBUTION,
  resolveSceneAtmosphereMood,
} from '../services/weatherApi';
import {
  PRESET_DUELS,
  store,
  type PisteColorMode,
  type QualityTierPref,
} from '../state';
import {
  buildDiorama,
  getMoodScenePalette,
  WORLD_SCALE,
  type BuiltDiorama,
} from '../three/dioramaBuilder';
import {
  computeFpvViewpoints,
  FirstPersonController,
  type FpvViewpoint,
  type FpvViewpointKind,
} from '../three/fpvController';
import {
  detectDefaultHardwareTier,
  FramePerfGovernor,
  type EffectiveQualityTier,
  type QualityProfile,
} from '../three/perfGovernor';
import { createAlpineSkyDome, type AlpineSkyDome } from '../three/skyDome';
import {
  compose3DSnapshot,
  type SnapshotDomainBadge,
  type SnapshotPinBadge,
} from '../three/snapshotComposer';
import type {
  AtmosphereMood,
  ClimateDisplayMode,
  DifficultyTier,
  GeocodedPlace,
  GeocodedPlaceCategory,
  LiveWeatherSnapshot,
  Loaded3DPack,
  PinMarker3D,
  PinProximityReport,
  VectorRun3D,
  WinterAverageSnapshot,
} from '../types';
import {
  FEET_PER_METER,
  INCHES_PER_CM,
  MILES_PER_KM,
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
  type UnitSystem,
} from '../units';

export class Explore3DScreen {
  private root: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private labelRenderer: CSS2DRenderer | null = null;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera | null = null;
  private controls: OrbitControls | null = null;
  private ambientLight: THREE.AmbientLight | null = null;
  private dirLight: THREE.DirectionalLight | null = null;
  private hemiLight: THREE.HemisphereLight | null = null;
  private skyDome: AlpineSkyDome | null = null;
  private diorama: BuiltDiorama | null = null;
  private summitLabelObj: CSS2DObject | null = null;
  private summitTagEl: HTMLDivElement | null = null;
  private selectedRunLine: THREE.Line | null = null;
  private cursorBeacon: THREE.Mesh | null = null;
  private pack: Loaded3DPack | null = null;
  private selectedRun: VectorRun3D | null = null;
  private inspectorTab: 'summary' | 'runs' | 'hypso' = 'summary';
  private runFilter = '';
  private currentSlug = '';
  private loadErrorSlug: string | null = null;
  private hudMounted = false;
  private liveBarMounted = false;
  private geoSearchMounted = false;
  private rafId = 0;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private pointerDownPos = { x: 0, y: 0 };
  private cameraAnim: {
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    t0: number;
    dur: number;
  } | null = null;

  // v1.2/v1.3 Buildings state
  private buildingsLoadedForSlug: string | null = null;
  private buildingsFailedSlug: string | null = null;
  private buildingsUnavailableSlug: string | null = null;
  private buildingsLoading = false;
  private buildingsCount = 0;
  private buildingsAbort: AbortController | null = null;

  // v1.2/v1.3.1/v1.6 Live / Date Weather & Winter Average state (`REQ-LIVE-07..08`, `REQ-VIS-03`)
  private liveWeather: LiveWeatherSnapshot | null = null;
  private weatherLoadedKey = '';
  private weatherInFlightKey = '';
  private weatherLoading = false;
  private weatherRequestSeq = 0;
  private weatherError: string | null = null;
  private weatherAbort: AbortController | null = null;

  private winterAvg: WinterAverageSnapshot | null = null;
  private winterAvgLoadedKey = '';
  private winterAvgInFlightKey = '';
  private winterAvgLoading = false;
  private winterAvgRequestSeq = 0;
  private winterAvgError: string | null = null;
  private winterAvgAbort: AbortController | null = null;

  private lastDateBarVisible = false;

  // v1.2 Address / Hotel Geocoding & Pin state
  private geoQuery = '';
  private geoResults: GeocodedPlace[] = [];
  private geoSearching = false;
  private geoDropdownOpen = false;
  private geoError: string | null = null;
  private geoDebounceTimer: number | null = null;
  private geoAbort: AbortController | null = null;
  private activePin: PinMarker3D | null = null;
  private pinProximity: PinProximityReport | null = null;

  // v1.4 Discreet Hover Altimeter & Opt-in Contour (`REQ-3D-12`)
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

  private unsub: (() => void) | null = null;
  private onResizeBound = () => this.handleResize();
  private onKeyBound = (e: KeyboardEvent) => this.handleKey(e);
  private onKeyUpBound = (e: KeyboardEvent) => this.handleKeyUp(e);
  private onDocClickBound = (e: MouseEvent) => this.handleDocClick(e);
  private onWindowPointerUpBound = () => {
    this.isPointerDown = false;
    this.fpvDragging = false;
  };
  private onWindowBlurBound = () => {
    this.ctrlShiftHeld = false;
    this.isPointerDown = false;
    this.fpvDragging = false;
    this.fpvController?.clearMoveKeys();
    this.clearHoverAltimeter();
  };
  private shareProvider: ShareableScreen;

  // Phase 4 Live Mountain First-Person View (FPV, `REQ-FPV-01..03`)
  private fpvController: FirstPersonController | null = null;
  private fpvActive = false;
  private fpvViewpoints: FpvViewpoint[] = [];
  private fpvLiftIndex = 0;
  private fpvTeleportMode = false;
  private fpvDragging = false;
  private fpvDragLastPos = { x: 0, y: 0 };
  private fpvSavedOrbit: {
    pos: THREE.Vector3;
    target: THREE.Vector3;
    fov: number;
    near: number;
    far: number;
    exag: number;
  } | null = null;
  private fpvHudMounted = false;
  private fpvCardinalEl: HTMLElement | null = null;
  private fpvDegEl: HTMLElement | null = null;
  private fpvElevEl: HTMLElement | null = null;
  private fpvSlopeEl: HTMLElement | null = null;
  private fpvWxPillEl: HTMLElement | null = null;
  private fpvEyeValEl: HTMLElement | null = null;
  private fpvEyeInputEl: HTMLInputElement | null = null;
  private fpvLastHudTextKey = '';
  private fpvTmpDir = new THREE.Vector3();
  private fpvTmpLocal = new THREE.Vector3();

  // Phase 1 Performance Governor, Adaptive Quality & Render-on-Demand (`REQ-PERF-01..03`)
  private perfGovernor = new FramePerfGovernor();
  private hardwareTier: EffectiveQualityTier = 'balanced';
  private lastAppliedDpr = 0;
  private lastAppliedQualityKey = '';
  private renderDirty = true;
  private wasIdlePrevFrame = true;
  private lastActiveRenderTs = 0;
  private lastPerfChipUpdateMs = 0;
  private perfChipEnabled = false;
  private prevCamPos = new THREE.Vector3(Number.NaN, Number.NaN, Number.NaN);
  private prevControlsTarget = new THREE.Vector3(Number.NaN, Number.NaN, Number.NaN);
  private prevHoverContourActive = false;
  private readonly perfOwnerToken = Symbol('explore3d-perf');

  constructor(root: HTMLElement) {
    this.root = root;
    this.shareProvider = {
      getShareCameraState: () => this.getShareCameraState(),
      getSharePinState: () => this.getSharePinState(),
      captureShareSnapshot: () => this.captureShareSnapshot(),
    };
    store.registerShareProvider(this.shareProvider);
    this.mountLayout();
    this.initWebGL();
    this.syncFromStore(true);
    this.unsub = store.subscribe(() => {
      if (store.state.route === 'explore') {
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
    document.addEventListener('click', this.onDocClickBound);
  }

  private mountLayout(): void {
    this.root.innerHTML = `
      <div class="explore-layout">
        <div class="explore-left">
          <div class="hud-top" id="exp-hud"></div>
          <div class="live-date-bar hidden" id="exp-live-bar"></div>
          <div class="exp-canvas-host" id="exp-canvas-host">
            <div class="c3d-loading-banner" id="exp-loading"></div>
            <div class="perf-chip hidden" id="exp-perf-chip" aria-hidden="true"></div>
            <div class="fpv-hud hidden" id="exp-fpv-hud"></div>
            <div class="c3d-overlay-empty" id="exp-error"></div>
            <div class="exp-pin-banner hidden" id="exp-pin-banner"></div>
            <div class="exp-visual-key hidden" id="exp-visual-key"></div>
            <div class="hover-altimeter hidden" id="exp-hover-alt" aria-hidden="true"></div>
            <div class="exp-pick-hint hidden" id="exp-pick-hint"></div>
          </div>
          <div class="profile-drawer hidden" id="exp-profile-drawer"></div>
        </div>
        <aside class="explore-inspector" id="exp-inspector">
          <div id="exp-geo-search-slot"></div>
          <div id="exp-pin-card-slot"></div>
          <div id="exp-live-wx-slot"></div>
          <div id="exp-inspector-tabs-slot"></div>
        </aside>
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

    this.perfChipEnabled =
      new URLSearchParams(window.location.search).get('perf') === '1';
    this.hardwareTier = detectDefaultHardwareTier(this.renderer.getContext());
    this.registerPerfTelemetryHook();
    this.applyQualityProfile(false);
    this.renderer.setSize(w, h);
    host.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(w, h);
    this.labelRenderer.domElement.className = 'css2d-layer';
    host.appendChild(this.labelRenderer.domElement);

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.5, 3000);
    this.camera.position.set(0, 120, 180);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.addEventListener('start', () => {
      this.cameraAnim = null;
      this.markDirty();
    });
    this.controls.addEventListener('change', () => {
      this.markDirty();
    });

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
    this.scene.add(this.ambientLight);
    this.dirLight = new THREE.DirectionalLight(0xffffff, 0.92);
    this.dirLight.position.set(160, 300, 140);
    this.scene.add(this.dirLight);
    this.hemiLight = new THREE.HemisphereLight(0xcbd5e1, 0x1e293b, 0.35);
    this.scene.add(this.hemiLight);

    this.skyDome = createAlpineSkyDome();
    this.skyDome.setVisible(false);
    this.scene.add(this.skyDome.mesh);

    // 3D glowing beacon synchronized with 2D elevation profile hover
    this.cursorBeacon = new THREE.Mesh(
      new THREE.SphereGeometry(1.1, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
    );
    this.cursorBeacon.visible = false;
    this.scene.add(this.cursorBeacon);

    // Screen-space run picking on click + zero-noise hover altimeter (`REQ-3D-12`) + FPV look/teleport (`REQ-FPV-01..02`)
    const canvasEl = this.renderer.domElement;
    canvasEl.addEventListener('pointerdown', (e) => {
      this.isPointerDown = true;
      this.clearHoverAltimeter();
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
      if (this.fpvActive) {
        this.fpvDragging = true;
        this.fpvDragLastPos = { x: e.clientX, y: e.clientY };
        try {
          canvasEl.setPointerCapture(e.pointerId);
        } catch {
          /* ignore unsupported pointer capture */
        }
      }
    });
    canvasEl.addEventListener('pointerup', (e) => {
      this.isPointerDown = false;
      const dist = Math.hypot(
        e.clientX - this.pointerDownPos.x,
        e.clientY - this.pointerDownPos.y,
      );
      if (this.fpvActive) {
        this.fpvDragging = false;
        try {
          if (canvasEl.hasPointerCapture(e.pointerId)) {
            canvasEl.releasePointerCapture(e.pointerId);
          }
        } catch {
          /* ignore */
        }
        if (dist < 6) {
          this.handleFpvTerrainTeleport(e.clientX, e.clientY);
        }
        return;
      }
      if (dist < 6) this.pickRunAtClientXY(e.clientX, e.clientY);
    });
    canvasEl.addEventListener('pointerleave', () => {
      this.isPointerDown = false;
      this.fpvDragging = false;
      this.clearHoverAltimeter();
    });
    canvasEl.addEventListener('pointercancel', () => {
      this.isPointerDown = false;
      this.fpvDragging = false;
      this.clearHoverAltimeter();
    });
    canvasEl.addEventListener('pointermove', (e) => {
      if (this.fpvActive) {
        if (this.fpvDragging && this.fpvController) {
          const dx = e.clientX - this.fpvDragLastPos.x;
          const dy = e.clientY - this.fpvDragLastPos.y;
          this.fpvDragLastPos = { x: e.clientX, y: e.clientY };
          this.fpvController.addLookDelta(-dx * 0.0042, dy * 0.0042);
          this.markDirty();
        }
        return;
      }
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

      let camAnimActive = false;
      let fpvMoved = false;

      if (this.fpvActive && this.fpvController && this.diorama && this.camera) {
        fpvMoved = this.fpvController.tick(dt, now);
        this.fpvController.applyToCamera(this.camera, this.diorama.contentGroup);
        const snap = this.fpvController.getSnapshot(this.diorama.contentGroup);
        this.diorama.setWeatherVolumeOverride(
          [snap.xM * WORLD_SCALE, snap.zM * WORLD_SCALE],
          2.4,
        );
        this.updateFpvDynamicReadout(snap);
      } else {
        if (this.cameraAnim && this.camera && this.controls) {
          const p = Math.min(1, (now - this.cameraAnim.t0) / this.cameraAnim.dur);
          const ease = 1 - Math.pow(1 - p, 3);
          this.camera.position.lerpVectors(this.cameraAnim.startPos, this.cameraAnim.endPos, ease);
          this.controls.target.lerpVectors(
            this.cameraAnim.startTarget,
            this.cameraAnim.endTarget,
            ease,
          );
          camAnimActive = true;
          if (p >= 1) this.cameraAnim = null;
        }
        this.controls?.update();
        if (this.hoverPending) {
          this.hoverPending = false;
          this.processHoverRaycast();
        }
      }

      const effectsActive = Boolean(this.diorama?.hasActiveEffects());
      if (effectsActive) {
        this.diorama?.tickEffects(dt, this.elapsedSec);
      }

      const camMoved = Boolean(
        this.camera &&
          (this.camera.position.distanceToSquared(this.prevCamPos) > 1e-10 ||
            (!this.fpvActive &&
              this.controls &&
              this.controls.target.distanceToSquared(this.prevControlsTarget) > 1e-10)),
      );

      const needsRender =
        this.renderDirty || camMoved || camAnimActive || fpvMoved || effectsActive;

      if (!needsRender) {
        this.wasIdlePrevFrame = true;
        this.perfGovernor.recordIdleSkip();
        if (this.perfChipEnabled && now - this.lastPerfChipUpdateMs >= 450) {
          this.lastPerfChipUpdateMs = now;
          this.renderPerfChip();
        }
        return;
      }

      if (this.renderer && this.camera) {
        this.renderDirty = false;
        if (this.controls) {
          this.prevCamPos.copy(this.camera.position);
          this.prevControlsTarget.copy(this.controls.target);
        }
        this.syncSkyDome(this.elapsedSec);
        const tRender0 = performance.now();
        this.renderer.render(this.scene, this.camera);
        this.labelRenderer?.render(this.scene, this.camera);
        const renderCpuMs = performance.now() - tRender0;
        const frameMs = this.wasIdlePrevFrame
          ? renderCpuMs
          : Math.min(250, Math.max(renderCpuMs, now - this.lastActiveRenderTs));
        this.wasIdlePrevFrame = false;
        this.lastActiveRenderTs = now;

        const downgraded = this.perfGovernor.recordFrame(frameMs, this.renderer.info);
        if (downgraded) {
          this.applyEffectiveQualityProfile(this.perfGovernor.getProfile(), true);
        }
        if (this.perfChipEnabled && now - this.lastPerfChipUpdateMs >= 250) {
          this.lastPerfChipUpdateMs = now;
          this.renderPerfChip();
        }
      }
    };
    tick();
  }

  private markDirty(): void {
    this.renderDirty = true;
  }

  private registerPerfTelemetryHook(): void {
    const win = window as unknown as Record<string, unknown>;
    win.__snowlinePerfOwner = this.perfOwnerToken;
    Object.defineProperty(win, '__snowlinePerf', {
      configurable: true,
      get: () => this.perfGovernor.getSnapshot(),
    });
  }

  private unregisterPerfTelemetryHook(): void {
    const win = window as unknown as Record<string, unknown>;
    if (win.__snowlinePerfOwner === this.perfOwnerToken) {
      delete win.__snowlinePerf;
      delete win.__snowlinePerfOwner;
    }
  }

  private applyEffectiveQualityProfile(profile: QualityProfile, forceDiorama: boolean): void {
    const targetDpr = Math.min(window.devicePixelRatio || 1, profile.maxDpr);
    if (this.renderer && Math.abs(targetDpr - this.lastAppliedDpr) > 0.01) {
      this.lastAppliedDpr = targetDpr;
      this.renderer.setPixelRatio(targetDpr);
      this.markDirty();
    }
    const qKey = `${profile.tier}|${profile.bsplineMode}|${profile.shadowSteps}|${profile.maxSnowParticles}|${profile.maxRainParticles}|${profile.maxTreesExplore}|${profile.enableSkyClouds ? 1 : 0}`;
    if (forceDiorama || qKey !== this.lastAppliedQualityKey) {
      this.lastAppliedQualityKey = qKey;
      this.diorama?.setQualityProfile(profile);
      this.diorama?.setForestCap(profile.maxTreesExplore);
      this.syncSkyDome(this.elapsedSec);
      this.markDirty();
    }
  }

  private resolveSceneCloudCoverPct(): number {
    const mode = store.state.climateMode;
    if (mode === 'off') return 0;
    if (mode === 'winter_avg') return 14;
    if (this.liveWeather && Number.isFinite(this.liveWeather.cloudCoverPct)) {
      return this.liveWeather.cloudCoverPct;
    }
    return 24;
  }

  private syncSkyDome(elapsedSec: number): void {
    if (!this.skyDome || !this.camera) return;
    const s = store.state;
    const mood = this.getEffectiveMood();
    const visible = mood !== 'carto_alpine';
    this.skyDome.setVisible(visible);
    if (!visible) return;
    const profile = this.perfGovernor.getProfile();
    this.skyDome.update({
      mood,
      lightTheme: s.theme === 'topo_light',
      cloudCoverPct: this.resolveSceneCloudCoverPct(),
      enableClouds: profile.enableSkyClouds,
      elapsedSec,
      cameraPos: this.camera.position,
    });
  }

  private applyQualityProfile(forceDiorama = false): void {
    const s = store.state;
    const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;
    const profile = this.perfGovernor.setConfig(s.qualityTier, this.hardwareTier, 1, isMobile);
    this.applyEffectiveQualityProfile(profile, forceDiorama);
  }

  private renderPerfChip(): void {
    const el = this.root.querySelector<HTMLElement>('#exp-perf-chip');
    if (!el) return;
    if (!this.perfChipEnabled) {
      el.classList.add('hidden');
      return;
    }
    const snap = this.perfGovernor.getSnapshot();
    const tierTag = snap.tier === 'high' ? 'HI' : snap.tier === 'eco' ? 'ECO' : 'BAL';
    el.textContent = `${tierTag} · ${Math.round(snap.fps)} fps · ${snap.avgFrameMs.toFixed(1)} ms (p95 ${snap.p95FrameMs.toFixed(1)}) · ${snap.drawCalls} dc · idle ${snap.idleSkippedFrames}`;
    el.classList.remove('hidden');
    el.classList.toggle('is-hot', snap.p95FrameMs > 24);
    el.classList.toggle('is-warn', snap.p95FrameMs > 16.67 && snap.p95FrameMs <= 24);
  }

  private isHoverContourActive(): boolean {
    return store.state.showHoverContour || this.ctrlShiftHeld;
  }

  private syncHoverContourFromState(): void {
    const showContour =
      this.hoverActive && this.lastHoverElevM !== null && this.isHoverContourActive();
    const el = this.root.querySelector<HTMLElement>('#exp-hover-alt');
    if (el) el.classList.toggle('has-contour', showContour);
    this.diorama?.setHoverElevation(showContour ? this.lastHoverElevM : null);
    if (showContour || this.prevHoverContourActive) {
      this.prevHoverContourActive = showContour;
      this.markDirty();
    }
  }

  private clearHoverAltimeter(): void {
    this.hoverPending = false;
    this.lastHoverElevM = null;
    this.diorama?.setHoverElevation(null);
    if (!this.hoverActive) return;
    this.hoverActive = false;
    const el = this.root.querySelector<HTMLElement>('#exp-hover-alt');
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('has-contour');
    }
  }

  private processHoverRaycast(): void {
    if (
      !this.camera ||
      !this.renderer ||
      !this.diorama ||
      !this.pack ||
      this.isPointerDown ||
      this.cameraAnim !== null ||
      store.state.route !== 'explore'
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

    const hits = this.raycaster.intersectObject(this.diorama.terrainMesh, false);
    if (hits.length === 0) {
      this.clearHoverAltimeter();
      return;
    }

    const s = store.state;
    const b = this.pack.manifest.bounds_m;
    this.hoverLocalPt.copy(hits[0].point);
    this.diorama.contentGroup.worldToLocal(this.hoverLocalPt);
    const rawElevM = this.hoverLocalPt.y / (WORLD_SCALE * s.exag);
    const elevM = Math.max(b.terrain_min_y_m, Math.min(b.terrain_max_y_m, rawElevM));

    this.lastHoverElevM = elevM;
    this.hoverActive = true;
    this.syncHoverContourFromState();

    const altEl = this.root.querySelector<HTMLElement>('#exp-hover-alt');
    if (!altEl) return;

    const lpnM = this.getActiveSnowlineM();
    const lpnCueHtml =
      lpnM !== null
        ? elevM >= lpnM
          ? `<span class="ha-cue is-above" aria-hidden="true">❄</span>`
          : `<span class="ha-cue is-below" aria-hidden="true">🌧</span>`
        : '';

    altEl.innerHTML = `${lpnCueHtml}<span class="tabular">${fmtElevM(elevM, s.units, s.lang)}</span>`;
    altEl.classList.remove('hidden');

    const pw = altEl.offsetWidth || 68;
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

  private handleResize(): void {
    const host = this.root.querySelector<HTMLElement>('#exp-canvas-host');
    if (!host || !this.renderer || !this.camera) return;
    const w = host.clientWidth || 800;
    const h = host.clientHeight || 500;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labelRenderer?.setSize(w, h);
    this.applyQualityProfile(false);
    this.markDirty();
  }

  private handleKey(e: KeyboardEvent): void {
    if (store.state.route !== 'explore') return;
    const nextMod = e.ctrlKey && e.shiftKey;
    if (nextMod !== this.ctrlShiftHeld) {
      this.ctrlShiftHeld = nextMod;
      this.syncHoverContourFromState();
    }
    if (store.state.commandPaletteOpen) return;
    if (e.key === 'Escape') {
      if (this.fpvActive) {
        this.exitFpvMode(true);
        return;
      }
      if (this.geoDropdownOpen) {
        this.geoDropdownOpen = false;
        this.renderGeoDropdown();
        return;
      }
      if (this.activePin) {
        this.clearPin();
      }
      return;
    }
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    if (this.fpvActive && this.fpvController && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (
        e.code === 'KeyW' ||
        e.code === 'KeyZ' ||
        e.code === 'KeyS' ||
        e.code === 'KeyA' ||
        e.code === 'KeyQ' ||
        e.code === 'KeyD' ||
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight' ||
        e.code === 'ShiftLeft' ||
        e.code === 'ShiftRight'
      ) {
        if (e.code.startsWith('Arrow')) e.preventDefault();
        this.fpvController.setMoveKey(e.code, true);
        this.markDirty();
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const lower = e.key.toLowerCase();
    if (lower === 'v' && this.pack) {
      this.toggleFpvMode();
      return;
    }
    if (lower === 'i' && !this.fpvActive) {
      store.update({ showHoverContour: !store.state.showHoverContour });
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    const nextMod = e.ctrlKey && e.shiftKey;
    if (nextMod !== this.ctrlShiftHeld) {
      this.ctrlShiftHeld = nextMod;
      this.syncHoverContourFromState();
    }
    if (this.fpvActive && this.fpvController) {
      this.fpvController.setMoveKey(e.code, false);
    }
  }

  // ---------- Phase 4 Live Mountain First-Person View (`REQ-FPV-01..03`) ----------
  private toggleFpvMode(): void {
    if (this.fpvActive) {
      this.exitFpvMode(true);
    } else {
      this.enterFpvMode();
    }
  }

  private refreshFpvViewpoints(): void {
    if (!this.pack || !this.diorama) {
      this.fpvViewpoints = [];
      return;
    }
    const pinRunPt = this.pinProximity?.nearestRun
      ? {
          xM: this.pinProximity.nearestRun.pointXM,
          zM: this.pinProximity.nearestRun.pointZM,
        }
      : null;
    this.fpvViewpoints = computeFpvViewpoints(
      this.pack,
      this.diorama.summitPointLocal,
      this.activePin,
      pinRunPt,
    );
  }

  private enterFpvMode(preferredKind?: FpvViewpointKind): void {
    if (!this.pack || !this.diorama || !this.camera || !this.controls) return;

    this.refreshFpvViewpoints();
    if (this.fpvViewpoints.length === 0) return;

    const pickViewpoint = (kind?: FpvViewpointKind): FpvViewpoint => {
      if (kind) {
        const found = this.fpvViewpoints.find((v) => v.kind === kind);
        if (found) return found;
      }
      if (this.activePin) {
        const pinVp = this.fpvViewpoints.find((v) => v.kind === 'pin');
        if (pinVp) return pinVp;
      }
      return this.fpvViewpoints.find((v) => v.kind === 'summit') ?? this.fpvViewpoints[0];
    };

    if (this.fpvActive && this.fpvController) {
      if (preferredKind) {
        this.jumpToFpvViewpoint(pickViewpoint(preferredKind));
      }
      return;
    }

    this.fpvSavedOrbit = {
      pos: this.camera.position.clone(),
      target: this.controls.target.clone(),
      fov: this.camera.fov,
      near: this.camera.near,
      far: this.camera.far,
      exag: store.state.exag,
    };

    this.cameraAnim = null;
    this.clearHoverAltimeter();
    if (this.geoDropdownOpen) {
      this.geoDropdownOpen = false;
      this.renderGeoDropdown();
    }

    // Lock 1:1 metric scale (`exag = 1.0`, `REQ-FPV-02`) and auto-enable village chalets
    const needsExagReset = Math.abs(store.state.exag - 1.0) > 0.001;
    const autoBuildings =
      !store.state.showBuildings && hasValidGeoOrigin(this.pack.manifest);
    if (needsExagReset || autoBuildings) {
      const patch: Partial<typeof store.state> = {};
      if (needsExagReset) patch.exag = 1.0;
      if (autoBuildings) patch.showBuildings = true;
      store.update(patch, { syncUrl: false });
    }

    this.fpvController = new FirstPersonController(this.pack);
    const initialVp = pickViewpoint(preferredKind);
    this.fpvActive = true;
    this.fpvTeleportMode = false;
    this.fpvLiftIndex = 0;
    this.fpvLastHudTextKey = '';

    this.camera.fov = 58;
    this.camera.near = 0.015;
    this.camera.far = 4500;
    this.camera.updateProjectionMatrix();
    this.controls.enabled = false;

    this.fpvController.enter(initialVp);

    this.root.querySelector('.explore-layout')?.classList.add('is-fpv-active');
    if (this.summitLabelObj) this.summitLabelObj.visible = false;
    // Hide the 58 m oversized 3D pin beacon while standing inside/near the pinned hotel balcony (`#195`)
    this.diorama.setPin(null);

    this.mountFpvHud();
    this.root.querySelector<HTMLElement>('#exp-fpv-hud')?.classList.remove('hidden');
    this.renderFpvHudStatic();

    this.handleResize();
    this.fpvController.applyToCamera(this.camera, this.diorama.contentGroup);
    const snap = this.fpvController.getSnapshot(this.diorama.contentGroup);
    this.diorama.setWeatherVolumeOverride(
      [snap.xM * WORLD_SCALE, snap.zM * WORLD_SCALE],
      2.4,
    );
    this.updateFpvDynamicReadout(snap);
    this.syncSkyDome(this.elapsedSec);
    this.renderHud();
    this.markDirty();
  }

  private exitFpvMode(animateBack = true): void {
    if (!this.fpvActive) return;

    const startPos = this.camera ? this.camera.position.clone() : new THREE.Vector3();
    const startTarget = this.camera
      ? this.camera
          .getWorldDirection(this.fpvTmpDir)
          .multiplyScalar(14)
          .add(this.camera.position)
      : new THREE.Vector3();

    this.fpvActive = false;
    this.fpvTeleportMode = false;
    this.fpvDragging = false;
    this.fpvController?.clearMoveKeys();
    this.fpvController?.exit();
    this.diorama?.setWeatherVolumeOverride(null);

    this.root.querySelector('.explore-layout')?.classList.remove('is-fpv-active');
    this.root.querySelector<HTMLElement>('#exp-fpv-hud')?.classList.add('hidden');
    if (this.summitLabelObj) this.summitLabelObj.visible = true;
    if (this.activePin && this.diorama) {
      this.diorama.setPin(this.activePin, this.pinProximity?.nearestRun ?? null);
    }

    const saved = this.fpvSavedOrbit;
    this.fpvSavedOrbit = null;

    if (saved) {
      if (this.camera) {
        this.camera.fov = saved.fov;
        this.camera.near = saved.near;
        this.camera.far = saved.far;
        this.camera.updateProjectionMatrix();
      }
      if (Math.abs(store.state.exag - saved.exag) > 0.001) {
        store.update({ exag: saved.exag }, { syncUrl: false });
      }
      if (this.controls) this.controls.enabled = true;
      if (animateBack && this.camera && this.controls) {
        this.cameraAnim = {
          startPos,
          endPos: saved.pos.clone(),
          startTarget,
          endTarget: saved.target.clone(),
          t0: performance.now(),
          dur: 600,
        };
      } else if (this.camera && this.controls) {
        this.camera.position.copy(saved.pos);
        this.controls.target.copy(saved.target);
        this.controls.update();
      }
    } else if (this.controls) {
      this.controls.enabled = true;
    }

    this.handleResize();
    this.renderHud();
    this.markDirty();
  }

  private jumpToFpvViewpoint(vp: FpvViewpoint): void {
    if (!this.fpvController) return;
    this.fpvTeleportMode = false;
    this.fpvController.teleportTo(vp.xM, vp.zM, {
      yawRad: vp.yawRad,
      pitchRad: vp.pitchRad,
      eyeHeightM: vp.eyeHeightM ?? 4.0,
      viewpointId: vp.id,
      instant: false,
    });
    this.renderFpvHudStatic();
    this.markDirty();
  }

  private handleFpvTerrainTeleport(clientX: number, clientY: number): void {
    if (!this.fpvActive || !this.fpvController || !this.camera || !this.renderer || !this.diorama) {
      return;
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const px = clientX - rect.left;
    const py = clientY - rect.top;
    if (px < 0 || py < 0 || px > rect.width || py > rect.height) return;

    this.pointerNdc.set((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.diorama.terrainMesh, false);
    if (hits.length === 0) return;

    this.fpvTmpLocal.copy(hits[0].point);
    this.diorama.contentGroup.worldToLocal(this.fpvTmpLocal);
    this.fpvController.teleportTo(
      this.fpvTmpLocal.x / WORLD_SCALE,
      this.fpvTmpLocal.z / WORLD_SCALE,
      { viewpointId: null, instant: false },
    );
    this.fpvTeleportMode = false;
    this.renderFpvHudStatic();
    this.markDirty();
  }

  private mountFpvHud(): void {
    if (this.fpvHudMounted) return;
    const host = this.root.querySelector<HTMLElement>('#exp-fpv-hud');
    if (!host) return;

    host.innerHTML = `
      <div class="fpv-top-bar">
        <div class="fpv-compass" aria-live="off">
          <span class="fpv-cardinal" id="fpv-cardinal">N</span>
          <span class="fpv-deg" id="fpv-deg">000°</span>
          <span class="fpv-sep" aria-hidden="true">·</span>
          <span class="fpv-elev" id="fpv-elev">—</span>
          <span class="fpv-sep" aria-hidden="true">·</span>
          <span class="fpv-slope" id="fpv-slope">—</span>
        </div>
        <div class="fpv-top-right">
          <div class="fpv-wx-pill hidden" id="fpv-wx-pill"></div>
          <button type="button" class="fpv-exit-btn" id="fpv-exit-btn">✕ <span id="fpv-exit-lbl"></span></button>
        </div>
      </div>
      <div class="fpv-bottom-bar">
        <div class="fpv-vp-row" id="fpv-vp-row">
          <button type="button" class="fpv-vp-btn" id="fpv-vp-summit"></button>
          <button type="button" class="fpv-vp-btn" id="fpv-vp-snowfront"></button>
          <button type="button" class="fpv-vp-btn" id="fpv-vp-lift"></button>
          <button type="button" class="fpv-vp-btn hidden" id="fpv-vp-pin"></button>
          <button type="button" class="fpv-vp-btn" id="fpv-vp-teleport"></button>
          <label class="fpv-eye-ctrl" id="fpv-eye-ctrl">
            <span id="fpv-eye-lbl"></span>
            <input type="range" min="2" max="60" step="1" value="4" id="fpv-eye-input" />
            <span class="fpv-eye-val" id="fpv-eye-val">4 m</span>
          </label>
        </div>
        <div class="fpv-hint" id="fpv-hint"></div>
      </div>
    `;

    this.fpvCardinalEl = host.querySelector('#fpv-cardinal');
    this.fpvDegEl = host.querySelector('#fpv-deg');
    this.fpvElevEl = host.querySelector('#fpv-elev');
    this.fpvSlopeEl = host.querySelector('#fpv-slope');
    this.fpvWxPillEl = host.querySelector('#fpv-wx-pill');
    this.fpvEyeValEl = host.querySelector('#fpv-eye-val');
    this.fpvEyeInputEl = host.querySelector<HTMLInputElement>('#fpv-eye-input');

    host.querySelector('#fpv-exit-btn')?.addEventListener('click', () => {
      this.exitFpvMode(true);
    });

    host.querySelector('#fpv-vp-summit')?.addEventListener('click', () => {
      const vp = this.fpvViewpoints.find((v) => v.kind === 'summit');
      if (vp) this.jumpToFpvViewpoint(vp);
    });

    host.querySelector('#fpv-vp-snowfront')?.addEventListener('click', () => {
      const vp = this.fpvViewpoints.find((v) => v.kind === 'snowfront');
      if (vp) this.jumpToFpvViewpoint(vp);
    });

    host.querySelector('#fpv-vp-lift')?.addEventListener('click', () => {
      const lifts = this.fpvViewpoints.filter((v) => v.kind === 'lift');
      if (lifts.length === 0) return;
      const vp = lifts[this.fpvLiftIndex % lifts.length];
      this.fpvLiftIndex = (this.fpvLiftIndex + 1) % lifts.length;
      this.jumpToFpvViewpoint(vp);
    });

    host.querySelector('#fpv-vp-pin')?.addEventListener('click', () => {
      const vp = this.fpvViewpoints.find((v) => v.kind === 'pin');
      if (vp) this.jumpToFpvViewpoint(vp);
    });

    host.querySelector('#fpv-vp-teleport')?.addEventListener('click', () => {
      this.fpvTeleportMode = !this.fpvTeleportMode;
      this.renderFpvHudStatic();
    });

    this.fpvEyeInputEl?.addEventListener('input', () => {
      const val = Number(this.fpvEyeInputEl?.value ?? 4);
      if (this.fpvController && Number.isFinite(val)) {
        this.fpvController.setEyeHeight(val);
        this.fpvLastHudTextKey = '';
        this.markDirty();
      }
    });

    this.fpvHudMounted = true;
  }

  private renderFpvHudStatic(): void {
    if (!this.fpvHudMounted || !this.fpvActive) return;
    const host = this.root.querySelector<HTMLElement>('#exp-fpv-hud');
    if (!host) return;
    const s = store.state;
    const snap =
      this.fpvController && this.diorama
        ? this.fpvController.getSnapshot(this.diorama.contentGroup)
        : null;
    const activeId = snap?.activeViewpointId ?? null;

    const exitLbl = host.querySelector<HTMLElement>('#fpv-exit-lbl');
    if (exitLbl) exitLbl.textContent = t(s.lang, 'fpv_exit_btn');

    const summitBtn = host.querySelector<HTMLButtonElement>('#fpv-vp-summit');
    const summitVp = this.fpvViewpoints.find((v) => v.kind === 'summit');
    if (summitBtn) {
      summitBtn.textContent = `▲ ${t(s.lang, 'fpv_vp_summit')}`;
      summitBtn.classList.toggle('active', Boolean(summitVp && activeId === summitVp.id));
    }

    const frontBtn = host.querySelector<HTMLButtonElement>('#fpv-vp-snowfront');
    const frontVp = this.fpvViewpoints.find((v) => v.kind === 'snowfront');
    if (frontBtn) {
      frontBtn.textContent = `🏘 ${t(s.lang, 'fpv_vp_snowfront')}`;
      frontBtn.classList.toggle('active', Boolean(frontVp && activeId === frontVp.id));
    }

    const liftBtn = host.querySelector<HTMLButtonElement>('#fpv-vp-lift');
    const liftVps = this.fpvViewpoints.filter((v) => v.kind === 'lift');
    if (liftBtn) {
      if (liftVps.length === 0) {
        liftBtn.classList.add('hidden');
      } else {
        liftBtn.classList.remove('hidden');
        const activeLift = liftVps.find((v) => v.id === activeId);
        const liftText = activeLift ? activeLift.label : t(s.lang, 'fpv_vp_lift');
        liftBtn.textContent = `🚡 ${liftText}`;
        liftBtn.title = liftVps.map((v) => v.label).join(' · ');
        liftBtn.classList.toggle('active', Boolean(activeLift));
      }
    }

    const pinBtn = host.querySelector<HTMLButtonElement>('#fpv-vp-pin');
    const pinVp = this.fpvViewpoints.find((v) => v.kind === 'pin');
    if (pinBtn) {
      if (pinVp && this.activePin) {
        pinBtn.classList.remove('hidden');
        pinBtn.textContent = `📍 ${this.activePin.name}`;
        pinBtn.title = t(s.lang, 'fpv_vp_pin');
        pinBtn.classList.toggle('active', activeId === pinVp.id);
      } else {
        pinBtn.classList.add('hidden');
      }
    }

    const tpBtn = host.querySelector<HTMLButtonElement>('#fpv-vp-teleport');
    if (tpBtn) {
      tpBtn.textContent = this.fpvTeleportMode
        ? `🎯 ${t(s.lang, 'fpv_vp_teleport_active')}`
        : `🎯 ${t(s.lang, 'fpv_vp_teleport')}`;
      tpBtn.classList.toggle('active', this.fpvTeleportMode);
    }

    const eyeLbl = host.querySelector<HTMLElement>('#fpv-eye-lbl');
    if (eyeLbl) eyeLbl.textContent = t(s.lang, 'fpv_eye_height');

    const hintEl = host.querySelector<HTMLElement>('#fpv-hint');
    if (hintEl) hintEl.textContent = t(s.lang, 'fpv_controls_hint');

    if (this.fpvWxPillEl) {
      const mode = s.climateMode;
      const man = this.pack?.manifest;
      if ((mode === 'live' || mode === 'date') && this.liveWeather && man) {
        const desc = describeWeather(this.liveWeather, man.bounds_m.skiable_max_y_m, s.lang);
        const depthBit =
          this.liveWeather.snowDepthCm !== null
            ? ` · ${fmtSnowCm(this.liveWeather.snowDepthCm, s.units, s.lang)}`
            : '';
        this.fpvWxPillEl.textContent = `${desc.icon} ${fmtTempC(this.liveWeather.tempP50C, s.units, s.lang)} · ${t(s.lang, 'live_rainsnow')} ${fmtElevM(this.liveWeather.rainSnowLineM, s.units, s.lang)}${depthBit}`;
        this.fpvWxPillEl.classList.remove('hidden');
      } else if (mode === 'winter_avg' && this.winterAvg) {
        this.fpvWxPillEl.textContent = `❄ ${fmtTempC(this.winterAvg.meanWinterTempP50C, s.units, s.lang)} · ${t(s.lang, 'live_rainsnow')} ${fmtElevM(this.winterAvg.meanRainSnowLineM, s.units, s.lang)} · ${fmtSnowCm(this.winterAvg.meanSnowDepthCm, s.units, s.lang)}`;
        this.fpvWxPillEl.classList.remove('hidden');
      } else {
        this.fpvWxPillEl.classList.add('hidden');
      }
    }
  }

  private updateFpvDynamicReadout(snap: {
    headingDeg: number;
    cardinalFr: string;
    cardinalEn: string;
    groundElevM: number;
    eyeHeightM: number;
    localSlopeDeg: number;
  }): void {
    const s = store.state;
    const degInt = Math.round(((snap.headingDeg % 360) + 360) % 360) % 360;
    const elevInt = Math.round(snap.groundElevM);
    const slopeInt = Math.round(snap.localSlopeDeg);
    const eyeInt = Math.round(snap.eyeHeightM);
    const key = `${s.lang}|${s.units}|${degInt}|${elevInt}|${slopeInt}|${eyeInt}`;
    if (key === this.fpvLastHudTextKey) return;
    this.fpvLastHudTextKey = key;

    if (this.fpvCardinalEl) {
      this.fpvCardinalEl.textContent = s.lang === 'fr' ? snap.cardinalFr : snap.cardinalEn;
    }
    if (this.fpvDegEl) {
      this.fpvDegEl.textContent = `${String(degInt).padStart(3, '0')}°`;
    }
    if (this.fpvElevEl) {
      this.fpvElevEl.textContent = fmtElevM(elevInt, s.units, s.lang);
    }
    if (this.fpvSlopeEl) {
      this.fpvSlopeEl.textContent = `${t(s.lang, 'fpv_slope_label')} ${slopeInt}°`;
    }
    if (this.fpvEyeValEl) {
      this.fpvEyeValEl.textContent = fmtElevM(eyeInt, s.units, s.lang);
    }
    if (this.fpvEyeInputEl && document.activeElement !== this.fpvEyeInputEl) {
      this.fpvEyeInputEl.value = String(eyeInt);
    }
  }

  private handleDocClick(e: MouseEvent): void {
    if (!this.geoDropdownOpen) return;
    const target = e.target as HTMLElement | null;
    if (target && !target.closest('#exp-geo-search-slot')) {
      this.geoDropdownOpen = false;
      this.renderGeoDropdown();
    }
  }

  private getEffectiveMood(): AtmosphereMood {
    const mode = store.state.climateMode;
    if (mode === 'off') return 'carto_alpine';
    if (mode === 'winter_avg') return 'bluebird_snow';
    return resolveSceneAtmosphereMood(
      mode,
      this.liveWeather ? [inferMoodFromWeather(this.liveWeather)] : [],
    );
  }

  private getActiveSnowlineM(): number | null {
    const mode = store.state.climateMode;
    if (mode === 'live' || mode === 'date') {
      return this.liveWeather ? this.liveWeather.rainSnowLineM : null;
    }
    if (mode === 'winter_avg') {
      return this.winterAvg ? this.winterAvg.meanRainSnowLineM : null;
    }
    return null;
  }

  private applyScenePalette(): void {
    const s = store.state;
    const light = s.theme === 'topo_light';
    const effectiveMood = this.getEffectiveMood();
    const palette = getMoodScenePalette(effectiveMood, light);

    this.scene.background = new THREE.Color(palette.backgroundHex);
    this.scene.fog =
      palette.fogDensity > 0 ? new THREE.FogExp2(palette.fogHex, palette.fogDensity * 0.6) : null;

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
    this.syncSkyDome(this.elapsedSec);
    this.markDirty();
  }

  private syncFromStore(force: boolean): void {
    const s = store.state;
    const dateBarVisible = s.climateMode === 'date';
    const dateBarVisChanged = dateBarVisible !== this.lastDateBarVisible;
    this.lastDateBarVisible = dateBarVisible;

    this.applyQualityProfile(false);
    this.applyScenePalette();
    this.renderHud();
    this.renderLiveDateBar();
    this.renderGeoSearchBox();

    if (dateBarVisChanged) {
      window.setTimeout(() => this.handleResize(), 20);
    }

    if (force || s.exploreSlug !== this.currentSlug) {
      this.currentSlug = s.exploreSlug;
      this.selectedRun = null;
      this.loadErrorSlug = null;
      this.resetPerDomainState();
      void this.loadSoloPack(s.exploreSlug);
    } else if (this.diorama && this.pack) {
      this.syncBuildingsState();
      this.syncClimateDataState();
      this.recomputeActivePinProximity();
      this.applyVisuals();
      this.syncHoverContourFromState();
      this.updatePickHint();
      this.renderVisualKey();
      this.renderPinViews();
      this.renderLiveWeatherCard();
      this.renderInspectorTabs();
      this.renderProfileDrawer();
      if (this.fpvActive) {
        this.fpvLastHudTextKey = '';
        this.renderFpvHudStatic();
      }
    } else if (this.loadErrorSlug) {
      this.renderVisualKey();
      this.renderLoadError(this.loadErrorSlug);
      this.renderLiveWeatherCard();
      this.renderInspectorTabs();
    }
  }

  private resetPerDomainState(): void {
    if (this.fpvActive) {
      this.exitFpvMode(false);
    }
    this.fpvController = null;
    this.fpvViewpoints = [];

    this.buildingsAbort?.abort();
    this.buildingsAbort = null;
    this.buildingsLoadedForSlug = null;
    this.buildingsFailedSlug = null;
    this.buildingsUnavailableSlug = null;
    this.buildingsLoading = false;
    this.buildingsCount = 0;

    this.weatherRequestSeq++;
    this.weatherAbort?.abort();
    this.weatherAbort = null;
    this.liveWeather = null;
    this.weatherLoadedKey = '';
    this.weatherInFlightKey = '';
    this.weatherLoading = false;
    this.weatherError = null;

    this.winterAvgRequestSeq++;
    this.winterAvgAbort?.abort();
    this.winterAvgAbort = null;
    this.winterAvg = null;
    this.winterAvgLoadedKey = '';
    this.winterAvgInFlightKey = '';
    this.winterAvgLoading = false;
    this.winterAvgError = null;

    this.geoAbort?.abort();
    this.geoAbort = null;
    if (this.geoDebounceTimer !== null) {
      window.clearTimeout(this.geoDebounceTimer);
      this.geoDebounceTimer = null;
    }
    this.geoQuery = '';
    this.geoResults = [];
    this.geoSearching = false;
    this.geoDropdownOpen = false;
    this.geoError = null;
    this.activePin = null;
    this.pinProximity = null;

    const input = this.root.querySelector<HTMLInputElement>('#exp-geo-input');
    if (input) input.value = '';
    this.renderGeoDropdown();
    this.renderPinViews();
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

  private clearSummitTag(): void {
    if (this.summitLabelObj) {
      this.diorama?.summitAnchorObj.remove(this.summitLabelObj);
      this.summitLabelObj.element.remove();
      this.summitLabelObj = null;
      this.summitTagEl = null;
    }
  }

  private renderSummitTagHtml(): void {
    if (!this.summitTagEl || !this.diorama) return;
    const s = store.state;
    this.summitTagEl.innerHTML = `<span class="st-tri">▲</span><span>${fmtElevM(this.diorama.summitPointLocal.elevM, s.units, s.lang)}</span>`;
  }

  private async loadSoloPack(slug: string): Promise<void> {
    this.clearHoverAltimeter();
    this.clearSummitTag();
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
    this.renderVisualKey();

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
    this.renderLiveWeatherCard();
    this.renderInspectorTabs();

    try {
      const pack = await load3DPack(slug, store.state.health);
      if (store.state.exploreSlug !== slug) return;
      this.pack = pack;
      loadEl.innerHTML = '';

      const cur = store.state;
      const light = cur.theme === 'topo_light';
      const floorM = Math.max(0, pack.manifest.bounds_m.terrain_min_y_m - 120);
      const activeProfile = this.perfGovernor.setConfig(
        cur.qualityTier,
        this.hardwareTier,
        1,
        typeof window !== 'undefined' && window.innerWidth <= 768,
      );
      this.diorama = buildDiorama(pack, light ? '#0284c7' : '#38bdf8', {
        exag: cur.exag,
        floorYWorld: floorM * WORLD_SCALE * cur.exag,
        colorBy: cur.colorBy,
        terrainMode: cur.terrainMode,
        mood: this.getEffectiveMood(),
        lightTheme: light,
        snowlineEnabled: false,
        snowlineM: cur.snowlineM,
        qualityProfile: activeProfile,
        forestBudget: 8000,
      });
      this.perfGovernor.setReliefBakeMs(this.diorama.reliefBakeMs);
      this.scene.add(this.diorama.root);

      const summitAnchorWrap = document.createElement('div');
      summitAnchorWrap.style.pointerEvents = 'none';
      const summitTagEl = document.createElement('div');
      summitTagEl.className = 'summit-tag tabular';
      summitAnchorWrap.appendChild(summitTagEl);
      this.summitTagEl = summitTagEl;
      this.summitLabelObj = new CSS2DObject(summitAnchorWrap);
      this.diorama.summitAnchorObj.add(this.summitLabelObj);

      this.applyQualityProfile(true);
      this.applyScenePalette();
      this.applyVisuals();

      // Restore shared 3D camera pose (`REQ-SHR-02`) if present, otherwise auto-frame mountain
      const sharedCam = store.consumePendingShareCamera();
      const sharedPin = store.consumePendingSharePin();
      if (sharedCam && this.camera && this.controls) {
        this.camera.position.set(sharedCam.px, sharedCam.py, sharedCam.pz);
        this.controls.target.set(sharedCam.tx, sharedCam.ty, sharedCam.tz);
        this.controls.update();
      } else if (this.camera && this.controls) {
        const b = pack.manifest.bounds_m;
        const midY = ((b.terrain_min_y_m + b.terrain_max_y_m) * 0.5) * WORLD_SCALE * cur.exag;
        const r = Math.max(this.diorama.widthWorld, this.diorama.depthWorld) * 0.85;
        this.controls.target.set(0, midY, 0);
        this.camera.position.set(r * 0.35, midY + Math.max(r * 0.72, 24), Math.max(r * 1.15, 36));
        this.controls.update();
      }

      // Restore shared geocoded pin (`REQ-SHR-02`): `cam` takes precedence over pin fly-to if both present
      if (sharedPin) {
        this.restoreSharedPin(sharedPin, sharedCam === null);
      }

      this.syncBuildingsState();
      this.syncClimateDataState();
      this.updatePickHint();
      this.renderVisualKey();
      this.renderHud();
      this.renderGeoSearchBox();
      this.renderLiveWeatherCard();
      this.renderInspectorTabs();
    } catch {
      if (store.state.exploreSlug !== slug) return;
      loadEl.innerHTML = '';
      this.loadErrorSlug = slug;
      this.renderVisualKey();
      this.renderLoadError(slug);
      this.renderLiveWeatherCard();
      this.renderInspectorTabs();
    }
  }

  // ---------- v1.2/v1.3 3D Buildings Lazy Fetch & Clean Retry ----------
  private syncBuildingsState(): void {
    const s = store.state;
    if (!this.diorama || !this.pack) return;

    if (!s.showBuildings) {
      if (this.buildingsAbort) {
        this.buildingsAbort.abort();
        this.buildingsAbort = null;
      }
      if (
        this.buildingsLoadedForSlug !== null ||
        this.buildingsFailedSlug !== null ||
        this.buildingsUnavailableSlug !== null ||
        this.buildingsLoading ||
        this.buildingsCount > 0
      ) {
        this.diorama.setBuildings(null);
        this.buildingsLoadedForSlug = null;
        this.buildingsFailedSlug = null;
        this.buildingsUnavailableSlug = null;
        this.buildingsLoading = false;
        this.buildingsCount = 0;
        this.renderHud();
      }
      return;
    }

    if (
      this.buildingsLoadedForSlug === this.currentSlug ||
      this.buildingsFailedSlug === this.currentSlug ||
      this.buildingsUnavailableSlug === this.currentSlug ||
      this.buildingsLoading
    ) {
      return;
    }

    if (!hasValidGeoOrigin(this.pack.manifest)) {
      this.buildingsUnavailableSlug = this.currentSlug;
      store.showToast(t(s.lang, 'buildings_unavailable'));
      this.renderHud();
      return;
    }

    void this.loadBuildingsForCurrentPack();
  }

  private async loadBuildingsForCurrentPack(): Promise<void> {
    if (!this.pack || !this.diorama) return;
    const slug = this.currentSlug;
    this.buildingsAbort?.abort();
    const ctrl = new AbortController();
    this.buildingsAbort = ctrl;
    this.buildingsFailedSlug = null;
    this.buildingsLoading = true;
    this.renderHud();

    try {
      const res = await fetchDomainBuildings(this.pack, ctrl.signal, {
        healthMode: store.state.health.mode,
      });
      if (ctrl.signal.aborted || this.currentSlug !== slug || !store.state.showBuildings || !this.diorama) {
        return;
      }
      this.diorama.setBuildings(res.buildings);
      this.markDirty();
      this.buildingsCount = this.diorama.getBuildingCount();
      this.buildingsLoadedForSlug = slug;
      this.buildingsFailedSlug = null;
      this.buildingsLoading = false;
      if (this.buildingsCount === 0) {
        store.showToast(t(store.state.lang, 'buildings_empty'));
      }
      this.renderHud();
    } catch (err) {
      if (ctrl.signal.aborted || this.currentSlug !== slug) return;
      this.buildingsLoading = false;
      if (err instanceof Error && err.message === 'PACK_MISSING_GEO_ORIGIN') {
        this.buildingsUnavailableSlug = slug;
        store.showToast(t(store.state.lang, 'buildings_unavailable'));
      } else {
        this.buildingsFailedSlug = slug;
        store.showToast(t(store.state.lang, 'buildings_error'));
      }
      this.renderHud();
    }
  }

  // ---------- v1.2/v1.3.1/v1.6 4-Mode 3D Climate (`off` / `live` / `date` / `winter_avg`, `REQ-VIS-03`) ----------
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

      store.update({
        climateMode: mode,
        liveWeatherDate: resolvedDate,
      });
      return;
    }

    this.weatherRequestSeq++;
    this.weatherAbort?.abort();
    this.weatherAbort = null;
    this.liveWeather = null;
    this.weatherLoadedKey = '';
    this.weatherInFlightKey = '';
    this.weatherLoading = false;
    this.weatherError = null;
    this.diorama?.setWeather(null);
    if (mode === 'off') {
      this.diorama?.setSnowpack(null);
      this.winterAvgRequestSeq++;
      this.winterAvgAbort?.abort();
      this.winterAvgAbort = null;
      this.winterAvg = null;
      this.winterAvgLoadedKey = '';
      this.winterAvgInFlightKey = '';
      this.winterAvgLoading = false;
      this.winterAvgError = null;
    }

    store.update({
      climateMode: mode,
      liveWeatherDate: null,
    });
  }

  private syncClimateDataState(): void {
    const s = store.state;
    const mode = s.climateMode;

    if (mode !== 'live' && mode !== 'date') {
      if (this.weatherAbort) {
        this.weatherRequestSeq++;
        this.weatherAbort.abort();
        this.weatherAbort = null;
      }
      if (this.liveWeather || this.weatherError || this.weatherLoading) {
        this.liveWeather = null;
        this.weatherError = null;
        this.weatherLoading = false;
        this.weatherLoadedKey = '';
        this.weatherInFlightKey = '';
        this.diorama?.setWeather(null);
      }
    }

    if (mode !== 'winter_avg') {
      if (this.winterAvgAbort) {
        this.winterAvgRequestSeq++;
        this.winterAvgAbort.abort();
        this.winterAvgAbort = null;
      }
      if (this.winterAvg || this.winterAvgError || this.winterAvgLoading) {
        this.winterAvg = null;
        this.winterAvgError = null;
        this.winterAvgLoading = false;
        this.winterAvgLoadedKey = '';
        this.winterAvgInFlightKey = '';
      }
    }

    if (mode === 'off') {
      this.diorama?.setWeather(null);
      this.diorama?.setSnowpack(null);
      return;
    }

    if (!this.pack || !this.diorama) return;

    if (mode === 'live' || mode === 'date') {
      const effectiveDate = mode === 'date' ? (s.liveWeatherDate ?? getLastWinterDatePresets().feb15) : null;
      const key = `${mode}|${this.currentSlug}|${effectiveDate ?? 'live'}`;
      if (key === this.weatherLoadedKey || (this.weatherLoading && key === this.weatherInFlightKey)) {
        return;
      }
      void this.loadLiveWeather(false);
    } else if (mode === 'winter_avg') {
      const key = `wavg|${this.currentSlug}`;
      if (key === this.winterAvgLoadedKey || (this.winterAvgLoading && key === this.winterAvgInFlightKey)) {
        return;
      }
      void this.loadWinterAverage(false);
    }
  }

  private async loadLiveWeather(forceRetry: boolean): Promise<void> {
    if (!this.pack || !this.diorama) return;
    const s = store.state;
    const mode = s.climateMode;
    if (mode !== 'live' && mode !== 'date') return;
    const slug = this.currentSlug;
    const dateIso = mode === 'date' ? (s.liveWeatherDate ?? getLastWinterDatePresets().feb15) : null;
    const key = `${mode}|${slug}|${dateIso ?? 'live'}`;

    const coords = resolveDomainGeoCoords(this.pack.manifest, s.catalogBySlug.get(slug));
    if (!coords) {
      this.weatherLoadedKey = key;
      this.weatherError = t(s.lang, 'live_unavailable');
      this.liveWeather = null;
      this.renderLiveWeatherCard();
      return;
    }

    const seq = ++this.weatherRequestSeq;
    this.weatherAbort?.abort();
    const ctrl = new AbortController();
    this.weatherAbort = ctrl;
    this.weatherLoading = true;
    this.weatherInFlightKey = key;
    this.weatherError = null;
    if (forceRetry) this.weatherLoadedKey = '';
    this.renderLiveDateBar();
    this.renderLiveWeatherCard();

    try {
      const snap = await fetchDomainWeather(
        slug,
        coords.lat,
        coords.lon,
        this.pack.manifest.metrics.elevation_p50_m,
        dateIso,
        ctrl.signal,
      );
      if (
        seq !== this.weatherRequestSeq ||
        ctrl.signal.aborted ||
        this.currentSlug !== slug ||
        store.state.climateMode !== mode ||
        (mode === 'date' &&
          (store.state.liveWeatherDate ?? getLastWinterDatePresets().feb15) !== dateIso)
      ) {
        return;
      }
      this.liveWeather = snap;
      this.weatherLoadedKey = key;
      this.weatherLoading = false;
      this.weatherInFlightKey = '';
      this.weatherError = null;

      this.recomputeActivePinProximity();
      this.applyScenePalette();
      this.applyVisuals();
      this.renderVisualKey();
      this.renderHud();
      this.renderLiveDateBar();
      this.renderLiveWeatherCard();
      this.renderPinViews();
      this.renderInspectorTabs();
      if (this.fpvActive) this.renderFpvHudStatic();
    } catch {
      if (seq !== this.weatherRequestSeq || ctrl.signal.aborted || this.currentSlug !== slug) return;
      this.weatherLoading = false;
      this.weatherInFlightKey = '';
      this.weatherLoadedKey = key;
      this.liveWeather = null;
      this.weatherError = t(store.state.lang, 'live_unavailable');
      this.diorama?.setWeather(null);
      this.diorama?.setSnowpack(null);
      this.applyScenePalette();
      this.applyVisuals();
      this.renderLiveDateBar();
      this.renderLiveWeatherCard();
    } finally {
      if (seq === this.weatherRequestSeq) {
        this.weatherLoading = false;
        this.weatherInFlightKey = '';
      }
    }
  }

  private async loadWinterAverage(forceRetry: boolean): Promise<void> {
    if (!this.pack || !this.diorama) return;
    const s = store.state;
    if (s.climateMode !== 'winter_avg') return;
    const slug = this.currentSlug;
    const key = `wavg|${slug}`;

    const coords = resolveDomainGeoCoords(this.pack.manifest, s.catalogBySlug.get(slug));
    if (!coords) {
      this.winterAvgLoadedKey = key;
      this.winterAvgError = t(s.lang, 'wavg_unavailable');
      this.winterAvg = null;
      this.renderLiveWeatherCard();
      return;
    }

    const seq = ++this.winterAvgRequestSeq;
    this.winterAvgAbort?.abort();
    const ctrl = new AbortController();
    this.winterAvgAbort = ctrl;
    this.winterAvgLoading = true;
    this.winterAvgInFlightKey = key;
    this.winterAvgError = null;
    if (forceRetry) this.winterAvgLoadedKey = '';
    this.renderLiveWeatherCard();

    try {
      const avg = await fetchWinterAverageClimate(
        slug,
        coords.lat,
        coords.lon,
        this.pack.manifest.metrics.elevation_p50_m,
        this.pack.manifest.metrics.snow,
        ctrl.signal,
      );
      if (
        seq !== this.winterAvgRequestSeq ||
        ctrl.signal.aborted ||
        this.currentSlug !== slug ||
        store.state.climateMode !== 'winter_avg'
      ) {
        return;
      }
      this.winterAvg = avg;
      this.winterAvgLoadedKey = key;
      this.winterAvgLoading = false;
      this.winterAvgInFlightKey = '';
      this.winterAvgError = null;

      this.recomputeActivePinProximity();
      this.applyScenePalette();
      this.applyVisuals();
      this.renderVisualKey();
      this.renderHud();
      this.renderLiveWeatherCard();
      this.renderPinViews();
      this.renderInspectorTabs();
      if (this.fpvActive) this.renderFpvHudStatic();
    } catch {
      if (seq !== this.winterAvgRequestSeq || ctrl.signal.aborted || this.currentSlug !== slug) return;
      this.winterAvgLoading = false;
      this.winterAvgInFlightKey = '';
      this.winterAvgLoadedKey = key;
      this.winterAvg = null;
      this.winterAvgError = t(store.state.lang, 'wavg_unavailable');
      this.diorama?.setSnowpack(null);
      this.applyScenePalette();
      this.applyVisuals();
      this.renderLiveWeatherCard();
    } finally {
      if (seq === this.winterAvgRequestSeq) {
        this.winterAvgLoading = false;
        this.winterAvgInFlightKey = '';
      }
    }
  }

  // ---------- v1.2 Address / Hotel Search & Spatial Orientation ----------
  private triggerGeoSearch(query: string, allowNominatimFallback: boolean): void {
    const trimmed = query.trim();
    this.geoAbort?.abort();
    this.geoAbort = null;

    if (trimmed.length < 3) {
      this.geoResults = [];
      this.geoSearching = false;
      this.geoError = null;
      this.geoDropdownOpen = false;
      this.renderGeoDropdown();
      return;
    }

    if (!this.pack || !hasValidGeoOrigin(this.pack.manifest)) {
      this.geoResults = [];
      this.geoSearching = false;
      this.geoError = t(store.state.lang, 'geo_pack_no_origin');
      this.geoDropdownOpen = true;
      this.renderGeoDropdown();
      return;
    }

    const ctrl = new AbortController();
    this.geoAbort = ctrl;
    this.geoSearching = true;
    this.geoError = null;
    this.geoDropdownOpen = true;
    this.renderGeoDropdown();

    const man = this.pack.manifest;
    const slug = this.currentSlug;
    void searchResortPlaces(
      trimmed,
      man.origin_lat!,
      man.origin_lon!,
      man.bounds_m.width_x_m,
      man.bounds_m.depth_z_m,
      {
        lang: store.state.lang,
        limit: 6,
        allowNominatimFallback,
        signal: ctrl.signal,
      },
    )
      .then((places) => {
        if (ctrl.signal.aborted || this.currentSlug !== slug) return;
        this.geoResults = places;
        this.geoSearching = false;
        this.geoError = null;
        this.geoDropdownOpen = true;
        this.renderGeoDropdown();
      })
      .catch(() => {
        if (ctrl.signal.aborted || this.currentSlug !== slug) return;
        this.geoResults = [];
        this.geoSearching = false;
        this.geoError =
          store.state.lang === 'fr'
            ? 'Service de géocodage OSM temporairement indisponible.'
            : 'OSM geocoding service temporarily unavailable.';
        this.geoDropdownOpen = true;
        this.renderGeoDropdown();
      });
  }

  private selectGeocodedPlace(place: GeocodedPlace): void {
    if (!this.pack || !this.diorama || !hasValidGeoOrigin(this.pack.manifest)) return;
    const s = store.state;
    const man = this.pack.manifest;
    const enu = geoToEnu(man.origin_lat!, man.origin_lon!, place.lat, place.lon);
    const inside = isInsideDomainBounds(
      enu.xM,
      enu.zM,
      man.bounds_m.width_x_m,
      man.bounds_m.depth_z_m,
    );

    this.geoDropdownOpen = false;
    this.renderGeoDropdown();

    if (!inside) {
      const distKm = fmtLengthKm(place.distanceFromOriginM / 1000, s.units, s.lang, 1);
      store.showToast(`${t(s.lang, 'geo_out_of_bounds_toast')} (${distKm})`);
      return;
    }

    const groundElevM = sampleHeightmapBilinear(
      this.pack.elevations,
      man.heightmap.grid_x,
      man.heightmap.grid_z,
      man.bounds_m.width_x_m,
      man.bounds_m.depth_z_m,
      enu.xM,
      enu.zM,
    );

    const pin: PinMarker3D = {
      name: place.name,
      subtitle: place.subtitle,
      category: place.category,
      xM: enu.xM,
      zM: enu.zM,
      groundElevM,
      lat: place.lat,
      lon: place.lon,
    };

    this.activePin = pin;
    this.recomputeActivePinProximity();
    if (!this.fpvActive) {
      this.diorama.setPin(pin, this.pinProximity?.nearestRun ?? null);
    }
    this.markDirty();

    // Smooth 650 ms ease-out camera fly-to toward the placed pin (`REQ-GEO-02`)
    const pinWorld = this.diorama.getPinWorldPosition(new THREE.Vector3());
    if (pinWorld && this.camera && this.controls) {
      const endTarget = pinWorld.clone();
      const endPos = new THREE.Vector3(pinWorld.x + 6.5, pinWorld.y + 9.2, pinWorld.z + 9.8);
      this.cameraAnim = {
        startPos: this.camera.position.clone(),
        endPos,
        startTarget: this.controls.target.clone(),
        endTarget,
        t0: performance.now(),
        dur: 650,
      };
    }

    // Auto-enable 3D Buildings so user sees their hotel/chalet anchored in the village (`REQ-GEO-02`, `REQ-BLD-04`)
    if (!store.state.showBuildings) {
      store.update({ showBuildings: true });
    }

    document.title = buildShareSummary(store.state, this.getSharePinState()).title;
    this.renderPinViews();
  }

  private restoreSharedPin(sharedPin: SharePinState, flyCameraToPin: boolean): void {
    if (!this.pack || !this.diorama || !hasValidGeoOrigin(this.pack.manifest)) return;
    const man = this.pack.manifest;
    const enu = geoToEnu(man.origin_lat!, man.origin_lon!, sharedPin.lat, sharedPin.lon);
    if (!isInsideDomainBounds(enu.xM, enu.zM, man.bounds_m.width_x_m, man.bounds_m.depth_z_m)) {
      return;
    }

    const groundElevM = sampleHeightmapBilinear(
      this.pack.elevations,
      man.heightmap.grid_x,
      man.heightmap.grid_z,
      man.bounds_m.width_x_m,
      man.bounds_m.depth_z_m,
      enu.xM,
      enu.zM,
    );

    const pin: PinMarker3D = {
      name:
        sharedPin.label ||
        (store.state.lang === 'fr' ? 'Repère partagé' : 'Shared pin'),
      xM: enu.xM,
      zM: enu.zM,
      groundElevM,
      lat: sharedPin.lat,
      lon: sharedPin.lon,
    };

    this.activePin = pin;
    this.recomputeActivePinProximity();
    if (!this.fpvActive) {
      this.diorama.setPin(pin, this.pinProximity?.nearestRun ?? null);
    }
    this.markDirty();

    if (flyCameraToPin && this.camera && this.controls) {
      const pinWorld = this.diorama.getPinWorldPosition(new THREE.Vector3());
      if (pinWorld) {
        this.controls.target.copy(pinWorld);
        this.camera.position.set(pinWorld.x + 6.5, pinWorld.y + 9.2, pinWorld.z + 9.8);
        this.controls.update();
      }
    }

    if (!store.state.showBuildings) {
      store.update({ showBuildings: true });
    }

    document.title = buildShareSummary(store.state, this.getSharePinState()).title;
    this.renderPinViews();
  }

  private getShareCameraState(): ShareCameraState | null {
    if (!this.camera || !this.controls || !this.diorama) return null;
    if (this.fpvActive) {
      const lookTarget = this.camera
        .getWorldDirection(this.fpvTmpDir)
        .multiplyScalar(10)
        .add(this.camera.position);
      return {
        px: this.camera.position.x,
        py: this.camera.position.y,
        pz: this.camera.position.z,
        tx: lookTarget.x,
        ty: lookTarget.y,
        tz: lookTarget.z,
      };
    }
    return {
      px: this.camera.position.x,
      py: this.camera.position.y,
      pz: this.camera.position.z,
      tx: this.controls.target.x,
      ty: this.controls.target.y,
      tz: this.controls.target.z,
    };
  }

  private getSharePinState(): SharePinState | null {
    if (!this.activePin) return null;
    return {
      lat: this.activePin.lat,
      lon: this.activePin.lon,
      label: this.activePin.name,
    };
  }

  private async captureShareSnapshot(): Promise<ShareSnapshotResult | null> {
    if (!this.renderer || !this.camera || !this.diorama || !this.pack) return null;
    const s = store.state;
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';
    const palette = getMoodScenePalette(this.getEffectiveMood(), light);
    const man = this.pack.manifest;
    const summary = buildShareSummary(s, this.getSharePinState());

    this.syncSkyDome(this.elapsedSec);
    this.scene.updateMatrixWorld(true);
    const weatherText =
      (s.climateMode === 'live' || s.climateMode === 'date') && this.liveWeather
        ? `${describeWeather(this.liveWeather, man.bounds_m.skiable_max_y_m, s.lang).icon} ${fmtTempC(this.liveWeather.tempP50C, s.units, s.lang)}`
        : s.climateMode === 'winter_avg' && this.winterAvg
          ? `❄ ${fmtTempC(this.winterAvg.meanWinterTempP50C, s.units, s.lang)}`
          : undefined;

    const topWorldPos = new THREE.Vector3(
      0,
      man.bounds_m.terrain_max_y_m * WORLD_SCALE * s.exag + 6,
      0,
    );
    const domains: SnapshotDomainBadge[] = [
      {
        worldPos: topWorldPos,
        slotColorHex: light ? '#0284c7' : '#38bdf8',
        slotTextHex: '#ffffff',
        name: man.name,
        statText: fmtAreaHa(man.metrics.surface.groomed_surface_3d_ha, s.units, s.lang),
        weatherText,
        summitWorldPos: this.diorama.getSummitWorldPosition(new THREE.Vector3()),
        summitText: `▲ ${fmtElevM(this.diorama.summitPointLocal.elevM, s.units, s.lang)}`,
      },
    ];

    let pinBadge: SnapshotPinBadge | null = null;
    if (this.activePin) {
      const pinPos = this.diorama.getPinWorldPosition(new THREE.Vector3());
      if (pinPos) {
        pinBadge = {
          worldPos: pinPos,
          label: this.activePin.name,
          elevText: fmtElevM(this.activePin.groundElevM, s.units, s.lang),
        };
      }
    }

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
    const fpvBit =
      this.fpvActive && this.fpvController && this.diorama
        ? ` · ${t(s.lang, 'fpv_enter_btn')} (${fmtElevM(this.fpvController.getSnapshot(this.diorama.contentGroup).groundElevM, s.units, s.lang)})`
        : '';
    const subtitle = `${fr ? 'Échelle 1:1' : '1:1 Scale'} · Exag. ${s.exag.toFixed(1)}×${climateBit}${fpvBit}`;
    const hasClimate = Boolean(this.liveWeather || this.winterAvg);
    const footerRight = hasClimate
      ? 'snowline.etiennelescot.workers.dev · Open-Meteo'
      : 'snowline.etiennelescot.workers.dev';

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
      domains: this.fpvActive ? [] : domains,
      pin: this.fpvActive ? null : pinBadge,
    });
  }

  private recomputeActivePinProximity(): void {
    if (!this.activePin || !this.pack) {
      this.pinProximity = null;
      return;
    }
    const man = this.pack.manifest;
    this.pinProximity = computePinProximity(
      this.activePin.xM,
      this.activePin.zM,
      this.activePin.groundElevM,
      this.pack.vectors,
      this.getActiveSnowlineM(),
      {
        elevations: this.pack.elevations,
        gridX: man.heightmap.grid_x,
        gridZ: man.heightmap.grid_z,
        widthXM: man.bounds_m.width_x_m,
        depthZM: man.bounds_m.depth_z_m,
      },
    );
  }

  private clearPin(): void {
    this.activePin = null;
    this.pinProximity = null;
    this.diorama?.setPin(null, null);
    this.markDirty();
    document.title = buildShareSummary(store.state, null).title;
    this.renderPinViews();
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
    const effectiveMood = this.getEffectiveMood();
    const mode = s.climateMode;
    const isLiveOrDate = (mode === 'live' || mode === 'date') && this.liveWeather !== null;
    const isWinterAvg = mode === 'winter_avg' && this.winterAvg !== null;

    let activeSnowEnabled = false;
    let activeSnowM = 2000;
    let snowDepthCm: number | null = null;
    let gridElevM: number | undefined = undefined;

    if (isLiveOrDate) {
      activeSnowEnabled = true;
      activeSnowM = this.liveWeather!.rainSnowLineM;
      snowDepthCm = this.liveWeather!.snowDepthCm;
      gridElevM = this.liveWeather!.gridElevM;
    } else if (isWinterAvg) {
      activeSnowEnabled = true;
      activeSnowM = this.winterAvg!.meanRainSnowLineM;
      snowDepthCm = this.winterAvg!.meanSnowDepthCm;
      gridElevM = this.winterAvg!.gridElevM;
    }

    this.diorama.updateVerticalExaggeration(s.exag, floorM * WORLD_SCALE * s.exag);
    this.diorama.setStrataBase(0);
    this.renderSummitTagHtml();
    this.diorama.updateTerrainStyle(
      s.terrainMode,
      light,
      activeSnowEnabled,
      activeSnowM,
      effectiveMood,
    );
    this.diorama.setSnowline(activeSnowEnabled, activeSnowM, activeSnowEnabled);
    this.diorama.setSnowpack(snowDepthCm, gridElevM);
    this.diorama.updateRunColors(s.colorBy, activeSnowEnabled, activeSnowM);
    this.diorama.setWeather(isLiveOrDate ? this.liveWeather : null);
    this.diorama.liftsLines.visible = s.showLifts;
    if (this.diorama.dagLine) this.diorama.dagLine.visible = s.showDagChain;

    const rimMat = this.diorama.rimLine.material as THREE.LineBasicMaterial;
    rimMat.color.setHex(light ? 0x0284c7 : 0x38bdf8);

    if (this.cursorBeacon) {
      (this.cursorBeacon.material as THREE.MeshBasicMaterial).color.setHex(
        light ? 0x0284c7 : 0x38bdf8,
      );
    }
    if (this.selectedRun) this.highlightRun3D(this.selectedRun);
    this.markDirty();
  }

  private renderVisualKey(): void {
    const el = this.root.querySelector<HTMLElement>('#exp-visual-key');
    if (!el) return;
    const s = store.state;
    const mode = s.climateMode;
    const hasOverlay = s.terrainMode === 'aspect' || s.terrainMode === 'hypsometry';
    const active = Boolean(this.pack && (mode !== 'off' || hasOverlay));
    if (!active) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    const items: string[] = [];
    if (mode === 'winter_avg') {
      items.push(
        `<span class="vk-item"><i class="vk-cyan-line"></i><span>${t(s.lang, 'vkey_cyan_isoline')}</span> = <strong>${t(s.lang, 'vkey_wavg_lpn_precip')}</strong></span>`,
      );
      items.push(
        `<span class="vk-item">🏔 <span>${t(s.lang, 'vkey_ground_surface')}</span> = <strong>${t(s.lang, 'vkey_wavg_snowpack')}</strong></span>`,
      );
    } else if (mode !== 'off') {
      items.push(
        `<span class="vk-item"><i class="vk-cyan-line"></i><span>${t(s.lang, 'vkey_cyan_isoline')}</span> = <strong>${t(s.lang, 'vkey_lpn_precip')}</strong></span>`,
      );
      items.push(
        `<span class="vk-item">🏔 <span>${t(s.lang, 'vkey_ground_surface')}</span> = <strong>${t(s.lang, 'vkey_real_snowpack')}</strong></span>`,
      );
    }
    if (s.terrainMode === 'aspect') {
      items.push(`<span class="vk-item">🧭 <strong>${t(s.lang, 'legend_aspect')}</strong></span>`);
    } else if (s.terrainMode === 'hypsometry') {
      items.push(`<span class="vk-item">📊 <strong>${t(s.lang, 'legend_hypso')}</strong></span>`);
    }
    el.innerHTML = items.join('<span class="vk-sep" aria-hidden="true">·</span>');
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
    this.markDirty();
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
    this.markDirty();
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
          <strong>${escapeHtml(run.name ?? run.ref_code ?? (fr ? 'Piste sans nom' : 'Unnamed run'))}</strong>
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
        this.markDirty();
      }
      const localSlope = Math.atan2(Math.abs(a.elev - b.elev), segLen) * (180 / Math.PI);
      const cur = store.state;
      readout.textContent = `${fmtLengthKm(targetD / 1000, cur.units, cur.lang, 2)} · ${fmtElevM(iy, cur.units, cur.lang)} · ${cur.lang === 'fr' ? 'Pente' : 'Slope'} ${fmtSlopeDeg(localSlope, cur.lang, true)}`;
    });

    svg.addEventListener('mouseleave', () => {
      vline.setAttribute('opacity', '0');
      dot.setAttribute('opacity', '0');
      if (this.cursorBeacon) {
        this.cursorBeacon.visible = false;
        this.markDirty();
      }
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
        <div class="climate-seg" id="exp-climate-seg" role="group">
          <button type="button" data-climate="off" id="exp-cm-off"></button>
          <button type="button" data-climate="live" id="exp-cm-live"><span class="live-pulse-dot"></span><span id="exp-cm-live-lbl"></span></button>
          <button type="button" data-climate="date" id="exp-cm-date"></button>
          <button type="button" data-climate="winter_avg" id="exp-cm-wavg"></button>
        </div>
        <select class="hud-select" id="exp-colorby">
          <option value="difficulty"></option>
          <option value="slope"></option>
          <option value="linear_audit"></option>
          <option value="snowmaking"></option>
        </select>
        <select class="hud-select hud-quality-select" id="hud-quality">
          <option value="auto"></option>
          <option value="eco"></option>
          <option value="balanced"></option>
          <option value="high"></option>
        </select>
        <button type="button" class="pill-toggle pill-overlay" id="hud-overlay-aspect"></button>
        <button type="button" class="pill-toggle pill-overlay" id="hud-overlay-hypso"></button>
        <button type="button" class="pill-toggle pill-buildings" id="exp-buildings"></button>
        <button type="button" class="pill-toggle pill-fpv" id="exp-fpv-toggle"></button>
        <button class="pill-toggle" id="exp-dag"></button>
        <button class="pill-toggle pill-contour" id="exp-contour"></button>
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

    hud.querySelectorAll<HTMLButtonElement>('[data-climate]').forEach((b) => {
      b.addEventListener('click', () => {
        const mode = b.dataset.climate as ClimateDisplayMode;
        this.setClimateMode(mode);
      });
    });

    hud.querySelector<HTMLSelectElement>('#exp-colorby')?.addEventListener('change', (e) => {
      store.update({ colorBy: (e.target as HTMLSelectElement).value as PisteColorMode });
    });

    hud.querySelector<HTMLSelectElement>('#hud-quality')?.addEventListener('change', (e) => {
      store.update(
        { qualityTier: (e.target as HTMLSelectElement).value as QualityTierPref },
        { syncUrl: false },
      );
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

    hud.querySelector('#exp-buildings')?.addEventListener('click', () => {
      if (
        store.state.showBuildings &&
        !this.buildingsLoading &&
        this.buildingsFailedSlug === this.currentSlug
      ) {
        this.buildingsFailedSlug = null;
        void this.loadBuildingsForCurrentPack();
        return;
      }
      store.update({ showBuildings: !store.state.showBuildings });
    });

    hud.querySelector('#exp-fpv-toggle')?.addEventListener('click', () => {
      this.toggleFpvMode();
    });

    hud.querySelector('#exp-dag')?.addEventListener('click', () => {
      store.update({ showDagChain: !store.state.showDagChain });
    });
    hud.querySelector('#exp-contour')?.addEventListener('click', () => {
      store.update({ showHoverContour: !store.state.showHoverContour });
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
    exagInput.disabled = this.fpvActive;
    if (document.activeElement !== exagInput) exagInput.value = String(s.exag);

    const climateSeg = hud.querySelector<HTMLElement>('#exp-climate-seg')!;
    climateSeg.setAttribute('aria-label', t(s.lang, 'climate_group_aria'));
    const cmOff = hud.querySelector<HTMLButtonElement>('#exp-cm-off')!;
    const cmLive = hud.querySelector<HTMLButtonElement>('#exp-cm-live')!;
    const cmDate = hud.querySelector<HTMLButtonElement>('#exp-cm-date')!;
    const cmWavg = hud.querySelector<HTMLButtonElement>('#exp-cm-wavg')!;

    cmOff.textContent = t(s.lang, 'climate_off');
    cmOff.classList.toggle('active', s.climateMode === 'off');

    hud.querySelector<HTMLElement>('#exp-cm-live-lbl')!.textContent = `⚡ ${t(s.lang, 'climate_live')}`;
    cmLive.classList.toggle('active', s.climateMode === 'live');
    cmLive.classList.toggle('is-live', s.climateMode === 'live');
    cmLive.title = t(s.lang, 'live_attribution');

    cmDate.textContent = `📅 ${t(s.lang, 'climate_date')}`;
    cmDate.classList.toggle('active', s.climateMode === 'date');
    cmDate.classList.toggle('is-date', s.climateMode === 'date');
    cmDate.title = t(s.lang, 'live_date_aria');

    cmWavg.textContent = `❄ ${t(s.lang, 'climate_winter_avg')}`;
    cmWavg.classList.toggle('active', s.climateMode === 'winter_avg');
    cmWavg.classList.toggle('is-wavg', s.climateMode === 'winter_avg');
    cmWavg.title = t(s.lang, 'wavg_lpn_title');

    const colorSel = hud.querySelector<HTMLSelectElement>('#exp-colorby')!;
    colorSel.setAttribute('aria-label', fr ? 'Coloration des pistes' : 'Run coloring');
    colorSel.options[0].textContent = t(s.lang, 'color_difficulty');
    colorSel.options[1].textContent = t(s.lang, 'color_slope');
    colorSel.options[2].textContent = t(s.lang, 'color_linear_audit');
    colorSel.options[3].textContent = t(s.lang, 'color_snowmaking');
    colorSel.value = s.colorBy;

    const qualitySel = hud.querySelector<HTMLSelectElement>('#hud-quality')!;
    qualitySel.setAttribute('aria-label', t(s.lang, 'quality_aria'));
    qualitySel.title = t(s.lang, 'quality_aria');
    qualitySel.options[0].textContent = t(s.lang, 'quality_auto');
    qualitySel.options[1].textContent = t(s.lang, 'quality_eco');
    qualitySel.options[2].textContent = t(s.lang, 'quality_balanced');
    qualitySel.options[3].textContent = t(s.lang, 'quality_high');
    qualitySel.value = s.qualityTier;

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

    const bldBtn = hud.querySelector<HTMLButtonElement>('#exp-buildings')!;
    const bldFailed =
      s.showBuildings && !this.buildingsLoading && this.buildingsFailedSlug === this.currentSlug;
    bldBtn.classList.toggle('active', s.showBuildings);
    bldBtn.classList.toggle('is-retry', bldFailed);
    const bldCountStr =
      s.showBuildings && !this.buildingsLoading && this.buildingsCount > 0
        ? `<span class="pill-count tabular">${fmtNumber(this.buildingsCount, s.lang)}</span>`
        : '';
    const bldRetryStr = bldFailed
      ? `<span class="pill-retry" title="${t(s.lang, 'buildings_retry')}">↻</span>`
      : '';
    bldBtn.innerHTML = `${this.buildingsLoading ? '<span class="spinner-xs"></span>' : '🏢'} <span>${t(s.lang, 'buildings_toggle')}</span>${bldCountStr}${bldRetryStr}`;
    bldBtn.title = bldFailed
      ? `${t(s.lang, 'buildings_error')} — ${t(s.lang, 'buildings_retry')}`
      : s.showBuildings && this.buildingsCount > 0
        ? `${fmtNumber(this.buildingsCount, s.lang)} ${t(s.lang, 'buildings_count_tooltip')} · ${OVERPASS_ATTRIBUTION}`
        : t(s.lang, 'bld_attribution');

    const fpvBtn = hud.querySelector<HTMLButtonElement>('#exp-fpv-toggle')!;
    fpvBtn.disabled = !this.pack;
    fpvBtn.classList.toggle('active', this.fpvActive);
    fpvBtn.setAttribute('aria-pressed', String(this.fpvActive));
    fpvBtn.innerHTML = `👁 <span>${t(s.lang, 'fpv_enter_btn')}</span>`;
    fpvBtn.title = t(s.lang, 'fpv_enter_tip');

    const dagBtn = hud.querySelector<HTMLButtonElement>('#exp-dag')!;
    dagBtn.classList.toggle('active-rose', s.showDagChain);
    dagBtn.textContent = `⚡ ${t(s.lang, 'dag_toggle')}`;

    const contourBtn = hud.querySelector<HTMLButtonElement>('#exp-contour')!;
    contourBtn.textContent = `〰 ${t(s.lang, 'contour_toggle')}`;
    contourBtn.title = t(s.lang, 'contour_tooltip');
    contourBtn.setAttribute('aria-pressed', String(s.showHoverContour));
    contourBtn.classList.toggle('active-amber', s.showHoverContour);
  }

  private mountLiveDateBar(): void {
    const bar = this.root.querySelector<HTMLElement>('#exp-live-bar')!;
    bar.innerHTML = `
      <div class="live-date-presets">
        <button class="live-preset-btn" data-live-preset="dec15" id="exp-lp-dec15"></button>
        <button class="live-preset-btn" data-live-preset="jan15" id="exp-lp-jan15"></button>
        <button class="live-preset-btn" data-live-preset="feb15" id="exp-lp-feb15"></button>
        <button class="live-preset-btn" data-live-preset="mar15" id="exp-lp-mar15"></button>
        <input type="date" class="live-date-input" id="exp-live-date-input" min="2015-01-01" />
      </div>
      <div class="live-date-meta">
        <span id="exp-live-status"></span>
        <span class="live-attr-text">${OPEN_METEO_ATTRIBUTION}</span>
        <button class="btn-ghost btn-xs" id="exp-live-close">×</button>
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

    const dateInput = bar.querySelector<HTMLInputElement>('#exp-live-date-input')!;
    dateInput.addEventListener('change', () => {
      const val = dateInput.value.trim();
      const today = formatLocalTodayIso();
      if (!val || val >= today) {
        this.setClimateMode('live');
      } else {
        this.setClimateMode('date', val);
      }
    });

    bar.querySelector('#exp-live-close')?.addEventListener('click', () => {
      this.setClimateMode('off');
    });

    this.liveBarMounted = true;
  }

  private renderLiveDateBar(): void {
    if (!this.liveBarMounted) this.mountLiveDateBar();
    const s = store.state;
    const bar = this.root.querySelector<HTMLElement>('#exp-live-bar')!;
    const showBar = s.climateMode === 'date';
    bar.classList.toggle('hidden', !showBar);
    if (!showBar) return;

    const presets = getLastWinterDatePresets();
    const activeDate = s.liveWeatherDate ?? presets.feb15;

    const decBtn = bar.querySelector<HTMLButtonElement>('#exp-lp-dec15')!;
    decBtn.textContent = `❄ ${t(s.lang, 'live_preset_dec15')}`;
    decBtn.classList.toggle('active', activeDate === presets.dec15);
    decBtn.classList.toggle('is-hist', activeDate === presets.dec15);

    const janBtn = bar.querySelector<HTMLButtonElement>('#exp-lp-jan15')!;
    janBtn.textContent = `❄ ${t(s.lang, 'live_preset_jan15')}`;
    janBtn.classList.toggle('active', activeDate === presets.jan15);
    janBtn.classList.toggle('is-hist', activeDate === presets.jan15);

    const febBtn = bar.querySelector<HTMLButtonElement>('#exp-lp-feb15')!;
    febBtn.textContent = `❄ ${t(s.lang, 'live_preset_feb15')}`;
    febBtn.classList.toggle('active', activeDate === presets.feb15);
    febBtn.classList.toggle('is-hist', activeDate === presets.feb15);

    const marBtn = bar.querySelector<HTMLButtonElement>('#exp-lp-mar15')!;
    marBtn.textContent = `❄ ${t(s.lang, 'live_preset_mar15')}`;
    marBtn.classList.toggle('active', activeDate === presets.mar15);
    marBtn.classList.toggle('is-hist', activeDate === presets.mar15);

    const dateInput = bar.querySelector<HTMLInputElement>('#exp-live-date-input')!;
    dateInput.max = formatLocalTodayIso();
    dateInput.setAttribute('aria-label', t(s.lang, 'live_date_aria'));
    if (document.activeElement !== dateInput) {
      dateInput.value = activeDate;
    }

    const statusEl = bar.querySelector<HTMLElement>('#exp-live-status')!;
    statusEl.innerHTML = this.weatherLoading
      ? `<span class="spinner-xs"></span> ${t(s.lang, 'live_loading')}`
      : '';

    const closeBtn = bar.querySelector<HTMLButtonElement>('#exp-live-close')!;
    closeBtn.setAttribute('aria-label', t(s.lang, 'close'));
  }

  private renderGeoSearchBox(): void {
    const slot = this.root.querySelector<HTMLElement>('#exp-geo-search-slot')!;
    const s = store.state;

    if (!this.geoSearchMounted) {
      slot.innerHTML = `
        <div class="geo-search-wrap">
          <div class="geo-search-box">
            <span class="geo-search-icon" aria-hidden="true">📍</span>
            <input
              type="text"
              class="geo-search-input"
              id="exp-geo-input"
              autocomplete="off"
              spellcheck="false"
            />
            <button type="button" class="geo-search-clear hidden" id="exp-geo-clear">×</button>
          </div>
          <div class="geo-search-results hidden" id="exp-geo-results"></div>
        </div>
      `;

      const input = slot.querySelector<HTMLInputElement>('#exp-geo-input')!;
      const clearBtn = slot.querySelector<HTMLButtonElement>('#exp-geo-clear')!;

      input.addEventListener('input', () => {
        this.geoQuery = input.value;
        clearBtn.classList.toggle('hidden', this.geoQuery.length === 0);
        if (this.geoDebounceTimer !== null) window.clearTimeout(this.geoDebounceTimer);
        if (this.geoQuery.trim().length < 3) {
          this.geoDropdownOpen = false;
          this.geoResults = [];
          this.renderGeoDropdown();
          return;
        }
        this.geoDebounceTimer = window.setTimeout(() => {
          this.triggerGeoSearch(this.geoQuery, false);
        }, 300);
      });

      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          if (this.geoDebounceTimer !== null) window.clearTimeout(this.geoDebounceTimer);
          if (this.geoResults.length > 0 && !this.geoSearching) {
            this.selectGeocodedPlace(this.geoResults[0]);
          } else if (this.geoQuery.trim().length >= 3) {
            this.triggerGeoSearch(this.geoQuery, true);
          }
        } else if (ev.key === 'Escape') {
          this.geoDropdownOpen = false;
          this.renderGeoDropdown();
        }
      });

      input.addEventListener('focus', () => {
        if (this.geoResults.length > 0 || this.geoSearching || this.geoError) {
          this.geoDropdownOpen = true;
          this.renderGeoDropdown();
        }
      });

      clearBtn.addEventListener('click', () => {
        this.geoQuery = '';
        this.geoResults = [];
        this.geoError = null;
        this.geoDropdownOpen = false;
        input.value = '';
        clearBtn.classList.add('hidden');
        this.renderGeoDropdown();
        input.focus();
      });

      this.geoSearchMounted = true;
    }

    const input = slot.querySelector<HTMLInputElement>('#exp-geo-input')!;
    const clearBtn = slot.querySelector<HTMLButtonElement>('#exp-geo-clear')!;
    input.placeholder = t(s.lang, 'geo_search_placeholder');
    input.setAttribute('aria-label', t(s.lang, 'geo_search_aria'));
    clearBtn.setAttribute('aria-label', t(s.lang, 'close'));
    clearBtn.classList.toggle('hidden', this.geoQuery.length === 0);
    slot.classList.toggle('hidden', !this.pack);
  }

  private renderGeoDropdown(): void {
    const el = this.root.querySelector<HTMLElement>('#exp-geo-results');
    if (!el) return;
    const s = store.state;
    if (!this.geoDropdownOpen) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');

    if (this.geoSearching) {
      el.innerHTML = `<div class="geo-results-empty"><span class="spinner-xs"></span> ${t(s.lang, 'geo_searching')}</div>`;
      return;
    }
    if (this.geoError) {
      el.innerHTML = `<div class="geo-results-empty">${escapeHtml(this.geoError)}</div>`;
      return;
    }
    if (this.geoResults.length === 0) {
      el.innerHTML = `
        <div class="geo-results-empty">${t(s.lang, 'geo_no_results')}</div>
        <div class="geo-results-foot">${GEOCODER_ATTRIBUTION}</div>
      `;
      return;
    }

    el.innerHTML = `
      ${this.geoResults
        .map(
          (p, i) => `
        <button type="button" class="geo-result-item ${p.inBounds ? '' : 'is-oob'}" data-geo-idx="${i}">
          <div class="geo-result-top">
            <span class="geo-result-name">${escapeHtml(p.name)}</span>
            <span class="geo-cat-badge cat-${p.category}">${fmtPlaceCategory(p.category, s.lang)}</span>
          </div>
          <div class="geo-result-sub">
            ${escapeHtml(p.subtitle || '')}${
              !p.inBounds
                ? ` · ⚠ ${t(s.lang, 'geo_out_of_bounds')} (${fmtLengthKm(p.distanceFromOriginM / 1000, s.units, s.lang, 1)})`
                : ''
            }
          </div>
        </button>
      `,
        )
        .join('')}
      <div class="geo-results-foot">${GEOCODER_ATTRIBUTION}</div>
    `;

    el.querySelectorAll<HTMLButtonElement>('[data-geo-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const place = this.geoResults[Number(btn.dataset.geoIdx)];
        if (place) this.selectGeocodedPlace(place);
      });
    });
  }

  private renderPinViews(): void {
    const slot = this.root.querySelector<HTMLElement>('#exp-pin-card-slot');
    const banner = this.root.querySelector<HTMLElement>('#exp-pin-banner');
    const host = this.root.querySelector<HTMLElement>('#exp-canvas-host');
    if (!slot || !banner) return;

    const s = store.state;
    const fr = s.lang === 'fr';
    const pin = this.activePin;
    const rep = this.pinProximity;

    if (!pin || !rep) {
      slot.innerHTML = '';
      banner.classList.add('hidden');
      banner.innerHTML = '';
      host?.classList.remove('has-pin');
      return;
    }
    host?.classList.add('has-pin');

    const nr = rep.nearestRun;
    const nl = rep.nearestLift;
    const sr = rep.snowlineRelation;

    const accessBadgeHtml = nr
      ? nr.accessTier === 'ski_in_out'
        ? `<span class="geo-access-badge is-ski-in">⛷ ${t(s.lang, 'geo_ski_in_out')}</span>`
        : nr.accessTier === 'walkable'
          ? `<span class="geo-access-badge is-walkable">🥾 ${t(s.lang, 'geo_walkable')}</span>`
          : `<span class="geo-access-badge is-shuttle">🚌 ${t(s.lang, 'geo_shuttle')}</span>`
      : '';

    slot.innerHTML = `
      <div class="geo-orient-card">
        <div class="geo-orient-head">
          <div class="geo-orient-title-wrap">
            <div class="geo-orient-title">
              <span class="geo-pin-dot"></span>
              <span>${escapeHtml(pin.name)}</span>
            </div>
            <div class="geo-orient-sub tabular">
              ${pin.category ? `<span class="geo-cat-badge cat-${pin.category}">${fmtPlaceCategory(pin.category, s.lang)}</span>` : ''}
              <strong>${fmtElevM(pin.groundElevM, s.units, s.lang)}</strong>
              ${accessBadgeHtml}
            </div>
          </div>
          <button type="button" class="btn-ghost btn-xs" id="exp-pin-clear" title="${t(s.lang, 'geo_clear_pin')}" aria-label="${t(s.lang, 'geo_clear_pin')}">×</button>
        </div>

        <div class="geo-prox-list">
          ${
            nr
              ? `
            <button type="button" class="geo-prox-row is-clickable" id="exp-pin-jump-run" title="${fr ? 'Cliquer pour surligner cette piste en 3D' : 'Click to highlight this run in 3D'}">
              <div class="geo-prox-left">
                <span class="geo-prox-kicker">${t(s.lang, 'geo_nearest_run')}</span>
                <span class="geo-prox-name">
                  <span class="diff-dot" style="background:${difficultyDotHex(nr.difficulty)}"></span>
                  <span>${escapeHtml(nr.name ?? nr.refCode ?? (fr ? 'Piste sans nom' : 'Unnamed run'))}</span>
                </span>
              </div>
              <div class="geo-prox-right tabular">
                <strong>${fmtDist2dM(nr.distance2dM, s.units, s.lang)}</strong>
                <small>Δz ${fmtElevSignedM(nr.deltaZM, s.units, s.lang)}</small>
              </div>
            </button>`
              : ''
          }
          ${
            nl
              ? `
            <div class="geo-prox-row">
              <div class="geo-prox-left">
                <span class="geo-prox-kicker">${t(s.lang, 'geo_nearest_lift')}</span>
                <span class="geo-prox-name">
                  <span>🚡 ${escapeHtml(nl.name ?? fmtLiftType(nl.liftType, s.lang))}</span>
                </span>
                <span class="muted" style="font-size:10px">${fmtLiftType(nl.liftType, s.lang)} · ${
                  nl.terminal === 'base' ? (fr ? 'Gare aval' : 'Base terminal') : fr ? 'Gare amont' : 'Top terminal'
                }</span>
              </div>
              <div class="geo-prox-right tabular">
                <strong>${fmtDist2dM(nl.distance2dM, s.units, s.lang)}</strong>
                <small>Δz ${fmtElevSignedM(nl.deltaZM, s.units, s.lang)}</small>
              </div>
            </div>`
              : ''
          }
        </div>

        ${
          sr
            ? `
          <div class="geo-snow-pill ${sr.status === 'above' ? 'is-above' : 'is-below'} tabular">
            <span>${sr.status === 'above' ? '❄' : '🌧'} ${t(s.lang, sr.status === 'above' ? 'geo_above_snowline' : 'geo_below_snowline')} (${fmtElevM(sr.snowlineM, s.units, s.lang)})</span>
            <strong>${fmtElevSignedM(sr.deltaM, s.units, s.lang)}</strong>
          </div>`
            : ''
        }

        <button type="button" class="btn-secondary btn-xs" id="exp-pin-balcony-fpv" style="width:100%;margin-top:6px">
          👁 ${fr ? 'Vue 1ère personne depuis ce lieu' : 'First-person balcony view'}
        </button>

        <div class="geo-orient-foot" title="${t(s.lang, 'geo_disclaimer')}">
          ${t(s.lang, 'geo_disclaimer')}
        </div>
      </div>
    `;

    slot.querySelector('#exp-pin-clear')?.addEventListener('click', () => this.clearPin());
    slot.querySelector('#exp-pin-balcony-fpv')?.addEventListener('click', () => {
      this.enterFpvMode('pin');
    });
    slot.querySelector('#exp-pin-jump-run')?.addEventListener('click', () => {
      if (!nr || !this.pack) return;
      const run = this.pack.vectors.runs.find((r) => r.id === nr.runId);
      if (run) this.selectRun(run);
    });

    // Floating compact pin pill on canvas (especially useful on mobile when drawer is closed)
    banner.classList.remove('hidden');
    banner.innerHTML = `
      <span class="geo-pin-dot"></span>
      <span class="exp-pin-banner-name">${escapeHtml(pin.name)}</span>
      <span class="tabular muted">${fmtElevM(pin.groundElevM, s.units, s.lang)}</span>
      ${accessBadgeHtml}
      <button type="button" class="geo-search-clear" id="exp-pin-banner-clear" aria-label="${t(s.lang, 'geo_clear_pin')}">×</button>
    `;
    banner.querySelector('#exp-pin-banner-clear')?.addEventListener('click', () => this.clearPin());
  }

  private renderLiveWeatherCard(): void {
    const slot = this.root.querySelector<HTMLElement>('#exp-live-wx-slot');
    if (!slot) return;
    const s = store.state;
    const mode = s.climateMode;
    if (mode === 'off') {
      slot.innerHTML = '';
      return;
    }

    if (mode === 'winter_avg') {
      if (this.winterAvgLoading) {
        slot.innerHTML = `
          <div class="live-wx-card is-wavg">
            <div class="live-wx-head" style="margin-bottom:0">
              <span class="live-wx-cond"><span class="spinner-xs"></span> ${t(s.lang, 'wavg_loading')}</span>
            </div>
          </div>
        `;
        return;
      }

      if (this.winterAvgError || !this.winterAvg) {
        slot.innerHTML = `
          <div class="live-wx-card is-error">
            <div class="live-wx-head" style="margin-bottom:0">
              <span class="muted" style="font-size:11.5px">⚠ ${escapeHtml(this.winterAvgError ?? t(s.lang, 'wavg_unavailable'))}</span>
              <button type="button" class="btn-secondary btn-xs" id="exp-wavg-retry">${t(s.lang, 'live_retry')}</button>
            </div>
          </div>
        `;
        slot.querySelector('#exp-wavg-retry')?.addEventListener('click', () => {
          void this.loadWinterAverage(true);
        });
        return;
      }

      const avg = this.winterAvg;
      const surv = this.pack
        ? computeAboveSnowline(this.pack.manifest.metrics.hypsometry_bins, avg.meanRainSnowLineM)
        : null;
      const sp = classifySnowpack(avg.meanSnowDepthCm);
      const snowThresh = fmtSnowThresholdCm(30, s.units, s.lang);
      const sourceLbl =
        avg.source === 'pack_era5' ? t(s.lang, 'wavg_source_era5') : t(s.lang, 'wavg_source_archive');

      const depthPrimaryHtml =
        sp.tier === 'bare'
          ? `<span class="snowpack-bare-badge">${t(s.lang, 'snowpack_bare_ground')} (${fmtSnowCm(0, s.units, s.lang)})</span>`
          : `<strong class="wx-snowpack-depth tabular">${fmtSnowCm(avg.meanSnowDepthCm, s.units, s.lang)}</strong>`;
      const levelPillHtml = sp.labelKey
        ? `<span class="snowpack-level-pill is-${sp.tier}">${t(s.lang, sp.labelKey)}</span>`
        : '';

      slot.innerHTML = `
        <div class="live-wx-card is-wavg">
          <div class="live-wx-head">
            <div class="live-wx-cond">
              <span class="live-wx-icon">❄</span>
              <span>${t(s.lang, 'climate_winter_avg')}</span>
            </div>
            <span class="live-wx-time tabular">${avg.seasonsCount} ${t(s.lang, 'wavg_seasons')}</span>
          </div>

          <div class="live-wx-grid tabular">
            <div class="live-wx-cell" title="${fmtTempC(avg.meanWinterTempGridC, s.units, s.lang)} @ ${fmtElevM(avg.gridElevM, s.units, s.lang)}">
              <span>${t(s.lang, 'wavg_winter_temp')} (${fmtElevM(avg.p50ElevM, s.units, s.lang)})</span>
              <strong>${fmtTempC(avg.meanWinterTempP50C, s.units, s.lang)}</strong>
            </div>
            <div class="live-wx-cell">
              <span>${t(s.lang, 'wavg_season_snowfall')}</span>
              <strong>❄ ${fmtSnowCm(avg.meanSeasonSnowfallCm, s.units, s.lang)}</strong>
            </div>
          </div>

          <div class="wx-subblock wx-lpn-block">
            <div class="wx-subblock-head">
              <span class="wx-subblock-title">❄ ${t(s.lang, 'wavg_lpn_title')}</span>
            </div>
            <div class="wx-lpn-metric tabular">
              <strong class="wx-lpn-alt">❄ ${fmtElevM(avg.meanRainSnowLineM, s.units, s.lang)}</strong>
              ${
                surv
                  ? `<span class="wx-lpn-surv">${fmtPct(surv.survivingSurfacePct, s.lang, 0)} ${t(s.lang, 'lpn_above_surface')}</span>`
                  : ''
              }
            </div>
            <div class="wx-subblock-hint">${t(s.lang, 'wavg_lpn_hint')}</div>
          </div>

          <div class="wx-subblock wx-snowpack-block">
            <div class="wx-subblock-head">
              <span class="wx-subblock-title">🏔 ${t(s.lang, 'wavg_snowpack_title')}</span>
              ${levelPillHtml}
            </div>
            <div class="wx-snowpack-val">
              ${depthPrimaryHtml}
              <span class="wx-grid-elev tabular">${t(s.lang, 'live_at_grid')} ${fmtElevM(avg.gridElevM, s.units, s.lang)}</span>
            </div>
            <div class="snowpack-bar-wrap">
              <div class="snowpack-bar-track">
                <span class="snowpack-bar-fill is-${sp.tier}" style="width:${sp.pct.toFixed(1)}%"></span>
              </div>
              <div class="snowpack-bar-axis tabular">
                <span>0</span>
                ${s.units === 'dual' ? '' : `<span>${fmtSnowCm(100, s.units, s.lang)}</span>`}
                <span>${fmtSnowCm(200, s.units, s.lang)}</span>
              </div>
            </div>
            <div class="wx-snowpack-fresh tabular">
              <span>${snowThresh}</span>
              <span class="wx-snowpack-fresh-pills">
                <span class="live-wx-fresh-pill">${fmtDays(avg.daysSnowDepthGt30cm, s.lang)}</span>
                <span class="live-wx-fresh-pill">❄ ${fmtSnowCm(avg.meanSeasonSnowfallCm, s.units, s.lang)}</span>
              </span>
            </div>
          </div>

          <div class="live-wx-foot">
            <span>${sourceLbl}</span>
          </div>
        </div>
      `;
      return;
    }

    if (this.weatherLoading) {
      slot.innerHTML = `
        <div class="live-wx-card">
          <div class="live-wx-head" style="margin-bottom:0">
            <span class="live-wx-cond"><span class="spinner-xs"></span> ${t(s.lang, 'live_loading')}</span>
          </div>
        </div>
      `;
      return;
    }

    if (this.weatherError || !this.liveWeather) {
      slot.innerHTML = `
        <div class="live-wx-card is-error">
          <div class="live-wx-head" style="margin-bottom:0">
            <span class="muted" style="font-size:11.5px">⚠ ${escapeHtml(this.weatherError ?? t(s.lang, 'live_unavailable'))}</span>
            <button type="button" class="btn-secondary btn-xs" id="exp-wx-retry">${t(s.lang, 'live_retry')}</button>
          </div>
        </div>
      `;
      slot.querySelector('#exp-wx-retry')?.addEventListener('click', () => {
        void this.loadLiveWeather(true);
      });
      return;
    }

    const wx = this.liveWeather;
    const summitM =
      this.pack?.manifest.bounds_m.skiable_max_y_m ??
      s.catalogBySlug.get(this.currentSlug)?.elevation_max_m ??
      wx.p50ElevM;
    const { icon, label } = describeWeather(wx, summitM, s.lang);
    const surv = this.pack
      ? computeAboveSnowline(this.pack.manifest.metrics.hypsometry_bins, wx.rainSnowLineM)
      : null;

    const precipStr =
      wx.snowfallCmH > 0.05
        ? `${fmtNumber(s.units === 'imperial' ? wx.snowfallCmH * INCHES_PER_CM : wx.snowfallCmH, s.lang, 1)} ${s.units === 'imperial' ? 'in/h' : 'cm/h'}`
        : wx.rainMmH > 0.05
          ? `${fmtNumber(wx.rainMmH, s.lang, 1)} mm/h`
          : `${wx.cloudCoverPct}% ${s.lang === 'fr' ? 'nuages' : 'cloud'}`;

    const fresh24Str = formatFreshSnow(wx.freshSnow24hCm, s.units, s.lang);
    const fresh72Str = formatFreshSnow(wx.freshSnow72hCm, s.units, s.lang);
    const sp = classifySnowpack(wx.snowDepthCm);
    const solar = describeSolarPhase(wx, s.lang);

    const depthPrimaryHtml =
      sp.tier === 'bare'
        ? `<span class="snowpack-bare-badge">${t(s.lang, 'snowpack_bare_ground')} (${fmtSnowCm(0, s.units, s.lang)})</span>`
        : sp.tier === 'unknown'
          ? `<strong class="wx-snowpack-depth muted">—</strong>`
          : `<strong class="wx-snowpack-depth tabular">${fmtSnowCm(wx.snowDepthCm, s.units, s.lang)}</strong>`;

    const levelPillHtml = sp.labelKey
      ? `<span class="snowpack-level-pill is-${sp.tier}">${t(s.lang, sp.labelKey)}</span>`
      : '';

    slot.innerHTML = `
      <div class="live-wx-card ${wx.mode === 'historical' ? 'is-hist' : ''}">
        <div class="live-wx-head">
          <div class="live-wx-cond">
            <span class="live-wx-icon">${icon}</span>
            <span>${label}</span>
          </div>
          <div class="live-wx-head-right">
            <span class="solar-phase-badge is-${solar.phase}">${solar.icon} ${solar.label}</span>
            <span class="live-wx-time tabular">${formatWeatherTimestamp(wx, s.lang)}</span>
          </div>
        </div>

        <div class="live-wx-grid tabular">
          <div class="live-wx-cell" title="${s.lang === 'fr' ? 'Température brute maille' : 'Raw grid temperature'}: ${fmtTempC(wx.tempGridC, s.units, s.lang)} @ ${fmtElevM(wx.gridElevM, s.units, s.lang)}">
            <span>${t(s.lang, 'live_temp_p50')} (${fmtElevM(wx.p50ElevM, s.units, s.lang)})</span>
            <strong>${fmtTempC(wx.tempP50C, s.units, s.lang)}</strong>
          </div>
          <div class="live-wx-cell">
            <span>${t(s.lang, 'live_wind')}</span>
            <strong>💨 ${fmtWindKmh(wx.windSpeedKmh, s.units, s.lang)}</strong>
          </div>
          <div class="live-wx-cell is-full-row">
            <span>${t(s.lang, 'live_precip')}</span>
            <strong>${precipStr}</strong>
          </div>
        </div>

        <div class="wx-subblock wx-lpn-block" title="0°C: ${fmtElevM(wx.freezingLevelM, s.units, s.lang)} (${wx.freezingLevelSource})">
          <div class="wx-subblock-head">
            <span class="wx-subblock-title">🌧/❄ ${t(s.lang, 'lpn_block_title')}</span>
          </div>
          <div class="wx-lpn-metric tabular">
            <strong class="wx-lpn-alt">❄ ${fmtElevM(wx.rainSnowLineM, s.units, s.lang)}</strong>
            ${
              surv
                ? `<span class="wx-lpn-surv">${fmtPct(surv.survivingSurfacePct, s.lang, 0)} ${t(s.lang, 'lpn_above_surface')}</span>`
                : ''
            }
          </div>
          <div class="wx-subblock-hint">${t(s.lang, 'lpn_micro_caption_explore')}</div>
        </div>

        <div class="wx-subblock wx-snowpack-block">
          <div class="wx-subblock-head">
            <span class="wx-subblock-title">🏔 ${t(s.lang, 'snowpack_block_title')}</span>
            ${levelPillHtml}
          </div>
          <div class="wx-snowpack-val">
            ${depthPrimaryHtml}
            <span class="wx-grid-elev tabular">${t(s.lang, 'live_at_grid')} ${fmtElevM(wx.gridElevM, s.units, s.lang)}</span>
          </div>
          <div class="snowpack-bar-wrap">
            <div class="snowpack-bar-track">
              <span class="snowpack-bar-fill is-${sp.tier}" style="width:${sp.pct.toFixed(1)}%"></span>
            </div>
            <div class="snowpack-bar-axis tabular">
              <span>0</span>
              ${s.units === 'dual' ? '' : `<span>${fmtSnowCm(100, s.units, s.lang)}</span>`}
              <span>${fmtSnowCm(200, s.units, s.lang)}</span>
            </div>
          </div>
          <div class="wx-snowpack-fresh tabular">
            <span>${t(s.lang, 'live_fresh_snow')}</span>
            <span class="wx-snowpack-fresh-pills">
              <span class="live-wx-fresh-pill" title="${t(s.lang, 'live_fresh_snow')} 24h">${fresh24Str} / 24h</span>
              <span class="live-wx-fresh-pill" title="${t(s.lang, 'live_fresh_snow')} 72h">${fresh72Str} / 72h</span>
            </span>
          </div>
        </div>

        <div class="live-wx-foot">
          <span>${t(s.lang, 'live_attribution')}</span>
        </div>
      </div>
    `;
  }

  private renderInspectorTabs(): void {
    const host = this.root.querySelector<HTMLElement>('#exp-inspector-tabs-slot')!;
    const s = store.state;
    const fr = s.lang === 'fr';
    const light = s.theme === 'topo_light';

    if (!this.pack) {
      const entry = s.catalogBySlug.get(s.exploreSlug);
      if (this.loadErrorSlug && entry) {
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
        this.renderInspectorTabs();
      };
    });

    const body = host.querySelector<HTMLElement>('#exp-ibody')!;

    if (this.inspectorTab === 'summary') {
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
        <input class="inline-search" style="width:100%;margin-bottom:6px" id="exp-run-q" value="${escapeHtml(this.runFilter)}" placeholder="${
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
              <strong>${escapeHtml(r.name ?? r.ref_code ?? (fr ? 'Piste' : 'Run'))}</strong>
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

      body.querySelectorAll<HTMLElement>('.hypso-row').forEach((row) => {
        row.addEventListener('mouseenter', () => {
          this.diorama?.setHypsometryHighlight(
            Number(row.dataset.bmin),
            Number(row.dataset.bmax),
          );
          this.markDirty();
        });
        row.addEventListener('mouseleave', () => {
          this.diorama?.setHypsometryHighlight(null, null);
          this.markDirty();
        });
      });
    }
  }

  dispose(): void {
    this.exitFpvMode(false);
    this.unregisterPerfTelemetryHook();
    if (store.getShareProvider() === this.shareProvider) {
      store.registerShareProvider(null);
    }
    cancelAnimationFrame(this.rafId);
    this.unsub?.();
    this.clearHoverAltimeter();
    this.clearSummitTag();
    this.buildingsAbort?.abort();
    this.weatherAbort?.abort();
    this.winterAvgAbort?.abort();
    this.geoAbort?.abort();
    if (this.geoDebounceTimer !== null) window.clearTimeout(this.geoDebounceTimer);
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('keydown', this.onKeyBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('pointerup', this.onWindowPointerUpBound);
    window.removeEventListener('blur', this.onWindowBlurBound);
    document.removeEventListener('click', this.onDocClickBound);
    this.clearSelectedRunVisual();
    if (this.diorama) {
      this.scene.remove(this.diorama.root);
      this.diorama.dispose();
    }
    if (this.skyDome) {
      this.scene.remove(this.skyDome.mesh);
      this.skyDome.dispose();
      this.skyDome = null;
    }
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

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function fmtPlaceCategory(cat: GeocodedPlaceCategory, lang: Lang): string {
  switch (cat) {
    case 'hotel':
      return t(lang, 'geo_cat_hotel');
    case 'chalet':
      return t(lang, 'geo_cat_chalet');
    case 'residence':
      return t(lang, 'geo_cat_residence');
    case 'street':
      return t(lang, 'geo_cat_street');
    default:
      return t(lang, 'geo_cat_poi');
  }
}

function difficultyDotHex(diff: DifficultyTier): string {
  switch (diff) {
    case 't1_beginner':
      return '#22c55e';
    case 't2_easy':
      return '#3b82f6';
    case 't3_intermediate':
      return '#ef4444';
    case 't4_advanced':
    case 't5_expert':
      return '#0f172a';
    case 't6_extreme':
      return '#eab308';
    default:
      return '#94a3b8';
  }
}

function fmtDist2dM(m: number, units: UnitSystem, lang: Lang): string {
  const ft = m * FEET_PER_METER;
  if (units === 'imperial') return `${fmtNumber(Math.round(ft), lang, 0)} ft`;
  if (units === 'dual') {
    return `${fmtNumber(Math.round(m), lang, 0)} m · ${fmtNumber(Math.round(ft), lang, 0)} ft`;
  }
  if (m >= 1000) return `${fmtNumber(m / 1000, lang, 2)} km`;
  return `${fmtNumber(Math.round(m), lang, 0)} m`;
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

function describeWeather(
  wx: LiveWeatherSnapshot,
  summitElevM: number,
  lang: Lang,
): { icon: string; label: string } {
  switch (wx.condition) {
    case 'clear':
      return {
        icon: wx.mode === 'live' && wx.isTwilight ? '🌅' : wx.isDay ? '☀️' : '🌙',
        label: t(lang, 'wx_clear'),
      };
    case 'partly_cloudy':
      return { icon: wx.isDay ? '⛅' : '☁️', label: t(lang, 'wx_partly_cloudy') };
    case 'cloudy':
      return { icon: '☁️', label: t(lang, 'wx_cloudy') };
    case 'fog':
      return { icon: '🌫️', label: t(lang, 'wx_fog') };
    case 'rain':
      if (summitElevM > wx.rainSnowLineM) {
        return { icon: '🌨️', label: t(lang, 'wx_mountain_snow') };
      }
      return { icon: '🌧️', label: t(lang, 'wx_rain') };
    case 'snow':
      return { icon: '❄️', label: t(lang, 'wx_snow') };
    case 'heavy_snow':
      return { icon: '🌨️', label: t(lang, 'wx_heavy_snow') };
    case 'storm':
      return { icon: '⛈️', label: t(lang, 'wx_storm') };
  }
}

function formatWeatherTimestamp(wx: LiveWeatherSnapshot, lang: Lang): string {
  if (wx.mode === 'live') {
    const timePart = wx.observedAtIso.includes('T')
      ? wx.observedAtIso.split('T')[1].slice(0, 5)
      : '';
    return timePart ? `${t(lang, 'live_now')} · ${timePart}` : t(lang, 'live_now');
  }
  if (wx.dateIso) {
    const [y, m, d] = wx.dateIso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(dt);
  }
  return t(lang, 'live_now');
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
