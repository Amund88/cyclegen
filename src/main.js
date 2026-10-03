import './style.css';
import { defaultCell, CHEMISTRIES } from './core/cell.js';
import {
  emptyProtocol, defaultStep, makeStep, indexOfId, cloneProtocol, duplicateSteps, STEP_FIELDS,
} from './core/protocol.js';
import { lint, summarize } from './core/lint.js';
import { simulate } from './core/simulate.js';
import { EXAMPLES } from './core/examples.js';
import { writeNeware, readNeware, fileToProtocol } from './neware/format.js';
import { createRunner } from './runner.js';
import { TimeChart } from './ui/chart.js';
import { renderPalette, renderStrip, renderInspector, renderInsertMenu } from './ui/builder.js';
import { renderSide, renderIssues, summaryChips, renderStepTable } from './ui/panels.js';
import { escapeHtml } from './core/format.js';

const STORE_KEY = 'cyclegen.v2';

// ---------------- state ----------------

const state = {
  tab: 'build',
  cell: defaultCell('NMC'),
  options: { ignoreSafety: false },
  build: {
    protocol: emptyProtocol(),
    selected: new Set(),
    anchor: null,
    sim: null,
    issues: [],
    undo: [],
    redo: [],
  },
  inspect: {
    file: null,
    fileName: '',
    protocol: null,
    sim: null,
    issues: [],
    selectedIndex: null,
    error: '',
  },
};

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
    if (saved?.cell) state.cell = { ...defaultCell(saved.cell.chemistry), ...saved.cell };
    if (saved?.protocol) state.build.protocol = { ...emptyProtocol(), ...saved.protocol };
    if (saved?.options) state.options = { ...state.options, ...saved.options };
    return !!saved?.protocol;
  } catch {
    return false;
  }
}

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ cell: state.cell, protocol: state.build.protocol, options: state.options }));
  } catch { /* storage unavailable: fine */ }
}

// ---------------- layout ----------------

const app = document.querySelector('#app');
app.innerHTML = `
  <header class="topbar">
    <div class="brand"><span class="brand-mark">⚡</span> CycleGen <span class="brand-sub">Neware protocol builder &amp; checker</span></div>
    <nav class="tabs" role="tablist">
      <button role="tab" data-tab="build">Build</button>
      <button role="tab" data-tab="inspect">Inspect a file</button>
    </nav>
    <div class="top-stats" id="top-stats"></div>
  </header>
  <div class="layout">
    <aside class="side" id="side"></aside>
    <main class="main">
      <section class="view" id="view-build">
        <div class="toolbar">
          <input id="proto-name" class="name-input" aria-label="Protocol name">
          <div class="spacer"></div>
          <select id="example-select" aria-label="Load example">
            <option value="">Start from example…</option>
            ${Object.entries(EXAMPLES).map(([k, e]) => `<option value="${k}">${escapeHtml(e.label)}</option>`).join('')}
          </select>
          <button class="btn" id="btn-import">Import XML</button>
          <button class="btn" id="btn-undo" title="Undo (Ctrl+Z)">↶</button>
          <button class="btn" id="btn-redo" title="Redo (Ctrl+Shift+Z)">↷</button>
          <button class="btn" id="btn-clear">Clear</button>
          <button class="btn btn-primary" id="btn-export">Export Neware XML</button>
        </div>
        <div class="card-panel"><div id="chart-build"></div></div>
        <div class="card-panel strip-panel">
          <div class="palette" id="palette"></div>
          <div class="strip" id="strip" tabindex="0" aria-label="Protocol steps"></div>
        </div>
        <div class="lower">
          <div class="card-panel" id="inspector"></div>
          <div class="card-panel" id="issues-build"></div>
        </div>
      </section>
      <section class="view" id="view-inspect" hidden>
        <div class="toolbar">
          <button class="btn btn-primary" id="btn-open">Open Neware XML…</button>
          <button class="btn" id="btn-inspect-example">Try a buggy example</button>
          <div class="file-meta" id="file-meta"></div>
          <div class="spacer"></div>
          <button class="btn" id="btn-to-build" disabled>Edit in builder →</button>
        </div>
        <div class="dropzone" id="dropzone">
          <div class="dz-inner">
            <div class="dz-title">Drop a Neware step file (.xml) here</div>
            <div class="muted">It is read in your browser; nothing is uploaded. Currents are shown as C-rates using the cell capacity on the left.</div>
            <div class="dz-error" id="dz-error"></div>
          </div>
        </div>
        <div id="inspect-body" hidden>
          <div class="card-panel"><div id="chart-inspect"></div></div>
          <div class="lower">
            <div class="card-panel" id="issues-inspect"></div>
            <div class="card-panel table-panel" id="step-table"></div>
          </div>
        </div>
      </section>
    </main>
  </div>
  <div class="menu" id="insert-menu" hidden></div>
  <input type="file" id="file-input" accept=".xml,text/xml,application/xml" hidden>
  <div class="toast" id="toast" hidden></div>`;

