import { describe, it, expect } from 'vitest';
import { simulate } from '../src/core/simulate.js';
import { defaultCell, ocv } from '../src/core/cell.js';
import { emptyProtocol, makeStep } from '../src/core/protocol.js';

const cell = defaultCell('NMC');
const proto = (steps, safety = {}) => ({ ...emptyProtocol(), steps, safety: { vUpper: null, vLower: null, cUpper: null, ...safety } });
const runsOf = (sim, idx) => sim.execs.filter((e) => e.stepIndex === idx);

describe('cell model', () => {
  it('spans the cell window: OCV(0) = vMin and OCV(1) = vMax', () => {
    expect(ocv(cell, 0)).toBeCloseTo(cell.vMin, 6);
    expect(ocv(cell, 1)).toBeCloseTo(cell.vMax, 6);
    const custom = { ...cell, vMax: 4.35 };
    expect(ocv(custom, 1)).toBeCloseTo(4.35, 6);
  });
});

describe('simulate', () => {
  it('CC-CV charge ends on stop current near 100 % SOC', () => {
    const sim = simulate(proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 })]), { ...cell, initialSoc: 0 });
    const [ex] = sim.execs;
    expect(ex.reason).toBe('current');
    expect(ex.socEnd).toBeGreaterThan(0.97);
    expect(ex.socEnd).toBeLessThanOrEqual(1.001);
    // C/2 from empty: a bit over 2 h
    expect(ex.t1 - ex.t0).toBeGreaterThan(2 * 3600);
    expect(ex.t1 - ex.t0).toBeLessThan(3.5 * 3600);
  });

  it('CC discharge lands on its cutoff voltage', () => {
    const sim = simulate(proto([makeStep('CC_DChg', { rate: 1, volt: 3.0 })]), { ...cell, initialSoc: 1 });
    const [ex] = sim.execs;
    expect(ex.reason).toBe('voltage');
    expect(ex.vEnd).toBeCloseTo(3.0, 3);
  });

  it('time and capacity limits end steps exactly', () => {
    const sim = simulate(proto([
      makeStep('CC_DChg', { rate: 0.5, volt: 2.5, time: 600 }),
      makeStep('CC_DChg', { rate: 0.5, volt: 2.5, cap: 0.1 }),
    ]), { ...cell, initialSoc: 0.9 });
    expect(sim.execs[0].reason).toBe('time');
    expect(sim.execs[0].t1 - sim.execs[0].t0).toBeCloseTo(600, 6);
    expect(sim.execs[1].reason).toBe('capacity');
    expect(sim.execs[1].socStart - sim.execs[1].socEnd).toBeCloseTo(0.1, 6);
  });

  it('a loop with count N runs its block N times in total', () => {
    const a = makeStep('Rest', { time: 60 });
    const sim = simulate(proto([a, makeStep('Rest', { time: 60 }), makeStep('Cycle', { target: a.id, count: 3 })]), cell);
    expect(runsOf(sim, 0)).toHaveLength(3);
    expect(runsOf(sim, 1)).toHaveLength(3);
    expect(sim.duration).toBeCloseTo(360, 6);
  });

  it('nested loops multiply and inner counters reset', () => {
    const outer = makeStep('Rest', { time: 10 });
    const inner = makeStep('Rest', { time: 10 });
    const sim = simulate(proto([
      outer, inner,
      makeStep('Cycle', { target: inner.id, count: 4 }),
      makeStep('Cycle', { target: outer.id, count: 5 }),
    ]), cell);
    expect(runsOf(sim, 0)).toHaveLength(5);
    expect(runsOf(sim, 1)).toHaveLength(20);
    // loop steps report how often their block ran
    expect(sim.loopHits[2]).toBe(20);
    expect(sim.loopHits[3]).toBe(5);
  });

  it('a charge to a voltage the cell is already at ends immediately', () => {
    const sim = simulate(proto([
      makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }),
      makeStep('CC_Chg', { rate: 0.2, volt: 4.2 }),
    ]), cell);
    const ex = runsOf(sim, 1)[0];
    expect(ex.reason).toBe('voltage');
    expect(ex.t1 - ex.t0).toBeLessThan(1);
  });

  it('stops at a safety trip like the channel, or continues when asked', () => {
    const steps = [makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }), makeStep('Rest', { time: 600 })];
    const stop = simulate(proto(steps, { vUpper: 4.2 }), cell);
    expect(stop.stopped).toBe('safety-upper');
    expect(stop.execs).toHaveLength(1);
    const cont = simulate(proto(steps, { vUpper: 4.2 }), cell, { ignoreSafety: true });
    expect(cont.stopped).toBe('end');
    expect(cont.execs[0].safetyHit?.kind).toBe('safety-upper');
  });

  it('refuses to run steps with no end condition', () => {
    expect(simulate(proto([makeStep('Rest', {})]), cell).stopped).toBe('no-limit');
    expect(simulate(proto([makeStep('CC_Chg', { rate: 1 })]), cell).stopped).toBe('no-limit');
  });

  it('flags runaway when a cutoff is beyond what the cell can reach', () => {
    const sim = simulate(proto([makeStep('CC_Chg', { rate: 1, volt: 6 })]), cell);
    expect(sim.stopped).toBe('runaway');
  });

  it('skips unknown steps and stops at an End step', () => {
    const sim = simulate(proto([
      makeStep('Unknown', { code: 99 }),
      makeStep('Rest', { time: 5 }),
      makeStep('End'),
      makeStep('Rest', { time: 5 }),
    ]), cell);
    expect(sim.events.some((e) => e.kind === 'skipped')).toBe(true);
    expect(sim.execs).toHaveLength(1);
    expect(sim.stopped).toBe('end-step');
  });
});

