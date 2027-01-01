// Adaptive Quality Tier Resolution, Hardware Detection & Sliding-Window Frame Perf Governor
// (`REQ-PERF-01`, `REQ-PERF-03` in `specs/10-alpine-rendering-v2-and-perf.md`).

export type QualityTierPref = 'auto' | 'eco' | 'balanced' | 'high';
export type EffectiveQualityTier = 'eco' | 'balanced' | 'high';

export interface QualityProfile {
  tier: EffectiveQualityTier;
  qualityInt: 0 | 1 | 2;
  maxDpr: number;
  bsplineMode: 0 | 1 | 2;
  shadowSteps: 0 | 6 | 10;
  octaveBands: 3 | 4 | 5;
  maxTreesExplore: number;
  maxTreesCompare: number;
  maxSnowParticles: number;
  maxRainParticles: number;
  enableSkyClouds: boolean;
}

export interface PerfTelemetrySnapshot {
  tier: EffectiveQualityTier;
  pref: QualityTierPref;
  avgFrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
  overBudgetPct: number;
  fps: number;
  drawCalls: number;
  triangles: number;
  textures: number;
  geometries: number;
  activeRenderFrames: number;
  idleSkippedFrames: number;
  reliefBakeMs: number;
}

export interface RendererPerfInfo {
  render?: {
    calls?: number;
    triangles?: number;
  };
  memory?: {
    textures?: number;
    geometries?: number;
  };
  drawCalls?: number;
  triangles?: number;
  textures?: number;
  geometries?: number;
}

export interface FramePerfGovernorOptions {
  pref?: QualityTierPref;
  hardwareTier?: EffectiveQualityTier;
  dioramaCount?: number;
  isMobileViewport?: boolean;
  /** Number of initial post-reset shader-compile frames skipped from timing stats (default `2`). */
  warmupSkipFrames?: number;
  nowFn?: () => number;
}

const SLIDING_WINDOW_SIZE = 45;
const DEFAULT_WARMUP_SKIP_FRAMES = 2;
const DOWNGRADE_AVG_MS = 24.0;
const DOWNGRADE_HYSTERESIS_MS = 10_000;
const FRAME_BUDGET_MS = 16.67;

const TIER_ORDER: readonly EffectiveQualityTier[] = ['eco', 'balanced', 'high'];

const ECO_RENDERER_PATTERNS: readonly RegExp[] = [
  /swiftshader/i,
  /llvmpipe/i,
  /softpipe/i,
  /software/i,
  /microsoft basic render/i,
  /mali-4/i,
  /mali-t[67]/i,
  /adreno.*?\b[345]\d\d\b/i,
  /powervr/i,
  /intel.*hd graphics\s*[345]\d\d\d/i,
  /\bgma\b/i,
];

const HIGH_RENDERER_PATTERNS: readonly RegExp[] = [
  /\bnvidia\b/i,
  /\bgeforce\b/i,
  /\brtx\b/i,
  /\bgtx\b/i,
  /\bquadro\b/i,
  /\btitan\b/i,
  /radeon\s*(\(tm\)\s*)?(rx|pro|vii|vega\s*(56|64))/i,
  /\brx\s*[56789]\d{2,3}\b/i,
  /intel.*arc\s*[ab]\d/i,
  /apple\s*m[12]\s*(pro|max|ultra)/i,
  /apple\s*m[3456]/i,
];

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function tierToIndex(tier: EffectiveQualityTier): number {
  if (tier === 'eco') return 0;
  if (tier === 'balanced') return 1;
  return 2;
}

