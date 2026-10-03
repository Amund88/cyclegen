// Side panel (cell, safety, record, sim options), issues list and the
// inspect-view step table.

import { CHEMISTRIES } from '../core/cell.js';
import { STEP_TYPES } from '../core/protocol.js';
import { fmtDuration, fmtAmps, escapeHtml } from '../core/format.js';
import { countBySeverity } from '../core/lint.js';
import { describeStep } from './describe.js';
import { reasonText } from './chart.js';

const SEV_ICON = { error: '●', warn: '▲', info: 'i' };
const num = (v, digits = 3) => (Number.isFinite(v) ? +v.toFixed(digits) : '');

export function renderSide(el, { cell, protocol, editableSafety, options, tab }, actions) {
  const chemOpts = Object.entries(CHEMISTRIES).map(([k, c]) => `<option value="${k}"${k === cell.chemistry ? ' selected' : ''}>${escapeHtml(c.label)}</option>`).join('');
  const sf = protocol?.safety ?? {};
  const perStep = protocol?.steps.some((s) => s.safety);
  const ro = editableSafety ? '' : ' disabled';
  el.innerHTML = `
    <section class="side-sec">
      <div class="side-title">Cell</div>
      <div class="grid2">
        <div class="field span2"><label for="c-chem">Chemistry</label><select id="c-chem" data-cell="chemistry">${chemOpts}</select></div>
        <div class="field span2"><label for="c-cap">Nominal capacity</label><div class="input-unit"><input id="c-cap" type="number" step="0.001" min="0.0001" data-cell="capacityAh" value="${num(cell.capacityAh, 4)}"><span>Ah</span></div>
          <div class="hint">1C = ${fmtAmps(cell.capacityAh)}${tab === 'inspect' ? ' — file currents are converted to C with this' : ''}</div></div>
        <div class="field"><label for="c-vmin">Min voltage</label><div class="input-unit"><input id="c-vmin" type="number" step="0.01" data-cell="vMin" value="${num(cell.vMin)}"><span>V</span></div></div>
        <div class="field"><label for="c-vmax">Max voltage</label><div class="input-unit"><input id="c-vmax" type="number" step="0.01" data-cell="vMax" value="${num(cell.vMax)}"><span>V</span></div></div>
        <div class="field"><label for="c-mc">Max charge</label><div class="input-unit"><input id="c-mc" type="number" step="0.1" min="0" data-cell="maxChargeC" value="${num(cell.maxChargeC)}"><span>C</span></div></div>
        <div class="field"><label for="c-md">Max discharge</label><div class="input-unit"><input id="c-md" type="number" step="0.1" min="0" data-cell="maxDischargeC" value="${num(cell.maxDischargeC)}"><span>C</span></div></div>
        <div class="field span2"><label for="c-soc">Starting SOC (assumed)</label><div class="input-unit"><input id="c-soc" type="number" step="1" min="0" max="100" data-cell="initialSoc" data-scale="100" value="${num(cell.initialSoc * 100, 1)}"><span>%</span></div></div>
      </div>
      <details class="model">
        <summary>Simulation model</summary>
        <div class="grid2">
          <div class="field"><label for="c-r0">R₀</label><div class="input-unit"><input id="c-r0" type="number" step="1" min="0" data-cell="r0" data-scale="1000" value="${num(cell.r0 * 1000, 1)}"><span>mV/C</span></div></div>
          <div class="field"><label for="c-r1">R₁</label><div class="input-unit"><input id="c-r1" type="number" step="1" min="0" data-cell="r1" data-scale="1000" value="${num(cell.r1 * 1000, 1)}"><span>mV/C</span></div></div>
          <div class="field span2"><label for="c-tau">Relaxation τ</label><div class="input-unit"><input id="c-tau" type="number" step="10" min="1" data-cell="tau" value="${num(cell.tau, 0)}"><span>s</span></div></div>
        </div>
        <p class="hint">OCV curve + R₀ + one RC pair, resistances as overpotential per C. Good for timing and end conditions, not for fitting data.</p>
      </details>
    </section>
    <section class="side-sec">
      <div class="side-title">Safety limits ${editableSafety ? '<button class="link" data-act="suggest-safety">suggest</button>' : '<span class="muted">(from file)</span>'}</div>
      ${perStep ? '<p class="hint">This file sets different limits per step; see the step table.</p>' : `
      <div class="grid2">
        <div class="field"><label for="s-up">Upper</label><div class="input-unit"><input id="s-up" type="number" step="0.01" data-safety="vUpper" value="${num(sf.vUpper)}" placeholder="off"${ro}><span>V</span></div></div>
        <div class="field"><label for="s-lo">Lower</label><div class="input-unit"><input id="s-lo" type="number" step="0.01" data-safety="vLower" value="${num(sf.vLower)}" placeholder="off"${ro}><span>V</span></div></div>
        <div class="field span2"><label for="s-c">Max current</label><div class="input-unit"><input id="s-c" type="number" step="0.1" data-safety="cUpper" value="${num(sf.cUpper)}" placeholder="off"${ro}><span>C</span></div></div>
      </div>`}
    </section>
    ${editableSafety ? `
    <section class="side-sec">
      <div class="side-title">Recording</div>
      <div class="grid2">
        <div class="field"><label for="r-t">Every</label><div class="input-unit"><input id="r-t" type="number" step="1" min="0" data-record="time" value="${num(protocol.record?.time, 2)}" placeholder="off"><span>s</span></div></div>
        <div class="field"><label for="r-v">or ΔV</label><div class="input-unit"><input id="r-v" type="number" step="0.001" min="0" data-record="volt" value="${num(protocol.record?.volt, 4)}" placeholder="off"><span>V</span></div></div>
      </div>
    </section>` : ''}
    <section class="side-sec">
      <label class="check"><input type="checkbox" data-opt="ignoreSafety"${options.ignoreSafety ? ' checked' : ''}> Run past safety trips</label>
      <p class="hint">Off: the simulation stops where the channel would. On: keep going to find the bugs behind the first one.</p>
    </section>`;

  el.querySelectorAll('[data-cell]').forEach((inp) => inp.addEventListener('change', () => {
    const key = inp.dataset.cell;
    if (key === 'chemistry') { actions.setChemistry(inp.value); return; }
    const scale = Number(inp.dataset.scale || 1);
    const v = Number(inp.value) / scale;
    if (!Number.isFinite(v) || inp.value === '') return;
    actions.updateCell({ [key]: v });
  }));
  el.querySelectorAll('[data-safety]').forEach((inp) => inp.addEventListener('change', () => {
    actions.updateSafety({ [inp.dataset.safety]: inp.value === '' ? null : Number(inp.value) });
  }));
  el.querySelectorAll('[data-record]').forEach((inp) => inp.addEventListener('change', () => {
    actions.updateRecord({ [inp.dataset.record]: inp.value === '' ? null : Number(inp.value) });
  }));
  el.querySelectorAll('[data-opt]').forEach((inp) => inp.addEventListener('change', () => {
    actions.setOption(inp.dataset.opt, inp.checked);
  }));
  const sug = el.querySelector('[data-act="suggest-safety"]');
  if (sug) sug.addEventListener('click', () => actions.suggestSafety());
}

