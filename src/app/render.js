// Drawing the app from state. render() is cheap to call: the step table is only
// rebuilt when what it shows changed; a selection change just moves the highlight.

import { FRESH_SOC } from '../core/cell.js';
import { STEP_TYPES } from '../core/protocol.js';
import { summarize } from '../core/lint.js';
import { compressSim } from '../core/compress.js';
import { fmtDuration, fmtAmps, voltText, escapeHtml as esc } from '../core/format.js';
import { renderTable, renderGlobalNotes, updateSelection, glyph } from '../ui/table.js';
import { compareHtml } from '../ui/compare.js';
import { protocolAsFiles } from '../neware/format.js';
import { compareRuns, compareToPlans } from '../core/compare.js';
import { reasonText } from '../ui/describe.js';
import { renderLibrary } from './library.js';
import {
  state, B, I, viewState, startOf, simCell, snapshotKey, isRange, cellOf, simOptions,
} from './state.js';
import { $, charts, preserveEdit, released, setHtml } from './dom.js';
import { renderFormPanel } from './formation.js';
import { renderPulsePanel } from './pulse.js';

export function render() {
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  $('#view-build').hidden = state.tab !== 'build';
  $('#view-inspect').hidden = state.tab !== 'inspect';
  $('#actions-build').hidden = state.tab !== 'build';
  $('#actions-inspect').hidden = state.tab !== 'inspect';
  renderLibrary();
  $('#btn-to-build').disabled = !I.file;
  renderCellRow();
  renderFormPanel();
  renderPulsePanel();
  $('#export-format').value = B.protocol.exportFormat === 'bts8' ? 'bts8' : 'bts7';
  const hasPause = B.protocol.steps.some((x) => x.type === 'Pause');
  $('#export-mode').hidden = !hasPause || state.tab !== 'build';
  $('#export-mode').value = B.protocol.exportMode === 'split' ? 'split' : 'single';
  if (state.tab === 'build') renderView('build');
  else {
    $('#drop').classList.toggle('small', !!I.file);
    $('#drop-error').textContent = I.error;
    $('#inspect-body').hidden = !I.file;
    if (I.file) { renderCompare(); renderView('inspect'); }
  }
}
// Measured data against the opened file's steps (only for an .ndax).
function renderCompare() {
  const el = $('#compare');
  el.hidden = !I.runs;
  if (!I.runs) return;
  if (I.compareFor?.[0] !== I.runs || I.compareFor[1] !== I.sim) {
    I.compare = compareRuns(I.file, I.runs, I.sim);
    I.compareFor = [I.runs, I.sim];
  }
  // Follows later edits in Build, so "match" never describes an older version of the plan.
  const planFor = I.planOn ? `${B.version}|${JSON.stringify(state.cell)}` : null;
  if (planFor && planFor !== I.planFor) {
    try { I.planDiff = compareToPlans(protocolAsFiles(B.protocol, state.cell), I.file); } catch (err) { I.planDiff = [{ severity: 'error', message: `The Build protocol could not be compared: ${err.message}` }]; }
  }
  I.planFor = planFor;
  setHtml(el, compareHtml(I.compare, I.planOn ? I.planDiff : null, B.protocol.name));
}

// Re-render after the current event, keeping focus and caret.
export const rerender = () => setTimeout(async () => { await released(); preserveEdit(render); });

// SOC for display. Below 0 % is either a fresh cell on its way up from 0 V (the model's
// stand-in for it) or an over-discharge (run past a safety trip): only the first reads "0 V".
export function socText(soc, fresh = true) {
  if (soc < 0 && fresh && soc <= FRESH_SOC + 5e-4) return '0 V';
  if (soc < 0 && fresh) return '0 %';
  return `${Math.round(soc * 100)} %`.replace('-', '−');
}
function socRangeText(sum, fresh) {
  const [lo, hi] = sum.socRange;
  const from = fresh && lo <= FRESH_SOC + 5e-4 ? 'from 0 V' : `SOC ${socText(lo, fresh)}`;
  return `${from} – ${socText(hi, fresh)}`;
}

