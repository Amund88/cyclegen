import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './style.css';

import { defaultCell, CHEMISTRIES, FRESH_SOC } from './core/cell.js';
import {
  emptyProtocol, defaultStep, makeStep, indexOfId, cloneProtocol, duplicateSteps, STEP_FIELDS, STEP_TYPES, inferStart,
} from './core/protocol.js';
import { lint, summarize } from './core/lint.js';
import { simulate } from './core/simulate.js';
import { compressSim } from './core/compress.js';
import { EXAMPLES, FORMATION_DEFAULTS, precharge0VTarget } from './core/examples.js';
import { fmtDuration, fmtRate, escapeHtml as esc, parseDuration, toNum } from './core/format.js';
import { writeNeware, readNeware, fileToProtocol, exportFiles } from './neware/format.js';
import { createRunner } from './runner.js';
import { TimeChart } from './ui/chart.js';
import { renderTable, renderGlobalNotes, glyph } from './ui/table.js';
import { parseRate, reasonText } from './ui/describe.js';

const STORE_KEY = 'cyclegen.v3';
const $ = (sel) => document.querySelector(sel);

// ---------------- state ----------------

const state = {
  tab: 'build',
  cell: defaultCell('NMC'),
  options: { ignoreSafety: false },
  showModel: false,
  showFormation: false,
  formation: { ...FORMATION_DEFAULTS },
  build: {
    protocol: emptyProtocol(), selected: new Set(), anchor: null, sim: null, issues: [],
    undo: [], redo: [], lintedFor: null, detailPass: 1, wrapCount: '10',
  },
  inspect: {
    file: null, fileName: '', protocol: null, sim: null, issues: [], selected: new Set(), error: '', detailPass: 1,
  },
};
const B = state.build;
const I = state.inspect;

// Saved state comes from an older version or a damaged store: keep what is valid.
function cellProblem(c) {
  return [
    [!(c.capacityAh > 0), 'Capacity must be > 0 Ah.'],
    [!(c.vMin < c.vMax), 'Min voltage must be below max voltage.'],
    [!(c.tau > 0), 'τ must be > 0 s.'],
    [!(c.r0 >= 0 && c.r1 >= 0), 'Resistances must be ≥ 0.'],
    [!(c.maxChargeC >= 0 && c.maxDischargeC >= 0), 'Max rates must be ≥ 0.'],
    [!(c.initialSoc >= 0 && c.initialSoc <= 1), 'Start SOC must be 0–100 %.'],
  ].find(([bad]) => bad)?.[1] ?? null;
}
function loadCell(raw) {
  const base = defaultCell(CHEMISTRIES[raw?.chemistry] ? raw.chemistry : 'NMC');
  const c = { ...base };
  // the old model defaults, never changed by the user: take the new ones
  const oldModel = raw?.r0 === 0.03 && raw?.r1 === 0.02 && raw?.tau === 120;
  for (const k of Object.keys(base)) {
    if (oldModel && ['r0', 'r1', 'tau'].includes(k)) continue;
    if (typeof raw?.[k] === typeof base[k]) c[k] = raw[k];
  }
  return cellProblem(c) ? base : c;
}
function loadProtocol(raw) {
  const empty = emptyProtocol();
  const p = { ...empty, ...raw };
  if (typeof p.name !== 'string' || !p.name.trim()) p.name = empty.name;
  if (typeof p.remark !== 'string') p.remark = '';
  for (const k of ['safety', 'record']) if (!p[k] || typeof p[k] !== 'object') p[k] = empty[k];
  p.steps = Array.isArray(p.steps)
    ? p.steps.filter((s) => s && typeof s === 'object' && typeof s.id === 'string' && STEP_TYPES[s.type])
    : [];
  return p;
}

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
    if (saved?.cell) state.cell = loadCell(saved.cell);
    if (saved?.options) state.options = { ...state.options, ...saved.options };
    if (saved?.formation) state.formation = { ...state.formation, ...saved.formation };
    if (saved?.compress) state.compress = true;
    if (saved?.protocol && typeof saved.protocol === 'object') {
      B.protocol = loadProtocol(saved.protocol);
      // older versions kept "starts at 0 V" on the cell; it belongs to the protocol
      if (state.cell.startEmpty && !B.protocol.start) B.protocol.start = { empty: true, soc: 0 };
      state.cell.startEmpty = false;
      return true;
    }
  } catch { /* unreadable storage: start fresh */ }
  return false;
}
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ cell: state.cell, protocol: B.protocol, options: state.options, formation: state.formation, compress: state.compress }));
  } catch { /* storage unavailable */ }
}

// ---------------- layout ----------------

const chemOptions = Object.entries(CHEMISTRIES).map(([k, c]) => `<option value="${k}">${esc(c.label)}</option>`).join('');
const viewHtml = (v) => `
  <div class="status" id="status-${v}"></div>
  <div class="selbar" id="selbar-${v}" hidden></div>
  <div class="gnotes" id="gnotes-${v}" hidden></div>
  <div class="tablewrap" id="table-${v}"></div>
  <div class="charts">
    <section class="panel">
      <div class="phead"><b>Run</b><span class="viewmode"><button data-mode="full" data-view="${v}">Full</button><button data-mode="compressed" data-view="${v}" title="Loops show their first 2 runs and long steps are shortened; cuts are marked // on the time axis">Compressed</button></span><span class="muted" id="runinfo-${v}"></span><span class="grow"></span>
        <span class="faint small">scroll to zoom · drag to pan</span><button class="link" data-fit="${v}">Fit</button></div>
      <div id="run-${v}"></div>
    </section>
    <section class="panel">
      <div class="phead" id="stephead-${v}"></div>
      <div id="detail-${v}"></div>
      <div class="pcap" id="stepcap-${v}"></div>
    </section>
  </div>`;

