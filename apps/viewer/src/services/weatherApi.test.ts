// Vitest suite for `services/weatherApi.ts` (`REQ-LIVE-02..05`):
// Verifies deterministic rain-snow line derivation (model freezing level & adiabatic fallback),
// P50 lapse-rate temperature adjustment, full WMO weather code mapping, precipitation intensity,
// 15-min live TTL vs immutable historical cache, and parallel multi-resort batching.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LIVE_WEATHER_TTL_MS,
  OPEN_METEO_ARCHIVE_URL,
  OPEN_METEO_FORECAST_URL,
  adjustTempToElevation,
  clearWeatherCache,
  computePrecipIntensity,
  computeRainSnowLineM,
  fetchBatchDomainWeather,
  fetchDomainWeather,
  getMostRecentPastDateIso,
  inferMoodFromWeather,
  mapWmoCodeToCondition,
  shiftDateIso,
  sumPrecedingHourlyWindow,
} from './weatherApi';

describe('REQ-LIVE-03 deterministic rain-snow line, P50 temp & WMO mapping', () => {
  it('computes rainSnowLineM from model freezing_level_height - 250 m and clamps to [0, 5500]', () => {
    expect(computeRainSnowLineM(2100, 1500, 3)).toEqual({
      freezingLevelM: 2100,
      rainSnowLineM: 1850,
      source: 'model',
    });
    expect(computeRainSnowLineM(150, 1000, -5)).toEqual({
      freezingLevelM: 150,
      rainSnowLineM: 0,
      source: 'model',
    });
    expect(computeRainSnowLineM(6200, 2000, 25)).toEqual({
      freezingLevelM: 6200,
      rainSnowLineM: 5500,
      source: 'model',
    });
  });

  it('derives adiabatic rainSnowLineM = gridElev + temp / 0.0065 - 250 m when freezing level is absent', () => {
    // gridElev = 1500 m, temp = +6.5 °C -> freezing level = 1500 + 1000 = 2500 m -> LPN = 2250 m
    expect(computeRainSnowLineM(null, 1500, 6.5)).toEqual({
      freezingLevelM: 2500,
      rainSnowLineM: 2250,
      source: 'adiabatic',
    });
    // Sub-freezing grid: gridElev = 2000 m, temp = -3.25 °C -> freezing = 1500 m -> LPN = 1250 m
    expect(computeRainSnowLineM(undefined, 2000, -3.25)).toEqual({
      freezingLevelM: 1500,
      rainSnowLineM: 1250,
      source: 'adiabatic',
    });
  });

  it('adjusts 2m grid temperature to domain P50 elevation at -0.65 °C / 100 m', () => {
    // 1000 m higher -> -6.5 °C cooler
    expect(adjustTempToElevation(4.0, 1400, 2400)).toBeCloseTo(-2.5, 5);
    // 500 m lower -> +3.25 °C warmer (rounded to 0.1 °C -> 3.3)
    expect(adjustTempToElevation(-2.0, 2000, 1500)).toBeCloseTo(1.3, 5);
  });

  it('maps complete WMO weather code range 0..99 cleanly to WeatherCondition', () => {
    expect(mapWmoCodeToCondition(0)).toBe('clear');
    expect(mapWmoCodeToCondition(1)).toBe('clear');
    expect(mapWmoCodeToCondition(2)).toBe('partly_cloudy');
    expect(mapWmoCodeToCondition(3)).toBe('cloudy');
    expect(mapWmoCodeToCondition(45)).toBe('fog');
    expect(mapWmoCodeToCondition(48)).toBe('fog');
    expect(mapWmoCodeToCondition(51)).toBe('rain');
    expect(mapWmoCodeToCondition(63)).toBe('rain');
    expect(mapWmoCodeToCondition(80)).toBe('rain');
    expect(mapWmoCodeToCondition(71, 0.5)).toBe('snow');
    expect(mapWmoCodeToCondition(73, 1.5)).toBe('snow');
    expect(mapWmoCodeToCondition(73, 3.0)).toBe('heavy_snow');
    expect(mapWmoCodeToCondition(75)).toBe('heavy_snow');
    expect(mapWmoCodeToCondition(86)).toBe('heavy_snow');
    expect(mapWmoCodeToCondition(95)).toBe('storm');
    expect(mapWmoCodeToCondition(99)).toBe('storm');
  });

  it('scales precipitation intensity cleanly in [0, 1]', () => {
    expect(computePrecipIntensity(0, 0, 0, 0)).toBe(0);
    expect(computePrecipIntensity(71, 0.3, 0, 0.3)).toBeCloseTo(0.35, 5);
    expect(computePrecipIntensity(73, 2.4, 0, 2.4)).toBeCloseTo(0.8, 5);
    expect(computePrecipIntensity(75, 5.0, 0, 5.0)).toBe(1.0);
    expect(computePrecipIntensity(61, 0, 3.0, 3.0)).toBeCloseTo(0.5, 5);
  });

  it('resolves most recent past winter preset date accurately', () => {
    const june = new Date(2026, 5, 10); // June 10, 2026
    expect(getMostRecentPastDateIso(1, 15, june)).toBe('2026-01-15');
    expect(getMostRecentPastDateIso(2, 15, june)).toBe('2026-02-15');
    expect(getMostRecentPastDateIso(12, 25, june)).toBe('2025-12-25');

    const jan10 = new Date(2026, 0, 10); // Jan 10, 2026
    expect(getMostRecentPastDateIso(1, 15, jan10)).toBe('2025-01-15');
    expect(getMostRecentPastDateIso(12, 25, jan10)).toBe('2025-12-25');
  });
});