function countText(issues, extra = 0) {
  const c = { error: 0, warn: extra, info: 0 };
  for (const x of issues) c[x.severity] += 1;
  if (!c.error && !c.warn && !c.info) return '<span class="ok">no issues</span>';
  const part = (n, sev, word) => (n ? `<span class="cnt">${glyph(sev)}${n} ${word}${n === 1 ? '' : 's'}</span>` : '');
  return part(c.error, 'error', 'error') + part(c.warn, 'warn', 'warning') + part(c.info, 'info', 'note');
}

function renderCellRow() {
  const c = cellOf(state.tab);
  const editable = state.tab === 'build';
  const p = editable ? B.protocol : I.protocol;
  // a field being typed in is left alone; a focused but untouched one follows (undo works from there)
  const set = (id, val) => { const n = $(id); if (n && (document.activeElement !== n || n.value === n.dataset.orig)) { n.value = val; n.dataset.orig = val; } };
  $('#c-chemistry').value = c.chemistry;
  set('#c-capacityAh', +c.capacityAh.toFixed(4));
  set('#c-vMin', voltText(c.vMin, 2));
  set('#c-vMax', voltText(c.vMax, 2));
  const st = startOf(state.tab);
  set('#c-start', +(st.soc * 100).toFixed(1));
  $('#c-start').disabled = !!st.empty || (state.tab === 'inspect' && !I.protocol);
  $('#c-startEmpty').checked = !!st.empty;
  $('#c-startEmpty').disabled = state.tab === 'inspect' && !I.protocol;
  $('#start-note').textContent = state.tab === 'inspect' && I.protocol && I.startGuessed ? 'guessed' : '';
  $('#start-note').title = 'Guessed from the first step of the file: a discharge starts at 100 %, a charge with lower voltage protection off starts at 0 V.';
  set('#c-maxChargeC', +c.maxChargeC.toFixed(3));
  set('#c-maxDischargeC', +c.maxDischargeC.toFixed(3));
  set('#c-r0', +(c.r0 * 1000).toFixed(2));
  set('#c-r1', +(c.r1 * 1000).toFixed(2));
  set('#c-tau', +c.tau.toFixed(1));
  const sf = p?.safety ?? {};
  const perStep = p?.steps.some((s) => s.safety && s.type !== 'Cycle'); // a loop's own Protect does nothing
  const fmt = (v, d) => (Number.isFinite(v) ? voltText(v, d) : '');
  set('#s-vLower', fmt(sf.vLower, 2));
  set('#s-vUpper', fmt(sf.vUpper, 2));
  set('#s-cUpper', Number.isFinite(sf.cUpper) ? String(+sf.cUpper.toFixed(3)) : '');
  for (const id of ['#s-vLower', '#s-vUpper', '#s-cUpper']) $(id).disabled = !editable;
  $('#safety-note').textContent = !editable && p ? (perStep ? 'from file, per step' : 'from file') : sf.cUpper > 0 ? `= ${fmtAmps(sf.cUpper * c.capacityAh)}` : '';
  const flagged = (viewState(state.tab).issues ?? []).some((x) => x.code === 'safety-at-target' && x.stepIndex == null);
  $('#s-vUpper').classList.toggle('bad-box', flagged);
  $('#morerow').hidden = !state.showModel;
  $('#btn-model').textContent = state.showModel ? 'More ▴' : 'More ▾';
  $('#record-fields').hidden = !editable;
  set('#r-time', Number.isFinite(B.protocol.record?.time) ? String(B.protocol.record.time) : '');
  set('#r-volt', Number.isFinite(B.protocol.record?.volt) ? String(B.protocol.record.volt) : '');
}