function buildQualityProfile(
  tier: EffectiveQualityTier,
  dioramaCount: number,
  isMobileViewport: boolean,
): QualityProfile {
  const count = Math.max(1, Math.floor(dioramaCount));
  if (tier === 'eco') {
    return {
      tier: 'eco',
      qualityInt: 0,
      maxDpr: isMobileViewport ? 1.25 : 1.0,
      bsplineMode: 0,
      shadowSteps: 0,
      octaveBands: 3,
      maxTreesExplore: 0,
      maxTreesCompare: 0,
      maxSnowParticles: 400,
      maxRainParticles: 200,
      enableSkyClouds: false,
    };
  }
  if (tier === 'high') {
    return {
      tier: 'high',
      qualityInt: 2,
      maxDpr: 2.0,
      bsplineMode: 2,
      shadowSteps: 10,
      octaveBands: 5,
      maxTreesExplore: 8000,
      maxTreesCompare: count <= 4 ? 2500 : 0,
      maxSnowParticles: 1600,
      maxRainParticles: 700,
      enableSkyClouds: true,
    };
  }
  return {
    tier: 'balanced',
    qualityInt: 1,
    maxDpr: 1.5,
    bsplineMode: 1,
    shadowSteps: count > 4 ? 0 : 6,
    octaveBands: 4,
    maxTreesExplore: 3500,
    maxTreesCompare: count <= 2 ? 1500 : 0,
    maxSnowParticles: 1000,
    maxRainParticles: 450,
    enableSkyClouds: true,
  };
}

/**
 * Best-effort hardware capability detection from WebGL renderer string and CPU core count.
 * Never throws if WebGL debug extensions are blocked or `gl` is omitted.
 */
export function detectDefaultHardwareTier(
  gl?: WebGLRenderingContext | WebGL2RenderingContext | null,
): EffectiveQualityTier {
  let rendererName = '';
  if (gl) {
    try {
      const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugExt) {
        const unmasked = gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL);
        if (typeof unmasked === 'string' && unmasked.trim().length > 0) {
          rendererName = unmasked.trim();
        }
      }
      if (!rendererName) {
        const raw = gl.getParameter(gl.RENDERER);
        if (typeof raw === 'string' && raw.trim().length > 0) {
          rendererName = raw.trim();
        }
      }
    } catch {
      rendererName = '';
    }
  }

  if (rendererName) {
    for (const pat of ECO_RENDERER_PATTERNS) {
      if (pat.test(rendererName)) return 'eco';
    }
    for (const pat of HIGH_RENDERER_PATTERNS) {
      if (pat.test(rendererName)) return 'high';
    }
    return 'balanced';
  }

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number' &&
    navigator.hardwareConcurrency > 0 &&
    navigator.hardwareConcurrency <= 2
  ) {
    return 'eco';
  }

  return 'balanced';
}

/**
 * Resolves the active `QualityProfile` from user preference, detected hardware tier,
 * active diorama count, and viewport form factor (`REQ-PERF-01`).
 */
export function resolveQualityProfile(
  pref: QualityTierPref,
  hardwareTier: EffectiveQualityTier,
  dioramaCount: number,
  isMobileViewport: boolean,
): QualityProfile {
  const count = Math.max(1, Math.floor(dioramaCount));
  let effectiveTier: EffectiveQualityTier;

  if (pref === 'eco' || pref === 'balanced' || pref === 'high') {
    effectiveTier = pref;
  } else {
    effectiveTier = hardwareTier;
    if (isMobileViewport || count > 6) {
      effectiveTier = 'eco';
    } else if (count > 4 && effectiveTier === 'high') {
      effectiveTier = 'balanced';
    }
  }

  return buildQualityProfile(effectiveTier, count, isMobileViewport);
}

/**
 * Sliding-window frame performance governor & telemetry aggregator (`REQ-PERF-01`, `REQ-PERF-03`).
 * Tracks a 45-frame active render ring buffer and performs hysteresis-guarded (10 s)
 * auto-downgrades (`high -> balanced -> eco`, never oscillating) when `pref === 'auto'`
 * and `avgFrameMs > 24 ms`.
 */
export class FramePerfGovernor {
  private pref: QualityTierPref;
  private hardwareTier: EffectiveQualityTier;
  private dioramaCount: number;
  private isMobileViewport: boolean;
  private readonly nowFn: () => number;
  private readonly warmupSkipFrames: number;