describe('REQ-LIVE-02 & REQ-LIVE-05 Open-Meteo Forecast/Archive fetching & caching', () => {
  beforeEach(() => {
    clearWeatherCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearWeatherCache();
  });

  it('parses live Forecast response with past_days=3 snowpack depth & 24h/72h fresh snow, applies 15-min TTL cache, and expires after 15 min', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-10T11:30:00Z'));

    // Build 96 hourly timestamps (Feb 07..Feb 10) matching `past_days=3&forecast_days=1`
    const dates = ['2026-02-07', '2026-02-08', '2026-02-09', '2026-02-10'];
    const times: string[] = [];
    for (const d of dates) {
      for (let h = 0; h < 24; h++) {
        times.push(`${d}T${String(h).padStart(2, '0')}:00`);
      }
    }
    // Current hour is `2026-02-10T12:00` -> index 3*24 + 12 = 84
    const curIdx = 84;
    const flh: Array<number | null> = times.map(() => 1900);
    flh[curIdx] = 1820;
    // Simulate null at current hour `84`, latest non-null at `83` = 1.25 m -> must pick 125 cm!
    const snowDepth: Array<number | null> = times.map(() => 1.1);
    snowDepth[curIdx - 1] = 1.25;
    snowDepth[curIdx] = null;
    // Put 0.5 cm/h in the preceding 24h window (`61..84` -> 12.0 cm) and 0.25 cm/h in `13..60` (`48 * 0.25 = 12.0 cm` -> 72h = 24.0 cm)
    const hourlySnowfall: Array<number | null> = times.map((_, i) => {
      if (i >= curIdx - 23 && i <= curIdx) return 0.5;
      if (i >= curIdx - 71 && i < curIdx - 23) return 0.25;
      return 10.0; // outside 72h window — must NOT be included!
    });

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      expect(u).toContain(OPEN_METEO_FORECAST_URL);
      expect(u).toContain('past_days=3');
      expect(u).toContain('hourly=freezing_level_height,snow_depth,snowfall');
      return new Response(
        JSON.stringify({
          elevation: 1600,
          current: {
            time: '2026-02-10T12:15',
            temperature_2m: 1.5,
            precipitation: 1.8,
            rain: 0.0,
            snowfall: 1.8,
            weather_code: 73,
            cloud_cover: 95,
            wind_speed_10m: 22.4,
            is_day: 1,
          },
          hourly: {
            time: times,
            freezing_level_height: flh,
            snow_depth: snowDepth,
            snowfall: hourlySnowfall,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await fetchDomainWeather('les-trois-vallees-fr', 45.35, 6.58, 2200, null);
    expect(first.mode).toBe('live');
    expect(first.fromCache).toBe(false);
    expect(first.freezingLevelSource).toBe('model');
    expect(first.freezingLevelM).toBe(1820);
    expect(first.rainSnowLineM).toBe(1570); // 1820 - 250
    expect(first.tempP50C).toBeCloseTo(1.5 - 0.0065 * (2200 - 1600), 1); // -2.4 °C
    expect(first.snowDepthCm).toBe(125); // robustly fell back to hour 83 (1.25 m -> 125 cm)
    expect(first.freshSnow24hCm).toBeCloseTo(12.0, 5);
    expect(first.freshSnow72hCm).toBeCloseTo(24.0, 5);
    expect(first.condition).toBe('snow');
    expect(first.isDay).toBe(true);
    expect(inferMoodFromWeather(first)).toBe('storm_powder');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Within 15 min -> served from cache
    vi.advanceTimersByTime(10 * 60 * 1000);
    const cached = await fetchDomainWeather('les-trois-vallees-fr', 45.35, 6.58, 2200, null);
    expect(cached.fromCache).toBe(true);
    expect(cached.freshSnow24hCm).toBeCloseTo(12.0, 5);
    expect(cached.freshSnow72hCm).toBeCloseTo(24.0, 5);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 15 min TTL -> re-fetched cleanly
    vi.advanceTimersByTime(LIVE_WEATHER_TTL_MS);
    const refreshed = await fetchDomainWeather('les-trois-vallees-fr', 45.35, 6.58, 2200, null);
    expect(refreshed.fromCache).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('parses historical Archive response with 3-day lookback fresh snow, adiabatic LPN & immutable cache', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T12:00:00Z'));

    expect(shiftDateIso('2025-01-15', -3)).toBe('2025-01-12');
    expect(shiftDateIso('2025-01-02', -3)).toBe('2024-12-30');
    expect(sumPrecedingHourlyWindow([1, null, 2, 3], 3, 3)).toBe(5);

    const days = ['2025-01-12', '2025-01-13', '2025-01-14', '2025-01-15'];
    const hours: string[] = [];
    for (const d of days) {
      for (let h = 0; h < 24; h++) {
        hours.push(`${d}T${String(h).padStart(2, '0')}:00`);
      }
    }
    const middayIdx = 3 * 24 + 12; // 2025-01-15T12:00 -> index 84
    const temps = hours.map(() => -3.0);
    const zeros = hours.map(() => 0);
    const hourlySnow = hours.map((_, i) => {
      // 1.0 cm/h for 10h inside preceding 24h (`75..84` -> 10 cm) + 0.5 cm/h for 20h inside 24..72h (`40..59` -> +10 cm = 20 cm total 72h)
      if (i >= 75 && i <= 84) return 1.0;
      if (i >= 40 && i <= 59) return 0.5;
      return 0;
    });
    // Midday hourly snow_depth null -> walks back to 11:00 = 1.6 m -> 160 cm
    const snowDepths: Array<number | null> = hours.map(() => 1.6);
    snowDepths[middayIdx] = null;

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      expect(u).toContain(OPEN_METEO_ARCHIVE_URL);
      expect(u).toContain('start_date=2025-01-12');
      expect(u).toContain('end_date=2025-01-15');
      return new Response(
        JSON.stringify({
          elevation: 1800,
          hourly: {
            time: hours,
            temperature_2m: temps,
            precipitation: zeros,
            rain: zeros,
            snowfall: hourlySnow,
            weather_code: hours.map(() => 3),
            cloud_cover: hours.map(() => 85),
            wind_speed_10m: hours.map(() => 18),
            snow_depth: snowDepths,
            is_day: hours.map((_, i) => (i % 24 >= 8 && i % 24 <= 17 ? 1 : 0)),
          },
          daily: {
            time: days,
            temperature_2m_mean: [-5.0, -4.5, -4.2, -4.0],
            precipitation_sum: [2.0, 5.0, 8.0, 18.0],
            rain_sum: [0.0, 0.0, 0.0, 0.0],
            snowfall_sum: [2.0, 6.0, 10.0, 24.0],
            weather_code: [3, 71, 73, 75],
            wind_speed_10m_max: [15.0, 20.0, 25.0, 32.0],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const hist = await fetchDomainWeather('zermatt', 45.98, 7.75, 2588, '2025-01-15');
    expect(hist.mode).toBe('historical');
    expect(hist.dateIso).toBe('2025-01-15');
    expect(hist.freezingLevelSource).toBe('adiabatic');
    // 1800 + (-3.0 / 0.0065) = 1338.46 -> LPN = 1088 m
    expect(hist.rainSnowLineM).toBe(1088);
    expect(hist.snowfallCmH).toBeCloseTo(1.0, 2);
    expect(hist.condition).toBe('heavy_snow');
    expect(hist.dailySnowfallSumCm).toBe(24.0);
    expect(hist.snowDepthCm).toBe(160);
    expect(hist.freshSnow24hCm).toBeCloseTo(10.0, 5);
    expect(hist.freshSnow72hCm).toBeCloseTo(20.0, 5);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Advance 30 days: historical entry MUST remain immutable in cache!
    vi.advanceTimersByTime(30 * 24 * 60 * 60 * 1000);
    const histAgain = await fetchDomainWeather('zermatt', 45.98, 7.75, 2588, '2025-01-15');
    expect(histAgain.fromCache).toBe(true);
    expect(histAgain.freshSnow72hCm).toBeCloseTo(20.0, 5);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fetchBatchDomainWeather resolves successful domains in parallel even if one fails', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('latitude=42.86')) {
        return new Response('Rate limited', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          elevation: 1500,
          current: {
            time: '2026-02-10T12:00',
            temperature_2m: 0.0,
            precipitation: 0,
            rain: 0,
            snowfall: 0,
            weather_code: 0,
            cloud_cover: 5,
            wind_speed_10m: 8,
            is_day: 1,
          },
          hourly: {
            time: ['2026-02-10T12:00'],
            freezing_level_height: [1600],
            snow_depth: [0.9],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const results = await fetchBatchDomainWeather(
      [
        { slug: 'les-trois-vallees-fr', lat: 45.35, lon: 6.58, p50ElevM: 2100 },
        { slug: 'niseko-united-jp', lat: 42.86, lon: 140.7, p50ElevM: 600 },
        { slug: 'vail-us', lat: 39.61, lon: -106.35, p50ElevM: 2950 },
      ],
      null,
    );

    expect(results.size).toBe(2);
    expect(results.has('les-trois-vallees-fr')).toBe(true);
    expect(results.has('vail-us')).toBe(true);
    expect(results.has('niseko-united-jp')).toBe(false);
    expect(inferMoodFromWeather(results.get('vail-us')!)).toBe('bluebird_snow');
  });
});