function renderStatus(v, S, sum, fileWarn) {
  const p = S.protocol;
  const editable = v === 'build';
  const lead = editable
    ? `<input class="name" id="proto-name" value="${esc(p.name)}" data-orig="${esc(p.name)}" aria-label="Protocol name" spellcheck="false" style="width:${Math.min(40, Math.max(8, p.name.length + 2))}ch">
       <input class="remark" id="proto-remark" value="${esc(p.remark ?? '')}" data-orig="${esc(p.remark ?? '')}" placeholder="remark (written to the file)" aria-label="Remark" spellcheck="false">`
    : `<b class="mono">${esc(I.fileName)}</b><span class="sep">·</span><span class="muted filemeta" title="${esc(I.file.meta.remark ?? '')}">Neware v${esc(I.file.meta.version)}${I.file.meta.remark ? ` · “${esc(I.file.meta.remark)}”` : ''}</span>`;
  // after an edit the last result is for the previous protocol until the new one arrives
  const stale = editable && S.sim && B.lintedFor !== snapshotKey(p, simCell('build'), simOptions('build'));
  const sumHtml = sum && !stale
    ? `<span class="muted"${S.sim.stopped === 'budget' ? ' title="Too long to simulate completely: this is how far the simulation got."' : ''}>${S.sim.stopped === 'budget' ? '≥ ' : ''}${fmtDuration(sum.duration)}</span><span class="sep">·</span><span class="muted">${socRangeText(sum, simCell(v).startEmpty)}</span><span class="sep">·</span>`
    : (p.steps.length ? `<span class="muted">${S.issues.some((x) => x.code === 'sim-failed') ? 'simulation failed' : 'simulating…'}</span><span class="sep">·</span>` : '');
  setHtml($(`#status-${v}`), `${lead}<span class="sep">·</span><span class="muted">${p.steps.length} step${p.steps.length === 1 ? '' : 's'}</span><span class="sep">·</span>${sumHtml}${countText(S.issues, fileWarn.length)}
    <span class="grow"></span>
    ${!editable && p.steps.some((x) => x.fromEnd) ? `<label class="check" title="The file has an End step before its last step: the channel stops there. On: simulate as if it were restarted from the next step."><input type="checkbox" id="opt-restart-inspect"${I.restartAfterEnd ? ' checked' : ''}> Simulate as restarted after End</label>` : ''}
    <label class="check"><input type="checkbox" id="opt-safety-${v}"${state.options.ignoreSafety ? ' checked' : ''}> Run past safety trips</label>
    ${editable ? `<button class="link" id="btn-undo"${B.undo.length ? '' : ' disabled'}>Undo</button><button class="link" id="btn-redo"${B.redo.length ? '' : ' disabled'}>Redo</button><button class="link" id="btn-saveplan" title="Save the whole plan (labels, cell and start state too) as a .json file; Import opens it again">Save plan</button>` : ''}`);
}

function renderSelbar(v, S, idx) {
  const selbar = $(`#selbar-${v}`);
  if (v !== 'build' || !idx.length) { selbar.hidden = true; return; }
  selbar.hidden = false;
  // Phone only: what Shift, Esc and Ctrl+Z do on a keyboard. The bar stays at the top of the screen.
  const phone = `<span class="ph">${idx[idx.length - 1] < B.protocol.steps.length - 1 ? '<button class="link" data-bulk="next">+ Next step</button>' : ''}<button class="link" data-bulk="none">Clear</button><button class="link" data-bulk="undo"${B.undo.length ? '' : ' disabled'}>Undo</button></span>`;
  selbar.classList.toggle('one', idx.length === 1);
  if (idx.length === 1) { setHtml(selbar, `Step ${idx[0] + 1} selected ${phone}`); return; }
  const range = isRange(idx);
  setHtml(selbar, `${range ? `Steps ${idx[0] + 1}–${idx[idx.length - 1] + 1} selected` : `Steps ${idx.map((i) => i + 1).join(', ')} selected`}
    <span class="sep">·</span> Repeat × <input class="box" id="wrap-count" value="${esc(B.wrapCount)}" data-orig="${esc(B.wrapCount)}" aria-label="Repeat count"${range ? '' : ' disabled'}> <button class="btn" id="btn-wrap"${range ? '' : ' disabled title="A loop repeats a continuous block: select a range with Shift"'}>Wrap in loop</button>
    <span class="sep">·</span><button class="link" data-bulk="dup">Duplicate</button><button class="link" data-bulk="del">Delete</button>${phone}`);
}

