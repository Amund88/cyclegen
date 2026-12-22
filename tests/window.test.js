import { describe, it, expect } from 'vitest';
import { retarget } from '../src/core/window.js';
import { buildFormation, EXAMPLES, precharge0VTarget } from '../src/core/examples.js';
import { defaultCell } from '../src/core/cell.js';
import { makeStep, emptyProtocol } from '../src/core/protocol.js';
import { lint } from '../src/core/lint.js';
import { simulate } from '../src/core/simulate.js';

describe('moving a protocol to another voltage window', () => {
  const strip = (steps) => steps.map(({ id, target, ...s }) => s);

  it('gives the protocol the examples build for the new chemistry', () => {
    for (const [a, b] of [['NMC', 'LFP'], ['LFP', 'NMC'], ['NMC', 'LTO'], ['LTO', 'NVPF']]) {
      const [old, next] = [defaultCell(a), defaultCell(b)];
      const p = buildFormation(old);
      const before = JSON.stringify(p);
      const r = retarget(p, old, next);
      const want = buildFormation(next);
      expect(strip(r.steps)).toEqual(strip(want.steps));
      expect(r.safety).toEqual(want.safety);
      expect(r.kept).toEqual([]);
      expect(JSON.stringify(p)).toBe(before); // not changed in place
    }
  });

  it('leaves every other value alone and names the steps', () => {
    const [old, next] = [defaultCell('NMC'), defaultCell('LFP')];
    const p = {
      ...emptyProtocol(),
      safety: { vUpper: 5, vLower: 0, cUpper: 2 },
      steps: [makeStep('CC_Chg', { rate: 0.5, volt: 4.0 }), makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }), makeStep('CC_DChg', { rate: 0.5, volt: 3.01 })],
    };
    const r = retarget(p, old, next);
    expect(r.steps.map((s) => s.volt)).toEqual([4.0, 3.65, 3.01]); // 3.01 V is the precharge target only for a charge
    expect(r.kept).toEqual([1, 3]);
    expect(r.safety).toEqual(p.safety);
    expect(r.moves).toEqual([{ what: 'voltage', from: 4.2, to: 3.65, steps: [2] }]);
    const own = retarget({ ...p, safety: { vUpper: 4.25 }, steps: [{ ...p.steps[1], safety: { vUpper: 4.25 } }] }, old, next);
    expect(own.moves.map((m) => [m.what, m.steps])).toEqual([['upper safety limit', []], ['upper safety limit', [1]], ['voltage', [1]]]);
    expect(precharge0VTarget(old)).toBe(3.01);
  });
});

describe('fresh cell at 0 V', () => {
  const cell = { ...defaultCell('NMC'), startEmpty: true };
  const codes = (steps, c = cell, extra = {}) => lint({ ...emptyProtocol(), steps, ...extra }, c, null).map((x) => x.code);
  const chg = (rate) => makeStep('CC_Chg', { rate, volt: 4.2 });

  it('warns when the first charge is fast', () => {
    expect(codes([makeStep('Rest', { time: 60 }), chg(1)])).toContain('fresh-fast');
    expect(codes([chg(0.02), chg(1)])).not.toContain('fresh-fast');
    expect(codes([chg(0.1)])).not.toContain('fresh-fast');
    expect(codes([chg(1)], { ...cell, startEmpty: false })).not.toContain('fresh-fast');
    const steps = [chg(0.02), chg(1)];
    expect(codes(steps, cell, { startId: steps[1].id })).toContain('fresh-fast');
  });

  it('gives no false alarm on the formation example', () => {
    const p = EXAMPLES.formation.build(cell);
    expect(lint(p, cell, simulate(p, cell)).filter((x) => x.severity !== 'info')).toEqual([]);
  });
});
