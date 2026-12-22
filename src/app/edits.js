// Changes to the protocol being built (and to the cell), with undo.

import {
  defaultStep, makeStep, indexOfId, duplicateSteps, STEP_FIELDS, keepAmps, hasRelativeValues,
} from '../core/protocol.js';
import { parseDuration, toNum, thousandsComma } from '../core/format.js';
import { parseRate, parsePower } from '../ui/describe.js';
import { voltText } from '../core/format.js';
import { retarget, fileSettings } from '../core/window.js';
import {
  state, B, I, save, cellProblem, startOf, isRange, selectedIndices, selectIds, cellOf,
} from './state.js';
import { toast, preserveEdit, charts, choose } from './dom.js';
import { render, rerender } from './render.js';
import { simulateBuild, simulateInspect, reinterpretInspect } from './simulation.js';

// ---- undo: covers the protocol and the cell settings, since both change the result ----

const snapshot = () => JSON.stringify({ protocol: B.protocol, cell: state.cell });
function pushUndo() {
  B.undo.push(snapshot());
  if (B.undo.length > 200) B.undo.shift();
  B.redo = [];
}
function restore(json) {
  const s = JSON.parse(json);
  B.protocol = s.protocol;
  if (JSON.stringify(s.cell) !== JSON.stringify(state.cell)) {
    state.cell = s.cell; // the Build cell only: Inspect has its own
    toast('Cell settings restored.');
  }
  changed();
}

export function commit(mutator) {
  pushUndo();
  mutator(B.protocol);
  changed();
}
function changed() {
  B.version += 1;
  const ids = new Set(B.protocol.steps.map((s) => s.id));
  B.selected = new Set([...B.selected].filter((id) => ids.has(id)));
  save();
  rerender();
  simulateBuild();
}
// Replace the protocol in place (commit mutates B.protocol), dropping keys the new one lacks.
// With `cell`, the Build cell changes in the same undo step (Edit in Build takes the file's cell).
export function replaceProtocol(p, { cell } = {}) {
  commit((cur) => {
    const { exportFormat } = cur; // the tester stays the same from one protocol to the next
    for (const k of Object.keys(cur)) delete cur[k];
    Object.assign(cur, exportFormat ? { exportFormat, ...p } : p);
    if (cell) state.cell = { ...cell };
  });
  selectIds([]);
  charts.build.run.fitNextRun(); // show the whole new run
}

// The same limit? Voltages as the file holds them (0.1 mV), currents to the four digits shown.
function sameLimit(key, a, b) {
  if (a == null || b == null) return (a ?? null) === (b ?? null);
  return Math.abs(a - b) < (key === 'cUpper' ? 5e-4 * Math.max(Math.abs(a), Math.abs(b)) : 5e-5);
}