function renderView(v) {
  const S = viewState(v);
  const p = S.protocol;
  if (!p) return;
  const editable = v === 'build';
  const fileWarn = v === 'inspect' ? (I.file?.warnings ?? []).map((w) => ({ severity: 'warn', code: 'file', message: w })) : [];
  const idx = p.steps.map((s, i) => (S.selected.has(s.id) ? i : -1)).filter((i) => i >= 0);

  renderStatus(v, S, summarize(S.sim), fileWarn);
  renderSelbar(v, S, idx);
  renderGlobalNotes($(`#gnotes-${v}`), S.issues, fileWarn);

  // The table only depends on these; if none changed, only the selection did.
  const key = [p, S.version ?? 0, S.sim, S.issues, cellOf(v), I.file, editable ? B.safetyOpen : null];
  const tableEl = $(`#table-${v}`);
  if (S.tableKey && key.every((x, k) => x === S.tableKey[k])) updateSelection(tableEl, p.steps, S.selected);
  else {
    renderTable(tableEl, { protocol: p, sim: S.sim, issues: S.issues, selected: S.selected, cell: cellOf(v), editable, safetyOpen: editable ? B.safetyOpen : null, file: editable ? null : I.file });
    S.tableKey = key;
  }

  // charts
  const runChart = charts[v].run;
  // Compressed: each loop shows its first 2 runs (cached per simulation).
  if (S.sim && S.compressedFor !== S.sim) { S.compressed = compressSim(S.sim, p.steps, 2); S.compressedFor = S.sim; }
  const z = state.compress && S.compressed ? S.compressed : null;
  // notes moved onto the compressed time axis (cached, so the chart sees the same array)
  if (z && (S.zIssuesFor?.[0] !== S.issues || S.zIssuesFor[1] !== z)) {
    S.zIssues = S.issues.map((x) => (Number.isFinite(x.t) ? { ...x, t: z.mapT(x.t) ?? NaN } : x));
    S.zIssuesFor = [S.issues, z];
  }
  const issues = z ? S.zIssues : S.issues;
  if (runChart.data?.sim && (runChart.data.sim === S.compressed) !== !!z) runChart.fitNextRun(); // mode switched: refit
  document.querySelectorAll(`[data-mode][data-view="${v}"]`).forEach((b) => {
    b.classList.toggle('on', (b.dataset.mode === 'compressed') === !!z);
    b.disabled = b.dataset.mode === 'compressed' && !S.compressed;
  });
  runChart.set({
    sim: z ?? S.sim, steps: p.steps, rev: S.version, cell: cellOf(v), safety: p.safety, issues, selected: idx,
    empty: !p.steps.length ? 'Add a step to see the protocol on a time axis.'
      : S.sim ? 'The run stops at t = 0 — see the notes above.' : 'Simulating…',
  });
  renderRunInfo(v);
  renderDetail(v, idx);
}

