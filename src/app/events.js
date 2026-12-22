// All event wiring: top bar, cell row, the two views, keyboard, formation panel, file drop.

import { CHEMISTRIES } from '../core/cell.js';
import { cloneProtocol, emptyProtocol } from '../core/protocol.js';
import { EXAMPLES, safetyFor } from '../core/examples.js';
import { toNum } from '../core/format.js';
import { writeNeware } from '../neware/format.js';
import {
  state, B, I, viewState, save, selIdxOf, selectedIndices, selectIds,
} from './state.js';
import { $, charts, toast, wirePress } from './dom.js';
import { render, rerender, renderRunInfo, renderDetail } from './render.js';
import { pickStep, pickIssue } from './selection.js';
import { simulateBuild, simulateInspect, openFileText } from './simulation.js';
import {
  actions, commit, commitInput, countOf, parseAh, parseSafety, updateCell, setStart, replaceProtocol,
} from './edits.js';
import { readFile, importToBuild, exportBuild, savePlan } from './files.js';
import { readFormPanel } from './formation.js';
import { readPulsePanel } from './pulse.js';
import { wireLibrary } from './library.js';

function setTab(tab) {
  state.tab = tab;
  render();
}

function wireTopBar() {
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#example').addEventListener('change', (e) => {
    const key = e.target.value;
    const ex = EXAMPLES[key];
    e.target.value = '';
    if (key === 'empty') {
      state.showPulse = false; state.showFormation = false;
      replaceProtocol({ ...emptyProtocol(), safety: safetyFor(state.cell) });
      toast('New empty protocol. Undo goes back to the previous one.');
      return;
    }
    if (!ex) return;
    if (key === 'pulse') { state.showPulse = true; state.showFormation = false; render(); $('#pp-socStepPct')?.focus(); return; }
    state.showPulse = false;
    if (key === 'formation') { state.showFormation = true; render(); $('#fp-wettingH')?.focus(); return; }
    state.showFormation = false; // another example replaces the draft: the formation form no longer applies
    replaceProtocol(ex.build(state.cell));
  });
  let importTarget = 'build';
  $('#btn-import').addEventListener('click', () => { importTarget = 'build'; $('#file').click(); });
  for (const id of ['#btn-open', '#btn-open2']) $(id).addEventListener('click', () => { importTarget = 'inspect'; $('#file').click(); });
  $('#file').addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) readFile(f, importTarget === 'inspect' ? openFileText : importToBuild);
  });
  $('#export-mode').addEventListener('change', (e) => commit((p) => { p.exportMode = e.target.value; }));
  $('#export-format').addEventListener('change', (e) => commit((p) => { p.exportFormat = e.target.value; }));
  $('#btn-export').addEventListener('click', exportBuild);
  $('#btn-sample').addEventListener('click', () => {
    const c = I.cell ?? state.cell;
    openFileText(writeNeware(EXAMPLES.buggy.build(c), c), 'buggy_example.xml');
  });
  $('#btn-to-build').addEventListener('click', () => {
    if (!I.protocol) return;
    // The file's currents were converted with the Inspect cell: Build takes that cell
    // too (same undo step), so the exported amps are the file's amps.
    const cellChanged = I.cell && JSON.stringify(I.cell) !== JSON.stringify(state.cell);
    replaceProtocol(cloneProtocol(I.protocol), cellChanged ? { cell: I.cell } : {});
    setTab('build');
    if (cellChanged) toast(`Build now uses the opened file's cell (${+I.cell.capacityAh.toFixed(4)} Ah, ${I.cell.vMin}–${I.cell.vMax} V). Undo restores the previous one.`);
  });
}

