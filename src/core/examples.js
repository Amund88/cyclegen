// Starter protocols, built relative to the cell so they fit any chemistry.

import { emptyProtocol, makeStep } from './protocol.js';

export const safetyFor = (cell) => ({
  vUpper: +(cell.vMax + 0.05).toFixed(3),
  vLower: +(cell.vMin - 0.1).toFixed(3),
  cUpper: null,
});

function base(name, cell, steps, remark = '') {
  return { ...emptyProtocol(), name, remark, steps, safety: safetyFor(cell) };
}

// Formation, as configurable as a process engineer needs it. Every phase is a
// labelled step so it reads as wetting → formation → aging → (degassing) →
// capacity check → storage SOC on the time axis.
export const FORMATION_DEFAULTS = {
  wettingH: 12,       // rest before the first charge
  zeroV: true,        // cell starts at 0 V: precharge it before anything else
  zeroRate: 0.02,     // C, precharge current from 0 V
  zeroVolt: null,     // V, precharge until; null = 30 % into the cell window (~3.0 V for NMC)
  preRate: 0.05,      // C, gentle initial charge (SEI)
  prePct: 10,         // % of nominal for the gentle part; 0 = skip
  formRate: 0.1,      // C, formation charge
  formStop: 0.02,     // C, CV stop current
  agingD: 3,          // days on aging rest
  agingSocPct: 100,   // SOC during aging (discharges to it first if < 100)
  degas: false,       // pouch cells: take off the tester after aging
  degasH: 2,          // assumed time off the tester
  checkCycles: 3,     // capacity check cycles
  checkRate: 1 / 3,   // C
  storeSocPct: 40,    // SOC to leave the cell at; 0 = end discharged
};

// What is wrong with a set of formation options: { key, message }, or null.
export function formationProblem(o, cell) {
  for (const [k, d] of Object.entries(FORMATION_DEFAULTS)) {
    const v = o[k];
    if (typeof d === 'boolean') { if (typeof v !== 'boolean') return { key: k, message: `${k} must be true or false.` }; continue; }
    if (k === 'zeroVolt' && v == null) continue;
    if (/(Rate|Stop)$/.test(k) ? !(v > 0) : !(v >= 0)) return { key: k, message: `${k} must be a number ${/(Rate|Stop)$/.test(k) ? '>' : '≥'} 0.` };
    if (/Pct$/.test(k) && v > 100) return { key: k, message: `${k} must be 0–100 %.` };
  }
  if (!Number.isInteger(o.checkCycles)) return { key: 'checkCycles', message: 'checkCycles must be a whole number.' };
  // Lower protection comes back on after the precharge: it has to end above that limit.
  const low = safetyFor(cell).vLower;
  if (o.zeroV && o.zeroVolt != null && !(o.zeroVolt > low && o.zeroVolt < cell.vMax)) return { key: 'zeroVolt', message: `zeroVolt: must be between ${low} V (the lower safety limit, back on after the precharge) and ${cell.vMax} V.` };
  return null;
}

export const precharge0VTarget = (cell) => +(cell.vMin + 0.3 * (cell.vMax - cell.vMin)).toFixed(2);

