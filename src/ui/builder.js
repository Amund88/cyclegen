// Build view: palette, step strip (with loop brackets, insert slots and
// drag-to-reorder) and the step inspector.

import { STEP_TYPES, STEP_FIELDS, loopLevels, indexOfId, usesCV } from '../core/protocol.js';
import { fmtDuration, fmtAmps, parseDuration, escapeHtml } from '../core/format.js';
import { countBySeverity } from '../core/lint.js';
import { describeStep, parseRate } from './describe.js';
import { reasonText } from './chart.js';

export const PALETTE = ['Rest', 'CC_Chg', 'CC_DChg', 'CCCV_Chg', 'CCCV_DChg', 'CV_Chg', 'CV_DChg', 'Cycle'];

const SEV_ICON = { error: '●', warn: '▲', info: 'i' };

export function renderPalette(el, actions) {
  el.innerHTML = PALETTE.map((t) => {
    const d = STEP_TYPES[t];
    return `<button class="pal kind-${d.kind}" data-type="${t}" title="Add ${d.label} after the selection">
      <span class="pal-swatch"></span>${escapeHtml(d.label)}</button>`;
  }).join('');
  el.onclick = (e) => {
    const b = e.target.closest('[data-type]');
    if (b) actions.insertAfterSelection(b.dataset.type);
  };
}

function stepStats(sim, idx) {
  if (!sim) return null;
  const runs = sim.execs.filter((e) => e.stepIndex === idx);
  if (!runs.length) return { runs: 0 };
  const durs = runs.map((e) => e.t1 - e.t0);
  const reasons = {};
  for (const e of runs) reasons[e.reason] = (reasons[e.reason] ?? 0) + 1;
  return { runs: runs.length, first: durs[0], min: Math.min(...durs), max: Math.max(...durs), reasons, list: runs };
}

