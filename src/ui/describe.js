import { STEP_TYPES, indexOfId, codeName } from '../core/protocol.js';
import { fmtDuration, fmtRate, fmtWatts, thousandsComma } from '../core/format.js';

// One-line description of a step: { main, sub }.
export function describeStep(step, steps, capacityAh) {
  const v = (x) => (Number.isFinite(x) ? `${x.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} V` : '? V');
  const r = (x) => (x > 0 ? fmtRate(x) : '?');
  const lims = [];
  if (step.time > 0) lims.push(`≤ ${fmtDuration(step.time)}`);
  if (step.cap > 0) lims.push(`≤ ${+(step.cap * 100).toFixed(1)} %`);
  switch (step.type) {
    case 'Rest':
      return { main: step.time > 0 ? fmtDuration(step.time) : 'no time limit', sub: '' };
    case 'CC_Chg':
    case 'CC_DChg':
      return { main: `${r(step.rate)} → ${Number.isFinite(step.volt) ? v(step.volt) : 'no cutoff'}`, sub: lims.join(' · ') };
    case 'CP_Chg':
    case 'CP_DChg': {
      const p = !(step.power > 0) ? '?' : capacityAh > 0 ? fmtWatts(step.power * capacityAh) : `${+step.power.toPrecision(4)} W/Ah`;
      return { main: `${p} → ${Number.isFinite(step.volt) ? v(step.volt) : 'no cutoff'}`, sub: lims.join(' · ') };
    }
    case 'CV_Chg':
    case 'CV_DChg':
      return { main: `hold ${v(step.volt)}`, sub: [`until ${step.stopRate > 0 ? fmtRate(step.stopRate) : '—'}`, ...(step.rate > 0 ? [`max ${fmtRate(step.rate)}`] : []), ...lims].join(' · ') };
    case 'CCCV_Chg':
    case 'CCCV_DChg':
      return { main: `${r(step.rate)} → ${v(step.volt)}`, sub: [`CV until ${step.stopRate > 0 ? fmtRate(step.stopRate) : '—'}`, ...lims].join(' · ') };
    case 'Cycle': {
      const t = indexOfId(steps, step.target);
      return { main: `↺ to step ${t >= 0 ? t + 1 : '?'}`, sub: `×${step.count ?? '?'} in total` };
    }
    case 'Unknown':
      return { main: codeName(step.code), sub: 'not simulated' };
    case 'Pause':
      return { main: `off tester ${step.time > 0 ? fmtDuration(step.time) : ''}`.trim(), sub: 'export splits here' };
    default:
      return { main: STEP_TYPES[step.type]?.label ?? step.type, sub: '' };
  }
}

// "10W", "500 mW", 10 -> W per Ah of nominal capacity (how steps store power).
export function parsePower(text, capacityAh) {
  if (thousandsComma(text)) return NaN;
  const m = String(text ?? '').trim().toLowerCase().replace(/\s+/g, '').replace(',', '.').match(/^(\d*\.?\d+)(mw|w)?$/);
  return m && capacityAh > 0 ? (parseFloat(m[1]) * (m[2] === 'mw' ? 1e-3 : 1)) / capacityAh : NaN;
}

// "0.5", "0.5C", "C/3", "2 C", "1.5A", "150 mA" -> C-rate (needs capacity for amps).
export function parseRate(text, capacityAh) {
  const s = String(text ?? '').trim().toLowerCase().replace(/\s+/g, '').replace(',', '.');
  if (s === '') return null;
  let m = s.match(/^c\/(\d+(?:\.\d+)?)$/);
  if (m) { const d = parseFloat(m[1]); return d > 0 ? 1 / d : NaN; }
  m = s.match(/^(\d*\.?\d+)\/(\d*\.?\d+)c?$/); // 1/3 = C/3
  if (m) { const d = parseFloat(m[2]); return d > 0 ? parseFloat(m[1]) / d : NaN; }
  m = s.match(/^(\d*\.?\d+)c?$/);
  if (m) return parseFloat(m[1]);
  m = s.match(/^(\d*\.?\d+)(ma|a)$/);
  if (m && thousandsComma(text)) return NaN;
  if (m && capacityAh > 0) return (parseFloat(m[1]) * (m[2] === 'ma' ? 1e-3 : 1)) / capacityAh;
  return NaN;
}

const REASONS = {
  voltage: 'cutoff voltage',
  current: 'stop current',
  time: 'time limit',
  capacity: 'capacity limit',
  'safety-upper': 'safety: upper voltage',
  'safety-lower': 'safety: lower voltage',
  'safety-current': 'safety: current',
  runaway: 'runaway (cutoff unreachable)',
  'no-limit': 'no end condition',
  invalid: 'invalid parameters',
  stuck: 'no limit reached in 60 days',
  power: 'power out of reach',
  budget: 'simulation budget',
  pause: 'off tester',
};
export const reasonText = (r) => REASONS[r] ?? r;