describe('simulate: robustness', () => {
  it('long calendar-aging loops run to the end (no float stall past ~194 days)', () => {
    const rpt = makeStep('CCCV_Chg', { rate: 1 / 3, volt: 4.2, stopRate: 0.05 });
    const sim = simulate(proto([
      rpt, makeStep('Rest', { time: 3600 }), makeStep('CC_DChg', { rate: 1 / 3, volt: 2.5 }), makeStep('Rest', { time: 3600 }),
      makeStep('CC_Chg', { rate: 1 / 3, volt: 4.2, cap: 0.5 }), makeStep('Rest', { time: 7 * 86400 }),
      makeStep('Cycle', { target: rpt.id, count: 115 }),
    ]), cell);
    expect(sim.stopped).toBe('end');
    expect(sim.execs).toHaveLength(690);
    expect(sim.t.length).toBeLessThan(400_000);
  });

  it('fractional time limits deep into a test still end on time', () => {
    const a = makeStep('Rest', { time: 50 * 86400 });
    const sim = simulate(proto([a, makeStep('CC_DChg', { rate: 0.1, volt: 2.5, time: 10.1 }), makeStep('Cycle', { target: a.id, count: 8 })]), cell);
    expect(sim.stopped).toBe('end');
    for (const ex of runsOf(sim, 1)) expect(ex.t1 - ex.t0).toBeCloseTo(10.1, 3);
  });

  it('a rest longer than 60 days is not "stuck"', () => {
    const sim = simulate(proto([makeStep('Rest', { time: 90 * 86400 }), makeStep('CC_DChg', { rate: 0.5, volt: 2.5 })]), cell);
    expect(sim.stopped).toBe('end');
    expect(sim.execs.map((e) => e.reason)).toEqual(['time', 'voltage']);
  });

  it('tau <= 0 does not produce NaN', () => {
    const sim = simulate(proto([makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 })]), { ...cell, tau: 0 });
    expect(sim.stopped).toBe('end');
    expect(Number.isFinite(sim.duration)).toBe(true);
  });

  it('a loop over only unsupported steps terminates', () => {
    const u = makeStep('Unknown', { code: 99 });
    const sim = simulate(proto([u, makeStep('Cycle', { target: u.id, count: 1e9 })]), cell);
    expect(sim.stopped).toBe('budget');
    expect(sim.events.length).toBe(1);
  });
});