export function renderStrip(el, { protocol, sim, issues, selected, cell }, actions) {
  const steps = protocol.steps;
  if (!steps.length) {
    el.innerHTML = `<div class="strip-empty">Add a step from the palette above, or start from an example.</div>`;
    el.onclick = null;
    return;
  }
  const passes = sim?.passes ?? [];
  const firstRun = new Map();
  for (const ex of sim?.execs ?? []) if (!firstRun.has(ex.stepIndex)) firstRun.set(ex.stepIndex, ex);

  const cards = steps.map((s, i) => {
    const d = STEP_TYPES[s.type] ?? STEP_TYPES.Unknown;
    const desc = describeStep(s, steps);
    const sev = countBySeverity(issues.filter((x) => x.stepIndex === i));
    const badge = sev.error ? `<span class="badge sev-error" title="${sev.error} error(s)">${sev.error}</span>`
      : sev.warn ? `<span class="badge sev-warn" title="${sev.warn} warning(s)">${sev.warn}</span>` : '';
    const ex = firstRun.get(i);
    let foot = '';
    if (s.type === 'Cycle') foot = '';
    else if (!sim) foot = '…';
    else if (!ex) foot = '<span class="muted">never runs</span>';
    else {
      const dur = ex.t1 - ex.t0;
      const n = passes[i];
      foot = `${dur < 1 ? '<span class="sev-warn-text">0 s</span>' : `≈ ${fmtDuration(dur)}`}${n > 1 ? ` <span class="muted">×${n}</span>` : ''}`;
    }
    const sel = selected.has(s.id) ? ' selected' : '';
    return `
      <div class="slot" data-slot="${i}" title="Insert here"><span>+</span></div>
      <div class="card kind-${d.kind}${sel}" draggable="true" data-id="${s.id}" data-index="${i}" tabindex="-1">
        <div class="card-top"><span class="card-num">${i + 1}</span><span class="card-type">${escapeHtml(d.short)}</span>${badge}</div>
        <div class="card-main">${escapeHtml(desc.main)}</div>
        <div class="card-sub">${escapeHtml(desc.sub) || '&nbsp;'}</div>
        <div class="card-foot">${foot}</div>
      </div>`;
  }).join('');
  el.innerHTML = `<div class="strip-brackets"></div><div class="strip-cards">${cards}<div class="slot slot-end" data-slot="${steps.length}" title="Add at end"><span>+</span></div><div class="drop-mark" hidden></div></div>`;

  // Loop brackets above the cards.
  const levels = loopLevels(steps);
  const maxLevel = levels.reduce((m, l) => Math.max(m, l.level), -1);
  const cardsEl = el.querySelector('.strip-cards');
  const br = el.querySelector('.strip-brackets');
  const BR_H = 18;
  const BR_TOP = 10; // room for the label sitting on the top bracket
  el.style.setProperty('--bracket-space', `${(maxLevel + 1) * BR_H + BR_TOP + 2}px`);
  requestAnimationFrame(() => {
    const cardEls = cardsEl.querySelectorAll('.card');
    br.innerHTML = levels.map((l) => {
      const a = cardEls[l.start];
      const b = cardEls[l.cycleIndex];
      if (!a || !b) return '';
      const left = a.offsetLeft;
      const width = b.offsetLeft + b.offsetWidth - left;
      const top = BR_TOP + (maxLevel - l.level) * BR_H;
      const selCls = selected.has(steps[l.cycleIndex].id) ? ' selected' : '';
      return `<div class="bracket${selCls}" data-id="${steps[l.cycleIndex].id}" style="left:${left}px;width:${width}px;top:${top}px">
        <span>↺ ×${escapeHtml(l.count)}</span></div>`;
    }).join('');
  });

  el.onclick = (e) => {
    const slot = e.target.closest('[data-slot]');
    if (slot) { actions.openInsertMenu(Number(slot.dataset.slot), slot); return; }
    const card = e.target.closest('.card, .bracket');
    if (card) actions.select(card.dataset.id, { range: e.shiftKey, toggle: e.metaKey || e.ctrlKey });
    else actions.select(null);
  };

  // Drag to reorder.
  const mark = el.querySelector('.drop-mark');
  let dragId = null;
  const dropIndex = (x) => {
    const cardEls = [...cardsEl.querySelectorAll('.card')];
    const r = cardsEl.getBoundingClientRect();
    const px = x - r.left + cardsEl.scrollLeft;
    let idx = cardEls.length;
    for (let k = 0; k < cardEls.length; k += 1) {
      if (px < cardEls[k].offsetLeft + cardEls[k].offsetWidth / 2) { idx = k; break; }
    }
    const ref = cardEls[idx] ?? cardEls[cardEls.length - 1];
    const markX = idx < cardEls.length ? ref.offsetLeft - 5 : ref.offsetLeft + ref.offsetWidth + 5;
    return { idx, markX };
  };
  cardsEl.addEventListener('dragstart', (e) => {
    const c = e.target.closest('.card');
    if (!c) return;
    dragId = c.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    c.classList.add('dragging');
  });
  cardsEl.addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    const { markX } = dropIndex(e.clientX);
    mark.hidden = false;
    mark.style.left = `${markX}px`;
  });
  cardsEl.addEventListener('dragleave', (e) => { if (!cardsEl.contains(e.relatedTarget)) mark.hidden = true; });
  cardsEl.addEventListener('drop', (e) => {
    e.preventDefault();
    mark.hidden = true;
    if (!dragId) return;
    const { idx } = dropIndex(e.clientX);
    actions.move(dragId, idx);
    dragId = null;
  });
  cardsEl.addEventListener('dragend', () => { dragId = null; mark.hidden = true; });

  const first = el.querySelector('.card.selected');
  if (first) first.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function renderInsertMenu(menuEl, anchor, onPick) {
  menuEl.innerHTML = PALETTE.map((t) => `<button class="kind-${STEP_TYPES[t].kind}" data-type="${t}"><span class="pal-swatch"></span>${escapeHtml(STEP_TYPES[t].label)}</button>`).join('');
  const r = anchor.getBoundingClientRect();
  menuEl.style.left = `${Math.min(r.left, window.innerWidth - 220)}px`;
  menuEl.style.top = `${r.bottom + 6}px`;
  menuEl.hidden = false;
  const close = (e) => {
    if (e && menuEl.contains(e.target)) return;
    menuEl.hidden = true;
    document.removeEventListener('pointerdown', close, true);
  };
  setTimeout(() => document.addEventListener('pointerdown', close, true));
  menuEl.onclick = (e) => {
    const b = e.target.closest('[data-type]');
    if (!b) return;
    onPick(b.dataset.type);
    close();
  };
}

// ---------- inspector ----------