function wireCellRow() {
  $('#c-chemistry').addEventListener('change', (e) => {
    const c = CHEMISTRIES[e.target.value];
    updateCell({ chemistry: e.target.value, vMax: c.vMax, vMin: c.vMin });
  });
  document.querySelectorAll('[data-cell]').forEach((inp) => inp.addEventListener('change', () => {
    const ah = inp.dataset.cell === 'capacityAh' ? parseAh(inp.value) : NaN;
    const v = ah > 0 ? ah : toNum(inp.value) / Number(inp.dataset.scale || 1);
    if (inp.value.trim() === '' || !Number.isFinite(v)) { toast('Enter a number.', 'error'); rerender(); return; }
    updateCell({ [inp.dataset.cell]: v });
  }));
  document.querySelectorAll('[data-safety]').forEach((inp) => inp.addEventListener('change', () => {
    const r = parseSafety(inp.dataset.safety, inp.value);
    if (!r.ok) { toast(r.msg, 'error'); rerender(); return; }
    actions.setSafety(inp.dataset.safety, r.value);
  }));
  document.querySelectorAll('[data-record]').forEach((inp) => inp.addEventListener('change', () => {
    const t = inp.value.trim();
    const v = toNum(t);
    if (t !== '' && !(v > 0)) { toast('Enter a positive number, or leave empty for off.', 'error'); rerender(); return; }
    commit((p) => { p.record = { ...p.record, [inp.dataset.record]: t === '' ? null : v }; });
  }));
  $('#c-startEmpty').addEventListener('change', (e) => setStart({ empty: e.target.checked }));
  $('#c-start').addEventListener('change', (e) => {
    const v = toNum(e.target.value);
    if (e.target.value.trim() === '' || !(v >= 0 && v <= 100)) { toast('Start SOC must be 0–100 %.', 'error'); rerender(); return; }
    setStart({ soc: v / 100, empty: false });
  });
  $('#btn-model').addEventListener('click', () => { state.showModel = !state.showModel; render(); });
  document.querySelectorAll('.cellrow input').forEach((inp) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); }));
}

