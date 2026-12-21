// Constant-power steps and the pulse test builder.
import { describe, it, expect } from 'vitest';
import { defaultCell, ocv, CHEMISTRIES } from '../src/core/cell.js';
import { makeStep, emptyProtocol, keepAmps, isCharge } from '../src/core/protocol.js';
import { simulate } from '../src/core/simulate.js';
import { lint } from '../src/core/lint.js';
import { buildPulse, pulseProblem, PULSE_DEFAULTS, safetyFor } from '../src/core/examples.js';
import { writeNeware, readNeware, exportFiles } from '../src/neware/format.js';
import { specToProtocol, protocolToSpec } from '../src/agent/spec.js';
import { analyze } from '../src/agent/report.js';

const cell = { ...defaultCell('NMC'), capacityAh: 3 };
const one = (type, params, c = cell, soc = 0.9) => {
  const p = { ...emptyProtocol(), steps: [makeStep(type, params)], safety: safetyFor(c) };
  return { p, sim: simulate(p, { ...c, initialSoc: soc }) };
};
const codes = (p, sim, c = cell) => lint(p, c, sim).map((x) => `${x.severity}:${x.code}`);

describe('constant power', () => {
  it('holds voltage × current at the set power for every sample', () => {
    for (const [type, soc] of [['CP_DChg', 0.9], ['CP_Chg', 0.1]]) {
      const { sim } = one(type, { power: 3.6, volt: type === 'CP_Chg' ? 4.2 : 2.5 }, cell, soc);
      const e = sim.execs[0];
      expect(e.reason).toBe('voltage');
      const sign = isCharge(type) ? 1 : -1;
      for (let k = e.sampleStart; k < e.sampleEnd; k += 1) expect(sim.v[k] * sim.c[k] * sign).toBeCloseTo(3.6, 2);
    }
  });

  it('takes as long as a fine-step calculation made separately', () => {
    const P = 7; // W/Ah
    const { sim } = one('CP_DChg', { power: P, volt: 3 });
    let soc = 0.9; let vrc = 0; let t = 0; let v = 9;
    const dt = 0.05;
    while (v > 3) {
      const e = ocv(cell, soc) + vrc;
      const i = (e - Math.sqrt(e * e - 4 * cell.r0 * P)) / (2 * cell.r0); // discharge magnitude
      v = e - i * cell.r0;
      vrc += ((-i * cell.r1 - vrc) / cell.tau) * dt;
      soc -= (i * dt) / 3600;
      t += dt;
    }
    expect(Math.abs(sim.duration - t) / t).toBeLessThan(0.003);
  });

  it('stops with an error when the cell cannot deliver the power', () => {
    const { p, sim } = one('CP_DChg', { power: 200, time: 600 });
    expect(sim.stopped).toBe('power');
    expect(codes(p, sim)).toContain('error:run-power');
  });

  it('warns about the current it reaches, a missing power and a missing end', () => {
    const a = one('CP_DChg', { power: 7.6, volt: 2.5 }); // 2C near 3.8 V, more below
    expect(codes(a.p, a.sim)).toContain('warn:rate-high');
    const b = one('CP_DChg', { volt: 2.5 });
    expect(codes(b.p, b.sim)).toContain('error:no-power');
    const c = one('CP_DChg', { power: 3 });
    expect(codes(c.p, c.sim)).toContain('error:no-limit');
  });

  it('is never written to a file, in either format', () => {
    const { p, sim } = one('CP_DChg', { power: 3, volt: 2.5 });
    expect(() => writeNeware(p, cell)).toThrow(/Constant-power/);
    expect(() => exportFiles({ ...p, exportFormat: 'bts8' }, cell)).toThrow(/Constant-power/);
    expect(codes(p, sim)).toContain('warn:cp-no-export');
  });

  it('leaves a power step in an opened file as unsupported, value untouched', () => {
    const { p } = one('CC_DChg', { rate: 1, volt: 2.5 });
    const f = readNeware(writeNeware(p, cell).replace('Step_Type="2"', 'Step_Type="8"').replace('<Pow Is_Select="0" Value="0" />', '<Pow Is_Select="1" Value="5000" />'));
    expect(f.steps[0].type).toBe('Unknown');
    expect(f.steps[0].rawLimit.Pow).toBe(5000);
  });

  it('reads watts in a spec, gives them back, and keeps them when capacity changes', () => {
    const spec = { cell: { chemistry: 'NMC', capacityAh: 5 }, start: { soc: 1 }, steps: [{ type: 'CP_DChg', power: '10W', volt: 2.5 }] };
    const { protocol, cell: c } = specToProtocol(spec);
    expect(protocol.steps[0].power).toBeCloseTo(2);
    expect(protocolToSpec(protocol, c).steps[0].power).toBe(10);
    expect(analyze(protocol, c).report.steps[0].does).toMatch(/^10 W → 2\.5 V/);
    keepAmps(protocol, 5, 10);
    expect(protocol.steps[0].power).toBeCloseTo(1);
    expect(() => specToProtocol({ ...spec, steps: [{ type: 'CP_DChg', rate: 1, volt: 2.5 }] })).toThrow(/"rate" is not a field/);
  });
});

describe('pulse test', () => {
  it('runs every point without errors for each chemistry, and records fast only around the pulses', () => {
    for (const chem of Object.keys(CHEMISTRIES)) {
      const c = defaultCell(chem);
      const p = buildPulse(c);
      const sim = simulate(p, c);
      expect(lint(p, c, sim).filter((x) => x.severity === 'error'), chem).toEqual([]);
      const pulses = p.steps.map((s, i) => (/pulse/.test(s.label ?? '') ? i : -1)).filter((i) => i >= 0);
      expect(pulses).toHaveLength(2);
      for (const i of pulses) expect(sim.passes[i]).toBe(9);
      const f = readNeware(writeNeware(p, c));
      expect(f.steps.map((s) => s.record.time)).toEqual([10, 10, 10, 10, 0.1, 0.1, 0.1, 0.1, 10, expect.anything()].slice(0, 9).concat(f.steps[9].record.time));
    }
  });

  it('records on time only, also after a round trip through a spec', () => {
    const back = specToProtocol(protocolToSpec(buildPulse(cell), cell)).protocol;
    expect(back.steps[4].record).toMatchObject({ time: 0.1, volt: null });
  });

  it('leaves the charge pulse out at 0', () => {
    const p = buildPulse(cell, { chgRate: 0, points: 1 });
    expect(p.steps.map((s) => s.type)).toEqual(['CCCV_Chg', 'Rest', 'CC_DChg', 'Rest', 'CC_DChg', 'Rest']);
  });

  it('refuses options that make no sense', () => {
    const bad = (o) => pulseProblem({ ...PULSE_DEFAULTS, ...o })?.key;
    expect(bad({})).toBeUndefined();
    expect(bad({ chgRate: 0 })).toBeUndefined();
    expect([bad({ points: 2.5 }), bad({ points: 30 }), bad({ socStepPct: 150 }), bad({ chgRate: true }), bad({ pulseS: 0.0004 }), bad({ restMin: 0 })])
      .toEqual(['points', 'points', 'points', 'chgRate', 'pulseS', 'restMin']);
  });
});