$('#app').innerHTML = `
  <header class="top">
    <span class="brand">CycleGen</span>
    <nav class="tabs">
      <button data-tab="build">Build</button>
      <button data-tab="inspect">Inspect</button>
    </nav>
    <div class="actions" id="actions-build">
      <select id="example" aria-label="Load example"><option value="">Load example…</option>
        ${Object.entries(EXAMPLES).filter(([k]) => k !== 'buggy').map(([k, e]) => `<option value="${k}">${esc(e.label)}</option>`).join('')}</select>
      <button class="btn" id="btn-import">Import XML</button>
      <select id="export-mode" aria-label="Export with pauses" hidden><option value="single">One file</option><option value="split">Split at pauses</option></select>
      <button class="btn primary" id="btn-export">Export XML</button>
    </div>
    <div class="actions" id="actions-inspect" hidden>
      <button class="btn" id="btn-sample">Buggy example</button>
      <button class="btn" id="btn-open">Open XML</button>
      <button class="btn primary" id="btn-to-build" disabled>Edit in Build</button>
    </div>
  </header>
  <div class="cellrow">
    <label class="fld"><span>Chemistry</span><select id="c-chemistry">${chemOptions}</select></label>
    <label class="fld"><span>Capacity</span><input class="box" id="c-capacityAh" data-cell="capacityAh"><i>Ah</i></label>
    <span class="fld"><span>Window</span><input class="box" id="c-vMin" data-cell="vMin" aria-label="Min voltage"><i>–</i><input class="box" id="c-vMax" data-cell="vMax" aria-label="Max voltage"><i>V</i></span>
    <span class="fld"><span>Safety</span><input class="box" id="s-vLower" data-safety="vLower" placeholder="off" aria-label="Safety lower"><i>/</i><input class="box" id="s-vUpper" data-safety="vUpper" placeholder="off" aria-label="Safety upper"><i>V</i><input class="box" id="s-cUpper" data-safety="cUpper" placeholder="off" aria-label="Safety max current"><i>C</i><span class="faint small" id="safety-note"></span></span>
    <span class="fld"><span>Start</span><input class="box" id="c-start" aria-label="Start SOC"><i>% SOC</i>
      <label class="check"><input type="checkbox" id="c-startEmpty"> 0 V (fresh cell)</label><span class="faint small" id="start-note"></span></span>
    <button class="link" id="btn-model">Model ▾</button>
  </div>
  <div class="cellrow more" id="morerow" hidden>
    <label class="fld"><span>Max charge</span><input class="box" id="c-maxChargeC" data-cell="maxChargeC"><i>C</i></label>
    <label class="fld"><span>Max discharge</span><input class="box" id="c-maxDischargeC" data-cell="maxDischargeC"><i>C</i></label>
    <label class="fld"><span>R₀</span><input class="box" id="c-r0" data-cell="r0" data-scale="1000"><i>mV/C</i></label>
    <label class="fld"><span>R₁</span><input class="box" id="c-r1" data-cell="r1" data-scale="1000"><i>mV/C</i></label>
    <label class="fld"><span>τ</span><input class="box" id="c-tau" data-cell="tau"><i>s</i></label>
    <span class="fld" id="record-fields"><span>Record every</span><input class="box" id="r-time" data-record="time" placeholder="off"><i>s or</i><input class="box" id="r-volt" data-record="volt" placeholder="off"><i>V</i></span>
  </div>
  <main>
    <section id="view-build"><div class="formpanel" id="formpanel" hidden></div>${viewHtml('build')}</section>
    <section id="view-inspect" hidden>
      <div class="drop" id="drop">
        <div><b>Drop a Neware step file (.xml) here</b> or <button class="link" id="btn-open2">open one</button>.</div>
        <div class="faint">Read in the browser; nothing is uploaded. Currents are converted to C with the capacity above.</div>
        <div class="bad" id="drop-error"></div>
      </div>
      <div id="inspect-body" hidden>${viewHtml('inspect')}</div>
    </section>
  </main>
  <input type="file" id="file" accept=".xml,text/xml,application/xml" hidden>
  <div class="toast" id="toast" hidden></div>`;