export const actions = {
  select(id, { range = false, toggle = false } = {}) {
    const steps = B.protocol.steps;
    if (!id) selectIds([]);
    else if (range && B.anchor && indexOfId(steps, B.anchor) >= 0) {
      const a = indexOfId(steps, B.anchor);
      const b = indexOfId(steps, id);
      B.selected = new Set(steps.slice(Math.min(a, b), Math.max(a, b) + 1).map((s) => s.id));
      B.detailPass = 1;
    } else if (toggle) {
      if (B.selected.has(id)) B.selected.delete(id); else B.selected.add(id);
      B.anchor = id;
    } else selectIds([id]);
    preserveEdit(render);
  },
  insertAt(type, index) {
    const step = defaultStep(type, state.cell);
    commit((p) => {
      if (type === 'Cycle') {
        // Loop back over the block above it, up to the previous loop.
        let start = index - 1;
        while (start > 0 && p.steps[start - 1].type !== 'Cycle') start -= 1;
        step.target = p.steps[Math.max(0, start)]?.id ?? null;
      }
      p.steps.splice(index, 0, step);
    });
    selectIds([step.id]);
    // put the cursor in the first value of the new row (the label is optional)
    setTimeout(() => (document.querySelector(`input[id^="f-${step.id}-"]:not([data-key="label"])`)
      ?? document.querySelector(`input[id^="f-${step.id}-"]`))?.focus());
  },
  insertAfterSelection(type) {
    const idx = selectedIndices();
    actions.insertAt(type, idx.length ? idx[idx.length - 1] + 1 : B.protocol.steps.length);
  },
  move(id, delta) {
    const from = indexOfId(B.protocol.steps, id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= B.protocol.steps.length) return;
    commit((p) => { const [s] = p.steps.splice(from, 1); p.steps.splice(to, 0, s); });
  },
  updateStep(id, patch) {
    commit((p) => {
      const s = p.steps.find((x) => x.id === id);
      if (!s) return;
      for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete s[k]; else s[k] = v; }
    });
  },
  changeType(id, type) {
    commit((p) => {
      const i = indexOfId(p.steps, id);
      if (i < 0) return;
      const old = p.steps[i];
      const fresh = defaultStep(type, state.cell);
      const keep = new Set((STEP_FIELDS[type] ?? []).map((f) => f.key));
      const sameDirection = type.endsWith('DChg') === old.type.endsWith('DChg');
      for (const k of keep) {
        if (k === 'volt' && !sameDirection) continue;
        if (old[k] !== undefined) fresh[k] = old[k];
      }
      fresh.id = old.id;
      if (old.label) fresh.label = old.label;
      if (old.safety) fresh.safety = { ...old.safety };
      if (old.safetyOwn) fresh.safetyOwn = old.safetyOwn;
      if (old.record) fresh.record = { ...old.record };
      if (old.keep) fresh.keep = { ...old.keep, limit: undefined };
      p.steps[i] = fresh;
    });
  },
  // One of the protocol's safety limits. A step with its own set follows it, except for a limit the
  // step has its own value for: that is remembered (safetyOwn), so a limit switched off for the 0 V
  // precharge stays off even when the protocol's is off for a while too.
  setSafety(key, value) {
    const old = B.protocol.safety?.[key] ?? null;
    commit((p) => {
      p.safety = { ...p.safety, [key]: value };
      for (const s of p.steps) {
        if (!s.safety || s.type === 'Cycle' || s.safetyOwn?.includes(key)) continue;
        if (sameLimit(key, s.safety[key], old)) s.safety = { ...s.safety, [key]: value };
        else s.safetyOwn = [...(s.safetyOwn ?? []), key];
      }
    });
    const other = B.protocol.steps.map((s, i) => (s.safety && !['Cycle', 'Pause', 'End'].includes(s.type) && !sameLimit(key, s.safety[key], value) ? i + 1 : 0)).filter(Boolean);
    if (other.length) toast(`Step${other.length > 1 ? 's' : ''} ${other.join(', ')} keep${other.length > 1 ? '' : 's'} another value of this limit; see the note under the step.`);
  },
  useProtocolSafety(id) { actions.updateStep(id, { safety: undefined, safetyOwn: undefined }); },
  // One limit of one step. A step's own set replaces the protocol's, so the others are copied in;
  // a set equal to the protocol's is dropped, and the step follows the Safety row again.
  setStepSafety(id, key, value) {
    const g = B.protocol.safety ?? {};
    const s = B.protocol.steps.find((x) => x.id === id);
    const same = sameLimit(key, value, g[key]);
    const safety = { vUpper: null, vLower: null, cUpper: null, ...(s.safety ?? g), [key]: same ? g[key] ?? null : value };
    if (['vUpper', 'vLower', 'cUpper'].every((k) => sameLimit(k, safety[k], g[k]))) { actions.useProtocolSafety(id); return; }
    const own = (s.safetyOwn ?? []).filter((k) => k !== key);
    actions.updateStep(id, { safety, safetyOwn: same ? own : [...own, key] });
  },
  toggleSafety(id) {
    B.safetyOpen = B.safetyOpen === id ? null : id;
    selectIds([id]);
    preserveEdit(render);
    document.getElementById(`f-${id}-vLower`)?.focus();
  },
  deleteSelection() {
    if (!B.selected.size) return;
    const idx = selectedIndices();
    const n = B.protocol.steps.length;
    commit((p) => {
      // A loop whose start is deleted moves to the next surviving step in its block;
      // a loop whose whole block is deleted goes too (inner loops come first, so an
      // outer loop sees them already removed).
      const gone = new Set(B.selected);
      p.steps.forEach((s, ci) => {
        if (s.type !== 'Cycle' || !gone.has(s.target) || gone.has(s.id)) return;
        const from = indexOfId(p.steps, s.target);
        const next = p.steps.slice(from, ci).find((x) => !gone.has(x.id));
        if (next) s.target = next.id; else gone.add(s.id);
      });
      p.steps = p.steps.filter((x) => !gone.has(x.id));
    });
    const next = B.protocol.steps[Math.min(idx[0], B.protocol.steps.length - 1)];
    selectIds(next ? [next.id] : []);
    // Undo can be a long scroll away on a phone. It only takes back this delete, not a later edit.
    const { version } = B;
    toast(`Deleted ${n - B.protocol.steps.length === 1 ? `step ${idx[0] + 1}` : `${n - B.protocol.steps.length} steps`}.`, '', { label: 'Undo', run: () => { if (B.version === version) actions.undo(); } });
  },
  duplicateSelection() {
    const idx = selectedIndices();
    if (!idx.length) return;
    let copies = [];
    commit((p) => {
      copies = duplicateSteps(idx.map((i) => p.steps[i]));
      p.steps.splice(idx[idx.length - 1] + 1, 0, ...copies);
    });
    selectIds(copies.map((c) => c.id), copies[0]?.id);
  },
  wrapLoop(count) {
    const idx = selectedIndices();
    if (!isRange(idx)) return;
    const loop = makeStep('Cycle', { target: B.protocol.steps[idx[0]].id, count });
    commit((p) => { p.steps.splice(idx[idx.length - 1] + 1, 0, loop); });
    selectIds([loop.id]);
  },
  undo() {
    if (!B.undo.length) return;
    B.redo.push(snapshot());
    restore(B.undo.pop());
  },
  redo() {
    if (!B.redo.length) return;
    B.undo.push(snapshot());
    restore(B.redo.pop());
  },
};

