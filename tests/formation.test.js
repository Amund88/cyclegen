import { describe, it, expect } from 'vitest';
import { buildFormation } from '../src/core/examples.js';
import { simulate } from '../src/core/simulate.js';
import { lint } from '../src/core/lint.js';
import { defaultCell } from '../src/core/cell.js';
import { emptyProtocol, makeStep, splitAtPauses } from '../src/core/protocol.js';
import { exportFiles, writeNeware, readNeware, fileToProtocol } from '../src/neware/format.js';

const cell = { ...defaultCell('NMC'), initialSoc: 0 };
const byLabel = (p, sim, label) => {
  const i = p.steps.findIndex((s) => s.label === label);
  return sim.execs.filter((e) => e.stepIndex === i);
};

describe('formation template', () => {
  it('runs wetting → formation → aging → capacity check → storage SOC, with no problems', () => {
    const p = buildFormation(cell);
    const sim = simulate(p, cell);
    expect(sim.stopped).toBe('end');
    expect(lint(p, cell, sim).filter((i) => i.severity !== 'info')).toEqual([]);
    expect(byLabel(p, sim, 'Aging')[0].t1 - byLabel(p, sim, 'Aging')[0].t0).toBeCloseTo(3 * 86400, 3);
    const store = byLabel(p, sim, 'Storage SOC')[0];
    expect(store.socEnd).toBeCloseTo(0.4, 2);
    expect(p.steps.some((s) => s.type === 'Pause')).toBe(false);
  });

  it('ages at the requested SOC and adds degassing as an off-tester pause', () => {
    const p = buildFormation(cell, { degas: true, agingSocPct: 60, degasH: 3 });
    const sim = simulate(p, cell);
    const aging = byLabel(p, sim, 'Aging')[0];
    expect(aging.socStart).toBeCloseTo(0.6, 2);
    const degas = byLabel(p, sim, 'Degassing')[0];
    expect(degas.reason).toBe('pause');
    expect(degas.t1 - degas.t0).toBeCloseTo(3 * 3600, 3);
    expect(degas.t0).toBeCloseTo(aging.t1, 6); // right after aging
    const issues = lint(p, cell, sim);
    expect(issues.filter((i) => i.severity !== 'info')).toEqual([]);
    expect(issues.find((i) => i.code === 'pause-split')?.stepIndex).toBe(p.steps.indexOf(p.steps.find((s) => s.type === 'Pause')));
  });

  it('exports one file per part, each a valid Neware file with its own loop numbering', () => {
    const p = buildFormation(cell, { degas: true });
    const files = exportFiles(p, cell);
    expect(files.map((f) => f.name)).toEqual(['Formation_part1.xml', 'Formation_part2.xml']);
    const [a, b] = files.map((f) => fileToProtocol(readNeware(f.xml), cell.capacityAh));
    const parts = splitAtPauses(p);
    expect(a.steps.map((s) => s.type)).toEqual(parts[0].protocol.steps.map((s) => s.type));
    expect(b.steps.map((s) => s.type)).toEqual(parts[1].protocol.steps.map((s) => s.type));
    const loop = b.steps.find((s) => s.type === 'Cycle');
    expect(b.steps.findIndex((s) => s.id === loop.target)).toBe(0); // capacity check loops back to the part's first step
    expect(readNeware(files[1].xml).meta.remark).toMatch(/part 2\/2, after Degassing/);
  });

  it('a protocol without pauses still exports as one file; writeNeware refuses pauses', () => {
    const p = buildFormation(cell);
    expect(exportFiles(p, cell)).toHaveLength(1);
    expect(() => writeNeware(buildFormation(cell, { degas: true }), cell)).toThrow(/pause/);
  });
});

describe('pause checks', () => {
  it('a pause inside a loop is an error; a trailing pause is a warning', () => {
    const a = makeStep('Rest', { time: 60 });
    const inLoop = { ...emptyProtocol(), steps: [a, makeStep('Pause', { time: 60 }), makeStep('Cycle', { target: a.id, count: 2 })] };
    expect(lint(inLoop, cell, null).map((i) => i.code)).toContain('pause-in-loop');
    const last = { ...emptyProtocol(), steps: [makeStep('Rest', { time: 60 }), makeStep('Pause', {})] };
    expect(lint(last, cell, null).map((i) => i.code)).toContain('pause-last');
  });

  it('a pause without a duration is assumed to be 2 h and never trips safety', () => {
    const p = { ...emptyProtocol(), steps: [makeStep('Pause', {})], safety: { vUpper: 1, vLower: 0.5 } };
    const sim = simulate(p, cell);
    expect(sim.stopped).toBe('end');
    expect(sim.execs[0].t1 - sim.execs[0].t0).toBeCloseTo(7200, 6);
  });
});
