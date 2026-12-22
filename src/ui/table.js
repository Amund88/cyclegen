// Step table: the protocol as a spreadsheet. Editable in Build (inline inputs),
// read-only with the raw file values in Inspect. Issues sit as notes directly
// under the step they belong to; simulated runs/duration/end reason on the right.

import { STEP_TYPES, loopLevels, indexOfId, isCurrentStep, usesCV, codeName } from '../core/protocol.js';
import { exactDuration, voltText, fmtDuration, fmtRate, fmtAmps, fmtWatts, escapeHtml as esc } from '../core/format.js';
import { reasonText } from './describe.js';
import { CHEMISTRIES } from '../core/cell.js';

export const ADD_TYPES = ['Rest', 'CC_Chg', 'CC_DChg', 'CCCV_Chg', 'CCCV_DChg', 'CV_Chg', 'CV_DChg', 'CP_Chg', 'CP_DChg', 'Cycle', 'Pause'];
export const EDIT_KEYS = ['rate', 'power', 'volt', 'stopRate', 'time', 'cap'];

// Which columns a step type uses. rate: 'req' | 'limit'; volt: 'cutoff' | 'hold'.
function fieldsOf(type) {
  if (type === 'Rest') return { time: true };
  if (type === 'Pause') return { time: 'pause' };
  if (type === 'CC_Chg' || type === 'CC_DChg') return { rate: 'req', volt: 'cutoff', time: true, cap: true };
  if (type === 'CP_Chg' || type === 'CP_DChg') return { power: 'req', volt: 'cutoff', time: true, cap: true };
  if (type === 'CV_Chg' || type === 'CV_DChg') return { rate: 'limit', volt: 'hold', stopRate: true, time: true, cap: true };
  if (type === 'CCCV_Chg' || type === 'CCCV_DChg') return { rate: 'req', volt: 'hold', stopRate: true, time: true, cap: true };
  return {};
}

export function fieldText(step, key, capacityAh) {
  const v = step[key];
  switch (key) {
    case 'rate':
    case 'stopRate': return v > 0 ? fmtRate(v) : '';
    case 'power': return v > 0 ? fmtWatts(v * capacityAh) : '';
    case 'volt': return Number.isFinite(v) ? voltText(v, 3) : '';
    case 'time': return v > 0 ? exactDuration(v) : '';
    case 'cap': return v > 0 ? `${+(v * 100).toFixed(2)}` : '';
    case 'count': return Number.isFinite(v) ? String(v) : '';
    case 'label': return v ?? '';
    case 'vLower':
    case 'vUpper': return Number.isFinite(v) ? voltText(v, 2) : '';
    case 'cUpper': return v > 0 ? fmtRate(v) : '';
    default: return '';
  }
}

const SEV = { error: 0, warn: 1, info: 2 };
const glyph = (sev) => `<span class="g g-${sev}">${sev === 'error' ? '●' : sev === 'warn' ? '▲' : '○'}</span>`;
const dash = '<span class="dash">—</span>';

function durText(list) {
  if (!list.length) return dash;
  const d = list.map((e) => e.t1 - e.t0);
  const uniq = [...new Set(d.map((s) => fmtDuration(s, { precise: s < 10 })))];
  if (uniq.length === 1) return uniq[0];
  if (uniq.length <= 2) return uniq.join(', ');
  return `${fmtDuration(Math.min(...d))} – ${fmtDuration(Math.max(...d))}`;
}

function reasonsText(list) {
  if (!list.length) return dash;
  const counts = new Map();
  for (const e of list) counts.set(e.reason, (counts.get(e.reason) ?? 0) + 1);
  const unsafe = (r) => r.startsWith('safety') || ['runaway', 'no-limit', 'invalid', 'stuck', 'power'].includes(r);
  return [...counts].map(([r, n]) => `<span class="${unsafe(r) ? 'bad' : ''}">${esc(reasonText(r))}${counts.size > 1 ? ` ×${n}` : ''}</span>`).join(', ');
}

// title attribute with the plain text of a cell, for when the column cuts it off
const tip = (html) => (html ? ` title="${esc(html.replace(/<[^>]+>/g, ''))}"` : '');

// Strip "Step 3 (CC charge): " — the note already sits under that step.
const noteText = (msg) => {
  const m = msg.replace(/^Step \d+ \([^)]*\): /, '');
  return m.charAt(0).toUpperCase() + m.slice(1);
};

