// Metric / Imperial / Dual formatting utilities (`REQ-UX-02`).
// Missing values (`null` / `undefined` / `NaN`) ALWAYS render as `"—"`, never `0`.

import type { Lang } from './i18n';

export type UnitSystem = 'metric' | 'imperial' | 'dual';

export const ACRES_PER_HECTARE = 2.471053814671653;
export const FEET_PER_METER = 3.280839895013123;
export const MILES_PER_KM = 0.621371192237334;
export const INCHES_PER_CM = 0.3937007874015748;
export const SQMI_PER_SQKM = 0.3861021585424458;

export const SLOT_COLORS = ['#38bdf8', '#fb7185', '#fbbf24', '#34d399'] as const;
export const SLOT_LABELS = ['A', 'B', 'C', 'D'] as const;

function numFmt(val: number, lang: Lang, decimals = 0): string {
  return new Intl.NumberFormat(lang === 'fr' ? 'fr-FR' : 'en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(val);
}

export function isValidNum(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function fmtAreaHa(ha: number | null | undefined, units: UnitSystem, lang: Lang): string {
  if (!isValidNum(ha)) return '—';
  const ac = ha * ACRES_PER_HECTARE;
  const haDec = ha < 20 ? 1 : 0;
  if (units === 'imperial') return `${numFmt(ac, lang, 0)} ac`;
  if (units === 'dual') return `${numFmt(ha, lang, haDec)} ha · ${numFmt(ac, lang, 0)} ac`;
  return `${numFmt(ha, lang, haDec)} ha`;
}

export function fmtLengthKm(km: number | null | undefined, units: UnitSystem, lang: Lang): string {
  if (!isValidNum(km)) return '—';
  const mi = km * MILES_PER_KM;
  const dec = km < 20 ? 1 : 0;
  if (units === 'imperial') return `${numFmt(mi, lang, dec)} mi`;
  if (units === 'dual') return `${numFmt(km, lang, dec)} km · ${numFmt(mi, lang, dec)} mi`;
  return `${numFmt(km, lang, dec)} km`;
}

export function fmtElevM(m: number | null | undefined, units: UnitSystem, lang: Lang): string {
  if (!isValidNum(m)) return '—';
  const ft = m * FEET_PER_METER;
  if (units === 'imperial') return `${numFmt(ft, lang, 0)} ft`;
  if (units === 'dual') return `${numFmt(m, lang, 0)} m · ${numFmt(ft, lang, 0)} ft`;
  return `${numFmt(m, lang, 0)} m`;
}

export function fmtSnowCm(cm: number | null | undefined, units: UnitSystem, lang: Lang): string {
  if (!isValidNum(cm)) return '—';
  const inch = cm * INCHES_PER_CM;
  if (units === 'imperial') return `${numFmt(inch, lang, 0)} in`;
  if (units === 'dual') return `${numFmt(cm, lang, 0)} cm · ${numFmt(inch, lang, 0)} in`;
  return `${numFmt(cm, lang, 0)} cm`;
}

export function fmtTempC(c: number | null | undefined, units: UnitSystem, lang: Lang): string {
  if (!isValidNum(c)) return '—';
  if (units === 'imperial') return `${numFmt((c * 9) / 5 + 32, lang, 1)} °F`;
  return `${numFmt(c, lang, 1)} °C`;
}

export function fmtSlopeDeg(deg: number | null | undefined, lang: Lang, showPct = false): string {
  if (!isValidNum(deg)) return '—';
  const s = `${numFmt(deg, lang, 1)}°`;
  if (!showPct) return s;
  const pct = Math.tan((deg * Math.PI) / 180) * 100;
  return `${s} (${numFmt(pct, lang, 0)} %)`;
}

export function fmtPct(v: number | null | undefined, lang: Lang, decimals = 0): string {
  if (!isValidNum(v)) return '—';
  return `${numFmt(v, lang, decimals)} %`;
}

export function fmtVtmh(v: number | null | undefined, lang: Lang): string {
  if (!isValidNum(v) || v <= 0) return '—';
  if (v >= 1_000_000) return `${numFmt(v / 1_000_000, lang, 1)} M`;
  return `${numFmt(v / 1_000, lang, 0)} k`;
}