// "1000" -> 1000; NaN for anything but digits ("1,000" could be 1 or 1000).
export const countOf = (text) => (/^\d+$/.test(String(text).trim()) ? Number(text) : NaN);
// "2.5Ah", "500 mAh" -> Ah; NaN without the unit.
export function parseAh(text) {
  const m = String(text).trim().toLowerCase().replace(',', '.').match(/^(\d*\.?\d+)\s*(m?ah)$/);
  return m && !thousandsComma(text) ? parseFloat(m[1]) * (m[2] === 'mah' ? 1e-3 : 1) : NaN;
}

// A safety limit as typed (protocol or step); empty = off (null).
export function parseSafety(key, text) {
  const t = text.trim();
  if (t === '') return { ok: true, value: null };
  const v = key === 'cUpper' ? parseRate(t, state.cell.capacityAh) : toNum(t.replace(/\s*v$/i, ''));
  // The lower limit may be below 0 V (BTS files use it for a cell at 0 V); the others can't.
  if (key === 'vLower' ? Number.isFinite(v) : v > 0) return { ok: true, value: v };
  return { ok: false, msg: key === 'cUpper' ? 'Current safety: a C-rate or a current above 0 (2, C/2, 10A), or empty for off.' : 'Enter a voltage, or leave empty for off.' };
}

// Parse an edited table field; returns { ok, value } (value undefined = clear).
function parseField(key, text) {
  const t = text.trim();
  if (t === '') return { ok: true, value: undefined };
  if (key === 'rate' || key === 'stopRate') {
    const v = parseRate(t, state.cell.capacityAh);
    return Number.isFinite(v) && v > 0 ? { ok: true, value: v } : { ok: false, msg: 'Current: use 0.5, C/3, 1.5A or 150mA.' };
  }
  if (key === 'power') {
    const v = parsePower(t, state.cell.capacityAh);
    return v > 0 ? { ok: true, value: v } : { ok: false, msg: 'Power: use 10, 10W or 500mW.' };
  }
  if (key === 'volt') {
    const v = toNum(t.replace(/\s*v$/i, ''));
    return Number.isFinite(v) && v > 0 ? { ok: true, value: v } : { ok: false, msg: 'Voltage: a number in V, e.g. 4.2.' };
  }
  if (key === 'time') {
    const v = parseDuration(t);
    return Number.isFinite(v) && v > 0 ? { ok: true, value: v } : { ok: false, msg: /^\s*\d+:\d+(\.\d+)?\s*$/.test(t) ? `Time: "${t}" is ambiguous — write 1h30m, 1m30s or 1:30:00.` : 'Time: e.g. 90s, 30m, 1h30m, 2d, 1:30:00.' };
  }
  if (key === 'cap') {
    const ah = parseAh(t);
    const v = ah > 0 ? (ah / state.cell.capacityAh) * 100 : toNum(t.replace(/\s*%$/, ''));
    return Number.isFinite(v) && v > 0 ? { ok: true, value: v / 100 } : { ok: false, msg: 'Capacity: percent of nominal (10), or 2.5Ah or 500mAh.' };
  }
  if (key === 'label') return { ok: true, value: t.slice(0, 40) };
  if (key === 'count') {
    const v = countOf(t);
    return v >= 1 ? { ok: true, value: v } : { ok: false, msg: 'Repeat count: a whole number ≥ 1, without a comma or point.' };
  }
  return { ok: false, msg: 'Unknown field.' };
}

export function commitInput(input) {
  const { id, key } = input.dataset;
  if (input.value === input.dataset.orig) return;
  const limit = ['vLower', 'vUpper', 'cUpper'].includes(key);
  const r = limit ? parseSafety(key, input.value) : parseField(key, input.value);
  if (!r.ok) {
    toast(r.msg, 'error');
    input.value = input.dataset.orig;
    return;
  }
  input.dataset.orig = input.value; // so a re-render doesn't treat it as still being typed
  if (limit) actions.setStepSafety(id, key, r.value);
  else actions.updateStep(id, { [key]: r.value });
}

