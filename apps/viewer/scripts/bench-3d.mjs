#!/usr/bin/env node
// Repeatable Headless Playwright 3D Performance Benchmark Harness (`REQ-PERF-03`).
// Measures Phase 1+ standard scenes (`S1_compare4_overview`, `S2_compare12_grid`, `S3_explore_closeup`)
// reading `window.__snowlinePerf` over active orbital motion + idle dwell (render-on-demand check).
//
// Usage:
//   node apps/viewer/scripts/bench-3d.mjs
//   node apps/viewer/scripts/bench-3d.mjs --url http://127.0.0.1:4173 --quality balanced --out bench.json
//   node apps/viewer/scripts/bench-3d.mjs --scenes S1_compare4_overview,S3_explore_closeup --frames 120

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_BASE_URL = 'https://snowline.etiennelescot.workers.dev';

const SCENES = [
  {
    id: 'S1_compare4_overview',
    label: 'Compare 4 Giants (Winter Avg + Buildings)',
    path:
      '/compare-3d?domains=les-trois-vallees-fr,zermatt-breuil-cervinia-ch,vail-us,whistler-blackcomb-ca&climate=winter_avg&buildings=1&perf=1',
    targetP95Ms: 16.67,
    expectedMinTriangles: 480_000,
    closeupZoomSteps: 0,
  },
  {
    id: 'S2_compare12_grid',
    label: 'Compare 12 Alpine/Dolomiti Resorts (Winter Avg)',
    path:
      '/compare-3d?domains=les-trois-vallees-fr,zermatt-breuil-cervinia-ch,tignes-val-d-isere-fr,paradiski-fr,alpe-d-huez-grand-domaine-fr,les-portes-du-soleil-ch,evasion-mont-blanc-fr,serre-chevalier-fr,val-gardena-it,alta-badia-it,cortina-d-ampezzo-it,ski-arlberg-at&climate=winter_avg&perf=1',
    targetP95Ms: 22.0,
    expectedMinTriangles: 1_440_000,
    closeupZoomSteps: 0,
  },
  {
    id: 'S3_explore_closeup',
    label: 'Explore 3 Vallees Close-Up (Live + Buildings)',
    path: '/explore/les-trois-vallees-fr?climate=live&buildings=1&perf=1',
    targetP95Ms: 16.67,
    expectedMinTriangles: 120_000,
    closeupZoomSteps: 10,
    enterFpvSelector: null,
  },
  {
    id: 'S4_fpv_weather',
    label: 'Explore Zermatt First-Person POV (Live Weather + Buildings)',
    path: '/explore/zermatt-breuil-cervinia-ch?climate=live&buildings=1&perf=1',
    targetP95Ms: 16.67,
    expectedMinTriangles: 120_000,
    closeupZoomSteps: 0,
    enterFpvSelector: '#exp-fpv-toggle',
  },
];