const charts = {};
for (const v of ['build', 'inspect']) {
  charts[v] = {
    run: new TimeChart($(`#run-${v}`), {
      fitY: 'all', vH: 150, cH: 64,
      onPick: (idx, ex) => pickStep(v, idx, ex?.pass, { scroll: false }),
    }),
    detail: new TimeChart($(`#detail-${v}`), { interactive: false, fitY: 'view', vH: 150, cH: 64 }),
  };
}

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${kind}`;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 4200);
}

// Re-render without losing the user's place: focus, caret and any half-typed value.
function preserveEdit(fn) {
  const a = document.activeElement;
  const id = a?.id;
  const st = a?.tagName === 'INPUT'
    ? { value: a.value, s: a.selectionStart, e: a.selectionEnd, dirty: a.value !== (a.dataset.orig ?? a.value) }
    : null;
  fn();
  if (!id) return;
  const n = document.getElementById(id);
  if (!n) return;
  if (document.activeElement !== n) n.focus({ preventScroll: true });
  if (st && n.tagName === 'INPUT') {
    if (st.dirty) n.value = st.value;
    try { n.setSelectionRange(st.s, st.e); } catch { /* number inputs */ }
  }
}
const rerender = () => setTimeout(() => preserveEdit(render));

// ---------------- build: edits ----------------

// Undo covers the protocol and the cell settings (capacity, window, model), since
// both change what the simulation shows.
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
    state.cell = s.cell;
    if (I.file) reinterpretInspect();
    toast('Cell settings restored.');
  }
  changed();
}
function commit(mutator) {
  pushUndo();
  mutator(B.protocol);
  changed();
}
function changed() {
  const ids = new Set(B.protocol.steps.map((s) => s.id));
  B.selected = new Set([...B.selected].filter((id) => ids.has(id)));
  save();
  rerender();
  simulateBuild();
}
// Replace in place (commit mutates B.protocol), dropping keys the new one lacks.
function replaceWith(target, source) {
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, source);
}
const isRange = (idx) => idx.length > 0 && idx[idx.length - 1] - idx[0] + 1 === idx.length;
const selectedIndices = () => B.protocol.steps.map((s, i) => (B.selected.has(s.id) ? i : -1)).filter((i) => i >= 0);

function selectIds(ids, anchor = ids[ids.length - 1] ?? null) {
  B.selected = new Set(ids);
  B.anchor = anchor;
  B.detailPass = 1;
}

const actions = {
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
      if (old.keep) fresh.keep = { ...old.keep, limit: undefined };
      p.steps[i] = fresh;
    });
  },
  deleteSelection() {
    if (!B.selected.size) return;
    const idx = selectedIndices();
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

// Parse an edited table field; returns { ok, value } (value undefined = clear).
function parseField(key, text) {
  const t = text.trim();
  if (t === '') return { ok: true, value: undefined };
  if (key === 'rate' || key === 'stopRate') {
    const v = parseRate(t, state.cell.capacityAh);
    return Number.isFinite(v) && v > 0 ? { ok: true, value: v } : { ok: false, msg: 'Current: use 0.5, C/3, 1.5A or 150mA.' };
  }
  if (key === 'volt') {
    const v = toNum(t.replace(/\s*v$/i, ''));
    return Number.isFinite(v) && v > 0 ? { ok: true, value: v } : { ok: false, msg: 'Voltage: a number in V, e.g. 4.2.' };
  }
  if (key === 'time') {
    const v = parseDuration(t);
    return Number.isFinite(v) && v > 0 ? { ok: true, value: v } : { ok: false, msg: 'Time: e.g. 90s, 30m, 1h30m, 2d.' };
  }
  if (key === 'cap') {
    const v = toNum(t.replace(/\s*%$/, ''));
    return Number.isFinite(v) && v > 0 ? { ok: true, value: v / 100 } : { ok: false, msg: 'Capacity: percent of nominal, e.g. 10.' };
  }
  if (key === 'label') return { ok: true, value: t.slice(0, 40) };
  if (key === 'count') {
    const v = toNum(t);
    return Number.isInteger(v) && v >= 1 ? { ok: true, value: v } : { ok: false, msg: 'Repeat count: a whole number ≥ 1.' };
  }
  return { ok: false, msg: 'Unknown field.' };
}

function commitInput(input) {
  const { id, key } = input.dataset;
  if (input.value === input.dataset.orig) return;
  const r = parseField(key, input.value);
  if (!r.ok) {
    toast(r.msg, 'error');
    input.value = input.dataset.orig;
    return;
  }
  input.dataset.orig = input.value; // so a re-render doesn't treat it as still being typed
  actions.updateStep(id, { [key]: r.value });
}

// ---------------- cell / safety ----------------

function updateCell(patch) {
  const next = { ...state.cell, ...patch };
  const bad = cellProblem(next);
  if (bad) { toast(bad, 'error'); rerender(); return; }
  if (JSON.stringify(next) === JSON.stringify(state.cell)) { rerender(); return; }
  pushUndo();
  state.cell = next;
  save();
  simulateBuild();
  if (I.file) reinterpretInspect();
  rerender();
}

// ---------------- simulation ----------------

const runBuild = createRunner();
const runInspect = createRunner();
let simTimer = null;
let simGen = 0;
const snapshotKey = (p, c, o) => JSON.stringify([p, c, o]);

function simulateBuild() {
  clearTimeout(simTimer);
  simTimer = setTimeout(async () => {
    const gen = ++simGen; // a newer request (even an empty one) supersedes this one
    const protocol = cloneProtocol(B.protocol);
    const cell = simCell('build');
    const options = { ...state.options };
    let sim = null;
    let issues;
    if (protocol.steps.length) {
      try {
        sim = await runBuild(protocol, cell, options);
        if (gen !== simGen) return;
        issues = lint(protocol, cell, sim);
      } catch (err) {
        if (gen !== simGen) return;
        issues = [{ severity: 'error', code: 'sim-failed', message: `Simulation failed: ${err.message}` }];
      }
    } else issues = lint(protocol, cell, null);
    B.sim = sim;
    B.issues = issues;
    B.lintedFor = snapshotKey(protocol, cell, options);
    preserveEdit(render);
  }, 60);
}

let inspectGen = 0;
function reinterpretInspect() {
  const start = I.protocol?.start;
  I.protocol = fileToProtocol(I.file, state.cell.capacityAh, I.fileName.replace(/\.xml$/i, ''));
  I.protocol.start = start ?? inferStart(I.protocol, state.cell.initialSoc);
  const ids = new Set(I.protocol.steps.map((s) => s.id));
  I.selected = new Set([...I.selected].filter((id) => ids.has(id)));
  simulateInspect();
}
async function simulateInspect() {
  const gen = ++inspectGen;
  I.sim = null;
  I.issues = [];
  rerender();
  try {
    const cell = simCell('inspect');
    const sim = await runInspect(cloneProtocol(I.protocol), cell, { ...state.options });
    if (gen !== inspectGen) return;
    I.sim = sim;
    // how a name would be written on export doesn't matter for a file being read
    I.issues = lint(I.protocol, cell, sim).filter((x) => x.code !== 'non-ascii');
  } catch (err) {
    if (gen !== inspectGen) return;
    I.issues = [{ severity: 'error', code: 'sim-failed', message: `Simulation failed: ${err.message}` }];
  }
  preserveEdit(render);
}

function openFileText(text, name) {
  try {
    const file = readNeware(text);
    I.file = file;
    I.fileName = name;
    I.error = '';
    I.selected = new Set();
    I.detailPass = 1;
    I.protocol = fileToProtocol(file, state.cell.capacityAh, name.replace(/\.xml$/i, ''));
    I.protocol.start = inferStart(I.protocol, state.cell.initialSoc);
    I.startGuessed = true;
    // Pre-select the first step with an error so the zoom shows something useful.
    simulateInspect().then(() => {
      const first = I.issues.find((x) => x.severity === 'error' && x.stepIndex != null) ?? I.issues.find((x) => x.stepIndex != null);
      if (first && !I.selected.size) pickIssue('inspect', first);
    });
  } catch (err) {
    I.error = `${name}: ${err.message}`;
    rerender();
  }
}

// ---------------- start state ----------------

// Where the simulated cell starts belongs to the protocol (or opened file), not
// to the cell: a formation starts at 0 V, its part 2 starts charged.
const startOf = (v) => viewState(v).protocol?.start ?? { empty: false, soc: state.cell.initialSoc };
function simCell(v) {
  const st = startOf(v);
  return { ...state.cell, startEmpty: !!st.empty, initialSoc: Number.isFinite(st.soc) ? st.soc : state.cell.initialSoc };
}
function setStart(patch) {
  const v = state.tab;
  const next = { ...startOf(v), ...patch };
  if (v === 'build') { commit((p) => { p.start = next; }); return; }
  if (!I.protocol) return;
  I.protocol.start = next;
  I.startGuessed = false;
  simulateInspect();
}
// SOC for display; below 0 % only happens for a fresh cell on its way up from 0 V.
function socText(soc) {
  if (soc <= FRESH_SOC + 5e-4) return '0 V';
  return `${Math.max(0, Math.round(soc * 100))} %`;
}

// ---------------- render ----------------

function viewState(v) { return v === 'build' ? B : I; }

function countText(issues, extra = 0) {
  const c = { error: 0, warn: extra, info: 0 };
  for (const x of issues) c[x.severity] += 1;
  if (!c.error && !c.warn && !c.info) return '<span class="ok">no issues</span>';
  const part = (n, sev, word) => (n ? `<span class="cnt">${glyph(sev)}${n} ${word}${n === 1 ? '' : 's'}</span>` : '');
  return part(c.error, 'error', 'error') + part(c.warn, 'warn', 'warning') + part(c.info, 'info', 'note');
}

function renderCellRow() {
  const c = state.cell;
  const editable = state.tab === 'build';
  const p = editable ? B.protocol : I.protocol;
  const set = (id, val) => { const n = $(id); if (n && document.activeElement !== n) { n.value = val; n.dataset.orig = val; } };
  $('#c-chemistry').value = c.chemistry;
  set('#c-capacityAh', +c.capacityAh.toFixed(4));
  set('#c-vMin', c.vMin.toFixed(2));
  set('#c-vMax', c.vMax.toFixed(2));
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
  const perStep = p?.steps.some((s) => s.safety);
  const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '');
  set('#s-vLower', fmt(sf.vLower, 2));
  set('#s-vUpper', fmt(sf.vUpper, 2));
  set('#s-cUpper', Number.isFinite(sf.cUpper) ? String(+sf.cUpper.toFixed(3)) : '');
  for (const id of ['#s-vLower', '#s-vUpper', '#s-cUpper']) $(id).disabled = !editable;
  $('#safety-note').textContent = !editable && p ? (perStep ? 'from file, per step' : 'from file') : '';
  const flagged = new Set((viewState(state.tab).issues ?? []).filter((x) => x.code === 'safety-at-target' && x.stepIndex == null).map(() => 1));
  $('#s-vUpper').classList.toggle('bad-box', flagged.size > 0);
  $('#morerow').hidden = !state.showModel;
  $('#btn-model').textContent = state.showModel ? 'Model ▴' : 'Model ▾';
  $('#record-fields').hidden = !editable;
  set('#r-time', Number.isFinite(B.protocol.record?.time) ? String(B.protocol.record.time) : '');
  set('#r-volt', Number.isFinite(B.protocol.record?.volt) ? String(B.protocol.record.volt) : '');
}

function socRangeText(sum) {
  const [lo, hi] = sum.socRange;
  const from = lo <= FRESH_SOC + 5e-4 ? 'from 0 V' : `SOC ${socText(lo)}`;
  return `${from} – ${socText(hi)}`;
}

function renderView(v) {
  const S = viewState(v);
  const p = S.protocol;
  if (!p) return;
  const sum = summarize(S.sim);
  const editable = v === 'build';
  const fileWarn = v === 'inspect' ? (I.file?.warnings ?? []).map((w) => ({ severity: 'warn', code: 'file', message: w })) : [];

  // status line
  const lead = editable
    ? `<input class="name" id="proto-name" value="${esc(p.name)}" data-orig="${esc(p.name)}" aria-label="Protocol name" spellcheck="false" style="width:${Math.min(40, Math.max(8, p.name.length + 2))}ch">
       <input class="remark" id="proto-remark" value="${esc(p.remark ?? '')}" data-orig="${esc(p.remark ?? '')}" placeholder="remark (written to the file)" aria-label="Remark" spellcheck="false">`
    : `<b class="mono">${esc(I.fileName)}</b><span class="sep">·</span><span class="muted filemeta" title="${esc(I.file.meta.remark ?? '')}">Neware v${esc(I.file.meta.version)}${I.file.meta.remark ? ` · “${esc(I.file.meta.remark)}”` : ''}</span>`;
  // after an edit the last result is for the previous protocol until the new one arrives
  const stale = editable && S.sim && B.lintedFor !== snapshotKey(p, simCell('build'), state.options);
  const sumHtml = sum && !stale
    ? `<span class="muted"${S.sim.stopped === 'budget' ? ' title="Too long to simulate completely: this is how far the simulation got."' : ''}>${S.sim.stopped === 'budget' ? '≥ ' : ''}${fmtDuration(sum.duration)}</span><span class="sep">·</span><span class="muted">${socRangeText(sum)}</span><span class="sep">·</span>`
    : (p.steps.length ? `<span class="muted">${S.issues.some((x) => x.code === 'sim-failed') ? 'simulation failed' : 'simulating…'}</span><span class="sep">·</span>` : '');
  $(`#status-${v}`).innerHTML = `${lead}<span class="sep">·</span><span class="muted">${p.steps.length} step${p.steps.length === 1 ? '' : 's'}</span><span class="sep">·</span>${sumHtml}${countText(S.issues, fileWarn.length)}
    <span class="grow"></span>
    <label class="check"><input type="checkbox" id="opt-safety-${v}"${state.options.ignoreSafety ? ' checked' : ''}> Run past safety trips</label>
    ${editable ? `<button class="link" id="btn-undo"${B.undo.length ? '' : ' disabled'}>Undo</button><button class="link" id="btn-redo"${B.redo.length ? '' : ' disabled'}>Redo</button>` : ''}`;

  // multi-selection bar (build)
  const selbar = $(`#selbar-${v}`);
  const idx = p.steps.map((s, i) => (S.selected.has(s.id) ? i : -1)).filter((i) => i >= 0);
  if (editable && idx.length > 1) {
    selbar.hidden = false;
    const range = isRange(idx);
    selbar.innerHTML = `${range ? `Steps ${idx[0] + 1}–${idx[idx.length - 1] + 1} selected` : `Steps ${idx.map((i) => i + 1).join(', ')} selected`}
      <span class="sep">·</span> Repeat × <input class="box" id="wrap-count" value="${esc(B.wrapCount)}" data-orig="${esc(B.wrapCount)}" aria-label="Repeat count"${range ? '' : ' disabled'}> <button class="btn" id="btn-wrap"${range ? '' : ' disabled title="A loop repeats a continuous block: select a range with Shift"'}>Wrap in loop</button>
      <span class="sep">·</span><button class="link" data-bulk="dup">Duplicate</button><button class="link" data-bulk="del">Delete</button>`;
  } else selbar.hidden = true;

  renderGlobalNotes($(`#gnotes-${v}`), S.issues, fileWarn);
  renderTable($(`#table-${v}`), {
    protocol: p, sim: S.sim, issues: S.issues, selected: S.selected, cell: state.cell, editable, file: editable ? null : I.file,
  });

  // charts
  const selIdx = idx;
  const runChart = charts[v].run;
  // Compressed: each loop shows its first 2 runs (cached per simulation).
  if (S.sim && S.compressedFor !== S.sim) { S.compressed = compressSim(S.sim, p.steps, 2); S.compressedFor = S.sim; }
  const z = state.compress && S.compressed ? S.compressed : null;
  const issues = z ? S.issues.map((x) => (Number.isFinite(x.t) ? { ...x, t: z.mapT(x.t) ?? NaN } : x)) : S.issues;
  if (runChart.data?.sim && (runChart.data.sim === S.compressed) !== !!z) runChart.fitted = true; // mode switched: refit
  document.querySelectorAll(`[data-mode][data-view="${v}"]`).forEach((b) => {
    b.classList.toggle('on', (b.dataset.mode === 'compressed') === !!z);
    b.disabled = b.dataset.mode === 'compressed' && !S.compressed;
  });
  runChart.set({
    sim: z ?? S.sim, steps: p.steps, cell: state.cell, safety: p.safety, issues, selected: selIdx,
    empty: !p.steps.length ? 'Add a step to see the protocol on a time axis.'
      : S.sim ? 'The run stops at t = 0 — see the notes above.' : 'Simulating…',
  });
  renderRunInfo(v);
  renderDetail(v, selIdx);
}

