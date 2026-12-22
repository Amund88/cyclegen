// The pulse test template panel (Load example → Pulse resistance…).

import { fmtRate, escapeHtml as esc, toNum } from '../core/format.js';
import { pulseProblem } from '../core/examples.js';
import { parseRate } from '../ui/describe.js';
import { state } from './state.js';
import { $ } from './dom.js';

const RATES = ['chargeRate', 'stepRate', 'dchgRate', 'chgRate'];
const KEYS = ['socStepPct', 'points', 'restMin', 'pulseS', 'relaxS', 'recordS', ...RATES];

const shown = (k) => (RATES.includes(k) && state.pulse[k] > 0 ? fmtRate(state.pulse[k]) : String(state.pulse[k]));

export function renderPulsePanel() {
  const el = $('#pulsepanel');
  el.hidden = !(state.showPulse && state.tab === 'build');
  if (!state.showPulse) { el.dataset.built = ''; return; }
  if (el.hidden) return; // another tab: what is typed stays
  if (el.dataset.built) return; // never wipe what is being typed
  el.dataset.built = '1';
  const box = (k) => `<input class="box" id="pp-${k}" value="${esc(shown(k))}" style="width:52px">`;
  el.innerHTML = `
    <div class="fp-title"><b>Pulse resistance</b><span class="faint">Creates a new protocol; the current one can be restored with Undo.</span></div>
    <div class="fp-grid">
      <span>Full charge</span><span>${box('chargeRate')} <i>CC-CV</i></span>
      <span>Pulse points</span><span>${box('points')} <i>points, each</i> ${box('socStepPct')} <i>% of capacity lower, at</i> ${box('stepRate')}</span>
      <span>Rest before</span><span>${box('restMin')} <i>min</i></span>
      <span>Discharge pulse</span><span>${box('dchgRate')} <i>for</i> ${box('pulseS')} <i>s, then rest</i> ${box('relaxS')} <i>s</i></span>
      <span>Charge pulse</span><span>${box('chgRate')} <i>same length and rest (0 = none)</i></span>
      <span>Record</span><span><i>every</i> ${box('recordS')} <i>s during pulses and the rests after them</i></span>
    </div>
    <div class="fp-actions"><button class="btn primary" id="pp-create">Create pulse test</button><button class="btn" id="pp-cancel">Cancel</button>
      <span class="faint small">Check that your tester can record that fast.</span></div>`;
}

// The panel's values as pulse options, or { error } with the bad field focused.
export function readPulsePanel() {
  const out = {};
  const bad = (k, msg) => { $(`#pp-${k}`).focus(); return { error: msg ?? `Check “${$(`#pp-${k}`).closest('.fp-grid > span')?.previousElementSibling?.textContent ?? k}”.` }; };
  for (const k of KEYS) {
    const t = $(`#pp-${k}`).value.trim();
    // An untouched field keeps its exact value: the text shown is rounded (1.5 A at 3.5 Ah reads 0.429C).
    const v = t === shown(k) ? state.pulse[k] : RATES.includes(k) ? parseRate(t, state.cell.capacityAh) : toNum(t);
    if (t === '' || !(v > 0 || (k === 'chgRate' && v === 0))) return bad(k);
    out[k] = v;
  }
  const problem = pulseProblem(out);
  return problem ? bad(problem.key, problem.message) : { options: out };
}
