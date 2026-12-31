// Metric / Imperial / Dual formatting utilities (`REQ-UX-02`).
// Missing values (`null` / `undefined` / `NaN`) ALWAYS render as `"—"`, never `0`.

import type { Lang } from './i18n';

export type UnitSystem = 'metric' | 'imperial' | 'dual';

export const ACRES_PER_HECTARE = 2.471053814671653;
export const FEET_PER_METER = 3.280839895013123;
export const MILES_PER_KM = 0.621371192237334;
export const INCHES_PER_CM = 0.3937007874015748;
export const SQMI_PER_SQKM = 0.3861021585424458;

export const SLOT_COLORS = [
  '#38bdf8', // A — Alpine cyan
  '#fb7185', // B — Coral rose
  '#fbbf24', // C — Solar amber
  '#34d399', // D — Glacier emerald
  '#a78bfa', // E — Alpine violet
  '#fb923c', // F — Sunset orange
  '#2dd4bf', // G — Ice teal
  '#f472b6', // H — Alpenglow pink
  '#a3e635', // I — Pine lime
  '#60a5fa', // J — Sky azure
  '#e879f9', // K — Magenta ridge
  '#facc15', // L — Summit gold
] as const;

export const SLOT_COLORS_LIGHT = [
  '#0284c7', // A
  '#e11d48', // B
  '#d97706', // C
  '#059669', // D
  '#7c3aed', // E
  '#ea580c', // F
  '#0d9488', // G
  '#db2777', // H
  '#65a30d', // I
  '#2563eb', // J
  '#c026d3', // K
  '#ca8a04', // L
] as const;

export const SLOT_LABELS = [
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
] as const;

export function slotLabel(index: number): string {
  const safeIdx = ((index % SLOT_LABELS.length) + SLOT_LABELS.length) % SLOT_LABELS.length;
  return SLOT_LABELS[safeIdx];
}

export function slotColor(index: number, lightTheme = false): string {
  const palette = lightTheme ? SLOT_COLORS_LIGHT : SLOT_COLORS;
  const safeIdx = ((index % palette.length) + palette.length) % palette.length;
  return palette[safeIdx];
}

export function slotTextColor(lightTheme = false): string {
  return lightTheme ? '#ffffff' : '#07131e';
}

export function fmtNumber(val: number, lang: Lang, decimals = 0): string {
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
  const acDec = ac < 20 ? 1 : 0;
  if (units === 'imperial') return `${fmtNumber(ac, lang, acDec)} ac`;
  if (units === 'dual') return `${fmtNumber(ha, lang, haDec)} ha · ${fmtNumber(ac, lang, acDec)} ac`;
  return `${fmtNumber(ha, lang, haDec)} ha`;
}

export function fmtAreaKm2(km2: number | null | undefined, units: UnitSystem, lang: Lang): string {
  if (!isValidNum(km2)) return '—';
  const sqmi = km2 * SQMI_PER_SQKM;
  const kmDec = km2 < 100 ? 1 : 0;
  const miDec = sqmi < 100 ? 1 : 0;
  if (units === 'imperial') return `${fmtNumber(sqmi, lang, miDec)} mi²`;
  if (units === 'dual') {
    return `${fmtNumber(km2, lang, kmDec)} km² · ${fmtNumber(sqmi, lang, miDec)} mi²`;
  }
  return `${fmtNumber(km2, lang, kmDec)} km²`;
}

export function fmtLengthKm(
  km: number | null | undefined,
  units: UnitSystem,
  lang: Lang,
  decimals?: number,
): string {
  if (!isValidNum(km)) return '—';
  const mi = km * MILES_PER_KM;
  const kmDec = decimals ?? (km < 20 ? 1 : 0);
  const miDec = decimals ?? (mi < 20 ? 1 : 0);
  if (units === 'imperial') return `${fmtNumber(mi, lang, miDec)} mi`;
  if (units === 'dual') return `${fmtNumber(km, lang, kmDec)} km · ${fmtNumber(mi, lang, miDec)} mi`;
  return `${fmtNumber(km, lang, kmDec)} km`;
}

export function fmtElevM(
  m: number | null | undefined,
  units: UnitSystem,
  lang: Lang,
  decimals = 0,
): string {
  if (!isValidNum(m)) return '—';
  const ft = m * FEET_PER_METER;
  if (units === 'imperial') return `${fmtNumber(ft, lang, decimals)} ft`;
  if (units === 'dual') {
    return `${fmtNumber(m, lang, decimals)} m · ${fmtNumber(ft, lang, decimals)} ft`;
  }
  return `${fmtNumber(m, lang, decimals)} m`;
}

export function fmtElevRangeM(
  minM: number | null | undefined,
  maxM: number | null | undefined,
  units: UnitSystem,
  lang: Lang,
): string {
  if (!isValidNum(minM) || !isValidNum(maxM)) return '—';
  const minFt = minM * FEET_PER_METER;
  const maxFt = maxM * FEET_PER_METER;
  if (units === 'imperial') {
    return `${fmtNumber(minFt, lang, 0)}–${fmtNumber(maxFt, lang, 0)} ft`;
  }
  if (units === 'dual') {
    return `${fmtNumber(minM, lang, 0)}–${fmtNumber(maxM, lang, 0)} m (${fmtNumber(minFt, lang, 0)}–${fmtNumber(maxFt, lang, 0)} ft)`;
  }
  return `${fmtNumber(minM, lang, 0)}–${fmtNumber(maxM, lang, 0)} m`;
}