function renderRunInfo(v) {
  const S = viewState(v);
  const ch = charts[v].run;
  const dur = S.sim?.duration;
  const el = $(`#runinfo-${v}`);
  if (!dur || !ch.view) { el.textContent = ''; return; }
  const [a, b] = ch.view;
  const z = ch.data?.sim?.tReal ? ch.data.sim : null;
  if (z) {
    const skipped = z.breaks.reduce((n, x) => n + x.runs, 0);
    const long = z.breaks.some((x) => x.kind === 'time');
    const cut = `loops show 2 runs${skipped ? ` (${skipped} cut)` : ''}${long ? ' · long steps shortened' : ''}`;
    el.textContent = a <= 0 && b >= z.duration ? `${cut} · real time ${fmtDuration(z.realDuration)}`
      : `${fmtDuration(z.realT(a), { parts: 3 })} – ${fmtDuration(z.realT(b), { parts: 3 })} of ${fmtDuration(z.realDuration)} · ${cut}`;
    return;
  }
  el.textContent = a <= 0 && b >= dur ? `whole run · ${fmtDuration(dur)}` : `${fmtDuration(a, { parts: 3 })} – ${fmtDuration(b, { parts: 3 })} of ${fmtDuration(dur)}`;
}

function renderDetail(v, selIdx) {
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
    head.innerHTML = label;
    cap.textContent = '';
    ch.set({ sim: null, steps: p.steps, cell: state.cell, safety: p.safety, issues: [], selected: [], empty: msg });
    return;
  }
  S.detailPass = Math.min(Math.max(1, S.detailPass), runs.length);
  const ex = runs[S.detailPass - 1];
  const nav = runs.length > 1
    ? `<span class="pager"><button class="link" data-pass="-1" data-view="${v}"${S.detailPass > 1 ? '' : ' disabled'}>‹</button> run ${S.detailPass} of ${runs.length} <button class="link" data-pass="1" data-view="${v}"${S.detailPass < runs.length ? '' : ' disabled'}>›</button></span>`
    : '<span class="muted">run 1 of 1</span>';
  head.innerHTML = `${label}<span class="grow"></span>${nav}`;
  const d = ex.t1 - ex.t0;
  const pad = Math.max(d * 0.08, 30);
  ch.set({
    sim: S.sim, steps: p.steps, cell: state.cell, safety: p.safety, issues: S.issues, selected: [i],
    view: [Math.max(0, ex.t0 - pad), Math.min(S.sim.duration, ex.t1 + pad)], focusStep: i,
  });
  const ah = Math.abs(ex.socEnd - ex.socStart) * state.cell.capacityAh;
  cap.innerHTML = `<b>${fmtDuration(d, { precise: true })}</b> · ended by <b class="${ex.reason.startsWith('safety') || ex.reason === 'runaway' ? 'bad' : ''}">${esc(reasonText(ex.reason))}</b> at ${ex.vEnd.toFixed(3)} V
    · SOC ${socText(ex.socStart)} → ${socText(ex.socEnd)} · ${ah.toFixed(3)} Ah · starts at ${fmtDuration(ex.t0)}`;
}