export function renderIssues(el, issues, { extra = [], onPick } = {}) {
  const all = [...extra, ...issues];
  const c = countBySeverity(all);
  const head = `<div class="panel-title">Checks
    <span class="counts">${c.error ? `<span class="sev-error">${c.error} error${c.error > 1 ? 's' : ''}</span>` : ''}
    ${c.warn ? `<span class="sev-warn">${c.warn} warning${c.warn > 1 ? 's' : ''}</span>` : ''}
    ${!c.error && !c.warn ? '<span class="ok">no problems found</span>' : ''}</span></div>`;
  el.innerHTML = head + (all.length ? `<ul class="issue-list">${all.map((x, k) => `
    <li class="sev-${x.severity}${x.stepIndex != null || Number.isFinite(x.t) ? ' clickable' : ''}" data-k="${k}">
      <span class="sev-icon">${SEV_ICON[x.severity]}</span>
      <span class="msg">${escapeHtml(x.message)}</span>
      ${Number.isFinite(x.t) ? `<span class="at">@ ${fmtDuration(x.t)}</span>` : ''}
    </li>`).join('')}</ul>` : '');
  el.onclick = (e) => {
    const li = e.target.closest('[data-k]');
    if (li) onPick?.(all[Number(li.dataset.k)]);
  };
}

export function summaryChips(el, summary, issues) {
  if (!summary) { el.innerHTML = ''; return; }
  const c = countBySeverity(issues);
  el.innerHTML = `
    <span class="chip-stat"><b>${fmtDuration(summary.duration)}</b> total</span>
    <span class="chip-stat"><b>${summary.efc.toFixed(summary.efc < 10 ? 1 : 0)}</b> full-cycle equiv.</span>
    <span class="chip-stat"><b>${(summary.socRange[0] * 100).toFixed(0)}–${(summary.socRange[1] * 100).toFixed(0)} %</b> SOC</span>
    <span class="chip-stat ${c.error ? 'sev-error' : c.warn ? 'sev-warn' : 'ok'}"><b>${c.error}</b> errors · <b>${c.warn}</b> warnings</span>`;
}

