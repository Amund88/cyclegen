import { describe, it, expect } from 'vitest';
import { lint } from '../src/core/lint.js';
import { writeNeware } from '../src/neware/format.js';
import { simulate } from '../src/core/simulate.js';
import { defaultCell } from '../src/core/cell.js';
import { emptyProtocol, makeStep } from '../src/core/protocol.js';
import { EXAMPLES } from '../src/core/examples.js';

const cell = defaultCell('NMC');
const SAFE = { vUpper: 4.25, vLower: 2.4, cUpper: null };
const proto = (steps, safety = SAFE) => ({ ...emptyProtocol(), steps, safety });
const check = (p, options) => lint(p, cell, simulate(p, cell, options));
const codes = (issues, severity) => issues.filter((i) => !severity || i.severity === severity).map((i) => i.code);

describe('lint: static checks', () => {
  it('safety limit at the charge voltage', () => {
    const p = proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 })], { vUpper: 4.2, vLower: 2.4 });
    expect(codes(check(p), 'error')).toContain('safety-at-target');
  });

  it('a current that rounds to 0 in the file is an error; C/100 of 2 mAh is not', () => {
    const small = { ...cell, capacityAh: 0.002 };
    const p = (stopRate) => proto([makeStep('CCCV_Chg', { rate: 0.1, volt: 4.2, stopRate })]);
    expect(codes(lint(p(0.0001), small, null), 'error')).toContain('current-zero');
    expect(codes(lint(p(0.01), small, null))).not.toContain('current-zero');
    expect(writeNeware(p(0.01), small)).toContain('<Stop_Curr Is_Select="1" Value="20" />');
  });

  it('a current changed noticeably by whole-µA rounding is a warning', () => {
    const tiny = { ...cell, capacityAh: 0.0001 };
    const p = proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.014 })]);
    expect(codes(lint(p, tiny, null), 'warn')).toContain('current-rounded');
    expect(codes(lint({ ...p, fileMeta: { version: '17', scale: '1' } }, tiny, null))).not.toContain('current-rounded');
  });

  it('safety limit only a few mV above the charge voltage', () => {
    const p = proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 })], { vUpper: 4.21, vLower: 2.4 });
    expect(codes(check(p), 'warn')).toContain('safety-tight');
  });

  it('no safety limits at all', () => {
    const p = proto([makeStep('Rest', { time: 60 })], { vUpper: null, vLower: null });
    expect(codes(check(p))).toContain('no-safety');
  });

  it('voltages outside the cell window', () => {
    const p = proto([
      makeStep('CC_Chg', { rate: 0.5, volt: 4.4 }),
      makeStep('CC_DChg', { rate: 0.5, volt: 2.0 }),
    ], { vUpper: 4.5, vLower: 1.9 });
    const c = codes(check(p, { ignoreSafety: true }), 'error');
    expect(c).toContain('over-vmax');
    expect(c).toContain('under-vmin');
  });

  it('stop current at or above the CC current', () => {
    const p = proto([makeStep('CCCV_Chg', { rate: 0.05, volt: 4.2, stopRate: 0.05 })]);
    expect(codes(check(p), 'error')).toContain('stop-ge-rate');
  });

  it('missing end conditions', () => {
    const p = proto([makeStep('Rest', {}), makeStep('CC_Chg', { rate: 0.5 })]);
    expect(codes(lint(p, cell, null), 'error').filter((c) => c === 'no-limit')).toHaveLength(2);
  });

  it('rate above the cell maximum', () => {
    const p = proto([makeStep('CC_DChg', { rate: 5, volt: 2.5 })]);
    expect(codes(check(p), 'warn')).toContain('rate-high');
  });

  it('broken loops: forward target, overlap, count', () => {
    const a = makeStep('Rest', { time: 10 });
    const b = makeStep('Rest', { time: 10 });
    const c = makeStep('Rest', { time: 10 });
    const fwd = makeStep('Cycle', { target: c.id, count: 2 });
    let p = proto([a, fwd, b, c]);
    expect(codes(check(p), 'error')).toContain('loop-forward');

    // [a b (loop->a)] and [b c (loop->b)] overlap without nesting
    const l1 = makeStep('Cycle', { target: a.id, count: 2 });
    const l2 = makeStep('Cycle', { target: b.id, count: 2 });
    p = proto([a, b, l1, c, l2]);
    expect(codes(lint(p, cell, null), 'error')).toContain('loop-overlap');

    p = proto([a, makeStep('Cycle', { target: a.id, count: 0 })]);
    expect(codes(lint(p, cell, null), 'error')).toContain('loop-count');
    p = proto([a, makeStep('Cycle', { target: a.id, count: 1 })]);
    expect(codes(lint(p, cell, null), 'info')).toContain('loop-once');
  });

  it('nested loops are fine', () => {
    const a = makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 });
    const b = makeStep('CC_DChg', { rate: 0.5, volt: 2.5 });
    const p = proto([a, b, makeStep('Cycle', { target: b.id, count: 1 }), makeStep('Cycle', { target: a.id, count: 2 })]);
    expect(codes(check(p), 'error')).toEqual([]);
  });

  it('steps after an End are unreachable', () => {
    const p = proto([makeStep('Rest', { time: 10 }), makeStep('End'), makeStep('Rest', { time: 10 })]);
    expect(codes(check(p))).toContain('unreachable');
  });
});