export function fmtElevSignedM(
  m: number | null | undefined,
  units: UnitSystem,
  lang: Lang,
): string {
  if (!isValidNum(m)) return '—';
  const sign = m >= 0 ? '+' : '';
  const ft = m * FEET_PER_METER;
  if (units === 'imperial') return `${sign}${fmtNumber(ft, lang, 0)} ft`;
  if (units === 'dual') {
    return `${sign}${fmtNumber(m, lang, 0)} m · ${sign}${fmtNumber(ft, lang, 0)} ft`;
  }
  return `${sign}${fmtNumber(m, lang, 0)} m`;
}

export function fmtSnowCm(cm: number | null | undefined, units: UnitSystem, lang: Lang): string {
  if (!isValidNum(cm)) return '—';
  const inch = cm * INCHES_PER_CM;
  if (units === 'imperial') return `${fmtNumber(inch, lang, 0)} in`;
  if (units === 'dual') return `${fmtNumber(cm, lang, 0)} cm · ${fmtNumber(inch, lang, 0)} in`;
  return `${fmtNumber(cm, lang, 0)} cm`;
}

export function fmtSnowThresholdCm(cm: number, units: UnitSystem, lang: Lang): string {
  const inch = Math.round(cm * INCHES_PER_CM);
  if (units === 'imperial') return `≥${fmtNumber(inch, lang, 0)} in`;
  if (units === 'dual') return `≥${fmtNumber(cm, lang, 0)} cm / ${fmtNumber(inch, lang, 0)} in`;
  return `≥${fmtNumber(cm, lang, 0)} cm`;
}

export function fmtTempC(c: number | null | undefined, units: UnitSystem, lang: Lang): string {
  if (!isValidNum(c)) return '—';
  const f = (c * 9) / 5 + 32;
  if (units === 'imperial') return `${fmtNumber(f, lang, 1)} °F`;
  if (units === 'dual') return `${fmtNumber(c, lang, 1)} °C · ${fmtNumber(f, lang, 1)} °F`;
  return `${fmtNumber(c, lang, 1)} °C`;
}

export function fmtLapseRate(units: UnitSystem, lang: Lang): string {
  if (units === 'imperial') {
    return lang === 'fr' ? '-3,6 °F / 1 000 ft' : '-3.6 °F / 1,000 ft';
  }
  if (units === 'dual') {
    return lang === 'fr'
      ? '-0,65 °C/100 m · -3,6 °F/1 000 ft'
      : '-0.65 °C/100 m · -3.6 °F/1,000 ft';
  }
  return lang === 'fr' ? '-0,65 °C / 100 m' : '-0.65 °C / 100 m';
}

export function fmtSlopeDeg(deg: number | null | undefined, lang: Lang, showPct = false): string {
  if (!isValidNum(deg)) return '—';
  const s = `${fmtNumber(deg, lang, 1)}°`;
  if (!showPct) return s;
  const pct = Math.tan((deg * Math.PI) / 180) * 100;
  return `${s} (${fmtNumber(pct, lang, 0)}${lang === 'fr' ? ' %' : '%'})`;
}

export function fmtPct(v: number | null | undefined, lang: Lang, decimals = 0): string {
  if (!isValidNum(v)) return '—';
  return `${fmtNumber(v, lang, decimals)}${lang === 'fr' ? ' %' : '%'}`;
}

export function fmtRatioVsBase(ratio: number | null | undefined, lang: Lang): string {
  if (!isValidNum(ratio) || ratio <= 0) return '—';
  if (ratio < 0.0001) return lang === 'fr' ? '< 0,01 %' : '< 0.01%';
  if (ratio < 0.01) return fmtPct(ratio * 100, lang, 2);
  if (ratio < 0.1) return fmtPct(ratio * 100, lang, 1);
  if (ratio >= 100) return `×${fmtNumber(ratio, lang, 0)}`;
  if (ratio >= 10) return `×${fmtNumber(ratio, lang, 1)}`;
  return `×${fmtNumber(ratio, lang, 2)}`;
}

export function fmtDays(d: number | null | undefined, lang: Lang): string {
  if (!isValidNum(d)) return '—';
  return `${fmtNumber(Math.round(d), lang, 0)} ${lang === 'fr' ? 'j' : 'd'}`;
}

export function fmtVtmh(
  v: number | null | undefined,
  lang: Lang,
  units: UnitSystem = 'metric',
): string {
  if (!isValidNum(v) || v <= 0) return '—';
  const fmtScaled = (val: number): string => {
    if (val >= 1_000_000) return `${fmtNumber(val / 1_000_000, lang, 1)} M`;
    if (val >= 1_000) return `${fmtNumber(val / 1_000, lang, 0)} k`;
    return fmtNumber(val, lang, 0);
  };
  if (units === 'imperial') return `${fmtScaled(v * FEET_PER_METER)} VTFH`;
  if (units === 'dual') return `${fmtScaled(v)} VTMH · ${fmtScaled(v * FEET_PER_METER)} VTFH`;
  return `${fmtScaled(v)} VTMH`;
}
