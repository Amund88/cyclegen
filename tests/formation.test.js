import { describe, it, expect } from 'vitest';
import { buildFormation, precharge0VTarget } from '../src/core/examples.js';
import { ocv, FRESH_SOC } from '../src/core/cell.js';
import { simulate } from '../src/core/simulate.js';
import { lint } from '../src/core/lint.js';
import { defaultCell } from '../src/core/cell.js';
import { emptyProtocol, makeStep, splitAtPauses, inferStart } from '../src/core/protocol.js';
import { fmtAmps } from '../src/core/format.js';
import { exportFiles, writeNeware, readNeware, fileToProtocol } from '../src/neware/format.js';

const cell = { ...defaultCell('NMC'), startEmpty: true };
const byLabel = (p, sim, label) => {
  const i = p.steps.findIndex((s) => s.label === label);
  return sim.execs.filter((e) => e.stepIndex === i);
};

describe('formation template', () => {
  it('counts storage SOC from where the cell is, and charges before a capacity check', () => {
    const end = (o) => { const p = buildFormation(cell, o); const sim = simulate(p, cell); return { p, sim, soc: sim.soc[sim.soc.length - 1] }; };
    expect(end({ agingSocPct: 50, storeSocPct: 40, checkCycles: 0 }).soc).toBeCloseTo(0.4, 1);
    expect(end({ agingSocPct: 30, storeSocPct: 60, checkCycles: 0 }).soc).toBeCloseTo(0.6, 1);
    const { p, sim } = end({ agingSocPct: 50, checkCycles: 2 });
    expect(byLabel(p, sim, 'Capacity check')[0].socStart).toBeGreaterThan(0.98);
    expect(lint(p, cell, sim).filter((i) => i.severity !== 'info')).toEqual([]);
  });

  it('runs wetting → formation → aging → capacity check → storage SOC, with no problems', () => {
    const p = buildFormation(cell);
    const sim = simulate(p, cell);
    expect(sim.stopped).toBe('end');
    expect(lint(p, cell, sim).filter((i) => i.severity !== 'info')).toEqual([]);
    expect(byLabel(p, sim, 'Aging')[0].t1 - byLabel(p, sim, 'Aging')[0].t0).toBeCloseTo(3 * 86400, 3);
    const store = byLabel(p, sim, 'Storage SOC')[0];
    // a CC-CV to C/20 stops just short of 100 %, so a capacity-based target lands slightly low
    expect(Math.abs(store.socEnd - 0.4)).toBeLessThan(0.025);
    expect(p.steps.some((s) => s.type === 'Pause')).toBe(false);
  });

  it('ages at the requested SOC and adds degassing as an off-tester pause', () => {
    const p = buildFormation(cell, { degas: true, agingSocPct: 60, degasH: 3 });
    const sim = simulate(p, cell);
    const aging = byLabel(p, sim, 'Aging')[0];
    expect(Math.abs(aging.socStart - 0.6)).toBeLessThan(0.025);
    const degas = byLabel(p, sim, 'Degassing')[0];
    expect(degas.reason).toBe('pause');
    expect(degas.t1 - degas.t0).toBeCloseTo(3 * 3600, 3);
    expect(degas.t0).toBeCloseTo(aging.t1, 6); // right after aging
    const issues = lint(p, cell, sim);
    expect(issues.filter((i) => i.severity !== 'info')).toEqual([]);
    expect(issues.find((i) => i.code === 'pause-split')?.stepIndex).toBe(p.steps.indexOf(p.steps.find((s) => s.type === 'Pause')));
  });

  it('exports one file per part, each a valid Neware file with its own loop numbering', () => {
    const p = { ...buildFormation(cell, { degas: true }), exportMode: 'split' };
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

  it('a protocol without pauses exports as one file', () => {
    expect(exportFiles(buildFormation(cell), cell)).toHaveLength(1);
  });

  it('one file (default): degassing is an End step, the remark says where to restart, and it reads back as the pause', () => {
    const p = buildFormation(cell, { degas: true, checkCycles: 3 });
    const files = exportFiles(p, cell);
    expect(files.map((f) => f.name)).toEqual(['Formation.xml']);
    const pi = p.steps.findIndex((s) => s.type === 'Pause');
    const file = readNeware(files[0].xml);
    expect(file.steps[pi].type).toBe('End');
    expect(file.steps).toHaveLength(p.steps.length + 1); // plus the final End
    expect(file.meta.remark).toMatch(new RegExp(`stops at step ${pi + 1} \\(Degassing\\), restart from step ${pi + 2}`));
    const back = fileToProtocol(file, cell.capacityAh);
    expect(back.steps.map((s) => s.type)).toEqual(p.steps.map((s) => s.type));
    // loops still point at the same steps
    const loop = back.steps.find((s) => s.type === 'Cycle');
    const orig = p.steps.find((s) => s.type === 'Cycle');
    expect(back.steps.findIndex((s) => s.id === loop.target)).toBe(p.steps.findIndex((s) => s.id === orig.target));
    // read back, the End stops the run like the channel; restarted, it runs through like the protocol it came from
    const c = { ...cell, startEmpty: true };
    expect(back.steps[pi].fromEnd).toBe(true);
    const stopped = simulate(back, c);
    expect(stopped.stopped).toBe('end-mid');
    expect(stopped.events.find((e) => e.kind === 'end-mid').stepIndex).toBe(pi);
    expect(simulate(back, c, { restartAfterEnd: true }).stopped).toBe('end');
    expect(writeNeware(p, cell)).toContain(`<Step${pi + 1} Step_ID="${pi + 1}" Step_Type="6">`);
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

describe('precharge from 0 V', () => {
  it('a fresh cell starts at 0 V and reaches vMin after ~2 % of capacity', () => {
    expect(ocv(cell, FRESH_SOC)).toBeCloseTo(0, 9);
    expect(ocv(cell, 0)).toBeCloseTo(cell.vMin, 9);
  });

  it('wetting at 0 V does not trip the lower limit; precharge ends at its target voltage', () => {
    const p = buildFormation(cell);
    const sim = simulate(p, cell);
    expect(sim.stopped).toBe('end');
    expect(sim.v[0]).toBeCloseTo(0, 6);
    const pre = byLabel(p, sim, 'Precharge (0 V)')[0];
    expect(pre.reason).toBe('voltage');
    expect(pre.vEnd).toBeCloseTo(precharge0VTarget(cell), 3);
    // C/50 over ~3 % of capacity: between 1 and 3 hours
    expect((pre.t1 - pre.t0) / 3600).toBeGreaterThan(1);
    expect((pre.t1 - pre.t0) / 3600).toBeLessThan(3);
  });

  it('lower protection is off only for wetting and precharge, in the model and in the file', () => {
    const p = buildFormation(cell);
    const off = p.steps.filter((s) => s.safety && s.safety.vLower == null).map((s) => s.label);
    expect(off).toEqual(['Wetting', 'Precharge (0 V)']);
    const back = fileToProtocol(readNeware(exportFiles(p, cell)[0].xml), cell.capacityAh);
    expect(back.safety.vLower).toBeCloseTo(p.safety.vLower, 6);
    expect(back.steps.filter((s) => s.safety).length).toBe(2);
    expect(back.steps[0].safety.vLower).toBeNull();
    const notes = lint(p, cell, simulate(p, cell)).filter((i) => i.code === 'step-safety');
    expect(notes.map((i) => i.stepIndex)).toEqual([0, 1]);
  });

  it('without the 0 V option there is no precharge and no per-step limits', () => {
    const p = buildFormation({ ...cell, startEmpty: false, initialSoc: 0 }, { zeroV: false });
    expect(p.steps.some((s) => s.label === 'Precharge (0 V)' || s.safety)).toBe(false);
  });
});

describe('start state of protocols and opened files', () => {
  it('a formation with precharge from 0 V carries its own 0 V start', () => {
    expect(buildFormation(cell).start).toEqual({ empty: true, soc: 0 });
    expect(buildFormation(cell, { zeroV: false }).start).toBeUndefined();
  });

  it('opened parts get a sensible start: part 1 from 0 V, part 2 charged', () => {
    const p = { ...buildFormation(cell, { degas: true, checkCycles: 3 }), exportMode: 'split' };
    const [a, b] = exportFiles(p, cell).map((f) => fileToProtocol(readNeware(f.xml), cell.capacityAh));
    expect(inferStart(a, 0.3)).toEqual({ empty: true, soc: 0 });
    expect(inferStart(b, 0.3)).toEqual({ empty: false, soc: 1 });
    // and part 2 then runs clean from a charged cell
    const c = { ...defaultCell('NMC'), initialSoc: 1 };
    const sim = simulate(b, c);
    expect(sim.stopped).toBe('end');
    expect(lint(b, c, sim).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('falls back to the default for files that start with a normal charge', () => {
    const p = { ...emptyProtocol(), steps: [makeStep('CCCV_Chg', { rate: 0.5, volt: 4.2, stopRate: 0.05 })] };
    expect(inferStart(p, 0.3)).toEqual({ empty: false, soc: 0.3 });
  });

  it('C/3 of 3 Ah reads 1 A after a round trip', () => {
    expect(fmtAmps(0.333333333 * 3)).toBe('1 A');
  });
});
