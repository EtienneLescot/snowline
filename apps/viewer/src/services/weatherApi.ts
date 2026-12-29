// Open-Meteo Live Forecast & Historical Archive Weather Service (`REQ-LIVE-02..05`).
// Pure deterministic rain-snow line derivation (`freezing_level_height - 250 m` or adiabatic lapse
// rate `0.0065 °C/m`), P50 temperature adjustment, WMO weather mapping, 15-min live TTL & immutable
// historical cache, plus parallel multi-resort batching.

import type {
  AtmosphereMood,
  LiveWeatherMode,
  LiveWeatherSnapshot,
  WeatherCondition,
} from '../types';

export const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
export const OPEN_METEO_ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';
export const OPEN_METEO_ATTRIBUTION = 'Weather data by Open-Meteo.com (CC BY 4.0)';

/** Standard alpine moist/environmental lapse rate (`0.65 °C / 100 m`, `REQ-STD-07`). */
export const ADIABATIC_LAPSE_RATE = 0.0065;
/** Standard alpine offset between 0°C isotherm and effective rain-snow line (`REQ-LIVE-03`). */
export const RAIN_SNOW_OFFSET_M = 250.0;
/** Strict 15-minute TTL for live real-time weather (`REQ-LIVE-05`). */
export const LIVE_WEATHER_TTL_MS = 15 * 60 * 1000;

const REQUEST_TIMEOUT_MS = 8_000;
const STORAGE_PREFIX = 'snowline:wx:';
const MAX_PERSISTED_ENTRIES = 120;

export interface WeatherDomainTarget {
  slug: string;
  lat: number;
  lon: number;
  p50ElevM: number;
}

interface OpenMeteoForecastResponse {
  elevation?: number;
  current?: {
    time?: string;
    temperature_2m?: number;
    precipitation?: number;
    rain?: number;
    snowfall?: number;
    weather_code?: number;
    cloud_cover?: number;
    wind_speed_10m?: number;
    is_day?: number;
  };
  hourly?: {
    time?: string[];
    freezing_level_height?: Array<number | null>;
    snow_depth?: Array<number | null>;
    snowfall?: Array<number | null>;
  };
}

interface OpenMeteoArchiveResponse {
  elevation?: number;
  hourly?: {
    time?: string[];
    temperature_2m?: Array<number | null>;
    precipitation?: Array<number | null>;
    rain?: Array<number | null>;
    snowfall?: Array<number | null>;
    weather_code?: Array<number | null>;
    cloud_cover?: Array<number | null>;
    wind_speed_10m?: Array<number | null>;
    snow_depth?: Array<number | null>;
    is_day?: Array<number | null>;
    freezing_level_height?: Array<number | null>;
  };
  daily?: {
    time?: string[];
    temperature_2m_mean?: Array<number | null>;
    precipitation_sum?: Array<number | null>;
    rain_sum?: Array<number | null>;
    snowfall_sum?: Array<number | null>;
    weather_code?: Array<number | null>;
    wind_speed_10m_max?: Array<number | null>;
  };
}

interface CachedWeatherRecord {
  savedAt: number;
  expiresAt: number | null; // null = immutable historical entry
  snapshot: LiveWeatherSnapshot;
}

const memoryCache = new Map<string, CachedWeatherRecord>();
const inFlightMap = new Map<string, Promise<LiveWeatherSnapshot>>();

function makeAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function finiteOr(v: number | null | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Computes deterministic rain-snow line altitude in meters (`REQ-LIVE-03`):
 * - Priority 1: `clamp(freezing_level_height - 250, 0, 5500)` when finite model level exists.
 * - Priority 2 (Archive fallback): `z_0C = gridElevM + tempGridC / 0.0065`, then `clamp(z_0C - 250, 0, 5500)`.
 */
export function computeRainSnowLineM(
  freezingLevelHeightM: number | null | undefined,
  gridElevM: number,
  tempGridC: number,
): { rainSnowLineM: number; freezingLevelM: number; source: 'model' | 'adiabatic' } {
  if (typeof freezingLevelHeightM === 'number' && Number.isFinite(freezingLevelHeightM)) {
    return {
      freezingLevelM: Math.round(freezingLevelHeightM),
      rainSnowLineM: Math.round(clamp(freezingLevelHeightM - RAIN_SNOW_OFFSET_M, 0, 5500)),
      source: 'model',
    };
  }
  const freezingLevelM = gridElevM + tempGridC / ADIABATIC_LAPSE_RATE;
  return {
    freezingLevelM: Math.round(freezingLevelM),
    rainSnowLineM: Math.round(clamp(freezingLevelM - RAIN_SNOW_OFFSET_M, 0, 5500)),
    source: 'adiabatic',
  };
}

/**
 * Lapse-rate adjusts Open-Meteo 2 m grid temperature to the domain's P50 elevation (`-0.65 °C / 100 m`).
 */
export function adjustTempToElevation(
  tempGridC: number,
  gridElevM: number,
  targetElevM: number,
): number {
  const adjusted = tempGridC - ADIABATIC_LAPSE_RATE * (targetElevM - gridElevM);
  return Math.round(adjusted * 10) / 10;
}

/**
 * Maps WMO weather interpretation code (`0..99`) to Snowline's `WeatherCondition` (`REQ-LIVE-03`).
 */
export function mapWmoCodeToCondition(
  wmoCode: number,
  snowfallCmH = 0,
  rainMmH = 0,
): WeatherCondition {
  const code = Math.round(wmoCode);
  if (code === 0 || code === 1) return 'clear';
  if (code === 2) return 'partly_cloudy';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (
    (code >= 51 && code <= 67) ||
    code === 80 ||
    code === 81 ||
    code === 82
  ) {
    return 'rain';
  }
  if (code === 75 || code === 86) return 'heavy_snow';
  if (code === 71 || code === 73 || code === 77 || code === 85) {
    return snowfallCmH >= 2.5 ? 'heavy_snow' : 'snow';
  }
  if (code === 95 || code === 96 || code === 99) return 'storm';

  // Fallback for non-standard codes
  if (snowfallCmH >= 2.5) return 'heavy_snow';
  if (snowfallCmH > 0.05) return 'snow';
  if (rainMmH > 0.05) return 'rain';
  return 'cloudy';
}

/**
 * Computes normalized precipitation intensity `[0, 1]` for 3D snow/rain particle density (`REQ-LIVE-03`).
 */
export function computePrecipIntensity(
  wmoCode: number,
  snowfallCmH: number,
  rainMmH: number,
  precipMmH: number,
): number {
  const code = Math.round(wmoCode);
  let iWmo = 0.0;
  if (
    code === 55 ||
    code === 57 ||
    code === 65 ||
    code === 67 ||
    code === 75 ||
    code === 82 ||
    code === 86 ||
    code === 95 ||
    code === 96 ||
    code === 99
  ) {
    iWmo = 1.0;
  } else if (code === 53 || code === 63 || code === 73 || code === 81 || code === 85) {
    iWmo = 0.65;
  } else if (
    code === 51 ||
    code === 56 ||
    code === 61 ||
    code === 66 ||
    code === 71 ||
    code === 77 ||
    code === 80
  ) {
    iWmo = 0.35;
  }

  return clamp(Math.max(snowfallCmH / 3.0, rainMmH / 6.0, precipMmH / 6.0, iWmo), 0, 1);
}

/**
 * Resolves the most recent past occurrence of a calendar `(month 1..12, day 1..31)` as `YYYY-MM-DD`,
 * powering 1-click historical winter presets (`Jan 15`, `Feb 15`, `Dec 25`, `REQ-LIVE-01`).
 */
export function getMostRecentPastDateIso(month: number, day: number, now = new Date()): string {
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;
  const curDay = now.getDate();
  const isStrictlyPastThisYear =
    month < curMonth || (month === curMonth && day < curDay);
  const year = isStrictlyPastThisYear ? curYear : curYear - 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Suggests a cohesive `AtmosphereMood` matching a live/historical weather snapshot (`REQ-LIVE-04`).
 */
export function inferMoodFromWeather(snapshot: LiveWeatherSnapshot): AtmosphereMood {
  if (!snapshot.isDay) return 'night_ski';
  if (
    snapshot.condition === 'storm' ||
    snapshot.condition === 'heavy_snow' ||
    snapshot.condition === 'snow' ||
    snapshot.condition === 'rain' ||
    snapshot.condition === 'fog' ||
    snapshot.condition === 'cloudy'
  ) {
    return 'storm_powder';
  }
  return 'bluebird_snow';
}

function formatLocalTodayIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function normalizeDateIso(dateIso: string | null): string | null {
  if (!dateIso) return null;
  const trimmed = dateIso.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  // Selecting today or future falls back to Live Real-Time mode (`REQ-LIVE-01`)
  if (trimmed >= formatLocalTodayIso()) return null;
  return trimmed;
}

function makeCacheKey(lat: number, lon: number, effectiveDateIso: string | null): string {
  const coordKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (effectiveDateIso) {
    return `${STORAGE_PREFIX}hist:v2:${coordKey}:${effectiveDateIso}`;
  }
  return `${STORAGE_PREFIX}live:v2:${coordKey}`;
}

/** Shifts a `YYYY-MM-DD` date string by `deltaDays` using pure UTC arithmetic (DST-safe). */
export function shiftDateIso(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Picks the finite value at `anchorIdx`, or walks backward up to `maxLookback` hours
 * (and finally forward up to `maxLookahead` hours) so sporadic null Open-Meteo hourly slots
 * do not unnecessarily drop snowpack depth to `null`.
 */
function pickRobustHourlyValue(
  series: Array<number | null> | undefined,
  anchorIdx: number,
  maxLookback = 24,
  maxLookahead = 12,
): number | null {
  if (!series || series.length === 0) return null;
  const clamped = Math.max(0, Math.min(series.length - 1, anchorIdx));
  const atAnchor = series[clamped];
  if (typeof atAnchor === 'number' && Number.isFinite(atAnchor)) return atAnchor;

  const minIdx = Math.max(0, clamped - maxLookback);
  for (let i = clamped - 1; i >= minIdx; i--) {
    const v = series[i];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }

  const maxIdx = Math.min(series.length - 1, clamped + maxLookahead);
  for (let i = clamped + 1; i <= maxIdx; i++) {
    const v = series[i];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

/**
 * Sums non-negative finite values over the preceding `windowHours` hourly slots ending at `anchorIdx`
 * (inclusive: `[max(0, anchorIdx - windowHours + 1) .. anchorIdx]`). Returns `null` if no finite
 * samples exist in that window.
 */
export function sumPrecedingHourlyWindow(
  series: Array<number | null> | undefined,
  anchorIdx: number,
  windowHours: number,
): number | null {
  if (!series || series.length === 0 || windowHours <= 0) return null;
  const end = Math.max(0, Math.min(series.length - 1, anchorIdx));
  const start = Math.max(0, end - windowHours + 1);
  let sum = 0;
  let count = 0;
  for (let i = start; i <= end; i++) {
    const v = series[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      sum += Math.max(0, v);
      count++;
    }
  }
  if (count === 0) return null;
  return Math.round(sum * 10) / 10;
}

function readLocalStorageWeather(key: string): CachedWeatherRecord | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedWeatherRecord;
    if (!parsed || !parsed.snapshot) {
      localStorage.removeItem(key);
      return null;
    }
    if (parsed.expiresAt !== null && Date.now() > parsed.expiresAt) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function pruneLocalStorageWeather(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries: Array<{ key: string; savedAt: number }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(STORAGE_PREFIX)) continue;
      try {
        const raw = localStorage.getItem(k);
        const rec = raw ? (JSON.parse(raw) as Partial<CachedWeatherRecord>) : null;
        if (rec?.expiresAt !== null && typeof rec?.expiresAt === 'number' && Date.now() > rec.expiresAt) {
          localStorage.removeItem(k);
          continue;
        }
        entries.push({ key: k, savedAt: typeof rec?.savedAt === 'number' ? rec.savedAt : 0 });
      } catch {
        localStorage.removeItem(k);
      }
    }
    if (entries.length >= MAX_PERSISTED_ENTRIES) {
      entries.sort((a, b) => a.savedAt - b.savedAt);
      const excess = entries.length - MAX_PERSISTED_ENTRIES + 1;
      for (let i = 0; i < excess; i++) {
        localStorage.removeItem(entries[i].key);
      }
    }
  } catch {
    /* ignore */
  }
}

function writeLocalStorageWeather(key: string, record: CachedWeatherRecord): void {
  if (typeof localStorage === 'undefined') return;
  try {
    pruneLocalStorageWeather();
    localStorage.setItem(key, JSON.stringify(record));
  } catch {
    /* degrade silently to memory cache */
  }
}

function adaptSnapshotForTarget(
  base: LiveWeatherSnapshot,
  slug: string,
  lat: number,
  lon: number,
  p50ElevM: number,
  fromCache: boolean,
): LiveWeatherSnapshot {
  return {
    ...base,
    slug,
    lat,
    lon,
    p50ElevM,
    tempP50C: adjustTempToElevation(base.tempGridC, base.gridElevM, p50ElevM),
    fromCache,
  };
}

async function fetchJsonWithTimeout<T>(url: string, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw makeAbortError();
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (signal?.aborted) throw makeAbortError();
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

function parseForecastResponse(
  data: OpenMeteoForecastResponse,
  slug: string,
  lat: number,
  lon: number,
  p50ElevM: number,
): LiveWeatherSnapshot {
  const cur = data.current ?? {};
  const gridElevM = finiteOr(data.elevation, p50ElevM);
  const tempGridC = finiteOr(cur.temperature_2m, 0);
  const precipMmH = Math.max(0, finiteOr(cur.precipitation, 0));
  const rainMmH = Math.max(0, finiteOr(cur.rain, 0));
  const snowfallCmH = Math.max(0, finiteOr(cur.snowfall, 0));
  const wmoCode = finiteOr(cur.weather_code, 0);
  const cloudCoverPct = clamp(finiteOr(cur.cloud_cover, 0), 0, 100);
  const windSpeedKmh = Math.max(0, finiteOr(cur.wind_speed_10m, 0));
  const isDay = cur.is_day === undefined ? true : cur.is_day !== 0;
  const observedAtIso = cur.time ?? new Date().toISOString().slice(0, 16);

  // Match hourly index to current hour (with `past_days=3&forecast_days=1`, fallback to last slot <= current time)
  let hourIdx = 0;
  const times = data.hourly?.time ?? [];
  if (times.length > 0) {
    if (cur.time) {
      const targetHourPrefix = cur.time.slice(0, 13);
      const matched = times.findIndex((t) => t.startsWith(targetHourPrefix));
      if (matched >= 0) {
        hourIdx = matched;
      } else {
        // Pick latest hourly entry <= cur.time
        let latest = 0;
        for (let i = 0; i < times.length; i++) {
          if (times[i] <= cur.time) latest = i;
        }
        hourIdx = latest;
      }
    } else {
      hourIdx = times.length - 1;
    }
  }

  const rawFlh = pickRobustHourlyValue(data.hourly?.freezing_level_height, hourIdx, 3, 3);
  const rawSnowDepthM = pickRobustHourlyValue(data.hourly?.snow_depth, hourIdx, 24, 12);
  const snowDepthCm =
    rawSnowDepthM !== null ? Math.max(0, Math.round(rawSnowDepthM * 100)) : null;
  const freshSnow24hCm = sumPrecedingHourlyWindow(data.hourly?.snowfall, hourIdx, 24);
  const freshSnow72hCm = sumPrecedingHourlyWindow(data.hourly?.snowfall, hourIdx, 72);

  const { rainSnowLineM, freezingLevelM, source } = computeRainSnowLineM(
    rawFlh,
    gridElevM,
    tempGridC,
  );
  const condition = mapWmoCodeToCondition(wmoCode, snowfallCmH, rainMmH);
  const precipIntensity = computePrecipIntensity(wmoCode, snowfallCmH, rainMmH, precipMmH);

  return {
    slug,
    mode: 'live' as LiveWeatherMode,
    dateIso: null,
    observedAtIso,
    fetchedAtMs: Date.now(),
    lat,
    lon,
    gridElevM,
    p50ElevM,
    tempGridC: Math.round(tempGridC * 10) / 10,
    tempP50C: adjustTempToElevation(tempGridC, gridElevM, p50ElevM),
    freezingLevelM,
    freezingLevelSource: source,
    rainSnowLineM,
    wmoCode,
    condition,
    precipMmH: Math.round(precipMmH * 100) / 100,
    rainMmH: Math.round(rainMmH * 100) / 100,
    snowfallCmH: Math.round(snowfallCmH * 100) / 100,
    precipIntensity: Math.round(precipIntensity * 1000) / 1000,
    cloudCoverPct: Math.round(cloudCoverPct),
    windSpeedKmh: Math.round(windSpeedKmh * 10) / 10,
    snowDepthCm,
    freshSnow24hCm,
    freshSnow72hCm,
    isDay,
    dailySnowfallSumCm: null,
    dailyRainSumMm: null,
    fromCache: false,
  };
}

function parseArchiveResponse(
  data: OpenMeteoArchiveResponse,
  slug: string,
  lat: number,
  lon: number,
  p50ElevM: number,
  dateIso: string,
): LiveWeatherSnapshot {
  const gridElevM = finiteOr(data.elevation, p50ElevM);
  const times = data.hourly?.time ?? [];
  let idx = times.findIndex((t) => t.startsWith(`${dateIso}T12:`));
  if (idx < 0) {
    // Fallback to last hour on `dateIso`, or last available hour
    for (let i = times.length - 1; i >= 0; i--) {
      if (times[i].startsWith(dateIso)) {
        idx = i;
        break;
      }
    }
    if (idx < 0) idx = Math.max(0, times.length - 1);
  }

  // Locate target `dateIso` inside the multi-day `daily` arrays (`start_date = date - 3d .. date`)
  const dailyTimes = data.daily?.time ?? [];
  let dailyIdx = dailyTimes.indexOf(dateIso);
  if (dailyIdx < 0) dailyIdx = Math.max(0, dailyTimes.length - 1);

  const dailyTemp = data.daily?.temperature_2m_mean?.[dailyIdx];
  const dailyPrecip = data.daily?.precipitation_sum?.[dailyIdx];
  const dailyRain = data.daily?.rain_sum?.[dailyIdx];
  const dailySnow = data.daily?.snowfall_sum?.[dailyIdx];
  const dailyWmo = data.daily?.weather_code?.[dailyIdx];
  const dailyWind = data.daily?.wind_speed_10m_max?.[dailyIdx];

  const tempGridC = finiteOr(data.hourly?.temperature_2m?.[idx], finiteOr(dailyTemp, 0));
  let precipMmH = Math.max(0, finiteOr(data.hourly?.precipitation?.[idx], 0));
  let rainMmH = Math.max(0, finiteOr(data.hourly?.rain?.[idx], 0));
  let snowfallCmH = Math.max(0, finiteOr(data.hourly?.snowfall?.[idx], 0));
  let wmoCode = finiteOr(data.hourly?.weather_code?.[idx], finiteOr(dailyWmo, 0));
  const cloudCoverPct = clamp(finiteOr(data.hourly?.cloud_cover?.[idx], 0), 0, 100);
  const windSpeedKmh = Math.max(
    0,
    finiteOr(data.hourly?.wind_speed_10m?.[idx], finiteOr(dailyWind, 0)),
  );
  const isDayRaw = data.hourly?.is_day?.[idx];
  const isDay = isDayRaw === null || isDayRaw === undefined ? true : isDayRaw !== 0;

  const dailySnowfallSumCm =
    typeof dailySnow === 'number' && Number.isFinite(dailySnow) ? Math.max(0, dailySnow) : null;
  const dailyRainSumMm =
    typeof dailyRain === 'number' && Number.isFinite(dailyRain) ? Math.max(0, dailyRain) : null;
  const dailyPrecipSumMm =
    typeof dailyPrecip === 'number' && Number.isFinite(dailyPrecip)
      ? Math.max(0, dailyPrecip)
      : null;

  // Blend midday hourly with daily totals so historical storm/snow days render particles reliably (`REQ-LIVE-02`)
  if (snowfallCmH < 0.05 && dailySnowfallSumCm !== null && dailySnowfallSumCm >= 0.5) {
    snowfallCmH = dailySnowfallSumCm / 12;
  }
  if (rainMmH < 0.05 && dailyRainSumMm !== null && dailyRainSumMm >= 1.0) {
    rainMmH = dailyRainSumMm / 12;
  }
  if (precipMmH < 0.05 && dailyPrecipSumMm !== null && dailyPrecipSumMm >= 1.0) {
    precipMmH = dailyPrecipSumMm / 12;
  }
  if (wmoCode < 50 && typeof dailyWmo === 'number' && Number.isFinite(dailyWmo) && dailyWmo >= 51) {
    wmoCode = dailyWmo;
  }

  const rawFlh = pickRobustHourlyValue(data.hourly?.freezing_level_height, idx, 3, 3);
  const rawSnowDepthM = pickRobustHourlyValue(data.hourly?.snow_depth, idx, 24, 11);
  const snowDepthCm =
    rawSnowDepthM !== null ? Math.max(0, Math.round(rawSnowDepthM * 100)) : null;

  const hourly24h = sumPrecedingHourlyWindow(data.hourly?.snowfall, idx, 24);
  const hourly72h = sumPrecedingHourlyWindow(data.hourly?.snowfall, idx, 72);
  const freshSnow24hCm =
    hourly24h !== null
      ? hourly24h
      : dailySnowfallSumCm !== null
        ? Math.round(dailySnowfallSumCm * 10) / 10
        : null;
  let freshSnow72hCm = hourly72h;
  if (freshSnow72hCm === null && data.daily?.snowfall_sum) {
    const startD = Math.max(0, dailyIdx - 2);
    let sum3d = 0;
    let cnt3d = 0;
    for (let d = startD; d <= dailyIdx; d++) {
      const v = data.daily.snowfall_sum[d];
      if (typeof v === 'number' && Number.isFinite(v)) {
        sum3d += Math.max(0, v);
        cnt3d++;
      }
    }
    if (cnt3d > 0) freshSnow72hCm = Math.round(sum3d * 10) / 10;
  }

  const { rainSnowLineM, freezingLevelM, source } = computeRainSnowLineM(
    rawFlh,
    gridElevM,
    tempGridC,
  );
  const condition = mapWmoCodeToCondition(wmoCode, snowfallCmH, rainMmH);
  const precipIntensity = computePrecipIntensity(wmoCode, snowfallCmH, rainMmH, precipMmH);

  return {
    slug,
    mode: 'historical' as LiveWeatherMode,
    dateIso,
    observedAtIso: times[idx] ?? `${dateIso}T12:00`,
    fetchedAtMs: Date.now(),
    lat,
    lon,
    gridElevM,
    p50ElevM,
    tempGridC: Math.round(tempGridC * 10) / 10,
    tempP50C: adjustTempToElevation(tempGridC, gridElevM, p50ElevM),
    freezingLevelM,
    freezingLevelSource: source,
    rainSnowLineM,
    wmoCode,
    condition,
    precipMmH: Math.round(precipMmH * 100) / 100,
    rainMmH: Math.round(rainMmH * 100) / 100,
    snowfallCmH: Math.round(snowfallCmH * 100) / 100,
    precipIntensity: Math.round(precipIntensity * 1000) / 1000,
    cloudCoverPct: Math.round(cloudCoverPct),
    windSpeedKmh: Math.round(windSpeedKmh * 10) / 10,
    snowDepthCm,
    freshSnow24hCm,
    freshSnow72hCm,
    isDay,
    dailySnowfallSumCm:
      dailySnowfallSumCm !== null ? Math.round(dailySnowfallSumCm * 10) / 10 : null,
    dailyRainSumMm: dailyRainSumMm !== null ? Math.round(dailyRainSumMm * 10) / 10 : null,
    fromCache: false,
  };
}

/**
 * Fetches live real-time weather (`dateIso = null`) or historical archive weather (`YYYY-MM-DD`)
 * for a single ski domain from Open-Meteo (`REQ-LIVE-02..05`).
 */
export async function fetchDomainWeather(
  slug: string,
  lat: number,
  lon: number,
  p50ElevM: number,
  dateIso: string | null,
  signal?: AbortSignal,
): Promise<LiveWeatherSnapshot> {
  if (signal?.aborted) throw makeAbortError();

  const effectiveDate = normalizeDateIso(dateIso);
  const cacheKey = makeCacheKey(lat, lon, effectiveDate);

  // Tier 1: Memory cache
  const memHit = memoryCache.get(cacheKey);
  if (memHit && (memHit.expiresAt === null || Date.now() <= memHit.expiresAt)) {
    return adaptSnapshotForTarget(memHit.snapshot, slug, lat, lon, p50ElevM, true);
  }

  // Tier 2: localStorage cache
  const lsHit = readLocalStorageWeather(cacheKey);
  if (lsHit) {
    memoryCache.set(cacheKey, lsHit);
    return adaptSnapshotForTarget(lsHit.snapshot, slug, lat, lon, p50ElevM, true);
  }

  let shared = inFlightMap.get(cacheKey);
  if (!shared) {
    shared = (async (): Promise<LiveWeatherSnapshot> => {
      try {
        let snapshot: LiveWeatherSnapshot;
        if (effectiveDate) {
          const startDate = shiftDateIso(effectiveDate, -3);
          const url =
            `${OPEN_METEO_ARCHIVE_URL}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
            `&start_date=${startDate}&end_date=${effectiveDate}` +
            `&hourly=temperature_2m,precipitation,rain,snowfall,weather_code,cloud_cover,wind_speed_10m,snow_depth,is_day` +
            `&daily=temperature_2m_mean,precipitation_sum,rain_sum,snowfall_sum,weather_code,wind_speed_10m_max` +
            `&timezone=auto`;
          const data = await fetchJsonWithTimeout<OpenMeteoArchiveResponse>(url, signal);
          snapshot = parseArchiveResponse(data, slug, lat, lon, p50ElevM, effectiveDate);
        } else {
          const url =
            `${OPEN_METEO_FORECAST_URL}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
            `&current=temperature_2m,precipitation,rain,snowfall,weather_code,cloud_cover,wind_speed_10m,is_day` +
            `&hourly=freezing_level_height,snow_depth,snowfall&past_days=3&forecast_days=1&timezone=auto`;
          const data = await fetchJsonWithTimeout<OpenMeteoForecastResponse>(url, signal);
          snapshot = parseForecastResponse(data, slug, lat, lon, p50ElevM);
        }

        const now = Date.now();
        const record: CachedWeatherRecord = {
          savedAt: now,
          expiresAt: effectiveDate ? null : now + LIVE_WEATHER_TTL_MS,
          snapshot,
        };
        memoryCache.set(cacheKey, record);
        writeLocalStorageWeather(cacheKey, record);
        return snapshot;
      } finally {
        inFlightMap.delete(cacheKey);
      }
    })();
    inFlightMap.set(cacheKey, shared);
  }

  const resolved = await (signal
    ? new Promise<LiveWeatherSnapshot>((resolve, reject) => {
        if (signal.aborted) {
          reject(makeAbortError());
          return;
        }
        const onAbort = () => reject(makeAbortError());
        signal.addEventListener('abort', onAbort, { once: true });
        shared!.then(
          (res) => {
            signal.removeEventListener('abort', onAbort);
            resolve(res);
          },
          (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      })
    : shared);

  return adaptSnapshotForTarget(resolved, slug, lat, lon, p50ElevM, resolved.fromCache);
}

/**
 * Fetches live or historical weather for multiple ski domains in parallel (up to 4 on `/compare-3d`).
 * Domains that fail gracefully omit their entry without aborting sibling resorts.
 */
export async function fetchBatchDomainWeather(
  targets: WeatherDomainTarget[],
  dateIso: string | null,
  signal?: AbortSignal,
): Promise<Map<string, LiveWeatherSnapshot>> {
  if (signal?.aborted) throw makeAbortError();
  const out = new Map<string, LiveWeatherSnapshot>();
  if (targets.length === 0) return out;

  const settled = await Promise.allSettled(
    targets.map((t) => fetchDomainWeather(t.slug, t.lat, t.lon, t.p50ElevM, dateIso, signal)),
  );
  if (signal?.aborted) throw makeAbortError();

  for (let i = 0; i < settled.length; i++) {
    const res = settled[i];
    if (res.status === 'fulfilled') {
      out.set(targets[i].slug, res.value);
    }
  }
  return out;
}

/** Clears memory and localStorage weather caches (useful for tests or manual refresh). */
export function clearWeatherCache(): void {
  memoryCache.clear();
  inFlightMap.clear();
  if (typeof localStorage !== 'undefined') {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) toRemove.push(k);
      }
      for (const k of toRemove) localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  }
}