// ---------------- formation template ----------------

const FP_FIELDS = [
  ['wettingH', 'num'], ['zeroRate', 'rate'], ['zeroVolt', 'num'], ['preRate', 'rate'], ['prePct', 'num'], ['formRate', 'rate'], ['formStop', 'rate'],
  ['agingD', 'num'], ['agingSocPct', 'num'], ['degasH', 'num'], ['checkCycles', 'int'], ['checkRate', 'rate'], ['storeSocPct', 'num'],
];

function renderFormPanel() {
  const el = $('#formpanel');
  el.hidden = !(state.showFormation && state.tab === 'build');
  // Build the form once per opening (and on a voltage-window change); never wipe what is being typed.
  const key = `${state.cell.vMin}|${state.cell.vMax}`;
  if (el.hidden) { el.dataset.built = ''; return; }
  if (el.dataset.built === key) return;
  el.dataset.built = key;
  const f = state.formation;
  const box = (k, w = 52) => {
    const kind = FP_FIELDS.find(([key]) => key === k)[1];
    const raw = k === 'zeroVolt' && f[k] == null ? precharge0VTarget(state.cell) : f[k];
    const val = kind === 'rate' ? fmtRate(raw) : String(raw);
    return `<input class="box" id="fp-${k}" value="${esc(val)}" style="width:${w}px">`;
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
}

function readFormPanel() {
  const out = { degas: $('#fp-degas').checked, zeroV: $('#fp-zeroV').checked };
  for (const [k, kind] of FP_FIELDS) {
    const t = $(`#fp-${k}`).value.trim();
    const v = kind === 'rate' ? parseRate(t, state.cell.capacityAh) : toNum(t);
    const bad = kind === 'rate' ? !(v > 0) : kind === 'int' ? !(Number.isInteger(v) && v >= 0) : !(Number.isFinite(v) && v >= 0);
    const pct = /Pct$/.test(k) && v > 100;
    if (t === '' || bad || pct) { $(`#fp-${k}`).focus(); return { error: `Check “${$(`#fp-${k}`).closest('.fp-grid > span')?.previousElementSibling?.textContent ?? k}”.` }; }
    out[k] = v;
  }
  if (out.zeroV && !(out.zeroVolt > 0 && out.zeroVolt < state.cell.vMax)) {
    $('#fp-zeroVolt').focus();
    return { error: `Precharge voltage must be between 0 and ${state.cell.vMax} V.` };
  }
  // Keep "auto" (30 % into the window) so it follows a later chemistry change.
  if (Math.abs(out.zeroVolt - precharge0VTarget(state.cell)) < 1e-9) out.zeroVolt = null;
  return { options: out };
}

function render() {
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  $('#view-build').hidden = state.tab !== 'build';
  $('#view-inspect').hidden = state.tab !== 'inspect';
  $('#actions-build').hidden = state.tab !== 'build';
  $('#actions-inspect').hidden = state.tab !== 'inspect';
  $('#btn-to-build').disabled = !I.file;
  renderCellRow();
  renderFormPanel();
  const hasPause = B.protocol.steps.some((x) => x.type === 'Pause');
  $('#export-mode').hidden = !hasPause || state.tab !== 'build';
  $('#export-mode').value = B.protocol.exportMode === 'split' ? 'split' : 'single';
  if (state.tab === 'build') renderView('build');
  else {
    $('#drop').classList.toggle('small', !!I.file);
    $('#drop-error').textContent = I.error;
    $('#inspect-body').hidden = !I.file;
    if (I.file) renderView('inspect');
  }
}

// ---------------- selection from charts and notes ----------------

function pickStep(v, idx, pass = null, { scroll = true } = {}) {
  const S = viewState(v);
  const step = S.protocol?.steps[idx];
  if (!step) return;
  S.selected = new Set([step.id]);
  if (v === 'build') B.anchor = step.id;
  S.detailPass = pass ?? 1;
  preserveEdit(render);
  // not from a chart click: scrolling the table row into view would move the chart under the pointer
  if (scroll) document.querySelector(`#table-${v} tr[data-id="${step.id}"]`)?.scrollIntoView({ block: 'nearest' });
}

function pickIssue(v, iss) {
  const S = viewState(v);
  if (iss.stepIndex == null) return;
  let pass = 1;
  if (Number.isFinite(iss.t) && S.sim) {
    const runs = S.sim.execs.filter((e) => e.stepIndex === iss.stepIndex);
    const k = runs.findIndex((e) => iss.t >= e.t0 - 1e-6 && iss.t <= e.t1 + 1e-6);
    if (k >= 0) pass = k + 1;
    const ex = runs[pass - 1];
    if (ex) {
      let t0 = ex.t0;
      let t1 = ex.t1;
      if (state.compress && S.compressed) {
        // in the compressed view, zoom to where that run is drawn; if it was cut out, show the full run
        const a = S.compressed.mapT(t0);
        const b = S.compressed.mapT(t1);
        if (a == null || b == null) { state.compress = false; save(); render(); } else { t0 = a; t1 = b; }
      }
      const span = Math.max(t1 - t0, 600);
      charts[v].run.zoomTo(t0 - span * 0.6, t1 + span * 0.6);
    }
  }
  pickStep(v, iss.stepIndex, pass);
}

// ---------------- files ----------------

function readFile(file, then) {
  const reader = new FileReader();
  reader.onload = () => {
    // BTS writes GB2312; other tools (and this one, before it wrote ASCII only) write UTF-8
    // under the same declaration. Valid UTF-8 is almost never GB2312 text, so try it first.
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(reader.result); } catch {
      try { text = new TextDecoder('gb18030').decode(reader.result); } catch { text = new TextDecoder().decode(reader.result); }
    }
    then(text, file.name);
  };
  reader.readAsArrayBuffer(file);
}
function download(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/xml' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------- events ----------------

function setTab(tab) {
  state.tab = tab;
  render();
}
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

// cell row
$('#c-chemistry').addEventListener('change', (e) => {
  const c = CHEMISTRIES[e.target.value];
  updateCell({ chemistry: e.target.value, vMax: c.vMax, vMin: c.vMin });
});
document.querySelectorAll('[data-cell]').forEach((inp) => inp.addEventListener('change', () => {
  const v = toNum(inp.value) / Number(inp.dataset.scale || 1);
  if (inp.value.trim() === '' || !Number.isFinite(v)) { toast('Enter a number.', 'error'); rerender(); return; }
  updateCell({ [inp.dataset.cell]: v });
}));
document.querySelectorAll('[data-safety]').forEach((inp) => inp.addEventListener('change', () => {
  const t = inp.value.trim();
  const v = toNum(t);
  if (t !== '' && !Number.isFinite(v)) { toast('Enter a number, or leave empty for off.', 'error'); rerender(); return; }
  commit((p) => { p.safety = { ...p.safety, [inp.dataset.safety]: t === '' ? null : v }; });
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

// both views: delegated handlers
for (const v of ['build', 'inspect']) {
  const root = v === 'build' ? $('#view-build') : $('#inspect-body');
  root.addEventListener('click', (e) => {
    const t = e.target;
    const mode = t.closest('[data-mode]');
    if (mode) { state.compress = mode.dataset.mode === 'compressed'; save(); render(); return; }
    if (t.closest('[data-fit]')) { charts[v].run.fit(); renderRunInfo(v); return; }
    const pass = t.closest('[data-pass]');
    if (pass) { viewState(v).detailPass += Number(pass.dataset.pass); renderDetail(v, selIdxOf(v)); return; }
    const note = t.closest('[data-issue]');
    if (note) { pickIssue(v, viewState(v).issues[Number(note.dataset.issue)]); return; }
    if (v === 'build') {
      const add = t.closest('[data-add]');
      if (add) { actions.insertAfterSelection(add.dataset.add); return; }
      const act = t.closest('[data-act]');
      if (act) {
        const id = act.closest('tr[data-id]').dataset.id;
        if (act.dataset.act === 'up') actions.move(id, -1);
        if (act.dataset.act === 'down') actions.move(id, 1);
        if (act.dataset.act === 'dup') { selectIds([id]); actions.duplicateSelection(); }
        if (act.dataset.act === 'del') { selectIds([id]); actions.deleteSelection(); }
        return;
      }
      if (t.closest('#btn-wrap')) {
        const n = toNum($('#wrap-count').value);
        if (!(Number.isInteger(n) && n >= 1)) { toast('Repeat count: a whole number ≥ 1.', 'error'); return; }
        actions.wrapLoop(n);
        return;
      }
      const bulk = t.closest('[data-bulk]');
      if (bulk) { if (bulk.dataset.bulk === 'dup') actions.duplicateSelection(); else actions.deleteSelection(); return; }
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
  root.addEventListener('focusin', (e) => {
    if (v !== 'build') return;
    const row = e.target.closest('tr[data-id]');
    if (row && e.target.matches('input, select') && !(B.selected.size === 1 && B.selected.has(row.dataset.id))) {
      selectIds([row.dataset.id]);
      // Deferred: the click or Tab that focused the field still has to place the caret
      // (or select all); re-rendering now would replace the field under it.
      rerender();
    }
  });
}
const selIdxOf = (v) => {
  const S = viewState(v);
  return S.protocol ? S.protocol.steps.map((s, i) => (S.selected.has(s.id) ? i : -1)).filter((i) => i >= 0) : [];
};

// spreadsheet keys inside table inputs
$('#view-build').addEventListener('keydown', (e) => {
  const t = e.target;
  if ((t.id === 'proto-name' || t.id === 'proto-remark') && e.key === 'Enter') { t.blur(); return; }
  if (t.id === 'wrap-count' && e.key === 'Enter') { e.preventDefault(); $('#btn-wrap').click(); return; }
  if (!t.matches('input.ci')) return;
  const same = () => [...document.querySelectorAll(`#table-build input.ci[data-key="${t.dataset.key}"]`)];
  const go = (d) => {
    const list = same();
    const n = list[list.indexOf(t) + d];
    if (n) { e.preventDefault(); n.focus(); n.select(); }
  };
  if (e.key === 'Enter') { e.preventDefault(); commitInput(t); go(1); if (document.activeElement === t) t.blur(); }
  else if (e.key === 'ArrowDown') go(1);
  else if (e.key === 'ArrowUp') go(-1);
  else if (e.key === 'Escape') { t.value = t.dataset.orig; t.blur(); }
});

// global shortcuts (build, not while typing)
document.addEventListener('keydown', (e) => {
  if (state.tab !== 'build') return;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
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

// top bar
$('#example').addEventListener('change', (e) => {
  const key = e.target.value;
  const ex = EXAMPLES[key];
  e.target.value = '';
  if (!ex) return;
  if (key === 'formation') { state.showFormation = true; render(); $('#fp-wettingH')?.focus(); return; }
  const p = ex.build(state.cell);
  commit((cur) => replaceWith(cur, p));
  selectIds([]);
  charts.build.run.fitted = true;
});
let importTarget = 'build';
$('#btn-import').addEventListener('click', () => { importTarget = 'build'; $('#file').click(); });
for (const id of ['#btn-open', '#btn-open2']) $(id).addEventListener('click', () => { importTarget = 'inspect'; $('#file').click(); });
$('#file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  readFile(f, (text, name) => {
    if (importTarget === 'inspect') { openFileText(text, name); return; }
    try {
      const file = readNeware(text);
      const p = fileToProtocol(file, state.cell.capacityAh, name.replace(/\.xml$/i, ''));
      p.start = inferStart(p, state.cell.initialSoc);
      commit((cur) => replaceWith(cur, p));
      selectIds([]);
      charts.build.run.fitted = true;
      const msg = `Imported ${p.steps.length} steps; currents converted at ${state.cell.capacityAh} Ah; starts at ${p.start.empty ? '0 V' : `${Math.round(p.start.soc * 100)} % SOC`} (change under Start).`;
      if (file.warnings.length) toast(`${msg} ${file.warnings.join(' ')}`, 'error'); else toast(msg);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
});
$('#export-mode').addEventListener('change', (e) => commit((p) => { p.exportMode = e.target.value; }));
$('#btn-export').addEventListener('click', () => {
  const p = B.protocol;
  if (!p.steps.length) { toast('Nothing to export yet.', 'error'); return; }
  // The last background result may predate the latest edit: check what is being exported.
  const cell = simCell('build');
  const fresh = B.lintedFor === snapshotKey(p, cell, state.options);
  const issues = fresh ? B.issues : lint(p, cell, simulate(cloneProtocol(p), cell, state.options));
  const errors = issues.filter((x) => x.severity === 'error').length;
  if (errors && !window.confirm(`This protocol has ${errors} error${errors > 1 ? 's' : ''}. Export anyway?`)) return;
  // Off-tester pauses (degassing) split the protocol into one file per part.
  const files = exportFiles(p, state.cell);
  files.forEach((f, k) => setTimeout(() => download(f.xml, f.name), k * 400));
  const labelNote = p.steps.some((x) => x.label) ? ' Step labels are not part of the Neware file.' : '';
  const stops = p.steps.map((x, i) => (x.type === 'Pause' && i < p.steps.length - 1 ? i + 1 : 0)).filter(Boolean);
  const stopNote = stops.length ? ` It stops at step${stops.length > 1 ? 's' : ''} ${stops.length > 1 ? `${stops.slice(0, -1).join(', ')} and ${stops[stops.length - 1]}` : stops[0]}; restart it each time from the step after.` : '';
  toast((files.length > 1
    ? `Exported ${files.length} files: ${files.map((f) => f.name).join(', ')} — run them in order.`
    : `Exported ${files[0].name} — currents written in A at ${state.cell.capacityAh} Ah.${stopNote}`) + labelNote);
});
$('#view-build').addEventListener('input', (e) => {
  if (e.target.id === 'wrap-count') { B.wrapCount = e.target.value; e.target.dataset.orig = e.target.value; }
});
$('#formpanel').addEventListener('click', (e) => {
  if (e.target.closest('#fp-cancel')) { state.showFormation = false; render(); return; }
  if (!e.target.closest('#fp-create')) return;
  const r = readFormPanel();
  if (r.error) { toast(r.error, 'error'); return; }
  state.formation = r.options;
  state.showFormation = false;
  const p = EXAMPLES.formation.build(state.cell, r.options);
  commit((cur) => replaceWith(cur, p));
  selectIds([]);
  charts.build.run.fitted = true;
});
$('#formpanel').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('input.box')) $('#fp-create').click();
  if (e.key === 'Escape') { state.showFormation = false; render(); }
});

$('#btn-sample').addEventListener('click', () => openFileText(writeNeware(EXAMPLES.buggy.build(state.cell), state.cell), 'buggy_example.xml'));
$('#btn-to-build').addEventListener('click', () => {
  if (!I.protocol) return;
  const p = cloneProtocol(I.protocol);
  commit((cur) => replaceWith(cur, p));
  selectIds([]);
  charts.build.run.fitted = true;
  setTab('build');
});

// drag a file anywhere on the inspect view
const insp = $('#view-inspect');
insp.addEventListener('dragover', (e) => { e.preventDefault(); $('#drop').classList.add('over'); });
insp.addEventListener('dragleave', (e) => { if (!insp.contains(e.relatedTarget)) $('#drop').classList.remove('over'); });
insp.addEventListener('drop', (e) => {
  e.preventDefault();
  $('#drop').classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (f) readFile(f, openFileText);
});

// keep the run-info line in sync with zoom/pan
for (const v of ['build', 'inspect']) {
  charts[v].run.opts.onView = () => renderRunInfo(v);
}

// ---------------- boot ----------------

if (!load()) B.protocol = EXAMPLES.formation.build(state.cell);
render();
simulateBuild();