function parseArgs(argv) {
  const opts = {
    url: DEFAULT_BASE_URL,
    out: null,
    quality: 'balanced',
    frames: 120,
    warmup: 30,
    idleMs: 1500,
    viewportWidth: 1280,
    viewportHeight: 800,
    timeoutMs: 45_000,
    headed: false,
    includeFpv: false,
    channel: null,
    executable: null,
    scenes: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) {
      opts.url = next.replace(/\/+$/, '');
      i++;
    } else if (arg === '--out' && next) {
      opts.out = next;
      i++;
    } else if (arg === '--quality' && next) {
      if (['auto', 'eco', 'balanced', 'high'].includes(next)) {
        opts.quality = next;
      } else {
        throw new Error(`Invalid --quality value "${next}" (expected auto|eco|balanced|high)`);
      }
      i++;
    } else if (arg === '--frames' && next) {
      opts.frames = Math.max(15, parseInt(next, 10) || 120);
      i++;
    } else if (arg === '--warmup' && next) {
      opts.warmup = Math.max(5, parseInt(next, 10) || 30);
      i++;
    } else if (arg === '--idle-ms' && next) {
      opts.idleMs = Math.max(0, parseInt(next, 10) || 1500);
      i++;
    } else if (arg === '--timeout' && next) {
      opts.timeoutMs = Math.max(5000, parseInt(next, 10) || 45_000);
      i++;
    } else if (arg === '--viewport' && next) {
      const m = /^(\d+)x(\d+)$/i.exec(next);
      if (m) {
        opts.viewportWidth = parseInt(m[1], 10);
        opts.viewportHeight = parseInt(m[2], 10);
      }
      i++;
    } else if (arg === '--scenes' && next) {
      opts.scenes = next
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      i++;
    } else if (arg === '--headed') {
      opts.headed = true;
    } else if (arg === '--include-fpv') {
      opts.includeFpv = true;
    } else if (arg === '--channel' && next) {
      opts.channel = next;
      i++;
    } else if (arg === '--executable' && next) {
      opts.executable = next;
      i++;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node apps/viewer/scripts/bench-3d.mjs [options]
  --url <baseUrl>        Base URL (default: ${DEFAULT_BASE_URL})
  --quality <tier>       auto | eco | balanced | high (default: balanced)
  --frames <N>           Active sample frames per scene (default: 120)
  --warmup <N>           Warmup frames before sampling (default: 30)
  --idle-ms <ms>         Idle dwell window to verify render-on-demand (default: 1500)
  --viewport <WxH>       Viewport dimensions (default: 1280x800)
  --scenes <ids>         Comma-separated scene IDs (default: S1, S2, S3)
  --include-fpv          Also run optional S4_fpv_weather scene
  --timeout <ms>         Scene load timeout (default: 45000)
  --channel <name>       Browser channel (e.g. chrome, msedge)
  --executable <path>    Explicit Chromium executable path
  --out <jsonPath>       Write JSON report to file
  --headed               Run Chromium with visible window`);
      process.exit(0);
    }
  }
  return opts;
}

async function loadPlaywright() {
  for (const modName of ['playwright', 'playwright-core']) {
    try {
      const mod = await import(modName);
      if (mod?.chromium) return mod;
    } catch {
      /* continue */
    }
  }

  const candidateDirs = [];
  if (process.env.PLAYWRIGHT_PATH) {
    candidateDirs.push(process.env.PLAYWRIGHT_PATH);
  }

  // Probe npm _npx cache & ms-playwright .links on Windows/POSIX so `node scripts/bench-3d.mjs`
  // works seamlessly without requiring playwright in apps/viewer/package.json.
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const linksDir = path.join(localAppData, 'ms-playwright', '.links');
  if (fs.existsSync(linksDir)) {
    try {
      for (const linkFile of fs.readdirSync(linksDir)) {
        const target = fs.readFileSync(path.join(linksDir, linkFile), 'utf8').trim();
        if (target) candidateDirs.push(target);
      }
    } catch {
      /* ignore */
    }
  }

  const npxCacheDir = path.join(localAppData, 'npm-cache', '_npx');
  if (fs.existsSync(npxCacheDir)) {
    try {
      for (const entry of fs.readdirSync(npxCacheDir)) {
        candidateDirs.push(path.join(npxCacheDir, entry, 'node_modules', 'playwright'));
        candidateDirs.push(path.join(npxCacheDir, entry, 'node_modules', 'playwright-core'));
      }
    } catch {
      /* ignore */
    }
  }

  for (const dir of candidateDirs) {
    for (const entryFile of ['index.mjs', 'index.js']) {
      const fullPath = path.join(dir, entryFile);
      if (fs.existsSync(fullPath)) {
        try {
          const mod = await import(pathToFileURL(fullPath).href);
          const resolved = mod?.chromium ? mod : mod?.default;
          if (resolved?.chromium) return resolved;
        } catch {
          /* continue */
        }
      }
    }
  }

  throw new Error(
    'Could not resolve Playwright (`playwright` or `playwright-core`). ' +
      'Run with `npx --package=playwright node apps/viewer/scripts/bench-3d.mjs` or set PLAYWRIGHT_PATH.',
  );
}

async function readSnowlinePerf(page) {
  return page.evaluate(() => {
    const raw = window.__snowlinePerf;
    if (typeof raw === 'function') return raw();
    if (raw && typeof raw === 'object') return raw;
    return null;
  });
}

async function detectWebGLRenderer(page) {
  return page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return 'none';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      const unmasked = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
      if (typeof unmasked === 'string' && unmasked) return unmasked;
    }
    return String(gl.getParameter(gl.RENDERER) || 'unknown');
  });
}

async function waitForSceneReady(page, timeoutMs, expectedMinTriangles = 1000) {
  const start = Date.now();
  await page.waitForSelector('canvas', { timeout: timeoutMs });

  // Wait for ALL 3D packs in the scene to finish loading and the loading banner to clear.
  await page.waitForFunction(
    (minTris) => {
      const perfRaw = window.__snowlinePerf;
      const perf = typeof perfRaw === 'function' ? perfRaw() : perfRaw;
      const hasTriangles = perf && typeof perf.triangles === 'number' && perf.triangles >= minTris;
      const loadingEl = document.querySelector(
        '#c3d-loading, #exp-loading, .c3d-loading-banner, .loading-overlay',
      );
      const loadingVisible =
        loadingEl &&
        !loadingEl.classList.contains('hidden') &&
        (loadingEl.textContent || '').trim().length > 0 &&
        window.getComputedStyle(loadingEl).display !== 'none' &&
        window.getComputedStyle(loadingEl).visibility !== 'hidden' &&
        parseFloat(window.getComputedStyle(loadingEl).opacity || '1') > 0.05;
      return Boolean(hasTriangles && !loadingVisible);
    },
    expectedMinTriangles,
    { timeout: timeoutMs, polling: 250 },
  );

  // Allow any queued buildings/weather async mounts a brief settle window
  await page.waitForTimeout(800);
  return Date.now() - start;
}

async function findCanvasStartPoint(page, canvasBox) {
  return page.evaluate((box) => {
    const canvas = document.querySelector('canvas');
    if (!canvas) {
      return { x: box.x + box.width * 0.5, y: box.y + box.height * 0.55 };
    }
    const candidates = [
      [0.5, 0.65],
      [0.35, 0.72],
      [0.65, 0.72],
      [0.22, 0.55],
      [0.78, 0.55],
      [0.5, 0.82],
      [0.2, 0.8],
      [0.8, 0.8],
      [0.5, 0.5],
    ];
    for (const [fx, fy] of candidates) {
      const x = box.x + box.width * fx;
      const y = box.y + box.height * fy;
      const el = document.elementFromPoint(x, y);
      if (el === canvas) return { x, y };
    }
    return { x: box.x + box.width * 0.5, y: box.y + box.height * 0.72 };
  }, canvasBox);
}

async function driveOrbitMotion(page, canvasBox, totalFrames) {
  const startPt = await findCanvasStartPoint(page, canvasBox);
  const cx = startPt.x;
  const cy = startPt.y;
  const radiusX = Math.min(canvasBox.width * 0.2, 180);

  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });

  const frameDurations = [];
  let prevTs = await page.evaluate(() => performance.now());

  for (let f = 0; f < totalFrames; f++) {
    const angle = (f / Math.max(1, totalFrames)) * Math.PI * 2.0;
    const x = Math.max(canvasBox.x + 12, Math.min(canvasBox.x + canvasBox.width - 12, cx + Math.sin(angle) * radiusX));
    const y = Math.max(canvasBox.y + 12, Math.min(canvasBox.y + canvasBox.height - 12, cy + Math.cos(angle * 0.5) * 24));
    await page.mouse.move(x, y);

    const nowTs = await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame((ts) => resolve(ts))),
    );
    const dt = nowTs - prevTs;
    prevTs = nowTs;
    if (Number.isFinite(dt) && dt > 0 && dt < 1000) {
      frameDurations.push(dt);
    }
  }

  await page.mouse.up({ button: 'left' });
  return frameDurations;
}

function summarizeDurations(samples) {
  if (!samples.length) {
    return { avgMs: 0, p95Ms: 0, maxMs: 0, overBudgetPct: 0, fps: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avgMs = sum / sorted.length;
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  const p95Ms = sorted[p95Idx];
  const maxMs = sorted[sorted.length - 1];
  const overCount = sorted.filter((v) => v > 16.67).length;
  const round2 = (v) => Math.round(v * 100) / 100;
  return {
    avgMs: round2(avgMs),
    p95Ms: round2(p95Ms),
    maxMs: round2(maxMs),
    overBudgetPct: round2((overCount / sorted.length) * 100),
    fps: avgMs > 0 ? round2(1000 / avgMs) : 0,
  };
}

async function benchmarkScene(browser, opts, scene) {
  const context = await browser.newContext({
    viewport: { width: opts.viewportWidth, height: opts.viewportHeight },
    deviceScaleFactor: 1,
  });

  await context.addInitScript((quality) => {
    try {
      window.localStorage.setItem('snowline.quality.v1', quality);
    } catch {
      /* ignore */
    }
  }, opts.quality);

  const page = await context.newPage();
  const consoleErrors = [];
  page.on('pageerror', (err) => consoleErrors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const targetUrl = `${opts.url}${scene.path}`;
  let sceneLoadMs = 0;

  try {
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
    sceneLoadMs = await waitForSceneReady(page, opts.timeoutMs, scene.expectedMinTriangles);

    // Ensure requested quality tier is active if HUD selector is present
    const qualitySelect = page.locator('#hud-quality');
    if ((await qualitySelect.count()) > 0) {
      const currentVal = await qualitySelect.inputValue();
      if (currentVal !== opts.quality) {
        await qualitySelect.selectOption(opts.quality);
        await page.waitForTimeout(250);
      }
    }

    const canvas = page.locator('canvas').first();
    let box = await canvas.boundingBox();
    if (!box) {
      throw new Error(`Canvas bounding box unavailable for ${scene.id}`);
    }

    // Optional First-Person View entry (`S4_fpv_weather`, `REQ-FPV-01..03`)
    if (scene.enterFpvSelector) {
      const fpvBtn = page.locator(scene.enterFpvSelector);
      await fpvBtn.waitFor({ state: 'visible', timeout: opts.timeoutMs });
      await page.waitForFunction(
        (sel) => {
          const el = document.querySelector(sel);
          return Boolean(el && !el.hasAttribute('disabled'));
        },
        scene.enterFpvSelector,
        { timeout: opts.timeoutMs },
      );
      await fpvBtn.click();
      await page.waitForSelector('.fpv-hud', { timeout: opts.timeoutMs });
      await page.waitForTimeout(700);
      box = (await canvas.boundingBox()) ?? box;
    }

    // Optional close-up zoom for S3_explore_closeup
    if (scene.closeupZoomSteps > 0) {
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      for (let z = 0; z < scene.closeupZoomSteps; z++) {
        await page.mouse.wheel(0, -180);
        await page.waitForTimeout(40);
      }
      await page.waitForTimeout(400);
    }

    const webglRenderer = await detectWebGLRenderer(page);

    // 1. Warmup frames (discarded from external rAF stats)
    await driveOrbitMotion(page, box, opts.warmup);

    // 2. Active orbital sample window
    const perfBefore = await readSnowlinePerf(page);
    const rafSamples = await driveOrbitMotion(page, box, opts.frames);
    const perfAfterOrbit = await readSnowlinePerf(page);

    // 3. Idle dwell to verify Render-on-Demand skips frames when scene is stationary
    await page.waitForTimeout(2500); // let OrbitControls damping fully settle (< 1e-5)
    const perfIdleStart = await readSnowlinePerf(page);
    if (opts.idleMs > 0) {
      await page.waitForTimeout(opts.idleMs);
    }
    const perfIdleEnd = await readSnowlinePerf(page);

    const idleSkipsDelta =
      perfIdleEnd && perfIdleStart
        ? Math.max(0, (perfIdleEnd.idleSkippedFrames ?? 0) - (perfIdleStart.idleSkippedFrames ?? 0))
        : 0;
    const idleActiveDelta =
      perfIdleEnd && perfIdleStart
        ? Math.max(
            0,
            (perfIdleEnd.activeRenderFrames ?? 0) - (perfIdleStart.activeRenderFrames ?? 0),
          )
        : 0;

    const rafStats = summarizeDurations(rafSamples);
    const gov = perfAfterOrbit ?? {};

    return {
      sceneId: scene.id,
      label: scene.label,
      url: targetUrl,
      targetP95Ms: scene.targetP95Ms,
      webglRenderer,
      sceneLoadMs,
      tier: gov.tier ?? opts.quality,
      pref: gov.pref ?? opts.quality,
      avgFrameMs: gov.avgFrameMs ?? rafStats.avgMs,
      p95FrameMs: gov.p95FrameMs ?? rafStats.p95Ms,
      maxFrameMs: gov.maxFrameMs ?? rafStats.maxMs,
      overBudgetPct: gov.overBudgetPct ?? rafStats.overBudgetPct,
      fps: gov.fps ?? rafStats.fps,
      rafAvgFrameMs: rafStats.avgMs,
      rafP95FrameMs: rafStats.p95Ms,
      drawCalls: gov.drawCalls ?? 0,
      triangles: gov.triangles ?? 0,
      textures: gov.textures ?? 0,
      geometries: gov.geometries ?? 0,
      reliefBakeMs: gov.reliefBakeMs ?? 0,
      activeFramesDelta:
        perfAfterOrbit && perfBefore
          ? (perfAfterOrbit.activeRenderFrames ?? 0) - (perfBefore.activeRenderFrames ?? 0)
          : rafSamples.length,
      idleSkippedFramesTotal: perfIdleEnd?.idleSkippedFrames ?? 0,
      idleWindowSkippedFrames: idleSkipsDelta,
      idleWindowActiveFrames: idleActiveDelta,
      passP95Target: (gov.p95FrameMs ?? rafStats.p95Ms) <= scene.targetP95Ms,
      consoleErrors,
    };
  } finally {
    await context.close();
  }
}

function pad(str, width, alignRight = false) {
  const s = String(str);
  if (s.length >= width) return s;
  const gap = ' '.repeat(width - s.length);
  return alignRight ? gap + s : s + gap;
}

function printSummaryTable(report) {
  console.log('\n=== Snowline 3D Benchmark Summary (`REQ-PERF-03`) ===');
  console.log(
    `URL: ${report.url} | Quality: ${report.quality} | Viewport: ${report.viewport} | Renderer: ${report.webglRenderer}`,
  );
  const header = [
    pad('Scene', 22),
    pad('Tier', 9),
    pad('Avg ms', 8, true),
    pad('P95 ms', 8, true),
    pad('FPS', 7, true),
    pad('>16.7%', 8, true),
    pad('Draws', 7, true),
    pad('Tris', 10, true),
    pad('Bake ms', 8, true),
    pad('IdleSkip', 9, true),
  ].join(' | ');
  console.log(header);
  console.log('-'.repeat(header.length));

  for (const r of report.scenes) {
    const row = [
      pad(r.sceneId, 22),
      pad(r.tier, 9),
      pad(r.avgFrameMs.toFixed(2), 8, true),
      pad(r.p95FrameMs.toFixed(2), 8, true),
      pad(r.fps.toFixed(1), 7, true),
      pad(`${r.overBudgetPct.toFixed(1)}%`, 8, true),
      pad(r.drawCalls, 7, true),
      pad(r.triangles.toLocaleString('en-US'), 10, true),
      pad(r.reliefBakeMs.toFixed(2), 8, true),
      pad(r.idleWindowSkippedFrames, 9, true),
    ].join(' | ');
    console.log(row);
  }
  console.log('');
}

function findFallbackChromiumExecutable() {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const msPlaywrightDir = path.join(localAppData, 'ms-playwright');
  const candidates = [];

  if (fs.existsSync(msPlaywrightDir)) {
    try {
      const dirs = fs
        .readdirSync(msPlaywrightDir)
        .filter((d) => /^chromium/i.test(d))
        .sort()
        .reverse();
      for (const d of dirs) {
        for (const rel of [
          path.join('chrome-win', 'chrome.exe'),
          path.join('chrome-win64', 'chrome.exe'),
          path.join('chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
          path.join('chrome-linux', 'chrome'),
          path.join('chrome-headless-shell-linux64', 'chrome-headless-shell'),
        ]) {
          candidates.push(path.join(msPlaywrightDir, d, rel));
        }
      }
    } catch {
      /* ignore */
    }
  }

  candidates.push(
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  );

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function launchChromium(playwright, opts) {
  const baseLaunch = {
    headless: !opts.headed,
    args: [
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--disable-background-timer-throttling',
    ],
  };

  if (opts.executable) {
    return playwright.chromium.launch({ ...baseLaunch, executablePath: opts.executable });
  }
  if (opts.channel) {
    return playwright.chromium.launch({ ...baseLaunch, channel: opts.channel });
  }

  try {
    return await playwright.chromium.launch(baseLaunch);
  } catch (err) {
    const fallback = findFallbackChromiumExecutable();
    if (!fallback) throw err;
    console.error(`[bench-3d] Using fallback Chromium executable: ${fallback}`);
    return playwright.chromium.launch({ ...baseLaunch, executablePath: fallback });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selectedScenes = opts.scenes
    ? SCENES.filter((s) => opts.scenes.includes(s.id))
    : SCENES.filter((s) => opts.includeFpv || !s.enterFpvSelector);

  if (selectedScenes.length === 0) {
    throw new Error(`No matching scenes for --scenes=${opts.scenes?.join(',')}`);
  }

  const playwright = await loadPlaywright();
  const browser = await launchChromium(playwright, opts);

  const results = [];
  try {
    for (const scene of selectedScenes) {
      const res = await benchmarkScene(browser, opts, scene);
      results.push(res);
    }
  } finally {
    await browser.close();
  }

  const report = {
    timestamp: new Date().toISOString(),
    url: opts.url,
    quality: opts.quality,
    viewport: `${opts.viewportWidth}x${opts.viewportHeight}`,
    warmupFrames: opts.warmup,
    sampleFrames: opts.frames,
    idleWindowMs: opts.idleMs,
    webglRenderer: results[0]?.webglRenderer ?? 'unknown',
    scenes: results,
  };

  printSummaryTable(report);
  console.log(JSON.stringify(report, null, 2));

  if (opts.out) {
    const outPath = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.error(`Saved benchmark report to ${outPath}`);
  }
}

main().catch((err) => {
  console.error('[bench-3d] Fatal:', err);
  process.exit(1);
});
