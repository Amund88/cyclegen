import { describe, it, expect } from 'vitest';
import { parseDuration, fmtDuration, fmtRate, fmtAmps, toNum } from '../src/core/format.js';
import { parseRate } from '../src/ui/describe.js';

describe('durations', () => {
  it('parses the usual ways of writing time', () => {
    expect(parseDuration('90')).toBe(90);
    expect(parseDuration('30m')).toBe(1800);
    expect(parseDuration('1h30m')).toBe(5400);
    expect(parseDuration('1h 30m 15s')).toBe(5415);
    expect(parseDuration('2d')).toBe(172800);
    expect(parseDuration('1:30:00')).toBe(5400);
    expect(parseDuration('')).toBeNull();
    for (const t of ['1 hour', '60 minutes', '60 mins', '3600 seconds']) expect(parseDuration(t)).toBe(3600);
    for (const t of ['1 month', '1 hat', '1,500s']) expect(parseDuration(t)).toBeNaN();
  });

  it('formats compactly', () => {
    expect(fmtDuration(5400)).toBe('1h 30m');
    expect(fmtDuration(45)).toBe('45s');
    expect(fmtDuration(2 * 86400 + 3600 * 5)).toBe('2d 5h');
    expect(fmtDuration(2 * 86400 + 3600 * 5 + 120, { parts: 3 })).toBe('2d 5h 2m');
  });
});

describe('rates', () => {
  it('parses C-rates, C/n and amps', () => {
    expect(parseRate('0.5', 3)).toBe(0.5);
    expect(parseRate('2C', 3)).toBe(2);
    // decimal commas and a/b fractions
    expect(parseRate('0,5', 3)).toBe(0.5);
    expect(parseRate('1,5 A', 3)).toBe(0.5);
    expect(parseRate('1/3', 3)).toBeCloseTo(1 / 3);
    expect(parseDuration('1,5h')).toBe(5400);
    expect(toNum('4,2')).toBe(4.2);
    expect(toNum('')).toBeNaN();
    expect(parseRate('C/3', 3)).toBeCloseTo(1 / 3, 12);
    expect(parseRate('1.5A', 3)).toBeCloseTo(0.5, 12);
    expect(parseRate('150 mA', 3)).toBeCloseTo(0.05, 12);
    expect(parseRate('', 3)).toBeNull();
    expect(parseRate('fast', 3)).toBeNaN();
  });

  it('prints C/n for simple fractions', () => {
    expect(fmtRate(0.05)).toBe('C/20');
    expect(fmtRate(1 / 3)).toBe('C/3');
    expect(fmtRate(0.3)).toBe('0.3C');
    expect(fmtRate(2)).toBe('2C');
  });
});

describe('input parsing: review regressions', () => {
  it('rejects C/0 and accepts min/sec units', () => {
    expect(parseRate('C/0', 3)).toBeNaN();
    expect(parseDuration('30min')).toBe(1800);
    expect(parseDuration('45sec')).toBe(45);
    expect(parseDuration('1h 30min')).toBe(5400);
  });
});

describe('small cells', () => {
  it('small currents and rates are not rounded to 0', () => {
    expect(fmtAmps(0.002 / 100)).toBe('0.02 mA');
    expect(fmtAmps(0.00006644)).toBe('0.0664 mA');
    expect(fmtAmps(0.00132894)).toBe('1.33 mA');
    expect(fmtAmps(0.0333333)).toBe('33.3 mA');
    expect(fmtAmps(0)).toBe('0 mA');
    expect(fmtRate(1 / 2500)).toBe('0.0004C');
  });
});
