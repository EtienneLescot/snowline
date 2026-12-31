import { describe, expect, it } from 'vitest';
import { fmtRatioVsBase } from './units';

describe('fmtRatioVsBase', () => {
  it('formats invalid, zero, or negative ratios as an em dash', () => {
    expect(fmtRatioVsBase(0, 'en')).toBe('—');
    expect(fmtRatioVsBase(0, 'fr')).toBe('—');
    expect(fmtRatioVsBase(-0.5, 'en')).toBe('—');
    expect(fmtRatioVsBase(Number.NaN, 'en')).toBe('—');
    expect(fmtRatioVsBase(Number.POSITIVE_INFINITY, 'fr')).toBe('—');
    expect(fmtRatioVsBase(null, 'en')).toBe('—');
    expect(fmtRatioVsBase(undefined, 'fr')).toBe('—');
  });

  it('formats sub-0.01% ratios cleanly without rounding to zero', () => {
    expect(fmtRatioVsBase(0.00005, 'en')).toBe('< 0.01%');
    expect(fmtRatioVsBase(0.00005, 'fr')).toBe('< 0,01 %');
  });

  it('formats sub-1% ratios as 2-decimal percentages (La Loge des Gardes vs Les Trois Vallées)', () => {
    expect(fmtRatioVsBase(6.5 / 1867.7, 'en')).toBe('0.35%');
    expect(fmtRatioVsBase(6.5 / 1867.7, 'fr')).toBe('0,35 %');
  });

  it('formats 1% to 10% ratios as 1-decimal percentages (La Loge des Gardes vs Vail)', () => {
    expect(fmtRatioVsBase(6.5 / 510.1, 'en')).toBe('1.3%');
    expect(fmtRatioVsBase(6.5 / 510.1, 'fr')).toBe('1,3 %');
  });

  it('formats 0.1 to 10 ratios as 2-decimal multipliers', () => {
    expect(fmtRatioVsBase(581.3 / 1867.7, 'en')).toBe('×0.31');
    expect(fmtRatioVsBase(581.3 / 1867.7, 'fr')).toBe('×0,31');
    expect(fmtRatioVsBase(1, 'en')).toBe('×1.00');
    expect(fmtRatioVsBase(1, 'fr')).toBe('×1,00');
    expect(fmtRatioVsBase(2.743, 'en')).toBe('×2.74');
  });

  it('formats 10 to 100 ratios as 1-decimal multipliers', () => {
    expect(fmtRatioVsBase(12.74, 'en')).toBe('×12.7');
    expect(fmtRatioVsBase(12.74, 'fr')).toBe('×12,7');
  });

  it('formats ratios >= 100 as integer multipliers (Les Trois Vallées vs La Loge des Gardes)', () => {
    expect(fmtRatioVsBase(1867.7 / 6.5, 'en')).toBe('×287');
    expect(fmtRatioVsBase(1867.7 / 6.5, 'fr')).toBe('×287');
  });
});