export function buildFormation(cell, options = {}) {
  const o = { ...FORMATION_DEFAULTS, ...options };
  const s = [];
  const sf = safetyFor(cell);
  // From 0 V the cell is far below the lower safety limit: switch lower-voltage
  // protection off for the steps before it is precharged, or step 1 trips it.
  const lowOff = o.zeroV ? { safety: { ...sf, vLower: null } } : {};
  if (o.wettingH > 0) s.push(makeStep('Rest', { time: o.wettingH * 3600, label: 'Wetting', ...lowOff }));
  if (o.zeroV) {
    s.push(makeStep('CC_Chg', { rate: o.zeroRate, volt: o.zeroVolt ?? precharge0VTarget(cell), label: 'Precharge (0 V)', ...lowOff }));
  }
  if (o.prePct > 0) s.push(makeStep('CC_Chg', { rate: o.preRate, volt: cell.vMax, cap: o.prePct / 100, label: 'Initial charge' }));
  s.push(makeStep('CCCV_Chg', { rate: o.formRate, volt: cell.vMax, stopRate: o.formStop, label: 'Formation charge' }));
  s.push(makeStep('Rest', { time: 1800 }));
  if (o.agingSocPct < 100) {
    s.push(makeStep('CC_DChg', { rate: o.formRate, volt: cell.vMin, cap: (100 - o.agingSocPct) / 100, label: 'To aging SOC' }));
  }
  if (o.agingD > 0) s.push(makeStep('Rest', { time: o.agingD * 86400, label: 'Aging' }));
  if (o.degas) s.push(makeStep('Pause', { time: o.degasH * 3600, label: 'Degassing' }));
  let soc = o.agingSocPct; // where the cell is now, in % (degassing doesn't change it)
  if (o.checkCycles > 0) {
    // A capacity check discharges from full; after aging below 100 % charge first.
    if (soc < 100) s.push(makeStep('CCCV_Chg', { rate: o.checkRate, volt: cell.vMax, stopRate: 0.05, label: 'Charge for check' }));
    const first = makeStep('CC_DChg', { rate: o.checkRate, volt: cell.vMin, label: 'Capacity check' });
    s.push(first);
    s.push(makeStep('Rest', { time: 1800 }));
    s.push(makeStep('CCCV_Chg', { rate: o.checkRate, volt: cell.vMax, stopRate: 0.05 }));
    s.push(makeStep('Rest', { time: 1800 }));
    if (o.checkCycles > 1) s.push(makeStep('Cycle', { target: first.id, count: o.checkCycles }));
    soc = 100;
  }
  // Storage SOC, counted from where the cell is (full after a check, else the aging SOC).
  if (o.storeSocPct < soc) {
    s.push(makeStep('CC_DChg', { rate: o.checkRate, volt: cell.vMin, cap: o.storeSocPct > 0 ? (soc - o.storeSocPct) / 100 : undefined, label: o.storeSocPct > 0 ? 'Storage SOC' : 'Discharge' }));
  } else if (o.storeSocPct > soc) {
    s.push(makeStep(o.storeSocPct >= 100 ? 'CCCV_Chg' : 'CC_Chg', {
      rate: o.checkRate, volt: cell.vMax, ...(o.storeSocPct >= 100 ? { stopRate: 0.05 } : { cap: (o.storeSocPct - soc) / 100 }), label: 'Storage SOC',
    }));
  }
  for (const x of s) if (x.cap === undefined) delete x.cap;
  const parts = [o.zeroV ? 'from 0 V' : '', o.agingD > 0 ? `${o.agingD} d aging` : '', o.degas ? 'degassing' : '',
    o.checkCycles > 0 ? `${o.checkCycles}x capacity check` : ''].filter(Boolean).join(', ');
  const p = base('Formation', cell, s, parts);
  if (o.zeroV) p.start = { empty: true, soc: 0 }; // precharging from 0 V only makes sense from 0 V
  return p;
}

// Pulse test: at each SOC a rest, a discharge pulse and (optionally) a charge pulse. The
// pulses and the rests right after them record fast; the rest of the test does not.
export const PULSE_DEFAULTS = {
  chargeRate: 0.5,    // C, full charge at the start
  socStepPct: 10,     // % of nominal between the pulse points
  points: 9,          // pulse points: 90 %, 80 % … with the defaults
  stepRate: 1 / 3,    // C, discharge between the points
  restMin: 60,        // min, rest before each pulse
  dchgRate: 1,        // C, discharge pulse
  chgRate: 0.75,      // C, charge pulse; 0 = none
  pulseS: 10,         // s, length of each pulse
  relaxS: 40,         // s, rest after each pulse
  recordS: 0.1,       // s, record interval during pulses and the rests after them
};