export function renderRunInfo(v) {
  const S = viewState(v);
  const ch = charts[v].run;
  const dur = S.sim?.duration;
  const el = $(`#runinfo-${v}`);
  if (!dur || !ch.view) { el.textContent = ''; return; }
  const [a, b] = ch.view;
  // enough parts that both ends of a short window read differently (18d 18h 32m 20s – 18d 18h 32m 22s)
  const parts = b - a < 60 ? 4 : 3;
  const z = ch.data?.sim?.tReal ? ch.data.sim : null;
  if (z) {
    const skipped = z.breaks.reduce((n, x) => n + x.runs, 0);
    const long = z.breaks.some((x) => x.kind === 'time');
    const cut = `loops show 2 runs${skipped ? ` (${skipped} cut)` : ''}${long ? ' · long steps shortened' : ''}`;
    el.textContent = a <= 0 && b >= z.duration ? `${cut} · real time ${fmtDuration(z.realDuration)}`
      : `${fmtDuration(z.realT(a), { parts })} – ${fmtDuration(z.realT(b), { parts })} of ${fmtDuration(z.realDuration)} · ${cut}`;
    return;
  }
  el.textContent = a <= 0 && b >= dur ? `whole run · ${fmtDuration(dur)}` : `${fmtDuration(a, { parts })} – ${fmtDuration(b, { parts })} of ${fmtDuration(dur)}`;
}

export function renderDetail(v, selIdx) {
  const S = viewState(v);
  const p = S.protocol;
  const head = $(`#stephead-${v}`);
  const cap = $(`#stepcap-${v}`);
  const ch = charts[v].detail;
  const i = selIdx.length ? selIdx[0] : -1;
  const step = p.steps[i];
  const runs = S.sim ? S.sim.execs.filter((e) => e.stepIndex === i) : [];
  const label = step ? `<b>Step ${i + 1}</b><span class="muted">${esc(STEP_TYPES[step.type]?.label ?? step.type)}${step.label ? ` · ${esc(step.label)}` : ''}</span>` : '<b>Step</b>';
  let msg = '';
  if (!step) msg = 'Select a step to see its run up close.';
  else if (step.type === 'Cycle') msg = 'A loop has no run of its own — select a step inside it.';
  else if (!S.sim) msg = 'Simulating…';
  else if (!runs.length) msg = 'This step never runs in the simulation.';
  if (msg) {
    setHtml(head, label);
    cap.textContent = '';
    ch.set({ sim: null, steps: p.steps, cell: cellOf(v), safety: p.safety, issues: [], selected: [], empty: msg });
    return;
  }
  S.detailPass = Math.min(Math.max(1, S.detailPass), runs.length);
  const ex = runs[S.detailPass - 1];
  const nav = runs.length > 1
    ? `<span class="pager"><button class="link" data-pass="-1" data-view="${v}"${S.detailPass > 1 ? '' : ' disabled'}>‹</button> run ${S.detailPass} of ${runs.length} <button class="link" data-pass="1" data-view="${v}"${S.detailPass < runs.length ? '' : ' disabled'}>›</button></span>`
    : '<span class="muted">run 1 of 1</span>';
  setHtml(head, `${label}<span class="grow"></span>${nav}`);
  const d = ex.t1 - ex.t0;
  const pad = Math.max(d * 0.08, 30);
  ch.set({
    sim: S.sim, steps: p.steps, rev: S.version, cell: cellOf(v), safety: p.safety, issues: S.issues, selected: [i],
    view: [Math.max(0, ex.t0 - pad), Math.min(S.sim.duration, ex.t1 + pad)], focusStep: i,
  });
  const ah = Math.abs(ex.socEnd - ex.socStart) * cellOf(v).capacityAh;
  cap.innerHTML = `<b>${fmtDuration(d, { precise: true })}</b> · ended by <b class="${ex.reason.startsWith('safety') || ex.reason === 'runaway' ? 'bad' : ''}">${esc(reasonText(ex.reason))}</b> at ${ex.vEnd.toFixed(3)} V
    · SOC ${socText(ex.socStart, simCell(v).startEmpty)} → ${socText(ex.socEnd, simCell(v).startEmpty)} · ${ah.toFixed(3)} Ah · starts at ${fmtDuration(ex.t0)}`;
}