// ---------- inspect: step table with file values next to their meaning ----------

const RAW_UNITS = { Curr: 'µA', Volt: '×0.1mV', Stop_Volt: '×0.1mV', Stop_Curr: 'µA', Time: 'ms', Cap: 'µAs' };

export function renderStepTable(el, { file, protocol, sim, issues, selectedIndex, cell }, onPick) {
  const passes = sim?.passes ?? [];
  const byStep = new Map();
  for (const ex of sim?.execs ?? []) {
    if (!byStep.has(ex.stepIndex)) byStep.set(ex.stepIndex, []);
    byStep.get(ex.stepIndex).push(ex);
  }
  const rows = file.steps.map((f, i) => {
    const step = protocol.steps[i];
    const def = STEP_TYPES[f.type] ?? STEP_TYPES.Unknown;
    const rawParts = [
      ...Object.entries(f.rawLimit).map(([k, v]) => `<span title="${RAW_UNITS[k] ?? ''}">${k}=${v}</span>`),
      ...Object.entries(f.rawOther).map(([k, v]) => `<span>${k}=${v}</span>`),
    ];
    const meaning = step ? describeStep(step, protocol.steps) : { main: 'End', sub: '' };
    const amps = [];
    if (f.si.curr != null) amps.push(fmtAmps(f.si.curr));
    if (f.si.stopCurr != null) amps.push(`stop ${fmtAmps(f.si.stopCurr)}`);
    const runs = byStep.get(i) ?? [];
    const reasons = {};
    for (const e of runs) reasons[e.reason] = (reasons[e.reason] ?? 0) + 1;
    const reasonStr = Object.entries(reasons).map(([r, n]) => `${reasonText(r)}${runs.length > 1 ? ` ×${n}` : ''}`).join(', ');
    const durs = runs.map((e) => e.t1 - e.t0);
    const durStr = durs.length ? (durs.length > 1 && Math.max(...durs) - Math.min(...durs) > 1
      ? `${fmtDuration(Math.min(...durs))}–${fmtDuration(Math.max(...durs))}` : fmtDuration(durs[0], { precise: true })) : '';
    const sev = countBySeverity(issues.filter((x) => x.stepIndex === i));
    const cls = sev.error ? 'row-error' : sev.warn ? 'row-warn' : '';
    const sel = i === selectedIndex ? ' selected' : '';
    const prot = f.type !== 'End' && step?.safety
      ? `<div class="sub">safety ${num(step.safety.vLower)}–${num(step.safety.vUpper)} V</div>` : '';
    return `<tr class="${cls}${sel}" data-i="${i}">
      <td class="num">${i + 1}</td>
      <td><span class="type-tag kind-${def.kind}">${escapeHtml(def.label)}</span><div class="sub">code ${f.code}</div></td>
      <td class="raw">${rawParts.join(' ') || '<span class="muted">—</span>'}${f.unmodelled.length ? `<div class="sub sev-warn-text">not simulated: ${f.unmodelled.join(', ')}</div>` : ''}</td>
      <td>${escapeHtml(meaning.main)}${meaning.sub ? `<div class="sub">${escapeHtml(meaning.sub)}</div>` : ''}${amps.length ? `<div class="sub">${amps.join(' · ')}</div>` : ''}${prot}</td>
      <td class="num">${f.type === 'End' || f.type === 'Cycle' ? '' : passes[i] ?? 0}</td>
      <td>${durStr}</td>
      <td>${escapeHtml(reasonStr)}</td>
      <td>${sev.error ? `<span class="badge sev-error">${sev.error}</span>` : ''}${sev.warn ? `<span class="badge sev-warn">${sev.warn}</span>` : ''}</td>
    </tr>`;
  }).join('');
  el.innerHTML = `<table class="steps">
    <thead><tr><th>#</th><th>Step</th><th>In the file (raw)</th><th>Means (at ${cell.capacityAh} Ah)</th><th>Runs</th><th>Duration</th><th>Ended by</th><th></th></tr></thead>
    <tbody>${rows}</tbody></table>`;
  el.onclick = (e) => {
    const tr = e.target.closest('tr[data-i]');
    if (tr) onPick(Number(tr.dataset.i));
  };
}

