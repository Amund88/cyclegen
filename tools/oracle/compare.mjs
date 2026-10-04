// Compare the app's simulator with the independent reference in oracle.py
// (fixed time step, written from the spec, no shared code).
//   node tools/oracle/compare.mjs [seed] [count]
// Disagreements beyond 2 s + 0.3 % are listed; re-run those with DT=0.02 to see
// whether the reference's own 1 s step explains them. The reference has no
// bisection, so it overshoots limits on fast steps (e.g. a 10C step ending on
// capacity) and the following step then differs too.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { defaultCell, CHEMISTRIES } from '../../src/core/cell.js';
import { makeStep, emptyProtocol } from '../../src/core/protocol.js';
import { EXAMPLES } from '../../src/core/examples.js';
import { simulate } from '../../src/core/simulate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let seed = Number(process.argv[2] ?? 5);
const count = Number(process.argv[3] ?? 200);
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const maybe = (p, v) => (rnd() < p ? v : undefined);

const cases = [];
for (const chem of ['NMC', 'LFP', 'LTO']) {
  const cell = defaultCell(chem);
  for (const k of ['formation', 'rate', 'pulse', 'buggy']) {
    const p = EXAMPLES[k].build(cell);
    cases.push({ name: `${chem}/${k}`, p, cell: { ...cell, startEmpty: !!p.start?.empty, initialSoc: p.start?.soc ?? 0.3 } });
  }
}
const TYPES = ['Rest', 'CC_Chg', 'CC_DChg', 'CV_Chg', 'CV_DChg', 'CCCV_Chg', 'CCCV_DChg', 'Pause'];
for (let tries = 0; cases.length < count && tries < 20000; tries += 1) {
  const chem = pick(Object.keys(CHEMISTRIES));
  const cell = { ...defaultCell(chem), initialSoc: pick([0, 0.3, 0.7, 1]), startEmpty: rnd() < 0.15, r0: pick([0.01, 0.05, 0.2]), r1: pick([0, 0.1, 0.3]), tau: pick([10, 900, 3000]) };
  const steps = [];
  for (let k = 0, n = 1 + Math.floor(rnd() * 6); k < n; k += 1) {
    const st = makeStep(pick(TYPES), {
      rate: maybe(0.85, pick([0.05, 0.2, 0.5, 1, 2])), volt: pick([cell.vMax, cell.vMin, (cell.vMax + cell.vMin) / 2, cell.vMax - 0.05, undefined]),
      stopRate: maybe(0.7, pick([0.02, 0.05, 0.3])), time: maybe(0.5, pick([5, 60, 600, 3600, 20000])), cap: maybe(0.2, pick([0.05, 0.3, 1.1])),
    });
    for (const key of Object.keys(st)) if (st[key] === undefined) delete st[key];
    steps.push(st);
    if (rnd() < 0.3 && steps.length > 1) steps.push(makeStep('Cycle', { target: pick(steps.filter((x) => x.type !== 'Cycle')).id, count: pick([2, 3, 5]) }));
  }
  const safety = pick([{ vUpper: cell.vMax + 0.05, vLower: cell.vMin - 0.1, cUpper: null }, { vUpper: null, vLower: null, cUpper: null }, { vUpper: cell.vMax + 0.05, vLower: cell.vMin - 0.1, cUpper: 1.5 }]);
  const p = { ...emptyProtocol(), steps, safety };
  const ignoreSafety = rnd() < 0.3;
  if (simulate(p, cell, { ignoreSafety }).duration > 3 * 86400) continue; // keep the reference fast
  cases.push({ name: `rand${cases.length}`, p, cell, ignoreSafety });
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oracle-'));
fs.writeFileSync(path.join(dir, 'cases.json'), JSON.stringify({ chem: CHEMISTRIES, cases }));
execFileSync('python3', [path.join(here, 'oracle.py'), path.join(dir, 'cases.json'), path.join(dir, 'out.json')], { stdio: 'inherit' });
const ref = JSON.parse(fs.readFileSync(path.join(dir, 'out.json')));

let bad = 0;
cases.forEach((c, i) => {
  const sim = simulate(c.p, c.cell, { ignoreSafety: !!c.ignoreSafety });
  const a = sim.execs.map((e) => ({ step: e.stepIndex, dur: e.t1 - e.t0, reason: e.reason }));
  const o = ref[i].execs;
  let problem = a.length !== o.length ? `${a.length} runs, reference ${o.length}` : null;
  for (let k = 0; k < Math.min(a.length, o.length) && !problem; k += 1) {
    const tol = 2 + 0.003 * o[k].dur + (c.p.steps[a[k].step].type === 'Rest' ? 10 : 0);
    if (a[k].step !== o[k].step || a[k].reason !== o[k].reason || Math.abs(a[k].dur - o[k].dur) > tol) {
      problem = `run ${k} step ${a[k].step + 1} (${c.p.steps[a[k].step].type}): ${a[k].dur.toFixed(1)} s ${a[k].reason}, reference ${o[k].dur.toFixed(1)} s ${o[k].reason}`;
    }
  }
  if (problem) { bad += 1; console.log(`${c.name}: ${problem}`); }
});
console.log(`${cases.length} protocols, ${bad} disagree with the reference`);