function fieldInput(f, step, cell, steps, index) {
  const id = `f-${f.key}`;
  const val = step[f.key];
  switch (f.role) {
    case 'rate': {
      const amps = val > 0 ? fmtAmps(val * cell.capacityAh) : '';
      const chips = ['C/20', 'C/10', 'C/5', 'C/3', 'C/2', '1C', '2C'];
      return `
        <label for="${id}">${f.label}</label>
        <div class="input-unit"><input id="${id}" data-key="${f.key}" data-role="rate" value="${val > 0 ? +val.toFixed(4) : ''}" placeholder="${f.key === 'rate' && step.type.startsWith('CV_') ? 'none' : 'e.g. 0.5 or C/3'}" autocomplete="off"><span>C</span></div>
        <div class="hint">${amps ? `= ${amps} at ${cell.capacityAh} Ah` : 'type a C-rate, C/n, or amps (1.5A, 150mA)'}</div>
        <div class="chips">${chips.map((c) => `<button class="chip" tabindex="-1" data-set="${f.key}" data-val="${c}">${c}</button>`).join('')}</div>`;
    }
    case 'volt':
      return `
        <label for="${id}">${f.label}</label>
        <div class="input-unit"><input id="${id}" data-key="${f.key}" data-role="volt" type="number" step="0.001" value="${Number.isFinite(val) ? val : ''}" placeholder="${f.key === 'volt' && !usesCV(step.type) ? 'none' : ''}"><span>V</span></div>
        <div class="hint">cell window ${cell.vMin.toFixed(2)}–${cell.vMax.toFixed(2)} V</div>
        <div class="chips"><button class="chip" tabindex="-1" data-set="volt" data-val="${cell.vMax}">max ${cell.vMax}</button><button class="chip" tabindex="-1" data-set="volt" data-val="${cell.vMin}">min ${cell.vMin}</button></div>`;
    case 'time':
      return `
        <label for="${id}">${f.label}</label>
        <div class="input-unit"><input id="${id}" data-key="${f.key}" data-role="time" value="${val > 0 ? fmtDuration(val, { precise: true }) : ''}" placeholder="none" autocomplete="off"></div>
        <div class="hint">e.g. 90s, 30m, 1h30m, 2d</div>`;
    case 'cap':
      return `
        <label for="${id}">${f.label}</label>
        <div class="input-unit"><input id="${id}" data-key="${f.key}" data-role="cap" type="number" step="0.1" min="0" value="${val > 0 ? +(val * 100).toFixed(2) : ''}" placeholder="none"><span>% of nominal</span></div>
        <div class="hint">${val > 0 ? `= ${(val * cell.capacityAh).toFixed(3)} Ah` : 'stop after this much charge has moved'}</div>`;
    case 'target': {
      const opts = steps.slice(0, index).map((s, k) => `<option value="${s.id}"${s.id === val ? ' selected' : ''}>Step ${k + 1} · ${escapeHtml(STEP_TYPES[s.type]?.label ?? s.type)}</option>`).join('');
      const bad = indexOfId(steps, val) < 0 || indexOfId(steps, val) >= index;
      return `
        <label for="${id}">${f.label}</label>
        <select id="${id}" data-key="target" data-role="target">${bad ? '<option value="" selected>— choose —</option>' : ''}${opts}</select>`;
    }
    case 'count':
      return `
        <label for="${id}">${f.label}</label>
        <div class="input-unit"><input id="${id}" data-key="count" data-role="count" type="number" min="1" step="1" value="${val ?? ''}"><span>times in total</span></div>`;
    default:
      return '';
  }
}