  private autoDowngradeSteps = 0;
  private lastDowngradeAtMs = -Infinity;
  private framesSinceLastDowngrade = 0;
  private warmupFramesRemaining = 0;
  private profile: QualityProfile;

  private readonly frameWindow = new Float64Array(SLIDING_WINDOW_SIZE);
  private readonly sortScratch = new Float64Array(SLIDING_WINDOW_SIZE);
  private windowCount = 0;
  private windowCursor = 0;

  private activeRenderFrames = 0;
  private idleSkippedFrames = 0;
  private reliefBakeMs = 0;

  private drawCalls = 0;
  private triangles = 0;
  private textures = 0;
  private geometries = 0;

  constructor(opts: FramePerfGovernorOptions = {}) {
    this.pref = opts.pref ?? 'auto';
    this.hardwareTier = opts.hardwareTier ?? 'balanced';
    this.dioramaCount = Math.max(1, Math.floor(opts.dioramaCount ?? 1));
    this.isMobileViewport = opts.isMobileViewport ?? false;
    this.warmupSkipFrames = Math.max(
      0,
      Math.floor(opts.warmupSkipFrames ?? DEFAULT_WARMUP_SKIP_FRAMES),
    );
    this.warmupFramesRemaining = this.warmupSkipFrames;
    this.nowFn = opts.nowFn ?? (() => performance.now());
    this.profile = this.computeEffectiveProfile();
  }

  private computeEffectiveProfile(): QualityProfile {
    const base = resolveQualityProfile(
      this.pref,
      this.hardwareTier,
      this.dioramaCount,
      this.isMobileViewport,
    );
    if (this.pref !== 'auto' || this.autoDowngradeSteps <= 0) {
      return base;
    }
    const baseIdx = tierToIndex(base.tier);
    const downgradedIdx = Math.max(0, baseIdx - this.autoDowngradeSteps);
    return buildQualityProfile(
      TIER_ORDER[downgradedIdx],
      this.dioramaCount,
      this.isMobileViewport,
    );
  }

  resetWindow(): void {
    this.windowCount = 0;
    this.windowCursor = 0;
    this.framesSinceLastDowngrade = 0;
    this.warmupFramesRemaining = this.warmupSkipFrames;
  }

  setConfig(
    pref: QualityTierPref,
    hardwareTier: EffectiveQualityTier,
    dioramaCount: number,
    isMobileViewport: boolean,
  ): QualityProfile {
    const normalizedCount = Math.max(1, Math.floor(dioramaCount));
    if (
      pref === this.pref &&
      hardwareTier === this.hardwareTier &&
      normalizedCount === this.dioramaCount &&
      isMobileViewport === this.isMobileViewport
    ) {
      return this.profile;
    }

    const prefChanged = pref !== this.pref;
    const countDecreased = normalizedCount < this.dioramaCount;
    const countChanged = normalizedCount !== this.dioramaCount;

    this.pref = pref;
    this.hardwareTier = hardwareTier;
    this.dioramaCount = normalizedCount;
    this.isMobileViewport = isMobileViewport;

    if (prefChanged || countDecreased) {
      this.autoDowngradeSteps = 0;
      this.lastDowngradeAtMs = -Infinity;
      this.resetWindow();
    } else if (countChanged) {
      this.resetWindow();
    }

    this.profile = this.computeEffectiveProfile();
    return this.profile;
  }

