// Autonomous 3D PNG Snapshot Composer (`REQ-SHR-04`, SDD v1.5).
// Performs a single synchronous WebGL render (zero permanent `preserveDrawingBuffer` overhead),
// composites projected 2D domain pills, summit peak tags, active pin markers, and a discreet
// Snowline scale & attribution cartouche onto a crisp 2D canvas (capped at 2560 px wide).

import * as THREE from 'three';
import type { ShareSnapshotResult } from '../services/shareService';

export interface SnapshotDomainBadge {
  worldPos: THREE.Vector3;
  slotColorHex: string;
  slotTextHex: string;
  slotBadge?: string;
  name: string;
  statText: string;
  weatherText?: string;
  summitWorldPos?: THREE.Vector3;
  summitText?: string;
}

export interface SnapshotPinBadge {
  worldPos: THREE.Vector3;
  label: string;
  elevText?: string;
}

export interface SnapshotLandmarkBadge {
  worldPos: THREE.Vector3;
  name: string;
  kind: 'sector' | 'village' | 'peak';
  elevText?: string;
}

export interface Compose3DSnapshotOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  lightTheme: boolean;
  backgroundHex: number;
  title: string;
  subtitle: string;
  footerRight: string;
  filename: string;
  domains: SnapshotDomainBadge[];
  pin?: SnapshotPinBadge | null;
  landmarks?: SnapshotLandmarkBadge[];
  maxWidthPx?: number;
}

interface PlacedRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : '…';
}

function projectToCanvas(
  worldPos: THREE.Vector3,
  camera: THREE.Camera,
  outW: number,
  outH: number,
  tmp: THREE.Vector3,
): { x: number; y: number; visible: boolean } {
  tmp.copy(worldPos).project(camera);
  const visible = tmp.z >= -1 && tmp.z <= 1;
  return {
    x: (tmp.x * 0.5 + 0.5) * outW,
    y: (-tmp.y * 0.5 + 0.5) * outH,
    visible,
  };
}

function overlapsAny(rect: PlacedRect, placed: PlacedRect[], padX: number, padY: number): PlacedRect | undefined {
  return placed.find(
    (p) =>
      rect.left < p.right + padX &&
      rect.right > p.left - padX &&
      rect.top < p.bottom + padY &&
      rect.bottom > p.top - padY,
  );
}

/**
 * Renders a fresh synchronous WebGL frame and composes an autonomous, share-ready PNG snapshot
 * with projected domain badges, summit tags, active pin badge, and bottom Snowline cartouche (`REQ-SHR-04`).
 */