// ctx: { protocol, sim, issues, selected: Set<id>, cell, editable, file? }
export function renderTable(el, ctx) {
  const { protocol, sim, cell, editable } = ctx;
  const steps = protocol.steps;
  const issues = ctx.issues ?? [];
  const file = ctx.file ?? null;
  const loops = loopLevels(steps);
  const maxLevel = loops.reduce((m, l) => Math.max(m, l.level), -1);
  const gutW = 12 + (maxLevel + 1) * 8;
  const runs = steps.map(() => []);
  for (const ex of sim?.execs ?? []) runs[ex.stepIndex]?.push(ex);
  const cap = cell.capacityAh;
  // Labels name phases (Wetting, Aging, Degassing…); the column shows when editing or when any step has one.
  const showLabel = editable || steps.some((s) => s.label);
  const nCols = 12 + (editable ? 1 : 0) + (showLabel ? 1 : 0);

  const bracket = (at, after = false) => loops.map((l) => {
    const x = 6 + (maxLevel - l.level) * 8;
    if (at < l.start || at > l.cycleIndex) return '';
    if (after) return at < l.cycleIndex ? `<span class="br" style="left:${x}px;top:-1px;bottom:-1px"></span>` : '';
    const tick = `<span class="tick" style="width:${gutW - x - 1}px"></span>`;
    if (at === l.start && at === l.cycleIndex) return '';
    if (at === l.start) return `<span class="br br-start" style="left:${x}px">${tick}</span>`;
    if (at === l.cycleIndex) return `<span class="br br-end" style="left:${x}px">${tick}</span>`;
    return `<span class="br" style="left:${x}px;top:-1px;bottom:-1px"></span>`;
  }).join('');
  const depth = (i) => loops.filter((l) => i >= l.start && i < l.cycleIndex).length;

  const raw = (i, keys) => {
    const f = file?.steps[i];
    if (!f) return '';
    return keys.filter((k) => f.rawLimit[k] != null).map((k) => `${k}=${f.rawLimit[k]}`).join(' ');
  };
  const sub = (txt) => (file ? `<span class="sub">${txt || '&nbsp;'}</span>` : '');
  // the file's start step (Head_Info Start_Step) and steps carrying Aux settings from the file
  const startTag = (s) => (protocol.startId === s.id ? ' <span class="tag" title="Execution starts at this step (the file’s start step)">start</span>' : '');
  const auxTag = (s) => (s.keep?.xml && ['Record/Aux', 'Limit/Aux', 'Protect/Aux'].some((p) => s.keep.xml[p]) ? ' <span class="bad">+Aux</span>' : '');

  const input = (step, key, { required = false, hint = '', cls = '' } = {}) => {
    const val = fieldText(step, key, cap);
    const ph = required ? 'required' : '—';
    return `<input class="ci ci-${key}${cls}${required && !val ? ' ci-req' : ''}" id="f-${step.id}-${key}" data-id="${step.id}" data-key="${key}" value="${esc(val)}" data-orig="${esc(val)}" placeholder="${ph}" autocomplete="off" spellcheck="false">${hint}`;
  };

  const valueCell = (step, i, key, use) => {
    if (!use) return dash;
    const val = fieldText(step, key, cap);
    let hint = '';
    if ((key === 'rate' || key === 'stopRate') && step[key] > 0) hint = `<span class="hint">${fmtAmps(step[key] * cap)}</span>`;
    if (key === 'volt') hint = `<span class="hint">${use === 'hold' ? 'hold' : 'cutoff'}</span>`;
    if (key === 'cap' && step.cap > 0) hint = '<span class="hint">%</span>';
    if (key === 'rate' && use === 'limit' && !(step.rate > 0)) hint = '<span class="hint">limit</span>';
    const required = ((key === 'rate' || key === 'power') && use === 'req') || (key === 'volt' && use === 'hold');
    if (editable) return input(step, key, { required, hint });
    if (!val) return required ? '<span class="bad">not set</span>' : '<span class="none">none</span>';
    return `<span class="val">${esc(val)}</span>${hint}`;
  };

  const lintRow = (iss, k, at) => {
    const t = Number.isFinite(iss.t) ? `<span class="at">at ${fmtDuration(iss.t)}</span>` : '';
    return `<tr class="note note-${iss.severity}" data-issue="${k}">
      <td class="stat"></td><td class="gut">${at >= 0 ? bracket(at, true) : ''}</td><td></td>
      <td colspan="${nCols - 3}" class="note-msg">${glyph(iss.severity)}<span class="note-text">${esc(noteText(iss.message))}${iss.code === 'step-safety' && editable && ctx.safetyOpen !== steps[at].id ? ` <button class="link" data-plansafety="${steps[at].id}">Use the protocol's limits</button>` : ''}</span>${t}</td>
    </tr>`;
  };

  // A step's safety limits, opened with its Safety button: its own, or the protocol's until one is changed.
  const safetyRow = (s, i) => {
    const w = s.safety ?? protocol.safety ?? {};
    const f = (key, name, unit) => {
      const val = fieldText(w, key, cap);
      return `<label>${name} <input class="ci" id="f-${s.id}-${key}" data-id="${s.id}" data-key="${key}" value="${esc(val)}" data-orig="${esc(val)}" placeholder="off" autocomplete="off" spellcheck="false"> ${unit}</label>`;
    };
    return `<tr class="saf" data-id="${s.id}" data-index="${i}"><td class="stat"></td><td class="gut">${bracket(i, true)}</td><td></td>
      <td colspan="${nCols - 3}" class="saf-edit"><b>Safety limits of step ${i + 1}</b> ${f('vLower', 'lower', 'V')} ${f('vUpper', 'upper', 'V')} ${f('cUpper', 'current', `C${w.cUpper > 0 ? ` <span class="hint">${fmtAmps(w.cUpper * cap)}</span>` : ''}`)}
      ${s.safety ? `<button class="link" data-plansafety="${s.id}">Use the protocol's limits</button>` : '<span class="faint">same as the protocol</span>'}</td></tr>`;
  };

  const labelCell = (s) => {
    if (!showLabel) return '';
    if (editable) return `<td class="lbl${s.label ? '' : ' unset'}" data-l="Label">${input(s, 'label', { cls: ' ci-label' })}</td>`;
    return `<td class="lbl${s.label ? '' : ' unset'}" data-l="Label">${s.label ? esc(s.label) : ''}</td>`;
  };
  let html = `<table class="steps${file ? ' with-raw' : ''}${showLabel ? ' with-label' : ''}"><colgroup>
    <col style="width:22px"><col style="width:${gutW}px"><col style="width:28px">
    <col style="width:186px">${showLabel ? '<col style="width:132px">' : ''}<col style="width:138px"><col style="width:126px"><col style="width:136px">
    <col style="width:96px"><col style="width:84px">
    <col style="width:62px"><col style="width:136px"><col style="min-width:130px">${editable ? '<col style="width:92px">' : ''}
  </colgroup><thead>
    <tr><th colspan="${9 + (showLabel ? 1 : 0)}" class="blank"></th><th colspan="3" class="grp">Simulated</th>${editable ? '<th class="blank"></th>' : ''}</tr>
    <tr><th></th><th></th><th class="r">#</th><th>Step</th>${showLabel ? '<th>Label</th>' : ''}<th>Current (C)</th><th>Voltage (V)</th><th>Stop current (C)</th>
      <th>Time limit</th><th>Capacity</th><th class="sim first">Runs</th><th class="sim">Duration</th><th class="sim">Ended by</th>${editable ? '<th></th>' : ''}</tr>
  </thead><tbody>`;

  steps.forEach((s, i) => {
    const sel = ctx.selected.has(s.id);
    const mine = issues.map((x, k) => [x, k]).filter(([x]) => x.stepIndex === i)
      .sort((a, b) => SEV[a[0].severity] - SEV[b[0].severity]);
    const worst = mine[0]?.[0];
    const pad = 8 + depth(i) * 10;
    const open = editable && ctx.safetyOpen === s.id && !['Cycle', 'Pause', 'End', 'Unknown'].includes(s.type);
    const def = STEP_TYPES[s.type] ?? STEP_TYPES.Unknown;
    const f = file?.steps[i];
    const cls = ['step', sel ? 'selected' : '', s.type === 'Cycle' ? 'loop' : '', s.type === 'Pause' ? 'pause' : '', mine.length || open ? 'has-notes' : ''].join(' ');
    const lead = `<td class="stat">${worst ? glyph(worst.severity) : ''}</td><td class="gut">${bracket(i)}</td><td class="idx">${i + 1}</td>`;
    const actions = editable ? `<td class="acts">
      ${['Cycle', 'Pause', 'End', 'Unknown'].includes(s.type) ? '' : `<button class="wide" id="a-${s.id}-safety" data-act="safety" aria-expanded="${open}" title="Safety limits of this step" aria-label="Safety limits of this step"><svg viewBox="0 0 12 14" width="11" height="13" aria-hidden="true"><path d="M6 1 11 2.8V7c0 3-2.2 5-5 6-2.8-1-5-3-5-6V2.8Z" fill="none" stroke="currentColor" stroke-width="1.2"/></svg><span>Safety</span></button>`}<button id="a-${s.id}-up" data-act="up" title="Move up (Alt+↑)">↑</button><button id="a-${s.id}-down" data-act="down" title="Move down (Alt+↓)">↓</button><button id="a-${s.id}-dup" data-act="dup" title="Duplicate (Ctrl+D)">⧉</button><button id="a-${s.id}-del" data-act="del" title="Delete (Del)">×</button></td>` : '';

    if (s.type === 'Cycle') {
      const start = indexOfId(steps, s.target);
      const body = start >= 0 && start < i ? runs.slice(start, i).flat() : [];
      // How often the block actually ran (nested loops multiply) and the time spent in it.
      const passes = sim?.loopHits?.[i] ?? 0;
      const total = body.reduce((acc, e) => acc + (e.t1 - e.t0), 0);
      let spec;
      if (editable) {
        const opts = steps.slice(0, i).map((x, k) => `<option value="${x.id}"${x.id === s.target ? ' selected' : ''}>${k + 1}</option>`).join('');
        spec = `steps <select class="cs" id="f-${s.id}-target" data-id="${s.id}" data-key="target">${start < 0 || start >= i ? '<option value="" selected>?</option>' : ''}${opts}</select>–${i}
          <span class="times">×</span> ${input(s, 'count', { required: true, cls: ' ci-n' })} <span class="hint">in total</span>`;
      } else {
        spec = `steps ${start >= 0 ? start + 1 : '?'}–${i} <span class="times">×</span> <span class="val">${s.count ?? '?'}</span> <span class="hint">in total</span>`;
      }
      const rawLoop = f ? Object.entries(f.rawOther).map(([k, v]) => `${k}=${v}`).join(' ') : '';
      html += `<tr class="${cls}" id="r-${s.id}" data-id="${s.id}" data-index="${i}" style="--d:${depth(i)}">${lead}
        <td class="name" style="padding-left:${pad}px">Repeat${sub(f ? `Step_Type=${f.code}` : '')}</td>${labelCell(s)}
        <td colspan="5" class="loopspec">${spec}${sub(rawLoop)}</td>
        <td class="sim first num">${body.length ? passes : dash}</td>
        <td class="sim num">${body.length ? `${fmtDuration(total)} <span class="hint">total</span>` : dash}</td>
        <td class="sim">${dash}</td>${actions}</tr>`;
    } else if (s.type === 'Unknown' || s.type === 'End') {
      const rawAll = f ? Object.entries(f.rawLimit).map(([k, v]) => `${k}=${v}`).join(' ') : '';
      html += `<tr class="${cls}" id="r-${s.id}" data-id="${s.id}" data-index="${i}" style="--d:${depth(i)}">${lead}
        <td class="name" style="padding-left:${pad}px">${s.type === 'End' ? 'End' : esc(codeName(s.code))}${sub(f ? `Step_Type=${f.code}` : '')}</td>${labelCell(s)}
        <td colspan="5" class="muted">${s.type === 'End' ? 'stops the test' : 'not supported — skipped in the simulation'}${sub(rawAll)}</td>
        <td class="sim first num">${dash}</td><td class="sim">${dash}</td><td class="sim">${dash}</td>${actions}</tr>`;
    } else {
      const use = fieldsOf(s.type);
      const typeCell = editable
        ? `<select class="cs cs-type" id="f-${s.id}-type" data-id="${s.id}" data-key="type">${ADD_TYPES.filter((t) => t !== 'Cycle').map((t) => `<option value="${t}"${t === s.type ? ' selected' : ''}>${esc(STEP_TYPES[t].label)}</option>`).join('')}</select>`
        : esc(def.label);
      // On a phone each step is a card: the cells carry their own names, and what isn't used or set is left out.
      const td = (name, on, empty, body) => `<td class="num fv${!on ? ' na' : empty ? ' unset' : ''}" data-l="${name}">${body}</td>`;
      const ccNoCut = f && (s.type === 'CC_Chg' || s.type === 'CC_DChg') && !Number.isFinite(s.volt);
      html += `<tr class="${cls}" id="r-${s.id}" data-id="${s.id}" data-index="${i}" style="--d:${depth(i)}">${lead}
        <td class="name" style="padding-left:${pad}px"><span class="kind kind-${def.kind}"></span>${typeCell}${startTag(s)}${sub(f ? `Step_Type=${f.code}${auxTag(s)}` : '')}</td>${labelCell(s)}
        ${td(use.power ? 'Power' : use.rate === 'limit' ? 'Current limit (C)' : 'Current (C)', use.power || use.rate, false, `${use.power ? valueCell(s, i, 'power', use.power) : valueCell(s, i, 'rate', use.rate)}${sub(raw(i, ['Curr']))}`)}
        ${td('Voltage (V)', use.volt, false, `${valueCell(s, i, 'volt', use.volt)}${sub(ccNoCut ? '<span class="bad">Stop_Volt not set</span>' : raw(i, ['Volt', 'Stop_Volt']))}`)}
        ${td('Stop current (C)', use.stopRate, false, `${valueCell(s, i, 'stopRate', use.stopRate)}${sub(raw(i, ['Stop_Curr']))}`)}
        ${td('Time limit', use.time, !(s.time > 0) && isCurrentStep(s.type), `${valueCell(s, i, 'time', use.time)}${sub(raw(i, ['Time']))}`)}
        ${td('Capacity', use.cap, !(s.cap > 0), `${valueCell(s, i, 'cap', use.cap)}${sub(raw(i, ['Cap']))}`)}
        <td class="sim first num${sim && runs[i].length === 1 ? ' one' : ''}">${sim ? runs[i].length : '…'}</td>
        <td class="sim num"${tip(sim && durText(runs[i]))}>${sim ? durText(runs[i]) : '…'}</td>
        <td class="sim"${tip(sim && reasonsText(runs[i]))}>${sim ? reasonsText(runs[i]) : '…'}</td>${actions}</tr>`;
    }
    if (open) html += safetyRow(s, i);
    for (const [iss, k] of mine) html += lintRow(iss, k, i);
  });

  if (editable) {
    const selIdx = steps.map((s, i) => (ctx.selected.has(s.id) ? i : -1)).filter((i) => i >= 0);
    const where = selIdx.length ? `after step ${selIdx[selIdx.length - 1] + 1}` : 'at end';
    html += `<tr class="add"><td colspan="3"></td><td colspan="${nCols - 3}">Add <span class="addwhere">${where}</span>:
      ${ADD_TYPES.map((t) => `<button data-add="${t}">${t === 'Cycle' ? 'Repeat' : esc(STEP_TYPES[t].label)}</button>`).join('<span class="sep">·</span>')}</td></tr>`;
  }
  if (!steps.length && !editable) html += `<tr><td colspan="${nCols}" class="muted empty">No steps.</td></tr>`;
  html += '</tbody></table>';
  el.innerHTML = html;
}

// Notes that belong to no single step (safety window, record density, file warnings).
export function renderGlobalNotes(el, issues, extra = []) {
  const list = [...extra, ...issues.map((x, k) => ({ ...x, k })).filter((x) => x.stepIndex == null)];
  el.innerHTML = list.length ? list.map((x) => `<div class="gnote note-${x.severity}"${x.k != null ? ` data-issue="${x.k}"` : ''}>${glyph(x.severity)}<span>${esc(x.message)}</span>${x.chemistry ? ` <button class="link" data-chem="${esc(x.chemistry)}">Use ${esc(CHEMISTRIES[x.chemistry]?.label ?? x.chemistry)} window</button>` : ''}</div>`).join('') : '';
  el.hidden = !list.length;
}

export { glyph };

// Selection only changes row highlighting and where "Add" inserts: update those in
// place instead of rebuilding the table (which would also drop focus and caret).
export function updateSelection(el, steps, selected) {
  for (const tr of el.querySelectorAll('tr[data-id]')) tr.classList.toggle('selected', selected.has(tr.dataset.id));
  const where = el.querySelector('.addwhere');
  if (where) {
    let last = -1;
    steps.forEach((s, i) => { if (selected.has(s.id)) last = i; });
    where.textContent = last >= 0 ? `after step ${last + 1}` : 'at end';
  }
}