// Clicks, changes and focus inside the Build and Inspect views (delegated).
let lastDelete = -Infinity;
function wireView(v) {
  const root = v === 'build' ? $('#view-build') : $('#inspect-body');
  root.addEventListener('click', (e) => {
    const t = e.target;
    const mode = t.closest('[data-mode]');
    if (mode) { state.compress = mode.dataset.mode === 'compressed'; save(); render(); return; }
    if (t.closest('[data-fit]')) { charts[v].run.fit(); renderRunInfo(v); return; }
    const pass = t.closest('[data-pass]');
    if (pass) { viewState(v).detailPass += Number(pass.dataset.pass); renderDetail(v, selIdxOf(v)); return; }
    const chem = t.closest('[data-chem]');
    if (chem) {
      const c = CHEMISTRIES[chem.dataset.chem];
      if (c) updateCell({ chemistry: chem.dataset.chem, vMax: c.vMax, vMin: c.vMin });
      return;
    }
    const note = t.closest('[data-issue]');
    if (note && !t.closest('[data-plansafety]')) { pickIssue(v, viewState(v).issues[Number(note.dataset.issue)]); return; }
    if (v === 'build') {
      const own = t.closest('[data-plansafety]');
      if (own) { actions.useProtocolSafety(own.dataset.plansafety); return; }
      if (t.closest('#btn-saveplan')) { savePlan(); return; }
      const add = t.closest('[data-add]');
      if (add) { actions.insertAfterSelection(add.dataset.add); return; }
      const act = t.closest('[data-act]');
      if (act) {
        const id = act.closest('tr[data-id]').dataset.id;
        if (act.dataset.act === 'up') actions.move(id, -1);
        if (act.dataset.act === 'down') actions.move(id, 1);
        if (act.dataset.act === 'safety') { actions.toggleSafety(id); return; }
        if (act.dataset.act === 'dup') { selectIds([id]); actions.duplicateSelection(); }
        // a double tap must not delete the next step too, which has moved under the finger
        if (act.dataset.act === 'del' && !(e.timeStamp - lastDelete < 500)) { lastDelete = e.timeStamp; selectIds([id]); actions.deleteSelection(); }
        return;
      }
      if (t.closest('#btn-wrap')) {
        const n = countOf($('#wrap-count').value);
        if (!(n >= 1)) { toast('Repeat count: a whole number ≥ 1, without a comma or point.', 'error'); return; }
        actions.wrapLoop(n);
        return;
      }
      const bulk = t.closest('[data-bulk]');
      if (bulk) {
        const what = bulk.dataset.bulk;
        if (what === 'dup') actions.duplicateSelection();
        if (what === 'del') actions.deleteSelection();
        if (what === 'none') actions.select(null);
        if (what === 'next') { // extend the selection by one step (a phone has no Shift key)
          const idx = selectedIndices();
          selectIds(B.protocol.steps.slice(idx[0], idx[idx.length - 1] + 2).map((s) => s.id));
          rerender();
        }
        if (what === 'undo') actions.undo();
        return;
      }
      if (t.closest('#btn-undo')) { actions.undo(); return; }
      if (t.closest('#btn-redo')) { actions.redo(); return; }
    }
    const row = t.closest('tr[data-id]');
    if (row && !t.closest('input, select, button')) {
      if (v === 'build') actions.select(row.dataset.id, { range: e.shiftKey, toggle: e.metaKey || e.ctrlKey });
      else pickStep('inspect', Number(row.dataset.index));
    }
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === `opt-safety-${v}`) {
      state.options.ignoreSafety = t.checked;
      save();
      simulateBuild();
      if (I.file) simulateInspect();
      return;
    }
    if (t.id === 'opt-restart-inspect') {
      I.restartAfterEnd = t.checked;
      simulateInspect();
      return;
    }
    if (v !== 'build') return;
    if (t.id === 'proto-remark') {
      const remark = t.value.trim();
      t.dataset.orig = remark;
      commit((p) => { p.remark = remark; });
      return;
    }
    if (t.id === 'proto-name') {
      const name = t.value.trim() || 'Untitled protocol';
      t.dataset.orig = name;
      commit((p) => { p.name = name; });
      return;
    }
    if (t.matches('select[data-key="type"]')) { actions.changeType(t.dataset.id, t.value); return; }
    if (t.matches('select[data-key="target"]')) { actions.updateStep(t.dataset.id, { target: t.value || null }); return; }
    if (t.matches('input.ci')) commitInput(t);
  });
  if (v !== 'build') return;
  root.addEventListener('focusin', (e) => {
    const row = e.target.closest('tr[data-id]');
    if (row && e.target.matches('input, select') && !(B.selected.size === 1 && B.selected.has(row.dataset.id))) {
      selectIds([row.dataset.id]);
      // Deferred: the click or Tab that focused the field still has to place the caret
      // (or select all) before anything is redrawn.
      rerender();
    }
  });
  root.addEventListener('input', (e) => {
    if (e.target.id === 'wrap-count') { B.wrapCount = e.target.value; e.target.dataset.orig = e.target.value; }
  });
  // spreadsheet keys inside table inputs
  root.addEventListener('keydown', (e) => {
    const t = e.target;
    if ((t.id === 'proto-name' || t.id === 'proto-remark') && e.key === 'Enter') { t.blur(); return; }
    if (t.id === 'wrap-count' && e.key === 'Enter') { e.preventDefault(); $('#btn-wrap').click(); return; }
    if (!t.matches('input.ci')) return;
    const go = (d) => {
      const list = [...document.querySelectorAll(`#table-build input.ci[data-key="${t.dataset.key}"]`)];
      const n = list[list.indexOf(t) + d];
      if (n) { e.preventDefault(); n.focus(); n.select(); }
    };
    if (e.key === 'Enter') { e.preventDefault(); commitInput(t); go(1); if (document.activeElement === t) t.blur(); }
    else if (e.key === 'ArrowDown') go(1);
    else if (e.key === 'ArrowUp') go(-1);
    else if (e.key === 'Escape') { t.value = t.dataset.orig; t.blur(); }
  });
}

