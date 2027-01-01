import { describe, expect, it } from 'vitest';
import {
  detectDefaultHardwareTier,
  FramePerfGovernor,
  resolveQualityProfile,
} from './perfGovernor';

function mockWebGLContext(unmaskedRenderer: string | null, rawRenderer = ''): WebGL2RenderingContext {
  const UNMASKED_RENDERER_WEBGL = 0x9246;
  const RENDERER = 0x1f01;
  return {
    RENDERER,
    getExtension(name: string) {
      if (name === 'WEBGL_debug_renderer_info' && unmaskedRenderer !== null) {
        return { UNMASKED_RENDERER_WEBGL };
      }
      return null;
    },
    getParameter(param: number) {
      if (param === UNMASKED_RENDERER_WEBGL) return unmaskedRenderer;
      if (param === RENDERER) return rawRenderer;
      return null;
    },
  } as unknown as WebGL2RenderingContext;
}

describe('perfGovernor (`REQ-PERF-01`, `REQ-PERF-03`)', () => {
  it('detectDefaultHardwareTier classifies discrete GPUs, iGPUs, software renderers, and null safely', () => {
    expect(
      detectDefaultHardwareTier(mockWebGLContext('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)')),
    ).toBe('high');
    expect(
      detectDefaultHardwareTier(mockWebGLContext('AMD Radeon RX 7800 XT')),
    ).toBe('high');
    expect(
      detectDefaultHardwareTier(mockWebGLContext('Apple M3 Pro')),
    ).toBe('high');
    expect(
      detectDefaultHardwareTier(mockWebGLContext('Google SwiftShader')),
    ).toBe('eco');
    expect(
      detectDefaultHardwareTier(mockWebGLContext('llvmpipe (LLVM 15.0.7, 256 bits)')),
    ).toBe('eco');
    expect(
      detectDefaultHardwareTier(mockWebGLContext('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics)')),
    ).toBe('balanced');
    expect(detectDefaultHardwareTier(null)).toBe('balanced');
  });

  it('resolveQualityProfile enforces auto caps for mobile and high diorama counts while honoring explicit overrides', () => {
    // High GPU on solo desktop -> high
    const soloHigh = resolveQualityProfile('auto', 'high', 1, false);
    expect(soloHigh.tier).toBe('high');
    expect(soloHigh.qualityInt).toBe(2);
    expect(soloHigh.bsplineMode).toBe(2);
    expect(soloHigh.shadowSteps).toBe(10);
    expect(soloHigh.octaveBands).toBe(5);
    expect(soloHigh.maxDpr).toBe(2.0);

    // High GPU with 5 dioramas -> capped to balanced (and >4 dioramas disables shadows in balanced)
    const fiveHigh = resolveQualityProfile('auto', 'high', 5, false);
    expect(fiveHigh.tier).toBe('balanced');
    expect(fiveHigh.shadowSteps).toBe(0);

    // High GPU with 12 dioramas -> capped to eco
    const twelveHigh = resolveQualityProfile('auto', 'high', 12, false);
    expect(twelveHigh.tier).toBe('eco');
    expect(twelveHigh.qualityInt).toBe(0);
    expect(twelveHigh.maxTreesCompare).toBe(0);

    // Mobile viewport -> eco with 1.25 DPR
    const mobileAuto = resolveQualityProfile('auto', 'high', 1, true);
    expect(mobileAuto.tier).toBe('eco');
    expect(mobileAuto.maxDpr).toBe(1.25);

    // Explicit user preference overrides auto heuristics
    const forcedHigh = resolveQualityProfile('high', 'eco', 12, true);
    expect(forcedHigh.tier).toBe('high');
    expect(forcedHigh.shadowSteps).toBe(10);
    expect(forcedHigh.maxTreesCompare).toBe(0); // > 4 dioramas still caps trees in Compare
  });

  it('FramePerfGovernor computes exact 45-frame sliding stats, idle skips, and renderer telemetry', () => {
    let now = 1000;
    const gov = new FramePerfGovernor({
      pref: 'balanced',
      hardwareTier: 'balanced',
      dioramaCount: 2,
      isMobileViewport: false,
      warmupSkipFrames: 0,
      nowFn: () => now,
    });

    gov.setReliefBakeMs(3.45);
    gov.recordIdleSkip();
    gov.recordIdleSkip();

    // 40 frames at 10 ms + 5 frames at 20 ms -> avg = 500/45 = 11.11 ms, p95 = 20 ms, max = 20 ms
    for (let i = 0; i < 40; i++) {
      now += 10;
      gov.recordFrame(10, {
        render: { calls: 12, triangles: 262_144 },
        memory: { textures: 6, geometries: 14 },
      });
    }
    for (let i = 0; i < 5; i++) {
      now += 20;
      gov.recordFrame(20, {
        render: { calls: 12, triangles: 262_144 },
        memory: { textures: 6, geometries: 14 },
      });
    }

    const snap = gov.getSnapshot();
    expect(snap.tier).toBe('balanced');
    expect(snap.pref).toBe('balanced');
    expect(snap.avgFrameMs).toBeCloseTo(11.11, 2);
    expect(snap.p95FrameMs).toBe(20);
    expect(snap.maxFrameMs).toBe(20);
    expect(snap.overBudgetPct).toBeCloseTo((5 / 45) * 100, 1);
    expect(snap.fps).toBeCloseTo(90, 0);
    expect(snap.drawCalls).toBe(12);
    expect(snap.triangles).toBe(262_144);
    expect(snap.textures).toBe(6);
    expect(snap.geometries).toBe(14);
    expect(snap.activeRenderFrames).toBe(45);
    expect(snap.idleSkippedFrames).toBe(2);
    expect(snap.reliefBakeMs).toBe(3.45);
  });

  it('auto-downgrades high -> balanced -> eco on sustained > 24 ms frames with strict 10 s hysteresis and zero oscillation', () => {
    let now = 0;
    const gov = new FramePerfGovernor({
      pref: 'auto',
      hardwareTier: 'high',
      dioramaCount: 1,
      isMobileViewport: false,
      warmupSkipFrames: 0,
      nowFn: () => now,
    });

    expect(gov.getProfile().tier).toBe('high');

    // First 44 slow frames must NOT trigger downgrade yet
    for (let i = 0; i < 44; i++) {
      now += 30;
      expect(gov.recordFrame(30)).toBe(false);
    }
    expect(gov.getProfile().tier).toBe('high');

    // Frame 45 completes full window (avg 30 > 24 ms) -> downgrades high -> balanced
    now += 30;
    expect(gov.recordFrame(30)).toBe(true);
    expect(gov.getProfile().tier).toBe('balanced');
    // Telemetry stays intact right after downgrade
    expect(gov.getSnapshot().avgFrameMs).toBe(30);

    // Next 45 slow frames within < 10 s hysteresis window (45 * 30 ms = 1350 ms < 10_000 ms) -> MUST NOT downgrade again
    for (let i = 0; i < 45; i++) {
      now += 30;
      expect(gov.recordFrame(30)).toBe(false);
    }
    expect(gov.getProfile().tier).toBe('balanced');

    // Advance past 10 s hysteresis and record another slow frame -> downgrades balanced -> eco
    now += 10_500;
    expect(gov.recordFrame(30)).toBe(true);
    expect(gov.getProfile().tier).toBe('eco');

    // Fast frames afterwards must NEVER oscillate back up automatically
    for (let i = 0; i < 90; i++) {
      now += 500;
      expect(gov.recordFrame(8)).toBe(false);
    }
    expect(gov.getProfile().tier).toBe('eco');

    // Calling setConfig with identical params preserves downgraded state
    gov.setConfig('auto', 'high', 1, false);
    expect(gov.getProfile().tier).toBe('eco');
  });

  it('never auto-downgrades when user explicitly selects high or balanced', () => {
    let now = 0;
    const gov = new FramePerfGovernor({
      pref: 'high',
      hardwareTier: 'high',
      dioramaCount: 1,
      isMobileViewport: false,
      nowFn: () => now,
    });

    for (let i = 0; i < 120; i++) {
      now += 400;
      expect(gov.recordFrame(45)).toBe(false);
    }
    expect(gov.getProfile().tier).toBe('high');
  });

  it('skips the first 2 post-reset shader-compile warmup frames while keeping rendererInfo telemetry live', () => {
    let now = 0;
    const gov = new FramePerfGovernor({
      pref: 'auto',
      hardwareTier: 'high',
      dioramaCount: 1,
      isMobileViewport: false,
      nowFn: () => now,
    });

    // Two cold shader-compile spikes (180 ms, 125 ms) must NOT pollute avgFrameMs/fps,
    // while drawCalls & triangles still update immediately for readiness probes!
    gov.recordFrame(180, {
      render: { calls: 11, triangles: 275_000 },
      memory: { textures: 2, geometries: 11 },
    });
    gov.recordFrame(125, {
      render: { calls: 13, triangles: 277_352 },
      memory: { textures: 2, geometries: 13 },
    });

    let snap = gov.getSnapshot();
    expect(snap.activeRenderFrames).toBe(0);
    expect(snap.avgFrameMs).toBe(0);
    expect(snap.fps).toBe(0);
    expect(snap.drawCalls).toBe(13);
    expect(snap.triangles).toBe(277_352);

    // 3rd frame enters steady-state window cleanly
    gov.recordFrame(16.0);
    snap = gov.getSnapshot();
    expect(snap.activeRenderFrames).toBe(1);
    expect(snap.avgFrameMs).toBe(16);
    expect(snap.fps).toBe(62.5);

    // Calling resetWindow() (or changing diorama count) re-arms the 2-frame compile skip
    gov.resetWindow();
    gov.recordFrame(210);
    gov.recordFrame(140);
    expect(gov.getSnapshot().avgFrameMs).toBe(0);
    gov.recordFrame(15.0);
    expect(gov.getSnapshot().avgFrameMs).toBe(15);
  });
});