export function renderInspector(el, { protocol, sim, issues, selected, cell }, actions) {
  const steps = protocol.steps;
  const selIdx = steps.map((s, i) => (selected.has(s.id) ? i : -1)).filter((i) => i >= 0);

  if (selIdx.length === 0) {
    el.innerHTML = `<div class="panel-title">Step</div>
      <p class="muted">Select a step in the strip, or click the chart to find the step running at that time.</p>
      <ul class="keys muted">
        <li><kbd>Shift</kbd>+click selects a range (then wrap it in a loop)</li>
        <li><kbd>Del</kbd> delete · <kbd>Ctrl</kbd>+<kbd>D</kbd> duplicate · <kbd>←</kbd><kbd>→</kbd> move selection</li>
        <li><kbd>Ctrl</kbd>+<kbd>Z</kbd> undo · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> redo</li>
      </ul>`;
    el.onclick = null;
    return;
  }

  if (selIdx.length > 1) {
    const a = selIdx[0] + 1;
    const b = selIdx[selIdx.length - 1] + 1;
    el.innerHTML = `<div class="panel-title">Steps ${a}–${b}</div>
      <div class="field"><label for="wrap-count">Repeat this block</label>
        <div class="input-unit"><input id="wrap-count" type="number" min="1" step="1" value="10"><span>times in total</span></div></div>
      <div class="row-btns">
        <button class="btn btn-primary" data-act="wrap">Wrap in loop</button>
        <button class="btn" data-act="dup">Duplicate</button>
        <button class="btn btn-danger" data-act="del">Delete</button>
      </div>`;
    el.onclick = (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'wrap') actions.wrapLoop(Math.max(1, Math.round(Number(el.querySelector('#wrap-count').value) || 1)));
      if (act === 'dup') actions.duplicateSelection();
      if (act === 'del') actions.deleteSelection();
    };
    return;
  }

  const index = selIdx[0];
  const step = steps[index];
  const def = STEP_TYPES[step.type] ?? STEP_TYPES.Unknown;
  const fields = STEP_FIELDS[step.type] ?? [];
  const stats = stepStats(sim, index);
  const own = issues.filter((x) => x.stepIndex === index);
  const typeOpts = PALETTE.filter((t) => (t === 'Cycle') === (step.type === 'Cycle'))
    .map((t) => `<option value="${t}"${t === step.type ? ' selected' : ''}>${escapeHtml(STEP_TYPES[t].label)}</option>`).join('');

  let runHtml = '';
  if (stats?.runs) {
    const reasons = Object.entries(stats.reasons).map(([r, n]) => `${escapeHtml(reasonText(r))}${stats.runs > 1 ? ` (${n})` : ''}`).join(', ');
    runHtml = `<div class="run-stats">
      <div><span>Runs</span><b>${stats.runs}</b></div>
      <div><span>Duration</span><b>${stats.runs > 1 && stats.max - stats.min > 1 ? `${fmtDuration(stats.min)} – ${fmtDuration(stats.max)}` : fmtDuration(stats.first, { precise: true })}</b></div>
      <div><span>Ended by</span><b>${reasons}</b></div>
      <div><span>SOC</span><b>${(stats.list[0].socStart * 100).toFixed(0)} → ${(stats.list[0].socEnd * 100).toFixed(0)} %</b></div>
    </div>`;
  } else if (sim && step.type !== 'Cycle') {
    runHtml = '<div class="run-stats muted">Never runs in the simulation.</div>';
  }

  el.innerHTML = `
    <div class="panel-title kind-${def.kind}"><span class="pal-swatch"></span>Step ${index + 1}
      ${step.type === 'Unknown' ? '' : `<select class="type-select" data-act="type">${typeOpts}</select>`}
    </div>
    <div class="fields">${fields.map((f) => `<div class="field">${fieldInput(f, step, cell, steps, index)}</div>`).join('')}</div>
    ${runHtml}
    ${own.length ? `<ul class="issue-list compact">${own.map((x) => `<li class="sev-${x.severity}"><span class="sev-icon">${SEV_ICON[x.severity]}</span>${escapeHtml(x.message)}</li>`).join('')}</ul>` : ''}
    <div class="row-btns">
      <button class="btn" data-act="zoom">Show in chart</button>
      <button class="btn" data-act="dup">Duplicate</button>
      <button class="btn btn-danger" data-act="del">Delete</button>
    </div>`;

  const commit = (input) => {
    const key = input.dataset.key;
    const role = input.dataset.role;
    const raw = input.value;
    let value;
    if (role === 'rate') value = parseRate(raw, cell.capacityAh);
    else if (role === 'time') value = parseDuration(raw);
    else if (role === 'cap') value = raw === '' ? null : Number(raw) / 100;
    else if (role === 'target') value = raw || null;
    else if (role === 'count') value = raw === '' ? null : Math.round(Number(raw));
    else value = raw === '' ? null : Number(raw);
    if (value != null && !Number.isFinite(value)) {
      input.classList.add('invalid');
      return;
    }
    input.classList.remove('invalid');
    const empty = value == null || (value === 0 && role !== 'volt');
    actions.updateStep(step.id, { [key]: empty ? undefined : value });
  };

  el.querySelectorAll('[data-key]').forEach((input) => {
    input.addEventListener('change', () => commit(input));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
  });
  el.onclick = (e) => {
    const chip = e.target.closest('[data-set]');
    if (chip) {
      const key = chip.dataset.set;
      const value = key === 'volt' ? Number(chip.dataset.val) : parseRate(chip.dataset.val, cell.capacityAh);
      actions.updateStep(step.id, { [key]: value });
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'zoom') actions.zoomToStep(index);
    if (act === 'dup') actions.duplicateSelection();
    if (act === 'del') actions.deleteSelection();
  };
  const ts = el.querySelector('.type-select');
  if (ts) ts.addEventListener('change', () => actions.changeType(step.id, ts.value));
}