// Shortcuts in Build when not typing in a field.
function wireKeys() {
  document.addEventListener('keydown', (e) => {
    if (state.tab !== 'build' || document.querySelector('dialog')) return; // a question is open: nothing changes behind it
    const a = document.activeElement;
    const inField = /^(INPUT|SELECT|TEXTAREA)$/.test(a?.tagName);
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    // Undo and redo also work from a field whose text is unchanged: there is nothing to undo in it.
    const typing = inField && !(mod && (k === 'z' || k === 'y') && a.closest('#view-build, .cellrow') && !a.closest('.formpanel')
      && (a.tagName === 'SELECT' || a.type === 'checkbox' || a.value === a.dataset.orig));
    if (mod && k === 'z' && !typing) { e.preventDefault(); if (e.shiftKey) actions.redo(); else actions.undo(); return; }
    if (mod && k === 'y' && !typing) { e.preventDefault(); actions.redo(); return; }
    if (typing) return;
    if (mod && k === 'd') { e.preventDefault(); actions.duplicateSelection(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { if (B.selected.size) { e.preventDefault(); actions.deleteSelection(); } return; }
    if (e.key === 'Escape') { actions.select(null); return; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const steps = B.protocol.steps;
      const idx = selectedIndices();
      if (!steps.length) return;
      e.preventDefault();
      const d = e.key === 'ArrowUp' ? -1 : 1;
      if (e.altKey && idx.length === 1) { actions.move(steps[idx[0]].id, d); return; }
      const cur = idx.length ? (d < 0 ? idx[0] : idx[idx.length - 1]) : (d < 0 ? steps.length : -1);
      const next = Math.min(steps.length - 1, Math.max(0, cur + d));
      actions.select(steps[next].id, { range: e.shiftKey });
    }
  });
}

function wireFormationPanel() {
  $('#formpanel').addEventListener('click', (e) => {
    if (e.target.closest('#fp-cancel')) { state.showFormation = false; render(); return; }
    if (!e.target.closest('#fp-create')) return;
    const r = readFormPanel();
    if (r.error) { toast(r.error, 'error'); return; }
    state.formation = r.options;
    state.showFormation = false;
    replaceProtocol(EXAMPLES.formation.build(state.cell, r.options));
  });
  $('#formpanel').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input.box')) $('#fp-create').click();
    if (e.key === 'Escape') { state.showFormation = false; render(); }
  });
}

function wirePulsePanel() {
  const close = () => { state.showPulse = false; render(); };
  $('#pulsepanel').addEventListener('click', (e) => {
    if (e.target.closest('#pp-cancel')) { close(); return; }
    if (!e.target.closest('#pp-create')) return;
    const r = readPulsePanel();
    if (r.error) { toast(r.error, 'error'); return; }
    state.pulse = r.options;
    state.showPulse = false;
    replaceProtocol(EXAMPLES.pulse.build(state.cell, r.options));
  });
  $('#pulsepanel').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input.box')) $('#pp-create').click();
    if (e.key === 'Escape') close();
  });
}

// Drop a file anywhere: Build imports it, Inspect opens it.
function wireDrop() {
  const box = $('#drop');
  const hasFile = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files') || !!e.dataTransfer?.files?.length;
  document.addEventListener('dragover', (e) => { if (hasFile(e)) { e.preventDefault(); box.classList.add('over'); } });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) box.classList.remove('over'); });
  document.addEventListener('drop', (e) => {
    if (!hasFile(e)) return;
    e.preventDefault();
    box.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (document.querySelector('dialog')) { toast('Answer the open question first, then drop the file again.', 'error'); return; }
    if (f) readFile(f, state.tab === 'inspect' ? openFileText : importToBuild);
  });
}

// "Compare with the Build protocol" in the measured-data panel.
function wireCompare() {
  $('#compare').addEventListener('click', (e) => {
    if (!e.target.closest('#btn-plan')) return;
    I.planOn = true;
    render();
  });
}

export function wireEvents() {
  wirePress();
  wireCompare();
  wireTopBar();
  wireCellRow();
  wireView('build');
  wireView('inspect');
  wireKeys();
  wireFormationPanel();
  wirePulsePanel();
  wireDrop();
  wireLibrary();
}
