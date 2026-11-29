// Random protocols (valid and broken) through simulate -> lint -> compress ->
// export -> import, checking invariants that must hold for any input.
import { describe, it, expect } from 'vitest';
import { defaultCell, CHEMISTRIES } from '../src/core/cell.js';
import { makeStep, emptyProtocol } from '../src/core/protocol.js';
import { simulate } from '../src/core/simulate.js';
import { lint } from '../src/core/lint.js';
import { compressSim } from '../src/core/compress.js';
import { writeNeware, readNeware, fileToProtocol, exportFiles } from '../src/neware/format.js';

function random(seed) {
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  return { rnd, pick: (a) => a[Math.floor(rnd() * a.length)], maybe: (p, v) => (rnd() < p ? v : undefined) };
}
const TYPES = ['Rest', 'CC_Chg', 'CC_DChg', 'CV_Chg', 'CV_DChg', 'CCCV_Chg', 'CCCV_DChg', 'Pause'];

function randomCase(seed) {
  const { rnd, pick, maybe } = random(seed);
  const chem = pick(Object.keys(CHEMISTRIES));
  const cell = { ...defaultCell(chem), capacityAh: pick([0.05, 3, 50]), initialSoc: pick([0, 0.3, 1]), startEmpty: rnd() < 0.15 };
  const steps = [];
  const n = 1 + Math.floor(rnd() * 7);
  for (let k = 0; k < n; k += 1) {
    const step = makeStep(pick(TYPES), {
      rate: maybe(0.8, pick([0.02, 1 / 3, 1, 5])), volt: maybe(0.8, pick([cell.vMax, cell.vMin, (cell.vMax + cell.vMin) / 2])),
      stopRate: maybe(0.6, pick([0.01, 0.05, 0.5])), time: maybe(0.5, pick([0.5, 600, 3 * 86400])), cap: maybe(0.2, pick([0.05, 1.2])),
      label: maybe(0.3, pick(['Aging', 'før'])), safety: maybe(0.1, { vUpper: cell.vMax + 0.05, vLower: null, cUpper: null }),
      record: maybe(0.1, { time: 0.1, volt: null, curr: null }),
    });
    for (const key of Object.keys(step)) if (step[key] === undefined) delete step[key];
    steps.push(step);
    if (rnd() < 0.25 && steps.length > 1) steps.push(makeStep('Cycle', { target: pick(steps).id, count: pick([1, 3, 47, 0]) }));
  }
  const safety = pick([{ vUpper: cell.vMax + 0.05, vLower: cell.vMin - 0.1, cUpper: null }, { vUpper: null, vLower: null, cUpper: null }]);
  return { cell, p: { ...emptyProtocol(), name: 'fuzz', steps, safety }, ignoreSafety: rnd() < 0.3 };
}

describe('fuzz: invariants on random protocols', { timeout: 60000 }, () => {
  it('holds for 150 random protocols', () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const { cell, p, ignoreSafety } = randomCase(seed);
      const sim = simulate(p, cell, { ignoreSafety, maxSamples: 50000 });
      for (let k = 1; k < sim.t.length; k += 1) expect(sim.t[k]).toBeGreaterThanOrEqual(sim.t[k - 1]);
      for (const e of sim.execs) {
        expect(e.reason).toBeTruthy();
        let q = 0;
        // the current is linear between samples (constant in CC, a ramp in a CV taper)
        for (let j = e.sampleStart + 1; j < e.sampleEnd; j += 1) q += (((sim.c[j] + sim.c[j - 1]) / 2) * (sim.t[j] - sim.t[j - 1])) / 3600;
        expect(Math.abs(q - (e.socEnd - e.socStart))).toBeLessThan(1e-4); // charge conserved
      }
      for (const x of lint(p, cell, sim)) expect(x.message).not.toMatch(/undefined|NaN/);
      const z = compressSim(sim, p.steps, 2);
      if (z) for (let k = 1; k < z.t.length; k += 1) expect(z.t[k]).toBeGreaterThanOrEqual(z.t[k - 1]);
      const [file] = exportFiles(p, cell);
      expect(file.xml).toMatch(/^[\x00-\x7e]*$/);
      expect(file.xml).not.toMatch(/NaN|undefined|Infinity/);
      if (p.steps[p.steps.length - 1].type !== 'Pause') { // a final pause *is* the End step
        const back = fileToProtocol(readNeware(file.xml), cell.capacityAh, 'x');
        expect(writeNeware({ ...back, remark: readNeware(file.xml).meta.remark }, cell)).toBe(file.xml);
      }
    }
  });
});