  /**
   * Records a single active rendered frame duration in ms and optional Three.js `renderer.info`.
   * Returns `true` if `pref === 'auto'` triggered a quality tier downgrade on this frame.
   */
  recordFrame(frameMs: number, rendererInfo?: RendererPerfInfo | null): boolean {
    if (rendererInfo) {
      const calls = rendererInfo.render?.calls ?? rendererInfo.drawCalls;
      const tris = rendererInfo.render?.triangles ?? rendererInfo.triangles;
      const tex = rendererInfo.memory?.textures ?? rendererInfo.textures;
      const geo = rendererInfo.memory?.geometries ?? rendererInfo.geometries;
      if (typeof calls === 'number' && Number.isFinite(calls)) this.drawCalls = calls;
      if (typeof tris === 'number' && Number.isFinite(tris)) this.triangles = tris;
      if (typeof tex === 'number' && Number.isFinite(tex)) this.textures = tex;
      if (typeof geo === 'number' && Number.isFinite(geo)) this.geometries = geo;
    }

    if (!Number.isFinite(frameMs) || frameMs < 0) {
      return false;
    }

    // Skip the first `warmupSkipFrames` (default 2) post-reset shader-compile frames from timing
    // stats while still capturing accurate renderer geometry/draw telemetry (`#177` polish).
    if (this.warmupFramesRemaining > 0) {
      this.warmupFramesRemaining -= 1;
      return false;
    }

    this.activeRenderFrames += 1;
    this.framesSinceLastDowngrade += 1;

    this.frameWindow[this.windowCursor] = frameMs;
    this.windowCursor = (this.windowCursor + 1) % SLIDING_WINDOW_SIZE;
    if (this.windowCount < SLIDING_WINDOW_SIZE) {
      this.windowCount += 1;
    }

    if (
      this.pref !== 'auto' ||
      this.windowCount < SLIDING_WINDOW_SIZE ||
      this.framesSinceLastDowngrade < SLIDING_WINDOW_SIZE ||
      this.profile.tier === 'eco'
    ) {
      return false;
    }

    let sum = 0;
    for (let i = 0; i < SLIDING_WINDOW_SIZE; i++) {
      sum += this.frameWindow[i];
    }
    const avgMs = sum / SLIDING_WINDOW_SIZE;
    if (avgMs <= DOWNGRADE_AVG_MS) {
      return false;
    }

    const now = this.nowFn();
    if (now - this.lastDowngradeAtMs < DOWNGRADE_HYSTERESIS_MS) {
      return false;
    }

    this.autoDowngradeSteps += 1;
    this.lastDowngradeAtMs = now;
    this.framesSinceLastDowngrade = 0;
    const prevTier = this.profile.tier;
    this.profile = this.computeEffectiveProfile();
    return this.profile.tier !== prevTier;
  }

  recordIdleSkip(): void {
    this.idleSkippedFrames += 1;
  }

  setReliefBakeMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) {
      this.reliefBakeMs = ms;
    }
  }

  getProfile(): QualityProfile {
    return this.profile;
  }

  getSnapshot(): PerfTelemetrySnapshot {
    const n = this.windowCount;
    let avgFrameMs = 0;
    let p95FrameMs = 0;
    let maxFrameMs = 0;
    let overBudgetPct = 0;
    let fps = 0;

    if (n > 0) {
      let sum = 0;
      let over = 0;
      for (let i = 0; i < n; i++) {
        const v = this.frameWindow[i];
        this.sortScratch[i] = v;
        sum += v;
        if (v > maxFrameMs) maxFrameMs = v;
        if (v > FRAME_BUDGET_MS) over += 1;
      }
      const view = this.sortScratch.subarray(0, n);
      view.sort();
      const p95Idx = Math.min(n - 1, Math.max(0, Math.ceil(n * 0.95) - 1));
      avgFrameMs = sum / n;
      p95FrameMs = view[p95Idx];
      overBudgetPct = (over / n) * 100.0;
      fps = avgFrameMs > 1e-3 ? 1000.0 / avgFrameMs : 0;
    }

    return {
      tier: this.profile.tier,
      pref: this.pref,
      avgFrameMs: round2(avgFrameMs),
      p95FrameMs: round2(p95FrameMs),
      maxFrameMs: round2(maxFrameMs),
      overBudgetPct: round2(overBudgetPct),
      fps: round2(fps),
      drawCalls: this.drawCalls,
      triangles: this.triangles,
      textures: this.textures,
      geometries: this.geometries,
      activeRenderFrames: this.activeRenderFrames,
      idleSkippedFrames: this.idleSkippedFrames,
      reliefBakeMs: round2(this.reliefBakeMs),
    };
  }
}