const $ = (sel) => document.querySelector(sel);
const runBuild = createRunner();
const runInspect = createRunner();

const buildChart = new TimeChart($('#chart-build'), {
  emptyText: 'Add steps to see the protocol on a time axis.',
  onPick: (idx) => {
    const s = state.build.protocol.steps[idx];
    if (s) actions.select(s.id);
  },
  onIssue: (iss) => pickIssue(iss),
});
const inspectChart = new TimeChart($('#chart-inspect'), {
  emptyText: 'Nothing runs in this file.',
  onPick: (idx) => selectInspectRow(idx),
  onIssue: (iss) => pickInspectIssue(iss),
});

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${kind}`;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---------------- build: actions ----------------

const B = state.build;

function commit(mutator) {
  B.undo.push(JSON.stringify(B.protocol));
  if (B.undo.length > 200) B.undo.shift();
  B.redo = [];
  mutator(B.protocol);
  changed();
}

// Replace the protocol's contents in place (commit mutates B.protocol), dropping
// keys the new one doesn't have, e.g. an imported file's creator.
function replaceWith(target, source) {
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, source);
}

function selectedIndices() {
  return B.protocol.steps.map((s, i) => (B.selected.has(s.id) ? i : -1)).filter((i) => i >= 0);
}

const actions = {
  select(id, { range = false, toggle = false } = {}) {
    const steps = B.protocol.steps;
    if (!id) { B.selected = new Set(); B.anchor = null; }
    else if (range && B.anchor && indexOfId(steps, B.anchor) >= 0) {
      const a = indexOfId(steps, B.anchor);
      const b = indexOfId(steps, id);
      B.selected = new Set(steps.slice(Math.min(a, b), Math.max(a, b) + 1).map((s) => s.id));
    } else if (toggle) {
      if (B.selected.has(id)) B.selected.delete(id); else B.selected.add(id);
      B.anchor = id;
    } else {
      B.selected = new Set([id]);
      B.anchor = id;
    }
    renderBuild();
  },
  insertAt(type, index) {
    const step = defaultStep(type, state.cell);
    commit((p) => {
      if (type === 'Cycle') {
        // Default: loop back over the contiguous block before it, up to the previous loop.
        let start = index - 1;
        while (start > 0 && p.steps[start - 1].type !== 'Cycle') start -= 1;
        step.target = p.steps[Math.max(0, start)]?.id ?? null;
      }
      p.steps.splice(index, 0, step);
    });
    B.selected = new Set([step.id]);
    B.anchor = step.id;
    renderBuild();
  },
  insertAfterSelection(type) {
    const idx = selectedIndices();
    actions.insertAt(type, idx.length ? idx[idx.length - 1] + 1 : B.protocol.steps.length);
  },
  openInsertMenu(index, anchor) {
    renderInsertMenu($('#insert-menu'), anchor, (type) => actions.insertAt(type, index));
  },
  move(id, toIndex) {
    commit((p) => {
      const from = indexOfId(p.steps, id);
      if (from < 0) return;
      const [s] = p.steps.splice(from, 1);
      p.steps.splice(toIndex > from ? toIndex - 1 : toIndex, 0, s);
    });
  },
  updateStep(id, patch) {
    commit((p) => {
      const s = p.steps.find((x) => x.id === id);
      if (!s) return;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete s[k]; else s[k] = v;
      }
    });
  },
  changeType(id, type) {
    commit((p) => {
      const i = indexOfId(p.steps, id);
      if (i < 0) return;
      const old = p.steps[i];
      const fresh = defaultStep(type, state.cell);
      // Keep values that mean the same thing in the new type.
      const keep = new Set((STEP_FIELDS[type] ?? []).map((f) => f.key));
      const sameDirection = type.endsWith('DChg') === old.type.endsWith('DChg');
      for (const k of keep) {
        if (k === 'volt' && !sameDirection) continue;
        if (old[k] !== undefined) fresh[k] = old[k];
      }
      fresh.id = old.id;
      // Per-step protection and file passthrough data belong to the step, not its type.
      if (old.safety) fresh.safety = { ...old.safety };
      if (old.keep) fresh.keep = { ...old.keep, limit: undefined };
      p.steps[i] = fresh;
    });
  },
  deleteSelection() {
    if (!B.selected.size) return;
    const idx = selectedIndices();
    commit((p) => {
      // A loop whose start is deleted moves to the next surviving step in its block.
      p.steps.forEach((s, ci) => {
        if (s.type !== 'Cycle' || !B.selected.has(s.target) || B.selected.has(s.id)) return;
        const from = indexOfId(p.steps, s.target);
        const next = p.steps.slice(from, ci).find((x) => !B.selected.has(x.id));
        s.target = next?.id ?? null;
      });
      p.steps = p.steps.filter((x) => !B.selected.has(x.id));
    });
    const next = B.protocol.steps[Math.min(idx[0], B.protocol.steps.length - 1)];
    B.selected = new Set(next ? [next.id] : []);
    B.anchor = next?.id ?? null;
    renderBuild();
  },
  duplicateSelection() {
    const idx = selectedIndices();
    if (!idx.length) return;
    let copies = [];
    commit((p) => {
      copies = duplicateSteps(idx.map((i) => p.steps[i]));
      p.steps.splice(idx[idx.length - 1] + 1, 0, ...copies);
    });
    B.selected = new Set(copies.map((c) => c.id));
    B.anchor = copies[0]?.id ?? null;
    renderBuild();
  },
  wrapLoop(count) {
    const idx = selectedIndices();
    if (!idx.length) return;
    const loop = makeStep('Cycle', { target: B.protocol.steps[idx[0]].id, count });
    commit((p) => { p.steps.splice(idx[idx.length - 1] + 1, 0, loop); });
    B.selected = new Set([loop.id]);
    B.anchor = loop.id;
    renderBuild();
  },
  zoomToStep(index) {
    const ex = B.sim?.execs.find((e) => e.stepIndex === index);
    if (ex) buildChart.focusExec(ex);
  },
  undo() {
    if (!B.undo.length) return;
    B.redo.push(JSON.stringify(B.protocol));
    B.protocol = JSON.parse(B.undo.pop());
    changed();
  },
  redo() {
    if (!B.redo.length) return;
    B.undo.push(JSON.stringify(B.protocol));
    B.protocol = JSON.parse(B.redo.pop());
    changed();
  },
  setChemistry(chem) {
    const c = CHEMISTRIES[chem];
    state.cell = { ...state.cell, chemistry: chem, vMax: c.vMax, vMin: c.vMin };
    cellChanged();
  },
  updateCell(patch) {
    const next = { ...state.cell, ...patch };
    const bad = [
      [!(next.capacityAh > 0), 'Capacity must be > 0 Ah.'],
      [!(next.vMin < next.vMax), 'Min voltage must be below max voltage.'],
      [!(next.tau > 0), 'Relaxation τ must be > 0 s.'],
      [!(next.r0 >= 0 && next.r1 >= 0), 'Resistances must be ≥ 0.'],
      [!(next.maxChargeC >= 0 && next.maxDischargeC >= 0), 'Max rates must be ≥ 0.'],
      [!(next.initialSoc >= 0 && next.initialSoc <= 1), 'Starting SOC must be 0–100 %.'],
    ].find(([cond]) => cond);
    if (bad) {
      toast(bad[1], 'error');
      rerender(); // put the old value back in the field
      return;
    }
    state.cell = next;
    cellChanged();
  },
  updateSafety(patch) {
    commit((p) => { p.safety = { ...p.safety, ...patch }; });
  },
  updateRecord(patch) {
    commit((p) => { p.record = { ...p.record, ...patch }; });
  },
  suggestSafety() {
    const c = state.cell;
    const maxRate = Math.max(c.maxChargeC, c.maxDischargeC);
    actions.updateSafety({ vUpper: +(c.vMax + 0.05).toFixed(3), vLower: +(c.vMin - 0.1).toFixed(3), cUpper: +(maxRate * 1.2).toFixed(2) });
  },
  setOption(key, value) {
    state.options[key] = value;
    save();
    simulateBuild();
    if (state.inspect.file) simulateInspect();
  },
};

function cellChanged() {
  save();
  simulateBuild();
  if (state.inspect.file) reinterpretInspect();
  rerender();
}

// Re-render after the event that caused the change has finished, so Tab has
// already moved focus; the renderers then restore focus by element id.
function rerender() {
  setTimeout(() => {
    withFocus(() => {
      renderBuild();
      renderSidePanel();
    });
  });
}

function withFocus(fn) {
  const id = document.activeElement?.id;
  fn();
  if (id && document.activeElement?.id !== id) document.getElementById(id)?.focus();
}

function changed() {
  const ids = new Set(B.protocol.steps.map((s) => s.id));
  B.selected = new Set([...B.selected].filter((id) => ids.has(id)));
  save();
  rerender();
  simulateBuild();
}

let simTimer = null;
let simGen = 0;
const snapshotKey = (protocol, cell, options) => JSON.stringify([protocol, cell, options]);

function simulateBuild() {
  clearTimeout(simTimer);
  simTimer = setTimeout(async () => {
    const gen = ++simGen; // a newer request (even an empty one) supersedes this one
    const protocol = cloneProtocol(B.protocol);
    const cell = { ...state.cell };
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
    } else {
      issues = lint(protocol, cell, null);
    }
    B.sim = sim;
    B.issues = issues;
    B.lintedFor = snapshotKey(protocol, cell, options);
    // Don't rebuild the step form under the user's cursor; refresh it when they leave it.
    const editing = $('#inspector').contains(document.activeElement);
    B.inspectorStale = editing;
    withFocus(() => renderBuild({ keepInspector: editing }));
  }, 60);
}

// ---------------- build: render ----------------

function renderBuild({ keepInspector = false } = {}) {
  const ctx = { protocol: B.protocol, sim: B.sim, issues: B.issues, selected: B.selected, cell: state.cell };
  const nameInput = $('#proto-name');
  if (document.activeElement !== nameInput) nameInput.value = B.protocol.name;
  renderStrip($('#strip'), ctx, actions);
  if (!keepInspector) {
    renderInspector($('#inspector'), ctx, actions);
    B.inspectorStale = false;
  }
  renderIssues($('#issues-build'), B.issues, { onPick: pickIssue });
  buildChart.setData({ sim: B.sim, cell: state.cell, safety: B.protocol.safety, issues: B.issues, steps: B.protocol.steps });
  buildChart.setSelection(selectedIndices());
  $('#btn-undo').disabled = !B.undo.length;
  $('#btn-redo').disabled = !B.redo.length;
  if (state.tab === 'build') summaryChips($('#top-stats'), summarize(B.sim), B.issues);
}

function pickIssue(iss) {
  const step = B.protocol.steps[iss.stepIndex];
  if (step) {
    B.selected = new Set([step.id]);
    B.anchor = step.id;
    renderBuild();
  }
  if (Number.isFinite(iss.t)) buildChart.focusTime(iss.t);
  else if (iss.stepIndex != null) actions.zoomToStep(iss.stepIndex);
}

// ---------------- inspect ----------------

const I = state.inspect;

function openFileText(text, name) {
  try {
    I.file = readNeware(text);
    I.fileName = name;
    I.error = '';
    I.selectedIndex = null;
    reinterpretInspect();
  } catch (err) {
    I.error = `${name}: ${err.message}`;
    renderInspect();
  }
}

function reinterpretInspect() {
  I.protocol = fileToProtocol(I.file, state.cell.capacityAh, I.fileName.replace(/\.xml$/i, ''));
  renderSidePanel();
  simulateInspect();
}

async function simulateInspect() {
  I.sim = null;
  I.issues = [];
  renderInspect();
  try {
    I.sim = await runInspect(cloneProtocol(I.protocol), { ...state.cell }, state.options);
    I.issues = lint(I.protocol, state.cell, I.sim);
  } catch (err) {
    I.issues = [{ severity: 'error', code: 'sim-failed', message: `Simulation failed: ${err.message}` }];
  }
  renderInspect();
}

function selectInspectRow(idx) {
  I.selectedIndex = idx;
  renderInspect();
}

function pickInspectIssue(iss) {
  if (iss.stepIndex != null) I.selectedIndex = iss.stepIndex;
  renderInspect();
  if (Number.isFinite(iss.t)) inspectChart.focusTime(iss.t);
  else {
    const ex = I.sim?.execs.find((e) => e.stepIndex === iss.stepIndex);
    if (ex) inspectChart.focusExec(ex);
  }
}

function renderInspect() {
  const has = !!I.file;
  $('#dropzone').classList.toggle('compact', has);
  $('#dz-error').textContent = I.error;
  $('#inspect-body').hidden = !has;
  $('#btn-to-build').disabled = !has;
  if (!has) { $('#file-meta').innerHTML = ''; return; }
  const m = I.file.meta;
  $('#file-meta').innerHTML = `<b>${escapeHtml(I.fileName)}</b>
    <span class="muted">${I.file.steps.length} steps · v${escapeHtml(m.version)}${m.creator ? ` · by ${escapeHtml(m.creator)}` : ''}${m.remark ? ` · “${escapeHtml(m.remark)}”` : ''}</span>`;
  const fileWarn = I.file.warnings.map((w) => ({ severity: 'warn', code: 'file', message: w }));
  renderIssues($('#issues-inspect'), I.issues, { extra: fileWarn, onPick: pickInspectIssue });
  renderStepTable($('#step-table'), {
    file: I.file, protocol: I.protocol, sim: I.sim, issues: I.issues, selectedIndex: I.selectedIndex, cell: state.cell,
  }, selectInspectRow);
  inspectChart.setData({ sim: I.sim, cell: state.cell, safety: I.protocol.safety, issues: I.issues, steps: I.protocol.steps });
  inspectChart.setSelection(I.selectedIndex != null ? [I.selectedIndex] : []);
  if (state.tab === 'inspect') summaryChips($('#top-stats'), I.sim ? summarize(I.sim) : null, [...I.issues, ...fileWarn]);
}

// ---------------- shared ----------------

function renderSidePanel() {
  const inspect = state.tab === 'inspect' && I.protocol;
  renderSide($('#side'), {
    cell: state.cell,
    protocol: inspect ? I.protocol : B.protocol,
    editableSafety: !inspect,
    options: state.options,
    tab: state.tab,
  }, actions);
}

function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $('#view-build').hidden = tab !== 'build';
  $('#view-inspect').hidden = tab !== 'inspect';
  renderSidePanel();
  if (tab === 'build') renderBuild(); else renderInspect();
}

function readFile(file, then) {
  const reader = new FileReader();
  reader.onload = () => {
    let text;
    try { text = new TextDecoder('gb18030').decode(reader.result); } catch { text = new TextDecoder().decode(reader.result); }
    then(text, file.name);
  };
  reader.readAsArrayBuffer(file);
}

function download(text, name) {
  const blob = new Blob([text], { type: 'application/xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------- events ----------------

$('#inspector').addEventListener('focusout', (e) => {
  if (B.inspectorStale && !$('#inspector').contains(e.relatedTarget)) setTimeout(() => withFocus(renderBuild));
});
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
renderPalette($('#palette'), actions);

$('#proto-name').addEventListener('change', (e) => commit((p) => { p.name = e.target.value.trim() || 'Untitled protocol'; }));
$('#example-select').addEventListener('change', (e) => {
  const ex = EXAMPLES[e.target.value];
  e.target.value = '';
  if (!ex) return;
  const p = ex.build(state.cell);
  commit((cur) => replaceWith(cur, p));
  B.selected = new Set();
  renderBuild();
  buildChart.fit();
});
$('#btn-clear').addEventListener('click', () => {
  commit((p) => replaceWith(p, emptyProtocol()));
  B.selected = new Set();
  renderBuild();
});
$('#btn-undo').addEventListener('click', () => actions.undo());
$('#btn-redo').addEventListener('click', () => actions.redo());

let importTarget = 'build';
$('#btn-import').addEventListener('click', () => { importTarget = 'build'; $('#file-input').click(); });
$('#btn-open').addEventListener('click', () => { importTarget = 'inspect'; $('#file-input').click(); });
$('#file-input').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  readFile(f, (text, name) => {
    if (importTarget === 'inspect') { openFileText(text, name); return; }
    try {
      const file = readNeware(text);
      const p = fileToProtocol(file, state.cell.capacityAh, name.replace(/\.xml$/i, ''));
      commit((cur) => replaceWith(cur, p));
      B.selected = new Set();
      renderBuild();
      buildChart.fit();
      const msg = `Imported ${file.steps.length} steps; currents converted at ${state.cell.capacityAh} Ah.`;
      if (file.warnings.length) toast(`${msg} ${file.warnings.join(' ')}`, 'error');
      else toast(msg);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
});

$('#btn-export').addEventListener('click', () => {
  const p = B.protocol;
  if (!p.steps.length) { toast('Nothing to export yet.', 'error'); return; }
  // The last background result may predate the latest edit: check what is being exported.
  const fresh = B.lintedFor === snapshotKey(p, state.cell, state.options);
  const issues = fresh ? B.issues : lint(p, state.cell, simulate(cloneProtocol(p), { ...state.cell }, state.options));
  const errors = issues.filter((x) => x.severity === 'error').length;
  if (errors && !window.confirm(`This protocol has ${errors} error(s). Export anyway?`)) return;
  const name = `${(p.name || 'protocol').replace(/[^\w.-]+/g, '_')}.xml`;
  download(writeNeware(p, state.cell), name);
  toast(`Exported ${name} — currents written in A at ${state.cell.capacityAh} Ah.`);
});

$('#btn-inspect-example').addEventListener('click', () => {
  const xml = writeNeware(EXAMPLES.buggy.build(state.cell), state.cell);
  openFileText(xml, 'buggy_example.xml');
});
$('#btn-to-build').addEventListener('click', () => {
  if (!I.protocol) return;
  const p = cloneProtocol(I.protocol);
  commit((cur) => replaceWith(cur, p));
  B.selected = new Set();
  setTab('build');
  buildChart.fit();
});

const dz = $('#view-inspect');
dz.addEventListener('dragover', (e) => { e.preventDefault(); $('#dropzone').classList.add('over'); });
dz.addEventListener('dragleave', (e) => { if (!dz.contains(e.relatedTarget)) $('#dropzone').classList.remove('over'); });
dz.addEventListener('drop', (e) => {
  e.preventDefault();
  $('#dropzone').classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (f) readFile(f, openFileText);
});
$('#dropzone').addEventListener('click', () => { if (!I.file) { importTarget = 'inspect'; $('#file-input').click(); } });

document.addEventListener('keydown', (e) => {
  if (state.tab !== 'build') return;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') {
    if (typing) return;
    e.preventDefault();
    if (e.shiftKey) actions.redo(); else actions.undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); actions.redo(); return; }
  if (typing) return;
  if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); actions.duplicateSelection(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { if (B.selected.size) { e.preventDefault(); actions.deleteSelection(); } return; }
  if (e.key === 'Escape') { actions.select(null); return; }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const steps = B.protocol.steps;
    if (!steps.length) return;
    const idx = selectedIndices();
    const cur = idx.length ? (e.key === 'ArrowLeft' ? idx[0] : idx[idx.length - 1]) : -1;
    const next = Math.min(steps.length - 1, Math.max(0, cur + (e.key === 'ArrowLeft' ? -1 : 1)));
    e.preventDefault();
    actions.select(steps[next].id, { range: e.shiftKey });
  }
});

// ---------------- boot ----------------

if (!load()) {
  B.protocol = EXAMPLES.formation.build(state.cell);
}
setTab('build');
simulateBuild();
