// Vitest suite for `services/weatherApi.ts` (`REQ-LIVE-02..05`):
// Verifies deterministic rain-snow line derivation (model freezing level & adiabatic fallback),
// P50 lapse-rate temperature adjustment, full WMO weather code mapping, precipitation intensity,
// 15-min live TTL vs immutable historical cache, and parallel multi-resort batching.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SnowClimatology } from '../types';
import {
  LIVE_FORECAST_MODELS,
  LIVE_WEATHER_TTL_MS,
  OPEN_METEO_ARCHIVE_URL,
  OPEN_METEO_FORECAST_URL,
  TWILIGHT_WINDOW_MIN,
  adjustTempToElevation,
  clearWeatherCache,
  computeIsLocalTwilight,
  computePrecipIntensity,
  computeRainSnowLineM,
  computeRobustSnowDepthM,
  fetchBatchDomainWeather,
  fetchBatchWinterAverageClimate,
  fetchDomainWeather,
  fetchWinterAverageClimate,
  getLastWinterDatePresets,
  getMostRecentPastDateIso,
  getThreeWinterArchiveRange,
  inferMoodFromWeather,
  mapWmoCodeToCondition,
  parseForecastResponse,
  resolveSceneAtmosphereMood,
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
      expect(u).toContain(`models=${LIVE_FORECAST_MODELS}`);
      expect(u).toContain('past_days=3');
      expect(u).toContain('hourly=freezing_level_height,snow_depth,snowfall');
      expect(u).toContain('daily=snowfall_sum,rain_sum,sunrise,sunset');
      expect(u).toContain('timezone=auto');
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

describe('REQ-LIVE-07 local solar twilight detection & per-diorama automatic mood derivation', () => {
  beforeEach(() => {
    clearWeatherCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearWeatherCache();
  });

  it('detects ±45 min local sunrise/sunset twilight accurately across wall-clock timestamps', () => {
    expect(TWILIGHT_WINDOW_MIN).toBe(45);
    const sunrises = ['2026-02-10T07:50'];
    const sunsets = ['2026-02-10T17:55'];

    // Within ±45 min of sunrise or sunset -> twilight
    expect(computeIsLocalTwilight('2026-02-10T07:05', sunrises, sunsets)).toBe(true); // -45 min
    expect(computeIsLocalTwilight('2026-02-10T08:15', sunrises, sunsets)).toBe(true); // +25 min
    expect(computeIsLocalTwilight('2026-02-10T17:30', sunrises, sunsets)).toBe(true); // -25 min
    expect(computeIsLocalTwilight('2026-02-10T18:40', sunrises, sunsets)).toBe(true); // +45 min

    // Outside ±45 min -> not twilight
    expect(computeIsLocalTwilight('2026-02-10T07:04', sunrises, sunsets)).toBe(false);
    expect(computeIsLocalTwilight('2026-02-10T12:30', sunrises, sunsets)).toBe(false);
    expect(computeIsLocalTwilight('2026-02-10T18:41', sunrises, sunsets)).toBe(false);
    expect(computeIsLocalTwilight('2026-02-10T23:15', sunrises, sunsets)).toBe(false);
  });

  it('derives independent bluebird_snow, alpenglow, night_ski, and storm_powder moods across global timezones', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      expect(u).toContain('daily=snowfall_sum,rain_sum,sunrise,sunset');
      expect(u).toContain('timezone=auto');

      // 1. Europe (Les 3 Vallées): midday clear sky -> bluebird_snow
      if (u.includes('latitude=45.35')) {
        return new Response(
          JSON.stringify({
            elevation: 1800,
            current: {
              time: '2026-02-10T13:15',
              temperature_2m: -1.0,
              precipitation: 0,
              rain: 0,
              snowfall: 0,
              weather_code: 0,
              cloud_cover: 15,
              wind_speed_10m: 10,
              is_day: 1,
            },
            hourly: { time: ['2026-02-10T13:00'], freezing_level_height: [1700], snow_depth: [1.2] },
            daily: {
              time: ['2026-02-10'],
              sunrise: ['2026-02-10T07:48'],
              sunset: ['2026-02-10T17:56'],
              snowfall_sum: [0],
              rain_sum: [0],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // 2. Japan (Niseko): 20 min after local sunset -> twilight alpenglow (even when is_day=0!)
      if (u.includes('latitude=42.86')) {
        return new Response(
          JSON.stringify({
            elevation: 450,
            current: {
              time: '2026-02-10T17:18',
              temperature_2m: -4.5,
              precipitation: 0,
              rain: 0,
              snowfall: 0,
              weather_code: 1,
              cloud_cover: 20,
              wind_speed_10m: 14,
              is_day: 0,
            },
            hourly: { time: ['2026-02-10T17:00'], freezing_level_height: [200], snow_depth: [2.1] },
            daily: {
              time: ['2026-02-10'],
              sunrise: ['2026-02-10T06:42'],
              sunset: ['2026-02-10T16:58'],
              snowfall_sum: [6],
              rain_sum: [0],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // 3. Canada (Whistler): 03:15 local deep night with active snowfall -> night_ski (snow particles separate!)
      if (u.includes('latitude=50.11')) {
        return new Response(
          JSON.stringify({
            elevation: 1100,
            current: {
              time: '2026-02-10T03:15',
              temperature_2m: -2.0,
              precipitation: 1.5,
              rain: 0,
              snowfall: 1.5,
              weather_code: 73,
              cloud_cover: 100,
              wind_speed_10m: 18,
              is_day: 0,
            },
            hourly: { time: ['2026-02-10T03:00'], freezing_level_height: [900], snow_depth: [1.8] },
            daily: {
              time: ['2026-02-10'],
              sunrise: ['2026-02-10T07:32'],
              sunset: ['2026-02-10T17:20'],
              snowfall_sum: [14],
              rain_sum: [0],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // 4. Switzerland (Zermatt): daytime heavily overcast (cloudCoverPct = 85 >= 80) -> storm_powder
      return new Response(
        JSON.stringify({
          elevation: 2400,
          current: {
            time: '2026-02-10T13:15',
            temperature_2m: -3.5,
            precipitation: 0,
            rain: 0,
            snowfall: 0,
            weather_code: 3,
            cloud_cover: 85,
            wind_speed_10m: 26,
            is_day: 1,
          },
          hourly: { time: ['2026-02-10T13:00'], freezing_level_height: [1900], snow_depth: [1.7] },
          daily: {
            time: ['2026-02-10'],
            sunrise: ['2026-02-10T07:42'],
            sunset: ['2026-02-10T17:50'],
            snowfall_sum: [2],
            rain_sum: [0],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const batch = await fetchBatchDomainWeather(
      [
        { slug: 'les-trois-vallees-fr', lat: 45.35, lon: 6.58, p50ElevM: 2100 },
        { slug: 'niseko-united-jp', lat: 42.86, lon: 140.7, p50ElevM: 600 },
        { slug: 'whistler-blackcomb-ca', lat: 50.11, lon: -122.95, p50ElevM: 1550 },
        { slug: 'zermatt-breuil-cervinia-ch', lat: 45.98, lon: 7.75, p50ElevM: 2600 },
      ],
      null,
    );

    const fr = batch.get('les-trois-vallees-fr')!;
    const jp = batch.get('niseko-united-jp')!;
    const ca = batch.get('whistler-blackcomb-ca')!;
    const ch = batch.get('zermatt-breuil-cervinia-ch')!;

    expect(fr.isDay).toBe(true);
    expect(fr.isTwilight).toBe(false);
    expect(inferMoodFromWeather(fr)).toBe('bluebird_snow');

    expect(jp.isDay).toBe(false);
    expect(jp.isTwilight).toBe(true);
    expect(inferMoodFromWeather(jp)).toBe('alpenglow');

    expect(ca.isDay).toBe(false);
    expect(ca.isTwilight).toBe(false);
    expect(ca.condition).toBe('snow');
    expect(inferMoodFromWeather(ca)).toBe('night_ski');

    expect(ch.isDay).toBe(true);
    expect(ch.isTwilight).toBe(false);
    expect(ch.cloudCoverPct).toBe(85);
    expect(inferMoodFromWeather(ch)).toBe('storm_powder');

    // Historical midday snapshots never trigger live twilight alpenglow
    expect(
      inferMoodFromWeather({ ...jp, mode: 'historical', dateIso: '2026-01-15', isDay: true, isTwilight: true }),
    ).toBe('bluebird_snow');
  });
});

describe('REQ-LIVE-08 Winter Average Climatology (pack_era5 & Open-Meteo NH/SH) & Last Winter Presets', () => {
  beforeEach(() => {
    clearWeatherCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearWeatherCache();
  });

  it('computes exact Last Winter date presets (Dec 15, Jan 15, Feb 15, Mar 15) strictly in the past', () => {
    expect(getLastWinterDatePresets(new Date(2026, 5, 15))).toEqual({
      dec15: '2025-12-15',
      jan15: '2026-01-15',
      feb15: '2026-02-15',
      mar15: '2026-03-15',
    });
    expect(getLastWinterDatePresets(new Date(2026, 1, 20))).toEqual({
      dec15: '2025-12-15',
      jan15: '2026-01-15',
      feb15: '2026-02-15',
      mar15: '2025-03-15',
    });
  });

  it('selects hemisphere-aware 3-winter archive ranges (Dec–Mar NH vs Jun–Sep SH)', () => {
    const nh = getThreeWinterArchiveRange(45.35, new Date(2026, 5, 15));
    expect(nh.startDate).toBe('2023-12-01');
    expect(nh.endDate).toBe('2026-03-31');
    expect(Array.from(nh.winterMonths)).toEqual([12, 1, 2, 3]);
    expect(nh.seasonsCount).toBe(3);

    const shCompleted = getThreeWinterArchiveRange(-45.03, new Date(2026, 10, 10));
    expect(shCompleted.startDate).toBe('2024-06-01');
    expect(shCompleted.endDate).toBe('2026-09-30');
    expect(Array.from(shCompleted.winterMonths)).toEqual([6, 7, 8, 9]);

    const shMidWinter = getThreeWinterArchiveRange(-45.03, new Date(2026, 6, 15));
    expect(shMidWinter.startDate).toBe('2023-06-01');
    expect(shMidWinter.endDate).toBe('2025-09-30');
  });

  it('uses pack_era5 fast-path in 0 ms (zero network calls) when packSnow is embedded in manifest', async () => {
    const fetchMock = vi.fn(() => {
      throw new Error('Should not hit network when packSnow ERA5 climatology is present');
    });
    vi.stubGlobal('fetch', fetchMock);

    const packSnow: SnowClimatology = {
      method_id: 'era5-v1',
      seasons_count: 10,
      start_year: 2015,
      end_year: 2025,
      source_id: 'era5-land',
      observed_at: '2026-01-01T00:00:00Z',
      probes: [],
      primary_probe: {
        label: 'p50',
        target_elevation_m: 2200,
        era5_grid_elevation_m: 1700,
        elevation_bias_m: 500,
        season_snowfall_mean_cm: 420,
        season_snowfall_p20_cm: 320,
        season_snowfall_p80_cm: 530,
        days_snow_depth_gt_30cm: 115,
        days_snow_depth_gt_50cm: 95,
        winter_temp_mean_c: -1.3,
        adjusted_winter_temp_mean_c: -4.55,
        adjusted_snowfall_mean_cm: 510,
        adjusted_days_snow_depth_gt_30cm: 132,
      },
    };

    const avg = await fetchWinterAverageClimate('val-thorens', 45.3, 6.58, 2200, packSnow);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(avg.source).toBe('pack_era5');
    expect(avg.fromCache).toBe(false);
    expect(avg.seasonsCount).toBe(10);
    expect(avg.gridElevM).toBe(1700);
    expect(avg.meanWinterTempGridC).toBe(-1.3);
    expect(avg.meanWinterTempP50C).toBe(-4.5);
    // 1700 + (-1.3 / 0.0065) - 250 = 1700 - 200 - 250 = 1250 m
    expect(avg.meanRainSnowLineM).toBe(1250);
    expect(avg.meanSeasonSnowfallCm).toBe(510);
    expect(avg.daysSnowDepthGt30cm).toBe(132);
    expect(avg.meanSnowDepthCm).toBeGreaterThan(70);

    // Subsequent call returns cached result
    const avgCached = await fetchWinterAverageClimate('val-thorens', 45.3, 6.58, 2200, packSnow);
    expect(avgCached.fromCache).toBe(true);
    expect(avgCached.source).toBe('pack_era5');
  });

  it('fetches Open-Meteo Archive 3-winter averages for both NH and SH resorts, filters non-winter months, and batches cleanly', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      expect(u).toContain(OPEN_METEO_ARCHIVE_URL);
      expect(u).toContain('daily=temperature_2m_mean,snowfall_sum');
      expect(u).toContain('hourly=snow_depth');
      expect(u).toContain('timezone=auto');

      // Northern Hemisphere (Telluride US): winter Dec–Mar + summer Jul decoy that MUST be ignored!
      if (u.includes('latitude=37.93')) {
        expect(u).toContain('start_date=2023-12-01');
        expect(u).toContain('end_date=2026-03-31');
        return new Response(
          JSON.stringify({
            elevation: 2800,
            daily: {
              time: ['2024-01-15', '2024-02-15', '2024-07-15', '2025-01-15', '2026-02-15'],
              temperature_2m_mean: [-5.2, -3.9, 24.0, -5.2, -3.9], // winter mean = -4.55 -> -4.5 or -4.6
              snowfall_sum: [150, 150, 0, 150, 150], // total 600 cm across 3 seasons -> 200 cm/season
            },
            hourly: {
              time: [
                '2024-01-15T12:00',
                '2024-02-15T12:00',
                '2024-07-15T12:00', // summer 0 m decoy -> ignored!
                '2025-01-15T12:00',
                '2026-02-15T12:00',
              ],
              snow_depth: [1.0, 1.4, 0.0, 1.2, 0.8], // winter mean = 1.1 m = 110 cm, all 4 >= 30 cm
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // Southern Hemisphere (Queenstown NZ): winter Jun–Sep + Jan summer decoy that MUST be ignored!
      if (u.includes('latitude=-45.03')) {
        expect(u).toContain('start_date=2023-06-01');
        expect(u).toContain('end_date=2025-09-30');
        return new Response(
          JSON.stringify({
            elevation: 1500,
            daily: {
              time: ['2023-07-15', '2024-01-15', '2024-08-15', '2025-07-15'],
              temperature_2m_mean: [0.0, 22.0, 1.3, -1.3], // winter mean = 0.0 °C -> LPN = 1500 - 250 = 1250 m
              snowfall_sum: [90, 0, 120, 90], // 300 cm / 3 seasons = 100 cm
            },
            hourly: {
              time: ['2023-07-15T12:00', '2024-01-15T12:00', '2024-08-15T12:00', '2025-07-15T12:00'],
              snow_depth: [0.6, 0.0, 0.9, 0.3], // winter mean = 0.6 m = 60 cm
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('Rate limited', { status: 429 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const batch = await fetchBatchWinterAverageClimate([
      { slug: 'telluride-us', lat: 37.93, lon: -107.81, p50ElevM: 3100 },
      { slug: 'queenstown-nz', lat: -45.03, lon: 168.73, p50ElevM: 1650 },
      { slug: 'offline-resort', lat: 46.0, lon: 7.0, p50ElevM: 2000 },
    ]);

    expect(batch.size).toBe(2);
    const us = batch.get('telluride-us')!;
    expect(us.source).toBe('open_meteo_archive');
    expect(us.fromCache).toBe(false);
    expect(us.gridElevM).toBe(2800);
    expect(us.meanWinterTempGridC).toBeCloseTo(-4.5, 0);
    expect(us.meanSeasonSnowfallCm).toBe(200);
    expect(us.meanSnowDepthCm).toBe(110);
    expect(us.meanRainSnowLineM).toBeLessThan(2000);

    const nz = batch.get('queenstown-nz')!;
    expect(nz.source).toBe('open_meteo_archive');
    expect(nz.meanWinterTempGridC).toBe(0);
    expect(nz.meanRainSnowLineM).toBe(1250);
    expect(nz.meanSnowDepthCm).toBe(60);
    expect(nz.meanSeasonSnowfallCm).toBe(100);

    // Immutable cache hit after 60 days -> 0 extra fetches
    vi.advanceTimersByTime(60 * 24 * 60 * 60 * 1000);
    const nzCached = await fetchWinterAverageClimate('queenstown-nz', -45.03, 168.73, 1650);
    expect(nzCached.fromCache).toBe(true);
    expect(nzCached.meanRainSnowLineM).toBe(1250);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('T-VIS-01 resolveSceneAtmosphereMood deterministic climate -> scene atmosphere', () => {
  it('maps off -> carto_alpine and winter_avg -> bluebird_snow regardless of slot moods', () => {
    expect(resolveSceneAtmosphereMood('off', [])).toBe('carto_alpine');
    expect(resolveSceneAtmosphereMood('off', ['bluebird_snow', 'night_ski'])).toBe('carto_alpine');
    expect(resolveSceneAtmosphereMood('winter_avg', [])).toBe('bluebird_snow');
    expect(resolveSceneAtmosphereMood('winter_avg', ['storm_powder', 'night_ski'])).toBe(
      'bluebird_snow',
    );
  });

  it('handles homogeneous, mixed daytime, and mixed day+night moods in live and date modes', () => {
    // Loading (no loaded weather yet) -> neutral carto_alpine
    expect(resolveSceneAtmosphereMood('live', [])).toBe('carto_alpine');
    expect(resolveSceneAtmosphereMood('date', ['carto_alpine'])).toBe('carto_alpine');

    // Homogeneous single mood across table
    expect(resolveSceneAtmosphereMood('live', ['bluebird_snow', 'bluebird_snow'])).toBe(
      'bluebird_snow',
    );
    expect(resolveSceneAtmosphereMood('live', ['storm_powder'])).toBe('storm_powder');
    expect(resolveSceneAtmosphereMood('live', ['alpenglow', 'alpenglow'])).toBe('alpenglow');
    expect(resolveSceneAtmosphereMood('live', ['night_ski', 'night_ski'])).toBe('night_ski');
    expect(resolveSceneAtmosphereMood('date', ['storm_powder', 'storm_powder'])).toBe(
      'storm_powder',
    );

    // Mixed purely daytime/twilight moods -> majority daytime mood (tie-break bluebird_snow), NOT carto_alpine!
    expect(
      resolveSceneAtmosphereMood('live', ['storm_powder', 'storm_powder', 'bluebird_snow']),
    ).toBe('storm_powder');
    expect(resolveSceneAtmosphereMood('live', ['bluebird_snow', 'storm_powder'])).toBe(
      'bluebird_snow',
    );
    expect(resolveSceneAtmosphereMood('date', ['alpenglow', 'bluebird_snow'])).toBe(
      'bluebird_snow',
    );
    expect(resolveSceneAtmosphereMood('live', ['alpenglow', 'alpenglow', 'storm_powder'])).toBe(
      'alpenglow',
    );

    // Mixed daytime + night_ski -> neutral studio carto_alpine backdrop (each diorama renders own uMood)
    expect(resolveSceneAtmosphereMood('live', ['bluebird_snow', 'night_ski'])).toBe('carto_alpine');
    expect(
      resolveSceneAtmosphereMood('live', ['storm_powder', 'alpenglow', 'night_ski']),
    ).toBe('carto_alpine');
  });
});

describe('REQ-LIVE-06 3-model robust snow_depth median consensus (zero temp/geo heuristics)', () => {
  beforeEach(() => {
    clearWeatherCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearWeatherCache();
  });

  it('computes exact statistical median across global resort profiles and partial nulls', () => {
    // Vail US Rockies: NOAA HRRR false zero rejected by ECMWF + ICON consensus -> 0.27 m
    expect(computeRobustSnowDepthM([0.0, 0.28, 0.27])).toBeCloseTo(0.27, 6);
    // Les Trois Vallées: high-res ICON-D2 exact value preserved over coarse ECMWF -> 1.71 m
    expect(computeRobustSnowDepthM([1.71, 0.61, 1.71])).toBeCloseTo(1.71, 6);
    // Zermatt: coarse ECMWF 3.08 m outlier rejected -> 0.97 m
    expect(computeRobustSnowDepthM([0.97, 3.08, 0.97])).toBeCloseTo(0.97, 6);
    // Whistler: coarse ECMWF 2.15 m outlier rejected -> 0.41 m
    expect(computeRobustSnowDepthM([0.41, 2.15, 0.30])).toBeCloseTo(0.41, 6);
    // Perisher AU summer: true bare ground preserved -> 0.00 m
    expect(computeRobustSnowDepthM([0.0, 0.0, 0.0])).toBe(0);

    // Partial nulls / even count -> arithmetic mean of finite non-negative middle pair
    expect(computeRobustSnowDepthM([null, 0.28, 0.26])).toBeCloseTo(0.27, 6);
    expect(computeRobustSnowDepthM([undefined, 0.52, null])).toBeCloseTo(0.52, 6);
    // Negative / NaN entries filtered safely; empty -> null
    expect(computeRobustSnowDepthM([-0.2, 0.2, 0.4])).toBeCloseTo(0.3, 6);
    expect(computeRobustSnowDepthM([null, undefined, Number.NaN])).toBeNull();
    expect(computeRobustSnowDepthM([])).toBeNull();
  });

  it('parses multi-model Open-Meteo Forecast hourly & daily suffixed keys with median snow_depth & FLH fallback', async () => {
    const vailPayload = {
      elevation: 3324,
      current: {
        time: '2027-01-01T07:35',
        temperature_2m: -2.3,
        precipitation: 0,
        rain: 0,
        snowfall: 0,
        weather_code: 3,
        cloud_cover: 88,
        wind_speed_10m: 12.9,
        is_day: 1,
      },
      hourly: {
        time: ['2027-01-01T06:00', '2027-01-01T07:00'],
        // best_match FLH null -> must cleanly fall back to icon_seamless (3150 m)
        freezing_level_height_best_match: [null, null],
        freezing_level_height_icon_seamless: [3120, 3150],
        freezing_level_height_ecmwf_ifs025: [3000, 3020],
        // Vail HRRR false 0.00 m vs ECMWF 0.28 m & ICON 0.27 m -> median 0.27 m = 27 cm!
        snow_depth_best_match: [0.0, 0.0],
        snow_depth_ecmwf_ifs025: [0.28, 0.28],
        snow_depth_icon_seamless: [0.27, 0.27],
        snowfall_best_match: [1.5, 2.0],
        snowfall_ecmwf_ifs025: [0.4, 0.6],
        snowfall_icon_seamless: [1.0, 1.2],
      },
      daily: {
        time: ['2027-01-01'],
        snowfall_sum_best_match: [5.5],
        rain_sum_best_match: [0.0],
        sunrise_best_match: ['2027-01-01T07:25'],
        sunset_best_match: ['2027-01-01T16:51'],
      },
    };

    const parsed = parseForecastResponse(vailPayload, 'vail-us', 39.6061, -106.355, 2950);
    expect(parsed.snowDepthCm).toBe(27);
    expect(parsed.freezingLevelSource).toBe('model');
    expect(parsed.freezingLevelM).toBe(3150);
    expect(parsed.rainSnowLineM).toBe(2900); // 3150 - 250
    expect(parsed.freshSnow24hCm).toBeCloseTo(3.5, 5);
    expect(parsed.dailySnowfallSumCm).toBe(5.5);
    expect(parsed.dailyRainSumMm).toBe(0);
    expect(parsed.isTwilight).toBe(true); // 07:35 is +10 min from sunrise_best_match 07:25

    // Verify fetchDomainWeather sends `&models=best_match,ecmwf_ifs025,icon_seamless` and uses live:v4 cache key
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      expect(u).toContain('&models=best_match,ecmwf_ifs025,icon_seamless');
      return new Response(JSON.stringify(vailPayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const live = await fetchDomainWeather('vail-us', 39.6061, -106.355, 2950, null);
    expect(live.snowDepthCm).toBe(27);
    expect(live.isTwilight).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