export async function compose3DSnapshot(
  opts: Compose3DSnapshotOptions,
): Promise<ShareSnapshotResult | null> {
  if (typeof document === 'undefined') return null;

  const { renderer, scene, camera, lightTheme } = opts;
  const domEl = renderer.domElement;

  // 1. Fresh synchronous WebGL frame right before readback (zero preserveDrawingBuffer overhead)
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  renderer.render(scene, camera);

  const srcW = domEl.width || domEl.clientWidth || 1280;
  const srcH = domEl.height || domEl.clientHeight || 720;
  const maxW = opts.maxWidthPx ?? 2560;
  const scale = srcW > maxW ? maxW / srcW : 1;
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // 2. Layer 1: Background fill + WebGL render buffer
  ctx.fillStyle = `#${(opts.backgroundHex & 0xffffff).toString(16).padStart(6, '0')}`;
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(domEl, 0, 0, outW, outH);

  // Typography & spacing scaled cleanly to output resolution
  const ui = Math.max(0.88, Math.min(2.1, outW / 1120));
  const fontStack = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  const footerH = Math.round(44 * ui);
  const topSafeY = Math.round(14 * ui);
  const bottomSafeY = outH - footerH - Math.round(10 * ui);
  const marginX = Math.round(12 * ui);

  const pillBg = lightTheme ? 'rgba(255, 255, 255, 0.92)' : 'rgba(13, 19, 30, 0.86)';
  const pillText = lightTheme ? '#0f172a' : '#f1f5f9';
  const pillMuted = lightTheme ? '#475569' : '#94a3b8';
  const pillWxBg = lightTheme ? 'rgba(2, 132, 199, 0.12)' : 'rgba(56, 189, 248, 0.16)';
  const pillWxText = lightTheme ? '#0369a1' : '#7dd3fc';

  const placed: PlacedRect[] = [];
  const tmp = new THREE.Vector3();

  // 3. Layer 2A: Projected domain pills (collision-resolved & clamped)
  interface PreparedPill {
    d: SnapshotDomainBadge;
    sx: number;
    sy: number;
    cx: number;
    w: number;
    h: number;
    nameText: string;
    badgeW: number;
    nameW: number;
    statW: number;
    wxW: number;
  }

  const fontSize = Math.round(12 * ui);
  const statFontSize = Math.round(11 * ui);
  const pillH = Math.round(26 * ui);
  const padH = Math.round(8 * ui);
  const gap = Math.round(6 * ui);
  const maxNameW = Math.round((opts.domains.length >= 3 ? 132 : 210) * ui);

  const prepared: PreparedPill[] = [];
  for (const d of opts.domains) {
    const proj = projectToCanvas(d.worldPos, camera, outW, outH, tmp);
    if (!proj.visible) continue;

    ctx.font = `600 ${fontSize}px ${fontStack}`;
    const nameText = truncateText(ctx, d.name, maxNameW);
    const nameW = ctx.measureText(nameText).width;

    ctx.font = `500 ${statFontSize}px ${fontStack}`;
    const statW = d.statText ? ctx.measureText(d.statText).width : 0;
    const wxW = d.weatherText ? ctx.measureText(d.weatherText).width + Math.round(10 * ui) : 0;
    const badgeW = d.slotBadge ? Math.round(17 * ui) : 0;

    let totalW = padH * 2 + nameW;
    if (badgeW > 0) totalW += badgeW + gap;
    if (statW > 0) totalW += gap + statW;
    if (wxW > 0) totalW += gap + wxW;

    const minCx = marginX + totalW * 0.5;
    const maxCx = outW - marginX - totalW * 0.5;
    const cx = minCx <= maxCx ? Math.max(minCx, Math.min(maxCx, proj.x)) : outW * 0.5;

    prepared.push({
      d,
      sx: proj.x,
      sy: proj.y,
      cx,
      w: totalW,
      h: pillH,
      nameText,
      badgeW,
      nameW,
      statW,
      wxW,
    });
  }

  prepared.sort((a, b) => a.cx - b.cx);

  for (const item of prepared) {
    let cy = Math.max(topSafeY + item.h * 0.5, Math.min(bottomSafeY - item.h * 0.5, item.sy));
    const left = item.cx - item.w * 0.5;
    const right = item.cx + item.w * 0.5;

    for (let iter = 0; iter < 12; iter++) {
      const rect: PlacedRect = { left, right, top: cy - item.h * 0.5, bottom: cy + item.h * 0.5 };
      const hit = overlapsAny(rect, placed, Math.round(6 * ui), Math.round(5 * ui));
      if (!hit) break;
      const tryUp = hit.top - Math.round(5 * ui) - item.h * 0.5;
      if (tryUp - item.h * 0.5 >= topSafeY) {
        cy = tryUp;
      } else {
        cy = hit.bottom + Math.round(5 * ui) + item.h * 0.5;
      }
    }

    const top = cy - item.h * 0.5;
    const bottom = cy + item.h * 0.5;
    placed.push({ left, right, top, bottom });

    // Vertical leader stem if shifted away from anchor
    if (Math.abs(cy - item.sy) > item.h * 0.7 && item.sy >= topSafeY && item.sy <= bottomSafeY) {
      ctx.save();
      ctx.strokeStyle = item.d.slotColorHex;
      ctx.globalAlpha = 0.75;
      ctx.lineWidth = Math.max(1.2, 1.5 * ui);
      ctx.beginPath();
      ctx.moveTo(item.sx, item.sy);
      ctx.lineTo(item.cx, cy < item.sy ? bottom : top);
      ctx.stroke();
      ctx.restore();
    }

    // Pill container
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
    ctx.shadowBlur = 8 * ui;
    ctx.shadowOffsetY = 2 * ui;
    drawRoundedRect(ctx, left, top, item.w, item.h, Math.round(7 * ui));
    ctx.fillStyle = pillBg;
    ctx.fill();
    ctx.restore();

    drawRoundedRect(ctx, left, top, item.w, item.h, Math.round(7 * ui));
    ctx.strokeStyle = item.d.slotColorHex;
    ctx.lineWidth = Math.max(1.1, 1.3 * ui);
    ctx.stroke();

    let cursorX = left + padH;
    const midY = top + item.h * 0.5;

    if (item.d.slotBadge && item.badgeW > 0) {
      const bSize = item.badgeW;
      drawRoundedRect(ctx, cursorX, midY - bSize * 0.5, bSize, bSize, Math.round(4 * ui));
      ctx.fillStyle = item.d.slotColorHex;
      ctx.fill();
      ctx.fillStyle = item.d.slotTextHex;
      ctx.font = `700 ${Math.round(10 * ui)}px ${fontStack}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.d.slotBadge, cursorX + bSize * 0.5, midY + 0.5);
      cursorX += bSize + gap;
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pillText;
    ctx.font = `600 ${fontSize}px ${fontStack}`;
    ctx.fillText(item.nameText, cursorX, midY + 0.5);
    cursorX += item.nameW;

    if (item.d.statText && item.statW > 0) {
      cursorX += gap;
      ctx.fillStyle = pillMuted;
      ctx.font = `500 ${statFontSize}px ${fontStack}`;
      ctx.fillText(item.d.statText, cursorX, midY + 0.5);
      cursorX += item.statW;
    }

    if (item.d.weatherText && item.wxW > 0) {
      cursorX += gap;
      const wxH = Math.round(18 * ui);
      drawRoundedRect(ctx, cursorX, midY - wxH * 0.5, item.wxW, wxH, Math.round(5 * ui));
      ctx.fillStyle = pillWxBg;
      ctx.fill();
      ctx.fillStyle = pillWxText;
      ctx.font = `600 ${statFontSize}px ${fontStack}`;
      ctx.fillText(item.d.weatherText, cursorX + Math.round(5 * ui), midY + 0.5);
    }
  }

  // 4. Layer 2B: Discreet summit micro-tags (`▲ 3,872 m`) when clear of domain pills
  const summitFontSize = Math.round(10 * ui);
  const summitH = Math.round(18 * ui);
  for (const d of opts.domains) {
    if (!d.summitWorldPos || !d.summitText) continue;
    const proj = projectToCanvas(d.summitWorldPos, camera, outW, outH, tmp);
    if (!proj.visible) continue;
    if (proj.y < topSafeY + summitH || proj.y > bottomSafeY - summitH) continue;

    ctx.font = `600 ${summitFontSize}px ${fontStack}`;
    const textW = ctx.measureText(d.summitText).width;
    const w = textW + Math.round(10 * ui);
    const left = proj.x - w * 0.5;
    const top = proj.y - summitH * 0.5;
    const rect: PlacedRect = { left, right: left + w, top, bottom: top + summitH };
    if (left < marginX || rect.right > outW - marginX) continue;
    if (overlapsAny(rect, placed, Math.round(4 * ui), Math.round(4 * ui))) continue;

    placed.push(rect);
    drawRoundedRect(ctx, left, top, w, summitH, Math.round(5 * ui));
    ctx.fillStyle = lightTheme ? 'rgba(255, 255, 255, 0.84)' : 'rgba(15, 23, 42, 0.78)';
    ctx.fill();
    ctx.strokeStyle = lightTheme ? 'rgba(15, 23, 42, 0.18)' : 'rgba(226, 232, 240, 0.24)';
    ctx.lineWidth = Math.max(0.8, 1 * ui);
    ctx.stroke();

    ctx.fillStyle = lightTheme ? '#0f172a' : '#e2e8f0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(d.summitText, proj.x, proj.y + 0.5);
  }

  // 5. Layer 2C: Active geocoded hotel/address pin tag (Explore Solo)
  if (opts.pin) {
    const proj = projectToCanvas(opts.pin.worldPos, camera, outW, outH, tmp);
    if (proj.visible) {
      const pinFontSize = Math.round(11.5 * ui);
      ctx.font = `600 ${pinFontSize}px ${fontStack}`;
      const rawText = opts.pin.elevText
        ? `📍 ${opts.pin.label} · ${opts.pin.elevText}`
        : `📍 ${opts.pin.label}`;
      const pinText = truncateText(ctx, rawText, Math.round(280 * ui));
      const w = ctx.measureText(pinText).width + Math.round(16 * ui);
      const h = Math.round(24 * ui);
      const cx = Math.max(marginX + w * 0.5, Math.min(outW - marginX - w * 0.5, proj.x));
      const cy = Math.max(
        topSafeY + h * 0.5,
        Math.min(bottomSafeY - h * 0.5, proj.y - Math.round(18 * ui)),
      );
      const left = cx - w * 0.5;
      const top = cy - h * 0.5;
      placed.push({ left, right: left + w, top, bottom: top + h });

      drawRoundedRect(ctx, left, top, w, h, Math.round(6 * ui));
      ctx.fillStyle = lightTheme ? 'rgba(255, 255, 255, 0.94)' : 'rgba(15, 23, 42, 0.90)';
      ctx.fill();
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = Math.max(1.2, 1.4 * ui);
      ctx.stroke();

      ctx.fillStyle = pillText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pinText, cx, cy + 0.5);
    }
  }

  // 5B. Layer 2D: Discreet non-colliding place, sector & peak landmarks (`REQ-LMK-04`)
  if (opts.landmarks && opts.landmarks.length > 0) {
    const placeFontPx = Math.round(10 * ui);
    const peakFontPx = Math.round(9.5 * ui);
    const lmH = Math.round(17 * ui);
    const lmPadX = Math.round(6 * ui);
    const lmDotR = Math.max(1.8, 2 * ui);
    const lmDotGap = Math.round(4 * ui);
    const lmBg = lightTheme ? 'rgba(255, 255, 255, 0.80)' : 'rgba(11, 16, 23, 0.64)';
    const lmBorder = lightTheme ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.24)';
    const lmDotColor = lightTheme ? '#0284c7' : '#38bdf8';
    const lmPlaceText = lightTheme ? '#0f172a' : '#e2e8f0';
    const lmPeakText = lightTheme ? '#475569' : '#cbd5e1';

    for (const lm of opts.landmarks) {
      const proj = projectToCanvas(lm.worldPos, camera, outW, outH, tmp);
      if (!proj.visible) continue;
      if (proj.y < topSafeY + lmH || proj.y > bottomSafeY - lmH) continue;

      const isPeak = lm.kind === 'peak';
      const font = isPeak ? `500 ${peakFontPx}px ${fontStack}` : `500 ${placeFontPx}px ${fontStack}`;
      ctx.font = font;
      const rawLabel = isPeak
        ? lm.elevText
          ? `△ ${lm.name} · ${lm.elevText}`
          : `△ ${lm.name}`
        : lm.name;
      const label = truncateText(ctx, rawLabel, Math.round(150 * ui));
      const textW = ctx.measureText(label).width;
      const extraDotW = isPeak ? 0 : lmDotR * 2 + lmDotGap;
      const w = lmPadX * 2 + extraDotW + textW;
      const left = proj.x - w * 0.5;
      const top = proj.y - lmH * 0.5;
      const rect: PlacedRect = { left, right: left + w, top, bottom: top + lmH };
      if (left < marginX || rect.right > outW - marginX) continue;
      if (overlapsAny(rect, placed, Math.round(5 * ui), Math.round(5 * ui))) continue;

      placed.push(rect);
      drawRoundedRect(ctx, left, top, w, lmH, Math.round(9 * ui));
      ctx.fillStyle = lmBg;
      ctx.fill();
      ctx.strokeStyle = lmBorder;
      ctx.lineWidth = Math.max(0.75, 0.9 * ui);
      ctx.stroke();

      let curX = left + lmPadX;
      const midY = top + lmH * 0.5;
      if (!isPeak) {
        ctx.beginPath();
        ctx.arc(curX + lmDotR, midY, lmDotR, 0, Math.PI * 2);
        ctx.fillStyle = lmDotColor;
        ctx.fill();
        curX += lmDotR * 2 + lmDotGap;
      }

      ctx.fillStyle = isPeak ? lmPeakText : lmPlaceText;
      ctx.font = font;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, curX, midY + 0.5);
    }
  }

  // 6. Layer 3: Discreet Snowline bottom cartouche (brand + context + domain watermark)
  const barY = outH - footerH;
  ctx.fillStyle = lightTheme ? 'rgba(248, 250, 252, 0.88)' : 'rgba(9, 14, 23, 0.84)';
  ctx.fillRect(0, barY, outW, footerH);

  ctx.strokeStyle = lightTheme ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = Math.max(1, ui);
  ctx.beginPath();
  ctx.moveTo(0, barY + 0.5);
  ctx.lineTo(outW, barY + 0.5);
  ctx.stroke();

  const padL = Math.round(14 * ui);
  const midBarY = barY + footerH * 0.5;

  // Mini mountain glyph
  const iconSize = Math.round(16 * ui);
  const ix = padL;
  const iy = midBarY - iconSize * 0.5;
  ctx.save();
  ctx.strokeStyle = lightTheme ? '#0284c7' : '#38bdf8';
  ctx.lineWidth = Math.max(1.4, 1.7 * ui);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(ix, iy + iconSize * 0.82);
  ctx.lineTo(ix + iconSize * 0.36, iy + iconSize * 0.2);
  ctx.lineTo(ix + iconSize * 0.62, iy + iconSize * 0.58);
  ctx.lineTo(ix + iconSize * 0.78, iy + iconSize * 0.34);
  ctx.lineTo(ix + iconSize, iy + iconSize * 0.82);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();

  // Right watermark measured first so left title truncates cleanly without overlap
  ctx.font = `500 ${Math.round(11 * ui)}px ${fontStack}`;
  const rightW = ctx.measureText(opts.footerRight).width;
  const rightX = outW - padL;

  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = lightTheme ? '#475569' : '#94a3b8';
  ctx.fillText(opts.footerRight, rightX, midBarY);

  // Left brand + view title + subtitle
  const textX = ix + iconSize + Math.round(9 * ui);
  const maxLeftW = Math.max(120, rightX - rightW - textX - Math.round(18 * ui));

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const brandLabel = 'SNOWLINE · 1:1 3D';
  ctx.font = `700 ${Math.round(11 * ui)}px ${fontStack}`;
  const brandW = ctx.measureText(brandLabel).width;
  ctx.fillStyle = lightTheme ? '#0284c7' : '#38bdf8';
  ctx.fillText(brandLabel, textX, barY + Math.round(15 * ui));

  ctx.fillStyle = lightTheme ? '#0f172a' : '#f8fafc';
  ctx.font = `600 ${Math.round(12 * ui)}px ${fontStack}`;
  const titleText = truncateText(ctx, ` · ${opts.title}`, Math.max(40, maxLeftW - brandW));
  ctx.fillText(titleText, textX + brandW, barY + Math.round(15 * ui));

  ctx.fillStyle = lightTheme ? '#475569' : '#94a3b8';
  ctx.font = `500 ${Math.round(10.5 * ui)}px ${fontStack}`;
  const subText = truncateText(ctx, opts.subtitle, maxLeftW);
  ctx.fillText(subText, textX, barY + Math.round(31 * ui));

  // 7. Encode PNG Blob
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/png');
  });
  if (!blob) return null;

  return {
    blob,
    filename: opts.filename,
    width: outW,
    height: outH,
  };
}