// Changes the cell of the view on screen. Inspect has its own cell, so looking at a
// file never touches the Build draft. In Build a capacity change asks whether the
// currents should keep their amps or their C-rates, since the file is written in amps.
export async function updateCell(patch) {
  const v = state.tab;
  const cur = cellOf(v);
  const next = { ...cur, ...patch };
  const bad = cellProblem(next);
  if (bad) { toast(bad, 'error'); rerender(); return; }
  if (JSON.stringify(next) === JSON.stringify(cur)) { rerender(); return; }
  if (v === 'inspect') {
    I.cell = next;
    if (I.file) reinterpretInspect();
    rerender();
    return;
  }
  // The questions below wait for an answer. If the plan or the cell changed meanwhile (the library
  // file on disk, say), the answer was about something else: change nothing.
  const asked = B.version;
  const outdated = () => {
    if (B.version === asked && state.cell === cur) return false;
    toast('The protocol changed while the question was open, so the cell was not changed. Try again.', 'error');
    rerender();
    return true;
  };
  // A new voltage window: offer to move what followed the old one.
  let moved = null;
  let left = '';
  if (next.vMin !== cur.vMin || next.vMax !== cur.vMax) {
    const r = retarget(B.protocol, cur, next);
    const V = (v) => `${voltText(v, 2)} V`;
    const who = (x) => (x.steps.length ? `Step${x.steps.length > 1 ? 's' : ''} ${x.steps.join(', ')}: ` : 'Protocol: ');
    const still = [
      ...(r.kept.length ? [`${who({ steps: r.kept })}voltage`] : []),
      ...r.keptLimits.map((m) => `${who(m)}${m.what} ${V(m.value)}`),
      ...(r.raw.length ? [`${who({ steps: r.raw })}settings kept from the opened file`] : []),
    ];
    if (r.moves.length) {
      const pick = await choose(
        `The cell's voltage window changes from ${voltText(cur.vMin, 2)}–${V(cur.vMax)} to ${voltText(next.vMin, 2)}–${V(next.vMax)}. Change the protocol with it?\n\n${r.moves.map((m) => `${who(m)}${m.what} ${V(m.from)} → ${V(m.to)}`).join('\n')}${still.length ? `\n\nNot changed, check these yourself:\n${still.join('\n')}` : ''}`,
        ['Update the protocol', 'Change only the cell', 'Cancel'],
      );
      if (pick == null || pick === 2) { rerender(); return; }
      if (outdated()) return;
      if (pick === 0) moved = r;
    }
    if (still.length && (moved || !r.moves.length)) left = still.join('; ');
  }
  let amps = false;
  if (next.capacityAh !== cur.capacityAh && hasRelativeValues(B.protocol)) {
    const pick = await choose(
      `Capacity ${+cur.capacityAh.toFixed(4)} Ah → ${+next.capacityAh.toFixed(4)} Ah. Currents and capacity limits are stored relative to capacity. What should stay the same?`,
      ['Keep amps (C-rates change)', 'Keep C-rates (amps change)', 'Cancel'],
    );
    if (pick == null || pick === 2) { rerender(); return; }
    if (outdated()) return;
    amps = pick === 0;
  }
  pushUndo();
  state.cell = next;
  if (moved) { B.protocol.steps = moved.steps; B.protocol.safety = moved.safety; }
  if (amps) keepAmps(B.protocol, cur.capacityAh, next.capacityAh);
  if (moved || left) toast(`${moved ? 'Protocol updated for the new voltage window. Undo goes back.' : 'New voltage window; nothing in the protocol followed the old one.'}${left ? ` Not changed, check: ${left}.` : ''}`);
  changed();
  if (next.capacityAh !== cur.capacityAh && hasRelativeValues(B.protocol)) {
    // What the app doesn't model is written back as the file had it, in its own units.
    const fixed = fileSettings(B.protocol.steps);
    const note = fixed.length && !amps ? ` Settings kept from the opened file on step${fixed.length > 1 ? 's' : ''} ${fixed.join(', ')} are not rescaled: check them in BTS.` : '';
    toast((amps ? 'Currents and capacity limits kept in A and Ah; C-rates updated.' : `C-rates kept; the file's currents are now written for ${+next.capacityAh.toFixed(4)} Ah.`) + note);
  }
}

// Start state of the view on screen: part of the protocol in Build, of the opened file in Inspect.
export function setStart(patch) {
  const v = state.tab;
  const next = { ...startOf(v), ...patch };
  if (v === 'build') { commit((p) => { p.start = next; }); return; }
  if (!I.protocol) return;
  I.protocol.start = next;
  I.startGuessed = false;
  simulateInspect();
}
