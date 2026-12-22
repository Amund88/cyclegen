// The formation template panel (Load example → Formation…).

import { precharge0VTarget, safetyFor } from '../core/examples.js';
import { fmtRate, escapeHtml as esc, parseDuration, toNum } from '../core/format.js';
import { parseRate } from '../ui/describe.js';
import { state } from './state.js';
import { $ } from './dom.js';

const FP_FIELDS = [
  ['wettingH', 'num'], ['zeroRate', 'rate'], ['zeroVolt', 'num'], ['preRate', 'rate'], ['prePct', 'num'], ['formRate', 'rate'], ['formStop', 'rate'],
  ['agingD', 'num'], ['agingSocPct', 'num'], ['degasH', 'num'], ['checkCycles', 'int'], ['checkRate', 'rate'], ['storeSocPct', 'num'],
];

// A field as shown. An untouched one keeps its exact value: the text is rounded (1.5 A at 3.5 Ah reads 0.429C).
const rawOf = (k) => (k === 'zeroVolt' && state.formation[k] == null ? precharge0VTarget(state.cell) : state.formation[k]);
const shown = (k) => (FP_FIELDS.find(([key]) => key === k)[1] === 'rate' ? fmtRate(rawOf(k)) : String(rawOf(k)));
const UNIT_S = { wettingH: 3600, degasH: 3600, agingD: 86400 };

export function renderFormPanel() {
  const el = $('#formpanel');
  el.hidden = !(state.showFormation && state.tab === 'build');
  // Build the form once per opening (and on a voltage-window change); never wipe what is being typed.
  const key = `${state.cell.vMin}|${state.cell.vMax}`;
  if (!state.showFormation) { el.dataset.built = ''; return; }
  if (el.hidden) return; // another tab: what is typed stays
  if (el.dataset.built === key) return;
  // Rebuilt for a new voltage window: carry over what was typed, except the voltage that follows it.
  const typed = el.dataset.built ? [...el.querySelectorAll('input')].filter((x) => x.id !== 'fp-zeroVolt' && (x.type === 'checkbox' ? x.checked !== x.defaultChecked : x.value !== x.defaultValue)).map((x) => [x.id, x.value, x.checked]) : [];
  el.dataset.built = key;
  const f = state.formation;
  const box = (k, w = 52) => {
    return `<input class="box" id="fp-${k}" value="${esc(shown(k))}" style="width:${w}px">`;
  };
  el.innerHTML = `
    <div class="fp-title"><b>Formation</b><span class="faint">Creates a new protocol; the current one can be restored with Undo.</span></div>
    <div class="fp-grid">
      <span>Wetting rest</span><span>${box('wettingH')} <i>h</i></span>
      <span>Precharge</span><span><label class="check"><input type="checkbox" id="fp-zeroV"${f.zeroV ? ' checked' : ''}> from 0 V at</label> ${box('zeroRate')} <i>until</i> ${box('zeroVolt')} <i>V — lower voltage protection off until then</i></span>
      <span>Initial charge</span><span>${box('preRate')} <i>for the first</i> ${box('prePct')} <i>% of capacity (0 = skip)</i></span>
      <span>Formation charge</span><span>${box('formRate')} <i>to ${state.cell.vMax.toFixed(2)} V, CV until</i> ${box('formStop')}</span>
      <span>Aging</span><span>${box('agingD')} <i>days at</i> ${box('agingSocPct')} <i>% SOC</i></span>
      <span>Degassing</span><span><label class="check"><input type="checkbox" id="fp-degas"${f.degas ? ' checked' : ''}> after aging, off the tester for</label> ${box('degasH')} <i>h — the test stops there; restart the file from the next step</i></span>
      <span>Capacity check</span><span>${box('checkCycles')} <i>cycles at</i> ${box('checkRate')}</span>
      <span>Leave cell at</span><span>${box('storeSocPct')} <i>% SOC</i></span>
    </div>
    <div class="fp-actions"><button class="btn primary" id="fp-create">Create formation</button><button class="btn" id="fp-cancel">Cancel</button>
      <span class="faint small">Aging temperature is set on the chamber; it is not part of the Neware file.</span></div>`;
  for (const [id, value, checked] of typed) { const x = $(`#${id}`); x.value = value; x.checked = checked; }
}

// The panel's values as formation options, or { error } with the bad field focused.
export function readFormPanel() {
  const out = { degas: $('#fp-degas').checked, zeroV: $('#fp-zeroV').checked };
  for (const [k, kind] of FP_FIELDS) {
    const t = $(`#fp-${k}`).value.trim();
    // Fields of a part that is switched off don't matter.
    if ((!out.zeroV && /^zero(Rate|Volt)$/.test(k)) || (k === 'degasH' && !out.degas) || (k === 'preRate' && toNum($('#fp-prePct').value) === 0)) { out[k] = state.formation[k]; continue; }
    const v = t === shown(k) ? rawOf(k) : kind === 'rate' ? parseRate(t, state.cell.capacityAh) : UNIT_S[k] && /[a-z]/i.test(t) ? parseDuration(t) / UNIT_S[k] : toNum(t);
    const bad = kind === 'rate' ? !(v > 0) : kind === 'int' ? !(Number.isInteger(v) && v >= 0) : !(Number.isFinite(v) && v >= 0);
    const pct = /Pct$/.test(k) && v > 100;
    if (t === '' || bad || pct) { $(`#fp-${k}`).focus(); return { error: `Check “${$(`#fp-${k}`).closest('.fp-grid > span')?.previousElementSibling?.textContent ?? k}”.` }; }
    out[k] = v;
  }
  // Lower protection comes back on after the precharge: it has to end above that limit.
  const low = safetyFor(state.cell).vLower;
  if (out.zeroV && !(out.zeroVolt > low && out.zeroVolt < state.cell.vMax)) {
    $('#fp-zeroVolt').focus();
    return { error: `Precharge voltage must be between ${low} V (the lower safety limit, back on after the precharge) and ${state.cell.vMax} V.` };
  }
  // Keep "auto" (30 % into the window) so it follows a later chemistry change.
  if (out.zeroVolt != null && Math.abs(out.zeroVolt - precharge0VTarget(state.cell)) < 1e-9) out.zeroVolt = null;
  return { options: out };
}