describe('compressed view', () => {
  it('keeps the first 2 runs of every loop, marks the rest as breaks, keeps one-off steps', async () => {
    const { compressSim } = await import('../src/core/compress.js');
    const aging = makeStep('Rest', { time: 3 * 86400 });
    const a = makeStep('CC_DChg', { rate: 1, volt: 2.5 });
    const b = makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 });
    const c = makeStep('CC_DChg', { rate: 1, volt: 2.5 });
    const d = makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 });
    const p = proto([aging, a, b, makeStep('Cycle', { target: a.id, count: 3 }), c, d, makeStep('Cycle', { target: c.id, count: 47 }), makeStep('Cycle', { target: a.id, count: 4 })]);
    const sim = simulate(p, { ...cell, initialSoc: 1 });
    const z = compressSim(sim, p.steps, 2);
    const kept = (i) => z.execs.filter((e) => e.stepIndex === i).length;
    expect(kept(0)).toBe(1);        // aging once
    expect(kept(1)).toBe(4);        // 2 outer x 2 inner
    expect(kept(4)).toBe(4);
    expect(z.breaks.length).toBeGreaterThan(0);
    const skippedRuns = z.breaks.reduce((s, x) => s + x.runs, 0);
    // aging is shortened to its first and last 2 h
    const ag = z.execs.find((e) => e.stepIndex === 0);
    expect(ag.t1 - ag.t0).toBeCloseTo(4 * 3600, 0);
    expect(z.breaks.some((b) => b.kind === 'time' && Math.abs(b.time - (3 * 86400 - 4 * 3600)) < 1)).toBe(true);
    // brackets: outer ×4 shows 2, inner ×3 and ×47 show 2 in each shown outer pass
    const br = (i) => z.loops.filter((l) => l.cycleIndex === i).map((l) => `${l.shown}/${l.count}@${l.depth}`);
    expect(br(7)).toEqual(['2/4@0']);
    expect(br(3)).toEqual(['2/3@1', '2/3@1']);
    expect(br(6)).toEqual(['2/47@1', '2/47@1']);
    expect(skippedRuns + z.execs.length).toBe(sim.execs.length);
    expect(z.duration).toBeLessThan(sim.duration / 5);
    expect(z.tReal[z.tReal.length - 1]).toBeLessThanOrEqual(sim.duration);
    for (let k = 1; k < z.t.length; k += 1) expect(z.t[k]).toBeGreaterThanOrEqual(z.t[k - 1]);
    // compressed <-> real time round-trips for every kept run
    for (const e of z.execs.slice(0, 6)) {
      const real = sim.execs.find((x) => x.stepIndex === e.stepIndex && x.pass === e.pass);
      expect(z.mapT(real.t0)).toBeCloseTo(e.t0, 3);
      expect(z.realT(e.t0 + 1)).toBeCloseTo(real.t0 + 1, 0);
    }
    // a run that was cut has no place on the compressed axis
    const cut = sim.execs.find((x) => x.stepIndex === 4 && x.pass === 3);
    expect(z.mapT((cut.t0 + cut.t1) / 2)).toBeNull();
  });
  it('returns null when nothing loops more than twice', async () => {
    const { compressSim } = await import('../src/core/compress.js');
    const q = proto([makeStep('Rest', { time: 60 })]);
    expect(compressSim(simulate(q, cell), q.steps, 2)).toBeNull();
  });
});

// Reference values from an independent fixed-step simulator (written separately, in
// Python, converged at dt = 0.01-0.05 s): the app must match it, not its own past output.
describe('CV accuracy against an independent reference', () => {
  const cases = [
    ['C/2 CC-CV to 4.2 V from 30 %', { ...defaultCell('NMC'), initialSoc: 0.3 }, makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 }), 5804.9],
    ['2C CC-CV discharge, stiff LFP cell', { ...defaultCell('LFP'), initialSoc: 1, r0: 0.2, r1: 0, tau: 10 }, makeStep('CCCV_DChg', { rate: 2, volt: 3.6, stopRate: 0.05, time: 600 }), 136.3],
    ['CV at the OCV kink, very low R0', { ...defaultCell('NMC'), initialSoc: 0, r0: 0.01, r1: 0.1, tau: 3000 }, makeStep('CV_Chg', { rate: 0.05, volt: 3.35, stopRate: 0.02 }), 2122.9],
    ['CV current collapsing within one step', { ...defaultCell('LFP'), initialSoc: 0.7, r0: 0.01, r1: 0.3, tau: 900 }, makeStep('CV_Chg', { rate: 2, volt: 3.6, stopRate: 0.3, cap: 0.3 }), 541.2],
  ];
  for (const [name, c, step, ref] of cases) {
    it(name, () => {
      const sim = simulate({ ...emptyProtocol(), steps: [step], safety: {} }, c);
      const d = sim.execs[0].t1 - sim.execs[0].t0;
      expect(sim.execs[0].reason).toBe('current');
      expect(Math.abs(d - ref) / ref).toBeLessThan(0.003);
    });
  }
});