describe('lint: checks on the simulated run', () => {
  it('step that ends immediately', () => {
    const p = proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }), makeStep('CC_Chg', { rate: 0.2, volt: 4.2 })]);
    const issue = check(p).find((i) => i.code === 'immediate');
    expect(issue?.stepIndex).toBe(1);
    expect(Number.isFinite(issue?.t)).toBe(true);
  });

  it('time-only discharge that over-discharges the cell', () => {
    const p = proto([makeStep('CC_DChg', { rate: 1, time: 3600 })]);
    const c = codes(check(p, { ignoreSafety: true }));
    expect(c).toContain('overdischarge');
    expect(c).toContain('no-cutoff');
    expect(c).toContain('run-safety-ignored');
  });

  it('unbalanced loop drifts in SOC', () => {
    const a = makeStep('CC_Chg', { rate: 0.5, volt: 4.2, time: 1800 });
    const p = proto([a, makeStep('CC_DChg', { rate: 0.5, volt: 2.5, time: 1200 }), makeStep('Cycle', { target: a.id, count: 10 })]);
    expect(codes(check(p), 'warn')).toContain('soc-drift');
  });

  it('a loop that only discharges (time-limited GITT) is a note, unless a step is unknown', () => {
    const a = makeStep('CC_DChg', { rate: 1, volt: 2.5, time: 180 });
    const run = (extra = []) => {
      const p = { ...proto([a, makeStep('Rest', { time: 600 }), ...extra, makeStep('Cycle', { target: a.id, count: 10 })]), start: { empty: false, soc: 1 } };
      return lint(p, cell, simulate(p, { ...cell, initialSoc: 1 })).find((i) => i.code === 'soc-drift');
    };
    expect(run()).toMatchObject({ severity: 'info', message: expect.stringContaining('only discharges') });
    expect(run([makeStep('Unknown', { code: 9, rawLimit: {} })]).severity).toBe('warn');
  });

  it('safety trip is reported where it happens', () => {
    const p = proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 })], { vUpper: 4.2, vLower: 2.4 });
    const trip = check(p).find((i) => i.code === 'run-safety-upper');
    expect(trip?.stepIndex).toBe(0);
    expect(trip.t).toBeGreaterThan(0);
  });
});

describe('examples', () => {
  for (const key of ['formation', 'cycleLife', 'rate']) {
    it(`${key} is clean`, () => {
      // formation starts from a fresh cell at 0 V
      const c = key === 'formation' ? { ...cell, startEmpty: true } : cell;
      const p = EXAMPLES[key].build(c);
      const issues = lint(p, c, simulate(p, c)).filter((i) => i.severity !== 'info');
      expect(issues).toEqual([]);
    });
  }

  it('pulse protocol is clean; a charge pulse at 100 % SOC is caught', () => {
    expect(check(EXAMPLES.pulse.build(cell)).filter((i) => i.severity !== 'info')).toEqual([]);
    const p = proto([
      makeStep('CCCV_Chg', { rate: 0.5, volt: cell.vMax, stopRate: 0.05 }), makeStep('Rest', { time: 3600 }),
      makeStep('CC_DChg', { rate: 1, volt: cell.vMin, time: 10 }), makeStep('Rest', { time: 40 }),
      makeStep('CC_Chg', { rate: 0.75, volt: cell.vMax, time: 10 }),
    ]);
    expect(check(p).find((i) => i.code === 'immediate')?.stepIndex).toBe(4);
  });

  it('buggy example shows its bugs', () => {
    const c = codes(check(EXAMPLES.buggy.build(cell), { ignoreSafety: true }));
    for (const code of ['safety-at-target', 'immediate', 'overdischarge', 'no-cutoff', 'loop-once']) expect(c).toContain(code);
  });
});

describe('lint: review regressions', () => {
  it('overcharge is blamed on the step that caused it, not the next one', () => {
    const p = proto([makeStep('CC_Chg', { rate: 1, time: 3600 }), makeStep('CC_DChg', { rate: 0.5, volt: 2.5 })], { vUpper: null, vLower: null });
    const over = check(p).filter((i) => i.code === 'overcharge');
    expect(over.map((i) => i.stepIndex)).toEqual([0]);
  });

  it('immediate CV discharge says the cell is below the hold voltage', () => {
    const p = proto([makeStep('CC_DChg', { rate: 0.5, volt: 2.6 }), makeStep('CCCV_DChg', { rate: 0.5, volt: 3.0, stopRate: 0.05 })]);
    const imm = check(p).find((i) => i.code === 'immediate' && i.stepIndex === 1);
    expect(imm?.message).toMatch(/at\/below 3\.000 V/);
  });

  it('per-step safety windows are still checked', () => {
    const a = makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05, safety: { vUpper: 4.2, vLower: 2.4 } });
    const b = makeStep('CC_DChg', { rate: 0.5, volt: 2.5, safety: { vUpper: null, vLower: null } });
    const c = codes(lint(proto([a, b]), cell, null));
    expect(c).toContain('safety-at-target');
    expect(c).toContain('no-safety');
  });
});

describe('lint: charges end with CV', () => {
  it('warns when a CC charge stops at max voltage with no CV after it', () => {
    const p = proto([makeStep('CC_Chg', { rate: 0.5, volt: 4.2 }), makeStep('Rest', { time: 600 })]);
    expect(codes(check(p), 'warn')).toContain('charge-no-cv');
  });
  it('is fine for CC-CV, CC followed by CV, and deliberate partial (time/capacity) charges', () => {
    const ok = [
      [makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 })],
      [makeStep('CC_Chg', { rate: 0.5, volt: 4.2 }), makeStep('CV_Chg', { volt: 4.2, stopRate: 0.05 })],
      [makeStep('CC_Chg', { rate: 0.5, volt: 4.2, time: 10 })],
      [makeStep('CC_Chg', { rate: 0.5, volt: 4.2, cap: 0.1 })],
      [makeStep('CC_Chg', { rate: 0.02, volt: 3.0 })],
    ];
    for (const steps of ok) expect(codes(lint(proto(steps), cell, null))).not.toContain('charge-no-cv');
  });
});
