// Bugs found by clicking through the app in a real browser.
import { describe, it, expect } from 'vitest';
import { readNeware } from '../src/neware/format.js';
import { clock } from '../src/ui/chart.js';

const file = (head, steps) => `<?xml version="1.0"?><root><config type="Step File" version="15"><Head_Info>${head}</Head_Info><Step_Info Num="1">${steps}</Step_Info></config></root>`;
const rest = '<Step1 Step_ID="1" Step_Type="4"><Limit><Main><Time Value="1000"/></Main></Limit></Step1>';

describe('reader messages', () => {
  it('a file without Scale says so instead of "Scale is NaN"', () => {
    const w = readNeware(file('', rest)).warnings.join(' ');
    expect(w).toMatch(/has no Scale/);
    expect(w).not.toMatch(/NaN/);
  });
  it('a file with no steps is refused, not opened as an empty protocol', () => {
    expect(() => readNeware(file('<Scale Value="1000"/>', ''))).toThrow(/no steps/);
  });
});

describe('time axis deep into a long run', () => {
  it('labels ticks as test-clock time', () => {
    expect(clock(18 * 86400 + 18 * 3600 + 32 * 60 + 21, 0.5)).toBe('18d 18:32:21.0');
    expect(clock(3600 * 5 + 61, 10)).toBe('05:01:01');
    expect(clock(3600 * 30, 600)).toBe('1d 06:00');
  });
});