// What is wrong with a set of pulse options: { key, message }, or null.
export function pulseProblem(o) {
  for (const k of Object.keys(PULSE_DEFAULTS)) {
    if (!(typeof o[k] === 'number' && Number.isFinite(o[k]) && (o[k] > 0 || (k === 'chgRate' && o[k] === 0)))) return { key: k, message: `${k} must be a number > 0.` };
  }
  if (!Number.isInteger(o.points)) return { key: 'points', message: 'The number of points must be a whole number.' };
  if (o.points * o.socStepPct > 100) return { key: 'points', message: `${o.points} points of ${o.socStepPct} % is more than the cell holds.` };
  const short = ['recordS', 'pulseS', 'relaxS'].find((k) => o[k] < 0.001);
  return short ? { key: short, message: `${short}: 0.001 s or more.` } : null;
}

export function buildPulse(cell, options = {}) {
  const o = { ...PULSE_DEFAULTS, ...options };
  const fast = () => ({ record: { time: o.recordS, volt: null, curr: null } });
  // Step down first: a charge pulse at 100 % SOC would hit the cutoff at once.
  const down = makeStep('CC_DChg', { rate: o.stepRate, volt: cell.vMin, cap: o.socStepPct / 100, label: 'To next SOC' });
  const s = [
    makeStep('CCCV_Chg', { rate: o.chargeRate, volt: cell.vMax, stopRate: 0.05, label: 'Full charge' }),
    makeStep('Rest', { time: o.restMin * 60 }),
    down,
    makeStep('Rest', { time: o.restMin * 60 }),
    makeStep('CC_DChg', { rate: o.dchgRate, volt: cell.vMin, time: o.pulseS, label: 'Discharge pulse', ...fast() }),
    makeStep('Rest', { time: o.relaxS, ...fast() }),
  ];
  if (o.chgRate > 0) {
    s.push(makeStep('CC_Chg', { rate: o.chgRate, volt: cell.vMax, time: o.pulseS, label: 'Charge pulse', ...fast() }));
    s.push(makeStep('Rest', { time: o.relaxS, ...fast() }));
  }
  if (o.points > 1) s.push(makeStep('Cycle', { target: down.id, count: o.points }));
  const rate = (c) => `${+c.toPrecision(3)}C`;
  return base('Pulse resistance', cell, s, `${o.points} SOC points, ${o.socStepPct} % apart; ${o.pulseS} s pulses ${rate(o.dchgRate)} dch${o.chgRate > 0 ? `, ${rate(o.chgRate)} ch` : ''}`);
}

export const EXAMPLES = {
  formation: {
    label: 'Formation…',
    build: (cell, options) => buildFormation(cell, options),
  },
  formationCycling: {
    label: 'Formation + degassing + 4× (3 checkups + 47 cycles)',
    build(cell) {
      const p = buildFormation(cell, { degas: true, checkCycles: 0, storeSocPct: 100 });
      const ck = makeStep('CC_DChg', { rate: 1 / 3, volt: cell.vMin, label: 'Checkup' });
      const cy = makeStep('CC_DChg', { rate: 1, volt: cell.vMin, label: 'Cycling' });
      p.steps.push(
        ck, makeStep('Rest', { time: 1800 }), makeStep('CCCV_Chg', { rate: 1 / 3, volt: cell.vMax, stopRate: 0.05 }), makeStep('Rest', { time: 1800 }),
        makeStep('Cycle', { target: ck.id, count: 3 }),
        cy, makeStep('Rest', { time: 600 }), makeStep('CCCV_Chg', { rate: 0.5, volt: cell.vMax, stopRate: 0.05 }), makeStep('Rest', { time: 600 }),
        makeStep('Cycle', { target: cy.id, count: 47 }),
        makeStep('Cycle', { target: ck.id, count: 4 }),
      );
      p.name = 'Formation_cycling';
      p.remark = 'Formation from 0 V, 3 d aging, degassing; 4x (3 checkups C/3 + 47 cycles 1C dch, C/2 ch)';
      return p;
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
    label: 'Pulse resistance (HPPC-style)…',
    build: (cell, options) => buildPulse(cell, options),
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
