// Moving a protocol to another voltage window (another chemistry, or new limits of the cell).
// Only values that clearly follow the old window move: a voltage at its top or bottom, the 0 V
// precharge target, and a safety limit just outside it (same margin). The rest is the user's own
// choice and is reported, not guessed.

import { isCurrentStep, STEP_TYPES } from './protocol.js';
import { precharge0VTarget } from './examples.js';

const TOL = 5e-4;
const MARGIN = 0.3; // V, a safety limit further out than this doesn't follow the window
const near = (a, b) => Math.abs(a - b) < TOL;
const r4 = (v) => +v.toFixed(4);

// Steps carrying settings from an opened file that the app doesn't model, so it neither moves nor rescales them.
export const fileSettings = (steps) => steps.map((s, i) => (s.type === 'Unknown' || ['limit', 'protect', 'xml', 'endRaw'].some((k) => s.keep?.[k]) ? i + 1 : 0)).filter(Boolean);

// { steps, safety, moves: [{ what, from, to, steps }] (no steps: the protocol's own limit),
//   kept: [step numbers whose voltage stays], keptLimits: [{ what, value, steps }],
//   raw: [step numbers with settings from an opened file, which the app doesn't change] }; nothing is changed in place.
export function retarget(protocol, old, next) {
  const moves = new Map();
  const note = (what, from, to, n) => {
    const k = `${n ? 'step' : 'protocol'}|${what}|${r4(from)}|${r4(to)}`;
    if (!moves.has(k)) moves.set(k, { what, from: r4(from), to: r4(to), steps: [] });
    if (n) moves.get(k).steps.push(n);
  };
  const keptLimits = new Map();
  const keep = (what, value, n) => {
    const k = `${n ? 'step' : 'protocol'}|${what}|${r4(value)}`;
    if (!keptLimits.has(k)) keptLimits.set(k, { what, value: r4(value), steps: [] });
    if (n) keptLimits.get(k).steps.push(n);
  };
  const limits = (sf, n) => {
    if (!sf) return sf;
    const out = { ...sf };
    const up = sf.vUpper - old.vMax;
    const low = old.vMin - sf.vLower;
    if (Number.isFinite(sf.vUpper) && !near(old.vMax, next.vMax)) {
      if (up > -TOL && up <= MARGIN + TOL) { out.vUpper = r4(next.vMax + up); note('upper safety limit', sf.vUpper, out.vUpper, n); } else keep('upper safety limit', sf.vUpper, n);
    }
    // a lower limit at or below 0 V is there for a cell at 0 V, whatever its window
    if (sf.vLower > 0 && !near(old.vMin, next.vMin)) {
      if (low > -TOL && low <= MARGIN + TOL && next.vMin - low > 0) { out.vLower = r4(next.vMin - low); note('lower safety limit', sf.vLower, out.vLower, n); } else keep('lower safety limit', sf.vLower, n);
    }
    return out;
  };
  const kept = [];
  const safety = limits(protocol.safety);
  const steps = protocol.steps.map((s, i) => {
    const out = { ...s };
    if (s.safety) out.safety = limits(s.safety, i + 1);
    if (!isCurrentStep(s.type) || !Number.isFinite(s.volt)) return out;
    const pre = STEP_TYPES[s.type].kind === 'chg' && near(s.volt, precharge0VTarget(old));
    const to = near(s.volt, old.vMax) ? next.vMax : near(s.volt, old.vMin) ? next.vMin : pre ? precharge0VTarget(next) : null;
    if (to == null) kept.push(i + 1);
    else if (!near(to, s.volt)) { note('voltage', s.volt, to, i + 1); out.volt = to; }
    return out;
  });
  return { steps, safety, moves: [...moves.values()], kept, keptLimits: [...keptLimits.values()], raw: fileSettings(protocol.steps) };
}
