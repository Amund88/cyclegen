// Writes examples/bts-check.xml: a short step file whose run on a real channel answers
// what the app still assumes about BTS (see README, "Still to confirm"):
//
//   steps 1-2  Rest 10 s, looped with Cycle_Count = 3. Count the Rest runs in the data:
//              3 runs means Cycle_Count is the total (assumed), 4 means repeats after the first.
//   step 3     CC charge 0.5 A with Cap = 0.1 Ah (written as 0.1 x 3.6e9) and a 30 min backstop.
//              It should end on capacity after 12 min. Ending after < 1 s or at 30 min means the
//              Cap unit is wrong by orders of magnitude.
//   step 4     CV charge at 4.10 V with Curr = 0.2 A. If the current goes above 0.2 A at the
//              start, BTS ignores Curr on a CV step (the app assumes it is honoured as a limit).
//   step 5     CV discharge at 3.70 V (code 19) and step 6 CC-CV discharge to 3.60 V (code 20):
//              check that BTS shows them as CV discharge and CC-CV discharge.
//
// Written for a 1 Ah cell at 30-70 % SOC; scale nothing, the currents are small on purpose.
//   node tools/bts-check.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { emptyProtocol, makeStep } from '../src/core/protocol.js';
import { writeNeware } from '../src/neware/format.js';
import { writeBts8 } from '../src/neware/bts8.js';
import { defaultCell } from '../src/core/cell.js';

const cell = { ...defaultCell('NMC'), capacityAh: 1 };
const p = emptyProtocol();
p.name = 'bts-check';
p.remark = 'CycleGen BTS check: loop count, Cap unit, CV current limit, step codes 19/20';
p.safety = { vUpper: 4.25, vLower: 3.0, cUpper: 1.0 };
p.record = { time: 1, volt: 0.005 };
const rest = makeStep('Rest', { time: 10 });
p.steps = [
  rest,
  makeStep('Cycle', { target: rest.id, count: 3 }),
  makeStep('CC_Chg', { rate: 0.5, volt: 4.2, cap: 0.1, time: 1800 }),
  makeStep('CV_Chg', { volt: 4.1, rate: 0.2, stopRate: 0.05, time: 600 }),
  makeStep('CV_DChg', { volt: 3.7, rate: 0.2, stopRate: 0.05, time: 600 }),
  makeStep('CCCV_DChg', { rate: 0.2, volt: 3.6, stopRate: 0.05, time: 600 }),
];

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'bts-check.xml');
fs.writeFileSync(out, writeNeware(p, cell));
console.log(`wrote ${out}`);

// The same steps for BTS 8, plus a CC-CV charge with its own safety limits (which moves the
// limits from the file onto the steps). Fixed date and id, so a re-run changes nothing.
const p8 = {
  ...p,
  name: 'bts8-check',
  remark: 'CycleGen BTS 8 check: units, step codes, CC-CV, limits per step',
  steps: [...p.steps, makeStep('CCCV_Chg', { rate: 0.2, volt: 3.9, stopRate: 0.05, time: 600, safety: { vUpper: 4.0, vLower: 3.0, cUpper: 0.5 } })],
};
const out8 = path.join(path.dirname(out), 'bts8-check.xml');
fs.writeFileSync(out8, writeBts8(p8, cell, { date: new Date('2026-01-01T00:00:00Z'), guid: '00000000-0000-4000-8000-000000000008' }));
console.log(`wrote ${out8}`);
