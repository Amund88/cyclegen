// Starter protocols, built relative to the cell so they fit any chemistry.

import { emptyProtocol, makeStep } from './protocol.js';

const safetyFor = (cell) => ({
  vUpper: +(cell.vMax + 0.05).toFixed(3),
  vLower: +(cell.vMin - 0.1).toFixed(3),
  cUpper: null,
});

function base(name, cell, steps, remark = '') {
  return { ...emptyProtocol(), name, remark, steps, safety: safetyFor(cell) };
}

export const EXAMPLES = {
  formation: {
    label: 'Formation + capacity check',
    build(cell) {
      const s = [];
      const f0 = makeStep('CCCV_Chg', { rate: 0.1, volt: cell.vMax, stopRate: 0.02 });
      s.push(makeStep('Rest', { time: 4 * 3600 }));
      s.push(f0);
      s.push(makeStep('Rest', { time: 1800 }));
      s.push(makeStep('CC_DChg', { rate: 0.1, volt: cell.vMin }));
      s.push(makeStep('Rest', { time: 1800 }));
      s.push(makeStep('Cycle', { target: f0.id, count: 2 }));
      const c0 = makeStep('CCCV_Chg', { rate: 1 / 3, volt: cell.vMax, stopRate: 0.05 });
      s.push(c0);
      s.push(makeStep('Rest', { time: 1800 }));
      s.push(makeStep('CC_DChg', { rate: 1 / 3, volt: cell.vMin }));
      s.push(makeStep('Rest', { time: 1800 }));
      s.push(makeStep('Cycle', { target: c0.id, count: 3 }));
      return base('Formation', cell, s, '2x C/10 then 3x C/3');
    },
  },
  cycleLife: {
    label: 'Cycle life with periodic RPT',
    build(cell) {
      const s = [];
      const rpt = makeStep('CCCV_Chg', { rate: 1 / 3, volt: cell.vMax, stopRate: 0.05 });
      s.push(rpt);
      s.push(makeStep('Rest', { time: 1800 }));
      s.push(makeStep('CC_DChg', { rate: 1 / 3, volt: cell.vMin }));
      s.push(makeStep('Rest', { time: 1800 }));
      const cyc = makeStep('CCCV_Chg', { rate: 1, volt: cell.vMax, stopRate: 0.05 });
      s.push(cyc);
      s.push(makeStep('Rest', { time: 600 }));
      s.push(makeStep('CC_DChg', { rate: 1, volt: cell.vMin }));
      s.push(makeStep('Rest', { time: 600 }));
      s.push(makeStep('Cycle', { target: cyc.id, count: 100 }));
      s.push(makeStep('Cycle', { target: rpt.id, count: 5 }));
      return base('Cycle life 1C/1C', cell, s, 'C/3 RPT every 100 cycles');
    },
  },
  rate: {
    label: 'Rate capability',
    build(cell) {
      const s = [];
      for (const r of [0.2, 0.5, 1, 2]) {
        s.push(makeStep('CCCV_Chg', { rate: 0.5, volt: cell.vMax, stopRate: 0.05 }));
        s.push(makeStep('Rest', { time: 1800 }));
        s.push(makeStep('CC_DChg', { rate: r, volt: cell.vMin }));
        s.push(makeStep('Rest', { time: 1800 }));
      }
      return base('Rate capability', cell, s, 'C/2 charge; 0.2C/0.5C/1C/2C discharge');
    },
  },
  pulse: {
    label: 'Pulse resistance (HPPC-style)',
    build(cell) {
      const s = [];
      s.push(makeStep('CCCV_Chg', { rate: 0.5, volt: cell.vMax, stopRate: 0.05 }));
      const r0 = makeStep('Rest', { time: 3600 });
      s.push(r0);
      s.push(makeStep('CC_DChg', { rate: 1, volt: cell.vMin, time: 10 }));
      s.push(makeStep('Rest', { time: 40 }));
      s.push(makeStep('CC_Chg', { rate: 0.75, volt: cell.vMax, time: 10 }));
      s.push(makeStep('Rest', { time: 40 }));
      s.push(makeStep('CC_DChg', { rate: 1 / 3, volt: cell.vMin, cap: 0.1 }));
      s.push(makeStep('Cycle', { target: r0.id, count: 9 }));
      return base('Pulse resistance', cell, s, 'pulses every 10 % SOC');
    },
  },
  buggy: {
    label: 'Buggy protocol (for the inspector)',
    build(cell) {
      const s = [];
      const top = makeStep('CCCV_Chg', { rate: 0.5, volt: cell.vMax, stopRate: 0.05 });
      s.push(top);
      // Top-up after a CC-CV to the same voltage: ends immediately.
      s.push(makeStep('CC_Chg', { rate: 0.2, volt: cell.vMax }));
      s.push(makeStep('Rest', { time: 600 }));
      // Discharge by time only (no cutoff voltage): 2.5 h at C/2 is more than the cell holds.
      s.push(makeStep('CC_DChg', { rate: 0.5, time: 2.5 * 3600 }));
      s.push(makeStep('Rest', { time: 600 }));
      s.push(makeStep('Cycle', { target: top.id, count: 1 }));
      const p = base('Buggy example', cell, s, 'do not run');
      // Safety window equal to the charge voltage: trips at the end of charge.
      p.safety = { vUpper: cell.vMax, vLower: cell.vMin - 0.1, cUpper: null };
      return p;
    },
  },
};
